/**
 * Vocabulário pt-BR declarativo e fuzzy matching enxuto para o parser local.
 * Mantido leve (<1 ms por mensagem) para respeitar o limite de 10 ms de CPU do Worker.
 */

export type DateTokenMatch =
  { kind: 'relative'; offsetDays: number } | { kind: 'weekday'; day: number };

/** Abreviações inequívocas (podem aparecer sozinhas ou em qualquer posição). */
export const EXACT_DATE_ALIASES: Record<string, DateTokenMatch> = {
  hj: { kind: 'relative', offsetDays: 0 },
  hje: { kind: 'relative', offsetDays: 0 },
  fds: { kind: 'weekday', day: 6 },
};

/** Abreviações curtas de dia da semana: exigem preposição, horário vizinho ou uso isolado. */
export const SHORT_WEEKDAY_ALIASES: Record<string, number> = {
  dom: 0,
  seg: 1,
  ter: 2,
  qua: 3,
  qui: 4,
  sex: 5,
  sab: 6,
};

interface FuzzyTarget {
  word: string;
  match: DateTokenMatch;
  maxDist: number;
}

const FUZZY_DATE_TARGETS: readonly FuzzyTarget[] = [
  { word: 'hoje', match: { kind: 'relative', offsetDays: 0 }, maxDist: 1 },
  { word: 'amanha', match: { kind: 'relative', offsetDays: 1 }, maxDist: 2 },
  { word: 'domingo', match: { kind: 'weekday', day: 0 }, maxDist: 2 },
  { word: 'segunda', match: { kind: 'weekday', day: 1 }, maxDist: 2 },
  { word: 'terca', match: { kind: 'weekday', day: 2 }, maxDist: 1 },
  { word: 'quarta', match: { kind: 'weekday', day: 3 }, maxDist: 2 },
  { word: 'quinta', match: { kind: 'weekday', day: 4 }, maxDist: 2 },
  { word: 'sexta', match: { kind: 'weekday', day: 5 }, maxDist: 1 },
  { word: 'sabado', match: { kind: 'weekday', day: 6 }, maxDist: 2 },
];

/** Palavras comuns em tarefas domésticas que não devem virar data por proximidade de letras. */
const DATE_STOPWORDS = new Set([
  'quarto',
  'quartos',
  'quinto',
  'quintos',
  'quintal',
  'quintais',
  'quanta',
  'quantas',
  'quanto',
  'quantos',
  'quente',
  'quentes',
  'sexto',
  'terco',
  'termo',
  'terra',
  'terreno',
  'terceiro',
  'terceira',
  'saber',
  'sabor',
  'sabao',
  'segundo',
  'seguro',
  'seguir',
  'semana',
  'semanal',
  'hora',
  'horas',
  'homem',
  'hotel',
  'amado',
  'amargo',
  'amarelo',
  'amassar',
  'amanhecer',
  'dominar',
  'dominio',
  'domino',
  'cesta',
  'sesta',
  'texto',
  'festa',
  'testa',
  'resta',
  'pasta',
  'basta',
  'gasta',
  'carta',
  'parte',
  'porta',
  'torta',
  'curta',
  'marta',
  'pinta',
  'tinta',
  'cinta',
  'conta',
  'ponta',
  'junta',
  'tanta',
  'santa',
  'planta',
]);

/** Distância de Levenshtein com corte rápido quando ultrapassa `maxDist`. */
export function levenshtein(a: string, b: string, maxDist: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    [prev, curr] = [curr, prev];
  }
  return prev[lb] ?? maxDist + 1;
}

/**
 * Tenta casar uma palavra (já em minúsculas e sem acento) com uma palavra de data
 * tolerando erros comuns de digitação ("amanh", "segnda", "sbaado", "hojr").
 */
export function fuzzyMatchDateWord(token: string): DateTokenMatch | null {
  if (token.length < 4 || token.length > 9 || DATE_STOPWORDS.has(token)) {
    return null;
  }
  let best: { match: DateTokenMatch; dist: number } | null = null;
  for (const target of FUZZY_DATE_TARGETS) {
    // Para distância 2, exige mesma inicial para evitar falsos positivos em palavras aleatórias.
    const dist = levenshtein(token, target.word, target.maxDist);
    if (dist === 0 || dist > target.maxDist) continue;
    if (dist === 2 && token[0] !== target.word[0]) continue;
    if (!best || dist < best.dist) {
      best = { match: target.match, dist };
    }
  }
  return best?.match ?? null;
}

// ---------------------------------------------------------------- sinônimos de intenções

export const CONFIRM_YES_WORDS = [
  'sim',
  's',
  'ss',
  'isso',
  'confirmo',
  'confirma',
  'pode',
  'pode sim',
  'ok',
  'okey',
  'blz',
  'beleza',
  'fechou',
  'fechado',
  'claro',
  'bora',
  'manda',
  'manda ver',
  'combinado',
  'perfeito',
  'show',
  'ta bom',
  'tudo bem',
] as const;

export const CONFIRM_NO_WORDS = [
  'nao',
  'n',
  'nn',
  'deixa',
  'deixa pra la',
  'esquece',
  'esqueca',
  'cancela',
  'nao precisa',
  'melhor nao',
  'desisto',
] as const;

export const UNDO_WORDS = [
  'desfazer',
  'desfaz',
  'desfaca',
  'errei',
  'ops',
  'volta',
  'voltar',
  'voltar atras',
] as const;

export const CREATE_VERBS = [
  '\\/nova',
  'criar(?:\\s+(?:uma\\s+)?tarefa)?',
  'crie',
  'cria',
  'nova\\s+tarefa',
  'tarefa',
  'adicionar',
  'adiciona',
  'add',
  'anotar?',
  'botar?',
  'colocar?',
  'por',
  'poe',
  'incluir?',
  'registrar?',
  'lancar?',
  'preciso',
  'precisamos',
  'temos\\s+que',
  'tenho\\s+que',
  'nao\\s+(?:posso\\s+)?esquecer(?:\\s+de)?',
] as const;

export const COMPLETE_PREFIXES = [
  '\\/?feito',
  'feita',
  'fiz',
  'ja\\s+fiz',
  'conclui',
  'concluir',
  'ja\\s+conclui',
  'concluida',
  'concluido',
  'terminei',
  'terminar',
  'ja\\s+terminei',
  'resolvi',
  'ja\\s+resolvi',
  'finalizei',
  'finalizar',
  'encerrei',
  'risquei',
  'riscar',
  'dei\\s+baixa(?:\\s+(?:em|na|no))?',
  'dar\\s+baixa(?:\\s+(?:em|na|no))?',
  'marc(?:ar|a)\\s+como\\s+feit[ao]',
  'ta\\s+feit[ao]',
  'ta\\s+pront[ao]',
  'pronto',
  'check',
] as const;

export const POSTPONE_VERBS = [
  'adiar',
  'adia',
  'passar',
  'passa',
  'mudar',
  'muda',
  'jogar',
  'joga',
  'empurrar',
  'empurra',
  'mover',
  'move',
  'remarcar',
  'remarca',
  'reagendar',
  'reagenda',
  'transferir',
  'transfere',
] as const;

/** Expressões que indicam negação: impedem falsos positivos em conclusão ("não fiz o lixo"). */
export const NEGATION_PREFIX_RE = /^(?:nao|ainda nao|nunca|nem)\b/;
