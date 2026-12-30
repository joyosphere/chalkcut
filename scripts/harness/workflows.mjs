import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, visit } from 'yaml';
import { isOps, opsPaths } from './ops-paths.mjs';

const PINNED = /^(\.\/.*|docker:\/\/[^\s@]+@sha256:[0-9a-f]{64}|(?!docker:)[\w.-]+\/[^\s@]+@[0-9a-f]{40})$/i;
// Actions의 식은 작은따옴표 문자열 안의 }}에서 끝나지 않는다. 맥락 이름은 대소문자를 가리지 않는다.
const EXPRESSION = /\$\{\{(?:'[^']*'|(?!\}\}).)*/gs;
const CONTEXT = /(?<![\w.-])(?:(secrets)(?!\s*\.\s*GITHUB_TOKEN(?![\w-]))|vars)(?![\w-])/gi;
// GitHub의 YAML 해석기는 이 문자에서도 줄을 바꾸지만 yaml은 바꾸지 않아 주석 뒤의 구성을 놓친다.
const BREAK = /\r(?!\n)|[\u0085\u2028\u2029]/;
const AWS = 'AWS_ 이름은 쓸 수 없다';

// 문자열 하나에서 금지한 참조의 [위치, 이유]를 찾는다. if의 값은 중괄호가 없어도 전체가 식이다.
function references(text, isExpression) {
  const found = [...text.matchAll(/(?<!\w)AWS_/g)].map((match) => [match.index, AWS]);
  const parts = isExpression ? [{ 0: text, index: 0 }] : text.matchAll(EXPRESSION);
  for (const { 0: part, index } of parts) {
    const code = part.replace(/'[^']*'/g, (string) => ' '.repeat(string.length));
    for (const match of code.matchAll(CONTEXT))
      found.push([index + match.index, (match[1] ? 'secrets' : 'vars') + ' 참조는 쓸 수 없다']);
    for (const match of part.matchAll(/(?<!\w)AWS_/gi)) found.push([index + match.index, AWS]);
  }
  return found;
}

// 워크플로 글 하나에서 공개 저장소에 둘 수 없는 구성을 '줄 번호 이유'로 돌려준다.
export function refusals(text) {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  const lineAt = (offset) => lineCounter.linePos(offset).line;
  const hidden = text.search(BREAK);
  if (hidden >= 0) return [lineAt(hidden) + ' LF와 CRLF가 아닌 줄바꿈 문자는 쓸 수 없다'];
  // 1.1 규칙에서는 따옴표 없는 on 키가 true로 읽힌다. 지시자 앞에는 BOM이 있을 수 있다.
  if (doc.directives.yaml.explicit) return [lineAt(text.search(/^\uFEFF?%YAML/m)) + ' %YAML 지시자는 쓸 수 없다'];
  if (doc.errors.length) return [lineAt(doc.errors[0].pos[0]) + ' YAML로 읽을 수 없다'];

  const found = new Map();
  const refuse = (line, reason) => found.set(line + ' ' + reason, line);
  const resolve = (node) => (isAlias(node) ? node.resolve(doc) : node);
  const read = (node) => resolve(node)?.value;
  const lineOf = (key, value) => lineAt((value ?? key)?.range?.[0] ?? 0);
  const scan = (node, isExpression) => {
    if (typeof node?.value !== 'string') return;
    // 이스케이프나 줄 접기로 원문에서 같은 참조를 찾지 못하면 값이 시작하는 줄을 알린다.
    const source = references(text.slice(node.range[0], node.range[1]), isExpression);
    for (const [, reason] of references(node.value, isExpression)) {
      const places = source.filter((place) => place[1] === reason);
      for (const [offset] of places.length ? places : [[0]]) refuse(lineAt(node.range[0] + offset), reason);
    }
  };

  visit(doc, {
    Scalar: (_, node) => scan(node, false),
    Pair(_, { key, value }) {
      const name = read(key);
      const got = read(value);
      const line = lineOf(key, value);
      if (name === 'if') scan(resolve(value), true);
      if (name === 'uses' && !PINNED.test(got))
        refuse(line, 'uses: ' + got + '는 전체 커밋 SHA나 sha256 다이제스트로 고정해야 한다');
      if (name === 'uses' && /^aws-actions\//i.test(got)) refuse(line, 'aws-actions/ 액션은 쓸 수 없다');
      const scopes = name === 'permissions' && isMap(resolve(value)) ? resolve(value).items : [];
      for (const scope of scopes)
        if (read(scope.value) === 'write') refuse(lineOf(scope.key, scope.value), read(scope.key) + ': write는 쓸 수 없다');
      if (name === 'permissions' && got === 'write-all') refuse(line, 'permissions: write-all은 쓸 수 없다');
      if (name === 'secrets' && got === 'inherit') refuse(line, 'secrets: inherit는 쓸 수 없다');
    },
  });

  const top = (name) => isMap(doc.contents) && resolve(doc.contents.items.find(({ key }) => read(key) === name)?.value);
  const on = top('on');
  for (const node of isMap(on) ? on.items.map(({ key }) => key) : isSeq(on) ? on.items : [on])
    if (/^(pull_request_target|workflow_run)$/.test(read(node)))
      refuse(lineAt(node.range[0]), read(node) + ' 트리거는 쓸 수 없다');
  const permissions = top('permissions');
  if (!isMap(permissions) && !(isScalar(permissions) && permissions.value)) refuse(1, '최상위 permissions가 없다');
  return [...found].sort((a, b) => a[1] - b[1]).map(([reason]) => reason);
}

// 목록이 지정한 워크플로는 공개 사본에 없으므로 읽지 않는다. 목록이 없으면 모두 읽는다.
export const audit = (files, read, list = opsPaths()) =>
  files
    .filter((file) => file.startsWith('.github/workflows/') && !isOps(file, list))
    .flatMap((file) => refusals(read(file)).map((reason) => file + ':' + reason));
