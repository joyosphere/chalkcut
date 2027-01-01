import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { startCheckinServer } from './support/checkin-vite.ts'

const job = '/api/nfc/print-guidance?jobId=01999e23-bdeb-7000-8000-000000000001'
const pending = 'Printing your sticker…', invalid = 'Tap again.', help = 'Please ask the front desk for help.'
const printed = { status: 'printed', email: 'member@example.invalid' }

for (const engine of [chromium, webkit]) test(`${engine.name()} mobile retap`, async t => {
  const { origin } = await startCheckinServer(t)
  const browser = await engine.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  page.setDefaultTimeout(4000)
  const calls: string[] = []
  const entry = '/?entrance=print'
  let raw: string, issue: number, path: string, lookup: number, result: object
  await page.route('**/api/**', route => {
    const req = route.request()
    if (req.url() === origin + '/api/session' && req.method() === 'GET' &&
      [origin + '/', origin + '/?entrance=station'].includes(req.frame().url())) {
      return route.fulfill({ status: 401, headers: { 'X-Sign-In': 'enabled' } })
    }
    if (req.url() === origin + '/api/nfc/issue') {
      calls.push(req.method() === 'POST' && req.postData() === raw && req.headers()['x-checkin-action'] === 'issue'
        && !req.headers().referer ? 'issue' : 'unexpected')
      return issue ? route.fulfill({ status: issue, headers: { Location: path } }) : route.abort()
    }
    calls.push(req.method() === 'GET' && req.url() === origin + path ? 'lookup' : 'unexpected')
    return route.fulfill({ status: lookup, json: result })
  })
  async function tap(status = 201, response: object = printed, code = 200, location = job) {
    calls.length = 0
    raw = randomBytes(32).toString('hex')
    issue = status
    result = response
    lookup = code
    path = location
    await page.goto(origin + '/?entrance=nfc#' + raw).catch(() => assert.fail('tap navigation failed'))
  }
  async function heading(expected: string) {
    await page.getByRole('heading', { name: expected, exact: true }).waitFor({ timeout: 3000 }).catch(() => null)
    assert.equal(await page.locator('h1').first().textContent({ timeout: 500 }).catch(() => null), expected)
    assert.ok(!page.url().includes(raw) && !JSON.stringify(await page.evaluate(() => history.state)).includes(raw))
  }
  for (const status of [201, 200]) await t.test(`issue ${status} restores only the pending job`, async () => {
    await Promise.all([page.waitForResponse(origin + job), tap(status, { status: 'pending' })])
    await heading(pending)
    assert.equal(page.url(), origin + entry)
    await Promise.all([page.waitForResponse(origin + job), page.reload()])
    await heading(pending)
    result = printed
    await heading('You’re checked in.')
    assert.deepEqual(calls, ['issue', 'lookup', 'lookup', 'lookup'])
  })
  await t.test('completed reentry checks ownership and a fresh tap starts another job', async () => {
    await tap()
    await heading('You’re checked in.')
    await page.reload()
    await heading('Already checked in.')
    assert.equal(await page.locator('strong').count(), 0)
    assert.equal(await page.getByText('View clips').getAttribute('href'), '/clips')
    assert.deepEqual(calls, ['issue', 'lookup', 'lookup'])
    await page.goto(origin)
    await page.goBack()
    await heading('Already checked in.')
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    assert.ok(await page.locator('main img').last().evaluate(el => el.clientHeight >= innerHeight * .34))
    assert.ok(await page.locator('h1').evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) * 3 + 1))
    await page.setViewportSize({ width: 390, height: 844 })
    assert.deepEqual(calls, ['issue', 'lookup', 'lookup', 'lookup'])
    await tap(201, printed, 200, job.slice(0, -1) + '2')
    await heading('You’re checked in.')
    assert.deepEqual(calls, ['issue', 'lookup'])
  })
  for (const code of [401, 404]) await t.test(`return with lookup ${code} forgets the former member`, async () => {
    await tap()
    await heading('You’re checked in.')
    lookup = code
    await page.reload()
    await heading(invalid)
    assert.equal(await page.evaluate(() => history.state?.path), undefined)
    assert.equal(await page.locator('strong,a').count(), 0)
    assert.deepEqual(calls, ['issue', 'lookup', 'lookup'])
  })
  await t.test('used or expired tap gives directions without lookup', async () => {
    await tap(409)
    await heading(invalid)
    assert.equal(await page.getByText('Tap detected', { exact: true }).count(), 0)
    assert.match(await page.innerText('main'), /This tap is no longer valid\.\s+NFC\s+Hold your unlocked phone near the station’s NFC mark\./)
    assert.ok(await page.locator('figure img').evaluate(el => el instanceof HTMLImageElement && el.naturalWidth > 0))
    assert.deepEqual(calls, ['issue'])
  })
  await t.test('reload of an unconsumed address never issues', async () => {
    await page.goto(origin)
    calls.length = 0
    await page.evaluate(value => history.replaceState(null, '', '/?entrance=nfc#' + value), raw)
    await page.reload()
    await heading(invalid)
    assert.deepEqual(calls, [])
  })
  for (const code of [0, 500, 201]) await t.test(`issue failure or unsafe location (${code}) stops at desk help`, async () => {
    await tap(code, printed, 200, '//example.invalid' + job)
    await heading(help)
    assert.deepEqual(calls, ['issue'])
  })
  for (const mode of ['fresh tap', 'back', 'poll', 'late issue', 'late lookup', 'late lookup with cookies blocked']) await t.test(`pending logout blocks ${mode}`, async sub => {
    const clips = await context.newPage()
    clips.setDefaultTimeout(4000)
    const logout = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    sub.after(async () => {
      release.resolve()
      logout.resolve()
      await clips.close()
      await context.clearCookies()
    })
    await clips.route('**/api/session', route => route.fulfill({ status: 204 }))
    await clips.route('**/api/clips', route => route.fulfill({ json: { clips: [] }, headers: { Date: new Date().toUTCString() } }))
    await clips.route('**/api/session/logout', async route => {
      await logout.promise
      await route.fulfill({ status: 204 })
    })
    await clips.goto(origin + '/clips')
    const signOut = clips.getByRole('button', { name: 'Sign out', exact: true })
    await signOut.waitFor()
    // A restored document can miss the broadcast. Keep the real logout cookie.
    await clips.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
    if (mode.startsWith('late')) {
      const held = origin + (mode === 'late issue' ? '/api/nfc/issue' : job)
      await page.route(held, async route => { await release.promise; await route.fallback() }, { times: 1 })
      await Promise.all([page.waitForRequest(held), tap()])
      await heading(pending)
    } else if (mode === 'back' || mode === 'poll') {
      await Promise.all([page.waitForResponse(origin + job), tap(201, { status: 'pending' })])
      await heading(pending)
      if (mode === 'back') await page.goto(origin)
      result = printed
    }
    await Promise.all([clips.waitForRequest('**/api/session/logout'), signOut.click()])
    await page.waitForFunction(() => document.cookie.split('; ').includes('chalkcut-home-sign-out=1'))
    if (mode === 'late lookup with cookies blocked') await page.evaluate(() => {
      Object.defineProperty(document, 'cookie', { get() { throw new DOMException('Access denied', 'SecurityError') } })
    })
    if (mode === 'fresh tap') await tap()
    if (mode === 'back') await page.goBack()
    release.resolve()
    await page.getByRole('heading', { name: /Tap again|checked in/ }).waitFor()
    const beforeLogout = mode === 'fresh tap' ? [] : mode === 'late issue' ? ['issue'] : ['issue', 'lookup']
    assert.deepEqual([calls, await page.locator('strong,a').count(), await page.evaluate(() => Boolean(history.state?.path))],
      [beforeLogout, 0, false])
    await heading(invalid)
  })
  for (const event of ['sign-out', 'leave', 'cache', 'timeout']) await t.test(`${event} discards an outstanding issue response`, async () => {
    const expected = event === 'sign-out' ? invalid : help
    if (event === 'timeout') await page.addInitScript(() => {
      const read = window.fetch
      window.fetch = (input, init) => read(input, { ...init, signal: null })
      window.setTimeout = new Proxy(window.setTimeout, { apply(later, target, args) {
        if (args[1] === 35_000) Reflect.set(window, 'expire', args[0])
        return Reflect.apply(later, target, args)
      } })
    })
    const held = Promise.withResolvers<void>(), delivered = Promise.withResolvers<void>()
    await page.route('**/api/nfc/issue', async route => {
      calls.push(route.request().method() === 'POST' ? 'issue' : 'unexpected')
      await held.promise
      await route.fulfill({ status: 201, headers: { Location: job } }).finally(delivered.resolve)
    }, { times: 1 })
    try {
      await Promise.all([page.waitForRequest(origin + '/api/nfc/issue'), tap()])
      await heading(pending)
      if (event === 'leave') {
        await page.goto(origin)
        await page.goBack()
      } else if (event === 'cache') await page.evaluate(() => {
        dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      })
      else if (event === 'timeout') await page.evaluate(() => Reflect.get(window, 'expire')())
      else await page.evaluate(() => new BroadcastChannel('chalkcut-sign-out').postMessage('logout'))
      await heading(expected)
    } finally { held.resolve() }
    await delivered.promise
    await page.reload()
    await heading(expected)
    assert.deepEqual(calls, ['issue'])
  })
  await t.test('anonymous tap goes to station login without the address', async () => {
    await tap(401)
    await page.waitForURL(origin + '/?entrance=station', { timeout: 1500 }).catch(() => null)
    assert.ok(page.url() === origin + '/?entrance=station')
    await heading('Sign in to check in.')
    assert.ok(await page.getByText('Tap detected', { exact: true }).isVisible())
    assert.ok(await page.getByRole('button', { name: 'Sign in with Google', exact: true }).isEnabled())
    assert.deepEqual(calls, ['issue'])
  })
  await t.test('prerendered tap never issues', async () => {
    await page.addInitScript(() => Object.defineProperty(document, 'prerendering', { value: true }))
    await tap()
    await heading(invalid)
    assert.deepEqual(calls, [])
  })
})
