# 데모 디자인 인계 · 2026-11-22
index.html은 승인된 화면 8개를 실제 HTML에서 캡처한 로컬 보드다. 각 카드를 누르면 해당 시안이 열린다. 로그인, 스캔, 저장은 실제 서비스를 호출하지 않는다.

[포스터 사전 로그인](../../apps/web/src/features/home.tsx)은 [태그 시안](nfc-prototype/tap/index.html)의 잠금이 풀린 휴대폰과 홀드 그림, NFC 표식을 사용한다. 첫 태깅 안내는 **Tap here.**이며 현장에서 다시 태깅할 때의 **Tap again.**과 구분한다.

[현장 로그인](../../apps/web/src/features/home.tsx)은 태깅 후 로그인이 필요한 경우에만 승인된 C안을 쓴다. 라임색 바탕에 검은 워드마크와 휴대폰 그림을 놓고, 체크 표시 옆에 **Tap detected**를 쓴다. [작은 화면](../../apps/web/src/features/tap.css.ts)에서는 그림과 제목을 줄여 재태깅 안내와 흰색 로그인 버튼을 첫 화면에 유지한다.

[로그인 전 홈](../../apps/web/src/features/photos.tsx)은 [승인 시안](nfc-prototype/home/home.js)의 비정형 틀과 흑백 처리, 세로 42% 초점을 유지한다. [사진 전환](../../packages/ui/src/primitives/photo-fade.ts)은 홈에서만 이동과 확대·축소를 더한다. 동작 줄이기를 켜면 첫 장을 고정하고 포스터 로그인은 항상 정지 사진을 쓴다.

[격리 출력 안내](../../apps/checkin/src/features/print-guidance/view.tsx)는 [태그 시안](nfc-prototype/tap/index.html)의 프린터와 등 사진, [장애 시안](nfc-prototype/help/index.html)의 느낌표를 사용한다. 완료 화면에서는 스티커를 붙이기 전에 합성 이메일을 대조하도록 안내한다.

별도 자료인 [성수 NFC 정적 비교판](nfc-visual-audit.html)에서는 영상함 네 장면의 차이와 홈·오류 배치안을 비교한다. 승인 원본이나 동작하는 시제품이 아니다. 저장소 루트에서 아래 명령으로 비교 자료만 분리하고 Aside에서 `http://127.0.0.1:8765/docs/design-audit/nfc-visual-audit.html`을 연다. 확인 후 Ctrl+C로 서버를 끝내고 임시 폴더를 정리한다.

```bash
preview=$(mktemp -d) &&
git archive HEAD docs/design-audit/nfc-{visual-audit.html,visual-audit.css,wall.svg,chalk.webp} \
  apps/web/public/checkin/{chalkcut-wordmark.svg,google.svg,hold-drift.svg,fonts/*.ttf,frames/rear/action-3.webp} | tar -x -C "$preview" &&
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$preview"
```

## 성수 NFC 시제품의 홀드 (P23)

[빈 영상함](nfc-prototype/clips/README.md)의 `?review#L01`은 조작부 없이 390×844 비율로 승인본을 보여 준다. 일반 `#L01`은 화면 폭과 글자 크기에 맞춰 늘어나며, 짧은 화면에서는 아래로 스크롤한다. 이전 비교판과 제품 화면은 변경하지 않는다.

- L01에만 초크 벽 전체를 쓴다. 라임·파랑·빨강·민트·주황 홀드의 볼트를 8열 격자의 구멍 중심에 맞춘다. 격자는 하단까지 이어지고 홀드는 테이프와 첫 영상 안내를 가리지 않아야 한다.
- H02의 첫 방문·빈 목록과 P01·K01·C02·C06에는 같은 라임 홀드 하나만 쓴다. 별도 격자를 겹치지 않는다. NFC 글자는 그림에 넣지 않고 라임 표식 위에 한 줄로 둔다. 홀드 색으로 상태를 구분하지 않는다.
- H01·H03·H02의 나머지 상태, C01·C03–C05·C07·C08, L02–L05와 S01에는 홀드를 추가하지 않는다. 흑백 사진, 프린터, 영상 원색과 조작부, 흑백 라벨의 마커 여백을 보존한다.

[공통 원본](nfc-prototype/wall.mjs)만 수정하고 저장소 루트에서 `node docs/design-audit/nfc-prototype/wall.mjs > docs/design-audit/nfc-prototype/hold.svg`로 단독 그림을 다시 만든다. [로컬 검사](../harness.md)에서 승인본과 달라지면 먼저 경로·질감·색·배치를 대조한다. 새 승인 없이 기준값을 바꾸지 않는다.

[분필 홀드 32종](nfc-prototype/holds/README.md)은 2027-01-01에 [디자인 에셋으로 확정됐다](../history/decisions.md#2027-01-01). 아직 어느 화면에도 적용하지 않았으므로 위 규칙은 그대로 유효하다. 사용자가 화면별 배치를 정하면 위 규칙과 검사를 같은 변경에서 고친다.

## 판정
체크인에서 영상함으로 넘어갈 때 사진의 역할만 바뀐다. 입구와 등록은 흑백 사진과 홀드 모양으로 다음 행동을 안내하고, 영상함과 재생은 원본 색으로 실제 기록을 보여 준다. 라임은 QR, 성공·선택 상태, 현재 재생 위치에 남긴다. Bodoni는 큰 제목과 Download, Syne는 영상함 조작, Martian Mono는 시간·수치에 쓴다. 체크인 본문의 Space Grotesk까지 영상함에 섞지 않는다. 승인된 워드마크와 형태를 재설계할 필요는 없다.

| 화면 | 유지할 결정 | 구현할 때 놓치지 않을 점 |
|---|---|---|
| [회원 홈](../../apps/web/src/features/home.tsx) | [승인 시안](nfc-prototype/home/home.js)의 흑백 사진과 환영 인사 아래 **View clips**를 유지한다. | 공용 체크인 테마를 사용한다. 첫 방문과 빈 목록에만 라임 홀드를 표시하고 준비 중인 미리보기에는 **Preparing**을 붙인다. |
| 태블릿 입구 | F03, 12번 홀드, 흑백 사진 5초 페이드 | QR 주변 여백을 유지한다. 실제 체크인 주소의 인식은 현장 기기로 검증한다. |
| 로그인 | C31/S01, 왼쪽 정렬 암장명, 흰 Google 버튼 | 아이콘만 보여도 접근성 이름은 유지한다. OIDC 취소 후 복귀를 확인한다. |
| 스캔 | R03의 스캔 창 | 비교 보드의 견본 이미지는 제품 카메라가 아니다. 성공·중복·권한 거부를 구분한다. |
| 등록 완료 | F05, 체크와 완료 문구, 등에 붙인 사진 | 자동 이동하지 않는다. View clips를 누를 때만 영상함을 연다. |
| 빈 영상함 | Your clips / No clips yet. | 등록만 했을 때 선택 버튼이나 처리 점을 보여주지 않는다. |
| 목록 | 날짜-장소별 전폭 그리드, 최대 3개 sticky, 시간만 smoked glass | 소유권이 불분명한 썸네일도 다른 사람에게 먼저 노출하면 안 된다. |
| 선택·저장 | Obsidian, 현재 날짜 기준 전체 선택, Done은 선택 해제 | 준비 중 카드는 제외한다. 저장 완료를 확인할 수 없으면 완료라고 쓰지 않는다. |
| 재생 | P02/R04, 무음, 원본 비율, 여백 없는 오버레이 | 우측 여백 23px, 높이 50%, 눈금 폭 8px, 터치 영역 44px. 닫으면 같은 목록 위치로 돌아간다. |

## 검증과 남은 위험
- Impeccable 소스 검사(수정 전 5개 HTML): 27건. 저대비 후보 11건, 작은 글자 후보 7건, 숨은 사진 후보 9건. 페이드 대기 프레임은 의도한 숨김이다. 이 수치를 WCAG 합격이나 실제 화면 결함 수로 해석하지 않는다.
- Frontend Design의 서체·위계·사진 기준과 UI UX Pro Max의 터치·빈 상태·피드백 기준을 적용했다. 가독성의 남은 위험은 사진 위 메타데이터와 작은 보조 문구다. 실기기에서 가장 밝은 프레임도 확인한다.
- 로컬 Chrome: 태블릿 800×1280, 모바일 390×844. 등록 완료→빈 목록, 선택 가능한 영상 전체 선택→처리 중 제외→Done 해제, 목록→P02 열림을 확인했다. 전체 화면 캡처에서 가로 넘침 및 해당 흐름에서 JS 오류는 없었다. 캡처는 reduced motion으로 재현했다.
- 시안의 3초 클립은 조작용 fixture이며 서비스의 5초 최소 기준이 아니다. 저장 버튼은 미리보기이며 사진첩 저장을 검증하지 않았다. OAuth·동시 중복 등록·만료·현장 인식률·AWS 비용 장치도 이 감사의 통과 항목이 아니다.
