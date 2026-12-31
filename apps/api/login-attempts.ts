import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { destinations } from './login-destination.js';

type Attempt = { state: string; nonce: string; verifier: string; destination: keyof typeof destinations };
const digest = (handle: string) => createHash('sha256').update(handle).digest('hex');

async function available(client: PoolClient, at: number) {
  const { rows } = await client.query<{ available: boolean }>(
    'SELECT count(*) < 256 AS available FROM login_attempts WHERE expires_at > $1', [new Date(at)]);
  return rows[0].available;
}

export function loginAttempts(db: Pool, now: () => number) {
  async function transaction<T>(run: (client: PoolClient) => Promise<T>) {
    const client = await db.connect();
    let discard = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  return {
    canStart() {
      return transaction(async client => {
        await client.query('LOCK TABLE login_attempts IN ACCESS SHARE MODE');
        return available(client, now());
      });
    },
    reserve(attempt: Attempt) {
      return transaction(async client => {
        // Wait for writers and row locks before timing the sweep. Availability reads can still run.
        await client.query('LOCK TABLE login_attempts IN EXCLUSIVE MODE');
        const at = now();
        await client.query('DELETE FROM login_attempts WHERE expires_at <= $1', [new Date(at)]);
        if (!await available(client, at)) return;
        const handle = randomBytes(32).toString('base64url');
        await client.query(`INSERT INTO login_attempts (cookie_hash, state, nonce, verifier, destination, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6)`, [digest(handle), attempt.state, attempt.nonce, attempt.verifier,
          attempt.destination, new Date(at + 300_000)]);
        return handle;
      });
    },
    async consume(handles: readonly string[], states: readonly string[]): Promise<Attempt | undefined> {
      if (handles.length !== 1 || states.length !== 1) return;
      const key = digest(handles[0]);
      const state = states[0];
      return transaction(async client => {
        // Acquire DELETE's lock first, then wait only for this cookie before checking expiry.
        await client.query('LOCK TABLE login_attempts IN ROW EXCLUSIVE MODE');
        const { rows: [match] } = await client.query<{ state: string }>(
          'SELECT state FROM login_attempts WHERE cookie_hash = $1 FOR UPDATE', [key]);
        if (!match || match.state !== state) return;
        const { rows } = await client.query<Attempt>(`DELETE FROM login_attempts WHERE cookie_hash = $1 AND expires_at > $2
          RETURNING state, nonce, verifier, destination`, [key, new Date(now())]);
        return rows[0];
      });
    },
  };
}
