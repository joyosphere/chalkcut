# 로컬 스티커 등록 API

저장소 루트에서 Node.js 26.15.1과 npm 11.21.3으로 `npm ci`를 실행한다. 개발과 API·체크인 시험에는 PostgreSQL 18.7을 사용한다.

## Docker에서 빈 개발 DB 열기

아래 블록은 [공식 이미지](https://hub.docker.com/_/postgres)에서 매번 새 DB를 만들고 [마이그레이션](../../packages/db/migrate.mjs)을 두 번 실행한다. 두 컨테이너는 네트워크를 끄고 익명 볼륨의 Unix 소켓만 공유한다. DB 파일은 메모리에 두고 소스와 설치된 모듈은 읽기 전용으로 연결한다.

```sh
(
  set -eu
  socket=/tmp/chalkcut-pg.dev
  db=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql -v "$socket" \
    -e PGHOST="$socket" -e PGUSER=fixture -e PGDATABASE=postgres postgres:18.7-alpine sh -ec '
      chown postgres "$PGHOST"
      gosu postgres initdb -U fixture --auth-local=trust --auth-host=reject
      exec gosu postgres postgres -h "" -k "$PGHOST"')
  trap 'docker stop "$db" >/dev/null' EXIT
  docker exec "$db" timeout 30 sh -c 'until pg_isready -q; do sleep 1; done'
  docker exec "$db" psql -XAt -v ON_ERROR_STOP=1 -c 'SHOW server_version_num' \
    -c "SELECT inet_server_addr() IS NULL, count(*) FROM pg_tables WHERE schemaname = 'public'"
  for run in 1 2; do
    docker run --rm --network none --volumes-from "$db":ro -e CHALKCUT_TEST_SOCKET="$socket" \
      -v "$PWD/packages/db:/app/packages/db:ro" -v "$PWD/node_modules:/app/node_modules:ro" \
      node:26.15.1-alpine node /app/packages/db/migrate.mjs
    docker exec "$db" psql -XAt -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM drizzle.__drizzle_migrations'
  done
)
```

처음에는 서버 버전 번호 `180007`과 `t|0`(Unix 소켓 연결, public 테이블 0개)이 나온다. 마이그레이션 이력은 두 번 모두 같은 수여야 한다. 기대 건수는 [마이그레이션 이력](../../packages/db/migrations/meta/_journal.json)의 항목 수와 같다.
직접 확인하려면 `done` 다음 줄에 `docker exec -it "$db" psql -X`를 넣는다. 블록이 끝나면 이번 컨테이너와 익명 볼륨만 정리된다. 기존 DB나 볼륨은 연결하지 않는다.
후속 세션 작업에서도 빈 DB에 테스트별로 합성 자료를 준비한다. 공통 시드가 필요해지면 그때 실행 절차를 추가한다.

## API와 체크인 테스트

일반 사용자로 PostgreSQL 18.7 도구의 `bin` 디렉터리를 `PATH` 앞에 두고 `pg_config --version`과 `pg_config --bindir`를 확인한다. 저장소 루트에서 [개발용 로그인](#개발용-로그인-로컬-전용)에 필요한 브라우저와 `openssl`을 준비한 뒤 `npm test`를 실행한다.
[시험 실행기](test/run.sh)와 [체크인 실행기](../checkin/server/local/database.ts)는 각자 `initdb`로 빈 클러스터를 만들고 비공개 임시 폴더의 Unix 소켓으로 접속한다. Docker를 따로 띄울 필요는 없다.
두 시험은 실제 서버의 `server_version_num`이 `180007`인지 검사한다. [CI](../../.github/workflows/api-tests.yml)는 공개 저장소(`joyosphere/chalkcut`)에서 이 워크플로의 `paths`에 있는 경로를 바꾸는 PR마다 실행되고 같은 패치의 서버와 클라이언트를 설치한다. HTTP 서버는 루프백에서만 시험한다.

## L1 · 일회용 주소 활성화 비교

저장소 루트에서 `node_modules/.bin/tsc -p apps/api && node --test apps/api/.build/test/tap-activation.test.js`로 [합성 시험](test/tap-activation.test.ts)만 실행한다.
[비교 함수](nfc-checkin/tap-activation.ts)는 고정된 등록 목록, 주소 해시, 로그인·이메일 검증 여부와 밀리초 단위 시계를 받는다. 스테이션과 최초 접촉 시각이 모두 같으면 한 접촉으로 본다. 최초 시각이 다르면 서버는 두 접촉이 겹쳤는지 알 수 없다. 장치는 접촉이 겹치면 관련된 모든 주소에 `overlap`을 보고해야 한다. 한쪽만 보고하면 다른 주소가 활성화될 수 있어 [N1](../../docs/open-issues.md)에서 실기로 확인한다. 입력이 올 때마다 기한을 검사한다. `activated`는 주소당 한 번만 반환하는 시험 결과다. L2H의 격리 시험에서만 로그인과 발급 원장에 연결한다.

## L2H · 격리 HTTP 발급 요청

[로그인 시험](test/login-session.test.ts)에서만 `buildApi`에 합성 스테이션과 인수·출력 결과 조회 함수(`nfcTrial`)를 주입해 [발급 경로](nfc-checkin/issue-request.ts)를 연다. 같은 출처의 `POST /api/nfc/issue`에 `X-Checkin-Action: issue`와 64자리 소문자 16진수 일회용 값을 본문으로 보낸다. 서버가 해시로 최종 접촉 보고를 기다리고 기기 자격을 다시 확인한다. 장치가 보고한 최초 접촉 시각은 주소의 유효 기한을 검사할 때 쓴다. 서버가 요청을 처리하는 시각은 서울 발급일과 작업별 요청 시각에 쓴다.
응답은 모두 빈 본문과 `no-store`를 쓴다. 작업 저장은 201, 입력 오류는 400, 기기 자격 누락은 401, 자동 조회나 출처 오류는 403, 접촉 거절·주소 재사용과 기본 시험의 중복은 409, 후보 소진·재시도 필요는 503, 예상 밖 오류는 500이다. 주소를 닫은 기록은 한 시험 서버의 메모리에만 있다. 활성화 전 접촉 보고가 없거나 접촉·암장 조회가 실패하면 기한 내에 다른 회원도 같은 주소로 다시 요청할 수 있다. 활성화 후 발급 저장에 실패해 [전체 롤백을 확인한 경우](../../docs/history/decisions.md#2026-12-25)에는 새로 태그해야 한다.

## L3 · 본인 출력 상태 조회

L2H와 같은 격리 서버에서만 `GET /api/nfc/print-status?jobId=<UUIDv7>`을 연다. 발급 응답은 빈 201로 유지하고 [시험](test/login-session.test.ts)에서 원장의 최초 출력과 재출력 작업 ID를 각각 읽는다. 요청마다 단기 세션이나 기기 쿠키로 회원을 확인한다. 자동 조회는 쿠키를 발급하거나 유휴 기한을 늘리지 않는다.

[조회 함수](nfc-checkin/print-status.ts)는 해당 작업이 본인의 종료되지 않은 발급에 속하고 발급일이 조회일과 같을 때만 합성 결과를 읽는다. 발급일은 원장의 `issued_on`을 쓰고 조회일은 서버 시각을 서울 날짜로 변환해 구한다. 200 본문에는 `status`만 담는다. 결과가 없으면 대기(`pending`)로 보고 정상 출력(`printed`), 미전송(`unsent`), 결과 불명(`unknown`)을 구분한다. 조회로 새 작업을 만들거나 복구를 시작하지 않는다.

모든 응답에 `no-store`를 설정하고 오류 본문은 비운다. 인증 실패는 401, 작업 ID의 형식·개수 오류나 다른 매개변수는 400이다. 타인 작업, 없는 작업, 종료된 발급에는 모두 404를 반환한다. 서울 자정부터는 전날 발급이 종료되지 않았어도 최초 출력과 재출력 모두 같은 404를 반환한다. 작업 ID 불일치, 잘못된 상태나 완료 시각, 조회 실패는 500이다.

## L2 · 격리 원장의 발급과 출력 작업

[내부 발급 함수](nfc-checkin/issuance.ts)는 최초 발급과 [재태그에 따른 재출력](../../docs/nfc-checkin-plan.md#발급과-출력--r3r4)을 처리한다. 인증과 접촉을 검증한 호출자가 제공하는 주소 해시, 회원·암장 ID, 발급 시각, 사전 버전과 후보 무늬를 받는다. 이메일과 주소 원문은 받지 않는다. [원장 시험](test/nfc-issuance.test.ts), 격리 HTTP 시험과 [격리 스테이션 서버](test/station-server.ts)에서 호출한다. 프린터로 전송하지 않는다.

- `created`는 주소 소비, 회원과 무늬를 연결한 발급, 출력 작업 한 건이 함께 저장됐다는 뜻이다. 출력 완료를 뜻하지 않는다.
- `used`는 이미 소비한 주소다. 이전 회원이나 작업 정보를 반환하지 않는다.
- `reprint`는 같은 암장·서울 날짜·회원의 유효한 발급에 새 UUIDv7 작업 한 건을 추가하고 새 주소를 함께 소비했다는 뜻이다. 발급 ID·무늬·사전 버전·소유자를 유지한다. 이전 작업을 모두 인수했다면 전송 보고나 출력 결과가 없어도 새 작업을 만든다. 새 무늬 후보는 필요 없다.
- `duplicate`는 기존 발급에 스테이션이 아직 가져가지 않은 작업이 있어 새 주소만 소비한 경우다. 최초 작업이나 인수 조회 함수가 없어도 주소만 소비한다. 작업을 인수한 뒤 새 주소로 다시 태그해야 한다.
- 미사용 무늬를 우선하며 [원장의 재사용 제한](../../packages/db/README.md#0010-격리-원장의-무늬-재사용-제한)에 걸리면 다음 후보를 시도한다. 소진 시 `exhausted`, 교착 상태로 중단되면 `retry`를 반환하며 둘 다 전체를 롤백한다. 그 밖의 저장 오류는 롤백 후 호출자에게 전달한다. 연결이 끊겨 롤백도 실패하면 호출자는 롤백 오류를 받을 수 있다.

L4부터 [0013 이관](../../packages/db/README.md#0013-출력-작업별-요청-시각)을 먼저 적용해야 한다. 최초 출력과 재출력 모두 서버가 요청을 처리할 때 읽은 `tap.issuedAt`을 새 작업의 `requested_at`에 저장한다. 같은 주소를 다시 쓰거나 작업 저장에 실패해도 이전 작업의 시각은 바뀌지 않는다.

발급 트랜잭션은 시작하자마자 `print_jobs`에 `ROW EXCLUSIVE` 잠금을 건 뒤 `tap_grants`에 쓴다. [0011 이관](../../packages/db/README.md#0011-새-접촉별-재출력-작업)과 같은 순서로 잠그면 두 트랜잭션이 서로를 기다리는 일을 피할 수 있다. 다른 발급도 같은 잠금을 동시에 얻을 수 있다. [경합 시험](test/nfc-issuance-migration.test.ts)은 발급과 이관을 번갈아 먼저 시작해 두 회원의 발급과 권한 예약을 대조한다. 이 두 시험에서만 현재 발급 함수를 실행할 수 있도록 0010까지 적용한 DB에 0013의 열을 먼저 추가한 뒤 0011과 경합시킨다.

같은 회원이 동시에 여러 번 태그하면 회원과 유효한 발급을 차례로 잠근 뒤 별도 쿼리로 `print_jobs`를 읽는다. 잠금을 기다리는 동안 저장된 작업도 확인하기 위해서다. 원장에만 있고 대기열에 아직 넣지 않은 작업도 대기 중으로 본다.

### 격리 스테이션의 회원별 인쇄 대기열

[회원 요청](nfc-checkin/issue-request.ts)의 서버 설정에 `nfcTrial.printer`로 시험 암장과 프린터 ID를 지정하면 [격리 스테이션 서버](test/station-server.ts)의 `tap` 명령과 같은 [대기열](nfc-checkin/station-queue.ts)을 사용한다. 요청 본문으로는 프린터를 지정할 수 없다. 프린터 설정이 없는 원장 시험에서는 기존 `wasClaimed` 대역을 쓸 수 있다.

- 발급 트랜잭션이 확보한 연결로 각 작업의 인수 기록과 대기열의 프린터, 시험 암장과 원장 암장을 대조한다. 대기 중인 작업이 하나라도 있으면 새 주소만 소비한다. 모두 인수했다면 새 태그로 기존 발급에 같은 무늬의 작업 한 건을 추가한다. 인수만으로 출력 상태를 완료로 바꾸지 않는다.
- 최초 출력과 재출력 모두 프린터와 암장 등록을 확인하고 해당 프린터 행을 잠근 뒤 다음 쿼리에서 순번을 정한다. 작업과 순번을 함께 커밋하며 배정이 맞지 않거나 저장에 실패하면 발급 트랜잭션 전체를 롤백한다. [회원 요청 시험](test/login-session.test.ts)과 [명령 시험](test/station-server.test.ts)은 임시 PostgreSQL과 로컬 HTTPS에서 실행한다.

`npm test -w @chalkcut/api`는 마이그레이션 직후 복제한 빈 `nfc_test`에서만 제한 기간을 6개월로 설정하고 합성 자료로 경합과 롤백을 검증한다.

## L5 · 발급과 본인 조회의 출력 완료 판정

발급에는 출력 완료 판정을 쓰지 않는다. [본인 조회](nfc-checkin/print-status.ts)에서만 `readPrint`로 합성 결과를 읽는다. 작업 ID가 일치하고 최초 발급 시각 ≤ 작업별 요청 시각 ≤ 완료 시각 ≤ 조회 시각일 때 정상 출력을 인정한다. 시각은 정수 밀리초로 비교한다.

요청 시각이 비어 있는 과거 최초 작업만 같은 트랜잭션에서 기록한 발급 시각을 기준으로 삼는다. 과거 재출력의 요청 시각이 비어 있으면 다른 조건을 충족한 완료 응답도 조회에서 `unknown`으로 표시한다. 응답이 없으면 `pending`이다. 기록된 요청 시각이 유효하지 않거나 발급보다 이르면 완료 응답을 거부하고 빈 500을 반환한다.

## 등록 API

`POST /api/check-in`의 JSON 본문에서는 라벨의 QR을 스캔한 값인 `code`만 읽는다. 회원은 서비스 세션으로 확인하고 암장과 시계는 서버에서 주입한다.
등록 SQL은 이 암장의 서울 기준 당일 발급 기록에서 QR이 일치하고 발급 시각이 등록 시각보다 늦지 않은 라벨만 회원에게 연결한다.
성공은 201, 해당 라벨의 중복 등록은 409, 인증 실패는 401이다. 암장이 없거나 발급 조건을 만족하지 않으면 과거 등록 여부와 관계없이 404다.
이 네 응답의 본문은 비어 있으며 기존 소유자는 공개하지 않는다. 폼 인코딩 요청은 415로 거부하며 스티커를 등록하지 않는다.

npm의 `pg` 8.23.1은 DB에 접속하는 드라이버이며 PostgreSQL 엔진 버전과 별개다. Node 타입은 같은 메이저인 26.x를 사용한다.

[실행 서버](../checkin/server/README.md)의 Google·개발 로그인은 발급 기록만 사용한다. 마커 번호, 요청 ID, 설정 목록은 발급 근거가 아니다.
정적 코드는 `buildRegistrationApi`를 사용하는 격리 시험에서만 허용한다. 실제 세션 시험은 임시 DB에서 `issueStickerLabel`로 발급한 QR을 사용한다.
RDS 접속, 맥북용 API, 실제 화면과 카메라 스캔은 시험하지 않는다.

스키마의 원본은 `packages/db/schema.ts`다. 변경 후 루트에서 `npm run generate -w @chalkcut/db`로 SQL과 이력을 생성하고 함께 검토한다.
루트의 `npm run migrate`는 시험용 Unix 소켓(`CHALKCUT_TEST_SOCKET`)을 명시해야 실행된다. 앱 시작 시 자동으로 DB를 변경하지 않는다.
이전 `claims.sql`을 적용한 DB는 초기 마이그레이션 대상이 아니다. 테이블이 이미 있으면 실패하며 기존 행을 덮어쓰지 않는다.
공유 DB로 전환하려면 기존 스키마와 데이터를 대조하고 기준 이력을 정하는 절차를 별도로 검증해야 한다.

API는 NestJS의 FastifyAdapter로 실행한다. TypeScript가 Nest 데코레이터를 컴파일한 뒤 같은 HTTP·DB 시험을 실행한다.
등록 Guard는 검증 함수가 반환한 계정만 사용한다. 등록 단독 시험의 Bearer 값은 대역이며, 기본 앱은 Bearer로 인증하지 않는다.

암장 slug는 `gyms.id`로 조회하며 `gym_id`, 서울 기준 `registered_on`과 정확한 등록 시각인 `registered_at`을 함께 저장한다. 미등록 암장 요청으로 암장이나 소유 행을 생성하지 않는다.

### 회원·로그인 계정·세션 스키마

회원의 식별자는 서비스에서 발급하는 `users.id`(UUID)다. `auth_identities`는 서버가 검증한 `(issuer, subject)`를 한 회원에게만 연결한다. 이메일, 프로필, Google 액세스·리프레시 토큰을 저장하는 열은 없다.
`sessions`는 회원 ID, 중복될 수 없는 세션 해시, 만료 시각과 선택적인 폐기 시각을 보관한다. 서버는 쿠키에만 무작위 세션 원문을 보내고 DB에는 SHA-256 해시만 쓴다.

`0002_account_schema`는 세 테이블을 추가할 뿐 기존 `sticker_claims.owner`를 바꾸거나 문자열에서 회원을 추정하지 않는다. 기존 소유권 이관은 별도 작업이다.
`0003_clip_records`가 추가한 `clips`, `clip_objects` 테이블과 `sticker_claims.owner_user_id`의 의미는 [DB 스키마 문서](../../packages/db/README.md)에 있다. 등록 API는 이 중 회원 참조 열만 사용한다.

내부 함수 `resolveVerifiedAccount`는 호출자가 이미 검증한 `issuer`와 `subject`로 회원 UUID를 조회한다. 계정이 없으면 회원과 로그인 계정을 한 트랜잭션에서 생성한다. 동시 첫 로그인으로 같은 키가 충돌하면 새 회원까지 롤백한 뒤 먼저 등록된 회원의 UUID를 반환한다. 이메일은 조회나 연결에 쓰지 않으며 이 함수는 HTTP 경로로 노출하지 않는다.

### Google 로그인과 서비스 세션

`buildApi`는 로그인과 등록을 함께 제공한다. 실행 서버는 성수점의 암장 slug, 공급자의 `Configuration`, 공개 출처, 진단 함수 및 세션 수명(초)을 주입한다.
서버가 정한 OIDC 설정과 체크인 출처만 사용한다. 요청의 Host나 복귀 URL로 공급자·콜백·취소 목적지를 정하지 않는다.
로컬 공급자는 테스트마다 루프백에서 열리며 임시 키로 서명한다. HTTP 허용은 이 공급자의 테스트 설정에만 적용한다.

시작 경로는 `GET /api/gyms/theclimb-seongsu/auth/google`이며 콜백은 그 아래의 `/callback`이다.
로그인 뒤 돌아갈 곳은 시작 요청의 고정된 선택 값으로 정한다. `next`가 없으면 체크인, `next=clips`이면 영상함, `next=home`이면 홈, `next=poster`이면 포스터의 첫 태깅 안내, `next=onsite`이면 현장의 재태깅 안내다. 그 밖의 `next`(외부 주소, `//` 주소, 다른 경로, 값 두 개)는 로그인 시도를 만들지 않고 본문 없는 400으로 거부한다. 선택한 목적지는 서버의 로그인 시도 기록에 보관하므로 콜백 요청은 목적지를 바꿀 수 없다.
로그인 시도마다 생성한 state·nonce·PKCE verifier를 서버에 보관하고, 브라우저에는 5분짜리 일회용 식별자만 쿠키로 보낸다.
같은 PostgreSQL을 쓰는 서버들은 `login_attempts`에 일회용 식별자의 SHA-256 해시를 키로 로그인 시도를 공유한다. 시작한 서버가 종료돼도 다른 서버가 콜백을 처리한다.
쿠키와 state가 각각 하나이고 모두 일치할 때만 만료 전 시도를 한 번 소비한다. 잘못된 state는 시도를 지우지 않는다. 취소도 시도를 소비하며, 공급자에게 코드를 보내기 전에 삭제를 커밋하므로 교환에 실패하면 로그인을 다시 시작해야 한다.
체크인과 영상함에서 취소하면 세션을 발급하지 않고 `/gyms/theclimb-seongsu/checkin?error=access_denied` 또는 `/clips?error=access_denied`로 보낸다. 같은 시작 경로로 다시 로그인할 수 있다. 정상 콜백은 서명과 클레임을 검증한 뒤 issuer와 subject로 회원을 찾고 서버가 생성한 32바이트 난수로 새 세션을 발급한다.
브라우저는 `__Host-checkin-session` 쿠키(Secure, HttpOnly, SameSite=Lax, Path=/, `Max-Age`는 세션 수명)를 받고 체크인은 `/gyms/theclimb-seongsu/checkin/sticker`, 영상함은 `/clips`로 이동한다. 쿠키 수명과 DB의 `expires_at`은 같은 세션 수명을 따른다. 세션 만료는 서버가 매 요청에서 검사한다.

홈, 포스터와 현장 로그인에는 [마이그레이션 0014](../../packages/db/README.md#0014-로그인-후-복귀-목적지)가 필요하다. 홈에서 로그인에 성공하면 같은 세션을 발급하고 `/`로 보낸다. 취소하면 `/?error=access_denied`, 인증이나 세션 발급에 실패하면 `/?error=login_failed`로 보낸다. 이때 로그인 시도 쿠키를 지우며, 재시도하려면 `?next=home`으로 새로 시작한다. 로그인 복귀로 인쇄 작업을 만들지 않는다.
포스터 로그인에 성공하면 `/?entrance=poster`로, 현장 로그인에 성공하면 `/?entrance=station`으로 돌아간다. 취소하면 `&error=access_denied`, 인증이나 세션 발급에 실패하면 `&error=login_failed`만 붙인다. 로그인 시도 쿠키는 지우며, 재시도는 각각 `?next=poster`와 `?next=onsite`로 새로 시작한다. 현장 로그인에는 태깅 정보를 전달하지 않는다.
시도와 브라우저가 일치하지 않거나 시도가 만료됐거나 저장된 목적지를 서버가 지원하지 않으면 코드 교환과 화면 이동 없이 400으로 거부한다.

`GET /api/session`은 유효한 세션이면 204, 세션이 없거나 만료·폐기되었으면 401을 반환한다. 두 응답 모두 본문이 없고 `Cache-Control: no-store`이며 회원 정보를 돌려주지 않는다.
`GET /api/session`의 401에만 `X-Sign-In`을 보낸다. 개발 모드에서는 루프백 연결만 `enabled`이고, 로그인을 끈 서버에서는 항상 `disabled`다.
Google 모드에서는 같은 DB에 아직 만료되지 않은 로그인 시도가 256건이면 `disabled`, 그보다 적으면 `enabled`다. 세션 조회는 자리를 예약하지 않는다. 로그인 시작 시에도 같은 기준으로 확인해 자리가 없으면 503을 반환한다.
시도 저장이나 소비, 세션 또는 로그인 가능 여부 조회 중 DB 오류가 나면 본문과 `X-Sign-In` 없이 500을 반환한다. 시도를 소비하지 못하면 공급자를 호출하지 않는다.
`buildApi`는 Google 또는 로컬 개발 로그인으로 발급된 유효한 서비스 세션의 회원 UUID를 새 스티커 행의 `owner`와 `owner_user_id`에 함께 쓴다.
`buildRegistrationApi`의 범용 인증 결과는 실제 회원 UUID와 같아도 `owner`에만 쓰고 `owner_user_id`는 NULL로 둔다. 중복 요청은 이전 행을 수정하지 않는다.

Google 로그인 실패 응답은 본문이 없고 `Cache-Control: no-store`다. 모듈은 주입한 `report` 함수에 `outcome`과 `reason`만 전달한다. 두 값은 코드에 정한 단어뿐이라서 요청한 목적지, 인가 코드, 토큰, client secret, 클레임, 공급자 오류 설명이 섞이지 않는다. 예상하지 못한 예외도 모듈 전용 filter가 받으므로 Nest 기본 처리기가 메시지와 stack을 기록하지 않는다.

다음 표는 기본 응답 코드다. 유효한 홈, 포스터 또는 현장 로그인 시도를 소비한 뒤의 실패는 진단 분류를 유지하고 302로 재시도 화면에 돌려보낸다.

| 상태 | `outcome` | 의미 | `reason` |
|---|---|---|---|
| 400 | `invalid` | 이 로그인 시도를 거부한다 | `destination`(허용하지 않은 `next`), `transaction`, `grant_rejected`, `validation`, `token_time`(서버 시계 오차도 확인) |
| 503 | `unavailable` | 공급자 장애이거나 대기 중인 시도가 가득 찼다 | `provider_unreachable`, `provider_response`, `provider_error`, `capacity` |
| 500 | `error` | 서버 설정이나 코드를 확인해야 한다 | `configuration`, `identity_delivery`, `unexpected` |

`provider_unreachable`는 시간 초과와, `fetch` 실패의 `cause.code`가 연결·DNS 오류 목록에 있는 경우에만 쓴다. 전송 함수의 구현 오류, 로컬 중단, 인증서 검증 실패처럼 네트워크 장애라고 확정할 수 없는 예외는 `500 error unexpected`로 남긴다.

`cd apps/api && npm test`는 로컬 코드 교환, 콜백 거부, 위 실패 분류와 비노출, 회원 분리, 세션 발급·만료·폐기와 실제 등록 요청까지 포함한다.
이 결과는 실제 Google 로그인 성공이나 모바일 쿠키 동작을 증명하지 않는다. 운영 Google 설정·배포 및 모바일 실기기 인수는 별도다.

#### Google 이메일 검증 (A2)

로그인 시작 시 `openid email`을 요청한다. 서버는 서명과 클레임 검사가 끝난 ID 토큰에서만 이메일을 읽는다. `email_verified`가 불리언 `true`이고 `email`이 온전한 주소이면 내부 `verified` 콜백의 두 번째 인자로 원문을 전달한다. 첫 번째 인자는 계속 `issuer`와 `subject`만 담는다.

주소는 ASCII 문자로 최대 254자까지 받는다. `@` 앞은 점으로 구분한 빈 부분 없는 문자열(dot-atom)로 최대 64자이며, 뒤는 점으로 구분한 DNS 이름으로 각 부분은 1~63자이고 두 부분 이상이어야 한다. 주소가 없거나 조건에 맞지 않으면 `null`을 전달하고 기존 로그인과 QR 등록을 유지한다. 세션 발급기는 검증 여부만 사용한다. 이메일은 저장하거나 응답·진단·로그에 남기지 않는다.

#### 기기별 로그인 유지 (A3)

[세션 모듈](checkin-session.ts)은 단기 세션을 브라우저별 기록과 연결한다. Google에서 이메일을 검증한 경우에만 별도 32바이트 난수를 `__Host-checkin-device` 쿠키로 보낸다. 단기 쿠키와 같은 보호 속성을 쓰며 수명은 45일이다. 검증에 실패한 이메일로 로그인하면 이전 기기 쿠키를 지운다. 단기 전용 로그인은 기기 자격을 발급하지 않고 DB의 해시 자리에 독립적인 난수만 둔다.

단기 쿠키가 만료되거나 사라져도 유효한 기기 쿠키로 목록을 조회할 수 있다. 두 쿠키가 오면 같은 기기와 같은 교체 단계에 속해야 한다. 어느 한쪽이 폐기됐거나 유휴 45일과 최초 인증 후 180일 중 하나에 도달하면 거부한다. [직접 사용](../../docs/nfc-checkin-plan.md#로그인과-일회용-주소--r1r3) 시 기기 행을 잠그고 현재 기기 비밀값과 저장한 난수로 같은 쿠키 쌍을 재발급한다. 새 쿠키를 처음 받으면 교체를 확정한다. 갱신에 실패해도 이미 등록한 결과와 권한이 유효한 영상 응답은 보존한다.

#### 기기별 로그아웃 (A4)

같은 출처의 `POST /api/session/logout`은 기기 행과 연결된 단기 세션을 잠근 뒤 함께 폐기한다. 폐기된 행의 교체 후보로는 인증하거나 교체를 확정할 수 없다. 커밋 후 빈 204와 두 쿠키의 `Max-Age=0`을 보낸다. 중복 쿠키는 400, 출처·동작 오류는 403, 저장 실패는 500이다. 실패 시 쿠키를 지우지 않는다.

기존 `X-Checkin-Action: sign-out`은 비교값 없이 사용한다. 쿠키가 없거나 이미 종료한 자격이 확인되면 204로 정리한다. 응답 유실 뒤 재시도에 대비해 폐기한 행에 남은 현재 쿠키와 교체 후보의 해시를 각각 대조한다. 교체가 끝난 이전 쿠키나 로그인 회차·교체 단계가 섞인 자격은 409로 거부한다.

[영상함 연동 전 시험](test/login-session.test.ts)에서는 조회와 종료에 모두 `X-Checkin-Action: sign-out-bound`를 쓴다. 인증된 `GET /api/session`만 `X-Logout-Context`에 기기별 로그인 회차의 비교값을 보낸다. 쿠키 교체로는 바뀌지 않고 다시 로그인하면 달라진다. 응답은 `no-store`이며 비교값을 로그에 남기지 않는다.

종료 요청에는 최초 비교값을 같은 헤더로 다시 보낸다. 유효한 쿠키가 없거나 로그인 회차가 다르면 409다. 교체와 겹치면 최초 비교값을 유지하고 최신 쿠키로 한 번만 재시도한다. 재시도도 실패하면 화면을 가린 채 실패로 처리한다. 기존 동작으로 재시도하지 않는다.

### 개발용 로그인 (로컬 전용)

`buildApi`에 `login: { dev: true, sessionSeconds }`를 주면 Google 대신 `DevLoginModule`이 같은 시작 경로를 받아 회원 A·B 선택 화면으로 보낸다. 선택 링크는 시작할 때 받은 `next=clips`, `next=home`, `next=poster` 또는 `next=onsite`를 유지한다. 시작과 회원 선택 모두 Google과 같은 목적지 규칙을 검사하며, 잘못된 값은 본문 없는 400과 `Cache-Control: no-store`로 거부한다.
회원을 선택해야 `urn:chalkcut:dev-login` issuer로 `resolveVerifiedAccount`와 서비스 세션 발급을 거친다. 잘못된 회원 값은 400이고, 루프백이 아닌 연결은 404다.
`npm test`의 개발용 로그인 시험은 Chromium(http)과 WebKit(임시 인증서의 https 프록시)으로 쿠키 저장과 등록을 확인하며, Playwright 브라우저와 `openssl`이 필요하다.

### 회원 홈 조회

`GET /api/home`은 세션에서 확인한 회원의 [최근 방문과 미리보기](../../docs/nfc-checkin-prd.md#사용자-여정)를 반환한다. 조회로 세션을 연장하거나 인쇄를 요청하지 않는다. 모든 응답은 `Cache-Control: no-store`를 사용한다. 유효한 회원 세션이 없으면 401, 조회에 실패하면 500이며 두 경우 모두 본문을 비운다.

- 방문 기록이 없으면 200과 `{"lastGym":null,"previews":[]}`를 반환한다. [D11](../../docs/history/decisions.md#2026-12-23)에 따라 영상 유무로 방문을 추정하지 않는다.
- 방문 기록은 회원 ID가 일치하는 QR 등록과 NFC 발급이다. 조회 시각까지 기록된 유효한 등록·발급 시각 중 가장 최근 암장의 `slug`를 `lastGym`에 담는다. 이전 `owner` 문자열만 있는 등록은 제외한다. 발급 기록만으로 실제 출력을 확인할 수는 없다.
- 방문한 회원에게는 암장과 방문일에 관계없이 영상함에 보이는 최신 카드 두 건까지 `previews`에 담는다. 각 카드에는 `id`와 `status`(`preparing` 또는 `ready`)만 있다. 썸네일만 저장된 지 1시간, 원본이 저장된 지 168시간이 되면 각각 제외한다. 카드가 없어도 최근 암장은 유지한다.
- [썸네일 요청](#회원용-클립-미디어)마다 접근 권한을 다시 확인한다. **View clips**를 누를 때는 `GET /api/clips`로 다시 조회한다.

### 회원용 클립 미디어

같은 출처에서 `GET` 또는 `HEAD /api/clips/media?use=thumbnail&id=...`를 요청한다. `id`는 목록에서 받은 클립 ID를 URL 인코딩한 값이다.
유효한 로그인 세션이 없으면 401이다. 인증 후 `id`와 `use`를 하나씩만 받으며, 누락·중복·추가 필드나 잘못된 용도는 400이다.
썸네일만 저장되면 `thumbnail`만 허용한다. 원본까지 저장되면 `playback`과 `download`도 허용하며, 다운로드에만 첨부 파일 이름 `clip.mp4`를 붙인다.
매 요청에서 회원과 저장 기록을 다시 확인한다. 타인·없는 클립·격리·요청한 용도 미준비·원본 저장 후 168시간 이상은 모두 404이며 저장소를 열지 않는다.

`buildApi`에 주입하는 `openClipMedia(key)`는 접근이 확인된 키만 받아 크기 `size`와 양 끝 바이트를 포함하는 `read(start, end)`를 비동기로 돌려준다.
전체 GET은 200, 단일 바이트 범위는 206, 잘못된 범위나 다중 범위는 416이다. HEAD는 바이트를 읽지 않고 전체 크기를 알린다.
읽기 함수가 설정되지 않으면 접근 가능한 요청에만 503을 반환한다. DB 조회나 저장소 열기 실패는 500이다. 오류 본문은 비우고 모든 응답에 `Cache-Control: no-store`를 붙인다.
`cd apps/api && npm test`는 격리 PostgreSQL과 루프백 HTTP에서 주소 재사용, 만료 경계, 용도별 바이트와 오류 응답을 확인한다. 실제 저장소에는 연결하지 않는다.

### 엔진 전용 활성 마커 조회

`buildApi`와 `buildRegistrationApi`는 `verifyEngineToken`을 주입할 때만 `EngineStickersModule`을 연결한다. [실행 서버](../checkin/server/README.md#엔진의-활성-마커-조회)는 엔진 전용 Bearer 토큰을 검증하고 성수점으로 암장을 고정한다.
`GET /api/engine/active-stickers`는 인증한 암장의 `gym`, 서버 시계의 서울 날짜 `registeredOn`, 오름차순 정수 배열 `markerIds`만 반환한다.
요청의 쿼리로 암장이나 시각을 바꿀 수 없다. QR 원문, 회원 정보, 발급 요청 ID는 보내지 않는다.

발급과 등록의 암장·서울 날짜·QR이 같고 `owner_user_id`로 회원을 확인할 수 있어야 한다. 등록 시각이 발급 시각보다 이르거나 조회 시각보다 늦으면 제외한다. 등록 시각이 없는 행도 제외한다.
활성 마커가 없으면 200과 빈 배열을 반환한다. 엔진 인증에 실패하면 401, DB 조회에 실패하면 500을 반환한다. 세 응답 모두 `Cache-Control: no-store`를 쓴다.
`cd apps/api && npm test`는 격리 PostgreSQL과 루프백 HTTP에서 위 조건과 서울 자정 전후, 미설정 시 404, 엔진과 출력 장치의 권한 분리를 확인한다. 실제 장치와 운영 설정은 검증하지 않는다.
이 목록은 촬영 시점의 소유자를 증명하지 않는다. 업로드 날짜나 조회 날짜로 소유자를 추정하지 않는다.

### 엔진의 저장 완료 통지

`buildApi`와 `buildRegistrationApi`는 `verifyClipWriter`와 `lookupClipStorage`를 모두 주입해야 [POST /api/engine/clip-receipts](engine-clip-receipts.ts)를 등록한다. 실행 서버에는 주입하지 않는다.
쓰기 전용 검증기는 Bearer 토큰이 유효하면 `{ gym }`을, 그렇지 않으면 `undefined`를 반환한다. 마커 조회 자격, 출력 장치 자격과 회원 세션은 쓰기 권한을 주지 않는다.
쿼리 없이 JSON 본문에 소문자 UUID v4인 `clipId`와 `part`(`thumbnail` 또는 `original`)만 한 번씩 보낸다. 서버가 인증한 암장과 두 값으로 [저장 사실](../clip-library/server/README.md)을 확인한다.
인증 실패는 401, 입력 오류는 400, 객체 미확인·불일치는 409, 검증기·저장소·DB 장애는 500이다. 귀속 여부와 무관하게 수신 기록을 커밋한 뒤에만 204를 반환한다. 응답 본문은 비우고 `Cache-Control: no-store`를 적용한다.

## E3A · 격리 시험의 스테이션 인증

[인증 함수](nfc-checkin/station-authorization.ts)는 서버가 주입한 동기 함수로 현재 등록 목록을 읽는다. 운영자가 관리하는 목록은 배열이며 각 항목에는 소문자 UUIDv7인 `stationId`, `gymId`, `printerId`와 `tokenHash`만 둔다. 스테이션마다 독립적인 난수 32바이트를 소문자 16진수 64자로 표현한다. 이 ASCII 문자열의 SHA-256 해시를 소문자 16진수 64자로 저장한다. 토큰 원문을 목록이나 로그에 남기지 않는다.

운영자는 항목을 추가해 등록하고, 같은 항목의 해시를 바꿔 교체하며, 항목을 삭제해 폐기한다. 목록을 한 번에 교체하면 다음 요청부터 반영된다. [기존 검증기](device-token.ts)로 단일 Bearer를 확인하고 일치하는 항목의 세 ID만 돌려준다. 요청에 담긴 ID나 직원 권한은 사용하지 않는다. 등록 목록을 읽을 수 없거나 항목 형식이 틀리거나 스테이션 ID 또는 해시가 중복되면 목록 전체를 거부한다. 모든 거부 결과는 `undefined`다.

루트에서 `node_modules/.bin/tsc -p apps/api && node --test apps/api/.build/test/station-authorization.test.js`로 [합성 요청 시험](test/station-authorization.test.ts)을 실행한다. 격리 시험의 작업 인수와 시도 보고에서 사용한다. 관리·운영 경로에는 연결하지 않았다.

## E3S · 격리 출력 작업 인수

[인수 함수](nfc-checkin/station-job-claim.ts)는 격리 DB의 자동 커밋 풀과 E3A 등록 목록 제공자를 받는다. 제공자는 매 요청에서 만료 항목을 제외한다. 인증 실패는 `denied`, 전달할 작업이 없으면 `undefined`를 반환한다. 저장 오류는 호출자에게 전달한다. 공개 경로나 운영 서버에는 연결하지 않는다.

- 서버가 합성 데이터만 있는 새 격리 DB에 [시험 전용 저장소](nfc-checkin/station-trial.sql)를 한 번 만들고 등록 암장 UUIDv7과 원장 암장 정수 키, 프린터와 암장, 합성 작업과 프린터별 순서를 명시한다. 요청 처리 중에는 이 설정을 고정한다. 제품 마이그레이션과 공유 DB에는 적용하지 않는다.
- 인증된 프린터에서 아직 인수하지 않은 작업을 순번대로 한 건씩 검사한다. 등록 암장과 원장의 암장이 일치하고 발급이 유효해야 한다. 첫 대기 작업의 대응이 없거나 어긋나면 그 작업을 건너뛰지 않는다. 중복 대응과 같은 순번은 설정할 때 거부한다.
- 작업 ID별로 인수 기록을 한 번만 저장하고 저장에 성공한 요청에만 작업 ID, 무늬와 사전 버전을 반환한다. 동시 요청이 같은 작업을 고르면 한쪽은 빈 응답을 받는다. 같은 DB를 유지하면 응답 유실, 서버 재시작이나 자격 교체 뒤에도 인수한 작업을 다시 전달하지 않는다. 원장은 읽기만 한다.

루트의 `npm test -w @chalkcut/api`가 임시 PostgreSQL의 별도 DB에서 [합성 작업 시험](test/station-job-claim.test.ts)을 실행한다.

## E3R · 격리 스테이션 시도 보고

[시도 보고 함수](nfc-checkin/station-attempt.ts)는 인수와 같은 자동 커밋 풀과 등록 목록 제공자를 받는다. 호출할 때는 인증 헤더가 있는 요청과 작업 ID만 전달한다. 서버가 매번 현재 자격을 확인하고 소문자 UUIDv7 전체와 일치하는 작업 ID만 받는다. 자격을 교체하면 같은 스테이션은 새 자격으로 보고할 수 있다.

- [격리 저장소](nfc-checkin/station-trial.sql)를 새 시험 DB에 준비한다. 인수할 때 등록 암장 ID와 원장의 정수 암장 키를 함께 저장한다. 이전 시험 DB의 인수 기록에서 두 값을 추정하지 않는다.
- 보고 시에는 인수 기록의 작업·스테이션·프린터·암장과 현재 등록 및 작업 배정이 모두 일치해야 한다. 서버는 보고를 받을 때까지 작업 배정을 보존한다. 대응이 빠지거나 바뀌면 거부하고, 중복 대응은 설정 단계에서 차단한다.
- 처음 저장하면 `recorded`, 자격이나 배정이 맞지 않거나 이미 기록했으면 `denied`를 반환한다. 저장 오류는 호출자에게 전달한다. [동시 보고와 응답 유실 시험](test/station-job-claim.test.ts)처럼 같은 DB를 유지해야 재시작 후에도 중복을 막을 수 있다.
- `station_trial.attempts`에는 인수한 작업 ID만 남는다. 보고는 인수 기록과 제품 원장을 변경하지 않는다. 보고 유무는 다음 작업 인수에 영향을 주지 않으며 전송 여부나 출력 성공의 근거로 쓰지 않는다. 공개 경로와 실제 장치는 연결하지 않았다.

## E3H · 격리 스테이션 HTTPS

[서버 팩터리](nfc-checkin/station-https.ts) `trialStationHttps(db, current, { key, cert })`는 격리 DB의 자동 커밋 풀, 만료 항목을 제외한 현재 등록 목록 제공자와 시험용 TLS 개인 키·인증서를 받는다. 반환한 서버는 호출자가 열고 닫는다. 공개 서버에는 연결하지 않는다.

- `POST /trial/claim`은 [인수](#e3s--격리-출력-작업-인수)가 확정되면 200과 문자열 필드 `jobId`, `markerBits`, `dictionaryVersion`만 담은 JSON 객체를 반환한다. 전달할 작업이 없으면 빈 204를 반환한다.
- `POST /trial/attempt/<작업 ID>`는 소문자 UUIDv7을 받는다. [시도 보고](#e3r--격리-스테이션-시도-보고)를 처음 저장하면 빈 204를 반환하고 중복 보고는 거부한다.
- 본문은 비우고 `Content-Length`는 생략하거나 `0`으로 보낸다. 다른 메서드·경로, 쿼리, 본문과 분할 전송은 빈 400으로 거부한다. 두 경로 모두 `Authorization` 헤더 하나로만 Bearer 토큰을 받는다. 권한 거부는 빈 403, 저장 오류는 빈 500이다.
- 응답 유실이나 오류로 미전송을 확정하지 않는다. 자동 재시도·리디렉션·완료 판정은 하지 않는다. [루프백 시험](test/station-job-claim.test.ts)은 `npm test -w @chalkcut/api`에서 OpenSSL로 임시 인증서를 만든다. 인수 또는 보고 응답이 유실된 뒤 같은 격리 DB에 서버를 다시 연결해 다음 작업만 전달하는지 확인한다.
- 기기는 [수신 버퍼](../../firmware/esp32-s3/main/station_client.h)와 [인수 검증 함수](../../firmware/esp32-s3/main/station_job.c)에 따라 200 응답의 JSON 본문 전체를 1~512바이트까지 받는다. 서버가 길이를 제한하지 않으므로 [기기 시험](../../firmware/esp32-s3/test/job/host.c)의 상한을 함께 확인한다.
- `markerBits`는 정사각형을 이루는 0과 1의 문자열이며 사전 버전과 함께 기기의 신뢰 목록에 있어야 한다. [76mm 견본](../../firmware/esp32-s3/README.md#e3g-76mm-합성-마커)은 안쪽 6×6칸을 위에서 아래로, 각 행은 왼쪽부터 원장 그대로 보낸다(검정 0, 흰색 1). [라벨 조립 함수](../../firmware/esp32-s3/main/station_label.c)만 그리기 직전에 한 번 반전한다.
- `no-store`는 [요청 처리기](nfc-checkin/station-https.ts)가 만드는 200·204·400·403·500 응답에 붙는다. [중복된 본문 길이 헤더](test/station-job-claim.test.ts)처럼 처리기 실행 전에 HTTP 파서가 거절한 400에는 붙지 않으며, TLS 연결에 실패하면 HTTP 응답 자체가 없다.
- 저장에 실패하면 서버에 작업 ID를 뺀 경로와 오류 종류만 한 줄로 기록한다. 요청 본문, 인증 값과 해시, 오류 메시지는 기록하지 않는다.

## 합성 작업과 함께 격리 스테이션 서버 실행하기

서울 자정이 지나면 전날 태그한 회원의 `tap`은 `exhausted`를 반환하고 서버를 다시 시작하면 새 인증서로 앱을 다시 빌드해야 하므로 자정 전에 시험을 마친다.

[시험 진입점](test/station-server.ts)은 API의 실제 인수·보고 함수를 조합한다. [코드 배치 규약](../../docs/checkin-code-layout.md)에 따라 회원용 서버가 가져오지 않는 `test/`에 두고, 임시 DB를 만들고 지우는 [준비 코드](test/support/postgres.sh)는 API 시험과 공유한다. 실제 회원·장비, 공유 DB, 운영 로그인, AWS와 연결하지 않는다.

루트에서 `npm ci`를 마치고 일반 사용자로 PostgreSQL 18.7의 `bin`을 `PATH` 앞에 둔다. Node.js 26.15.1과 OpenSSL이 필요하다. [시험 토큰](../../firmware/esp32-s3/README.md#e3n-격리-시험-토큰)의 ASCII 64바이트를 해시한 **줄바꿈으로 끝나는 소문자 SHA-256 16진수 한 줄만** 저장소 밖의 비공개 파일에 준비한다. 셸 변수 `hash_file`에는 파일 경로만 둔다. 원문과 해시가 같은 길이와 형식이므로 입력 전에 구별해야 한다. 토큰 인자, 스테이션 토큰 환경 변수와 값이 소문자 16진수 64자인 환경 변수는 거부한다. 다른 도구가 같은 형식의 값을 설정했다면 깨끗한 셸에서 실행한다.

```sh
node_modules/.bin/tsc -p apps/api && cat "$hash_file" - | node apps/api/.build/test/station-server.js --marker 001101100111110100001010011101101000 --marker 101010101010101010101010101010101010
```

- 기본값은 `127.0.0.1`의 임의 포트다. 격리망에서만 명령 끝에 `--host "$listen_ipv4" --cert-host "$station_dns"`를 붙인다. 수신 주소는 IPv4 또는 IPv4로 해석되는 이름 하나로 지정한다. 접속 이름을 생략하면 수신 주소를 쓴다. 접속 이름은 해당 주소로 연결해야 한다. 모든 인터페이스에 수신하는 주소는 거부한다.
- 표준 출력 첫 줄에는 접속 URL인 `url`과 하루 동안 유효한 자체 서명 PEM 인증서 경로인 `certificate`만 담긴다. [장치 접속 조건](../../firmware/esp32-s3/README.md#e3c-격리-서버에-한-번-요청하기)에 맞춰 설치 담당자는 인증서 SAN과 일치하는 DNS 이름, 포트와 널로 끝나는 신뢰용 PEM을 준비하고 장치 시각을 동기화한다. 매번 새 키와 인증서를 만들며 개인 키는 파일에 쓰지 않는다.
- 전용 Unix 소켓에서 빈 PostgreSQL을 실행하고 원장 마이그레이션과 시험 저장소를 적용한다. 스테이션 한 대를 등록하고 매 요청마다 이번 실행의 등록 한 건만 제공한다. 따로 만료 시각을 지정하지 않는다. 각 `--marker`에 입력 순서대로 1번부터 합성 회원 한 명을 등록한다. 등록 암장 UUIDv7, 원장 정수 키와 프린터의 대응을 확인한 뒤 빈 대기열로 서버를 연다.
- 합성 사전 버전은 `trial-6x6`이다. [원장](../../packages/db/README.md)에 맞춰 테두리를 뺀 6×6을 왼쪽 위부터 행 순서로 읽어 검정은 0, 흰색은 1로 입력한다. 회전해 같은 무늬는 함께 쓸 수 없다. [펌웨어 합성 견본](../../firmware/esp32-s3/README.md)은 검정이 1이므로 통합 전에 사전과 렌더링 결과를 대조한다. 서버는 비트를 뒤집지 않는다.
- 앞 작업의 보고나 출력 결과와 관계없이 다음 요청에 다음 합성 작업을 전달한다. 모두 인수하면 빈 204를 반환한다. `SIGINT` 또는 `SIGTERM`으로 종료하면 HTTPS와 DB를 닫고 인증서와 원장, 인수 기록을 포함한 임시 폴더를 지운다. 입력 파일은 운영자가 관리한다. 재실행은 새 시험이며 기존 인수 기록을 유지해야 하는 재시작 시험에는 쓸 수 없다.

서버를 다시 시작하지 않고 첫 줄의 해시 다음부터 표준 입력으로 한 줄에 한 명령씩 보낸다. 응답은 명령마다 표준 출력에 JSON 한 줄로 나온다. 해시와 토큰은 출력하지 않는다.

- `tap 1`은 1번 회원의 새 합성 주소로 발급을 요청한다. `outcome`이 `created` 또는 `reprint`일 때만 새 작업을 대기열 끝에 넣고 `jobId`를 함께 반환한다. 아직 가져가지 않은 작업이 있으면 `duplicate`를 반환한다.
- `jobs`는 대기열 순서로 모든 작업을 `jobs` 배열에 담는다. 작업 ID(`jobId`), 회원 번호(`member`), 인수 여부(`claimed`), 스테이션의 전송 시도 보고 여부(`reported`)를 표시한다. 보고만으로 실제 출력을 확인할 수 없다.
- 잘못된 명령이나 없는 회원 번호에는 `{"error":"Invalid command"}`만 반환한다. 입력이 끝나도 서버는 계속 실행된다. 명령을 받지 않고 서버만 열려면 `cat "$hash_file" - |`를 빼고 명령 끝에 `< "$hash_file"`을 붙인다.

시작 중 부모 프로세스만 중단돼도 DB를 준비하는 셸이 끊어진 파이프를 처리하고 임시 DB를 정리한다. [실행 시험](test/station-server.test.ts)은 이 경우와 루프백 이외의 로컬 IPv4 주소에서 연결이 거부되는지도 검사한다. 시험 컴퓨터에는 루프백 이외의 IPv4 주소가 하나 필요하다. 인증서 검증은 Node.js 클라이언트에서만 확인했다. 실제 ESP32에서 신뢰 설정과 호스트 이름 검증을 확인하기 전에는 장치가 접속할 수 있다고 판정하지 않는다.

## 격리 스테이션의 회원별 출력 안내

`nfcTrial`에 프린터와 `simulation`을 함께 주입한 경우에만 최초 발급과 재출력의 빈 201 응답에 `Location: /api/nfc/print-guidance?jobId=<UUIDv7>`을 추가한다. 같은 회원이 같은 암장과 서울 기준 같은 날짜에 새로 태그하면, 미인수 작업이 있을 때는 주소만 소비하고 빈 200에 그 작업의 조회 경로를 반환한다. 이때 작업을 추가하거나 이메일을 다시 연결하지 않는다. 주소 재사용과 만료는 빈 409다. 실패 응답에는 경로가 없다. GET도 기존 상태 조회와 같은 본인·서울 날짜 검사와 `no-store`를 적용한다. 쿠키를 갱신하거나 작업을 추가하지 않는다.

- [합성 스테이션](nfc-checkin/print-simulation.ts)은 같은 프로세스에서 `connect`로 받은 보고 함수에 인수한 작업 ID와 사건을 보낸다. 회원 요청이나 장비용 HTTPS로 판정을 받지 않는다. 인수한 스테이션·프린터·암장과 해당 회원의 작업을 대조한다.
- 전송 전에는 `unsent`, 전송 시작(`start`) 후에는 `unknown` 또는 정상 후보를 보고한다. 서버와 같은 밀리초 시계에서 시작 < 같은 작업의 `^HV` < 새 `~HS` 질의 < 보고 처리 시각이어야 한다. 오류와 잔여 작업이 없을 때만 `printed`로 인정한다. 시작 후 10초가 되면 다음 조회나 보고에서 `unknown`을 확정한다. 첫 판정을 유지하며 자동으로 재전송하지 않는다.
- 발급 트랜잭션을 커밋하기 전에 서버가 합성 회원별로 준비한 `verifiedEmails`에서 `@example.invalid` 주소를 작업에 연결한다. 스테이션이 커밋 직후 인수해도 첫 보고를 받으며, 롤백하면 연결을 지운다. 새 GET은 `printed`일 때만 `status`와 `email`을 함께 반환하며, 이때 주소가 없으면 빈 500을 반환한다. 나머지 상태와 기존 GET은 `status`만 반환한다. 이 시험용 연결과 결과는 서버를 종료하면 사라진다. 실물 출력이나 수령을 보장하지 않는다.

## 회원 대기열과 스테이션 연결

[격리 시험 전용 함수](test/support/station-queue.ts) `stationQueue({ db, station, printer, tokenHash, tls, report })`에 회원 발급에 쓰는 풀, 스테이션 ID, 암장·프린터 ID 쌍과 `simulation.connect`로 받은 보고 함수를 그대로 넘긴다. 인증에는 시험 토큰 해시와 임시 TLS 설정을 쓴다. 호출자가 반환값의 `server`를 격리망에서 열고 닫는다. 별도 작업을 만들지 않는다.

- [HTTPS 인수 응답](#e3h--격리-스테이션-https)에 이 연결에서만 `memberKey`를 추가한다. 발급 시 보관한 합성 주소가 `member-a@example.invalid` 또는 `member-b@example.invalid`일 때만 각각 `member-a`, `member-b`를 보낸다. [펌웨어](../../firmware/esp32-s3/README.md#76mm-합성-라벨-조립)와 같은 `trial-6x6` 사전과 36비트 무늬 목록을 준비한다. 인수 후 주소·사전·비트 형식이 맞지 않으면 빈 403으로 거부하고 같은 작업을 다시 전달하지 않는다.
- 가상 스테이션에서는 `report(jobId, event)`로 [전송 시작과 관측 결과](#격리-스테이션의-회원별-출력-안내)를 전달한다. 장치와 연결할 때는 전송 시작 시각을 추정하지 않는다. 직렬 입력 담당자는 LF까지 받은 줄에서 LF만 떼고 수신 순서대로 `await queue.line(text)`를 호출한다. 오류나 연결 종료 시 미완성 줄을 버리고 `queue.disconnect()`를 호출한다. 원문은 기록하지 않는다. `CHALKCUT_TAP`은 [태깅 연결](test/support/aside-bridge.ts)에서만 처리한다.
- [장치 판정](../../firmware/esp32-s3/main/station_loop.c)과 현재 인수한 작업 ID가 일치할 때만 `candidate`를 `printed`, `not sent`를 `unsent`, `unknown`을 `unknown`으로 반영한다. `recorded`는 시도 보고의 응답 여부라서 판정을 바꾸지 않는다. 전송 함수에 진입하지 않은 정상 후보나 형식이 다른 줄은 무시한다. 시험용 완료는 실물 수령을 보장하지 않는다.
- 장치는 USB 전송 시작 후 10초 안에 판정한다. 서버는 인수 후 20초가 되면 조회나 보고에서 미결 작업을 `unknown`으로 닫는다. 그 전에 다음 작업을 인수하거나 연결이 끊겨도 즉시 닫는다. 20초는 통신 지연을 고려한 시험용 유실 기준이다. [격리 시험](test/login-session.test.ts)의 `Station result` 항목은 두 회원의 순서, 중복·지연·유실과 자동 재전송 방지를 확인한다.
- 인수 요청의 DB 응답을 기다리는 중 직렬 연결이 종료되면 뒤늦게 인수된 작업도 `unknown`으로 닫고 빈 403을 보낸다. 해당 라벨은 전달하지 않고 다음 인수 요청에서 다음 작업을 받는다.

## 두 회원의 가상 스테이션 회귀 검사

[API 시험 준비](#api와-체크인-테스트)를 마치고 저장소 루트에서 `npm test -w @chalkcut/api`를 실행한다. [가상 스테이션 시험](test/virtual-station.test.ts)은 전용 임시 DB와 로컬 HTTPS를 사용한다. WebKit과 Chromium에서 각각 새 모바일 세션을 열고 [가상 버튼](../../firmware/esp32-s3/sen21274.mjs)을 한 번 누를 때마다 새 주소를 연다.

- [가상 스테이션](test/support/virtual-station.ts)은 [격리 회원 설정](test/support/member-trial.ts)에서 개발 로그인에 성공한 회원을 단기 쿠키로 확인하고, 그 회원의 합성 이메일로 `issueLogin`을 호출해 기기 세션을 발급한다. 취소와 실패는 해당 복귀 주소를 열어 재현한다. 일반 개발 로그인 설정은 그대로다.
- 첫 주소 재사용, 로그인 복귀, 새로고침과 상태 조회로는 출력 작업이 생기지 않는다. 미인수 상태에서 새로 태그하면 같은 조회 경로를 돌려준다. 다른 회원의 경로를 조회하면 빈 404를 반환한다.
- 첫 작업의 응답이 10초 동안 없으면 데스크로 안내한다. 다음 회원의 작업을 처리한 뒤 첫 회원이 새로 태그하면 기존 무늬로 작업을 하나 추가한다. 인수와 시도 기록은 실제 로컬 대기열에 남기고 출력 응답과 시간만 모사한다.
- 접촉 중첩과 지연은 `node --test firmware/esp32-s3/test/boot-contact.test.mjs`로, 재부팅과 응답 유실은 [스테이션 호스트 시험](../../firmware/esp32-s3/README.md#스테이션-격리-시험-앱)으로 따로 확인한다. 실제 Google 인증, 휴대폰의 NFC 인식, 장비 연결과 실물 출력은 이 검사로 확인할 수 없다.

## 격리 회원과 영상함

같은 명령으로 [회원별 영상함 시험](test/member-trial.test.ts)을 별도 임시 DB에서 실행한다. 홈은 **Welcome.**, 포스터는 **Tap here.**, 현장은 **Tap again.**, 영상함은 **No clips yet.**으로 돌아온다. 로그인만으로는 출력하지 않는다. 포스터로 로그인한 회원이 새로 태그하면 가상 스테이션이 작업을 처리한다. 회원이 완료 화면에서 **View clips**를 눌러야 영상함이 열린다.

- 로컬 HTTPS 서버에서 `await memberTrial({ db, gym, now, samples })`로 회원 API를 만든다. 반환한 `api`에 `installNfcTrial`을 등록할 때 같은 DB와 시계, 반환한 `owner`와 `verifiedEmails`를 전달한다. 호출자가 `app.init()`, `api.ready()`를 기다리고 종료 시 `app.close()`와 `db.end()`를 호출한다.
- 새 DB는 빈 영상함에서 시작한다. 합성 영상을 볼 때만 `samples`에 `Map<string, Buffer>`를 전달한다. [시험 예제](test/member-trial.test.ts)처럼 로그인한 회원의 DB 식별자와 현재 시각으로 [클립](test/fixtures/member-clips.ts)을 만들고, `private/<id>/thumbnail`에는 합성 JPEG를, `private/<id>/original`에는 합성 MP4를 넣고 두 파일의 저장을 기록한다. 실제 영상함 API가 소유권과 보존 기간을 확인한 뒤에만 바이트를 읽는다. 목록과 파일의 HTTP 날짜도 시험 시계를 따른다.

## 로컬 태깅과 모바일 창 연결

1. 격리 시험에서만 [`createAsideBridge(tap)`](test/support/aside-bridge.ts)의 `plugin`을 Vite에 추가한다. 서버는 `127.0.0.1`에만 열고, `tap()`은 새 접촉에서 얻은 소문자 16진수 64자만 반환한다.
2. 회원마다 새 시크릿 세션에서 같은 서버의 `pair()` 경로를 402×874 최상위 창으로 연다. 시작 주소는 한 번만 쓸 수 있다. 시작 주소와 태깅 주소를 기록하지 않는다. 새로 연결하면 이전 창의 수신은 끝난다.
3. `html[data-aside=ready]`가 나타나면 줄바꿈을 제거한 완전한 한 줄을 `line(text)`에 전달한다. 정확히 `CHALKCUT_TAP`일 때만 창이 현장 진입 주소를 연다. 연결이 없을 때 들어온 입력은 버린다. 로그인 뒤에는 다시 태그한다.
4. `html[data-aside=error]`와 콘솔 경고가 뜨면 창을 숨겼다가 다시 연다. 첫 연결에서 응답을 잃으면 이미 사용한 시작 주소로는 연결할 수 없다. 창을 다시 열어도 오류가 남으면 `pair()`를 다시 호출하고 새 시크릿 세션에서 새 시작 주소를 연다.
5. `npm test -w @chalkcut/api`의 [모바일 시험](test/aside-bridge.test.ts)은 Chromium과 WebKit에서 합성 신호와 미로그인 응답을 사용한다. 실제 Aside 실행과 직렬 입력, Google 인증과 인쇄는 별도 확인한다.

## 두 회원의 현장 체험

[API 시험 준비](#api와-체크인-테스트)를 마치고 Node.js 26.15.1, PostgreSQL 18.7의 `bin`과 OpenSSL을 `PATH`에 둔다. 장비 담당자 한 명만 [장비 절차](../../firmware/esp32-s3/README.md#설정과-시작-순서)에 따라 격리망에서 실행한다. 루트에서 아래 명령의 표준 입력에 전용 9600bps 어댑터의 LF 단위 출력을 연결한다. 설정 중에도 파이프를 열어 두고 원문은 저장하지 않는다.

```sh
sh apps/api/test/station-walkthrough.sh "$listen_ipv4" "$station_dns"
```

1. 첫 JSON의 `url`에서 보드용 DNS 이름과 포트를 읽는다. `certificate`와 `markers` 경로의 공개 PEM과 두 무늬로 시험 앱을 준비하고, `tokenFile`에서 읽은 64바이트를 장치에만 전달한다. 키와 토큰, 시작 주소와 태깅 주소를 출력하거나 기록하지 않는다. 브라우저용 `origin`은 루프백 전용이다.
2. Aside 시크릿 iPhone 환경의 최상위 창에서 `pairFile`의 주소를 한 번 연다. [수신 준비](#로컬-태깅과-모바일-창-연결) 후 BOOT를 한 번 누른다. 출력 없이 로그인으로 이동한다. 취소는 같은 창에서 `/?entrance=station&error=access_denied`로 모사한다. 재시도하고 개발 로그인에서 A를 선택한다. **Tap again.**과 홈의 **Welcome.**을 확인한다.
3. 준비 후 BOOT를 다시 누른다. **Printing your sticker…**에서 새로고침해도 작업은 하나다. 장치의 정상 판정 뒤 **View clips**를 눌러 본인 영상만 재생하고 저장한다. 스테이션이 작업을 인수한 사실과 실제 배출을 구분한다.
4. 첫 JSON의 `pid`로 `kill -USR2 "$pid"`를 실행한다. 파일이 교체되면 새 시크릿 프로필에서 새 주소를 연다. 같은 창에서 `/?entrance=poster`로 이동하고 B로 로그인해 **Tap here.**를 확인한 뒤 BOOT를 한 번 누른다.
5. **Please ask the front desk for help.**가 뜨면 프린터를 고친다. 덮개를 닫았다면 PAUSE를 한 번 누른다. 앞 라벨이 뒤늦게 나올 수 있다. 스테이션이 같은 작업을 다시 보내지 않는지 확인하고 미수령 시에만 새로 태그해 같은 무늬로 받는다. B의 영상함에서 A의 클립이 보이지 않는지 확인한다.
6. 두 회원을 합쳐 최대 세 건만 인수한다. 재시작해도 실물 승인 한도는 늘어나지 않는다. 전송 시도와 실제 배출을 따로 세고 서울 자정 전에 입력을 닫는다. [실행기](test/station-walkthrough.ts)가 연결을 닫고 임시 DB와 설정을 정리한다. [자동 검사](test/station-walkthrough.test.ts)에서는 직렬 입력과 스테이션을 모사한다.
