// 홀드 입체를 비스듬히 내려다본 모습으로 투영하고, 빛을 받는 면에 분필 선을 그어 SVG로 만든다.
// 실행: node docs/design-audit/nfc-prototype/holds/draw.mjs [이름…]
import { mkdirSync, writeFileSync } from 'node:fs'
import { shapes } from './shapes.mjs'
import { hollow, resetFaces } from './solid.mjs'

const { abs, acos, cos, hypot, max, min, round, sin, PI } = Math
const TILT = .46, VIEW = 76, SIZE = 304, UNIT = VIEW * 2 / SIZE
const LIGHT = unit([-.54, .74, .34])
const away = [0, -sin(TILT), -cos(TILT)], up = [0, cos(TILT), -sin(TILT)]

export const inks = { lime: '#d4ff27', blue: '#459fff', orange: '#ff922e', mint: '#4ed7ac', red: '#ff565c', chalk: '#f5f5ee' }

function unit(v) { const l = hypot(...v) || 1; return v.map(a => a / l) }
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const num = v => String(round(v * 10) / 10 || 0)
const project = ([x, y, z]) => [x, -(y * up[1] + z * up[2])]
function random(seed) { return () => (seed = seed * 16807 % 2147483647) / 2147483647 }

// 화면의 각 점에서 표면을 찾아 밝기, 법선, 깊이, 면 번호를 기록한다.
function trace(solid) {
  const size = SIZE + 1, label = new Uint16Array(size * size), depth = new Float32Array(size * size).fill(1e3)
  const normal = new Float32Array(size * size * 3), light = new Float32Array(size * size), pit = new Float32Array(size * size), spot = new Float32Array(size * size * 3)
  const field = (x, y, z) => max(solid.d(x, y, z), -z)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const sx = i * UNIT - VIEW, sy = VIEW - j * UNIT
    // 벽에서 52만큼 떨어진 평면부터 벽까지 전진한다.
    let t = 0
    const p = [sx, 0, 52]
    p[1] = (sy - p[2] * up[2]) / up[1]
    for (let n = 0; n < 130; n++) {
      const d = solid.d(...p)
      if (d < .04) break
      for (let k = 0; k < 3; k++) p[k] += away[k] * d
      t += d
      if (p[2] < 0) break
    }
    if (p[2] < 0 || solid.d(...p) > .5) continue
    const k = j * size + i, e = .35, [x, y, z] = p
    const slope = [field(x + e, y, z) - field(x - e, y, z), field(x, y + e, z) - field(x, y - e, z), solid.d(x, y, z + e) - solid.d(x, y, z - e)]
    const n = unit(slope), steep = hypot(...slope) / e / 2 || 1
    // 오목한 곳은 표면에서 조금 떨어진 지점의 여유 거리가 작으므로 어둡게 한다.
    let open = 1
    for (const r of [3, 7, 13]) open -= max(0, r - solid.d(x + n[0] * r, y + n[1] * r, z + n[2] * r) / steep) / r * .42
    let shade = 1
    for (let s = 2; s < 46 && shade; s += 2.2) if (solid.d(x + LIGHT[0] * s, y + LIGHT[1] * s, z + LIGHT[2] * s) < -.2) shade = 0
    label[k] = solid.id(x, y, z); depth[k] = t
    normal.set(n, k * 3); spot.set(p, k * 3)
    light[k] = max(0, dot(n, LIGHT)) * (.3 + .7 * shade) * max(0, open) * (hollow.has(label[k]) ? .58 : 1) + .06
    pit[k] = hollow.has(label[k]) ? .58 - light[k] : 1 - open
  }
  return { size, label, depth, normal, light, pit, spot }
}

function smooth(data, size, radius) {
  let source = Float32Array.from(data)
  const w = [], half = Math.ceil(radius * 2.5)
  for (let k = -half; k <= half; k++) w.push(Math.exp(-k * k / (2 * radius * radius)))
  const sum = w.reduce((a, b) => a + b)
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const out = new Float32Array(size * size)
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      let v = 0
      for (let k = -half; k <= half; k++) v += w[k + half] * source[max(0, min(size - 1, j + k * dy)) * size + max(0, min(size - 1, i + k * dx))]
      out[j * size + i] = v / sum
    }
    source = out
  }
  return source
}

// 격자 값이 level을 지나는 선을 이어 붙인다. 좌표는 격자 단위다.
function contour(data, size, level, valid = () => true) {
  const links = new Map(), points = new Map()
  const add = (a, b) => { for (const [p, q] of [[a, b], [b, a]]) links.has(p) ? links.get(p).push(q) : links.set(p, [q]) }
  for (let j = 0; j < size - 1; j++) for (let i = 0; i < size - 1; i++) {
    const k = j * size + i, q = [data[k], data[k + 1], data[k + size + 1], data[k + size]], on = q.map(v => v > level)
    if (on[0] === on[1] && on[1] === on[2] && on[2] === on[3] || !valid(k)) continue
    const cross = []
    for (const [a, b, key, x, y, dx, dy] of [[0, 1, k * 2, i, j, 1, 0], [1, 2, k * 2 + 3, i + 1, j, 0, 1], [3, 2, (k + size) * 2, i, j + 1, 1, 0], [0, 3, k * 2 + 1, i, j, 0, 1]]) {
      if (on[a] === on[b]) continue
      const t = (level - q[a]) / (q[b] - q[a])
      points.set(key, [x + dx * t, y + dy * t])
      cross.push(key)
    }
    add(cross[0], cross[1])
    if (cross.length > 2) add(cross[2], cross[3])
  }
  const lines = [], used = new Set()
  const walk = start => {
    const line = [start]
    used.add(start)
    for (let at = start; ;) {
      const next = links.get(at).find(n => !used.has(n))
      if (next === undefined) { if (line.length > 2 && links.get(at).includes(start)) line.push(start); break }
      used.add(next); line.push(next); at = next
    }
    lines.push(line.map(key => points.get(key)))
  }
  for (const [key, near] of links) if (near.length === 1 && !used.has(key)) walk(key)
  for (const key of links.keys()) if (!used.has(key)) walk(key)
  return lines
}

function thin(line, tolerance) {
  if (line.length < 3) return line
  const [a, b] = [line[0], line.at(-1)], length = hypot(b[0] - a[0], b[1] - a[1])
  let far = 0, at = 0
  for (let i = 1; i < line.length - 1; i++) {
    const p = line[i], d = length < .01 ? hypot(p[0] - a[0], p[1] - a[1]) : abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length
    if (d > far) { far = d; at = i }
  }
  return far <= tolerance ? [a, b] : [...thin(line.slice(0, at + 1), tolerance).slice(0, -1), ...thin(line.slice(at), tolerance)]
}
// 격자를 SVG 좌표로 옮기면서 손으로 그은 듯한 느린 흔들림을 함께 준다.
const toUnits = line => line.map(([i, j]) => {
  const x = i * UNIT - VIEW, y = j * UNIT - VIEW
  return [x + .75 * sin(y * .13 + 1) + .35 * sin(y * .31 + x * .05), y + .75 * sin(x * .11 + 2) + .35 * sin(x * .27 - y * .06)]
})
function path(line, tolerance = .22) {
  const closed = line.length > 3 && hypot(line[0][0] - line.at(-1)[0], line[0][1] - line.at(-1)[1]) < .01
  const p = thin(line, tolerance), mid = (a, b) => `${num((a[0] + b[0]) / 2)} ${num((a[1] + b[1]) / 2)}`
  if (p.length < 3) return `M${p.map(a => a.map(num).join(' ')).join('L')}`
  let d = closed ? 'M' + mid(p[0], p[1]) : `M${num(p[0][0])} ${num(p[0][1])}`
  for (let i = 1; i < p.length - 1; i++) d += `Q${num(p[i][0])} ${num(p[i][1])} ${i === p.length - 2 && !closed ? p[i + 1].map(num).join(' ') : mid(p[i], p[i + 1])}`
  return closed ? d + `Q${num(p[0][0])} ${num(p[0][1])} ${mid(p[0], p[1])}Z` : d
}
const span = line => line.slice(1).reduce((s, p, i) => s + hypot(p[0] - line[i][0], p[1] - line[i][1]), 0)

export function draw(name) {
  resetFaces()
  const shape = shapes[name], solid = shape.make(), view = trace(solid), { size, label, depth, normal, spot } = view
  const rand = random([...name].reduce((s, c) => s * 31 + c.charCodeAt(0) | 0, 7) >>> 1)
  const light = smooth(view.light, size, 1.2), body = Float32Array.from(label, v => v ? 1 : 0)
  const angle = (a, b) => acos(max(-1, min(1, normal[a * 3] * normal[b * 3] + normal[a * 3 + 1] * normal[b * 3 + 1] + normal[a * 3 + 2] * normal[b * 3 + 2])))

  // 바깥 윤곽
  const rim = contour(smooth(body, size, 1.1), size, .5).map(toUnits).filter(l => span(l) > 8)
  const shell = rim.map(l => path(l)).join('')

  // 면이 바뀌면서 꺾이거나 앞뒤로 겹치는 곳의 모서리
  const creases = []
  for (const id of new Set(label)) {
    if (!id) continue
    const mask = smooth(Float32Array.from(label, v => v === id ? 1 : 0), size, 1)
    for (const line of contour(mask, size, .5)) {
      let run = []
      const flush = () => { if (span(run) * UNIT > 9) creases.push(run); run = [] }
      for (const p of line) {
        const i = round(p[0]), j = round(p[1]), k = j * size + i
        const gx = mask[k + 1] - mask[k - 1], gy = mask[k + size] - mask[k - size], g = hypot(gx, gy) || 1
        const a = round(j + gy / g * 3.2) * size + round(i + gx / g * 3.2), b = round(j - gy / g * 3.2) * size + round(i - gx / g * 3.2)
        const edge = label[a] && label[b] && label[b] !== id && id < label[b] && (angle(a, b) > .3 || abs(depth[a] - depth[b]) > 7)
        edge ? run.push(p) : flush()
      }
      flush()
    }
  }

  // 표면을 평행한 평면으로 잘라 얻은 선. 면의 기울기를 따라 휘고, 밝을수록 촘촘하다.
  const sweep = unit(shape.hatch ?? [.78, .5, -.55]), lay = Float32Array.from(label, (v, k) => v ? dot([spot[k * 3], spot[k * 3 + 1], spot[k * 3 + 2]], sweep) : 0)
  const rough = new Set(shape.rough)
  const solidCell = k => label[k] && !rough.has(label[k]) && label[k] === label[k + 1] && label[k] === label[k + size] && label[k] === label[k + size + 1]
  const strokes = []
  let turn = 0
  for (let level = -74; level < 74; level += 1.25 + rand() * .75, turn++) {
    const floor = [.3, .68, .46, .8][turn % 4] + (rand() - .5) * .1
    for (const line of contour(lay, size, level, solidCell)) {
      let run = []
      const flush = () => { const l = toUnits(run); if (span(l) > 3.5) strokes.push(l); run = [] }
      for (const p of line) {
        if (light[round(p[1]) * size + round(p[0])] > floor && rand() > .006) run.push(p); else flush()
      }
      flush()
    }
  }
  // 손이 닿는 거친 면과 그늘에는 선 대신 알갱이를 찍는다.
  const grain = ['', '']
  for (let n = 0; n < 5200; n++) {
    const i = rand() * size | 0, j = rand() * size | 0, k = j * size + i, t = light[k]
    if (!label[k] || body[k - 4] + body[k + 4] + body[k - 4 * size] + body[k + 4 * size] < 4) continue
    if (rand() < (rough.has(label[k]) ? .2 + t * 1.1 : t < .42 ? .055 : 0)) grain[rand() * 2 | 0] += `M${num(i * UNIT - VIEW)} ${num(j * UNIT - VIEW)}h.1`
  }
  // 빛의 반대쪽 윤곽은 한 번 더 그어 무게를 준다.
  const weight = []
  for (const line of rim) {
    let run = []
    const flush = () => { if (span(run) > 6) weight.push(run); run = [] }
    for (let i = 0; i < line.length - 1; i++) {
      const [x, y] = line[i], a = line[max(0, i - 3)], b = line[min(line.length - 1, i + 3)], g = hypot(b[0] - a[0], b[1] - a[1]) || 1
      const nx = (b[1] - a[1]) / g, ny = -(b[0] - a[0]) / g, k = round((y + ny * 2 + VIEW) / UNIT) * size + round((x + nx * 2 + VIEW) / UNIT)
      const side = label[k] ? -1 : 1
      side * (nx * .5 + ny * .85) > .25 ? run.push(line[i]) : flush()
    }
    flush()
  }
  const tone = (data, level) => contour(smooth(data, size, 2.2), size, level).map(toUnits).filter(l => span(l) > 14).map(l => path(l, .5)).join('')

  const touch = ([x, y]) => { let z = 56; while (z > 0 && solid.d(x, y, z) > .1) z -= .25; return project([x, y, z]) }
  const [bx, by] = touch(shape.bolt)
  const dots = (list, r, w) => list.map(p => { const [x, y] = touch(p); return `<ellipse cx="${num(x)}" cy="${num(y)}" rx="${r}" ry="${num(r * .88)}" stroke-width="${w}"/>` }).join('')
  const xs = rim.flat().map(p => p[0]), ys = rim.flat().map(p => p[1]), pad = 5
  const box = [min(...xs) - pad, min(...ys) - pad, max(...xs) + pad, max(...ys) + pad].map(round)
  const groups = [[], [], []]
  for (const s of strokes) groups[rand() * 3 | 0].push(path(s, .3))
  // 반투명 색은 WebKit 필터 안에서 더 밝게 합성되므로 벽 색과 미리 섞는다.
  const mix = share => `color-mix(in srgb, currentColor ${share}%, #0a0b09)`
  const area = (d, fill) => `<path d="${d}" fill="${fill}" fill-rule="evenodd" stroke="none"/>\n`
  const line = (d, width, share = 100, more = '') => `<path d="${d}" stroke-width="${width}"${share < 100 ? ` stroke="${mix(share)}"` : ''}${more}/>\n`
  const art = `<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" filter="url(#dust)">
${area(shell, mix(10))}${area(tone(view.light, .5), mix(22))}${area(tone(view.pit, .3), '#070805')}${
  line(groups[0].join(''), .7, 66)}${line(groups[1].join(''), 1.15, 82)}${line(groups[2].join(''), 1.7, 93)}${
  line(creases.map(l => path(toUnits(l))).join(''), 2)}${line(grain[0], 1.1, 78)}${line(grain[1], 1.7, 64)}${line(shell, 2.6)}${
  line(weight.map(l => path(l)).join(''), 2.8, 100, ' transform="translate(.7 .9)"')}${line(shell, 1, 84, ' transform="translate(-.9 1) scale(.985)"')}</g>
<g fill="#0a0b09" stroke="currentColor" opacity=".9">${dots(shape.screws, 1.7, 1)}${dots(shape.nuts ?? [], 2.1, 1)}</g>
<g transform="translate(${num(bx)} ${num(by)})"><ellipse rx="6.1" ry="5.6" fill="#131410" stroke="#e2ddc8" stroke-width="1.65"/><path d="M-3 0L-1.5-2.4H1.5L3 0L1.5 2.4H-1.5Z" fill="none" stroke="#cfcbb7" stroke-width="1.15"/></g>`
  return { name, kind: shape.kind, box, bolt: [round(bx * 10) / 10, round(by * 10) / 10], art }
}

const dust = `<filter id="dust" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence baseFrequency=".48" numOctaves="3" seed="14" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.6" xChannelSelector="R" yChannelSelector="G"/></filter>`
// 그림이나 CSS 배경으로만 불러온다. 주소 끝에 #blue처럼 붙여 색을 고른다. 문서에 직접 넣으면 id와 style이 겹친다.
export function svg({ box, bolt, art }) {
  const names = Object.keys(inks), targets = names.slice(1).map(n => `#${n}:target~#art`)
  return `<!-- Generated by draw.mjs -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box[0]} ${box[1]} ${box[2] - box[0]} ${box[3] - box[1]}" data-bolt="${bolt.join(' ')}">
<style>#art{color:${inks.lime}}${targets.map((t, i) => `${t}{color:${inks[names[i + 1]]}}`).join('')}</style>
<defs>${dust}</defs>${names.map(n => `<g id="${n}"/>`).join('')}
<g id="art">
${art}
</g>
</svg>
`
}

if (import.meta.main) {
  const folder = new URL('./svg/', import.meta.url), wanted = process.argv.slice(2)
  mkdirSync(folder, { recursive: true })
  for (const name of wanted.length ? wanted : Object.keys(shapes)) {
    const hold = draw(name), text = svg(hold)
    writeFileSync(new URL(name + '.svg', folder), text)
    console.log(name, (text.length / 1024).toFixed(1) + 'KB')
  }
}
