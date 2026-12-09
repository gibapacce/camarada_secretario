import type { PGlite } from '@electric-sql/pglite';
import { createReminderService, type ReminderService } from '@camarada/db';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from '@camarada/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDailyCleanup, runHealthAlerts, runReminders, runSummaries } from './reminders.ts';
import type { PhotoStorage } from './storage.ts';
import { TelegramSendError, type InlineKeyboard, type TelegramPort } from './telegram.ts';

const PANEL = 'https://camarada.example.dev';
const at = (local: string) => new Date(`${local.replace(' ', 'T')}:00-03:00`);

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('valor esperado ausente');
  return value;
}

let pg: PGlite;
let reminders: ReminderService;
let f: Fixture;
let taskId: string;
let sent: { chatId: number; text: string; keyboard?: InlineKeyboard; parseMode?: 'HTML' }[];
let failWith: number | null;
let failRetryAfter: number | undefined;

const telegram: TelegramPort = {
  async sendMessage(chatId, text, keyboard, options) {
    if (failWith !== null) throw new TelegramSendError(failWith, failRetryAfter);
    sent.push({
      chatId,
      text,
      ...(keyboard && { keyboard }),
      ...(options?.parseMode && { parseMode: options.parseMode }),
    });
  },
  async answerCallbackQuery() {},
  async setKeyboard() {},
};

beforeAll(async () => {
  pg = await createTestDb();
  reminders = createReminderService(new PgliteDbClient(pg));
});
afterAll(async () => {
  await pg.close();
});
beforeEach(async () => {
  await pg.query('delete from tasks');
  await pg.query('update household_members set telegram_user_id = null, telegram_chat_id = null');
  f = await createFixture(pg);
  sent = [];
  failWith = null;
  failRetryAfter = undefined;
  await pg.query(
    `update household_members set telegram_user_id = 55, telegram_chat_id = 55,
       persona_intensity = 'off' where id = $1`,
    [f.ownerId],
  );
  const res = await pg.query<{ id: string }>(
    `insert into tasks (household_id, title, due_at, assigned_to_member_id, created_at)
     values ($1, 'Levar o lixo', $2, $3, $4) returning id`,
    [f.householdId, at('2026-11-20 15:00').toISOString(), f.ownerId, at('2026-11-01 08:00')],
  );
  taskId = must(res.rows[0]).id;
});

const run = (local: string) => runReminders({ reminders, telegram, panelUrl: PANEL }, at(local));

const CARD_TEXT = 'Olá! Lembre que:\n20/11 | 15h00 | 📌 Levar o lixo';

describe('runReminders', () => {
  it('envia o lembrete em uma linha com os botões de ação e o da tarefa, uma única vez', async () => {
    expect(await run('2026-11-20 15:00')).toEqual({ sent: 1, retry: 0, failed: 0 });
    const delivery = await pg.query<{ id: string }>('select id from reminder_deliveries');
    const id = must(delivery.rows[0]).id;
    expect(sent).toEqual([
      {
        chatId: 55,
        text: CARD_TEXT,
        keyboard: [
          [
            { text: '✅ Concluir', callback_data: `r:c:${id}` },
            { text: '⏰ Adiar 1 h', callback_data: `r:h:${id}` },
            { text: '📅 Amanhã', callback_data: `r:t:${id}` },
          ],
          [{ text: 'Abrir tarefa', url: `${PANEL}/tarefas/${taskId}` }],
        ],
      },
    ]);
    expect(await run('2026-11-20 15:05')).toEqual({ sent: 0, retry: 0, failed: 0 });
  });

  it('sem painel publicado, o lembrete leva só os botões de ação', async () => {
    await runReminders({ reminders, telegram }, at('2026-11-20 15:00'));
    expect(sent[0]?.keyboard).toHaveLength(1);
    expect(sent[0]?.keyboard?.[0]).toHaveLength(3);
  });

  it('compromisso da Agenda: mesma linha, sem local nem levar/preparar, e botão para /agenda', async () => {
    await pg.query(
      `insert into tasks (household_id, title, due_at, created_at, module, owner_member_id,
         location, preparation)
       values ($1, 'Dentista', $2, $3, 'personal', $4, 'Clínica Sorriso', 'Carteirinha')`,
      [f.householdId, at('2026-11-20 16:00').toISOString(), at('2026-11-01 08:00'), f.ownerId],
    );
    // O lembrete do lixo (15:00) ainda está na janela de 2 h e sai junto.
    expect(await run('2026-11-20 16:00')).toEqual({ sent: 2, retry: 0, failed: 0 });
    const message = must(sent.find((s) => s.text.includes('Dentista')));
    expect(message.text).toBe('Olá! Lembre que:\n20/11 | 16h00 | 📌 Dentista');
    const link = message.keyboard?.[1]?.[0];
    expect(link).toMatchObject({ text: 'Abrir compromisso' });
    expect((link as { url: string }).url).toMatch(new RegExp(`^${PANEL}/agenda/[0-9a-f-]{36}$`));
  });

  it('falha temporária tenta de novo depois, com o mesmo texto', async () => {
    failWith = 429;
    expect(await run('2026-11-20 15:00')).toEqual({ sent: 0, retry: 1, failed: 0 });
    failWith = null;
    expect((await run('2026-11-20 15:01')).sent).toBe(0);
    expect(await run('2026-11-20 15:02')).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(sent[0]?.text).toBe(CARD_TEXT);
  });

  it('429 com retry_after respeita o tempo pedido pelo Telegram', async () => {
    failWith = 429;
    failRetryAfter = 600; // 10 min (> backoff padrão de 2 min)
    expect(await run('2026-11-20 15:00')).toEqual({ sent: 0, retry: 1, failed: 0 });
    failWith = null;
    failRetryAfter = undefined;
    expect((await run('2026-11-20 15:05')).sent).toBe(0);
    expect((await run('2026-11-20 15:09')).sent).toBe(0);
    expect(await run('2026-11-20 15:10')).toEqual({ sent: 1, retry: 0, failed: 0 });
  });

  it('bot bloqueado (403) é falha definitiva', async () => {
    failWith = 403;
    expect(await run('2026-11-20 15:00')).toEqual({ sent: 0, retry: 0, failed: 1 });
    failWith = null;
    expect(await run('2026-11-20 15:30')).toEqual({ sent: 0, retry: 0, failed: 0 });
  });
});

describe('runHealthAlerts', () => {
  it('envia alerta de inatividade ao dono e não repete no mesmo dia', async () => {
    await pg.query('delete from system_alerts');
    await pg.query('delete from tasks');
    await pg.query('delete from task_events');
    await pg.query('delete from reminder_deliveries');
    await pg.query('delete from assistant_state');
    await pg.query(`update households set created_at = $1 where id = $2`, [
      at('2026-11-18 10:00').toISOString(),
      f.householdId,
    ]);

    const res = await runHealthAlerts({ reminders, telegram }, at('2026-11-20 10:00'));
    expect(res).toEqual({ sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chatId).toBe(55);
    expect(sent[0]?.text).toContain('sem atividade registrada há mais de 24 h');

    // Segunda execução no mesmo dia não reenvia
    expect(await runHealthAlerts({ reminders, telegram }, at('2026-11-20 12:00'))).toEqual({
      sent: 0,
      failed: 0,
    });
  });

  it('contabiliza falha de envio sem derrubar a execução do Cron', async () => {
    await pg.query('delete from system_alerts');
    await pg.query('delete from tasks');
    await pg.query('delete from task_events');
    await pg.query('delete from reminder_deliveries');
    await pg.query('delete from assistant_state');
    await pg.query(`update households set created_at = $1 where id = $2`, [
      at('2026-11-18 10:00').toISOString(),
      f.householdId,
    ]);
    failWith = 500;

    const res = await runHealthAlerts({ reminders, telegram }, at('2026-11-20 10:00'));
    expect(res).toEqual({ sent: 0, failed: 1 });
  });
});

describe('runSummaries', () => {
  it('envia resumo diário pelo Telegram com botão do painel e não repete no mesmo dia', async () => {
    await pg.query('delete from summary_deliveries');
    await pg.query(
      `update household_members
       set daily_summary_enabled = true, daily_summary_time = '09:00', weekly_summary_enabled = false
       where id = $1`,
      [f.ownerId],
    );

    const res = await runSummaries(
      { reminders, telegram, panelUrl: PANEL },
      at('2026-11-20 09:05'),
    );
    expect(res).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    const msg = must(sent[0]);
    expect(msg.chatId).toBe(55);
    expect(msg.text).toContain('Resumo do dia');
    expect(msg.keyboard).toEqual([[{ text: 'Abrir painel', url: PANEL }]]);

    expect(
      await runSummaries({ reminders, telegram, panelUrl: PANEL }, at('2026-11-20 09:20')),
    ).toEqual({ sent: 0, retry: 0, failed: 0 });
  });

  it('marca falha definitiva em 403 no envio do resumo', async () => {
    await pg.query('delete from summary_deliveries');
    await pg.query(
      `update household_members
       set daily_summary_enabled = true, daily_summary_time = '09:00', weekly_summary_enabled = false
       where id = $1`,
      [f.ownerId],
    );
    failWith = 403;

    const res = await runSummaries({ reminders, telegram }, at('2026-11-21 09:05'));
    expect(res).toEqual({ sent: 0, retry: 0, failed: 1 });
  });

  it('envia agenda pessoal do dia em HTML com botão Abrir agenda', async () => {
    await pg.query('delete from summary_deliveries');
    await pg.query(
      `update household_members
       set daily_summary_enabled = false, weekly_summary_enabled = false,
           daily_agenda_enabled = true, daily_agenda_time = '09:00'
       where id = $1`,
      [f.ownerId],
    );
    await pg.query(
      `insert into tasks (household_id, title, module, owner_member_id, created_by_member_id, due_at)
       values ($1, 'ir ao dentista', 'personal', $2, $2, $3)`,
      [f.householdId, f.ownerId, at('2026-11-22 14:00').toISOString()],
    );

    const res = await runSummaries(
      { reminders, telegram, panelUrl: PANEL },
      at('2026-11-22 09:05'),
    );
    expect(res).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    const msg = must(sent[0]);
    expect(msg.chatId).toBe(55);
    expect(msg.parseMode).toBe('HTML');
    expect(msg.text).toContain('<b>AGENDA</b>');
    expect(msg.text).toContain('Ir ao dentista');
    expect(msg.keyboard).toEqual([[{ text: 'Abrir agenda', url: `${PANEL}/agenda` }]]);
  });
});

describe('runDailyCleanup', () => {
  async function seedCleanupData(now: Date) {
    await pg.query('delete from assistant_state');
    await pg.query('delete from telegram_link_codes');
    await pg.query('delete from processed_messages');
    await pg.query('delete from task_photos');

    const old = new Date(now.getTime() - 40 * 86_400_000).toISOString();
    const recent = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    const expired = new Date(now.getTime() - 3600_000).toISOString();
    const valid = new Date(now.getTime() + 3600_000).toISOString();
    const deletedOld = new Date(now.getTime() - 10 * 86_400_000).toISOString();

    await pg.query(
      `insert into assistant_state (member_id, household_id, payload, expires_at)
       values ($1, $2, '{"x":1}'::jsonb, $3), ($4, $2, '{"x":2}'::jsonb, $5)`,
      [f.ownerId, f.householdId, expired, f.memberId, valid],
    );
    await pg.query(
      `insert into telegram_link_codes (code_hash, household_id, member_id, expires_at)
       values ('hash_expired', $1, $2, $3), ('hash_valid', $1, $2, $4)`,
      [f.householdId, f.ownerId, expired, valid],
    );
    await pg.query(
      `insert into processed_messages (provider, provider_message_id, household_id, received_at, processing_status)
       values ('web', 'old-1', $1, $2, 'done'), ('web', 'recent-1', $1, $3, 'done')`,
      [f.householdId, old, recent],
    );
    await pg.query(
      `insert into task_photos (
         household_id, task_id, storage_path, content_type, size_bytes,
         uploaded_by_member_id, deleted_at, deleted_by_member_id
       )
       values
         ($1, $2, 'h/t/old-deleted.jpg', 'image/jpeg', 100, $3, $4, $3),
         ($1, $2, 'h/t/recent-deleted.jpg', 'image/jpeg', 100, $3, $5, $3),
         ($1, $2, 'h/t/active.jpg', 'image/jpeg', 100, $3, null, null)`,
      [f.householdId, taskId, f.ownerId, deletedOld, recent],
    );
  }

  function makeStorage(shouldFail = false) {
    const removed: string[][] = [];
    const storage: PhotoStorage = {
      async upload() {},
      async remove(paths) {
        if (shouldFail) throw new Error('storage down');
        removed.push(paths);
      },
      async sign() {
        return new Map();
      },
    };
    return { storage, removed };
  }

  it('em modo simulação (padrão), apenas conta candidatos sem apagar dados nem fotos', async () => {
    const now = at('2026-12-09 03:00');
    await seedCleanupData(now);
    const { storage, removed } = makeStorage();

    const res = await runDailyCleanup({ reminders, storage }, now);
    expect(res.dryRun).toBe(true);
    expect(res.transient).toEqual({
      assistantState: 1,
      telegramLinkCodes: 1,
      processedMessages: 1,
    });
    expect(res.orphanPhotos).toEqual({ found: 1, removed: 0, marked: 0, failed: 0 });
    expect(removed).toEqual([]);

    const stateCount = await pg.query<{ n: string }>('select count(*) as n from assistant_state');
    const msgCount = await pg.query<{ n: string }>('select count(*) as n from processed_messages');
    expect(Number(stateCount.rows[0]?.n)).toBe(2);
    expect(Number(msgCount.rows[0]?.n)).toBe(2);
  });

  it('com dryRun=false, remove dados transitórios vencidos e fotos órfãs fora da retenção', async () => {
    const now = at('2026-12-09 03:00');
    await seedCleanupData(now);
    const { storage, removed } = makeStorage();

    const res = await runDailyCleanup({ reminders, storage, dryRun: false }, now);
    expect(res.dryRun).toBe(false);
    expect(res.transient).toEqual({
      assistantState: 1,
      telegramLinkCodes: 1,
      processedMessages: 1,
    });
    expect(res.orphanPhotos).toEqual({ found: 1, removed: 1, marked: 1, failed: 0 });
    expect(removed).toEqual([['h/t/old-deleted.jpg']]);

    // Execução seguinte não encontra nada pendente.
    const second = await runDailyCleanup({ reminders, storage, dryRun: false }, now);
    expect(second.transient).toEqual({
      assistantState: 0,
      telegramLinkCodes: 0,
      processedMessages: 0,
    });
    expect(second.orphanPhotos).toEqual({ found: 0, removed: 0, marked: 0, failed: 0 });
  });

  it('falha no Storage contabiliza failed e não marca a foto como limpa para tentar depois', async () => {
    const now = at('2026-12-09 03:00');
    await seedCleanupData(now);
    const { storage } = makeStorage(true);

    const res = await runDailyCleanup({ reminders, storage, dryRun: false }, now);
    expect(res.orphanPhotos).toEqual({ found: 1, removed: 0, marked: 0, failed: 1 });

    const remaining = await reminders.listOrphanPhotos({ now });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.storage_path).toBe('h/t/old-deleted.jpg');
  });
});
