# 체크인 웹 개발 인계

[제품 인수 기준](demo-handoff.md)과 [현재 상태](status.md)를 기준으로 한다. 아래 ID는 작업을 추적하기 위한 이름이며 완료나 게시 승인이 아니다. [이전 브랜치 표](history/2026-12-18.md)의 head와 기준을 먼저 대조한다.

| 순서와 ID | 작업 내용 | 완료를 판단할 증거 |
|---|---|---|
| E6c · 병합 #4 | 최신 목록을 기준으로 재생·저장 기한을 판단하고, 불확실할 때 서버에 재확인한다. | 기한이 지났거나 남았다고 확정할 수 없으면 재생과 저장을 모두 거부한다. 이미 받은 파일도 공유하지 않는다. |
| B5a · 병합 #5 | 저장이 확인된 클립을 촬영 시점의 마커 등록 회원과 연결한다. | 촬영 뒤 재등록된 다른 회원에게 클립이 넘어가지 않는다. |
| C3 · 병합 #3 | 최초 썸네일 저장 후 1시간이 지난 미완료 카드를 숨긴다. | 경계에서 목록과 기존 주소를 모두 차단하되 기록은 지우지 않는다. 늦은 원본은 같은 ID로 다시 보이고 원본 저장 시각부터 168시간을 적용한다. |
| E6 · E6c 이후 | 조회가 끝나고 5초 뒤에 다시 조회해 목록을 교체한다. 이탈·인증 종료 시 영상과 선택을 지우고 복귀할 때 다시 조회한다. | 썸네일과 원본이 순서대로 도착해도 하나의 카드만 표시하며 다른 회원에게 보이지 않는다. 실제 길이를 모르면 시간을 표시하지 않는다. |
| B5b · B5a 이후 | 엔진이 클립 번호와 파일 종류만 보내면 서버가 인증한 암장과 저장소의 촬영·저장 기록을 확인한다. | 쓰기 전용 자격과 저장소 확인이 모두 필요하다. 조회 전용 자격은 거부한다. 운영 쓰기 경로를 열지 않는다. |
| C9b·D5 · E6 이후 | 현재 기기 로그아웃과 오류별 복구 안내를 연결한다. | 다른 기기와 Google의 세션을 끊지 않고 실패 원인에 맞는 복구 행동을 제공한다. |
| E8 · E6 및 개발 예시 도구 이후 | 로컬 전체 환경의 시작·검증 절차를 통합한다. | 임시 DB에서 등록부터 합성 영상 재생까지 확인한다. 외부 인증과 촬영·업로드만 대체하며 실제 등록과 권한 검사를 거친다. |

E6-1은 주입한 목록으로 카드 갱신과 조회 실패 시 재시도까지 다룬다. [E6-2](history/2026-12-19.md)는 실제 회원 목록을 연결하고 탭 이탈·복귀와 세션 만료를 처리한다.

이전 번호와 새 PR의 대응 관계는 [당일 이력](history/2026-12-18.md)을 참고한다.

**기존 방식과 개편 목표:** 아래 인수표는 서버가 발급한 라벨을 회원이 직접 스캔해 등록하는 방식이다. 기존 실물 라벨 스위치(L6)는 보류했다. [새 PRD](nfc-checkin-prd.md)는 현장에서 태그할 때 계정을 연결하고 출력하는 방식으로 전환한다. 다음 작업자는 [개발 계획 P0](nfc-checkin-plan.md)에서 차이를 먼저 확인한다.

## A2 · Google 이메일 검증

[로그인 콜백](../apps/api/README.md#google-이메일-검증-a2)의 [합성 토큰 시험](../apps/api/test/google-login.test.ts)과 [회원 분리·QR 등록 시험](../apps/api/test/login-session.test.ts)을 함께 확인한다. 검증된 이메일이 없는 경우에도 기존 로그인과 등록이 가능해야 한다. 세션 전환은 [별도 조건](nfc-checkin-plan.md#로그인과-일회용-주소--r1r3)을 따른다.

## A3 · 기기별 로그인 유지

[로그인 검사](../apps/api/test/login-session.test.ts)는 가상 시계로 단기 세션 만료 후 기기 쿠키를 통한 목록 복구와 갱신 대기 중 유휴 45일·최초 인증 후 180일의 만료를 확인한다. 두 서버의 갱신을 같은 기기 행에서 대기시키고 새 쿠키 쌍이 일치하는지 검사한다. 응답을 끊거나 갱신만 실패시켜 등록과 영상 응답도 확인한다.

## A4 · 기기별 로그아웃

[로그인 검사](../apps/api/test/login-session.test.ts)에서 두 서버의 갱신·폐기 순서를 바꿔 폐기된 쿠키와 교체 후보의 인증 거부, 다른 기기 보존과 실패 시 롤백을 확인한다. 기존 로그아웃은 교체 확정 전 응답을 잃어도 다시 쿠키를 지운다. 교체 확정 뒤에는 이전 쿠키를 거부하고 [최초 비교값과 최신 쿠키](../apps/api/README.md#기기별-로그아웃-a4)로만 재시도한다. 브라우저 연동과 회원 전환 검증은 [A4B](open-issues.md)에 남았다.

## L1 · 접촉 시점부터 두 기한 비교

[합성 시험](../apps/api/test/tap-activation.test.ts)에서 장치와 브라우저의 도착 순서를 바꿔도 [접촉 확인과 기한](nfc-checkin-plan.md#현장-접촉과-요청-순서)이 같은지 확인한다. 실제 휴대폰에서 판단할 조건은 [N1](open-issues.md)에 남겼다.

## L3 · 본인 출력 상태 조회

[격리 HTTP 시험](../apps/api/test/login-session.test.ts)에서 단기 세션 만료 전후와 같은 브라우저의 계정 전환을 재현한다. [조회 응답](../apps/api/README.md#l3--본인-출력-상태-조회)으로 이전 회원의 최초 출력이나 재출력을 구별할 수 없어야 한다. L3D에서는 같은 회원의 발급 두 건이 모두 열려 있어도 서울 자정부터 당일 작업의 결과만 읽는지 확인한다. 조회 결과는 [재출력](nfc-checkin-prd.md#f5-중복과-현장-장애)의 조건으로 쓰지 않는다.

## E2 · 합성 라벨 배치

[시험용 생성기](../apps/checkin/server/src/render-trial-label-zpl.ts)는 S01의 예시 도메인과 그 하위 도메인으로 만든 합성 주소만 받는다. [T15 회귀 검사](../apps/checkin/server/test/render-trial-label-zpl.test.ts)는 72·76mm 견본, 전체 주소와 한 장 요청을 검사한다. [T17 기록](history/2026-12-26.md#e2-합성-라벨-시험)에서 계산한 여백과 명령 크기를 확인한다. 고정 작업의 [ESP32 전송](../firmware/esp32-s3/T17.md#e2p-합성-라벨-전송)과 [7단계 복구 시험](nfc-checkin-plan.md#7단계-실물-시험과-중단-조건)을 구분한다.

## 웹 인수표

2026-12-18 웹 작업 명세(G2·D2·D3)는 Check-in과 Clip Library 전체를 다룬다. E6와 B5b는 첫 단계다. 지금의 운영 저장소(`joyosphere/chalkcut-ops`)에 있는 main `28ec432`에서 [데모 기준](demo-handoff.md), [디자인 인계](design-audit/README.md), [회원 목록·미디어 계약](clip-contract.md)과 아래 작업별 인수 조건을 코드와 대조했다. 인수 기준은 각 원문을 따른다.

**처음 인수표를 작성할 때는 제품 검사를 실행하지 않았다.** 검사 열은 테스트가 다루는 범위이며 통과 기록이 아니다. [12월 18일 각 브랜치의 실행 결과](history/2026-12-18.md)와 [이번 대조 기록](history/2026-12-19.md)을 구분한다. 후속 검증 때는 해당 행에 결과(통과·실패·미실행)와 기준 커밋을 적은 날짜별 기록을 연결한다.

| 동작 | 구현 근거 | 기존 로컬 검사 | 남은 확인 또는 누락 |
|---|---|---|---|
| 입구와 재방문 | [입구](../apps/web/src/features/entry.tsx)에서 체크인·영상함 QR을 전환한다. | [사진 전환·QR 주소](../scripts/checkin-entry.test.mjs), [E10 공용 화면·자동 복귀](../apps/checkin/test/view-clips.test.ts) | 실물 QR 인식은 현장에서 확인한다. |
| 가입·로그인과 취소 후 복귀 | [Google 로그인](../apps/api/google-login.ts), [회원 세션](../apps/api/checkin-session.ts), [진입 화면](../apps/web/src/features/entry.tsx) | [OIDC 검증](../apps/api/test/google-login.test.ts), [회원 분리·만료](../apps/api/test/login-session.test.ts), [D4 오류·재시도·확대](../apps/checkin/test/view-clips.test.ts) | 운영 Google 로그인과 세션은 [A3](open-issues.md)에서 확인한다. |
| 라벨 발급과 출력 | [번호 발급](../apps/api/issue-sticker-label.ts), [출력 요청](../apps/checkin/server/src/sticker-printer.ts), [발급 화면](../apps/checkin/src/features/label-station/screen.tsx) | [발급 경쟁](../apps/api/test/issue-sticker-label.test.ts), [출력 권한·재시도](../apps/checkin/server/test/sticker-printer.integration.ts), [대기열 안내](../apps/checkin/test/label-screen.test.ts) | 대기열 접수는 실물 출력이나 회원 등록의 증거가 아니다. |
| 스캔과 오류 복구 | [카메라·사진](../apps/checkin/src/features/sticker-registration/sticker-scan.tsx), [등록 응답 처리](../apps/checkin/src/features/sticker-registration/register-sticker.ts) | [중복·무효·미인증](../scripts/checkin-sticker.test.mjs), [권한 거부·재시도·키보드](../apps/checkin/test/scan-notice.test.ts) | [카메라](../apps/checkin/src/features/sticker-registration/sticker-camera.ts)는 영상만 요청한다. 위치 권한을 요청하지 않는지 별도 회귀 검사는 찾지 못했다. |
| W1 당일 등록과 중복 경쟁 | [등록 API](../apps/api/checkin.ts)가 세션과 발급 기록을 확인한다. | [동시 요청과 단일 소유자](../apps/api/test/checkin.test.ts), [두 회원 세션과 발급일](../apps/api/test/login-session.test.ts) | [QA-1](history/2026-12-19.md)에서 [두 회원의 동시 등록](../apps/checkin/server/local/test/member-flow.test.ts)이 통과했다. 같은 라벨은 한 명만 등록했고, 다른 회원은 새 라벨로 등록했다. |
| 등록 완료 → View clips | [완료 링크](../apps/checkin/src/features/sticker-registration/registration-complete.tsx)에서 [영상함 진입점](../apps/web/src/main.ts)으로 이동한다. | [완료 화면](../scripts/checkin-sticker.test.mjs), [이동·로그인 취소·페이지 복원](../apps/checkin/test/view-clips.test.ts) | [QA-1](history/2026-12-19.md)에서 두 회원이 각각 등록 완료 화면에서 이동해 실제 세션으로 첫 목록을 조회했다. |
| 활성 마커와 B5a 촬영 시점 귀속 | [조회](../apps/api/engine-stickers.ts)와 [저장 기록](../apps/clip-library/server/src/modules/clip-uploads/record-receipt.ts)을 분리했다. | [등록 마커만 조회](../apps/api/test/engine-stickers.test.ts), [날짜·암장·재수신·격리](../apps/clip-library/server/test/clip-receipts.test.ts) | 내부 함수 시험은 실제 객체가 저장됐다는 증거가 아니다. |
| B5b 저장 완료 통지 | [쓰기 전용 인증](../apps/api/engine-clip-receipts.ts)과 [저장 확인](../apps/clip-library/server/src/modules/clip-uploads/confirm-clip-storage.ts)을 거쳐 B5a에 위임한다. | [#10 저장 증거·커밋·재시도](../apps/clip-library/server/test/clip-receipts.test.ts), [#14 자격 분리·HTTP 오류](../apps/api/test/engine-clip-receipts.test.ts) | 인증과 저장소 조회는 대역으로 검증했다. 실물 엔진과 S3는 미검증이며 운영 쓰기는 열지 않았다. |
| E4·C3 회원 목록과 준비 중 카드 | [회원별 조회](../apps/clip-library/server/src/modules/clip-access/member-clips.ts), [기한 판정](../apps/clip-library/server/src/modules/clip-access/clip-access.ts) | [응답·정렬·타인 제외·1시간·168시간](../apps/api/test/login-session.test.ts), [이전 주소와 늦은 원본](../apps/api/test/member-clip-media.test.ts) | [QA-2](history/2026-12-19.md)에서 썸네일만 도착한 카드는 선택과 재생이 불가능했고, 원본을 받자 같은 카드가 한 번만 표시됐다. |
| E5 썸네일·재생·다운로드 | [용도별 접근](../apps/clip-library/server/src/modules/clip-access/member-clips.ts), [스트리밍](../apps/api/clip-media.ts) | [HEAD·Range·연결 종료](../apps/api/test/clip-media.test.ts), [타인·격리·만료·첫 데이터 직전 재검사](../apps/api/test/member-clip-media.test.ts) | [QA-2](history/2026-12-19.md)에서 타인·만료 클립은 썸네일·구간 재생·다운로드 모두 빈 404, 종료한 세션은 빈 401이었다. |
| E6b·E6c 목록 구독과 기한 확인 | [회원 목록 공급자](../apps/clip-library/src/features/library/member-clip-feed.ts)가 조회와 용도별 재확인을 맡는다. | [E6b·E6c](../apps/clip-library/test/clip-library.test.ts): 조회 완료 후 5초, 10초 제한, 서울 시각, 지연·오차·권한 철회 | [E6-2](history/2026-12-19.md)에서 공급자를 연결한 화면의 5초 갱신과 만료 전후 카드 표시, HEAD의 401 처리를 합성 응답으로 검증했다. |
| E6 빈 화면·목록·이탈과 복귀 | [진입점](../apps/web/src/main.ts)이 세션을 확인한 뒤 [영상함](../apps/clip-library/src/features/library.tsx)에 회원 목록을 연결한다. 첫 응답을 기다리고 조회 실패 시 영상을 가린다. | [#11 주입한 목록](../apps/clip-library/test/clip-library.test.ts): 빈 응답·카드 갱신·회원 전환·파일 폐기·재시도. [페이지 복원](../apps/checkin/test/view-clips.test.ts)은 세션을 확인한다. | [E6-2](history/2026-12-19.md)에서 늦은 응답 무시를, QA-2에서 실제 목록의 5초 갱신과 페이지 이탈·복귀 이벤트에 따른 화면 정리 및 재조회를 확인했다. |
| 목록 선택과 재생 | [날짜·장소별 목록](../apps/clip-library/src/features/library.tsx), [플레이어](../apps/clip-library/src/features/clip-player.tsx) | [영상함 시험](../apps/clip-library/test/clip-library.test.ts): 준비 중 제외, 날짜별 전체 선택·Done, 무음·비율·탐색·위치 복원 | [QA-2](history/2026-12-19.md)에서 기존 선택만 유지되고 두 회원 모두 본인 영상을 재생했다. 재생 중 만료된 영상은 다음 조회 때 닫혔다. |
| D1 화면 대조 | [목록 스타일](../apps/clip-library/src/features/library.css.ts)은 시간 외에 Preparing과 선택 표시에도 `t.glass`를 쓴다. | [밝은 썸네일과 선택 표시](../apps/clip-library/test/clip-library.test.ts), [공용 테마 표본](../packages/ui/tests/theme.browser.test.ts) | [C9b·QA-2](history/2026-12-19.md)에서 [승인 시안](design-audit/README.md)과 대조했다. ‘시간만 smoked glass’ 규칙과 빈 화면·선택 도구 모음·플레이어 표시의 차이는 [미결 사항](open-issues.md)으로 남겼다. |
| 단일·복수 저장 요청과 취소 | [파일 준비](../apps/clip-library/src/features/download/download-queue.ts), [공유 요청](../apps/clip-library/src/features/download/clip-download.tsx) | [공유 대역](../apps/clip-library/test/clip-library.test.ts): 파일 순서·취소·부분 실패·기한 만료 | [QA-2](history/2026-12-19.md)에서 회원 API로 받은 MP4 한 개와 두 개를 공유 대역에 전달했다. 취소 후 두 개를 그대로 다시 요청했다. 사진첩 저장은 미검증이다. |
| C9a·C9b 현재 기기 로그아웃 | [영상함의 Sign out](../apps/clip-library/src/features/library/sign-out.tsx)은 화면과 파일을 먼저 지우고 [종료 API](../apps/api/session-logout.ts)를 호출한다. | [빈 화면·목록·재시도·탭 격리](../apps/clip-library/test/clip-library.test.ts), [다른 세션 유지·재사용 거부](../apps/api/test/login-session.test.ts), [쿠키 제거](../apps/api/test/dev-login.test.ts), [미디어 거부](../apps/api/test/member-clip-media.test.ts) | [C9b와 QA-2](history/2026-12-19.md)에서 뒤로 가기·다른 탭과 종료한 쿠키 재사용 거부를 확인했다. 같은 회원의 별도 세션과 다른 회원의 세션은 유지됐다. |
| D5 복구 안내와 접근성 | [복구 대화상자](../apps/clip-library/src/features/recovery.tsx)는 다섯 상태에 맞는 안내와 행동을 제공한다. 중단 시 영상이 남아 있다고 단정하지 않는다. | [제목 테이프·문구·키보드·초점 복귀](../apps/clip-library/test/clip-library.test.ts) | [시안 대조와 320×568·200% 검사](history/2026-12-19.md)는 로컬에서 마쳤다. 실기기 낭독 순서와 공유 결과는 확인하지 않았다. |
| E7 예시 클립 | [격리 조건과 합성 미디어](../apps/checkin/server/local/demo.ts), [등록 후 예시 추가](../apps/checkin/server/local/add-clips.ts) | [A·B 실제 등록, 준비 중 → 완료, 교차 접근·만료 거부](../apps/checkin/server/local/test/clip-samples.integration.ts) | [QA-2](history/2026-12-19.md)에서 합성 미디어를 실제 웹 플레이어로 재생했다. |
| E8 로컬 시작과 정리 | [임시 DB](../apps/checkin/server/local/database.ts)와 [웹 실행기](../apps/checkin/server/local/web.ts)를 `npm run demo:local`로 시작한다. | [#13 DB 격리](../apps/checkin/server/local/test/database.test.ts), [E8-2 합성 QR 등록·중복 거부, 소유자 재생, 타인 거부, 시작 실패와 두 종료 신호](../apps/checkin/server/local/test/web.test.ts) | [두 회원 등록](../apps/checkin/server/local/test/member-flow.test.ts)에서 [영상 재생·공유와 로그아웃](../apps/checkin/server/local/test/member-clips.ts)까지 Chromium·WebKit으로 검증했다. |

### 최종 인계에서 구분할 결과

- **로컬 통합(통과)**: [QA-1·QA-2](history/2026-12-19.md)에서 Chromium과 WebKit으로 동시 등록, 중복 후 재등록, View clips, 준비 중 → 완료, 갱신·복귀, 접근 거부, 재생, 공유 요청·취소 및 로그아웃을 검증했다. [승인 화면](design-audit/README.md)과의 차이는 기능 검사와 구분해 기록했다.
- **현장·실기기·운영(미실행)**: 실물 QR과 성수점 7인 등록, 실제 촬영·귀속과 재생까지 걸린 시간, iPhone·Android에서 단일·복수 저장 후 사진첩 재생, VoiceOver·TalkBack 낭독, 운영 Google 로그인과 실제 저장소는 로컬 결과로 판정하지 않는다.
- **검토와 인계**: PR마다 독립 리뷰를 거치고 전체 변경을 반영한 기준에서 검사를 다시 실행한다. 실패와 미실행을 구분하고 검사가 실행되지 않았으면 원격 CI 통과로 기록하지 않는다. 배포·실물 엔진 개발·유료 서비스는 이번 범위 밖이다.

## 작업별 인수 조건

다음은 승인한 제품 동작이며 구현 결과가 아니다. 변경 시 해당 항목만 갱신한다. E4는 회원 목록, E5는 미디어 접근, D1은 [디자인 인계](design-audit/README.md)를 가리킨다.

### E6b와 E6c의 검토 범위 조정 (2026-12-14)

- E6b는 현재 구독에서 확인한 목록과 썸네일만 제공한다. 같은 촬영 시각의 항목은 DB의 정렬 순서를 그대로 유지한다. 서버와 동일한 정렬 규칙을 보장할 수 없는 문자열은 자바스크립트 순서로 거절하지 않는다. 목록 갱신, 해지, 비정상 응답과 회원 전환 검증을 유지한다. 이 단계의 내부 어댑터는 원본 재생·저장 주소 발급을 거절하고 화면에 연결하지 않는다.
- E6c-1. 원본의 재생·다운로드 주소는 현재 구독의 최신 목록에 있는 준비 완료 항목에만 용도별로 제공한다. 표시용 정리 시각을 이미 받은 파일의 공유 허가로 쓰지 않는다. 요청을 시작한 시각부터 헤더와 본문의 지연, HTTP Date의 초 미만 오차를 모두 고려하여 확실한 잔여 시간만 인정한다. 휴대폰의 시계 오차로 기한을 연장하지 않는다.
- E6c-2. 경계가 불확실하면 해당 용도로 [E5의 HEAD](clip-contract.md)에서 다시 확인한다. 재확인 자체도 지연·오류·오차를 고려한다. 그래도 남은 시간을 보장할 수 없거나 구독·목록·권한이 바뀌면 주소나 파일을 내주지 않는다. 서버 보관 기한을 연장하지 않는다. E6 화면은 E6c 검증과 병합 후에만 연결한다.

### B5a 촬영 시점에 등록된 마커와 저장 기록의 연결

- B5a-1. 인증으로 결정한 암장과 엔진이 판독한 정수 마커 번호(0~49), 신뢰할 수 있는 촬영 시작 시각으로 해당 서울 날짜에 발급한 라벨을 내부에서 찾는다. 발급 시각 ≤ 회원 등록 시각 ≤ 촬영 시작 시각이어야 하고, 같은 날짜·암장의 실제 발급 라벨에 연결된 회원만 허용한다. 수신 날짜나 파일 작성 시각, 회원이 제출한 ID나 QR로 대체하지 않는다. 엔진에 QR이나 회원 정보를 반환하지 않는다.
- B5a-2. 저장소에서 직접 확인한 객체만 기존 수신 기록에 연결한다. 최초 기록 시 귀속이 불분명하면 나중에 등록되거나 다시 수신돼도 공개하지 않는다. 같은 마커 번호를 다른 날짜에 재사용하거나 두 객체가 역순으로 도착해도 최초 귀속과 저장 기한을 유지한다. 같은 ID로 다른 회원을 가리키면 격리한다. 저장소 장애와 정상적인 미귀속을 구별한다. HTTP 및 저장소 연결은 후속 작업이며 여기서는 내부 함수와 DB만 검증한다.

### C3 원본이 도착하지 않은 썸네일

- C3-1. 현재 회원용 HTTP 목록에서 원본이 없는 준비 중 카드는 최초 썸네일 저장 확인 후 1시간 미만만 노출한다. 경계부터는 목록에 싣지 않고 이전 썸네일 주소를 통한 접근도 허용하지 않는다. 저장소 응답 중 경계를 넘는 요청도 같다. 서버 시각을 사용하며 촬영 지연이나 수신 재시도가 기한을 바꾸지 않는다.
- C3-2. 이는 완료되지 않은 카드의 표시 제한이지 파일이나 DB 기록 삭제가 아니다. 원본이 늦게 확인된 정상 클립은 같은 ID로 다시 표시하고 기존 원본 저장 시각 기준 168시간을 보장한다. 회원·격리·충돌 규칙은 유지한다. W7의 격리된 시제품이 아니라 실제 회원용 목록과 접근 경로에 적용한다.

### E6 영상함의 실제 목록 반영

- E6b-1. 영상함은 같은 출처의 GET /api/clips로 확인한 최신 목록 전체를 사용한다. [E4-3 응답 계약](clip-contract.md)을 따른 응답을 확인한 후 서울 날짜와 시간, 암장 이름을 표시용으로 변환한다. 회원 식별자를 요구하지 않는다. 인증 결과를 공유 저장소에 두지 않는다. 주소는 용도와 인코딩된 클립 ID로만 만든다. 준비 중에는 썸네일만 제공한다. 준비 항목의 가상 만료 시각이나 0초를 사용자에게 노출하지 않는다. 미디어 요청의 권한과 만료는 항상 E5의 서버가 결정한다.
- E6b-2. 처음 구독할 때와 이후 앞선 조회가 끝나고 5초마다 다시 조회한다. 한 번에 한 요청만 유지한다. 헤더와 본문 합산 10초 제한을 둔다. 불완전하거나 모순된 목록, 리디렉션, 잘못된 콘텐츠, 비정상 응답과 연결 실패는 빈 목록이 아니다. 오류와 구독 종료 시 이전 목록을 이용한 접근 안내를 폐기한다. 해지 후에는 이전 요청으로 목록을 갱신하지 않는다. 401은 로그인 재확인이 필요하다고 구분한다.
- E6-1. 개인 영상함을 열면 목록 확인 전까지 로딩 상태를 표시하고, 성공한 빈 응답에서만 빈 화면을 표시한다. 동일 클립이 준비 중에서 준비 완료가 되면 같은 카드를 유지한다. 계속 표시되는 항목은 스크롤과 선택을 유지한다. 사라진 항목은 재생·선택·저장 처리에서 제거한다. 복수 회원 간에는 활성 목록을 합치지 않는다.
- E6-2. 세션이 만료되면 사적인 화면과 준비한 파일을 폐기하고 영상함 로그인 확인으로 돌아간다. 조회 실패 시 이전 영상은 가리고 Sync paused와 Retry sync를 제공한다. 탭을 숨기거나 페이지를 떠나면 이전 데이터와 작업을 정리하고, 복귀하면 목록을 다시 확인하기 전에는 이전 영상을 표시하지 않는다. 기존 페이지 캐시 복구와 로그인 취소 흐름을 유지한다.

### B5b 엔진의 저장 완료 통지

작업 번호 B5b-1에서 [서버의 저장 확인과 수신 기록](../apps/clip-library/server/README.md)을 구현했다. B5b-2에서는 [쓰기 전용 인증과 HTTP 응답](../apps/api/README.md)을 연결해 아래 두 인수 조건을 격리 환경에서 검증했다.

- B5b-1. POST /api/engine/clip-receipts는 객체 저장을 확인할 수 있는 서버와 쓰기 전용 엔진 검증기가 모두 주입됐을 때만 조립한다. 기존 마커 조회 자격의 범위를 늘리지 않는다. 회원 세션, 조회용 엔진 자격과 출력 장치 자격으로는 기록할 수 없다. 인증된 암장에 대한 통지 한 건에는 소문자 UUID v4인 clipId와 part(thumbnail 또는 original)만 허용한다. 클라이언트가 회원, 암장, QR, 마커, 보관 시각, 주소 또는 키를 지정하지 않는다.
- B5b-2. 인증한 암장과 ID·용도로 서버가 직접 저장소에 확인을 요청한다. 실제로 저장한 객체의 암장·ID·용도와 맞는 불변 식별자, 저장 시각, 촬영 시작 시각과 마커 증거를 사용해 B5a에 위임한다. 확인 전까지 DB 연결을 점유하지 않는다. 저장 사실이나 일치 여부를 확인할 수 없는 경우에는 기록하지 않는다. 수신 기록이 커밋된 경우에만 204로 응답한다. 미귀속이나 격리 여부는 응답으로 구분할 수 없다. 인증 실패 401, 입력 오류 400, 객체 미확인 또는 불일치 409, 확인 서비스 장애나 DB 장애는 5xx다. 본문을 비우고 no-store를 적용한다. 재시도해도 최초 귀속과 기한을 유지한다.
- 이 단계는 서버에 주입하는 계약과 격리 시험까지다. 공개 서버에 쓰기 경로를 활성화하거나 운영 자격·권한을 추가하지 않는다. 실제 S3 저장소, 엔진 송신 및 실물 촬영은 별도로 검증한다.

### C9 현재 기기의 로그아웃

- C9a-1. 개인 영상함에서 이 기기의 서비스 세션만 종료한다. POST /api/session/logout에 같은 출처의 명시적 동작을 확인하고, 서버가 발급한 단일 세션만 무효화한다. 다른 기기의 세션과 Google 계정, 이미 등록한 스티커와 영상은 유지한다. DB에 보관한 세션 다이제스트로 처리하고 쿠키 원문과 회원 정보는 기록하지 않는다. 만료되었거나 이미 종료한 경우에도 같은 동작을 반복할 수 있다.
- C9a-2. 성공하면 204와 즉시 만료하는 기존 형식의 쿠키를 반환한다. 허용하지 않은 출처나 모호한 쿠키로는 세션을 변경하지 않는다. DB 오류를 성공으로 알리지 않는다. 응답은 본문과 캐시가 없다. 세션 종료 직후 이전 쿠키를 다시 보내도 세션, 목록, 미디어와 등록 API를 쓸 수 없다. 다른 세션은 계속 동작해야 한다.
- C9b. 개인 영상함의 빈 화면과 목록에서 Sign out을 제공한다. 로그아웃을 시작하면 이전 회원의 화면과 준비한 파일을 즉시 비우고 진행 중인 작업을 중단한다. 성공하면 로그인 화면으로 돌아간다. 요청이 실패하면 로그아웃되었다고 표시하지 말고 다시 시도할 수 있게 한다. 뒤로 가기나 다른 탭에서 이전 회원의 화면이 다시 나타나지 않는지 두 브라우저에서 검증한다. 공용 입구에는 계정 조작을 넣지 않는다.

### D5 영상함의 복구 안내

- D5-1. D1 최종 인계의 denied, expired, paused, downloadCanceled, failed를 영상함의 기존 복구 동작에 반영한다. 마스킹 테이프 효과는 제목에만 사용한다. 오류를 색상만으로 구분하지 않는다. 확인하지 못한 영상이 존재한다고 단정하지 않는다. 공유 취소를 저장 실패나 저장 성공으로 표시하지 않는다.
- D5-2. 320×568에서 글자를 200%로 확대해도 대화상자 제목부터 마지막 행동까지 키보드로 읽고 선택할 수 있다. 제목과 본문이 중복 낭독되지 않고, 복구 후 초점은 해당 동작으로 돌아간다. 이미 사라진 항목 대신 남아 있는 안전한 곳으로 돌려준다. 동작 감소 설정을 존중한다. 복구 버튼과 Escape의 기존 동작을 유지한다.

### E7·E8 개발 환경과 시연

- E7-1. 개발용 예시 영상은 로컬 전용 도구에서만 제공한다. 같은 임시 DB에 오늘 실제 발급·등록한 라벨과 개발 로그인 회원이 있어야 한다. 회원 ID나 스티커 코드를 임의로 넣거나 회원 등록을 건너뛰지 않는다. 촬영과 저장을 모사하면서 썸네일과 원본을 각각 recordReceipt에 전달한다. 하나의 명령으로 썸네일이 먼저 나타나고 5초 조회 주기보다 긴 간격을 두고 원본을 반영한다. 두 개 이상 준비해 복수 선택도 시험할 수 있다.
- E7-2. 개발 전용으로 합성 JPEG와 MP4만 사용하며, 발급 및 등록과 목록·미디어 권한 검사는 실제 제품 코드에 맡긴다. 미디어 읽기는 로컬에서 생성한 예시 전용 키만 허용한다. 임의 파일 경로나 외부 저장소를 열지 않는다. 공개 서버에 시험용 API를 노출하지 않는다. 운영 실행 경로와 자격, 공유 DB 또는 실제 회원 기록을 사용하지 않는다.
- E8. 별도 로컬 실행 명령은 격리한 PostgreSQL과 웹 서버만 시작한다. 실제 운영 설정과 개발자의 기존 DB를 읽거나 변경하지 않는다. 인수 시험 방법, 임시 인증서에 대한 안내, 라벨 스캔용 합성 파일과 A·B 로그인, 예시 클립 명령, 정상 종료와 임시 자원 정리 방법을 제공한다. 운영 프린터나 AWS에 연결하지 않는다. 로컬 인증서를 기기 신뢰 목록에 자동 등록하지 않는다.
- E8-1. [임시 DB 모듈](../apps/checkin/server/README.md#임시-db만-준비하기-e8-1)은 E7용 DB를 준비하고 작업이 끝나거나 실패하면 정리한다.
- E8-2. [로컬 웹 시연 절차](../apps/checkin/server/README.md#로컬-웹-시연-e8-2)에 따라 임시 HTTPS 주소로 로그인하고 합성 라벨을 등록한 뒤 예시 영상을 추가한다. Ctrl+C 또는 SIGTERM으로 종료한다.
