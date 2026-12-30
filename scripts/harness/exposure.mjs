import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { inspect, mergedTags, textRules } from './guard.mjs';

// 공개 저장소의 CI가 푸시 뒤에 실행한다. 금지 값은 저장소에 없으므로 종류별 규칙만 쓴다.
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: Infinity });
function stop(...lines) {
  console.error('노출 검사: ' + lines.join('\n'));
  process.exit(1);
}

// 제목과 본문, 브랜치 이름은 외부인이 쓰는 글이므로 셸을 거치지 않고 이벤트 파일에서 읽는다.
function readEvent() {
  try {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const pull = event.pull_request;
    const texts = pull ? [['PR 제목', pull.title], ['PR 본문', pull.body ?? '']] : [];
    const [from, to, ref] = pull ? [pull.base.sha, pull.head.sha, pull.head.ref] : [event.before, event.after, event.ref];
    if ([from, to].every((sha) => /^[0-9a-f]{40}$/.test(sha)) && [ref, ...texts.map(([, text]) => text)].every((text) => typeof text === 'string'))
      return { pull, texts, from, to, ref, main: event.repository?.default_branch };
  } catch { /* 원문을 옮길 수 있는 오류 메시지 대신 아래의 안내만 낸다. */ }
  stop('이벤트 파일에서 PR이나 푸시의 값을 읽지 못했습니다.');
}

// before가 0이면 새 브랜치다. 기본 브랜치에 없는 커밋을 검사하고, 기본 브랜치 자체가 새로 생겼으면 이력 전체를 검사한다.
function listCommits({ from, to, ref, main }) {
  const known = !/^0+$/.test(from) ? [from] : ref === 'refs/heads/' + main ? [] : ['refs/remotes/origin/' + main];
  try {
    return git('rev-list', '--reverse', '--topo-order', to, '--not', ...known).split('\n').filter(Boolean);
  } catch {
    stop('커밋 범위를 읽지 못했습니다. 이력을 모두 받았는지, 강제 푸시로 이전 커밋이 없어졌는지 확인하세요.');
  }
}

// 규칙에 걸리는 경로를 그대로 출력하면 걸린 값이 공개 로그에도 남는다.
const hidePath = (path) => (textRules(path).length ? '(규칙에 걸리는 경로)' : path);

const event = readEvent();
const commits = listCommits(event);
const found = event.pull ? inspect({ ref: 'refs/heads/' + event.ref }) : [];
for (const [place, text] of event.texts) found.push(...textRules(text).map((rule) => place + ': ' + rule));
for (const commit of commits) {
  // 병합 커밋은 자동 병합 결과와 비교하므로 다른 쪽에서 온 줄은 빠지고 합치면서 새로 쓴 줄만 남는다.
  // diff 본문에도 NUL이 있을 수 있으므로 앞의 세 조각만 떼고 나머지는 다시 이어 붙인다.
  const [author, committer, message, ...rest] = git('-c', 'core.quotePath=false', 'show', '--text', '-U0', '--remerge-diff',
    '--format=%ae%x00%ce%x00%B%x00', commit).split('\0');
  const hits = inspect({ author, committer, message, diff: rest.join('\0') });
  // 끝까지 읽을 수 없는 커밋은 통과시키지 않는다. 부모가 셋 이상이면 Git이 --remerge-diff의 결과를 내지 않는다.
  const raw = git('cat-file', 'commit', commit);
  if (raw.split('\n\n')[0].match(/^parent /gm)?.length > 2) hits.push('병합 커밋: 부모가 셋 이상이라 추가한 줄을 검사할 수 없음');
  if (raw.includes('\0')) hits.push('커밋 메시지: NUL 문자가 있어 끝까지 검사할 수 없음');
  // 서명한 태그를 병합하면 태그를 푸시하지 않아도 그 작성자와 이름, 메시지가 커밋의 머리말에서 공개된다.
  for (const tag of mergedTags(raw)) hits.push(...inspect({ raw: tag, merged: true }));
  found.push(...hits.map((hit) => '커밋 ' + commit.slice(0, 7) + ' ' + hit.replace(/^(.*)(?=:\d+: )/s, hidePath)));
}
if (found.length) stop('걸린 곳이 있습니다. docs/harness.md의 노출 검사 절을 참고하세요.', ...found.map((line) => '- ' + line));
console.log('노출 검사: 커밋 ' + commits.length + '개에서 걸린 곳이 없습니다.');
