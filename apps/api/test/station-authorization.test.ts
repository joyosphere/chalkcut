import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUIDv7 } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { test } from 'node:test';
import { stationAuthorizer } from '../nfc-checkin/station-authorization.js';

const secret = () => randomBytes(32).toString('hex');
const hash = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex');

function station() {
  const token = secret();
  const binding = { stationId: randomUUIDv7(), gymId: randomUUIDv7(), printerId: randomUUIDv7() };
  return { token, binding, entry: { ...binding, tokenHash: hash(token) } };
}

function request(...fields: string[]) {
  const message = new IncomingMessage(new Socket());
  message.headersDistinct.authorization = fields;
  message.headers.authorization = fields[0];
  return message;
}

test('E3A returns only the registered binding despite forged request fields', () => {
  const a = station(), b = station();
  const authorize = stationAuthorizer(() => [a.entry]);
  const input = request(`Bearer ${a.token}`);
  input.url = '/?' + new URLSearchParams(b.binding);
  Object.assign(input.headers, b.binding);
  Object.assign(input, { body: { ...b.binding, staff: true } });
  assert.deepEqual(authorize(input), a.binding);
});

test('E3A requires a single registered Bearer and selects its own station', () => {
  const a = station(), b = station();
  const authorize = stationAuthorizer(() => [a.entry, b.entry]);
  const bearer = `Bearer ${a.token}`;
  const invalid = [[], ['Bearer'], [`Basic ${a.token}`], [bearer, bearer],
    [bearer, `Bearer ${b.token}`], [`${bearer}, ${bearer}`], [`Bearer ${secret()}`]];
  assert.deepEqual(invalid.map(fields => authorize(request(...fields))), invalid.map(() => undefined));
  assert.deepEqual(authorize(request(`Bearer ${b.token}`)), b.binding);
});

test('E3A rejects malformed tokens even when their ASCII hashes are registered', () => {
  const { entry, token, binding } = station();
  const malformed = [token.slice(1), token + '0', 'A' + token.slice(1), 'g' + token.slice(1),
    binding.stationId, token.slice(1) + '０'];
  for (const value of malformed) {
    const authorize = stationAuthorizer(() => [{ ...entry, tokenHash: hash(value) }]);
    assert.equal(authorize(request(`Bearer ${value}`)), undefined);
  }
});

test('E3A applies rotation, revocation and registration on the next request without affecting peers', () => {
  const a = station(), b = station(), replacement = secret();
  let registry = [a.entry, b.entry];
  const authorize = stationAuthorizer(() => registry);
  const check = () => [a.token, replacement, b.token].map(value => authorize(request(`Bearer ${value}`)));
  assert.deepEqual(check(), [a.binding, undefined, b.binding]);
  const rotated = { ...a.entry, tokenHash: hash(replacement) };
  registry = [rotated, b.entry];
  assert.deepEqual(check(), [undefined, a.binding, b.binding]);
  registry = [b.entry];
  assert.deepEqual(check(), [undefined, undefined, b.binding]);
  const c = station();
  registry = [b.entry, c.entry];
  assert.deepEqual(authorize(request(`Bearer ${c.token}`)), c.binding);
});

test('E3A denies ambiguous hashes and multiple credentials for one station', () => {
  const a = station(), b = station();
  for (const conflict of [a.entry, { ...b.entry, tokenHash: a.entry.tokenHash },
    { ...a.entry, tokenHash: b.entry.tokenHash }, { ...b.entry, stationId: a.binding.stationId }]) {
    const authorize = stationAuthorizer(() => [a.entry, conflict]);
    assert.equal(authorize(request(`Bearer ${a.token}`)), undefined);
  }
});

test('E3A rejects invalid digests before verification even after a valid match', () => {
  const a = station(), b = station();
  const digest = a.entry.tokenHash;
  for (const tokenHash of [digest + 'x', digest + 'ff', digest.slice(1), 'A' + digest.slice(1), '']) {
    const authorize = stationAuthorizer(() => [a.entry, { ...b.entry, tokenHash }]);
    assert.equal(authorize(request(`Bearer ${a.token}`)), undefined);
  }
});

test('E3A accepts only standard UUIDv7 station, gym and printer IDs', () => {
  const { entry, binding, token } = station();
  for (const [key, id] of Object.entries(binding)) {
    assert.equal(id[14], '7');
    assert.match(id[19], /[89ab]/);
    for (const bad of [id.slice(0, 14) + '4' + id.slice(15), id.slice(0, 19) + 'c' + id.slice(20),
      id.slice(1), [id], null]) {
      const authorize = stationAuthorizer(() => [{ ...entry, [key]: bad }]);
      assert.equal(authorize(request(`Bearer ${token}`)), undefined);
    }
  }
});

test('E3A fails closed on missing or malformed registry data including extra fields', () => {
  const { entry, token } = station();
  const invalid = [[{ ...entry, token }], [{ ...entry, staff: true }], [Object.create(entry)],
    [{ ...entry, tokenHash: [entry.tokenHash] }], [], undefined, null, {}, [entry, null], [{}]];
  for (const data of invalid) {
    const authorize = stationAuthorizer(() => data);
    assert.equal(authorize(request(`Bearer ${token}`)), undefined);
  }
});

test('E3A denies access when reading the current registry fails after success', () => {
  const { entry, token, binding } = station();
  let available = true;
  const authorize = stationAuthorizer(() => {
    if (!available) throw new Error('configuration unavailable');
    return [entry];
  });
  const input = request(`Bearer ${token}`);
  assert.deepEqual(authorize(input), binding);
  available = false;
  assert.doesNotThrow(() => assert.equal(authorize(input), undefined));
});
