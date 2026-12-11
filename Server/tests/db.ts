// Test harness: an in-process Postgres (PGlite) with the bits of Supabase the migrations use
// (auth.users, auth.uid(), the anon/authenticated roles), then every migration applied in order.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const MIGRATIONS = join(import.meta.dirname, '..', 'supabase', 'migrations');

const SUPABASE_STUBS = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  grant usage on schema auth, public to anon, authenticated;
  -- like Supabase: clients get every privilege by default, RLS and revokes do the restricting
  alter default privileges in schema public grant all on tables    to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  create table auth.users (id uuid primary key, is_anonymous boolean not null default true);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated;
`;

export type Db = PGlite;

export const migrationFiles = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();

/** Apply migrations in order; with `until`, only the files whose name sorts before it. */
export async function applyMigrations(db: Db, opts: { from?: string; until?: string } = {}) {
  for (const file of migrationFiles()) {
    if (opts.from && file < opts.from) continue;
    if (opts.until && file >= opts.until) continue;
    try {
      await db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
    } catch (e) {
      throw new Error(`${file}: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** A fresh database with the Supabase stubs and (by default) every migration applied. */
export async function createDb(opts: { until?: string } = {}): Promise<Db> {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(SUPABASE_STUBS);
  await applyMigrations(db, opts);
  // most tests vote with fresh users who never filled the "which have you seen?" grid: let them vote on everything
  // (setup.test.ts turns the real rule back on)
  if (!opts.until) await db.exec(`update settings set value = 0 where key = 'vote_seen_only'`);
  return db;
}

/** Run `fn` as a signed-in Supabase user (role authenticated, auth.uid() = userId). */
export async function asUser<T>(db: Db, userId: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  await db.exec(`select set_config('request.jwt.claim.sub', '${userId}', false); set role authenticated;`);
  try {
    return await fn(db);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

export async function asAnon<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  await db.exec('set role anon;');
  try {
    return await fn(db);
  } finally {
    await db.exec('reset role;');
  }
}
