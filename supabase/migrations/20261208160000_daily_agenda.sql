-- Agenda pessoal do dia enviada de manhã cedo pelo Telegram (adesão e horário por pessoa).
-- Reutiliza summary_deliveries com summary_type = 'agenda', respeitando fuso, silêncio e privacidade
-- (somente compromissos module = 'personal' do próprio membro).

alter table public.household_members
  add column daily_agenda_enabled boolean not null default false,
  add column daily_agenda_time time not null default '07:00';

alter table public.summary_deliveries
  drop constraint summary_deliveries_summary_type_check,
  add constraint summary_deliveries_summary_type_check
    check (summary_type in ('daily', 'weekly', 'agenda'));

-- ---------------------------------------------------------------- fila de resumos e agenda diária

create or replace function public.claim_summaries(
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
      m.daily_agenda_enabled,
      m.daily_agenda_time,
      h.timezone as tz,
      h.quiet_start,
      h.quiet_end,
      (p_now at time zone h.timezone)::date as local_day
    from household_members m
    join households h on h.id = m.household_id
    where m.is_active
      and m.telegram_chat_id is not null
      and (m.daily_summary_enabled or m.weekly_summary_enabled or m.daily_agenda_enabled)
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

    union all

    select
      e.household_id,
      e.member_id,
      'agenda'::text as summary_type,
      _summary_slot(e.local_day, e.daily_agenda_time, e.tz, e.quiet_start, e.quiet_end) as slot,
      'agenda:' || e.member_id || ':' || to_char(e.local_day, 'YYYY-MM-DD') as dedup_key
    from eligible e
    where e.daily_agenda_enabled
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
          'open', case
            when c.summary_type = 'agenda' then 0
            else (
              select count(*)::int from tasks t
              where t.household_id = c.household_id
                and t.module = 'home'
                and not t.is_tutorial
                and t.status in ('pending', 'in_progress')
            )
          end,
          'overdue', case
            when c.summary_type = 'agenda' then 0
            else (
              select count(*)::int from tasks t
              where t.household_id = c.household_id
                and t.module = 'home'
                and not t.is_tutorial
                and t.status in ('pending', 'in_progress')
                and t.due_at < p_now
            )
          end,
          'due_today', case
            when c.summary_type = 'agenda' then 0
            else (
              select count(*)::int from tasks t
              where t.household_id = c.household_id
                and t.module = 'home'
                and not t.is_tutorial
                and t.status in ('pending', 'in_progress')
                and t.due_at >= p_now
                and t.due_at < (((p_now at time zone h.timezone)::date + 1)::timestamp at time zone h.timezone)
            )
          end,
          'due_week', case
            when c.summary_type = 'agenda' then 0
            else (
              select count(*)::int from tasks t
              where t.household_id = c.household_id
                and t.module = 'home'
                and not t.is_tutorial
                and t.status in ('pending', 'in_progress')
                and t.due_at >= p_now
                and t.due_at < (((p_now at time zone h.timezone)::date + 8)::timestamp at time zone h.timezone)
            )
          end,
          'completed_week', case
            when c.summary_type = 'agenda' then 0
            else (
              select count(*)::int from tasks t
              where t.household_id = c.household_id
                and t.module = 'home'
                and not t.is_tutorial
                and t.status = 'completed'
                and t.completed_at >= p_now - interval '7 days'
            )
          end,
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
          end,
          'agenda_items', case
            when c.summary_type = 'agenda' then coalesce((
              select jsonb_agg(
                jsonb_build_object(
                  'title', item.title,
                  'due_at', item.due_at,
                  'is_overdue', item.is_overdue,
                  'location', item.location,
                  'preparation', item.preparation
                )
                order by item.due_at asc nulls last, item.title asc
              )
              from (
                select
                  t.title,
                  t.due_at,
                  (t.due_at is not null and t.due_at < p_now) as is_overdue,
                  t.location,
                  t.preparation
                from tasks t
                where t.household_id = c.household_id
                  and t.module = 'personal'
                  and t.owner_member_id = c.member_id
                  and not t.is_tutorial
                  and t.status in ('pending', 'in_progress')
                  and t.due_at is not null
                  and t.due_at < (((p_now at time zone h.timezone)::date + 1)::timestamp at time zone h.timezone)
                order by t.due_at asc, t.title asc
                limit 30
              ) item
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

-- ---------------------------------------------------------------- preferências e contexto

drop function public.update_member_preferences(
  uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time
);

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
  p_weekly_summary_time time default null,
  p_daily_agenda_enabled boolean default null,
  p_daily_agenda_time time default null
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
    weekly_summary_time = coalesce(p_weekly_summary_time, weekly_summary_time),
    daily_agenda_enabled = coalesce(p_daily_agenda_enabled, daily_agenda_enabled),
    daily_agenda_time = coalesce(p_daily_agenda_time, daily_agenda_time)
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
        'weekly_time', to_char(v_member.weekly_summary_time, 'HH24:MI'),
        'agenda_enabled', v_member.daily_agenda_enabled,
        'agenda_time', to_char(v_member.daily_agenda_time, 'HH24:MI')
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
        'weekly_time', to_char(p_member.weekly_summary_time, 'HH24:MI'),
        'agenda_enabled', p_member.daily_agenda_enabled,
        'agenda_time', to_char(p_member.daily_agenda_time, 'HH24:MI')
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

revoke execute on function public.update_member_preferences(
  uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time, boolean, time
) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.update_member_preferences(
      uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time, boolean, time
    ) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.update_member_preferences(
      uuid, uuid, text, text, boolean, boolean, boolean, boolean, time, boolean, smallint, time, boolean, time
    ) to service_role;
  end if;
end;
$$;
