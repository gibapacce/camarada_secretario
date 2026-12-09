import { z } from 'zod';

const ref = z.object({
  index: z.number().int().min(1).max(50).optional(),
  query: z.string().trim().min(1).max(200).optional(),
});
export type TaskRef = z.infer<typeof ref>;

/** "me" | "shared" | id do membro. */
const assignee = z.union([z.literal('me'), z.literal('shared'), z.uuid()]);

export const LIST_VIEWS = [
  'open',
  'overdue',
  'due_week',
  'completed_week',
  'mine',
  'shared',
  'member',
  'completed_by',
  'with_photos',
  /** Agenda pessoal: só os itens do próprio membro. */
  'agenda',
  /** Casa: o que vence hoje e o que está atrasado. */
  'today',
] as const;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const recurrenceIntentSchema = z
  .object({
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    interval: z.number().int().min(1).max(12).optional(),
    byWeekday: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
  })
  .refine((r) => r.frequency !== 'weekly' || r.byWeekday, 'weekly exige byWeekday')
  .refine((r) => r.frequency !== 'monthly' || r.dayOfMonth, 'monthly exige dayOfMonth');
export type RecurrenceIntent = z.infer<typeof recurrenceIntentSchema>;

export const createIntentSchema = z.object({
  type: z.literal('create_task'),
  /** Ausente: o bot pergunta o que lembrar antes de mostrar o cartão. */
  title: z.string().trim().min(1).max(200).optional(),
  date: z.iso.date().optional(),
  time: time.optional(),
  assignee: assignee.optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  /** `personal` cria na Agenda (privada); ausente = casa. */
  module: z.enum(['home', 'personal']).optional(),
  /** Em dúvida entre Agenda e casa: o bot pergunta antes de gravar. */
  ask: z.boolean().optional(),
  /** Avisos antes do prazo, em minutos (5 a 10080, até 3). `[]` = sem aviso, por escolha. */
  remindBefore: z.array(z.number().int().min(5).max(10080)).max(3).optional(),
  /** Regra de repetição ("toda segunda", "todo dia 5", "todo dia"). */
  recurrence: recurrenceIntentSchema.optional(),
});

/** Máximo de itens num mesmo pedido ("me lembra de X às 9h, Y às 14h e Z de noite"). */
export const MAX_BATCH = 10;

export const intentSchema = z.discriminatedUnion('type', [
  createIntentSchema,
  z.object({
    type: z.literal('create_batch'),
    items: z.array(createIntentSchema).min(2).max(MAX_BATCH),
    /** A mensagem tinha mais itens que o máximo; os excedentes ficaram de fora. */
    truncated: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('list_tasks'),
    view: z.enum(LIST_VIEWS),
    memberId: z.uuid().optional(),
  }),
  z.object({ type: z.literal('complete_task'), ref }),
  z.object({ type: z.literal('reopen_task'), ref }),
  z.object({ type: z.literal('cancel_task'), ref }),
  z.object({ type: z.literal('task_details'), ref }),
  z.object({
    type: z.literal('update_task'),
    ref,
    title: z.string().trim().min(1).max(200).optional(),
    date: z.iso.date().optional(),
    time: time.optional(),
    clearDue: z.boolean().optional(),
    assignee: assignee.optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
  }),
  z.object({ type: z.literal('weekly_summary') }),
  z.object({ type: z.literal('undo') }),
  z.object({
    type: z.literal('help'),
    topic: z
      .enum(['criar', 'consultar', 'concluir', 'fotos', 'lembretes', 'treino', 'agenda'])
      .optional(),
  }),
  z.object({
    type: z.literal('training'),
    action: z.enum(['start', 'restart', 'pause', 'resume', 'skip', 'next']),
  }),
  z.object({ type: z.literal('set_persona'), intensity: z.enum(['off', 'light', 'full']) }),
  z.object({ type: z.literal('set_guidance'), mode: z.enum(['guided', 'normal']) }),
  z.object({
    type: z.literal('set_summary'),
    kind: z.enum(['daily', 'weekly', 'agenda']),
    enabled: z.boolean(),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    day: z.number().int().min(0).max(6).optional(),
  }),
  z.object({ type: z.literal('choose'), index: z.number().int().min(1).max(50) }),
  z.object({ type: z.literal('confirm'), yes: z.boolean() }),
  z.object({ type: z.literal('out_of_scope') }),
]);

export type Intent = z.infer<typeof intentSchema>;
export type IntentOf<T extends Intent['type']> = Extract<Intent, { type: T }>;
