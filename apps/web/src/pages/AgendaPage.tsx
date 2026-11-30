import { useCallback } from 'react';
import { TaskList } from '../components/TaskList.tsx';
import { errorText, type ListParams, type Task } from '../lib/api.ts';
import { useApp, useLoad } from '../lib/app-context.ts';
import { Link, navigate, useSearch } from '../lib/router.tsx';
import { addDays, dayKey, formatDayLabel, todayKey } from '@camarada/shared';

const VIEWS: { value: ListParams['view']; label: string }[] = [
  { value: 'open', label: 'Próximos' },
  { value: 'overdue', label: 'Atrasados' },
  { value: 'completed', label: 'Concluídos' },
  { value: 'all', label: 'Todos' },
];

const NO_DATE = 'sem-data';

/** Agrupa por dia local do prazo, mantendo a ordem do servidor; itens sem prazo vão por último. */
function groupByDay(tasks: Task[], tz: string): { key: string; tasks: Task[] }[] {
  const groups = new Map<string, Task[]>();
  for (const t of tasks) {
    const key = t.due_at ? dayKey(t.due_at, tz) : NO_DATE;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const noDate = groups.get(NO_DATE);
  groups.delete(NO_DATE);
  return [...groups, ...(noDate ? [[NO_DATE, noDate] as const] : [])].map(([key, list]) => ({
    key,
    tasks: list,
  }));
}

function dayHeading(key: string, tz: string): string {
  if (key === NO_DATE) return 'Sem data';
  const today = todayKey(tz);
  const label = formatDayLabel(key, { weekday: 'long', day: '2-digit', month: 'long' });
  if (key === today) return `Hoje, ${label}`;
  if (key === addDays(today, 1)) return `Amanhã, ${label}`;
  return label;
}

/** Módulo pessoal: compromissos e lembretes privados de quem está logado. */
export function AgendaPage() {
  const { api, tz, text, version } = useApp();
  const search = useSearch();
  const viewParam = search.get('view');
  const view = VIEWS.some((v) => v.value === viewParam)
    ? (viewParam as ListParams['view'])
    : 'open';

  const load = useCallback(() => {
    void version;
    return api.listTasks({ view, module: 'personal', limit: 200 });
  }, [api, view, version]);
  const { data, error, loading } = useLoad(load);

  const setView = (value: string) => {
    const q = new URLSearchParams(search);
    if (value === 'open') q.delete('view');
    else q.set('view', value);
    const qs = q.toString();
    navigate(`/agenda${qs ? `?${qs}` : ''}`, true);
  };

  return (
    <section aria-labelledby="agenda-title">
      <div className="page-head">
        <h1 id="agenda-title">{text.agendaTitle}</h1>
        <Link to="/agenda/nova" className="btn btn-primary">
          {text.newAppointment}
        </Link>
      </div>
      <p className="muted">Só você vê estes itens.</p>
      <div className="filters">
        <div className="field">
          <label htmlFor="a-view">Situação</label>
          <select id="a-view" value={view} onChange={(e) => setView(e.target.value)}>
            {VIEWS.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error !== undefined && <p role="alert">{errorText(error)}</p>}
      {data ? (
        <div aria-busy={loading}>
          {data.tasks.length === 0 ? (
            <p className="empty">{text.emptyAgenda}</p>
          ) : view === 'completed' ? (
            <TaskList tasks={data.tasks} />
          ) : (
            groupByDay(data.tasks, tz).map((g) => (
              <section key={g.key} aria-labelledby={`day-${g.key}`}>
                <h2 id={`day-${g.key}`} className="agenda-day">
                  {dayHeading(g.key, tz)}
                </h2>
                <TaskList tasks={g.tasks} />
              </section>
            ))
          )}
        </div>
      ) : (
        error === undefined && <p aria-busy="true">Carregando…</p>
      )}
    </section>
  );
}
