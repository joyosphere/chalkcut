# 성수 체크인 복구 시안 · C05–C08
저장소 루트에서 아래 명령을 실행하고 `http://127.0.0.1:8765/docs/design-audit/nfc-prototype/help/index.html#C05`를 엽니다. 검토가 끝나면 Ctrl+C로 서버를 끄고 임시 폴더를 정리합니다.
```bash
preview=$(mktemp -d) &&
git archive HEAD docs/design-audit/nfc-prototype/help/{index.html,help.css,help.js} docs/design-audit/nfc-{chalk.webp,prototype/hold.svg} \
  apps/web/public/checkin/{chalkcut-wordmark.svg,fonts/bodoni-moda.ttf,fonts/spacegrotesk.ttf,frames/rear/action-3.webp} | tar -x -C "$preview" &&
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$preview"
```
영어 화면 아래에서 상황을 다시 선택합니다. C05는 영상 유무와 분실 신고를, C06은 스테이션 복귀 후 무반응을 확인합니다. C07과 C08에서 직원 확인 전후에 재태깅 결과를 비교합니다.
직원 확인과 태깅, 출력, 영상함은 모두 대역입니다. 다른 단위로 넘어가면 조작 영역에 도착지를 표시하고 `nfc:go`로 `detail.unit`을 보냅니다. 배치는 통합 검토에서 비교합니다.
`node --test docs/design-audit/nfc-prototype/help/help.test.mjs`는 Chromium과 WebKit에서 동작을 검사합니다. 실기기나 실제 출력·영상 귀속을 검증하지 않습니다.
