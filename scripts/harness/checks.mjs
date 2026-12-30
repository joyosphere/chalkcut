import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path/posix';
import { parse } from '@babel/parser';
import { isOps, LIST, opsPaths } from './ops-paths.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
const tracked = () => git('ls-files', '-z');
const manifests = new Map(
  tracked()
    .filter((f) => /^(apps|packages)\/[^/]+\/package\.json$/.test(f))
    .map((f) => {
      const pkg = JSON.parse(readFileSync(f, 'utf8'));
      return [pkg.name, { dir: dirname(f), exports: pkg.exports }];
    }),
);

function allowed(file, spec) {
  const owner = file.split('/').slice(0, 2).join('/');
  if (spec.startsWith('.')) {
    const to = join(dirname(file), spec);
    if (!/^(apps|packages)\//.test(to) || to.startsWith(owner + '/')) return true;
    // 기존 조립 지점만 허용한다. 새로운 앱 간 연결은 공개 계약으로 추가한다.
    if (owner === 'apps/checkin' && to === 'apps/api/checkin.js') return true;
    if (
      file === 'apps/web/src/main.ts' &&
      [
        'apps/checkin/src/features/sticker-registration/sticker-scan',
        'apps/clip-library/src/features/library',
      ].includes(to)
    )
      return true;
    return file === 'packages/ui/tests/theme.browser.test.ts' && to === 'apps/web/src/panel.css';
  }
  if (!spec.startsWith('@chalkcut/')) return true;
  const [, name, ...rest] = spec.split('/');
  const pkg = manifests.get('@chalkcut/' + name);
  if (!pkg || (owner.startsWith('packages/') && pkg.dir.startsWith('apps/'))) return false;
  return pkg.dir === owner || Object.hasOwn(pkg.exports ?? {}, rest.length ? './' + rest.join('/') : '.');
}

export function violations(file, source, warn = console.warn) {
  const tree = parse(source, {
    sourceType: 'unambiguous',
    plugins: ['decorators-legacy', 'typescript', ...(file.endsWith('x') ? ['jsx'] : [])],
    createImportExpressions: true,
  });
  const errors = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    let ref = [
      'ImportDeclaration',
      'ExportNamedDeclaration',
      'ExportAllDeclaration',
      'ImportExpression',
    ].includes(node.type)
      ? node.source
      : undefined;
    if (node.type === 'CallExpression' && node.callee.name === 'require') ref = node.arguments[0];
    if (node.type === 'TSImportType') ref = node.argument;
    if (node.type === 'TSExternalModuleReference') ref = node.expression;
    if (ref && ref.type !== 'StringLiteral') warn(file + ':' + ref.loc.start.line + ' 동적 경로 수동 검토');
    if (ref?.type === 'StringLiteral' && !allowed(file, ref.value)) errors.push(file + ': ' + ref.value);
    for (const child of Object.values(node)) visit(child);
  }
  visit(tree);
  return errors;
}

export function boundaries() {
  return tracked()
    .filter((f) => /^(apps|packages)\/.*\.[cm]?[jt]sx?$/.test(f))
    .flatMap((f) => violations(f, readFileSync(f, 'utf8')));
}

export function checks(files, list = opsPaths()) {
  const result = new Set(['node --test scripts/docs.test.mjs']);
  const api = 'npm test -w @chalkcut/api';
  const ui = 'npm run test:ui';
  const clips =
    'npm run typecheck:clip-library-tests && node --test apps/clip-library/test/clip-library.test.ts';
  for (const f of files) {
    // 목록이 지정한 경로는 공용 규칙의 대상이 아니다. 운영 쪽 검사는 목록 머리말이 가리키는 문서에 있다.
    if (isOps(f, list)) {
      result.add('참조: 운영 자료 ' + f + '. ' + LIST + ' 머리말이 안내하는 운영 문서의 검사를 따른다');
      continue;
    }
    if (f.startsWith('docs/design-audit/nfc-prototype/')) {
      result.add('node --test docs/design-audit/nfc-prototype/wall.test.mjs');
    }
    if (/^(docs\/|AGENTS.md$|README.md$)/.test(f)) continue;
    result.add('node --test scripts/harness/*.test.mjs');
    if (/^(apps\/api|packages\/db|apps\/clip-library\/server|apps\/checkin\/server)\//.test(f)) {
      result.add(api);
      result.add('npm run test:clip-uploads');
    } else if (/^apps\/clip-library\//.test(f)) {
      result.add(clips);
      result.add(ui);
    } else if (/^(apps\/(web|checkin)|packages\/ui)\//.test(f)) {
      result.add(ui);
      result.add(clips);
      result.add('node --test scripts/checkin-entry.test.mjs scripts/checkin-sticker.test.mjs');
    } else if (/^\.github\/workflows\//.test(f)) {
      result.add('actionlint');
    } else if (/^apps\/climb-analysis-engine\//.test(f)) {
      result.add('참조: apps/climb-analysis-engine/AGENTS.md 및 .github/workflows/engine-unit.yml');
    } else if (!/^scripts\/(harness\/|docs\.test\.mjs$)/.test(f)) {
      result.add('수동 검토 필요: ' + f);
    }
  }
  return [...result];
}

if (import.meta.main) {
  const base = process.argv[2] ?? 'origin/main';
  const common = execFileSync('git', ['merge-base', '--', base, 'HEAD'], { encoding: 'utf8' }).trim();
  const files = [
    ...git('diff', '--no-renames', '--name-only', '-z', common, '--'),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
  ];
  console.log(checks(files).join('\n'));
}
