import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUIDv7 } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { isIPv4, type AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import pg from 'pg';
import { issueNfc } from '../nfc-checkin/issuance.js';
import { trialStationHttps } from '../nfc-checkin/station-https.js';

function settings() {
  const { values } = parseArgs({ args: process.argv.slice(2), options: {
    host: { type: 'string', default: '127.0.0.1' }, 'cert-host': { type: 'string' },
    marker: { type: 'string', multiple: true },
  } });
  const { host, marker: markers } = values;
  const name = values['cert-host'] ?? host;
  const dns = (s: string) => s.length <= 253 && /[a-z]/i.test(s) &&
    s.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  if ([host, name].some(s => s === '0.0.0.0' || !(isIPv4(s) || dns(s))) ||
      !markers?.length || markers.some(bits => !/^[01]{36}$/.test(bits)) ||
      Object.entries(process.env).some(([k, v]) => /station.*token/i.test(k) || /^[a-f0-9]{64}$/.test(v ?? ''))) throw Error();
  const tokenHash = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw Error();
  return { host, name, markers, tokenHash };
}

const api = new URL('../../', import.meta.url);
const env = { PATH: process.env.PATH, LC_ALL: 'C' };

export async function seed(db: pg.Pool, { tokenHash, markers }: ReturnType<typeof settings>) {
  await db.query(readFileSync(new URL('nfc-checkin/station-trial.sql', api), 'utf8'));
  const entry = { stationId: randomUUIDv7(), gymId: randomUUIDv7(), printerId: randomUUIDv7(), tokenHash };
  const gymId = (await db.query("INSERT INTO gyms (slug) VALUES ('trial') RETURNING id")).rows[0].id;
  await db.query('INSERT INTO station_trial.gyms VALUES ($1, $2)', [entry.gymId, gymId]);
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [entry.printerId, entry.gymId]);
  const jobs: string[] = [];
  for (const bits of markers) {
    const userId = randomUUIDv7();
    await db.query('INSERT INTO users (id) VALUES ($1)', [userId]);
    if (await issueNfc(db, { userId, gymId, tokenHash: randomBytes(32).toString('hex'),
      markers: [bits], dictionaryVersion: 'trial-6x6', issuedAt: new Date() }) !== 'created') throw Error();
    const job = await db.query(`INSERT INTO station_trial.queue
      SELECT j.id, $1, $2 FROM print_jobs j JOIN sticker_issuances i ON j.issuance_id = i.id
      WHERE i.user_id = $3 RETURNING job_id`, [entry.printerId, jobs.length + 1, userId]);
    jobs.push(job.rows[0].job_id);
  }
  return { jobs, entry };
}

async function serve(options: ReturnType<typeof settings>, prepare: typeof seed) {
  const { host, name } = options;
  const { address } = await lookup(host, { family: 4 });
  if (address === '0.0.0.0') throw Error();
  const stop = Promise.withResolvers<void>();
  process.on('SIGINT', stop.resolve);
  process.on('SIGTERM', stop.resolve);
  // Only the parent handles terminal signals. EOF also cleans up if the parent exits.
  const fixture = spawn('sh', ['-ec', `
    trap '' PIPE
    . ./test/support/postgres.sh
    node ../../packages/db/migrate.mjs
    echo "$root"
    read done || :
  `], { cwd: api, env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = once(fixture, 'close');
  let fixtureCode: number | null;
  try {
    const lines = createInterface({ input: fixture.stdout });
    const [root] = await Promise.race([once(lines, 'line'), closed]);
    if (typeof root !== 'string' || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(root)) throw Error();
    const db = new pg.Pool({ host: root, port: 5432, user: 'fixture', database: 'postgres', ssl: false });
    try {
      if ((await db.query('SHOW server_version_num')).rows[0].server_version_num !== '180007') throw Error();
      const { jobs, entry } = await prepare(db, options);
      const { rows } = await db.query(`SELECT q.job_id, q.position FROM station_trial.queue q
        JOIN station_trial.printers p USING (printer_id)
        JOIN station_trial.gyms g ON g.gym_id = p.gym_id
        JOIN print_jobs j ON j.id = q.job_id
        JOIN sticker_issuances i ON i.id = j.issuance_id AND i.gym_id = g.ledger_id
        WHERE p.printer_id = $1 AND g.gym_id = $2 AND i.ended_at IS NULL ORDER BY q.position`,
      [entry.printerId, entry.gymId]);
      if (rows.length !== jobs.length ||
          rows.some((row, i) => row.job_id !== jobs[i] || row.position !== i + 1)) throw Error();
      const certificate = root + '/cert.pem';
      const key = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=station', '-addext', 'subjectAltName=' + (isIPv4(name) ? 'IP:' : 'DNS:') + name,
        '-addext', 'basicConstraints=critical,CA:TRUE', '-out', certificate,
        '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'], { env, stdio: 'pipe' });
      const server = trialStationHttps(db, () => [entry], { key, cert: readFileSync(certificate, 'utf8') });
      server.listen(0, address);
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      console.log(JSON.stringify({ url: `https://${name}:${port}`, certificate, jobs }));
      await Promise.race([stop.promise, closed]);
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    } finally { await db.end(); }
  } finally {
    fixture.stdin.end();
    [fixtureCode] = await closed;
  }
  if (fixtureCode !== 0) throw Error();
}

export async function start(prepare = seed) {
  try {
    await serve(settings(), prepare).catch(() => {
      console.error('Station trial failed.');
      process.exitCode = 1;
    });
  } catch {
    console.error('Invalid station trial input. Supply only the hash on stdin.');
    process.exitCode = 1;
  }
}

if (import.meta.main) await start();
