-- Resumos automáticos (diário e semanal) enviados pelo Telegram via Cron.
-- Adesão e horário são individuais por pessoa; respeitam fuso horário e silêncio da casa.
-- Deduplicação por pessoa/tipo/dia local em summary_deliveries (retries nunca duplicam).

alter table public.household_members
  add column daily_summary_enabled boolean not null default false,
  add column daily_summary_time time not null default '08:00',
  add column weekly_summary_enabled boolean not null default false,
  -- 0 = domingo, 1 = segunda, ..., 6 = sábado (mesmo padrão de extract(dow)).
  add column weekly_summary_day smallint not null default 0
    check (weekly_summary_day between 0 and 6),
  add column weekly_summary_time time not null default '19:00';

create table public.summary_deliveries (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  member_id uuid not null,
  summary_type text not null check (summary_type in ('daily', 'weekly')),
  scheduled_for timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed')),
  attempt_count smallint not null default 0,
  next_attempt_at timestamptz not null,
  last_attempt_at timestamptz,
  last_error text check (char_length(last_error) <= 100),
  sent_at timestamptz,
  deduplication_key text not null unique check (char_length(deduplication_key) <= 200),
  created_at timestamptz not null default now(),
  foreign key (household_id, member_id)
    references public.household_members (household_id, id) on delete cascade
);

create index summary_deliveries_open_idx on public.summary_deliveries (next_attempt_at)
  where status in ('pending', 'sending');
create index summary_deliveries_created_idx on public.summary_deliveries (created_at);

alter table public.summary_deliveries enable row level security;

-- ---------------------------------------------------------------- cálculo de horário efetivo

-- Se o horário escolhido cair dentro do silêncio da casa, o resumo espera o fim do silêncio.
create function public._summary_slot(
  p_day date,
  p_time time,
  p_tz text,
  p_quiet_start time,
  p_quiet_end time
)
returns timestamptz
language sql
immutable
set search_path = public, pg_temp
as $$
  select (
    p_day + case
      when p_quiet_start <> p_quiet_end and _in_quiet(p_time, p_quiet_start, p_quiet_end)
        then p_quiet_end
      else p_time
    end
  ) at time zone p_tz;
$$;

-- ---------------------------------------------------------------- fila de resumos

-- Gera e reserva os resumos devidos agora (janela de 2 h a partir do horário efetivo).
-- Respeita fuso e silêncio da casa; considera apenas tarefas da casa (sem treino e sem Agenda).
create function public.claim_summaries(
  p_now timestamptz default now(),
  p_limit integer default 20
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_max_attempts constant integer := 5;
  v_result jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    perform _fail('invalid_input');
  end if;

  with eligible as (
    select
      m.household_id,
      m.id as member_id,
      m.daily_summary_enabled,
      m.daily_summary_time,
      m.weekly_summary_enabled,
      m.weekly_summary_day,
      m.weekly_summary_time,
      h.timezone as tz,
      h.quiet_start,
      h.quiet_end,
      (p_now at time zone h.timezone)::date as local_day
    from household_members m
    join households h on h.id = m.household_id
    where m.is_active
      and m.telegram_chat_id is not null
      and (m.daily_summary_enabled or m.weekly_summary_enabled)
      and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
  ),
  candidates as (
    select
      e.household_id,
      e.member_id,
      'daily'::text as summary_type,
      _summary_slot(e.local_day, e.daily_summary_time, e.tz, e.quiet_start, e.quiet_end) as slot,
      'daily:' || e.member_id || ':' || to_char(e.local_day, 'YYYY-MM-DD') as dedup_key
    from eligible e
    where e.daily_summary_enabled

    union all

    select
      e.household_id,
      e.member_id,
      'weekly'::text as summary_type,
      _summary_slot(e.local_day, e.weekly_summary_time, e.tz, e.quiet_start, e.quiet_end) as slot,
      'weekly:' || e.member_id || ':' || to_char(e.local_day, 'YYYY-MM-DD') as dedup_key
    from eligible e
    where e.weekly_summary_enabled
      and extract(dow from e.local_day)::int = e.weekly_summary_day
  )
  insert into summary_deliveries (
    household_id, member_id, summary_type, scheduled_for, next_attempt_at, deduplication_key
  )
  select c.household_id, c.member_id, c.summary_type, c.slot, p_now, c.dedup_key
  from candidates c
  where p_now >= c.slot and p_now < c.slot + interval '2 hours'
  on conflict (deduplication_key) do nothing;

  update summary_deliveries set status = 'failed', last_error = 'max_attempts'
  where status = 'sending' and next_attempt_at <= p_now and attempt_count >= v_max_attempts;

  with picked as (
    select d.id from summary_deliveries d
    join households h on h.id = d.household_id
    join household_members m on m.id = d.member_id
    where d.status in ('pending', 'sending')
      and d.next_attempt_at <= p_now
      and d.attempt_count < v_max_attempts
      and m.is_active
      and m.telegram_chat_id is not null
      and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
    order by d.scheduled_for
    limit p_limit
    for update of d skip locked
  ),
  claimed as (
    update summary_deliveries d set
      status = 'sending',
      attempt_count = d.attempt_count + 1,
      last_attempt_at = p_now,
      next_attempt_at = p_now + interval '10 minutes'
    from picked
    where d.id = picked.id
    returning d.*
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'type', c.summary_type,
        'attempt', c.attempt_count,
        'chat_id', m.telegram_chat_id,
        'intensity', m.persona_intensity,
        'timezone', h.timezone,
        'household_name', h.name,
        'local_day', to_char((p_now at time zone h.timezone)::date, 'YYYY-MM-DD'),
        'stats', jsonb_build_object(
          'open', (
            select count(*)::int from tasks t
            where t.household_id = c.household_id
              and t.module = 'home'
              and not t.is_tutorial
              and t.status in ('pending', 'in_progress')
          ),
          'overdue', (
            select count(*)::int from tasks t
            where t.household_id = c.household_id
              and t.module = 'home'
              and not t.is_tutorial
              and t.status in ('pending', 'in_progress')
              and t.due_at < p_now
          ),
          'due_today', (
            select count(*)::int from tasks t
            where t.household_id = c.household_id
              and t.module = 'home'
              and not t.is_tutorial
              and t.status in ('pending', 'in_progress')
              and t.due_at >= p_now
              and t.due_at < (((p_now at time zone h.timezone)::date + 1)::timestamp at time zone h.timezone)
          ),
          'due_week', (
            select count(*)::int from tasks t
            where t.household_id = c.household_id
              and t.module = 'home'
              and not t.is_tutorial
              and t.status in ('pending', 'in_progress')
              and t.due_at >= p_now
              and t.due_at < (((p_now at time zone h.timezone)::date + 8)::timestamp at time zone h.timezone)
          ),
          'completed_week', (
            select count(*)::int from tasks t
            where t.household_id = c.household_id
              and t.module = 'home'
              and not t.is_tutorial
              and t.status = 'completed'
              and t.completed_at >= p_now - interval '7 days'
          ),
          'today_items', case
            when c.summary_type = 'daily' then coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'title', item.title,
                  'due_at', item.due_at,
                  'assignee_name', item.assignee_name
                )
                order by item.due_at asc, item.title asc
              )
              from (
                select
                  t.title,
                  t.due_at,
                  am.display_name as assignee_name
                from tasks t
                left join household_members am on am.id = t.assigned_to_member_id
                where t.household_id = c.household_id
                  and t.module = 'home'
                  and not t.is_tutorial
                  and t.status in ('pending', 'in_progress')
                  and t.due_at >= ((p_now at time zone h.timezone)::date::timestamp at time zone h.timezone)
                  and t.due_at < (((p_now at time zone h.timezone)::date + 1)::timestamp at time zone h.timezone)
                order by t.due_at asc, t.title asc
                limit 5
              ) item
            ), '[]'::jsonb)
            else '[]'::jsonb
          end,
          'completed_by', case
            when c.summary_type = 'weekly' then coalesce((
              select jsonb_agg(
                jsonb_build_object('name', hm.display_name, 'count', coalesce(cnt.n, 0))
                order by hm.display_name asc
              )
              from household_members hm
              left join (
                select x.completed_by_member_id as member_id, count(*)::int as n
                from tasks x
                where x.household_id = c.household_id
                  and x.module = 'home'
                  and not x.is_tutorial
                  and x.status = 'completed'
                  and x.completed_at >= p_now - interval '7 days'
                  and x.completed_by_member_id is not null
                group by x.completed_by_member_id
              ) cnt on cnt.member_id = hm.id
              where hm.household_id = c.household_id and hm.is_active
            ), '[]'::jsonb)
            else '[]'::jsonb
          end
        )
      )
      order by c.scheduled_for, c.summary_type, m.id
    ),
    '[]'::jsonb
  )
  into v_result
  from claimed c
  join household_members m on m.id = c.member_id
  join households h on h.id = c.household_id;

  return v_result;
end;
$$;

create function public.finish_summary(
  p_id uuid,
  p_outcome text,
  p_error text default null,
  p_now timestamptz default now(),
  p_attempt smallint default null,
  p_retry_after_seconds integer default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_max_attempts constant integer := 5;
  v_max_retry_after constant integer := 86400;
  v_retry_after integer;
  v_row summary_deliveries;
begin
  if p_outcome is null or p_outcome not in ('sent', 'retry', 'failed') then
    perform _fail('invalid_input');
  end if;
  if p_attempt is not null and p_attempt < 1 then
    perform _fail('invalid_input');
  end if;
  if p_retry_after_seconds is not null and p_retry_after_seconds < 0 then
    perform _fail('invalid_input');
  end if;

  v_retry_after := case
    when p_retry_after_seconds is not null and p_retry_after_seconds > 0
      then least(p_retry_after_seconds, v_max_retry_after)
    else null
  end;

  update summary_deliveries d set
    status = case
      when p_outcome = 'sent' then 'sent'
      when p_outcome = 'retry' and d.attempt_count < v_max_attempts then 'pending'
      else 'failed'
    end,
    sent_at = case when p_outcome = 'sent' then p_now end,
    last_error = case when p_outcome = 'sent' then null else left(p_error, 100) end,
    next_attempt_at = case
      when p_outcome = 'retry' then p_now + greatest(
        make_interval(mins => power(2, d.attempt_count)::int),
        coalesce(make_interval(secs => v_retry_after), interval '0 seconds')
      )
      else d.next_attempt_at
    end
  where d.id = p_id
    and d.status = 'sending'
    and (p_attempt is null or d.attempt_count = p_attempt)
  returning * into v_row;

  if not found then
    return '{"ok": false, "error": "not_claimed"}'::jsonb;
  end if;
  return jsonb_build_object(
    'ok', true,
    'status', v_row.status,
    'next_attempt_at', v_row.next_attempt_at
  );
end;
$$;

create function public.cleanup_summaries(
  p_older_than interval default interval '30 days',
  p_now timestamptz default now()
)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  delete from summary_deliveries
  where created_at < p_now - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- ---------------------------------------------------------------- preferências e contexto

drop function public.update_member_preferences(uuid, uuid, text, text, boolean, boolean, boolean);

create function public.update_member_preferences(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_persona_intensity text default null,
  p_guidance_mode text default null,
  p_remind_before_24h boolean default null,
  p_remind_due boolean default null,
  p_remind_overdue boolean default null,
  p_daily_summary_enabled boolean default null,
  p_daily_summary_time time default null,
  p_weekly_summary_enabled boolean default null,
  p_weekly_summary_day smallint default null,
  p_weekly_summary_time time default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_member household_members;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');

  if p_weekly_summary_day is not null and (p_weekly_summary_day < 0 or p_weekly_summary_day > 6) then
    perform _fail('invalid_input', 'weekly_summary_day');
  end if;

  update household_members set
    persona_intensity = coalesce(p_persona_intensity, persona_intensity),
    guidance_mode = coalesce(p_guidance_mode, guidance_mode),
    guidance_started_at = case
      when p_guidance_mode = 'guided' and guidance_mode <> 'guided' then now()
      else guidance_started_at
    end,
    remind_before_24h = coalesce(p_remind_before_24h, remind_before_24h),
    remind_due = coalesce(p_remind_due, remind_due),
    remind_overdue = coalesce(p_remind_overdue, remind_overdue),
    daily_summary_enabled = coalesce(p_daily_summary_enabled, daily_summary_enabled),
    daily_summary_time = coalesce(p_daily_summary_time, daily_summary_time),
    weekly_summary_enabled = coalesce(p_weekly_summary_enabled, weekly_summary_enabled),
    weekly_summary_day = coalesce(p_weekly_summary_day, weekly_summary_day),
    weekly_summary_time = coalesce(p_weekly_summary_time, weekly_summary_time)
  where id = p_actor_member_id
  returning * into v_member;

  return jsonb_build_object(
    'ok', true,
    'event', 'preferences_updated',
    'member', jsonb_build_object(
      'id', v_member.id,
      'persona_intensity', v_member.persona_intensity,
      'guidance_mode', v_member.guidance_mode,
      'reminders', jsonb_build_object(
        'before_24h', v_member.remind_before_24h,
        'due', v_member.remind_due,
        'overdue', v_member.remind_overdue
      ),
      'summaries', jsonb_build_object(
        'daily_enabled', v_member.daily_summary_enabled,
        'daily_time', to_char(v_member.daily_summary_time, 'HH24:MI'),
        'weekly_enabled', v_member.weekly_summary_enabled,
        'weekly_day', v_member.weekly_summary_day,
        'weekly_time', to_char(v_member.weekly_summary_time, 'HH24:MI')
      )
    )
  );
end;
$$;

create or replace function public._member_context_json(p_member public.household_members)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_since timestamptz := coalesce(p_member.guidance_started_at, p_member.created_at);
begin
  return jsonb_build_object(
    'ok', true,
    'member', jsonb_build_object(
      'id', p_member.id,
      'household_id', p_member.household_id,
      'display_name', p_member.display_name,
      'role', p_member.role,
      'persona_intensity', p_member.persona_intensity,
      'guidance_mode', p_member.guidance_mode,
      'guidance_since', v_since,
      'guided_actions', (
        select count(*) from task_events e
        join tasks t on t.household_id = e.household_id and t.id = e.task_id
        where e.actor_member_id = p_member.id and e.created_at >= v_since and not t.is_tutorial
      ),
      'tutorial_step', p_member.tutorial_step,
      'tutorial_paused', p_member.tutorial_paused,
      'tips_seen', to_jsonb(p_member.tips_seen),
      'telegram_linked', p_member.telegram_user_id is not null,
      'reminders', jsonb_build_object(
        'before_24h', p_member.remind_before_24h,
        'due', p_member.remind_due,
        'overdue', p_member.remind_overdue
      ),
      'summaries', jsonb_build_object(
        'daily_enabled', p_member.daily_summary_enabled,
        'daily_time', to_char(p_member.daily_summary_time, 'HH24:MI'),
        'weekly_enabled', p_member.weekly_summary_enabled,
        'weekly_day', p_member.weekly_summary_day,
        'weekly_time', to_char(p_member.weekly_summary_time, 'HH24:MI')
      )
    ),
    'household', (
      select jsonb_build_object(
        'id', h.id, 'name', h.name, 'timezone', h.timezone,
        'quiet_start', to_char(h.quiet_start, 'HH24:MI'),
        'quiet_end', to_char(h.quiet_end, 'HH24:MI'),
        'overdue_reminder_time', to_char(h.overdue_reminder_time, 'HH24:MI'),
        'overdue_reminder_days', h.overdue_reminder_days
      )
      from households h where h.id = p_member.household_id
    ),
    'members', (
      select jsonb_agg(
        jsonb_build_object('id', m.id, 'display_name', m.display_name, 'role', m.role)
        order by m.display_name
      )
      from household_members m
      where m.household_id = p_member.household_id and m.is_active
    )
  );
end;
$$;

-- ---------------------------------------------------------------- permissões

revoke execute on function public._summary_slot(date, time, text, time, time) from public;
revoke execute on function public.claim_summaries(timestamptz, integer) from public;
revoke execute on function public.finish_summary(uuid, text, text, timestamptz, smallint, integer) from public;
revoke execute on function public.cleanup_summaries(interval, timestamptz) from public;
revoke execute on function public.update_member_preferences(
  uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time
) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.summary_deliveries from anon, authenticated;
    revoke execute on function public._summary_slot(date, time, text, time, time)
      from anon, authenticated;
    revoke execute on function public.claim_summaries(timestamptz, integer)
      from anon, authenticated;
    revoke execute on function public.finish_summary(uuid, text, text, timestamptz, smallint, integer)
      from anon, authenticated;
    revoke execute on function public.cleanup_summaries(interval, timestamptz)
      from anon, authenticated;
    revoke execute on function public.update_member_preferences(
      uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time
    ) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public._summary_slot(date, time, text, time, time) to service_role;
    grant execute on function public.claim_summaries(timestamptz, integer) to service_role;
    grant execute on function public.finish_summary(uuid, text, text, timestamptz, smallint, integer)
      to service_role;
    grant execute on function public.cleanup_summaries(interval, timestamptz) to service_role;
    grant execute on function public.update_member_preferences(
      uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time
    ) to service_role;
  end if;
end;
$$;
