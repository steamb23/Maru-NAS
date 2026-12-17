# 데이터 출처와 OMV 플러그인 의존성

애드온(창·위젯·조작)의 각 항목을 어디서 가져올지 정리한 문서다. 애드온 구조는 [addons.md](addons.md)를 본다.

- 조사 기준일: 2026-10-14, OMV 8.5.11 ("synchrony"). APT 업데이트·재부팅 권장 행은 2026-10-24
- 설치된 플러그인의 RPC 이름·역할은 NAS의 `/usr/share/openmediavault/engined/rpc/*.inc`에서 확인했다
- 설치되지 않은 플러그인은 각 저장소 HEAD의 `engined/rpc/*.inc`와 synchrony apt 인덱스에서 확인했다. 실제 배포 버전과 메서드가 조금 다를 수 있으므로, 구현 전에 설치 후 소스를 다시 확인한다
- 역할 표기: **모두**는 `OMV_ROLE_EVERYONE`(로그인한 모든 사용자), **admin**은 `OMV_ROLE_ADMINISTRATOR`

## 원칙

- 권한이 필요 없는 직접 읽기(`/proc`, `/sys`)를 1차 출처로 쓴다. 플러그인과 역할에 상관없이 항상 동작한다
- root가 필요한 정보는 OMV RPC로만 가져온다. 서비스 계정에 권한을 더 주지 않는다. 예외는 디스크 용량 분석의 전체 스캔이다: OMV에 해당 RPC가 없어 권한 도우미의 `disk.scan`이 읽기 전용 스캔 서비스로 `ncdu`를 실행한다(`disk-usage.md`)
- 여러 출처를 합칠 때는 응답에 출처를 함께 담고, 같은 센서가 중복되지 않게 한다(예: hwmon의 `coretemp`와 cputemp 플러그인의 CPU 온도)
- OMV 플러그인이 없는 기능(Tailscale)은 그 도구의 CLI를 서비스 계정의 읽기 권한으로만 실행하고, 바꾸는 일은 권한 도우미의 root 연산으로 한다. 서비스 계정을 그 도구의 운영자·관리 그룹으로 넣지 않는다(아래 "Tailscale CLI")

## 항목별 출처

| 항목 | 직접 읽기 (1차) | 코어 RPC | 플러그인 RPC |
|---|---|---|---|
| 디스크 용량 | `/proc/mounts` + `statfs` | `FileSystemMgmt.enumerateMountedFilesystems` (admin): 라벨, 장치, OMV가 관리하는 파일시스템 여부 | zfs, mergerfs, md 등 (아래 표) |
| SMART | 불가 (`smartctl`은 root 필요) | `Smart.getList` (admin): 디스크마다 `overallstatus`, `temperature` 포함. 디스크 하나의 상세는 `Smart.getInformation`, `getAttributes`, `getSelfTestLogs`, `getExtendedInformation` (admin, `{devicefile}`) | - |
| 온도 | `/sys/class/hwmon/*/temp*_input` (CPU `coretemp`·`k10temp`, NVMe, `acpitz` 등) | SATA 디스크 온도는 `Smart.getList` (admin)로만 얻는다. `drivetemp` 커널 모듈이 로드되어 있으면 hwmon으로도 보인다 | `CpuTemp.get`/`get2`~`get4`/`getSensors` (모두), `TempMon.getAll` (모두) |
| 네트워크 | `/proc/net/dev` (누적 바이트·패킷). 속도는 프론트가 두 응답의 차이로 계산한다(백엔드는 단조 시각 `sampledAtMs`를 함께 준다). 링크 상태·속도는 `/sys/class/net/<if>/operstate`, `speed` | `Network.enumerateDevicesList` (admin): 주소, 링크, 속도, 누적 카운터 | - |
| 프로세스 | `/proc/<pid>/stat`·`status`·`cmdline` (hidepid가 없으면 모든 PID가 보인다. `io`는 같은 사용자나 root만 읽어 쓰지 않는다) | `System.getTopInfo` (admin): `top -b -n 1` 출력(`format: json`이면 `jc`로 바꿈) | - |
| 디스크 I/O | `/proc/diskstats` (누적 섹터, 항상 512바이트 단위). 물리 디스크는 `/sys/block/<이름>/device` 링크로 고른다 | 없음 | diskstats 플러그인은 `Rrd.getGraph` PNG만 준다 |
| CPU 커널 시간 | `/proc/stat`의 system + irq + softirq (누적 tick) | 없음 | - |
| 메모리 구성·스왑 | `/proc/meminfo`(Buffers, Cached, Shmem, SReclaimable, Zswap, Swap*), zram은 `/sys/block/zram*/mm_stat` | `System.getInformation` (관리자 부분): 전체·여유·사용·사용 가능만 | - |
| 부하 평균 | `/proc/loadavg` (1·5·15분, 실행 중/전체 스레드) | `System.getInformation` (관리자 부분): `loadAverage` | - |
| 컨테이너 | 하지 않음 (소켓 접근은 root와 같은 권한) | 없음 | `Compose.getContainers` (모두), 상세는 admin 전용 메서드 (아래 "컨테이너 런타임") |
| APT 업데이트 | `/var/lib/openmediavault/apt/upgradeindex.json`(0644, OMV `omv-mkaptidx`가 apt 후크(`APT::Update::Post-Invoke-Success`, `DPkg::Post-Invoke`)와 apt-daily로 다시 만든다. 내용이 같아도 매일 다시 쓴다) | `Apt.enumerateUpgraded`·`getUpgradedList` (admin, 같은 파일. 없으면 예외), `System.getInformation`의 `availablePkgUpdates` (관리자 부분, 없으면 0). 확인·설치는 `Apt.update`·`Apt.upgrade` (admin, 백그라운드 작업). 변경 기록은 `Apt.getChangeLog{filename}` (admin, 백그라운드 작업, 캐시에 없으면 .deb를 내려받음) | - |
| 패키지 긴 설명 | 후보 버전은 `upgradeindex.json`의 `extendeddescription`(OMV가 `Acquire::Languages "none"`으로 번역 파일을 받지 않아 Debian 공식 저장소는 빈 값, 영어 원문), 설치된 버전은 `/var/lib/dpkg/status`(0644)의 `Description` | `Apt.enumerateUpgraded` (admin, 같은 파일) | - |
| 재부팅 권장 | `/run/reboot-required`가 있는지, 요청한 패키지는 `/run/reboot-required.pkgs` | `System.getInformation`의 `rebootRequired` (관리자 부분, 있는지만) | - |

### 주의할 응답 형태

- `Compose.getContainers`의 첫 행은 컨테이너가 아니다. `name`이 `Docker` 또는 `Podman`이고 `status`는 런타임 상태(`running`/`stopped`/`not installed`)를 담은 가상 행이다. 그 뒤 행이 `docker container ls --all` 결과(`image`, `name`, `status`)다
- 가상 행의 `status`는 `gettext`로 번역되므로 OMV 언어 설정에 따라 문자열이 바뀐다. 이 값을 문자열 비교로 판단하지 않는다. 런타임 종류는 번역되지 않는 `name`(`Docker`/`Podman`)으로 판단한다
- `Smart.getList`는 디스크마다 `smartctl`을 실행하므로 느리다. OMV workbench는 백그라운드 버전(`getListBg`)을 쓴다. 짧은 주기로 폴링하지 않는다
- `Smart.getList`는 `rpc.common.getlist` 형식의 파라미터(`start`, `limit` 등)를 받는다
- `CpuTemp.get`은 플러그인 설정에 등록된 스크립트 결과를 그대로 돌려준다. 센서 이름과 단위는 사용자 설정에 따라 달라진다
- `Network.enumerateDevicesList`의 통계는 누적값이다. 속도를 계산하려면 직접 읽기와 마찬가지로 차이를 구해야 하므로, 속도에는 `/proc/net/dev`를 쓴다
- 그래프 플러그인(diskstats, 코어 perfstats/collectd, cputemp·tempmon의 RRD 페이지)은 admin 전용 `Rrd.getGraph`로 PNG만 준다. 수치가 없으므로 데이터 출처로 쓰지 않는다

### 현황에 쓴 출처

- 디스크 용량: `/proc/mounts` + statfs + `/dev/disk/by-label`(직접 읽기만). `FileSystemMgmt.enumerateMountedFilesystems`(admin)는 쓰지 않았다. 라벨은 by-label로 충분하고, 일반 사용자에게도 같은 화면을 보여 주기 위해서다. OMV가 관리하는 파일시스템 표시가 필요해지면 관리자용 보강 provider 후보다
- 네트워크: 직접 읽기만. `Network.enumerateDevicesList`(admin)는 주소·설정 표시가 필요해지면 관리자용 보강 provider 후보다
- 온도: hwmon, `CpuTemp.get`(hwmon에 CPU 센서가 없을 때만), SMART 캐시의 디스크 온도(관리자)
- SMART: `Smart.getList`(admin)를 하루 한 번·새로고침 때만. 백그라운드 버전 `getListBg`는 쓰지 않았다(백엔드 캐시가 같은 역할)
- SMART 상세: 사용자가 디스크를 고를 때만 `Smart.getInformation`과 종류에 맞는 메서드(ATA `getAttributes`·`getSelfTestLogs`, NVMe `getExtendedInformation`)를 부른다. 메서드마다 smartctl이 디스크를 깨우므로 쓰기로 선언해 조작으로만 부른다(`addons.md`의 "디스크 건강")
- 컨테이너: `Compose.getContainers`(모두)
- compose 프로젝트(컨테이너 관리자): `Compose.getFileList`(admin, `rpc.common.getlist`라 `start`·`limit` 필수). 프로젝트마다 `docker compose ps`를 실행하므로 세션 사이에 5초 함께 쓴다. compose 설정에 공유 폴더가 없으면 목록 대신 예외를 던지므로 `Compose.get`의 `sharedfolderref`로 가린다. 파일 내용은 `Compose.getFile{uuid}`, 전역 환경 변수는 `Compose.getGlobalEnv`(admin)
- 시스템 정보 창: 직접 읽기만. 프로세스 목록은 `System.getTopInfo`(admin) 대신 `/proc`를 읽는다. 그 RPC는 호출마다 `top`(과 `jc`)을 실행하므로 2초 주기에는 무겁다. 대신 OMV와 같이 관리자에게만 준다(provider 조건)
- 파일 탐색기의 공유 폴더 목록: `ShareMgmt.enumerateSharedFolders`(admin, 파라미터 없음, `{total, data}`가 아닌 배열). 일반 사용자 세션으로는 받을 수 없어 관리자 세션이 받아 `site.json`에 스냅숏으로 둔다. 항목의 `absdirpath`·`status`는 8.1.0부터 있다(`auth-omv.md`의 "OMV 8 버전별 차이"). 파일 자체는 OMV RPC가 아니라 권한 도우미의 사용자 권한 연산으로 다룬다(`.claude/rules/files.md`). 스냅숏이 없을 때 보이는 디스크는 `/proc/mounts`의 `/srv` 아래 마운트와 by-label 라벨이다(디스크 용량과 같은 직접 읽기)
- 디스크 I/O는 물리 디스크의 합계다. mdadm RAID1의 미러 쓰기와 RAID5·6의 패리티 쓰기까지 세므로 볼륨에 쓴 양이 아니라 장치가 처리한 양이다. 파티션·md·dm은 이중으로 세지 않게 뺀다
- Tailscale: tailscale CLI의 읽기 명령(`status`, `get`, `dns status`, `serve status`, `lock status`)을 maru 서비스 사용자로 실행하고, IP 포워딩과 LAN 서브넷은 `/proc`에서 직접 읽는다(아래 "Tailscale CLI", `addons.md`의 "Tailscale")

### 조작에 쓴 출처

- 컨테이너 시작·정지·재시작: `Compose.doContainerCommand`(admin, `{command, command2, id}`)
  - 파라미터 스키마 검사가 없다(같은 일을 하는 `doDockerCmd`는 `cmd`가 `inspect`·`logs`·`restart` enum이다). `docker <command> <command2> <id>`를 `OMV\System\Process`로 만드는데 인자를 이스케이프하지 않고 공백으로 이어 셸에서 실행한다. 그래서 브라우저 값을 그대로 넘기면 임의 명령 실행이 된다. 백엔드는 `command`를 고정값으로, `id`를 형식 검사와 목록 확인을 거친 컨테이너 이름으로만 보낸다
  - workbench의 컨테이너 화면은 `restart`·`inspect`·`logs`만 쓰고(`command2`는 빈 문자열), 시작·정지는 compose 서비스 화면(`doServiceCommand`)에 있다. `docker start`·`stop`도 같은 메서드로 동작한다
  - `execBgProc`로 돌기 때문에 바로 상태 파일 이름(문자열)을 돌려준다. 끝났는지와 실패는 `Exec.isRunning`(admin)으로 확인한다. docker 명령이 0이 아닌 값으로 끝나면 `Exec.isRunning`이 예외를 던진다
  - Podman 모드에서는 같은 명령을 `DOCKER_HOST`를 바꿔 실행한다(미검증)

- compose 명령(컨테이너 관리자): `Compose.doCommand`(admin, `{uuid, command, command2}`)
  - 파라미터 스키마 검사가 없다. 8.2는 `command`·`command2`를 공백으로 나눠 낱말마다 이스케이프해 `docker compose … <command> <command2>`를 만든다(`getComposeRunProcess`). 옛 플러그인이 이스케이프하지 않을 수 있으므로 백엔드는 둘 다 고정값만 보내고 uuid는 형식 검사와 `Compose.getFile`로 확인한다. `command2`가 빠지면 PHP 경고가 나므로 빈 문자열을 보낸다
  - `execBgProc`로 돌아 상태 파일 이름을 돌려준다. 명령이 0이 아닌 값으로 끝나도 작업은 성공으로 끝나고 출력 끝에 `*** ERROR #<종료 코드> ***`를 붙인다(`PHP_EOL` 두 번씩 앞뒤). 서버 백그라운드 작업과 결과를 바로 읽는 조작이 이 표시로 실패를 가린다(`jobs.ComposeFailMarker`)
  - `docker compose config`는 실패해도 `doCommand`가 표시를 붙이지 않으므로, 파일 검사는 uuid 하나로 `Compose.doCommandList{uuids, command, command2}`를 부른다
- 컨테이너 보기(컨테이너 관리자): 목록 `Compose.getContainerList`(admin, `docker container ls --all`, 포트는 `<br/>`로 잇고 `:::`를 `:`로 바꿔 링크로 감싼 HTML, `execurl`에 cterm HMAC), 프로젝트·서비스 `Compose.getServicesList`(admin, 공유 폴더가 없으면 예외), 통계 `Compose.getStats`(admin, 실행 중인 컨테이너만). 세 목록은 compose 설정의 캐시 시간(기본 60초) 동안 파일에 둔 값을 주고, `Compose.clearCacheFiles`(admin)가 모두 지운다. 조작은 위 `doContainerCommand`(`start`·`stop`·`restart`·`pause`·`unpause`·`rm`·`logs`·`inspect`, 대상 없이 실시간 CPU·메모리의 `stats --no-stream --format`(통계 캐시를 거치지 않는다), `command2`는 빈 문자열이면 `array_filter`로 빠진다. "명령 보이기"가 켜져 있으면 출력 앞에 명령 줄이 붙는다)와 `Compose.doPrune{command}`(admin, `container prune` 등 enum, `--force`를 붙인다)
- 이미지 보기(컨테이너 관리자): 목록 `Compose.getImagesBg`(admin, `execBgProc`로 `getImages`의 결과를 출력 파일에 JSON으로 쓴다). `getImages`는 이미지마다 레지스트리 digest를 확인해 `status`(`CURRENT`·`AVAILABLE`·`NA`·`FAILED`·`TIMEOUT`)를 채우므로(이미지마다 `regctl`을 차례로 실행, 하나에 보통 1초 남짓이고 제한 10초) 오래 걸릴 수 있고, 결과를 compose 설정의 캐시 시간 동안 파일에 둔다. 그래서 목록 자체는 `Compose.doContainerCommand`의 `docker image ls --format "{{json .}}"`와 `docker container ls | docker inspect`로 먼저 읽는다(레지스트리를 확인하지 않고, OMV의 이미지 캐시도 지우지 않는다. 크기는 "1.18GB" 같은 문자열이다). 행은 `id`·`digest`(`<br/>`로 잇는다), `ids`·`projects`(쉼표), `ref`(태그가 있으면 `repo:tag`, 없으면 id), `pullref`, `repo`, `tag`, `createat`(docker 형식), `size`(바이트, 같은 `repo:tag`의 이미지 여러 개를 합친 행은 합계가 아니라 가장 큰 값), `inuse`(정지된 컨테이너 포함)이고, 옛 플러그인에는 `ref`·`pullref`·`ids`·`projects`가 없을 수 있다
  - Docker가 돌지 않으면 오류 없이 빈 목록(`{total: 0, data: []}`)이다. 컨테이너를 모으는 파이프가 `xargs --no-run-if-empty`로 끝나 0으로 끝나고(`Process`는 pipefail이 없고 stderr를 받지 않는다) `docker image ls`는 `setQuiet(true)`로 돌기 때문이다. 그래서 목록이 비면 `Services.getStatus`로 확인한다(컨테이너·네트워크·볼륨 목록과 같다)
  - 조작: `Compose.doDockerImageCmd{command, id}`(admin, `execBgProc`, `id`를 `,`·`<br/>`로 나눠 `escapeshellarg`, 앞뒤로 이미지 캐시를 지운다)의 `rm`·`inspect`·`pull`과 `Compose.doPrune{command: "image prune" | "image prune --all"}`(명령 전에만 모든 캐시를 지운다). `pull` 실패는 `Failed to pull: <refs>`(gettext) 예외이고, `rm`·`inspect` 실패는 종료 코드가 없는 `ExecException`(`Failed to execute command '… 2>&1': <출력>`)이다
  - 쓰지 않는 것: `doTag`, `doHubPush`(워크벤치 링크로 둔다)

- 네트워크 보기(컨테이너 관리자, compose 플러그인 8.2.7 기준): 목록 `Compose.getNetworks`(admin, 행은 `{name, driver, subnet, gateway, parent, mode, containers}`. 서브넷·게이트웨이는 IPAM 설정마다 `<br>`로 잇고, `containers`는 컨테이너 목록 캐시 파일을 나이 확인 없이 읽어 "이름 (IP)"(실행 중) 또는 이름을 준다. 그 파일은 `Compose.getContainerList`가 자기 캐시 시간이 지났을 때 새로 쓴다(캐시 시간이 0이면 쓰지 않는다). 정지된 컨테이너의 연결은 그 목록의 `network` 칸(`docker container ls`의 Networks)과 같은 값이다. `containers` 키는 changelog("Show connected containers per network", 8.1.11)로 보아 그보다 옛 판에는 없다(옛 소스로 확인하지 않음). `none`의 드라이버는 `null`), 상위 인터페이스 후보 `Compose.enumerateNetworkList`(admin, `Network.enumerateDevices`에서 `lo`를 뺀 이름 배열)
  - 만들기 `Compose.setNetwork`(admin, 동기, 인자를 이스케이프한다): `name`, `driver`, `internal`, `parentnetwork`, `macvlanmode`(bridge·private·vepa·passthru), `ipvlanmode`(l2·l3), `ipv6`, `subnet`, `gateway`, `subnet6`, `gateway6`, `iprange`, `auxaddress`(쉼표로 이은 `이름=IP`)를 검사 없이 읽으므로 빈 값까지 모두 보낸다. 8.2.7은 docker가 실패하면 `ExecException`("Failed to execute command '…' with exit code 'n': <출력>")을 던지고, 성공하면 출력 줄 배열을 돌려준다. 옛 판이 종료 코드를 무시할 수 있어 백엔드는 예외 없이 끝나도 목록을 다시 받아 확인한다
  - 지우기·상세 정보 `Compose.doDockerNetworkCmd`(admin, `{command, name}`, `execBgProc`): `docker network <command> <name>`을 `array_filter`로 이어 이스케이프하지 않고 셸에서 실행한다. 백엔드는 `command`를 `rm`·`inspect` 고정값으로, `name`을 형식 검사와 새 목록 확인을 거친 이름으로만 보낸다. docker가 실패하면 `Exec.isRunning`이 종료 코드가 없는 `ExecException` 문구("Failed to execute command '<명령 줄>': <출력>". `execBgProc` 안에서 종료 코드 없이 던진다)로 예외를 던진다
  - 연결·끊기 `Compose.doNetworkConnect`(admin, `{command, name, container, ipaddress}`, 동기): `docker network connect|disconnect [--ip=<ipaddress>] <name> <container>`를 이스케이프하지 않고 실행한다. `--ip`는 IPv4만 받으므로 IPv6 고정 주소는 줄 수 없다. 백엔드는 명령을 고정값으로, 이름은 새 목록에서 찾은 값으로, IP는 `netip`로 다시 쓴 값으로만 보낸다. 실패하면 `setNetwork`와 같은 예외다
  - 정리 `Compose.doPrune{command: "network prune"}`(admin, `--force`를 붙인다, `execBgProc`)는 `Deleted Networks:` 다음 줄에 지운 이름을 낸다. docker가 실패하면 `Exec.getOutput`이 종료 코드가 없는 `ExecException` 문구로 예외를 던진다(볼륨·이미지 정리도 같다). docker는 살아 있는 연결이 없는 네트워크를 지우므로 정지된 컨테이너만 연결된 네트워크도 지운다
  - 상태를 바꾼 뒤에는 `Compose.clearCacheFiles`로 목록 캐시를 지운다(getNetworks가 읽는 컨테이너 캐시 파일 포함). Podman 모드는 확인하지 않았다

- 볼륨 보기(컨테이너 관리자): 목록 `Compose.getVolumes`(admin, 파라미터로 명령을 만들지 않는다). `docker volume ls`에 컨테이너마다의 마운트에서 찾은 쓰는 컨테이너(`containers`, `, `로 이은 이름, 정지된 컨테이너 포함)와 `docker system df --verbose`의 크기(`size`, 바이트로 바꾼 값, df에 없으면 null)를 붙인다. 크기만 compose 설정의 볼륨 캐시 시간 동안 파일에 두고 목록은 부를 때마다 docker에 묻는다. `Compose.clearCacheFiles`가 그 캐시도 지운다
  - 만들기 `Compose.setVolume`(admin, 동기, `{name, driver, advanced, mounttype, device, mountoptions, driveropts, labels}`): 값마다 `escapeshellarg`로 감싸 `docker volume create --driver … [--opt type=… --opt device=… --opt o=…] [--opt <driveropts를 쉼표로 나눈 것>] [--label …] <이름>`을 실행한다. `setQuiet`를 부르지 않으므로 docker가 0이 아닌 값으로 끝나면 `ExecException`("Failed to execute command '<명령줄>' with exit code '<n>': <출력>")을 던지고, 성공하면 출력 줄 배열을 돌려준다. 예외 문구의 명령줄에 CIFS 비밀번호가 그대로 들어 있다. 같은 이름의 볼륨이 있으면 docker가 새로 만들지 않고 성공으로 끝난다
  - 삭제·상세 정보 `Compose.doDockerVolumeCmd`(admin, `{command, name}`, 스키마 검사 없음): `docker volume <command> <name>`을 이스케이프 없이 셸에서 실행한다(`execBgProc`, 상태 파일 이름을 돌려준다). docker가 0이 아닌 값으로 끝나면 `Exec.isRunning`이 예외(`ExecException`, 종료 코드 없음)를 던진다. 백엔드는 `command`를 `rm`·`inspect` 고정값으로, `name`을 형식 검사와 목록 확인을 거친 값으로만 보낸다. 바인드 경로 `Compose.createBindPath`(mkdir·chown·chmod)는 쓰지 않는다
  - 정리 `Compose.doPrune{command: "volume prune"}`(admin, `--force`를 붙인다). Docker 23 이상(API 1.42)은 쓰는 컨테이너가 없는 이름 없는 볼륨만 지우고, 그보다 옛 Docker는 쓰지 않는 이름 있는 볼륨도 지운다. 출력은 `Deleted Volumes:` 아래 이름 줄과 `Total reclaimed space: <크기>`다
  - CIFS 비밀번호는 docker의 볼륨 옵션(`o=…,password=…`)에 평문으로 남아 `docker volume inspect`에 보인다. 대시보드는 상세 정보의 옵션·라벨·원문과 만들기 실패 출력에서 `password=` 값(커널 cifs는 비밀번호 안의 쉼표를 `,,`로 쓴다)과 이름이 비밀번호인 드라이버 옵션의 값을 가린다
- compose 파일 저장·만들기: `Compose.setFile`(admin, `rpc.compose.setfile`: `name`, `description`, `body`, `showenv`, `env`, `showoverride`, `override` 일곱 필드 모두 필수. 스키마 밖의 `uuid`는 고칠 파일의 uuid, 새 파일이면 새 객체 uuid). 저장할 때마다 자리 표시자(`CHANGE_TO_COMPOSE_DATA_PATH`, `${{ sf:"…" }}` 등)를 바꾸고 `docker compose config`로 검사해 실패하면 예외를 던진다(문구에 환경 변수 값이 들어 있을 수 있다). 이름은 비지 않았는지만 본다. 새 파일이면 설정을 적용(salt)하므로 몇 초 걸린다
  - 지우기 `Compose.deleteFile{uuid}`는 `docker compose down`을 끝까지 실행한 뒤 파일과 설정 객체를 지운다(동기, 오래 걸릴 수 있다). `Compose.importChanges{uuid}`는 디스크의 파일 내용을 설정 DB로 읽는다. `Compose.setGlobalEnv{enabled, globalenv}`는 `global.env`를 바로 쓴다
  - 적용 대기: compose 모듈(`engined/module/compose.inc`의 `bindListeners`)은 `conf.service.compose.file`의 만들기·지우기, `conf.service.compose`·`.globalenv`의 수정 등에 `setDirty`한다. 새 파일의 `setFile`(과 폴더가 없는 파일의 저장)만 `Config.applyChanges{modules: [compose], force: true}`를 스스로 부르고, `deleteFile`·`setGlobalEnv`는 적용 대기를 남긴다. 기존 파일의 저장은 파일을 직접 쓰고 수정 알림에는 리스너가 없어 적용 대기가 생기지 않는다. compose 모듈을 배포하면 salt(`deploy/compose`)가 모든 compose 파일·`global.env`를 설정 DB로 다시 쓰고 `daemon.json`이 바뀌면 Docker를 다시 시작한다

- 시스템 종료·다시 시작·절전: `System.shutdown`·`reboot`·`standby`(admin, `{delay}`). 스키마(`rpc.system.*`)의 `delay`는 0 이상 정수이고 필수가 아니지만 PHP가 `$params['delay']`를 바로 읽으므로 늘 보낸다. 0이면 RPC 안에서 `systemctl reboot|poweroff|…`를 실행해 응답 전에 연결이 끊길 수 있고, 0보다 크면 engined가 fork해 바로 돌려준 뒤 자식이 기다렸다가 실행한다. workbench는 `{delay: 0}`을 보내고 `System.noop`으로 복귀를 기다린다
  - `standby`는 전원 관리의 `standbymode`(`poweroff`·`suspend`·`hibernate`·`suspendhybrid`)를 따른다. 데이터 모델의 기본값은 `suspend`지만 설치본의 `templates/config.xml`과 6.0.31 마이그레이션이 `poweroff`를 넣으므로, 관리자가 OMV 전원 관리에서 바꾸지 않았으면 절전 대신 전원이 꺼진다(순정 OMV 8.3.1 VM에서 확인) `PowerManagement`의 `suspend()`·`hibernate()`·`suspendHybrid()`는 그 상태를 지원하지 않으면 `shutdown()`을 부르고, `suspendhybrid` 지원 확인은 구현되지 않아(ToDo) 늘 전원을 끈다. `System.suspend`·`hibernate`(delay 없음, 동기)도 같은 함수를 쓴다
  - 확인: `PowerMgmt.get`(admin, `{cpufreqgovernor, powerbtn, standbymode}`), `PowerMgmt.enumerateStandbyModes`(admin, `poweroff`에 더해 `/sys/power/state`에 `mem`이 있으면 `suspend`, `disk`가 있고 `/sys/power/disk`가 꺼져 있지 않고 스왑이 있으면 `hibernate`. `suspendhybrid`는 나오지 않는다)
  - 버전: 7.x 브랜치와 8.5.11·8.5.12의 메서드·스키마·delay 처리가 같다. 그 사이의 8.0~8.4도 같다(2026-10 확인)
  - 순정 OMV 8.3.1 VM에서 세 조작을 실제로 확인했다(2026-10-23): `{delay: 2}`면 RPC가 바로 돌아오고 2초 뒤 서비스가 멈춘다. 다시 시작은 세션이 사라져 로그인 화면으로, 절전은 깨우면 maru 프로세스와 세션이 그대로라 데스크톱으로 돌아온다

- OMV 서비스 상태: `Services.getStatus`(admin, `{total, data}`). 모듈의 `getStatus()`를 모은 것이며 `enabled`는 대개 설정 DB의 `enable`, `running`은 `systemctl is-active`다(compose 플러그인은 `systemctl is-enabled`)
- OMV 서비스 켜기·끄기: 시작·정지 RPC가 따로 없다. workbench처럼 서비스 설정의 `enable`을 바꾸고 설정을 적용한다
  - 설정: `SSH.get`/`SSH.set`, `SMB.getSettings`/`setSettings`, `NFS.getSettings`/`setSettings`, `Rsyncd.getSettings`/`setSettings`(모두 admin). set 스키마는 모든 속성이 필수다. `SMB.getSettings`는 `shares`를, `Rsyncd.getSettings`는 `modules`를 빼고 주지만 `NFS.getSettings`는 `shares`를 그대로 준다(`versions`는 배열로 바꿔 줌). `SMB.setSettings`는 켤 때 호스트 이름이 15자를 넘으면 거절한다
  - 저장하면 OMV가 그 모듈(과 관련 모듈)을 적용 대기로 표시한다. `Config.isDirty`(admin, `modules` 생략 가능)로 확인하고, `Config.applyChangesBg`(admin, `{modules, force}`, 모두 필수)로 배포한다. `modules`가 비어 있으면 적용 대기 모듈을 모두 배포하므로, 대시보드는 적용 대기가 없을 때만 바꾼다. `applyChanges`는 끝나면 설정 리비전 파일을 모두 지운다(workbench의 "되돌리기" 기준이 사라짐)
  - `callMethodBg`로 돌기 때문에 상태 파일 이름을 돌려주고, 끝났는지는 `Exec.isRunning`으로 확인한다

- Tailscale 연결·연결 끊기·로그아웃·설정 바꾸기: 권한 도우미 root 연산(`tailscale.up`·`down`·`logout`·`set`)이 tailscale CLI를 root로 실행한다(`helper.md`의 "Tailscale"). 핑은 읽기 권한이라 maru가 CLI로 직접 보낸다

## Tailscale CLI

OMV에는 Tailscale 플러그인이 없어 CLI를 직접 쓴다. 조사 기준은 Tailscale 1.104.7(Debian 패키지, 2026-12-01)이고, 이 NAS와 순정 OMV 8.3.1 VM에서 확인했다.

- 실행 파일은 `/usr/bin/tailscale`, 데몬은 `tailscaled.service`다. 소켓은 `/run/tailscale/tailscaled.sock`(`srw-rw-rw- root root`)이다
- 권한은 tailscaled가 소켓 상대 uid로 정한다. root와 운영자(`operator`)만 바꿀 수 있고, 그 밖의 로컬 사용자는 읽기만 된다. Linux에는 sudo 그룹 예외가 없다
  - 일반 사용자로 되는 명령: `status --json`, `get --json`, `dns status --json`, `serve status --json`, `funnel status --json`, `lock status --json`, `whoami --json`, `ip`, `metrics print`, `netcheck --format=json`, `ping -c 1 <기기>`, `service list`, `appc-routes`, `exit-node suggest`
  - root가 필요한 명령: 설정 변경 전부(`set`, `up`, `down`, `logout`), `switch --list`("profiles access denied"), `update`("must be root"). 일반 사용자의 `set`은 "checkprefs access denied"로 거절된다
- maru 유닛 하드닝 아래에서 maru 사용자로(VM): `status`, `get`, `dns status`, `serve status`, `lock status`, `ping`이 된다. `netcheck`와 Go의 `net.Interfaces()`는 AF_NETLINK가 막혀 "netlinkrib: address family not supported by protocol"로 실패한다. 그래서 LAN 서브넷은 `/proc/net/route`(IPv4)와 `/proc/net/if_inet6`(IPv6 주소)로 읽는다
- 도우미 유닛 하드닝 아래에서 root로(VM, `systemd-run`과 `env -i`): `get`, `set`, `up`, `down`, `logout`이 된다. 소켓 connect는 `PrivateNetwork=yes`·`RestrictAddressFamilies=AF_UNIX`에서도 된다
- 출력 형식
  - `--json` 출력은 형식이 바뀔 수 있다고 경고한다. 필요한 필드만 관대하게 읽고 없는 필드는 비운다
  - 종료 코드 1이 실패가 아닐 때가 있다(`exit-node list`의 "no exit nodes found", 직접 연결이 안 된 `ping`)
  - `netcheck --format=json`은 stdout에 JSON, stderr에 경고·portmap 로그를 쓴다
  - `get --json`의 키는 `set` 플래그 이름과 같다(21개)
  - `status --json`에는 테일넷 사용자의 로그인 이름(전자 우편)과 모든 기기의 주소가 있고, 로그인을 기다리는 동안은 로그인 주소(`AuthURL`)도 남는다
  - `up --json`은 경고 줄("Warning: IPv6 forwarding is disabled." 등)을 JSON보다 먼저 stdout에 쓴다. JSON은 탭으로 들여쓴 객체 `{AuthURL, QR, BackendState}`다. `--timeout`이 지나면 종료 코드 1과 stderr "timeout waiting for Tailscale service…"다. `up`을 다시 부르면 로그인 주소가 새로 나온다. 연결은 VM에서 8초 남짓 걸렸다
  - `debug prefs`는 개인 키를 0으로 가려서 주지만 디버그 명령이므로 쓰지 않는다
- `set`이 받는 값과 거절하는 값: 대문자·밑줄이 있는 호스트 이름(고쳐 쓴다), `100.64.0.0/10` 광고, 출구 노드 없는 `exit-node-allow-lan-access`는 받는다. maru는 앞의 둘을 미리 거절한다. 출구 노드를 쓰는 동안의 `advertise-exit-node`("Cannot advertise an exit node and use an exit node at the same time."), 호스트 비트가 있는 CIDR, `::/0` 없는 `0.0.0.0/0`은 CLI가 거절한다
- `get` 명령이 없는 옛 버전은 확인하지 않았다. 설정을 읽지 못하면 설정 페이지가 비고 `failedSources`에 출처가 담긴다

### 명령 분류

| 명령 | 권한 | 다루는 방법 | 이유 |
|---|---|---|---|
| `status --json` | 읽기 | 씀(개요, 기기, 위젯) | |
| `get --json` | 읽기 | 씀(설정 페이지) | |
| `dns status --json` | 읽기 | 씀(진단) | |
| `ping -c 3 <주소>` | 읽기 | 씀(기기, 진단) | 대상은 지금 기기 목록의 Tailscale 주소만 |
| `serve status`, `funnel status` | 읽기 | 씀(읽기 전용) | Funnel로 공개한 포트가 있으면 인터넷 노출 경고 |
| `lock status --json` | 읽기 | 씀(읽기 전용) | 정보 표시만 |
| `up`(플래그 없음) | root | 씀(도우미 `tailscale.up`) | 로그인이 필요하면 로그인 주소를 받는다 |
| `down`, `logout` | root | 씀(도우미, 확인) | |
| `set …` | root | 씀(도우미 `tailscale.set`) | 아래 "설정" |
| `whoami`, `ip`, `exit-node list` | 읽기 | 쓰지 않음 | `status`로 충분하다 |
| `netcheck --format=json` | 읽기 | 나중 | maru 유닛에 AF_NETLINK가 없어 실패한다. 도우미 유닛은 `PrivateNetwork=yes`라 더 안 된다. 유닛 제한을 넓히지 않기로 했다 |
| `exit-node suggest`, `metrics print`, `service list` | 읽기 | 나중 | 출구 노드 추천, 트래픽 그래프, Tailscale Services |
| `login --login-server`, `up --advertise-tags`, `switch` | root | 나중 | Headscale 등 다른 제어 서버, ACL 태그, 계정 전환. `up`은 설정 전체를 다시 줘야 하고 다시 인증한다 |
| `serve <대상>` | root | 나중에 검토 | 경로·포트 입력의 검사 범위가 크다 |
| `up --auth-key`·`--client-secret`·`--id-token` | root | 제외 | 비밀 값이 명령 인자(`/proc/<pid>/cmdline`)로 드러난다. 주소로 로그인하면 충분하다 |
| `update` | root | 제외 | APT 저장소로 설치한 것은 시스템 업데이트 앱이 다룬다 |
| `funnel <대상>` | root | 제외 | 로컬 네트워크 전용 원칙 |
| `cert` | root | 제외 | 앞단 프록시가 HTTPS를 맡는다 |
| `file`, `drive` | | 제외 | 파일 탐색기·공유 폴더의 권한 모델과 겹친다 |
| `lock add`·`sign` 등 | | 제외 | 서명 키는 CLI에서 다룬다 |
| `ssh`, `nc`, `web`, `configure`, `systray`, `bugreport`, `syspolicy`, `wait`, `completion`, `licenses`, `appc-routes` | | 제외 | 대화형·데스크톱용·스크립트용 |

### 설정(`tailscale set`)

| 플래그 | 화면 이름 | 다루는 방법 | 비고 |
|---|---|---|---|
| `hostname` | 기기 이름 | 바꿈 | DNS 라벨(소문자·숫자·`-`, 63자). 비우면 OS 호스트 이름 |
| `accept-dns` | 테일넷 DNS 사용 | 바꿈(켜면 경고) | Tailscale이 NAS의 DNS 설정을 바꾼다. OMV 네트워크 설정(systemd-networkd·resolved)의 DNS와의 관계는 확인하지 않았다 |
| `accept-routes` | 다른 기기의 서브넷 경로 받기 | 바꿈 | 받은 경로가 이 NAS의 LAN과 겹치면 LAN이 끊긴다. 겹침을 계산해 경고한다 |
| `shields-up` | 들어오는 연결 막기 | 바꿈 | Tailscale 주소로 접속 중이면 경고 |
| `advertise-routes` | 서브넷 공유 | 바꿈 | CIDR 검사, LAN 서브넷 제안, 승인 상태, IP 포워딩 확인 |
| `advertise-exit-node` | 출구 노드로 제공 | 바꿈 | 승인 상태, IP 포워딩 확인 |
| `exit-node` | 출구 노드 사용 | 바꿈 | 출구 노드로 쓸 수 있는 기기(`ExitNodeOption`)의 주소만 |
| `exit-node-allow-lan-access` | 출구 노드를 쓰는 동안 LAN 접근 허용 | 바꿈 | 출구 노드를 고르면 켠다 |
| `ssh` | Tailscale SSH | 바꿈(켜면 경고) | OMV의 SSH 설정과 따로 테일넷 접근 규칙이 로그인을 정한다 |
| `auto-update` | 자동 업데이트 | 바꿈(켜면 경고) | tailscaled가 apt를 직접 돌리므로 시스템 업데이트 작업과 apt 잠금이 겹칠 수 있다 |
| `update-check` | 업데이트 알림 | 바꿈 | |
| `webclient` | 웹 관리 화면(포트 5252) | 바꿈(고급) | |
| `snat-subnet-routes` | 서브넷 경로 SNAT | 바꿈(고급) | |
| `stateful-filtering` | 상태 기반 필터링 | 바꿈(고급) | |
| `netfilter-mode` | 방화벽 규칙 관리 | 읽기 전용 | 잘못 바꾸면 Docker·OMV 방화벽과 충돌한다 |
| `operator` | 운영자 계정 | 읽기 전용 | 값이 있으면 "root 없이 Tailscale을 바꿀 수 있는 계정"으로 경고한다 |
| `relay-server-port`, `relay-server-static-endpoints` | | 나중 | 피어 릴레이 서버 |
| `report-posture`, `advertise-connector`, `nickname`, `accept-risk` | | 제외 | |

## 호환 후보 플러그인

"설치"는 이 NAS에 설치되어 있는지를 뜻한다. 설치된 플러그인을 먼저 구현한다.

| 패키지 | 저장소 | OMV 8 버전 | 설치 | RPC → 쓸 만한 메서드 (역할) | 항목 |
|---|---|---|---|---|---|
| openmediavault (코어) | 공식 | 8.5.11 | O | `FileSystemMgmt`, `Smart`, `Network` (위 표, 모두 admin) | 용량, SMART, 온도, 네트워크 |
| openmediavault-compose | omv-extras | 8.2.2 (지금 8.2.7) | O | `Compose.getContainers`/`getContainersTerm` (모두), `getFileList`/`getFile`/`setFile`/`deleteFile`/`importChanges`/`getGlobalEnv`/`setGlobalEnv`/`doCommand`/`doCommandList` (admin, compose 파일), `getContainerList`/`getServicesList`/`getStats`/`getImages`/`getVolumes`/`getNetworks`/`doContainerCommand`/`doPrune`/`clearCacheFiles` (admin) | 컨테이너, 컨테이너 관리자 |
| openmediavault-cputemp | omv-extras | 8.2.2 | O | `CpuTemp.get`/`get2`~`get4`/`getSensors` (모두, lm-sensors 사용) | 온도 |
| openmediavault-mergerfs | omv-extras | 8.0.3 | O | `Mergerfs.getList`/`getPoolPaths` (admin) | 용량 |
| openmediavault-bcache | 공식 | 8.0.2 | O | `bcache.getCacheStatistic`/`getBackingStatistic` (admin) | 용량 |
| openmediavault-kvm | omv-extras | 8.3.4 | O | `Kvm.getVmNameStateList`/`getLxcNameStateList`/`getVirtTop` (admin) | 가상 머신·LXC (목록 밖, 후보) |
| openmediavault-tempmon | omv-extras (OMV 8 신규) | 8.0.4 | X | `TempMon.getAll` (모두): 사용자 정의 센서 스크립트 값, `getSensorsList` (admin): 센서 이름 | 온도 |
| openmediavault-zfs | omv-extras | 8.1.1 | X | `zfs.getPoolHealth`/`getPoolStatus`/`listPools`/`getScrubStatus`/`getArcStats` (admin) | 용량 |
| openmediavault-md | 공식 (코어와 별도 패키지) | 8.1.6 | X | `MdMgmt.getList`/`getDetail` (admin): RAID 상태 | 용량 |
| openmediavault-lvm2 | 공식 | 8.0.3 | X | `LogicalVolumeMgmt.getVolumeGroupsList`/`getLogicalVolumesList` (admin) | 용량 |
| openmediavault-snapraid, -snapraid-aio | omv-extras | 8.0.3 / 8.1 | X | `SnapRaid.getArrayList`/`getDriveList` (admin). 상태 조회는 명령 실행 메서드(`executeCommand`)를 거치므로 읽기 provider에서는 쓰지 않는다 | 용량 |
| openmediavault-luksencryption | omv-extras | 8.1.6 | X | `LuksMgmt.getContainersList` (admin): 열림·잠김 상태 | 용량 |
| openmediavault-remotemount | omv-extras | 8.1.10 | X | `RemoteMount.getList` (admin) | 용량 |
| openmediavault-podman | 공식 | 8.0.1 | X | `Podman.containerList`/`containerStats`/`podList`/`podStats`/`imageList`/`volumeList` (admin). `containerList`는 `-a` 없이 실행해 실행 중인 컨테이너만 나오는 것으로 보인다(미확인) | 컨테이너 |
| openmediavault-k8s | 공식 | 8.2.7 | X | `Kubectl.getList`/`getStats`/`getEvents`, `Crictl.images` (admin). k3s/containerd이며 Docker와 별개 | 컨테이너 (별도 런타임) |
| openmediavault-microvm | omv-extras (OMV 8 신규) | 8.0.0 | X | `MicroVm.getVmList`/`getVmNameStateList` (admin) | 가상 머신 (후보) |
| openmediavault-nut | 공식 | 8.0.7 | X | `Nut.getStats`/`getVariables` (admin): UPS 부하·배터리 | UPS (목록 밖, 후보) |
| openmediavault-hddfanctrl | omv-extras | 8.0.3 | X | `HddFanCtrl.getHddList`/`getFansList` (admin): 팬·디스크 설정만, 온도 값은 없는 것으로 보인다(미확인) | 온도 (약함) |
| openmediavault-wireguard | omv-extras | 8.0.3 | X | `Wireguard.getTunnelList`/`getClientList` (admin): 설정만, 실시간 핸드셰이크·트래픽 없음 | 네트워크 (약함) |
| openmediavault-iperf3 | omv-extras | 8.0 | X | `iPerf3.getJobList`/`getLog` (admin). 측정 실행은 조작이다 | 네트워크 (약함) |

### 쓰지 않거나 OMV 8에 없는 것

- 그래프만 주는 플러그인: openmediavault-diskstats (설치됨, `CollectdDisk.enumerate`는 내부에서 admin 전용 RPC를 호출하고 결과는 PNG 그래프용), 코어 perfstats/collectd
- 설정만 있는 플러그인: usbbackup, snmp, writecache, tgt, nvmetcp, autoshutdown, wol
- OMV 8에서 빠짐: omv-extras의 diskclone, downloader, flashmemory / 공식 openmediavault-s3
- 저장소 보관(archived): openmediavault-sensors, docker-gui, docker, minidlna-docker
- 아직 OMV 8용으로 배포되지 않음: openmediavault-bcachefs, openmediavault-pwmfan
- Portainer·Yacht 설치 기능: compose 플러그인에는 Portainer 스택을 옮겨오는 `importPortainerStacks`만 남아 있다(설치 기능이 없어진 것은 메서드가 없다는 점으로 추정)
- openmediavault-imagecheck: omv-extras 저장소에 올라 있지만 소스가 조직 밖(`hackitz/openmediavault-imagecheck`)에 있다. RPC는 확인하지 않았다

## 컨테이너 런타임: Docker 우선

- OMV 코어에는 컨테이너 RPC가 없다
- compose 플러그인은 자기 설정의 `podman` 값에 따라 Docker 또는 Podman(`DOCKER_HOST=unix:///run/podman/podman.sock`)을 조회한다. 메서드는 같다. Podman 지원은 실험적 기능이다(플러그인 변경 이력 기준, 도입 버전은 미확인)
- 공식 openmediavault-podman 플러그인은 Podman 전용이고 모든 메서드가 admin이다. compose 플러그인과 함께 설치할 수 있는지는 확인하지 못했다
- 지원 순서
  1. compose 플러그인 + Docker: 검증 대상
  2. compose 플러그인 + Podman: 같은 provider로 동작할 것으로 보이지만 미검증으로 표시한다
  3. 공식 podman 플러그인 provider: 필요해지면 추가할 후보
- 런타임 이름은 `getContainers` 첫 행의 `name`(`Docker`/`Podman`)으로 판단한다

## OMV 플러그인 RPC와 독립 CLI·소켓 비교

컨테이너처럼 root 권한이 필요한 정보를 OMV 플러그인 RPC로 가져올지, Docker CLI·소켓을 직접 쓸지 비교한 결과다.

| | OMV 플러그인 RPC | 독립 CLI·소켓 직접 접근 |
|---|---|---|
| 필요 권한 | 없음. 로그인 사용자의 OMV 세션으로 호출 | 서비스 계정을 `docker` 그룹에 넣어야 한다. `docker` 그룹은 root와 같은 권한이라 대시보드가 뚫리면 호스트 전체가 넘어간다. rootful Podman 소켓(`/run/podman`)은 일반 사용자가 열 수 없다 |
| 역할 구분 | OMV가 처리 (`getContainers`는 모두, 상세는 admin) | 백엔드가 역할별 노출 범위를 따로 구현해야 한다 |
| Docker·Podman | 플러그인 설정 하나로 둘 다 | 런타임마다 구현하거나 Docker 호환 API에 의존 |
| 정보량·속도 | 일반 사용자에게는 이미지·이름·상태만. PHP 프로세스와 CLI를 거쳐 느리고, 플러그인 캐시 설정의 영향을 받는다 | Engine API JSON으로 풍부하고 빠르다 |
| 의존성 | 플러그인과 로그인 세션이 필요하다. 플러그인 API가 바뀌면 따라가야 한다 | OMV와 무관하게 동작한다 |
| 조작 | "조작은 OMV RPC로" 규칙과 맞는다 | 규칙과 충돌한다. OMV 화면과 상태가 어긋날 수 있다 |

둘 다 지원하면 플러그인이 없는 환경까지 다룰 수 있다. 대신 테스트 조합이 두 배가 되고, 권한 상승 경로가 생긴다.

**결론**

- 권한이 필요 없는 직접 읽기(`/proc`, `/sys`)는 1차 출처로 쓴다
- root가 필요한 정보(SMART, SATA 디스크 온도, 컨테이너)는 OMV RPC로만 가져온다(디스크 전체 스캔은 예외, 위 "원칙")
- Docker·Podman 소켓을 직접 읽는 provider는 만들지 않는다. provider 구조이므로 포크해서 쓰는 사람이 직접 추가할 수는 있다
- compose 플러그인이 없는 환경에서는 컨테이너 창·위젯을 숨기고 "compose 플러그인 필요"로 안내한다
