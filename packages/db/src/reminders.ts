import { z } from 'zod';
import { DomainError, type DbClient } from './client.ts';
import type { PersonaIntensity } from './members.ts';
import type { Task, TaskModule } from './tasks.ts';

export type ReminderType = 'before_24h' | 'before' | 'due' | 'overdue';
export type ReminderOutcome = 'sent' | 'retry' | 'failed';
export type HealthAlertType = 'repeated_failures' | 'no_reminders_24h' | 'household_inactive';
export type SummaryType = 'daily' | 'weekly' | 'agenda';

export interface SummaryTodayItem {
  title: string;
  due_at: string;
  assignee_name: string | null;
}

export interface SummaryMemberCount {
  name: string;
  count: number;
}

export interface SummaryAgendaItem {
  title: string;
  due_at: string | null;
  is_overdue: boolean;
  location: string | null;
  preparation: string | null;
}

export interface SummaryJob {
  id: string;
  type: SummaryType;
  attempt: number;
  chat_id: number;
  intensity: PersonaIntensity;
  timezone: string;
  household_name: string;
  local_day: string;
  stats: {
    open: number;
    overdue: number;
    due_today: number;
    due_week: number;
    completed_week: number;
    today_items: SummaryTodayItem[];
    completed_by: SummaryMemberCount[];
    agenda_items: SummaryAgendaItem[];
  };
}

export interface SystemHealth {
  status: 'ok' | 'degraded';
  reminders: {
    last_sent_at: string | null;
    failed_last_24h: number;
    retrying_count: number;
    pending_overdue: number;
    stuck_sending: number;
  };
}

export interface TransientCleanupResult {
  assistant_state: number;
  telegram_link_codes: number;
  processed_messages: number;
  dry_run: boolean;
}

export interface OrphanPhotoCandidate {
  photo_id: string | null;
  storage_path: string;
  reason: 'soft_deleted' | 'storage_orphan';
}

export interface HealthAlert {
  id: string;
  alert_type: HealthAlertType;
  chat_id: number;
  intensity: PersonaIntensity;
  failed_count: number;
}

/** Lembrete reservado para envio. A chave define a variante de texto (retry = mesmo texto). */
export interface ReminderJob {
  id: string;
  type: ReminderType;
  key: string;
  attempt: number;
  scheduled_for: string;
  /** Momento desta tentativa de envio; "hoje"/"amanhã" no texto são relativos a ele. */
  attempted_at: string;
  /** Antecedência do aviso (só no tipo `before`). */
  offset_minutes: number | null;
  chat_id: number;
  intensity: PersonaIntensity;
  timezone: string;
  task: {
    id: string;
    title: string;
    due_at: string;
    module: TaskModule;
    shared: boolean;
    /** Só itens pessoais (Agenda) têm local e "levar/preparar". */
    location: string | null;
    preparation: string | null;
  };
}

const claimSchema = z.object({
  now: z.date().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const REMINDER_ACTIONS = ['complete', 'snooze_1h', 'snooze_tomorrow'] as const;
export type ReminderAction = (typeof REMINDER_ACTIONS)[number];

/** Resultado do toque em um botão do lembrete; `stale` = o lembrete já não vale. */
export type ReminderActionResult =
  | { ok: true; result: 'completed'; task: Task; next_task: Task | null }
  | {
      ok: true;
      result: 'snoozed';
      action: ReminderAction;
      until: string;
      task: Task;
      replayed?: true;
    }
  | { ok: true; result: 'stale'; reason: 'completed' | 'cancelled' | 'changed'; task: Task }
  | { ok: false; error: string };

const actionSchema = z.object({
  deliveryId: z.uuid(),
  telegramUserId: z.number().int().positive(),
  action: z.enum(REMINDER_ACTIONS),
  now: z.date().optional(),
});

export function createReminderService(db: DbClient) {
  return {
    /** Gera os lembretes devidos, cancela os que perderam a validade e reserva um lote. */
    async claim(options: z.input<typeof claimSchema> = {}): Promise<ReminderJob[]> {
      const parsed = claimSchema.safeParse(options);
      if (!parsed.success) {
        throw new DomainError('invalid_input', z.prettifyError(parsed.error));
      }
      const result = await db.call('claim_reminders', {
        p_now: parsed.data.now?.toISOString(),
        p_limit: parsed.data.limit,
      });
      return (result ?? []) as ReminderJob[];
    },

    async finish(
      id: string,
      outcome: ReminderOutcome,
      error?: string,
      now?: Date,
      options?: { attempt?: number; retryAfterSeconds?: number },
    ): Promise<{ ok: boolean; status?: string; next_attempt_at?: string; error?: string }> {
      return (await db.call('finish_reminder', {
        p_id: id,
        p_outcome: outcome,
        p_error: error?.slice(0, 100),
        p_now: now?.toISOString(),
        ...(options?.attempt !== undefined && { p_attempt: options.attempt }),
        ...(options?.retryAfterSeconds !== undefined && {
          p_retry_after_seconds: options.retryAfterSeconds,
        }),
      })) as { ok: boolean; status?: string; next_attempt_at?: string; error?: string };
    },

    /** Botão do lembrete: concluir ou adiar o aviso. Só a pessoa que recebeu o aviso pode agir. */
    async act(input: z.input<typeof actionSchema>): Promise<ReminderActionResult> {
      const parsed = actionSchema.safeParse(input);
      if (!parsed.success) {
        throw new DomainError('invalid_input', z.prettifyError(parsed.error));
      }
      return (await db.call('reminder_action', {
        p_delivery_id: parsed.data.deliveryId,
        p_telegram_user_id: parsed.data.telegramUserId,
        p_action: parsed.data.action,
        p_now: parsed.data.now?.toISOString(),
      })) as ReminderActionResult;
    },

    /** Estado agregado de saúde dos lembretes para /api/health (sem dados pessoais). */
    async health(now?: Date): Promise<SystemHealth> {
      return (await db.call('system_health', {
        ...(now && { p_now: now.toISOString() }),
      })) as SystemHealth;
    },

    /** Reserva alertas de saúde e inatividade pendentes (deduplicados por casa/tipo/dia). */
    async claimHealthAlerts(now?: Date): Promise<HealthAlert[]> {
      const result = await db.call('claim_health_alerts', {
        ...(now && { p_now: now.toISOString() }),
      });
      return (result ?? []) as HealthAlert[];
    },

    /** Gera e reserva os resumos automáticos (diário e semanal) devidos agora. */
    async claimSummaries(options: z.input<typeof claimSchema> = {}): Promise<SummaryJob[]> {
      const parsed = claimSchema.safeParse(options);
      if (!parsed.success) {
        throw new DomainError('invalid_input', z.prettifyError(parsed.error));
      }
      const result = await db.call('claim_summaries', {
        p_now: parsed.data.now?.toISOString(),
        p_limit: parsed.data.limit,
      });
      return (result ?? []) as SummaryJob[];
    },

    async finishSummary(
      id: string,
      outcome: ReminderOutcome,
      error?: string,
      now?: Date,
      options?: { attempt?: number; retryAfterSeconds?: number },
    ): Promise<{ ok: boolean; status?: string; next_attempt_at?: string; error?: string }> {
      return (await db.call('finish_summary', {
        p_id: id,
        p_outcome: outcome,
        p_error: error?.slice(0, 100),
        p_now: now?.toISOString(),
        ...(options?.attempt !== undefined && { p_attempt: options.attempt }),
        ...(options?.retryAfterSeconds !== undefined && {
          p_retry_after_seconds: options.retryAfterSeconds,
        }),
      })) as { ok: boolean; status?: string; next_attempt_at?: string; error?: string };
    },

    /** Limpeza diária: histórico de lembretes, tarefas de treino, alertas e resumos antigos. */
    async cleanup(now?: Date): Promise<{
      reminders: number;
      tutorialTasks: number;
      healthAlerts: number;
      summaries: number;
    }> {
      const reminders = (await db.call('cleanup_reminders', {})) as number;
      const tutorialTasks = (await db.call('cleanup_tutorial_tasks', {})) as number;
      const healthAlerts = (await db.call('cleanup_health_alerts', {
        ...(now && { p_now: now.toISOString() }),
      })) as number;
      const summaries = (await db.call('cleanup_summaries', {
        ...(now && { p_now: now.toISOString() }),
      })) as number;
      return { reminders, tutorialTasks, healthAlerts, summaries };
    },

    /** Limpa (ou simula) dados transitórios vencidos em lotes: estado da conversa, códigos e idempotência. */
    async cleanupTransient(
      options: { now?: Date; retentionDays?: number; limit?: number; dryRun?: boolean } = {},
    ): Promise<TransientCleanupResult> {
      return (await db.call('cleanup_transient_data', {
        ...(options.now && { p_now: options.now.toISOString() }),
        ...(options.retentionDays !== undefined && { p_retention_days: options.retentionDays }),
        ...(options.limit !== undefined && { p_limit: options.limit }),
        ...(options.dryRun !== undefined && { p_dry_run: options.dryRun }),
      })) as TransientCleanupResult;
    },

    /** Lista lote de fotos órfãs elegíveis para remoção do bucket. */
    async listOrphanPhotos(
      options: { now?: Date; retentionDays?: number; limit?: number } = {},
    ): Promise<OrphanPhotoCandidate[]> {
      const result = await db.call('list_orphan_photos', {
        ...(options.now && { p_now: options.now.toISOString() }),
        ...(options.retentionDays !== undefined && { p_retention_days: options.retentionDays }),
        ...(options.limit !== undefined && { p_limit: options.limit }),
      });
      return (result ?? []) as OrphanPhotoCandidate[];
    },

    /** Marca fotos removidas logicamente como já limpas no bucket. */
    async markPhotosCleaned(photoIds: string[], now?: Date): Promise<number> {
      if (photoIds.length === 0) return 0;
      return (await db.call('mark_photos_cleaned', {
        p_photo_ids: photoIds,
        ...(now && { p_now: now.toISOString() }),
      })) as number;
    },
  };
}

export type ReminderService = ReturnType<typeof createReminderService>;
