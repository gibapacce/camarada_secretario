-- Monitoramento minimalista de saúde (/api/health) e alertas proativos ao dono via Telegram.
-- Alertas são deduplicados por casa/tipo/dia em system_alerts para nunca repetir no mesmo dia.

create table public.system_alerts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  alert_type text not null
    check (alert_type in ('repeated_failures', 'no_reminders_24h', 'household_inactive')),
  deduplication_key text not null unique check (char_length(deduplication_key) <= 200),
  created_at timestamptz not null default now()
);

create index system_alerts_created_idx on public.system_alerts (created_at);

alter table public.system_alerts enable row level security;

-- ---------------------------------------------------------------- saúde do sistema (/api/health)

-- Retorna apenas contadores agregados e timestamps operacionais (sem dados pessoais ou títulos).
create function public.system_health(p_now timestamptz default now())
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  with metrics as (
    select
      max(sent_at) filter (where status = 'sent') as last_sent_at,
      count(*) filter (
        where status = 'failed' and last_attempt_at >= p_now - interval '24 hours'
      )::int as failed_last_24h,
      count(*) filter (
        where status = 'pending' and attempt_count > 0
      )::int as retrying_count,
      count(*) filter (
        where status = 'pending' and next_attempt_at < p_now - interval '15 minutes'
      )::int as pending_overdue,
      count(*) filter (
        where status = 'sending' and last_attempt_at < p_now - interval '15 minutes'
      )::int as stuck_sending
    from reminder_deliveries
  )
  select jsonb_build_object(
    'status', case
      when failed_last_24h >= 3 or pending_overdue > 0 or stuck_sending > 0 then 'degraded'
      else 'ok'
    end,
    'reminders', jsonb_build_object(
      'last_sent_at', last_sent_at,
      'failed_last_24h', failed_last_24h,
      'retrying_count', retrying_count,
      'pending_overdue', pending_overdue,
      'stuck_sending', stuck_sending
    )
  )
  from metrics;
$$;

-- ---------------------------------------------------------------- alertas proativos ao dono

-- Detecta falhas repetidas, ausência de lembretes em 24 h (com tarefas devidas) e casa inativa
-- por mais de 24 h. Respeita horário de silêncio e deduplica por casa/tipo/dia local.
create function public.claim_health_alerts(p_now timestamptz default now())
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_alerts jsonb;
begin
  with owners as (
    select
      h.id as household_id,
      h.created_at as household_created_at,
      h.timezone,
      to_char((p_now at time zone h.timezone)::date, 'YYYY-MM-DD') as local_day,
      m.telegram_chat_id as chat_id,
      m.persona_intensity as intensity
    from households h
    join household_members m
      on m.household_id = h.id
      and m.role = 'owner'
      and m.is_active
      and m.telegram_chat_id is not null
    where h.quiet_start = h.quiet_end
      or not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
  ),
  failure_stats as (
    select
      rd.household_id,
      count(*)::int as failed_count
    from reminder_deliveries rd
    where (rd.status = 'failed' or rd.attempt_count >= 3)
      and rd.last_attempt_at >= p_now - interval '24 hours'
    group by rd.household_id
  ),
  candidates as (
    -- 1. Falhas repetidas de envio nas últimas 24 h (>= 3)
    select
      o.household_id,
      'repeated_failures'::text as alert_type,
      'repeated_failures:' || o.household_id || ':' || o.local_day as dedup_key,
      o.chat_id,
      o.intensity,
      fs.failed_count
    from owners o
    join failure_stats fs on fs.household_id = o.household_id
    where fs.failed_count >= 3

    union all

    -- 2. Nenhum lembrete enviado em 24 h apesar de haver tarefa vencida com lembrete habilitado
    select
      o.household_id,
      'no_reminders_24h'::text as alert_type,
      'no_reminders_24h:' || o.household_id || ':' || o.local_day as dedup_key,
      o.chat_id,
      o.intensity,
      0::int as failed_count
    from owners o
    where not exists (
      select 1 from reminder_deliveries rd
      where rd.household_id = o.household_id
        and rd.status = 'sent'
        and rd.sent_at >= p_now - interval '24 hours'
    )
    and exists (
      select 1
      from tasks t
      join household_members tm
        on tm.household_id = t.household_id
        and tm.is_active
        and tm.telegram_chat_id is not null
        and (tm.remind_due or tm.remind_overdue)
        and (
          (t.module = 'home' and (t.assigned_to_member_id = tm.id or t.assigned_to_member_id is null))
          or (t.module = 'personal' and t.owner_member_id = tm.id)
        )
      where t.household_id = o.household_id
        and t.status in ('pending', 'in_progress')
        and not t.is_tutorial
        and t.due_at is not null
        and t.due_at <= p_now - interval '1 hour'
    )

    union all

    -- 3. Casa sem nenhuma atividade há mais de 24 h
    select
      o.household_id,
      'household_inactive'::text as alert_type,
      'household_inactive:' || o.household_id || ':' || o.local_day as dedup_key,
      o.chat_id,
      o.intensity,
      0::int as failed_count
    from owners o
    where o.household_created_at <= p_now - interval '24 hours'
      and not exists (
        select 1 from task_events te
        where te.household_id = o.household_id
          and te.created_at >= p_now - interval '24 hours'
      )
      and not exists (
        select 1 from tasks t
        where t.household_id = o.household_id
          and (t.created_at >= p_now - interval '24 hours' or t.updated_at >= p_now - interval '24 hours')
      )
      and not exists (
        select 1 from reminder_deliveries rd
        where rd.household_id = o.household_id
          and rd.sent_at >= p_now - interval '24 hours'
      )
      and not exists (
        select 1 from assistant_state ast
        where ast.household_id = o.household_id
          and ast.updated_at >= p_now - interval '24 hours'
      )
  ),
  inserted as (
    insert into system_alerts (household_id, alert_type, deduplication_key, created_at)
    select c.household_id, c.alert_type, c.dedup_key, p_now
    from candidates c
    on conflict (deduplication_key) do nothing
    returning id, deduplication_key
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', i.id,
        'alert_type', c.alert_type,
        'chat_id', c.chat_id,
        'intensity', c.intensity,
        'failed_count', c.failed_count
      )
      order by c.alert_type, c.chat_id
    ),
    '[]'::jsonb
  )
  into v_alerts
  from inserted i
  join candidates c on c.dedup_key = i.deduplication_key;

  return v_alerts;
end;
$$;

create function public.cleanup_health_alerts(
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
  delete from system_alerts
  where created_at < p_now - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- ---------------------------------------------------------------- permissões

revoke execute on function public.system_health(timestamptz) from public;
revoke execute on function public.claim_health_alerts(timestamptz) from public;
revoke execute on function public.cleanup_health_alerts(interval, timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.system_alerts from anon, authenticated;
    revoke execute on function public.system_health(timestamptz) from anon, authenticated;
    revoke execute on function public.claim_health_alerts(timestamptz) from anon, authenticated;
    revoke execute on function public.cleanup_health_alerts(interval, timestamptz)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.system_health(timestamptz) to service_role;
    grant execute on function public.claim_health_alerts(timestamptz) to service_role;
    grant execute on function public.cleanup_health_alerts(interval, timestamptz) to service_role;
  end if;
end;
$$;
