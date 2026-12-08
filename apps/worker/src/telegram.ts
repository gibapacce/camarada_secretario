import type { Assistant, AssistantReply, QuickAction, QuickActionCode } from '@camarada/assistant';
import type { MemberService, ReminderAction, ReminderService, Task } from '@camarada/db';
import { reminderActionReply, type ReminderActionView } from '@camarada/persona';

export type InlineButton = { text: string; url: string } | { text: string; callback_data: string };
export type InlineKeyboard = InlineButton[][];

export interface SendMessageOptions {
  parseMode?: 'HTML';
}

/** Porta para o provedor de mensagens: só o Telegram sabe como enviar. */
export interface TelegramPort {
  sendMessage(
    chatId: number,
    text: string,
    keyboard?: InlineKeyboard,
    options?: SendMessageOptions,
  ): Promise<void>;
  /** Fecha o "carregando" do botão e mostra um aviso curto (`alert`: caixa que precisa fechar). */
  answerCallbackQuery(callbackId: string, text?: string, alert?: boolean): Promise<void>;
  /** Troca os botões de uma mensagem já enviada (sem `keyboard`, remove todos). */
  setKeyboard(chatId: number, messageId: number, keyboard?: InlineKeyboard): Promise<void>;
  /** Mostra "digitando…" na conversa por alguns segundos (o Telegram apaga sozinho). */
  sendTyping?(chatId: number): Promise<void>;
}

export interface TelegramDeps {
  members: MemberService;
  assistant: Assistant;
  reminders: ReminderService;
  telegram: TelegramPort;
  webhookSecret: string;
  /** Endereço público do painel; sem ele o bot diz que o painel ainda não foi publicado. */
  panelUrl?: string;
}

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT = 1000;
const TELEGRAM_LIMIT = 4096;

export class TelegramSendError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(`telegram_send_failed_${status}`);
  }
}

function parseRetryAfter(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.ceil(n);
}

/** Botões do lembrete: o código de cada um cabe nos 64 bytes do `callback_data`. */
const REMINDER_BUTTONS: { code: string; action: ReminderAction; text: string }[] = [
  { code: 'c', action: 'complete', text: '✅ Concluir' },
  { code: 'h', action: 'snooze_1h', text: '⏰ Adiar 1 h' },
  { code: 't', action: 'snooze_tomorrow', text: '📅 Amanhã' },
];
const REMINDER_CALLBACK =
  /^r:([cht]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const ASSISTANT_CALLBACK = /^a:([ynckthpmuqroa]|1\d|20|[1-9]):([0-9a-f]{8})$/;

export function actionKeyboard(actions?: QuickAction[][]): InlineKeyboard | undefined {
  if (!actions || actions.length === 0) return undefined;
  return actions.map((row) =>
    row.map((a) => ({ text: a.label, callback_data: `a:${a.code}:${a.token}` })),
  );
}

export function reminderActionRow(deliveryId: string): InlineButton[] {
  return REMINDER_BUTTONS.map((b) => ({
    text: b.text,
    callback_data: `r:${b.code}:${deliveryId}`,
  }));
}

/** Botão que abre a tarefa (ou o compromisso) no painel. */
export function taskLinkRow(panelUrl: string | undefined, task: Pick<Task, 'id' | 'module'>) {
  if (!panelUrl) return [];
  const personal = task.module === 'personal';
  return [
    {
      text: personal ? 'Abrir compromisso' : 'Abrir tarefa',
      url: `${panelUrl}/${personal ? 'agenda' : 'tarefas'}/${task.id}`,
    },
  ];
}

export function createTelegramClient(options: {
  token: string;
  fetch?: typeof fetch;
}): TelegramPort {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function call(method: string, body: Record<string, unknown>): Promise<void> {
    let res: Response;
    try {
      res = await doFetch(`https://api.telegram.org/bot${options.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      // O erro original pode conter a URL com o token.
      throw new TelegramSendError(0);
    }
    if (!res.ok) {
      let retryAfter: number | undefined;
      if (res.status === 429) {
        const body = (await res.json().catch(() => null)) as {
          parameters?: { retry_after?: unknown };
        } | null;
        retryAfter =
          parseRetryAfter(body?.parameters?.retry_after) ??
          parseRetryAfter(res.headers.get('retry-after'));
      }
      throw new TelegramSendError(res.status, retryAfter);
    }
  }

  return {
    sendMessage: (chatId, text, keyboard, sendOptions) =>
      call('sendMessage', {
        chat_id: chatId,
        text: text.slice(0, TELEGRAM_LIMIT),
        // Só liga parse_mode quando a resposta já foi montada em HTML com dados do usuário escapados.
        ...(sendOptions?.parseMode && { parse_mode: sendOptions.parseMode }),
        link_preview_options: { is_disabled: true },
        ...(keyboard && keyboard.length > 0 && { reply_markup: { inline_keyboard: keyboard } }),
      }),
    answerCallbackQuery: (callbackId, text, alert) =>
      call('answerCallbackQuery', {
        callback_query_id: callbackId,
        ...(text && { text: text.slice(0, 200), show_alert: alert === true }),
      }),
    setKeyboard: (chatId, messageId, keyboard) =>
      call('editMessageReplyMarkup', {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: keyboard ?? [] },
      }),
    sendTyping: (chatId) => call('sendChatAction', { chat_id: chatId, action: 'typing' }),
  };
}

/** Depois disso sem resposta, mostra "digitando…"; o Telegram apaga o aviso em ~5 s. */
const TYPING_AFTER_MS = 1500;
const TYPING_EVERY_MS = 4500;

/** Mantém "digitando…" enquanto `work` demora (a IA pode levar dezenas de segundos). */
export async function withTyping<T>(
  telegram: TelegramPort,
  chatId: number,
  work: () => Promise<T>,
): Promise<T> {
  const send = telegram.sendTyping;
  if (!send) return work();
  const ping = () => void send.call(telegram, chatId).catch(() => undefined);
  let repeat: ReturnType<typeof setInterval> | undefined;
  const start = setTimeout(() => {
    ping();
    repeat = setInterval(ping, TYPING_EVERY_MS);
  }, TYPING_AFTER_MS);
  try {
    return await work();
  } finally {
    clearTimeout(start);
    clearInterval(repeat);
  }
}

interface IncomingMessage {
  updateId: number;
  messageId: number;
  chatId: number;
  userId: number;
  text: string | null;
}

interface IncomingCallback {
  id: string;
  messageId: number;
  chatId: number;
  userId: number;
  data: string;
}

/** Toque em botão, só em conversa privada e de pessoa (não bot). */
export function parseCallback(body: unknown): IncomingCallback | null {
  const q = (
    body as {
      callback_query?: {
        id?: unknown;
        data?: unknown;
        from?: { id?: unknown; is_bot?: unknown };
        message?: { message_id?: unknown; chat?: { id?: unknown; type?: unknown } };
      };
    } | null
  )?.callback_query;
  if (
    !q ||
    typeof q.id !== 'string' ||
    typeof q.data !== 'string' ||
    typeof q.from?.id !== 'number' ||
    q.from.is_bot === true ||
    typeof q.message?.message_id !== 'number' ||
    q.message.chat?.type !== 'private' ||
    typeof q.message.chat.id !== 'number'
  ) {
    return null;
  }
  return {
    id: q.id,
    messageId: q.message.message_id,
    chatId: q.message.chat.id,
    userId: q.from.id,
    data: q.data,
  };
}

/** Aceita só mensagens de pessoas em conversa privada; o resto é ignorado em silêncio. */
export function parseUpdate(body: unknown): IncomingMessage | null {
  const update = body as {
    update_id?: unknown;
    message?: {
      message_id?: unknown;
      text?: unknown;
      from?: { id?: unknown; is_bot?: unknown };
      chat?: { id?: unknown; type?: unknown };
    };
  } | null;
  const m = update?.message;
  if (
    typeof update?.update_id !== 'number' ||
    !m ||
    m.chat?.type !== 'private' ||
    typeof m.chat.id !== 'number' ||
    typeof m.message_id !== 'number' ||
    typeof m.from?.id !== 'number' ||
    m.from.is_bot === true
  ) {
    return null;
  }
  return {
    updateId: update.update_id,
    messageId: m.message_id,
    chatId: m.chat.id,
    userId: m.from.id,
    text: typeof m.text === 'string' ? m.text : null,
  };
}

function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

const ok = () => new Response('ok', { status: 200 });

const UNKNOWN_SENDER = [
  'Ainda não sei quem você é. Para conectar sua conta em 3 passos:',
  '1) Abra o painel e entre com seu e-mail e senha',
  '2) Vá em Preferências → Telegram e clique em "Gerar código"',
  '3) Volte aqui e envie: /start CÓDIGO',
].join('\n');
const LINK_FAILED =
  'Esse código não vale (venceu, já foi usado ou está errado). Gere um novo no painel, em Preferências → Telegram.';
const NON_TEXT = 'Por enquanto só entendo texto. Para anexar fotos, abra a tarefa pelo "/painel".';

/** Comandos do Telegram chegam como "/pendentes@meu_bot"; o assistente só conhece "/pendentes". */
function cleanCommand(text: string): string {
  return text
    .trim()
    .replace(/^(\/[A-Za-z0-9_]+)@\w+/, '$1')
    .slice(0, MAX_TEXT);
}

const LINK_START = /^\/start\s+([A-Za-z0-9_-]{6,40})$/;
const PANEL_RE = /^(?:\/painel|painel|abrir (?:o )?painel|link do painel)$/i;

export async function handleTelegramWebhook(
  request: Request,
  deps: TelegramDeps | null,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405 });
  }
  if (!deps) {
    return new Response('not configured', { status: 503 });
  }
  const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!sameSecret(given, deps.webhookSecret)) {
    return new Response('unauthorized', { status: 401 });
  }
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return new Response('payload too large', { status: 413 });
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return new Response('payload too large', { status: 413 });
  }
  let incoming: IncomingMessage | null;
  let callback: IncomingCallback | null;
  try {
    const body: unknown = JSON.parse(raw);
    callback = parseCallback(body);
    incoming = callback ? null : parseUpdate(body);
  } catch {
    return new Response('bad request', { status: 400 });
  }
  if (!incoming && !callback) {
    return ok();
  }

  try {
    if (callback) {
      await respondCallback(callback, deps);
    } else if (incoming) {
      await respond(incoming, deps);
    }
  } catch (error) {
    // Falha de envio ou do banco: 5xx faz o Telegram repetir; o assistente é idempotente por chave.
    console.error('telegram_error', error instanceof Error ? error.name : 'unknown');
    return new Response('error', { status: 502 });
  }
  return ok();
}

const ACTION_OF_CODE = new Map(REMINDER_BUTTONS.map((b) => [b.code, b.action]));

/** Falha ao avisar a pessoa não pode repetir o toque: a ação já foi gravada (e é idempotente). */
async function bestEffort(task: Promise<void>): Promise<void> {
  try {
    await task;
  } catch (error) {
    console.error(
      'telegram_callback_reply_failed',
      error instanceof Error ? error.name : 'unknown',
    );
  }
}

async function sendAssistantReply(
  chatId: number,
  reply: AssistantReply,
  deps: TelegramDeps,
  keyboard?: InlineKeyboard,
): Promise<void> {
  const htmlChunks = reply.telegramMessages;
  if (htmlChunks && htmlChunks.length > 0) {
    for (let i = 0; i < htmlChunks.length; i++) {
      const chunk = htmlChunks[i];
      if (!chunk) continue;
      const isLast = i === htmlChunks.length - 1;
      await deps.telegram.sendMessage(chatId, chunk, isLast ? keyboard : undefined, {
        parseMode: 'HTML',
      });
    }
    return;
  }
  await deps.telegram.sendMessage(chatId, reply.reply, keyboard);
}

async function respondAssistantCallback(
  cb: IncomingCallback,
  code: QuickActionCode,
  token: string,
  deps: TelegramDeps,
): Promise<void> {
  const member = await deps.members.getContextByTelegram(cb.userId);
  if (!member) {
    await bestEffort(deps.telegram.answerCallbackQuery(cb.id));
    return;
  }
  const r = await deps.assistant.handleAction({
    member,
    code,
    token,
    key: `telegram:cb:${cb.chatId}:${cb.messageId}:${code}:${token}`,
  });
  await bestEffort(deps.telegram.setKeyboard(cb.chatId, cb.messageId));
  if (r.stale) {
    await bestEffort(deps.telegram.answerCallbackQuery(cb.id, 'Esta opção não vale mais.'));
    return;
  }
  await bestEffort(deps.telegram.answerCallbackQuery(cb.id));
  await sendAssistantReply(cb.chatId, r, deps, actionKeyboard(r.actions));
}

async function respondCallback(cb: IncomingCallback, deps: TelegramDeps): Promise<void> {
  const assistantMatch = ASSISTANT_CALLBACK.exec(cb.data);
  if (assistantMatch?.[1] && assistantMatch[2]) {
    await respondAssistantCallback(
      cb,
      assistantMatch[1] as QuickActionCode,
      assistantMatch[2],
      deps,
    );
    return;
  }

  const parsed = REMINDER_CALLBACK.exec(cb.data);
  const action = parsed?.[1] ? ACTION_OF_CODE.get(parsed[1]) : undefined;
  const deliveryId = parsed?.[2];
  const member = action && deliveryId ? await deps.members.getContextByTelegram(cb.userId) : null;
  if (!action || !deliveryId || !member) {
    await bestEffort(deps.telegram.answerCallbackQuery(cb.id));
    return;
  }

  const now = new Date();
  const result = await deps.reminders.act({
    deliveryId,
    telegramUserId: cb.userId,
    action,
    now,
  });
  let view: ReminderActionView;
  let task: Task | undefined;
  if (!result.ok) {
    view = { result: 'not_found' };
  } else if (result.result === 'completed') {
    task = result.task;
    view = {
      result: 'completed',
      title: result.task.title,
      module: result.task.module,
      nextDueAt: result.next_task?.due_at ?? null,
    };
  } else if (result.result === 'snoozed') {
    view = { result: 'snoozed', until: result.until, ...(result.replayed && { replayed: true }) };
  } else {
    task = result.task;
    view = { result: 'stale', reason: result.reason };
  }

  const reply = reminderActionReply({
    view,
    intensity: member.member.persona_intensity,
    timezone: member.household.timezone,
    now: now.toISOString(),
  });
  await bestEffort(deps.telegram.answerCallbackQuery(cb.id, reply.text, reply.alert));
  // Concluída ou sem validade: os botões de ação saem, e só o link da tarefa fica.
  if (task && (view.result === 'completed' || view.result === 'stale')) {
    const link = taskLinkRow(deps.panelUrl, task);
    await bestEffort(
      deps.telegram.setKeyboard(cb.chatId, cb.messageId, link.length > 0 ? [link] : undefined),
    );
  }
}

async function respond(incoming: IncomingMessage, deps: TelegramDeps): Promise<void> {
  const { chatId, userId } = incoming;
  const send = (text: string, button?: { text: string; url: string }) =>
    deps.telegram.sendMessage(chatId, text, button && [[button]]);

  if (incoming.text === null) {
    if (await deps.members.getContextByTelegram(userId)) await send(NON_TEXT);
    return;
  }
  const text = cleanCommand(incoming.text);
  if (!text) return;

  const member = await deps.members.getContextByTelegram(userId);
  if (!member) {
    const code = LINK_START.exec(text)?.[1];
    if (!code) {
      await send(
        UNKNOWN_SENDER,
        deps.panelUrl ? { text: 'Abrir painel', url: deps.panelUrl } : undefined,
      );
      return;
    }
    const linked = await deps.members.linkTelegram({ code, telegramUserId: userId, chatId });
    if (!linked.ok) {
      await send(
        linked.error === 'telegram_already_linked'
          ? 'Este Telegram já está ligado a outra pessoa.'
          : LINK_FAILED,
      );
      return;
    }
    await send(
      [
        `Pronto, ${linked.member.display_name}! Seu Telegram está vinculado.`,
        '',
        'Cuido da sua 📅 Agenda pessoal (só você vê) e das 🏠 Tarefas da casa (dos dois).',
        'Antes de salvar qualquer coisa, sempre mostro um cartão para você confirmar com "sim".',
        '',
        'Experimente enviar:',
        '• "Me lembra de ir ao dentista quinta às 15h"',
        '• "Nova tarefa: lavar a louça amanhã às 20h"',
        '• "O que falta fazer?"',
        '',
        'Quer um guia rápido de 2 minutos? Envie "treino". Para ver tudo o que faço, envie "/ajuda".',
      ].join('\n'),
      deps.panelUrl ? { text: 'Abrir painel', url: deps.panelUrl } : undefined,
    );
    return;
  }

  if (PANEL_RE.test(text)) {
    if (deps.panelUrl) {
      await send('Aqui está o painel:', { text: 'Abrir painel', url: deps.panelUrl });
    } else {
      await send('O painel ainda não foi publicado. Por enquanto, converse comigo por aqui.');
    }
    return;
  }

  // "/start CODIGO" de quem já está vinculado vira o "/start" comum (ajuda).
  const message = LINK_START.test(text) ? '/start' : text;
  const r = await withTyping(deps.telegram, chatId, () =>
    deps.assistant.handle({
      member,
      text: message,
      key: `telegram:${chatId}:${incoming.messageId}`,
    }),
  );
  if (r.intent === 'help' && deps.panelUrl) {
    await send(r.reply, { text: 'Abrir painel', url: deps.panelUrl });
  } else {
    await sendAssistantReply(chatId, r, deps, actionKeyboard(r.actions));
  }
}
