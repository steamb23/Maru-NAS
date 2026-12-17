---
paths:
  - "backend/internal/helper/**"
  - "backend/cmd/maru-helper/**"
  - "backend/internal/server/helper*.go"
  - "frontend/src/settings/HelperSection.tsx"
  - "frontend/src/shell/elevation*.ts*"
  - "installer/internal/setup/templates/maru-helper.*"
  - "installer/internal/setup/templates/maru-scan*"
---

# 권한 도우미

설계·위협 모델·연산 추가 절차는 `.claude/docs/helper.md`. 사용자 설명은 `docs/ko/helper.md`.

- 도우미는 root로 돈다. maru(클라이언트)가 보낸 사용자 이름·그룹·정책을 믿지 않는다. 믿는 것은 상대 uid(`SO_PEERCRED`), 자기가 발급한 티켓, 자기가 읽은 `/etc/passwd`·`/etc/group`·`/etc/login.defs`뿐이다
- 임의 명령·셸 실행 연산을 만들지 않는다. root 연산은 `proto.Actions[ScopeRoot]`의 타입 있는 연산으로만 더하고, 브라우저가 보낸 값이 exec 인자로 그대로 가지 않게 한다. 지금 root 연산은 `id`, `upgrade.apply`(대시보드에서 업그레이드의 적용 요청, 대상 커밋과 설정 이름·값만 받는다), `trash.prepare`(디스크 맨 위에 1777 `.Trash` 만들기, `/srv` 아래 마운트 지점만 받고 심볼릭 링크를 따라가지 않는다), `power.schedule`·`power.cancel`(systemd-logind에 다시 시작 예약·취소, 시각만 받고 종류는 늘 reboot), `tailscale.up`·`tailscale.down`·`tailscale.logout`·`tailscale.set`(정한 경로의 root 소유 tailscale CLI를 셸 없이 실행, `set`은 타입 있는 설정 14개만 받고 worker가 다시 검사, `.claude/docs/helper.md`의 "Tailscale"), `disk.scan`(디스크 용량 분석의 전체 스캔, 디스크와 그 안의 폴더만 받고 별도 스캔 서비스에 중계한다)이다. 웹 터미널은 도우미가 아니라 sshd를 거친다
- 웹 터미널의 임시 SSH 키(`ssh.authorize`·`ssh.revoke`, 사용자 범위)는 키 줄을 worker가 직접 만들고 공개 키(ed25519)만 받는다. 옵션·만료 시각을 maru가 정하게 하지 않는다(`.claude/docs/helper.md`의 "임시 SSH 키")
- root 부모(`daemon`)는 사용자 데이터를 읽거나 쓰지 않는다. 연산은 worker 자식 프로세스가 하고, 사용자 범위는 시작 전에 사용자 uid·gid·보조 그룹으로 강등한다. worker는 범위와 실제 uid가 맞는지 스스로 다시 확인한다
- 비밀번호 확인은 `unix_chkpwd`(`daemon.ChkPwd`)로만 한다. Go로 shadow를 직접 검증하지 않고, OMV의 webgui PAM 스택(`pam_faillock deny=3 unlock_time=0`)을 거치지 않는다. 실패 제한은 도우미의 `limiter`가 한다
- tailscale CLI의 stderr와 로그인 주소는 응답에 넣지 않는다. 설명이 필요하면 worker가 stderr의 `detail=` 줄로 넘겨 도우미 로그에만 남기고, `up`의 출력은 주소가 섞일 수 있어 설명으로도 넘기지 않는다
- 남의 파일을 읽는 권한은 스캔 서비스(`maru-scan@.service`, 임시 사용자, 읽기 전용)에만 둔다. 도우미 유닛에 `CAP_DAC_READ_SEARCH`·`CAP_DAC_OVERRIDE`를 더하지 않고, 스캔 서비스의 출력에 파일 내용을 넣지 않는다(`.claude/docs/helper.md`의 "디스크 스캔")
- 비밀번호·티켓은 로그·응답·테스트 픽스처에 남기지 않는다. 오류는 코드만 주고(`proto.Code*`) 세부는 도우미 로그에만 남긴다. 감사 로그는 root 연산과 쓰기 연산의 경로, 내려받기(`fs.read`)의 연산·결과만 남기고, 정보 읽기 연산(`daemon.quietActions`)은 남기지 않는다
- 복사(`fs.copy`)는 원본·대상 기준을 각각 `os.Root`로 열고 심볼릭 링크를 따라가지 않는다. 임시 이름에 다 복사한 뒤 이름을 바꾸고, 진행 응답(`partial`)을 쓰지 못하면(maru가 끊음) 임시 이름을 지우고 멈춘다(`.claude/docs/helper.md`의 "복사")
- 하위 폴더 검색(`fs.search`)은 `os.Root` 안에서 너비 우선으로 읽고 심볼릭 링크를 따라가지 않는다. 결과는 진행 응답으로만 보내고 `proto.MaxSearch`에서 멈춘다(`.claude/docs/helper.md`의 "하위 폴더 검색")
- 파일 탐색기 연산(`fs.names`, `fs.statmany`, `fs.info`)은 `os.Root` 안에서만 경로를 따라간다. 이름 인자는 `proto.ValidName`으로 검사하고, `faccessat`·`lgetxattr`처럼 마지막 구성 요소를 따라갈 수 있는 호출은 `Lstat`이 심볼릭 링크가 아니라고 한 항목에만 쓴다(`.claude/docs/helper.md`의 "파일 탐색기 연산")
- 도우미 실행 파일은 `CGO_ENABLED=0`으로 빌드한다(`Makefile`). maru 웹 코드(`internal/server`, `net/http` 서버 등)를 `cmd/maru-helper`에 import하지 않는다. `cmd/maru-helper`의 `TestNoWebDependencies`가 `go list -deps`로 검사한다
- `helperfake`는 테스트·`make dev-fake` 전용이다. 운영 바이너리(`cmd/maru`, `cmd/maru-helper`)에서 import하지 않는다. 프로세스 없이 worker를 돌리는 Spawner는 권한을 바꾸지 않으므로 운영 코드에 두지 않는다
- 유닛의 권한(`CapabilityBoundingSet`, `ReadWritePaths` 등)은 연산이 실제로 필요한 만큼만 둔다. 늘리면 설치기의 유닛 템플릿(`installer/internal/setup/templates/maru-helper.service.tmpl`)과 골든(`.claude/rules/installer.md`), `.claude/docs/helper.md`를 함께 고치고, 사용자에게 보이는 영향(쓸 수 있는 경로 등)이 바뀌면 `docs/ko/helper.md`도 고친다
- maru 쪽: 티켓은 `auth.Session.HelperTicket`에만 두고 응답에 넣지 않는다. 세션 삭제 훅이 폐기하므로 세션을 지우는 새 경로를 만들어도 따로 닫지 않는다. 2차 인증을 마친 대기는 `ClaimPending`으로 꺼낸다(`DeletePending`은 티켓을 폐기한다)
- 상승 API는 관리자 전용(`requireAdmin`)이다. root 권한이 필요한 화면은 `elevation_required`를 받으면 `requestElevation`(`shell/elevationDialog.tsx`)으로 상승한 뒤 다시 시도한다
- 보안 강화 정책(`security.elevation`)을 채우지 못한 세션의 상승은 도우미를 부르기 전에 403 `security_required`로 막는다. `ElevationForm`이 확인(`requestStepUp`) 뒤 같은 비밀번호로 다시 시도한다. 확인은 maru가 하고 도우미에 넣지 않는다(`.claude/rules/security.md`)

## 테스트

- root 없이 테스트한다. 데몬은 가짜 계정·`Verifier`·프로세스 없는 Spawner로, 실행 경로(`ExecSpawner`)는 테스트 실행 파일을 worker로 띄워(자기 uid, 보조 그룹 그대로) 확인한다(`daemon_test.go`의 `TestMain`)
  - 테스트는 자기 uid를 도우미의 클라이언트 uid로 쓰는데 도우미는 root 클라이언트를 거부한다. 그래서 root로 돌면(클라우드 세션) 도우미를 띄우는 테스트(`helperfake`, 데몬 `newEnv`)는 건너뛴다. 새 테스트 준비 함수도 같은 검사를 두고, 이 영역은 일반 사용자로 도는 CI와 로컬에서 확인한다
- `unix_chkpwd` 래퍼는 인자·stdin을 확인하는 가짜 스크립트로 시험한다. 실제 비밀번호를 쓰지 않는다
- worker 파일 연산은 임시 디렉터리와 합성 mountinfo로 시험한다(심볼릭 링크 탈출, FIFO, 기준 삭제 거부 포함)
- 서버 테스트는 `envOptions{helper: true}`(helperfake)로 로그인 티켓·2차 인증·상승 API를 시험한다
- 실제 설치에서의 확인(소켓 권한, 강등, 유닛 하드닝)은 사용자가 한다
