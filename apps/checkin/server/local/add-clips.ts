import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { recordReceipt } from '@chalkcut/clip-library/server/record-receipt';
import { confirmSample, openDemo } from './demo.js';

async function add([member = 'A', ...extra]: string[]) {
  if (extra.length || (member !== 'A' && member !== 'B')) return 'Usage: add-clips [A|B]';
  const demo = await openDemo(process.env);
  if (!demo) return 'Invalid local demo settings';
  const { db } = demo;
  try {
    const gym = 'theclimb-seongsu', capturedAt = new Date();
    const { rows: [claim] } = await db.query<{ code: string }>(
      `SELECT c.code FROM sticker_claims c JOIN gyms g ON g.id = c.gym_id
       JOIN issued_sticker_labels l ON l.gym_id = c.gym_id AND l.qr_code = c.code AND l.issued_on = c.registered_on
       JOIN auth_identities i ON i.user_id = c.owner_user_id
       WHERE g.slug = $1 AND i.issuer = 'urn:chalkcut:dev-login' AND i.subject = $2
         AND c.registered_on = ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date
         AND c.registered_at BETWEEN l.issued_at AND $3
       ORDER BY c.registered_at DESC, l.marker_id LIMIT 1`, [gym, `member-${member.toLowerCase()}`, capturedAt]);
    if (!claim) return 'Register a label today first';

    const id = randomUUID();
    for (const part of ['thumbnail', 'original'] as const) {
      if (part === 'original') await wait(6000);
      const key = await confirmSample(id, part);
      await recordReceipt({ db, now: () => new Date() }, id, part, {
        gym, sticker: claim.code, capturedAt, storedAt: new Date(), key,
      });
      console.log(part === 'thumbnail' ? 'preparing' : 'ready');
    }
  } finally { await db.end(); }
}

const error = await add(process.argv.slice(2)).catch(() => 'Local clip creation failed');
if (error) {
  console.error(error);
  process.exitCode = 1;
}
