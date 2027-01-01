/** @jsxImportSource preact */
import { checkin, entryTheme } from '@chalkcut/ui/themes/checkin'
import { render } from 'preact'
import * as css from './view.css'

export function Guidance({ email, help }: { email?: string, help?: boolean }) {
  if (help) return <main class={css.help}><section class={css.main}>
    <img class={css.wordmark} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
    <h1 class={`${css.title} ${css.desk}`}>Please ask the front desk for help.</h1>
    <figure class={`${css.printer} ${css.warning}`} aria-hidden="true"><b class={css.mark}>!</b></figure>
  </section></main>
  return <main class={css.main}>
    <header class={css.header}><img class={css.logo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />The Climb Seongsu</header>
    <section class={css.content} aria-live="polite">
      {email ? <>
        <div class={css.photo}><img class={css.image} src="/checkin/frames/f05/look-2.webp" alt="A sticker on the back of a climber’s shirt" /></div>
        <h1 class={css.title}>You’re checked in.</h1>
        <p class={css.copy}>Stick it on your back before you climb.</p>
        <p class={`${css.copy} ${css.check}`}>Before you put it on, check that the email on your sticker matches the one below.<br /><strong>{email}</strong></p>
        <a class={css.clips} href="/clips">View clips</a>
      </> : <>
        <figure class={css.printer} aria-hidden="true" />
        <h1 class={css.title}>Printing your sticker…</h1>
      </>}
    </section>
  </main>
}

export const issued = /^\/api\/nfc\/print-guidance\?jobId=[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
type Notice = 'printed' | 'account-change' | 401 | 404

export function signingOut() {
  try { return document.cookie.split('; ').includes('chalkcut-home-sign-out=1') }
  catch { return true }
}

export function mountPrintGuidance(
  root: HTMLElement, path: string, notify: (state: Notice) => void, reentry = () => false, startedAt?: number,
) {
  const classes = [checkin, entryTheme, css.page].filter(name => !root.classList.contains(name))
  root.classList.add(...classes)
  const lifetime = new AbortController()
  const tabs = new BroadcastChannel('chalkcut-sign-out')
  let active: AbortController | undefined
  let timer: number | undefined
  let transition: Animation | undefined
  async function refresh(request: AbortController) {
    if (signingOut()) return dispose('account-change')
    const { signal } = request
    timer = window.setTimeout(() => {
      request.abort()
      render(<Guidance help />, root)
    }, 10_000)
    const response = await fetch(path, { signal, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }).catch(() => null)
    const job = response?.status === 200 ? await response.json().catch(() => null) : null
    if (signal.aborted) return
    clearTimeout(timer)
    if (signingOut()) return dispose('account-change')
    if (response?.status === 401 || response?.status === 404) return dispose(response.status)
    if (job?.status === 'pending') timer = window.setTimeout(() => refresh(request), 1000)
    else if (job?.status === 'printed' && typeof job.email === 'string' && /^[^\s@]+@example\.invalid$/.test(job.email)) {
      const remaining = startedAt === undefined ? 0 : Math.ceil(startedAt + 2000 - performance.now())
      const show = () => complete(job.email, signal)
      if (remaining > 0) timer = window.setTimeout(show, remaining)
      else void show()
    } else render(<Guidance help />, root)
  }
  async function complete(email: string, signal: AbortSignal) {
    if (signingOut()) return dispose('account-change')
    const returning = reentry()
    const fade = startedAt !== undefined && !returning && !matchMedia('(prefers-reduced-motion: reduce)').matches
    const content = fade ? root.querySelector('section') : null
    if (content) {
      transition = content.animate({ opacity: [1, 0] }, 175)
      await transition.finished.catch(() => {})
      if (signal.aborted) return
      if (signingOut()) return dispose('account-change')
    }
    render(returning ? <main class={css.help}><section class={css.main}>
      <img class={css.wordmark} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
      <h1 class={`${css.title} ${css.returnTitle}`}>Already checked in.</h1>
      <div class={`${css.photo} ${css.returning}`}><img class={css.image} src="/checkin/frames/rear/action-3.webp" alt="" /></div>
      <a class={css.clips} href="/clips">View clips</a>
    </section></main> : <Guidance email={email} />, root)
    transition = content?.animate({ opacity: [0, 1] }, 175)
    notify('printed')
  }
  function leave() {
    active?.abort()
    active = undefined
    clearTimeout(timer)
    transition?.cancel()
    startedAt = undefined
    render(null, root)
  }
  function enter() {
    if (document.hidden || active) return
    if (!issued.test(path)) return render(<Guidance help />, root)
    render(<Guidance />, root)
    active = new AbortController()
    void refresh(active)
  }
  function dispose(reason?: Notice) {
    lifetime.abort()
    tabs.close()
    leave()
    root.classList.remove(...classes)
    if (reason) notify(reason)
  }
  const options = { signal: lifetime.signal }
  for (const name of ['pagehide', 'blur']) window.addEventListener(name, leave, options)
  for (const name of ['pageshow', 'focus']) window.addEventListener(name, enter, options)
  document.addEventListener('visibilitychange', () => document.hidden ? leave() : enter(), options)
  tabs.onmessage = () => dispose('account-change')
  enter()
  return () => dispose()
}
