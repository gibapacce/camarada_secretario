import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainError } from './client.ts';
import { createPhotoService, type PhotoService } from './photos.ts';
import { createReminderService, type ReminderService } from './reminders.ts';
import { createTaskService, type Task, type TaskService } from './tasks.ts';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from './testing.ts';

let pg: PGlite;
let db: PgliteDbClient;
let svc: TaskService;
let photos: PhotoService;
let reminders: ReminderService;
let f: Fixture;

beforeAll(async () => {
  pg = await createTestDb();
  db = new PgliteDbClient(pg);
  svc = createTaskService(db);
  photos = createPhotoService(db);
  reminders = createReminderService(db);
});
afterAll(async () => {
  await pg.close();
});
beforeEach(async () => {
  f = await createFixture(pg);
});

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('valor esperado ausente');
  return value;
}

async function createPersonal(extra: Partial<Parameters<TaskService['createTask']>[0]> = {}) {
  const r = await svc.createTask({
    householdId: f.householdId,
    actorMemberId: f.ownerId,
    title: 'Consulta no dentista',
    module: 'personal',
    ...extra,
  });
  if (!r.ok) throw new Error(`esperava ok, veio ${r.error}`);
  return r.task;
}

const asOwner = (taskId: string) => ({
  householdId: f.householdId,
  actorMemberId: f.ownerId,
  taskId,
});
const asOther = (taskId: string) => ({
  householdId: f.householdId,
  actorMemberId: f.memberId,
  taskId,
});

describe('criação por módulo', () => {
  it('tarefa comum continua sendo da casa, sem dono', async () => {
    const r = await svc.createTask({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      title: 'Lavar a louça',
    });
    expect(r.ok && r.task).toMatchObject({ module: 'home', owner_member_id: null });
  });

  it('item pessoal pertence a quem criou e não aceita responsável nem treino', async () => {
    const task = await createPersonal({ actorMemberId: f.memberId });
    expect(task).toMatchObject({
      module: 'personal',
      owner_member_id: f.memberId,
      assigned_to_member_id: null,
    });

    const create = (args: Record<string, unknown>) =>
      db.call('create_task', {
        p_household_id: f.householdId,
        p_actor_member_id: f.ownerId,
        p_title: 'x',
        p_module: 'personal',
        ...args,
      });
    for (const args of [{ p_assigned_to_member_id: f.memberId }, { p_is_tutorial: true }]) {
      await expect(create(args)).rejects.toSatisfy(
        (e) => e instanceof DomainError && e.code === 'invalid_input',
      );
    }
    await expect(create({ p_module: 'outro' })).rejects.toBeInstanceOf(DomainError);
  });

  it('o banco recusa item pessoal sem dono ou com responsável', async () => {
    const insert = (sql: string) =>
      pg.query(
        `insert into tasks (household_id, title, module, owner_member_id, assigned_to_member_id)
         values ($1, 'x', ${sql})`,
        [f.householdId, f.ownerId],
      );
    await expect(insert(`'personal', null, null`)).rejects.toThrow();
    await expect(insert(`'home', $2, null`)).rejects.toThrow();
    await expect(insert(`'personal', $2, $2`)).rejects.toThrow();
  });
});

describe('privacidade do módulo pessoal', () => {
  it('outra pessoa da casa não vê o item em nenhuma consulta', async () => {
    const task = await createPersonal();
    await svc.createTask({ householdId: f.householdId, actorMemberId: f.ownerId, title: 'Casa' });

    const titles = async (input: Parameters<TaskService['listTasks']>[0]) =>
      (await svc.listTasks(input)).tasks.map((t) => t.title);

    expect(await titles({ householdId: f.householdId, view: 'all' })).toEqual(['Casa']);
    expect(await titles({ householdId: f.householdId, view: 'all', limit: 200 })).toEqual(['Casa']);
    expect(
      await titles({
        householdId: f.householdId,
        view: 'all',
        module: 'personal',
        viewerMemberId: f.memberId,
      }),
    ).toEqual([]);
    expect(
      await titles({
        householdId: f.householdId,
        view: 'all',
        module: 'personal',
        viewerMemberId: f.ownerId,
      }),
    ).toEqual([task.title]);

    const hidden = { ok: false, error: 'task_not_found' };
    expect(await svc.getTask({ householdId: f.householdId, taskId: task.id })).toEqual(hidden);
    expect(
      await svc.getTask({
        householdId: f.householdId,
        taskId: task.id,
        viewerMemberId: f.memberId,
      }),
    ).toEqual(hidden);
    expect(
      await svc.getTask({ householdId: f.householdId, taskId: task.id, viewerMemberId: f.ownerId }),
    ).toMatchObject({ ok: true, task: { id: task.id } });
  });

  it('listar o módulo pessoal exige a pessoa que consulta', async () => {
    await expect(
      svc.listTasks({ householdId: f.householdId, module: 'personal' }),
    ).rejects.toBeInstanceOf(DomainError);
    await expect(
      svc.listTasks({
        householdId: f.householdId,
        module: 'personal',
        viewerMemberId: f.outsiderId,
      }),
    ).rejects.toSatisfy((e) => e instanceof DomainError && e.code === 'forbidden');
  });

  it('outra pessoa não altera o item pela API de comandos e nada muda', async () => {
    const task = await createPersonal();
    const notFound = { ok: false, error: 'task_not_found' };

    expect(await svc.completeTask(asOther(task.id))).toEqual(notFound);
    expect(await svc.cancelTask(asOther(task.id))).toEqual(notFound);
    expect(await svc.reopenTask(asOther(task.id))).toEqual(notFound);
    expect(await svc.updateTask({ ...asOther(task.id), changes: { title: 'Invadido' } })).toEqual(
      notFound,
    );

    const row = await pg.query<{ title: string; status: string }>(
      'select title, status from tasks where id = $1',
      [task.id],
    );
    expect(row.rows).toEqual([{ title: 'Consulta no dentista', status: 'pending' }]);
    const events = await pg.query('select 1 from task_events where task_id = $1', [task.id]);
    expect(events.rows).toHaveLength(1);
  });

  it('o dono conclui, reabre, edita e não consegue atribuir o item a outra pessoa', async () => {
    const task = await createPersonal();
    expect(
      await svc.updateTask({ ...asOwner(task.id), changes: { title: 'Dentista 15h' } }),
    ).toMatchObject({
      ok: true,
      event: 'task_updated',
    });
    await expect(
      svc.updateTask({ ...asOwner(task.id), changes: { assignedToMemberId: f.memberId } }),
    ).rejects.toSatisfy((e) => e instanceof DomainError && e.code === 'invalid_input');
    expect(await svc.completeTask(asOwner(task.id))).toMatchObject({ event: 'task_completed' });
    expect(await svc.reopenTask(asOwner(task.id))).toMatchObject({ event: 'task_reopened' });
  });

  it('fotos do item pessoal só são anexadas e removidas pelo dono', async () => {
    const task = await createPersonal();
    const photoId = crypto.randomUUID();
    const photo = {
      householdId: f.householdId,
      taskId: task.id,
      photoId,
      contentType: 'image/jpeg' as const,
      sizeBytes: 100,
    };

    expect(await photos.addPhoto({ ...photo, actorMemberId: f.memberId })).toEqual({
      ok: false,
      error: 'task_not_found',
    });
    expect(await photos.addPhoto({ ...photo, actorMemberId: f.ownerId })).toMatchObject({
      ok: true,
    });

    expect(
      await photos.deletePhoto({
        householdId: f.householdId,
        actorMemberId: f.memberId,
        photoId,
      }),
    ).toEqual({ ok: false, error: 'photo_not_found' });
    const row = await pg.query('select 1 from task_photos where id = $1 and deleted_at is null', [
      photoId,
    ]);
    expect(row.rows).toHaveLength(1);
    expect(
      await photos.deletePhoto({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        photoId,
      }),
    ).toMatchObject({ ok: true, event: 'photo_removed' });
  });

  it('desfazer afeta só as ações da própria pessoa e preserva o item pessoal', async () => {
    const task = await createPersonal();
    const other = await svc.undoLastAction({
      householdId: f.householdId,
      actorMemberId: f.memberId,
    });
    expect(other).toEqual({ ok: false, error: 'nothing_to_undo' });

    const undone = await svc.undoLastAction({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
    });
    expect(undone).toMatchObject({ ok: true, task: { id: task.id, status: 'cancelled' } });
  });
});

describe('recorrência no módulo pessoal', () => {
  it('a próxima ocorrência continua sendo do mesmo dono', async () => {
    const task = await createPersonal({
      title: 'Tomar o remédio',
      recurrence: { frequency: 'daily', localTime: '08:00' },
    });
    const done = await svc.completeTask(asOwner(task.id));
    const next = (done.ok && done.next_task) as Task;
    expect(next).toMatchObject({ module: 'personal', owner_member_id: f.ownerId });
    expect(next.id).not.toBe(task.id);

    expect(await svc.completeTask(asOther(next.id))).toEqual({
      ok: false,
      error: 'task_not_found',
    });
  });
});

describe('lembretes do módulo pessoal', () => {
  it('chegam só ao dono, mesmo havendo outra pessoa com Telegram', async () => {
    await pg.query(
      `update household_members set telegram_user_id = 101, telegram_chat_id = 101 where id = $1`,
      [f.ownerId],
    );
    await pg.query(
      `update household_members set telegram_user_id = 202, telegram_chat_id = 202 where id = $1`,
      [f.memberId],
    );
    const insert = (title: string, module: string, owner: string | null) =>
      pg.query(
        `insert into tasks (household_id, title, due_at, created_at, module, owner_member_id)
         values ($1, $2, '2026-11-20T18:00:00Z', '2026-11-01T11:00:00Z', $3, $4)`,
        [f.householdId, title, module, owner],
      );
    await insert('Consulta', 'personal', f.memberId);
    await insert('Lavar a louça', 'home', null);

    const jobs = await reminders.claim({ now: new Date('2026-11-20T18:00:00Z') });
    const byTitle = (title: string) => jobs.filter((j) => j.task.title === title);

    expect(byTitle('Consulta')).toHaveLength(1);
    expect(byTitle('Consulta')[0]).toMatchObject({
      chat_id: 202,
      task: { module: 'personal', shared: false },
    });
    expect(
      byTitle('Lavar a louça')
        .map((j) => j.chat_id)
        .sort(),
    ).toEqual([101, 202]);
    expect(must(byTitle('Lavar a louça')[0]).task).toMatchObject({ module: 'home', shared: true });
  });
});

describe('campos de compromisso (local e levar/preparar)', () => {
  const invalid = (e: unknown) => e instanceof DomainError && e.code === 'invalid_input';

  it('guarda local e preparação sem espaços sobrando e herda na próxima ocorrência', async () => {
    const task = await createPersonal({
      title: 'Fisioterapia',
      description: 'Sala 3',
      location: '  Clínica Sorriso ',
      preparation: ' Toalha e carteirinha ',
      recurrence: { frequency: 'daily', localTime: '08:00' },
    });
    expect(task).toMatchObject({
      description: 'Sala 3',
      location: 'Clínica Sorriso',
      preparation: 'Toalha e carteirinha',
    });
    const done = await svc.completeTask(asOwner(task.id));
    expect(done.ok && done.next_task).toMatchObject({
      location: 'Clínica Sorriso',
      preparation: 'Toalha e carteirinha',
    });
  });

  it('edita, limpa e desfaz; só o dono altera', async () => {
    const task = await createPersonal({ location: 'Clínica A' });
    const edited = await svc.updateTask({
      ...asOwner(task.id),
      changes: { location: 'Clínica B', preparation: 'Exames' },
    });
    expect(edited).toMatchObject({
      ok: true,
      changes: { location: 'Clínica B', preparation: 'Exames' },
    });
    expect(
      await svc.updateTask({ ...asOther(task.id), changes: { location: 'Invadido' } }),
    ).toEqual({ ok: false, error: 'task_not_found' });

    const undone = await svc.undoLastAction({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
    });
    expect(undone).toMatchObject({
      ok: true,
      task: { location: 'Clínica A', preparation: null },
    });

    await svc.updateTask({ ...asOwner(task.id), changes: { location: null } });
    const details = await svc.getTask({
      householdId: f.householdId,
      taskId: task.id,
      viewerMemberId: f.ownerId,
    });
    expect(details.task?.location).toBeNull();
  });

  it('tarefa da casa não aceita esses campos, nem no banco', async () => {
    const home = await svc.createTask({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      title: 'Lavar a louça',
    });
    const taskId = must(home.ok ? home.task.id : undefined);

    await expect(
      svc.createTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        title: 'x',
        location: 'Cozinha',
      }),
    ).rejects.toSatisfy(invalid);
    await expect(
      svc.updateTask({ ...asOwner(taskId), changes: { preparation: 'Luvas' } }),
    ).rejects.toSatisfy(invalid);
    await expect(
      pg.query(`update tasks set location = 'x' where id = $1`, [taskId]),
    ).rejects.toThrow();
  });

  it('respeita os limites de tamanho', async () => {
    await expect(createPersonal({ location: 'a'.repeat(201) })).rejects.toSatisfy(invalid);
    await expect(createPersonal({ preparation: 'a'.repeat(501) })).rejects.toSatisfy(invalid);
  });
});
