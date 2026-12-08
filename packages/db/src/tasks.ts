import { z } from 'zod';
import { DomainError, type DbClient } from './client.ts';
import type { TaskPhoto } from './photos.ts';

export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type TaskPriority = 'low' | 'normal' | 'high';
/** `home`: tarefa da casa; `personal`: item privado do dono (`owner_member_id`). */
export type TaskModule = 'home' | 'personal';
/** `default`: avisos das Preferências da pessoa; `custom`: só os avisos escolhidos no item. */
export type ReminderMode = 'default' | 'custom';
export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly';
export type RecurrenceScope = 'this' | 'following';

export interface RecurrenceRule {
  id: string;
  frequency: RecurrenceFrequency;
  interval_count: number;
  by_weekday: number[];
  day_of_month: number | null;
  local_time: string;
  starts_on: string;
  next_occurrence_at: string | null;
  is_active: boolean;
}

export interface Task {
  id: string;
  household_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  effort: number | null;
  is_tutorial: boolean;
  module: TaskModule;
  owner_member_id: string | null;
  category: string | null;
  room: string | null;
  location: string | null;
  preparation: string | null;
  assigned_to_member_id: string | null;
  created_by_member_id: string | null;
  due_at: string | null;
  remind_before_minutes: number[];
  reminder_mode: ReminderMode;
  remind_at_due: boolean;
  recurrence_rule_id: string | null;
  completed_by_member_id: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  is_overdue: boolean;
  photo_count: number;
}

export interface TaskEvent {
  id: string;
  task_id: string;
  actor_member_id: string | null;
  event_type: 'created' | 'updated' | 'completed' | 'reopened' | 'cancelled' | 'undone';
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  undoes_event_id: string | null;
  created_at: string;
}

/** Resultado estruturado consumido pela persona: {ok, event | error, dados}. */
export type TaskResult =
  | {
      ok: true;
      event: string;
      task: Task;
      recurrence?: RecurrenceRule | null;
      next_task?: Task | null;
      changes?: Record<string, unknown>;
      replayed?: boolean;
      [extra: string]: unknown;
    }
  | { ok: false; error: string; task?: Task; replayed?: boolean };

export interface TaskListResult {
  ok: true;
  view: TaskView;
  tasks: Task[];
  has_more?: boolean;
}

/** Totais da casa; `completed_by` mapeia o ID da pessoa ao número de conclusões na semana. */
export interface TaskCounts {
  ok: true;
  open: number;
  overdue: number;
  due_week: number;
  completed_week: number;
  completed_by: Record<string, number>;
}

export interface TaskDetailsResult {
  ok: boolean;
  error?: string;
  task?: Task;
  recurrence?: RecurrenceRule | null;
  events?: TaskEvent[];
  photos?: TaskPhoto[];
}

const id = z.uuid();
const optionalText = (max: number) => z.string().trim().max(max).optional();
const nullableText = (max: number) => z.string().trim().max(max).nullable();
const isoDateTime = z.iso.datetime({ offset: true });
const idempotencyKey = z
  .string()
  .regex(/^(telegram|web|system):\S{1,200}$/)
  .optional();

const actorScope = { householdId: id, actorMemberId: id, idempotencyKey };

/** Até 3 antecedências distintas, de 5 minutos a 7 dias antes do prazo. */
export const remindBefore = z
  .array(z.number().int().min(5).max(10080))
  .max(3)
  .refine((a) => new Set(a).size === a.length, 'antecedências repetidas');

export const recurrenceSchema = z
  .object({
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    interval: z.number().int().min(1).max(12).optional(),
    byWeekday: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    startsOn: z.iso.date().optional(),
  })
  .refine((r) => r.frequency !== 'weekly' || r.byWeekday, 'weekly exige byWeekday')
  .refine((r) => r.frequency !== 'monthly' || r.dayOfMonth, 'monthly exige dayOfMonth');

export const createTaskSchema = z
  .object({
    ...actorScope,
    title: z.string().trim().min(1).max(200),
    description: optionalText(2000),
    assignedToMemberId: id.nullable().optional(),
    dueAt: isoDateTime.optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
    effort: z.number().int().min(1).max(3).optional(),
    category: optionalText(40),
    room: optionalText(40),
    location: optionalText(200),
    preparation: optionalText(500),
    isTutorial: z.boolean().optional(),
    recurrence: recurrenceSchema.optional(),
    module: z.enum(['home', 'personal']).optional(),
    remindBeforeMinutes: remindBefore.optional(),
    reminderMode: z.enum(['default', 'custom']).optional(),
    remindAtDue: z.boolean().optional(),
  })
  .refine((t) => !(t.dueAt && t.recurrence), 'use dueAt ou recurrence, não ambos')
  .refine(
    (t) => t.module !== 'personal' || (!t.assignedToMemberId && !t.isTutorial),
    'item pessoal não tem responsável nem é de treino',
  );

/** Máximo de itens gravados de uma vez (vários pedidos numa mesma mensagem). */
export const MAX_BATCH = 10;

export const createTasksSchema = z.object({
  ...actorScope,
  items: z
    .array(
      z
        .object({
          title: z.string().trim().min(1).max(200),
          assignedToMemberId: id.nullable().optional(),
          dueAt: isoDateTime.optional(),
          priority: z.enum(['low', 'normal', 'high']).optional(),
          module: z.enum(['home', 'personal']).optional(),
          remindBeforeMinutes: remindBefore.optional(),
          reminderMode: z.enum(['default', 'custom']).optional(),
          remindAtDue: z.boolean().optional(),
        })
        .refine(
          (t) => t.module !== 'personal' || !t.assignedToMemberId,
          'item pessoal não tem responsável',
        ),
    )
    .min(1)
    .max(MAX_BATCH),
});

/** Resultado de `createTasks`: o lote inteiro foi gravado, ou nada. */
export type TaskBatchResult =
  | { ok: true; event: 'tasks_created'; batch_id: string; tasks: Task[]; replayed?: boolean }
  | { ok: false; error: string; replayed?: boolean };

const taskActionSchema = z.object({ ...actorScope, taskId: id });

export const updateTaskSchema = z
  .object({
    ...actorScope,
    taskId: id,
    changes: z
      .object({
        title: z.string().trim().min(1).max(200),
        description: nullableText(2000),
        assignedToMemberId: id.nullable(),
        dueAt: isoDateTime.nullable(),
        priority: z.enum(['low', 'normal', 'high']),
        effort: z.number().int().min(1).max(3).nullable(),
        category: nullableText(40),
        room: nullableText(40),
        location: nullableText(200),
        preparation: nullableText(500),
        remindBeforeMinutes: remindBefore,
        reminderMode: z.enum(['default', 'custom']),
        remindAtDue: z.boolean(),
      })
      .partial()
      .strict(),
    recurrence: recurrenceSchema.optional(),
    recurrenceScope: z.enum(['this', 'following']).optional(),
    stopRecurrence: z.boolean().optional(),
  })
  .refine(
    (t) => !(t.recurrence && t.stopRecurrence),
    'use recurrence ou stopRecurrence, não ambos',
  );

export const TASK_VIEWS = ['open', 'overdue', 'due', 'completed', 'all'] as const;
export type TaskView = (typeof TASK_VIEWS)[number];
export const TASK_SORTS = ['due', 'priority', 'recent'] as const;
export type TaskSort = (typeof TASK_SORTS)[number];

export const listTasksSchema = z
  .object({
    householdId: id,
    view: z.enum(TASK_VIEWS).default('open'),
    assignedToMemberId: id.optional(),
    onlyShared: z.boolean().optional(),
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
    includeTutorial: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).max(10_000).optional(),
    search: z.string().trim().max(100).optional(),
    room: z.string().trim().max(40).optional(),
    category: z.string().trim().max(40).optional(),
    sort: z.enum(TASK_SORTS).optional(),
    module: z.enum(['home', 'personal']).optional(),
    viewerMemberId: id.optional(),
  })
  .refine(
    (t) => t.module !== 'personal' || t.viewerMemberId,
    'módulo pessoal exige viewerMemberId',
  );

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new DomainError('invalid_input', z.prettifyError(result.error));
  }
  return result.data;
}

const CHANGE_COLUMNS = {
  title: 'title',
  description: 'description',
  assignedToMemberId: 'assigned_to_member_id',
  dueAt: 'due_at',
  priority: 'priority',
  effort: 'effort',
  category: 'category',
  room: 'room',
  location: 'location',
  preparation: 'preparation',
  remindBeforeMinutes: 'remind_before_minutes',
  reminderMode: 'reminder_mode',
  remindAtDue: 'remind_at_due',
} as const;

/** Serviço de tarefas: valida a entrada e delega às funções transacionais do banco. */
export function createTaskService(db: DbClient) {
  const call = async <T>(fn: Parameters<DbClient['call']>[0], args: Record<string, unknown>) =>
    (await db.call(fn, args)) as T;

  return {
    async createTask(input: z.input<typeof createTaskSchema>): Promise<TaskResult> {
      const t = parse(createTaskSchema, input);
      return call('create_task', {
        p_household_id: t.householdId,
        p_actor_member_id: t.actorMemberId,
        p_title: t.title,
        p_description: t.description,
        p_assigned_to_member_id: t.assignedToMemberId,
        p_due_at: t.dueAt,
        p_priority: t.priority,
        p_effort: t.effort,
        p_category: t.category,
        p_room: t.room,
        p_is_tutorial: t.isTutorial,
        p_recurrence: t.recurrence && {
          frequency: t.recurrence.frequency,
          interval: t.recurrence.interval,
          by_weekday: t.recurrence.byWeekday,
          day_of_month: t.recurrence.dayOfMonth,
          local_time: t.recurrence.localTime,
          starts_on: t.recurrence.startsOn,
        },
        p_idempotency_key: t.idempotencyKey,
        p_module: t.module,
        p_remind_before_minutes: t.remindBeforeMinutes,
        p_location: t.location,
        p_preparation: t.preparation,
        p_reminder_mode: t.reminderMode,
        p_remind_at_due: t.remindAtDue,
      });
    },

    /** Grava vários itens numa transação só; "desfazer" depois cancela o lote inteiro. */
    async createTasks(input: z.input<typeof createTasksSchema>): Promise<TaskBatchResult> {
      const t = parse(createTasksSchema, input);
      return call('create_tasks', {
        p_household_id: t.householdId,
        p_actor_member_id: t.actorMemberId,
        p_items: t.items.map((i) => ({
          title: i.title,
          assigned_to_member_id: i.assignedToMemberId ?? null,
          due_at: i.dueAt ?? null,
          priority: i.priority ?? 'normal',
          module: i.module ?? 'home',
          remind_before_minutes: i.remindBeforeMinutes ?? null,
          reminder_mode: i.reminderMode ?? null,
          remind_at_due: i.remindAtDue ?? null,
        })),
        p_idempotency_key: t.idempotencyKey,
      });
    },

    async completeTask(input: z.input<typeof taskActionSchema>): Promise<TaskResult> {
      const t = parse(taskActionSchema, input);
      return call('complete_task', taskActionArgs(t));
    },

    async reopenTask(input: z.input<typeof taskActionSchema>): Promise<TaskResult> {
      const t = parse(taskActionSchema, input);
      return call('reopen_task', taskActionArgs(t));
    },

    async cancelTask(
      input: z.input<typeof taskActionSchema> & { stopRecurrence?: boolean },
    ): Promise<TaskResult> {
      const t = parse(taskActionSchema.extend({ stopRecurrence: z.boolean().optional() }), input);
      return call('cancel_task', { ...taskActionArgs(t), p_stop_recurrence: t.stopRecurrence });
    },

    async updateTask(input: z.input<typeof updateTaskSchema>): Promise<TaskResult> {
      const t = parse(updateTaskSchema, input);
      const changes: Record<string, unknown> = {};
      for (const [key, column] of Object.entries(CHANGE_COLUMNS)) {
        if (key in t.changes) {
          changes[column] = t.changes[key as keyof typeof t.changes];
        }
      }
      return call('update_task', {
        ...taskActionArgs(t),
        p_changes: changes,
        ...(t.recurrence && {
          p_recurrence: {
            frequency: t.recurrence.frequency,
            interval: t.recurrence.interval,
            by_weekday: t.recurrence.byWeekday,
            day_of_month: t.recurrence.dayOfMonth,
            local_time: t.recurrence.localTime,
            starts_on: t.recurrence.startsOn,
          },
        }),
        ...(t.recurrenceScope && { p_recurrence_scope: t.recurrenceScope }),
        ...(t.stopRecurrence !== undefined && { p_stop_recurrence: t.stopRecurrence }),
      });
    },

    async undoLastAction(
      input: z.input<z.ZodObject<typeof actorScope>> & {
        windowMinutes?: number;
        taskId?: string;
        batchId?: string;
        expectedUpdatedAt?: string;
      },
    ): Promise<TaskResult> {
      const t = parse(
        z.object({
          ...actorScope,
          windowMinutes: z.number().int().min(1).max(60).optional(),
          taskId: id.optional(),
          batchId: id.optional(),
          expectedUpdatedAt: isoDateTime.optional(),
        }),
        input,
      );
      return call('undo_last_action', {
        p_household_id: t.householdId,
        p_actor_member_id: t.actorMemberId,
        p_window_minutes: t.windowMinutes,
        p_idempotency_key: t.idempotencyKey,
        p_task_id: t.taskId,
        p_batch_id: t.batchId,
        p_expected_updated_at: t.expectedUpdatedAt,
      });
    },

    async listTasks(input: z.input<typeof listTasksSchema>): Promise<TaskListResult> {
      const t = parse(listTasksSchema, input);
      return call('list_tasks', {
        p_household_id: t.householdId,
        p_view: t.view,
        p_assigned_to_member_id: t.assignedToMemberId,
        p_only_shared: t.onlyShared,
        p_from: t.from,
        p_to: t.to,
        p_include_tutorial: t.includeTutorial,
        p_limit: t.limit,
        p_module: t.module,
        p_viewer_member_id: t.viewerMemberId,
        p_offset: t.offset,
        p_search: t.search,
        p_room: t.room,
        p_category: t.category,
        p_sort: t.sort,
      });
    },

    /** Totais agregados da casa (sem itens pessoais ou de treino), no fuso da casa. */
    async taskCounts(input: { householdId: string; now?: string }): Promise<TaskCounts> {
      const t = parse(z.object({ householdId: id, now: isoDateTime.optional() }), input);
      return call('task_counts', { p_household_id: t.householdId, p_now: t.now });
    },

    /** Itens pessoais só aparecem quando `viewerMemberId` é o dono. */
    async getTask(input: {
      householdId: string;
      taskId: string;
      viewerMemberId?: string;
    }): Promise<TaskDetailsResult> {
      const t = parse(
        z.object({ householdId: id, taskId: id, viewerMemberId: id.optional() }),
        input,
      );
      return call('get_task', {
        p_household_id: t.householdId,
        p_task_id: t.taskId,
        p_viewer_member_id: t.viewerMemberId,
      });
    },
  };
}

export type TaskService = ReturnType<typeof createTaskService>;

function taskActionArgs(t: {
  householdId: string;
  actorMemberId: string;
  taskId: string;
  idempotencyKey?: string | undefined;
}) {
  return {
    p_household_id: t.householdId,
    p_actor_member_id: t.actorMemberId,
    p_task_id: t.taskId,
    p_idempotency_key: t.idempotencyKey,
  };
}
