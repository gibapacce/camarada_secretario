import { useCallback, useState } from 'react';
import { TaskList } from '../components/TaskList.tsx';
import { errorText, type ListParams, type Task } from '../lib/api.ts';
import { useApp, useLoad } from '../lib/app-context.ts';
import { Link, navigate, useSearch } from '../lib/router.tsx';

const PAGE_SIZE = 50;

const VIEWS: { value: ListParams['view']; label: string }[] = [
  { value: 'open', label: 'Pendentes' },
  { value: 'overdue', label: 'Atrasadas' },
  { value: 'completed', label: 'Concluídas' },
  { value: 'all', label: 'Todas' },
];

const SORTS: { value: NonNullable<ListParams['sort']>; label: string }[] = [
  { value: 'due', label: 'Prazo' },
  { value: 'priority', label: 'Prioridade' },
  { value: 'recent', label: 'Mais recentes' },
];

export function TasksPage() {
  const { api, me, text, version } = useApp();
  const search = useSearch();
  const viewParam = search.get('view');
  const view = VIEWS.some((v) => v.value === viewParam)
    ? (viewParam as ListParams['view'])
    : 'open';
  const who = search.get('who') ?? '';
  const query = search.get('q') ?? '';
  const room = search.get('room') ?? '';
  const category = search.get('category') ?? '';
  const sortParam = search.get('sort');
  const sort: NonNullable<ListParams['sort']> = SORTS.some((s) => s.value === sortParam)
    ? (sortParam as NonNullable<ListParams['sort']>)
    : 'due';

  const filterKey = `${view}|${who}|${query}|${room}|${category}|${sort}|${version}`;
  const [extra, setExtra] = useState<{
    key: string;
    tasks: Task[];
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(undefined);

  const listParams = useCallback(
    (offset?: number): ListParams => ({
      view,
      limit: PAGE_SIZE,
      ...(offset ? { offset } : {}),
      ...(who === 'shared' ? { shared: true } : who ? { assignee: who } : {}),
      ...(query.trim() ? { q: query.trim() } : {}),
      ...(room.trim() ? { room: room.trim() } : {}),
      ...(category.trim() ? { category: category.trim() } : {}),
      ...(sort !== 'due' ? { sort } : {}),
    }),
    [view, who, query, room, category, sort],
  );

  const load = useCallback(() => {
    void version;
    return api.listTasks(listParams());
  }, [api, listParams, version]);
  const { data, error, loading } = useLoad(load);

  const activeExtra = extra?.key === filterKey ? extra : null;
  const tasks = data ? [...data.tasks, ...(activeExtra?.tasks ?? [])] : [];
  const hasMore = activeExtra ? activeExtra.hasMore : data?.has_more === true;
  const hasActiveFilters = Boolean(who || query || room || category || sort !== 'due');

  const update = (key: string, value: string) => {
    const q = new URLSearchParams(search);
    if (value) q.set(key, value);
    else q.delete(key);
    const qs = q.toString();
    setMoreError(undefined);
    navigate(`/tarefas${qs ? `?${qs}` : ''}`, true);
  };

  async function loadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const next = await api.listTasks(listParams(tasks.length));
      setExtra((prev) => ({
        key: filterKey,
        tasks: [...(prev?.key === filterKey ? prev.tasks : []), ...next.tasks],
        hasMore: next.has_more === true,
      }));
    } catch (e) {
      setMoreError(e);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section aria-labelledby="tasks-title">
      <div className="page-head">
        <h1 id="tasks-title">{text.tasksTitle}</h1>
        <Link to="/tarefas/nova" className="btn btn-primary">
          {text.newTask}
        </Link>
      </div>
      <div className="filters">
        <div className="field">
          <label htmlFor="f-search">Buscar</label>
          <input
            id="f-search"
            type="search"
            value={query}
            placeholder="Título, cômodo ou categoria…"
            onChange={(e) => update('q', e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="f-view">Situação</label>
          <select
            id="f-view"
            value={view}
            onChange={(e) => update('view', e.target.value === 'open' ? '' : e.target.value)}
          >
            {VIEWS.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-who">Responsável</label>
          <select id="f-who" value={who} onChange={(e) => update('who', e.target.value)}>
            <option value="">Todos</option>
            {me.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.display_name}
              </option>
            ))}
            <option value="shared">{text.shared}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="f-room">Cômodo</label>
          <input
            id="f-room"
            type="text"
            value={room}
            placeholder="Ex.: Cozinha"
            onChange={(e) => update('room', e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="f-category">Categoria</label>
          <input
            id="f-category"
            type="text"
            value={category}
            placeholder="Ex.: Limpeza"
            onChange={(e) => update('category', e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="f-sort">Ordenar por</label>
          <select
            id="f-sort"
            value={sort}
            onChange={(e) => update('sort', e.target.value === 'due' ? '' : e.target.value)}
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {hasActiveFilters && (
          <div className="field">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => navigate(view === 'open' ? '/tarefas' : `/tarefas?view=${view}`, true)}
            >
              Limpar filtros
            </button>
          </div>
        )}
      </div>
      {error !== undefined && <p role="alert">{errorText(error)}</p>}
      {data ? (
        <div aria-busy={loading || loadingMore}>
          <TaskList tasks={tasks} />
          {moreError !== undefined && <p role="alert">{errorText(moreError)}</p>}
          {hasMore && (
            <div className="actions">
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? 'Carregando…' : 'Carregar mais'}
              </button>
            </div>
          )}
        </div>
      ) : (
        error === undefined && <p aria-busy="true">Carregando…</p>
      )}
    </section>
  );
}
