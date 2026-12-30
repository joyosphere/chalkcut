import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { buildRegistrationApi } from '../checkin.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host?.startsWith('/tmp/chalkcut-pg.')) throw Error('Use npm test for a private PostgreSQL cluster');
const db = new pg.Pool({ host, port: 5432, database: 'postgres', user: 'fixture' });
const tokens = new Map([['Bearer a', 'alice'], ['Bearer b', 'bob']]);
let instant = '2026-11-25T15:00:00Z';
const options = {
  db, gym: 'theclimb-seongsu', codes: new Set(['A1', 'B2']),
  authenticate: async ({ authorization }: { authorization?: string }) => tokens.get(authorization ?? ''),
  now: () => new Date(instant),
};
const api = await buildRegistrationApi(options);
let url: string;
before(async () => {
  await api.listen(0, '127.0.0.1');
  url = await api.getUrl();
});
beforeEach(async () => {
  await db.query('DELETE FROM sticker_claims');
  instant = '2026-11-25T15:00:00Z';
});
after(async () => { await api.close(); await db.end(); });

async function post(token: string, code = 'A1', base = url) {
  const response = await fetch(`${base}/api/check-in`, {
    method: 'POST', headers: { authorization: token, 'content-type': 'application/json' },
    body: JSON.stringify({ code, owner: 'forged', gym: 'forged', day: '1900-01-01' }),
  });
  assert.equal(await response.text(), '');
  return response.status;
}
async function rows() {
  return (await db.query(`SELECT g.slug AS gym, c.registered_on::text AS day, c.code, c.owner
    FROM sticker_claims c JOIN gyms g ON g.id = c.gym_id`)).rows;
}

test('the listening check-in application uses the Nest Fastify adapter', () => {
  assert.ok('getHttpAdapter' in api && typeof api.getHttpAdapter === 'function');
  assert.equal(api.getHttpAdapter().getType(), 'fastify');
});
test('unverified identity cannot register from body', async () => {
  assert.equal(await post('Bearer forged'), 401);
  assert.deepEqual(await rows(), []);
});
test('only a preprinted code can be registered', async () => {
  assert.equal(await post('Bearer a', 'unknown'), 404);
  assert.deepEqual(await rows(), []);
});
test('two independent requests persist only the winning account', async () => {
  const gate = Promise.withResolvers<void>();
  let arrived = 0;
  const timeout = setTimeout(() => gate.reject(Error('second request did not arrive')), 5000);
  timeout.unref();
  gate.promise.catch(() => {}); // No unhandled rejection if neither request reaches authentication.
  const race = await buildRegistrationApi({ ...options, authenticate: async (headers) => {
    if (++arrived === 2) gate.resolve();
    await gate.promise;
    return options.authenticate(headers);
  } });
  await race.listen(0, '127.0.0.1');
  const address = await race.getUrl();
  try {
    const results = await Promise.all([...tokens.keys()].map(t => post(t, 'A1', address)));
    assert.deepEqual([...results].sort(), [201, 409]);
    const owner = [...tokens.values()][results.indexOf(201)];
    assert.deepEqual(await rows(), [{ gym: options.gym, day: '2026-11-26', code: 'A1', owner }]);
  } finally { clearTimeout(timeout); await race.close(); }
});
test('uniqueness is scoped to the venue, Seoul date and sticker', async () => {
  await db.query("INSERT INTO gyms (slug) VALUES ('other')");
  const other = await buildRegistrationApi({ ...options, gym: 'other' });
  await other.listen(0, '127.0.0.1');
  const address = await other.getUrl();
  try {
    assert.equal(await post('Bearer a'), 201);
    assert.equal(await post('Bearer b', 'B2'), 201);
    assert.equal(await post('Bearer b', 'A1', address), 201);
    instant = '2026-11-26T15:00:00Z';
    assert.equal(await post('Bearer b'), 201);
    assert.equal((await rows()).length, 4);
  } finally { await other.close(); }
});
test('claims on either side of Seoul midnight store their exact registration instant', async () => {
  instant = '2026-11-25T14:59:59.999Z';
  assert.equal(await post('Bearer a'), 201);
  instant = '2026-11-25T15:00:00.000Z';
  assert.equal(await post('Bearer b'), 201);
  const stored = await db.query('SELECT * FROM sticker_claims ORDER BY owner');
  assert.deepEqual(stored.rows.map(r => [r.owner, r.registered_at?.toISOString()]), [
    ['alice', '2026-11-25T14:59:59.999Z'], ['bob', '2026-11-25T15:00:00.000Z'],
  ]);
  const days = await db.query('SELECT registered_on::text AS day FROM sticker_claims ORDER BY owner');
  assert.deepEqual(days.rows.map(r => r.day), ['2026-11-25', '2026-11-26']);
});
test('an unregistered gym cannot create a claim or a gym', async () => {
  const unknown = await buildRegistrationApi({ ...options, gym: 'unregistered' });
  await unknown.listen(0, '127.0.0.1');
  try {
    assert.equal(await post('Bearer a', 'A1', await unknown.getUrl()), 404);
    assert.deepEqual(await rows(), []);
    assert.equal((await db.query("SELECT id FROM gyms WHERE slug = 'unregistered'")).rowCount, 0);
  } finally { await unknown.close(); }
});
test('the database rejects an unmapped gym ID and timestamps new claims by default', async () => {
  const insert = `INSERT INTO sticker_claims (gym_id, registered_on, code, owner)
    VALUES ($1, '2026-11-26', 'A1', 'alice') RETURNING registered_at`;
  await assert.rejects(db.query(insert, [-1]), { code: '23503' });
  const gym = await db.query('SELECT id FROM gyms WHERE slug = $1', [options.gym]);
  const claim = await db.query(insert, [gym.rows[0].id]);
  assert.ok(claim.rows[0].registered_at instanceof Date);
});
test('runs against PostgreSQL 18.7', async () => {
  const { rows } = await db.query('SHOW server_version_num');
  assert.equal(rows[0].server_version_num, '180007');
});

test('a form-encoded check-in is rejected without claiming the sticker', async () => {
  const response = await fetch(`${url}/api/check-in`, {
    method: 'POST', headers: { authorization: 'Bearer a' },
    body: new URLSearchParams({ code: 'A1' }),
  });
  await response.text();
  assert.deepEqual({ status: response.status, claims: await rows() }, { status: 415, claims: [] });
});

test('registration without a login provider does not expose Google login routes', async () => {
  for (const suffix of ['', '/callback']) {
    const res = await fetch(url + '/api/gyms/theclimb-seongsu/auth/google' + suffix, { redirect: 'manual' });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('set-cookie'), null);
  }
});
