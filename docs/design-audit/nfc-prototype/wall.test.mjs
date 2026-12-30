import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { checks } from '../../../scripts/harness/checks.mjs'

const root = 'docs/design-audit/nfc-prototype/'
const browser = await (process.env.WEBKIT ? webkit : chromium).launch()
after(() => browser.close())

async function open(t, area, unit, query = '') {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } })
  t.after(() => p.close())
  await p.route('**/*', r => {
    const url = new URL(r.request().url())
    if (url.protocol === 'blob:') return r.continue()
    return url.origin === 'http://127.0.0.1' ? r.fulfill({ path: '.' + url.pathname }) : r.abort()
  })
  await p.goto('http://127.0.0.1/' + root + area + '/index.html' + query + '#' + unit)
  await p.evaluate(() => document.fonts.ready)
  return p
}

test('P23 · 390×844 승인본의 경로·질감·색·배치와 검토 비율', async t => {
  const p = await open(t, 'clips', 'L01', '?review')
  const signature = await p.locator('article svg').evaluateAll(([svg]) =>
    svg && [...svg.querySelectorAll('filter,filter *,clipPath path,:scope > g,:scope > g *')]
      .map(e => [e.localName, ...e.getAttributeNames().sort().map(k => k + '=' + e.getAttribute(k))]))
  assert.ok(signature, '승인본 SVG가 없다')
  assert.equal(createHash('sha256').update(JSON.stringify(signature)).digest('hex'),
    'afb04f29b876f3b573b0d60f9b0382efefb70477f05de0318dafe1c1920dc430')
  assert.equal(Math.round((await p.locator('article').boundingBox()).y), 144)
  for (const [width, height] of [[390, 844], [430, 932], [1200, 740], [320, 568]]) {
    await p.setViewportSize({ width, height })
    const box = await p.locator('main').boundingBox()
    if (width === 430) assert.ok(await p.locator('#feed, article').evaluateAll(nodes =>
      nodes.every(e => getComputedStyle(e).overflow === 'visible')), '검토 모드에서 테이프 끝이 잘렸다')
    const font = await p.locator('article p').evaluate(e => parseFloat(getComputedStyle(e).fontSize))
    assert.ok(Math.abs(font - box.width * .04103) < .1)
    assert.ok(Math.abs(box.width * 844 / 390 - box.height) < 1 && box.height <= height + 1)
  }
})

test('P23 · 화면 끝까지 8열 격자를 채우고 볼트를 구멍 중앙에 둔다', async t => {
  const p = await open(t, 'clips', 'L01')
  for (const [width, height] of [[390, 844], [320, 568], [430, 932], [375, 1024]]) {
    await p.setViewportSize({ width, height })
    const { holes, bolts, bottom } = await p.locator('article').evaluate(async el => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      const centers = selector => [...el.querySelectorAll(selector)].map(e => {
        const r = e.getBoundingClientRect()
        return [r.x + r.width / 2, r.y + r.height / 2]
      })
      return { holes: centers('svg > circle'), bolts: centers('.bolt'), bottom: el.getBoundingClientRect().bottom }
    })
    assert.equal(bolts.length, 5)
    const step = width / 8
    assert.ok(bottom >= height - 1 && bottom - holes.at(-1)[1] <= step + 1)
    for (const [i, [x, y]] of holes.entries()) {
      assert.ok(Math.abs(x - (i % 8 + .5) * step) < 1)
      assert.ok(Math.abs(y - holes[0][1] - Math.floor(i / 8) * step) < 1)
    }
    for (const [x, y] of bolts) assert.ok(holes.some(([a, b]) => Math.hypot(x - a, y - b) < .1))
  }
})

test('T3 · 좁은 폭과 200% 확대에서도 홀드와 테이프·본문이 겹치지 않는다', async t => {
  const p = await open(t, 'clips', 'L01')
  await p.setViewportSize({ width: 320, height: 568 })
  await p.keyboard.press('Tab')
  assert.equal(await p.locator('summary:focus-visible').count(), 1)
  for (const style of ['', 'font-size:200%', 'zoom:2']) {
    await p.evaluate(css => { document.documentElement.style.cssText = css }, style)
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const groups = p.locator('article svg > g > g > path[fill-rule]')
    assert.equal(await groups.count(), 5)
    for (const el of ['article b', 'article p']) {
      const text = await p.locator(el).boundingBox()
      for (const hold of await groups.all()) {
        const box = await hold.boundingBox()
        assert.ok(box.y + box.height < text.y || box.y > text.y + text.height)
      }
    }
    assert.ok(await p.evaluate(() => [document.documentElement, document.querySelector('#feed')]
      .every(e => e.scrollWidth <= e.clientWidth)))
  }
})

test('P23 · 단독 홀드는 공통 원본에서 생성한다', async () => {
  assert.ok(existsSync(root + 'hold.svg'), '단독 홀드가 없다')
  const { standalone } = await import('./wall.mjs')
  assert.equal(readFileSync(root + 'hold.svg', 'utf8'), standalone)
})

const units = { home: 'H01 H02 H03', entry: 'P01 K01', tap: 'C01 C02 C03 C04',
  help: 'C05 C06 C07 C08', clips: 'L01 L02 L03 L04 L05', label: 'S01' }
for (const [area, ids] of Object.entries(units)) {
  test('P23 · 홀드 적용과 예외 ' + ids, async t => {
    for (const unit of ids.split(' ')) {
      const p = await open(t, area, unit)
      const images = () => p.locator('body, body :visible').evaluateAll((nodes, prefix) =>
        nodes.flatMap(e => [null, '::before', '::after'].map(pseudo => getComputedStyle(e, pseudo).backgroundImage))
          .filter(s => s.includes('/' + prefix + 'hold.svg')), root)
      if (area === 'clips') assert.equal(await p.locator('#unit').textContent(), unit)
      for (const photo of await p.locator('.photo:visible').all()) {
        const layer = unit === 'P01' ? '::before' : null
        assert.equal(await photo.evaluate((e, layer) => getComputedStyle(e, layer).filter, layer), 'grayscale(1)')
      }
      if (['C03', 'C07', 'C08'].includes(unit)) {
        const printer = p.locator('.printer:visible, figure:visible')
        assert.match(await printer.evaluate(e => getComputedStyle(e).backgroundImage), /nfc-chalk\.webp/)
        assert.match(await printer.evaluate(e => getComputedStyle(e).backgroundPosition), /^0% /)
      }
      if (unit === 'L01') assert.equal(await p.locator('article svg[aria-hidden=true]').count(), 1)
      else assert.equal(await p.locator('article svg').count(), 0)
      if (['H02', 'P01', 'K01', 'C02', 'C06'].includes(unit)) {
        assert.equal((await images()).length, 1, unit)
        if (unit === 'H02') {
          await p.locator('summary').click()
          for (const state of ['first', 'ready', 'loading', 'fail']) {
            await p.selectOption('[name=member]', state)
            assert.equal((await images()).length, Number(state === 'first'))
          }
        } else {
          const mark = p.locator('main b:visible')
          await p.setViewportSize({ width: 320, height: 568 })
          await p.evaluate(() => { document.documentElement.style.zoom = '2' })
          assert.equal(await mark.innerText(), 'NFC')
          const figure = await mark.locator('..').boundingBox()
          assert.ok(figure.x >= 0 && figure.x + figure.width <= 321, unit)
          const box = await mark.boundingBox()
          assert.ok(box.y > figure.y + .42 * figure.height, unit)
          assert.ok(box.x >= 0 && box.x + box.width <= 321, unit)
          assert.equal(await mark.evaluate(e => {
            const range = document.createRange()
            range.selectNodeContents(e)
            return range.getClientRects().length
          }), 1, unit)
          assert.equal(await mark.evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(212, 255, 39)')
        }
      } else assert.deepEqual(await images(), [], unit)
    }
  })
}

test('P23 · 시안 변경 시 로컬 검사 후보에 포함한다', () => {
  assert.ok(checks([root + 'entry/entry.css']).includes('node --test ' + root + 'wall.test.mjs'))
})
