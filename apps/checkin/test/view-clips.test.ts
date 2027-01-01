import assert from 'node:assert/strict'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import { after, before, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { chromium, webkit } from 'playwright'
import { installHttp } from '../server/src/http.ts'
import { readEntranceQr } from './support/entrance-qr.ts'
import { serve } from './support/sign-in-server.ts'

// The production server serves the built bundle: run `npm run build -w @chalkcut/web` first.
const dist = fileURLToPath(new URL('../../web/dist', import.meta.url))
const qr = fileURLToPath(new URL('../../../scripts/fixtures/sticker-a1.png', import.meta.url))
const server = Fastify()
let origin = ''
before(async () => {
  await access(`${dist}/index.html`)
  server.get('/redirect', async (_, reply) => reply.redirect('/api/gyms/theclimb-seongsu/auth/google'))
  server.get('/api/clips', async () => ({ clips: [] }))
  server.get('/api/gyms/theclimb-seongsu/auth/google', async (_, reply) => reply.redirect('/clips?error=access_denied'))
  server.get<{ Params: { mode: string } }>('/stalled-body/:mode', ({ params: { mode } }, reply) => {
    reply.hijack()
    if (mode === 'html' || mode === '500') reply.raw.writeHead(mode === 'html' ? 200 : 500, { 'Content-Type': 'text/html' }).write('<html>')
    else reply.raw.writeHead(401, { 'X-Sign-In': mode, 'Content-Type': 'text/plain' })
      .write('x', error => server.server.emit('stalled', error, reply.raw.statusCode))
  })
  await installHttp(server, dist, { query: async () => undefined })
  origin = await server.listen({ host: '127.0.0.1', port: 0 })
})
after(() => server.close())

const enabled = { status: 401, headers: { 'X-Sign-In': 'enabled' } }
for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  async function open(t: TestContext, mode?: 'dev' | 'disabled', mobile = false) {
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const options = { viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, isMobile: mobile, hasTouch: mobile }
    const page = await browser.newPage(options)
    page.setDefaultTimeout(5000)
    await page.addInitScript(() => {
      const request = window.fetch
      window.fetch = (url, options) => {
        if (url === '/api/session') document.documentElement.dataset.cache = options?.cache
        options?.signal?.addEventListener('abort', () => { document.documentElement.dataset.aborted = String(url) })
        return request(url, options)
      }
      new MutationObserver(() => {
        if (document.querySelector('h1, img, form, video')) document.documentElement.dataset.content = 'shown'
      }).observe(document, { subtree: true, childList: true })
    })
    const starts = async () => (await page.requests()).map(r => r.url()).filter(url => url.includes('/auth/google'))
    const wait = Promise.withResolvers<void>()
    t.after(() => wait.resolve())
    const login = page.getByRole('button', { name: 'Sign in with Google' })
    return { page, wait, origin: mode ? await serve(t, dist, mode) : origin, login, starts, heading: page.locator('dialog[open] h2, h1').first(),
      anotherPage: () => browser.newPage(options) }
  }

  const entrance = '/?entrance=qr'
  const gym = '/gyms/theclimb-seongsu/checkin'
  const canceled = '?error=access_denied'
  const session = '**/api/session'
  const tab = browserType === webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  const poster = '/?entrance=poster'
  const station = '/?entrance=station'
  function apiRequests(page: import('playwright').Page) {
    const requests: string[] = []
    page.on('request', r => {
      const path = new URL(r.url()).pathname
      if (path.startsWith('/api/')) requests.push(r.method() + ' ' + path)
    })
    return requests
  }
  test(`${engine}: station discards extra tap data before checking the session or starting login`, async t => {
    const { page, origin, login } = await open(t, 'dev', true)
    await page.addInitScript(() => history.replaceState({ tap: 'discard' }, ''))
    const check = page.waitForRequest(session)
    await page.goto(origin + station + '&tap=discard#discard')
    await login.waitFor()
    assert.equal((await check).headers().referer, origin + station)
    assert.deepEqual(await page.evaluate(() => [location.href, history.state]), [origin + station, null])
    const start = page.waitForRequest('**/auth/google?*')
    await login.tap()
    assert.equal((await start).headers().referer, origin + station)
  })
  async function separateSessions(t: TestContext, address: string, title: string, instruction: string) {
    const { page: first, origin, anotherPage } = await open(t, 'dev', true)
    const second = await anotherPage()
    second.setDefaultTimeout(5000)
    for (const [page, member] of [[first, 'A'], [second, 'B']] as const) {
      await page.goto(origin + address)
      assert.equal(await page.locator('h1').textContent(), title)
      await page.getByRole('button', { name: 'Sign in with Google' }).tap()
      await page.getByRole('link', { name: 'Sign in as member ' + member }).press('Enter')
      await page.waitForURL(origin + address)
      assert.equal(await page.locator('h1').textContent(), instruction)
    }
    await first.context().clearCookies()
    await first.reload()
    assert.equal(await first.locator('h1').textContent(), title)
    await second.reload()
    assert.equal(await second.locator('h1').textContent(), instruction)
  }
  async function checkOnRestore(t: TestContext, address: string, title: string, instruction: string) {
    const { page, login, heading } = await open(t, undefined, true)
    const requests = apiRequests(page)
    let signedIn = true
    await page.route(session, route => route.fulfill(signedIn ? { status: 204 } : enabled))
    await page.goto(origin + address)
    assert.equal(await heading.textContent(), instruction)
    assert.equal(await page.locator('header').textContent(), 'The Climb Seongsu')
    assert.equal(await page.getByText('Tap detected').count(), 0)
    assert.ok(await page.getByRole('img', { name: 'Unlocked phone next to the station’s NFC mark' }).isVisible())
    assert.ok(await page.getByText('NFC', { exact: true }).isVisible())
    assert.deepEqual(await page.locator('p').allTextContents(), ['Hold your unlocked phone near the station’s NFC mark.', 'If a notification appears, open it.'])
    assert.equal(await page.locator('button, a, form, video').count(), 0)
    await page.reload()
    assert.equal(await heading.textContent(), instruction)
    const restore = () => page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      const cleared = !document.querySelector('h1')
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      return cleared
    })
    assert.ok(await restore())
    assert.equal(await heading.textContent(), instruction)
    await page.evaluate(() => { document.cookie = 'chalkcut-home-sign-out=1; Path=/' })
    assert.ok(await restore())
    await page.getByRole('link', { name: 'View clips' }).waitFor()
    assert.equal(await page.locator('h1, form').count(), 0)
    await page.evaluate(() => { document.cookie = 'chalkcut-home-sign-out=; Path=/; Max-Age=0' })
    signedIn = false
    assert.ok(await restore())
    await login.waitFor()
    assert.equal(await heading.textContent(), title)
    assert.deepEqual(requests, Array(4).fill('GET /api/session'))
  }
  for (const [name, address, title, instruction, next, step] of [
    ['poster', poster, 'Watch your climbs.', 'Tap here.', 'poster', 'the first tap'],
    ['station', station, 'Sign in to check in.', 'Tap again.', 'onsite', 'a new tap'],
  ]) {
    test(`${engine}: ${name} keeps two mobile browser sessions separate`, t => separateSessions(t, address, title, instruction))
    test(`${engine}: signed-in ${name} checks only the current session on entry, reload and restore`, t => checkOnRestore(t, address, title, instruction))
    for (const [error, message, action, member] of [
      ['', '', 'Sign in with Google', 'A'],
      ['access_denied', 'Sign-in canceled.', 'Continue with Google', 'B'],
      ['login_failed', 'We couldn’t sign you in.', 'Try again with Google', 'A'],
    ]) {
      test(`${engine}: ${name} ${error || 'sign-in'} returns to ${step} without printing`, async t => {
        const { page, origin, starts, heading } = await open(t, 'dev', true)
        const requests = apiRequests(page)
        if (address === station) await page.setViewportSize({ width: 320, height: 568 })
        await page.goto(origin + address + (error && '&error=' + error))
        assert.equal(await heading.textContent(), title)
        if (address === station) {
          assert.ok(await page.getByText('Tap detected', { exact: true }).isVisible())
          assert.ok(await page.getByText('Sign in with Google, then tap again to print your sticker.', { exact: true }).isVisible())
          assert.equal(await page.locator('header').textContent(), '')
          assert.equal(await page.getByText('Already signed in elsewhere? Sign in here too.').count(), 0)
          assert.equal(await page.getByText(/ChalkCut records/).count(), 0)
        } else {
          assert.equal(await page.getByText('Tap detected').count(), 0)
          assert.ok(await page.getByText('ChalkCut records your climbs so you can watch them at home.').isVisible())
        }
        assert.deepEqual(await page.getByRole('alert').allTextContents(), message ? [message] : [])
        if (address === station) assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight))
        await page.getByRole('button', { name: action }).tap()
        const picker = page.getByRole('link', { name: 'Sign in as member ' + member })
        await picker.waitFor()
        const auth = '/api/gyms/theclimb-seongsu/auth/'
        assert.deepEqual(await starts(), [origin + auth + 'google?next=' + next])
        await picker.press('Enter')
        await page.waitForURL(origin + address)
        assert.equal(await heading.textContent(), instruction)
        assert.deepEqual(requests, ['GET /api/session', 'GET ' + auth + 'google', 'GET ' + auth + 'dev', 'GET ' + auth + 'dev', 'GET /api/session'])
      })
    }
  }
  test(`${engine}: station sign-in fits the first mobile viewport`, async t => {
    const { page, origin, login } = await open(t, 'dev', true)
    await page.goto(origin + station)
    await login.waitFor()
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(Array.from(document.images, image => image.decode()))
    })
    assert.equal(await page.locator('main').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(212, 255, 39)')
    assert.equal((await page.requests()).some(r => r.url().includes('/checkin/frames/')), false)
    assert.ok(await login.isEnabled())
    assert.equal(await login.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)')
    const logo = page.getByRole('img', { name: 'ChalkCut' })
    const drawings = page.locator('main svg[aria-hidden="true"]')
    assert.equal(await drawings.count(), 2)
    for (const [width, height] of [[402, 874], [390, 740], [375, 667], [320, 568]]) {
      await page.setViewportSize({ width, height })
      assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]), [width, height])
      let bottom = 0
      for (const [element, minHeight] of [[logo, 10], [drawings.first(), 120], [drawings.last(), 18],
        [page.locator('h1'), 90], [page.locator('p'), 40], [login, 58]] as const) {
        const box = await element.boundingBox()
        assert.ok(box && box.height >= minHeight && box.y >= bottom && box.x >= 0 && box.x + box.width <= width)
        bottom = box.y + box.height
      }
      assert.ok(bottom <= height)
    }
    await login.tap()
    await page.getByRole('link', { name: 'Sign in as member A' }).waitFor()
  })
  test(`${engine}: home signs in and returns to the first visit without printing`, async t => {
    const { page, origin, starts, login, heading } = await open(t, 'dev')
    const writes: string[] = []
    page.on('request', r => { if (r.method() !== 'GET') writes.push(r.url()) })
    await page.goto(origin)
    assert.equal(await heading.textContent(), 'Watch your climbs.')
    assert.equal(await page.getByText('Tap detected').count(), 0)
    assert.ok(await page.getByText('ChalkCut records your climbs so you can watch them at home.').isVisible())
    assert.equal(await page.title(), 'ChalkCut')
    assert.ok(await page.locator('main').evaluate(el => Array.from(el.children).some(e => getComputedStyle(e).filter === 'grayscale(1)')))
    await login.click()
    await page.getByRole('link', { name: 'Sign in as member A' }).click()
    assert.deepEqual(await starts(), [origin + '/api/gyms/theclimb-seongsu/auth/google?next=home'])
    await page.getByRole('img', { name: 'ChalkCut' }).waitFor()
    assert.deepEqual(await page.getByRole('link').allTextContents(), ['View clips'])
    await page.getByRole('status').waitFor({ state: 'hidden' })
    assert.equal(await heading.textContent(), 'Welcome.')
    assert.equal(page.url(), origin + '/')
    assert.ok(await page.getByText('Tap your phone at the check-in station before your first climb.').isVisible())
    assert.deepEqual([await page.getByText('Last visit').count(), writes], [0, []])
  })
  for (const [error, message, action] of [
    ['access_denied', 'Sign-in canceled.', 'Continue with Google'],
    ['login_failed', 'We couldn’t sign you in.', 'Try again with Google'],
  ]) {
    test(`${engine}: home retries ${error} with the home destination`, async t => {
      const { page, heading } = await open(t)
      await page.route(session, route => route.fulfill(enabled))
      await page.goto(origin + '/?error=' + error)
      await heading.waitFor()
      assert.deepEqual(await page.getByRole('alert').allTextContents(), [message])
      await Promise.all([page.waitForRequest(origin + '/api/gyms/theclimb-seongsu/auth/google?next=home'),
        page.getByRole('button', { name: action }).click()])
    })
  }

  const visit = { lastGym: 'theclimb-hongdae', previews: [{ id: 'mine&1', status: 'preparing' }, { id: 'mine2', status: 'ready' }] }
  const home = '**/api/home'
  for (const [state, response, copy] of [
    ['empty', { json: { ...visit, previews: [] } }, 'No clips available right now.'],
    ['failed', { status: 500 }, 'We couldn’t load your clips.'],
    ['invalid', { json: { lastGym: null, previews: visit.previews } }, 'We couldn’t load your clips.'],
    ['recent', { json: visit }, 'Preparing'],
  ] as const) {
    test(`${engine}: home ${state} distinguishes previews and fetches clips afresh`, async t => {
      const { page, wait } = await open(t)
      await page.route(session, route => route.fulfill({ status: 204 }))
      await page.route(home, async route => { await wait.promise; await route.fulfill(response) })
      await page.route('**/api/clips/media?*', route => route.fulfill({ path: qr }))
      await page.goto(origin)
      await page.locator('h1, [role=status]').first().waitFor()
      await page.getByText('Checking sign-in…').waitFor({ state: 'hidden' })
      assert.deepEqual(await page.getByRole('status').allTextContents(), ['Loading clips…'])
      assert.equal(await page.getByText('No clips available right now.').count(), 0)
      assert.deepEqual(await page.getByRole('link').allTextContents(), ['View clips'])
      wait.resolve()
      await page.getByRole('status').waitFor({ state: 'hidden' })
      assert.ok(await page.getByText(copy, { exact: true }).isVisible())
      const visited = state === 'recent' || state === 'empty'
      assert.deepEqual(await page.locator('strong').allTextContents(), visited ? ['The Climb Hongdae'] : [])
      assert.equal(await page.getByRole('alert').count(), visited ? 0 : 1)
      if (visited) assert.equal(await page.locator('h1').innerText(), 'Welcome back.')
      const previews = page.locator('img[src*="/api/"]')
      await previews.evaluateAll((imgs: HTMLImageElement[]) => Promise.all(imgs.map(img => img.decode())))
      assert.deepEqual(await previews.evaluateAll(imgs => imgs.map(i => i.getAttribute('src'))),
        state === 'recent' ? ['/api/clips/media?use=thumbnail&id=mine%261', '/api/clips/media?use=thumbnail&id=mine2'] : [])
      await Promise.all([page.waitForRequest(origin + '/api/clips'), page.getByRole('link', { name: 'View clips' }).click()])
      await page.getByText('No clips yet.').waitFor()
      assert.equal(page.url(), origin + '/clips')
    })
  }

  test(`${engine}: home masks another tab’s sign-out until a fresh login check`, async t => {
    const { page, login } = await open(t)
    await page.route(session, route => route.fulfill(enabled))
    await page.route(session, route => route.fulfill({ status: 204 }), { times: 1 })
    await page.route(home, route => route.fulfill({ json: visit }))
    await page.goto(origin)
    await page.getByText('Preparing').waitFor()
    const broadcast = (to: string | null) => page.evaluate(to => new Promise<void>(resolve => {
      const observer = new BroadcastChannel('chalkcut-sign-out')
      observer.onmessage = () => { observer.close(); requestAnimationFrame(() => resolve()) }
      new BroadcastChannel('chalkcut-sign-out').postMessage({ to, fallback: null })
    }), to)
    await broadcast('pending')
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    assert.equal(await page.locator('strong, img[src*="/api/"], form').count(), 0)
    await broadcast(null)
    await login.waitFor()
    assert.equal(await page.getByText('Preparing').count(), 0)
  })
  test(`${engine}: home drops the last member’s pending previews on return`, async t => {
    const { page, wait } = await open(t)
    await page.route(session, route => route.fulfill({ status: 204 }))
    await page.route(home, route => route.fulfill({ json: { lastGym: null, previews: [] } }))
    await page.route(home, async route => { await wait.promise; await route.fulfill({ json: visit }) }, { times: 1 })
    await Promise.all([page.waitForRequest(home), page.goto(origin)])
    assert.ok(await page.evaluate(() => {
      dispatchEvent(new Event('blur'))
      return !document.querySelector('main') && document.documentElement.dataset.aborted === '/api/home'
    }))
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await page.getByText(/before your first climb/).waitFor()
    wait.resolve()
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.equal(await page.locator('strong, img[src*="/api/"]').count(), 0)
  })

  test(`${engine}: D4-1 active session replaces check-in, not the public entrance`, async t => {
    const { page, starts } = await open(t)
    let checks = 0
    await page.route(session, route => { checks++; return route.fulfill({ status: 204 }) })
    await page.goto(origin + entrance)
    await page.getByRole('img', { name: /Check-in QR/ }).waitFor()
    assert.deepEqual([checks, await starts()], [0, []])
    await page.goto(origin + gym + canceled)
    await page.locator('h1, video').first().waitFor()
    assert.deepEqual([page.url(), checks], [`${origin}${gym}/sticker`, 1])
    await page.goBack()
    assert.deepEqual([page.url(), checks, await starts()], [origin + entrance, 1, []])
  })
  for (const query of ['', canceled]) {
    test(`${engine}: D4-1 dev ${query || 'login'} checks availability and returns to this sticker`, async t => {
      const { page, origin, starts, login } = await open(t, 'dev')
      await page.goto(`${origin}${gym}${query}${query ? '&' : '?'}next=clips`)
      const button = query ? page.getByRole('button', { name: 'Continue with Google' }) : login
      await button.waitFor()
      assert.equal(await page.locator('html').getAttribute('data-cache'), 'no-store')
      if (query) {
        assert.equal(await page.locator('a').count(), 0)
        await page.keyboard.press('Escape')
        assert.equal(await page.locator(':focus').textContent(), 'Continue with Google')
      }
      await button.press('Enter')
      await page.getByRole('link', { name: 'Sign in as member A' }).click()
      await page.waitForURL(`${origin}${gym}/sticker`)
      assert.deepEqual((await starts()).map(u => u.replace(/\?$/, '')), [`${origin}/api/gyms/theclimb-seongsu/auth/google`])
      await page.goto(origin + gym)
      await page.waitForURL(`${origin}${gym}/sticker`)
    })
  }

  test(`${engine}: D4-2 pending check hides even canceled login; a stale 204 cannot navigate`, async t => {
    const { page, wait, login, starts } = await open(t)
    await page.route('**/sticker', route => route.fulfill({ status: 204 }))
    await page.route(session, route => route.fulfill(enabled))
    await page.route(session, async route => { await wait.promise; await route.fulfill({ status: 204 }) }, { times: 1 })
    await page.goto(origin + gym + canceled)
    assert.equal((await page.locator('body').textContent())?.trim(), 'Checking sign-in…')
    assert.equal(await page.locator('html').getAttribute('data-content'), null)
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await login.waitFor()
    await Promise.all([page.waitForResponse(r => r.status() === 204), wait.resolve()])
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.equal((await page.requests()).some(r => r.url().endsWith('/sticker')), false)
    assert.equal(await page.getByRole('dialog', { name: 'Sign-in canceled' }).count(), 1)
    assert.deepEqual(await starts(), [])
  })
  for (const path of [gym, '/clips']) {
    for (const stage of ['headers', 'body', 'html', '500']) {
      test(`${engine}: D4-2 stalled ${stage} aborts and retries without leaving ${path === gym ? 'check-in' : path}`, async t => {
        const { page, login, wait, starts } = await open(t)
        await page.clock.install()
        await page.route(session, route => route.fulfill(enabled))
        await page.route(session, route => {
          if (stage === 'headers') return wait.promise.then(() => route.fulfill({ status: 204 }))
          const mode = stage === 'body' ? (path === gym ? 'enabled' : 'disabled') : stage
          return route.continue({ url: `${origin}/stalled-body/${mode}` })
        }, { times: 1 })
        // Linux WebKit buffers incomplete 401s. Observe the first byte at the server instead.
        const pending = stage !== 'body' ? page.waitForRequest(session) : browserType === webkit && process.platform === 'linux'
          ? once(server.server, 'stalled', { signal: AbortSignal.timeout(5000) }).then(([err, status]) => { assert.ifError(err); assert.equal(status, 401) })
          : page.waitForResponse(r => r.status() === 401)
        await Promise.all([pending, page.goto(origin + path)])
        if (stage === 'headers' || stage === 'body') await page.clock.fastForward(10_001)
        else await page.getByRole('dialog').waitFor()
        assert.ok(await page.getByRole('dialog', { name: 'Sync paused' }).isVisible())
        assert.equal(await page.locator('html').getAttribute('data-aborted'), '/api/session')
        await page.getByRole('button', { name: 'Retry sync' }).click()
        await login.waitFor()
        wait.resolve()
        await page.evaluate(() => new Promise(requestAnimationFrame))
        assert.deepEqual([page.url(), await starts()], [origin + path, []])
      })
    }
  }
  for (const failure of ['offline', 'html', '500', 'missing', 'unknown', 'nonempty']) {
    test(`${engine}: D4-2 ${failure} pauses check-in until an enabled retry`, async t => {
      const { page, heading, starts, login } = await open(t)
      await page.route(session, route => route.fulfill(enabled))
      await page.route(session, route => {
        if (failure === 'offline') return route.abort()
        if (failure === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<main>app</main>' })
        if (failure === 'nonempty') return route.fulfill({ ...enabled, body: ' ' })
        if (failure === 'unknown') return route.fulfill({ status: 401, headers: { 'X-Sign-In': 'yes' } })
        return route.fulfill({ status: failure === '500' ? 500 : 401 })
      }, { times: 1 })
      await page.goto(origin + gym)
      assert.equal(await heading.textContent(), 'Sync paused')
      assert.equal(await page.locator('html').getAttribute('data-content'), null)
      await page.getByRole('button', { name: 'Retry sync' }).click()
      await login.waitFor()
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'The Climb Seongsu')
      assert.deepEqual(await starts(), [])
    })
  }
  test(`${engine}: D4-2 disabled retries once, never starts Google and recovers in place`, async t => {
    const { page, heading, origin, wait, starts } = await open(t, 'disabled')
    let checks = 0
    await page.route(session, async route => {
      if (++checks >= 2) await wait.promise
      return route.continue()
    })
    await page.goto(origin + gym + canceled)
    assert.equal(await heading.textContent(), 'Sign-in unavailable')
    assert.equal(await page.locator('html').getAttribute('data-content'), null)
    const retry = page.getByRole('button', { name: 'Try again' })
    assert.ok(await retry.evaluate(b => b === document.activeElement))
    await page.keyboard.press('Escape')
    assert.equal(await retry.count(), 1)
    await retry.evaluate(b => { if (b instanceof HTMLButtonElement) { b.click(); b.click() } })
    await page.getByRole('status').filter({ hasText: 'Checking sign-in…' }).waitFor()
    await page.keyboard.press('Enter')
    wait.resolve()
    await retry.waitFor()
    assert.equal(checks, 2)
    assert.equal(await page.locator('form').count(), 0)
    assert.deepEqual(await starts(), [])
    await page.route(session, route => route.fulfill(enabled))
    await retry.press('Enter')
    await page.getByRole('dialog', { name: 'Sign-in canceled' }).waitFor()
    assert.equal(await page.locator(':focus').textContent(), 'Continue with Google')
  })

  for (const [width, height] of [[390, 844], [320, 568]]) {
    test(`${engine}: D4-3 ${width} at 200% reads pending and login guidance above the button`, async t => {
      const { page, wait, login } = await open(t)
      await page.setViewportSize({ width, height })
      await page.route(session, async route => { await wait.promise; await route.fulfill(enabled) })
      await page.goto(origin + gym)
      await page.addStyleTag({ content: 'html{font-size:200%}' })
      const status = await page.getByRole('status').evaluate(n => getComputedStyle(n).fontSize)
      wait.resolve()
      await login.waitFor()
      const copy = page.getByText('Sign in to register your sticker.')
      assert.deepEqual([status, await copy.evaluate(n => getComputedStyle(n).fontSize)], ['32px', '32px'])
      await page.keyboard.press(tab)
      assert.equal(await page.getByRole('link', { name: 'View clips' }).and(page.locator(':focus')).count(), 1)
      await page.keyboard.press(tab)
      assert.ok(await login.evaluate(b => b === document.activeElement &&
        (document.querySelector('p')?.getBoundingClientRect().bottom ?? Infinity) < b.getBoundingClientRect().top))
    })
    test(`${engine}: D4-3 ${width} at 200% reads check-in notices and reaches the action`, async t => {
      const { page } = await open(t)
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.route(session, route => route.fulfill(enabled))
      await page.route(session, route => route.fulfill({ status: 500 }), { times: 1 })
      await page.route(session, route => route.fulfill({ status: 401, headers: { 'X-Sign-In': 'disabled' } }), { times: 1 })
      await page.route('**/checkin?*', async route => {
        const response = await route.fetch()
        await route.fulfill({ response, body: (await response.text()).replace('<head>', '<head><style>html{font-size:200%}</style>') })
      })
      await page.goto(origin + gym + canceled)
      for (const [name, description, action] of [
        ['Sign-in unavailable', 'Google sign-in isn’t available right now. Try again later.', 'Try again'],
        ['Sync paused', 'We couldn’t check whether you’re signed in. Please try again.', 'Retry sync'],
        ['Sign-in canceled', 'Use Google to continue at The Climb Seongsu.', 'Continue with Google'],
      ]) {
        const dialog = page.getByRole('dialog', { name, description, exact: true })
        await dialog.waitFor()
        assert.equal(await dialog.count(), 1)
        await page.evaluate(async () => { await document.fonts.ready })
        assert.equal(await dialog.locator('small').textContent(), 'CHECK-IN')
        assert.deepEqual(await dialog.locator('h2, p, button').evaluateAll(ns => ns.map(n => getComputedStyle(n).fontSize)), ['50px', '32px', '32px'])
        assert.ok(await dialog.evaluate(d => !document.getAnimations().length && d.scrollWidth === d.clientWidth && d.scrollTop === 0))
        if (await dialog.evaluate(d => d.scrollHeight > d.clientHeight)) {
          assert.equal(await dialog.locator('h2:focus').count(), 1)
          assert.equal(await dialog.locator('h2').evaluate(n => getComputedStyle(n).outlineColor), 'rgb(212, 255, 39)')
          await page.keyboard.press(tab)
        }
        assert.ok(await dialog.getByRole('button', { name: action }).evaluate(b => {
          const box = b.getBoundingClientRect(), panel = b.closest('dialog')?.getBoundingClientRect()
          return panel && b === document.activeElement && box.top >= panel.top + 6 && box.bottom <= panel.bottom - 6 && box.height >= 44
        }))
        assert.equal(await dialog.locator('small').evaluate(n => getComputedStyle(n).fontSize), '22px')
        if (action === 'Continue with Google') {
          assert.ok(await dialog.locator('h2').evaluate(n => n.clientHeight <= Math.ceil(2 * parseFloat(getComputedStyle(n).lineHeight))))
        } else await page.keyboard.press('Enter')
      }
    })
  }

  test(`${engine}: E10-1 tapping a public QR never navigates or checks a session`, async t => {
    const browser = await browserType.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ hasTouch: true, viewport: { width: 800, height: 1280 } })
    const requests: string[] = []
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin && (url.pathname === '/' || /^\/(assets|checkin)\//.test(url.pathname)))
        return route.continue()
      requests.push(url.href)
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin + entrance)
    const qr = page.getByRole('img', { name: /QR/ })
    const view = page.getByRole('button', { name: 'View clips' })
    const back = page.getByRole('button', { name: 'Back to check-in' })
    await qr.tap()
    assert.deepEqual(requests, [])
    for (const touch of [true, false, true]) {
      assert.equal(await view.count(), 1)
      if (touch) await view.tap()
      else await view.press('Enter')
      assert.equal(await back.count(), 1)
      assert.equal(await page.locator('a, form, video, dialog, [role=status]').count(), 0)
      assert.equal(await qr.count(), 1)
      await qr.evaluate((img: HTMLImageElement) => img.decode())
      assert.ok(await page.getByRole('img', { name: /clips QR/i }).isVisible())
      assert.ok(await page.getByText(/Scan.*clips/i).isVisible())
      assert.equal(await readEntranceQr(qr), 'https://chalkcut.ddev.kim/clips')
      const svg = await (await page.request.get(origin + await qr.getAttribute('src'))).text()
      assert.match(svg, /viewBox="0 0 41 41".*translate\(4 4\)/s)
      await qr.tap()
      if (touch) await back.tap()
      else await back.press('Space')
      assert.ok(await page.getByText('Scan to check in.').isVisible())
      assert.equal(await readEntranceQr(qr), `https://chalkcut.ddev.kim${gym}`)
      assert.equal(await page.locator('a, form, video, dialog, [role=status]').count(), 0)
      assert.deepEqual([page.url(), page.context().pages().length, requests], [origin + entrance, 1, []])
    }
  })

  for (const key of ['Escape', 'Enter']) {
    test(`${engine}: E10-1 ${key} cancels the old timer and only the next 45 seconds restore check-in`, async t => {
      const { page, starts } = await open(t)
      const start = Date.now()
      await page.clock.install({ time: start })
      await page.clock.pauseAt(start + 500)
      await page.goto(origin + entrance)
      const view = page.getByRole('button', { name: 'View clips' })
      const focused = page.locator(':focus')
      await page.keyboard.press(tab)
      await page.keyboard.press('Enter')
      await page.clock.fastForward(10_000)
      await page.keyboard.press(key)
      assert.equal(await view.and(focused).count(), 1)
      await page.keyboard.press('Space')
      await page.clock.fastForward(44_999)
      assert.equal(await page.getByRole('img', { name: /clips QR/i }).count(), 1)
      await page.clock.fastForward(1)
      assert.equal(await view.and(focused).count(), 1)
      assert.ok(await page.getByText('Scan to check in.').isVisible())
      assert.equal(await page.getByRole('img', { name: /Check-in QR/ }).count(), 1)
      assert.deepEqual(await starts(), [])
    })
  }

  test(`${engine}: E10-2 View clips checks the session before clips login, cancellation and retry`, async t => {
    const { page, login, starts, wait } = await open(t)
    const link = page.getByRole('link', { name: 'View clips' })
    await page.route(session, route => route.fulfill(enabled))
    await page.goto(origin + gym)
    await login.waitFor()
    assert.equal(await link.count(), 1)
    assert.equal(await link.getAttribute('href'), '/clips')
    await page.route(session, async route => { await wait.promise; await route.fulfill(enabled) }, { times: 1 })
    await link.click()
    await page.getByText('Checking sign-in…').waitFor()
    assert.deepEqual([page.url(), await link.count(), await starts()], [origin + '/clips', 0, []])
    wait.resolve()
    await login.waitFor()
    assert.deepEqual([await link.count(), await starts()], [0, []])
    const auth = origin + '/api/gyms/theclimb-seongsu/auth/google?next=clips'
    await login.click()
    const dialog = page.getByRole('dialog', { name: 'Sign-in canceled' })
    await dialog.waitFor()
    assert.equal(await page.locator('a').count(), 0)
    await Promise.all([page.waitForRequest(auth), dialog.getByRole('button', { name: 'Continue with Google' }).press('Enter')])
    assert.deepEqual(await starts(), [auth, auth])
  })

  for (const [width, height] of [[800, 1280], [390, 844], [320, 568]]) {
    for (const path of [entrance, gym]) {
      test(`${engine}: E10-3 ${path} ${width} keeps View clips accessible at 200% without motion`, async t => {
        const { page } = await open(t)
        await page.setViewportSize({ width, height })
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await page.route(session, route => route.fulfill(enabled))
        await page.goto(origin + path)
        const logo = page.getByRole('img', { name: 'ChalkCut' })
        await logo.waitFor()
        await page.addStyleTag({ content: 'html{font-size:200%}' })
        await page.evaluate(async () => { await document.fonts.ready })
        await page.keyboard.press(tab)
        const action = page.getByRole(path === entrance ? 'button' : 'link', { name: 'View clips' })
        assert.equal(await action.count(), 1)
        for (const name of path === entrance ? ['View clips', 'Back to check-in'] : ['View clips']) {
          const target = page.getByRole(path === entrance ? 'button' : 'link', { name })
          assert.ok(await target.evaluate(el => {
            const box = el.getBoundingClientRect(), style = getComputedStyle(el)
            const mark = document.querySelector('img[alt="ChalkCut"]')?.getBoundingClientRect()
            return mark && box.right >= innerWidth / 2 && box.right <= innerWidth - 6 && box.top >= 6 &&
              box.width >= 44 && box.height >= 44 && (box.left >= mark.right || box.top >= mark.bottom) &&
              box.bottom <= (document.querySelector('h1')?.getBoundingClientRect().top ?? 0) &&
              parseFloat(style.fontSize) >= 30 && style.textDecorationColor === 'rgb(212, 255, 39)' &&
              style.textDecorationLine === 'underline' && style.outlineColor === 'rgb(212, 255, 39)' &&
              style.outlineWidth === '3px' && document.activeElement === el && !document.getAnimations().length &&
              document.documentElement.scrollWidth === innerWidth && el.scrollWidth <= el.clientWidth
          }))
          if (path === gym) assert.ok(await target.evaluate(el => {
            const label = document.createRange()
            const context = document.querySelector('small')
            if (!context) return false
            label.selectNodeContents(context)
            const box = el.getBoundingClientRect(), text = label.getBoundingClientRect()
            return box.left - 6 >= text.right || box.bottom + 6 <= text.top
          }), 'the focus ring must not cover CHECK-IN')
          if (path === entrance) await page.keyboard.press('Enter')
        }
        if (path === entrance) assert.equal(await page.getByRole('img', { name: /Check-in QR/ }).count(), 1)
      })
    }
  }

  for (const size of [100, 200]) {
    test(`${engine}: E10-3 tapping the bottom of View clips opens /clips at 320×568 and ${size}%`, async t => {
      const browser = await browserType.launch()
      t.after(() => browser.close())
      const page = await browser.newPage({ hasTouch: true, viewport: { width: 320, height: 568 } })
      await page.route(session, route => route.fulfill(enabled))
      await page.goto(origin + gym)
      const link = page.getByRole('link', { name: 'View clips' })
      await link.waitFor()
      await page.addStyleTag({ content: `html{font-size:${size}%}` })
      await page.evaluate(async () => { await document.fonts.ready })
      const box = await link.boundingBox()
      assert.ok(box && box.width >= 44 && box.height >= 44)
      const x = box.x + box.width / 2, y = box.y + box.height - 1
      assert.ok(await link.evaluate((el, point) => document.elementFromPoint(point.x, point.y) === el, { x, y }),
        'the last pixel of View clips must receive taps above CHECK-IN')
      await page.touchscreen.tap(x, y)
      await page.waitForURL(origin + '/clips')
    })
  }

  test(`${engine}: View clips after registration opens the empty library from the check-in server`, async t => {
    const { page, origin } = await open(t)
    await page.route('**/api/session', route => route.fulfill({ status: 204 }))
    await page.addInitScript(() => { MediaDevices.prototype.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError') } })
    await page.route('**/api/check-in', route => route.fulfill({ status: 201 }))
    await page.goto(`${origin}/gyms/theclimb-seongsu/checkin/sticker`)
    await page.getByRole('heading', { name: 'Camera access is off' }).waitFor()
    await page.locator('input[type=file]').setInputFiles(qr)
    const link = page.getByRole('main', { name: 'Check-in complete' }).getByRole('link', { name: 'View clips' })
    assert.equal(await link.getAttribute('href'), '/clips')
    const [library] = await Promise.all([page.waitForResponse(`${origin}/clips`), link.click()])
    assert.equal(library.status(), 200)
    await page.getByText('No clips yet.').waitFor({ timeout: 5000 })
    assert.deepEqual((await page.requests()).filter(r => r.url() === `${origin}/api/clips`).map(r => r.method()), ['GET'])
    assert.equal(await page.locator('h1').innerText(), 'Your clips')
  })

  test(`${engine}: only checking until an enabled 401 shows the library sign-in`, async t => {
    const { page, origin, starts, login, wait } = await open(t)
    await page.route('**/api/session', async route => { await wait.promise; await route.fulfill(enabled) })
    await page.goto(`${origin}/clips`)
    await page.locator('[role=status], h1').first().waitFor()
    assert.equal(await page.locator('body').innerText(), 'Checking sign-in…')
    assert.equal(await page.locator('html').getAttribute('data-content'), null)
    assert.equal(await page.locator('html').getAttribute('data-cache'), 'no-store')
    wait.resolve()
    await login.waitFor()
    assert.equal(await page.locator('h1:focus').count(), 0)
    assert.equal((await page.locator('main').innerText()).replace(/\s+/g, ' '), 'YOUR CLIPS Your clips Sign in to watch your clips.')
    assert.deepEqual(await starts(), [])
  })

  test(`${engine}: a canceled sign-in retries with next=clips`, async t => {
    const { page, origin, starts } = await open(t, 'dev')
    await page.goto(`${origin}/clips?error=access_denied`)
    const dialog = page.getByRole('dialog', { name: 'Sign-in canceled' })
    await assert.doesNotReject(dialog.waitFor(), 'cancellation must show one visible dialog')
    await page.keyboard.press('Escape')
    assert.equal((await dialog.innerText()).replace(/\s+/g, ' '), 'YOUR CLIPS Sign-in canceled Use Google to see your clips. Continue with Google')
    assert.equal(await page.locator(':focus').innerText(), 'Continue with Google')
    await page.keyboard.press('Enter')
    await page.getByRole('link', { name: 'Sign in as member A' }).waitFor()
    assert.deepEqual(await starts(), [`${origin}/api/gyms/theclimb-seongsu/auth/google?next=clips`])
  })

  test(`${engine}: dev sign-in returns to /clips and survives reload; persisted restores mask the library and ignore late 204s`, async t => {
    const { page, heading, origin, login, wait } = await open(t, 'dev')
    await page.goto(`${origin}/clips`)
    await heading.waitFor()
    assert.equal(await login.count(), 1)
    await login.click()
    await page.getByRole('link', { name: 'Sign in as member A' }).click()
    await page.waitForURL(`${origin}/clips`)
    await page.getByText('No clips yet.').waitFor()
    await page.reload()
    await page.getByText('No clips yet.').waitFor()
    assert.equal(await login.count(), 0)
    await page.context().clearCookies()
    const restore = () => page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      const masked = !document.querySelector('h1, img, video')
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      return masked
    })
    await page.route('**/api/session', async route => { await wait.promise; await route.fulfill({ status: 204 }) }, { times: 1 })
    assert.ok(await restore(), 'pagehide must remove private content synchronously')
    await page.getByText('Checking sign-in…').waitFor()
    await restore()
    await login.waitFor()
    await Promise.all([page.waitForResponse(r => r.status() === 204), wait.resolve()])
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.equal(await login.count(), 1)
  })

  test(`${engine}: disabled sign-in retries the session, never OAuth`, async t => {
    const { page, origin, heading, starts, login } = await open(t, 'disabled')
    assert.equal((await page.goto(`${origin}/clips/`))?.status(), 200)
    assert.equal(await heading.innerText(), 'Sign-in unavailable')
    assert.equal(await page.locator('dialog p').innerText(), 'Google sign-in isn’t available right now. Try again later.')
    assert.equal(await page.locator('html').getAttribute('data-content'), null)
    assert.equal(await page.locator(':focus').innerText(), 'Try again')
    await page.route('**/api/session', route => route.fulfill(enabled))
    await page.keyboard.press('Enter')
    await login.waitFor()
    assert.equal(await page.locator('h1:focus').count(), 1)
    assert.deepEqual(await starts(), [])
  })

  for (const initial of [204, 500]) {
    test(`${engine}: blocked library after ${initial} retries in a fresh document`, async t => {
      const { page, login, wait } = await open(t)
      const replies = initial === 204 ? [{ status: 204 }, enabled] : [{ status: 500 }, { status: 204 }, enabled]
      await page.route('**/api/session', route => route.fulfill(replies.shift()))
      await page.route('**/assets/library-*.js', route => route.abort())
      const retry = page.getByRole('button', { name: 'Retry sync' })
      await page.goto(`${origin}/clips`)
      if (initial === 500) await retry.press('Enter')
      await assert.doesNotReject(retry.waitFor(), 'bundle failure must release Checking sign-in…')
      assert.equal(await page.locator('html').getAttribute('data-content'), null)
      await page.route('**/clips', async route => { await wait.promise; await route.continue() })
      await page.evaluate(() => addEventListener('keydown', () => { sessionStorage.busy = document.querySelector('button')?.ariaDisabled }))
      await Promise.all([page.waitForRequest('**/clips'), page.keyboard.press('Enter')])
      for (const key of ['Enter', 'Escape']) await page.keyboard.press(key)
      assert.equal((await page.requests()).filter(r => r.isNavigationRequest()).length, 2)
      await Promise.all([page.waitForEvent('domcontentloaded'), wait.resolve()])
      assert.equal(await page.evaluate(() => sessionStorage.busy), 'true')
      await login.waitFor()
      assert.equal(replies.length, 0)
    })
  }

  for (const failure of ['500', 'offline', 'html', 'missing', 'invalid', 'redirect']) {
    test(`${engine}: ${failure} pauses session checks; retry can fail and recover`, async t => {
      const { page, origin, heading, starts, wait: retry } = await open(t)
      let checks = 0
      await page.route('**/api/session', async route => {
        if (++checks === 2) { await retry.promise; return route.fulfill({ status: 500 }) }
        if (checks > 2) return route.fulfill({ status: 204 })
        if (failure === 'offline') return route.abort()
        if (failure === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<main>app</main>' })
        if (failure === 'redirect') return route.continue({ url: `${origin}/redirect` })
        if (failure === '500') return route.fulfill({ status: 500 })
        return route.fulfill({ status: 401, headers: failure === 'invalid' ? { 'X-Sign-In': 'unknown' } : {} })
      })
      await page.goto(`${origin}/clips`)
      assert.equal(await heading.innerText(), 'Sync paused')
      const dialog = page.getByRole('dialog', { name: 'Sync paused' })
      assert.equal(await dialog.locator('p').innerText(), 'We couldn’t check whether you’re signed in. Please try again.')
      const button = dialog.getByRole('button', { name: 'Retry sync' })
      assert.ok(await button.evaluate(el => el === document.activeElement))
      const node = await dialog.elementHandle()
      await page.keyboard.press('Enter')
      await page.locator('[aria-disabled=true]').waitFor()
      assert.equal(await dialog.getByRole('status').innerText(), 'Checking sign-in…')
      for (const key of ['Enter', 'Escape']) await page.keyboard.press(key)
      retry.resolve()
      await page.locator('button:not([aria-disabled=true])').waitFor()
      assert.equal(checks, 2)
      assert.ok(await node.evaluate(el => el.matches('dialog[open]')))
      assert.equal(await page.locator('html').getAttribute('data-content'), null)
      assert.deepEqual(await starts(), [])
      await button.click()
      await page.getByText('No clips yet.').waitFor()
      assert.equal(await page.locator('h1:focus').innerText(), 'Your clips')
      assert.equal(checks, 3)
    })
  }
}

await import('./label-screen.test.ts')
await import('./print-guidance.test.ts')
await import('./nfc-retap.test.ts')
await import('./print-transition.test.ts')
