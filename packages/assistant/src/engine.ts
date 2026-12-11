import {
  DomainError,
  type AssistantStateStore,
  type MemberContext,
  type MemberService,
  type Task,
  type TaskResult,
  type TaskService,
} from '@camarada/db';
import {
  errorMessage,
  failureMessage,
  isNoop,
  panelText,
  resultMessage,
  type PanelEvent,
} from '@camarada/persona';
import {
  addDays,
  dayKey,
  dayStartUtc,
  formatDayLabel,
  formatDateTime,
  mondayWeekRange,
  normalizeText,
  startOfWeek,
  todayKey,
  zonedToUtcIso,
} from '@camarada/shared';
import { z } from 'zod';
import { fold } from './dates.ts';
import {
  createIntentSchema,
  intentSchema,
  MAX_BATCH,
  type Intent,
  type IntentOf,
  type TaskRef,
} from './intents.ts';
import type { ChatModel } from './model.ts';
import {
  agendaWeekHtmlMessages,
  agendaWeekReply,
  batchCard,
  batchCreatedCard,
  batchFallbackReply,
  batchQuestion,
  detailsCard,
  dividir_mensagens,
  draftCard,
  draftNeedsTime,
  draftQuestion,
  escapeHtml,
  formatOf,
  helpReply,
  modeReply,
  moduleQuestion,
  orderTasksForList,
  outOfScopeReply,
  summaryPreferenceReply,
  taskLine,
  taskListHtmlMessages,
  taskListReply,
  unknownReply,
  type BatchField,
  type DraftField,
  type DraftView,
  type ReplyContext,
} from './replies.ts';
import {
  buildCreate,
  looksCompound,
  parseBareAction,
  parseDraftAnswer,
  parseRules,
  type BareAction,
  type DraftAnswer,
  type RuleContext,
} from './rules.ts';
import {
  TIPS,
  TRAINING_TEXT,
  exitOfferText,
  stepPrompt,
  trainingDoneText,
  welcomeText,
  type TipKey,
} from './training.ts';

const MAX_LIST = 20;
const EXIT_AFTER_ACTIONS = 10;
const EXIT_AFTER_DAYS = 14;
const ACTIONS = ['complete', 'reopen', 'cancel', 'details', 'update'] as const;
type Action = (typeof ACTIONS)[number];

/** Verbo da ação, o que dizer enquanto ela não aconteceu e onde a tarefa foi procurada. */
const ACTION_TEXT: Record<Action, { verb: string; notDone: string; pool: string }> = {
  complete: { verb: 'concluir', notDone: 'concluí', pool: ' pendentes' },
  reopen: { verb: 'reabrir', notDone: 'reabri', pool: ' concluídas' },
  cancel: { verb: 'cancelar', notDone: 'cancelei', pool: ' pendentes' },
  update: { verb: 'alterar', notDone: 'alterei', pool: ' pendentes' },
  details: { verb: 'ver', notDone: '', pool: '' },
};

const tokenSchema = z.string().regex(/^[0-9a-f]{8}$/);
const undoTargetSchema = z.object({
  taskId: z.uuid().optional(),
  batchId: z.uuid().optional(),
  expectedUpdatedAt: z.string().optional(),
});
type UndoTarget = z.infer<typeof undoTargetSchema>;

const stateSchema = z.object({
  list: z.array(z.uuid()).max(MAX_LIST).optional(),
  /** Identifica a pergunta/cartão atual: botão de mensagem antiga não age. */
  token: tokenSchema.optional(),
  /** Identifica a última alteração desfazível: botão "Desfazer" antigo não desfaz outra ação. */
  undoToken: tokenSchema.optional(),
  /** Alvo exato do botão "Desfazer" (tarefa/estado ou lote), para nunca alterar outra tarefa. */
  undoTarget: undoTargetSchema.optional(),
  pending: z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal('choose'),
        action: z.enum(ACTIONS),
        ids: z.array(z.uuid()).min(1).max(MAX_LIST),
        update: z.unknown().optional(),
      }),
      z.object({
        kind: z.literal('confirm'),
        action: z.enum(['complete', 'cancel']),
        id: z.uuid(),
        title: z.string().max(200).optional(),
      }),
      z.object({ kind: z.literal('suggest'), options: z.array(intentSchema).min(1).max(5) }),
      z.object({ kind: z.literal('exit') }),
      z.object({
        /** "feito", "ver" ou "cancelar" sem número: espera o número do item. */
        kind: z.literal('pick'),
        action: z.enum(['complete', 'details', 'cancel']),
        /** Quantos itens a lista tinha quando a pergunta foi feita (botões). */
        count: z.number().int().min(1).max(MAX_LIST),
        expiresAt: z.iso.datetime(),
      }),
      z.object({
        kind: z.literal('draft'),
        /** Chave da mensagem que abriu o rascunho: a gravação usa uma derivada estável. */
        key: z.string().min(1).max(220),
        task: createIntentSchema,
        /** Tarefa da casa sem horário, por escolha ("sem prazo"/"sem horário"). */
        noTime: z.boolean().optional(),
        /** "Dia todo": sem horário, avisos às 8h, 12h e 16h. */
        allDay: z.boolean().optional(),
      }),
      z.object({
        kind: z.literal('batch'),
        /** Chave da mensagem com os vários pedidos: o lote é gravado com uma derivada estável. */
        key: z.string().min(1).max(220),
        items: z
          .array(
            z.object({
              task: createIntentSchema,
              noTime: z.boolean().optional(),
              allDay: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(MAX_BATCH),
        truncated: z.boolean().optional(),
      }),
    ])
    .optional(),
});
type State = z.infer<typeof stateSchema>;
type Pending = NonNullable<State['pending']>;
type Draft = Extract<Pending, { kind: 'draft' }>;
type Batch = Extract<Pending, { kind: 'batch' }>;
/** Um item em rascunho: o pedido e se "sem horário" ou "dia todo" foi escolhido. */
type DraftItem = Pick<Draft, 'task' | 'noTime' | 'allDay'>;

// Respostas do lote: tirar o item perguntado, tirar um item pelo número, mudar um item, Agenda/casa.
const SKIP_RE =
  /^(?:pula|pular|pule|tira (?:esse|este)|tirar (?:esse|este)|sem (?:esse|este)|remove (?:esse|este))$/;
const REMOVE_RE =
  /^(?:tira|tirar|remove|remover|apaga|apagar|exclui|excluir)\s+(?:o\s+|a\s+)?(?:item\s+)?(\d{1,2})$/;
const EDIT_RE = /^(?:item\s+)?(\d{1,2})\s*[:.)-]?\s+(\S[\s\S]*)$/;
// "item 3 às 15h e item 4 às 20h": corta antes de cada número de item.
const ITEM_SPLIT_RE = /\s*(?:[,;\n]|\s+e\s+)\s*(?=(?:item\s+)?\d{1,2}(?!\d))/iu;
const ITEM_FILLER_RE = /^(?:é|e|eh|=|fica|vai ser|será|sera)\s+/iu;
const MODULE_RE =
  /^(?:(?:na|no|pra|para|a|e)\s+)?(?:minha\s+)?(agenda|pessoal|compromisso|lembrete|casa|tarefa(?: da casa)?)$/;

/** Aviso usado quando a antecedência não foi perguntada (ex.: pedido completo da IA). */
const DEFAULT_REMIND_MINUTES = 60;
/** "Dia todo" vence às 23:59: avisos à meia-noite e às 8h (23h59 e 15h59 antes). */
const ALL_DAY_OFFSETS = [959, 1439];

/** Tempo para responder o número depois de "feito"/"ver"/"cancelar" sem número. */
export const PICK_TTL_MS = 2 * 60_000;

type LetterCode = 'y' | 'n' | 'c' | 'k' | 't' | 'h' | 'p' | 'm' | 'u' | 'q' | 'r' | 'o' | 'a';
type DigitCode =
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '10'
  | '11'
  | '12'
  | '13'
  | '14'
  | '15'
  | '16'
  | '17'
  | '18'
  | '19'
  | '20';
export type QuickActionCode = LetterCode | DigitCode;

export interface QuickAction {
  label: string;
  /** Texto equivalente (usado por canais sem callback, como o chat do painel). */
  text: string;
  /** Código compacto para callback do Telegram (`a:<code>:<token>`). */
  code: QuickActionCode;
  token: string;
}

const LETTER_TO_TEXT: Record<LetterCode, string> = {
  y: 'sim',
  n: 'não',
  c: 'cancela',
  k: 'pula',
  t: 'sem prazo',
  h: 'sem horário',
  p: 'agenda',
  m: 'casa',
  u: 'desfazer',
  q: '15 min',
  r: '30 min',
  o: '1 h',
  a: 'dia todo',
};

const DIGIT_CODES = Array.from({ length: MAX_LIST }, (_, i) => String(i + 1) as DigitCode);
/** Escolhas numeradas comuns (sugestões, tarefas parecidas) mostram no máximo 5 botões. */
const MAX_CHOICE_BUTTONS = 5;

function actionText(code: QuickActionCode): string {
  return code in LETTER_TO_TEXT ? LETTER_TO_TEXT[code as LetterCode] : code;
}

export interface AssistantDeps {
  tasks: TaskService;
  members: MemberService;
  state: AssistantStateStore;
  model?: ChatModel | null;
  /** Relógio injetável (para testes determinísticos); padrão = `new Date()`. */
  now?: () => Date;
}

export interface AssistantInput {
  member: MemberContext;
  text: string;
  /** Chave de idempotência da mensagem (ex.: "web:<uuid>", "telegram:<chat>:<id>"). */
  key: string;
}

export interface AssistantActionInput {
  member: MemberContext;
  code: QuickActionCode;
  token: string;
  key: string;
}

export interface AssistantReply {
  reply: string;
  /** Mensagens em HTML escapado para o Telegram (`parse_mode: 'HTML'`), já divididas no limite de 4096 chars. */
  telegramMessages?: string[];
  intent: string;
  usedAi: boolean;
  /** Algo foi gravado (o painel deve recarregar). */
  changed: boolean;
  /** Linhas de botões rápidos (confirmação, cancelar, pular, desfazer). */
  actions?: QuickAction[][];
}

export interface AssistantActionReply extends AssistantReply {
  /** Verdadeiro quando o botão pertence a uma mensagem antiga ou já resolvida. */
  stale?: boolean;
}

interface Turn {
  member: MemberContext;
  key: string;
  today: string;
  rc: ReplyContext;
  state: State;
  next: State;
  changed: boolean;
  /** Verdadeiro quando a mensagem gerou uma alteração de tarefa que pode ser desfeita. */
  undoable: boolean;
  /** Alvo exato da ação desfazível gerada neste turno. */
  undoTarget?: UndoTarget;
  /** Alvo pedido pelo botão "Desfazer" quando acionado via handleAction. */
  requestedUndoTarget?: UndoTarget;
  /** "active" com o treino em curso, "paused" se pausado, ausente sem treino. */
  training: 'active' | 'paused' | undefined;
  /** O que aconteceu nesta mensagem, para avançar o treino e escolher a dica. */
  event?: 'create' | 'list' | 'complete' | 'summary' | 'next';
  tutorialTask?: boolean;
  tip?: TipKey;
  /** Versão HTML escapada da resposta para o Telegram, quando aplicável (ex.: /agenda). */
  telegramMessages?: string[];
  /** Gravação em andamento: se falhar sem resposta, o resultado é incerto. */
  attempt?:
    { event: PanelEvent | null; title?: string; module?: string; count?: number } | undefined;
  /** Módulo do item em que se está agindo; entra no texto de falha ("compromisso", não "tarefa"). */
  subject?: string | undefined;
}

const MAX_TEXT = 1000;

function guidedLongEnough(m: MemberContext['member']): boolean {
  const since = Date.parse(m.guidance_since);
  return (
    m.guided_actions >= EXIT_AFTER_ACTIONS || Date.now() - since >= EXIT_AFTER_DAYS * 86_400_000
  );
}
function trainingOf(m: MemberContext['member']): Turn['training'] {
  return m.tutorial_step ? (m.tutorial_paused ? 'paused' : 'active') : undefined;
}

export function createAssistant(deps: AssistantDeps) {
  const now = () => deps.now?.() ?? new Date();
  const scopeOf = (t: Turn) => ({
    householdId: t.member.member.household_id,
    actorMemberId: t.member.member.id,
  });

  async function loadState(member: MemberContext): Promise<State> {
    try {
      const raw = await deps.state.get({
        householdId: member.member.household_id,
        memberId: member.member.id,
      });
      const parsed = stateSchema.safeParse(raw ?? {});
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  function newToken(): string {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }

  function isModuleSuggest(options: Intent[]): boolean {
    return (
      options.length === 2 &&
      options[0]?.type === 'create_task' &&
      options[0].module === 'personal' &&
      options[1]?.type === 'create_task' &&
      !options[1].module
    );
  }

  function assigneeButtons(member: MemberContext, token: string): QuickAction[] {
    const others = member.members.filter((m) => m.id !== member.member.id);
    const row: QuickAction[] = [
      { label: '👤 Pra mim', text: 'pra mim', code: '1', token },
      { label: '👥 Coletiva', text: 'coletiva', code: '2', token },
    ];
    others.slice(0, 3).forEach((m, i) => {
      const code = DIGIT_CODES[i + 2] ?? '3';
      const name = m.display_name.split(' ')[0] ?? m.display_name;
      row.push({ label: `👤 ${name}`, text: name, code, token });
    });
    return row;
  }

  function actionsForPending(p: Pending, token: string, member: MemberContext): QuickAction[][] {
    const btn = (label: string, code: QuickActionCode): QuickAction => ({
      label,
      text: actionText(code),
      code,
      token,
    });
    switch (p.kind) {
      case 'draft': {
        const field = draftField(p);
        if (field === null) return [[btn('✅ Criar', 'y'), btn('❌ Descartar', 'n')]];
        if (p.task.module !== 'personal' && field === 'when') {
          return [[btn('Sem prazo', 't'), btn('❌ Cancelar', 'c')]];
        }
        if (p.task.module !== 'personal' && field === 'time') {
          return [[btn('Sem horário', 'h'), btn('❌ Cancelar', 'c')]];
        }
        if (field === 'time') return [[btn('🌞 Dia todo', 'a'), btn('❌ Cancelar', 'c')]];
        if (field === 'remind') {
          return [
            [btn('15 min', 'q'), btn('30 min', 'r'), btn('1 h', 'o')],
            [btn('🌞 Dia todo (meia-noite e 8h)', 'a')],
            [btn('❌ Cancelar', 'c')],
          ];
        }
        if (field === 'assignee') {
          return [assigneeButtons(member, token), [btn('❌ Cancelar', 'c')]];
        }
        return [[btn('❌ Cancelar', 'c')]];
      }
      case 'batch': {
        const pos = p.items.findIndex((it) => itemField(it) !== null);
        const item = p.items[pos];
        const field = item && itemField(item);
        if (!field) {
          const n = p.items.length;
          return [[btn(n > 1 ? `✅ Criar ${n}` : '✅ Criar', 'y'), btn('❌ Descartar', 'n')]];
        }
        const controls = [btn('⏭️ Pular item', 'k'), btn('❌ Cancelar', 'c')];
        if (field === 'module') {
          return [[btn('📅 Lembrete (Agenda)', 'p'), btn('🏠 Tarefa (Casa)', 'm')], controls];
        }
        if (item.task.module !== 'personal' && field === 'when') {
          return [[btn('Sem prazo', 't')], controls];
        }
        if (item.task.module !== 'personal' && field === 'time') {
          return [[btn('Sem horário', 'h')], controls];
        }
        if (field === 'time') return [[btn('🌞 Dia todo', 'a')], controls];
        if (field === 'remind') {
          return [
            [btn('15 min', 'q'), btn('30 min', 'r'), btn('1 h', 'o')],
            [btn('🌞 Dia todo (meia-noite e 8h)', 'a')],
            controls,
          ];
        }
        if (field === 'assignee') {
          return [assigneeButtons(member, token), controls];
        }
        return [controls];
      }
      case 'confirm':
        return [[btn('✅ Sim', 'y'), btn('❌ Não', 'n')]];
      case 'exit':
        return [[btn('✅ Desligar dicas', 'y'), btn('❌ Manter', 'n')]];
      case 'suggest':
        if (isModuleSuggest(p.options)) {
          return [[btn('📅 Lembrete (Agenda)', '1'), btn('🏠 Tarefa (Casa)', '2')]];
        }
        return [
          p.options
            .slice(0, MAX_CHOICE_BUTTONS)
            .map((_, i) => btn(String(i + 1), DIGIT_CODES[i] ?? '1')),
        ];
      case 'choose':
        return [
          p.ids
            .slice(0, MAX_CHOICE_BUTTONS)
            .map((_, i) => btn(String(i + 1), DIGIT_CODES[i] ?? '1')),
        ];
      case 'pick': {
        const rows: QuickAction[][] = [];
        const codes = DIGIT_CODES.slice(0, p.count);
        for (let i = 0; i < codes.length; i += 5) {
          rows.push(codes.slice(i, i + 5).map((c) => btn(c, c)));
        }
        return rows;
      }
    }
  }

  async function finalize(
    turn: Turn,
    reply: string,
    intent: string,
    usedAi: boolean,
  ): Promise<AssistantReply> {
    const actions: QuickAction[][] = [];
    const { pending } = turn.next;
    if (pending) {
      const token = newToken();
      turn.next = { ...turn.next, token };
      actions.push(...actionsForPending(pending, token, turn.member));
    }
    if (turn.undoable) {
      const undoToken = newToken();
      turn.next = {
        ...turn.next,
        undoToken,
        ...(turn.undoTarget && { undoTarget: turn.undoTarget }),
      };
      actions.push([{ label: '↩️ Desfazer', text: 'desfazer', code: 'u', token: undoToken }]);
    } else if (intent !== 'undo' && !turn.changed && turn.state.undoToken) {
      turn.next = {
        ...turn.next,
        undoToken: turn.state.undoToken,
        ...(turn.state.undoTarget && { undoTarget: turn.state.undoTarget }),
      };
    }
    await saveState(turn);
    return {
      reply,
      ...(turn.telegramMessages &&
        turn.telegramMessages.length > 0 && { telegramMessages: turn.telegramMessages }),
      intent,
      usedAi,
      changed: turn.changed,
      ...(actions.length > 0 && { actions }),
    };
  }

  async function handleAction(input: AssistantActionInput): Promise<AssistantActionReply> {
    const state = await loadState(input.member);
    const expected = input.code === 'u' ? state.undoToken : state.token;
    if (!expected || expected !== input.token) {
      return { reply: '', intent: 'stale', usedAi: false, changed: false, stale: true };
    }
    return handleWithTarget(
      {
        member: input.member,
        text: actionText(input.code),
        key: input.key,
      },
      input.code === 'u' ? state.undoTarget : undefined,
    );
  }

  async function handle(input: AssistantInput): Promise<AssistantReply> {
    return handleWithTarget(input, undefined);
  }

  async function handleWithTarget(
    input: AssistantInput,
    requestedUndoTarget: UndoTarget | undefined,
  ): Promise<AssistantReply> {
    const { member } = input;
    const tz = member.household.timezone;
    const turn: Turn = {
      member,
      key: input.key,
      today: todayKey(tz, now()),
      rc: {
        intensity: member.member.persona_intensity,
        tz,
        names: new Map(member.members.map((m) => [m.id, m.display_name])),
      },
      state: await loadState(member),
      next: {},
      changed: false,
      undoable: false,
      ...(requestedUndoTarget && { requestedUndoTarget }),
      training: trainingOf(member.member),
    };
    const text = input.text.trim().slice(0, MAX_TEXT);
    const ruleCtx = {
      today: turn.today,
      members: member.members,
      meId: member.member.id,
      training: turn.training,
    };

    const waiting = turn.state.pending;
    if (waiting?.kind === 'pick' && Date.parse(waiting.expiresAt) <= now().getTime()) {
      turn.state = { ...turn.state };
      delete turn.state.pending;
    }

    const pending = turn.state.pending;
    if ((pending?.kind === 'draft' || pending?.kind === 'batch') && text) {
      turn.next = { ...(turn.state.list && { list: turn.state.list }) };
      let draftReply: string | null;
      try {
        draftReply =
          pending.kind === 'draft'
            ? await continueDraft(turn, pending, text, ruleCtx)
            : await continueBatch(turn, pending, text, ruleCtx);
      } catch (error) {
        draftReply = failureReply(turn, error);
      }
      if (draftReply !== null) {
        const type = pending.kind === 'draft' ? 'create_task' : 'create_batch';
        draftReply += await afterReply(turn, type);
        return finalize(turn, draftReply, type, false);
      }
    }

    if (pending?.kind === 'suggest' && isModuleSuggest(pending.options) && text) {
      const m = MODULE_RE.exec(normalizeText(text));
      if (m?.[1]) {
        const chosen = !/^(?:casa|tarefa)/.test(m[1]) ? pending.options[0] : pending.options[1];
        if (chosen) {
          turn.next = { ...(turn.state.list && { list: turn.state.list }) };
          let chosenReply: string;
          try {
            chosenReply = await dispatch(turn, chosen);
            chosenReply += await afterReply(turn, chosen.type);
          } catch (error) {
            chosenReply = failureReply(turn, error);
          }
          return finalize(turn, chosenReply, chosen.type, false);
        }
      }
    }

    const bare = text ? parseBareAction(text) : null;
    if (bare) {
      turn.next = { ...(turn.state.list && { list: turn.state.list }) };
      return finalize(turn, askPick(turn, bare), 'pick', false);
    }

    let intent = text ? parseRules(text, ruleCtx) : ({ type: 'help' } as Intent);
    let usedAi = false;
    // Vários pedidos numa mensagem: as regras leriam tudo como um item só; quem separa é a IA.
    const compound =
      text !== '' && (intent === null || intent.type === 'create_task') && looksCompound(text);
    if (compound || (!intent && deps.model)) {
      const ruled = intent;
      intent = null;
      if (deps.model) {
        usedAi = true;
        intent = await deps.model.interpret({
          text,
          today: turn.today,
          weekdayName: formatDayLabel(turn.today, { weekday: 'long' }),
          members: member.members,
          meId: member.member.id,
          ...(compound && { compound: true }),
        });
      }
      // Pedido com vários itens só aceita criação: "ajuda" ou "listar" aqui seria engano da IA.
      if (compound && intent?.type !== 'create_task' && intent?.type !== 'create_batch') {
        intent = null;
      }
      if (intent && compound) intent = withRuleModule(intent, ruled);
    }

    let reply: string;
    if (!intent && compound && pending?.kind === 'batch') {
      // Não entendeu a mensagem: o lote aberto continua, em vez de sumir sem aviso.
      reply = showBatch(turn, pending, 'Não entendi.');
    } else if (!intent && compound && pending?.kind === 'draft') {
      reply = showDraft(turn, pending, 'Não entendi.');
    } else if (!intent && compound) {
      // Sem IA, nada de criar um item com o texto inteiro: pede um por mensagem.
      turn.next = { ...(turn.state.list && { list: turn.state.list }) };
      reply = batchFallbackReply(turn.rc.intensity);
    } else if (!intent) {
      reply = suggest(turn, text);
    } else {
      // Manter a última lista entre mensagens; a pendência só vale para a resposta seguinte.
      turn.next = { ...(turn.state.list && { list: turn.state.list }) };
      try {
        reply = await dispatch(turn, intent);
        const extra = await afterReply(turn, intent.type);
        reply += extra;
        if (extra && turn.telegramMessages) {
          turn.telegramMessages = dividir_mensagens([
            ...turn.telegramMessages,
            escapeHtml(extra.trim()),
          ]);
        }
      } catch (error) {
        delete turn.telegramMessages;
        reply = failureReply(turn, error);
      }
    }

    return finalize(turn, reply, intent?.type ?? 'unknown', usedAi);
  }

  async function saveState(turn: Turn): Promise<void> {
    await deps.state
      .set(
        { householdId: turn.member.member.household_id, memberId: turn.member.member.id },
        turn.next,
      )
      .catch(() => console.warn('assistant_state_failed'));
  }

  function failureReply(turn: Turn, error: unknown): string {
    const code = error instanceof DomainError ? error.code : 'unexpected_error';
    const a = turn.attempt;
    if (!a && !['db_error', 'db_unavailable', 'unexpected_error'].includes(code)) {
      return errorMessage(code);
    }
    // Sem resposta do banco no meio de uma gravação, ela pode ter acontecido.
    const uncertain = a !== undefined && (code === 'db_unavailable' || code === 'unexpected_error');
    return failureMessage(turn.rc.intensity, {
      ...(a?.event && { event: a.event }),
      ...(a?.title && { title: a.title }),
      ...(a?.module && { module: a.module }),
      ...(a?.count && { count: a.count }),
      code,
      uncertain,
      channel: 'chat',
    });
  }

  /** Marca a gravação em curso para que uma falha sem resposta não seja dada como "nada mudou". */
  async function write<T>(
    turn: Turn,
    event: PanelEvent | null,
    title: string | undefined,
    fn: () => Promise<T>,
    count?: number,
  ): Promise<T> {
    turn.attempt = {
      event,
      ...(title !== undefined && { title }),
      ...(turn.subject && { module: turn.subject }),
      ...(count !== undefined && { count }),
    };
    const r = await fn();
    turn.attempt = undefined;
    return r;
  }

  /**
   * "Me lembra de X às 9h e Y às 14h": o prefixo já diz que é da Agenda, então os itens que a IA
   * deixou sem módulo vão para a Agenda, sem perguntar.
   */
  function withRuleModule(intent: Intent, ruled: Intent | null): Intent {
    if (ruled?.type !== 'create_task' || ruled.module !== 'personal') return intent;
    const personal = (t: IntentOf<'create_task'>): IntentOf<'create_task'> => {
      if (t.module) return t;
      const p = { ...t, module: 'personal' as const };
      delete p.ask;
      delete p.assignee;
      return p;
    };
    if (intent.type === 'create_task') return personal(intent);
    if (intent.type === 'create_batch') return { ...intent, items: intent.items.map(personal) };
    return intent;
  }

  /** As duas formas de gravar um pedido que pode ser Agenda ou casa. */
  function moduleOptions(intent: IntentOf<'create_task'>): Intent[] {
    const home = { ...intent };
    delete home.ask;
    const personal = { ...home, module: 'personal' as const };
    delete personal.assignee;
    return [personal, home];
  }

  function suggest(turn: Turn, text: string): string {
    const built = buildCreate(text, { today: turn.today, members: turn.member.members }, 'auto');
    const create = built?.type === 'create_task' && built.title ? built : null;
    const short = create && normalizeText(text).split(' ').length <= 12;
    const options: Intent[] = [
      ...(short && create.ask ? moduleOptions(create) : short ? [create] : []),
      { type: 'list_tasks', view: 'open' },
      { type: 'help' },
    ];
    turn.next = {
      ...(turn.state.list && { list: turn.state.list }),
      pending: { kind: 'suggest', options },
    };
    return unknownReply(turn.rc, options);
  }

  /** Textos extras depois da resposta: avanço do treino, boas-vindas, oferta de saída e dicas. */
  async function afterReply(turn: Turn, type: Intent['type']): Promise<string> {
    const m = turn.member.member;
    const scope = { householdId: m.household_id, actorMemberId: m.id };
    const seen = new Set(m.tips_seen);
    const mark = (tip: string) => deps.members.updateTraining(scope, { action: 'tip', tip });
    try {
      if (turn.training === 'active') return await advanceTraining(turn, scope);
      if (type === 'training' || type === 'help') {
        if (!seen.has('welcome')) await mark('welcome');
        return '';
      }
      if (turn.next.pending || m.guidance_mode !== 'guided') return '';
      const intensity = turn.rc.intensity;
      if (!seen.has('welcome')) {
        await mark('welcome');
        return `\n\n${welcomeText(m.display_name, intensity)}`;
      }
      if (!seen.has('exit_offer') && guidedLongEnough(m)) {
        await mark('exit_offer');
        turn.next = { ...turn.next, pending: { kind: 'exit' } };
        return `\n\n${exitOfferText(m.display_name, intensity)}`;
      }
      if (turn.tip && !seen.has(turn.tip)) {
        await mark(turn.tip);
        return `\n\n${TIPS[turn.tip]}`;
      }
    } catch {
      console.warn('training_update_failed');
    }
    return '';
  }

  async function advanceTraining(
    turn: Turn,
    scope: { householdId: string; actorMemberId: string },
  ): Promise<string> {
    const step = turn.member.member.tutorial_step ?? 0;
    const { event, tutorialTask } = turn;
    let to: number | null = null;
    if (step === 1 && event === 'create' && tutorialTask) to = 2;
    else if (step === 2 && event === 'list') to = 3;
    else if (step === 3 && event === 'next') to = 4;
    else if ((step === 3 || step === 4) && event === 'complete' && tutorialTask) to = 5;
    else if (step === 5 && event === 'summary') to = 6;
    if (to === null) return '';
    if (to > 5) {
      await deps.members.updateTraining(scope, { action: 'finish' });
      return `\n\n${trainingDoneText(turn.rc.intensity)}`;
    }
    await deps.members.updateTraining(scope, { action: 'step', step: to });
    return `\n\n${stepPrompt(to, turn.rc.intensity)}`;
  }

  async function trainingCommand(
    turn: Turn,
    action: IntentOf<'training'>['action'],
  ): Promise<string> {
    const m = turn.member.member;
    const scope = { householdId: m.household_id, actorMemberId: m.id };
    const intensity = turn.rc.intensity;
    const step = m.tutorial_step ?? 1;
    const update = (a: 'start' | 'pause' | 'resume' | 'finish') =>
      deps.members.updateTraining(scope, { action: a });
    const intro = intensity === 'full' ? 'Miau! Missão de Treino aceita. 🐱🚩\n' : '';

    switch (action) {
      case 'start':
        if (turn.training === 'active') {
          return `Você já está no treino.\n${stepPrompt(step, intensity)}`;
        }
        if (turn.training === 'paused') {
          await update('resume');
          return stepPrompt(step, intensity);
        }
        await update('start');
        return `${intro}${stepPrompt(1, intensity)}`;
      case 'restart':
        await update('start');
        return `${intro}${stepPrompt(1, intensity)}`;
      case 'pause':
        if (!turn.training) return TRAINING_TEXT.none;
        await update('pause');
        return TRAINING_TEXT.paused;
      case 'resume':
        if (turn.training === 'paused') await update('resume');
        else if (!turn.training) return TRAINING_TEXT.nonePaused;
        return stepPrompt(step, intensity);
      case 'skip':
        if (!turn.training) return TRAINING_TEXT.none;
        await update('finish');
        return TRAINING_TEXT.skipped;
      case 'next':
        if (turn.training === 'active' && step === 3) {
          turn.event = 'next';
          return 'Ok, vamos em frente.';
        }
        return TRAINING_TEXT.notNow;
    }
  }

  async function dispatch(turn: Turn, intent: Intent): Promise<string> {
    switch (intent.type) {
      case 'training':
        return trainingCommand(turn, intent.action);
      case 'help':
        return helpReply(turn.rc.intensity, intent.topic);
      case 'out_of_scope':
        return outOfScopeReply(turn.rc.intensity);
      case 'set_persona': {
        await write(turn, null, undefined, () =>
          deps.members.updatePreferences(
            { householdId: turn.member.member.household_id, actorMemberId: turn.member.member.id },
            { personaIntensity: intent.intensity },
          ),
        );
        turn.changed = true;
        return modeReply(intent.intensity);
      }
      case 'set_guidance': {
        await write(turn, null, undefined, () =>
          deps.members.updatePreferences(
            { householdId: turn.member.member.household_id, actorMemberId: turn.member.member.id },
            { guidanceMode: intent.mode },
          ),
        );
        turn.changed = true;
        return intent.mode === 'guided'
          ? 'Modo Aprendiz ligado: vou confirmar antes de concluir ou cancelar e dar dicas.'
          : 'Modo Aprendiz desligado. A ajuda continua disponível: diga "ajuda".';
      }
      case 'set_summary': {
        const current = turn.member.member.summaries;
        const summaries =
          intent.kind === 'daily'
            ? {
                dailyEnabled: intent.enabled,
                ...(intent.time && { dailyTime: intent.time }),
              }
            : intent.kind === 'agenda'
              ? {
                  agendaEnabled: intent.enabled,
                  ...(intent.time && { agendaTime: intent.time }),
                }
              : {
                  weeklyEnabled: intent.enabled,
                  ...(intent.time && { weeklyTime: intent.time }),
                  ...(intent.day !== undefined && { weeklyDay: intent.day }),
                };
        await write(turn, null, undefined, () =>
          deps.members.updatePreferences(
            { householdId: turn.member.member.household_id, actorMemberId: turn.member.member.id },
            { summaries },
          ),
        );
        turn.changed = true;
        const time =
          intent.time ??
          (intent.kind === 'daily'
            ? current.daily_time
            : intent.kind === 'agenda'
              ? current.agenda_time
              : current.weekly_time);
        const day = intent.kind === 'weekly' ? (intent.day ?? current.weekly_day) : undefined;
        return summaryPreferenceReply(turn.rc.intensity, {
          kind: intent.kind,
          enabled: intent.enabled,
          time,
          ...(day !== undefined && { day }),
        });
      }
      case 'create_task':
        return createTask(turn, intent);
      case 'create_batch':
        return showBatch(turn, {
          kind: 'batch',
          key: turn.key,
          items: intent.items.map((task) => ({ task })),
          ...(intent.truncated && { truncated: true }),
        });
      case 'list_tasks':
        return listTasks(turn, intent);
      case 'weekly_summary':
        return summary(turn);
      case 'undo': {
        const target = turn.requestedUndoTarget;
        const r = await write(turn, 'undone', undefined, () =>
          deps.tasks.undoLastAction({
            ...scopeOf(turn),
            ...(target?.taskId && { taskId: target.taskId }),
            ...(target?.batchId && { batchId: target.batchId }),
            ...(target?.expectedUpdatedAt && { expectedUpdatedAt: target.expectedUpdatedAt }),
            idempotencyKey: turn.key,
          }),
        );
        return result(turn, r, 'undone');
      }
      case 'complete_task':
        return withRef(turn, 'complete', intent.ref);
      case 'reopen_task':
        return withRef(turn, 'reopen', intent.ref);
      case 'cancel_task':
        return withRef(turn, 'cancel', intent.ref);
      case 'task_details':
        return withRef(turn, 'details', intent.ref);
      case 'update_task':
        return withRef(turn, 'update', intent.ref, intent);
      case 'choose':
        return choose(turn, intent.index);
      case 'confirm':
        return confirm(turn, intent.yes);
    }
  }

  function dueAt(turn: Turn, date?: string, time?: string): string | undefined {
    if (!date && !time) return undefined;
    const tz = turn.rc.tz;
    if (date) return zonedToUtcIso(date, time ?? '23:59', tz);
    const todayAt = zonedToUtcIso(turn.today, time ?? '23:59', tz);
    return new Date(todayAt) > now()
      ? todayAt
      : zonedToUtcIso(addDays(turn.today, 1), time ?? '23:59', tz);
  }

  function assigneeId(turn: Turn, a?: string): string | null | undefined {
    if (a === undefined) return undefined;
    if (a === 'me') return turn.member.member.id;
    if (a === 'shared') return null;
    return turn.member.members.some((m) => m.id === a) ? a : undefined;
  }

  async function createTask(turn: Turn, intent: IntentOf<'create_task'>): Promise<string> {
    if (intent.ask) {
      const options = moduleOptions(intent);
      turn.next = {
        ...(turn.state.list && { list: turn.state.list }),
        pending: { kind: 'suggest', options },
      };
      return moduleQuestion(turn.rc, intent.title ?? '');
    }
    // O passo 1 do treino ensina a criar: grava direto para o tutorial seguir curto.
    const tutorial =
      intent.module !== 'personal' &&
      turn.training === 'active' &&
      turn.member.member.tutorial_step === 1;
    if (tutorial && intent.title) {
      return (await saveCreate(turn, { ...intent, title: intent.title }, turn.key)).reply;
    }
    const task = { ...intent };
    delete task.ask;
    return showDraft(turn, { kind: 'draft', key: turn.key, task });
  }

  /** O que ainda falta perguntar; `null` = pronto para o cartão de revisão. */
  function draftField(d: DraftItem): DraftField | null {
    if (!d.task.title) return 'title';
    const personal = d.task.module === 'personal';
    if (!d.allDay && !(d.noTime && !personal)) {
      if (!d.task.date && !d.task.time && !d.task.recurrence) return 'when';
      if (!d.task.time) return 'time';
    }
    // Agenda com horário e sem aviso escolhido: pergunta a antecedência (15 min, 30 min, 1 h ou dia todo).
    if (personal && !d.allDay && d.task.remindBefore === undefined) return 'remind';
    // Tarefa da casa sem responsável definido: passo final antes do cartão de revisão.
    if (!personal && d.task.assignee === undefined) return 'assignee';
    return null;
  }

  /** No lote, a dúvida entre Agenda e casa vem antes do resto. */
  function itemField(d: DraftItem): BatchField | null {
    return d.task.ask ? 'module' : draftField(d);
  }

  function draftRemind(d: DraftItem): number[] {
    if (d.allDay) return d.task.remindBefore ?? ALL_DAY_OFFSETS;
    return d.task.remindBefore ?? (d.task.time ? [DEFAULT_REMIND_MINUTES] : []);
  }

  /** Prazo do item: "dia todo" vence às 23:59 do dia escolhido (hoje, se não houver data). */
  function draftDue(turn: Turn, d: DraftItem): string | undefined {
    return d.allDay
      ? dueAt(turn, d.task.date ?? turn.today)
      : dueAt(turn, d.task.date, d.task.time);
  }

  /**
   * "Dia todo" só avisa nos horários escolhidos (meia-noite e 8h), sem aviso às 23:59.
   * Compromissos da Agenda também usam modo `custom` (sem 24 h antes nem atraso diário das tarefas).
   */
  function alertConfig(d: DraftItem) {
    if (d.allDay) return { reminderMode: 'custom' as const, remindAtDue: false };
    if (d.task.module === 'personal') return { reminderMode: 'custom' as const, remindAtDue: true };
    return {};
  }

  function draftView(turn: Turn, d: DraftItem): DraftView {
    const personal = d.task.module === 'personal';
    const recurrenceTime = d.task.recurrence
      ? d.allDay
        ? '23:59'
        : (d.task.time ?? '09:00')
      : undefined;
    return {
      title: d.task.title ?? '',
      personal,
      dueAt: d.task.recurrence ? undefined : draftDue(turn, d),
      assignee: personal ? null : (assigneeId(turn, d.task.assignee) ?? null),
      remindBefore: draftRemind(d),
      priority: d.task.priority,
      recurrence: d.task.recurrence,
      recurrenceTime,
    };
  }

  /** Mantém o rascunho aberto e mostra a próxima pergunta ou o cartão para revisar. */
  function showDraft(turn: Turn, d: Draft, prefix?: string): string {
    turn.next = { ...(turn.state.list && { list: turn.state.list }), pending: d };
    const personal = d.task.module === 'personal';
    const field = draftField(d);
    const body = field
      ? draftQuestion(turn.rc, field, {
          title: d.task.title,
          personal,
          date: d.task.date,
          recurrence: d.task.recurrence,
        })
      : draftCard(turn.rc, draftView(turn, d));
    return prefix ? `${prefix}\n\n${body}` : body;
  }

  function discardDraft(d: Draft): string {
    return `Ok, descartei${d.task.title ? ` "${d.task.title}"` : ' o rascunho'}. Nada foi criado.`;
  }

  /** Aplica a resposta ao item; `edited` = algo mudou. */
  function applyAnswer<T extends DraftItem>(d: T, a: DraftAnswer): { item: T; edited: boolean } {
    const task = { ...d.task };
    const item: T = { ...d, task };
    let edited = false;
    if (a.title) {
      task.title = a.title;
      edited = true;
    }
    if (a.date) {
      task.date = a.date;
      edited = true;
    }
    if (a.time) {
      task.time = a.time;
      delete item.noTime;
      if (item.allDay) {
        delete item.allDay;
        delete task.remindBefore;
      }
      edited = true;
    }
    if (a.assignee) {
      task.assignee = a.assignee;
      edited = true;
    }
    if (a.allDay && !a.time) {
      delete task.time;
      delete task.remindBefore;
      delete item.noTime;
      item.allDay = true;
      edited = true;
    }
    if (a.remindBefore) {
      task.remindBefore = a.remindBefore;
      edited = true;
    }
    if (a.noTime) {
      delete task.time;
      delete item.allDay;
      item.noTime = true;
      edited = true;
    }
    return { item, edited };
  }

  /**
   * Resposta com um rascunho aberto: completa o que falta, edita, confirma ou descarta.
   * `null` = a mensagem é outro pedido; o rascunho é deixado de lado e o fluxo normal segue.
   */
  async function continueDraft(
    turn: Turn,
    d: Draft,
    text: string,
    ruleCtx: RuleContext,
  ): Promise<string | null> {
    if (looksCompound(text)) return null;
    const field = draftField(d);
    const personal = d.task.module === 'personal';
    const other = parseRules(text, ruleCtx);
    if (other?.type === 'confirm') {
      if (field === null) return other.yes ? commitDraft(turn, d) : discardDraft(d);
      if (field === 'title' && !other.yes) return discardDraft(d);
    }
    // Enquanto pergunta o título, qualquer texto viraria título: comandos vêm antes.
    // Um pedido de criação completo ("me lembra de X amanhã") troca o rascunho por um novo.
    const isCommand = other !== null && other.type !== 'confirm' && other.type !== 'choose';
    if ((field === 'title' && isCommand) || other?.type === 'create_task') return null;

    const a = parseDraftAnswer(text, ruleCtx, field ?? 'review', !personal);
    if (a.cancel) return discardDraft(d);
    if (a.noTime && personal) return showDraft(turn, d, draftNeedsTime());

    const { item, edited } = applyAnswer(d, a);
    if (edited) return showDraft(turn, item);
    // Nada aproveitável: outro pedido encerra o rascunho; o resto repete a pergunta.
    if (isCommand) return null;
    return showDraft(turn, d, 'Não entendi.');
  }

  /** Mantém o lote aberto e pergunta o que falta no primeiro item incompleto, ou mostra o cartão. */
  function showBatch(turn: Turn, b: Batch, prefix?: string): string {
    turn.next = { ...(turn.state.list && { list: turn.state.list }), pending: b };
    const pos = b.items.findIndex((it) => itemField(it) !== null);
    const item = b.items[pos];
    const field = item && itemField(item);
    const body =
      item && field
        ? batchQuestion(
            turn.rc,
            field,
            {
              title: item.task.title,
              personal: item.task.module === 'personal',
              date: item.task.date,
            },
            pos + 1,
            b.items.length,
          )
        : batchCard(
            turn.rc,
            b.items.map((it) => draftView(turn, it)),
            b.truncated,
          );
    return prefix ? `${prefix}\n\n${body}` : body;
  }

  function discardBatch(b: Batch): string {
    return b.items.length > 1
      ? `Ok, descartei os ${b.items.length} itens. Nada foi criado.`
      : discardDraft({
          kind: 'draft',
          key: b.key,
          task: b.items[0]?.task ?? { type: 'create_task' },
        });
  }

  function removeItem(turn: Turn, b: Batch, index: number): string {
    const removed = b.items[index];
    if (!removed) return showBatch(turn, b, `Não há item ${index + 1}.`);
    const items = b.items.filter((_, i) => i !== index);
    const what = removed.task.title ? `"${removed.task.title}"` : 'o item';
    if (items.length === 0) return `Ok, tirei ${what}. Nada foi criado.`;
    return showBatch(turn, { ...b, items }, `Ok, tirei ${what}.`);
  }

  function setModule(d: DraftItem, personal: boolean): DraftItem {
    const task = { ...d.task };
    delete task.ask;
    if (personal) {
      task.module = 'personal';
      delete task.assignee;
    } else delete task.module;
    return { ...d, task };
  }

  /** Muda itens do lote com as respostas; `null` = a mensagem é outro pedido. */
  function editItems(
    turn: Turn,
    b: Batch,
    edits: { index: number; text: string; asking: DraftField | 'review' }[],
    ruleCtx: RuleContext,
    isCommand: boolean,
  ): string | null {
    let items = b.items;
    for (const { index, text, asking } of edits) {
      const d = items[index];
      if (!d) return showBatch(turn, b, `Não há item ${index + 1}.`);
      const m = MODULE_RE.exec(normalizeText(text));
      let next: DraftItem;
      if (m?.[1]) next = setModule(d, !/^(?:casa|tarefa)/.test(m[1]));
      else {
        const personal = d.task.module === 'personal';
        const a = parseDraftAnswer(text, ruleCtx, asking, !personal);
        if (a.cancel) return discardBatch(b);
        if (a.noTime && personal) return showBatch(turn, b, draftNeedsTime());
        const { item, edited } = applyAnswer(d, a);
        if (!edited) {
          if (isCommand) return null;
          return showBatch(
            turn,
            b,
            asking === 'review' || edits.length > 1
              ? `Não entendi o que mudar no item ${index + 1}.`
              : 'Não entendi.',
          );
        }
        next = item;
      }
      items = items.map((it, i) => (i === index ? next : it));
    }
    return showBatch(turn, { ...b, items });
  }

  function editItem(
    turn: Turn,
    b: Batch,
    index: number,
    text: string,
    asking: DraftField | 'review',
    ruleCtx: RuleContext,
    isCommand: boolean,
  ): string | null {
    return editItems(turn, b, [{ index, text, asking }], ruleCtx, isCommand);
  }

  /** "item 3 às 15h e item 4 às 20h" / "3 às 15h, 4 sem aviso": uma mudança por item citado. */
  function itemEdits(b: Batch, text: string) {
    const parts = text.trim().split(ITEM_SPLIT_RE);
    const edits = [];
    for (const part of parts) {
      const ed = EDIT_RE.exec(fold(part));
      if (!ed?.[1] || !ed[2]) return null;
      const index = Number(ed[1]) - 1;
      const f = b.items[index] && itemField(b.items[index]);
      edits.push({
        index,
        text: part.slice(part.length - ed[2].length).replace(ITEM_FILLER_RE, ''),
        asking: f && f !== 'module' ? f : ('review' as const),
      });
    }
    return edits;
  }

  /**
   * Resposta com um lote aberto: completa o que falta item a item, edita pelo número, tira itens,
   * confirma ou descarta. `null` = a mensagem é outro pedido; o lote é deixado de lado.
   */
  async function continueBatch(
    turn: Turn,
    b: Batch,
    text: string,
    ruleCtx: RuleContext,
  ): Promise<string | null> {
    const n = normalizeText(text);
    const pos = b.items.findIndex((it) => itemField(it) !== null);
    const item = b.items[pos];
    const field = item && itemField(item);
    // Respostas que citam itens pelo número valem mesmo com vários horários na mensagem.
    // Com uma pergunta aberta, um número solto ("9 30") é hora; só "item N" aponta para um item.
    const edits = itemEdits(b, text);
    if (edits && (edits.length > 1 || (field && /^item\b/.test(n)))) {
      return editItems(turn, b, edits, ruleCtx, false);
    }
    if (looksCompound(text)) return null;
    // Respostas próprias do lote vêm antes dos comandos ("agenda" e "pular" também são comandos).
    if (field && SKIP_RE.test(n)) return removeItem(turn, b, pos);
    if (field === 'module' && MODULE_RE.test(n)) {
      return editItem(turn, b, pos, text, 'review', ruleCtx, false);
    }
    const other = parseRules(text, ruleCtx);
    if (other?.type === 'create_task') return null;
    const isCommand = other !== null && other.type !== 'confirm' && other.type !== 'choose';

    if (!field) {
      if (other?.type === 'confirm') return other.yes ? commitBatch(turn, b) : discardBatch(b);
      const rm = REMOVE_RE.exec(n);
      if (rm) return removeItem(turn, b, Number(rm[1]) - 1);
      const raw = text.trim();
      const ed = EDIT_RE.exec(fold(raw));
      if (ed?.[2]) {
        const rest = raw.slice(raw.length - ed[2].length);
        return editItem(turn, b, Number(ed[1]) - 1, rest, 'review', ruleCtx, isCommand);
      }
      if (other?.type === 'choose') {
        return showBatch(
          turn,
          b,
          `O que mudar no item ${other.index}? Ex.: "${other.index} às 16h" ou "tirar ${other.index}".`,
        );
      }
      if (isCommand) return null;
      return showBatch(turn, b, 'Não entendi.');
    }

    if (field === 'module') {
      if (other?.type === 'confirm' && !other.yes) return discardBatch(b);
      if (isCommand) return null;
      return showBatch(turn, b, 'Não entendi.');
    }
    return editItem(turn, b, pos, text, field, ruleCtx, isCommand);
  }

  async function commitBatch(turn: Turn, b: Batch): Promise<string> {
    if (b.items.some((it) => itemField(it) !== null)) return showBatch(turn, b);
    // Se a gravação falhar sem resposta, o lote fica aberto e um novo "sim" usa a mesma chave.
    turn.next = { ...(turn.state.list && { list: turn.state.list }), pending: b };
    const items = b.items.map((it) => {
      const v = draftView(turn, it);
      return {
        title: v.title,
        ...(v.assignee && { assignedToMemberId: v.assignee }),
        ...(v.dueAt && { dueAt: v.dueAt }),
        ...(it.task.priority && { priority: it.task.priority }),
        ...(v.personal && { module: 'personal' as const }),
        ...(v.dueAt && v.remindBefore.length > 0 && { remindBeforeMinutes: v.remindBefore }),
        ...alertConfig(it),
      };
    });
    const r = await write(
      turn,
      'created',
      undefined,
      () =>
        deps.tasks.createTasks({
          ...scopeOf(turn),
          items,
          idempotencyKey: `${b.key}:batch`,
        }),
      items.length,
    );
    turn.next = { ...(turn.state.list && { list: turn.state.list }) };
    if (!r.ok) {
      return failureMessage(turn.rc.intensity, {
        event: 'created',
        count: items.length,
        code: r.error,
      });
    }
    turn.changed = true;
    turn.undoable = true;
    turn.undoTarget = { batchId: r.batch_id };
    turn.event = 'create';
    return batchCreatedCard(turn.rc, r.tasks);
  }

  async function commitDraft(turn: Turn, d: Draft): Promise<string> {
    const { title } = d.task;
    if (!title) return showDraft(turn, d);
    // Se a gravação falhar sem resposta, o rascunho fica aberto e um novo "sim" usa a mesma chave.
    turn.next = { ...(turn.state.list && { list: turn.state.list }), pending: d };
    const r = await saveCreate(
      turn,
      { ...d.task, title },
      `${d.key}:draft`,
      draftRemind(d),
      d.allDay === true,
    );
    turn.next = { ...(turn.state.list && { list: turn.state.list }) };
    return r.reply;
  }

  async function saveCreate(
    turn: Turn,
    intent: IntentOf<'create_task'> & { title: string },
    key: string,
    remindBefore = intent.remindBefore,
    allDay = false,
  ): Promise<{ ok: boolean; reply: string }> {
    const personal = intent.module === 'personal';
    turn.subject = intent.module;
    const recurrence = intent.recurrence
      ? {
          ...intent.recurrence,
          localTime: allDay ? '23:59' : (intent.time ?? '09:00'),
          ...(intent.date && { startsOn: intent.date }),
        }
      : undefined;
    const due = recurrence
      ? undefined
      : allDay
        ? dueAt(turn, intent.date ?? turn.today)
        : dueAt(turn, intent.date, intent.time);
    const assignee = personal ? null : assigneeId(turn, intent.assignee);
    const remind = (due || recurrence) && remindBefore?.length ? remindBefore : undefined;
    const r = await write(turn, 'created', intent.title, () =>
      deps.tasks.createTask({
        ...scopeOf(turn),
        title: intent.title,
        assignedToMemberId: assignee ?? null,
        ...(due && { dueAt: due }),
        ...(recurrence && { recurrence }),
        ...(intent.priority && { priority: intent.priority }),
        ...(personal && { module: 'personal' as const }),
        ...(remind && { remindBeforeMinutes: remind }),
        ...alertConfig({ task: intent, allDay }),
        ...(!personal &&
          turn.training === 'active' &&
          turn.member.member.tutorial_step === 1 && { isTutorial: true }),
        idempotencyKey: key,
      }),
    );
    if (!r.ok) {
      return {
        ok: false,
        reply: failureMessage(turn.rc.intensity, {
          event: 'created',
          title: intent.title,
          ...(intent.module && { module: intent.module }),
          code: r.error,
        }),
      };
    }
    turn.changed = !r.task.is_tutorial;
    turn.undoable = !r.task.is_tutorial;
    if (!r.task.is_tutorial) {
      turn.undoTarget = { taskId: r.task.id, expectedUpdatedAt: r.task.updated_at };
    }
    turn.event = 'create';
    turn.tutorialTask = r.task.is_tutorial;
    if (!due && !personal) turn.tip = 'due_date';
    const notes = !due && remindBefore?.length ? ['', 'Sem data, não dá para avisar antes.'] : [];
    return {
      ok: true,
      reply: [resultMessage('created', r, turn.rc.intensity, formatOf(turn.rc)), ...notes].join(
        '\n',
      ),
    };
  }

  async function agendaWeek(turn: Turn): Promise<string> {
    const { tasks } = await deps.tasks.listTasks({
      householdId: turn.member.member.household_id,
      limit: 200,
      view: 'open',
      module: 'personal',
      viewerMemberId: turn.member.member.id,
    });
    const { start, end } = mondayWeekRange(turn.today);
    const todayItems: Task[] = [];
    const earlierItems: Task[] = [];
    const upcomingItems: Task[] = [];
    let outsideCount = 0;

    for (const t of tasks) {
      if (!t.due_at) {
        outsideCount++;
        continue;
      }
      const d = dayKey(t.due_at, turn.rc.tz);
      if (d === turn.today) todayItems.push(t);
      else if (d >= start && d < turn.today) earlierItems.push(t);
      else if (d > turn.today && d <= end) upcomingItems.push(t);
      else outsideCount++;
    }

    const overdueItems = [...earlierItems, ...todayItems.filter((t) => t.is_overdue)];
    const activeTodayItems = todayItems.filter((t) => !t.is_overdue);
    const ordered = [...overdueItems, ...activeTodayItems, ...upcomingItems];
    const shown = ordered.slice(0, MAX_LIST);
    const shownIds = new Set(shown.map((t) => t.id));
    turn.next = { list: shown.map((t) => t.id) };
    turn.event = 'list';
    if (shown.length > 0) turn.tip = 'done_number';

    const payload = {
      today: turn.today,
      weekStart: start,
      weekEnd: end,
      todayItems: todayItems.filter((t) => shownIds.has(t.id)),
      earlierItems: earlierItems.filter((t) => shownIds.has(t.id)),
      upcomingItems: upcomingItems.filter((t) => shownIds.has(t.id)),
      outsideCount,
      more: ordered.length > shown.length,
    };
    turn.telegramMessages = agendaWeekHtmlMessages(turn.rc, payload);
    return agendaWeekReply(turn.rc, payload);
  }

  async function listTasks(turn: Turn, intent: IntentOf<'list_tasks'>): Promise<string> {
    if (intent.view === 'agenda') return agendaWeek(turn);
    const hh = turn.member.member.household_id;
    const text = panelText(turn.rc.intensity);
    const weekStart = dayStartUtc(startOfWeek(turn.today), turn.rc.tz);
    const training = turn.training === 'active';
    const base = {
      householdId: hh,
      limit: 200,
      ...(training && { includeTutorial: true }),
    } as const;
    let icon: string;
    let title: string;
    let grouped = true;
    let tasks: Task[];
    switch (intent.view) {
      case 'open':
        icon = '📋';
        title = text.tasksTitle.toLocaleUpperCase('pt-BR');
        tasks = (await deps.tasks.listTasks({ ...base, view: 'open' })).tasks;
        break;
      case 'overdue':
        icon = '⚠️';
        title = text.counters.overdue.toLocaleUpperCase('pt-BR');
        tasks = (await deps.tasks.listTasks({ ...base, view: 'overdue' })).tasks;
        break;
      case 'due_week':
        icon = '⏰';
        title = text.counters.dueWeek.toLocaleUpperCase('pt-BR');
        tasks = (
          await deps.tasks.listTasks({
            ...base,
            view: 'due',
            from: now().toISOString(),
            to: dayStartUtc(addDays(turn.today, 8), turn.rc.tz),
          })
        ).tasks;
        break;
      case 'completed_week':
        icon = '✅';
        title = text.counters.completedWeek.toLocaleUpperCase('pt-BR');
        grouped = false;
        tasks = (await deps.tasks.listTasks({ ...base, view: 'completed', from: weekStart })).tasks;
        break;
      case 'completed_by': {
        const name = turn.rc.names.get(intent.memberId ?? '') ?? '?';
        icon = '✅';
        title = `CONCLUÍDAS POR ${name.toLocaleUpperCase('pt-BR')}`;
        grouped = false;
        tasks = (
          await deps.tasks.listTasks({ ...base, view: 'completed', from: weekStart })
        ).tasks.filter((t) => t.completed_by_member_id === intent.memberId);
        break;
      }
      case 'mine':
        icon = '👤';
        title = 'COM VOCÊ';
        tasks = (
          await deps.tasks.listTasks({
            ...base,
            view: 'open',
            assignedToMemberId: turn.member.member.id,
          })
        ).tasks;
        break;
      case 'member': {
        const name = turn.rc.names.get(intent.memberId ?? '') ?? '?';
        icon = '👤';
        title = `COM ${name.toLocaleUpperCase('pt-BR')}`;
        tasks = intent.memberId
          ? (
              await deps.tasks.listTasks({
                ...base,
                view: 'open',
                assignedToMemberId: intent.memberId,
              })
            ).tasks
          : [];
        break;
      }
      case 'shared':
        icon = '👥';
        title = `${text.shared}s`.toLocaleUpperCase('pt-BR');
        tasks = (await deps.tasks.listTasks({ ...base, view: 'open', onlyShared: true })).tasks;
        break;
      case 'with_photos':
        icon = '📸';
        title = 'COM FOTOS';
        grouped = false;
        tasks = (await deps.tasks.listTasks({ ...base, view: 'all' })).tasks.filter(
          (t) => t.photo_count > 0 && t.status !== 'cancelled',
        );
        break;
      case 'today':
        icon = '📌';
        title = 'HOJE E ATRASADAS';
        tasks = (
          await deps.tasks.listTasks({
            ...base,
            view: 'due',
            to: dayStartUtc(addDays(turn.today, 1), turn.rc.tz),
          })
        ).tasks;
        break;
    }
    // Tarefas de treino só aparecem para quem as criou, e só durante o treino.
    tasks = tasks.filter((t) => !t.is_tutorial || t.created_by_member_id === turn.member.member.id);
    const ordered = orderTasksForList(tasks, turn.today, turn.rc.tz, grouped);
    const shown = ordered.slice(0, MAX_LIST);
    turn.next = { list: shown.map((t) => t.id) };
    turn.event = 'list';
    if (shown.length > 0) turn.tip = 'done_number';
    const payload = {
      icon,
      title,
      today: turn.today,
      tasks: shown,
      more: ordered.length > shown.length,
      grouped,
    };
    turn.telegramMessages = taskListHtmlMessages(turn.rc, payload);
    return taskListReply(turn.rc, payload);
  }

  async function summary(turn: Turn): Promise<string> {
    const counts = await deps.tasks.taskCounts({ householdId: turn.member.member.household_id });
    const byMember = turn.member.members
      .map((m) => `${m.display_name} ${counts.completed_by[m.id] ?? 0}`)
      .join(', ');
    const head =
      turn.rc.intensity === 'off' ? '📊 Resumo da semana' : '📊 Balanço da semana, camarada';
    turn.event = 'summary';
    return [
      head,
      '',
      `Concluídas: ${counts.completed_week} · Pendentes: ${counts.open} · Atrasadas: ${counts.overdue}`,
      `Por pessoa: ${byMember}.`,
    ].join('\n');
  }

  type Resolved =
    | { kind: 'one'; task: Task }
    | { kind: 'many'; tasks: Task[] }
    | { kind: 'none' }
    | { kind: 'no_list' };

  async function resolve(turn: Turn, action: Action, ref: TaskRef): Promise<Resolved> {
    const hh = turn.member.member.household_id;
    const me = turn.member.member.id;
    if (ref.index !== undefined) {
      const id = turn.state.list?.[ref.index - 1];
      if (!turn.state.list) return { kind: 'no_list' };
      if (!id) return { kind: 'none' };
      const d = await deps.tasks.getTask({ householdId: hh, taskId: id, viewerMemberId: me });
      return d.ok && d.task ? { kind: 'one', task: d.task } : { kind: 'none' };
    }
    const view = action === 'reopen' ? 'completed' : action === 'details' ? 'all' : 'open';
    // Por nome, vale a casa e a Agenda de quem pergunta (nunca a de outra pessoa).
    const [home, own] = await Promise.all([
      deps.tasks.listTasks({
        householdId: hh,
        view,
        limit: 200,
        ...(turn.training === 'active' && { includeTutorial: true }),
      }),
      deps.tasks.listTasks({
        householdId: hh,
        view,
        limit: 200,
        module: 'personal',
        viewerMemberId: me,
      }),
    ]);
    const pool = [...home.tasks, ...own.tasks].filter(
      (t) => !t.is_tutorial || t.created_by_member_id === me,
    );
    const q = normalizeText(ref.query ?? '');
    const tokens = q.split(' ').filter((w) => w.length > 1 && !STOPWORDS.has(w));
    if (tokens.length === 0) return { kind: 'none' };
    const exact = pool.filter((t) => normalizeText(t.title) === q);
    if (exact.length === 1 && exact[0]) return { kind: 'one', task: exact[0] };
    const hits = pool.filter((t) => {
      const words = normalizeText(t.title).split(' ');
      return tokens.every((tok) => words.some((w) => w.startsWith(tok)));
    });
    if (hits.length === 1 && hits[0]) return { kind: 'one', task: hits[0] };
    return hits.length ? { kind: 'many', tasks: hits.slice(0, 5) } : { kind: 'none' };
  }

  async function withRef(
    turn: Turn,
    action: Action,
    ref: TaskRef,
    update?: IntentOf<'update_task'>,
  ): Promise<string> {
    const r = await resolve(turn, action, ref);
    const { notDone, pool } = ACTION_TEXT[action];
    const nothingYet = notDone ? `, então ainda não ${notDone} nada` : '';
    if (r.kind === 'no_list') {
      return `Não sei qual é a tarefa número ${ref.index}${nothingYet}. Peça a lista ("pendentes") ou diga o nome da tarefa.`;
    }
    if (r.kind === 'none') {
      const what = ref.query ? `"${ref.query}"` : `o número ${ref.index}`;
      const where = ref.query ? `entre as tarefas${pool}` : 'na última lista';
      const changed = notDone ? ', então nada foi alterado' : '';
      return `Não encontrei ${what} ${where}${changed}. Diga "pendentes" para ver a lista.`;
    }
    if (r.kind === 'many') {
      turn.next = {
        list: r.tasks.map((t) => t.id),
        pending: {
          kind: 'choose',
          action,
          ids: r.tasks.map((t) => t.id),
          ...(update && { update }),
        },
      };
      const question = notDone
        ? `Encontrei ${r.tasks.length} parecidas e ainda não ${notDone} nenhuma. Qual delas?`
        : `Encontrei ${r.tasks.length} parecidas. Qual delas?`;
      return [
        turn.rc.intensity === 'full' ? `Miau? ${question}` : question,
        ...r.tasks.map((t, i) => taskLine(turn.rc, t, i + 1)),
      ].join('\n');
    }
    return act(turn, action, r.task, update);
  }

  async function act(
    turn: Turn,
    action: Action,
    task: Task,
    update?: IntentOf<'update_task'>,
    confirmed = false,
  ): Promise<string> {
    const guided = turn.member.member.guidance_mode === 'guided';
    turn.subject = task.module;
    if (
      guided &&
      !confirmed &&
      (action === 'complete' || action === 'cancel') &&
      task.status !== 'completed'
    ) {
      turn.next = {
        ...turn.next,
        pending: { kind: 'confirm', action, id: task.id, title: task.title },
      };
      const { verb } = ACTION_TEXT[action];
      return `${verb[0]?.toUpperCase()}${verb.slice(1)} "${task.title}"?`;
    }
    const scope = { ...scopeOf(turn), taskId: task.id, idempotencyKey: turn.key };
    switch (action) {
      case 'complete':
        return result(
          turn,
          await write(turn, 'completed', task.title, () => deps.tasks.completeTask(scope)),
          'completed',
          task,
        );
      case 'reopen':
        return result(
          turn,
          await write(turn, 'reopened', task.title, () => deps.tasks.reopenTask(scope)),
          'reopened',
          task,
        );
      case 'cancel':
        return result(
          turn,
          await write(turn, 'cancelled', task.title, () => deps.tasks.cancelTask(scope)),
          'cancelled',
          task,
        );
      case 'details': {
        turn.next = { list: [task.id] };
        return detailsCard(
          turn.rc,
          task,
          task.completed_at
            ? [
                `✅ ${task.module === 'personal' ? 'Concluído' : 'Concluída'} por ${turn.rc.names.get(task.completed_by_member_id ?? '') ?? '?'} em ${formatDateTime(task.completed_at, turn.rc.tz)}`,
              ]
            : [],
        );
      }
      case 'update': {
        const changes: Record<string, unknown> = {};
        if (update?.title) changes.title = update.title;
        if (update?.clearDue) changes.dueAt = null;
        else if (update?.date || update?.time) {
          let date = update.date;
          if (!date && task.due_at) date = todayKey(turn.rc.tz, new Date(task.due_at));
          changes.dueAt = dueAt(turn, date, update.time);
        }
        const a = assigneeId(turn, update?.assignee);
        if (a !== undefined) changes.assignedToMemberId = a;
        if (update?.priority) changes.priority = update.priority;
        if (Object.keys(changes).length === 0) {
          return `Ainda não mudei nada em "${task.title}". O que você quer mudar? Ex.: "adiar ${task.title.toLowerCase()} para sexta às 18h".`;
        }
        const r = await write(turn, 'updated', task.title, () =>
          deps.tasks.updateTask({ ...scope, changes }),
        );
        return result(turn, r, 'updated', task);
      }
    }
  }

  function result(turn: Turn, r: TaskResult, event: PanelEvent, before?: Task): string {
    if (!r.ok) {
      if (event === 'undone') return errorMessage(r.error);
      const title = r.task?.title ?? before?.title;
      const module = r.task?.module ?? before?.module;
      return failureMessage(turn.rc.intensity, {
        event,
        ...(title && { title }),
        ...(module && { module }),
        code: r.error,
      });
    }
    if (isNoop(r.event)) return resultMessage(event, r, turn.rc.intensity, formatOf(turn.rc));
    turn.changed ||= !r.task.is_tutorial;
    if (event !== 'undone' && !r.task.is_tutorial) {
      turn.undoable = true;
      turn.undoTarget = { taskId: r.task.id, expectedUpdatedAt: r.task.updated_at };
    }
    if (event === 'completed') {
      turn.event = 'complete';
      turn.tutorialTask = r.task.is_tutorial;
      turn.tip = 'undo';
    }
    return resultMessage(event, r, turn.rc.intensity, formatOf(turn.rc), before);
  }

  function itemRange(count: number): string {
    return count === 1 ? '1' : `1 a ${count}`;
  }

  function pickUntil(): string {
    return new Date(now().getTime() + PICK_TTL_MS).toISOString();
  }

  function askPick(turn: Turn, action: BareAction): string {
    const count = Math.min(turn.state.list?.length ?? 0, MAX_LIST);
    if (count === 0) {
      return 'Qual item? Peça a lista antes ("agenda" ou "pendentes") e use o número dela.';
    }
    turn.next = {
      ...turn.next,
      pending: { kind: 'pick', action, count, expiresAt: pickUntil() },
    };
    return `Qual item? Responda com o número (ex.: ${Math.min(3, count)}).\nItens disponíveis: ${itemRange(count)}.`;
  }

  async function choose(turn: Turn, index: number): Promise<string> {
    const p = turn.state.pending;
    if (p?.kind === 'pick') {
      const count = Math.min(turn.state.list?.length ?? 0, MAX_LIST);
      if (index >= 1 && index <= count) return withRef(turn, p.action, { index });
      turn.next = { ...turn.next, pending: { ...p, expiresAt: pickUntil() } };
      return `Não achei o item ${index}. Itens disponíveis: ${itemRange(count)}.`;
    }
    if (p?.kind === 'suggest') {
      const option = p.options[index - 1];
      if (option) return dispatch(turn, option);
      turn.next = { ...turn.next, pending: p };
      return `Responda um número de 1 a ${p.options.length}.`;
    }
    if (p?.kind === 'choose') {
      const id = p.ids[index - 1];
      if (!id) {
        // Manter a pergunta aberta para a resposta seguinte.
        turn.next = { ...turn.next, pending: p };
        return `Responda um número de 1 a ${p.ids.length}.`;
      }
      const d = await deps.tasks.getTask({
        householdId: turn.member.member.household_id,
        taskId: id,
        viewerMemberId: turn.member.member.id,
      });
      if (!d.ok || !d.task) return errorMessage('task_not_found');
      const update = p.update
        ? (intentSchema.safeParse(p.update).data as IntentOf<'update_task'> | undefined)
        : undefined;
      return act(turn, p.action, d.task, update);
    }
    if (turn.state.list) return withRef(turn, 'details', { index });
    return 'Não há opções em aberto. Diga "pendentes" para ver a lista.';
  }

  async function confirm(turn: Turn, yes: boolean): Promise<string> {
    const p = turn.state.pending;
    if (p?.kind === 'exit') {
      if (!yes) return 'Ok, continuo com as dicas. Para ajuda, é só dizer "ajuda".';
      await write(turn, null, undefined, () =>
        deps.members.updatePreferences(
          { householdId: turn.member.member.household_id, actorMemberId: turn.member.member.id },
          { guidanceMode: 'normal' },
        ),
      );
      turn.changed = true;
      return 'Combinado: Modo Aprendiz desligado. A ajuda continua disponível: diga "ajuda".';
    }
    if (p?.kind !== 'confirm') {
      return yes ? 'Não há nada para confirmar agora.' : 'Ok.';
    }
    if (!yes) return p.title ? `Ok, "${p.title}" continua como estava.` : 'Ok, nada foi feito.';
    const d = await deps.tasks.getTask({
      householdId: turn.member.member.household_id,
      taskId: p.id,
      viewerMemberId: turn.member.member.id,
    });
    if (!d.ok || !d.task) return errorMessage('task_not_found');
    return act(turn, p.action, d.task, undefined, true);
  }

  return { handle, handleAction };
}

const STOPWORDS = new Set([
  'a',
  'o',
  'as',
  'os',
  'de',
  'da',
  'do',
  'das',
  'dos',
  'e',
  'na',
  'no',
  'em',
  'tarefa',
]);

export type Assistant = ReturnType<typeof createAssistant>;
