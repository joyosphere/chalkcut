# 체크인 UI 사용 규칙

**Parent context:** `../../AGENTS.md`

루트에서 npm을 실행한다. 앱과 서버가 `apps/*`, 공용 패키지가 `packages/*`를 사용하며, 이 패키지는 별도로 빌드하거나 배포하지 않는다. UI 의존성을 앱 안에서 다시 설치하거나 UI 전용 잠금 파일을 만들지 않는다.

| 공개 경로 | 제공 항목 | 사용 조건 |
| --- | --- | --- |
| `@chalkcut/ui/themes/checkin` | `checkin` | 입구와 등록 화면의 루트 클래스 |
| `@chalkcut/ui/themes/library` | `library`, `clipsTheme`, `clips` | 영상함 루트에 두 클래스를 적용하고 화면에서는 의미 토큰 `clips`를 사용한다. |
| `@chalkcut/ui/tokens` | `tokens` | 색상(text, surface, accent), 간격(inset), 반경(panel), 서체(body)를 의미로 선택 |
| `@chalkcut/ui/style` | `style`, `styleVariants` | `.css.ts` 파일에서 정적 CSS를 선언 |
| `@chalkcut/ui/photo-fade`, `@chalkcut/ui/photo-fade.css` | `observePhotoFade`, `frame` | 첫 사진에 `data-current="true"`를 지정하고, 마운트 후 호출한 함수가 반환하는 정리를 연결 |

공개 컴포넌트는 아직 없다. `apps/web/src/panel.css.ts`는 빌드 검증용 앱 스타일이며 공용 컴포넌트가 아니다. 공용 동작은 `src/primitives`, 재사용할 요소는 `src/components`, 외부에 공개하지 않을 구현은 `src/internal`에 둔다. 실제 항목을 추가할 때 이 표도 갱신한다. 목표 구조에서 스캔은 `apps/checkin/src/features`에, ClipCard는 `apps/clip-library/src/features`에 둔다.

- 화면에 필요한 테마만 가져온다. 컴포넌트에서 원시 팔레트나 패키지 내부 경로를 참조하지 않는다. 토큰은 손으로 작성한 CSS 변수가 아니라 `tokens`에서 가져온다. 래퍼는 계약이 생성한 단일 참조만 받는다. 직접 쓴 변수명, 원시 값 fallback, 여러 값을 붙인 문자열은 거부한다.
- 앱과 공용 컴포넌트에서 vanilla-extract의 `style`, `styleVariants`, `globalStyle`을 직접 가져오지 않는다. 타입 단언이나 인라인 스타일로 토큰 검사를 우회하지 않는다. 간격과 색상 등을 담은 축약형도 같은 제한을 받는다. 비율은 `aspectRatio: '9 / 16'`처럼 문자열로 적는다.
- 상태별 스타일은 `styleVariants<ClipStatus>({...})`처럼 도메인 유니언을 명시한다. 독립된 변형 축이 여러 개 필요해지기 전까지 recipes를 추가하지 않는다.
- 네이티브 dialog와 popover는 테마 루트 안에 둔다. body 포털은 테마 변수 상속을 끊는다. 드래그·입력 UI와 실기기 재생 검증은 후속 화면 작업에서 다룬다.

## 린트 범위

루트 [package.json](../../package.json)에 고정한 Biome이 `apps/checkin`, `apps/clip-library`, `apps/web`, `apps/api`, `packages`, `scripts`를 검사한다. Python 엔진과 Studio 정적 파일, 마이그레이션 메타데이터는 검사하지 않는다. 기존 Git 제외 규칙을 읽으므로 빌드 뒤에도 생성된 웹 번들을 검사하지 않는다.

앱과 공용 컴포넌트에서는 세 직접 import 외에도 직접 작성한 `var(--…)` 문자열과 템플릿이 오류다. 타입 시험은 이 제한의 적용 대상이 아니다. API는 Nest 매개변수 데코레이터를 허용하며 생성자 주입에 필요한 클래스 import를 보존하기 위해 `useImportType`을 끈다. 설정을 마이그레이션하거나 자동 수정하지 말고 `npm run lint:ui`로 검사한다.

## 검증

저장소 루트에서 다음 명령을 실행한다. [체크인 UI 워크플로](../../.github/workflows/check-in-ui.yml)의 `node-version`과 같은 버전을 사용한다.

```sh
npm ci --include=optional
npx --no-install playwright install --with-deps chromium webkit
npm run typecheck:ui
npm run lint:ui
npm run build:ui
npm run test:ui -- --update   # 로컬 기준 이미지가 없을 때만 생성
npm run test:ui              # 업데이트 없이 두 브라우저에서 비교
node --test scripts/checkin-entry.test.mjs scripts/checkin-sticker.test.mjs
node --test apps/clip-library/test/clip-library.test.ts
```

CI는 Linux와 macOS에서 각각 PR의 base 커밋으로 기준 이미지를 만들고 같은 환경의 head와 비교한다. U0처럼 base에 검증 환경이 없는 첫 PR만 head에서 기준을 생성한다. 기준과 실패 이미지는 실행별 아티팩트에 남긴다. 화면 변경이 의도적이어도 허용 픽셀 수를 늘리거나 비교 단계에 업데이트 옵션을 붙이지 않는다.
