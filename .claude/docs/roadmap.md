# 로드맵

나중에 개발할 기능 목록입니다.

## 파일 탐색기

1단계(처음 보이는 폴더, 이름을 먼저 읽는 목록과 가상 스크롤, 내려받기, 올리기), 2단계(폴더 만들기, 이름 바꾸기, 삭제와 trash-put 호환 휴지통, 디스크 휴지통 만들기, 끌어 놓기, 여러 항목 고르기, 보안 강화 모드의 쓰기 전용 단계), 3단계(하위 폴더까지 찾는 검색, 미리보기 창, "OMV 공유 폴더 권한 따르기" 옵션, 아이콘 보기)는 만들었습니다(`docs/en/files.md`, 규칙은 `.claude/rules/files.md`). 남은 일입니다.

- **미리보기 넘기기**: 미리보기 창에서 같은 폴더의 이전·다음 파일로 넘깁니다(←/→).
- **검색 결과에서 쓰기 작업**: 찾은 항목을 바로 끌어 옮기거나 지웁니다. 지금은 "위치 열기"로 그 폴더에 가서 합니다.
- **루트 파일시스템의 공유 폴더**(openmediavault-sharerootfs, 예: `/kvm`): 도우미의 기준 디렉터리(홈과 `/srv` 아래 마운트) 밖입니다. root가 정하는 도우미의 추가 기준 경로 설정으로 엽니다. `install.sh`가 묻고 도우미 유닛의 `ReadWritePaths`에도 더하며, `/`는 받지 않습니다. mergerfs 풀(`/srv/mergerfs/<이름>`)은 이미 기준 안에 있습니다.

## 웹 터미널의 sshd 쪽 보강

OMV SSH 설정의 추가 옵션에 `AuthenticationMethods publickey,keyboard-interactive`를 두고 root가 PAM OTP를 설정하면, 도우미의 임시 키만으로는 들어갈 수 없으므로 maru가 뚫려도 OTP가 필요합니다. maru의 keyboard-interactive 중계 확인이 남아 있습니다. 보안 강화 모드(`docs/en/security.md`)는 maru가 확인하므로 maru 자체가 뚫린 경우는 막지 못하며, 이 보강이 그 부분을 채웁니다.

## 웹에서 가동 설정 바꾸기

설정 앱의 서버 페이지에서 `/etc/default/maru`의 가동 설정을 바꾸고 서비스를 다시 시작합니다. 권한 도우미의 root 권한 상승(OMV 관리자이면서 상승 그룹에 속한 사용자가 비밀번호를 다시 입력)을 쓰고, 도우미에 허용된 키 변경과 재시작만 하는 root 연산을 더합니다(`.claude/docs/helper.md`의 "root 연산을 더할 때"). 수신 주소는 프록시 설정과 어긋나 접속이 끊길 수 있으므로 웹에서 바꾸지 않습니다.

- 대시보드에서 업그레이드(`.claude/docs/upgrade.md`)의 업그레이드 서비스가 root로 설치기를 실행하는 경로를 함께 쓸 수 있습니다. 설정 값을 설치기 옵션으로 넘기고 설치기가 검사합니다.

## 프로세스 조작

시스템 정보 창의 프로세스 표에서 프로세스를 종료합니다. 목록(관리자 전용)은 읽기 전용으로 만들어 두었습니다. 서비스 계정은 다른 사용자의 프로세스에 신호를 보낼 권한이 없으므로, 어떤 경로로 할지부터 정합니다.

## 컨테이너 관리자

1단계(compose 플러그인 Files 탭: 프로젝트 표, 구문 강조 편집기, 만들기·저장·삭제·파일에서 다시 읽기, 전역 환경 변수, compose 명령과 다시 시작, 파일 검사·컨테이너 목록·로그)와 컨테이너 보기(모든 컨테이너 표, CPU·메모리와 그 실시간 갱신, 시작·정지·다시 시작·일시 정지·재개·삭제, 로그, 상세 정보, 정지된 컨테이너 모두 지우기)는 만들었습니다(`docs/en/container-manager.md`, 설계는 `.claude/docs/addons.md`의 "컨테이너 관리자"). 다음 단계는 워크벤치의 compose 플러그인 화면을 이 앱의 사이드바로 점진적으로 흡수하는 일입니다. 시안(A1 사이드바, B·C 배치, 범위표 R)은 Design 캔버스에 있습니다.

- **이미지·네트워크·볼륨 보기**: 사이드바에 "준비 중"으로 둔 구역(`ContainerManagerWindow.tsx`의 `SOON`)을 채웁니다. 구역마다 기본 보기(`Base`)에 종류를 더하고, 표 부품(`tableParts.tsx`)·도구 막대·행 메뉴·출력 대화상자(`OutputDialog.tsx`)·`useLoad`를 프로젝트·컨테이너 보기와 함께 씁니다. 후보 RPC(모두 admin)는 `getImages`·`doDockerImageCmd`, `getNetworks`·`doDockerNetworkCmd`·`setNetwork`·`doNetworkConnect`, `getVolumes`·`doDockerVolumeCmd`·`setVolume`이고 목록마다 `…Bg` 판이 있습니다. 목록이 compose 플러그인의 캐시를 거치면 조작 뒤 `clearCacheFiles`를 부릅니다(컨테이너 보기와 같습니다).
    - 이 메서드들도 파라미터를 검사하지 않고 셸 명령을 만드는 것이 있으므로(`data-sources.md`의 "조작에 쓴 출처") 명령은 고정값, 이름·id는 형식 검사와 지금 목록에 있는지 확인한 값만 보냅니다(컨테이너 보기와 같습니다). 지우는 조작(이미지·볼륨·네트워크 삭제, 나머지 `doPrune`)은 확인을 받고, 오래 걸리면 서버 백그라운드 작업(`jobs.KindCompose` 또는 새 종류)으로 돌립니다.
- **컨테이너 보기의 남은 조작**: 컨테이너 셸 열기와 로그 실시간 따라가기는 하지 않았습니다. "컨테이너" 앱은 창·위젯과 일반 사용자 조회(`Compose.getContainers`는 모든 사용자)가 필요해 합치지 않고 관리자용 연결 단추만 두기로 했습니다(2026-11-29).
- **compose 서비스 보기**: 프로젝트 안의 서비스마다 시작·정지·로그(`getServicesList`·`doServiceCommand`·`getServiceLog`)를 표의 행 펼치기나 편집기 옆 패널로 보입니다.
- **예제와 가져오기**: 워크벤치의 예제(`getExampleList`·`setExample`)로 새 프로젝트를 만들고, 디스크에 있는 compose 폴더를 가져옵니다(`importExistingFolder`·`doImportExistingFolder` 등).
- **설정 파일과 Dockerfile**: compose 플러그인의 Configs(`getConfigList` 등)와 Dockerfiles(`getDockerfileList` 등) 탭을 같은 편집기로 다룹니다.
- **Podman 확인**: compose 플러그인을 Podman으로 쓰는 경우를 VM에서 확인하고, 될 때까지 문서의 한계에 미검증으로 둡니다.
