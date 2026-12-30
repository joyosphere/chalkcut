import { readFileSync } from 'node:fs';

// 공용 코드가 이름으로 쓰는 운영 경로는 이 목록 파일 하나다.
export const LIST = 'ops/paths.txt';

// 목록이 없는 사본에서는 빈 목록을 돌려주므로 모든 규칙이 트리 전체에 적용된다.
export function opsPaths(file = LIST) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

// 디렉터리 항목은 /로 끝나며 그 디렉터리와 아래 경로를 가리킨다. 파일 항목은 경로 전체가 같아야 한다.
export const isOps = (path, list = opsPaths()) =>
  list.some((entry) => (entry.endsWith('/') ? (path + '/').startsWith(entry) : path === entry));
