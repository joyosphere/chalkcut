import '../apps/checkin/test/scan-notice.test.ts'
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import axe from 'axe-core'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'

const login = '/gyms/theclimb-seongsu/checkin'
const qr = fileURLToPath(new URL('./fixtures/sticker-a1.png', import.meta.url))
let server, origin
before(async () => {
  server = await createServer({ root: fileURLToPath(new URL('../apps/web', import.meta.url)), server: { host: '127.0.0.1', port: 0 } })
  await server.listen(); origin = server.resolvedUrls.local[0].replace(/\/$/, '')
})
after(() => server?.close())

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  async function setup(t, width = 390, height = 844) {
    const browser = await browserType.launch(); t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width, height } })
    // WebKit may recreate the mediaDevices wrapper; keep mocks on its prototype.
    await page.addInitScript(() => { MediaDevices.prototype.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError') } })
    await page.goto(`${origin}${login}/sticker`)
    await page.getByRole('heading', { name: 'Camera access is off' }).waitFor()
    return page
  }
  const upload = page => page.locator('input[type=file]').setInputFiles(qr)
  for (const [status, title] of [[409, 'Sticker already in use'], [404, 'Sticker not recognized'], [503, 'Could not register sticker']]) {
    test(`${engine}: ${status} preserves recovery and sends only the decoded code`, async t => {
      const page = await setup(t); const requests = []
      await page.route('**/api/check-in', route => { requests.push(route.request().postDataJSON()); return route.fulfill({ status }) })
      await upload(page)
      await page.getByRole('heading', { name: title }).waitFor()
      assert.deepEqual(requests, [{ code: 'A1' }])
      await page.addScriptTag({ content: axe.source })
      assert.deepEqual(await page.evaluate(async () => (await axe.run(document.querySelector('dialog'))).violations.map(v => v.id)), [])
      if (status === 409) { const directory = `${tmpdir()}/chalkcut-u2-captures`; await mkdir(directory, { recursive: true }); await page.screenshot({ path: `${directory}/${engine}-390-duplicate.png` }) }
      assert.equal(await page.getByRole('main', { name: 'Check-in complete' }).count(), 0)
      await page.getByRole('dialog').getByRole('button', { name: status === 503 ? 'Try again' : 'Scan another sticker' }).click()
      await page.getByRole('heading', { name: 'Camera access is off' }).waitFor()
      assert.equal(new URL(page.url()).pathname, `${login}/sticker`)
    })
  }
  test(`${engine}: unverified session returns to the same gym login`, async t => {
    const page = await setup(t)
    await page.route('**/api/session', route => route.fulfill({ status: 401, headers: { 'X-Sign-In': 'enabled' } }))
    await page.route('**/api/check-in', route => route.fulfill({ status: 401 }))
    await upload(page); await page.waitForURL(`${origin}${login}`)
    await page.getByRole('button', { name: /Google/ }).waitFor()
  })
  test(`${engine}: unreadable photo never registers and can be replaced with a QR`, async t => {
    const page = await setup(t); let calls = 0
    await page.route('**/api/check-in', route => { calls++; return route.fulfill({ status: 201 }) })
    await page.locator('input[type=file]').setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not an image') })
    await page.getByRole('heading', { name: 'No sticker found' }).waitFor({timeout:3000}); assert.equal(calls, 0)
    await upload(page); await page.getByRole('main', { name: 'Check-in complete' }).waitFor(); assert.equal(calls, 1)
  })
  for (const [width, height] of [[390, 844], [800, 1280]]) {
    test(`${engine} ${width}: completion follows 201, cycles ten approved frames and respects reduced motion`, async t => {
      const page = await setup(t, width, height)
      let complete; const gate = new Promise(resolve => { complete = resolve }); t.after(complete)
      let calls = 0
      await page.route('**/api/check-in', async route => { calls++; await gate; await route.fulfill({ status: 201 }) })
      await upload(page); await page.getByText('Registering your sticker…').waitFor()
      assert.equal(await page.getByRole('main', { name: 'Check-in complete' }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Choose a photo' }).isDisabled(), true)
      complete(); await page.getByRole('main', { name: 'Check-in complete' }).waitFor()
      const frames = page.locator('img[src*="/frames/"]')
      assert.equal(await frames.count(), 10)
      await page.waitForFunction(() => [...document.querySelectorAll('img[src*="/frames/"]')].every(img => img.complete && img.naturalWidth))
      const current = () => page.locator('img[data-current=true]').getAttribute('src')
      assert.ok((await current()).endsWith('f05/look-2.webp'))
      await page.waitForFunction(() => document.querySelector('img[data-current=true]')?.getAttribute('src')?.endsWith('f02/look-3.webp'), { timeout: 10000 })
      await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')) })
      const hiddenFrame = await current(); await page.waitForTimeout(5500); assert.equal(await current(), hiddenFrame)
      await page.evaluate(() => { Reflect.deleteProperty(document, 'hidden'); document.dispatchEvent(new Event('visibilitychange')) })
      await page.emulateMedia({ reducedMotion: 'reduce' }); await page.waitForTimeout(100)
      const paused = await current(); await page.waitForTimeout(5500); assert.equal(await current(), paused)
      assert.equal(calls, 1)
      await page.addScriptTag({ content: axe.source })
      assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => v.id)), [])
      const directory = `${tmpdir()}/chalkcut-u2-captures`
      if (directory) { await mkdir(directory, { recursive: true }); await page.screenshot({ path: `${directory}/${engine}-${width}-complete.png` }) }
    })
  }
  test(`${engine}: camera retry and navigation release delayed media tracks`, async t => {
    const page = await setup(t)
    await page.evaluate(() => {
      window.mediaRequests = 0; window.stopped = 0
      MediaDevices.prototype.getUserMedia = async constraints => {
        window.cameraConstraints = constraints; window.mediaRequests++
        await new Promise(resolve => { window.releaseCamera = resolve })
        const media = new MediaStream(); media.getTracks = () => [{ stop: () => { window.stopped++ } }]; return media
      }
    })
    await page.getByRole('button', { name: 'Try camera again' }).click()
    await page.waitForFunction(() => window.mediaRequests === 1)
    assert.deepEqual(await page.evaluate(() => window.cameraConstraints), { video: { facingMode: { ideal: 'environment' } }, audio: false })
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); window.releaseCamera() })
    await page.waitForFunction(() => window.stopped === 1)
  })
  test(`${engine}: leaving the screen prevents a delayed photo from submitting`, async t => {
    const page = await setup(t)
    await page.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode
      HTMLImageElement.prototype.decode = function () {
        if (!this.src.startsWith('blob:')) return decode.call(this)
        return decode.call(this).then(() => new Promise(resolve => {
          window.finishPhoto = resolve
        }))
      }
      const revoke = URL.revokeObjectURL
      URL.revokeObjectURL = url => {
        revoke(url)
        if (url.startsWith('blob:')) window.photoReleased = true
      }
      const fetch = window.fetch
      window.registrationCalls = 0
      window.fetch = (...args) => {
        if (args[0] === '/api/check-in') window.registrationCalls++
        return fetch(...args)
      }
    })
    await page.route('**/api/check-in', route => route.fulfill({ status: 201 }))
    await upload(page)
    await page.waitForFunction(() => typeof window.finishPhoto === 'function')
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); window.finishPhoto() })
    await page.waitForFunction(() => window.photoReleased)
    assert.equal(await page.evaluate(() => window.registrationCalls), 0)
  })
  test(`${engine}: leaving the screen aborts a pending registration`, async t => {
    const page = await setup(t)
    await page.evaluate(() => {
      window.fetch = (url, { signal }) => {
        if (url !== '/api/check-in') throw new Error('Unexpected URL')
        if (window.registrationSignal?.aborted) return Promise.resolve({ status: 201 })
        if (!signal) throw new Error('Expected an abort signal')
        window.registrationSignal = signal
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      }
    })
    await upload(page)
    await page.waitForFunction(() => window.registrationSignal)
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    assert.equal(await page.evaluate(() => window.registrationSignal.aborted), true)
    assert.equal(await page.getByRole('main', { name: 'Check-in complete' }).count(), 0)
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await page.getByRole('heading', { name: 'Camera access is off' }).waitFor()
    await upload(page)
    await page.getByRole('main', { name: 'Check-in complete' }).waitFor()
  })
}

test('chromium: live camera frames decode once and stop the active track after registration', async t => {
  const browser = await chromium.launch(); t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const image = `data:image/png;base64,${(await readFile(qr)).toString('base64')}`
  await page.addInitScript(source => {
    MediaDevices.prototype.getUserMedia = async () => {
      const image = new Image(); image.src = source; await image.decode()
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
      canvas.getContext('2d').drawImage(image, 0, 0)
      const stream = canvas.captureStream(5)
      for (const track of stream.getTracks()) { const stop = track.stop.bind(track); track.stop = () => { window.cameraStopped = true; stop() } }
      return stream
    }
  }, image)
  let calls = 0
  await page.route('**/api/check-in', route => { calls++; assert.deepEqual(route.request().postDataJSON(), { code: 'A1' }); return route.fulfill({ status: 201 }) })
  await page.goto(`${origin}${login}/sticker`)
  await page.getByRole('main', { name: 'Check-in complete' }).waitFor()
  assert.equal(await page.evaluate(() => window.cameraStopped), true); assert.equal(calls, 1)
})
