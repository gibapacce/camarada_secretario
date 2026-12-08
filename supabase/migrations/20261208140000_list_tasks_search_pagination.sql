-- Busca sem acentos, filtros por cômodo/categoria, ordenação (prazo/prioridade/recentes)
-- e paginação (limit padrão 100, offset e has_more) em list_tasks.

create function public._fold_text(p_text text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select translate(
    lower(coalesce(p_text, '')),
    'áàâãäéèêëíìîïóòôõöúùûüçñ',
    'aaaaaeeeeiiiiooooouuuucn'
  );
$$;

drop function public.list_tasks(
  uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid
);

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
  p_limit integer default 100,
  p_module text default 'home',
  p_viewer_member_id uuid default null,
  p_offset integer default 0,
  p_search text default null,
  p_room text default null,
  p_category text default null,
  p_sort text default 'due'
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_offset integer := coalesce(p_offset, 0);
  v_search text := nullif(_fold_text(btrim(p_search)), '');
  v_room text := nullif(_fold_text(btrim(p_room)), '');
  v_category text := nullif(_fold_text(btrim(p_category)), '');
  v_sort text := coalesce(p_sort, 'due');
  v_tasks jsonb;
  v_has_more boolean := false;
begin
  if p_view not in ('open', 'overdue', 'due', 'completed', 'all') then
    perform _fail('invalid_input', 'p_view');
  end if;
  if p_module not in ('home', 'personal') then
    perform _fail('invalid_input', 'p_module');
  end if;
  if v_offset < 0 then
    perform _fail('invalid_input', 'p_offset');
  end if;
  if v_sort not in ('due', 'priority', 'recent') then
    perform _fail('invalid_input', 'p_sort');
  end if;
  if p_module = 'personal' then
    perform _assert_member(p_household_id, p_viewer_member_id, 'forbidden');
  end if;

  with ordered as (
    select
      x as t,
      row_number() over (
        order by
          case when v_sort = 'due' and p_view = 'completed' then x.completed_at end desc nulls last,
          case
            when v_sort = 'priority' then
              case x.priority when 'high' then 1 when 'normal' then 2 else 3 end
          end asc nulls last,
          case when v_sort = 'recent' then x.created_at end desc nulls last,
          x.due_at asc nulls last,
          x.created_at asc
      ) as rn
    from tasks x
    where x.household_id = p_household_id
      and x.module = p_module
      and (p_module = 'home' or x.owner_member_id = p_viewer_member_id)
      and (p_include_tutorial or not x.is_tutorial)
      and (p_assigned_to_member_id is null or x.assigned_to_member_id = p_assigned_to_member_id)
      and (not p_only_shared or x.assigned_to_member_id is null)
      and (
        v_search is null
        or strpos(_fold_text(x.title), v_search) > 0
        or strpos(_fold_text(x.description), v_search) > 0
        or strpos(_fold_text(x.room), v_search) > 0
        or strpos(_fold_text(x.category), v_search) > 0
      )
      and (v_room is null or _fold_text(x.room) = v_room)
      and (v_category is null or _fold_text(x.category) = v_category)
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
    order by rn
    limit v_limit + 1
    offset v_offset
  )
  select
    coalesce(
      jsonb_agg(_task_json(o.t) order by o.rn) filter (where o.rn <= v_offset + v_limit),
      '[]'::jsonb
    ),
    count(*) > v_limit
  into v_tasks, v_has_more
  from ordered o;

  return jsonb_build_object(
    'ok', true,
    'view', p_view,
    'tasks', v_tasks,
    'has_more', v_has_more
  );
end;
$$;

revoke execute on function public._fold_text(text) from public;
revoke execute on function public.list_tasks(
  uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid, integer, text, text, text, text
) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public._fold_text(text) from anon, authenticated;
    revoke execute on function public.list_tasks(
      uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid, integer, text, text, text, text
    ) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public._fold_text(text) to service_role;
    grant execute on function public.list_tasks(
      uuid, text, uuid, boolean, timestamptz, timestamptz, boolean, integer, text, uuid, integer, text, text, text, text
    ) to service_role;
  end if;
end;
$$;
