import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { request } from 'node:https';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { trialTls } from './support/station-https.js';
import { createAsideBridge } from './support/aside-bridge.js';

const press = 'CHALKCUT_TAP';
const fresh = () => randomBytes(32).toString('hex');

for (const engine of [chromium, webkit]) test(engine.name() + ' Aside trial', async t => {
  let taps = 0, token = fresh();
  const bridge = createAsideBridge(() => { taps++; return token; });
  const cache = await mkdtempDisposable(resolve('../../node_modules/.vite-aside-'));
  const web = await createServer({ root: resolve('../web'), cacheDir: cache.path, plugins: [bridge.plugin],
    server: { https: trialTls, host: '127.0.0.1', port: 0, hmr: false } });
  const browser = await engine.launch();
  t.after(async () => { await browser.close(); await web.close(); await cache.remove(); });
  await web.listen();
  let detached: Promise<void>;
  web.httpServer!.on('request', (req, res) => {
    if (req.url === '/__aside') detached = new Promise(resolve => res.once('close', resolve));
  });
  const origin = new URL(web.resolvedUrls!.local[0]).origin;
  async function phone(path = bridge.pair()) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, isMobile: true, hasTouch: true,
      viewport: { width: 402, height: 874 } });
    page.setDefaultTimeout(10_000);
    const posts: boolean[] = [];
    await page.route('**/api/**', route => {
      const req = route.request();
      if (req.method() === 'POST') posts.push(req.url() === origin + '/api/nfc/issue' && req.postData() === token);
      return route.fulfill({ status: 401, headers: { 'X-Sign-In': 'enabled' } });
    });
    const ready = () => page.waitForFunction(() => document.documentElement.dataset.aside === 'ready');
    await page.goto(origin + path).catch(() => assert.fail('Trial navigation failed'));
    if (path !== '/') await ready();
    return { page, posts, ready };
  }

  const listen = (path: string, method = 'POST', headers = {}) =>
    new Promise<number>((resolve, reject) => request(origin + '/__aside', {
      method, ca: trialTls.cert, agent: false, headers: { origin, 'X-Aside': path.slice(8), ...headers },
    }, res => { resolve(res.statusCode!); res.destroy(); }).on('error', reject).end());
  const a = await phone();
  const used = token;
  await t.test('one complete line opens the onsite page in the paired phone', async () => {
    assert.deepEqual(await a.page.evaluate(() => [innerWidth, innerHeight, top === window]), [402, 874, true]);
    assert.ok(a.page.url() === origin + '/');
    bridge.line(press);
    assert.equal(taps, 1);
    await a.page.waitForFunction(() => location.search === '?entrance=station');
    await a.page.getByRole('button', { name: 'Sign in with Google' }).waitFor();
    assert.ok(a.page.url() === origin + '/?entrance=station');
    assert.deepEqual(a.posts, [true]);
  });
  await t.test('navigation and reload keep the pairing without replay', async () => {
    let warned = false;
    a.page.on('console', message => { warned ||= message.text() === 'Aside connection failed.'; });
    await a.page.reload();
    await a.ready();
    assert.deepEqual(a.posts, [true]);
    token = fresh();
    const sent = a.page.waitForResponse(origin + '/api/nfc/issue');
    bridge.line(press);
    bridge.line(press);
    assert.equal(taps, 2);
    await sent;
    await a.page.waitForFunction(() => location.search === '?entrance=station');
    await a.ready();
    assert.deepEqual(a.posts, [true, true]);
    assert.equal(warned, false);
  });
  await t.test('noise or partial serial lines cannot create a contact', async () => {
    await phone();
    const before = taps;
    for (const line of ['', 'CHALKCUT_', 'TAP', press + '\n', ' ' + press, press + ' ', press + press]) bridge.line(line);
    assert.equal(taps, before);
  });
  await t.test('only one local same-origin listener can use a launch link', async () => {
    const path = bridge.pair();
    const other = 'https://example.invalid';
    assert.deepEqual([
      await listen(path, 'GET'), await listen(path, 'POST', { origin: other }),
      await listen(path, 'POST', { host: '127.0.0.1:1', origin: 'https://127.0.0.1:1' }),
      await listen(path, 'POST', { host: '127.0.0.1:1' }), await listen(''),
      await listen(path), await listen(path),
    ], [403, 403, 403, 403, 403, 200, 403]);
  });
  await t.test('switching phones drops the previous listener and any unpaired press', async () => {
    const first = await phone();
    const before = taps;
    const next = bridge.pair();
    bridge.line(press);
    assert.equal(taps, before);
    const second = await phone(next);
    await Promise.all([first.page.waitForResponse(origin + '/__aside'), first.page.reload()]);
    assert.equal(await first.page.evaluate(() => document.documentElement.dataset.aside), undefined);
    token = fresh();
    bridge.line(press);
    await second.page.waitForFunction(() => location.search === '?entrance=station');
    assert.deepEqual([first.posts, second.posts], [[], [true]]);
  });
  await t.test('an embedded launch cannot claim the next press', async () => {
    const outer = await phone('/');
    const before = taps;
    const launch = bridge.pair();
    await outer.page.evaluate(path => new Promise<void>(resolve => {
      const frame = document.createElement('iframe');
      frame.onload = () => resolve();
      frame.src = path;
      document.body.append(frame);
    }), launch);
    assert.ok(outer.page.frames().some(frame => frame.url() === origin + launch));
    bridge.line(press);
    assert.equal(taps, before);
  });
  await t.test('closing the paired window drops its connection', { timeout: 15_000 }, async () => {
    const closed = await phone();
    const before = taps;
    await closed.page.close();
    await detached;
    bridge.line(press);
    assert.equal(taps, before);
  });
  await t.test('only a fresh lowercase token reaches the phone', async () => {
    const b = await phone();
    const before = taps;
    for (token of [used, 'A'.repeat(64), fresh().slice(1), fresh() + '0', fresh()]) bridge.line(press);
    assert.equal(taps, before + 5);
    await b.page.waitForFunction(() => location.search === '?entrance=station');
    assert.deepEqual(b.posts, [true]);
  });
  await t.test('a hidden page drops presses until visible again', { timeout: 15_000 }, async () => {
    const b = await phone();
    const visibility = (hidden: boolean) => b.page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
      return document.documentElement.dataset.aside;
    }, hidden);
    assert.equal(await visibility(true), undefined);
    const before = taps;
    await detached;
    bridge.line(press);
    assert.equal(taps, before);
    await visibility(false);
    await b.ready();
    assert.deepEqual(b.posts, []);
  });
  await t.test('opening a second tab cannot copy the pairing', async () => {
    const paired = await phone();
    const popup = paired.page.waitForEvent('popup');
    await paired.page.evaluate(() => { window.open('/'); });
    const other = await popup;
    await other.waitForLoadState();
    assert.equal(await other.evaluate(() => sessionStorage.getItem('aside') !== null), false);
  });
  async function recover(part: string) {
    const b = await phone();
    await b.page.evaluate(part => {
      dispatchEvent(new Event('pagehide'));
      const request = window.fetch;
      const fail = async () => { throw Error(); };
      window.fetch = part === 'request' ? fail : async (...args) => Object.assign(await request(...args), { text: fail });
      dispatchEvent(new Event('pageshow'));
      window.fetch = request;
    }, part);
    await b.page.waitForFunction(() => document.documentElement.dataset.aside === 'error');
    await b.page.evaluate(() => dispatchEvent(new Event('pageshow')));
    await b.ready();
    assert.deepEqual(b.posts, []);
  }
  await t.test('a failed request allows a new listener', () => recover('request'));
  await t.test('a failed response body allows a new listener', () => recover('body'));
  await t.test('lost launch headers require a fresh pairing after rejection', async () => {
    const { page } = await phone('/');
    await page.goto('about:blank');
    await page.addInitScript(() => {
      const request = window.fetch;
      window.fetch = async (...args) => {
        if (args[0] !== '/__aside') return request(...args);
        window.fetch = request;
        const response = await request(...args);
        await response.body?.cancel();
        throw Error();
      };
    });
    await page.goto(origin + bridge.pair()).catch(() => assert.fail('Trial navigation failed'));
    const failed = () => page.waitForFunction(() => document.documentElement.dataset.aside === 'error');
    await failed();
    await page.evaluate(() => dispatchEvent(new Event('pagehide')));
    const rejected = page.waitForResponse(origin + '/__aside');
    await page.evaluate(() => dispatchEvent(new Event('pageshow')));
    assert.equal((await rejected).status(), 403);
    await failed();
    await phone();
  });
});
