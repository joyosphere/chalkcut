/** @jsxImportSource preact */
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import * as css from '../library.css'

// Only the intent to hide the library survives navigation. SessionEntry always checks the server.
const key = 'chalkcut-sign-out'
let pending: string | null = null
const tabs = new BroadcastChannel(key)
let fallback: string | null = null
// What another tab said its write left in the cookie. The message can arrive before this document's cookie shows it.
type Written = { to: string | null; fallback: string | null }
let heard: Written | undefined

function cookie() {
  try {
    const marker = document.cookie.split('; ').find(item => item.startsWith(`${key}=`))
    return marker?.slice(key.length + 1) ?? null
  } catch { return null }
}

function intent() {
  const marker = cookie()
  // Until this document's cookie shows what the sender wrote, the message is newer, however many writes behind.
  if (heard && heard.to !== marker) return heard.to ?? fallback
  heard = undefined
  return marker ?? fallback
}

function publish(value: string | null) {
  // All tabs read one marker, including those that missed a broadcast while away.
  const secure = location.protocol === 'https:' ? '; Secure' : ''
  fallback = null
  // This document sees its own write at once, so nothing it heard is newer.
  heard = undefined
  try {
    document.cookie = `${key}=${value ?? '; Max-Age=0'}; Path=/clips; SameSite=Strict${secure}`
    // A newly opened home missed the broadcast. Only the boolean flag leaves /clips.
    document.cookie = `chalkcut-home-sign-out=${value ? '1' : '; Max-Age=0'}; Path=/; SameSite=Strict${secure}`
  } catch { /* Keep open documents masked even when cookie writes are blocked. */ }
  if (value && !intent()) fallback = value
  tabs.postMessage({ to: cookie(), fallback } satisfies Written)
}

tabs.onmessage = ({ data }: MessageEvent<Written | string | null>) => {
  // A tab on the bundle before this one sends only its in-memory marker.
  const earlier = typeof data === 'string' || !data
  // While this tab signs out, its own write is newer than anything another tab says.
  if (!pending) {
    heard = earlier ? undefined : data
    fallback = earlier ? data : data.fallback
  }
  tabs.dispatchEvent(new Event('change'))
}

// A document that leaves can miss the next message, so on return only its cookie counts.
addEventListener('pagehide', () => { heard = undefined })

async function signOut() {
  if (pending) return
  pending = crypto.randomUUID()
  publish(pending)
  tabs.dispatchEvent(new Event('change'))
  // Let Preact unmount the library and abort its feed, player and file queue before the POST.
  await Promise.resolve()
  const controller = new AbortController()
  const timeout = window.setTimeout(() => {
    controller.abort()
    pending = null
    tabs.dispatchEvent(new Event('change'))
  }, 10_000)
  const response = await fetch('/api/session/logout', {
    method: 'POST', headers: { 'X-Checkin-Action': 'sign-out' },
    cache: 'no-store', redirect: 'error', signal: controller.signal,
  }).catch(() => null)
  clearTimeout(timeout)
  if (controller.signal.aborted) return
  const confirmed = response?.status === 204
  if (confirmed && intent() === pending) publish(null)
  pending = null
  tabs.dispatchEvent(new CustomEvent('change', { detail: { confirmed } }))
}

function phase() {
  return pending ? 'pending' : intent() ? 'retry' : 'library'
}

export function DeviceSession({ recheck, children }: {
  recheck: () => void; children: (start: () => void) => ComponentChildren
}) {
  const [state, setState] = useState(phase)
  const retry = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    function refresh(event: Event) {
      const next = phase()
      if (next === 'library' || (event instanceof CustomEvent && event.detail.confirmed)) recheck()
      else setState(next)
    }
    tabs.addEventListener('change', refresh)
    return () => tabs.removeEventListener('change', refresh)
  }, [recheck])
  useLayoutEffect(() => { retry.current?.focus() }, [state])
  if (state === 'library') return children(signOut)
  return <main class={css.shell}>
    <header class={css.top}><img class={css.logo} alt="ChalkCut" src="/checkin/chalkcut-wordmark.svg" /></header>
    <div class={css.tray}>
      {state === 'pending' ? <p role="status">Signing out…</p> : <>
        <p role="alert">Sign-out not confirmed.</p>
        <button ref={retry} class={css.recoverAction} type="button" onClick={signOut}>Retry sign out</button>
      </>}
    </div>
  </main>
}
