import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { boundaries, checks, violations } from './checks.mjs';
import { isOps, opsPaths } from './ops-paths.mjs';

test('제품 소스가 다른 앱 내부나 역방향 경계를 넘지 않는다', () => assert.deepEqual(boundaries(), []));
test('정적·동적 import와 재수출을 검사하고 공개 계약만 허용한다', () => {
  assert.equal(
    violations(
      'apps/web/src/a.ts',
      `
    import type { X } from '../../api/private';
    export * from '../../checkin/src/hidden';
    import('@chalkcut/clip-library/server/secret');
    import '@chalkcut/clip-library/server/member-clips';
  `,
    ).length,
    3,
  );
  assert.equal(
    violations(
      'apps/web/src/x.ts',
      "import x = require('../../api/checkin.js'); import('../../api/private');",
    ).length,
    2,
  );
  assert.equal(
    violations('packages/ui/src/x.ts', "import '@chalkcut/clip-library/server/member-clips'").length,
    1,
  );
});
test('여러 경로의 검사를 합치고 미등록 경로를 숨기지 않는다', () => {
  const list = checks(['apps/api/checkin.ts', 'packages/db/schema.ts', 'apps/web/src/main.ts', 'unknown']);
  assert.equal(list.filter((x) => x === 'npm test -w @chalkcut/api').length, 1);
  assert.ok(list.includes('npm run test:ui'));
  assert.ok(list.some((x) => x.includes('unknown')));
  assert.deepEqual(checks(['docs/status.md']), ['node --test scripts/docs.test.mjs']);
});
test('계산한 모듈 경로는 수동 검토 대상으로 알린다', () => {
  const warnings = [];
  violations('apps/web/src/a.ts', 'import(file);require(name)', (msg) => warnings.push(msg));
  assert.equal(warnings.length, 2);
});

test('추적 표의 요구사항 ID가 원문과 회귀 검사에 모두 있다', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (path) => readFileSync('docs/' + path, 'utf8');
  const ids = new Set();
  for (const row of read('harness.md')
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1)) {
    const id = row.split('|')[1].trim();
    assert.ok(id && !ids.has(id), row);
    ids.add(id);
    const paths = [...row.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
    assert.equal(paths.length, 2, row);
    assert.ok(read(paths[0]).includes('- ' + id + '.') || read(paths[0]).includes('- ' + id + ':'), id);
    assert.ok(read(paths[1]).includes(id + ':'), id);
  }
  assert.ok(ids.size > 0);
});

test('목록의 디렉터리 항목은 그 디렉터리와 아래 경로만, 파일 항목은 같은 경로만 가리킨다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chalkcut-list-'));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, 'paths.txt'), '# 설명\n\nprivate/tools/\n  ci/secret.yml  \n#private/hidden/\n');
  const list = opsPaths(join(dir, 'paths.txt'));
  assert.deepEqual(list, ['private/tools/', 'ci/secret.yml']);
  for (const path of ['private/tools/run.ts', 'private/tools/a/b.json', 'private/tools', 'ci/secret.yml'])
    assert.equal(isOps(path, list), true, path);
  for (const path of ['private/tools-other/x', 'private/x.ts', 'x/private/tools/run.ts', 'private/hidden/x', 'ci/secret.yml.bak', 'ci/secret'])
    assert.equal(isOps(path, list), false, path);
});

test('목록 파일이 없는 사본에서는 어떤 경로도 목록에 없다', () => {
  const list = opsPaths(join(tmpdir(), 'chalkcut-no-list', 'paths.txt'));
  assert.deepEqual(list, []);
  assert.equal(isOps('private/tools/run.ts', list), false);
  assert.throws(() => opsPaths(tmpdir()), { code: 'EISDIR' });
});

test('목록이 지정한 경로에는 공용 검사 대신 운영 문서 안내 한 줄만 낸다', () => {
  const docs = 'node --test scripts/docs.test.mjs';
  const note = (path) => '참조: 운영 자료 ' + path + '. ops/paths.txt 머리말이 안내하는 운영 문서의 검사를 따른다';
  assert.deepEqual(checks(['private/tools/run.ts', 'ci/secret.yml'], ['private/tools/', 'ci/secret.yml']), [
    docs,
    note('private/tools/run.ts'),
    note('ci/secret.yml'),
  ]);
  for (const entry of opsPaths()) {
    const path = entry.endsWith('/') ? entry + 'run.ts' : entry;
    assert.deepEqual(checks([path]), [docs, note(path)], path);
  }
});

test('목록에 없는 워크플로 파일에는 actionlint와 하네스 검사를 낸다', () => {
  assert.deepEqual(checks(['.github/workflows/build.yml'], ['ci/secret.yml']), [
    'node --test scripts/docs.test.mjs',
    'node --test scripts/harness/*.test.mjs',
    'actionlint',
  ]);
});
