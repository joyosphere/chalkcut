import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { inspect, parseList, textRules } from './guard.mjs';

const script = join(import.meta.dirname, 'guard.mjs');
// 이 파일도 공개되므로 규칙에 걸리는 값은 조각으로 나눠 적는다. 값은 모두 지어낸 것이다.
const allowed = '179107681+joyosphere@users.noreply.github.com';
const digits = '0'.repeat(11) + '1';
const stranger = '<1+octo@users.noreply.' + 'github.com>';
// 공개 이력의 커밋 93d27ee에 GitHub가 붙인 PGP 서명의 자료다. CI는 이력을 모두 받지 않으므로 옮겨 적는다.
const github = [
  'wsFcBAABCAAQBQJrNK8TCRC1aQ7uu5UhlAAAhscQAFXypzMP2rLrU7WzkmdoFZFs',
  'FBG0UfLqdJtRpOOucHFUsC83vJqoN+plG2CjGFNSSqiQjvjKjjAiex5Gk/yZKbuF',
  'Yz6O8Y9gA0Co/Fdv1+EMSS8sAAAbp+sDGv7BIdGyfAzQgmQF1OJkbRRL08+ktERs',
  'v8o8rfco4QfdBDzPjZIyZ1vL0ahdVQLS6QF07wZwHy65Q5/w20BRFqHa1GIDvZeE',
  'QnDJll3X1hcP5eZzJtmGohA91TadyjjKyrwvE3PAgwTqZzcdi21+l4WM5scBgSoI',
  'H0h6UwGsTIPhJuvSIAACsORTX2D2IV2d9zpzzmzHoSOvf5ZtMaJXqavnd85D6hJ9',
  'gstrvGmh4+ZFSffuxrQg2LBEqF2HbZc9A1u0yE3jeQRc9Dx/wpp7LYKrjkozIwtR',
  '1bMzFqyqFgEYOsK+feTXSXLw+VYJP6R9q3FbyDgue1iu03jjSsEzEl6dWp6AqOPg',
  'I7mGmzZfD2p2GmNPsaa4dCuiIKRJBMSXigIWXL77qpwLg58WngZUAipFhTRlv6SF',
  'y1fWRPn/6hWKz8R/qtgDFdRsWeLM8ud4RaPktakBTuUHZiGppHSEVEAiLZmEfzJ/',
  'NoyVh1lWO1o0Ju9Bde5Y4jNyPO9JxpnD8CQj5G8DxImHXBF9ae09pGxzhOR+hhX+',
  'ImRXjjtXIYuUnsB7ci4k',
];
const block = (kind, ...lines) => ['-----BEGIN ' + kind + '-----', ...lines, '-----END ' + kind + '-----'];

test('허용한 이메일 세 개만 작성자와 커미터로 통과한다', () => {
  for (const email of [allowed, 'joyosphere@gmail.com', 'noreply@github.com'])
    assert.deepEqual(inspect({ author: email, committer: email }), []);
  assert.deepEqual(inspect({ author: stranger.slice(1, -1), committer: allowed }), ['작성자 이메일: 허용 밖 이메일']);
  assert.deepEqual(inspect({ author: allowed, committer: 'octo@example.com' }), ['커미터 이메일: 허용 밖 이메일']);
  // 객체 원문에 사람 줄이 없으면 이메일이 허용 밖인 것으로 본다.
  assert.deepEqual(inspect({ raw: 'tree 0\n\nclean\n' }), ['작성자 이메일: 허용 밖 이메일', '커미터 이메일: 허용 밖 이메일']);
});

test('객체 머리말의 사람 줄 전체와 병합한 태그, 그 밖의 머리말을 검사하고 서명 자료는 읽지 않는다', () => {
  const who = ' test <' + allowed + '> 1 +0000';
  const commit = (...extra) => ['tree 0', 'author' + who, 'committer' + who, ...extra, '', 'clean', ''].join('\n');
  const found = (raw) => inspect({ raw }, ['octo-secret']);
  assert.deepEqual(found(commit()), []);
  // 이메일 뒤에 적은 글도 사람 줄이다.
  assert.deepEqual(found(commit().replace('+0000\ncommitter', '+0000 Octo-Secret\ncommitter')), ['작성자 줄: 금지 문자열']);
  // 서명한 태그를 병합하면 태그 객체가 mergetag 머리말에 그대로 들어간다. 그 안의 메시지도 읽는다.
  const merged = ['mergetag object 0', ' type commit', ' tag v1', ' tagger Octo-Secret <octo@example.com> 1 +0000', ' ', ' tagger octo-secret', ' -----BEGIN SSH SIGNATURE-----'];
  assert.deepEqual(found(commit(...merged)), ['병합한 태그 작성자 이메일: 허용 밖 이메일', '병합한 태그 작성자 이름: 금지 문자열', '병합한 태그 메시지: 금지 문자열']);
  // 서명 블록에서도 base64로 적은 서명 자료만 건너뛰고, 그 밖의 머리말은 이어지는 줄까지 읽는다.
  assert.deepEqual(found(commit('gpgsig -----BEGIN SSH SIGNATURE-----', ' octo-secret', ' -----END SSH SIGNATURE-----')), ['커밋 머리말: 금지 문자열']);
  assert.deepEqual(found(commit('encoding octo-secret', 'note x', ' Octo-Secret')), ['커밋 머리말: 금지 문자열', '커밋 머리말: 금지 문자열']);
  assert.deepEqual(found('object 0\ntype commit octo-secret\ntag v1\ntagger' + who + '\n\nclean\n'), ['태그 머리말: 금지 문자열']);
});

test('브랜치 이름은 main과 <type>/<topic> 형식만 통과한다', () => {
  for (const name of ['main', 'feat/x-1']) assert.deepEqual(inspect({ ref: 'refs/heads/' + name }), [], name);
  for (const name of ['Feat/x', 'someone/feature_x', 'x'])
    assert.deepEqual(inspect({ ref: 'refs/heads/' + name }), ['브랜치 이름: 브랜치 이름 규칙'], name);
});

test('AWS 문맥의 12자리 숫자, 다른 소유자의 저장소 주소, 다른 no-reply 주소를 찾는다', () => {
  for (const text of ['arn:aws:iam::' + digits + ':role/x', digits + '.dkr.ecr.ap-northeast-2.amazonaws.com', 'account: ' + digits, digits + ' 계정'])
    assert.deepEqual(textRules(text), ['AWS 계정 번호 모양'], text);
  for (const n of ['123456789012', '999999999999', digits.slice(1), digits + '1'])
    assert.deepEqual(textRules('arn:aws:iam::' + n + ':role/x account ' + n), [], n);
  assert.deepEqual(textRules("id '00000000-0000-0000-0000-" + digits + "' ean " + digits), []);
  for (const at of ['github.com/', 'github.com:', 'ghcr.io/', 'repo:']) {
    assert.deepEqual(textRules(at + 'other' + '/chalkcut:ref:refs/heads/main'), ['다른 소유자의 저장소 주소'], at);
    assert.deepEqual(textRules(at + 'joyosphere/chalkcut:ref:refs/heads/main'), [], at);
  }
  // 숫자가 없는 옛 형식의 no-reply 주소도 찾는다.
  for (const text of [stranger, 'by octo@users.noreply.' + 'github.com']) assert.deepEqual(textRules(text), ['다른 no-reply 주소'], text);
  for (const text of [allowed, '<' + allowed + '>', 'https://chalkcut.ddev.kim/', 'ddev.kim']) assert.deepEqual(textRules(text), [], text);
});

test('빈칸 없는 1MB 줄도 1초 안에 검사한다', () => {
  // 느린 규칙이 시험 전체를 멈추지 않도록 다른 프로세스에서 재고 5초 뒤에 끊는다.
  for (const unit of ['1', '1+a', 'ddev.kim']) {
    const code = `import { textRules } from ${JSON.stringify(script)};
      const line = ${JSON.stringify(unit)}.repeat(2 ** 20 / ${unit.length}), start = performance.now();
      textRules(line, ['dev.k']);
      console.log(performance.now() - start);`;
    const { stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 5000 });
    assert.ok(stdout && Number(stdout) < 1000, unit + ': ' + (stdout.trim() || '5초 넘음') + 'ms');
  }
});

test('검사 코드와 시험 파일은 종류별 규칙에 걸리지 않는다', () => {
  for (const file of [script, import.meta.filename])
    for (const [i, line] of readFileSync(file, 'utf8').split('\n').entries()) assert.deepEqual(textRules(line), [], file + ':' + (i + 1));
});

test('목록의 값은 추가한 줄과 메시지, 브랜치 이름에서 대소문자 구분 없이 거부한다', () => {
  const values = parseList('# 주석\n\nocto-secret\r\n  ' + digits + '  \n');
  assert.deepEqual(values, ['octo-secret', digits]);
  // 줄바꿈이 CR뿐인 목록도 값마다 나눈다.
  assert.deepEqual(parseList('octo-secret\r' + digits + '\r'), values);
  const diff = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1,3 +1,3 @@', ' octo-secret', '-' + digits, '+clean', '+x OCTO-Secret', ''];
  assert.deepEqual(inspect({ diff: diff.join('\n') }, values), ['a.txt:3: 금지 문자열']);
  assert.deepEqual(inspect({ message: 'fix\n\n' + digits }, values), ['커밋 메시지: 금지 문자열']);
  assert.deepEqual(inspect({ ref: 'refs/heads/feat/octo-secret' }, ['Octo-SECRET']), ['브랜치 이름: 금지 문자열']);
  assert.deepEqual(inspect({ ref: 'refs/tags/octo-secret', message: stranger, diff: '+++ b/b.txt\n@@ -0,0 +1 @@\n+' + stranger }, values),
    ['참조 이름: 금지 문자열', '커밋 메시지: 다른 no-reply 주소', 'b.txt:1: 다른 no-reply 주소']);
  // P4: 찾은 자리가 서비스 도메인 안에 완전히 들어갈 때만 허용한다. 도메인보다 긴 값과 도메인에 걸친 값은 거부한다.
  assert.deepEqual(inspect({ message: 'https://chalkcut.ddev.kim ddev.kim' }, ['ddev.kim', 'dev.k', '']), []);
  // 오른쪽으로 도메인을 벗어난 값과, 한 줄에 두 번 나와 한 곳만 도메인 안에 있는 값도 거부한다.
  for (const [message, value] of [['dev.k', 'dev.k'], ['mail octo@ddev.kim', 'octo@ddev.kim'], ['https://chalkcut.ddev.kim', 'chalkcut.ddev'],
    ['https://ddev.kim/x', 'kim/x'], ['ddev.kim dev.k', 'dev.k'], ['dev.k ddev.kim', 'dev.k']])
    assert.deepEqual(inspect({ message }, [value]), ['커밋 메시지: 금지 문자열'], message);
});

test('추가하거나 옮긴 파일의 경로를 검사하고 빈칸이나 따옴표가 든 경로를 실제 이름으로 알린다', () => {
  // Git은 빈칸이 든 경로 뒤에 탭을 붙이고 따옴표가 든 경로를 C 문자열처럼 적는다. 고치거나 지운 파일의 경로는 공개 내용을 늘리지 않는다.
  const diff = ['diff --git a/a b.txt b/a b.txt', 'new file mode 100644', '--- /dev/null', '+++ b/a b.txt\t', '@@ -0,0 +1 @@', '+octo-secret',
    'diff --git "a/q\\"x.txt" "b/q\\"x.txt"', '--- "a/q\\"x.txt"', '+++ "b/q\\"x.txt"', '@@ -1,0 +2 @@', '+octo-secret',
    'diff --git a/c.txt b/Octo-Secret.txt', 'similarity index 100%', 'rename from c.txt', 'rename to Octo-Secret.txt',
    'diff --git a/c.txt b/x/octo-secret.txt', 'similarity index 100%', 'copy from c.txt', 'copy to x/octo-secret.txt',
    'diff --git a/octo-secret/e.txt b/octo-secret/e.txt', 'new file mode 100644', 'index 0000000..e69de29',
    'diff --git a/octo-secret/m.txt b/octo-secret/m.txt', '--- a/octo-secret/m.txt', '+++ b/octo-secret/m.txt', '@@ -1 +1 @@', '-x', '+octo-secret',
    'diff --git a/octo-secret/old.txt b/octo-secret/old.txt', 'deleted file mode 100644', '--- a/octo-secret/old.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-x', ''];
  assert.deepEqual(inspect({ diff: diff.join('\n'), paths: true }, ['octo-secret']),
    ['a b.txt:1: 금지 문자열', 'q"x.txt:2: 금지 문자열', ...Array(3).fill('파일 경로: 금지 문자열'), '경로를 가린 파일:1: 금지 문자열']);
  // 경로 검사를 켜지 않은 호출은 이전처럼 경로를 검사하지도 가리지도 않는다. CI 검사가 그 결과를 받아 스스로 가린다.
  assert.deepEqual(inspect({ diff: diff.join('\n') }, ['octo-secret']),
    ['a b.txt:1: 금지 문자열', 'q"x.txt:2: 금지 문자열', 'octo-secret/m.txt:1: 금지 문자열']);
});

// 시험마다 운영체제 임시 폴더에 자체 설정만 읽는 저장소를 만들고 설치 명령으로 훅을 넣는다.
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), 'guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work');
  const env = { PATH: dirname(process.execPath) + ':' + process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const run = (...args) => spawnSync(args[0], args.slice(1), { cwd, env, encoding: 'utf8' });
  const pass = (result) => {
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const refused = (result, pattern) => {
    assert.notEqual(result.status, 0, '거부하지 않았다');
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /octo-secret|0{11}1/i);
  };
  const git = (...args) => pass(run('git', ...args));
  const put = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
    git('add', path);
  };
  const commit = (message, ...more) => run('git', 'commit', '--allow-empty', '-qm', message, ...more);
  const cli = (...args) => run(process.execPath, script, ...args);
  // 임시 bare 저장소를 원격으로 추가한다.
  const bare = (name) => {
    git('init', '-q', '--bare', '../' + name + '.git');
    git('remote', 'add', name, '../' + name + '.git');
  };
  const push = (...args) => run('git', 'push', '-q', 'origin', ...args);
  mkdirSync(cwd);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', allowed);
  writeFileSync(join(root, 'list.txt'), '# 지어낸 값\nocto-secret\n' + digits + '\n');
  git('config', 'chalkcut.forbiddenFile', join(root, 'list.txt'));
  put('scripts/harness/guard.mjs', readFileSync(script, 'utf8'));
  pass(commit('base'));
  pass(cli('install'));
  return { root, cwd, run, pass, refused, git, put, commit, cli, bare, push };
}

// 버리는 키를 시험의 임시 홈에 만들어 종류마다 실제 서명 자료를 돌려준다. 이 컴퓨터의 키와 서명 설정은 쓰지 않는다.
function signatures({ root, run, pass }) {
  const at = (name) => join(root, name);
  writeFileSync(at('note'), 'clean\n');
  pass(run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', at('key')));
  pass(run('gpg', '--batch', '--quiet', '--passphrase', '', '--quick-gen-key', 'test', 'ed25519', 'sign', '1d'));
  pass(run('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('x.key'), '-out', at('x.pem'), '-subj', '/CN=test', '-days', '1'));
  const armor = (...args) => pass(run(...args)).split('\n').filter((line) => /^[\w+/]+={0,2}$/.test(line));
  const ssh = (name) => armor('sh', '-c', 'ssh-keygen -q -Y sign -n ' + name + ' -f "$0" < "$1"', at('key'), at('note'));
  const cms = (...more) => {
    pass(run('openssl', 'cms', '-sign', '-binary', ...more, '-in', at('note'), '-signer', at('x.pem'), '-inkey', at('x.key'), '-outform', 'DER', '-out', at('x.der')));
    return readFileSync(at('x.der'), 'base64').match(/.{1,64}/g);
  };
  const pgp = armor('gpg', '--batch', '--armor', '--detach-sign', '-o', '-', at('note'));
  pass(run('gpgconf', '--kill', 'all'));
  // 이름 공간이 git이면 SSH 자료의 끝에 =가 붙고 file이면 붙지 않는다. -stream은 길이를 적지 않고 끝을 표시하는 X.509 형식이다.
  return [['SSH SIGNATURE', ssh('git')], ['SSH SIGNATURE', ssh('file')], ['PGP SIGNATURE', pgp], ['PGP SIGNATURE', github], ['PGP MESSAGE', pgp],
    ['SIGNED MESSAGE', cms()], ['SIGNED MESSAGE', cms('-stream')]];
}
// 실제 서명 자료의 둘째 줄에 우연히 들어 있는 값이다.
const chance = (lines) => lines[1].slice(20, 32);

test('설치한 훅이 허용 밖 이메일과 금지 값이 든 커밋을 거부하고 허용한 커밋은 통과시킨다', (t) => {
  const { run, pass, refused, git, put, commit } = repo(t);
  pass(commit('허용한 이메일'));
  refused(commit('author', '--author=octo <octo@example.com>'), /^- 작성자 이메일: 허용 밖 이메일\n(?!- 커미터)/m);
  refused(run('git', '-c', 'user.email=octo@example.com', 'commit', '--allow-empty', '-qm', 'committer', '--author=test <' + allowed + '>'),
    /거부했습니다.*\n- 커미터 이메일: 허용 밖 이메일$/m);
  put('src/a.txt', 'one\nx OCTO-secret\n');
  refused(commit('line'), /^- src\/a\.txt:2: 금지 문자열$/m);
  put('src/a.txt', 'one\n');
  pass(commit('line'));
  refused(commit('note ' + digits), /^- 커밋 메시지: 금지 문자열$/m);
  git('checkout', '-qb', 'feat/octo-secret');
  refused(commit('branch'), /^- 브랜치 이름: 금지 문자열$/m);
  // 속성으로 diff를 끈 텍스트 파일도 읽는다.
  put('.gitattributes', '*.lock -diff\n');
  put('x.lock', 'octo-secret\n');
  refused(commit('attribute'), /^- x\.lock:1: 금지 문자열$/m);
});

test('추가한 파일의 경로와 작성자·커미터의 이름도 커밋과 푸시에서 거부하고 걸린 경로는 출력하지 않는다', (t) => {
  const { run, pass, refused, put, commit, bare, push } = repo(t);
  bare('origin');
  put('Octo-Secret/a.txt', 'x octo-secret\n');
  refused(commit('path'), /^- 파일 경로: 금지 문자열\n- 경로를 가린 파일:1: 금지 문자열$/m);
  refused(commit('author', '--author=Octo-Secret <' + allowed + '>'), /^- 작성자 이름: 금지 문자열$/m);
  refused(run('git', '-c', 'user.name=x ' + digits, 'commit', '--allow-empty', '-qm', 'committer'), /^- 커미터 이름: 금지 문자열$/m);
  pass(commit('skip', '--no-verify', '--author=Octo-Secret <' + allowed + '>'));
  refused(push('main'), /^- 커밋 ([0-9a-f]{7}) 작성자 이름: 금지 문자열\n- 커밋 \1 파일 경로: 금지 문자열\n- 커밋 \1 경로를 가린 파일:1: 금지 문자열$/m);
});

test('서브모듈 표시 설정이 달라도 새 서브모듈 항목의 경로를 커밋과 푸시에서 거부한다', (t) => {
  const { cwd, pass, refused, git, commit, bare, push } = repo(t);
  bare('origin');
  // .gitmodules 없이 중첩된 저장소 폴더를 추가하면 경로만 가진 서브모듈 항목이 된다.
  git('init', '-q', 'Octo-Secret/sub');
  git('-C', 'Octo-Secret/sub', '-c', 'user.name=test', '-c', 'user.email=' + allowed, 'commit', '--allow-empty', '-qm', 'sub');
  git('add', 'Octo-Secret/sub');
  // Git이 그 항목을 한 줄 요약으로 바꾸거나 출력에서 빼는 설정 세 가지와 워크트리의 .gitmodules다.
  const modules = join(cwd, '.gitmodules');
  const cases = [['diff.submodule', 'log'], ['diff.submodule', 'diff'], ['diff.ignoreSubmodules', 'all']]
    .map(([key, value]) => [() => git('config', key, value), () => git('config', '--unset', key)]);
  cases.push([() => writeFileSync(modules, '[submodule "x"]\n\tpath = Octo-Secret/sub\n\tignore = all\n'), () => rmSync(modules)]);
  const each = (attempt, pattern) => {
    for (const [set, unset] of cases) {
      set();
      refused(attempt(), pattern);
      unset();
    }
  };
  each(() => commit('sub'), /^- 파일 경로: 금지 문자열$/m);
  pass(commit('sub', '--no-verify'));
  each(() => push('main'), /^- 커밋 [0-9a-f]{7} 파일 경로: 금지 문자열$/m);
});

test('지운 줄과 바뀌지 않은 줄은 금지 값이 있어도 거부하지 않는다', (t) => {
  const { run, pass, refused, put, commit } = repo(t);
  put('b.txt', 'keep octo-secret\ndrop octo-secret\nend\n');
  pass(commit('seed', '--no-verify'));
  put('b.txt', 'keep octo-secret\nnew\nend\n');
  // git commit -v가 가위 줄과 안내 두 줄 아래에 붙이는 diff는 커밋 메시지가 아니다. 편집기 대신 첫 줄에 제목을 쓴다.
  pass(run('git', '-c', 'core.editor=sed -i.bak 1s/^/tidy/', 'commit', '-qv'));
  // 가위 줄 모양만 있고 Git의 안내 두 줄이 없으면 그 아래도 커밋 메시지로 남는다.
  refused(commit('tidy\n# ------------------------ >8 ------------------------\nocto-secret'), /^- 커밋 메시지: 금지 문자열$/m);
});

test('목록 설정이 없거나 읽을 수 없으면 거부하고 none이면 종류별 규칙만 검사한다', (t) => {
  const { root, pass, refused, git, commit } = repo(t);
  // 값이 하나도 없는 목록과 UTF-8이 아닌 파일은 설정이 없을 때처럼 거부한다.
  for (const text of ['# 값 없음\n', Buffer.from('octo-secret\n', 'utf16le'), Buffer.from([0xbf, 0xc1, 0xc5, 0xe4, 0x0a])]) {
    writeFileSync(join(root, 'list.txt'), text);
    refused(commit('unusable'), /값을 읽지 못해.*\n.*git config chalkcut\.forbiddenFile none/);
  }
  git('config', '--unset', 'chalkcut.forbiddenFile');
  refused(commit('unset'), /git config chalkcut\.forbiddenFile/);
  git('config', 'chalkcut.forbiddenFile', join(root, 'missing.txt'));
  refused(commit('missing'), /값을 읽지 못해.*\n.*git config chalkcut\.forbiddenFile none/);
  git('config', 'chalkcut.forbiddenFile', 'none');
  pass(commit('octo-secret'));
  refused(commit('arn:aws:iam::' + digits + ':role/x'), /^- 커밋 메시지: AWS 계정 번호 모양$/m);
});

test('체크아웃한 커밋에 검사 코드가 없으면 commit-msg 훅은 경고만 하고 pre-push 훅은 거부한다', (t) => {
  const { refused, git, commit, bare, push } = repo(t);
  git('rm', '-q', 'scripts/harness/guard.mjs');
  const result = commit('without', '--author=octo <octo@example.com>');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^경고: .*guard\.mjs.*\n$/);
  // 푸시는 되돌릴 수 없으므로 검사 없이 올리려면 직접 --no-verify를 붙이게 한다.
  bare('origin');
  refused(push('main'), /guard\.mjs가 없어 푸시를 거부합니다.*git push --no-verify/);
});

test('import.meta.main이 없는 Node.js로 실행해도 검사한다', (t) => {
  const { refused, put, commit } = repo(t);
  // 22.18과 24.2보다 오래된 Node.js에서는 import.meta.main이 undefined다.
  put('scripts/harness/guard.mjs', readFileSync(script, 'utf8').replaceAll('import.meta.main', 'undefined'));
  refused(commit('old', '--author=octo <octo@example.com>'), /^- 작성자 이메일: 허용 밖 이메일$/m);
});

test('pre-push 훅이 훅 없이 만든 커밋과 규칙 밖 브랜치 이름을 거부하고 삭제는 통과시킨다', (t) => {
  const { run, pass, refused, git, put, commit, bare, push } = repo(t);
  bare('origin');
  pass(push('main'));
  put('c.txt', 'clean\n');
  pass(commit('clean'));
  // 빈칸이 든 로컬 참조 표현으로도 푸시한다.
  pass(push('HEAD@{0 seconds ago}:refs/heads/feat/x-2'));
  // Git은 앞 8000바이트에 NUL이 없는 파일을 텍스트로 diff한다. 그 뒤에 오는 파일의 줄도 검사해야 한다.
  put('a-big.txt', 'x'.repeat(9000) + '\0\n');
  put('d.txt', 'one\nocto-secret\n');
  pass(commit('skip ' + digits, '--no-verify', '--author=octo <octo@example.com>'));
  refused(push('main'), /^- 커밋 ([0-9a-f]{7}) 작성자 이메일: 허용 밖 이메일\n- 커밋 \1 커밋 메시지: 금지 문자열\n- 커밋 \1 d\.txt:2: 금지 문자열$/m);
  // 푸시는 대체 참조를 따르지 않고 원래 객체를 보내므로 검사도 원래 객체를 읽는다.
  git('replace', 'HEAD', 'HEAD~1');
  refused(push('main'), /^- 커밋 [0-9a-f]{7} d\.txt:2: 금지 문자열$/m);
  git('replace', '-d', 'HEAD');
  refused(push('HEAD~1:refs/heads/someone/feature_x'), /^- 브랜치 이름: 브랜치 이름 규칙$/m);
  pass(push('HEAD~1:refs/heads/feat/x-1', 'HEAD~1:refs/tags/v1'));
  pass(run('git', 'push', '-q', '--no-verify', 'origin', 'HEAD~1:refs/heads/Old_Name'));
  pass(push(':refs/heads/Old_Name'));
  assert.deepEqual(git('ls-remote', '--refs', 'origin').split('\n').map((line) => line.split('\t')[1]),
    ['refs/heads/feat/x-1', 'refs/heads/feat/x-2', 'refs/heads/main', 'refs/tags/v1']);
  assert.equal(git('rev-parse', 'origin/main'), git('rev-parse', 'HEAD~2'));
});

test('pre-push 훅은 추적 브랜치가 아니라 원격이 알려 준 해시로 이미 올라간 커밋을 판단한다', (t) => {
  const { run, pass, refused, git, put, commit, bare, push } = repo(t);
  for (const name of ['origin', 'backup']) {
    bare(name);
    pass(run('git', 'push', '-q', name, 'main'));
  }
  put('d.txt', 'octo-secret\n');
  pass(commit('leak', '--no-verify'));
  pass(commit('clean'));
  const leak = /^- 커밋 [0-9a-f]{7} d\.txt:1: 금지 문자열$/m;
  // 다른 원격에만 올린 커밋은 이 원격에 새 커밋이고, 새 커밋은 가장 최근 것만이 아니라 모두 검사한다.
  pass(run('git', 'push', '-q', '--no-verify', 'backup', 'main'));
  refused(push('main'), leak);
  // 주소를 바꾸거나 pushurl을 둔 원격의 추적 브랜치는 실제로 받는 저장소의 상태가 아니다.
  git('remote', 'set-url', '--push', 'backup', '../origin.git');
  refused(run('git', 'push', '-q', 'backup', 'main'), leak);
  git('remote', 'set-url', 'backup', '../origin.git');
  refused(run('git', 'push', '-q', 'backup', 'main'), leak);
  // 원격이 알려 준 해시의 커밋까지는 다시 검사하지 않는다. 새 참조는 알려 준 해시가 없어 이력 전체를 검사한다.
  pass(run('git', 'push', '-q', '--no-verify', 'origin', 'main'));
  pass(commit('next'));
  pass(push('main'));
  refused(push('main:refs/heads/feat/x-1'), leak);
  // 원격이 알려 준 해시가 로컬에 없는 커밋이면 건너뛸 수 있는 커밋을 알 수 없으므로 이력 전체를 검사한다.
  const there = ['--git-dir=../origin.git', '-c', 'user.name=test', '-c', 'user.email=' + allowed];
  git(...there, 'update-ref', 'refs/heads/feat/x-2', git(...there, 'commit-tree', '-m', 'ahead', '4b825dc642cb6eb9a060e54bf8d69288fbee4904'));
  refused(push('-f', 'main:refs/heads/feat/x-2'), leak);
});

test('pre-push 훅이 커미터 이메일과 병합 커밋, NUL 뒤의 메시지, 서명한 커밋을 읽는다', (t) => {
  const { root, cwd, run, pass, refused, git, put, commit, bare, push } = repo(t);
  bare('origin');
  pass(run('git', '-c', 'user.email=octo@example.com', 'commit', '--allow-empty', '--no-verify', '-qm', 'committer', '--author=test <' + allowed + '>'));
  refused(push('main'), /^- 커밋 [0-9a-f]{7} 커미터 이메일: 허용 밖 이메일$/m);
  git('reset', '-q', '--hard', 'HEAD~1');
  // 병합 커밋이 직접 추가한 줄은 첫 부모와 비교해야 파일마다 제자리에서 찾는다.
  for (const path of ['c.txt', 'e.txt']) put(path, 'one\n');
  pass(commit('files'));
  git('checkout', '-qb', 'feat/side');
  pass(commit('side'));
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '--no-commit', 'feat/side');
  put('c.txt', 'one\nocto-secret\n');
  put('e.txt', 'octo-secret\none\n');
  pass(commit('merge', '--no-verify'));
  refused(push('main'), /^- 커밋 ([0-9a-f]{7}) c\.txt:2: 금지 문자열\n- 커밋 \1 e\.txt:1: 금지 문자열$/m);
  git('reset', '-q', '--hard', 'HEAD~1');
  // %B는 NUL에서 끊긴다. Git이 만들지 않는 객체여서 검사 없이 써 넣는다.
  const ident = ' test <' + allowed + '> 1 +0000\n';
  writeFileSync(join(cwd, 'raw'), 'tree ' + git('rev-parse', 'HEAD^{tree}') + '\nauthor' + ident + 'committer' + ident
    + 'mergetag object 0\n type commit\n tag v1\n tagger test <octo@example.com> 1 +0000\n \n note\n\nclean\0octo-secret\n');
  refused(push(git('hash-object', '-t', 'commit', '-w', '--literally', 'raw') + ':refs/heads/feat/nul'),
    /^- 커밋 ([0-9a-f]{7}) 병합한 태그 작성자 이메일: 허용 밖 이메일\n- 커밋 \1 커밋 메시지: 금지 문자열$/m);
  // log.showSignature 설정이 있어도 서명한 커밋의 이메일을 그대로 읽고 서명 검증 출력을 섞지 않는다.
  pass(run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(root, 'key')));
  git('config', 'log.showSignature', 'true');
  pass(run('git', '-c', 'gpg.format=ssh', '-c', 'user.signingkey=' + join(root, 'key.pub'), 'commit', '--allow-empty', '-S', '-qm', 'signed'));
  const signed = push('main');
  assert.deepEqual([signed.status, signed.stderr], [0, '']);
});

test('서명한 태그를 병합한 커밋은 태그의 이름이나 메시지, 작성자에 금지 값이 있으면 푸시를 거부하고 없으면 통과시킨다', async (t) => {
  const { root, run, pass, refused, git, commit, bare, push } = repo(t);
  bare('origin');
  pass(run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(root, 'key')));
  git('checkout', '-qb', 'feat/side');
  pass(commit('side'));
  git('checkout', '-q', 'main');
  // 병합 메시지를 따로 주면 태그의 내용은 병합 커밋의 mergetag 머리말에만 남는다. 태그는 푸시하지 않는다.
  const merged = (name, message, user = 'test') => {
    git('-c', 'gpg.format=ssh', '-c', 'user.signingkey=' + join(root, 'key.pub'), '-c', 'user.name=' + user, 'tag', '-s', name, '-m', message, 'feat/side');
    git('merge', '-q', '--no-ff', '-m', 'merged', name);
    assert.match(git('cat-file', 'commit', 'HEAD'), /^mergetag object /m);
    const result = push('-f', 'main');
    git('reset', '-q', '--hard', 'HEAD~1');
    return result;
  };
  const only = (place) => new RegExp('거부했습니다.*\\n- 커밋 [0-9a-f]{7} 병합한 태그 ' + place + ': 금지 문자열$(?!\\n- )', 'm');
  for (const [name, place, ...tag] of [
    ['메시지', '메시지', 'v1', 'note OCTO-secret'],
    ['이름', '이름', 'Octo-Secret', 'clean'],
    ['작성자', '작성자 이름', 'v2', 'clean', 'Octo-Secret'],
    // Git은 마지막 서명 시작 줄부터 서명으로 본다. 메시지 중간에 적은 서명 모양의 글은 서명이 아니다.
    ['메시지 중간의 서명 모양 글', '메시지: AWS 계정 번호 모양\\n- 커밋 [0-9a-f]{7} 병합한 태그 메시지', 'v3', 'note\n-----BEGIN SSH SIGNATURE-----\n' + digits + '\n-----END SSH SIGNATURE-----\nmore'],
  ])
    await t.test('거부: ' + name, () => refused(merged(...tag), only(place)));
  pass(merged('v4', 'note\n-----BEGIN SSH SIGNATURE-----\nclean'));
});

test('pre-push 훅이 커밋 머리말의 이름과 이어지는 줄, 병합한 태그 전체를 읽고 서명 자료만 건너뛴다', async (t) => {
  const at = repo(t);
  const { root, cwd, pass, refused, git, bare, push } = at;
  bare('origin');
  const ident = ' test <' + allowed + '> 1 +0000';
  const start = ['tree ' + git('rev-parse', 'HEAD^{tree}'), 'author' + ident, 'committer' + ident];
  // Git 명령이 만들지 않는 머리말도 푸시할 수 있으므로 커밋 객체를 직접 쓴다.
  const sent = (lines) => {
    writeFileSync(join(cwd, 'raw'), [...start, ...lines, '', 'clean', ''].join('\n'));
    return push('-f', git('hash-object', '-t', 'commit', '-w', '--literally', 'raw') + ':refs/heads/feat/raw');
  };
  // 목록에 있는 값이 우연히 들어간 실제 서명 자료다.
  const [[kind, data]] = signatures(at);
  writeFileSync(join(root, 'list.txt'), chance(data) + '\n', { flag: 'a' });
  const ssh = (...lines) => block(kind, ...lines);
  const header = (name, lines) => [name + ' ' + lines.join('\n ')];
  const tag = (...lines) => header('mergetag', ['object 0', 'type commit', 'tag v1', 'tagger' + ident, ...lines]);
  for (const [name, lines] of [
    ['mergetag의 서명 자료', tag('', 'note', ...ssh(...data))],
    ['gpgsig의 서명 자료', header('gpgsig', [...ssh('', ...data), ''])],
    ['gpgsig-sha256의 서명 자료', header('gpgsig-sha256', ssh(...data))],
  ])
    await t.test('통과: ' + name, () => pass(sent(lines)));
  for (const [name, place, lines] of [
    ['둘째 tagger 줄', '병합한 태그 작성자 이메일: 허용 밖 이메일', tag('tagger x <octo@example.com> 1 +0000', '', 'note', ...ssh(...data))],
    ['tagger의 이어지는 줄', '병합한 태그 작성자 줄: 금지 문자열', tag(' octo-secret', '', 'note', ...ssh(...data))],
    ['tag의 이어지는 줄', '병합한 태그 이름: 금지 문자열', tag('tag v1', ' octo-secret', '', 'note', ...ssh(...data))],
    ['병합한 태그의 머리말', '병합한 태그 머리말: 금지 문자열', tag('note octo-secret', '', 'note', ...ssh(...data))],
    ['committer의 이어지는 줄', '커미터 줄: 금지 문자열', [' octo-secret']],
    ['머리말의 이름', '커밋 머리말: 금지 문자열', ['octo-secret x']],
    // 서명 머리말과 앞부분만 같은 이름에는 예외가 없다.
    ['gpgsigx', '커밋 머리말: 금지 문자열', header('gpgsigx', ssh(...data))],
    ['mergetagx', '커밋 머리말: 금지 문자열', header('mergetagx', ['object 0', '', ...ssh(...data)])],
    // 서명 블록의 설명 줄과 블록 뒤의 글, 끝나지 않거나 끝 줄의 종류가 다른 블록과 메시지 중간의 블록은 서명 자료가 아니다.
    ['서명 블록의 설명 줄', '커밋 머리말: 금지 문자열', header('gpgsig', ssh('Comment: octo-secret', '', ...data))],
    ['서명 블록 뒤의 글', '커밋 머리말: 금지 문자열', header('gpgsig', [...ssh(...data), 'octo-secret'])],
    ['끝나지 않은 서명 블록', '병합한 태그 메시지: 금지 문자열', tag('', '-----BEGIN SSH SIGNATURE-----', ...data)],
    ['끝 줄의 종류가 다른 서명 블록', '병합한 태그 메시지: 금지 문자열', tag('', ...ssh(...data).slice(0, -1), '-----END PGP SIGNATURE-----')],
    ['글이 이어지는 서명 블록', '병합한 태그 메시지: 금지 문자열', tag('', ...ssh(...data), 'more')],
  ])
    await t.test('거부: ' + name, () => refused(sent(lines), new RegExp('거부했습니다.*\\n- 커밋 [0-9a-f]{7} ' + place + '$(?!\\n- )', 'm')));
});

test('서명 블록의 자료가 그 종류의 서명일 때만 건너뛰고 서명일 수 없으면 읽는다', async (t) => {
  const at = repo(t);
  const real = signatures(at);
  const who = ' test <' + allowed + '> 1 +0000';
  // 같은 블록을 커밋의 서명 머리말과, 병합한 태그의 메시지 끝에 넣는다.
  const found = (lines, value) => [
    ...inspect({ raw: ['tree 0', 'author' + who, 'committer' + who, 'gpgsig ' + lines.join('\n '), '', 'clean', ''].join('\n') }, [value]),
    ...inspect({ raw: ['object 0', 'type commit', 'tag v1', 'tagger' + who, '', 'note', ...lines, ''].join('\n'), merged: true }, [value]),
  ];
  const rules = (...names) => ['커밋 머리말: ', '병합한 태그 메시지: '].flatMap((place) => names.map((name) => place + name));
  const [both, number] = [rules('금지 문자열'), rules('AWS 계정 번호 모양', '금지 문자열')];
  for (const [i, [kind, data]] of real.entries()) {
    const name = kind + ' ' + (i + 1);
    await t.test('건너뜀: ' + name, () => {
      assert.ok(data.length > 1 && data[1].length > 32);
      assert.deepEqual(found(block(kind, '', ...data, '=AAAA'), chance(data)), []);
    });
    for (const [what, lines] of [
      ['계정 번호 하나', [digits]],
      ['서명의 첫 글자와 계정 번호', [data[0].slice(0, 8) + digits]],
      ['실제 서명 뒤에 붙인 계정 번호', [...data, digits]],
    ])
      await t.test('읽음: ' + name + ', ' + what, () => assert.deepEqual(found(block(kind, '', ...lines), digits), number));
    // 다른 종류의 서명 자료는 이 종류의 서명이 아니다.
    const other = kind === 'SSH SIGNATURE' ? 'PGP SIGNATURE' : 'SSH SIGNATURE';
    await t.test('읽음: ' + other + '에 넣은 ' + name, () => assert.deepEqual(found(block(other, ...data), chance(data)), both));
  }
  // 길이가 맞아도 종류를 나타내는 표지가 다르면 서명이 아니다. 인증서도 X.509 서명처럼 SEQUENCE 하나로 되어 있다.
  const [[, [first, ...rest]]] = real;
  const certificate = readFileSync(join(at.root, 'x.pem'), 'utf8').split('\n').slice(1, -2);
  for (const [name, kind, lines] of [
    ['표지가 다른 SSH 자료', 'SSH SIGNATURE', [first.replace('U1NI', 'U1NJ'), ...rest]],
    ['버전이 다른 SSH 자료', 'SSH SIGNATURE', [first.replace('AAAAAQ', 'AAAAAg'), ...rest]],
    ['X.509 인증서', 'SIGNED MESSAGE', certificate],
    ['SEQUENCE가 아닌 X.509 자료', 'SIGNED MESSAGE', real[5][1].map((line, i) => (i ? line : line.replace('MI', 'MY')))],
  ])
    await t.test('읽음: ' + name, () => assert.deepEqual(found(block(kind, ...lines), chance(lines)), both));
  // PGP 서명 패킷은 도구마다 길이를 다른 형식으로 적고, 서명한 사람이 여럿이면 이어진다.
  const body = Buffer.from(github.join(''), 'base64').subarray(3);
  for (const [name, expected, ...parts] of [
    ['옛 형식의 두 바이트 길이', [], [0x89, 2, 0x1c], body],
    ['옛 형식의 네 바이트 길이', [], [0x8a, 0, 0, 2, 0x1c], body],
    ['새 형식의 한 바이트 길이', [], [0xc2, 191], body.subarray(0, 191)],
    ['새 형식의 네 바이트 길이', [], [0xc2, 255, 0, 0, 2, 0x1c], body],
    ['이어진 서명 두 개', [], [0x89, 2, 0x1c], body, [0xc2, 0xc1, 0x5c], body],
    // 끝을 적지 않은 길이와 나눠 적은 길이는 서명 패킷에 쓸 수 없고, 0xa3으로 시작하는 압축 패킷은 서명이 아니다.
    ['옛 형식의 정하지 않은 길이', both, [0x8b], body],
    ['새 형식의 부분 길이', both, [0xc2, 0xe0, 0], Buffer.alloc(8384, body)],
    ['압축 패킷', both, [0xa3], body],
    ['서명 뒤의 압축 패킷', both, [0x89, 2, 0x1c], body, [0xa3], body],
    // 패킷의 첫 바이트는 서명의 버전이고 3부터 6까지 있다.
    ...[2, 3, 6, 7].map((version) => ['버전 ' + version, version % 5 === 2 ? both : [], [0x89, 2, 0x1c, version], body.subarray(1)]),
  ])
    await t.test((expected.length ? '읽음: ' : '건너뜀: ') + name, () => {
      const data = Buffer.concat(parts.map((part) => Buffer.from(part))).toString('base64').match(/.{1,64}/g);
      assert.deepEqual(found(block('PGP SIGNATURE', '', ...data), chance(data)), expected);
    });
  // SSH 서명에는 공개 키와 이름 공간이 있어야 하고 해시는 두 가지뿐이다.
  for (const [name, expected, ...parts] of [
    ['해시가 sha256인', [], body, 'git', '', 'sha256', body],
    ['해시가 sha512인', [], body, 'git', '', 'sha512', body],
    ['해시가 다른', both, body, 'git', '', 'sha1', body],
    ['공개 키가 빈', both, '', 'git', '', 'sha512', body],
    ['이름 공간이 빈', both, body, '', '', 'sha512', body],
  ])
    await t.test((expected.length ? '읽음: ' : '건너뜀: ') + name + ' SSH 자료', () => {
      const fields = parts.flatMap((part) => [Buffer.from([0, 0, part.length >> 8, part.length & 255]), Buffer.from(part)]);
      const data = Buffer.concat([Buffer.from('SSHSIG\0\0\0\x01'), ...fields]).toString('base64').match(/.{1,70}/g);
      assert.deepEqual(found(block('SSH SIGNATURE', ...data), chance(data)), expected);
    });
  // 본문을 그대로 두고 서명한 PGP 글에서 서명은 끝에 있는 블록뿐이다. 그 앞의 본문은 언제나 읽는다.
  const clear = (text, ...data) => ['-----BEGIN PGP SIGNED MESSAGE-----', 'Hash: SHA512', '', text, ...block('PGP SIGNATURE', '', ...data)];
  assert.deepEqual(found(clear('clean', ...github), chance(github)), []);
  assert.deepEqual(found(clear(digits, ...github), digits), both);
  assert.deepEqual(found(clear('clean', digits), digits), number);
  // 서명 블록이 이어지면 마지막 블록만 서명이다. 두 블록의 자료를 이어도 PGP 서명의 구조가 되지만 앞 블록은 읽는다.
  const [, , [, pgp]] = real;
  assert.deepEqual(found([...block('PGP SIGNATURE', '', ...github), ...block('PGP SIGNATURE', '', ...pgp)], chance(github)), both);
});

test('서명이 아닌 자료를 넣은 블록에서는 계정이라는 말이 없는 12자리 숫자도 찾는다', () => {
  const who = ' test <' + allowed + '> 1 +0000';
  // 금지 값 목록이 없는 CI처럼 종류별 규칙만으로 커밋 메시지와 태그 메시지, 병합한 태그의 메시지를 읽는다.
  const found = (...lines) => {
    const raw = ['object 0', 'type commit', 'tag v1', 'tagger' + who, '', ...lines, ''].join('\n');
    return [{ message: lines.join('\n') }, { raw }, { raw, merged: true }].flatMap((input) => inspect(input));
  };
  const hits = ['커밋', '태그', '병합한 태그'].map((place) => place + ' 메시지: AWS 계정 번호 모양');
  const signed = block('PGP SIGNATURE', '', ...github, '=aKKM');
  for (const [name, ...lines] of [
    ['글자를 덧붙인 번호', ...block('SSH SIGNATURE', 'U1NI' + digits + 'AAAA')],
    ['글이 이어지는 블록', ...block('PGP SIGNATURE', '', digits), 'more'],
    ['끝나지 않은 블록', '-----BEGIN SIGNED MESSAGE-----', digits],
    ['실제 서명 앞의 블록', ...block('SSH SIGNATURE', digits), ...signed],
    ['실제 서명 뒤에 한 줄로 적은 번호', ...signed, digits],
  ])
    assert.deepEqual(found('note', ...lines), hits, name);
  // 첫 시작 줄보다 앞에 적은 바코드와 예시 번호, 더 긴 숫자는 계정 번호로 보지 않는다. 서명의 구조를 갖춘 자료에 든 숫자는 우연인지 알 수 없어 찾지 않는다.
  for (const [name, ...lines] of [
    ['서명의 구조를 갖춘 자료', ...block('PGP SIGNATURE', 'iQAPBAAA' + digits + 'AAAA')],
    ['실제 서명과 그 앞의 바코드', 'ean', digits, ...signed],
    ...['123456789012', '999999999999', digits + '1'].map((data) => [data, ...block('SSH SIGNATURE', data)]),
  ])
    assert.deepEqual(found('note', ...lines), [], name);
});

test('서명 모양의 블록에 계정 번호만 넣은 태그를 병합하면 훅과 CI 검사가 거부하고 실제 키로 서명한 태그는 통과시킨다', async (t) => {
  const at = repo(t);
  const { root, run, pass, refused, git, commit, bare, push } = at;
  bare('origin');
  signatures(at);
  const base = git('rev-parse', 'HEAD');
  for (const side of ['one', 'two']) {
    git('checkout', '-qb', 'feat/' + side, 'main');
    pass(commit(side));
  }
  git('checkout', '-q', 'main');
  const fake = (name, side, kind, data) => git('tag', '-a', name, '-m', ['note', '', ...block(kind, '', data)].join('\n'), 'feat/' + side);
  const real = (name, side, ...config) => git(...config.flatMap((value) => ['-c', value]), 'tag', '-s', name, '-m', 'note', 'feat/' + side);
  const ssh = ['gpg.format=ssh', 'user.signingkey=' + join(root, 'key.pub')];
  const merge = (count, ...names) => {
    git('reset', '-q', '--hard', base);
    git('merge', '-q', '--no-ff', '-m', 'merged', ...names);
    assert.equal(git('cat-file', 'commit', 'HEAD').match(/^mergetag object /gm)?.length, count);
  };
  const ci = () => {
    writeFileSync(join(root, 'event.json'), JSON.stringify({ ref: 'refs/heads/main', before: base, after: git('rev-parse', 'HEAD'), repository: { default_branch: 'main' } }));
    return run('env', 'GITHUB_EVENT_PATH=' + join(root, 'event.json'), process.execPath, join(import.meta.dirname, 'exposure.mjs'));
  };
  // CI에는 금지 값 목록이 없으므로 종류별 규칙에만 걸린다.
  const only = (...rules) => new RegExp('\\n- 커밋 [0-9a-f]{7} ' + rules.map((rule) => '병합한 태그 메시지: ' + rule).join('\\n- 커밋 [0-9a-f]{7} ') + '$(?!\\n- )', 'm');
  const checks = [['훅', () => push('-f', 'main'), only('AWS 계정 번호 모양', '금지 문자열')], ['CI 검사', ci, only('AWS 계정 번호 모양')]];
  for (const [i, kind] of ['SSH SIGNATURE', 'PGP SIGNATURE', 'PGP MESSAGE', 'SIGNED MESSAGE'].entries()) {
    fake('fake' + i, 'one', kind, digits);
    merge(1, 'fake' + i);
    for (const [name, check, pattern] of checks) await t.test('거부: ' + name + ', ' + kind, () => refused(check(), pattern));
  }
  real('first', 'one', ...ssh);
  fake('second', 'two', 'SSH SIGNATURE', digits);
  merge(2, 'first', 'second');
  assert.match(git('cat-file', 'commit', 'HEAD'), /^ tag first$[\s\S]*^ tag second$/m);
  for (const [name, check, pattern] of checks)
    await t.test('거부: ' + name + ', 태그 두 개를 병합한 커밋의 둘째 mergetag', () => refused(check(), pattern));
  for (const [name, ...config] of [['ssh', ...ssh], ['gpg', 'user.signingkey=test']])
    await t.test('통과: ' + name + '로 서명한 태그', () => {
      real(name, 'one', ...config);
      pass(run('gpgconf', '--kill', 'all'));
      pass(push(name));
      // 병합한 커밋에서는 목록의 값이 서명 자료에 우연히 들어 있어도 푸시할 수 있다.
      const data = git('cat-file', 'tag', name).split('\n').filter((line) => /^[\w+/]{64,}$/.test(line));
      writeFileSync(join(root, 'list.txt'), chance(data) + '\n', { flag: 'a' });
      merge(1, name);
      pass(push('-f', 'main'));
      pass(ci());
    });
});

test('문맥 줄을 합치고 빈 문맥 줄의 빈칸을 없애는 Git 설정에서도 실제 줄 번호를 알린다', (t) => {
  const { pass, refused, git, put, commit, bare, push } = repo(t);
  bare('origin');
  put('a.txt', 'one\n\n\nfour\nfive\nsix\nseven\neight\n');
  pass(commit('seed'));
  git('config', 'diff.interHunkContext', '9');
  git('config', 'diff.suppressBlankEmpty', 'true');
  put('a.txt', 'ONE\n\n\nfour\nfive\nsix\nseven\nocto-secret\n');
  refused(commit('line'), /^- a\.txt:8: 금지 문자열$/m);
  pass(commit('line', '--no-verify'));
  refused(push('main'), /^- 커밋 [0-9a-f]{7} a\.txt:8: 금지 문자열$/m);
});

test('pre-push 훅이 주석 태그의 작성자와 이름, 메시지를 검사하고 커밋이 아닌 객체를 가리키는 참조를 거부한다', (t) => {
  const { pass, refused, git, bare, push } = repo(t);
  bare('origin');
  git('-c', 'user.email=octo@example.com', '-c', 'user.name=Octo-Secret', 'tag', '-a', 'inner', '-m', 'note ' + digits);
  // 태그를 가리키는 태그는 안쪽 태그까지 따라가고, 참조 이름과 다른 태그 이름도 객체에 남으므로 검사한다.
  git('tag', '-a', 'octo-secret', '-m', 'clean', 'inner');
  refused(push('octo-secret:refs/tags/v1'), /^- 태그 [0-9a-f]{7} 태그 이름: 금지 문자열\n- 태그 ([0-9a-f]{7}) 태그 작성자 이메일: 허용 밖 이메일\n- 태그 \1 태그 작성자 이름: 금지 문자열\n- 태그 \1 태그 메시지: 금지 문자열$/m);
  git('tag', '-a', 'v2', '-m', 'clean');
  pass(push('v2'));
  git('tag', 'blob', git('rev-parse', 'HEAD:scripts/harness/guard.mjs'));
  git('tag', '-a', 'tree', '-m', 'clean', 'HEAD^{tree}');
  for (const name of ['blob', 'tree']) refused(push(name), /^- 참조 대상: 커밋이 아닌 객체$/m);
});

test('설치는 이미 있는 훅과 core.hooksPath를 건드리지 않고 제거는 자기가 쓴 파일만 지운다', (t) => {
  const { cwd, pass, refused, git, cli } = repo(t);
  const hooks = join(cwd, '.git/hooks');
  assert.equal(pass(cli('status')), '설치됨');
  // 실행 권한이 없는 훅은 Git이 실행하지 않는다.
  chmodSync(join(hooks, 'pre-push'), 0o644);
  assert.equal(pass(cli('status')), '미설치');
  chmodSync(join(hooks, 'pre-push'), 0o755);
  refused(cli('install'), /^이미 있는 훅을 보존합니다: commit-msg, pre-push\n$/);
  pass(cli('remove'));
  assert.equal(pass(cli('status')), '미설치');
  assert.deepEqual(readdirSync(hooks).filter((name) => !name.endsWith('.sample')), []);
  writeFileSync(join(hooks, 'pre-push'), '# custom\n');
  refused(cli('install'), /^이미 있는 훅을 보존합니다: pre-push\n$/);
  assert.ok(!existsSync(join(hooks, 'commit-msg')));
  pass(cli('remove'));
  assert.equal(readFileSync(join(hooks, 'pre-push'), 'utf8'), '# custom\n');
  assert.equal(pass(cli('status')), '미설치');
  rmSync(join(hooks, 'pre-push'));
  git('config', 'core.hooksPath', 'elsewhere');
  refused(cli('install'), /core\.hooksPath/);
  assert.ok(!existsSync(join(cwd, 'elsewhere')));
});
