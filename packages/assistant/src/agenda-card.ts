import type { Task } from '@camarada/db';
import {
  DEFAULT_TIMEZONE,
  dayKey,
  formatDayLabel,
  normalizeText,
  utcToZonedInput,
  weekday,
} from '@camarada/shared';

export type AgendaFormat = 'plain' | 'html';

export interface AgendaIconRule {
  icon: string;
  keywords: readonly string[];
}

/** Mapa configurável de ícones por palavras-chave no título (fácil de estender). */
export const AGENDA_ICON_RULES: readonly AgendaIconRule[] = [
  { icon: '💊', keywords: ['remedio', 'remedios', 'medicamento', 'medicamentos'] },
  { icon: '🛒', keywords: ['mercado', 'supermercado', 'compras', 'compra'] },
  { icon: '🧺', keywords: ['lavanderia', 'lavanderias'] },
  { icon: '📞', keywords: ['ligar', 'telefonar', 'ligacao', 'telefonema'] },
  { icon: '🚌', keywords: ['rodoviaria', 'buscar', 'viagem', 'viagens'] },
  { icon: '🍫', keywords: ['chocolate', 'chocolates', 'cafe', 'cafes', 'comida', 'comidas'] },
];

export const DEFAULT_AGENDA_ICON = '📌';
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
  const normalized = normalizeText(titulo);
  if (!normalized) return DEFAULT_AGENDA_ICON;
  const padded = ` ${normalized} `;
  for (const regra of regras) {
    for (const kw of regra.keywords) {
      const target = normalizeText(kw);
      if (target && padded.includes(` ${target} `)) return regra.icon;
    }
  }
  return DEFAULT_AGENDA_ICON;
}

export function formatar_cabecalho(today: string, format: AgendaFormat = 'plain'): string {
  const title = format === 'html' ? '<b>AGENDA</b>' : 'AGENDA';
  return `📅 ${title} · ${shortDay(today)}`;
}

export interface FormatItemOptions {
  numWidth?: number;
  tz?: string;
  format?: AgendaFormat;
  /** Rótulo de 5 caracteres no lugar do horário (ex.: DD/MM para atrasados de dias anteriores). */
  timeOverride?: string;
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
  if (format === 'html') {
    return `<code>${num}  ${slot}</code> ${icon} ${escapeHtml(title)}`;
  }
  return `${num}  ${slot}  ${icon} ${title}`;
}

export interface FormatDayOptions {
  today: string;
  startIndex: number;
  numWidth?: number;
  tz?: string;
  format?: AgendaFormat;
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

export function formatar_dia(
  day: string,
  items: readonly Pick<Task, 'title' | 'due_at'>[],
  options: FormatDayOptions,
): string {
  if (items.length === 0) return '';
  const tz = options.tz ?? DEFAULT_TIMEZONE;
  const format = options.format ?? 'plain';
  const itemOpts: FormatItemOptions = {
    ...(options.numWidth !== undefined && { numWidth: options.numWidth }),
    tz,
    format,
    ...(options.regras !== undefined && { regras: options.regras }),
  };
  const header = dayHeader(day, options.today, format);

  if (items.length <= PERIOD_GROUP_THRESHOLD) {
    const lines = items.map((item, i) => formatar_item(item, options.startIndex + i, itemOpts));
    return [header, ...lines].join('\n');
  }

  const buckets: Record<DayPeriod, string[]> = { morning: [], afternoon: [], night: [] };
  items.forEach((item, i) => {
    const period = periodOf(item.due_at, tz);
    buckets[period].push(formatar_item(item, options.startIndex + i, itemOpts));
  });

  const sections: string[] = [header];
  for (const { key, label } of PERIOD_LABELS) {
    if (buckets[key].length > 0) {
      sections.push(format === 'html' ? `<i>${label}</i>` : label, ...buckets[key]);
    }
  }
  return sections.join('\n');
}

export function formatar_atrasados(
  items: readonly Pick<Task, 'title' | 'due_at'>[],
  options: FormatDayOptions,
): string {
  if (items.length === 0) return '';
  const tz = options.tz ?? DEFAULT_TIMEZONE;
  const format = options.format ?? 'plain';
  const lines = items.map((item, i) => {
    const itemDay = item.due_at ? dayKey(item.due_at, tz) : options.today;
    const timeOverride = itemDay !== options.today ? shortDate(itemDay) : undefined;
    return formatar_item(item, options.startIndex + i, {
      ...(options.numWidth !== undefined && { numWidth: options.numWidth }),
      tz,
      format,
      ...(timeOverride !== undefined && { timeOverride }),
      ...(options.regras !== undefined && { regras: options.regras }),
    });
  });
  const header = format === 'html' ? '⚠️ <b>ATRASADOS</b>' : '⚠️ ATRASADOS';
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
      '✓ <code>feito 1</code>   👁 <code>ver 1</code>   ✕ <code>cancelar 1</code>',
    ].join('\n');
  }
  return [...meta, FOOTER_RULE, '✓ feito 1   👁 ver 1   ✕ cancelar 1'].join('\n');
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
