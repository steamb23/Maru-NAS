# 권한 도우미(maru-helper)

대시보드(`maru`)는 권한 없는 전용 사용자로 돌고 권한을 올릴 수 없다(`NoNewPrivileges=yes`). OMV RPC로 할 수 없는 일 중 로그인한 사용자 자신의 Linux 권한이 필요한 일(파일 탐색기의 파일 접근)과 root가 필요한 일(웹에서 가동 설정 바꾸기 등)은 root로 도는 별도 실행 파일 `maru-helper`가 맡는다. 사용자 대상 설명은 `docs/ko/helper.md`.

## 위협 모델

- 지키려는 것: 네트워크에 닿는 maru가 뚫려도 곧바로 root·모든 사용자 권한이 되지 않게 한다
- 도우미가 믿는 것은 세 가지뿐이다. maru가 보낸 사용자 이름·그룹·경로 정책은 믿지 않는다
  1. 소켓 상대의 uid(`SO_PEERCRED`)가 maru 서비스 사용자(`-client-user`)인지
  2. 자기가 비밀번호를 직접 확인하고 발급한 티켓인지
  3. 자기가 `/etc/passwd`·`/etc/group`·`/etc/login.defs`에서 직접 읽은 계정·그룹
- 남는 위험(`docs/ko/helper.md`의 "남는 위험"에도 적는다): maru가 뚫리면 그때 로그인한 사용자의 티켓을 쓸 수 있고, 그 뒤 입력되는 비밀번호를 가로챌 수 있다. root 연산은 상승한 티켓으로 5분 동안, 정해진 목록의 연산만 가능하다
- 대시보드에서 업그레이드(`upgrade.apply`, 아래 "대시보드에서 업그레이드")를 켜면 상승한 티켓으로 할 수 있는 일이 `id`에서 "설치된 저장소로 업그레이드"로 넓어진다. 업그레이드는 저장소에서 빌드한 코드를 root로 실행하므로 저장소 소유자 계정은 업그레이드로 root 코드를 실행할 수 있다(sudo로 `./install.sh`를 실행할 때와 같다). OMV 관리자는 원래 root와 같은 일을 할 수 있으므로 관리자에게 새로운 권한은 아니며, 끌 수 있는 선택 설정(`--no-web-upgrade`)이다
- 애드온 백엔드(설치기 `--addon-backends`)의 root 동기화(`maru-addons.service`, 설치기 복사본의 `--addon-sync`)는 도우미 밖의 별도 root 서비스다. maru가 쓴 원하는 상태를 믿지 않고 다시 검사하며, 고정 템플릿 인스턴스를 id로 켜고 끄고 그 백엔드 데이터를 지우는 일만 한다(패키지 파일을 읽거나 실행하지 않는다). 뚫린 maru가 이 경로로 할 수 있는 일은 상태 디렉터리에 둔 코드를 패키지 샌드박스(동적 uid, `maru.service`보다 엄격)에서 실행하는 것까지이고, 도우미 티켓과 root에는 닿지 않는다. 도우미 프로토콜·유닛은 바뀌지 않는다
- 디스크 휴지통 만들기(`trash.prepare`, 아래 "휴지통")는 상승한 티켓으로 `/srv` 아래 마운트 지점 맨 위에 1777(sticky) `.Trash` 폴더 하나만 만든다(경로는 받지 않고 디스크만 받는다). 그 디스크에서 모든 사용자가 자기 휴지통(`.Trash/<uid>`)을 만들 수 있게 되는 것뿐이고, sticky 비트 때문에 남의 휴지통 폴더는 지우거나 옮길 수 없다. OMV 관리자는 원래 root와 같은 일을 할 수 있으므로 새 권한은 아니다
- 전체 스캔(`disk.scan`, 아래 "디스크 스캔")은 상승한 티켓으로 디스크 전체의 이름·크기·시각·소유자를 읽게 한다. 파일 내용은 나가지 않는다. 남의 파일을 읽는 권한(`CAP_DAC_READ_SEARCH`)은 도우미가 아니라 읽기 전용 별도 서비스만 가지며 도우미 유닛에는 더하지 않는다. maru가 저장한 결과는 티켓 없이도 읽힌다(`disk-usage.md`의 "위협 모델")
- 다시 시작 예약(`power.schedule`·`power.cancel`, 아래 "다시 시작 예약")은 상승한 티켓으로 systemd-logind에 다시 시작을 예약하거나 예약된 종료를 취소하는 것뿐이다. 시각만 받고 종류는 늘 reboot이다. OMV 관리자는 원래 OMV RPC(`System.reboot`, `System.shutdown`)로 바로 끄고 켤 수 있으므로 새 권한은 아니다
- Tailscale 연산(`tailscale.up`·`down`·`logout`·`set`, 아래 "Tailscale")은 상승한 티켓으로 Tailscale 연결과 정한 설정 14개만 바꾼다. CLI 실행 파일은 worker가 정한 경로의 root 소유 파일만 쓰고 인자는 타입 있는 값으로 직접 만든다. 이 연산으로 할 수 있는 일 중 큰 것은 테일넷의 다른 기기가 이 NAS에 닿는 길(서브넷 공유, 출구 노드, Tailscale SSH)을 여는 것이다. 테일넷 접근 규칙이 허용한 사용자는 Tailscale SSH로 OMV의 SSH 설정과 상관없이 로그인할 수 있다. OMV 관리자는 원래 root와 같은 일을 할 수 있으므로 새 권한은 아니지만, 확인 화면이 경고한다. maru 서비스 사용자를 tailscaled의 운영자(`--operator`)로 두는 길은 쓰지 않는다(maru가 뚫리면 도우미 없이 바꿀 수 있게 된다)
- 웹 터미널의 임시 SSH 키(`ssh.authorize`)는 새 권한이 아니다. 티켓을 가진 쪽은 원래 `fs.write`로 사용자 홈의 `~/.ssh/authorized_keys`를 쓸 수 있다. 그래도 키 줄은 worker가 직접 만들고(옵션을 maru가 정할 수 없다) ed25519 공개 키만 받는다
- OMV 관리자는 원래 OMV RPC로 root와 같은 일을 할 수 있으므로 "OMV 관리자 + 상승 그룹 + 비밀번호 재확인"은 새 권한이 아니라 더 보수적인 겹침이다
- 2차 인증은 도우미가 직접 확인하지 않는다. maru가 인증을 마친 뒤에만 대기 티켓을 활성화한다(maru가 정상일 때 2차 인증을 건너뛸 수 없다)
  - 보안 강화 모드(패스키·TOTP·복구 코드, `.claude/rules/security.md`)도 maru가 확인하고 도우미에 넣지 않는다. maru는 정책을 채우지 못한 세션의 상승을 도우미를 부르기 전에 막을 뿐이다. 로드맵의 패스키 로그인은 브라우저가 푼 비밀번호로 지금과 같이 `session.open`을 부르므로 도우미는 바뀌지 않는다(`.claude/docs/roadmap.md`)

## 구성

```
브라우저 ─HTTP→ maru(일반 사용자) ─Unix 소켓→ maru-helper(root, 소켓 활성화)
                                                  └ exec 자신 `worker` (사용자 uid·gid·보조 그룹, 또는 root)
```

| 패키지 | 역할 |
|---|---|
| `internal/helper/proto` | 프레임 프로토콜, 요청·응답·결과 타입, 오류 코드, 범위별 연산 목록(`Actions`) |
| `internal/helper/daemon` | root 부모: 소켓 활성화, 상대 uid 확인, 티켓, 실패 제한, 계정·상승 정책, worker 실행, 감사 로그, 유휴 종료 |
| `internal/helper/worker` | 자식 프로세스의 연산 구현(`id`, `fs.*`, `ssh.*`, `upgrade.apply`, `trash.prepare`, `power.*`, `tailscale.*`, `disk.scan`). 연결을 fd 3으로 받아 응답·본문을 직접 주고받는다 |
| `internal/helper/scan` | `ncdu` 실행과 대상 검사, 전체 스캔 서비스(`maru-helper scan`). 아래 "디스크 스캔" |
| `internal/helper/client` | maru 쪽 클라이언트 |
| `internal/helper/tailscalecli` | tailscale CLI 찾기(정한 경로, root 소유 확인)와 실행(빈 환경 변수, 시간 제한, 출력 상한). maru의 읽기와 worker가 함께 쓰고 표준 라이브러리만 쓴다 |
| `internal/helper/helperfake` | 테스트·`make dev-fake`용 가짜 도우미(진짜 데몬 + 가짜 계정·비밀번호 + 프로세스 없는 worker) |
| `cmd/maru-helper` | 실행 파일(`CGO_ENABLED=0`). maru 웹 코드는 링크되지 않는다 |

## 프로토콜

- 연결 하나에 요청 하나. 프레임 = 4바이트 big-endian 길이 + JSON 머리, 그 뒤 머리의 `size`만큼 원시 본문. 요청 머리는 64KiB, 응답 머리는 8MiB(목록)까지다. 부모는 버퍼링 없이 머리만 읽고 본문은 worker가 읽는다
  - 응답 머리에 `partial`이 있으면 마지막이 아닌 진행 응답이고 뒤에 응답이 더 온다(`fs.copy`, `fs.search`)
- 요청 머리는 모르는 필드를 거부한다. 비밀번호와 티켓이 들어 있으므로 요청을 로그에 남기지 않는다
- 티켓 관리: `session.open`(사용자, 비밀번호, pending), `session.activate`, `session.close`, `session.reset`, `session.status`, `session.elevate`(비밀번호), `session.drop`
- 연산: `run`(티켓, 범위 `user`|`root`, 연산, 인자, `size`). 연산 목록은 `proto.Actions`
  - 사용자 범위: `id`(티켓 사용자의 홈 `home`도 준다), `fs.list`, `fs.stat`, `fs.read`(offset·length, 응답 뒤 스트림), `fs.write`(요청 뒤 스트림, 같은 폴더 임시 파일에 받은 뒤 이름 바꾸기), `fs.mkdir`, `fs.rename`, `fs.remove`(`recursive`), 파일 탐색기의 `fs.names`·`fs.statmany`·`fs.info`(아래 "파일 탐색기 연산"), `ssh.authorize`·`ssh.revoke`(웹 터미널의 임시 SSH 키, 아래 "임시 SSH 키"), 휴지통의 `fs.trash`·`fs.trashdirs`·`fs.trashlist`·`fs.trashrestore`·`fs.trashpurge`·`fs.trashempty`(아래 "휴지통"), 복사의 `fs.copy`(아래 "복사"), 하위 폴더 검색의 `fs.search`(아래 "하위 폴더 검색"), 디스크 용량 분석의 `fs.scan`(아래 "디스크 스캔")
  - root 범위: `id`, `upgrade.apply`(대시보드에서 업그레이드의 적용 요청, 아래 "대시보드에서 업그레이드"), `trash.prepare`(디스크 맨 위의 공유 휴지통 `.Trash` 만들기, 아래 "휴지통"), `power.schedule`·`power.cancel`(다시 시작 예약·취소, 아래 "다시 시작 예약"), `tailscale.up`·`tailscale.down`·`tailscale.logout`·`tailscale.set`(Tailscale 연결과 설정, 아래 "Tailscale"), `disk.scan`(디스크 전체 스캔, 아래 "디스크 스캔")
- 오류는 코드만 준다(`proto.Code*`). 경로·사용자 이름 같은 세부는 도우미 로그에만 남긴다. maru는 코드를 HTTP 오류 코드(`api.Err*`)로 바꾼다

## 티켓과 상승

- 티켓: 256비트 난수, 도우미 메모리에 SHA-256 키로만 보관. 유휴 24시간, 최대 1000개. 상태 확인(`session.status`)도 사용으로 치므로 실제 수명은 maru 세션이 정한다(세션이 끝나면 삭제 훅이 닫는다). 유휴 기한은 maru가 닫지 못한 티켓의 상한이다. 사용할 때마다 계정이 그대로인지(같은 uid, 정책 통과) 다시 확인하고 아니면 폐기한다. 도우미가 다시 시작하면 모두 사라진다
- 발급 조건(OMV `UserMgmt.authUser`와 같다): 비밀번호(`unix_chkpwd <user> nonull` + `chkexpiry`), uid 0 아님, `openmediavault-admin`이거나 `UID_MIN..UID_MAX` 안
- maru는 OMV 로그인에 성공하면 같은 비밀번호로 `open`한다(5초 제한, 실패해도 로그인은 진행하고 도우미 기능만 없다). 2차 인증이면 `pending` 티켓을 `auth.Pending`에 두고 인증을 마치면 `activate`해 세션으로 옮긴다(`Store.ClaimPending`). 세션이 어떻게 끝나든 `auth.Store`의 삭제 훅(`OnRemove`, `OnRemovePending`)이 `close`한다. maru가 시작할 때 `reset`으로 이전 실행의 티켓을 지운다
- 상승: `openmediavault-admin`과 상승 그룹(`-elevate-group`, 기본 `sudo`)에 모두 속한 사용자가 비밀번호를 다시 확인하면 그 티켓에 5분. 절대 시간이고 연산마다 늘리지 않는다. root 연산마다 그룹을 다시 읽어 빠졌으면 상승을 거둔다
- 실패 제한(도우미 자체): 사용자별 5분 안 3번 실패부터 30초에서 두 배씩 최대 15분, 사용자별 동시 확인 1개, 전체 4개, 실패 응답 전 1초. 확인 자체를 못 한 시도(`unix_chkpwd` 실행 실패)는 실패로 세지 않는다(도구가 고장 났을 때 정상 사용자가 잠기지 않게). 상승할 수 없는 계정은 비밀번호를 확인하기 전에 거절한다. `unix_chkpwd`는 `pam_faillock`을 거치지 않는다(OMV의 webgui PAM은 `deny=3 unlock_time=0`이라 그 길로 확인하면 계정이 영구히 잠길 수 있다)
- Go로 shadow 해시를 직접 검증하지 않는다(stdlib에 crypt/yescrypt가 없다). `sudo -S`로 확인하는 방식은 setuid 실행이 필요해 도우미의 `NoNewPrivileges`를 꺼야 하고 sudoers에 없는 OMV 관리자(내장 admin)는 확인할 수 없어 쓰지 않았다

## worker

- 부모(root)는 머리를 읽고 티켓·범위·연산 허용·상승을 확인한 뒤, `/proc/self/exe worker`를 `SysProcAttr{Credential, Setsid, Pdeathsig: SIGKILL}`, 빈 환경 변수, cwd `/`로 실행한다. 작업(`worker.Job`: 범위, 연산, 인자, 본문 크기, 사용자 이름·홈)은 stdin, 연결은 `ExtraFiles`(fd 3)로 넘긴다. 부모는 사용자 데이터를 읽거나 쓰지 않는다
- 사용자 범위는 사용자 uid·기본 gid·보조 그룹(`os/user`, 로컬 파일)으로 강등한다. root 범위도 도우미의 보조 그룹은 넘기지 않는다. worker는 시작할 때 범위와 실제 uid가 맞는지 다시 확인한다(사용자 범위가 root로 돌면 거절)
- 결과 코드는 종료 코드(0 성공, 2 연산 실패 + stderr `code=<코드>`, 그 밖은 실행 오류)로 부모에 알려 감사 로그에 쓴다
- 감사 로그(journal)는 비밀번호 확인 결과, 모든 root 연산, 쓰기 연산의 경로, 내려받기(`fs.read`)의 연산·결과를 남긴다. 정보 읽기 연산(`fs.list`, `fs.stat`, `fs.names`, `fs.statmany`, `fs.info`, `fs.trashdirs`, `fs.trashlist`, `fs.search`, `daemon.quietActions`)은 파일 탐색기가 폴더를 열고 스크롤하고 찾을 때마다 부르므로 남기지 않는다. 미리보기 창의 내용도 `fs.read`라 남는다(동영상은 탐색할 때마다 범위 요청 하나씩). 휴지통 쓰기 연산은 휴지통 디렉터리와 이름(`trash=`, `name=`, 되돌리기는 `to=`, SMB 휴지통을 함께 비우면 찾을 폴더 수 `recycle=`)을, `trash.prepare`는 디스크(`disk=`)를, `power.schedule`은 시각(`at=`, UTC)을, `tailscale.set`은 바꾼 설정 이름과 값(서브넷 경로는 수만, 받은 값 그대로라 `%q`)을, `fs.copy`는 원본 폴더·이름 수·대상 폴더(`dir=`, `names=`, `to=`, 이름은 남기지 않는다)를 남긴다
- 시간 제한: 목록·정보 30초(부모), 삭제(`fs.remove`, `fs.trashpurge`, `fs.trashempty`) 10분(큰 폴더를 통째로 지우면 30초를 넘을 수 있다. 넘으면 worker를 끝내므로 일부만 지운 채 남고, 다시 지우면 이어서 지운다), 스트림과 복사(`fs.copy`) 6시간(부모) + 60초 무진행(worker의 연결 마감 시각), 하위 폴더 검색(`fs.search`) 30분, 디스크 스캔(`fs.scan`, `disk.scan`) 6시간, `tailscale.*` 1분. 클라이언트는 각각 조금 더 기다린다(복사·검색은 진행 응답 사이 2분)
- 동시 실행: 전체 16개, 사용자당 4개. 연결은 동시 64개

## 파일 연산의 경로 정책

- 경로는 절대·정리된 경로(`path.Clean`과 같음), NUL 없음, 4096바이트 이하
- 기준 디렉터리 = 사용자 홈(`/`가 아닐 때) + `/srv` 아래 마운트 지점(`/proc/self/mountinfo`). `/srv` 자체와 그 안의 루트 파일시스템 디렉터리(`/srv/salt`, `/srv/pillar`)는 기준이 아니다. 가장 긴 기준을 골라 `os.OpenRoot`로 가두므로 `..`·심볼릭 링크로 기준 밖에 나갈 수 없다(`outside_roots`)
- 실제로 열 수 있는지는 커널이 사용자 권한(소유권·ACL)으로 정한다. 기준 정책은 maru가 뚫렸을 때 닿는 범위를 줄이는 겹침이다
- 공유 폴더 단위로 보이는 일은 maru의 파일 API(파일 탐색기)가 한다. OMV의 공유 폴더 RPC(`ShareMgmt.*`)는 모두 관리자 전용이라 일반 사용자 세션으로는 목록을 받을 수 없으므로, 관리자 세션이 받은 목록을 전역 설정(`site.json`)에 스냅숏으로 둔다. 스냅숏은 처음 보이는 폴더의 이름표일 뿐이고 도우미는 믿지 않는다(범위는 위 기준이 정한다). OMV 공유 폴더 권한(Privileges)은 도우미가 따르지 않는다. 관리자가 "OMV 공유 폴더 권한 따르기"를 켜면 maru의 파일 API가 숨기기·읽기 전용을 더한다(`.claude/rules/files.md`의 "공유 폴더 권한 따르기"). 도우미의 범위는 그대로이므로 maru가 뚫리면 지켜 주지 않는다(파일 시스템 권한·ACL은 그대로 지킨다)
- 루트 파일시스템의 공유 폴더(openmediavault-sharerootfs, 예: `/kvm`)는 기준 밖이다. 파일 탐색기에서 열려면 root가 정하는 추가 기준 경로 설정을 도우미에 더한다. maru가 보낸 경로는 믿지 않으므로 도우미 쪽 설정이어야 하고, 설치기가 묻고(설정 레지스트리에 설정 하나로 더한다) 유닛 템플릿의 `ReadWritePaths`에도 더한다(`ProtectSystem=strict`라 없으면 읽기 전용이다). `/`는 받지 않는다. mergerfs 풀(`/srv/mergerfs/<이름>`)은 이미 기준 안이다
- 기준 디렉터리 자체는 지우거나 옮기거나 덮어쓸 수 없다. 이름 바꾸기는 같은 기준 안에서만 하고(다른 기준이거나, 같은 기준 안이라도 다른 파일시스템이라 `EXDEV`면 `cross_device`) 대상이 있으면 `exists`다. 공유 폴더는 기준이 아니므로 공유 폴더 자신을 지우거나 옮기지 않게 하는 일은 maru의 파일 API가 한다(`.claude/rules/files.md`의 `root_folder`)
- 읽기는 일반 파일만(`O_NONBLOCK`으로 열어 FIFO에서 멈추지 않음). `fs.list`는 1만 개까지(`truncated`). umask는 0002(OMV Samba의 create mask 0664 / directory mask 0775)
- `os.Root`는 중간 폴더를 읽기(`O_RDONLY|O_DIRECTORY`)로 열며 따라가므로, 경로 중간에 들어가기(x)만 되고 목록(r)은 볼 수 없는 폴더가 있으면 그 아래는 다룰 수 없다(`permission_denied`). 파일 탐색기는 목록을 볼 수 있는 폴더 안만 연다
- 덮어쓰기는 새 inode로 바꾸므로 소유자는 올린 사용자가 되고 ACL은 폴더의 기본 ACL을 따른다. rwx 권한 비트는 되도록 유지하고(소유자일 때만 바뀐다) setuid·setgid·sticky는 옮기지 않는다. 덮어쓰지 않을 때는 하드 링크로 같은 이름이 없는지 원자적으로 확인하고, 하드 링크를 못 쓰는 파일시스템이면 다시 확인한 뒤 이름을 바꾼다
- 올리기가 실패하면 worker가 임시 파일(`.maru-upload-<난수>.part`)을 지운다. 시간 초과로 worker가 강제 종료되면(SIGKILL) 지우지 못하고 남는다. 이 접두사의 이름으로는 올릴 수 없다

## 파일 탐색기 연산(fs.names, fs.statmany, fs.info)

1만 개가 넘는 폴더도 다루기 위해 이름을 먼저 읽고, 정보는 보이는 범위만 읽는다(`.claude/docs/roadmap.md`의 파일 탐색기). 정렬·캐시·보이는 범위 계산은 maru(`internal/files`)가 한다.

- `fs.names`(`{path}`): 이름과 종류만 읽는다. `os.Root`로 연 폴더의 `ReadDir`는 `d_type`을 알아도 항목마다 `lstatat`을 하므로(Go `os/file_unix.go`의 `newUnixDirent`) getdents(`syscall.ReadDirent`)를 직접 읽고 `linux_dirent64`를 파싱한다(`parseDirents`). `.`·`..`·`d_ino` 0은 뺀다
  - 결과 머리는 `NamesResult{count, truncated, dirModTimeNs, writable}`이고 이름 목록은 머리 뒤 본문(항목마다 종류 1바이트 `d`/`f`/`l`/`o`/`?` + 이름 + NUL, `proto.AppendName`·`ParseNames`)이다. 응답 머리(8MiB)에 넣지 않는다
  - 상한은 `proto.MaxNames`(30만 개)와 본문 `MaxNamesBytes`(32MiB)이고 넘으면 그 앞까지(디렉터리 순서)와 `truncated`다
  - 종류를 주지 않는 파일시스템(`DT_UNKNOWN`)의 항목만 `Lstat`하고, 15초(`unknownTypeBudget`)가 지나면 나머지는 `?`로 둔다(연산 시간 제한 30초 안에 끝나게). 읽는 사이 지워진 항목은 뺀다
  - `dirModTimeNs`는 폴더 자신의 수정 시각(나노초, 항목이 더해지거나 빠지면 바뀐다), `writable`은 그 폴더에 `faccessat(W_OK|X_OK)`다
- `fs.statmany`(`{dir, names[]}`): 한 폴더 바로 안의 이름 `proto.MaxStatMany`(512)개까지 `Lstat`한다. 이름은 `proto.ValidName`(빈 이름·`.`·`..`·`/`·NUL·255바이트 초과 거부)으로 검사하므로 그 폴더 밖을 가리킬 수 없다. 폴더를 `OpenRoot`로 한 번 열어 이름마다 경로를 다시 따라가지 않는다. 읽지 못한 항목은 그 항목만 `code`(지워졌으면 `not_found`)이고, 폴더(심볼릭 링크 아님)는 `O_PATH`로 연 폴더 fd 기준 `faccessat(R_OK|X_OK)`이 실패하면 `locked`다. 심볼릭 링크 대상은 기준 Root로 따라간다(`fillLink`)
- `fs.info`(`{path}`): `Entry`와 uid·gid, `/etc/passwd`·`/etc/group`에서 찾은 소유자·그룹 이름(없으면 빈 값), ACL 유무(`acl`), 내 권한(`access{read, write}`, 폴더는 R|X·W|X). 부모 폴더를 `O_PATH|O_DIRECTORY`로 열고 그 fd 기준으로 `faccessat`, `/proc/self/fd/<fd>/<이름>`에 `lgetxattr`(`system.posix_acl_access`·`posix_acl_default`, stdlib에 래퍼가 없어 `SYS_LGETXATTR`를 직접 부름)을 한다. 확인하지 못하면 `acl`을 비운다
  - **심볼릭 링크는 권한·ACL을 보지 않는다.** `faccessat`은 마지막 구성 요소를 따라가고(`AT_SYMLINK_NOFOLLOW`는 faccessat2가 필요하다) 기준 밖 대상의 정보가 샐 수 있기 때문이다. `fs.statmany`의 `locked`도 `Lstat`이 폴더라고 한 항목만 본다(그 사이 링크로 바뀌는 경쟁은 참·거짓 하나만 새므로 받아들인다)
- 쓰는 시스템 호출(`getdents64`, `faccessat`, `newfstatat`, `lgetxattr`)은 유닛의 `SystemCallFilter=@system-service`(`@file-system` 포함)에 들어 있어 유닛은 바꾸지 않았다
- 셋 다 일반 연산(30초)이고 감사 로그에 남기지 않는다. maru 쪽은 `client.Client.Names`(머리 뒤 본문을 읽는 별도 연결)·`StatMany`·`Info`

## 휴지통(fs.trash 등, trash.prepare)

FreeDesktop 휴지통 규격을 trash-cli의 `trash-put`과 같은 곳·형식으로 쓴다. 그래서 서버의 `trash-list`·`trash-restore`·`trash-empty`가 같은 휴지통을 다룬다. 구현은 `worker/trash.go`.

- **넣을 곳**(`fs.trash`, `chooseTrash`): 홈 기준 안의 항목은 홈과 같은 파일시스템(`st_dev`)이면 홈 휴지통(`~/.local/share/Trash`, 없으면 0700으로 만든다). 그 밖은 그 항목이 든 가장 깊은 마운트 지점(topdir, 모든 마운트에서 찾는다)의 `.Trash/<uid>`(`.Trash`가 심볼릭 링크가 아닌 sticky 폴더이고 `<uid>`가 사용자 소유일 때, 없으면 0700으로 만든다), 아니면 topdir의 `.Trash-<uid>`(없으면 0700으로 만든다)다. 둘 다 안 되면 `no_trash`
  - `/srv` 아래 디스크의 항목은 홈과 같은 파일시스템이어도 디스크 휴지통을 쓴다. 기준 디렉터리마다 `os.Root`로 가두므로 기준 사이로는 옮기지 않기 때문이다(`trash-put`과 다른 점)
  - 다른 디스크로 복사하지 않고 같은 `os.Root` 안에서 이름만 바꾼다. 휴지통 자신이나 그것을 품은 폴더, 기준 디렉터리 자신은 넣지 않는다
- **이름과 trashinfo**: `info/<이름>.trashinfo`를 `O_EXCL`로 먼저 만들어 이름을 정하고(겹치거나 `files/<이름>`이 있으면 `_1`, `_2` … 1000까지), 그 이름으로 항목을 옮긴다. 옮기지 못하면 trashinfo를 지운다. 내용은 `[Trash Info]` / `Path=` / `DeletionDate=`이고, `Path`는 비예약 문자(`A-Za-z0-9-_.~`)와 `/`만 두고 나머지 바이트를 `%XX`로 쓴다(홈 휴지통은 절대 경로, 디스크 휴지통은 topdir 기준 상대 경로). `DeletionDate`는 시간대 없는 지역 시각(`2006-01-02T15:04:05`)이다(규격에 시간대가 없어, 다른 시간대에서 쓴 항목은 읽을 때 그만큼 어긋난다). 형식은 테스트가 바이트 단위로 확인한다
- **찾기**: `fs.trashlist`와 휴지통을 가리키는 연산은 사용자의 휴지통 디렉터리(홈 휴지통, 기준 안 마운트 지점마다 `.Trash/<uid>`와 `.Trash-<uid>`, 심볼릭 링크가 아니고 사용자 소유인 것)를 worker가 직접 찾는다. maru가 보낸 휴지통 경로는 그 목록과 같을 때만 받는다(`findTrashDir`)
  - `fs.trashlist`: trashinfo와 `files/` 항목이 짝을 이룬 것만 담는다. 지운 시각이 늦은 것부터, 1만 개·결과 약 6MiB까지(`truncated`). 이름·원래 경로가 UTF-8이 아니면 `badName`이다
  - `fs.trashdirs`: 기준 디렉터리마다 휴지통 종류(`home`, `shared`, `own`, `none`)와 공유 `.Trash` 유무, 모든 휴지통의 trashinfo 수(`items`, 이름만 센다)다. 만들지 않고 보기만 한다(`own`은 `.Trash-<uid>`가 있거나 맨 위에 쓸 수 있을 때). `shared`는 `.Trash`만 보고 정하므로, 넣을 때 `.Trash/<uid>`가 남의 것이면 `.Trash-<uid>`로 간다
- **되돌리기**(`fs.trashrestore`): 받은 경로(`to`)로만 되돌린다. 원래 경로를 maru가 보이는 폴더로 먼저 거르게 하기 위해서다(maru가 목록의 원래 경로나 새 이름을 보낸다). `to`는 휴지통과 같은 기준이어야 하고(아니면 `cross_device`), 있으면 `exists`, 폴더가 없으면 만든다(`trash-restore`와 같다). 옮긴 뒤 trashinfo를 지운다
- **영구 삭제·비우기**(`fs.trashpurge`, `fs.trashempty`): `files/<이름>`(`RemoveAll`, 링크는 따라가지 않는다)을 지운 뒤 trashinfo를 지운다. 비우기는 모든 휴지통의 `files`·`info` 안을 지우고 휴지통 폴더는 둔다. 시간 제한은 삭제와 같이 10분이다
- **디스크 휴지통 만들기**(`trash.prepare`, root 범위): OMV 데이터 디스크 맨 위는 보통 root 소유라 사용자가 `.Trash-<uid>`를 만들 수 없다. 관리자가 설정 앱에서 상승한 뒤 부르면 그 디스크 맨 위에 `.Trash`를 만들고 1777로 둔다
  - 디스크는 `/srv` 아래 마운트 지점(도우미의 기준, 사용자 홈 제외)만 받는다. worker에는 `CAP_DAC_OVERRIDE`·`CAP_FOWNER`가 없어 root도 소유자로서만 할 수 있다(맨 위가 root 소유가 아니면 `permission_denied`)
  - 맨 위에 사용자가 쓸 수 있는 디스크에서는 사용자가 `.Trash`를 미리 심볼릭 링크로 둘 수 있으므로, `Lstat`으로 심볼릭 링크·폴더가 아닌 것을 거절하고(`not_dir`), `O_NOFOLLOW|O_DIRECTORY`로 연 fd가 root 소유 폴더인지 다시 확인한 뒤 그 fd에 `fchmod`한다. 이미 있으면 권한만 고친다
  - 유닛 권한은 바꾸지 않았다(`/srv`는 이미 `ReadWritePaths`이고 새 capability가 필요 없다)
- maru 쪽은 `client.Client`의 `Trash`, `TrashDirs`, `TrashList`, `TrashRestore`, `TrashPurge`, `TrashEmpty`, `TrashPrepare`

### SMB 휴지통

OMV가 SMB 공유에 "휴지통"을 켜면 Samba vfs_recycle이 SMB로 지운 파일을 공유 폴더 안 `.recycle/%U`로 옮긴다(OMV 기본값: keeptree, versions의 `Copy #N of <이름>`, touch로 접근 시각을 지운 시각으로, directory_mode 0777·subdir_mode 0700). 같은 휴지통 연산이 이것도 다룬다. 넣기(`fs.trash`)는 하지 않는다. 구현은 `worker/recycle.go`.

- **찾기**: 공유 폴더는 마운트 지점이 아니라 worker가 찾을 수 없으므로, `fs.trashdirs`·`fs.trashlist`·`fs.trashempty`는 인자 `recycle`(`proto.RecycleParams`, 1024개까지, 없으면 SMB 휴지통을 보지 않음)로 찾을 폴더를 받는다. 기준 안의 폴더만 보고(아니면 건너뜀), 그 아래 `.recycle`(심볼릭 링크가 아닌 폴더) 안의 심볼릭 링크가 아니고 사용자 소유인 폴더가 사용자의 휴지통이다. `%U`는 SMB 세션 이름이라 계정 이름과 대소문자가 다를 수 있어 이름이 아니라 소유자로 찾는다. 소유자는 chown 없이 바꿀 수 없으므로 `.recycle`이 0777이어도 남이 내 휴지통을 만들 수 없다(내 휴지통 안에 항목을 넣을 수는 있으나 모두 내 권한으로 다루므로 새 권한은 아니다)
- `fs.trashrestore`·`fs.trashpurge`는 `trash`가 `<폴더>/.recycle/<이름>`이면 같은 검사로 확인한다(maru가 폴더를 보내지 않아도 된다). 이름은 휴지통 안의 상대 경로(`proto.ValidRelName`: 구성 요소마다 `ValidName`)이고 폴더는 항목이 아니다(`bad_request`)
- **목록**: 휴지통 안을 `os.Root`로 깊이 우선으로 읽고(링크는 따라가지 않음) 폴더가 아닌 것을 항목(`smb`)으로 담는다. 원래 경로는 휴지통을 품은 폴더 + 상대 경로(`Copy #N of ` 접두사를 뗌), 지운 시각은 접근 시각이다. 읽는 디렉터리 항목은 `MaxRecycleVisit`(20만)까지이고 결과 상한은 FreeDesktop 휴지통과 함께 센다. `fs.trashdirs`의 `items`에도 더한다. 개수는 파일 정보를 읽지 않고 디렉터리 항목의 종류로 세며, SMB 휴지통을 찾지 못해도 볼륨 응답은 돌려준다(OMV의 정리 기간이 0이면 휴지통이 끝없이 커질 수 있다)
- **되돌리기·영구 삭제**: 이름을 바꾸거나(`to`는 같은 기준 안) 지운 뒤 비게 된 휴지통 안 폴더를 휴지통 폴더 바로 아래까지 지운다(OMV의 정리 cron도 빈 폴더를 지운다). **비우기**는 휴지통 폴더 안을 모두 지우고 폴더는 둔다
- 감사 로그: 되돌리기·영구 삭제는 다른 휴지통과 같고(`trash=`, `name=`, `to=`), 비우기는 찾을 폴더 수(`recycle=`)만 남긴다

## 복사(fs.copy)

파일 탐색기에서 다른 디스크로 끌어 놓을 때 쓴다(같은 디스크는 `fs.rename`으로 옮긴다). 구현은 `worker/copy.go`.

- 인자: 원본 폴더 `dir`, 그 바로 안의 이름 `names`(512개까지, `proto.ValidName`), 대상 폴더 `to`. 둘 다 기준 안이어야 하고 기준이 달라도 된다(원본·대상 기준을 각각 `os.Root`로 연다). `to`가 복사할 폴더 자신이거나 그 안이면 `bad_request`다. 인자 JSON은 요청 머리 안에 들어가야 한다(`proto.MaxCopyParams`, maru가 먼저 거른다)
- 먼저 복사할 파일 수·크기를 세며(`scanning`), 시작하기 전의 실패(인자, 범위, 폴더가 아님)만 오류 응답이다. 그 뒤로는 0.25초마다 진행 응답(`partial`, 파일 수·바이트·전체·지금 항목의 `dir` 안 상대 경로)을 보내고, 마지막 응답에 결과(복사한 이름, 이름마다의 실패 코드, 건너뛴 특수 파일 수)를 담는다. 세다가 읽지 못한 폴더가 있으면 그 항목 전체가 실패다. 공간이 없거나(`no_space`) 읽기 전용이면 남은 이름도 같은 코드로 실패한다
- 항목마다 대상 폴더의 임시 이름(`.maru-upload-<임의>.part`, 올리기와 같은 접두사)에 다 복사한 뒤 이름을 바꾼다. 파일은 하드 링크로 같은 이름이 생기지 않았는지 원자적으로 확인하고(`commit`), 폴더·링크는 바로 앞에서 다시 확인한다. 같은 이름이 있으면 `exists`이고 덮어쓰지 않는다. 실패하면 임시 이름을 지운다
- 심볼릭 링크는 따라가지 않고 링크를 새로 만든다(대상 문자열 그대로). FIFO·소켓·장치는 맨 위 항목이면 `not_regular`, 폴더 안이면 건너뛰고 센다. 파일 내용은 32MiB씩 `io.CopyN`(가능하면 `copy_file_range`)으로 복사해 큰 파일에서도 진행 응답을 보낸다
- 권한 비트·소유자·ACL·확장 속성은 복사하지 않는다. 올리기처럼 파일은 0666(원본에 실행 비트가 있으면 0777), 폴더는 0777에서 umask(0002)와 대상 폴더의 기본 ACL·setgid를 따른다. 수정 시각은 파일·폴더 모두 원본을 따른다
- 받는 쪽이 연결을 끊으면 다음 진행 응답을 쓰지 못해 멈추고, 하던 항목의 임시 이름을 지운다. 이미 다 복사한 항목은 남는다. worker가 시간 제한으로 끝나면 임시 이름이 남을 수 있다(점으로 시작해 SMB 등에서는 숨겨지지만 파일 탐색기 목록에는 보인다)
- maru 쪽은 `client.Client.Copy`(진행 응답을 콜백으로 넘기고 마지막 응답을 결과로 돌려준다)

## 하위 폴더 검색(fs.search)

파일 탐색기의 "하위 폴더까지 찾기"에 쓴다. 구현은 `worker/search.go`.

- 인자: 폴더 `path`, 찾기어 `query`(UTF-8, 1~255바이트), `limit`(0이면 `proto.MaxSearch` 2000, 그보다 크면 `bad_request`). 폴더는 기준 안이어야 하고 폴더가 아니면 `not_dir`이다. 시작하기 전의 실패만 오류 응답이다
- 그 폴더를 `os.Root`로 열고 너비 우선으로 내려가며 `fs.names`처럼 getdents로 이름과 종류만 읽는다(`readNames`, 종류를 주지 않는 파일시스템은 폴더마다 1초까지 `Lstat`). 이름을 소문자로 바꿔 찾기어가 들어 있으면 찾은 항목이다(지금 폴더 찾기와 같은 규칙). 심볼릭 링크는 찾지만 따라가지 않고, 읽지 못한 폴더는 건너뛰어 센다(`skipped`)
- 찾은 항목은 0.25초마다 또는 256개마다 진행 응답(`partial`, 새로 찾은 항목의 `path` 안 상대 경로·종류, 읽은 폴더 수)으로 보내고, 마지막 응답에 결과(읽은·건너뛴 폴더 수, 상한에 닿았으면 `truncated`)를 담는다. 이름(또는 그 위 경로)이 UTF-8이 아니면 찾은 항목에 넣지 않는다
- 받는 쪽이 연결을 끊으면 다음 진행 응답을 쓰지 못해 멈춘다. 읽기만 하므로 남는 것은 없다
- maru 쪽은 `client.Client.Search`(진행 응답을 콜백으로 넘기고 마지막 응답을 결과로 돌려준다)

## 임시 SSH 키(ssh.authorize, ssh.revoke)

- 웹 터미널(`internal/terminal`)이 공개 키만 받는 sshd에도 비밀번호를 다시 묻지 않고 접속하려고 쓴다. maru가 메모리에서 만든 ed25519 키의 공개 키를 넘기면, 사용자 범위 worker가 `<홈>/.ssh/authorized_keys`에 `restrict,pty,from="127.0.0.1,::1",expiry-time="<UTC+2분>Z" ssh-ed25519 <키> maru-ephemeral` 줄을 넣는다. maru는 인증이 끝나면 성공·실패와 관계없이 `ssh.revoke`로 지운다
- 공개 키는 와이어 형식(`proto.ParseSSHPublicKey`)으로 직접 확인한다(도우미에 x/crypto를 링크하지 않는다). 주석·옵션·다른 키 종류는 받지 않는다
- 다른 줄은 바이트 그대로 두고, 이 주석과 옵션 접두사를 가진 줄만 고친다. 만료됐거나 만료 시각을 읽을 수 없는 maru 줄은 다음 연산이 지운다(시작 시 정리 없음)
- 홈은 `os.OpenRoot`로 가둔다. 홈이 `/`이거나 없으면 `no_home`, 홈이 다른 사용자에게 쓰기를 허용하거나 남의 소유면 sshd(`StrictModes`)가 키를 무시하므로 `ssh_strict_modes`로 거절하고 고치지 않는다. `~/.ssh`(없으면 0700으로 만듦)와 파일은 사용자 소유일 때 그룹·다른 사용자 쓰기만 뺀다(worker umask가 0002라 직접 정한다). `authorized_keys`가 심볼릭 링크 등 일반 파일이 아니면 `not_regular`
- 같은 폴더 임시 파일(`.maru-keys-*`)에 쓰고 이름을 바꾸며, 동시에 고쳐 쓰지 않게 `~/.ssh` 디렉터리 fd에 `flock`을 건다
- 감사 로그에는 공개 키 대신 SHA256 지문(`key=SHA256:...`)을 남긴다. sshd 로그의 `Accepted publickey ... SHA256:...`와 맞춰 볼 수 있다
- 유닛 권한은 바꾸지 않았다(`ReadWritePaths=-/srv -/home`)

## 대시보드에서 업그레이드(upgrade.apply)

- 업그레이드 서비스(설치기의 `--upgrade-service`, `maru-upgrade.service`)에 적용 요청을 넘기는 root 연산이다. 흐름은 `.claude/docs/upgrade.md`, 서비스는 `.claude/rules/installer.md`의 "업그레이드 서비스"
- 인자(`proto.UpgradeApplyParams`)는 대상 커밋(`config.ValidUpgradeTarget`, 40자리 소문자 16진수)과 설정 이름·값(`config.ValidUpgradeSetting`, 옵션 이름 꼴, 공백·제어 문자 없는 ASCII 512바이트, 32개까지)뿐이다. 명령·경로는 받지 않는다. 요청한 사용자(티켓)와 시각은 worker가 정한다
- worker는 꼴만 검사하고 요청 디렉터리(`config.UpgradeRequestDir`, `/run/maru-upgrade`)에 `apply.json`(0600)을 쓴다. 점으로 시작하는 임시 파일에 쓴 뒤 이름을 바꾸므로 경로 유닛은 다 쓴 요청만 본다. 처리하지 않은 요청은 새 요청으로 바꾼다. 상태 파일은 읽지 않는다. 마지막 확인과 같은 대상인지, 저장소 상태, 설정 값은 업그레이드 서비스가 모두 다시 확인한다
- 요청 디렉터리는 대시보드에서 업그레이드를 켠 도우미 유닛의 `RuntimeDirectory=maru-upgrade`(0700, Preserve)다. 없으면 `upgrade_disabled`다. `ProtectSystem=strict`에서도 RuntimeDirectory는 쓸 수 있으므로 `ReadWritePaths`는 더하지 않았다
- 감사 로그에는 대상 커밋과 설정 이름만 남긴다(값은 남기지 않는다)
- maru는 `client.Client.UpgradeApply`로 부른다(`POST /api/upgrade/apply`가 꼴을 먼저 검사한다). `upgrade_disabled`는 409, `bad_request`는 400으로 바꾼다
- 테스트와 가짜 도우미는 `worker.Config.UpgradeDir`로 디렉터리를 바꾼다(가짜 도우미는 Root 아래 `run/maru-upgrade`. `make dev-fake`의 가짜 업그레이드 서비스가 이 디렉터리의 요청을 처리한다)

## 다시 시작 예약(power.schedule, power.cancel)

- 정한 시각에 다시 시작하도록 systemd-logind에 예약하고(`ScheduleShutdown("reboot", usec)`), 예약된 종료를 취소한다(`CancelScheduledShutdown`). maru 쪽은 `.claude/rules/backend.md`의 "다시 시작 예약"
- 인자(`proto.PowerScheduleParams`)는 시각(Unix 초)뿐이다. worker가 `proto.ValidPowerSchedule`(지금 뒤, 7일 안)로 다시 검사한다. maru는 1분 뒤부터 받는다(`api.PowerScheduleMinAheadSeconds`). 종류는 받지 않고 늘 reboot이다(시스템 종료 예약은 만들지 않는다). 취소는 인자가 없고, 예약이 없어도 성공이다
- worker는 `/usr/bin/busctl call org.freedesktop.login1 … ScheduleShutdown st reboot <usec>`을 셸 없이 직접 만든 인자로 실행한다(`BusctlLogind`, 20초 제한). 테스트와 가짜 도우미는 `worker.Config.Logind`를 바꾼다(가짜 도우미는 Root 아래 `run/systemd/shutdown/scheduled` 파일만 쓰고 지운다)
- 호출자가 logind와 같은 uid 0이라 polkit 없이 허용된다(polkitd가 없는 순정 OMV 8.3.1 VM에서 확인). 유닛 하드닝(`CapabilityBoundingSet`에 `CAP_SYS_BOOT` 없음, `PrivateNetwork=yes`, `RestrictAddressFamilies=AF_UNIX`)에서도 시스템 버스 소켓에 닿으므로 유닛은 바꾸지 않았다
- logind는 예약 파일(`/run/systemd/shutdown/scheduled`, 0644)을 쓰고, 시각 5분 전부터 `/run/nologin`을 만들어 root가 아닌 사용자의 새 로그인(sshd의 `pam_nologin`, 웹 터미널 포함)을 막는다. OMV 웹 UI의 PAM(`openmediavault-webgui`)과 도우미의 `unix_chkpwd`는 `pam_nologin`을 거치지 않으므로 대시보드 로그인은 막히지 않는다

## Tailscale(tailscale.up, tailscale.down, tailscale.logout, tailscale.set)

- Tailscale 애드온의 바꾸는 조작이 부른다(`.claude/docs/addons.md`의 "Tailscale"). maru는 manifest의 `root`에 밝힌 이 넷만 `ActionRequest.Root`(세션에 묶인 호출기)로 부르고, 애드온에 티켓을 넘기지 않는다. maru 쪽 클라이언트는 `client.Client.RunRoot`(범용 root 실행, 인자는 연산의 타입)다
- 실행 파일: worker가 `tailscalecli.Locator`로 찾는다. PATH를 검색하지 않고 `/usr/bin/tailscale`, `/usr/local/bin/tailscale` 순서로 보며, 심볼릭 링크를 따라간 실제 파일과 위 디렉터리가 모두 root 소유이고 그룹·기타 쓰기가 없어야 한다. 없거나 믿을 수 없으면 `tailscale_unavailable`이다. 셸 없이, 빈 환경 변수와 cwd `/`(worker의 환경)로 실행하고 stdout은 4MiB까지 읽는다. 테스트와 가짜 도우미는 `worker.Config.Tailscale`로 경로를 바꾼다(개발 서버는 가짜 CLI `cmd/faketailscale`)
- 인자
  - `tailscale.up`·`down`·`logout`은 인자가 없다
  - `tailscale.set`(`proto.TailscaleSetParams`)은 바꿀 설정만 포인터 필드로 받는다: 기기 이름, 테일넷 DNS, 서브넷 경로 받기, 들어오는 연결 막기, 광고할 서브넷 경로(목록), 출구 노드로 제공, 출구 노드(주소), 출구 노드를 쓰는 동안 LAN 접근, Tailscale SSH, 자동 업데이트, 업데이트 알림, 웹 관리 화면, 서브넷 경로 SNAT, 상태 기반 필터링. worker가 `proto.ValidTailscaleSet`으로 다시 검사한다: 바꿀 설정이 하나 이상, 기기 이름은 DNS 라벨(소문자·숫자·`-`, 63자, 빈 값은 OS 호스트 이름), 서브넷 경로는 호스트 비트 없는 정규형 CIDR이고 기본 경로·Tailscale 주소 범위와 겹치지 않으며 같은 경로 없이 64개까지, 출구 노드는 Tailscale 주소이거나 빈 값(쓰지 않음), 출구 노드를 쓰면서 출구 노드로 제공하지 않기
  - 실행 인자는 `--이름=값` 한 덩어리로 붙인다(값이 다음 인자로 읽히지 않게). `netfilter-mode`, `operator`, 광고 태그, 제어 서버 주소는 받지 않는다
- `tailscale.up`(연결): `status --json`의 `BackendState`로 나눈다
  - 로그인한 적이 있는 기기(그 밖의 상태): 플래그 없는 `up`을 15초 제한으로 실행한다(CLI의 simpleUp, 연결만 켠다). 시간이 넘으면 연결은 이미 켜졌으므로 `Starting`으로 답한다
  - `NeedsLogin`·`NoState`(로그인 필요): `up`은 플래그가 하나라도 있으면 되돌림 검사(`checkForAccidentalSettingReverts`)를 해서 적지 않은 비기본 설정이 있으면 거절하고, 처음 설치(제어 서버 주소가 빔)면 검사 없이 적지 않은 설정을 기본값으로 덮는다. `--json`·`--timeout`도 플래그다. 그래서 worker는 `get --json`의 값을 `up` 플래그 14개(accept-dns, accept-routes, advertise-connector, advertise-exit-node, advertise-routes, exit-node, hostname, netfilter-mode, operator, report-posture, shields-up, snat-subnet-routes, ssh, stateful-filtering, 출구 노드가 있으면 exit-node-allow-lan-access)로 모두 적고 `up --json --timeout=8s`를 실행한다
  - `up`에 없는 설정(auto-update, update-check, webclient, nickname, relay-server-*)은 로그인할 때 기본값으로 돌아가므로 `up` 전에 읽은 값과 비교해 바뀐 것만 `set`으로 되돌린다. 출구 노드 없이 LAN 접근만 켜진 설정은 `up` 플래그로 옮길 수 없어(`up`은 `--exit-node` 없이 받지 않는다) 잠시 끄고 `up`한 뒤 되돌린다. 되돌리기가 실패해도 로그인 주소는 돌려준다
  - stdout에서 경고 줄을 건너뛰고 JSON 객체를 차례로 읽어 본 것 중 마지막 `AuthURL`을 남긴다. 시간이 넘어도(종료 코드 1) 주소가 있으면 성공이다. 주소 없이 종료 코드 0이면 `Running`이다
  - `get`이 알려 주지 않는 `up` 설정(광고 태그, 제어 서버 주소)이 기본값이 아니면 옮겨 적을 수 없어 되돌림 검사가 거절한다. 이때는 `tailscale_manual`(maru는 409)로 관리자가 SSH에서 `sudo tailscale up`으로 로그인하게 한다
  - 결과는 `{backendState, authUrl?}`다. 로그인 주소는 응답에만 담고 감사 로그·worker 설명(`detail=`)에 넣지 않는다. `up`의 stderr는 주소가 섞일 수 있어 설명으로도 남기지 않는다
- `tailscale.down`·`logout`·`set`은 20초 제한으로 실행한다. 0이 아닌 종료 코드는 tailscaled에 닿지 못했으면 `tailscale_unavailable`, 그 밖은 `tailscale_failed`이고, stderr 첫 줄을 worker 설명(`detail=`, 도우미 로그에만)으로 넘긴다
- 오류 코드: `tailscale_unavailable`(maru 503), `tailscale_failed`(502), `tailscale_manual`(409), 시간 초과 `timeout`(504 `action_timeout`). CLI 문구는 응답에 넣지 않는다. worker는 stderr의 `detail=<한 줄>`로 설명을 넘기고 부모가 도우미 로그에 남긴다(`ExecSpawner`)
- 시간 제한: 부모 1분(`tailscaleTimeout`). worker 안의 CLI 시간 제한은 읽기 5초, 로그인 `up` 8초 + 4초, 로그인 경로의 `set` 8초, 연결 15초, `down`·`logout`·`set` 20초다. 가장 긴 길인 로그인 경로의 합(`worker.TailscaleMaxWait`, 43초)보다 부모 제한이 길어야 worker가 죽지 않고 코드로 답하고 잠시 바꾼 설정도 되돌린다(`TestTailscaleTimeoutCoversWorker`). maru는 root 연산을 부르는 조작을 70초까지 기다린다
- 유닛은 바꾸지 않았다. tailscaled 소켓 connect는 `PrivateNetwork=yes`·`RestrictAddressFamilies=AF_UNIX`·`ProtectSystem=strict`에서도 되고, 설정 파일은 tailscaled가 쓴다(VM에서 `up`·`down`·`logout`·`set` 모두 확인, 2026-12-01)
- 테스트: `proto`의 검사 함수, worker의 인자 만들기와 `up` 출력 읽기(가짜 실행 파일로 argv 기록), 가짜 CLI로 로그인 흐름 전체(`tailscale_fakecli_test.go`: 되돌림 검사, 처음 설치, 설정 되돌리기, 태그가 있는 기기), 데몬의 감사 기록, 서버의 상승 필요·코드 변환(`addon_root_test.go`)

## systemd

- `maru-helper.socket`: `/run/maru-helper/helper.sock`, `SocketUser=<maru 서비스 사용자>`, `SocketMode=0600`. Docker 프록시에 바인드 마운트하는 `/run/maru`와 디렉터리를 나눈다(컨테이너 안의 같은 uid가 소켓에 닿지 않게)
- `maru-helper.service`: root지만 `CapabilityBoundingSet=CAP_SETUID CAP_SETGID CAP_KILL`(강등과, uid가 다른 worker 종료), `NoNewPrivileges=yes`, `ProtectSystem=strict` + `ReadWritePaths=-/srv -/home`, `PrivateNetwork=yes`, `RestrictAddressFamilies=AF_UNIX`, `PrivateDevices=yes`, `SystemCallFilter=@system-service` 등. root라도 `CAP_DAC_OVERRIDE`가 없어 남의 파일을 마음대로 읽지 못한다(`/etc/shadow`는 소유자가 root라 `unix_chkpwd`가 읽는다)
- 대시보드에서 업그레이드를 켜면 `RuntimeDirectory=maru-upgrade`, `RuntimeDirectoryMode=0700`, `RuntimeDirectoryPreserve=yes`를 더한다(`upgrade.apply`의 요청 디렉터리. 유휴 종료로 도우미가 멈춰도 남는다). 끄면 이 줄을 빼고 설치기가 디렉터리를 지운다
- 소켓 활성화로 띄우고, 티켓과 연결이 없이 10분이면 스스로 끝난다(`-idle-exit`). 티켓이 있으면 끝나지 않는다
- maru 유닛은 바꾸지 않는다(`ProtectSystem=strict`에서도 소켓 connect는 된다). `Wants=`·`After=maru-helper.socket`만 더한다

## 디스크 스캔(fs.scan, disk.scan)

- 디스크 용량 분석([disk-usage.md](disk-usage.md))이 쓴다. 둘 다 `ncdu`를 셸 없이 고정 인자와 빈 환경 변수로 실행하고 출력을 조각(`proto/scan.go`)으로 흘려보낸다. 실행과 대상 검사는 `internal/helper/scan`에 있다
- `fs.scan`(사용자 범위): worker가 그 사용자로 강등된 채 실행한다. 대상은 기준 디렉터리 안의 폴더다
- `disk.scan`(root 범위): worker가 스캔 소켓(`/run/maru-scan.sock`, root 전용 0600)에 접속해 요청을 넘기고 출력을 중계한다. 스캔 서비스(`maru-helper scan`, `maru-scan@.service`, 임시 사용자)가 대상이 `/`나 `/srv` 아래 마운트 지점인지, 폴더가 그 안인지 다시 검사한다. 서비스가 없으면 `scan_unavailable`이다
- 대상부터 폴더까지 심볼릭 링크를 따라가지 않고 열어(`OpenDir`, `O_PATH|O_NOFOLLOW`) 그 폴더로 옮겨 간 뒤 `.`을 스캔한다(`ncdu`는 인자의 링크를 따라간다)
- 받는 쪽이 연결을 끊으면 `ncdu`도 끝난다. 시작한 뒤에는 티켓을 다시 보지 않으므로 상승이 끝나도 이어진다
- 감사 로그에는 `disk.scan`의 디스크와 결과만 남기고 폴더 경로는 남기지 않는다

## root 연산을 더할 때

1. 기능이 정말 OMV RPC로 안 되는지 먼저 확인한다(OMV 소스 `/usr/share/openmediavault/engined/rpc/`)
2. `proto`에 연산 이름과 인자·결과 타입을 더하고 `proto.Actions[ScopeRoot]`에 넣는다. 임의 명령·셸·브라우저가 보낸 경로가 exec 인자로 가는 연산은 만들지 않는다. 인자는 worker가 허용 목록으로 검사하고 실행 인자는 직접 만든다
3. `worker`에 구현하고, 필요한 권한만 유닛에 더한다(`CapabilityBoundingSet`, `ReadWritePaths` 등). 설치기의 유닛 템플릿(`installer/internal/setup/templates/maru-helper.service.tmpl`)과 골든도 함께 고치고, 사용자에게 보이는 연산이면 `docs/ko/helper.md`의 "root 권한 연산" 항목에 더한다
4. 감사 로그(`daemon.audit`)에 필요한 세부가 남는지 확인한다(root 범위는 인자의 경로를 남긴다)
5. maru 쪽은 관리자 전용 API(`requireAdmin`)로 부르고, `elevation_required`(403)를 받은 화면은 `requestElevation`(`shell/elevationDialog.tsx`)으로 상승한 뒤 다시 시도한다
6. 테스트: `proto.Allowed`의 범위 검사, worker 단위 테스트, 데몬의 상승 필요·그룹 재확인, 서버 테스트(helperfake)
