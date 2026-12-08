import { parseRules } from '@camarada/assistant';
import {
  createTaskSchema,
  createTasksSchema,
  listTasksSchema,
  updateTaskSchema,
  type DbClient,
  createAssistantStateStore,
  createMemberService,
  createPhotoService,
  createReminderService,
  createTaskService,
} from '@camarada/db';
import { createAssistant } from '@camarada/assistant';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { handleApi, type ApiDeps } from './api.ts';
import { createTokenVerifier } from './auth.ts';
import type { PhotoStorage } from './storage.ts';

const CPU_P95_BUDGET_MS = 7;

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
}

async function measureMs(
  fn: () => void | Promise<void>,
  iterations = 100,
  warmup = 15,
): Promise<{ p50: number; p95: number; max: number }> {
  for (let i = 0; i < warmup; i++) {
    await fn();
  }
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    max: samples[samples.length - 1] ?? 0,
  };
}

describe('orçamento de CPU do Worker (limite Free: 10 ms, meta p95 < 7 ms)', () => {
  it('parser pt-BR (parseRules) fica muito abaixo de 7 ms mesmo em entradas longas', async () => {
    const inputs = [
      'me lembra do dentista amanhã às 15h na clínica sorriso levar carteirinha',
      'tarefa: lavar o banheiro toda sexta às 18h para Ana alta prioridade',
      'o que tem pra fazer essa semana?',
      '/agenda',
      'feito 3',
      // Entrada longa próxima ao limite de 1000 chars para detectar backtracking em regex.
      `lembrar de revisar ${'documentos importantes da casa '.repeat(28)} amanhã às 19h30`,
    ];
    const ctx = {
      today: '2026-12-08',
      members: [
        { id: '00000000-0000-4000-8000-000000000002', display_name: 'Ana' },
        { id: '00000000-0000-4000-8000-000000000003', display_name: 'Pedro' },
      ],
    };
    const stats = await measureMs(() => {
      for (const text of inputs) {
        parseRules(text, ctx);
      }
    }, 100);
    expect(stats.p95).toBeLessThan(CPU_P95_BUDGET_MS);
  });

  it('validação Zod (createTask, createTasks, updateTask, listTasks) fica abaixo de 7 ms', async () => {
    const scope = {
      householdId: '00000000-0000-4000-8000-000000000001',
      actorMemberId: '00000000-0000-4000-8000-000000000002',
    };
    const stats = await measureMs(() => {
      createTaskSchema.parse({
        ...scope,
        title: 'Lavar a louça',
        dueAt: '2026-12-20T18:00:00.000Z',
        priority: 'high',
        effort: 2,
        remindBeforeMinutes: [15, 60],
      });
      createTaskSchema.parse({
        ...scope,
        title: 'Lavar o banheiro',
        recurrence: { frequency: 'weekly', byWeekday: [1, 3, 5], localTime: '09:00' },
      });
      createTasksSchema.parse({
        ...scope,
        items: [
          { title: 'Varrer sala', dueAt: '2026-12-20T18:00:00.000Z' },
          { title: 'Passar pano', module: 'home' },
          { title: 'Dentista', module: 'personal', location: 'Centro' },
        ],
      });
      updateTaskSchema.parse({
        ...scope,
        taskId: '00000000-0000-4000-8000-000000000003',
        changes: { title: 'Lavar toda a louça', priority: 'normal', remindBeforeMinutes: [30] },
      });
      listTasksSchema.parse({
        householdId: scope.householdId,
        view: 'open',
        module: 'home',
        limit: 100,
      });
    }, 100);
    expect(stats.p95).toBeLessThan(CPU_P95_BUDGET_MS);
  });

  it('verificação JWT ES256 (JWKS em cache) e ciclo completo handleApi ficam abaixo de 7 ms', async () => {
    const pair = await generateKeyPair('ES256');
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' };
    const supabaseUrl = 'https://teste.supabase.co';
    const userId = '00000000-0000-4000-8000-000000000099';
    const jwt = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setSubject(userId)
      .setIssuer(`${supabaseUrl}/auth/v1`)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(pair.privateKey);

    const verifyToken = createTokenVerifier({
      supabaseUrl,
      keys: createLocalJWKSet({ keys: [jwk] }),
    });

    // Banco em memória instantâneo: mede apenas o custo de CPU do Worker (JWT + roteamento + Zod + JSON).
    const fakeDb: DbClient = {
      async call(fn) {
        if (fn === 'get_member_context') {
          return {
            ok: true,
            member: {
              id: '00000000-0000-4000-8000-000000000002',
              household_id: '00000000-0000-4000-8000-000000000001',
              display_name: 'Ana',
              role: 'owner',
              persona_intensity: 'full',
              guidance_mode: 'normal',
              guidance_since: '2026-10-01T00:00:00Z',
              guided_actions: 10,
              tutorial_step: null,
              tutorial_paused: false,
              tips_seen: [],
              telegram_linked: true,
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
              id: '00000000-0000-4000-8000-000000000001',
              name: 'Casa',
              timezone: 'America/Sao_Paulo',
              quiet_start: '21:00',
              quiet_end: '09:00',
              overdue_reminder_time: '09:00',
              overdue_reminder_days: 30,
            },
            members: [
              { id: '00000000-0000-4000-8000-000000000002', display_name: 'Ana', role: 'owner' },
            ],
          };
        }
        if (fn === 'create_task') {
          return {
            ok: true,
            event: 'task_created',
            task: {
              id: '00000000-0000-4000-8000-000000000010',
              household_id: '00000000-0000-4000-8000-000000000001',
              title: 'Lavar a louça',
              status: 'pending',
              module: 'home',
              updated_at: '2026-12-08T13:00:00Z',
            },
          };
        }
        return { ok: true, view: 'open', tasks: [] };
      },
    };

    const storage: PhotoStorage = {
      async upload() {},
      async remove() {},
      async sign() {
        return new Map();
      },
    };
    const tasks = createTaskService(fakeDb);
    const members = createMemberService(fakeDb);
    const deps: ApiDeps = {
      tasks,
      members,
      photos: createPhotoService(fakeDb),
      reminders: createReminderService(fakeDb),
      storage,
      assistant: createAssistant({ tasks, members, state: createAssistantStateStore(fakeDb) }),
      verifyToken,
    };

    const stats = await measureMs(async () => {
      const res = await handleApi(
        new Request('http://localhost/api/tasks', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${jwt}`,
            'content-type': 'application/json',
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            title: 'Lavar a louça',
            dueAt: '2026-12-20T18:00:00.000Z',
            priority: 'normal',
            remindBeforeMinutes: [60],
          }),
        }),
        deps,
      );
      expect(res.status).toBe(200);
    }, 100);

    expect(stats.p95).toBeLessThan(CPU_P95_BUDGET_MS);
  });
});
