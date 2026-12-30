import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chromium } from 'playwright'

const browser = await chromium.launch()
after(() => browser.close())
const base = process.env.HOME_PORT ? 'http://127.0.0.1:' + Number(process.env.HOME_PORT) + '/docs/design-audit/nfc-prototype/home/' : import.meta.url

async function open(t, unit = 'H01') {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 } })
  t.after(() => page.close())
  await page.addInitScript(() => {
    window.moves = []
    addEventListener('nfc:go', e => moves.push(e.detail.unit))
    addEventListener('beforeprint', () => moves.push('print'))
  })
  await page.goto(new URL('index.html#' + unit, base).href)
  const main = page.locator('main')
  const set = async (name, value) => {
    if (!await page.locator('details[open]').count()) await page.locator('summary').click()
    await page.getByRole('combobox', { name, exact: true }).selectOption(value)
  }
  return { page, main, set, moves: () => page.evaluate(() => moves),
    click: name => main.getByRole('button', { name, exact: true }).click() }
}

const routes = [['home', 'H02'], ['poster', 'C02'], ['clips', 'L02']]
for (const [from, target] of routes) {
  test('H01 ' + from + ' → ' + target + ' · 로그인만으로 출력하지 않는다', async t => {
    const { page, main, set, click, moves } = await open(t)
    assert.ok(await main.getByText('Sign in with Google').isVisible())
    if (from !== 'home') await set('진입', from)
    await click('Sign in with Google')
    assert.deepEqual(await moves(), from === 'home' ? [] : [target])
    if (from === 'home') assert.match(await main.innerText(), /Welcome back\./)
    else assert.match(await page.locator('summary').innerText(), from === 'poster' ? /C02.*Tap here\./ : /L02.*\/clips/)
  })
}

for (const [outcome, message, retry] of [
  ['cancel', 'Sign-in canceled.', 'Continue with Google'],
  ['fail', 'We couldn’t sign you in.', 'Try again with Google'],
]) {
  test('H01 ' + outcome + ' · 세 진입점의 재시도 목적지를 유지한다', async t => {
    for (const [from, target] of routes) {
      const { main, set, click, moves } = await open(t)
      await set('진입', from)
      await set('로그인', outcome)
      await click('Sign in with Google')
      assert.ok(await main.getByText(message, { exact: true }).isVisible(), message)
      assert.deepEqual(await moves(), [])
      await set('로그인', 'ok')
      await click(retry)
      assert.deepEqual(await moves(), from === 'home' ? [] : [target])
      if (from === 'home') assert.match(await main.innerText(), /Welcome back\./)
    }
  })
}

test('H02 · 방문했지만 영상이 없으면 기한이나 이유 없이 안내한다', async t => {
  const { main } = await open(t, 'H02')
  assert.equal((await main.innerText()).replace(/\s+/g, ' '),
    'Account Welcome back. View clips Last visit The Climb Seongsu No clips available right now.')
})

test('H02 · 첫 이용과 최근 영상을 구분하고 새 조회가 비면 L01로 간다', async t => {
  const { main, set, click, moves } = await open(t, 'H02')
  assert.ok(await main.getByText('View clips').isVisible())
  await set('회원', 'first')
  assert.match(await main.innerText(), /first climb/)
  assert.doesNotMatch(await main.innerText(), /Last visit|No clips|0:12/)
  await set('회원', 'ready')
  assert.match(await main.innerText(), /0:12/)
  await set('새 조회', 'empty')
  await click('View clips')
  assert.deepEqual(await moves(), ['L01'])
})

test('H02 · 조회 중과 실패를 빈 상태로 보이지 않고 재시도한다', async t => {
  const { main, set, click, moves } = await open(t, 'H02')
  assert.ok(await main.getByText('View clips').isVisible())
  for (const [state, pattern] of [['loading', /Loading/], ['fail', /couldn’t load/]]) {
    assert.equal(await main.page().locator('select[name=member] option[value=' + state + ']').count(), 1)
    await set('회원', state)
    assert.match(await main.innerText(), pattern)
    assert.doesNotMatch(await main.innerText(), /No clips/)
  }
  await set('회원', 'empty')
  await set('새 조회', 'loading')
  await click('View clips')
  assert.match(await main.innerText(), /Loading/)
  assert.doesNotMatch(await main.innerText(), /No clips/)
  await set('새 조회', 'fail')
  assert.match(await main.innerText(), /couldn’t load/)
  assert.doesNotMatch(await main.innerText(), /No clips/)
  await set('새 조회', 'ready')
  assert.deepEqual(await moves(), [])
  await click('Retry')
  assert.deepEqual(await moves(), ['L02'])
})

test('H03 · 현재 기기만 가리고 실패 후 다시 로그아웃한다', async t => {
  const { main, set, click, page } = await open(t, 'H03')
  assert.ok(await main.getByText('Sign out', { exact: true }).isVisible())
  assert.match(await page.locator('summary').innerText(), /준비 파일 1/)
  await page.locator('summary').click()
  assert.equal(await page.locator('details[open]').count(), 1)
  const other = await open(t, 'H02')
  await set('로그아웃', 'fail')
  await click('Sign out')
  await page.keyboard.press('Escape')
  assert.match(await main.innerText(), /Sign-out not confirmed\./)
  assert.doesNotMatch(await main.innerText(), /Welcome|Seongsu|0:12|Sign in/)
  assert.match(await page.locator('summary').innerText(), /준비 파일 0/)
  await set('로그아웃', 'ok')
  await click('Retry sign out')
  assert.ok(await main.getByText('Sign in with Google').isVisible())
  assert.ok(await other.main.getByText('Account').isVisible())
})

test('H02 → H03 · 키보드로 계정을 열고 닫으면 초점이 돌아온다', async t => {
  const { page, main } = await open(t, 'H02')
  await page.keyboard.press('Tab')
  assert.equal(await page.locator(':focus').innerText(), 'Account')
  assert.equal(await page.locator(':focus').evaluate(el => getComputedStyle(el).textDecorationLine), 'underline')
  await page.keyboard.press('Enter')
  assert.ok(await main.getByText('Sign out', { exact: true }).isVisible())
  await page.keyboard.press('Escape')
  assert.equal(await page.locator(':focus').innerText(), 'Account')
})

test('H01 · 영상함 직행도 새 조회가 비면 L01로 간다', async t => {
  const { set, click, moves } = await open(t)
  await set('진입', 'clips')
  await set('새 조회', 'empty')
  await click('Sign in with Google')
  assert.deepEqual(await moves(), ['L01'])
})

test('H01 · 좁은 화면에서 확대해도 두 배치를 비교할 수 있다', async t => {
  const { page, main, set } = await open(t)
  await page.evaluate(() => document.documentElement.style.fontSize = '200%')
  const photoFirst = () => main.evaluate(el => el.querySelector('.photo').offsetTop < el.querySelector('button').offsetTop)
  assert.ok(await photoFirst())
  await set('배치', 'B')
  assert.ok(!await photoFirst())
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 844, height: 390 })
  assert.equal(await page.evaluate(() => document.body.clientWidth), 844)
})
