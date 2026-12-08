import { formatDateTime, formatDayLabel, utcToZonedInput } from '@camarada/shared';
import { renderCard } from './card.ts';
import type { PersonaIntensity } from './index.ts';
import { actionFlavor, actionMessage, isSensitive, type PanelEvent } from './panel.ts';

/** O mínimo de uma tarefa para descrever o resultado (compatível com `Task` de @camarada/db). */
export interface ResultTask {
  title: string;
  status: string;
  due_at: string | null;
  assigned_to_member_id: string | null;
  /** Itens pessoais (`personal`) são da Agenda: privados, sem responsável. */
  module?: string;
  location?: string | null;
  preparation?: string | null;
  remind_before_minutes?: number[];
  /** `custom`: só saem os avisos escolhidos no item (sem 24 h antes nem atraso diário). */
  reminder_mode?: string;
  remind_at_due?: boolean;
}

/** Resultado de sucesso das funções do banco ({ok: true, event, task, ...}). */
export interface ActionResult {
  event: string;
  task: ResultTask;
  next_task?: ResultTask | null;
  changes?: Record<string, unknown>;
  [extra: string]: unknown;
}

export interface MessageFormat {
  tz: string;
  /** Nome do responsável; `null` = tarefa compartilhada. */
  memberName(id: string | null): string;
  /** `card`: cartão com cabeçalho (bot). Sem valor, texto corrido (painel). */
  style?: 'card';
}

const NOOP_EVENTS = new Set([
  'task_already_completed',
  'task_already_open',
  'task_already_cancelled',
  'task_unchanged',
  'photo_already_removed',
]);

/** O backend respondeu bem, mas nada mudou (ex.: já estava concluída). */
export function isNoop(event: string): boolean {
  return NOOP_EVENTS.has(event);
}

const PRIORITY: Record<string, string> = { low: 'baixa', normal: 'normal', high: 'alta' };
const EFFORT: Record<string, string> = { '1': 'leve', '2': 'médio', '3': 'pesado' };
const STATUS: Record<string, string> = {
  pending: 'pendente',
  in_progress: 'pendente',
  completed: 'concluída',
  cancelled: 'cancelada',
};

export function offsetLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? '1 dia' : `${minutes / 1440} dias`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

/**
 * Avisos de um item, do mais cedo ao mais tarde. No item só com data (prazo 23:59), antecedências
 * que caem em hora cheia do mesmo dia viram horário ("às 8h"), como no "dia todo".
 */
export function alertLabels(
  offsets: number[],
  dueAt: string | null | undefined,
  tz: string,
): string[] {
  const endOfDay = !!dueAt && utcToZonedInput(dueAt, tz).time === '23:59';
  return [...offsets]
    .sort((a, b) => (endOfDay ? b - a : a - b))
    .map((m) => {
      if (endOfDay && m < 1440 && (m + 1) % 60 === 0) {
        const hour = 24 - (m + 1) / 60;
        return hour === 0 ? 'à meia-noite' : `às ${hour}h`;
      }
      return `${offsetLabel(m)} antes`;
    });
}

export function factLines(task: ResultTask, fmt: MessageFormat): string[] {
  const due = task.due_at ? formatDateTime(task.due_at, fmt.tz) : 'sem prazo';
  if (task.module !== 'personal') {
    return [`Responsável: ${fmt.memberName(task.assigned_to_member_id)}`, `Prazo: ${due}`];
  }
  const alerts = alertLine(task, fmt.tz);
  const whenText =
    task.due_at && utcToZonedInput(task.due_at, fmt.tz).time === '23:59'
      ? `${formatDayLabel(utcToZonedInput(task.due_at, fmt.tz).date, {
          weekday: 'short',
          day: '2-digit',
          month: '2-digit',
        })} (dia todo)`
      : due;
  return [
    'Agenda pessoal (só você vê)',
    `Quando: ${task.due_at ? whenText : 'sem data'}`,
    ...(task.location ? [`Local: ${task.location}`] : []),
    ...(task.preparation ? [`Levar/preparar: ${task.preparation}`] : []),
    ...(alerts ? [alerts] : []),
  ];
}

/** Avisos do item: no modo `custom` lista só o que foi escolhido; no padrão, só as antecedências. */
function alertLine(task: ResultTask, tz: string): string | null {
  const offsets = alertLabels(task.remind_before_minutes ?? [], task.due_at, tz);
  if (task.reminder_mode !== 'custom') {
    return offsets.length > 0 ? `Avisos: ${offsets.join(', ')}` : null;
  }
  const parts = task.remind_at_due === false ? offsets : [...offsets, 'na hora'];
  return parts.length > 0 ? `Avisos (só estes): ${parts.join(', ')}` : 'Avisos: nenhum neste item';
}

const CHANGE_ORDER = [
  'title',
  'due_at',
  'assigned_to_member_id',
  'priority',
  'effort',
  'category',
  'room',
  'location',
  'preparation',
  'remind_before_minutes',
  'reminder_mode',
  'remind_at_due',
  'description',
] as const;

/** Uma linha por campo alterado, com o valor novo (as chaves são as colunas do banco). */
export function changeLines(
  changes: Record<string, unknown>,
  fmt: MessageFormat,
  before?: { title: string },
): string[] {
  const lines: string[] = [];
  for (const key of CHANGE_ORDER) {
    if (!(key in changes)) continue;
    const value = changes[key];
    const set = value !== null && value !== undefined && value !== '';
    switch (key) {
      case 'title':
        lines.push(before ? `Novo nome (antes: "${before.title}").` : 'Novo nome.');
        break;
      case 'due_at':
        lines.push(
          typeof value === 'string'
            ? `Novo prazo: ${formatDateTime(value, fmt.tz)}.`
            : 'Agora está sem prazo.',
        );
        break;
      case 'assigned_to_member_id':
        lines.push(
          typeof value === 'string'
            ? `Agora está com ${fmt.memberName(value)}.`
            : `Agora é ${fmt.memberName(null).toLowerCase()}.`,
        );
        break;
      case 'priority':
        lines.push(`Prioridade: ${PRIORITY[String(value)] ?? String(value)}.`);
        break;
      case 'effort':
        lines.push(
          set ? `Esforço: ${EFFORT[String(value)] ?? String(value)}.` : 'Esforço removido.',
        );
        break;
      case 'category':
        lines.push(set ? `Categoria: ${String(value)}.` : 'Categoria removida.');
        break;
      case 'room':
        lines.push(set ? `Cômodo: ${String(value)}.` : 'Cômodo removido.');
        break;
      case 'location':
        lines.push(set ? `Local: ${String(value)}.` : 'Local removido.');
        break;
      case 'preparation':
        lines.push(set ? 'Levar/preparar atualizado.' : 'Levar/preparar removido.');
        break;
      case 'remind_before_minutes':
        lines.push(
          Array.isArray(value) && value.length > 0
            ? `Avisos: ${value.map((m) => `${offsetLabel(Number(m))} antes`).join(', ')}.`
            : 'Sem avisos antes do prazo.',
        );
        break;
      case 'reminder_mode':
        lines.push(
          value === 'custom'
            ? 'Avisos só do jeito escolhido neste item.'
            : 'Avisos voltaram ao padrão das suas Preferências.',
        );
        break;
      case 'remind_at_due':
        lines.push(value === true ? 'Aviso na hora ligado.' : 'Aviso na hora desligado.');
        break;
      case 'description':
        lines.push(set ? 'Descrição atualizada.' : 'Descrição removida.');
        break;
    }
  }
  return lines;
}

const STATUS_APPOINTMENT: Record<string, string> = {
  pending: 'pendente',
  in_progress: 'pendente',
  completed: 'concluído',
  cancelled: 'cancelado',
};

function undoLines(r: ActionResult, intensity: PersonaIntensity, fmt: MessageFormat): string[] {
  const q = `"${r.task.title}"`;
  const personal = r.task.module === 'personal';
  const status = (personal ? STATUS_APPOINTMENT : STATUS)[r.task.status] ?? r.task.status;
  const lines: string[] = [];
  switch (r.undone_event_type) {
    case 'created':
      lines.push(`Criação desfeita: ${q} foi ${personal ? 'cancelado' : 'cancelada'}.`);
      break;
    case 'completed':
      lines.push(`Conclusão desfeita: ${q} voltou a ficar ${status}.`);
      break;
    case 'reopened':
      lines.push(`Reabertura desfeita: ${q} voltou a ficar ${status}.`);
      break;
    case 'cancelled':
      lines.push(`Cancelamento desfeito: ${q} voltou a ficar ${status}.`);
      break;
    case 'updated':
      lines.push(`Alteração desfeita: ${q} voltou a ser como antes.`, ...factLines(r.task, fmt));
      break;
    default:
      lines.push(`Ação desfeita em ${q}.`);
  }
  if (r.cancelled_next_task_id)
    lines.push('A próxima repetição criada por essa ação foi removida.');
  if (r.recurrence_active === true) lines.push('As repetições voltaram a valer.');
  if (r.recurrence_active === false) lines.push('As repetições foram encerradas.');
  if (!personal && intensity !== 'off' && !isSensitive(r.task.title)) {
    lines[0] = `Autocrítica aceita. ${lines[0] ?? ''}`;
  }
  return lines;
}

/** Palavra do cabeçalho: o que é o item e o que aconteceu com ele. */
const CARD_EVENT: Record<PanelEvent, [task: string, appointment: string]> = {
  created: ['criada', 'criado'],
  updated: ['atualizada', 'atualizado'],
  completed: ['concluída', 'concluído'],
  reopened: ['reaberta', 'reaberto'],
  cancelled: ['cancelada', 'cancelado'],
  undone: ['ação desfeita', 'ação desfeita'],
  photo_added: ['foto anexada', 'foto anexada'],
  photo_removed: ['foto removida', 'foto removida'],
};

/** Cabeçalho de cartão: "📋 TAREFA · criada" ou "📅 COMPROMISSO · criado". */
export function cardHeader(kind: 'task' | 'appointment', what: string): string {
  return `${kind === 'task' ? '📋 TAREFA' : '📅 COMPROMISSO'} · ${what}`;
}

/** Cabeçalho de cartão com vários itens de uma vez (ex.: "📅 3 ITENS · Agenda · revisar"). */
export function batchHeader(count: number, what: string, scope?: 'personal' | 'home'): string {
  const noun = `${count} ${count === 1 ? 'ITEM' : 'ITENS'}`;
  if (scope === 'personal') return `📅 ${noun} · Agenda · ${what}`;
  if (scope === 'home') return `📋 ${noun} · Casa · ${what}`;
  return `🗂️ ${noun} · ${what}`;
}

/** Desfazer de um lote criado numa mesma mensagem: todos os itens foram cancelados juntos. */
function batchUndoLines(tasks: ResultTask[]): string[] {
  return [
    `Criação desfeita: os ${tasks.length} itens criados juntos foram cancelados.`,
    ...tasks.map((t) => `• "${t.title}"`),
  ];
}

function batchOf(r: ActionResult): ResultTask[] | null {
  return r.event === 'action_undone' && Array.isArray(r.tasks) && r.tasks.length > 1
    ? (r.tasks as ResultTask[])
    : null;
}

function noopMessage(event: string, q: string, personal: boolean): string | null {
  switch (event) {
    case 'task_already_completed':
      return `${q} já estava ${personal ? 'concluído' : 'concluída'}. Nada mudou.`;
    case 'task_already_open':
      return `${q} já estava pendente. Nada mudou.`;
    case 'task_already_cancelled':
      return `${q} já estava ${personal ? 'cancelado' : 'cancelada'}. Nada mudou.`;
    case 'task_unchanged':
      return `Nada mudou em ${q}: os dados já estavam assim.`;
    case 'photo_already_removed':
      return `A foto já tinha sido removida de ${q}.`;
    default:
      return null;
  }
}

/**
 * Confirmação de uma ação: diz qual item (tarefa ou compromisso) foi afetado e o que mudou.
 * Uma linha por fato. No painel é texto corrido; no bot (`fmt.style === 'card'`) é um cartão com
 * cabeçalho, e o tempero da persona vem depois dele, separado por linha em branco (só em tarefas da casa).
 */
export function resultMessage(
  event: PanelEvent,
  r: ActionResult,
  intensity: PersonaIntensity,
  fmt: MessageFormat,
  before?: { title: string },
): string {
  const q = `"${r.task.title}"`;
  const personal = r.task.module === 'personal';
  const noop = noopMessage(r.event, q, personal);
  if (noop) return noop;

  const batch = batchOf(r);
  if (batch) {
    const lines = batchUndoLines(batch);
    return fmt.style === 'card'
      ? renderCard(batchHeader(batch.length, 'ação desfeita'), lines)
      : lines.join('\n');
  }

  const details: string[] = [];
  if (r.event === 'action_undone') {
    details.push(...undoLines(r, intensity, fmt));
  } else {
    if (event === 'created') details.push(...factLines(r.task, fmt));
    if (event === 'updated' && r.changes) details.push(...changeLines(r.changes, fmt, before));
    if (event === 'completed' || event === 'cancelled') {
      if (r.recurrence_stopped === true) details.push('As próximas repetições foram encerradas.');
      else if (r.next_task?.due_at) {
        details.push(`Próxima: ${formatDateTime(r.next_task.due_at, fmt.tz)}.`);
      }
    }
  }

  if (fmt.style === 'card') {
    const word = CARD_EVENT[event][personal ? 1 : 0];
    const header = cardHeader(personal ? 'appointment' : 'task', word);
    const body = r.event === 'action_undone' ? details : [q, ...details];
    const card = renderCard(header, body);
    const flavor = actionFlavor(event, r.task.title, intensity, r.task.module);
    return flavor ? `${card}\n\n${flavor}` : card;
  }

  if (r.event === 'action_undone') return details.join('\n');
  const head =
    event === 'created' && personal
      ? `Compromisso criado na sua Agenda: ${q}.`
      : actionMessage(event, r.task.title, intensity, r.task.module);
  return [head, ...details].join('\n');
}
