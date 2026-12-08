import type { Task } from '@camarada/db';
import { zonedToUtcIso } from '@camarada/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AGENDA_ICON,
  agendaDayHtmlMessages,
  agendaDayReply,
  dividir_mensagens,
  escolher_icone,
  escapeHtml,
  formatar_cabecalho,
  formatar_dia,
  formatar_item,
  formatar_rodape,
} from './agenda-card.ts';
import {
  agendaWeekHtmlMessages,
  agendaWeekReply,
  taskListHtmlMessages,
  taskListReply,
  type AgendaWeekInput,
  type ReplyContext,
} from './replies.ts';

const TZ = 'America/Sao_Paulo';
const CTX: ReplyContext = { intensity: 'full', tz: TZ, names: new Map() };

function makeTask(title: string, day: string, time: string, overrides: Partial<Task> = {}): Task {
  return {
    id: crypto.randomUUID(),
    household_id: 'hh-1',
    title,
    description: null,
    status: 'pending',
    priority: 'normal',
    effort: null,
    is_tutorial: false,
    module: 'personal',
    owner_member_id: 'm-1',
    category: null,
    room: null,
    location: null,
    preparation: null,
    assigned_to_member_id: null,
    created_by_member_id: 'm-1',
    due_at: zonedToUtcIso(day, time, TZ),
    remind_before_minutes: [60],
    reminder_mode: 'default',
    remind_at_due: true,
    recurrence_rule_id: null,
    completed_by_member_id: null,
    completed_at: null,
    created_at: '2026-12-01T12:00:00.000Z',
    updated_at: '2026-12-01T12:00:00.000Z',
    is_overdue: false,
    photo_count: 0,
    ...overrides,
  };
}

function makeInput(overrides: Partial<AgendaWeekInput> = {}): AgendaWeekInput {
  return {
    today: '2026-12-07',
    weekStart: '2026-12-07',
    weekEnd: '2026-12-13',
    todayItems: [],
    earlierItems: [],
    upcomingItems: [],
    outsideCount: 0,
    more: false,
    ...overrides,
  };
}

describe('agenda-card: funções modulares', () => {
  it('escolher_icone identifica categorias por palavras-chave, ignora acentos e usa 📌 como padrão', () => {
    expect(escolher_icone('tomar o remédio')).toBe('💊');
    expect(escolher_icone('comprar medicamento')).toBe('💊');
    expect(escolher_icone('ir no mercado')).toBe('🛒');
    expect(escolher_icone('fazer compras')).toBe('🛒');
    expect(escolher_icone('ir na lavanderia')).toBe('🧺');
    expect(escolher_icone('ligar pro banco')).toBe('📞');
    expect(escolher_icone('telefonar pra mãe')).toBe('📞');
    expect(escolher_icone('buscar Iuri e Tamiris na rodoviária')).toBe('🚌');
    expect(escolher_icone('viagem de trabalho')).toBe('🚌');
    expect(escolher_icone('pegar chocolate na Mangian Cacao')).toBe('🍫');
    expect(escolher_icone('tomar café com Ana')).toBe('🍫');
    expect(escolher_icone('ir ao dentista')).toBe(DEFAULT_AGENDA_ICON);
    // Não casa parcialmente ("desligar" não é "ligar").
    expect(escolher_icone('desligar o registro')).toBe(DEFAULT_AGENDA_ICON);
    // Mapa configurável e extensível.
    expect(escolher_icone('ir ao médico', [{ icon: '🩺', keywords: ['médico'] }])).toBe('🩺');
  });

  it('formatar_cabecalho monta texto puro e HTML sem divisórias longas', () => {
    expect(formatar_cabecalho('2026-12-07', 'plain')).toBe('📅 AGENDA · seg., 07/12');
    expect(formatar_cabecalho('2026-12-07', 'html')).toBe('📅 <b>AGENDA</b> · seg., 07/12');
  });

  it('formatar_item capitaliza só a primeira letra, preserva nomes próprios e escapa HTML', () => {
    const item = makeTask('buscar Iuri & Tamiris <rodoviaria>', '2026-12-08', '20:00');
    expect(formatar_item(item, 5, { tz: TZ, format: 'plain' })).toBe(
      '5  20:00  🚌 Buscar Iuri & Tamiris <rodoviaria>',
    );
    expect(formatar_item(item, 5, { tz: TZ, format: 'html' })).toBe(
      '<code>5  20:00</code> 🚌 Buscar Iuri &amp; Tamiris &lt;rodoviaria&gt;',
    );
    expect(escapeHtml('A & B <C>')).toBe('A &amp; B &lt;C&gt;');
  });

  it('formatar_dia ignora dias sem compromissos', () => {
    expect(formatar_dia('2026-12-08', [], { today: '2026-12-07', startIndex: 1, tz: TZ })).toBe('');
  });

  it('formatar_rodape gera formato compacto em texto puro e HTML tocável', () => {
    expect(formatar_rodape({ weekEnd: '2026-12-13', hasItems: true, format: 'plain' })).toBe(
      ['Até dom., 13/12', '────────────', '✓ feito   👁 ver   ✕ cancelar'].join('\n'),
    );
    expect(formatar_rodape({ weekEnd: '2026-12-13', hasItems: true, format: 'html' })).toBe(
      [
        '<i>Até dom., 13/12</i>',
        '',
        '✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>',
      ].join('\n'),
    );
  });
});

describe('agendaWeekReply e agendaWeekHtmlMessages', () => {
  it('dia e semana vazios: exibe Hoje: livre ✨ sem comandos de rodapé', () => {
    const plain = agendaWeekReply(CTX, makeInput());
    expect(plain).toBe(
      [
        '📅 AGENDA · seg., 07/12',
        '',
        'Hoje: livre ✨',
        '',
        'Sem compromissos até dom., 13/12.',
      ].join('\n'),
    );
    const [html] = agendaWeekHtmlMessages(CTX, makeInput({ outsideCount: 2 }));
    expect(html).toBe(
      [
        '📅 <b>AGENDA</b> · seg., 07/12',
        '',
        'Hoje: livre ✨',
        '',
        '<i>Sem compromissos até dom., 13/12.</i>',
        '<i>Há 2 fora da semana (painel).</i>',
      ].join('\n'),
    );
  });

  it('só hoje: lista sob ▸ HOJE · dia, dd/mm sem repetir "Hoje: livre"', () => {
    const input = makeInput({
      todayItems: [
        makeTask('tomar o remédio', '2026-12-07', '09:00'),
        makeTask('ir ao dentista', '2026-12-07', '15:00'),
      ],
    });
    expect(agendaWeekReply(CTX, input)).toBe(
      [
        '📅 AGENDA · seg., 07/12',
        '',
        '▸ HOJE · seg., 07/12',
        '1  09:00  💊 Tomar o remédio',
        '2  15:00  📌 Ir ao dentista',
        '',
        'Até dom., 13/12',
        '────────────',
        '✓ feito   👁 ver   ✕ cancelar',
      ].join('\n'),
    );
  });

  it('vários dias (exemplo completo): hoje livre, AMANHÃ, QUINTA (em 3 dias) em HTML e texto puro', () => {
    const input = makeInput({
      upcomingItems: [
        makeTask('tomar o remédio', '2026-12-08', '09:00'),
        makeTask('ir no mercado', '2026-12-08', '11:00'),
        makeTask('ir na lavanderia', '2026-12-08', '13:00'),
        makeTask('ligar pro banco', '2026-12-08', '14:00'),
        makeTask('buscar Iuri e Tamiris na rodoviária', '2026-12-08', '20:00'),
        makeTask('pegar chocolate na Mangian Cacao', '2026-12-10', '15:00'),
      ],
    });

    const [html] = agendaWeekHtmlMessages(CTX, input);
    expect(html).toBe(
      [
        '📅 <b>AGENDA</b> · seg., 07/12',
        '',
        'Hoje: livre ✨',
        '',
        '▸ <b>AMANHÃ</b> · ter., 08/12',
        '<code>1  09:00</code> 💊 Tomar o remédio',
        '<code>2  11:00</code> 🛒 Ir no mercado',
        '<code>3  13:00</code> 🧺 Ir na lavanderia',
        '<code>4  14:00</code> 📞 Ligar pro banco',
        '<code>5  20:00</code> 🚌 Buscar Iuri e Tamiris na rodoviária',
        '',
        '▸ <b>QUINTA</b> · qui., 10/12 (em 3 dias)',
        '<code>6  15:00</code> 🍫 Pegar chocolate na Mangian Cacao',
        '',
        '<i>Até dom., 13/12</i>',
        '',
        '✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>',
      ].join('\n'),
    );

    const plain = agendaWeekReply(CTX, input);
    expect(plain).toContain('▸ AMANHÃ · ter., 08/12\n1  09:00  💊 Tomar o remédio');
    expect(plain).toContain(
      '▸ QUINTA · qui., 10/12 (em 3 dias)\n6  15:00  🍫 Pegar chocolate na Mangian Cacao',
    );
    expect(plain).not.toContain('──────────────────────');
  });

  it('10+ itens: alinha números à direita com padding consistente em plain e HTML', () => {
    const items = Array.from({ length: 11 }, (_, i) => {
      const hour = String(8 + i).padStart(2, '0');
      const day = i < 5 ? '2026-12-07' : '2026-12-08';
      return makeTask(`item ${i + 1}`, day, `${hour}:00`);
    });
    const input = makeInput({
      todayItems: items.slice(0, 5),
      upcomingItems: items.slice(5),
    });

    const plain = agendaWeekReply(CTX, input);
    expect(plain).toContain(' 1  08:00  📌 Item 1');
    expect(plain).toContain(' 9  16:00  📌 Item 9');
    expect(plain).toContain('10  17:00  📌 Item 10');
    expect(plain).toContain('11  18:00  📌 Item 11');

    const [html] = agendaWeekHtmlMessages(CTX, input);
    expect(html).toContain('<code> 1  08:00</code> 📌 Item 1');
    expect(html).toContain('<code>10  17:00</code> 📌 Item 10');
  });

  it('item atrasado aparece no bloco ⚠️ ATRASADOS no topo, antes de HOJE', () => {
    const input = makeInput({
      today: '2026-12-09',
      earlierItems: [makeTask('tomar o remédio', '2026-12-07', '09:00', { is_overdue: true })],
      todayItems: [
        makeTask('ligar pro banco', '2026-12-09', '08:00', { is_overdue: true }),
        makeTask('ir no mercado', '2026-12-09', '16:00', { is_overdue: false }),
      ],
      upcomingItems: [makeTask('pegar chocolate', '2026-12-10', '15:00')],
    });

    const [html] = agendaWeekHtmlMessages(CTX, input);
    expect(html).toBe(
      [
        '📅 <b>AGENDA</b> · qua., 09/12',
        '',
        '⚠️ <b>ATRASADOS</b>',
        '<code>1  07/12</code> 💊 Tomar o remédio',
        '<code>2  08:00</code> 📞 Ligar pro banco',
        '',
        '▸ <b>HOJE</b> · qua., 09/12',
        '<code>3  16:00</code> 🛒 Ir no mercado',
        '',
        '▸ <b>AMANHÃ</b> · qui., 10/12',
        '<code>4  15:00</code> 🍫 Pegar chocolate',
        '',
        '<i>Até dom., 13/12</i>',
        '',
        '✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>',
      ].join('\n'),
    );
  });

  it('dia com mais de 6 itens agrupa por período (manhã, tarde e noite)', () => {
    const items = [
      makeTask('tomar o remédio', '2026-12-08', '08:00'),
      makeTask('ligar pro banco', '2026-12-08', '10:30'),
      makeTask('ir no mercado', '2026-12-08', '11:59'),
      makeTask('ir na lavanderia', '2026-12-08', '12:00'),
      makeTask('pegar chocolate', '2026-12-08', '17:59'),
      makeTask('buscar na rodoviária', '2026-12-08', '18:00'),
      makeTask('revisar plano', '2026-12-08', '21:00'),
    ];
    const blockPlain = formatar_dia('2026-12-08', items, {
      today: '2026-12-07',
      startIndex: 1,
      tz: TZ,
      format: 'plain',
    });
    expect(blockPlain).toBe(
      [
        '▸ AMANHÃ · ter., 08/12',
        '☀️ Manhã',
        '1  08:00  💊 Tomar o remédio',
        '2  10:30  📞 Ligar pro banco',
        '3  11:59  🛒 Ir no mercado',
        '🌤 Tarde',
        '4  12:00  🧺 Ir na lavanderia',
        '5  17:59  🍫 Pegar chocolate',
        '🌙 Noite',
        '6  18:00  🚌 Buscar na rodoviária',
        '7  21:00  📌 Revisar plano',
      ].join('\n'),
    );

    const blockHtml = formatar_dia('2026-12-08', items, {
      today: '2026-12-07',
      startIndex: 1,
      tz: TZ,
      format: 'html',
    });
    expect(blockHtml).toContain('<i>☀️ Manhã</i>');
    expect(blockHtml).toContain('<i>🌤 Tarde</i>');
    expect(blockHtml).toContain('<i>🌙 Noite</i>');

    // Com exatamente 6 itens, não agrupa por período.
    const sixBlock = formatar_dia('2026-12-08', items.slice(0, 6), {
      today: '2026-12-07',
      startIndex: 1,
      tz: TZ,
      format: 'plain',
    });
    expect(sixBlock).not.toContain('☀️ Manhã');
  });

  it('divide mensagens no limite do Telegram sempre entre dias (nunca no meio de um dia)', () => {
    const day1 =
      '▸ <b>AMANHÃ</b> · ter., 08/12\n<code>1  09:00</code> 💊 A\n<code>2  11:00</code> 🛒 B';
    const day2 = '▸ <b>QUARTA</b> · qua., 09/12 (em 2 dias)\n<code>3  10:00</code> 📞 C';
    const footer = '<i>Até dom., 13/12</i>';
    const parts = dividir_mensagens(['📅 <b>AGENDA</b> · seg., 07/12', day1, day2, footer], 130);
    expect(parts.length).toBeGreaterThan(1);
    // Cada dia permanece inteiro na sua mensagem.
    expect(parts.some((p) => p.includes(day1))).toBe(true);
    expect(parts.some((p) => p.includes(day2))).toBe(true);
    expect(parts.every((p) => p.length <= 130)).toBe(true);
  });

  it('agendaDayHtmlMessages e agendaDayReply formatam o dia com atrasados, hoje e escape HTML', () => {
    expect(agendaDayReply({ today: '2026-12-08', tz: TZ, items: [] })).toBe(
      '📅 AGENDA · ter., 08/12\n\nHoje: livre ✨',
    );
    const [html] = agendaDayHtmlMessages({
      today: '2026-12-08',
      tz: TZ,
      items: [
        {
          title: 'pagar <boleto>',
          due_at: zonedToUtcIso('2026-12-07', '09:00', TZ),
          is_overdue: true,
        },
        { title: 'dentista', due_at: zonedToUtcIso('2026-12-08', '15:00', TZ), is_overdue: false },
      ],
    });
    expect(html).toContain('📅 <b>AGENDA</b> · ter., 08/12');
    expect(html).toContain('⚠️ <b>ATRASADOS</b>');
    expect(html).toContain('Pagar &lt;boleto&gt;');
    expect(html).toContain('▸ <b>HOJE</b> · ter., 08/12');
    expect(html).toContain('<code>2  15:00</code> 📌 Dentista');
  });

  it('taskListHtmlMessages e taskListReply seguem o mesmo padrão visual da Agenda com responsável e seções', () => {
    const ctxWithMembers: ReplyContext = {
      ...CTX,
      names: new Map([['m1', 'Ana']]),
    };
    const tasks: Task[] = [
      {
        ...makeTask('pagar <conta>', '2026-12-07', '09:00', { is_overdue: true }),
        module: 'home',
        assigned_to_member_id: 'm1',
      },
      {
        ...makeTask('ir no mercado', '2026-12-08', '18:00', { is_overdue: false }),
        module: 'home',
        assigned_to_member_id: null,
      },
      {
        ...makeTask('organizar gaveta', '2026-12-08', '18:00', { is_overdue: false }),
        module: 'home',
        due_at: null,
        assigned_to_member_id: 'm1',
      },
    ];

    const [html] = taskListHtmlMessages(ctxWithMembers, {
      icon: '📋',
      title: 'TAREFAS',
      today: '2026-12-08',
      tasks,
      more: false,
    });
    expect(html).toContain('📋 <b>TAREFAS</b> · ter., 08/12');
    expect(html).toContain('⚠️ <b>ATRASADAS</b>');
    expect(html).toContain('<code>1  07/12</code> 📌 Pagar &lt;conta&gt; · <i>Ana</i>');
    expect(html).toContain('▸ <b>HOJE</b> · ter., 08/12');
    expect(html).toContain('<code>2  18:00</code> 🛒 Ir no mercado · <i>Compartilhada</i>');
    expect(html).toContain('▸ <b>SEM PRAZO</b>');
    expect(html).toContain('<code>3  --:--</code> 📌 Organizar gaveta · <i>Ana</i>');
    expect(html).toContain('✓ <code>feito</code>   👁 <code>ver</code>   ✕ <code>cancelar</code>');

    const plain = taskListReply(ctxWithMembers, {
      icon: '📋',
      title: 'TAREFAS',
      today: '2026-12-08',
      tasks,
      more: false,
    });
    expect(plain).toContain('📋 TAREFAS · ter., 08/12');
    expect(plain).toContain('2  18:00  🛒 Ir no mercado · Compartilhada');
    expect(plain).toContain('✓ feito   👁 ver   ✕ cancelar');
  });
});
