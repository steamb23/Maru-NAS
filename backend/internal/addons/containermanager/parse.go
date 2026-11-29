package containermanager

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"maru/backend/internal/api"
)

// fileRow는 Compose.getFileList의 data 한 행이다(compose.inc). 본문(body, env, override)은 OMV가 빼고 준다.
//
// image·svcname·uptime은 선택 컨테이너를 뺀 컨테이너마다 한 줄씩 "<br/>"로 이은 값이고 같은 순서다. ports는 컨테이너마다
// 연 포트 수만큼 줄이 있어 다른 목록과 순서가 맞지 않는다. TCP 포트 줄은 워크벤치가 그리는 링크(<a href=…>)로 감싸여 있다.
// status는 실행 중·멈춤·내려감이 있으면 "UP", "STOPPED", "DOWN"을 쉼표로 이은 값이다. filedate는 compose 파일의
// 수정 시각(유닉스 초, 파일이 없으면 0)이다.
type fileRow struct {
	UUID        string  `json:"uuid"`
	Name        string  `json:"name"`
	Description string  `json:"description"`
	Status      string  `json:"status"`
	FileDate    flexInt `json:"filedate"`
	Build       bool    `json:"build"`
	Image       string  `json:"image"`
	Ports       string  `json:"ports"`
	SvcName     string  `json:"svcname"`
	Uptime      string  `json:"uptime"`
}

// flexInt는 숫자나 숫자 문자열로 오는 정수다. 읽지 못하면 0이다.
type flexInt int64

func (f *flexInt) UnmarshalJSON(b []byte) error {
	s := string(bytes.Trim(b, `"`))
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		*f = 0
		return nil
	}
	*f = flexInt(n)
	return nil
}

// ParseFileList는 Compose.getFileList 응답({total, data})을 읽는다. 프로젝트는 이름 순서다.
func ParseFileList(raw json.RawMessage) (api.ComposeProjectsResponse, error) {
	var list struct {
		Data []fileRow `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return api.ComposeProjectsResponse{}, fmt.Errorf("compose file list: %w", err)
	}
	res := api.ComposeProjectsResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Configured:   true,
		Projects:     make([]api.ComposeProject, 0, len(list.Data)),
	}
	for _, r := range list.Data {
		if res.LinkHost == "" {
			res.LinkHost = linkHost(r.Ports)
		}
		p := api.ComposeProject{
			UUID:        r.UUID,
			Name:        r.Name,
			Description: r.Description,
			States:      parseStates(r.Status),
			Containers:  parseContainers(r.SvcName, r.Image, r.Uptime),
			Ports:       ParsePorts(r.Ports),
			Build:       r.Build,
		}
		if r.FileDate > 0 {
			p.FileDate = time.Unix(int64(r.FileDate), 0).UTC().Format(time.RFC3339)
		}
		res.Projects = append(res.Projects, p)
	}
	slices.SortFunc(res.Projects, func(a, b api.ComposeProject) int {
		if c := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	return res, nil
}

// parseStates는 status("UP,STOPPED,DOWN")를 상태 목록으로 바꾼다. 모르는 값은 버린다.
func parseStates(status string) []string {
	out := []string{}
	for _, s := range strings.Split(status, ",") {
		switch strings.TrimSpace(s) {
		case "UP":
			out = append(out, "up")
		case "STOPPED":
			out = append(out, "stopped")
		case "DOWN":
			out = append(out, "down")
		}
	}
	return out
}

// splitLines는 "<br/>"로 이은 값을 나눈다. 빈 값은 빈 목록이다.
func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(s, "<br/>")
}

// parseContainers는 컨테이너마다 한 줄인 서비스 이름·이미지·상태 문구를 묶는다. 줄 수가 다르면 없는 칸은 비운다.
func parseContainers(svc, image, uptime string) []api.ComposeContainer {
	s, i, u := splitLines(svc), splitLines(image), splitLines(uptime)
	n := max(len(s), len(i), len(u))
	at := func(list []string, k int) string {
		if k < len(list) {
			return strings.TrimSpace(list[k])
		}
		return ""
	}
	out := make([]api.ComposeContainer, 0, n)
	for k := range n {
		out = append(out, api.ComposeContainer{Service: at(s, k), Image: at(i, k), Status: at(u, k)})
	}
	return out
}

var (
	// tagPattern은 포트 줄을 감싼 HTML 태그다(워크벤치의 링크). 주소는 maru가 브라우저 기준으로 다시 만든다.
	tagPattern = regexp.MustCompile(`<[^>]*>`)
	// portPattern은 태그를 뺀 포트 줄이다(compose.inc의 getPort): [게시 포트->]대상 포트/프로토콜[ [주소]].
	portPattern = regexp.MustCompile(`^(?:([0-9]+)->)?([0-9]+)/([a-z]+)(?: \[([^\]]*)\])?$`)
)

var (
	// hrefPattern은 워크벤치 포트 링크의 호스트다(compose.inc의 getPort: http://<호스트>:<포트>).
	hrefPattern = regexp.MustCompile(`<a href="http://([^"/]+):[0-9]+"`)
	// hostPattern은 링크 호스트로 받는 값이다(호스트 이름·IPv4, 또는 대괄호로 감싼 IPv6).
	hostPattern = regexp.MustCompile(`^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]{2,45}\])$`)
)

// linkHost는 ports 값의 첫 링크에서 호스트를 읽는다. 형식에 맞지 않으면 빈 문자열이다.
func linkHost(ports string) string {
	m := hrefPattern.FindStringSubmatch(ports)
	if m == nil || !hostPattern.MatchString(m[1]) {
		return ""
	}
	return m[1]
}

// ParsePorts는 getFileList의 ports 값을 읽는다. 같은 포트·프로토콜을 여러 주소(IPv4, IPv6)에 연 줄은 한 항목으로 묶고,
// 읽을 수 없는 줄은 버린다. 순서는 처음 나온 순서다.
func ParsePorts(s string) []api.ComposePort {
	out := []api.ComposePort{}
	for _, line := range splitLines(s) {
		m := portPattern.FindStringSubmatch(strings.TrimSpace(tagPattern.ReplaceAllString(line, "")))
		if m == nil {
			continue
		}
		published, _ := strconv.Atoi(m[1])
		target, err := strconv.Atoi(m[2])
		if err != nil {
			continue
		}
		i := slices.IndexFunc(out, func(p api.ComposePort) bool {
			return p.Published == published && p.Target == target && p.Protocol == m[3]
		})
		if i < 0 {
			out = append(out, api.ComposePort{Published: published, Target: target, Protocol: m[3], Addresses: []string{}})
			i = len(out) - 1
		}
		if addr := strings.TrimSpace(m[4]); addr != "" && !slices.Contains(out[i].Addresses, addr) {
			out[i].Addresses = append(out[i].Addresses, addr)
		}
	}
	return out
}
