# Check-in production runtime

현재 화면 소스(`apps/web`)와 등록 API(`apps/api`)를 하나의 서버로 제공한다. 이 변경은 기존 앱 소스를 이동하지 않는다.

## 실행과 검증

저장소 루트에서 실행한다.

```sh
npm ci --include=optional
npm run build -w @chalkcut/web
npm run test:server -w @chalkcut/checkin
npx --no-install playwright install chromium webkit
node --test apps/checkin/test/view-clips.test.ts
node apps/checkin/server/.build/checkin/server/src/main.js
```

| 환경 변수 | 계약 |
|---|---|
| `PUBLIC_ORIGIN` | 경로나 쿼리가 없는 HTTPS 원본. 예: `https://chalkcut.ddev.kim`. `dev` 모드는 호스트가 `localhost`, `127.0.0.1`, `[::1]`인 원본만 받으며 `http://`도 허용한다. |
| `DATABASE_URL` | PostgreSQL 연결 문자열. SSL 검증 우회를 막기 위해 쿼리 문자열을 허용하지 않는다. |
| `AUTH_MODE` | 반드시 `disabled`, `google`, `dev` 중 하나를 명시한다. `dev`는 아래의 로컬 개발용 로그인이다. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `google` 모드에서 필수다. Secrets Manager 등으로 주입한다. |
| `STICKER_CODES` | 기존 설정과 호환되도록 중복 없는 JSON 문자열 배열을 요구한다. 모든 모드에서 `[]`도 유효하다. 이 목록으로 등록을 허용하지 않는다. |
| `STICKER_PRINTER_TOKEN_SHA256` | 선택 값이다. 출력 장치 전용 토큰의 SHA-256 다이제스트만 받는다. 소문자 16진수 64자리가 아니면 값을 기록하지 않고 시작을 거부한다. |
| `ENGINE_READER_TOKEN_SHA256` | 선택 값이다. 엔진 조회 전용 토큰의 SHA-256 다이제스트만 받는다. 소문자 16진수 64자리가 아니거나 출력용 다이제스트와 같으면 값을 기록하지 않고 시작을 거부한다. |
| `PORT` | 기본 8080이다. 모든 인터페이스에 바인딩한다. |
| `SESSION_SECONDS` | 기본 604800(7일), 최대 604800이다. 세션 쿠키의 `Max-Age`와 DB의 세션 만료가 이 값을 따른다. |
| `STATIC_ROOT` | 기본 `apps/web/dist`다. 시작 시 `index.html` 존재를 확인한다. |
| `RELEASE_SHA` | `/healthz`에서 확인할 배포 식별자다. 컨테이너 빌드 인자로 주입한다. |
| `DB_TLS` | 기본 `verify`다. `disable`은 격리 로컬 DB 테스트 전용이다. |

`disabled` 모드에서 Google 로그인 시작은 `?next=clips` 여부와 관계없이 본문 없는 503을 반환한다. 등록과 `GET /api/session`은 401을 반환한다. 영상함은 로그인 버튼 대신 `Sign-in unavailable`을 표시하고 `Try again`으로 세션을 다시 확인한다.

`google` 모드는 시작 전에 Google discovery와 DB 연결에 성공해야 한다. 오류 로그에는 토큰·연결 문자열·DB와 공급자 오류 메시지를 남기지 않는다. 시작과 마이그레이션 실패는 `checkin_startup_failed`, `checkin_migration_failed`를 `event`로 하는 JSON 한 줄로 기록한다. 이 줄에는 오류의 `name`과 `code`(pg SQLSTATE, `ECONNREFUSED` 등)를 남기고, Drizzle처럼 다른 오류를 감싼 경우에는 `cause`에 같은 형식으로 남긴다. `message`는 `readConfig`의 설정 검증 오류(`ConfigError`)일 때만 남기며, 이 메시지는 `Missing X`, `Invalid X` 형식이라 설정 값을 포함하지 않는다.

## 현장 라벨 발급

`POST /api/device/sticker-labels`는 로그인 모드와 무관하게 동작한다. 장치 설정을 생략하면 404를 반환한다.
출력 장치는 HTTPS에서 `Authorization: Bearer` 헤더 하나로만 인증하고, JSON 본문에 `gym`(`theclimb-seongsu`)과 `requestId`(UUID)만 보낸다.
회원 세션과 엔진 자격은 사용할 수 없다. 토큰과 라벨 데이터는 브라우저, URL, 로그에 남기지 않는다.

성공하면 200과 `text/plain`으로 ZPL 한 장을 반환한다. 회원 등록이나 실제 인쇄는 하지 않는다.
통신이 끊기면 같은 UUID로 재요청한다. 같은 암장과 서울 날짜에서만 기존 라벨을 다시 받는다. 인쇄 여부가 불확실하면 자동으로 다시 인쇄하지 않는다.
잘못된 요청은 400, 인증 실패는 401, 암장 불일치·미등록은 404, 발급 충돌은 409, 당일 50장 소진은 422, DB 장애는 500이다.
실패 응답은 본문이 없으며 모든 응답에 `Cache-Control: no-store`를 적용한다. 루트의 `npm test`는 임시 장치 자격과 격리한 PostgreSQL로 이 동작을 검증한다.

### 현장 MacBook에서 한 장 요청하기

1. 현장 계정으로 저장소 루트에서 `npm ci --include=optional`을 실행한다. 프린터 모델과 8 dots/mm, 100×60 mm 용지, 원시 ZPL을 받는 로컬 대기열을 직접 점검한다.
2. 일치할 때만 전용 프로세스 환경에 `STICKER_MODEL_CONFIRMED=yes`, `STICKER_STOCK=100x60mm@8dots/mm`, `STICKER_QUEUE`(대기열 이름), `STICKER_PRINTER_TOKEN`(장치 자격)을 설정한다. 비밀은 명령줄·파일·브라우저에 넣지 않는다.
3. 최초 설치 때만 점검 후 `npm run labels -w @chalkcut/checkin -- install-checked`를 실행한다. 평소에는 같은 계정으로 `npm run labels -w @chalkcut/checkin -- start`만 실행한다. 시작에 실패하면 중단한다. `~/.chalkcut-label-station`을 삭제하거나 재설치로 복구하지 않는다.
4. 이 Mac에서만 `http://127.0.0.1:17846/`을 한 탭에 열고 The Climb Seongsu를 확인해 선택한 뒤 Print one label을 누른다. 인증 실패 시 장치 자격을 확인하고 당일 소진 시 다음 날까지 기다린다.
5. 통신을 복구하면 Review status에서 Resume same request로 같은 요청만 재개한다. Label queued는 접수이지 인쇄 완료가 아니다. 접수됐거나 결과를 모르면 프린터와 대기열부터 점검한다.
6. 점검 후에만 Confirm check를 누른다. 다음 요청은 새 라벨을 발급한다. 실제 인쇄와 마커·QR 판독은 실물로 별도 검증하고, 회원은 휴대폰에서 등록을 확정한다.

## 엔진의 활성 마커 조회

`GET /api/engine/active-stickers`는 엔진 조회 설정이 없으면 404를 반환한다. 출력 설정과 회원 로그인 모드에는 의존하지 않는다.
엔진은 HTTPS에서 `Authorization: Bearer` 헤더 하나로 인증한다. 회원 세션이나 출력용 토큰만 보내거나 인증 헤더를 두 번 보내면 401을 반환한다. 엔진 토큰으로 라벨을 발급할 수 없다.

성공하면 `theclimb-seongsu`의 서울 기준 당일에 등록된 [마커 번호 목록](../../api/README.md#엔진-전용-활성-마커-조회)을 반환한다. 요청으로 암장이나 날짜를 바꿀 수 없다.
루트의 `npm test`는 임시 난수와 격리한 PostgreSQL로 두 장치의 권한을 검증한다.

## 로컬 개발용 로그인 (`AUTH_MODE=dev`)

Google 계정이나 외부 네트워크 없이 미리 정한 회원 A 또는 B로 로그인한다. 마이그레이션을 마친 로컬 PostgreSQL을 쓰고, 웹 빌드 후 저장소 루트에서 실행한다.

```sh
export DATABASE_URL=postgres://<user>@localhost:5432/<db> DB_TLS=disable AUTH_MODE=dev \
  PUBLIC_ORIGIN=http://localhost:8080 STICKER_CODES='[]'
node apps/checkin/server/.build/checkin/server/src/migrate.js
node apps/checkin/server/.build/checkin/server/src/main.js
```

`http://localhost:8080/gyms/theclimb-seongsu/checkin`에서 Google 버튼을 누르면 회원 선택 화면이 열린다. 선택한 회원은 Google 로그인과 같은 회원 확인과 세션 발급을 거쳐 같은 세션 쿠키를 받고 스티커 화면으로 이동한다. `http://localhost:8080/api/gyms/theclimb-seongsu/auth/google?next=clips`를 직접 열어 회원을 선택하면 `/clips`로 이동한다. 같은 회원으로 다시 로그인하면 같은 `users` 행을 쓴다.

Google·개발 로그인 모두 성수점에서 서울 기준 당일에 발급한 QR만 등록할 수 있다. 빈 DB에서는 발급 전까지 등록할 수 없다. [등록 API 시험](../../api/README.md)은 임시 DB에서 발급과 등록을 함께 검증한다.

- `PUBLIC_ORIGIN`의 호스트가 루프백이 아니면 설정 단계에서 시작을 거부한다. 개발용 경로는 루프백 주소로 들어온 연결에만 응답하므로 로드 밸런서, 컨테이너 포트 매핑, 같은 네트워크의 다른 기기에서는 404다. `google`·`disabled` 모드에는 이 경로가 없다.
- 세션 쿠키는 `__Host-`·`Secure`로 운영과 같다. Chromium은 `http://localhost`에서 이 쿠키를 저장하지만 WebKit(Safari)은 HTTPS에서만 저장한다. Safari에서는 신뢰한 로컬 인증서로 `https://localhost:<port>`를 제공하는 TLS 프록시를 서버 앞에 두고 `PUBLIC_ORIGIN`을 그 주소로 바꾼다.
- 이 모드는 실제 Google 로그인이나 모바일 쿠키 동작을 증명하지 않는다.

## 로컬 웹 시연 (E8-2)

위의 일반 서버 설정은 사용하지 않는다. Node.js 26.15.1, npm 11.21.3, [아래 PostgreSQL 도구](#임시-db만-준비하기-e8-1)와 `openssl req -addext`가 필요하다. 루트에서 처음에 `npm ci`를 마친 뒤 시연할 때마다 `npm run demo:local`을 실행한다. [시연 명령 시험](local/test/web.test.ts)과 [두 회원의 동시 등록부터 로그아웃까지 검증하는 시험](local/test/member-flow.test.ts)은 Chromium과 WebKit을 준비한 뒤 `npm test -w @chalkcut/api`로 실행한다.

1. 터미널에 표시된 `https://localhost:<포트>/gyms/theclimb-seongsu/checkin`을 서로 쿠키를 공유하지 않는 두 임시 브라우저 프로필에서 연다. 운영 입구 QR은 사용하지 않는다.
2. 실행할 때마다 하루짜리 자체 서명 인증서를 메모리에서 만든다. 경고가 뜨면 호스트와 SHA-256 지문을 터미널과 대조하고 일치할 때만 이 접속에 한해 진행한다. 인증서를 설치하거나 신뢰 설정을 바꾸지 않는다.
3. **Sign in with Google**에서 실제 Google 대신 **Sign in as member A** 또는 **Sign in as member B**를 고른다. A는 **Choose a photo**에서 [label-A.png](local/fixtures/label-A.png)를 등록한다. B는 같은 파일이 거절되는지 확인하고 [label-B.png](local/fixtures/label-B.png)를 등록한다. 파일명은 예시이며 먼저 등록한 회원이 소유한다.
4. **View clips**로 이동한 뒤 [예시 클립을 추가](#등록한-회원의-예시-클립-추가)한다. 서울 자정이 지났다면 새로 시작하고 다시 등록한다.
5. A의 프로필에서 같은 HTTPS 주소의 `/api/clips`를 연다. A의 완료된 클립 ID로 `/api/clips/media?use=playback&id=<ID>`를 열면 합성 영상이 재생되고, B의 프로필에서 같은 주소를 열면 404가 반환된다. [영상함 통합 시험](local/test/member-clips.ts)은 플레이어 재생, 타인·만료 거부, 공유 요청·취소와 현재 기기 로그아웃을 확인한다. 공유 대역이 파일을 받은 결과는 실기기 사진첩 저장을 뜻하지 않는다.
6. 첫 터미널에서 Ctrl+C를 누르거나 해당 실행기에 SIGTERM을 보낸다. 웹과 DB가 종료되고 출력한 `CHALKCUT_DEMO`에 해당하는 `/tmp/chalkcut-pg.<6자리>`와 그 안의 웹 빌드가 사라지는지 확인한다. 시작에 실패하면 정리 후 `stage`에 실패 단계를 표시하고 종료 코드 1을 반환한다. 강제 종료 시 다른 프로세스를 중지하거나 임시 폴더를 일괄 삭제하지 않는다.

## 로컬 예시 클립

[실행기](local/web.ts)는 `openDemo`가 확인한 DB와 합성 미디어 읽기 함수를 개발 로그인용 `buildApi`에 전달한다.
루프백에서만 수신하고 종료할 때 `db.end()`를 호출한다. 서버와 예시 명령에 같은 설정을 사용한다.

- `AUTH_MODE=dev`, `PUBLIC_ORIGIN=https://localhost:<포트>`, `CHALKCUT_DEMO=<영숫자 6자리>`만 전달한다. `DATABASE_URL`과 `PG*` 변수는 허용하지 않는다.
- 본인만 접근하는 임시 디렉터리 `/tmp/chalkcut-pg.<6자리>`에 PostgreSQL 소켓(5432)과 `data`를 둔다. TCP 수신은 끈다.
- `fixture` 계정으로 연결할 `chalkcut_demo` DB에 마이그레이션을 적용하고 DB 설정 `chalkcut.origin`에 위 HTTPS 주소를 기록한다.

### 임시 DB만 준비하기 (E8-1)

[withDemoDatabase(port, use)](local/database.ts)는 매번 빈 클러스터를 만들고 [기존 마이그레이션](../../../packages/db/migrate.mjs)을 적용한 뒤 그 스키마를 복제해 `chalkcut_demo`를 만든다. 개발용 HTTPS 포트만 받으며 웹 서버는 열지 않는다.

- `use`는 위 세 가지 설정만 받는다. 서버나 예시 명령을 별도 프로세스로 실행할 때 이 객체를 그대로 `env`에 지정한다. 부모의 환경 변수를 합치지 않는다.
- 실행기가 종료 신호를 받으면 서버와 DB 풀을 닫고 `use`를 끝내야 한다. 정상 반환과 예외 모두에서 모듈이 직접 실행한 PostgreSQL의 종료를 기다린 뒤 처음 만든 폴더만 삭제한다. 강제 종료 시에는 정리를 보장하지 않는다.
- PostgreSQL 18.7의 `pg_config`, `initdb`, `postgres`, `pg_isready`, `psql`이 필요하다. macOS에서 로캘 탐색 중 기동이 중단되지 않도록 `postgres` 자식에만 `LC_ALL=C`를 지정한다. 루트에서 `npm test -w @chalkcut/api`로 [버전과 격리·정리](local/test/database.test.ts)를 확인한다.
- [Docker 개발 DB](../../api/README.md#docker에서-빈-개발-db-열기)와 이 실행기는 독립된 빈 DB를 사용한다.

### 등록한 회원의 예시 클립 추가

성수점에서 오늘 발급한 라벨을 개발 회원으로 직접 등록한 뒤 루트에서 실행한다. 인자를 생략하면 A, `B`를 넣으면 B의 최근 등록을 찾는다.
다른 터미널의 저장소 루트에서 실행기가 출력한 `env -i` 명령 한 줄을 그대로 실행한다. B는 끝의 `A`를 `B`로 바꾼다.

합성 썸네일을 기록하면 `preparing`, 6초 뒤 원본까지 기록하면 `ready`가 출력된다. 마지막 명령을 반복하면 클립이 하나씩 늘어난다.
루트의 `npm test`는 임시 DB와 실제 개발 로그인으로 등록부터 목록과 미디어 조회까지 검증한다.

## 컨테이너와 배포

```sh
docker build --platform linux/arm64 --build-arg RELEASE_SHA=<commit> -f apps/checkin/Dockerfile -t checkin .
```

Node 26.15.1, 비루트 사용자, 8080 포트로 실행한다. 서울 리전(ap-northeast-2)의 AWS RDS 공개 CA 번들은 `certs/rds-ap-northeast-2-bundle.pem`에 보관하고 `NODE_EXTRA_CA_CERTS`로 적용한다. 출처는 `https://truststore.pki.rds.amazonaws.com/ap-northeast-2/ap-northeast-2-bundle.pem`이며 런타임 다운로드는 하지 않는다. 인증서를 갱신하거나 RDS를 다른 리전으로 옮기면 번들을 교체하고 이미지도 다시 빌드한다. 서버는 DB 연결에 5초 제한을 두고 SIGTERM/SIGINT에서 새 상태 확인 요청을 거부한 뒤 HTTP 서버와 DB 풀을 닫는다. 25초 안에 종료하지 못하면 실패 종료한다. ECS stop timeout은 이보다 길어야 한다.

- `/healthz`: 프로세스 생존과 배포 SHA를 확인한다. 종료 중에는 503이다.
- `/readyz`: DB에 `SELECT 1`을 실행하고 실패하거나 종료 중이면 503이다.
- `/api/*`는 SPA 폴백으로 보내지 않는다. HTML은 승인된 체크인 페이지 세 곳과 영상함 `/clips`, `/clips/`에만 제공한다. `/clips//`, `/clips/x`처럼 목록에 없는 경로는 404다. 소스맵·숨김 파일·루트 밖 심볼릭 링크는 제공하지 않는다.
- DB 마이그레이션은 웹 시작 시 실행하지 않는다. 승인된 배포에서 별도 ECS 태스크의 명령을 아래로 교체한다.

```json
["node", "apps/checkin/server/.build/checkin/server/src/migrate.js"]
```

이 명령은 기존 `packages/db/migrations`와 Drizzle 이력을 사용한다. 스키마 변경의 호환성·백업·롤백 검토는 별도 배포 게이트이며 이 실행기가 자동으로 보장하지 않는다.

## 별도 인수 범위

Google 로그인 시작과 콜백을 서로 다른 서버가 처리하려면 양쪽 모두 공유 저장소를 쓰는 버전이어야 하며, `0005_login_attempts`까지 적용한 같은 DB에 연결해야 한다. 개발 로그인과 인증 중지 모드에서는 이 테이블을 쓰지 않는다.
이전 버전의 프로세스 메모리에 남은 로그인 시도는 이관하지 않는다. 교체 중 서로 다른 버전이 시작과 콜백을 나눠 처리하면 실패할 수 있으므로 교체 후 로그인을 다시 시작한다. 이미 발급된 세션은 그대로 유지한다.

실제 Google 계정의 가입·로그인과 두 계정의 스티커 등록은 외부 자격 증명 및 실배포 검증이 필요하다. 현장 QR 호스트와 `PUBLIC_ORIGIN`, Google에 등록한 콜백 URL이 일치하는지도 확인한다.
