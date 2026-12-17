# 마루 NAS 문서

마루 NAS는 OpenMediaVault 8 위에 올리는 데스크톱형 웹 대시보드입니다. 처음 설치한다면 저장소 README의 [빠른 시작](https://github.com/steamb23/maru-nas/blob/main/README.ko.md#빠른-시작)부터 따라 해 주세요. 이 문서는 설치한 뒤 운영하면서 찾아보는 내용을 담습니다.

## 설치와 운영

| 문서 | 내용 |
|---|---|
| [설치](install.md) | 요구 사항과 OMV 버전별 차이, 빌드 도구, 설치 스크립트의 흐름과 설치되는 파일, 다시 설치, 자동화, 제거 |
| [설치 옵션](install-options.md) | `install.sh`의 모든 옵션 |
| [업그레이드](upgrade.md) | SSH로 업그레이드, 대시보드에서 업그레이드 |
| [리버스 프록시](reverse-proxy.md) | 수신 방식, 프록시 요구 사항, Caddy 설치와 예시 |
| [설정](configuration.md) | `/etc/default/maru`의 모든 항목, 웹에서 바꾸는 값, 백업, OMV 워크벤치 열기 |

## 기능

| 문서 | 내용 |
|---|---|
| [설정 앱](settings-app.md) | 설정 앱의 페이지와 권한 |
| [파일 탐색기](files.md) | 홈 폴더와 공유 폴더 둘러보기, 올리기·내려받기, 휴지통, 옮기기와 복사 |
| [웹 터미널](terminal.md) | 대시보드 창 안의 SSH 셸 |
| [시스템 업데이트](system-updates.md) | 업데이트 확인과 모두 설치, 작업 진행과 결과 알림 |
| [컨테이너 관리자](container-manager.md) | compose 파일 편집, 올리기·내리기·다시 시작 같은 명령, 로그, 컨테이너 보기, 전역 환경 변수 |
| [디스크 용량 분석](disk-usage.md) | 전체 스캔과 내 권한으로 스캔, 결과 보기, 파일 정리, 스캔 기록, 누가 결과를 보나 |
| [디스크 건강](disk-health.md) | 디스크 목록, 디스크마다의 SMART 상세 정보, 디스크가 깨어나는 경우 |
| [Tailscale](tailscale.md) | 연결과 로그인, 기기 목록, 설정 바꾸기, 서브넷 공유와 출구 노드 |
| [애드온 패키지](addons.md) | 저장소 밖에서 만든 애드온의 설치와 권한 검토, 끄기와 제거 |

## 보안

| 문서 | 내용 |
|---|---|
| [권한 도우미](helper.md) | 사용자 권한·root 권한이 필요한 일을 맡는 서비스와 그 보안 설계 |
| [보안 강화 모드](security.md) | 민감한 기능 앞의 비밀번호 재확인과 2차 인증(패스키, 인증 앱, 복구 코드) |
| [패스키로 로그인](passkey-login.md) | 비밀번호 없이 패스키로 로그인하기와 그 한계 |

## 애드온 개발

| 문서 | 내용 |
|---|---|
| [애드온 개발](addon-dev.md) | 동작 방식, 준비물, 빠른 시작, 개발 서버 |
| [manifest](addon-manifest.md) | `manifest.json`의 모든 필드와 규칙 |
| [화면 만들기](addon-frontend.md) | 진입 HTML, SDK API, 창과 위젯, 프레임의 제약, TypeScript + Vite |
| [애드온 백엔드](addon-backend.md) | Go SDK, OMV 부르기, 다른 언어를 위한 프로토콜, 개발, 제약, 설치본 백엔드의 샌드박스 |
| [묶기와 배포](addon-packaging.md) | 패키지 파일 구성과 한도, `maru-addon` CLI, 버전과 업데이트 |
| [애드온 보안](addon-security.md) | 대시보드가 막는 것과 막지 못하는 것, 허용하지 않는 메서드, 백엔드의 위험 |

이 문서는 저장소의 `docs/ko/`에서 GitHub로 그대로 읽을 수 있고, [Zensical](https://zensical.org/)로 만든 [문서 사이트](https://steamb23.github.io/Maru-NAS/ko/)로도 볼 수 있습니다. 사이트는 보통 최신 릴리스(`stable`) 기준이고, 개발 중인 내용은 [`main`의 docs/ko/](https://github.com/steamb23/maru-nas/tree/main/docs/ko)에 먼저 반영됩니다. 릴리스 사이에는 사이트에 `main`의 문서가 먼저 올라가 있을 수 있습니다. 고치는 방법은 [CONTRIBUTING.ko.md](https://github.com/steamb23/maru-nas/blob/main/CONTRIBUTING.ko.md)의 "문서"에 있습니다.
