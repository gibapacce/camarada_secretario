import { z } from 'zod';
import { DomainError, type DbClient } from './client.ts';
import type { PersonaIntensity } from './members.ts';
import type { Task, TaskModule } from './tasks.ts';

export type ReminderType = 'before_24h' | 'before' | 'due' | 'overdue';
export type ReminderOutcome = 'sent' | 'retry' | 'failed';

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
    ): Promise<{ ok: boolean; status?: string; error?: string }> {
      return (await db.call('finish_reminder', {
        p_id: id,
        p_outcome: outcome,
        p_error: error?.slice(0, 100),
        p_now: now?.toISOString(),
      })) as { ok: boolean; status?: string; error?: string };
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

    /** Limpeza diária: histórico de lembretes antigo e tarefas de treino abandonadas. */
    async cleanup(): Promise<{ reminders: number; tutorialTasks: number }> {
      const reminders = (await db.call('cleanup_reminders', {})) as number;
      const tutorialTasks = (await db.call('cleanup_tutorial_tasks', {})) as number;
      return { reminders, tutorialTasks };
    },
  };
}

export type ReminderService = ReturnType<typeof createReminderService>;
