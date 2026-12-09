import {
  GEMINI_BUDGET_MS,
  GEMINI_MODELS,
  GROQ_BUDGET_MS,
  GROQ_MODELS,
  createAssistant,
  createGeminiModel,
  createGroqModel,
  createModelChain,
  createWorkersAiModel,
  type AiBinding,
} from '@camarada/assistant';
import {
  PostgrestDbClient,
  createAssistantStateStore,
  createMemberService,
  createPhotoService,
  createReminderService,
  createTaskService,
} from '@camarada/db';
import { handleApi, type ApiDeps } from './api.ts';
import { getTokenVerifier } from './auth.ts';
import { runDailyCleanup, runHealthAlerts, runReminders, runSummaries } from './reminders.ts';
import { SupabaseStorage } from './storage.ts';
import { createTelegramClient, handleTelegramWebhook, type TelegramDeps } from './telegram.ts';

export interface Env {
  ASSETS: Fetcher;
  APP_ENV: string;
  SUPABASE_URL?: string;
  SUPABASE_SECRET_KEY?: string;
  PHOTO_MAX_BYTES?: string;
  /** Modo simulação da limpeza diária de fotos órfãs e dados transitórios (padrão: "true"). */
  CLEANUP_DRY_RUN?: string;
  /** Telegram (segredos via `wrangler secret put`). Sem eles o webhook responde 503. */
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  /** Nome público do bot (sem @), usado no link "t.me/<bot>?start=<código>". */
  TELEGRAM_BOT_USERNAME?: string;
  /** Endereço público do painel (https://...), enviado pelo bot no comando /painel. */
  PANEL_URL?: string;
  /** Workers AI (opcional): sem o binding, o assistente funciona só com regras. */
  AI?: AiBinding;
  /**
   * Chave da API da Groq (segredo, opcional). Com ela a Groq é a IA principal (rápida e fora da
   * fila do Google); Gemini e Workers AI ficam de reserva.
   */
  GROQ_API_KEY?: string;
  /**
   * Chave da API do Gemini (segredo, opcional). Reserva da Groq (ou principal se GROQ_API_KEY não
   * estiver configurada). No plano gratuito o Google pode usar as mensagens para melhorar produtos.
   */
  GEMINI_API_KEY?: string;
}

const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

/** Sem SUPABASE_URL/SUPABASE_SECRET_KEY a API responde 503 (exceto /api/health). */
export function buildDeps(env: Env): ApiDeps | null {
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
    return null;
  }
  const db = new PostgrestDbClient({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SECRET_KEY });
  const maxPhotoBytes = Number(env.PHOTO_MAX_BYTES);
  const tasks = createTaskService(db);
  const members = createMemberService(db);
  // Ordem da cadeia: Groq (rápida) → Gemini (leves) → Workers AI (Gemma 4).
  const groqKey = env.GROQ_API_KEY;
  const groq = groqKey
    ? createModelChain(
        GROQ_MODELS.map((model) => createGroqModel({ apiKey: groqKey, model })),
        { budgetMs: GROQ_BUDGET_MS },
      )
    : null;
  const geminiKey = env.GEMINI_API_KEY;
  const gemini = geminiKey
    ? createModelChain(
        GEMINI_MODELS.map((model) => createGeminiModel({ apiKey: geminiKey, model })),
        { budgetMs: GEMINI_BUDGET_MS },
      )
    : null;
  return {
    tasks,
    members,
    photos: createPhotoService(db),
    reminders: createReminderService(db),
    storage: new SupabaseStorage({
      url: env.SUPABASE_URL,
      serviceKey: env.SUPABASE_SECRET_KEY,
      bucket: 'task-photos',
    }),
    assistant: createAssistant({
      tasks,
      members,
      state: createAssistantStateStore(db),
      model: createModelChain([
        ...(groq ? [groq] : []),
        ...(gemini ? [gemini] : []),
        ...(env.AI ? [createWorkersAiModel({ binding: env.AI })] : []),
      ]),
    }),
    verifyToken: getTokenVerifier(env.SUPABASE_URL),
    ...(Number.isInteger(maxPhotoBytes) && maxPhotoBytes > 0 && { maxPhotoBytes }),
    ...(env.TELEGRAM_BOT_USERNAME &&
      BOT_USERNAME_RE.test(env.TELEGRAM_BOT_USERNAME) && {
        telegramBotUsername: env.TELEGRAM_BOT_USERNAME,
      }),
  };
}

export function buildTelegramDeps(env: Env, api: ApiDeps | null): TelegramDeps | null {
  if (
    !api ||
    !env.SUPABASE_URL ||
    !env.SUPABASE_SECRET_KEY ||
    !env.TELEGRAM_BOT_TOKEN ||
    !env.TELEGRAM_WEBHOOK_SECRET
  ) {
    return null;
  }
  return {
    members: api.members,
    assistant: api.assistant,
    reminders: createReminderService(
      new PostgrestDbClient({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SECRET_KEY }),
    ),
    telegram: createTelegramClient({ token: env.TELEGRAM_BOT_TOKEN }),
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
    ...(env.PANEL_URL?.startsWith('https://') && { panelUrl: env.PANEL_URL }),
  };
}

/** Cron diário de limpeza (06:00 UTC = 03:00 em São Paulo); o outro Cron envia os lembretes. */
export const CLEANUP_CRON = '0 6 * * *';

/** Execução do Cron. Sem banco não faz nada; sem o token do bot só faz a limpeza. */
export async function runScheduled(cron: string, env: Env, now?: Date): Promise<void> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
    console.warn('cron_not_configured');
    return;
  }
  const reminders = createReminderService(
    new PostgrestDbClient({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SECRET_KEY }),
  );
  if (cron === CLEANUP_CRON) {
    const storage = new SupabaseStorage({
      url: env.SUPABASE_URL,
      serviceKey: env.SUPABASE_SECRET_KEY,
      bucket: 'task-photos',
    });
    const dryRun = env.CLEANUP_DRY_RUN !== 'false';
    console.warn('cleanup', await runDailyCleanup({ reminders, storage, dryRun }, now));
    return;
  }
  if (!env.TELEGRAM_BOT_TOKEN) {
    return;
  }
  const reminderDeps = {
    reminders,
    telegram: createTelegramClient({ token: env.TELEGRAM_BOT_TOKEN }),
    ...(env.PANEL_URL?.startsWith('https://') && { panelUrl: env.PANEL_URL }),
  };
  const result = await runReminders(reminderDeps, now);
  if (result.sent + result.retry + result.failed > 0) {
    console.warn('reminders', result);
  }
  const summaries = await runSummaries(reminderDeps, now);
  if (summaries.sent + summaries.retry + summaries.failed > 0) {
    console.warn('summaries', summaries);
  }
  const alerts = await runHealthAlerts(reminderDeps, now);
  if (alerts.sent + alerts.failed > 0) {
    console.warn('health_alerts', alerts);
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return handleApi(request, buildDeps(env));
    }
    if (pathname === '/telegram/webhook') {
      return handleTelegramWebhook(request, buildTelegramDeps(env, buildDeps(env)));
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(controller.cron, env));
  },
} satisfies ExportedHandler<Env>;
