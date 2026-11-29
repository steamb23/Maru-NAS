package omvfake

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// 가짜 네트워크 RPC가 compose 플러그인 8.2.7의 응답 모양을 따르는지 본다.
func TestNetworkRPCShapes(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")

	rows := func() map[string]map[string]any {
		t.Helper()
		r := call(t, s, sid, "Compose", "getNetworks", map[string]any{"start": 0, "limit": nil})
		var res struct {
			Data []map[string]any `json:"data"`
		}
		if r.status != http.StatusOK || json.Unmarshal(r.result, &res) != nil {
			t.Fatalf("getNetworks: %d %s", r.status, r.err)
		}
		out := map[string]map[string]any{}
		for _, row := range res.Data {
			out[row["name"].(string)] = row
		}
		return out
	}
	list := rows()
	// 서브넷은 "<br>"로 잇고 연결된 컨테이너는 실행 중이면 "이름 (IP)"다.
	if lan := list["lan"]; lan["subnet"] != "192.0.2.0/24<br>2001:db8:10::/64" || lan["parent"] != "eth0" || lan["mode"] != "bridge" {
		t.Errorf("lan = %v", lan)
	}
	members := func(name string) []string {
		var out []string
		for _, c := range list[name]["containers"].([]any) {
			out = append(out, c.(string))
		}
		return out
	}
	if m := members("lan"); !slices.Equal(m, []string{"web (192.0.2.80)"}) {
		t.Errorf("lan containers = %v", m)
	}
	if m := members("dns_default"); !slices.Equal(m, []string{"dns-dns-1"}) {
		t.Errorf("dns_default containers = %v", m)
	}
	if list["none"]["driver"] != "null" || list["host"]["subnet"] != "" {
		t.Errorf("none %v host %v", list["none"], list["host"])
	}

	r := call(t, s, sid, "Compose", "enumerateNetworkList", nil)
	if r.status != http.StatusOK || !strings.Contains(string(r.result), `"data":["eth0","eth0.20","eth1"]`) {
		t.Errorf("interfaces = %d %s", r.status, r.result)
	}

	// setNetwork는 실패하면 ExecException 문구로 예외를 던지고, 조용한 판은 출력만 준다.
	params := map[string]any{"name": "lan", "driver": "bridge", "subnet": "", "gateway": "", "iprange": "", "auxaddress": ""}
	r = call(t, s, sid, "Compose", "setNetwork", params)
	if r.status != http.StatusInternalServerError || !strings.HasPrefix(r.err, "Failed to execute command '") ||
		!strings.HasSuffix(r.err, "with exit code '1': Error response from daemon: network with name lan already exists") {
		t.Errorf("taken = %d %q", r.status, r.err)
	}
	s.SetNetworkSilent(true)
	r = call(t, s, sid, "Compose", "setNetwork", params)
	if r.status != http.StatusOK || !strings.Contains(string(r.result), "already exists") {
		t.Errorf("silent = %d %s", r.status, r.result)
	}
	s.SetNetworkSilent(false)
	params["name"] = "made"
	if r = call(t, s, sid, "Compose", "setNetwork", params); r.status != http.StatusOK {
		t.Fatalf("create = %d %s", r.status, r.err)
	}
	if _, ok := rows()["made"]; !ok {
		t.Error("made is missing")
	}

	// doDockerNetworkCmd는 백그라운드 작업이라 docker가 실패하면 Exec.isRunning이 종료 코드가 없는 ExecException 문구로 알린다.
	r = call(t, s, sid, "Compose", "doDockerNetworkCmd", map[string]any{"command": "rm", "name": "cloud_default"})
	var status string
	if r.status != http.StatusOK || json.Unmarshal(r.result, &status) != nil || status == "" {
		t.Fatalf("rm = %d %s", r.status, r.err)
	}
	for range 20 {
		if r = call(t, s, sid, "Exec", "isRunning", map[string]any{"filename": status}); r.status != http.StatusOK {
			break
		}
	}
	const rmFailed = "Failed to execute command 'export LC_ALL=C.UTF-8; export LANGUAGE=; docker network rm cloud_default 2>&1': " +
		"Error response from daemon: error while removing network: network cloud_default id "
	if r.status != http.StatusInternalServerError || !strings.HasPrefix(r.err, rmFailed) || !strings.HasSuffix(r.err, " has active endpoints") ||
		strings.Contains(r.err, "exit code") {
		t.Errorf("rm in use = %d %q", r.status, r.err)
	}
	if _, ok := rows()["cloud_default"]; !ok {
		t.Error("cloud_default was removed")
	}

	// 일반 사용자는 거절한다.
	user := login(t, s, "user")
	for _, m := range []string{"getNetworks", "setNetwork", "doNetworkConnect", "doDockerNetworkCmd", "enumerateNetworkList"} {
		if r := call(t, s, user, "Compose", m, map[string]any{}); r.status != http.StatusForbidden {
			t.Errorf("%s as user = %d", m, r.status)
		}
	}
}
