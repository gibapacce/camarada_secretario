-- Lembretes de compromissos (Agenda) citam local e "levar/preparar": o lote reservado pelo Cron
-- passa a trazer esses campos de cada tarefa. Só muda o JSON devolvido; a lógica é a anterior.

create or replace function public.claim_reminders(p_now timestamptz default now(), p_limit integer default 20)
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

  insert into reminder_deliveries (
    household_id, task_id, member_id, reminder_type, scheduled_for, next_attempt_at,
    deduplication_key, offset_minutes
  )
  select c.household_id, c.task_id, c.member_id, c.reminder_type, c.scheduled_for, p_now,
    c.deduplication_key, c.offset_minutes
  from _reminder_candidates(p_now) c
  on conflict (deduplication_key) do nothing;

  -- Fora do silêncio, o que não é mais candidato perdeu a validade.
  update reminder_deliveries d set status = 'cancelled'
  from households h
  where h.id = d.household_id
    and d.status in ('pending', 'sending')
    and d.next_attempt_at <= p_now
    and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
    and d.deduplication_key not in (select c.deduplication_key from _reminder_candidates(p_now) c);

  update reminder_deliveries set status = 'failed', last_error = 'max_attempts'
  where status = 'sending' and next_attempt_at <= p_now and attempt_count >= v_max_attempts;

  with picked as (
    select d.id from reminder_deliveries d
    join households h on h.id = d.household_id
    where d.status in ('pending', 'sending')
      and d.next_attempt_at <= p_now
      and d.attempt_count < v_max_attempts
      and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
    order by d.scheduled_for
    limit p_limit
    for update of d skip locked
  ), claimed as (
    update reminder_deliveries d set
      status = 'sending',
      attempt_count = d.attempt_count + 1,
      last_attempt_at = p_now,
      next_attempt_at = p_now + interval '10 minutes'
    from picked
    where d.id = picked.id
    returning d.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'type', c.reminder_type,
    'key', c.deduplication_key,
    'attempt', c.attempt_count,
    'scheduled_for', c.scheduled_for,
    'attempted_at', c.last_attempt_at,
    'offset_minutes', c.offset_minutes,
    'chat_id', m.telegram_chat_id,
    'intensity', m.persona_intensity,
    'timezone', h.timezone,
    'task', jsonb_build_object(
      'id', t.id,
      'title', t.title,
      'due_at', t.due_at,
      'module', t.module,
      'location', t.location,
      'preparation', t.preparation,
      'shared', t.module = 'home' and t.assigned_to_member_id is null
    )
  ) order by c.scheduled_for), '[]'::jsonb)
  into v_result
  from claimed c
  join household_members m on m.id = c.member_id
  join households h on h.id = c.household_id
  join tasks t on t.id = c.task_id;

  return v_result;
end;
$$;
