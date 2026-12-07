import type { Task } from '@camarada/db';
import {
  batchHeader,
  cardHeader,
  factLines,
  offsetLabel,
  panelText,
  renderCard,
  type MessageFormat,
  type PersonaIntensity,
} from '@camarada/persona';
import { dayKey, formatDateTime, formatDayLabel, utcToZonedInput } from '@camarada/shared';
import { MAX_BATCH, type Intent, type IntentOf } from './intents.ts';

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

const shortDay = (key: string) =>
  formatDayLabel(key, { weekday: 'short', day: '2-digit', month: '2-digit' });
const shortDate = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

function agendaItemLine(
  ctx: ReplyContext,
  t: Task,
  index: number,
  options: { showDetails?: boolean; omitOverdue?: boolean } = {},
): string {
  const time = t.due_at ? utcToZonedInput(t.due_at, ctx.tz).time : '';
  const head = time && time !== '23:59' ? `${index}) ${time} — ${t.title}` : `${index}) ${t.title}`;
  const tags: string[] = [];
  if (t.is_overdue && !options.omitOverdue) tags.push('atrasado');
  if (options.showDetails && t.location) tags.push(t.location);
  if (options.showDetails && t.remind_before_minutes.length > 0) {
    const offsets = [...t.remind_before_minutes]
      .sort((a, b) => a - b)
      .map((m) => `${offsetLabel(m)} antes`)
      .join(', ');
    tags.push(`aviso ${offsets}`);
  }
  return tags.length > 0 ? `${head} (${tags.join(' · ')})` : head;
}

/**
 * Agenda da semana (segunda a domingo): compromissos de hoje dentro do cartão e os demais dias
 * da semana agrupados sob a data, sem repetir dia nem "Agenda" em cada linha.
 */
export function agendaWeekReply(ctx: ReplyContext, data: AgendaWeekInput): string {
  const { today, weekStart, weekEnd, todayItems, earlierItems, upcomingItems, outsideCount, more } =
    data;
  const total = todayItems.length + earlierItems.length + upcomingItems.length;
  const outsideNote =
    outsideCount > 0
      ? `${total > 0 ? 'Mais' : 'Há'} ${outsideCount} ${outsideCount === 1 ? 'compromisso fora' : 'compromissos fora'} desta semana — veja no painel.`
      : null;

  if (total === 0) {
    const emptyCard = renderCard(
      `📅 AGENDA · semana (${shortDate(weekStart)} a ${shortDate(weekEnd)})`,
      ['Nenhum compromisso nesta semana.'],
    );
    return outsideNote ? `${emptyCard}\n\n${outsideNote}` : emptyCard;
  }

  let num = 1;
  const todayLines =
    todayItems.length > 0
      ? todayItems.map((t) => agendaItemLine(ctx, t, num++, { showDetails: true }))
      : ['Nenhum compromisso hoje.'];
  const blocks: string[] = [renderCard(`📅 AGENDA · hoje (${shortDay(today)})`, todayLines)];

  const groupByDay = (list: Task[], suffix = '', omitOverdue = false): string[] => {
    const groups: { day: string; lines: string[] }[] = [];
    for (const t of list) {
      const d = t.due_at ? dayKey(t.due_at, ctx.tz) : today;
      let g = groups.at(-1);
      if (!g || g.day !== d) {
        g = { day: d, lines: [] };
        groups.push(g);
      }
      g.lines.push(agendaItemLine(ctx, t, num++, { omitOverdue }));
    }
    return groups.map((g) => `${shortDay(g.day)}${suffix}\n${g.lines.join('\n')}`);
  };

  if (earlierItems.length > 0) {
    blocks.push(...groupByDay(earlierItems, ' (atrasados)', true));
  }
  if (upcomingItems.length > 0) {
    blocks.push(
      `Próximos dias (até ${shortDay(weekEnd)}):\n\n${groupByDay(upcomingItems).join('\n\n')}`,
    );
  }
  if (more) blocks.push('…e mais. Use o painel para ver tudo.');
  if (outsideNote) blocks.push(outsideNote);
  const tail =
    ctx.intensity === 'off'
      ? 'Use o número: "feito 1", "ver 1" ou "cancelar 1".'
      : 'Use o número, camarada: "feito 1", "ver 1" ou "cancelar 1".';
  blocks.push(tail);
  return blocks.join('\n\n');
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

/** Em dúvida entre Agenda e casa: pergunta curta antes de gravar (botões oferecem as duas opções). */
export function moduleQuestion(ctx: ReplyContext, title: string): string {
  const q = `"${title}" vai para a Agenda pessoal ou para a casa?`;
  return ctx.intensity === 'full' ? `Miau? ${q}` : q;
}

/** O que falta no rascunho: o bot pergunta um campo por vez. */
export type DraftField = 'title' | 'when' | 'time';

interface DraftAsk {
  title?: string | undefined;
  personal: boolean;
  date?: string | undefined;
}

function draftAsk(field: DraftField, d: DraftAsk): string {
  const q = d.title ? `"${d.title}"` : '';
  const day = d.date
    ? formatDayLabel(d.date, { weekday: 'short', day: '2-digit', month: '2-digit' })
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
  return `Que horas é ${q} (${day})? (ex.: 15h ou 9h30)`;
}

export function draftQuestion(ctx: ReplyContext, field: DraftField, d: DraftAsk): string {
  const ask = draftAsk(field, d);
  return ctx.intensity === 'full' && field === 'title' ? `Miau? ${ask}` : ask;
}

/** Agenda exige horário; a resposta explica por quê antes de perguntar de novo. */
export function draftNeedsTime(): string {
  return 'Na Agenda preciso do horário para te lembrar na hora certa.';
}

/** Cartão para revisar antes de gravar: nada existe no banco até confirmar. */
export interface DraftView {
  title: string;
  personal: boolean;
  dueAt?: string | undefined;
  assignee: string | null;
  remindBefore: number[];
  priority?: string | undefined;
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
  const alerts = d.remindBefore.map((m) => `${offsetLabel(m)} antes`).join(', ');
  const lines = [
    `"${d.title}"`,
    ...facts,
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
  if (field === 'module') return `${header}\nAgenda pessoal ou tarefa da casa?`;
  if (field === 'title') return `${header}\nO que devo anotar?`;
  if (field === 'when') return `${header}\nQuando? (ex.: "amanhã às 15h")`;
  return `${header}\nQue horas? (ex.: 15h ou 9h30)`;
}

function batchScope(items: DraftView[]): 'personal' | 'home' | undefined {
  if (items.length === 0) return undefined;
  if (items.every((i) => i.personal)) return 'personal';
  if (items.every((i) => !i.personal)) return 'home';
  return undefined;
}

/** Uma linha limpa de fatos por item do lote, sem emojis repetidos. */
function batchFacts(ctx: ReplyContext, d: DraftView, scope?: 'personal' | 'home'): string {
  const parts: string[] = [];
  if (scope !== 'personal') {
    parts.push(d.personal ? 'Agenda' : who(ctx, d.assignee));
  }
  parts.push(d.dueAt ? formatDateTime(d.dueAt, ctx.tz) : 'sem prazo');
  if (d.dueAt) {
    parts.push(
      d.remindBefore.length
        ? `aviso ${d.remindBefore.map((m) => `${offsetLabel(m)} antes`).join(', ')}`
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
