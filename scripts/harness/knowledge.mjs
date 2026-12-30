import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
function stop(message) {
  console.error(message);
  process.exit(1);
}

function lines(id) {
  if (/^0+$/.test(id)) return [];
  return git('cat-file', 'blob', id).split('\n').map(s => s.trim().replace(/\s+/g, ' '));
}
function meaningful(s) {
  if (/^(#|<!--)|\b(todo|tbd|fixme|placeholder)\b|미정|작성 예정/i.test(s)) return false;
  return s.replace(/[^\p{L}]/gu, '').length >= 6;
}

// 훅은 이 파일의 사본만 실행하므로 ops-paths.mjs를 불러오지 않고 같은 규칙으로 작업 폴더의 목록을 읽는다.
let list;
function listed(path) {
  if (!list) {
    let text = '';
    try { text = readFileSync(join(git('rev-parse', '--show-toplevel').trimEnd(), 'ops/paths.txt'), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    list = text.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  }
  return list.some(entry => entry.endsWith('/') ? (path + '/').startsWith(entry) : path === entry);
}

function area(path) {
  if (/(^|\/)(__tests__|tests?|fixtures)\//.test(path) || /(\.(test|spec)\.[^/]+|(^|\/)test_[^/]+\.py|package-lock\.json)$/.test(path)) return;
  if (listed(path)) return;
  if (/^(apps|packages|firmware)\//.test(path)) return path.split('/').slice(0, 2).join('/');
  if (/^(scripts\/|tools\/|\.github\/workflows\/|package\.json$|turbo\.json$)/.test(path)) return 'tools';
}

function check(...range) {
  const docs = new Map(), owners = new Set();
  const raw = git('diff', '--no-ext-diff', '--no-textconv', '--raw', '--no-abbrev',
    '--no-renames', '-z', ...range, '--').split('\0');
  for (let i = 0; i < raw.length - 1; i += 2) {
    const path = raw[i + 1];
    const [, mode, before, after] = raw[i].split(' ');
    if (!path.endsWith('.md')) {
      const owner = area(path);
      if (owner) owners.add(owner);
      continue;
    }
    const current = mode.startsWith('100') ? lines(after).filter(meaningful) : [];
    if (path.endsWith('/T17.md') && !current.length) stop(path + ' 실측 기록을 복구하고 git add 하세요.');
    const old = new Set(lines(before));
    const added = current.filter(s => !old.has(s));
    if (added.length) docs.set(path, added);
  }
  const history = [...docs].flatMap(([p, lines]) => /^docs\/history\/\d{4}-\d\d-\d\d\.md$/.test(p) ? lines : [])
    .map(s => s.replace(/^- (?:\d\d:\d\d KST · \S+ · )?(?=검토 후 변경 없음)/, ''));
  for (const owner of owners) {
    const prefix = '검토 후 변경 없음 [' + owner + '] ';
    if (history.some(s => s.startsWith(prefix) && meaningful(s.slice(prefix.length)))) continue;
    const missing = [];
    const references = /^apps\/(api|web|checkin)$/.test(owner)
      ? ['docs/demo-handoff.md', 'docs/checkin-code-layout.md', 'apps/web/AGENTS.md', 'apps/api/AGENTS.md']
      : {
          'apps/clip-library': ['docs/checkin-code-layout.md', 'docs/nfc-checkin-plan.md'],
          'packages/ui': ['docs/design-audit/README.md'],
          tools: ['docs/harness.md', 'docs/agent-instructions.md'],
        }[owner] ?? [];
    if (owner.includes('/')) {
      references.push(owner + '/AGENTS.md');
      if (owner.startsWith('firmware/')) references.push(owner + '/T17.md');
      for (const p of docs.keys()) if (p.startsWith(owner + '/') && p.endsWith('/README.md')) references.push(p);
    }
    if (!references.some(p => docs.has(p))) missing.push('원문 (docs/README.md 참고)');
    if (!history.some(s => !s.startsWith('검토 후 변경 없음'))) missing.push('날짜 이력');
    if (!docs.has('docs/status.md')) missing.push('docs/status.md');
    if (missing.length) stop(owner + ' 누락: ' + missing.join(', ') + ' 추가 후 git add 하세요. docs/harness.md 참고');
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'range' && args.length === 2) {
  check(...args.map(ref => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()));
} else if (args.length || !['staged', 'install', 'remove', 'status'].includes(command)) {
  stop('staged | range BASE HEAD | install | status | remove');
} else if (command === 'staged') check('--cached');
else {
  if (spawnSync('git', ['config', '--get', 'core.hooksPath']).status !== 1)
    stop('core.hooksPath 설정을 보존합니다. 수동으로 staged 검사를 실행하세요.');
  const hooks = git('rev-parse', '--git-path', 'hooks').trimEnd();
  const folder = lstatSync(hooks, { throwIfNoEntry: false });
  if (!folder && command === 'install') mkdirSync(hooks);
  if (folder?.isSymbolicLink()) stop('훅 폴더가 심볼릭 링크입니다. 수동으로 staged 검사를 실행하세요.');
  const hook = join(hooks, 'pre-commit');
  const source = readFileSync(import.meta.filename, 'utf8');
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const name = 'chalkcut-knowledge.enabled';
  const marker = join(git('rev-parse', '--absolute-git-dir').trimEnd(), name);
  const stamp = 'chalkcut-knowledge-v1';
  const body = `#!/bin/sh
marker="$(git rev-parse --absolute-git-dir)/${name}"
[ -f "$marker" ] && [ ! -L "$marker" ] || exit 0
IFS= read -r value < "$marker" && [ "$value" = '${stamp}' ] || exit 0
exec ${quote(process.execPath)} --input-type=module - staged <<'KG1_EOF'
${source}
${'KG1_EOF'}
`;
  const inspect = path => lstatSync(path, { throwIfNoEntry: false });
  if (command !== 'status' && inspect(hooks)) {
    const lock = join(hooks, 'chalkcut-knowledge.lock');
    try { mkdirSync(lock); } catch (error) {
      if (error.code === 'EEXIST') stop('관리 잠금이 있습니다. 다른 설치나 제거가 끝났는지 확인하세요.');
      throw error;
    }
    process.once('exit', () => rmdirSync(lock));
  }
  const stat = inspect(hook);
  const enabled = inspect(marker);
  if (enabled && (!enabled.isFile() || readFileSync(marker, 'utf8') !== stamp + '\n'))
    stop('기존 등록 표시를 보존합니다.');
  if (stat && (!stat.isFile() || readFileSync(hook, 'utf8') !== body))
    stop('기존 훅을 보존합니다. 설치한 버전과 워크트리를 확인하세요.');
  if (command !== 'remove' && stat && !(stat.mode & 0o100)) stop('훅 실행 권한이 없습니다.');
  if (command === 'install' && !stat) writeFileSync(hook, body, { flag: 'wx', mode: 0o700 });
  if (command === 'install' && !enabled) writeFileSync(marker, stamp + '\n', { flag: 'wx' });
  if (command === 'remove' && enabled) {
    unlinkSync(marker);
    const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').trimEnd();
    const linked = join(common, 'worktrees');
    const dirs = inspect(linked) ? readdirSync(linked).map(id => join(linked, id)) : [];
    if (stat && ![common, ...dirs].some(dir => inspect(join(dir, name)))) unlinkSync(hook);
  }
  if (command === 'status') console.log(stat && enabled ? '설치됨' : '미설치');
}
