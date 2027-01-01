/** @jsxImportSource preact */
import { observePhotoFade } from '@chalkcut/ui/photo-fade'
import { frame } from '@chalkcut/ui/photo-fade.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Home, type MemberDestination } from './home'
import * as css from './entry.css'

const gym = { slug: 'theclimb-seongsu', name: 'The Climb Seongsu' }
export const checkinPath = `/gyms/${gym.slug}/checkin`
const authStart = `/api/gyms/${gym.slug}/auth/google`
const tabletPhotos = ['photo-0', 'photo-1', 'photo-2', 'photo-3']
const loginPhotos = ['rear/action-3', 'gestures/shot-2', 'rear/action-0', 'gestures/shot-3',
  'rear/action-1', 'gestures/shot-4', 'rear/action-2']

function Photos({ className, photos }: { className: string; photos: string[] }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => root.current ? observePhotoFade(root.current) : undefined, [])
  return <div ref={root} class={className} aria-hidden="true">{photos.map((photo, i) =>
    <img key={photo} class={frame} src={`/checkin/frames/${photo}.webp`} alt="" data-current={i === 0 ? 'true' : undefined} />)}</div>
}

export function Entrance() {
  const [clips, setClips] = useState(false)
  useLayoutEffect(() => {
    if (!clips) return
    const reset = () => setClips(false)
    const timer = setTimeout(reset, 45_000)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') reset() }
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [clips])
  const qr = clips ? '/checkin/qr-clips.svg' : '/checkin/qr-soft.svg'
  return <main class={css.tablet}>
    <header class={css.header}><img class={css.tabletLogo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
      <span class={css.micro}>SEONGSU</span>
      <button class={css.revisit} type="button" onClick={() => setClips(!clips)}>{clips ? 'Back to check-in' : 'View clips'}</button>
    </header>
    <section class={css.scene}><Photos className={css.orbit} photos={tabletPhotos} />
      <h1 class={css.hero}>Scan. Climb.<br />Watch.</h1></section>
    <footer class={css.footer}>
      <div class={css.tabletCopy}><small class={css.micro}>THE CLIMB SEONGSU</small>
        <strong class={css.instruction} aria-live="polite">{clips ? 'Scan to view clips.' : 'Scan to check in.'}</strong></div>
      <div class={css.seal}>
        <img class={css.hold} src="/checkin/hold-drift.svg" alt="" />
        <img key={qr} class={css.qr} src={qr} alt={clips ? 'View clips QR for your phone' : `Check-in QR for ${gym.name}`} />
      </div>
    </footer>
  </main>
}

function Notice({ context, title, copy, onEscape, children }: {
  context: 'CHECK-IN' | 'YOUR CLIPS'; title: string; copy: string; onEscape?: () => void; children: preact.ComponentChildren
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const checkin = context === 'CHECK-IN'
  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel) return
    if (!checkin) return panel.showModal()
    const target = panel.scrollHeight > panel.clientHeight ? panel.querySelector('h2') : panel.querySelector('button')
    if (target) target.autofocus = true
    panel.showModal()
    target?.focus({ preventScroll: true })
    panel.scrollTop = 0
  }, [])
  return <dialog class={checkin ? `${css.cancel} ${css.checkinText}` : css.cancel} ref={dialog} aria-labelledby="cancel-title" aria-describedby="cancel-copy"
    onCancel={event => { event.preventDefault(); onEscape?.() }}>
    <small class={checkin ? css.gymContext : css.eyebrow}>{context}</small>
    <h2 class={css.cancelTitle} tabIndex={checkin ? -1 : undefined} id="cancel-title">{title}</h2>
    <p class={css.cancelCopy} id="cancel-copy">{copy}</p>
    {children}
  </dialog>
}

function Login({ canceled, next }: { canceled: boolean; next?: 'clips' }) {
  const context = next ? 'YOUR CLIPS' : 'CHECK-IN'
  const destination = next && <input type="hidden" name="next" value={next} />
  const logo = <img class={css.logo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
  return <main class={css.mobile}>
    {!next && !canceled
      ? <header class={css.loginHeader}>{logo}<a class={css.revisit} href="/clips">View clips</a></header>
      : logo}
    <svg width="0" height="0" aria-hidden="true"><defs><clipPath id="checkin-aperture" clipPathUnits="objectBoundingBox">
      <path d="M.72 0C.8488 0 1 .297 1 .55C1 .757 .6814 1 .41 1C.2214 1 0 .838 0 .7C0 .378 .3888 0 .72 0Z" />
    </clipPath></defs></svg>
    <Photos className={css.aperture} photos={loginPhotos} />
    <div class={css.title}><small class={css.eyebrow}>{context}</small>
      <h1 class={css.mobileTitle} tabIndex={-1}>{next ? <>Your<br /> clips</> : <>The Climb<br /> Seongsu</>}</h1></div>
    <p class={next ? css.caption : `${css.caption} ${css.gymCaption}`}>{next ? 'Sign in to watch your clips.' : 'Sign in to register your sticker.'}</p>
    <form action={authStart}>{destination}<button class={css.orb} type="submit" aria-label="Sign in with Google">
      <img class={css.google} src="/checkin/google.svg" alt="" /></button></form>
    {canceled && <Notice context={context} title="Sign-in canceled"
      copy={next ? 'Use Google to see your clips.' : `Use Google to continue at ${gym.name}.`}>
      <form action={authStart}>{destination}<button class={css.retry} type="submit">Continue with Google</button></form>
    </Notice>}
  </main>
}

export function SessionEntry({ member, openClips }: {
  member?: { next: MemberDestination; masked: () => boolean }
  openClips?: (retry: boolean) => Promise<void>
}) {
  const [issue, setIssue] = useState<'session' | 'unavailable' | 'bundle'>()
  const [login, setLogin] = useState<boolean>()
  const [checking, setChecking] = useState(false)
  const pending = useRef(false)
  async function check() {
    if (pending.current) return
    pending.current = true
    setChecking(true)
    if (issue === 'bundle') return location.reload()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10_000)
    const res = await fetch('/api/session', { cache: 'no-store', redirect: 'error', signal: controller.signal }).catch(() => null)
    const signIn = res?.status === 401 && (await res.arrayBuffer().catch(() => null))?.byteLength === 0
      ? res.headers.get('X-Sign-In') : null
    clearTimeout(timeout)
    if (res && res.status !== 204 && res.status !== 401) controller.abort()
    if (!pending.current) return
    if (res?.status === 204) {
      if (member) return setLogin(false)
      if (!openClips) return location.replace(`${checkinPath}/sticker`)
      try { return await openClips(!!issue) } catch { setIssue('bundle') }
    } else if (signIn === 'enabled') return setLogin(true)
    else setIssue(signIn === 'disabled' ? 'unavailable' : 'session')
    pending.current = false
    setChecking(false)
  }
  useLayoutEffect(() => {
    void check()
    return () => { pending.current = false }
  }, [])
  useLayoutEffect(() => { if (login && issue) document.querySelector('h1')?.focus() }, [login, issue])
  const status = <span role="status">{checking && 'Checking sign-in…'}</span>
  if (member && login !== undefined) return <Home next={member.next} masked={!login && member.masked()} authStart={login ? authStart : undefined} />
  if (login) return <Login next={openClips ? 'clips' : undefined} canceled={new URLSearchParams(location.search).get('error') === 'access_denied'} />
  if (!issue) return <main class={openClips ? css.checking : `${css.checking} ${css.checkinText}`}>{status}</main>
  const unavailable = issue === 'unavailable'
  return <Notice key={openClips ? 'clips' : issue} context={openClips ? 'YOUR CLIPS' : 'CHECK-IN'} onEscape={openClips && check} title={unavailable ? 'Sign-in unavailable' : 'Sync paused'}
    copy={unavailable ? 'Google sign-in isn’t available right now. Try again later.' : 'We couldn’t check whether you’re signed in. Please try again.'}>
    <button class={css.retry} type="button" aria-disabled={checking} onClick={check}>
      {status}{!checking && (unavailable ? 'Try again' : 'Retry sync')}
    </button>
  </Notice>
}
