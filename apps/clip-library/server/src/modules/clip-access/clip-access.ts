import type { AccessOptions, Grant, Listed, Listing, Use } from './contracts.js';

// Retention runs from the original's confirmed storage (decided 2026-12-09). Seoul has no DST.
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_URL_LIFETIME_MS = 15 * 60 * 1000;

// A thumbnail-only card has not started its 7 days. An unreadable time yields NaN, which never opens.
const deadline = (stored: Date | null) => stored === null ? Infinity : stored.getTime() + RETENTION_MS;

export function listedClip(id: string, stored: Date | null, now: number): Listed | undefined {
  const expiresAt = deadline(stored);
  if (!(now < expiresAt)) return;
  return stored === null ? { id, status: 'preparing' } : { id, status: 'ready', expiresAt };
}

// Isolated server-side decision. No HTTP route, session lookup, or real signer is wired here.
export class ClipAccess {
  readonly #options: AccessOptions;
  readonly #urlLifetimeMs: number;

  constructor(options: AccessOptions) {
    this.#options = options;
    this.#urlLifetimeMs = options.urlLifetimeMs ?? DEFAULT_URL_LIFETIME_MS;
    if (!(this.#urlLifetimeMs > 0 && Number.isFinite(this.#urlLifetimeMs))) {
      throw new RangeError('urlLifetimeMs must be a positive, finite number of milliseconds');
    }
  }

  list(memberId: string | undefined): Listing {
    if (!memberId) return { status: 'denied' };
    const now = this.#options.now();
    const clips: Listed[] = [];
    for (const card of this.#options.uploads.cardsFor(memberId)) {
      const clip = listedClip(card.id, card.status === 'ready' ? card.originalStoredAt : null, now);
      if (clip) clips.push(clip);
    }
    return { status: 'ok', clips };
  }

  async grant(memberId: string | undefined, id: string, use: Use): Promise<Grant> {
    // Only the requester's own cards are searched, so another member's clip reads as unknown.
    const card = memberId ? this.#options.uploads.cardsFor(memberId).find((own) => own.id === id) : undefined;
    if (!card) return { status: 'denied' };
    const now = this.#options.now();
    const expiresAt = deadline(card.status === 'ready' ? card.originalStoredAt : null);
    if (!(now < expiresAt)) return { status: 'expired' };
    const key = use === 'thumbnail' ? card.thumbnail : card.status === 'ready' ? card.original : undefined;
    if (!key) return { status: 'denied' };
    // A URL issued before the boundary must not outlive it.
    const validUntil = Math.min(now + this.#urlLifetimeMs, expiresAt);
    return { status: 'ready', url: await this.#options.sign(key, new Date(validUntil)), validUntil };
  }
}
