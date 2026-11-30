-- Botões do lembrete no Telegram: concluir a tarefa, adiar o aviso em 1 h ou até amanhã.
-- Adiar só muda a notificação da pessoa (um aviso 'snoozed'); o prazo e a recorrência não mudam.

alter table public.reminder_deliveries
  drop constraint reminder_deliveries_reminder_type_check,
  add constraint reminder_deliveries_reminder_type_check
    check (reminder_type in ('before_24h', 'before', 'due', 'overdue', 'snoozed'));

-- Prazo da tarefa quando o aviso foi gerado: um botão antigo detecta que o prazo mudou.
alter table public.reminder_deliveries add column task_due_at timestamptz;

update public.reminder_deliveries d set task_due_at = t.due_at
from public.tasks t where t.id = d.task_id;

create function public._reminder_set_due()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.task_due_at is null then
    select t.due_at into new.task_due_at from tasks t where t.id = new.task_id;
  end if;
  return new;
end;
$$;

create trigger reminder_deliveries_set_due
  before insert on public.reminder_deliveries
  for each row execute function public._reminder_set_due();

-- ---------------------------------------------------------------- avisos adiados

-- Enquanto há um aviso adiado esperando (ou já enviado para depois dos horários normais), os
-- avisos automáticos da mesma tarefa e pessoa ficam em silêncio: o adiado os substitui.
create function public._reminder_candidates_unmuted(p_now timestamptz)
returns table (
  household_id uuid,
  task_id uuid,
  member_id uuid,
  reminder_type text,
  scheduled_for timestamptz,
  deduplication_key text,
  offset_minutes integer
)
language sql
stable
set search_path = public, pg_temp
as $$
  select c.household_id, c.task_id, c.member_id, c.reminder_type, c.scheduled_for,
    c.deduplication_key, c.offset_minutes
  from _reminder_candidates(p_now) c
  where not exists (
    select 1 from reminder_deliveries s
    where s.reminder_type = 'snoozed'
      and s.task_id = c.task_id and s.member_id = c.member_id
      and (s.status in ('pending', 'sending')
        or (s.status = 'sent' and c.scheduled_for <= s.scheduled_for))
  );
$$;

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
  from _reminder_candidates_unmuted(p_now) c
  on conflict (deduplication_key) do nothing;

  -- Fora do silêncio, o que não é mais candidato perdeu a validade. Avisos adiados não são
  -- candidatos: têm a própria regra, logo abaixo.
  update reminder_deliveries d set status = 'cancelled'
  from households h
  where h.id = d.household_id
    and d.reminder_type <> 'snoozed'
    and d.status in ('pending', 'sending')
    and d.next_attempt_at <= p_now
    and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
    and d.deduplication_key not in (select c.deduplication_key from _reminder_candidates_unmuted(p_now) c);

  -- Aviso adiado perde a validade se a tarefa foi concluída, cancelada, teve o prazo alterado ou
  -- deixou de ser da pessoa.
  update reminder_deliveries d set status = 'cancelled'
  from tasks t, household_members m
  where d.reminder_type = 'snoozed'
    and d.status in ('pending', 'sending')
    and t.id = d.task_id and m.id = d.member_id
    and (
      t.status not in ('pending', 'in_progress')
      or t.due_at is distinct from d.task_due_at
      or not m.is_active
      or m.telegram_chat_id is null
      or not case t.module
        when 'personal' then t.owner_member_id = m.id
        else t.assigned_to_member_id = m.id or t.assigned_to_member_id is null
      end
    );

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
    -- O aviso adiado usa o texto de "no prazo" ou de "atraso", conforme o prazo já passou.
    'type', case
      when c.reminder_type <> 'snoozed' then c.reminder_type
      when t.due_at <= c.last_attempt_at then 'overdue'
      else 'due'
    end,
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

-- ---------------------------------------------------------------- ação pelo botão

-- Resultado: {ok: true, result: 'completed' | 'snoozed' | 'stale', ...} ou {ok: false, error}.
-- 'stale' (reason: completed, cancelled ou changed) quando o lembrete já não vale. Tudo roda na
-- mesma transação, com a tarefa travada; um toque repetido nunca repete a ação.
create function public.reminder_action(
  p_delivery_id uuid,
  p_telegram_user_id bigint,
  p_action text,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_d reminder_deliveries;
  v_m household_members;
  v_h households;
  v_task tasks;
  v_done jsonb;
  v_key text;
  v_new uuid;
  v_until timestamptz;
  v_mine boolean;
begin
  if p_action is null or p_action not in ('complete', 'snooze_1h', 'snooze_tomorrow') then
    perform _fail('invalid_input', 'p_action');
  end if;

  -- Só a pessoa a quem o aviso foi enviado pode agir.
  select d.* into v_d
  from reminder_deliveries d
  join household_members m on m.id = d.member_id
  where d.id = p_delivery_id and d.status in ('sending', 'sent')
    and m.telegram_user_id = p_telegram_user_id and m.is_active;
  if not found then
    return '{"ok": false, "error": "reminder_not_found"}'::jsonb;
  end if;

  select * into v_m from household_members where id = v_d.member_id;
  select * into v_h from households where id = v_d.household_id;
  select * into v_task from tasks where id = v_d.task_id for update;
  if not found then
    return '{"ok": false, "error": "reminder_not_found"}'::jsonb;
  end if;

  v_mine := case v_task.module
    when 'personal' then v_task.owner_member_id = v_m.id
    else v_task.assigned_to_member_id = v_m.id or v_task.assigned_to_member_id is null
  end;

  if v_task.status = 'completed' then
    return jsonb_build_object('ok', true, 'result', 'stale', 'reason', 'completed',
      'task', _task_json(v_task));
  elsif v_task.status = 'cancelled' then
    return jsonb_build_object('ok', true, 'result', 'stale', 'reason', 'cancelled',
      'task', _task_json(v_task));
  elsif v_task.due_at is distinct from v_d.task_due_at or not v_mine then
    return jsonb_build_object('ok', true, 'result', 'stale', 'reason', 'changed',
      'task', _task_json(v_task));
  end if;

  if p_action = 'complete' then
    v_done := complete_task(v_m.household_id, v_m.id, v_task.id, null);
    if v_done ->> 'ok' <> 'true' then
      return jsonb_build_object('ok', false, 'error', coalesce(v_done ->> 'error', 'reminder_not_found'));
    end if;
    return jsonb_build_object('ok', true, 'result', 'completed',
      'task', v_done -> 'task', 'next_task', v_done -> 'next_task');
  end if;

  -- Amanhã = a hora do lembrete de atraso da casa (manhã), no fuso da casa.
  v_until := case p_action
    when 'snooze_1h' then p_now + interval '1 hour'
    else (((p_now at time zone v_h.timezone)::date + 1) + v_h.overdue_reminder_time)
      at time zone v_h.timezone
  end;
  v_key := 'snooze:' || v_d.id || ':' || p_action;

  insert into reminder_deliveries (
    household_id, task_id, member_id, reminder_type, scheduled_for, next_attempt_at,
    deduplication_key, task_due_at
  )
  values (v_d.household_id, v_d.task_id, v_d.member_id, 'snoozed', v_until, v_until, v_key,
    v_task.due_at)
  on conflict (deduplication_key) do nothing
  returning id into v_new;

  if v_new is null then
    select scheduled_for into v_until from reminder_deliveries where deduplication_key = v_key;
    return jsonb_build_object('ok', true, 'result', 'snoozed', 'until', v_until,
      'action', p_action, 'replayed', true, 'task', _task_json(v_task));
  end if;

  -- Um novo adiamento substitui o anterior ainda pendente.
  update reminder_deliveries set status = 'cancelled'
  where task_id = v_d.task_id and member_id = v_d.member_id
    and reminder_type = 'snoozed' and status in ('pending', 'sending') and id <> v_new;

  return jsonb_build_object('ok', true, 'result', 'snoozed', 'until', v_until,
    'action', p_action, 'task', _task_json(v_task));
end;
$$;

-- ---------------------------------------------------------------- permissões

revoke execute on function public._reminder_candidates_unmuted(timestamptz) from public;
revoke execute on function public.reminder_action(uuid, bigint, text, timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public._reminder_candidates_unmuted(timestamptz)
      from anon, authenticated;
    revoke execute on function public.reminder_action(uuid, bigint, text, timestamptz)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public._reminder_candidates_unmuted(timestamptz) to service_role;
    grant execute on function public.reminder_action(uuid, bigint, text, timestamptz)
      to service_role;
  end if;
end;
$$;
