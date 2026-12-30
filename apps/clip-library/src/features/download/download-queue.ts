import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Clip, ClipFeed } from '../clip-feed'

type Prepared = { blob: Blob; expired: () => boolean }
type Entry = { cancel: () => void; result?: Prepared | 'failed' }

async function prepare(feed: ClipFeed, clip: Clip, signal: AbortSignal): Promise<Prepared> {
  if (clip.expiresAt <= Date.now()) throw new Error('Clip expired')
  const grant = await feed.download?.(clip.id, signal)
  signal.throwIfAborted()
  if (grant?.status !== 'ready') throw new Error('Download denied')
  const validUntil = Math.min(grant.validUntil, clip.expiresAt)
  const deadline = performance.now() + (validUntil - Date.now())
  const expired = () => clip.owner !== feed.member || feed.hasOriginal?.(clip.id) === false ||
    !(validUntil > Date.now() && deadline > performance.now())
  if (expired()) throw new Error('Download expired')
  const response = await fetch(grant.url, { signal })
  signal.throwIfAborted()
  if (response.status === 401) feed.reportUnauthorized?.()
  if (!response.ok) throw new Error('Download failed')
  const blob = await response.blob()
  if (!blob.size || blob.type !== 'video/mp4') throw new Error('Invalid download')
  return { blob, expired }
}

function start(feed: ClipFeed, clip: Clip, settled: () => void): Entry {
  const task = new AbortController()
  const timer = setTimeout(() => finish('failed'), 60_000)
  const entry: Entry = { cancel() { clearTimeout(timer); task.abort() } }
  function finish(result: Prepared | 'failed') {
    if (task.signal.aborted) return
    clearTimeout(timer)
    entry.result = result
    if (result === 'failed') task.abort()
    settled()
  }
  prepare(feed, clip, task.signal).then(finish, () => finish('failed'))
  return entry
}

export function useDownloadQueue(feed: ClipFeed | undefined, selected: Clip[]) {
  const entries = useRef(new Map<string, Entry>()).current
  const [, update] = useState(0)
  const refresh = () => update(n => n + 1)
  useLayoutEffect(() => () => {
    for (const entry of entries.values()) entry.cancel()
    entries.clear()
  }, [entries])

  // Unstarted work lives only in the current selection. Refill after each change or settlement.
  useLayoutEffect(() => {
    const ids = new Set(selected.map(clip => clip.id))
    let active = 0
    for (const [id, entry] of entries) {
      if (!ids.has(id)) { entry.cancel(); entries.delete(id) }
      else if (!entry.result) active++
    }
    if (!feed?.download) return
    for (const clip of selected) {
      if (active >= 2) break
      if (entries.has(clip.id)) continue
      entries.set(clip.id, start(feed, clip, refresh))
      active++
    }
  })

  function retry() {
    for (const [id, entry] of entries) {
      if (entry.result === 'failed' || entry.result?.expired()) entries.delete(id)
    }
    refresh()
  }
  const results = selected.map(clip => entries.get(clip.id)?.result)
  return { results, retry }
}
