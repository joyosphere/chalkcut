export interface Clip {
  id: string
  owner: string | null
  expiresAt: number
  date: string // Venue-local YYYY-MM-DD, not the browser's date.
  gymId: string
  gym: string
  time: string
  thumbnailWidth?: number
  thumbnailHeight?: number
  thumbnail: string
  status: 'preparing' | 'ready'
  duration?: number
}

// View-side adapter, not the W7 wire format. Each notification replaces the
// full authorized collection; an omitted ID must disappear on reconnect.
export type Playback = { status: 'ready'; url: string; validUntil: number } | { status: 'denied' | 'expired' }
export interface ClipFeed {
  readonly member: string
  hasOriginal?(id: string): boolean
  playback(id: string): Promise<Playback>
  // The production adapter must authorize this separately from playback.
  download?(id: string, signal?: AbortSignal): Promise<Playback>
  reportUnauthorized?(): void
  subscribe(receive: (snapshot: { clips: readonly Clip[] }) => void, paused: () => void, unauthorized?: () => void): () => void
}

export function visibleClips(clips: readonly Clip[], member: string | undefined) {
  const byId = new Map<string, Clip>()
  for (const clip of clips) {
    if (!member || clip.owner !== member || !(clip.expiresAt > Date.now()) || !clip.thumbnail) continue
    const unknown = clip.duration != null && (!Number.isFinite(clip.duration) || clip.duration <= 0)
    byId.set(clip.id, unknown ? { ...clip, duration: undefined } : clip)
  }
  // Within one displayed minute, keep the server order (capture time, then ID).
  return [...byId.values()].sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
export const dateLabel = (date: string) => date.slice(5).replace('-', '/') + ' ' +
  new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(date + 'T00:00Z')).toUpperCase()
