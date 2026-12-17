package containermanager

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 이미지 목록. OMV Compose.getImages는 이미지마다 레지스트리에 최신 digest를 묻는다(regctl, 이미지마다 10초 제한, 결과는
// OMV 캐시에 둔다). 캐시가 비면(상태를 바꾸는 compose 조작, 새로 고침, 이미지 조작 뒤) 이미지 수 × 수 초가 걸릴 수 있어
// 요청 하나(브라우저 제한 시간, 조작 제한 시간) 안에 끝난다고 볼 수 없다. 그래서
//
//   - 목록은 Compose.getImagesBg(OMV 백그라운드 작업)로 받고, 요청과 떨어진 고루틴이 imageLoadTimeout까지 끝까지 읽는다.
//     받는 중인 작업은 하나뿐이고 모든 세션이 함께 기다린다(처음 요청한 세션으로 부른다). 받는 동안 조작이 있으면 그 결과는
//     버리고, 끝난 뒤의 다음 요청이 다시 받는다(조작이 이어져도 레지스트리 확인이 겹쳐 돌지 않게)
//   - 목록 요청(Fetch)은 받은 목록이 imageListTTL 안이면 바로 주고, 아니면 받기를 시작해 imageFetchWait까지만 기다린다.
//     그 안에 끝나지 않으면 그 전 목록(없으면 빈 목록)과 Loading을 준다. 화면은 받는 동안 짧게 다시 묻는다
//   - 기다린 받기가 조작 전에 시작한 것이면(결과를 버렸거나 낡은 목록으로 두었으면) 그 요청이 자기 세션으로 새 받기를
//     시작하고 Loading을 준다. 그러지 않으면 화면이 낡은 목록을 받는 중 표시 없이 오래 보인다
//   - 받기가 실패하면 목록이 없을 때만 오류다. 그 오류는 끝난 뒤 imageRetryAfter 동안 목록 요청(다른 세션 포함)에 주고 그동안은
//     새로 받지 않는다. 요청이 기다리지 않는 사이에 끝난 실패도 화면에 보이게 하고, 이어지는 실패가 레지스트리 확인을 쉬지
//     않고 되풀이하지 않게 하기 위해서다. 그 뒤의 요청, 새로 고침, 조작 뒤의 요청이 다시 받는다. 목록이 있으면 로그만 남기고
//     그 목록을 준다(다음 요청이 다시 받는다)
//   - 받은 목록이 비면 Docker(compose 플러그인이 Podman을 쓰면 Podman)가 도는지 본다(runtimeStopped). getImages는 Docker가
//     돌지 않아도 오류 없이 빈 목록을 준다. 그 목록은 imageStoppedTTL만 쓴다(Docker가 다시 돌면 곧 목록이 보이게)
//   - 로컬 목록(images_local.go)을 받아 두었으면 목록은 그것을 쓰고, 받기는 업데이트 여부만 채운다(checks). 이때 목록 요청은
//     받기를 기다리지 않고 바로 답하며, 받기는 확인한 지 TTL이 지났거나 조작 뒤에 결과가 없는 이미지가 있을 때만 시작한다.
//     로컬 목록을 받을 수 없으면 위의 방식 그대로다
//   - 조작 뒤의 Invalidate는 목록을 버리지 않고 오래된 것으로 표시한다(다음 요청이 다시 받는다). 지운 이미지는 조작이
//     목록에서 바로 뺀다(삭제, 모두 지우기)

const (
	// imageListTTL은 받은 목록을 그대로 쓰는 시간이다. 목록을 바꾸는 조작은 Invalidate하므로 길게 둔다.
	imageListTTL = 5 * time.Minute
	// imageStoppedTTL은 Docker가 돌지 않아 빈 목록을 받았을 때 그 목록을 쓰는 시간이다(다른 구역의 목록 캐시와 같다).
	imageStoppedTTL = cacheTTL
	// imageRetryAfter는 목록이 없을 때 실패한 받기의 오류를 목록 요청에 주는 시간이다. 화면은 실패한 뒤 10초 뒤에 다시
	// 묻는다(imagesData.ts의 RETRY_MS). 그 요청이 새로 받기를 시작하도록 그보다 짧게 둔다.
	imageRetryAfter = 8 * time.Second
	// imageFetchWait는 목록 요청이 받기를 기다리는 최대 시간이다(프론트의 요청 제한 시간보다 짧게).
	imageFetchWait = 5 * time.Second
	// imageLoadTimeout은 받기 하나의 제한 시간이다.
	imageLoadTimeout = 20 * time.Minute
	// imagesLimit은 목록 출력(JSON)의 상한이다.
	imagesLimit = 8 << 20
)

// imageList는 세션 사이에 함께 쓰는 이미지 목록이다.
type imageList struct {
	poll time.Duration
	// reads는 로컬 목록 읽기를 세션 사이에 함께 쓰게 한다. 결과는 images에 둔다.
	reads *addons.SharedCache[struct{}]
	// Now·TTL·StoppedTTL·Wait·RetryAfter는 테스트가 바꾼다.
	Now        func() time.Time
	TTL        time.Duration
	StoppedTTL time.Duration
	Wait       time.Duration
	RetryAfter time.Duration

	mu     sync.Mutex
	images []api.ComposeImage
	// at은 마지막 받기(레지스트리 확인)가 끝난 시각이다.
	at time.Time
	// ok는 images를 받았는지다. local이면 로컬 목록이라 업데이트 여부는 checks에서 채운다.
	ok    bool
	local bool
	// localFailed는 마지막 로컬 목록 읽기가 실패했는지다(로그를 한 번만 남기게).
	localFailed bool
	// checks는 저장소:태그 → 마지막 받기의 업데이트 확인 결과다.
	checks map[string]imageCheck
	// stopped는 받은 목록이 비었고 Docker가 돌지 않는다는 뜻이다. 그 목록은 StoppedTTL만 쓴다.
	stopped bool
	// stale이면 다음 요청이 다시 받는다(조작 뒤).
	stale bool
	// failed는 목록이 없거나 로컬 목록일 때 마지막 받기가 실패한 오류이고 failedAt은 그 시각이다. 목록이 없으면 RetryAfter 동안
	// 목록 요청에 준다.
	failed   error
	failedAt time.Time
	// gen은 Invalidate마다 올라간다. 그 전에 시작한 받기의 결과는 오래된 것이다.
	gen      uint64
	inflight *imageLoad
}

type imageLoad struct {
	done    chan struct{}
	gen     uint64
	started time.Time
	err     error
}

func newImageList(poll time.Duration) *imageList {
	return &imageList{poll: poll, reads: addons.NewSharedCache[struct{}](localImagesTTL, localImagesTimeout), Now: time.Now, TTL: imageListTTL, StoppedTTL: imageStoppedTTL, Wait: imageFetchWait, RetryAfter: imageRetryAfter}
}

// Fetch는 GET ?view=images의 응답이다. refresh면 받은 지 얼마 안 된 목록도, 방금 실패한 뒤에도 다시 받는다.
func (l *imageList) Fetch(ctx context.Context, rpc addons.RPCCaller, refresh bool) (api.ComposeImagesResponse, error) {
	l.mu.Lock()
	if l.local {
		if l.inflight == nil && (refresh || l.needCheck()) {
			l.start(rpc)
		}
		res := l.response()
		l.mu.Unlock()
		return res, nil
	}
	if !refresh && l.fresh() {
		res := l.response()
		l.mu.Unlock()
		return res, nil
	}
	load := l.inflight
	if load == nil {
		if err := l.recentFailure(); err != nil && !refresh {
			l.mu.Unlock()
			return api.ComposeImagesResponse{}, err
		}
		load = l.start(rpc)
	}
	l.mu.Unlock()

	t := time.NewTimer(l.Wait)
	defer t.Stop()
	select {
	case <-load.done:
	case <-t.C:
	case <-ctx.Done():
		return api.ComposeImagesResponse{}, ctx.Err()
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	select {
	case <-load.done:
		switch {
		case l.local:
			// 기다리는 동안 로컬 목록을 받았다. 다시 확인할지는 다음 요청이 정한다.
		case load.gen != l.gen:
			// 받는 동안 조작이 있었다. 그 결과(실패 포함)는 낡았으므로 이 요청의 세션으로 다시 받기 시작한다. 응답은
			// Loading이라 화면이 짧게 다시 묻는다.
			if l.inflight == nil {
				l.start(rpc)
			}
		case load.err != nil && !l.ok:
			return api.ComposeImagesResponse{}, load.err
		}
	default:
	}
	return l.response(), nil
}

// fresh는 받은 목록을 다시 받지 않고 줄 수 있는지다. l.mu를 쥔 채로 부른다.
func (l *imageList) fresh() bool {
	ttl := l.TTL
	if l.stopped {
		ttl = l.StoppedTTL
	}
	return l.ok && !l.stale && l.Now().Sub(l.at) < ttl
}

// recentFailure는 목록이 없을 때 RetryAfter 안에 실패한 받기의 오류다. 없으면 nil이다. l.mu를 쥔 채로 부른다.
func (l *imageList) recentFailure() error {
	if l.ok || l.failed == nil || l.Now().Sub(l.failedAt) >= l.RetryAfter {
		return nil
	}
	return l.failed
}

// response는 지금 목록이다. l.mu를 쥔 채로 부른다.
func (l *imageList) response() api.ComposeImagesResponse {
	res := api.ComposeImagesResponse{
		AddonSources:   api.AddonSources{Sources: []string{Source}},
		RuntimeStopped: l.ok && l.stopped,
		Loaded:         l.ok,
		Local:          l.local,
	}
	if l.local {
		res.Images = l.withChecks()
	} else {
		res.Images = slices.Clone(l.images)
	}
	if res.Images == nil {
		res.Images = []api.ComposeImage{}
	}
	if l.inflight != nil {
		res.Loading = true
		res.LoadingSince = l.inflight.started.UTC().Format(time.RFC3339)
	}
	return res
}

// start는 받기를 시작한다. 요청이 끝나도 끝까지 읽는다. l.mu를 쥔 채로 부른다.
func (l *imageList) start(rpc addons.RPCCaller) *imageLoad {
	load := &imageLoad{done: make(chan struct{}), gen: l.gen, started: l.Now()}
	l.inflight = load
	l.failed = nil
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), imageLoadTimeout)
		defer cancel()
		images, stopped, err := readImages(ctx, rpc, l.poll)
		l.finish(load, images, stopped, err)
	}()
	return load
}

func (l *imageList) finish(load *imageLoad, images []api.ComposeImage, stopped bool, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	load.err = err
	if l.inflight == load {
		l.inflight = nil
	}
	if err == nil {
		// 확인 결과는 digest가 같을 때만 쓰므로 받는 동안 조작이 있었어도 남긴다.
		l.checks = checksOf(images)
	}
	switch {
	case err != nil:
		log.Printf("container-manager: image list: %v", err)
		if l.local || !l.ok && load.gen == l.gen {
			l.failed, l.failedAt = err, l.Now()
		}
	case l.local:
		l.at = l.Now()
		if load.gen == l.gen {
			l.stale = false
		}
	case load.gen == l.gen:
		l.images, l.stopped, l.at, l.ok, l.stale = images, stopped, l.Now(), true, false
	case !l.ok:
		// 받는 동안 조작이 있었다. 목록이 없는 것보다 나으므로 쓰되 다시 받게 한다.
		l.images, l.stopped, l.at, l.ok, l.stale = images, stopped, l.Now(), true, true
	}
	close(load.done)
}

// Invalidate는 목록을 오래된 것으로 표시한다(다음 요청이 다시 받는다). 받는 중인 결과도 오래된 것이 되고, 방금 실패한
// 받기의 오류도 버린다.
func (l *imageList) Invalidate() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.gen++
	l.stale = true
	l.failed = nil
	l.reads.Invalidate()
}

// find는 조작 대상(저장소:태그 또는 이미지 id)을 지금 목록에서 찾는다. 대상은 형식을 검사한 값이다. 이미지 id가 여러
// 이미지에 맞으면 찾지 못한 것으로 본다. 돌려주는 값은 목록의 값(OMV에 보낼 값)이다.
func (l *imageList) find(target string) (string, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.ok {
		return "", false
	}
	if !validImageID(target) {
		for _, im := range l.images {
			if im.Ref != "" && im.Ref == target {
				return im.Ref, true
			}
		}
		return "", false
	}
	var found []string
	for _, im := range l.images {
		for _, id := range im.IDs {
			if sameImageID(id, target) && !slices.Contains(found, id) {
				found = append(found, id)
			}
		}
	}
	if len(found) != 1 {
		return "", false
	}
	return found[0], true
}

// forget은 지운 이미지를 목록에서 뺀다. refs는 태그를 지운 "저장소:태그", ids는 지운 이미지 id다.
func (l *imageList) forget(refs, ids []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.ok {
		return
	}
	out := l.images[:0:0]
	for _, im := range l.images {
		if im.Ref != "" && slices.Contains(refs, im.Ref) {
			continue
		}
		im.IDs = slices.DeleteFunc(slices.Clone(im.IDs), func(id string) bool {
			return slices.ContainsFunc(ids, func(d string) bool { return sameImageID(id, d) })
		})
		if len(im.IDs) == 0 {
			continue
		}
		out = append(out, im)
	}
	l.images = out
}

// readImages는 Compose.getImagesBg를 끝까지 읽는다. 목록이 비었으면 Docker가 도는지 본다(stopped).
func readImages(ctx context.Context, rpc addons.RPCCaller, poll time.Duration) (images []api.ComposeImage, stopped bool, err error) {
	var filename string
	if err := addons.CallInto(ctx, rpc, "Compose", "getImagesBg", listParams, &filename); err != nil {
		return nil, false, err
	}
	text, cut, err := addons.ReadBg(ctx, rpc, filename, poll, imagesLimit)
	if err != nil {
		return nil, false, err
	}
	if cut {
		return nil, false, fmt.Errorf("image list exceeds %d bytes", imagesLimit)
	}
	images, err = ParseImages([]byte(text))
	if err != nil {
		return nil, false, err
	}
	if len(images) == 0 {
		stopped = runtimeStopped(ctx, rpc)
	}
	return images, stopped, nil
}

// imageRow는 Compose.getImages의 한 행이다. 옛 플러그인에는 ref·pullref·ids·projects가 없을 수 있다.
type imageRow struct {
	ID       string    `json:"id"`
	IDs      *string   `json:"ids"`
	PullRef  *string   `json:"pullref"`
	Repo     string    `json:"repo"`
	Tag      string    `json:"tag"`
	CreateAt flexText  `json:"createat"`
	Size     flexBytes `json:"size"`
	Digest   string    `json:"digest"`
	Status   string    `json:"status"`
	InUse    flexBool  `json:"inuse"`
	Projects string    `json:"projects"`
}

// listSplit은 OMV가 여러 값을 잇는 방식이다(쉼표, "<br/>", 옛 화면의 "<br>").
var listSplit = regexp.MustCompile(`,|<br\s*/?>`)

func splitList(s string) []string {
	var out []string
	for _, p := range listSplit.Split(s, -1) {
		if p = strings.TrimSpace(p); p != "" && !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	return out
}

// imageStates는 OMV 상태 → Update 값이다. 모르는 값은 na다.
var imageStates = map[string]string{"CURRENT": "current", "AVAILABLE": "available", "NA": "na", "FAILED": "failed", "TIMEOUT": "timeout"}

// ParseImages는 Compose.getImages 응답({total, data})을 읽는다. 이미지는 저장소, 태그 순서다.
func ParseImages(raw []byte) ([]api.ComposeImage, error) {
	var res struct {
		Data []imageRow `json:"data"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(raw), &res); err != nil {
		return nil, fmt.Errorf("decode image list: %w", err)
	}
	return buildImages(res.Data), nil
}

// buildImages는 행을 저장소:태그마다 하나로 묶은 목록이다. 순서는 저장소, 태그다.
func buildImages(rows []imageRow) []api.ComposeImage {
	out := make([]api.ComposeImage, 0, len(rows))
	// at은 저장소:태그 → out의 자리다. 같은 저장소:태그의 행(태그 없는 이미지)은 한 행으로 합친다. 화면은 이 값을 행의 키로 쓴다.
	at := make(map[string]int, len(rows))
	for _, r := range rows {
		im := api.ComposeImage{
			Repository: orNone(r.Repo),
			Tag:        orNone(r.Tag),
			IDs:        []string{},
			Digests:    []string{},
			InUse:      bool(r.InUse),
			Projects:   []string{},
			Update:     imageStates[strings.ToUpper(strings.TrimSpace(r.Status))],
			Size:       int64(r.Size),
			Created:    imageTime(string(r.CreateAt)),
		}
		if im.Update == "" {
			im.Update = "na"
		}
		ids := r.ID
		if r.IDs != nil {
			ids = *r.IDs
		}
		for _, id := range splitList(ids) {
			if validImageID(id) {
				im.IDs = append(im.IDs, id)
			}
		}
		for _, d := range splitList(r.Digest) {
			if strings.HasPrefix(d, "sha256:") {
				im.Digests = append(im.Digests, d)
			}
		}
		for _, p := range splitList(r.Projects) {
			im.Projects = append(im.Projects, cleanText(p, 0))
		}
		slices.Sort(im.Projects)
		hasRepo := im.Repository != "<none>"
		if hasRepo && im.Tag != "<none>" && validReference(im.Repository+":"+im.Tag) {
			im.Ref = im.Repository + ":" + im.Tag
		}
		switch {
		case r.PullRef != nil:
			if *r.PullRef != "" && validReference(*r.PullRef) {
				im.PullRef = *r.PullRef
			}
		case im.Ref != "":
			im.PullRef = im.Ref
		case hasRepo && len(im.Digests) == 1 && validReference(im.Repository+"@"+im.Digests[0]):
			im.PullRef = im.Repository + "@" + im.Digests[0]
		}
		if len(im.IDs) == 0 && im.Ref == "" {
			// 지울 수도, 볼 수도 없는 행이다(형식이 맞지 않는 id).
			continue
		}
		key := im.Repository + ":" + im.Tag
		if i, ok := at[key]; ok {
			mergeImage(&out[i], im)
			continue
		}
		at[key] = len(out)
		out = append(out, im)
	}
	slices.SortFunc(out, func(a, b api.ComposeImage) int {
		if c := strings.Compare(a.Repository, b.Repository); c != 0 {
			return c
		}
		return strings.Compare(a.Tag, b.Tag)
	})
	return out
}

// mergeImage는 같은 저장소:태그의 행 b를 a에 합친다. id·digest·프로젝트는 겹치지 않게 모으고, 크기는 OMV getImages처럼
// 가장 큰 값을 두고(그래서 id가 둘 이상인 행의 크기는 하한이다), 만든 시각은 최근 것을 둔다. 받을 참조가 서로 다르면 어느
// 것으로 받을지 모르므로 비운다.
func mergeImage(a *api.ComposeImage, b api.ComposeImage) {
	for _, id := range b.IDs {
		if !slices.Contains(a.IDs, id) {
			a.IDs = append(a.IDs, id)
		}
	}
	for _, d := range b.Digests {
		if !slices.Contains(a.Digests, d) {
			a.Digests = append(a.Digests, d)
		}
	}
	for _, p := range b.Projects {
		if !slices.Contains(a.Projects, p) {
			a.Projects = append(a.Projects, p)
		}
	}
	slices.Sort(a.Projects)
	a.InUse = a.InUse || b.InUse
	a.Size = max(a.Size, b.Size)
	if b.Created > a.Created {
		a.Created = b.Created
	}
	if a.PullRef != b.PullRef {
		a.PullRef = ""
	}
	if a.Update != b.Update {
		a.Update = "na"
	}
}

func orNone(s string) string {
	if s = strings.TrimSpace(s); s == "" {
		return "<none>"
	}
	return cleanText(s, 0)
}

// imageTimeLayouts는 이미지를 만든 시각의 형식이다(docker의 CreatedAt, RFC 3339).
var imageTimeLayouts = []string{"2006-01-02 15:04:05 -0700 MST", "2006-01-02 15:04:05 -0700", time.RFC3339Nano}

// imageTime은 만든 시각을 RFC 3339로 바꾼다. podman은 Unix 초를 준다. 읽지 못하면 빈 문자열이다.
func imageTime(s string) string {
	s = strings.TrimSpace(s)
	if n, err := strconv.ParseInt(s, 10, 64); err == nil && n > 0 {
		return time.Unix(n, 0).UTC().Format(time.RFC3339)
	}
	for _, layout := range imageTimeLayouts {
		if t, err := time.Parse(layout, s); err == nil && t.Year() > 1 {
			return t.UTC().Format(time.RFC3339)
		}
	}
	return ""
}

// flexText는 문자열이나 숫자로 오는 칸이다(만든 시각: docker는 문자열, podman은 Unix 초).
type flexText string

func (f *flexText) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		*f = flexText(s)
		return nil
	}
	var n json.Number
	if json.Unmarshal(b, &n) == nil {
		*f = flexText(n.String())
		return nil
	}
	*f = ""
	return nil
}

// flexBytes는 바이트 수다. 숫자, 숫자 문자열, 단위가 붙은 docker 크기("712MB", 10진 단위)로 올 수 있다. 읽지 못하면 0이다.
type flexBytes int64

var sizeUnits = map[string]float64{"": 1, "b": 1, "kb": 1e3, "mb": 1e6, "gb": 1e9, "tb": 1e12, "kib": 1 << 10, "mib": 1 << 20, "gib": 1 << 30, "tib": 1 << 40}

var sizePattern = regexp.MustCompile(`^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]*)$`)

func (f *flexBytes) UnmarshalJSON(b []byte) error {
	*f = 0
	var n float64
	if json.Unmarshal(b, &n) == nil {
		*f = flexBytes(max(n, 0))
		return nil
	}
	var s string
	if json.Unmarshal(b, &s) != nil {
		return nil
	}
	m := sizePattern.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return nil
	}
	unit, ok := sizeUnits[strings.ToLower(m[2])]
	v, err := strconv.ParseFloat(m[1], 64)
	if ok && err == nil {
		*f = flexBytes(v * unit)
	}
	return nil
}

// flexBool은 true·false나 "1"·"true" 같은 문자열, 숫자로 오는 칸이다.
type flexBool bool

func (f *flexBool) UnmarshalJSON(b []byte) error {
	var v bool
	if json.Unmarshal(b, &v) == nil {
		*f = flexBool(v)
		return nil
	}
	s := strings.ToLower(strings.Trim(string(b), `" `))
	*f = flexBool(s == "1" || s == "true" || s == "yes")
	return nil
}
