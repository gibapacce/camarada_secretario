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
import { formatDateTime, formatDayLabel } from '@camarada/shared';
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

export function taskLine(ctx: ReplyContext, t: Task, index?: number): string {
  const parts = [
    `${index === undefined ? '•' : `${index})`} ${t.title}`,
    t.module === 'personal' ? '📅 Agenda' : who(ctx, t.assigned_to_member_id),
  ];
  if (t.due_at) parts.push(formatDateTime(t.due_at, ctx.tz));
  let line = parts.join(' — ');
  if (t.status === 'completed') line += ' ✅';
  else if (t.status === 'cancelled') line += ' (cancelada)';
  else if (t.is_overdue) line += ' ⚠️ atrasada';
  if (t.photo_count > 0) line += ` 📸${t.photo_count}`;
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
  return renderCard(cardHeader(personal ? 'appointment' : 'task', 'detalhes'), [
    `"${t.title}"`,
    ...factLines(t, formatOf(ctx)),
    `📌 Situação: ${status}${t.is_overdue ? ' ⚠️ atrasado' : ''}`,
    ...(t.description ? [`📝 ${personal ? 'Observações' : 'Descrição'}: ${t.description}`] : []),
    ...(t.photo_count > 0 ? [`📸 ${t.photo_count} foto(s)`] : []),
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
      ...(t.is_overdue ? [`⚠️ ${personal ? 'Atrasado' : 'Atrasada'}`] : []),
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
  if (tasks.length === 0) return `${header}\n${emptyText}`;
  const lines = tasks.map((t, i) => taskLine(ctx, t, i + 1));
  const tail =
    ctx.intensity === 'off'
      ? 'Para concluir: "feito 1".'
      : 'Para concluir, diga "feito 1", camarada.';
  return [header, ...lines, ...(more ? ['…e mais. Use o painel para ver tudo.'] : []), tail].join(
    '\n',
  );
}

const HELP_TOPICS: Record<string, string> = {
  criar: [
    'Criar tarefas:',
    '• "Nova tarefa: lavar a louça amanhã às 20h"',
    '• "Anota: comprar ração pra Deise" (responsável)',
    '• "Tarefa: trocar o filtro, pros dois, urgente"',
    'Se faltar algo (o prazo, por exemplo), eu pergunto. Antes de criar, mostro um cartão para você confirmar.',
    'Vários de uma vez (até 10): "me lembra de X às 9h, Y às 14h e Z de noite" ou um por linha.',
  ].join('\n'),
  consultar: [
    'Consultar:',
    '• "O que falta fazer?"  • "O que está atrasado?"  • "/hoje" (casa: hoje e atrasadas)',
    '• "O que vence esta semana?"  • "Quais tarefas estão comigo?"',
    '• "O que foi concluído nesta semana?"  • "Resumo"',
    '• "/agenda" mostra só os seus compromissos.',
  ].join('\n'),
  agenda: [
    'Agenda pessoal (só você vê; nada aparece para a casa):',
    '• "Me lembra de ir ao dentista quinta às 15h"',
    '• "Me lembra de pagar o IPTU dia 10 às 9h e me avisa 1 dia antes"',
    '• "Agendar reunião sexta às 14h" ou "... na minha agenda"',
    '• "/agenda" lista; "feito 1", "adiar dentista para sexta" e "cancelar dentista" funcionam igual.',
    'Se eu ficar em dúvida entre Agenda e casa, pergunto antes de criar.',
    'Sem dia ou horário, eu pergunto. O aviso padrão é 1 hora antes; mude no cartão antes de confirmar.',
    'Avisos antes: "me avisa 1 hora antes" (até 3: "1 dia antes e 1 hora antes") ou "sem aviso".',
  ].join('\n'),
  concluir: [
    'Concluir e corrigir:',
    '• "Feito 2" (número da última lista) ou "Concluí a louça"',
    '• "Reabrir 2", "Cancelar 3", "Adiar louça para sexta"',
    '• "Desfazer" volta a sua última ação (até 15 minutos).',
  ].join('\n'),
  fotos: 'Fotos: por enquanto, anexe pelo painel, na página da tarefa.',
  lembretes: [
    'Lembretes (pelo Telegram):',
    '• No prazo e de atraso (1 por dia, de manhã) já vêm ligados.',
    '• "24 h antes" é opcional. Ligue ou desligue cada um no painel, em Preferências.',
    '• À noite fico em silêncio; tarefas coletivas lembram as duas pessoas.',
  ].join('\n'),
  treino: [
    'Missão de Treino (5 passos, 2 minutos):',
    '• "Treino" começa; "depois" pausa; "continuar treino" retoma.',
    '• "Pular" sai do treino e apaga as tarefas de treino.',
    '• "Reiniciar treino" começa de novo.',
    'As tarefas de treino não aparecem nas listas, nos resumos nem nos lembretes.',
  ].join('\n'),
};

export function helpReply(intensity: PersonaIntensity, topic?: string): string {
  if (topic && HELP_TOPICS[topic]) return HELP_TOPICS[topic];
  const head =
    intensity === 'off'
      ? 'Ajuda. Exemplos:'
      : intensity === 'light'
        ? '📚 Círculo de Estudos. Exemplos:'
        : '📚 Círculo de Estudos, camarada! Eu entendo frases normais. Exemplos:';
  return [
    head,
    '• "Nova tarefa: lavar a louça amanhã às 20h"',
    '• "O que falta fazer?"',
    '• "Feito 2" ou "Concluí a louça"',
    '• "Desfazer"  • "Resumo"',
    '• "Treino": missão guiada de 2 minutos',
    '• "Me lembra de ir ao dentista quinta às 15h": compromisso na sua Agenda (só você vê)',
    '• "Modo sério" / "Modo camarada"',
    'Temas: "ajuda criar", "ajuda consultar", "ajuda concluir", "ajuda agenda", "ajuda fotos", "ajuda treino".',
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

/** Em dúvida entre Agenda e casa: pergunta antes de gravar, citando o que ainda não foi feito. */
export function moduleQuestion(ctx: ReplyContext, title: string, options: Intent[]): string {
  const head =
    ctx.intensity === 'full'
      ? `Miau? "${title}" é um compromisso só seu ou uma tarefa da casa? Ainda não criei nada.`
      : `"${title}" é um compromisso só seu ou uma tarefa da casa? Ainda não criei nada.`;
  return [
    head,
    ...options.map(
      (o, i) =>
        `${i + 1}) ${o.type === 'create_task' && o.module === 'personal' ? describeOption(ctx, o) : `${describeOption(ctx, o)} (da casa)`}`,
    ),
    'Responda 1 ou 2.',
  ].join('\n');
}

/** O que falta no rascunho: o bot pergunta um campo por vez. */
export type DraftField = 'title' | 'when' | 'time';

const DRAFT_FOOTER = 'Ainda não criei nada. Para desistir, diga "cancela".';

interface DraftAsk {
  title?: string | undefined;
  personal: boolean;
  date?: string | undefined;
}

function draftAsk(field: DraftField, d: DraftAsk): string {
  const q = d.title ? `"${d.title}"` : '';
  const day = d.date
    ? formatDayLabel(d.date, { weekday: 'long', day: '2-digit', month: '2-digit' })
    : '';
  if (field === 'title') {
    return d.personal
      ? 'O que devo te lembrar? Ex.: "consulta no dentista".'
      : 'Qual é a tarefa? Ex.: "lavar a louça".';
  }
  if (field === 'when') {
    return d.personal
      ? `Quando é ${q}? Diga o dia e o horário, ex.: "amanhã às 15h".`
      : `${q} tem prazo? Diga o dia e o horário (ex.: "sábado às 10h") ou "sem prazo".`;
  }
  return d.personal
    ? `Que horas é ${q} (${day})? Ex.: "15h" ou "9h30".`
    : `Que horas para ${q} (${day})? Ou "sem horário" (vale até o fim do dia).`;
}

export function draftQuestion(ctx: ReplyContext, field: DraftField, d: DraftAsk): string {
  const ask = draftAsk(field, d);
  const head = ctx.intensity === 'full' && field === 'title' ? `Miau? ${ask}` : ask;
  return `${head}\n${DRAFT_FOOTER}`;
}

/** Agenda exige horário; a resposta explica por quê antes de perguntar de novo. */
export function draftNeedsTime(): string {
  return 'Na Agenda preciso do horário para te lembrar na hora certa.';
}

/** Cartão para revisar antes de gravar: nada existe no banco até o "sim". */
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
    ...(!d.personal && alerts ? [`🔔 Avisos: ${alerts}`] : []),
    ...(d.dueAt && !alerts ? ['🔕 Sem aviso antes'] : []),
    ...(d.priority === 'high' ? ['❗ Prioridade: alta'] : []),
  ];
  return [
    renderCard(cardHeader(d.personal ? 'appointment' : 'task', 'revisar'), lines),
    'Confirma? Responda "sim" para criar ou "não" para descartar.',
    'Para mudar, diga por exemplo "às 16h", "avisa 30 min antes", "sem aviso" ou "nome: ...".',
  ].join('\n');
}

/** Pergunta do que falta num item do lote; `module` = Agenda ou casa, quando a IA ficou em dúvida. */
export type BatchField = DraftField | 'module';

export function batchQuestion(
  ctx: ReplyContext,
  field: BatchField,
  d: DraftAsk,
  position: number,
  total: number,
): string {
  const ask =
    field === 'module'
      ? `"${d.title ?? ''}" é um compromisso só seu (Agenda) ou uma tarefa da casa? Responda "agenda" ou "casa".`
      : draftAsk(field, d);
  return [
    `Item ${position} de ${total}: ${ask}`,
    'Ainda não criei nada. "Pula" tira este item; "cancela" descarta todos.',
  ].join('\n');
}

/** Uma linha de fatos por item do lote: onde fica, com quem, quando e avisos. */
function batchFacts(ctx: ReplyContext, d: DraftView): string {
  const parts = [
    d.personal ? '📅 Agenda' : `👤 ${who(ctx, d.assignee)}`,
    d.dueAt ? formatDateTime(d.dueAt, ctx.tz) : 'sem prazo',
  ];
  if (d.dueAt) {
    parts.push(
      d.remindBefore.length
        ? `🔔 ${d.remindBefore.map((m) => `${offsetLabel(m)} antes`).join(', ')}`
        : '🔕 sem aviso',
    );
  }
  if (d.priority === 'high') parts.push('❗ alta');
  return parts.join(' · ');
}

function batchLines(ctx: ReplyContext, items: DraftView[]): string[] {
  return items.flatMap((d, i) => [`${i + 1}) "${d.title}"`, `   ${batchFacts(ctx, d)}`]);
}

/** Cartão único e numerado para revisar todos os itens de uma mensagem antes de gravar. */
export function batchCard(ctx: ReplyContext, items: DraftView[], truncated = false): string {
  const n = items.length;
  return [
    renderCard(batchHeader(n, 'revisar'), batchLines(ctx, items)),
    ...(truncated
      ? [`Só consigo ${MAX_BATCH} itens por mensagem; os demais ficaram de fora.`]
      : []),
    n > 1
      ? `Confirma? Responda "sim" para criar os ${n} ou "não" para descartar.`
      : 'Confirma? Responda "sim" para criar ou "não" para descartar.',
    'Para mudar um item, diga o número e a mudança, ex.: "2 às 16h", "2 sem aviso", "2 na agenda", "2 nome: ..." ou "tirar 2".',
  ].join('\n');
}

/** Resultado do lote gravado; "desfazer" cancela todos de uma vez. */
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
  return [
    renderCard(batchHeader(n, n === 1 ? 'criado' : 'criados'), batchLines(ctx, items)),
    n > 1
      ? `Para desfazer os ${n} de uma vez, diga "desfazer".`
      : 'Para desfazer, diga "desfazer".',
  ].join('\n');
}

/** Vários itens numa mensagem, mas a IA não respondeu: nada é criado com o texto inteiro. */
export function batchFallbackReply(intensity: PersonaIntensity): string {
  const head = 'Parece que há vários itens nesta mensagem e não consegui separá-los agora.';
  return [
    intensity === 'full' ? `Miau? ${head}` : head,
    'Ainda não criei nada. Mande um item por mensagem, ex.: "me lembra de ligar pro banco amanhã às 14h".',
  ].join('\n');
}

export function unknownReply(ctx: ReplyContext, options: Intent[]): string {
  const head =
    ctx.intensity === 'full'
      ? 'Miau? Não entendi bem e ainda não fiz nada. Foi algo assim?'
      : 'Não entendi bem e ainda não fiz nada. Foi algo assim?';
  const nums = options.map((_, i) => String(i + 1));
  return [
    head,
    ...options.map((o, i) => `${i + 1}) ${describeOption(ctx, o)}`),
    `Responda ${nums.slice(0, -1).join(', ')}${nums.length > 1 ? ' ou ' : ''}${nums.at(-1)}, ou escreva de outro jeito.`,
  ].join('\n');
}

export function outOfScopeReply(intensity: PersonaIntensity): string {
  return intensity === 'off'
    ? 'Só consigo ajudar com as tarefas da casa. Diga "ajuda" para ver exemplos.'
    : 'Sou um gato de assuntos domésticos. Para o resto, consulte um gato com mais pós-graduação. 🐱 Diga "ajuda" para ver exemplos.';
}

export function modeReply(intensity: PersonaIntensity): string {
  if (intensity === 'off')
    return 'Entendido: modo sério ativado. Sem piadas, só tarefas. Diga "modo camarada" para voltar.';
  if (intensity === 'light') return 'Modo leve ativado. Pouca piada, muito trabalho.';
  return 'Miau! Modo camarada ativado. 🐱🚩 O Comitê Central Felino está de volta.';
}
