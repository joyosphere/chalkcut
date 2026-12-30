import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const script = 'scripts/harness/session.mjs';
const config = '.codex/hooks.json';
const hooks = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config)).hooks : {};
const fact = '격리 시험 3건 통과', next = '검토 요청', ref = 'docs/status.md';
const read = path => fs.readFileSync(path, 'utf8');
function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), '복구 $ test '));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const root = join(dir, 'repo');
  const env = { PATH: dirname(process.execPath) + ':' + process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', SAMPLE: 'private-value' };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  fs.mkdirSync(join(root, 'scripts/harness'), { recursive: true });
  fs.mkdirSync(join(root, 'docs'));
  fs.copyFileSync(script, join(root, script));
  fs.writeFileSync(join(root, ref), 'base');
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD');
  const note = join(root, '.git/chalkcut-note.json'), state = join(root, '.git/chalkcut-state.json');
  const cli = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', env });
  function hook(event, source = 'resume', cwd = join(root, 'docs')) {
    const input = JSON.stringify({ hook_event_name: event, source, cwd, prompt: 'private-prompt',
      transcript_path: root, last_assistant_message: 'private-message', stop_hook_active: true });
    const command = hooks[event]?.[0].hooks[0].command ?? ':';
    return spawnSync('sh', ['-c', command], { input, cwd, env, encoding: 'utf8' });
  }
  return { dir, root, git, cli, hook, note, state, head };
}

test('수동 저장 후 훅 없이 근거와 다음 행동을 복구한다', t => {
  const { cli, head, note } = fixture(t);
  assert.equal(cli('save', fact, next, ref).status, 0);
  assert.match(cli('show').stdout, /격리 시험 3건 통과/);
  assert.deepEqual(JSON.parse(read(note)), { fact, next, ref, head });
  assert.equal(fs.statSync(note).mode & 0o777, 0o600);
  const old = fs.statSync(note).ino;
  assert.equal(cli('save', fact, '검토 결과 확인', ref).status, 0);
  assert.notEqual(fs.statSync(note).ino, old);
  assert.match(cli('show').stdout, /검토 결과 확인/);
});

test('개인 경로와 비밀값, 대화 형식, 잘못된 포인터를 거부한다', t => {
  const { cli, note } = fixture(t);
  cli('save', fact, next, ref);
  for (const args of [['/home/example', next, ref], [fact, 'token=private-value', ref],
    ['가\n나', next, ref], [fact, next, '../private.md'], [fact, next, 'docs/missing.md']]) {
    const result = cli('save', ...args);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /private|home|example/);
  }
  assert.equal(JSON.parse(read(note)).fact, fact);
});

test('잘못된 이벤트와 손상된 기록을 출력하거나 덮어쓰지 않는다', t => {
  const { root, state, note, hook, cli } = fixture(t);
  for (const input of ['{private', 'null', '{}', '{"hook_event_name":"UserPromptSubmit"}']) {
    const result = spawnSync(process.execPath, [script, 'hook'], { cwd: root, input, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /private/);
  }
  assert.equal(fs.existsSync(state), false);
  fs.writeFileSync(note, '{"fact":"private"}', { mode: 0o600 });
  for (const result of [hook('SessionStart'), cli('show')]) {
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /private/);
  }
  assert.equal(read(note), '{"fact":"private"}');
});

test('압축과 중단, 응답 완료와 종료 때 변경 수만 갱신하고 반복 저장을 피한다', t => {
  const { root, state, note, head, hook, cli, git } = fixture(t);
  cli('save', fact, next, ref);
  fs.writeFileSync(join(root, ref), 'private-diff');
  for (const [i, event] of ['PreCompact', 'Interrupt', 'Stop', 'SessionEnd'].entries()) {
    fs.writeFileSync(join(root, 'private-name' + i), 'private');
    const result = hook(event);
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', '']);
    assert.ok(fs.existsSync(state), event);
    assert.deepEqual(JSON.parse(read(state)), { head, changes: i + 2 });
    assert.equal(fs.statSync(state).mode & 0o777, 0o600);
    const before = fs.statSync(state);
    hook(event);
    assert.equal(fs.statSync(state).mtimeMs, before.mtimeMs);
    assert.deepEqual(JSON.parse(read(note)), { fact, next, ref, head });
  }
  assert.equal(git('diff', '--cached', '--name-only'), '');
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('시작과 재개 시 중단 전 기록을 해당 워크트리에서만 읽는다', t => {
  const { root, dir, git, hook, cli, state } = fixture(t);
  const other = join(dir, '다른 작업');
  git('worktree', 'add', '-q', '--detach', other);
  cli('save', fact, next, ref);
  hook('Interrupt');
  fs.writeFileSync(state + '.partial', 'private');
  for (const source of ['startup', 'resume', 'compact']) {
    const result = hook('SessionStart', source);
    assert.match(result.stdout, /검토 요청/);
    const { hookEventName, additionalContext } = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(hookEventName, 'SessionStart');
    for (const text of [fact, next, ref, git('rev-parse', 'HEAD'), 'docs/README.md', '"changes":0'])
      assert.ok(additionalContext.includes(text), text);
    assert.doesNotMatch(result.stdout, /private|복구 \$ test/);
  }
  const fresh = hook('SessionStart', 'startup', other);
  assert.match(fresh.stdout, /docs\/README.md/);
  assert.doesNotMatch(fresh.stdout, /검토 요청/);
  assert.equal(hook('Stop', '', other).status, 0);
  assert.ok(fs.existsSync(join(git('-C', other, 'rev-parse', '--absolute-git-dir'), 'chalkcut-state.json')));
  assert.equal(git('status', '--porcelain'), '');
});

test('로컬 기록의 링크와 공개 권한, 임의 필드는 복구 문맥에서 제외한다', t => {
  const { note, state, head, cli } = fixture(t);
  assert.equal(cli('show').status, 0);
  fs.writeFileSync(state, JSON.stringify({ head, changes: 0, extra: 'private' }), { mode: 0o600 });
  assert.equal(cli('show').status, 1);
  fs.writeFileSync(state, JSON.stringify({ head, changes: 0 }));
  fs.chmodSync(state, 0o644);
  assert.equal(cli('show').status, 1);
  fs.chmodSync(state, 0o600);
  fs.symlinkSync(state, note);
  assert.equal(cli('save', fact, next, ref).status, 1);
  assert.equal(fs.lstatSync(note).isSymbolicLink(), true);
});

test('원문이 이동해도 저장 당시의 커밋과 경로로 근거를 찾는다', t => {
  const { cli, git, head } = fixture(t);
  assert.equal(cli('save', fact, next, ref).status, 0);
  git('mv', ref, 'docs/changed.md');
  git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'move');
  const restored = cli('show').stdout;
  for (const text of [fact, next, head, ref]) assert.ok(restored.includes(text), text);
});

test('빈 복구 파일을 거부한다', t => {
  const { cli, note } = fixture(t);
  fs.writeFileSync(note, '', { mode: 0o600 });
  assert.equal(cli('show').status, 1);
});

test('훅과 실행 폴더가 다르면 자동 저장하지 않는다', t => {
  const { root, state } = fixture(t);
  const input = JSON.stringify({ hook_event_name: 'Stop', cwd: '/' });
  assert.equal(spawnSync(process.execPath, [script, 'hook'], { cwd: root, input }).status, 1);
  assert.equal(fs.existsSync(state), false);
});

test('외부 Git 디렉터리를 지정해도 다른 작업의 메모를 읽지 않는다', t => {
  const { root, cli } = fixture(t);
  const other = fixture(t);
  other.cli('save', fact, next, ref);
  const env = { PATH: process.env.PATH, GIT_DIR: join(other.root, '.git') };
  const result = spawnSync(process.execPath, [script, 'show'], { cwd: root, env, encoding: 'utf8' });
  assert.doesNotMatch(result.stdout, /검토 요청/);
  assert.equal(result.status, 1);
  assert.equal(cli('show').status, 0);
});

test('훅이 다른 저장소의 실행 파일을 호출하지 않는다', t => {
  const { root } = fixture(t), other = fixture(t);
  fs.writeFileSync(join(other.root, script), "console.log('private')");
  const env = { PATH: dirname(process.execPath) + ':' + process.env.PATH, GIT_DIR: join(other.root, '.git'), GIT_WORK_TREE: other.root };
  const result = spawnSync('sh', ['-c', hooks.Stop[0].hooks[0].command], { cwd: root, env, encoding: 'utf8' });
  assert.doesNotMatch(result.stdout, /private/);
});
