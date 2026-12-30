/** @jsxImportSource preact */
import { render } from 'preact'
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { library, clipsTheme } from '@chalkcut/ui/themes/library'
import { type Clip, type ClipFeed, clock, dateLabel, visibleClips } from './clip-feed'
import { ClipDownload } from './download/clip-download'
import { Recovery } from './recovery'
import { ClipPlayer } from './clip-player'
import { EmptyLibrary } from './library/empty-library'
import { memberClipFeed } from './library/member-clip-feed'
import { DeviceSession } from './library/sign-out'
import * as css from './library.css'

function isReady(clip: Clip) {
  return clip.status === 'ready'
}

function ClipCard({ clip, selecting, picked, activate }: {
  clip: Clip; selecting: boolean; picked: boolean; activate: (button: HTMLButtonElement) => void
}) {
  const ready = isReady(clip)
  return <button type="button" class={css.card} data-portrait={(clip.thumbnailHeight ?? 0) > (clip.thumbnailWidth ?? Infinity) || undefined} disabled={!ready}
    aria-pressed={selecting && ready ? picked : undefined}
    onClick={e => activate(e.currentTarget)}
    aria-label={`${clip.gym}, ${clip.time}, ${ready ? 'Play clip' : 'Preparing'}`}>
    <img class={css.thumbnail} alt="" src={clip.thumbnail} />
    {selecting && ready && <span class={css.mark} aria-hidden="true">{picked ? '✓' : '○'}</span>}
    {!ready && <span class={css.dots} aria-hidden="true">•••</span>}
    {!ready && <span class={css.badge.preparing}>Preparing</span>}
    {ready && clip.duration != null && <span class={css.badge.ready}>{clock(clip.duration)}</span>}
  </button>
}

function visibleCards(region: HTMLElement | null) {
  const cards: { button: HTMLButtonElement; top: number }[] = []
  if (!region?.scrollTop) return cards
  const view = region.getBoundingClientRect()
  for (const button of region.querySelectorAll('button')) {
    const box = button.getBoundingClientRect()
    if (box.top >= view.bottom) break
    if (box.bottom > view.top) cards.push({ button, top: box.top })
  }
  return cards
}

type Sync = 'loading' | 'empty' | 'received' | 'paused' | 'interrupted'

function Library({ feed, unauthorized, signOut }: { feed: ClipFeed; unauthorized?: () => void; signOut?: () => void }) {
  const [clips, setClips] = useState<Clip[]>([])
  const [selecting, select] = useState(false)
  const [picked, pick] = useState<string[]>([])
  // A revoked player keeps its recovery action, never an ID that can reopen.
  const [openId, open] = useState<string | null>()
  const [pinned, pin] = useState(0)
  const scroller = useRef<HTMLElement>(null)
  const anchors = useRef<ReturnType<typeof visibleCards>>([])
  const member = useRef(feed.member)
  const origin = useRef<{ button: HTMLButtonElement; y: number }>(null)
  const [sync, setSync] = useState<Sync>('loading')
  const paused = sync === 'paused' || sync === 'interrupted'
  useLayoutEffect(() => {
    if (paused) return
    let active = true
    const stop = feed.subscribe(snapshot => {
      if (!active) return
      const sameMember = member.current === feed.member
      member.current = feed.member
      const next = visibleClips(snapshot.clips, feed.member)
      anchors.current = sameMember ? visibleCards(scroller.current) : []
      setSync(snapshot.clips.length ? 'received' : 'empty')
      setClips(next)
      if (!sameMember) {
        select(false); pick([]); open(undefined)
        return
      }
      pick(ids => ids.filter(id => next.some(c => c.id === id && isReady(c))))
      open(id => {
        if (!id) return id
        const clip = next.find(c => c.id === id)
        if (!clip) return null
        return isReady(clip) ? id : undefined
      })
    }, () => {
      if (!active) return
      active = false
      setSync('paused')
      setClips([])
      open(undefined)
    }, unauthorized)
    return () => { active = false; stop() }
  }, [feed, paused, unauthorized])
  const ready = clips.filter(isReady)
  const current = ready.find(c => c.id === openId)
  const selected = ready.filter(c => picked.includes(c.id))
  useLayoutEffect(() => {
    if (!ready.length && (sync === 'received' || sync === 'empty')) select(false)
  }, [ready.length, sync])
  const index = ready.findIndex(c => c.id === openId)
  function close() { open(undefined) }
  useLayoutEffect(() => {
    if (openId === undefined && origin.current && scroller.current) {
      scroller.current.scrollTop = origin.current.y
      const target = origin.current.button.isConnected && !origin.current.button.disabled ? origin.current.button : scroller.current
      target.focus({ preventScroll: true })
      origin.current = null
    }
  }, [openId])
  const interrupted = useCallback((source: 'request' | 'media') => {
    open(undefined)
    if (source === 'media') setClips([])
    setSync(source === 'media' ? 'interrupted' : 'paused')
  }, [])
  useLayoutEffect(() => {
    // A video error hides the HTTP status, and polling is now paused.
    if (sync !== 'interrupted' || !unauthorized) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
    void fetch('/api/session', { cache: 'no-store', redirect: 'error', signal }).then(response => {
      if (!signal.aborted && response.status === 401) unauthorized()
    }, () => {})
    return () => controller.abort()
  }, [sync, unauthorized])
  const denied = useCallback((id: string) => {
    open(null)
    setClips(previous => previous.filter(clip => clip.id !== id))
    pick(ids => ids.filter(value => value !== id))
  }, [])
  useLayoutEffect(() => {
    if (!clips.length) return
    const prune = () => {
      const dead = new Set(clips.filter(c => c.expiresAt <= Date.now()).map(c => c.id))
      if (!dead.size) return
      open(id => id && dead.has(id) ? null : id)
      setClips(previous => previous.filter(c => !dead.has(c.id)))
      pick(ids => ids.filter(id => !dead.has(id)))
    }
    const deadline = Math.min(...clips.map(c => c.expiresAt))
    const timer = window.setTimeout(prune, Math.max(0, deadline - Date.now()))
    document.addEventListener('visibilitychange', prune)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', prune) }
  }, [clips])
  const sections = new Map<string, Clip[]>()
  for (const clip of clips) {
    const key = JSON.stringify([clip.owner, clip.date, clip.gymId])
    const section = sections.get(key)
    if (section) section.push(clip)
    else sections.set(key, [clip])
  }
  const groups = [...sections.values()]
  const date = groups[Math.max(0, pinned - 1)]?.[0].date
  const dayIds = ready.filter(c => c.date === date).map(c => c.id)
  const all = dayIds.length > 0 && dayIds.every(id => picked.includes(id))
  function updateDock() {
    const region = scroller.current
    if (!region) return
    const top = region.getBoundingClientRect().top
    let n = 0
    for (const header of region.querySelectorAll('section h2')) {
      const box = header.getBoundingClientRect()
      if (box.top > top + Math.min(n, 2) * box.height + 1) break
      n++
    }
    pin(n)
  }
  const [emptyOverflows, setEmptyOverflows] = useState(false)
  useLayoutEffect(() => {
    const region = scroller.current
    if (!region) return
    const anchor = anchors.current.find(card => card.button.isConnected)
    anchors.current = []
    if (anchor) {
      region.scrollTop += anchor.button.getBoundingClientRect().top - anchor.top
      if (origin.current) origin.current.y = region.scrollTop
    }
    const updateLayout = () => {
      updateDock()
      if (!clips.length) setEmptyOverflows(region.scrollHeight > region.clientHeight)
    }
    updateLayout()
    const observer = new ResizeObserver(updateLayout)
    observer.observe(region)
    if (!clips.length) {
      // Text zoom can resize the title and wall without resizing the scrollport.
      for (const child of region.children) observer.observe(child)
    }
    return () => observer.disconnect()
  }, [clips])
  function toggle(clip: Clip) {
    const sameDate = picked.filter(id => clips.some(c => c.id === id && c.date === clip.date))
    pick(sameDate.includes(clip.id) ? sameDate.filter(id => id !== clip.id) : [...sameDate, clip.id])
  }
  function summary(group: Clip[]) {
    return <><time dateTime={group[0].date}>{dateLabel(group[0].date)}</time> – {group[0].gym}
      <span class={css.count}>{String(group.length).padStart(2, '0')}</span></>
  }
  return <main class={css.shell}>
    <header class={css.top}><img class={css.logo} alt="ChalkCut" src="/checkin/chalkcut-wordmark.svg" />
      {signOut && (sync === 'empty' || clips.length > 0) && <button class={css.action} type="button" onClick={signOut}>Sign out</button>}
      {ready.length > 0 && <button class={css.action} type="button" onClick={() => { select(!selecting); pick([]) }}>{selecting ? 'Done' : 'Select'}</button>}
    </header>
    <div aria-hidden="true" class={css.dock}>{groups.slice(Math.max(0, pinned - 3), pinned).map(g => <div class={css.date} key={g[0].id}>{summary(g)}</div>)}</div>
    <section ref={scroller} onScroll={updateDock} class={css.scroll} data-empty={!clips.length || undefined}
      aria-label="Your clips, newest date first" tabIndex={!clips.length && emptyOverflows ? 0 : -1}>
      <h1 class={css.heading}>Your clips</h1>
      {sync === 'empty' && <EmptyLibrary />}
      {!clips.length && !paused && sync !== 'empty' && <p role="status">Loading clips…</p>}
      {[...sections].map(([key, group]) => <section key={key} aria-label={group[0].date + ' · ' + group[0].gym}>
        <h2 class={css.date}>{summary(group)}</h2>
        <div class={css.grid}>{group.map(clip => <ClipCard key={clip.id} clip={clip} selecting={selecting}
          picked={picked.includes(clip.id)} activate={button => {
            if (selecting) toggle(clip)
            else {
              origin.current = { button, y: scroller.current?.scrollTop ?? 0 }
              open(clip.id)
            }
          }} />)}</div>
      </section>)}
    </section>
    {selecting && ready.length > 0 && <footer class={css.tray}>
      <div class={css.tools}><span aria-live="polite">{String(picked.length).padStart(2, '0')} selected</span>
        <button class={css.action} type="button" disabled={!dayIds.length} onClick={() => pick(all ? [] : dayIds)}>{all ? 'Deselect all' : 'Select all'}</button></div>
      <ClipDownload feed={feed} selected={selected} fallback={scroller} />
    </footer>}
    {openId === null && <Recovery issue="denied" recover={close} />}
    {paused && <Recovery issue="paused" fallback={scroller} recover={() => setSync(clips.length ? 'received' : 'loading')} />}
    {current && <ClipPlayer key={current.id} previous={ready[index - 1] && (() => open(ready[index - 1].id))} next={ready[index + 1] && (() => open(ready[index + 1].id))} clip={current} feed={feed} close={close} denied={denied} interrupted={interrupted} />}
  </main>
}
export function mountMemberLibrary(root: HTMLElement, unauthorized: () => void) {
  mountLibrary(root, memberClipFeed(), unauthorized)
}

export function mountLibrary(root: HTMLElement, feed: ClipFeed, unauthorized?: () => void) {
  root.classList.add(library, clipsTheme, css.page)
  // Each mount starts a new subscription, even for the same member.
  render(null, root)
  render(unauthorized
    ? <DeviceSession recheck={unauthorized}>{signOut => <Library feed={feed} unauthorized={unauthorized} signOut={signOut} />}</DeviceSession>
    : <Library feed={feed} />, root)
}
