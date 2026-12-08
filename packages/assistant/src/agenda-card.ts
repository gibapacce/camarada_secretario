import type { Task } from '@camarada/db';
import { DEFAULT_ICON, ICON_RULES, iconFor, type IconRule } from '@camarada/persona';
import {
  DEFAULT_TIMEZONE,
  dayKey,
  formatDayLabel,
  utcToZonedInput,
  weekday,
} from '@camarada/shared';

export type AgendaFormat = 'plain' | 'html';

export type AgendaIconRule = IconRule;

/** Mapa de ícones por palavras-chave (o mesmo dos lembretes, em @camarada/persona). */
export const AGENDA_ICON_RULES: readonly AgendaIconRule[] = ICON_RULES;

export const DEFAULT_AGENDA_ICON = DEFAULT_ICON;
export const TELEGRAM_MESSAGE_LIMIT = 4096;

const WEEKDAY_UPPER = [
  'DOMINGO',
  'SEGUNDA',
  'TERÇA',
  'QUARTA',
  'QUINTA',
  'SEXTA',
  'SÁBADO',
] as const;

const FOOTER_RULE = '────────────';
const PERIOD_GROUP_THRESHOLD = 6;

const shortDay = (key: string) =>
  formatDayLabel(key, { weekday: 'short', day: '2-digit', month: '2-digit' });
const shortDate = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

/** Escapa &, < e > nos textos vindos do usuário antes de enviar com parse_mode HTML. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function dayDiff(fromKey: string, toKey: string): number {
  const toUtc = (k: string) => {
    const [y = 1970, m = 1, d = 1] = k.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(toKey) - toUtc(fromKey)) / 86_400_000);
}

/** Capitaliza só a primeira letra, preservando nomes próprios e ortografia originais. */
function capitalizeFirst(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const [first = '', ...rest] = Array.from(trimmed);
  return first.toLocaleUpperCase('pt-BR') + rest.join('');
}

export function escolher_icone(
  titulo: string,
  regras: readonly AgendaIconRule[] = AGENDA_ICON_RULES,
): string {
  return iconFor(titulo, regras);
}

export function formatar_cabecalho(today: string, format: AgendaFormat = 'plain'): string {
  return formatar_cabecalho_lista('📅', 'AGENDA', today, format);
}

/** Cabeçalho unificado de listas no Telegram (Agenda e Tarefas): `📋 TAREFAS · ter., 08/12`. */
export function formatar_cabecalho_lista(
  icon: string,
  titulo: string,
  today: string,
  format: AgendaFormat = 'plain',
): string {
  const title = format === 'html' ? `<b>${escapeHtml(titulo)}</b>` : titulo;
  return `${icon} ${title} · ${shortDay(today)}`;
}

export interface FormatItemOptions {
  numWidth?: number;
  tz?: string;
  format?: AgendaFormat;
  /** Rótulo de 5 caracteres no lugar do horário (ex.: DD/MM para atrasados de dias anteriores). */
  timeOverride?: string;
  /** Informação complementar curta ao final da linha (ex.: responsável, fotos). */
  suffix?: string;
  regras?: readonly AgendaIconRule[];
}

export function formatar_item(
  item: Pick<Task, 'title' | 'due_at'>,
  index: number,
  options: FormatItemOptions = {},
): string {
  const numWidth = options.numWidth ?? 1;
  const tz = options.tz ?? DEFAULT_TIMEZONE;
  const format = options.format ?? 'plain';
  const num = String(index).padStart(numWidth, ' ');
  const rawTime = item.due_at ? utcToZonedInput(item.due_at, tz).time : '';
  const slot = options.timeOverride ?? (rawTime && rawTime !== '23:59' ? rawTime : '--:--');
  const icon = escolher_icone(item.title, options.regras);
  const title = capitalizeFirst(item.title);
  const tail = options.suffix
    ? format === 'html'
      ? ` · <i>${escapeHtml(options.suffix)}</i>`
      : ` · ${options.suffix}`
    : '';
  if (format === 'html') {
    return `<code>${num}  ${slot}</code> ${icon} ${escapeHtml(title)}${tail}`;
  }
  return `${num}  ${slot}  ${icon} ${title}${tail}`;
}

export interface FormatDayOptions<
  T extends Pick<Task, 'title' | 'due_at'> = Pick<Task, 'title' | 'due_at'>,
> {
  today: string;
  startIndex: number;
  numWidth?: number;
  tz?: string;
  format?: AgendaFormat;
  /** Rótulo do cabeçalho em caso de atrasados (padrão: `ATRASADOS`; em tarefas: `ATRASADAS`). */
  overdueLabel?: string;
  /** Texto complementar por item (ex.: nome do responsável). */
  suffixOf?: (item: T) => string | undefined;
  regras?: readonly AgendaIconRule[];
}

function dayHeader(day: string, today: string, format: AgendaFormat): string {
  const diff = dayDiff(today, day);
  const dateLabel = shortDay(day);
  const bold = (s: string) => (format === 'html' ? `<b>${s}</b>` : s);
  if (diff === 0) return `▸ ${bold('HOJE')} · ${dateLabel}`;
  if (diff === 1) return `▸ ${bold('AMANHÃ')} · ${dateLabel}`;
  const name = WEEKDAY_UPPER[weekday(day)] ?? '';
  if (diff >= 2) return `▸ ${bold(name)} · ${dateLabel} (em ${diff} dias)`;
  return `▸ ${bold(name)} · ${dateLabel}`;
}

type DayPeriod = 'morning' | 'afternoon' | 'night';

const PERIOD_LABELS: readonly { key: DayPeriod; label: string }[] = [
  { key: 'morning', label: '☀️ Manhã' },
  { key: 'afternoon', label: '🌤 Tarde' },
  { key: 'night', label: '🌙 Noite' },
];

function periodOf(dueAt: string | null, tz: string): DayPeriod {
  if (!dueAt) return 'morning';
  const { time } = utcToZonedInput(dueAt, tz);
  if (time < '12:00') return 'morning';
  if (time < '18:00') return 'afternoon';
  return 'night';
}

export function formatar_dia<T extends Pick<Task, 'title' | 'due_at'>>(
  day: string,
  items: readonly T[],
  options: FormatDayOptions<T>,
): string {
  if (items.length === 0) return '';
  const tz = options.tz ?? DEFAULT_TIMEZONE;
  const format = options.format ?? 'plain';
  const itemOptsFor = (item: T): FormatItemOptions => {
    const suffix = options.suffixOf?.(item);
    return {
      ...(options.numWidth !== undefined && { numWidth: options.numWidth }),
      tz,
      format,
      ...(suffix && { suffix }),
      ...(options.regras !== undefined && { regras: options.regras }),
    };
  };
  const header = dayHeader(day, options.today, format);

  if (items.length <= PERIOD_GROUP_THRESHOLD) {
    const lines = items.map((item, i) =>
      formatar_item(item, options.startIndex + i, itemOptsFor(item)),
    );
    return [header, ...lines].join('\n');
  }

  const buckets: Record<DayPeriod, string[]> = { morning: [], afternoon: [], night: [] };
  items.forEach((item, i) => {
    const period = periodOf(item.due_at, tz);
    buckets[period].push(formatar_item(item, options.startIndex + i, itemOptsFor(item)));
  });

  const sections: string[] = [header];
  for (const { key, label } of PERIOD_LABELS) {
    if (buckets[key].length > 0) {
      sections.push(format === 'html' ? `<i>${label}</i>` : label, ...buckets[key]);
    }
  }
  return sections.join('\n');
}

export function formatar_atrasados<T extends Pick<Task, 'title' | 'due_at'>>(
  items: readonly T[],
  options: FormatDayOptions<T>,
): string {
  if (items.length === 0) return '';
  const tz = options.tz ?? DEFAULT_TIMEZONE;
  const format = options.format ?? 'plain';
  const lines = items.map((item, i) => {
    const itemDay = item.due_at ? dayKey(item.due_at, tz) : options.today;
    const timeOverride = itemDay !== options.today ? shortDate(itemDay) : undefined;
    const suffix = options.suffixOf?.(item);
    return formatar_item(item, options.startIndex + i, {
      ...(options.numWidth !== undefined && { numWidth: options.numWidth }),
      tz,
      format,
      ...(timeOverride !== undefined && { timeOverride }),
      ...(suffix && { suffix }),
      ...(options.regras !== undefined && { regras: options.regras }),
    });
  });
  const label = options.overdueLabel ?? 'ATRASADOS';
  const header = format === 'html' ? `⚠️ <b>${label}</b>` : `⚠️ ${label}`;
  return [header, ...lines].join('\n');
}

export interface FormatFooterOptions {
  weekEnd: string;
  hasItems: boolean;
  format?: AgendaFormat;
  more?: boolean;
  outsideCount?: number;
}

export function formatar_rodape(options: FormatFooterOptions): string {
  const { weekEnd, hasItems, format = 'plain', more = false, outsideCount = 0 } = options;
  const secondary = (s: string) => (format === 'html' ? `<i>${s}</i>` : s);

  if (!hasItems) {
    const lines = [secondary(`Sem compromissos até ${shortDay(weekEnd)}.`)];
    if (outsideCount > 0) {
      lines.push(
        secondary(
          outsideCount === 1
            ? 'Há 1 fora da semana (painel).'
            : `Há ${outsideCount} fora da semana (painel).`,
        ),
      );
    }
    return lines.join('\n');
  }

  const meta = [secondary(`Até ${shortDay(weekEnd)}`)];
  if (more) meta.push(secondary('…e mais (veja no painel).'));
  if (outsideCount > 0) {
    meta.push(
      secondary(
        outsideCount === 1
          ? 'Mais 1 fora da semana (painel).'
          : `Mais ${outsideCount} fora da semana (painel).`,
      ),
    );
  }

  if (format === 'html') {
    return [
      meta.join('\n'),
      '',
      '✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>',
    ].join('\n');
  }
  return [...meta, FOOTER_RULE, '✓ feito   👁 ver   ✕ cancelar'].join('\n');
}

/**
 * Divide os blocos da agenda respeitando o limite de caracteres do Telegram (4096),
 * quebrando sempre entre blocos inteiros (nunca no meio de um dia).
 */
export function dividir_mensagens(
  blocos: readonly string[],
  limite = TELEGRAM_MESSAGE_LIMIT,
): string[] {
  const nonEmpty = blocos.filter((b) => b.length > 0);
  if (nonEmpty.length === 0) return [];
  const messages: string[] = [];
  let current = '';

  for (const bloco of nonEmpty) {
    if (!current) {
      current = bloco;
      continue;
    }
    if (current.length + 2 + bloco.length <= limite) {
      current += `\n\n${bloco}`;
    } else {
      messages.push(current);
      current = bloco;
    }
  }
  if (current) messages.push(current);
  return messages;
}

export interface AgendaDayInput {
  today: string;
  tz?: string;
  items: readonly (Pick<Task, 'title' | 'due_at'> & { is_overdue?: boolean })[];
}

function agendaDayBlocks(input: AgendaDayInput, format: AgendaFormat): string[] {
  const tz = input.tz ?? DEFAULT_TIMEZONE;
  const overdueItems = input.items.filter(
    (item) => item.is_overdue || (item.due_at !== null && dayKey(item.due_at, tz) < input.today),
  );
  const todayItems = input.items.filter((item) => !overdueItems.includes(item));
  const total = overdueItems.length + todayItems.length;

  const blocks: string[] = [formatar_cabecalho(input.today, format)];
  if (total === 0) {
    blocks.push('Hoje: livre ✨');
    return blocks;
  }

  const numWidth = total >= 10 ? String(total).length : 1;
  let num = 1;

  if (overdueItems.length > 0) {
    blocks.push(
      formatar_atrasados(overdueItems, {
        today: input.today,
        startIndex: num,
        numWidth,
        tz,
        format,
      }),
    );
    num += overdueItems.length;
  }

  if (todayItems.length > 0) {
    blocks.push(
      formatar_dia(input.today, todayItems, {
        today: input.today,
        startIndex: num,
        numWidth,
        tz,
        format,
      }),
    );
  } else {
    blocks.push('Hoje: livre ✨');
  }

  return blocks;
}

/** Agenda pessoal do dia em texto puro (para envio matinal ou testes). */
export function agendaDayReply(input: AgendaDayInput): string {
  return agendaDayBlocks(input, 'plain').join('\n\n');
}

/** Agenda pessoal do dia em HTML escapado para o Telegram (`parse_mode: 'HTML'`). */
export function agendaDayHtmlMessages(
  input: AgendaDayInput,
  limit = TELEGRAM_MESSAGE_LIMIT,
): string[] {
  return dividir_mensagens(agendaDayBlocks(input, 'html'), limit);
}
