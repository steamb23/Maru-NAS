package builtin

import (
	"bytes"
	"os"
	"slices"
	"strings"
	"testing"

	"maru/backend/internal/addons"
	"maru/backend/internal/jobs"
)

func TestBuiltinRegistryIsValid(t *testing.T) {
	r := New(HostDeps())
	if len(r.All()) == 0 {
		t.Fatal("no built-in addons")
	}
}

// 쓰기 RPC와 권한 도우미 root 연산은 조작(actions)을 가진 애드온만 선언한다. 조작이 없는 애드온은 그것을 부를
// 경로가 없으므로 선언했다면 실수다.
func TestBuiltinWritesOnlyWithActions(t *testing.T) {
	for _, a := range New(HostDeps()).All() {
		if len(a.Manifest.RPC.Write) > 0 && len(a.Manifest.Actions) == 0 {
			t.Errorf("addon %q declares write rpc %v without actions", a.Manifest.ID, a.Manifest.RPC.Write)
		}
		if len(a.Manifest.Root) > 0 && len(a.Manifest.Actions) == 0 {
			t.Errorf("addon %q declares root actions %v without actions", a.Manifest.ID, a.Manifest.Root)
		}
	}
}

// 내장 조작은 상태를 바꾸므로 쓰기 RPC나 권한 도우미 root 연산을 하나 이상 선언한다(addons.validateActions는 패키지
// 조작 때문에 이 조건을 보지 않는다. 패키지 조작은 OMV 쓰기 없이 백엔드의 상태만 바꿀 수 있다). OMV 플러그인이 없는
// 기능(Tailscale)은 OMV RPC 대신 root 연산으로 바꾼다.
func TestBuiltinActionsHaveWrites(t *testing.T) {
	for _, a := range New(HostDeps()).All() {
		if len(a.Manifest.Actions) > 0 && len(a.Manifest.RPC.Write) == 0 && len(a.Manifest.Root) == 0 {
			t.Errorf("addon %q declares actions without write rpc or root actions", a.Manifest.ID)
		}
	}
}

// 프론트 목록(manifests.gen.ts)이 백엔드 manifest와 같은지 확인한다. 백엔드와 프론트의
// 애드온 id 목록이 어긋나지 않게 하는 검사다. 실패하면 `make types`를 실행한다.
func TestFrontendManifestsUpToDate(t *testing.T) {
	want, err := New(HostDeps()).GenerateTS()
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile("../../../../frontend/src/addons/manifests.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Error("frontend/src/addons/manifests.gen.ts is out of date; run `make types`")
	}
}

// 서버 백그라운드 작업의 종류마다 그 종류가 부르는 OMV 메서드를 맡은 애드온이 있는지 본다. 작업 감시자(omvjob)는 그
// 애드온의 허용 목록으로 작업을 시작하고(쓰기) 출력을 읽는다(Exec.getOutput, 읽기).
func TestJobKindsUseDeclaredAddon(t *testing.T) {
	reg := New(HostDeps())
	for kind, spec := range jobs.Kinds {
		if _, ok := reg.Get(spec.Addon); !ok {
			t.Errorf("job kind %s: addon %q is not registered", kind, spec.Addon)
			continue
		}
		checks := map[string]addons.RPCKind{spec.OMV.Service + "." + spec.OMV.Method: addons.RPCWrite, "Exec.getOutput": addons.RPCRead}
		for m, want := range checks {
			service, method, _ := strings.Cut(m, ".")
			got, ids := reg.Classify(service, method)
			if got != want || !slices.Contains(ids, spec.Addon) {
				t.Errorf("job kind %s: addon %q does not declare %s as kind %d", kind, spec.Addon, m, want)
			}
		}
	}
}
