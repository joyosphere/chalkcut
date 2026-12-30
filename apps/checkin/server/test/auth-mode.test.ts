import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { Configuration } from 'openid-client';
import type pg from 'pg';
import { buildCheckinApp } from '../src/app.js';
import { readConfig } from '../src/config.js';

const env = { DATABASE_URL: 'postgres://local:secret@localhost/test', STICKER_CODES: '["A1"]' };
const dev = { ...env, AUTH_MODE: 'dev' };
const google = { ...env, AUTH_MODE: 'google', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret' };
const disabled = { ...env, AUTH_MODE: 'disabled' };
const invalidOrigin = { name: 'ConfigError', message: 'Invalid PUBLIC_ORIGIN' };

test('dev auth reads a loopback origin over HTTP or HTTPS', () => {
  for (const origin of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080', 'https://localhost:8443']) {
    const config = readConfig({ ...dev, PUBLIC_ORIGIN: origin });
    assert.deepEqual([config.authMode, config.origin.href], ['dev', origin + '/']);
  }
});

test('dev auth refuses the demo host and every look-alike with a value-free ConfigError', () => {
  for (const origin of ['https://chalkcut.ddev.kim', 'http://chalkcut.ddev.kim', 'https://localhost.example.com',
    'http://localhost.', 'http://127.0.0.2:8080', 'http://10.0.0.5:8080', 'http://localhost@chalkcut.ddev.kim',
    'http://0.0.0.0:8080', 'http://[::ffff:127.0.0.1]', 'http://localhost:8080/path', 'http://localhost:8080/#chalkcut']) {
    assert.throws(() => readConfig({ ...dev, PUBLIC_ORIGIN: origin }), invalidOrigin, origin);
  }
});

test('google and disabled modes still refuse HTTP origins, loopback included', () => {
  for (const mode of [google, disabled]) {
    for (const origin of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
      assert.throws(() => readConfig({ ...mode, PUBLIC_ORIGIN: origin }), invalidOrigin, mode.AUTH_MODE + ' ' + origin);
    }
  }
});

// Google can reserve a slot. The API suite exercises the actual transactions in PostgreSQL.
const db = { connect: async () => ({
  query: async () => ({ rows: [{ available: true }] }), release() {},
}) } as unknown as pg.Pool;
const provider = async () => new Configuration({ issuer: 'https://issuer.invalid',
  authorization_endpoint: 'https://issuer.invalid/authorize' }, 'client', 'secret');
const auth = '/api/gyms/theclimb-seongsu/auth';
async function serve(t: TestContext, mode: Record<string, string>, origin: string, pool = db) {
  const app = await buildCheckinApp(readConfig({ ...mode, PUBLIC_ORIGIN: origin }), pool, provider);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  return `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
}
const get = (url: string) => fetch(url, { redirect: 'manual' });

for (const mode of [dev, google]) {
  test(`L3-3: ${mode.AUTH_MODE} accepts an empty list but still validates the setting`, () => {
    const config = (STICKER_CODES: string) => readConfig({ ...mode, PUBLIC_ORIGIN: 'https://localhost', STICKER_CODES });
    assert.doesNotThrow(() => config('[]'));
    for (const invalid of ['', '{}', '[1]', '[""]', '["A","A"]', '["A B"]']) {
      assert.throws(() => config(invalid), { name: 'ConfigError', message: 'Invalid STICKER_CODES' });
    }
  });

  test(`L3-3: ${mode.AUTH_MODE} checks issued labels in the claim statement, not the configured list`, async t => {
    const statements: { sql: string; skipIssuanceCheck: unknown }[] = [];
    const pool = { async query(sql: string, params: unknown[]) {
      if (sql.includes('FROM sessions')) return { rows: [{ user_id: 'fixture-member' }] };
      statements.push({ sql, skipIssuanceCheck: params[5] });
      return { rows: [{ eligible: true, claimed: true }] };
    } } as unknown as pg.Pool;
    const url = await serve(t, mode, 'https://localhost', pool);
    const scan = async (code: string) => {
      const res = await fetch(url + '/api/check-in', { method: 'POST', body: JSON.stringify({ code }),
        headers: { cookie: '__Host-checkin-session=fixture', 'content-type': 'application/json' } });
      return [res.status, await res.text()];
    };
    assert.deepEqual(await scan('a'.repeat(32)), [201, '']);
    assert.deepEqual(await scan('A1'), [404, '']);
    assert.equal(statements.length, 1);
    assert.match(statements[0].sql, /issued_sticker_labels/);
    assert.match(statements[0].sql, /INSERT INTO sticker_claims/);
    assert.equal(statements[0].skipIssuanceCheck, false);
  });
}

for (const mode of [disabled, dev, google]) {
  test(`B2c: ${mode.AUTH_MODE} session check without an attempt store`, async t => {
    const offline = { connect: async () => { throw Error('fixture outage'); } } as unknown as pg.Pool;
    const url = await serve(t, mode, 'https://localhost', offline);
    const res = await get(url + '/api/session');
    assert.deepEqual([res.status, res.headers.get('x-sign-in'), await res.text()],
      mode === google ? [500, null, ''] : [401, mode === dev ? 'enabled' : 'disabled', '']);
  });

  test(`${mode.AUTH_MODE}: the empty session 401 reports only sign-in availability`, async t => {
    const url = await serve(t, mode, 'https://localhost');
    const res = await get(url + '/api/session');
    assert.deepEqual([res.status, await res.text(), res.headers.get('cache-control'), res.headers.getSetCookie()], [401, '', 'no-store', []]);
    assert.equal(res.headers.get('x-sign-in'), mode === disabled ? 'disabled' : 'enabled');
    assert.equal((await fetch(url + '/api/check-in', { method: 'POST' })).headers.get('x-sign-in'), null);
  });
}

test('dev auth mounts the member picker behind the Google start', async t => {
  const url = await serve(t, dev, 'http://localhost:8080');
  const start = await get(url + auth + '/google');
  assert.equal(start.status, 302);
  assert.equal(start.headers.get('location'), auth + '/dev');
  assert.equal((await get(url + auth + '/dev')).status, 200);
  assert.match(await (await get(url + auth + '/dev')).text(), /href="\?member=a"[\s\S]*href="\?member=b"/);
});

test('disabled auth refuses a session check and cannot start a library login', async t => {
  const url = await serve(t, disabled, 'https://chalkcut.ddev.kim');
  for (const [path, status] of [['/api/session', 401], [`${auth}/google?next=clips`, 503]] as const) {
    const res = await get(url + path);
    assert.deepEqual([res.status, await res.text(), res.headers.get('cache-control'), res.headers.getSetCookie()], [status, '', 'no-store', []]);
  }
});

test('google and disabled modes have no dev sign-in route', async t => {
  const google_ = await serve(t, google, 'https://chalkcut.ddev.kim');
  assert.match((await get(google_ + auth + '/google')).headers.get('location') ?? '', /^https:\/\/issuer\.invalid\/authorize\?/);
  const disabled_ = await serve(t, disabled, 'https://chalkcut.ddev.kim');
  assert.equal((await get(disabled_ + auth + '/google')).status, 503);
  for (const url of [google_, disabled_]) {
    for (const path of ['/dev', '/dev?member=a']) assert.equal((await get(url + auth + path)).status, 404, url + path);
  }
});
