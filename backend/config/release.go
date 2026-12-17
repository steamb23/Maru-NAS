package config

import (
	"cmp"
	"fmt"
	"regexp"
	"strconv"
)

// ReleaseStage는 버전의 단계다. 값이 클수록 나중 단계라서 그대로 비교한다: alpha < beta < rc < 정식.
// 정식이 0이므로 접미사를 정하지 않은 ReleaseVersion은 정식 버전이다.
type ReleaseStage int

// 지금은 alpha와 정식만 쓴다. beta와 rc는 시험해 줄 사용자가 생겨 단계를 나눌 때 쓰려고 읽고 비교만 할 수 있게 둔다
// (CLAUDE.md의 "버전").
const (
	StageAlpha ReleaseStage = iota - 3
	StageBeta
	StageRC
	StageFinal
)

var stageNames = map[ReleaseStage]string{StageAlpha: "alpha", StageBeta: "beta", StageRC: "rc"}

// ReleaseVersion은 마루 NAS 버전이다. X.Y.Z(정식) 또는 X.Y.Z-<alpha|beta|rc>.N 꼴이다.
type ReleaseVersion struct {
	Major, Minor, Patch int
	Stage               ReleaseStage
	// N은 단계 안의 차례다(1부터). 정식 버전은 0이다.
	N int
}

// SemVer 2.0.0의 부분집합이다. 앞자리 0, v 접두사, 빌드 메타데이터(+), 차례 없는 접미사(-alpha)는 받지 않는다.
// 차례를 점으로 나누므로(-alpha.10) 다른 SemVer 도구와 git의 버전 정렬도 수로 비교한다.
var releaseVersionRE = regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.([1-9]\d*))?$`)

// ParseReleaseVersion은 마루 NAS 버전을 읽는다. 정한 꼴이 아니면 false다.
func ParseReleaseVersion(s string) (ReleaseVersion, bool) {
	m := releaseVersionRE.FindStringSubmatch(s)
	if m == nil {
		return ReleaseVersion{}, false
	}
	var v ReleaseVersion
	for stage, name := range stageNames {
		if m[4] == name {
			v.Stage = stage
		}
	}
	for i, dst := range map[int]*int{1: &v.Major, 2: &v.Minor, 3: &v.Patch, 5: &v.N} {
		if m[i] == "" {
			continue
		}
		n, err := strconv.Atoi(m[i])
		if err != nil {
			return ReleaseVersion{}, false
		}
		*dst = n
	}
	return v, true
}

// Compare는 v가 w보다 낮으면 음수, 같으면 0, 높으면 양수다. 0.11.0-alpha.1 < 0.11.0-alpha.2 < 0.11.0-beta.1 <
// 0.11.0-rc.1 < 0.11.0이다.
func (v ReleaseVersion) Compare(w ReleaseVersion) int {
	return cmp.Or(
		cmp.Compare(v.Major, w.Major),
		cmp.Compare(v.Minor, w.Minor),
		cmp.Compare(v.Patch, w.Patch),
		cmp.Compare(v.Stage, w.Stage),
		cmp.Compare(v.N, w.N),
	)
}

func (v ReleaseVersion) String() string {
	s := fmt.Sprintf("%d.%d.%d", v.Major, v.Minor, v.Patch)
	if v.Stage == StageFinal {
		return s
	}
	return fmt.Sprintf("%s-%s.%d", s, stageNames[v.Stage], v.N)
}
