const byId = id => document.getElementById(id)
const start = /^#C0[1-4]$/.test(location.hash) ? location.hash.slice(1) : 'C01'
const saved = history.state
let { unit = start, repeat = false, jobs = ['C03', 'C04'].includes(start) ? 1 : 0, target = '' } = saved ?? {}
const controls = byId('controls')

function button(label, action) {
  const el = document.createElement('button')
  el.textContent = label
  el.onclick = action
  controls.append(el)
}
function go(id) {
  target = id
  draw()
  window.dispatchEvent(new CustomEvent('nfc:go', { detail: { unit: id } }))
}
function tap() {
  if (unit === 'C04') return go('K01')
  if (unit !== 'C03') jobs++
  unit = 'C03'
  target = ''
  draw()
}
function retry(message, label) {
  byId('notice').textContent = message
  byId('google').textContent = label
  draw()
  byId('google').focus()
}
byId('google').onclick = () => {
  controls.replaceChildren('Google 로그인 대역')
  button('로그인 성공', () => { repeat = true; unit = 'C02'; draw() })
  button('취소', () => retry('Sign-in canceled.', 'Continue with Google'))
  button('인증 실패', () => retry('We couldn’t sign you in.', 'Try again with Google'))
  controls.querySelector('button').focus()
}
byId('clips').onclick = () => go(byId('hasClips').checked ? 'L02' : 'L01')
byId('reset').onclick = () => { history.replaceState(null, '', '#C01'); location.reload() }

function draw() {
  history.replaceState({ unit, repeat, jobs, target }, '')
  const external = target && !['K01', 'S01'].includes(target)
  document.querySelector('main').hidden = !!external
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== 'step-' + unit
  byId('status').textContent = '시뮬레이션 · ' + unit + ' · 접수 ' + jobs + '건'
  byId('destination').textContent = target && '대역: ' + target
  controls.replaceChildren()
  if (external) return byId('reset').focus()
  if (unit === 'C01') {
    controls.append('다른 회원으로 시작')
    button('로그인 상태로 태그', tap)
    button('포스터 사전 로그인', () => { unit = 'C02'; draw() })
  } else if (unit === 'C02') {
    byId('instruction').textContent = repeat ? 'Tap again.' : 'Tap here.'
    if (target === 'K01') button('새 태그', tap)
    else button('K01 표식 보기', () => go('K01'))
  } else if (unit === 'C03') {
    button('출력 확인', () => { unit = 'C04'; go('S01') })
    button('미전송', () => go('C07'))
    button('결과 불명', () => go('C08'))
    button('다시 태그', tap)
  } else {
    controls.innerHTML = '<label><input type="checkbox" id="hasClips"> 보유 영상 있음</label>'
    button('완료 주소 다시 열기', () => go('C05'))
    button('다시 태그', tap)
  }
  document.querySelector('main').focus({ preventScroll: true })
  window.scrollTo(0, 0)
}
if (saved && unit === 'C04' && (!target || target === 'S01')) go('C05')
else draw()
