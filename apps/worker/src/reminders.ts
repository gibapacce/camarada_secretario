import { agendaDayHtmlMessages } from '@camarada/assistant';
import type { ReminderJob, ReminderOutcome, ReminderService, SummaryJob } from '@camarada/db';
import { healthAlertMessage, reminderMessage, summaryMessage } from '@camarada/persona';
import type { PhotoStorage } from './storage.ts';
import {
  TelegramSendError,
  reminderActionRow,
  taskLinkRow,
  type InlineKeyboard,
  type TelegramPort,
} from './telegram.ts';

export interface ReminderDeps {
  reminders: ReminderService;
  telegram: TelegramPort;
  /** Com o endereço do painel, o lembrete leva um botão para abrir a tarefa. */
  panelUrl?: string;
}

export interface ReminderRunResult {
  sent: number;
  retry: number;
  failed: number;
}

// Lote pequeno por execução: o Cron roda a cada 5 minutos e o resto fica para a próxima.
const BATCH = 20;

/** 400/403: chat inexistente ou bot bloqueado; tentar de novo não adianta. */
function outcomeOf(error: unknown): ReminderOutcome {
  if (error instanceof TelegramSendError && (error.status === 400 || error.status === 403)) {
    return 'failed';
  }
  return 'retry';
}

function textOf(job: ReminderJob): string {
  return reminderMessage({
    type: job.type,
    intensity: job.intensity,
    title: job.task.title,
    dueAt: job.task.due_at,
    timezone: job.timezone,
  });
}

export async function runReminders(deps: ReminderDeps, now?: Date): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { sent: 0, retry: 0, failed: 0 };
  const jobs = await deps.reminders.claim({ limit: BATCH, ...(now && { now }) });
  for (const job of jobs) {
    let outcome: ReminderOutcome = 'sent';
    let error: string | undefined;
    let retryAfterSeconds: number | undefined;
    try {
      const link = taskLinkRow(deps.panelUrl, job.task);
      const keyboard = [reminderActionRow(job.id), ...(link.length > 0 ? [link] : [])];
      await deps.telegram.sendMessage(job.chat_id, textOf(job), keyboard);
    } catch (e) {
      outcome = outcomeOf(e);
      error = e instanceof TelegramSendError ? `telegram_${e.status}` : 'send_error';
      if (e instanceof TelegramSendError && e.retryAfterSeconds !== undefined) {
        retryAfterSeconds = e.retryAfterSeconds;
      }
    }
    result[outcome] += 1;
    try {
      await deps.reminders.finish(job.id, outcome, error, now, {
        attempt: job.attempt,
        ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
      });
    } catch {
      // Sem registrar o resultado, a reserva vence em 10 minutos e o lembrete volta (pode repetir).
      console.error('reminder_finish_failed');
    }
  }
  return result;
}

export interface HealthAlertRunResult {
  sent: number;
  failed: number;
}

/** Verifica alertas operacionais (falhas repetidas, 24 h sem lembretes, casa inativa) e avisa o dono. */
export async function runHealthAlerts(
  deps: ReminderDeps,
  now?: Date,
): Promise<HealthAlertRunResult> {
  const result: HealthAlertRunResult = { sent: 0, failed: 0 };
  const alerts = await deps.reminders.claimHealthAlerts(now);
  for (const alert of alerts) {
    try {
      const text = healthAlertMessage({
        type: alert.alert_type,
        intensity: alert.intensity,
        failedCount: alert.failed_count,
      });
      await deps.telegram.sendMessage(alert.chat_id, text);
      result.sent += 1;
    } catch {
      result.failed += 1;
      console.error('health_alert_send_failed');
    }
  }
  return result;
}

function summaryTextOf(job: SummaryJob): string {
  return summaryMessage({
    type: job.type === 'weekly' ? 'weekly' : 'daily',
    intensity: job.intensity,
    timezone: job.timezone,
    stats: {
      open: job.stats.open,
      overdue: job.stats.overdue,
      dueToday: job.stats.due_today,
      dueWeek: job.stats.due_week,
      completedWeek: job.stats.completed_week,
      todayItems: job.stats.today_items.map((item) => ({
        title: item.title,
        dueAt: item.due_at,
        assigneeName: item.assignee_name,
      })),
      completedBy: job.stats.completed_by,
    },
  });
}

/** Envia os resumos automáticos (diário, semanal e agenda pessoal do dia) devidos agora. */
export async function runSummaries(deps: ReminderDeps, now?: Date): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { sent: 0, retry: 0, failed: 0 };
  const jobs = await deps.reminders.claimSummaries({ limit: BATCH, ...(now && { now }) });
  for (const job of jobs) {
    let outcome: ReminderOutcome = 'sent';
    let error: string | undefined;
    let retryAfterSeconds: number | undefined;
    try {
      if (job.type === 'agenda') {
        const messages = agendaDayHtmlMessages({
          today: job.local_day,
          tz: job.timezone,
          items: job.stats.agenda_items,
        });
        const keyboard: InlineKeyboard | undefined = deps.panelUrl
          ? [[{ text: 'Abrir agenda', url: `${deps.panelUrl}/agenda` }]]
          : undefined;
        for (let i = 0; i < messages.length; i++) {
          const chunk = messages[i];
          if (!chunk) continue;
          const isLast = i === messages.length - 1;
          await deps.telegram.sendMessage(job.chat_id, chunk, isLast ? keyboard : undefined, {
            parseMode: 'HTML',
          });
        }
      } else {
        const keyboard: InlineKeyboard | undefined = deps.panelUrl
          ? [[{ text: 'Abrir painel', url: deps.panelUrl }]]
          : undefined;
        await deps.telegram.sendMessage(job.chat_id, summaryTextOf(job), keyboard);
      }
    } catch (e) {
      outcome = outcomeOf(e);
      error = e instanceof TelegramSendError ? `telegram_${e.status}` : 'send_error';
      if (e instanceof TelegramSendError && e.retryAfterSeconds !== undefined) {
        retryAfterSeconds = e.retryAfterSeconds;
      }
    }
    result[outcome] += 1;
    try {
      await deps.reminders.finishSummary(job.id, outcome, error, now, {
        attempt: job.attempt,
        ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
      });
    } catch {
      console.error('summary_finish_failed');
    }
  }
  return result;
}

export const TRANSIENT_RETENTION_DAYS = 30;
export const PHOTO_RETENTION_DAYS = 7;
export const TRANSIENT_CLEANUP_BATCH = 200;
export const PHOTO_CLEANUP_BATCH = 50;
const STORAGE_REMOVE_CHUNK = 20;

export interface DailyCleanupDeps {
  reminders: ReminderService;
  storage?: PhotoStorage;
  /** Em modo simulação (`true`), apenas conta os registros e fotos órfãs sem removê-los. */
  dryRun?: boolean;
  transientRetentionDays?: number;
  photoRetentionDays?: number;
  transientBatchLimit?: number;
  photoBatchLimit?: number;
}

export interface DailyCleanupResult {
  reminders: number;
  tutorialTasks: number;
  healthAlerts: number;
  summaries: number;
  dryRun: boolean;
  transient: {
    assistantState: number;
    telegramLinkCodes: number;
    processedMessages: number;
  };
  orphanPhotos: {
    found: number;
    removed: number;
    marked: number;
    failed: number;
  };
}

export async function runDailyCleanup(
  deps: DailyCleanupDeps,
  now?: Date,
): Promise<DailyCleanupResult> {
  const dryRun = deps.dryRun ?? true;
  const base = await deps.reminders.cleanup(now);
  const transient = await deps.reminders.cleanupTransient({
    ...(now && { now }),
    retentionDays: deps.transientRetentionDays ?? TRANSIENT_RETENTION_DAYS,
    limit: deps.transientBatchLimit ?? TRANSIENT_CLEANUP_BATCH,
    dryRun,
  });
  const candidates = await deps.reminders.listOrphanPhotos({
    ...(now && { now }),
    retentionDays: deps.photoRetentionDays ?? PHOTO_RETENTION_DAYS,
    limit: deps.photoBatchLimit ?? PHOTO_CLEANUP_BATCH,
  });

  const orphanPhotos = { found: candidates.length, removed: 0, marked: 0, failed: 0 };
  if (!dryRun && deps.storage && candidates.length > 0) {
    for (let i = 0; i < candidates.length; i += STORAGE_REMOVE_CHUNK) {
      const chunk = candidates.slice(i, i + STORAGE_REMOVE_CHUNK);
      try {
        await deps.storage.remove(chunk.map((c) => c.storage_path));
        orphanPhotos.removed += chunk.length;
      } catch {
        orphanPhotos.failed += chunk.length;
        console.error('orphan_photo_remove_failed');
        continue;
      }
      const ids = chunk.map((c) => c.photo_id).filter((id): id is string => id !== null);
      if (ids.length > 0) {
        try {
          orphanPhotos.marked += await deps.reminders.markPhotosCleaned(ids, now);
        } catch {
          console.error('orphan_photo_mark_failed');
        }
      }
    }
  }

  return {
    ...base,
    dryRun,
    transient: {
      assistantState: transient.assistant_state,
      telegramLinkCodes: transient.telegram_link_codes,
      processedMessages: transient.processed_messages,
    },
    orphanPhotos,
  };
}
