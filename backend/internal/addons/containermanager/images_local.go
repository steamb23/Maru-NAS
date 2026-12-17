package containermanager

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 로컬 이미지 목록(image-list-local). Compose.getImages는 이미지마다 레지스트리를 확인한 뒤에야 목록을 주므로(images_list.go)
// 화면은 이 조작으로 docker의 이미지 목록부터 받아 보이고, 업데이트 여부는 그 뒤의 목록 요청(Compose.getImagesBg)이 끝나면 채운다.
//
//   - Compose.doContainerCommand로 docker image ls와, 컨테이너가 쓰는 이미지(docker container ls | docker inspect)를 실행한다.
//     명령은 compose 플러그인의 getImages와 같은 고정값이고 브라우저 값은 들어가지 않는다. 이 메서드는 셸 명령을 만들므로
//     쓰기로 선언되어 목록 요청(Fetch)이 아니라 조작으로만 부를 수 있다. 부를 때마다 OMV의 컨테이너 목록 캐시만 지운다(이미지
//     캐시는 그대로라 레지스트리 확인 결과가 남는다)
//   - 행은 getImages와 같은 방식으로 묶고 크기도 OMV처럼 환산한다(buildImages, omvBytes). 어느 쪽 목록이든 같은 값이 보인다
//   - 받은 목록은 imageList에 둔다. 삭제·상세 정보의 대상도 그 목록에서 찾는다
//   - docker가 명령을 거절하거나(정지됨) 출력을 읽지 못하면(Podman) 오류 대신 지금 목록을 주고, 목록 요청이 예전처럼 목록과
//     업데이트 여부를 함께 받는다

const (
	// localImagesArgs는 docker image의 인자다. 형식은 셸의 중괄호 확장을 막으려고 큰따옴표로 감싼다.
	localImagesArgs = `ls --all --digests --no-trunc --format "{{json .}}"`
	// imageUsersArgs는 docker container의 인자다. 컨테이너마다 "이미지 id 프로젝트" 한 줄이다. 컨테이너가 없어도 실패하지 않는다.
	imageUsersArgs = `ls --all --no-trunc --quiet | xargs --no-run-if-empty docker inspect --format '{{.Image}} {{index .Config.Labels "com.docker.compose.project"}}'`
	// localImagesTTL은 로컬 목록을 세션 사이에 함께 쓰는 시간이다.
	localImagesTTL = 2 * time.Second
	// localImagesTimeout은 로컬 목록 한 번을 기다리는 시간이다.
	localImagesTimeout = 30 * time.Second
)

// errLocalImages는 docker 출력을 로컬 목록으로 읽지 못했다는 뜻이다.
var errLocalImages = errors.New("unexpected docker image list output")

// listLocalImages는 image-list-local 조작이다. 결과는 목록 요청과 같은 응답이다.
func listLocalImages(list *imageList, poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if req.Target != "" {
			return nil, addons.ErrInvalidTarget
		}
		return list.Local(ctx, req.RPC, poll)
	}
}

// Local은 로컬 목록을 새로 받고 지금 목록을 준다. 업데이트 여부는 이미 확인한 것만 채운다.
func (l *imageList) Local(ctx context.Context, rpc addons.RPCCaller, poll time.Duration) (api.ComposeImagesResponse, error) {
	_, err := l.reads.Get(ctx, false, func(ctx context.Context) (struct{}, error) {
		l.mu.Lock()
		gen := l.gen
		l.mu.Unlock()
		images, err := readLocalImages(ctx, rpc, poll)
		if err != nil {
			if !omvRefused(err) && !errors.Is(err, errLocalImages) {
				return struct{}{}, err
			}
			l.dropLocal(err)
			return struct{}{}, nil
		}
		l.setLocal(images, gen)
		return struct{}{}, nil
	})
	if err != nil {
		return api.ComposeImagesResponse{}, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.response(), nil
}

// setLocal은 로컬 목록을 지금 목록으로 둔다. 받는 동안 조작이 있었으면 이미 있는 목록을 낡은 것으로 바꾸지 않는다.
func (l *imageList) setLocal(images []api.ComposeImage, gen uint64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.localFailed = false
	if l.ok && gen != l.gen {
		return
	}
	l.images, l.ok, l.local, l.stopped = images, true, true, false
}

// dropLocal은 로컬 목록을 받을 수 없을 때 목록 요청이 예전처럼 OMV의 목록을 받게 한다. 그동안 로컬 목록을 쓰고 있었으면(docker가
// 정지됨) 낡은 목록이 되므로 바로 다시 받게 한다. 화면이 주기적으로 부르므로 로그는 처음 한 번만 남긴다.
func (l *imageList) dropLocal(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.local {
		// 다시 받을 때까지 보일 목록에 이미 확인한 결과를 남긴다.
		for i, im := range l.images {
			if update, ok := l.checked(im); ok {
				l.images[i].Update = update
			}
		}
		l.local, l.stale = false, true
	}
	if !l.localFailed {
		l.localFailed = true
		log.Printf("container-manager: local image list unavailable, using the OMV image list: %v", err)
	}
}

// readLocalImages는 docker의 이미지 목록과 컨테이너가 쓰는 이미지를 함께 읽는다.
func readLocalImages(ctx context.Context, rpc addons.RPCCaller, poll time.Duration) ([]api.ComposeImage, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		text string
		err  error
	}
	users := make(chan result, 1)
	go func() {
		text, err := dockerText(ctx, rpc, poll, "container", imageUsersArgs)
		users <- result{text, err}
	}()
	text, err := dockerText(ctx, rpc, poll, "image", localImagesArgs)
	if err != nil {
		return nil, err
	}
	u := <-users
	if u.err != nil {
		return nil, u.err
	}
	return ParseLocalImages(text, u.text)
}

// dockerText는 Compose.doContainerCommand로 고정된 docker 명령을 실행하고 출력을 끝까지 읽는다.
func dockerText(ctx context.Context, rpc addons.RPCCaller, poll time.Duration, command, args string) (string, error) {
	var filename string
	params := map[string]string{"command": command, "command2": args, "id": ""}
	if err := addons.CallInto(ctx, rpc, "Compose", "doContainerCommand", params, &filename); err != nil {
		return "", err
	}
	text, cut, err := addons.ReadBg(ctx, rpc, filename, poll, imagesLimit)
	if err != nil {
		return "", err
	}
	if cut {
		return "", fmt.Errorf("%w: exceeds %d bytes", errLocalImages, imagesLimit)
	}
	return text, nil
}

// localImageRow는 docker image ls --format "{{json .}}"의 한 줄이다.
type localImageRow struct {
	ID         string `json:"ID"`
	Repository string `json:"Repository"`
	Tag        string `json:"Tag"`
	Digest     string `json:"Digest"`
	CreatedAt  string `json:"CreatedAt"`
	Size       string `json:"Size"`
}

// fullImageID는 --no-trunc로 받은 docker 이미지 id다. Podman은 sha256: 없이 주므로 다른 형식으로 본다(사용 여부를 맞출 수 없다).
var fullImageID = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// imageUserPattern은 imageUsersArgs 출력의 한 줄이다(이미지 id, 있으면 compose 프로젝트).
var imageUserPattern = regexp.MustCompile(`^(sha256:[0-9a-f]{64})(?:\s+(\S+))?\s*$`)

// ParseLocalImages는 docker image ls 출력(줄마다 JSON)과 컨테이너가 쓰는 이미지 목록을 읽는다. 업데이트 여부는 모두 na다. compose
// 설정의 "명령 보이기"를 켜면 OMV가 출력 앞에 명령줄을 붙이고 docker의 경고도 섞일 수 있으므로 JSON이 아닌 줄은 버린다. JSON
// 줄을 읽지 못하면 다른 형식(Podman)으로 보고 errLocalImages를 준다.
func ParseLocalImages(images, users string) ([]api.ComposeImage, error) {
	used := map[string][]string{}
	for _, line := range strings.Split(users, "\n") {
		m := imageUserPattern.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		projects := used[m[1]]
		if m[2] != "" && !slices.Contains(projects, m[2]) {
			projects = append(projects, m[2])
		}
		used[m[1]] = projects
	}
	var rows []imageRow
	for _, line := range strings.Split(images, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "{") && !strings.HasPrefix(line, "[") {
			continue
		}
		var r localImageRow
		if err := json.Unmarshal([]byte(line), &r); err != nil || !fullImageID.MatchString(r.ID) || r.Repository == "" {
			return nil, errLocalImages
		}
		projects, inUse := used[r.ID]
		rows = append(rows, imageRow{
			ID: r.ID, Repo: r.Repository, Tag: r.Tag, Digest: r.Digest, CreateAt: flexText(r.CreatedAt),
			Size: flexBytes(omvBytes(r.Size)), InUse: flexBool(inUse), Projects: strings.Join(projects, ","),
		})
	}
	return buildImages(rows), nil
}

// imageCheck는 레지스트리 확인 결과 하나다. Digests는 확인한 때의 저장소 digest다. 이미지가 바뀌면(새로 받음) 그 결과를 쓰지
// 않는다.
type imageCheck struct {
	Digests []string
	Update  string
}

// checksOf는 OMV 목록에서 저장소:태그마다의 확인 결과를 모은다.
func checksOf(images []api.ComposeImage) map[string]imageCheck {
	out := make(map[string]imageCheck, len(images))
	for _, im := range images {
		if im.Ref != "" && len(im.Digests) > 0 {
			out[im.Ref] = imageCheck{Digests: im.Digests, Update: im.Update}
		}
	}
	return out
}

// checked는 이미지의 확인 결과다. ok가 false면 확인할 수 있는 이미지인데 결과가 없다. 태그나 digest가 없는 이미지는 레지스트리와
// 비교할 수 없으므로 na다. l.mu를 쥔 채로 부른다.
func (l *imageList) checked(im api.ComposeImage) (update string, ok bool) {
	if im.Ref == "" || len(im.Digests) == 0 {
		return "na", true
	}
	c, found := l.checks[im.Ref]
	if !found || len(c.Digests) != len(im.Digests) {
		return "", false
	}
	for _, d := range im.Digests {
		if !slices.Contains(c.Digests, d) {
			return "", false
		}
	}
	return c.Update, true
}

// needCheck는 로컬 목록을 쓰는 동안 레지스트리를 확인해야 하는지다. 확인한 지 TTL이 지났거나, 조작 뒤에 결과가 없는 이미지가 있을
// 때다. 조작이 없었는데 결과가 없는 이미지(대시보드 밖에서 받음)는 TTL까지 기다린다. OMV도 docker 목록을 캐시해 바로 물으면 예전
// digest를 줄 수 있으므로, 그때마다 확인하면 되풀이된다. l.mu를 쥔 채로 부른다.
func (l *imageList) needCheck() bool {
	if l.failed != nil && l.Now().Sub(l.failedAt) < l.RetryAfter {
		return false
	}
	expired := l.at.IsZero() || l.Now().Sub(l.at) >= l.TTL
	for _, im := range l.images {
		if im.Ref == "" || len(im.Digests) == 0 {
			continue
		}
		if expired {
			return true
		}
		if _, ok := l.checked(im); !ok && l.stale {
			return true
		}
	}
	return false
}

// withChecks는 로컬 목록에 확인 결과를 채운 새 목록이다. 결과가 없는 이미지는 확인하는 중이거나 곧 확인하면 checking, 마지막
// 확인이 실패했으면 failed, 아니면 na다. l.mu를 쥔 채로 부른다.
func (l *imageList) withChecks() []api.ComposeImage {
	missing := "na"
	switch {
	case l.inflight != nil || l.needCheck():
		missing = "checking"
	case l.failed != nil:
		missing = "failed"
	}
	out := slices.Clone(l.images)
	for i := range out {
		update, ok := l.checked(out[i])
		if !ok {
			update = missing
		}
		out[i].Update = update
	}
	return out
}
