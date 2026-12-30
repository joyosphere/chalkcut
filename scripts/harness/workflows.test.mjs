import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { audit, refusals } from './workflows.mjs';

const sha = 'a'.repeat(40);
const head = 'on: push\npermissions:\n  contents: read\n';
const step = (line) => head + 'jobs:\n  a:\n    steps:\n      - ' + line + '\n';
const job = (line) => head + 'jobs:\n  a:\n    ' + line + '\n';

// [거부할 구성, 워크플로, 줄 번호, 메시지에 있어야 할 말]. head가 세 줄이므로 job의 본문은 6행, step의 본문은 7행이다.
for (const [name, text, line, word] of [
  ['태그를 쓴 uses', step('uses: actions/setup-node@v6'), 7, 'actions/setup-node@v6'],
  ['브랜치를 쓴 uses', step('uses: "actions/setup-node@main" # v6'), 7, 'actions/setup-node@main'],
  ['짧은 SHA를 쓴 uses', step('{ name: x, uses: a/b@' + sha.slice(0, 7) + ' }'), 7, 'a/b@aaaaaaa'],
  ['다음 줄에 값을 쓴 uses', step('uses:\n          a/b@v1'), 8, 'a/b@v1'],
  ['? 표기로 쓴 uses', step('? uses\n        : a/b@v1'), 8, 'a/b@v1'],
  ['별칭으로 쓴 uses', step('{ name: &a a/b@v1, uses: *a }'), 7, 'a/b@v1'],
  ['재사용 워크플로의 브랜치', job('uses: a/b/.github/workflows/c.yml@main'), 6, 'c.yml@main'],
  ['다이제스트가 없는 docker 참조', step('uses: docker://alpine:3.22'), 7, 'docker://alpine:3.22'],
  ['aws-actions 액션', step('uses: AWS-actions/x@' + sha), 7, 'aws-actions/'],
  ['pull_request_target 트리거', head.replace('push', '[push, pull_request_target]'), 1, 'pull_request_target'],
  ['workflow_run 트리거', head.replace('push', '\n  workflow_run:'), 2, 'workflow_run'],
  ['여러 줄 목록의 트리거', head.replace('push', '\n  - push\n  - "pull_request_target"'), 3, 'pull_request_target'],
  ['블록 글로 쓴 트리거', head.replace('push', '>-\n  pull_request_target'), 1, 'pull_request_target'],
  ['id-token: write', job('permissions: { contents: read, "id-token": "write" }'), 6, 'id-token'],
  ['최상위 write-all', 'on: push\npermissions: write-all\n', 2, 'write-all'],
  ['작업의 write-all', job("permissions: 'write-all'"), 6, 'write-all'],
  ['이스케이프로 쓴 write-all', job('permissions: "write\\x2dall"'), 6, 'write-all'],
  ['최상위 개별 쓰기 권한', 'on: push\npermissions:\n  contents: write\n', 3, 'contents: write'],
  ['작업의 개별 쓰기 권한', job('permissions: { contents: read, packages: "write" }'), 6, 'packages: write'],
  ['비밀 참조', step('run: echo ${{ secrets.X }}'), 7, 'secrets'],
  ['대괄호로 쓴 비밀 참조', step("run: echo ${{ '}}' && Secrets['X'] }}"), 7, 'secrets'],
  ['비밀 전체 참조', step('run: echo ${{ toJSON(secrets) }}'), 7, 'secrets'],
  ['이름이 GITHUB_TOKEN으로 시작하는 비밀', step('run: echo ${{ secrets.GITHUB_TOKEN_2 }}'), 7, 'secrets'],
  ['셸 주석 안의 비밀 참조', step('run: |\n          true\n          # ${{ secrets.X }}'), 9, 'secrets'],
  ['여러 줄 식의 비밀 참조', step('run: >-\n          ${{ github.sha ||\n          secrets.X }}'), 9, 'secrets'],
  ['여러 줄 따옴표 안의 비밀 참조', step('run: "a\n          # ${{ secrets.X }}"'), 8, 'secrets'],
  ['secrets: inherit', job('secrets: inherit'), 6, 'inherit'],
  ['vars 참조', step('run: "a # b ${{ vars.X }}"'), 7, 'vars'],
  ['중괄호 없는 if의 vars 참조', job("if: '!vars.X'"), 6, 'vars'],
  ['여러 줄 if의 vars 참조', job('if: >-\n      github.sha &&\n      vars.X'), 8, 'vars'],
  ['AWS_ 환경 이름', job('env: { AWS_REGION: x }'), 6, 'AWS_'],
  ['셸의 AWS_ 이름', step('run: |\n          export AWS_REGION=x'), 8, 'AWS_'],
  ['식의 AWS_ 이름', step('run: echo ${{ env.aws_region }}'), 7, 'AWS_'],
  ['최상위 permissions 없음', 'on: push\njobs:\n  a:\n    permissions: {}\n', 1, 'permissions'],
  ['값이 없는 최상위 permissions', 'on: push\npermissions:\njobs: {}\n', 1, 'permissions'],
  ['YAML로 읽을 수 없는 파일', head + 'jobs: { a: [ }\n', 4, 'YAML'],
  ['YAML 1.1 지시자', '%YAML 1.1\n---\n' + head.replace('push', 'pull_request_target'), 1, '%YAML'],
  ['BOM 뒤의 YAML 1.1 지시자', '\uFEFF%YAML 1.1\n---\n' + head, 1, '%YAML'],
  ...[0x0d, 0x85, 0x2028, 0x2029].map((mark) => [
    '주석 뒤의 줄바꿈 문자 0x' + mark.toString(16),
    step('run: x # y' + String.fromCharCode(mark) + '      - uses: a/b@v1'),
    7,
    '줄바꿈',
  ]),
])
  test('거부: ' + name, () => {
    const found = refusals(text);
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.ok(found[0].startsWith(line + ' ') && found[0].includes(word), found[0]);
  });

for (const [name, text] of [
  ['버전 주석이 붙은 40자리 SHA', step('uses: actions/checkout@' + sha + ' # v7.0.1')],
  ['하위 경로와 따옴표가 있는 SHA', step("uses: 'a/b/c@" + sha + "'")],
  ['로컬 액션', step('uses: ./.github/actions/x')],
  ['다이제스트가 있는 docker 참조', step('uses: docker://alpine@sha256:' + 'b'.repeat(64))],
  ['secrets.GITHUB_TOKEN', step('run: echo ${{ secrets.GITHUB_TOKEN }}')],
  ['PR head SHA', step('run: echo ${{ github.event.pull_request.head.sha }}')],
  ['주석과 이름의 secrets', step("name: Don't print secrets. # secrets.X, vars.X, AWS_X, ${{ secrets.X }}")],
  ['이름이 vars인 단계의 출력과 문자열', step("run: echo ${{ steps.vars.outputs.x }} ${{ hashFiles('vars/a') }}")],
  ['run 안의 YAML 예시', step('run: |\n          uses: a/b@v1\n          on: pull_request_target')],
  ['문자열 안의 uses와 트리거 이름', step('name: "pull_request_target, uses: a/b@v1"')],
  ['CRLF 줄바꿈과 개별 읽기 권한', job('permissions: { contents: read, id-token: none }').replaceAll('\n', '\r\n')],
  ['빈 최상위 permissions', 'on: push\npermissions: {}\n'],
])
  test('허용: ' + name, () => assert.deepEqual(refusals(text), []));

test('목록이 지정한 워크플로는 읽지 않고, 목록이 없으면 모두 읽어 파일과 줄을 알린다', () => {
  const texts = { '.github/workflows/ci.yml': head, '.github/workflows/deploy.yml': job('secrets: inherit'), 'x.yml': '' };
  const run = (list) => audit(Object.keys(texts), (file) => texts[file], list);
  assert.deepEqual(run(['.github/workflows/deploy.yml']), []);
  assert.equal(run([]).length, 1);
  assert.match(run([])[0], /^\.github\/workflows\/deploy\.yml:6 /);
});

test('목록에 없는 추적 워크플로에 금지한 구성이 없다', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  assert.deepEqual(audit(files, (file) => readFileSync(file, 'utf8')), []);
});

const SUITE = 'node --test scripts/docs.test.mjs scripts/harness/*.test.mjs';
// 추적 워크플로에서 명령이 SUITE와 글자까지 같은 단계를 찾는다. `|| true`를 붙이면 다른 명령이다.
const suites = () =>
  execFileSync('git', ['ls-files', '-z', '.github/workflows'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .map((file) => parse(readFileSync(file, 'utf8')))
    .flatMap((workflow) =>
      Object.values(workflow.jobs).flatMap((job) =>
        (job.steps ?? []).filter((step) => step.run?.trim() === SUITE).map((step) => ({ workflow, job, step })),
      ),
    );

// 이 파일은 필수 검사인 exposure도 실행하므로 하네스 워크플로를 지우거나 고친 PR에서도 아래 두 시험이 실행된다.
test('문서와 하네스 시험을 실행하는 작업이 하나 있고, 시험의 실패를 숨기는 설정이 없다', () => {
  const found = suites();
  assert.equal(found.length, 1, SUITE + '를 실행하는 단계의 수');
  const [{ workflow, job, step }] = found;
  // if, continue-on-error, shell, defaults, needs처럼 단계를 건너뛰거나 종료 코드를 바꿀 수 있는 키는 허용하지 않는다.
  const extra = (node, ...allowed) => Object.keys(node).filter((key) => !allowed.includes(key));
  assert.deepEqual(extra(workflow, 'name', 'on', 'permissions', 'jobs'), [], '워크플로의 키');
  assert.deepEqual(extra(job, 'name', 'runs-on', 'timeout-minutes', 'steps'), [], '작업의 키');
  assert.deepEqual(extra(step, 'name', 'run'), [], '단계의 키');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  // 적지 않으면 멈춘 시험이 GitHub의 기본값인 6시간 동안 실행된다.
  assert.ok(job['timeout-minutes'] <= 10, '제한 시간');
});

test('문서와 하네스 시험은 경로나 브랜치로 거르지 않고 모든 PR에서 실행한다', () => {
  const [found] = suites();
  assert.ok(found, SUITE + '를 실행하는 워크플로가 없다');
  // 문서의 상대 링크는 트리의 어느 파일이든 가리킬 수 있어서, 경로를 적으면 읽는 파일이 빠진다.
  assert.deepEqual(found.workflow.on, { pull_request: null });
});
