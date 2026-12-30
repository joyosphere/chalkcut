# 엔진 시험 목록

이름이 `test_*.py`나 `*_checks.py`인 엔진 파일을 모두 한 번씩 적고, [엔진 CI](../../.github/workflows/engine-unit.yml)가 어떻게 실행하는지와 무엇이 필요한지를 기록한다. 실행 규칙은 [검사 범위](../../docs/harness.md#검사-범위)에 있다.

## CI에 넣는 기준

모델 파일, macOS 전용 도구, 카메라, 비공개 자료 없이 Linux arm64에서 [고정한 패키지](requirements-engine-tests.txt)만으로 건너뛰는 시험 없이 통과하는 파일은 CI에 넣는다. 네이티브 모듈이 필요한 시험은 저장소의 C 코드를 직접 빌드하므로 넣는다. 지금은 표의 모든 파일이 이 기준을 만족하며 제외한 파일은 없다.

- 직접: 워크플로가 [실행기](tests/run_suites.py)에 이름을 넘긴다.
- 별도 단계: 실행기를 확인하는 시험이므로 실행기보다 먼저 실행한다.
- 파일 이름: 그 파일이 이 파일의 시험을 불러와 함께 실행한다. 두 번 실행하지 않도록 워크플로에는 적지 않는다.
- 제외: CI가 실행하지 않는다. 셋째 열에 이유를 적는다. 비워 두거나 `없음`으로 두면 목록 시험이 실패한다.

파일을 추가하거나 옮기거나 지우면 이 표와 워크플로를 같은 변경에서 고친다. 표, 워크플로, Git이 추적하는 파일이 서로 다르면 [목록 시험](tests/test_run_suites.py)이 실패한다. 이 시험은 다른 파일의 시험을 불러온다고 적은 행에서 import가 이어지는지만 확인하므로, 불러온 시험이 실제로 등록됐는지는 실행한 시험 수로 확인한다.

CI가 통과해도 실제 카메라, 현장 영상, 모델의 추론 결과와 macOS에서만 실행되는 분기는 확인한 것이 아니다. [배포한 시제품 휠의 검사](tests/check_prototype_wheel.py)는 휠 파일을 인자로 받는 별도 명령이라 이 표에 없다.

## 파일별 실행 방법

시험 수와 시간은 2026-12-30에 네트워크를 끊은 Linux arm64 컨테이너(Ubuntu 26.04, Python 3.14.4)에서 파일을 하나씩 실행기로 실행한 값이다. `studio/test_engine.py`만 `python3 -m unittest studio.test_engine`으로 실행했다. 건너뛴 시험은 모든 파일에서 0건이다. 시간에는 Python을 시작하는 시간이 들어 있고 컴퓨터의 부하에 따라 달라진다. 시험 수가 0인 세 파일은 `field_server_checks.py`가 상속해 실행하는 시험 묶음이다. 필요한 도구는 그 도구만 뺀 컨테이너에서 실패하거나 건너뛴 파일로 확인했다. C 컴파일러가 필요한 파일에는 Python 헤더도 있어야 한다.

| 파일 | CI 실행 | 필요한 도구 또는 제외한 이유 | 시험 수 | 시간(초) |
|---|---|---|---:|---:|
| `studio/test_engine.py` | `test_release_source.py` | 없음 | 31 | 0.5 |
| `tests/clip_evaluation_checks.py` | `test_dataset.py` | 없음 | 9 | 0.5 |
| `tests/evaluation_summary_checks.py` | `test_dataset.py` | 없음 | 7 | 0.5 |
| `tests/field_client_checks.py` | `test_release_source.py` | Node.js | 4 | 1.0 |
| `tests/field_import_clock_checks.py` | `test_release_source.py` | FFmpeg | 0 | - |
| `tests/field_import_gate_checks.py` | `test_release_source.py` | 없음 | 0 | - |
| `tests/field_launcher_checks.py` | `test_release_source.py` | curl | 24 | 15.6 |
| `tests/field_library_checks.py` | `test_release_source.py` | 없음 | 27 | 1.4 |
| `tests/field_server_checks.py` | `test_release_source.py` | FFmpeg | 47 | 11.8 |
| `tests/field_service_checks.py` | `test_release_source.py` | FFmpeg | 0 | - |
| `tests/file_clock_checks.py` | `test_release_source.py` | 없음 | 9 | 1.7 |
| `tests/input_release_checks.py` | `test_field_detector_input.py` | 없음 | 13 | 2.5 |
| `tests/label_intake_checks.py` | `test_dataset.py` | 없음 | 4 | 1.8 |
| `tests/ownership_evaluation_checks.py` | `test_dataset.py` | 없음 | 5 | 0.4 |
| `tests/studio_marker_checks.py` | `test_release_source.py` | 없음 | 4 | 0.4 |
| `tests/test_camera_clock_continuity.py` | 직접 | 없음 | 1 | 0.5 |
| `tests/test_camera_inflight_cut.py` | 직접 | 없음 | 6 | 1.2 |
| `tests/test_camera_missing_pts.py` | 직접 | 없음 | 4 | 0.7 |
| `tests/test_camera_queue_status.py` | 직접 | 없음 | 6 | 7.0 |
| `tests/test_camera_selected_source_time.py` | 직접 | FFmpeg | 14 | 2.7 |
| `tests/test_dataset.py` | 직접 | 없음 | 58 | 6.6 |
| `tests/test_decision_replay.py` | 직접 | 없음 | 9 | 0.3 |
| `tests/test_decoder_fd.py` | 직접 | FFmpeg | 8 | 5.4 |
| `tests/test_disagreement.py` | 직접 | 없음 | 6 | 0.7 |
| `tests/test_event_topology.py` | 직접 | 없음 | 10 | 0.6 |
| `tests/test_feedback_revision_history.py` | 직접 | 없음 | 1 | 0.4 |
| `tests/test_field_boundary_source.py` | 직접 | 없음 | 6 | 0.9 |
| `tests/test_field_brand_assets.py` | 직접 | 없음 | 5 | 0.4 |
| `tests/test_field_camera_export.py` | 직접 | 없음 | 8 | 0.7 |
| `tests/test_field_camera_finalize.py` | 직접 | 없음 | 7 | 0.6 |
| `tests/test_field_camera_input_verification.py` | 직접 | 없음 | 13 | 0.7 |
| `tests/test_field_camera_stream.py` | 직접 | 없음 | 15 | 1.4 |
| `tests/test_field_decision_source.py` | 직접 | 없음 | 6 | 0.3 |
| `tests/test_field_design_conformance.py` | 직접 | 없음 | 8 | 0.4 |
| `tests/test_field_detector_input.py` | 직접 | 없음 | 33 | 2.2 |
| `tests/test_field_feedback.py` | 직접 | 없음 | 6 | 0.4 |
| `tests/test_field_frame_step.py` | 직접 | 없음 | 4 | 0.7 |
| `tests/test_field_live_ownership.py` | 직접 | 없음 | 5 | 0.8 |
| `tests/test_field_media_file_input.py` | 직접 | FFmpeg | 8 | 1.2 |
| `tests/test_field_media_overlay.py` | 직접 | 없음 | 12 | 0.6 |
| `tests/test_field_media_ring.py` | 직접 | 없음 | 8 | 0.8 |
| `tests/test_field_selection_contract.py` | 직접 | 없음 | 3 | 3.6 |
| `tests/test_field_server_get_errors.py` | 직접 | 없음 | 6 | 0.6 |
| `tests/test_field_shell_source.py` | 직접 | 없음 | 8 | 0.7 |
| `tests/test_field_timeline_source.py` | 직접 | Node.js | 3 | 0.9 |
| `tests/test_field_type_assets.py` | 직접 | 없음 | 4 | 0.5 |
| `tests/test_file_clock_pixels.py` | 직접 | FFmpeg | 4 | 3.6 |
| `tests/test_frame_pair.py` | 직접 | 없음 | 5 | 0.3 |
| `tests/test_live_join.py` | 직접 | 없음 | 11 | 0.5 |
| `tests/test_live_reader.py` | 직접 | FFmpeg, C 컴파일러 | 18 | 8.0 |
| `tests/test_live_reader_deadlines.py` | 직접 | FFmpeg, C 컴파일러 | 2 | 1.3 |
| `tests/test_manual_selection.py` | 직접 | 없음 | 6 | 1.5 |
| `tests/test_mov_approved_session.py` | 직접 | 없음 | 9 | 0.2 |
| `tests/test_mov_child.py` | 직접 | FFmpeg, C 컴파일러 | 6 | 0.8 |
| `tests/test_mov_launcher_matrix.py` | 직접 | FFmpeg, C 컴파일러 | 1 | 4.6 |
| `tests/test_mov_precheck.py` | 직접 | C 컴파일러 | 7 | 0.9 |
| `tests/test_mov_record_install.py` | 직접 | 없음 | 3 | 0.5 |
| `tests/test_mov_release_record.py` | 직접 | 없음 | 8 | 0.5 |
| `tests/test_mov_timing.py` | 직접 | FFmpeg | 11 | 1.1 |
| `tests/test_mov_timing_core.py` | 직접 | FFmpeg | 9 | 0.6 |
| `tests/test_mov_timing_owner.py` | 직접 | FFmpeg | 11 | 2.2 |
| `tests/test_native_exec_spec.py` | 직접 | FFmpeg, C 컴파일러 | 4 | 0.9 |
| `tests/test_native_fd_spec.py` | 직접 | C 컴파일러 | 4 | 0.7 |
| `tests/test_native_owner.py` | 직접 | C 컴파일러 | 1 | 1.3 |
| `tests/test_original_replay.py` | 직접 | 없음 | 5 | 1.5 |
| `tests/test_original_rows.py` | 직접 | FFmpeg | 6 | 0.9 |
| `tests/test_owned_mov_preview.py` | 직접 | FFmpeg, C 컴파일러 | 7 | 9.2 |
| `tests/test_owner_service.py` | 직접 | 없음 | 10 | 0.3 |
| `tests/test_pack_native_wheel.py` | 직접 | 없음 | 6 | 0.9 |
| `tests/test_public_feedback_loop.py` | 직접 | 없음 | 1 | 0.9 |
| `tests/test_release_source.py` | 직접 | FFmpeg, Node.js, curl | 158 | 34.5 |
| `tests/test_revision_evaluation.py` | 직접 | 없음 | 6 | 2.3 |
| `tests/test_rule_compare.py` | 직접 | 없음 | 5 | 0.7 |
| `tests/test_run_input_lookup.py` | 직접 | 없음 | 3 | 1.1 |
| `tests/test_run_manifest.py` | 직접 | 없음 | 9 | 0.6 |
| `tests/test_run_suites.py` | 별도 단계 | 없음 | 15 | 2.9 |
| `tests/test_selection_source.py` | 직접 | 없음 | 6 | 1.1 |
| `tests/test_source_clock.py` | 직접 | 없음 | 14 | 0.7 |
| `tests/test_step_capture.py` | 직접 | 없음 | 6 | 1.5 |
| `tests/test_studio_selection_admission.py` | 직접 | 없음 | 7 | 0.8 |
| `tests/test_sync_command.py` | 직접 | 없음 | 3 | 3.1 |
| `tests/test_sync_read.py` | 직접 | 없음 | 9 | 0.6 |
| `tests/test_synthetic_lifetime.py` | 직접 | 없음 | 31 | 2.6 |
| `tests/test_synthetic_pair_admission.py` | 직접 | 없음 | 18 | 1.3 |
| `tests/test_synthetic_roots.py` | 직접 | 없음 | 10 | 0.7 |
| `tests/test_topology_report.py` | 직접 | 없음 | 4 | 1.7 |
| `tests/workbench_checks.py` | `test_dataset.py` | 없음 | 13 | 6.6 |
