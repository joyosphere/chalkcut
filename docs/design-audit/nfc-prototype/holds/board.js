const PITCH = 46
const inks = { lime: ['라임', '#d4ff27'], blue: ['파랑', '#459fff'], orange: ['주황', '#ff922e'], mint: ['민트', '#4ed7ac'], red: ['빨강', '#ff565c'], chalk: ['흰색', '#f5f5ee'] }
const kinds = [
  ['저그', '손 전체가 들어가 가장 잡기 쉽다.', { 'jug-moon': '초승달 저그', 'jug-ring': '고리 저그', 'jug-bowl': '그릇 저그', 'jug-bucket': '버킷 저그' }],
  ['엣지', '손가락 끝만 걸리는 얇은 턱이다.', { 'edge-chip': '삼각 칩, 발 홀드로도 쓴다', 'edge-rail': '긴 막대 엣지', 'edge-comma': '쉼표 엣지', 'edge-strata': '지층 엣지' }],
  ['슬로퍼', '걸리는 턱이 없어 손바닥 마찰로 버틴다.', { 'sloper-dome': '반구 슬로퍼', 'sloper-loaf': '식빵 슬로퍼', 'sloper-ripple': '물결 홈 슬로퍼', 'sloper-saddle': '안장 슬로퍼' }],
  ['핀치', '엄지와 손가락으로 양쪽을 집는다.', { 'pinch-waist': '허리가 좁은 핀치', 'pinch-blade': '긴 쐐기 핀치', 'pinch-arc': '휜 관 핀치', 'pinch-fang': '송곳니 핀치' }],
  ['포켓', '손가락을 구멍에 넣어 잡는다.', { 'pocket-mono': '한 구멍 포켓', 'pocket-twin': '두 구멍 포켓', 'pocket-eye': '눈 모양 포켓', 'pocket-slot': '긴 구멍 포켓' }],
  ['볼륨과 매크로', '벽의 형태를 바꾸는 대형 홀드다.', { 'volume-tri': '삼각 볼륨', 'volume-hex': '육각 볼륨', 'macro-wing': '날개 매크로', 'macro-fork': '갈래 매크로' }],
  ['발 홀드', '발끝으로 딛는 작은 홀드다.', { 'foot-nub': '둥근 돌기', 'foot-pill': '알약 모양', 'foot-step': '비스듬한 턱', 'foot-gem': '각진 보석 모양' }],
  ['바위결', '자연 암벽의 생김새를 옮긴 홀드다.', { 'rock-crack': '세로 크랙', 'rock-drip': '종유석', 'rock-flake': '겹친 플레이크', 'rock-boulder': '화강암 덩어리' }]
]
const names = kinds.flatMap(k => Object.keys(k[2])), order = Object.keys(inks)
const mixed = i => order[(i * 5 + (i >> 2)) % 6]
const sizes = Object.fromEntries(await Promise.all(names.map(async name => {
  const svg = new DOMParser().parseFromString(await (await fetch(`svg/${name}.svg`)).text(), 'image/svg+xml').documentElement
  return [name, { box: svg.getAttribute('viewBox').split(' ').map(Number), bolt: svg.dataset.bolt.split(' ').map(Number) }]
})))

// 볼트가 (col, row) 구멍의 중심에 오도록 그림을 놓는다.
function place(name, col, row, angle = 0) {
  const { box: [x, y, w, h], bolt: [bx, by] } = sizes[name], img = new Image(), at = v => `calc(var(--p) * ${v})`
  img.dataset.name = name
  img.style.cssText = `width:${at(w / PITCH)};left:${at(col + .5 + (x - bx) / PITCH)};top:${at(row + .5 + (y - by) / PITCH)};rotate:${angle}deg;transform-origin:${(bx - x) / w * 100}% ${(by - y) / h * 100}%`
  return img
}

const main = document.querySelector('main')
for (const [title, about, holds] of kinds) {
  const section = document.createElement('section')
  section.innerHTML = `<div><h2>${title}</h2><p>${about}</p></div><div class="frame"><div class="wall"></div></div>`
  for (const [name, label] of Object.entries(holds)) {
    const figure = document.createElement('figure'), { box: [x, y, w, h], bolt: [bx, by] } = sizes[name]
    const img = place(name, Math.round(1.5 + (bx - x - w / 2) / PITCH), Math.round(1.5 + (by - y - h / 2) / PITCH))
    img.alt = label
    figure.append(img)
    figure.insertAdjacentHTML('beforeend', `<figcaption><b>${name}</b><span>${label}</span></figcaption>`)
    section.querySelector('.wall').append(figure)
  }
  main.append(section)
}

for (const px of [96, 64, 44, 28]) {
  const row = document.createElement('div')
  for (const name of ['jug-moon', 'pocket-twin', 'volume-hex', 'edge-comma', 'pinch-fang', 'sloper-ripple', 'macro-fork', 'pocket-eye', 'jug-ring', 'edge-strata', 'foot-gem', 'rock-crack']) {
    const img = new Image(px, px)
    img.dataset.name = name; img.alt = ''
    row.append(img)
  }
  document.querySelector('#sizes').append(row)
}

const mix = document.querySelector('#mix')
for (const [name, col, row, angle, ink] of [
  ['volume-hex', 4, 2, 0, 'chalk'], ['jug-moon', 2, 6, -6, 'lime'], ['edge-chip', 1, 2, 12, 'orange'], ['pinch-arc', 4, 6, 8, 'blue'],
  ['pocket-twin', 7, 4, -4, 'lime'], ['sloper-loaf', 8, 1, -8, 'mint'], ['edge-strata', 8, 7, 5, 'orange'], ['macro-wing', 11, 4, -10, 'red'],
  ['jug-ring', 12, 7, 0, 'lime'], ['pinch-fang', 13, 1, 10, 'blue'], ['volume-tri', 15, 6, 4, 'chalk'], ['edge-rail', 15, 3, -5, 'mint'],
  ['foot-nub', 1, 4, 0, 'red'], ['foot-gem', 10, 2, 6, 'blue'], ['foot-step', 9, 4, 0, 'chalk']
]) {
  const img = place(name, col, row, angle)
  img.alt = ''; img.dataset.ink = ink
  mix.append(img)
}

const field = document.querySelector('fieldset')
field.insertAdjacentHTML('beforeend', [['mixed', ['섞어 보기', 'conic-gradient(#d4ff27,#459fff,#ff922e,#4ed7ac,#ff565c,#d4ff27)']], ...Object.entries(inks)]
  .map(([id, [label, ink]], i) => `<label><input type="radio" name="ink" value="${id}" style="--ink:${ink}" ${i ? '' : 'checked'}>${label}</label>`).join(''))
function paint() {
  const ink = field.querySelector(':checked').value
  // WebKit은 이미 그린 그림의 주소에서 # 뒤만 바뀌면 다시 그리지 않으므로 요소를 새로 만든다.
  document.querySelectorAll('img[data-name]').forEach((old, i) => {
    const img = old.cloneNode()
    img.src = `svg/${img.dataset.name}.svg#${ink === 'mixed' ? img.dataset.ink ?? mixed(i) : ink}`
    old.replaceWith(img)
  })
}
field.onchange = paint
paint()
