/**
 * Cartão em texto puro com divisórias horizontais (sem barra vertical `│` nem cantos `┌├└`,
 * que ficam estranhos e quebram linhas longas em telas estreitas).
 */
export const CARD_RULE = '──────────────────────';

export function renderCard(header: string, lines: string[]): string {
  const body = lines.flatMap((l) => l.split('\n'));
  return [CARD_RULE, header, CARD_RULE, ...body, CARD_RULE].join('\n');
}
