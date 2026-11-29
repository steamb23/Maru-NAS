package containermanager

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 네트워크 보기(시안 N1 표, N2 행 펼치기, N3 대화상자). 목록은 Compose.getNetworks(docker network ls와 inspect)에
// Compose.getContainerList의 컨테이너 상태를 이름으로 붙여 만든다. 조작은 새 네트워크(setNetwork), 삭제·상세 정보
// (doDockerNetworkCmd rm·inspect), 컨테이너 연결·끊기(doNetworkConnect), 사용하지 않는 네트워크 모두 지우기
// (doPrune network prune)다. 모두 관리자 전용이다.
//
// doDockerNetworkCmd·doNetworkConnect는 command·name·container·ipaddress를 이스케이프하지 않고 셸 명령에 넣는다. 그래서
// 명령은 고정값이고, 이름은 형식을 검사한 뒤 그 자리에서 OMV에 새로 물은 목록에서 찾아 목록의 값을 보내며, IP 주소는
// netip로 읽어 다시 쓴 IPv4 주소만 보낸다. setNetwork는 값을 이스케이프하지만 maru가 모든 값을 검사한다
// (networks_input.go).
//
// setNetwork·doNetworkConnect는 동기로 docker를 실행한다. compose 플러그인 8.2.7은 실패하면 ExecException을 던지지만
// 종료 코드를 보지 않고 출력만 돌려주는 판도 있어, 성공으로 돌아와도 OMV 캐시를 비우고 목록을 다시 받아 반영됐는지
// 확인한다. 반영되지 않았으면 OMV가 돌려준 출력을 오류 상세로 보인다.
//
// getNetworks는 연결된 컨테이너를 컨테이너 목록 캐시 파일에서 나이 확인 없이 읽으므로, 목록과 삭제·연결·끊기 전의 확인은
// Compose.getContainerList를 먼저 불러 오래된 파일을 새로 쓰게 하고, 상태를 바꾸는 조작이 끝나면(실패해도)
// Compose.clearCacheFiles로 OMV 캐시를 모두 비우고 maru 캐시도 비운다.

// networksSection은 사이드바의 네트워크 구역이다(sections.go). 조작 이름은 network-로 시작한다.
var networksSection = section{
	View: "networks",
	// getContainerList는 연결된 컨테이너의 상태와 연결할 컨테이너 목록, Services.getStatus는 목록이 비었을 때 Docker가
	// 도는지 본다. enumerateNetworkList는 macvlan·ipvlan의 상위 인터페이스 후보다.
	Read: []string{"Compose.getNetworks", "Compose.enumerateNetworkList", "Compose.getContainerList", "Services.getStatus"},
	// setNetwork·doNetworkConnect·doDockerNetworkCmd는 파라미터로 셸 명령을 만든다(상세 정보도 쓰기로 선언해 조작으로만 부른다).
	Write: []string{"Compose.setNetwork", "Compose.doNetworkConnect", "Compose.doDockerNetworkCmd", "Compose.doPrune", "Compose.clearCacheFiles"},
	Decls: []api.ActionDecl{
		{Name: "network-create", Admin: true},
		{Name: "network-remove", Admin: true, Confirm: true},
		{Name: "network-inspect", Admin: true},
		{Name: "network-connect", Admin: true},
		{Name: "network-disconnect", Admin: true},
		{Name: "network-prune", Admin: true, Confirm: true},
	},
	New: newNetworksSection,
}

const (
	// networkTimeout은 동기 docker 명령(create, connect, disconnect)과 삭제를 기다리는 시간이다.
	networkTimeout = 2 * time.Minute
	// networkInputLimit은 network-create 입력의 상한이다(보조 주소 maxNetworkAux개를 넉넉히 담는다).
	networkInputLimit = 4 << 10
	// networkConnectInputLimit은 network-connect·network-disconnect 입력의 상한이다.
	networkConnectInputLimit = 512
)

// networkListParams는 Compose.getNetworks·enumerateNetworkList의 파라미터다. 두 메서드는 파라미터를 검사하지 않고
// applyFilter에 넘기므로 모든 키를 보낸다(정렬과 찾기는 maru가 한다).
var networkListParams = map[string]any{"start": 0, "limit": nil, "sortfield": nil, "sortdir": nil, "search": nil}

// networkSection은 네트워크 구역의 상태다.
type networkSection struct {
	env   sectionEnv
	cache *addons.SharedCache[api.ComposeNetworksResponse]
}

func newNetworksSection(env sectionEnv) sectionImpl {
	n := networkSection{env: env, cache: addons.NewSharedCache[api.ComposeNetworksResponse](cacheTTL, fetchTimeout)}
	return sectionImpl{
		Fetch: n.fetch,
		Actions: map[string]addons.Action{
			"network-create":     {Timeout: networkTimeout, Input: networkInputLimit, Run: n.create},
			"network-remove":     {Timeout: networkTimeout, Run: n.remove},
			"network-inspect":    {Timeout: queryTimeout, Query: n.inspect},
			"network-connect":    {Timeout: networkTimeout, Input: networkConnectInputLimit, Run: n.connect(true)},
			"network-disconnect": {Timeout: networkTimeout, Input: networkConnectInputLimit, Run: n.connect(false)},
			"network-prune":      {Timeout: pruneTimeout, Query: n.prune},
		},
		Invalidate: n.cache.Invalidate,
	}
}

// fetch는 GET ?view=networks다. &interfaces=1이면 상위 인터페이스 후보다(캐시하지 않는다).
func (n networkSection) fetch(ctx context.Context, req addons.Request) (any, error) {
	if req.Query.Get("interfaces") == "1" {
		return readNetworkInterfaces(ctx, req.RPC)
	}
	return n.cache.Get(ctx, req.Refresh, func(ctx context.Context) (api.ComposeNetworksResponse, error) {
		return readNetworkView(ctx, req.RPC)
	})
}

// invalidate는 상태를 바꾸는 조작이 끝난 뒤(실패해도) OMV와 maru의 목록 캐시를 비운다. 연결·끊기는 컨테이너 보기의
// 네트워크 칸도 바꾸므로 모든 구역의 캐시를 비운다.
func (n networkSection) invalidate(ctx context.Context, rpc addons.RPCCaller) {
	clearOMVCache(ctx, rpc)
	n.cache.Invalidate()
	n.env.InvalidateAll()
}

// readNetworkView는 네트워크 목록이다. 컨테이너 목록은 연결된 컨테이너의 상태와 연결 대화상자의 목록에만 쓰므로 받지
// 못해도 네트워크는 준다.
func readNetworkView(ctx context.Context, rpc addons.RPCCaller) (api.ComposeNetworksResponse, error) {
	// getContainerList가 먼저 오래된 컨테이너 캐시 파일을 새로 쓰게 한다(getNetworks는 그 파일을 나이 확인 없이 읽는다).
	containers, cerr := readNetworkContainers(ctx, rpc)
	if cerr != nil {
		log.Printf("container-manager: networks: container list: %v", cerr)
	}
	raw, err := rpc.Call(ctx, "Compose", "getNetworks", networkListParams)
	if err != nil {
		return api.ComposeNetworksResponse{}, err
	}
	res, err := ParseNetworkList(raw, containers)
	if err != nil {
		return api.ComposeNetworksResponse{}, err
	}
	if len(res.Networks) == 0 {
		res.RuntimeStopped = runtimeStopped(ctx, rpc)
	}
	return res, nil
}

// readNetworkContainers는 지금 있는 컨테이너다(Compose.getContainerList, 프로젝트·서비스 없이).
func readNetworkContainers(ctx context.Context, rpc addons.RPCCaller) ([]api.ComposeContainerInfo, error) {
	raw, err := rpc.Call(ctx, "Compose", "getContainerList", listParams)
	if err != nil {
		return nil, err
	}
	list, err := ParseContainerList(raw, nil)
	if err != nil {
		return nil, err
	}
	return list.Containers, nil
}

// freshNetworks는 대상 확인에 쓰는 목록이다. 세션 사이 캐시가 아니라 그 자리에서 OMV에 묻는다(OMV도 캐시 시간 동안 같은
// 목록을 줄 수 있어 방금 밖에서 만든 네트워크는 없을 수 있다. 조작 뒤 확인은 clearOMVCache 뒤에 부른다). 연결된 컨테이너를
// 확인에 쓰면(삭제, 연결·끊기) 먼저 readNetworkContainers로 컨테이너 목록 캐시 파일을 새로 쓰게 한다.
func freshNetworks(ctx context.Context, rpc addons.RPCCaller) ([]api.ComposeNetwork, error) {
	raw, err := rpc.Call(ctx, "Compose", "getNetworks", networkListParams)
	if err != nil {
		return nil, err
	}
	res, err := ParseNetworkList(raw, nil)
	if err != nil {
		return nil, err
	}
	return res.Networks, nil
}

// findNetworkByName은 목록에서 이름이 name인 네트워크다.
func findNetworkByName(list []api.ComposeNetwork, name string) (api.ComposeNetwork, bool) {
	i := slices.IndexFunc(list, func(n api.ComposeNetwork) bool { return n.Name == name })
	if i < 0 {
		return api.ComposeNetwork{}, false
	}
	return list[i], true
}

// lookupNetwork는 name이 형식에 맞고 지금 목록에 있는 네트워크인지 확인한다. 목록의 값을 돌려준다.
func lookupNetwork(ctx context.Context, rpc addons.RPCCaller, name string) (api.ComposeNetwork, error) {
	if !ValidNetworkName(name) {
		return api.ComposeNetwork{}, addons.ErrInvalidTarget
	}
	list, err := freshNetworks(ctx, rpc)
	if err != nil {
		return api.ComposeNetwork{}, err
	}
	nw, ok := findNetworkByName(list, name)
	if !ok || !ValidNetworkName(nw.Name) {
		return api.ComposeNetwork{}, addons.ErrInvalidTarget
	}
	return nw, nil
}

// hasMember는 네트워크에 이름이 name인 컨테이너가 연결돼 있는지다.
func networkHasMember(nw api.ComposeNetwork, name string) bool {
	return slices.ContainsFunc(nw.Members, func(m api.ComposeNetworkMember) bool { return m.Name == name })
}

// networkRejected는 docker가 네트워크 조작을 하지 않았다는 오류다. 출력(docker 문구)은 Detail에만 담는다
// (ActionError.Error()와 서버 로그에는 들어가지 않는다).
func networkRejected(detail string) error {
	return &addons.ActionError{
		Status:  http.StatusUnprocessableEntity,
		Code:    api.ErrComposeRejected,
		Message: "docker did not apply the network change",
		Detail:  strings.TrimSpace(cleanText(detail, maxDetail)),
	}
}

// networkExecFailure는 OMV ExecException의 문구다. 동기 메서드(setNetwork, doNetworkConnect)는 Process::execute가 종료
// 코드를 넣어 "Failed to execute command '<명령 줄>' with exit code '<n>': <출력>"이고, 백그라운드 메서드(doDockerNetworkCmd)는
// execBgProc 안에서 종료 코드 없이 던져 "Failed to execute command '<명령 줄>': <출력>"이다. 명령 줄은 고정값과 검사한 값으로
// 만들었으므로(따옴표 뒤에 ": "가 오지 않는다) 처음 나온 끝 표시가 명령 줄의 끝이다.
var networkExecFailure = regexp.MustCompile(`(?s)^Failed to execute command '.*?'(?: with exit code '-?[0-9]+')?: (.*)$`)

// dockerOutput은 OMV 예외 문구에서 docker 출력만 떼어 낸다. 모양이 다르면 문구 그대로다.
func networkDockerOutput(msg string) string {
	if m := networkExecFailure.FindStringSubmatch(msg); m != nil {
		return m[1]
	}
	return msg
}

// syncOutput은 동기 docker 명령(setNetwork, doNetworkConnect)이 돌려준 출력 줄이다. 모르는 모양이면 빈 문자열이다.
func networkSyncOutput(raw json.RawMessage) string {
	var lines []string
	if json.Unmarshal(raw, &lines) == nil {
		return strings.Join(lines, "\n")
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	return ""
}

// rejectedByOMV는 OMV가 동기 docker 명령을 실패로 알린 예외를 화면이 보일 수 있는 오류로 바꾼다. 세션 만료·연결 실패는
// 그대로 둔다.
func networkRejectedByOMV(err error) error {
	if !omvRefused(err) {
		return err
	}
	return networkRejected(networkDockerOutput(omvMessage(err)))
}

// create는 새 네트워크를 만든다(Compose.setNetwork). 대상은 새 이름이고 나머지는 입력이다.
func (n networkSection) create(ctx context.Context, req addons.ActionRequest) error {
	if req.Jobs != nil && req.Jobs.Busy() {
		return errJobBusy
	}
	name := req.Target
	var in api.ComposeNetworkInput
	if !ValidNetworkName(name) || decodeInput(req.Input, &in) != nil {
		return addons.ErrInvalidTarget
	}
	params, err := NetworkCreateParams(name, in)
	if err != nil {
		return fmt.Errorf("%w: %w", addons.ErrInvalidTarget, err)
	}
	list, err := freshNetworks(ctx, req.RPC)
	if err != nil {
		return err
	}
	if _, ok := findNetworkByName(list, name); ok {
		return &addons.ActionError{Status: http.StatusConflict, Code: api.ErrComposeNameTaken, Message: "a network with this name exists"}
	}
	defer n.invalidate(ctx, req.RPC)
	raw, err := req.RPC.Call(ctx, "Compose", "setNetwork", params)
	if err != nil {
		return networkRejectedByOMV(err)
	}
	clearOMVCache(ctx, req.RPC)
	list, err = freshNetworks(ctx, req.RPC)
	if err != nil {
		return err
	}
	if _, ok := findNetworkByName(list, name); !ok {
		return networkRejected(networkSyncOutput(raw))
	}
	return nil
}

// remove는 네트워크 하나를 지운다(docker network rm). 기본 네트워크와 컨테이너가 연결된 네트워크는 지우지 않는다(정지된
// 컨테이너만 연결돼 있어도 docker는 지우고, 그 컨테이너는 다시 시작하지 못한다).
func (n networkSection) remove(ctx context.Context, req addons.ActionRequest) error {
	if req.Jobs != nil && req.Jobs.Busy() {
		return errJobBusy
	}
	if !ValidNetworkName(req.Target) {
		return addons.ErrInvalidTarget
	}
	// 정지된 컨테이너의 연결은 컨테이너 목록 캐시 파일에서 오므로 그 파일을 먼저 새로 쓰게 한다. 받지 못하면 연결 확인을
	// 믿을 수 없으므로 지우지 않는다.
	if _, err := readNetworkContainers(ctx, req.RPC); err != nil {
		return err
	}
	nw, err := lookupNetwork(ctx, req.RPC, req.Target)
	if err != nil {
		return err
	}
	if nw.Builtin {
		return addons.ErrInvalidTarget
	}
	if len(nw.Members) > 0 {
		return &addons.ActionError{Status: http.StatusConflict, Code: api.ErrComposeRejected, Message: "containers are connected to the network"}
	}
	defer n.invalidate(ctx, req.RPC)
	var filename string
	if err := addons.CallInto(ctx, req.RPC, "Compose", "doDockerNetworkCmd", map[string]string{"command": "rm", "name": nw.Name}, &filename); err != nil {
		return err
	}
	if err := addons.WaitBg(ctx, req.RPC, filename, n.env.Poll); err != nil {
		if errors.Is(err, addons.ErrActionFailed) && omvRefused(err) {
			return networkRejected(networkDockerOutput(omvMessage(err)))
		}
		return err
	}
	return nil
}

// inspect는 네트워크 하나의 상세 정보다(docker network inspect). 작업 중에도 볼 수 있다.
func (n networkSection) inspect(ctx context.Context, req addons.ActionRequest) (any, error) {
	nw, err := lookupNetwork(ctx, req.RPC, req.Target)
	if err != nil {
		return nil, err
	}
	var filename string
	if err := addons.CallInto(ctx, req.RPC, "Compose", "doDockerNetworkCmd", map[string]string{"command": "inspect", "name": nw.Name}, &filename); err != nil {
		return nil, err
	}
	text, cut, err := addons.ReadBg(ctx, req.RPC, filename, n.env.Poll, inspectLimit)
	if err != nil {
		if omvRefused(err) {
			return nil, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
		}
		return nil, err
	}
	return ParseNetworkInspect(text, cut), nil
}

// connect는 컨테이너 하나를 네트워크에 연결하거나(attach) 끊는다(docker network connect·disconnect). 대상은 네트워크
// 이름이고 컨테이너와 고정 IP는 입력이다. host·none 네트워크는 docker가 연결·끊기를 받지 않는다.
func (n networkSection) connect(attach bool) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if req.Jobs != nil && req.Jobs.Busy() {
			return errJobBusy
		}
		var in api.ComposeNetworkConnectInput
		if decodeInput(req.Input, &in) != nil || !ValidNetworkName(req.Target) || !ValidContainerName(in.Container) {
			return addons.ErrInvalidTarget
		}
		var ip netip.Addr
		if in.IPAddress != "" {
			addr, ok := parseNetworkIPv4(in.IPAddress)
			if !attach || !ok {
				return addons.ErrInvalidTarget
			}
			ip = addr
		}
		// 컨테이너 목록을 먼저 받아 getNetworks가 읽는 컨테이너 목록 캐시 파일을 새로 쓰게 한다(지금 연결 여부 확인).
		containers, err := readNetworkContainers(ctx, req.RPC)
		if err != nil {
			return err
		}
		nw, err := lookupNetwork(ctx, req.RPC, req.Target)
		if err != nil {
			return err
		}
		if nw.Name == "host" || nw.Name == "none" {
			return addons.ErrInvalidTarget
		}
		i := slices.IndexFunc(containers, func(c api.ComposeContainerInfo) bool { return c.Name == in.Container })
		if i < 0 || !ValidContainerName(containers[i].Name) {
			return addons.ErrInvalidTarget
		}
		container := containers[i].Name
		if networkHasMember(nw, container) == attach {
			return addons.ErrInvalidTarget
		}
		if ip.IsValid() && !networkInSubnets(nw.Subnets, ip) {
			return addons.ErrInvalidTarget
		}
		params := map[string]string{"command": "disconnect", "name": nw.Name, "container": container, "ipaddress": ""}
		if attach {
			params["command"] = "connect"
			if ip.IsValid() {
				params["ipaddress"] = ip.String()
			}
		}
		defer n.invalidate(ctx, req.RPC)
		raw, err := req.RPC.Call(ctx, "Compose", "doNetworkConnect", params)
		if err != nil {
			return networkRejectedByOMV(err)
		}
		clearOMVCache(ctx, req.RPC)
		list, err := freshNetworks(ctx, req.RPC)
		if err != nil {
			return err
		}
		after, ok := findNetworkByName(list, nw.Name)
		if !ok || networkHasMember(after, container) != attach {
			return networkRejected(networkSyncOutput(raw))
		}
		return nil
	}
}

// inSubnets는 ip가 subnets(목록의 서브넷 문구) 중 하나에 드는지다.
func networkInSubnets(subnets []string, ip netip.Addr) bool {
	for _, s := range subnets {
		if p, err := netip.ParsePrefix(s); err == nil && p.Contains(ip) {
			return true
		}
	}
	return false
}

// prune은 사용하지 않는 네트워크를 모두 지운다(Compose.doPrune의 network prune, docker network prune --force). 기본
// 네트워크는 docker가 남긴다. 작업 중에는 거절한다.
func (n networkSection) prune(ctx context.Context, req addons.ActionRequest) (any, error) {
	if req.Target != "" {
		return nil, addons.ErrInvalidTarget
	}
	if req.Jobs != nil && req.Jobs.Busy() {
		return nil, errJobBusy
	}
	defer n.invalidate(ctx, req.RPC)
	var filename string
	if err := addons.CallInto(ctx, req.RPC, "Compose", "doPrune", map[string]string{"command": "network prune"}, &filename); err != nil {
		return nil, err
	}
	text, cut, err := addons.ReadBg(ctx, req.RPC, filename, n.env.Poll, outputLimit)
	if err != nil {
		if omvRefused(err) {
			return nil, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
		}
		return nil, err
	}
	return plainOutput(text, cut), nil
}

// readNetworkInterfaces는 macvlan·ipvlan의 상위 인터페이스 후보다(Compose.enumerateNetworkList).
func readNetworkInterfaces(ctx context.Context, rpc addons.RPCCaller) (api.ComposeNetworkInterfacesResponse, error) {
	raw, err := rpc.Call(ctx, "Compose", "enumerateNetworkList", networkListParams)
	if err != nil {
		return api.ComposeNetworkInterfacesResponse{}, err
	}
	return ParseNetworkInterfaces(raw)
}
