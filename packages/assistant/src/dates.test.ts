import { describe, expect, it } from 'vitest';
import { fold, parseRecurrence, parseWhen } from './dates.ts';

// 26/10/2026 é segunda-feira.
const TODAY = '2026-10-26';

describe('fold', () => {
  it('mantém o comprimento e remove acentos', () => {
    const s = 'Louça às 20h, PÃO';
    expect(fold(s)).toBe('louca as 20h, pao');
    expect(fold(s)).toHaveLength(s.length);
  });
});

describe('parseWhen', () => {
  it.each([
    ['Lavar a louça hoje', { date: '2026-10-26', rest: 'Lavar a louça' }],
    ['Lavar a louça amanhã às 20h', { date: '2026-10-27', time: '20:00', rest: 'Lavar a louça' }],
    ['regar plantas depois de amanhã', { date: '2026-10-28', rest: 'regar plantas' }],
    ['pagar luz até sexta', { date: '2026-10-30', rest: 'pagar luz' }],
    ['faxina no sábado às 9h30', { date: '2026-10-31', time: '09:30', rest: 'faxina' }],
    ['reunião segunda que vem', { date: '2026-11-02', rest: 'reunião' }],
    ['dentista segunda', { date: '2026-10-26', rest: 'dentista' }],
    ['aluguel dia 5', { date: '2026-11-05', rest: 'aluguel' }],
    ['IPVA 15/01', { date: '2027-01-15', rest: 'IPVA' }],
    ['festa 20/12/2026 às 21:15', { date: '2026-12-20', time: '21:15', rest: 'festa' }],
    ['jantar às 8 da noite', { time: '20:00', rest: 'jantar' }],
    ['almoço ao meio-dia', { time: '12:00', rest: 'almoço ao' }],
    ['comprar 2 pacotes de arroz', { rest: 'comprar 2 pacotes de arroz' }],
    ['ligar às 25h', { rest: 'ligar às 25h' }],
    ['data 31/02', { rest: 'data 31/02' }],
    // Abreviações e expressões coloquiais
    ['lavar louça hj', { date: '2026-10-26', rest: 'lavar louça' }],
    ['faxina no fds', { date: '2026-10-31', rest: 'faxina' }],
    ['limpar quintal fim de semana', { date: '2026-10-31', rest: 'limpar quintal' }],
    ['revisar contas semana que vem', { date: '2026-11-02', rest: 'revisar contas' }],
    ['trocar filtro daqui a 3 dias', { date: '2026-10-29', rest: 'trocar filtro' }],
    ['pagar boleto em 5 dias', { date: '2026-10-31', rest: 'pagar boleto' }],
    ['reunião na qua às 14h', { date: '2026-10-28', time: '14:00', rest: 'reunião' }],
    ['dentista pra sex', { date: '2026-10-30', rest: 'dentista' }],
    ['sab', { date: '2026-10-31', rest: '' }],
    ['backup à meia-noite', { time: '00:00', rest: 'backup' }],
    // Fuzzy matching para erros de digitação (TEST-03)
    ['pagar internet amanh', { date: '2026-10-27', rest: 'pagar internet' }],
    ['comprar pão amnha às 8h', { date: '2026-10-27', time: '08:00', rest: 'comprar pão' }],
    ['dentista segnda', { date: '2026-10-26', rest: 'dentista' }],
    ['faxina no sbaado', { date: '2026-10-31', rest: 'faxina' }],
    ['reunião qurta', { date: '2026-10-28', rest: 'reunião' }],
    ['levar lixo hojr', { date: '2026-10-26', rest: 'levar lixo' }],
    // Proteção contra falsos positivos (palavras comuns parecidas com datas)
    ['lavar o quintal', { rest: 'lavar o quintal' }],
    ['arrumar o quarto', { rest: 'arrumar o quarto' }],
    ['comprar sabão em pó', { rest: 'comprar sabão em pó' }],
    ['preciso ter cuidado', { rest: 'preciso ter cuidado' }],
    ['varrer a terra da varanda', { rest: 'varrer a terra da varanda' }],
    ['fazer seguro do carro', { rest: 'fazer seguro do carro' }],
    ['consertar a porta', { rest: 'consertar a porta' }],
  ])('%s', (text, expected) => {
    expect(parseWhen(text, TODAY)).toEqual(expected);
  });
});

describe('parseRecurrence', () => {
  it.each([
    [
      'toda segunda lavar o banheiro',
      { recurrence: { frequency: 'weekly', byWeekday: [1] }, rest: 'lavar o banheiro' },
    ],
    [
      'tirar o lixo toda segunda e quinta às 19h',
      { recurrence: { frequency: 'weekly', byWeekday: [1, 4] }, rest: 'tirar o lixo às 19h' },
    ],
    [
      'todo dia 5 pagar a internet',
      { recurrence: { frequency: 'monthly', dayOfMonth: 5 }, rest: 'pagar a internet' },
    ],
    [
      'a cada 2 meses dia 10 revisar filtro',
      { recurrence: { frequency: 'monthly', dayOfMonth: 10, interval: 2 }, rest: 'revisar filtro' },
    ],
    [
      'todo dia às 8h tomar remédio',
      { recurrence: { frequency: 'daily' }, rest: 'às 8h tomar remédio' },
    ],
    [
      'a cada 2 dias regar plantas',
      { recurrence: { frequency: 'daily', interval: 2 }, rest: 'regar plantas' },
    ],
    [
      'a cada 2 semanas na sexta trocar lençol',
      {
        recurrence: { frequency: 'weekly', byWeekday: [5], interval: 2 },
        rest: 'trocar lençol',
      },
    ],
    ['lavar a louça amanhã', { rest: 'lavar a louça amanhã' }],
  ])('%s', (text, expected) => {
    expect(parseRecurrence(text)).toEqual(expected);
  });
});
