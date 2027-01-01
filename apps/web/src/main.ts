import { openTap } from '@chalkcut/checkin/nfc'
import { h, render } from 'preact'
import { checkin, entryTheme } from '@chalkcut/ui/themes/checkin'
import { panel } from './panel.css'
import { checkinPath, Entrance, SessionEntry } from './features/entry'
import { Home } from './features/home'
import { StickerScan } from '../../checkin/src/features/sticker-registration/sticker-scan'
import { page } from './features/entry.css'

const clips = location.pathname === '/clips' || location.pathname === '/clips/'
const entrance = new URLSearchParams(location.search).get('entrance')
const home = location.pathname === '/' && entrance !== 'qr'
if (location.pathname === '/' && ['?entrance=nfc', '?entrance=print'].includes(location.search)) {
  void openTap(document.body)
} else if (home || clips || location.pathname === checkinPath) {
  if (home && entrance === 'station') {
    const error = new URLSearchParams(location.search).get('error')
    const retry = error === 'access_denied' || error === 'login_failed' ? '&error=' + error : ''
    history.replaceState(null, '', '/?entrance=station' + retry)
  }
  if (home) document.title = 'ChalkCut'
  if (clips) document.title = 'ChalkCut · Your clips'
  let away = false
  let signingOut: boolean | undefined
  function pendingLogout() {
    try {
      const marker = document.cookie.split('; ').includes('chalkcut-home-sign-out=1')
      if (marker === signingOut) signingOut = undefined
      return signingOut ?? marker
    } catch { return true }
  }
  let current: symbol | undefined
  function leave() {
    current = undefined
    render(null, document.body)
  }
  function enter() {
    if (current || away || ((clips || home) && document.hidden)) return
    const visit = Symbol()
    current = visit
    document.body.className = [checkin, entryTheme, page].join(' ')
    if (home && pendingLogout()) return render(h(Home, { masked: true }), document.body)
    // Only consume completion once a visible home can actually check its session.
    signingOut = undefined
    const next = entrance === 'station' ? 'onsite' : entrance === 'poster' ? 'poster' : 'home'
    const member = home ? { next, masked: pendingLogout } as const : undefined
    render(h(SessionEntry, { member, openClips: clips ? async (retry: boolean) => {
      const { mountMemberLibrary } = await import('../../clip-library/src/features/library')
      if (current !== visit) return
      document.body.classList.remove(checkin, entryTheme, page)
      mountMemberLibrary(document.body, () => { leave(); enter() })
      const heading = document.querySelector('h1')
      if (retry && heading) { heading.tabIndex = -1; heading.focus() }
    } : undefined }), document.body)
  }
  addEventListener('pagehide', () => { away = true; signingOut = undefined; leave() })
  addEventListener('pageshow', event => { if (event.persisted) { away = false; enter() } })
  if (home) {
    const tabs = new BroadcastChannel('chalkcut-sign-out')
    tabs.onmessage = ({ data }) => {
      if (away) return
      leave()
      signingOut = Boolean(typeof data === 'string' ? data : data?.to || data?.fallback)
      enter()
    }
    addEventListener('blur', leave)
    addEventListener('focus', enter)
  }
  if (clips || home) document.addEventListener('visibilitychange', () => document.hidden ? leave() : enter())
  enter()
} else {
  document.body.classList.add(checkin, entryTheme, page)

  render(location.pathname === `${checkinPath}/sticker`
    ? h(StickerScan, { loginPath: checkinPath })
    : location.pathname === '/' ? h(Entrance, null)
    : h('main', { class: checkin }, h('h1', { class: panel }, '체크인')), document.body)
}
