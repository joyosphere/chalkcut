import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { buildApi, issueStickerLabel } from '../../../../api/checkin.js';
import { openDemo } from '../demo.js';

const cli = fileURLToPath(new URL('../add-clips.js', import.meta.url));
const env = { AUTH_MODE: 'dev', PUBLIC_ORIGIN: 'https://localhost:8443', CHALKCUT_DEMO: 'abc123' };

for (const override of [
  { AUTH_MODE: 'google' }, { PUBLIC_ORIGIN: 'https://not-local.invalid' },
  { DATABASE_URL: 'postgres://localhost/other' }, { CHALKCUT_DEMO: '../etc' },
  { NODE_ENV: 'production' }, { PGHOST: '/tmp' }, { PUBLIC_ORIGIN: 'https://localhost:65536' },
]) {
  test(`E7-1: refuse unsafe ${Object.keys(override)[0]} before connecting`, () => {
    const result = spawnSync(process.execPath, [cli], { env: { ...env, ...override }, encoding: 'utf8' });
    assert.deepEqual([result.status, result.stderr.trim()], [1, 'Invalid local demo settings']);
  });
}

for (const args of [['member-a'], ['../video.mp4'], ['A', 'key'], ['SELECT 1']]) {
  test(`E7-1: reject unexpected arguments ${args.join(' ')}`, () => {
    const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
    assert.deepEqual([result.status, result.stderr.trim()], [1, 'Usage: add-clips [A|B]']);
  });
}

test('E7: real registrations in a private database', async t => {
  const host = process.env.CHALKCUT_TEST_SOCKET;
  if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]{6}$/.test(host)) throw Error('Use npm test');
  const settings = { ...env, CHALKCUT_DEMO: host.slice(-6) };
  const config = { host, user: 'fixture', port: 5432 };
  const admin = new pg.Pool({ ...config, database: 'postgres' });
  t.after(() => admin.end());
  await admin.query('CREATE DATABASE chalkcut_demo');
  const db = new pg.Pool({ ...config, database: 'chalkcut_demo' });
  t.after(() => db.end());
  const migrationsFolder = fileURLToPath(new URL('migrations', import.meta.resolve('@chalkcut/db/package.json')));
  await migrate(drizzle(db), { migrationsFolder });

  await t.test('E7-1: refuse a database without the demo marker', () => {
    const result = spawnSync(process.execPath, [cli], { env: settings, encoding: 'utf8' });
    assert.deepEqual([result.status, result.stderr.trim()], [1, 'Invalid local demo settings']);
  });
  await admin.query("ALTER DATABASE chalkcut_demo SET chalkcut.origin = 'https://localhost:8443'");
  const demo = await openDemo(settings);
  assert.ok(demo);
  t.after(() => demo.db.end());
  const venue = { ...demo, gym: 'theclimb-seongsu', now: () => new Date() };
  const app = await buildApi({ ...venue, login: { dev: true, sessionSeconds: 300 } });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  async function login(member: string) {
    const res = await fetch(`${base}/api/gyms/theclimb-seongsu/auth/dev?member=${member}`, { redirect: 'manual' });
    return res.headers.getSetCookie()[0].split(';')[0];
  }
  const a = await login('a'), b = await login('b');
  async function register(cookie: string) {
    const label = await issueStickerLabel(venue, venue.gym, randomUUID());
    assert.equal(label.status, 'issued');
    const res = await fetch(`${base}/api/check-in`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ code: label.qrCode }) });
    assert.equal(res.status, 201);
  }
  const refuse = (reason: string, member = 'A') => t.test(`E7-1: ${reason}`, async () => {
    const result = spawnSync(process.execPath, [cli, member], { env: settings, encoding: 'utf8' });
    assert.deepEqual([result.status, result.stderr.trim()], [1, 'Register a label today first']);
    assert.equal((await db.query('SELECT FROM clips')).rowCount, 0);
  });
  await refuse('no registration');
  await register(a);
  await refuse('B cannot take A’s label', 'B');
  await db.query('UPDATE sticker_claims SET registered_on = registered_on - 1');
  await refuse('wrong Seoul day');
  await db.query("UPDATE issued_sticker_labels SET issued_at = issued_at - interval '1 day'");
  await db.query("UPDATE sticker_claims SET registered_at = registered_at - interval '1 day'");
  await refuse('yesterday’s matching registration');
  await db.query("UPDATE issued_sticker_labels SET issued_at = issued_at + interval '1 day'");
  await db.query("UPDATE sticker_claims SET registered_at = registered_at + interval '1 day'");
  await db.query('UPDATE sticker_claims SET registered_on = registered_on + 1');
  await db.query("UPDATE auth_identities SET issuer = 'urn:other'");
  await refuse('not a dev account');
  await db.query("UPDATE auth_identities SET issuer = 'urn:chalkcut:dev-login'");
  await db.query("UPDATE sticker_claims SET registered_at = now() + interval '1 hour'");
  await refuse('future registration');
  await db.query("UPDATE sticker_claims SET registered_at = now()");
  await db.query("INSERT INTO gyms (slug) VALUES ('other')");
  await db.query("UPDATE issued_sticker_labels SET gym_id = (SELECT id FROM gyms WHERE slug = 'other')");
  await refuse('wrong gym');
  await db.query('DELETE FROM issued_sticker_labels');
  await refuse('no matching issuance');
  await register(a);
  await register(b);

  async function clips(cookie: string) {
    const res = await fetch(`${base}/api/clips`, { headers: { cookie } });
    assert.equal(res.status, 200);
    return (await res.json() as { clips: { id: string; status: string }[] }).clips;
  }
  const jobs = [[], ['A'], ['B']].map(args => promisify(execFile)(process.execPath, [cli, ...args], { env: settings }));
  await Promise.all(jobs.map(job => Promise.race([job.child.stdout && once(job.child.stdout, 'data'), job])));
  const pending = await clips(a);
  await t.test('E7-1: default and repeat show two preparing clips', () => {
    assert.deepEqual(pending.map(c => c.status), ['preparing', 'preparing']);
  });
  await Promise.all(jobs);
  const ready = await clips(a);
  await t.test('E7-1: same clips become ready after a polling interval', () => {
    assert.deepEqual(ready.map(c => c.status), ['ready', 'ready']);
    assert.deepEqual(ready.map(c => c.id), pending.map(c => c.id));
  });
  await t.test('E7-1: each original follows its thumbnail by more than five seconds', async () => {
    assert.equal((await db.query(`SELECT FROM clip_objects t JOIN clip_objects o USING (clip_id)
      WHERE t.part = 'thumbnail' AND o.part = 'original' AND o.stored_at > t.stored_at + interval '5 seconds'`)).rowCount, 3);
  });
  await t.test('E7-1: B gets only the clip from B’s registration', async () => {
    const other = await clips(b);
    assert.deepEqual(other.map(c => c.status), ['ready']);
    assert.ok(!ready.some(c => c.id === other[0].id));
  });

  const media = (use: string, cookie = a) => fetch(`${base}/api/clips/media?use=${use}&id=${ready[0].id}`,
    { headers: { cookie, ...(use === 'playback' && { range: 'bytes=4-11' }) } });
  await t.test('E7-2: only A sees the sample JPEG', async () => {
    const res = await media('thumbnail');
    assert.deepEqual([res.status, (await media('thumbnail', b)).status], [200, 404]);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([bytes.readUInt16BE(), bytes.readUInt16BE(bytes.length - 2)], [0xffd8, 0xffd9]);
  });
  await t.test('E7-2: only A receives the exact MP4 range', async () => {
    const res = await media('playback');
    assert.deepEqual([res.status, (await media('playback', b)).status, await res.text()], [206, 404, 'ftypisom']);
    assert.match(res.headers.get('content-range') ?? '', /^bytes 4-11\/\d+$/);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
  });
  for (const key of ['../clip-test-pattern.mp4', 'unrelated', `demo:${randomUUID()}:original`]) {
    await t.test(`E7-2: deny a path or unconfirmed key ${key}`, async () => {
      await db.query("UPDATE clip_objects SET key = $1 WHERE clip_id = $2 AND part = 'original'", [key, ready[0].id]);
      const res = await media('playback');
      assert.deepEqual([res.status, await res.text()], [500, '']);
    });
  }
  await t.test('E7-2: even A cannot reopen expired samples', async () => {
    await db.query("UPDATE clip_objects SET key = $1 WHERE clip_id = $2 AND part = 'original'",
      [`demo:${ready[0].id}:original`, ready[0].id]);
    await db.query("UPDATE clips SET captured_at = captured_at - interval '8 days'");
    await db.query("UPDATE clip_objects SET stored_at = stored_at - interval '8 days'");
    assert.deepEqual([(await media('thumbnail')).status, (await media('playback')).status], [404, 404]);
  });
});
