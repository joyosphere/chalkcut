import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chromium, webkit } from 'playwright'
const browser = await (process.env.WEBKIT ? webkit : chromium).launch()
after(() => browser.close())
const scenario = (unit, name, run) => test(name, { timeout: 20000 }, async t => {
  const p = await browser.newPage({ viewport: { width: 320, height: 568 } })
  t.after(() => p.close())
  await p.route('http://127.0.0.1/**', r => r.fulfill({ status: 200, path: '.' + new URL(r.request().url()).pathname }))
  await p.goto('http://127.0.0.1/docs/design-audit/nfc-prototype/clips/index.html#' + unit)
  p.setDefaultTimeout(2000)
  if (unit === 'L03') await p.waitForFunction(() => document.querySelector('video').readyState >= 1)
  await run(p)
})
const press = (p, name) => p.getByRole('button', { name, exact: true }).click()
async function mock(p, name) { await p.locator('summary').click(); await press(p, name) }
scenario('L01', 'L01 empty vs loading and error', async p => {
  assert.ok(await p.getByText('No clips yet.').isVisible())
  for (const state of ['Loading', 'Error']) {
    await mock(p, state)
    assert.equal(await p.getByText('No clips yet.').count(), 0)
    assert.ok(await p.getByText(state === 'Loading' ? 'Loading clips…' : 'Try again').isVisible())
  }
  await press(p, 'Try again')
  assert.ok(await p.getByText('No clips yet.').isVisible())
})
scenario('L02', 'L02 dates, pending and refresh', async p => {
  assert.equal(await p.locator('h2').count(), 2)
  assert.ok(await p.getByText('Preparing').first().isDisabled())
  await p.getByText('Preparing').first().waitFor({ state: 'hidden', timeout: 6500 })
  assert.equal(await p.locator('#feed img').count(), 10)
  await mock(p, 'Error')
  assert.equal(await p.locator('#feed img').count(), 0)
  await press(p, 'Try again')
  assert.equal(await p.locator('#feed img').count(), 10)
})
scenario('L02', 'L02 filter owner and expiry before thumbnails', async p => {
  const images = p.locator('#feed img')
  assert.equal(await images.count(), 10)
  for (const [action, count] of [['Expire one', 9], ['Revoke', 8]]) {
    const first = await images.first().evaluate(img => img.closest('button').id)
    await mock(p, action)
    assert.equal(await images.count(), count)
    assert.equal(await p.locator('#' + first).count(), 0)
  }
})
scenario('L03', 'L03 ended keeps same clip and replays', async p => {
  const video = p.locator('video'), label = await p.locator('#label').innerText()
  assert.ok(await video.isVisible())
  assert.ok(await video.evaluate(v => v.muted && !v.loop))
  await p.locator('input').evaluate(el => { el.value = 5.8; el.dispatchEvent(new Event('input')) })
  await p.waitForFunction(() => !document.querySelector('video').seeking)
  assert.ok(await video.evaluate(v => v.currentTime >= 5.7 && v.currentTime < 7))
  await video.evaluate(v => new Promise(done => { v.addEventListener('ended', () => done(), { once: true }); v.currentTime = v.duration - .2 }))
  assert.ok(await video.evaluate(v => v.ended))
  assert.ok(await p.getByText('Play', { exact: true }).isVisible())
  await press(p, 'Play')
  assert.ok(await video.evaluate(v => !v.paused && v.currentTime < 2))
  assert.equal(await p.locator('#label').innerText(), label)
  await p.addStyleTag({ content: 'html {zoom:2} body {height:50dvh}' })
  assert.ok(await p.locator('#player').evaluate(el => el.clientWidth === el.scrollWidth && el.clientHeight === el.scrollHeight))
})
scenario('L04', 'L04 select ready clips by day and clear', async p => {
  assert.equal(await p.getByText('Select all').count(), 2)
  await p.getByText('Select all').first().focus(); await p.keyboard.press('Enter')
  assert.ok(await p.getByText('Deselect all').evaluate(el => el.matches(':focus')))
  assert.deepEqual([await p.locator('[aria-pressed=true]').count(), await p.locator('#count').innerText()], [4, '4 selected'])
  await p.locator('#c5').click()
  assert.deepEqual(await p.locator('[aria-pressed=true]').evaluateAll(nodes => nodes.map(n => n.id)), ['c5'])
  await press(p, 'Done')
  assert.equal(await p.locator('[aria-pressed]').count(), 0)
})
scenario('L02', 'L03 close restores scroll, day and focus', async p => {
  const card = p.locator('#c7')
  assert.ok(await p.locator('#c7:enabled').isVisible())
  await card.focus()
  const y = await p.locator('#feed').evaluate(el => el.scrollTop)
  await p.keyboard.press('Enter')
  assert.ok(y > 0 && (await p.locator('#label').innerText()).includes('11/25'))
  await press(p, 'Close clip player')
  assert.ok(await card.evaluate((el, top) => el.matches(':focus') && document.querySelector('#feed').scrollTop === top, y))
})
scenario('L03', 'L03 revoke stops playback immediately', async p => {
  assert.ok(await p.locator('video[src]').isVisible())
  await mock(p, 'Revoke')
  assert.equal(await p.locator('video[src], #c0').count(), 0)
})
scenario('L05', 'L05 cancel silently keeps valid only', async p => {
  assert.ok(await p.getByText('Open share menu').isVisible())
  await press(p, 'Open share menu'); await mock(p, 'Expire one'); await press(p, 'Cancel')
  assert.equal(await p.locator('[aria-pressed=true]').count(), 1)
  assert.doesNotMatch(await p.locator('body').innerText(), /canceled|saved|error|failed|confirm/i)
  await press(p, 'Download'); await press(p, 'Open share menu'); await mock(p, 'Revoke'); await press(p, 'Cancel')
  assert.ok(await p.getByText('Select', { exact: true }).isVisible())
})
scenario('L04', 'L05 retry failed only, share valid union on demand', async p => {
  assert.ok(await p.getByRole('button', { name: 'Download', exact: true }).and(p.getByText('Download')).isVisible())
  for (const id of [0, 1, 3, 4]) await p.locator('#c' + id).click()
  await mock(p, 'Partial failure'); await press(p, 'Download')
  assert.ok(await p.getByText('Some clips couldn’t be prepared.').isVisible())
  await mock(p, 'Revoke'); await press(p, 'Retry failed clips')
  assert.equal(await p.locator('#attempt').textContent(), '19:33')
  assert.equal(await p.locator('#share').isVisible(), false)
  await mock(p, 'Expire one'); await press(p, 'Open share menu')
  assert.equal(await p.locator('#payload').innerText(), '19:35, 19:33')
})
scenario('L05', 'L05 no valid clips and session loss', async p => {
  assert.ok(await p.locator('summary').isVisible())
  await press(p, 'Open share menu'); await mock(p, 'Expire all')
  assert.ok(await p.getByText('Cancel').isVisible())
  await press(p, 'Cancel')
  assert.ok(await p.getByText('No clips yet.').isVisible())
  await mock(p, 'L05')
  await p.evaluate(() => window.addEventListener('nfc:go', e => { window.destination = e.detail.unit }))
  await mock(p, 'Session expired')
  assert.equal(await p.evaluate(() => window.destination), 'H01')
  assert.equal(await p.locator('#feed img, video[src], [aria-pressed]').count(), 0)
})
scenario('L05', 'F4.4 leave and recheck', async p => {
  await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  assert.equal(await p.locator('#feed img, [aria-pressed]').count(), 0)
  await p.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  assert.ok(await p.getByText('Select', { exact: true }).isVisible())
})

async function badge(card) {
  return card.evaluate(button => {
    const box = button.getBoundingClientRect(), label = button.querySelector('samp')
    const rect = label.getBoundingClientRect(), style = getComputedStyle(label)
    return { right: box.right - rect.right, bottom: box.bottom - rect.bottom,
      font: style.font, background: style.backgroundColor, radius: style.borderRadius, padding: style.padding }
  })
}

for (const unit of ['L02', 'L04']) {
  scenario(unit, unit + ' centered pending dots and duration badge', async p => {
    const card = p.locator('#c2')
    assert.ok(await card.isDisabled())
    assert.equal(await card.getAttribute('aria-pressed'), null)
    assert.equal(await card.locator('samp').innerText(), 'Preparing')
    assert.equal(await card.locator('.pending-dots[aria-hidden=true] > i').count(), 3)
    assert.equal(await p.locator('.pending-dots').count(), 1)
    await p.locator('#c1').focus()
    await p.keyboard.press('Tab')
    assert.equal(await p.evaluate(() => document.activeElement.id), 'c3')
    await p.evaluate(() => document.fonts.ready)
    const timestamp = await badge(p.locator('#c1'))
    assert.equal(timestamp.right, 8)
    assert.equal(timestamp.bottom, 8)
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 568 })
      assert.deepEqual(await badge(card), timestamp)
      const dots = await card.evaluate(button => {
        const box = button.getBoundingClientRect(), image = getComputedStyle(button.querySelector('img'))
        const points = [...button.querySelectorAll('.pending-dots i')].map(dot => {
          const rect = dot.getBoundingClientRect()
          return { x: rect.left + rect.width / 2 - box.left - box.width / 2,
            y: rect.top + rect.height / 2 - box.top - box.height / 2,
            size: rect.width, color: getComputedStyle(dot).backgroundColor }
        })
        return { points, opacity: image.opacity, filter: image.filter }
      })
      assert.equal(dots.opacity, '0.5')
      assert.equal(dots.filter, 'none')
      const [left, middle, right] = dots.points
      assert.ok(left.x < -left.size && right.x > right.size)
      assert.ok(Math.abs(middle.x) < 1 && Math.abs(left.x + right.x) < 1)
      assert.ok(dots.points.every(dot => dot.size > 0 && Math.abs(dot.y) < 1 && dot.color === 'rgb(212, 255, 39)'))
    }
    await card.locator('samp', { hasText: '0:08' }).waitFor({ timeout: 6500 })
    assert.equal(await p.locator('.pending-dots').count(), 0)
    assert.ok(await card.isEnabled())
    assert.deepEqual(await badge(card), timestamp)
  })
}

scenario('L04', 'Preparing clears the card center at 200% zoom', async p => {
  await p.addStyleTag({ content: 'html {zoom:2} body {height:50dvh}' })
  await p.evaluate(() => document.fonts.ready)
  assert.ok(await p.locator('#c2').evaluate(button => {
    const box = button.getBoundingClientRect(), label = button.querySelector('samp').getBoundingClientRect()
    return label.top > box.top + box.height / 2 + 8 && label.left >= box.left
  }))
  assert.ok(await p.locator('#feed').evaluate(feed => feed.scrollWidth === feed.clientWidth))
})
