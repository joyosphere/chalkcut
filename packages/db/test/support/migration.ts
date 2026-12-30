import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

// The statement apps/api/checkin.ts runs today: a server still on the old code must keep registering.
const DEPLOYED_REGISTRATION = `WITH venue AS (SELECT id FROM gyms WHERE slug = $1),
       claim AS (
         INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner)
         SELECT id, ($2::timestamptz AT TIME ZONE 'Asia/Seoul')::date, $2::timestamptz, $3, $4 FROM venue
         ON CONFLICT (gym_id, registered_on, code) DO NOTHING
         RETURNING 1
       )
       SELECT EXISTS (SELECT FROM venue) AS known_gym, EXISTS (SELECT FROM claim) AS claimed`;

type ApplyPrefix = (database: string, count: number) => Promise<void>;
export function migrationFixture(socket: string, applyPrefix: ApplyPrefix, journalLength: number) {
  const migrationsFolder = fileURLToPath(new URL('../../migrations/', import.meta.url));
  async function freshDatabase(t: TestContext, database: string, prefix = 0, max = 10) {
    execFileSync('createdb', ['-h', socket, '-p', '5432', '-U', 'fixture', database]);
    if (prefix) await applyPrefix(database, prefix);
    const pool = new pg.Pool({ host: socket, port: 5432, user: 'fixture', database, max, statement_timeout: 10000 });
    t.after(() => pool.end());
    const run = (query: string, params?: unknown[]) => pool.query(query, params);
    const apply = () => migrate(drizzle(pool), { migrationsFolder });
    const hasColumn = async (table: string, column: string) => assert.equal((await run(
      'SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
      [table, column])).rows[0].n, 1, `missing ${table}.${column}`);
    // Observe contention in this fixture, not a sleep or a lock in another database.
    async function waiting(mode: string, table?: string) {
      const until = Date.now() + 3000;
      while (!(await run(`SELECT FROM pg_locks WHERE NOT granted AND mode = $1 AND pid IN
        (SELECT pid FROM pg_stat_activity WHERE datname = current_database()) AND ($2::regclass IS NULL OR relation = $2)`,
        [mode, table])).rowCount) {
        assert.ok(Date.now() < until, `no pending ${mode} on ${table ?? "a transaction"}`);
        await sleep(20);
      }
    }
    return { pool, run, apply, hasColumn, waiting };
  }
  return { freshDatabase, journalLength, DEPLOYED_REGISTRATION };
}
export type MigrationFixture = ReturnType<typeof migrationFixture>;
