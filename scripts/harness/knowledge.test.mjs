import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, chmodSync, renameSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'knowledge.mjs');
const record = 'firmware/esp32-s3/T17.md', app = 'apps/api/login.ts';
const history = 'docs/history/2026-12-26.md', status = 'docs/status.md', ref = 'apps/api/README.md';
function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'kg1-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' };
  const run = (...args) => spawnSync(args.shift(), args, { cwd, env, encoding: 'utf8' });
  function ok(r) { assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); }
  const git = (...args) => ok(run('git', ...args));
  const cli = (...args) => run(process.execPath, script, ...args);
  const put = (path, text = '계정이 바뀌면 새로 로그인한다.', stage = true) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
    if (stage) git('add', path);
  };
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  put(record); put(app);
  git('commit', '-qm', 'base');
  return { env, cwd, git, cli, put, ok, commit: () => run('git', 'commit', '-qm', 'change') };
}

test('설치한 사본이 작업 폴더 코드에 의존하지 않고 인계 없는 커밋을 막는다', t => {
  const { cli, ok, put, commit } = repo(t);
  ok(cli('install'));
  put('scripts/harness/knowledge.mjs', 'process.exit(0)', false);
  put(app, 'login()');
  const result = commit();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /apps\/api.*git add.*harness.md/s);
  assert.match(ok(cli('status')), /설치됨/);
});

test('설치 전부터 있는 다른 워크트리는 그대로 커밋하고 제거하면 원래 상태로 돌아간다', t => {
  const { cli, git, ok, put, commit } = repo(t);
  git('worktree', 'add', '-q', '--detach', 'other');
  ok(cli('install'));
  put('other/' + app, 'login()', false);
  git('-C', 'other', 'commit', '-qam', 'other');
  ok(cli('remove'));
  assert.match(ok(cli('status')), /미설치/);
  put(app, 'login()');
  ok(commit());
});

test('사용자 훅과 수정한 사본은 설치하거나 제거할 때 덮어쓰지 않는다', t => {
  const { cwd, cli, put } = repo(t);
  const hook = '.git/hooks/pre-commit';
  put(hook, '# custom', false);
  for (const command of ['install', 'remove']) {
    assert.match(cli(command).stderr, /기존 훅/);
    assert.equal(readFileSync(join(cwd, hook), 'utf8'), '# custom');
  }
});

test('별도 훅 경로를 설정했다면 설치하지 않는다', t => {
  const { git, cli } = repo(t);
  git('config', 'core.hooksPath', '.');
  assert.match(cli('install').stderr, /core.hooksPath/);
  assert.equal(git('config', 'core.hooksPath'), '.');
});

test('스테이징한 원문과 날짜 이력, 현재 상태만 인정한다', t => {
  const { cli, ok, put, commit } = repo(t);
  ok(cli('install'));
  put(app, 'login()'); put(ref); put(history); put(status, '# 상태\n');
  put(status, '# 상태\n로그인 시험을 완료했다.', false);
  assert.match(commit().stderr, /docs\/status.md/);
  put(status); put(history, '   \n');
  assert.match(commit().stderr, /날짜 이력/);
  put(history); put(ref, 'TODO'); put('packages/db/README.md');
  assert.match(commit().stderr, /apps\/api.*원문/);
  put(ref);
  ok(commit());
});

test('빈 문서와 제목, 임시 문구, 공백만 바꾼 기존 문장은 근거에서 제외한다', t => {
  const { cli, ok, put, commit, git } = repo(t);
  put(ref); git('commit', '-qm', 'docs');
  ok(cli('install'));
  put(app, 'login()'); put(history); put(status);
  for (const text of ['', '# 작업 내용 정리', 'TODO: 나중에 작성하기', '  계정이 바뀌면 새로 로그인한다.  ']) {
    put(ref, text);
    assert.notEqual(commit().status, 0, text);
  }
});

for (const [path, doc] of [
  ['firmware/esp32-s3/main/main.c', record], ['packages/db/schema.ts', 'packages/db/README.md'],
  ['scripts/harness/checks.mjs', 'docs/harness.md'], ['.github/workflows/check.yml', 'docs/harness.md'],
  ['package.json', 'docs/harness.md'],
]) test(path + ' 변경에는 관련 원문이 필요하다', t => {
  const { cli, ok, put, commit } = repo(t);
  ok(cli('install'));
  put(path); put(history); put(status); put(ref);
  assert.match(commit().stderr, /원문/);
  put(doc, '실행한 결과와 실패 조건을 기록했다.');
  ok(commit());
});

test('시험과 잠금 파일은 통과하고 이동 전 경로와 삭제는 검토한다', t => {
  const { git, cli, ok, put, commit } = repo(t);
  ok(cli('install'));
  for (const p of ['apps/api/test/x.ts', 'apps/web/a.test.ts', 'package-lock.json']) put(p);
  ok(commit());
  git('mv', app, 'note.md');
  assert.match(commit().stderr, /apps\/api/);
  git('mv', 'note.md', app);
  git('rm', app);
  assert.match(commit().stderr, /apps\/api/);
  put(history, '검토 후 변경 없음 [apps/api] TODO');
  assert.notEqual(commit().status, 0);
  put(history, '검토 후 변경 없음 [apps/api] 중복 파일만 삭제해 동작과 운영 상태를 유지한다.');
  ok(commit());
});

for (const text of [null, '', '# T17\n\nTODO']) test('문서만 변경해도 T17 보존 ' + JSON.stringify(text), t => {
  const { cli, ok, put, git, commit } = repo(t);
  ok(cli('install'));
  if (text === null) git('rm', record); else put(record, text);
  assert.match(commit().stderr, /T17/);
});

test('최종 범위는 훅 없이 커밋한 누락을 찾고 분리한 문서를 합산한다', t => {
  const { cli, ok, put, git } = repo(t);
  const base = git('rev-parse', 'HEAD');
  put(app, 'login()'); git('commit', '-qm', 'change');
  put(history); put(status); put(ref);
  assert.match(cli('range', base, 'HEAD').stderr, /apps\/api/);
  git('commit', '-qm', 'handoff');
  ok(cli('range', base, 'HEAD'));
  git('rm', record); git('commit', '-qm', 'lost');
  assert.match(cli('range', base, 'HEAD').stderr, /T17/);
  assert.notEqual(cli('range', base).status, 0);
  assert.notEqual(cli('range', '--cached', 'HEAD').status, 0);
});

test('기본 훅 폴더가 심볼릭 링크면 설치를 거절한다', t => {
  const { cwd, cli } = repo(t);
  renameSync(join(cwd, '.git/hooks'), join(cwd, 'hooks'));
  symlinkSync('../hooks', join(cwd, '.git/hooks'));
  assert.match(cli('install').stderr, /링크/);
});

test('실행 권한을 잃은 훅을 활성 상태로 보고하지 않는다', t => {
  const { cwd, cli, ok } = repo(t);
  ok(cli('install'));
  chmodSync(join(cwd, '.git/hooks/pre-commit'), 0o600);
  assert.match(cli('status').stderr, /실행 권한/);
  assert.match(cli('install').stderr, /실행 권한/);
});

test('여러 영역은 각각 원문이 필요하며 해당 영역 지침도 인정한다', t => {
  const { cli, ok, put } = repo(t);
  put(app, 'login()'); put(ref); put(history); put(status); put('packages/ui/button.ts');
  put('packages/ui/AGENTS.md', 'placeholder');
  assert.match(cli('staged').stderr, /packages\/ui/);
  put('packages/ui/AGENTS.md');
  ok(cli('staged'));
});

test('시각과 작업 번호 뒤에 남긴 임시 문구는 이력이 아니다', t => {
  const { cli, put } = repo(t);
  put(app, 'login()'); put(ref); put(status); put(history, '- 12:00 KST · KG1 · TODO');
  assert.match(cli('staged').stderr, /날짜 이력/);
});

test('훅 폴더가 없는 빈 템플릿에서도 설치와 제거가 가능하다', t => {
  const { cli, ok, cwd } = repo(t);
  renameSync(join(cwd, '.git/hooks'), join(cwd, 'hooks'));
  assert.match(ok(cli('status')), /미설치/);
  ok(cli('install')); ok(cli('remove'));
});

test('세 워크트리 중 두 곳만 등록하고 한 곳씩 해제한다', t => {
  const { cwd, git, cli, ok, put, commit, env } = repo(t);
  for (const name of ['second', 'plain']) git('worktree', 'add', '-q', '--detach', name);
  const second = (...args) => spawnSync(args[0], args.slice(1), { cwd: join(cwd, 'second'), env, encoding: 'utf8' });
  const manage = command => ok(second(process.execPath, script, command));
  ok(cli('install'));
  manage('install');
  assert.match(manage('status'), /설치됨/);
  for (const prefix of ['', 'second/', 'plain/']) {
    put(prefix + app, 'login()', false);
    put(prefix + 'scripts/harness/knowledge.mjs', 'process.exit(0)', false);
  }
  git('-C', 'plain', 'commit', '-qam', 'untouched');
  git('add', app);
  assert.match(commit().stderr, /apps\/api/);
  const attempt = () => second('git', 'commit', '-qam', 'second');
  assert.match(attempt().stderr, /apps\/api/);
  ok(cli('remove'));
  ok(commit());
  assert.match(attempt().stderr, /apps\/api/);
  manage('remove');
  ok(attempt());
  assert.equal(existsSync(join(cwd, '.git/hooks/pre-commit')), false);
});

test('등록 표시나 관리 잠금이 이미 있으면 임의로 덮어쓰지 않는다', t => {
  const { cwd, cli, put } = repo(t);
  const marker = '.git/chalkcut-knowledge.enabled';
  put(marker, 'custom', false);
  assert.match(cli('install').stderr, /등록 표시/);
  assert.equal(readFileSync(join(cwd, marker), 'utf8'), 'custom');
  mkdirSync(join(cwd, '.git/hooks/chalkcut-knowledge.lock'));
  assert.match(cli('install').stderr, /관리 잠금/);
  assert.equal(existsSync(join(cwd, '.git/hooks/pre-commit')), false);
});

for (const [path, doc] of [
  ['apps/checkin/server/a.ts', 'docs/demo-handoff.md'], ['apps/checkin/server/a.ts', 'apps/checkin/server/README.md'],
  ['apps/clip-library/a.ts', 'docs/checkin-code-layout.md'], ['apps/clip-library/a.ts', 'docs/nfc-checkin-plan.md'],
  ['apps/api/a.ts', 'apps/web/AGENTS.md'], ['apps/web/a.ts', 'apps/api/AGENTS.md'],
  ['packages/ui/a.ts', 'docs/design-audit/README.md'],
  ['scripts/harness/session.mjs', 'docs/agent-instructions.md'],
]) test(path + '에서 ' + doc + '을 원문으로 인정한다', t => {
  const { cli, put, ok, commit } = repo(t);
  ok(cli('install'));
  put(path); put(history); put(status); put('packages/db/README.md');
  assert.match(commit().stderr, /원문/);
  put(doc);
  const result = commit();
  assert.equal(result.status, 0, result.stderr);
});

test('검토 사유는 다른 영역의 날짜 이력을 대신하지 않는다', t => {
  const { cli, put, ok } = repo(t);
  const reason = '검토 후 변경 없음 [apps/api] 중복 파일만 삭제해 동작과 운영 상태를 유지한다.';
  put(app, 'login()'); put('packages/db/schema.ts'); put('packages/db/README.md'); put(status); put(history, reason);
  assert.match(cli('staged').stderr, /packages\/db.*날짜 이력/);
  put(history, '- 20:00 KST · KG1 · ' + reason);
  assert.match(cli('staged').stderr, /packages\/db.*날짜 이력/);
  put(history, '- ' + reason + '\n회원 테이블에 색인을 추가했다.');
  ok(cli('staged'));
});

test('목록이 지정한 경로에는 인계 문서를 요구하지 않고 그 밖의 경로는 그대로 검사한다', t => {
  const { cli, ok, put } = repo(t);
  put('scripts/private/run.ts');
  assert.match(cli('staged').stderr, /tools 누락/);
  put('ops/paths.txt', '# 운영 경로\n\nscripts/private/\n  .github/workflows/secret.yml\n', false);
  ok(cli('staged'));
  put('.github/workflows/secret.yml');
  ok(cli('staged'));
  put('scripts/private-other/run.ts');
  assert.match(cli('staged').stderr, /tools 누락/);
});
