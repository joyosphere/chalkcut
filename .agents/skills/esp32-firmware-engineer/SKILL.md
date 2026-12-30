---
name: esp32-firmware-engineer
description: ESP-IDF C/C++ 펌웨어의 빌드 오류, 파티션 배치, 메모리 수명, 주변장치 통신과 패닉을 구현·검토·진단할 때 사용한다.
---

# ESP-IDF 펌웨어 점검표

ChalkCut에서는 [장비 작업 경계](../chalkcut-esp32-firmware/SKILL.md#장비-작업-경계)를 먼저 확인한다. 빌드와 테스트는 [해당 체크아웃의 절차](../../../firmware/esp32-s3/README.md)를 따른다.

1. `idf.py --version`, 실제 빌드의 `sdkconfig`, 모듈 표기와 연결 구성을 대조한다. 증상을 빌드, 부팅, 초기화, 전송 중 어느 단계에서 재현하는지 좁힌다.
2. 아래에서 관련 항목만 확인한다. 참고 파일이 없으면 [고정한 원문](https://github.com/adamlipecz/esp32-firmware-engineer-skill/tree/2d5737faed742c09dfe89197871b635e7608376b/esp32-firmware-engineer/references)에서 같은 이름을 찾는다. 예제 명령을 자동 실행하지 않는다.
3. 실패를 재현한 입력으로 수정 후 결과를 비교한다. 하드웨어 없이 판단할 수 없는 전원·타이밍·배선 문제는 검증 범위에서 분리한다.

| 증상 | 확인할 근거 | 선택 참고 자료 |
|---|---|---|
| 링크 실패 또는 크기 증가 | 타깃, 컴포넌트 의존성, 맵 파일과 실제 파티션 경계 | `references/partitions-and-sdkconfig.md` |
| 통신 정지 | 버스 소유자, 제한 시간, 분리 후 미완료 전송의 처리 순서 | `references/communication-protocols.md` |
| 재연결 후 메모리 부족 | DMA 버퍼의 할당 조건, 콜백 종료 시점, 해제 순서, 최소 여유 힙 | `references/memory-optimization.md` |
| 간헐적 정지 | ISR에서 태스크로 넘기는 경로, 큐 포화 및 워치독 | `references/rtos-patterns.md` |
| 패닉 또는 리셋 | 저장된 로그의 첫 오류와 동일 이미지의 ELF로 해석한 백트레이스 | `references/panic-log-triage.md` |
