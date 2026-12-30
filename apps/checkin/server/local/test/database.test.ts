import assert from 'node:assert/strict';
import childProcess, { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, type TestContext } from 'node:test';
import { withDemoDatabase } from '../database.js';
import { openDemo } from '../demo.js';

function isolate(t: TestContext) {
  const ambient = process.env;
  t.after(() => { process.env = ambient; });
  process.env = { PATH: ambient.PATH };
}

test('E8-1: open a migrated private PostgreSQL 18.7 through E7', async t => {
  isolate(t);
  let ready = false;
  await withDemoDatabase(8443, async settings => {
    const demo = await openDemo(settings);
    assert.ok(demo);
    try {
      const { rows } = await demo.db.query(`SELECT current_setting('server_version_num') AS version,
        current_database() AS name, inet_server_addr() AS address, slug FROM gyms`);
      assert.deepEqual(rows, [{ version: '180007', name: 'chalkcut_demo', address: null, slug: 'theclimb-seongsu' }]);
      ready = true;
    } finally { await demo.db.end(); }
  });
  assert.equal(ready, true);
});

test('E8-1: reject an invalid local HTTPS port before setup', async () => {
  for (const port of [0, 65536, 443.5, NaN]) {
    await assert.rejects(withDemoDatabase(port, async () => assert.fail()), RangeError);
  }
});

test('E8-1: ignore ambient settings and leave unrelated data and process alone', async t => {
  isolate(t);
  const other = mkdtempSync('/tmp/chalkcut-pg.');
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  await once(child, 'spawn');
  t.after(() => { child.kill(); });
  const sentinel = `${other}/postmaster.pid`;
  writeFileSync(sentinel, String(child.pid));
  const ambient = {
    PGDATA: other, PGHOST: other, PGOPTIONS: '-c default_transaction_read_only=on', LC_ALL: 'sentinel',
    DATABASE_URL: 'sentinel', CHALKCUT_TEST_SOCKET: other, CHALKCUT_TEST_DATABASE: 'legacy_test',
    CHALKCUT_DEMO: other.slice(-6), PUBLIC_ORIGIN: 'sentinel', AUTH_MODE: 'google', NODE_ENV: 'production',
  };
  Object.assign(process.env, ambient);
  const server = t.mock.method(childProcess, 'spawn', (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    assert.match(file, /\/postgres$/);
    const root = dirname(args[args.indexOf('-D') + 1]);
    assert.deepEqual(options.env, { HOME: root, PGPASSFILE: `${root}/.pgpass`, LC_ALL: 'C' });
    return spawn(file, args, options);
  });
  let delivered = false;
  await withDemoDatabase(9443, async settings => {
    assert.match(settings.CHALKCUT_DEMO!, /^[a-zA-Z0-9]{6}$/);
    assert.notEqual(settings.CHALKCUT_DEMO, ambient.CHALKCUT_DEMO);
    assert.deepEqual(settings, {
      CHALKCUT_DEMO: settings.CHALKCUT_DEMO, PUBLIC_ORIGIN: 'https://localhost:9443', AUTH_MODE: 'dev',
    });
    delivered = true;
  });
  assert.equal(server.mock.callCount(), 1);
  assert.equal(delivered, true);
  for (const [key, value] of Object.entries(ambient)) assert.equal(process.env[key], value);
  assert.equal(readFileSync(sentinel, 'utf8'), String(child.pid));
  assert.equal(process.kill(child.pid!, 0), true);
});

function observe(root: string) {
  const pid = Number(readFileSync(`${root}/data/postmaster.pid`, 'utf8').split('\n')[0]);
  assert.ok(pid > 1 && process.kill(pid, 0));
  return () => {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(root), false);
  };
}

for (const outcome of ['success', 'consumer failure']) {
  test(`E8-1: stop and remove only the temporary cluster after ${outcome}`, async t => {
    isolate(t);
    let check: (() => void) | undefined;
    const failure = new Error('consumer failed');
    const run = withDemoDatabase(8443, async settings => {
      check = observe(`/tmp/chalkcut-pg.${settings.CHALKCUT_DEMO}`);
      if (outcome !== 'success') throw failure;
    });
    if (outcome === 'success') await run;
    else await assert.rejects(run, error => error === failure);
    assert.ok(check);
    check();
  });
}

test('E8-1: clean up a running cluster when migration fails before handoff', async t => {
  isolate(t);
  let check: (() => void) | undefined;
  const failure = new Error('migration failed');
  const exec = childProcess.execFileSync;
  t.mock.method(childProcess, 'execFileSync', (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    if (file === process.execPath && options.env.CHALKCUT_TEST_SOCKET) {
      check = observe(options.env.CHALKCUT_TEST_SOCKET);
      throw failure;
    }
    return exec(file, args, options);
  });
  await assert.rejects(withDemoDatabase(8443, async () => assert.fail()), error => error === failure);
  assert.ok(check);
  check();
});

function failInitdb(t: TestContext, beforeFailure: (root: string) => void) {
  isolate(t);
  const exec = childProcess.execFileSync;
  t.mock.method(childProcess, 'execFileSync', (file: string, args: string[], options: object) => {
    if (!file.endsWith('/initdb')) return exec(file, args, options);
    const root = dirname(args[args.indexOf('-D') + 1]);
    assert.match(root, /^\/tmp\/chalkcut-pg\.[a-zA-Z0-9]{6}$/);
    beforeFailure(root);
    throw new Error('initdb failed');
  });
}

test('E8-1: remove an incomplete data directory if initdb fails', async t => {
  let root = '';
  failInitdb(t, path => {
    root = path;
    mkdirSync(`${root}/data`);
    t.after(() => rmSync(root, { recursive: true, force: true }));
  });
  await assert.rejects(withDemoDatabase(8443, async () => assert.fail()), /initdb failed/);
  assert.equal(existsSync(root), false);
});

test('E8-1: leave a replacement directory alone if initdb fails', async t => {
  let sentinel = '';
  failInitdb(t, root => {
    const other = mkdtempSync('/tmp/e8-test.');
    t.after(() => rmSync(other, { recursive: true, force: true }));
    renameSync(root, `${other}/original`);
    mkdirSync(root, { mode: 0o700 });
    t.after(() => rmSync(root, { recursive: true, force: true }));
    sentinel = `${root}/unrelated`;
    writeFileSync(sentinel, 'keep');
  });
  await assert.rejects(withDemoDatabase(8443, async () => assert.fail()), /initdb failed/);
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep');
});
