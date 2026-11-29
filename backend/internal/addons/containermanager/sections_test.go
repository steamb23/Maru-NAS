package containermanager

import (
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/api"
)

// 구역마다 조작 이름은 그 구역의 접두사로 시작하고, 선언한 조작은 모두 구현이 있으며, 구현만 있고 선언이 없는 조작은 없다.
// 목록 읽기(View)는 구역마다 다르고 기존 보기와 겹치지 않는다.
func TestSectionsDeclareTheirOwnActions(t *testing.T) {
	prefixes := map[string]string{"images": "image-", "networks": "network-", "volumes": "volume-"}
	reserved := []string{"global-env", "containers", "container-stats"}
	seenViews := map[string]bool{}
	for i, s := range sections {
		impl := sectionImpl{}
		if s.New != nil {
			impl = s.New(sectionEnv{Poll: time.Millisecond, InvalidateAll: func() {}})
		}
		if s.View != "" {
			if prefixes[s.View] == "" || seenViews[s.View] || slices.Contains(reserved, s.View) {
				t.Errorf("section %d: view %q", i, s.View)
			}
			seenViews[s.View] = true
			if impl.Fetch == nil {
				t.Errorf("section %q: view without Fetch", s.View)
			}
		}
		for _, d := range s.Decls {
			if s.View == "" || !strings.HasPrefix(d.Name, prefixes[s.View]) {
				t.Errorf("section %q: action %q needs the section prefix", s.View, d.Name)
			}
			if _, ok := impl.Actions[d.Name]; !ok {
				t.Errorf("section %q: action %q not implemented", s.View, d.Name)
			}
			if !d.Admin {
				t.Errorf("section %q: action %q must be admin-only", s.View, d.Name)
			}
		}
		for name := range impl.Actions {
			if !slices.ContainsFunc(s.Decls, func(d api.ActionDecl) bool { return d.Name == name }) {
				t.Errorf("section %q: action %q not declared", s.View, name)
			}
		}
		for _, m := range slices.Concat(s.Read, s.Write) {
			if !strings.Contains(m, ".") {
				t.Errorf("section %q: method %q needs Service.method", s.View, m)
			}
		}
	}
}

func TestManifestMethodsAreUnique(t *testing.T) {
	for name, list := range map[string][]string{"read": Manifest.RPC.Read, "write": Manifest.RPC.Write} {
		seen := map[string]bool{}
		for _, m := range list {
			if seen[m] {
				t.Errorf("%s: %q listed twice", name, m)
			}
			seen[m] = true
		}
	}
	got := withSectionMethods([]string{"A.a", "B.b"}, func(section) []string { return []string{"B.b", "C.c"} })
	if want := []string{"A.a", "B.b", "C.c"}; !slices.Equal(got, want) {
		t.Errorf("withSectionMethods = %v, want %v", got, want)
	}
}
