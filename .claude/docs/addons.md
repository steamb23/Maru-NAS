# 애드온 구조

기능(시스템 정보, 저장소, 온도, 네트워크, 컨테이너 등)을 같은 계약으로 만들기 위한 설계다. 각 기능은 창과 바탕화면 위젯 중 하나 이상의 보기로 보여 주고, 필요하면 상태를 바꾸는 조작(컨테이너, OMV 서비스, 전원)을 둔다. 항목별 데이터 출처는 [data-sources.md](data-sources.md)를 본다.

데이터·조작이 없는 셸 기능("모든 앱", 바로가기, OMV 웹 UI를 새 탭으로 여는 링크 앱)은 애드온이 아니다. 링크 앱은 `windows/apps.ts`의 `kind: 'link'`이며 `.claude/rules/frontend-shell.md`의 "바로가기와 모든 앱"을 본다.

범위는 아래 세 층이다.

1. **애드온 계약**: 애드온이 무엇을 필요로 하고 무엇을 호출하는지 선언하는 manifest, provider, capability
2. **내장 애드온**: 저장소 안에 소스로 들어 있고 함께 빌드되는 애드온. 이 문서의 나머지는 대부분 내장 애드온 이야기다
3. **애드온 패키지**: 저장소 밖에서 만들어 관리자가 설치하는 애드온. 같은 계약(레지스트리, capability, 조작 경로)에 런타임으로 더하고, 프론트는 샌드박스 iframe, 백엔드는 별도 프로세스다. 설계는 [addon-packages.md](addon-packages.md)

## 애드온 계약

### manifest

애드온마다 하나씩 둔다. Go 코드 곳곳에 흩어 두지 않고 직렬화할 수 있는 데이터 구조(`api.Manifest`)로 정의한다. 런타임 선언형 애드온이 생기더라도 같은 구조를 그대로 읽을 수 있게 하려는 것이다.

| 필드 | 내용 |
|---|---|
| `id` | 고유 이름(`storage`, `containers` 등). 창·위젯 종류 식별자와 같다 |
| `title`, `icon` | 창 제목·위젯 이름의 번역 키(`en.json`), freedesktop 아이콘 이름(리졸버로 해석). 없는 키·아이콘은 tsc가 잡는다 |
| `views.window` | 창 보기. 기본(`defaultSize`)·최소(`minSize`) 크기(픽셀) |
| `views.widget` | 위젯 보기. 기본(`defaultSize`)·최소(`minSize`)·최대(`maxSize`) 크기(그리드 칸, `cols`·`rows`). 최소·최대가 없으면 그 방향으로는 기본 크기에 고정된다. 한 변은 1~12칸(`addons.MaxWidgetSpan`) |
| `requires.plugins` | 필요한 OMV 플러그인 패키지 이름. 비어 있으면 플러그인 없이 동작한다. `internal/addons`의 `knownPlugins` 표에 있는 이름만 쓸 수 있다 |
| `requires.admin` | admin만 쓸 수 있는지 여부 |
| `requires.tools` | 필요한 외부 실행 파일 이름(내장 전용). `internal/addons`의 `knownTools` 표에 있는 이름만 쓸 수 있다. 아래 "capability 감지" |
| `rpc.read` | 호출하는 읽기 전용 OMV RPC (`Service.method`) |
| `rpc.write` | 호출하는 상태 변경 OMV RPC. 조작(`actions`)만 부른다 |
| `root` | 조작이 부르는 권한 도우미 root 연산 이름(내장 전용, 예: `tailscale.set`). 아래 "조작"의 `Root` |
| `actions` | 상태를 바꾸는 조작(`name`, `admin`, `confirm`). 구현은 `Addon.Actions`. 아래 "조작" |

레지스트리(`addons.NewRegistry`)는 등록할 때 manifest를 검사한다: id 형식(소문자·숫자·`-`)과 중복, 보기 1개 이상(창 또는 위젯), 크기(위젯은 최소 ≤ 기본 ≤ 최대), `Service.method` 형식, 같은 메서드를 읽기와 쓰기로 함께 선언하지 않기, `Session.*` 금지(로그인·로그아웃은 백엔드만 부른다), 조작 선언과 구현의 1:1 일치(내장만. 패키지는 선언만 있고 구현은 백엔드에 있다), provider 1개 이상, `requires.tools`(manifest와 provider 모두)가 `knownTools`에 있는지, `root`가 도우미의 root 범위 연산(`proto.Actions[ScopeRoot]`, 신원 확인 `id` 제외)이고 겹치지 않는지. 패키지는 `tools`·`root`를 선언할 수 없다(실행 파일을 실행할 길도, 도우미 티켓도 주지 않는다). "내장 조작이 있으면 `rpc.write`나 `root` 1개 이상"과 "`root`를 선언하면 조작이 있다"는 `builtin`의 테스트가 본다(패키지 조작은 OMV 쓰기 없이도 된다). 패키지는 `addons.Extend`가 한 건씩 더 검사한다([addon-packages.md](addon-packages.md)의 "레지스트리").

한 애드온 안에서도 출처마다 조건이 다를 수 있다(예: 온도는 hwmon은 누구나, SMART 디스크 온도는 admin). 그래서 `requires`는 "창·위젯을 쓸 수 있는 최소 조건"이고, provider별 조건은 provider가 따로 선언한다.

### provider

- 한 항목의 데이터를 한 출처에서 가져오는 구현이다. 인터페이스는 대략 다음 형태다
  - `Name()`: 출처 이름(`hwmon`, `omv-cputemp` 등). 응답에 출처로 담긴다
  - `Requires()`: 이 provider에 필요한 플러그인과 역할
  - 데이터 메서드: 요청 컨텍스트와 세션(OMV RPC 클라이언트, 역할)을 받는다
- 애드온은 provider를 우선순위대로 갖는다
  - 쓸 수 있는 것 중 첫 번째를 쓰거나, 항목에 따라 결과를 합친다
  - 합칠 때는 같은 센서·장치가 중복되지 않게 한다
- 직접 읽기 provider는 `fs.FS`를 주입받는다. `internal/addons/sysinfo`의 `Reader`(provider 이름 `proc`)와 같은 방식이다
- OMV RPC provider는 RPC 클라이언트 인터페이스를 주입받는다. 테스트에서는 가짜 클라이언트를 넣는다

### capability 감지

- 플러그인 설치 여부
  - `/usr/share/openmediavault/engined/rpc/<name>.inc` 파일이 있는지와 `/var/lib/dpkg/status`의 패키지 상태로 판단한다. 둘 다 root 없이 읽힌다
  - 백엔드 시작 시 확인하고, 로그인할 때와 일정 주기마다 다시 확인한다. 실행 중에 플러그인을 설치하거나 지운 경우를 반영하기 위해서다
  - 구현은 `addons.Detector`다. 결과를 5분 보관하고, 지난 뒤 처음 묻는 요청에서 다시 확인한다(백그라운드 고루틴 없음). 읽지 못하면 직전 결과를 유지한다
  - `.inc` 파일 이름은 패키지마다 `knownPlugins` 표에 둔다. 표에 넣을 때 `dpkg -S`로 소속을 확인한다
- 외부 실행 파일(`requires.tools`): OMV 플러그인이 없는 기능(Tailscale)이 쓰는 CLI다. `knownTools` 표가 이름마다 찾는 방법(`ToolFinder`)을 정하고, 같은 `addons.Detector`가 같은 주기로 찾아 `Plugins()`에 그 이름으로 담는다(`/api/capabilities`의 `plugins` 목록에는 넣지 않는다). dpkg와 상관없이 정한 경로에서 찾으므로 손으로 설치한 실행 파일도 된다
  - `tailscale`은 `tailscalecli.Locator.Find`다. PATH를 검색하지 않고 `/usr/bin/tailscale`, `/usr/local/bin/tailscale` 순서로 보며, 심볼릭 링크를 따라간 실제 파일과 그 위 디렉터리가 모두 root 소유이고 그룹·기타 쓰기가 없을 때만 믿는다. 처음 찾은 파일을 믿을 수 없으면 다음 경로로 넘어가지 않고 없는 것으로 본다(로그에 남긴다)
  - 애드온이 실행할 때도 감지와 같은 `Locator`를 쓴다(`cmd/maru`가 둘 다에 같은 값을 준다). 개발 서버는 `MARU_DEV_TAILSCALE`(가짜 CLI 경로, 소유자를 보지 않음)로 바꾼다(`.claude/rules/backend.md`)
- OMV 버전: 같은 `addons.Detector`가 같은 주기로 `/var/lib/dpkg/status`의 `openmediavault` 패키지 버전과 `/usr/share/openmediavault/productinfo.xml`의 코드명(`versionname`)을 읽는다. OMV `ProductInfo`와 같은 출처다. `/api/about`이 관리자에게만 주고 설정의 정보 페이지가 "버전 (코드명)"으로 보여 준다(OMV `System.getInformation`도 `version`을 관리자에게만 준다)
- 세션 역할: 로그인 응답의 `permissions.role`에서 얻은 admin 여부
- `/api/capabilities`는 두 정보를 합쳐 애드온마다 다음 값을 돌려준다. 함께 `plugins`(감지한 알려진 플러그인 목록)도 준다
  - `available`: manifest의 `requires`를 만족하고, 쓸 수 있는 provider가 하나 이상 있다
  - `reason`: `admin_required`, `plugin_missing`, `tool_missing`(패키지는 `backend_unavailable`도). 관리자 조건을 먼저 본다(일반 사용자에게 플러그인 설치 안내는 쓸모없다)
  - `sources`: 쓸 수 있는 provider 이름 목록(우선순위 순서)
- 프론트(`src/addons/capabilities.ts`)는 로그인한 동안 5분마다 가져온다. 관리자 전용은 바로가기와 "모든 앱"에서 숨기고(저장한 바로가기 목록에는 남는다), 플러그인·실행 파일 없음은 아이콘을 둔 채 창 안에 안내한다(`AddonUnavailable`. 실행 파일 없음은 필요한 이름과 찾는 위치를 보인다). 아직 받지 못했거나 요청이 실패하면 모두 그린다. 실제 차단은 백엔드가 한다
- 실제 호출이 OMV에서 `RPC service '...' not found.`(HTTP 404)로 실패하면 provider를 쓸 수 없는 상태로 바꾼다. 이 경로는 마지막 안전장치일 뿐, 감지의 기본 수단이 아니다

### RPC 허용 목록과 쓰기 허용

- 백엔드의 OMV RPC 호출(`/api/rpc` 중계, provider의 내부 호출, 조작)은 등록된 manifest의 `rpc.read`·`rpc.write`에 있는 메서드만 통과시킨다(`Registry.Classify`, 대소문자까지 정확히 일치)
- 쓰기 RPC 허용 여부는 백엔드 한 곳(상수 `addons.WritesEnabled`)에서 정한다. 지금은 켜져 있다
- 켜져 있어도 **쓰기는 조작으로만** 부른다. `/api/rpc` 중계와 `Fetch`는 쓰기를 거부한다. `Compose.doContainerCommand`처럼 파라미터를 검사하지 않고 셸 명령을 만드는 OMV 메서드가 있어서, 쓰기 파라미터는 브라우저가 아니라 애드온 Go 코드가 만들어야 한다
- 테스트(`builtin`)로 "쓰기를 선언한 내장 애드온은 조작이 있다"를 확인한다
- 역할 검사는 OMV가 최종적으로 한다. 백엔드는 `requires.admin`과 조작의 `admin`으로 불필요한 호출을 미리 막을 뿐이다

### `/api/rpc` 중계

브라우저 경로는 `/api/rpc`. 본문은 `{service, method, params}`(64KB 이하)이고, 성공하면 OMV 응답의 `response` 값을 그대로 돌려준다.

| 상황 | 응답 |
|---|---|
| 허용 목록에 없음, 쓰기 메서드 | 403 `rpc_forbidden` (OMV에 보내지 않음) |
| 메서드를 선언한 애드온을 이 사용자가 쓸 수 없음 | 403 `admin_required` / `plugin_missing` (OMV에 보내지 않음) |
| OMV 401 | 대시보드 세션을 지우고 401 |
| OMV 404 (RPC 서비스 없음) | 플러그인 감지를 다시 하도록 표시하고 502 `omv_error` |
| 그 밖의 OMV 오류, 연결 실패 | 502 `omv_error`. OMV 메시지는 로그에만 남긴다 |

- OMV에는 `updatelastaccess=false`로 호출한다. 창·위젯의 주기 요청이 OMV 세션을 연장하면 안 되기 때문이다
- params는 다시 직렬화하지 않고 그대로 넘긴다(큰 정수의 정밀도 유지)
- 내장 애드온은 이 중계를 쓰지 않고 provider 내부 호출(아래 "애드온 데이터 API")로 OMV를 부른다. 중계는 나중의 선언형 애드온 등을 위해 남겨 둔다
- 통과 경로(허용된 메서드가 실제 OMV까지 가는 경우)는 Go 테스트(omvfake)로만 검증했다

### 애드온 데이터 API

내장 애드온의 현황 데이터는 브라우저가 OMV RPC를 직접 조합하지 않고 백엔드 provider가 만든다. 출처 합치기·중복 제거(온도), 세션 사이에 공유하는 캐시(SMART)가 백엔드에 있어야 하기 때문이다.

- `addons.Addon.Fetch(ctx, Request)`가 응답을 만든다. 없으면 `GET /api/addons/{id}`는 404다. 시스템 정보 위젯은 애드온 계약 이전부터 있던 `/api/system`을 그대로 쓰고, 창은 `GET /api/addons/system-info`를 쓴다
- `Request`: `Admin`, `Sources`(capability로 계산한 쓸 수 있는 provider, 우선순위 순서. `Has(name)`), `Refresh`(`?refresh=1`, 캐시를 쓰는 애드온만 본다), `Query`(조회 파라미터. 브라우저가 보낸 값이므로 애드온이 자기가 정한 이름·값만 읽고 OMV에 넘기지 않는다. 시스템 정보의 `processes=1`·`power=1`), `RPC`, `ViaTailnet`(요청한 클라이언트 IP가 Tailscale 주소인지, 아래 "조작")
- `RPC`(`addons.RPCCaller`)는 서버가 요청마다 사용자 세션으로 만든다
  - **호출한 애드온 자신이** manifest `rpc.read`에 선언한 메서드만 부른다(`Registry.Classify`로 확인, 다른 애드온이 선언한 메서드는 거부). 쓰기는 부를 수 없다(조작에서만)
  - 항상 `updatelastaccess=false`로 부른다. 위젯 주기 요청이 OMV 세션을 연장하면 안 된다
  - OMV 401이면 provider가 오류를 삼켜도 대시보드 세션을 지우고 401로 응답한다. 404(RPC 서비스 없음)면 플러그인 감지를 다시 하게 한다
- 서버(`internal/server/addondata.go`)는 capability를 먼저 확인한다(403 `admin_required`/`plugin_missing`, OMV에 보내지 않음). `Fetch`가 실패하면 OMV 호출 실패는 502 `omv_error`, 그 밖은 500
- 세션 사이 캐시: SMART는 `smart.Cache`(하루 한 번), 서비스·컨테이너는 `addons.SharedCache`(5초, 동시 요청은 OMV 호출 하나를 함께 기다림, 조작 뒤 `Invalidate`). 사용자와 무관한 결과에만 쓴다. 프론트의 `refresh()`가 `?refresh=1`을 보내면 건너뛴다
- 응답은 모두 `api.AddonSources`(`sources`: 값을 보탠 provider, `failedSources`: 쓸 수 있었지만 실패한 provider)를 품는다. 일부 출처만 실패하면 나머지 값으로 응답하고, 모두 실패했을 때만 오류로 본다
- 프론트: `fetchAddon(id, guard, {refresh})`(`api/client.ts`)와 응답 형태 검사(`api/guards.ts`), 엔드포인트별 공유 폴러 `createSharedPoll`과 그것에 붙는 훅 `usePolledData`(`refresh()` 포함, 결과는 같은 엔드포인트의 모든 보기가 받는다)

### 조작

상태를 바꾸는 일(컨테이너 시작·정지, 서비스 켜기·끄기)은 애드온 조작으로만 한다.

- manifest `actions`: `name`(소문자·숫자·`-`), `admin`(관리자만), `confirm`(실행 전 확인). `admin`은 애드온의 `requires.admin`과 따로 정한다(컨테이너 목록은 누구나 보고 조작은 관리자만)
- 구현 `Addon.Actions[name]`: `Timeout`(0이면 1분)과 `Run(ctx, ActionRequest{Admin, Target, Input, RPC, Jobs, Root, ViaTailnet})` 또는 `Query` 중 하나(`validateActions`가 둘 다 있거나 둘 다 없으면 거절)
  - `Query(ctx, ActionRequest) (any, error)`는 결과를 돌려주는 조작이다. 쓰기로 선언해야 하는 메서드(파라미터로 셸 명령을 만드는 메서드 등)를 불러 데이터를 읽을 때 쓴다(시스템 업데이트의 `changelog`). 대상 검사·`ActionError`·시간 제한·진행 중 표시는 `Run`과 같고, 성공하면 결과를 JSON 200으로 답한다. 프론트는 `runAddonQuery(id, action, target, guard)`
  - `Target`은 브라우저가 보낸 값이다. OMV에 넘기기 전에 애드온이 형식과 존재를 검사하고, 잘못되면 `ErrInvalidTarget`
  - OMV 파라미터는 고정값과 검사한 대상으로 애드온이 만든다. 브라우저가 보낸 다른 값은 넘기지 않는다
  - `Input`(바이트 상한, 기본 0)을 켠 조작만 본문의 `input`(JSON 객체)을 받는다. 대상 하나로 나타낼 수 없는 값(컨테이너 관리자의 compose 파일 본문, 고른 프로젝트 목록)을 받는 조작만 켜고, 애드온이 모르는 필드를 거부하며 읽고(`DisallowUnknownFields`) 필드마다 검사한 뒤 OMV 파라미터를 직접 만든다. 켜지 않은 조작에 `input`이 있거나, 객체가 아니거나, 상한을 넘으면 400이다. 입력에는 비밀 값(환경 변수 파일)이 들어 있을 수 있으므로 오류 문구·로그에 넣지 않는다
  - `Polled`(기본 false)는 화면이 켜 둔 동안 주기적으로 부르는 읽기 조작이다(`Query`만, `validateActions`가 검사. 컨테이너 관리자의 `container-stats-live`). 결과를 `SharedCache`로 세션 사이에 함께 쓰므로 조작 잠금(`inflight`)을 잡지 않고(같은 빈 대상의 새로 고침·정리가 몇 초마다 409를 받지 않게), 성공한 호출은 감사 로그에 남기지 않는다(실패는 남긴다). OMV 상태를 바꾸는 조작에는 켜지 않는다
  - 시작하지 않고 거절할 이유가 있으면 `*ActionError{Status, Code}`(예: 409 `config_dirty`). 화면에 보일 설명은 `Detail`(응답의 `detail`, 컨테이너 관리자의 `compose_rejected`)에 담는다. `Detail`은 `Error()`에 들어가지 않아 서버 로그에 남지 않는다
  - `RPC`는 그 애드온이 선언한 읽기·쓰기를 부를 수 있다(`updatelastaccess=false`)
  - `Jobs`(`addons.JobStarter`)는 요청한 세션으로 서버 백그라운드 작업을 시작한다(`internal/jobs`). 시작하고 바로 돌아오며 작업은 서버가 끝까지 지켜본다. 세션 ID를 애드온에 넘기지 않으려고 세션에 묶인 시작기를 준다. 거절은 `*ActionError`(409 `job_busy`·`apt_locked`·`config_dirty`). `Busy()`는 작업이 진행 중인지다(apt 잠금을 함께 쓰는 조작이 겹치지 않게 거절할 때)
  - `Root`(`addons.RootCaller`, 내장 전용)는 manifest `root`에 밝힌 권한 도우미 root 연산을 요청한 세션의 도우미 티켓으로 부른다(`server/addon_root.go`의 `rootCaller`). `Jobs`처럼 티켓을 애드온에 넘기지 않으려고 세션에 묶인 호출기를 주고, `root`를 밝히지 않은 애드온에는 nil이다. 밝히지 않은 연산은 `ErrRootNotDeclared`(프로그래밍 오류, 500)다. 도우미 오류는 호출기가 `*ActionError`로 바꾼다: 상승하지 않음 403 `elevation_required`, 상승할 수 없는 계정 403 `elevation_not_allowed`, 도우미 없음 503 `helper_unavailable`, 티켓 없음·만료 409 `helper_reauth`, 연산 오류는 그 코드(Tailscale은 503 `tailscale_unavailable`, 502 `tailscale_failed`, 409 `tailscale_manual`), 시간 초과 504 `action_timeout`. `root`를 밝힌 애드온의 조작은 서버가 시간 제한을 70초 이상으로 늘린다(도우미 클라이언트보다 길게 기다려 결과를 잃지 않게)
    - 프론트는 `elevation_required`를 받으면 `withElevation`(`shell/elevationDialog.tsx`)이 권한 상승 대화상자를 열고 상승한 뒤 같은 요청을 한 번 더 보낸다. 다시 시작 예약과 함께 쓴다
    - 상승할 수 없는 관리자(OMV 내장 `admin` 등)와 도우미가 없는 설치는 읽기만 한다. 화면은 `/api/helper`의 `state`·`canElevate`로 미리 알고 조작을 막은 채 이유를 보인다
  - `ViaTailnet`은 요청한 클라이언트 IP(믿는 프록시 헤더 기준, `clientIP`)가 Tailscale 주소(`100.64.0.0/10`, `fd7a:115c:a1e0::/48`, `proto.IsTailscaleIP`)인지다. Tailscale 연결을 끊을 수 있는 조작의 확인에서 "이 화면의 연결이 끊긴다"를 강조할 때 쓴다. 다른 기기의 서브넷 경로나 출구 노드를 거쳐 LAN 주소로 들어온 요청은 알 수 없으므로 거짓이어도 안전하다는 뜻은 아니다
- OMV 백그라운드 작업: `execBgProc`·`callMethodBg`를 쓰는 메서드는 상태 파일 이름만 바로 돌려준다. `addons.WaitBg`가 `Exec.isRunning`(관리자 전용, 끝난 상태 파일을 지움)을 500ms마다 불러 끝날 때까지 기다린다. 실패는 OMV가 `Exec.isRunning`에서 예외로 알려 주므로 `ErrActionFailed`, 시간 초과는 `ErrActionTimeout`이다. 시간 초과나 백엔드 재시작 때 OMV 쪽 작업은 계속 돌고 상태 파일은 남는다
  - 출력이 필요하면 `addons.ReadBg`가 `Exec.getOutput{filename, pos, length: 512KiB}`로 끝까지 읽고 앞에서부터 상한까지 돌려준다. OMV는 작업이 끝나고 출력을 다 읽어야 파일을 지우므로 상한을 넘은 뒤에도 끝까지 읽고 버린다. 실패하면 OMV 오류를 감싸지 않고 돌려주므로 호출한 쪽이 문구로 가리고 문구는 로그에만 남긴다
- API: `POST /api/addons/{id}/actions/{action}`, 본문 `{target, input?}`(4KB + 그 조작의 `Input` 상한 이하), 성공하면 204(`Query`면 결과와 200)

| 상황 | 응답 |
|---|---|
| 애드온·조작 없음 | 404 |
| capability 없음, 조작의 `admin`인데 관리자가 아님 | 403 `admin_required` / `plugin_missing` (OMV에 보내지 않음) |
| 같은 (애드온, 대상)에 진행 중인 조작(`Polled` 조작은 잠그지 않음) | 409 `action_busy` |
| 잘못된 대상 | 400 `bad_request` |
| `ActionError` | 그 상태와 코드 |
| 백그라운드 작업 실패 | 502 `action_failed` |
| 시간 초과 | 504 `action_timeout` |
| OMV 401 | 대시보드 세션을 지우고 401 |
| 그 밖의 OMV 오류 | 502 `omv_error` |

- 브라우저 연결이 끊겨도 백엔드는 `Timeout`까지 기다린다. OMV 쪽 작업은 어차피 계속 돌므로, 끝날 때까지 진행 중 표시를 유지해 같은 조작이 겹치지 않게 한다
- 로그는 `user/addon/action/target/result`만 남긴다(`Polled` 조작은 실패만). OMV 오류 메시지는 별도 줄로 남기고 브라우저에 넘기지 않는다(trace는 클라이언트가 버린다)
- 프론트(`addons/common/`)
  - 상태: `actionState.ts`(대상별 running → settling → 해제 또는 error, 확인은 한 번에 하나). 성공한 대상은 새 현황 응답(`settle`)까지 잠가 둔다. `settle`에 결과 판정(`SettleCheck`)을 넘기면 결과 상태에 이른 대상만 풀고, 이르지 않아도 `SETTLE_TIMEOUT_MS`(15초)가 지나면 푼다
  - 실행: `useAddonActions(id, onDone)`. manifest의 `confirm`이면 확인을 열고, 아니면 바로 실행한다. 성공·실패 모두 `onDone`(보통 `refresh`)을 부른다
  - 화면: `RowActions.tsx`
    - 행 버튼(`RowActionButtons`)과 우클릭 메뉴(`actionMenuItems`) 모두 같은 확인 모달(`ActionConfirmDialog`)을 연다. 창 범위 `Modal`이라 그 창 본문만 막고, 취소에 포커스하며 Esc·배경 누르기는 취소다. 확인 중인 행 버튼은 눌린 모양으로 둔다
    - 실패는 행 아래(`RowActionPanel`)에 오류 코드별 문구로 보여 준다
  - 조작 버튼은 관리자에게만 보여 준다. 위젯에서는 조작하지 않는다(위젯은 끌어서 옮기는 요소라 잘못 누르기 쉽다)

## 보기: 창과 위젯

애드온은 창과 바탕화면 위젯 중 하나 이상의 보기를 갖는다. 위젯은 한눈에 보는 요약이고, 창은 자세한 화면이다. 위젯을 누르면 같은 애드온의 창을 연다(창 보기가 있을 때).

### 위젯은 창 시스템과 분리한다

- 위젯은 바탕화면 위의 별도 레이어에 그리드 칸 단위로 붙인다. 위젯끼리 겹치지 않으며 작업표시줄·z-order·타일링·최소화가 없다
- 창 저장소(`windows[]`)와 창 컴포넌트에 위젯용 분기를 넣지 않는다
- 공유는 아래층에서만 한다: provider, `/api/*`, `poller.ts`, 포인터 드래그 같은 공통 훅
- 검토 후 쓰지 않은 방식: 창을 "고정"하면 작업표시줄에서 빠지고 창 버튼이 숨겨져 위젯처럼 쓰는 방식
  - 작업표시줄 순서와 드래그 정렬, 등장·퇴장 애니메이션, z-order, 타일링·타일 그룹, 로그아웃 시 창 닫기 규칙마다 예외가 생긴다
  - 창은 자유 배치와 겹침을 전제로 하므로 그리드 배치·겹침 방지를 창 시스템 안에 넣기 어렵다
  - 창 화면을 작게 줄이면 위젯처럼 보이지 않아 결국 작은 화면을 따로 만들게 된다

### 위젯 시스템

#### 그리드와 화면 크기

- 칸은 80px, 칸 사이 8px, 데스크톱 영역 가장자리와 12px(`widgets/grid.ts`의 `CELL`, `GAP`, `PADDING`)
- 그리드는 데스크톱 영역(작업표시줄 제외)의 **오른쪽 위**를 기준으로 한다. 배치는 `{addon, right, top, cols, rows}`이고 `right`는 오른쪽 끝에서 위젯 오른쪽 끝까지의 칸 수다
  - 브라우저 너비가 바뀌어도 위젯은 오른쪽에 붙어 있고, 바탕화면 아이콘(왼쪽)과 떨어져 있다
  - 위젯끼리 겹치는지가 화면 크기와 무관하게 정해지므로 백엔드도 겹침을 검사할 수 있다
- **저장 배치와 화면 배치를 나눈다**(`widgets/layout.ts`)
  - 저장 배치: 사용자가 놓은 자리. 서로 겹치지 않는다
  - 화면 배치(`fitLayout`): 지금 그리드와 아이콘 영역에 맞춘 자리. 저장 자리에 그대로 놓을 수 있는 위젯을 먼저 놓고, 나머지는 저장 자리에서 가장 가까운 빈칸에 놓는다. 빈칸이 없으면 숨긴다. 저장 배치는 바꾸지 않으므로 화면을 다시 넓히면 원래 자리로 돌아간다
  - 사용자가 옮기거나 크기를 바꾸거나 추가한 위젯만 저장 배치를 바꾼다(`commitPlacement`). 그 자리가 화면이 좁아 밀려난 위젯의 저장 자리를 덮으면, 밀려난 위젯은 지금 보이는 자리로, 그 자리도 다른 저장 자리와 겹치면 그리드 바로 아래로 옮긴다
- 모바일 셸(휴대폰 화면)은 칸에 놓지 않고 저장 배치를 위쪽 줄부터, 같은 줄에서는 오른쪽부터 읽은 순서로 바로가기 아래 한 열에 쌓는다(`readingOrder`). 높이만 칸 크기를 따르고, 옮기기·크기 조절은 하지 않는다. 모바일에서 추가한 위젯은 저장 배치의 맨 아래에 붙여(`appendBelow`) 열의 맨 뒤에 온다. 상세는 `.claude/rules/frontend-shell.md`의 "모바일 셸"

#### 바탕화면 아이콘과의 관계

- 바탕화면 아이콘은 사용자가 고른 바로가기다(`.claude/rules/frontend-shell.md`의 "바로가기와 모든 앱")
- 아이콘 목록(`.desktop-icons`)의 크기를 ResizeObserver로 재서, 조금이라도 걸치는 칸을 예약 칸으로 뺀다(`reservedCells`). 위젯은 예약 칸에 놓이지 않는다
- 바로가기 수가 바뀌거나(추가·제거, capability로 숨김) 화면 높이가 바뀌어 아이콘 열 수가 바뀌어도 다시 잰다
- 위젯은 바로가기 목록을 불러온 뒤에 그린다(`iconsReady`). 아이콘 영역을 모르는 채로 그리면 위젯이 아이콘 자리에 놓였다가 밀려난다

#### 편집 방식

- 편집 모드 없이 평소에 바로 다룬다
- 잠금: 설정의 화면 페이지에서 켜는 사용자 설정(화면 설정의 `widgetsLocked`, 관리자 기본값 없음)이다. 배치를 바꾸는 조작을 모두 막는다
  - 옮기기·크기 조절: 끌어도 움직이지 않고 놓아도 창을 열지 않으며, 크기 조절 핸들을 그리지 않는다
  - 추가·제거: 바탕화면 메뉴의 "위젯 추가 ▸"와 위젯 메뉴의 "위젯 제거"를 비활성으로 두고 "잠김"을 보여 준다
  - 끌지 않고 누르면 창을 여는 것과 위젯 메뉴의 "열기"는 그대로다
  - 프론트만 지키는 편의 설정이다. 백엔드는 잠겨 있어도 위젯 배치 저장을 거절하지 않는다
- 이동: 위젯 안쪽을 4px 넘게 끈다. 그 전에 놓으면 클릭이며, 창 보기가 있으면 창을 연다(키보드 Enter·Space도 같다)
- 크기 조절: 창과 같은 8방향 변·모서리 핸들(`.resize-handle`, 변 6px, 모서리 14px). 끄는 변만 움직이고 반대쪽 변은 그대로다. manifest의 최소·최대와 그리드 안으로 제한한다
- 끄는 동안 위젯은 포인터를 따라가고, 놓을 칸은 가이드(`WidgetPreview`)로 보여 준다. 가이드의 모양과 등장 비율은 타일링 가이드를 따르고, 칸이 바뀌면 같은 요소가 임계 감쇠 스프링으로 새 칸을 따라간다(FLIP). 칸마다 애니메이션을 새로 시작하면 속도가 끊겨 빠르게 끌 때 멈칫거리므로, 위치와 속도를 이어 가며 requestAnimationFrame으로 transform만 바꾸고, 끄는 동안 React 렌더 없이 핸들(`moveTo`)로 움직인다. 놓을 수 없는 자리(겹침, 예약 칸)에서는 가이드를 지우지 않고 숨겨 두었다가 다시 보일 때 마지막 자리에서 이어서 미끄러지며, 이때 놓으면 원래 자리로 돌아간다
- 끄는 동안에는 위젯 레이어가 창 위로 올라온다. 평소에는 창 아래에 있다
- 추가·제거는 컨텍스트 메뉴로 한다: 빈 바탕화면 → "위젯 추가 ▸"(이미 있는 위젯은 체크·비활성, 자리가 없으면 비활성과 "자리 없음"), 위젯 → "열기"·"위젯 제거". 터치는 길게 누르기(500ms)
- 애드온마다 위젯은 하나다(백엔드도 같은 애드온의 중복을 거부한다)

#### 배치 저장

- 백엔드 상태 디렉터리의 사용자별 JSON 파일(`internal/prefs`, `<state-dir>/users/<사용자 이름>.json`). 로그아웃해도 남고 기기 사이에 공유된다
  - 새 의존성을 피하려고 SQLite 대신 JSON 파일을 썼다. `prefs.Store` 인터페이스 뒤에 두었으므로, 지표 기록 같은 시계열 데이터가 필요해지면 그때 다시 검토한다
  - 사용자 이름은 영문자·숫자·`_`·`-` 밖의 바이트를 `%XX`로 바꿔 파일 이름으로 쓴다(경로 탈출 방지). 쓰기는 임시 파일 + fsync + rename. 읽을 수 없는 파일은 `.corrupt`로 옮겨 두고 빈 설정으로 시작한다
  - 상태 디렉터리가 없으면(`-state-dir` 미지정) 메모리에만 둔다
- `GET /api/preferences`: 한 번도 저장하지 않았으면 `widgets`가 없고, 프론트는 기본 배치(시스템 정보 위젯을 오른쪽 위에)를 쓴다. 모두 지웠으면 빈 목록이다. 바탕화면 바로가기(`shortcuts`)도 같은 규칙이다(기본 목록: 시스템 정보·파일·저장소)
- `PUT /api/preferences/widgets`: 위젯 배치 전체를 바꾼다. 다른 설정은 그대로 둔다
  - 검사(`Registry.ValidateWidgets`): 위젯 보기가 있는 등록된 애드온, 애드온마다 하나, 크기는 manifest 범위 안, 좌표는 0~200칸, 서로 겹치지 않음, 64개 이하. 본문 64KB 이하, `application/json`만
  - capability(역할·플러그인)는 검사하지 않는다. 역할이나 플러그인이 바뀌어도 배치를 잃지 않게 하고, 표시 여부는 프론트가 정한다(관리자 전용은 그리지 않고, 플러그인 없음은 위젯 안에 짧은 안내)
- `PUT /api/preferences/shortcuts`: 바로가기 목록 전체(`[{app}]`, 바탕화면 순서)를 바꾼다. 다른 설정은 그대로 둔다
  - 검사(`addons.ValidateShortcuts`)는 형식만 본다: 앱 id는 애드온 id와 같은 형식, 앱마다 하나, 64개 이하. 셸 앱(`files`, `terminal`, `settings`)과 링크 앱은 프론트에만 있으므로 레지스트리로 검사하지 않는다. 지금 없는 id(꺼지거나 지운 애드온 패키지)는 프론트가 지우지 않고 그리지만 않는다. capability도 위젯과 같은 이유로 보지 않는다
  - 객체 목록으로 둔 것은 나중에 폴더·OMV 페이지 바로가기를 필드만 더해 담기 위해서다
- `PUT /api/preferences/appearance`: 화면 설정(`{theme, wallpaper, animations, taskbarAlign, widgetsLocked}`) 전체를 바꾼다. 빈 값은 관리자 기본 화면을 따른다. 바탕화면 이미지는 `…/wallpaper-image`로 따로 올리며, 응답의 `wallpaperImage`(리비전)는 저장하지 않고 응답할 때 붙인다
- `PUT /api/preferences/drawer`: "모든 앱" 화면 설정(`{sort}`) 전체를 바꾼다. `sort`는 `recommended`(추천순, 대시보드가 정한 순서)나 `name`(화면 언어의 이름순)만 받는다. 저장한 적 없거나 프론트가 모르는 값이면 추천순이다
- `PUT /api/preferences/system-info`: 시스템 정보 창 보기 설정(`{cpuScale, cpuGraph}`) 전체를 바꾼다. `cpuScale`은 `machine`(전체 대비)·`core`(코어당 100%), `cpuGraph`는 `overall`·`cores`만 받는다. 저장한 적 없거나 프론트가 모르는 값이면 `machine`·`overall`이다
- `PUT /api/preferences/table-columns`: 표의 열 너비(`{tableColumns: 표 id → 열 id → px}`) 전체를 바꾼다. 사용자가 바꾼 열만 담고, 표 id는 `<애드온 id>.<표>`다. 서버는 모르는 id도 그대로 두고 개수·이름 길이·너비 범위만 검사한다
- 설정 파일은 설정 하나를 바꿀 때 읽기부터 쓰기까지 잠그므로(`prefs` `update`), 위젯과 바로가기를 동시에 저장해도 서로를 지우지 않는다
- 프론트 저장소(`widgets/store.ts`, `shortcuts/store.ts`, "모든 앱" 설정, 시스템 정보 창 설정)는 같은 저장 큐(`api/saveQueue.ts`)로 저장 요청을 하나씩 보내고, 보내는 동안 바뀐 값은 마지막 것만 이어서 보낸다. 실패하면 로컬 값을 유지하고 다음 변경 때 다시 보낸다. 각 저장소는 따로 `GET /api/preferences`를 부르지만 동시에 부른 요청은 클라이언트가 하나로 합친다(`fetchPreferences`)

#### 주기 요청

- 탭이 보이지 않으면(`document.visibilityState`) 위젯과 창 모두 주기 요청을 멈추고, 다시 보이면 바로 한 번 가져온다(`addons/common/usePageVisible.ts`). 창·위젯 틀이 보기의 `active`에 넣으므로 애드온은 따로 처리하지 않는다
- 위젯은 늘 떠 있으므로 창보다 길게 갱신한다(시스템 정보: 창 1초, 위젯 5초)
- 예외: 시스템 정보 창은 창이 열려 있는 동안 탭을 숨기거나 창을 최소화해도 2초마다 계속 가져와 사용량 기록을 이어 간다(사용자 요청). 숨긴 탭의 메인 스레드 타이머는 브라우저가 늦추므로(크롬은 5분 뒤 1분에 한 번) Worker 타이머(`addons/common/workerTimer.ts`)를 쓰고, 보이지 않는 동안에는 다시 그리지 않는다(`recorder.ts`). 아래 "시스템 정보"
- 알려진 한계: 시스템 정보 위젯의 CPU 사용률(`/api/system`)은 백엔드가 직전 샘플과 비교해 계산하므로, 다른 탭·세션의 위젯이 함께 부르면 5초 평균이 아니라 직전 요청 이후의 평균이다. 창은 누적 카운터로 보기마다 계산하므로 이 한계가 없다

### 현황 내장 애드온

| id | 이름 | requires | provider (우선순위) | 위젯 / 창 갱신 |
|---|---|---|---|---|
| `system-info` | 시스템 정보 | 없음(프로세스 목록·절전 방식은 admin) | `proc`, `proc-processes`(admin), `omv-power`(admin) | 5초 / 1초(숨기면 2초) |
| `storage` | 디스크 용량 | 없음 | `proc` | 1분 / 15초 |
| `network` | 네트워크 | 없음 | `proc` | 5초 / 2초 |
| `temperature` | 온도 | 없음 | `hwmon`, `omv-cputemp`(cputemp 플러그인), `omv-smart`(admin, 캐시만) | 10초 / 5초 |
| `containers` | 컨테이너 | compose 플러그인 | `omv-compose` | 30초 / 15초 |

위젯 목록이 위젯에 다 들어가지 않으면 마지막 줄을 "외 N개"로 쓴다(`addons/common/widgetRows.ts`의 `widgetCapacity`·`fitList`, 줄 높이는 각 위젯의 CSS와 맞춘다). 크기는 브라우저 실측(ko·en)으로 정했다.

#### 디스크 용량 (`storage`)

- `/proc/mounts`에서 장치가 `/dev/`로 시작하는 것과 mergerfs·zfs 풀(zfs는 최상위 데이터셋만)을 고른다. overlay·tmpfs·squashfs·네트워크 파일시스템(statfs가 오래 걸릴 수 있음)은 뺀다
- 같은 장치가 여러 곳에 마운트되어 있으면(bind mount, 컨테이너) `/proc/mounts`에서 처음 나온 것을 쓴다. 원래 마운트가 bind mount보다 앞에 있다
- 용량은 statfs(주입 가능한 `StatfsFunc`), 라벨은 `/dev/disk/by-label` 심볼릭 링크로 얻는다. 둘 다 root가 필요 없다
- 이름: 라벨 → 루트(시스템) → OMV 마운트 경로(`/srv/dev-disk-by-…`)면 장치 이름 → 마운트 경로 끝. 사용률은 df와 같다(사용 / (사용 + 일반 사용자 남은 공간)), 80% 주의, 90% 위험. 위젯은 `/boot` 아래를 뺀다
- 준비 중 앱 `storage`를 이 애드온으로 바꿨다

#### 네트워크 (`network`)

- `/proc/net/dev` 누적 카운터와 `/sys/class/net/<if>/operstate`·`speed`. `lo`와 `veth*`는 뺀다. `device` 링크가 있으면 물리 인터페이스이고, 나머지(브리지, docker0, VPN)는 `virtual`로 창에서만 접어 둔다. MAC·IP는 보여 주지 않는다
- 속도는 **프론트가 계산**한다. 백엔드는 누적 카운터와 단조 시각(`sampledAtMs`, 백엔드 프로세스 시작 기준)을 주고, 보기마다 직전 응답과의 차이로 구한다(`computeRates`). 그래서 창과 위젯이 서로의 샘플에 영향을 주지 않는다(시스템 정보 위젯 CPU 사용률의 한계를 피함). 첫 값은 두 번째 응답부터 나오고, 간격이 30초를 넘거나 카운터가 줄면 다음 샘플을 기다린다

#### 온도 (`temperature`)

- `hwmon`: `/sys/class/hwmon/*`의 `name`, `tempN_input`·`_label`·`_max`·`_crit`. 칩 이름으로 CPU(coretemp, k10temp 등)·디스크(nvme, drivetemp)·그 밖으로 나눈다. 경고·위험 온도는 0 초과 200 미만만 쓴다(NVMe 센서가 "없음"을 큰 값으로 준다)
- `omv-cputemp`: hwmon에 CPU 센서가 없을 때만 `CpuTemp.get`을 부른다(같은 센서 중복 방지). 스크립트를 설정하지 않으면 0을 주므로 버린다
- `omv-smart`(관리자): SMART 캐시에 값이 있을 때만 디스크 온도를 더한다. **SMART 조회를 일으키지 않는다**. hwmon이 이미 보여 주는 디스크(nvme0 ↔ nvme0n1, drivetemp의 블록 장치)는 뺀다. 확인 시각(`checkedAt`)을 함께 준다
- 위젯은 CPU·디스크 대표값(CPU 패키지, NVMe Composite, 없으면 가장 뜨거운 센서). 칩의 경고 온도(없으면 CPU 85, 디스크 60, 그 밖 80) 이상 위험, 10도 아래부터 주의

#### 컨테이너 (`containers`)

- `Compose.getContainers`(모든 사용자). 첫 행은 런타임 행이며 번역되지 않는 `name`으로 Docker·Podman만 판단하고, 번역된 `status`는 표시에만 쓴다
- 나머지 행의 상태 문구(docker CLI, 영어)에서 상태(running, paused, restarting, exited, created, dead, removing)와 헬스체크 결과를 읽는다. 원문도 함께 준다
- 위젯과 창 모두 문제 있는 컨테이너(dead, restarting, unhealthy, 헬스체크 대기)를 먼저 보여 준다. Podman이면 창에 미검증 안내를 띄운다
- 조작: `start`, `stop`(확인), `restart`(확인), 모두 관리자. `Compose.doContainerCommand`가 파라미터를 검사하지 않고 셸 명령을 만들므로(`data-sources.md`의 "조작에 쓴 출처") 명령은 고정값, 이름은 docker 형식(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)과 지금 `getContainers` 목록에 있는지를 확인한 뒤 보낸다. 시간 제한은 2분(`docker stop`의 종료 유예 시간)
  - 창: 실행 중·일시 정지·다시 시작 중이면 정지·재시작, 정지·생성됨·dead면 시작. 삭제 중·알 수 없음은 조작 없음(`containerActions`). 버튼 칸은 두 개 너비로 고정해 상태 열을 맞춘다
  - 위젯에는 조작이 없다

#### 디스크 건강 (`smart`)

- `Smart.getList`(관리자 전용)는 디스크마다 smartctl을 `--nocheck` 없이 실행하므로 대기(스핀다운) 중인 디스크를 깨운다(OMV `smarttrait.inc` → `SmartInformation`). 그래서 자동 주기 조회를 하지 않는다
- 백엔드 `smart.Cache`가 결과를 모든 세션이 함께 쓰도록 보관하고, 다음 경우에만 OMV에 묻는다
  - 보관한 결과가 없다
  - 결과가 가장 최근 기준 시각 이전이다. 기준 시각은 `-smart-refresh-at`(`MARU_SMART_REFRESH_AT`, 기본 `00:00`, 서버 로컬 시간). 매일 첫 접속 때 건강 상태를 한 번 확인하는 용도다
  - 새로고침(`?refresh=1`)이고 마지막으로 가져온 지 1분이 지났다. 응답의 `refreshInSeconds`로 남은 시간을 알려 주고, 창은 그동안 버튼을 막는다
- 동시 요청은 OMV 호출 하나로 합친다. 실패하면 1분 동안 다시 부르지 않고, 보관한 결과가 있으면 그것을 준다
- 파라미터는 OMV workbench의 SMART 대시보드 위젯과 같은 `{start: 0, limit: -1}`이다
- `overallstatus`는 workbench의 색 구분을 따라 good(GOOD), warning(BAD_SECTOR), failing(BAD_ATTRIBUTE_NOW, BAD_ATTRIBUTE_IN_THE_PAST, BAD_SECTOR_MANY), unknown(BAD_STATUS 등)으로 줄이고 원래 값도 준다. 목록 응답(위젯이 함께 받는다)에는 시리얼 번호·WWN·장치 파일을 넣지 않는다
- 위젯은 10분마다 백엔드에 묻지만 백엔드는 기준 시각을 넘긴 경우에만 OMV를 부른다
- **상세**(`detail`, `Query`, 관리자, 시간 제한 2분, 시안은 Design 캔버스 "디스크 건강 상세 시안"의 B·D1~D6): 대상은 목록의 장치 이름이다. 목록 스냅숏(`Snapshot.DeviceFile`)에 없으면 404 `not_found`이고, OMV에는 스냅숏에 보관한 그 디스크의 장치 파일(Smart.getList의 predictable `devicefile`, 없으면 `canonicaldevicefile`, 그것도 없으면 `/dev/<이름>`)을 `{devicefile}`로 넘긴다
  - 메서드(`Smart.getInformation`·`getAttributes`·`getSelfTestLogs`·`getExtendedInformation`, 관리자)는 읽기지만 RPC마다 smartctl을 `--nocheck` 없이 실행해 잠든 디스크를 깨운다. 브라우저가 고른 장치 파일로 `/api/rpc`가 부르지 못하게 쓰기로 선언했다
  - 실행 횟수를 줄이려고 종류마다 부르는 메서드가 다르다. NVMe(이름이 `nvme`로 시작)는 `getInformation` + `getExtendedInformation`, 그 밖은 `getInformation` + `getAttributes`이고 속성이 있으면(ATA) `getSelfTestLogs`를 더한다. 속성이 없으면 `kind: other`(SAS 등, 정보와 원문만)
  - `getInformation`은 INFORMATION·SMART DATA 구역의 `키: 값` 줄을 키를 소문자로 붙여(`percentageused`, `warningcomp.temperaturetime`) 준다. 백엔드의 닫힌 표(`infoFields`·`healthFields`)가 camelCase 키·숫자·단위(`SmartField`)로 바꾸고 표에 없는 키는 버린다. 그래서 WWN(`wwn`, `luwwndeviceid`)·EUI-64 같은 식별자는 응답에 없고 시리얼 번호만 있다. 원문(`raw`)에는 smartctl 출력이 그대로 남는다. NVMe는 `usercapacity`가 비어 용량을 `totalnvmcapacity`에서 읽고, 데이터 단위는 512,000바이트로 바꾼다
  - 속성은 OMV의 평가를 `Summarize`로 줄이고 `BAD_STATUS`(고장 예고가 아니거나 임계값이 의미 없는 속성)는 평가 없음으로 둔다. OMV의 영어 설명은 버리고, 화면이 흔한 smartctl 이름 30여 개만 번역한다
  - NVMe 자가 진단 기록은 OMV `getSelfTestLogs`가 ATA 형식만 읽어 빈 배열이므로 원문의 "Self-test Log (NVMe Log 0x06)" 구역을 smartmontools 7.4 `nvmeprint.cpp` 형식대로 읽는다(`smart/nvme.go`, smartctl 7.4에서 `-x`가 이 기록을 켠다). 읽지 못하면 `selfTestsUnreadable`이고 화면이 원문 탭을 안내한다. NVMe는 원문을 함께 받으므로 응답에 담는다
  - OMV 오류 문구는 장치 파일(시리얼 번호가 들어 있다)을 지운 뒤 로그에만 남긴다. `does not support S.M.A.R.T.`는 409 `smart_unsupported`, `does not exist.`는 404 `not_found`, 그 밖은 502 `action_failed`
- **원문**(`raw`, `Query`, 관리자): `getExtendedInformation`(smartctl `--xall`)만 부르고 256KiB에서 줄 단위로 자른다. 창은 ATA 디스크의 원문 탭을 처음 열 때만 묻는다
- 창(시안 B): 왼쪽 디스크 목록(280px), 오른쪽 상세. 600px보다 좁으면 목록과 상세를 하나씩 보인다. 상세를 읽으면 디스크를 깨우므로 처음에는 아무 디스크도 고르지 않고, 고른 디스크의 결과는 창이 열려 있는 동안 디스크별로 기억해 "다시 읽기"로만 새로 읽는다(`useSmartDetails`). 다른 디스크로 옮겨도 읽던 요청은 끝까지 받는다(백엔드가 끝까지 읽으므로). `action_busy`면 2초 뒤 다시 묻는다. NVMe 건강 정보의 점과 개요 타일 색은 OMV 8.6의 NVMe 평가와 같은 기준이다(위험 경고 ≠ 0, 예비 공간 < 임계값, 수명 사용률 ≥ 100은 위험, 미디어 오류 > 0은 주의)

### 조작이 있는 내장 애드온

| id | 이름 | requires | provider | 조작 | 위젯 / 창 갱신 |
|---|---|---|---|---|---|
| `containers` | 컨테이너 | compose 플러그인 | `omv-compose` | `start`, `stop`(확인), `restart`(확인), 관리자 | 30초 / 15초 |
| `services` | 서비스 | admin | `omv-services` | `enable`, `disable`(확인) | 30초 / 10초 |
| `system-info` | 시스템 정보 | 없음 | `omv-power`(admin) | `shutdown`, `reboot`, `standby`(모두 확인), 관리자. 프로필 메뉴의 전원 모달이 부른다 | 5초 / 1초(숨기면 2초) |
| `packages` | 시스템 업데이트 | admin | `apt-index` | `check`, `upgrade`(확인), 관리자. 서버 백그라운드 작업을 시작한다. `changelog`(관리자, `Query`)는 변경 기록을 돌려준다 | 없음 / 30초(작업 목록 3초·30초, 출력 1초) |
| `container-manager` | 컨테이너 관리자 | admin + compose 플러그인 | `omv-compose` | compose 명령 10개(`up`, `restart`·`stop`·`down`(확인) 등), `create`, `save`, `delete`(확인), `import`(확인), `global-env-save`, `check`·`ps`·`logs`(`Query`), 컨테이너 명령 6개(`container-start`, `container-stop`·`container-restart`·`container-remove`(확인) 등), `container-logs`·`container-inspect`·`container-prune`(확인)·`refresh`(`Query`), 이미지·네트워크·볼륨 구역의 조작(`image-`·`network-`·`volume-`로 시작, 아래 "컨테이너 관리자"), 모두 관리자. compose 명령과 `image-pull`은 서버 백그라운드 작업을 시작한다 | 없음 / 10초(컨테이너 통계 20초, 네트워크·볼륨 15초, 이미지 60초, 작업 목록 3초·30초, 출력 1초) |
| `smart` | 디스크 건강 | admin | `omv-smart` | `detail`, `raw`(관리자, `Query`). 디스크 하나의 SMART 상세와 smartctl 원문을 돌려준다(위 "디스크 건강") | 10분(캐시 확인만) / 같음 + 새로고침 |
| `tailscale` | Tailscale | admin + `tailscale` 실행 파일 | `tailscale-cli` | `connect`(`Query`), `disconnect`(확인), `logout`(확인), `apply`(`Input`), `ping`(`Query`), 모두 관리자. 앞의 넷은 권한 도우미 root 연산을 부른다(아래 "Tailscale") | 30초 / 5초(로그인 대기 2초) |

#### 서비스 (`services`)

- 상태: `Services.getStatus`(관리자). `IServiceStatus`를 구현한 OMV 모듈마다 `{name, title, enabled, running}`이다. `name`은 대개 모듈 이름(`ssh`, `samba`, `nfs`, `rsyncd`)이지만 compose 플러그인처럼 다른 값(`Docker`)을 쓰는 모듈도 있다. `title`은 OMV가 번역한 문구라 표시에만 쓴다. 참거짓을 숫자·문자열로 주는 플러그인이 있을 수 있어 느슨하게 읽는다
- 상태 점과 문구: 켜짐+실행 ok "실행 중", 켜짐+정지 위험 "아직 정지 중", 꺼짐+실행 주의 "아직 실행 중"(설정과 실제가 다름), 꺼짐 idle "꺼짐". 위젯과 창 모두 문제 있는 것부터 보여 준다
- OMV는 설정을 먼저 바꾸고 실제 실행은 늦게 따라온다. 창은 켜기·끄기가 끝난 뒤에도 설정과 실제 실행이 모두 바뀔 때까지(`serviceReached`, 최대 15초) 진행 중으로 두고, 그동안 그 행은 조작 전 상태로 보여 준다(`holdServices`). 중간 상태가 문제로 보이거나 행이 정렬 순서를 따라 튀지 않게 하기 위해서다
- 켜기·끄기는 어댑터 표(`adapters`)에 있는 서비스만 한다: SSH(`SSH.get`/`set`), SMB/CIFS(`SMB.getSettings`/`setSettings`), NFS, Rsync 서버(`Rsyncd`). 응답의 `toggleable`로 알려 주고, 창은 나머지 서비스에 "OMV에서 설정" 안내를 둔다
- 흐름(`toggle`): `Config.isDirty`가 참이면 409 `config_dirty`로 거절(사용자가 workbench에서 적용하지 않은 변경을 대신 배포하지 않기 위해) → get, 이미 원하는 값이면 성공 → get 결과에서 set 스키마 속성만 골라 `enable`만 바꿔 set → `Config.applyChangesBg({modules: [], force: false})` → `WaitBg`. 시간 제한 3분
  - set 스키마(`datamodels/rpc.<svc>.json`)는 속성이 모두 필수다. get은 다른 속성도 줄 수 있으므로(NFS의 `shares`) 그대로 넘기지 않는다
  - 이 백엔드의 켜기·끄기는 하나씩 실행한다(`addons.ApplyChange`의 적용 잠금, 프로필 저장과 함께 쓴다). 적용이 끝나기 전에는 OMV가 적용 대기로 표시하므로, 겹치면 뒤의 요청이 앞 요청의 변경 때문에 `config_dirty`로 거절되기 때문이다. 뒤의 요청은 기다리며, 기다리는 시간도 시간 제한에 들어간다
  - isDirty와 set 사이에 다른 곳에서 만든 변경이 함께 배포될 수 있는 경쟁 조건은 받아들인다
  - set이 성공하고 적용이 실패하면 설정은 바뀐 채 적용 대기로 남는다(OMV workbench에 표시됨). `action_failed`로 알린다
- 끄기 확인 문구는 서비스마다 무엇이 끊기는지 알려 준다(SSH 세션, SMB·NFS 클라이언트, rsync 백업)

#### 시스템 업데이트 (`packages`)

- 목록·재부팅 권장은 `internal/aptindex`가 `upgradeindex.json`과 `/run/reboot-required(.pkgs)`를 직접 읽는다(`fs.FS`, APT·재부팅 알림 출처와 함께 씀). 파일이 없으면 `indexed: false`(확인한 적 없음)이고 `Apt.enumerateUpgraded`처럼 실패시키지 않는다
- 조작 `check`(`Apt.update`)·`upgrade`(`Apt.upgrade`, dist-upgrade 전부)는 `ActionRequest.Jobs`로 작업을 시작하고 30초 안에 돌아온다. 골라서 설치(`Apt.install`)는 하지 않는다(워크벤치와 같다). `rpc.read`의 `Exec.getOutput`은 작업 감시자(`omvjob`)가 이 애드온의 허용 목록으로 부른다. `Exec.isRunning`·`Exec.stop`은 선언하지 않는다
- 진행·출력·결과는 `/api/jobs*`(`.claude/rules/backend.md`의 "서버 백그라운드 작업"). 창(시안 C, Design 캔버스 "시스템 업데이트 앱 시안")은 업데이트 목록과 작업 보기를 탭으로 바꾸고, 업데이트 설정은 워크벤치 라우트로 연다. 위젯은 두지 않는다(사용자 결정)
- 패키지 자세히 보기(시안: artifact "패키지 설명·변경 기록 모달 시안"): 행 끝의 정보 단추가 창 범위 모달(`PackageDetail.tsx`, 656×480 고정, 본문 하나만 스크롤, 열면 닫기에 포커스)을 연다. 워크벤치의 변경 기록 라우트는 모달 단추 줄의 링크로 남긴다
  - 설명(`GET /api/addons/packages?detail=<이름>` → `PackagesResponse.detail`): 영어 원문이며 번역하지 않는다. OMV는 apt 번역 파일을 받지 않으므로(`Acquire::Languages "none"`) Debian 공식 저장소의 `Packages`에는 한 줄 요약만 있어 `upgradeindex.json`의 `extendeddescription`이 비고, OMV·제3자 저장소만 긴 설명을 담는다. 그래서 후보 버전의 설명(`descriptionFrom: candidate`)이 없으면 `/var/lib/dpkg/status`의 설치된 버전 설명(`installed`)을 쓴다(`aptindex.InstalledDescription`). 둘 다 문단은 빈 줄, 들여쓰기는 원문 그대로 주고 화면이 다시 흐르게 한다(`detail.ts`의 `parseDescription`). dpkg 상태를 읽지 못하면 `failedSources`에 `dpkg-status`를 담고 요약만 준다
  - 변경 기록(`changelog` 조작, `changelog.go`): `Apt.getChangeLog{filename}`(관리자, 백그라운드 작업)은 `.deb`가 apt 캐시에 없으면 `apt-get --download-only`로 받고(받은 파일은 캐시에 남아 설치 때 다시 쓴다) 변경 기록을 풀어 출력으로 준다. 파일 이름의 첫 조각을 이스케이프하지 않고 셸 명령에 넣으므로 쓰기로 선언해 `/api/rpc`가 중계하지 못하게 하고, 브라우저가 보낸 이름으로 업데이트 목록에서 찾은 파일 이름만 형식 검사(`validDebFile`) 뒤에 넘긴다. 목록에 없으면 404 `not_found`, 작업 중이면 409 `job_busy`(apt 잠금)
  - 한 번에 하나만 가져오고(동시에 `apt-get`을 돌리면 캐시 잠금으로 실패) 성공한 원문을 파일 이름마다 8개까지 메모리에 둔다. 조작은 브라우저가 끊어도 끝까지 돌므로(시간 제한 5분) 다시 열면 바로 보인다. 같은 패키지를 가져오는 중이면 409 `action_busy`이고 화면은 2초 뒤 다시 묻는다
  - `ReadBg`로 1MiB까지 받아 제어 문자를 지우고, 설치된 버전(없으면 `+bN`을 뗀 버전)의 머리 줄에서 `recent`(새 항목)와 `earlier`(64KiB, 항목 경계에서 자름)로 나눈다. 못 찾으면(새로 설치, 형식이 다름) 전체가 `recent`다. OMV 실패 문구는 `No changelog found.` → 404 `no_changelog`, `Package file '…` → 502 `download_failed`, 그 밖은 `action_failed`로 바꾸고 로그에만 남긴다

#### 컨테이너 관리자 (`container-manager`)

compose 플러그인의 Files 탭(compose 파일)이 하는 일을 대시보드에서 한다. 창은 사이드바(Design 캔버스에 그린 컨테이너 관리자 시안의 A1, 주소는 메모리 `compose-manager-design-drafts`) + 프로젝트 표 + 구문 강조 편집기 + 컨테이너 보기(시안 K1)이고, 사이드바의 이미지·네트워크·볼륨 보기(시안 I·N·V)가 그 뒤에 있다. 컨테이너를 하나씩 다루는 `containers` 애드온(창·위젯, 일반 사용자 조회)은 그대로 두고, 그 창에 관리자에게만 "컨테이너 관리자에서 열기" 단추(`nav.ts`의 `showSection('containers')`)를 둔다. 사용자 문서는 `docs/ko/container-manager.md`.

- 모든 것을 compose 플러그인 RPC로 한다. Docker·Podman 소켓과 compose 폴더(`/docker/compose` 등)의 파일을 직접 읽거나 쓰지 않는다(OMV가 설정 DB로 파일을 다시 만든다). Files 탭 RPC가 모두 관리자 전용이라 애드온도 관리자 전용이다
- 데이터(`GET /api/addons/container-manager`): 프로젝트 목록(`Compose.getFileList`, `{start: 0, limit: null}`)은 OMV가 프로젝트마다 `docker compose ps`를 실행해 만들므로 `addons.SharedCache`로 세션 사이에 5초 함께 쓰고 창은 10초마다 받는다. 이름 순서, 포트 링크 호스트(`linkHost`: compose 설정의 URL 호스트 이름, 없으면 FQDN)를 담는다. 공유 폴더가 정해지지 않으면 OMV가 예외를 던지므로 `Compose.get`의 `sharedfolderref`가 비었을 때만 `configured: false`로 답한다. `?file=<uuid>`(파일 내용)와 `?view=global-env`는 비밀 값이 있을 수 있어 캐시하지 않는다
- 명령(`commands.go`의 `commands` 표, 프론트 `jobs.ts`의 `COMPOSE_COMMANDS`와 같아야 한다): `up`, `up-orphans`, `down`·`down-orphans`·`restart`·`stop`(확인), `pull`, `build`·`build-pull`·`build-nocache`. 인자는 고정값이다(워크벤치 명령에 `restart`를 더함). 입력은 `{uuids}`(1~`jobs.MaxSteps`개)이고 uuid마다 형식(새 객체 uuid 제외)과 `Compose.getFile`로 있는지 확인한 뒤 그 응답의 이름으로 단계 이름(`stepLabel`, 제어 문자 `?`)과 머리 줄(`==> <이름>: docker compose <인자>`)을 만든다. `Compose.doCommand{uuid, command, command2: ""}`는 파라미터를 검사하지 않는다(8.2는 낱말마다 이스케이프). 작업은 `jobs.KindCompose`, 프로젝트마다 단계 하나이고 결과는 작업 id다. 시작 전 `Jobs.Busy()`면 409 `job_busy`
- 파일(`files.go`): `create`(`Query`, 새 uuid를 돌려준다)·`save`의 입력은 `{name, description, body, env, override}`이며 파일마다 256KiB, 설명 512바이트(제어 문자 없음, OMV가 첫머리 주석 한 줄에 쓴다), 본문은 비지 않아야 한다. 새 이름은 `^[a-z0-9][a-z0-9_-]{0,63}$`(compose 프로젝트 이름 규칙, 경로 문자와 대소문자만 다른 이름을 막는다)이고 대소문자를 무시하고 같은 이름이 있으면 409 `compose_name_taken`. `save`는 OMV에 있는 이름을 쓴다(이름을 바꾸면 OMV가 새 폴더에 쓰고 돌던 스택이 옛 폴더에 남는다). `Compose.setFile`은 일곱 필드가 모두 필수이고 `showenv`·`showoverride`는 내용이 있으면 켠다. OMV가 저장을 거절하면(`docker compose config` 실패 등) 422 `compose_rejected`이고 OMV 문구는 `Detail`에만 담는다(환경 변수 값이 들어 있을 수 있다)
  - `delete`(확인): `Compose.deleteFile`은 `docker compose down`이 끝날 때까지 돌아오지 않으므로 시간 제한 15분이고, 작업이 진행 중이면 409 `job_busy`. `import`(확인): `Compose.importChanges`(디스크 파일 → 설정 DB, 워크벤치의 "Sync changes from file"). `global-env-save`: `Compose.setGlobalEnv{enabled, globalenv}`
  - `deleteFile`·`setGlobalEnv`는 compose 모듈을 적용 대기로 남기고 적용하지 않는다(워크벤치에서 해도 같다). 그래서 둘은 `addons.ApplyChange`로 감싼다(`files.go`의 `applyCompose`): 적용 대기가 이미 있으면 바꾸지 않고 409 `config_dirty`, 아니면 바꾼 뒤 `Config.applyChangesBg({modules: [], force: false})`로 이번 변경만 배포한다. compose 모듈 배포는 compose 파일을 모두 설정 DB로 다시 쓰고 compose 설정이 바뀌었으면 Docker를 다시 시작할 수 있어 남의 변경을 대신 배포하지 않는다. 바꾼 뒤 적용이 실패하면 502 `compose_not_applied`(바뀐 내용은 적용 대기로 남음, 로그에는 실패 종류만). 새 파일의 `setFile`은 플러그인이 compose 모듈을 스스로 적용(`force`)하므로 감싸지 않는다
- 결과를 바로 읽는 조작(`query.go`, `Query`, 시간 제한 2분): `check`는 `Compose.doCommandList{uuids: <uuid 하나>, command: config, command2: --quiet}`(doCommand는 config 실패에 실패 표시를 붙이지 않는다), `ps`는 `doCommand ps --all`, `logs`는 `doCommand logs --no-color --timestamps --tail 500`. `ReadBg`로 끝까지 읽고(검사·목록 256KiB, 로그 2MiB) 출력 끝의 `jobs.ComposeFailMarker`로 종료 코드를 가린 뒤 지운다. 출력은 서버가 기록·캐시하지 않는다. 같은 대상의 조작이 도는 중이면 `action_busy`이고 프론트(`api.ts`의 `runOutput`)가 1초마다 다시 묻는다(StrictMode의 두 번 실행도 이 경우다)
- 컨테이너 보기(`containers.go`): 데이터 `?view=containers`는 `Compose.getContainerList`(`docker container ls --all`)에 `Compose.getServicesList`(프로젝트마다 `docker compose ps`)의 프로젝트·서비스를 컨테이너 이름으로 붙인다(앞쪽에는 프로젝트가 없다). 행의 `execurl`(cterm HMAC)은 파서에서 버리고, 포트는 프로젝트 표와 같은 `ComposePort`로 읽는다(범위는 `count`). `getServicesList`가 실패하면 공유 폴더가 없을 때(`noComposeFolder`)만 그대로 두고, 아니면 `failedSources`에 `omv-compose-services`를 담는다. 목록이 비었을 때만 `Services.getStatus`로 Docker가 도는지 본다(`runtimeStopped`). `?view=container-stats`는 `Compose.getStats`(`docker stats --no-stream`, 실행 중인 컨테이너만)이며 둘 다 `SharedCache` 5초다. 창은 컨테이너 구역이 보이고 CPU·메모리 열이 보일 때만(통계) 10초·20초마다 받는다
  - compose 플러그인은 목록·통계를 compose 설정의 캐시 시간(기본 60초) 동안 파일에 두고 같은 값을 준다. 상태를 바꾸는 조작과 정리, `refresh`가 끝나면(실패해도) `Compose.clearCacheFiles`(모든 캐시, `WithoutCancel` + 15초, 없는 메서드의 404는 무시)와 `SharedCache` 무효화를 한다. compose 명령(`doCommand`)은 이 캐시를 지우지 않으므로 창이 작업이 끝날 때 `refresh`를 부른 뒤 다시 받는다
  - 조작(`containerCommands` 표, 프론트 `containers.ts`의 `CONTAINER_COMMANDS`와 같아야 한다): `Compose.doContainerCommand{command: 고정값, command2: "", id: 이름}` → `WaitBg`(2분). 이 메서드는 이스케이프하지 않고 셸 명령을 만들므로(`data-sources.md`의 "조작에 쓴 출처") 대상은 `ValidContainerName`(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)과 지금 OMV 목록에 있는지 확인한 이름만 보낸다. `rm`은 `-f` 없이 보내 docker가 실행 중인 컨테이너를 거절한다. 서버 백그라운드 작업이 돌면 409 `job_busy`(프론트는 로그·상세 정보만 남기고 막는다)
  - 결과를 바로 읽는 조작: `container-logs`는 `doContainerCommand logs --timestamps --tail 500`(2MiB), `container-inspect`는 `inspect`(1MiB)를 `ReadBg`로 읽는다. `ParseInspect`는 "명령 보이기"가 붙인 머리 줄을 건너뛰고(`inspectJSON`), 잘렸거나 읽지 못하면 원문(`raw`)만 준다. 환경 변수 값이 들어 있으므로 서버는 출력을 기록·캐시하지 않고 화면이 비밀 값처럼 보이는 것을 가린다. `container-prune`(확인)은 `Compose.doPrune{command: "container prune"}`(OMV가 `--force`를 붙인다, 5분)이고 작업 중이면 409 `job_busy`다
  - 실시간 CPU·메모리(`container-stats-live`, `Polled`): `getStats`는 compose 설정의 통계 캐시 시간 동안 같은 값을 주고 그 캐시만 지우는 RPC가 없어서(`clearCacheFiles`는 프로젝트 목록 캐시까지 지워 목록마다 `docker compose ps`를 다시 돌게 한다), `doContainerCommand{command: "stats", command2: liveStatsArgs, id: ""}`로 `docker stats --no-stream --format "…"`(getStats와 같은 형식, 형식은 큰따옴표로 감싸 셸 중괄호 확장을 막는다)를 실행하고 `ReadBg`(256KiB)로 읽는다. 대상은 받지 않고 브라우저 값은 명령에 들어가지 않는다. `ParseLiveStats`는 칸이 8개이고 이름이 `ValidContainerName`인 줄만 읽어 "명령 보이기"의 머리 줄을 버리고, 단위는 `omvBytes`(getStats의 `convertToBytes`와 같이 k·m·g·t·p를 1024 거듭제곱으로)로 바꿔 켜고 끌 때 값이 같다. 결과는 `SharedCache` 2초(`liveTTL`)로 세션 사이에 함께 쓴다. `doContainerCommand`는 부를 때마다 OMV의 컨테이너 목록 캐시만 지운다
    - 프론트는 도구 막대 "조작 더 보기" 메뉴의 체크 항목 "CPU·메모리 실시간 갱신"(창마다 켜진 채로 열고 저장하지 않는다, 2026-11-29 사용자 결정)이 켜져 있으면 `useContainerStats`가 `getStats` 폴러 대신 실시간 폴러를 응답 뒤 3초마다 돌린다(`usePageVisible`로 탭이 보일 때만). 첫 실시간 값이 오기 전에는 받아 둔 값을 보인다(`pickStats`). CPU·메모리 열은 공통 표가 표 영역의 너비로 숨기므로 `ContainersPage`가 `DataTable`의 `onColumns`로 보이는 열을 받고, 숨으면 메뉴에서 그 항목을 빼고 창이 통계 요청을 멈춘다
  - 대상이 빈 조작(`refresh`, `container-prune`, `create`, `global-env-save`, compose 명령, `image-pull`)은 조작 잠금 키(애드온 id + 대상)가 같아 동시에 부르면 뒤쪽이 409 `action_busy`다(`Polled`인 `container-stats-live`·`image-list-local`은 잠그지 않는다). 몇 분 걸릴 수 있는 구역의 정리는 빈 대상을 쓰지 않고 자기 대상만 받아 이 잠금을 함께 쓰지 않는다: `image-prune`은 `dangling`·`all`, `network-prune`·`volume-prune`은 `:unused`(`sections.go`의 `pruneUnusedTarget`, 프론트 `api.ts`의 `PRUNE_UNUSED_TARGET`)다. docker 이름·이미지 참조는 콜론으로 시작할 수 없으므로 이 대상은 볼륨·네트워크·컨테이너 조작과 겹치지 않고, 두 정리끼리만 키가 같다
  - 프론트: `ContainersPage.tsx`(표·도구 막대·행 메뉴), `containers.ts`(상태 배지, 조작 가능 상태, 거르기·정렬, 정리 결과 읽기), `useContainers.ts`(공유 폴러 두 개, 고른 컨테이너를 차례로 실행하고 끝나면 한 번 다시 받는 `useContainerOps`, 목록이 `reachedAfter` 상태가 되면 행 진행 표시를 푼다), `InspectDialog.tsx`(개요·환경 변수·라벨·원문). 확인 문구는 `CONTAINER_CONFIRMS`이고 manifest의 `Confirm`과 같아야 한다(`labels.test.ts`)
- 이미지 보기(`images.go`·`images_list.go`·`images_local.go`·`images_ref.go`, 시안 I1 표·거르기 + I2 묶기 + I3 상태·대화상자): 데이터 `?view=images`는 `Compose.getImagesBg`(OMV가 `getImages`의 결과를 출력 파일에 JSON으로 쓴다)를 `ReadBg`(8MiB, 넘으면 실패)로 읽는다. OMV는 목록을 만들 때 이미지마다 레지스트리에 업데이트를 확인하므로 몇 분 걸릴 수 있다. 그래서 `imageList`가 요청과 떨어진 로더 하나(`context.Background` + 20분)로 받고, 요청은 5초(`Wait`)까지만 기다린 뒤 그 전 목록과 `loading`·`loadingSince`를 준다
  - 로컬 목록 먼저(`images_local.go`): 화면은 목록 요청 전에 `image-list-local`(`Polled`)로 레지스트리를 확인하지 않은 목록을 받는다. `doContainerCommand`로 `docker image ls --all --digests --no-trunc --format "{{json .}}"`와 컨테이너가 쓰는 이미지(`docker container ls | xargs docker inspect`, compose 플러그인의 `getImages`와 같은 명령)를 함께 실행하고, 인자는 고정값이라 브라우저 값이 들어가지 않는다. 이 메서드는 쓰기로 선언되어 `Fetch`에서 부를 수 없으므로 조작으로 둔다. 행은 `getImages`와 같은 방식으로 묶고(`buildImages`), 크기도 OMV처럼 1024 단위로 환산해(`omvBytes`) 두 목록의 값이 같다. 결과는 2초 동안 세션 사이에 함께 쓴다
    - 로컬 목록은 `imageList`에 두어(응답의 `local`) 삭제·상세 정보의 대상도 거기서 찾는다. 그동안 `getImagesBg`의 결과는 목록을 바꾸지 않고 업데이트 여부(`checks`, 저장소:태그 → digest와 상태)만 채운다. 확인 결과는 digest가 같은 이미지에만 쓰므로 새로 받은 이미지에 예전 결과가 붙지 않는다
    - 목록 요청은 기다리지 않고 바로 답하고, 로더는 확인한 지 `TTL`이 지났거나, 조작 뒤(`stale`)에 결과가 없는 이미지가 있거나, `refresh`일 때만 시작한다(`needCheck`). 그래서 삭제나 compose 명령 뒤에 이미지가 그대로면 다시 확인하지 않는다. 조작이 없었는데 결과가 없는 이미지(대시보드 밖에서 받음)로는 시작하지 않는다. OMV도 `docker image ls`를 캐시해 예전 digest를 줄 수 있어, 시작하면 확인이 되풀이될 수 있다
    - 결과가 없는 이미지의 `update`는 확인하는 중이거나 곧 확인하면 `checking`, 마지막 확인이 실패했으면 `failed`, 아니면 `na`다
    - docker가 명령을 거절하거나(정지됨) 출력을 읽지 못하면(Podman의 다른 형식) 오류 대신 지금 목록을 `local: false`로 주고(로그는 처음 한 번), 아래의 예전 방식으로 목록과 업데이트 여부를 함께 받는다. 화면은 로컬 목록을 받지 못한 채 처음 붙을 때만 `refresh`로 요청한다
  - 로컬 목록이 없을 때: 받은 목록은 세션 사이에 5분(`TTL`) 함께 쓴다. 조작과 `refresh`의 무효화(`Invalidate`)는 목록을 버리지 않고 낡음만 표시해 다음 요청이 새로 받게 한다. 로더는 한 번에 하나이고, 무효화 전에 시작한 로드의 결과는 목록이 없을 때만 낡은 목록으로 둔다(`gen`). 그 로드를 기다리던 요청은 끝난 뒤 자기 세션으로 새 로드를 시작하고 `loading`으로 답한다(아니면 화면이 낡은 목록을 `loading` 없이 받아 60초 뒤에야 다시 묻는다). 로드 실패는 목록이 없을 때만 오류이고(다른 세션이 시작한 로드여도 같다), 목록이 있으면 로그만 남기고 그 목록을 준다
  - 목록이 없을 때 실패한 로드의 오류는 끝난 뒤 8초(`RetryAfter`, 화면이 실패한 뒤 다시 묻는 10초보다 짧게) 동안 목록 요청(다른 세션 포함)에 그대로 주고 새 로드를 시작하지 않는다. 기다리는 요청이 없는 사이에 끝난 실패도 화면에 보이게 하고(아니면 다음 요청이 조용히 새 로드를 시작해 화면은 받는 중만 보인다), 몇 분 걸려 실패하는 원인(8MiB 초과, 20분 제한, 레지스트리 확인 시간 초과가 쌓임)이 레지스트리 확인을 쉬지 않고 되풀이하지 않게 하기 위해서다. 그 뒤의 요청, `refresh`, 무효화 뒤의 요청이 새로 받는다
  - 받은 목록이 비면 `runtimeStopped`로 Docker가 도는지 본다(`Services.getStatus`, 구역의 읽기 목록에 선언). `getImages`는 Docker가 돌지 않아도 오류 없이 빈 목록을 준다(아래 "구역 공통"). 그 빈 목록은 5분이 아니라 5초(`StoppedTTL`, 다른 구역의 `SharedCache`와 같다)만 쓴다
  - 읽기(`ParseImages`): `id`·`digest`는 `<br/>`, `ids`·`projects`는 쉼표로 잇는다. 옛 플러그인에 없을 수 있는 `ref`·`pullref`·`ids`·`projects`는 `repo:tag`·`id`로 채우고, 크기는 바이트 수와 단위 문자열을 함께 읽는다. `<none>:<none>` 행은 id 목록을 가진 한 행으로 합친다. 합친 행의 크기는 OMV처럼 가장 큰 값이므로, 화면은 id가 둘 이상인 행과 그 행을 더한 합계(머리글 요약, 묶음, 모두 지우기 대화상자)를 하한(`sizeAtLeast`, "… 이상")으로 보인다. `inuse`는 정지된 컨테이너가 쓰는 이미지도 참이다
  - 조작은 모두 관리자 전용이고, 상태를 바꾸는 조작(받기, 삭제, 모두 지우기)은 서버 작업이 돌면 409 `job_busy`다(상세 정보는 작업 중에도 된다). 상태를 바꾸는 조작은 끝나면(실패해도) 목록을 무효화하고, 지운 이미지는 바로 목록에서 뺀다(`forget`)
    - `image-remove`(확인, `Query`): `Compose.doDockerImageCmd{command: rm, id}`. 대상은 이미지 id(`^(?:sha256:)?[0-9a-f]{12,64}$`)나 태그가 있고 digest가 없는 참조만 받고(쉼표·`<br/>`·셸 특수 문자가 들어갈 수 없다), 받아 둔 목록(세션 사이에 함께 쓰는 `imageList`, TTL 안이거나 낡음 표시된 목록)에서 찾은 값(참조, 또는 하나뿐인 전체 id)을 보낸다. 목록을 새로 받으면 몇 분 걸릴 수 있어 조작마다 받지 않으며, `doDockerImageCmd`가 값을 `escapeshellarg`로 감싸므로 받아 둔 목록으로 충분하다(이스케이프하지 않는 메서드에는 이 방식을 쓰지 않고 그 자리에서 받은 목록을 쓴다). docker가 거절하면(사용 중 등) 422 `compose_rejected`이고 `Detail`에 docker 출력을 담는다(아래 "구역 공통"의 `dockerRejected`. 감사 로그에는 그 코드가 남는다)
    - `image-inspect`(`Query`): `doDockerImageCmd{inspect}` → `ReadBg` 1MiB → `ParseImageInspect`(개요·환경 변수·라벨·원문). 이 호출도 OMV의 이미지 캐시를 지우지만 목록은 다시 받지 않는다
    - `image-pull`: 입력 `{refs}`(1~`jobs.MaxSteps`개, `validReference`, 중복 거절)로 서버 작업 `jobs.KindImagePull`(이미지마다 단계 하나, `Params {command: pull, id: <ref>}`, 2시간)을 시작한다. OMV는 받기 실패를 `Failed to pull: <refs>` 예외로 알리므로 `KindSpec.ExecFailPrefixes`로 명령 실패(`image_pull_failed`)로 가른다. 이 문구는 gettext로 번역되므로 다른 언어의 OMV에서는 `job_failed`가 된다. OMV는 docker 출력을 파일에 쓴 직후 상태 파일에 그 예외를 남기고 `Exec.getOutput`은 출력을 읽기 전에 예외부터 던지므로, 단계마다 이미지 하나를 받는 maru는 실패한 이미지의 docker 출력(실패 이유)을 받지 못한다(2026-11 시험 VM에서 확인). 작업 보기는 실제로 실패한 단계가 있을 때만(`showsPullNoReason`, 결과를 모르는 단계는 세지 않음) 실패한 이름 아래에 이유를 알 수 없다는 안내(`job.imagePull.noReason`)를 두고, 가짜 OMV도 마지막 이미지가 실패하면 그 출력을 주지 않는다
    - `image-prune`(확인, `Query`, 10분): 대상 `dangling` → `image prune`, `all` → `image prune --all`(`Compose.doPrune`, OMV가 `--force`를 붙이고 캐시를 모두 지운다). 출력의 `deleted:`·`untagged:` 줄로 목록을 고친다. `doPrune`은 명령 전에만 OMV 캐시를 지우므로 지우는 동안 받은 목록이 OMV 캐시에 남을 수 있어, 끝나면(실패해도) `clearOMVCache`를 부른 뒤 무효화한다
  - 참조 문법(`images_ref.go`)은 docker distribution/reference를 따르고(소문자 경로, 이름 255자, 태그, digest), 프론트 `images.ts`의 `referenceError`와 같아야 한다. 프론트는 대문자 저장소 이름을 따로 알린다
  - 태그 붙이기(`doTag`)와 Docker Hub로 올리기(`doHubPush`)는 만들지 않고 워크벤치의 이미지 화면(`services/compose/images`) 링크로 둔다
  - 프론트: `ImagesPage.tsx`(표·묶기·도구 막대·행 메뉴·받기 결과 알림과 "프로젝트 열기"), `images.ts`(거르기·정렬·묶기·삭제 계획·모두 지우기 수·참조 검사), `imagesApi.ts`, `imagesData.ts`(`useImageList`: 처음 붙을 때 새로 고침, 받는 중 2초·Docker 정지 15초·평소 60초, 실패하면 10초 뒤. 요청이 실패하면 남겨 둔 응답의 `loading`을 뗀다(`withoutLoading`). 공유 폴러는 주기를 바꾸면 다시 붙어 받은 값을 버리므로 쓰지 않는다), `ImageInspectDialog.tsx`·`ImagePullDialog.tsx`·`ImagePruneDialog.tsx`. 쓰는 컨테이너가 있는 행(합친 태그 없는 행 포함)은 삭제 대상에서 빼고 확인 대화상자에 이름만 보인다
    - 본문은 `images.ts`의 `imageListView`가 고른다: 목록을 받은 적 없이 요청이 실패하면 받는 중이던 응답이 남아 있어도 받지 못함(다시 받기 단추는 `refresh`라 서버가 오류를 주는 동안에도 새로 받는다), 빈 목록은 `runtimeStopped`면 Docker 정지 안내(컨테이너 보기와 같은 문구와 compose 설정 링크, 새 이미지 받기 단추도 막음), 아니면 빈 목록이다. 사이드바의 수는 목록을 받지 못한 채 요청이 실패했을 때만 지운다
    - 창의 작업이 끝나면 누가 시작했든 창이 캐시를 비운 뒤 올리는 `jobEndSeq`를 보고 새로 받는다. 이 페이지가 시작한 받기는 따로 지켜보며(`watch`, 창이 보일 때만, 작업 목록을 받지 못해도 12번까지) 끝나면 결과와 "프로젝트 열기"를 보이는데, 이 기록은 페이지 상태라 구역을 떠나면 사라진다

- 네트워크 보기(`networks.go` 구역, `networks_parse.go` 응답 읽기, `networks_input.go` 새 네트워크 입력 검사): 데이터 `?view=networks`는 `Compose.getContainerList`를 먼저 부른 뒤(getNetworks가 컨테이너 캐시 파일을 나이 확인 없이 읽으므로 오래된 파일을 새로 쓰게 한다. 실패는 로그만 남기고 네트워크는 준다) `Compose.getNetworks{start: 0, limit: null, …}`를 `ParseNetworkList`로 읽는다. 서브넷·게이트웨이는 `<br>`로 나누고, 연결된 컨테이너("이름 (IP)" 또는 이름, 형식이 맞지 않으면 버림)에 컨테이너 목록의 상태를 붙인다(없으면 `unknown`). 기본 네트워크(bridge, host, none)는 `builtin`이고, 목록이 비면 `runtimeStopped`를 본다. `SharedCache` 5초, 창은 구역이 보일 때 15초마다 받는다. `&interfaces=1`은 `Compose.enumerateNetworkList`(캐시 없음, 장치 이름 형식인 것만. OMV `Network.enumerateDevices`는 장치 종류마다 정한 이름 형식에 맞는 장치만 나열하고(브리지는 `br<숫자>`, 가상 장치는 tun·tap·`veth*`) `Compose.enumerateNetworkList`가 lo를 빼므로 컨테이너의 `veth*`가 섞여 온다. Docker가 만드는 `veth<16진수>`를 빼고, OMV가 형식을 넓힐 때를 위해 `docker0`·`br-<16진수 12자리>`도 뺀다)
  - 조작 이름은 `network-`로 시작하고 모두 관리자 전용이다. 이스케이프하지 않는 `doDockerNetworkCmd`·`doNetworkConnect`에는 고정 명령과, `ValidNetworkName`(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)·`ValidContainerName` 검사 뒤 세션 사이 캐시를 거치지 않고 그 자리에서 OMV에 물은 목록에서 찾은 이름만 보낸다(OMV도 캐시 시간 동안 같은 목록을 줄 수 있어, 방금 밖에서 만든 네트워크는 400이고 없어진 네트워크는 docker가 거절한다). 삭제와 연결·끊기는 연결된 컨테이너를 확인에 쓰므로 `getContainerList`를 먼저 불러 컨테이너 캐시 파일을 새로 쓰게 한 뒤 `getNetworks`를 받는다. 조작 뒤 확인은 OMV 캐시를 비운 뒤 받는다. 고정 IP는 `netip`로 읽어 다시 쓴 IPv4만 보낸다(`--ip`)
  - `network-create`(대상은 새 이름, 입력 `ComposeNetworkInput` 4KiB): `NetworkCreateParams`가 드라이버(bridge·macvlan·ipvlan, Swarm이 필요한 overlay는 받지 않음), 상위 인터페이스(macvlan·ipvlan은 필수, 장치 이름 형식), 모드 목록, 서브넷(네트워크 주소로 끝나는 CIDR), 게이트웨이·IP 범위(서브넷 안), IPv6(켰을 때만), 보조 주소(16개, 이름 유일, 같은 종류의 서브넷 안)를 검사하고 `setNetwork`가 검사 없이 읽는 키까지 13개를 모두 만든다. 새 목록에 같은 이름이 있으면 409 `compose_name_taken`. `setNetwork`가 예외를 던지면(8.2.7은 `ExecException`) 문구에서 docker 출력만 떼어 422 `compose_rejected`(`Detail`)로, 예외 없이 끝나도 캐시를 비우고 목록을 다시 받아 없으면 돌려받은 출력으로 422를 준다
  - `network-remove`(확인): 기본 네트워크는 400, 컨테이너가 연결돼 있으면 정지된 것만이어도 409 `compose_rejected`(Detail 없음. docker는 지우지만 그 컨테이너가 시작하지 못하게 된다). 연결은 `getNetworks`의 `containers`와, 먼저 받은 컨테이너 목록의 `network` 칸(같은 `docker container ls`의 Networks) 둘 다로 본다. `containers` 키가 없는 판(changelog로 짐작한 8.1.11 전, 확인하지 않음)은 모든 네트워크가 연결 없음으로 보이기 때문이다. `doDockerNetworkCmd{command: rm, name}` → `WaitBg`이고 docker가 실패하면 422 + 출력(백그라운드 실패 문구에는 종료 코드가 없고, 명령 줄을 떼어 docker 출력만 `Detail`에 둔다). 컨테이너 목록을 받지 못하면 지우지 않는다
  - `network-connect`·`network-disconnect`(입력 `{container, ipAddress}` 512바이트): host·none은 거절, 컨테이너는 새 컨테이너 목록에 있어야 하고 지금 연결 여부가 조작과 맞아야 한다. 고정 IP는 연결할 때만, 그 네트워크의 서브넷 안이어야 한다. `doNetworkConnect`는 동기이므로 끝난 뒤 목록에서 연결이 바뀌었는지 보고 아니면 422 + 출력
  - `network-inspect`(Query, 작업 중에도 됨): `doDockerNetworkCmd inspect` → `ReadBg`(1MiB) → `ParseNetworkInspect`(잘렸거나 읽지 못하면 원문만). `network-prune`(확인, Query, 대상 `:unused`만): `Compose.doPrune{command: "network prune"}` → `ReadBg`(256KiB)의 출력, 작업 중이면 409 `job_busy`. docker가 실패하면 422 `compose_rejected` + 출력
  - 상태를 바꾸는 조작은 끝나면(실패해도) `clearOMVCache`, 구역 캐시 무효화, `InvalidateAll`(연결·끊기는 컨테이너 보기의 네트워크 칸도 바꾼다)을 한다
  - 프론트: `NetworksPage.tsx`(시안 N1 표 + N2 행 펼치기. 도구 막대, 행 메뉴, 삭제는 하나씩 보내고 실패를 행 아래에 docker 출력과 함께 남긴다. 컨테이너가 연결된 네트워크는 이미지·볼륨처럼 확인 대화상자에서 빼고 연결된 컨테이너를 보이며(`removePlan`), 고른 것이 모두 그러면 "삭제할 수 없음" 대화상자), `NetworkCreateDialog.tsx`(N3), `NetworkConnectDialog.tsx`(연결할 네트워크가 목록에서 사라지면 닫고 잊어, 같은 이름이 다시 생겨도 저절로 열리지 않는다), `NetworkInspectDialog.tsx`, `networksApi.ts`, `networks.ts`(거르기·정렬, 이름이 `<프로젝트>_`로 시작하는 가장 긴 프로젝트 이름으로 하는 프로젝트 추정, 백엔드와 같은 입력 검사를 bigint로, 모두 지우기 대상·경고·결과 읽기). 모두 지우기는 연결이 살아 있을 수 있는 컨테이너(실행 중·일시 정지·다시 시작하는 중, 상태를 모름, IP가 있음)가 없는 네트워크를 대상으로 보고(docker는 살아 있는 연결이 없는 네트워크를 지운다) 그중 정지된 컨테이너만 연결된 네트워크를 경고 한 줄에 이름으로 보인다. 확인 여부는 `NETWORK_CONFIRMS`이고 manifest의 `Confirm`과 같아야 한다(`networks.test.ts`)

- 볼륨 보기(`volumes.go`, 시안 V2): 데이터 `?view=volumes`는 `Compose.getVolumes`(`listParams`)를 `ParseVolumes`로 읽는다. `containers`는 쉼표로 이은 문자열이라 `flexStrings`로 나누고 앞의 `/`를 떼며, `size`는 null(크기 모름)일 수 있다. 이름이 64자리 16진수면 `anonymous`다. 목록이 비었을 때만 `runtimeStopped`를 본다. 목록에는 드라이버 옵션을 담지 않는다(CIFS 비밀번호). `SharedCache` 5초, 창은 15초마다 받는다
  - 조작은 모두 관리자 전용이고 이름은 `volume-`로 시작한다. 대상 확인(`findVolume`)은 `ValidVolumeName`(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$`)을 거친 이름을 그 자리에서 새로 받은 `getVolumes`에서 찾고 목록의 값을 보낸다(`doDockerVolumeCmd`가 `command`·`name`을 이스케이프하지 않는다). 볼륨을 바꾸는 조작(만들기, 삭제, 모두 지우기)은 서버 백그라운드 작업이 돌면 409 `job_busy`이고(상세 정보는 작업 중에도 된다), 끝나면(실패해도) `clearOMVCache`와 `InvalidateAll`을 한다
  - `volume-remove`(확인): `doDockerVolumeCmd{command: "rm", name}` → `WaitBg`. 쓰는 컨테이너가 있으면(정지된 것 포함) docker가 거절하므로 프론트는 그런 볼륨을 확인 대화상자에서 빼고 쓰는 컨테이너를 보인다. 목록을 받은 뒤 생긴 컨테이너 등으로 docker가 거절하면 422 `compose_rejected`이고 `Detail`에 docker 출력을 담는다(`volumeRejected`). 여럿은 `useVolumeOps`가 하나씩 차례로 보내고, 실패는 행 아래에 docker 출력과 함께 남긴다(출력은 `details`에 따로 두고 다시 지우거나 닫으면 지운다)
  - `volume-inspect`: `doDockerVolumeCmd{command: "inspect"}` → `ReadBg`(256KiB). `ParseVolumeInspect`는 머리 줄을 건너뛰고(`inspectJSON`) 개요·옵션·라벨·원문을 준다. 비밀번호는 서버가 `******`로 가리므로 프론트에 드러내기 단추가 없다. 원문(`maskPasswords`)은 `password=`·`password2=`·`pass=` 값(쉼표·따옴표·줄바꿈 앞까지, JSON 이스케이프와 커널 cifs가 비밀번호 안 쉼표로 읽는 `,,`는 값)과 이름이 비밀번호인 칸(`"password": "…"`, `pass`·`passwd`·`sftp-pass` 꼴)을 가린다. 디코드한 옵션·라벨(`maskOption`)은 이름이 비밀번호면 값 전체를, 아니면 값 안의 `password=` 값을 쉼표 하나 앞까지(디코드한 값에서는 따옴표·역슬래시도 값의 글자) 가린다. 실패하면 OMV 문구를 감싸지 않는다
  - `volume-prune`(확인, 대상 `:unused`만): `doPrune{command: "volume prune"}`(OMV가 `--force`를 붙인다) → `ReadBg`. docker가 실패하면 422 `compose_rejected` + 출력. Docker 23 이상은 쓰는 컨테이너가 없는 이름 없는 볼륨만 지우므로 프론트는 그 볼륨을 대상으로 짐작해 한 줄로 보이고, 결과 출력의 `Deleted Volumes:` 아래 줄 수와 되찾은 공간(실패하면 docker 출력)을 알린다. 보내는 동안에는 상태를 바꾸는 조작을 막고 도구 막대에 진행을 보인다
  - `volume-create`(`volumes_create.go`): 대상은 새 이름(`ValidNewVolumeName`, `^[A-Za-z0-9][A-Za-z0-9_.-]{1,127}$`), 입력은 `ComposeVolumeInput{remote: ""|nfs|cifs, server, path, share, username, password, options}`(모르는 필드 거절). 서버는 IP면 `netip.ParseAddr` 뒤 다시 쓴 값(영역 지정 거절), 아니면 호스트 이름 칸 규칙(마지막 칸이 숫자뿐이면 거절: `192.0.2.010`·`999.1.1.1`), NFS 경로는 `/`로 시작, CIFS 공유 이름은 SMB 금지 문자 없음, 사용자 이름·비밀번호는 쉼표·제어 문자 없음, 옵션은 `이름[=값]`을 쉼표로 이은 것이고(제어 문자 거절. PHP `escapeshellarg`는 NUL에서 `\Exception`이 아닌 `ValueError`를 던진다) `addr`·`username`·`user`·`password`·`pass`는 따로 받는 칸이 있어 거절한다. 드라이버는 `local` 고정이고 드라이버 옵션·라벨은 받지 않는다(워크벤치)
    - `setVolume{name, driver: local, advanced, mounttype, device, mountoptions, driveropts: "", labels: ""}`. NFS는 `device=:<경로>`, `o=addr=<서버>[,옵션]`, CIFS는 `device=//<서버>/<공유>`, `o=addr=<서버>[,username=][,password=][,옵션]`이다. 같은 이름이 있으면 docker가 새로 만들지 않고 성공하므로 먼저 새로 받은 목록에서 409 `compose_name_taken`으로 거절하고, 끝난 뒤 목록을 다시 받아 없으면 422 `compose_rejected`(OMV 출력을 `Detail`에)로 알린다
    - 비밀번호: 입력으로만 받는다. 조작 기록(`server/action.go`)은 대상만 남기고 입력은 남기지 않으며, 서버가 기록하는 조작 오류(`ActionError.Error()`는 `Message`만)에 OMV 문구를 감싸지 않는다(`errCreateCall`). `setVolume` 예외 문구에는 명령줄이 그대로 들어 있으므로 `dockerOutput`으로 명령줄을 떼고, 남은 출력에서 그 비밀번호(그대로, `escapeshellarg`가 바꾼 꼴)와 모든 `password=` 값을 가린 것만 `Detail`에 담는다. 프론트는 비밀번호를 대화상자 상태에만 두고 열고 닫을 때 비우며, 미리보기("Docker에 넘길 옵션")에서 가린다
  - 새로 고침은 컨테이너 보기의 `refresh`를 쓴다(구역 캐시도 `views.more`로 함께 비운다). 바인드 경로 만들기(`Compose.createBindPath`)는 넣지 않고 "조작 더 보기"에서 워크벤치 `services/compose/volumes/createpath`를 연다
  - 프론트: `VolumesPage.tsx`(표·나누기 묶음·도구 막대·행 메뉴·확인), `volumes.ts`(프로젝트 추정 `<프로젝트>_`의 가장 긴 일치, 묶음, 찾기·정렬(기본 크기 내림차순, 값 없는 행은 뒤), 크기 막대, 새 볼륨 입력 검사와 미리보기, 정리 대상·결과), `volumesApi.ts`·`volumesHooks.ts`(공유 폴러, `useVolumeOps`), `VolumeCreateDialog.tsx`, `VolumeInspectDialog.tsx`. 확인 문구는 `VOLUME_CONFIRMS`이고 manifest의 `Confirm`과 같아야 한다(`volumes.test.ts`)
- 구역 공통: 이미지·네트워크·볼륨 목록 RPC는 Docker가 돌지 않아도 오류 없이 빈 목록을 주므로, 세 구역 모두 목록이 비었을 때만 `runtimeStopped`로 확인해 응답의 `runtimeStopped`에 담고 화면은 Docker 정지 안내를 보인다(네트워크는 기본 네트워크가 늘 있어 빈 목록 자체가 Docker가 답하지 않은 것이다). 세 구역의 상태를 바꾸는 조작은 서버 작업(compose 명령, 이미지 받기, 시스템 업데이트)이 하나라도 돌면 409 `job_busy`(`Jobs.Busy()`)이고, 화면도 그동안 막는다(`jobBusy`: 창이 주는 `current`·`other`). 상세 정보는 작업 중에도 된다. 창은 작업(compose 명령, 이미지 받기)이 끝나면(`jobs.ts`의 `watchJobs`: 진행 중이던 작업이 사라졌거나 기억한 것보다 늦게 끝난 작업이 생겼을 때. 작업 목록을 받는 사이에 시작해 끝난 짧은 작업도 잡고, 가장 최근에 끝난 작업이 목록에서 빠져 더 일찍 끝난 작업으로 바뀌는 것은 끝난 것으로 보지 않는다) `refresh`로 OMV·maru 캐시를 비운 뒤 구역 페이지에 `jobEndSeq`(`section.ts`의 `SectionPageProps`)를 올린다. 작업이 끝난 것만 보고 바로 받으면 캐시를 비우기 전의 목록이 올 수 있어서다. 이미지 구역은 평소 60초마다 받으므로 이 값을 보고 다시 받는다. docker 명령이 실패하면 OMV는 `ExecException`("Failed to execute command '<명령 줄>'[ with exit code '<n>']: <출력>", 동기 실행만 종료 코드가 있다)을 던진다. 명령 줄에는 입력 값(CIFS 비밀번호 등)이 들어 있으므로 화면에 보이기 전에 `dockerout.go`의 `dockerOutput`으로 명령 줄을 떼고, 이미지·네트워크·볼륨 구역은 상태를 바꾸는 조작(만들기, 삭제, 연결·끊기, 모두 지우기. 이미지 받기는 서버 작업의 결과로 알린다)을 docker가 하지 않았으면 `dockerRejected`(422 `compose_rejected`, `Detail`에 출력, `Error()`와 로그에는 넣지 않음)로 알린다. 볼륨 만들기만 출력에서 비밀번호를 가려야 하므로 `volumeNotCreated`가 같은 응답을 만든다. 상세 정보(`*-inspect`)의 실패는 출력을 담지 않는다(볼륨은 출력에 비밀번호가 있을 수 있다). 프론트는 `api.ts`의 `isOutput`·`retryBusy`(같은 대상의 조작이 서버에서 아직 돌면 다시 묻는다)·`rejectedDetail`을 함께 쓰고, 행의 실패와 모두 지우기의 결과 대화상자에 출력을 보인다
- 창(`src/addons/container-manager/`): `ContainerManagerWindow.tsx`가 기본 보기(프로젝트, 컨테이너, 이미지·네트워크·볼륨 구역, 전역 환경 변수, 편집기·새 프로젝트)와 그 위에 덮는 작업 보기(`JobPage.tsx`)를 바꾼다. 작업 보기는 기본 보기를 숨기기만 하므로 편집 중인 내용이 남는다. 방금 시작해 아직 작업 목록에 없는 작업(`started`)은 이전 작업 대신 시작하는 중으로 그리고, 작업 보기를 닫는 단추(돌아가기·닫기)도 그린 작업을 따른다. 닫으면 아래 기본 보기로 돌아가고, 이미지 받기 작업이면 아래가 목록 화면(프로젝트, 컨테이너, 구역)일 때만 이미지 보기로 옮긴다(편집기·새 프로젝트·전역 환경 변수 위에서는 그 화면으로 돌아간다). 실패 안내는 실제로 실패한 단계의 이름을 적고(`projects.ts`의 `failedSteps`. 시간 초과·연결 끊김·다시 시작으로 결과를 모르는 단계는 실패로 적지 않는다), 그런 단계가 없으면 작업의 이유를 적는다. 이유는 `jobs.ts`의 `managerJobReason`이고, 이미지 받기의 `job_lost`·`job_reboot`는 프로젝트 상태 대신 이미지 목록을 확인하게 한다. 작업은 `addons/common/useJobs`의 `useJobs`·`useJobOutput`·`useKeepAlive`를 시스템 업데이트와 함께 쓰고, 알림의 "열기"·"출력 보기"는 `nav.ts`의 `showJob`으로 그 작업을 연다. 확인 문구는 `labels.ts`의 `CONFIRMS`이고 manifest의 `Confirm`과 같아야 한다(`labels.test.ts`)
  - 프로젝트 표(`ProjectsPage.tsx`)의 열 정렬은 `projects.ts`의 `sortProjects`(기본은 상태순: `stateRank`가 `stateBadges`에서 모두 실행 중·일부 실행 중·정지됨·내려감·선택 서비스만 순위를 구함, 같은 값은 이름 오름차순, 값 없는 행은 방향과 무관하게 뒤)다. 정렬 상태는 편집기에 다녀와도 남게 `ContainerManagerWindow`가 가지며 저장하지 않는다. 여러 프로젝트 명령은 받은 목록(백엔드의 이름 순서)에서 고른 프로젝트를 보내므로 표의 정렬과 상관없이 이름 순서로 실행한다(상태순은 10초마다 바뀔 수 있다)
  - 편집기(`CodeEditor.tsx`, CodeMirror 6, `React.lazy` 지연 청크): YAML(`@codemirror/lang-yaml`)과 환경 변수 파일(작은 `StreamLanguage`)의 구문 강조, 찾기·바꾸기(`@codemirror/search`, 문구는 `EditorState.phrases`로 번역), 탭 문자 표시, 저장 거절 줄 표시. 탭마다(본문, env, override) 편집기 하나다. 도움말(OMV가 저장할 때 바꾸는 자리 표시자)은 단추를 눌렀을 때만 편집기 옆에 펼친다
  - CodeMirror가 `cm-*` 클래스를 쓰므로 창 클래스 접두사는 `cmgr-`, 강조 클래스는 `cme-*`다. CodeMirror 스타일은 style-mod가 넣으므로 CSS 파일을 import하지 않고, 덮어쓰는 규칙은 `container-manager.css`에서 `.cme .cm-editor …`로 명시도를 높인다

#### 디스크 용량 분석 (`disk-usage`)

설계는 [disk-usage.md](disk-usage.md). 애드온 계약은 앱 등록(manifest, capability)에만 쓰고 `Fetch`·`Actions`가 없다. 스캔은 요청 하나가 끝까지 기다리는 조작에 맞지 않으므로 자체 라우트(`/api/disk-usage/*`)를 둔다. `requires.tools`는 `ncdu`이고 관리자 전용이 아니다(일반 사용자는 홈과 공유 폴더). 창 하나이고 위젯은 없다.

#### Tailscale (`tailscale`)

OMV에는 Tailscale 플러그인이 없어 OMV RPC 경로가 없다. 그래서 NAS에 설치된 tailscale CLI(Debian 패키지, 1.104.7에서 확인)를 직접 쓴다. CLI 명령·설정을 어디까지 다루는지와 출력 형식은 [data-sources.md](data-sources.md)의 "Tailscale CLI", root 연산은 [helper.md](helper.md)의 "Tailscale"에 있다. 시안은 Design 캔버스 "Tailscale 애드온 시안"의 A(사이드바)다.

- **권한 분리**
  - 읽기: maru가 maru 서비스 사용자로 CLI의 읽기 명령을 실행한다(`tailscale.CLI`, `tailscalecli.Run`). tailscaled는 소켓 상대 uid로 권한을 정하고, root와 운영자(`operator`)가 아닌 로컬 사용자에게는 읽기만 허락한다(Linux에는 sudo 그룹 예외가 없다). 인자는 코드에 고정하고, 브라우저 값은 `ping` 대상 하나(지금 기기 목록에 있는 Tailscale 주소)뿐이다. 셸 없이 빈 환경 변수로 실행하고, 명령마다 시간 제한(읽기 5초, `ping` 12초)과 stdout 상한(4MiB)을 둔다. stderr는 응답·로그에 담지 않는다(로그인 주소가 섞일 수 있다). tailscaled에 닿지 못했다는 문구만 `tailscalecli.DaemonDown`으로 가린다
  - 쓰기: 권한 도우미 root 연산 `tailscale.up`·`tailscale.down`·`tailscale.logout`·`tailscale.set`(manifest `root`, `ActionRequest.Root`)으로만 한다. 상승한 관리자 세션이어야 한다
  - 쓰지 않는 길: `tailscale set --operator=<maru 서비스 사용자>`(maru가 뚫리면 도우미 없이 Tailscale SSH·Funnel·경로를 바꿀 수 있다. `docker` 그룹 금지와 같은 이유), 인자를 그대로 받는 범용 "tailscale 실행" 연산, LocalAPI(Unix 소켓 위 HTTP) 직접 호출(도우미는 `net/http`를 링크하지 않고(`TestNoWebDependencies`), CLI가 더 안정된 인터페이스다)
- **관리자 전용**(`requires.admin`): 기기 목록에 테일넷 사용자의 로그인 이름(전자 우편)과 모든 기기의 주소가 있다. `requires.tools`는 `tailscale`이다(위 "capability 감지")
- **현황**(`Fetch`, provider `tailscale-cli`)
  - 기본(위젯, 30초): `status --json`만 읽는다
  - 상세(`?detail=1`, 창 5초, 로그인 대기 2초): `get --json`(설정), `dns status --json`, `serve status --json`(Funnel 포함), `lock status --json`과 호스트 정보를 더한다
  - 두 응답을 각자 `SharedCache`(3초, 조작 뒤 `Invalidate`)로 세션 사이에 함께 쓴다. `ViaTailnet`은 요청마다 다르므로 캐시에 두지 않고 복사본에 넣는다
  - `status`를 읽지 못하면 오류다. tailscaled에 닿지 못했으면 오류 대신 `daemon: stopped`를 주고, 창은 서비스를 켜는 명령을 보인다. 나머지 읽기가 실패하면 그 항목을 비우고 `failedSources`에 출처를 담는다
  - `status --json`에 남는 `AuthURL`은 파서 구조체에 필드를 두지 않아 응답에 섞이지 않는다
  - 호스트 정보(`/proc` 직접 읽기, `fs.FS` 주입): IP 포워딩(`sys/net/ipv4/ip_forward`, `sys/net/ipv6/conf/all/forwarding`)과 LAN 서브넷(`net/route`의 게이트웨이 없고 `RTF_UP`이며 호스트 경로(`RTF_HOST`)가 아닌 경로, `net/if_inet6`의 전역 주소). 루프백, Tailscale, 컨테이너·가상 머신 브리지와 그 짝(`docker`, `br-`, `veth`, `virbr`, `lxcbr`, `incusbr` 등, `skipInterface`)은 뺀다. 일반 브리지(`br0`)는 LAN이다. maru 유닛은 `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`라 AF_NETLINK가 필요한 `net.Interfaces()`가 실패하므로 `/proc`을 읽는다
  - 승인 상태: 광고한 경로·출구 노드가 `Self.PrimaryRoutes`·`AllowedIPs`에 없으면 관리 콘솔 승인 대기다. 관리 콘솔 링크는 MagicDNS 접미사가 `.ts.net`일 때만 보인다(Headscale 등 다른 제어 서버는 숨김)
- **조작**(모두 관리자, root 연산을 부르는 조작은 시간 제한 70초)
  - `connect`(`Query`, `tailscale.up`): 결과는 `{backendState, authUrl?}`다. 로그인 주소는 사용자 정보 없는 `https://` 절대 주소이고 2048자 이하일 때만 넘긴다(`validAuthURL`, 아니면 502 `tailscale_failed`)
  - `disconnect`·`logout`(확인, `tailscale.down`·`tailscale.logout`)
  - `apply`(`Input`, `tailscale.set` 한 번): 바뀐 설정만 받는다. 모르는 필드를 거부하며 읽고(`DisallowUnknownFields`) 도우미와 같은 검사(`proto.ValidTailscaleSet`)를 먼저 한다. 출구 노드는 지금 기기 목록에서 출구 노드로 쓸 수 있는 기기(`ExitNodeOption`)의 Tailscale 주소여야 한다
  - `ping`(`Query`, maru가 실행): `ping -c 3 --timeout=2s --until-direct=false <주소>`. 직접 연결이 안 되면 종료 코드가 1이어도 결과는 나오므로, 종료 코드가 아니라 출력의 답·시간 초과 줄로 판단하고 그 줄만 담는다
- **로그인 주소**: 그 주소로 로그인한 사람의 테일넷에 이 NAS가 붙는다. 그래서 `connect`를 요청한 관리자의 응답에만 담고 현황·알림·로그·오류·저장에 넣지 않는다. 화면은 로그인 대화상자의 컴포넌트 상태에만 둔다. tailscaled 자신은 이 주소를 journal(`tailscaled.service`)에 남기며 maru가 막을 수 없다(VM에서 maru·도우미 로그와 maru 응답에는 없고 tailscaled journal에만 있는 것을 확인했다). 사용자 문서의 한계에 적는다
- **창**(`src/addons/tailscale/`, `TailscaleWindow.tsx`, 설정 앱과 같은 `shell/SidebarLayout`)
  - 페이지: 개요(연결 스위치와 로그인, 주소, 이 기기, 네트워크 역할, 기기 요약, Tailscale 경고, IP 포워딩 경고), 기기(거르기·찾기·핑), 경로·출구 노드(서브넷 공유와 LAN 서브넷 제안, 출구 노드 제공·사용, 출구 노드를 쓰는 동안 LAN 접근), 설정(일반, 연결, 원격 접속, 고급, 계정), 진단(핑, DNS, 공유 중인 서비스, Tailnet Lock)
  - 조작 상태는 `useControl.tsx`가 가진다: 도우미 상태(`/api/helper`)로 바꿀 수 있는지(`controlBlock`: 도우미 없음, 다시 로그인 필요, 상승할 수 없는 계정. 이유는 `ReadOnlyBanner`), 경로·설정 페이지가 함께 쓰는 초안, 진행 중인 조작. 요청은 `api.ts`가 `withElevation`으로 보낸다
  - 경로·설정 페이지에서 바꾼 값은 초안에 두고 아래 적용 막대(`PendingBar`)로 한 번에 적용한다. 바뀐 항목과 사이드바의 페이지에 바뀜 표시가 붙는다. 적용 확인(`ApplyConfirm`)은 바뀐 설정마다 전→후와 경고(`settingsWarnings`: 받은 경로와 LAN 겹침, Tailscale 주소로 접속 중인데 들어오는 연결 막기, Tailscale SSH 켜기, 출구 노드 사용·LAN 접근 끄기, IP 포워딩 꺼짐, 자동 업데이트 켜기, 테일넷 DNS 켜기)를 보이고, 경고가 있으면 위험 단추다. 적용한 뒤에는 현황이 바뀐 값을 보일 때까지(새 응답 3개까지) 초안을 남겨 옛 값이 잠깐 보이지 않게 한다
  - 화면 검사(`settings.ts`, Vitest): 기기 이름(DNS 라벨), 서브넷(CIDR 형식, 호스트 비트, 기본 경로, Tailscale 범위, 중복, 64개), 출구 노드 사용과 제공을 함께 켜지 않기(`exitConflict`, CLI가 거절한다). 출구 노드를 고르면 LAN 접근 허용을 켠다(값이 없을 때)
  - 로그인 대화상자(`LoginDialog.tsx`): 주소를 QR(지연 청크 `uqr`, 인증 앱 QR과 같은 `qrPath`), 복사, 새 탭으로 열기로 보인다. 상세를 2초마다 받아(탭이 보일 때만) `Running`이나 `NeedsMachineAuth`가 되면 닫는다
  - `ViaTailnet`이면 연결 끊기·로그아웃 확인에 "이 화면의 연결이 끊긴다"를 더하고, 들어오는 연결 막기는 경고로 보인다. LAN 주소로 들어왔어도 서브넷 경로를 거쳤을 수 있으므로 확인 문구 자체는 늘 보인다
- **위젯**: 2×1(상태, IPv4 주소)부터 4×2(기기 수, 사용 중인 출구 노드)까지 하나다. 키 만료가 가까우면 상태 바로 아래에 경고 줄을 둔다
- **아이콘**: Tailscale 공식 아이콘(`tailscale/tailscale`의 `client/systray/tailscale.svg`, BSD-3-Clause, `vendor/icons/tailscale/`)이다. 색을 바꾸거나 `-symbolic`·`mask-image`로 그리지 않고(브랜드 가이드가 단색 형식을 피하라고 한다) 위젯 머리글도 컬러 `<img>`로 둔다. 출처·라이선스·상표 문구는 `vendor/icons/tailscale/NOTICE`, 정보 페이지의 고지는 `settings/about/notices.ts`
- **나중·제외**: `.claude/docs/roadmap.md`의 "Tailscale"과 [data-sources.md](data-sources.md)의 "Tailscale CLI"

### 시스템 정보 (`system-info`)

- 시스템 정보 창이 첫 내장 애드온이다. 위젯은 `/api/system`(`Reader.System`, CPU는 백엔드가 직전 샘플과 비교), 창은 `GET /api/addons/system-info`(`Reader.Stats`)를 쓴다
- CPU 사용률·RAM·가동 시간 요약이 첫 위젯(`SystemInfoWidget`, 기본 3×2, 2×2~4×3)이다. 2칸 너비에서는 메모리 용량을 빼고 가동 시간을 두 줄로 나눈다
- 창 데이터는 누적 카운터와 단조 시각(`sampledAtMs`)이다: `/proc/stat`의 전체·코어별(`cpuN`, 꺼진 코어는 빠지므로 id로 맞춤) tick(전체, idle + iowait, 커널 = system + irq + softirq. steal은 하이퍼바이저 시간이라 커널에 넣지 않는다), `/proc/meminfo`, `/proc/uptime`, `/proc/loadavg`(부하 평균, 실행 중·전체 스레드 수), 물리 인터페이스 합계(네트워크 애드온의 reader, `virtual` 제외), 물리 디스크 합계(`/proc/diskstats` 중 `/sys/block/<이름>/device` 링크가 있는 장치. 파티션·loop·md·dm·zram은 빠진다). 네트워크·디스크·부하 평균을 읽지 못하면 그 값만 뺀다
- 메모리 구성(`memoryDetail`)은 htop 방식이다: 공유 = Shmem, 캐시 = Cached + SReclaimable − Shmem(`Cached`에 Shmem이 들어 있다), 버퍼 = Buffers, 여유 = MemFree, 압축 = zswap 풀(`Zswap`, 압축 뒤 크기) + zram 장치(`/sys/block/zram*/mm_stat`의 mem_used_total), 앱 = 나머지. 합이 늘 MemTotal이 되게 여유·버퍼·공유·캐시·압축 순으로 남은 양 안에서만 뗀다(`MemInfo.Detail`). `MemTotal`·`MemAvailable` 말고는 줄이 없으면 0이다(옛 커널의 `Zswap`). ZFS ARC는 `Cached`에 잡히지 않아 앱으로 보인다(사용 중 = MemTotal − MemAvailable도 같은 한계)
- 사용률·속도는 창이 직전 응답과의 차이로 구한다(`stats.ts`의 `appendSample`). 규칙은 네트워크의 `computeRates`와 같다: 간격이 30초를 넘거나 백엔드가 다시 시작하면 기록을 새로 시작하고, 카운터가 줄면 그 점만 비운다. 첫 값이 주기만큼 늦지 않게 공유 폴러의 `warmupMs`(250ms)로 두 번째 요청을 빨리 보낸다
- 갱신(`useSystemStats.ts`): 보이는 동안 1초, 탭을 숨기거나 창을 최소화하면 2초마다 가져온다. 기록은 창이 열려 있는 동안 계속 쌓아 돌아왔을 때 그사이 그래프가 이어지고, 창을 닫으면 버린다(백엔드 상태 없음)
  - 기록기(`addons/common/recorder.ts`)가 창이 열려 있는 동안 공유 폴러에 2초 주기로 붙어 `reduce`로 기록을 쌓고, 보기는 보이는 동안만 기록기를 구독해 그린다(`useSyncExternalStore`). 보이는 동안은 1초 주기로 한 번 더 붙어 공유 폴러가 짧은 주기를 쓴다
  - 타이머는 Worker 타이머(`workerTimer.ts`, `timer.worker.ts`)다. 숨긴 탭의 메인 스레드 타이머는 브라우저가 늦추지만 Worker 안의 타이머는 늦추지 않는다. Worker를 만들 수 없거나 불러오지 못하면(node 테스트, 업그레이드 뒤 옛 탭이 지워진 파일을 요청) `setTimeout`으로 대신한다
  - 한계: 사파리처럼 숨긴 페이지를 멈추는 브라우저, 크롬의 탭 정리(메모리 절약으로 탭을 버림)에서는 기록이 끊긴다. 컴퓨터가 잠들었다 깨어 간격이 30초를 넘으면 기록을 새로 시작한다. 창을 처음 열 때는 빈 그래프에서 시작한다
  - 프로세스 목록은 프로세스 페이지가 보일 때만 `?processes=1`로 받는다(`setProcessesWanted`). 그 페이지를 열면 주기를 기다리지 않고 바로 한 번 가져오고(`refresh`), CPU 값은 그다음 응답부터 나온다. 성능 페이지의 프로세스·스레드 수는 목록 없이 백엔드가 센 값(`tasks`, `/proc`의 PID 디렉터리 수와 `/proc/loadavg`)이다
- 창 모양은 Windows 11 작업 관리자를 따른다. 관리자에게는 사이드바([성능] [프로세스], 설정 앱과 같은 틀인 `shell/SidebarLayout`, 720px보다 좁으면 덮어 열기)를, 그 밖의 사용자에게는 사이드바 없이 성능 페이지만 보인다. 처음 페이지는 성능이다. 데이터 훅과 고른 자원은 페이지의 부모(`SystemInfoWindow`)에 있어 페이지를 바꿔도 기록과 프로세스 CPU 값이 이어진다
- 성능 페이지(`PerformancePanel.tsx`): 왼쪽 자원 목록(CPU, 메모리, 디스크, 네트워크, 부하 평균. 세로 tablist, 작은 그래프와 지금 값)에서 고른 자원을 오른쪽에 큰 그래프와 세부 값(CPU는 사용률·커널·코어 수·프로세스·스레드 수·가동 시간. 메모리는 사용 중·사용 가능·전체·스왑, 디스크·네트워크는 두 속도, 부하 평균은 1·5·15분·실행 중·코어 수)으로 보여 준다. 그래프는 최근 60초다
  - 메모리는 사용량 그래프 아래에 지금 메모리 구성(앱·공유·압축·버퍼·캐시·여유)을 가로 막대로 보인다(`MemoryComposition.tsx`, 조각 계산은 `memory.ts`). 조각 사이는 창 배경색 2px 틈이고 0인 항목은 빠진다. 항목별 값 목록은 두지 않고(막대 아래가 세부 값과 겹쳐 길어진다) 툴팁으로 이름·크기·비율을 보인다: 조각에 포인터를 올리거나, 막대에 포커스를 두고 좌우 화살표로 고른다(그래프의 십자선과 같은 방식, Esc로 닫음). 막대의 접근성 이름에 모든 항목을 담는다
  - 부하 평균은 1·5·15분 선 세 개다. 누적 값이 아니라 첫 응답부터 지금 값을 보인다. y축은 코어 수(모든 코어가 바쁜 부하)이고 부하가 넘치면 올림한 정수로 늘어난다(`loadAxisMax`)
  - 페이지가 560px보다 좁으면(컨테이너 쿼리) 자원 목록을 그래프 위 한 줄로 바꾸고 작은 그래프를 뺀다. 항목은 내용 너비보다 줄지 않고 남는 너비를 나눠 가지며 모자라면 가로로 스크롤한다(440px 창에서는 스크롤 없이 들어간다). 이름은 줄을 바꾸지 않고, 부하 평균은 1분 값만 보인다
  - 그래프는 의존성 없는 SVG다(`UsageChart.tsx`, 좌표는 `chart.ts`). 십자선과 모든 계열의 값을 담은 툴팁(포인터, 키보드 좌우 화살표)이 있다. 두 계열 그래프의 범례는 아래 세부 값의 계열 키가 맡는다. 한 그래프에 축은 하나다(네트워크와 디스크는 자원을 나눈다). %는 0~100 고정, 속도 축은 1·2·5 × 1024ⁿ(`niceMax`)이다. 자원 목록의 작은 그래프는 꾸밈이라(`decorative`) 툴팁·접근성 이름 없이 행이 포인터를 받는다
  - 계열 색은 dataviz 기준 팔레트 1~5번을 그 순서대로 창 배경(light·dark)에 맞춰 인접 쌍으로 검사한 값이다(`system-info.css`의 `--sysinfo-series-*`, 요소는 `.s1`~`.s5`로 `--sysinfo-color`를 받는다). 부하 평균의 세 선(1~3번)은 모든 쌍으로도 통과한다. 밝은 배경에서 3~5번은 대비가 3:1보다 낮다. 부하 평균은 계열 키가 붙은 세부 값이 라벨이고, 메모리 구성 막대는 툴팁과 접근성 이름이 이름을 알린다. 글자에는 계열색을 쓰지 않는다
  - CPU 그래프 영역의 우클릭 메뉴(Shift+F10, 길게 누르기)로 전체 사용률과 코어별 작은 그래프(작업 관리자의 논리 프로세서 보기)를 바꾼다. 코어별 격자는 그래프 영역을 채우고 정사각형에 가깝게(4코어 2×2) 놓이며, 격자가 포커스를 받아 키보드로도 메뉴를 연다
  - 같은 메뉴의 "커널 시간 표시"(기본 켜짐)를 켜면 전체·코어별 그래프에 커널 시간을 사용률과 같은 색의 진한 면으로 겹친다(작업 관리자 방식, `UsageChart`의 `kind: 'part'` 계열). 세부 값의 커널 %는 끄더라도 늘 보인다
- 프로세스(관리자): provider `proc-processes`(`Requires{Admin}`)가 `/proc/<pid>/stat`(comm은 마지막 `)`에서 자르고, 커널 스레드는 flags의 `PF_KTHREAD`로 판단. 좀비도 명령줄이 비므로 명령줄로 판단하지 않는다), `status`(실제 uid, VmRSS), `cmdline`(512바이트에서 글자 경계로 자름)을 읽는다. 사용자 이름은 `os/user`로 찾고 모르면 uid다. 읽는 사이 끝난 프로세스는 건너뛰고, 목록을 읽지 못하면 `failedSources`로 알린다
  - 일반 사용자 응답에는 넣지 않는다. 명령줄에 비밀이 있을 수 있고, OMV도 `System.getTopInfo`를 관리자 전용으로 둔다
  - CPU 사용률은 프로세스 tick 차이 / 모든 코어 tick 차이(전체 대비 0~100%)이고, 표의 우클릭 메뉴("CPU 사용률 기준 ▸")에서 코어당 100%(top 방식, × 코어 수)로 바꾼다. 성능 페이지의 CPU는 늘 0~100%다. PID 재사용은 시작 시각(`startTicks`)으로 구분한다
  - 검색(이름·명령줄·사용자·PID), 커널 스레드 표시(기본 숨김), 열 정렬(기본 CPU 내림차순, 값이 없는 행은 뒤)은 창 상태라 저장하지 않는다. 좁은 창에서는 상태·사용자 열을 숨긴다(공통 표의 `hideBelow`)
- 두 우클릭 메뉴의 설정(`cpuGraph`, `cpuKernel`, `cpuScale`)은 사용자별로 저장한다. `cpuKernel`은 저장한 적 없으면(옛 설정 파일, 옛 탭의 저장) 켜짐이다(`PUT /api/preferences/system-info`, `sysinfoPrefsStore.ts`). 창이 열려 있는 동안 불러오고, 불러오기 전이나 실패하면 기본값을 보이고 메뉴 항목을 비활성으로 둔다
- 창 기본 크기는 사이드바·자원 목록·그래프가 나란히 넉넉하게 들어가는 960×600(실측), 최소 440×360이다(사이드바는 덮어 열고, 자원 목록은 한 줄, 세부 값은 스크롤)
- 전원 조작(관리자, `power.go`): 프로필 메뉴의 "전원" 모달이 쓴다(`.claude/rules/frontend-shell.md`의 "작업표시줄 트레이와 프로필 메뉴"). 조작 `shutdown`·`reboot`·`standby`는 대상이 없어 빈 대상만 받고, `System.shutdown`·`reboot`·`standby`를 `{delay: 2}`로 부른다. delay가 있으면 OMV가 fork해 바로 응답하므로 204가 브라우저에 닿은 뒤 시스템이 내려간다. 조작 키(`system-info` + 빈 대상)가 같아 전원 조작은 한 번에 하나다
  - 절전(`standby`)은 OMV 전원 관리의 대기 방식을 따르고, 지원하지 않는 방식이면 OMV가 전원을 끈다(`data-sources.md`의 "조작에 쓴 출처"). 그래서 모달을 열 때 `?power=1`(provider `omv-power`, `PowerMgmt.get`의 `standbymode`와 `PowerMgmt.enumerateStandbyModes`)로 받아 쓸 수 있는지 정한다. 읽지 못하면 `failedSources`로 알린다
- 프로세스 종료 같은 조작은 `.claude/docs/roadmap.md`에 있다

## 내장 애드온

### 위치와 등록

- 백엔드
  - `backend/internal/addons`: 계약(`Addon`, `Provider`, `Registry`, `Classify`, `WritesEnabled`), capability 감지·계산, TS 생성
  - `backend/internal/addons/<id>/`: manifest와 provider, 그리고 필요하면 API 핸들러. 계약 패키지를 import한다
  - `backend/internal/addons/builtin`: 정적 목록(`builtin.New`). 계약 패키지와 각 애드온이 서로 import하지 않게 따로 둔다
- 프론트엔드
  - `frontend/src/addons/<id>/`: 보기 컴포넌트(창, 위젯)와 데이터 훅
  - `frontend/src/addons/registry.ts`: 애드온 id별 보기 컴포넌트(`ADDON_VIEWS`). manifest가 선언한 보기마다 `Window`·`Widget` 컴포넌트가 있어야 한다(tsc가 검사)
    - 보기는 `lazyView`(`React.lazy`)로 등록해 보기마다 청크가 나뉜다. 바탕화면에 놓거나 연 애드온의 코드만 내려받고, 진입 청크는 애드온 수와 함께 커지지 않는다. 그리는 쪽(`Window`의 `WindowBody`, `WidgetFrame`)은 `shell/ViewBoundary`로 감싼다
  - `frontend/src/widgets/`: 위젯 그리드·배치 계산(`grid.ts`, `layout.ts`), 위젯 목록(`catalog.ts`), 저장 배치 저장소(`store.ts`). 창의 `src/windows/`와 서로 import하지 않는다
  - `frontend/src/addons/common/`: 애드온이 함께 쓰는 `poller.ts`, `format.ts`
  - `windows/apps.ts`는 창 보기가 있는 애드온을 manifest에서 만들고 준비 중 앱과 합친다. 준비 중 앱과 같은 id의 애드온을 만들면 준비 중 앱을 지운다
- 내장 목록에는 런타임 로딩과 Go `plugin` 패키지를 쓰지 않는다
  - `lazyView`의 지연 로딩은 이 정적 목록 안의 일이다. 목록과 `AddonId`는 컴파일 타임에 정해지고, 빌드에 들어간 보기 코드를 내려받는 시점만 늦춘다
  - 저장소 밖 애드온은 애드온 패키지로만 더한다([addon-packages.md](addon-packages.md)). 패키지는 `AddonId`·`ADDON_VIEWS`에 들어가지 않고 앱 종류 `'addonpkg'`로 따로 그린다

### manifest 원본과 id 일치 검사

- Go 구조체가 원본이다. `cmd/genaddons`가 `frontend/src/addons/manifests.gen.ts`(`MANIFESTS`, `AddonId`)를 `as const`로 생성하고, `make types`가 tygo와 함께 실행한다
  - JSON 파일 공유는 쓰지 않았다. `go:embed`는 패키지 밖 파일을 읽을 수 없고, Vite `server.fs.allow`에 backend 경로를 열어야 하며, JSON import는 리터럴 타입이 넓어져 `AddonId`를 얻으려면 결국 생성이 필요하다
- 백엔드·프론트 id 일치는 두 겹으로 검사한다
  1. Go 골든 테스트(`builtin`): 커밋된 `manifests.gen.ts`가 생성 결과와 같은지. 실패하면 `make types`를 실행한다. 테스트 캐시는 backend 모듈 밖 파일 변경을 추적하지 않으므로 `make test`는 Go 테스트를 `-count=1`로 실행한다
  2. tsc: `ADDON_VIEWS`는 애드온 id마다 manifest의 보기에 맞는 컴포넌트를 요구하므로, 보기가 빠지거나 없는 id가 있으면 오류가 난다. `title`·`icon`은 `AddonManifest` 타입으로 번역 키·아이콘 이름인지 검사한다

### 새 애드온 추가 체크리스트

1. 데이터 출처를 정하고 [data-sources.md](data-sources.md)에 추가한다. root가 필요한 정보는 OMV RPC로만 가져온다(디스크 전체 스캔은 예외, `data-sources.md`의 "원칙")
2. RPC 메서드 이름과 역할은 추측하지 않는다. `/usr/share/openmediavault/engined/rpc/*.inc`에서 확인한다
3. manifest의 `requires`와 `rpc.read`를 채운다. `rpc.write`는 조작(`Addon.Actions`)이 부를 메서드만 채운다
   - 새 플러그인이 필요하면 `knownPlugins`에 패키지와 `.inc` 파일을 추가한다(`dpkg -S`로 확인)
4. provider를 만든다
   - 입력부(`fs.FS`, RPC 클라이언트)를 주입받게 한다
   - `testdata/`에 합성한 픽스처로 테스트한다. 식별 정보(시리얼, MAC, IP, 호스트 이름, 사용자 이름)는 가짜 값으로 바꾼다
5. `Addon.Fetch`로 응답을 만들고(OMV는 `Request.RPC`로만), 응답 구조체는 `api.AddonSources`를 품게 해 `internal/api`에 추가한다. 입력은 `builtin.Deps`·`HostDeps`에 두고 `builtin.New`에 등록한 뒤 `make types`를 실행한다(`types.gen.ts`, `manifests.gen.ts`). OMV RPC를 쓰면 `omvfake`에 합성 응답을 추가한다
6. 프론트 보기 컴포넌트(창, 위젯)를 만들어 `addons/registry.ts`에 `lazyView`로 등록한다(정적 import 금지, 진입 청크에 들어간다). 같은 id의 준비 중 앱이 있으면 지운다
   - capability가 없을 때의 안내는 창·위젯 틀(`AddonUnavailable`, 위젯은 `compact`)이 처리한다. 보기 컴포넌트는 "연결 끊김" 상태를 처리한다
   - 주기 요청은 `poller.ts` 방식을 따르고 보기의 `active`가 false면 멈춘다. 위젯은 로그인한 동안 계속 떠 있으므로 갱신 주기를 창보다 길게 잡는다
   - 위젯 보기는 `size`(칸)를 받는다. manifest의 최소 크기부터 최대 크기까지, 한국어·영어 모두 내용이 넘치지 않는지 브라우저에서 잰다
   - 목록형 창 보기의 최상위는 `.addon-window`(최대 폭 가운데 열)로 둔다. 창을 꽉 채우는 앱형 창만 쓰지 않는다(`.claude/rules/frontend-shell.md`의 "창 내용 폭")
   - 공통 클래스(`addons/common/common.css`)로 부족한 스타일만 `addons/<id>/<id>.css`에 두고 `src/index.css`의 애드온 import 목록에 알파벳순으로 넣는다(`.claude/rules/frontend.md`의 "CSS 배치")
7. 아이콘은 리졸버 매핑 테이블에 추가한다
8. `make check`, `make build`

## 향후 고려 (구현하지 않음)

공개 후 필요해지면 다시 검토한다.

### 선언형 애드온

- YAML 같은 데이터만으로 정의한다. "이 RPC를 호출해 표·게이지·키-값으로 보여 준다" 정도다. OMV workbench의 `dashboard.d/*.yaml` 위젯과 같은 방식이다
- 실행하는 코드가 없으므로 비교적 안전하다. RPC 허용 목록과 쓰기 제한도 manifest 검사로 그대로 강제할 수 있다
- tempmon, zfs, nut처럼 RPC 하나를 표로 보여 주면 되는 플러그인 대부분이 여기에 해당한다
- 애드온 패키지(아래)의 manifest·설치·검토 화면에 보기 종류를 더하는 방식으로 붙일 수 있다. 그리는 쪽은 호스트이므로 프레임이 필요 없다

### 코드 애드온

애드온 패키지로 만들었다([addon-packages.md](addon-packages.md)). 이 대시보드가 OMV와 같은 출처로 서빙될 수 있으므로 서드파티 JS는 `sandbox="allow-scripts"` iframe(불투명 출처)에서만 돌리고 호스트와는 postMessage로만 통신한다. 백엔드는 Go `plugin` 대신 별도 프로세스(유닉스 소켓 HTTP)를 maru가 중계한다.

### 공개 시 라이선스

- 아이콘 테마 Colloid는 GPL-3.0이다. 빌드 결과에 함께 들어가므로 프로젝트와 배포물의 라이선스를 정할 때 이 점을 고려한다
