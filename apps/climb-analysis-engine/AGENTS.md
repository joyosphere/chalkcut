# 영상 분석 엔진

**Parent context:** `../../AGENTS.md`

목표 경로는 `apps/engine`이다. 엔진이 실시간 영상을 분석해 사용자별 클립을 만들고 썸네일과 영상을 별도 S3 키로 업로드한다. Field Studio와 모델 개선용 Workbench의 신규 개발은 후속 로드맵에 둔다.

현재 현장 촬영과 영상 처리 코드는 `studio/`에, 라벨과 예측 구간을 비교하는 평가 코드는 `engine_lab/`에 있다.

- 카메라·모델·클립 기록 경로를 변경할 때는 [Field Studio 운영 문서](FIELD-CONSOLE.md)에서 입력 장치, 모델 핀, 로컬 점검 명령을 확인한다.
- 평가 입력이나 귀속 로직을 변경할 때는 [Workbench 평가 절차](WORKBENCH.md)에 따라 같은 라벨과 예측 구간으로 결과를 비교한다.
- 관련 검사는 `tests/`에서 고른다. [엔진 CI](../../.github/workflows/engine-unit.yml)가 실행하는 테스트와 실제 카메라가 필요한 검증을 구분해 보고한다. 시험 파일을 추가하거나 옮기거나 지울 때는 [엔진 시험 목록](TESTS.md)과 워크플로를 같은 변경에서 고친다.
