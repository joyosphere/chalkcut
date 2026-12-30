import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { chromium, webkit } from 'playwright';

const route = '/docs/design-audit/nfc-prototype/label/';
const brand = '/apps/web/public/checkin/chalkcut-wordmark.svg';
const font = '/apps/web/public/checkin/fonts/spacegrotesk.ttf';
const types = new Map([[route + 'index.html', 'text/html'], [route + 'label.css', 'text/css'],
  [brand, 'image/svg+xml'], [font, 'font/ttf']]);
const server = createServer(async ({ url }, res) => {
  const body = types.has(url) && await readFile('.' + url).catch(() => null);
  if (!body) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types.get(url) }).end(body);
});
const long = 'seongsu.climber.weekend.bouldering.team.2026@example.com';
const short = 'seongsu.climber@example.com';
before(() => new Promise(resolve => server.listen(0, '127.0.0.1', resolve)));
after(() => server.close());

for (const engine of [chromium, webkit]) {
  let browser;
  before(async () => { browser = await engine.launch(); });
  after(() => browser.close());
  const check = (name, run) => test(engine.name() + ' · S01 ' + name, async t => {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    t.after(() => page.close());
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const origin = 'http://127.0.0.1:' + server.address().port;
    await page.route('**/*', request => {
      const url = new URL(request.request().url());
      if (url.origin === origin && types.has(url.pathname)) return request.continue();
      errors.push('허용하지 않은 요청: ' + url.protocol);
      return request.abort();
    });
    await page.goto(origin + route + 'index.html#S01');
    await page.evaluate(() => document.fonts.ready);
    await run(page);
    assert.deepEqual(errors, []);
  });

  check('흑백 워드마크와 단일 마커', async page => {
    assert.equal(await page.locator('main svg').count(), 1);
    assert.deepEqual(await page.locator('main > *').evaluateAll(nodes => nodes.map(n => n.localName)),
      ['img', 'svg', 'span']);
    const image = await page.locator('main img').evaluate(n => [new URL(n.src).pathname, n.naturalWidth, getComputedStyle(n).filter]);
    assert.equal(image[0], brand);
    assert.ok(await page.evaluate(() => [...document.fonts].some(f => f.family === 'Space' && f.status === 'loaded')));
    assert.ok(image[1] > 0 && image[2] === 'brightness(0)');
    assert.deepEqual(await page.locator('main').evaluate(n => [getComputedStyle(n).backgroundColor,
      getComputedStyle(n.lastElementChild).color, ...[...n.querySelectorAll('svg > *')].map(el => getComputedStyle(el).fill)]),
      ['rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']);
  });

  check('02안의 크기와 마커 여백', async page => {
    assert.equal(await page.locator('main img, main svg, main span').count(), 3);
    for (const media of ['screen', 'print']) {
      await page.emulateMedia({ media });
      const [paper, logo, mark, text] = await page.locator('main, main > *').evaluateAll(nodes =>
        nodes.map(n => n.getBoundingClientRect().toJSON()));
      const mm = paper.width / 100;
      assert.ok(Math.abs(logo.width / mm - 39) < 0.1);
      assert.ok(Math.abs(mark.width / mm - 71) < 0.1 && Math.abs(mark.width - mark.height) < 0.1);
      assert.ok(Math.min(mark.left - paper.left, paper.right - mark.right,
        mark.top - logo.bottom, text.top - mark.bottom) >= 4 * mm, '마커 사방의 흰 여백');
      assert.ok(logo.top > paper.top && text.bottom < paper.bottom);
    }
  });

  check('긴 합성 주소 전체와 200% 확대', async page => {
    assert.deepEqual(await page.locator('main span').allTextContents(), [long]);
    for (const zoom of [1, 2]) {
      await page.evaluate(value => { document.documentElement.style.zoom = value; }, zoom);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await page.evaluate(() => {
        const email = document.querySelector('main span');
        const paper = document.querySelector('main').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(email);
        const lines = [...range.getClientRects()];
        return document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
          email.scrollHeight <= email.clientHeight && email.scrollWidth <= email.clientWidth &&
          lines.length >= 2 && lines.every(r => r.left >= paper.left && r.right <= paper.right && r.bottom <= paper.bottom);
      }), '가로 넘침이나 잘린 주소가 없어야 한다');
    }
  });

  check('390px 전폭에서 주소를 바꿔도 마커 위치 유지', async page => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal((await page.locator('main').boundingBox()).width, 390);
    const marker = await page.locator('main svg').boundingBox();
    await page.getByRole('button', { name: '긴 주소 보기', pressed: true }).click();
    assert.equal(await page.locator('main span').textContent(), short);
    assert.deepEqual(await page.locator('main svg').boundingBox(), marker);
  });

  check('100×100mm 인쇄 미리보기', async page => {
    await page.emulateMedia({ media: 'print' });
    assert.deepEqual(await page.locator('body > :visible').evaluateAll(nodes => nodes.map(n => n.localName)), ['main']);
    const box = await page.locator('main').boundingBox();
    for (const side of [box.width, box.height]) assert.ok(Math.abs(side * 25.4 / 96 - 100) < 0.1);
    assert.equal(await page.locator('main').innerText().then(s => s.trim()), long);
    assert.ok(await page.locator('main span').evaluate(el =>
      el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
    if (engine === chromium) {
      const pdf = await page.pdf({ preferCSSPageSize: true });
      const pages = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];
      assert.equal(pages.length, 1);
      for (const pt of pages[0].slice(1)) assert.ok(Math.abs(Number(pt) * 25.4 / 72 - 100) < 0.5);
    }
  });

  check('키보드로 주소 비교 후 C04 대역 이동', async page => {
    assert.equal(await page.locator('aside button').count(), 2);
    await page.evaluate(() => {
      window.destinations = [];
      window.addEventListener('nfc:go', e => window.destinations.push(e.detail));
    });
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('button:focus-visible').evaluate(el => getComputedStyle(el).textDecorationLine.includes('underline')));
    await page.keyboard.press('Space');
    assert.equal(await page.locator('main span').textContent(), short);
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('main span').textContent(), long);
    await page.keyboard.press('Tab');
    assert.deepEqual(await page.evaluate(() => window.destinations), []);
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.destinations), [{ unit: 'C04' }]);
    assert.match(await page.locator('aside output').innerText(), /C04/);
  });
}
