package addons

import (
	"slices"
	"testing"
	"testing/fstest"

	"maru/backend/internal/api"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/tailscalecli"
)

func TestNewRegistryRootAndTools(t *testing.T) {
	ok := []Addon{
		addon("ts", func(a *Addon) {
			a.Manifest.Requires.Tools = []string{"tailscale"}
			a.Manifest.Root = []string{proto.ActionTailscaleUp, proto.ActionTailscaleSet}
		}),
		addon("provider-tool", func(a *Addon) {
			a.Providers = []Provider{fakeProvider{name: "cli", req: api.Requirements{Tools: []string{"tailscale"}}}}
		}),
	}
	if _, err := NewRegistry(ok...); err != nil {
		t.Fatal(err)
	}
	for name, edit := range map[string]func(*Addon){
		"unknown tool": func(a *Addon) { a.Manifest.Requires.Tools = []string{"docker"} },
		"unknown provider tool": func(a *Addon) {
			a.Providers = []Provider{fakeProvider{name: "x", req: api.Requirements{Tools: []string{"sh"}}}}
		},
		"unknown root":      func(a *Addon) { a.Manifest.Root = []string{"exec"} },
		"user scope action": func(a *Addon) { a.Manifest.Root = []string{proto.ActionWrite} },
		"identity":          func(a *Addon) { a.Manifest.Root = []string{proto.ActionID} },
		"duplicate root":    func(a *Addon) { a.Manifest.Root = []string{proto.ActionTailscaleUp, proto.ActionTailscaleUp} },
		"package root": func(a *Addon) {
			a.Kind = KindPackage
			a.Manifest.Root = []string{proto.ActionTailscaleSet}
		},
		"package tool": func(a *Addon) {
			a.Kind = KindPackage
			a.Manifest.Requires.Tools = []string{"tailscale"}
		},
	} {
		if _, err := NewRegistry(addon("bad", edit)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestCapabilityToolMissing(t *testing.T) {
	a := addon("ts", func(a *Addon) {
		a.Manifest.Requires = api.Requirements{Admin: true, Tools: []string{"tailscale"}}
	})
	if c := Capability(a, map[string]bool{}, true); c.Available || c.Reason != api.ReasonToolMissing {
		t.Fatalf("missing: %+v", c)
	}
	// 관리자 조건을 먼저 본다(일반 사용자에게 설치 안내는 쓸모없다).
	if c := Capability(a, map[string]bool{}, false); c.Reason != api.ReasonAdminRequired {
		t.Fatalf("admin first: %+v", c)
	}
	if c := Capability(a, map[string]bool{"tailscale": true}, true); !c.Available {
		t.Fatalf("installed: %+v", c)
	}
}

func TestDetectorTools(t *testing.T) {
	d := NewDetectorFS(fstest.MapFS{}, fstest.MapFS{"status": {Data: []byte("")}})
	// 테스트용 Detector는 SetTool로 정한 것만 찾는다(호스트의 실행 파일을 보지 않는다).
	if d.Plugins()["tailscale"] {
		t.Fatal("tool detected without SetTool")
	}
	found := false
	d.SetTool("tailscale", func() (string, error) {
		if found {
			return "/usr/bin/tailscale", nil
		}
		return "", tailscalecli.ErrNotFound
	})
	if d.Plugins()["tailscale"] {
		t.Fatal("missing tool detected")
	}
	found = true
	d.Invalidate()
	if !d.Plugins()["tailscale"] {
		t.Fatal("tool not detected")
	}
	// 믿을 수 없는 실행 파일은 없는 것으로 본다.
	d.SetTool("tailscale", func() (string, error) { return "", tailscalecli.ErrUntrusted })
	if d.Plugins()["tailscale"] {
		t.Fatal("untrusted tool detected")
	}
	// 플러그인 목록(/api/capabilities의 plugins)에는 도구를 넣지 않는다.
	r, err := NewRegistry(addon("a", nil))
	if err != nil {
		t.Fatal(err)
	}
	res := r.Capabilities(map[string]bool{"tailscale": true, "openmediavault-compose": true}, true)
	if !slices.Equal(res.Plugins, []string{"openmediavault-compose"}) {
		t.Fatalf("plugins %v", res.Plugins)
	}
	if !IsKnownTool("tailscale") || IsKnownTool("docker") {
		t.Fatal("known tools")
	}
}
