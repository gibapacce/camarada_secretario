import { useCallback, type MouseEvent } from 'react';
import { CalendarIcon, CheckIcon } from '../components/Icons.tsx';
import { Modal } from '../components/Modal.tsx';
import type { Task } from '../lib/api.ts';
import { errorText } from '../lib/api.ts';
import { useApp, useLoad } from '../lib/app-context.ts';
import { basePath } from '../lib/modules.ts';
import { Link, navigate, useSearch } from '../lib/router.tsx';
import { NewTask } from './NewTaskPage.tsx';
import { TaskDetails } from './TaskDetailsPage.tsx';
import {
  addDays,
  addMonths,
  dayKey,
  dayStartUtc,
  formatDayLabel,
  startOfMonth,
  startOfWeek,
  todayKey,
} from '@camarada/shared';

const WEEKDAY_HEADERS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

interface DayItem {
  task: Task;
  done: boolean;
}

/** Filtro da legenda na URL: `ver=casa` ou `ver=agenda`; sem o parâmetro, mostra os dois. */
type Only = 'casa' | 'agenda' | null;

/** Modal de criação na URL: `novo=tarefa` (casa) ou `novo=compromisso` (Agenda). */
type NewKind = 'tarefa' | 'compromisso';

export function CalendarPage() {
  const { api, tz, text, version } = useApp();
  const search = useSearch();
  const month = search.get('modo') === 'mes';
  const today = todayKey(tz);
  const dateParam = search.get('data');
  const anchor = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : today;
  const verParam = search.get('ver');
  const only: Only = verParam === 'casa' || verParam === 'agenda' ? verParam : null;
  const showHome = only !== 'agenda';
  const showPersonal = only !== 'casa';
  const itemId = search.get('item');
  const novoParam = search.get('novo');
  const novo: NewKind | null =
    novoParam === 'tarefa' || novoParam === 'compromisso' ? novoParam : null;

  const start = month ? startOfWeek(startOfMonth(anchor)) : startOfWeek(anchor);
  const monthEnd = addDays(addMonths(startOfMonth(anchor), 1), -1);
  const end = month ? addDays(startOfWeek(monthEnd), 7) : addDays(start, 7);

  const load = useCallback(async () => {
    void version;
    const from = dayStartUtc(start, tz);
    const to = dayStartUtc(end, tz);
    const modules = [
      ...(showHome ? ['home' as const] : []),
      ...(showPersonal ? ['personal' as const] : []),
    ];
    const lists = await Promise.all(
      modules.flatMap((module) => [
        api.listTasks({ view: 'due', from, to, limit: 200, module }),
        api.listTasks({ view: 'completed', from, to, limit: 200, module }),
      ]),
    );
    const byDay = new Map<string, DayItem[]>();
    const add = (key: string, item: DayItem) => byDay.set(key, [...(byDay.get(key) ?? []), item]);
    lists.forEach((list, i) => {
      const done = i % 2 === 1;
      for (const t of list.tasks) {
        const at = done ? t.completed_at : t.due_at;
        if (at) add(dayKey(at, tz), { task: t, done });
      }
    });
    return byDay;
  }, [api, start, end, tz, version, showHome, showPersonal]);
  const { data, error } = useLoad(load);

  const days: string[] = [];
  for (let d = start; d < end; d = addDays(d, 1)) days.push(d);

  const calendarUrl = (params: {
    modo?: boolean;
    data?: string;
    ver?: Only;
    item?: string;
    novo?: NewKind;
  }) => {
    const q = new URLSearchParams();
    if (params.modo ?? month) q.set('modo', 'mes');
    if (params.data && params.data !== today) q.set('data', params.data);
    const ver = params.ver === undefined ? only : params.ver;
    if (ver) q.set('ver', ver);
    if (params.item) q.set('item', params.item);
    if (params.novo) q.set('novo', params.novo);
    const qs = q.toString();
    return `/calendario${qs ? `?${qs}` : ''}`;
  };
  const closeModal = () => navigate(calendarUrl({ data: anchor }), true);
  // Clique simples abre o modal; com Ctrl/Cmd o navegador abre a página.
  const openModal = (to: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  const go = (params: { modo?: boolean; data?: string; ver?: Only }) => {
    navigate(calendarUrl(params), true);
  };
  const step = (dir: 1 | -1) =>
    go({ data: month ? addMonths(startOfMonth(anchor), dir) : addDays(anchor, 7 * dir) });
  // Esconde um módulo; o último visível não pode ser escondido.
  const toggle = (which: 'casa' | 'agenda') => {
    const visible = which === 'casa' ? showHome : showPersonal;
    if (!visible) go({ data: anchor, ver: null });
    else if (showHome && showPersonal)
      go({ data: anchor, ver: which === 'casa' ? 'agenda' : 'casa' });
  };

  const rawTitle = month
    ? formatDayLabel(anchor, { month: 'long', year: 'numeric' })
    : `${formatDayLabel(start, { day: '2-digit', month: 'short' })} – ${formatDayLabel(addDays(end, -1), { day: '2-digit', month: 'short' })}`;
  const title = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);

  return (
    <section aria-labelledby="cal-title">
      <div className="page-head">
        <h1 id="cal-title">{text.calendarTitle}</h1>
        <div className="page-actions">
          <Link
            to="/tarefas/nova"
            className="btn btn-primary"
            onClick={openModal(calendarUrl({ data: anchor, novo: 'tarefa' }))}
          >
            {text.newTask}
          </Link>
          <Link
            to="/agenda/nova"
            className="btn btn-primary"
            onClick={openModal(calendarUrl({ data: anchor, novo: 'compromisso' }))}
          >
            {text.newAppointment}
          </Link>
        </div>
      </div>
      <div className="cal-toolbar">
        <div className="segmented" role="group" aria-label="Visualização">
          <button
            type="button"
            className="btn"
            aria-pressed={!month}
            onClick={() => go({ modo: false, data: anchor })}
          >
            Semana
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={month}
            onClick={() => go({ modo: true, data: anchor })}
          >
            Mês
          </button>
        </div>
        <div className="cal-nav">
          <button type="button" className="btn" onClick={() => step(-1)} aria-label="Anterior">
            ‹
          </button>
          <button type="button" className="btn" onClick={() => go({})}>
            Hoje
          </button>
          <button type="button" className="btn" onClick={() => step(1)} aria-label="Próximo">
            ›
          </button>
        </div>
        <h2 className="cal-title">{title}</h2>
      </div>
      <ul className="cal-legend" aria-label="Legenda e filtro">
        {(
          [
            { key: 'casa', label: 'Casa', visible: showHome, cls: 'is-home' },
            {
              key: 'agenda',
              label: 'Agenda (só você vê)',
              visible: showPersonal,
              cls: 'is-agenda',
            },
          ] as const
        ).map((m) => (
          <li key={m.key}>
            <button
              type="button"
              className={`legend-item ${m.cls}`}
              aria-pressed={m.visible}
              onClick={() => toggle(m.key)}
            >
              <span className="legend-swatch" aria-hidden="true" />
              {m.label}
            </button>
          </li>
        ))}
        <li className="legend-note">
          <span className="legend-swatch is-overdue" aria-hidden="true" /> Atrasado
        </li>
      </ul>
      {error !== undefined && <p role="alert">{errorText(error)}</p>}
      <div className={`calendar ${month ? 'calendar-month' : 'calendar-week'}`} aria-busy={!data}>
        {month &&
          WEEKDAY_HEADERS.map((d) => (
            <div key={d} className="cal-head" aria-hidden="true">
              {d}
            </div>
          ))}
        {days.map((key) => {
          const items = data?.get(key) ?? [];
          const outside = month && key.slice(0, 7) !== anchor.slice(0, 7);
          return (
            <div
              key={key}
              className={`cal-day${key === today ? ' is-today' : ''}${outside ? ' is-outside' : ''}`}
            >
              <div className="cal-date">
                {month ? (
                  <>
                    <span className="sr-only">{formatDayLabel(key, { weekday: 'long' })}, </span>
                    {formatDayLabel(key, { day: 'numeric' })}
                  </>
                ) : (
                  formatDayLabel(key, { weekday: 'short', day: '2-digit', month: '2-digit' })
                )}
              </div>
              <ul>
                {items.map(({ task, done }) => {
                  const agenda = task.module === 'personal';
                  return (
                    <li
                      key={`${task.id}-${done ? 'd' : 'p'}`}
                      className={`cal-item${agenda ? ' is-agenda' : ' is-home'}${done ? ' is-done' : ''}${task.is_overdue ? ' is-overdue' : ''}`}
                    >
                      <Link
                        to={`${basePath(task.module)}/${task.id}`}
                        onClick={openModal(calendarUrl({ data: anchor, item: task.id }))}
                      >
                        {agenda && (
                          <>
                            <CalendarIcon size={12} className="cal-item-icon" />
                            <span className="sr-only">Agenda: </span>
                          </>
                        )}
                        {done && <CheckIcon size={12} className="cal-item-icon" />}
                        <span className="cal-item-label">{task.title}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
      {itemId && (
        <Modal label="Detalhes do item" onClose={closeModal}>
          <TaskDetails id={itemId} onClose={closeModal} />
        </Modal>
      )}
      {!itemId && novo && (
        <Modal
          label={novo === 'compromisso' ? text.newAppointment : text.newTask}
          onClose={closeModal}
        >
          <NewTask
            modal
            module={novo === 'compromisso' ? 'personal' : 'home'}
            onCancel={closeModal}
            onCreated={closeModal}
          />
        </Modal>
      )}
    </section>
  );
}
