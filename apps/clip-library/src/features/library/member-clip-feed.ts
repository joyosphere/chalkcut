import type { Clip, ClipFeed, Playback } from '../clip-feed'

const interval = 5000, timeout = 10_000, retention = 168 * 3600_000
const seoul = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Seoul', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const media = (id: string, use: 'thumbnail' | 'playback' | 'download') =>
  `/api/clips/media?${new URLSearchParams({ use, id })}`

type Original = { expiresAt: number; safe: number; latest: number; checks: AbortController }

// The server stamped Date somewhere after we started and rounded it down to seconds.
const safeUntil = (started: number, expiresAt: number, server: number) => started + (expiresAt - server - 1000)

function snapshot(body: unknown, owner: string, server: number, started: number, received: number) {
  if (!body || typeof body !== 'object' || !('clips' in body) || !Array.isArray(body.clips) ||
      Object.keys(body).length !== 1 || !Number.isFinite(server)) throw Error('Invalid clip list')
  const clips: Clip[] = [], deadlines = new Map<string, Original>(), seen = new Set<string>()
  // HTTP Date has second precision. Neither capture nor original storage can be in a later second.
  let previous = server + 999
  for (const row of body.clips) {
    const { id, gym, capturedAt, status, expiresAt } = row
    const captured = new Date(capturedAt)
    if (typeof id !== 'string' || !id.trim() || id.includes('\0') || /[\uD800-\uDFFF]/u.test(id) || seen.has(id) ||
        typeof gym !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(gym) || captured.toISOString() !== capturedAt ||
        captured.getTime() > previous ||
        (status !== 'preparing' && status !== 'ready') || Object.keys(row).length !== (status === 'ready' ? 5 : 4))
      throw Error('Invalid clip')
    previous = captured.getTime()
    seen.add(id)
    // A preparing card only needs UI cleanup through the next poll, not a storage deadline.
    let remaining = interval + timeout
    if (status === 'ready') {
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= server || expiresAt - retention < captured.getTime() ||
          expiresAt - retention > server + 999) throw Error('Invalid original expiry')
      // The latest possible expiry is for removing the card, never for granting access.
      const latest = received + (expiresAt - server)
      deadlines.set(id, { expiresAt, safe: safeUntil(started, expiresAt, server), latest, checks: new AbortController() })
      remaining = latest - performance.now()
      if (remaining <= 0) continue
    }
    const parts = seoul.formatToParts(captured)
    const { year, month, day, hour, minute } = Object.fromEntries(parts.map(p => [p.type, p.value]))
    const name = gym.replace(/^theclimb-/, 'the-climb-').replaceAll('-', ' ').replace(/\b\w/g, c => c.toUpperCase())
    clips.push({ id, owner, gymId: gym, gym: name, status, thumbnail: media(id, 'thumbnail'),
      date: `${year}-${month}-${day}`, time: `${hour}:${minute}`, expiresAt: Date.now() + remaining })
  }
  return { clips, deadlines }
}

export function memberClipFeed(): ClipFeed {
  let member = crypto.randomUUID(), deadlines = new Map<string, Original>()
  let unsubscribe: (() => void) | undefined
  let unauthorizedSession: (() => void) | undefined
  function discard() {
    for (const original of deadlines.values()) original.checks.abort()
    deadlines.clear()
  }
  async function grant(id: string, use: 'playback' | 'download', cancel?: AbortSignal): Promise<Playback> {
    const original = deadlines.get(id)
    if (!original || cancel?.aborted) return { status: 'denied' }
    const url = media(id, use), started = performance.now()
    if (started >= original.latest) return { status: 'expired' }
    let until = original.safe
    if (started >= until) {
      const controller = new AbortController()
      const signals = [controller.signal, original.checks.signal]
      if (cancel) signals.push(cancel)
      const signal = AbortSignal.any(signals)
      const timer = window.setTimeout(() => controller.abort(), timeout)
      try {
        const response = await Promise.race([
          fetch(url, { method: 'HEAD', cache: 'no-store', redirect: 'error', signal }),
          new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
        ])
        if (signal.aborted) return { status: 'denied' }
        if (response.status === 401) unauthorizedSession?.()
        if (response.status === 404) {
          deadlines.delete(id)
          original.checks.abort()
        }
        if (response.status !== 200 || response.headers.get('Content-Type') !== 'video/mp4') return { status: 'denied' }
        until = safeUntil(started, original.expiresAt, Date.parse(response.headers.get('Date') ?? ''))
        if (!Number.isFinite(until) || until >= original.latest) return { status: 'denied' }
      } catch { return { status: 'denied' } }
      finally { clearTimeout(timer) }
    }
    const now = Date.now(), remaining = Math.floor(until - performance.now())
    if (remaining <= 0) return { status: 'expired' }
    return { status: 'ready', url, validUntil: now + remaining }
  }
  return {
    get member() { return member },
    hasOriginal: id => deadlines.has(id),
    playback: id => grant(id, 'playback'),
    download: (id, signal) => grant(id, 'download', signal),
    reportUnauthorized: () => unauthorizedSession?.(),
    subscribe(receive, paused, unauthorized = paused) {
      unsubscribe?.()
      const controller = new AbortController(), { signal } = controller
      let timer: number
      function stop() {
        if (signal.aborted) return
        clearTimeout(timer)
        unsubscribe = undefined
        unauthorizedSession = undefined
        discard()
        member = crypto.randomUUID()
        controller.abort()
      }
      function fail(notify: () => void) {
        if (signal.aborted) return
        stop()
        notify()
      }
      async function poll() {
        timer = window.setTimeout(() => fail(paused), timeout)
        let next: ReturnType<typeof snapshot>
        try {
          const started = performance.now()
          const response = await fetch('/api/clips', { cache: 'no-store', redirect: 'error', signal })
          if (signal.aborted) return
          if (response.status === 401) return fail(unauthorized)
          if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? ''))
            return fail(paused)
          const received = performance.now()
          const body: unknown = await response.json()
          if (signal.aborted) return
          next = snapshot(body, member, Date.parse(response.headers.get('Date') ?? ''), started, received)
        } catch { return fail(paused) }
        clearTimeout(timer)
        discard()
        deadlines = next.deadlines
        timer = window.setTimeout(poll, interval)
        receive({ clips: next.clips })
      }
      unsubscribe = stop
      unauthorizedSession = () => fail(unauthorized)
      void poll()
      return stop
    },
  }
}
