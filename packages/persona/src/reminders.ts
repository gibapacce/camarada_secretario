import { addDays, dayKey, formatDayLabel, utcToZonedInput } from '@camarada/shared';
import { renderCard } from './card.ts';
import type { PersonaIntensity } from './index.ts';
import { isSensitive } from './panel.ts';

export type ReminderType = 'before_24h' | 'before' | 'due' | 'overdue';

export interface ReminderInput {
  type: ReminderType;
  /** Chave de deduplicação: escolhe a variante, então um retry reenvia o mesmo texto. */
  key: string;
  intensity: PersonaIntensity;
  title: string;
  dueAt: string;
  /** Momento do envio; "hoje", "amanhã" e os dias de atraso são relativos a ele. */
  sentAt: string;
  timezone: string;
  shared: boolean;
  /** `personal` = compromisso da Agenda: tom objetivo de secretário, sem tema. */
  module?: 'home' | 'personal';
  /** Antecedência do aviso, em minutos (tipo `before`; `before_24h` vale 1440). */
  offsetMinutes?: number | null;
  location?: string | null;
  preparation?: string | null;
}

// Tempero depois do cartão, só para tarefas da casa nos modos leve e camarada (sem emoji extra).
const FLAVOR: Record<'light' | 'full', Record<'before' | 'due' | 'overdue', string[]>> = {
  light: {
    before: ['Aviso do Comitê.', 'Comunicado do Comitê Central.'],
    due: ['Chegou a hora.', 'Comunicado do Comitê Central.'],
    overdue: [
      'Desvio de rota. Conclua ou defina uma nova data.',
      'Comunicado do Comitê. Conclua ou defina uma nova data.',
    ],
  },
  full: {
    before: [
      'Procrastinar é coisa da burguesia.',
      'O Plano Quinquenal conta com as suas patas.',
      'Até a revolução precisa de cronograma. Miau!',
      'Atenção, camarada! Prepare as patas.',
      'O coletivo agradece a organização.',
    ],
    due: [
      'Chegou a hora, camarada. Às patas!',
      'A luta é agora.',
      'A burguesia da pia não vai se derrotar sozinha.',
      'Miau! O Plano Quinquenal confia em você.',
      'Hora da missão. Avante, camarada!',
    ],
    overdue: [
      'Não é acusação, é análise materialista. Conclua ou me dê uma nova data.',
      'Desvio de rota. Sem drama: conclua ou escolha uma nova data.',
      'O Comitê sugere uma autocrítica leve: conclua ou marque uma nova data.',
      'Uma nova data também é vitória. Conclua ou me diga qual.',
      'Miau... Conclua ou me diga uma nova data, camarada.',
    ],
  },
};

const OVERDUE_HINT = 'Conclua ou defina uma nova data.';

/** FNV-1a de 32 bits: estável entre execuções e plataformas. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pick(list: string[], key: string): string {
  return list[hash(key) % list.length] ?? list[0] ?? '';
}

function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

function dueLabel(dueAt: string, ref: string, tz: string): string {
  const dueDay = dayKey(dueAt, tz);
  const refDay = dayKey(ref, tz);
  const { time } = utcToZonedInput(dueAt, tz);
  const day =
    dueDay === refDay
      ? 'hoje'
      : dueDay === addDays(refDay, 1)
        ? 'amanhã'
        : formatDayLabel(dueDay, { weekday: 'short', day: '2-digit', month: '2-digit' });
  // Tarefa só com data fica com prazo 23:59: não vale mostrar a hora.
  return time === '23:59' ? day : `${day} às ${time}`;
}

function lateLabel(dueAt: string, ref: string, tz: string, personal: boolean): string {
  const days = dayDiff(dayKey(dueAt, tz), dayKey(ref, tz));
  // Aviso adiado de uma tarefa que venceu há poucas horas chega no mesmo dia do prazo.
  if (days <= 0) return personal ? 'Passou hoje' : 'Venceu hoje';
  return days === 1
    ? personal
      ? 'Passou ontem'
      : 'Venceu ontem'
    : personal
      ? `Passou há ${days} dias`
      : `Está atrasada há ${days} dias`;
}

function offsetLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? '1 dia' : `${minutes / 1440} dias`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Lembrete em cartão com cabeçalho que diz o que é: "⏰ LEMBRETE · TAREFA" ou
 * "⏰ LEMBRETE · COMPROMISSO" (atraso: "⚠️ ATRASADA" / "⚠️ ATRASADO"). Fato primeiro (título e
 * prazo exatos); o tempero da persona vem depois do cartão, separado por linha em branco, e só em
 * tarefas da casa.
 */
export function reminderMessage(input: ReminderInput): string {
  const personal = input.module === 'personal';
  const level = personal || isSensitive(input.title) ? 'off' : input.intensity;
  const overdue = input.type === 'overdue';
  const kind = personal ? 'COMPROMISSO' : 'TAREFA';
  const header = overdue
    ? `⚠️ ${personal ? 'ATRASADO' : 'ATRASADA'} · ${kind}`
    : `⏰ LEMBRETE · ${kind}`;

  const when = dueLabel(input.dueAt, input.sentAt, input.timezone);
  const lines = [`"${input.title}"`];
  if (overdue) {
    const late = lateLabel(input.dueAt, input.sentAt, input.timezone, personal);
    lines.push(`${late} (${personal ? 'era' : 'prazo'}: ${when})`);
  } else {
    const baseWhen = personal ? capitalize(when) : `Vence ${when}`;
    const minutes = input.type === 'before_24h' ? 1440 : input.offsetMinutes;
    lines.push(
      input.type !== 'due' && minutes ? `${baseWhen} · faltam ${offsetLabel(minutes)}` : baseWhen,
    );
  }
  if (!personal && input.shared) lines.push(level === 'off' ? 'Compartilhada' : 'Coletiva');
  if (personal && input.location) lines.push(`Local: ${input.location}`);
  if (personal && input.preparation) lines.push(`Levar/preparar: ${input.preparation}`);

  const card = renderCard(header, lines);
  if (level === 'off') return overdue ? `${card}\n\n${OVERDUE_HINT}` : card;
  const kindKey = input.type === 'before_24h' ? 'before' : input.type;
  return `${card}\n\n${pick(FLAVOR[level][kindKey], input.key)}`;
}

/** O que a pessoa tocou em um botão do lembrete (já resolvido pelo banco). */
export type ReminderActionView =
  | { result: 'completed'; title: string; module?: 'home' | 'personal'; nextDueAt?: string | null }
  | { result: 'snoozed'; until: string; replayed?: boolean }
  | { result: 'stale'; reason: 'completed' | 'cancelled' | 'changed' }
  | { result: 'not_found' };

export interface ReminderActionInput {
  view: ReminderActionView;
  intensity: PersonaIntensity;
  timezone: string;
  /** Instante do toque; "hoje" e "amanhã" no texto são relativos a ele. */
  now: string;
}

const TOAST_TITLE_MAX = 80;

/**
 * Resposta curta ao toque (cabe no aviso do Telegram, 200 caracteres). `alert` pede um alerta
 * que a pessoa precisa fechar, usado quando o lembrete já não vale.
 */
export function reminderActionReply(input: ReminderActionInput): { text: string; alert: boolean } {
  const { view } = input;
  switch (view.result) {
    case 'completed': {
      const personal = view.module === 'personal';
      const level = personal || isSensitive(view.title) ? 'off' : input.intensity;
      const title =
        view.title.length > TOAST_TITLE_MAX
          ? `${view.title.slice(0, TOAST_TITLE_MAX)}…`
          : view.title;
      const next = view.nextDueAt
        ? ` Próxima: ${dueLabel(view.nextDueAt, input.now, input.timezone)}.`
        : '';
      const flavor = level === 'full' ? ' 🐱🚩' : '';
      return {
        text: `✅ ${personal ? 'Concluído' : 'Concluída'}: "${title}".${next}${flavor}`,
        alert: false,
      };
    }
    case 'snoozed': {
      const when = dueLabel(view.until, input.now, input.timezone);
      const prefix = view.replayed ? 'Já está adiado: aviso' : '⏰ Aviso adiado para';
      return { text: `${prefix} ${when}. O prazo continua o mesmo.`, alert: false };
    }
    case 'stale':
      return {
        text:
          view.reason === 'completed'
            ? 'Essa tarefa já foi concluída.'
            : view.reason === 'cancelled'
              ? 'Essa tarefa foi cancelada.'
              : 'Essa tarefa mudou desde este lembrete. Confira no painel ou peça "pendentes".',
        alert: true,
      };
    case 'not_found':
      return { text: 'Esse lembrete não vale mais.', alert: true };
  }
}
