# 로컬 Workbench 구간·귀속 평가

검수된 원본 시각 라벨과 별도 파일에 저장한 예측 구간을 비교합니다. 영상이나 모델을 열지 않고, Field Studio의 trace·메모·클립을 가져오지도 않습니다. 네트워크와 추가 패키지는 필요하지 않습니다.

## Field 입력 식별자 확인

`python3 -m engine_lab.workbench verify-input "<승인된 전체 커밋>:<승인된 세션 SHA-256>"`은 라벨 평가와 별개의 명령입니다. Field와 같은 체크아웃, 승인된 모델 핀과 실행 환경이 필요합니다. 명시한 핀으로 새 엔진을 생성하고 소스와 세션이 일치하면 `chalkcut.field-input.v1` manifest의 SHA-256 한 줄을 출력합니다. 프레임을 읽거나 추론하지 않으며, 실행 중인 Field 입력이나 다음 세션의 선택을 바꾸지 않습니다. 이 값은 전체 EngineRelease의 적합성 인증이나 배포 승인이 아닙니다.

## 합성 예시

이 문서가 있는 폴더에서 다음 블록을 실행하세요. 임시 디렉터리에 합성 revision과 예측 파일을 만들고, 평가를 마치면 삭제합니다. 라벨의 검수자와 허가는 계약을 설명하기 위한 가상 값입니다.

```sh
(
  set -eu
  export PYTHONPATH="$PWD" PYTHONDONTWRITEBYTECODE=1
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  mkdir revisions
  cat > sources.json <<'JSON'
{
  "401":{"session":"101","parent_source":"201","split":"dev","blind":false,
         "first_us":100,"last_us":1000,"research_allowed":true,
         "purpose":"engine_evaluation","until":"2099-12-31","root_id":"301"}
}
JSON
  cat > labels.json <<'JSON'
{
  "601":{"media":"401","kind":"attempt","start_us":[200,220],"end_us":[300,300],
         "human_reviewed":true,"reviewer":"501","prediction_seen":false,
         "ownership":"confirmed","owner":"81"},
  "602":{"media":"401","kind":"no_climb","start_us":[500,500],"end_us":[800,800],
         "human_reviewed":true,"reviewer":"501","prediction_seen":false,
         "ownership":"unknown","owner":null}
}
JSON
  revision=$(python3 -m engine_lab.label_intake --store revisions \
    --sources sources.json --labels labels.json)
  cat > cuts.json <<'JSON'
[
  {"id":"701","media":"401","start_us":198,"end_us":303},
  {"id":"702","media":"401","start_us":510,"end_us":610},
  {"id":"703","media":"401","start_us":820,"end_us":900}
]
JSON
  python3 -m engine_lab.workbench --store revisions --revision "$revision" \
    --cuts cuts.json --start-tolerance-us 2 --end-tolerance-us 3

  printf '%s\n' '{"701":"82","702":null,"703":"81"}' > owners.json
  python3 -m engine_lab.workbench --store revisions --revision "$revision" \
    --cuts cuts.json --start-tolerance-us 2 --end-tolerance-us 3 --owners owners.json
)
```

**예상 결과:** 일치 1건, 놓친 시도 0건, 오탐 1건, 미평가 1건입니다. 예측 `701`은 시도 `601`의 시작 범위보다 2µs 이르고 종료보다 3µs 늦어 허용 오차 안에 있습니다. `702`는 검수한 비등반 구간(총 300µs)에 완전히 포함되므로 오탐입니다. `703`은 검수 범위 밖이므로 오탐으로 세지 않습니다. 모델 정확도나 영상 소유권을 검증한 결과는 아닙니다.

## 검수한 revision 기록하기

운영자는 두 JSON 파일을 직접 지정합니다. `--sources`에는 연구 목적으로 사용할 수 있는 원본의 메타데이터를, `--labels`에는 예측을 보지 않은 사람이 독립적으로 검수한 라벨을 넣으세요. 예시의 허가·검수 값을 실제 자료에 그대로 쓰면 안 됩니다. 파일에는 로컬 가명 ID만 쓰고 영상 경로, 이름, 예측 결과는 넣지 마세요. 이 명령은 영상이나 Field Studio 기록을 찾아 읽지 않습니다.

- `--store`는 미리 만든 로컬 폴더입니다. 성공하면 그 폴더에 revision을 기록하고 표준 출력에는 SHA-256 한 줄만 남깁니다. 같은 입력으로 다시 실행해도 같은 ID가 나옵니다. 검증에 실패하면 revision을 추가하지 않고 종료 코드 2를 반환합니다.
- 기본 형식은 v1입니다. v2를 쓰려면 예를 들어 `--holdout-axes person`을 추가하고 각 source에 `"groups":{"person":["801"]}`처럼 해당 축의 가명 그룹을 명시하세요. 선언한 축의 그룹은 서로 다른 split에 걸칠 수 없습니다. 축 없이 `--holdout-axes`만 지정하면 축을 선언하지 않은 v2가 되며, 각 source에는 적어도 `"groups":{}`가 필요합니다.
- 정정할 때는 `--parent "$revision"`을 추가하고 수정분만이 아니라 전체 source·label을 전달하세요. 기존 revision은 그대로 남습니다. 부모를 생략하면 별도 이력이 시작됩니다.

## 귀속 결과 읽기

첫 번째 명령은 기존 구간 보고서만 출력합니다. 두 번째 명령은 같은 보고서에 `ownership`을 추가합니다. `--owners` 파일은 정답이 아니라 예측값입니다. 모든 예측 구간 ID를 정확히 한 번씩 쓰고, 값에는 로컬 가명 ID 또는 명시적 귀속 보류를 뜻하는 `null`을 넣습니다. 키가 빠졌거나 중복됐거나 예측에 없는 키가 있으면 평가하지 않습니다.

- 예시에서 검수자가 확인한 소유자는 `81`이지만 구간 `701`의 예측은 `82`입니다. 따라서 `verified_wrong=1`, `verified_assignments=1`, `wrong_owner_rate=1.0`, **`wrong_owner_veto=true`**입니다. 다른 구간을 아무리 많이 맞혀도 확인된 오귀속 한 건이면 이 값은 참입니다.
- `702`와 `703`에는 대응하는 등반 시도가 없습니다. 따라서 각각 `unmatched_withheld=1`, `unmatched_assigned=1`로 집계합니다. 시도는 일치하지만 검수 라벨의 소유자가 `unknown`인 경우에는 `unknown_withheld`와 `unknown_assigned`로 구분합니다.
- 소유자가 확인된 경우에도 예측이 보류되면 `verified_withheld`입니다. 오귀속률의 분모에는 `verified_correct`와 `verified_wrong`만 들어가며 분모가 0이면 비율은 `null`입니다. veto가 거짓이라는 결과는 오귀속이 관측되지 않았다는 뜻이지 게시 승인이나 접근 권한을 뜻하지 않습니다.

## 입력과 실패 처리

- 신뢰하는 로컬 revision 폴더와 기대하는 SHA-256을 명시하세요. 평가기는 저장 형식(v1/v2), 지정한 revision과 조상의 digest, 연구 목적과 범위를 검증하고 현재 revision의 허가가 만료됐으면 거부합니다. 출력에 사용한 revision과 두 허용 오차를 남깁니다.
- 라벨은 원본 시각 기준이며 모든 검수자가 예측을 보지 않았다고 기록해야 합니다. 예측 파일에는 예시의 네 필드만 넣습니다. ID는 숫자로 구성된 가명 문자열이고 시간은 원본 기준 정수 마이크로초입니다. 실제 독립성이나 허가의 진위까지 파일로 증명할 수는 없습니다.
- 입력이 잘못되면 결과를 출력하지 않고 표준 오류에 원인을 기록한 뒤 종료 코드 2를 반환합니다.

## 합성 관측으로 단일 판정 규칙 재생하기

`engine_lab.decision_replay`는 현재 체크아웃의 실제 `studio.engine.Decision.step`만 호출합니다. 같은 입력을 다시 재생하면 새 판정기에서 시작합니다. 이 문서가 있는 폴더에서 다음 예시를 실행할 수 있습니다.

```python
from fractions import Fraction
from engine_lab.decision_replay import Observation, replay

fixed = tuple(Observation(
    schema="chalkcut.decision-step.v1", t=Fraction(i, 10), left="UP", right="UP", valid=True,
    shins=(False, False), thighs=(False, False), low=(False, False),
    reliable_bilateral=False, terminal_edge_contact=False, reset=False,
) for i in range(11))
assert replay(fixed) == replay(fixed)
assert replay(fixed)[-1]["state"] == "CLIMBING"
```

모든 필드를 명시해야 합니다. `t`는 원본 시각(초)입니다. 유한한 `float` 또는 `fractions.Fraction`을 전달하면 재생기가 형 변환이나 반올림 없이 판정기에 그대로 넘깁니다. 발 상태는 `UP/DOWN/GUARD/UNKNOWN`, 세 쌍은 각각 왼쪽·오른쪽 순서의 불리언 튜플입니다. 재생 한 번에는 한 입력원의 연속 구간을 실제 호출 순서대로 전달하세요. 표시 행이나 예측 클립에서 누락된 값을 채우지 않습니다.

v1은 **입력 형식**의 버전이지 규칙이나 모델의 릴리스 ID가 아닙니다. 출발 시간·착지 가중치 등은 현재 체크아웃의 엔진 코드를 따릅니다. 이 예시는 상태머신의 합성 입력만 다루며 현장 관측 수집, 소유자 판정, 두 규칙 비교, 정확도 평가를 수행하지 않습니다.

## 합성 정정 revision으로 다음 Lab 세션 선택하기

이미 검증된 기준 핀으로 연 `SyntheticLab`에서 `run = lab.evaluate_revision(candidate_pin, root, revision)`을 호출합니다. `root`는 신뢰하는 로컬 합성 fixture 저장소의 경로이고, `revision`은 정정본의 정확한 SHA-256입니다. 후보 핀은 `verify-input` 명령에 넣는 값과 같은 `<승인된 전체 커밋>:<승인된 세션 SHA-256>` 형식입니다. 호출자가 만든 cuts나 이력 파일은 입력받지 않습니다.

이 경로는 EL7 장면 하나만 재생합니다. 매체 401, 세션 101, 원본 201, 허가 루트 301의 dev 장면(0~3,400,000µs)에서 부모가 있는 시도 라벨 601을 평가합니다. 양쪽 핀에 각각 같은 검정 프레임 35장을 10Hz로 전달합니다. `run.baseline`과 `run.candidate`에는 각 실행에서 얻은 구간, 구간별 귀속 관측, 귀속 평가가 있고, `run.history`에는 두 실행의 검증된 입력 digest와 해당 revision의 시간 집계가 있습니다.

평가는 핀을 바꾸지 않습니다. 허가가 유효하고 후보의 모든 예측에서 독립 검수를 명시한 합성 정답과 귀속이 맞아야 `lab.select(run)`으로 다음 Lab 세션의 핀을 바꿀 수 있습니다. 귀속이 미확인인 경우에는 오귀속 veto가 없어도 선택할 수 없습니다. 가장 최근에 이 Lab이 직접 만든 비교 객체만 선택할 수 있으며, `lab.rollback()` 역시 이후에 열 세션에만 영향을 줍니다. 여기서 검수·허가는 fixture에 명시한 조건일 뿐 실제 사람의 검수나 연구 동의를 증명하지 않습니다. Field 설정은 바뀌지 않습니다.

## 저장된 두 예측 구간을 같은 원본 시각에서 조회하기

이 문서가 있는 폴더에서 실행하세요. `--run`은 저장한 비교 기록이고, `RUN_SHA256`은 그 기록과 별도로 보관한 기대 SHA-256입니다. 각 역할에는 다른 원본의 구간까지 포함한 해당 역할의 전체 Cut JSON 배열을 전달합니다.

```sh
python3 -m engine_lab.sync_command --store revisions --run comparison.json \
  --run-id "$RUN_SHA256" --media 401 --at-us 300 \
  --baseline baseline-cuts.json --candidate candidate-cuts.json
```

예를 들어 `{"baseline": [], "candidate": ["2"]}`는 원본 시각 300µs에 후보 구간 `2`만 걸쳐 있다는 뜻입니다. 구간 시작은 포함하고 끝은 제외합니다. 한쪽 파일을 보관하지 않았다면 해당 옵션을 생략하세요. 그 역할은 빈 배열이 아니라 `null`로 표시됩니다. 입력이나 검증 근거가 맞지 않으면 결과를 출력하지 않습니다. 이 명령은 저장된 예측만 조회하며 원본 프레임이나 실제 모델을 재생하지 않습니다.
