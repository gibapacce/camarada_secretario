-- Totais do resumo (painel e bot) calculados no banco, sem depender de listas limitadas.
-- Considera só tarefas da casa, exceto treino. As janelas usam o fuso da casa: a semana começa no
-- domingo e "vence na semana" vai de agora até 00:00 do 8º dia seguinte, como no painel.

create function public.task_counts(p_household_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_tz text;
  v_today date;
  v_week_start timestamptz;
  v_due_end timestamptz;
  v_result jsonb;
begin
  select timezone into v_tz from households where id = p_household_id;
  if v_tz is null then
    perform _fail('invalid_input', 'p_household_id');
  end if;

  v_today := (p_now at time zone v_tz)::date;
  v_week_start := (v_today - extract(dow from v_today)::int)::timestamp at time zone v_tz;
  v_due_end := (v_today + 8)::timestamp at time zone v_tz;

  select jsonb_build_object(
    'ok', true,
    'open', count(*) filter (where t.status in ('pending', 'in_progress')),
    'overdue', count(*) filter (
      where t.status in ('pending', 'in_progress') and t.due_at < p_now
    ),
    'due_week', count(*) filter (
      where t.status in ('pending', 'in_progress') and t.due_at >= p_now and t.due_at < v_due_end
    ),
    'completed_week', count(*) filter (
      where t.status = 'completed' and t.completed_at >= v_week_start
    ),
    'completed_by', coalesce((
      select jsonb_object_agg(c.member_id, c.n)
      from (
        select x.completed_by_member_id as member_id, count(*) as n
        from tasks x
        where x.household_id = p_household_id and x.module = 'home' and not x.is_tutorial
          and x.status = 'completed' and x.completed_at >= v_week_start
          and x.completed_by_member_id is not null
        group by x.completed_by_member_id
      ) c
    ), '{}'::jsonb)
  )
  into v_result
  from tasks t
  where t.household_id = p_household_id and t.module = 'home' and not t.is_tutorial;

  return v_result;
end;
$$;

revoke execute on function public.task_counts(uuid, timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.task_counts(uuid, timestamptz) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.task_counts(uuid, timestamptz) to service_role;
  end if;
end;
$$;
