import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BACKUP_TABLES,
  EXCLUDED_TABLES,
  buildTableRestoreSql,
  runBackup,
} from '../../../scripts/backup.mjs';
import { createPhotoService } from './photos.ts';
import { createTaskService } from './tasks.ts';
import { PgliteDbClient, createFixture, createTestDb } from './testing.ts';

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'camarada-backup-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Simula os endpoints REST e Storage do Supabase a partir de um PGlite e um mapa de fotos. */
function createFakeSupabaseFetch(
  pg: PGlite,
  photosByPath: Map<string, Uint8Array>,
  failingPaths: Set<string> = new Set(),
): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());

    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.slice('/rest/v1/'.length);
      const orderParam = url.searchParams.get('order') ?? 'created_at.asc,id.asc';
      const orderSql = orderParam
        .split(',')
        .map((part) => {
          const [col, dir] = part.split('.');
          return `${col} ${dir === 'desc' ? 'desc' : 'asc'}`;
        })
        .join(', ');
      const res = await pg.query(`select * from public.${table} order by ${orderSql}`);
      return new Response(JSON.stringify(res.rows), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.pathname.startsWith('/storage/v1/object/task-photos/')) {
      const storagePath = url.pathname.slice('/storage/v1/object/task-photos/'.length);
      if (failingPaths.has(storagePath)) {
        return new Response('erro simulado', { status: 500 });
      }
      const bytes = photosByPath.get(storagePath);
      if (!bytes) {
        return new Response('nao encontrado', { status: 404 });
      }
      return new Response(bytes, { status: 200 });
    }

    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

describe('backup e restauração', () => {
  it('exporta e restaura tarefas recorrentes, histórico ordenado por seq e fotos em banco limpo', async () => {
    const [sourcePg, targetPg] = await Promise.all([createTestDb(), createTestDb()]);
    try {
      const db = new PgliteDbClient(sourcePg);
      const tasks = createTaskService(db);
      const photos = createPhotoService(db);
      const f = await createFixture(sourcePg);

      // 1. Tarefa recorrente + conclusão (gera próxima ocorrência e eventos)
      const recurringRes = await tasks.createTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        title: 'Lavar o banheiro',
        recurrence: {
          frequency: 'weekly',
          byWeekday: [4],
          localTime: '09:00',
          startsOn: '2026-12-10',
        },
        idempotencyKey: 'web:backup-rec-1',
      });
      if (!recurringRes.ok) throw new Error(recurringRes.error);

      const completedRes = await tasks.completeTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        taskId: recurringRes.task.id,
        idempotencyKey: 'web:backup-rec-done',
      });
      if (!completedRes.ok) throw new Error(completedRes.error);

      // 2. Tarefa editada e desfeita (gera undoes_event_id e sequência de eventos)
      const editableRes = await tasks.createTask({
        householdId: f.householdId,
        actorMemberId: f.memberId,
        title: 'Comprar café',
        idempotencyKey: 'web:backup-edit-1',
      });
      if (!editableRes.ok) throw new Error(editableRes.error);

      const updatedRes = await tasks.updateTask({
        householdId: f.householdId,
        actorMemberId: f.memberId,
        taskId: editableRes.task.id,
        changes: { title: 'Comprar café em grãos' },
        idempotencyKey: 'web:backup-edit-2',
      });
      if (!updatedRes.ok) throw new Error(updatedRes.error);

      const undoneRes = await tasks.undoLastAction({
        householdId: f.householdId,
        actorMemberId: f.memberId,
        idempotencyKey: 'web:backup-edit-undo',
      });
      if (!undoneRes.ok) throw new Error(undoneRes.error);

      // 3. Compromisso pessoal + foto na tarefa da casa
      const personalRes = await tasks.createTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        title: 'Dentista',
        module: 'personal',
        dueAt: '2026-12-12T15:00:00.000Z',
        location: 'Clínica Centro',
        idempotencyKey: 'web:backup-personal-1',
      });
      if (!personalRes.ok) throw new Error(personalRes.error);

      const photoId = randomUUID();
      const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
      const photoRes = await photos.addPhoto({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        taskId: editableRes.task.id,
        photoId,
        contentType: 'image/jpeg',
        sizeBytes: photoBytes.length,
        caption: 'Embalagem',
        idempotencyKey: 'web:backup-photo-1',
      });
      if (!photoRes.ok) throw new Error(photoRes.error);

      const photosByPath = new Map([[photoRes.photo.storage_path, photoBytes]]);
      const outDir = makeTempDir();

      const { manifest } = await runBackup({
        baseUrl: 'https://fake.supabase.co',
        secretKey: 'sb_secret_test',
        outDir,
        includePhotos: true,
        fetchImpl: createFakeSupabaseFetch(sourcePg, photosByPath),
      });

      expect(manifest.complete).toBe(true);
      expect(manifest.photos).toEqual({ included: true, expected: 1, saved: 1, failed: [] });
      expect(manifest.excluded_tables).toEqual(EXCLUDED_TABLES);

      // Foto gravada em disco com o mesmo conteúdo
      const savedBytes = readFileSync(join(outDir, 'photos', photoRes.photo.storage_path));
      expect(new Uint8Array(savedBytes)).toEqual(photoBytes);

      // Restaurar todas as tabelas no banco descartável usando o SQL oficial do backup
      for (const { name } of BACKUP_TABLES) {
        const json = readFileSync(join(outDir, `${name}.json`), 'utf8');
        const statements = buildTableRestoreSql(name, '$1').split(';\n');
        for (const stmt of statements) {
          const trimmed = stmt.trim();
          if (!trimmed) continue;
          if (trimmed.includes('$1')) {
            await targetPg.query(trimmed, [json]);
          } else {
            await targetPg.query(trimmed);
          }
        }
      }

      // Confirma contagens idênticas em todas as tabelas
      for (const { name } of BACKUP_TABLES) {
        const srcCount = await sourcePg.query<{ n: number }>(
          `select count(*)::int as n from public.${name}`,
        );
        const dstCount = await targetPg.query<{ n: number }>(
          `select count(*)::int as n from public.${name}`,
        );
        expect(dstCount.rows[0]?.n).toBe(srcCount.rows[0]?.n);
      }

      // Confirma ordem exata e valores de seq em task_events
      const srcEvents = await sourcePg.query<{
        id: string;
        seq: string;
        undoes_event_id: string | null;
      }>('select id, seq::text, undoes_event_id from public.task_events order by seq');
      const dstEvents = await targetPg.query<{
        id: string;
        seq: string;
        undoes_event_id: string | null;
      }>('select id, seq::text, undoes_event_id from public.task_events order by seq');
      expect(dstEvents.rows).toEqual(srcEvents.rows);

      // Confirma que a sequence de seq foi realinhada: nova tarefa recebe seq > max anterior
      const maxSeqBefore = Math.max(...dstEvents.rows.map((e) => Number(e.seq)));
      const targetTasks = createTaskService(new PgliteDbClient(targetPg));
      const postRestoreRes = await targetTasks.createTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        title: 'Tarefa pós-restauração',
        idempotencyKey: 'web:post-restore-1',
      });
      expect(postRestoreRes.ok).toBe(true);

      const newSeqRes = await targetPg.query<{ max_seq: string }>(
        'select max(seq)::text as max_seq from public.task_events',
      );
      expect(Number(newSeqRes.rows[0]?.max_seq)).toBe(maxSeqBefore + 1);
    } finally {
      await sourcePg.close();
      await targetPg.close();
    }
  }, 20_000);

  it('sinaliza cópia parcial no manifest quando alguma foto falha', async () => {
    const sourcePg = await createTestDb();
    try {
      const db = new PgliteDbClient(sourcePg);
      const tasks = createTaskService(db);
      const photos = createPhotoService(db);
      const f = await createFixture(sourcePg);

      const created = await tasks.createTask({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        title: 'Consertar torneira',
        idempotencyKey: 'web:backup-fail-1',
      });
      if (!created.ok) throw new Error(created.error);

      const photoRes = await photos.addPhoto({
        householdId: f.householdId,
        actorMemberId: f.ownerId,
        taskId: created.task.id,
        photoId: randomUUID(),
        contentType: 'image/jpeg',
        sizeBytes: 100,
        idempotencyKey: 'web:backup-fail-photo',
      });
      if (!photoRes.ok) throw new Error(photoRes.error);

      const outDir = makeTempDir();
      const errors: string[] = [];

      const { manifest } = await runBackup({
        baseUrl: 'https://fake.supabase.co',
        secretKey: 'sb_secret_test',
        outDir,
        includePhotos: true,
        fetchImpl: createFakeSupabaseFetch(
          sourcePg,
          new Map(),
          new Set([photoRes.photo.storage_path]),
        ),
        logError: (msg) => errors.push(msg),
      });

      expect(manifest.complete).toBe(false);
      expect(manifest.photos.expected).toBe(1);
      expect(manifest.photos.saved).toBe(0);
      expect(manifest.photos.failed).toEqual([
        { id: photoRes.photo.id, storage_path: photoRes.photo.storage_path, status: 500 },
      ]);
      expect(errors).toHaveLength(1);

      const savedManifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'));
      expect(savedManifest.complete).toBe(false);
    } finally {
      await sourcePg.close();
    }
  }, 20_000);
});
