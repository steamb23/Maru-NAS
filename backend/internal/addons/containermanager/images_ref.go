package containermanager

import (
	"regexp"
	"strings"
)

// 이미지 참조와 id의 형식. Compose.doDockerImageCmd는 id를 쉼표와 "<br/>"로 나눈 뒤 하나씩 escapeshellarg로 감싸 docker
// image 명령에 넣는다. 이스케이프는 OMV가 하지만, 나뉘어 다른 이미지가 되거나 '-'로 시작해 옵션으로 읽히는 값은 maru가
// 형식 검사로 먼저 막는다. 형식은 docker의 참조 문법(distribution/reference)을 따른다. IPv6 주소 레지스트리는 받지 않는다.

const (
	// refAlnum·refSep·refPath는 저장소 경로 한 칸이다(소문자, 숫자, '.', '_', '__', '-' 묶음).
	refAlnum = `[a-z0-9]+`
	refSep   = `(?:[._]|__|-+)`
	refPath  = refAlnum + `(?:` + refSep + refAlnum + `)*`
	// refDomain은 레지스트리 호스트[:포트]다.
	refDomainPart = `(?:[a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]*[a-zA-Z0-9])`
	refDomain     = refDomainPart + `(?:\.` + refDomainPart + `)*(?::[0-9]+)?`
	refTag        = `[\w][\w.-]{0,127}`
	refDigest     = `[A-Za-z][A-Za-z0-9]*(?:[-_+.][A-Za-z][A-Za-z0-9]*)*:[0-9a-fA-F]{32,}`

	// maxRefName은 저장소 이름(레지스트리 포함)의 최대 길이다(docker와 같다).
	maxRefName = 255
)

// referencePattern은 이미지 참조다. 묶음은 1 저장소 이름, 2 경로(레지스트리 뺀), 3 태그, 4 digest다.
var referencePattern = regexp.MustCompile(`^((?:` + refDomain + `/)?(` + refPath + `(?:/` + refPath + `)*))(?::(` + refTag + `))?(?:@(` + refDigest + `))?$`)

// imageIDPattern은 이미지 id(전체 또는 앞 12자리 이상, sha256: 붙음 또는 없음)다.
var imageIDPattern = regexp.MustCompile(`^(?:sha256:)?[0-9a-f]{12,64}$`)

// imageRef는 형식을 검사한 이미지 참조다.
type imageRef struct {
	Name, Tag, Digest string
}

// parseReference는 이미지 참조(저장소[:태그][@digest])를 읽는다. 형식에 맞지 않으면 false다.
func parseReference(s string) (imageRef, bool) {
	m := referencePattern.FindStringSubmatch(s)
	if m == nil || len(m[1]) > maxRefName {
		return imageRef{}, false
	}
	return imageRef{Name: m[1], Tag: m[3], Digest: m[4]}, true
}

// validReference는 s가 받을 수 있는 이미지 참조인지다.
func validReference(s string) bool {
	_, ok := parseReference(s)
	return ok
}

// validImageID는 s가 이미지 id 형식인지다.
func validImageID(s string) bool { return imageIDPattern.MatchString(s) }

// sameImageID는 목록의 id(sha256:<64자리>)가 브라우저가 보낸 id(전체 또는 앞부분)와 같은지다. want는 validImageID를
// 통과한 값이다.
func sameImageID(id, want string) bool {
	id = strings.TrimPrefix(id, "sha256:")
	want = strings.TrimPrefix(want, "sha256:")
	return want != "" && strings.HasPrefix(id, want)
}
