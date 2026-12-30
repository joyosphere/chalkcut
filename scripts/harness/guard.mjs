import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

// 공개 저장소에서 허용하는 커밋 작성자와 커미터 이메일이다.
export const EMAILS = ['179107681+joyosphere@users.noreply.github.com', 'joyosphere@gmail.com', 'noreply@github.com'];

// 종류별 규칙은 비밀 값 없이 모양만 보므로 CI가 같은 함수를 문자열로 호출한다.
// UUID와 바코드, 해시에도 12자리 숫자가 있어 계정 번호는 ARN, ECR 주소, account나 계정이라는 말 옆에서만 찾는다.
// 서명 모양의 블록에 넣었지만 서명이 아닌 자료에는 바코드나 해시를 적을 일이 없으므로, 네 번째 값의 모양으로 말 없이 적은 번호도 찾는다.
const N = '(?<!\\d)(\\d{12})(?!\\d)';
const KINDS = [
  ['AWS 계정 번호 모양', new RegExp(`arn:aws[\\w-]*:[\\w-]*:[\\w-]*:${N}|${N}\\.dkr\\.ecr\\.|(?:account|계정)\\D{0,20}${N}|${N}\\D{0,20}(?:account|계정)`, 'gi'),
    (m) => !['123456789012', '999999999999'].includes(m.slice(1).find(Boolean)), new RegExp(N, 'g')],
  ['다른 소유자의 저장소 주소', /(?:github\.com[/:]|ghcr\.io\/|repo:)([\w.-]+)\/chalkcut(?![\w-])/gi, (m) => m[1].toLowerCase() !== 'joyosphere'],
  // 숫자가 없는 옛 형식도 찾는다. 주소의 첫 글자에서만 찾기 시작하므로 빈칸 없는 긴 줄에도 줄 길이에 비례하는 시간만 쓴다.
  ['다른 no-reply 주소', /(?<![\w.+[\]-])[\w.+[\]-]+@users\.noreply\.github\.com/gi, (m) => !EMAILS.includes(m[0].toLowerCase())],
];
// 금지 값은 대소문자 구분 없이 부분 문자열로 찾는다. 찾은 자리가 서비스 도메인 ddev.kim 안에 완전히 들어갈 때만 허용한다(P4).
export function textRules(text, values = [], block = '') {
  const found = KINDS.filter(([, shape, bad, inBlock]) => [...text.matchAll(shape), ...(inBlock ? block.matchAll(inBlock) : [])].some(bad)).map(([name]) => name);
  const plain = text.toLowerCase();
  // 찾은 자리를 감싸는 도메인은 그 자리의 끝에서 여덟 글자 앞과 시작에서 여덟 글자 뒤 사이에만 있을 수 있다.
  const exposed = (value) => {
    for (let at = plain.indexOf(value); at >= 0; at = plain.indexOf(value, at + 1))
      if (!plain.slice(Math.max(0, at + value.length - 8), at + 8).includes('ddev.kim')) return true;
    return false;
  };
  if (values.some((value) => value && exposed(value.toLowerCase()))) found.push('금지 문자열');
  return found;
}

// 금지 값 목록은 한 줄에 값 하나이고 빈 줄과 #로 시작하는 줄은 읽지 않는다. 줄은 CR이나 LF로 나뉜다.
export const parseList = (text) => text.split(/[\r\n]/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));

// Git은 빈칸이 든 경로 뒤에 탭을 붙이고, 따옴표가 든 경로는 따옴표 안에 C 문자열처럼 적는다.
const unquote = (text) => {
  try { return text.startsWith('"') ? JSON.parse(text) : text.replace(/\t$/, ''); } catch { return text; }
};

// 통합 diff를 파일별로 나눠 경로와 추가한 줄을 돌려준다. 지운 줄과 문맥 줄, 지운 파일의 경로는 공개 내용을 늘리지 않는다.
// fresh는 추가하거나 옮기거나 복사해서 경로가 새로 공개되는 파일이다.
function files(diff) {
  const all = [{ path: '', lines: [] }];
  let line, hunk = false;
  for (const text of diff.split('\n')) {
    const file = all.at(-1);
    if (text.startsWith('diff --git ')) {
      // 옮기지 않은 파일은 머리줄의 두 경로가 같아서 뒤쪽 절반이 b/경로다. 내용이 없는 새 파일의 경로는 이 줄에만 있다.
      all.push({ path: unquote(text.slice(11 + (text.length - 10) / 2)).slice(2), lines: [] });
      hunk = false;
    } else if (hunk && text.startsWith('+')) file.lines.push([line++, text.slice(1)]);
    // diff.interHunkContext 설정이 있으면 -U0에도 문맥 줄이 있고, diff.suppressBlankEmpty 설정이 있으면 빈 문맥 줄에 앞의 빈칸이 없다.
    else if (hunk && /^( |$)/.test(text)) line++;
    else if (text.startsWith('@@')) [hunk, line] = [true, Number(text.match(/\+(\d+)/)[1])];
    else if (text.startsWith('+++ ')) file.path = unquote(text.slice(4)).slice(2);
    else if (/^(rename|copy) to /.test(text)) [file.path, file.fresh] = [unquote(text.replace(/^\w+ to /, '')), true];
    else if (text.startsWith('new file mode ')) file.fresh = true;
  }
  return all;
}

// 객체 원문의 머리말을 [이름, 첫 줄, 이어지는 줄…]로 나눈다. 이어지는 줄은 빈칸 하나로 시작하고, 머리말은 첫 빈 줄에서 끝난다.
const headers = (raw) => raw.split('\n\n', 1)[0].split(/\n(?! )/).map((text) => {
  const [line, ...more] = text.split('\n ');
  const [name] = line.split(' ', 1);
  return [name, line.slice(name.length + 1), ...more];
});
// 서명한 태그를 병합한 커밋에는 그 태그 객체의 원문이 mergetag 머리말로 들어 있다.
export const mergedTags = (raw) => headers(raw).filter(([name]) => name === 'mergetag').map(([, ...lines]) => lines.join('\n'));

// 서명 자료가 그 종류의 서명일 수 있는지 구조로 판단한다. 종류를 나타내는 표지로 시작하고, 자료에 적힌 길이대로 읽었을 때 정확히 끝나야 한다.
// 서명이 맞는지는 확인하지 않는다. 구조가 맞지 않으면 서명으로 보지 않으므로 그 줄까지 모두 읽는다.
const SIGNED_DATA = Buffer.from('06092a864886f70d010702', 'hex');
function isSignature(kind, text) {
  const data = Buffer.from(text, 'base64');
  // Buffer는 base64가 아닌 부분이나 = 뒤의 글을 알리지 않고 버린다. 버린 글이 있으면 읽지 않은 값이 생기므로 서명으로 보지 않는다.
  if (data.toString('base64') !== text) return false;
  let at = 0;
  const skip = (size) => { at += size; };
  // 자료의 끝을 넘어서 읽으면 RangeError가 난다.
  const read = (size) => {
    skip(size);
    return data.readUIntBE(at - size, size);
  };
  // X.509 서명을 담는 BER 요소 하나를 지나간다. 길이가 0x80이면 0 두 바이트가 나올 때까지 안쪽 요소가 이어진다.
  const element = () => {
    skip(1);
    const size = read(1);
    if (size !== 0x80) return skip(size > 0x80 ? read(size - 0x80) : size);
    while (data.readUInt16BE(at)) element();
    skip(2);
  };
  try {
    if (kind === 'SSH SIGNATURE') {
      // OpenSSH의 PROTOCOL.sshsig: 표지와 버전 1 뒤에 공개 키, 이름 공간, 예약, 해시, 서명을 각각 길이와 함께 적는다.
      if (!data.toString('latin1').startsWith('SSHSIG\0\0\0\x01')) return false;
      skip(10);
      const [key, namespace, , hash] = Array.from({ length: 5 }, () => {
        const size = read(4);
        skip(size);
        return data.toString('latin1', at - size, at);
      });
      if (!key || !namespace || !/^sha(256|512)$/.test(hash)) return false;
    } else if (kind === 'SIGNED MESSAGE') {
      // RFC 5652: SEQUENCE의 머리 바로 뒤에 signedData의 OID가 있다. PGP가 아니라 gpgsm이 만드는 X.509 서명이다.
      if (data[0] !== 0x30 || data.indexOf(SIGNED_DATA) !== 2 + (data[1] & 0x7f)) return false;
      element();
    } else while (at < data.length) {
      // RFC 9580 4.2절: 서명 패킷(종류 2)만 이어진다. 첫 바이트가 옛 형식이면 0x88~0x8a이고 새 형식이면 0xc2다.
      const tag = read(1);
      if (tag !== 0xc2 && (tag < 0x88 || tag > 0x8a)) return false;
      let size = read(tag === 0xc2 ? 1 : 2 ** (tag & 3));
      if (tag === 0xc2 && size > 191) {
        // 224~254는 나눠 적은 길이이며 서명 패킷에는 쓸 수 없다.
        if (size > 223 && size < 255) return false;
        size = size === 255 ? read(4) : (size - 192) * 256 + read(1) + 192;
      }
      // 패킷의 내용은 서명의 버전으로 시작한다. 쓰이는 버전은 3부터 6까지다.
      if (!(data[at] >= 3 && data[at] <= 6)) return false;
      skip(size);
    }
  } catch { return false; }
  return at === data.length;
}

// 서명 자료에는 임의의 글자가 들어 있어, 이미 공개된 커밋이 우연히 걸리면 새 브랜치를 올릴 수 없다. 그래서 그 줄만 비운 글을 돌려준다.
// Git처럼 마지막 시작 줄부터 서명으로 본다. 그 블록이 글의 끝에서 닫히지 않거나 자료가 서명일 수 없으면 비우지 않는다.
// 첫 시작 줄 뒤에서 비우지 않은 base64 줄은 서명이 아닌 자료이므로 따로 모아 함께 돌려준다.
const BEGIN = /^-----BEGIN ((?:PGP|SSH) SIGNATURE|(?:PGP|SIGNED) MESSAGE)-----/;
const isData = (line) => /^[A-Za-z0-9+/]+={0,2}$/.test(line);
function withoutSignature(lines) {
  const start = lines.findLastIndex((line) => BEGIN.test(line));
  if (start < 0) return [lines.join('\n'), ''];
  const end = lines.findLastIndex((line) => line);
  const kind = lines[start].match(BEGIN)[1];
  const signed = lines[end] === '-----END ' + kind + '-----' && isSignature(kind, lines.slice(start, end).filter(isData).join(''));
  const kept = lines.map((line, i) => (signed && i > start && i < end && isData(line) ? '' : line));
  return [kept.join('\n'), kept.slice(lines.findIndex((line) => BEGIN.test(line))).filter(isData).join('\n')];
}

const ROLES = { author: '작성자', committer: '커미터', tagger: '태그 작성자' };
// 커밋 하나나 푸시할 참조 하나에서 공개되는 값을 받아 걸린 곳과 규칙을 돌려준다. 걸린 값 자체는 적지 않는다.
// raw는 커밋이나 태그 객체의 원문이다. 머리말의 사람 줄과 그 밖의 줄, 빈 줄 뒤의 메시지를 NUL 뒤까지 읽는다.
// merged를 켜면 raw를 병합한 커밋에 든 태그로 읽는다. 이름을 그렇게 붙이고 메시지 끝의 서명 자료를 건너뛴다.
// paths를 켜면 새로 공개되는 경로도 검사하고 걸린 경로를 가린다. 켜지 않은 호출은 경로를 그대로 붙인 결과를 받는다.
export function inspect({ ref, author, committer, raw, message = '', diff = '', paths = false, merged = false }, values = []) {
  const found = [];
  const scan = (place, text, block) => found.push(...textRules(text, values, block).map((rule) => place + ': ' + rule));
  const branch = ref?.startsWith('refs/heads/') && ref.slice(11);
  if (branch && !/^(main|[a-z]+\/[a-z0-9-]+)$/.test(branch)) found.push('브랜치 이름: 브랜치 이름 규칙');
  if (ref) scan(branch ? '브랜치 이름' : '참조 이름', branch || ref);
  for (const [role, email] of [['작성자', author], ['커미터', committer]])
    if (email !== undefined && !EMAILS.includes(email)) found.push(role + ' 이메일: 허용 밖 이메일');
  const tag = merged || raw?.startsWith('object ');
  const kind = merged ? '병합한 태그' : tag ? '태그' : '커밋';
  // 사람 줄이 없거나 모양이 다르면 이메일이 허용 밖인 것으로 본다. 이메일 뒤와 이어지는 줄에 적은 글도 공개된다.
  const person = (key, text = '', ...more) => {
    const role = (merged ? '병합한 ' : '') + ROLES[key];
    const [, name = '', email, rest = ''] = text.match(/^(.*?) ?<([^>]*)>(.*)$/s) ?? [];
    if (!EMAILS.includes(email)) found.push(role + ' 이메일: 허용 밖 이메일');
    scan(role + ' 이름', name);
    scan(role + ' 줄', [rest, ...more].join('\n'));
  };
  const fields = raw === undefined ? [] : headers(raw);
  for (const key of raw === undefined ? [] : tag ? ['tagger'] : ['author', 'committer'])
    if (!fields.some(([name]) => name === key)) person(key);
  for (const [name, ...lines] of fields) {
    if (Object.hasOwn(ROLES, name)) person(name, ...lines);
    else if (name === 'mergetag') found.push(...inspect({ raw: lines.join('\n'), merged: true }, values));
    else if (tag && name === 'tag') scan(kind + ' 이름', lines.join('\n'));
    // 앞부분만 같은 이름이 예외를 얻지 않도록 서명 머리말은 정확한 이름으로 찾는다.
    else {
      const [text, block] = withoutSignature(lines);
      scan(kind + ' 머리말', name + ' ' + (/^gpgsig(-sha256)?$/.test(name) ? text : lines.join('\n')), block);
    }
  }
  const body = raw === undefined ? message : raw.split('\n\n').slice(1).join('\n\n');
  const [text, block] = withoutSignature(body.split('\n'));
  scan(kind + ' 메시지', merged ? text : body, block);
  for (const { path, fresh, lines } of files(diff)) {
    // 걸린 경로는 값이므로 출력하지 않고, 그 파일에서 걸린 줄도 경로를 가리고 알린다.
    const hits = paths ? textRules(path, values) : [];
    if (fresh) found.push(...hits.map((rule) => '파일 경로: ' + rule));
    for (const [at, text] of lines) scan((hits.length ? '경로를 가린 파일' : path) + ':' + at, text);
  }
  return found;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: Infinity });
function stop(...lines) {
  console.error(lines.join('\n'));
  process.exit(1);
}

// 금지 값은 저장소에 두지 않는다. 목록 파일의 경로는 각 복제본의 Git 설정에서 읽는다.
function forbidden() {
  const path = spawnSync('git', ['config', '--type=path', '--get', 'chalkcut.forbiddenFile'], { encoding: 'utf8' }).stdout.trim();
  if (!path) stop('chalkcut.forbiddenFile 설정이 없어 거부합니다. 금지 값 목록이 있으면 git config chalkcut.forbiddenFile <목록 파일 경로>를,',
    '없으면 종류별 규칙만 검사하도록 git config chalkcut.forbiddenFile none을 실행하세요.');
  if (path === 'none') return [];
  let text = '';
  // CP949처럼 UTF-8이 아닌 파일을 깨진 글자로 읽으면 그 값은 어디에서도 찾지 못한다. 읽지 못한 파일은 값이 없는 목록처럼 아래에서 거부한다.
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)); } catch { /* 아래에서 거부한다. */ }
  // NUL이 있으면 UTF-8 글이 아니다. 값이 하나도 없는 목록으로 검사하면 알림 없이 종류별 규칙만 남는다.
  const values = text.includes('\0') ? [] : parseList(text);
  if (!values.length) stop('chalkcut.forbiddenFile이 가리키는 목록 파일에서 값을 읽지 못해 거부합니다. UTF-8 파일에 값을 한 줄에 하나씩 적었는지 확인하고,',
    '목록이 없으면 git config chalkcut.forbiddenFile none을 실행하세요.');
  return values;
}

// 사용자 설정이나 파일 속성과 무관하게 모든 파일을 글로 읽어 같은 모양의 diff를 받는다. 문맥 줄은 요청하지 않는다.
// 서브모듈 항목도 설정에 따라 한 줄 요약으로 바뀌거나 빠지지 않게 한다.
const DIFF = ['--no-ext-diff', '--no-textconv', '--no-color', '--text', '--src-prefix=a/', '--dst-prefix=b/', '-U0', '--submodule=short', '--ignore-submodules=none'];
const HOOKS = ['commit-msg', 'pre-push'];
// 훅은 커밋하거나 푸시하는 워크트리의 검사 코드를 실행한다. 체크아웃한 커밋에 코드가 없으면 커밋은 경고만 하고, 되돌릴 수 없는 푸시는 거부한다.
const MISSING = {
  'commit-msg': `echo '경고: 이 커밋에 scripts/harness/guard.mjs가 없어 노출 검사를 건너뜁니다.' >&2
  exit 0`,
  'pre-push': `echo '이 커밋에 scripts/harness/guard.mjs가 없어 푸시를 거부합니다. 검사 없이 올리려면 git push --no-verify를 실행하세요.' >&2
  exit 1`,
};
const hook = (mode) => `#!/bin/sh
# ChalkCut 노출 검사 훅이다. node scripts/harness/guard.mjs install이 썼고 remove가 지운다.
top="$(git rev-parse --show-toplevel)" || exit 1
if [ ! -f "$top/scripts/harness/guard.mjs" ]; then
  ${MISSING[mode]}
fi
exec node "$top/scripts/harness/guard.mjs" ${mode} "$@"
`;

// import.meta.main이 없는 Node.js에서도 이 파일을 직접 실행하면 검사한다. 실행하지 않고 끝나면 훅이 알림 없이 통과시킨다.
if (import.meta.main ?? basename(process.argv[1] ?? '') === 'guard.mjs') {
  const [mode, ...args] = process.argv.slice(2);
  const found = [];
  // 푸시는 대체 참조(git replace)를 따르지 않고 원래 객체를 보낸다. 검사도 같은 객체를 읽는다.
  process.env.GIT_NO_REPLACE_OBJECTS = '1';
  if (mode === 'commit-msg' && args.length === 1) {
    found.push(...inspect({
      ref: spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
      // 아직 없는 커밋을 객체 원문의 모양으로 넘긴다. git commit -v가 붙이는 diff는 가위 줄과 Git의 안내 두 줄 아래에 있고 메시지가 아니다.
      raw: 'author ' + git('var', 'GIT_AUTHOR_IDENT') + 'committer ' + git('var', 'GIT_COMMITTER_IDENT') + '\n'
        + readFileSync(args[0], 'utf8').split(/^# -+ >8 -+\n#.*\n#.*\n/m)[0],
      diff: git('-c', 'core.quotePath=false', 'diff', '--cached', ...DIFF),
      paths: true,
    }, forbidden()));
  } else if (mode === 'pre-push') {
    // 표준 입력의 줄마다 원격에 생길 참조 이름과, 그 원격에 아직 없는 태그와 커밋을 하나씩 검사한다. 삭제는 공개하는 것이 없다.
    const values = forbidden();
    const check = (kind, id, input) => found.push(...inspect(input, values).map((hit) => kind + ' ' + id.slice(0, 7) + ' ' + hit));
    // 줄은 "로컬 참조, 로컬 해시, 원격 참조, 원격 해시"다. 로컬 참조 표현에는 빈칸이 있을 수 있어 오른쪽부터 읽는다.
    const pushes = readFileSync(0, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').reverse());
    // 원격에 이미 있다고 믿는 것은 원격이 이번 푸시에서 알려 준 해시가 닿는 커밋뿐이다. 추적 브랜치는 주소를 바꾸거나 pushurl을 둔 원격의 상태가 아니다.
    // 그래서 새 참조는 닿는 커밋을 모두 검사한다. 새 참조의 0뿐인 해시와 로컬에 없는 해시는 --ignore-missing이 건너뛴다.
    const known = pushes.map(([theirs]) => theirs);
    for (const [, ref, tip] of pushes) {
      if (/^0+$/.test(tip)) continue;
      found.push(...inspect({ ref }, values));
      // 주석 태그는 객체마다 검사하고 가리키는 곳을 따라간다. 커밋에 닿지 않는 참조는 추가한 줄을 알 수 없어 거부한다.
      let at = tip, type = git('cat-file', '-t', tip).trim();
      while (type === 'tag') {
        const raw = git('cat-file', 'tag', at);
        check('태그', at, { raw });
        [, at, type] = raw.match(/^object (\w+)\ntype (\w+)/);
      }
      if (type !== 'commit') found.push('참조 대상: 커밋이 아닌 객체');
      else for (const commit of git('rev-list', '--ignore-missing', at, '--not', ...known).split('\n').filter(Boolean))
        // %B는 NUL에서 끊기므로 객체 원문을 읽는다. log.showSignature 설정이 있어도 서명 검증 출력을 섞지 않는다.
        check('커밋', commit, { raw: git('cat-file', 'commit', commit), diff: git('-c', 'core.quotePath=false', 'show', ...DIFF, '--root',
          '--diff-merges=first-parent', '--no-show-signature', '--format=', commit), paths: true });
    }
  } else if (['install', 'status', 'remove'].includes(mode) && !args.length) {
    const folder = git('rev-parse', '--git-path', 'hooks').trimEnd();
    // 설치할 때 쓴 내용과 정확히 같은 파일만 이 도구의 훅으로 본다.
    const ours = HOOKS.filter((name) => {
      try { return readFileSync(join(folder, name), 'utf8') === hook(name); } catch { return false; }
    });
    // Git은 실행 권한이 없는 훅을 실행하지 않는다.
    if (mode === 'status') console.log(ours.length === HOOKS.length && ours.every((name) => lstatSync(join(folder, name)).mode & 0o111) ? '설치됨' : '미설치');
    else if (mode === 'remove') for (const name of ours) unlinkSync(join(folder, name));
    else {
      if (spawnSync('git', ['config', '--get', 'core.hooksPath']).status !== 1)
        stop('core.hooksPath 설정이 있어 설치하지 않습니다. 그 폴더의 훅에서 이 도구를 직접 호출하세요.');
      const existing = HOOKS.filter((name) => lstatSync(join(folder, name), { throwIfNoEntry: false }));
      if (existing.length) stop('이미 있는 훅을 보존합니다: ' + existing.join(', '));
      mkdirSync(folder, { recursive: true });
      for (const name of HOOKS) writeFileSync(join(folder, name), hook(name), { flag: 'wx', mode: 0o755 });
    }
  } else stop('commit-msg FILE | pre-push | install | status | remove');
  if (found.length) stop('노출 검사가 거부했습니다. docs/harness.md의 노출 검사 절을 참고하세요.', ...found.map((line) => '- ' + line));
}
