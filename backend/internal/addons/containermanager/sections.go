package containermanager

import (
	"context"
	"slices"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 사이드바의 이미지·네트워크·볼륨 구역의 백엔드. 구역마다 파일 하나(images.go, networks.go, volumes.go)에 section 값을
// 두고 sections 표가 모은다. 구역은 manifest의 RPC 허용 목록·조작 선언과 목록 읽기(GET ?view=<View>)·조작 구현을 스스로
// 가지므로, 구역을 더하거나 고칠 때 이 애드온의 다른 파일(containermanager.go, commands.go)을 고치지 않는다.

// section은 구역 하나의 선언이다.
type section struct {
	// View는 목록을 읽는 GET 쿼리 값(?view=)이다. 비우면 목록 읽기가 없다.
	View string
	// Read·Write는 manifest의 RPC 허용 목록에 더할 메서드다("Compose.getImages"). 셸 명령을 만드는 메서드는 데이터만
	// 읽더라도 Write에 두고 조작으로만 부른다(컨테이너 보기와 같다).
	Read, Write []string
	// Decls는 manifest의 조작 선언이다. 이름은 구역 접두사(image-, network-, volume-)로 시작하고 Actions와 같아야 한다.
	Decls []api.ActionDecl
	// New는 구역의 상태(캐시)를 만들고 구현을 돌려준다. NewPoll이 애드온을 만들 때마다 한 번 부른다.
	New func(env sectionEnv) sectionImpl
}

// sectionEnv는 구역 구현이 쓰는 애드온 공통 값이다.
type sectionEnv struct {
	// Poll은 OMV 백그라운드 작업(Exec.isRunning·getOutput)을 묻는 주기다.
	Poll time.Duration
	// InvalidateAll은 maru의 모든 목록 캐시(프로젝트, 컨테이너, 통계, 모든 구역)를 비운다. 다른 구역의 목록까지 바꾸는
	// 조작(네트워크 연결, 볼륨 삭제 등)이 끝난 뒤 부른다. OMV의 캐시는 clearOMVCache로 따로 비운다.
	InvalidateAll func()
}

// sectionImpl은 구역 하나의 구현이다.
type sectionImpl struct {
	// Fetch는 GET ?view=<View>의 응답이다.
	Fetch func(ctx context.Context, req addons.Request) (any, error)
	// Actions는 Decls의 조작 구현이다.
	Actions map[string]addons.Action
	// Invalidate는 이 구역의 maru 쪽 목록 캐시를 비운다(새로 고침, 다른 조작 뒤). 없으면 nil이다.
	Invalidate func()
}

// sections는 구역 표다. 순서는 manifest 목록의 순서다.
var sections = []section{imagesSection, networksSection, volumesSection}

// pruneUnusedTarget은 network-prune·volume-prune이 받는 단 하나의 대상이다. 서버의 조작 잠금 키는 애드온 id와 대상이므로,
// 빈 대상을 쓰는 조작(compose 명령, 새 프로젝트, 전역 환경 변수 저장, 새로 고침 등)이 몇 분 걸리는 정리와 잠금을 함께
// 쓰지 않게 따로 둔다(image-prune의 dangling·all과 같다). docker 이름·이미지 참조는 콜론으로 시작할 수 없으므로 같은 이름의
// 볼륨·네트워크·컨테이너 조작과 키가 겹치지 않는다. 두 정리는 같은 키라 동시에 부르면 뒤쪽이 409다.
const pruneUnusedTarget = ":unused"

// withSectionMethods는 base 뒤에 모든 구역의 RPC 메서드를 이어 붙인다(manifest). 여러 구역이 같은 메서드(Compose.doPrune 등)를
// 선언하거나 base에 이미 있는 메서드를 선언해도 한 번만 넣는다.
func withSectionMethods(base []string, pick func(section) []string) []string {
	out := slices.Clone(base)
	for _, s := range sections {
		for _, m := range pick(s) {
			if !slices.Contains(out, m) {
				out = append(out, m)
			}
		}
	}
	return out
}

// sectionDecls는 모든 구역의 조작 선언이다(manifest).
func sectionDecls() []api.ActionDecl {
	var out []api.ActionDecl
	for _, s := range sections {
		out = append(out, s.Decls...)
	}
	return out
}

// sectionSet은 애드온 하나에서 만든 구역 구현들이다.
type sectionSet struct {
	fetch      map[string]func(context.Context, addons.Request) (any, error)
	actions    map[string]addons.Action
	invalidate []func()
}

// newSections는 구역마다 New를 불러 구현을 모은다.
func newSections(env sectionEnv) sectionSet {
	set := sectionSet{
		fetch:   map[string]func(context.Context, addons.Request) (any, error){},
		actions: map[string]addons.Action{},
	}
	for _, s := range sections {
		if s.New == nil {
			continue
		}
		impl := s.New(env)
		if s.View != "" && impl.Fetch != nil {
			set.fetch[s.View] = impl.Fetch
		}
		for name, a := range impl.Actions {
			set.actions[name] = a
		}
		if impl.Invalidate != nil {
			set.invalidate = append(set.invalidate, impl.Invalidate)
		}
	}
	return set
}

// invalidateAll은 모든 구역의 maru 쪽 목록 캐시를 비운다.
func (s sectionSet) invalidateAll() {
	for _, f := range s.invalidate {
		f()
	}
}

// views는 목록 읽기가 있는 구역의 View 값이다(테스트).
func (s sectionSet) views() []string {
	out := make([]string, 0, len(s.fetch))
	for v := range s.fetch {
		out = append(out, v)
	}
	slices.Sort(out)
	return out
}
