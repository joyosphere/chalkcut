import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { test, type TestContext } from 'node:test';
import { connect as tls } from 'node:tls';
import { chromium } from 'playwright';
import { cli, cwd, demoSettings, fixtures, login, startDemo } from './support/web.js';

async function launch(t: TestContext, fail?: 'certificate' | 'database') {
  const other = mkdtempSync('/tmp/e8-web.');
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  await once(unrelated, 'spawn');
  t.after(() => { unrelated.kill(); });
  writeFileSync(`${other}/postmaster.pid`, String(unrelated.pid));
  if (fail === 'database') writeFileSync(`${other}/pg_config`,
    `#!/bin/sh\necho private-test-stderr >&2\necho ${other}`, { mode: 0o700 });
  if (fail === 'certificate') writeFileSync(`${other}/openssl`, `#!/bin/sh
    pwd > ${other}/root
    head -1 data/postmaster.pid > ${other}/pid
    echo 'private-test-stderr' >&2
    exit 42
  `, { mode: 0o700 });
  const env = {
    PATH: `${other}:${process.env.PATH}`, HOME: other, NODE_ENV: 'production', DATABASE_URL: 'unrelated',
    PGOPTIONS: '-c default_transaction_read_only=on', PGDATA: other, STATIC_ROOT: other,
    PUBLIC_ORIGIN: 'https://unrelated.invalid', PORT: '0', AUTH_MODE: 'google',
    STICKER_PRINTER_TOKEN_SHA256: '1'.repeat(64), ENGINE_READER_TOKEN_SHA256: '2'.repeat(64),
  };
  const demo = await startDemo(t, env);
  function cleaned(root: string, pid: number) {
    assert.ok(pid > 1);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(root), false);
    assert.equal(readFileSync(`${other}/postmaster.pid`, 'utf8'), String(unrelated.pid));
    assert.ok(unrelated.pid && unrelated.pid > 1);
    assert.equal(process.kill(unrelated.pid, 0), true);
  }
  return Object.assign(demo, { other, cleaned, env });
}

test('E8-2: certificate failure cleans up the running cluster and preserves unrelated resources', async t => {
  const { log, closed, other, cleaned } = await launch(t, 'certificate');
  assert.match(log, /Local demo failed/);
  assert.equal(log.trim(), JSON.stringify({ event: 'Local demo failed', stage: 'certificate', name: 'Error', status: 42 }));
  assert.deepEqual(await closed, [1, null]);
  cleaned(readFileSync(`${other}/root`, 'utf8').trim(), Number(readFileSync(`${other}/pid`, 'utf8')));
});

test('E8-2: missing initdb reports only the database failure code', async t => {
  const { log, closed } = await launch(t, 'database');
  assert.equal(log.trim(), JSON.stringify({ event: 'Local demo failed', stage: 'database', name: 'Error', code: 'ENOENT' }));
  assert.deepEqual(await closed, [1, null]);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`E8-2: isolated HTTPS demo shuts down on ${signal}`, async t => {
    const demo = await launch(t);
    const { child, log, closed, cleaned, env } = demo;
    const { checkin, origin, id } = demoSettings(log);
    const { port } = new URL(checkin);
    const root = `/tmp/chalkcut-pg.${id}`;
    const pid = Number(readFileSync(`${root}/data/postmaster.pid`, 'utf8').split('\n')[0]);
    assert.equal(process.kill(pid, 0), true);
    const secure = tls({ port: Number(port), host: '127.0.0.1', rejectUnauthorized: false });
    t.after(() => { secure.destroy(); });
    await once(secure, 'secureConnect');
    const cert = secure.getPeerCertificate();
    assert.equal(cert.subjectaltname, 'DNS:localhost');
    assert.ok(log.includes(`SHA256 ${cert.fingerprint256}`));
    const socket = connect(Number(port), '127.0.0.1');
    t.after(() => { socket.destroy(); });
    await once(socket, 'connect');
    if (signal === 'SIGINT') {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const a = await login(browser, checkin, 'A'), b = await login(browser, checkin, 'B');
      assert.equal((await a.request.get(`${origin}/readyz`)).status(), 200);
      assert.equal((await a.request.get(`https://127.0.0.1:${port}/readyz`)).status(), 403);
      assert.equal((await a.request.post(`${origin}/api/device/sticker-labels`)).status(), 404);
      assert.equal((await a.request.get(`${origin}/api/engine/active-stickers`)).status(), 404);
      const command = `env -i PATH="$PATH" AUTH_MODE=dev PUBLIC_ORIGIN=${origin} CHALKCUT_DEMO=${id} node ${cli} A`;
      assert.ok(log.includes(command));
      const add = () => execFileSync('sh', ['-c', command], { cwd, env, encoding: 'utf8', stdio: 'pipe' });
      assert.throws(add, { stderr: 'Register a label today first\n' });
      for (const [page, label, status] of [[a, 'A', 201], [b, 'A', 409], [b, 'B', 201]] as const) {
        const file = `${fixtures}/label-${label}.png`;
        assert.ok(log.includes(file));
        const claim = page.waitForResponse(`${origin}/api/check-in`);
        await page.locator('input[type=file]').setInputFiles(cwd + file);
        assert.equal((await claim).status(), status);
      }
      await a.getByRole('link', { name: 'View clips' }).click();
      await a.waitForURL(`${origin}/clips`);
      assert.equal(add(), 'preparing\nready\n');
      const list = async (page: typeof a) => (await (await page.request.get(`${origin}/api/clips`)).json()).clips;
      assert.deepEqual(await list(b), []);
      const [video] = await list(a);
      assert.equal(video.status, 'ready');
      const url = `${origin}/api/clips/media?use=playback&id=${video.id}`;
      assert.equal((await b.request.get(url)).status(), 404);
      assert.equal(await a.evaluate(async src => {
        const player = document.createElement('video');
        player.muted = true;
        player.src = src;
        await player.play();
        return player.videoWidth;
      }, url), 240);
    }
    assert.ok(child.pid && child.pid > 1);
    if (signal === 'SIGINT') process.kill(-child.pid, signal); // Ctrl+C for this isolated group only.
    else child.kill(signal);
    assert.deepEqual(await closed, [0, null], demo.log);
    cleaned(root, pid);
    await assert.rejects(once(connect(Number(port), '127.0.0.1'), 'connect'), { code: 'ECONNREFUSED' });
  });
}
