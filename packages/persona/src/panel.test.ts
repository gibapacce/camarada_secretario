import { describe, expect, it } from 'vitest';
import { actionMessage, failureMessage, isSensitive, panelText } from './panel.ts';
import { isNoop, resultMessage } from './results.ts';

describe('panelText', () => {
  it('usa rótulos neutros em off', () => {
    const t = panelText('off');
    expect(t.tasksTitle).toBe('Tarefas');
    expect(t.photosTitle).toBe('Fotos');
    expect(t.greeting('Ana')).toBeNull();
  });

  it('mantém rótulos funcionais em light e full, com tema só nos textos de apoio', () => {
    expect(panelText('light').tasksTitle).toBe('Tarefas');
    expect(panelText('full').nav.summary).toBe('Resumo');
    expect(panelText('full').counters.open).toBe('Pendentes');
    expect(panelText('full').greeting('Ana')).toContain('camarada Ana');
  });

  it('mantém as mesmas chaves em todos os níveis', () => {
    const keys = Object.keys(panelText('off')).sort();
    expect(Object.keys(panelText('light')).sort()).toEqual(keys);
    expect(Object.keys(panelText('full')).sort()).toEqual(keys);
  });
});

describe('actionMessage', () => {
  it('mostra o título exato em todos os níveis', () => {
    const title = 'Lavar a louça $& {t}';
    for (const level of ['off', 'light', 'full'] as const) {
      expect(actionMessage('completed', title, level)).toContain(`"${title}"`);
    }
  });

  it('off é direto, full tem tempero', () => {
    expect(actionMessage('created', 'Varrer', 'off')).toBe('Tarefa criada: "Varrer".');
    expect(actionMessage('created', 'Varrer', 'light')).toBe('🚩 Missão registrada: "Varrer".');
    expect(actionMessage('created', 'Varrer', 'full')).toMatch(
      /^🚩 Missão registrada: "Varrer"\. .*Miau!$/,
    );
  });

  it('usa tom neutro em assuntos sensíveis mesmo em full', () => {
    expect(actionMessage('created', 'Marcar consulta no médico', 'full')).toBe(
      'Tarefa criada: "Marcar consulta no médico".',
    );
  });
});

describe('isSensitive', () => {
  it.each(['Ir ao HOSPITAL', 'pagar dívida do cartão', 'Remédio da tarde', 'velório da tia'])(
    'detecta "%s"',
    (text) => expect(isSensitive(text)).toBe(true),
  );

  it.each(['Lavar a louça', 'Consertar a pia', 'Comprar sachê'])('ignora "%s"', (text) =>
    expect(isSensitive(text)).toBe(false),
  );
});

describe('failureMessage', () => {
  it('falha certa: diz o que não foi feito, o motivo e que nada mudou', () => {
    expect(
      failureMessage('off', { event: 'completed', title: 'Varrer', code: 'task_cancelled' }),
    ).toBe('Não consegui concluir a tarefa "Varrer". A tarefa está cancelada. Nada foi alterado.');
    for (const level of ['off', 'light', 'full'] as const) {
      expect(failureMessage(level)).toContain('Nada foi alterado; pode tentar de novo.');
    }
  });

  it('resultado incerto: não diz que nada mudou e pede para conferir antes de repetir', () => {
    const panel = failureMessage('off', {
      event: 'created',
      title: 'Varrer',
      code: 'network_error',
      uncertain: true,
    });
    expect(panel).toBe(
      'Não consegui confirmar se a tarefa "Varrer" foi criada. A conexão caiu antes da resposta. Confira na tela antes de tentar de novo, para não criar em dobro.',
    );
    expect(
      failureMessage('full', { event: 'completed', uncertain: true, channel: 'chat' }),
    ).toMatch(/^😿 Não consegui confirmar se a tarefa foi concluída\..*"pendentes"/);
    expect(
      failureMessage('off', {
        event: 'created',
        count: 3,
        code: 'db_unavailable',
        uncertain: true,
      }),
    ).toMatch(/^Não consegui confirmar se os 3 itens foram criados\./);
  });
});

const fmt = {
  tz: 'America/Sao_Paulo',
  memberName: (id: string | null) => (id ? 'Deise' : 'Compartilhada'),
};
const base = {
  title: 'Lavar a louça',
  status: 'pending',
  due_at: '2026-11-13T23:00:00Z',
  assigned_to_member_id: null,
};

describe('resultMessage', () => {
  it('ao editar, diz a tarefa e só o que mudou', () => {
    const r = {
      event: 'task_updated',
      task: base,
      changes: { due_at: '2026-11-14T21:00:00+00:00', assigned_to_member_id: 'x' },
    };
    expect(resultMessage('updated', r, 'off', fmt)).toBe(
      'Tarefa atualizada: "Lavar a louça".\nNovo prazo: sáb., 14/11, 18:00.\nAgora está com Deise.',
    );
    expect(
      resultMessage('updated', { ...r, changes: { title: 'Lavar a louça' } }, 'off', fmt, {
        title: 'Louça',
      }),
    ).toContain('Novo nome (antes: "Louça").');
  });

  it('item da Agenda: cita a Agenda, é privado e não tem responsável', () => {
    const task = {
      ...base,
      module: 'personal',
      location: 'Clínica Sorriso',
      preparation: 'Carteirinha',
      remind_before_minutes: [1440, 60],
    };
    expect(resultMessage('created', { event: 'task_created', task }, 'full', fmt)).toBe(
      [
        'Compromisso criado na sua Agenda: "Lavar a louça".',
        'Agenda pessoal (só você vê)',
        'Quando: sex., 13/11, 20:00',
        'Local: Clínica Sorriso',
        'Levar/preparar: Carteirinha',
        'Avisos: 1 h antes, 1 dia antes',
      ].join('\n'),
    );
    const semData = { ...base, module: 'personal', due_at: null };
    expect(
      resultMessage('created', { event: 'task_created', task: semData }, 'off', fmt),
    ).toContain('Quando: sem data');
  });

  it('bot: cartão com divisórias horizontais, cabeçalho e tempero separado por linha em branco só na tarefa da casa', () => {
    const rule = '──────────────────────';
    const card = { ...fmt, style: 'card' as const };
    const home = resultMessage('completed', { event: 'task_completed', task: base }, 'full', card);
    expect(home).toBe(
      [
        rule,
        '📋 TAREFA · concluída',
        rule,
        '"Lavar a louça"',
        rule,
        '',
        'Vitória do proletariado! A burguesia da pia treme.',
      ].join('\n'),
    );

    const agenda = { ...base, module: 'personal', location: 'Clínica A' };
    const created = resultMessage('created', { event: 'task_created', task: agenda }, 'full', card);
    expect(created).toBe(
      [
        rule,
        '📅 COMPROMISSO · criado',
        rule,
        '"Lavar a louça"',
        'Agenda pessoal (só você vê)',
        'Quando: sex., 13/11, 20:00',
        'Local: Clínica A',
        rule,
      ].join('\n'),
    );
    expect(
      resultMessage('cancelled', { event: 'task_cancelled', task: agenda }, 'full', card),
    ).toContain('📅 COMPROMISSO · cancelado');
    // Painel (sem style) segue em texto corrido e também chama de compromisso.
    expect(resultMessage('completed', { event: 'task_completed', task: agenda }, 'off', fmt)).toBe(
      'Compromisso concluído: "Lavar a louça".',
    );
  });

  it('concordância: compromisso é masculino ("já estava concluído")', () => {
    const agenda = { ...base, module: 'personal' };
    expect(
      resultMessage('completed', { event: 'task_already_completed', task: agenda }, 'off', fmt),
    ).toBe('"Lavar a louça" já estava concluído. Nada mudou.');
    expect(
      resultMessage('cancelled', { event: 'task_already_cancelled', task: base }, 'off', fmt),
    ).toBe('"Lavar a louça" já estava cancelada. Nada mudou.');
  });

  it('falhas falam em compromisso quando o item é da Agenda', () => {
    expect(
      failureMessage('full', {
        event: 'completed',
        title: 'Dentista',
        module: 'personal',
        code: 'task_not_found',
      }),
    ).toBe(
      'Não consegui concluir o compromisso "Dentista". Tarefa não encontrada. Nada foi alterado.',
    );
    expect(
      failureMessage('off', {
        event: 'created',
        title: 'X',
        module: 'personal',
        uncertain: true,
        code: 'network_error',
      }),
    ).toContain('se o compromisso "X" foi criado');
  });

  it('descreve local, levar/preparar e avisos alterados em compromissos', () => {
    const r = {
      event: 'task_updated',
      task: base,
      changes: {
        location: 'Clínica Sorriso',
        preparation: null,
        remind_before_minutes: [60, 1440],
      },
    };
    expect(resultMessage('updated', r, 'off', fmt)).toBe(
      'Tarefa atualizada: "Lavar a louça".\nLocal: Clínica Sorriso.\nLevar/preparar removido.\nAvisos: 1 h antes, 1 dia antes.',
    );
    expect(
      resultMessage('updated', { ...r, changes: { remind_before_minutes: [] } }, 'off', fmt),
    ).toContain('Sem avisos antes do prazo.');
  });

  it('descreve o modo dos avisos escolhido no compromisso', () => {
    const agenda = { ...base, module: 'personal', remind_before_minutes: [60] };
    const create = (extra: object) =>
      resultMessage(
        'created',
        { event: 'task_created', task: { ...agenda, ...extra } },
        'off',
        fmt,
      );
    expect(create({ reminder_mode: 'custom', remind_at_due: true })).toContain(
      'Avisos (só estes): 1 h antes, na hora',
    );
    expect(create({ reminder_mode: 'custom', remind_at_due: false })).toContain(
      'Avisos (só estes): 1 h antes',
    );
    expect(
      create({ reminder_mode: 'custom', remind_at_due: false, remind_before_minutes: [] }),
    ).toContain('Avisos: nenhum neste item');
    const r = {
      event: 'task_updated',
      task: base,
      changes: { reminder_mode: 'custom', remind_at_due: false },
    };
    expect(resultMessage('updated', r, 'off', fmt)).toContain(
      'Avisos só do jeito escolhido neste item.\nAviso na hora desligado.',
    );
  });

  it('não finge mudança quando nada mudou', () => {
    expect(resultMessage('updated', { event: 'task_unchanged', task: base }, 'full', fmt)).toBe(
      'Nada mudou em "Lavar a louça": os dados já estavam assim.',
    );
    expect(isNoop('task_already_completed')).toBe(true);
    expect(isNoop('task_completed')).toBe(false);
  });

  it('mostra a próxima repetição ou o fim da série', () => {
    const next = { ...base, due_at: '2026-11-20T23:00:00Z' };
    expect(
      resultMessage(
        'completed',
        { event: 'task_completed', task: base, next_task: next },
        'off',
        fmt,
      ),
    ).toBe('Tarefa concluída: "Lavar a louça".\nPróxima: sex., 20/11, 20:00.');
    expect(
      resultMessage(
        'cancelled',
        { event: 'task_cancelled', task: base, recurrence_stopped: true },
        'off',
        fmt,
      ),
    ).toContain('As próximas repetições foram encerradas.');
  });

  it('ao desfazer, diz o que foi desfeito e o estado atual', () => {
    const r = {
      event: 'action_undone',
      undone_event_type: 'completed',
      task: base,
      cancelled_next_task_id: 'n',
    };
    expect(resultMessage('undone', r, 'off', fmt)).toBe(
      'Conclusão desfeita: "Lavar a louça" voltou a ficar pendente.\nA próxima repetição criada por essa ação foi removida.',
    );
    expect(resultMessage('undone', r, 'light', fmt)).toMatch(/^Autocrítica aceita\. Conclusão/);
  });

  it('ao desfazer um lote, cita todos os itens cancelados juntos', () => {
    const tasks = [
      { ...base, status: 'cancelled' },
      { ...base, title: 'Dentista', status: 'cancelled', module: 'personal' },
    ];
    const r = { event: 'action_undone', undone_event_type: 'created', task: tasks[0], tasks };
    expect(resultMessage('undone', r as never, 'full', fmt)).toBe(
      'Criação desfeita: os 2 itens criados juntos foram cancelados.\n• "Lavar a louça"\n• "Dentista"',
    );
  });

  it('cartões do bot não usam bordas de desenho e têm no máximo um emoji em todos os níveis', () => {
    const emojiRe = /\p{Extended_Pictographic}/gu;
    const card = { ...fmt, style: 'card' as const };
    const personal = {
      ...base,
      module: 'personal',
      location: 'Clínica',
      preparation: 'RG',
      remind_before_minutes: [60],
    };
    for (const intensity of ['off', 'light', 'full'] as const) {
      for (const task of [base, personal]) {
        const msg = resultMessage('created', { event: 'task_created', task }, intensity, card);
        expect(msg).not.toMatch(/[┌├│└]/);
        expect(msg.match(emojiRe)?.length ?? 0).toBeLessThanOrEqual(1);
      }
    }
  });
});
