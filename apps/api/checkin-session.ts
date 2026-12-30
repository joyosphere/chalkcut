import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { resolveVerifiedAccount } from './account-resolution.js';
import type { VerifiedIdentity } from './types.js';

const cookieName = '__Host-checkin-session';
const deviceName = '__Host-checkin-device';
const secret = () => randomBytes(32).toString('base64url');
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
const logoutContext = (id: string) => digest('logout:' + id);
const sessionCookie = (raw: string, seconds: number, name = cookieName) =>
  `${name}=${raw}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;

function sessionTokens(cookie = '', name = cookieName) {
  return cookie.split(';').map(s => s.trim()).filter(s => s.startsWith(`${name}=`))
    .map(s => s.slice(name.length + 1));
}

function credentials(cookie?: string) {
  const short = sessionTokens(cookie), device = sessionTokens(cookie, deviceName);
  if (short.length > 1 || device.length > 1) return;
  return [short.length ? digest(short[0]) : null, device.length ? digest(device[0]) : null];
}

// A pair must match one generation. Only device proof can outlive a short token.
const current = `(($1::text IS NULL OR s.token_hash = $1)
    AND (d.credential_hash = $2 OR ($2::text IS NULL AND s.expires_at > $3)))`;
const pending = `(($1::text IS NULL OR d.pending_token_hash = $1)
    AND (d.pending_credential_hash = $2 OR ($2::text IS NULL AND d.last_used_at + $4 * interval '1 second' > $3)))`;
const linked = `FROM sessions s
  JOIN device_session_links l USING (token_hash, user_id)
  JOIN device_sessions d ON d.id = l.device_session_id`;
const active = `SELECT s.user_id, s.token_hash, d.id, d.last_used_at, d.rotation_nonce, d.pending_token_hash, d.pending_credential_hash
  ${linked}
  WHERE s.token_hash IS DISTINCT FROM d.pending_token_hash AND s.token_hash IS DISTINCT FROM d.pending_credential_hash
    AND s.revoked_at IS NULL AND d.revoked_at IS NULL
    AND d.last_used_at > $3::timestamptz - interval '1080 hours'
    AND d.authenticated_at > $3::timestamptz - interval '4320 hours'`;

export function checkinSessions(db: Pool, now: () => Date, sessionSeconds: number) {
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

  async function issueLogin(identity: VerifiedIdentity, verifiedEmail: string | null) {
    const user = await resolveVerifiedAccount(db, identity);
    const raw = secret(), device = verifiedEmail ? secret() : '', at = now();
    // A short-only login has a link but no usable device secret.
    await db.query(`WITH device AS (
        INSERT INTO device_sessions (user_id, credential_hash, authenticated_at, last_used_at)
        VALUES ($1, $2, $3, $3) RETURNING id
      ), issued AS (
        INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($4, $1, $5) RETURNING token_hash
      ) INSERT INTO device_session_links (token_hash, user_id, device_session_id)
        SELECT token_hash, $1, id FROM issued, device`,
      [user, device ? digest(device) : randomBytes(32).toString('hex'), at, digest(raw), new Date(+at + sessionSeconds * 1000)]);
    return [sessionCookie(raw, sessionSeconds), sessionCookie(device, device ? 45 * 86400 : 0, deviceName)];
  }
  return {
    issueLogin,
    issue: async (identity: VerifiedIdentity) => (await issueLogin(identity, null))[0],
    async owner(cookie?: string) {
      const proof = credentials(cookie);
      if (!proof?.some(Boolean)) return;
      const lookup = async () => {
        const { rows: [row] } = await db.query<{ user_id: string; id: string }>(`${active} AND ${current}`, [...proof, now()]);
        if (row) return { userId: row.user_id, logoutContext: logoutContext(row.id), deviceVerified: proof[1] !== null };
      };
      const user = await lookup();
      if (user) return user;
      // Confirm both secrets atomically. A concurrent first request may have confirmed them already.
      await db.query(`WITH target AS (${active} AND ${pending} FOR UPDATE), confirmed AS (
          UPDATE device_sessions d SET credential_hash = t.pending_credential_hash,
            rotation_nonce = NULL, pending_token_hash = NULL, pending_credential_hash = NULL
          FROM target t WHERE d.id = t.id RETURNING t.token_hash, t.pending_token_hash, d.last_used_at
        ), rotated AS (
          UPDATE sessions s SET token_hash = c.pending_token_hash, expires_at = c.last_used_at + $4 * interval '1 second'
          FROM confirmed c WHERE s.token_hash = c.token_hash RETURNING c.token_hash, c.pending_token_hash
        ) UPDATE device_session_links l SET token_hash = r.pending_token_hash FROM rotated r WHERE l.token_hash = r.token_hash`,
        [...proof, now(), sessionSeconds]);
      return lookup();
    },
    async renew(cookie?: string, authorized?: (client: PoolClient) => Promise<boolean>) {
      const proof = credentials(cookie);
      if (!proof?.[1]) return;
      return transaction(async client => {
        const { rows: [row] } = await client.query(`${active} AND ${current} FOR UPDATE`, [...proof, now()]);
        if (!row) return;
        // Only the browser's current device secret can reproduce this pending pair on another server.
        const nonce = row.rotation_nonce ?? randomBytes(32).toString('hex');
        const [key] = sessionTokens(cookie, deviceName);
        const derive = (name: string) => createHmac('sha256', key).update(name + nonce).digest('base64url');
        const short = derive(cookieName), device = derive(deviceName);
        const updated = await client.query(`UPDATE device_sessions SET last_used_at = greatest(last_used_at, $3),
            pending_token_hash = $4, pending_credential_hash = $5, rotation_nonce = $6
          WHERE id = $1 AND $2::text NOT IN ($4, $5) AND last_used_at > $3::timestamptz - interval '1080 hours'
            AND authenticated_at > $3::timestamptz - interval '4320 hours'`,
          [row.id, row.token_hash, now(), digest(short), digest(device), nonce]);
        if (!updated.rowCount) return;
        if (authorized && !await authorized(client)) throw Error('media authorization changed');
        return [sessionCookie(short, sessionSeconds), sessionCookie(device, 45 * 86400, deviceName)];
      }).catch(() => undefined);
    },
    async end(cookie?: string, context?: string) {
      const proof = credentials(cookie);
      if (!proof) return;
      if (!proof.some(Boolean)) {
        if (context !== undefined) return false;
      } else {
        const ended = await transaction(async client => {
          const at = now();
          const { rows: [row] } = await client.query(`${active} AND (${current} OR ${pending}) FOR UPDATE`, [...proof, at, sessionSeconds]);
          if (!row) {
            if (context !== undefined) return false;
            // Legacy retries must still match a known, ended session after the lock wait.
            const result = await client.query(`SELECT ${linked}
              WHERE (s.revoked_at IS NOT NULL AND d.revoked_at IS NOT NULL AND (
                  (($1::text IS NULL OR s.token_hash = $1) AND ($2::text IS NULL OR d.credential_hash = $2))
                  OR (($1::text IS NULL OR d.pending_token_hash = $1) AND ($2::text IS NULL OR d.pending_credential_hash = $2))))
                OR ($2::text IS NULL AND s.token_hash = $1 AND s.expires_at <= $3)`, [...proof, at]);
            return result.rowCount === 1;
          }
          if (context !== undefined && logoutContext(row.id) !== context) return false;
          const revoked = new Date(Math.max(+at, +row.last_used_at));
          await client.query('UPDATE sessions SET revoked_at = $1 WHERE token_hash = $2', [revoked, row.token_hash]);
          await client.query('UPDATE device_sessions SET revoked_at = $1 WHERE id = $2', [revoked, row.id]);
          return true;
        });
        if (!ended) return false;
      }
      return [sessionCookie('', 0), sessionCookie('', 0, deviceName)];
    },
  };
}
