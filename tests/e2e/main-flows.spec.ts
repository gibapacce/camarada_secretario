import { expect, test, type Page } from '@playwright/test';
import type { MemberContext, Task } from '@camarada/shared/api';

const HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_ID = '00000000-0000-4000-8000-000000000011';
const MEMBER_ID = '00000000-0000-4000-8000-000000000012';
const NOW = '2026-12-09T12:00:00.000Z';

const MEMBER_CONTEXT: MemberContext = {
  ok: true,
  member: {
    id: OWNER_ID,
    household_id: HOUSEHOLD_ID,
    display_name: 'Ana',
    role: 'owner',
    persona_intensity: 'off',
    guidance_mode: 'normal',
    guidance_since: NOW,
    guided_actions: 10,
    tutorial_step: null,
    tutorial_paused: false,
    tips_seen: [],
    telegram_linked: false,
    reminders: { before_24h: true, due: true, overdue: true },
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
    id: HOUSEHOLD_ID,
    name: 'Coletivo E2E',
    timezone: 'America/Sao_Paulo',
    quiet_start: '22:00',
    quiet_end: '07:00',
    overdue_reminder_time: '09:00',
    overdue_reminder_days: 7,
  },
  members: [
    { id: OWNER_ID, display_name: 'Ana', role: 'owner' },
    { id: MEMBER_ID, display_name: 'Pedro', role: 'member' },
  ],
};

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    household_id: HOUSEHOLD_ID,
    title,
    description: null,
    status: 'pending',
    priority: 'normal',
    effort: null,
    is_tutorial: false,
    module: 'home',
    owner_member_id: null,
    category: null,
    room: null,
    location: null,
    preparation: null,
    assigned_to_member_id: OWNER_ID,
    created_by_member_id: OWNER_ID,
    due_at: null,
    remind_before_minutes: [],
    reminder_mode: 'default',
    remind_at_due: true,
    recurrence_rule_id: null,
    completed_by_member_id: null,
    completed_at: null,
    created_at: NOW,
    updated_at: NOW,
    is_overdue: false,
    photo_count: 0,
    ...overrides,
  };
}

interface MockBackendOptions {
  initialTasks?: Task[];
  failFirstComplete?: boolean;
  failFirstAssistant?: boolean;
}

async function setupMockBackend(page: Page, options: MockBackendOptions = {}) {
  const tasks = new Map<string, Task>((options.initialTasks ?? []).map((t) => [t.id, { ...t }]));
  let seq = 1;
  let lastCompletedId: string | null = null;
  let completeAttempts = 0;
  let assistantAttempts = 0;
  const completeKeys: string[] = [];
  const assistantKeys: string[] = [];

  await page.route('**/mock-supabase/auth/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/token')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'e2e-jwt-token',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: 'e2e-refresh-token',
          user: { id: OWNER_ID, email: 'ana@casa.test', aud: 'authenticated' },
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const path = url.pathname;
    const key = req.headers()['idempotency-key'] ?? '';

    if (method === 'GET' && path === '/api/me') {
      await route.fulfill({ json: MEMBER_CONTEXT });
      return;
    }

    if (method === 'GET' && path === '/api/summary') {
      const all = [...tasks.values()];
      await route.fulfill({
        json: {
          ok: true,
          open: all.filter((t) => t.status === 'pending' || t.status === 'in_progress').length,
          overdue: 0,
          due_week: 0,
          completed_week: all.filter((t) => t.status === 'completed').length,
          completed_by: {},
        },
      });
      return;
    }

    if (method === 'GET' && path === '/api/tasks') {
      const view = url.searchParams.get('view') ?? 'open';
      const all = [...tasks.values()];
      const filtered =
        view === 'completed'
          ? all.filter((t) => t.status === 'completed')
          : view === 'all'
            ? all
            : all.filter((t) => t.status === 'pending' || t.status === 'in_progress');
      await route.fulfill({ json: { ok: true, view, tasks: filtered, has_more: false } });
      return;
    }

    if (method === 'POST' && path === '/api/tasks') {
      const body = req.postDataJSON() as { title: string; assignedToMemberId?: string | null };
      const id = `00000000-0000-4000-8000-00000000010${seq++}`;
      const created = makeTask(id, body.title, {
        assigned_to_member_id: body.assignedToMemberId ?? null,
      });
      tasks.set(id, created);
      await route.fulfill({ json: { ok: true, event: 'created', task: created } });
      return;
    }

    const detailMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (method === 'GET' && detailMatch) {
      const task = tasks.get(detailMatch[1] ?? '');
      if (!task) {
        await route.fulfill({ status: 404, json: { ok: false, error: 'task_not_found' } });
        return;
      }
      await route.fulfill({
        json: { ok: true, task, recurrence: null, events: [], photos: [] },
      });
      return;
    }

    const completeMatch = /^\/api\/tasks\/([^/]+)\/complete$/.exec(path);
    if (method === 'POST' && completeMatch) {
      completeAttempts += 1;
      completeKeys.push(key);
      if (options.failFirstComplete && completeAttempts === 1) {
        await route.abort('failed');
        return;
      }
      const id = completeMatch[1] ?? '';
      const task = tasks.get(id);
      if (!task) {
        await route.fulfill({ status: 404, json: { ok: false, error: 'task_not_found' } });
        return;
      }
      const completed: Task = {
        ...task,
        status: 'completed',
        completed_at: NOW,
        completed_by_member_id: OWNER_ID,
      };
      tasks.set(id, completed);
      lastCompletedId = id;
      await route.fulfill({ json: { ok: true, event: 'completed', task: completed } });
      return;
    }

    if (method === 'POST' && path === '/api/undo') {
      const id = lastCompletedId;
      const task = id ? tasks.get(id) : undefined;
      if (!task) {
        await route.fulfill({ status: 409, json: { ok: false, error: 'nothing_to_undo' } });
        return;
      }
      const reopened: Task = {
        ...task,
        status: 'pending',
        completed_at: null,
        completed_by_member_id: null,
      };
      tasks.set(task.id, reopened);
      await route.fulfill({ json: { ok: true, event: 'undone', task: reopened } });
      return;
    }

    if (method === 'POST' && path === '/api/assistant') {
      assistantAttempts += 1;
      assistantKeys.push(key);
      if (options.failFirstAssistant && assistantAttempts === 1) {
        await route.abort('failed');
        return;
      }
      const body = req.postDataJSON() as { text: string };
      if (body.text.toLowerCase() === 'sim') {
        const id = `00000000-0000-4000-8000-00000000020${seq++}`;
        const created = makeTask(id, 'Comprar café');
        tasks.set(id, created);
        await route.fulfill({
          json: { ok: true, reply: 'Tarefa criada: Comprar café.', changed: true },
        });
        return;
      }
      await route.fulfill({
        json: {
          ok: true,
          reply: 'Rascunho · revisar:\nComprar café\nPosso criar assim?',
          changed: false,
          actions: [[{ label: '✅ Criar', text: 'sim' }]],
        },
      });
      return;
    }

    await route.fulfill({ status: 404, json: { ok: false, error: 'not_found' } });
  });

  return { completeKeys, assistantKeys };
}

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('E-mail').fill('ana@casa.test');
  await page.getByLabel('Senha').fill('senha123');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
}

test('fluxo principal: login → criação → conclusão → desfazer', async ({ page }) => {
  await setupMockBackend(page);
  await login(page);

  await page
    .getByRole('link', { name: /Nova tarefa/i })
    .first()
    .click();
  await page.getByLabel(/Título/i).fill('Trocar o filtro da água');
  await page.getByRole('button', { name: 'Criar', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Trocar o filtro da água' })).toBeVisible();

  await page.getByRole('button', { name: /^Concluir$/i }).click();
  await expect(page.getByText('Tarefa concluída: "Trocar o filtro da água".')).toBeVisible();

  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByRole('button', { name: /^Concluir$/i })).toBeVisible();
});

test('conversa com rascunho e confirmação por botão', async ({ page }) => {
  await setupMockBackend(page);
  await login(page);

  await page.getByRole('link', { name: 'Conversar' }).click();
  const input = page.getByRole('textbox');
  await input.fill('comprar café amanhã');
  await page.getByRole('button', { name: 'Enviar' }).click();

  await expect(page.getByText(/Rascunho · revisar/i)).toBeVisible();
  await page.getByRole('button', { name: '✅ Criar' }).click();

  await expect(page.getByText('Tarefa criada: Comprar café.')).toBeVisible();
});

test('resposta perdida → reenvio reutiliza a mesma Idempotency-Key', async ({ page }) => {
  const task = makeTask('00000000-0000-4000-8000-000000000099', 'Levar o lixo');
  const spy = await setupMockBackend(page, {
    initialTasks: [task],
    failFirstComplete: true,
    failFirstAssistant: true,
  });
  await login(page);

  await page.getByRole('link', { name: 'Tarefas', exact: true }).click();
  await page.getByRole('button', { name: 'Concluir "Levar o lixo"' }).click();

  const retryBtn = page.getByRole('button', { name: 'Reenviar' });
  await expect(retryBtn).toBeVisible();
  await retryBtn.click();

  await expect(page.getByRole('button', { name: 'Concluir "Levar o lixo"' })).toHaveCount(0);
  expect(spy.completeKeys).toHaveLength(2);
  expect(spy.completeKeys[0]).toBeTruthy();
  expect(spy.completeKeys[1]).toBe(spy.completeKeys[0]);

  await page.getByRole('link', { name: 'Conversar' }).click();
  await page.getByRole('textbox').fill('comprar café');
  await page.getByRole('button', { name: 'Enviar' }).click();

  const chatRetry = page.getByRole('button', { name: 'Reenviar' });
  await expect(chatRetry).toBeVisible();
  await chatRetry.click();

  await expect(page.getByText(/Rascunho · revisar/i)).toBeVisible();
  expect(spy.assistantKeys).toHaveLength(2);
  expect(spy.assistantKeys[0]).toBeTruthy();
  expect(spy.assistantKeys[1]).toBe(spy.assistantKeys[0]);
});
