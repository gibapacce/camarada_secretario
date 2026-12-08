import type { PGlite } from '@electric-sql/pglite';
import { createAssistant } from '@camarada/assistant';
import {
  createAssistantStateStore,
  createMemberService,
  createPhotoService,
  createReminderService,
  createTaskService,
} from '@camarada/db';
import { PgliteDbClient, createFixture, createTestDb, type Fixture } from '@camarada/db/testing';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleApi, type ApiDeps } from './api.ts';
import { createTokenVerifier } from './auth.ts';
import type { PhotoStorage } from './storage.ts';

const SUPABASE_URL = 'https://teste.supabase.co';
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

class MemoryStorage implements PhotoStorage {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string }>();

  async upload(path: string, bytes: Uint8Array, contentType: string) {
    this.objects.set(path, { bytes, contentType });
  }
  async remove(paths: string[]) {
    for (const p of paths) this.objects.delete(p);
  }
  async sign(paths: string[]) {
    return new Map(paths.map((p) => [p, `https://assinada.test/${p}?token=t`]));
  }
}

let pg: PGlite;
let deps: ApiDeps;
let storage: MemoryStorage;
let signingKey: CryptoKey;
let f: Fixture;
let users: { ana: string; pedro: string; outsider: string };

beforeAll(async () => {
  pg = await createTestDb();
  const db = new PgliteDbClient(pg);
  const pair = await generateKeyPair('ES256');
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' };
  storage = new MemoryStorage();
  const tasks = createTaskService(db);
  const members = createMemberService(db);
  deps = {
    tasks,
    members,
    photos: createPhotoService(db),
    reminders: createReminderService(db),
    storage,
    assistant: createAssistant({ tasks, members, state: createAssistantStateStore(db) }),
    maxPhotoBytes: 4096,
    verifyToken: createTokenVerifier({
      supabaseUrl: SUPABASE_URL,
      keys: createLocalJWKSet({ keys: [jwk] }),
    }),
  };
});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  storage.objects.clear();
  f = await createFixture(pg);
  users = { ana: crypto.randomUUID(), pedro: crypto.randomUUID(), outsider: crypto.randomUUID() };
  await pg.query(
    `update household_members set auth_user_id = case id
       when $1::uuid then $4::uuid when $2::uuid then $5::uuid when $3::uuid then $6::uuid end
     where id in ($1, $2, $3)`,
    [f.ownerId, f.memberId, f.outsiderId, users.ana, users.pedro, users.outsider],
  );
});

function token(sub: string) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(signingKey);
}

interface CallOptions {
  as: string;
  body?: unknown;
  form?: FormData;
}

async function call(method: string, path: string, o: CallOptions) {
  const headers = new Headers({ authorization: `Bearer ${await token(o.as)}` });
  if (method !== 'GET') {
    headers.set('idempotency-key', crypto.randomUUID());
  }
  const body = o.form ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  if (body !== undefined && !o.form) {
    headers.set('content-type', 'application/json');
  }
  const res = await handleApi(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      ...(body !== undefined && { body }),
    }),
    deps,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

function photoForm(caption?: string): FormData {
  const form = new FormData();
  form.set('file', new File([JPEG_BYTES], 'receita.jpg', { type: 'image/jpeg' }));
  if (caption) form.set('caption', caption);
  return form;
}

async function createPersonal(as: string, title: string, extra: Record<string, unknown> = {}) {
  const res = await call('POST', '/api/tasks', {
    as,
    body: {
      title,
      module: 'personal',
      dueAt: '2026-12-20T14:00:00.000Z',
      location: 'Clínica Particular',
      preparation: 'Levar documento',
      ...extra,
    },
  });
  expect(res.status).toBe(200);
  expect(res.body.ok).toBe(true);
  return res.body.task as {
    id: string;
    title: string;
    owner_member_id: string;
    updated_at: string;
  };
}

describe('isolamento end-to-end da Agenda (módulo personal) na API', () => {
  it('Ana não vê itens pessoais de Pedro em nenhuma listagem ou filtro de GET /api/tasks', async () => {
    await createPersonal(users.pedro, 'Terapia do Pedro');
    await createPersonal(users.ana, 'Dentista da Ana');
    await call('POST', '/api/tasks', {
      as: users.pedro,
      body: { title: 'Tarefa da casa', assignedToMemberId: f.memberId },
    });

    for (const query of [
      '?module=personal&view=all',
      '?module=personal&view=open',
      `?module=personal&view=all&assignee=${f.memberId}`,
      '?module=personal&view=all&shared=true',
    ]) {
      const res = await call('GET', `/api/tasks${query}`, { as: users.ana });
      expect(res.status).toBe(200);
      const titles = (res.body.tasks as { title: string }[]).map((t) => t.title);
      expect(titles).not.toContain('Terapia do Pedro');
      expect(titles).not.toContain('Tarefa da casa');
    }

    // Módulo home nunca mistura compromissos pessoais
    const home = await call('GET', '/api/tasks?module=home&view=all', { as: users.ana });
    expect((home.body.tasks as { title: string }[]).map((t) => t.title)).toEqual([
      'Tarefa da casa',
    ]);

    // Módulo desconhecido é recusado com 400
    expect((await call('GET', '/api/tasks?module=all', { as: users.ana })).status).toBe(400);

    // Vizinho de outra casa também não vê nada
    const outsider = await call('GET', '/api/tasks?module=personal&view=all', {
      as: users.outsider,
    });
    expect(outsider.status).toBe(200);
    expect(outsider.body.tasks).toEqual([]);
  });

  it('POST /api/tasks ignora tentativa de forjar dono ou casa no corpo e bloqueia responsável em personal', async () => {
    const forged = await call('POST', '/api/tasks', {
      as: users.ana,
      body: {
        title: 'Exame da Ana',
        module: 'personal',
        ownerMemberId: f.memberId,
        actorMemberId: f.memberId,
        householdId: f.otherHouseholdId,
      },
    });
    expect(forged.status).toBe(200);
    expect(forged.body.task).toMatchObject({
      module: 'personal',
      owner_member_id: f.ownerId,
      household_id: f.householdId,
    });

    const withAssignee = await call('POST', '/api/tasks', {
      as: users.ana,
      body: {
        title: 'Inválido com responsável',
        module: 'personal',
        assignedToMemberId: f.memberId,
      },
    });
    expect(withAssignee.status).toBe(400);
    expect(withAssignee.body).toEqual({ ok: false, error: 'invalid_input' });
  });

  it('Ana e vizinho recebem 404 task_not_found ao ler, editar, concluir, reabrir ou cancelar item pessoal de Pedro', async () => {
    const pedroItem = await createPersonal(users.pedro, 'Consulta sigilosa do Pedro');

    // Pedro vê normalmente seus próprios detalhes
    const own = await call('GET', `/api/tasks/${pedroItem.id}`, { as: users.pedro });
    expect(own.status).toBe(200);
    expect(own.body.task).toMatchObject({
      title: 'Consulta sigilosa do Pedro',
      location: 'Clínica Particular',
      preparation: 'Levar documento',
    });

    for (const actor of [users.ana, users.outsider]) {
      expect(await call('GET', `/api/tasks/${pedroItem.id}`, { as: actor })).toEqual({
        status: 404,
        body: { ok: false, error: 'task_not_found' },
      });
      expect(
        await call('PATCH', `/api/tasks/${pedroItem.id}`, {
          as: actor,
          body: { changes: { title: 'Tentativa de alteração' } },
        }),
      ).toEqual({
        status: 404,
        body: { ok: false, error: 'task_not_found' },
      });
      for (const action of ['complete', 'reopen', 'cancel']) {
        expect(await call('POST', `/api/tasks/${pedroItem.id}/${action}`, { as: actor })).toEqual({
          status: 404,
          body: { ok: false, error: 'task_not_found' },
        });
      }
    }

    // Item de Pedro segue intacto
    const after = await call('GET', `/api/tasks/${pedroItem.id}`, { as: users.pedro });
    expect(after.body.task.title).toBe('Consulta sigilosa do Pedro');
    expect(after.body.task.status).toBe('pending');
  });

  it('fotos de item pessoal de Pedro não podem ser enviadas nem removidas por Ana e não deixam arquivo órfão', async () => {
    const pedroItem = await createPersonal(users.pedro, 'Exame de sangue');

    // Pedro anexa uma foto ao seu compromisso
    const uploaded = await call('POST', `/api/tasks/${pedroItem.id}/photos`, {
      as: users.pedro,
      form: photoForm('Pedido médico'),
    });
    expect(uploaded.status).toBe(200);
    expect(storage.objects.size).toBe(1);
    const photoId = uploaded.body.photo.id as string;

    // Ana tenta enviar foto no item de Pedro -> 404 e arquivo recém-subido é removido do Storage
    const forbiddenUpload = await call('POST', `/api/tasks/${pedroItem.id}/photos`, {
      as: users.ana,
      form: photoForm('Intrusa'),
    });
    expect(forbiddenUpload).toEqual({
      status: 404,
      body: { ok: false, error: 'task_not_found' },
    });
    expect(storage.objects.size).toBe(1);

    // Ana tenta apagar a foto do item de Pedro -> 404 photo_not_found e foto segue no Storage
    const forbiddenDelete = await call('DELETE', `/api/photos/${photoId}`, { as: users.ana });
    expect(forbiddenDelete).toEqual({
      status: 404,
      body: { ok: false, error: 'photo_not_found' },
    });
    expect(storage.objects.size).toBe(1);
  });

  it('resumo da casa (GET /api/summary) não conta compromissos pessoais', async () => {
    await createPersonal(users.pedro, 'Compromisso pessoal 1');
    await createPersonal(users.ana, 'Compromisso pessoal 2');

    const summary = await call('GET', '/api/summary', { as: users.ana });
    expect(summary.status).toBe(200);
    expect(summary.body).toMatchObject({
      ok: true,
      open: 0,
      overdue: 0,
      due_week: 0,
      completed_week: 0,
    });
  });

  it('assistente (POST /api/assistant) e desfazer (POST /api/undo) não vazam nem alteram item pessoal alheio', async () => {
    const pedroItem = await createPersonal(users.pedro, 'Segredo bancário do Pedro');

    // Ana pergunta pela agenda no assistente: não aparece nada do Pedro
    const agendaReply = await call('POST', '/api/assistant', {
      as: users.ana,
      body: { text: '/agenda' },
    });
    expect(agendaReply.status).toBe(200);
    expect(String(agendaReply.body.reply)).not.toContain('Segredo bancário');

    // Ana tenta desfazer apontando diretamente para o taskId pessoal do Pedro
    const targetedUndo = await call('POST', '/api/undo', {
      as: users.ana,
      body: { taskId: pedroItem.id },
    });
    expect(targetedUndo.status).toBe(409);
    expect(targetedUndo.body).toEqual({ ok: false, error: 'nothing_to_undo' });

    // Ana tenta desfazer sem alvo logo após Pedro criar item pessoal
    const plainUndo = await call('POST', '/api/undo', { as: users.ana });
    expect(plainUndo.status).toBe(409);
    expect(plainUndo.body).toEqual({ ok: false, error: 'nothing_to_undo' });

    // Item de Pedro continua existindo e pendente
    const check = await call('GET', `/api/tasks/${pedroItem.id}`, { as: users.pedro });
    expect(check.status).toBe(200);
    expect(check.body.task.status).toBe('pending');
  });
});
