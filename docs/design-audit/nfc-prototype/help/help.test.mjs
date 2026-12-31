import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { after, before, describe, test } from 'node:test'
import { chromium, webkit } from 'playwright'

const dir = '/docs/design-audit/nfc-prototype/help/'
const files = [dir + 'index.html', dir + 'help.css', dir + 'help.js', '/docs/design-audit/nfc-chalk.webp',
  '/docs/design-audit/nfc-prototype/hold.svg',
  ...['chalkcut-wordmark.svg', 'fonts/bodoni-moda.ttf', 'fonts/spacegrotesk.ttf', 'frames/rear/action-3.webp']
    .map(file => '/apps/web/public/checkin/' + file)]
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', webp: 'image/webp', svg: 'image/svg+xml', ttf: 'font/ttf' }
const server = createServer(({ url }, res) => {
  if (files.includes(url)) {
    try { return res.setHeader('Content-Type', types[url.split('.').at(-1)]).end(readFileSync('.' + url)) } catch {}
  }
  res.writeHead(404, { 'Content-Type': 'text/html' }).end('Not found')
})
before(() => new Promise(resolve => server.listen(0, '127.0.0.1', resolve)))
after(() => server.close())

for (const engine of [chromium, webkit]) describe(engine.name(), () => {
  let browser
  before(async () => { browser = await engine.launch() })
  after(() => browser.close())
  async function open(t, unit) {
    const p = await browser.newPage({ viewport: { width: 320, height: 568 } })
    t.after(() => p.close())
    p.setDefaultTimeout(2500)
    await p.clock.install()
    await p.addInitScript(() => {
      window.moves = []
      window.addEventListener('nfc:go', e => window.moves.push(e.detail.unit))
    })
    await p.goto('http://127.0.0.1:' + server.address().port + dir + 'index.html#' + unit)
    return { p, main: p.getByRole('main'), output: p.locator('output'),
      click: name => p.getByRole('button', { name, exact: true }).click(),
      moves: async (...ids) => assert.deepEqual(await p.evaluate(() => window.moves), ids) }
  }

  test('C05 중복은 영상함만 연다', async t => {
    const { p, main, moves } = await open(t, 'C05')
    assert.deepEqual(await main.getByRole('button').allTextContents(), ['View clips'])
    assert.equal(await main.locator('h1').innerText(), 'Already checked in.')
    await p.keyboard.press('Tab')
    assert.equal(await p.evaluate(() => getComputedStyle(document.activeElement).textDecorationLine), 'underline')
    await moves()
    await p.keyboard.press('Enter')
    await moves('L01')
  })

  test('C05 영상이 있으면 목록을 연다', async t => {
    const { p, click, moves } = await open(t, 'C05')
    assert.ok(await p.getByLabel('영상 있음').isVisible())
    await p.getByLabel('영상 있음').check()
    await click('View clips')
    await moves('L02')
  })

  test('C05 분실·훼손은 새 태그로 같은 무늬를 출력한다', async t => {
    const { click, moves, output, p } = await open(t, 'C05')
    assert.deepEqual(await p.locator('#actions button').allTextContents(), ['스테이션으로 복귀'])
    await moves()
    await click('스테이션으로 복귀')
    await moves('K01')
    await click('새로 태깅')
    await moves('K01', 'C03')
    assert.match(await output.innerText(), /기존 발급.*같은 무늬.*과거 영상 유지/)
  })

  test('C06 만료·타인 사용은 정보 없이 현장으로 돌아간다', async t => {
    const { main, click, moves } = await open(t, 'C06')
    assert.deepEqual(await main.locator('h1').allTextContents(), ['Tap again.'])
    assert.match(await main.innerText(), /NFC mark/)
    assert.doesNotMatch(await main.innerText(), /@|clips|sticker|printer|checked in/i)
    await click('스테이션으로 복귀')
    await moves('K01')
  })

  test('C06 현장 무반응은 위치·설정·데스크를 안내한다', async t => {
    const { p, click, moves, output } = await open(t, 'C06')
    assert.ok(await p.getByText('스테이션으로 복귀').isVisible())
    await click('스테이션으로 복귀')
    await click('반응 없음')
    assert.match(await output.innerText(), /Unlock.*NFC mark.*NFC settings.*front desk/)
    await moves('K01')
    await click('새로 태깅')
    await moves('K01', 'C03')
  })

  for (const id of ['C07', 'C08']) {
    test(id + ' 출력 장애는 같은 데스크 안내를 유지한다', async t => {
      const { p, main, moves } = await open(t, id)
      await p.clock.fastForward(60000)
      await moves()
      assert.equal(await main.innerText(), 'Please ask the front desk for help.\n!')
      await p.reload()
      await moves()
      assert.equal(await main.locator('h1').innerText(), 'Please ask the front desk for help.')
    })

    test(id + ' 좁은 화면에서 두 배 확대해도 안내가 넘치지 않는다', async t => {
      const { p } = await open(t, id)
      await p.evaluate(() => { document.documentElement.style.zoom = 2 })
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320)
    })

    test(id + ' 직원 확인 없이 새 태그로만 재출력한다', async t => {
      const { p, click, moves, output } = await open(t, id)
      assert.deepEqual(await p.locator('#actions button').allTextContents(), ['스테이션으로 복귀'])
      await click('스테이션으로 복귀')
      await moves('K01')
      await click('새로 태깅')
      await moves('K01', 'C03')
      assert.match(await output.innerText(), /기존 발급.*같은 무늬.*과거 영상 유지/)
    })
  }

  test('C06–C08 초크 그림과 안내에는 화면 버튼이 없다', async t => {
    const { p, main } = await open(t, 'C06')
    for (const id of ['C06', 'C07', 'C08']) {
      assert.ok(await p.getByRole('link', { name: new RegExp(id) }).isVisible())
      await p.getByRole('link', { name: new RegExp(id) }).click()
      await main.locator('#' + id).waitFor()
      assert.match(await main.locator('figure').evaluate(el => getComputedStyle(el).backgroundImage),
        id === 'C06' ? /nfc-prototype\/hold\.svg/ : /nfc-chalk\.webp/)
      assert.equal(await main.locator('button, a, input').count(), 0)
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
  })
})
