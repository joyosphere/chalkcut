# E2P · ZD421 합성 라벨 단일 전송 시험

[ESP-IDF v5.5.7](https://github.com/espressif/esp-idf/releases/tag/v5.5.7)의 USB Host를 쓴다. [6.x에서 분리된 USB 의존성](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/migration-guides/release-6.x/6.0/peripherals.html)을 승인하면 버전을 재검토한다. 격리한 `IDF_TOOLS_PATH`로 SDK에서 `bash install.sh esp32s3`와 `. ./export.sh`를 실행한 뒤 이 디렉터리에서 검사한다.
Node.js 26.15.1에서 [체크인 서버 생성기](../../apps/checkin/server/src/render-trial-label-zpl.ts)를 빌드할 때만 호출한다. [두 합성 작업](label.mjs)은 각각 이미지 하나에 고정한다. 같은 후보를 다시 빌드해도 ID와 시도 키는 바뀌지 않는다.

```sh
set -e
out=$(mktemp -d)
for w in 72 76; do
  idf.py -B "$out/$w" -D SDKCONFIG="$out/$w/sdkconfig" -D TRIAL_MM="$w" build
  python test/layout.py "$out/$w"
  cc -std=c11 -Wall -Wextra -Werror -Imain -Itest -I"$out/$w" main/trial.c test/host.c -o "$out/$w/host"
  "$out/$w/host"
done
TRIAL_DIR="$out" node --test test/labels.test.mjs
```

## E2V 작업별 응답

기본 검사에 이어 라벨과 해석기를 호스트에서 먼저 검증한다. 보드 앱에 연결하는 선택 사항은 [E2U](#e2u-usb-응답-관찰)에 있다.

```sh
for w in 72 76; do
  dir="$out/v$w"
  mkdir "$dir"
  node label.mjs "$w" "$dir/label.h" chalkcut_e2v
  cc -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$dir" main/trial.c test/host.c -o "$dir/host"
  "$dir/host"
done
TRIAL_DIR="$out" node --test test/response.test.mjs
```

- [Zebra `^FN`](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-fn.html)으로 합성 주소 첫 줄에 번호 1을 붙인다. [`^HV`](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-hv.html)로 같은 36바이트를 `JOB[UUID]\r\n` 형식으로 요청한다. `^PQ1`을 유지한다. [실물에서 ID 응답을 관찰](T17.md#e2r-usb-응답과-라벨-배출)했지만 급지 정지와의 선후는 미확인이다.
- [호스트 대역](test/host.c)이 시도 저장소와 USB 전송, 시각을 모의한다. 요청과 라벨 마지막 전송, `~HS` 전송이 끝난 시각을 구분하고 마지막 시각부터 3초 미만, 누적 256바이트까지 관찰한다. 두 응답의 시작과 끝이 같은 묶음에 있으면 시각이 같을 수 있다. 0은 미관측이다.
- `window`는 시간 경계다. 무응답도, 작업 ID 일치와 상태 세 줄 수신 후 추가 응답이 없는 경우도 여기에 해당한다. `partial`은 잘림, `limit`은 바이트 한도, `usb`는 전송 오류나 분리다. 중복·불일치·형식 오류도 즉시 중단한다. 응답 원문을 남기거나 출력 완료로 판정하거나 재전송하지 않는다. [앱 연결과 실측 조건](T17.md#e2v-작업별-응답)을 별도로 확인한다.

## E2U USB 응답 관찰

`JOB_RESPONSE=ON`으로만 작업별 응답을 관찰한다. [100Hz 가상 시계와 SDK 대역](test/usb.c)으로 [실제 수신 코드](main/main.c)와 해석기를 함께 실행한다. 장비에는 접근하지 않는다.

기본 검사에 이어 규격마다 새 빌드 디렉터리를 사용한다. CMake에 저장된 옵션을 재사용하지 않는다. `VIDEO_SYNC`와 `JOB_RESPONSE`를 함께 켜면 구성을 거부한다.

```sh
for w in 72 76; do
  dir="$out/usb$w"
  idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D TRIAL_MM="$w" -D JOB_RESPONSE=ON build
  python test/layout.py --response "$w" "$dir"
  cc -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$dir" main/trial.c test/host.c -o "$dir/host"
  "$dir/host"
  cc -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$dir" main/trial.c test/usb.c -o "$dir/usb"
  "$dir/usb"
done
```

- [USB Host](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/usb_host.html)의 비동기 전송에는 자체 시간 제한이 없다. [부팅 후 단조 시각](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/esp_timer.html)으로 요청 처리 시작과 라벨 마지막 OUT, `~HS` OUT 완료 콜백을 각각 `request_us`, `out_us`, `status_out_us`에 기록한다. 마지막 시각부터 3초 미만, 누적 256바이트까지 관찰한다. 대기 해제와 로그 처리는 더 늦을 수 있다.
- `hv`와 `hs`의 `first_us`·`end_us`는 첫 바이트와 마지막 경계를 받은 IN 콜백 시각이다. 합쳐져 오면 같을 수 있고 0은 미관측이다. `match`는 ID 일치 여부, `frames`는 상태 줄 수다. 원문을 남기지 않는다. 쌍을 받아도 중복을 살핀다. 빈 패킷은 같은 마감 안에서 다시 읽고 마감 시각부터 도착한 데이터는 제외한다.
- `window`는 줄 경계에서 마감한 경우다. 무응답, ID만 도착하거나 상태 한 줄만 온 경우도 포함한다. 작업 ID 일치와 상태 세 줄을 모두 관찰하고 마감한 기록은 `match=1 frames=3 stop=window`다. `partial`은 줄 중간에서 마감한 경우다. `limit`은 256바이트 소진 또는 초과, `malformed`는 형식 오류, `duplicate`는 중복, `mismatch`는 ID 불일치다.
- `usb`는 분리, 제출·완료·이벤트 처리 또는 대기 중인 전송 정리 실패다. [정지와 비우기](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/usb_host.c) 뒤에도 완료 콜백 전에는 버퍼를 재사용하지 않는다. 관찰 마감은 기본 앱의 `USB timeout` 경고와 구분한다. [실측 조건](T17.md#e2u-usb-응답-관찰)을 따르며 출력 완료로 판정하거나 재전송하지 않는다.

## E2N USB 전송 중단

위 두 규격의 기본·응답 앱을 빌드한 뒤 [100Hz 가상 시계](test/interrupted.c)로 실제 전송 코드를 검사한다. 라벨의 각 조각과 `~HS` 송신(OUT), 응답 수신(IN)마다 3초 대기 초과·정지 실패·분리를 재현한다.

```sh
for w in 72 76; do
  dir="$out/$w"
  cc -std=c11 -Wall -Wextra -Werror -Imain -Itest -I"$dir" main/trial.c test/interrupted.c -o "$dir/interrupted"
  "$dir/interrupted"
  dir="$out/usb$w"
  cc -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$dir" main/trial.c test/interrupted.c -o "$dir/interrupted"
  "$dir/interrupted"
done
```

- 두 앱은 분리를 감지하면 정리 요청을 생략하고 [정지 성공 뒤에만 비운다](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_host.h#L544-L562). [완료 콜백까지](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_types_stack.h#L148-L150) 버퍼를 재사용하지 않는다. 콜백이 오지 않으면 대기가 계속될 수 있다. 시도 기록을 유지하고 자동으로 다시 보내지 않는다.
- [엔드포인트 설명자](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_types_ch9.h#L486-L529)의 IN `wMaxPacketSize`가 [USB 2.0 §5.8.3](https://www.usb.org/document-library/usb-20-specification)의 Full Speed 벌크 전송 크기(8·16·32·64바이트)인지 확인한다. 상위 예약 비트가 켜진 값도 거부한다.
- IN은 [요청량을 채우거나 짧은 패킷을 받으면 완료된다](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_types_stack.h#L202-L203). 취소 시 [수신량이 0일 수 있어](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/hcd_dwc.c#L2555-L2563) 응답 앱은 최대 패킷 하나씩 요청한다. 첫 콜백 시각을 남기고 기존 3초·누적 256바이트 한도를 유지한다. 기본 앱의 단일 256바이트 조회와 [실측 한계](T17.md#e2n-usb-전송-중단)를 구분한다.

## E2M 인쇄 시험과 영상 표시

위 `JOB_RESPONSE=ON` 빌드와 USB 검사에만 [전후 표시](main/video.c)를 연결했다. 기본 앱은 표시하지 않는다. 아래 영상 전용 앱은 프린터 없이 보정할 때 사용한다.

1. [앱 범위와 미실측 조건](T17.md#e2m-인쇄-시험과-영상-표시)을 먼저 대조한다. 장비·촬영·인쇄를 각각 승인받은 뒤 허브 한 명이 같은 부팅에서 D6와 배출구 기준선만 연속 촬영하고 리셋 없이 UART 로그를 수집한다. 작업 ID와 `ZD421 ready`를 확인한 뒤 승인된 한 번만 요청한다. 아래 영상 전용 앱의 재부팅 절차를 섞지 않는다.
2. `request_us`는 시도 저장 전이다. 저장 후 `init` 소등과 `start` 두 번을 마치고 마지막 소등에서 200ms를 기다린 뒤 라벨을 전송한다. 시작에 실패하면 시도는 남기고 전송하지 않는다. 전송 거부·중단 또는 수신 관찰 종료 후 `end` 세 번을 표시한다. USB 콜백 시각과 `~HS` 완료부터 3초인 수신 마감은 표시 시간과 분리한다.
3. 마지막 소등과 배출 관찰이 모두 끝날 때까지 기록한다. 아래 영상 동기화 2~4의 11줄과 프레임 대조 방법을 따르되 1초 간격 대신 실제 USB 시험 구간을 쓴다. `E2M`의 작업 ID와 `request_us`를 대조한다. `markers=complete`는 표시 절차만 마쳤다는 뜻이다. `invalid`, 기록 누락, 재부팅 또는 표시 불일치는 시각 근거에서 제외한다. 라벨 전송 도중 중단하면 `E2V` 관찰 로그가 없을 수 있다.
4. [RMT 전송](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/rmt.html)은 비동기다. 대기 실패 후 첫 정지나 소등 시도 후 정지가 실패하면 파형을 다시 쓰거나 자원을 해제하지 않는다. 표시 오류가 USB 결과를 바꾸지 않는다. 재전송하지 않는다.

## E2F 용지 보충 시험 준비

`PAPER_REFILL`의 기본값은 `OFF`다. 위 기본·응답 검사에 이어 **새 디렉터리**에서만 아래 조합을 쓴다. 이전 빌드의 CMake 캐시를 재사용하지 않는다. 100×100mm 라벨에서 76mm는 마커 폭이다.

```sh
dir="$out/refill76"
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D TRIAL_MM=76 -D JOB_RESPONSE=ON -D PAPER_REFILL=ON build
python test/layout.py --response refill76 "$dir"
for test in host interrupted usb; do
  cc -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$dir" main/trial.c "test/$test.c" -o "$dir/$test"
  "$dir/$test"
done
TRIAL_DIR="$out" node --test test/*.test.mjs
```

다음은 **별도 승인 후 허브 한 명만** 수행할 실물 절차다. 위 검사는 장비를 사용하지 않는다.

1. [보존·복구 절차](#장비-담당-에이전트의-진입과-중단-절차)에서 대상 보드, 직전 8MiB 사본 두 개의 일치, 복원 가능 여부와 프린터 원래 설정을 확인한다. [이번 앱 범위와 해시](T17.md#e2f-용지-보충-시험-준비)로 전체 바이트를 대조한다. 기존 시도(특히 `verify72`·`verify76`)가 보존되고 `refill76`이 없으며 대기 작업과 자동 배출이 없어야 한다. 불일치나 확인 불가 시 중단한다.
2. 장비 쓰기·촬영·출력·보충을 각각 승인받고 [전후 표시](#e2m-인쇄-시험과-영상-표시)와 같은 부팅에서 새 ID와 `ZD421 ready`를 확인한다. 초기 용지 상태를 기록하고 한 번만 요청한다. 처음부터 용지가 없었다면 인쇄 중 소진은 미실행이다.
3. 요청 전부터 소진·보충·재개를 거쳐 급지가 멈추고 대기 작업이 없음을 확인할 때까지 연속 관찰한다. 추가 전송 없이 보충 전후에 나온 완전한 라벨·일부 인쇄·빈 용지를 순서대로 세고 ID와 내용을 대조한다. USB 전송 내역과 구분해 잔여 출력과 자체 재인쇄 가능성을 기록한다.
4. 관찰 시작·종료와 배출구가 연속으로 확인된 구간에만 0장을 기록한다. 가림·기록 공백은 수량 미확인으로 남긴다. 연결 유실, 재부팅, 관찰 중단, 예상 밖 출력·ID 불일치나 잔여 작업이 있으면 더 조작하지 않는다. 재전송·키 삭제 없이 C08을 유지한다.

## E2T 수동 급지 없는 두 번째 시험

허브는 [E2F](#e2f-용지-보충-시험-준비)와 E2T를 한 번씩 요청했다. [보충 뒤 재인쇄](T17.md#용지-부족-경고와-보충-후-재인쇄)를 관찰했다. 두 작업은 다시 보내지 않는다. 두 번째 앱은 별도 작업 한 건만 담는다. `PAPER_REFILL_NEXT`는 기본값이 `OFF`다. 위 검사에 이어 캐시가 없는 새 디렉터리에서 빌드한다. 두 선택을 함께 켜거나 76mm 응답 앱 외에 두 번째 작업을 지정하면 빌드를 거부한다.

```sh
dir="$out/refill76next"
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D TRIAL_MM=76 -D JOB_RESPONSE=ON -D PAPER_REFILL_NEXT=ON build
python test/layout.py --response refill76next "$dir"
for test in host interrupted usb; do
  cc -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$dir" main/trial.c "test/$test.c" -o "$dir/$test"
  "$dir/$test"
done
TRIAL_DIR="$out" node --test test/*.test.mjs
```

아래는 두 요청의 시험 절차다. 실제 관찰 범위는 [실물 기록](T17.md#e2t-수동-급지-없는-두-번째-시험)에서 확인한다. 추가 조작은 보류한다. **실물은 허브 한 명만 맡는다.** 촬영·출력·앱 기록·용지 보충과 재개는 각각 검토와 별도 승인을 거친다. 두 시험에서 FEED, 설정 변경, 임의 리셋, 자동 연속 출력과 재전송을 금지한다.

1. **첫 요청은 실행했다.** 첫 앱의 부팅에서 [첫 ID](T17.md#e2f-용지-보충-시험-준비)와 `ZD421 ready`, 용지 두 장과 빈 대기열을 확인한다. [전후 표시](#e2m-인쇄-시험과-영상-표시) 절차로 요청 전부터 배출과 점멸이 끝날 때까지 기록한다. 첫 요청은 한 번으로 제한한다.
2. **사람이 확인한 뒤에만 다음 앱을 검토한다.** 첫 ID와 내용이 맞는 완전한 한 장, 급지 정지, 한 장 남음, 대기·잔여 작업 없음을 모두 확인하고 첫 작업의 ID·시도 기록·영상과 로그를 보관한다. 소진·경고, 연결 유실, 재부팅, 관찰 공백이나 실물 결과 불명이 있으면 다음 앱으로 넘어가지 않는다. 이 확인은 합성 시험에만 쓰며 C08 판정을 바꾸지 않는다.
3. 앱 교체를 따로 승인받으면 [보존·복구 절차](#장비-담당-에이전트의-진입과-중단-절차) 1~4에 따라 프린터를 분리하고 보드와 프린터 원래 설정, 복구 방법, 직전 8MiB 사본 두 개의 일치를 확인한다. 기존 시도와 `refill76`의 값·CRC, `refill76next` 부재를 확인한다. [두 번째 앱 범위](T17.md#e2t-수동-급지-없는-두-번째-시험)만 교체하고 부팅 전에 전체 바이트와 시도 보존을 대조한다. 불일치나 확인 불가 시 중단한다.
4. 두 번째 앱의 부팅에서도 1번과 동일하게 기록한다. 이전 시도 보존과 새 ID의 `ZD421 ready`, 잔량과 빈 대기열을 다시 확인한 뒤 한 번만 요청한다. 부팅별 UART와 D6·배출구 영상을 따로 대조한다. 처음부터 빈 상태, 인쇄 도중 확인한 소진, 완료 뒤 경고, 증거 부족을 구분한다. 보충 뒤에는 추가 요청 없이 잔여 출력과 자체 재인쇄를 관찰한다. 응답만으로 완료를 판정하지 않는다.

## E2L 영상 동기화

위 기본 빌드에 이어 새 디렉터리에서만 `VIDEO_SYNC=ON`을 지정한다. CMake는 값을 기억한다. `chalkcut_e2l`은 부팅마다 한 번 실행하며 라벨 생성기, USB 호스트, 시도 저장소, BOOT 입력 처리를 포함하지 않는다. 프린터는 분리해 둔다.

```sh
idf.py -B "$out/sync" -D SDKCONFIG="$out/sync/sdkconfig" -D VIDEO_SYNC=ON build
for w in 72 76; do python test/video.py "$out/$w" "$out/sync"; done
cc -std=c11 -Wall -Wextra -Werror test/video.c -o "$out/video"
"$out/video"
```

[v1.1 회로도 2쪽](https://dl.espressif.com/dl/schematics/SCH_ESP32-S3-DevKitC-1_V1.1_20221130.pdf#page=2)의 D6(SK68XXMINI-HS)는 GPIO38에 연결된다. GPIO48을 쓰는 초기판은 제외한다. [부품 자료 5~8쪽](https://www.rose-lighting.com/wp-content/uploads/sites/53/2020/05/SK68XX-MINI-HS-REV.04-EN23535RGB-thick.pdf#page=5)에 맞춰 20MHz [RMT](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_driver_rmt/include/driver/rmt_tx.h)로 GRB 24비트를 상위 비트부터 보낸다. 0과 1의 고·저 시간은 각각 0.30/0.95µs와 0.70/0.55µs이고 앞뒤에 100µs씩 낮게 유지한다. 회로도의 3.3V는 자료의 전원 범위(3.7~5.5V) 밖이다. 전압을 바꾸지 않는다. [점등은 관찰했다](T17.md#e2l-영상-동기화). 실제 장착 부품과 발광 지연 상한은 미확인이다.

1. [실물 기록과 승인 조건](T17.md#e2l-영상-동기화)을 먼저 확인한다. 별도 승인 후 한 화면에 D6와 배출구 기준선만 담는다. 사람·회원 정보·화면은 제외한다. 프린터를 분리하고 촬영부터 시작한다. 5의 리셋 없는 UART 로그 수집을 시작한 뒤 부팅까지 별도 승인된 경우에만 RESET을 한 번 눌러 `E2L offline`을 확인한다. 포트를 열면서 이미 부팅했다면 다시 누르지 말고 중단한다. 마지막 소등 뒤까지 영상과 로그를 연속 기록한다. BOOT는 누르지 않는다.
2. `E2L offline` 뒤 `init` 소등, 200ms 뒤 `start` 녹색 두 번, 1초간 소등 후 `end` 세 번과 최종 소등을 확인한다. 각 점등과 사이의 소등은 200ms씩 대기한다. 정상 기록은 11줄과 `E2L done`이다. `step`과 `on`별로 부팅 후 단조 시각 `pre_us`(전송 요청 직전)와 `post_us`(완료 대기 직후)를 짝짓는다. 실제 빛이 바뀐 시각은 별도로 확인해야 한다.
3. 각 변화 직전과 직후 프레임의 실제 표시 시각(PTS) 구간을 기록한다. 앞뒤 점등의 영상 구간을 보드 전송 구간과 대응시켜 시계 차이를 선형 보간하고 나머지 변화와 대조한다. 프레임 간격·노출·행별 판독·보간 잔차와 별도 검증한 발광 지연 상한을 오차에 포함한다. 지연 상한이 없거나 구간이 겹치면 선후를 판정하지 않는다.
4. 로그·프레임 누락, 재부팅, 시각 역전, 표시 불일치, `err`가 0이 아닌 경우나 `E2L failed`가 나오면 중단한다. 전송 거부 또는 100ms 대기 만료 시 채널을 정지한 뒤 가능하면 `abort`로 소등만 한 번 시도한다. 소등을 보장할 수 없으므로 해당 영상을 판정에서 제외하고 원인을 확인한다.

## 장비 담당 에이전트의 진입과 중단 절차

1~5는 스테이션 앱의 기록 절차다. E2P는 앱 범위 `0x110000–0x14bfff`를 확인하고 6~7의 인쇄 절차를 따른다. E2L은 1~4의 보존·복구 조건을 따르되 [별도 앱 범위](T17.md#e2l-영상-동기화)를 재확인하고 5의 로그 관찰과 위 촬영 절차의 별도 승인된 부팅만 진행한다.

[ESP32-S3-DevKitC-1 v1.1](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html) N8R8에서 Mac은 CP2102N UART로 보드 전원·관리·로그만 맡는다. 네이티브 USB OTG는 ZD421 호스트로 쓴다. USB 포트가 주변기기에 5V를 공급한다고 가정하지 않는다. [실물 기록](T17.md)의 배선은 시험용이다.

1. [장비 담당자 한 명만](../../docs/nfc-checkin-plan.md#7단계-실물-시험과-중단-조건) 대상 보드와 UART 포트 독점, 프린터 원래 설정과 복원 방법을 확인한다. 보드별 첫 쓰기 전에 8MiB 전체 사본 하나를 보관한다. 복구할 수 없으면 쓰지 않는다.
2. 승인된 앱의 SHA-256과 `flasher_args.json`의 배치를 대조한다. 부트로더·파티션 표·앱을 함께 쓰는 `idf.py flash`는 금지한다. 원래 앱과 데이터, 시험 NVS(`0x210000–0x215fff`)와 시도 기록을 보존한다.
3. 프린터 USB는 계속 연결해 둔다. `port`에 확인한 UART 포트를 지정하고 `<app>.bin`을 승인된 파일로 바꾼다. [두 케이블 시험](../../docs/history/2027-01-01.md#스테이션-상태등과-기록-속도)에서 460800baud 이상에서 오류가 발생해 긴 앱 기록에는 115200baud를 쓴다. 230400baud는 짧은 진단에만 쓴다. 실행 중에는 스테이션 UART0과 Mac을 모두 9600 8N1로 맞춘다. [esptool 4.14.0](https://docs.espressif.com/projects/esptool/en/release-v4/esp32s3/esptool/basic-commands.html#compression)은 기본으로 압축한다. **실제 기록 직전에 사용자에게 알리고** 앱만 기록한다.

   ```sh
   esptool.py --chip esp32s3 -p "$port" -b 115200 --before default_reset --after hard_reset write_flash --flash_mode keep --flash_freq keep --flash_size keep 0x110000 "<app>.bin"
   ```

4. [칩이 계산한 MD5 해시 대조](https://github.com/espressif/esptool/blob/v4.14.0/esptool/cmds.py)에서 `Hash of data verified`를 확인한다. [종전 실측](T17.md#스테이션-격리-시험-앱) 18~19초는 새 속도의 기준으로 쓰지 않는다. 해시 불일치나 연결 실패 시 중단한다. 부팅과 NVS를 확인하고 별도 승인 후 사본의 앱 섹터만 복원해 대조한다.
5. 스테이션 앱은 기록 후 자동으로 재부팅한다. 포트를 열어도 리셋될 수 있어 기존 연결을 유지한다. 빈 포트에서만 스테이션 앱은 [설정 순서](#설정과-시작-순서)를 따르고 E2P와 E2L은 `idf.py monitor --no-reset`(콘솔 115200bps)으로 로그를 본다. E2P는 작업 ID와 `ZD421 ready`를 확인한다. BOOT를 놓았다 누르면 한 건을 요청하므로 자동으로 누르지 않는다.
6. 승인된 요청은 `chalkcut_e2p`에 시도를 먼저 저장한다. 전송 전후 여유 힙과 부팅 이후 최소 여유 힙을 기록한다. [`~HS` 응답](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-hs.html)은 한 번의 IN에 세 줄의 경계가 모두 있으면 `framed=1`이다. 본문은 남기지 않는다.
7. 분리, 3초 USB 대기 초과, 기록 공백, 수량·내용 불일치가 있으면 중단한다. 재전송하지 않고 실물과 기록을 대조한다. 다음 후보는 별도 확인 후에만 진행한다. USB 결과나 응답으로 출력 완료나 작업 만료를 판정하지 않는다.

## E3N 격리 시험 토큰

[스테이션 인증](../../docs/nfc-checkin-plan.md#스테이션-인증)에 쓸 [저장 모듈](main/station_token.h)만 기본·응답 앱과 함께 컴파일한다. 부팅·출력 경로에서는 호출하지 않는다. 공통 앱에 기본값을 넣지 않는다.

- 호출자가 시험 NVS를 초기화하고 읽기와 변경을 한 번에 하나씩 요청한다. 별도로 생성한 무작위 32바이트를 소문자 16진 ASCII 64자로 표현한다. 작업 ID와 구분하고 접두어나 끝의 널 문자 없이 `cc_station/bearer`에 그대로 저장한다. 서버가 해시할 대상도 같은 64바이트다.
- [ESP-IDF NVS](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/storage/nvs_flash.html)에서 매번 새로 읽는다. 읽기 성공 시 65바이트 버퍼 끝에 널 문자를 붙인다. 키가 없거나 길이·문자·저장소 오류가 있으면 버퍼를 비우고 오류를 반환한다. 형식이 맞는 다른 토큰을 판별하려면 서버 검증이 필요하다.
- 쓰기·교체·키 삭제는 커밋까지 성공해야 한다. 없는 키를 지우면 미등록 오류를 반환한다. 실패 시 저장 상태를 단정하거나 이전 자격을 재사용하지 않는다. 삭제는 물리적 소거 또는 서버 폐기를 보장하지 않는다.

아래 [호스트 시험](test/token/host.c)은 합성 입력만 쓴다. 장비와 연결하지 않는다.

```sh
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror -Imain -Itest/token main/station_token.c test/token/host.c -o "$out/token"
"$out/token"
```

## E3M 작업별 시도 기록

격리 시험에서 실행 중에 받은 작업에는 [station_attempt_claim](main/station_attempt.h)을 쓴다. 기존 고정 작업 앱은 이 함수를 호출하지 않는다. E3에서 다음 순서로 연결한다.

1. 기존 NVS를 지우지 않고 초기화한다. [프린터 준비 상태](#부팅마다-프린터-확인)와 작업 수신 권한을 먼저 확인한다.
2. 첫 인쇄 데이터 전송 직전에 작업 ID와 원문 바이트 수를 넘긴다. 소문자 UUIDv7 36바이트만 받는다. 끝의 널 문자는 길이에 포함하지 않는다.
3. 저장과 커밋이 모두 끝나 `ESP_OK`를 받은 호출만 한 번 전송할 수 있다. 중복·동시 호출이나 저장 오류가 있으면 전송하지 않는다. 자동 재시도하지 않는다. 기록 자체는 실제 전송이나 출력 완료의 증거가 아니다.

`cc_jobs`는 이 함수만 쓴다. 0부터 시작하는 십진수 키에 ID 전체를 문자열로 저장한다. 작업 ID를 다음 빈 키에 쓴 뒤 별도 키 `count`에 누적 건수를 쓰고 커밋한다. 두 쓰기가 한꺼번에 반영된다고 가정하지 않는다. 다시 열면 실제 키 수와 누적 건수를 먼저 대조하고 각 기록의 형식을 확인한다. 일부만 저장됐거나 손상된 마지막 키가 읽는 도중 삭제돼 건수가 맞지 않으면 새 작업도 거부한다. 모든 키가 사라진 경우에는 최초 사용과 구별할 수 없다. 작업이 늘면 조회 시간도 늘어난다. 고정 시험의 시도 기록과 시험 토큰은 읽거나 변경하지 않는다. 같은 24 KiB 파티션이 가득 차면 토큰 교체에도 영향을 줄 수 있다. 기록을 지우거나 덮어쓰지 말고 시험을 중단한다.

[저장소 대역 시험](test/attempt/host.c)은 아래 전송 시험과 함께 실행한다. 실물 검증 범위는 [T17 기록](T17.md#e3m-작업별-시도-기록)을 따른다.

## E3F 작업별 단일 전송

[station_dispatch](main/station_dispatch.h)는 인증과 검증이 끝난 합성 작업 한 건을 받는다. 호출자가 작업을 직렬로 처리하고 해당 작업의 전송 허용 여부를 매번 확인한다. 렌더링할 때 사용한 ID와 결과 바이트를 함께 보관하고 호출이 끝날 때까지 바꾸지 않는다. 함수는 인쇄 명령 안의 ID를 다시 해석하지 않는다.

1. 호출자가 프린터 준비를 확인하지 않았거나 전송 함수와 인쇄 데이터가 준비되지 않았거나 작업 ID와 데이터의 ID가 일치하지 않으면 기록 전에 멈춘다. ID 형식 오류도 `DISPATCH_BLOCKED`로 반환한다. 이번 호출을 막았다는 의미다.
2. 시도 기록을 커밋하면 기록한 ID와 데이터를 동기 전송 함수에 한 번 넘긴다. 전송 함수는 재시도하거나 인자를 보관하지 않는다. 전송 시작 전에 거부했음을 입증할 때만 `DISPATCH_NOT_SENT`를 반환한다. 이때도 시도 기록은 남는다.
3. 중복, 저장 오류, 부분 전송, 응답 유실과 전송 수락은 모두 `DISPATCH_UNKNOWN`으로 남긴다. 출력 완료 여부는 판정하지 않는다.

이 디렉터리에서 합성 라벨 두 개를 오프라인으로 만들고 저장소와 전송을 대역으로 시험한다. [실물 대조](T17.md#e3f-작업별-단일-전송)는 별도로 진행한다.

```sh
out=$(mktemp -d)
node label.mjs 72 "$out/label.h" chalkcut_e2v
node label.mjs 76 "$out/second.h" chalkcut_e2v
cc -std=c11 -Wall -Wextra -Werror -Imain -Itest/attempt -I"$out" main/station_attempt.c main/station_dispatch.c test/attempt/host.c -o "$out/dispatch"
"$out/dispatch"
```

## E3C 격리 서버에 한 번 요청하기

[전송 함수](main/station_client.h)는 부팅이나 출력 경로에서 호출하지 않는다. 통합하는 쪽에서 NVS와 네트워크를 준비하고 신뢰할 수 있는 시각을 동기화한 뒤, 설치 시 신뢰한 DNS 이름·포트·루트 CA 인증서(널로 끝나는 PEM)를 지정한다. 작업 데이터로 서버를 선택하지 않는다. 인증서 유효기간 검사가 꺼진 기존 설정은 빌드가 실패하므로 새 SDK 설정을 쓴다.

- [ESP-TLS](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/protocols/esp_tls.html)가 CA와 호스트 이름을 검증한다. 요청마다 NVS에서 토큰을 읽어 Authorization 헤더에만 넣고 빈 POST를 한 번 보낸다. 리디렉션과 재시도는 없다.
- `station_claim`은 `/trial/claim`의 빈 204를 작업 없음으로 구분한다. 200은 길이가 명시되거나 청크가 끝난 본문 1~512바이트를 길이와 함께 돌려준다. 문자열 종단은 보장하지 않는다. 후속 단계에서 JSON의 `jobId`, `markerBits`, `dictionaryVersion`을 검증한 뒤에만 사용한다.
- `station_report`는 소문자 표준 UUIDv7 36바이트만 `/trial/attempt/` 뒤에 붙인다. 빈 204만 시도 기록을 확인한 것으로 본다. 인쇄 완료와는 별개다.
- 응답 전체는 헤더와 청크 구분자를 포함해 2,048바이트로 제한한다. 연결 시작 후 5초부터는 응답을 인정하지 않는다. 입출력 제한도 5초지만 동기 DNS 조회나 진행 중인 SDK 호출 때문에 함수 반환은 더 늦어질 수 있다. 출력 판정 시간과는 별개다. 연결 실패·응답 잘림·거부·저장 오류 등은 모두 `TRIAL_UNKNOWN`이다. 미전송을 확정하지 않는다.

[호스트 시험](test/client/host.c)은 ESP-IDF v5.5.7의 HTTP 해석기와 실제 전송 함수를 사용한다. TLS·시계·토큰 읽기만 대역으로 바꾼다. 사용하지 않는 함수도 링크하도록 검사 빌드에서만 두 기호를 지정한다.

```sh
out=$(mktemp -d)
p="$IDF_PATH/components/http_parser"
cc -std=c11 -Wall -Wextra -Werror -Imain -Itest/client -Itest/token -I"$p" main/station_client.c test/client/host.c "$p/http_parser.c" -o "$out/client"
"$out/client"
dir="$out/76"
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D TRIAL_MM=76 -D JOB_RESPONSE=ON -D 'CMAKE_EXE_LINKER_FLAGS=-Wl,-u,station_claim,-u,station_report' build
python test/layout.py --response 76 "$dir"
xtensa-esp32s3-elf-nm "$dir/chalkcut_e2v.elf" | grep -E ' T (station_claim|station_report|esp_tls_conn_new_sync|esp_tls_conn_write|http_parser_execute|station_token_read)$'
```

## E3O 출력 후 상태 판정

[판정 모듈](main/station_observation.h)은 [격리 시험 기준](../../docs/nfc-checkin-plan.md#격리-시험의-결과-대기와-정상-출력-후보)을 해석이 끝난 이벤트에 적용한다. 기존 시험 앱과 연결하지 않았다. 통합할 때 호출자가 다음 조건을 지킨다.

1. 인쇄 데이터 전송을 시작할 때 소문자 UUIDv7 36바이트와 단조 시각으로 한 번만 초기화한다. 한 작업의 이벤트를 마이크로초 단위로 순서대로 전달하고 쓰지 않는 필드는 0으로 둔다. 응답이 없어도 시작 후 10초에 `OBS_TICK`을 전달한다. 10초가 되는 순간부터는 결과 불명이다.
2. 작업 ID가 일치하면 `OBS_QUERY_HS`를 반환한다. 상태만 새로 조회하고 전송을 확인한 시각을 `OBS_HS_SENT`로 전달한다. 상태 응답의 `query_us`에는 해당 전송 시각을 넣는다. 초기 조회는 0으로 구분한다. ID 응답 전에 받은 최초의 초기 상태는 오류가 없으면 정상이든 잔여 작업이든 근거로 쓰지 않고 무시한 뒤 ID 응답을 계속 기다린다. 초기 상태의 오류, 두 번째 초기 상태, ID 응답 뒤에 도착한 초기 상태는 결과 불명이다.
3. 조회 시각은 호출자가 입증해야 한다. 응답 도착 순서만으로 최근 조회 시각을 붙이지 않는다. 응답이 조회 전부터 들어왔거나 어느 조회의 응답인지 알 수 없으면 `OBS_MALFORMED`로 전달한다. 오류 없이 작업이 남았으면 같은 기한 안에서 상태만 다시 조회한다. 오류와 잔여 작업이 모두 없을 때만 `OBS_HS_CLEAN`을 쓴다.
4. `OBS_CANDIDATE`는 한 번만 기록한다. `OBS_UNKNOWN`과 후보 모두 관찰을 끝낸다. 어느 쪽도 인쇄 재전송, 자동 완료나 영상 귀속을 허용하지 않는다. [실물 대조](T17.md#e3o-출력-후-상태-판정)는 별도다.

이 디렉터리에서 기존 합성 견본 두 개로 [호스트 시험](test/observation/host.c)을 실행한다. 마지막 명령은 ESP-IDF 환경에서 독립적으로 컴파일한다.

```sh
out=$(mktemp -d)
node label.mjs 72 "$out/label.h" chalkcut_e2v
node label.mjs 76 "$out/second.h" chalkcut_e2v
cc -std=c11 -Wall -Wextra -Werror -Imain -I"$out" main/station_observation.c test/observation/host.c -o "$out/observation"
"$out/observation"
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Imain -I"$out" main/station_observation.c test/observation/host.c -o "$out/observation-san"
"$out/observation-san"
xtensa-esp32s3-elf-gcc -std=c11 -Wall -Wextra -Werror -Imain -c main/station_observation.c -o "$out/station_observation.o"
```

## E3G 76mm 합성 마커

[마커 함수](main/station_raster.h)는 호출자가 사전 버전과 무늬의 조합을 확인한 뒤에만 쓴다. [76mm 합성 시험](../../docs/demo-handoff.md#마커-비교-시험)의 ChalkTag 6×6을 위에서 아래로, 각 행은 왼쪽부터 ASCII 36바이트로 넘긴다. `1`은 검정, `0`은 흰색이다. 바깥 한 칸은 검은 테두리다. 한 칸이 76도트이므로 (96, 84)에서 시작하는 608×608도트 안에 흰 여백을 넣지 않는다. 호출자가 라벨을 조립할 때 그래픽 바깥의 여백을 유지한다.

발급 원장의 [`marker_bits`](../../packages/db/README.md#0010-격리-원장의-무늬-재사용-제한)는 칸을 읽는 순서가 같지만 검은 칸을 0, 흰 칸을 1로 쓴다. [인수 응답](../../apps/api/README.md#e3s--격리-출력-작업-인수)의 `markerBits`는 원장의 값을 그대로 전달한다. 이 함수는 반대로 `1`을 검정으로 그린다. 원장의 값을 이 함수에 넘기는 통합 경계에서 36자의 0과 1을 한 번만 서로 바꾼다. 함수와 원장은 각자의 규약을 유지하며 저장된 값은 변환하지 않는다. 원장의 6×6 무늬도 0과 1로 된 36자여서 함수는 변환의 누락이나 중복을 검출하지 못하고, 테두리 안쪽의 흑백이 모두 뒤바뀐 마커를 정상 길이로 돌려준다. 변환 코드는 아직 없으며 통합 작업에서 추가한다.

2026-12-30 추가 · [D49](../../docs/history/decisions.md#2026-12-30)에 따라 [라벨 조립 함수](main/station_label.c)에 통합 경계의 변환을 구현했다. 호출자가 미리 변환하면 흑백이 뒤바뀐다.

`station_raster`는 성공하면 호출자 버퍼에 `^FO`부터 `^FS`까지 마커 한 개만 쓰고 `STATION_RASTER_SIZE`(1,847바이트)를 반환한다. 널 문자를 붙이지 않는다. 입력과 출력이 겹쳐도 된다. 널 포인터, 잘못된 길이·문자 또는 용량 부족이면 0을 반환하고 버퍼를 바꾸지 않는다. 실패하면 이전 내용도 사용하지 않는다. 사전 선택, 라벨 조립과 전송은 포함하지 않으며 앱에 연결하지 않았다.

이 디렉터리에서 [호스트 시험](test/raster/raster.test.mjs)을 실행한다. [체크인 서버의 기존 견본](../../apps/checkin/server/src/render-trial-label-zpl.ts)은 오프라인 대조에만 쓴다.

```sh
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror -Imain main/station_raster.c test/raster/host.c -o "$out/raster"
RASTER_HOST="$out/raster" node --test test/raster/raster.test.mjs
```

## E3J 인수 응답 검증

[검증 함수](main/station_job.h)에 같은 요청의 결과와 본문, 호출자가 별도로 준비한 신뢰 목록을 전달한다. 결과 저장 공간은 입력과 겹치지 않게 준비한다. 성공한 경우에만 작업 ID, 무늬와 사전 버전을 복사한 결과를 쓴다. 실패하면 결과를 비우고 해당 작업을 전송하지 않는다.

- `TRIAL_BODY`의 명시된 길이 안에서 [격리 서버](../../apps/api/nfc-checkin/station-job-claim.ts)의 세 필수 문자열을 순서와 관계없이 한 번씩만 읽는다. [회원 대기열](../../apps/api/README.md#회원-대기열과-스테이션-연결)에서 추가하는 `memberKey`는 `member-a` 또는 `member-b` 하나만 허용한다. JSON 공백 외에 추가 데이터나 이스케이프를 허용하지 않는다. 작업 ID는 소문자 UUIDv7, 사전 버전은 영문·숫자·점·밑줄·하이픈으로 구성된 빈 문자열이 아닌 값이어야 한다.
- 무늬는 정사각형을 이루는 0과 1이고 사전 버전과 함께 목록의 한 항목과 일치해야 한다. 76mm 합성 견본은 테두리를 제외한 6×6을 행 순서로 읽고 검정은 1로 표시한다. 비트를 변환하지 않는다. [원장 설명](../../packages/db/README.md)은 검정을 0으로 표기하므로 통합 전에 합성 입력과 렌더러의 기준을 대조한다. 시험 문자열로 사전을 선택하지 않는다.
- [D49](../../docs/history/decisions.md#2026-12-30)에 따라 합성 입력과 렌더러를 대조했다. 검정이 1인 입력은 검증 함수만 따로 시험하던 견본이다. 조립할 작업의 신뢰 목록과 응답은 모두 원장 기준(검정 0)으로 검증하고, 검증이 끝난 뒤에만 조립 함수가 변환한다.
- [E3G의 변환 규칙](#e3g-76mm-합성-마커)과 [라벨 조립 결정 D49](../../docs/history/decisions.md#2026-12-30)에 따라 [조립 함수](main/station_label.c)가 그리기 직전에 행 순서를 유지하며 36칸의 0과 1을 한 번만 바꾼다. 호출자는 미리 바꾸지 않는다.

이 디렉터리에서 [호스트 시험](test/job/host.c)을 실행한다. [스테이션 격리 시험 앱](#스테이션-격리-시험-앱)은 인수 응답을 검증한 뒤 라벨을 조립한다.

```sh
out=$(mktemp -d)
node label.mjs 76 "$out/label.h" chalkcut_e2v
cc -std=c11 -Wall -Wextra -Werror -Imain -I"$out" main/station_job.c test/job/host.c -o "$out/job"
"$out/job"
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Imain -I"$out" main/station_job.c test/job/host.c -o "$out/job-san"
"$out/job-san"
```

## 프린터 응답 해석

[응답 모듈](main/station_reply.h)은 [라벨 생성기](label.mjs)가 요청한 `^HV`의 작업 ID와 `~HS`의 상태 세 줄을 구분한다. 기존 앱이나 빌드 목록에는 연결하지 않았다.

1. 관측을 시작할 때 `StationReplyParser`를 한 번 0으로 초기화한다. 한 번의 IN 전송에 속한 모든 바이트에 같은 전송 번호를 붙여 순서대로 `station_reply_byte`에 넣는다. 다음 전송에서는 번호만 올리고 같은 상태를 쓴다. 반환값이 참이면 응답 한 건을 처리하고 같은 전송에 남은 바이트도 읽는다. ID는 다음 호출 전까지 유효하므로 길이만큼만 읽는다. 작업 ID 비교는 [판정 모듈](#e3o-출력-후-상태-판정)이 맡는다.
2. `first`와 `last`는 첫 바이트와 마지막 바이트가 들어온 전송 번호다. 호출자가 수신 시각과 조회 기록을 대조해 `at_us`와 `query_us`를 채운다. 조회 전에 시작한 응답은 그 조회의 근거가 될 수 없다. 조회 후에 시작해도 도착 순서만으로 출처를 확정할 수 없으며 어느 조회에 대한 응답인지 입증하지 못하면 `OBS_MALFORMED`로 전달한다.
3. 관측을 끝낼 때만 `station_reply_end`를 호출한다. 미완성 응답이 있으면 형식 오류를 한 번 보고한다. 형식 오류 뒤에는 같은 상태에서 어떤 응답도 더 나오지 않는다. 무응답과 10초 기한은 호출자가 처리한다.

[Zebra ZPL 가이드 233~236쪽](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/software/zpl-zbi2-pg-en.pdf#page=233)의 형식대로 각 줄의 시작과 끝, 필드 폭과 값을 검사한다. 36·36·10바이트가 모두 맞아야 상태를 판정한다. 용지 없음, 일시 정지, 버퍼 가득 참, 통신 진단, RAM 손상, 저온·고온, 헤드 열림, 리본 없음 중 하나라도 있으면 오류다. 오류가 없고 수신 버퍼에 남은 서식, 일부만 받은 서식, 대기 중인 라벨 또는 배치의 잔여 라벨이 있으면 대기로 분류한다. 둘 다 없을 때만 `OBS_HS_CLEAN`을 반환한다.

235쪽의 기능 설정 지원 기종에 ZD421이 없다. 통신 진단은 첫 줄의 `g`와 둘째 줄의 `mmm` 중 5번 비트 어느 쪽에 표시돼도 오류로 처리한다. 실제 ZD421의 상태 응답 원문은 아직 기록하지 않았다. [실물 시험](T17.md#프린터-응답-해석)에서 `~HS` 응답 한 건의 원문을 확보해 가이드와 대조하기 전에는 정상 판정을 출력 근거로 쓰지 않는다.

이 디렉터리에서 [호스트 시험](test/reply/host.c)을 실행한다. 마지막 명령은 ESP-IDF 환경에서 모듈만 컴파일한다.

```sh
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror -Imain main/station_reply.c test/reply/host.c -o "$out/reply"
"$out/reply"
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Imain main/station_reply.c test/reply/host.c -o "$out/reply"
"$out/reply"
out=$(mktemp -d)
xtensa-esp32s3-elf-gcc -std=c11 -Os -Wall -Wextra -Werror -Imain -c main/station_reply.c -o "$out/station_reply.o"
```

## 76mm 합성 라벨 조립

[조립 함수](main/station_label.h)에는 `station_job_decode`가 검증한 작업을 전달한다. 작업, 바이트 버퍼와 `StationPayload`는 서로 겹치지 않게 준비한다. 소문자 UUIDv7, 행 순서로 쓴 이진 문자 36개와 버퍼 용량을 확인한다. 사전 버전과 무늬의 대조는 인수 검증에서 끝난다.

버퍼는 `STATION_LABEL_SIZE`(4,635바이트) 이상 준비한다. 성공하면 널 문자 없이 쓴 길이를 반환한다. 결과에는 동일한 작업 ID와 버퍼의 시작 주소, 길이가 들어간다. 결과를 쓰는 동안 버퍼를 유지하고 내용을 바꾸지 않는다. 실패하면 0을 반환하고 두 출력 모두 보존한다. 실패한 호출의 이전 결과를 전송하지 않는다.

- `memberKey`가 없는 기존 견본은 4,635바이트다. [생성기](label-template.mjs)는 [응답용 견본](label.mjs)의 76mm 헤더에서 마커와 작업 ID를 제외한 세 부분을 추출한다. 합성 주소 첫 줄은 작업 ID 36자를 담은 `^FN1`이고 같은 값을 `^HV`로 요청한다. 둘째 줄은 `@`, 소문자 b 23개와 `.example.com`이다.
- 회원 라벨은 4,605바이트다. 무늬 아래에는 회원 키에 해당하는 고정 합성 주소 전체를 한 줄로 넣는다. 서버에서 이메일이나 ZPL을 받지 않는다. 응답용 작업 ID는 글자 한 칸보다 좁은 [`^FB` 블록](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-fb.html)에 두고 [`^HV`](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-hv.html)로 요청한다. 실물 시험에서는 작업 ID가 인쇄되지 않는지, 주소가 화면과 같은지, ID 응답이 오는지 함께 확인한다.

이 디렉터리에서 [호스트 시험](test/label/run.sh)을 실행한다. 생성한 헤더는 임시 디렉터리에만 둔다. 마지막 명령은 교차 컴파일러를 준비한 셸에서 실행한다.

```sh
out=$(mktemp -d)
sh test/label/run.sh "$out"
sh test/label/run.sh "$(mktemp -d)" -fsanitize=address,undefined -fno-sanitize-recover=all
xtensa-esp32s3-elf-gcc -std=c11 -Wall -Wextra -Werror -Os -Imain -I"$out" -c main/station_label.c -o "$out/station_label.o"
```

[비교 시험](test/label/label.test.mjs)은 원장 비트에 대응하는 검정과 흰색 칸을 별도로 명시한다. 임시 사본에서 [서버 렌더러](../../apps/checkin/server/src/render-trial-label-zpl.ts)의 견본과 응답용 작업 ID만 교체하고 가져오기 경로를 조정한다. 기대값은 생성기나 펌웨어를 거치지 않는다. 앱 빌드, 전송과 USB에는 아직 연결하지 않았다.

## 스테이션의 네트워크 준비 판정

[스테이션 격리 시험 앱](#스테이션-격리-시험-앱)이 `StationNetConfig`에 NUL로 끝나는 네트워크 이름(1~32바이트), 암호(최대 64바이트), 시각 서버 이름을 넣고 일반 태스크에서 `station_net_start`를 한 번 호출한다. 이름과 암호는 호출이 끝나면 호출자가 지운다. [SNTP 구현](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_netif/lwip/esp_netif_sntp.c)이 시각 서버 문자열의 주소를 넘기므로 이 문자열은 부팅 내내 유지한다. 모듈이 기본 이벤트 루프, 단일 Wi-Fi STA와 SNTP를 소유한다. 다른 곳에서 중복 초기화하거나 로그 수준을 되돌리지 않는다.

- `ESP_OK`는 첫 연결 요청까지 접수했다는 뜻이다. 초기화 도중 실패하면 오류를 그대로 반환하고 준비 상태를 허용하지 않는다. 부분 초기화한 자원은 재부팅으로 정리한다. 유효한 설정으로 두 번째 시작을 시도하면 `ESP_ERR_INVALID_STATE`를 반환한다.
- 일반 태스크에서 `station_claim`과 `station_report`를 **각각 호출하기 직전**에 `station_net_ready()`를 다시 확인한다. 거짓이면 요청을 보내지 않는다. 참이어도 직후 연결이 끊어질 수 있으므로 요청 오류는 기존 계약대로 처리한다. 이 모듈은 작업 수신, 보고, 출력 함수를 호출하지 않는다.
- [Wi-Fi 이벤트](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-guides/wifi.html)에서 연결과 IPv4 획득을 확인한다. 연결 해제, STA 중단 또는 주소 상실 통지를 받으면 즉시 준비를 해제한다. 주소 상실 통지가 늦을 수 있어(기본 120초) [TCP/IP 태스크](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/network/esp_netif_programming.html)에서 인터페이스가 활성 상태이고 현재 주소가 0이 아닌지도 조회한다. 연결이 끊기면 5초 뒤 재접속을 시도하고 드라이버가 요청을 거부해도 5초 뒤 다시 시도한다.
- IPv4 주소를 받으면 [SNTP를 시작](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/network/esp_netif_programming.html#sntp-service)한다. [임의 시작 지연](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/kconfig-reference.html#config-lwip-sntp-startup-delay)을 끄고 첫 동기화까지 [타이머](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/esp_timer.html)로 5초마다 다시 시작한다. 주소를 잃으면 재시도를 멈추고 새 주소를 받으면 바로 시도한다. 첫 동기화 뒤에는 SDK의 기본 주기를 따른다.
- [시스템 시계와 SNTP](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/system_time.html)에 따르면 RTC는 재시작 뒤에도 값이 남을 수 있다. 이번 부팅에서 즉시 보정 방식의 SNTP 동기화 콜백을 한 번 받아야 한다. 연결이 끊겨도 시스템 시계는 계속 가고 SNTP가 주기적으로 시각을 맞추므로(기본 1시간) 같은 부팅에서 연결과 주소를 되찾으면 다음 보정까지 기다리지 않는다. 일반 SNTP는 서버를 인증하지 않는다. 신뢰하는 격리망과 시각 서버를 전제로 하며 HTTPS 인증서와 날짜 검사는 계속 수행한다.

### 통합할 때 필요한 빌드 설정

스테이션 앱에서만 `station_net.c`를 소스에 추가한다. `MINIMAL_BUILD ON`에서 직접 필요한 `PRIV_REQUIRES`는 `esp_wifi esp_event esp_netif esp_timer`다. 응답 앱에는 이미 `esp_timer`가 있다. `log`는 공통 구성 요소다. ESP-IDF v5.5.7의 기본 STA·IPv4 DHCP 클라이언트와 SNTP 서버 한 개를 사용한다.

- [Wi-Fi 설정](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_wifi/Kconfig)에서 `CONFIG_ESP_WIFI_NVS_ENABLED=n`을 적용하고 드라이버에는 [WIFI_STORAGE_RAM](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/network/esp_wifi.html)을 지정한다. [무선 보정](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-guides/RF_calibration.html)은 `CONFIG_ESP_PHY_CALIBRATION_AND_DATA_STORAGE=n`으로 전체 보정을 선택한다. 두 저장 옵션 중 하나라도 켜면 컴파일을 중단한다. 이 설정에서 Wi-Fi 설정과 보정값이 쓰는 NVS 공간은 설계상 0바이트다. 24 KiB는 토큰과 시도 기록에 남겨 둔다. 실기기 쓰기량은 측정하지 않았다.
- `CONFIG_LOG_DYNAMIC_LEVEL_CONTROL=y`, `CONFIG_WPA_DEBUG_PRINT=n`과 기존 `CONFIG_MBEDTLS_HAVE_TIME_DATE=y`를 유지한다. [드라이버의 로그 태그](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_wifi/src/wifi_init.c)를 설정 입력 전에 끄고 적용 여부를 확인한다. 모듈은 연결 해제 상태만 기록한다.
- 크기 실측에서는 `CONFIG_COMPILER_OPTIMIZATION_SIZE=y`, `CONFIG_ESP_WIFI_SOFTAP_SUPPORT=n`, `CONFIG_ESP_WIFI_ENTERPRISE_SUPPORT=n`을 추가했다. 개인용 Wi-Fi에 접속하는 STA만 사용한다.

### 호스트 검사와 링크 크기 재현

이 디렉터리에서 합성 설정과 가짜 드라이버로 실행한다. 각 사례는 새 프로세스에서 시작한다.

```sh
set -e
out=$(mktemp -d)
grep -qx CONFIG_LWIP_SNTP_STARTUP_DELAY=n sdkconfig.station
cc -std=c11 -Wall -Wextra -Werror -Imain -Itest/net main/station_net.c test/net/host.c -o "$out/net"
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Imain -Itest/net main/station_net.c test/net/host.c -o "$out/sanitized"
for exe in "$out/net" "$out/sanitized"; do
  for t in cold invalid failure once before_ip at_ip clock_retry clock_reconnect early_sync no_sync ready live lost logs reconnect; do
    "$exe" "$t"
  done
done
```

링크는 저장소 밖의 임시 사본 두 곳에서 각각 실행한다. 상대 경로를 유지해 루트 `package.json`, `apps/checkin/server/src/render-trial-label-zpl.ts`와 이 디렉터리를 복사한다. 사본의 `main/CMakeLists.txt`에서 응답 앱의 의존성에 위 세 구성 요소를 더하고 `sdkconfig.defaults`에 위의 저장 금지 두 항목과 크기 설정 세 항목을 추가한다. 사전 측정은 아래 첫 번째 `extra`를 사용한다. 모듈 측정은 별도 사본에서만 소스에 `station_net.c`를 추가하고 두 번째 `extra`로 바꾼다.

```sh
set -e
extra=esp_netif_init,-u,esp_event_loop_create_default,-u,esp_netif_create_default_wifi_sta,-u,esp_wifi_init,-u,esp_wifi_set_mode,-u,esp_wifi_set_storage,-u,esp_wifi_set_config,-u,esp_wifi_start,-u,esp_wifi_connect,-u,esp_netif_sntp_init,-u,esp_netif_sntp_start,-u,esp_timer_start_once,-u,esp_timer_create,-u,esp_log_level_set
# extra=station_net_start,-u,station_net_ready
dir=$(mktemp -d)
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D TRIAL_MM=76 -D JOB_RESPONSE=ON -D "CMAKE_EXE_LINKER_FLAGS=-Wl,-u,station_claim,-u,station_report,-u,$extra" build
idf.py -B "$dir" size
wc -c "$dir/chalkcut_e2v.bin"
python test/layout.py --response 76 "$dir"
```

| 링크 대상 | `idf.py size` 합계 | 실제 파일 | 파티션 여유 |
|---|---:|---:|---:|
| 응답 앱과 두 요청 함수, 네트워크 함수 사전 측정 | 813,995 B | 814,112 B | 234,464 B |
| 응답 앱과 두 요청 함수, 네트워크 모듈 | 817,971 B | 818,080 B | 230,496 B |

`factory`는 0x110000부터 0x100000바이트이고 0x210000에서 `nvs`가 시작한다. 패딩을 포함한 파일 크기로 계산한 22%가 라벨 템플릿과 래스터, 응답 파서, 작업 주기에 남는다. 통합 앱에서 다시 측정한다.

## 스테이션의 단일 작업 처리

[단일 작업 함수](main/station_cycle.h)는 프린터 한 대를 한 호출자가 직렬로 관리한다고 가정한다. 호출자는 신뢰한 서버와 `station_claim`·`station_report`, 신뢰한 사전 목록, 전용 `CycleBuffer`, 동기식 장치 함수를 제공한다. 본문 512바이트, 검증한 작업 1,062바이트, 라벨 4,635바이트와 응답 해석 상태 92바이트를 호출자 버퍼에 둔다. 길이와 정렬 공간도 필요하다. 함수는 힙을 사용하지 않으며 로그를 남기지 않는다.

1. [프린터가 준비된 뒤](#부팅마다-프린터-확인) 한 번 인수한다. 빈 응답은 작업 없음이다. 인수 결과를 모르거나 본문 검증과 라벨 조립에 실패하면 전송과 보고를 생략한다.
2. 검증이 끝난 작업은 `station_dispatch`에 한 번 넘긴다. [시도 기록](#e3m-작업별-시도-기록)에 작업 ID를 커밋해야 전송 함수에 진입한다. 이미 기록한 ID이거나 저장에 실패하면 전송과 보고를 생략한다.
3. 전송 함수가 첫 바이트를 보내기 전에 거부하면 관찰을 생략하고 시도를 한 번 보고한다.
4. 전송 함수 진입 직전의 단조 시각부터 10초를 센다. 전송 시간도 포함한다. [마이크로초 시계](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/esp_timer.html#obtaining-current-time)를 사용하고 읽기와 상태 조회는 전달받은 절대 기한을 지킨다. 읽기 한 번에 순번이 증가하는 IN 전송 한 개를 전달하고 다음 읽기까지 바이트를 보존한다. 빈 입력은 시각 확인이고 거짓은 연결 종료다. 응답이 없어도 기한에 깨어나야 한다.
5. [판정 함수](main/station_observation.h)가 요청할 때만 `~HS`를 보내고 전송을 확인한 시각을 기록한다. `proven`은 첫 전송부터 마지막 전송까지 수신 기록과 조회 기록을 대조한다. 초기 조회에는 0을 쓴다. 조회 전에 시작했거나 도착 순서 외에 출처를 입증할 근거가 없으면 형식 오류로 처리한다. 작업 ID가 일치하는 `^HV` 뒤 새로 조회한 상태에 오류와 잔여 작업이 없고 출처 확인까지 10초 안에 끝나야 후보다. 잔여 작업이 있으면 같은 기한 안에서 상태만 다시 조회한다. 후보나 결과 불명이 되면 즉시 관찰을 끝내고 잘린 응답을 한 번 확인한다. 10초가 되는 순간부터 결과는 불명이다.
6. 전송 함수에 진입했다면 시도를 한 번만 보고한다. 서버에는 작업 ID만 전달한다. 보고 실패로 판정은 바뀌지 않는다. 반환값은 결과, 검증한 ID(없으면 빈 문자열), 서버의 시도 기록 확인 여부다. 인수 5초, 관찰 10초, 보고 5초는 별개다. 로컬 처리와 동기 DNS 조회 등으로 전체 반환 시간은 20초를 넘을 수 있다.

이 디렉터리에서 [호스트 시험](test/cycle/host.c)을 실행한다. 전송·시계·조회 출처·시도 저장·서버 요청을 대역으로 바꿔 호출 순서와 시각을 기록한다. [실물 대조](T17.md#스테이션의-단일-작업-처리)는 미실행이다.

```sh
sh test/cycle/run.sh "$(mktemp -d)"
sh test/cycle/run.sh "$(mktemp -d)" -fsanitize=address,undefined -fno-sanitize-recover=all
out=$(mktemp -d)
xtensa-esp32s3-elf-gcc -std=c11 -Os -Wall -Wextra -Werror -Imain -c main/station_cycle.c -o "$out/station_cycle.o"
```

<a id="재부팅-뒤-프린터-보류"></a>
<a id="프린터-보류-시험"></a>

P45에 따라 장치 보류를 저장하거나 읽지 않는다. 재부팅 뒤에도 [시도 기록](#e3m-작업별-시도-기록)은 유지하며, [준비 확인](#부팅마다-프린터-확인)부터 다시 시작한다.

## 스테이션 접속 설정과 토큰 관리

[명령 해석기](main/station_provision.h)는 입출력을 하지 않는다. 아직 앱, 시리얼 포트, Wi-Fi 시작, 서버의 토큰 해시 등록과 연결하지 않았다. 아래 절차는 통합 후 격리 시험에서만 쓴다.

설치 담당자는 작업 수신을 멈추고 현장에서 접근을 통제한 연결을 사용한다. 단말의 입력 표시, 기록, 자동 저장을 끈다. 실제 명령이나 값을 셸 인자, 로그, 화면 캡처, 이슈, 공통 펌웨어에 넣지 않는다. 각 줄은 명령과 값을 공백 하나로 구분하고 LF로 끝낸다. 값 안의 공백은 그대로 저장하며 따옴표나 이스케이프를 해석하지 않는다.

| 한 줄 명령 | 처리 |
|---|---|
| `ssid <이름>` | 1~32바이트를 등록하거나 교체한다. ASCII 제어 문자와 DEL은 거부한다. |
| `pass <암호>` | 출력 가능한 ASCII 8~63바이트만 받는다. 64자리 PSK는 받지 않는다. |
| `host <호스트:포트>` | 예를 들어 `host demo.invalid:443`처럼 인증서 검증에 쓸 이름이나 IPv4 주소를 적는다. 영문·숫자·하이픈으로 된 1~63자 구간을 점으로 구분한다. 각 구간의 양 끝에 하이픈을 쓸 수 없다. 호스트는 253자 이내이고 포트는 십진수 1~65535로 최대 다섯 자리다. |
| `token <토큰>` | [격리 시험 토큰](#e3n-격리-시험-토큰) 규칙에 따라 장치마다 독립적으로 생성한 32바이트를 소문자 16진수 64자로 입력한다. |
| `clear ssid`, `clear pass`, `clear host`, `clear token` | 지정한 항목만 삭제한다. 이미 없으면 성공한다. |
| `clear all` | 네 항목만 각각 삭제한다. 일부 삭제가 실패해도 나머지를 시도한다. |
| `status` | 이름, 암호, HTTPS 서버, 토큰 순으로 등록 여부만 답한다. 예를 들어 `set,set,set,not set`은 토큰이 없다는 뜻이다. |

성공하면 `ok`를 반환한다. 거부 사유는 `unknown command`, `malformed value`, `too long`, `storage failed` 중 하나다. 값을 읽어 주는 명령은 없다. 설치 담당자는 각 응답과 마지막 등록 상태를 확인한다. 서버에는 별도로 토큰 해시만 등록하고 교체·폐기할 때 이전 자격을 서버에서도 즉시 폐기한다. 로컬 삭제로 서버의 권한을 회수할 수 없다.

### 호출과 저장 실패 처리

- 호출자가 NVS를 초기화하고 한 번에 한 작업만 수행한다. LF를 포함해 최대 265바이트인 쓰기 가능한 한 줄을 `station_provision`에 넘긴다. LF가 없으면 첫 조각을 거부하고 다음 LF까지 조각마다 호출해 버린다. 폐기 중에는 `NULL`을 반환한다. 한 번에 여러 줄을 넘기지 않는다. 응답은 다음 호출 전까지 유효하며 LF는 호출자가 붙인다. 입력 버퍼와 사용이 끝난 결과는 호출자가 즉시 지운다.
- [ESP-IDF v5.5.7의 Wi-Fi 필드 크기](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_wifi/include/esp_wifi_types_generic.h#L567-L568)와 [WPA 개인용 암호 형식](https://github.com/espressif/esp-idf/blob/v5.5.7/components/wpa_supplicant/src/wps/wps.h#L746-L749)을 따른다. `station_provision_read`는 세 값을 매번 다시 읽고 모두 유효할 때만 성공한다. 실패하면 출력 전체를 비운다. 결과 `s`에서 `StationNetConfig`에 `s.ssid`, `s.password`와 별도 시각 서버를 전달한다. `StationServer`에는 `s.host`, 검증할 CA, `s.port`를 전달한다. 시각 서버의 수명은 [네트워크 준비 판정](#스테이션의-네트워크-준비-판정) 규칙을 따른다.
- 기존 24 KiB 파티션의 `cc_net`에 세 값을 별도 키로 저장한다. 토큰은 기존 저장 모듈만 사용한다. 시도 기록을 보존하기 위해 파티션을 통째로 쓰거나 지우지 않는다. [NVS API](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/storage/nvs_flash.html)에 따라 각 변경을 커밋한다. 등록·교체에 실패하면 해당 키만 삭제해 커밋하고, 삭제까지 실패하면 이번 부팅에서 해당 설정을 차단한다. 이 차단은 기존 토큰 모듈을 직접 호출하는 경로에는 적용되지 않는다. 저장 오류가 나면 통신을 중단하고 문제를 해결한 뒤 설정과 자격을 다시 등록한다.
- [실제 쓰기](https://github.com/espressif/esp-idf/blob/v5.5.7/components/nvs_flash/src/nvs_handle_simple.cpp#L39-L45)는 [커밋](https://github.com/espressif/esp-idf/blob/v5.5.7/components/nvs_flash/src/nvs_handle_simple.cpp#L101-L106) 전에 일어날 수 있다. 전원이 끊기면 이전 값이나 새 값이 남거나 키가 없을 수 있다. 네 항목은 하나의 트랜잭션이 아니다. 재부팅하면 메모리의 차단 상태는 사라지고 형식이 유효한 이전 값을 구분할 수 없다. 중단된 설치는 통신을 재개하기 전에 네 항목을 다시 등록한다.
- 격리 시험의 NVS는 평문이다. 기기에 접근하면 삭제 후 남은 값도 읽을 수 있다. 반출 전 서버 토큰을 폐기하고 Wi-Fi 암호를 교체한 뒤 네 항목을 지운다. 잔존 데이터가 있는 보드는 통제된 환경에 보관한다. 운영 전 NVS Encryption, Flash Encryption과 Secure Boot를 별도 검증한다. 개발 보드의 비가역 설정은 변경하지 않는다.

### 접속 설정 호스트 시험과 교차 컴파일

ESP-IDF v5.5.7 환경에서 이 디렉터리를 기준으로 실행한다. [호스트 시험](test/provision/host.c)은 합성 입력, NVS 대역과 로그 대역을 사용한다. 교차 컴파일은 임시 설정과 실제 SDK 헤더만 사용하며 앱 빌드 목록은 바꾸지 않는다.

```sh
set -e
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror -Imain -Itest/token -Itest/net main/station_provision.c main/station_token.c test/provision/host.c -o "$out/plain"
"$out/plain"
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Imain -Itest/token -Itest/net main/station_provision.c main/station_token.c test/provision/host.c -o "$out/sanitized"
"$out/sanitized"
out=$(mktemp -d)
idf.py -B "$out" -D SDKCONFIG="$out/sdkconfig" -D TRIAL_MM=76 reconfigure
xtensa-esp32s3-elf-gcc -std=c11 -Os -Wall -Wextra -Werror -Imain -I"$out/config" -I"$IDF_PATH/components/nvs_flash/include" -I"$IDF_PATH/components/esp_common/include" -c main/station_provision.c -o "$out/provision.o"
```

[클라이언트](main/station_client.c)는 토큰을 직접 읽는다. 토큰 교체와 뒤이은 삭제가 모두 실패하면 이 경로에서 이전 토큰을 정상 값으로 받을 수 있다. 통합 앱은 저장 오류가 나면 요청을 중단하고 네 항목을 다시 등록한 뒤에만 통신을 재개한다.

## 스테이션의 작업 실행 조건

[실행 순서](main/station_loop.c)는 [호출 규약](main/station_loop.h)에 따라 입력 한 바이트 또는 유휴 신호 한 번을 처리한다. 프린터 한 대에 태스크 하나를 두고 부팅할 때만 `StationLoop`를 0으로 초기화한다. 처리 도중 재진입하면 아무 작업도 하지 않는다. 여러 태스크에서 동시에 호출하지 않는다.

1. 부팅 직후 USB 호스트를 열고 프린터가 응답할 때까지 대기한다. 상태 응답에 오류와 잔여 작업이 없어야 설정을 읽어 네트워크를 시작한다. 대기 중에도 설정 명령은 받는다.
2. 시리얼 입력은 순서대로 0~255로 전달한다. LF를 포함해 최대 265바이트인 온전한 한 줄만 [명령 해석기](#스테이션-접속-설정과-토큰-관리)에 넘긴다. 길면 LF까지 버리고 `too long`을 한 번 돌려준다. 입력 도중에는 작업을 받지 않는다.
3. 설정 명령에 `storage failed`가 돌아오면 이전 토큰이 유효하게 읽혀도 이번 부팅에서는 서버와 통신하지 않는다. 네트워크 시작 뒤 설정을 바꾸거나 지워 `ok`가 돌아와도 중단한다. 네트워크를 부팅당 한 번만 시작하므로 이전 연결과 새 설정을 섞지 않기 위해서다. 중단 뒤에도 설정 입력은 받는다. 저장 오류를 해결하고 네 항목을 다시 등록한 뒤 재부팅한다.
4. 입력이 없으면 `-1`을 전달한다. 저장한 Wi-Fi 이름, 8바이트 이상인 암호, 서버 DNS 이름과 포트, 독립 토큰을 모두 읽고 검증해야 네트워크를 시작한다. 시작 실패 시 이번 부팅에서는 다시 시도하지 않는다. 작업마다 설정과 토큰을 다시 읽고 IP와 시각이 모두 준비됐을 때만 [한 작업](#스테이션의-단일-작업-처리)을 처리한다.
5. 결과, 확인한 작업 ID, 서버의 시도 기록 확인 여부(`recorded`), 전송 함수 진입 여부(`entered`)를 한 줄로 남긴다. 작업 없음, 정상 출력 후보, 인수 결과 불명, 검증 실패 시 기록을 마친 뒤 5초(`STATION_POLL_US`)가 지나면 다음 작업을 조회한다. 미전송·결과 불명은 [재시작 절차](#결과-불명-뒤의-재개-조건)를 따른다. 같은 작업의 전송과 보고를 반복하지 않는다.

### 앱에서 연결한 항목

- 장치에서 입력을 표시하거나 기록하지 않는다. 처리 중 들어오는 바이트를 유실 없이 보관하고 유휴 시에는 태스크를 쉬게 한다. 로그에는 모듈이 돌려준 한 줄과 LF만 쓴다. 주소, 암호, 토큰, 라벨 원문은 남기지 않는다.
- NVS를 지우지 않고 초기화한다. `station_provision`, `station_provision_read`, `station_token_read`를 직렬로 호출한다. 토큰은 `ESP_OK`일 때만 유효하며 임시 사본은 즉시 지운다.
- `station_net_start`에 별도의 시각 서버 이름을 부팅 내내 제공한다. [네트워크 설정](#통합할-때-필요한-빌드-설정)에 적힌 `CONFIG_WPA_DEBUG_PRINT`는 [ESP-IDF v5.5.7에서 바뀐 이름](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_wifi/sdkconfig.rename#L37)인 [`CONFIG_ESP_WIFI_DEBUG_PRINT`](https://docs.espressif.com/projects/esp-idf/en/latest/esp32s3/api-reference/kconfig-reference.html#config-esp-wifi-debug-print)를 사용해 끈다.
- `station_cycle`에 신뢰한 무늬 목록, 전용 버퍼와 [장치 함수](main/station_cycle.h)를 제공한다. `station_claim`과 `station_report`는 각각 5초를 배정한다. 요청 직전에도 `station_net_ready`를 확인하고 준비가 풀렸으면 요청 없이 `TRIAL_UNKNOWN`을 반환한다. 저장한 주소와 토큰을 사용하고 격리 서버가 발급한 인증서를 빌드 시 외부 파일로 받아 `ca_pem`으로 서버를 검증한다. 파일이 없으면 빌드를 거부하고 인증서는 저장소와 로그에 남기지 않는다.
- 단조 시계로 전송 진입부터 10초를 잰다. USB 인쇄 전송 전체는 그 안에서 3초로 제한하고 완료 통지가 사라져도 반환한다. 각 IN 전송의 번호와 바이트를 보관하고 `~HS` 조회와 응답의 관계를 같은 기한 안에 확인한다. 상태 조회만 추가로 허용한다. 로컬 처리와 진행 중인 SDK 호출 때문에 인수부터 보고까지 걸리는 시간은 20초를 넘을 수 있다.

### 실행 조건 호스트 시험과 교차 컴파일

ESP-IDF v5.5.7 환경에서 이 디렉터리를 기준으로 실행한다. [시험](test/loop/host.c)은 시계, 설정, 네트워크, 단일 작업 처리와 로그를 대역으로 바꿔 호출 순서와 횟수를 확인한다. [실물 대조](T17.md#스테이션의-작업-실행-조건)는 미실행이다.

```sh
set -e
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror -Imain main/station_loop.c test/loop/host.c -o "$out/plain"
"$out/plain"
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -Imain main/station_loop.c test/loop/host.c -o "$out/sanitized"
"$out/sanitized"
xtensa-esp32s3-elf-gcc -std=c11 -Os -Wall -Wextra -Werror -Imain -c main/station_loop.c -o "$out/station_loop.o"
```

## 인쇄 전송 기한과 상태 응답의 출처

[장치 어댑터](main/station_adapter.c)는 [한 작업](#스테이션의-단일-작업-처리)을 실행할 때 [장치 함수](main/station_adapter.h)를 사용한다. 프린터 한 대에 태스크 하나와 `StationDevice` 하나를 두고 부팅 때만 전송 번호를 0으로 초기화한다.

- `station_adapter_token`에 65바이트를 제공한다. 읽기 성공과 실패 모두 반환 전에 전부 지운다. 인수와 보고 직전에 각각 `station_net_ready`가 거짓이면 요청 없이 `TRIAL_UNKNOWN`을 돌려준다. 보고를 보내지 못해도 출력 판정은 유지한다.
- 작업 ID를 검증하고 시도 기록을 커밋한 뒤에만 첫 바이트를 보낸다.
- 전송 진입 시각부터 3초를 256바이트 이하의 모든 조각이 공유한다. 첫 제출 전 명시적인 거절만 미전송이다. 일부 제출 뒤 거절, 짧은 전송, 분리, 기한에 도달한 완료나 통지 유실은 결과 불명이다. 추가 전송과 수신을 중단하고 준비 상태를 확인한 뒤 시도 보고만 한 번 허용한다.
- `submit`은 받은 바이트를 장치 전용 버퍼에 복사한다. `poll`은 절대 기한 안에 제어를 돌려주며 전체 길이의 성공 통지에만 `OUT_DONE`을 반환한다. [ESP-IDF v5.5.7의 USB Host](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/usb_host.html)에서는 [진행 중인 전송을 해제할 수 없다](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_host.h#L630-L660). [중단 요청](#e2n-usb-전송-중단) 뒤에도 완료 콜백이 돌아올 때까지 전송 객체와 버퍼, 콜백 상태를 보존한다. 기한이 지나도 덮어쓰기, 재제출, 해제를 금지한다. 늦은 통지는 자원 회수에만 쓴다.
- `receive`는 IN 전송 한 건을 돌려주며 다음 수신까지 바이트를 보존한다. 그 사이 상태 조회가 나가도 덮어쓰지 않는다. 바이트 포인터가 없는 빈 입력은 시각 확인용이다. 실제 IN마다 번호를 올리며 번호를 다 쓰면 관찰을 중단한다.
- 부팅 때의 준비 확인은 인쇄 결과를 판단하는 데 쓰지 않는다. 일치하는 `^HV` 또는 잔여 작업이 있는 상태 응답을 받은 뒤에만 기존 10초 기한 안에서 `~HS`를 보낸다. 조회 직전 마지막 IN 번호를 표지로 쓰고 조회 완료 시각을 따로 기록한다. 이전 응답이 남지 않은 단독 통신에서 해당 조회를 마친 뒤 시작한 IN임을 확인한 경우에만 장치가 `source`에 그 표지를 넣는다. 먼저 시작한 수신, 출처가 모호한 버퍼, 늦게 도착한 이전 응답과 구분할 수 없는 데이터에는 0을 넣는다. 도착 순서만으로 표지를 정하지 않는다.
- 응답은 현재 IN에서 끝난다. 따라서 조회 시각이 일치하고 첫 번호가 조회 직전 번호와 출처가 달랐던 마지막 번호보다 모두 커야 전체 구간을 인정한다. 중간 조각 하나라도 다른 조회에 속하면 후보가 될 수 없다.

### 어댑터 호스트 시험과 교차 컴파일

ESP-IDF v5.5.7 환경에서 이 디렉터리를 기준으로 실행한다. [합성 시험](test/adapter/host.c)은 실제 작업 처리와 시도 순서, 라벨 생성, 응답 파서와 관찰 함수를 사용한다. 저장소와 네트워크, USB, 단조 시계는 대역이다. 교차 컴파일은 SDK 헤더에 필요한 빈 설정 파일만 준비해 개별 목적 파일을 만든다.

```sh
set -eu
out=$(mktemp -d)
node label.mjs 76 "$out/label.h" chalkcut_e2v
node label-template.mjs "$out/label.h" "$out/station_label_template.h"
for opt in plain sanitized; do
    set -- -std=c11 -Wall -Wextra -Werror -Imain -Itest/adapter -Itest/attempt -I"$out"
    if [ "$opt" = sanitized ]; then set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all; fi
    cc "$@" test/adapter/host.c main/station_adapter.c main/station_cycle.c main/station_job.c \
        main/station_label.c main/station_raster.c main/station_reply.c \
        main/station_observation.c main/station_dispatch.c -o "$out/$opt"
    "$out/$opt"
done
out=$(mktemp -d)
touch "$out/sdkconfig.h"
xtensa-esp32s3-elf-gcc -std=c11 -Os -Wall -Wextra -Werror -Imain -I"$out" \
    -I"$IDF_PATH/components/nvs_flash/include" -I"$IDF_PATH/components/esp_common/include" \
    -c main/station_adapter.c -o "$out/station_adapter.o"
```

## USB 전송 중단과 수신 출처

[USB 장치 함수](main/station_usb.c)는 프린터 한 대를 태스크 하나가 독점할 때 사용한다. 앱은 인터페이스를 확보한 뒤 [station_port](main/station_usb.h)에 클라이언트와 서로 다른 전송 객체 두 개를 한 번만 지정한다. 두 객체에 장치와 엔드포인트를 지정하고 OUT은 256바이트 이상, IN은 최대 패킷 한 개 크기로 할당한다. IN의 `num_bytes`도 그 크기로 지정한다. 연결 해제 콜백은 같은 태스크에서 `gone`을 설정한다. 두 객체와 버퍼는 부팅 중 내내 유지한다. [어댑터](main/station_adapter.h)에 `&station_usb`를 넘기고 수신 번호는 어댑터만 올린다.

- `now`는 [단조 시계](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/esp_timer.html)의 마이크로초 값을 돌려준다. 네 함수 모두 먼저 진행 중인 OUT의 절대 기한을 검사한다. 어댑터가 `now`만 호출하고 빠져나가도 인쇄 전송 시작 3초에 도달한 사실을 알리기 전에 중단을 요청한다.
- `submit`은 1~256바이트를 전용 버퍼에 복사해 한 번만 제출한다. 기한이 지났거나 용량이 부족하거나 이미 전송 중인 경우 등 이번 제출이 받아들여지지 않았을 때만 거짓을 반환한다.
- `poll`은 남은 시간에 따라 [클라이언트 이벤트](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/usb_host.c#L913-L966)를 대기 0틱 또는 1틱으로 한 번 처리한다. 진행 중에는 `OUT_WAIT`, 전체 길이만큼 성공했을 때만 `OUT_DONE`을 반환한다. 기한 만료, 짧은 전송, 연결 해제나 오류에는 중단을 요청한 뒤 `OUT_FAILED`를 반환한다.
- 중단할 때는 [ESP-IDF v5.5.7의 순서](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_host.h#L528-L562)에 따라 OUT을 한 번 정지하고 성공하면 한 번 비운다. 중단 요청이 실패해도 이번 부팅에는 더 제출하지 않는다. [완료 통지 전에는](https://github.com/espressif/esp-idf/blob/v5.5.7/components/usb/include/usb/usb_host.h#L630-L660) 버퍼와 콜백 상태를 그대로 둔다. SDK의 중단 함수 자체가 지연되거나 이미 전달된 바이트가 프린터 안에 남을 수 있다. 중단 요청만으로 미전송을 확정하지 않는다.
- `receive`는 IN 한 건씩 순서대로 전달한다. 다음 수신 호출까지 OUT이 있어도 받은 바이트를 보존한다. 대기 중이면 참과 빈 포인터·길이 0을, 연결 해제·오류·기한 만료에는 거짓을 반환한다. 한 IN을 끝까지 해석해 응답 뒤에 남은 바이트도 확인한다. 조회 OUT 완료보다 늦게 IN을 제출했고 앞선 응답과 버퍼에 남은 바이트가 없어야 해당 조회 번호를 준다. 시간이 같거나 출처가 불확실하면 0을 준다. 프린터 내부에 남은 응답은 호스트 기록만으로 배제할 수 없다.

[HTTPS 요청](main/station_client.c)은 성공과 오류 모두 반환 직전에 토큰 65바이트와 요청 512바이트 전체에 `volatile`로 0을 쓴다. [실물 검증](T17.md#usb-전송-중단과-수신-출처)은 미실행이다.

### USB와 요청 버퍼 호스트 시험

ESP-IDF v5.5.7 환경에서 이 디렉터리를 기준으로 실행한다. [USB 시험](test/station_usb.c)은 기존 대역으로 늦은 통지를 전달한다. [버퍼 시험](test/client/wipe.c)은 임시 사본에만 0이 아닌 초깃값과 관찰 함수를 넣어 두 배열의 수명이 끝나기 직전에 모든 바이트를 검사한다.

```sh
set -eu
out=$(mktemp -d)
node label.mjs 76 "$out/label.h" chalkcut_e2v
for opt in plain sanitized; do
    set -- -std=c11 -Wall -Wextra -Werror -DJOB_RESPONSE -Imain -Itest -I"$out"
    if [ "$opt" = sanitized ]; then set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all; fi
    cc "$@" test/station_usb.c main/trial.c main/station_reply.c -o "$out/$opt"
    "$out/$opt"
done
out=$(mktemp -d)
p="$IDF_PATH/components/http_parser"
sed 's/char token\[STATION_TOKEN_LENGTH + 1\], request\[512\];/char token[STATION_TOKEN_LENGTH + 1] __attribute__((cleanup(observe_token))) = {[0 ... 64]=1}, request[512] __attribute__((cleanup(observe_request))) = {[0 ... 511]=1};/' main/station_client.c >"$out/observed.c"
for opt in plain sanitized; do
    set -- -std=c11 -O2 -Wall -Wextra -Werror -Imain -Itest/client -Itest/token -I"$p" -I"$out"
    if [ "$opt" = sanitized ]; then set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all; fi
    cc "$@" test/client/wipe.c "$p/http_parser.c" -o "$out/$opt"
    "$out/$opt"
done
```

다음 명령은 기존 76mm 응답 시험 앱의 컴파일 옵션을 임시 디렉터리에 생성해 두 소스를 각각 교차 컴파일한다.

```sh
build=$(mktemp -d)
idf.py -B "$build" -D SDKCONFIG="$build/sdkconfig" -D TRIAL_MM=76 -D JOB_RESPONSE=ON reconfigure
python - "$build" "$(mktemp -d)" <<'PY'
import json, pathlib, shlex, subprocess, sys
build, objects = map(pathlib.Path, sys.argv[1:])
entries = json.loads((build / "compile_commands.json").read_text())
entry = next(e for e in entries if e["file"].endswith("/station_client.c"))
args = shlex.split(entry["command"])
for source in ["station_client", "station_usb"]:
    subprocess.run(args[:args.index("-o")] + ["-Wall", "-Wextra", "-Werror", "-c",
        str(pathlib.Path("main", source+".c").resolve()), "-o", str(objects / (source+".o"))],
        cwd=entry["directory"], check=True)
    print(source, "OK")
PY
```

### 결과 불명 뒤의 재개 조건

미전송이나 결과 불명으로 끝나면 필요한 시도 보고와 로그를 마친 뒤 [UART 송신](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/uart.html)을 최대 1초 기다리고 [보드를 재시작](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/misc_system_api.html#software-reset)한다. USB 인터페이스를 확보한 뒤에 분리돼도 같은 방식으로 처리한다. 이번 부팅에 정지한 엔드포인트와 응답 출처 기록을 초기화하고 다음 작업 전에 프린터 상태를 다시 확인하기 위해서다.

프린터를 발견한 직후 장치를 열거나 인터페이스를 확보하는 도중에 연결이 끊기면 [스테이션](main/station_trial.h)은 이전 주소를 버린다. 프린터를 다시 발견하고 준비 상태를 확인하면 보드를 재시작하지 않고 작업 조회를 시작한다.

작업이 없는 동안 프린터가 고장 나면 스테이션이 다음 한 건을 인수하고도 출력하지 못할 수 있으므로, 라벨을 받지 못한 회원은 데스크에 알리고 수리가 끝나면 다시 태그해 같은 무늬의 라벨을 받는다.

[USB 시험](test/station_usb.c)은 파서가 빈 상태에서 앞선 조회에 답이 없는 경우, 조회 전에 제출한 수신이 조회 완료 뒤에 도착하는 경우와 두 시각이 같은 경우를 나눠 출처가 0인지 확인한다. 전송 중에 연결을 끊거나 전체 길이의 실패 통지를 보내도 OUT 엔드포인트를 정지하고 비우는지 검사한다.

## 스테이션 신뢰 무늬 목록

[생성기](marker-list.mjs)는 격리 시험용 외부 파일의 각 줄을 `trial-6x6`과 짝지어 입력 순서대로 C 헤더에 쓴다. [원장 규칙](../../docs/history/decisions.md#2026-12-30)에 따라 테두리 안쪽 6×6칸을 왼쪽 위부터 행 순서로 읽는다. 검정은 0, 흰색은 1이다. 비트를 뒤집지 않는다.

- 각 줄은 ASCII `0`과 `1`만으로 정확히 36자여야 한다. LF와 CRLF를 허용하고 마지막 줄바꿈 한 번은 생략할 수 있다. 공백, 단독 CR, 빈 줄과 끝의 추가 줄바꿈은 거부한다. 빈 파일이나 똑같은 줄이 두 번 나온 파일도 거부한다. 회전하면 같아지는 무늬는 [격리 서버](../../apps/api/README.md#합성-작업과-함께-격리-스테이션-서버-실행하기)의 원장 등록 단계에서 거부하므로 함께 넣지 않는다.
- 저장소 밖의 합성 목록 경로를 `list`에 지정한다. 생성기는 입력 파일을 포함해 이미 존재하는 경로에는 쓰지 않는다. 출력에는 새 경로를 사용한다. 생성기를 직접 실행하면 경로 오류에는 사용법과 원인을, 내용 오류에는 사용법과 첫 오류의 줄 번호를 한 줄로 표시한다. 종료 코드가 0일 때만 이번 헤더를 사용한다.
- 헤더를 포함하는 쪽에서 `main`을 include 경로에 추가한다. [인수 검증 함수](main/station_job.h)에 `station_markers`와 `station_marker_count`를 함께 넘긴다. 현재 앱 빌드는 헤더를 사용하지 않는다. 생성기는 개수를 제한하지 않으며 통합 담당자가 실제 목록을 넣어 빌드한 뒤 파티션 여유를 확인한다.

저장소 루트에서 헤더만 만들거나 [호스트 시험](test/marker-list.test.mjs)을 실행한다. 시험은 임시 목록과 헤더를 만들고 C 검증 함수를 일반 설정과 ASan·UBSan 설정으로 각각 컴파일한다.

```sh
out=$(mktemp -d)
node firmware/esp32-s3/marker-list.mjs "$list" "$out/station_markers.h"
node --test firmware/esp32-s3/test/marker-list.test.mjs
```

헤더와 격리 서버에 한 번 읽은 목록을 그대로 쓰려면 [서버 준비 절차](../../apps/api/README.md#합성-작업과-함께-격리-스테이션-서버-실행하기)에 따라 `hash_file`을 준비하고 루트에서 `node_modules/.bin/tsc -p apps/api`를 실행한다. 새 `out` 디렉터리를 만든 뒤 다음 한 명령으로 헤더를 생성하고 같은 순서로 각 무늬를 `--marker`에 전달한다. 서버가 등록을 마치지 못하면 시험을 중단한다. 첫 줄에 접속 정보가 나오면 `tap 1`로 첫 회원의 작업을 요청하고 `jobs`로 인수와 전송 보고를 확인한다.

```sh
cat "$hash_file" - | node --input-type=module -e '
  import { generateMarkers } from "./firmware/esp32-s3/marker-list.mjs";
  import { start } from "./apps/api/.build/test/station-server.js";
  const markers = generateMarkers(...process.argv.splice(2));
  for (const bits of markers) process.argv.push("--marker", bits);
  await start();
' -- station-server "$list" "$out/station_markers.h"
```

## 시리얼 입력과 부팅 확인

프린터 대기 중에도 접속 설정을 등록할 수 있다. [장비 시험](T17.md#시리얼-입력과-부팅-확인)은 미실행이다.

### 시리얼 입력을 넘기는 순서

- [입력 버퍼](main/station_serial.h)는 정적 저장 공간에 두고 부팅 때 한 번만 0으로 초기화한다. 생산자 하나가 [UART에서 읽은 바이트](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/uart.html#receive-data)를 순서대로 `station_serial_push`에 넘긴다. 생산자는 작업을 조회하거나 전송하는 동안에도 실행할 수 있어야 한다.
- 용량은 32,768바이트다. 호출자가 설정한 전송 속도와 드라이버 여유에 따라 버틸 수 있는 시간이 달라진다. 8N1에서 한 바이트는 시작·정지 비트를 포함해 10비트다. 빈 버퍼는 9,600 baud에서 약 34.1초, 115,200 baud에서 약 2.84초 분량이다. 인수 5초, 결과 대기 10초, 보고 5초 동안 연속 입력은 각각 19,200바이트와 230,400바이트다. 실제 작업은 더 길어질 수 있다. 통합할 때 카운터 두 개와 드라이버 수신 공간을 별도로 확보하고 실제 속도에서 입력량을 제한하거나 수신 공간을 늘린다.
- 가득 차면 함수가 거짓을 반환하며 기존 입력을 덮어쓰지 않는다. 생산자가 거절된 바이트를 보관하고 자리가 날 때 같은 바이트부터 다시 넘긴다. 뒤의 바이트를 먼저 넘기지 않는다. [드라이버에서 유실](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/uart.html#use-interrupts)이 발생하면 잘린 명령을 이어 붙이지 않도록 앱이 입력 처리와 조회를 중단하고 원인 제거 후 재부팅한다.
- 작업을 맡은 태스크 하나만 `station_serial_step`을 호출한다. 한 번에 가장 오래된 바이트 하나를 꺼내 버퍼의 해당 칸을 지우고 [실행 함수](main/station_loop.h)에 0~255로 전달한다. 비어 있으면 -1을 전달하고 재진입하면 아무것도 꺼내지 않는다. 입력 모듈은 출력을 하지 않는다. 앱은 유휴 시 태스크를 쉬게 하고 실행 함수가 허용한 한 줄에만 LF를 붙여 기록한다.

### 부팅마다 프린터 확인

[시험 앱](main/station_trial.h)은 버튼 입력 없이 USB 호스트를 열고 `waiting for printer`를 한 번 기록한다. [USB 호스트](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/usb_host.html)가 장치를 감지했는데 3초 동안 연속으로 장치가 보이고 `NEW_DEV`가 오지 않으면 보드를 재시작한다. 장치가 사라지면 대기 시간을 지운다. 장치가 없거나 다른 장치로 인식된 경우에는 이 조건으로 재시작하지 않는다.

ZD421이 연결되면 [상태 조회](main/station_usb.c)로 `~HS`를 보내고 5초 간격으로 확인한다. [Zebra 문서](https://docs.zebra.com/us/en/printers/software/zpl-pg/c-zpl-zpl-commands/r-zpl-hs.html)에 따르면 용지 소진이나 헤드 열림 등으로 응답이 없을 수 있다. 무응답, 오류, 잔여 작업이 계속되는 동안 재부팅하거나 서버에 작업을 요청하거나 라벨을 보내지 않는다.

오류나 잔여 작업이 있다는 응답을 받아도 다음 조회까지 계속 수신한다. 이전 라벨의 `^HV`가 늦게 도착할 수 있기 때문이다. 앞선 수신이 끝나기 전에 다시 조회했거나 응답 뒤에 바이트가 남았다면 정상 응답을 받은 시점에 보드를 한 번 재시작해 출처 기록을 초기화한다. 새 조회에서 오류와 잔여 작업이 없으면 `printer ready`를 한 번 기록한다. 그래야 복구 직후 첫 작업의 `^HV`와 후속 `~HS`도 새로 대조할 수 있다.

### 입력 모듈 호스트 시험

ESP-IDF v5.5.7 환경에서 이 디렉터리를 기준으로 실행한다. [시험](test/station_input.c)은 실행 함수 대역으로 한 작업 중 들어오는 입력과 로그를 관찰하고, 별도 스레드에서 거절된 바이트를 재시도하며 버퍼 용량의 세 배인 98,304바이트를 보낸다. 세 번째 빌드에는 ThreadSanitizer를 지원하는 호스트 컴파일러가 필요하다.

```sh
set -eu
out=$(mktemp -d)
for opt in plain sanitized thread; do
    set -- -std=c11 -Wall -Wextra -Werror -pthread -Imain
    if [ "$opt" = sanitized ]; then set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all; fi
    if [ "$opt" = thread ]; then set -- "$@" -fsanitize=thread -fno-sanitize-recover=all; fi
    cc "$@" test/station_input.c main/station_serial.c -o "$out/$opt"
    "$out/$opt" >"$out/output"
    test ! -s "$out/output"
done
xtensa-esp32s3-elf-gcc -std=c11 -Os -Wall -Wextra -Werror -Imain -c main/station_serial.c -o "$out/station_serial.o"
```

## 스테이션 격리 시험 앱

[스테이션 앱](main/station_trial.c)은 시리얼 설정, Wi-Fi, HTTPS와 USB를 연결한다. 기존 시험과 함께 선택할 수 없다. [7단계 실물 시험](T17.md#스테이션-격리-시험-앱)에서 연속 출력과 장애 복구를 확인했다.

### 빌드와 입력 검사

ESP-IDF v5.5.7, Node.js 26.15.1과 OpenSSL을 준비하고 이 디렉터리에서 실행한다. `cert`는 격리 서버를 검증할 공개 PEM 인증서 한 장, `list`는 서버와 같은 [신뢰 무늬 목록](#스테이션-신뢰-무늬-목록)의 절대 경로다. 두 파일 모두 저장소 밖에 둔다. 개인키나 접속 자격은 빌드에 주지 않는다. `time.test`는 빌드 시험용 이름이다. 장비용 빌드에는 신뢰하는 격리망의 SNTP 서버 이름을 명시한다. 영문, 숫자, 점과 하이픈으로 된 1~253자를 받으며 외부 기본 서버는 없다.

```sh
set -e
dir=$(mktemp -d)
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D STATION_TRIAL=ON \
  -D STATION_CA="$cert" -D STATION_MARKERS="$list" -D STATION_SNTP=time.test build
python test/layout.py --station "$dir"
wc -c "$dir/chalkcut_station.bin"
sh test/station_build.sh "$cert" "$list"
```

- CMake는 구성할 때마다 빌드 디렉터리에 새 하위 디렉터리를 만든다. OpenSSL이 읽은 인증서만 [문자열로 포함](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-guides/build-system.html#embedding-binary-data)한다. 무늬 생성기는 새 경로에만 헤더를 쓴다. 필수 입력이 없거나 해석에 실패하면 해당 `-D` 인자를 안내하고 중단한다. [빌드 검사](test/station_build.sh)는 누락 3건, 잘못된 목록과 서버 이름, 입력 파일 보존을 확인한다.
- 기준 `03764bb`와 같은 합성 무늬 3개와 시험 인증서로 빌드했다. 앱은 753,296바이트에서 753,600바이트로 늘었고, 1,048,576바이트 [파티션](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-guides/partition-tables.html)에 남은 공간은 295,280바이트에서 294,976바이트로 줄었다. 실제 인증서와 목록으로 다시 검사한다. 배치 검사는 빌드 설정의 `STATION_CA` 경로에서 인증서를 다시 읽어 OpenSSL로 변환한 PEM 전체와 끝의 NUL이 앱에 연속해 있는지 확인한다. 검사할 때까지 원본 파일을 그대로 둔다.
- [시험 앱 설정](sdkconfig.station)에서 [Wi-Fi 디버그 출력](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/kconfig-reference.html#config-esp-wifi-debug-print)은 `CONFIG_ESP_WIFI_DEBUG_PRINT=n`으로 끈다. 접속 값과 요청 내용이 진단 메시지에 남지 않도록 [로그 수준](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/system/log.html)은 `CONFIG_LOG_DEFAULT_LEVEL_NONE=y`로 정했다. Wi-Fi와 TLS 모두 기본·최대 수준은 0이다. 네트워크 모듈은 설정 전달 전에도 Wi-Fi 태그가 꺼졌는지 확인한다. 앱은 실행 함수의 응답 한 줄에 LF만 붙인다.

### 격리 스테이션의 BOOT 버튼 입력

로컬 체험에서만 [BOOT 버튼](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html)을 태깅 입력으로 쓴다. 기본값은 `STATION_BOOT_TAP=OFF`다. [빌드와 입력 검사](#빌드와-입력-검사)의 준비물을 사용하고, CMake가 이전 선택을 기억하므로 빌드별로 새 디렉터리를 만든다. 다른 시험 앱에서는 이 옵션을 켤 수 없다.

```sh
set -e
dir=$(mktemp -d)
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D STATION_TRIAL=ON -D STATION_BOOT_TAP=ON \
  -D STATION_CA="$cert" -D STATION_MARKERS="$list" -D STATION_SNTP=time.test build
python test/layout.py --station --boot-tap "$dir"
sh test/boot_tap.sh
sh test/boot_tap.sh -fsanitize=address,undefined -fno-sanitize-recover=all
```

- [입력 태스크](main/station_trial.c)는 UART 수신을 시작한 뒤 GPIO0을 풀업 입력으로 약 10ms마다 읽는다. 놓음(높음), 누름(낮음), 다시 놓음을 차례로 각각 6회 연속 확인하면 기존 UART0(9,600 baud, 8N1)으로 `CHALKCUT_TAP`과 LF 한 줄을 보낸다. 부팅할 때 누르고 있던 버튼은 먼저 놓아야 한다. 재설정과 함께 누르면 다운로드 모드로 들어갈 수 있다.
- 수신 측은 LF로 구분한 본문 전체가 `CHALKCUT_TAP`일 때만 한 번 처리한다. 설정 응답과 버튼 신호는 각각 LF까지 [한 번에 전송](https://github.com/espressif/esp-idf/blob/v5.5.7/components/esp_driver_uart/src/uart.c#L1675-L1744)한다. 버튼으로 주소를 만들거나 인쇄를 요청하지 않는다. GPIO 설정이나 태스크 생성이 실패해도 설정 수신과 작업 조회는 계속한다.
- [호스트 검사](test/boot_tap.c)는 가상 GPIO와 UART로 두 빌드의 입력을 비교한다. 포트 열기, 펌웨어 기록, 버튼 조작과 실물 출력은 별도 승인 후 검증한다.

### 스테이션 상태등

DevKitC-1 v1.1의 [GPIO38 상태등](main/station_light.h)은 앱 초기화를 마치면 흰색으로 한 번 켜진다. 잠시 꺼진 뒤 3초마다 아래 순서로 첫 번째 해당 상태를 표시한다.

| 표시 | 의미 |
|---|---|
| 주황 1회 | 프린터 USB 준비를 기다린다. |
| 파랑 2회 | Wi-Fi 연결이나 IP 주소를 기다린다. |
| 보라 3회 | 시각 동기화나 서버 응답을 기다린다. 응답이 실패하거나 10초가 지나도 보라색으로 돌아간다. |
| 초록 빠르게 2회 | 현재 연결에서 빈 대기열을 포함한 정상 응답을 받은 지 10초가 지나지 않았다. |

빨강(오류), 청록(BOOT 태깅 인식), 노랑(출력 시도)과 분홍(정상 출력 후보와 서버 보고 확인)이 차례로 주기 표시보다 우선한다. **분홍이 켜져도 라벨 배출은 직접 확인한다.** 오류로 즉시 재부팅하면 빨강을 못 볼 수 있다. 상태등이 작동하지 않아도 작업을 계속하며 같은 작업은 다시 보내지 않는다.

### 설정과 시작 순서

1. 앱은 [NVS](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/storage/nvs_flash.html)를 지우지 않고 초기화한다. 초기화 실패 시 시작하지 않는다. 시리얼 수신과 [프린터 준비 확인](#부팅마다-프린터-확인)을 시작한다.
2. 장비 담당자는 기존 연결을 유지한다. 새로 열어야 하면 `port`에 확인한 UART0 포트, `dir`에 이 앱의 빌드 디렉터리를 지정한다. 빈 포트만 `python "$IDF_PATH/tools/idf_monitor.py" --no-reset --eol LF -b 9600 -p "$port" "$dir/chalkcut_station.elf"`로 연다. [자동 리셋을 끄고](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-guides/tools/idf-monitor.html#target-reset-on-connection) 줄 끝을 LF로 지정한다. 설치된 `esp-idf-monitor` 1.11.0은 ESP32-S3에서 기본으로 CR을 보내며 `idf.py monitor`에는 줄 끝을 바꾸는 옵션이 없다. 입력 표시와 저장을 끄고 [설정 명령](#스테이션-접속-설정과-토큰-관리)을 `ssid`, `pass`, `host`(인증서와 맞는 이름과 포트), `token`(스테이션별 임의 32바이트를 소문자 16진수 64자로 변환) 순서로 직접 입력한다. 한 줄씩 LF로 끝내고 `ok`를 기다린다. `status`가 `set,set,set,set`인지 확인한다. 서버에는 토큰 해시만 등록한다. 저장 실패 시 이전 값이 읽혀도 이번 부팅에는 조회하지 않는다. 자격 폐기와 재설정을 확인한 뒤 재부팅한다.
3. [USB Host](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/usb_host.html) 클라이언트 태스크 하나가 ZD421에 OUT 256바이트와 IN 한 패킷을 연결하고 분리 통지를 처리한다. 프린터 준비를 확인하기 전에는 `settings`가 거짓을 반환한다. 설정이 갖춰지면 Wi-Fi를 한 번 시작하고 [주소 확보와 이번 부팅의 첫 시각 동기화](#스테이션의-네트워크-준비-판정)를 차례로 기다린다. 전용 버퍼, 저장한 서버 주소, 인증서와 무늬 목록을 작업마다 같은 어댑터에 전달한다. 인수·인쇄·보고를 재시도하지 않는다.

[UART0](https://docs.espressif.com/projects/esp-idf/en/v5.5.7/esp32s3/api-reference/peripherals/uart.html#use-interrupts)은 9,600 baud, 8N1로 초당 최대 960바이트다. 드라이버 수신 공간은 4,096바이트(단순 환산 약 4.27초)다. 별도 수신 태스크가 작업 중에도 32,768바이트 버퍼(비어 있을 때 약 34.1초)에 옮긴다. 20초 연속 입력은 19,200바이트다. SDK 지연과 드라이버 관리 공간이 있어 두 용량의 합만큼 수신을 보장하지 않는다. 거절된 바이트부터 다시 밀어 넣고, 드라이버 유실이나 이벤트 큐 포화가 의심되면 재부팅까지 입력 처리와 조회를 멈춘다.

### 시험 앱 호스트 검사

[시험](test/station_trial.c)은 가상 USB와 서버, 시계, NVS를 사용한다. 무응답·오류·잔여 작업, 복구 뒤 다음 작업, 재부팅 뒤 중복 ID, 시리얼 입력 거절·유실과 저장 실패를 검사한다. UART 드라이버, USB 할당, Wi-Fi와 TLS의 실제 동작은 확인하지 않았다.

`clean`, `refused`, `unknown`에서는 [회원 대기열](../../apps/api/README.md#회원-대기열과-스테이션-연결)이 읽는 결과 한 줄을 대조한다. 출력 후보, 미전송, 결과 불명 모두 같은 작업 ID와 시도 보고 여부, 전송 함수 진입 여부를 포함한다. 전송 거절(`refused`)과 출력 관찰 오류(`observed_error`)가 발생하면 서버에 보고하기 전에 빨강이 켜지고, 보고를 기다리는 중에 이전 초록 표시가 되살아나지 않는지 확인한다.

```sh
set -e
out=$(mktemp -d)
node label.mjs 72 "$out/label.h" chalkcut_e2v
node label.mjs 76 "$out/second.h" chalkcut_e2v
node label-template.mjs "$out/second.h" "$out/station_label_template.h"
for mode in plain sanitized; do
  set -- -std=c11 -Wall -Wextra -Werror -Imain -Itest/adapter -Itest/attempt -I"$out"
  if [ "$mode" = sanitized ]; then set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all; fi
  cc "$@" -Dmain=attempt_tests -c test/attempt/host.c -o "$out/nvs.o"
  cc "$@" test/station_trial.c main/station_loop.c main/station_serial.c main/station_adapter.c \
    main/station_attempt.c main/station_cycle.c main/station_dispatch.c main/station_reply.c \
    main/station_label.c main/station_raster.c main/station_observation.c main/station_job.c \
    "$out/nvs.o" -o "$out/trial"
  for t in gone_before_open missing_before_open gone_at_claim invalid_open \
      stuck late_device enumerated boot clean duplicate silence error pending late refused observed_error unknown disconnect retry loss storage; do
    "$out/trial" "$t"
  done
done
```

## 가상 SEN-21274 주소 읽기

저장소 루트에서 Node.js만으로 [시연](sen21274.mjs)과 [시험](test/sen21274.test.mjs)을 실행한다. 시연에는 네트워크 권한을 주지 않는다. 외부 입력, 장비와 서버가 필요 없다.

```sh
node --permission firmware/esp32-s3/sen21274.mjs
node --test firmware/esp32-s3/test/sen21274.test.mjs
```

```text
tap 1: HTTPS, repeat unchanged
tap 2: HTTPS, address changed
```

- `createTag()`가 돌려주는 `station.write(encodeTrial(id))`로 시험 주소를 교체한다. `id`는 영문 소문자와 숫자 1~237자로 만든 합성 식별자다. 대상은 `tap.invalid`로 고정한다. `phone.read()`는 주소를 메모리에서만 돌려준다. 주소와 `phone.bytes()`로 얻은 바이트 사본은 로그에 남기지 않는다.
- [ST AN4911](https://www.st.com/resource/en/application_note/dm00328901.pdf) §3~6과 [SparkFun ST25DV64KC 문서](https://docs.sparkfun.com/SparkFun_ST25DV64KC_Arduino_Library/api_SFE_ST25DV64KC_NDEF/)를 따른다. 8바이트 CC는 `E2 43 00 01 00 00 03 FF`다. `03 FF`는 CC를 뺀 8,184바이트를 8로 나눈 값이다. SparkFun 기본값의 `40`을 읽기 전용 표시 `43`으로 바꾸고 `phone.write()`는 항상 거부한다. 실물의 무선 쓰기 보호 설정은 별도 검증 대상이다.
- CC 뒤에는 `03 L D1 01 P 55 04`, 합성 호스트와 경로, 끝 표시 `FE`를 둔다. 단일 URI 레코드의 본문 길이 P에는 HTTPS 식별값 `04`를 포함한다. 메시지 길이 L은 P+4이며 한 바이트로 표현하는 254까지만 지원한다.
- 쓰기 한 번은 CC부터 끝 표시까지 전달된 바이트 전체를 교체한다. 중단을 재현하려면 `station.write(bytes.slice(0, cut))`로 앞부분만 넘긴다. 이전 기록의 나머지는 이어 붙이지 않는다. 빈 태그, 손상된 형식과 미완성 기록은 `null`로 읽힌다. 형식이 맞는 다른 합성 주소로 바뀐 경우는 구별할 수 없다.

두 차례의 태깅 시점은 시연에서 직접 지정한다. EEPROM 쓰기 순서와 전원 차단, 무선 통신, 휴대폰 호환성, 접촉 구분과 유효시간, 서버 권한과 출력은 검증하지 않는다.

## 가상 BOOT 태깅

저장소 루트에서 `node --test firmware/esp32-s3/test/boot-contact.test.mjs`로 [두 휴대폰의 접촉](test/boot-contact.test.mjs)을 시험한다. 실제 버튼과 무선 통신, 브라우저 로그인, 인쇄는 사용하지 않는다.

1. 격리 시험마다 [가상 태그](sen21274.mjs)의 `createBootContact({ station, gym, now })`를 한 번 호출하고 두 휴대폰이 함께 쓴다. 합성 스테이션과 암장, [활성화 판정](../../apps/api/nfc-checkin/tap-activation.ts)과 같은 밀리초 시계(기본값 `Date.now`)를 쓴다.
2. `press('A')` 또는 `press('B')`로 선택한 휴대폰에만 `{ phone, address }`를 전달한다. 누른 채 다시 눌러도 주소가 더 나오지 않는다. 주소는 메모리에서만 읽고 열거나 기록하지 않는다.
3. `release(phone, true)`로 접촉을 확인한다. 두 번째 인자가 정확히 `true`일 때만 확인하며, 두 접촉이 겹치면 놓는 순서와 관계없이 둘 다 중첩으로 보고한다. 놓은 뒤 다시 누르면 새 주소가 나온다.
4. [발급 요청](../../apps/api/nfc-checkin/issue-request.ts)의 `readContact(tokenHash, signal)`에 같은 이름의 함수를 넘긴다. 주소 경로의 첫 슬래시를 뺀 64자 토큰을 SHA-256으로 해시한다. 버튼을 놓기 전의 조회는 최종 보고를 기다린다. 모르는 해시나 취소된 조회는 `undefined`를 돌려준다.

활성화 판정은 처음 누른 시각부터 15초 미만과 30초 미만을 각각 시험한다. 같은 스테이션에서 다른 접촉을 재현할 때는 시작 시각을 최소 1ms 떨어뜨린다. 늦게 연 알림도 조회할 수 있도록 시험 중에는 해시별 보고를 보관하고 시험이 끝나면 인스턴스를 폐기한다.

## PN532 휴대폰 태깅 시험

[독립 앱](pn532/main/trial.c)은 ELECHOUSE NFC MODULE V3의 HSU(스위치 1·2 OFF)를 쓴다. ESP32-S3-DevKitC-1 v1.1의 UART1은 TX GPIO17→RXD, RX GPIO18←TXD, 115200 8N1이다. [NXP 매뉴얼](https://www.nxp.com/docs/en/user-guide/141520.pdf) §6.2.2.2, §6.3.2, §7.2.11, §7.3.14~17에 따라 모듈을 깨우고 수동 모드의 Type 4 태그로 응답한다. 읽기 전용 NDEF 파일에는 합성 HTTPS 주소 한 건만 둔다. 플래시 초기화, 네트워크 접속과 출력은 하지 않는다.

ESP-IDF v5.5.7 환경을 연 뒤 이 문서가 있는 디렉터리에서 [호스트 검사](pn532/host.c)와 빌드만 실행한다.

```sh
cd pn532
out=$(mktemp -d)
cc -std=c11 -Wall -Wextra -Werror host.c -o "$out/host" && "$out/host"
cc -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all host.c -o "$out/sanitized" && "$out/sanitized"
idf.py -B "$out/build" -D SDKCONFIG="$out/build/sdkconfig" build
esptool.py --chip esp32s3 image_info "$out/build/pn532_trial.bin"
```

빌드 출력에 나오는 플래시 명령은 실행하지 않는다. RAM 전용 설정 두 개와 이미지의 DRAM·IRAM·RTC_DATA 구간, IRAM 진입점, 체크섬과 해시를 확인한다. 장비 사용은 별도 확인을 거친다.

- `PN WAIT`는 모듈이 대기 명령을 수신했다는 뜻이다. 한 번에 최대 60초간 활성화 응답을 기다린다. 초기 통신은 최대 세 번 시도한다. 태깅이 세 번 연속 실패하면 모듈을 깨워 대기 명령을 취소하는 ACK 프레임을 보낸다. `PN STOP`은 앱의 종료를 뜻한다. 모듈은 취소에 응답하지 않으므로 표식만으로 취소 성공을 확인할 수 없다.
- `PN TAP`은 카드 활성화, `PN NDEF`는 길이 또는 본문의 읽기 응답 전송을 뜻한다. 태그를 떼면 파일 선택이 초기화된다. 표식만으로 휴대폰에서 주소가 열렸다고 판단할 수 없다.
- 장비 담당자가 [Apple의 백그라운드 읽기 조건](https://developer.apple.com/documentation/corenfc/adding-support-for-background-tag-reading)에 맞춰 iPhone 16 Pro의 잠금을 풀고 카메라와 지갑을 닫은 뒤 태그한다. 필요하면 알림을 눌러 시험 페이지가 열리는지 확인한다. 주소 원문은 남기지 않는다.
