import { addDays, dayKey, formatDayLabel, utcToZonedInput } from '@camarada/shared';
import { iconFor } from './icons.ts';
import type { PersonaIntensity } from './index.ts';
import { isSensitive } from './panel.ts';

export type ReminderType = 'before_24h' | 'before' | 'due' | 'overdue';

export interface ReminderInput {
  type: ReminderType;
  /** Tema da pessoa: com tema a saudação chama de "camarada"; `off` fica neutro. */
  intensity: PersonaIntensity;
  title: string;
  dueAt: string;
  timezone: string;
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

/** Só a primeira letra em maiúscula; o resto do título fica como foi digitado. */
function capitalizeFirst(text: string): string {
  const [first = '', ...rest] = Array.from(text.trim());
  return first.toLocaleUpperCase('pt-BR') + rest.join('');
}

/**
 * Saudação do secretário e, na linha seguinte, o lembrete:
 * `Olá, camarada, lembre que:` / `08/12 | 20h00 | 🚌 Buscar Iuri na rodoviária`.
 * Item só com data (prazo 23:59) omite a hora; atrasado ganha `⚠️` na frente.
 */
export function reminderMessage(input: ReminderInput): string {
  const { date, time } = utcToZonedInput(input.dueAt, input.timezone);
  const parts = [`${date.slice(8, 10)}/${date.slice(5, 7)}`];
  if (time !== '23:59') parts.push(time.replace(':', 'h'));
  parts.push(`${iconFor(input.title)} ${capitalizeFirst(input.title)}`);
  const line = parts.join(' | ');
  const overdue = input.type === 'overdue';
  const hello = input.intensity === 'off' ? 'Olá!' : 'Olá, camarada,';
  const header = overdue
    ? `${hello} ${input.intensity === 'off' ? 'Isto' : 'isto'} ficou para trás:`
    : `${hello} ${input.intensity === 'off' ? 'Lembre' : 'lembre'} que:`;
  return `${header}\n${overdue ? `⚠️ ${line}` : line}`;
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

export type HealthAlertType = 'repeated_failures' | 'no_reminders_24h' | 'household_inactive';

export interface HealthAlertInput {
  type: HealthAlertType;
  intensity: PersonaIntensity;
  failedCount?: number;
}

/** Alerta operacional enviado ao dono da casa via Telegram. */
export function healthAlertMessage(input: HealthAlertInput): string {
  const neutral = input.intensity === 'off';
  const greeting = neutral ? '⚠️ Aviso do sistema:' : '⚠️ Alerta do camarada secretário:';
  switch (input.type) {
    case 'repeated_failures': {
      const count = input.failedCount ?? 3;
      return (
        `${greeting}\n` +
        `${count} envios de lembretes falharam nas últimas 24 h. ` +
        'Vale conferir /api/health e os logs do Worker.'
      );
    }
    case 'no_reminders_24h':
      return (
        `${greeting}\n` +
        'Nenhum lembrete foi entregue nas últimas 24 h, mesmo havendo tarefas vencidas com aviso ativo. ' +
        'Confira /api/health e o Cron do Worker.'
      );
    case 'household_inactive':
      return neutral
        ? `${greeting}\nA casa está sem atividade registrada há mais de 24 h (sem tarefas, interações ou lembretes).`
        : `${greeting}\nA casa está sem movimento há mais de 24 h — nenhuma tarefa, interação ou lembrete saiu desde ontem. Tudo em ordem por aí?`;
  }
}

export type SummaryType = 'daily' | 'weekly';

export interface SummaryTodayItem {
  title: string;
  dueAt: string;
  assigneeName: string | null;
}

export interface SummaryMemberCount {
  name: string;
  count: number;
}

export interface SummaryMessageInput {
  type: SummaryType;
  intensity: PersonaIntensity;
  timezone: string;
  stats: {
    open: number;
    overdue: number;
    dueToday: number;
    dueWeek: number;
    completedWeek: number;
    todayItems: SummaryTodayItem[];
    completedBy: SummaryMemberCount[];
  };
}

/** Resumo automático (diário ou semanal) das tarefas da casa enviado pelo Telegram. */
export function summaryMessage(input: SummaryMessageInput): string {
  const { type, intensity, timezone, stats } = input;
  const sharedLabel = intensity === 'off' ? 'Os dois' : 'Coletiva';

  if (type === 'daily') {
    const head =
      intensity === 'off'
        ? '📊 Resumo do dia'
        : intensity === 'light'
          ? '📊 Resumo do dia, camarada'
          : '📊 Resumo do dia, camarada 🐱🚩';
    const lines = [
      head,
      '',
      `Hoje: ${stats.dueToday} · Atrasadas: ${stats.overdue} · Pendentes: ${stats.open}`,
    ];
    if (stats.todayItems.length > 0) {
      lines.push('');
      for (const item of stats.todayItems) {
        const { time } = utcToZonedInput(item.dueAt, timezone);
        const when = time === '23:59' ? 'dia todo' : time.replace(':', 'h');
        const who = item.assigneeName ?? sharedLabel;
        lines.push(`• ${iconFor(item.title)} ${capitalizeFirst(item.title)} — ${when} (${who})`);
      }
      if (stats.dueToday > stats.todayItems.length) {
        lines.push(`…e mais ${stats.dueToday - stats.todayItems.length} para hoje.`);
      }
    } else if (stats.overdue === 0) {
      lines.push(
        '',
        intensity === 'off'
          ? 'Nenhuma tarefa vencendo hoje.'
          : 'Nenhuma tarefa vencendo hoje — dia tranquilo!',
      );
    }
    return lines.join('\n');
  }

  const head =
    intensity === 'off'
      ? '📊 Resumo da semana'
      : intensity === 'light'
        ? '📊 Balanço da semana, camarada'
        : '📊 Balanço da semana, camarada 🐱🚩';
  const lines = [
    head,
    '',
    `Concluídas (7 dias): ${stats.completedWeek} · Pendentes: ${stats.open} · Atrasadas: ${stats.overdue}`,
    `Próximos 7 dias: ${stats.dueWeek}`,
  ];
  if (stats.completedBy.length > 0) {
    const byMember = stats.completedBy.map((m) => `${m.name} ${m.count}`).join(', ');
    lines.push(`Por pessoa: ${byMember}.`);
  }
  return lines.join('\n');
}
