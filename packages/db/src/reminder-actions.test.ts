import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createReminderService, type ReminderService } from './reminders.ts';
import { createTaskService, type TaskService } from './tasks.ts';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from './testing.ts';

let pg: PGlite;
let reminders: ReminderService;
let tasks: TaskService;
let f: Fixture;
let taskId: string;
let deliveryId: string;

const OWNER_TG = 101;

beforeAll(async () => {
  pg = await createTestDb();
  const db = new PgliteDbClient(pg);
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
  await pg.query(
    'update household_members set telegram_user_id = $2, telegram_chat_id = $2 where id = $1',
    [f.ownerId, OWNER_TG],
  );
  const res = await pg.query<{ id: string }>(
    `insert into tasks (household_id, title, due_at, assigned_to_member_id, created_at)
     values ($1, 'Levar o lixo', $2, $3, $4) returning id`,
    [f.householdId, at('2026-11-20 15:00').toISOString(), f.ownerId, at('2026-11-01 08:00')],
  );
  taskId = must(res.rows[0]).id;
  // O aviso "no prazo" que o botão acompanha.
  const [job] = await sendAll('2026-11-20 15:00');
  deliveryId = must(job).id;
});

/** Horário local de São Paulo (UTC-3). Silêncio padrão: 21:00–09:00; lembrete de atraso: 09:00. */
const at = (local: string) => new Date(`${local.replace(' ', 'T')}:00-03:00`);

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('valor esperado ausente');
  return value;
}

async function sendAll(local: string) {
  const jobs = await reminders.claim({ now: at(local) });
  for (const j of jobs) await reminders.finish(j.id, 'sent', undefined, at(local));
  return jobs;
}

const act = (
  action: 'complete' | 'snooze_1h' | 'snooze_tomorrow',
  local: string,
  user = OWNER_TG,
) => reminders.act({ deliveryId, telegramUserId: user, action, now: at(local) });

async function snoozed() {
  const res = await pg.query<{ status: string; scheduled_for: Date }>(
    `select status, scheduled_for from reminder_deliveries
     where reminder_type = 'snoozed' order by created_at, scheduled_for`,
  );
  return res.rows;
}

describe('concluir pelo lembrete', () => {
  it('conclui a tarefa; o segundo toque só informa que já foi concluída', async () => {
    expect(await act('complete', '2026-11-20 15:01')).toMatchObject({
      ok: true,
      result: 'completed',
      task: { id: taskId, status: 'completed', completed_by_member_id: f.ownerId },
    });
    expect(await act('complete', '2026-11-20 15:02')).toMatchObject({
      ok: true,
      result: 'stale',
      reason: 'completed',
    });
    const events = await pg.query(
      `select 1 from task_events where task_id = $1 and event_type = 'completed'`,
      [taskId],
    );
    expect(events.rows).toHaveLength(1);
  });

  it('tarefa recorrente: o toque repetido não gera outra ocorrência', async () => {
    const rule = await tasks.createTask({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
      title: 'Regar',
      assignedToMemberId: f.ownerId,
      recurrence: { frequency: 'daily', localTime: '15:00', startsOn: '2026-11-21' },
    });
    expect(rule.ok).toBe(true);
    await act('complete', '2026-11-20 15:01');
    await act('complete', '2026-11-20 15:02');
    const open = await pg.query(`select 1 from tasks where title = 'Levar o lixo'`);
    expect(open.rows).toHaveLength(1);
  });
});

const untilOf = (r: Awaited<ReturnType<typeof act>>) =>
  r.ok && r.result === 'snoozed' ? Date.parse(r.until) : null;

describe('adiar o aviso', () => {
  it('1 h: reenvia depois, sem mexer no prazo; o toque repetido não duplica', async () => {
    const first = await act('snooze_1h', '2026-11-20 15:10');
    expect(first).toMatchObject({ ok: true, result: 'snoozed' });
    expect(untilOf(first)).toBe(at('2026-11-20 16:10').getTime());
    const again = await act('snooze_1h', '2026-11-20 15:20');
    expect(again).toMatchObject({ result: 'snoozed', replayed: true });
    expect(untilOf(again)).toBe(at('2026-11-20 16:10').getTime());
    expect(await snoozed()).toHaveLength(1);

    expect(await reminders.claim({ now: at('2026-11-20 15:30') })).toEqual([]);
    const [job] = await reminders.claim({ now: at('2026-11-20 16:10') });
    expect(job).toMatchObject({ type: 'overdue', task: { id: taskId }, chat_id: OWNER_TG });
    const due = await pg.query<{ due_at: Date }>('select due_at from tasks where id = $1', [
      taskId,
    ]);
    expect(must(due.rows[0]).due_at).toEqual(at('2026-11-20 15:00'));
  });

  it('amanhã: sai às 09:00 do dia seguinte no lugar do lembrete de atraso, e depois ele volta', async () => {
    const tomorrow = await act('snooze_tomorrow', '2026-11-20 15:10');
    expect(tomorrow).toMatchObject({ result: 'snoozed' });
    expect(untilOf(tomorrow)).toBe(at('2026-11-21 09:00').getTime());
    expect(await reminders.claim({ now: at('2026-11-20 18:00') })).toEqual([]);

    const jobs = await sendAll('2026-11-21 09:00');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.key).toMatch(/^snooze:/);
    expect(await reminders.claim({ now: at('2026-11-21 09:05') })).toEqual([]);

    const next = await sendAll('2026-11-22 09:00');
    expect(next.map((j) => j.type)).toEqual(['overdue']);
    expect(next[0]?.key).toMatch(/^overdue:/);
  });

  it('respeita o silêncio: o aviso adiado para a noite sai de manhã, sozinho', async () => {
    await act('snooze_1h', '2026-11-20 20:30');
    expect(await reminders.claim({ now: at('2026-11-20 21:30') })).toEqual([]);
    const jobs = await sendAll('2026-11-21 09:00');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.key).toMatch(/^snooze:/);
  });

  it('um novo adiamento substitui o anterior', async () => {
    await act('snooze_1h', '2026-11-20 15:10');
    await act('snooze_tomorrow', '2026-11-20 15:11');
    expect((await snoozed()).map((s) => s.status)).toEqual(['cancelled', 'pending']);
    const jobs = await sendAll('2026-11-20 16:15');
    expect(jobs).toEqual([]);
  });

  it('não envia o aviso adiado se a tarefa foi concluída nesse meio tempo', async () => {
    await act('snooze_tomorrow', '2026-11-20 15:10');
    await tasks.completeTask({
      householdId: f.householdId,
      actorMemberId: f.memberId,
      taskId,
    });
    expect(await reminders.claim({ now: at('2026-11-21 09:00') })).toEqual([]);
    expect((await snoozed()).map((s) => s.status)).toEqual(['cancelled']);
  });
});

describe('lembrete que não vale mais', () => {
  it('prazo alterado: informa que a tarefa mudou e não agenda nada', async () => {
    await pg.query(`update tasks set due_at = $2 where id = $1`, [
      taskId,
      at('2026-11-22 10:00').toISOString(),
    ]);
    for (const action of ['complete', 'snooze_1h'] as const) {
      expect(await act(action, '2026-11-20 15:10')).toMatchObject({
        result: 'stale',
        reason: 'changed',
      });
    }
    expect(await snoozed()).toEqual([]);
    const row = await pg.query<{ status: string }>('select status from tasks where id = $1', [
      taskId,
    ]);
    expect(row.rows[0]?.status).toBe('pending');
  });

  it('tarefa passada para outra pessoa ou cancelada', async () => {
    await pg.query('update tasks set assigned_to_member_id = $2 where id = $1', [
      taskId,
      f.memberId,
    ]);
    expect(await act('complete', '2026-11-20 15:10')).toMatchObject({ reason: 'changed' });
    await pg.query(`update tasks set status = 'cancelled' where id = $1`, [taskId]);
    expect(await act('complete', '2026-11-20 15:11')).toMatchObject({ reason: 'cancelled' });
  });

  it('só a pessoa que recebeu o aviso pode agir', async () => {
    await pg.query('update household_members set telegram_user_id = 202 where id = $1', [
      f.memberId,
    ]);
    expect(await act('complete', '2026-11-20 15:10', 202)).toEqual({
      ok: false,
      error: 'reminder_not_found',
    });
    expect(await act('complete', '2026-11-20 15:10', 999)).toEqual({
      ok: false,
      error: 'reminder_not_found',
    });
    const row = await pg.query<{ status: string }>('select status from tasks where id = $1', [
      taskId,
    ]);
    expect(row.rows[0]?.status).toBe('pending');
  });
});
