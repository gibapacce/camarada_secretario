import { TaskForm } from '../components/TaskForm.tsx';
import type { Task } from '../lib/api.ts';
import { useApp } from '../lib/app-context.ts';
import { basePath } from '../lib/modules.ts';
import { navigate } from '../lib/router.tsx';

export function NewTaskPage({ module = 'home' }: { module?: Task['module'] }) {
  return (
    <NewTask
      module={module}
      onCancel={() => window.history.back()}
      onCreated={(task) => navigate(`${basePath(module)}/${task.id}`, true)}
    />
  );
}

/** Formulário de criação com título e envio. Na página usa h1; no modal do calendário, h2. */
export function NewTask({
  module = 'home',
  modal = false,
  onCancel,
  onCreated,
}: {
  module?: Task['module'];
  modal?: boolean;
  onCancel: () => void;
  onCreated: (task: Task) => void;
}) {
  const { api, text, runAction } = useApp();
  const title = module === 'personal' ? text.newAppointment : text.newTask;
  const Heading = modal ? 'h2' : 'h1';
  return (
    <section aria-labelledby="new-title">
      <Heading id="new-title">{title}</Heading>
      <TaskForm
        module={module}
        onCancel={onCancel}
        onSubmit={async (data) => {
          if (data.kind !== 'create') return;
          await runAction((key) => api.createTask(data.input, key), 'created', {
            undoable: true,
            title: data.input.title,
            onDone: (r) => r.ok && onCreated(r.task),
          });
        }}
      />
    </section>
  );
}
