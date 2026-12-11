import type { Task } from '@camarada/db';
import {
  alertLabels,
  batchHeader,
  cardHeader,
  factLines,
  panelText,
  renderCard,
  type MessageFormat,
  type PersonaIntensity,
} from '@camarada/persona';
import { dayKey, formatDateTime, formatDayLabel, utcToZonedInput } from '@camarada/shared';
import {
  dividir_mensagens,
  escapeHtml,
  formatar_atrasados,
  formatar_cabecalho,
  formatar_cabecalho_lista,
  formatar_dia,
  formatar_item,
  formatar_rodape,
  TELEGRAM_MESSAGE_LIMIT,
  type AgendaFormat,
} from './agenda-card.ts';
import { MAX_BATCH, type Intent, type IntentOf, type RecurrenceIntent } from './intents.ts';

export interface ReplyContext {
  intensity: PersonaIntensity;
  tz: string;
  names: Map<string, string>;
}

export function who(ctx: ReplyContext, memberId: string | null): string {
  if (!memberId) return panelText(ctx.intensity).shared;
  return ctx.names.get(memberId) ?? 'Ex-membro';
}

export function taskLine(ctx: ReplyContext, t: Task, index?: number, hideModule = false): string {
  const parts = [`${index === undefined ? '•' : `${index})`} ${t.title}`];
  if (!hideModule) {
    parts.push(t.module === 'personal' ? 'Agenda' : who(ctx, t.assigned_to_member_id));
  }
  if (t.due_at) parts.push(formatDateTime(t.due_at, ctx.tz));
  let line = parts.join(' — ');
  if (t.status === 'completed') line += t.module === 'personal' ? ' (concluído)' : ' (concluída)';
  else if (t.status === 'cancelled')
    line += t.module === 'personal' ? ' (cancelado)' : ' (cancelada)';
  else if (t.is_overdue) line += t.module === 'personal' ? ' (atrasado)' : ' (atrasada)';
  if (t.photo_count > 0) line += ` · ${t.photo_count} ${t.photo_count === 1 ? 'foto' : 'fotos'}`;
  return line;
}

const STATUS_WORD: Record<string, [task: string, appointment: string]> = {
  pending: ['pendente', 'pendente'],
  in_progress: ['em andamento', 'em andamento'],
  completed: ['concluída', 'concluído'],
  cancelled: ['cancelada', 'cancelado'],
};

/** Detalhes de um item em cartão, com o cabeçalho dizendo se é tarefa ou compromisso. */
export function detailsCard(ctx: ReplyContext, t: Task, extra: string[] = []): string {
  const personal = t.module === 'personal';
  const status = STATUS_WORD[t.status]?.[personal ? 1 : 0] ?? t.status;
  const late = t.is_overdue ? (personal ? ' (atrasado)' : ' (atrasada)') : '';
  return renderCard(cardHeader(personal ? 'appointment' : 'task', 'detalhes'), [
    `"${t.title}"`,
    ...factLines(t, formatOf(ctx)),
    `Situação: ${status}${late}`,
    ...(t.description ? [`${personal ? 'Observações' : 'Descrição'}: ${t.description}`] : []),
    ...(t.photo_count > 0 ? [`${t.photo_count} ${t.photo_count === 1 ? 'foto' : 'fotos'}`] : []),
    ...extra,
  ]);
}

/** Próxima pendência em cartão: "📋 TAREFA · próxima" ou "📅 COMPROMISSO · próximo". */
export function nextCard(ctx: ReplyContext, t: Task): string {
  const personal = t.module === 'personal';
  return renderCard(
    cardHeader(personal ? 'appointment' : 'task', personal ? 'próximo' : 'próxima'),
    [
      `"${t.title}"`,
      ...factLines(t, formatOf(ctx)),
      ...(t.is_overdue ? [personal ? 'Atrasado' : 'Atrasada'] : []),
    ],
  );
}

export function taskFacts(ctx: ReplyContext, t: Task): string {
  return factLines(t, formatOf(ctx)).join('\n');
}

export function formatOf(ctx: ReplyContext): MessageFormat {
  return { tz: ctx.tz, memberName: (id) => who(ctx, id), style: 'card' };
}

export interface TaskListCardInput {
  icon: string;
  title: string;
  today: string;
  tasks: readonly Task[];
  more: boolean;
  /** Quando true, agrupa por atrasadas / hoje / próximos dias / sem prazo (visões abertas). */
  grouped?: boolean;
  emptyText?: string;
}

/** Ordena as tarefas na mesma sequência exibida nos blocos, para os números baterem 1:1 com `state.list`. */
export function orderTasksForList(
  tasks: readonly Task[],
  today: string,
  tz: string,
  grouped = true,
): Task[] {
  if (!grouped) return [...tasks];
  const overdue: Task[] = [];
  const todayItems: Task[] = [];
  const upcoming: Task[] = [];
  const noDue: Task[] = [];
  for (const t of tasks) {
    if (t.is_overdue) overdue.push(t);
    else if (!t.due_at) noDue.push(t);
    else if (dayKey(t.due_at, tz) <= today) todayItems.push(t);
    else upcoming.push(t);
  }
  return [...overdue, ...todayItems, ...upcoming, ...noDue];
}

function taskSuffix(ctx: ReplyContext, t: Task, showStatus: boolean): string {
  const parts: string[] = [t.module === 'personal' ? 'Agenda' : who(ctx, t.assigned_to_member_id)];
  if (showStatus && t.status === 'completed') {
    parts.push(t.module === 'personal' ? 'concluído' : 'concluída');
  } else if (showStatus && t.status === 'cancelled') {
    parts.push(t.module === 'personal' ? 'cancelado' : 'cancelada');
  }
  if (t.photo_count > 0) parts.push(`${t.photo_count} ${t.photo_count === 1 ? 'foto' : 'fotos'}`);
  return parts.join(' · ');
}

function taskListFooter(more: boolean, format: AgendaFormat): string {
  const lines: string[] = [];
  if (more) {
    lines.push(
      format === 'html' ? '<i>…e mais (veja no painel).</i>' : '…e mais (veja no painel).',
    );
  }
  if (format === 'html') {
    if (lines.length > 0) lines.push('');
    lines.push('✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>');
    return lines.join('\n');
  }
  lines.push('────────────', '✓ feito   👁 ver   ✕ cancelar');
  return lines.join('\n');
}

function taskListBlocks(
  ctx: ReplyContext,
  data: TaskListCardInput,
  format: AgendaFormat,
): string[] {
  const { icon, title, today, tasks, more, grouped = true } = data;
  const emptyText = data.emptyText ?? panelText(ctx.intensity).emptyList;
  const blocks: string[] = [formatar_cabecalho_lista(icon, title, today, format)];

  if (tasks.length === 0) {
    blocks.push(format === 'html' ? escapeHtml(emptyText) : emptyText);
    return blocks;
  }

  const numWidth = tasks.length >= 10 ? String(tasks.length).length : 1;
  const suffixOf = (t: Task) => taskSuffix(ctx, t, !grouped);

  if (!grouped) {
    const lines = tasks.map((t, i) => {
      const itemDay = t.due_at ? dayKey(t.due_at, ctx.tz) : null;
      const timeOverride =
        itemDay && itemDay !== today ? `${itemDay.slice(8, 10)}/${itemDay.slice(5, 7)}` : undefined;
      return formatar_item(t, i + 1, {
        numWidth,
        tz: ctx.tz,
        format,
        ...(timeOverride && { timeOverride }),
        suffix: suffixOf(t),
      });
    });
    blocks.push(lines.join('\n'));
    blocks.push(taskListFooter(more, format));
    return blocks;
  }

  const overdue: Task[] = [];
  const todayItems: Task[] = [];
  const upcoming: Task[] = [];
  const noDue: Task[] = [];
  for (const t of tasks) {
    if (t.is_overdue) overdue.push(t);
    else if (!t.due_at) noDue.push(t);
    else if (dayKey(t.due_at, ctx.tz) <= today) todayItems.push(t);
    else upcoming.push(t);
  }

  let num = 1;
  if (overdue.length > 0) {
    blocks.push(
      formatar_atrasados(overdue, {
        today,
        startIndex: num,
        numWidth,
        tz: ctx.tz,
        format,
        overdueLabel: 'ATRASADAS',
        suffixOf,
      }),
    );
    num += overdue.length;
  }
  if (todayItems.length > 0) {
    blocks.push(
      formatar_dia(today, todayItems, {
        today,
        startIndex: num,
        numWidth,
        tz: ctx.tz,
        format,
        suffixOf,
      }),
    );
    num += todayItems.length;
  }
  for (const g of groupTasksByDay(upcoming, ctx.tz, today)) {
    const block = formatar_dia(g.day, g.items, {
      today,
      startIndex: num,
      numWidth,
      tz: ctx.tz,
      format,
      suffixOf,
    });
    if (block) blocks.push(block);
    num += g.items.length;
  }
  if (noDue.length > 0) {
    const header = format === 'html' ? '▸ <b>SEM PRAZO</b>' : '▸ SEM PRAZO';
    const lines = noDue.map((t, i) =>
      formatar_item(t, num + i, {
        numWidth,
        tz: ctx.tz,
        format,
        suffix: suffixOf(t),
      }),
    );
    blocks.push([header, ...lines].join('\n'));
  }

  blocks.push(taskListFooter(more, format));
  return blocks;
}

/** Lista de tarefas padronizada com o visual da Agenda em texto puro (painel web e testes). */
export function taskListReply(ctx: ReplyContext, data: TaskListCardInput): string {
  return taskListBlocks(ctx, data, 'plain').join('\n\n');
}

/** Lista de tarefas em HTML escapado para o Telegram (`parse_mode: 'HTML'`), dividida no limite de 4096 chars. */
export function taskListHtmlMessages(
  ctx: ReplyContext,
  data: TaskListCardInput,
  limit = TELEGRAM_MESSAGE_LIMIT,
): string[] {
  return dividir_mensagens(taskListBlocks(ctx, data, 'html'), limit);
}

export function listReply(
  ctx: ReplyContext,
  header: string,
  tasks: Task[],
  more: boolean,
  emptyText = panelText(ctx.intensity).emptyList,
): string {
  if (tasks.length === 0) return `${header}\n\n${emptyText}`;
  const hideModule = tasks.every((t) => t.module === 'personal');
  const lines = tasks.map((t, i) => taskLine(ctx, t, i + 1, hideModule));
  const tail =
    ctx.intensity === 'off'
      ? 'Use o número: "feito 1", "ver 1" ou "cancelar 1".'
      : 'Use o número, camarada: "feito 1", "ver 1" ou "cancelar 1".';
  return [
    header,
    '',
    ...lines,
    ...(more ? ['…e mais. Use o painel para ver tudo.'] : []),
    '',
    tail,
  ].join('\n');
}

export interface AgendaWeekInput {
  today: string;
  weekStart: string;
  weekEnd: string;
  todayItems: Task[];
  earlierItems: Task[];
  upcomingItems: Task[];
  outsideCount: number;
  more: boolean;
}

export {
  AGENDA_ICON_RULES,
  DEFAULT_AGENDA_ICON,
  dividir_mensagens,
  escolher_icone,
  escapeHtml,
  formatar_atrasados,
  formatar_cabecalho,
  formatar_dia,
  formatar_item,
  formatar_rodape,
  type AgendaFormat,
  type AgendaIconRule,
} from './agenda-card.ts';

function groupTasksByDay(tasks: readonly Task[], tz: string, fallbackDay: string) {
  const groups: { day: string; items: Task[] }[] = [];
  for (const t of tasks) {
    const d = t.due_at ? dayKey(t.due_at, tz) : fallbackDay;
    let g = groups.at(-1);
    if (!g || g.day !== d) {
      g = { day: d, items: [] };
      groups.push(g);
    }
    g.items.push(t);
  }
  return groups;
}

function agendaWeekBlocks(
  ctx: ReplyContext,
  data: AgendaWeekInput,
  format: AgendaFormat,
): string[] {
  const { today, weekEnd, todayItems, earlierItems, upcomingItems, outsideCount, more } = data;
  const overdueItems = [...earlierItems, ...todayItems.filter((t) => t.is_overdue)];
  const activeTodayItems = todayItems.filter((t) => !t.is_overdue);
  const total = overdueItems.length + activeTodayItems.length + upcomingItems.length;

  const blocks: string[] = [formatar_cabecalho(today, format)];

  if (total === 0) {
    blocks.push('Hoje: livre ✨');
    blocks.push(formatar_rodape({ weekEnd, hasItems: false, format, outsideCount }));
    return blocks;
  }

  const numWidth = total >= 10 ? String(total).length : 1;
  let num = 1;

  if (overdueItems.length > 0) {
    blocks.push(
      formatar_atrasados(overdueItems, {
        today,
        startIndex: num,
        numWidth,
        tz: ctx.tz,
        format,
      }),
    );
    num += overdueItems.length;
  }

  if (activeTodayItems.length > 0) {
    blocks.push(
      formatar_dia(today, activeTodayItems, {
        today,
        startIndex: num,
        numWidth,
        tz: ctx.tz,
        format,
      }),
    );
    num += activeTodayItems.length;
  } else if (todayItems.length === 0) {
    blocks.push('Hoje: livre ✨');
  }

  for (const g of groupTasksByDay(upcomingItems, ctx.tz, today)) {
    const block = formatar_dia(g.day, g.items, {
      today,
      startIndex: num,
      numWidth,
      tz: ctx.tz,
      format,
    });
    if (block) blocks.push(block);
    num += g.items.length;
  }

  blocks.push(formatar_rodape({ weekEnd, hasItems: true, format, more, outsideCount }));
  return blocks;
}

/**
 * Agenda da semana (segunda a domingo) em texto puro (usado no painel web e em testes).
 */
export function agendaWeekReply(ctx: ReplyContext, data: AgendaWeekInput): string {
  return agendaWeekBlocks(ctx, data, 'plain').join('\n\n');
}

/**
 * Agenda da semana em HTML escapado para o Telegram (`parse_mode: 'HTML'`),
 * dividida por dia quando exceder o limite de 4096 caracteres.
 */
export function agendaWeekHtmlMessages(
  ctx: ReplyContext,
  data: AgendaWeekInput,
  limit = TELEGRAM_MESSAGE_LIMIT,
): string[] {
  return dividir_mensagens(agendaWeekBlocks(ctx, data, 'html'), limit);
}

const HELP_TOPICS: Record<string, string> = {
  criar: [
    '🏠 Criar tarefas da casa (compartilhadas):',
    '• "Nova tarefa: lavar a louça amanhã às 20h"',
    '• "Anota: comprar ração pra Deise" (com responsável)',
    '• "Tarefa: trocar o filtro, pros dois, urgente"',
    '• Vários de uma vez (até 10): mande um por linha ou na mesma frase.',
    'Como funciona: se faltar prazo ou horário, eu pergunto. Antes de salvar, mostro um cartão para você confirmar com "sim".',
  ].join('\n'),
  consultar: [
    '📋 Ver tarefas e compromissos:',
    '• "/agenda" — só seus compromissos pessoais',
    '• "/hoje" — casa: o que vence hoje e atrasadas',
    '• "Pendentes" ou "O que falta fazer?" — todas da casa em aberto',
    '• "O que está atrasado?" · "O que vence esta semana?"',
    '• "Quais tarefas estão comigo?" · "Resumo"',
    'Dica: depois de qualquer lista, use o número do item (ex.: "feito 1", "ver 2").',
  ].join('\n'),
  agenda: [
    '📅 Agenda pessoal (só você vê; nunca aparece para a casa):',
    '• "Me lembra de ir ao dentista quinta às 15h"',
    '• "Agendar reunião sexta às 14h" ou "... na minha agenda"',
    '• "Me lembra de pagar o IPTU dia 10 às 9h e me avisa 1 dia antes"',
    '• Ver sua agenda: "/agenda"',
    'Como funciona: compromissos precisam de dia e horário. O aviso padrão é 1 hora antes — dá para mudar no cartão antes de confirmar ("avisa 30 min antes" ou "sem aviso").',
  ].join('\n'),
  concluir: [
    '✅ Concluir, adiar e desfazer:',
    '• "Feito 1" (número da última lista) ou "Concluí a louça"',
    '• "Adiar louça para sexta" · "Reabrir 2" · "Cancelar 3"',
    '• "Ver 1" — mostra todos os detalhes do item',
    '• "Desfazer" — volta sua última ação (em até 15 minutos)',
  ].join('\n'),
  fotos:
    '📸 Fotos: por enquanto, anexe pelo painel web, abrindo a página da tarefa (envie "/painel" para abrir).',
  lembretes: [
    '⏰ Lembretes pelo Telegram:',
    '• Vêm ligados: aviso no horário do prazo e resumo de atrasadas (1x por dia, de manhã).',
    '• Avisos antes: diga "me avisa 1 hora antes" (até 3 avisos) ou ajuste no cartão antes de confirmar.',
    '• Resumos automáticos: "ativar resumo diário às 8h", "ativar resumo semanal domingo às 19h", "ativar agenda diária às 7h" ou configure no painel.',
    '• Nos lembretes você pode tocar nos botões para Concluir, Adiar 1 h ou jogar para Amanhã.',
    '• Das 21h às 9h fico em silêncio. Ajuste suas preferências no painel ("/painel").',
  ].join('\n'),
  treino: [
    '🎓 Treino rápido (5 passos, ~2 minutos):',
    '• "Treino" — começa o passo a passo guiado',
    '• "Depois" — pausa  ·  "Continuar treino" — retoma',
    '• "Pular" — sai e apaga as tarefas de treino',
    '• "Reiniciar treino" — começa do zero',
    'Nada do treino aparece nas listas reais nem gera lembretes.',
  ].join('\n'),
};

export function helpReply(intensity: PersonaIntensity, topic?: string): string {
  if (topic && HELP_TOPICS[topic]) return HELP_TOPICS[topic];
  const head =
    intensity === 'off'
      ? 'Como usar o assistente'
      : intensity === 'light'
        ? '📚 Ajuda do Camarada'
        : '📚 Ajuda do Camarada Ho Chi Miau 🐱🚩';
  return [
    head,
    'Cuido de duas coisas: sua 📅 Agenda pessoal (só você vê) e as 🏠 Tarefas da casa (dos dois).',
    'Escreva normalmente — antes de salvar, eu sempre mostro um cartão para você confirmar com "sim".',
    '',
    'Exemplos prontos para testar:',
    '• Lembrete só seu: "Me lembra de ir ao dentista quinta às 15h"',
    '• Tarefa da casa: "Nova tarefa: lavar a louça amanhã às 20h"',
    '• Vários de uma vez: "Me lembra de tomar remédio às 9h e pagar a luz às 14h"',
    '• Ver listas: "/agenda" (só você) · "/hoje" · "pendentes" · "resumo"',
    '• Concluir ou corrigir: "feito 1" · "adiar louça para sexta" · "desfazer"',
    '• Tom das respostas: "modo sério" (sem piadas) · "modo leve" · "modo camarada"',
    '',
    'Primeira vez? Envie "treino" (guia rápido de 2 minutos).',
    'Mais detalhes: "ajuda agenda", "ajuda criar", "ajuda consultar", "ajuda concluir", "ajuda lembretes", "ajuda fotos" ou "ajuda treino".',
  ].join('\n');
}

function whenText(intent: IntentOf<'create_task'>): string | undefined {
  if (intent.date && intent.time)
    return `${intent.date.split('-').reverse().join('/')} ${intent.time}`;
  return intent.date?.split('-').reverse().join('/') ?? intent.time;
}

export function describeOption(ctx: ReplyContext, intent: Intent): string {
  switch (intent.type) {
    case 'create_task': {
      const title = intent.title ? ` "${intent.title}"` : '';
      if (intent.module === 'personal') {
        const extra = whenText(intent);
        return `Criar o compromisso${title} na sua Agenda${extra ? ` (${extra})` : ''}, só você vê`;
      }
      const extra = [
        whenText(intent),
        intent.assignee === 'me'
          ? 'com você'
          : intent.assignee === 'shared'
            ? 'dos dois'
            : intent.assignee
              ? `com ${who(ctx, intent.assignee)}`
              : undefined,
      ].filter(Boolean);
      return `Criar a tarefa${title}${extra.length ? ` (${extra.join(', ')})` : ''}`;
    }
    case 'list_tasks':
      return 'Ver as tarefas pendentes';
    case 'help':
      return 'Ver a ajuda';
    default:
      return intent.type;
  }
}

/** Sem módulo explícito: pergunta curta com botões antes de abrir o rascunho. */
export function moduleQuestion(ctx: ReplyContext, title: string): string {
  const q = title
    ? `Você quer criar "${title}" como lembrete (Agenda) ou como tarefa (Casa)?`
    : 'Você quer criar um lembrete (Agenda) ou uma tarefa (Casa)?';
  return ctx.intensity === 'full' ? `Miau? ${q}` : q;
}

/** O que falta no rascunho: o bot pergunta um campo por vez. */
export type DraftField = 'title' | 'when' | 'time' | 'remind' | 'assignee';

const REMIND_ASK = 'Quanto tempo antes devo avisar? 15 min, 30 min ou 1 h?';
const REMIND_ALL_DAY =
  'Se for coisa do dia todo, sem horário certo, diga "dia todo": aviso à meia-noite e às 8h.';

const REC_DAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

export function formatRecurrence(r: RecurrenceIntent, time?: string): string {
  const interval = r.interval ?? 1;
  let base: string;
  if (r.frequency === 'daily') {
    base = interval > 1 ? `a cada ${interval} dias` : 'todo dia';
  } else if (r.frequency === 'monthly') {
    base =
      interval > 1
        ? `a cada ${interval} meses (dia ${r.dayOfMonth ?? 1})`
        : `todo dia ${r.dayOfMonth ?? 1}`;
  } else {
    const days = (r.byWeekday ?? []).map((d) => REC_DAY_NAMES[d] ?? '');
    const joined =
      days.length <= 1 ? (days[0] ?? '') : `${days.slice(0, -1).join(', ')} e ${days.at(-1)}`;
    if (interval > 1) {
      base = `a cada ${interval} semanas (${joined})`;
    } else if (days.length === 1 && (r.byWeekday?.[0] === 0 || r.byWeekday?.[0] === 6)) {
      base = `todo ${joined}`;
    } else {
      base = `toda ${joined}`;
    }
  }
  return time && time !== '23:59' ? `${base} às ${time}` : base;
}

interface DraftAsk {
  title?: string | undefined;
  personal: boolean;
  date?: string | undefined;
  recurrence?: RecurrenceIntent | undefined;
}

function draftAsk(field: DraftField, d: DraftAsk): string {
  const q = d.title ? `"${d.title}"` : '';
  const day = d.date
    ? formatDayLabel(d.date, { weekday: 'short', day: '2-digit', month: '2-digit' })
    : d.recurrence
      ? formatRecurrence(d.recurrence)
      : '';
  if (field === 'title') {
    return d.personal
      ? 'O que devo te lembrar? (ex.: "dentista")'
      : 'Qual é a tarefa? (ex.: "lavar a louça")';
  }
  if (field === 'when') {
    return d.personal
      ? `Quando é ${q}? (ex.: "amanhã às 15h")`
      : `Quando é ${q}? (ex.: "sábado às 10h")`;
  }
  if (field === 'remind') {
    return `${q ? `${q}\n` : ''}${REMIND_ASK}\n${REMIND_ALL_DAY}`;
  }
  if (field === 'assignee') {
    return `Para quem é ${q}?`;
  }
  return `Que horas é ${q} (${day})? (ex.: 15h ou 9h30${d.personal ? ', ou "dia todo"' : ''})`;
}

export function draftQuestion(ctx: ReplyContext, field: DraftField, d: DraftAsk): string {
  const ask = draftAsk(field, d);
  return ctx.intensity === 'full' && field === 'title' ? `Miau? ${ask}` : ask;
}

/** Agenda exige horário; a resposta explica por quê antes de perguntar de novo. */
export function draftNeedsTime(): string {
  return 'Na Agenda preciso do horário para te lembrar na hora certa. Sem horário certo? Diga "dia todo".';
}

/** Cartão para revisar antes de gravar: nada existe no banco até confirmar. */
export interface DraftView {
  title: string;
  personal: boolean;
  dueAt?: string | undefined;
  assignee: string | null;
  remindBefore: number[];
  priority?: string | undefined;
  recurrence?: RecurrenceIntent | undefined;
  recurrenceTime?: string | undefined;
}

export function draftCard(ctx: ReplyContext, d: DraftView): string {
  const facts = factLines(
    {
      title: d.title,
      status: 'pending',
      due_at: d.dueAt ?? null,
      assigned_to_member_id: d.assignee,
      module: d.personal ? 'personal' : 'home',
      remind_before_minutes: d.remindBefore,
    },
    formatOf(ctx),
  );
  const alerts = alertLabels(d.remindBefore, d.dueAt, ctx.tz).join(', ');
  const lines = [
    `"${d.title}"`,
    ...facts,
    ...(d.recurrence ? [`Repetição: ${formatRecurrence(d.recurrence, d.recurrenceTime)}`] : []),
    // A Agenda já mostra os avisos nas linhas de fatos.
    ...(!d.personal && alerts ? [`Avisos: ${alerts}`] : []),
    ...(d.dueAt && !alerts ? ['Sem aviso antes'] : []),
    ...(d.priority === 'high' ? ['Prioridade: alta'] : []),
  ];
  return [
    renderCard(cardHeader(d.personal ? 'appointment' : 'task', 'revisar'), lines),
    '',
    'Para ajustar: "às 16h" ou "sem aviso".',
  ].join('\n');
}

/** Pergunta do que falta num item do lote; `module` = Agenda ou casa, quando a IA ficou em dúvida. */
export type BatchField = DraftField | 'module';

export function batchQuestion(
  _ctx: ReplyContext,
  field: BatchField,
  d: DraftAsk,
  position: number,
  total: number,
): string {
  const title = d.title ? ` — "${d.title}"` : '';
  const day = d.date
    ? ` (${formatDayLabel(d.date, { weekday: 'short', day: '2-digit', month: '2-digit' })})`
    : '';
  const header = `Item ${position} de ${total}${title}${field === 'time' ? day : ''}`;
  if (field === 'module') return `${header}\nCriar como lembrete (Agenda) ou tarefa (Casa)?`;
  if (field === 'title') return `${header}\nO que devo anotar?`;
  if (field === 'when') return `${header}\nQuando? (ex.: "amanhã às 15h")`;
  if (field === 'remind') return `${header}\n${REMIND_ASK}\n${REMIND_ALL_DAY}`;
  if (field === 'assignee') return `${header}\nPara quem é?`;
  return `${header}\nQue horas? (ex.: 15h ou 9h30${d.personal ? ', ou "dia todo"' : ''})`;
}

function batchScope(items: DraftView[]): 'personal' | 'home' | undefined {
  if (items.length === 0) return undefined;
  if (items.every((i) => i.personal)) return 'personal';
  if (items.every((i) => !i.personal)) return 'home';
  return undefined;
}

/** Prazo só com data (23:59) aparece como "dia todo". */
function dueText(dueAt: string, tz: string): string {
  const { date, time } = utcToZonedInput(dueAt, tz);
  return time === '23:59'
    ? `${formatDayLabel(date, { weekday: 'short', day: '2-digit', month: '2-digit' })} (dia todo)`
    : formatDateTime(dueAt, tz);
}

/** Uma linha limpa de fatos por item do lote, sem emojis repetidos. */
function batchFacts(ctx: ReplyContext, d: DraftView, scope?: 'personal' | 'home'): string {
  const parts: string[] = [];
  if (scope !== 'personal') {
    parts.push(d.personal ? 'Agenda' : who(ctx, d.assignee));
  }
  parts.push(d.dueAt ? dueText(d.dueAt, ctx.tz) : 'sem prazo');
  if (d.dueAt) {
    parts.push(
      d.remindBefore.length
        ? `aviso ${alertLabels(d.remindBefore, d.dueAt, ctx.tz).join(', ')}`
        : 'sem aviso',
    );
  }
  if (d.priority === 'high') parts.push('alta');
  return parts.join(' · ');
}

function batchLines(ctx: ReplyContext, items: DraftView[], scope?: 'personal' | 'home'): string[] {
  return items.flatMap((d, i) => [
    ...(i > 0 ? [''] : []),
    `${i + 1}) "${d.title}"`,
    `   ${batchFacts(ctx, d, scope)}`,
  ]);
}

/** Cartão único e numerado para revisar todos os itens de uma mensagem antes de gravar. */
export function batchCard(ctx: ReplyContext, items: DraftView[], truncated = false): string {
  const n = items.length;
  const scope = batchScope(items);
  return [
    renderCard(batchHeader(n, 'revisar', scope), batchLines(ctx, items, scope)),
    ...(truncated
      ? ['', `Só consigo ${MAX_BATCH} itens por mensagem; os demais ficaram de fora.`]
      : []),
    '',
    n > 1 ? 'Para ajustar: "2 às 16h" ou "tirar 2".' : 'Para ajustar: "1 às 16h" ou "tirar 1".',
  ].join('\n');
}

/** Resultado do lote gravado; o botão "Desfazer" acompanha a mensagem. */
export function batchCreatedCard(ctx: ReplyContext, tasks: Task[]): string {
  const items = tasks.map((t) => ({
    title: t.title,
    personal: t.module === 'personal',
    dueAt: t.due_at ?? undefined,
    assignee: t.assigned_to_member_id,
    remindBefore: t.remind_before_minutes,
    priority: t.priority,
  }));
  const n = tasks.length;
  const scope = batchScope(items);
  return renderCard(
    batchHeader(n, n === 1 ? 'criado' : 'criados', scope),
    batchLines(ctx, items, scope),
  );
}

/** Vários itens numa mensagem, mas a IA não respondeu: nada é criado com o texto inteiro. */
export function batchFallbackReply(intensity: PersonaIntensity): string {
  const head = 'Não consegui separar os itens dessa mensagem agora.';
  return [
    intensity === 'full' ? `Miau? ${head}` : head,
    'Mande um por vez (ex.: "me lembra de ligar pro banco amanhã às 14h").',
  ].join('\n');
}

export function unknownReply(ctx: ReplyContext, options: Intent[]): string {
  const head =
    ctx.intensity === 'full'
      ? 'Miau? Não entendi bem. Você quis dizer:'
      : 'Não entendi bem. Você quis dizer:';
  return [head, ...options.map((o, i) => `${i + 1}) ${describeOption(ctx, o)}`)].join('\n');
}

export function outOfScopeReply(intensity: PersonaIntensity): string {
  return intensity === 'off'
    ? 'Só consigo ajudar com sua Agenda pessoal e as tarefas da casa. Envie "ajuda" para ver exemplos.'
    : 'Sou um gato de Agenda pessoal e tarefas da casa. Para o resto, consulte um gato com pós-graduação. 🐱 Envie "ajuda" para ver exemplos.';
}

export function modeReply(intensity: PersonaIntensity): string {
  if (intensity === 'off')
    return 'Entendido: modo sério ativado. Sem piadas, só tarefas. Diga "modo camarada" para voltar.';
  if (intensity === 'light') return 'Modo leve ativado. Pouca piada, muito trabalho.';
  return 'Miau! Modo camarada ativado. 🐱🚩 O Comitê Central Felino está de volta.';
}

const WEEKDAY_NAMES = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
] as const;

export function summaryPreferenceReply(
  intensity: PersonaIntensity,
  input: { kind: 'daily' | 'weekly' | 'agenda'; enabled: boolean; time: string; day?: number },
): string {
  const label =
    input.kind === 'daily'
      ? 'Resumo diário'
      : input.kind === 'weekly'
        ? 'Resumo semanal'
        : 'Agenda diária';
  const feminine = input.kind === 'agenda';
  const timeText = input.time.endsWith(':00')
    ? `${Number(input.time.slice(0, 2))}h`
    : input.time.replace(':', 'h');
  if (!input.enabled) {
    const state = feminine ? 'automática desativada' : 'automático desativado';
    return intensity === 'off' ? `${label} ${state}.` : `${label} ${state}, camarada.`;
  }
  const state = feminine ? 'automática ativada' : 'automático ativado';
  const when =
    input.kind === 'weekly' && input.day !== undefined
      ? `todo ${WEEKDAY_NAMES[input.day]} às ${timeText}`
      : `todo dia às ${timeText}`;
  return intensity === 'off'
    ? `${label} ${state} (${when}).`
    : `${label} ${state} (${when}), camarada.`;
}
