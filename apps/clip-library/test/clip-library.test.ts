import assert from 'node:assert/strict'
import { after, before, type TestContext, test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { libraryEnvironment } from './support/library-environment.ts'
import type { TestFeed } from './types/feed.ts'

const environment = libraryEnvironment()
before(() => environment.start())
after(() => environment.close())

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  const pageFor = environment.pageFor(browserType)
  const withFeed = environment.withFeed(browserType)

  for (const [width, height] of [[390, 844], [800, 1280]]) {
    test(`${engine} ${width}: View clips opens the private empty library`, async t => {
      const page = await pageFor(t, width, height)
      assert.equal(await page.locator('h1').innerText(), 'Your clips')
      assert.equal(await page.getByText('No clips yet.').isVisible(), true)
      assert.equal(await page.getByRole('button', { name: 'Select' }).count(), 0)
      assert.equal(await page.locator('video, img:not([alt="ChalkCut"])').count(), 0)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      await page.screenshot({ path: `${environment.shots}/${engine}-${width}-empty.png` })
    })
  }

  const guidance = 'Wear your registered sticker on your back when you climb.'

  test(`${engine}: empty feed explains sticker placement once without controls`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish([]))
    const region = page.getByRole('region', { name: 'Your clips, newest date first' })
    assert.equal(await region.getByText(guidance, { exact: true }).count(), 1)
    assert.equal(await region.getByRole('heading', { name: 'No clips yet.', exact: true }).count(), 1)
    const start = region.locator('div[aria-hidden=true]')
    assert.equal(await start.count(), 1, 'the starting hold and strip are hidden from assistive technology')
    assert.equal(await start.locator('span:visible').count(), 2)
    assert.match(await start.locator('span').first().evaluate(el => getComputedStyle(el).maskImage), /hold-drift.svg/)
    assert.match(await start.locator('span').last().evaluate(el => getComputedStyle(el).clipPath), /polygon/)
    assert.match(await region.locator('h2').evaluate(el => getComputedStyle(el, '::before').backgroundImage), /repeating-linear-gradient/)
    assert.equal(await page.locator('button, video, img:not([alt="ChalkCut"])').count(), 0)
    assert.deepEqual((await region.ariaSnapshot()).trim().split('\n').map(s => s.trim()), [
      '- region "Your clips, newest date first":', '- heading "Your clips" [level=1]',
      '- heading "No clips yet." [level=2]', `- paragraph: ${guidance}`,
    ])
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => document.activeElement === document.body))
  })

  test(`${engine}: the first thumbnail replaces the whole empty wall until the feed empties`, async t => {
    const { page, feed } = await withFeed(t)
    const wall = page.locator('section div[aria-hidden=true]').or(page.getByText(guidance)).or(page.getByText('No clips yet.'))
    const card = page.getByRole('button', { name: /19:42/ })
    for (const state of ['pending', 'ready'] as const) {
      await feed.evaluate((f, key) => f.publish([key]), state)
      assert.equal(await card.count(), 1)
      assert.equal(await card.isDisabled(), state === 'pending')
      assert.equal(await wall.count(), 0, state)
    }
    await feed.evaluate(f => f.publish([]))
    assert.equal(await card.count(), 0)
    assert.equal(await page.getByText(guidance).count(), 1, 'the sticker reminder returns once')
    assert.equal(await page.getByRole('heading', { name: 'No clips yet.' }).count(), 1)
    assert.equal(await page.locator('section div[aria-hidden=true]').count(), 1)
  })

  for (const [width, height] of [[320, 568], [390, 844], [800, 1280]]) {
    test(`${engine} ${width}: empty wall stays readable at default and double text size`, async t => {
      const page = await pageFor(t, width, height)
      const region = page.getByRole('region', { name: 'Your clips, newest date first' })
      const hint = region.getByText(guidance)
      assert.ok(await hint.isVisible(), 'the empty wall needs a visible sticker reminder')
      for (const scale of [1, 2]) {
        if (scale === 2) await page.addStyleTag({ content: 'html { font-size: 200% }' })
        await page.evaluate(() => document.fonts.ready)
        await region.evaluate(el => { el.scrollTop = 0 })
        const start = region.locator('div[aria-hidden=true] span')
        const label = region.getByRole('heading', { name: 'No clips yet.' })
        const hold = await start.first().boundingBox(), strip = await start.last().boundingBox()
        const title = await label.boundingBox(), text = await hint.boundingBox()
        assert.ok(hold && strip && title && text)
        assert.equal(await label.evaluate(el => getComputedStyle(el, '::before').rotate), scale === 1 ? '-3deg' : 'none')
        assert.ok(hold.width > 0 && strip.width > 0 && hold.y < strip.y)
        assert.ok(hold.y + hold.height < title.y && strip.y + strip.height < title.y)
        assert.ok(title.y + title.height < text.y)
        assert.equal(await region.evaluate(el => el.scrollWidth - el.clientWidth), 0)
        assert.equal(await hint.evaluate(el => getComputedStyle(el).fontSize), `${15 * scale}px`)
        assert.equal(await label.evaluate(el => getComputedStyle(el).fontSize), `${27 * scale}px`)
        assert.ok(await region.evaluate(el => [...el.querySelectorAll('h1,h2,p')].every(node => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect(), box = el.getBoundingClientRect()
          return text.left >= box.left && text.right <= box.right && node.scrollWidth <= node.clientWidth
        })))
        if (scale === 2) assert.ok(await page.locator('h1').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 70))
        await hint.scrollIntoViewIfNeeded()
        const visible = await hint.boundingBox(), view = await region.boundingBox()
        assert.ok(visible && view && visible.y >= view.y && visible.y + visible.height <= height)
        assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
      }
    })
  }

  test(`${engine}: only the empty title tape sticks once unless motion is reduced`, async t => {
    const page = await pageFor(t)
    const label = page.getByRole('heading', { name: 'No clips yet.' })
    assert.ok(await label.isVisible(), 'the empty title is a heading on tape')
    const motion = () => label.evaluate(el => {
      const paper = getComputedStyle(el, '::before')
      return [paper.animationDuration, paper.animationIterationCount]
    })
    assert.deepEqual(await motion(), ['0s', '1'])
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    assert.deepEqual(await motion(), ['0.38s', '1'])
  })

  test(`${engine}: Tab and PageDown reveal the enlarged sticker reminder until the first card arrives`, async t => {
    const { page, feed } = await withFeed(t, 320, 568)
    await feed.evaluate(f => f.publish([]))
    const region = page.getByRole('region', { name: 'Your clips, newest date first' })
    const hint = region.getByText(guidance)
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    assert.ok(await hint.evaluate(el => el.getBoundingClientRect().bottom > innerHeight))
    await page.keyboard.press('Tab')
    assert.ok(await region.evaluate(el => el.matches(':focus-visible')), 'Tab must focus the overflowing region')
    assert.ok(await region.evaluate(el => {
      const style = getComputedStyle(el)
      return style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 3 &&
        parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth) && style.outlineColor === 'rgb(212, 255, 39)'
    }), 'the focus ring must fit inside the clipped viewport')
    await page.keyboard.press('PageDown')
    await page.waitForFunction(el => el.getBoundingClientRect().bottom <= innerHeight, await hint.elementHandle(), { timeout: 3000 })
    const view = await region.boundingBox(), text = await hint.boundingBox()
    assert.ok(view && text && text.y >= view.y && text.y + text.height <= view.y + view.height)
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => document.activeElement === document.body), 'decorations are not tab stops')
    for (const state of ['pending', 'ready'] as const) {
      await feed.evaluate((f, key) => f.publish([key]), state)
      assert.equal(await region.evaluate(el => el.tabIndex), -1, state)
    }
    // WebKit on macOS may require Option+Tab for native buttons.
    const probe = await page.context().newPage()
    await probe.setContent('<button>Button</button>')
    await probe.keyboard.press('Tab')
    const tabsToButtons = await probe.evaluate(() => document.activeElement instanceof HTMLButtonElement)
    await probe.close()
    if (!tabsToButtons) {
      await page.keyboard.press('Tab')
      assert.ok(await page.evaluate(() => document.activeElement === document.body))
    }
    for (const name of ['Select', /Play clip/]) {
      const button = page.getByRole('button', { name })
      assert.equal(await button.evaluate(el => el.tabIndex), 0)
      await page.keyboard.press(tabsToButtons ? 'Tab' : 'Alt+Tab')
      assert.ok(await button.evaluate(el => el === document.activeElement), String(name))
    }
  })

  async function withDeviceShare(t: TestContext) {
    const { page, feed } = await withFeed(t)
    const device = await feed.evaluateHandle(feed => {
      const device = { requests: [] as string[], media: [] as string[], aborted: [] as string[], hold: Promise.resolve(),
        shares: [] as { active: boolean; files: [string, boolean][] }[] }
      feed.provider.download = async id => {
        device.requests.push(id)
        await device.hold
        const grant = await feed.provider.playback(id)
        return grant.status === 'ready' ? { ...grant, url: `${grant.url}?clip=${id}` } : grant
      }
      const fetch = window.fetch
      window.fetch = (url, init) => {
        const id = String(url).split('?clip=')[1]
        if (id) device.media.push(id)
        return fetch(url, init).catch(error => { if (id) device.aborted.push(id); throw error })
      }
      Object.defineProperties(navigator, {
        canShare: { configurable: true, value: ({ files }: ShareData) => (files?.length ?? 0) > 0 },
        share: { configurable: true, value: async ({ files = [] }: ShareData) => {
          device.shares.push({ active: navigator.userActivation.isActive, files: files.map(f => [f.type, f.size > 0]) })
        } },
      })
      feed.publish(['ready', 'otherGym', 'landscape', 'pendingTwo', 'yesterday', 'foreign', 'expired'])
      return device
    })
    const hold = () => device.evaluateHandle(d => { let open = () => {}; d.hold = new Promise<void>(r => { open = r }); return open })
    const prepared = () => page.locator('footer button[aria-busy=false]').waitFor({ timeout: 5000 }).then(() => true, () => false)
    return { page, feed, device, hold, prepared, button: (name: string) => page.getByRole('button', { name, exact: true }) }
  }

  const recoveries = [
    ['denied', 'CLIP PLAYER', 'Clip no longer available', 'You no longer have access to this clip.', 'Back to library'],
    ['expired', 'CLIP PLAYER', 'Playback link expired', 'Refresh the link to keep watching this clip.', 'Refresh link'],
    ['paused', 'YOUR CLIPS', 'Sync paused', 'Check your connection and try again.', 'Retry sync'],
    ['downloadCanceled', 'DOWNLOAD', 'Download canceled', 'Your selection is unchanged.', 'Back to selection'],
    ['failed', 'DOWNLOAD', 'Couldn’t save clips', 'Check your connection. Your clips are still selected.', 'Back to selection'],
  ] as const

  async function recovery(t: TestContext, issue: typeof recoveries[number][0], enlarged = false) {
    const { page, feed, button, prepared } = await withDeviceShare(t)
    if (enlarged) {
      await page.setViewportSize({ width: 320, height: 568 })
      await page.addStyleTag({ content: 'html { font-size: 200% }' })
    } else await page.emulateMedia({ reducedMotion: 'no-preference' })
    const card = page.getByRole('button', { name: /19:42/ })
    if (issue === 'paused') await feed.evaluate(f => f.pause())
    else if (issue === 'denied' || issue === 'expired') {
      await feed.evaluate((f, status) => {
        const original = f.provider.playback
        f.provider.playback = async () => { f.provider.playback = original; return { status } }
      }, issue)
      await card.press('Enter')
    } else {
      await page.evaluate(name => Object.defineProperty(navigator, 'share', {
        configurable: true, value: async () => { throw new DOMException('', name) },
      }), issue === 'failed' ? 'DataError' : 'AbortError')
      await button('Select').press('Enter')
      await card.press('Enter')
      assert.ok(await prepared())
      await button('Download').press('Enter')
    }
    const panel = page.locator('dialog[open]:has(> small)').last()
    await panel.waitFor({ timeout: 3000 })
    await page.evaluate(async () => { await document.fonts.ready })
    return { page, feed, button, panel, region: page.getByRole('region', { name: 'Your clips, newest date first' }) }
  }

  for (const [issue, context, title, body, action] of recoveries) {
    test(`${engine} D5-1: ${issue} explains one recovery`, async t => {
      const { page, panel } = await recovery(t, issue)
      assert.deepEqual(await panel.locator('small,h2,p,button').allTextContents(), [context, title, body, action])
      assert.equal(await page.getByRole('dialog', { name: title, description: body, exact: true }).count(), 1)
      assert.equal(await panel.getByRole('heading', { name: title, exact: true }).count(), 1)
      assert.equal(await panel.locator('h2 > [aria-hidden=true]').count(), 1)
      assert.equal(await panel.locator('[role=alert],[aria-live],p [aria-hidden],button [aria-hidden]').count(), 0)
    })

    test(`${engine} D5-1: ${issue} puts tape only on the title`, async t => {
      const { page, panel } = await recovery(t, issue)
      assert.deepEqual(await panel.locator('small,h2,p,button').evaluateAll(nodes => nodes.map(node =>
        [null, '::before', '::after'].some(p => getComputedStyle(node, p).backgroundImage.includes('repeating-linear-gradient')))),
      [false, true, false, false])
      assert.equal(await panel.locator('small').evaluate(el => getComputedStyle(el, '::before').content !== 'none'),
        issue === 'denied' || issue === 'failed')
      assert.deepEqual(await panel.locator('h2').evaluate(el => {
        const paper = getComputedStyle(el, '::before')
        return [paper.animationDuration, paper.animationIterationCount, paper.rotate]
      }), ['0.38s', '1', '-1.4deg'])
      await page.screenshot({ path: `${environment.shots}/${engine}-${issue}.png`, animations: 'disabled' })
    })

    for (const [key, enlarged] of [['Enter', false], ['Enter', true], ['Escape', true]] as const) {
      test(`${engine} D5-2: ${issue} returns focus after ${key} at ${enlarged ? 200 : 100}%`, async t => {
        const { page, feed, button, panel, region } = await recovery(t, issue, enlarged)
        const target = panel.getByRole('button', { name: action, exact: true })
        if (enlarged) {
          const heading = panel.locator('h2')
          assert.deepEqual(await panel.locator('h2,p,button').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).fontSize)), ['50px', '32px', '32px'])
          assert.deepEqual(await heading.evaluate(h => {
            const paper = getComputedStyle(h, '::before')
            return [paper.animationName, paper.rotate]
          }), ['none', 'none'])
          assert.equal(await page.getByRole('dialog', { name: title, description: body, exact: true }).count(), 1)
          assert.ok(await panel.evaluate(d => d.scrollTop === 0 && d.scrollWidth === d.clientWidth && d.getBoundingClientRect().top >= 0))
          if (await panel.evaluate(d => d.scrollHeight > d.clientHeight)) {
            assert.ok(await heading.evaluate(h => h.matches(':focus-visible')), 'read from the title before scrolling')
            assert.ok(await heading.evaluate(h => getComputedStyle(h).outlineWidth === '3px' && getComputedStyle(h).outlineOffset === '-8px'))
            if (key === 'Enter') {
              await page.keyboard.press('PageDown')
              await page.waitForFunction(p => p.parentElement && p.getBoundingClientRect().bottom <= p.parentElement.getBoundingClientRect().bottom,
                await panel.locator('p').elementHandle(), { timeout: 3000 })
            }
            await page.keyboard.press(engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab')
          }
        }
        assert.ok(await target.evaluate(b => b === document.activeElement), 'the recovery action has focus')
        await page.waitForFunction(b => {
          const box = b.closest('dialog')?.getBoundingClientRect(), rect = b.getBoundingClientRect()
          return box && rect.top >= box.top + 6 && rect.bottom <= box.bottom - 6 && rect.bottom <= innerHeight
        }, await target.elementHandle(), { timeout: 3000 })
        assert.ok(await target.evaluate(b => getComputedStyle(b).outlineWidth === '3px' && b.clientHeight >= 44))
        if (key === 'Escape') await page.screenshot({ path: `${environment.shots}/${engine}-${issue}-zoom.png` })
        await page.keyboard.press(key)
        await panel.waitFor({ state: 'hidden', timeout: 3000 })
        if (issue === 'paused') assert.equal(await feed.evaluate(f => f.connections), 2)
        if (issue === 'expired') assert.deepEqual(await feed.evaluate(f => f.requests), ['one'])
        const origin = context === 'DOWNLOAD' ? button('Download') : issue === 'expired' ? button('Close clip player') : region
        assert.ok(await origin.evaluate(el => el === document.activeElement), 'focus returns to a surviving control or the library')
      })
    }
  }

  test(`${engine} D5-2: removing the selection during recovery focuses the library`, async t => {
    const { feed, panel, region } = await recovery(t, 'downloadCanceled')
    const changes = await panel.evaluateHandle(d => {
      const updates: string[] = []
      new MutationObserver(() => updates.push('changed')).observe(d, { subtree: true, characterData: true, childList: true })
      d.addEventListener('focusin', () => updates.push('refocused'))
      return updates
    })
    await feed.evaluate(f => f.publish(['newer', 'ready']))
    assert.deepEqual(await changes.jsonValue(), [], 'a fresh snapshot must not repeat the prompt')
    await feed.evaluate(f => f.publish([]))
    assert.equal(await panel.count(), 0)
    assert.ok(await region.evaluate(el => el === document.activeElement))
  })

  test(`${engine} D5-2: retry after a playback outage restores the card`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => { f.provider.playback = async () => { throw Error('offline') }; f.publish(['ready']) })
    const card = page.getByRole('button', { name: /19:42/ })
    await card.press('Enter')
    const message = await page.locator('dialog p').textContent()
    await page.getByRole('button', { name: 'Retry sync' }).press('Enter')
    assert.ok(await card.evaluate(el => el === document.activeElement))
    assert.equal(message, 'Check your connection and try again.')
  })

  test(`${engine} D5-2: a disabled player origin yields focus to the library`, async t => {
    const { feed, panel, region } = await recovery(t, 'expired')
    await feed.evaluate(f => f.publish(['pending']))
    assert.equal(await panel.count(), 0)
    assert.ok(await region.evaluate(el => el === document.activeElement))
  })

  async function slowDownloads(t: TestContext) {
    const ui = await withDeviceShare(t)
    await ui.feed.evaluate(f => f.publish(['ready', 'portrait', 'landscape', 'otherGym', 'combined']))
    const transfers = await ui.page.evaluateHandle(() => {
      const bodies: { id: string; signal?: AbortSignal | null; finish: (empty: boolean) => void }[] = []
      const shares: File[][] = []
      // Resolve even after abort to simulate a late body from an earlier selection.
      window.fetch = async (url, init) => {
        const id = String(url).split('?clip=')[1]
        const response = new Response()
        response.blob = () => new Promise(resolve => {
          const tag = `${id}:${bodies.length}`
          bodies.push({ id, signal: init?.signal, finish: empty => resolve(new Blob(empty ? [] : [tag], { type: 'video/mp4' })) })
        })
        return response
      }
      Object.defineProperty(navigator, 'share', { value: async ({ files = [] }: ShareData) => { shares.push(files) } })
      return { bodies, shares }
    })
    await ui.button('Select').click()
    return {
      ...ui,
      requests: () => ui.device.evaluate(d => d.requests),
      bodies: () => transfers.evaluate(d => d.bodies.map(b => [b.id, b.signal?.aborted])),
      finish: (index: number, empty = false) => transfers.evaluate((d, args) => d.bodies[args.index].finish(args.empty), { index, empty }),
      shared: () => transfers.evaluate(d => Promise.all(d.shares.map(files => Promise.all(files.map(file => file.text()))))),
      toggle: (time: string) => ui.page.getByRole('button', { name: new RegExp(time) }).click(),
    }
  }

  test(`${engine} E6-1: only a successful empty list ends loading with the empty wall`, async t => {
    const { page, feed } = await withFeed(t)
    const loading = page.getByRole('status')
    assert.equal(await page.getByText('No clips yet.').count(), 0)
    assert.ok(await loading.isVisible())
    await feed.evaluate(f => f.publish(['foreign', 'unknown', 'expired']))
    assert.equal(await page.getByText('No clips yet.').count(), 0)
    assert.equal(await page.locator('section img').count(), 0)
    await feed.evaluate(f => f.publish([]))
    assert.equal(await loading.count(), 0)
    assert.ok(await page.getByText('No clips yet.').isVisible())
  })

  test(`${engine} E6-1: keep the visible card and selection when a newer date arrives`, async t => {
    const { page, feed } = await withFeed(t, 320, 568)
    await feed.evaluate(f => f.publish(['pending', 'landscape', 'yesterday']))
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('button', { name: /17:00/ }).click()
    const card = page.getByRole('button', { name: /19:42/ })
    const first = await card.elementHandle()
    await page.getByRole('region', { name: /newest/ }).evaluate(el => { el.scrollTop = 150 })
    const before = await card.boundingBox()
    await feed.evaluate(f => f.publish(['newer', 'untimed', 'untimed', 'landscape', 'yesterday']))
    assert.equal(await card.count(), 1)
    assert.ok(await card.evaluate((node, old) => node === old, first))
    assert.ok(await card.isEnabled())
    assert.equal(await page.locator('button[aria-pressed=true]').getAttribute('aria-label'), 'The Climb Seongsu, 17:00, Play clip')
    assert.deepEqual(await card.boundingBox(), before)
  })

  test(`${engine} E6-1: zero is not a known duration on the card or in the player`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => { f.provider.playback = () => new Promise(() => {}); f.publish(['zero']) })
    const card = page.getByRole('button', { name: /19:42/ })
    assert.equal(await card.innerText(), '')
    await card.click()
    assert.equal(await page.getByRole('slider').count(), 0)
    assert.doesNotMatch(await page.locator('output').innerText(), /\//)
  })

  test(`${engine} E6-1: a removed clip cannot restart when its ID returns`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['ready']))
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.locator('video').waitFor()
    await feed.evaluate(f => f.publish([]))
    assert.equal(await page.locator('video').count(), 0)
    await feed.evaluate(f => f.publish(['ready']))
    assert.deepEqual(await feed.evaluate(f => f.requests), ['one'])
    assert.equal(await page.locator('video').count(), 0)
  })

  test(`${engine} E6-1: a changed member never inherits a selected ID or its file`, async t => {
    const { page, feed, toggle, finish, bodies } = await slowDownloads(t)
    await toggle('19:42')
    await finish(0)
    await feed.evaluate(f => {
      Object.defineProperty(f.provider, 'member', { value: 'member-B' })
      f.publish(['switched', 'landscape'])
    })
    assert.equal(await page.locator('section button').count(), 1)
    assert.equal(await page.locator('[aria-pressed=true], footer').count(), 0)
    assert.deepEqual(await bodies(), [['one', true]])
  })

  test(`${engine} E6-2: pause hides an empty wall until retry succeeds`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish([]))
    await feed.evaluate(f => f.pause())
    assert.equal(await page.getByText('No clips yet.').count(), 0)
    await page.getByRole('button', { name: 'Retry sync' }).click()
    assert.ok(await page.getByRole('status').isVisible())
    await feed.evaluate(f => f.publish([]))
    assert.ok(await page.getByText('No clips yet.').isVisible())
  })

  test(`${engine} E6-2: pause closes the player and ignores late snapshots`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['ready']))
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.locator('video').waitFor()
    await feed.evaluate(f => { f.pause(); f.publish(['ready']) })
    assert.equal(await page.locator('video, section img').count(), 0)
    assert.ok(await page.getByRole('heading', { name: 'Sync paused' }).isVisible())
  })

  test(`${engine} E6-2: pause discards prepared and pending files before retry`, async t => {
    const { page, feed, button, toggle, finish, bodies, shared } = await slowDownloads(t)
    await toggle('19:42'); await toggle('17:00')
    await finish(0)
    await feed.evaluate(f => f.pause())
    assert.deepEqual(await bodies(), [['one', true], ['landscape', true]])
    assert.equal(await page.locator('section img, footer').count(), 0)
    await button('Retry sync').click()
    await finish(1)
    assert.equal(await page.locator('section img, footer').count(), 0)
    await feed.evaluate(f => f.publish(['ready']))
    await feed.evaluate(f => f.publish(['ready', 'landscape']))
    assert.ok(await page.getByText('01 selected').isVisible())
    await finish(2)
    await button('Download').click()
    assert.deepEqual(await shared(), [['one:2']])
  })

  test(`${engine} E6-1: replacing the feed waits for its own first result`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['ready']))
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.locator('video').waitFor()
    await feed.evaluate(async (f, path) => {
      const { mountLibrary }: typeof import('../src/features/library') = await import(path)
      mountLibrary(document.body, { ...f.provider })
    }, environment.libraryModule)
    assert.equal(await page.locator('video, section img').count(), 0)
    assert.ok(await page.getByRole('status').isVisible())
  })

  const four = ['one', 'portrait', 'landscape', 'other']
  test(`${engine}: queue admits one per completion and shares in selection order only on another press`, async t => {
    const { button, requests, finish, shared } = await slowDownloads(t)
    await button('Select all').click()
    assert.deepEqual(await requests(), four.slice(0, 2))
    await button('Download').click()
    await finish(1)
    assert.deepEqual(await requests(), four.slice(0, 3))
    await finish(2)
    assert.deepEqual(await requests(), four)
    await finish(3)
    assert.ok(await button('Preparing videos…').isDisabled())
    await finish(0)
    assert.ok(await button('Open share menu').isEnabled())
    assert.deepEqual(await shared(), [])
    await button('Open share menu').click()
    assert.deepEqual(await shared(), [['one:0', 'portrait:1', 'landscape:2', 'other:3']])
  })

  test(`${engine}: queue discards pending and active work and ignores a late body after reselection`, async t => {
    const { button, toggle, bodies, finish, requests, shared } = await slowDownloads(t)
    await button('Select all').click()
    await toggle('17:00')
    await toggle('19:42')
    assert.deepEqual(await bodies(), [['one', true], ['portrait', false], ['other', false]])
    await button('Download').click()
    await toggle('19:42')
    await finish(0)
    assert.deepEqual(await requests(), ['one', 'portrait', 'other'])
    await finish(1)
    assert.deepEqual(await requests(), ['one', 'portrait', 'other', 'one'])
    await finish(2)
    assert.equal(await button('Download').getAttribute('aria-busy'), 'true')
    await finish(3)
    await button('Download').click()
    assert.deepEqual(await shared(), [['one:3', 'portrait:1', 'other:2']])
  })

  test(`${engine}: queue stops at member exit even when both bodies arrive later`, async t => {
    const { feed, button, bodies, finish, requests } = await slowDownloads(t)
    await button('Select all').click()
    await feed.evaluate(async (f, file) => {
      const { mountLibrary }: typeof import('../src/features/library') = await import(file)
      mountLibrary(document.body, { ...f.provider, member: 'member-B' })
    }, environment.libraryModule)
    await finish(0); await finish(1)
    assert.deepEqual(await bodies(), [['one', true], ['portrait', true]])
    assert.deepEqual(await requests(), four.slice(0, 2))
  })

  test(`${engine}: queue distinguishes a comma ID and resets the previous prompt before a late grant`, async t => {
    const { button, toggle, hold, bodies, requests, finish, shared } = await slowDownloads(t)
    const release = await hold()
    await button('Select all').click()
    await button('Download').click()
    await toggle('15:11')
    assert.ok(await button('Download').isVisible(), 'a new selection must not inherit Preparing videos')
    assert.deepEqual(await requests(), ['one', 'portrait', four.join()])
    await release.evaluate(open => open())
    assert.deepEqual(await bodies(), [[four.join(), false]])
    await finish(0)
    await button('Download').click()
    assert.deepEqual(await shared(), [[`${four.join()}:0`]])
  })

  for (const stage of ['grant', 'body']) {
    test(`${engine}: queue times out a stalled ${stage} at 60s and retries without stale results`, async t => {
      const { page, button, hold, bodies, requests, finish, shared } = await slowDownloads(t)
      await page.clock.install()
      await page.clock.pauseAt(new Date(Date.now() + 5000))
      const release = await hold()
      await button('Select all').click()
      await button('Download').click()
      await page.clock.fastForward(30_000)
      if (stage === 'body') await release.evaluate(open => open())
      await page.clock.fastForward(29_999)
      assert.ok(await button('Preparing videos…').isVisible())
      assert.deepEqual(await requests(), four.slice(0, 2))
      await page.clock.fastForward(1)
      assert.deepEqual(await requests(), four)
      await page.clock.runFor(100)
      assert.ok(await page.getByRole('dialog', { name: 'Couldn’t save clips' }).isVisible(), stage)
      if (stage === 'grant') await release.evaluate(open => open())
      const offset = stage === 'body' ? 2 : 0
      assert.deepEqual(await bodies(), [...(offset ? [['one', true], ['portrait', true]] : []), ['landscape', false], ['other', false]])
      await finish(offset); await finish(offset + 1)
      assert.deepEqual(await shared(), [])
      await button('Back to selection').click()
      assert.deepEqual(await requests(), [...four, 'one', 'portrait'])
      if (offset) { await finish(0); await finish(1) }
      await finish(offset + 3); await finish(offset + 2)
      await button('Download').click()
      assert.deepEqual(await shared(), [[`one:${offset + 2}`, `portrait:${offset + 3}`, `landscape:${offset}`, `other:${offset + 1}`]])
    })
  }

  test(`${engine}: queue never shares a partial failure and reuses valid files on retry`, async t => {
    const { button, finish, requests, shared, prepared } = await slowDownloads(t)
    await button('Select all').click()
    await button('Download').click()
    await finish(0, true)
    assert.deepEqual(await requests(), four.slice(0, 3))
    await finish(1); await finish(3); await finish(2)
    assert.ok(await prepared())
    assert.deepEqual(await shared(), [])
    await button('Back to selection').click()
    assert.deepEqual(await requests(), [...four, 'one'])
    await finish(4)
    await button('Download').click()
    assert.deepEqual(await shared(), [['one:4', 'portrait:1', 'landscape:2', 'other:3']])
  })

  test(`${engine}: queue clears the ready prompt on cancellation and prepares a fresh reselection`, async t => {
    const { button, toggle, finish, shared, requests } = await slowDownloads(t)
    await toggle('19:42')
    await button('Download').click()
    await finish(0)
    assert.ok(await button('Open share menu').isVisible())
    await toggle('19:42'); await toggle('19:42')
    assert.ok(await button('Download').isVisible(), 'a canceled selection must lose its prompt')
    assert.deepEqual(await requests(), ['one', 'one'])
    await finish(1)
    assert.deepEqual(await shared(), [])
    await button('Download').click()
    assert.deepEqual(await shared(), [['one:1']])
  })

  test(`${engine}: queue aborts a streaming 403 before admitting the next clip`, async t => {
    const { button, device } = await withDeviceShare(t)
    const atAbort = await device.evaluateHandle(d => {
      const snapshots: string[][] = []
      window.fetch = async (url, init) => {
        if (!String(url).endsWith('?clip=one')) return new Promise<Response>(() => {})
        init?.signal?.addEventListener('abort', () => snapshots.push([...d.requests]))
        return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])) } }), { status: 403 })
      }
      return snapshots
    })
    await button('Select').click()
    await button('Select all').click()
    assert.deepEqual(await device.evaluate(d => d.requests), ['one', 'landscape', 'other'])
    assert.deepEqual(await atAbort.jsonValue(), [['one', 'landscape']])
  })

  test(`${engine}: a selected clip is prepared ahead so one Download press opens the share menu`, async t => {
    const { page, device, prepared } = await withDeviceShare(t)
    const download = page.getByRole('button', { name: 'Download', exact: true })
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    assert.ok(await download.isDisabled(), 'an empty selection cannot start a download')
    await page.getByRole('button', { name: /19:42/ }).click()
    assert.ok(await download.isEnabled(), 'a selected ready clip enables Download')
    assert.ok(await prepared(), 'selecting a clip prepares its file before Download is pressed')
    await download.click()
    assert.deepEqual(await device.evaluate(d => [d.requests, d.shares]), [['one'], [{ active: true, files: [['video/mp4', true]] }]],
      'one press shares the prepared file inside the same gesture')
    assert.ok(await download.isEnabled())
    assert.ok(await page.getByText('01 selected').isVisible())
    assert.equal(await page.getByText(/saved|complete|success|open share menu/i).count(), 0)
  })

  test(`${engine}: one Download press shares the ready clips of one date and drops a deselected clip`, async t => {
    const { page, device, prepared, button } = await withDeviceShare(t)
    await page.route(/clip=landscape$/, () => {})
    await button('Select').click()
    await page.getByRole('button', { name: /15:11/ }).click()
    const region = page.getByRole('region', { name: 'Your clips, newest date first' })
    await region.evaluate(el => { el.scrollTop = 0 })
    await page.waitForFunction(() => document.querySelectorAll('[aria-hidden=true] time').length === 0)
    const inFlight = page.waitForRequest(/clip=landscape$/, { timeout: 5000 }).then(() => true, () => false)
    await button('Select all').click()
    assert.ok(await inFlight, 'Select all starts preparing every selected clip')
    await page.getByRole('button', { name: /17:00/ }).click()
    assert.ok(await prepared(), 'the remaining selection finishes without the deselected clip')
    await button('Download').click()
    const result = await device.evaluate(d => ({ ...d, requests: [...d.requests].sort() }))
    assert.deepEqual(result.shares, [{ active: true, files: [['video/mp4', true], ['video/mp4', true]] }])
    assert.deepEqual(result.requests, ['landscape', 'one', 'other', 'yesterday'], 'preparing clips are never requested')
    assert.ok(result.aborted.includes('landscape'), 'the deselected clip request is aborted')
    assert.deepEqual(result.media.filter(id => id === 'one'), ['one'], 'a file kept in the selection is reused')
  })

  test(`${engine}: pressing Download while preparing shows progress and waits for a second press`, async t => {
    const { page, device, hold, button } = await withDeviceShare(t)
    const release = await hold()
    await button('Select').click()
    await page.getByRole('button', { name: /19:42/ }).click()
    assert.equal(await button('Download').getAttribute('aria-busy'), 'true', 'selecting a clip starts preparing it at once')
    await button('Download').click()
    await button('Preparing videos…').waitFor()
    assert.deepEqual(await device.evaluate(d => [d.requests, d.shares]), [['one'], []], 'a press before the file is ready never shares')
    await release.evaluate(open => open())
    await button('Open share menu').click()
    await button('Download').waitFor()
    assert.deepEqual(await device.evaluate(d => d.shares), [{ active: true, files: [['video/mp4', true]] }])
  })

  for (const [error, title] of [['AbortError', 'Download canceled'], ['DataError', 'Couldn’t save clips']]) {
    test(`${engine}: ${error} returns to the same selection and position`, async t => {
      const { page, prepared, button } = await withDeviceShare(t)
      await page.evaluate(name => Object.defineProperty(navigator, 'share', {
        configurable: true, value: async () => { throw new DOMException('', name) },
      }), error)
      await button('Select').click()
      await page.getByRole('button', { name: /15:11/ }).click()
      const region = page.getByRole('region', { name: 'Your clips, newest date first' })
      const y = await region.evaluate(el => el.scrollTop)
      assert.ok(y > 0)
      assert.ok(await prepared())
      await button('Download').click()
      const dialog = page.getByRole('dialog', { name: title })
      assert.ok(await dialog.isVisible(), 'the failed share shows its approved recovery dialog')
      const bounds = await dialog.boundingBox(), tray = await page.locator('main > footer').boundingBox()
      assert.ok(bounds && tray)
      assert.ok(bounds.y + bounds.height <= tray.y, 'the dialog sits above the tray')
      const treatment = await dialog.evaluate(el => {
        const panel = getComputedStyle(el)
        const part = (selector: string) => getComputedStyle(el.querySelector(selector) ?? el).fontSize
        return [panel.borderLeftWidth, panel.borderLeftColor, panel.borderTopWidth, part('h2'), part('small'), part('button')]
      })
      assert.deepEqual(treatment, ['1px', 'rgb(100, 103, 92)', '3px', '25px', '11px', '16px'],
        'the recovery uses the approved frame and type scale')
      await page.screenshot({ path: `${environment.shots}/${engine}-${error}.png` })
      await dialog.getByRole('button', { name: 'Back to selection' }).click()
      assert.equal(await dialog.count(), 0)
      assert.ok(await page.getByText('01 selected').isVisible())
      assert.equal(await region.evaluate(el => el.scrollTop), y)
      assert.ok(await button('Download').evaluate(el => el === document.activeElement))
    })
  }

  for (const fault of ['HTTP 403', 'empty video', 'non-video', 'unsupported files', 'unsupported files after an early press']) {
    test(`${engine}: ${fault} leaves the batch selected without a share action`, async t => {
      const { page, device, button, hold, prepared } = await withDeviceShare(t)
      const release = fault === 'unsupported files after an early press' ? await hold() : undefined
      const unsupported = fault === 'unsupported files' || !!release
      const checks = await page.evaluateHandle(() => [] as boolean[][])
      const other = /clip-test-pattern\.mp4\?clip=other$/
      if (unsupported) {
        await checks.evaluate(calls => Object.defineProperty(navigator, 'canShare', {
          configurable: true, value: ({ files = [] }: ShareData) => {
            calls.push(files.map(f => f instanceof File && f.type === 'video/mp4' && f.size > 0))
            return false
          },
        }))
      } else {
        await page.route(other, route => route.fulfill({
          status: fault === 'HTTP 403' ? 403 : 200,
          contentType: fault === 'non-video' ? 'text/html' : 'video/mp4',
          body: fault === 'empty video' ? '' : 'not a video',
        }))
      }
      await button('Select').click()
      await button('Select all').click()
      if (fault === 'HTTP 403' || fault === 'unsupported files') assert.ok(await prepared())
      await button('Download').click()
      if (release) {
        await button('Preparing videos…').waitFor()
        await release.evaluate(open => open())
        await button('Open share menu').waitFor()
        assert.deepEqual(await checks.jsonValue(), [], 'preparing files must wait for a second press')
        assert.deepEqual(await device.evaluate(d => d.shares), [])
        await button('Open share menu').click()
      }
      assert.deepEqual(await device.evaluate(d => d.shares), [], 'a failed batch must never share its remaining files')
      const dialog = page.getByRole('dialog', { name: 'Couldn’t save clips' })
      await dialog.or(button('Open share menu')).waitFor()
      assert.ok(await dialog.isVisible(), 'an invalid or unshareable batch offers recovery, not a share action')
      if (unsupported) assert.deepEqual(await checks.jsonValue(), [[true, true, true]], 'canShare checks all three prepared videos once')
      assert.deepEqual(await device.evaluate(d => d.shares), [])
      await button('Back to selection').click()
      assert.ok(await page.getByText('03 selected').isVisible())
    })
  }
  for (const grant of ['expired', 'denied']) {
    test(`${engine}: a grant that is ${grant} never requests the file`, async t => {
      const { page, feed } = await withDeviceShare(t)
      await feed.evaluate((feed, grant) => {
        const download = feed.provider.download
        feed.provider.download = async id => {
          const ready = await download?.(id)
          return ready?.status === 'ready' && grant === 'expired' ? { ...ready, validUntil: 0 } : { status: 'denied' }
        }
      }, grant)
      const requests: string[] = []
      page.on('request', request => { if (request.url().includes('?clip=')) requests.push(request.url()) })
      await page.getByRole('button', { name: 'Select', exact: true }).click()
      await page.getByRole('button', { name: 'Select all' }).click()
      await page.getByRole('button', { name: 'Download', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Couldn’t save clips' })
      await dialog.or(page.getByRole('button', { name: 'Open share menu' })).waitFor()
      assert.deepEqual(requests, [], 'an unusable authorization must not fetch media')
      assert.ok(await dialog.isVisible())
    })
  }

  test(`${engine}: a prepared batch cannot be shared after authorization expires`, async t => {
    const { page, device, prepared } = await withDeviceShare(t)
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('button', { name: 'Select all' }).click()
    assert.ok(await prepared())
    await page.clock.setFixedTime(new Date(Date.now() + 61000))
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    assert.deepEqual(await device.evaluate(d => d.shares), [], 'the expired batch must not reach the device')
    assert.ok(await page.getByRole('dialog', { name: 'Couldn’t save clips' }).isVisible())
  })

  test(`${engine} E6c: a 404 revokes a prepared file before sharing`, async t => {
    const { page, device, prepared, button } = await withDeviceShare(t)
    await page.clock.install()
    const member = await page.evaluateHandle(async ({ file, library, ready }) => {
      const { memberClipFeed }: typeof import('../src/features/library/member-clip-feed') = await import(file)
      const { mountLibrary }: typeof import('../src/features/library') = await import(library)
      const feed = memberClipFeed()
      const headers = { Date: new Date(ready.expiresAt - 8000).toUTCString(), 'Content-Type': 'video/mp4' }
      let release = () => {}
      const delay = new Promise<void>(resolve => { release = resolve })
      window.fetch = async url => {
        if (url === '/api/clips') { await delay; return Response.json({ clips: [ready] }, { headers: { Date: headers.Date } }) }
        return new Response('video', { headers, status: String(url).includes('use=playback') ? 404 : 200 })
      }
      mountLibrary(document.body, feed)
      return { release, feed }
    }, { file: environment.memberFeedModule, library: environment.libraryModule, ready })
    await page.clock.fastForward(7000)
    await member.evaluate(m => m.release())
    await button('Select').click()
    await button('Select all').click()
    assert.ok(await prepared())
    await button('Download').click()
    assert.equal(await device.evaluate(d => d.shares.length), 1)
    assert.deepEqual(await member.evaluate((m, id) => m.feed.playback(id), id), { status: 'denied' })
    await button('Download').click()
    assert.equal(await device.evaluate(d => d.shares.length), 1)
  })

  for (const change of ['clock rollback', 'member switch']) {
    test(`${engine} E6c: do not share prepared files after ${change}`, async t => {
      const { page, feed, device, prepared, button } = await withDeviceShare(t)
      await page.clock.install()
      await button('Select').click()
      await button('Select all').click()
      assert.ok(await prepared())
      if (change === 'member switch') await feed.evaluate(f => Object.defineProperty(f.provider, 'member', { value: 'other' }))
      else {
        await page.clock.setSystemTime(Date.now() - 86_400_000)
        await page.clock.fastForward(61_000)
      }
      await button('Download').click()
      assert.deepEqual(await device.evaluate(d => d.shares), [])
    })
  }

  test(`${engine}: removing a selected clip drops a late grant before requesting any file`, async t => {
    const { page, feed, device, hold, button } = await withDeviceShare(t)
    const grant = await feed.evaluateHandle(f => {
      const download = f.provider.download
      if (!download) throw Error('Missing download provider')
      let signal: AbortSignal | undefined
      f.provider.download = (id, request) => { signal = request; return download(id) }
      return () => signal?.aborted
    })
    const release = await hold()
    await button('Select').click()
    await page.getByRole('button', { name: /19:42/ }).click()
    await button('Download').click()
    await button('Preparing videos…').waitFor()
    await feed.evaluate(feed => feed.publish(['yesterday']))
    await page.getByText('00 selected').waitFor()
    assert.equal(await grant.evaluate(aborted => aborted()), true)
    await release.evaluate(open => open())
    const media = await device.evaluate(async d => { await new Promise(resolve => setTimeout(resolve, 0)); return d.media })
    assert.deepEqual(media, [], 'a grant arriving after removal must not fetch media')
  })
  test(`${engine}: snapshots upgrade the same thumbnail in place and exclude foreign or expired clips`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['pending', 'foreign', 'unknown', 'expired']))
    const card = page.getByRole('button', { name: /19:42/ })
    assert.equal(await card.count(), 1, 'the first owned thumbnail appears automatically')
    assert.ok(await card.isDisabled()); assert.match(await card.innerText(), /Preparing/)
    assert.equal(await page.locator('main img:not([alt="ChalkCut"])').count(), 1)
    const original = await card.elementHandle(), bounds = await card.boundingBox()
    await page.screenshot({ path: `${environment.shots}/${engine}-preparing.png` })
    await feed.evaluate(feed => feed.publish(['ready', 'ready', 'foreign', 'unknown', 'expired']))
    assert.equal(await card.count(), 1); assert.ok(await card.isEnabled())
    assert.equal(await card.innerText(), '0:08')
    assert.ok(await card.evaluate((node, first) => node === first, original))
    assert.deepEqual(await card.boundingBox(), bounds)
    const requests = await page.evaluate(() => performance.getEntriesByType('resource').map(r => r.name))
    assert.ok(!requests.some(url => url.includes('forbidden-thumbnail')))
  })

  test(`${engine}: Select all follows the visible date, skips preparing, and survives replacement snapshots`, async t => {
    const { page, feed } = await withFeed(t)
    const keys = ['pendingTwo', 'ready', 'otherGym', 'yesterday', 'older'] satisfies Parameters<TestFeed['publish']>[0]
    await feed.evaluate((feed, keys) => feed.publish(keys), keys)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    assert.equal(await button('Select').count(), 1, 'ready clips enable selection mode')
    await button('Select').click(); await button('Select all').click()
    const picked = page.locator('button[aria-pressed=true]')
    assert.equal(await picked.count(), 2)
    assert.ok(await page.getByRole('button', { name: /Preparing/ }).isDisabled())
    await feed.evaluate((feed, keys) => feed.publish(keys), keys)
    assert.equal(await picked.count(), 2)
    const region = page.getByRole('region', { name: 'Your clips, newest date first' })
    await region.evaluate(el => { const headers = el.querySelectorAll('section h2'); el.scrollTop += headers[2].getBoundingClientRect().top - el.getBoundingClientRect().top - 70 })
    await button('Select all').click()
    assert.equal(await picked.count(), 1)
    assert.match(await picked.getAttribute('aria-label') ?? '', /15:11/)
    assert.equal(await page.locator('[aria-hidden=true] time').count(), 3)
    await page.screenshot({ path: `${environment.shots}/${engine}-selection.png` })
    await button('Done').click(); await button('Select').click()
    assert.equal(await picked.count(), 0)
  })

  test(`${engine}: player starts muted inline, seeks on the film, and restores the list position`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['ready', 'otherGym', 'yesterday', 'older']))
    const opener = page.getByRole('button', { name: /15:11/ })
    await opener.scrollIntoViewIfNeeded()
    const region = page.getByRole('region', { name: 'Your clips, newest date first' })
    const y = await region.evaluate(el => el.scrollTop)
    assert.ok(y > 0)
    await opener.click()
    assert.equal(await page.getByRole('dialog').count(), 1, 'a ready card opens its player')
    const video = page.locator('video')
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
    assert.deepEqual(await video.evaluate((v: HTMLVideoElement) => [v.muted, v.playsInline, v.videoWidth, v.videoHeight]), [true, true, 240, 320])
    const film = await video.boundingBox()
    assert.ok(film)
    assert.ok(Math.abs(film.width / film.height - 0.75) < .01)
    const seek = page.getByRole('slider', { name: 'Seek through clip' }), rail = await seek.boundingBox()
    assert.ok(rail)
    assert.equal(rail.width, 44); assert.ok(Math.abs(rail.height - film.height / 2) < 1)
    assert.ok(Math.abs((film.x + film.width) - (rail.x + rail.width / 2 + 4) - 23) < 1)
    await page.getByRole('button', { name: 'Pause clip' }).click()
    await seek.fill('4')
    assert.ok(Math.abs(await video.evaluate((v: HTMLVideoElement) => v.currentTime) - 4) < .2)
    await page.screenshot({ path: `${environment.shots}/${engine}-player.png` })
    await page.getByRole('button', { name: 'Close clip player' }).click()
    assert.equal(await video.count(), 0)
    assert.equal(await region.evaluate(el => el.scrollTop), y)
    assert.ok(await opener.evaluate(el => el === document.activeElement))
  })

  test(`${engine}: Retry sync retains selection and reconnects without duplicating cards`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['ready']))
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('button', { name: /19:42/ }).click()
    await feed.evaluate(feed => feed.pause())
    assert.equal(await page.getByRole('heading', { name: 'Sync paused' }).count(), 1, 'a disconnected feed offers recovery')
    await page.getByRole('button', { name: 'Retry sync' }).click()
    assert.equal(await feed.evaluate(feed => feed.connections), 2)
    await feed.evaluate(feed => feed.publish(['ready', 'ready']))
    assert.equal(await page.getByRole('button', { name: /19:42/ }).count(), 1)
    assert.equal(await page.getByRole('button', { name: /19:42/ }).getAttribute('aria-pressed'), 'true')
  })

  test(`${engine}: an expired playback link is refreshed for the same clip and seek position`, async t => {
    const { page, feed } = await withFeed(t)
    await page.clock.install()
    await feed.evaluate(feed => { feed.publish(['ready']) })
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2)
    await page.getByRole('slider').fill('4')
    await page.clock.fastForward(61000)
    assert.equal(await page.getByRole('button', { name: 'Refresh link' }).count(), 1, 'expired grants must not continue playing')
    assert.equal(await page.locator('video[src]').count(), 0)
    await page.getByRole('button', { name: 'Refresh link' }).click()
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) >= 4)
    assert.deepEqual(await feed.evaluate(feed => feed.requests), ['one', 'one'])
  })

  for (const reason of ['denied playback', 'revoked snapshot', 'retention deadline']) {
    test(`${engine}: ${reason} hides the media and removes its thumbnail before returning`, async t => {
      const { page, feed } = await withFeed(t)
      await page.clock.install()
      await feed.evaluate((feed, reason) => {
        if (reason === 'denied playback') feed.provider.playback = async () => ({ status: 'denied' })
        feed.publish(['ready'])
      }, reason)
      await page.getByRole('button', { name: /19:42/ }).click()
      if (reason !== 'denied playback') {
        await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2)
        if (reason === 'revoked snapshot') await feed.evaluate(feed => feed.publish([]))
        else await page.clock.fastForward(86401000)
      }
      assert.equal(await page.getByRole('heading', { name: 'Clip no longer available' }).count(), 1, 'denial provides a safe return to the list')
      assert.equal(await page.locator('video, main img:not([alt="ChalkCut"])').count(), 0)
      await page.getByRole('button', { name: 'Back to library' }).click()
      if (reason !== 'revoked snapshot') {
        assert.equal(await page.getByText('No clips yet.').count(), 0)
        await feed.evaluate(f => f.publish([]))
      }
      assert.ok(await page.getByText('No clips yet.').isVisible())
      assert.equal(await page.getByRole('dialog').count(), 0)
    })
  }

  test(`${engine}: selection marks match the thumbnail edge and Preparing remains readable on bright images`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['ready', 'pendingTwo', 'otherGym']))
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const card = page.getByRole('button', { name: /19:42/ })
    await card.click()
    assert.equal(await card.evaluate(el => getComputedStyle(el).outlineColor), 'rgb(212, 255, 39)', 'selected thumbnail has the lime outline')
    assert.equal(await card.evaluate(el => getComputedStyle(el).outlineWidth), '2px')
    assert.equal(await page.getByText('•••').evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 24), true)
    const pending = page.getByRole('button', { name: /Preparing/ })
    assert.ok(await pending.locator('img').evaluate(el => parseFloat(getComputedStyle(el).opacity) < 1))
    await page.screenshot({ path: `${environment.shots}/${engine}-grid.png` })
  })

  test(`${engine}: player navigation skips preparing clips, preserving the opening card on close`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['ready', 'pendingTwo', 'yesterday']))
    const first = page.getByRole('button', { name: /19:42/ })
    await first.click()
    const next = page.getByRole('button', { name: 'Next clip' })
    assert.equal(await next.count(), 1, 'the player exposes ready neighbors')
    await next.click()
    assert.ok(await page.getByRole('dialog').getByText('15:11').isVisible())
    assert.ok(await next.isDisabled())
    await page.getByRole('button', { name: 'Previous clip' }).click()
    assert.ok(await page.getByRole('dialog').getByText('19:42').isVisible())
    await page.keyboard.press('Escape'); assert.ok(await first.evaluate(el => el === document.activeElement))
  })

  test(`${engine}: switching members clears the prior collection before the next snapshot`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['ready']))
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2)
    await feed.evaluate(async (feed, file) => {
      const { mountLibrary }: typeof import('../src/features/library') = await import(file)
      mountLibrary(document.body, { ...feed.provider, member: 'member-B' })
    }, environment.libraryModule)
    assert.equal(await page.locator('video, main img:not([alt="ChalkCut"])').count(), 0, 'switching accounts must immediately hide all previous media')
    assert.ok(await page.getByRole('status').isVisible())
    await feed.evaluate(f => f.publish([]))
    assert.ok(await page.getByText('No clips yet.').isVisible())
  })

  test(`${engine}: an already expired grant never attaches a video URL`, async t => {
    const { page, feed } = await withFeed(t)
    await page.clock.install()
    await page.clock.pauseAt(new Date(Date.now() + 5000))
    const requested: string[] = []
    page.on('request', r => requested.push(r.url()))
    await feed.evaluate(feed => {
      feed.provider.playback = async () => ({ status: 'ready', url: '/obsolete-media', validUntil: 0 })
      feed.publish(['ready'])
    })
    await page.locator('section button').dispatchEvent('click')
    assert.equal(await page.getByRole('button', { name: 'Refresh link' }).count(), 1, 'the expired grant is rejected before any timer runs')
    assert.ok(!requested.some(u => u.endsWith('/obsolete-media')))
  })

  test(`${engine}: an offline playback request returns to Retry sync without losing the card`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => {
      feed.provider.playback = () => Promise.reject(new Error('offline'))
      feed.publish(['ready'])
    })
    await page.getByRole('button', { name: /19:42/ }).click()
    assert.equal(await page.getByRole('button', { name: 'Retry sync' }).count(), 1, 'a failed media request has a usable recovery action')
    assert.equal(await page.locator('video').count(), 0)
    await page.getByRole('button', { name: 'Retry sync' }).click()
    assert.ok(await page.getByRole('button', { name: /19:42/ }).isVisible())
    assert.equal(await feed.evaluate(f => f.connections), 2)
  })

  test(`${engine} E6-1: a new member gets a fresh thumbnail even for the same ID`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['ready']))
    const image = await page.locator('section img').elementHandle()
    await feed.evaluate(f => {
      Object.defineProperty(f.provider, 'member', { value: 'member-B' })
      f.publish(['switched'])
    })
    assert.ok(await page.getByRole('button', { name: /12:00/ }).isVisible())
    assert.equal(await image.evaluate(el => el.isConnected), false)
  })

  test(`${engine}: selection tray uses the compact Download hold without claiming a save`, async t => {
    const { page, feed } = await withFeed(t, 800, 1280)
    await feed.evaluate(feed => feed.publish(['ready', 'pendingTwo', 'otherGym']))
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('button', { name: 'Select all' }).click()
    const button = page.getByRole('button', { name: 'Download' })
    assert.ok(await button.isDisabled())
    assert.equal(await button.locator('[aria-hidden]').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(212, 255, 39)', 'the download hold uses the approved lime fill')
    const bounds = await button.boundingBox()
    assert.ok(bounds && bounds.height < 60)
    await page.screenshot({ path: `${environment.shots}/${engine}-800-grid.png` })
  })

  test(`${engine}: the album pairs a portrait thumbnail with two stacked landscape cards`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(feed => feed.publish(['ready', 'portrait', 'pendingTwo', 'landscape']))
    const photos = page.locator('section button img')
    const [hero, portrait, pending, landscape] = await Promise.all([0, 1, 2, 3].map(i => photos.nth(i).boundingBox()))
    assert.ok(hero && portrait && pending && landscape)
    assert.equal(hero.width, 390)
    assert.ok(portrait.height > portrait.width, 'the approved portrait column is taller than it is wide')
    assert.equal(pending.y, portrait.y); assert.equal(pending.x, landscape.x)
    assert.ok(Math.abs(portrait.y + portrait.height - landscape.y - landscape.height) <= 2)
    await page.screenshot({ path: `${environment.shots}/${engine}-album.png` })
  })

  test(`${engine}: failed media delivery offers Retry sync instead of an empty player`, async t => {
    const { page, feed } = await withFeed(t)
    await page.route('**/clip-test-pattern.mp4', route => route.abort())
    await feed.evaluate(feed => feed.publish(['ready']))
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.waitForFunction(() => document.querySelector('video')?.error || document.querySelector('dialog h2'))
    assert.equal(await page.getByRole('button', { name: 'Retry sync' }).count(), 1, 'a media error returns to recovery')
  })

  test(`${engine}: selection mode ends when the last playable clip expires`, async t => {
    const { page, feed } = await withFeed(t)
    await page.clock.install()
    await feed.evaluate(feed => feed.publish(['ready']))
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('button', { name: /19:42/ }).click()
    assert.ok(await page.getByText('01 selected').isVisible())

    await page.clock.fastForward(86401000)
    assert.equal(await page.getByText('No clips yet.').count(), 0)
    assert.equal(await page.locator('section img, footer').count(), 0)
    await feed.evaluate(f => f.publish([]))
    assert.ok(await page.getByText('No clips yet.').isVisible())
    assert.equal(await page.getByRole('button', { name: 'Download' }).count(), 0, 'an empty library cannot keep the selection tray')
    assert.equal(await page.getByText('00 selected').count(), 0)
  })

  test(`${engine}: the same untimed card starts and stops playback as readiness changes`, async t => {
    const { page, feed } = await withFeed(t)
    const card = page.getByRole('button', { name: /19:42/ })
    await feed.evaluate(f => f.publish(['pending']))
    const original = await card.elementHandle()
    assert.ok(await card.isDisabled())
    await feed.evaluate(f => f.publish(['untimed', 'untimed']))
    assert.equal(await card.count(), 1)
    assert.ok(await card.evaluate((node, first) => node === first, original))
    assert.ok(await card.isEnabled(), 'a ready original needs no duration')
    await card.click()
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
    await feed.evaluate(f => f.publish(['pending']))
    assert.equal(await page.locator('video').count(), 0)
    assert.ok(await card.evaluate((node, first) => node === first, original))
    assert.ok(await card.isDisabled())
    await feed.evaluate(f => f.publish(['untimed']))
    assert.equal(await page.getByRole('dialog').count(), 0, 'a later snapshot must not restart playback')
    assert.deepEqual(await feed.evaluate(f => f.requests), ['one'])
  })

  test(`${engine}: a timed clip returning to preparing loses its open player`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['ready']))
    await page.getByRole('button', { name: /19:42/ }).click()
    await page.locator('video').waitFor({ state: 'attached' })
    await feed.evaluate(f => f.publish(['timedPending']))
    assert.equal(await page.locator('video').count(), 0, 'preparing revokes the open video even with a duration')
    assert.ok(await page.getByRole('button', { name: /19:42, Preparing/ }).isDisabled())
    assert.equal(await page.getByRole('button', { name: 'Select' }).count(), 0)
  })

  test(`${engine}: individual selection downloads an untimed original and forgets it on downgrade`, async t => {
    const { page, feed, device, button, prepared } = await withDeviceShare(t)
    await feed.evaluate(f => f.publish(['untimed', 'otherGym']))
    await button('Select').click()
    const card = page.getByRole('button', { name: /19:42/ })
    assert.equal(await card.getAttribute('aria-pressed'), 'false')
    await card.click()
    assert.equal(await card.getAttribute('aria-pressed'), 'true')
    assert.ok(await prepared())
    await button('Download').click()
    assert.deepEqual(await device.evaluate(d => [d.requests, d.shares[0]?.files]), [['one'], [['video/mp4', true]]])
    await feed.evaluate(f => f.publish(['timedPending', 'otherGym']))
    assert.ok(await page.getByText('00 selected').isVisible())
    assert.ok(await button('Download').isDisabled())
    await feed.evaluate(f => f.publish(['untimed', 'otherGym']))
    assert.equal(await card.getAttribute('aria-pressed'), 'false')
  })

  test(`${engine}: Select all and Download use readiness even when durations suggest the opposite`, async t => {
    const { page, feed, device, button, prepared } = await withDeviceShare(t)
    await feed.evaluate(f => f.publish(['untimed', 'timedPendingTwo', 'otherGym']))
    await button('Select').click()
    await button('Select all').click()
    assert.deepEqual(await device.evaluate(d => d.requests), ['one', 'other'])
    const pending = page.getByRole('button', { name: /18:00/ })
    assert.ok(await pending.isDisabled())
    assert.equal(await pending.getAttribute('aria-pressed'), null)
    assert.ok(await page.getByText('02 selected').isVisible())
    await feed.evaluate(f => f.publish(['untimed', 'timedPendingTwo', 'otherGym']))
    assert.ok(await page.getByText('02 selected').isVisible())
    assert.ok(await prepared())
    await button('Download').click()
    assert.deepEqual(await device.evaluate(d => d.shares[0]?.files), [['video/mp4', true], ['video/mp4', true]])
  })

  test(`${engine}: an untimed ready card omits its badge while a timed preparing card stays marked`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['untimed', 'timedPendingTwo', 'landscape']))
    await page.screenshot({ path: `${environment.shots}/${engine}-readiness.png` })
    assert.equal(await page.getByRole('button', { name: /19:42/ }).innerText(), '')
    assert.match(await page.getByRole('button', { name: /18:00/ }).innerText(), /Preparing/)
    assert.equal(await page.getByRole('button', { name: /17:00/ }).innerText(), '0:08')
  })

  test(`${engine}: switching to an untimed clip clears the previous total and seek range`, async t => {
    const { page, feed } = await withFeed(t)
    await feed.evaluate(f => f.publish(['untimed', 'timedPendingTwo', 'landscape']))
    await page.getByRole('button', { name: /17:00/ }).click()
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
    assert.match(await page.locator('output').innerText(), / \/ 0:08$/)
    assert.equal(await page.getByRole('slider').getAttribute('max'), '8')
    await feed.evaluate(f => { f.provider.playback = () => new Promise(() => {}) })
    await page.getByRole('button', { name: 'Previous clip' }).click()
    assert.ok(await page.getByRole('dialog').getByText('19:42').isVisible())
    assert.equal(await page.locator('output').textContent(), '0:00')
    assert.equal(await page.locator('input[type=range]').count(), 0)
  })

  for (const key of ['untimed', 'reported'] as const) {
    test(`${engine}: ${key} playback uses the real duration for both time and seek range`, async t => {
      const { page, feed } = await withFeed(t)
      let release = () => {}
      const gate = new Promise<void>(resolve => { release = resolve })
      await page.route('**/clip-test-pattern.mp4', async route => { await gate; await route.continue() })
      await feed.evaluate((f, key) => f.publish([key]), key)
      const card = page.getByRole('button', { name: /19:42/ })
      if (key === 'reported') assert.equal(await card.innerText(), '1:15')
      assert.ok(await card.isEnabled()); await card.click()
      const video = page.locator('video'), output = page.locator('output'), seek = page.getByRole('slider')
      await video.waitFor({ state: 'attached' })
      try {
        await page.screenshot({ path: `${environment.shots}/${engine}-${key}-waiting.png` })
        assert.equal(await output.innerText(), key === 'reported' ? '0:00 / 1:15' : '0:00')
        assert.deepEqual(await seek.evaluateAll(nodes => nodes.map(n => n.getAttribute('max'))), key === 'reported' ? ['75'] : [])
      } finally { release() }
      await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0)
      await page.getByRole('button', { name: 'Pause clip' }).click()
      await page.screenshot({ path: `${environment.shots}/${engine}-${key}-loaded.png` })
      assert.match(await output.innerText(), / \/ 0:08$/)
      assert.equal(await seek.getAttribute('max'), '8')
      await seek.fill('4')
      assert.ok(Math.abs(await video.evaluate((v: HTMLVideoElement) => v.currentTime) - 4) < .2)
      await assert.doesNotReject(page.getByText('0:04 / 0:08', { exact: true }).waitFor({ timeout: 3000 }),
        'the elapsed time must follow a seek even when paused')
    })
  }

  const stored = Date.parse('2026-12-01T16:00:00Z'), expiresAt = stored + 168 * 3600_000
  const serverTime = expiresAt - 30_000
  async function memberSession(t: TestContext, skew = 0) {
    const page = await pageFor(t)
    await page.clock.install({ time: serverTime + skew - 60_000 })
    await page.clock.pauseAt(serverTime + skew)
    const session = await page.evaluateHandle(async ([file, view]) => {
      const { memberClipFeed }: typeof import('../src/features/library/member-clip-feed') = await import(file)
      const { visibleClips }: typeof import('../src/features/clip-feed') = await import(view)
      const requests: Request[] = [], events: (ReturnType<typeof visibleClips> | string)[] = []
      let respond: (response: Response) => void, offline: () => void
      window.fetch = (url, init) => new Promise((resolve, reject) => {
        requests.push(new Request(url, init))
        respond = resolve
        offline = reject
      })
      const feed = memberClipFeed()
      let current: Parameters<typeof visibleClips>[0] = []
      const visible = () => visibleClips(current, feed.member)
      const subscribe = () => feed.subscribe(({ clips }) => {
        current = clips
        events.push(visible())
      }, () => events.push('paused'), () => events.push('unauthorized'))
      const stop = subscribe()
      let finish: () => void
      function hold(clips: unknown[] = [], at = Date.now()) {
        const response = Response.json({}, { headers: { Date: new Date(at).toUTCString() } })
        const body = new Promise(resolve => { finish = () => resolve({ clips }) })
        response.json = async () => body
        respond(response)
      }
      return { feed, requests, events, visible, get current() { return current }, stop, subscribe, hold, get finish() { return finish },
        get offline() { return offline }, get respond() { return respond } }
    }, [environment.memberFeedModule, environment.clipFeedModule])
    const reply = (clips: unknown[], at = serverTime) => session.evaluate((s, { clips, at }) =>
      s.respond(Response.json({ clips }, { headers: { Date: new Date(at).toUTCString() } })), { clips, at })
    const media = (id: string) => session.evaluate((s, id) => Promise.all([s.feed.playback(id), s.feed.download?.(id)]), id)
    async function check(use: 'playback' | 'download') {
      const attempt = await session.evaluateHandle((s, { id, use }) => {
        const controller = new AbortController()
        const grant = use === 'download' ? s.feed.download?.(id, controller.signal) : s.feed.playback(id)
        return { grant, controller, request: s.requests[s.requests.length - 1], respond: s.respond, offline: s.offline }
      }, { id, use })
      const answer = (status: number, at: number, type = 'video/mp4') => attempt.evaluate((a, { status, at, type }) => {
        const headers = new Headers({ 'Content-Type': type, Date: new Date(at).toUTCString() })
        a.respond(new Response(null, { status, headers }))
      }, { status, at, type })
      return { attempt, answer, result: () => attempt.evaluate(a => a.grant) }
    }
    return { session, reply, media, check, tick: (ms: number) => page.clock.fastForward(ms), events: () => session.evaluate(s => s.events) }
  }

  test(`${engine} E6b: one uncached request, then five seconds after completion`, async t => {
    const { session, tick, reply, events } = await memberSession(t)
    const calls = () => session.evaluate(s => s.requests.map(r => [r.method, r.url.replace(location.origin, ''), r.cache, r.redirect]))
    const request = ['GET', '/api/clips', 'no-store', 'error']
    assert.deepEqual(await calls(), [request])
    await tick(8000)
    assert.deepEqual(await calls(), [request])
    await reply([])
    assert.deepEqual(await events(), [[]])
    await tick(4999)
    assert.deepEqual(await calls(), [request])
    await tick(1)
    assert.deepEqual(await calls(), [request, request])
  })

  const id = '등반 +&=?/#', pending = { id, gym: 'theclimb-seongsu', capturedAt: '2026-12-01T15:00:00.000Z', status: 'preparing' }
  const ready = { ...pending, status: 'ready', expiresAt }
  async function restoredLibrary(t: TestContext) {
    const page = await pageFor(t)
    await page.clock.install({ time: serverTime - 60_000 })
    await page.clock.pauseAt(serverTime)
    const api = await page.evaluateHandle(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      const lists: { request: Request; resolve: (response: Response) => void }[] = []
      const state = { lists, checks: 0, signedIn: true, downloads: [] as Request[], logouts: [] as typeof lists, hold: false }
      window.fetch = async (url, init) => {
        if (url === '/api/session') {
          state.checks++
          return new Response(null, state.signedIn ? { status: 204 } : { status: 401, headers: { 'X-Sign-In': 'enabled' } })
        }
        // Allow late responses even if the old subscription has already been aborted.
        if (url === '/api/clips') return new Promise(resolve => lists.push({ request: new Request(url, init), resolve }))
        if (url === '/api/session/logout') return new Promise(resolve => state.logouts.push({ request: new Request(url, init), resolve }))
        state.downloads.push(new Request(url, init))
        if (state.hold) return new Promise<Response>(() => {})
        if (!state.signedIn) return new Response(null, { status: 401 })
        return new Response('video', { headers: { 'Content-Type': 'video/mp4' } })
      }
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      return state
    })
    await page.locator('h1').waitFor()
    const reply = (clips: unknown[], status = 200, index = -1) => api.evaluate((s, { clips, status, index }) => {
      s.lists.at(index)?.resolve(Response.json({ clips }, { status, headers: { Date: new Date().toUTCString() } }))
    }, { clips, status, index })
    const calls = () => api.evaluate(s => s.lists.map(l => l.request.signal.aborted))
    const hide = (hidden: boolean) => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
      document.dispatchEvent(new Event('visibilitychange'))
      return document.querySelectorAll('video, section img, footer, dialog').length
    }, hidden)
    const select = async () => {
      await page.getByRole('button', { name: 'Select', exact: true }).click()
      await page.locator('section button').click()
    }
    return { page, api, reply, calls, hide, select, tick: (ms: number) => page.clock.fastForward(ms) }
  }

  const signOut = { name: 'Sign out', exact: true }
  const login = { name: 'Sign in with Google' }
  const retryLogout = { name: 'Retry sign out' }
  const privateView = 'video, section, footer, dialog, [aria-pressed=true]'

  test(`${engine} C9b: public entrance has no account controls`, async t => {
    const page = await pageFor(t)
    await page.goto(new URL('/?entrance=qr', page.url()).href)
    await page.getByRole('button', { name: 'View clips' }).click()
    assert.deepEqual(await page.getByRole('button').allTextContents(), ['Back to check-in'])
  })

  test(`${engine} C9b: empty library signs out by keyboard and back requires login`, async t => {
    const page = await pageFor(t, 320, 568)
    const button = page.getByRole('button', signOut)
    assert.ok(await button.isVisible())
    const box = await button.boundingBox()
    assert.ok(box && box.width >= 44 && box.height >= 44 && box.x + box.width <= 320)
    const requests: string[] = []
    await page.route('**/api/session/logout', route => {
      const req = route.request()
      requests.push([req.method(), req.headers()['x-checkin-action'], req.postData()].join(':'))
      return route.fulfill({ status: 204 })
    })
    await page.route('**/api/session', route => route.fulfill({ status: 401, headers: { 'X-Sign-In': 'enabled' } }))
    await button.press('Enter')
    await page.getByRole('button', login).waitFor({ timeout: 3000 })
    assert.deepEqual(requests, ['POST:sign-out:'])
    await page.goto(new URL('/', page.url()).href)
    await page.goBack()
    await page.getByRole('button', login).waitFor({ timeout: 3000 })
    assert.equal(await page.getByText('No clips yet.').count(), 0)
  })

  test(`${engine} C9b: sign out drops prepared files, selection and late polls before the response`, async t => {
    const { page, api, tick, reply, select, calls, hide } = await restoredLibrary(t)
    await reply([ready])
    assert.ok(await page.getByRole('button', signOut).isVisible())
    await select()
    await page.locator('footer button[aria-busy=false]').waitFor()
    await tick(5000)
    await page.getByRole('button', signOut).click()
    assert.equal(await page.locator(privateView).count(), 0)
    assert.deepEqual(await api.evaluate(s => s.downloads.map(r => r.signal.aborted)), [true])
    assert.deepEqual(await calls(), [true, true])
    await reply([ready])
    await hide(true)
    await hide(false)
    await page.getByText('Signing out…').waitFor({ timeout: 3000 })
    await api.evaluate(s => s.logouts[0].resolve(new Response(null, { status: 500 })))
    assert.ok(await page.getByRole('button', retryLogout).isVisible())
    await tick(10_000)
    assert.deepEqual(await calls(), [true, true])
    assert.equal(await page.locator(privateView).count(), 0)
    assert.equal(await page.getByRole('button', login).count(), 0)
  })

  async function blockStorage(tab: import('playwright').Page) {
    const block = () => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError') } }) }
    await tab.addInitScript(block)
    await tab.evaluate(block)
  }

  for (const storage of ['available', 'blocked']) test(`${engine} C9b: failed logout stays masked through back and retries until 204 (storage ${storage})`, async t => {
    const page = await pageFor(t)
    if (storage === 'blocked') await blockStorage(page)
    let attempts = 0
    await page.route('**/api/session/logout', route => {
      if (++attempts === 1) return route.abort()
      return route.fulfill({ status: attempts === 2 ? 200 : 204 })
    })
    await page.getByRole('button', signOut).click()
    await page.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    await page.goto(new URL('/', page.url()).href)
    await page.goBack()
    await page.getByRole('button', retryLogout).or(page.getByText('No clips yet.')).waitFor({ timeout: 3000 })
    assert.equal(await page.locator(privateView).count(), 0)
    await page.getByRole('button', retryLogout).click()
    await page.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    assert.ok(await page.getByRole('alert').isVisible())
    assert.ok(await page.getByRole('button', retryLogout).evaluate(node => node === document.activeElement))
    await page.route('**/api/session', route => route.fulfill({ status: 401, headers: { 'X-Sign-In': 'enabled' } }))
    await page.keyboard.press('Enter')
    await page.getByRole('button', login).waitFor({ timeout: 3000 })
    assert.equal(attempts, 3)
  })

  async function logoutTabs(t: TestContext, storage: string, clock = false) {
    const page = await pageFor(t)
    const other = await page.context().newPage()
    // One clock drives every tab of the context. Install it before the second tab loads its timers.
    if (clock) await page.context().clock.install()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let signedIn = true
    await page.context().route('**/api/session/logout', async route => {
      await gate
      signedIn = false
      await route.fulfill({ status: 204 })
    })
    for (const tab of [page, other]) {
      if (storage === 'blocked') await blockStorage(tab)
      await tab.route('**/api/session', route => route.fulfill(
        signedIn ? { status: 204 } : { status: 401, headers: { 'X-Sign-In': 'enabled' } }))
    }
    await other.route('**/api/clips', route => route.fulfill({ json: { clips: [ready] }, headers: { Date: new Date(serverTime).toUTCString() } }))
    await other.goto(page.url())
    await other.getByRole('button', signOut).waitFor()
    return { page, other, release }
  }

  for (const storage of ['available', 'blocked']) test(`${engine} C9b: sign out stops playback in another tab before login (storage ${storage})`, async t => {
    const { page, other, release } = await logoutTabs(t, storage)
    await other.route('**/api/clips/media?use=playback*', () => {})
    await other.locator('section button').click()
    const video = await other.locator('video').elementHandle()
    await page.getByRole('button', signOut).click()
    assert.equal(await page.locator(privateView).count(), 0)
    await other.locator('video').waitFor({ state: 'detached', timeout: 3000 })
    assert.equal(await video.getAttribute('src'), null)
    assert.equal(await other.locator(privateView).count(), 0)
    release()
    for (const tab of [page, other]) await tab.getByRole('button', login).waitFor({ timeout: 3000 })
  })

  // A browser can deliver a tab message before the cookie change it announces reaches that tab.
  async function lateCookies(tab: import('playwright').Page) {
    const view = await tab.evaluateHandle(() => {
      const { get, set } = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie') ?? {}
      let seen: string | undefined
      Object.defineProperty(document, 'cookie', {
        configurable: true, get: () => seen ?? get?.call(document), set: value => set?.call(document, value),
      })
      return { hold() { seen = get?.call(document) }, arrive() { seen = undefined } }
    })
    return { hold: () => view.evaluate(v => v.hold()), arrive: () => view.evaluate(v => v.arrive()) }
  }

  for (const mode of ['new tab', 'reload', 'restore', 'late cookie', 'second sign-out', 'hidden completion', 'hidden second sign-out']) {
    test(`${engine}: home masks a real pending sign-out on ${mode}`, async t => {
      const page = await pageFor(t)
      let release!: () => void
      const logout = new Promise<void>(resolve => { release = resolve })
      t.after(release)
      let signedIn = true, reads = 0
      await page.route('**/api/session/logout', async route => {
        await logout
        signedIn = false
        await route.fulfill({ status: 204 })
      })
      const start = async () => {
        await Promise.all([page.waitForRequest('**/api/session/logout'), page.getByRole('button', signOut).click()])
      }
      if (mode === 'new tab') await start()
      const tab = await page.context().newPage()
      await tab.route('**/api/session', route => route.fulfill(signedIn ? { status: 204 } : { status: 401, headers: { 'X-Sign-In': 'enabled' } }))
      await tab.route('**/api/home', route => {
        reads++
        return route.fulfill({ json: { lastGym: 'theclimb-seongsu', previews: [{ id: 'mine', status: 'ready' }] } })
      })
      await tab.goto(new URL('/', page.url()).href)
      if (mode !== 'new tab') {
        await tab.locator('strong').waitFor()
        if (mode === 'second sign-out') {
          await page.route('**/api/session/logout', route => { signedIn = false; return route.fulfill({ status: 204 }) }, { times: 1 })
          await start()
          await tab.getByRole('button', login).waitFor({ timeout: 3000 })
          signedIn = true
          await tab.evaluate(() => { dispatchEvent(new Event('blur')); dispatchEvent(new Event('focus')) })
          await tab.locator('strong').waitFor()
          await tab.evaluate(() => dispatchEvent(new Event('blur')))
        }
        reads = 0
        if (mode === 'restore') {
          await tab.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
        }
        if (mode === 'restore' || mode === 'second sign-out') await page.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
        if (mode === 'late cookie') await (await lateCookies(tab)).hold()
        await start()
        if (mode === 'second sign-out') await tab.evaluate(() => dispatchEvent(new Event('focus')))
        if (mode === 'reload') await tab.reload()
        if (mode === 'late cookie' || mode.startsWith('hidden')) await tab.locator('strong').waitFor({ state: 'hidden', timeout: 3000 })
        if (mode === 'restore') await tab.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
      }
      await tab.getByRole('link', { name: 'View clips' }).waitFor({ timeout: 3000 })
      await tab.getByRole('status').waitFor({ state: 'hidden' })
      assert.deepEqual([reads, await tab.locator('strong, img[src*="/api/"]').count()], [0, 0])
      if (mode.startsWith('hidden')) {
        const hide = (hidden: boolean) => tab.evaluate(hidden => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
          document.dispatchEvent(new Event('visibilitychange'))
        }, hidden)
        await hide(true)
        const cookies = await lateCookies(tab)
        await cookies.hold()
        assert.match(await tab.evaluate(() => document.cookie), /chalkcut-home-sign-out=1/)
        const observer = await tab.evaluateHandle(() => {
          const state = { done: false }
          const channel = new BroadcastChannel('chalkcut-sign-out')
          channel.onmessage = () => { channel.close(); state.done = true }
          return state
        })
        release()
        await tab.waitForFunction(o => o.done, observer, { timeout: 3000 })
        if (mode === 'hidden second sign-out') {
          await cookies.arrive()
          signedIn = true
          await page.route('**/api/session/logout', () => {})
          await page.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
          await start()
        }
        await hide(false)
        const button = tab.getByRole('button', login)
        await button.or(tab.getByRole('link', { name: 'View clips' })).waitFor({ timeout: 3000 })
        await tab.getByRole('status').waitFor({ state: 'hidden' })
        assert.equal(await button.isVisible(), mode === 'hidden completion')
        assert.deepEqual([reads, await tab.locator('strong, img[src*="/api/"]').count()], [0, 0])
        return
      }
      release()
      if (mode === 'restore' || mode === 'second sign-out') {
        await page.getByText('Signing out…').waitFor({ state: 'hidden' })
        await tab.reload()
      }
      await tab.getByRole('button', login).waitFor({ timeout: 3000 })
    })
  }

  for (const late of ['never', 'when sign-out starts', 'when sign-out ends']) test(`${engine} C9b: another tab asks for no clips after sign-out and reaches login (cookie late ${late})`, async t => {
    const { page, other, release } = await logoutTabs(t, 'available', true)
    const cookies = await lateCookies(other)
    const asked = await other.evaluateHandle(() => {
      const urls: string[] = [], send = window.fetch.bind(window)
      window.fetch = (...args) => { urls.push(String(args[0])); return send(...args) }
      return urls
    })
    if (late === 'when sign-out starts') await cookies.hold()
    await page.getByRole('button', signOut).click()
    await other.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    assert.equal(await other.locator(privateView).count(), 0)
    assert.deepEqual(await asked.jsonValue(), [])
    await cookies.arrive()
    if (late === 'when sign-out ends') await cookies.hold()
    release()
    for (const tab of [page, other]) await tab.getByRole('button', login).waitFor({ timeout: 3000 })
    // A poll that outlived the library would be due by now.
    await other.clock.fastForward(15_000)
    assert.deepEqual(await asked.jsonValue(), ['/api/session'])
  })

  test(`${engine} C9b: a tab that left before sign-out ended trusts only its cookie on return`, async t => {
    const { page, other, release } = await logoutTabs(t, 'available')
    const cookies = await lateCookies(other)
    await cookies.hold()
    await page.getByRole('button', signOut).click()
    await other.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    // A document kept for back navigation hears no tab message, so the end of sign-out never reaches it.
    await other.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    await page.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
    release()
    await page.getByRole('button', login).waitFor({ timeout: 3000 })
    await cookies.arrive()
    // The member signed in again before coming back.
    await other.route('**/api/session', route => route.fulfill({ status: 204 }))
    await other.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await other.getByRole('button', retryLogout).or(other.getByRole('button', signOut)).waitFor({ timeout: 3000 })
    assert.ok(await other.getByRole('button', signOut).isVisible())
  })

  test(`${engine} C9b: another tab follows sign-out by tab messages alone when cookies are blocked`, async t => {
    const { page, other, release } = await logoutTabs(t, 'available')
    for (const tab of [page, other]) await tab.evaluate(() => {
      Object.defineProperty(document, 'cookie', { get: () => '', set() { throw new DOMException('Blocked', 'SecurityError') } })
    })
    await page.getByRole('button', signOut).click()
    await other.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    assert.equal(await other.locator(privateView).count(), 0)
    release()
    for (const tab of [page, other]) await tab.getByRole('button', login).waitFor({ timeout: 3000 })
  })

  test(`${engine} C9b: another tab reaches login after a failed sign-out and a retry (cookie late by two writes)`, async t => {
    const { page, other, release } = await logoutTabs(t, 'available')
    const cookies = await lateCookies(other)
    let failed = false
    await page.route('**/api/session/logout', route => {
      if (failed) return route.fallback()
      failed = true
      return route.fulfill({ status: 500 })
    })
    await page.getByRole('button', signOut).click()
    for (const tab of [page, other]) await tab.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    // The other tab still sees the first marker when the retry has written its own and removed it.
    await cookies.hold()
    release()
    await page.getByRole('button', retryLogout).click()
    for (const tab of [page, other]) await tab.getByRole('button', login).waitFor({ timeout: 3000 })
  })

  test(`${engine} C9b: a tab that retries a sign-out another tab started ends it for both (cookie late when sign-out starts)`, async t => {
    const { page, other, release } = await logoutTabs(t, 'available')
    const cookies = await lateCookies(other)
    await page.route('**/api/session/logout', route => route.fulfill({ status: 500 }))
    await cookies.hold()
    await page.getByRole('button', signOut).click()
    for (const tab of [page, other]) await tab.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    await cookies.arrive()
    release()
    // What this tab heard is older than the marker it writes now.
    await other.getByRole('button', retryLogout).click()
    for (const tab of [page, other]) await tab.getByRole('button', login).waitFor({ timeout: 3000 })
    assert.deepEqual((await page.context().cookies()).filter(item => item.name === 'chalkcut-sign-out'), [])
  })

  // Tab messages a tab sends wait here until the test lets them go.
  async function lateMessages(tab: import('playwright').Page) {
    const held = await tab.evaluateHandle(() => {
      const send = BroadcastChannel.prototype.postMessage, waiting: (() => void)[] = []
      BroadcastChannel.prototype.postMessage = function (message) { waiting.push(() => send.call(this, message)) }
      return { deliver() { BroadcastChannel.prototype.postMessage = send; for (const go of waiting.splice(0)) go() } }
    })
    return () => held.evaluate(h => h.deliver())
  }

  for (const order of ['before hearing each other', 'at the same moment']) test(`${engine} C9b: two tabs that sign out ${order} leave no marker behind`, async t => {
    const { page, other, release } = await logoutTabs(t, 'available')
    if (order === 'at the same moment') {
      // Each tab presses its own button at one agreed time, with no test step between the two presses.
      const at = Date.now() + 300
      await Promise.all([page, other].map(tab => tab.getByRole('button', signOut).evaluate((button, at) => new Promise<void>(pressed => {
        setTimeout(() => { (button as HTMLElement).click(); pressed() }, at - Date.now())
      }), at)))
    } else {
      const deliver = [await lateMessages(page), await lateMessages(other)]
      for (const tab of [page, other]) await tab.getByRole('button', signOut).click()
      for (const send of deliver) await send()
    }
    release()
    for (const tab of [page, other]) await tab.getByRole('button', login).waitFor({ timeout: 3000 })
    assert.deepEqual((await page.context().cookies()).filter(item => item.name === 'chalkcut-sign-out'), [])
  })

  // The bundle before this one sent only its in-memory marker: nothing when its cookie write worked.
  for (const kept of ['cookie', 'memory']) test(`${engine} C9b: a tab hides clips when a tab on the earlier bundle starts sign-out (marker in ${kept})`, async t => {
    const { page, other } = await logoutTabs(t, 'available')
    if (kept === 'cookie') {
      await page.context().addCookies([{ name: 'chalkcut-sign-out', value: 'earlier', domain: new URL(page.url()).hostname, path: '/clips', sameSite: 'Strict' }])
      await other.waitForFunction(() => document.cookie.includes('chalkcut-sign-out=earlier'))
    }
    await page.evaluate(marker => new BroadcastChannel('chalkcut-sign-out').postMessage(marker), kept === 'cookie' ? null : 'earlier')
    await other.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    assert.equal(await other.locator(privateView).count(), 0)
  })

  test(`${engine} C9b: sign out cancels in-flight downloads and ignores a timed-out response`, async t => {
    const { page, api, tick, reply, select } = await restoredLibrary(t)
    await api.evaluate(s => { s.hold = true })
    await reply([ready])
    await select()
    await page.locator('footer button[aria-busy=true]').waitFor()
    await page.getByRole('button', signOut).click()
    assert.deepEqual(await api.evaluate(s => s.downloads.map(r => r.signal.aborted)), [true])
    await tick(10_000)
    assert.ok(await api.evaluate(s => s.logouts[0].request.signal.aborted))
    await page.getByRole('button', retryLogout).click()
    await api.evaluate(s => s.logouts[0].resolve(new Response(null, { status: 204 })))
    assert.ok(await page.getByText('Signing out…').isVisible())
    assert.equal(await api.evaluate(s => s.checks), 1)
  })

  for (const storage of ['available', 'blocked']) test(`${engine} C9b: a tab away during logout can open a fresh session (storage ${storage})`, async t => {
    const { page, other, release } = await logoutTabs(t, storage)
    await page.getByRole('button', signOut).click()
    await other.locator('section').waitFor({ state: 'detached', timeout: 3000 })
    await other.reload()
    await other.getByRole('button', retryLogout).waitFor({ timeout: 3000 })
    await other.goto(new URL('/', page.url()).href)
    release()
    await page.getByRole('button', login).waitFor({ timeout: 3000 })
    await other.route('**/api/session', route => route.fulfill({ status: 204 }))
    await other.route('**/api/clips', route => route.fulfill({ json: { clips: [] }, headers: { Date: new Date().toUTCString() } }))
    await other.goto(page.url())
    await other.getByRole('button', retryLogout).or(other.getByText('No clips yet.')).waitFor({ timeout: 3000 })
    assert.ok(await other.getByText('No clips yet.').isVisible())
  })

  test(`${engine} C9b: concurrent logouts finish after crossed starts with storage blocked`, async t => {
    const { page, other, release } = await logoutTabs(t, 'blocked')
    const starts = await Promise.all([page, other].map(async tab => {
      const start = await tab.evaluateHandle(() => {
        const post = BroadcastChannel.prototype.postMessage
        let send!: () => void
        const received = new Promise<void>(resolve => {
          BroadcastChannel.prototype.postMessage = function (data) {
            BroadcastChannel.prototype.postMessage = post
            this.addEventListener('message', () => resolve(), { once: true })
            send = () => post.call(this, data)
          }
        })
        return () => { send(); return received }
      })
      await tab.getByRole('button', signOut).click({ timeout: 3000 })
      return start
    }))
    await Promise.all(starts.map(start => start.evaluate(send => send())))
    release()
    for (const tab of [page, other]) {
      await tab.getByRole('button', login).or(tab.getByRole('button', retryLogout)).waitFor({ timeout: 3000 })
      assert.ok(await tab.getByRole('button', login).isVisible())
    }
  })

  test(`${engine} E6-2 session: restore polls five seconds after completion without overlap`, async t => {
    const { page, tick, calls, reply } = await restoredLibrary(t)
    await tick(8000)
    assert.deepEqual(await calls(), [false])
    assert.equal(await page.getByText('No clips yet.').count(), 0)
    await reply([pending])
    const card = page.getByRole('button', { name: /00:00/ })
    assert.ok(await card.isDisabled())
    await tick(4999)
    assert.deepEqual(await calls(), [false])
    await tick(1)
    assert.deepEqual(await calls(), [false, false])
  })

  test(`${engine} E6-2 session: one original replaces its thumbnail and an unrelated list replaces both`, async t => {
    const { page, tick, reply } = await restoredLibrary(t)
    await reply([pending])
    const card = page.getByRole('button', { name: /00:00/ })
    assert.equal(await card.count(), 1)
    const first = await card.elementHandle()
    await tick(5000)
    await reply([ready])
    assert.equal(await card.count(), 1)
    assert.ok(await card.evaluate((node, old) => node === old && !node.matches(':disabled'), first))
    assert.equal(await card.textContent(), '')
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await card.click()
    assert.equal(await page.locator('[aria-pressed=true]').count(), 1)
    await tick(5000)
    await reply([{ ...ready, id: 'other' }])
    assert.equal(await page.locator('[aria-pressed=true]').count(), 0)
    assert.deepEqual(await page.locator('section img').evaluateAll(nodes => nodes.map(n => n.getAttribute('src'))),
      ['/api/clips/media?use=thumbnail&id=other'])
  })

  test(`${engine} E6-2 session: expired originals are removed before the next poll`, async t => {
    const { page, tick, reply } = await restoredLibrary(t)
    await reply([{ ...ready, expiresAt: serverTime + 2000 }])
    assert.equal(await page.locator('section img').count(), 1)
    await tick(2000)
    assert.equal(await page.locator('section img, button').count(), 0)
  })

  test(`${engine} E6-2 session: a failed poll hides cards and retry replaces them`, async t => {
    const { page, tick, reply } = await restoredLibrary(t)
    await reply([ready])
    await tick(5000)
    await reply([], 500)
    assert.ok(await page.getByRole('dialog', { name: 'Sync paused' }).isVisible())
    assert.equal(await page.locator('section img').count(), 0)
    await page.getByRole('button', { name: 'Retry sync' }).click()
    await reply([])
    await page.getByText('No clips yet.').waitFor()
    assert.ok(await page.getByText('No clips yet.').isVisible())
  })

  test(`${engine} E6-2 session: hiding discards prepared files and selection before returning`, async t => {
    const { page, api, reply, hide, select, tick, calls } = await restoredLibrary(t)
    await reply([ready])
    await select()
    await page.locator('footer button[aria-busy=false]').waitFor()
    assert.equal(await hide(true), 0)
    assert.deepEqual(await api.evaluate(s => s.downloads.map(r => r.signal.aborted)), [true])
    await tick(10_000)
    assert.deepEqual(await calls(), [true])
    assert.equal(await hide(false), 0)
    await page.locator('h1').waitFor()
    assert.equal(await api.evaluate(s => s.checks), 2)
    await reply([ready])
    assert.equal(await page.locator('footer, [aria-pressed=true]').count(), 0)
    assert.ok(await page.getByRole('button', { name: 'Select' }).isVisible())
  })

  test(`${engine} E6-2 session: a late list cannot replace the next account after a tab switch`, async t => {
    const { page, hide, calls, reply } = await restoredLibrary(t)
    await hide(true)
    await hide(false)
    await page.locator('h1').waitFor()
    assert.deepEqual(await calls(), [true, false])
    await reply([{ ...ready, id: 'next' }])
    await reply([ready], 200, 0)
    assert.deepEqual(await page.locator('section img').evaluateAll(nodes => nodes.map(n => n.getAttribute('src'))),
      ['/api/clips/media?use=thumbnail&id=next'])
  })

  test(`${engine} E6-2 session: hidden cache restore waits for visibility and stops playback`, async t => {
    const { page, api, hide, reply } = await restoredLibrary(t)
    await page.route('**/api/clips/media?use=playback*', () => {})
    await reply([ready])
    await page.locator('section button').click()
    const video = await page.locator('video').elementHandle()
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    assert.equal(await video.getAttribute('src'), null)
    await hide(true)
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    assert.equal(await api.evaluate(s => s.checks), 1)
    await hide(false)
    await page.locator('h1').waitFor()
    assert.equal(await api.evaluate(s => s.checks), 2)
    assert.equal(await page.locator('video, section img').count(), 0)
  })

  for (const loss of ['list', 'HEAD', 'download']) {
    test(`${engine} E6-2 session: ${loss} 401 clears private content and checks sign-in`, async t => {
      const { page, api, reply, tick, select } = await restoredLibrary(t)
      await reply([loss === 'HEAD' ? { ...ready, expiresAt: serverTime + 800 } : ready])
      if (loss === 'list') {
        await select()
        await page.locator('footer button[aria-busy=false]').waitFor()
        await tick(5000)
      }
      await api.evaluate(s => { s.signedIn = false })
      if (loss === 'list') await reply([], 401)
      else await select()
      assert.equal(await api.evaluate(s => s.checks), 2)
      assert.deepEqual(await api.evaluate(s => s.downloads.map(r => [r.method, r.signal.aborted])),
        [[loss === 'HEAD' ? 'HEAD' : 'GET', true]])
      assert.equal(await page.locator('video, section img, footer, dialog').count(), 0)
      assert.ok(await page.getByRole('button', { name: 'Sign in with Google' }).isVisible())
    })
  }

  for (const signedIn of [true, false]) {
    test(`${engine} E6-2 session: playback failure masks cards and checks sign-in (${signedIn})`, async t => {
      const { page, api, reply } = await restoredLibrary(t)
      await page.route('**/api/clips/media?use=playback*', () => {})
      await reply([ready])
      await page.locator('section button').click()
      await api.evaluate((s, signedIn) => { s.signedIn = signedIn }, signedIn)
      await page.locator('video').evaluate(v => v.dispatchEvent(new Event('error')))
      assert.equal(await page.locator('video, section img').count(), 0)
      assert.ok(await page.getByRole('button', { name: signedIn ? 'Retry sync' : 'Sign in with Google' }).isVisible())
    })
  }

  const address = (use: string) => `/api/clips/media?use=${use}&id=%EB%93%B1%EB%B0%98+%2B%26%3D%3F%2F%23`
  const denied = [{ status: 'denied' }, { status: 'denied' }]
  const originalsAt = (validUntil: number) => ['playback', 'download'].map(use => ({ status: 'ready', url: address(use), validUntil }))

  for (const [delay, fraction] of [[2000, 0], [0, 900]]) {
    test(`${engine} E6c: at expiry after ${delay}ms headers and ${fraction}ms lost to Date`, async t => {
      const { reply, tick, check } = await memberSession(t)
      if (delay) await tick(delay)
      await reply([ready], expiresAt - 3000 + fraction)
      await tick(3000 - delay - fraction)
      for (const use of ['playback', 'download'] as const) {
        const head = await check(use)
        await head.answer(404, expiresAt)
        assert.deepEqual(await head.result(), { status: 'denied' })
      }
    })
  }

  test(`${engine} E6b: Seoul midnight, thumbnail only, both originals, then removal`, async t => {
    const { session, reply, tick, events, media } = await memberSession(t)
    await reply([])
    await tick(5000)
    await reply([pending, { ...pending, id: 'old', capturedAt: '2026-12-01T14:59:59.999Z' }])
    const member = await session.evaluate(s => s.feed.member)
    const preparing = await media(id)
    await tick(5000)
    await reply([ready], serverTime + 10_000)
    const originals = await media(id)
    await tick(5000)
    await reply([])
    const card = { id, owner: member, gymId: pending.gym, gym: 'The Climb Seongsu', date: '2026-12-02',
      time: '00:00', status: 'preparing', thumbnail: address('thumbnail'), expiresAt: serverTime + 20_000 }
    assert.deepEqual(await events(), [[], [card, { ...card, id: 'old', date: '2026-12-01', time: '23:59',
      thumbnail: '/api/clips/media?use=thumbnail&id=old' }], [{ ...card, status: 'ready', expiresAt }], []])
    assert.deepEqual(preparing, denied)
    assert.deepEqual(originals, originalsAt(expiresAt - 1000))
    assert.deepEqual(await media(id), denied)
  })

  for (const skew of [-86_400_000, 86_400_000]) {
    test(`${engine} E6b: server storage + 168h despite clock skew ${skew}`, async t => {
      const { session, reply, events, tick, media, check } = await memberSession(t, skew)
      await reply([ready], expiresAt - 3000)
      assert.deepEqual((await events()).flat().map(c => typeof c !== 'string' && c.expiresAt), [serverTime + skew + 3000])
      await tick(1999)
      assert.deepEqual(await media(id), originalsAt(serverTime + skew + 2000))
      await tick(1000)
      assert.deepEqual(await session.evaluate(s => s.visible().map(c => c.id)), [id])
      const before = await check('download')
      await before.answer(200, expiresAt - 1)
      assert.deepEqual(await before.result(), { status: 'expired' })
      await tick(1)
      assert.deepEqual(await media(id), [{ status: 'expired' }, { status: 'expired' }])
      assert.deepEqual(await session.evaluate(s => s.visible()), [])
    })
  }

  test(`${engine} E6c: safe lifetime includes delayed headers and body`, async t => {
    const { session, tick, media } = await memberSession(t)
    await tick(2000)
    await session.evaluate((s, ready) => s.hold([ready], ready.expiresAt - 5000), ready)
    await tick(1700)
    await session.evaluate(s => s.finish())
    assert.deepEqual(await media(id), originalsAt(serverTime + 4000))
    assert.equal(await session.evaluate(s => s.requests.length), 1)
  })

  test(`${engine} E6c: each purpose rechecks with its own uncached HEAD`, async t => {
    const { tick, reply, check } = await memberSession(t)
    await tick(2000)
    await reply([ready], expiresAt - 3000)
    for (const use of ['playback', 'download'] as const) {
      const head = await check(use)
      assert.deepEqual(await head.attempt.evaluate(({ request: r }) => [r.method, r.url.replace(location.origin, ''), r.cache, r.redirect]),
        ['HEAD', address(use), 'no-store', 'error'])
      await tick(250)
      await head.answer(200, expiresAt - 3000)
      assert.deepEqual(await head.result(), { status: 'ready', url: address(use), validUntil: serverTime + (use === 'playback' ? 4000 : 4250) })
    }
  })

  for (const [fault, status] of Object.entries({
    delay: 200, offline: 0, redirect: 302, error: 500, html: 200, date: 200, stale: 200, previousSecond: 200, unauthorized: 401,
  })) {
    test(`${engine} E6c: reject HEAD on ${fault}`, async t => {
      const { tick, reply, check } = await memberSession(t)
      await tick(2000)
      await reply([ready], expiresAt - 3000)
      const head = await check('download')
      if (fault === 'delay') await tick(2000)
      if (fault === 'offline') await head.attempt.evaluate(a => a.offline())
      else {
        const at = fault === 'previousSecond' ? expiresAt - 4000 : fault === 'stale' ? serverTime : expiresAt - 3000
        await head.answer(status, fault === 'date' ? NaN : at, fault === 'html' ? 'text/html' : 'video/mp4')
      }
      assert.deepEqual(await head.result(), { status: fault === 'delay' ? 'expired' : 'denied' })
    })
  }

  for (const change of ['stop', 'switch', 'remove', 'replace', 'timeout', '401', '404', 'deselect']) {
    test(`${engine} E6c: late HEAD after ${change} cannot restore access`, async t => {
      const { session, reply, tick, check, media } = await memberSession(t)
      await tick(9000)
      await reply([ready], expiresAt - 10_000)
      const head = await check('download')
      if (change === 'stop') await session.evaluate(s => s.stop())
      else if (change === 'switch') await session.evaluate(s => { s.subscribe() })
      else if (change === 'deselect') await head.attempt.evaluate(a => a.controller.abort())
      else if (change === '401' || change === '404') {
        const other = await check('playback')
        await other.answer(Number(change), expiresAt - 10_000)
        assert.deepEqual(await other.result(), { status: 'denied' })
        if (change === '401') assert.equal(await session.evaluate(s => s.events.at(-1)), 'unauthorized')
      }
      else {
        await tick(5000)
        if (change === 'timeout') await tick(5000)
        else await reply(change === 'remove' ? [] : [ready], expiresAt - 5000)
      }
      assert.ok(await head.attempt.evaluate(a => a.request.signal.aborted))
      assert.deepEqual(await head.attempt.evaluate(a => Promise.race([a.grant, 'pending'])), { status: 'denied' })
      await head.answer(200, expiresAt - 10_000)
      assert.deepEqual(await head.result(), { status: 'denied' })
      if (['stop', 'switch', 'remove', '401', '404'].includes(change)) assert.deepEqual(await media(id), denied)
    })
  }

  for (const [reason, result] of Object.entries({
    duplicate: [ready, pending], unknown: [{ ...pending, status: 'processing' }], incomplete: [{ ...pending, status: 'ready' }],
    contradictory: [{ ...pending, expiresAt }], malformed: [{ ...ready, expiresAt: String(expiresAt) }],
    stale: [{ ...ready, expiresAt: serverTime }], future: [{ ...ready, expiresAt: expiresAt + 168 * 3600_000 }],
    invalidDate: [{ ...ready, capturedAt: '2026-11-31T15:00:00.000Z' }], invalidId: [{ ...pending, id: ' ' }],
    invalidGym: [{ ...pending, gym: '' }], extra: [{ ...pending, owner: 'external' }], partial: [ready, null],
    badKey: [{ ...ready, id: 'a\0b' }], badSlug: [{ ...pending, gym: 'a b' }], badReceipt: [{ ...ready, capturedAt: '2026-12-01T16:00:01.000Z' }],
    badCapture: [{ ...pending, capturedAt: new Date(expiresAt).toISOString() }],
    badEnvelope: 'extra', invalidUnicode: [{ ...pending, id: '\ud800' }],
    reverse: [pending, { ...pending, id: 'z', capturedAt: '2026-12-01T15:01:00.000Z' }],
    redirect: 302, unauthorized: 401, failure: 500, html: 'html', offline: 'offline', missing: 'missing', noDate: 'noDate',
  })) {
    test(`${engine} E6b: stop and revoke on ${reason}`, async t => {
      const { session, tick, reply, events, media } = await memberSession(t)
      await reply([ready])
      await tick(5000)
      if (Array.isArray(result)) await reply(result)
      else await session.evaluate((s, { result, ready, serverTime }) => {
        if (result === 'offline') return s.offline()
        const headers = new Headers({ Date: new Date(serverTime).toUTCString() })
        if (result === 'html') headers.set('Content-Type', 'text/html')
        if (result === 'noDate') headers.delete('Date')
        s.respond(Response.json(result === 'missing' ? {} : result === 'extra' ? { owner: 'external', clips: [] } : { clips: [ready] },
          { headers, status: typeof result === 'number' ? result : 200 }))
      }, { result, ready, serverTime })
      assert.deepEqual((await events()).slice(1), [result === 401 ? 'unauthorized' : 'paused'])
      assert.deepEqual(await session.evaluate(s => s.visible()), [])
      assert.deepEqual(await media(id), denied)
      await tick(10_000)
      assert.equal(await session.evaluate(s => s.requests.length), 2)
    })
  }

  for (const stage of ['headers', 'body']) {
    test(`${engine} E6b: abort stalled ${stage} at ten seconds total`, async t => {
      const { session, reply, events, media, tick } = await memberSession(t)
      await reply([ready])
      await tick(5000)
      await tick(8000)
      if (stage === 'body') await session.evaluate(s => s.hold())
      await tick(1999)
      assert.equal((await events()).length, 1)
      await tick(1)
      assert.deepEqual((await events()).slice(1), ['paused'])
      assert.ok(await session.evaluate(s => s.requests[1].signal.aborted))
      assert.deepEqual(await session.evaluate(s => s.visible()), [])
      assert.deepEqual(await media(id), denied)
      if (stage === 'body') await session.evaluate(s => s.finish())
      else await reply([ready])
      assert.equal((await events()).length, 2)
    })
  }

  for (const mode of ['explicit', 'direct']) test(`${engine} E6b: ${mode} switch while a body is in flight`, async t => {
    const { session, reply, tick, events, media } = await memberSession(t)
    await reply([ready])
    await tick(5000)
    const previous = await session.evaluate((s, ready) => { s.hold([ready]); return s.feed.member }, ready)
    const late = await session.evaluateHandle(s => s.finish)
    if (mode === 'explicit') await session.evaluate(s => s.stop())
    await session.evaluate(s => { s.subscribe() })
    assert.ok(await session.evaluate(s => s.requests[1].signal.aborted))
    const current = await session.evaluate(s => s.feed.member)
    assert.notEqual(current, previous)
    assert.deepEqual(await session.evaluate(s => s.visible()), [])
    assert.deepEqual(await media(id), denied)
    await reply([{ ...ready, id: 'other' }])
    await late.evaluate(finish => finish())
    await session.evaluate(s => s.stop())
    assert.deepEqual((await events()).map(e => Array.isArray(e) && e.map(c => c.id)), [[id], ['other']])
    const rows = await session.evaluate(s => s.current.map(c => [c.owner, c.id, c.thumbnail]))
    assert.deepEqual(rows, [[current, 'other', '/api/clips/media?use=thumbnail&id=other']])
    assert.deepEqual(await session.evaluate(s => s.visible()), await session.evaluate(s => s.current))
    assert.deepEqual(await media(id), denied)
    assert.deepEqual((await media('other')).map(grant => grant?.status), ['ready', 'ready'])
  })

  test(`${engine} E6b: stop polling and revoke between requests`, async t => {
    const { session, reply, tick, media } = await memberSession(t)
    await reply([ready])
    await session.evaluate(s => s.stop())
    await tick(5000)
    assert.equal(await session.evaluate(s => s.requests.length), 1)
    assert.deepEqual(await session.evaluate(s => s.visible()), [])
    assert.deepEqual(await media(id), denied)
  })

  test(`${engine} E6b: body delay consumes the remaining server lifetime`, async t => {
    const { session, tick, media, events } = await memberSession(t)
    await session.evaluate((s, ready) => s.hold([ready], ready.expiresAt - 2000), ready)
    await tick(2000)
    await session.evaluate(s => s.finish())
    assert.deepEqual(await media(id), [{ status: 'expired' }, { status: 'expired' }])
    assert.deepEqual(await events(), [[]])
    assert.deepEqual(await session.evaluate(s => s.current), [])
  })

  test(`${engine} E6b: newest within one minute and another gym`, async t => {
    const { reply, events } = await memberSession(t)
    await reply([{ ...pending, id: 'z', capturedAt: '2026-12-01T15:00:50.000Z' }, { ...pending, id: 'a', gym: 'theclimb-hongdae' }])
    assert.deepEqual((await events()).flat().map(c => typeof c !== 'string' && [c.id, c.gym]), [['z', 'The Climb Seongsu'], ['a', 'The Climb Hongdae']])
  })

  for (const ids of [['Ａ', '🧗'], ['z', 'a']]) {
    test(`${engine} E6b: keep server order for ties ${ids}`, async t => {
      const { reply, events } = await memberSession(t)
      await reply(ids.map(id => ({ ...pending, id })))
      assert.deepEqual((await events()).flat().map(c => typeof c === 'string' ? c : c.id), ids)
    })
  }
}
