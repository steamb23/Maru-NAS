package api

// 오류 코드. ErrorResponse.Code에 들어간다.
const (
	ErrInvalidCredentials = "invalid_credentials"
	ErrRateLimited        = "rate_limited"
	ErrChallengeFailed    = "challenge_failed"
	ErrChallengeExpired   = "challenge_expired"
	ErrOMVUnavailable     = "omv_unavailable"
	ErrUnauthorized       = "unauthorized"
	ErrBadRequest         = "bad_request"
	// ErrRPCForbidden는 허용 목록에 없거나 쓰기라서 중계하지 않는 OMV RPC다.
	ErrRPCForbidden = "rpc_forbidden"
	// ErrAdminRequired, ErrPluginMissing은 RPC를 선언한 애드온을 이 사용자가 쓸 수 없는 이유다.
	ErrAdminRequired = ReasonAdminRequired
	ErrPluginMissing = ReasonPluginMissing
	// ErrOMVError는 중계한 OMV RPC가 실패했다는 뜻이다(OMV의 오류 메시지는 넘기지 않는다).
	ErrOMVError = "omv_error"
	// ErrActionBusy는 같은 대상에 진행 중인 조작이 있다는 뜻이다.
	ErrActionBusy = "action_busy"
	// ErrActionFailed는 조작을 OMV가 실행했지만 실패했다는 뜻이다(docker 명령 실패, 설정 적용 실패 등).
	ErrActionFailed = "action_failed"
	// ErrActionTimeout은 조작이 시간 안에 끝나지 않았다는 뜻이다. OMV 쪽 작업은 계속될 수 있다.
	ErrActionTimeout = "action_timeout"
	// ErrConfigDirty는 OMV에 적용하지 않은 설정 변경이 있어 조작을 시작하지 않았다는 뜻이다.
	ErrConfigDirty = "config_dirty"
	// ErrImageTooLarge는 올린 배경 이미지가 크기 제한을 넘었다는 뜻이다.
	ErrImageTooLarge = "image_too_large"
	// ErrUnsupportedImage는 올린 파일이 받는 이미지 형식(PNG, JPEG, WebP)이 아니라는 뜻이다.
	ErrUnsupportedImage = "unsupported_image"
	// ErrProfileReadOnly는 이 계정의 정보를 바꿀 수 없다는 뜻이다(시스템 계정, OMV에서 수정을 막은 계정).
	ErrProfileReadOnly = "profile_readonly"
	// ErrHelperUnavailable은 권한 도우미를 설정하지 않았거나 지금 연결할 수 없다는 뜻이다.
	ErrHelperUnavailable = "helper_unavailable"
	// ErrHelperReauth는 이 세션에 도우미 티켓이 없거나 사라졌다는 뜻이다(도우미 재시작 등). 다시 로그인하면 된다.
	ErrHelperReauth = "helper_reauth"
	// ErrElevationFailed는 권한 상승 비밀번호가 틀렸다는 뜻이다.
	ErrElevationFailed = "elevation_failed"
	// ErrElevationNotAllowed는 이 계정이 root 권한으로 상승할 수 없다는 뜻이다(그룹 조건).
	ErrElevationNotAllowed = "elevation_not_allowed"
	// ErrElevationRequired는 root 권한이 필요한 조작이라 먼저 상승해야 한다는 뜻이다.
	ErrElevationRequired = "elevation_required"
	// ErrTerminalDisabled는 관리자가 웹 터미널을 허용하지 않았다는 뜻이다.
	ErrTerminalDisabled = "terminal_disabled"
	// ErrSecurityRequired는 보안 강화 모드의 확인(ErrorResponse.Required 단계)을 먼저 거쳐야 한다는 뜻이다.
	ErrSecurityRequired = "security_required"
	// ErrFactorFailed는 재확인한 비밀번호나 2차 인증 값이 틀렸다는 뜻이다.
	ErrFactorFailed = "factor_failed"
	// ErrManageRequired는 인증 수단을 바꾸기 전에 관리 확인(POST /api/security/manage)이 필요하다는 뜻이다.
	ErrManageRequired = "manage_required"
	// ErrPasskeyUnavailable은 공개 주소(-public-origin)를 설정하지 않아 패스키를 쓸 수 없다는 뜻이다.
	ErrPasskeyUnavailable = "passkey_unavailable"
	// ErrPasskeyUVUnsupported는 새 패스키의 시험 확인에서 인증기가 사용자 확인(UV)을 알리지 않아 등록하지 않았다는
	// 뜻이다(확인 응답에 UV를 켜 주지 않는 동기화 저장소 등). 다른 저장소(이 기기, 보안 키)로 다시 등록해야 한다.
	ErrPasskeyUVUnsupported = "passkey_uv_unsupported"
	// ErrSecurityUnavailable은 수단 기록을 읽을 수 없다는 뜻이다(손상된 파일 등). 관리자가 초기화해야 한다.
	ErrSecurityUnavailable = "security_unavailable"
	// ErrPasskeyLoginUnknown은 패스키로 로그인 등록이 없다는 뜻이다(없는 사용자, 해제했거나 패스키를 지운 등록). 브라우저
	// 항목을 지운다.
	ErrPasskeyLoginUnknown = "passkey_login_unknown"
	// ErrPasskeyLoginExpired는 패스키로 로그인 등록의 기간이 끝나 지웠다는 뜻이다. 비밀번호로 로그인한 뒤 다시 켠다.
	ErrPasskeyLoginExpired = "passkey_login_expired"
	// ErrPasskeyLoginStale은 풀어 낸 비밀번호로 로그인하지 못해(비밀번호를 바꿈) 그 등록을 지웠다는 뜻이다.
	ErrPasskeyLoginStale = "passkey_login_stale"
	// ErrUpgradeDisabled는 대시보드에서 업그레이드가 꺼져 있다는 뜻이다(UpgradeInfo.DisabledReason).
	ErrUpgradeDisabled = "upgrade_disabled"
	// ErrUpgradeBusy는 확인 요청이 남아 있거나 확인·업그레이드가 진행 중이라는 뜻이다.
	ErrUpgradeBusy = "upgrade_busy"
	// ErrUpgradeOutdated는 그 커밋으로 업그레이드할 수 있다고 끝난 확인이 없다는 뜻이다(다시 확인해야 한다).
	ErrUpgradeOutdated = "upgrade_outdated"
	// 파일 탐색기의 파일 연산 오류. 권한 도우미가 사용자 권한으로 실행한 결과다.
	ErrNotFound         = "not_found"
	ErrPermissionDenied = "permission_denied"
	// ErrOutsideRoots는 파일 탐색기가 보이는 폴더(홈, 공유 폴더, 켠 경우 디스크) 밖이거나 권한 도우미의 기준 디렉터리 밖이라는 뜻이다.
	ErrOutsideRoots = "outside_roots"
	ErrFileExists   = "file_exists"
	ErrNotDir       = "not_dir"
	ErrIsDir        = "is_dir"
	// ErrNotRegular는 일반 파일이 아니라(FIFO, 장치 등) 내려받을 수 없다는 뜻이다.
	ErrNotRegular = "not_regular"
	ErrNoSpace    = "no_space"
	ErrReadOnly   = "read_only"
	// ErrHelperBusy는 권한 도우미가 동시에 실행할 수 있는 연산 수(사용자당 4개)를 넘었다는 뜻이다.
	ErrHelperBusy = "helper_busy"
	// ErrTransferTimeout은 전송이 60초 동안 진행되지 않았거나 시간 상한(6시간)을 넘었다는 뜻이다.
	ErrTransferTimeout = "transfer_timeout"
	// ErrListingExpired는 목록(FilesListing.ID)이 사라졌다는 뜻이다(유휴, 상한, 로그아웃). 폴더를 다시 연다.
	ErrListingExpired = "listing_expired"
	// ErrSortPending은 날짜·크기순 정렬에 필요한 항목 정보를 아직 다 읽지 않았다는 뜻이다(prepare를 마저 부른다).
	ErrSortPending = "sort_pending"
	// ErrNotEmpty는 폴더 안에 항목이 있어 지우지 않았다는 뜻이다(폴더 안까지 지우라고 하지 않은 삭제).
	ErrNotEmpty = "not_empty"
	// ErrCrossDevice는 다른 디스크(권한 도우미의 다른 기준 디렉터리나 다른 파일시스템)로 옮기려 했다는 뜻이다.
	// 옮기기는 이름 바꾸기 하나로만 하므로 복사가 필요한 곳으로는 옮길 수 없다.
	ErrCrossDevice = "cross_device"
	// ErrRootFolder는 사이드바에 보이는 폴더(홈, 공유 폴더, 디스크)이거나 그것을 품은 폴더라서 이름을 바꾸거나
	// 옮기거나 지울 수 없다는 뜻이다.
	ErrRootFolder = "root_folder"
	// ErrNoTrash는 그 항목이 든 디스크에 쓸 수 있는 휴지통이 없다는 뜻이다(영구 삭제만 할 수 있다).
	ErrNoTrash = "no_trash"
	// ErrShareReadOnly는 OMV 공유 폴더 권한이 읽기만 허락해 그 공유 폴더 안에 쓸 수 없다는 뜻이다(공유 폴더 권한 따르기).
	ErrShareReadOnly = "share_read_only"
	// ErrJobBusy는 서버 백그라운드 작업(시스템 업데이트의 확인·설치)이 이미 진행 중이라 시작하지 않았다는 뜻이다.
	ErrJobBusy = "job_busy"
	// ErrAptLocked는 다른 프로세스(자동 업데이트 등)가 패키지 데이터베이스를 쓰고 있어 시작하지 않았다는 뜻이다.
	ErrAptLocked = "apt_locked"
	// ErrNoChangelog는 패키지 파일에 변경 기록이 없다는 뜻이다(시스템 업데이트의 변경 기록).
	ErrNoChangelog = "no_changelog"
	// ErrDownloadFailed는 OMV가 패키지 파일을 내려받지 못했다는 뜻이다(시스템 업데이트의 변경 기록).
	ErrDownloadFailed = "download_failed"
	// ErrSmartUnsupported는 장치가 SMART 정보를 주지 않는다는 뜻이다(디스크 건강의 상세, USB 어댑터 등).
	ErrSmartUnsupported = "smart_unsupported"
	// ErrAddonInvalid는 올린 애드온 패키지를 받지 않았다는 뜻이다. 이유 코드는 ErrorResponse.Reason이다.
	ErrAddonInvalid = "addon_invalid"
	// ErrAddonTooLarge는 올린 애드온 패키지가 크기 상한을 넘었다는 뜻이다.
	ErrAddonTooLarge = "addon_too_large"
	// ErrAddonsUnavailable은 상태 디렉터리가 없어 애드온 패키지를 설치할 수 없다는 뜻이다.
	ErrAddonsUnavailable = "addons_unavailable"
	// ErrUploadExpired는 검토 대기(올린 패키지)가 사라졌다는 뜻이다(30분, 다른 세션, 이미 설치함). 다시 올린다.
	ErrUploadExpired = "upload_expired"
	// ErrAddonReadOnly는 개발 패키지라 설치·끄기·제거를 할 수 없다는 뜻이다.
	ErrAddonReadOnly = "addon_readonly"
	// ErrAddonNoBackend는 백엔드가 없는 패키지에 데이터·조작을 요청했다는 뜻이다.
	ErrAddonNoBackend = "addon_no_backend"
	// ErrAddonError는 패키지 백엔드가 오류로 답했다는 뜻이다. 백엔드가 준 코드는 ErrorResponse.AddonCode다
	// (백엔드의 상태·코드를 그대로 넘기지 않는다, .claude/docs/addon-packages.md의 "maru ↔ 백엔드").
	ErrAddonError = "addon_error"
	// ErrAddonBackendUnavailable은 패키지 백엔드에 연결하지 못했거나 시간 안에 답하지 않았다는 뜻이다.
	ErrAddonBackendUnavailable = "addon_backend_unavailable"
	// ErrAddonBackendDisabled는 이 설치에서 패키지 백엔드가 꺼져 있다는 뜻이다(설치기 설정).
	ErrAddonBackendDisabled = "addon_backend_disabled"
	// ErrAddonPurgeFull은 지울 백엔드 데이터가 root 동기화의 한 번 분량만큼 밀려 있어 데이터 지우기를 고른 제거를 받지
	// 않았다는 뜻이다(패키지는 그대로다). 동기화가 앞의 것을 지운 뒤 다시 한다.
	ErrAddonPurgeFull = "addon_purge_full"
	// ErrBackendUnavailable은 capability 이유(ReasonBackendUnavailable)가 오류 코드로 쓰일 때다(패키지 RPC·프레임).
	ErrBackendUnavailable = ReasonBackendUnavailable
	// ErrPowerTimeInvalid는 다시 시작 예약의 시각이 범위 밖이라는 뜻이다(지금부터 1분 뒤 이상, 7일 뒤 이하).
	ErrPowerTimeInvalid = "power_time_invalid"
	// ErrScanBusy는 같은 대상의 디스크 용량 분석 스캔이 이미 진행 중이라는 뜻이다. 다시 스캔하는 중인 기록을 지우려 할 때도
	// 쓴다.
	ErrScanBusy = "scan_busy"
	// ErrScanLimit은 동시에 실행할 수 있는 스캔 수를 넘었다는 뜻이다.
	ErrScanLimit = "scan_limit"
	// ErrScanUnavailable은 전체 스캔을 맡는 스캔 서비스가 설치되지 않았다는 뜻이다. 설치기를 다시 실행해야 한다.
	ErrScanUnavailable = "scan_unavailable"
	// ErrScanUnsupported는 전체 스캔을 할 수 없는 파일 시스템(원격 등)이라는 뜻이다.
	ErrScanUnsupported = "scan_unsupported"
	// ErrScanOutdated는 가장 최근 결과가 아니거나 그 사이 바뀌어 고칠 수 없다는 뜻이다.
	ErrScanOutdated = "scan_outdated"
	// ErrComposeRejected는 OMV가 compose 파일을 저장하지 않았다는 뜻이다(docker compose config 검사 실패, compose 플러그인
	// 설정의 공유 폴더 없음 등). OMV가 준 문구는 ErrorResponse.Detail이다(관리자 화면, 서버 로그에는 남기지 않는다).
	ErrComposeRejected = "compose_rejected"
	// ErrComposeNameTaken은 같은 이름의 compose 파일이 이미 있다는 뜻이다(만들기).
	ErrComposeNameTaken = "compose_name_taken"
	// ErrToolMissing은 capability 이유(ReasonToolMissing)가 오류 코드로 쓰일 때다.
	ErrToolMissing = ReasonToolMissing
	// ErrTailscaleUnavailable은 tailscale CLI가 없거나 믿을 수 없는 곳에 있거나 tailscaled에 닿지 못했다는 뜻이다.
	ErrTailscaleUnavailable = "tailscale_unavailable"
	// ErrTailscaleFailed는 tailscale CLI가 요청을 거절했거나 실패했다는 뜻이다(CLI 문구는 서버·도우미 로그에만 남는다).
	ErrTailscaleFailed = "tailscale_failed"
	// ErrTailscaleManual은 이 기기의 설정(광고 태그, 제어 서버 주소)을 대시보드가 옮겨 적을 수 없어 로그인하지 못했다는
	// 뜻이다. 관리자가 SSH에서 tailscale up으로 로그인해야 한다.
	ErrTailscaleManual = "tailscale_manual"
	// ErrComposeNotApplied는 compose 파일 삭제나 전역 환경 변수 저장은 했지만 OMV가 compose 모듈을 적용하지 못했다는
	// 뜻이다. 바뀐 내용은 OMV에 적용 대기로 남아 있다(워크벤치에서 적용한다).
	ErrComposeNotApplied = "compose_not_applied"
)

// ErrorResponse는 2xx가 아닌 상태 코드와 함께 반환된다.
type ErrorResponse struct {
	Error string `json:"error"`
	// Code는 화면에서 분기할 때 쓰는 오류 종류다. 없을 수 있다.
	Code string `json:"code,omitempty" tstype:"'invalid_credentials' | 'rate_limited' | 'challenge_failed' | 'challenge_expired' | 'omv_unavailable' | 'unauthorized' | 'bad_request' | 'rpc_forbidden' | 'admin_required' | 'plugin_missing' | 'omv_error' | 'action_busy' | 'action_failed' | 'action_timeout' | 'config_dirty' | 'image_too_large' | 'unsupported_image' | 'profile_readonly' | 'helper_unavailable' | 'helper_reauth' | 'elevation_failed' | 'elevation_not_allowed' | 'elevation_required' | 'terminal_disabled' | 'security_required' | 'factor_failed' | 'manage_required' | 'passkey_unavailable' | 'passkey_uv_unsupported' | 'security_unavailable' | 'passkey_login_unknown' | 'passkey_login_expired' | 'passkey_login_stale' | 'upgrade_disabled' | 'upgrade_busy' | 'upgrade_outdated' | 'not_found' | 'permission_denied' | 'outside_roots' | 'file_exists' | 'not_dir' | 'is_dir' | 'not_regular' | 'no_space' | 'read_only' | 'helper_busy' | 'transfer_timeout' | 'listing_expired' | 'sort_pending' | 'not_empty' | 'cross_device' | 'root_folder' | 'no_trash' | 'share_read_only' | 'job_busy' | 'apt_locked' | 'no_changelog' | 'download_failed' | 'smart_unsupported' | 'addon_invalid' | 'addon_too_large' | 'addons_unavailable' | 'upload_expired' | 'addon_readonly' | 'addon_no_backend' | 'addon_error' | 'addon_backend_unavailable' | 'addon_backend_disabled' | 'addon_purge_full' | 'backend_unavailable' | 'power_time_invalid' | 'compose_rejected' | 'compose_name_taken' | 'compose_not_applied' | 'tool_missing' | 'tailscale_unavailable' | 'tailscale_failed' | 'tailscale_manual' | 'scan_busy' | 'scan_limit' | 'scan_unavailable' | 'scan_unsupported' | 'scan_outdated'"`
	// RetryAfterSeconds는 rate_limited일 때 다시 시도할 수 있기까지 남은 초다.
	RetryAfterSeconds int `json:"retryAfterSeconds,omitempty"`
	// Required는 security_required일 때 거쳐야 하는 단계다.
	Required string `json:"required,omitempty" tstype:"'password' | 'twoFactor'"`
	// Reason은 addon_invalid일 때 받지 않은 이유 코드다(압축 파일·manifest 검사, 레지스트리 거부).
	Reason string `json:"reason,omitempty"`
	// Detail은 addon_invalid일 때의 영어 설명이다(관리자 화면). compose_rejected일 때는 OMV가 준 문구다.
	Detail string `json:"detail,omitempty"`
	// AddonCode는 addon_error일 때 패키지 백엔드가 준 오류 코드다(^[a-z][a-z0-9_]{0,31}$일 때만).
	AddonCode string `json:"addonCode,omitempty"`
}
