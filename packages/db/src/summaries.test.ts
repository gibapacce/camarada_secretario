import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemberService } from './members.ts';
import { createReminderService } from './reminders.ts';
import { createTaskService } from './tasks.ts';
import { createFixture, createTestDb, PgliteDbClient, type Fixture } from './testing.ts';

const ANA_AUTH = '00000000-0000-4000-8000-000000000101';
const PEDRO_AUTH = '00000000-0000-4000-8000-000000000102';

let pg: PGlite;
let db: PgliteDbClient;
let fx: Fixture;

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('valor esperado ausente');
  return value;
}

beforeAll(async () => {
  pg = await createTestDb();
  db = new PgliteDbClient(pg);
  fx = await createFixture(pg);
  await pg.query('update household_members set auth_user_id = $1 where id = $2', [
    ANA_AUTH,
    fx.ownerId,
  ]);
  await pg.query('update household_members set auth_user_id = $1 where id = $2', [
    PEDRO_AUTH,
    fx.memberId,
  ]);
});

afterAll(async () => {
  await pg.close();
});

async function linkTelegram(memberId: string, tgUserId: number, chatId: number) {
  await pg.query(
    'update household_members set telegram_user_id = $1, telegram_chat_id = $2 where id = $3',
    [tgUserId, chatId, memberId],
  );
}

describe('resumos automáticos (diário e semanal)', () => {
  it('salva preferências individuais de resumo e devolve no contexto do membro', async () => {
    const members = createMemberService(db);
    const scope = { householdId: fx.householdId, actorMemberId: fx.ownerId };

    await members.updatePreferences(scope, {
      summaries: {
        dailyEnabled: true,
        dailyTime: '08:30',
        weeklyEnabled: true,
        weeklyDay: 5,
        weeklyTime: '18:00',
      },
    });

    const ctx = await members.getContext(ANA_AUTH);
    expect(ctx?.member.summaries).toEqual({
      daily_enabled: true,
      daily_time: '08:30',
      weekly_enabled: true,
      weekly_day: 5,
      weekly_time: '18:00',
    });

    // Outro membro continua com o padrão (desligado).
    const pedroCtx = await members.getContext(PEDRO_AUTH);
    expect(pedroCtx?.member.summaries).toEqual({
      daily_enabled: false,
      daily_time: '08:00',
      weekly_enabled: false,
      weekly_day: 0,
      weekly_time: '19:00',
    });
  });

  it('gera resumo diário no horário local, ignora Agenda pessoal e deduplica no mesmo dia', async () => {
    await linkTelegram(fx.ownerId, 9001, 9001);
    const members = createMemberService(db);
    const tasks = createTaskService(db);
    const reminders = createReminderService(db);
    const scope = { householdId: fx.householdId, actorMemberId: fx.ownerId };

    // Casa sem silêncio; resumo diário às 08:00 (America/Sao_Paulo = UTC-3 → 11:00Z).
    await members.updateHouseholdSettings(scope, { quietStart: '00:00', quietEnd: '00:00' });
    await members.updatePreferences(scope, {
      summaries: { dailyEnabled: true, dailyTime: '08:00', weeklyEnabled: false },
    });

    // Tarefa da casa hoje às 14:00 local (17:00Z).
    await tasks.createTask({
      ...scope,
      title: 'Passar pano na sala',
      dueAt: '2026-12-10T17:00:00Z',
      idempotencyKey: 'web:sum-home-1',
    });
    // Compromisso pessoal hoje às 15:00 local — NÃO pode entrar no resumo da casa.
    await tasks.createTask({
      ...scope,
      module: 'personal',
      title: 'Consulta médica privada',
      dueAt: '2026-12-10T18:00:00Z',
      idempotencyKey: 'web:sum-personal-1',
    });

    // 07:55 local (10:55Z): antes do horário → nada.
    expect(await reminders.claimSummaries({ now: new Date('2026-12-10T10:55:00Z') })).toEqual([]);

    // 08:05 local (11:05Z): dispara o resumo diário da Ana.
    const now = new Date('2026-12-10T11:05:00Z');
    const jobs = await reminders.claimSummaries({ now });
    expect(jobs).toHaveLength(1);
    const job = must(jobs[0]);
    expect(job.type).toBe('daily');
    expect(job.chat_id).toBe(9001);
    expect(job.local_day).toBe('2026-12-10');
    expect(job.stats.due_today).toBeGreaterThanOrEqual(1);
    expect(job.stats.today_items.map((i) => i.title)).toContain('Passar pano na sala');
    expect(job.stats.today_items.map((i) => i.title)).not.toContain('Consulta médica privada');

    // Finaliza como enviado; nova chamada no mesmo dia não duplica.
    const done = await reminders.finishSummary(job.id, 'sent', undefined, now, {
      attempt: job.attempt,
    });
    expect(done.ok).toBe(true);
    expect(done.status).toBe('sent');
    expect(await reminders.claimSummaries({ now: new Date('2026-12-10T11:15:00Z') })).toEqual([]);
  });

  it('respeita horário de silêncio: resumo configurado às 08:00 com silêncio até 09:00 só sai às 09:00', async () => {
    const members = createMemberService(db);
    const reminders = createReminderService(db);
    const scope = { householdId: fx.householdId, actorMemberId: fx.ownerId };

    await members.updateHouseholdSettings(scope, { quietStart: '21:00', quietEnd: '09:00' });
    await members.updatePreferences(scope, {
      summaries: { dailyEnabled: true, dailyTime: '08:00', weeklyEnabled: false },
    });

    // Dia seguinte, 08:05 local (11:05Z) → dentro do silêncio, nada sai.
    expect(await reminders.claimSummaries({ now: new Date('2026-12-11T11:05:00Z') })).toEqual([]);

    // 09:05 local (12:05Z) → fim do silêncio, o resumo sai.
    const now = new Date('2026-12-11T12:05:00Z');
    const jobs = await reminders.claimSummaries({ now });
    expect(jobs).toHaveLength(1);
    const job = must(jobs[0]);
    expect(job.type).toBe('daily');
    await reminders.finishSummary(job.id, 'sent', undefined, now, {
      attempt: job.attempt,
    });
  });

  it('gera resumo semanal apenas no dia da semana configurado com balanço por pessoa', async () => {
    const members = createMemberService(db);
    const reminders = createReminderService(db);
    const scope = { householdId: fx.householdId, actorMemberId: fx.ownerId };

    await members.updateHouseholdSettings(scope, { quietStart: '00:00', quietEnd: '00:00' });
    // Domingo (0) às 19:00 local (22:00Z). 2026-12-13 é domingo.
    await members.updatePreferences(scope, {
      summaries: {
        dailyEnabled: false,
        weeklyEnabled: true,
        weeklyDay: 0,
        weeklyTime: '19:00',
      },
    });

    // Sábado 2026-12-12 às 19:05 local → nada.
    expect(await reminders.claimSummaries({ now: new Date('2026-12-12T22:05:00Z') })).toEqual([]);

    // Domingo 2026-12-13 às 19:05 local (22:05Z) → dispara semanal.
    const now = new Date('2026-12-13T22:05:00Z');
    const jobs = await reminders.claimSummaries({ now });
    expect(jobs).toHaveLength(1);
    const job = must(jobs[0]);
    expect(job.type).toBe('weekly');
    expect(job.stats.completed_by.map((m) => m.name)).toEqual(['Ana', 'Pedro']);

    // Retry com retry_after e proteção de attempt expirado.
    const retry = await reminders.finishSummary(job.id, 'retry', 'telegram_429', now, {
      attempt: job.attempt,
      retryAfterSeconds: 600,
    });
    expect(retry.ok).toBe(true);
    expect(retry.status).toBe('pending');
    expect(retry.next_attempt_at).toBe('2026-12-13T22:15:00+00:00');

    // Limpeza remove registros antigos (> 30 dias).
    const cleaned = await reminders.cleanup(new Date('2027-02-01T06:00:00Z'));
    expect(cleaned.summaries).toBeGreaterThanOrEqual(1);
  });
});
