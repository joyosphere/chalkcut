import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { startCheckinServer } from './support/checkin-vite.ts'

const printing = 'Printing your sticker…'
const complete = 'You’re checked in.'
const job = '/api/nfc/print-guidance?jobId=01999e23-bdeb-7000-8000-000000000001'
const reprint = '/api/nfc/print-guidance?jobId=01999e23-bdeb-7000-8000-000000000002'
const printed = { status: 'printed', email: 'member@example.invalid' }

for (const engine of [chromium, webkit]) test(`${engine.name()} print transition`, async t => {
  const { origin } = await startCheckinServer(t)
  const browser = await engine.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ isMobile: true, viewport: { width: 390, height: 844 } })
  await page.clock.install({ time: 100_000 })
  await page.clock.pauseAt(110_000)
  await page.addInitScript(paths => {
    // Playwright's clock omits navigation entries. Model a fresh NFC navigation.
    Object.defineProperty(performance, 'getEntriesByType', { value: (type: string) => type === 'navigation' ? [{ type: 'navigate' }] : [] })
    // The document timeline runs independently of the clock. Step real animations by hand.
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      animation.pause()
      return animation
    }
    const calls: string[] = []
    Reflect.set(window, 'calls', calls)
    window.fetch = (url, init) => new Promise(resolve => {
      calls.push(url === '/api/nfc/issue' && init?.method === 'POST' ? 'issue'
        : paths.includes(String(url)) && !init?.method ? 'lookup' : 'unexpected')
      Reflect.set(window, 'respond', resolve)
    })
  }, [job, reprint])
  const calls = () => page.evaluate(() => Reflect.get(window, 'calls'))
  const logout = () => page.context().addCookies([{ name: 'chalkcut-home-sign-out', value: '1', url: origin }])
  const heading = () => page.evaluate(() => document.querySelector('h1')?.textContent)
  const fades = () => page.evaluate(() => document.getAnimations().map(animation => {
    const effect = animation.effect as KeyframeEffect
    return [effect.getTiming().duration, ...effect.getKeyframes().map(frame => Number(frame.opacity))]
  }))
  const finish = () => page.evaluate(async () => {
    const [fade] = document.getAnimations()
    fade.finish()
    await fade.finished
  })
  const reply = (body: object, status = 200, location = '') => page.evaluate(args => {
    Reflect.get(window, 'respond')(new Response(JSON.stringify(args.body), {
      status: args.status, headers: { Location: args.location },
    }))
  }, { body, status, location })
  async function tap(delay = 0, path = job) {
    await page.goto(`${origin}/?entrance=nfc#${randomBytes(32).toString('hex')}`).catch(() => assert.fail('tap failed'))
    assert.equal(await heading(), printing)
    if (delay) await page.clock.runFor(delay)
    await reply({}, 201, path)
    assert.deepEqual(await calls(), ['issue', 'lookup'])
  }

  await t.test('fast success counts issue time and waits until 2000 ms without another request', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await tap(650)
    await reply(printed)
    await page.clock.runFor(1349)
    assert.equal(await heading(), printing)
    assert.equal(await page.locator('strong,a').count(), 0)
    assert.ok(!await page.evaluate(() => history.state.printed))
    await page.clock.runFor(1)
    assert.equal(await heading(), complete)
    assert.deepEqual(await fades(), [])
    assert.deepEqual(await calls(), ['issue', 'lookup'])
  })

  await t.test('a new tap for a reprint starts its own 2000 ms and issues only once', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await tap()
    await reply(printed)
    await page.clock.runFor(2000)
    assert.equal(await heading(), complete)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await tap(0, reprint)
    await reply(printed)
    await page.clock.runFor(1999)
    assert.equal(await heading(), printing)
    assert.deepEqual(await fades(), [])
    await page.clock.runFor(1)
    assert.deepEqual(await fades(), [[175, 1, 0]])
    await finish()
    assert.equal(await heading(), complete)
    await finish()
    assert.ok(await page.evaluate(path => history.state?.path === path && history.state.printed, reprint))
    await page.clock.runFor(3000)
    assert.deepEqual(await calls(), ['issue', 'lookup'])
  })

  for (const event of ['pagehide', 'account change', 'logout cookie']) await t.test(
    `${event} drops a queued success`, async sub => {
      await tap()
      await reply(printed)
      await page.clock.runFor(1999)
      assert.equal(await heading(), printing)
      if (event === 'pagehide') await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')))
      else if (event === 'account change') {
        await page.evaluate(() => new BroadcastChannel('chalkcut-sign-out').postMessage({ to: 'logout' }))
        await page.getByText('Tap again.').waitFor()
      } else {
        sub.after(() => page.context().clearCookies())
        await logout()
      }
      await page.clock.runFor(3000)
      assert.equal(await heading(), event === 'pagehide' ? undefined : 'Tap again.')
      assert.equal(await page.locator('strong,a').count(), 0)
      assert.ok(!await page.evaluate(() => history.state?.printed))
      assert.deepEqual(await calls(), ['issue', 'lookup'])
    })

  await t.test('slow print waits for real success and fades out and in over 350 ms', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await tap()
    await reply({ status: 'pending' })
    await page.clock.runFor(999)
    assert.deepEqual(await calls(), ['issue', 'lookup'])
    await page.clock.runFor(1501)
    assert.equal(await heading(), printing)
    assert.deepEqual(await fades(), [])
    assert.deepEqual(await calls(), ['issue', 'lookup', 'lookup'])
    await reply(printed)
    assert.deepEqual(await fades(), [[175, 1, 0]])
    assert.equal(await heading(), printing)
    await finish()
    assert.deepEqual(await fades(), [[175, 0, 1]])
    assert.equal(await heading(), complete)
    await finish()
    await page.clock.runFor(3000)
    assert.deepEqual(await calls(), ['issue', 'lookup', 'lookup'])
  })

  for (const event of ['blur', 'logout cookie']) await t.test(`${event} during fade cannot reveal a previous member`, async sub => {
    await tap()
    await reply(printed)
    await page.clock.runFor(1999)
    assert.deepEqual(await fades(), [])
    await page.clock.runFor(1)
    assert.deepEqual(await fades(), [[175, 1, 0]])
    if (event === 'logout cookie') {
      sub.after(() => page.context().clearCookies())
      await logout()
    }
    await page.evaluate(async reason => {
      const [fade] = document.getAnimations()
      if (reason === 'blur') {
        dispatchEvent(new Event('blur'))
        dispatchEvent(new Event('focus'))
      }
      if (fade.playState !== 'idle') {
        fade.finish()
        await fade.finished
      }
    }, event)
    assert.equal(await heading(), event === 'blur' ? printing : 'Tap again.')
    assert.equal(await page.locator('strong,a').count(), 0)
    assert.ok(!await page.evaluate(() => history.state?.printed))
    if (event === 'blur') {
      await reply({}, 404)
      assert.equal(await heading(), 'Tap again.')
    }
  })

  for (const status of ['unknown', 'unsent', 'error']) await t.test(`${status} goes straight to desk help`, async () => {
    await tap()
    await reply({ status }, status === 'error' ? 500 : 200)
    assert.equal(await heading(), 'Please ask the front desk for help.')
    assert.deepEqual(await fades(), [])
    assert.deepEqual(await calls(), ['issue', 'lookup'])
  })

  await t.test('return checks ownership again without replaying the initial delay or fade', async () => {
    await tap()
    await reply(printed)
    await page.clock.runFor(100)
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide'))
      dispatchEvent(new PageTransitionEvent('pageshow'))
    })
    assert.equal(await heading(), printing)
    await reply(printed)
    assert.equal(await heading(), complete)
    assert.deepEqual(await fades(), [])
    await page.clock.runFor(3000)
    assert.deepEqual(await calls(), ['issue', 'lookup', 'lookup'])
    await page.reload()
    await reply(printed)
    assert.equal(await heading(), 'Already checked in.')
    assert.deepEqual(await fades(), [])
    assert.deepEqual(await calls(), ['lookup'])
  })
})
