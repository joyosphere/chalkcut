import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { request } from 'node:https';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { chromium, webkit, type Page } from 'playwright';
import { forward } from './station-walkthrough.js';

for (const loss of ['end', 'error']) test('serial LF framing on ' + loss, async () => {
  const seen: string[] = [];
  async function* stream() {
    yield 'CHALK'; yield 'CUT_TAP\nresult\r\npartial';
    if (loss === 'error') throw Error('lost');
  }
  const run = forward(stream(), { line: s => seen.push('bridge ' + s) }, {
    async line(s) { await delay(1); seen.push('queue ' + s); },
    async disconnect() { await delay(1); seen.push('closed'); },
  });
  if (loss === 'error') await assert.rejects(run, /lost/);
  else await run;
  assert.deepEqual(seen, ['bridge CHALKCUT_TAP', 'queue CHALKCUT_TAP', 'bridge result\r', 'queue result\r', 'closed']);
});

test('rejects wildcard binds and arbitrary URLs', async () => {
  for (const args of [['0.0.0.0', 'station.local'], ['127.0.0.1', 'https://example.invalid'], ['127.0.0.1', '0.0.0.0']]) {
    const child = spawn('sh', ['test/station-walkthrough.sh', ...args]);
    child.stdin.end();
    assert.equal((await once(child, 'close'))[0], 1);
  }
});

test('two phones use the private station runner', { timeout: 90_000 }, async t => {
  const child = spawn('sh', ['test/station-walkthrough.sh', '127.0.0.1', '127.0.0.1']);
  const closed = once(child, 'close');
  t.after(async () => { child.stdin.end(); await closed; });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  const line = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
  assert.ok(!line.done && line.value.startsWith('{'), 'expected private station handoff');
  const { pid, url, origin, certificate, tokenFile, markers, pairFile } = JSON.parse(line.value);
  const read = (file: string) => readFileSync(file, 'utf8').trim();
  assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(origin, url);
  for (const file of [pairFile, tokenFile]) assert.equal(statSync(file).mode & 0o077, 0);
  assert.ok(read(certificate).startsWith('-----BEGIN CERTIFICATE-----') && !read(certificate).includes('PRIVATE'));
  assert.ok(/^[0-9a-f]{64}$/.test(read(tokenFile)) && read(pairFile).startsWith(origin + '/#aside='));
  assert.match(read(markers), /^[01]{36}\n[01]{36}$/);
  function post(path = '/trial/claim', token = read(tokenFile)) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      request(url + path, { method: 'POST', ca: read(certificate), agent: false,
        headers: { authorization: 'Bearer ' + token } }, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, body }));
      }).on('error', reject).end();
    });
  }
  assert.equal((await post('/__aside')).status, 400);
  assert.equal((await post('/trial/claim', 'invalid')).status, 403);
  const ready = (page: Page) => page.locator('html[data-aside=ready]').waitFor();
  const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true }).waitFor();
  async function tap(page: Page, status: number) {
    await ready(page);
    const result = page.waitForResponse(origin + '/api/nfc/issue');
    child.stdin.write('CHALKCUT_TAP\n');
    const response = await result;
    assert.equal(response.status(), status);
    return response.headers().location;
  }
  async function pair(page: Page, renew = true) {
    const old = read(pairFile);
    if (renew) {
      process.kill(pid, 'SIGUSR2');
      for (let i = 0; i < 100 && old === read(pairFile); i++) await delay(20);
      assert.ok(old !== read(pairFile), 'new phone needs a fresh pairing');
    }
    await page.goto(read(pairFile)).catch(() => assert.fail('pair navigation'));
    await ready(page);
  }
  let phoneA!: Page;
  for (const [member, engine] of [['A', webkit], ['B', chromium]] as const) {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ isMobile: true, hasTouch: true, ignoreHTTPSErrors: true,
      viewport: { width: 402, height: 874 } });
    page.setDefaultTimeout(10_000);
    const first = member === 'A';
    if (first) phoneA = page;
    await pair(page, !first);
    const login = (name = 'Sign in with Google') => page.getByRole('button', { name }).tap();
    if (first) {
      await tap(page, 401);
      await login();
      await heading(page, 'Dev sign-in');
      await page.goto(origin + '/?entrance=station&error=access_denied');
      await login('Continue with Google');
    } else {
      await page.goto(origin + '/?entrance=poster');
      await login();
    }
    await page.getByRole('link', { name: 'Sign in as member ' + member }).press('Enter');
    await heading(page, first ? 'Tap again.' : 'Tap here.');
    await page.goto(origin);
    await heading(page, 'Welcome.');
    assert.equal((await post()).status, 204);
    const path = await tap(page, 201);
    await heading(page, 'Printing your sticker…');
    await page.reload();
    await heading(page, 'Printing your sticker…');
    const job = JSON.parse((await post()).body);
    assert.equal(path, '/api/nfc/print-guidance?jobId=' + job.jobId);
    assert.equal(job.memberKey, 'member-' + member.toLowerCase());
    assert.equal(job.markerBits, read(markers).split('\n')[first ? 0 : 1]);
    assert.equal((await post()).status, 204);
    let id = job.jobId;
    if (!first) {
      child.stdin.write('unknown id=' + job.jobId + ' recorded=0 entered=1\n');
      await heading(page, 'Please ask the front desk for help.');
      assert.equal((await post()).status, 204);
      const again = await tap(page, 201);
      assert.equal(await tap(page, 200), again);
      await pair(phoneA);
      assert.equal(await tap(phoneA, 500), undefined);
      const db = new pg.Client({ host: dirname(pairFile), port: 5432, database: 'postgres', user: 'fixture', ssl: false });
      await db.connect();
      try {
        const counts = await db.query(`SELECT (SELECT count(*)::int FROM station_trial.queue) AS queued,
          (SELECT count(*)::int FROM station_trial.claims) AS claimed`);
        assert.deepEqual(counts.rows, [{ queued: 3, claimed: 2 }]);
      } finally { await db.end(); }
      const retry = JSON.parse((await post()).body);
      assert.ok(again.endsWith(retry.jobId) && retry.jobId !== job.jobId);
      assert.equal(retry.markerBits, job.markerBits);
      assert.equal((await post()).status, 204);
      id = retry.jobId;
    }
    assert.equal((await post('/trial/attempt/' + id)).status, 204);
    child.stdin.write('candidate id=' + id + ' recorded=1 entered=1\n');
    await heading(page, 'You’re checked in.');
    const response = page.waitForResponse(origin + '/api/clips');
    await page.getByRole('link', { name: 'View clips' }).tap();
    const list = await (await response).json();
    assert.deepEqual(list.clips.map((clip: { id: string }) => clip.id), [job.memberKey]);
    await page.getByRole('button', { name: /Play clip/ }).waitFor();
    const media = (id: string) => page.request.get(origin + '/api/clips/media?use=download&id=' + id);
    assert.equal((await media(job.memberKey)).status(), 200);
    assert.equal((await media(first ? 'member-b' : 'member-a')).status(), 404);
    if (!first) {
      await pair(page);
      await tap(page, 409);
      assert.equal((await post()).status, 204);
    }
  }
  child.stdin.end('CHALKCUT_TAP');
  assert.equal((await closed)[0], 0);
  assert.ok(!existsSync(pairFile) && !existsSync(tokenFile));
  assert.ok(!/CHALKCUT_TAP|[a-f0-9]{64}|#aside=|PRIVATE KEY|@example/.test(log));
});
