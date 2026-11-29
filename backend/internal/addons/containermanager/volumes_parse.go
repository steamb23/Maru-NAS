package containermanager

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"maru/backend/internal/api"
)

// volumeRow는 Compose.getVolumes의 data 한 행이다(compose.inc 8.2). size는 docker system df가 잰 바이트 수이고 재지 못한
// 볼륨은 null, containers는 마운트한 컨테이너 이름을 ", "로 이은 문자열이다(정지된 컨테이너 포함).
type volumeRow struct {
	Name       string          `json:"name"`
	Size       json.RawMessage `json:"size"`
	Mountpoint string          `json:"mountpoint"`
	Driver     string          `json:"driver"`
	Containers flexStrings     `json:"containers"`
}

// ParseVolumes는 Compose.getVolumes 응답({total, data})을 읽는다. 볼륨은 이름 순서다.
func ParseVolumes(raw json.RawMessage) (api.ComposeVolumesResponse, error) {
	var list struct {
		Data []volumeRow `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return api.ComposeVolumesResponse{}, fmt.Errorf("compose volumes: %w", err)
	}
	res := api.ComposeVolumesResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Volumes:      make([]api.ComposeVolume, 0, len(list.Data)),
	}
	for _, r := range list.Data {
		name := strings.TrimSpace(r.Name)
		if name == "" {
			continue
		}
		v := api.ComposeVolume{
			Name:       name,
			Driver:     strings.TrimSpace(r.Driver),
			Mountpoint: strings.TrimSpace(r.Mountpoint),
			Size:       volumeSize(r.Size),
			Containers: []string{},
			Anonymous:  anonymousPattern.MatchString(name),
		}
		for _, c := range r.Containers {
			if c = strings.TrimPrefix(c, "/"); c != "" && !slices.Contains(v.Containers, c) {
				v.Containers = append(v.Containers, c)
			}
		}
		res.Volumes = append(res.Volumes, v)
	}
	slices.SortFunc(res.Volumes, func(a, b api.ComposeVolume) int { return strings.Compare(a.Name, b.Name) })
	return res, nil
}

// volumeSize는 size 칸이다. null이거나 숫자가 아니면(재지 못함) nil이다.
func volumeSize(raw json.RawMessage) *int64 {
	s := strings.Trim(strings.TrimSpace(string(raw)), `"`)
	if s == "" || s == "null" {
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f < 0 {
		return nil
	}
	n := int64(f)
	return &n
}

// passwordMask는 가린 비밀번호 자리에 넣는 값이다.
const passwordMask = "******"

// passwordOption은 글(JSON 원문, docker 출력) 안 마운트 옵션의 비밀번호다(CIFS의 password=, password2=, pass=). 값은
// 쉼표, 큰따옴표, 줄바꿈 앞에서 끝난다. 쉼표 두 개(,,)는 커널 cifs가 비밀번호 안의 쉼표로 읽으므로 값으로 본다. JSON 문자열
// 안의 이스케이프(\")는 한 글자로 보고 건너뛴다(원문에서 값이 따옴표 뒤로 새지 않게).
var passwordOption = regexp.MustCompile(`(?i)(\bpass(?:word2?)?=)(?:[^,"\\\n]|\\.|,,)*`)

// passwordField는 JSON 원문에서 이름이 비밀번호인 칸("password": "…")의 값이다. 값은 이스케이프하지 않은 큰따옴표 앞에서
// 끝난다(드라이버 플러그인의 옵션 등).
var passwordField = regexp.MustCompile(`(?i)("` + secretKey + `"\s*:\s*")(?:[^"\\]|\\.)*`)

// passwordValue는 디코드한 옵션 값 안의 비밀번호다. 디코드한 값에서는 따옴표·역슬래시·줄바꿈도 값의 글자이므로 값은 쉼표
// 하나 앞에서만 끝난다(쉼표 두 개는 값이다).
var passwordValue = regexp.MustCompile(`(?i)(\bpass(?:word2?)?=)(?:[^,]|,,)*`)

// secretKey는 값 전체를 가릴 옵션·라벨 이름이다(password, pass, passwd, password2와 sftp-pass 같은 꼴).
const secretKey = `(?:[^"\\]*[-_.])?pass(?:word2?|wd)?`

var secretKeyPattern = regexp.MustCompile(`(?i)^` + secretKey + `$`)

// maskPasswords는 글 s의 비밀번호 값을 가린다. 상세 정보의 원문과 만들기 실패 출력에 쓴다.
func maskPasswords(s string) string {
	s = passwordOption.ReplaceAllString(s, "${1}"+passwordMask)
	return passwordField.ReplaceAllString(s, "${1}"+passwordMask)
}

// maskOption은 디코드한 옵션·라벨 하나의 값을 가린다. 이름이 비밀번호면 값 전체, 아니면 값 안의 password= 값이다.
func maskOption(name, value string) string {
	if secretKeyPattern.MatchString(name) {
		return passwordMask
	}
	return passwordValue.ReplaceAllString(value, "${1}"+passwordMask)
}

// volumeInspectDoc은 docker volume inspect 출력의 한 항목이다.
type volumeInspectDoc struct {
	CreatedAt  string            `json:"CreatedAt"`
	Driver     string            `json:"Driver"`
	Labels     map[string]string `json:"Labels"`
	Mountpoint string            `json:"Mountpoint"`
	Name       string            `json:"Name"`
	Options    map[string]string `json:"Options"`
	Scope      string            `json:"Scope"`
}

// ParseVolumeInspect는 docker volume inspect 출력(항목 하나의 JSON 배열)을 읽는다. 원문, 옵션, 라벨의 비밀번호는 가린다.
// 읽지 못하면(잘렸거나 모르는 모양) 원문만 준다.
func ParseVolumeInspect(text string, cut bool) api.ComposeVolumeDetail {
	res := api.ComposeVolumeDetail{
		Raw:     maskPasswords(cleanText(strings.TrimRight(text, "\n")+"\n", 0)),
		Options: []api.ComposeKeyValue{},
		Labels:  []api.ComposeKeyValue{},
	}
	if cut {
		return res
	}
	var docs []volumeInspectDoc
	if err := json.Unmarshal(bytes.TrimSpace([]byte(inspectJSON(text))), &docs); err != nil || len(docs) == 0 {
		return res
	}
	d := docs[0]
	res.Parsed = true
	res.Name = d.Name
	res.Driver = d.Driver
	res.Mountpoint = d.Mountpoint
	res.Scope = d.Scope
	res.Created = inspectTime(d.CreatedAt)
	res.Options = keyValues(d.Options)
	res.Labels = keyValues(d.Labels)
	return res
}

// keyValues는 맵을 이름 순서의 목록으로 바꾸고 값의 비밀번호를 가린다(maskOption).
func keyValues(m map[string]string) []api.ComposeKeyValue {
	out := make([]api.ComposeKeyValue, 0, len(m))
	for k, v := range m {
		out = append(out, api.ComposeKeyValue{Name: k, Value: maskOption(k, v)})
	}
	slices.SortFunc(out, func(a, b api.ComposeKeyValue) int { return strings.Compare(a.Name, b.Name) })
	return out
}
