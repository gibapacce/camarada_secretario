import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainError } from './client.ts';
import { createReminderService, type ReminderService } from './reminders.ts';
import { createTaskService, type TaskService } from './tasks.ts';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from './testing.ts';

let pg: PGlite;
let db: PgliteDbClient;
let reminders: ReminderService;
let tasks: TaskService;
let f: Fixture;

beforeAll(async () => {
  pg = await createTestDb();
  db = new PgliteDbClient(pg);
  reminders = createReminderService(db);
  tasks = createTaskService(db);
});
afterAll(async () => {
  await pg.close();
});
beforeEach(async () => {
  await pg.query('delete from reminder_deliveries');
  await pg.query('delete from tasks');
  await pg.query('update household_members set telegram_user_id = null, telegram_chat_id = null');
  f = await createFixture(pg);
  await link(f.ownerId, 101);
  await link(f.memberId, 202);
});

function link(memberId: string, chat: number) {
  return pg.query(
    'update household_members set telegram_user_id = $2, telegram_chat_id = $2 where id = $1',
    [memberId, chat],
  );
}

/** Horário local de São Paulo (UTC-3, sem horário de verão). Silêncio padrão: 21:00–09:00. */
const at = (local: string) => new Date(`${local.replace(' ', 'T')}:00-03:00`);

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('valor esperado ausente');
  return value;
}

async function task(opts: {
  due: string;
  offsets: number[];
  created?: string;
  assignee?: string | null;
  module?: 'home' | 'personal';
  owner?: string | null;
  mode?: 'default' | 'custom';
  atDue?: boolean;
}): Promise<string> {
  const res = await pg.query<{ id: string }>(
    `insert into tasks (household_id, title, due_at, assigned_to_member_id, created_at,
       remind_before_minutes, module, owner_member_id, reminder_mode, remind_at_due)
     values ($1, 'Consulta', $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [
      f.householdId,
      at(opts.due).toISOString(),
      opts.assignee === undefined ? f.ownerId : opts.assignee,
      at(opts.created ?? '2026-11-01 08:00').toISOString(),
      opts.offsets,
      opts.module ?? 'home',
      opts.owner ?? null,
      opts.mode ?? 'default',
      opts.atDue ?? true,
    ],
  );
  return must(res.rows[0]).id;
}

const claim = (local: string) => reminders.claim({ now: at(local) });

async function sendAll(local: string) {
  const jobs = await claim(local);
  for (const j of jobs) await reminders.finish(j.id, 'sent', undefined, at(local));
  return jobs;
}

const summary = (jobs: Awaited<ReturnType<typeof claim>>) =>
  jobs.map((j) => [j.type, j.offset_minutes]);

describe('avisos com antecedência', () => {
  it('cada antecedência sai uma única vez, no horário certo, antes do aviso do prazo', async () => {
    await task({ due: '2026-11-21 15:00', offsets: [60, 1440] });

    expect(await claim('2026-11-20 14:59')).toEqual([]);
    expect(summary(await sendAll('2026-11-20 15:00'))).toEqual([['before', 1440]]);
    expect(await claim('2026-11-21 13:59')).toEqual([]);
    expect(summary(await sendAll('2026-11-21 14:00'))).toEqual([['before', 60]]);
    expect(summary(await sendAll('2026-11-21 15:00'))).toEqual([['due', null]]);

    for (const when of ['2026-11-20 15:05', '2026-11-21 14:05', '2026-11-21 15:05']) {
      expect(await claim(when)).toEqual([]);
    }
  });

  it('o Cron repetido não duplica o aviso; só a reserva vencida volta', async () => {
    await task({ due: '2026-11-21 15:00', offsets: [60] });
    const [first] = await claim('2026-11-21 14:00');
    expect(first).toMatchObject({ type: 'before', offset_minutes: 60, attempt: 1 });
    expect(await claim('2026-11-21 14:01')).toEqual([]);
    const count = await pg.query<{ n: number }>(
      'select count(*)::int as n from reminder_deliveries',
    );
    expect(count.rows[0]?.n).toBe(1);
  });

  it('vale para tarefa coletiva (todas as pessoas) e para quem tem o aviso do prazo desligado', async () => {
    await task({ due: '2026-11-21 15:00', offsets: [60], assignee: null });
    await pg.query('update household_members set remind_due = false where id = $1', [f.ownerId]);
    const jobs = await claim('2026-11-21 14:00');
    expect(jobs.map((j) => j.chat_id).sort()).toEqual([101, 202]);
  });

  it('item pessoal avisa só o dono', async () => {
    await task({
      due: '2026-11-21 15:00',
      offsets: [60],
      assignee: null,
      module: 'personal',
      owner: f.memberId,
    });
    const jobs = await claim('2026-11-21 14:00');
    expect(jobs.map((j) => j.chat_id)).toEqual([202]);
  });

  it('tarefa criada depois do horário do aviso não recebe esse aviso', async () => {
    await task({ due: '2026-11-21 15:00', offsets: [60], created: '2026-11-21 14:30' });
    expect(await claim('2026-11-21 14:30')).toEqual([]);
  });

  it('respeita o silêncio: aviso no silêncio vai para o fim dele, ainda antes do prazo', async () => {
    await task({ due: '2026-11-21 10:00', offsets: [120] });
    expect(await claim('2026-11-21 08:00')).toEqual([]);
    const [job] = await claim('2026-11-21 09:00');
    expect(job).toMatchObject({ type: 'before', offset_minutes: 120 });
    expect(new Date(must(job).scheduled_for)).toEqual(at('2026-11-21 09:00'));
  });

  it('nunca sai depois do prazo nem junto do lembrete do prazo', async () => {
    // Prazo 08:00 (silêncio): o lembrete do prazo é antecipado para as 9h da véspera.
    await task({ due: '2026-11-21 08:00', offsets: [60] });
    expect(summary(await sendAll('2026-11-20 09:00'))).toEqual([['due', null]]);
    expect(await claim('2026-11-21 09:00')).toEqual([]);
  });

  it('usa o fuso da casa', async () => {
    const lisbon = await createFixture(pg, 'Europe/Lisbon');
    await link(lisbon.ownerId, 303);
    await pg.query(
      `insert into tasks (household_id, title, due_at, assigned_to_member_id, created_at,
         remind_before_minutes)
       values ($1, 'Voo', '2026-11-21T15:00:00Z', $2, '2026-11-01T08:00:00Z', '{60}')`,
      [lisbon.householdId, lisbon.ownerId],
    );
    expect(await reminders.claim({ now: new Date('2026-11-21T13:59:00Z') })).toEqual([]);
    const jobs = await reminders.claim({ now: new Date('2026-11-21T14:00:00Z') });
    expect(summary(jobs)).toEqual([['before', 60]]);
  });
});

describe('recálculo e cancelamento', () => {
  it('mudar o prazo cancela o aviso pendente e gera outro para o novo prazo', async () => {
    const id = await task({ due: '2026-11-21 15:00', offsets: [60] });
    const [old] = await claim('2026-11-21 14:00');
    await reminders.finish(must(old).id, 'retry', 'telegram_500', at('2026-11-21 14:00'));
    await pg.query('update tasks set due_at = $2 where id = $1', [
      id,
      at('2026-11-21 16:00').toISOString(),
    ]);
    expect(await claim('2026-11-21 14:30')).toEqual([]);
    const status = await pg.query<{ status: string }>('select status from reminder_deliveries');
    expect(status.rows).toEqual([{ status: 'cancelled' }]);
    const [fresh] = await claim('2026-11-21 15:00');
    expect(must(fresh).key).not.toBe(must(old).key);
    expect(fresh).toMatchObject({ type: 'before', offset_minutes: 60 });
  });

  it('trocar as antecedências cancela as removidas e mantém as já enviadas', async () => {
    const id = await task({ due: '2026-11-22 15:00', offsets: [1440, 60] });
    await sendAll('2026-11-21 15:00');
    await pg.query('update tasks set remind_before_minutes = $2 where id = $1', [id, [30]]);
    expect(await claim('2026-11-22 14:00')).toEqual([]);
    expect(summary(await claim('2026-11-22 14:30'))).toEqual([['before', 30]]);
  });

  it('concluir ou cancelar a tarefa cancela o aviso pendente', async () => {
    const id = await task({ due: '2026-11-21 15:00', offsets: [60] });
    const [job] = await claim('2026-11-21 14:00');
    await reminders.finish(must(job).id, 'retry', 'x', at('2026-11-21 14:00'));
    await tasks.completeTask({ householdId: f.householdId, actorMemberId: f.ownerId, taskId: id });
    expect(await claim('2026-11-21 14:10')).toEqual([]);
    const status = await pg.query<{ status: string }>('select status from reminder_deliveries');
    expect(status.rows).toEqual([{ status: 'cancelled' }]);
  });
});

describe('avisos escolhidos no item (modo custom)', () => {
  it('só saem as antecedências escolhidas: sem 24 h antes, sem aviso no prazo e sem atraso', async () => {
    await pg.query('update household_members set remind_before_24h = true');
    await task({ due: '2026-11-21 15:00', offsets: [60], mode: 'custom', atDue: false });

    expect(await claim('2026-11-20 15:00')).toEqual([]);
    expect(summary(await sendAll('2026-11-21 14:00'))).toEqual([['before', 60]]);
    expect(await claim('2026-11-21 15:00')).toEqual([]);
    expect(await claim('2026-11-22 12:00')).toEqual([]);
    expect(await claim('2026-11-23 12:00')).toEqual([]);
  });

  it('o aviso na hora do prazo é uma escolha do item, mesmo com "No prazo" desligado na pessoa', async () => {
    await pg.query('update household_members set remind_due = false where id = $1', [f.ownerId]);
    await task({ due: '2026-11-21 15:00', offsets: [60], mode: 'custom', atDue: true });

    expect(summary(await sendAll('2026-11-21 14:00'))).toEqual([['before', 60]]);
    expect(summary(await sendAll('2026-11-21 15:00'))).toEqual([['due', null]]);
  });

  it('sem antecedências e sem aviso na hora, o item fica em silêncio', async () => {
    await task({ due: '2026-11-21 15:00', offsets: [], mode: 'custom', atDue: false });
    for (const when of [
      '2026-11-20 15:00',
      '2026-11-21 14:00',
      '2026-11-21 15:00',
      '2026-11-22 12:00',
    ]) {
      expect(await claim(when)).toEqual([]);
    }
  });

  it('voltar ao padrão traz de volta os avisos das Preferências', async () => {
    await pg.query('update household_members set remind_before_24h = true');
    const id = await task({ due: '2026-11-21 15:00', offsets: [], mode: 'custom', atDue: false });
    expect(await claim('2026-11-20 15:00')).toEqual([]);
    await pg.query(`update tasks set reminder_mode = 'default' where id = $1`, [id]);
    expect(summary(await claim('2026-11-20 15:00'))).toEqual([['before_24h', null]]);
  });

  it('o padrão não muda: 24 h antes, prazo e atraso continuam saindo', async () => {
    await pg.query('update household_members set remind_before_24h = true');
    await task({ due: '2026-11-21 15:00', offsets: [] });
    expect(summary(await sendAll('2026-11-20 15:00'))).toEqual([['before_24h', null]]);
    expect(summary(await sendAll('2026-11-21 15:00'))).toEqual([['due', null]]);
    expect(summary(await claim('2026-11-22 12:00'))).toEqual([['overdue', null]]);
  });

  it('"dia todo" (prazo 23:59) avisa às 8h, 12h e 16h e mais nada', async () => {
    await pg.query(`update households set quiet_end = '08:00' where id = $1`, [f.householdId]);
    await pg.query('update household_members set remind_before_24h = true');
    await task({
      due: '2026-11-21 23:59',
      offsets: [479, 719, 959],
      mode: 'custom',
      atDue: false,
      module: 'personal',
      assignee: null,
      owner: f.ownerId,
    });

    expect(await claim('2026-11-21 07:55')).toEqual([]);
    expect(summary(await sendAll('2026-11-21 08:00'))).toEqual([['before', 959]]);
    expect(await claim('2026-11-21 11:55')).toEqual([]);
    expect(summary(await sendAll('2026-11-21 12:00'))).toEqual([['before', 719]]);
    expect(summary(await sendAll('2026-11-21 16:00'))).toEqual([['before', 479]]);
    expect(await claim('2026-11-21 20:55')).toEqual([]);
    expect(await claim('2026-11-22 09:00')).toEqual([]);
  });

  it('"dia todo" com o silêncio padrão (até 9h): o aviso das 8h sai às 9h', async () => {
    await task({
      due: '2026-11-21 23:59',
      offsets: [479, 719, 959],
      mode: 'custom',
      atDue: false,
    });
    expect(await claim('2026-11-21 08:00')).toEqual([]);
    expect(summary(await sendAll('2026-11-21 09:00'))).toEqual([['before', 959]]);
  });
});

describe('configuração pelo serviço', () => {
  const scope = () => ({ householdId: f.householdId, actorMemberId: f.ownerId });

  it('guarda, edita e desfaz o modo dos avisos, e a série herda a escolha', async () => {
    const created = await tasks.createTask({
      ...scope(),
      title: 'Remédio',
      recurrence: { frequency: 'daily', localTime: '08:00' },
      reminderMode: 'custom',
      remindAtDue: false,
    });
    const taskId = must(created.ok ? created.task.id : undefined);
    expect(created.ok && created.task).toMatchObject({
      reminder_mode: 'custom',
      remind_at_due: false,
    });

    const done = await tasks.completeTask({ ...scope(), taskId });
    expect(done.ok && done.next_task).toMatchObject({
      reminder_mode: 'custom',
      remind_at_due: false,
    });

    const edit = await tasks.updateTask({
      ...scope(),
      taskId: must(done.ok ? done.next_task?.id : undefined),
      changes: { reminderMode: 'default', remindAtDue: true },
    });
    expect(edit.ok && edit.task).toMatchObject({ reminder_mode: 'default', remind_at_due: true });
    const undone = await tasks.undoLastAction(scope());
    expect(undone.ok && undone.task).toMatchObject({
      reminder_mode: 'custom',
      remind_at_due: false,
    });
  });

  it('recusa modo desconhecido', async () => {
    const invalid = (e: unknown) => e instanceof DomainError && e.code === 'invalid_input';
    await expect(
      db.call('create_task', {
        p_household_id: f.householdId,
        p_actor_member_id: f.ownerId,
        p_title: 'x',
        p_reminder_mode: 'nunca',
      }),
    ).rejects.toSatisfy(invalid);
    await expect(
      db.call('update_task', {
        p_household_id: f.householdId,
        p_actor_member_id: f.ownerId,
        p_task_id: crypto.randomUUID(),
        p_changes: { reminder_mode: 'nunca' },
      }),
    ).rejects.toSatisfy(invalid);
  });
});

describe('configuração pelo serviço (antecedências)', () => {
  const scope = () => ({ householdId: f.householdId, actorMemberId: f.ownerId });

  it('cria com antecedências ordenadas, edita, limpa e desfaz a edição', async () => {
    const created = await tasks.createTask({
      ...scope(),
      title: 'Dentista',
      dueAt: '2026-12-01T18:00:00Z',
      remindBeforeMinutes: [1440, 60],
    });
    const task = created.ok ? created.task : undefined;
    expect(task?.remind_before_minutes).toEqual([60, 1440]);

    const taskId = must(task).id;
    const edit = await tasks.updateTask({
      ...scope(),
      taskId,
      changes: { remindBeforeMinutes: [30] },
    });
    expect(edit.ok && edit.task.remind_before_minutes).toEqual([30]);

    const same = await tasks.updateTask({
      ...scope(),
      taskId,
      changes: { remindBeforeMinutes: [30] },
    });
    expect(same).toMatchObject({ ok: true, event: 'task_unchanged' });

    const undone = await tasks.undoLastAction(scope());
    expect(undone.ok && undone.task.remind_before_minutes).toEqual([60, 1440]);

    await tasks.updateTask({ ...scope(), taskId, changes: { remindBeforeMinutes: [] } });
    const details = await tasks.getTask({ householdId: f.householdId, taskId });
    expect(details.task?.remind_before_minutes).toEqual([]);
  });

  it('a próxima ocorrência da série mantém as antecedências', async () => {
    const created = await tasks.createTask({
      ...scope(),
      title: 'Remédio',
      recurrence: { frequency: 'daily', localTime: '08:00' },
      remindBeforeMinutes: [15],
    });
    const taskId = must(created.ok ? created.task.id : undefined);
    const done = await tasks.completeTask({ ...scope(), taskId });
    expect(done.ok && done.next_task?.remind_before_minutes).toEqual([15]);
  });

  it('recusa antecedência fora da faixa, repetida, em excesso ou que não é inteira', async () => {
    const create = (value: unknown) =>
      db.call('create_task', {
        p_household_id: f.householdId,
        p_actor_member_id: f.ownerId,
        p_title: 'x',
        p_remind_before_minutes: value,
      });
    const invalid = (e: unknown) => e instanceof DomainError && e.code === 'invalid_input';
    for (const value of [[4], [10081], [60, 60], [5, 10, 15, 20], [15.5], ['60'], { a: 1 }]) {
      await expect(create(value)).rejects.toSatisfy(invalid);
    }
    await expect(
      tasks.createTask({ ...scope(), title: 'x', remindBeforeMinutes: [4] }),
    ).rejects.toSatisfy(invalid);
    await expect(
      tasks.updateTask({
        ...scope(),
        taskId: crypto.randomUUID(),
        changes: { remindBeforeMinutes: [1, 2, 3, 4] as number[] },
      }),
    ).rejects.toSatisfy(invalid);
    const rows = await pg.query('select 1 from tasks');
    expect(rows.rows).toHaveLength(0);
  });
});

describe('sem horário de silêncio (início igual ao fim)', () => {
  beforeEach(async () => {
    await pg.query(
      `update households set quiet_start = '00:00', quiet_end = '00:00' where id = $1`,
      [f.householdId],
    );
  });

  it('os lembretes saem a qualquer hora, inclusive de madrugada', async () => {
    await task({ due: '2026-11-21 03:00', offsets: [60] });
    expect(summary(await sendAll('2026-11-21 02:00'))).toEqual([['before', 60]]);
    expect(summary(await sendAll('2026-11-21 03:00'))).toEqual([['due', null]]);
  });

  it('tarefa só com data (23:59) continua avisando no prazo às 9h, e não à meia-noite', async () => {
    await task({ due: '2026-11-21 23:59', offsets: [] });
    expect(await claim('2026-11-21 08:55')).toEqual([]);
    expect(summary(await sendAll('2026-11-21 09:00'))).toEqual([['due', null]]);
    expect(await claim('2026-11-21 23:59')).toEqual([]);
  });
});
