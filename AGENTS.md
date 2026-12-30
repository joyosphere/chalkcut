# ChalkCut 프로젝트 작업 지침

ChalkCut은 현장에서 등반을 판별하고 개인 영상함에 본인 영상만 전달한다. 작업을 시작하거나 재개할 때 [문서 지도](docs/README.md)에서 현재 상태와 작업별 원문을 확인한다. 개발 전에 [제품 계약과 데모 인수 기준](docs/demo-handoff.md)을 읽는다.

## 작업 영역별 지침

| 작업 영역 | 담당 기능 | 현재 체크아웃에서 읽을 지침 |
|---|---|---|
| ZD421 라벨과 ZPL | 합성 스티커 생성, 좌표와 미리보기 검사 | [ZPL 스킬](.agents/skills/chalkcut-zebra-zpl/SKILL.md), [라벨 검사 도구](docs/agent-instructions.md#zpl-검사) |
| `firmware/esp32-s3` | USB 출력, NFC 배선, 펌웨어 검증과 장비 작업 경계 | [ChalkCut ESP32 스킬](.agents/skills/chalkcut-esp32-firmware/SKILL.md), [문서 MCP 설정](docs/agent-instructions.md#esp32-문서-검색) |
| `apps/checkin` | 입구 QR, 회원 가입·로그인, 스티커 등록과 중복 처리 | [웹 화면](apps/web/AGENTS.md), [등록 API](apps/api/AGENTS.md) |
| `apps/clip-library` | 회원별 클립 목록 동기화, 재생, 다운로드와 목록 관리 | [영상함](apps/clip-library/AGENTS.md), [웹 화면](apps/web/AGENTS.md), [공용 UI](packages/ui/AGENTS.md) |
| `apps/climb-analysis-engine` | 실시간 영상 분석, 사용자별 클립 생성, 썸네일과 영상의 S3 업로드 | [영상 분석 엔진](apps/climb-analysis-engine/AGENTS.md) |

ZPL 작업은 범용 스킬을 직접 호출해도 위 라벨 스킬부터 읽는다. 외부 도구에는 새로 생성한 합성 견본만 보내고, 프린터에 직접 전송하지 않는다. 실물 출력은 별도 승인을 받은 뒤 프로젝트의 장비 절차를 따른다.

Check-in과 Clip Library는 각각 웹 서버다. 등록을 마친 회원은 Check-in의 **View clips**에서 본인의 Clip Library로 이동한다. 두 웹 앱은 [공용 UI](packages/ui/AGENTS.md)를 사용한다. Field Studio와 모델 개선용 Workbench는 후속 개발 로드맵에 둔다.

체크인·영상함에서 파일을 추가하거나 이동하기 전에 [코드 배치와 의존 방향](docs/checkin-code-layout.md)을 읽는다. 영상함 내부 경로는 [영상함 폴더 규약](apps/clip-library/AGENTS.md)을 따른다.

## 작업 위치와 권한

- [세션 복구 절차](docs/agent-instructions.md#세션-복구)를 시작·재개 때 읽고, 결정·실험·실패 직후와 압축·중단·종료·인계 전, 검토 전과 병합 후에 따른다.
- 기능·운영 상태·결정이 바뀌면 [문서 규약](docs/agent-instructions.md)에 따라 같은 변경에서 원문과 인계 기록을 갱신한다. 인계 전 `node --test scripts/docs.test.mjs`를 실행한다. 코드 변경 시 [로컬 하네스](docs/harness.md)에서 검사 후보와 수동 검토 범위를 확인한다.
- 위 표의 링크는 이 브랜치에서 실제로 존재하는 경로다. 앱을 이동할 때 해당 하위 지침과 링크도 함께 옮긴다. 작업자 간 계약을 변경할 때는 작업 명세에서 승인 범위를 확인한다.
- 개발은 사용자가 승인한 작업 명세의 범위에서 한다. 로컬 검증 승인은 PR, 원격 생성, AWS 변경, 공유 DB 마이그레이션이나 배포 승인이 아니다. 커밋·PR에 AI 표기를 넣지 않는다.
- 제품 화면의 문구는 영어로 쓴다. 디자인을 변경할 때는 [디자인 인계](docs/design-audit/README.md)와 승인 시안을 먼저 확인한다. 계정 정보·자격 증명·현장 원본 영상은 저장소나 테스트 픽스처에 넣지 않는다.

## 새 작업의 브랜치와 워크트리 이름

- ChalkCut의 새 작업 브랜치는 `<type>/<topic>`으로 만든다. `type`에는 변경 목적을 나타내는 `feat`, `fix`, `refactor`, `docs`, `test`, `ci`, `build`, `perf`, `chore` 등을 쓰고, `topic`에는 변경 대상을 영문 소문자와 숫자, 하이픈으로 적는다.
- 워크트리 디렉터리 이름은 브랜치의 `/`를 `-`로 바꿔 만든다. 예를 들어 브랜치가 `feat/checkin-gym-registration`이면 디렉터리는 `feat-checkin-gym-registration`이다. 개인 계정명이나 도구가 임의로 생성한 단어를 작업 이름으로 쓰지 않는다.
- 별도 작업 공간이 필요하면 Git 워크트리를 사용한다. 시작 전에 경로와 현재 브랜치를 확인한다.

## 디자인 스킬

디자인 작업에는 `.agents/skills/`에 설치한 프로젝트 스킬을 함께 쓴다. Claude Code는 `.claude/skills/`의 심볼릭 링크로 같은 파일을 읽는다. 출처와 커밋은 [skills-lock.json](skills-lock.json)에서 확인한다.

| 작업 | 스킬 |
|---|---|
| 컴포넌트와 화면 | `extract-taste`로 참고 대상의 디자인 언어를 추출하고 `component-canvas`로 기존 컴포넌트와 변형을 비교한다. 필요하면 `create-canvas`, `create-design-md`, `baseline-ui`, `improve-ui`를 더한다. |
| 브랜드 아이덴티티 | `logo-design`으로 로고와 마크를 만든다. |
| 위 두 작업 공통 | `antialgorithm`을 겹쳐 써서 가장 평균적인 첫 선택을 피한다. |

- 이 문서의 규칙, [디자인 인계](docs/design-audit/README.md), 승인 시안, [공용 UI 규칙](packages/ui/AGENTS.md)이 스킬보다 우선한다. `baseline-ui`가 전제하는 Tailwind 규칙은 적용하지 않고 `@chalkcut/ui`의 토큰과 스타일 계약을 따른다.
- `logo-design`의 참고용 로고 파일(`assets/library/svg`)은 각 소유자의 상표여서 저장소에 넣지 않았다. 목록 검색은 `catalog.json`으로 동작하지만 로고 파일을 여는 비교 기능은 쓸 수 없다. 스킬을 갱신할 때도 이 폴더는 커밋하지 않는다. `extract-taste`가 만드는 `source.*` 참고 이미지도 커밋하지 않는다.
- 스킬을 추가하거나 갱신할 때는 `SKILL.md`와 번들 스크립트를 먼저 읽고, 바뀐 `skills-lock.json`을 같은 변경에 포함한다. 사용자 홈 디렉터리에는 설치하지 않는다.

## 아키텍처 스킬

코드 설계를 검토하고 결정을 기록할 때는 `.agents/skills/`의 아키텍처 스킬을 쓴다. 설치 위치, 출처 고정, 추가·갱신 절차는 디자인 스킬과 같다.

| 상황 | 스킬 |
|---|---|
| 작업 단위의 앞이나 뒤에 한 영역의 설계를 검토한다 | `improve-codebase-architecture`. 사용자가 이름으로 호출할 때만 실행되므로 검토할 영역을 함께 지정한다. |
| 모듈을 설계하거나 구조를 바꾼다 | `codebase-design`의 용어(module, interface, depth, seam, adapter, leverage, locality)로 설명하고 비교한다. |
| 용어나 되돌리기 어려운 결정이 확정됐다 | `domain-modeling`으로 용어를 다듬고 사용자가 말한 동작을 코드와 대조한다. |

- 이 문서, [코드 배치와 의존 방향](docs/checkin-code-layout.md), 승인된 작업 명세가 스킬보다 우선한다. 검토 보고서의 후보는 제안이다. 현재 작업 명세의 승인 범위를 벗어나는 리팩터링은 후보로 뽑혔더라도 미결 사항에 제안으로 남기고 승인을 받은 뒤에 한다.
- 제품 용어는 [용어집](docs/glossary.md), 확정된 판단은 [결정 기록](docs/history/decisions.md)에 추가한다. 같은 내용을 별도 파일로 중복 관리하지 않는다. 스킬이 찾은 명세와 코드의 불일치는 [문서 관리 규약](docs/agent-instructions.md)에 따라 어느 쪽도 정답으로 선언하지 않고 사용자에게 확인한다.
- `improve-codebase-architecture`가 후보를 고른 뒤에 부르는 `grilling` 스킬은 이 저장소에 설치하지 않았다. 해당 스킬이 없는 환경에서는 `domain-modeling`만 불러 후보의 제약, 의존성, 남길 테스트를 한 가지씩 질문한다.
- Claude Code는 사용자 수준에 같은 이름의 스킬이 있으면 그 사본을 먼저 불러오며, 이전 판은 용어집 파일 이름이 다르다. 이 저장소에서는 불러온 내용과 관계없이 `.agents/skills/`의 사본을 읽고 따른다.
- [영상 분석 엔진](apps/climb-analysis-engine/AGENTS.md)에도 용어와 검토 절차를 그대로 쓴다. 스킬의 코드 예시만 TypeScript다. 다만 코드 배치 규약은 엔진에 적용되지 않으며, 평가 입력이나 귀속 로직에 닿는 후보는 엔진 지침의 Workbench 평가 절차를 거친다.

## 변경을 검증하는 방법

- 스티커 등록을 변경하면 작업 중인 워크트리에서 [API 검증 절차](apps/api/README.md)에 따라 테스트한다. 같은 암장·현지 날짜·스티커에 두 계정이 동시에 등록하면 한 요청만 성공하고 DB에 소유자가 한 명만 남아야 한다.
- DB 변경: Drizzle이 생성한 SQL을 검토하고 이력과 함께 관리한다. 빈 로컬 PostgreSQL에서 적용과 재실행을 확인한다. 기존 데이터가 있는 DB는 별도 전환 검증 없이 건드리지 않는다. 공유 환경에서 `drizzle-kit push`를 실행하지 않는다.
- 클립 접근을 변경하면 다른 계정과 만료된 클립의 접근 거부를 확인한다. 소유자가 확인되지 않으면 썸네일도 노출하지 않는다. 해당 변경의 빠른 검증만 CI에 요구한다.
- 지침·경로·실행 명령이 달라지면 [문서 관리 규약](docs/agent-instructions.md)에 따라 같은 변경에서 갱신한다.

## 도구와 의존성 버전 정책 (K5)

- 새로 도입하거나 갱신할 때 공식 배포 목록과 레지스트리를 확인한다. Node.js는 최신 **Active LTS** 계열의 최신 패치를 사용한다. 다른 런타임과 엔진은 공식 LTS가 있으면 지원 중인 최신 LTS 패치를, 없으면 최신 안정판을 우선한다. 직접 의존성과 개발 도구도 호환되는 최신 안정판을 우선한다. 시험판, nightly, 지원이 끝난 버전은 기본값으로 사용하지 않는다.
- 실제 배포 환경에서 지원하는 조합을 선택한다. 예를 들어 PostgreSQL은 서울 RDS에서 일반 제공되는 지원 버전을 확인하며, DB 서버와 클라이언트 패키지의 버전 번호를 일치시키지는 않는다. 영상 분석 엔진은 Python, OpenCV 및 모델 런타임이 대상 맥북에서 함께 동작하는지도 확인한다.
- 재현할 수 있도록 실제 선택한 버전을 런타임 설정과 잠금 파일 등 해당 도구의 표준 방식으로 고정한다. 최신 버전을 쓸 수 없으면 제약, 선택한 대안, 다시 검토할 조건을 작업 기록에 남긴다.
- 변경한 조합에서 깨끗한 설치와 관련 테스트를 실행하고 실제 사용 버전을 보고한다. 매 빌드에서 최신 버전을 조회하거나 자동 업그레이드하는 CI는 추가하지 않는다. 이 정책만으로 운영 엔진 변경, 배포, 이미 마친 평가 재실행을 승인하지 않는다.
