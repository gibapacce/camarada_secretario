/**
 * Cartão em texto puro: cabeçalho (único emoji do bloco), linha em branco e linhas de fatos.
 * Sem bordas de desenho (`┌│└`) nem formatação: o título é dado de usuário e bordas apertam e
 * quebram torto no celular.
 */
export function renderCard(header: string, lines: string[]): string {
  const body = lines.flatMap((l) => l.split('\n'));
  return [header, '', ...body].join('\n');
}
