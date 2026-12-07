-- Lote de criações: vários itens pedidos numa mesma mensagem ("me lembra de X às 9h e Y às 14h").
--   create_tasks grava o lote numa transação só (tudo ou nada) e marca os eventos 'created' com o
--   mesmo batch_id.
--   undo_last_action: se a última ação da pessoa foi um lote, cancela todos os itens dele de uma vez;
--   se algum item foi mexido depois por outra pessoa, nada é desfeito (undo_conflict).
-- A lógica de desfazer uma ação isolada continua em _undo_single_action (a antiga undo_last_action).

alter table public.task_events add column batch_id uuid;
create index task_events_batch_idx on public.task_events (batch_id) where batch_id is not null;

-- ---------------------------------------------------------------- criar em lote

create function public.create_tasks(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_items jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_batch uuid := gen_random_uuid();
  v_item jsonb;
  v_created jsonb;
  v_tasks jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  if jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items) not between 1 and 10 then
    perform _fail('invalid_input', 'p_items');
  end if;
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  for v_item in select value from jsonb_array_elements(p_items) with ordinality order by ordinality loop
    if jsonb_typeof(v_item) is distinct from 'object' then
      perform _fail('invalid_input', 'p_items');
    end if;
    -- Mesmas validações da criação avulsa; qualquer erro desfaz o lote inteiro.
    v_created := create_task(
      p_household_id => p_household_id,
      p_actor_member_id => p_actor_member_id,
      p_title => v_item ->> 'title',
      p_assigned_to_member_id => (v_item ->> 'assigned_to_member_id')::uuid,
      p_due_at => (v_item ->> 'due_at')::timestamptz,
      p_priority => coalesce(v_item ->> 'priority', 'normal'),
      p_module => coalesce(v_item ->> 'module', 'home'),
      p_remind_before_minutes => v_item -> 'remind_before_minutes'
    );
    update task_events set batch_id = v_batch
    where task_id = (v_created -> 'task' ->> 'id')::uuid and event_type = 'created';
    v_tasks := v_tasks || jsonb_build_array(v_created -> 'task');
  end loop;

  v_result := jsonb_build_object(
    'ok', true, 'event', 'tasks_created', 'batch_id', v_batch, 'tasks', v_tasks
  );
  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

-- ---------------------------------------------------------------- desfazer

alter function public.undo_last_action(uuid, uuid, integer, text) rename to _undo_single_action;

create function public.undo_last_action(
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
  v_last task_events;
  v_event task_events;
  v_task tasks;
  v_restored tasks;
  v_tasks jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select e.* into v_last
  from task_events e
  where e.household_id = p_household_id
    and e.actor_member_id = p_actor_member_id
    and e.event_type <> 'undone'
    and not exists (select 1 from task_events u where u.undoes_event_id = e.id)
  order by e.seq desc
  limit 1;

  if not found or v_last.batch_id is null
    or v_last.created_at < now() - make_interval(mins => least(greatest(p_window_minutes, 1), 60)) then
    v_result := _undo_single_action(p_household_id, p_actor_member_id, p_window_minutes, null);
    perform _idem_finish(p_idempotency_key, v_result);
    return v_result;
  end if;

  -- Lote: todos os itens ou nenhum.
  for v_event in
    select e.* from task_events e
    where e.batch_id = v_last.batch_id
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
    'task', v_tasks -> 0, 'tasks', v_tasks, 'batch_id', v_last.batch_id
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

-- ---------------------------------------------------------------- permissões

revoke execute on function public.create_tasks(uuid, uuid, jsonb, text) from public;
revoke execute on function public.undo_last_action(uuid, uuid, integer, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.create_tasks(uuid, uuid, jsonb, text) from anon, authenticated;
    revoke execute on function public.undo_last_action(uuid, uuid, integer, text)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.create_tasks(uuid, uuid, jsonb, text) to service_role;
    grant execute on function public.undo_last_action(uuid, uuid, integer, text) to service_role;
  end if;
end;
$$;
