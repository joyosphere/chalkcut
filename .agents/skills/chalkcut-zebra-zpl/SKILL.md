---
name: chalkcut-zebra-zpl
description: ChalkCut ZD421용 ZPL 생성과 검토, 스티커의 마커·로고·이메일 배치, 라벨 미리보기와 인쇄 오류 조사에 사용한다.
---

# ChalkCut 스티커 검사

[시험 라벨 생성기](../../../apps/checkin/server/src/render-trial-label-zpl.ts)와 [인수 검사](../../../apps/checkin/server/test/render-trial-label-zpl.test.ts)를 먼저 대조한다. 아래 치수는 T15 합성 견본에 적용한다. [label-ops](../label-ops/SKILL.md)는 단위 변환과 정적 검사에만 쓴다. 원본의 TCP 출력 예제와 벤치마크 명령은 이 프로젝트에서 실행하지 않는다.

## 로컬 검사

저장소 루트에서 다음 명령을 실행한다. 임시 폴더에 [펌웨어 견본](../../../firmware/esp32-s3/label.mjs)을 만들고 라벨만 추출한다.

```sh
(
  set -eu
  export TRIAL_DIR="$(mktemp -d)"
  echo "$TRIAL_DIR"
  for size in 72 76; do
    mkdir "$TRIAL_DIR/$size"
    file="$TRIAL_DIR/$size/label.h"
    node firmware/esp32-s3/label.mjs "$size" "$file"
    node -e 'const s = require("node:fs").readFileSync(process.argv[1], "utf8"); process.stdout.write(JSON.parse(s.match(/^#define LABEL (.+)$/m)[1]))' "$file" > "$TRIAL_DIR/$size.zpl"
    node .agents/skills/label-ops/scripts/label-cli.mjs lint "$TRIAL_DIR/$size.zpl" --dpi 203
  done
  node --test firmware/esp32-s3/test/labels.test.mjs
)
```

- ZD421은 203dpi(8 dots/mm)다. 100mm 정사각형은 `^PW800^LL800`이다. 한 장에 `^XA`와 `^XZ`가 한 쌍이고 `^PQ1`이 한 번인지 확인한다.
- 로고는 (244,20)에서 312×32 dots다. 마커는 72mm일 때 (112,100)에서 576×576, 76mm일 때 (96,84)에서 608×608이다. `^GFA`의 행 바이트 수와 반복 행을 펼친 크기를 확인한다. 이메일은 `^FH_`와 16진수로 복원해 특수문자와 줄바꿈 위치를 확인한다.
- [MCP 설정](../../../docs/agent-instructions.md#zpl-검사)을 확인하고 로컬 ZPLab의 `validate_zpl`로 치수·개수·경고를 확인한다. `^GF`가 부분 지원되므로 원본을 재내보내기로 덮어쓰지 않는다. 정적 검사만으로 그래픽의 모양과 글자 잘림을 판정하지 않는다.

## 미리보기와 장비

Labelixa는 외부 서비스다. 위 명령으로 새로 만든 합성 ZPL만 `zpl_validate`와 `zpl_preview`에 보낸다. 실제 회원 정보, 현장 데이터, 작업 ID와 헤더는 보내지 않는다. `dpmm=8`, `width_in=height_in=3.937007874`로 지정하고 800×800 이미지에서 로고, 마커 8행과 주소 세 줄을 확인한다. 명령어 조회는 `zpl_command_help`를 쓴다. 할당량이 소진되면 로컬 검사 결과와 미확인 항목을 구분한다.

실물 출력은 서버 → ESP32-S3 → USB-B → ZD421 경로를 따른다. [스테이션 스킬](../chalkcut-esp32-firmware/SKILL.md)에 따라 별도 승인 전에는 장치를 열거나 출력하지 않는다. 덮개 열림, 용지 소진, 분리나 재부팅으로 결과가 불명확하면 재전송을 멈추고 시도 기록과 실물을 대조한다.
