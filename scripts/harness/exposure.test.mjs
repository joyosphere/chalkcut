import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const script = join(import.meta.dirname, 'exposure.mjs');
// 이 파일도 공개되므로 규칙에 걸리는 값은 조각으로 나눠 적는다. 값은 모두 지어낸 것이다.
const allowed = '179107681+joyosphere@users.noreply.github.com';
const stranger = 'octo-example@example.com';
const arn = 'arn:aws:iam::' + '111122223333:role/x';
const address = 'https://github.com/' + 'octo-example/chalkcut';
const zero = '0'.repeat(40);

// 시험마다 운영체제 임시 폴더에 사용자 설정을 읽지 않는 저장소와 이벤트 파일을 만든다.
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), 'exposure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work');
  const file = join(root, 'event.json');
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const run = (command, args, more) => spawnSync(command, args, { cwd, env: { ...env, ...more }, encoding: 'utf8' });
  const git = (...args) => {
    const result = run('git', args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  // 파일을 쓰고 커밋한 뒤 SHA를 돌려준다.
  const commit = (message, files = {}, { author = allowed, committer = allowed } = {}) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=' + committer, 'commit', '--allow-empty', '-qm', message, '--author=t <' + author + '>');
    return git('rev-parse', 'HEAD');
  };
  const check = (event) => {
    writeFileSync(file, typeof event === 'string' ? event : JSON.stringify(event));
    return run(process.execPath, [script], { GITHUB_EVENT_PATH: file });
  };
  const pull = (base, head, { ref = 'feat/x-1', title = 'feat: x', body = null } = {}) =>
    check({ pull_request: { base: { sha: base }, head: { sha: head, ref }, title, body } });
  const push = (before, after, ref = 'refs/heads/main') => check({ ref, before, after, repository: { default_branch: 'main' } });
  mkdirSync(cwd);
  git('init', '-q', '-b', 'main');
  return { cwd, run, git, commit, check, pull, push };
}

const clean = (result, count) => {
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '노출 검사: 커밋 ' + count + '개에서 걸린 곳이 없습니다.\n');
  assert.equal(result.status, 0);
};
const hits = (result, expected) => {
  assert.deepEqual(result.stderr.split('\n').filter((line) => line.startsWith('- ')), expected.map((line) => '- ' + line));
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /octo-example|111122223333/);
};
const short = (sha) => '커밋 ' + sha.slice(0, 7) + ' ';

test('PR의 커밋과 브랜치 이름, 제목, 본문에서 걸린 곳과 규칙을 모두 알리고 값은 출력하지 않는다', (t) => {
  const { commit, pull } = repo(t);
  const base = commit('base');
  const author = commit('author', {}, { author: stranger });
  const committer = commit('committer', {}, { committer: stranger });
  const message = commit('fix: x\n\n' + arn);
  const head = commit('line', { 'src/메모.txt': 'one\n' + address + '\n' });
  hits(pull(base, head, { ref: 'foo', title: 'x ' + arn, body: 'one\r\n' + address }), [
    '브랜치 이름: 브랜치 이름 규칙',
    'PR 제목: AWS 계정 번호 모양',
    'PR 본문: 다른 소유자의 저장소 주소',
    short(author) + '작성자 이메일: 허용 밖 이메일',
    short(committer) + '커미터 이메일: 허용 밖 이메일',
    short(message) + '커밋 메시지: AWS 계정 번호 모양',
    short(head) + 'src/메모.txt:2: 다른 소유자의 저장소 주소',
  ]);
});

test('허용한 이메일과 브랜치 이름, 예시 번호, 자기 주소만 있는 PR은 통과한다', (t) => {
  const { commit, pull } = repo(t);
  const text = 'account 123456789012 arn:aws:iam::999999999999:role/x https://github.com/joyosphere/chalkcut chalkcut.ddev.kim';
  const base = commit('base');
  commit(text, { 'a.txt': text }, { author: 'joyosphere@gmail.com', committer: 'noreply@github.com' });
  const head = commit('two');
  clean(pull(base, head, { title: text, body: text }), 2);
  clean(pull(base, head, { ref: 'main' }), 2);
});

test('PR이 추가한 커밋만 모두 검사하고 기준 브랜치의 커밋과 지운 줄은 검사하지 않는다', (t) => {
  const { git, commit, pull } = repo(t);
  const base = commit(arn, { 'old.txt': address + '\nkeep ' + address + '\n' }, { author: stranger });
  git('checkout', '-qb', 'feat/x-1');
  commit('one', { 'old.txt': 'keep ' + address + '\n' });
  clean(pull(base, git('rev-parse', 'HEAD')), 1);
  const second = commit('two', { 'b.txt': arn });
  hits(pull(base, commit('three')), [short(second) + 'b.txt:1: AWS 계정 번호 모양']);
});

test('기준 브랜치를 합친 커밋에서는 합치면서 새로 쓴 줄만 검사한다', (t) => {
  const { cwd, git, commit, pull } = repo(t);
  const identity = ['-c', 'user.name=t', '-c', 'user.email=' + allowed];
  commit('base', { 'a.txt': 'one\n' });
  git('checkout', '-qb', 'feat/x-1');
  commit('branch', { 'a.txt': 'two\n' });
  git('checkout', '-q', 'main');
  const base = commit('main', { 'a.txt': 'three\n', 'old.txt': address + '\n' });
  git('checkout', '-q', 'feat/x-1');
  git(...identity, 'merge', '-q', '-X', 'ours', '-m', 'merge', 'main');
  clean(pull(base, git('rev-parse', 'HEAD')), 2);
  writeFileSync(join(cwd, 'a.txt'), 'two\n' + arn + '\n');
  git(...identity, 'commit', '-qa', '--amend', '-m', 'merge');
  const head = git('rev-parse', 'HEAD');
  hits(pull(base, head), [short(head) + 'a.txt:2: AWS 계정 번호 모양']);
});

test('서명한 태그를 병합한 커밋에서는 mergetag에 든 태그의 작성자 이메일과 이름, 메시지를 검사한다', async (t) => {
  const { run, git, commit, pull } = repo(t);
  const key = run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', '../key']);
  assert.equal(key.status, 0, key.stderr);
  const base = commit('base');
  git('checkout', '-qb', 'side');
  commit('side');
  const identity = (email) => ['-c', 'user.name=t', '-c', 'user.email=' + email];
  const number = '계' + '정-111122223333';
  for (const [label, name, message, email, ...expected] of [
    ['거부: 작성자 이메일', 'v1', 'clean', stranger, '병합한 태그 작성자 이메일: 허용 밖 이메일'],
    ['거부: 메시지', 'v2', 'note\n\n' + number, allowed, '병합한 태그 메시지: AWS 계정 번호 모양'],
    ['거부: 이름', number, 'clean', allowed, '병합한 태그 이름: AWS 계정 번호 모양'],
    ['통과: 정상 태그', 'v3', 'clean', allowed],
  ])
    await t.test(label, () => {
      git(...identity(email), '-c', 'gpg.format=ssh', '-c', 'user.signingkey=../key.pub', 'tag', '-s', name, '-m', message, 'side');
      git('checkout', '-q', '-B', 'feat/x-1', base);
      // 병합 메시지를 따로 주면 태그의 내용은 mergetag 머리말에만 남는다.
      git(...identity(allowed), 'merge', '-q', '--no-ff', '-m', 'merged', name);
      const head = git('rev-parse', 'HEAD');
      if (expected.length) hits(pull(base, head), expected.map((hit) => short(head) + hit));
      else clean(pull(base, head), 2);
    });
});

test('속성으로 diff를 끈 파일과 NUL이 든 파일 뒤의 줄도 검사한다', (t) => {
  const { commit, pull } = repo(t);
  const base = commit('base', { '.gitattributes': '*.lock -diff\n' });
  const head = commit('one', { 'a.txt': 'x\0\n', 'x.lock': arn });
  hits(pull(base, head), [short(head) + 'x.lock:1: AWS 계정 번호 모양']);
});

test('추가한 줄이나 메시지를 끝까지 읽을 수 없는 커밋은 통과시키지 않는다', (t) => {
  const { cwd, git, commit, pull } = repo(t);
  const base = commit('base');
  const [one, two] = [commit('one'), commit('two')];
  commit('three', { 'a.txt': arn });
  const tree = git('rev-parse', 'HEAD^{tree}');
  const identity = 't <' + allowed + '> 0 +0000';
  // Git 명령이 만들지 않는 커밋도 푸시할 수 있으므로 커밋 객체를 직접 쓴다.
  const write = (tree, parents, message) => {
    const lines = ['tree ' + tree, ...parents.map((sha) => 'parent ' + sha), 'author ' + identity, 'committer ' + identity, '', message];
    writeFileSync(join(cwd, '../commit'), lines.join('\n'));
    return git('hash-object', '-t', 'commit', '-w', '--literally', '../commit');
  };
  const octopus = write(tree, [base, one, two], 'merge');
  hits(pull(base, octopus), [short(octopus) + '병합 커밋: 부모가 셋 이상이라 추가한 줄을 검사할 수 없음']);
  const hidden = write(git('rev-parse', base + '^{tree}'), [base], 'fix\0' + arn);
  hits(pull(base, hidden), [short(hidden) + '커밋 메시지: NUL 문자가 있어 끝까지 검사할 수 없음']);
});

test('규칙에 걸리는 파일 경로는 출력하지 않는다', (t) => {
  const { commit, pull } = repo(t);
  const base = commit('base');
  const head = commit('one', { ['src/acc' + 'ount-111122223333.txt']: arn });
  hits(pull(base, head), [short(head) + '(규칙에 걸리는 경로):1: AWS 계정 번호 모양']);
});

test('main에 푸시한 before..after의 커밋을 모두 검사한다', (t) => {
  const { commit, push } = repo(t);
  const before = commit(arn);
  const first = commit('one');
  const middle = commit('two', { 'a.txt': address });
  const after = commit('three');
  clean(push(before, first), 1);
  hits(push(before, after), [short(middle) + 'a.txt:1: 다른 소유자의 저장소 주소']);
});

test('before가 0이면 새 브랜치는 기본 브랜치에 없는 커밋을, 기본 브랜치는 이력 전체를 검사한다', (t) => {
  const { git, commit, push } = repo(t);
  const root = commit(arn);
  git('update-ref', 'refs/remotes/origin/main', root);
  const next = commit('two');
  clean(push(zero, next, 'refs/heads/feat/x-1'), 1);
  hits(push(zero, next), [short(root) + '커밋 메시지: AWS 계정 번호 모양']);
});

test('제목과 본문, 브랜치 이름의 셸 문법은 실행하지 않고 글로만 읽는다', (t) => {
  const { cwd, commit, pull } = repo(t);
  const base = commit('base');
  const head = commit('one');
  const shell = '"; touch pwned; echo "$(touch pwned)`touch pwned`';
  clean(pull(base, head, { title: shell, body: shell }), 1);
  hits(pull(base, head, { ref: 'feat/$(touch${IFS}pwned)', title: shell + arn }), ['브랜치 이름: 브랜치 이름 규칙', 'PR 제목: AWS 계정 번호 모양']);
  assert.deepEqual(readdirSync(cwd), ['.git']);
});

test('이벤트 파일이나 커밋 범위를 읽지 못하면 이유를 알리고 실패한다', (t) => {
  const { cwd, run, commit, check, pull, push } = repo(t);
  const head = commit('one');
  const failed = (result, pattern) => {
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /octo-example|\n +at /);
    assert.equal(result.status, 1);
  };
  const event = /^노출 검사: 이벤트 파일에서 PR이나 푸시의 값을 읽지 못했습니다\.$/m;
  failed(run(process.execPath, [script]), event);
  failed(run(process.execPath, [script], { GITHUB_EVENT_PATH: join(cwd, 'missing.json') }), event);
  for (const text of ['', 'octo-example', 'null', '{}', '{"pull_request":{}}']) failed(check(text), event);
  failed(pull(head, head, { title: null }), event);
  failed(pull('--output=pwned', head), event);
  failed(push('1'.repeat(40), head), /^노출 검사: 커밋 범위를 읽지 못했습니다\./m);
});

test('워크플로는 PR과 main 푸시에서 전체 이력을 받아 두 검사를 실행하고 외부 글을 셸에 넣지 않는다', () => {
  const read = (name) => parse(readFileSync(join(import.meta.dirname, '../../.github/workflows', name), 'utf8'));
  const { on, permissions, jobs } = read('exposure.yml');
  // edited가 없으면 PR을 연 뒤에 고친 제목과 본문을 검사하지 않는다.
  assert.deepEqual(on, { pull_request: { types: ['opened', 'synchronize', 'reopened', 'edited'] }, push: { branches: ['main'] } });
  assert.deepEqual(permissions, { contents: 'read' });
  const [job, ...others] = Object.values(jobs);
  assert.deepEqual([others, job['runs-on'], job.permissions, job.if], [[], 'ubuntu-latest', undefined, undefined]);
  const [checkout, node, ...runs] = job.steps;
  const pinned = read('api-tests.yml').jobs.api.steps.flatMap((step) => step.uses ?? []);
  assert.deepEqual([checkout.uses, node.uses], pinned);
  assert.deepEqual(checkout.with, { 'fetch-depth': 0, 'persist-credentials': false });
  assert.equal(node.with['package-manager-cache'], false);
  assert.deepEqual(runs.map((step) => [step.if, step.run.trim().split('\n').at(-1)]), [
    [undefined, 'node scripts/harness/exposure.mjs'],
    ['always()', 'node --test scripts/harness/workflows.test.mjs'],
  ]);
  for (const step of runs) assert.doesNotMatch(step.run, /\$\{\{/);
});
