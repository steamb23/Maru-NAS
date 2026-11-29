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

// passwordOption은 마운트 옵션의 비밀번호다(CIFS의 password=, pass=). 값은 쉼표, 큰따옴표, 줄바꿈 앞에서 끝난다. JSON
// 문자열 안의 이스케이프(\")는 한 글자로 보고 건너뛴다(원문에서 값이 따옴표 뒤로 새지 않게).
var passwordOption = regexp.MustCompile(`(?i)(\bpass(?:word)?=)(?:[^,"\\\n]|\\.)*`)

// maskPasswords는 s의 마운트 옵션 비밀번호 값을 가린다. 상세 정보(원문 포함)와 만들기 실패 출력에 쓴다.
func maskPasswords(s string) string {
	return passwordOption.ReplaceAllString(s, "${1}"+passwordMask)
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

// ParseVolumeInspect는 docker volume inspect 출력(항목 하나의 JSON 배열)을 읽는다. 원문과 옵션의 비밀번호는 가린다.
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
	res.Options = keyValues(d.Options, maskPasswords)
	res.Labels = keyValues(d.Labels, nil)
	return res
}

// keyValues는 맵을 이름 순서의 목록으로 바꾼다. value가 있으면 값마다 적용한다.
func keyValues(m map[string]string, value func(string) string) []api.ComposeKeyValue {
	out := make([]api.ComposeKeyValue, 0, len(m))
	for k, v := range m {
		if value != nil {
			v = value(v)
		}
		out = append(out, api.ComposeKeyValue{Name: k, Value: v})
	}
	slices.SortFunc(out, func(a, b api.ComposeKeyValue) int { return strings.Compare(a.Name, b.Name) })
	return out
}
