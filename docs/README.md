# ChalkCut 문서 지도

작업을 이어받으면 [현재 상태](status.md)와 [미결 사항](open-issues.md)을 먼저 읽는다. `git status -sb`와 `git log -1 --oneline`으로 자신의 작업 위치를 확인한다. 다른 브랜치에서 작성한 기록은 병합된 사실이 아니다.

| 하려는 일 또는 변경 경로 | 먼저 읽을 원문 | 확인할 경계와 관련 검사 |
|---|---|---|
| 성수 NFC 개편 · 새 작업자 | [제품 요구사항과 19개 검토 단위](nfc-checkin-prd.md) | [개발 계획](nfc-checkin-plan.md)과 [ESP32-S3 USB 시험](../firmware/esp32-s3/README.md)에서 승인 범위와 실물 시험 조건을 확인한다. |
| 진행 중인 기능과 선행 작업 | [개발 인계](development.md) | 이전 원격 검사와 새 기준의 검증을 구분한다. |
| 체크인 `apps/checkin`, `apps/web`, `apps/api` | [인수 기준](demo-handoff.md), [코드 배치](checkin-code-layout.md), [화면](../apps/web/AGENTS.md), [등록 API](../apps/api/AGENTS.md) | [동시 등록](../apps/api/test/checkin.test.ts)과 [스티커](../scripts/checkin-sticker.test.mjs)를 확인한다. |
| 영상함 `apps/clip-library` | [영상함 규칙](../apps/clip-library/AGENTS.md), [코드 배치](checkin-code-layout.md) | [접근 권한](../apps/clip-library/server/test/clip-access.test.ts)과 [미디어 만료](../apps/api/test/member-clip-media.test.ts)를 확인한다. |
| DB `packages/db` | [마이그레이션](../packages/db/README.md) | 임시 DB에서 [적용과 재실행](../packages/db/test/migrate.test.mjs)을 확인한다. |
| 영상 판별과 업로드 `apps/climb-analysis-engine` | [엔진 지침](../apps/climb-analysis-engine/AGENTS.md) | [판정 재현](../apps/climb-analysis-engine/tests/test_decision_replay.py)에 현장 원본을 커밋하지 않는다. |
| 화면과 공용 UI `packages/ui` | [디자인 인계](design-audit/README.md), [UI 규칙](../packages/ui/AGENTS.md) | [UI 빌드](../scripts/ui-build.test.mjs)와 시안 대조는 별개다. |
| 워크플로 `.github/workflows` | [변경별 검사](harness.md) | [검사 선택](../scripts/harness/checks.mjs)이 출력한 검사를 실행한다. 로컬 통과는 배포 승인이 아니다. |
| 외부 스킬 추가·갱신 | [스킬 라이선스](skill-licenses.md) | [스킬 검사](../scripts/harness/skills.test.mjs)는 라이선스 내용을 판단하지 않는다. |
| 이전 내역·과거 검증 | [이력 색인](history/README.md) | 과거 관측을 현재 상태로 사용하지 않는다. |
| 작업 기록과 검증 | [문서 규약](agent-instructions.md), [로컬 검사](../scripts/docs.test.mjs) | Git에서 재현할 수 없는 작업은 별도로 표시한다. |

경로 표는 [문서 검사](../scripts/docs.test.mjs)와 사람이 함께 사용한다. 앱·패키지를 추가하거나 옮기면 첫 열의 경로와 원문, 관련 검사를 같은 변경에서 수정한다. 링크 검사는 제품 테스트를 실행하지 않는다.

데모 배포와 AWS, 비용을 다루는 운영 자료는 비공개인 운영 저장소(`joyosphere/chalkcut-ops`)에서 따로 안내한다. 공개 전환 전에 쓴 PR 번호와 커밋이 나오면 [읽는 방법](history/README.md#공개-전환-전의-pr과-커밋-번호)을 먼저 확인한다.

[도메인 용어](glossary.md)로 개념을 확인하고 [변경별 검사와 요구사항 추적 표](harness.md)로 필요한 검사를 선택한다.

## 새 작업자가 확인하는 순서

1. 변경할 경로에 해당하는 지침과 미결 항목의 선행 조건을 확인한다. 미결 항목의 제안은 승인이 아니다.
2. 현재 브랜치에서 가능한 최소 검증을 실행한다. 원격 권한이 없으면 마지막 관측 시각과 확인하지 못한 범위를 기록한다.
3. 인계 전 문서를 함께 스테이징하고 `node --test scripts/docs.test.mjs`와 `git diff --cached --check`를 실행한다. 새 파일 검사는 Git 인덱스를 기준으로 한다.
