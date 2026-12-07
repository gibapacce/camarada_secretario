import { normalizeText } from '@camarada/shared';

export interface IconRule {
  icon: string;
  keywords: readonly string[];
}

/** Mapa configurável de ícones por palavras-chave no título (fácil de estender). */
export const ICON_RULES: readonly IconRule[] = [
  { icon: '💊', keywords: ['remedio', 'remedios', 'medicamento', 'medicamentos'] },
  { icon: '🛒', keywords: ['mercado', 'supermercado', 'compras', 'compra'] },
  { icon: '🧺', keywords: ['lavanderia', 'lavanderias'] },
  { icon: '📞', keywords: ['ligar', 'telefonar', 'ligacao', 'telefonema'] },
  { icon: '🚌', keywords: ['rodoviaria', 'buscar', 'viagem', 'viagens'] },
  { icon: '🍫', keywords: ['chocolate', 'chocolates', 'cafe', 'cafes', 'comida', 'comidas'] },
];

export const DEFAULT_ICON = '📌';

/** Ícone pela primeira palavra-chave encontrada no título, ignorando maiúsculas e acentos. */
export function iconFor(title: string, rules: readonly IconRule[] = ICON_RULES): string {
  const normalized = normalizeText(title);
  if (!normalized) return DEFAULT_ICON;
  const padded = ` ${normalized} `;
  for (const rule of rules) {
    for (const kw of rule.keywords) {
      const target = normalizeText(kw);
      if (target && padded.includes(` ${target} `)) return rule.icon;
    }
  }
  return DEFAULT_ICON;
}
