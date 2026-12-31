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

function settings(tokenHash: string | undefined) {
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
  if (!tokenHash || !/^[a-f0-9]{64}$/.test(tokenHash)) throw Error();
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
  const patterns = await db.query('SELECT DISTINCT marker_rotation_key(bits) FROM unnest($1::text[]) AS bits', [markers]);
  if (patterns.rowCount !== markers.length) throw Error();
  const users = markers.map(() => randomUUIDv7());
  await db.query('INSERT INTO users (id) SELECT unnest($1::uuid[])', [users]);
  return { users, markers, gymId, entry };
}

async function command(db: pg.Pool, { users, markers, gymId, entry }: Awaited<ReturnType<typeof seed>>, line: string) {
  if (line === 'jobs') {
    const jobs = await db.query(`SELECT q.job_id AS "jobId", array_position($1::uuid[], i.user_id) AS member,
      c.job_id IS NOT NULL AS claimed, a.job_id IS NOT NULL AS reported
      FROM station_trial.queue q JOIN print_jobs j ON j.id = q.job_id
      JOIN sticker_issuances i ON i.id = j.issuance_id
      LEFT JOIN station_trial.claims c USING (job_id)
      LEFT JOIN station_trial.attempts a USING (job_id) ORDER BY q.position`, [users]);
    return { jobs: jobs.rows };
  }
  const index = Number(/^tap ([1-9]\d*)$/.exec(line)?.[1]) - 1;
  const userId = users[index];
  if (!userId) return { error: 'Invalid command' };
  const tokenHash = randomBytes(32).toString('hex');
  const outcome = await issueNfc(db, { userId, gymId, tokenHash, issuedAt: new Date(),
    markers: [markers[index]], dictionaryVersion: 'trial-6x6' }, async id =>
    (await db.query('SELECT FROM station_trial.claims WHERE job_id = $1', [id])).rowCount === 1);
  if (outcome !== 'created' && outcome !== 'reprint') return { outcome };
  const job = await db.query(`INSERT INTO station_trial.queue
    SELECT j.id, $1, (SELECT count(*) + 1 FROM station_trial.queue)
    FROM print_jobs j JOIN sticker_issuances i ON j.issuance_id = i.id
    JOIN tap_grants g ON g.id = COALESCE(j.reprint_grant_id, i.tap_grant_id)
    WHERE g.token_hash = $2 RETURNING job_id`, [entry.printerId, tokenHash]);
  return { outcome, jobId: job.rows[0].job_id };
}

async function serve(options: ReturnType<typeof settings>, prepare: typeof seed, input: AsyncIterable<string>) {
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
      const batch = await prepare(db, options);
      const { entry, gymId } = batch;
      const mapping = await db.query(`SELECT FROM station_trial.printers p JOIN station_trial.gyms g USING (gym_id)
        WHERE p.printer_id = $1 AND g.gym_id = $2 AND g.ledger_id = $3`, [entry.printerId, entry.gymId, gymId]);
      if (mapping.rowCount !== 1) throw Error();
      const certificate = root + '/cert.pem';
      const key = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=station', '-addext', 'subjectAltName=' + (isIPv4(name) ? 'IP:' : 'DNS:') + name,
        '-addext', 'basicConstraints=critical,CA:TRUE', '-out', certificate,
        '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'], { env, stdio: 'pipe' });
      const server = trialStationHttps(db, () => [entry], { key, cert: readFileSync(certificate, 'utf8') });
      server.listen(0, address);
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      console.log(JSON.stringify({ url: `https://${name}:${port}`, certificate }));
      async function commands() {
        for await (const line of input) console.log(JSON.stringify(await command(db, batch, line)));
        return stop.promise;
      }
      try { await Promise.race([stop.promise, closed, commands()]); }
      finally {
        await new Promise<void>(resolve => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
    } finally { await db.end(); }
  } finally {
    fixture.stdin.end();
    [fixtureCode] = await closed;
  }
  if (fixtureCode !== 0) throw Error();
}

export async function start(prepare = seed) {
  const lines = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
  try {
    const input = lines[Symbol.asyncIterator]();
    await serve(settings((await input.next()).value), prepare, input).catch(() => {
      console.error('Station trial failed.');
      process.exitCode = 1;
    });
  } catch {
    console.error('Invalid station trial input. Supply only the hash on stdin.');
    process.exitCode = 1;
  } finally { lines.close(); }
}

if (import.meta.main) await start();
