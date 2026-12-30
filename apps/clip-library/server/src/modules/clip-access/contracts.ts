import type { Card } from '../clip-uploads/contracts.js';

export type Use = 'thumbnail' | 'playback' | 'download';
// Same shape as the screen's Playback, so one HTTP adapter can pass it through.
export type Grant = { status: 'ready'; url: string; validUntil: number } | { status: 'denied' | 'expired' };
export type Listed = { id: string } & ({ status: 'preparing' } | { status: 'ready'; expiresAt: number });
export type Listing = { status: 'ok'; clips: Listed[] } | { status: 'denied' };

export type AccessOptions = {
  // Only the requester's own cards. ClipUploads satisfies this.
  uploads: { cardsFor(memberId: string): Card[] };
  // The URL must stop working at expiresAt. Never round the remaining lifetime up.
  sign(key: string, expiresAt: Date): Promise<string>;
  now(): number;
  urlLifetimeMs?: number;
};
