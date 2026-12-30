import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'

const qr = fileURLToPath(new URL('../../../scripts/fixtures/sticker-a1.png', import.meta.url))
const bad = { name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('unreadable') }
const cases: [number, string, string, string][] = [
  [0, 'Camera access is off', 'Allow camera access in your browser settings, then return here.', 'Try camera again'],
  [1, 'No sticker found', 'Choose a clear photo of the sticker QR code, or try the camera again.', 'Try camera again'],
  [409, 'Sticker already in use', 'This sticker belongs to another account. Use a different sticker.', 'Scan another sticker'],
  [404, 'Sticker not recognized', 'Use a printed ChalkCut sticker from this gym.', 'Scan another sticker'],
  [503, 'Could not register sticker', 'Check your connection and scan again. Your check-in has not been confirmed.', 'Try again'],
]

declare global { interface Window { cameraCalls: number } }

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: scan notice`, async t => {
    const server = await createServer({ root: fileURLToPath(new URL('../../web', import.meta.url)), server: { host: '127.0.0.1', port: 0 } })
    t.after(() => server.close())
    await server.listen()
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true })
    page.setDefaultTimeout(5000)
    await page.addInitScript(() => {
      window.cameraCalls = 0
      MediaDevices.prototype.getUserMedia = async () => { window.cameraCalls++; throw new DOMException('Denied', 'NotAllowedError') }
    })
    const dialog = page.getByRole('dialog')
    const heading = dialog.getByRole('heading')
    const buttons = dialog.getByRole('button')
    const field = page.locator('input[type=file]')
    let status = 503, requests = 0
    const open = async ({ code = 503, enlarged = false } = {}) => {
      status = code; requests = 0
      await page.goto(`${server.resolvedUrls?.local[0]}gyms/theclimb-seongsu/checkin/sticker`)
      await dialog.waitFor()
      if (!enlarged) return
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
      await field.setInputFiles(qr)
      await dialog.getByRole('heading', { name: cases[4][1] }).waitFor()
    }
    const pick = async (button = buttons.last()) => (await Promise.all([page.waitForEvent('filechooser'), button.tap()]))[0]
    const restart = async (count = 2) => {
      await buttons.first().tap()
      await page.waitForFunction(n => window.cameraCalls === n, count)
    }
    await page.route('**/api/check-in', route => { requests++; return route.fulfill({ status }) })
    for (const [code, name, description, retry] of cases) {
      await t.test(`D3-1: ${name}`, async () => {
        await open({ code })
        if (code) await (await pick()).setFiles(code === 1 ? bad : qr)
        await dialog.getByRole('heading', { name, exact: true }).waitFor()
        assert.equal(await page.getByRole('dialog', { name, description, exact: true }).count(), 1)
        assert.equal(await heading.count(), 1)
        assert.equal(await dialog.getByText(description, { exact: true }).count(), 1)
        assert.deepEqual(await buttons.allTextContents(), [retry, 'Choose a photo'])
        assert.equal(await buttons.first().evaluate(b => b === document.activeElement), true)
        await (await pick()).setFiles([])
        assert.equal(await dialog.getByRole('heading', { name, exact: true }).count(), 1)
        await restart()
        await dialog.getByRole('heading', { name: cases[0][1] }).waitFor()
      })
    }
    await t.test('D3-1: marker on tape only on the heading', async () => {
      await open()
      assert.equal(await heading.evaluate(h => getComputedStyle(h, '::before').animationDuration), '0.38s')
      assert.equal(await heading.locator('[aria-hidden=true]').isVisible(), true)
      assert.equal(await dialog.locator('p [aria-hidden], button [aria-hidden], [role=alert]').count(), 0)
    })
    await t.test('D3-2: the sheet fits the viewport and scales the title and body', async () => {
      await open({ enlarged: true })
      assert.deepEqual(await dialog.locator('h2, p').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).fontSize)), ['50px', '32px'])
      assert.equal(await dialog.evaluate(d => d.clientWidth === innerWidth && d.getBoundingClientRect().bottom === innerHeight), true)
    })
    await t.test('D3-2: enlarged notice starts at the title and scrolls to each action', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await open({ enlarged: true })
      await page.evaluate(async () => { await document.fonts.ready })
      assert.equal(await heading.evaluate(h => h === document.activeElement), true)
      assert.equal(await dialog.evaluate(d => d.scrollTop === 0 && d.scrollWidth === d.clientWidth && d.scrollHeight > d.clientHeight), true)
      assert.equal(await heading.locator('[aria-hidden=true]').isVisible(), false)
      assert.equal(await heading.evaluate(h => getComputedStyle(h, '::before').animationName), 'none')
      const tab = engine === webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
      for (const [i, key] of [tab, tab, `Shift+${tab}`].entries()) {
        await page.keyboard.press(key)
        assert.equal(await buttons.nth(i % 2).evaluate(b => b === document.activeElement), true)
        await page.waitForFunction(() => {
          const panel = document.querySelector('dialog')?.getBoundingClientRect()
          const b = document.activeElement?.getBoundingClientRect()
          return panel && b && b.top >= panel.top + 6 && b.bottom <= panel.bottom - 6 && b.height >= 50 && b.width >= 44
        })
      }
    })
    await t.test('D3-3: Escape is inert and retry starts one camera', async () => {
      await open()
      await page.keyboard.press('Escape')
      assert.equal(await dialog.isVisible(), true)
      assert.equal(await page.evaluate(() => window.cameraCalls), 1)
      await restart()
      await dialog.waitFor()
      assert.equal(requests, 0)
    })
    for (const reopen of [false, true]) await t.test(reopen ? 'D3-3: reopening before camera resume submits only the photo' : 'D3-3: a retried camera cannot submit while choosing a photo', async () => {
      await open()
      const codes = await page.evaluateHandle(async source => {
        const image = await createImageBitmap(await (await fetch(source)).blob())
        MediaDevices.prototype.getUserMedia = async () => new MediaStream()
        const video = HTMLVideoElement.prototype
        Object.defineProperties(video, { readyState: { value: 2 }, videoWidth: { value: image.width }, videoHeight: { value: image.height } })
        const context = CanvasRenderingContext2D.prototype
        context.drawImage = new Proxy(context.drawImage, {
          apply: (draw, self, [frame, ...args]) => Reflect.apply(draw, self, [frame instanceof HTMLVideoElement ? image : frame, ...args]),
        })
        video.play = async () => {
          window.cameraCalls++
          await new Promise<void>(resolve => window.addEventListener('frame', () => resolve(), { once: true }))
        }
        const sent: string[] = []
        window.fetch = async (_, init) => { sent.push(JSON.parse(String(init?.body)).code); return new Response(null, { status: 503 }) }
        return sent
      }, `data:image/png;base64,${(await readFile(qr)).toString('base64')}`)
      await restart()
      const footer = page.locator('footer button')
      let picker = await pick(footer)
      if (reopen) {
        const next = page.waitForEvent('filechooser')
        await field.evaluate(input => { input.dispatchEvent(new Event('cancel')); document.querySelector<HTMLButtonElement>('footer button')?.click() })
        picker = await next
        await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => setTimeout(done))))
      }
      await page.evaluate(() => window.dispatchEvent(new Event('frame')))
      const beforePhoto = await codes.jsonValue()
      await picker.setFiles(qr)
      await dialog.getByRole('heading', { name: cases[4][1] }).waitFor()
      assert.deepEqual([beforePhoto, await codes.jsonValue()], [[], ['A1']])
      await restart(3)
      await pick(footer)
      await field.dispatchEvent('cancel')
      await page.waitForFunction(() => window.cameraCalls === 4)
      await (await pick(footer)).setFiles([])
      await page.waitForFunction(() => window.cameraCalls === 5)
    })
    await t.test('D3-3: choosing a photo does not restart the camera or double submit', async () => {
      await open()
      await (await pick()).setFiles([])
      await dialog.waitFor()
      assert.equal(await page.evaluate(() => window.cameraCalls), 1)
      assert.equal(requests, 0)
      const gate = Promise.withResolvers<void>()
      await page.route('**/api/check-in', async route => { requests++; await gate.promise; await route.fulfill({ status: 503 }) })
      try {
        await (await pick()).setFiles(qr)
        await page.getByText('Registering your sticker…').waitFor()
        await field.setInputFiles(qr)
      } finally { gate.resolve() }
      await dialog.getByRole('heading', { name: cases[4][1] }).waitFor()
      assert.equal(requests, 1)
      assert.equal(await page.evaluate(() => window.cameraCalls), 1)
    })
  })
}
