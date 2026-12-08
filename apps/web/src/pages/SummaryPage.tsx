import { useCallback } from 'react';
import { Mascot } from '../components/Mascot.tsx';
import { TaskList } from '../components/TaskList.tsx';
import { errorText } from '../lib/api.ts';
import { useApp, useLoad } from '../lib/app-context.ts';
import { Link } from '../lib/router.tsx';

export function SummaryPage() {
  const { api, me, text, intensity, version } = useApp();

  const load = useCallback(async () => {
    void version;
    const [counts, overdue, mine] = await Promise.all([
      api.taskCounts(),
      api.listTasks({ view: 'overdue', limit: 5 }),
      api.listTasks({ view: 'open', assignee: me.member.id, limit: 10 }),
    ]);
    return { counts, overdue, mine };
  }, [api, me.member.id, version]);

  const { data, error } = useLoad(load);
  const greeting = text.greeting(me.member.display_name);

  return (
    <section aria-labelledby="summary-title">
      <h1 id="summary-title">{text.summaryTitle}</h1>
      {greeting && (
        <div className="greeting">
          {intensity !== 'off' && <Mascot size={44} framed />}
          <p>{greeting}</p>
        </div>
      )}
      {error !== undefined && <p role="alert">{errorText(error)}</p>}
      {!data && error === undefined && <p aria-busy="true">Carregando…</p>}
      {data && (
        <>
          <ul className="counters">
            <Counter label={text.counters.open} value={data.counts.open} to="/tarefas" />
            <Counter
              label={text.counters.overdue}
              value={data.counts.overdue}
              to="/tarefas?view=overdue"
              alert={data.counts.overdue > 0}
            />
            <Counter label={text.counters.dueWeek} value={data.counts.due_week} to="/calendario" />
            <Counter
              label={text.counters.completedWeek}
              value={data.counts.completed_week}
              to="/tarefas?view=completed"
            />
          </ul>

          {data.overdue.tasks.length > 0 && (
            <>
              <h2>{text.counters.overdue}</h2>
              <TaskList tasks={data.overdue.tasks} />
            </>
          )}

          <h2>Comigo</h2>
          <TaskList tasks={data.mine.tasks} />
          <div className="actions">
            <Link to="/tarefas/nova" className="btn btn-primary">
              {text.newTask}
            </Link>
          </div>
        </>
      )}
    </section>
  );
}

function Counter({
  label,
  value,
  to,
  alert,
}: {
  label: string;
  value: number;
  to: string;
  alert?: boolean;
}) {
  return (
    <li className={`counter${alert ? ' counter-alert' : ''}`}>
      <Link to={to}>
        <span className="counter-value">{value}</span>
        <span className="counter-label">{label}</span>
      </Link>
    </li>
  );
}
