import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path/posix';
import { test } from 'node:test';

const read = path => readFileSync(path, 'utf8');
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0'));
const guide = 'docs/README.md';
const paths = [...tracked].filter(p => /^docs\/history\/.*\.md$/.test(p));
const ledger = paths.filter(p => /^docs\/history\/\d{4}-\d\d-\d\d/.test(p));

test('새 체크아웃에서 진입 문서와 상대 링크를 Git만으로 찾는다', () => {
  assert.ok(read('AGENTS.md').includes('](' + guide + ')'));
  const reached = new Set(['AGENTS.md', guide]);
  for (const file of reached) {
    for (const [, href] of read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:/.test(href)) continue;
      const target = join(dirname(file), href);
      assert.ok(tracked.has(target) || [...tracked].some(p => p.startsWith(target + '/')), file + ': ' + href);
      if (target.startsWith('docs/') && target.endsWith('.md') && !target.startsWith('docs/design-audit/')) reached.add(target);
    }
  }
  for (const p of ['docs/status.md', 'docs/open-issues.md', 'docs/agent-instructions.md', ...paths]) assert.ok(reached.has(p), p);
});

test('상태에서 최신 날짜 이력으로 이동하고 판단 근거와 미결 사항을 찾는다', () => {
  assert.ok(ledger.length);
  assert.ok(read('docs/status.md').includes('](' + ledger.sort().at(-1).slice(5) + ')'));
  for (const p of ledger) assert.ok(read('docs/history/README.md').includes('](' + p.slice('docs/history/'.length) + ')'), p);
  for (const p of ledger) for (const section of ['변경', '검증', '남은 일']) assert.ok(read(p).includes('## ' + section), p + ': ' + section);
});

test('인계 경로에 로컬 전용 주소나 AWS 인증 자료를 남기지 않는다', () => {
  for (const p of [guide, 'docs/status.md', 'docs/development.md', 'docs/open-issues.md', ...paths]) {
    assert.doesNotMatch(read(p), /file:\/\/|\/(?:Users|home)\/|arn:aws:|(?:AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN .*PRIVATE KEY-----/, p);
  }
});

test('각 앱과 패키지, 워크플로에 읽을 문서가 연결된다', () => {
  const routes = read(guide).split('\n').filter(line => line.startsWith('|'));
  const modules = new Set(['.github/workflows']);
  for (const file of tracked) {
    const dir = file.match(/^(?:apps|packages)\/[^/]+(?=\/)/);
    if (dir) modules.add(dir[0]);
  }
  const mapped = new Set();
  for (const row of routes) {
    const [, area, source, checks] = row.split('|');
    for (const [, dir] of area.matchAll(/`([^`]+)`/g)) {
      assert.ok(modules.has(dir), '없는 경로: ' + dir);
      assert.ok(!mapped.has(dir), '중복 경로: ' + dir);
      assert.ok(source.includes('](') && checks.includes(']('), '원문 또는 검사 누락: ' + dir);
      mapped.add(dir);
    }
  }
  assert.deepEqual(mapped, modules);
});
