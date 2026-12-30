type Address = { station: string; gym: string; tokenHash: string };
type Input = Address & (
  | { kind: 'contact'; evidence: 'confirmed' | 'overlap' | 'unconfirmed'; touchedAt: number }
  | { kind: 'POST'; session: 'verified' | 'anonymous' | 'unverified' }
  | { kind: 'GET' | 'preview' | 'prerender' | 'login-return' | 'interruption' | 'reread' }
);
export type TapContact = Omit<Extract<Input, { kind: 'contact' }>, 'kind'>;
type Outcome = 'ignored' | 'waiting' | 'rejected' | 'activated';

type Pending = { station: string; lastAt: number; touchedAt?: number; requestedAt?: number };

// One isolated synthetic run. The station supplies the original touch time and final evidence.
export function tapActivationTrial(stations: ReadonlyMap<string, string>, ttl: 15000 | 30000, now: () => number) {
  const addresses = new Map<string, Pending | 'closed'>();
  const touches = new Map<string, string>();

  return (input: Input): Outcome => {
    if (input.kind !== 'contact' && input.kind !== 'POST') return 'ignored';
    const { station, gym, tokenHash } = input;
    const at = now();
    function reject() {
      addresses.set(tokenHash, 'closed');
      return 'rejected' as const;
    }
    if (!/^[0-9a-f]{64}$/.test(tokenHash) || stations.get(station) !== gym || !Number.isSafeInteger(at)) return reject();

    // A late report still binds this touch even when the browser already lost access.
    if (input.kind === 'contact') {
      const { touchedAt } = input;
      if (!Number.isSafeInteger(touchedAt) || touchedAt > at) return reject();
      const key = `${station}:${touchedAt}`;
      const previous = touches.get(key);
      if (previous !== undefined && previous !== tokenHash) {
        addresses.set(previous, 'closed');
        return reject();
      }
      touches.set(key, tokenHash);
      if (input.evidence !== 'confirmed') return reject();
    }

    const pending: Pending | 'closed' = addresses.get(tokenHash) ?? { station, lastAt: at };
    if (pending === 'closed' || pending.station !== station || at < pending.lastAt) return reject();
    pending.lastAt = at;
    if (input.kind === 'contact') {
      if (pending.touchedAt !== undefined && pending.touchedAt !== input.touchedAt) return reject();
      pending.touchedAt = input.touchedAt;
    } else {
      if (input.session !== 'verified') return reject();
      pending.requestedAt ??= at;
    }

    const { touchedAt, requestedAt } = pending;
    if (at - (touchedAt ?? requestedAt ?? at) >= ttl) return reject();
    if (touchedAt === undefined || requestedAt === undefined) {
      addresses.set(tokenHash, pending);
      return 'waiting';
    }
    if (touchedAt > requestedAt) return reject();
    addresses.set(tokenHash, 'closed');
    return 'activated';
  };
}
