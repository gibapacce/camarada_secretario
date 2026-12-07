-- Lote pela conversa: cada item pode trazer o modo de aviso (reminder_mode e remind_at_due).
-- Usado pelo "dia todo" (avisos às 8h, 12h e 16h, sem 24 h antes, sem aviso no prazo nem atraso).
-- Sem os campos, vale o padrão de create_task. Mesma assinatura: as permissões continuam valendo.

create or replace function public.create_tasks(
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
      p_remind_before_minutes => v_item -> 'remind_before_minutes',
      p_reminder_mode => v_item ->> 'reminder_mode',
      p_remind_at_due => (v_item ->> 'remind_at_due')::boolean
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
