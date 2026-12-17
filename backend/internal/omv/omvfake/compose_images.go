package omvfake

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

// 이미지 보기 RPC(engined/rpc/compose.inc, openmediavault-compose 8.2). 모두 관리자 전용이다.
//
//   - Compose.getImages (rpc.common.getlist): {total, data}. 저장소:태그마다 한 행이고 <none>:<none> 이미지는 한 행으로
//     합친다. 행마다 id·digest("<br/>"로 이음), ids(쉼표), ref(태그가 있으면 저장소:태그, 없으면 ids), pullref(태그 또는
//     digest 하나로 고정한 참조, 없으면 빈 값), repo·tag, createat(docker CreatedAt), createsince, size·virtualsize(바이트),
//     status(CURRENT, AVAILABLE, NA, FAILED, TIMEOUT), inuse(정지한 것을 포함해 컨테이너가 쓰는지), projects(그 컨테이너의
//     compose 프로젝트, 쉼표). 사용 여부는 지금 있는 가짜 컨테이너(containersNow)의 이미지로 정한다. 실제 OMV처럼
//     Services.getStatus의 Docker가 정지됨이면 오류 없이 빈 목록을 준다(docker image ls가 실패해도 파이프가 0으로 끝난다)
//   - Compose.getImagesBg: getImages를 백그라운드 작업으로 돌리고 결과 JSON을 출력으로 준다. OMV 이미지 캐시가 빈 뒤
//     (처음, 또는 Compose.clearCacheFiles·doPrune·doDockerImageCmd 뒤) 첫 목록은 레지스트리 확인을 흉내 내 ImagesColdPolls번
//     더 running을 답한다
//   - Compose.doContainerCommand의 docker image ls(로컬 목록)와 컨테이너가 쓰는 이미지 목록(dockerLists). 정해진 인자만 받고,
//     줄마다 JSON 하나(크기는 "1.18GB" 같은 문자열)로 답한다. 레지스트리를 확인하지 않으므로 바로 끝난다. Docker가 정지됨이면
//     docker image ls가 실패한다
//   - Compose.doDockerImageCmd {command, id}: command는 rm·inspect·pull만, id는 쉼표와 "<br/>"로 나눈다. 백그라운드 작업이다.
//     rm은 컨테이너가 쓰는 이미지면 실패하고, inspect는 docker image inspect 원문을 출력한다. pull은 이미지마다 받고 받지
//     못한 것이 있으면 "Failed to pull: <참조>"로 실패한다(저장소 이름에 ImagesPullFail이 든 참조). 업데이트가 있던 태그를
//     받으면 예전 이미지는 <none>:<none>이 되고, 그 이미지를 쓰던 컨테이너는 다시 만들 때까지 예전 이미지를 쓴다
//   - Compose.doPrune의 image prune(태그 없는 이미지 중 컨테이너가 쓰지 않는 것), image prune --all(컨테이너가 쓰지 않는
//     모든 이미지)

// ImagesColdPolls는 OMV 이미지 캐시가 빈 뒤 첫 목록(getImagesBg)이 더 기다리게 하는 폴링 수의 기본값이다.
const ImagesColdPolls = 8

// ImagesPullFail은 받기가 실패하는 저장소 이름의 일부다(example/missing:1.0 등).
const ImagesPullFail = "missing"

// fakeImage는 가짜 docker 이미지 하나다(저장소:태그 하나, <none>:<none>은 이미지마다 하나).
type fakeImage struct {
	Repo, Tag string
	ID        string
	// Digests는 docker image ls --digests의 DIGEST다. 받지 않고 만든 이미지는 "<none>"이다.
	Digests []string
	Size    int64
	Created time.Time
	Status  string
}

func (im fakeImage) ref() string { return im.Repo + ":" + im.Tag }

func (im fakeImage) tagged() bool { return im.Repo != "<none>" && im.Tag != "<none>" }

// fakeImages는 컨테이너 관리자 이미지 보기의 가짜 상태다. Server.images에 둔다. s.mu를 쥔 채로 읽고 쓴다.
type fakeImages struct {
	list []fakeImage
	// pins는 컨테이너 이름 → 그 컨테이너가 쓰는 이미지 id다. 태그를 새 이미지가 가져간 뒤에도 예전 이미지를 쓴다.
	pins map[string]string
	// coldPolls는 캐시가 빈 뒤 첫 목록이 더 기다리는 폴링 수다.
	coldPolls int
	// pulls는 받기로 만든 이미지 수다(새 이미지 id에 쓴다).
	pulls int
}

// imageID는 태그가 있는 이미지의 가짜 id다. 가짜 컨테이너의 docker inspect(Image)와 같은 값이다.
func imageID(ref string) string { return "sha256:" + containerID("image:"+ref) }

// fakeDigest는 이름에서 만든 가짜 digest다.
func fakeDigest(name string) string { return "sha256:" + containerID("digest:"+name) }

// initImages는 New가 부르는 이미지 보기의 기본 상태다. 기본 가짜 컨테이너·프로젝트의 이미지와 쓰지 않는 이미지 몇 개,
// 태그 없는 이미지가 있다.
func (s *Server) initImages() {
	day := func(d int) time.Time { return time.Date(2026, 11, 28, 9, 30, 0, 0, time.UTC).AddDate(0, 0, -d) }
	tagged := func(repo, tag, status string, size int64, age int) fakeImage {
		ref := repo + ":" + tag
		digests := []string{fakeDigest(ref)}
		if status == "NA" {
			// 받지 않고 만든 이미지다(레지스트리에 없다).
			digests = []string{"<none>"}
		}
		return fakeImage{Repo: repo, Tag: tag, ID: imageID(ref), Digests: digests, Size: size, Created: day(age), Status: status}
	}
	dangling := func(name string, size int64, age int) fakeImage {
		return fakeImage{Repo: "<none>", Tag: "<none>", ID: "sha256:" + containerID("dangling:"+name), Digests: []string{"<none>"}, Size: size, Created: day(age), Status: "NA"}
	}
	const mb = 1 << 20
	s.images = fakeImages{
		coldPolls: ImagesColdPolls,
		pins:      map[string]string{},
		list: []fakeImage{
			tagged("example/media", "10.10", "AVAILABLE", 712*mb, 12),
			tagged("example/media", "10.9", "CURRENT", 698*mb, 40),
			tagged("example/cloud", "30", "CURRENT", 1180*mb, 9),
			tagged("example/cloud", "29", "CURRENT", 1150*mb, 50),
			tagged("example/mariadb", "11", "CURRENT", 402*mb, 20),
			tagged("example/dbadmin", "5", "CURRENT", 160*mb, 33),
			tagged("example/dns", "2", "FAILED", 88*mb, 70),
			tagged("example/web", "1.0", "CURRENT", 55*mb, 15),
			tagged("example/db", "16", "CURRENT", 438*mb, 18),
			tagged("example/cache", "7", "TIMEOUT", 41*mb, 25),
			tagged("example/app", "dev", "NA", 310*mb, 2),
			tagged("example/worker", "latest", "AVAILABLE", 220*mb, 30),
			tagged("example/backup", "latest", "CURRENT", 95*mb, 60),
			tagged("example/init", "latest", "CURRENT", 8*mb, 90),
			tagged("example/broken", "latest", "CURRENT", 120*mb, 45),
			tagged("local/builder", "dev", "NA", 260*mb, 5),
			tagged("registry.example.com:5000/team/tool", "1.2", "AVAILABLE", 74*mb, 100),
			// 태그를 잃었지만 저장소와 digest가 남은 이미지(pullref가 digest로 고정된다).
			{Repo: "example/media", Tag: "<none>", ID: "sha256:" + containerID("untagged:example/media"),
				Digests: []string{fakeDigest("example/media:10.8")}, Size: 690 * mb, Created: day(80), Status: "NA"},
			dangling("a", 702*mb, 13),
			dangling("b", 214*mb, 31),
			dangling("c", 12*mb, 64),
		},
	}
}

// SetImagesColdPolls는 OMV 이미지 캐시가 빈 뒤 첫 목록이 더 기다리게 하는 폴링 수를 바꾼다(테스트).
func (s *Server) SetImagesColdPolls(n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.images.coldPolls = n
}

// containerImage는 컨테이너가 쓰는 이미지 id다. s.mu를 쥔 채로 부른다.
func (s *Server) containerImage(c fakeContainer) string {
	if id, ok := s.images.pins[c.Name]; ok {
		return id
	}
	ref := c.Image
	if !strings.Contains(ref[strings.LastIndexByte(ref, '/')+1:], ":") {
		ref += ":latest"
	}
	for _, im := range s.images.list {
		if im.tagged() && im.ref() == ref {
			return im.ID
		}
	}
	return imageID(c.Image)
}

// imageUsers는 이미지 id → 그 이미지를 쓰는 컨테이너다. s.mu를 쥔 채로 부른다.
func (s *Server) imageUsers() map[string][]fakeContainer {
	out := map[string][]fakeContainer{}
	for _, c := range s.containersNow() {
		id := s.containerImage(c)
		out[id] = append(out[id], c)
	}
	return out
}

// imageRows는 getImages의 data다. s.mu를 쥔 채로 부른다.
func (s *Server) imageRows() []map[string]any {
	users := s.imageUsers()
	type group struct {
		repo, tag string
		ids       []string
		digests   []string
		size      int64
		created   time.Time
		status    string
	}
	var order []string
	groups := map[string]*group{}
	for _, im := range s.images.list {
		key := im.ref()
		g, ok := groups[key]
		if !ok {
			g = &group{repo: im.Repo, tag: im.Tag, created: im.Created, status: im.Status}
			groups[key] = g
			order = append(order, key)
		}
		if !slices.Contains(g.ids, im.ID) {
			g.ids = append(g.ids, im.ID)
		}
		for _, d := range im.Digests {
			if !slices.Contains(g.digests, d) {
				g.digests = append(g.digests, d)
			}
		}
		g.size = max(g.size, im.Size)
	}
	now := s.Now()
	rows := []map[string]any{}
	for _, key := range order {
		g := groups[key]
		inuse := false
		projects := []string{}
		for _, id := range g.ids {
			for _, c := range users[id] {
				inuse = true
				if c.Project != "" && !slices.Contains(projects, c.Project) {
					projects = append(projects, c.Project)
				}
			}
		}
		slices.Sort(projects)
		hasRepo := g.repo != "<none>"
		tagged := hasRepo && g.tag != "<none>"
		ref := strings.Join(g.ids, ",")
		pullref := ""
		if tagged {
			ref = g.repo + ":" + g.tag
			pullref = ref
		} else if hasRepo && len(g.digests) == 1 && strings.HasPrefix(g.digests[0], "sha256:") {
			pullref = g.repo + "@" + g.digests[0]
		}
		rows = append(rows, map[string]any{
			"id": strings.Join(g.ids, "<br/>"), "ids": strings.Join(g.ids, ","), "ref": ref, "pullref": pullref,
			"repo": g.repo, "tag": g.tag, "createat": g.created.Format("2006-01-02 15:04:05 -0700 MST"),
			"createsince": fmt.Sprintf("%d days ago", int(now.Sub(g.created).Hours()/24)),
			"size":        g.size, "virtualsize": g.size, "digest": strings.Join(g.digests, "<br/>"), "status": g.status,
			"inuse": inuse, "projects": strings.Join(projects, ","),
		})
	}
	return rows
}

// dockerLists는 doContainerCommand의 docker image ls와 docker container ls | docker inspect를 흉내 낸다. 화면이 쓰는 고정 인자만
// 받는다. s.mu를 쥔 채로 부른다.
func (s *Server) dockerLists(command, args, id string) string {
	var out strings.Builder
	switch {
	case id == "" && command == "image" && args == `ls --all --digests --no-trunc --format "{{json .}}"`:
		if s.dockerStopped() {
			return s.startBg("docker image ls: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", nil)
		}
		if s.plugin.PodmanImages {
			out.WriteString("[\n    {\n        \"Id\": \"fake\"\n    }\n]\n")
			break
		}
		now := s.Now()
		for _, im := range s.images.list {
			for _, d := range im.Digests {
				row, _ := json.Marshal(map[string]string{
					"Containers": "0", "CreatedAt": im.Created.Format("2006-01-02 15:04:05 -0700 MST"),
					"CreatedSince": fmt.Sprintf("%d days ago", int(now.Sub(im.Created).Hours()/24)), "Digest": d, "ID": im.ID,
					"Repository": im.Repo, "SharedSize": "N/A", "Size": dockerSize(float64(im.Size), 1024, []string{"B", "kB", "MB", "GB", "TB"}, 3),
					"Tag": im.Tag, "UniqueSize": "N/A",
				})
				out.Write(row)
				out.WriteString("\n")
			}
		}
	case id == "" && command == "container" &&
		args == `ls --all --no-trunc --quiet | xargs --no-run-if-empty docker inspect --format '{{.Image}} {{index .Config.Labels "com.docker.compose.project"}}'`:
		if !s.dockerStopped() {
			for _, c := range s.containersNow() {
				fmt.Fprintf(&out, "%s %s\n", s.containerImage(c), c.Project)
			}
		}
	default:
		return s.startBg("docker "+command+" "+args+" "+id+": fake supports only the image list commands", nil)
	}
	return s.startJob(&bgJob{chunks: []string{out.String()}, polls: s.bgPolls})
}

// dockerStopped는 Services.getStatus의 Docker 서비스가 정지됨인지다. s.mu를 쥔 채로 부른다.
func (s *Server) dockerStopped() bool {
	for _, st := range s.plugin.Services {
		if st.Name == "Docker" {
			return !st.Running
		}
	}
	return false
}

// imagesCold는 이번 목록 읽기 전에 OMV 이미지 캐시가 비었는지다. 지난 목록 읽기 뒤에 캐시를 비우는 호출이 있었는지(또는 처음
// 읽는지) 호출 기록에서 찾는다. 기록의 마지막은 지금 호출이다. s.mu를 쥔 채로 부른다.
func (s *Server) imagesCold() bool {
	for i := len(s.calls) - 2; i >= 0; i-- {
		c := s.calls[i]
		if c.Service != "Compose" {
			continue
		}
		switch c.Method {
		case "getImages", "getImagesBg":
			return false
		case "clearCacheFiles", "doPrune", "doDockerImageCmd":
			return true
		}
	}
	return true
}

// handleImages는 compose 플러그인의 이미지 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
func (s *Server) handleImages(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	switch method {
	case "getImages", "getImagesBg", "doDockerImageCmd":
	default:
		return nil, nil, false
	}
	if !sess.admin {
		return nil, errStatus(http.StatusForbidden, "Invalid context role."), true
	}
	switch method {
	case "getImages", "getImagesBg":
		var p struct {
			Start *int `json:"start"`
		}
		if json.Unmarshal(params, &p) != nil || p.Start == nil {
			return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters."), true
		}
		rows := []map[string]any{}
		if !s.dockerStopped() {
			rows = s.imageRows()
		}
		res := map[string]any{"total": len(rows), "data": rows}
		if method == "getImages" {
			return res, nil, true
		}
		body, _ := json.Marshal(res)
		polls := s.bgPolls
		if s.imagesCold() {
			polls += s.images.coldPolls
		}
		return s.startJob(&bgJob{chunks: []string{string(body)}, polls: polls}), nil, true
	}
	var p struct {
		Command string `json:"command"`
		ID      string `json:"id"`
	}
	if json.Unmarshal(params, &p) != nil {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters."), true
	}
	if !slices.Contains([]string{"rm", "inspect", "pull"}, p.Command) {
		return nil, errStatus(http.StatusInternalServerError, fmt.Sprintf("Invalid image command '%s'.", p.Command)), true
	}
	var ids []string
	for _, part := range imageIDSplit.Split(p.ID, -1) {
		if part = strings.TrimSpace(part); part != "" && !slices.Contains(ids, part) {
			ids = append(ids, part)
		}
	}
	if len(ids) == 0 {
		return nil, errStatus(http.StatusInternalServerError, "No image specified."), true
	}
	switch p.Command {
	case "inspect":
		return s.startJob(s.inspectImages(ids)), nil, true
	case "rm":
		return s.startJob(s.removeImages(ids)), nil, true
	}
	return s.startJob(s.pullImages(ids)), nil, true
}

// imageIDSplit은 doDockerImageCmd가 id를 나누는 방식이다(compose.inc의 splitImageIds).
var imageIDSplit = regexp.MustCompile(`,|<br/>`)

// shellQuote는 PHP escapeshellarg처럼 감싼다(오류 문구의 명령 줄).
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// imageCmdFail은 docker image 명령이 실패했을 때 OMV가 던지는 ExecException 문구다(종료 코드 없이 던진다).
func imageCmdFail(command string, ids []string, output string) string {
	args := make([]string, len(ids))
	for i, id := range ids {
		args[i] = shellQuote(id)
	}
	return fmt.Sprintf("Failed to execute command 'export PATH=/bin:/sbin:/usr/bin:/usr/sbin:/usr/local/bin:/usr/local/sbin; export LANG=C.UTF-8; export LANGUAGE=; docker image %s %s 2>&1': %s",
		command, strings.Join(args, " "), strings.TrimRight(output, "\n"))
}

// findImage는 docker가 이미지를 찾는 방식(저장소:태그, 저장소만이면 :latest, id, id 앞부분, 저장소@digest)으로 찾는다.
// 없으면 -1이다. s.mu를 쥔 채로 부른다.
func (s *Server) findImage(name string) int {
	return slices.IndexFunc(s.images.list, func(im fakeImage) bool {
		switch {
		case im.tagged() && (im.ref() == name || im.ref() == name+":latest"):
			return true
		case im.ID == name || strings.TrimPrefix(im.ID, "sha256:") == name:
			return true
		case len(name) >= 12 && strings.HasPrefix(strings.TrimPrefix(im.ID, "sha256:"), strings.TrimPrefix(name, "sha256:")):
			return true
		case im.Repo != "<none>" && slices.ContainsFunc(im.Digests, func(d string) bool { return im.Repo+"@"+d == name }):
			return true
		}
		return false
	})
}

// inspectImages는 docker image inspect를 흉내 낸 작업이다. s.mu를 쥔 채로 부른다.
func (s *Server) inspectImages(ids []string) *bgJob {
	var docs []map[string]any
	for _, id := range ids {
		i := s.findImage(id)
		if i < 0 {
			out := "Error: No such image: " + id + "\n"
			return &bgJob{chunks: []string{out}, polls: s.bgPolls, fail: imageCmdFail("inspect", ids, out)}
		}
		im := s.images.list[i]
		tags := []string{}
		digests := []string{}
		for _, o := range s.images.list {
			if o.ID != im.ID || o.Repo == "<none>" {
				continue
			}
			if o.tagged() {
				tags = append(tags, o.ref())
			}
			for _, d := range o.Digests {
				if strings.HasPrefix(d, "sha256:") && !slices.Contains(digests, o.Repo+"@"+d) {
					digests = append(digests, o.Repo+"@"+d)
				}
			}
		}
		layers := []string{}
		for n := range 3 {
			layers = append(layers, fakeDigest(fmt.Sprintf("layer:%s:%d", im.ID, n)))
		}
		labels := map[string]string{"org.opencontainers.image.title": im.Repo}
		if im.tagged() {
			labels["org.opencontainers.image.version"] = im.Tag
		}
		docs = append(docs, map[string]any{
			"Id": im.ID, "RepoTags": tags, "RepoDigests": digests, "Parent": "", "Comment": "",
			"Created": im.Created.Format(time.RFC3339Nano), "DockerVersion": "", "Author": "",
			"Config": map[string]any{
				"User": "", "ExposedPorts": map[string]any{"8080/tcp": map[string]any{}},
				"Env":        []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "APP_HOME=/app"},
				"Cmd":        []string{"/init"},
				"Entrypoint": nil, "Volumes": map[string]any{"/config": map[string]any{}}, "WorkingDir": "/app", "Labels": labels,
			},
			"Architecture": "amd64", "Os": "linux", "Size": im.Size,
			"RootFS":   map[string]any{"Type": "layers", "Layers": layers},
			"Metadata": map[string]any{"LastTagTime": "0001-01-01T00:00:00Z"},
		})
	}
	body, _ := json.MarshalIndent(docs, "", "    ")
	return &bgJob{chunks: []string{string(body) + "\n"}, polls: s.bgPolls}
}

// removeImages는 docker image rm을 흉내 낸 작업이다. 컨테이너가 쓰는 이미지나 없는 이미지가 하나라도 있으면 실패하고,
// 그 앞의 이미지는 지운다(docker와 같다). s.mu를 쥔 채로 부른다.
func (s *Server) removeImages(ids []string) *bgJob {
	users := s.imageUsers()
	var out strings.Builder
	for _, id := range ids {
		i := s.findImage(id)
		if i < 0 {
			fmt.Fprintf(&out, "Error response from daemon: No such image: %s\n", id)
			return &bgJob{chunks: []string{out.String()}, polls: s.bgPolls, fail: imageCmdFail("rm", ids, out.String())}
		}
		im := s.images.list[i]
		if cs := users[im.ID]; len(cs) > 0 {
			fmt.Fprintf(&out, "Error response from daemon: conflict: unable to remove repository reference %q (must force) - container %s is using its referenced image %s\n",
				id, containerID(cs[0].Name)[:12], strings.TrimPrefix(im.ID, "sha256:")[:12])
			return &bgJob{chunks: []string{out.String()}, polls: s.bgPolls, fail: imageCmdFail("rm", ids, out.String())}
		}
		if im.tagged() {
			fmt.Fprintf(&out, "Untagged: %s\n", im.ref())
		}
		for _, d := range im.Digests {
			if strings.HasPrefix(d, "sha256:") && im.Repo != "<none>" {
				fmt.Fprintf(&out, "Untagged: %s@%s\n", im.Repo, d)
			}
		}
		fmt.Fprintf(&out, "Deleted: %s\n", im.ID)
		s.images.list = slices.Delete(s.images.list, i, i+1)
	}
	return &bgJob{chunks: []string{out.String()}, polls: s.bgPolls}
}

// pullRef는 받을 참조를 저장소·태그·digest로 나눈다. 태그와 digest가 없으면 latest다.
func pullRef(ref string) (repo, tag, digest string) {
	if i := strings.IndexByte(ref, '@'); i >= 0 {
		return ref[:i], "", ref[i+1:]
	}
	slash := strings.LastIndexByte(ref, '/')
	if i := strings.LastIndexByte(ref, ':'); i > slash {
		return ref[:i], ref[i+1:], ""
	}
	return ref, "latest", ""
}

// pullImages는 이미지마다 docker image pull을 흉내 낸 작업이다. 받은 이미지는 바로 목록에 반영하고, 받지 못한 이미지가
// 있으면 끝날 때 실패한다(OMV와 같다). 마지막 이미지가 실패하면 그 출력은 읽을 수 없다. s.mu를 쥔 채로 부른다.
func (s *Server) pullImages(ids []string) *bgJob {
	var chunks, failed []string
	for _, ref := range ids {
		repo, tag, digest := pullRef(ref)
		if strings.Contains(repo, ImagesPullFail) {
			chunks = append(chunks, fmt.Sprintf("Error response from daemon: manifest for %s not found: manifest unknown: manifest unknown\n\n", ref))
			failed = append(failed, ref)
			continue
		}
		name := tag
		if digest != "" {
			name = digest
		}
		chunks = append(chunks, fmt.Sprintf("%s: Pulling from %s\n", name, repo))
		if s.pullImage(repo, tag, digest) {
			layer := strings.TrimPrefix(fakeDigest("layer:"+ref), "sha256:")[:12]
			chunks = append(chunks, layer+": Pulling fs layer\n", layer+": Pull complete\n",
				fmt.Sprintf("Digest: %s\nStatus: Downloaded newer image for %s\n", fakeDigest("pulled:"+ref), ref))
		} else {
			chunks = append(chunks, fmt.Sprintf("Digest: %s\nStatus: Image is up to date for %s\n", fakeDigest("pulled:"+ref), ref))
		}
		chunks = append(chunks, "docker.io/"+ref+"\n\n")
	}
	j := &bgJob{chunks: chunks, polls: s.bgPolls}
	if len(failed) > 0 {
		j.fail = "Failed to pull: " + strings.Join(failed, ", ")
		// OMV는 마지막 이미지가 실패하면 docker 출력을 파일에 쓴 직후 상태 파일에 오류를 남기고, Exec.getOutput은 출력을
		// 읽기 전에 오류부터 던진다(engined/rpc/exec.inc). 그래서 마지막 실패 출력은 읽을 수 없다. maru는 이미지마다 따로
		// 부르므로 실패한 이미지의 docker 출력은 늘 보이지 않는다.
		if last := ids[len(ids)-1]; slices.Contains(failed, last) {
			j.chunks = j.chunks[:len(j.chunks)-1]
			j.polls = 0
		}
	}
	return j
}

// pullImage는 이미지 하나를 받은 결과를 목록에 반영하고 새 이미지를 받았는지 돌려준다. 업데이트가 있던 태그는 새 이미지가
// 가져가고, 예전 이미지는 <none>:<none>이 되며 그 이미지를 쓰던 컨테이너는 계속 예전 이미지를 쓴다. s.mu를 쥔 채로 부른다.
func (s *Server) pullImage(repo, tag, digest string) bool {
	if digest != "" {
		if s.findImage(repo+"@"+digest) >= 0 {
			return false
		}
		s.images.pulls++
		s.images.list = append(s.images.list, fakeImage{Repo: repo, Tag: "<none>", ID: "sha256:" + containerID(fmt.Sprintf("pulled:%s@%s", repo, digest)),
			Digests: []string{digest}, Size: 50 << 20, Created: s.Now().UTC(), Status: "NA"})
		return true
	}
	ref := repo + ":" + tag
	i := slices.IndexFunc(s.images.list, func(im fakeImage) bool { return im.tagged() && im.ref() == ref })
	if i >= 0 && s.images.list[i].Status != "AVAILABLE" {
		if s.images.list[i].Status != "NA" {
			s.images.list[i].Status = "CURRENT"
		}
		return false
	}
	s.images.pulls++
	newID := "sha256:" + containerID(fmt.Sprintf("pulled:%s#%d", ref, s.images.pulls))
	if i < 0 {
		s.images.list = append(s.images.list, fakeImage{Repo: repo, Tag: tag, ID: newID, Digests: []string{fakeDigest("pulled:" + ref)},
			Size: 64 << 20, Created: s.Now().UTC(), Status: "CURRENT"})
		return true
	}
	old := s.images.list[i]
	for _, c := range s.imageUsers()[old.ID] {
		s.images.pins[c.Name] = old.ID
	}
	s.images.list[i].ID, s.images.list[i].Digests = newID, []string{fakeDigest("pulled:" + ref)}
	s.images.list[i].Created, s.images.list[i].Status = s.Now().UTC(), "CURRENT"
	s.images.list = append(s.images.list, fakeImage{Repo: "<none>", Tag: "<none>", ID: old.ID, Digests: []string{"<none>"},
		Size: old.Size, Created: old.Created, Status: "NA"})
	return true
}

// pruneImages는 Compose.doPrune의 이미지 명령(image prune, image prune --all)을 처리한다. 처리했으면 백그라운드 작업과 true를 돌려준다.
// containers.go의 prune이 부른다. s.mu를 쥔 채로 부른다.
func (s *Server) pruneImages(command string) (*bgJob, bool) {
	if command != "image prune" && command != "image prune --all" {
		return nil, false
	}
	all := command == "image prune --all"
	users := s.imageUsers()
	var out strings.Builder
	var total int64
	var removed []fakeImage
	for _, im := range s.images.list {
		// 태그가 없는 이미지(저장소 digest만 남은 것 포함)가 docker의 dangling이다.
		if len(users[im.ID]) > 0 || (!all && im.tagged()) {
			continue
		}
		removed = append(removed, im)
		if out.Len() == 0 {
			out.WriteString("Deleted Images:\n")
		}
		if im.tagged() {
			fmt.Fprintf(&out, "untagged: %s\n", im.ref())
		}
		for _, d := range im.Digests {
			if strings.HasPrefix(d, "sha256:") && im.Repo != "<none>" {
				fmt.Fprintf(&out, "untagged: %s@%s\n", im.Repo, d)
			}
		}
		fmt.Fprintf(&out, "deleted: %s\n", im.ID)
		// 실제 docker는 이미지와 함께 지운 레이어도 "deleted:" 줄로 적는다.
		fmt.Fprintf(&out, "deleted: %s\n", fakeDigest("layer:"+im.ID))
		total += im.Size
	}
	if out.Len() > 0 {
		out.WriteString("\n")
	}
	fmt.Fprintf(&out, "Total reclaimed space: %.1fMB\n", float64(total)/1e6)
	return &bgJob{chunks: []string{out.String()}, polls: s.bgPolls, onDone: func() {
		// 작업이 끝나는 사이에 다른 호출이 목록을 바꿨을 수 있으므로 지운 이미지만 뺀다.
		s.images.list = slices.DeleteFunc(s.images.list, func(im fakeImage) bool {
			return slices.ContainsFunc(removed, func(r fakeImage) bool { return r.ID == im.ID && r.ref() == im.ref() })
		})
	}}, true
}
