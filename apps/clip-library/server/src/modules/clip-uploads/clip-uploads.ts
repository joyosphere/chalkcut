import type { Card, Part, Sources, StoredObject } from './contracts.js';

type Clip = {
  memberId: string; gym: string; sticker: string; capturedAt: number;
  thumbnail?: string; original?: string; originalStoredAt?: number;
};

function contradicts(clip: Clip, part: Part, stored: StoredObject, memberId: string) {
  const otherPart = part === 'thumbnail' ? 'original' : 'thumbnail';
  return clip.memberId !== memberId || clip.gym !== stored.gym || clip.sticker !== stored.sticker
    || clip.capturedAt !== stored.capturedAt.getTime()
    || (clip[part] !== undefined && clip[part] !== stored.key) || clip[otherPart] === stored.key;
}

const seoulDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});

// Isolated server-side model. Neither an engine wire format nor a media authorization API.
export class ClipUploads {
  readonly #sources: Sources;
  // null quarantines contradictory or unverifiable evidence even when old results are replayed.
  readonly #clips = new Map<string, Clip | null>();
  readonly #keyOwners = new Map<string, string>();

  constructor(sources: Sources) { this.#sources = sources; }

  sync(id: string, part: Part) {
    const stored = this.#sources.storedObject(id, part);
    if (!stored) return;
    const { gym, sticker, capturedAt, key } = stored;
    if (!id.trim() || !key.trim() || !Number.isFinite(capturedAt.getTime())) {
      this.#clips.set(id, null);
      return;
    }
    const otherId = this.#keyOwners.get(key);
    if (otherId !== undefined && otherId !== id) {
      this.#clips.set(otherId, null);
      this.#clips.set(id, null);
      return;
    }
    this.#keyOwners.set(key, id);
    const clip = this.#clips.get(id);
    if (clip === null) return;

    const registration = this.#sources.registration(gym, seoulDay.format(capturedAt), sticker);
    const memberId = registration?.verifiedMemberId;
    if (!memberId || !registration?.registeredAt || !(registration.registeredAt <= capturedAt)
      || (clip && contradicts(clip, part, stored, memberId))) {
      this.#clips.set(id, null);
      return;
    }
    const next = clip ?? { memberId, gym, sticker, capturedAt: capturedAt.getTime() };
    next[part] = key;
    // The first confirmation starts retention; a replayed receipt must not extend it.
    if (part === 'original') next.originalStoredAt ??= stored.storedAt.getTime();
    this.#clips.set(id, next);
  }

  cardsFor(memberId: string): Card[] {
    const cards: Card[] = [];
    for (const [id, clip] of this.#clips) {
      if (!clip || clip.memberId !== memberId || !clip.thumbnail) continue;
      const card = { id, thumbnail: clip.thumbnail };
      cards.push(clip.original
        ? { ...card, status: 'ready', original: clip.original, originalStoredAt: new Date(clip.originalStoredAt ?? NaN) }
        : { ...card, status: 'preparing' });
    }
    return cards;
  }
}
