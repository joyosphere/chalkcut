# 변경 전후 로컬 검사

저장소 루트에서 [문서 지도](README.md)의 원문을 읽고 변경할 경로를 확인한다. 문서만 검증할 때는 Git과 Node.js로 충분하다. 코드 검사는 루트에서 `npm ci` 후 진행한다. API 검사는 [프로젝트가 지정한 PostgreSQL](../apps/api/README.md)의 `pg_config --version`을 확인한 뒤 실행한다. 공유 DB를 사용하지 않는다.

[Volta](https://docs.volta.sh/advanced/workspaces)를 설치한 컴퓨터에서는 루트 [package.json](../package.json)의 `volta.node`에 고정한 Node.js와 그 배포판에 포함된 npm을 자동으로 사용한다. Volta는 가장 가까운 `package.json`만 읽으므로 앱이나 패키지를 추가할 때 루트를 가리키는 `volta.extends`를 함께 넣는다. `volta.npm`은 [종료 신호 문제](history/2026-12-27.md#nv1-nodejs-버전-통일) 때문에 쓰지 않는다. Node.js를 올릴 때 `packageManager`도 새 배포판에 포함된 npm 버전으로 바꾼다. [운영 경로 목록](#운영-경로-목록)이 지정한 경로의 `package.json`은 이 고정을 따르지 않는다.

1. `node scripts/harness/checks.mjs origin/main`은 공통 조상 이후 변경, 스테이징 전후 변경, 미추적 파일에 맞춰 검사 후보를 출력한다. 삭제와 이동 전 경로도 포함한다. 기준 브랜치가 다르면 인자로 바꾼다. 출력은 실행 결과가 아니며 셸에 넘기지 않는다.
2. 출력한 검사를 직접 실행한다. `참조`나 `수동 검토 필요`로 시작하는 줄은 명령이 아니라 확인할 일이다. 미등록 경로는 관련 워크플로와 영역 지침을 대조해 검사를 추가한다. 브라우저·엔진·인프라 전체를 자동 실행하지 않는다.
3. 파일을 스테이징하고 `node --test scripts/docs.test.mjs scripts/harness/*.test.mjs`와 `git diff --cached --check`를 실행한다. 미실행 검사와 이유는 인계에 남긴다.

## 커밋할 인계 문서 확인

1. 새 워크트리에서 작업을 시작할 때 신뢰할 수 있는 [검사 코드](../scripts/harness/knowledge.mjs)를 검토하고 `node scripts/harness/knowledge.mjs status`로 등록 여부를 확인한다. 적용할 각 워크트리에서 `node scripts/harness/knowledge.mjs install`을 실행한 뒤 다시 상태를 확인한다. 새 워크트리는 자동 등록되지 않는다.
2. 공유 [pre-commit 훅](https://git-scm.com/docs/githooks)은 설치 시 복사한 코드와 Node 실행 경로를 사용한다. [각 워크트리의 Git 디렉터리](https://git-scm.com/docs/git-worktree)에 등록 표시가 있을 때만 검사하고 작업 폴더의 코드를 불러오지 않는다. 사용자 훅이나 [별도 훅 경로](https://git-scm.com/docs/git-config#Documentation/git-config.txt-corehooksPath)가 있으면 보존하고 `node scripts/harness/knowledge.mjs staged`로 [커밋할 변경](https://git-scm.com/docs/git-diff)을 직접 검사한다.
3. 누락이 표시되면 해당 영역의 원문, `docs/history/YYYY-MM-DD.md`, `docs/status.md`에 변경·검증·남은 일을 적고 함께 `git add`한 뒤 재검사한다. 여러 영역을 수정했다면 원문은 각각 필요하다.

- `apps`, `packages`, `firmware` 바로 아래의 각 모듈은 [문서 지도](README.md)의 해당 영역 원문이나 모듈의 AGENTS, 하위 폴더를 포함한 README를 갱신한다. 영상함 세션은 [개발 계획](nfc-checkin-plan.md)도 인정한다. 지도에서 원문 경로를 바꾸면 검사 코드와 시험도 함께 고친다. 펌웨어는 해당 모듈의 `T17.md`도 인정한다. 문서만 변경해도 이 기록을 삭제하거나 비우면 복구해야 한다.
- 스크립트와 도구, 워크플로, 루트 package.json·turbo.json은 `tools` 영역으로 변경 내용에 따라 이 문서나 [세션 복구 절차가 있는 문서 규약](agent-instructions.md#세션-복구)을 갱신한다. 테스트·픽스처 경로와 npm 잠금 파일, [운영 경로 목록](#운영-경로-목록)이 지정한 경로는 제외한다. 훅은 설치할 때 복사한 코드만 실행하므로 도우미를 불러오지 않고 같은 규칙으로 작업 폴더의 목록을 읽는다.
- 원문과 상태를 대조해 변경이 없을 때만 날짜 이력에 별도 줄로 `검토 후 변경 없음 [apps/api] 중복 파일만 삭제해 동작과 운영 상태를 유지한다.`처럼 영역과 실제 이유를 적는다. 앞에 `- ` 또는 `- 20:00 KST · KG1 · `처럼 목록 기호와 시각·작업 번호를 붙여도 지정한 영역에만 적용한다. 나머지 영역은 날짜 이력의 일반 본문과 현재 상태를 함께 쓸 수 있다. 제목과 공백 정리, 미정이나 TODO 등 임시 문구가 들어간 줄은 제외하므로 확인한 사실은 별도 줄에 적는다. 새 본문 한 줄에 숫자와 기호를 뺀 문자가 여섯 자 이상 필요하다.

분할 커밋은 각 동작에 해당하는 기록을 함께 나눈다. 이미 분리했다면 검토 전에 인계를 보완하고 `node scripts/harness/knowledge.mjs range "$(git merge-base origin/main HEAD)" HEAD`로 최종 차이를 검사한다. 병합 뒤에는 `node scripts/harness/knowledge.mjs range "$before" "$merged"`에 해당 병합 직전과 직후의 main 커밋을 넣는다. 훅을 거치지 않은 누락도 찾지만 중간 커밋의 손실, 경로 밖의 변경, 설명과 실측의 일치 여부는 원문과 Git 이력으로 직접 확인한다.

워크트리를 정리하기 전에 그곳에서 `node scripts/harness/knowledge.mjs remove`를 실행하고 미설치 상태를 확인한다. 마지막 등록을 해제할 때만 공유 훅도 제거한다. 검사 코드나 Node 경로를 바꿀 때는 설치한 버전과 실행 경로로 각 등록을 해제한 뒤 새 버전으로 다시 등록한다. 사본이 다르면 덮어쓰지 않는다. Node 경로를 잃었거나 등록 해제 전에 워크트리를 삭제했다면 관리자가 공유 훅과 남은 등록을 대조해 복구한다. 관리 도중 강제 종료되면 잠금이 남을 수 있으므로 다른 설치·제거 작업이 끝났는지 확인한 뒤 관리자가 훅 폴더의 `chalkcut-knowledge.lock`을 확인한다.

## 운영 경로 목록

`ops/paths.txt`는 공개 사본에 넣지 않는 운영 자료의 경로를 한 줄에 하나씩 적은 목록이다. 디렉터리는 `/`로 끝나고 빈 줄과 `#`로 시작하는 줄은 읽지 않는다. 목록 밖의 파일이 이름으로 쓸 수 있는 운영 경로는 이 파일 하나뿐이다. 문서에서 운영 자료를 가리켜야 하면 링크나 경로 없이 “운영 저장소의 운영 절차”처럼 말로 적는다. 목록이 없는 사본에서는 아무 경로도 제외하지 않으므로 모든 규칙이 트리 전체에 적용된다.

- [공용 도우미](../scripts/harness/ops-paths.mjs)의 `opsPaths()`는 목록의 항목을 배열로 돌려주고 파일이 없으면 빈 배열을 돌려준다. `isOps(path, list)`는 경로가 디렉터리 항목이나 그 아래에 있는지, 또는 파일 항목과 같은지 답한다. 목록을 읽는 검사는 이 두 함수를 쓴다.
- 목록이 지정한 경로는 공용 규칙의 대상이 아니다. 변경별 검사는 그 경로에 명령 대신 `참조: 운영 자료`로 시작하는 한 줄을 내고, 인계 문서 검사는 영역을 정하지 않으며, 런타임 버전 검사는 그 아래의 `package.json`을 건너뛴다. 운영 자료의 검사와 기록 규칙은 목록의 머리말이 안내하는 운영 문서에 있다.
- 운영 폴더의 경계 검사는 Git에 등록한 텍스트 파일 가운데 목록 밖의 파일 전체를 읽고, 목록 파일 말고 운영 경로를 이름으로 쓰거나 링크하면 실패한다. 파일 위치에서 푼 상대 링크와 상대 import, 저장소 이름이나 GitHub 주소 뒤의 경로, 폴더 없이 쓴 파일 이름도 찾는다. 변수로 조립한 경로는 찾지 못한다. 이 검사는 운영 자료가 있는 저장소에서만 실행된다.
- 목록에 없는 워크플로 파일을 바꾸면 변경별 검사가 `actionlint`와 하네스 검사를 낸다.

## 공개 워크플로 정책

공개 저장소에서는 누구나 PR을 열 수 있으므로 워크플로에 권한이나 비밀을 두지 않는다. [정책 시험](../scripts/harness/workflows.test.mjs)은 `.github/workflows/`의 추적 파일을 읽고 아래 구성을 파일과 줄 번호로 알리며 실패한다. [운영 경로 목록](#운영-경로-목록)이 지정한 워크플로는 읽지 않는다.

- 40자리 커밋 SHA로 고정하지 않은 `uses:`. 저장소 안의 `./` 액션은 허용하고 `docker://` 참조에는 `@sha256:` 다이제스트가 있어야 한다. 고정한 줄 끝에는 `# v7.0.1`처럼 버전을 주석으로 적는다. 주석이 없어도 시험은 실패하지 않는다.
- `pull_request_target`과 `workflow_run` 트리거, 최상위 `permissions`가 없는 파일.
- `permissions`의 `write-all`과 `id-token`, `contents` 등 모든 항목의 `write`. 쓰기 권한이 필요한 워크플로를 추가하면 같은 PR에서 이 규칙을 바꾼다.
- `secrets.GITHUB_TOKEN`이 아닌 비밀 참조, `secrets: inherit`, `vars` 참조, `AWS_`로 시작하는 이름, `aws-actions/` 액션. `run` 안의 셸 주석도 읽는다.
- YAML로 읽을 수 없는 파일과, GitHub가 다르게 해석할 수 있는 `%YAML` 지시자나 LF·CRLF가 아닌 줄바꿈 문자가 있는 파일.

[규칙 함수](../scripts/harness/workflows.mjs)의 `refusals(text)`는 워크플로 글 하나를, `audit(files, read, list)`는 파일 목록을 검사한다. 구조는 `yaml`로 해석하고 비밀, 변수, `AWS_` 이름은 문자열과 식에서 찾는다. 다음은 찾지 못하므로 직접 검토한다.

- SHA가 주석의 버전이나 원본 저장소의 커밋과 일치하는지, 고정한 액션이 내부에서 무엇을 실행하는지
- `./` 로컬 액션의 정의와 `run`이 호출하는 스크립트의 내용, 실행 중에 조합한 이름
- `container`와 `services`의 이미지
- 허용할 액션, 외부 PR의 실행 승인, 저장한 비밀과 변수 같은 GitHub 저장소 설정. 저장소의 기본 토큰 권한은 확인하지 않아도 된다. 시험이 최상위 `permissions`를 요구하고, [`permissions`에 적지 않은 권한은 `none`이 되기](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions) 때문이다.

## 노출 검사

[노출 검사](../scripts/harness/guard.mjs)는 공개 저장소에 올리면 안 되는 값을 커밋과 푸시 전에 로컬 훅에서 거부한다. `commit-msg` 훅은 만들려는 커밋의 메시지, 스테이징한 변경에서 추가한 줄과 추가하거나 옮긴 파일의 경로, 작성자와 커미터의 이름과 이메일, 현재 브랜치 이름을 검사한다. `pre-push` 훅은 원격에 생길 참조 이름과, 그 원격에 아직 없는 커밋마다 같은 항목을 검사하므로 훅 없이 만든 커밋도 푸시 전에 걸린다. 커밋 메시지는 객체 원문에서 읽어 NUL 뒤에 적은 글도 검사한다. 주석 태그는 만든 사람의 이름과 이메일, 태그 이름, 메시지를 검사하고, 커밋이 아닌 객체를 가리키는 참조는 거부한다. 커밋과 태그 객체의 머리말은 머리말의 이름과 이어지는 줄까지 읽고, 사람 줄은 이메일 뒤의 글까지 읽는다. 서명한 태그를 병합한 커밋에는 그 태그가 `mergetag` 머리말로 들어가므로 주석 태그와 같은 항목을 검사한다. 서브모듈 항목은 경로를 검사한다. 브랜치 삭제는 통과시키고, 지운 줄과 바뀌지 않은 줄, 고치거나 지운 파일의 경로는 diff에서 검사하지 않는다. 거부할 때는 걸린 곳(`파일:줄`, 커밋 메시지, 브랜치 이름, 작성자 이메일)과 규칙 이름만 출력하고 걸린 값은 출력하지 않는다. 경로가 걸린 파일은 줄을 알릴 때도 경로를 가린다.

- 종류별 규칙은 모양만 보므로 코드에 있다. 허용한 세 이메일(`179107681+joyosphere@users.noreply.github.com`, `joyosphere@gmail.com`, `noreply@github.com`) 밖의 작성자·커미터 이메일, `main`도 `<type>/<topic>`도 아닌 브랜치 이름, AWS 계정 번호 모양, `joyosphere`가 아닌 소유자의 이 저장소 주소(`github.com`, `ghcr.io`, OIDC 주체의 `repo:`), 허용한 주소가 아닌 GitHub no-reply 주소를 찾는다. 숫자 없이 계정 이름만 적는 옛 형식의 no-reply 주소도 찾는다.
- 12자리 숫자는 UUID와 바코드, 해시에도 있어서 계정 번호 규칙은 ARN, ECR 주소, 그리고 `account`나 `계정`이라는 말에서 숫자가 아닌 글자 20자 안에 있는 것만 찾는다. 예시 번호 `123456789012`와 `999999999999`는 통과시킨다. 이런 문맥 없이 적은 계정 번호는 금지 값 목록으로만 막는다.
- 금지 값은 비밀이므로 값도 해시도 목록 파일의 경로도 공개 저장소에 넣지 않는다. 목록은 [D46](history/decisions.md#2026-12-29)에 따라 비공개 운영 저장소가 관리한다. 공개 저장소의 복제본 밖에 있는 UTF-8 파일에 한 줄에 값 하나씩 적고 빈 줄과 `#`로 시작하는 줄은 읽지 않는다. 줄바꿈은 LF, CRLF, CR을 모두 읽는다. 복제본마다 `git config chalkcut.forbiddenFile <경로>`로 위치를 설정한다. 값은 대소문자 구분 없이 부분 문자열로 찾으며 찾은 자리가 서비스 도메인 `ddev.kim` 안에 완전히 들어갈 때만 허용한다. 설정이 없거나, 파일을 읽을 수 없거나, 읽은 값이 하나도 없거나, 파일이 UTF-8이 아니면 거부한다. 목록이 없는 기여자는 값을 `none`으로 설정해 종류별 규칙만 쓴다.
- 훅은 `node scripts/harness/guard.mjs install`로 설치하고 `status`로 확인하며 `remove`로 지운다. `status`는 두 파일의 내용과 실행 권한을 확인한다. 설치는 복제본의 훅 폴더에 `commit-msg`와 `pre-push` 파일이 없고 `core.hooksPath` 설정이 없을 때만 두 파일을 쓰고, 아니면 찾은 것을 알리고 멈춘다. 제거는 설치할 때 쓴 내용과 같은 파일만 지운다. `npm install`이나 시험은 훅을 설치하지 않는다. 두 훅은 커밋하거나 푸시하는 워크트리의 검사 코드를 실행한다. 체크아웃한 커밋에 그 코드가 없으면 `commit-msg` 훅은 경고 한 줄만 내고 통과시키고, 푸시는 되돌릴 수 없으므로 `pre-push` 훅은 거부한다. 그 커밋을 검사 없이 올리려면 `git push --no-verify`를 실행한다. 이진 파일과 속성으로 diff를 끈 파일도 글로 읽는다.
- `pre-push` 훅은 원격에 이미 있는 커밋을 추적 브랜치가 아니라 원격이 그 푸시에서 알려 준 해시로 판단한다. 추적 브랜치는 주소를 바꾸거나 `pushurl`을 따로 둔 원격의 상태가 아니고, 다른 원격에만 올린 커밋도 이 원격에는 새 커밋이기 때문이다. 이미 있는 참조를 갱신하면 원격의 해시가 닿지 않는 커밋만 검사한다. 새 참조에는 알려 준 해시가 없으므로 그 참조에서 닿는 커밋을 처음부터 모두 검사하고, 원격의 해시가 로컬에 없는 커밋일 때도 같다. 그래서 새 브랜치를 올릴 때마다 이력의 커밋 수에 비례하는 시간이 든다(커밋 하나에 Git을 두 번 실행한다). 원격의 다른 참조에 이미 있는 커밋도 다시 검사하므로, 공개된 이력에 규칙에 걸리는 커밋이 있으면 새 브랜치나 새 태그를 올릴 때마다 거부된다. 외부 기여자의 커밋을 병합한 뒤가 그런 경우이며, 그때 남는 방법인 `--no-verify`는 모든 검사를 끈다.
- 훅이 막지 못하는 것은 `--no-verify`, 훅을 설치하지 않은 복제본, 조각으로 나눠 조립한 값, 압축하거나 인코딩한 내용이다. Git은 앞의 두 경우에 훅을 실행하지 않고, 검사는 글자 그대로 적힌 값과 모양만 찾기 때문이다.
- 서명 자료는 검사하지 않는다. 서명에는 임의의 글자가 들어 있어서 이미 공개된 커밋이 우연히 걸리면 새 브랜치를 올릴 수 없게 되기 때문이다. 건너뛰는 것은 `gpgsig`와 `gpgsig-sha256` 머리말, 그리고 `mergetag` 머리말에 든 태그의 끝에서 `-----BEGIN …-----` 줄과 `-----END …-----` 줄 사이에 있는 base64 줄뿐이다. 그 줄을 모두 이은 자료가 아래 표지로 시작하고 자료에 적힌 길이대로 읽었을 때 정확히 끝날 때만 건너뛴다. 하나라도 어긋나면 그 줄까지 모두 읽으므로 계정 번호만 넣은 블록과 실제 서명에 줄을 덧붙인 블록은 거부된다. 서명 블록의 설명 줄(`Comment: …`)과 `=`로 시작하는 검사합, 블록 뒤의 글은 언제나 읽는다. Git은 마지막 시작 줄부터 서명으로 보므로 메시지 중간에 적은 서명 모양의 글도 읽는다. 직접 푸시하는 주석 태그는 서명 자료까지 모두 읽는다.
  - `SSH SIGNATURE`는 [OpenSSH의 서명 형식](https://github.com/openssh/openssh-portable/blob/master/PROTOCOL.sshsig)대로 `SSHSIG`와 버전 1로 시작하고 길이를 적은 문자열 다섯 개가 이어져야 한다.
  - `PGP SIGNATURE`와 `PGP MESSAGE`에는 [서명 패킷](https://www.rfc-editor.org/rfc/rfc9580#section-4.2)만 있어야 한다.
  - `SIGNED MESSAGE`는 PGP가 아니라 `gpgsm`이 만드는 X.509 서명이며 [`signedData`](https://www.rfc-editor.org/rfc/rfc5652#section-5) 하나여야 한다. 본문을 그대로 두고 서명한 PGP 글(`PGP SIGNED MESSAGE`)에서는 본문을 언제나 읽고, 끝에 있는 `PGP SIGNATURE` 블록에만 이 규칙을 적용한다.
  - 줄의 길이는 확인하지 않는다. 도구마다 줄을 나누는 길이가 다르고, 자료의 길이가 맞으면 줄을 어떻게 나눴는지는 숨긴 값이 있는지 알려 주지 않기 때문이다.
  - 실제 서명이 이 구조와 다르더라도 그 이유만으로 거부하지는 않는다. 자료를 읽게 되므로 금지 값이 우연히 들어 있을 때만 거부한다.
- 서명이 맞는지는 확인하지 않으므로 서명의 구조를 갖춘 자료에 든 값은 찾지 못한다. 실제 서명의 일부를 길이가 같은 값으로 바꾼 자료, 표지와 길이를 맞춰 만든 자료, 이름 공간이나 PGP의 주석(notation)처럼 서명하는 사람이 정하는 칸에 값을 넣은 실제 서명이 여기에 해당한다. 모두 일부러 만들어야 하는 자료이므로 실수로 생기지는 않는다. 값을 두 줄에 나눠 적으면 읽는 블록에서도 찾지 못한다. CI에는 금지 값 목록이 없으므로 번호만 든 블록은 로컬 훅만 거부하고, CI는 `account` 같은 말이 번호 옆에 있어 종류별 규칙에 걸리는 블록만 거부한다.
- 서명한 태그를 병합할 때 Git의 기본 병합 메시지를 그대로 쓰면 태그 메시지가 커밋 메시지에도 들어가므로 두 훅이 거부한다. `git merge -m`으로 메시지를 따로 주거나 편집기에서 태그 메시지를 지우면 값이 `mergetag` 머리말에만 남는다. `commit-msg` 훅은 아직 만들지 않은 커밋의 이 머리말을 읽을 수 없으므로 커밋은 만들어지고 `pre-push` 훅이 푸시를 거부한다. 병합을 `git merge <태그>^0`으로 다시 만들면 태그의 내용이 커밋에 들어가지 않는다. 다만 태그의 이름은 기본 병합 메시지(`Merge commit '<태그>^0'`)에 남으므로, 이름에 금지 값이 있으면 `-m`으로 메시지도 직접 적어야 `commit-msg` 훅을 통과한다.
- [CI 검사](#ci의-사후-탐지)는 푸시 뒤에 종류별 규칙만으로 탐지하는 사후 수단이며 금지 값은 알지 못하고, 푸시한 태그와 파일 경로, 작성자와 커미터의 이름은 검사하지 않는다.
- `git cherry-pick`, `git am`, `git rebase`, `git revert`처럼 `commit-msg` 훅을 실행하지 않는 명령으로 만든 커밋은 `pre-push` 훅이 검사한다. `commit-msg` 훅은 `git commit -v`가 가위 줄과 안내 두 줄 아래에 붙인 diff를 메시지로 읽지 않는다. 같은 세 줄을 직접 적고 그 아래에 둔 글도 읽지 않으며 그 부분도 `pre-push` 훅이 검사한다. 주석 문자를 `#`가 아닌 것으로 바꾼 복제본에서는 그 diff까지 메시지로 검사한다. 편집기로 여는 메시지 파일에 Git이 적어 두는 주석 줄(변경 파일과 미추적 파일의 목록)도 메시지로 검사한다. Git이 그 줄을 지울지는 편집기 사용 여부와 명령줄의 `--cleanup` 옵션에 달려 있는데, 훅은 그 옵션을 받지 못해서 Git과 똑같이 지울 수 없기 때문이다. 그래서 규칙에 걸리는 경로의 파일을 고치거나 지우는 커밋과, 그런 이름의 미추적 파일이 있는 워크트리의 커밋은 편집기로 만들면 `커밋 메시지`로 거부된다. `-m`이나 `-F`로 메시지를 주면 그 목록이 없어서 통과한다.

### CI의 사후 탐지

[노출 워크플로](../.github/workflows/exposure.yml)는 공개 저장소에서 PR을 열거나 고칠 때와 `main`에 푸시할 때 [같은 규칙 함수로 검사](../scripts/harness/exposure.mjs)한다. 걸린 곳(`커밋 <짧은 SHA> <파일>:<줄>`, 커밋 메시지, 이메일, 브랜치 이름, PR 제목, PR 본문)과 규칙 이름만 출력하고 작업을 실패시킨다. 경로 자체가 규칙에 걸리면 경로도 가린다. 이어서 [공개 워크플로 정책](#공개-워크플로-정책) 시험도 실행한다.

- PR에서는 기준 커밋에 없는 PR의 커밋 전부와 브랜치 이름, 제목, 본문을 검사한다. 제목과 본문을 고치면 다시 검사한다. `main` 푸시에서는 `before..after`의 커밋을 검사한다. `before`가 0이면 새 브랜치는 기본 브랜치에 없는 커밋을, 기본 브랜치는 이력 전체를 검사한다.
- 병합 커밋은 Git의 자동 병합 결과와 비교해 합치면서 새로 쓴 줄만 본다. 서명한 태그를 병합한 커밋에서는 `mergetag` 머리말에 든 태그의 작성자와 이름, 메시지도 검사한다. 부모가 셋 이상인 병합 커밋과 메시지에 NUL 문자가 든 커밋은 끝까지 읽을 수 없으므로 실패시킨다.
- 제목과 본문, 브랜치 이름은 외부인이 쓰는 글이다. 워크플로의 `run`에 `${{ }}`로 넣지 않고 스크립트가 `GITHUB_EVENT_PATH`의 이벤트 파일에서 읽는다. 이벤트나 커밋 범위를 읽지 못하면 실패한다. 강제 푸시로 `before` 커밋이 없어졌을 때도 실패하므로 직접 확인한다.
- 푸시 뒤에 실행되므로 걸린 값은 이미 공개된 것이다. 저장소 소유자가 값을 교체하거나 이력을 다시 쓴다. 금지 값 목록을 모르므로 문맥 없이 적은 이름이나 번호는 찾지 못한다.
- 외부 기여자의 커밋은 이메일 규칙에 걸리는 것이 정상이며 그 PR의 처리는 소유자가 정한다. 의존성 갱신 봇의 커밋과 브랜치도 걸리지만 그런 봇은 켜지 않았다.
- 댓글, 리뷰, 이슈, 릴리스 노트의 글과 강제 푸시로 없앤 커밋은 CI도 검사하지 않는다. 푸시한 태그와 파일 이름, 작성자와 커미터의 이름, `mergetag`가 아닌 나머지 커밋 머리말은 로컬 훅만 검사하고 CI는 검사하지 않는다. `main`이 아닌 브랜치는 PR을 열어야 검사한다.
- 기준 브랜치와 충돌하는 PR, 마지막 커밋 메시지에 `[skip ci]`가 있는 PR과 푸시, 외부 기여자가 열어 관리자의 실행 승인을 기다리는 PR에서는 [워크플로가 실행되지 않는다](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request). 작업 결과가 없는 PR은 검사하지 않은 PR로 본다. 통과한 뒤에 충돌이 생긴 PR은 제목이나 본문을 고쳐도 다시 검사하지 않는다. 남아 있는 통과 결과를 고친 글의 검사 결과로 보지 않는다.
- `main`의 필수 검사는 `exposure` 하나다. `paths` 필터로 건너뛴 워크플로의 검사를 필수로 지정하면 [대기 상태로 남아 병합을 막기](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) 때문이다. 나머지 네 워크플로는 실패해도 병합을 막지 않으므로 병합하는 사람이 실행 여부와 결과를 직접 확인한다.
- 제어 문자가 든 경로는 규칙에 걸리는 값이 있어도 가리지 않고 출력할 수 있다. Git이 제어 문자를 `\001` 같은 숫자로 바꿔 적어서 바로 뒤의 계정 번호를 더 긴 숫자로 읽기 때문이다.
- PR에서는 그 PR이 고친 검사 코드와 워크플로가 실행된다. 이 파일들을 바꾼 PR은 통과했더라도 소유자가 변경을 직접 읽는다.

## 검사 범위

- [성수 NFC 홀드](design-audit/nfc-prototype/wall.test.mjs)는 `node --test docs/design-audit/nfc-prototype/wall.test.mjs`로 실행한다. 앞에 `WEBKIT=1`을 붙이면 Chromium 대신 WebKit을 쓴다. 로컬 파일만으로 [19개 시안의 적용 범위](design-audit/README.md), 승인본 SVG, 볼트와 격자, 320px·200% 확대 시 글자 여백을 확인한다. 실기기 NFC나 출력 검사가 아니다.

- [경계 검사](../scripts/harness/checks.mjs)는 Git에 등록한 apps·packages의 JS/TS import와 재수출, 문자열 require를 구문 분석한다. 다른 앱 내부, 패키지에서 앱으로의 참조, 공개하지 않은 패키지 경로를 찾는다. 조립 진입점과 기존 UI 시험 예외는 코드에서 한정한다. 계산한 경로는 파일과 줄 번호를 출력하므로 직접 검토한다. 별칭 해석과 전체 순환 의존성 분석은 하지 않는다.
- [런타임 버전 검사](../scripts/harness/runtime.test.mjs)는 루트 `volta`를 기준으로 API의 `engines`, Dockerfile의 각 단계, 워크플로의 `setup-node`, `docs/` 밖의 README에 적은 Node.js 버전을 대조한다. 날짜 이력과 펌웨어의 `T17.md`는 당시 실행한 버전의 기록이므로 읽지 않는다. `packageManager`와 README의 npm 버전이 같은지, 루트에 `volta.npm`이 없는지, 하위 `package.json`이 루트를 이어받는지도 확인한다. 최신 버전인지 조회하지 않으며 실제 설치된 버전도 확인하지 않는다.
- [엔진 워크플로](../.github/workflows/engine-unit.yml)는 PR이 엔진 폴더나 이 워크플로 파일을 바꾸면 이름을 적은 시험 파일 네 개를 [실행기](../apps/climb-analysis-engine/tests/run_suites.py)로 실행한다. 건너뛴 시험이 있으면 이름과 이유를 출력하고 작업을 실패시킨다. `expectedFailure`로 표시한 시험이 실패하거나 시험이 하나도 없는 파일이 있어도 그 시험의 전체 이름이나 파일 이름을 출력하고 실패시킨다. 이름을 적은 파일을 Git이 추적하지 않거나, ONNX를 불러오지 못하거나, 실행한 시험이 없어도 실패한다. [실행기의 시험](../apps/climb-analysis-engine/tests/test_run_suites.py)은 임시 저장소에서 이 규칙을 확인하며 GitHub와 엔진 패키지가 없어도 실행된다.
  - CI에서 실행할 수 없는 시험은 실행기의 `--allow-skip`에 전체 이름을 적어 하나씩 허용하고, 같은 변경에서 이 항목에 이름과 이유를 적는다. 지금 허용한 시험은 없다.
  - `expectedFailure`로 표시한 실패는 누군가 숨기기로 한 실패이므로 허용하는 옵션을 두지 않는다. `--allow-skip`에 이름을 적어도 실패한다. 표시한 시험이 예상과 달리 통과하면 unittest가 실패로 판정한다. 시험 수는 파일마다 따로 세며, 다른 모듈에서 가져오거나 `load_tests`로 등록한 시험도 그 파일의 시험으로 센다.
  - 작업은 엔진을 쓰는 맥북과 같은 arm64의 Ubuntu에서 실행한다. FFmpeg가 색을 바꿀 때의 반올림은 CPU에 따라 다르므로, 저장한 클립의 밝기를 원본과 비교하는 시험은 색을 바꾸지 않고 영상에 저장된 밝기(YUV의 Y)를 비교한다. CI는 x86-64에서 엔진 시험을 실행하지 않는다.
  - Python 패키지의 버전은 [엔진 시험의 패키지 목록](../apps/climb-analysis-engine/requirements-engine-tests.txt)에 고정한다. FFmpeg는 실행 환경의 패키지 관리자로 설치하므로 버전을 고정하지 않고 작업 로그에 출력한다.
  - 로컬에서는 가상 환경에 패키지 목록을 설치하고 `ffmpeg`와 `ffprobe`가 `PATH`에 있는지 확인한 뒤 `apps/climb-analysis-engine/tests`에서 워크플로의 마지막 명령을 실행한다. 제한 시간이 있는 시험은 컴퓨터의 부하가 높으면 실패할 수 있으므로 다른 무거운 작업과 함께 실행하지 않는다.
  - 워크플로에 이름이 없는 나머지 엔진 시험 파일은 CI가 실행하지 않는다. 관련 코드를 바꾸면 직접 실행한다.
- [하네스 시험 워크플로](../.github/workflows/harness-tests.yml)는 모든 PR에서 `npm ci --ignore-scripts` 뒤에 `node --test scripts/docs.test.mjs scripts/harness/*.test.mjs`를 실행하고, 시험이 하나라도 실패하면 작업(`Document and harness tests`)을 실패시킨다. 필수 검사가 아니므로 실패해도 GitHub가 병합을 막지 않는다. 병합하는 사람이 결과를 직접 확인한다.
  - 경로 조건은 두지 않는다. 문서 시험은 `AGENTS.md`와 `docs/`의 문서에서 상대 링크를 따라가며 대상이 Git에 있는지 확인하고, 대상은 `apps`, `packages`, `firmware`, `scripts`를 포함해 트리의 어느 파일이든 될 수 있다. 그 파일을 지우거나 옮긴 PR도 시험의 결과를 바꾼다.
  - 그 밖에 읽는 것은 `apps`와 `packages`의 JS/TS 소스와 `package.json`(경계 검사), Dockerfile과 `docs/` 밖의 README, 루트와 하위 `package.json`(런타임 버전 검사), `.github/workflows/`, `.agents/skills`와 `.claude/skills`, `skills-lock.json`과 [스킬 라이선스 표](skill-licenses.md)(스킬 검사), `.codex/hooks.json`(세션 훅), 요구사항 표가 가리키는 시험, `scripts/harness/`의 코드다. `package-lock.json`은 `npm ci`가 읽는다.
  - 필요한 도구는 Node.js, `git`, `sh`, `ssh-keygen`이고 npm 패키지는 `yaml`과 `@babel/parser`다. `git`에는 `--no-lazy-fetch` 옵션이 있어야 한다. Ubuntu 24.04의 패키지인 2.43.0에는 이 옵션이 없어서 세션 시험 5건이 실패한다. [`ubuntu-24.04` 실행 환경](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md)에는 Git 2.56.1과 `openssh-client`가 들어 있어서 따로 설치하지 않는다.
  - 노출 검사의 시험은 `gpg`와 `openssl`도 쓴다. 임시 폴더에 만든 키로 PGP와 X.509 서명을 직접 만들기 때문이다. `ubuntu-24.04` 실행 환경에는 둘 다 들어 있다. macOS에는 `gpg`가 없으므로 GnuPG를 설치한다. 도구가 없으면 시험을 건너뛰지 않고 실패한다.
  - 훅과 노출 검사의 시험은 사용자의 Git 설정을 읽지 않는 임시 저장소와 지어낸 값만 쓴다. CI에는 금지 값 목록이 없으므로 시험이 실패해도 로그에 금지 값이 나오지 않는다. 실패한 시험은 저장소의 문서와 코드에 이미 공개된 글을 출력할 수 있다.
  - 제한 시간은 5분이다. 시험은 arm64 Ubuntu 컨테이너에서 약 5초, 개발용 맥에서 부하에 따라 30초에서 1분 걸렸다. 나머지는 설치 시간이며, 5분을 넘으면 시험이 멈춘 것으로 보고 원인을 찾는다.
  - [워크플로 정책 시험](../scripts/harness/workflows.test.mjs)은 이 명령을 그대로 실행하는 단계가 하나 있는지, `if`나 `continue-on-error`처럼 실패를 숨길 수 있는 키가 없는지, 경로나 브랜치 조건이 없는지 확인한다. 필수 검사인 `exposure`도 이 시험을 실행하므로 하네스 시험 워크플로를 지우거나 약하게 고친 PR은 병합이 막힌다.
- 구문 분석은 기존 잠금 파일로 설치되는 Babel parser를 사용한다. 의존성 변경 시 설치 결과와 경계 검사를 같이 확인한다.

## 하위 의존성의 버전 고정

직접 의존성을 올려도 하위 의존성의 보안 경보가 닫히지 않으면 루트 [package.json](../package.json)의 [`overrides`](https://docs.npmjs.com/cli/v11/configuring-npm/package-json#overrides)에 그 패키지를 요청하는 부모를 키로 두고 정확한 버전을 적는다. 트리 전체에 적용하는 항목은 만들지 않는다. 현재 고정한 버전과 삭제할 조건은 [12월 30일 이력](history/2026-12-30.md#f1-의존성-보안-경보)에 있다.

- npm 11.21.3은 잠금 파일에 이미 있는 항목에 `overrides`를 적용하지 않으며, `npm install`과 `npm ci`는 이 불일치를 알리지 않고 성공한다. `overrides`를 추가하거나 고치거나 지울 때는 `package-lock.json`에서 `overrides`의 키로 적은 부모를 지나는 경로의 항목만 지운 뒤 `npm install --package-lock-only`를 실행한다. 그 부모와, 부모에서 워크스페이스의 직접 의존성까지 이르는 항목이 여기에 해당한다. 대상 패키지의 항목은 그 부모만 쓸 때 함께 지우고, 다른 부모도 함께 쓰면 남긴다. 함께 쓰는 대상과 다른 부모까지 지우면 관계없는 패키지의 버전도 올라간다. 대상만 지우고 경로의 부모 항목을 남기면 대상이 잠금 파일에서 빠져 `npm audit`이 0건으로 잘못 나온다.
- `npm ci` 뒤에 `npm ls <패키지> --all`로 실제 버전을 확인하고 `npm audit`을 실행한다. 잠금 파일에서 대상과 무관한 패키지의 버전이 바뀌지 않았는지도 확인한다.

## 요구사항과 회귀 검사

아래 행은 [검사](../scripts/harness/harness.test.mjs)가 읽는다. ID는 원문과 테스트 이름 양쪽에 남긴다. 행이 있다는 사실만으로 제품 검증이 끝난 것은 아니다. 미병합 작업은 [개발 인계](development.md)에 두고 병합할 때 해당 행을 추가한다.

| ID | 승인 원문 | 회귀 검사 |
|---|---|---|
| E4-3 | [목록 응답](clip-contract.md) | [회원 목록](../apps/api/test/login-session.test.ts) |
| E5b-1 | [객체 재확인](clip-contract.md) | [열기 중 변경](../apps/api/test/member-clip-media.test.ts) |
| E5b-2 | [기한 경계](clip-contract.md) | [열기 중 만료](../apps/api/test/member-clip-media.test.ts) |
| E5c-1 | [첫 데이터 검사](clip-contract.md) | [전송 전 거부](../apps/api/test/member-clip-media.test.ts) |
| E5c-2 | [스트리밍](clip-contract.md) | [첫 데이터 이후](../apps/api/test/member-clip-media.test.ts) |
