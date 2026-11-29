package containermanager

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 새 볼륨(volume-create). Compose.setVolume은 동기 메서드다. 값마다 escapeshellarg로 감싸 "docker volume create --driver
// local [--opt type=… --opt device=… --opt o=…] <이름>"을 실행하고, docker가 0이 아닌 값으로 끝나면 예외를 던진다(예외
// 문구에 명령줄이 그대로 들어 있어 CIFS 비밀번호가 보인다). 같은 이름의 볼륨이 이미 있으면 docker가 새로 만들지 않고
// 성공으로 끝나므로, 이미 있는 이름은 먼저 거절하고 끝난 뒤 목록을 다시 받아 만들어졌는지 확인한다.
//
// 비밀번호는 입력(Action.Input)으로만 받는다. 서버의 조작 기록은 대상(볼륨 이름)만 남기고 입력은 남기지 않는다. 이 조작은
// OMV 오류를 감싸 돌려주지 않고(서버가 조작 오류를 기록한다), 화면에 보일 docker 출력은 비밀번호를 가려 Detail에만 담는다.

// 입력 칸의 상한(바이트).
const (
	maxServer      = 253
	maxRemotePath  = 1024
	maxShare       = 80
	maxCredential  = 256
	maxMountOption = 1024
	// volumeInputLimit은 입력 JSON의 상한이다(JSON 이스케이프로 늘어나는 만큼을 더함).
	volumeInputLimit = 2 * (maxServer + maxRemotePath + maxShare + 2*maxCredential + maxMountOption + 256)
)

// newVolumeNamePattern은 새 볼륨 이름이다. docker local 드라이버의 이름 규칙([a-zA-Z0-9][a-zA-Z0-9_.-]+, 두 글자 이상)에
// 길이 상한을 둔다.
var newVolumeNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{1,127}$`)

// ValidNewVolumeName은 name이 새 볼륨 이름으로 쓸 수 있는 형식인지다.
func ValidNewVolumeName(name string) bool { return newVolumeNamePattern.MatchString(name) }

// hostLabel은 호스트 이름의 한 칸이다.
var hostLabel = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

// mountOptionPattern은 더 넘길 마운트 옵션 하나다(이름 또는 이름=값). 값에는 공백·따옴표·역슬래시를 받지 않는다(제어
// 문자는 cleanMountOptions가 따로 거절한다. Go의 \s는 ASCII 공백뿐이다).
var mountOptionPattern = regexp.MustCompile(`^([A-Za-z0-9_.-]+)(?:=[^\s,"'\\]+)?$`)

// reservedMountOptions는 따로 받는 칸이 있어 옵션 칸에 쓰지 않는 이름이다(서버 주소, CIFS 계정).
var reservedMountOptions = []string{"addr", "username", "user", "password", "pass"}

// volumeCreate는 검사를 마친 새 볼륨이다.
type volumeCreate struct {
	name     string
	remote   string
	device   string
	options  string
	password string
}

// cleanServer는 원격 공유 서버다. IP 주소는 읽어서 다시 쓴 값, 호스트 이름은 그대로다(영역 지정 IPv6는 받지 않는다).
// 마지막 칸이 숫자뿐인 호스트 이름은 받지 않는다(192.0.2.010, 999.1.1.1처럼 IP 주소로 읽히지 않은 값).
func cleanServer(s string) (string, bool) {
	if addr, err := netip.ParseAddr(s); err == nil {
		if addr.Zone() != "" {
			return "", false
		}
		return addr.String(), true
	}
	if s == "" || len(s) > maxServer {
		return "", false
	}
	labels := strings.Split(s, ".")
	for _, label := range labels {
		if !hostLabel.MatchString(label) {
			return "", false
		}
	}
	if tld := labels[len(labels)-1]; strings.Trim(tld, "0123456789") == "" {
		return "", false
	}
	return s, true
}

// plainField는 v가 쉼표·제어 문자 없이 limit 바이트 이하인지다(마운트 옵션 o=에 이어 붙이는 값).
func plainField(v string, limit int) bool {
	if len(v) > limit || strings.Contains(v, ",") {
		return false
	}
	return !strings.ContainsFunc(v, unicode.IsControl)
}

// cleanMountOptions는 더 넘길 마운트 옵션을 검사해 쉼표로 다시 잇는다. 빈 항목은 버린다.
func cleanMountOptions(s string) (string, bool) {
	if len(s) > maxMountOption {
		return "", false
	}
	var out []string
	for _, opt := range strings.Split(s, ",") {
		opt = strings.TrimSpace(opt)
		if opt == "" {
			continue
		}
		m := mountOptionPattern.FindStringSubmatch(opt)
		if m == nil || strings.ContainsFunc(opt, unicode.IsControl) || slices.Contains(reservedMountOptions, strings.ToLower(m[1])) {
			return "", false
		}
		out = append(out, opt)
	}
	return strings.Join(out, ","), true
}

// shareForbidden은 SMB 공유 이름에 쓸 수 없는 문자다.
const shareForbidden = `"/\[]:|<>+=;,*?`

// checkVolumeInput은 새 볼륨의 이름과 입력을 검사해 setVolume에 넘길 값을 만든다. 잘못되면 false다.
func checkVolumeInput(name string, in api.ComposeVolumeInput) (volumeCreate, bool) {
	c := volumeCreate{name: name, remote: in.Remote}
	if !ValidNewVolumeName(name) {
		return c, false
	}
	if in.Remote == "" {
		// 원격 공유가 아니면 다른 칸은 비어 있어야 한다.
		return c, in == api.ComposeVolumeInput{}
	}
	server, ok := cleanServer(in.Server)
	if !ok {
		return c, false
	}
	extra, ok := cleanMountOptions(in.Options)
	if !ok {
		return c, false
	}
	opts := []string{"addr=" + server}
	switch in.Remote {
	case "nfs":
		if in.Share != "" || in.Username != "" || in.Password != "" {
			return c, false
		}
		if !strings.HasPrefix(in.Path, "/") || len(in.Path) > maxRemotePath || strings.ContainsFunc(in.Path, unicode.IsControl) {
			return c, false
		}
		c.device = ":" + in.Path
	case "cifs":
		if in.Path != "" {
			return c, false
		}
		if in.Share == "" || len(in.Share) > maxShare || strings.ContainsAny(in.Share, shareForbidden) ||
			strings.ContainsFunc(in.Share, unicode.IsControl) {
			return c, false
		}
		if !plainField(in.Username, maxCredential) || !plainField(in.Password, maxCredential) {
			return c, false
		}
		c.device = "//" + server + "/" + in.Share
		if in.Username != "" {
			opts = append(opts, "username="+in.Username)
		}
		if in.Password != "" {
			opts = append(opts, "password="+in.Password)
			c.password = in.Password
		}
	default:
		return c, false
	}
	if extra != "" {
		opts = append(opts, extra)
	}
	c.options = strings.Join(opts, ",")
	return c, true
}

// params는 Compose.setVolume의 파라미터다. 워크벤치의 볼륨 양식이 보내는 칸을 모두 채운다. 원격 공유는 "advanced"로
// mounttype·device·mountoptions(o=)만 쓴다. driveropts는 OMV가 쉼표로 나누므로 쓰지 않는다.
func (c volumeCreate) params() map[string]any {
	mountType := "none"
	if c.remote != "" {
		mountType = c.remote
	}
	return map[string]any{
		"name":         c.name,
		"driver":       "local",
		"advanced":     c.remote != "",
		"mounttype":    mountType,
		"device":       c.device,
		"mountoptions": c.options,
		"driveropts":   "",
		"labels":       "",
	}
}

// errVolumeExists는 같은 이름의 볼륨이 이미 있다는 뜻이다. Docker는 같은 이름이면 새로 만들지 않고 성공으로 끝난다.
var errVolumeExists = &addons.ActionError{Status: http.StatusConflict, Code: api.ErrComposeNameTaken, Message: "a volume with this name already exists"}

// volumeNotCreated는 OMV가 볼륨을 만들지 않았다는 거절이다. detail은 화면에 보일 docker 출력(비밀번호를 가림)이다.
func volumeNotCreated(detail string) *addons.ActionError {
	return &addons.ActionError{Status: http.StatusUnprocessableEntity, Code: api.ErrComposeRejected, Message: "the volume was not created", Detail: detail}
}

// errCreateCall은 setVolume 호출이 OMV 예외가 아닌 이유로 실패했다는 뜻이다(세션 만료, 연결 실패 등). OMV 오류를 감싸지
// 않는다. 서버는 호출기의 표시(세션 만료, OMV 오류)로 응답을 정한다.
var errCreateCall = errors.New("container-manager: Compose.setVolume failed")

// createVolume은 새 볼륨을 만드는 조작이다. 대상은 볼륨 이름, 입력은 ComposeVolumeInput이다.
func createVolume(env sectionEnv) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		var in api.ComposeVolumeInput
		if decodeInput(req.Input, &in) != nil {
			return addons.ErrInvalidTarget
		}
		c, ok := checkVolumeInput(req.Target, in)
		if !ok {
			return addons.ErrInvalidTarget
		}
		if req.Jobs != nil && req.Jobs.Busy() {
			return errJobBusy
		}
		before, err := listVolumes(ctx, req.RPC)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(before, func(v api.ComposeVolume) bool { return v.Name == c.name }) {
			return errVolumeExists
		}
		defer afterVolumeChange(ctx, req.RPC, env)
		var output []string
		if err := addons.CallInto(ctx, req.RPC, "Compose", "setVolume", c.params(), &output); err != nil {
			if omvRefused(err) {
				return volumeNotCreated(c.mask(dockerOutput(omvMessage(err))))
			}
			return errCreateCall
		}
		// docker volume create는 같은 이름이 생긴 사이에도 성공으로 끝나므로 다시 받은 목록으로 확인한다.
		after, err := listVolumes(ctx, req.RPC)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(after, func(v api.ComposeVolume) bool { return v.Name == c.name }) {
			return volumeNotCreated(c.mask(strings.Join(output, "\n")))
		}
		return nil
	}
}

// mask는 화면에 보일 docker 출력에서 이 볼륨의 비밀번호(그대로, 그리고 OMV가 escapeshellarg로 바꾼 꼴)와 모든 password=
// 값을 가리고 다듬는다.
func (c volumeCreate) mask(s string) string {
	if c.password != "" {
		s = strings.ReplaceAll(s, strings.ReplaceAll(c.password, "'", `'\''`), passwordMask)
		s = strings.ReplaceAll(s, c.password, passwordMask)
	}
	return strings.TrimSpace(cleanText(maskPasswords(s), outputLimit))
}
