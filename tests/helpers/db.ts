// Test database: PGlite (PostgreSQL compiled to WebAssembly) with a minimal stand-in for the
// parts of Supabase the migrations depend on (auth schema, auth.uid(), API roles).
// Storage migrations are skipped because PGlite has no Supabase Storage schema.
// PostGIS and btree_gist are loaded as PGlite extensions; on Supabase they live in the
// "extensions" schema, so the stub creates that schema too.

import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { postgis } from "@electric-sql/pglite-postgis";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "..", "supabase", "migrations");

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create role supabase_auth_admin nologin;
  create schema auth;
  create schema extensions;
  grant usage on schema extensions to anon, authenticated, service_role;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    phone text,
    raw_user_meta_data jsonb not null default '{}'::jsonb,
    email_confirmed_at timestamptz,
    phone_confirmed_at timestamptz,
    banned_until timestamptz
  );
  create table auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid not null);
  create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;
`;

/**
 * A database with every migration applied. Pilot extras (quick start for drivers on an ID alone, and
 * the welcome bonus) are switched off unless { pilot: true } is passed, so the other tests check the
 * full rules and exact balances.
 */
export async function freshDb(opts: { pilot?: boolean; before?: string } = {}): Promise<PGlite> {
  const db = new PGlite({ extensions: { postgis, btree_gist } });
  await db.exec(SUPABASE_STUB);
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && !f.includes("storage")).sort()
    .filter((f) => !opts.before || f < opts.before);
  for (const f of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
    } catch (e) {
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
    }
  }
  if (!opts.pilot) await db.exec(`update public.launch_settings set pilot_quick_start = false, signup_bonus_minor = 0`);
  return db;
}

/** Applies one migration (by file name prefix) to a database built with { before }, to test upgrades. */
export async function applyMigration(db: PGlite, prefix: string): Promise<void> {
  const f = readdirSync(MIGRATIONS_DIR).find((n) => n.startsWith(prefix) && n.endsWith(".sql"));
  if (!f) throw new Error(`No migration ${prefix}`);
  await db.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
}

/** Creates an auth user (as the Auth service would) and returns its id. */
export async function createAuthUser(
  db: PGlite,
  opts: { name?: string; phone?: string; email?: string; confirmed?: boolean } = {},
): Promise<string> {
  const res = await db.query<{ id: string }>(
    `insert into auth.users (phone, email, raw_user_meta_data, phone_confirmed_at)
     values ($1, $2, $3, $4) returning id`,
    [opts.phone ?? null, opts.email ?? null, { display_name: opts.name ?? "Test User" }, opts.confirmed === false ? null : new Date()],
  );
  return res.rows[0].id;
}

/**
 * Runs fn as a signed-in user, with row-level security applied. Sessions are two-factor (aal2)
 * unless aal1 is passed, which is how administrator powers are tested without the second factor.
 */
export async function asUser<T>(db: PGlite, userId: string, fn: () => Promise<T>, aal: "aal1" | "aal2" = "aal2"): Promise<T> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: userId, aal })]);
  await db.exec(`set role authenticated`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role`);
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}

/** Makes a user the platform owner through a deliberate owner transfer (service-level operation). */
export async function makeOwner(db: PGlite, userId: string): Promise<void> {
  await db.exec(`set transitx.owner_transfer = 'on'`);
  try {
    await db.query(`insert into public.platform_admins (user_id, role) values ($1, 'platform_owner')`, [userId]);
  } finally {
    await db.exec(`reset transitx.owner_transfer`);
  }
}
