import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import pg from 'pg';
import { buildCheckinApp } from '../src/app.js';
import { readConfig } from '../src/config.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');

test('E4-1: disabled auth rejects a working dev session on the same database', async t => {
  const db = new pg.Pool({ host, database: 'postgres', port: 5432, user: 'fixture' });
  t.after(() => db.end());
  await db.query('TRUNCATE clips, clip_objects');
  async function serve(mode: string) {
    const config = readConfig({ PUBLIC_ORIGIN: 'https://localhost', AUTH_MODE: mode,
      DATABASE_URL: 'postgres://localhost/test', STICKER_CODES: '[]' });
    const app = await buildCheckinApp(config, db, async () => { throw Error('unexpected discovery'); });
    t.after(() => app.close());
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }
  const dev = await serve('dev'), disabled = await serve('disabled');
  const login = await fetch(dev + '/api/gyms/theclimb-seongsu/auth/dev?member=a', { redirect: 'manual' });
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const replies = [];
  for (const url of [dev, disabled]) {
    const res = await fetch(url + '/api/clips', { headers: { cookie } });
    replies.push([res.status, res.headers.get('cache-control'), res.headers.get('x-sign-in'), await res.text()]);
  }
  assert.deepEqual(replies, [[200, 'no-store', null, '{"clips":[]}'], [401, 'no-store', null, '']]);
  await t.test('E5-2: without storage only an authorized request sees unavailable', async () => {
    await db.query(`INSERT INTO clips (id, user_id, gym_id, sticker_code, captured_at)
      SELECT 'demo', user_id, id, 'private', now() - interval '1 hour' FROM auth_identities CROSS JOIN gyms
      WHERE issuer = 'urn:chalkcut:dev-login' AND subject = 'member-a' AND slug = 'theclimb-seongsu'`);
    await db.query(`INSERT INTO clip_objects (key, clip_id, part, stored_at)
      VALUES ('private/demo', 'demo', 'thumbnail', now() - interval '1 minute')`);
    const read = async (base: string, id: string) => {
      const res = await fetch(`${base}/api/clips/media?use=thumbnail&id=${id}`, { headers: { cookie } });
      return [res.status, res.headers.get('cache-control'), await res.text()];
    };
    assert.deepEqual([await read(disabled, 'demo'), await read(dev, 'missing'), await read(dev, 'demo')],
      [[401, 'no-store', ''], [404, 'no-store', ''], [503, 'no-store', '']]);
  });
});

// Only the private PostgreSQL suite builds the local command, not the production server.
const server = new URL('../../../../', import.meta.url);
execFileSync('tsc', ['-p', 'local'], { cwd: server, stdio: 'inherit' });
await import(new URL('.build/local/checkin/server/local/test/clip-samples.integration.js', server).href);
