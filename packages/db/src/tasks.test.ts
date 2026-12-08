import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainError } from './client.ts';
import { createTaskService, type Task, type TaskResult, type TaskService } from './tasks.ts';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from './testing.ts';

let pg: PGlite;
let db: PgliteDbClient;
let svc: TaskService;
let f: Fixture;

beforeAll(async () => {
  pg = await createTestDb();
  db = new PgliteDbClient(pg);
  svc = createTaskService(db);
});
afterAll(async () => {
  await pg.close();
});
beforeEach(async () => {
  f = await createFixture(pg);
});

const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

function okTask(result: TaskResult): Task {
  if (!result.ok) {
    throw new Error(`esperava ok, veio ${result.error}`);
  }
  return result.task;
}

async function create(
  title: string,
  extra: Partial<Parameters<TaskService['createTask']>[0]> = {},
) {
  return okTask(
    await svc.createTask({ householdId: f.householdId, actorMemberId: f.ownerId, title, ...extra }),
  );
}

async function events(taskId: string) {
  const res = await pg.query<{ event_type: string; actor_member_id: string | null }>(
    'select event_type, actor_member_id from task_events where task_id = $1 order by seq',
    [taskId],
  );
  return res.rows;
}

async function count(sql: string, params: unknown[]) {
  const res = await pg.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params);
  return res.rows[0]?.n;
}

async function expectDomainError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((e) => e instanceof DomainError && e.code === code);
}

describe('criar tarefa', () => {
  it('cria sem prazo quando nenhum foi informado e registra o evento', async () => {
    const task = await create('Organizar o armário');
    expect(task).toMatchObject({
      title: 'Organizar o armário',
      status: 'pending',
      due_at: null,
      assigned_to_member_id: null,
      created_by_member_id: f.ownerId,
      is_overdue: false,
    });
    expect(await events(task.id)).toEqual([{ event_type: 'created', actor_member_id: f.ownerId }]);
  });

  it('atribui a cada membro e a ambos (sem responsável)', async () => {
    const ana = await create('A', { assignedToMemberId: f.ownerId });
    const pedro = await create('B', { assignedToMemberId: f.memberId });
    const shared = await create('C');
    expect([ana, pedro, shared].map((t) => t.assigned_to_member_id)).toEqual([
      f.ownerId,
      f.memberId,
      null,
    ]);
  });

  it('recusa responsável de outra casa ou inativo', async () => {
    await expectDomainError(create('x', { assignedToMemberId: f.outsiderId }), 'invalid_assignee');
    await expectDomainError(
      create('x', { assignedToMemberId: f.inactiveMemberId }),
      'invalid_assignee',
    );
    expect(await count('tasks where household_id = $1', [f.householdId])).toBe(0);
  });

  it('recusa autor inativo ou de outra casa', async () => {
    const base = { householdId: f.householdId, title: 'x' };
    await expectDomainError(
      svc.createTask({ ...base, actorMemberId: f.inactiveMemberId }),
      'forbidden',
    );
    await expectDomainError(svc.createTask({ ...base, actorMemberId: f.outsiderId }), 'forbidden');
  });

  it('valida a entrada antes de chegar ao banco', async () => {
    await expectDomainError(create('   '), 'invalid_input');
    await expectDomainError(create('x', { effort: 5 }), 'invalid_input');
    await expectDomainError(
      create('x', {
        dueAt: iso(HOUR),
        recurrence: { frequency: 'daily', localTime: '08:00' },
      }),
      'invalid_input',
    );
  });

  it('repetir a mesma mensagem não cria duplicata', async () => {
    const input = {
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      title: 'Comprar pão',
      idempotencyKey: `telegram:${f.householdId}:1`,
    };
    const first = await svc.createTask(input);
    const second = await svc.createTask(input);
    expect(first.ok && second.ok).toBe(true);
    expect(second.replayed).toBe(true);
    expect(okTask(second).id).toBe(okTask(first).id);
    expect(await count('tasks where household_id = $1', [f.householdId])).toBe(1);
  });

  it('não reaproveita chave de idempotência de outra casa', async () => {
    const key = `telegram:${f.householdId}:shared`;
    await svc.createTask({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      title: 'x',
      idempotencyKey: key,
    });
    await expectDomainError(
      svc.createTask({
        householdId: f.otherHouseholdId,
        actorMemberId: f.outsiderId,
        title: 'x',
        idempotencyKey: key,
      }),
      'idempotency_key_conflict',
    );
  });
});

describe('concluir, reabrir e cancelar', () => {
  it('grava quem concluiu e quando, uma única vez', async () => {
    const task = await create('Lavar a louça');
    const before = Date.now();
    const done = await svc.completeTask({
      householdId: f.householdId,
      actorMemberId: f.memberId,
      taskId: task.id,
    });
    const again = await svc.completeTask({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      taskId: task.id,
    });

    const t = okTask(done);
    expect(done).toMatchObject({ event: 'task_completed', next_task: null });
    expect(t.completed_by_member_id).toBe(f.memberId);
    expect(new Date(t.completed_at ?? 0).getTime()).toBeGreaterThanOrEqual(before - 5_000);
    expect(again).toMatchObject({ ok: true, event: 'task_already_completed' });
    expect(okTask(again).completed_by_member_id).toBe(f.memberId);
    expect((await events(task.id)).map((e) => e.event_type)).toEqual(['created', 'completed']);
  });

  it('reenvio da mesma mensagem devolve o mesmo resultado sem reprocessar', async () => {
    const task = await create('x');
    const input = {
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      taskId: task.id,
      idempotencyKey: 'telegram:777:42',
    };
    const first = await svc.completeTask(input);
    const replay = await svc.completeTask(input);
    expect(replay).toEqual({ ...first, replayed: true });
  });

  it('isola casas: ninguém conclui tarefa de outra casa', async () => {
    const task = await create('Segredo do coletivo');
    expect(
      await svc.completeTask({
        householdId: f.otherHouseholdId,
        actorMemberId: f.outsiderId,
        taskId: task.id,
      }),
    ).toEqual({ ok: false, error: 'task_not_found' });
    await expectDomainError(
      svc.completeTask({
        householdId: f.householdId,
        actorMemberId: f.outsiderId,
        taskId: task.id,
      }),
      'forbidden',
    );
    expect(await svc.getTask({ householdId: f.otherHouseholdId, taskId: task.id })).toEqual({
      ok: false,
      error: 'task_not_found',
    });
  });

  it('reabre limpando dados de conclusão e não conclui tarefa cancelada', async () => {
    const task = await create('x');
    const scope = { householdId: f.householdId, actorMemberId: f.ownerId, taskId: task.id };
    await svc.completeTask(scope);
    const reopened = okTask(await svc.reopenTask(scope));
    expect(reopened).toMatchObject({
      status: 'pending',
      completed_at: null,
      completed_by_member_id: null,
    });
    expect(await svc.reopenTask(scope)).toMatchObject({ ok: true, event: 'task_already_open' });

    expect(await svc.cancelTask(scope)).toMatchObject({ ok: true, event: 'task_cancelled' });
    expect(await svc.completeTask(scope)).toMatchObject({ ok: false, error: 'task_cancelled' });
  });

  it('não cancela tarefa já concluída', async () => {
    const task = await create('x');
    const scope = { householdId: f.householdId, actorMemberId: f.ownerId, taskId: task.id };
    await svc.completeTask(scope);
    expect(await svc.cancelTask(scope)).toMatchObject({ ok: false, error: 'task_completed' });
  });
});

describe('criar em lote', () => {
  const scope = () => ({ householdId: f.householdId, actorMemberId: f.ownerId });
  const statuses = async () =>
    (
      await pg.query<{ title: string; status: string }>(
        'select title, status from tasks where household_id = $1 order by title',
        [f.householdId],
      )
    ).rows;

  it('grava todos de uma vez, com módulo e avisos por item, e repetir não duplica', async () => {
    const input = {
      ...scope(),
      idempotencyKey: 'telegram:1:2:batch',
      items: [
        {
          title: 'Dentista',
          module: 'personal' as const,
          dueAt: iso(HOUR * 5),
          remindBeforeMinutes: [30],
        },
        { title: 'Lavar a louça', assignedToMemberId: f.memberId },
      ],
    };
    const r = await svc.createTasks(input);
    if (!r.ok) throw new Error(r.error);
    expect(r.tasks.map((t) => [t.title, t.module, t.owner_member_id])).toEqual([
      ['Dentista', 'personal', f.ownerId],
      ['Lavar a louça', 'home', null],
    ]);
    expect(r.tasks[0]?.remind_before_minutes).toEqual([30]);
    expect(r.tasks[1]?.assigned_to_member_id).toBe(f.memberId);
    expect(await svc.createTasks(input)).toEqual({ ...r, replayed: true });
    expect(await count('tasks where household_id = $1', [f.householdId])).toBe(2);
  });

  it('um item inválido não grava nenhum', async () => {
    await expectDomainError(
      svc.createTasks({
        ...scope(),
        items: [{ title: 'A' }, { title: 'B', assignedToMemberId: f.outsiderId }],
      }),
      'invalid_assignee',
    );
    expect(await count('tasks where household_id = $1', [f.householdId])).toBe(0);
    await expectDomainError(svc.createTasks({ ...scope(), items: [] }), 'invalid_input');
  });

  it('desfazer cancela o lote inteiro; o seguinte volta à ação anterior', async () => {
    await create('Antes');
    await svc.createTasks({ ...scope(), items: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] });
    const undo = await svc.undoLastAction({ ...scope(), idempotencyKey: 'web:undo-lote' });
    expect(undo).toMatchObject({ ok: true, event: 'action_undone', undone_event_type: 'created' });
    expect((undo as { tasks?: Task[] }).tasks?.map((t) => t.status)).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
    expect(await statuses()).toEqual([
      { title: 'A', status: 'cancelled' },
      { title: 'Antes', status: 'pending' },
      { title: 'B', status: 'cancelled' },
      { title: 'C', status: 'cancelled' },
    ]);
    expect(await svc.undoLastAction({ ...scope(), idempotencyKey: 'web:undo-lote' })).toMatchObject(
      { ok: true, replayed: true },
    );
    await svc.undoLastAction(scope());
    expect((await statuses()).find((t) => t.title === 'Antes')?.status).toBe('cancelled');
  });

  it('se outra pessoa mexeu num item, nada do lote é desfeito', async () => {
    const r = await svc.createTasks({ ...scope(), items: [{ title: 'A' }, { title: 'B' }] });
    if (!r.ok) throw new Error(r.error);
    await svc.completeTask({
      householdId: f.householdId,
      actorMemberId: f.memberId,
      taskId: r.tasks[1]?.id ?? '',
    });
    const undo = await svc.undoLastAction({ ...scope(), idempotencyKey: 'web:undo-conflito' });
    expect(undo).toMatchObject({ ok: false, error: 'undo_conflict', task: { title: 'B' } });
    expect(await statuses()).toEqual([
      { title: 'A', status: 'pending' },
      { title: 'B', status: 'completed' },
    ]);
    expect(
      await svc.undoLastAction({ ...scope(), idempotencyKey: 'web:undo-conflito' }),
    ).toMatchObject({ ok: false, error: 'undo_conflict', replayed: true });
  });
});

describe('editar', () => {
  it('registra só os campos alterados e permite voltar a responsabilidade compartilhada', async () => {
    const task = await create('Passar roupa', { assignedToMemberId: f.memberId });
    const result = await svc.updateTask({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      taskId: task.id,
      changes: { title: 'Passar roupa social', assignedToMemberId: null, priority: 'normal' },
    });
    expect(result).toMatchObject({
      ok: true,
      event: 'task_updated',
      changes: { title: 'Passar roupa social', assigned_to_member_id: null },
    });
    const ev = await pg.query<{ old_values: unknown; new_values: unknown }>(
      `select old_values, new_values from task_events where task_id = $1 and event_type = 'updated'`,
      [task.id],
    );
    expect(ev.rows[0]).toEqual({
      old_values: { title: 'Passar roupa', assigned_to_member_id: f.memberId },
      new_values: { title: 'Passar roupa social', assigned_to_member_id: null },
    });
  });

  it('não gera evento quando nada muda e recusa campos desconhecidos', async () => {
    const task = await create('x');
    const scope = { householdId: f.householdId, actorMemberId: f.ownerId, taskId: task.id };
    expect(await svc.updateTask({ ...scope, changes: { title: 'x' } })).toMatchObject({
      event: 'task_unchanged',
    });
    await expectDomainError(
      svc.updateTask({ ...scope, changes: { status: 'completed' } as never }),
      'invalid_input',
    );
    await expectDomainError(
      db.call('update_task', {
        p_household_id: f.householdId,
        p_actor_member_id: f.ownerId,
        p_task_id: task.id,
        p_changes: { status: 'completed' },
      }),
      'invalid_input',
    );
    expect(await events(task.id)).toHaveLength(1);
  });
});

describe('consultas', () => {
  it('separa pendentes, atrasadas, por prazo, concluídas, por pessoa e de treino', async () => {
    const overdue = await create('Atrasada', {
      dueAt: iso(-2 * HOUR),
      assignedToMemberId: f.memberId,
    });
    const soon = await create('Vence amanhã', { dueAt: iso(20 * HOUR) });
    const later = await create('Vence mês que vem', { dueAt: iso(30 * 24 * HOUR) });
    const done = await create('Feita');
    await create('Treino: regar plantas', { isTutorial: true });
    await svc.completeTask({
      householdId: f.householdId,
      actorMemberId: f.memberId,
      taskId: done.id,
    });

    const titles = async (input: Omit<Parameters<TaskService['listTasks']>[0], 'householdId'>) =>
      (await svc.listTasks({ householdId: f.householdId, ...input })).tasks.map((t) => t.title);

    expect(await titles({ view: 'open' })).toEqual([overdue.title, soon.title, later.title]);
    expect(await titles({ view: 'overdue' })).toEqual([overdue.title]);
    expect(await titles({ view: 'due', from: iso(0), to: iso(7 * 24 * HOUR) })).toEqual([
      soon.title,
    ]);
    expect(await titles({ view: 'completed', from: iso(-HOUR) })).toEqual([done.title]);
    expect(await titles({ view: 'open', assignedToMemberId: f.memberId })).toEqual([overdue.title]);
    expect(await titles({ view: 'open', onlyShared: true })).toEqual([soon.title, later.title]);
    expect(await titles({ view: 'all', includeTutorial: true })).toContain('Treino: regar plantas');

    const list = await svc.listTasks({ householdId: f.householdId, view: 'overdue' });
    expect(list.tasks[0]?.is_overdue).toBe(true);
  });

  it('suporta busca sem acentos, filtros por cômodo/categoria, ordenação e paginação', async () => {
    await create('Lavar a louça', {
      room: 'Cozinha',
      category: 'Limpeza',
      priority: 'low',
      dueAt: iso(HOUR),
    });
    await create('Pagar água', {
      room: 'Escritório',
      category: 'Contas',
      priority: 'high',
      dueAt: iso(2 * HOUR),
    });
    await create('Limpar fogão', {
      room: 'Cozinha',
      category: 'Manutenção',
      priority: 'normal',
      dueAt: iso(3 * HOUR),
    });

    const bySearch = await svc.listTasks({ householdId: f.householdId, search: 'louca' });
    expect(bySearch.tasks.map((t) => t.title)).toEqual(['Lavar a louça']);
    expect(bySearch.has_more).toBe(false);

    const byRoom = await svc.listTasks({ householdId: f.householdId, room: 'escritorio' });
    expect(byRoom.tasks.map((t) => t.title)).toEqual(['Pagar água']);

    const byCategory = await svc.listTasks({ householdId: f.householdId, category: 'manutencao' });
    expect(byCategory.tasks.map((t) => t.title)).toEqual(['Limpar fogão']);

    const byPriority = await svc.listTasks({ householdId: f.householdId, sort: 'priority' });
    expect(byPriority.tasks.map((t) => t.title)).toEqual([
      'Pagar água',
      'Limpar fogão',
      'Lavar a louça',
    ]);

    const page1 = await svc.listTasks({ householdId: f.householdId, limit: 2, offset: 0 });
    expect(page1.tasks.map((t) => t.title)).toEqual(['Lavar a louça', 'Pagar água']);
    expect(page1.has_more).toBe(true);

    const page2 = await svc.listTasks({ householdId: f.householdId, limit: 2, offset: 2 });
    expect(page2.tasks.map((t) => t.title)).toEqual(['Limpar fogão']);
    expect(page2.has_more).toBe(false);
  });

  it('totais não dependem do limite das listas e usam o fuso da casa', async () => {
    const now = '2026-11-18T12:00:00.000Z';
    await pg.query(
      `insert into tasks (household_id, title) select $1, 'Pendente ' || n from generate_series(1, 250) n`,
      [f.householdId],
    );
    const row = (title: string, due: string | null, done?: [string, string]) =>
      pg.query(
        `insert into tasks (household_id, title, due_at, status, completed_at, completed_by_member_id)
         values ($1, $2, $3, $4, $5, $6)`,
        [
          f.householdId,
          title,
          due,
          done ? 'completed' : 'pending',
          done?.[0] ?? null,
          done?.[1] ?? null,
        ],
      );
    await row('Atrasada', '2026-11-17T12:00:00Z');
    await row('Último instante da janela', '2026-11-26T02:59:00Z');
    await row('Fora da janela', '2026-11-26T03:00:00Z');
    await row('Sábado à noite', null, ['2026-11-15T02:59:00Z', f.ownerId]);
    await row('Domingo 00:00', null, ['2026-11-15T03:00:00Z', f.ownerId]);
    await row('Terça', null, ['2026-11-17T12:00:00Z', f.memberId]);
    await create('Treino', { isTutorial: true });
    await create('Item pessoal', { module: 'personal' });

    expect(await svc.taskCounts({ householdId: f.householdId, now })).toEqual({
      ok: true,
      open: 253,
      overdue: 1,
      due_week: 1,
      completed_week: 2,
      completed_by: { [f.ownerId]: 1, [f.memberId]: 1 },
    });
  });

  it('detalhes trazem o histórico em ordem', async () => {
    const task = await create('x');
    await svc.completeTask({
      householdId: f.householdId,
      actorMemberId: f.memberId,
      taskId: task.id,
    });
    const details = await svc.getTask({ householdId: f.householdId, taskId: task.id });
    expect(details.events?.map((e) => [e.event_type, e.actor_member_id])).toEqual([
      ['created', f.ownerId],
      ['completed', f.memberId],
    ]);
  });
});
