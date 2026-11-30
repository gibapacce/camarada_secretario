-- Lembretes com antecedência configurável por tarefa.
-- tasks.remind_before_minutes: até 3 avisos, cada um de 5 min a 7 dias antes do prazo. Cada aviso
-- é um lembrete do tipo 'before' (chave única por tarefa + pessoa + prazo + antecedência), calculado
-- no fuso da casa e fora do horário de silêncio. Mudar o prazo ou as antecedências cancela os
-- avisos pendentes antigos; concluir ou cancelar a tarefa também.

create function public._remind_offsets_ok(p_offsets integer[])
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_offsets is not null
    and cardinality(p_offsets) <= 3
    and not exists (select 1 from unnest(p_offsets) x where x is null or x not between 5 and 10080)
    and cardinality(p_offsets) = (select count(distinct x) from unnest(p_offsets) x);
$$;

-- Aceita um array JSON de inteiros (null/ausente = nenhum aviso) e devolve ordenado. Valor fora
-- do limite, não inteiro ou repetido é entrada inválida.
create function public._offsets_from_json(p_offsets jsonb)
returns integer[]
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_result integer[];
begin
  if p_offsets is null or jsonb_typeof(p_offsets) = 'null' then
    return '{}';
  end if;
  if jsonb_typeof(p_offsets) <> 'array'
    or exists (
      select 1 from jsonb_array_elements(p_offsets) e
      where jsonb_typeof(e) <> 'number' or (e #>> '{}')::numeric <> trunc((e #>> '{}')::numeric)
    ) then
    perform _fail('invalid_input', 'remind_before_minutes');
  end if;
  select coalesce(array_agg(distinct (e #>> '{}')::numeric::integer order by (e #>> '{}')::numeric::integer), '{}')
  into v_result
  from jsonb_array_elements(p_offsets) e
  where (e #>> '{}')::numeric between -1 and 100000000;
  if cardinality(v_result) <> jsonb_array_length(p_offsets) or not _remind_offsets_ok(v_result) then
    perform _fail('invalid_input', 'remind_before_minutes');
  end if;
  return v_result;
end;
$$;

alter table public.tasks add column remind_before_minutes integer[] not null default '{}';
alter table public.tasks
  add constraint tasks_remind_before_check check (public._remind_offsets_ok(remind_before_minutes));

alter table public.reminder_deliveries add column offset_minutes integer;
alter table public.reminder_deliveries drop constraint reminder_deliveries_reminder_type_check;
alter table public.reminder_deliveries
  add constraint reminder_deliveries_reminder_type_check
    check (reminder_type in ('before_24h', 'before', 'due', 'overdue')),
  add constraint reminder_deliveries_offset_check
    check ((reminder_type = 'before') = (offset_minutes is not null));

-- ---------------------------------------------------------------- histórico e recorrência

create or replace function public._task_snapshot(p_task public.tasks)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'title', p_task.title,
    'description', p_task.description,
    'status', p_task.status,
    'priority', p_task.priority,
    'effort', p_task.effort,
    'category', p_task.category,
    'room', p_task.room,
    'assigned_to_member_id', p_task.assigned_to_member_id,
    'due_at', p_task.due_at,
    'remind_before_minutes', to_jsonb(p_task.remind_before_minutes),
    'completed_at', p_task.completed_at,
    'completed_by_member_id', p_task.completed_by_member_id
  );
$$;

create or replace function public._spawn_next_occurrence(p_task public.tasks)
returns public.tasks
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_rule task_recurrence_rules;
  v_timezone text;
  v_due timestamptz;
  v_next tasks;
begin
  if p_task.recurrence_rule_id is null then
    return null;
  end if;
  select * into v_rule from task_recurrence_rules where id = p_task.recurrence_rule_id for update;
  if not v_rule.is_active then
    return null;
  end if;
  select timezone into v_timezone from households where id = p_task.household_id;
  v_due := _next_occurrence(v_rule, v_timezone, greatest(coalesce(p_task.due_at, now()), now()));
  if v_due is null then
    return null;
  end if;

  select * into v_next from tasks
  where recurrence_rule_id = v_rule.id and due_at = v_due
  for update;

  if found and v_next.status = 'cancelled' then
    update tasks set status = 'pending', updated_at = now() where id = v_next.id
    returning * into v_next;
    insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
    values (v_next.household_id, v_next.id, null, 'reopened',
      '{"status": "cancelled"}'::jsonb, '{"status": "pending"}'::jsonb);
  elsif not found then
    insert into tasks (
      household_id, title, description, priority, effort, is_tutorial, category, room,
      assigned_to_member_id, created_by_member_id, due_at, recurrence_rule_id,
      module, owner_member_id, remind_before_minutes
    )
    values (
      p_task.household_id, p_task.title, p_task.description, p_task.priority, p_task.effort,
      p_task.is_tutorial, p_task.category, p_task.room, p_task.assigned_to_member_id,
      p_task.created_by_member_id, v_due, v_rule.id, p_task.module, p_task.owner_member_id,
      p_task.remind_before_minutes
    )
    returning * into v_next;
    insert into task_events (household_id, task_id, actor_member_id, event_type, new_values)
    values (v_next.household_id, v_next.id, null, 'created', _task_snapshot(v_next));
  end if;

  update task_recurrence_rules set next_occurrence_at = v_due where id = v_rule.id;
  return v_next;
end;
$$;

-- ---------------------------------------------------------------- comandos

drop function public.create_task(
  uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text
);

create function public.create_task(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_title text,
  p_description text default null,
  p_assigned_to_member_id uuid default null,
  p_due_at timestamptz default null,
  p_priority text default 'normal',
  p_effort integer default null,
  p_category text default null,
  p_room text default null,
  p_is_tutorial boolean default false,
  p_recurrence jsonb default null,
  p_idempotency_key text default null,
  p_module text default 'home',
  p_remind_before_minutes jsonb default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_rule task_recurrence_rules;
  v_timezone text;
  v_due timestamptz := p_due_at;
  v_task tasks;
  v_result jsonb;
  v_module text := coalesce(p_module, 'home');
  v_offsets integer[] := _offsets_from_json(p_remind_before_minutes);
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  if v_module not in ('home', 'personal') then
    perform _fail('invalid_input', 'p_module');
  end if;
  if v_module = 'personal' and (p_assigned_to_member_id is not null or coalesce(p_is_tutorial, false)) then
    perform _fail('invalid_input', 'item pessoal não tem responsável nem é de treino');
  end if;
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if p_assigned_to_member_id is not null then
    perform _assert_member(p_household_id, p_assigned_to_member_id, 'invalid_assignee');
  end if;

  if p_recurrence is not null then
    if p_due_at is not null then
      perform _fail('invalid_input', 'use due_at ou recorrência, não ambos');
    end if;
    select timezone into v_timezone from households where id = p_household_id;
    insert into task_recurrence_rules (
      household_id, frequency, interval_count, by_weekday, day_of_month, local_time, starts_on
    )
    values (
      p_household_id,
      p_recurrence ->> 'frequency',
      coalesce((p_recurrence ->> 'interval')::smallint, 1),
      case when jsonb_typeof(p_recurrence -> 'by_weekday') = 'array' then
        array(select jsonb_array_elements_text(p_recurrence -> 'by_weekday')::smallint)
      end,
      (p_recurrence ->> 'day_of_month')::smallint,
      (p_recurrence ->> 'local_time')::time,
      coalesce((p_recurrence ->> 'starts_on')::date, (now() at time zone v_timezone)::date)
    )
    returning * into v_rule;
    v_due := _next_occurrence(v_rule, v_timezone, now());
    if v_due is null then
      perform _fail('invalid_input', 'recorrência sem ocorrências');
    end if;
    update task_recurrence_rules set next_occurrence_at = v_due where id = v_rule.id;
  end if;

  insert into tasks (
    household_id, title, description, priority, effort, is_tutorial, category, room,
    assigned_to_member_id, created_by_member_id, due_at, recurrence_rule_id,
    module, owner_member_id, remind_before_minutes
  )
  values (
    p_household_id, btrim(p_title), nullif(btrim(p_description), ''),
    coalesce(p_priority, 'normal'), p_effort, coalesce(p_is_tutorial, false),
    nullif(btrim(p_category), ''), nullif(btrim(p_room), ''),
    p_assigned_to_member_id, p_actor_member_id, v_due, v_rule.id,
    v_module, case when v_module = 'personal' then p_actor_member_id end, v_offsets
  )
  returning * into v_task;

  insert into task_events (household_id, task_id, actor_member_id, event_type, new_values)
  values (p_household_id, v_task.id, p_actor_member_id, 'created', _task_snapshot(v_task));

  v_result := jsonb_build_object('ok', true, 'event', 'task_created', 'task', _task_json(v_task));
  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

create or replace function public.update_task(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_task_id uuid,
  p_changes jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  c_allowed constant text[] := array[
    'title', 'description', 'assigned_to_member_id', 'due_at', 'priority', 'effort', 'category', 'room',
    'remind_before_minutes'
  ];
  v_replay jsonb;
  v_task tasks;
  v_updated tasks;
  v_before jsonb;
  v_after jsonb;
  v_old jsonb := '{}'::jsonb;
  v_new jsonb := '{}'::jsonb;
  v_key text;
  v_offsets integer[];
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  if jsonb_typeof(p_changes) is distinct from 'object' or exists (
    select 1 from jsonb_object_keys(p_changes) k where k <> all (c_allowed)
  ) then
    perform _fail('invalid_input', 'p_changes');
  end if;
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;
  if p_changes ? 'assigned_to_member_id' and p_changes ->> 'assigned_to_member_id' is not null then
    perform _assert_member(p_household_id, (p_changes ->> 'assigned_to_member_id')::uuid, 'invalid_assignee');
  end if;
  if p_changes ? 'remind_before_minutes' then
    v_offsets := _offsets_from_json(p_changes -> 'remind_before_minutes');
  end if;

  select * into v_task from tasks
  where id = p_task_id and household_id = p_household_id
    and (module = 'home' or owner_member_id = p_actor_member_id)
  for update;

  if not found then
    v_result := '{"ok": false, "error": "task_not_found"}'::jsonb;
  else
    if v_task.module = 'personal' and p_changes ->> 'assigned_to_member_id' is not null then
      perform _fail('invalid_input', 'item pessoal não tem responsável');
    end if;

    update tasks set
      title = case when p_changes ? 'title' then btrim(p_changes ->> 'title') else title end,
      description = case when p_changes ? 'description'
        then nullif(btrim(p_changes ->> 'description'), '') else description end,
      assigned_to_member_id = case when p_changes ? 'assigned_to_member_id'
        then (p_changes ->> 'assigned_to_member_id')::uuid else assigned_to_member_id end,
      due_at = case when p_changes ? 'due_at' then (p_changes ->> 'due_at')::timestamptz else due_at end,
      priority = case when p_changes ? 'priority' then p_changes ->> 'priority' else priority end,
      effort = case when p_changes ? 'effort' then (p_changes ->> 'effort')::smallint else effort end,
      category = case when p_changes ? 'category'
        then nullif(btrim(p_changes ->> 'category'), '') else category end,
      room = case when p_changes ? 'room' then nullif(btrim(p_changes ->> 'room'), '') else room end,
      remind_before_minutes = case when p_changes ? 'remind_before_minutes'
        then v_offsets else remind_before_minutes end
    where id = v_task.id
    returning * into v_updated;

    v_before := _task_snapshot(v_task);
    v_after := _task_snapshot(v_updated);
    foreach v_key in array c_allowed loop
      if v_before -> v_key is distinct from v_after -> v_key then
        v_old := v_old || jsonb_build_object(v_key, v_before -> v_key);
        v_new := v_new || jsonb_build_object(v_key, v_after -> v_key);
      end if;
    end loop;

    if v_new = '{}'::jsonb then
      v_result := jsonb_build_object('ok', true, 'event', 'task_unchanged', 'task', _task_json(v_task));
    else
      update tasks set updated_at = now() where id = v_task.id returning * into v_updated;
      insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
      values (p_household_id, v_task.id, p_actor_member_id, 'updated', v_old, v_new);
      v_result := jsonb_build_object(
        'ok', true, 'event', 'task_updated', 'task', _task_json(v_updated), 'changes', v_new
      );
    end if;
  end if;

  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

-- Desfazer também restaura as antecedências dos avisos.
create or replace function public.undo_last_action(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_window_minutes integer default 15,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_event task_events;
  v_task tasks;
  v_restored tasks;
  v_restore jsonb;
  v_extra jsonb := '{}'::jsonb;
  v_next tasks;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select e.* into v_event
  from task_events e
  where e.household_id = p_household_id
    and e.actor_member_id = p_actor_member_id
    and e.event_type <> 'undone'
    and not exists (select 1 from task_events u where u.undoes_event_id = e.id)
  order by e.seq desc
  limit 1;

  if not found
    or v_event.created_at < now() - make_interval(mins => least(greatest(p_window_minutes, 1), 60)) then
    v_result := '{"ok": false, "error": "nothing_to_undo"}'::jsonb;
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
  end if;

  select * into v_task from tasks where id = v_event.task_id for update;

  if exists (
    select 1 from task_events later
    where later.task_id = v_event.task_id
      and later.seq > v_event.seq
      and later.event_type <> 'undone'
      and not exists (select 1 from task_events u where u.undoes_event_id = later.id)
  ) then
    v_result := jsonb_build_object('ok', false, 'error', 'undo_conflict', 'task', _task_json(v_task));
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
  end if;

  v_restore := case v_event.event_type
    when 'created' then '{"status": "cancelled"}'::jsonb
    else v_event.old_values - 'next_task_id' - 'recurrence_stopped'
  end;
  v_restored := jsonb_populate_record(v_task, v_restore);

  update tasks set
    title = v_restored.title,
    description = v_restored.description,
    status = v_restored.status,
    priority = v_restored.priority,
    effort = v_restored.effort,
    category = v_restored.category,
    room = v_restored.room,
    assigned_to_member_id = v_restored.assigned_to_member_id,
    due_at = v_restored.due_at,
    remind_before_minutes = v_restored.remind_before_minutes,
    completed_at = v_restored.completed_at,
    completed_by_member_id = v_restored.completed_by_member_id,
    updated_at = now()
  where id = v_task.id
  returning * into v_restored;

  -- Efeitos colaterais: próxima ocorrência gerada automaticamente e série encerrada.
  if v_event.new_values ->> 'next_task_id' is not null then
    select * into v_next from tasks
    where id = (v_event.new_values ->> 'next_task_id')::uuid
    for update;
    if found and v_next.status = 'pending' and not exists (
      select 1 from task_events e
      where e.task_id = v_next.id and (e.actor_member_id is not null or e.event_type not in ('created', 'reopened'))
    ) then
      update tasks set status = 'cancelled', updated_at = now() where id = v_next.id;
      insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
      values (p_household_id, v_next.id, null, 'cancelled',
        '{"status": "pending"}'::jsonb, '{"status": "cancelled", "reason": "undo"}'::jsonb);
      v_extra := v_extra || jsonb_build_object('cancelled_next_task_id', v_next.id);
    end if;
  end if;
  if (v_event.new_values ->> 'recurrence_stopped')::boolean
    or (v_event.event_type = 'created' and v_task.recurrence_rule_id is not null) then
    update task_recurrence_rules
    set is_active = (v_event.event_type <> 'created')
    where id = v_task.recurrence_rule_id;
    v_extra := v_extra || jsonb_build_object('recurrence_active', v_event.event_type <> 'created');
  end if;

  insert into task_events (
    household_id, task_id, actor_member_id, event_type, old_values, new_values, undoes_event_id
  )
  values (
    p_household_id, v_task.id, p_actor_member_id, 'undone',
    (select jsonb_object_agg(k, _task_snapshot(v_task) -> k) from jsonb_object_keys(v_restore) k),
    v_restore || v_extra,
    v_event.id
  );

  v_result := jsonb_build_object(
    'ok', true, 'event', 'action_undone', 'undone_event_type', v_event.event_type,
    'task', _task_json(v_restored)
  ) || v_extra;
  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

-- ---------------------------------------------------------------- lembretes

drop function public._reminder_candidates(timestamptz);

-- Além dos lembretes anteriores, gera um aviso 'before' por antecedência da tarefa. O horário
-- nunca fica depois do prazo: se cair no silêncio, vai para o limite mais próximo que ainda seja
-- anterior ao prazo, ou para o fim do silêncio anterior. Não sai junto do lembrete do prazo.
create function public._reminder_candidates(p_now timestamptz)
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
  with base as (
    select
      t.household_id, t.id as task_id, t.due_at, t.created_at, m.id as member_id,
      -- O prazo entra na chave: mudar o prazo gera um lembrete novo e cancela o antigo.
      extract(epoch from t.due_at)::bigint as due_epoch,
      t.remind_before_minutes,
      m.remind_before_24h, m.remind_due, m.remind_overdue,
      h.timezone as tz, h.quiet_start, h.quiet_end, h.overdue_reminder_time,
      h.overdue_reminder_days,
      (p_now at time zone h.timezone)::date as today,
      _quiet_earlier(t.due_at, h.timezone, h.quiet_start, h.quiet_end) as due_slot,
      _quiet_nearest(t.due_at - interval '24 hours', h.timezone, h.quiet_start, h.quiet_end)
        as before_slot
    from tasks t
    join households h on h.id = t.household_id
    join household_members m
      on m.household_id = t.household_id
      and m.is_active
      and m.telegram_chat_id is not null
      and case t.module
        when 'personal' then t.owner_member_id = m.id
        else t.assigned_to_member_id = m.id or t.assigned_to_member_id is null
      end
    where t.status in ('pending', 'in_progress')
      and not t.is_tutorial
      and t.due_at is not null
      and t.due_at > p_now - interval '366 days'
      and t.due_at < p_now + interval '8 days'
      and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
  ), custom as (
    select b.*, o.mins,
      case
        when n.slot < b.due_at then n.slot
        else _quiet_earlier(b.due_at - make_interval(mins => o.mins), b.tz, b.quiet_start, b.quiet_end)
      end as slot
    from base b
    cross join lateral unnest(b.remind_before_minutes) as o(mins)
    cross join lateral (
      select _quiet_nearest(
        b.due_at - make_interval(mins => o.mins), b.tz, b.quiet_start, b.quiet_end
      ) as slot
    ) n
  )
  select b.household_id, b.task_id, b.member_id, 'before_24h', b.before_slot,
    'before_24h:' || b.task_id || ':' || b.member_id || ':' || b.due_epoch,
    null::integer
  from base b
  where b.remind_before_24h
    and b.due_at < p_now + interval '2 days'
    and p_now >= b.before_slot and p_now < b.due_at and b.created_at <= b.before_slot
    -- Se o lembrete do prazo sai antes, junto ou já chegou a hora dele, o de 24 h seria repetido.
    and not (b.remind_due and (b.due_slot <= b.before_slot or p_now >= b.due_slot))
  union all
  select c.household_id, c.task_id, c.member_id, 'before', c.slot,
    'before:' || c.task_id || ':' || c.member_id || ':' || c.due_epoch || ':' || c.mins,
    c.mins
  from custom c
  where p_now >= c.slot and p_now < c.due_at and c.created_at <= c.slot
    and not (c.remind_due and (c.due_slot <= c.slot or p_now >= c.due_slot))
  union all
  select b.household_id, b.task_id, b.member_id, 'due', b.due_slot,
    'due:' || b.task_id || ':' || b.member_id || ':' || b.due_epoch,
    null::integer
  from base b
  where b.remind_due
    and b.due_at < p_now + interval '2 days'
    and p_now >= b.due_slot and p_now < b.due_at + interval '2 hours'
    and b.created_at <= b.due_slot
  union all
  select b.household_id, b.task_id, b.member_id, 'overdue',
    (b.today + b.overdue_reminder_time) at time zone b.tz,
    'overdue:' || b.task_id || ':' || b.member_id || ':' || to_char(b.today, 'YYYY-MM-DD'),
    null::integer
  from base b
  where b.remind_overdue
    and b.due_at < b.today::timestamp at time zone b.tz
    and (
      b.overdue_reminder_days = 0
      or b.due_at >= (b.today - b.overdue_reminder_days)::timestamp at time zone b.tz
    )
    and p_now >= (b.today + b.overdue_reminder_time) at time zone b.tz;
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

-- ---------------------------------------------------------------- permissões

revoke execute on function public._remind_offsets_ok(integer[]) from public;
revoke execute on function public._offsets_from_json(jsonb) from public;
revoke execute on function public._reminder_candidates(timestamptz) from public;
revoke execute on function public.create_task(
  uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text, jsonb
) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public._remind_offsets_ok(integer[]) from anon, authenticated;
    revoke execute on function public._offsets_from_json(jsonb) from anon, authenticated;
    revoke execute on function public._reminder_candidates(timestamptz) from anon, authenticated;
    revoke execute on function public.create_task(
      uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text, jsonb
    ) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public._remind_offsets_ok(integer[]) to service_role;
    grant execute on function public._offsets_from_json(jsonb) to service_role;
    grant execute on function public._reminder_candidates(timestamptz) to service_role;
    grant execute on function public.create_task(
      uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text, jsonb
    ) to service_role;
  end if;
end;
$$;
