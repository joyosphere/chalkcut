import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { chromium, webkit } from 'playwright'
import { launch } from '../label-station.ts'
import { renderStickerZpl } from '../server/src/render-sticker-zpl.ts'

const origin = 'http://127.0.0.1:17846/'
const token = randomBytes(32).toString('hex'), queue = 'PrivatePrinter', qrCode = randomBytes(16).toString('hex')
const env = { STICKER_PRINTER_TOKEN: token, STICKER_QUEUE: queue, STICKER_MODEL_CONFIRMED: 'yes', STICKER_STOCK: '100x60mm@8dots/mm' }

function station(t: TestContext, device = env) {
  const root = mkdtempSync(join(tmpdir(), 'l5-')), directory = join(root, 'station')
  t.after(() => rmSync(root, { recursive: true }))
  const fake = { directory, port: 0, run: () => ({ status: 0 }) }
  const open = (mode: 'install-checked' | 'start') => launch(mode, device, fake).then(server => {
    t.after(() => { server.close() })
    return server
  })
  return { open, fake, file: join(directory, 'progress') }
}

test('L5: ordinary startup stops on missing progress', t => assert.rejects(station(t).open('start')))

test('L5: checked installation initializes once and exits', async t => {
  const { open, file } = station(t)
  assert.equal((await open('install-checked')).listening, false)
  assert.equal(readFileSync(file, 'utf8'), 'ready')
  await assert.rejects(open('install-checked'))
})

test('L5: exposes a local command separate from the web build', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.scripts.labels?.includes('node label-station.ts'))
})

for (const engine of [chromium, webkit]) {
  const tab = engine === webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  async function visit(t: TestContext, device = env) {
    const { open, fake } = station(t, device), ids: string[] = [], jobs: number[] = [], posts: string[] = []
    const state = { status: 200, exit: 0, hold: Promise.resolve() }
    const issuer = createServer(async (req, res) => {
      ids.push((await json(req) as { requestId: string }).requestId)
      await state.hold
      if (!state.status) res.destroy()
      else res.writeHead(state.status, { 'Content-Type': 'text/plain' }).end(state.status === 200 ? renderStickerZpl({ markerId: 1, qrCode }) : '')
    }).listen(0, '127.0.0.1')
    t.after(() => { issuer.close() })
    await once(issuer, 'listening')
    const address = issuer.address()
    assert.ok(address && typeof address !== 'string')
    fake.port = address.port
    fake.run = () => { jobs.push(state.exit); return { status: state.exit } }
    await open('install-checked')
    const local = await open('start')
    local.on('request', req => { if (req.method === 'POST') posts.push(req.url ?? '') })
    const browser = await engine.launch()
    t.after(() => browser.close())
    const page = await (await browser.newContext({ viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' })).newPage()
    page.setDefaultTimeout(5000)
    const visible: string[] = []
    for (const key of ['info', 'log', 'warn', 'error'] as const) t.mock.method(console, key, (...args: unknown[]) => visible.push(JSON.stringify(args)))
    page.on('console', message => visible.push(message.text()))
    page.on('request', req => visible.push(req.url(), JSON.stringify(req.headers()), req.postData() ?? ''))
    page.on('response', res => visible.push(JSON.stringify(res.headers())))
    await page.goto(origin)
    const heading = async (name: string) => {
      await assert.doesNotReject(page.getByRole('heading', { name, exact: true }).waitFor(), name)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    const gym = page.getByRole('checkbox', { name: 'The Climb Seongsu' }), button = page.getByRole('button')
    await button.waitFor()
    return { page, state, posts, ids, jobs, gym, button, heading, visible }
  }

  test(`L5 ${engine.name()}: select the gym by keyboard without issuing at 200%`, async t => {
    const { page, gym, button, posts } = await visit(t)
    assert.equal(await gym.count(), 1)
    await page.addStyleTag({ content: 'html{font-size:200%}' })
    assert.ok(await button.isDisabled())
    await page.keyboard.press(tab)
    await page.keyboard.press('Space')
    assert.ok(await gym.isChecked())
    await page.keyboard.press(tab)
    assert.equal(await page.locator('button:focus').textContent(), 'Print one label')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && getComputedStyle(document.body).fontSize === '32px'))
    assert.deepEqual(posts, [])
  })

  test(`L5 ${engine.name()}: one click pair, one private handoff, queued is not printed`, async t => {
    const { page, gym, button, state, posts, jobs, heading, visible } = await visit(t)
    const held = Promise.withResolvers<void>()
    state.hold = held.promise
    t.after(() => held.resolve())
    await gym.check()
    await button.evaluate(b => { if (b instanceof HTMLButtonElement) { b.click(); b.click() } })
    await heading('Requesting label…')
    held.resolve()
    await heading('Label queued')
    assert.ok(await page.getByText(/Printing is not confirmed/).isVisible())
    assert.deepEqual([posts, jobs], [['/print'], [0]])
    for (const request of await page.requests()) visible.push(await (await request.response())?.text() ?? '')
    assert.ok(![token, queue, qrCode, '^XA', 'chalkcut.ddev.kim'].some(s => visible.join('').includes(s)))
    await button.click()
    await heading('Check the printer')
  })

  test(`L5 ${engine.name()}: stale tab stops without issuing`, async t => {
    const { page, gym, button, ids, heading } = await visit(t)
    await gym.check()
    await (await page.context().newPage()).goto(origin)
    await button.click()
    await heading('Refresh station')
    assert.deepEqual(ids, [])
  })

  for (const [status, name] of [[401, 'Device not authorized'], [422, 'No labels left today'], [0, 'Connection lost'], [-1, 'Check printer setup']] as const) {
    test(`L5 ${engine.name()}: ${name}`, async t => {
      const { page, gym, button, state, ids, jobs, heading } = await visit(t, status < 0 ? { ...env, STICKER_STOCK: '' } : env)
      state.status = status
      await gym.check()
      await button.press('Enter')
      await heading(name)
      assert.deepEqual([ids.length, jobs], [status < 0 ? 0 : 1, []])
      if (status) return
      await page.reload()
      await gym.check()
      assert.deepEqual(await button.allInnerTexts(), ['Resume same request'])
      state.status = 200
      await button.click()
      await heading('Label queued')
      assert.deepEqual(ids, [ids[0], ids[0]])
    })
  }

  test(`L5 ${engine.name()}: inspect uncertain delivery before a new label`, async t => {
    const { page, gym, button, state, ids, jobs, posts, heading } = await visit(t)
    state.exit = 1
    await gym.check()
    await button.click()
    await heading('Delivery uncertain')
    await page.reload()
    await heading('Check the printer')
    assert.ok(await button.isDisabled())
    await page.getByLabel('I checked the printer and queue').check()
    const check = Promise.withResolvers<void>()
    await page.route('**/confirm', async route => { await check.promise; await route.continue() })
    await button.click()
    try { await heading('Saving check…') } finally { check.resolve() }
    await heading('Choose your gym')
    assert.deepEqual([posts, jobs], [['/print', '/confirm'], [1]])
    state.exit = 0
    await gym.check()
    await button.click()
    await heading('Label queued')
    assert.notEqual(ids[0], ids[1])
    assert.deepEqual(jobs, [1, 0])
  })
}
