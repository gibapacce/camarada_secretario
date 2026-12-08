-- Exposição da regra de recorrência nos detalhes da tarefa e edição de séries recorrentes
-- com escopo ("só esta ocorrência" vs. "esta e as próximas"), incluindo suporte a desfazer.

create or replace function public._recurrence_json(p_rule public.task_recurrence_rules)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', p_rule.id,
    'frequency', p_rule.frequency,
    'interval_count', p_rule.interval_count,
    'by_weekday', coalesce(to_jsonb(p_rule.by_weekday), '[]'::jsonb),
    'day_of_month', p_rule.day_of_month,
    'local_time', to_char(p_rule.local_time, 'HH24:MI'),
    'starts_on', p_rule.starts_on,
    'next_occurrence_at', p_rule.next_occurrence_at,
    'is_active', p_rule.is_active
  );
$$;

create or replace function public.get_task(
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
    'recurrence', (
      select _recurrence_json(r)
      from task_recurrence_rules r
      where r.id = v_task.recurrence_rule_id and r.household_id = v_task.household_id
    ),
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

drop function public.update_task(uuid, uuid, uuid, jsonb, text);

create function public.update_task(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_task_id uuid,
  p_changes jsonb,
  p_idempotency_key text default null,
  p_recurrence jsonb default null,
  p_recurrence_scope text default 'this',
  p_stop_recurrence boolean default false
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  c_allowed constant text[] := array[
    'title', 'description', 'assigned_to_member_id', 'due_at', 'priority', 'effort', 'category', 'room',
    'remind_before_minutes', 'reminder_mode', 'remind_at_due', 'location', 'preparation'
  ];
  v_replay jsonb;
  v_task tasks;
  v_updated tasks;
  v_rule task_recurrence_rules;
  v_old_rule jsonb;
  v_new_rule jsonb;
  v_timezone text;
  v_due timestamptz;
  v_scope text := coalesce(p_recurrence_scope, 'this');
  v_stop boolean := coalesce(p_stop_recurrence, false);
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
  if v_scope not in ('this', 'following') then
    perform _fail('invalid_input', 'p_recurrence_scope');
  end if;
  if p_recurrence is not null and v_stop then
    perform _fail('invalid_input', 'recurrence');
  end if;
  if p_changes ? 'reminder_mode' and (
    jsonb_typeof(p_changes -> 'reminder_mode') is distinct from 'string'
    or p_changes ->> 'reminder_mode' not in ('default', 'custom')
  ) then
    perform _fail('invalid_input', 'reminder_mode');
  end if;
  if p_changes ? 'remind_at_due' and jsonb_typeof(p_changes -> 'remind_at_due') is distinct from 'boolean' then
    perform _fail('invalid_input', 'remind_at_due');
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
    if v_task.module = 'home' and (
      nullif(btrim(p_changes ->> 'location'), '') is not null
      or nullif(btrim(p_changes ->> 'preparation'), '') is not null
    ) then
      perform _fail('invalid_input', 'local e preparação são do módulo pessoal');
    end if;

    if v_task.recurrence_rule_id is null then
      if v_stop then
        perform _fail('invalid_input', 'recurrence');
      end if;
      if p_recurrence is not null then
        if p_changes ? 'due_at' and p_changes ->> 'due_at' is not null then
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
        update task_recurrence_rules set next_occurrence_at = v_due where id = v_rule.id
        returning * into v_rule;
        v_old := v_old || '{"recurrence": null}'::jsonb;
        v_new := v_new || jsonb_build_object('recurrence', _recurrence_json(v_rule));
      end if;
    else
      select * into v_rule from task_recurrence_rules where id = v_task.recurrence_rule_id for update;
      if v_scope = 'this' then
        if p_recurrence is not null or v_stop then
          perform _fail('invalid_input', 'recurrence_scope');
        end if;
      else
        v_old_rule := _recurrence_json(v_rule);
        if v_stop then
          if v_rule.is_active then
            update task_recurrence_rules set is_active = false where id = v_rule.id
            returning * into v_rule;
            v_old := v_old || jsonb_build_object('recurrence', v_old_rule);
            v_new := v_new || jsonb_build_object(
              'recurrence', _recurrence_json(v_rule),
              'recurrence_stopped', true
            );
          end if;
        elsif p_recurrence is not null then
          select timezone into v_timezone from households where id = p_household_id;
          update task_recurrence_rules set
            frequency = p_recurrence ->> 'frequency',
            interval_count = coalesce((p_recurrence ->> 'interval')::smallint, 1),
            by_weekday = case
              when (p_recurrence ->> 'frequency') = 'weekly'
                and jsonb_typeof(p_recurrence -> 'by_weekday') = 'array'
              then array(select jsonb_array_elements_text(p_recurrence -> 'by_weekday')::smallint)
              else null
            end,
            day_of_month = case
              when (p_recurrence ->> 'frequency') = 'monthly'
              then (p_recurrence ->> 'day_of_month')::smallint
              else null
            end,
            local_time = (p_recurrence ->> 'local_time')::time,
            is_active = true
          where id = v_rule.id
          returning * into v_rule;
          v_due := _next_occurrence(v_rule, v_timezone, now());
          if v_due is null then
            perform _fail('invalid_input', 'recorrência sem ocorrências');
          end if;
          update task_recurrence_rules set next_occurrence_at = v_due where id = v_rule.id
          returning * into v_rule;
          v_new_rule := _recurrence_json(v_rule);
          if v_old_rule is distinct from v_new_rule then
            v_old := v_old || jsonb_build_object('recurrence', v_old_rule);
            v_new := v_new || jsonb_build_object('recurrence', v_new_rule);
          end if;
        end if;
      end if;
    end if;

    -- Recalcula due_at desta ocorrência quando a regra foi criada ou alterada e o prazo não foi informado.
    if v_due is not null and (p_changes ? 'due_at' or v_task.status not in ('pending', 'in_progress')) then
      v_due := null;
    elsif v_due is not null and v_task.recurrence_rule_id is not null and exists (
      select 1 from tasks other
      where other.recurrence_rule_id = v_rule.id
        and other.due_at = v_due
        and other.id <> v_task.id
    ) then
      v_due := null;
    end if;

    update tasks set
      title = case when p_changes ? 'title' then btrim(p_changes ->> 'title') else title end,
      description = case when p_changes ? 'description'
        then nullif(btrim(p_changes ->> 'description'), '') else description end,
      assigned_to_member_id = case when p_changes ? 'assigned_to_member_id'
        then (p_changes ->> 'assigned_to_member_id')::uuid else assigned_to_member_id end,
      due_at = case
        when p_changes ? 'due_at' then (p_changes ->> 'due_at')::timestamptz
        when v_due is not null then v_due
        else due_at
      end,
      recurrence_rule_id = case
        when v_task.recurrence_rule_id is null and v_rule.id is not null then v_rule.id
        else recurrence_rule_id
      end,
      priority = case when p_changes ? 'priority' then p_changes ->> 'priority' else priority end,
      effort = case when p_changes ? 'effort' then (p_changes ->> 'effort')::smallint else effort end,
      category = case when p_changes ? 'category'
        then nullif(btrim(p_changes ->> 'category'), '') else category end,
      room = case when p_changes ? 'room' then nullif(btrim(p_changes ->> 'room'), '') else room end,
      remind_before_minutes = case when p_changes ? 'remind_before_minutes'
        then v_offsets else remind_before_minutes end,
      reminder_mode = case when p_changes ? 'reminder_mode'
        then p_changes ->> 'reminder_mode' else reminder_mode end,
      remind_at_due = case when p_changes ? 'remind_at_due'
        then (p_changes ->> 'remind_at_due')::boolean else remind_at_due end,
      location = case when p_changes ? 'location'
        then nullif(btrim(p_changes ->> 'location'), '') else location end,
      preparation = case when p_changes ? 'preparation'
        then nullif(btrim(p_changes ->> 'preparation'), '') else preparation end
    where id = v_task.id
    returning * into v_updated;

    -- No escopo "esta e as próximas", propaga campos não-prazo para futuras ocorrências já abertas.
    if v_scope = 'following' and v_task.recurrence_rule_id is not null and (p_changes - 'due_at') <> '{}'::jsonb then
      update tasks set
        title = case when p_changes ? 'title' then btrim(p_changes ->> 'title') else title end,
        description = case when p_changes ? 'description'
          then nullif(btrim(p_changes ->> 'description'), '') else description end,
        assigned_to_member_id = case when p_changes ? 'assigned_to_member_id'
          then (p_changes ->> 'assigned_to_member_id')::uuid else assigned_to_member_id end,
        priority = case when p_changes ? 'priority' then p_changes ->> 'priority' else priority end,
        effort = case when p_changes ? 'effort' then (p_changes ->> 'effort')::smallint else effort end,
        category = case when p_changes ? 'category'
          then nullif(btrim(p_changes ->> 'category'), '') else category end,
        room = case when p_changes ? 'room' then nullif(btrim(p_changes ->> 'room'), '') else room end,
        remind_before_minutes = case when p_changes ? 'remind_before_minutes'
          then v_offsets else remind_before_minutes end,
        reminder_mode = case when p_changes ? 'reminder_mode'
          then p_changes ->> 'reminder_mode' else reminder_mode end,
        remind_at_due = case when p_changes ? 'remind_at_due'
          then (p_changes ->> 'remind_at_due')::boolean else remind_at_due end,
        location = case when p_changes ? 'location'
          then nullif(btrim(p_changes ->> 'location'), '') else location end,
        preparation = case when p_changes ? 'preparation'
          then nullif(btrim(p_changes ->> 'preparation'), '') else preparation end,
        updated_at = now()
      where recurrence_rule_id = v_task.recurrence_rule_id
        and household_id = p_household_id
        and id <> v_task.id
        and status in ('pending', 'in_progress')
        and (v_task.due_at is null or due_at is null or due_at >= v_task.due_at);
    end if;

    v_before := _task_snapshot(v_task);
    v_after := _task_snapshot(v_updated);
    foreach v_key in array c_allowed loop
      if v_before -> v_key is distinct from v_after -> v_key then
        v_old := v_old || jsonb_build_object(v_key, v_before -> v_key);
        v_new := v_new || jsonb_build_object(v_key, v_after -> v_key);
      end if;
    end loop;

    if v_new = '{}'::jsonb then
      v_result := jsonb_build_object(
        'ok', true, 'event', 'task_unchanged', 'task', _task_json(v_task),
        'recurrence', case when v_rule.id is not null then _recurrence_json(v_rule) else null end
      );
    else
      update tasks set updated_at = now() where id = v_task.id returning * into v_updated;
      insert into task_events (household_id, task_id, actor_member_id, event_type, old_values, new_values)
      values (p_household_id, v_task.id, p_actor_member_id, 'updated', v_old, v_new);
      v_result := jsonb_build_object(
        'ok', true, 'event', 'task_updated', 'task', _task_json(v_updated), 'changes', v_new,
        'recurrence', case when v_rule.id is not null then _recurrence_json(v_rule) else null end
      );
    end if;
  end if;

  perform _idem_finish(p_idempotency_key, v_result);
  return v_result;
end;
$$;

create or replace function public._undo_event(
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
  v_old_rule jsonb;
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
    else p_event.old_values - 'next_task_id' - 'recurrence_stopped' - 'recurrence' - 'recurrence_scope'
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

  -- Efeitos colaterais: próxima ocorrência gerada automaticamente e regra de recorrência.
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

  if p_event.old_values ? 'recurrence' and v_task.recurrence_rule_id is not null then
    v_old_rule := p_event.old_values -> 'recurrence';
    if v_old_rule = 'null'::jsonb then
      update task_recurrence_rules set is_active = false where id = v_task.recurrence_rule_id;
      update tasks set recurrence_rule_id = null, updated_at = now() where id = v_task.id
      returning * into v_restored;
      v_extra := v_extra || '{"recurrence_active": false}'::jsonb;
    else
      update task_recurrence_rules set
        frequency = v_old_rule ->> 'frequency',
        interval_count = (v_old_rule ->> 'interval_count')::smallint,
        by_weekday = case
          when (v_old_rule ->> 'frequency') = 'weekly'
            and jsonb_typeof(v_old_rule -> 'by_weekday') = 'array'
          then array(select jsonb_array_elements_text(v_old_rule -> 'by_weekday')::smallint)
          else null
        end,
        day_of_month = (v_old_rule ->> 'day_of_month')::smallint,
        local_time = (v_old_rule ->> 'local_time')::time,
        next_occurrence_at = (v_old_rule ->> 'next_occurrence_at')::timestamptz,
        is_active = (v_old_rule ->> 'is_active')::boolean
      where id = v_task.recurrence_rule_id;
      v_extra := v_extra || jsonb_build_object('recurrence_active', (v_old_rule ->> 'is_active')::boolean);
    end if;
  elsif (p_event.new_values ->> 'recurrence_stopped')::boolean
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

revoke execute on function public._recurrence_json(public.task_recurrence_rules) from public;
revoke execute on function public.update_task(uuid, uuid, uuid, jsonb, text, jsonb, text, boolean) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public._recurrence_json(public.task_recurrence_rules) from anon, authenticated;
    revoke execute on function public.update_task(uuid, uuid, uuid, jsonb, text, jsonb, text, boolean) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public._recurrence_json(public.task_recurrence_rules) to service_role;
    grant execute on function public.update_task(uuid, uuid, uuid, jsonb, text, jsonb, text, boolean) to service_role;
  end if;
end $$;
