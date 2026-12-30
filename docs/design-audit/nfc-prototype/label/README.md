# S01 · 100×100mm 흑백 라벨 견본

[재방문 여정 F1.3과 R4](../../../nfc-checkin-prd.md)의 C03 → S01 → C04 중 실물 라벨의 배치만 검토한다. 다음 명령으로 저장소 루트에서 필요한 파일만 분리해 제공한다. 검토 후 Ctrl+C로 종료한다.

```sh
preview=$(mktemp -d) &&
git archive HEAD docs/design-audit/nfc-prototype/label/{index.html,label.css} \
  apps/web/public/checkin/{chalkcut-wordmark.svg,fonts/spacegrotesk.ttf} | tar -x -C "$preview" &&
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$preview"
```

`http://127.0.0.1:8765/docs/design-audit/nfc-prototype/label/index.html#S01`을 연다.

- 02안과 같은 워드마크(폭 39%)와 견본 무늬 하나(폭 71%)를 쓴다. 긴 주소에서 위아래 여백이 약 4.1%였던 02안을 참고해 사방 4% 이상을 검사한다. 실물 마커 규격이나 인식 기준이 아니다.
- 검증된 Google 이메일은 합성 주소로 대신한다. **긴 주소 보기**를 끄고 켜도 마커는 움직이지 않는다. 긴 주소는 끝의 `.com`만 다음 줄에 남지 않도록 `@` 앞에서 나눈다.
- **출력 확인 대역 · C04**를 누르면 목적지를 표시하고 `window`에 `nfc:go`로 `{ unit: 'C04' }`만 보낸다. 미리보기 자체는 출력 확인이 아니다. 인쇄용 화면에서는 한글 설명과 조작부를 숨긴다.

## 로컬 검토

루트에서 `node --test docs/design-audit/nfc-prototype/label/label.test.mjs`를 실행한다. Chromium과 WebKit에서 320×568, CSS 200% 확대, 390×844 전폭, Tab·Space·Enter, 주소 전체와 여백을 확인했다. Chromium에서 안전 영역을 위 44px, 아래 34px, 좌우 16px로 모사했을 때 가로 넘침이 없었다.

Chromium의 인쇄용 PDF는 282.96pt 정사각형 한 장이었다. 실물 출력·인식·접착, 실제 계정과 주소 노출, 기기별 안전 영역은 검증하지 않았다. [실물 비교 시험](../../../demo-handoff.md#마커-비교-시험)과 Aside 통합 검토는 별도다.
