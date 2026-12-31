const main = document.querySelector('main')
const statusLine = document.querySelector('output')
const actions = document.querySelector('#actions')
const clips = document.querySelector('input')

function controls(message, choices = {}, focus = true) {
  statusLine.textContent = message
  actions.replaceChildren()
  for (const [name, act] of Object.entries(choices)) {
    const button = document.createElement('button')
    button.textContent = name
    button.onclick = act
    actions.append(button)
  }
  if (focus) statusLine.focus()
}

function go(unit, note, choices) {
  main.hidden = clips.parentElement.hidden = true
  controls('도착 대역 · ' + unit + ' · ' + note, choices)
  window.dispatchEvent(new CustomEvent('nfc:go', { detail: { unit } }))
}

function station(reprint) {
  const tag = () => go('C03', reprint ? '기존 발급 · 같은 무늬로 한 장 더 · 과거 영상 유지' : '새 작업 접수')
  const help = 'K01 · Unlock your phone. Tap here. Check the NFC mark and your NFC settings. Still no response? Ask the front desk.'
  go('K01', '현장에서 새로 태그하세요.', {
    '반응 없음': () => controls(help, { '새로 태깅': tag }), '새로 태깅': tag,
  })
}

function start() {
  const unit = /^#C0[5-8]$/.test(location.hash) ? location.hash.slice(1) : 'C06'
  const desk = unit === 'C07' || unit === 'C08'
  const section = document.querySelector('template').content.getElementById(desk ? 'desk' : unit).cloneNode(true)
  section.id = unit
  document.querySelector('#screen').replaceChildren(section)
  main.hidden = clips.checked = false
  clips.parentElement.hidden = unit !== 'C05'
  for (const link of document.links) link.setAttribute('aria-current', link.hash === '#' + unit ? 'page' : 'false')
  if (unit === 'C05') {
    section.querySelector('button').onclick = () => clips.checked ? go('L02', '영상 목록') : go('L01', '빈 영상함')
  }
  const message = desk ? '출력 문제 · 데스크 문의 문구 초안 · 자동 재전송 없음'
    : unit === 'C05' ? '완료 주소 다시 열기 · 분실이나 훼손 시 현장에서 새로 태그하세요.'
    : '주소 만료 또는 다른 회원이 사용한 주소입니다.'
  controls(message, { '스테이션으로 복귀': () => station(unit !== 'C06') }, false)
  main.focus()
}
window.addEventListener('hashchange', start)
for (const link of document.links) link.onclick = () => { if (link.hash === location.hash) start() }
start()
