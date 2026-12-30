import { h, render } from 'preact'
import { checkin, entryTheme } from '@chalkcut/ui/themes/checkin'
import { panel } from './panel.css'
import { checkinPath, Entrance, SessionEntry } from './features/entry'
import { StickerScan } from '../../checkin/src/features/sticker-registration/sticker-scan'
import { page } from './features/entry.css'

const clips = location.pathname === '/clips' || location.pathname === '/clips/'
if (clips || location.pathname === checkinPath) {
  if (clips) document.title = 'ChalkCut · Your clips'
  let away = false
  let current: symbol | undefined
  function leave() {
    current = undefined
    render(null, document.body)
  }
  function enter() {
    if (current || away || (clips && document.hidden)) return
    const visit = Symbol()
    current = visit
    document.body.className = [checkin, entryTheme, page].join(' ')
    render(h(SessionEntry, { openClips: clips ? async (retry: boolean) => {
      const { mountMemberLibrary } = await import('../../clip-library/src/features/library')
      if (current !== visit) return
      document.body.classList.remove(checkin, entryTheme, page)
      mountMemberLibrary(document.body, () => { leave(); enter() })
      const heading = document.querySelector('h1')
      if (retry && heading) { heading.tabIndex = -1; heading.focus() }
    } : undefined }), document.body)
  }
  addEventListener('pagehide', () => { away = true; leave() })
  addEventListener('pageshow', event => { if (event.persisted) { away = false; enter() } })
  if (clips) document.addEventListener('visibilitychange', () => document.hidden ? leave() : enter())
  enter()
} else {
  document.body.classList.add(checkin, entryTheme, page)

  render(location.pathname === `${checkinPath}/sticker`
    ? h(StickerScan, { loginPath: checkinPath })
    : location.pathname === '/' ? h(Entrance, null)
    : h('main', { class: checkin }, h('h1', { class: panel }, '체크인')), document.body)
}
