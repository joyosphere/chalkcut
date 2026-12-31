# 입구에서 로그인까지

- 회원은 `/`에서 로그인합니다. `?next=home`으로 시작하며 성공하면 홈으로 돌아옵니다. 취소와 인증 실패는 다른 안내와 함께 홈 로그인을 다시 제공합니다.
- 로그인 후 [회원 홈 조회](../api/README.md#회원-홈-조회)로 최근 방문과 본인 미리보기를 표시합니다. **View clips**로 `/clips`를 열면 목록을 새로 조회합니다. 홈과 로그인은 인쇄를 요청하지 않습니다.
- 영상함에서 로그아웃을 시작하면 열려 있는 홈은 탭 통지로 화면을 가립니다. 새로 열거나 복원한 홈은 종료 여부만 담은 `chalkcut-home-sign-out` 쿠키를 먼저 확인합니다. 종료 중에는 회원 정보를 조회하지 않고 **View clips**만 제공합니다. 종료 통지를 받으면 세션을 새로 확인합니다.
- 성수점 태블릿은 `/?entrance=qr`로 실행합니다. QR은 `https://chalkcut.ddev.kim/gyms/theclimb-seongsu/checkin`을 열며, 로그인 문구와 호출 모두 이 암장 경로를 사용합니다.
- Google 버튼과 취소 후 재시도는 같은 출처의 `GET /api/gyms/theclimb-seongsu/auth/google`로 전체 페이지를 이동합니다. 서버가 이 경로에서 OIDC 인증을 시작합니다.
- 서버는 인증을 취소한 사용자를 `/gyms/theclimb-seongsu/checkin?error=access_denied`로 돌려보냅니다. UI는 안내와 재시도만 제공하며, 인증 성공이나 스캔 이동을 모의하지 않습니다.
- 입구 4장과 로그인 7장은 승인 보드의 WebP 원본입니다. 사용자가 제품 웹과 GitHub PR에서 이 11장을 사용하는 것을 승인했습니다. 서체의 OFL 문서는 `public/checkin/fonts`에 둡니다.

## 스티커 등록

- `/gyms/theclimb-seongsu/checkin/sticker`는 `apps/checkin/src/features/sticker-registration`의 제품 화면을 현재 Vite 호스트에서 실행합니다. 로그인 콜백이 서비스 세션을 발급하면 이 화면으로 이동합니다.
- 후면 카메라 또는 사진에서 QR을 해독하고 `POST /api/check-in`에 `{code}`만 전송합니다. 계정·암장·서울 날짜는 서버가 결정하며 브라우저가 전송하지 않습니다.
- `201`을 받은 뒤에만 완료 화면을 표시합니다. `401`은 같은 암장 로그인으로 이동하고, `409`는 다른 스티커 스캔, `404`는 인쇄 코드 재확인, 그 외 실패는 재시도를 안내합니다.
- 페이지 이동·완료·사진 선택·늦게 도착한 카메라 권한 응답에서 미디어 트랙을 해제합니다. 완료 사진은 5초마다 순환하며 숨겨진 탭·모션 감소·미해독 사진에서는 전환을 멈춥니다.
- 완료 화면의 `View clips`는 `/clips`를 가리킵니다. Check-in 서버가 같은 주소에서 이 경로에 웹 화면을 제공하고, 배포 후 공개 smoke가 200을 확인합니다. 회귀 검사는 웹을 빌드한 뒤 `node --test apps/checkin/test/view-clips.test.ts`로 실행합니다.
- U2 완료 사진 10장(`frames/f02`, `frames/f05`)은 U1의 승인 사진 11장과 별개입니다. 2026-12-07 사용자가 제품 웹과 GitHub PR에서 이 10장을 사용하는 것을 직접 승인했고 허브가 작업자에게 전달했습니다.
- 회귀 검사는 `node --test scripts/checkin-sticker.test.mjs`로 실행합니다. HTTP 상태와 요청 본문은 브라우저 라우트 대역으로 검증하며 실제 로그인·현장 카메라·공유 API 통합 검증을 대신하지 않습니다.
