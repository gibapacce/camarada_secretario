import { TaskForm } from '../components/TaskForm.tsx';
import type { Task } from '../lib/api.ts';
import { useApp } from '../lib/app-context.ts';
import { basePath } from '../lib/modules.ts';
import { navigate } from '../lib/router.tsx';

export function NewTaskPage({ module = 'home' }: { module?: Task['module'] }) {
  const { api, text, runAction } = useApp();
  const title = module === 'personal' ? text.newAppointment : text.newTask;
  return (
    <section aria-labelledby="new-title">
      <h1 id="new-title">{title}</h1>
      <TaskForm
        module={module}
        onCancel={() => window.history.back()}
        onSubmit={async (data) => {
          if (data.kind !== 'create') return;
          await runAction((key) => api.createTask(data.input, key), 'created', {
            undoable: true,
            title: data.input.title,
            onDone: (r) => r.ok && navigate(`${basePath(module)}/${r.task.id}`, true),
          });
        }}
      />
    </section>
  );
}
