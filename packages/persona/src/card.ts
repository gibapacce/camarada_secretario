/**
 * Cartão em texto puro: cabeçalho que diz o que é (tarefa, compromisso, lembrete), uma linha
 * divisória e os dados. Sem borda direita de propósito: o Telegram usa fonte proporcional e o
 * texto vai sem formatação, então um quadro fechado ficaria torto.
 */
const RULE = '─'.repeat(22);

export function renderCard(header: string, lines: string[]): string {
  const body = lines.flatMap((l) => l.split('\n')).map((l) => (l ? `│ ${l}` : '│'));
  return [`┌${RULE}`, `│ ${header}`, `├${RULE}`, ...body, `└${RULE}`].join('\n');
}
