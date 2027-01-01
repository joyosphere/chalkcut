// 홀드 입체를 만드는 거리 함수. x 오른쪽, y 위, z 벽에서 바깥쪽이며 벽은 z=0이다.
// 각 입체는 { d: 거리, id: 면 번호 }를 가진다. 면 번호가 바뀌고 법선이 꺾이는 곳이 모서리 선이 된다.
const { abs, cos, hypot, max, min, sin, sqrt, PI } = Math
const clamp = (v, a, b) => max(a, min(b, v))
let ids = 0
const face = () => ++ids
// 파낸 면의 번호. 그림에서 더 어둡게 칠한다.
export const hollow = new Set()
export const resetFaces = () => { ids = 0; hollow.clear() }

export function spline(points, closed = true, steps = 10) {
  const n = points.length, out = []
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const at = k => points[closed ? (i + k + n) % n : clamp(i + k, 0, n - 1)]
    const [a, b, c, d] = [at(-1), at(0), at(1), at(2)]
    for (let s = 0; s < steps; s++) {
      const t = s / steps
      out.push(b.map((_, j) => .5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t +
        (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t)))
    }
  }
  if (!closed) out.push(points.at(-1))
  return out
}

// 2차원 윤곽의 부호 있는 거리를 격자에 미리 계산한다.
const SPAN = 84, N = 168
function grid(fn) {
  const data = new Float32Array((N + 1) ** 2)
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) data[j * (N + 1) + i] = fn(i * SPAN * 2 / N - SPAN, j * SPAN * 2 / N - SPAN)
  return data
}
function sample(data, x, y) {
  const u = clamp((x + SPAN) * N / SPAN / 2, 0, N - .001), v = clamp((y + SPAN) * N / SPAN / 2, 0, N - .001)
  const i = u | 0, j = v | 0, s = u - i, t = v - j, k = j * (N + 1) + i
  return (data[k] * (1 - s) + data[k + 1] * s) * (1 - t) + (data[k + N + 1] * (1 - s) + data[k + N + 2] * s) * t
}
function blur(data, radius) {
  const weights = []
  for (let k = -radius * 2; k <= radius * 2; k++) weights.push(Math.exp(-k * k / (2 * radius * radius)))
  const sum = weights.reduce((a, b) => a + b), half = radius * 2
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const source = data.slice()
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      let v = 0
      for (let k = -half; k <= half; k++) v += weights[k + half] * source[clamp(j + k * dy, 0, N) * (N + 1) + clamp(i + k * dx, 0, N)]
      data[j * (N + 1) + i] = v / sum
    }
  }
  return data
}
function outline(polygon) {
  return grid((x, y) => {
    let best = 1e9, inside = false
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [ax, ay] = polygon[j], [bx, by] = polygon[i], ex = bx - ax, ey = by - ay
      const t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1)
      best = min(best, hypot(x - ax - ex * t, y - ay - ey * t))
      if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
    }
    return inside ? -best : best
  })
}

// 윤곽을 부풀린 입체. power가 클수록 옆면이 서고 윗면이 평평해진다.
export function dome(polygon, height, { power = 2, soft = 3, lift = () => 1, reach = 1 } = {}) {
  const edge = outline(polygon), deep = -edge.reduce((a, b) => min(a, b)) * reach, id = face()
  const top = blur(grid((x, y) => {
    const inner = clamp(-sample(edge, x, y) / deep, 0, 1)
    return inner && height * (1 - (1 - inner) ** power) ** (1 / power)
  }), soft)
  return { d: (x, y, z) => max((z - sample(top, x, y) * lift(x, y)) * .42, sample(edge, x, y)), id: () => id }
}
// 모서리를 둥글린 판. slope는 윗면의 기울기다.
export function slab(polygon, height, round = 2, slope = [0, 0]) {
  const edge = outline(polygon), top = face(), side = face()
  const parts = (x, y, z) => [sample(edge, x, y) + round, (z - height - x * slope[0] - y * slope[1]) * .9 + round]
  return {
    d: (x, y, z) => { const [a, b] = parts(x, y, z); return min(max(a, b), 0) + hypot(max(a, 0), max(b, 0)) - round },
    id: (x, y, z) => { const [a, b] = parts(x, y, z); return a > b ? side : top }
  }
}
export function ellipsoid([cx, cy, cz], [rx, ry, rz], angle = 0) {
  const id = face(), c = cos(angle * PI / 180), s = sin(angle * PI / 180), small = min(rx, ry, rz)
  return {
    d: (x, y, z) => {
      const dx = x - cx, dy = y - cy
      const k = sqrt(((dx * c + dy * s) / rx) ** 2 + ((dy * c - dx * s) / ry) ** 2 + ((z - cz) / rz) ** 2)
      return (k - 1) * small * .9
    },
    id: () => id
  }
}
export function torus(radius, height, thick) {
  const id = face()
  return { d: (x, y, z) => hypot(hypot(x, y) - radius, z - height) - thick, id: () => id }
}
// 굵기가 변하는 관. 점은 [x, y, z, 반지름]이다.
export function tube(points, steps = 7) {
  const path = spline(points, false, steps), id = face()
  return {
    d: (x, y, z) => {
      let best = 1e9
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i], ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2]
        const t = clamp(((x - a[0]) * ex + (y - a[1]) * ey + (z - a[2]) * ez) / (ex * ex + ey * ey + ez * ez || 1), 0, 1)
        best = min(best, hypot(x - a[0] - ex * t, y - a[1] - ey * t, z - a[2] - ez * t) - a[3] - (b[3] - a[3]) * t)
      }
      return best * .9
    },
    id: () => id
  }
}
// 평면으로 둘러싼 다면체. 평면은 지나는 점 셋이며 안쪽 점을 기준으로 바깥 방향을 정한다.
export function facets(planes, inside = [0, 0, 1]) {
  return hull(planes.map(([a, b, c]) => {
    const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i])
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    const length = hypot(...n)
    n = n.map(v => v / length)
    let offset = n[0] * a[0] + n[1] * a[1] + n[2] * a[2]
    if (n[0] * inside[0] + n[1] * inside[1] + n[2] * inside[2] > offset) { n = n.map(v => -v); offset = -offset }
    return [...n, offset]
  }))
}
// 바깥 방향과 원점에서의 거리로 평면을 정한 볼록한 덩어리
export function hull(planes) {
  const sides = planes.map(([x, y, z, offset]) => { const l = hypot(x, y, z); return [x / l, y / l, z / l, offset, face()] })
  const pick = (x, y, z) => {
    let best = -1e9, id = 0
    for (const s of sides) { const v = s[0] * x + s[1] * y + s[2] * z - s[3]; if (v > best) { best = v; id = s[4] } }
    return [best, id]
  }
  return { d: (...p) => pick(...p)[0], id: (...p) => pick(...p)[1] }
}
export function half(nx, ny, nz, offset) {
  const length = hypot(nx, ny, nz), id = face()
  return { d: (x, y, z) => (nx * x + ny * y + nz * z) / length - offset, id: () => id }
}
const blend = (a, b, k) => k ? max(k - abs(a - b), 0) ** 2 / k / 4 : 0
export const join = (k, ...all) => all.reduce((a, b) => ({
  d: (...p) => { const u = a.d(...p), v = b.d(...p); return min(u, v) - blend(u, v, k) },
  id: (...p) => a.d(...p) < b.d(...p) ? a.id(...p) : b.id(...p)
}))
export const carve = (k, a, ...tools) => tools.reduce((a, b) => hollow.add(b.id(0, 0, 0)) && ({
  d: (...p) => { const u = a.d(...p), v = -b.d(...p); return max(u, v) + blend(u, v, k) },
  id: (...p) => a.d(...p) > -b.d(...p) ? a.id(...p) : b.id(...p)
}), a)
export const meet = (k, a, b) => ({
  d: (...p) => { const u = a.d(...p), v = b.d(...p); return max(u, v) + blend(u, v, k) },
  id: (...p) => a.d(...p) > b.d(...p) ? a.id(...p) : b.id(...p)
})
