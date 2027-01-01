import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import axe from 'axe-core'
import { chromium, webkit } from 'playwright'
import { startCheckinServer } from '../apps/checkin/test/support/checkin-vite.ts'
import { readEntranceQr } from '../apps/checkin/test/support/entrance-qr.ts'

const checkin = '/gyms/theclimb-seongsu/checkin'
const loginOrder = ['rear/action-3', 'gestures/shot-2', 'rear/action-0', 'gestures/shot-3',
  'rear/action-1', 'gestures/shot-4', 'rear/action-2']
let origin, auth
const entryPlugins = [{ name: 'oidc-test-boundary', configureServer(vite) {
  vite.middlewares.use((req, res, next) => {
    const pathname = req.url?.split('?')[0]
    if (pathname === '/api/session') return res.writeHead(401, { 'X-Sign-In': 'enabled' }).end()
    if (auth && /^\/api\/gyms\/[^/]+\/auth\/google$/.test(pathname)) auth(pathname, res)
    else next()
  })
} }]
before(async t => {
  origin = (await startCheckinServer(t, { plugins: entryPlugins })).origin
})

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  test(`${engine}: first navigation keeps Preact available while another server optimizes`, async t => {
    const sticker = await startCheckinServer(t, { preTransformRequests: false })
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const page = await browser.newPage()
    await page.addInitScript(() => { MediaDevices.prototype.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError') } })
    const preact = /\/preact\.js\?/
    let entry, warmup
    await page.route(preact, async route => {
      try {
        // Populate the disk cache, leaving the browser's original URL untransformed.
        warmup = await route.fetch({ url: `${route.request().url()}&warmup` })
        entry = await startCheckinServer(t, { plugins: entryPlugins })
      } finally {
        await route.continue()
      }
    }, { times: 1 })
    const [response] = await Promise.all([
      page.waitForResponse(preact),
      page.goto(`${sticker.origin}${checkin}/sticker`),
    ])
    assert.equal(warmup.status(), 200)
    assert.equal(response.status(), 200, `preact.js: ${response.status()} ${response.statusText()}`)
    assert.notEqual(entry.cacheDir, sticker.cacheDir)
    await page.getByRole('heading', { name: 'Camera access is off' }).waitFor()
  })

  for (const [path, width, height, order] of [
    ['/?entrance=qr', 800, 1280, ['photo-0', 'photo-1', 'photo-2', 'photo-3']],
    [checkin, 390, 844, loginOrder],
  ]) {
    test(`${engine} ${width}: preserves frame order and pauses for slow images, hidden tabs and reduced motion`, async t => {
      const browser = await browserType.launch()
      t.after(() => browser.close())
      const page = await browser.newPage({ viewport: { width, height } })
      const { promise, resolve } = Promise.withResolvers()
      t.after(resolve)
      const start = Date.now()
      await page.clock.install({ time: start })
      await page.clock.pauseAt(start + 500)
      await page.route('**/frames/**/*.webp', async route => {
        if (route.request().url().endsWith(`${order[1]}.webp`)) await promise
        await route.fulfill({ contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="white"/></svg>' })
      })
      await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
      const frames = page.locator('img[src*="/frames/"]')
      await frames.first().waitFor()
      const current = () => page.locator('img[data-current="true"]').getAttribute('src', { timeout: 3000 })
      assert.deepEqual(await frames.evaluateAll(imgs => imgs.map(img => img.getAttribute('src'))),
        order.map(name => `/checkin/frames/${name}.webp`))
      // Include Preact's post-paint setup so a full interval elapses with the response still blocked.
      await page.clock.runFor(5200)
      assert.ok((await current()).endsWith(`${order[0]}.webp`))
      assert.equal(await frames.first().evaluate(img => getComputedStyle(img).transform), 'none')
      resolve()
      await page.waitForFunction(() => Array.from(document.querySelectorAll('img[src*="/frames/"]')).every(img => img.complete && img.naturalWidth))
      await page.clock.runFor(5000)
      assert.ok((await current()).endsWith(`${order[1]}.webp`))
      assert.equal(await frames.first().evaluate(img => getComputedStyle(img).transitionDuration), '1.15s')
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.clock.runFor(5000)
      assert.ok((await current()).endsWith(`${order[1]}.webp`))
      await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden')
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.clock.runFor((order.length - 1) * 5000)
      assert.ok((await current()).endsWith(`${order[0]}.webp`))
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
      const reducedFrame = await current()
      await page.clock.runFor(10000)
      assert.equal(await current(), reducedFrame)
      assert.equal(await frames.first().evaluate(img => getComputedStyle(img).transitionDuration), '0s')
    })
  }

  async function openLogin(t, path = '/', reducedMotion = 'no-preference') {
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion })
    const start = Date.now()
    await page.clock.install({ time: start })
    await page.clock.pauseAt(start + 500)
    await page.goto(origin + path)
    await page.getByRole('button', { name: 'Sign in with Google' }).waitFor()
    const frames = page.locator('img[src*="/frames/"]')
    await page.clock.runFor(250) // Run Preact's post-paint effects before advancing the interval.
    await frames.evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())))
    const current = () => frames.evaluateAll(imgs => imgs.filter(img => img.dataset.current === 'true').map(img => img.getAttribute('src')))
    return { page, frames, current }
  }

  test(`${engine}: home cycles seven climbs in order inside the monochrome crop`, async t => {
    const { page, frames, current } = await openLogin(t)
    const urls = loginOrder.map(name => `/checkin/frames/${name}.webp`)
    assert.deepEqual(await frames.evaluateAll(imgs => imgs.map(img => img.getAttribute('src'))), urls)
    assert.deepEqual(await frames.first().evaluate(img => {
      const crop = getComputedStyle(img.parentElement)
      return [crop.filter, crop.overflow, crop.borderTopLeftRadius, getComputedStyle(img).objectPosition,
        img.parentElement.getAttribute('aria-hidden'), getComputedStyle(img).opacity]
    }), ['grayscale(1)', 'hidden', '56% 65%', '50% 42%', 'true', '1'])
    assert.deepEqual(await current(), [urls[0]])
    for (const url of [...urls.slice(1), urls[0]]) {
      await page.clock.runFor(5000)
      assert.deepEqual(await current(), [url])
    }
  })

  test(`${engine}: home crossfades while panning and alternating zoom directions`, async t => {
    const { page, frames } = await openLogin(t)
    const sample = () => frames.evaluateAll(imgs => imgs.filter(img => img.dataset.current).flatMap(img =>
      img.getAnimations().filter(a => a.effect.getKeyframes()[0].transform).map(a => {
        a.pause()
        return [0, 3100, 6200].map(time => {
          a.currentTime = time
          const matrix = new DOMMatrix(getComputedStyle(img).transform)
          return [matrix.a, matrix.e, matrix.f]
        })
      })))
    const [zoomIn] = await sample()
    assert.ok(zoomIn, 'the first home photo should move')
    assert.ok(zoomIn[0][0] < zoomIn[1][0] && zoomIn[1][0] < zoomIn[2][0])
    assert.ok(zoomIn[1][1] !== 0 && zoomIn[1][2] !== 0)
    await page.clock.runFor(5000)
    const opacity = await frames.evaluateAll(imgs => imgs.slice(0, 2).map(img => {
      const fade = img.getAnimations().find(a => a.transitionProperty === 'opacity')
      if (fade) { fade.pause(); fade.currentTime = 575 }
      return Number(getComputedStyle(img).opacity)
    }))
    assert.ok(opacity.every(value => value > 0.4 && value < 0.6), String(opacity))
    const [zoomOut] = await sample()
    assert.ok(zoomOut[0][0] > zoomOut[1][0] && zoomOut[1][0] > zoomOut[2][0])
  })

  test(`${engine}: home keeps the first still photo when motion is reduced before or during playback`, async t => {
    const { page, frames, current } = await openLogin(t, '/', 'reduce')
    const still = async () => {
      await page.clock.runFor(10000)
      assert.deepEqual(await current(), ['/checkin/frames/rear/action-3.webp'])
      assert.deepEqual(await frames.first().evaluate(img => [getComputedStyle(img).transitionDuration,
        getComputedStyle(img).transform, getComputedStyle(img).opacity]), ['0s', 'none', '1'])
    }
    await still()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.waitForFunction(() => document.getAnimations().length > 0)
    await page.clock.runFor(5000)
    assert.deepEqual(await current(), ['/checkin/frames/gestures/shot-2.webp'])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => document.getAnimations().length === 0)
    await still()
  })

  test(`${engine}: leaving home cancels movement and stops the detached photo loop`, async t => {
    const { page, frames } = await openLogin(t)
    const previous = await page.evaluateHandle(() => {
      const imgs = Array.from(document.querySelectorAll('img[src*="/frames/"]'))
      return { imgs, animations: imgs.flatMap(img => img.getAnimations()) }
    })
    assert.ok(await previous.evaluate(state => state.animations.length > 0), 'a home animation must be active before leaving')
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(5500)
    assert.equal(await frames.count(), 0)
    assert.ok(await previous.evaluate(({ imgs, animations }) => animations.every(a => a.playState === 'idle') &&
      imgs[0].dataset.current === 'true' && imgs.every(img => !img.getAnimations().length)))
  })

  test(`${engine}: poster sign-in keeps the static photo and station sign-in keeps the tap prompt`, async t => {
    const { page, frames } = await openLogin(t, '/?entrance=poster')
    await page.clock.runFor(5500)
    assert.equal(await frames.count(), 0)
    assert.ok(await page.locator('main > div').evaluate(el => getComputedStyle(el).backgroundImage.includes('rear/action-3.webp')))
    await page.goto(`${origin}/?entrance=station`)
    await page.getByText('Tap detected', { exact: true }).waitFor()
    assert.equal(await frames.count(), 0)
    assert.equal(await page.locator('input[name="next"]').inputValue(), 'onsite')
  })

  test(`${engine}: offers the gym HTTPS URL with a protected four-module QR border`, async t => {
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 800, height: 1280 } })
    await page.goto(origin + '/?entrance=qr')
    const qr = page.getByRole('img', { name: 'Check-in QR for The Climb Seongsu' })
    assert.equal(await qr.count(), 1)
    assert.equal(await readEntranceQr(qr), `https://chalkcut.ddev.kim${checkin}`)
    assert.equal(await page.getByRole('link').count(), 0)
    assert.equal(await qr.evaluate(img => getComputedStyle(img).backgroundColor), 'rgba(0, 0, 0, 0)')
    const orbit = page.locator('section img').first().locator('..')
    let last = 0
    for (const width of [1239, 1240, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1240 })
      const bounds = await orbit.boundingBox()
      assert.ok(bounds.y >= 0 && bounds.width > last && Math.abs(bounds.height - bounds.width) < 1)
      last = bounds.width
      const qrBox = await qr.boundingBox()
      assert.ok(await qr.evaluate((img, b) => img.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)), qrBox))
    }
    await page.setViewportSize({ width: 800, height: 1280 })
    const svg = await (await page.request.get(origin + await qr.getAttribute('src'))).text()
    assert.match(svg, /viewBox="0 0 41 41".*translate\(4 4\)/s)
    const box = await qr.boundingBox()
    assert.ok(Math.abs(box.width - 163) < 2 && box.width === box.height)
  })

  test(`${engine}: fits the approved mobile layout with an accessible Google action`, async t => {
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.goto(origin + checkin)
    const label = page.getByText('CHECK-IN', { exact: true })
    await label.waitFor()
    assert.equal(await label.count(), 1)
    assert.equal(await label.evaluate(node => getComputedStyle(node).fontSize), '11px')
    const photo = await page.locator('img[data-current="true"]').boundingBox()
    assert.ok(Math.abs(photo.y - 844 * 0.26) < 1 && Math.abs(photo.height - 844 * 0.535) < 1)
    const button = page.getByRole('button', { name: 'Sign in with Google' })
    const box = await button.boundingBox()
    assert.ok(box.width >= 44 && box.height >= 44 && box.x > 224 && box.y > 650)
    assert.equal(await button.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(255, 255, 255)')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.evaluate(axe.source)
    assert.deepEqual(await page.evaluate(async () => (await window.axe.run()).violations.map(v => v.id)), [])
  })

  test(`${engine}: keeps the QR gym when Google sign-in is canceled and retried`, async t => {
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(7000)
    await page.goto(origin + checkin)
    assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), 'The Climb Seongsu')
    const requests = []
    auth = (pathname, res) => {
      requests.push(pathname)
      if (requests.length === 1) res.writeHead(302, { location: `${checkin}?error=access_denied` })
      else res.writeHead(204)
      res.end()
    }
    t.after(() => { auth = undefined })
    await page.getByRole('button', { name: 'Sign in with Google' }).click()
    const dialog = page.getByRole('dialog', { name: 'Sign-in canceled' })
    await dialog.waitFor()
    assert.match(await dialog.textContent(), /Use Google to continue at The Climb Seongsu\./)
    assert.deepEqual(await dialog.evaluate(node => {
      const style = getComputedStyle(node)
      return [style.borderTopWidth, style.borderLeftWidth, style.borderBottomWidth]
    }), ['3px', '1px', '1px'])
    const retry = dialog.getByRole('button', { name: 'Continue with Google' })
    assert.equal(await retry.evaluate(node => document.activeElement === node && getComputedStyle(node).outlineColor),
      'rgb(212, 255, 39)')
    await Promise.all([page.waitForResponse(response => response.status() === 204), retry.click()])
    assert.deepEqual(requests, Array(2).fill('/api/gyms/theclimb-seongsu/auth/google'))
    assert.equal(new URL(page.url()).pathname, checkin)
  })
}
