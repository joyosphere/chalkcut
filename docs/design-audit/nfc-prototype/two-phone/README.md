# 두 휴대폰으로 로그인과 재태깅 시연하기

저장소 루트에서 `python3 -m http.server 8796 --bind 127.0.0.1`을 실행하고 Aside 시크릿 탭 하나에서 [로컬 시연](http://127.0.0.1:8796/docs/design-audit/nfc-prototype/two-phone/index.html)을 연다. 위쪽 조작부에서 **Simulate tap**을 한 번 누르면 한 번 태그한 것으로 간주한다.

1. A에서 **Simulate tap → Sign in with Google → 로그인 성공**을 누른다. 첫 태그는 이미 소모됐다. **Tap again.**이 보이고 출력 기록은 비어 있어야 한다. 로그인 도중 B로 전환해도 A로 돌아와 계속할 수 있다.
2. **Simulate tap**을 다시 누른다. 가상 출력이 끝나면 완료 화면의 이메일과 아래 기록을 대조한다. **View clips**를 눌러야 빈 영상함이 열린다.
3. B에서 같은 순서로 한 장을 받고 A로 돌아와 **Simulate tap**만 누른다. 기록에 A의 M01, B의 M02, A의 M01이 차례로 남는다. 출력 대기 중인 회원의 추가 태그는 무시한다.

새로고침하면 두 회원의 로그인과 출력 기록이 모두 사라진다. 합성 계정과 화면만 쓰며 휴대폰 운영체제, 실제 태그·로그인·출력은 시험하지 않는다. `node --test docs/design-audit/nfc-prototype/two-phone/two-phone.test.mjs`로 Chromium에서 검사한다. 같은 명령 앞에 `WEBKIT=1`을 붙여 WebKit에서도 확인한다.
