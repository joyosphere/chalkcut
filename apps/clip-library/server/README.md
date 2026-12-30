# 영상함 서버 모듈

## 클립 업로드 결과의 회원 귀속

`ClipUploads`는 **격리된 서버 메모리 모델**이다. 엔진이나 HTTP 경로, DB에 연결하지 않는다.
`storedObject`는 해당 클립·객체의 저장 완료가 확인된 결과만, `registration`은 암장·서울 촬영일·스티커에 해당하는 검증된 회원 등록만 제공해야 한다.
`storedAt`은 객체의 저장이 확인된 시각이다. 카드의 `originalStoredAt`은 원본이 처음 확인된 시각이며, 같은 원본을 재전달해도 바뀌지 않는다.
기존 `sticker_claims.owner`가 회원 UUID와 같아도 인증된 등록이라는 증거는 아니다.

키나 촬영 문맥이 충돌하면 이전 결과를 재전달해도 카드를 다시 표시하지 않는다. 이 차단은 해당 인스턴스에서만 유지된다.
`cardsFor`는 내부 상태를 관찰하는 함수다. 비공개 키는 접근 URL이 아니며, 이 결과를 클라이언트에 보내서는 안 된다.

## 저장이 확인된 객체 한 건 기록

[confirmClipStorage](src/modules/clip-uploads/confirm-clip-storage.ts)는 주입받은 저장소 조회 함수에 인증된 암장과 통지에 담긴 `clipId`·`part`만 전달한다.
조회 함수는 실제 저장된 버전을 계속 가리키는 `immutableKey`와 그 객체의 암장·클립·용도, 촬영 시작·저장 시각, 마커 번호를 반환한다. 덮어쓸 수 있는 키만 알면 `null`을 반환하고 조회 장애는 예외로 알린다.
객체가 없거나 증거가 불완전하거나 일치하지 않으면 DB에 연결하지 않고 `unconfirmed`를 반환한다. 정상 귀속·미귀속·격리 모두 수신 기록이 커밋된 뒤에만 `committed`를 반환한다. 저장소와 DB 오류는 호출자에게 전파한다.
[저장 통지 API](../../api/README.md)는 쓰기 전용 검증기와 저장소 조회 함수를 모두 주입한 경우에만 이 함수를 호출한다. 실제 저장소에는 연결하지 않았다.

서버 내부 함수 [recordReceipt](src/modules/clip-uploads/record-receipt.ts)는 PostgreSQL 풀과 시계를 주입받는다. 호출자가 저장 완료를 먼저 검증해야 한다.
암장·서울 촬영일·코드가 맞고 촬영까지 등록을 마친 `owner_user_id`에만 귀속한다. 저장 시각이 없거나 촬영 전이거나 미래라면 `-infinity`로 기록한다.
데모에서는 `clips` 쓰기를 한 건씩 처리한다. 읽기와 스티커 등록은 막지 않으며 [격리 사유](../../../packages/db/README.md)와 키 점유를 함께 커밋한다.
루트의 `npm test`가 격리된 PostgreSQL에서 수신 기록과 [HTTP 통지 후 회원별 목록](../../api/test/engine-clip-receipts.test.ts)을 검증한다.

## 클립 접근 판정

`ClipAccess`는 목록·썸네일·재생·다운로드 요청마다 로그인 회원과 보관 기한을 확인하는 **격리된 판정 모듈**이다.
HTTP 경로, 세션 조회, DB 영속화, 실제 S3 서명, 엔진 연동, 배포에는 연결하지 않았다. 호출자는 확인된 회원 ID와 서명 함수, 시계를 주입한다.

- 요청한 회원의 카드에서만 클립을 찾는다. 다른 회원의 클립과 W6가 보류한 클립은 존재하지 않는 ID와 같이 `denied`를 받는다.
- 보관 기한은 원본 저장이 확인된 시각부터 7일(168시간)이다. 경계 시각부터 목록에서 빠지고 모든 접근이 `expired`가 된다. 원본 시각을 읽을 수 없어도 `expired`다.
- 썸네일만 저장된 클립은 `preparing`으로 표시되고 썸네일만 열린다. 원본이 없으므로 기한은 시작하지 않는다.
- 거부할 때는 서명 함수를 호출하지 않고 `status`만 반환한다. 비공개 키는 서명 함수에만 전달한다.
- 접근 URL은 `min(현재 + urlLifetimeMs, 경계)`에 만료된다. 실제 서명 어댑터가 남은 시간을 초로 바꿀 때는 내림해야 한다.

`urlLifetimeMs`의 기본값은 15분이다. 제품 문서에 값이 없어 AWS SDK v3 S3 presigner의 기본 `expiresIn`(900초)과 맞췄다.
반환 형태는 화면의 `Playback`과 같다. 준비 중 항목에는 `expiresAt`이 없으므로 화면 어댑터가 값을 정해야 한다.
원본이 끝내 도착하지 않은 준비 중 카드를 언제 정리할지는 결정되지 않았다. 이 모듈은 정리 작업을 하지 않는다.

## 빌드와 테스트

제품 구현과 계약 타입은 `src/modules/clip-uploads/`와 `src/modules/clip-access/`에 있다. 독립 실행 진입점은 없다.
저장소 루트에서 `npm ci --include=optional`로 설치하고 `npm run typecheck:clip-uploads`로 제품 코드와 테스트의 타입을 strict 모드에서 함께 검사한다.
`npm run build:clip-uploads`는 제품 모듈과 테스트를 각각 Git에서 제외한 `.build/src/`와 `.build/test/`에 컴파일한다.
`npm run test:clip-uploads`는 먼저 빌드한 뒤 `.build/test/`의 `clip-uploads.test.js`와 `clip-access.test.js`를 실행해 컴파일된 제품 모듈을 검증한다. CI도 같은 명령을 사용한다.

## 엔진 코드에서 확인한 출력

기준 커밋 `c7cba05`에서 확인한 것은 Field Studio의 **로컬 저장 형식**이다. 이를 엔진이 웹에 보내는 업로드 통지로 사용하지 않는다.

| 항목 | 엔진 코드에서 확인한 값 | 웹 연동에 필요한 확인 |
|---|---|---|
| 클립 식별자 | `studio/library.py`의 `staging`이 UUID를 생성하고 `prepare_record`가 같은 값을 `clip.json.id`로 남긴다. | 동일 시도를 재업로드할 때도 이 ID를 보존하는가? |
| 소유권 단서 | `studio/service.py`는 라이브 시도의 마커와 귀속을 확인한다. 로컬 기록에는 정수 `markerId`가 남는다. | 인증된 암장은 어디에서 오며, 정수 마커는 웹 등록 코드와 어떻게 대응하는가? |
| 촬영 시각 | 구간의 `start`와 `end`는 소스 기준 초이고 `created`는 로컬 기록을 작성한 시각이다. | 실제 촬영 시각을 어느 절대 시각에서 얻는가? 작성일이나 업로드일로 등록자를 정할 수 없다. |
| 업로드 완료 | `_prepare_record`는 로컬 파일의 존재를 확인해 `poster.jpg`와 `clean.mp4`의 `/media/…` 경로를 쓴다. | 각 S3 객체가 실제로 저장됐다는 증거 및 재전달 방식은 확인되지 않았다. |

경로는 `apps/climb-analysis-engine/` 기준이다. 실물 업로드 결과는 검증하지 않았다. 로컬 미디어 경로, 미리 할당한 객체 키, 회원 ID를 담은 요청 본문은 업로드나 소유권의 증거가 아니다.
