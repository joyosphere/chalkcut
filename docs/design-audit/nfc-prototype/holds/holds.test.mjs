import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { draw, svg } from './draw.mjs'
import { shapes } from './shapes.mjs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const names = Object.keys(shapes)

test('형태, SVG, 보드, 안내에 같은 홀드가 있다', () => {
  assert.deepEqual(readdirSync(new URL('svg/', import.meta.url)).sort(), names.map(n => n + '.svg').sort())
  const listed = (path, pattern) => [...read(path).matchAll(pattern)].map(m => m[1]).sort()
  assert.deepEqual(listed('board.js', /'([a-z]+-[a-z]+)':/g), [...names].sort())
  assert.deepEqual(listed('README.md', /`([a-z]+-[a-z]+)`(?=[,|\s]+(?:`|\n))/g), [...names].sort())
})

for (const name of names) {
  test(name + ' SVG는 생성 결과와 같고 볼트가 그림 안에 있다', () => {
    const hold = draw(name), { box: [left, top, right, bottom], bolt: [x, y] } = hold
    assert.equal(read(`svg/${name}.svg`), svg(hold))
    assert.ok(x - 6 > left && x + 6 < right && y - 6 > top && y + 6 < bottom)
  })
}
