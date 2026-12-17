#!/usr/bin/env bash
# 개발 서버 실행: 백엔드(go run, 루프백)를 백그라운드로, Vite(LAN 공개)를 포그라운드로 띄운다.
# Ctrl+C로 Vite를 끄면 백엔드도 함께 종료된다.
#
#   scripts/dev.sh                    실제 OMV(MARU_OMV_URL)에 연결
#   scripts/dev.sh --fake             가짜 OMV(cmd/fakeomv, 가짜 계정)와 가짜 권한 도우미를 함께 띄워 연결
#   scripts/dev.sh --branch <브랜치>  그 브랜치가 체크아웃된 git 워크트리의 코드로 실행(--fake와 함께 쓸 수 있다)
#
# frontend/.env.local의 MARU_*·DEV_* 값을 환경 변수로 내보내 백엔드와 Vite에 적용한다. 셸 환경 변수가 우선한다.
# git 워크트리에서 실행하거나 --branch로 워크트리를 고르면 주 체크아웃의 frontend/.env.local과 .dev-state를 함께 쓴다.
# 워크트리 자신의 frontend/.env.local이 있으면 그 값이 우선하고, MARU_STATE_DIR로 상태 디렉터리를 따로 둘 수 있다.
# --branch는 이 스크립트가 그 워크트리의 backend·frontend를 실행하므로, 대상 브랜치의 dev.sh 변경은 쓰이지 않는다.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"

usage() { echo "usage: $0 [--fake] [--branch <branch>]" >&2; exit 2; }

fake=0
branch=""
while (($#)); do
  case "$1" in
    --fake) fake=1 ;;
    --branch) (($# >= 2)) && [[ -n $2 ]] || usage; branch="$2"; shift ;;
    *) usage ;;
  esac
  shift
done

# --branch: git worktree list에서 refs/heads/<브랜치>가 체크아웃된 워크트리를 찾아 root로 쓴다.
# 한 브랜치는 워크트리 하나에만 체크아웃되므로 결과는 하나뿐이다.
if [[ -n $branch ]]; then
  target=""
  available=()
  path=""
  while IFS= read -r line; do
    case "$line" in
      "worktree "*) path="${line#worktree }" ;;
      "branch refs/heads/"*)
        name="${line#branch refs/heads/}"
        available+=("  $name  $path")
        [[ $name == "${branch#refs/heads/}" ]] && target="$path"
        ;;
    esac
  done < <(git -C "$root" worktree list --porcelain)
  if [[ -z $target ]]; then
    echo "[dev] no git worktree has branch '$branch' checked out. Worktrees:" >&2
    printf '%s\n' "${available[@]}" >&2
    exit 2
  fi
  root="$target"
fi

# 주 체크아웃: 워크트리가 공유하는 .git의 상위 디렉터리. bare 저장소·서브모듈이거나 git이 없으면 이 저장소를 쓴다.
main_root="$root"
if common="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" &&
  [[ "$(basename "$common")" == .git ]]; then
  main_root="$(dirname "$common")"
fi

# 먼저 읽은 파일의 값이 우선한다(이미 설정된 키는 건너뛴다). Vite는 frontend/.env.local만 직접 읽으므로
# 주 체크아웃의 DEV_* 값도 여기서 내보내야 한다. 포트 검사(DEV_PORT)도 Vite와 같은 값을 보게 된다.
env_files=("$root/frontend/.env.local")
[[ $main_root != "$root" ]] && env_files+=("$main_root/frontend/.env.local")
for env_file in "${env_files[@]}"; do
  [[ -f "$env_file" ]] || continue
  while IFS='=' read -r key value; do
    [[ "$key" =~ ^(MARU|DEV)_[A-Z_]+$ ]] || continue
    [[ -n "${!key:-}" ]] && continue
    value="${value%\"}"; value="${value#\"}"; value="${value%\'}"; value="${value#\'}"
    export "$key=$value"
  done < "$env_file"
done

export MARU_LISTEN="${MARU_LISTEN:-127.0.0.1:8090}"
if [[ $fake == 1 ]]; then
  export FAKEOMV_LISTEN="${FAKEOMV_LISTEN:-127.0.0.1:8091}"
  export MARU_OMV_URL="http://$FAKEOMV_LISTEN"
  # "OMV 워크벤치" 링크 앱은 가짜 OMV의 안내 페이지를 연다. 루프백 주소라 NAS 안의 브라우저에서만 열린다.
  export MARU_WORKBENCH_URL="http://$FAKEOMV_LISTEN/"
fi
# 사용자 설정(위젯 배치)은 주 체크아웃의 .dev-state에 둔다. 가짜 계정과 실제 계정의 이름이 겹칠 수 있으므로 나눈다.
export MARU_STATE_DIR="${MARU_STATE_DIR:-$main_root/.dev-state/$([[ $fake == 1 ]] && echo fake || echo real)}"
if [[ $fake == 1 ]]; then
  # 가짜 권한 도우미는 가짜 OMV 프로세스가 상태 디렉터리의 소켓에 띄운다(파일 연산은 helper-root 아래에서만).
  mkdir -p "$MARU_STATE_DIR"
  export FAKEHELPER_SOCKET="$MARU_STATE_DIR/helper.sock"
  export MARU_HELPER_SOCKET="$FAKEHELPER_SOCKET"
  # 웹 터미널은 가짜 sshd에 붙는다. 호스트 공개 키는 가짜 OMV 프로세스가 시작할 때마다 새로 만들어 쓴다.
  # 받는 인증 방법은 FAKESSH_AUTH(예: publickey)로 고른다. 웹 터미널 허용은 설정 앱이나 MARU_TERMINAL로 켠다.
  export FAKESSH_LISTEN="${FAKESSH_LISTEN:-127.0.0.1:8092}"
  export FAKESSH_HOST_KEY="$MARU_STATE_DIR/ssh_host_ed25519_key.pub"
  export MARU_SSH_ADDR="$FAKESSH_LISTEN"
  export MARU_SSH_HOST_KEYS="$FAKESSH_HOST_KEY"
  # 대시보드에서 업그레이드는 가짜 업그레이드 서비스(가짜 OMV 프로세스)가 이 가짜 루트 아래의 설정·상태 파일을 쓴다.
  # 시나리오는 FAKEUPGRADE_SCENARIO(web, manual, latest, check-fail, apply-fail, disabled)로 고른다.
  export MARU_DEV_UPGRADE_ROOT="${MARU_DEV_UPGRADE_ROOT:-$MARU_STATE_DIR/upgrade-root}"
  # 파일 탐색기는 가짜 도우미의 가짜 디스크(helper-root/srv 아래 폴더)를 데이터 디스크로 본다. 가짜 OMV가 그 아래에
  # 합성 파일과 공유 폴더를 만들고, FAKEFILES_LARGE=<n>이면 큰 폴더도 만든다.
  export MARU_DEV_FILES_SRV="${MARU_DEV_FILES_SRV:-$MARU_STATE_DIR/helper-root/srv}"
  # 알림은 가짜 OMV 프로세스가 이 파일에 쓴 가짜 알림을 maru가 읽는다. 시나리오는 FAKENOTICES(sample, none, many,
  # rotate), rotate 주기는 FAKENOTICES_STEP(기본 30s)이다.
  export MARU_DEV_NOTICES="${MARU_DEV_NOTICES:-$MARU_STATE_DIR/dev-notices.json}"
  # 시스템 업데이트 앱과 APT·재부팅 알림은 가짜 OMV 프로세스가 이 가짜 루트에 쓴 업데이트 목록(upgradeindex.json)과
  # 재부팅 권장 파일을 읽는다. 시나리오는 FAKEAPT_SCENARIO(success, fail, core-removal, locked, dirty, slow)다.
  export MARU_DEV_NOTIFY_ROOT="${MARU_DEV_NOTIFY_ROOT:-$MARU_STATE_DIR/notify-root}"
  # 디스크 건강의 SMART 상세는 가짜 OMV가 답한다. FAKESMART_DELAY(예: 5s)면 잠든 디스크를 깨우는 것처럼 늦게 답한다.
  # Tailscale 앱은 가짜 tailscale CLI(cmd/faketailscale)를 maru와 가짜 도우미가 함께 쓴다. 아래에서 빌드하고 시작할 때마다
  # FAKETAILSCALE_SCENARIO로 상태를 새로 만든다(running, needs-login, needs-login-tagged, fresh, stopped, daemon-down,
  # exit-node, funnel, not-installed). not-installed는 없는 경로를 가리킨다. MARU_DEV_TAILSCALE을 직접 주면 빌드하지
  # 않고 그 경로를 쓴다.
  tailscale_scenario="${FAKETAILSCALE_SCENARIO:-running}"
  build_tailscale=0
  if [[ -z ${MARU_DEV_TAILSCALE:-} ]]; then
    if [[ $tailscale_scenario == not-installed ]]; then
      MARU_DEV_TAILSCALE="$MARU_STATE_DIR/tailscale-fake/not-installed/tailscale"
    else
      MARU_DEV_TAILSCALE="$MARU_STATE_DIR/tailscale-fake/tailscale"
      build_tailscale=1
    fi
  fi
  export MARU_DEV_TAILSCALE
  # 디스크 용량 분석은 가짜 ncdu(cmd/fakencdu)가 가짜 디스크를 훑는다. 설정은 실행 파일 옆의 fakencdu.json이고 시작할 때마다
  # FAKENCDU_SCENARIO로 새로 만든다(normal, slow, fail, not-installed, no-service).
  export FAKENCDU_SCENARIO="${FAKENCDU_SCENARIO:-normal}"
  build_ncdu=0
  if [[ -z ${MARU_DEV_NCDU:-} ]]; then
    if [[ $FAKENCDU_SCENARIO == not-installed ]]; then
      MARU_DEV_NCDU="$MARU_STATE_DIR/ncdu-fake/not-installed/ncdu"
    else
      MARU_DEV_NCDU="$MARU_STATE_DIR/ncdu-fake/ncdu"
      build_ncdu=1
    fi
  fi
  export MARU_DEV_NCDU
fi

# 애드온 패키지: MARU_DEV_ADDONS(콜론으로 나눈 풀린 패키지 디렉터리)는 실제·가짜 OMV 모두 절대 경로로 바꿔 넘긴다.
# FAKEADDONS=examples면 --fake일 때 sdk/examples의 예제를 그 뒤에 더한다(기본 none, 평소 개발 서버는 그대로).
# 프레임의 _maru/ 파일(SDK 런타임)은 vite build --watch로 상태 디렉터리에 만든다(embed된 빌드는 개발 중에 없거나 오래됐다).
if [[ $fake == 1 && ${FAKEADDONS:-none} == examples ]]; then
  for d in "$root"/sdk/examples/*/; do
    [[ -f "$d/manifest.json" ]] && MARU_DEV_ADDONS="${MARU_DEV_ADDONS:+$MARU_DEV_ADDONS:}${d%/}"
  done
fi
# maru와 가짜 OMV는 backend/에서 실행되므로 상대 경로를 그대로 넘기면 다른 곳을 가리킨다. 항목마다 이 스크립트를
# 부른 디렉터리 기준의 절대 경로로 바꾸고, 디렉터리가 아닌 항목은 알리고 뺀다.
if [[ -n ${MARU_DEV_ADDONS:-} ]]; then
  IFS=: read -r -a addon_dirs <<<"$MARU_DEV_ADDONS"
  abs_dirs=()
  for d in "${addon_dirs[@]}"; do
    [[ -n $d ]] || continue
    if abs="$(CDPATH='' cd -- "$d" 2>/dev/null && pwd)"; then
      abs_dirs+=("$abs")
    else
      echo "[dev] MARU_DEV_ADDONS: $d is not a directory, skipped" >&2
    fi
  done
  MARU_DEV_ADDONS="$(IFS=:; echo "${abs_dirs[*]}")"
fi
if [[ -n ${MARU_DEV_ADDONS:-} ]]; then
  export MARU_DEV_ADDONS
  export MARU_DEV_ADDON_SDK="${MARU_DEV_ADDON_SDK:-$MARU_STATE_DIR/addon-sdk}"
fi
# 애드온 패키지 백엔드는 실제·가짜 OMV 모두 개발 경로로 켠다. maru가 백엔드 패키지마다 상태 디렉터리의
# addon-host/<id>.sock을 열고, 개발자가 MARU_ADDON_SOCKET=addon-dev/<id>.sock으로 띄운 백엔드에 붙는다.
export MARU_DEV_ADDON_BACKENDS="${MARU_DEV_ADDON_BACKENDS:-1}"

# 가짜 OMV에 없는 메서드(플러그인 RPC 등): MARU_DEV_ADDONS 디렉터리의 dev/fake-rpc.json을 모아 가짜 OMV에 넘긴다
# (콜론으로 나눈 경로, 형식은 backend/internal/omv/omvfake/extra.go). 셸에서 준 FAKEOMV_EXTRA_RPC 뒤에 더한다.
# 셸에서 준 상대 경로도 가짜 OMV(backend/에서 실행)가 같은 파일을 읽도록 부른 디렉터리 기준의 절대 경로로 바꾼다.
# 디렉터리를 찾지 못한 항목은 그대로 두어 가짜 OMV가 읽지 못한 파일을 알리게 한다.
if [[ -n ${FAKEOMV_EXTRA_RPC:-} ]]; then
  IFS=: read -r -a rpc_files <<<"$FAKEOMV_EXTRA_RPC"
  abs_files=()
  for f in "${rpc_files[@]}"; do
    [[ -n $f ]] || continue
    if [[ $f != /* ]] && abs="$(CDPATH='' cd -- "$(dirname -- "$f")" 2>/dev/null && pwd)"; then
      f="$abs/$(basename -- "$f")"
    fi
    abs_files+=("$f")
  done
  FAKEOMV_EXTRA_RPC="$(IFS=:; echo "${abs_files[*]}")"
fi
if [[ $fake == 1 && -n ${MARU_DEV_ADDONS:-} ]]; then
  IFS=: read -r -a addon_dirs <<<"$MARU_DEV_ADDONS"
  for d in "${addon_dirs[@]}"; do
    [[ -n $d && -f "$d/dev/fake-rpc.json" ]] && FAKEOMV_EXTRA_RPC="${FAKEOMV_EXTRA_RPC:+$FAKEOMV_EXTRA_RPC:}$d/dev/fake-rpc.json"
  done
fi
[[ -n ${FAKEOMV_EXTRA_RPC:-} ]] && export FAKEOMV_EXTRA_RPC

# 예제 백엔드: FAKEADDONS=examples(가짜 OMV)이고 개발 백엔드가 켜져 있으면, sdk/examples/<id>마다 Go 백엔드
# sdk/go/examples/<id>가 있으면 go run으로 띄운다(아래 setsid). MARU_DEV_ADDONS로 더한 패키지와 sdk/testdata의 시험
# 패키지(probe)는 띄우지 않는다(개발자가 직접 띄운다, sdk/go/README.md의 "Development").
example_backends=()
if [[ $fake == 1 && ${FAKEADDONS:-none} == examples && $MARU_DEV_ADDON_BACKENDS == 1 ]]; then
  for d in "$root"/sdk/examples/*/; do
    id="$(basename "$d")"
    [[ -f "$d/manifest.json" ]] && compgen -G "$root/sdk/go/examples/$id/*.go" >/dev/null && example_backends+=("$id")
  done
fi

# 이미 떠 있는 서버가 있으면 시작하지 않는다. 일부만 떠서 다른 서버(예: 실제 OMV에 연결된
# 백엔드)에 붙는 일을 막는다. Vite 포트(DEV_PORT)는 vite.config.ts의 server.port와 같은 기본값을 쓴다.
ports=("${MARU_LISTEN##*:}" "${DEV_PORT:-5173}")
[[ $fake == 1 ]] && ports+=("${FAKEOMV_LISTEN##*:}" "${FAKESSH_LISTEN##*:}")
for port in "${ports[@]}"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "[dev] port $port is already in use. Stop the running dev server first." >&2
    exit 1
  fi
done

if [[ ! -d "$root/frontend/node_modules" ]]; then
  echo "[dev] frontend 의존성 설치 중"
  npm --prefix "$root/frontend" install
fi

if [[ $fake == 1 && ${build_tailscale:-0} == 1 ]]; then
  echo "[dev] fake tailscale: $tailscale_scenario ($MARU_DEV_TAILSCALE)"
  mkdir -p "$(dirname "$MARU_DEV_TAILSCALE")"
  (cd "$root/backend" && go build -o "$MARU_DEV_TAILSCALE" ./cmd/faketailscale)
  "$MARU_DEV_TAILSCALE" fake-init "$tailscale_scenario"
fi

if [[ $fake == 1 && ${build_ncdu:-0} == 1 ]]; then
  echo "[dev] fake ncdu: $FAKENCDU_SCENARIO ($MARU_DEV_NCDU)"
  mkdir -p "$(dirname "$MARU_DEV_NCDU")"
  (cd "$root/backend" && go build -o "$MARU_DEV_NCDU" ./cmd/fakencdu)
  ncdu_delay=0 ncdu_fail=false
  [[ $FAKENCDU_SCENARIO == slow ]] && ncdu_delay=800
  [[ $FAKENCDU_SCENARIO == fail ]] && ncdu_fail=true
  cat > "$(dirname "$MARU_DEV_NCDU")/fakencdu.json" <<EOF
{"delayMs": $ncdu_delay, "fail": $ncdu_fail,
 "owners": {"/system/": 0, "/docker/": 0, "/docker/volumes/db/": 33, "/photos/": 1002, "/media/": 1001, "/home/totp/": 1002,
  "/home/user/": 1001, "/home-backup/": 1007}}
EOF
fi

pids=()
cleanup() {
  for pid in "${pids[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then
      # go run은 자식 프로세스로 실제 바이너리를 띄우므로 프로세스 그룹 전체에 신호를 보낸다.
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT INT TERM

# setsid로 별도 프로세스 그룹을 만들어 cleanup에서 한 번에 종료한다.
if [[ $fake == 1 ]]; then
  echo "[dev] fake omv: http://$FAKEOMV_LISTEN"
  (cd "$root/backend" && exec setsid go run ./cmd/fakeomv) &
  pids+=($!)
fi

if ((${#example_backends[@]})); then
  # maru도 시작할 때 두 디렉터리를 0700으로 만들지만, 백엔드가 먼저 수신 소켓을 열 수 있게 여기서도 만든다
  # (SDK는 소켓 디렉터리를 만들지 않는다). 데이터 디렉터리(MARU_ADDON_STATE)는 예제마다 하나다.
  mkdir -p "$MARU_STATE_DIR/addon-dev" "$MARU_STATE_DIR/addon-host" "$MARU_STATE_DIR/addon-state"
  chmod 0700 "$MARU_STATE_DIR/addon-dev" "$MARU_STATE_DIR/addon-host" "$MARU_STATE_DIR/addon-state"
  for id in "${example_backends[@]}"; do
    mkdir -p "$MARU_STATE_DIR/addon-state/$id"
    chmod 0700 "$MARU_STATE_DIR/addon-state/$id"
    echo "[dev] example backend: $id ($MARU_STATE_DIR/addon-dev/$id.sock)"
    (cd "$root/sdk/go" && exec setsid env MARU_ADDON_SOCKET="$MARU_STATE_DIR/addon-dev/$id.sock" \
      MARU_ADDON_HOST="$MARU_STATE_DIR/addon-host/$id.sock" MARU_ADDON_STATE="$MARU_STATE_DIR/addon-state/$id" \
      go run "./examples/$id") &
    pids+=($!)
  done
fi

if [[ -n ${MARU_DEV_ADDON_SDK:-} && -f "$root/frontend/vite.sdk.config.ts" ]]; then
  echo "[dev] addon packages: ${MARU_DEV_ADDONS} (sdk: $MARU_DEV_ADDON_SDK)"
  (cd "$root/frontend" && exec setsid npx vite build -c vite.sdk.config.ts --watch --outDir "$MARU_DEV_ADDON_SDK" \
    --emptyOutDir --logLevel warn) &
  pids+=($!)
fi

echo "[dev] backend: http://$MARU_LISTEN (omv: ${MARU_OMV_URL:-http://127.0.0.1}, workbench: ${MARU_WORKBENCH_URL:-off}, helper: ${MARU_HELPER_SOCKET:-off}, ssh: ${MARU_SSH_ADDR:-auto}, tailscale: ${MARU_DEV_TAILSCALE:-system})"
[[ $root != "$main_root" ]] && echo "[dev] worktree: $root"
echo "[dev] state: $MARU_STATE_DIR"
(cd "$root/backend" && exec setsid go run ./cmd/maru) &
pids+=($!)

cd "$root/frontend"
npx vite
