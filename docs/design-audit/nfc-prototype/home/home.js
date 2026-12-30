const main = document.querySelector('main')
const demo = document.querySelector('details')
const label = document.querySelector('summary span')
const mock = document.forms.demo.elements

let prepared = 0
function show(unit, content, nav = '') {
  mock.refresh.onchange = null
  label.textContent = unit
  main.innerHTML = `<header><img src="../../../../apps/web/public/checkin/chalkcut-wordmark.svg" alt="ChalkCut">${nav}</header>${content}`
  window.scrollTo(0, 0)
}

function go(unit) {
  mock.refresh.onchange = null
  main.replaceChildren()
  label.textContent = unit === 'C02' ? 'C02 · Tap here.' : unit + ' · /clips'
  demo.open = true
  demo.querySelector('summary').focus()
  window.dispatchEvent(new CustomEvent('nfc:go', { detail: { unit } }))
}

function login(message = '', action = 'Sign in with Google') {
  show('H01', `<div class="photo"></div>
    <h1>Watch your climbs.</h1><p>ChalkCut records your climbs so you can watch them at home.</p>
    ${message ? `<p role="alert">${message}</p>` : ''}
    <button class="google" value="login">${action}</button>`)
}

function signIn() {
  if (mock.login.value === 'cancel') return login('Sign-in canceled.', 'Continue with Google')
  if (mock.login.value === 'fail') return login('We couldn’t sign you in.', 'Try again with Google')
  if (mock.entry.value === 'poster') return go('C02')
  if (mock.entry.value === 'clips') return lookup()
  home()
}

function home() {
  const first = mock.member.value === 'first'
  const recent = {
    ready: '<div class="recent"><samp>0:12</samp><samp>0:08</samp></div>',
    empty: '<p>No clips available right now.</p><div class="hold"></div>',
    loading: '<p role="status">Loading clips…</p>',
    fail: '<p role="alert">We couldn’t load your clips.</p>',
  }[mock.member.value]
  show('H02', `<h1>${first ? 'Welcome.' : 'Welcome back.'}</h1>
    <button value="clips">View clips</button>
    ${first ? '<p>Tap your phone at the check-in station before your first climb.</p><div class="hold"></div>'
      : `<section><small>Last visit</small><strong>The Climb Seongsu</strong>${recent}</section>`}`,
    '<button value="account">Account</button>')
}

function lookup() {
  const result = mock.refresh.value
  if (result === 'ready' || result === 'empty') return go(result === 'ready' ? 'L02' : 'L01')
  if (result === 'fail') return show('/clips', '<h1>We couldn’t load your clips.</h1><button value="clips">Retry</button>')
  show('/clips', '<h1 role="status">Loading clips…</h1>')
  mock.refresh.onchange = lookup
}

function account() {
  show('H03 · 준비 파일 ' + prepared, '<h1>Account</h1><p>Sign out of ChalkCut on this device only.</p><button value="logout">Sign out</button>',
    '<button value="back">Back</button>')
}
function signOut() {
  prepared = 0
  main.replaceChildren()
  mock.entry.value = 'home'
  history.replaceState(null, '', '#H01')
  if (mock.logout.value === 'fail') return show('H03 · 준비 파일 ' + prepared,
    '<h1 role="alert">Sign-out not confirmed.</h1><button value="logout">Retry sign out</button>')
  login()
}
function back() {
  home()
  main.querySelector('header button').focus()
}
function start() {
  prepared = mock.entry.value === 'H03' ? 1 : 0
  if (mock.entry.value === 'H03') return account()
  if (mock.entry.value === 'H02') return home()
  login()
}
const actions = { login: signIn, account, back, clips: lookup, logout: signOut }
main.onclick = event => actions[event.target.value]?.()
document.onkeydown = event => { if (event.key === 'Escape') main.querySelector('[value=back]')?.click() }
mock.layout.onchange = () => main.dataset.layout = mock.layout.value
mock.member.onchange = () => { if (label.textContent === 'H02') home() }
mock.entry.onchange = demo.querySelector('button').onclick = start
if (['#H02', '#H03'].includes(location.hash)) mock.entry.value = location.hash.slice(1)
start()
