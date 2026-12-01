package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"

	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/tailscalecli"
)

// tailscale CLI를 기다리는 시간. 모두 더해도 도우미의 연산 시간 제한(daemon의 tailscaleTimeout)보다 짧아야 worker가
// 죽지 않고 코드로 답한다.
const (
	// tsReadTimeout은 status·get 하나를 기다리는 시간이다.
	tsReadTimeout = 5 * time.Second
	// tsLoginWait는 로그인이 필요할 때 up이 로그인 주소를 받고 Running을 기다리는 시간(--timeout)이다. 주소는 보통
	// 1~3초 안에 나온다.
	tsLoginWait = 8 * time.Second
	// tsUpTimeout은 플래그 없는 up(이미 로그인한 기기)을 기다리는 시간이다. 넘으면 멈추지만 연결은 이미 켜져 있다.
	tsUpTimeout = 15 * time.Second
	// tsWriteTimeout은 down·logout·set 하나를 기다리는 시간이다.
	tsWriteTimeout = 20 * time.Second
	// tsLoginSetTimeout은 로그인 경로에서 설정을 잠시 바꾸거나 되돌리는 set 하나를 기다리는 시간이다. 로그인 경로는 CLI를
	// 여러 번 부르므로 tsWriteTimeout보다 짧게 두어 합이 도우미의 제한 안에 들게 한다.
	tsLoginSetTimeout = 8 * time.Second
	// tsOutputLimit은 CLI stdout 상한이다(status는 기기 수에 비례한다).
	tsOutputLimit = 4 << 20
)

// TailscaleMaxWait는 tailscale.* 연산 하나가 CLI를 기다리는 시간의 최대 합이다. 가장 긴 길은 로그인 경로다: status, get,
// 출구 노드 없는 LAN 접근을 잠시 끄는 set, up, 되돌리기 전의 get과 set. 도우미 부모의 시간 제한(daemon의
// tailscaleTimeout)은 이보다 길어야 한다(daemon 테스트가 검사한다).
const TailscaleMaxWait = 2*tsReadTimeout + tsLoginSetTimeout + tsLoginWait + 4*time.Second + tsReadTimeout + tsLoginSetTimeout

// tailscaleError는 CLI가 실패한 이유를 도우미 로그에 남길 문구와 함께 담는다. 응답에는 코드만 간다.
type tailscaleError struct {
	err    *proto.Error
	detail string
	// timedOut는 시간 제한으로 CLI를 멈췄는지다.
	timedOut bool
}

func (e *tailscaleError) Error() string { return e.err.Error() }
func (e *tailscaleError) Unwrap() error { return e.err }

// Detail은 err에 담긴, 도우미 로그에만 남길 한 줄 설명이다. 없으면 빈 문자열이다.
func Detail(err error) string {
	var te *tailscaleError
	if errors.As(err, &te) {
		return te.detail
	}
	return ""
}

// tsTimedOut은 err가 시간 제한으로 CLI를 멈춘 것인지다.
func tsTimedOut(err error) bool {
	var te *tailscaleError
	return errors.As(err, &te) && te.timedOut
}

func tsUnavailable(detail string) error {
	return &tailscaleError{err: proto.NewError(proto.CodeTailscaleUnavailable), detail: detail}
}

func tsFailed(detail string) error {
	return &tailscaleError{err: proto.NewError(proto.CodeTailscaleFailed), detail: detail}
}

// revertRejected는 up이 되돌림 검사로 거절했다는 문구인지다(적지 않은 비기본 설정이 있음). 문구 앞부분은 고정이고
// 로그인 주소가 없다.
func revertRejected(stderr []byte) bool {
	return bytes.Contains(stderr, []byte("changing settings via 'tailscale up' requires mentioning all"))
}

// tailscalePath는 믿을 수 있는 CLI 경로다. 없거나 믿을 수 없으면 tailscale_unavailable이다.
func tailscalePath(cfg Config) (string, error) {
	path, err := cfg.Tailscale.Find()
	if err != nil {
		return "", tsUnavailable(err.Error())
	}
	return path, nil
}

// tsRun은 CLI를 실행한다. 실행하지 못했거나 시간이 넘었으면 오류(코드 포함)이고, 종료 코드는 Output에 있다.
func tsRun(path string, timeout time.Duration, args ...string) (tailscalecli.Output, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	out, err := tailscalecli.Run(ctx, path, args, tsOutputLimit)
	switch {
	case errors.Is(err, tailscalecli.ErrTimeout):
		return out, &tailscaleError{err: proto.NewError(proto.CodeTailscaleFailed), detail: args[0] + ": timed out", timedOut: true}
	case err != nil:
		return out, tsFailed(args[0] + ": " + err.Error())
	}
	return out, nil
}

// tsExitError는 0이 아닌 종료 코드를 오류 코드로 바꾼다. tailscaled에 닿지 못했으면 unavailable이다. withDetail이면
// stderr 첫 줄을 도우미 로그용으로 담는다(up은 로그인 주소가 섞일 수 있어 담지 않는다).
func tsExitError(cmd string, out tailscalecli.Output, withDetail bool) error {
	detail := fmt.Sprintf("%s: exit %d", cmd, out.Code)
	if withDetail {
		if line := tailscalecli.FirstLine(out.Stderr, 200); line != "" {
			detail += ": " + line
		}
	}
	if tailscalecli.DaemonDown(out.Stderr) {
		return tsUnavailable(detail)
	}
	return tsFailed(detail)
}

// tsReadJSON은 읽기 명령(status --json, get --json)을 실행해 v로 읽는다.
func tsReadJSON(path string, v any, args ...string) error {
	out, err := tsRun(path, tsReadTimeout, args...)
	if err != nil {
		return err
	}
	if out.Code != 0 {
		return tsExitError(args[0], out, true)
	}
	if err := json.Unmarshal(out.Stdout, v); err != nil {
		return tsFailed(args[0] + ": decode: " + err.Error())
	}
	return nil
}

// tailscaleUp은 Tailscale에 연결한다(root 범위). 설정은 바꾸지 않는다.
//
// tailscale up은 로그인한 적이 있는 기기에 플래그 없이 부르면 연결만 켜고(simpleUp), 그 밖에는 up 플래그에 있는
// 비기본 설정을 모두 적지 않으면 거절하거나(되돌림 검사) 적지 않은 설정을 기본값으로 덮는다(처음 설치). 그래서
// 로그인이 필요할 때는 지금 설정을 모두 플래그로 옮기고, up에 없는 설정은 끝난 뒤 되돌린다.
func tailscaleUp(cfg Config) (proto.TailscaleUpResult, error) {
	path, err := tailscalePath(cfg)
	if err != nil {
		return proto.TailscaleUpResult{}, err
	}
	var st struct{ BackendState string }
	if err := tsReadJSON(path, &st, "status", "--json"); err != nil {
		return proto.TailscaleUpResult{}, err
	}
	switch st.BackendState {
	case "NeedsLogin", "NoState", "":
		return tailscaleLogin(path)
	}
	out, err := tsRun(path, tsUpTimeout, "up")
	switch {
	case tsTimedOut(err):
		// 연결은 켰지만 시간 안에 Running이 되지 않았다(네트워크가 느림 등). 화면이 상태를 다시 읽는다.
		return proto.TailscaleUpResult{BackendState: "Starting"}, nil
	case err != nil:
		return proto.TailscaleUpResult{}, err
	case out.Code != 0:
		return proto.TailscaleUpResult{}, tsExitError("up", out, false)
	}
	return proto.TailscaleUpResult{BackendState: "Running"}, nil
}

// upPrefFlags는 tailscale up이 되돌림 검사에서 보는 설정 중 get --json이 알려 주는 것이다(그 순서대로 플래그를 만든다).
// exit-node-allow-lan-access는 출구 노드가 있을 때만 줄 수 있어 따로 다룬다.
var upPrefFlags = []string{"accept-dns", "accept-routes", "advertise-connector", "advertise-exit-node", "advertise-routes",
	"exit-node", "hostname", "netfilter-mode", "operator", "report-posture", "shields-up", "snat-subnet-routes", "ssh",
	"stateful-filtering"}

// setOnlyPrefs는 up 플래그에 없어 로그인할 때 기본값으로 돌아가는 설정이다. up 뒤에 바뀐 것만 set으로 되돌린다.
var setOnlyPrefs = []string{"auto-update", "update-check", "webclient", "nickname", "relay-server-port",
	"relay-server-static-endpoints"}

// tailscaleLogin은 로그인이 필요한 기기에서 up --json을 실행해 로그인 주소를 받는다. 지금 설정은 그대로 둔다.
//
// get이 알려 주지 않는 up 설정(광고 태그, 제어 서버 주소)이 기본값이 아니면 옮겨 적을 수 없어 up이 거절한다. 이때는
// tailscale_manual로 관리자가 SSH에서 로그인하게 한다.
func tailscaleLogin(path string) (proto.TailscaleUpResult, error) {
	var before map[string]any
	if err := tsReadJSON(path, &before, "get", "--json"); err != nil {
		return proto.TailscaleUpResult{}, err
	}
	args := append([]string{"up", "--json", "--timeout=" + tsLoginWait.String()}, flagArgs(before, upPrefFlags)...)
	restore := setOnlyPrefs
	if s, _ := before["exit-node"].(string); s != "" {
		args = append(args, flagArgs(before, []string{"exit-node-allow-lan-access"})...)
	} else if b, _ := before["exit-node-allow-lan-access"].(bool); b {
		// 출구 노드 없이 LAN 허용만 켜진 설정은 up 플래그로 옮길 수 없다(up은 --exit-node 없이 받지 않고, 적지 않으면
		// 되돌림 검사가 거절한다). 잠시 끄고 up한 뒤 set으로 되돌린다.
		out, err := tsRun(path, tsLoginSetTimeout, "set", "--exit-node-allow-lan-access=false")
		if err != nil {
			return proto.TailscaleUpResult{}, err
		}
		if out.Code != 0 {
			return proto.TailscaleUpResult{}, tsExitError("set", out, true)
		}
		restore = append(slices.Clone(setOnlyPrefs), "exit-node-allow-lan-access")
	}
	out, err := tsRun(path, tsLoginWait+4*time.Second, args...)
	res := lastUpJSON(out.Stdout)
	restorePrefs(path, before, restore)
	switch {
	case err != nil:
		return proto.TailscaleUpResult{}, err
	case res.AuthURL != "":
		return proto.TailscaleUpResult{BackendState: res.BackendState, AuthURL: res.AuthURL}, nil
	case out.Code == 0:
		return proto.TailscaleUpResult{BackendState: "Running"}, nil
	case revertRejected(out.Stderr):
		return proto.TailscaleUpResult{}, &tailscaleError{err: proto.NewError(proto.CodeTailscaleManual),
			detail: "up: rejected by the revert check (settings that get does not show, such as advertise-tags or login-server)"}
	}
	return proto.TailscaleUpResult{}, tsExitError("up", out, false)
}

// restorePrefs는 up이 기본값으로 덮은 설정(names) 중 바뀐 것을 before의 값으로 되돌린다. 실패해도 로그인은 이어 가므로
// 오류를 돌려주지 않는다(로그인 주소를 잃지 않게).
func restorePrefs(path string, before map[string]any, names []string) {
	var after map[string]any
	if tsReadJSON(path, &after, "get", "--json") != nil {
		return
	}
	var changed []string
	for _, k := range names {
		b, ok := before[k]
		if ok && fmt.Sprint(b) != fmt.Sprint(after[k]) {
			changed = append(changed, k)
		}
	}
	if len(changed) > 0 {
		tsRun(path, tsLoginSetTimeout, append([]string{"set"}, flagArgs(before, changed)...)...)
	}
}

// flagArgs는 get --json의 값을 --이름=값 플래그로 옮긴다. 값이 없거나 문자열·불이 아닌 이름은 건너뛴다.
func flagArgs(prefs map[string]any, names []string) []string {
	var args []string
	for _, k := range names {
		switch v := prefs[k].(type) {
		case bool:
			args = append(args, "--"+k+"="+strconv.FormatBool(v))
		case string:
			args = append(args, "--"+k+"="+v)
		}
	}
	return args
}

// upJSON은 up --json이 내는 객체다. 로그인을 기다리는 동안 AuthURL이 있는 객체를, 로그인되면 없는 객체를 낸다.
type upJSON struct {
	AuthURL      string
	BackendState string
}

// lastUpJSON은 up --json의 stdout에서 마지막 객체를 읽는다. 앞에 경고 줄("Warning: …")이 섞일 수 있어 줄 처음의
// '{'부터 객체를 차례로 읽는다. AuthURL은 앞 객체에만 있을 수 있으므로 본 것 중 마지막 값을 남긴다.
func lastUpJSON(stdout []byte) upJSON {
	var res upJSON
	rest := stdout
	for {
		i := bytes.Index(rest, []byte("{"))
		if i < 0 {
			return res
		}
		if i > 0 && rest[i-1] != '\n' {
			rest = rest[i+1:]
			continue
		}
		dec := json.NewDecoder(bytes.NewReader(rest[i:]))
		var obj upJSON
		if err := dec.Decode(&obj); err != nil {
			if errors.Is(err, io.ErrUnexpectedEOF) {
				return res
			}
			rest = rest[i+1:]
			continue
		}
		if obj.AuthURL != "" {
			res.AuthURL = obj.AuthURL
		}
		if obj.BackendState != "" {
			res.BackendState = obj.BackendState
		}
		rest = rest[i+int(dec.InputOffset()):]
	}
}

// tailscaleDown은 연결을 끊는다(root 범위).
func tailscaleDown(cfg Config) error { return tailscaleSimple(cfg, "down") }

// tailscaleLogout은 로그아웃한다(root 범위).
func tailscaleLogout(cfg Config) error { return tailscaleSimple(cfg, "logout") }

func tailscaleSimple(cfg Config, cmd string) error {
	path, err := tailscalePath(cfg)
	if err != nil {
		return err
	}
	out, err := tsRun(path, tsWriteTimeout, cmd)
	if err != nil {
		return err
	}
	if out.Code != 0 {
		return tsExitError(cmd, out, true)
	}
	return nil
}

// tailscaleSet은 정한 설정만 바꾼다(root 범위). 인자를 다시 검사한다.
func tailscaleSet(job Job, cfg Config) error {
	var p proto.TailscaleSetParams
	if err := proto.DecodeParams(job.Params, &p); err != nil {
		return err
	}
	if !proto.ValidTailscaleSet(p) {
		return proto.NewError(proto.CodeBadRequest)
	}
	path, err := tailscalePath(cfg)
	if err != nil {
		return err
	}
	args := tailscaleSetArgs(p)
	out, err := tsRun(path, tsWriteTimeout, args...)
	if err != nil {
		return err
	}
	if out.Code != 0 {
		return tsExitError("set", out, true)
	}
	return nil
}

// tailscaleSetArgs는 set 인자다. 값은 --이름=값 한 덩어리로 붙여 다음 인자를 값으로 읽히지 않게 한다.
func tailscaleSetArgs(p proto.TailscaleSetParams) []string {
	args := []string{"set"}
	str := func(name string, v *string) {
		if v != nil {
			args = append(args, "--"+name+"="+*v)
		}
	}
	flag := func(name string, v *bool) {
		if v != nil {
			args = append(args, "--"+name+"="+strconv.FormatBool(*v))
		}
	}
	str("hostname", p.Hostname)
	flag("accept-dns", p.AcceptDNS)
	flag("accept-routes", p.AcceptRoutes)
	flag("shields-up", p.ShieldsUp)
	if p.AdvertiseRoutes != nil {
		args = append(args, "--advertise-routes="+strings.Join(*p.AdvertiseRoutes, ","))
	}
	flag("advertise-exit-node", p.AdvertiseExitNode)
	str("exit-node", p.ExitNode)
	flag("exit-node-allow-lan-access", p.ExitNodeAllowLANAccess)
	flag("ssh", p.SSH)
	flag("auto-update", p.AutoUpdate)
	flag("update-check", p.UpdateCheck)
	flag("webclient", p.WebClient)
	flag("snat-subnet-routes", p.SNATSubnetRoutes)
	flag("stateful-filtering", p.StatefulFiltering)
	return args
}
