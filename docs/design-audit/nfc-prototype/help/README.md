# 성수 체크인 복구 시안 · C05–C08
저장소 루트에서 아래 명령을 실행하고 `http://127.0.0.1:8765/docs/design-audit/nfc-prototype/help/index.html#C05`를 엽니다. 검토가 끝나면 Ctrl+C로 서버를 끄고 임시 폴더를 정리합니다.
```bash
preview=$(mktemp -d) &&
git archive HEAD docs/design-audit/nfc-prototype/help/{index.html,help.css,help.js} docs/design-audit/nfc-{chalk.webp,prototype/hold.svg} \
  apps/web/public/checkin/{chalkcut-wordmark.svg,fonts/bodoni-moda.ttf,fonts/spacegrotesk.ttf,frames/rear/action-3.webp} | tar -x -C "$preview" &&
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$preview"
```
영어 화면 아래에서 상황을 다시 선택합니다. C05는 완료 주소를 다시 연 상태입니다. 영상 유무를 바꿔 View clips를 누르거나 분실·훼손 시 스테이션으로 돌아갑니다. C06은 복귀 후 무반응을 확인합니다. C07과 C08은 같은 데스크 문의 초안을 보여 줍니다. 직원 확인 절차는 없습니다.
태깅, 출력, 영상함은 모두 대역입니다. ‘스테이션으로 복귀’ 후 ‘새로 태깅’을 누르면 C05·C07·C08은 기존 무늬로 재출력하고 C06은 새 작업을 접수하는 예시입니다. 도착지는 조작 영역과 `nfc:go`의 `detail.unit`으로 확인합니다. 실제 화면 간 이동은 [통합 시연](../demo/README.md)에서 검토합니다.
`node --test docs/design-audit/nfc-prototype/help/help.test.mjs`는 Chromium과 WebKit에서 동작을 검사합니다. 실기기나 실제 출력·영상 귀속을 검증하지 않습니다.
