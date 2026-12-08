import { describe, expect, it } from 'vitest';
import {
  healthAlertMessage,
  reminderActionReply,
  reminderMessage,
  summaryMessage,
  type ReminderActionInput,
  type ReminderActionView,
  type ReminderInput,
} from './reminders.ts';

const tz = 'America/Sao_Paulo';
const base: ReminderInput = {
  type: 'due',
  intensity: 'full',
  title: 'Buscar Iuri e Tamiris na rodoviária',
  dueAt: '2026-12-08T23:00:00.000Z', // 08/12 20:00 em São Paulo
  timezone: tz,
};
const HELLO = 'Olá, camarada, lembre que:';

describe('reminderMessage', () => {
  it('saudação do secretário e, na linha seguinte, data | horário | ícone e título', () => {
    expect(reminderMessage(base)).toBe(
      `${HELLO}\n08/12 | 20h00 | 🚌 Buscar Iuri e Tamiris na rodoviária`,
    );
    for (const type of ['before', 'before_24h', 'due'] as const) {
      expect(reminderMessage({ ...base, type })).toBe(reminderMessage(base));
    }
    expect(reminderMessage({ ...base, intensity: 'light' })).toBe(reminderMessage(base));
  });

  it('modo sério cumprimenta sem "camarada"', () => {
    expect(reminderMessage({ ...base, intensity: 'off' })).toBe(
      'Olá! Lembre que:\n08/12 | 20h00 | 🚌 Buscar Iuri e Tamiris na rodoviária',
    );
  });

  it('sem categoria usa 📌, capitaliza a primeira letra e não altera o resto do título', () => {
    expect(
      reminderMessage({
        ...base,
        title: 'consulta no médico {due} $&',
        dueAt: '2026-11-20T12:05:00.000Z',
      }),
    ).toBe(`${HELLO}\n20/11 | 09h05 | 📌 Consulta no médico {due} $&`);
  });

  it('item só com data (23:59) omite o horário', () => {
    expect(
      reminderMessage({ ...base, title: 'Lavar a louça', dueAt: '2026-11-21T02:59:00.000Z' }),
    ).toBe(`${HELLO}\n20/11 | 📌 Lavar a louça`);
  });

  it('atrasado muda a saudação, ganha ⚠️ na frente e mantém a data original', () => {
    const overdue = { ...base, type: 'overdue' as const, title: 'tomar o remédio' };
    expect(reminderMessage(overdue)).toBe(
      'Olá, camarada, isto ficou para trás:\n⚠️ 08/12 | 20h00 | 💊 Tomar o remédio',
    );
    expect(reminderMessage({ ...overdue, intensity: 'off' })).toBe(
      'Olá! Isto ficou para trás:\n⚠️ 08/12 | 20h00 | 💊 Tomar o remédio',
    );
  });
});
describe('reminderActionReply', () => {
  const ctx: Omit<ReminderActionInput, 'view'> = {
    intensity: 'off',
    timezone: tz,
    now: '2026-11-20T18:10:00.000Z',
  };
  const reply = (view: ReminderActionView, o: Partial<typeof ctx> = {}) =>
    reminderActionReply({ ...ctx, ...o, view });

  it('concluída: confirma o título, mostra a próxima ocorrência e respeita o tom', () => {
    const view = {
      result: 'completed' as const,
      title: 'Regar',
      nextDueAt: '2026-11-21T18:00:00.000Z',
    };
    expect(reply(view)).toEqual({
      text: '✅ Concluída: "Regar". Próxima: amanhã às 15:00.',
      alert: false,
    });
    expect(reply(view, { intensity: 'full' }).text).toMatch(/🐱🚩$/);
    expect(reply({ ...view, module: 'personal' }, { intensity: 'full' }).text).toBe(
      '✅ Concluído: "Regar". Próxima: amanhã às 15:00.',
    );
    expect(reply({ result: 'completed', title: 'x'.repeat(300) }).text.length).toBeLessThan(200);
  });

  it('adiada: diz quando o aviso volta e que o prazo não mudou', () => {
    expect(reply({ result: 'snoozed', until: '2026-11-20T19:10:00.000Z' })).toEqual({
      text: '⏰ Aviso adiado para hoje às 16:10. O prazo continua o mesmo.',
      alert: false,
    });
    expect(
      reply({ result: 'snoozed', until: '2026-11-21T12:00:00.000Z', replayed: true }).text,
    ).toBe('Já está adiado: aviso amanhã às 09:00. O prazo continua o mesmo.');
  });

  it('lembrete antigo: avisa em alerta que a tarefa mudou, foi concluída ou cancelada', () => {
    expect(reply({ result: 'stale', reason: 'completed' })).toEqual({
      text: 'Essa tarefa já foi concluída.',
      alert: true,
    });
    expect(reply({ result: 'stale', reason: 'cancelled' }).text).toBe('Essa tarefa foi cancelada.');
    expect(reply({ result: 'stale', reason: 'changed' }).text).toContain('mudou');
    expect(reply({ result: 'not_found' }).alert).toBe(true);
  });
});

describe('healthAlertMessage', () => {
  it('gera mensagens operacionais claras para cada tipo e respeita o modo neutro', () => {
    expect(
      healthAlertMessage({ type: 'repeated_failures', intensity: 'off', failedCount: 4 }),
    ).toContain('4 envios de lembretes falharam');
    expect(healthAlertMessage({ type: 'repeated_failures', intensity: 'off' })).toContain(
      'Aviso do sistema:',
    );
    expect(healthAlertMessage({ type: 'no_reminders_24h', intensity: 'full' })).toContain(
      'Nenhum lembrete foi entregue nas últimas 24 h',
    );
    expect(healthAlertMessage({ type: 'household_inactive', intensity: 'off' })).toContain(
      'sem atividade registrada há mais de 24 h',
    );
    expect(healthAlertMessage({ type: 'household_inactive', intensity: 'full' })).toContain(
      'camarada secretário',
    );
  });
});

describe('summaryMessage', () => {
  it('formata resumo diário com itens de hoje e versão neutra', () => {
    const text = summaryMessage({
      type: 'daily',
      intensity: 'off',
      timezone: tz,
      stats: {
        open: 4,
        overdue: 1,
        dueToday: 2,
        dueWeek: 3,
        completedWeek: 5,
        todayItems: [
          { title: 'lavar a louça', dueAt: '2026-12-08T23:00:00.000Z', assigneeName: 'Ana' },
          { title: 'tirar o lixo', dueAt: '2026-12-09T02:59:00.000Z', assigneeName: null },
        ],
        completedBy: [],
      },
    });
    expect(text).toContain('📊 Resumo do dia');
    expect(text).not.toContain('camarada');
    expect(text).toContain('Hoje: 2 · Atrasadas: 1 · Pendentes: 4');
    expect(text).toContain('Lavar a louça — 20h00 (Ana)');
    expect(text).toContain('Tirar o lixo — dia todo (Os dois)');
  });

  it('formata resumo semanal com balanço por pessoa e persona completa', () => {
    const text = summaryMessage({
      type: 'weekly',
      intensity: 'full',
      timezone: tz,
      stats: {
        open: 3,
        overdue: 0,
        dueToday: 0,
        dueWeek: 2,
        completedWeek: 6,
        todayItems: [],
        completedBy: [
          { name: 'Ana', count: 4 },
          { name: 'Pedro', count: 2 },
        ],
      },
    });
    expect(text).toContain('📊 Balanço da semana, camarada 🐱🚩');
    expect(text).toContain('Concluídas (7 dias): 6 · Pendentes: 3 · Atrasadas: 0');
    expect(text).toContain('Próximos 7 dias: 2');
    expect(text).toContain('Por pessoa: Ana 4, Pedro 2.');
  });
});
