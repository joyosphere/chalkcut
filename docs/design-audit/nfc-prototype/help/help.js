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

function station(reissue) {
  const tag = () => go('C03', reissue ? '재발급 · 이전 발급 종료 · 새 무늬 · 과거 영상 유지' : '새 작업 접수')
  const help = 'K01 · Unlock your phone. Tap here. Check the NFC mark and your NFC settings. Still no response? Ask the front desk.'
  go('K01', '현장에서 새로 태그하세요.', {
    '반응 없음': () => controls(help, { '새로 태깅': tag }), '새로 태깅': tag,
  })
}

function replacement() {
  controls('직원이 확인하고 안내하기 전에는 재발급하지 않습니다.', {
    '직원: 재발급 확인 및 안내': () => station(true),
  })
}

function start() {
  const unit = /^#C0[5-8]$/.test(location.hash) ? location.hash.slice(1) : 'C06'
  const section = document.querySelector('template').content.getElementById(unit).cloneNode(true)
  document.querySelector('#screen').replaceChildren(section)
  main.hidden = clips.checked = false
  clips.parentElement.hidden = unit !== 'C05'
  for (const link of document.links) link.setAttribute('aria-current', link.hash === '#' + unit ? 'page' : 'false')
  if (unit === 'C05') {
    section.querySelector('button').onclick = () => clips.checked ? go('L02', '영상 목록') : go('L01', '빈 영상함')
    controls('이미 발급했습니다. 다시 출력하지 않습니다.', { '분실·훼손 신고': replacement }, false)
  } else if (unit === 'C06') {
    controls('주소 만료 또는 다른 회원이 사용한 주소입니다.', { '스테이션으로 복귀': () => station(false) }, false)
  } else if (unit === 'C07') {
    controls('이전 작업 만료 · 직원 안내 전에는 새 작업을 받지 않습니다.', {
      '재태깅': () => { statusLine.textContent = 'C07 · 이전 작업 만료 · 다시 접수하지 않습니다.' },
      '프린터 복구': () => controls('복구 후에도 이전 작업은 만료된 상태입니다.', {
        '직원: 미전송 확인 및 새 태깅 안내': () => station(false),
      }),
    }, false)
  } else {
    controls('결과 불명 · 재전송 금지 · 영상 귀속 보류', {
      '재태깅': () => { statusLine.textContent = 'C08 유지 · 새 작업 없음 · 영상 귀속 보류' },
      '직원: 본인 라벨 출력 확인': () => go('C04', '기존 작업 · You’re checked in. Stick it on your back before you climb. View clips'),
      '직원: 출력 실패 확인': replacement,
    }, false)
  }
  main.focus()
}
window.addEventListener('hashchange', start)
for (const link of document.links) link.onclick = () => { if (link.hash === location.hash) start() }
start()
