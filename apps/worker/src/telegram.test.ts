import type { PGlite } from '@electric-sql/pglite';
import { createAssistant } from '@camarada/assistant';
import {
  createAssistantStateStore,
  createMemberService,
  createReminderService,
  createTaskService,
  type MemberService,
  type ReminderService,
  type TaskService,
} from '@camarada/db';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from '@camarada/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runReminders } from './reminders.ts';
import {
  createTelegramClient,
  handleTelegramWebhook,
  parseCallback,
  parseUpdate,
  withTyping,
  type InlineKeyboard,
  type TelegramDeps,
  type TelegramPort,
} from './telegram.ts';

const SECRET = 'segredo-do-webhook';
const ANA_TG = 7_000_000_001;
const PANEL = 'https://camarada.example.dev';

let pg: PGlite;
let members: MemberService;
let tasks: TaskService;
let reminders: ReminderService;
let f: Fixture;
let sent: { chatId: number; text: string; keyboard?: InlineKeyboard; parseMode?: 'HTML' }[];
let answers: { id: string; text?: string; alert?: boolean }[];
let keyboards: { chatId: number; messageId: number; keyboard?: InlineKeyboard }[];
let deps: TelegramDeps;
let nextUpdate = 1;

beforeAll(async () => {
  pg = await createTestDb();
  const db = new PgliteDbClient(pg);
  tasks = createTaskService(db);
  members = createMemberService(db);
  reminders = createReminderService(db);
});
afterAll(async () => {
  await pg.close();
});
beforeEach(async () => {
  await pg.query('update household_members set telegram_user_id = null, telegram_chat_id = null');
  f = await createFixture(pg);
  sent = [];
  answers = [];
  keyboards = [];
  const telegram: TelegramPort = {
    async sendMessage(chatId, text, keyboard, options) {
      sent.push({
        chatId,
        text,
        ...(keyboard && { keyboard }),
        ...(options?.parseMode && { parseMode: options.parseMode }),
      });
    },
    async answerCallbackQuery(id, text, alert) {
      answers.push({
        id,
        ...(text !== undefined && { text }),
        ...(alert !== undefined && { alert }),
      });
    },
    async setKeyboard(chatId, messageId, keyboard) {
      keyboards.push({ chatId, messageId, ...(keyboard && { keyboard }) });
    },
  };
  deps = {
    members,
    assistant: createAssistant({ tasks, members, state: createAssistantStateStore(db()) }),
    reminders,
    telegram,
    webhookSecret: SECRET,
    panelUrl: PANEL,
  };
});

function db() {
  return new PgliteDbClient(pg);
}

async function linkAna() {
  const { code } = await members.createTelegramLinkCode({
    householdId: f.householdId,
    actorMemberId: f.ownerId,
  });
  await members.linkTelegram({ code, telegramUserId: ANA_TG, chatId: ANA_TG });
  await pg.query(`update household_members set guidance_mode = 'normal' where id = $1`, [
    f.ownerId,
  ]);
}

function update(
  text: string | null,
  o: { userId?: number; type?: string; messageId?: number; isBot?: boolean; photo?: boolean } = {},
) {
  const userId = o.userId ?? ANA_TG;
  return {
    update_id: nextUpdate++,
    message: {
      message_id: o.messageId ?? nextUpdate,
      from: { id: userId, is_bot: o.isBot ?? false },
      chat: { id: userId, type: o.type ?? 'private' },
      ...(text !== null && { text }),
      ...(o.photo && { photo: [{ file_id: 'x' }] }),
    },
  };
}

function post(body: unknown, headers: Record<string, string> = {}, d: TelegramDeps | null = deps) {
  return handleTelegramWebhook(
    new Request('http://localhost/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': SECRET, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    d,
  );
}

describe('segurança do webhook', () => {
  it('recusa chamadas sem o segredo ou com segredo errado, sem processar nada', async () => {
    await linkAna();
    const body = update('tarefa: varrer');
    expect((await post(body, { 'x-telegram-bot-api-secret-token': 'errado' })).status).toBe(401);
    expect((await post(body, { 'x-telegram-bot-api-secret-token': '' })).status).toBe(401);
    expect(sent).toEqual([]);
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toEqual([]);
  });

  it('503 sem configuração e 405 para método diferente de POST', async () => {
    expect((await post(update('oi'), {}, null)).status).toBe(503);
    const res = await handleTelegramWebhook(new Request('http://localhost/telegram/webhook'), deps);
    expect(res.status).toBe(405);
  });

  it('400 para corpo que não é JSON e 413 para corpo grande', async () => {
    expect((await post('{nao json')).status).toBe(400);
    expect((await post('x'.repeat(70_000))).status).toBe(413);
  });

  it('ignora grupos, bots, edições e mensagens sem remetente (200, sem resposta)', async () => {
    await linkAna();
    for (const body of [
      update('tarefa: a', { type: 'group' }),
      update('tarefa: a', { isBot: true }),
      { update_id: 99, edited_message: update('tarefa: a').message },
      { update_id: 100, message: { message_id: 1, chat: { id: 1, type: 'private' }, text: 'x' } },
      { sem: 'update_id' },
    ]) {
      expect((await post(body)).status).toBe(200);
    }
    expect(sent).toEqual([]);
  });
});

describe('quem pode falar com o bot', () => {
  it('desconhecido recebe orientação e nada é gravado', async () => {
    const res = await post(update('tarefa: invasão', { userId: 42 }));
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('/start CÓDIGO');
    expect(sent[0]?.keyboard).toEqual([[{ text: 'Abrir painel', url: PANEL }]]);
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toEqual([]);
  });

  it('vincula com o código gerado no painel e depois conversa', async () => {
    const { code } = await members.createTelegramLinkCode({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
    });
    await post(update(`/start ${code}`));
    expect(sent[0]?.text).toContain('Pronto, Ana!');
    expect(sent[0]?.text).toContain('Agenda pessoal');
    expect(sent[0]?.keyboard).toEqual([[{ text: 'Abrir painel', url: PANEL }]]);
    await pg.query(`update household_members set guidance_mode = 'normal' where id = $1`, [
      f.ownerId,
    ]);
    await post(update('tarefa: varrer a sala'));
    expect(sent[1]?.text).toContain('Quando é "Varrer a sala"?');
    expect(sent[1]?.keyboard?.flat().map((b) => b.text)).toEqual(['Sem prazo', '❌ Cancelar']);
    await post(update('sem prazo'));
    await post(update('coletiva'));
    await post(update('sim'));
    expect(sent[4]?.text).toContain('"Varrer a sala"');
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toHaveLength(1);
  });

  it('código errado ou repetido é recusado com mensagem clara', async () => {
    await post(update('/start ABCDEF123456', { userId: 42 }));
    expect(sent[0]?.text).toContain('Esse código não vale');
    const { code } = await members.createTelegramLinkCode({
      householdId: f.householdId,
      actorMemberId: f.ownerId,
    });
    await post(update(`/start ${code}`, { userId: 43 }));
    await post(update(`/start ${code}`, { userId: 44 }));
    expect(sent[2]?.text).toContain('Esse código não vale');
    expect(await members.getContextByTelegram(44)).toBeNull();
  });

  it('pessoa desativada perde o acesso', async () => {
    await linkAna();
    await pg.query('update household_members set is_active = false where id = $1', [f.ownerId]);
    await post(update('tarefa: x'));
    expect(sent[0]?.text).toContain('Ainda não sei quem você é');
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toEqual([]);
  });
});

describe('conversa', () => {
  beforeEach(linkAna);

  it('responde pelo chat da pessoa, com o estado real e sem alterar o texto do usuário', async () => {
    await post(update('tarefa: lavar <b>louça</b> & varrer'));
    expect(sent[0]).toMatchObject({ chatId: ANA_TG });
    expect(sent[0]?.text).toContain('"Lavar <b>louça</b> & varrer"');
  });

  it('a mesma mensagem repetida pelo Telegram não duplica a tarefa', async () => {
    const body = update('tarefa: varrer', { messageId: 555 });
    await post(body);
    await post(body);
    expect(sent[0]?.text).toBe(sent[1]?.text);
    await post(update('sem prazo'));
    await post(update('coletiva'));
    const yes = update('sim');
    await post(yes);
    await post(yes);
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toHaveLength(1);
  });

  it('comandos com @bot funcionam', async () => {
    await post(update('tarefa: A'));
    await post(update('sem prazo'));
    await post(update('coletiva'));
    await post(update('sim'));
    await post(update('/pendentes@camarada_bot'));
    expect(sent[4]?.text).toContain('<code>1  --:--</code> 📌 A');
  });

  it('/agenda e "me lembra de..." usam a Agenda pessoal em HTML escapado pelo Telegram', async () => {
    await post(update('tarefa: lavar a louça'));
    // Um pedido novo no meio da pergunta deixa o rascunho anterior de lado.
    await post(update('Me lembra de ir ao dentista <A & B> hoje às 23h'));
    expect(sent[1]?.text).toContain('Quanto tempo antes devo avisar?');
    await post(update('1 h'));
    expect(sent[2]?.text).toContain('📅 COMPROMISSO · revisar');
    expect(sent[2]?.parseMode).toBeUndefined();
    await post(update('sim'));
    await post(update('/agenda@camarada_bot'));
    expect(sent[3]?.text).toContain('📅 COMPROMISSO · criado');
    expect(sent[4]?.parseMode).toBe('HTML');
    expect(sent[4]?.text).toContain('📅 <b>AGENDA</b> · ');
    expect(sent[4]?.text).toContain('<code>1  23:00</code> 📌 Ir ao dentista &lt;A &amp; B&gt;');
    expect(sent[4]?.text).toContain(
      '✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>',
    );
    expect(sent[4]?.text).not.toContain('louça');
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toHaveLength(0);
  });

  it('/painel e "painel" mandam o link com botão; /start vira ajuda com botão', async () => {
    await post(update('/painel'));
    expect(sent[0]?.keyboard).toEqual([[{ text: 'Abrir painel', url: PANEL }]]);
    await post(update('/start'));
    expect(sent[1]?.text).toContain('Exemplos');
    expect(sent[1]?.keyboard).toEqual([[{ text: 'Abrir painel', url: PANEL }]]);
  });

  it('/start CODIGO de quem já está vinculado só mostra a ajuda', async () => {
    await post(update('/start ABCDEF123456'));
    expect(sent[0]?.text).toContain('Exemplos');
  });

  it('sem painel publicado, avisa em vez de inventar link', async () => {
    const semPainel: TelegramDeps = { ...deps };
    delete semPainel.panelUrl;
    await post(update('/painel'), {}, semPainel);
    expect(sent[0]?.text).toContain('ainda não foi publicado');
    expect(sent[0]?.keyboard).toBeUndefined();
  });

  it('foto ou outro conteúdo sem texto: orienta a usar o painel', async () => {
    await post(update(null, { photo: true }));
    expect(sent[0]?.text).toContain('só entendo texto');
  });

  it('falha ao enviar devolve 502 para o Telegram repetir, sem vazar detalhes', async () => {
    const failing: TelegramDeps = {
      ...deps,
      telegram: {
        sendMessage: async () => {
          throw new Error('token 123:ABC na url');
        },
        answerCallbackQuery: async () => undefined,
        setKeyboard: async () => undefined,
      },
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await post(update('ajuda'), {}, failing);
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('123:ABC');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('123:ABC');
    spy.mockRestore();
  });
});

describe('parseUpdate e cliente', () => {
  it('extrai só o necessário', () => {
    expect(parseUpdate(update('oi', { messageId: 9 }))).toMatchObject({
      messageId: 9,
      chatId: ANA_TG,
      userId: ANA_TG,
      text: 'oi',
    });
    expect(parseUpdate(null)).toBeNull();
  });

  it('envia texto puro (sem parse_mode), com botão opcional, e esconde o token nos erros', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    const client = createTelegramClient({ token: '123:SECRET', fetch: fetchMock as never });
    await client.sendMessage(5, 'olá', [[{ text: 'Abrir', url: PANEL }]]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe('https://api.telegram.org/bot123:SECRET/sendMessage');
    const body = JSON.parse(init.body) as Record<string, unknown>;
    expect(body).toMatchObject({ chat_id: 5, text: 'olá' });
    expect(body).not.toHaveProperty('parse_mode');
    expect(body.reply_markup).toEqual({ inline_keyboard: [[{ text: 'Abrir', url: PANEL }]] });

    await client.sendMessage(5, '<b>AGENDA</b>', undefined, { parseMode: 'HTML' });
    const htmlInit = (fetchMock.mock.calls[1] as unknown as [string, { body: string }])[1];
    expect(JSON.parse(htmlInit.body)).toMatchObject({
      chat_id: 5,
      text: '<b>AGENDA</b>',
      parse_mode: 'HTML',
    });

    const broken = createTelegramClient({
      token: '123:SECRET',
      fetch: (async () => {
        throw new Error('falha em https://api.telegram.org/bot123:SECRET/sendMessage');
      }) as never,
    });
    await expect(broken.sendMessage(1, 'x')).rejects.toSatisfy(
      (e: Error) => !e.message.includes('SECRET'),
    );
    const refused = createTelegramClient({
      token: '123:SECRET',
      fetch: (async () => new Response('{}', { status: 403 })) as never,
    });
    await expect(refused.sendMessage(1, 'x')).rejects.toMatchObject({ status: 403 });
  });

  it('corta mensagens maiores que o limite do Telegram', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    await createTelegramClient({ token: 't', fetch: fetchMock as never }).sendMessage(
      1,
      'a'.repeat(5000),
    );
    const init = (fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1];
    expect((JSON.parse(init.body) as { text: string }).text).toHaveLength(4096);
  });

  it('responde ao toque no botão e troca os botões da mensagem pelos endpoints certos', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    const client = createTelegramClient({ token: 't', fetch: fetchMock as never });
    await client.answerCallbackQuery('cb1', 'x'.repeat(300), true);
    await client.answerCallbackQuery('cb2');
    await client.setKeyboard(5, 9, [[{ text: 'Abrir', url: PANEL }]]);
    await client.setKeyboard(5, 9);
    const calls = (fetchMock.mock.calls as unknown as [string, { body: string }][]).map(
      ([url, init]) => [url.split('/').pop(), JSON.parse(init.body) as Record<string, unknown>],
    );
    expect(calls).toEqual([
      [
        'answerCallbackQuery',
        { callback_query_id: 'cb1', text: 'x'.repeat(200), show_alert: true },
      ],
      ['answerCallbackQuery', { callback_query_id: 'cb2' }],
      [
        'editMessageReplyMarkup',
        {
          chat_id: 5,
          message_id: 9,
          reply_markup: { inline_keyboard: [[{ text: 'Abrir', url: PANEL }]] },
        },
      ],
      [
        'editMessageReplyMarkup',
        { chat_id: 5, message_id: 9, reply_markup: { inline_keyboard: [] } },
      ],
    ]);
  });

  it('em 429 extrai retry_after do corpo JSON ou do cabeçalho Retry-After', async () => {
    const fromBody = createTelegramClient({
      token: 't',
      fetch: (async () =>
        new Response(JSON.stringify({ ok: false, parameters: { retry_after: 42 } }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        })) as never,
    });
    await expect(fromBody.sendMessage(1, 'oi')).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 42,
    });

    const fromHeader = createTelegramClient({
      token: 't',
      fetch: (async () =>
        new Response('Too Many Requests', {
          status: 429,
          headers: { 'retry-after': '120' },
        })) as never,
    });
    await expect(fromHeader.sendMessage(1, 'oi')).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 120,
    });
  });
});

describe('botões do lembrete', () => {
  const MESSAGE_ID = 77;
  let taskId: string;
  let buttons: Record<'complete' | 'snooze_1h' | 'snooze_tomorrow', string>;

  const tap = (
    data: string,
    o: { userId?: number; type?: string; isBot?: boolean; omitMessage?: boolean } = {},
  ) => {
    const userId = o.userId ?? ANA_TG;
    return {
      update_id: nextUpdate++,
      callback_query: {
        id: `cb${nextUpdate}`,
        from: { id: userId, is_bot: o.isBot ?? false },
        data,
        ...(!o.omitMessage && {
          message: { message_id: MESSAGE_ID, chat: { id: userId, type: o.type ?? 'private' } },
        }),
      },
    };
  };
  const status = async () =>
    (await pg.query<{ status: string }>('select status from tasks where id = $1', [taskId])).rows[0]
      ?.status;
  const snoozedCount = async () =>
    (
      await pg.query(
        `select 1 from reminder_deliveries where reminder_type = 'snoozed' and task_id = $1`,
        [taskId],
      )
    ).rows.length;

  beforeEach(async () => {
    await linkAna();
    const res = await pg.query<{ id: string }>(
      `insert into tasks (household_id, title, due_at, assigned_to_member_id, created_at)
       values ($1, 'Levar o lixo', $2, $3, $4) returning id`,
      [
        f.householdId,
        new Date('2026-11-20T15:00:00-03:00').toISOString(),
        f.ownerId,
        new Date('2026-11-01T08:00:00-03:00').toISOString(),
      ],
    );
    taskId = res.rows[0]?.id ?? '';
    await runReminders(
      { reminders, telegram: deps.telegram, panelUrl: PANEL },
      new Date('2026-11-20T15:00:00-03:00'),
    );
    const row = sent.at(-1)?.keyboard?.[0] ?? [];
    const data = row.map((b) => ('callback_data' in b ? b.callback_data : ''));
    buttons = { complete: data[0] ?? '', snooze_1h: data[1] ?? '', snooze_tomorrow: data[2] ?? '' };
    sent = [];
  });

  it('Concluir: conclui a tarefa, confirma no aviso e deixa só o link; toque repetido não repete', async () => {
    expect((await post(tap(buttons.complete))).status).toBe(200);
    expect(await status()).toBe('completed');
    expect(answers).toEqual([
      expect.objectContaining({ text: expect.stringContaining('Concluída: "Levar o lixo"') }),
    ]);
    expect(answers[0]?.alert).toBe(false);
    expect(keyboards).toEqual([
      {
        chatId: ANA_TG,
        messageId: MESSAGE_ID,
        keyboard: [[{ text: 'Abrir tarefa', url: `${PANEL}/tarefas/${taskId}` }]],
      },
    ]);

    await post(tap(buttons.complete));
    expect(answers[1]).toMatchObject({ text: 'Essa tarefa já foi concluída.', alert: true });
    const events = await pg.query(
      `select 1 from task_events where task_id = $1 and event_type = 'completed'`,
      [taskId],
    );
    expect(events.rows).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it('Adiar 1 h e Amanhã: só adiam o aviso; o prazo fica e o toque repetido não duplica', async () => {
    await post(tap(buttons.snooze_1h));
    await post(tap(buttons.snooze_1h));
    expect(answers[0]?.text).toMatch(/^⏰ Aviso adiado para .*O prazo continua o mesmo\.$/);
    expect(answers[1]?.text).toMatch(/^Já está adiado/);
    expect(await snoozedCount()).toBe(1);

    await post(tap(buttons.snooze_tomorrow));
    expect(answers[2]?.text).toContain('amanhã às 09:00');
    expect(await snoozedCount()).toBe(2);
    expect(await status()).toBe('pending');
    const due = await pg.query<{ due_at: Date }>('select due_at from tasks where id = $1', [
      taskId,
    ]);
    expect(due.rows[0]?.due_at).toEqual(new Date('2026-11-20T15:00:00-03:00'));
    expect(keyboards).toEqual([]);
  });

  it('lembrete antigo: se a tarefa mudou, avisa e não age; os botões de ação saem', async () => {
    await pg.query('update tasks set due_at = $2 where id = $1', [
      taskId,
      new Date('2026-11-25T10:00:00-03:00').toISOString(),
    ]);
    await post(tap(buttons.complete));
    await post(tap(buttons.snooze_1h));
    expect(answers.map((a) => a.alert)).toEqual([true, true]);
    expect(answers[0]?.text).toContain('mudou');
    expect(await status()).toBe('pending');
    expect(await snoozedCount()).toBe(0);
    expect(keyboards).toHaveLength(2);
  });

  it('só quem recebeu o aviso age; dados estranhos e conversas que não são privadas são ignorados', async () => {
    const mari = 7_000_000_002;
    await pg.query('update household_members set telegram_user_id = $2 where id = $1', [
      f.memberId,
      mari,
    ]);
    await post(tap(buttons.complete, { userId: mari }));
    expect(answers[0]).toMatchObject({ text: 'Esse lembrete não vale mais.', alert: true });

    await post(tap('r:c:nao-e-um-uuid'));
    await post(tap('outra-coisa'));
    await post(tap(buttons.complete, { userId: 999 }));
    expect(answers.slice(1)).toEqual([
      { id: expect.any(String) },
      { id: expect.any(String) },
      { id: expect.any(String) },
    ]);
    expect(await status()).toBe('pending');

    for (const body of [
      tap(buttons.complete, { type: 'group' }),
      tap(buttons.complete, { isBot: true }),
      tap(buttons.complete, { omitMessage: true }),
    ]) {
      expect((await post(body)).status).toBe(200);
    }
    expect(answers).toHaveLength(4);
    expect(await status()).toBe('pending');
  });

  it('falha ao responder no Telegram não repete nem desfaz a ação já gravada', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const flaky: TelegramDeps = {
      ...deps,
      telegram: {
        ...deps.telegram,
        answerCallbackQuery: async () => {
          throw new Error('query is too old');
        },
        setKeyboard: async () => {
          throw new Error('message not found');
        },
      },
    };
    expect((await post(tap(buttons.complete), {}, flaky)).status).toBe(200);
    expect(await status()).toBe('completed');
    spy.mockRestore();
  });

  it('parseCallback extrai só o necessário', () => {
    expect(parseCallback(tap('r:c:x'))).toMatchObject({
      chatId: ANA_TG,
      userId: ANA_TG,
      messageId: 77,
    });
    expect(parseCallback(update('oi'))).toBeNull();
    expect(parseCallback(null)).toBeNull();
  });
});

describe('withTyping', () => {
  const port = () => {
    const sendTyping = vi.fn(async (_chatId: number) => undefined);
    const telegram: TelegramPort = {
      sendMessage: async () => undefined,
      answerCallbackQuery: async () => undefined,
      setKeyboard: async () => undefined,
      sendTyping,
    };
    return { telegram, sendTyping };
  };

  it('resposta rápida não mostra "digitando…"; demorada mostra e repete até terminar', async () => {
    vi.useFakeTimers();
    try {
      const fast = port();
      await withTyping(fast.telegram, 5, async () => 'ok');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fast.sendTyping).not.toHaveBeenCalled();

      const slow = port();
      const done = withTyping(
        slow.telegram,
        5,
        () => new Promise<string>((r) => setTimeout(() => r('ok'), 11_000)),
      );
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await done).toBe('ok');
      expect(slow.sendTyping.mock.calls).toEqual([[5], [5], [5]]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(slow.sendTyping).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('botões da conversa', () => {
  const tap = (data: string, messageId = 88, userId = ANA_TG) => ({
    update_id: nextUpdate++,
    callback_query: {
      id: `cb-${nextUpdate}`,
      from: { id: userId, is_bot: false },
      data,
      message: { message_id: messageId, chat: { id: userId, type: 'private' } },
    },
  });
  const dataOf = (kb: InlineKeyboard | undefined, label: string) => {
    const btn = kb?.flat().find((b) => b.text === label);
    return btn && 'callback_data' in btn ? btn.callback_data : '';
  };

  beforeEach(linkAna);

  it('botões da antecedência: "1 h" e "Dia todo" respondem a pergunta do aviso', async () => {
    await post(update('me lembra do dentista amanhã às 15h'));
    const hourData = dataOf(sent[0]?.keyboard, '1 h');
    expect(hourData).toMatch(/^a:o:[0-9a-f]{8}$/);
    expect(dataOf(sent[0]?.keyboard, '15 min')).toMatch(/^a:q:/);
    expect(dataOf(sent[0]?.keyboard, '30 min')).toMatch(/^a:r:/);
    const allDayData = dataOf(sent[0]?.keyboard, '🌞 Dia todo (meia-noite e 8h)');
    expect(allDayData).toMatch(/^a:a:[0-9a-f]{8}$/);

    await post(tap(allDayData, 301));
    expect(sent[1]?.text).toContain('📅 COMPROMISSO · revisar');
    expect(sent[1]?.text).toContain('Avisos: à meia-noite, às 8h');
  });

  it('botões Sem prazo → Coletiva → Criar → Desfazer funcionam ponta a ponta e removem o teclado anterior', async () => {
    await post(update('tarefa: passar pano'));
    const noDateData = dataOf(sent[0]?.keyboard, 'Sem prazo');
    expect(noDateData).toMatch(/^a:t:[0-9a-f]{8}$/);

    await post(tap(noDateData, 101));
    expect(keyboards[0]).toEqual({ chatId: ANA_TG, messageId: 101 });
    expect(sent[1]?.text).toBe('Para quem é "Passar pano"?');
    const sharedData = dataOf(sent[1]?.keyboard, '👥 Coletiva');
    expect(sharedData).toMatch(/^a:2:[0-9a-f]{8}$/);

    await post(tap(sharedData, 102));
    expect(keyboards[1]).toEqual({ chatId: ANA_TG, messageId: 102 });
    expect(sent[2]?.text).toContain('📋 TAREFA · revisar');
    const createData = dataOf(sent[2]?.keyboard, '✅ Criar');
    expect(createData).toMatch(/^a:y:[0-9a-f]{8}$/);

    await post(tap(createData, 103));
    expect(keyboards[2]).toEqual({ chatId: ANA_TG, messageId: 103 });
    expect(sent[3]?.text).toContain('📋 TAREFA · criada');
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toHaveLength(1);

    const undoData = dataOf(sent[3]?.keyboard, '↩️ Desfazer');
    expect(undoData).toMatch(/^a:u:[0-9a-f]{8}$/);

    await post(tap(undoData, 104));
    expect(keyboards[3]).toEqual({ chatId: ANA_TG, messageId: 104 });
    expect(sent[4]?.text).toContain('ação desfeita');
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toEqual([]);
  });

  it('botão de cartão antigo ou já usado avisa que não vale mais, limpa teclado e não altera nada', async () => {
    await post(update('tarefa: lavar a louça amanhã às 20h pra Pedro'));
    const oldCreate = dataOf(sent[0]?.keyboard, '✅ Criar');
    expect(oldCreate).toMatch(/^a:y:[0-9a-f]{8}$/);

    // Outro pedido substitui o rascunho.
    await post(update('tarefa: varrer a sala amanhã às 10h pra Pedro'));
    const sentBefore = sent.length;

    await post(tap(oldCreate, 201));
    expect(answers.at(-1)).toMatchObject({ text: 'Esta opção não vale mais.' });
    expect(keyboards.at(-1)).toEqual({ chatId: ANA_TG, messageId: 201 });
    expect(sent).toHaveLength(sentBefore);
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toEqual([]);

    // Pessoa não vinculada não consegue acionar botões.
    const currentCreate = dataOf(sent[1]?.keyboard, '✅ Criar');
    await post(tap(currentCreate, 202, 999));
    expect((await tasks.listTasks({ householdId: f.householdId })).tasks).toEqual([]);
  });

  it('"feito" sem número mostra os números como botões, inclusive de dois dígitos', async () => {
    for (let i = 1; i <= 12; i++) {
      await tasks.createTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        title: `Tarefa ${String(i).padStart(2, '0')}`,
      });
    }
    await post(update('pendentes'));
    await post(update('feito'));
    const ask = sent.at(-1);
    expect(ask?.text).toContain('Itens disponíveis: 1 a 12.');
    expect(ask?.keyboard?.map((row) => row.length)).toEqual([5, 5, 2]);
    const twelve = dataOf(ask?.keyboard, '12');
    expect(twelve).toMatch(/^a:12:[0-9a-f]{8}$/);

    await post(tap(twelve, 301));
    expect(sent.at(-1)?.text).toMatch(/concluíd/);
    const open = await tasks.listTasks({ householdId: f.householdId, view: 'open' });
    expect(open.tasks).toHaveLength(11);
  });
});
