import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type Services } from './App.tsx';
import {
  ApiError,
  type Api,
  type ListParams,
  type MemberContext,
  type PersonaIntensity,
  type Task,
  type TaskListResult,
} from './lib/api.ts';
import type { AuthPort } from './lib/auth.ts';

const ME = '00000000-0000-4000-8000-000000000011';
const OTHER = '00000000-0000-4000-8000-000000000012';
const HOUSE = '00000000-0000-4000-8000-000000000001';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function task(over: Partial<Task> = {}): Task {
  return {
    id: '00000000-0000-4000-8000-0000000000a1',
    household_id: HOUSE,
    title: 'Lavar a louça',
    description: null,
    status: 'pending',
    priority: 'normal',
    effort: null,
    is_tutorial: false,
    module: 'home',
    owner_member_id: null,
    remind_before_minutes: [],
    reminder_mode: 'default',
    remind_at_due: true,
    category: null,
    room: null,
    location: null,
    preparation: null,
    assigned_to_member_id: ME,
    created_by_member_id: OTHER,
    due_at: '2026-10-27T17:00:00Z',
    recurrence_rule_id: null,
    completed_by_member_id: null,
    completed_at: null,
    created_at: '2026-10-26T12:00:00Z',
    updated_at: '2026-10-26T12:00:00Z',
    is_overdue: false,
    photo_count: 0,
    ...over,
  };
}

function context(intensity: PersonaIntensity): MemberContext {
  return {
    ok: true,
    member: {
      id: ME,
      household_id: HOUSE,
      display_name: 'Giba',
      role: 'owner',
      persona_intensity: intensity,
      guidance_mode: 'guided',
      guidance_since: '2026-10-26T12:00:00Z',
      guided_actions: 0,
      tutorial_step: null,
      tutorial_paused: false,
      tips_seen: [],
      telegram_linked: false,
      reminders: { before_24h: false, due: true, overdue: true },
      summaries: {
        daily_enabled: false,
        daily_time: '08:00',
        weekly_enabled: false,
        weekly_day: 0,
        weekly_time: '19:00',
        agenda_enabled: false,
        agenda_time: '07:00',
      },
    },
    household: {
      id: HOUSE,
      name: 'Casa Teste',
      timezone: 'America/Sao_Paulo',
      quiet_start: '21:00',
      quiet_end: '09:00',
      overdue_reminder_time: '09:00',
      overdue_reminder_days: 30,
    },
    members: [
      { id: OTHER, display_name: 'Deise', role: 'member' },
      { id: ME, display_name: 'Giba', role: 'owner' },
    ],
  };
}

function fakeApi(intensity: PersonaIntensity = 'full') {
  const pending = task();
  const overdue = task({
    id: '00000000-0000-4000-8000-0000000000a2',
    title: 'Levar o lixo',
    is_overdue: true,
  });
  const ok = <T extends object>(body: T) => Promise.resolve({ ok: true as const, ...body });
  const personal = task({
    id: '00000000-0000-4000-8000-0000000000c1',
    title: 'Consulta no dentista',
    module: 'personal',
    owner_member_id: ME,
    assigned_to_member_id: null,
    remind_before_minutes: [60, 1440],
  });
  return {
    me: vi.fn(() => Promise.resolve(context(intensity))),
    updatePreferences: vi.fn((_p: unknown) => Promise.resolve({ ok: true })),
    updateTraining: vi.fn((_t: unknown) => Promise.resolve({ ok: true })),
    updateHouseholdSettings: vi.fn((_s: unknown) => Promise.resolve({ ok: true })),
    listTasks: vi.fn((p: ListParams): Promise<TaskListResult> =>
      ok({
        view: 'open' as const,
        tasks:
          p.module === 'personal'
            ? [personal]
            : p.view === 'overdue'
              ? [overdue]
              : p.view === 'completed'
                ? []
                : [pending, overdue],
      }),
    ),
    taskCounts: vi.fn(() =>
      ok({ open: 312, overdue: 1, due_week: 4, completed_week: 7, completed_by: {} }),
    ),
    getTask: vi.fn((_id: string) =>
      ok({
        task: { ...pending, photo_count: 1 },
        events: [],
        photos: [
          {
            id: '00000000-0000-4000-8000-0000000000f1',
            task_id: pending.id,
            content_type: 'image/jpeg' as const,
            size_bytes: 1000,
            caption: 'Antes da faxina',
            uploaded_by_member_id: OTHER,
            created_at: '2026-10-26T12:00:00Z',
            url: 'https://x.supabase.co/storage/v1/object/sign/task-photos/a.jpg?token=t',
          },
        ],
      }),
    ),
    createTask: vi.fn((input: { title: string }, _key: string) =>
      ok({
        event: 'task_created',
        task: task({ id: '00000000-0000-4000-8000-0000000000b1', title: input.title }),
      }),
    ),
    updateTask: vi.fn((_id: string, _c: unknown, _key: string, _opts?: unknown) =>
      ok({ event: 'task_updated', task: pending }),
    ),
    taskAction: vi.fn((_id: string, _a: string, _key: string, _stop?: boolean) =>
      ok({ event: 'task_completed', task: { ...pending, status: 'completed' as const } }),
    ),
    undo: vi.fn((_key: string, _target?: unknown) => ok({ event: 'action_undone', task: pending })),
    uploadPhoto: vi.fn((_taskId: string, _file: Blob, caption: string, _key: string) =>
      ok({
        event: 'photo_added',
        task: pending,
        photo: {
          id: '00000000-0000-4000-8000-0000000000f2',
          task_id: pending.id,
          content_type: 'image/jpeg' as const,
          size_bytes: 10,
          caption,
          uploaded_by_member_id: ME,
          created_at: '2026-10-26T13:00:00Z',
        },
      }),
    ),
    deletePhoto: vi.fn((_photoId: string, _key: string) =>
      ok({
        event: 'photo_removed',
        task: pending,
        photo: {
          id: '00000000-0000-4000-8000-0000000000f1',
          task_id: pending.id,
          content_type: 'image/jpeg' as const,
          size_bytes: 10,
          caption: null,
          uploaded_by_member_id: ME,
          created_at: '2026-10-26T13:00:00Z',
        },
      }),
    ),
    assistant: vi.fn((text: string, _key: string) =>
      ok({ reply: `Eco: ${text}`, changed: text.startsWith('tarefa') }),
    ),
    createTelegramLink: vi.fn(() =>
      ok({
        code: 'ABC123DEF456',
        expires_in_minutes: 15,
        link: 'https://t.me/camarada_bot?start=ABC123DEF456',
      }),
    ),
    unlinkTelegram: vi.fn(() => Promise.resolve({ ok: true })),
  } satisfies Api;
}

function fakeAuth(signedIn: boolean) {
  return {
    getAccessToken: () => Promise.resolve(signedIn ? 'tok' : null),
    subscribe: (cb: (signedIn: boolean) => void) => {
      queueMicrotask(() => cb(signedIn));
      return () => undefined;
    },
    signIn: vi.fn((_e: string, _p: string) =>
      Promise.resolve({ error: 'E-mail ou senha incorretos.' }),
    ),
    signOut: vi.fn(() => Promise.resolve()),
  } satisfies AuthPort;
}

function renderApp(services: Services, path = '/') {
  window.history.replaceState(null, '', path);
  return render(<App services={services} />);
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
});

describe('App', () => {
  it('avisa quando falta configuração', () => {
    render(<App services={null} />);
    expect(screen.getByRole('alert').textContent).toContain('VITE_SUPABASE_URL');
  });

  it('mostra o login e repassa e-mail e senha', async () => {
    const auth = fakeAuth(false);
    renderApp({ auth, api: fakeApi() });
    fireEvent.change(await screen.findByLabelText('E-mail'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'segredo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('E-mail ou senha incorretos.');
    expect(auth.signIn).toHaveBeenCalledWith('a@b.com', 'segredo');
  });

  it('resumo com a persona completa', async () => {
    renderApp({ auth: fakeAuth(true), api: fakeApi('full') });
    expect(await screen.findByRole('heading', { name: 'Resumo' })).toBeDefined();
    expect(screen.getByText(/Miau, camarada Giba!/)).toBeDefined();
    const counter = await screen.findByText('Pendentes');
    expect(counter.previousElementSibling?.textContent).toBe('312');
    expect(screen.getByRole('link', { name: 'Tarefas' })).toBeDefined();
  });

  it('menu hambúrguer abre, fecha ao navegar e com Esc', async () => {
    renderApp({ auth: fakeAuth(true), api: fakeApi('full') });
    const toggle = await screen.findByRole('button', { name: 'Abrir menu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Fechar menu');
    fireEvent.click(screen.getByRole('link', { name: 'Tarefas' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    fireEvent.keyDown(screen.getByRole('link', { name: 'Agenda' }), { key: 'Escape' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  it('modo sério usa rótulos neutros sem perder funções', async () => {
    renderApp({ auth: fakeAuth(true), api: fakeApi('off') });
    expect(await screen.findByRole('heading', { name: 'Resumo' })).toBeDefined();
    expect(await screen.findByText('Pendentes')).toBeDefined();
    expect(screen.queryByText(/camarada/i)).toBeNull();
    expect(screen.getByRole('link', { name: 'Tarefas' })).toBeDefined();
    expect(screen.getAllByRole('button', { name: /^Concluir/ }).length).toBeGreaterThan(0);
  });

  it('cria tarefa com chave de idempotência e sem inventar prazo', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/nova');
    fireEvent.change(await screen.findByLabelText('Título'), {
      target: { value: 'Varrer a sala' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    const [input, key] = api.createTask.mock.calls[0] ?? [];
    expect(input).toEqual({ title: 'Varrer a sala', priority: 'normal', assignedToMemberId: null });
    expect(key).toMatch(UUID_RE);
    const toast = await screen.findByRole('status');
    await waitFor(() => expect(toast.textContent).toContain('Tarefa criada: "Varrer a sala".'));
    expect(toast.textContent).toContain('Responsável: Giba');
    expect(window.location.pathname).toBe('/tarefas/00000000-0000-4000-8000-0000000000b1');
  });

  it('converte o prazo do fuso da casa para UTC', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/nova');
    fireEvent.change(await screen.findByLabelText('Título'), { target: { value: 'Pagar luz' } });
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: '2026-11-05' } });
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '18:30' } });
    fireEvent.change(screen.getByLabelText('Responsável'), { target: { value: OTHER } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalled());
    expect(api.createTask.mock.calls[0]?.[0]).toMatchObject({
      dueAt: '2026-11-05T21:30:00.000Z',
      assignedToMemberId: OTHER,
    });
  });

  it('Agenda: lista só os itens pessoais agrupados por dia, sem responsável', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/agenda');
    expect(await screen.findByRole('heading', { name: 'Agenda' })).toBeDefined();
    const link = await screen.findByRole('link', { name: 'Consulta no dentista' });
    expect(link.getAttribute('href')).toBe('/agenda/00000000-0000-4000-8000-0000000000c1');
    expect(screen.getByRole('heading', { name: /27 de outubro/ })).toBeDefined();
    expect(screen.queryByText('Giba')).toBeNull();
    expect(api.listTasks).toHaveBeenCalledWith(expect.objectContaining({ module: 'personal' }));
    expect(screen.getByRole('link', { name: 'Agenda' }).getAttribute('aria-current')).toBe('page');
  });

  it('Agenda: o compromisso vem com padrão 1 h antes e na hora, e aceita predefinições', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/agenda/nova');
    expect(await screen.findByRole('heading', { name: 'Novo compromisso' })).toBeDefined();
    for (const label of ['Responsável', 'Esforço', 'Categoria (opcional)', 'Cômodo (opcional)']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    expect((screen.getByLabelText('1 h antes') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Na hora do prazo') as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Dentista' } });
    fireEvent.change(screen.getByLabelText('Observações (opcional)'), {
      target: { value: 'Chegar 10 min antes' },
    });
    fireEvent.change(screen.getByLabelText('Local (opcional)'), {
      target: { value: ' Clínica Sorriso ' },
    });
    fireEvent.change(screen.getByLabelText('Levar / preparar (opcional)'), {
      target: { value: 'Carteirinha do convênio' },
    });
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: '2026-12-02' } });
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '15:00' } });
    fireEvent.click(screen.getByLabelText('15 min antes'));
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    expect(api.createTask.mock.calls[0]?.[0]).toEqual({
      title: 'Dentista',
      priority: 'normal',
      module: 'personal',
      description: 'Chegar 10 min antes',
      location: 'Clínica Sorriso',
      preparation: 'Carteirinha do convênio',
      dueAt: '2026-12-02T18:00:00.000Z',
      remindBeforeMinutes: [15, 60],
      reminderMode: 'custom',
      remindAtDue: true,
    });
    await waitFor(() =>
      expect(window.location.pathname).toBe('/agenda/00000000-0000-4000-8000-0000000000b1'),
    );
  });

  it('Agenda: opção "No dia (dia todo)" esconde hora e agenda avisos à meia-noite e às 8h', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/agenda/nova');
    fireEvent.change(await screen.findByLabelText('Título'), { target: { value: 'Aniversário' } });
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByLabelText('No dia (dia todo)'));
    expect(screen.queryByLabelText('Hora')).toBeNull();
    expect(screen.getByText('Vai avisar: à meia-noite e às 8h.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    expect(api.createTask.mock.calls[0]?.[0]).toMatchObject({
      title: 'Aniversário',
      module: 'personal',
      remindBeforeMinutes: [959, 1439],
      reminderMode: 'custom',
      remindAtDue: false,
    });
  });

  it('avisos antes do prazo exigem prazo, e no máximo 3 antecedências', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/nova');
    fireEvent.change(await screen.findByLabelText('Título'), { target: { value: 'Pagar luz' } });
    expect(screen.queryByLabelText('Local (opcional)')).toBeNull();
    expect(screen.queryByLabelText('Levar / preparar (opcional)')).toBeNull();
    fireEvent.click(screen.getByLabelText('15 min antes'));
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('precisam de um prazo');
    expect(api.createTask).not.toHaveBeenCalled();

    for (const label of ['1 h antes', '3 h antes']) fireEvent.click(screen.getByLabelText(label));
    expect((screen.getByLabelText('1 dia antes') as HTMLInputElement).disabled).toBe(true);
  });

  it('Agenda: escolher os avisos do item, com horário próprio e sem o aviso na hora', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/agenda/nova');
    fireEvent.change(await screen.findByLabelText('Título'), { target: { value: 'Jantar' } });
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '20:00' } });
    fireEvent.click(screen.getByLabelText('1 h antes'));
    fireEvent.click(screen.getByLabelText('Na hora do prazo'));
    fireEvent.change(screen.getByLabelText('Quanto tempo antes'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Unidade'), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar aviso' }));
    expect((screen.getByLabelText('2 h antes') as HTMLInputElement).checked).toBe(true);

    fireEvent.change(screen.getByLabelText('Quanto tempo antes'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Unidade'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar aviso' }));
    fireEvent.change(screen.getByLabelText('Quanto tempo antes'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Unidade'), { target: { value: '1440' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar aviso' }));
    expect((await screen.findByRole('alert')).textContent).toContain('entre 5 minutos e 7 dias');

    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    expect(api.createTask.mock.calls[0]?.[0]).toMatchObject({
      module: 'personal',
      remindBeforeMinutes: [120],
      reminderMode: 'custom',
      remindAtDue: false,
    });
  });

  it('editar envia o modo dos avisos só quando muda', async () => {
    const api = fakeApi('off');
    api.getTask.mockImplementation(() =>
      Promise.resolve({ ok: true as const, task: task(), events: [], photos: [] }),
    );
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/00000000-0000-4000-8000-0000000000a1');
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    fireEvent.click(await screen.findByLabelText('Escolher para este item'));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0]?.[1]).toEqual({ reminderMode: 'custom' });
  });

  it('detalhes do item pessoal: avisos, sem responsável e volta para a Agenda', async () => {
    const api = fakeApi('off');
    api.getTask.mockImplementation(() =>
      Promise.resolve({
        ok: true as const,
        task: task({
          title: 'Consulta no dentista',
          module: 'personal',
          owner_member_id: ME,
          assigned_to_member_id: null,
          remind_before_minutes: [1440, 60],
          location: 'Clínica Sorriso',
          preparation: 'Carteirinha do convênio',
        }),
        events: [],
        photos: [],
      }),
    );
    renderApp({ auth: fakeAuth(true), api }, '/agenda/00000000-0000-4000-8000-0000000000c1');
    expect(await screen.findByRole('heading', { name: 'Consulta no dentista' })).toBeDefined();
    expect(screen.getByText('Clínica Sorriso')).toBeDefined();
    expect(screen.getByText('Carteirinha do convênio')).toBeDefined();
    expect(screen.getByText('1 h antes, 1 dia antes')).toBeDefined();
    expect(screen.queryByText('Responsável')).toBeNull();
    expect(screen.getByRole('link', { name: /← Agenda/ }).getAttribute('href')).toBe('/agenda');
  });

  it('editar só envia as antecedências quando mudam', async () => {
    const api = fakeApi('off');
    api.getTask.mockImplementation(() =>
      Promise.resolve({
        ok: true as const,
        task: task({ remind_before_minutes: [60] }),
        events: [],
        photos: [],
      }),
    );
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/00000000-0000-4000-8000-0000000000a1');
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    fireEvent.click(await screen.findByLabelText('1 dia antes'));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0]?.[1]).toEqual({ remindBeforeMinutes: [60, 1440] });
  });

  it('detalhes exibem a regra de recorrência e edição distingue só esta ocorrência de esta e as próximas', async () => {
    const api = fakeApi('off');
    const rule = {
      id: '00000000-0000-4000-8000-0000000000r1',
      frequency: 'weekly' as const,
      interval_count: 1,
      by_weekday: [1, 3],
      day_of_month: null,
      local_time: '09:00',
      starts_on: '2026-10-26',
      next_occurrence_at: '2026-10-28T12:00:00Z',
      is_active: true,
    };
    api.getTask.mockImplementation(() =>
      Promise.resolve({
        ok: true as const,
        task: task({ recurrence_rule_id: rule.id }),
        recurrence: rule,
        events: [],
        photos: [],
      }),
    );
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/00000000-0000-4000-8000-0000000000a1');
    expect(await screen.findByText('Toda semana (Seg, Qua) às 09:00')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    // Padrão: "Só esta ocorrência" não abre seletor de frequência.
    expect(screen.queryByLabelText('Repetir')).toBeNull();
    fireEvent.click(screen.getByLabelText('Esta e as próximas'));
    expect(screen.getByLabelText('Repetir')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Repetir'), { target: { value: 'daily' } });
    fireEvent.change(screen.getByLabelText('Horário'), { target: { value: '08:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0]?.[3]).toEqual({
      recurrenceScope: 'following',
      recurrence: { frequency: 'daily', localTime: '08:30' },
    });
  });

  it('editar série recorrente com "Não repetir (encerrar série)" envia stopRecurrence', async () => {
    const api = fakeApi('off');
    const rule = {
      id: '00000000-0000-4000-8000-0000000000r1',
      frequency: 'daily' as const,
      interval_count: 1,
      by_weekday: [],
      day_of_month: null,
      local_time: '09:00',
      starts_on: '2026-10-26',
      next_occurrence_at: '2026-10-28T12:00:00Z',
      is_active: true,
    };
    api.getTask.mockImplementation(() =>
      Promise.resolve({
        ok: true as const,
        task: task({ recurrence_rule_id: rule.id }),
        recurrence: rule,
        events: [],
        photos: [],
      }),
    );
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/00000000-0000-4000-8000-0000000000a1');
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByLabelText('Esta e as próximas'));
    fireEvent.change(screen.getByLabelText('Repetir'), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0]?.[3]).toEqual({
      recurrenceScope: 'following',
      stopRecurrence: true,
    });
  });

  it('calendário mistura Casa e Agenda com legenda, marca a Agenda e linka cada item ao seu módulo', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27');
    const home = await screen.findByRole('link', { name: 'Lavar a louça' });
    expect(home.getAttribute('href')).toBe('/tarefas/00000000-0000-4000-8000-0000000000a1');
    const agenda = screen.getByRole('link', { name: /Consulta no dentista/ });
    expect(agenda.getAttribute('href')).toBe('/agenda/00000000-0000-4000-8000-0000000000c1');
    expect(agenda.textContent).toContain('Agenda: ');
    expect(home.textContent).not.toContain('Agenda');
    expect(agenda.closest('li')?.className).toContain('is-agenda');
    expect(home.closest('li')?.className).toContain('is-home');

    const legend = screen.getByRole('list', { name: 'Legenda e filtro' });
    expect(within(legend).getByRole('button', { name: 'Casa' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(
      within(legend)
        .getByRole('button', { name: 'Agenda (só você vê)' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    const modules = api.listTasks.mock.calls.map((c) => (c[0] as { module?: string }).module);
    expect(modules.sort()).toEqual(['home', 'home', 'personal', 'personal']);
  });

  it('o calendário tem atalhos para criar tarefa (casa) e compromisso (Agenda)', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27');
    await screen.findByRole('link', { name: 'Lavar a louça' });
    expect(screen.getByRole('link', { name: 'Nova tarefa' }).getAttribute('href')).toBe(
      '/tarefas/nova',
    );
    expect(screen.getByRole('link', { name: 'Novo compromisso' }).getAttribute('href')).toBe(
      '/agenda/nova',
    );
  });

  it('clicar em um item do calendário abre o modal na mesma página; Esc fecha e devolve o foco', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27&ver=casa');
    const link = await screen.findByRole('link', { name: 'Lavar a louça' });
    link.focus();
    fireEvent.click(link);

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('heading', { name: 'Lavar a louça' })).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Concluir' })).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Editar' })).toBeDefined();
    expect(window.location.pathname).toBe('/calendario');
    expect(window.location.search).toBe(
      '?data=2026-10-27&ver=casa&item=00000000-0000-4000-8000-0000000000a1',
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.search).toBe('?data=2026-10-27&ver=casa');
    expect(document.activeElement).toBe(link);
  });

  it('no modal do calendário dá para editar e cancelar, e a lista recarrega', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27');
    fireEvent.click(await screen.findByRole('link', { name: 'Lavar a louça' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Editar' }));
    fireEvent.change(within(dialog).getByLabelText('Título'), {
      target: { value: 'Lavar a louça toda' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledTimes(1));
    expect(api.updateTask.mock.calls[0]?.[1]).toEqual({ title: 'Lavar a louça toda' });

    const loadsBefore = api.listTasks.mock.calls.length;
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Cancelar tarefa' }));
    await waitFor(() => expect(api.taskAction).toHaveBeenCalled());
    expect(api.taskAction.mock.calls[0]?.slice(0, 2)).toEqual([
      '00000000-0000-4000-8000-0000000000a1',
      'cancel',
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.search).toBe('?data=2026-10-27');
    await waitFor(() => expect(api.listTasks.mock.calls.length).toBeGreaterThan(loadsBefore));
    confirm.mockRestore();
  });

  it('os botões do calendário criam tarefa ou compromisso em modal, sem sair do calendário', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27');
    await screen.findByRole('link', { name: 'Lavar a louça' });

    const button = screen.getByRole('link', { name: 'Nova tarefa' });
    button.focus();
    fireEvent.click(button);
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Nova tarefa' })).toBeDefined();
    expect(window.location.search).toBe('?data=2026-10-27&novo=tarefa');
    fireEvent.change(within(dialog).getByLabelText('Título'), { target: { value: 'Varrer' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(1));
    expect(api.createTask.mock.calls[0]?.[0]).toMatchObject({ title: 'Varrer' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.pathname).toBe('/calendario');
    expect(window.location.search).toBe('?data=2026-10-27');
    expect(document.activeElement).toBe(button);

    fireEvent.click(screen.getByRole('link', { name: 'Novo compromisso' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText('Responsável')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Título'), { target: { value: 'Dentista' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(2));
    expect(api.createTask.mock.calls[1]?.[0]).toMatchObject({
      title: 'Dentista',
      module: 'personal',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.pathname).toBe('/calendario');
  });

  it('Voltar na criação em modal só fecha o modal', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27');
    fireEvent.click(await screen.findByRole('link', { name: 'Nova tarefa' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.location.search).toBe('?data=2026-10-27');
    expect(api.createTask).not.toHaveBeenCalled();
  });

  it('a legenda filtra por módulo, guarda na URL e nunca esconde os dois', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27');
    await screen.findByRole('link', { name: 'Lavar a louça' });

    fireEvent.click(screen.getByRole('button', { name: 'Casa' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Lavar a louça' })).toBeNull());
    expect(screen.getByRole('link', { name: /Consulta no dentista/ })).toBeDefined();
    expect(window.location.search).toBe('?data=2026-10-27&ver=agenda');
    expect(screen.getByRole('button', { name: 'Casa' }).getAttribute('aria-pressed')).toBe('false');

    // O último módulo visível não pode ser escondido.
    fireEvent.click(screen.getByRole('button', { name: 'Agenda (só você vê)' }));
    expect(window.location.search).toBe('?data=2026-10-27&ver=agenda');

    api.listTasks.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Casa' }));
    expect(await screen.findByRole('link', { name: 'Lavar a louça' })).toBeDefined();
    expect(window.location.search).toBe('?data=2026-10-27');
  });

  it('com ?ver=casa o calendário nem busca a Agenda', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, '/calendario?data=2026-10-27&ver=casa');
    await screen.findByRole('link', { name: 'Lavar a louça' });
    expect(screen.queryByRole('link', { name: /Consulta no dentista/ })).toBeNull();
    expect(
      api.listTasks.mock.calls.every((c) => (c[0] as { module?: string }).module === 'home'),
    ).toBe(true);
  });

  it('conclui pela lista e permite desfazer', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/tarefas');
    fireEvent.click(await screen.findByRole('button', { name: 'Concluir "Lavar a louça"' }));
    await waitFor(() => expect(api.taskAction).toHaveBeenCalled());
    expect(api.taskAction.mock.calls[0]?.slice(0, 2)).toEqual([
      '00000000-0000-4000-8000-0000000000a1',
      'complete',
    ]);
    const toast = await screen.findByRole('status');
    await waitFor(() =>
      expect(toast.textContent).toContain('Vitória do proletariado: "Lavar a louça" concluída.'),
    );
    fireEvent.click(within(toast).getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(api.undo).toHaveBeenCalledTimes(1));
    expect(api.undo.mock.calls[0]?.[0]).toMatch(UUID_RE);
    expect(api.undo.mock.calls[0]?.[1]).toEqual({
      taskId: '00000000-0000-4000-8000-0000000000a1',
      expectedUpdatedAt: expect.any(String),
    });
  });

  it('sem resposta do servidor não diz que nada foi registrado e pede para conferir', async () => {
    const api = fakeApi('off');
    api.createTask.mockImplementation(() => Promise.reject(new ApiError(503, 'db_unavailable')));
    renderApp({ auth: fakeAuth(true), api }, '/tarefas/nova');
    fireEvent.change(await screen.findByLabelText('Título'), { target: { value: 'Varrer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    const toast = await screen.findByRole('status');
    await waitFor(() =>
      expect(toast.textContent).toContain(
        'Não consegui confirmar se a tarefa "Varrer" foi criada.',
      ),
    );
    expect(toast.textContent).toContain('Confira na tela antes de tentar de novo');
    expect(toast.textContent).not.toContain('Nada foi');
    expect(window.location.pathname).toBe('/tarefas/nova');

    // Reenviar usa exatamente a mesma Idempotency-Key para não duplicar a tarefa
    const firstKey = api.createTask.mock.calls[0]?.[1];
    expect(firstKey).toBeTruthy();
    api.createTask.mockImplementationOnce(() =>
      Promise.resolve({
        ok: true as const,
        event: 'task_created',
        task: task({ title: 'Varrer' }),
      }),
    );
    fireEvent.click(within(toast).getByRole('button', { name: 'Reenviar' }));
    await waitFor(() => expect(api.createTask).toHaveBeenCalledTimes(2));
    expect(api.createTask.mock.calls[1]?.[1]).toBe(firstKey);
  });

  it('recusa do servidor diz qual tarefa, o motivo e que nada foi alterado', async () => {
    const api = fakeApi('off');
    api.taskAction.mockImplementation(() => Promise.reject(new ApiError(409, 'task_cancelled')));
    renderApp({ auth: fakeAuth(true), api }, '/tarefas');
    fireEvent.click(await screen.findByRole('button', { name: 'Concluir "Lavar a louça"' }));
    const toast = await screen.findByRole('status');
    await waitFor(() =>
      expect(toast.textContent).toContain(
        'Não consegui concluir a tarefa "Lavar a louça". A tarefa está cancelada. Nada foi alterado.',
      ),
    );
    expect(within(toast).queryByRole('button', { name: 'Reenviar' })).toBeNull();
  });

  it('ao editar, o aviso mostra o novo prazo; sem mudança não oferece desfazer', async () => {
    const api = fakeApi('off');
    api.updateTask.mockImplementationOnce(() =>
      Promise.resolve({
        ok: true as const,
        event: 'task_updated',
        task: task({ due_at: '2026-10-30T21:00:00Z' }),
        changes: { due_at: '2026-10-30T21:00:00+00:00' },
      }),
    );
    renderApp({ auth: fakeAuth(true), api }, `/tarefas/${task().id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '18:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    const toast = await screen.findByRole('status');
    await waitFor(() =>
      expect(toast.textContent).toContain(
        'Tarefa atualizada: "Lavar a louça".\nNovo prazo: sex., 30/10, 18:00.',
      ),
    );
    expect(within(toast).getByRole('button', { name: 'Desfazer' })).toBeDefined();

    api.taskAction.mockImplementationOnce(() =>
      Promise.resolve({
        ok: true as const,
        event: 'task_already_completed',
        task: { ...task(), status: 'completed' as const },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Concluir' }));
    await waitFor(() =>
      expect(toast.textContent).toContain('"Lavar a louça" já estava concluída. Nada mudou.'),
    );
    expect(within(toast).queryByRole('button', { name: 'Desfazer' })).toBeNull();
  });

  it('login sem casa vinculada mostra aviso', async () => {
    const api = fakeApi();
    api.me.mockImplementation(() => Promise.reject(new ApiError(403, 'not_a_member')));
    renderApp({ auth: fakeAuth(true), api });
    expect(await screen.findByText('Este login não está ligado a nenhuma casa.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull();
  });

  it('troca a intensidade da persona e recarrega o perfil', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/preferencias');
    fireEvent.click(await screen.findByLabelText(/Modo sério/));
    await waitFor(() =>
      expect(api.updatePreferences).toHaveBeenCalledWith({ personaIntensity: 'off' }),
    );
    await act(() => Promise.resolve());
    await waitFor(() => expect(api.me.mock.calls.length).toBeGreaterThan(1));
  });

  it('liga o lembrete de 24 h e mostra o horário de silêncio da casa', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/preferencias');
    expect(await screen.findByText(/Silêncio das 21h às 9h/)).toBeDefined();
    fireEvent.click(screen.getByLabelText(/24 h antes/));
    await waitFor(() =>
      expect(api.updatePreferences).toHaveBeenCalledWith({ reminders: { before24h: true } }),
    );
  });

  it('salva adesão e horário dos resumos automáticos no Telegram', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/preferencias');
    fireEvent.click(await screen.findByLabelText(/Resumo diário/));
    fireEvent.change(screen.getByLabelText('Horário do resumo diário'), {
      target: { value: '07:30' },
    });
    fireEvent.click(screen.getByLabelText(/Resumo semanal/));
    fireEvent.change(screen.getByLabelText('Dia do resumo semanal'), {
      target: { value: '5' },
    });
    fireEvent.change(screen.getByLabelText('Horário do resumo semanal'), {
      target: { value: '18:00' },
    });
    fireEvent.click(screen.getByLabelText(/Agenda pessoal do dia/));
    fireEvent.change(screen.getByLabelText('Horário da agenda do dia'), {
      target: { value: '06:45' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar resumos' }));
    await waitFor(() =>
      expect(api.updatePreferences).toHaveBeenCalledWith({
        summaries: {
          dailyEnabled: true,
          dailyTime: '07:30',
          weeklyEnabled: true,
          weeklyDay: 5,
          weeklyTime: '18:00',
          agendaEnabled: true,
          agendaTime: '06:45',
        },
      }),
    );
  });

  it('sem horário de silêncio (início igual ao fim), diz que os lembretes saem a qualquer hora', async () => {
    const api = fakeApi('full');
    const ctx = context('full');
    api.me.mockImplementation(() =>
      Promise.resolve({
        ...ctx,
        household: { ...ctx.household, quiet_start: '00:00', quiet_end: '00:00' },
      }),
    );
    renderApp({ auth: fakeAuth(true), api }, '/preferencias');
    expect(await screen.findByText(/Sem horário de silêncio/)).toBeDefined();
    expect(screen.getByText(/tarefa só com data avisa às 9h do dia/)).toBeDefined();
  });

  it('salva ajustes da casa (horário de silêncio e lembrete de atrasadas)', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/preferencias');
    const startInput = await screen.findByLabelText('Início do silêncio');
    fireEvent.change(startInput, { target: { value: '22:30' } });
    fireEvent.change(screen.getByLabelText('Fim do silêncio'), { target: { value: '07:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar ajustes da casa' }));
    await waitFor(() =>
      expect(api.updateHouseholdSettings).toHaveBeenCalledWith({
        quietStart: '22:30',
        quietEnd: '07:30',
        overdueReminderTime: '09:00',
        overdueReminderDays: 30,
      }),
    );
    expect(await screen.findByText('Ajustes da casa salvos.')).toBeDefined();
  });

  it('mostra as fotos da tarefa com URL temporária e legenda', async () => {
    renderApp({ auth: fakeAuth(true), api: fakeApi('full') }, `/tarefas/${task().id}`);
    const img = await screen.findByRole('img', { name: 'Antes da faxina' });
    expect(img.getAttribute('src')).toContain('token=t');
    expect(screen.getByRole('heading', { name: 'Fotos' })).toBeDefined();
  });

  it('anexa foto com chave de idempotência e avisa com o título exato', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, `/tarefas/${task().id}`);
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'f.jpg', { type: 'image/jpeg' });
    fireEvent.change(await screen.findByLabelText('Foto'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Legenda (opcional)'), { target: { value: 'Depois' } });
    fireEvent.click(screen.getByRole('button', { name: 'Anexar foto' }));
    await waitFor(() => expect(api.uploadPhoto).toHaveBeenCalledTimes(1));
    const [taskId, blob, caption, key] = api.uploadPhoto.mock.calls[0] ?? [];
    expect([taskId, blob, caption]).toEqual([task().id, file, 'Depois']);
    expect(key).toMatch(UUID_RE);
    const toast = await screen.findByRole('status');
    await waitFor(() =>
      expect(toast.textContent).toContain('📸 Prova documental anexada a "Lavar a louça".'),
    );
  });

  it('recusa arquivo que não é imagem antes de enviar', async () => {
    const api = fakeApi('off');
    renderApp({ auth: fakeAuth(true), api }, `/tarefas/${task().id}`);
    const file = new File(['oi'], 'nota.txt', { type: 'text/plain' });
    fireEvent.change(await screen.findByLabelText('Foto'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Anexar foto' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'O arquivo precisa ser uma imagem.',
    );
    expect(api.uploadPhoto).not.toHaveBeenCalled();
  });

  it('conversa com o assistente e recarrega os dados quando algo muda', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/conversar');
    expect(await screen.findByRole('heading', { name: 'Conversar' })).toBeDefined();
    const meCalls = api.me.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'tarefa: varrer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('Eco: tarefa: varrer')).toBeDefined();
    const [text, key] = api.assistant.mock.calls[0] ?? [];
    expect(text).toBe('tarefa: varrer');
    expect(key).toMatch(UUID_RE);
    await waitFor(() => expect(api.me.mock.calls.length).toBeGreaterThan(meCalls));
  });

  it('conversa mostra botões de ação rápida e remove os anteriores ao responder', async () => {
    const api = fakeApi('full');
    api.assistant
      .mockResolvedValueOnce({
        ok: true,
        reply: 'Confirma?',
        changed: false,
        actions: [
          [
            { label: '✅ Criar', text: 'sim' },
            { label: '❌ Descartar', text: 'não' },
          ],
        ],
      } as Awaited<ReturnType<Api['assistant']>>)
      .mockResolvedValueOnce({
        ok: true,
        reply: 'Criada!',
        changed: true,
        actions: [[{ label: '↩️ Desfazer', text: 'desfazer' }]],
      } as Awaited<ReturnType<Api['assistant']>>);

    renderApp({ auth: fakeAuth(true), api }, '/conversar');
    fireEvent.change(await screen.findByLabelText('Mensagem'), {
      target: { value: 'tarefa: varrer' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    const confirmBtn = await screen.findByRole('button', { name: '✅ Criar' });
    expect(screen.getByRole('button', { name: '❌ Descartar' })).toBeDefined();
    fireEvent.click(confirmBtn);

    expect(await screen.findByText('Criada!')).toBeDefined();
    expect(api.assistant).toHaveBeenLastCalledWith('sim', expect.stringMatching(UUID_RE));
    expect(screen.queryByRole('button', { name: '✅ Criar' })).toBeNull();
    expect(screen.getByRole('button', { name: '↩️ Desfazer' })).toBeDefined();
  });

  it('conversa sem resposta: não afirma que nada foi registrado e permite reenviar com a mesma chave', async () => {
    const api = fakeApi('full');
    api.assistant.mockImplementationOnce(() => Promise.reject(new ApiError(0, 'network_error')));
    renderApp({ auth: fakeAuth(true), api }, '/conversar');
    fireEvent.change(await screen.findByLabelText('Mensagem'), {
      target: { value: 'feito 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(
      await screen.findByText(/Não sei se sua mensagem foi processada: a resposta não chegou\./),
    ).toBeDefined();

    const firstKey = api.assistant.mock.calls[0]?.[1];
    expect(firstKey).toBeTruthy();
    api.assistant.mockImplementationOnce(() =>
      Promise.resolve({ ok: true as const, reply: 'Pronto, concluída!', changed: true }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar' }));
    expect(await screen.findByText('Pronto, concluída!')).toBeDefined();
    expect(api.assistant).toHaveBeenCalledTimes(2);
    expect(api.assistant.mock.calls[1]?.[1]).toBe(firstKey);
  });

  it('Primeiros passos: copia um exemplo e rotula neutro no modo sério', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderApp({ auth: fakeAuth(true), api: fakeApi('off') }, '/primeiros-passos');
    expect(await screen.findByRole('heading', { name: 'Primeiros passos' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar: O que falta fazer?' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('O que falta fazer?'));
    expect(await screen.findByText('Copiado!')).toBeDefined();
  });

  it('Preferências: gera o código do Telegram e mostra o link do bot', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/preferencias');
    fireEvent.click(await screen.findByRole('button', { name: 'Gerar código' }));
    expect(await screen.findByText('/start ABC123DEF456')).toBeDefined();
    const link = screen.getByRole('link', { name: /abra o bot/ });
    expect(link.getAttribute('href')).toBe('https://t.me/camarada_bot?start=ABC123DEF456');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('o atalho do treino abre a conversa e envia "treino" uma única vez', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/primeiros-passos');
    fireEvent.click(await screen.findByRole('link', { name: 'Começar o treino' }));
    expect(await screen.findByText('Eco: treino')).toBeDefined();
    expect(api.assistant).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
  });

  it('lista de tarefas: busca, filtra por cômodo/categoria, ordena e carrega mais páginas', async () => {
    const api = fakeApi('off');
    api.listTasks.mockImplementation((p) => {
      if (p.offset && p.offset > 0) {
        return Promise.resolve({
          ok: true as const,
          view: p.view,
          tasks: [task({ id: '00000000-0000-4000-8000-0000000000a2', title: 'Tarefa página 2' })],
          has_more: false,
        });
      }
      return Promise.resolve({
        ok: true as const,
        view: p.view,
        tasks: [task({ title: 'Tarefa página 1' })],
        has_more: true,
      });
    });

    renderApp({ auth: fakeAuth(true), api }, '/tarefas');
    expect(await screen.findByText('Tarefa página 1')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais' }));
    expect(await screen.findByText('Tarefa página 2')).toBeDefined();
    expect(api.listTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: 'open', limit: 50, offset: 1 }),
    );
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'louça' } });
    fireEvent.change(screen.getByLabelText('Cômodo'), { target: { value: 'Cozinha' } });
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'priority' } });
    await waitFor(() =>
      expect(api.listTasks).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'louça', room: 'Cozinha', sort: 'priority' }),
      ),
    );
  });

  it('modal de tutorial abre automaticamente quando tutorial_step === 0 e permite avançar ou pular', async () => {
    const api = fakeApi('full');
    const ctx0 = context('full');
    ctx0.member.tutorial_step = 0;
    api.me.mockResolvedValue(ctx0);

    renderApp({ auth: fakeAuth(true), api }, '/');
    const dialog = await screen.findByRole('dialog', { name: 'Tutorial de primeiros passos' });
    expect(within(dialog).getByText(/1\. Criar tarefas e compromissos/)).toBeDefined();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Próximo' }));
    expect(within(dialog).getByText(/2\. Consultar o que falta/)).toBeDefined();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Próximo' }));
    expect(within(dialog).getByText(/3\. Concluir e desfazer sem medo/)).toBeDefined();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Concluir tutorial' }));
    await waitFor(() => expect(api.updateTraining).toHaveBeenCalledWith({ action: 'finish' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Tutorial de primeiros passos' })).toBeNull(),
    );
  });

  it('botão "Pular tutorial" no modal encerra tutorial_step === 0 imediatamente', async () => {
    const api = fakeApi('off');
    const ctx0 = context('off');
    ctx0.member.tutorial_step = 0;
    api.me.mockResolvedValue(ctx0);

    renderApp({ auth: fakeAuth(true), api }, '/');
    const dialog = await screen.findByRole('dialog', { name: 'Tutorial de primeiros passos' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pular tutorial' }));

    await waitFor(() => expect(api.updateTraining).toHaveBeenCalledWith({ action: 'finish' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Tutorial de primeiros passos' })).toBeNull(),
    );
  });

  it('na tela de Primeiros passos dá para abrir o tutorial guiado sob demanda', async () => {
    const api = fakeApi('full');
    renderApp({ auth: fakeAuth(true), api }, '/primeiros-passos');
    fireEvent.click(await screen.findByRole('button', { name: 'Ver tutorial guiado' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tutorial de primeiros passos' });
    expect(within(dialog).getByText(/1\. Criar tarefas e compromissos/)).toBeDefined();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pular tutorial' }));
    expect(api.updateTraining).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Tutorial de primeiros passos' })).toBeNull();
  });
});
