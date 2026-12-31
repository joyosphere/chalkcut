import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { startCheckinServer } from './support/checkin-vite.ts'

const path = '/api/nfc/print-guidance?jobId=01999e23-bdeb-7000-8000-000000000001'
const email = 'seongsu.climber.weekend.bouldering.team.2026@example.invalid'
const printed = { status: 'printed', email }
const help = 'Please ask the front desk for help.'

for (const engine of [chromium, webkit]) test(`${engine.name()} mobile print guidance`, async t => {
  const { origin } = await startCheckinServer(t, { plugins: [{
    name: 'guidance-entry', enforce: 'pre',
    transform(_, id) {
      if (id.endsWith('/web/src/main.ts')) return `
        import { mountPrintGuidance } from '../../checkin/src/features/print-guidance/view.tsx'
        const show = path => mountPrintGuidance(document.body, path, state => document.title = String(state))
        let dispose = show('${path}')
        window.remount = path => { dispose(); dispose = show(path) }
      `
    },
  }] })
  const browser = await engine.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(4000)
  const calls: string[] = []
  const heading = () => page.locator('h1').textContent({ timeout: 1500 }).catch(() => null)
  const clips = page.getByRole('link', { name: 'View clips' })
  const text = async () => (await page.locator('body').allInnerTexts())[0]
  let status = 200
  let reply: unknown
  async function open(result: unknown, code = 200) {
    status = code
    reply = result
    await page.goto(origin)
  }
  await page.route('**/api/**', route => {
    calls.push(`${route.request().method()} ${route.request().url()}`)
    return reply === null ? route.abort() : route.fulfill({ status, json: reply })
  })

  await t.test('pending shows the printer without member details', async () => {
    await open({ status: 'pending' })
    assert.equal(await heading(), 'Printing your sticker…')
    assert.equal(await clips.count(), 0)
    assert.ok(!(await text()).includes('@'))
    assert.equal(await page.locator('header').textContent(), 'The Climb Seongsu')
    assert.ok(await page.locator('figure').isVisible())
  })
  await t.test('reload and pending poll never reissue or renew', async () => {
    calls.length = 0
    await page.reload()
    assert.equal(await heading(), 'Printing your sticker…')
    reply = printed
    await page.locator('strong').waitFor()
    assert.deepEqual(calls, Array(2).fill(`GET ${origin}${path}`))
  })

  await t.test('only printed reveals the matching email and a manual clips link', async () => {
    await open(printed)
    assert.equal(await heading(), 'You’re checked in.')
    assert.match(await text(), /Stick it on your back before you climb\./)
    assert.match(await text(), /Before you put it on, check that the email on your sticker matches the one below\./)
    assert.equal(await page.locator('strong').textContent(), email)
    assert.equal(await page.title(), 'printed')
    assert.equal(await page.locator('a,button').count(), 1)
    assert.ok(await clips.evaluate(el => el.getBoundingClientRect().height >= 66 && getComputedStyle(el).backgroundColor === 'rgb(212, 255, 39)'))
    await page.setViewportSize({ width: 320, height: 568 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.equal(page.url(), `${origin}/`)
    await page.route('**/clips', route => route.fulfill({ body: 'Clips' }))
    await clips.click()
    await page.waitForURL(`${origin}/clips`)
  })

  for (const [name, result, code] of [
    ['unsent', { status: 'unsent' }, 200], ['unknown', { status: 'unknown' }, 200],
    ['missing email', { status: 'printed' }, 200], ['unverified', { ...printed, email: 'a@sample.invalid' }, 200],
    ['server error', printed, 500], ['lost response', null, 200],
  ] as const) await t.test(`${name} shows only desk help`, async () => {
    await open(result, code)
    assert.equal(await heading(), help)
    assert.ok(!(await text()).includes('@'))
    assert.equal(await clips.count(), 0)
    assert.equal(await page.locator('figure').textContent(), '!')
  })

  const remount = (next: string) => page.evaluate(p => Reflect.get(window, 'remount')(p), next)
  async function openPrinted() {
    await open(printed)
    await page.locator('strong').waitFor()
    calls.length = 0
  }
  const event = (name: string) => page.evaluate(n => window.dispatchEvent(new Event(n)), name)
  for (const code of [401, 404]) await t.test(`return clears details and reports ${code}`, async () => {
    await openPrinted()
    await event(code === 401 ? 'blur' : 'pagehide')
    const hidden = await text()
    status = code
    await event(code === 401 ? 'focus' : 'pageshow')
    await page.waitForFunction(n => document.title === String(n), code, { timeout: 1000 }).catch(() => null)
    assert.deepEqual([hidden, await text(), await page.title()], ['', '', String(code)])
    assert.deepEqual(calls, [`GET ${origin}${path}`])
  })

  await t.test('rejects other locations before fetching', async () => {
    await openPrinted()
    for (const next of ['/api/session', `${path}&extra=1`, `//example.invalid${path}`]) {
      await remount(next)
      assert.equal(await heading(), help)
    }
    assert.deepEqual(calls, [])
  })

  await t.test('sign-out clears the email and stops re-entry', async () => {
    await openPrinted()
    await page.evaluate(() => new BroadcastChannel('chalkcut-sign-out').postMessage({ to: 'logout' }))
    await page.waitForFunction(() => document.title === 'account-change', null, { timeout: 1000 }).catch(() => null)
    assert.equal(await page.title(), 'account-change')
    await event('focus')
    assert.equal(await text(), '')
  })

  await t.test('a delayed completion cannot replace the next job', async () => {
    await open({ status: 'unknown' })
    assert.equal(await heading(), help)
    await page.evaluate(() => {
      const read = Response.prototype.json
      Response.prototype.json = async function () {
        Response.prototype.json = read
        const value = await read.call(this)
        await new Promise(resolve => Reflect.set(window, 'release', resolve))
        return value
      }
    })
    reply = printed
    await remount(path)
    await page.waitForFunction(() => 'release' in window)
    reply = { status: 'unsent' }
    await remount(`${path.slice(0, -1)}2`)
    assert.equal(await heading(), help)
    await page.evaluate(() => Reflect.get(window, 'release')())
    assert.equal(await heading(), help)
    assert.ok(!(await text()).includes('@'))
  })
})
