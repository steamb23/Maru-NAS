package containermanager

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/omv"
	"maru/backend/internal/omv/omvfake"
)

// volumeList는 Compose.getVolumes 응답의 합성 값이다(compose.inc 8.2.7: docker volume ls에 docker system df의 크기와
// 마운트한 컨테이너를 붙인 행).
const volumeList = `{"total": 5, "data": [
  {"name": "web_data", "size": 1048576, "mountpoint": "/var/lib/docker/volumes/web_data/_data", "driver": "local", "containers": "web-app-1, web-db-1"},
  {"name": "nfs-share", "size": null, "mountpoint": "/var/lib/docker/volumes/nfs-share/_data", "driver": "local", "containers": ""},
  {"name": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "size": 0, "mountpoint": "/x", "driver": "local", "containers": "/standalone"},
  {"name": "", "size": 1, "mountpoint": "", "driver": "local", "containers": ""},
  {"name": "plugin vol", "size": "12", "mountpoint": "", "driver": "example/plugin", "containers": ["a", "a"]}
]}`

func TestParseVolumes(t *testing.T) {
	res, err := ParseVolumes(json.RawMessage(volumeList))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, v := range res.Volumes {
		names = append(names, v.Name)
	}
	want := []string{"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "nfs-share", "plugin vol", "web_data"}
	if !reflect.DeepEqual(names, want) {
		t.Fatalf("names = %v", names)
	}
	anon, nfs, plugin, web := res.Volumes[0], res.Volumes[1], res.Volumes[2], res.Volumes[3]
	if !anon.Anonymous || anon.Size == nil || *anon.Size != 0 || !slices.Equal(anon.Containers, []string{"standalone"}) {
		t.Errorf("anon = %+v", anon)
	}
	if nfs.Size != nil || nfs.Anonymous || nfs.Containers == nil || len(nfs.Containers) != 0 {
		t.Errorf("nfs = %+v", nfs)
	}
	if plugin.Size == nil || *plugin.Size != 12 || !slices.Equal(plugin.Containers, []string{"a"}) {
		t.Errorf("plugin = %+v", plugin)
	}
	if web.Size == nil || *web.Size != 1<<20 || !slices.Equal(web.Containers, []string{"web-app-1", "web-db-1"}) || web.Driver != "local" {
		t.Errorf("web = %+v", web)
	}
	if _, err := ParseVolumes(json.RawMessage(`{"data": "x"}`)); err == nil {
		t.Error("bad list accepted")
	}
}

func TestValidVolumeName(t *testing.T) {
	for _, ok := range []string{"a", "web_data", "music-nfs", "A.b_c-1", strings.Repeat("a", 255)} {
		if !ValidVolumeName(ok) {
			t.Errorf("%q rejected", ok)
		}
	}
	for _, bad := range shellNames() {
		if ValidVolumeName(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
	if ValidNewVolumeName("a") || !ValidNewVolumeName("ab") || ValidNewVolumeName(strings.Repeat("a", 129)) {
		t.Error("new volume name length")
	}
}

// shellNames는 셸 특수 문자·옵션처럼 읽히는 값이 든 이름이다(doDockerVolumeCmd는 이름을 이스케이프하지 않는다).
func shellNames() []string {
	return []string{
		"", "-f", ".hidden", "_x", "a b", "a;b", "a$(id)", "a`id`", "a|b", "a&b", "a\nb", "a/b", "a'b", `a"b`, "a>b",
		strings.Repeat("a", 256),
	}
}

func TestMaskPasswords(t *testing.T) {
	// 글(JSON 원문, docker 출력): 값은 쉼표·따옴표·줄바꿈 앞에서 끝나고 JSON 이스케이프와 쉼표 두 개는 값이다.
	cases := map[string]string{
		"addr=192.0.2.20,username=u,password=fake-pass,vers=3.0":                    "addr=192.0.2.20,username=u,password=******,vers=3.0",
		"o=addr=x,PASSWORD=a b c":                                                   "o=addr=x,PASSWORD=******",
		"pass=xyz,bypass=keep":                                                      "pass=******,bypass=keep",
		`"o": "addr=x,password=ab\"c,vers=3.0"`:                                     `"o": "addr=x,password=******,vers=3.0"`,
		`"o": "addr=x,password=ab\\c\"d,vers=3.0"`:                                  `"o": "addr=x,password=******,vers=3.0"`,
		"password=ab,,cdSECRET,vers=3.0":                                            "password=******,vers=3.0",
		"password=ab,,,vers=3.0":                                                    "password=******,vers=3.0",
		"password2=next,vers=3.0":                                                   "password2=******,vers=3.0",
		"first line password=x\nsecond":                                             "first line password=******\nsecond",
		`{"password": "SECRET", "Pass":"a\"b", "sftp-pass": "x", "bypass": "keep"}`: `{"password": "******", "Pass":"******", "sftp-pass": "******", "bypass": "keep"}`,
		"no secret here":                                                            "no secret here",
	}
	for in, want := range cases {
		if got := maskPasswords(in); got != want {
			t.Errorf("maskPasswords(%q) = %q, want %q", in, got, want)
		}
	}
	// 디코드한 옵션 값: 따옴표·역슬래시·줄바꿈도 값의 글자이고 쉼표 하나에서만 끝난다. 이름이 비밀번호면 값 전체를 가린다.
	options := []struct{ name, value, want string }{
		{"o", `addr=192.0.2.30,username=u,password=ab"cdTAILSECRET`, "addr=192.0.2.30,username=u,password=******"},
		{"o", `addr=x,password=ab\cd"e\,vers=3.0`, "addr=x,password=******,vers=3.0"},
		{"o", "addr=x,password=ab\nTAIL,vers=3.0", "addr=x,password=******,vers=3.0"},
		{"o", "addr=x,password=ab,,cdSECRET,vers=3.0", "addr=x,password=******,vers=3.0"},
		{"o", "pass=xyz,bypass=keep", "pass=******,bypass=keep"},
		{"password", "SECRET", passwordMask},
		{"PASS", "SECRET", passwordMask},
		{"sftp-pass", "SECRET", passwordMask},
		{"bypass", "keep", "keep"},
		{"device", "//192.0.2.20/media", "//192.0.2.20/media"},
	}
	for _, tc := range options {
		if got := maskOption(tc.name, tc.value); got != tc.want {
			t.Errorf("maskOption(%q, %q) = %q, want %q", tc.name, tc.value, got, tc.want)
		}
	}
}

// volumeInspectOutput은 docker volume inspect 출력의 합성 값이다(CIFS 볼륨, 가짜 비밀번호).
const volumeInspectOutput = `[
    {
        "CreatedAt": "2026-11-20T09:00:00+09:00",
        "Driver": "local",
        "Labels": {"com.docker.compose.project": "media", "a.label": "x"},
        "Mountpoint": "/var/lib/docker/volumes/media-cifs/_data",
        "Name": "media-cifs",
        "Options": {"type": "cifs", "device": "//192.0.2.20/media", "o": "addr=192.0.2.20,username=fake-user,password=fake-password-not-real,vers=3.0"},
        "Scope": "local"
    }
]
`

func TestParseVolumeInspect(t *testing.T) {
	for _, prefix := range []string{"", "docker volume inspect media-cifs\n\n"} {
		d := ParseVolumeInspect(prefix+volumeInspectOutput, false)
		if !d.Parsed || d.Name != "media-cifs" || d.Driver != "local" || d.Scope != "local" || d.Created != "2026-11-20T00:00:00Z" ||
			d.Mountpoint != "/var/lib/docker/volumes/media-cifs/_data" {
			t.Fatalf("detail = %+v", d)
		}
		wantOpts := []api.ComposeKeyValue{
			{Name: "device", Value: "//192.0.2.20/media"},
			{Name: "o", Value: "addr=192.0.2.20,username=fake-user,password=******,vers=3.0"},
			{Name: "type", Value: "cifs"},
		}
		if !reflect.DeepEqual(d.Options, wantOpts) {
			t.Errorf("options = %+v", d.Options)
		}
		if !reflect.DeepEqual(d.Labels, []api.ComposeKeyValue{{Name: "a.label", Value: "x"}, {Name: "com.docker.compose.project", Value: "media"}}) {
			t.Errorf("labels = %+v", d.Labels)
		}
		b, _ := json.Marshal(d)
		if strings.Contains(string(b), "fake-password-not-real") {
			t.Errorf("detail leaks the password: %s", b)
		}
	}
	// 워크벤치 등에서 만든 볼륨: 쉼표를 두 번 쓴 비밀번호, 이름이 password인 드라이버 옵션, 비밀번호가 든 라벨.
	other := `[{"CreatedAt": "2026-11-20T00:00:00Z", "Driver": "example/sshfs", "Mountpoint": "/x", "Name": "remote", "Scope": "local",
  "Labels": {"note": "user=u,password=LABELSECRET", "password": "KEYSECRET2"},
  "Options": {"o": "addr=192.0.2.20,password=ab,,cdSECRET,vers=3.0", "password": "KEYSECRET", "sshcmd": "u@192.0.2.21:/srv"}}]`
	d := ParseVolumeInspect(other, false)
	wantOpts := []api.ComposeKeyValue{
		{Name: "o", Value: "addr=192.0.2.20,password=******,vers=3.0"},
		{Name: "password", Value: passwordMask},
		{Name: "sshcmd", Value: "u@192.0.2.21:/srv"},
	}
	if !d.Parsed || !reflect.DeepEqual(d.Options, wantOpts) {
		t.Errorf("other options = %+v", d.Options)
	}
	if !reflect.DeepEqual(d.Labels, []api.ComposeKeyValue{{Name: "note", Value: "user=u,password=******"}, {Name: "password", Value: passwordMask}}) {
		t.Errorf("other labels = %+v", d.Labels)
	}
	b, _ := json.Marshal(d)
	for _, secret := range []string{"cdSECRET", "KEYSECRET", "LABELSECRET"} {
		if strings.Contains(string(b), secret) {
			t.Errorf("detail leaks %s: %s", secret, b)
		}
	}

	// 잘렸거나 읽지 못한 출력도 원문의 비밀번호는 가린다.
	for _, tc := range []struct {
		text string
		cut  bool
	}{{volumeInspectOutput, true}, {"Error: no such volume", false}, {"[]", false}} {
		d := ParseVolumeInspect(tc.text, tc.cut)
		if d.Parsed || d.Raw == "" || d.Options == nil || d.Labels == nil || strings.Contains(d.Raw, "fake-password-not-real") {
			t.Errorf("%q: %+v", tc.text[:min(len(tc.text), 12)], d)
		}
	}
}

// 프론트의 응답 검사(volumesApi.ts)는 목록 필드가 배열이어야 받으므로 빈 목록도 null이 아니라 []로 보내야 한다.
func TestVolumeJSONArrays(t *testing.T) {
	encode := func(v any) string {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for _, raw := range []string{`{"total": 0, "data": []}`, `{"total": 0, "data": null}`} {
		res, err := ParseVolumes(json.RawMessage(raw))
		if err != nil {
			t.Fatal(err)
		}
		if got := encode(res); !strings.Contains(got, `"volumes":[]`) {
			t.Errorf("%s: %s", raw, got)
		}
	}
	res, err := ParseVolumes(json.RawMessage(`{"total": 1, "data": [{"name": "data", "size": null, "mountpoint": "/x", "driver": "local", "containers": ""}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := encode(res); !strings.Contains(got, `"containers":[]`) || strings.Contains(got, "null") {
		t.Errorf("unused volume: %s", got)
	}
	plain := `[{"CreatedAt": "2026-11-20T00:00:00Z", "Driver": "local", "Labels": null, "Mountpoint": "/x", "Name": "data", "Options": null, "Scope": "local"}]`
	for _, tc := range []struct {
		text string
		cut  bool
	}{{plain, false}, {plain, true}, {"not json", false}} {
		got := encode(ParseVolumeInspect(tc.text, tc.cut))
		if !strings.Contains(got, `"options":[]`) || !strings.Contains(got, `"labels":[]`) {
			t.Errorf("%q cut=%v: %s", tc.text[:8], tc.cut, got)
		}
	}
}

func TestCheckVolumeInput(t *testing.T) {
	nfs := api.ComposeVolumeInput{Remote: "nfs", Server: "192.0.2.10", Path: "/export/music", Options: "rw, nfsvers=4.1"}
	c, ok := checkVolumeInput("music-nfs", nfs)
	if !ok || c.device != ":/export/music" || c.options != "addr=192.0.2.10,rw,nfsvers=4.1" {
		t.Fatalf("nfs = %+v %v", c, ok)
	}
	p := c.params()
	if p["mounttype"] != "nfs" || p["advanced"] != true || p["driver"] != "local" || p["driveropts"] != "" {
		t.Errorf("nfs params = %v", p)
	}
	cifs := api.ComposeVolumeInput{Remote: "cifs", Server: "nas.example.com", Share: "backup", Username: "maru", Password: "fake pass;$`x", Options: "vers=3.0"}
	c, ok = checkVolumeInput("backup-cifs", cifs)
	if !ok || c.device != "//nas.example.com/backup" || c.options != "addr=nas.example.com,username=maru,password=fake pass;$`x,vers=3.0" {
		t.Fatalf("cifs = %+v %v", c, ok)
	}
	if c, ok := checkVolumeInput("plain", api.ComposeVolumeInput{}); !ok || c.params()["advanced"] != false || c.params()["mounttype"] != "none" {
		t.Errorf("plain = %+v %v", c, ok)
	}
	// 마지막 칸이 숫자가 아닌 호스트 이름은 받는다.
	if c, ok := checkVolumeInput("host", api.ComposeVolumeInput{Remote: "nfs", Server: "nas01.example.com", Path: "/x"}); !ok || c.options != "addr=nas01.example.com" {
		t.Errorf("host = %+v %v", c, ok)
	}
	// IPv6는 읽어서 다시 쓴 값이다.
	if c, ok := checkVolumeInput("v6", api.ComposeVolumeInput{Remote: "nfs", Server: "2001:DB8::0:1", Path: "/x"}); !ok || c.options != "addr=2001:db8::1" {
		t.Errorf("v6 = %+v %v", c, ok)
	}

	bad := map[string]api.ComposeVolumeInput{
		"local with server":   {Server: "192.0.2.1"},
		"unknown remote":      {Remote: "ceph", Server: "192.0.2.1", Path: "/x"},
		"empty server":        {Remote: "nfs", Path: "/x"},
		"server with comma":   {Remote: "nfs", Server: "192.0.2.1,uid=0", Path: "/x"},
		"server with space":   {Remote: "nfs", Server: "a b", Path: "/x"},
		"server zone":         {Remote: "nfs", Server: "fe80::1%eth0", Path: "/x"},
		"relative path":       {Remote: "nfs", Server: "192.0.2.1", Path: "export"},
		"path control":        {Remote: "nfs", Server: "192.0.2.1", Path: "/x\ny"},
		"nfs with password":   {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Password: "p"},
		"cifs no share":       {Remote: "cifs", Server: "192.0.2.1"},
		"cifs share slash":    {Remote: "cifs", Server: "192.0.2.1", Share: "a/b"},
		"cifs with path":      {Remote: "cifs", Server: "192.0.2.1", Share: "s", Path: "/x"},
		"password comma":      {Remote: "cifs", Server: "192.0.2.1", Share: "s", Password: "a,b"},
		"username comma":      {Remote: "cifs", Server: "192.0.2.1", Share: "s", Username: "a,uid=0"},
		"password newline":    {Remote: "cifs", Server: "192.0.2.1", Share: "s", Password: "a\nb"},
		"option space":        {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "rw, a b"},
		"option quote":        {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "a='b'"},
		"option addr":         {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "addr=198.51.100.1"},
		"option password":     {Remote: "cifs", Server: "192.0.2.1", Share: "s", Options: "Password=x"},
		"option shell":        {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "$(id)"},
		"long password":       {Remote: "cifs", Server: "192.0.2.1", Share: "s", Password: strings.Repeat("p", maxCredential+1)},
		"long server":         {Remote: "nfs", Server: strings.Repeat("a.", 130) + "a", Path: "/x"},
		"long options":        {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: strings.Repeat("a", maxMountOption+1)},
		"cifs share too long": {Remote: "cifs", Server: "192.0.2.1", Share: strings.Repeat("s", maxShare+1)},
		"server leading zero": {Remote: "nfs", Server: "192.0.2.010", Path: "/x"},
		"server big octet":    {Remote: "nfs", Server: "999.1.1.1", Path: "/x"},
		"server three parts":  {Remote: "nfs", Server: "192.0.2", Path: "/x"},
		"server numeric":      {Remote: "nfs", Server: "12345", Path: "/x"},
		"option nul":          {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "a=b" + string(rune(0)) + "c"},
		"option del":          {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "d=e" + string(rune(0x7f))},
		"option c1":           {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "d=e" + string(rune(0x85)) + "f"},
		"option vt":           {Remote: "nfs", Server: "192.0.2.1", Path: "/x", Options: "a=b" + string(rune(0x0b)) + "c"},
	}
	for name, in := range bad {
		if _, ok := checkVolumeInput("vol", in); ok {
			t.Errorf("%s accepted", name)
		}
	}
	for _, name := range append(shellNames(), "a") {
		if _, ok := checkVolumeInput(name, api.ComposeVolumeInput{}); ok {
			t.Errorf("name %q accepted", name)
		}
	}
}

func TestVolumeExecOutput(t *testing.T) {
	msg := "Failed to execute command 'export LC_ALL=C.UTF-8; docker volume create --driver 'local' --opt 'o=addr=x,password=se'\\''cret' 'v' 2>&1' with exit code '1': Error response from daemon: boom\nsecond line"
	if got := dockerOutput(msg); got != "Error response from daemon: boom\nsecond line" {
		t.Errorf("dockerOutput = %q", got)
	}
	if got := dockerOutput("something else"); got != "something else" {
		t.Errorf("dockerOutput = %q", got)
	}
	// 꼴이 다른 문구도 비밀번호(그대로, escapeshellarg 꼴)를 가린다.
	c := volumeCreate{password: "se'cret"}
	if got := c.mask("odd: 'o=addr=x,password=se'\\''cret' and se'cret"); strings.Contains(got, "cret") {
		t.Errorf("mask = %q", got)
	}
}

// 가짜 OMV(httptest)와 실제 omv.Client로 볼륨 구역을 시험한다.

// volumeRPC는 omv.Client로 OMV를 부르는 RPCCaller다. 서버의 rpcCaller처럼 manifest의 허용 목록 밖 메서드는 거절한다.
type volumeRPC struct {
	client *omv.Client
	sid    string
	// after가 있으면 성공한 응답을 그 반환값으로 바꾼다(OMV가 다르게 답하는 경우를 흉내 낸다).
	after func(service, method string, res json.RawMessage) json.RawMessage
}

func (r volumeRPC) Call(ctx context.Context, service, method string, params any) (json.RawMessage, error) {
	name := service + "." + method
	if !slices.Contains(Manifest.RPC.Read, name) && !slices.Contains(Manifest.RPC.Write, name) {
		return nil, fmt.Errorf("rpc %s: %w", name, addons.ErrRPCNotAllowed)
	}
	res, err := r.client.Call(ctx, omv.Request{SessionID: r.sid, Service: service, Method: method, Params: params, NoTouch: true})
	if err != nil {
		return nil, fmt.Errorf("rpc %s: %w", name, err)
	}
	if r.after != nil {
		return r.after(service, method, res.Result), nil
	}
	return res.Result, nil
}

// busyJobs는 서버 백그라운드 작업이 진행 중인 JobStarter다.
type busyJobs struct{}

func (busyJobs) Start(context.Context, addons.JobRequest) (string, error) {
	return "", errors.New("busy")
}
func (busyJobs) Busy() bool { return true }

type volumeEnv struct {
	t     *testing.T
	fake  *omvfake.Server
	addon addons.Addon
	rpc   volumeRPC
}

func newVolumeEnv(t *testing.T, user string) *volumeEnv {
	t.Helper()
	fake := omvfake.New(omvfake.DefaultUsers(), time.Hour)
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	client := omv.NewClient(srv.URL, "maru-test")
	res, err := client.Login(context.Background(), user, user, "")
	if err != nil {
		t.Fatal(err)
	}
	return &volumeEnv{t: t, fake: fake, addon: NewPoll(time.Millisecond), rpc: volumeRPC{client: client, sid: res.SessionID}}
}

func (e *volumeEnv) list(refresh bool) api.ComposeVolumesResponse {
	e.t.Helper()
	out, err := e.addon.Fetch(context.Background(), addons.Request{Admin: true, Refresh: refresh, Query: url.Values{"view": {"volumes"}}, RPC: e.rpc})
	if err != nil {
		e.t.Fatal(err)
	}
	return out.(api.ComposeVolumesResponse)
}

func (e *volumeEnv) run(action, target string, input any) error {
	e.t.Helper()
	req := addons.ActionRequest{Admin: true, Target: target, RPC: e.rpc}
	if input != nil {
		b, err := json.Marshal(input)
		if err != nil {
			e.t.Fatal(err)
		}
		req.Input = b
	}
	a := e.addon.Actions[action]
	if a.Run != nil {
		return a.Run(context.Background(), req)
	}
	_, err := a.Query(context.Background(), req)
	return err
}

func (e *volumeEnv) query(action, target string) (any, error) {
	e.t.Helper()
	return e.addon.Actions[action].Query(context.Background(), addons.ActionRequest{Admin: true, Target: target, RPC: e.rpc})
}

// calls는 가짜 OMV가 받은 Compose.method 호출의 파라미터다.
func (e *volumeEnv) calls(method string) []map[string]any {
	var out []map[string]any
	for _, c := range e.fake.Calls() {
		if c.Service != "Compose" || c.Method != method {
			continue
		}
		var p map[string]any
		json.Unmarshal(c.Params, &p)
		out = append(out, p)
	}
	return out
}

func volumeByName(res api.ComposeVolumesResponse, name string) (api.ComposeVolume, bool) {
	i := slices.IndexFunc(res.Volumes, func(v api.ComposeVolume) bool { return v.Name == name })
	if i < 0 {
		return api.ComposeVolume{}, false
	}
	return res.Volumes[i], true
}

func TestVolumeList(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	res := e.list(false)
	if res.RuntimeStopped || len(res.Volumes) < 8 || !slices.Equal(res.Sources, []string{Source}) {
		t.Fatalf("res = %+v", res)
	}
	db, _ := volumeByName(res, "cloud_db")
	if !slices.Equal(db.Containers, []string{"cloud-db-1"}) || db.Size == nil {
		t.Errorf("cloud_db = %+v", db)
	}
	// 정지된 컨테이너가 써도 쓰는 볼륨이다.
	if dns, _ := volumeByName(res, "dns_config"); !slices.Equal(dns.Containers, []string{"dns-dns-1"}) {
		t.Errorf("dns_config = %+v", dns)
	}
	if nfs, _ := volumeByName(res, "music-nfs"); nfs.Size != nil {
		t.Errorf("music-nfs size = %v", *nfs.Size)
	}
	anon := 0
	for _, v := range res.Volumes {
		if v.Anonymous {
			anon++
		}
	}
	if anon != 3 {
		t.Errorf("anonymous = %d", anon)
	}
	// 목록에는 비밀번호가 없다(드라이버 옵션은 상세 정보에만 있다).
	if b, _ := json.Marshal(res); strings.Contains(string(b), "fake-password-not-real") {
		t.Errorf("list leaks the password")
	}
}

func TestVolumeListNeedsAdmin(t *testing.T) {
	e := newVolumeEnv(t, "user")
	if _, err := e.addon.Fetch(context.Background(), addons.Request{Query: url.Values{"view": {"volumes"}}, RPC: e.rpc}); omv.HTTPStatus(err) != http.StatusForbidden {
		t.Errorf("err = %v", err)
	}
}

func TestVolumeRemove(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	e.list(false) // 캐시에 둔다
	if err := e.run("volume-remove", "old-photos", nil); err != nil {
		t.Fatal(err)
	}
	if _, ok := volumeByName(e.list(false), "old-photos"); ok {
		t.Error("removed volume still listed (cache not cleared)")
	}
	rm := e.calls("doDockerVolumeCmd")
	if len(rm) != 1 || rm[0]["command"] != "rm" || rm[0]["name"] != "old-photos" || len(rm[0]) != 2 {
		t.Errorf("params = %v", rm)
	}
	if len(e.calls("clearCacheFiles")) != 1 {
		t.Error("remove did not clear the OMV cache")
	}
	// 쓰는 컨테이너가 있으면(정지된 컨테이너 포함) docker가 거절하고, 상세에는 명령 줄을 뗀 docker 출력만 담는다.
	err := e.run("volume-remove", "dns_config", nil)
	checkVolumeRejected(t, err, "remove dns_config: volume is in use - [")
	if !slices.Contains(e.fake.VolumeNames(), "dns_config") {
		t.Error("in-use volume removed")
	}
	if len(e.calls("clearCacheFiles")) != 2 {
		t.Error("failed remove did not clear the OMV cache")
	}
}

// checkVolumeRejected는 err가 docker 출력(want를 담은)을 Detail에만 둔 422 compose_rejected인지 본다.
func checkVolumeRejected(t *testing.T, err error, want string) {
	t.Helper()
	var ae *addons.ActionError
	if !errors.As(err, &ae) || ae.Status != http.StatusUnprocessableEntity || ae.Code != api.ErrComposeRejected {
		t.Fatalf("err = %v", err)
	}
	if !strings.HasPrefix(ae.Detail, "Error response from daemon: ") || !strings.Contains(ae.Detail, want) {
		t.Errorf("detail = %q", ae.Detail)
	}
	for _, leak := range []string{"Failed to execute", "docker volume", "export ", "2>&1"} {
		if strings.Contains(ae.Detail, leak) {
			t.Errorf("detail has %q: %q", leak, ae.Detail)
		}
	}
	if strings.Contains(err.Error(), "Error response") {
		t.Errorf("error text has the docker output: %v", err)
	}
}

// 형식이 틀린 이름, 셸 특수 문자가 든 이름, 목록에 없는 이름은 OMV에 보내지 않는다.
func TestVolumeTargetsChecked(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	for _, name := range append(shellNames(), "missing", "old-photos extra", "old-photos;rm -rf /") {
		for _, action := range []string{"volume-remove", "volume-inspect"} {
			if err := e.run(action, name, nil); !errors.Is(err, addons.ErrInvalidTarget) {
				t.Errorf("%s %q: %v", action, name, err)
			}
		}
	}
	if n := len(e.calls("doDockerVolumeCmd")); n != 0 {
		t.Errorf("doDockerVolumeCmd called %d times", n)
	}
	// 정리는 대상 unused만 받는다(빈 대상을 쓰는 다른 조작과 잠금을 함께 쓰지 않게).
	for _, target := range []string{"", "x", "Unused", "unused "} {
		if err := e.run("volume-prune", target, nil); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("prune target %q: %v", target, err)
		}
	}
	if n := len(e.calls("doPrune")); n != 0 {
		t.Errorf("doPrune called %d times", n)
	}
}

func TestVolumeJobBusy(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	for _, action := range []string{"volume-remove", "volume-prune", "volume-create"} {
		req := addons.ActionRequest{Admin: true, RPC: e.rpc, Jobs: busyJobs{}}
		if action == "volume-remove" {
			req.Target = "old-photos"
		}
		if action == "volume-prune" {
			req.Target = pruneUnusedTarget
		}
		if action == "volume-create" {
			req.Target, req.Input = "new-vol", json.RawMessage(`{"remote": ""}`)
		}
		a := e.addon.Actions[action]
		var err error
		if a.Run != nil {
			err = a.Run(context.Background(), req)
		} else {
			_, err = a.Query(context.Background(), req)
		}
		var ae *addons.ActionError
		if !errors.As(err, &ae) || ae.Code != api.ErrJobBusy {
			t.Errorf("%s: %v", action, err)
		}
	}
	if len(e.calls("doDockerVolumeCmd"))+len(e.calls("doPrune"))+len(e.calls("setVolume")) != 0 {
		t.Error("busy action reached OMV")
	}
}

func TestVolumeInspect(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	out, err := e.query("volume-inspect", "backup-cifs")
	if err != nil {
		t.Fatal(err)
	}
	d := out.(api.ComposeVolumeDetail)
	if !d.Parsed || d.Name != "backup-cifs" || len(d.Options) != 3 {
		t.Fatalf("detail = %+v", d)
	}
	b, _ := json.Marshal(d)
	if strings.Contains(string(b), "fake-password-not-real") || !strings.Contains(d.Raw, "password="+passwordMask) {
		t.Errorf("detail = %s", b)
	}
	p := e.calls("doDockerVolumeCmd")
	if len(p) != 1 || p[0]["command"] != "inspect" || p[0]["name"] != "backup-cifs" {
		t.Errorf("params = %v", p)
	}
	// 상세 정보는 목록을 바꾸지 않으므로 캐시를 비우지 않는다.
	if len(e.calls("clearCacheFiles")) != 0 {
		t.Error("inspect cleared the cache")
	}
}

// maru로 만든 볼륨의 비밀번호에 따옴표·역슬래시가 있어도 상세 정보의 어느 보기에도 비밀번호 조각이 없다.
func TestVolumeInspectQuotedPassword(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	in := api.ComposeVolumeInput{Remote: "cifs", Server: "192.0.2.30", Share: "media", Username: "u", Password: `ab"c\dTAILSECRET`}
	if err := e.run("volume-create", "quoted-cifs", in); err != nil {
		t.Fatal(err)
	}
	out, err := e.query("volume-inspect", "quoted-cifs")
	if err != nil {
		t.Fatal(err)
	}
	d := out.(api.ComposeVolumeDetail)
	if !d.Parsed || !slices.Contains(d.Options, api.ComposeKeyValue{Name: "o", Value: "addr=192.0.2.30,username=u,password=" + passwordMask}) {
		t.Errorf("options = %+v", d.Options)
	}
	b, _ := json.Marshal(d)
	for _, s := range []string{string(b), d.Raw} {
		if strings.Contains(s, "TAILSECRET") || strings.Contains(s, "dTAIL") {
			t.Errorf("detail leaks the password: %s", s)
		}
	}
}

func TestVolumePrune(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	before := e.list(false)
	out, err := e.query("volume-prune", pruneUnusedTarget)
	if err != nil {
		t.Fatal(err)
	}
	res := out.(api.ComposeOutput)
	if !res.OK || !strings.Contains(res.Output, "Deleted Volumes:") || !strings.Contains(res.Output, "Total reclaimed space:") {
		t.Errorf("output = %+v", res)
	}
	if p := e.calls("doPrune"); len(p) != 1 || p[0]["command"] != "volume prune" {
		t.Errorf("params = %v", p)
	}
	after := e.list(false)
	// 쓰는 컨테이너가 없는 이름 없는 볼륨만 지운다.
	for _, v := range before.Volumes {
		_, kept := volumeByName(after, v.Name)
		if gone := v.Anonymous && len(v.Containers) == 0; gone == kept {
			t.Errorf("%s: kept %v", v.Name, kept)
		}
	}
}

func TestVolumeCreate(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	e.list(false)
	in := api.ComposeVolumeInput{Remote: "cifs", Server: "192.0.2.30", Share: "media", Username: "fake-user", Password: "fake-password-not-real", Options: "vers=3.0"}
	if err := e.run("volume-create", "media-cifs", in); err != nil {
		t.Fatal(err)
	}
	if _, ok := volumeByName(e.list(false), "media-cifs"); !ok {
		t.Error("created volume not listed (cache not cleared)")
	}
	opts := e.fake.VolumeOptions("media-cifs")
	want := map[string]string{"type": "cifs", "device": "//192.0.2.30/media", "o": "addr=192.0.2.30,username=fake-user,password=fake-password-not-real,vers=3.0"}
	if !reflect.DeepEqual(opts, want) {
		t.Errorf("options = %v", opts)
	}
	set := e.calls("setVolume")
	if len(set) != 1 || set[0]["name"] != "media-cifs" || set[0]["driver"] != "local" || set[0]["advanced"] != true || set[0]["mounttype"] != "cifs" {
		t.Errorf("params = %v", set)
	}

	// 로컬 볼륨은 고급 옵션 없이 만든다.
	if err := e.run("volume-create", "plain-vol", api.ComposeVolumeInput{}); err != nil {
		t.Fatal(err)
	}
	if opts := e.fake.VolumeOptions("plain-vol"); opts != nil {
		t.Errorf("plain options = %v", opts)
	}

	// 이미 있는 이름은 OMV에 보내지 않는다(Docker는 같은 이름이면 성공으로 끝난다).
	calls := len(e.calls("setVolume"))
	var ae *addons.ActionError
	if err := e.run("volume-create", "cloud_db", api.ComposeVolumeInput{}); !errors.As(err, &ae) || ae.Code != api.ErrComposeNameTaken {
		t.Errorf("existing name: %v", err)
	}
	if len(e.calls("setVolume")) != calls {
		t.Error("existing name reached OMV")
	}
}

// setVolume은 docker가 실패하면 명령줄(비밀번호 포함)이 든 예외를 던진다. 응답·오류 문구에는 비밀번호가 없다.
func TestVolumeCreateFailure(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	in := api.ComposeVolumeInput{Remote: "cifs", Server: "192.0.2.30", Share: "media", Username: "fake-user", Password: "fake-password-not-real"}
	err := e.run("volume-create", "fail-cifs", in)
	var ae *addons.ActionError
	if !errors.As(err, &ae) || ae.Code != api.ErrComposeRejected || ae.Status != http.StatusUnprocessableEntity {
		t.Fatalf("err = %v", err)
	}
	if !strings.HasPrefix(ae.Detail, "Error response from daemon: create fail-cifs:") || strings.Contains(ae.Detail, "docker volume create") {
		t.Errorf("detail = %q", ae.Detail)
	}
	for _, s := range []string{ae.Detail, ae.Message, err.Error()} {
		if strings.Contains(s, "fake-password-not-real") {
			t.Errorf("leaks the password: %q", s)
		}
	}

	// 성공을 돌려주고 만들지 않았으면 다시 받은 목록으로 알아챈다.
	e.fake.SetVolumeFaults(omvfake.VolumeFaults{CreateNoop: true})
	err = e.run("volume-create", "ghost", in)
	if !errors.As(err, &ae) || ae.Code != api.ErrComposeRejected || ae.Detail != "ghost" {
		t.Errorf("noop: %v (%q)", err, ae.Detail)
	}
	if n := len(e.calls("clearCacheFiles")); n != 2 {
		t.Errorf("clearCacheFiles = %d", n)
	}
}

// 입력은 엄격하게 읽는다(모르는 칸, 객체가 아닌 값, 잘못된 값은 OMV에 보내지 않는다).
func TestVolumeCreateInput(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	for _, raw := range []string{"", `[]`, `{"remote": "nfs"}`, `{"remote": "", "extra": 1}`, `{"remote": "", "server": "192.0.2.1"}`, `{} {}`} {
		req := addons.ActionRequest{Admin: true, Target: "new-vol", RPC: e.rpc}
		if raw != "" {
			req.Input = json.RawMessage(raw)
		}
		if err := e.addon.Actions["volume-create"].Run(context.Background(), req); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("%q: %v", raw, err)
		}
	}
	for _, name := range shellNames() {
		if err := e.run("volume-create", name, api.ComposeVolumeInput{}); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("name %q: %v", name, err)
		}
	}
	if n := len(e.calls("setVolume")); n != 0 {
		t.Errorf("setVolume called %d times", n)
	}
}

// 볼륨 조작은 다른 구역의 캐시도 비우고, 컨테이너 조작은 볼륨 캐시를 비운다(쓰는 컨테이너가 바뀐다).
func TestVolumeCacheSharedWithContainers(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	if v, _ := volumeByName(e.list(false), "backup-cifs"); len(v.Containers) != 1 {
		t.Fatalf("backup-cifs = %+v", v)
	}
	if err := e.addon.Actions["container-remove"].Run(context.Background(), addons.ActionRequest{Admin: true, Target: "backup", RPC: e.rpc}); err != nil {
		t.Fatal(err)
	}
	if v, _ := volumeByName(e.list(false), "backup-cifs"); len(v.Containers) != 0 {
		t.Errorf("after container remove = %+v", v)
	}
}

// docker가 정리를 하지 않으면(OMV가 출력 읽기에서 ExecException을 던짐) docker 출력만 상세로 보이고, 캐시는 비운다.
func TestVolumePruneRejected(t *testing.T) {
	e := newVolumeEnv(t, "admin")
	const fail = "Failed to execute command 'export PATH=/bin:/usr/bin; export LANG=C.UTF-8; docker volume prune --force 2>&1': " +
		"Error response from daemon: a prune operation is already running"
	e.rpc.after = func(service, method string, res json.RawMessage) json.RawMessage {
		if service != "Compose" || method != "doPrune" {
			return res
		}
		b, _ := json.Marshal(e.fake.StartBg(fail))
		return b
	}
	before := e.fake.VolumeNames()
	_, err := e.query("volume-prune", pruneUnusedTarget)
	checkVolumeRejected(t, err, "a prune operation is already running")
	if !slices.Equal(e.fake.VolumeNames(), before) {
		t.Error("volumes changed")
	}
	if len(e.calls("clearCacheFiles")) != 1 {
		t.Error("failed prune did not clear the OMV cache")
	}
}
