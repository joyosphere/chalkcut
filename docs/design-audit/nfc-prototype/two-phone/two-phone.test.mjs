import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, test } from 'node:test'
import { chromium, devices, webkit } from 'playwright'

const browser = await (process.env.WEBKIT ? webkit : chromium).launch()
after(() => browser.close())
const device = devices[process.env.WEBKIT ? 'iPhone 16 Pro' : 'Pixel 7']
const path = '/docs/design-audit/nfc-prototype/two-phone/index.html'

async function demo(t, origin = 'http://127.0.0.1') {
  const page = await browser.newPage(device)
  t.after(() => page.close())
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push(url.origin)
      return route.abort()
    }
    const file = '.' + url.pathname
    return route.fulfill(existsSync(file) ? { path: file } : { status: 404, body: '' })
  })
  await page.goto(origin + path)
  t.after(() => assert.deepEqual(errors, []))
  const phone = page.frameLocator('iframe')
  const press = name => page.getByRole('button', { name, exact: true }).tap()
  const tap = () => press('Simulate tap')
  const screen = text => assert.doesNotReject(phone.getByText(text, { exact: true }).waitFor(), text)
  const prints = () => page.locator('ol li').allTextContents()
  return { page, phone, press, tap, screen, prints }
}

test('한 번 태그하면 현장 로그인만 열립니다', async t => {
  const { page, phone, tap, screen, prints } = await demo(t)
  assert.equal(await page.getByRole('button', { name: 'Simulate tap' }).count(), 1)
  assert.match(await page.locator('nav').innerText(), /시뮬레이션/)
  await screen('Unlock your phone. Tap here.')
  assert.equal(await page.locator('iframe').count(), 1)
  assert.equal(await phone.locator('aside').count(), 0)
  await tap()
  await screen('Sign in to check in.')
  assert.equal(await phone.getByRole('button').count(), 1)
  assert.deepEqual(await prints(), [])
})

test('로컬 주소에서만 시연을 시작합니다', async t => {
  const { page } = await demo(t, 'https://demo.invalid')
  assert.equal(await page.getByText('로컬에서만 실행할 수 있습니다.').count(), 1)
  assert.equal(await page.locator('button:enabled').count(), 0)
  assert.equal(await page.locator('iframe').count(), 0)
})

async function signIn({ phone, page, tap, press, screen }) {
  await tap()
  await phone.getByRole('button', { name: 'Sign in with Google' }).tap()
  assert.equal(await page.getByRole('button', { name: '로그인 성공' }).count(), 1)
  await press('로그인 성공')
  await screen('Tap again.')
}

test('로그인해도 첫 태그로 출력하지 않습니다', async t => {
  const d = await demo(t)
  await signIn(d)
  assert.deepEqual(await d.prints(), [])
  assert.equal(await d.phone.getByRole('button').count(), 0)
})

test('로그인을 취소한 회원은 다시 시도할 수 있습니다', async t => {
  const { phone, page, tap, press, screen, prints } = await demo(t)
  await tap()
  await phone.locator('#google').tap()
  assert.equal(await page.getByRole('button', { name: '취소' }).count(), 1)
  await press('취소')
  await screen('Sign-in canceled.')
  await phone.getByRole('button', { name: 'Continue with Google' }).tap()
  await press('로그인 성공')
  await screen('Tap again.')
  assert.deepEqual(await prints(), [])
})

const a = 'A · a@example.com · M01', b = 'B · b@example.com · M02'

test('새로 태그해야 한 장이 나오고 새로고침하면 초기화됩니다', async t => {
  const d = await demo(t)
  await signIn(d)
  await d.tap()
  await d.screen('Printing your sticker…')
  assert.deepEqual(await d.prints(), [])
  await d.screen('You’re checked in.')
  await d.screen('Stick it on your back before you climb.')
  await d.screen('a@example.com')
  assert.deepEqual(await d.prints(), [a])
  await d.page.reload()
  await d.screen('Unlock your phone. Tap here.')
  await d.tap()
  await d.screen('Sign in to check in.')
  assert.deepEqual(await d.prints(), [])
})

test('두 휴대폰은 로그인 중에도 서로의 순서를 막지 않습니다', async t => {
  const d = await demo(t)
  await d.tap()
  await d.phone.locator('#google').tap()
  assert.equal(await d.page.getByRole('button', { name: 'B · Android' }).count(), 1)
  await d.press('B · Android')
  await d.screen('Unlock your phone. Tap here.')
  assert.equal(await d.page.getByRole('button', { name: '로그인 성공' }).count(), 0)
  await signIn(d)
  await d.tap()
  await d.screen('b@example.com')
  await d.press('A · iPhone 16 Pro')
  await d.press('로그인 성공')
  await d.screen('Tap again.')
  assert.deepEqual(await d.prints(), [b])
})

test('공동 출력 기록에 A와 B가 순서대로 나오고 A의 무늬가 유지됩니다', async t => {
  const d = await demo(t)
  await signIn(d)
  assert.equal(await d.page.getByRole('button', { name: 'A · iPhone 16 Pro', pressed: true }).count(), 1)
  await d.press('B · Android')
  await signIn(d)
  await d.press('A · iPhone 16 Pro')
  await d.screen('Tap again.')
  await d.tap()
  await d.press('B · Android')
  await d.tap()
  await d.tap()
  await d.screen('b@example.com')
  assert.deepEqual(await d.prints(), [a, b])
  await d.press('A · iPhone 16 Pro')
  await d.screen('a@example.com')
  assert.deepEqual(await d.prints(), [a, b])
  await d.tap()
  await d.screen('a@example.com')
  assert.deepEqual(await d.prints(), [a, b, a])
  assert.equal(await d.page.locator('iframe').count(), 1)
  assert.deepEqual(await d.page.context().cookies(), [])
})

test('완료 화면에서 View clips를 눌러야 빈 영상함이 열립니다', async t => {
  const d = await demo(t)
  await signIn(d)
  await d.tap()
  await d.screen('You’re checked in.')
  assert.deepEqual(await d.phone.getByRole('button').allTextContents(), ['View clips'])
  await d.phone.locator('#clips').tap()
  await d.screen('No clips yet.')
  assert.deepEqual(await d.prints(), [a])
})

test('좁은 화면에서도 선택한 휴대폰을 구분할 수 있습니다', async t => {
  const { page, press } = await demo(t)
  await page.setViewportSize({ width: 320, height: 568 })
  await press('B · Android')
  assert.equal(await page.locator('html').evaluate(el => el.scrollWidth), 320)
  const color = id => page.locator(id).evaluate(el => getComputedStyle(el).color)
  assert.notEqual(await color('#A'), await color('#B'))
})
