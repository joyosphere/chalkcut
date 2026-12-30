# 성수 입구 · P01과 K01 검토안

[제품 여정](../../../nfc-checkin-prd.md)의 F1.1·F1.2·F2.1·F3.1·F5.1을 비교한다. 승인된 제품 화면이 아니다. 저장소 루트에서 아래 명령으로 시안에 쓰는 파일만 임시 폴더에 풀어 제공한다. 검토가 끝나면 Ctrl+C로 종료한다.

```sh
preview=$(mktemp -d) &&
git archive HEAD docs/design-audit/nfc-prototype/entry/{index.html,entry.css} docs/design-audit/nfc-prototype/hold.svg \
  apps/web/public/checkin/{chalkcut-wordmark.svg,fonts/bodoni-moda.ttf,fonts/spacegrotesk.ttf,frames/rear/action-3.webp} | tar -x -C "$preview" &&
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$preview"
```

`http://127.0.0.1:8765/docs/design-audit/nfc-prototype/entry/index.html#P01`을 연다. 끝을 `#K01`로 바꾸면 현장 표식부터 본다.

- P01은 흑백 등반 사진을 고정하고, K01에서 찾을 초크 홀드와 라임색 NFC 표시를 작게 먼저 보여준다. QR은 라임색 바탕에 사방 네 칸을 비운 주소 없는 그림이다.
- K01에서는 같은 표시를 크게 보여준다. 무반응 안내는 실물에서도 읽을 수 있도록 항상 둔다. QR과 번호 입력은 없다.
- 아래 한글 영역만 시안 조작용이다. QR은 사전 로그인(H01) 또는 로그인한 회원의 영상이 있는 목록(L02)을 가정한다. 태그는 로그인 필요(C01)와 로그인 상태(C03)를 구분한다. 목적지를 표시하고 `window`에 `nfc:go` 이벤트로 `{ unit }`만 알린다. 무반응은 안내로 초점을 옮기며 이벤트를 보내지 않는다.

## 로컬 검사

루트에서 `node --test docs/design-audit/nfc-prototype/entry/entry.test.mjs`를 실행한다. Chromium과 WebKit에서 320×568, CSS 100%·200%, Tab·Enter 왕복, 직접 진입과 대역 목적지를 확인한다.

루프백에서 390×844와 320×568 두 폭 모두 가로 넘침이 없었다. Chromium에서 안전 영역을 위 44px, 아래 34px, 좌우 16px로 모사해 상단과 하단을 확인했다. 실물 크기·QR 판독·NFC·로그인·출력·영상 조회를 검증한 결과는 아니다. 다른 시안과의 연결 및 Aside 통합 검토는 DEMO에서 진행한다.
