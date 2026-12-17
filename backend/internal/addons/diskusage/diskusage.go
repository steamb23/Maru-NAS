// Package diskusage는 디스크 용량 분석 애드온의 선언이다. 기능은 파일 탐색기처럼 자체 API(/api/disk-usage/*,
// internal/server/diskusage.go)와 internal/diskusage가 하고, 여기에는 앱 등록과 필요한 도구만 둔다. 설계는
// .claude/docs/disk-usage.md.
package diskusage

import (
	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// ID는 디스크 용량 분석 애드온의 id다. 스캔 결과 알림(internal/diskusage)이 이 앱을 연다.
const ID = "disk-usage"

// Tool은 manifest가 요구하는 외부 실행 파일 이름이다(addons.knownTools).
const Tool = "ncdu"

// Manifest는 디스크 용량 분석의 선언이다. 전체 스캔(도우미 root 연산 disk.scan)은 애드온 조작이 아니라 자체 API가 부르므로
// root에 밝히지 않는다(root는 조작의 rootCaller가 보는 목록이다). 일반 사용자도 자기 홈과 공유 폴더를 분석한다.
var Manifest = api.Manifest{
	ID:    ID,
	Title: "apps.diskUsage",
	Icon:  "maru-disk-usage",
	Views: api.AddonViews{
		// 크기는 브라우저 실측으로 정한다. 내용을 바꾸면 다시 잰다.
		Window: &api.WindowView{
			DefaultSize: api.Size{Width: 1180, Height: 720},
			MinSize:     &api.Size{Width: 420, Height: 380},
		},
	},
	Requires: api.Requirements{Tools: []string{Tool}},
}

type provider struct{}

func (provider) Name() string               { return Tool }
func (provider) Requires() api.Requirements { return api.Requirements{Tools: []string{Tool}} }

// New는 디스크 용량 분석 애드온이다.
func New() addons.Addon {
	return addons.Addon{Manifest: Manifest, Providers: []addons.Provider{provider{}}}
}
