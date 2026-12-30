import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { chromium, type Page, webkit } from 'playwright';
import { openDemo } from '../demo.js';
import { memberClips } from './member-clips.js';
import { cli, cwd, demoSettings, fixtures, login, startDemo } from './support/web.js';

async function scan(page: Page, label: 'A' | 'B') {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Choose a photo' }).last().click(),
  ]);
  const [response] = await Promise.all([
    page.waitForResponse(new URL('/api/check-in', page.url()).href),
    chooser.setFiles(`${cwd}${fixtures}/label-${label}.png`),
  ]);
  assert.equal(response.request().method(), 'POST');
  assert.equal(response.headers()['content-length'], '0');
  return response.status();
}

async function race(db: Pool, pages: Page[]) {
  const gate = await db.connect();
  try {
    // Both browsers must reach the actual INSERT before either can win.
    await gate.query('BEGIN; LOCK TABLE sticker_claims IN SHARE MODE');
    const pending = Promise.allSettled(pages.map(page => scan(page, 'A')));
    try {
      const deadline = Date.now() + 10000;
      while ((await gate.query(`SELECT DISTINCT pid FROM pg_locks WHERE relation = 'sticker_claims'::regclass
        AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).rowCount !== 2) {
        assert.ok(Date.now() < deadline, 'both registrations must overlap in PostgreSQL');
        await delay(10);
      }
    } finally {
      await gate.query('ROLLBACK');
      await pending;
    }
    return (await pending).map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  } finally { gate.release(true); }
}

async function owners(db: Pool) {
  return (await db.query(`SELECT c.code, i.subject, g.slug, c.owner = c.owner_user_id::text AS verified,
    c.registered_on = (now() AT TIME ZONE 'Asia/Seoul')::date AS today
    FROM sticker_claims c LEFT JOIN gyms g ON g.id = c.gym_id
    LEFT JOIN auth_identities i ON i.user_id = c.owner_user_id ORDER BY c.code`)).rows;
}

async function viewClips(page: Page, origin: string, own: string, other: string) {
  const now = Date.now();
  await page.clock.install({ time: now - 60_000 });
  await page.clock.pauseAt(now);
  const thumbnail = (id: string) => `${origin}/api/clips/media?use=thumbnail&id=${id}`;
  const requested: string[] = [];
  page.on('request', req => {
    if (new URL(req.url()).searchParams.get('use') === 'thumbnail') requested.push(req.url());
  });
  const link = page.getByRole('link', { name: 'View clips' });
  assert.equal(await link.getAttribute('href'), '/clips');
  const [list] = await Promise.all([page.waitForResponse(`${origin}/api/clips`), link.click()]);
  assert.equal(page.url(), `${origin}/clips`);
  assert.equal(list.status(), 200);
  assert.equal(list.request().method(), 'GET');
  assert.equal(list.headers()['cache-control'], 'no-store');
  const { clips } = await list.json();
  assert.deepEqual(clips.map((clip: { id: string }) => clip.id), [own]);
  const image = page.getByRole('region', { name: 'Your clips, newest date first' }).locator('button img');
  await image.waitFor({ state: 'visible' });
  await image.evaluate(node => (node as HTMLImageElement).decode());
  assert.equal(await image.evaluate(node => (node as HTMLImageElement).currentSrc), thumbnail(own));
  assert.deepEqual(requested, [thumbnail(own)]);
  const denied = await page.request.get(thumbnail(other));
  assert.equal(denied.status(), 404);
  assert.equal((await denied.body()).length, 0);
}

for (const engine of [chromium, webkit]) {
  test(`QA-1: ${engine.name()} races two registrations and opens each member's own clips`, async t => {
    const { checkin, origin, id } = demoSettings((await startDemo(t)).log);
    const env = { AUTH_MODE: 'dev', PUBLIC_ORIGIN: origin, CHALKCUT_DEMO: id };
    const browser = await engine.launch();
    t.after(() => browser.close());
    const members = ['A', 'B'];
    const pages = await Promise.all(members.map(member => login(browser, checkin, member)));
    const demo = await openDemo(env);
    assert.ok(demo);
    const { db } = demo;
    try {
      const statuses = await race(db, pages);
      assert.deepEqual([...statuses].sort(), [201, 409]);
      const winner = statuses.indexOf(201), loser = statuses.indexOf(409);
      const subjects = members.map(member => `member-${member.toLowerCase()}`);
      const expected = { slug: 'theclimb-seongsu', verified: true, today: true };
      const first = { ...expected, code: '11'.repeat(16), subject: subjects[winner] };
      assert.deepEqual(await owners(db), [first]);
      await pages[loser].getByRole('dialog', { name: 'Sticker already in use' }).waitFor();
      assert.equal(await scan(pages[loser], 'B'), 201);
      assert.deepEqual(await owners(db), [first, { ...expected, code: '22'.repeat(16), subject: subjects[loser] }]);

      const jobs = members.map(member => promisify(execFile)(process.execPath, [cli, member], { cwd, env }));
      for (const result of await Promise.allSettled(jobs)) {
        if (result.status === 'rejected') throw result.reason;
      }
      const { rows } = await db.query<{ id: string; subject: string; code: string }>(`SELECT c.id, i.subject, s.code
        FROM clips c JOIN sticker_claims s ON s.gym_id = c.gym_id AND s.code = c.sticker_code
          AND s.owner_user_id = c.user_id AND s.registered_on = (c.captured_at AT TIME ZONE 'Asia/Seoul')::date
        JOIN auth_identities i ON i.user_id = c.user_id ORDER BY i.subject`);
      assert.deepEqual(rows.map(row => row.subject), subjects);
      assert.notEqual(rows[0].id, rows[1].id);
      await viewClips(pages[0], origin, rows[0].id, rows[1].id);
      await viewClips(pages[1], origin, rows[1].id, rows[0].id);
      await t.test(`QA-2: ${engine.name()} refreshes, plays, shares and signs out in isolation`, async () => {
        const otherDevice = await login(browser, checkin, 'A');
        await memberClips(db, pages, otherDevice, rows);
      });
    } finally { await db.end(); }
  });
}
