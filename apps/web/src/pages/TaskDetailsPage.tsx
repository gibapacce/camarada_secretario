import { useCallback, useState } from 'react';
import { PhotoSection } from '../components/PhotoSection.tsx';
import { TaskBadges, priorityLabel, STATUS_LABEL } from '../components/TaskList.tsx';
import { TaskForm } from '../components/TaskForm.tsx';
import { errorText, type TaskEvent } from '../lib/api.ts';
import { useApp, useLoad } from '../lib/app-context.ts';
import { basePath, formatRecurrenceRule } from '../lib/modules.ts';
import { Link } from '../lib/router.tsx';
import { alertLabels } from '@camarada/persona';
import { formatDateTime } from '@camarada/shared';

const EVENT_LABEL: Record<TaskEvent['event_type'], string> = {
  created: 'criou',
  updated: 'editou',
  completed: 'concluiu',
  reopened: 'reabriu',
  cancelled: 'cancelou',
  undone: 'desfez a última ação',
};

const FIELD_LABEL: Record<string, string> = {
  title: 'título',
  description: 'descrição',
  assigned_to_member_id: 'responsável',
  due_at: 'prazo',
  priority: 'prioridade',
  effort: 'esforço',
  category: 'categoria',
  room: 'cômodo',
  location: 'local',
  preparation: 'levar/preparar',
  remind_before_minutes: 'avisos',
  reminder_mode: 'modo dos avisos',
  remind_at_due: 'aviso na hora',
  recurrence: 'repetição',
  recurrence_stopped: 'série encerrada',
  status: 'situação',
};

export function TaskDetailsPage({ id }: { id: string }) {
  return <TaskDetails id={id} />;
}

/**
 * Detalhes de um item com todas as ações. Na página ocupa a tela; no modal do calendário
 * (`onClose` informado) usa títulos de nível 2 e fecha depois de cancelar.
 */
export function TaskDetails({ id, onClose }: { id: string; onClose?: () => void }) {
  const { api, tz, text, memberName, runAction, version, pending } = useApp();
  const [editing, setEditing] = useState(false);
  const modal = onClose !== undefined;
  const Heading = modal ? 'h2' : 'h1';
  const Sub = modal ? 'h3' : 'h2';

  const load = useCallback(() => {
    void version;
    return api.getTask(id);
  }, [api, id, version]);
  const { data, error } = useLoad(load);

  if (error !== undefined) {
    return (
      <section>
        <p role="alert">{errorText(error)}</p>
        {modal ? (
          <button type="button" className="btn" onClick={onClose}>
            Fechar
          </button>
        ) : (
          <Link to="/tarefas">Voltar para a lista</Link>
        )}
      </section>
    );
  }
  if (!data?.task) {
    return <p aria-busy="true">Carregando…</p>;
  }

  const task = data.task;
  const personal = task.module === 'personal';
  const open = task.status === 'pending' || task.status === 'in_progress';
  const act = (
    action: 'complete' | 'reopen' | 'cancel',
    event: 'completed' | 'reopened' | 'cancelled',
    stop?: boolean,
  ) =>
    runAction((key) => api.taskAction(task.id, action, key, stop), event, {
      undoable: true,
      title: task.title,
      ...(modal && action === 'cancel' && { onDone: (r) => r.ok && onClose() }),
    });

  if (editing) {
    return (
      <section aria-labelledby="edit-title">
        <Heading id="edit-title">Editar: {task.title}</Heading>
        <TaskForm
          task={task}
          recurrence={data.recurrence ?? null}
          onCancel={() => setEditing(false)}
          onSubmit={async (d) => {
            if (d.kind !== 'update') return;
            const hasRecurrenceChange = d.recurrence !== undefined || d.stopRecurrence === true;
            if (Object.keys(d.changes).length === 0 && !hasRecurrenceChange) {
              setEditing(false);
              return;
            }
            const options = {
              ...(d.recurrence && { recurrence: d.recurrence }),
              ...(d.recurrenceScope && { recurrenceScope: d.recurrenceScope }),
              ...(d.stopRecurrence && { stopRecurrence: d.stopRecurrence }),
            };
            await runAction(
              (key) =>
                api.updateTask(
                  task.id,
                  d.changes,
                  key,
                  Object.keys(options).length > 0 ? options : undefined,
                ),
              'updated',
              {
                undoable: true,
                title: task.title,
                onDone: (r) => r.ok && setEditing(false),
              },
            );
          }}
        />
      </section>
    );
  }

  return (
    <section aria-labelledby="task-title" className="task-details">
      {!modal && (
        <p>
          <Link to={basePath(task.module)}>← {personal ? text.agendaTitle : text.tasksTitle}</Link>
        </p>
      )}
      <Heading id="task-title">{task.title}</Heading>
      <p className="task-meta">
        <TaskBadges task={task} />
      </p>
      {task.description && (
        <p className="description">
          {personal && <strong>Observações: </strong>}
          {task.description}
        </p>
      )}
      <dl className="details-grid">
        <dt>Situação</dt>
        <dd>{STATUS_LABEL[task.status]}</dd>
        {!personal && (
          <>
            <dt>Responsável</dt>
            <dd>{memberName(task.assigned_to_member_id)}</dd>
          </>
        )}
        <dt>Prazo</dt>
        <dd>{task.due_at ? formatDateTime(task.due_at, tz) : 'Sem prazo'}</dd>
        {data.recurrence && (
          <>
            <dt>Repetição</dt>
            <dd>{formatRecurrenceRule(data.recurrence)}</dd>
          </>
        )}
        {task.location && (
          <>
            <dt>Local</dt>
            <dd>{task.location}</dd>
          </>
        )}
        {task.preparation && (
          <>
            <dt>Levar / preparar</dt>
            <dd>{task.preparation}</dd>
          </>
        )}
        {(task.remind_before_minutes.length > 0 || task.reminder_mode === 'custom') && (
          <>
            <dt>Avisos</dt>
            <dd>
              {[
                ...alertLabels(task.remind_before_minutes, task.due_at, tz),
                ...(task.reminder_mode === 'custom' && task.remind_at_due ? ['na hora'] : []),
              ].join(', ') || 'Nenhum'}
              {task.reminder_mode === 'custom' && ' (só estes)'}
            </dd>
          </>
        )}
        <dt>Prioridade</dt>
        <dd>{priorityLabel(task.priority)}</dd>
        {task.effort && (
          <>
            <dt>Esforço</dt>
            <dd>{task.effort}</dd>
          </>
        )}
        {task.category && (
          <>
            <dt>Categoria</dt>
            <dd>{task.category}</dd>
          </>
        )}
        {task.room && (
          <>
            <dt>Cômodo</dt>
            <dd>{task.room}</dd>
          </>
        )}
        <dt>Criada por</dt>
        <dd>
          {task.created_by_member_id ? memberName(task.created_by_member_id) : 'Sistema'} em{' '}
          {formatDateTime(task.created_at, tz)}
        </dd>
        {task.completed_at && (
          <>
            <dt>Concluída por</dt>
            <dd>
              {memberName(task.completed_by_member_id)} em {formatDateTime(task.completed_at, tz)}
            </dd>
          </>
        )}
      </dl>

      <div className="actions">
        {open && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={pending}
            onClick={() => act('complete', 'completed')}
          >
            Concluir
          </button>
        )}
        {task.status === 'completed' && (
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => act('reopen', 'reopened')}
          >
            Reabrir
          </button>
        )}
        {open && (
          <button type="button" className="btn" disabled={pending} onClick={() => setEditing(true)}>
            Editar
          </button>
        )}
        {open && (
          <button
            type="button"
            className="btn btn-danger"
            disabled={pending}
            onClick={() => {
              if (!window.confirm(`Cancelar "${task.title}"?`)) return;
              const stop =
                task.recurrence_rule_id !== null &&
                window.confirm('Encerrar também as próximas repetições?');
              void act('cancel', 'cancelled', stop);
            }}
          >
            Cancelar tarefa
          </button>
        )}
      </div>

      <Sub>{text.photosTitle}</Sub>
      <PhotoSection taskId={task.id} photos={data.photos ?? []} />

      <Sub>{text.historyTitle}</Sub>
      <ol className="history">
        {(data.events ?? [])
          .slice()
          .reverse()
          .map((e) => (
            <li key={e.id}>
              <time dateTime={e.created_at}>{formatDateTime(e.created_at, tz)}</time>{' '}
              <strong>{e.actor_member_id ? memberName(e.actor_member_id) : 'Sistema'}</strong>{' '}
              {EVENT_LABEL[e.event_type]}
              {e.event_type === 'updated' && e.new_values && (
                <span className="muted">
                  {' '}
                  (
                  {Object.keys(e.new_values)
                    .map((k) => FIELD_LABEL[k] ?? k)
                    .join(', ')}
                  )
                </span>
              )}
            </li>
          ))}
      </ol>
    </section>
  );
}
