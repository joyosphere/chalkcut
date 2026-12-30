# NFC 체크인 시안 · C01–C04
저장소 루트에서 `python3 -m http.server 8000 --bind 127.0.0.1`을 실행하고 `/docs/design-audit/nfc-prototype/tap/index.html#C01`을 연다. C02–C04도 새 탭에서 바로 열 수 있다.
모바일에서는 화면 아래로 스크롤해 대역을 조작한다. 현장 로그인은 재태그, 포스터 로그인은 첫 태그를 안내한다. 로그인한 회원으로 태그하면 바로 접수한다.
출력을 확인하면 C04를 보여준다. 다른 시안의 K01·S01·C05·C07·C08·L01·L02로 넘길 때만 조작부에 목적지를 표시하고 `nfc:go`의 `detail.unit`으로 알린다. 처음부터 다시 시작하면 이 탭의 시연 기록을 지운다.
Playwright의 Chromium과 WebKit에서 너비 320·390·844·1080px, CSS 확대와 글자 확대 각 200%, 가상 안전 영역, 키보드 이동을 확인했다. 회귀 검사는 `node --test docs/design-audit/nfc-prototype/tap/tap.test.mjs`로 실행한다.
로그인·태그·출력·영상함은 모두 대역이다. 실기기와 실제 출력은 검증하지 않았다. 통합 시연과 디자인 결정은 별도 검토로 남긴다.
