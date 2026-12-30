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

  test('C05 분실·훼손은 직원 확인과 새 태그가 필요하다', async t => {
    const { click, moves, output, p } = await open(t, 'C05')
    assert.ok(await p.getByText('분실·훼손 신고').isVisible())
    await click('분실·훼손 신고')
    await moves()
    await click('직원: 재발급 확인 및 안내')
    await moves('K01')
    await click('새로 태깅')
    await moves('K01', 'C03')
    assert.match(await output.innerText(), /이전 발급 종료.*새 무늬.*과거 영상 유지/)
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

  test('C07 미전송은 복구와 직원 안내 전까지 만료를 유지한다', async t => {
    const { main, output, click, moves } = await open(t, 'C07')
    assert.deepEqual(await main.locator('h1').allTextContents(), ['Ask the front desk.'])
    assert.equal(await main.locator('p').innerText(), 'Your sticker wasn’t sent to the printer. Wait for staff to tell you when to tap again.')
    assert.match(await output.innerText(), /이전 작업 만료/)
    await click('재태깅')
    await click('프린터 복구')
    await moves()
    await click('직원: 미전송 확인 및 새 태깅 안내')
    await moves('K01')
    await click('새로 태깅')
    await moves('K01', 'C03')
  })

  test('C08 불명은 자동 재전송·완료 없이 확인을 기다린다', async t => {
    const { p, main, moves, click, output } = await open(t, 'C08')
    await p.clock.fastForward(60000)
    await moves()
    assert.deepEqual(await main.locator('h1').allTextContents(), ['Check the printer.'])
    assert.equal(await main.locator('p').innerText(), 'Ask the front desk to check if your sticker printed. Don’t tap again yet.')
    await click('재태깅')
    await moves()
    assert.match(await output.innerText(), /귀속 보류/)
    await p.reload()
    await moves()
    assert.equal(await main.locator('h1').innerText(), 'Check the printer.')
  })

  test('C08 본인 출력 확인은 기존 작업으로 복귀한다', async t => {
    const { p, click, moves, output } = await open(t, 'C08')
    assert.ok(await p.getByText('직원: 본인 라벨 출력 확인').isVisible())
    await click('직원: 본인 라벨 출력 확인')
    await moves('C04')
    assert.match(await output.innerText(), /기존 작업.*You’re checked in.*Stick it on your back before you climb.*View clips/)
  })

  test('C08 실패해도 재발급 안내 뒤 새 태깅을 거친다', async t => {
    const { p, click, moves } = await open(t, 'C08')
    assert.ok(await p.getByText('직원: 출력 실패 확인').isVisible())
    await click('직원: 출력 실패 확인')
    await moves()
    await click('직원: 재발급 확인 및 안내')
    await moves('K01')
    await click('새로 태깅')
    await moves('K01', 'C03')
  })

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
