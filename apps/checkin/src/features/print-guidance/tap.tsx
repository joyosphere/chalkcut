/** @jsxImportSource preact */
import { checkin, entryTheme } from '@chalkcut/ui/themes/checkin'
import { render } from 'preact'
import { Guidance, issued, mountPrintGuidance, signingOut } from './view'
import * as css from './view.css'

const receipt = '/?entrance=print'

export async function openTap(root: HTMLElement) {
  root.classList.add(checkin, entryTheme, css.page)
  function invalid() {
    history.replaceState(null, '', receipt)
    render(<main class={css.main}>
      <img class={css.wordmark} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
      <h1 class={css.title}>Tap again.</h1>
      <p class={css.copy}>This tap is no longer valid.</p>
      <figure class={css.hold}><img class={css.image} src="/checkin/nfc-hold.svg" alt="" /><b class={css.nfc}>NFC</b></figure>
      <p class={css.copy}>Hold your unlocked phone near the station’s NFC mark.</p>
    </main>, root)
  }
  function observe(path: string, startedAt?: number) {
    mountPrintGuidance(root, path, state => {
      if (state === 'printed') history.replaceState({ path, printed: true }, '', receipt)
      else invalid()
    }, () => history.state?.printed === true, startedAt)
  }
  if (signingOut()) return invalid()
  if (location.search === '?entrance=print') {
    const path = history.state?.path
    if (typeof path === 'string' && issued.test(path)) return observe(path)
    return history.state?.waiting ? render(<Guidance help />, root) : invalid()
  }

  const body = location.hash.slice(1)
  history.replaceState({ waiting: true }, '', receipt)
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
  if (!/^[0-9a-f]{64}$/.test(body) || navigation?.type !== 'navigate' ||
    top !== window || document.hidden || Reflect.get(document, 'prerendering')) return invalid()

  render(<Guidance />, root)
  const startedAt = performance.now()
  const request = new AbortController()
  const tabs = new BroadcastChannel('chalkcut-sign-out')
  const uncertain = () => {
    request.abort()
    render(<Guidance help />, root)
  }
  tabs.onmessage = () => { request.abort(); invalid() }
  addEventListener('pagehide', uncertain, { signal: request.signal })
  const timer = setTimeout(uncertain, 35_000)
  request.signal.onabort = () => { clearTimeout(timer); tabs.close() }
  const response = await fetch('/api/nfc/issue', {
    method: 'POST', headers: { 'X-Checkin-Action': 'issue' }, body, signal: request.signal,
    cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
  }).catch(() => null)
  clearTimeout(timer)
  tabs.close()
  removeEventListener('pagehide', uncertain)
  if (request.signal.aborted) return
  if (signingOut()) return invalid()
  if (response?.status === 401) return location.replace('/?entrance=station')
  if (response && [400, 403, 409].includes(response.status)) return invalid()
  const path = response?.headers.get('Location')
  if (!response || ![200, 201].includes(response.status) || !path || !issued.test(path)) return render(<Guidance help />, root)
  history.replaceState({ path }, '', receipt)
  observe(path, startedAt)
}
