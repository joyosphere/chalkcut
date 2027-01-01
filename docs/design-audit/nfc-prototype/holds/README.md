# 분필 홀드 32종

화면에 쓸 홀드 그림이다. 2027-01-01에 사용자가 32종 전체를 [디자인 에셋으로 확정했다](../../../history/decisions.md#2027-01-01). 아직 어느 화면에도 적용하지 않았다. 현재 화면은 [P23 규칙](../../README.md)에 따라 기존 `hold.svg`와 `wall.mjs`를 계속 쓴다. 적용할 화면과 홀드를 사용자가 고르면 P23 규칙과 검사를 같은 변경에서 고친다.

저장소 루트에서 `python3 -m http.server 8765 --bind 127.0.0.1`을 실행하고 `http://127.0.0.1:8765/docs/design-audit/nfc-prototype/holds/index.html`을 열면 전체를 비교할 수 있다.

| 유형 | 이름 |
|---|---|
| 저그 | `jug-moon`, `jug-ring`, `jug-bowl`, `jug-bucket` |
| 엣지 | `edge-chip`, `edge-rail`, `edge-comma`, `edge-strata` |
| 슬로퍼 | `sloper-dome`, `sloper-loaf`, `sloper-ripple`, `sloper-saddle` |
| 핀치 | `pinch-waist`, `pinch-blade`, `pinch-arc`, `pinch-fang` |
| 포켓 | `pocket-mono`, `pocket-twin`, `pocket-eye`, `pocket-slot` |
| 볼륨과 매크로 | `volume-tri`, `volume-hex`, `macro-wing`, `macro-fork` |
| 발 홀드 | `foot-nub`, `foot-pill`, `foot-step`, `foot-gem` |
| 바위결 | `rock-crack`, `rock-drip`, `rock-flake`, `rock-boulder` |

## 사용 방법

- 그림이나 CSS 배경으로 불러온다. SVG 코드를 문서에 직접 넣으면 `id`와 스타일이 겹치므로 그렇게 쓰지 않는다. 기본색은 라임이고, 주소 끝에 `#blue`, `#orange`, `#mint`, `#red`, `#chalk`를 붙이면 색이 바뀐다. 예: `url("../holds/svg/pocket-eye.svg#mint")`
- WebKit은 이미 표시한 그림의 `#` 뒤만 바뀌면 다시 그리지 않는다. 실행 중에 색을 바꾸려면 요소를 새로 만든다.
- 어두운 바탕에만 쓴다. 밝은 면에 분필 선을 그은 그림이어서 라임이나 종이색 바탕에서는 명암이 뒤집혀 보인다.
- 좌표 46이 벽 구멍 한 칸이다. 같은 배율을 쓰면 홀드 사이의 크기 비율이 유지된다. `data-bolt`는 `viewBox` 좌표계에서 볼트의 중심이며, 벽에 배치할 때 구멍 중심에 맞춘다.
- 긴 변을 28px보다 작게 쓰지 않는다. 비교판에서 12종을 28px로 놓고 윤곽과 구멍이 구분되는지 확인했다. 나머지를 44px보다 작게 쓸 때는 먼저 눈으로 확인한다.

## 수정 방법

`svg/`를 직접 고치지 않는다. [형태](shapes.mjs)나 [그리는 방식](draw.mjs)을 고치고 저장소 루트에서 아래 명령을 실행한다. 이름을 붙이면 해당 홀드만 다시 만든다.

```bash
node docs/design-audit/nfc-prototype/holds/draw.mjs
node --test docs/design-audit/nfc-prototype/holds/holds.test.mjs
```

## 참고 자료

2027-01-01에 [Unleashed Climbing](https://unleashedclimbing.com/polyurethane-holds/), [VirginGrip](https://www.virgingrip.com/climbing-holds/), [Euroholds](https://euroholds.com/en/29-climbing-holds), [Blocz](https://www.blocz.de/en/produkte-volumen-blocz/griffe/), [Trango KHAN](https://trango.com/pages/khan-abs), [Core Climbing](https://coreclimbing.co.uk/product/coastal-mini-volume-flake-1/)의 제품 사진을 보고 반복되는 형태 유형을 골랐다. `sloper-ripple`은 [Kitka](https://kitkaclimbing.com/product/groovy-slopers-medium-pu)의 설명 문구만, `rock-drip`과 `rock-crack`은 Atomik의 [종유석](https://atomikclimbingholds.com/xxl-dripstone-tufa)과 [크랙](https://www.atomikclimbingholds.com/xxl-granite-finger-crack-sections-5-and-6-two-holds-flaring) 설명 문구만 참고했다. 사진을 따라 그리거나 변환하지 않았고, 해골·뼈·부메랑처럼 특정 제품을 떠올리게 하는 형태는 제외했다. 제품 사진은 저장소에 넣지 않는다.
