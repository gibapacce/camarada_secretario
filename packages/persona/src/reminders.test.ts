import { describe, expect, it } from 'vitest';
import { reminderMessage, type ReminderInput } from './reminders.ts';

const tz = 'America/Sao_Paulo';
const base: ReminderInput = {
  type: 'due',
  key: 'due:t1:m1:1',
  intensity: 'off',
  title: 'Lavar a louça',
  dueAt: '2026-11-20T18:00:00.000Z', // 15:00 em São Paulo
  sentAt: '2026-11-20T18:00:00.000Z',
  timezone: tz,
  shared: false,
};
const RULE = '─'.repeat(22);
const card = (header: string, ...lines: string[]) =>
  [`┌${RULE}`, `│ ${header}`, `├${RULE}`, ...lines.map((l) => `│ ${l}`), `└${RULE}`].join('\n');

describe('reminderMessage', () => {
  it('tarefa: cartão com cabeçalho "LEMBRETE · TAREFA", hoje/amanhã e hora no fuso da casa', () => {
    expect(reminderMessage(base)).toBe(
      card('⏰ LEMBRETE · TAREFA', '"Lavar a louça"', '📅 Vence hoje às 15:00'),
    );
    expect(
      reminderMessage({
        ...base,
        type: 'before_24h',
        dueAt: '2026-11-21T18:00:00.000Z',
        shared: true,
      }),
    ).toBe(
      card(
        '⏰ LEMBRETE · TAREFA',
        '"Lavar a louça"',
        '📅 Vence amanhã às 15:00',
        '⏳ Faltam 1 dia',
        '👥 Compartilhada',
      ),
    );
  });

  it('compromisso: cabeçalho próprio, tom de secretário, local e levar/preparar', () => {
    expect(
      reminderMessage({
        ...base,
        intensity: 'full',
        module: 'personal',
        type: 'before',
        offsetMinutes: 60,
        title: 'Dentista',
        location: 'Clínica Sorriso',
        preparation: 'Carteirinha do convênio',
        shared: true,
      }),
    ).toBe(
      card(
        '⏰ LEMBRETE · COMPROMISSO',
        '"Dentista"',
        '📅 Hoje às 15:00',
        '⏳ Faltam 1 h',
        '📍 Local: Clínica Sorriso',
        '🎒 Levar/preparar: Carteirinha do convênio',
      ),
    );
  });

  it('nenhum lembrete de compromisso fala em tarefa nem usa o tema, em qualquer intensidade', () => {
    for (const type of ['before', 'before_24h', 'due', 'overdue'] as const) {
      const text = reminderMessage({
        ...base,
        intensity: 'full',
        module: 'personal',
        type,
        offsetMinutes: 30,
        sentAt: '2026-11-24T12:00:00.000Z',
      });
      expect(text).toContain('COMPROMISSO');
      expect(text).not.toMatch(/tarefa|miss[aã]o|camarada|comit[eê]|miau|🚩|🐱/i);
    }
  });

  it('tarefa só com data (23:59) não mostra a hora', () => {
    expect(
      reminderMessage({
        ...base,
        dueAt: '2026-11-21T02:59:00.000Z',
        sentAt: '2026-11-20T12:00:00.000Z',
      }),
    ).toContain('📅 Vence hoje\n');
  });

  it('atraso conta os dias pelo calendário da casa e pede para concluir ou remarcar', () => {
    const overdue = { ...base, type: 'overdue' as const };
    expect(reminderMessage({ ...overdue, sentAt: '2026-11-21T12:00:00.000Z' })).toBe(
      `${card('⚠️ ATRASADA · TAREFA', '"Lavar a louça"', '⚠️ Venceu ontem', '📅 Prazo: sex., 20/11 às 15:00')}\nConclua ou defina uma nova data.`,
    );
    expect(reminderMessage({ ...overdue, sentAt: '2026-11-24T12:00:00.000Z' })).toContain(
      '⚠️ Está atrasada há 4 dias',
    );
    const appointment = reminderMessage({
      ...overdue,
      module: 'personal',
      sentAt: '2026-11-24T12:00:00.000Z',
    });
    expect(appointment).toContain('⚠️ ATRASADO · COMPROMISSO');
    expect(appointment).toContain('⚠️ Passou há 4 dias');
  });

  it('tema vem depois do cartão, só em tarefa da casa; a mesma chave gera sempre o mesmo texto', () => {
    const full = { ...base, intensity: 'full' as const };
    expect(reminderMessage(full)).toBe(reminderMessage(full));
    const texts = new Set(
      Array.from({ length: 30 }, (_, i) => reminderMessage({ ...full, key: `due:t${i}:m1:1` })),
    );
    expect(texts.size).toBeGreaterThan(1);
    const head = card('⏰ LEMBRETE · TAREFA', '"Lavar a louça"', '📅 Vence hoje às 15:00');
    for (const t of texts) {
      expect(t.startsWith(`${head}\n`)).toBe(true);
      expect(t.slice(head.length + 1)).toMatch(/\S/);
    }
  });

  it('assunto sensível fica neutro mesmo no modo camarada; o título nunca é alterado', () => {
    const title = 'Consulta no médico {due} $&';
    expect(reminderMessage({ ...base, intensity: 'full', title })).toBe(
      card('⏰ LEMBRETE · TAREFA', `"${title}"`, '📅 Vence hoje às 15:00'),
    );
  });
});
