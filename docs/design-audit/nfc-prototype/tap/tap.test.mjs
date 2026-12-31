import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chromium, webkit } from 'playwright'

const browser = await chromium.launch()
after(() => browser.close())
async function open(t, unit) {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } })
  t.after(() => page.close())
  page.setDefaultTimeout(2000)
  await page.addInitScript(() => {
    window.targets = []
    window.addEventListener('nfc:go', e => window.targets.push(e.detail.unit))
  })
  await page.goto(new URL('index.html#' + unit, import.meta.url).href)
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const main = () => page.locator('main').allInnerTexts().then(text => text.join(' '))
  const jobs = async n => assert.match(await page.locator('aside').innerText(), new RegExp('접수 ' + n + '건'))
  return { page, click, main, jobs, targets: () => page.evaluate(() => window.targets) }
}

test('C01 취소와 실패 후 같은 화면에서 다시 로그인해도 접수하지 않는다', async t => {
  const { click, main, jobs, targets, page } = await open(t, 'C01')
  assert.match(await main(), /Sign in to check in\./)
  assert.match(await main(), /Already signed in elsewhere\? Sign in here too\./)
  await click('Sign in with Google')
  await click('취소')
  assert.match(await main(), /Sign-in canceled\./)
  await jobs(0)
  await click('Continue with Google')
  await click('인증 실패')
  assert.match(await main(), /We couldn’t sign you in\./)
  assert.doesNotMatch(await main(), /Tap again|Sign-in canceled/)
  await jobs(0)
  await click('Try again with Google')
  await click('로그인 성공')
  await jobs(0)
  assert.match(await main(), /Tap again\./)
  assert.deepEqual(await targets(), [])
  await page.reload()
  assert.match(await main(), /Tap again\./)
  await jobs(0)
})

test('C02 사전 로그인은 첫 태그, 현장 로그인은 재태그를 안내한다', async t => {
  for (const start of ['C02', 'poster', 'C01']) {
    const { click, main, jobs, targets, page } = await open(t, start === 'poster' ? 'C01' : start)
    if (start === 'poster') await click('포스터 사전 로그인')
    if (start === 'C01') { await click('Sign in with Google'); await click('로그인 성공') }
    assert.match(await main(), start !== 'C01' ? /Tap here\./ : /Tap again\./)
    assert.match(await main(), /Hold your unlocked phone near the station’s NFC mark\./)
    assert.match(await main(), /If a notification appears, open it\./)
    await click('K01 표식 보기')
    assert.deepEqual(await targets(), ['K01'])
    assert.match(await page.locator('aside').innerText(), /대역: K01/)
    await jobs(0)
    await click('새 태그')
    assert.deepEqual(await targets(), ['K01'])
    assert.match(await main(), /Printing your sticker…/)
    await jobs(1)
  }
})

test('C03 접수와 재태그, 새로고침은 한 건이며 출력 확인 전에는 완료하지 않는다', async t => {
  const { page, click, main, jobs, targets } = await open(t, 'C03')
  assert.match(await main(), /Printing your sticker…/)
  await click('다시 태그')
  await jobs(1)
  await page.reload()
  await jobs(1)
  assert.doesNotMatch(await main(), /checked in|View clips/)
  assert.equal(await page.locator('main button:visible').count(), 0)
  await click('출력 확인')
  assert.match(await main(), /You’re checked in\./)
  await jobs(1)
  assert.deepEqual(await targets(), ['S01'])
})

test('C04 등에 붙이는 사진과 안내를 보여주고 View clips로만 영상함을 연다', async t => {
  for (const unit of ['L01', 'L02']) {
    const { page, click, main, targets } = await open(t, 'C04')
    assert.match(await main(), /Before you put it on, check that the email on your sticker matches/)
    assert.match(await main(), /seongsu\.climber\.weekend\.bouldering\.team\.2026@example\.com/)
    assert.match(await main(), /Stick it on your back before you climb\./)
    assert.ok(await page.getByRole('img', { name: /sticker.*back/i }).evaluate(img => img.naturalWidth > 0))
    assert.deepEqual(await page.locator('main button:visible').allInnerTexts(), ['View clips'])
    if (unit === 'L02') await page.getByRole('checkbox').check()
    assert.deepEqual(await targets(), [])
    await click('View clips')
    assert.deepEqual(await targets(), [unit])
    assert.match(await page.locator('aside').innerText(), new RegExp('대역: ' + unit))
  }
})

test('C03 미전송과 결과 불명은 완료하지 않고 다른 대역으로 넘긴다', async t => {
  for (const [label, unit] of [['미전송', 'C07'], ['결과 불명', 'C08']]) {
    const { page, main, click, targets } = await open(t, 'C03')
    assert.match(await main(), /Printing your sticker…/)
    await click(label)
    assert.deepEqual(await targets(), [unit])
    await page.reload()
    assert.match(await page.locator('aside').innerText(), new RegExp('대역: ' + unit))
    assert.equal(await page.getByRole('button', { name: /출력 확인|다시 태그|View clips/ }).count(), 0)
  }
})

test('대역에서 로그인 상태로 태그하면 바로 접수하고 완료 후 재태그는 K01에서 시작한다', async t => {
  const { page, main, click, jobs, targets } = await open(t, 'C01')
  assert.equal(await page.getByRole('button', { name: '로그인 상태로 태그' }).count(), 1)
  await click('로그인 상태로 태그')
  assert.match(await main(), /Printing your sticker…/)
  await click('출력 확인')
  await click('다시 태그')
  await jobs(1)
  assert.deepEqual(await targets(), ['S01', 'K01'])
})

test('C04 새로고침은 재출력 없이 C05로 넘긴다', async t => {
  const { page, main, jobs, targets } = await open(t, 'C04')
  assert.match(await main(), /You’re checked in\./)
  await page.reload()
  assert.deepEqual(await targets(), ['C05'])
  await jobs(1)
})

test('해시로 진입해도 암장과 워드마크를 가리지 않는다', async t => {
  const { page } = await open(t, 'C01')
  assert.equal(await page.evaluate(() => scrollY), 0)
})
test('키보드로 출력을 확인하면 다음 탭은 View clips로 이동한다', async t => {
  const { page } = await open(t, 'C03')
  for (const key of ['Tab', 'Enter', 'Tab']) await page.keyboard.press(key)
  assert.equal(await page.evaluate(() => document.activeElement.id), 'clips')
})
test('WebKit에서 200% 확대해도 가로로 넘치지 않는다', async t => {
  const wk = await webkit.launch()
  t.after(() => wk.close())
  for (const unit of ['C01', 'C02', 'C03', 'C04']) {
    const page = await wk.newPage({ viewport: { width: 320, height: 568 } })
    await page.goto(new URL('index.html#' + unit, import.meta.url).href)
    await page.evaluate(() => { document.documentElement.style.zoom = 2 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, unit)
  }
})
