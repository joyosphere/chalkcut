import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUIDv7 } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposable, readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createServer as vite } from 'vite';
import { buildApi } from '../../checkin.js';
import { checkinSessions } from '../../checkin-session.js';
import { installNfcTrial } from '../../nfc-checkin/issue-request.js';
import type { TrialReporter } from '../../nfc-checkin/types.js';
import { loopback, trialTls } from './station-https.js';

export async function virtualStation(t: TestContext) {
  const host = process.env.CHALKCUT_TEST_SOCKET;
  if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use the private PostgreSQL fixture');
  const db = new pg.Pool({ host, database: 'virtual_station_test', port: 5432, user: 'fixture' });
  t.after(() => db.end());
  assert.equal((await db.query('SHOW server_version_num')).rows[0].server_version_num, '180007');
  const station = randomUUIDv7(), gym = 'theclimb-seongsu';
  let at = Date.parse('2027-01-01T00:00:00Z');
  const now = () => new Date(at);
  const { createBootContact } = await import(pathToFileURL(resolve('../../firmware/esp32-s3/sen21274.mjs')).href);
  const boot = createBootContact({ station, gym, now: () => at });
  const app = await buildApi({ db, gym, now, login: { dev: true, sessionSeconds: 3600 } });
  const api = app.getHttpAdapter().getInstance();
  const cache = await mkdtempDisposable(resolve('../../node_modules/.vite-station-'));
  const web = await vite({ root: resolve('../web'), cacheDir: cache.path, server: { middlewareMode: true, hmr: false } });
  const server = createServer(trialTls, (req, res) => req.url?.startsWith('/api/')
    ? api.routing(req, res) : web.middlewares(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'https://127.0.0.1:' + (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await app.close();
    await web.close();
    await cache.remove();
  });
  const sessions = checkinSessions(db, now, 3600);
  const printer = { gymId: randomUUIDv7(), printerId: randomUUIDv7() };
  await db.query(await readFile('nfc-checkin/station-trial.sql', 'utf8'));
  await db.query('INSERT INTO station_trial.gyms SELECT $1, id FROM gyms WHERE slug = $2', [printer.gymId, gym]);
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [printer.printerId, printer.gymId]);
  const verifiedEmails = new Map<string, string>();
  // Only a successful onsite dev login can receive a synthetic verified email in this fixture.
  api.addHook('onSend', async (req, reply, body) => {
    if (req.url.startsWith('/api/gyms/' + gym + '/auth/dev?') && reply.statusCode === 302 &&
        reply.getHeader('location') === '/?entrance=station') {
      const short = reply.getHeader('set-cookie');
      assert.ok(typeof short === 'string');
      const owner = await sessions.owner(short.split(';')[0]);
      assert.ok(owner);
      const { rows: [identity] } = await db.query(
        "SELECT issuer, subject FROM auth_identities WHERE user_id = $1 AND issuer = 'urn:chalkcut:dev-login'", [owner.userId]);
      assert.ok(['member-a', 'member-b'].includes(identity.subject));
      const email = identity.subject + '@example.invalid';
      const cookies = await sessions.issueLogin(identity, email);
      verifiedEmails.set(owner.userId, email);
      reply.removeHeader('set-cookie').header('set-cookie', cookies);
    }
    return body;
  });
  let report!: TrialReporter;
  installNfcTrial(api, { db, gym, now, origin: new URL(origin), owner: sessions.owner }, {
    station, printer, readContact: boot.readContact, windowMs: 15000, dictionaryVersion: 'v1', markers: ['0001', '1111'],
    simulation: { verifiedEmails, connect(send) { report = send; } },
  });
  await app.init();
  await api.ready();
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const { send } = await loopback(t, db, () => [{ ...printer, stationId: station, tokenHash }], token);
  return { origin, db, send, report, advance: (ms: number) => at += ms, tap(member: string): string {
    at++;
    const { address } = boot.press(member);
    boot.release(member, true);
    return new URL(address).pathname.slice(1);
  } };
}
