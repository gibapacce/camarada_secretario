import { normalizeText } from '@camarada/shared';
import { fold, parseRecurrence, parseWhen } from './dates.ts';
import type { Intent, IntentOf, TaskRef } from './intents.ts';
import {
  COMPLETE_PREFIXES,
  CONFIRM_NO_WORDS,
  CONFIRM_YES_WORDS,
  CREATE_VERBS,
  NEGATION_PREFIX_RE,
  POSTPONE_VERBS,
  UNDO_WORDS,
} from './vocabulary.ts';

export interface RuleContext {
  today: string;
  members: { id: string; display_name: string }[];
  /** Membro que enviou a mensagem (usado para resolver opções de responsável). */
  meId?: string | undefined;
  /** Estado da Missão de Treino; comandos curtos como "depois" só valem durante o treino. */
  training?: 'active' | 'paused' | undefined;
}

const CREATE_RE = new RegExp(`^(?:${CREATE_VERBS.join('|')})\\s*:?\\s+`);
const CONFIRM_YES_RE = new RegExp(`^(?:${CONFIRM_YES_WORDS.join('|')})$`);
const CONFIRM_NO_RE = new RegExp(`^(?:${CONFIRM_NO_WORDS.join('|')})$`);
const UNDO_RE = new RegExp(`^\\/?(?:${UNDO_WORDS.join('|')})$`);
const COMPLETE_PREFIX_RE = new RegExp(`^(?:${COMPLETE_PREFIXES.join('|')})\\s+(.+)$`);
const POSTPONE_RE = new RegExp(
  `^(?:${POSTPONE_VERBS.join('|')})\\s+(.+?)\\s+(?:para|pra)\\s+(.+)$`,
);

// Prefixos e sufixos que já dizem "tarefa da casa": nunca perguntam o módulo.
const HOME_PREFIX_RE =
  /^(?:\/nova|nova\s+tarefa|cri(?:ar|e|a)\s+(?:uma\s+)?tarefa|tarefa|precisamos|temos\s+que)\b/;
const HOME_SUFFIX_RE = /\s*\b(?:como\s+)?(?:uma\s+)?tarefa\s+da\s+casa\b/;

// Pedidos para o secretário ("me lembra de...", "criar um lembrete...") e comandos da Agenda criam item pessoal.
const PERSONAL_RE =
  /^(?:me\s+(?:lembr(?:a|e|ar)|avis(?:a|e|ar))(?!\s*(?:\d|um\b|uma\b|meia\b))|lembra-me|lembrar\s+de|agend(?:ar|a|e)|(?:(?:criar?|crie|adicionar?|add|anotar?|colocar?|marcar?|botar?|fazer|novo)\s+(?:um\s+)?)?(?:compromisso|lembrete)|pessoal)\b\s*[:,]?\s*(?:(?:de|do|da|dos|das|que|sobre)\s+)?/;
const AGENDA_SUFFIX_RE = /\s*\b(?:na|pra|para|a)\s+minha\s+agenda\b/;

const UNIT_MINUTES = (unit: string) =>
  unit.startsWith('min') ? 1 : unit.startsWith('h') ? 60 : 1440;
const AMOUNT = String.raw`(?:\d{1,3}|um|uma|meia)`;
const OFFSET = String.raw`${AMOUNT}\s*(?:minutos?|min|horas?|hrs?|h|dias?)\s+antes`;
const OFFSETS = String.raw`(${OFFSET}(?:\s*(?:,|e)\s*${OFFSET})*)`;
const REMIND_CLAUSE = new RegExp(
  String.raw`(?:\be\s+)?(?:\bme\s+)?\b(?:avis(?:a|e|ar)|(?:com\s+)?aviso\s+de)\s+(?:me\s+)?(?:de\s+)?${OFFSETS}`,
);
// Resposta a "quanto tempo antes?": "30 min antes" já basta, sem "me avisa".
const BARE_OFFSETS = new RegExp(String.raw`(?:^|\s)(?:com\s+)?${OFFSETS}`);

/** "me avisa 1 dia antes e 1 hora antes": antecedências em minutos (até 3) e o texto sem a frase. */
export function parseRemindBefore(text: string, bare = false): { offsets: number[]; rest: string } {
  const f = fold(text);
  const m = REMIND_CLAUSE.exec(f) ?? (bare ? BARE_OFFSETS.exec(f) : null);
  if (!m?.[1]) return { offsets: [], rest: text };
  const offsets = new Set<number>();
  for (const part of m[1].matchAll(
    new RegExp(String.raw`(${AMOUNT})\s*(minutos?|min|horas?|hrs?|h|dias?)\s+antes`, 'g'),
  )) {
    const amount =
      part[1] === 'meia' ? 0.5 : part[1] === 'um' || part[1] === 'uma' ? 1 : Number(part[1]);
    const minutes = amount * UNIT_MINUTES(part[2] ?? '');
    if (Number.isInteger(minutes) && minutes >= 5 && minutes <= 10080) offsets.add(minutes);
  }
  const rest = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`
    .replace(/\s+/g, ' ')
    .trim();
  return { offsets: [...offsets].sort((a, b) => a - b).slice(0, 3), rest };
}

function refFrom(rest: string): TaskRef {
  const r = rest.replace(/^(?:a|o|as|os|da|do|tarefa|missao|numero|n)\s+/, '').trim();
  return /^\d{1,2}$/.test(r) ? { index: Number(r) } : { query: r };
}

function firstName(name: string) {
  return normalizeText(name).split(' ')[0] ?? '';
}

function memberByName(name: string, ctx: RuleContext) {
  const n = normalizeText(name);
  return ctx.members.find(
    (m) => firstName(m.display_name) === n || normalizeText(m.display_name) === n,
  );
}

/** Responsável dito na frase ("pra mim", "pra Deise", "pros dois") e o texto sem essa parte. */
export function parseAssignee(text: string, ctx: RuleContext): { assignee?: string; rest: string } {
  const f = fold(text);
  const cut = (m: RegExpExecArray) =>
    `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();

  const me = /\b(?:(?:pra|para)\s+mim|comigo)\b/.exec(f);
  if (me) return { assignee: 'me', rest: cut(me) };
  const shared =
    /\b(?:(?:pra|para|pros|pras|com|entre)\s+(?:os\s+|as\s+|nos\s+)?(?:dois|duas|todos|ambos|casal)|compartilhad[ao]|coletiv[ao])\b/.exec(
      f,
    );
  if (shared) return { assignee: 'shared', rest: cut(shared) };
  for (const m of ctx.members) {
    const name = firstName(m.display_name);
    if (!name) continue;
    const re = new RegExp(String.raw`\b(?:pra|para|com|que)\s+(?:a\s+|o\s+)?${name}\b`);
    const hit = re.exec(f);
    if (hit) return { assignee: m.id, rest: cut(hit) };
  }
  return { rest: text };
}

function tidyTitle(text: string): string {
  const t = text
    .replace(/^[\s:,;-]+|[\s:,;-]+$/g, '')
    .replace(/\s+(?:e|,)$/i, '')
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Monta uma criação a partir de texto livre (título, data, hora, responsável, avisos).
 * `personal` cria na Agenda (sem responsável); `auto` pergunta se é lembrete (Agenda) ou tarefa
 * (Casa) sempre que não houver responsável; `home` (padrão) é tarefa da casa.
 */
export function buildCreate(
  text: string,
  ctx: RuleContext,
  mode: 'home' | 'personal' | 'auto' = 'home',
): Intent | null {
  let raw = text;
  let priority: 'high' | undefined;
  const urgent = /\burgente\b/.exec(fold(raw));
  if (urgent) {
    priority = 'high';
    raw = `${raw.slice(0, urgent.index)}${raw.slice(urgent.index + urgent[0].length)}`;
  }
  // Antes da data: "1 hora antes" seria lido como horário; recorrência antes de data avulsa.
  const remind = parseRemindBefore(raw);
  const rec = parseRecurrence(remind.rest);
  const when = parseWhen(rec.rest, ctx.today);
  const personal = mode === 'personal';
  const who = personal ? { rest: when.rest } : parseAssignee(when.rest, ctx);
  const title = tidyTitle(
    personal
      ? who.rest
          .replace(/^[\s:,;-]+/, '')
          .replace(/^(?:de|do|da|dos|das|que|sobre|para|pra)\s+/i, '')
      : who.rest,
  );
  // Sem título, só vale como pedido se já disse quando, recorrência ou se é da Agenda.
  if (!title && !personal && !when.date && !when.time && !rec.recurrence) return null;
  const assignee = personal ? undefined : (who as { assignee?: string }).assignee;
  const ask = mode === 'auto' && !assignee;
  return {
    type: 'create_task',
    ...(title && { title: title.slice(0, 200) }),
    ...(when.date && { date: when.date }),
    ...(when.time && { time: when.time }),
    ...(rec.recurrence && { recurrence: rec.recurrence }),
    ...(assignee && { assignee }),
    ...(priority && { priority }),
    ...(personal && { module: 'personal' }),
    ...(ask && { ask: true }),
    ...(remind.offsets.length > 0 && { remindBefore: remind.offsets }),
  } as Intent;
}

const SUMMARY_WEEKDAYS: Record<string, number> = {
  domingo: 0,
  dom: 0,
  segunda: 1,
  'segunda-feira': 1,
  seg: 1,
  terca: 2,
  'terca-feira': 2,
  ter: 2,
  quarta: 3,
  'quarta-feira': 3,
  qua: 3,
  quinta: 4,
  'quinta-feira': 4,
  qui: 4,
  sexta: 5,
  'sexta-feira': 5,
  sex: 5,
  sabado: 6,
  sab: 6,
};

function parseSummaryTime(raw: string): string | null {
  const m = /(?:^|\s)(?:as\s+)?(\d{1,2})(?::(\d{2})|h(\d{2})?)(?:\s|$)/.exec(raw);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? m[3] ?? '0');
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function parseSummaryPreference(n: string): IntentOf<'set_summary'> | null {
  const off =
    /^(?:desativar|desligar|parar|cancelar|sem)\s+(?:o\s+|a\s+)?(?:resumo\s+(diario|semanal)|agenda\s+(?:diaria|do dia))$/.exec(
      n,
    );
  if (off) {
    const kind = off[1] === 'diario' ? 'daily' : off[1] === 'semanal' ? 'weekly' : 'agenda';
    return { type: 'set_summary', kind, enabled: false };
  }
  const on =
    /^(?:(?:ativar|ligar|quero|receber)\s+(?:o\s+|a\s+)?)?(?:resumo\s+(diario|semanal)|agenda\s+(?:diaria|do dia))(?:\s+(.*))?$/.exec(
      n,
    );
  if (!on) return null;
  const kind = on[1] === 'diario' ? 'daily' : on[1] === 'semanal' ? 'weekly' : 'agenda';
  const rest = (on[2] ?? '').trim();
  const hasExplicitAction = /^(?:ativar|ligar|quero|receber)\b/.test(n);
  if (!hasExplicitAction && !rest) return null;

  const time = rest ? parseSummaryTime(rest) : null;
  let day: number | undefined;
  if (kind === 'weekly' && rest) {
    for (const [token, dow] of Object.entries(SUMMARY_WEEKDAYS)) {
      if (new RegExp(`(?:^|\\s)(?:no|na|todo|toda|aos?|as)?\\s*${token}(?:\\s|$)`).test(rest)) {
        day = dow;
        break;
      }
    }
  }
  if (!hasExplicitAction && !time && day === undefined) return null;
  return {
    type: 'set_summary',
    kind,
    enabled: true,
    ...(time && { time }),
    ...(day !== undefined && { day }),
  };
}

/** Comandos da Missão de Treino. Os curtos ("depois", "pular") só valem com o treino em curso. */
function parseTraining(n: string, ctx: RuleContext): Intent | null {
  const running = ctx.training !== undefined;
  if (/^(?:treino|missao de treino|(?:fazer|iniciar|comecar) (?:o )?treino|treinar)$/.test(n)) {
    return { type: 'training', action: 'start' };
  }
  if (/^(?:reiniciar|recomecar|refazer) (?:o )?treino$/.test(n)) {
    return { type: 'training', action: 'restart' };
  }
  if (/^(?:continuar|continua|retomar|retoma) (?:o )?treino$/.test(n)) {
    return { type: 'training', action: 'resume' };
  }
  if (ctx.training === 'paused' && /^(?:continuar|continua|retomar|retoma)$/.test(n)) {
    return { type: 'training', action: 'resume' };
  }
  if (
    /^(?:pausar|pausa) (?:o )?treino$/.test(n) ||
    (running && /^(?:depois|mais tarde)$/.test(n))
  ) {
    return { type: 'training', action: 'pause' };
  }
  if (
    /^(?:pular|sair d[oe]|parar|encerrar|cancelar) (?:o )?treino$/.test(n) ||
    (running && n === 'pular')
  ) {
    return { type: 'training', action: 'skip' };
  }
  if (running && /^(?:proximo|proxima|seguinte|avancar)(?: passo)?$/.test(n)) {
    return { type: 'training', action: 'next' };
  }
  return null;
}

export type BareAction = 'complete' | 'details' | 'cancel';
const BARE_ACTIONS: Record<string, BareAction> = {
  feito: 'complete',
  ver: 'details',
  cancelar: 'cancel',
};

/** "feito", "ver" ou "cancelar" sem número (o bot pergunta qual item). */
export function parseBareAction(text: string): BareAction | null {
  const m = /^\/?(feito|ver|cancelar)$/.exec(normalizeText(text));
  return m?.[1] ? (BARE_ACTIONS[m[1]] ?? null) : null;
}

/** Entende comandos comuns sem IA. Retorna null quando não reconhece. */
export function parseRules(text: string, ctx: RuleContext): Intent | null {
  // "feito3" vale como "feito 3".
  const n = normalizeText(text).replace(/^(\/?(?:feito|ver|cancelar))(\d{1,2})$/, '$1 $2');
  if (!n) return null;

  if (/^\d{1,2}$/.test(n)) return { type: 'choose', index: Number(n) };
  if (CONFIRM_YES_RE.test(n)) {
    return { type: 'confirm', yes: true };
  }
  if (CONFIRM_NO_RE.test(n)) {
    return { type: 'confirm', yes: false };
  }

  const help =
    /^(?:\/?ajuda|\/start|\/help|menu|comandos|me ensina|nao sei usar|o que voce faz|exemplos|como (?:faco|funciona|usar|uso)(?: .*)?)(?: (criar|consultar|concluir|fotos|lembretes|treino|agenda))?$/.exec(
      n,
    );
  if (help) {
    const topic = help[1] as 'criar' | undefined;
    return topic ? { type: 'help', topic } : { type: 'help' };
  }

  const training = parseTraining(n, ctx);
  if (training) return training;
  if (ctx.training === 'active' && /^\s*treino\s*:\s*\S/.test(fold(text))) {
    return buildCreate(text.slice(text.indexOf(':') + 1).trim(), ctx);
  }

  if (/^(?:modo serio|sem piadas?|\/serio)$/.test(n))
    return { type: 'set_persona', intensity: 'off' };
  if (/^(?:modo camarada|\/camarada)$/.test(n)) return { type: 'set_persona', intensity: 'full' };
  if (/^modo leve$/.test(n)) return { type: 'set_persona', intensity: 'light' };
  if (/^modo aprendiz$/.test(n)) return { type: 'set_guidance', mode: 'guided' };
  if (/^modo normal$/.test(n)) return { type: 'set_guidance', mode: 'normal' };

  if (UNDO_RE.test(n)) return { type: 'undo' };
  const summaryPref = parseSummaryPreference(n);
  if (summaryPref) return summaryPref;
  if (/^(?:\/?resumo|balanco|assembleia)(?: da semana)?$/.test(n))
    return { type: 'weekly_summary' };

  if (
    /^(?:\/?agenda|\/?compromissos|minha agenda|meus compromissos|meus eventos|ver agenda|abrir agenda|o que tenho na agenda)$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'agenda' };
  }
  if (
    /^(?:\/?hoje|hj|o que (?:tem|temos|vence) (?:pra |para )?(?:hoje|hj)|(?:tem )?o que (?:pra |para )?(?:hoje|hj)|(?:pra|para) (?:hoje|hj)|tarefas de hoje|compromissos de hoje)$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'today' };
  }
  if (
    /^(?:\/?pendentes|pendencias|o que falta(?: fazer)?|o que (?:tem|temos|ha) (?:pra|para) fazer|tem o que (?:pra|para) fazer|\/?tarefas|lista|minha lista|ver (?:tarefas|lista)|mostrar tarefas|quais sao as tarefas|plano|missoes|\/lista)$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'open' };
  }
  if (
    /^(?:\/?atrasadas?|atrasos|vencidas|o que (?:esta|ta) atrasado|o que venceu|tem (?:algo|tarefa) atrasad[oa]|quais estao atrasadas)$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'overdue' };
  }
  if (
    /^(?:o que (?:vence|tem) )?(?:essa|esta|nesta|nessa|na|da) semana$|^tarefas da semana$|^\/semana$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'due_week' };
  }
  if (
    /^(?:\/?concluidas|o que foi (?:feito|concluido)(?: (?:essa|esta|nesta) semana)?|vitorias)$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'completed_week' };
  }
  if (
    /^(?:\/?minhas(?: tarefas| pendencias)?|tarefas minhas|o que (?:esta|ta) comigo|o que e meu|quais tarefas estao comigo|comigo)$/.test(
      n,
    )
  ) {
    return { type: 'list_tasks', view: 'mine' };
  }
  if (/^(?:tarefas )?(?:compartilhadas|dos dois|de todos)$/.test(n)) {
    return { type: 'list_tasks', view: 'shared' };
  }
  if (/^(?:tarefas |mostre as tarefas |o que tem )?com fotos?$/.test(n)) {
    return { type: 'list_tasks', view: 'with_photos' };
  }
  const by =
    /^o que (?:a |o )?(\S+) (?:concluiu|fez|terminou)(?: (?:essa|esta|nesta) semana)?$/.exec(n);
  if (by?.[1]) {
    const m = memberByName(by[1], ctx);
    if (m) return { type: 'list_tasks', view: 'completed_by', memberId: m.id };
  }
  const of = /^(?:tarefas|o que esta|o que ta) (?:da|do|com a|com o|com) (\S+)$/.exec(n);
  if (of?.[1]) {
    const m = memberByName(of[1], ctx);
    if (m) return { type: 'list_tasks', view: 'member', memberId: m.id };
  }

  if (!NEGATION_PREFIX_RE.test(n)) {
    const done = COMPLETE_PREFIX_RE.exec(n);
    if (done?.[1]) return { type: 'complete_task', ref: refFrom(done[1]) };
    const doneAfter = /^(.+?)\s+(?:feita|feito|concluida|concluido|pronta|pronto|ok)$/.exec(n);
    if (doneAfter?.[1] && !/\b(?:nao|nem|nunca)\s*(?:esta|ta)?$/.test(doneAfter[1])) {
      return { type: 'complete_task', ref: refFrom(doneAfter[1]) };
    }
  }

  const reopen = /^(?:\/?reabrir|reabre|reabra)\s+(.+)$/.exec(n);
  if (reopen?.[1]) return { type: 'reopen_task', ref: refFrom(reopen[1]) };
  const cancel =
    /^(?:\/?cancelar|cancela|cancele|apagar|apaga|remover|remove|excluir|exclui)\s+(.+)$/.exec(n);
  if (cancel?.[1]) return { type: 'cancel_task', ref: refFrom(cancel[1]) };
  const details = /^\/?(?:detalhes|ver|mostrar|mostra|abrir|abre)\s+(.+)$/.exec(n);
  if (details?.[1]) return { type: 'task_details', ref: refFrom(details[1]) };

  const postpone = POSTPONE_RE.exec(n);
  if (postpone?.[1] && postpone[2]) {
    const when = parseWhen(postpone[2], ctx.today);
    if (when.date || when.time) {
      return {
        type: 'update_task',
        ref: refFrom(postpone[1].replace(/^(?:o )?prazo (?:de |da |do )?/, '')),
        ...(when.date && { date: when.date }),
        ...(when.time && { time: when.time }),
      };
    }
  }

  const folded = fold(text.trim());
  const personal = PERSONAL_RE.exec(folded);
  if (personal) return buildCreate(text.trim().slice(personal[0].length), ctx, 'personal');
  const agendaSuffix = AGENDA_SUFFIX_RE.exec(folded);
  if (agendaSuffix) {
    const t = text.trim();
    const rest = `${t.slice(0, agendaSuffix.index)} ${t.slice(agendaSuffix.index + agendaSuffix[0].length)}`;
    return buildCreate(rest.trim(), ctx, 'personal');
  }
  const homeSuffix = HOME_SUFFIX_RE.exec(folded);
  if (homeSuffix) {
    const t = text.trim();
    const rest = `${t.slice(0, homeSuffix.index)} ${t.slice(homeSuffix.index + homeSuffix[0].length)}`;
    return buildCreate(rest.trim(), ctx, 'home');
  }
  const create = CREATE_RE.exec(folded);
  if (create) {
    const mode = HOME_PREFIX_RE.test(create[0].trim()) ? 'home' : 'auto';
    return buildCreate(text.trim().slice(create[0].length), ctx, mode);
  }
  // Recorrência explícita sem verbo inicial ("toda segunda lavar o banheiro", "todo dia 5 pagar internet").
  if (parseRecurrence(text.trim()).recurrence) {
    return buildCreate(text.trim(), ctx, 'auto');
  }

  return null;
}

const TIME_MENTION_RE =
  /\b\d{1,2}\s*(?:h(?:\d{2})?|:\d{2}|horas?)(?:\s+(?:da|de)\s+(?:manha|tarde|noite))?(?![\p{L}\d])|\b\d{1,2}\s+(?:da|de)\s+(?:manha|tarde|noite)\b|\bmeio[\s-]dia\b|\b(?:de|da|a|pela|na)\s+(?:manha|tarde|noite)\b/gu;
const DATE_MENTION_RE =
  /\b(?:depois de amanha|amanha|hoje|domingo|segunda|terca|quarta|quinta|sexta|sabado)\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\bdia\s+\d{1,2}\b(?!\s*(?:h|:|horas?)\b)/g;
// "das 9h às 10h" é um horário só (intervalo), não dois itens.
const TIME_RANGE_RE =
  /\b(?:das?|de)\s+\d{1,2}\s*(?:h\d{0,2}|:\d{2})?\s+(?:as|a|ate)\s+\d{1,2}\s*(?:h\d{0,2}|:\d{2}|horas?)?/g;

/**
 * Mensagem com cara de vários pedidos: mais de uma linha, ou mais de um horário ou de um dia
 * ("me lembra de X às 9h, Y às 14h e Z de noite"). Antecedências de aviso não contam.
 */
export function looksCompound(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => /[\p{L}\d]/u.test(l));
  // "Me lembra amanhã:" na primeira linha é cabeçalho, não item.
  if (lines.length > 1 && /:\s*$/.test(lines[0] ?? '')) lines.shift();
  if (lines.length >= 2) return true;
  const f = fold(parseRemindBefore(text).rest).replace(TIME_RANGE_RE, ' ');
  const times = f.match(TIME_MENTION_RE)?.length ?? 0;
  const dates = f.match(DATE_MENTION_RE)?.length ?? 0;
  return times >= 2 || dates >= 2;
}

/** O que uma resposta ao rascunho muda: campos novos, "sem aviso", "sem horário" ou desistência. */
export interface DraftAnswer {
  title?: string;
  date?: string;
  time?: string;
  assignee?: string;
  /** `[]` = sem aviso antes, por escolha. */
  remindBefore?: number[];
  /** "sem prazo"/"sem horário": só vale para tarefa da casa. */
  noTime?: boolean;
  /** "dia todo": sem horário, com avisos às 8h, 12h e 16h. */
  allDay?: boolean;
  cancel?: boolean;
}

const DRAFT_CANCEL_RE =
  /^(?:cancela|cancelar|cancele|esquece|esqueca|deixa|deixa pra la|descarta|descartar|desisto|para|pare)$/;
const NO_REMIND_RE =
  /\b(?:sem (?:aviso|avisos|lembrete)|nao (?:precisa|quero) (?:de )?(?:aviso|avisos|avisar|lembrete|lembrar)|nao (?:me )?avis[ae]|nenhum aviso)\b/;
const NO_TIME_RE =
  /^(?:nao|nao tem|nenhum|sem (?:prazo|horario|hora|data)|tanto faz|qualquer hora)$/;
const ALL_DAY_RE = /\b(?:(?:o|para o|pro|pra o)\s+)?dia\s+(?:todo|inteiro)\b/;
const RENAME_RE =
  /^(?:titulo|nome|chama(?:r)? de|renomear? (?:para|pra)|muda(?:r)? o (?:nome|titulo) (?:para|pra))\s*:?\s+/;

const NO_REMIND_SHORT_RE = /^(?:nao|n|nenhum|nada)$/;
// Na pergunta do aviso, "30 min" vale como "30 min antes" (e não vira horário).
const BARE_AMOUNT_RE =
  /\b((?:\d{1,3}|um|uma|meia)\s*(?:minutos?|min|horas?|hrs?|h|dias?))\b(?!\s+antes)/giu;

/**
 * Lê a resposta enquanto há um rascunho aberto. `asking: 'title'` usa o texto como título;
 * `'time'` aceita a hora sozinha ("15", "9:30"); `'remind'` aceita "30 min", "1 h" ou "não".
 * "dia todo" vale fora do título. Campos não citados ficam de fora.
 */
export function parseDraftAnswer(
  text: string,
  ctx: RuleContext,
  asking: 'title' | 'when' | 'time' | 'remind' | 'assignee' | 'review',
  home: boolean,
): DraftAnswer {
  const n = normalizeText(text);
  if (DRAFT_CANCEL_RE.test(n)) return { cancel: true };
  if (asking === 'assignee' && home) {
    const others = ctx.members.filter((m) => m.id !== ctx.meId);
    if (/^(?:1|eu|mim|(?:pra|para) mim|comigo|minha|meu)$/.test(n)) return { assignee: 'me' };
    if (
      /^(?:2|coletiv[ao]|compartilhad[ao]|(?:dos|pros|para os|pra os) dois|(?:das|pras|para as) duas|todos|ambos|casal|casa)$/.test(
        n,
      )
    ) {
      return { assignee: 'shared' };
    }
    const digit = /^([3-9])$/.exec(n);
    if (digit?.[1]) {
      const target = others[Number(digit[1]) - 3];
      if (target) return { assignee: target.id };
    }
    const byName = memberByName(n.replace(/^(?:pra|para|pro|com)\s+(?:a\s+|o\s+)?/, ''), ctx);
    if (byName) return { assignee: byName.id === ctx.meId ? 'me' : byName.id };
  }
  let input = text;
  if (asking === 'remind') {
    if (NO_REMIND_SHORT_RE.test(n)) return { remindBefore: [] };
    input = text.replace(BARE_AMOUNT_RE, '$1 antes');
  }
  if (asking !== 'title' && asking !== 'remind' && asking !== 'assignee' && NO_TIME_RE.test(n))
    return { noTime: true };
  // Na casa, "dia todo" continua sendo "sem horário"; na Agenda vira avisos às 8h, 12h e 16h.
  if (
    home &&
    asking !== 'title' &&
    asking !== 'assignee' &&
    /^(?:o )?dia (?:todo|inteiro)$/.test(n)
  )
    return { noTime: true };
  if (asking === 'time') {
    const bare = /^(?:as |a )?(\d{1,2})(?: (\d{2}))?$/.exec(n);
    const h = Number(bare?.[1]);
    const min = Number(bare?.[2] ?? 0);
    if (bare && h <= 23 && min <= 59) {
      return { time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
    }
  }

  const out: DraftAnswer = {};
  let raw = input.trim();
  if (asking !== 'title' && !home) {
    const allDay = ALL_DAY_RE.exec(fold(raw));
    if (allDay) {
      out.allDay = true;
      raw = `${raw.slice(0, allDay.index)} ${raw.slice(allDay.index + allDay[0].length)}`.trim();
    }
  }
  const folded = fold(raw);
  const noRemind = NO_REMIND_RE.exec(folded);
  if (noRemind) {
    out.remindBefore = [];
    raw = `${raw.slice(0, noRemind.index)} ${raw.slice(noRemind.index + noRemind[0].length)}`;
  } else {
    const remind = parseRemindBefore(raw, true);
    if (remind.offsets.length) out.remindBefore = remind.offsets;
    raw = remind.rest;
  }

  const rename = RENAME_RE.exec(fold(raw.trim()));
  if (rename) {
    const title = tidyTitle(raw.trim().slice(rename[0].length));
    if (title) out.title = title.slice(0, 200);
    return out;
  }

  const when = parseWhen(raw, ctx.today);
  if (when.date) out.date = when.date;
  if (when.time) out.time = when.time;
  const who = home ? parseAssignee(when.rest, ctx) : { rest: when.rest };
  if ('assignee' in who && who.assignee) out.assignee = who.assignee;
  if (asking === 'title') {
    const title = tidyTitle(who.rest.replace(/^(?:de|do|da|dos|das|que|sobre)\s+/i, ''));
    if (title) out.title = title.slice(0, 200);
  }
  return out;
}
