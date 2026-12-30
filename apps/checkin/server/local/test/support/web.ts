import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';

export const cwd = fileURLToPath(new URL('../../', import.meta.resolve('@chalkcut/checkin/package.json')));
export const fixtures = 'apps/checkin/server/local/fixtures';
export const cli = 'apps/checkin/server/.build/local/checkin/server/local/add-clips.js';

export async function startDemo(t: TestContext, env: NodeJS.ProcessEnv = { PATH: process.env.PATH }) {
  const child = spawn('npm', ['run', '--silent', 'demo:local'], { cwd, env, detached: true });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const ready = Promise.withResolvers<void>();
  let log = '';
  child.stdout.on('data', data => {
    log += data;
    if (log.includes('Ctrl+C')) ready.resolve();
  });
  child.stderr.on('data', data => { log += data; });
  await Promise.race([ready.promise, closed]);
  return { child, closed, get log() { return log; } };
}

export function demoSettings(log: string) {
  const checkin = log.match(/https:\/\/localhost:\d+\/gyms\/theclimb-seongsu\/checkin/)?.[0];
  assert.ok(checkin, `Missing local check-in URL: ${log}`);
  const id = log.match(/CHALKCUT_DEMO=([a-zA-Z0-9]{6}) /)?.[1];
  assert.ok(id);
  return { checkin, id, origin: new URL(checkin).origin };
}

export async function login(browser: Browser, checkin: string, member: string) {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(10000);
  await page.goto(checkin);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.getByText(`Sign in as member ${member}`).click();
  await page.waitForURL(`${checkin}/sticker`);
  return page;
}
