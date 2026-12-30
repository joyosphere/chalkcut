import assert from 'node:assert/strict';
import { after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Run npm test with a private cluster');
const config = { host, port: 5432, user: 'fixture', database: 'postgres', max: 1, connectionTimeoutMillis: 5000 };
export const db = new pg.Pool(config), peer = new pg.Pool(config);
export const read = new pg.Pool({ ...config, maxUses: 1 });
after(async () => { await Promise.all([db.end(), peer.end(), read.end()]); });

// Pause the first object write, then prove the second writer overlaps it inside PostgreSQL.
export async function race(first: () => Promise<void>, second: () => Promise<void>) {
  const gate = new pg.Client(config);
  await gate.connect();
  const writes: Promise<PromiseSettledResult<void>[]>[] = [];
  try {
    await gate.query('BEGIN; LOCK clip_objects IN SHARE MODE');
    for (const start of [first, second]) {
      const pending = Promise.allSettled([start()]);
      writes.push(pending);
      const end = Date.now() + 5000;
      while ((await gate.query('SELECT DISTINCT pid FROM pg_locks WHERE NOT granted')).rowCount !== writes.length) {
        assert.ok(Date.now() < end && !await Promise.race([pending, delay(10)]), 'expected overlapping database writes');
      }
    }
  } finally {
    await gate.end();
    await Promise.all(writes);
  }
  for (const [result] of await Promise.all(writes)) assert.equal(result.status, 'fulfilled');
}
