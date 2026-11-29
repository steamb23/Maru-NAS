package containermanager

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/jobs"
)

// imagesSection은 사이드바의 이미지 구역이다(sections.go). 조작 이름은 image-로 시작하고 모두 관리자 전용이다.
//
//   - 목록: Compose.getImagesBg(images_list.go). 데이터만 읽는 메서드라 읽기로 선언한다(목록 요청이 부른다)
//   - image-remove: docker image rm(Compose.doDockerImageCmd rm). 대상은 저장소:태그 또는 이미지 id 하나
//   - image-inspect: docker image inspect(같은 메서드의 inspect). 결과는 api.ComposeImageDetail
//   - image-pull: 이미지마다 단계 하나인 서버 백그라운드 작업(jobs.KindImagePull)을 시작한다. 입력은 참조 목록
//   - image-prune: Compose.doPrune의 image prune(대상 dangling)·image prune --all(대상 all)
//
// Compose.doDockerImageCmd는 id를 쉼표와 "<br/>"로 나누고 하나씩 escapeshellarg로 감싼다. maru는 대상의 형식을 검사하고
// (그 문자와 '-'로 시작하는 값은 형식에 맞지 않는다) 삭제·상세 정보는 받아 둔 목록(세션 사이에 함께 쓰는 imageList)에서
// 찾은 값을 보낸다. 목록을 새로 받으면 몇 분 걸릴 수 있어 조작마다 받지 않으며, 이 메서드는 값을 escapeshellarg로 감싼다.
// 이스케이프하지 않는 메서드에는 이 방식을 쓰지 않는다. doDockerImageCmd는 명령 전후로 OMV 이미지 캐시를 비우지만 doPrune은
// 명령 전에만 모든 캐시를 비우므로, 모두 지우기는 끝난 뒤 clearOMVCache를 부른다.
var imagesSection = section{
	View: "images",
	Read: []string{"Compose.getImagesBg"},
	// 이미지 받기 작업(jobs.KindImagePull)도 이 애드온의 허용 목록으로 Compose.doDockerImageCmd를 부른다. clearCacheFiles는
	// 모두 지우기가 끝난 뒤 OMV 캐시를 비운다(clearOMVCache).
	Write: []string{"Compose.doDockerImageCmd", "Compose.doPrune", "Compose.clearCacheFiles"},
	Decls: []api.ActionDecl{
		{Name: "image-remove", Admin: true, Confirm: true},
		{Name: "image-inspect", Admin: true},
		{Name: "image-pull", Admin: true},
		{Name: "image-prune", Admin: true, Confirm: true},
	},
	New: newImages,
}

const (
	// imageTimeout은 이미지 삭제 하나를 기다리는 시간이다.
	imageTimeout = 2 * time.Minute
	// imagePruneTimeout은 모두 지우기를 기다리는 시간이다.
	imagePruneTimeout = 10 * time.Minute
	// imagePullInputLimit은 image-pull 입력의 상한이다(참조 jobs.MaxSteps개).
	imagePullInputLimit = jobs.MaxSteps*(maxRefName+160) + 64
)

// imagePrunes는 image-prune의 대상 → Compose.doPrune의 command(rpc.compose.doprune의 정해진 값)다.
var imagePrunes = map[string]string{"dangling": "image prune", "all": "image prune --all"}

func newImages(env sectionEnv) sectionImpl {
	list := newImageList(env.Poll)
	return sectionImpl{
		Fetch: func(ctx context.Context, req addons.Request) (any, error) {
			return list.Fetch(ctx, req.RPC, req.Refresh)
		},
		Actions: map[string]addons.Action{
			"image-remove":  {Timeout: imageTimeout, Query: removeImage(list, env.Poll)},
			"image-inspect": {Timeout: queryTimeout, Query: inspectImage(list, env.Poll)},
			"image-pull":    {Timeout: commandTimeout, Input: imagePullInputLimit, Query: pullImages},
			"image-prune":   {Timeout: imagePruneTimeout, Query: pruneImages(list, env.Poll)},
		},
		Invalidate: list.Invalidate,
	}
}

// imageTarget은 삭제·상세 정보의 대상(저장소:태그 또는 이미지 id)을 검사하고 받아 둔 목록에서 찾는다. 돌려주는 값은 목록의
// 값이다. 목록에 없으면(받기 전이거나 이미 지워졌으면) 잘못된 대상이다.
func imageTarget(list *imageList, target string) (string, error) {
	if !validImageID(target) {
		ref, ok := parseReference(target)
		if !ok || ref.Tag == "" || ref.Digest != "" {
			return "", addons.ErrInvalidTarget
		}
	}
	found, ok := list.find(target)
	if !ok {
		return "", fmt.Errorf("%w: image not in the list", addons.ErrInvalidTarget)
	}
	return found, nil
}

// imageCommand는 Compose.doDockerImageCmd를 부르고 상태 파일 이름을 돌려준다.
func imageCommand(ctx context.Context, rpc addons.RPCCaller, command, id string) (string, error) {
	var filename string
	err := addons.CallInto(ctx, rpc, "Compose", "doDockerImageCmd", map[string]string{"command": command, "id": id}, &filename)
	return filename, err
}

// removeImage는 이미지 하나를 지운다(docker image rm). 태그로 지우면 그 태그만 떼고, 다른 태그가 없으면 이미지를 지운다.
// 결과는 api.ComposeOutput이다. 컨테이너가 쓰는 이미지는 docker가 거절하며, 그때는 OK가 false이고 docker 출력을 담는다.
// 끝나면(실패해도) 목록을 다시 받게 한다.
func removeImage(list *imageList, poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if req.Jobs != nil && req.Jobs.Busy() {
			return nil, errJobBusy
		}
		id, err := imageTarget(list, req.Target)
		if err != nil {
			return nil, err
		}
		defer list.Invalidate()
		filename, err := imageCommand(ctx, req.RPC, "rm", id)
		if err != nil {
			return nil, err
		}
		if err := addons.WaitBg(ctx, req.RPC, filename, poll); err != nil {
			return imageFailure("image-remove", id, err)
		}
		if validImageID(id) {
			list.forget(nil, []string{id})
		} else {
			list.forget([]string{id}, nil)
		}
		return api.ComposeOutput{OK: true}, nil
	}
}

// inspectImage는 이미지의 상세 정보다(docker image inspect). OMV가 이미지 캐시를 비우지만 목록은 바뀌지 않으므로 maru의
// 목록은 그대로 둔다(다시 받으면 레지스트리 확인을 처음부터 한다).
func inspectImage(list *imageList, poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		id, err := imageTarget(list, req.Target)
		if err != nil {
			return nil, err
		}
		filename, err := imageCommand(ctx, req.RPC, "inspect", id)
		if err != nil {
			return nil, err
		}
		text, cut, err := addons.ReadBg(ctx, req.RPC, filename, poll, inspectLimit)
		if err != nil {
			if omvRefused(err) {
				return nil, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
			}
			return nil, err
		}
		return ParseImageInspect(text, cut), nil
	}
}

// pullImages는 이미지 받기 작업을 시작한다. 결과는 작업 id다. 참조는 형식만 검사한다(새 이미지는 목록에 없다).
func pullImages(ctx context.Context, req addons.ActionRequest) (any, error) {
	if req.Target != "" {
		return nil, addons.ErrInvalidTarget
	}
	var in api.ComposeImagePullInput
	if err := decodeInput(req.Input, &in); err != nil || len(in.Refs) == 0 || len(in.Refs) > jobs.MaxSteps {
		return nil, addons.ErrInvalidTarget
	}
	steps := make([]addons.JobStep, 0, len(in.Refs))
	for i, ref := range in.Refs {
		if !validReference(ref) || slices.Contains(in.Refs[:i], ref) {
			return nil, addons.ErrInvalidTarget
		}
		label := stepLabel(ref)
		header := "==> " + label + ": docker image pull\n"
		if i > 0 {
			header = "\n" + header
		}
		steps = append(steps, addons.JobStep{Label: label, Params: map[string]string{"command": "pull", "id": ref}, Header: header})
	}
	if req.Jobs == nil {
		return nil, errors.New("container-manager: no job starter")
	}
	id, err := req.Jobs.Start(ctx, addons.JobRequest{Kind: string(jobs.KindImagePull), Command: "pull", Steps: steps})
	if err != nil {
		return nil, err
	}
	return api.ComposeJobStarted{JobID: id}, nil
}

// pruneImages는 컨테이너가 쓰지 않는 이미지를 모두 지운다. 대상 dangling은 태그 없는 이미지만(image prune), all은 쓰지 않는
// 모든 이미지(image prune --all)다. 출력에서 지운 이미지를 읽어 목록에서 빼고, 끝나면(실패해도) OMV 캐시를 비우고(doPrune은
// 명령 전에만 비우므로, 지우는 동안 받은 목록이 OMV 캐시에 남을 수 있다) 다시 받게 한다.
func pruneImages(list *imageList, poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		command, ok := imagePrunes[req.Target]
		if !ok {
			return nil, addons.ErrInvalidTarget
		}
		if req.Jobs != nil && req.Jobs.Busy() {
			return nil, errJobBusy
		}
		defer func() {
			clearOMVCache(ctx, req.RPC)
			list.Invalidate()
		}()
		var filename string
		if err := addons.CallInto(ctx, req.RPC, "Compose", "doPrune", map[string]string{"command": command}, &filename); err != nil {
			return nil, err
		}
		text, cut, err := addons.ReadBg(ctx, req.RPC, filename, poll, outputLimit)
		if err != nil {
			return imageFailure("image-prune", req.Target, err)
		}
		refs, ids := prunedImages(text)
		list.forget(refs, ids)
		return plainOutput(text, cut), nil
	}
}

// prunedImages는 docker image prune 출력의 "untagged: <참조>"·"deleted: <id>" 줄을 읽는다. 참조는 저장소:태그만 남긴다
// (저장소@digest 줄은 태그가 아니다).
func prunedImages(text string) (refs, ids []string) {
	for _, line := range strings.Split(text, "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), ":")
		if !ok {
			continue
		}
		value = strings.TrimSpace(value)
		switch strings.ToLower(key) {
		case "untagged":
			if r, ok := parseReference(value); ok && r.Tag != "" && r.Digest == "" {
				refs = append(refs, value)
			}
		case "deleted":
			if validImageID(value) {
				ids = append(ids, value)
			}
		}
	}
	return refs, ids
}

// imageFailure는 docker 명령의 실패를 결과(OK false)로 바꾼다. OMV는 실패한 명령을 ExecException("Failed to execute
// command '<명령>'[ with exit code 'n']: <출력>")으로 던지므로 docker 출력만 꺼내 담는다. OMV가 거절한 것이 아니면(세션 만료,
// 시간 초과) 오류 그대로다.
//
// 결과가 nil 오류라 서버의 조작 감사 로그에는 result=ok로 남으므로, 거절은 여기서 따로 남긴다(조작 이름과 OMV에 보낸 대상만.
// docker 출력은 화면에만 준다).
func imageFailure(action, target string, err error) (any, error) {
	if !omvRefused(err) {
		return nil, err
	}
	log.Printf("container-manager: %s target=%q refused: docker command failed", action, target)
	return api.ComposeOutput{OK: false, Output: cleanText(execOutput(omvMessage(err)), maxDetail)}, nil
}

// execOutput은 OMV ExecException 문구에서 명령 출력을 꺼낸다. 형식이 다르면 문구 그대로다. 명령 줄은 OMV가 " 2>&1"로
// 끝내므로(setRedirect2to1) 그 뒤에서 나눈다.
func execOutput(msg string) string {
	const prefix = "Failed to execute command '"
	if !strings.HasPrefix(msg, prefix) {
		return msg
	}
	rest := msg[len(prefix):]
	if i := strings.Index(rest, "2>&1'"); i >= 0 {
		rest = rest[i+len("2>&1'"):]
		if strings.HasPrefix(rest, " with exit code '") {
			if j := strings.Index(rest, "': "); j >= 0 {
				return rest[j+len("': "):]
			}
		}
		return strings.TrimPrefix(rest, ": ")
	}
	if i := strings.Index(rest, "': "); i >= 0 {
		return rest[i+len("': "):]
	}
	return msg
}

// imageInspectDoc은 docker image inspect 출력의 한 항목에서 읽는 칸이다.
type imageInspectDoc struct {
	ID           string   `json:"Id"`
	RepoTags     []string `json:"RepoTags"`
	RepoDigests  []string `json:"RepoDigests"`
	Created      string   `json:"Created"`
	Os           string   `json:"Os"`
	Architecture string   `json:"Architecture"`
	Variant      string   `json:"Variant"`
	Size         int64    `json:"Size"`
	Config       struct {
		User         string              `json:"User"`
		Env          []string            `json:"Env"`
		Cmd          []string            `json:"Cmd"`
		Entrypoint   []string            `json:"Entrypoint"`
		WorkingDir   string              `json:"WorkingDir"`
		ExposedPorts map[string]struct{} `json:"ExposedPorts"`
		Volumes      map[string]struct{} `json:"Volumes"`
		Labels       map[string]string   `json:"Labels"`
	} `json:"Config"`
	RootFS struct {
		Layers []string `json:"Layers"`
	} `json:"RootFS"`
}

// ParseImageInspect는 docker image inspect 출력을 읽는다. 잘렸거나 읽지 못하면 원문만 담는다.
func ParseImageInspect(text string, cut bool) api.ComposeImageDetail {
	res := api.ComposeImageDetail{
		Raw:         cleanText(strings.TrimRight(text, "\n")+"\n", 0),
		RepoTags:    []string{},
		RepoDigests: []string{},
		Ports:       []string{},
		Volumes:     []string{},
		Env:         []api.ComposeKeyValue{},
		Labels:      []api.ComposeKeyValue{},
	}
	if cut {
		return res
	}
	var docs []imageInspectDoc
	if err := json.Unmarshal(bytes.TrimSpace([]byte(inspectJSON(text))), &docs); err != nil || len(docs) == 0 {
		return res
	}
	d := docs[0]
	res.Parsed = true
	res.ID = d.ID
	res.RepoTags = append(res.RepoTags, d.RepoTags...)
	res.RepoDigests = append(res.RepoDigests, d.RepoDigests...)
	res.Created = inspectTime(d.Created)
	res.Platform = strings.Trim(strings.Join([]string{d.Os, d.Architecture, d.Variant}, "/"), "/")
	res.Size = d.Size
	res.Layers = len(d.RootFS.Layers)
	res.Entrypoint = strings.Join(d.Config.Entrypoint, " ")
	res.Command = strings.Join(d.Config.Cmd, " ")
	res.WorkingDir = d.Config.WorkingDir
	res.User = d.Config.User
	for p := range d.Config.ExposedPorts {
		res.Ports = append(res.Ports, p)
	}
	slices.SortFunc(res.Ports, comparePortKeys)
	for v := range d.Config.Volumes {
		res.Volumes = append(res.Volumes, v)
	}
	slices.Sort(res.Volumes)
	for _, e := range d.Config.Env {
		name, value, _ := strings.Cut(e, "=")
		res.Env = append(res.Env, api.ComposeKeyValue{Name: name, Value: value})
	}
	for k, v := range d.Config.Labels {
		res.Labels = append(res.Labels, api.ComposeKeyValue{Name: k, Value: v})
	}
	slices.SortFunc(res.Labels, func(a, b api.ComposeKeyValue) int { return strings.Compare(a.Name, b.Name) })
	return res
}
