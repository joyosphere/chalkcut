import childProcess from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

type Consumer = (settings: NodeJS.ProcessEnv) => Promise<void>;

export async function withDemoDatabase(port: number, use: Consumer) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid local HTTPS port');
  const origin = `https://localhost:${port}`;
  const bin = childProcess.execFileSync('pg_config', ['--bindir'], {
    env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe',
  }).trim();
  const root = mkdtempSync('/tmp/chalkcut-pg.');
  const created = lstatSync(root, { bigint: true });
  try {
    await runCluster(bin, root, origin, use);
  } finally {
    const current = lstatSync(root, { bigint: true, throwIfNoEntry: false });
    if (current?.dev === created.dev && current.ino === created.ino) rmSync(root, { recursive: true });
  }
}

async function runCluster(bin: string, root: string, origin: string, use: Consumer) {
  const data = `${root}/data`;
  const env = { HOME: root, PGPASSFILE: `${root}/.pgpass` };
  const connection = ['-h', root, '-p', '5432', '-U', 'fixture', '-d', 'postgres'];
  childProcess.execFileSync(`${bin}/initdb`, [
    '-D', data, '-U', 'fixture', '--no-locale', '--auth-local=trust', '--auth-host=reject',
  ], { env, stdio: 'pipe' });
  const server = childProcess.spawn(`${bin}/postgres`, ['-D', data, '-h', '', '-k', root, '-p', '5432'], {
    // macOS can start extra threads during locale discovery, which aborts PostgreSQL startup.
    env: { ...env, LC_ALL: 'C' },
    // Ctrl+C must reach the web runner first. It closes the pool before we stop this child.
    stdio: 'ignore', detached: true,
  });
  const closed = new Promise<void>(resolve => server.once('close', () => resolve()));
  try {
    await once(server, 'spawn');
    const deadline = Date.now() + 10000;
    for (;;) {
      if (server.exitCode !== null || server.signalCode !== null || Date.now() >= deadline) {
        throw new Error('Temporary PostgreSQL failed to start');
      }
      const probe = childProcess.spawnSync(`${bin}/pg_isready`, [...connection, '-q', '-t', '1'], { env });
      if (probe.error) throw probe.error;
      if (probe.status === 0) break;
      await wait(50);
    }

    // Keep the migration command's database allowlist intact. Copy only this fresh schema.
    const migrate = new URL('migrate.mjs', import.meta.resolve('@chalkcut/db/package.json'));
    childProcess.execFileSync(process.execPath, [fileURLToPath(migrate)], { env: { CHALKCUT_TEST_SOCKET: root }, stdio: 'pipe' });
    childProcess.execFileSync(`${bin}/psql`, [...connection, '-X', '-w', '-v', 'ON_ERROR_STOP=1',
      '-c', 'CREATE DATABASE chalkcut_demo TEMPLATE postgres',
      '-c', `ALTER DATABASE chalkcut_demo SET chalkcut.origin = '${origin}'`,
    ], { env, stdio: 'pipe' });
    await use({ AUTH_MODE: 'dev', PUBLIC_ORIGIN: origin, CHALKCUT_DEMO: root.slice(-6) });
  } finally {
    server.kill('SIGINT');
    await closed;
  }
}
