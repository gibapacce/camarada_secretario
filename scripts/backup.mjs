// Exporta os dados do Supabase para a pasta local backups/<data>/ (ignorada pelo Git).
// Uso: node scripts/backup.mjs [--photos]
// Lê SUPABASE_URL e SUPABASE_SECRET_KEY do ambiente ou de apps/worker/.dev.vars; nunca os imprime.
/* eslint-disable no-console */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Ordem de exportação = ordem de restauração (respeita as chaves estrangeiras).
// task_events usa seq.asc para preservar a ordem exata dos eventos e a FK undoes_event_id.
export const BACKUP_TABLES = [
  { name: 'households', order: 'created_at.asc,id.asc' },
  { name: 'household_members', order: 'created_at.asc,id.asc' },
  { name: 'task_recurrence_rules', order: 'created_at.asc,id.asc' },
  { name: 'tasks', order: 'created_at.asc,id.asc' },
  { name: 'task_events', order: 'seq.asc' },
  { name: 'task_photos', order: 'created_at.asc,id.asc' },
];

// Tabelas excluídas intencionalmente: dados transitórios ou de curta duração que se reconstroem.
export const EXCLUDED_TABLES = [
  {
    name: 'processed_messages',
    reason: 'Chaves temporárias de idempotência de mensagens/requisições.',
  },
  {
    name: 'assistant_state',
    reason: 'Estado efêmero da conversa (rascunhos e última lista expiram sozinhos).',
  },
  {
    name: 'telegram_link_codes',
    reason: 'Códigos de vínculo de uso único (15 min, só hash).',
  },
  {
    name: 'reminder_deliveries',
    reason: 'Fila e histórico transitório de entregas; lembretes futuros são recalculados.',
  },
];

const PAGE = 1000;
const HEADERS_UA = { 'user-agent': 'camarada-backup/1.0' };

export function loadVars(envFile = new URL('../apps/worker/.dev.vars', import.meta.url)) {
  const vars = {};
  try {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    // Sem .dev.vars: usa só o ambiente.
  }
  return { ...vars, ...process.env };
}

/**
 * Monta o SQL de restauração de uma tabela a partir de um JSON de linhas.
 * Em task_events usa OVERRIDING SYSTEM VALUE e realinha a sequence de seq.
 */
export function buildTableRestoreSql(table, paramPlaceholder = '$1') {
  if (table === 'task_events') {
    return [
      `insert into public.task_events overriding system value`,
      `select * from jsonb_populate_recordset(null::public.task_events, ${paramPlaceholder}::jsonb);`,
      `select setval(`,
      `  pg_get_serial_sequence('public.task_events', 'seq'),`,
      `  coalesce((select max(seq) from public.task_events), 1),`,
      `  exists (select 1 from public.task_events)`,
      `);`,
    ].join('\n');
  }
  return [
    `insert into public.${table}`,
    `select * from jsonb_populate_recordset(null::public.${table}, ${paramPlaceholder}::jsonb);`,
  ].join('\n');
}

export async function runBackup({
  baseUrl,
  secretKey,
  outDir,
  includePhotos = false,
  fetchImpl = fetch,
  now = new Date(),
  logError = console.error,
}) {
  if (!baseUrl || !secretKey) {
    throw new Error(
      'Defina SUPABASE_URL e SUPABASE_SECRET_KEY (ambiente ou apps/worker/.dev.vars).',
    );
  }

  const dirUrl = outDir instanceof URL ? outDir : pathToFileURL(resolve(outDir) + '/');
  mkdirSync(dirUrl, { recursive: true });

  const auth = { ...HEADERS_UA, apikey: secretKey, authorization: `Bearer ${secretKey}` };

  async function fetchTable({ name, order }) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      const res = await fetchImpl(`${baseUrl}/rest/v1/${name}?select=*&order=${order}`, {
        headers: { ...auth, range: `${from}-${from + PAGE - 1}`, 'range-unit': 'items' },
      });
      if (!res.ok) {
        throw new Error(`Falha ao ler ${name}: HTTP ${res.status}`);
      }
      const page = await res.json();
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }

  const counts = {};
  let photos = [];
  for (const table of BACKUP_TABLES) {
    const rows = await fetchTable(table);
    counts[table.name] = rows.length;
    if (table.name === 'task_photos') photos = rows;
    writeFileSync(new URL(`${table.name}.json`, dirUrl), JSON.stringify(rows, null, 2));
  }

  const activePhotos = photos.filter((p) => !p.deleted_at);
  const failedPhotos = [];
  let savedPhotos = 0;

  if (includePhotos) {
    const photoDir = new URL('photos/', dirUrl);
    for (const photo of activePhotos) {
      try {
        const res = await fetchImpl(
          `${baseUrl}/storage/v1/object/task-photos/${photo.storage_path}`,
          { headers: auth },
        );
        if (!res.ok) {
          logError(`Foto ${photo.id}: HTTP ${res.status}`);
          failedPhotos.push({
            id: photo.id,
            storage_path: photo.storage_path,
            status: res.status,
          });
          continue;
        }
        const file = new URL(photo.storage_path, photoDir);
        mkdirSync(new URL('./', file), { recursive: true });
        writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        savedPhotos += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logError(`Foto ${photo.id}: ${message}`);
        failedPhotos.push({
          id: photo.id,
          storage_path: photo.storage_path,
          error: message,
        });
      }
    }
  }

  const complete = failedPhotos.length === 0;
  const manifest = {
    version: 1,
    created_at: now.toISOString(),
    complete,
    tables: counts,
    excluded_tables: EXCLUDED_TABLES,
    photos: {
      included: includePhotos,
      expected: includePhotos ? activePhotos.length : 0,
      saved: savedPhotos,
      failed: failedPhotos,
    },
  };
  writeFileSync(new URL('manifest.json', dirUrl), JSON.stringify(manifest, null, 2));

  return { dirUrl, counts, manifest };
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const vars = loadVars();
  const baseUrl = vars.SUPABASE_URL;
  const secretKey = vars.SUPABASE_SECRET_KEY;
  if (!baseUrl || !secretKey) {
    console.error('Defina SUPABASE_URL e SUPABASE_SECRET_KEY (ambiente ou apps/worker/.dev.vars).');
    process.exit(1);
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const outDir = new URL(`../backups/${stamp}/`, import.meta.url);
  const includePhotos = process.argv.includes('--photos');

  const { counts, manifest } = await runBackup({
    baseUrl,
    secretKey,
    outDir,
    includePhotos,
    now,
  });

  const summary = includePhotos
    ? {
        ...counts,
        photos_files: manifest.photos.saved,
        photos_failed: manifest.photos.failed.length,
      }
    : counts;
  console.log(`Backup em backups/${stamp}/`);
  console.table(summary);

  if (!manifest.complete) {
    console.error(
      `AVISO: cópia parcial — ${manifest.photos.failed.length} de ${manifest.photos.expected} foto(s) falharam. Veja manifest.json.`,
    );
    process.exitCode = 1;
  }
}
