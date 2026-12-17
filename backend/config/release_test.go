package config

import "testing"

func TestParseReleaseVersion(t *testing.T) {
	for s, want := range map[string]ReleaseVersion{
		"0.10.0":          {Minor: 10},
		"1.2.3":           {Major: 1, Minor: 2, Patch: 3},
		"0.11.0-alpha.1":  {Minor: 11, Stage: StageAlpha, N: 1},
		"0.11.0-alpha.12": {Minor: 11, Stage: StageAlpha, N: 12},
		"0.11.0-beta.2":   {Minor: 11, Stage: StageBeta, N: 2},
		"1.0.0-rc.3":      {Major: 1, Stage: StageRC, N: 3},
	} {
		got, ok := ParseReleaseVersion(s)
		if !ok || got != want {
			t.Errorf("ParseReleaseVersion(%q) = %+v %v", s, got, ok)
		}
		if got.String() != s {
			t.Errorf("String() = %q, want %q", got.String(), s)
		}
	}
	for _, s := range []string{
		"", "1.2", "1.2.3.4", "1.2.x", "v0.11.0", "01.2.3", "+1.2.3", "1.2.3+build", "0.11.0\n",
		"0.11.0-", "0.11.0-alpha", "0.11.0-alpha1", "0.11.0-alpha.0", "0.11.0-alpha.01", "0.11.0-alpha.1.2", "0.11.0-alpha.x",
		"0.11.0-Alpha.1", "0.11.0-dev.1", "0.11.0-alpha.99999999999999999999", "99999999999999999999.0.0",
	} {
		if v, ok := ParseReleaseVersion(s); ok {
			t.Errorf("ParseReleaseVersion(%q) accepted: %+v", s, v)
		}
	}
}

// 낮은 것부터 늘어놓은 모든 쌍의 순서가 맞아야 한다. 차례와 번호는 글자가 아니라 수로 비교한다.
func TestReleaseVersionOrder(t *testing.T) {
	order := []string{
		"0.9.9", "0.10.0", "0.10.1",
		"0.11.0-alpha.1", "0.11.0-alpha.2", "0.11.0-alpha.10", "0.11.0-beta.1", "0.11.0-beta.2", "0.11.0-rc.1", "0.11.0",
		"0.11.1-alpha.1", "0.11.1", "0.12.0-alpha.1", "1.0.0-rc.1", "1.0.0",
	}
	sign := func(n int) int { return min(1, max(-1, n)) }
	for i, a := range order {
		for j, b := range order {
			va, okA := ParseReleaseVersion(a)
			vb, okB := ParseReleaseVersion(b)
			if !okA || !okB {
				t.Fatalf("cannot parse %q %q", a, b)
			}
			if got := va.Compare(vb); sign(got) != sign(i-j) {
				t.Errorf("%s.Compare(%s) = %d", a, b, got)
			}
		}
	}
}

// 설치 기록과 업그레이드 계획이 비교할 수 있게 Version은 정한 꼴이어야 한다.
func TestVersionConstantParses(t *testing.T) {
	if v, ok := ParseReleaseVersion(Version); !ok || v.String() != Version {
		t.Errorf("Version %q is not X.Y.Z or X.Y.Z-<alpha|beta|rc>.N", Version)
	}
}
