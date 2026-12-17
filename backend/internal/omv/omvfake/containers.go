package omvfake

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// 컨테이너 보기 RPC(engined/rpc/compose.inc, openmediavault-compose 8.2). 모두 관리자 전용이다.
//
//   - Compose.getContainerList (rpc.common.getlist): {total, data}. docker container ls --all의 컨테이너마다 id·name·
//     image·state·status·ports·network·mounts·created·running·command·execurl. ports는 docker의 Ports 문구를 쉼표로 나눠
//     ":::"를 ":"로 바꾸고 게시한 포트를 워크벤치 링크(http://fake-nas.local:포트)로 감싸 "<br/>"로 잇는다. execurl은
//     cterm 플러그인의 터미널 링크다(가짜 hmac, maru가 버려야 한다)
//   - Compose.getServicesList (rpc.common.getlist): compose 프로젝트마다 docker compose ps --all의 컨테이너
//     name·image·project·service·state·status·execurl 등
//   - Compose.getStats: 실행 중인 컨테이너마다 cpu(%)·memuse·memlim·mem(%)·netin·netout·blockin·blockout(바이트)·pids.
//     값은 이름에서 만든 합성 값이다. FailStats면 실패한다
//   - Compose.doPrune {command}: rpc.compose.doprune의 정해진 값만 받는다. container prune은 실행 중·일시 정지가 아닌
//     컨테이너를 지운다. 나머지 값은 출력만 흉내 낸다
//   - Compose.clearCacheFiles: 가짜 OMV에는 캐시가 없으므로 아무것도 하지 않는다(호출 기록만 남는다)
//   - Compose.doContainerCommand {command, command2, id}: 실제 OMV처럼 파라미터를 검사하지 않고 docker 명령을 흉내 낸
//     백그라운드 작업을 시작한다. start·stop·restart·pause·unpause·rm은 끝나면 상태를 바꾸고, logs·inspect·stats(대상
//     없이 모든 실행 중인 컨테이너)는 출력을 준다. 없는 컨테이너, FailContainers, 상태에 맞지 않는 명령(실행 중인 컨테이너 rm 등)은 작업이 실패한다
//
// 컨테이너는 두 곳에서 온다: PluginData.Containers(프로젝트 밖, Compose.getContainers와 같다)와 compose 프로젝트
// (State가 있는 파일의 서비스마다 "<프로젝트>-<서비스>-1"). 프로젝트 컨테이너 하나만 바꾼 상태는 ComposeConfig의
// overrides에 두고, 프로젝트 명령(up, down, stop, restart)이 끝나면 지운다.

// containerOverride는 프로젝트 컨테이너 하나의 바뀐 상태다.
type containerOverride struct {
	Status  string
	Removed bool
}

// fakeContainer는 컨테이너 보기 RPC가 쓰는 컨테이너 하나다.
type fakeContainer struct {
	Name, Image, Status string
	// Ports는 docker container ls의 Ports 문구다(0.0.0.0:8080->80/tcp, :::8080->80/tcp 등).
	Ports    string
	Networks string
	Project  string
	Service  string
	// standalone이면 PluginData.Containers의 i번째다.
	standalone int
}

// containerStates는 docker STATUS 문구 → State다. 앞머리로 가린다.
var containerStates = []struct{ prefix, state string }{
	{"Up", "running"}, {"Exited", "exited"}, {"Restarting", "restarting"}, {"Created", "created"}, {"Dead", "dead"}, {"Removal", "removing"},
}

// stateOf는 STATUS 문구의 State다(docker container ls의 State).
func stateOf(status string) string {
	for _, s := range containerStates {
		if strings.HasPrefix(status, s.prefix) {
			if s.state == "running" && strings.Contains(status, "(Paused)") {
				return "paused"
			}
			return s.state
		}
	}
	return "unknown"
}

// containersNow는 지금 있는 컨테이너다. s.mu를 쥔 채로 부른다.
func (s *Server) containersNow() []fakeContainer {
	var out []fakeContainer
	for i, c := range s.plugin.Containers {
		networks := c.Networks
		if networks == "" {
			networks = "bridge"
		}
		out = append(out, fakeContainer{Name: c.Name, Image: c.Image, Status: c.Status, Ports: c.Ports, Networks: networks, standalone: i})
	}
	for _, f := range s.compose.Files {
		if f.State == "" {
			continue
		}
		for _, sv := range servicesOf(f) {
			name := composeContainerName(f, sv)
			status := f.Status
			if ov, ok := s.compose.overrides[name]; ok {
				if ov.Removed {
					continue
				}
				status = ov.Status
			}
			out = append(out, fakeContainer{
				Name: name, Image: sv.Image, Status: status, Ports: dockerPorts(sv.Ports), Networks: f.Name + "_default",
				Project: f.Name, Service: sv.Name, standalone: -1,
			})
		}
	}
	return out
}

// composeContainerName은 프로젝트 컨테이너의 이름이다(docker compose 기본 이름).
func composeContainerName(f ComposeFile, sv ComposeService) string {
	return f.Name + "-" + sv.Name + "-1"
}

// dockerPorts는 compose 서비스 포트를 docker container ls의 Ports 문구로 만든다. IPv6 전체 주소는 옛 docker처럼 ":::"다.
func dockerPorts(ports []ComposePort) string {
	var parts []string
	for _, p := range ports {
		switch {
		case p.Published == 0:
			parts = append(parts, fmt.Sprintf("%d/%s", p.Target, p.Protocol))
		case p.URL == "::":
			parts = append(parts, fmt.Sprintf(":::%d->%d/%s", p.Published, p.Target, p.Protocol))
		default:
			addr := p.URL
			if addr == "" {
				addr = "0.0.0.0"
			}
			parts = append(parts, fmt.Sprintf("%s:%d->%d/%s", addr, p.Published, p.Target, p.Protocol))
		}
	}
	return strings.Join(parts, ", ")
}

// publishedPort는 OMV가 링크로 감싸는 포트 줄의 게시 포트다(compose.inc의 preg_match('/:(\d+)->/')).
var publishedPort = regexp.MustCompile(`:(\d+)->`)

// omvPorts는 getContainerList가 docker의 Ports 문구를 바꾸는 방식을 따른다.
func omvPorts(ports string) string {
	var out []string
	for _, p := range strings.Split(ports, ",") {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		p = strings.ReplaceAll(p, ":::", ":")
		if m := publishedPort.FindStringSubmatch(p); m != nil {
			p = fmt.Sprintf(`<a href="http://fake-nas.local:%s" target="_blank">%s</a>`, m[1], p)
		}
		out = append(out, p)
	}
	return strings.Join(out, "<br/>")
}

// containerID는 이름에서 만든 64자리 가짜 컨테이너 id다.
func containerID(name string) string {
	h := sha256.Sum256([]byte("fake-container:" + name))
	return hex.EncodeToString(h[:])
}

// fakeExecURL은 cterm 플러그인의 터미널 링크 모양이다. hmac은 가짜 값이다.
func fakeExecURL(name string) string {
	return fmt.Sprintf(`<a href="https://fake-nas.local:5000/%s/docker?user=admin&hmac=fakehmac%s&ts=1764400000.25" target="_blank">link</a>`, name, containerID(name)[:16])
}

// handleContainers는 컨테이너 보기 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
func (s *Server) handleContainers(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	switch method {
	case "getContainerList", "getServicesList", "getStats", "doPrune", "clearCacheFiles", "doContainerCommand":
	default:
		return nil, nil, false
	}
	if !sess.admin {
		return nil, errStatus(http.StatusForbidden, "Invalid context role."), true
	}
	list := func() *rpcError {
		var p struct {
			Start *int `json:"start"`
		}
		if json.Unmarshal(params, &p) != nil || p.Start == nil {
			return errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
		}
		return nil
	}
	switch method {
	case "getContainerList":
		if e := list(); e != nil {
			return nil, e, true
		}
		data := []map[string]any{}
		for _, c := range s.containersNow() {
			data = append(data, map[string]any{
				"id": containerID(c.Name), "name": c.Name, "image": c.Image, "execurl": fakeExecURL(c.Name),
				"ports": omvPorts(c.Ports), "mounts": "/srv/fake/" + c.Name + ":/config", "created": "2026-11-26 09:00:00 +0000 UTC",
				"state": stateOf(c.Status), "status": c.Status, "running": "3 days ago", "command": `"/init"`, "network": s.containerNetworks(c),
			})
		}
		return map[string]any{"total": len(data), "data": data}, nil, true
	case "getServicesList":
		if e := list(); e != nil {
			return nil, e, true
		}
		if s.compose.NoFolder {
			return nil, errStatus(http.StatusInternalServerError, ComposeNoFolderMessage), true
		}
		data := []map[string]any{}
		for _, c := range s.containersNow() {
			if c.Project == "" {
				continue
			}
			data = append(data, map[string]any{
				"name": c.Name, "image": c.Image, "project": c.Project, "service": c.Service, "execurl": fakeExecURL(c.Name),
				"ports": omvPorts(c.Ports), "created": "2026-11-26 09:00:00", "state": stateOf(c.Status), "status": c.Status,
				"filepath": "/srv/fake/compose/" + c.Project + "/" + c.Project + ".yml",
			})
		}
		return map[string]any{"total": len(data), "data": data}, nil, true
	case "getStats":
		if s.plugin.FailStats {
			return nil, errStatus(http.StatusInternalServerError, "Failed to execute command 'docker stats --no-stream': fake failure"), true
		}
		data := []map[string]any{}
		for _, c := range s.containersNow() {
			if stateOf(c.Status) != "running" {
				continue
			}
			h := sha256.Sum256([]byte("fake-stats:" + c.Name))
			n := func(i int) uint64 { return binary.BigEndian.Uint64(h[i*8 : i*8+8]) }
			memLim := int64(8 << 30)
			memUse := int64(n(1)%900+20) << 20
			data = append(data, map[string]any{
				"id": containerID(c.Name)[:12], "name": c.Name, "cpu": float64(n(0)%2500) / 100,
				"memuse": memUse, "memlim": memLim, "mem": float64(memUse*10000/memLim) / 100,
				"netin": int64(n(2)%500) << 20, "netout": int64(n(3)%200) << 20,
				"blockin": int64(n(2)%300) << 20, "blockout": int64(n(3)%100) << 20, "pids": n(1)%40 + 1,
			})
		}
		return map[string]any{"total": len(data), "data": data}, nil, true
	case "clearCacheFiles":
		return nil, nil, true
	case "doPrune":
		res, e := s.prune(params)
		return res, e, true
	case "doContainerCommand":
		return s.containerCommand(params), nil, true
	}
	return nil, nil, false
}

// pruneCommands는 rpc.compose.doprune의 command 값이다.
var pruneCommands = []string{"system prune", "image prune", "image prune --all", "container prune", "volume prune", "network prune"}

// prune은 doPrune의 백그라운드 작업을 등록한다. s.mu를 쥔 채로 부른다.
func (s *Server) prune(params json.RawMessage) (any, *rpcError) {
	var p struct {
		Command string `json:"command"`
	}
	if json.Unmarshal(params, &p) != nil || !slices.Contains(pruneCommands, p.Command) {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	if p.Command != "container prune" {
		// 이미지·네트워크·볼륨 정리는 그 보기의 가짜 상태가 처리한다(compose_*.go). 처리하지 않으면 지울 것이 없다.
		for _, prune := range []func(string) (*bgJob, bool){s.pruneImages, s.pruneNetworks, s.pruneVolumes} {
			if job, ok := prune(p.Command); ok {
				return s.startJob(job), nil
			}
		}
		return s.startJob(&bgJob{chunks: []string{"Total reclaimed space: 0B\n"}, polls: s.bgPolls}), nil
	}
	var gone []fakeContainer
	for _, c := range s.containersNow() {
		switch stateOf(c.Status) {
		case "running", "paused", "restarting":
		default:
			gone = append(gone, c)
		}
	}
	chunks := []string{}
	if len(gone) > 0 {
		chunks = append(chunks, "Deleted Containers:\n")
		for _, c := range gone {
			chunks = append(chunks, containerID(c.Name)+"\n")
		}
		chunks = append(chunks, "\n")
	}
	chunks = append(chunks, fmt.Sprintf("Total reclaimed space: %dkB\n", len(gone)*12))
	return s.startJob(&bgJob{chunks: chunks, polls: s.bgPolls, onDone: func() {
		for _, c := range gone {
			s.removeContainer(c.Name)
		}
	}}), nil
}

// findContainer는 지금 있는 컨테이너 중 이름이 name인 것이다. s.mu를 쥔 채로 부른다.
func (s *Server) findContainer(name string) (fakeContainer, bool) {
	i := slices.IndexFunc(s.containersNow(), func(c fakeContainer) bool { return c.Name == name })
	if i < 0 {
		return fakeContainer{}, false
	}
	return s.containersNow()[i], true
}

// setContainerStatus는 컨테이너 하나의 STATUS를 바꾼다. SetPluginData·SetComposeConfig가 넘긴 값을 바꾸지 않게
// 복사한다. s.mu를 쥔 채로 부른다.
func (s *Server) setContainerStatus(name, status string) {
	if j := slices.IndexFunc(s.plugin.Containers, func(c Container) bool { return c.Name == name }); j >= 0 {
		list := slices.Clone(s.plugin.Containers)
		list[j].Status = status
		s.plugin.Containers = list
		return
	}
	s.setOverride(name, containerOverride{Status: status})
}

// removeContainer는 컨테이너 하나를 지운다. s.mu를 쥔 채로 부른다.
func (s *Server) removeContainer(name string) {
	if j := slices.IndexFunc(s.plugin.Containers, func(c Container) bool { return c.Name == name }); j >= 0 {
		s.plugin.Containers = slices.Delete(slices.Clone(s.plugin.Containers), j, j+1)
		return
	}
	s.setOverride(name, containerOverride{Removed: true})
}

func (s *Server) setOverride(name string, ov containerOverride) {
	next := make(map[string]containerOverride, len(s.compose.overrides)+1)
	for k, v := range s.compose.overrides {
		next[k] = v
	}
	next[name] = ov
	s.compose.overrides = next
}

// clearOverrides는 프로젝트 컨테이너의 바뀐 상태를 지운다(프로젝트 명령이 모든 컨테이너를 같은 상태로 바꿨다).
func (c *ComposeConfig) clearOverrides(f ComposeFile) {
	if len(c.overrides) == 0 {
		return
	}
	next := make(map[string]containerOverride, len(c.overrides))
	for k, v := range c.overrides {
		next[k] = v
	}
	for _, sv := range servicesOf(f) {
		delete(next, composeContainerName(f, sv))
	}
	c.overrides = next
}

// containerCommand는 doContainerCommand의 백그라운드 작업을 등록한다. s.mu를 쥔 채로 부른다.
func (s *Server) containerCommand(params json.RawMessage) string {
	var p struct {
		Command  string `json:"command"`
		Command2 string `json:"command2"`
		ID       string `json:"id"`
	}
	json.Unmarshal(params, &p)
	switch p.Command {
	case "stats":
		return s.dockerStats(p.Command2, p.ID)
	case "image", "container":
		return s.dockerLists(p.Command, p.Command2, p.ID)
	}
	fail := func(msg string) string {
		return s.startBg("docker "+p.Command+" "+p.ID+": Error response from daemon: "+msg, nil)
	}
	c, ok := s.findContainer(p.ID)
	if !ok {
		return fail("No such container: " + p.ID)
	}
	if slices.Contains(s.plugin.FailContainers, p.ID) {
		return fail("fake failure")
	}
	state := stateOf(c.Status)
	var next string
	switch p.Command {
	case "start", "restart":
		if state == "paused" {
			return fail("cannot start a paused container, try unpause instead")
		}
		next = "Up Less than a second"
	case "stop":
		next = "Exited (0) Less than a second ago"
	case "pause":
		if state != "running" {
			return fail("container " + p.ID + " is not running")
		}
		next = c.Status + " (Paused)"
	case "unpause":
		if state != "paused" {
			return fail("container " + p.ID + " is not paused")
		}
		next = strings.TrimSpace(strings.ReplaceAll(c.Status, "(Paused)", ""))
	case "rm":
		if state == "running" || state == "paused" || state == "restarting" {
			return fail("cannot remove container \"/" + p.ID + "\": container is running: stop the container before removing or force remove")
		}
		return s.startJob(&bgJob{chunks: []string{p.ID + "\n"}, polls: s.bgPolls, onDone: func() { s.removeContainer(p.ID) }})
	case "logs":
		return s.startJob(&bgJob{chunks: containerLogs(c), polls: s.bgPolls})
	case "inspect":
		return s.startJob(&bgJob{chunks: []string{containerInspect(c, state)}, polls: s.bgPolls})
	default:
		return fail("unknown command")
	}
	return s.startJob(&bgJob{chunks: []string{p.ID + "\n"}, polls: s.bgPolls, onDone: func() { s.setContainerStatus(p.ID, next) }})
}

// dockerStats는 doContainerCommand의 docker stats(모든 실행 중인 컨테이너)를 흉내 낸다. --no-stream --format "<형식>"만
// 받고 형식의 {{.ID}}·{{.Name}}·{{.CPUPerc}}·{{.MemUsage}}·{{.MemPerc}}·{{.NetIO}}·{{.BlockIO}}·{{.PIDs}}를 docker처럼 단위를
// 붙여 채운다. 값은 이름과 지금 시각(2초 단위)에서 만들어 실시간 보기에서 바뀌는 것이 보이게 한다. FailStats면 실패한다.
// s.mu를 쥔 채로 부른다.
func (s *Server) dockerStats(args, id string) string {
	if s.plugin.FailStats {
		return s.startBg("docker stats: fake failure", nil)
	}
	format, ok := strings.CutPrefix(args, "--no-stream --format ")
	if !ok || id != "" || len(format) < 2 || format[0] != '"' || format[len(format)-1] != '"' {
		return s.startBg("docker stats "+args+" "+id+`: fake supports only --no-stream --format "..." for all containers`, nil)
	}
	format = format[1 : len(format)-1]
	tick := s.Now().Unix() / 2
	var out strings.Builder
	for _, c := range s.containersNow() {
		if stateOf(c.Status) != "running" {
			continue
		}
		h := sha256.Sum256([]byte("fake-stats:" + c.Name))
		v := sha256.Sum256([]byte(fmt.Sprintf("fake-stats:%s:%d", c.Name, tick)))
		n := func(b [32]byte, i int) uint64 { return binary.BigEndian.Uint64(b[i*8 : i*8+8]) }
		memLim := float64(8 << 30)
		memUse := float64((n(h, 1)%900+20)<<20 + (n(v, 1)%64)<<20)
		cpu := float64(n(h, 0)%2500) / 100 * (0.4 + float64(n(v, 0)%120)/100)
		netIn, netOut := float64(n(h, 2)%500<<20+n(v, 2)%(1<<20)), float64(n(h, 3)%200<<20+n(v, 3)%(1<<19))
		r := strings.NewReplacer(
			"{{.ID}}", containerID(c.Name)[:12],
			"{{.Name}}", c.Name,
			"{{.CPUPerc}}", fmt.Sprintf("%.2f%%", cpu),
			"{{.MemUsage}}", binarySize(memUse)+" / "+binarySize(memLim),
			"{{.MemPerc}}", fmt.Sprintf("%.2f%%", memUse*100/memLim),
			"{{.NetIO}}", decimalSize(netIn)+" / "+decimalSize(netOut),
			"{{.BlockIO}}", decimalSize(float64(n(h, 2)%300<<20))+" / "+decimalSize(float64(n(h, 3)%100<<20)),
			"{{.PIDs}}", fmt.Sprint(n(h, 1)%40+1),
		)
		out.WriteString(r.Replace(format) + "\n")
	}
	return s.startJob(&bgJob{chunks: []string{out.String()}, polls: s.bgPolls})
}

// binarySize는 docker의 units.BytesSize(1024 단위, 유효 숫자 4자리)다. decimalSize는 units.HumanSize(1000 단위, 3자리)다.
func binarySize(v float64) string {
	return dockerSize(v, 1024, []string{"B", "KiB", "MiB", "GiB", "TiB"}, 4)
}

func decimalSize(v float64) string {
	return dockerSize(v, 1000, []string{"B", "kB", "MB", "GB", "TB"}, 3)
}

func dockerSize(v, base float64, units []string, prec int) string {
	i := 0
	for v >= base && i < len(units)-1 {
		v /= base
		i++
	}
	return strconv.FormatFloat(v, 'g', prec, 64) + units[i]
}

// containerLogs는 docker logs --timestamps의 합성 출력이다. 비밀번호처럼 보이는 줄을 하나 넣는다(화면에서 가리는지 확인).
func containerLogs(c fakeContainer) []string {
	if stateOf(c.Status) == "created" {
		return nil
	}
	return []string{
		"2026-11-29T09:00:00.000000000Z Starting " + c.Name + "\n",
		"2026-11-29T09:00:01.000000000Z Using DB_PASSWORD=fake-password-not-real\n",
		"2026-11-29T09:00:02.000000000Z \x1b[32mReady\x1b[0m\n",
	}
}

// containerInspect는 docker inspect의 합성 출력이다(항목 하나의 JSON 배열, 실제처럼 들여 쓴다).
func containerInspect(c fakeContainer, state string) string {
	labels := map[string]string{"org.opencontainers.image.title": c.Name}
	if c.Project != "" {
		labels["com.docker.compose.project"] = c.Project
		labels["com.docker.compose.service"] = c.Service
		labels["com.docker.compose.container-number"] = "1"
	}
	ports := map[string]any{}
	for _, p := range strings.Split(c.Ports, ",") {
		p = strings.TrimSpace(strings.ReplaceAll(p, ":::", "[::]:"))
		addr, rest, published := "", p, ""
		if i := strings.LastIndex(p, "->"); i >= 0 {
			host := p[:i]
			rest = p[i+2:]
			if j := strings.LastIndex(host, ":"); j >= 0 {
				addr, published = strings.Trim(host[:j], "[]"), host[j+1:]
			}
		}
		if rest == "" {
			continue
		}
		if published == "" {
			if _, ok := ports[rest]; !ok {
				ports[rest] = nil
			}
			continue
		}
		bindings, _ := ports[rest].([]map[string]string)
		ports[rest] = append(bindings, map[string]string{"HostIp": addr, "HostPort": published})
	}
	running := state == "running" || state == "paused" || state == "restarting"
	doc := map[string]any{
		"Id":      containerID(c.Name),
		"Created": "2026-11-26T09:00:00.123456789Z",
		"Path":    "/init",
		"Args":    []string{"--config", "/config"},
		"State": map[string]any{
			"Status": state, "Running": running, "Paused": state == "paused", "ExitCode": 0,
			"StartedAt": "2026-11-26T09:00:01.5Z", "FinishedAt": "0001-01-01T00:00:00Z",
		},
		"Image":        "sha256:" + containerID("image:"+c.Image),
		"Name":         "/" + c.Name,
		"RestartCount": 0,
		"HostConfig":   map[string]any{"RestartPolicy": map[string]any{"Name": "unless-stopped", "MaximumRetryCount": 0}},
		"Mounts": []map[string]any{
			{"Type": "bind", "Source": "/srv/fake/" + c.Name, "Destination": "/config", "Mode": "rw", "RW": true},
			{"Type": "volume", "Name": c.Name + "_cache", "Source": "/var/lib/docker/volumes/" + c.Name + "_cache/_data", "Destination": "/cache", "RW": false},
		},
		"Config": map[string]any{
			"Image":  c.Image,
			"Env":    []string{"TZ=Etc/UTC", "DB_PASSWORD=fake-password-not-real", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin"},
			"Labels": labels,
		},
		"NetworkSettings": map[string]any{
			"Ports":    ports,
			"Networks": map[string]any{c.Networks: map[string]any{"IPAddress": "172.18.0.2", "GlobalIPv6Address": ""}},
		},
	}
	if !running {
		doc["State"].(map[string]any)["FinishedAt"] = "2026-11-29T04:00:00Z"
	}
	if c.Name == "web" {
		doc["State"].(map[string]any)["Health"] = map[string]any{"Status": "healthy"}
	}
	b, _ := json.MarshalIndent([]any{doc}, "", "    ")
	return string(b) + "\n"
}
