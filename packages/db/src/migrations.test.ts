import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DB_FUNCTIONS } from './client.ts';
import { MIGRATIONS_DIR, SEED_FILE } from './testing.ts';

const MIGRATION_NAME_RE = /^\d{14}_[a-z0-9_]+\.sql$/;

let pg: PGlite;
let files: string[];

beforeAll(async () => {
  files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  pg = new PGlite();
  for (const file of files) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    try {
      await pg.exec(sql);
    } catch (error) {
      throw new Error(
        `Falha ao aplicar migration ${file}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
});

afterAll(async () => {
  await pg.close();
});

describe('migrations (PGlite)', () => {
  it('seguem o padrão YYYYMMDDHHMMSS_nome.sql com timestamps únicos e ordenados', () => {
    expect(files.length).toBeGreaterThan(0);
    const prefixes = new Set<string>();
    for (const file of files) {
      expect(file).toMatch(MIGRATION_NAME_RE);
      const prefix = file.slice(0, 14);
      expect(prefixes.has(prefix)).toBe(false);
      prefixes.add(prefix);
    }
  });

  it('expõem no esquema public todas as funções declaradas em DB_FUNCTIONS', async () => {
    const res = await pg.query<{ proname: string }>(
      `select distinct p.proname
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'`,
    );
    const existing = new Set(res.rows.map((r) => r.proname));
    const missing = DB_FUNCTIONS.filter((fn) => !existing.has(fn));
    expect(missing).toEqual([]);
  });

  it('mantêm RLS ligado em todas as tabelas do esquema public', async () => {
    const res = await pg.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'`,
    );
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  it('revogam EXECUTE de PUBLIC em todas as funções de DB_FUNCTIONS', async () => {
    const res = await pg.query<{ proname: string; public_exec: boolean }>(
      `select p.proname, has_function_privilege('public', p.oid, 'EXECUTE') as public_exec
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = any($1::text[])`,
      [Array.from(DB_FUNCTIONS)],
    );
    expect(res.rows.filter((r) => r.public_exec).map((r) => r.proname)).toEqual([]);
  });

  it('aplicam seed.sql sobre o esquema migrado de forma idempotente', async () => {
    const seed = await readFile(SEED_FILE, 'utf8');
    await pg.exec(seed);
    await pg.exec(seed);
    const res = await pg.query<{ n: number }>('select count(*)::int as n from households');
    expect(res.rows[0]?.n).toBeGreaterThanOrEqual(1);
  });
});
