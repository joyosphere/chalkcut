import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { inspect } from 'node:util';
import { createServer } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { type Configuration, type CustomFetch, customFetch } from 'openid-client';
import pg from 'pg';
import { type Fault, localIssuer } from './local-issuer.js';
import { GoogleLoginModule } from '../google-login.js';
import { loginAttempts } from '../login-attempts.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const db = new pg.Pool({ host, database: 'postgres', port: 5432, user: 'fixture' });
const route = '/api/gyms/theclimb-seongsu/auth/google';
const origin = new URL('https://checkin.example');
let provider: Awaited<ReturnType<typeof localIssuer>>;
let api: NestFastifyApplication, base: string;
let now = Date.now();
const identities: unknown[] = [], diagnostics: unknown[] = [], logs: unknown[] = [];
const deliveredEmails: unknown[] = [];
const record = (...entry: unknown[]) => { logs.push(entry); };
const logger = { log: record, error: record, warn: record, debug: record, verbose: record, fatal: record };

async function serve({ now: clock = () => now, ...overrides }: {
  config?: Configuration; now?: () => number; verified?: (identity: unknown, email?: unknown) => Promise<string>;
} = {}) {
  const options = {
    attempts: loginAttempts(db, clock),
    config: provider.config, origin, verified: async (identity: unknown, email?: unknown) => {
      identities.push(identity);
      deliveredEmails.push(email);
      return 'fixture=session';
    },
    report: (diagnostic: unknown) => { diagnostics.push(diagnostic); }, ...overrides,
  };
  const app = await NestFactory.create<NestFastifyApplication>(
    GoogleLoginModule.register(options), new FastifyAdapter(), { logger });
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
}

before(async () => {
  provider = await localIssuer();
  ({ app: api, url: base } = await serve());
});
beforeEach(() => {
  identities.length = 0; deliveredEmails.length = 0; diagnostics.length = 0; logs.length = 0;
  provider.setSubject('member-at-provider');
  provider.setEmailClaims({ email: 'ignored@example.invalid' });
});
after(async () => { await api.close(); await provider.close(); await db.end(); });

async function start(at = base, from = '') {
  const res = await fetch(at + route + '?returnTo=https://elsewhere.invalid' + from, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const cookie = res.headers.get('set-cookie')!;
  for (const attr of ['__Host-', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(cookie.includes(attr), attr);
  return { params: new URL(res.headers.get('location')!), cookie: cookie.split(';')[0] };
}

test('start binds each request to a fresh browser transaction and fixed provider and callback', async () => {
  const a = await start(), b = await start();
  assert.equal(a.params.origin + a.params.pathname, provider.issuer + '/authorize');
  const params = a.params.searchParams;
  assert.equal(params.get('scope'), 'openid email');
  assert.equal(params.get('redirect_uri'), origin.origin + route + '/callback');
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('client_id'), 'checkin');
  for (const name of ['state', 'nonce', 'code_challenge']) {
    assert.ok(params.get(name));
    assert.notEqual(params.get(name), b.params.searchParams.get(name));
  }
  assert.notEqual(a.cookie, b.cookie);
  assert.ok(!(a.params.href + a.cookie).includes(provider.secret));
  assert.doesNotMatch(a.params.href, /elsewhere/);
});

function callback(params: URLSearchParams, cookie = '', at = base) {
  return fetch(at + route + '/callback?' + params, { headers: { cookie }, redirect: 'manual' });
}

test('only a matching unexpired transaction can cancel and retry in the same gym', async () => {
  const a = await start(), b = await start();
  const params = new URLSearchParams({ error: 'access_denied', state: a.params.searchParams.get('state')!,
    returnTo: 'https://elsewhere.invalid' });
  assert.equal((await callback(params)).status, 400);
  assert.equal((await callback(params, b.cookie)).status, 400);
  const cancelled = await callback(params, a.cookie);
  assert.equal(cancelled.status, 302);
  assert.equal(cancelled.headers.get('location'), '/gyms/theclimb-seongsu/checkin?error=access_denied');
  assert.match(cancelled.headers.get('set-cookie')!, /Max-Age=0/);
  assert.equal((await callback(params, a.cookie)).status, 400);
  const retry = await start();
  params.set('state', retry.params.searchParams.get('state')!);
  now += 300_000;
  assert.equal((await callback(params, retry.cookie)).status, 400);
  assert.deepEqual(identities, []);
});

async function authorize(at = base, from = '') {
  const { params, cookie } = await start(at, from);
  const response = await fetch(params, { redirect: 'manual' });
  const back = new URL(response.headers.get('location')!);
  back.searchParams.set('subject', 'untrusted');
  back.searchParams.set('email', 'forged@example.invalid');
  back.searchParams.set('email_verified', 'true');
  back.searchParams.set('next', 'clips');
  return callback(back.searchParams, cookie, at);
}

test('a valid code delivers only the verified issuer and subject on the server', async () => {
  const res = await authorize();
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/gyms/theclimb-seongsu/checkin/sticker');
  assert.ok(res.headers.getSetCookie().includes('fixture=session'));
  assert.equal(await res.text(), '');
  assert.deepEqual(identities, [{ issuer: provider.issuer, subject: 'member-at-provider' }]);
});

for (const defect of ['signature', 'iss', 'aud', 'exp', 'nonce', 'sub']) {
  test('rejects an ID token with invalid ' + defect, async () => {
    const previous = identities.length;
    provider.setDefect(defect);
    try {
      assert.equal((await authorize()).status, 400);
      assert.equal(identities.length, previous);
      assert.deepEqual(diagnostics, [{ outcome: 'invalid', reason: defect === 'exp' ? 'token_time' : 'validation' }]);
    } finally { provider.setDefect(''); }
  });
}

test('unfinished login attempts have a bounded lifetime and capacity', async () => {
  now += 300_000;
  for (let i = 0; i < 256; i++) await start();
  const full = await fetch(base + route, { redirect: 'manual' });
  assert.equal(full.status, 503);
  assert.deepEqual(diagnostics, [{ outcome: 'unavailable', reason: 'capacity' }]);
  now += 300_000;
  await start();
});

test('an error callback naming another issuer is not a user cancellation', async () => {
  const a = await start();
  const params = new URLSearchParams({ error: 'access_denied', iss: 'https://other.example',
    state: a.params.searchParams.get('state')! });
  assert.equal((await callback(params, a.cookie)).status, 400);
});

// Stands for the secrets and personal data a provider or a server error can carry.
const sensitive = 'person@example.invalid-secret-value';

async function assertPrivateEmail(res: Response, email: string) {
  assert.equal(await res.text(), '');
  const visible = inspect([[...res.headers], diagnostics, logs], { depth: Infinity });
  assert.ok(!visible.includes(email) && !visible.includes(encodeURIComponent(email)));
}

test('A2: the same verified email stays private and separate from both identities', async () => {
  const email = 'Climber+tag@' + 'a'.repeat(60) + '.' + 'b'.repeat(58) + '.invalid';
  provider.setEmailClaims({ email, email_verified: true });
  for (const subject of ['member-a', 'member-b']) {
    provider.setSubject(subject);
    const res = await authorize();
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/gyms/theclimb-seongsu/checkin/sticker');
    assert.ok(res.headers.getSetCookie().includes('fixture=session'));
    await assertPrivateEmail(res, email);
  }
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(identities, ['member-a', 'member-b'].map(subject => ({ issuer: provider.issuer, subject })));
  assert.ok(deliveredEmails.length === 2 && deliveredEmails.every(value => value === email));
});

const unavailableEmails: [string, unknown, unknown][] = [
  ['absent flag', sensitive, undefined], ['false flag', sensitive, false], ['string true', sensitive, 'true'],
  ['numeric flag', sensitive, 1], ['missing email', undefined, true], ['null email', null, true],
  ['array email', [sensitive], true], ['empty email', '', true], ['whitespace', '  ', true],
  ['padded email', ' ' + sensitive, true], ['embedded space', 'a b@example.invalid', true],
  ['newline', sensitive + '\n', true], ['control', 'a\0b@example.invalid', true],
  ['partial address', 'local', true], ['empty local part', '@example.invalid', true],
  ['empty domain', 'local@', true], ['multiple at signs', 'a@' + sensitive, true],
  ['extra at sign after a full domain', sensitive + '@other.invalid', true],
  ['empty local segment', 'a..b@example.invalid', true], ['display name', '<' + sensitive + '>', true],
  ['partial domain', 'a@example', true], ['empty domain label', 'a@example..invalid', true],
  ['invalid domain label', 'a@-example.invalid', true], ['long domain label', 'a@' + 'x'.repeat(64) + '.invalid', true],
  ['long local part', 'x'.repeat(65) + '@example.invalid', true],
  ['overlong address', 'a@' + ('x'.repeat(63) + '.').repeat(4) + 'invalid', true],
];
for (const [name, email, email_verified] of unavailableEmails) {
  test('A2: sign-in without a printable email for ' + name, async () => {
    provider.setEmailClaims({ email, email_verified });
    const res = await authorize();
    assert.equal(res.status, 302);
    assert.ok(res.headers.getSetCookie().includes('fixture=session'));
    await assertPrivateEmail(res, typeof email === 'string' && email.includes('@') ? email : sensitive);
    assert.deepEqual(identities, [{ issuer: provider.issuer, subject: 'member-at-provider' }]);
    assert.deepEqual(deliveredEmails, [null]);
  });
}

test('A2: a rejected signature cannot deliver or leak an email, including on retry', async () => {
  provider.setEmailClaims({ email: sensitive, email_verified: true });
  provider.setDefect('signature');
  try {
    const res = await authorize();
    assert.equal(res.status, 400);
    await assertPrivateEmail(res, sensitive);
    assert.deepEqual(diagnostics, [{ outcome: 'invalid', reason: 'validation' }]);
    assert.deepEqual(identities, []);
    assert.deepEqual(deliveredEmails, []);
  } finally { provider.setDefect(''); }
  provider.setEmailClaims({});
  const retry = await authorize();
  assert.equal(retry.status, 302);
  await assertPrivateEmail(retry, sensitive);
  assert.deepEqual(deliveredEmails, [null]);
});

// Exact equality rules out any extra diagnostic field; logs cover what the framework prints by itself.
async function assertFailure(res: Response, status: number, outcome: string, reason: string) {
  assert.equal(res.status, status);
  assert.equal(await res.text(), '');
  assert.deepEqual(diagnostics, [{ outcome, reason }]);
  assert.ok(!inspect(logs, { depth: Infinity }).includes(sensitive));
  assert.deepEqual(identities, []);
}

test('an invalid destination reports only a fixed reason', async () => {
  const res = await fetch(`${base}${route}?next=${encodeURIComponent(sensitive)}`, { redirect: 'manual' });
  await assertFailure(res, 400, 'invalid', 'destination');
});

const oauthError = (error: string) => ({ error, error_description: sensitive });
const exchangeFailures: [string, Fault, number, string, string][] = [
  ['token endpoint drops the connection', { path: '/token', drop: true }, 503, 'unavailable', 'provider_unreachable'],
  ['token endpoint stalls', { path: '/token', hang: true }, 503, 'unavailable', 'provider_unreachable'],
  ['signing key endpoint drops the connection', { path: '/keys', drop: true }, 503, 'unavailable', 'provider_unreachable'],
  ['token endpoint serves an outage page', { path: '/token', status: 503, body: sensitive }, 503, 'unavailable', 'provider_response'],
  // The library reads an OAuth error body only from a 4xx reply.
  ['token endpoint reports it is unavailable', { path: '/token', status: 503, body: oauthError('temporarily_unavailable') }, 503, 'unavailable', 'provider_response'],
  ['token endpoint limits the request rate', { path: '/token', status: 429, body: oauthError('rate_limit_exceeded') }, 503, 'unavailable', 'provider_error'],
  ['token endpoint reports a server error', { path: '/token', status: 400, body: oauthError('server_error') }, 503, 'unavailable', 'provider_error'],
  ['token reply has no tokens', { path: '/token', body: { note: sensitive } }, 503, 'unavailable', 'provider_response'],
  ['token reply is not JSON', { path: '/token', body: sensitive }, 503, 'unavailable', 'provider_response'],
  ['signing key endpoint fails', { path: '/keys', status: 500, body: sensitive }, 503, 'unavailable', 'provider_response'],
  ['signing key set lacks the key', { path: '/keys', body: { keys: [] } }, 503, 'unavailable', 'provider_response'],
  ['provider rejects the code', { path: '/token', status: 400, body: oauthError('invalid_grant') }, 400, 'invalid', 'grant_rejected'],
  ['provider rejects the client credentials', { path: '/token', status: 401, body: oauthError('invalid_client') }, 500, 'error', 'configuration'],
  ['provider returns an unknown error', { path: '/token', status: 400, body: oauthError(sensitive) }, 500, 'error', 'unexpected'],
];

for (const [name, fault, status, outcome, reason] of exchangeFailures) {
  test('classifies the exchange when the ' + name, async () => {
    const config = provider.configure();
    if (fault.hang) config.timeout = 1;
    const { app, url } = await serve({ config });
    provider.setFault(fault);
    try {
      await assertFailure(await authorize(url), status, outcome, reason);
    } finally {
      provider.setFault();
      await app.close();
    }
  });
}

const callbackFailures: [Record<string, string>, number, string, string][] = [
  [{ error: 'server_error' }, 503, 'unavailable', 'provider_error'],
  [{ error: 'temporarily_unavailable' }, 503, 'unavailable', 'provider_error'],
  [{ error: 'invalid_scope' }, 500, 'error', 'configuration'],
  [{ error: sensitive }, 400, 'invalid', 'validation'],
  [{ error: 'access_denied', code: sensitive }, 400, 'invalid', 'validation'],
  [{ id_token: sensitive }, 400, 'invalid', 'validation'],
  [{}, 400, 'invalid', 'validation'],
];

for (const [extra, status, outcome, reason] of callbackFailures) {
  test('classifies a callback carrying ' + (Object.entries(extra).join(' ') || 'no code'), async () => {
    const a = await start();
    const params = new URLSearchParams({ ...extra, state: a.params.searchParams.get('state')!, error_description: sensitive });
    await assertFailure(await callback(params, a.cookie), status, outcome, reason);
  });
}

test('reports a callback without a matching transaction', async () => {
  await assertFailure(await callback(new URLSearchParams({ code: sensitive, state: sensitive })), 400, 'invalid', 'transaction');
});

test('a failure while delivering the identity is a server error that keeps its details private', async () => {
  provider.setEmailClaims({ email: sensitive, email_verified: true });
  const { app, url } = await serve({ verified: async (_, email) => {
    deliveredEmails.push(email);
    throw new Error(sensitive);
  } });
  try {
    await assertFailure(await authorize(url), 500, 'error', 'identity_delivery');
    assert.ok(deliveredEmails.length === 1 && deliveredEmails[0] === sensitive);
  } finally { await app.close(); }
});

test('a home identity delivery failure allows retry without exposing details', async () => {
  const { app, url } = await serve({ verified: async () => { throw new Error(sensitive); } });
  try {
    const res = await authorize(url, '&next=home');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/?error=login_failed');
    assert.deepEqual(diagnostics, [{ outcome: 'error', reason: 'identity_delivery' }]);
    assert.ok(!inspect([logs, await res.text(), [...res.headers]]).includes(sensitive));
  } finally { await app.close(); }
});

test('an unexpected server failure keeps its details private', async () => {
  const { app, url } = await serve({ now: () => { throw new Error(sensitive); } });
  try {
    await assertFailure(await fetch(url + route, { redirect: 'manual' }), 500, 'error', 'unexpected');
  } finally { await app.close(); }
});

async function assertExchangeFailure(config: Configuration, status: number, outcome: string, reason: string) {
  const { app, url } = await serve({ config });
  try {
    await assertFailure(await authorize(url), status, outcome, reason);
  } finally { await app.close(); }
}

test('a refused connection to the provider is unreachable', async () => {
  const closed = createServer();
  await new Promise<void>(done => closed.listen(0, '127.0.0.1', done));
  const address = closed.address();
  assert.ok(address && typeof address === 'object');
  await new Promise(done => closed.close(done));
  const config = provider.configure('http://127.0.0.1:' + address.port + '/token');
  await assertExchangeFailure(config, 503, 'unavailable', 'provider_unreachable');
});

const throwing = (error: unknown): CustomFetch => async () => { throw error; };
const fetchFailed = (code?: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(sensitive), { code }) });

for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT']) {
  test('a transport failing with ' + code + ' is unreachable', async () => {
    const config = provider.configure();
    config[customFetch] = throwing(fetchFailed(code));
    await assertExchangeFailure(config, 503, 'unavailable', 'provider_unreachable');
  });
}

// None of these proves that the network failed.
const localFailures: [string, unknown][] = [
  ['an implementation error', new Error(sensitive)],
  ['a programming type error', new TypeError(sensitive)],
  ['a rejected request without a network code', fetchFailed()],
  ['a local file error', fetchFailed('ENOENT')],
  ['an untrusted certificate', fetchFailed('UNABLE_TO_VERIFY_LEAF_SIGNATURE')],
  ['a network code outside a fetch failure', Object.assign(new Error(sensitive), { code: 'ECONNREFUSED' })],
  ['a local abort', new DOMException(sensitive, 'AbortError')],
  ['a thrown string', sensitive],
];

for (const [name, error] of localFailures) {
  test('a transport raising ' + name + ' is an unexpected server error', async () => {
    const config = provider.configure();
    config[customFetch] = throwing(error);
    await assertExchangeFailure(config, 500, 'error', 'unexpected');
  });
}

test('a transport error while fetching signing keys is an unexpected server error', async () => {
  const config = provider.configure();
  config[customFetch] = async (url, init) => {
    if (url.endsWith('/keys')) throw new Error(sensitive);
    return fetch(url, init as RequestInit);
  };
  await assertExchangeFailure(config, 500, 'error', 'unexpected');
});
