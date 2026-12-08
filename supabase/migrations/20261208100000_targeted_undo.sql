-- Desfazer direcionado: permite reverter uma ação específica (por tarefa/estado ou lote) sem
-- nunca alterar outra tarefa modificada depois. Quando nenhum alvo é informado (ex.: comando de
-- texto "desfazer"), mantém o comportamento de reverter a última ação da pessoa.

create function public._undo_event(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_event task_events,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_task tasks;
  v_restored tasks;
  v_restore jsonb;
  v_extra jsonb := '{}'::jsonb;
  v_next tasks;
begin
  select * into v_task from tasks where id = p_event.task_id for update;
  if not found then
    return '{"ok": false, "error": "nothing_to_undo"}'::jsonb;
  end if;

  if exists (
    select 1 from task_events later
    where later.task_id = p_event.task_id
      and later.seq > p_event.seq
      and later.event_type <> 'undone'
      and not exists (select 1 from task_events u where u.undoes_event_id = later.id)
  ) or (p_expected_updated_at is not null and v_task.updated_at is distinct from p_expected_updated_at) then
    return jsonb_build_object('ok', false, 'error', 'undo_conflict', 'task', _task_json(v_task));
  end if;

  v_restore := case p_event.event_type
    when 'created' then '{"status": "cancelled"}'::jsonb
    else p_event.old_values - 'next_task_id' - 'recurrence_stopped'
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
    location = v_restored.location,
    preparation = v_restored.preparation,
    assigned_to_member_id = v_restored.assigned_to_member_id,
    due_at = v_restored.due_at,
    remind_before_minutes = v_restored.remind_before_minutes,
    reminder_mode = v_restored.reminder_mode,
    remind_at_due = v_restored.remind_at_due,
    completed_at = v_restored.completed_at,
    completed_by_member_id = v_restored.completed_by_member_id,
    updated_at = now()
  where id = v_task.id
  returning * into v_restored;

  -- Efeitos colaterais: próxima ocorrência gerada automaticamente e série encerrada.
  if p_event.new_values ->> 'next_task_id' is not null then
    select * into v_next from tasks
    where id = (p_event.new_values ->> 'next_task_id')::uuid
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
  if (p_event.new_values ->> 'recurrence_stopped')::boolean
    or (p_event.event_type = 'created' and v_task.recurrence_rule_id is not null) then
    update task_recurrence_rules
    set is_active = (p_event.event_type <> 'created')
    where id = v_task.recurrence_rule_id;
    v_extra := v_extra || jsonb_build_object('recurrence_active', p_event.event_type <> 'created');
  end if;

  insert into task_events (
    household_id, task_id, actor_member_id, event_type, old_values, new_values, undoes_event_id
  )
  values (
    p_household_id, v_task.id, p_actor_member_id, 'undone',
    (select jsonb_object_agg(k, _task_snapshot(v_task) -> k) from jsonb_object_keys(v_restore) k),
    v_restore || v_extra,
    p_event.id
  );

  return jsonb_build_object(
    'ok', true, 'event', 'action_undone', 'undone_event_type', p_event.event_type,
    'task', _task_json(v_restored)
  ) || v_extra;
end;
$$;

drop function public.undo_last_action(uuid, uuid, integer, text);

create function public.undo_last_action(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_window_minutes integer default 15,
  p_idempotency_key text default null,
  p_task_id uuid default null,
  p_batch_id uuid default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_window interval := make_interval(mins => least(greatest(p_window_minutes, 1), 60));
  v_last task_events;
  v_event task_events;
  v_task tasks;
  v_restored tasks;
  v_tasks jsonb := '[]'::jsonb;
  v_batch_id uuid;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  if p_task_id is not null and p_batch_id is not null then
    perform _fail('invalid_input', 'target');
  end if;

  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  -- Alvo por tarefa específica (ex.: botão "Desfazer" do painel ou de uma ação isolada no chat).
  if p_task_id is not null then
    select e.* into v_last
    from task_events e
    where e.household_id = p_household_id
      and e.task_id = p_task_id
      and e.actor_member_id = p_actor_member_id
      and e.event_type <> 'undone'
      and not exists (select 1 from task_events u where u.undoes_event_id = e.id)
    order by e.seq desc
    limit 1;
    if not found or v_last.created_at < now() - v_window then
      v_result := '{"ok": false, "error": "nothing_to_undo"}'::jsonb;
      perform _idem_finish(p_idempotency_key, v_result);
      return v_result;
    end if;

    v_result := _undo_event(p_household_id, p_actor_member_id, v_last, p_expected_updated_at);
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
  end if;

  -- Alvo por lote específico ou última ação geral da pessoa.
  if p_batch_id is not null then
    select e.* into v_last
    from task_events e
    where e.household_id = p_household_id
      and e.actor_member_id = p_actor_member_id
      and e.batch_id = p_batch_id
      and e.event_type <> 'undone'
      and not exists (select 1 from task_events u where u.undoes_event_id = e.id)
    order by e.seq desc
    limit 1;
  else
    select e.* into v_last
    from task_events e
    where e.household_id = p_household_id
      and e.actor_member_id = p_actor_member_id
      and e.event_type <> 'undone'
      and not exists (select 1 from task_events u where u.undoes_event_id = e.id)
    order by e.seq desc
    limit 1;
  end if;

  if not found or v_last.created_at < now() - v_window then
    v_result := '{"ok": false, "error": "nothing_to_undo"}'::jsonb;
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
  end if;

  v_batch_id := v_last.batch_id;
  if v_batch_id is null then
    v_result := _undo_event(p_household_id, p_actor_member_id, v_last, null);
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
  end if;

  -- Lote: todos os itens ou nenhum.
  for v_event in
    select e.* from task_events e
    where e.batch_id = v_batch_id
      and not exists (select 1 from task_events u where u.undoes_event_id = e.id)
    order by e.seq
  loop
    select * into v_task from tasks where id = v_event.task_id for update;
    if exists (
      select 1 from task_events later
      where later.task_id = v_event.task_id
        and later.seq > v_event.seq
        and later.event_type <> 'undone'
        and not exists (select 1 from task_events u where u.undoes_event_id = later.id)
    ) then
      raise exception using errcode = 'P0002', message = v_task.id::text;
    end if;

    update tasks set status = 'cancelled', updated_at = now()
    where id = v_task.id
    returning * into v_restored;
    insert into task_events (
      household_id, task_id, actor_member_id, event_type, old_values, new_values, undoes_event_id
    )
    values (
      p_household_id, v_task.id, p_actor_member_id, 'undone',
      jsonb_build_object('status', v_task.status), '{"status": "cancelled"}'::jsonb, v_event.id
    );
    v_tasks := v_tasks || jsonb_build_array(_task_json(v_restored));
  end loop;

  v_result := jsonb_build_object(
    'ok', true, 'event', 'action_undone', 'undone_event_type', 'created',
    'task', v_tasks -> 0, 'tasks', v_tasks, 'batch_id', v_batch_id
  );
  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
exception
  when sqlstate 'P0002' then
    -- O bloco de exceção já desfez os cancelamentos parciais; a chave volta a ser reservada aqui.
    select * into v_task from tasks where id = sqlerrm::uuid;
    v_result := jsonb_build_object('ok', false, 'error', 'undo_conflict', 'task', _task_json(v_task));
    perform _idem_begin(p_household_id, p_idempotency_key);
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
end;
$$;

revoke execute on function public._undo_event(uuid, uuid, task_events, timestamptz) from public;
revoke execute on function public.undo_last_action(uuid, uuid, integer, text, uuid, uuid, timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public._undo_event(uuid, uuid, task_events, timestamptz)
      from anon, authenticated;
    revoke execute on function public.undo_last_action(uuid, uuid, integer, text, uuid, uuid, timestamptz)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.undo_last_action(uuid, uuid, integer, text, uuid, uuid, timestamptz)
      to service_role;
  end if;
end;
$$;
