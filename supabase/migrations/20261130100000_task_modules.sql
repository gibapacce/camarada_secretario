-- Módulos Casa e Secretário pessoal.
-- module = 'home': tarefa da casa (comportamento anterior, visível a todas as pessoas).
-- module = 'personal': item privado de uma pessoa (owner_member_id). Só o dono lê, altera, anexa
-- fotos ou recebe lembretes. Para os demais, o item não existe (task_not_found), sem vazar nada.
-- Itens pessoais nunca têm responsável nem são de treino.

alter table public.tasks
  add column module text not null default 'home' check (module in ('home', 'personal')),
  add column owner_member_id uuid;

alter table public.tasks
  add constraint tasks_owner_fk foreign key (household_id, owner_member_id)
    references public.household_members (household_id, id),
  add constraint tasks_module_owner_check
    check ((module = 'personal') = (owner_member_id is not null)),
  add constraint tasks_personal_private_check
    check (module = 'home' or (assigned_to_member_id is null and not is_tutorial));

create index tasks_owner_idx on public.tasks (household_id, owner_member_id, status, due_at)
  where module = 'personal';

-- ---------------------------------------------------------------- recorrência

-- A próxima ocorrência herda módulo e dono da anterior.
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
      module, owner_member_id
    )
    values (
      p_task.household_id, p_task.title, p_task.description, p_task.priority, p_task.effort,
      p_task.is_tutorial, p_task.category, p_task.room, p_task.assigned_to_member_id,
      p_task.created_by_member_id, v_due, v_rule.id, p_task.module, p_task.owner_member_id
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
  uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text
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
  p_module text default 'home'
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
    module, owner_member_id
  )
  values (
    p_household_id, btrim(p_title), nullif(btrim(p_description), ''),
    coalesce(p_priority, 'normal'), p_effort, coalesce(p_is_tutorial, false),
    nullif(btrim(p_category), ''), nullif(btrim(p_room), ''),
    p_assigned_to_member_id, p_actor_member_id, v_due, v_rule.id,
    v_module, case when v_module = 'personal' then p_actor_member_id end
  )
  returning * into v_task;

  insert into task_events (household_id, task_id, actor_member_id, event_type, new_values)
  values (p_household_id, v_task.id, p_actor_member_id, 'created', _task_snapshot(v_task));

  v_result := jsonb_build_object('ok', true, 'event', 'task_created', 'task', _task_json(v_task));
  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

-- Nas funções abaixo, a busca da tarefa ignora itens pessoais de outra pessoa.

create or replace function public.complete_task(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_task_id uuid,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_task tasks;
  v_done tasks;
  v_next tasks;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_task from tasks
  where id = p_task_id and household_id = p_household_id
    and (module = 'home' or owner_member_id = p_actor_member_id)
  for update;

  if not found then
    v_result := '{"ok": false, "error": "task_not_found"}'::jsonb;
  elsif v_task.status = 'completed' then
    v_result := jsonb_build_object('ok', true, 'event', 'task_already_completed', 'task', _task_json(v_task));
  elsif v_task.status = 'cancelled' then
    v_result := jsonb_build_object('ok', false, 'error', 'task_cancelled', 'task', _task_json(v_task));
  else
    update tasks
    set status = 'completed', completed_at = now(), completed_by_member_id = p_actor_member_id,
      updated_at = now()
    where id = v_task.id
    returning * into v_done;
    v_next := _spawn_next_occurrence(v_done);

    insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
    values (
      p_household_id, v_task.id, p_actor_member_id, 'completed',
      jsonb_build_object('status', v_task.status, 'completed_at', null, 'completed_by_member_id', null),
      jsonb_build_object(
        'status', 'completed', 'completed_at', v_done.completed_at,
        'completed_by_member_id', p_actor_member_id, 'next_task_id', v_next.id
      )
    );
    v_result := jsonb_build_object(
      'ok', true, 'event', 'task_completed',
      'task', _task_json(v_done), 'next_task', _task_json(v_next)
    );
  end if;

  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

create or replace function public.reopen_task(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_task_id uuid,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_task tasks;
  v_open tasks;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_task from tasks
  where id = p_task_id and household_id = p_household_id
    and (module = 'home' or owner_member_id = p_actor_member_id)
  for update;

  if not found then
    v_result := '{"ok": false, "error": "task_not_found"}'::jsonb;
  elsif v_task.status in ('pending', 'in_progress') then
    v_result := jsonb_build_object('ok', true, 'event', 'task_already_open', 'task', _task_json(v_task));
  else
    update tasks
    set status = 'pending', completed_at = null, completed_by_member_id = null, updated_at = now()
    where id = v_task.id
    returning * into v_open;
    insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
    values (
      p_household_id, v_task.id, p_actor_member_id, 'reopened',
      jsonb_build_object(
        'status', v_task.status, 'completed_at', v_task.completed_at,
        'completed_by_member_id', v_task.completed_by_member_id
      ),
      '{"status": "pending", "completed_at": null, "completed_by_member_id": null}'::jsonb
    );
    v_result := jsonb_build_object('ok', true, 'event', 'task_reopened', 'task', _task_json(v_open));
  end if;

  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

create or replace function public.cancel_task(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_task_id uuid,
  p_stop_recurrence boolean default false,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_task tasks;
  v_cancelled tasks;
  v_next tasks;
  v_stopped boolean := false;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_task from tasks
  where id = p_task_id and household_id = p_household_id
    and (module = 'home' or owner_member_id = p_actor_member_id)
  for update;

  if not found then
    v_result := '{"ok": false, "error": "task_not_found"}'::jsonb;
  elsif v_task.status = 'cancelled' then
    v_result := jsonb_build_object('ok', true, 'event', 'task_already_cancelled', 'task', _task_json(v_task));
  elsif v_task.status = 'completed' then
    v_result := jsonb_build_object('ok', false, 'error', 'task_completed', 'task', _task_json(v_task));
  else
    update tasks set status = 'cancelled', updated_at = now()
    where id = v_task.id
    returning * into v_cancelled;

    if v_task.recurrence_rule_id is not null then
      if coalesce(p_stop_recurrence, false) then
        update task_recurrence_rules set is_active = false where id = v_task.recurrence_rule_id;
        v_stopped := true;
      else
        v_next := _spawn_next_occurrence(v_cancelled);
      end if;
    end if;

    insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
    values (
      p_household_id, v_task.id, p_actor_member_id, 'cancelled',
      jsonb_build_object('status', v_task.status),
      jsonb_build_object('status', 'cancelled', 'next_task_id', v_next.id, 'recurrence_stopped', v_stopped)
    );
    v_result := jsonb_build_object(
      'ok', true, 'event', 'task_cancelled', 'task', _task_json(v_cancelled),
      'next_task', _task_json(v_next), 'recurrence_stopped', v_stopped
    );
  end if;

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
    'title', 'description', 'assigned_to_member_id', 'due_at', 'priority', 'effort', 'category', 'room'
  ];
  v_replay jsonb;
  v_task tasks;
  v_updated tasks;
  v_before jsonb;
  v_after jsonb;
  v_old jsonb := '{}'::jsonb;
  v_new jsonb := '{}'::jsonb;
  v_key text;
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
      room = case when p_changes ? 'room' then nullif(btrim(p_changes ->> 'room'), '') else room end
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

-- ---------------------------------------------------------------- fotos

create or replace function public.add_task_photo(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_task_id uuid,
  p_photo_id uuid,
  p_storage_path text,
  p_content_type text,
  p_size_bytes integer,
  p_caption text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_task tasks;
  v_photo task_photos;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  if p_photo_id is null
    or p_storage_path is distinct from
      format('%s/%s/%s.%s', p_household_id, p_task_id, p_photo_id,
        case p_content_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
          when 'image/webp' then 'webp' end) then
    perform _fail('invalid_input', 'storage_path');
  end if;
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_task from tasks
  where id = p_task_id and household_id = p_household_id
    and (module = 'home' or owner_member_id = p_actor_member_id)
  for update;
  if not found then
    v_result := '{"ok": false, "error": "task_not_found"}'::jsonb;
  elsif (select count(*) from task_photos where task_id = p_task_id and deleted_at is null) >= 10 then
    v_result := jsonb_build_object('ok', false, 'error', 'photo_limit', 'task', _task_json(v_task));
  else
    insert into task_photos (
      id, household_id, task_id, storage_path, content_type, size_bytes, caption,
      uploaded_by_member_id
    )
    values (
      p_photo_id, p_household_id, p_task_id, p_storage_path, p_content_type, p_size_bytes,
      nullif(btrim(p_caption), ''), p_actor_member_id
    )
    returning * into v_photo;
    v_result := jsonb_build_object(
      'ok', true, 'event', 'photo_added', 'task', _task_json(v_task), 'photo', _photo_json(v_photo)
    );
  end if;

  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

create or replace function public.delete_task_photo(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_photo_id uuid,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_replay jsonb;
  v_photo task_photos;
  v_task tasks;
  v_result jsonb;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');
  v_replay := _idem_begin(p_household_id, p_idempotency_key);
  if v_replay is not null then
    return v_replay;
  end if;

  select p.* into v_photo from task_photos p
  join tasks t on t.id = p.task_id
  where p.id = p_photo_id and p.household_id = p_household_id
    and (t.module = 'home' or t.owner_member_id = p_actor_member_id)
  for update of p;
  if not found then
    v_result := '{"ok": false, "error": "photo_not_found"}'::jsonb;
  else
    select * into v_task from tasks where id = v_photo.task_id;
    if v_photo.deleted_at is not null then
      v_result := jsonb_build_object(
        'ok', true, 'event', 'photo_already_removed', 'task', _task_json(v_task),
        'photo', _photo_json(v_photo)
      );
    else
      update task_photos set deleted_at = now(), deleted_by_member_id = p_actor_member_id
      where id = v_photo.id
      returning * into v_photo;
      v_result := jsonb_build_object(
        'ok', true, 'event', 'photo_removed', 'task', _task_json(v_task),
        'photo', _photo_json(v_photo)
      );
    end if;
  end if;

  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

-- ---------------------------------------------------------------- consultas

drop function public.list_tasks(
  uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer
);
drop function public.get_task(uuid, uuid);

-- p_module = 'home' (padrão) devolve só tarefas da casa. 'personal' exige p_viewer_member_id e
-- devolve apenas os itens dessa pessoa.
create function public.list_tasks(
  p_household_id uuid,
  p_view text default 'open',
  p_assigned_to_member_id uuid default null,
  p_only_shared boolean default false,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_include_tutorial boolean default false,
  p_limit integer default 50,
  p_module text default 'home',
  p_viewer_member_id uuid default null
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_tasks jsonb;
begin
  if p_view not in ('open', 'overdue', 'due', 'completed', 'all') then
    perform _fail('invalid_input', 'p_view');
  end if;
  if p_module not in ('home', 'personal') then
    perform _fail('invalid_input', 'p_module');
  end if;
  if p_module = 'personal' then
    perform _assert_member(p_household_id, p_viewer_member_id, 'forbidden');
  end if;

  select coalesce(
    jsonb_agg(_task_json(s.t) order by s.ord_completed desc nulls last, (s.t).due_at nulls last,
      (s.t).created_at),
    '[]'::jsonb
  )
  into v_tasks
  from (
    select x as t,
      case when p_view = 'completed' then x.completed_at end as ord_completed
    from tasks x
    where x.household_id = p_household_id
      and x.module = p_module
      and (p_module = 'home' or x.owner_member_id = p_viewer_member_id)
      and (p_include_tutorial or not x.is_tutorial)
      and (p_assigned_to_member_id is null or x.assigned_to_member_id = p_assigned_to_member_id)
      and (not p_only_shared or x.assigned_to_member_id is null)
      and case p_view
        when 'open' then x.status in ('pending', 'in_progress')
        when 'overdue' then x.status in ('pending', 'in_progress') and x.due_at < now()
        when 'due' then x.status in ('pending', 'in_progress')
          and x.due_at >= coalesce(p_from, '-infinity') and x.due_at < coalesce(p_to, 'infinity')
        when 'completed' then x.status = 'completed'
          and x.completed_at >= coalesce(p_from, '-infinity')
          and x.completed_at < coalesce(p_to, 'infinity')
        else true
      end
    order by ord_completed desc nulls last, x.due_at nulls last, x.created_at
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
  ) s;

  return jsonb_build_object('ok', true, 'view', p_view, 'tasks', v_tasks);
end;
$$;

-- Sem p_viewer_member_id, itens pessoais ficam ocultos.
create function public.get_task(
  p_household_id uuid,
  p_task_id uuid,
  p_viewer_member_id uuid default null
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_task tasks;
begin
  select * into v_task from tasks
  where id = p_task_id and household_id = p_household_id
    and (module = 'home' or owner_member_id = p_viewer_member_id);
  if not found then
    return '{"ok": false, "error": "task_not_found"}'::jsonb;
  end if;
  return jsonb_build_object(
    'ok', true,
    'task', _task_json(v_task),
    'events', (
      select coalesce(jsonb_agg(to_jsonb(e) - 'seq' order by e.seq), '[]'::jsonb)
      from task_events e where e.task_id = v_task.id
    ),
    'photos', (
      select coalesce(jsonb_agg(_photo_json(p) order by p.created_at, p.id), '[]'::jsonb)
      from task_photos p where p.task_id = v_task.id and p.deleted_at is null
    )
  );
end;
$$;

-- ---------------------------------------------------------------- lembretes

-- Item pessoal só gera lembrete para o dono; tarefa da casa segue a regra anterior.
create or replace function public._reminder_candidates(p_now timestamptz)
returns table (
  household_id uuid,
  task_id uuid,
  member_id uuid,
  reminder_type text,
  scheduled_for timestamptz,
  deduplication_key text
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
      and t.due_at < p_now + interval '2 days'
      and not _in_quiet((p_now at time zone h.timezone)::time, h.quiet_start, h.quiet_end)
  )
  select b.household_id, b.task_id, b.member_id, 'before_24h', b.before_slot,
    'before_24h:' || b.task_id || ':' || b.member_id || ':' || b.due_epoch
  from base b
  where b.remind_before_24h
    and p_now >= b.before_slot and p_now < b.due_at and b.created_at <= b.before_slot
    -- Se o lembrete do prazo sai antes, junto ou já chegou a hora dele, o de 24 h seria repetido.
    and not (b.remind_due and (b.due_slot <= b.before_slot or p_now >= b.due_slot))
  union all
  select b.household_id, b.task_id, b.member_id, 'due', b.due_slot,
    'due:' || b.task_id || ':' || b.member_id || ':' || b.due_epoch
  from base b
  where b.remind_due
    and p_now >= b.due_slot and p_now < b.due_at + interval '2 hours'
    and b.created_at <= b.due_slot
  union all
  select b.household_id, b.task_id, b.member_id, 'overdue',
    (b.today + b.overdue_reminder_time) at time zone b.tz,
    'overdue:' || b.task_id || ':' || b.member_id || ':' || to_char(b.today, 'YYYY-MM-DD')
  from base b
  where b.remind_overdue
    and b.due_at < b.today::timestamp at time zone b.tz
    and (
      b.overdue_reminder_days = 0
      or b.due_at >= (b.today - b.overdue_reminder_days)::timestamp at time zone b.tz
    )
    and p_now >= (b.today + b.overdue_reminder_time) at time zone b.tz;
$$;

-- O lembrete informa o módulo; "shared" só vale para tarefas coletivas da casa.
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
    deduplication_key
  )
  select c.household_id, c.task_id, c.member_id, c.reminder_type, c.scheduled_for, p_now,
    c.deduplication_key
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

revoke execute on function public.create_task(
  uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text
) from public;
revoke execute on function public.list_tasks(
  uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid
) from public;
revoke execute on function public.get_task(uuid, uuid, uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.create_task(
      uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text
    ) from anon, authenticated;
    revoke execute on function public.list_tasks(
      uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid
    ) from anon, authenticated;
    revoke execute on function public.get_task(uuid, uuid, uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.create_task(
      uuid, uuid, text, text, uuid, timestamptz, text, integer, text, text, boolean, jsonb, text, text
    ) to service_role;
    grant execute on function public.list_tasks(
      uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid
    ) to service_role;
    grant execute on function public.get_task(uuid, uuid, uuid) to service_role;
  end if;
end;
$$;
