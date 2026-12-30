import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { VerifiedIdentity } from './types.js';

// The caller has already verified the issuer and subject; no profile claims participate in resolution.
export async function resolveVerifiedAccount(db: pg.Pool, { issuer, subject }: VerifiedIdentity): Promise<string> {
  const findMember = async (connection: pg.Pool | pg.PoolClient) => {
    const { rows } = await connection.query<{ user_id: string }>(
      'SELECT user_id FROM auth_identities WHERE issuer = $1 AND subject = $2', [issuer, subject]);
    return rows[0]?.user_id;
  };
  const existing = await findMember(db);
  if (existing) return existing;

  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const id = randomUUID();
    await client.query('INSERT INTO users (id) VALUES ($1)', [id]);
    await client.query('INSERT INTO auth_identities (issuer, subject, user_id) VALUES ($1, $2, $3)', [issuer, subject, id]);
    await client.query('COMMIT');
    return id;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
      throw error;
    }
    if (error instanceof pg.DatabaseError && error.code === '23505' &&
        error.constraint === 'auth_identities_issuer_subject_unique') {
      // The unique key picked a committed winner; the rollback removed our candidate member.
      const winner = await findMember(client);
      if (winner) return winner;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
