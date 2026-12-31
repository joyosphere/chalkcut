import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chromium, webkit } from 'playwright'

const browser = await (process.env.WEBKIT ? webkit : chromium).launch()
after(() => browser.close())
function scenario(unit, name, run) {
  test(name, { timeout: 30000 }, async t => {
    const p = await browser.newPage({ viewport: { width: 320, height: 568 } })
    t.after(() => p.close())
    await p.context().route('**/*', r => {
      const url = new URL(r.request().url())
      if (url.protocol === 'blob:') return r.continue()
      return url.origin === 'http://127.0.0.1' ? r.fulfill({ path: '.' + url.pathname }) : r.abort()
    })
    await p.goto('http://127.0.0.1/docs/design-audit/nfc-prototype/demo/index.html#' + unit)
    p.setDefaultTimeout(2500)
    const f = p.frameLocator('#live')
    const press = name => f.getByRole('button', { name, exact: true }).click()
    const mock = async name => { await f.locator('summary').click(); await press(name) }
    await run(p, f, press, mock)
  })
}
scenario('K01', '19 units · narrow viewport and scenario reset', async (p, f) => {
  assert.equal(await p.locator('#live').count(), 1)
  for (const id of 'H01 H02 H03 P01 K01 C01 C02 C03 C04 C05 C06 C07 C08 L01 L02 L03 L04 L05 S01'.split(' ')) {
    await p.locator('select').selectOption(id)
    const match = f.locator('#' + id + ', #step-' + id + ', summary span').filter({ visible: true })
    await match.first().waitFor()
    assert.ok(await match.first().evaluate((el, id) => el.id.endsWith(id) || el.textContent.startsWith(id), id), id)
    assert.equal(await p.locator('body').evaluate(el => el.scrollWidth), 320, id)
    assert.equal(await f.locator('html').evaluate(el => el.scrollWidth <= innerWidth), true, id)
  }
})
scenario('H01', 'Q1 · compare the current screen without restarting it', async (p, f, press) => {
  assert.ok(await p.locator('#compare').isVisible())
  await press('Sign in with Google')
  await p.locator('#compare').click()
  await assert.doesNotReject(p.frameLocator('#audit').locator('#member:target').waitFor())
  await p.locator('#compare').click()
  assert.ok(await f.getByText('Welcome back.').isVisible())
})
async function arrive(p, id) {
  const step = p.frameLocator('#live').locator('#' + id + ', #step-' + id + ', summary span:text-is("' + id + '")' +
    (id === 'H03' ? ', [value=logout]' : ''))
  await assert.doesNotReject(step.waitFor(), '도착: ' + id)
  await p.locator('#live:not([inert])').waitFor()
}
const tag = '태그 · 로그인 상태'
scenario('K01', 'F1 · output, label, explicit library', async (p, f, press) => {
  await press(tag); await arrive(p, 'C03')
  await press('다시 태그')
  assert.match(await f.locator('#status').innerText(), /접수 1건/)
  await press('출력 확인'); await arrive(p, 'S01')
  assert.match(await f.locator('main span').textContent(), /@example\.com$/)
  await f.locator('#confirm').click(); await arrive(p, 'C04')
  assert.ok(await f.getByText('Stick it on your back before you climb.').isVisible())
  await press('View clips'); await arrive(p, 'L01')
})
scenario('K01', 'F2 · sign-in retry consumes first tap', async (p, f, press) => {
  await press('태그 · 로그인 필요'); await arrive(p, 'C01')
  for (const name of ['Sign in with Google', '취소', 'Continue with Google', '인증 실패', 'Try again with Google', '로그인 성공']) await press(name)
  assert.equal(await f.locator('#instruction').innerText(), 'Tap again.')
  assert.match(await f.locator('#status').innerText(), /접수 0건/)
  await press('K01 표식 보기'); await arrive(p, 'K01')
  await press(tag); await arrive(p, 'C03')
})
scenario('P01', 'F3 · poster first tap', async (p, f, press) => {
  await press('QR · 사전 로그인'); await arrive(p, 'H01')
  await press('Sign in with Google'); await arrive(p, 'C02')
  assert.equal(await f.locator('#instruction').innerText(), 'Tap here.')
  assert.match(await f.locator('#status').innerText(), /접수 0건/)
})
scenario('H01', 'F3 · home, account and library return', async (p, f, press, mock) => {
  await press('Sign in with Google'); await arrive(p, 'H02')
  assert.ok(await f.getByText('No clips available right now.').isVisible())
  await press('Account'); await arrive(p, 'H03')
  await press('Sign out'); await arrive(p, 'H01')
  await press('Sign in with Google'); await press('View clips'); await arrive(p, 'L02')
  await mock('Session expired'); await arrive(p, 'H01')
  await press('Sign in with Google'); await arrive(p, 'L02')
})
scenario('P01', 'F4 · replay then close by keyboard', async (p, f, press) => {
  await press('QR · 내 영상 보기'); await arrive(p, 'L02')
  await f.locator('#c7').focus()
  const scroll = () => f.locator('#feed').evaluate(el => el.scrollTop)
  const top = await scroll()
  await p.keyboard.press('Enter'); await arrive(p, 'L03')
  const video = f.locator('video')
  await video.evaluate(async v => {
    if (!v.readyState) await new Promise(done => v.addEventListener('loadedmetadata', done, { once: true }))
    await new Promise(done => { v.addEventListener('ended', done, { once: true }); v.currentTime = v.duration - .2 })
  })
  assert.ok(await video.isVisible() && await video.evaluate(v => v.ended))
  await press('Play')
  assert.ok(await video.evaluate(v => !v.paused && v.currentTime < 2))
  await f.locator('#close').press('Enter')
  assert.ok(top > 0 && await scroll() === top && await f.locator('#c7:focus').isVisible())
})
scenario('H02', 'F4 · partial retry and valid selection on cancel', async (p, f, press, mock) => {
  await press('View clips'); await arrive(p, 'L02')
  await press('Select')
  for (const i of [0, 1, 3, 4]) await f.locator('#c' + i).click()
  await mock('Partial failure'); await press('Download')
  assert.ok(await f.getByText('Some clips couldn’t be prepared.').isVisible())
  await mock('Revoke'); await press('Retry failed clips')
  assert.equal(await f.locator('#attempt').textContent(), '19:33')
  await press('Open share menu')
  assert.equal(await f.locator('#payload').textContent(), '19:36, 19:35, 19:33')
  await mock('Expire one'); await f.locator('#cancel').press('Enter'); await arrive(p, 'L04')
  assert.equal(await f.locator('#count').innerText(), '2 selected')
  assert.ok(await f.locator('#download:focus').isVisible())
  await press('Download'); await press('Open share menu'); await mock('Expire all'); await press('Cancel'); await arrive(p, 'L01')
})
scenario('K01', 'F5 · no response, expired and unsent', async (p, f, press) => {
  await press('태그 무반응')
  assert.ok(await f.locator('#help:focus').isVisible())
  assert.ok(await p.locator('#expired').isVisible())
  await p.locator('#expired').click(); await arrive(p, 'C06')
  await press('스테이션으로 복귀'); await press(tag); await press('미전송'); await arrive(p, 'C07')
  assert.equal(await f.locator('main h1').innerText(), 'Please ask the front desk for help.')
  await press('스테이션으로 복귀'); await arrive(p, 'K01')
  await press(tag); await arrive(p, 'C03')
  assert.match(await p.locator('output').innerText(), /같은 무늬/)
})
for (const path of ['printed', 'failed', 'expired', 'login']) scenario('C03', 'F5 · same pattern: ' + path, async (p, f, press) => {
  const printed = path !== 'failed'
  const marker = () => f.locator('main svg path').getAttribute('d')
  let original
  if (printed) {
    await press('출력 확인'); await arrive(p, 'S01')
    await f.locator('#length').click()
    original = await marker()
    await f.locator('#confirm').click(); await arrive(p, 'C04')
    await f.locator('#hasClips').check()
    if (path !== 'printed') {
      assert.ok(await f.getByText('완료 주소 다시 열기').isVisible())
      await press('완료 주소 다시 열기'); await arrive(p, 'C05')
      assert.ok(await f.locator('input').isChecked())
    }
  } else {
    await press('결과 불명'); await arrive(p, 'C08')
    assert.equal(await f.locator('main h1').innerText(), 'Please ask the front desk for help.')
  }
  await press(path === 'printed' ? '다시 태그' : '스테이션으로 복귀')
  assert.equal(new URL(p.url()).hash, '#K01')
  await arrive(p, 'K01')
  if (path === 'expired') { await p.locator('#expired').click(); await press('스테이션으로 복귀') }
  if (path === 'login') {
    for (const name of ['태그 · 로그인 필요', 'Sign in with Google', '로그인 성공', 'K01 표식 보기']) await press(name)
  }
  await press(tag); await arrive(p, 'C03')
  assert.match(await p.locator('output').innerText(), /같은 무늬.*C03/)
  await press('다시 태그')
  assert.match(await f.locator('#status').innerText(), /접수 1건/)
  await press('출력 확인'); await arrive(p, 'S01')
  if (printed) {
    assert.equal(await marker(), original)
    assert.equal(await f.locator('main span').textContent(), 'seongsu.climber@example.com')
  }
  await f.locator('#confirm').click()
  await press('View clips'); await arrive(p, printed ? 'L02' : 'L01')
})
for (const length of ['long', 'short']) scenario('S01', 'C04 · match label: ' + length, async (p, f) => {
  if (length === 'short') await f.locator('#length').click()
  const email = await f.locator('main span').textContent()
  await f.locator('#confirm').click(); await arrive(p, 'C04')
  assert.ok(await f.getByText(email, { exact: true }).isVisible())
  assert.deepEqual(await f.locator('main button:visible').allInnerTexts(), ['View clips'])
})
scenario('S01', 'S01 · open a separate 100 mm synthetic print sample', async p => {
  const link = p.getByRole('link', { name: '100 mm 견본' })
  assert.ok(await link.isVisible())
  const [sheet] = await Promise.all([p.waitForEvent('popup'), link.click()])
  await sheet.emulateMedia({ media: 'print' })
  const box = await sheet.locator('main').boundingBox()
  assert.deepEqual([box.width, box.height].map(px => Math.round(px * 25.4 / 96)), [100, 100])
  assert.match(await sheet.locator('main span').textContent(), /@example\.com$/)
})
scenario('K01', 'T3 · visible keyboard position and mobile safe areas', async p => {
  assert.match(await p.locator('meta[name=viewport]').getAttribute('content'), /viewport-fit=cover/)
  if (browser.browserType() === chromium) {
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 28, bottom: 20, left: 7, right: 9 } })
    assert.deepEqual(await p.locator('nav').boundingBox(), { x: 7, y: 28, width: 304, height: 44 })
    assert.deepEqual(await p.locator('#live').boundingBox(), { x: 7, y: 72, width: 304, height: 476 })
  }
  await p.keyboard.press('Tab')
  assert.notEqual(await p.locator('select:focus-visible').evaluate(el => getComputedStyle(el).boxShadow), 'none')
})
scenario('K01', 'F1 · no input before the completion screen is connected', async p => {
  const image = Promise.withResolvers()
  await p.route('**/look-2.webp', image.resolve)
  await p.selectOption('select', 'C04')
  const pending = await image.promise
  assert.ok(await p.locator('#live').evaluate(el => el.inert))
  await pending.fallback(); await p.locator('#live:not([inert])').waitFor()
})
