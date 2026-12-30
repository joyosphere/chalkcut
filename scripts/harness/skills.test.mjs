import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { test } from 'node:test';

const table = 'docs/skill-licenses.md';
const read = path => readFileSync(path, 'utf8');
const { skills: locked } = JSON.parse(read('skills-lock.json'));
// 공개 사본은 Git이 추적하는 파일로 만든다. 로컬에만 있는 참고 자료는 세지 않는다.
const tracked = execFileSync('git', ['ls-files', '-z', '.agents/skills', '.claude/skills'], { encoding: 'utf8' })
  .split('\0').filter(path => path && lstatSync(path, { throwIfNoEntry: false }));
const licence = /^(licen[cs]e|copying|notice)/i;
const folders = [...new Set(tracked.flatMap(path => path.match(/^\.agents\/skills\/([^/]+)\//)?.[1] ?? []))].sort();

function rows() {
  assert.ok(existsSync(table), table + '가 없다');
  return read(table).split('\n').filter(line => line.startsWith('| `')).map(line => {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    assert.match(cells[5] ?? '', /^(유지|제거)$/, '포함 여부는 유지나 제거로 적는다: ' + line);
    return { name: cells[0].replaceAll('`', ''), line, stays: cells[5] === '유지' };
  });
}

test('잠금 파일의 모든 외부 스킬이 폴더 안에 라이선스 원문을 둔다', () => {
  const missing = Object.keys(locked).filter(name => !tracked.some(path =>
    path.startsWith(`.agents/skills/${name}/`) && licence.test(path.split('/')[3])));
  assert.deepEqual(missing, []);
});

test('발췌했다고 적은 스킬의 행이 폴더 안에 있는 원본 라이선스 사본을 가리킨다', () => {
  const missing = rows().filter(row => row.stays && row.line.includes('발췌')).filter(({ name, line }) => {
    const links = [...line.matchAll(/\]\(\.\.\/([^)#]+)\)/g)].map(match => match[1]);
    return !links.some(path => path.startsWith(`.agents/skills/${name}/`)
      && licence.test(path.split('/')[3]) && tracked.includes(path));
  }).map(row => row.name);
  assert.deepEqual(missing, []);
});

test('라이선스 표에서 유지한 스킬이 폴더, 심볼릭 링크, 잠금 파일과 일치한다', () => {
  const all = rows();
  const stays = all.filter(row => row.stays).map(row => row.name).sort();
  assert.equal(new Set(all.map(row => row.name)).size, all.length, '같은 스킬이 두 번 나온다');
  assert.deepEqual(folders, stays, '스킬 폴더');
  const links = tracked.filter(path => path.startsWith('.claude/skills/'));
  assert.deepEqual(links.map(path => path.split('/')[2]).sort(), stays, '심볼릭 링크');
  for (const path of links) {
    assert.ok(lstatSync(path).isSymbolicLink(), path);
    assert.ok(existsSync(path), path + '의 대상이 없다');
    assert.equal(realpathSync(path), realpathSync('.agents/skills/' + path.split('/')[2]), path);
  }
  for (const [name, { source, commit }] of Object.entries(locked)) {
    const row = all.find(row => row.stays && row.name === name);
    assert.ok(row, '잠금 파일에만 있다: ' + name);
    assert.ok(row.line.includes(source) && row.line.includes(commit), '잠금 파일과 출처나 커밋이 다르다: ' + name);
  }
});

test('AGENTS.md의 스킬 표에는 설치한 스킬만 있고 제거한 스킬은 문서 어디에도 없다', () => {
  const removed = rows().filter(row => !row.stays).map(row => row.name);
  const guide = read('AGENTS.md');
  for (const title of ['디자인 스킬', '아키텍처 스킬']) {
    const section = guide.split(`\n## ${title}\n`)[1]?.split('\n## ')[0] ?? '';
    const named = section.split('\n').filter(line => line.startsWith('|'))
      .flatMap(line => [...line.matchAll(/`([^`]+)`/g)].map(match => match[1]));
    assert.ok(named.length, title);
    assert.deepEqual(named.filter(name => !folders.includes(name)), [], title);
  }
  assert.deepEqual(removed.filter(name => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(guide)), []);
});
