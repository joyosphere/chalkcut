/** @jsxImportSource preact */
import { useLayoutEffect, useState } from 'preact/hooks'
import * as css from './home.css'
import * as tap from './tap.css'

export type MemberDestination = 'home' | 'poster' | 'onsite'

function SignIn({ start, next }: { start: string; next: MemberDestination }) {
  const onsite = next === 'onsite'
  const layout = onsite ? tap : css
  const error = new URLSearchParams(location.search).get('error')
  const canceled = error === 'access_denied'
  const failed = error === 'login_failed'
  return <>
    <div class={layout.photo} />
    <h1 class={layout.title} tabIndex={-1}>{onsite ? 'Sign in to check in.' : 'Watch your climbs.'}</h1>
    <p class={layout.copy}>{onsite ? 'Already signed in elsewhere? Sign in here too.' : 'ChalkCut records your climbs so you can watch them at home.'}</p>
    {(canceled || failed) && <p class={layout.alert} role="alert">{canceled ? 'Sign-in canceled.' : 'We couldn’t sign you in.'}</p>}
    <form hidden id="home-login" action={start}><input type="hidden" name="next" value={next} /></form>
    <button class={onsite ? css.stationGoogle : css.google} form="home-login" type="submit"><img width="23" height="23" src="/checkin/google.svg" alt="" />
      {canceled ? 'Continue with Google' : failed ? 'Try again with Google' : 'Sign in with Google'}</button>
  </>
}

function ViewClips() {
  return <a class={css.clips} href="/clips">View clips</a>
}

export function Home({ authStart, masked, next = 'home' }: { authStart?: string; masked?: boolean; next?: MemberDestination }) {
  if (!masked && (next === 'onsite' || (next === 'poster' && !authStart))) return <Station authStart={authStart} next={next} />
  return <main class={css.screen}>
    <header class={css.header}><img class={css.logo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" /></header>
    {masked ? <ViewClips /> : authStart ? <SignIn start={authStart} next={next} /> : <Welcome />}
  </main>
}

type Visit = { lastGym: string | null; previews: { id: string; status: 'ready' | 'preparing' }[] }
const hold = new URL('../../../../docs/design-audit/nfc-prototype/hold.svg', import.meta.url).href

function Station({ authStart, next }: { authStart?: string; next: 'onsite' | 'poster' }) {
  return <main class={tap.main}>
    <header class={tap.header}><img class={tap.logo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />The Climb Seongsu</header>
    <section class={tap.content}>{authStart ? <SignIn start={authStart} next={next} /> : <>
      <h1 class={tap.title}>{next === 'onsite' ? 'Tap again.' : 'Tap here.'}</h1>
      <div class={tap.station} role="img" aria-label="Unlocked phone next to the station’s NFC mark">
        <img class={tap.hold} src={hold} alt="" />
        <svg class={tap.phone} viewBox="0 0 100 160" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round">
          <rect class={tap.screen} x="3" y="3" width="89" height="153" rx="14" /><path d="M39 13h17m-23 133h29" />
          <path d="M38 76V63a10 10 0 0 1 20 0" /><rect x="31" y="76" width="34" height="25" rx="4" />
        </svg><b class={tap.mark}>NFC</b>
      </div>
      <p class={tap.copy}>Hold your unlocked phone near the station’s NFC mark.</p>
      <p class={`${tap.copy} ${tap.note}`}>If a notification appears, open it.</p>
    </>}</section>
  </main>
}

function validate({ lastGym, previews }: Visit): Visit | null {
  if (!Array.isArray(previews) || previews.length > 2 ||
    (lastGym === null ? previews.length : typeof lastGym !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(lastGym)) ||
    !previews.every(p => typeof p.id === 'string' && p.id.trim() && (p.status === 'ready' || p.status === 'preparing'))) return null
  return { lastGym, previews }
}

function Welcome() {
  const [visit, setVisit] = useState<Visit | null>()
  useLayoutEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    fetch('/api/home', { cache: 'no-store', redirect: 'error', signal: controller.signal })
      .then(async response => response.status === 200 ? validate(await response.json()) : null)
      .then(setVisit, () => setVisit(null)).finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [])
  const gym = visit?.lastGym?.replace(/^theclimb-/, 'the-climb-').replaceAll('-', ' ').replace(/\b\w/g, c => c.toUpperCase())
  return <>
    <h1 class={css.title}>{gym ? 'Welcome back.' : 'Welcome.'}</h1>
    <ViewClips />
    <Summary visit={visit} gym={gym} />
  </>
}

function Summary({ visit, gym }: { visit?: Visit | null; gym?: string }) {
  if (visit === undefined) return <p class={css.copy} role="status">Loading clips…</p>
  if (!visit) return <p class={css.alert} role="alert">We couldn’t load your clips.</p>
  return <>
    {gym && <><small class={css.last}>Last visit</small><strong class={css.gym}>{gym}</strong></>}
    {visit.previews.length ? <div class={css.recent}>{visit.previews.map(({ id, status }) =>
      <div key={id} class={css.card}>
        <img class={css.image} alt="Climb preview" src={`/api/clips/media?${new URLSearchParams({ use: 'thumbnail', id })}`} />
        {status === 'preparing' && <span class={css.preparing}>Preparing</span>}
      </div>)}</div> : <>
      <p class={css.copy}>{gym ? 'No clips available right now.' : 'Tap your phone at the check-in station before your first climb.'}</p>
      <img class={css.hold} src={hold} alt="" />
    </>}
  </>
}
