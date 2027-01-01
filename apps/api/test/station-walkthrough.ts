import { execFileSync } from 'node:child_process';
import { hash, randomBytes, randomUUIDv7 } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtempDisposable } from 'node:fs/promises';
import { createServer } from 'node:https';
import { isIPv4, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createServer as vite } from 'vite';
import { resolveVerifiedAccount } from '../account-resolution.js';
import { memberClips } from './fixtures/member-clips.js';
import { createAsideBridge } from './support/aside-bridge.js';
import { trialTls } from './support/station-https.js';
import { stationQueue } from './support/station-queue.js';
import { memberTrial } from './support/member-trial.js';
import { installNfcTrial } from '../nfc-checkin/issue-request.js';
import type { TrialReporter } from '../nfc-checkin/types.js';

export async function forward(input: AsyncIterable<string>, bridge: { line(s: string): void },
  queue: { line(s: string): Promise<void>; disconnect(): void }) {
  let partial = '';
  try {
    for await (const chunk of input) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop()!;
      for (const line of lines) {
        bridge.line(line);
        await queue.line(line);
      }
    }
  } finally { await queue.disconnect(); }
}

async function run() {
  const [host, name] = process.argv.slice(2), root = process.env.CHALKCUT_TEST_SOCKET ?? '';
  if (process.argv.length !== 4 || !isIPv4(host) || [host, name].includes('0.0.0.0') || name.length > 253 ||
      !name.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)) ||
      !/^\/tmp\/chalkcut-pg\.[a-z0-9]+$/i.test(root)) throw Error();
  const db = new pg.Pool({ host: root, port: 5432, database: 'postgres', user: 'fixture', ssl: false });
  if ((await db.query('SHOW server_version_num')).rows[0].server_version_num !== '180007') throw Error();
  const station = randomUUIDv7(), gym = 'theclimb-seongsu', now = () => new Date();
  const printer = { gymId: randomUUIDv7(), printerId: randomUUIDv7() };
  await db.query(readFileSync('nfc-checkin/station-trial.sql', 'utf8'));
  await db.query('ALTER TABLE station_trial.queue ADD CHECK (position BETWEEN 1 AND 3)');
  await db.query('INSERT INTO station_trial.gyms SELECT $1, id FROM gyms WHERE slug = $2', [printer.gymId, gym]);
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [printer.printerId, printer.gymId]);
  const { createBootContact } = await import(pathToFileURL(resolve('../../firmware/esp32-s3/sen21274.mjs')).href);
  const boot = createBootContact({ station, gym });
  const bridge = createAsideBridge(() => {
    const { address } = boot.press('A');
    boot.release('A', true);
    return new URL(address).pathname.slice(1);
  });
  const samples = new Map<string, Buffer>();
  const jpeg = new URL('server/local/fixtures/clip-test-pattern.jpg', import.meta.resolve('@chalkcut/checkin/package.json'));
  const mp4 = new URL(import.meta.resolve('@chalkcut/clip-library/local/clip-test-pattern.mp4'));
  for (const subject of ['member-a', 'member-b']) {
    const user = await resolveVerifiedAccount(db, { issuer: 'urn:chalkcut:dev-login', subject });
    const { clip, part } = memberClips(db, user, Date.now());
    await clip(subject);
    for (const [role, file] of [['thumbnail', jpeg], ['original', mp4]] as const) {
      samples.set('private/' + subject + '/' + role, readFileSync(file));
      await part(subject, role);
    }
  }
  const { app, api, owner, verifiedEmails } = await memberTrial({ db, gym, now, samples });
  await using cache = await mkdtempDisposable(resolve('../../node_modules/.vite-walk-'));
  const web = await vite({ root: resolve('../web'), cacheDir: cache.path, plugins: [bridge.plugin],
    logLevel: 'silent', server: { middlewareMode: true, hmr: false } });
  const browser = createServer(trialTls, (req, res) => req.url?.startsWith('/api/')
    ? api.routing(req, res) : web.middlewares(req, res));
  browser.listen(0, '127.0.0.1');
  await once(browser, 'listening');
  const origin = 'https://127.0.0.1:' + (browser.address() as AddressInfo).port;
  const patterns = ['001101100111110100001010011101101000', '100000000010100011011001111000001001'];
  let report!: TrialReporter;
  installNfcTrial(api, { db, gym, now, origin: new URL(origin), owner }, {
    station, printer, windowMs: 15000, dictionaryVersion: 'trial-6x6', markers: patterns,
    readContact: async (id, signal) => (await db.query('SELECT count(*) >= 3 AS full FROM station_trial.claims')).rows[0].full
      ? undefined : boot.readContact(id, signal),
    simulation: { verifiedEmails, connect(send) { report = send; } },
  });
  await app.init();
  await api.ready();
  const certificate = root + '/cert.pem', tokenFile = root + '/token', markers = root + '/markers', pairFile = root + '/pair';
  const key = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=station', '-addext', 'subjectAltName=' + (isIPv4(name) ? 'IP:' : 'DNS:') + name,
    '-addext', 'basicConstraints=critical,CA:TRUE', '-out', certificate,
    '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'], { stdio: 'pipe' });
  const token = randomBytes(32).toString('hex');
  writeFileSync(tokenFile, token, { mode: 0o600, flag: 'wx' });
  writeFileSync(markers, patterns.join('\n') + '\n');
  const queue = stationQueue({ db, station, printer, tokenHash: hash('sha256', token), report,
    tls: { key, cert: readFileSync(certificate, 'utf8') } });
  queue.server.listen(0, host);
  await once(queue.server, 'listening');
  const url = 'https://' + name + ':' + (queue.server.address() as AddressInfo).port;
  function pair() {
    writeFileSync(pairFile + '.new', origin + bridge.pair(), { mode: 0o600, flag: 'wx' });
    renameSync(pairFile + '.new', pairFile);
  }
  pair();
  process.on('SIGUSR2', pair);
  console.log(JSON.stringify({ pid: process.pid, origin, url, certificate, tokenFile, markers, pairFile }));
  try { await forward(process.stdin.setEncoding('utf8'), bridge, queue); }
  finally {
    for (const server of [queue.server, browser]) { server.close(); server.closeAllConnections(); }
    await app.close();
    await web.close();
    await db.end();
  }
}

if (import.meta.main) run().catch(() => { console.error('Station trial failed.'); process.exit(1); });
