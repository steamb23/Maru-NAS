// Package tailscale은 Tailscale 애드온이다. OMV에는 Tailscale 플러그인이 없으므로 NAS에 설치된 tailscale CLI를 직접
// 쓴다.
//
//   - 읽기: maru 서비스 사용자로 CLI의 읽기 명령(status, get, dns status, serve status, lock status, ping)을 실행한다.
//     tailscaled는 root·운영자가 아닌 로컬 사용자에게 읽기만 허락한다
//   - 쓰기: 권한 도우미의 root 연산(tailscale.up·down·logout·set)으로만 한다. 관리자가 root 권한을 상승한 세션이어야
//     한다(ActionRequest.Root)
//
// 로그인 주소(AuthURL)는 연결 조작의 결과로 요청한 관리자에게만 주고, 현황·로그·오류에 담지 않는다.
package tailscale

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/tailscalecli"
)

// ID는 Tailscale 애드온의 id다.
const ID = "tailscale"

// Source는 provider 이름이다.
const Source = "tailscale-cli"

// Tool은 manifest가 요구하는 외부 실행 파일 이름이다(addons.knownTools).
const Tool = "tailscale"

// Manifest는 Tailscale 애드온의 선언이다. 기기 목록에 테일넷 사용자의 로그인 이름과 모든 기기의 주소가 있고 쓰기는 root
// 연산이므로 관리자 전용이다.
var Manifest = api.Manifest{
	ID:    ID,
	Title: "apps.tailscale",
	Icon:  "tailscale",
	Views: api.AddonViews{
		// 크기는 브라우저 실측으로 정한다. 내용을 바꾸면 다시 잰다.
		Window: &api.WindowView{
			DefaultSize: api.Size{Width: 820, Height: 560},
			MinSize:     &api.Size{Width: 420, Height: 320},
		},
		Widget: &api.WidgetView{
			DefaultSize: api.GridSize{Cols: 2, Rows: 1},
			MinSize:     &api.GridSize{Cols: 2, Rows: 1},
			MaxSize:     &api.GridSize{Cols: 4, Rows: 2},
		},
	},
	Requires: api.Requirements{Admin: true, Tools: []string{Tool}},
	Root:     []string{proto.ActionTailscaleUp, proto.ActionTailscaleDown, proto.ActionTailscaleLogout, proto.ActionTailscaleSet},
	Actions: []api.ActionDecl{
		{Name: "connect", Admin: true},
		{Name: "disconnect", Admin: true, Confirm: true},
		{Name: "logout", Admin: true, Confirm: true},
		{Name: "apply", Admin: true},
		{Name: "ping", Admin: true},
	},
}

// Runner는 tailscale CLI를 실행한다. 실행하지 못했거나 시간이 넘으면 오류이고, 0이 아닌 종료 코드는 Output에 있다.
type Runner interface {
	Run(ctx context.Context, args ...string) (tailscalecli.Output, error)
}

// outputLimit은 CLI stdout 상한이다(status는 기기 수에 비례한다).
const outputLimit = 4 << 20

// CLI는 Locator가 찾은 실행 파일을 빈 환경 변수로 실행한다. 감지(capability)와 같은 Locator를 쓴다.
type CLI struct {
	Locator tailscalecli.Locator
}

func (c CLI) Run(ctx context.Context, args ...string) (tailscalecli.Output, error) {
	path, err := c.Locator.Find()
	if err != nil {
		return tailscalecli.Output{}, err
	}
	return tailscalecli.Run(ctx, path, args, outputLimit)
}

// Deps는 애드온의 입력이다.
type Deps struct {
	CLI Runner
	// Proc은 /proc을 뿌리로 하는 파일 시스템이다(IP 포워딩, LAN 서브넷).
	Proc fs.FS
}

// noCLI는 CLI를 주지 않은 Deps의 Runner다(실행 파일이 없는 것과 같다).
type noCLI struct{}

func (noCLI) Run(context.Context, ...string) (tailscalecli.Output, error) {
	return tailscalecli.Output{}, tailscalecli.ErrNotFound
}

// HostDeps는 정한 위치의 tailscale CLI와 호스트 /proc이다.
func HostDeps(loc tailscalecli.Locator) Deps {
	return Deps{CLI: CLI{Locator: loc}, Proc: os.DirFS("/proc")}
}

// 현황은 사용자와 무관하므로(관리자 전용) 세션 사이에 cacheTTL 동안 함께 쓴다.
const (
	cacheTTL     = 3 * time.Second
	fetchTimeout = 10 * time.Second
	// readTimeout은 읽기 명령 하나를 기다리는 시간이다.
	readTimeout = 5 * time.Second
	// pingTimeout은 ping 명령을 기다리는 시간이다. ping은 답이 없으면 --timeout만큼 기다리고 답 사이에 1초 쉰다.
	pingTimeout = 12 * time.Second
	// rootTimeout은 root 연산을 부르는 조작의 시간이다(서버가 도우미 시간 제한보다 길게 늘린다).
	rootTimeout = 70 * time.Second
	// maxSettingsInput은 설정 적용 입력의 최대 바이트 수다(서브넷 경로 64개).
	maxSettingsInput = 8 << 10
)

// pingArgs는 ping의 고정 인자다. 세 번 보내고, 답이 없으면 2초씩 기다리며, 직접 연결을 얻어도 멈추지 않는다.
var pingArgs = []string{"ping", "-c", "3", "--timeout=2s", "--until-direct=false"}

type provider struct{}

func (provider) Name() string { return Source }
func (provider) Requires() api.Requirements {
	return api.Requirements{Admin: true, Tools: []string{Tool}}
}

type addon struct {
	d Deps
	// basic은 status만(위젯), detail은 설정·DNS·serve·lock·호스트 정보까지(창, ?detail=1)다.
	basic, detail *addons.SharedCache[api.TailscaleData]
}

// New는 Tailscale 애드온을 반환한다.
func New(d Deps) addons.Addon {
	if d.CLI == nil {
		d.CLI = noCLI{}
	}
	a := &addon{
		d:      d,
		basic:  addons.NewSharedCache[api.TailscaleData](cacheTTL, fetchTimeout),
		detail: addons.NewSharedCache[api.TailscaleData](cacheTTL, fetchTimeout),
	}
	return addons.Addon{
		Manifest:  Manifest,
		Providers: []addons.Provider{provider{}},
		Fetch:     a.fetch,
		Actions: map[string]addons.Action{
			"connect":    {Timeout: rootTimeout, Query: a.connect},
			"disconnect": {Timeout: rootTimeout, Run: a.simple(proto.ActionTailscaleDown)},
			"logout":     {Timeout: rootTimeout, Run: a.simple(proto.ActionTailscaleLogout)},
			"apply":      {Timeout: rootTimeout, Input: maxSettingsInput, Run: a.apply},
			"ping":       {Timeout: readTimeout + pingTimeout, Query: a.ping},
		},
	}
}

func (a *addon) invalidate() {
	a.basic.Invalidate()
	a.detail.Invalidate()
}

func (a *addon) fetch(ctx context.Context, req addons.Request) (any, error) {
	detail := req.Query.Get("detail") == "1"
	cache := a.basic
	if detail {
		cache = a.detail
	}
	data, err := cache.Get(ctx, req.Refresh, func(ctx context.Context) (api.TailscaleData, error) {
		return a.collect(ctx, detail)
	})
	if err != nil {
		return nil, err
	}
	// ViaTailnet은 요청마다 다르므로 캐시에 두지 않고 복사본에 넣는다.
	data.ViaTailnet = req.ViaTailnet
	return data, nil
}

// errDaemonDown은 CLI가 tailscaled에 닿지 못했다는 뜻이다.
var errDaemonDown = errors.New("tailscaled is not reachable")

// read는 읽기 명령을 실행해 stdout을 돌려준다. 오류에는 stderr를 담지 않는다(로그인 주소가 섞일 수 있다).
func (a *addon) read(ctx context.Context, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	out, err := a.d.CLI.Run(ctx, args...)
	switch {
	case err != nil:
		return nil, fmt.Errorf("%s: %w", args[0], err)
	case tailscalecli.DaemonDown(out.Stderr):
		return nil, errDaemonDown
	case out.Code != 0:
		return nil, fmt.Errorf("%s: exit %d", args[0], out.Code)
	}
	return out.Stdout, nil
}

// collect는 현황을 만든다. status를 읽지 못하면 오류이고(tailscaled가 멈췄으면 daemon: stopped), 나머지를 읽지 못하면 그
// 항목을 비우고 failedSources에 출처를 담는다.
func (a *addon) collect(ctx context.Context, detail bool) (api.TailscaleData, error) {
	sources := api.AddonSources{Sources: []string{Source}}
	b, err := a.read(ctx, "status", "--json")
	if errors.Is(err, errDaemonDown) {
		return api.TailscaleData{AddonSources: sources, Daemon: "stopped", Peers: []api.TailscaleDevice{}, Health: []string{}}, nil
	}
	if err != nil {
		return api.TailscaleData{}, err
	}
	data, err := parseStatus(b)
	if err != nil {
		return api.TailscaleData{}, fmt.Errorf("status: %w", err)
	}
	data.AddonSources = sources
	if !detail {
		return data, nil
	}
	failed := false
	if p, err := readInto(a, ctx, parsePrefs, "get", "--json"); err == nil {
		data.Prefs = &p
	} else {
		failed = true
	}
	if d, err := readInto(a, ctx, parseDNS, "dns", "status", "--json"); err == nil {
		data.DNS = &d
	} else {
		failed = true
	}
	if s, err := readInto(a, ctx, parseServe, "serve", "status", "--json"); err == nil {
		data.Serve = &s
	} else {
		failed = true
	}
	if l, err := readInto(a, ctx, parseLock, "lock", "status", "--json"); err == nil {
		data.Lock = &l
	} else {
		failed = true
	}
	if a.d.Proc != nil {
		h := readHost(a.d.Proc)
		data.Host = &h
	}
	if failed {
		data.FailedSources = []string{Source}
	}
	return data, nil
}

func readInto[T any](a *addon, ctx context.Context, parse func([]byte) (T, error), args ...string) (T, error) {
	b, err := a.read(ctx, args...)
	if err != nil {
		var zero T
		return zero, err
	}
	return parse(b)
}

// noRoot는 root 호출기가 없을 때의 오류다(manifest에 root를 밝혔으므로 서버가 늘 주지만 시험 등에서 빠질 수 있다).
// 도우미 오류는 RootCaller가 이미 조작 오류(*addons.ActionError)로 바꿔 준다.
func noRoot() error {
	return &addons.ActionError{Status: http.StatusServiceUnavailable, Code: api.ErrHelperUnavailable, Message: "privileged helper is not available"}
}

// connect는 Tailscale에 연결한다. 로그인이 필요하면 로그인 주소를 돌려준다.
func (a *addon) connect(ctx context.Context, req addons.ActionRequest) (any, error) {
	if req.Root == nil {
		return nil, noRoot()
	}
	defer a.invalidate()
	var res proto.TailscaleUpResult
	if err := req.Root.Run(ctx, proto.ActionTailscaleUp, nil, &res); err != nil {
		return nil, err
	}
	// 화면이 로그인 주소를 링크와 QR로 그리므로 https 주소만 넘긴다.
	if res.AuthURL != "" && !validAuthURL(res.AuthURL) {
		return nil, &addons.ActionError{Status: http.StatusBadGateway, Code: api.ErrTailscaleFailed, Message: "unexpected login URL"}
	}
	return api.TailscaleConnectResult{BackendState: res.BackendState, AuthURL: res.AuthURL}, nil
}

// validAuthURL은 로그인 주소가 사용자 정보 없는 https 절대 주소인지다.
func validAuthURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && len(s) <= 2048
}

// simple은 인자 없는 root 연산(연결 끊기, 로그아웃) 조작이다.
func (a *addon) simple(action string) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if req.Root == nil {
			return noRoot()
		}
		defer a.invalidate()
		return req.Root.Run(ctx, action, nil, nil)
	}
}

func badInput(msg string) error {
	return &addons.ActionError{Status: http.StatusBadRequest, Code: api.ErrBadRequest, Message: msg}
}

// apply는 바뀐 설정만 권한 도우미의 tailscale.set 한 번으로 바꾼다. 입력은 엄격하게 읽고 도우미와 같은 검사를 먼저
// 한다. 출구 노드는 지금 출구 노드로 쓸 수 있는 기기여야 한다.
func (a *addon) apply(ctx context.Context, req addons.ActionRequest) error {
	if req.Root == nil {
		return noRoot()
	}
	var in api.TailscaleSettings
	dec := json.NewDecoder(bytes.NewReader(req.Input))
	dec.DisallowUnknownFields()
	if len(req.Input) == 0 || dec.Decode(&in) != nil || dec.More() {
		return badInput("invalid settings")
	}
	p := proto.TailscaleSetParams{
		Hostname:               in.Hostname,
		AcceptDNS:              in.AcceptDNS,
		AcceptRoutes:           in.AcceptRoutes,
		ShieldsUp:              in.ShieldsUp,
		AdvertiseRoutes:        in.AdvertiseRoutes,
		AdvertiseExitNode:      in.AdvertiseExitNode,
		ExitNode:               in.ExitNode,
		ExitNodeAllowLANAccess: in.ExitNodeAllowLANAccess,
		SSH:                    in.SSH,
		AutoUpdate:             in.AutoUpdate,
		UpdateCheck:            in.UpdateCheck,
		WebClient:              in.WebClient,
		SNATSubnetRoutes:       in.SNATSubnetRoutes,
		StatefulFiltering:      in.StatefulFiltering,
	}
	if !proto.ValidTailscaleSet(p) {
		return badInput("invalid settings")
	}
	if p.ExitNode != nil && *p.ExitNode != "" {
		data, err := a.collect(ctx, false)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(data.Peers, func(d api.TailscaleDevice) bool {
			return d.ExitNodeOption && slices.Contains(d.Addresses, *p.ExitNode)
		}) {
			return badInput("not an available exit node")
		}
	}
	defer a.invalidate()
	return req.Root.Run(ctx, proto.ActionTailscaleSet, p, nil)
}

// ping은 기기 하나에 ping을 보낸다(maru 사용자로 실행). 대상은 지금 기기 목록에 있는 Tailscale 주소여야 한다. 결과는
// 답과 시간 초과 줄만 읽어 담는다(로그인 주소 등 다른 출력은 넘기지 않는다).
func (a *addon) ping(ctx context.Context, req addons.ActionRequest) (any, error) {
	ip, err := netip.ParseAddr(req.Target)
	if err != nil || !proto.IsTailscaleIP(ip) || ip.Zone() != "" {
		return nil, addons.ErrInvalidTarget
	}
	target := ip.String()
	data, err := a.collect(ctx, false)
	switch {
	case err != nil:
		return nil, err
	case data.Daemon != "running":
		return nil, &addons.ActionError{Status: http.StatusServiceUnavailable, Code: api.ErrTailscaleUnavailable, Message: "tailscaled is not running"}
	case data.BackendState != "Running":
		return nil, &addons.ActionError{Status: http.StatusConflict, Code: api.ErrTailscaleUnavailable, Message: "tailscale is not connected"}
	}
	if !slices.ContainsFunc(data.Peers, func(d api.TailscaleDevice) bool { return slices.Contains(d.Addresses, target) }) {
		return nil, addons.ErrInvalidTarget
	}
	// 답이 없으면 ping은 1로 끝나지만 출력은 그대로 읽는다.
	ctx, cancel := context.WithTimeout(ctx, pingTimeout)
	defer cancel()
	out, err := a.d.CLI.Run(ctx, append(slices.Clone(pingArgs), target)...)
	if err != nil {
		return nil, fmt.Errorf("ping: %w", err)
	}
	if tailscalecli.DaemonDown(out.Stderr) {
		return nil, &addons.ActionError{Status: http.StatusServiceUnavailable, Code: api.ErrTailscaleUnavailable, Message: "tailscaled is not running"}
	}
	return parsePing(out.Stdout, target), nil
}
