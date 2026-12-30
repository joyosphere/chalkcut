import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path/posix';
import { test } from 'node:test';
import { parse } from 'yaml';
import { isOps, opsPaths } from './ops-paths.mjs';

const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
const files = pattern => tracked.filter(path => pattern.test(path));
// README에 적은 버전만 현재 지정값으로 본다. docs의 이력과 펌웨어 T17.md는 당시 실행한 버전의 기록이다.
const readmes = files(/^(?!docs\/|\.agents\/).*README\.md$/);
const found = (paths, pattern) => paths.flatMap(path =>
  [...read(path).matchAll(pattern)].map((match, i) => [`${path}#${i + 1}`, match[1]]));
const { volta, packageManager } = json('package.json');

function agree(expected, ...groups) {
  for (const group of groups) assert.ok(group.length);
  const places = groups.flat();
  assert.deepEqual(Object.fromEntries(places), Object.fromEntries(places.map(([place]) => [place, expected])));
}

test('Node.js 버전을 적은 모든 곳이 루트 Volta 고정과 같다', () => {
  assert.match(volta?.node ?? '', /^\d+\.\d+\.\d+$/, '루트 package.json에 volta.node가 없다');
  const setups = files(/^\.github\/workflows\/.*\.ya?ml$/).flatMap(path =>
    Object.entries(parse(read(path)).jobs).flatMap(([job, { steps = [] }]) =>
      steps.filter(step => step.uses?.startsWith('actions/setup-node@')).map((step, i) => {
        const file = step.with?.['node-version-file'];
        return [`${path} ${job}#${i + 1}`, file ? json(file).engines.node : step.with?.['node-version']];
      })));
  agree(volta.node,
    [['apps/api/package.json engines', json('apps/api/package.json').engines.node]],
    found(files(/(^|\/)Dockerfile$/), /^FROM node:([^\s-]+)/gm),
    setups,
    found(readmes, /\b(?:Node(?:\.js)? |node:)(\d+\.\d+\.\d+)/g),
  );
});

test('npm 버전을 적은 모든 곳이 같고 Volta는 Node.js에 포함된 npm을 쓴다', () => {
  assert.equal(volta?.npm, undefined,
    'volta.npm을 지운다. Volta가 따로 받은 npm은 SIGTERM을 전달하지 않아 npm test의 E8-2 종료 검사가 멈춘다');
  const version = packageManager.replace(/^npm@/, '');
  assert.match(version, /^\d+\.\d+\.\d+$/);
  agree(version, found(readmes, /\bnpm (\d+\.\d+\.\d+)/g));
});

// Volta는 가장 가까운 package.json만 읽는다. 목록이 지정한 경로는 이 규칙 밖에서 버전을 따로 관리한다.
test('하위 package.json이 루트 Volta 고정을 그대로 이어받는다', () => {
  const list = opsPaths();
  const nested = files(/.+\/package\.json$/).filter(path => !isOps(path, list));
  assert.ok(nested.length);
  for (const path of nested) {
    const { extends: root, ...own } = json(path).volta ?? {};
    assert.equal(join(dirname(path), root ?? ''), 'package.json', path);
    assert.deepEqual(own, {}, path);
  }
});
