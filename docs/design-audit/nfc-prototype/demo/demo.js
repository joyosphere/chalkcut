const $ = selector => document.querySelector(selector)
const sections = { H01: 'home', H02: 'member', C06: 'invalid', C07: 'unsent', C08: 'unknown',
  L01: 'empty', L02: 'list', L03: 'player', L04: 'select', L05: 'select' }
const routes = new Map()
for (const [module, screens] of Object.entries({
  entry: 'K01 현장|P01 포스터', home: 'H01 홈|H02 환영|H03 계정',
  tap: 'C01 현장 로그인|C02 첫 태그 안내|C03 출력 중|C04 완료',
  help: 'C05 중복|C06 주소 만료|C07 미전송|C08 결과 불명',
  clips: 'L01 빈 영상함|L02 목록|L03 재생|L04 선택|L05 저장', label: 'S01 라벨',
})) {
  for (const name of screens.split('|')) {
    const unit = name.slice(0, 3)
    routes.set(unit, module)
    $('select').add(new Option(name, unit))
  }
}
const frame = (id, title, src) => Object.assign(document.createElement('iframe'), { id, title, src })
function show(unit, { origin = 'home', reprint = false, clips = false, email } = {}) {
  const module = routes.get(unit)
  if (!module) throw Error('연결되지 않은 시안: ' + unit)
  history.replaceState(null, '', '#' + unit)
  const live = frame('live', 'ChalkCut 시제품', '../' + module + '/index.html#' + unit)
  live.inert = true
  for (const control of document.querySelectorAll('nav button, nav a')) control.hidden = true
  $('output').textContent = '시연 준비 중'
  live.onload = () => {
    const doc = live.contentDocument
    if (unit === 'H01') doc.forms.demo.elements.entry.value = origin
    if (unit === 'S01' && email && doc.querySelector('main span').textContent !== email) doc.querySelector('#length').click()
    if (unit === 'C04' && email) doc.querySelector('#email').textContent = email
    // C04는 이동 이벤트보다 먼저 조작부를 비우므로 변경 시점에 보관한다.
    const saved = doc.querySelector('input[type=checkbox]')
    if (saved) {
      saved.checked = clips
      saved.onchange = () => { clips = saved.checked }
    }
    let current
    live.contentWindow.addEventListener('nfc:go', ({ detail: { unit: next } }) => {
      if (current === 'S01') email = doc.querySelector('main span').textContent
      if (next === 'K01' && ['C04', 'C05', 'C07', 'C08'].includes(current)) reprint = true
      show(next, { origin: module === 'entry' ? 'poster' : 'clips', reprint, clips, email })
    })
    function sync() {
      const section = doc.querySelector('main section[id]:not([hidden])')
      const active = section?.id.slice(-3) || doc.querySelector('summary span')?.textContent.split(' · ')[0] || unit
      if (active === current) return
      current = active
      $('output').textContent = (reprint && ['C03', 'S01'].includes(current) ? '같은 무늬 재출력 · ' : '대역 · ') + current
      $('nav a').hidden = current !== 'S01'
      $('#expired').hidden = current !== 'K01'
      $('#expired').onclick = () => show('C06', { reprint, clips, email })
      $('#compare').hidden = !sections[current]
      $('#compare').textContent = '시안 비교'
      $('#audit')?.remove()
      $('#compare').onclick = () => {
        const audit = $('#audit')
        if (audit) audit.remove()
        else $('main').append(frame('audit', '기존 시안 대조표', '../../nfc-visual-audit.html#' + sections[current]))
        $('#compare').textContent = audit ? '시안 비교' : '시연 복귀'
      }
    }
    new MutationObserver(sync).observe(doc.body, { subtree: true, childList: true, attributeFilter: ['hidden'] })
    sync()
    live.inert = false
  }
  $('main').replaceChildren(live)
}
$('select').onchange = ({ target }) => { show(target.value); target.value = '' }
window.onhashchange = () => show(location.hash.slice(1))
show(location.hash.slice(1) || 'K01')
