import type { ClipFeed } from '../../src/features/clip-feed'

// Only imported by the browser tests. No field footage or public media URLs.
export function feed() {
  const first = { id: 'one', status: 'preparing' as const, owner: 'member-A', date: '2026-11-26', gymId: 'seongsu', gym: 'The Climb Seongsu', time: '19:42',
    expiresAt: Date.now() + 86400000, thumbnail: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><path fill="#526545" d="M0 0h4v3H0z"/><path fill="#c0ca89" d="M0 3 2 1l2 2z"/></svg>') }
  const untimed = { ...first, status: 'ready' as const }
  const ready = { ...untimed, duration: 8 }
  const timedPending = { ...first, duration: 8 }
  const clips = { portrait: { ...ready, id: 'portrait', time: '19:30', thumbnailWidth: 320, thumbnailHeight: 512 },
    newer: { ...ready, id: 'newer', date: '2026-11-27', time: '09:00' },
    zero: { ...ready, duration: 0 }, switched: { ...ready, owner: 'member-B', time: '12:00' },
    combined: { ...ready, id: 'one,portrait,landscape,other', date: '2026-11-25', time: '15:11' },
    untimed, timedPending, timedPendingTwo: { ...timedPending, id: 'pending-2', time: '18:00' },
    reported: { ...ready, duration: 75 },
    landscape: { ...ready, id: 'landscape', time: '17:00' }, pendingTwo: { ...first, id: 'pending-2', time: '18:00' }, otherGym: { ...ready, id: 'other', gymId: 'hongdae', gym: 'The Climb Hongdae', time: '16:00' },
    yesterday: { ...ready, id: 'yesterday', date: '2026-11-25', time: '15:11' }, older: { ...ready, id: 'older', date: '2026-11-24' }, pending: first, ready, foreign: { ...ready, id: 'foreign', owner: 'member-B', thumbnail: '/forbidden-thumbnail' },
    unknown: { ...ready, id: 'unknown', owner: null, thumbnail: '/forbidden-thumbnail' },
    expired: { ...ready, id: 'expired', expiresAt: 0, thumbnail: '/forbidden-thumbnail' } }
  const requests: string[] = []
  let notify: Parameters<ClipFeed['subscribe']>[0] | undefined, pause: (() => void) | undefined, connections = 0
  const provider: ClipFeed = { member: 'member-A', async playback(id) { requests.push(id); return { status: 'ready', url: new URL('./clip-test-pattern.mp4', import.meta.url).href, validUntil: Date.now() + 60000 } }, subscribe(receive, onPaused) { notify = receive; pause = onPaused; connections++; return () => { notify = undefined } } }
  return { provider, requests, pause() { pause?.() }, get connections() { return connections }, publish(keys: (keyof typeof clips)[]) { notify?.({ clips: keys.map(key => clips[key]) }) } }
}
