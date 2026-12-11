import { describe, expect, it } from 'vitest';
import { looksCompound, parseRules, type RuleContext } from './rules.ts';

const GIBA = '00000000-0000-4000-8000-000000000011';
const DEISE = '00000000-0000-4000-8000-000000000012';
const ctx: RuleContext = {
  today: '2026-10-26',
  members: [
    { id: GIBA, display_name: 'Giba' },
    { id: DEISE, display_name: 'Deise' },
  ],
};

describe('parseRules', () => {
  it.each([
    ['ajuda', { type: 'help' }],
    ['/ajuda', { type: 'help' }],
    ['Me ensina', { type: 'help' }],
    ['não sei usar', { type: 'help' }],
    ['como usar', { type: 'help' }],
    ['comandos', { type: 'help' }],
    ['ajuda fotos', { type: 'help', topic: 'fotos' }],
    ['ajuda lembretes', { type: 'help', topic: 'lembretes' }],
    ['Modo sério', { type: 'set_persona', intensity: 'off' }],
    ['sem piada', { type: 'set_persona', intensity: 'off' }],
    ['modo camarada', { type: 'set_persona', intensity: 'full' }],
    ['modo aprendiz', { type: 'set_guidance', mode: 'guided' }],
    ['desfazer', { type: 'undo' }],
    ['Errei!', { type: 'undo' }],
    ['resumo da semana', { type: 'weekly_summary' }],
    ['ativar resumo diário', { type: 'set_summary', kind: 'daily', enabled: true }],
    [
      'ativar resumo diário às 8h30',
      { type: 'set_summary', kind: 'daily', enabled: true, time: '08:30' },
    ],
    ['desativar resumo diário', { type: 'set_summary', kind: 'daily', enabled: false }],
    [
      'resumo semanal domingo às 19h',
      { type: 'set_summary', kind: 'weekly', enabled: true, day: 0, time: '19:00' },
    ],
    [
      'ligar resumo semanal na sexta 18h',
      { type: 'set_summary', kind: 'weekly', enabled: true, day: 5, time: '18:00' },
    ],
    ['sem resumo semanal', { type: 'set_summary', kind: 'weekly', enabled: false }],
    [
      'ativar agenda diária às 7h',
      { type: 'set_summary', kind: 'agenda', enabled: true, time: '07:00' },
    ],
    [
      'agenda do dia às 6h30',
      { type: 'set_summary', kind: 'agenda', enabled: true, time: '06:30' },
    ],
    ['desativar agenda diária', { type: 'set_summary', kind: 'agenda', enabled: false }],
    ['sem agenda do dia', { type: 'set_summary', kind: 'agenda', enabled: false }],
    ['O que falta fazer?', { type: 'list_tasks', view: 'open' }],
    ['pendentes', { type: 'list_tasks', view: 'open' }],
    ['O que está atrasado?', { type: 'list_tasks', view: 'overdue' }],
    ['O que vence esta semana?', { type: 'list_tasks', view: 'due_week' }],
    ['Quais tarefas estão comigo?', { type: 'list_tasks', view: 'mine' }],
    ['O que foi concluído nesta semana?', { type: 'list_tasks', view: 'completed_week' }],
    ['Mostre as tarefas com fotos', { type: 'list_tasks', view: 'with_photos' }],
    ['O que a Deise concluiu?', { type: 'list_tasks', view: 'completed_by', memberId: DEISE }],
    ['tarefas da Deise', { type: 'list_tasks', view: 'member', memberId: DEISE }],
    ['feito 2', { type: 'complete_task', ref: { index: 2 } }],
    ['Concluí a louça', { type: 'complete_task', ref: { query: 'louca' } }],
    ['louça feita', { type: 'complete_task', ref: { query: 'louca' } }],
    ['reabrir 1', { type: 'reopen_task', ref: { index: 1 } }],
    ['cancelar lixo', { type: 'cancel_task', ref: { query: 'lixo' } }],
    ['detalhes 3', { type: 'task_details', ref: { index: 3 } }],
    ['2', { type: 'choose', index: 2 }],
    ['sim', { type: 'confirm', yes: true }],
    ['não', { type: 'confirm', yes: false }],
    [
      'adiar louça para sexta',
      { type: 'update_task', ref: { query: 'louca' }, date: '2026-10-30' },
    ],
  ])('%s', (text, expected) => {
    expect(parseRules(text, ctx)).toEqual(expected);
  });

  it('cria tarefa com data, hora e responsável', () => {
    expect(parseRules('Nova tarefa: lavar a louça amanhã às 20h pra Deise', ctx)).toEqual({
      type: 'create_task',
      title: 'Lavar a louça',
      date: '2026-10-27',
      time: '20:00',
      assignee: DEISE,
    });
  });

  it('cria tarefa sem prazo, compartilhada e urgente', () => {
    expect(parseRules('anota: trocar o filtro, pros dois, urgente', ctx)).toEqual({
      type: 'create_task',
      title: 'Trocar o filtro',
      assignee: 'shared',
      priority: 'high',
    });
  });

  it('"preciso que a Deise ..." atribui à Deise', () => {
    expect(parseRules('preciso que a Deise passe o aspirador no sábado', ctx)).toMatchObject({
      type: 'create_task',
      title: 'Passe o aspirador',
      date: '2026-10-31',
      assignee: DEISE,
    });
  });

  it('"pra mim" vira o próprio membro', () => {
    expect(parseRules('criar regar plantas sábado comigo', ctx)).toMatchObject({
      title: 'Regar plantas',
      date: '2026-10-31',
      assignee: 'me',
    });
  });

  it('não confunde "tarefas" (lista) com criação', () => {
    expect(parseRules('tarefas', ctx)).toEqual({ type: 'list_tasks', view: 'open' });
    expect(parseRules('/tarefas', ctx)).toEqual({ type: 'list_tasks', view: 'open' });
  });

  it('texto livre fica para a IA ou para as sugestões', () => {
    expect(parseRules('lavar a louça amanhã', ctx)).toBeNull();
    expect(parseRules('qual a capital da França?', ctx)).toBeNull();
  });

  describe('Agenda pessoal', () => {
    it('"me lembra de..." cria item pessoal, sem responsável e sem perguntar', () => {
      expect(parseRules('Me lembra de ir ao dentista quinta às 15h', ctx)).toEqual({
        type: 'create_task',
        title: 'Ir ao dentista',
        date: '2026-10-29',
        time: '15:00',
        module: 'personal',
      });
      expect(parseRules('me lembre amanhã de ligar pra Deise', ctx)).toEqual({
        type: 'create_task',
        title: 'Ligar pra Deise',
        date: '2026-10-27',
        module: 'personal',
      });
    });

    it('outros jeitos de pedir para a Agenda', () => {
      for (const text of [
        'agendar reunião sexta às 14h',
        'agenda reunião sexta às 14h',
        'compromisso: reunião sexta às 14h',
        'criar um compromisso: reunião sexta às 14h',
        'reunião sexta às 14h na minha agenda',
      ]) {
        expect(parseRules(text, ctx)).toEqual({
          type: 'create_task',
          title: 'Reunião',
          date: '2026-10-30',
          time: '14:00',
          module: 'personal',
        });
      }
    });

    it('"criar (um) lembrete..." cria compromisso na Agenda e não tarefa da casa', () => {
      for (const text of [
        'criar um lembrete de teste pra hoje as 18h',
        'criar lembrete pra hoje teste as 18h',
        'criar um lembrete: teste hoje as 18h',
        'novo lembrete: teste hoje às 18h',
        'adicionar lembrete de teste hoje às 18h',
        'lembrar de teste hoje às 18h',
      ]) {
        expect(parseRules(text, ctx)).toEqual({
          type: 'create_task',
          title: 'Teste',
          date: '2026-10-26',
          time: '18:00',
          module: 'personal',
        });
      }
      expect(parseRules('criar um lembrete: pegar teste hoje as 18h', ctx)).toEqual({
        type: 'create_task',
        title: 'Pegar teste',
        date: '2026-10-26',
        time: '18:00',
        module: 'personal',
      });
      expect(parseRules('criar um lembrete pra tomar remédio hoje às 18h', ctx)).toEqual({
        type: 'create_task',
        title: 'Tomar remédio',
        date: '2026-10-26',
        time: '18:00',
        module: 'personal',
      });
    });

    it('extrai os avisos antes do prazo sem confundir "1 hora" com horário', () => {
      expect(
        parseRules(
          'me lembra de pagar o IPTU dia 30 às 9h e me avisa 1 dia antes e 1 hora antes',
          ctx,
        ),
      ).toEqual({
        type: 'create_task',
        title: 'Pagar o IPTU',
        date: '2026-10-30',
        time: '09:00',
        module: 'personal',
        remindBefore: [60, 1440],
      });
      expect(parseRules('tarefa: trocar o filtro amanhã às 18h, avise 30 min antes', ctx)).toEqual({
        type: 'create_task',
        title: 'Trocar o filtro',
        date: '2026-10-27',
        time: '18:00',
        remindBefore: [30],
      });
      expect(
        parseRules('me lembra de X amanhã às 10h, me avisa meia hora antes', ctx),
      ).toMatchObject({ remindBefore: [30] });
    });

    it('antecedência fora da faixa ou em excesso é ignorada', () => {
      expect(
        parseRules('me lembra de X amanhã às 10h e me avisa 2 min antes', ctx),
      ).not.toHaveProperty('remindBefore');
      expect(
        parseRules(
          'me lembra de X amanhã às 10h, avisa 1 h antes, 2 h antes, 3 h antes e 4 h antes',
          ctx,
        ),
      ).toMatchObject({ remindBefore: [60, 120, 180] });
    });

    it('"me avisa 1 hora antes" sozinho não vira tarefa', () => {
      expect(parseRules('me avisa 1 hora antes', ctx)).toBeNull();
    });

    it('tarefa da casa explícita nunca pergunta, mesmo com assunto de compromisso', () => {
      expect(parseRules('nova tarefa: levar o gato ao dentista sexta', ctx)).toEqual({
        type: 'create_task',
        title: 'Levar o gato ao dentista',
        date: '2026-10-30',
      });
      expect(parseRules('tarefa: marcar consulta da Deise', ctx)).toMatchObject({
        title: 'Marcar consulta da Deise',
      });
      expect(parseRules('tarefa: marcar consulta da Deise', ctx)).not.toHaveProperty('ask');
    });

    it('sem módulo explícito nem responsável, pede para perguntar se é lembrete ou tarefa', () => {
      expect(parseRules('tenho que ir ao dentista quinta às 15h', ctx)).toEqual({
        type: 'create_task',
        title: 'Ir ao dentista',
        date: '2026-10-29',
        time: '15:00',
        ask: true,
      });
      expect(parseRules('tenho que ir na aula de dança sexta às 20h30', ctx)).toMatchObject({
        title: 'Ir na aula de dança',
        ask: true,
      });
      // Com responsável, é claramente tarefa da casa.
      expect(parseRules('anota: levar o carro pra Deise na consulta', ctx)).not.toHaveProperty(
        'ask',
      );
      // Mesmo sem assunto de compromisso, sem módulo explícito pergunta.
      expect(parseRules('preciso trocar o filtro', ctx)).toEqual({
        type: 'create_task',
        title: 'Trocar o filtro',
        ask: true,
      });
      // Sufixo ou verbo explícito de tarefa da casa não pergunta.
      expect(parseRules('lavar a louça tarefa da casa', ctx)).toEqual({
        type: 'create_task',
        title: 'Lavar a louça',
      });
      expect(parseRules('crie uma tarefa: lavar a louça', ctx)).toEqual({
        type: 'create_task',
        title: 'Lavar a louça',
      });
    });

    it('comandos separados: /agenda é pessoal, /hoje é da casa', () => {
      for (const text of ['/agenda', 'Minha agenda', 'meus compromissos']) {
        expect(parseRules(text, ctx)).toEqual({ type: 'list_tasks', view: 'agenda' });
      }
      for (const text of ['/hoje', 'o que vence hoje', 'pra hoje']) {
        expect(parseRules(text, ctx)).toEqual({ type: 'list_tasks', view: 'today' });
      }
      expect(parseRules('ajuda agenda', ctx)).toEqual({ type: 'help', topic: 'agenda' });
    });

    it('entende vocabulário coloquial pt-BR sem acionar a IA', () => {
      // Confirmação e desfazer
      for (const yes of ['blz', 'beleza', 'fechou', 'manda ver', 'combinado', 'ta bom']) {
        expect(parseRules(yes, ctx)).toEqual({ type: 'confirm', yes: true });
      }
      expect(parseRules('melhor nao', ctx)).toEqual({ type: 'confirm', yes: false });
      expect(parseRules('ops', ctx)).toEqual({ type: 'undo' });
      expect(parseRules('voltar atras', ctx)).toEqual({ type: 'undo' });

      // Consultas coloquiais
      expect(parseRules('o que tem pra hoje', ctx)).toEqual({ type: 'list_tasks', view: 'today' });
      expect(parseRules('hj', ctx)).toEqual({ type: 'list_tasks', view: 'today' });
      expect(parseRules('pendências', ctx)).toEqual({ type: 'list_tasks', view: 'open' });
      expect(parseRules('o que venceu', ctx)).toEqual({ type: 'list_tasks', view: 'overdue' });
      expect(parseRules('minhas pendências', ctx)).toEqual({ type: 'list_tasks', view: 'mine' });
      expect(parseRules('essa semana', ctx)).toEqual({ type: 'list_tasks', view: 'due_week' });

      // Conclusão e adiamento coloquiais
      expect(parseRules('já fiz 2', ctx)).toEqual({ type: 'complete_task', ref: { index: 2 } });
      expect(parseRules('tá feito o lixo', ctx)).toEqual({
        type: 'complete_task',
        ref: { query: 'lixo' },
      });
      expect(parseRules('resolvi pagar luz', ctx)).toEqual({
        type: 'complete_task',
        ref: { query: 'pagar luz' },
      });
      expect(parseRules('joga o lixo pra sexta', ctx)).toEqual({
        type: 'update_task',
        ref: { query: 'lixo' },
        date: '2026-10-30',
      });
      expect(parseRules('empurra 1 pra amanh', ctx)).toEqual({
        type: 'update_task',
        ref: { index: 1 },
        date: '2026-10-27',
      });

      // Criação coloquial (sem módulo explícito → pergunta)
      expect(parseRules('bota comprar leite amanh', ctx)).toEqual({
        type: 'create_task',
        title: 'Comprar leite',
        date: '2026-10-27',
        ask: true,
      });
      expect(parseRules('não posso esquecer de pagar internet hj', ctx)).toEqual({
        type: 'create_task',
        title: 'Pagar internet',
        date: '2026-10-26',
        ask: true,
      });
    });

    it('negação nunca dispara conclusão por engano', () => {
      expect(parseRules('não fiz o lixo', ctx)).toBeNull();
      expect(parseRules('ainda não terminei a louça', ctx)).toBeNull();
      expect(parseRules('nunca concluí 1', ctx)).toBeNull();
      expect(parseRules('o lixo não tá pronto', ctx)).toBeNull();
    });

    it('entende criação de tarefa recorrente direto pela conversa', () => {
      expect(parseRules('toda segunda lavar o banheiro às 9h', ctx)).toEqual({
        type: 'create_task',
        title: 'Lavar o banheiro',
        time: '09:00',
        recurrence: { frequency: 'weekly', byWeekday: [1] },
        ask: true,
      });
      expect(parseRules('todo dia 5 pagar a internet', ctx)).toEqual({
        type: 'create_task',
        title: 'Pagar a internet',
        recurrence: { frequency: 'monthly', dayOfMonth: 5 },
        ask: true,
      });
      expect(parseRules('todo dia às 8h regar plantas', ctx)).toEqual({
        type: 'create_task',
        title: 'Regar plantas',
        time: '08:00',
        recurrence: { frequency: 'daily' },
        ask: true,
      });
    });
  });

  describe('Missão de Treino', () => {
    const active = { ...ctx, training: 'active' as const };
    const paused = { ...ctx, training: 'paused' as const };

    it.each([
      ['treino', { type: 'training', action: 'start' }],
      ['Reiniciar treino', { type: 'training', action: 'restart' }],
      ['continuar treino', { type: 'training', action: 'resume' }],
      ['sair do treino', { type: 'training', action: 'skip' }],
      ['pausar treino', { type: 'training', action: 'pause' }],
      ['ajuda treino', { type: 'help', topic: 'treino' }],
    ])('%s vale a qualquer momento', (text, expected) => {
      expect(parseRules(text, ctx)).toEqual(expected);
    });

    it('comandos curtos só valem com o treino em curso', () => {
      for (const word of ['depois', 'pular', 'próximo']) {
        expect(parseRules(word, ctx)).toBeNull();
      }
      expect(parseRules('depois', active)).toEqual({ type: 'training', action: 'pause' });
      expect(parseRules('Pular', active)).toEqual({ type: 'training', action: 'skip' });
      expect(parseRules('próximo', active)).toEqual({ type: 'training', action: 'next' });
      expect(parseRules('continuar', paused)).toEqual({ type: 'training', action: 'resume' });
      expect(parseRules('continuar', active)).toBeNull();
    });

    it('"Treino: ..." cria a tarefa de treino só durante o treino', () => {
      expect(parseRules('Treino: regar as plantas amanhã', active)).toEqual({
        type: 'create_task',
        title: 'Regar as plantas',
        date: '2026-10-27',
      });
      expect(parseRules('Treino: regar as plantas amanhã', ctx)).toBeNull();
    });
  });
});

describe('looksCompound', () => {
  it.each([
    'me lembra de tomar o remédio às 9h, ligar pro banco às 14h e pagar a luz de noite',
    'amanhã lavar o carro e sexta levar o lixo',
    'me lembra amanhã:\n- comprar pão\n- buscar a encomenda',
    '1) varrer a sala\n2) lavar a louça',
  ])('vários itens: %s', (text) => {
    expect(looksCompound(text)).toBe(true);
  });

  it.each([
    'me lembra de ir ao dentista quinta às 15h',
    'me lembra de pagar o IPTU dia 10 às 9h e me avisa 1 dia antes e 1 hora antes',
    'reunião amanhã das 9h às 10h',
    'jantar hoje às 8 da noite',
    'Nova tarefa:\nlavar a louça amanhã às 20h',
    'comprar pão e leite',
  ])('um item só: %s', (text) => {
    expect(looksCompound(text)).toBe(false);
  });
});
