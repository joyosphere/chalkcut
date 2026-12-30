import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright';

async function open(t, engine, unit) {
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
  const file = new URL('index.html', import.meta.url);
  await page.addInitScript(() => {
    window.destinations = [];
    window.addEventListener('nfc:go', e => window.destinations.push(e.detail));
  });
  if (existsSync(file)) await page.goto(file.href + '#' + unit);
  return page;
}

async function checkRoutes(page, routes) {
  const expected = [];
  for (const [name, unit] of routes) {
    await page.getByRole('button', { name, exact: true }).click();
    expected.push({ unit });
    assert.deepEqual(await page.evaluate(() => window.destinations), expected);
    assert.match(await page.locator('aside output').innerText(), new RegExp(unit));
  }
}

for (const engine of [chromium, webkit]) {
  test(`P01 · 보조 QR은 사전 로그인과 영상함만 연다 · ${engine.name()}`, async t => {
    const page = await open(t, engine, 'P01');
    const poster = page.locator('#P01');
    assert.ok(await poster.getByText(/NFC/).first().isVisible(), '포스터의 NFC 안내가 보여야 한다');
    assert.ok(await poster.getByRole('img', { name: /QR/ }).isVisible());
    assert.equal(await poster.locator('a, button, input, [tabindex]').count(), 0);
    assert.equal(await page.locator('main :is(a, button):visible').count(), 0);
    await checkRoutes(page, [['QR · 사전 로그인', 'H01'], ['QR · 내 영상 보기', 'L02']]);
    await page.getByRole('link', { name: '현장 표식 보기' }).click();
    await page.locator('#K01').waitFor();
    assert.equal(await page.locator('aside output').innerText(), '');
    assert.deepEqual(await page.evaluate(() => window.destinations), [{ unit: 'H01' }, { unit: 'L02' }]);
  });

  test(`K01 · 잠금 해제와 접촉 위치를 알리고 무반응 시 현장에 머문다 · ${engine.name()}`, async t => {
    const page = await open(t, engine, 'K01');
    const sign = page.locator('#K01');
    assert.ok(await sign.getByText('Unlock your phone. Tap here.', { exact: true }).isVisible(),
      '현장 표식에서 잠금 해제와 태그를 안내해야 한다');
    assert.ok(await sign.getByRole('img', { name: /NFC/ }).isVisible());
    assert.equal(await page.getByText(/QR/).filter({ visible: true }).count(), 0);
    await page.getByRole('button', { name: '태그 무반응' }).click();
    assert.ok(await sign.locator('#help:focus').isVisible());
    assert.match(await sign.innerText(), /unlocked.*NFC.*mark.*front desk/is);
    assert.deepEqual(await page.evaluate(() => window.destinations), []);
    await checkRoutes(page, [['태그 · 로그인 필요', 'C01'], ['태그 · 로그인 상태', 'C03']]);
  });

  test(`T3 · 두 표식은 좁은 폭과 확대에서도 키보드로 왕복한다 · ${engine.name()}`, async t => {
    const page = await open(t, engine, 'P01');
    for (const unit of ['P01', 'K01']) {
      assert.ok(await page.locator('#' + unit).isVisible(), unit + ' 시안이 보여야 한다');
      await page.evaluate(() => document.fonts.ready);
      for (const zoom of [1, 2]) {
        assert.ok(await page.evaluate(scale => {
          document.body.style.zoom = scale;
          return document.documentElement.scrollWidth <= innerWidth;
        }, zoom), unit + ' 가로 넘침 ' + zoom);
      }
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('aside a:focus').count(), 1);
      assert.match(await page.locator(':focus').evaluate(el => getComputedStyle(el).textDecoration), /underline/);
      await page.keyboard.press('Enter');
      await page.locator(unit === 'P01' ? '#K01' : '#P01').waitFor();
    }
  });
}

for (const engine of [chromium, webkit]) {
  for (const unit of ['P01', 'K01']) {
    test(`${unit} · 직접 열어도 암장명과 워드마크가 가려지지 않는다 · ${engine.name()}`, async t => {
      const page = await open(t, engine, unit);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => window.scrollY), 0, '표식 상단이 잘리면 안 된다');
      assert.ok(await page.getByRole('img', { name: 'ChalkCut' }).isVisible());
    });
  }
}
