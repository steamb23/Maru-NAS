---
paths:
  - "backend/internal/files/**"
  - "backend/internal/server/files*.go"
  - "backend/cmd/fakeomv/files.go"
  - "frontend/src/files/**"
  - "frontend/src/settings/FilesSection.tsx"
  - "frontend/src/settings/OpenWithPage.tsx"
  - "frontend/src/viewer/**"
---

# 파일 탐색기

홈 폴더와 OMV 공유 폴더를 둘러보는 셸 앱 `files`다. 파일은 권한 도우미의 사용자 권한 연산으로 다루고(`.claude/docs/helper.md`의 "파일 탐색기 연산"), maru는 보이는 폴더 밖의 경로를 거르고 목록을 정렬·캐시한다. 사용자 설명은 `docs/ko/files.md`, 남은 단계는 `.claude/docs/roadmap.md`.

## 접근과 범위

- 접근은 파일 시스템 권한을 따른다. OMV 공유 폴더 권한(Privileges)은 관리자가 "OMV 공유 폴더 권한 따르기"를 켰을 때만 더한다(아래 "공유 폴더 권한 따르기"). 관리자도 자기 계정의 권한으로 보며, root로 둘러보는 기능은 만들지 않는다. 예외는 디스크 용량 분석의 전체 스캔뿐이고 이름·크기 집계에만 적용한다(`.claude/docs/disk-usage.md`). 거기서도 파일을 지우고 옮기는 일은 이 탐색기의 API로 자기 권한으로만 한다
- 보이는 폴더(`handler.roots`): 홈(도우미 `id`의 `home`, 세션별로 `files.Cache`에 기억) + 공유 폴더 스냅숏 + 디스크. 디스크는 스냅숏이 없을 때(`SharesUpdatedAt` 빈 값, 대체) 모두에게, 관리자가 "디스크 최상위 보기"(`SiteFiles.ShowDisks`)를 켜면 관리자에게 보인다. 스냅숏이 있는데 공유 폴더가 없으면(OMV에 공유 폴더가 없음) 디스크도 보이지 않으므로 사이드바가 그 사정을 안내한다(`files.nav.noShares`)
- `/api/files/*`는 보이는 폴더 밖 경로를 도우미에 보내기 전에 403 `outside_roots`로 거른다(`allowedPath`). 실제 범위는 도우미가 기준 디렉터리로 다시 정한다. `/srv/` 아래가 아닌 공유 폴더(sharerootfs)는 `reachable: false`이고 열 수 없다(도우미 추가 기준 경로는 로드맵)
- **공유 폴더 스냅숏**: `ShareMgmt.enumerateSharedFolders`는 관리자 전용이라 관리자 세션이 받아 `site.json`의 `files.shares`에 둔다. `startSession`이 관리자이고 도우미가 있으면 뒤에서(10초, 로그인 응답을 기다리게 하지 않음) 받고, 설정 앱의 "지금 받기"(`POST /api/site/files/refresh`)가 바로 받는다. 고정 메서드 호출(`sharesMethods`, `NoTouch`)이고, 성공했을 때만 바꾼다. 서버가 스스로 `site.json`을 쓰는 유일한 경우이며, 메모리(`handler.filesSite`)와 함께 바꾼다
  - 응답 해석은 `files.ParseShares`: `absdirpath`·`status`는 OMV 8.1.0부터 있으므로 없으면 `mntent.dir` + `reldirpath`로 만들고, `status`가 있고 `OK`가 아니면 뺀다(`auth-omv.md`의 "OMV 8 버전별 차이")
- **사이드바에서 숨기기**는 표시만 바꾼다. 사용자 설정 `api.FilesPrefs.HiddenShares`(공유 폴더 uuid, 512개·64바이트·중복 없음, `PUT /api/preferences/files`)이고 `handler.roots`·`allowedPath`는 보지 않는다. 숨긴 공유 폴더도 보이는 폴더로 남아 경로 막대·`findRoot`·`rootFolder`·변경 알림·검색 "위치 열기"·디스크 최상위 보기에서 그대로 동작한다. 접근을 막는 데 쓰지 않는다(그것은 "공유 폴더 권한 따르기"). 스냅숏에 없는 uuid는 무시하고 정리하지 않는다. 디스크는 관리자 전용이고 수가 적어 숨기지 않는다
- 보안 강화 정책 `files`(`api.SecurityPolicy.Files`)는 `/api/files/*` 전부(뿌리 포함)를 막는다. 적용 범위 `filesScope`가 `writes`면 읽기 라우트(`requireFiles`: 뿌리, 목록, 범위, find, prepare, 정보, 내려받기, 미리보기, 검색, 휴지통 목록·볼륨)는 열고 쓰기 라우트(`requireFilesWrite`: 올리기와 그 사전 확인, 만들기, 이름 바꾸기, 삭제, 복사, 휴지통 넣기·되돌리기·영구 삭제·비우기)만 막는다. 요청마다 보므로 정책을 올려도 따로 닫을 것이 없고, 이미 시작한 전송은 끝까지 간다

## 공유 폴더 권한 따르기

- 관리자 설정 `SiteFiles.FollowPrivileges`(설정 앱 서버 페이지, `PUT /api/site/files {followPrivileges}`). 켤 때는 서버가 스냅숏을 먼저 다시 받고, 받지 못하면 켜지 않는다(502). 스냅숏이 없는 대체 상태에서는 효과가 없다
- 권한은 `enumerateSharedFolders` 응답의 `privileges.privilege[]{type, name, perms}`(8.0부터 같음)를 `ParseShares`가 스냅숏(`SharedFolder.Privileges`)에 둔다. 모르는 종류·이름 없는 항목은 빼고 모르는 값은 거부(0)로 둔다. 권한을 바꾸면 관리자가 다시 받아야 한다(로그인, "지금 받기")
- 계산(`files.ShareAccess`)은 OMV가 Samba 설정을 만드는 규칙(`shares.j2`)과 같다: 사용자 항목과 그룹 항목을 함께 보고 거부(0)가 하나라도 맞으면 거부, 아니면 7이 있으면 쓰기, 5만 있으면 읽기, 맞는 항목이 없으면 거부. 정한 권한이 없는 공유 폴더는 모두에게 열린다. SMB 공유의 guest·read only 설정은 공유 폴더가 아니라 SMB의 것이라 보지 않는다
- 그룹은 도우미 `id`의 그룹 이름(커널의 실제 그룹, Samba가 `@group`을 푸는 것과 같다)이고 홈과 함께 세션별로 기억한다(`files.Cache.Identity`). 로그인한 동안 바뀐 그룹은 다시 로그인해야 반영된다
- 적용(`handler.roots`의 `fileRoots`): 거부인 공유 폴더는 사이드바에서 빼고 `hidden`에 둔다. `withinRoots`가 디스크 최상위 보기에서도 그 아래를 403 `outside_roots`로 막고, 검색 결과에서도 뺀다. `rootFolder`가 숨긴 공유 폴더도 지킨다. 읽기인 공유 폴더는 `FilesShare.ReadOnly`, 목록·정보의 `shareReadOnly`(그때 `writable`·`access.write`는 false)이고, 쓰기 라우트가 바꿀 곳을 `allowedWritePaths`로 거른다(올리기와 사전 확인, 만들기, 이름 바꾸기·옮기기 양쪽, 삭제, 휴지통 넣기, 되돌리기 대상, 복사 대상): 403 `share_read_only`. 휴지통 영구 삭제·비우기는 휴지통 디렉터리만 다루므로 거르지 않는다
- 적용 중인지(켜져 있고 스냅숏이 있음)는 뿌리 응답의 `FilesRoots.FollowPrivileges`로 알리고, 정보 패널이 안내 문구(`files.info.noteFollow`)를 그에 맞춘다
- 도우미의 범위는 바꾸지 않으므로 maru가 뚫리면 지켜 주지 않는다(설정 화면이 파일 시스템 권한도 함께 적용된다고 알린다)

## 목록(큰 폴더)

- `GET /api/files/list?path=`가 `fs.names`로 이름과 종류만 읽어 목록(`files.Listing`)을 만들고 ID를 준다. 같은 세션·경로의 목록이 있고 폴더 `ModTimeNs`가 같으면(`fs.stat`) 다시 쓴다. 폴더 mtime은 안의 파일 내용이 바뀌어도 그대로이므로 `refresh=1`(도구 막대의 새로 고침)은 언제나 다시 읽는다
- `GET /api/files/list/{id}`가 보기(정렬·방향·찾기어, `files.View`)의 범위를 준다. 정보가 없는 항목은 `fs.statmany`로 읽어 목록에 둔다(512개·JSON 48KiB씩 나눠 보냄, `fillStats`). `names=1`이면 도우미를 부르지 않고 이름만 준다(스크롤 위치 말풍선)
- 날짜·크기순은 모든 항목의 정보가 있어야 한다(아니면 409 `sort_pending`). 브라우저가 `POST …/prepare`(한 번에 2000개)를 진행 막대와 함께 되풀이하고, 취소는 부르지 않는 것이다. 서버에 백그라운드 작업은 없다
- 정렬(`files.CompareNames`): 폴더(`fs.names`의 `d` 종류) 먼저, 이름은 소문자로 바꾼 코드포인트 + 숫자 묶음 자연 순서 + 바이트 순서. 표준 라이브러리만 쓰므로 로캘 정렬이 아니다. 방향은 기준 값에만 적용하고 같으면 이름 오름차순
- 캐시(`files.Cache`): 세션별 목록 4개, 유휴 10분, 전체 이름 60만 개(이름당 최대 약 100바이트). 사용자 사이에 나누지 않고, 세션 삭제 훅(`OnRemove`)이 지운다. 목록이 사라지면 410 `listing_expired`이고 프런트가 다시 연다
- UTF-8이 아닌 이름은 JSON으로 바이트를 옮길 수 없으므로 정보를 읽지 않고 `badName`으로 표시한다. 프런트는 열기·내려받기를 막는다

## 내려받기·올리기

- 내려받기(`GET /api/files/download`)는 `fs.read` 스트림이다. 내용을 브라우저가 그리지 않게 언제나 `application/octet-stream`, `attachment`(ASCII `filename` + RFC 5987 `filename*`), `nosniff`, `CSP: default-src 'none'; sandbox`로 보낸다. 범위는 하나(`bytes=a-b`, `a-`, `-n`)와 ETag `If-Range`만 받고, 여러 범위는 200 전체다
- 프런트는 숨긴 `<a download>`로 받는다(`files/download.ts`). 401이면 브라우저가 오류 본문을 파일로 저장하므로 누르기 직전에 `GET /api/files/info`로 세션과 파일을 먼저 확인한다
- 올리기(`PUT /api/files/upload?path=&overwrite=1`)는 원시 본문(`application/octet-stream`만, CSRF 보조 장치, `auth-omv.md`)과 `Content-Length`(없으면 411)를 받아 메모리에 모으지 않고 `fs.write`로 흘려 보낸다. 이름은 `proto.ValidName` + UTF-8 + `.maru-upload-` 접두사 금지. 핸들러와 사전 확인은 `internal/server/files_upload.go`
  - **본문 전 거절**: Go 서버는 핸들러가 본문을 읽기 전에 응답하고 남은 본문이 256KiB 이상이면 본문을 버리지 않고 500ms 뒤 연결을 닫는다. 브라우저(HTTP/1.1)와 일부 프록시는 본문을 끝까지 보낸 뒤에야 응답을 읽으므로 닫힌 연결에 쓰다가 RST를 받고, 거절이 502(Vite 프록시)나 늦은 응답·멈춤(Caddy)이 된다. 그래서 라우트를 `drainRejected`로 감싼다: 본문을 다 받기 전에 오류(400 이상)로 답하면 응답을 모아 두고 남은 본문을 먼저 받은 뒤 길이를 붙여 보낸다(보통의 요청·응답과 같아진다). 세션이 있으면 `Content-Length`까지(60초 무진행이면 멈춤), 세션이 없는 401과 길이를 모르는 본문은 1MiB까지만 받고, 다 받지 못하면 응답 뒤에 닫는다(`Connection: close`). 응답을 먼저 보내고 본문을 받는 방식(`EnableFullDuplex`)은 쓰지 않는다. desk-test에서 Caddy(브라우저 쪽 HTTP/2)를 거친 Chrome의 HTTP/2 연결이 가끔(12번 중 3번) 멈췄고 그 연결의 다음 요청도 막혔다. curl은 같은 경로에서 멈추지 않았다 401·보안 정책·형식·이름·범위 거절과 도우미의 도중 거절(`exists`, `permission_denied`, `no_space`)이 모두 이 경로다
  - **사전 확인**(`POST /api/files/upload/check {path}`, 204): 프록시에 따라 위 거절도 본문을 다 보낸 뒤에야 브라우저에 오므로, 프런트는 PUT 전에 본문 없이 같은 가드(`requireFilesWrite`)와 같은 검사(`uploadTarget`: 새 이름, 보이는 폴더 안)를 거친다. 도우미는 부르지 않는다(같은 이름·쓰기 권한은 PUT이 안다). 사용성을 위한 것이고 PUT은 모든 검사를 그대로 한다
- 프런트: 탐색기 창이 고른(끌어 놓은) 파일마다 `info`로 같은 이름을 먼저 확인하고(`uploads.ts`의 `checkUploads`, 있으면 덮어쓰기·건너뛰기, 남은 파일에 같게 적용) 그 파일들을 올리기 작업 하나로 파일 작업 목록에 더한다(`startUpload`, 아래 "파일 작업"). 작업은 파일을 하나씩 XHR로 올린다(`uploadFile`, 진행률). `uploadFile`은 본문을 보내기 전에 사전 확인(`checkUpload`)을 하므로, `withStepUp`이 보안 확인 대화상자를 본문 전에 띄우고 확인 뒤 둘 다 다시 한다. 탐색기 창을 닫아도 이어진다

## 미리보기

- 탐색기와 따로 여는 셸 앱 `viewer`(`src/viewer/`, `apps.ts`, `appAccess`에서 숨김)다. 창 하나를 다시 쓰고, 보일 파일과 형식(`ViewerTarget.kind`)은 모듈 저장소 `viewerStore.ts`(`openViewer`)에 둔다(창 상태에 앱별 내용을 두지 않으므로 파일 작업처럼). 열 형식은 `files/openWith.ts`의 `resolveKind`(사용자가 정한 연결, 없으면 `kinds.ts`의 `previewKind`: 브라우저가 여는 이미지·동영상·오디오, PDF, 텍스트 종류)이고 두 번 누르기·Enter, 메뉴 "미리보기", 정보 패널 단추로 연다. 열 형식이 없는 파일은 정보 패널이다
- **형식별 보기**: 창의 틀(`ViewerWindow.tsx`)은 정보 받기·보안 확인·오류와 다시 시도·도구 막대·내려받기만 맡는다. 형식마다 `viewer/formats/<형식>/`(화면 컴포넌트, CSS, 정의 `index.ts`)에 두고 목록은 `formats/index.ts`의 `VIEWER_FORMATS`(`Record<PreviewKind, …>`)다. 계약(`formats/types.ts`의 `ViewerFormat`)은 이름·아이콘 키, 실패 문구, 정보를 받은 뒤 더 받을 내용(`load`, 텍스트의 앞부분), 보기(`View`)이고, 보기는 미리보기 주소(`url`)·`load` 결과·도구 막대 자리(`tools`, `createPortal`로 단추를 넣는다)·`onFailed`를 받는다. 형식을 개선할 때는 그 폴더만 고치고, 형식을 더하면 `PreviewKind`·`PREVIEW_KIND_KEYS`·백엔드 `as` 값과 함께 넣는다.
- **이전·다음 파일**(도구 막대 단추, ←/→): `viewer/siblings.ts`의 `findSiblings`가 파일을 열 때마다 그 파일이 든 폴더의 목록(`openListing`, 탐색기 창과 같은 목록을 함께 쓴다)에서 `find`로 자리를 찾고 앞뒤로 훑는다. 폴더와 `resolveKind`가 null인 파일은 건너뛴다. 이름만(`names=1`, 200개씩) 받고, 링크처럼 이름만으로 파일인지 모르는 항목을 만났을 때만 정보를 받는다
  - 순서는 `ViewerTarget.view`다. 탐색기 목록에서 열면 그 목록의 정렬·찾기, 검색 결과와 디스크 용량 분석에서 열면 폴더의 이름순이다(결과의 순서가 아니다). 날짜·크기순인데 새로 받은 목록이면(`sort_pending`) `prepare`를 마친 뒤 찾는다. 다른 형식으로 연 파일에서 넘겨도 다음 파일은 자기 형식(`resolveKind`)으로 연다
  - 넘기면(`turnTo`) 창은 그대로 두고 `target`만 바꾼다. 도구 막대는 다시 만들지 않아 단추의 포커스를 지키고(넘길 파일이 없을 때도 `disabled` 대신 `aria-disabled`), 형식별 보기만 `key`로 새로 그린다. 창은 파일이 바뀔 때 포커스를 받아 ←/→를 듣는다. 재생기에 포커스가 있으면 ←/→는 재생 위치를 옮기는 키라 넘기지 않으며, PDF `<iframe>` 안의 키는 창에 오지 않는다(단추로 넘긴다)
  - 폴더가 바뀌면 변경 알림을 받아 300ms 뒤 다시 찾는다. 지금 파일이 목록에 없으면 넘길 파일이 없는 것으로 둔다
- 백엔드 `GET /api/files/preview?path=&as=`(`files_preview.go`, 읽기 라우트)는 내려받기와 같은 범위·If-Range 처리(`serveFile`)를 쓴다. `as`가 없으면 형식은 확장자 허용 목록(`previewTypes`, 프런트 `PREVIEW_EXTENSIONS`와 맞춤)에서만 정하며 목록 밖은 `text/plain; charset=utf-8`이다. `inline`, `nosniff`, `no-store`, CSP `default-src 'none'; sandbox`(SVG·HTML도 스크립트가 돌지 않는다). PDF만 브라우저 내장 뷰어가 sandbox 문서에서 열리지 않으므로 `default-src 'none'; frame-ancestors 'self'`이고 창 안 `<iframe>`으로 연다
  - `as`(`image`, `video`, `audio`, `pdf`, `text`, 그 밖은 400)는 창이 여는 형식이며 창은 늘 보낸다. `pdf`·`text`는 고정 형식이고, 이미지·동영상·오디오는 확장자의 형식이 그 종류면 그대로, 아니면 도우미로 앞 512바이트를 한 번 더 읽어 `http.DetectContentType` 결과를 고정 표(`sniffTypes`)로 바꾸고 표에 없으면 종류의 대체 형식(`sniffFallback`: `image/jpeg`, `video/mp4`, `audio/mpeg`)이다. 보내는 형식은 늘 고정 값이고 고른 종류를 벗어나지 않으며 SVG·HTML은 내용으로 고르지 않는다. 아무 파일이나 `pdf`로 고르면 PDF CSP지만 브라우저는 `application/pdf`를 PDF 뷰어로만 연다(확장자가 `.pdf`인 HTML 파일과 같다). 내용으로 정하는 요청은 범위 요청마다 앞부분 읽기가 하나 더 감사 로그에 남는다
- 창은 먼저 `GET /api/files/info`로 세션·보안 확인·읽기 권한을 본다(미디어 요소는 오류 본문을 보이지 않는다). 텍스트는 앞 1MiB만 범위로 받아(`fetchPreviewBytes`, 크기 0이면 범위 없이) `viewer/formats/text/text.ts`의 `decodeText`로 읽는다(잘린 끝 글자는 버림, NUL이 있으면 이진 파일). 동영상·오디오를 재생하는 동안 세션 활동을 30초마다 알린다. 확장자로 정한 형식과 다른 형식으로 열었으면 도구 막대가 종류 대신 그 형식의 이름·아이콘을 보인다
- 내용은 도우미 `fs.read`라 감사 로그에 남는다(동영상은 탐색할 때마다 범위 요청)

## 다른 형식으로 열기와 연결

- 파일(일반 파일과 파일로 가는 링크, `kinds.ts`의 `openableFile`) 메뉴의 "다른 형식으로 열기" 하위 메뉴(`openWith.ts`의 `openWithMenu`)가 형식마다 그 형식으로 열고(지금 열 형식에 체크), 연결을 불러왔고 그 이름의 열쇠를 저장할 수 있으면(`canChoose`: 마지막 점 뒤가 열쇠라 "2024. 12월 회의록"처럼 공백 든 열쇠가 나올 수 있다) 끝에 "기본 연결 바꾸기…"(`openWithDialog.tsx`의 `chooseOpenWith`, 내용 `OpenWithBody.tsx`: 기본값 또는 형식 하나)를 둔다. "미리보기"와 이 하위 메뉴는 `openMenuItems`가 함께 만들고 탐색기 목록, 검색 결과(`SearchView`의 `onChooseOpenWith`), 디스크 용량 분석의 항목 메뉴가 같이 쓴다. 목록·검색 결과·정보 패널·디스크 용량 분석이 모두 `resolveKind`로 열 형식을 정한다
- 연결은 사용자 설정 `api.OpenWithPrefs.Rules`(`{ext, viewer}`, `PUT /api/preferences/open-with`로 목록 전체, 256개·확장자 32바이트, 소문자·UTF-8·점/경로 구분자/공백/제어 문자 없음·중복 없음, 빈 확장자는 확장자 없는 파일)다. 탐색기 보기 설정(`files`)과 따로 두어 한쪽 저장이 다른 쪽을 지우지 않는다. 열쇠는 `extension()`(점으로 시작하는 숨김 파일 이름 자체는 확장자가 아님)이고, 모르는 `viewer`는 무시한다. 프런트 `validExt`가 백엔드 `validOpenWith`와 같은 검사를 하고 저장소 `set`이 저장할 수 없는 열쇠를 거른다. 목록 없이 보낸 요청은 빈 목록으로 저장한다
- 저장소 `openWithStore.ts`는 탐색기 창과 설정 앱의 파일 형식 페이지(`settings/OpenWithPage.tsx`)가 함께 쓰고 바꾸면 열린 모든 창에 바로 적용한다. `load(user)`는 다른 사용자면 받기 전에 비우고, 불러오기 전·실패하면 바꾸지 않는다(기본 형식으로 열고 "기본 연결 바꾸기…"를 감춘다). 저장은 저장 큐이고 실패는 설정 페이지가 알린다
- 설정 페이지는 확장자 없는 파일을 늘 맨 위 줄(기본값 = 정보 패널)로, 나머지는 정한 순서대로 형식 선택·지우기 단추로 보이고, 아래 폼으로 더한다(`parseExt`: 앞 점 하나와 공백을 지우고 소문자로)

## 하위 폴더 검색

- 찾기 칸 옆의 "하위 폴더까지 찾기"(`FilesWindow`의 `deep`)를 켜면 찾기 칸이 지금 폴더를 거르지 않고, Enter로 지금 폴더와 그 아래를 찾는다. 결과는 목록 대신 `SearchView.tsx`(이름·위치·종류, `virtual.ts`·`selection.ts`)로 보이고, 뒤로 단추·Esc(찾기 칸, 또는 고른 항목이 없는 결과 목록)·폴더 이동으로 나간다. 새로 고침은 같은 찾기어로 다시 찾는다
- `GET /api/files/search?path=&q=`(`files_search.go`, 읽기 라우트)는 도우미 `fs.search`(`.claude/docs/helper.md`의 "하위 폴더 검색")를 부르고 찾은 항목을 오는 대로 `text/event-stream`(`api.FilesSearchEvent`, 절대 경로)으로 보낸다. 복사와 같은 사건 스트림(`eventStream`, `filesErrorEvent`)이다. 결과는 2000개까지이고 브라우저가 끊으면(중지 단추) 도우미도 멈춘다. 보이는 폴더 밖(숨긴 공유 폴더)의 항목은 빼고 보낸다
- 결과에서는 폴더 열기, 미리보기, 내려받기, "위치 열기"(그 폴더로 가서 항목을 고름, `pendingSelect`)와 끌어서 옮기기·복사하기, 삭제(메뉴, Delete, Shift+Delete, 정보 패널)를 한다. 이름 바꾸기는 그 폴더에서 한다
- **결과의 쓰기 작업**: 항목이 여러 폴더에 흩어져 있으므로 작업은 이름 대신 경로를 가진 `Entry`(`entries.ts`)로 한다. 목록과 검색 결과가 `FilesWindow`의 같은 함수(`deleteEntries`, `moveEntries`)를 쓰므로 확인 대화상자, 보안 확인, 진행 배너, 실패 안내가 같다
  - 함께 고른 폴더 안의 항목은 폴더와 함께 가므로 뺀다(`topmost`). 이미 대상 폴더에 있는 항목은 그대로 둔다
  - 항목마다 원본 폴더의 디스크를 보고 옮기거나 복사하며, 둘이 섞이면 이름표에 "옮기기·복사"로 보인다(`entriesDrop`의 `mixed`). 복사는 원본 폴더마다 파일 작업 하나다. 놓을 수 없는 항목이 하나라도 있으면 놓을 수 없다
  - 결과에는 폴더의 쓰기 권한이 없으므로, 읽기만 허락된 공유 폴더만 미리 막고 나머지는 서버가 거절한 이유를 항목마다 알린다. 확인·실패 안내에는 같은 이름을 가릴 수 있게 위치를 붙인 이름(`label`)을 보인다
  - 지우거나 옮긴 항목(다른 창에서 한 것 포함)은 변경 알림의 `gone`으로 결과에서 빼고 다시 찾지 않는다. 끄는 항목은 끌기를 시작할 때 정해 두어 끄는 동안 결과가 바뀌어도 다른 항목을 옮기지 않는다

## 만들기·이름 바꾸기·옮기기·삭제

- 라우트: `POST /api/files/mkdir {path}`, `POST /api/files/rename {from, to}`(이름 바꾸기, 끌어 놓기의 옮기기), `POST /api/files/delete {path, recursive}`(204). JSON 본문만 받고(CSRF 보조 장치) 도우미의 `fs.mkdir`·`fs.rename`·`fs.remove`를 부른다. 만들거나 바꾼 항목은 `fileItemOf`로 돌려준다
- **보이는 폴더 지키기**(`rootFolder`): 도우미는 자기 기준 디렉터리(홈, `/srv` 아래 마운트 지점)만 지키고 공유 폴더는 지키지 않는다. 그래서 maru가 보이는 폴더(홈, 스냅숏의 공유 폴더 전부, 디스크) 자신이거나 그것을 품은 경로의 이름 바꾸기·옮기기·삭제를 409 `root_folder`로 막는다(디스크 최상위 보기에서는 공유 폴더가 디스크의 한 폴더로 보인다). 스냅숏이 없는 대체 상태에서는 공유 폴더를 모르므로 파일 시스템 권한(디스크 맨 위는 보통 root 소유)에 맡긴다
- 새 이름(`splitNew`, `newNameOK`)은 올리기와 같은 검사(`proto.ValidName`, UTF-8, `.maru-upload-` 접두사 금지)를 거친다. 폴더를 자기 안으로 옮기는 요청(`to`가 `from` 안)과 같은 경로는 400이다. 프런트도 같은 검사(`paths.ts`의 `nameProblem`, `moveAllowed`)를 먼저 한다
- 옮기기는 이름 바꾸기 하나다. 다른 기준 디렉터리나 다른 파일시스템이면 도우미가 `cross_device`(409)를 주고 복사하지 않는다. 대상이 있으면 덮어쓰지 않는다(`file_exists`). 다른 디스크로 끌어 놓으면 아래 "복사"를 쓴다
- `POST /api/files/delete`는 SMB 휴지통(`.recycle`)도 거치지 않는 영구 삭제다(삭제의 기본은 아래 "휴지통"). `recursive`는 목록에서 폴더(`type`이 `dir`, 심볼릭 링크 아님)인 항목에만 보내고, 그 밖의 항목이 실제로는 비어 있지 않은 폴더면 `not_empty`(409)다. 목록이 낡아 파일로 보인 폴더를 통째로 지우지 않게 하기 위해서다. 도우미는 `fs.remove`를 10분까지 기다리고, 넘으면 일부만 지운 채 `transfer_timeout`이다(다시 지우면 이어서 지운다)
- `GET /api/files/list/{id}/find?name=&sort=&order=&q=`는 보기에서 그 이름의 자리다(`Listing.IndexOf`, 없으면 -1). 만들거나 이름을 바꾼 뒤 다시 받은 목록에서 그 줄을 고를 때 쓰며 도우미를 부르지 않는다
- 바꾼 뒤 프런트는 목록을 `refresh=1`로 다시 연다. 폴더 mtime이 거친 파일시스템에서도 낡은 목록을 다시 쓰지 않게 하기 위해서다

## 복사

- 다른 디스크(도우미의 기준 디렉터리. 홈과 `/srv` 아래 마운트 지점마다 하나, 휴지통 볼륨의 `top`과 같다)로 끌어 놓으면 옮기지 않고 복사한다. 원본은 그대로 둔다
- `POST /api/files/copy {dir, names, to}`(`internal/server/files_copy.go`, 쓰기 라우트): `dir` 안의 이름(512개까지, 새 이름과 같은 검사)을 `to`에 같은 이름으로 복사한다. 이름이 `to`를 품으면(폴더를 자기 안으로) 400이고, 인자 JSON이 도우미 요청 머리에 들어가지 않으면 400이다. 도우미 `fs.copy`(`.claude/docs/helper.md`의 "복사")가 하고, 진행은 요청이 열려 있는 동안 `text/event-stream`(`data:` 줄마다 `api.FilesCopyEvent`, `X-Accel-Buffering: no`)으로 보낸다. 서버에 백그라운드 작업은 없다
  - 시작하기 전의 실패(보안 정책, 범위, 대상이 폴더가 아님)는 보통의 오류 응답이라 `withStepUp`이 그대로 받는다. 첫 진행 뒤에 멈추면 마지막 사건이 `error`(보통의 응답이었다면 받았을 오류와 HTTP 상태, `writeFilesError`를 메모리에 받아 만든다)다. 이름마다의 실패는 결과의 `failed`(API 오류 코드)에 담긴다
  - 브라우저가 요청을 끊으면 도우미 연결이 닫히고, 도우미는 하던 항목의 임시 이름을 지우고 멈춘다(이미 복사한 항목은 남는다)
- 프런트: 탐색기 창이 `startCopy`로 파일 작업 목록에 작업을 더한다(아래 "파일 작업"). 복사가 끝난 뒤 할 일이 있으면 `onSettled`를 넘긴다(디스크 용량 분석이 다른 디스크로 옮길 때 온전히 복사한 원본을 휴지통으로 보낸다. 창을 닫아도 불린다). 계산은 `copyJobs.ts`
  - 이름이 많으면 512개·JSON 40KiB(`goJSONLength`, Go가 쓰는 길이의 상한)씩 요청을 나눈다(`copyChunks`). 진행률은 요청이 하나면 바이트, 여럿이면 끝난 요청 수에 지금 요청의 비율을 더한다. 남은 시간은 요청이 하나일 때만 보인다
  - 요청이 끝날 때마다 대상 폴더를 변경 알림으로 알리고, 취소·실패 뒤에는 2초 뒤 한 번 더 알린다(도우미가 연결이 끊긴 것을 안 뒤에 임시 이름을 지우므로)

## 파일 작업(복사, 올리기)

- 오래 걸리는 전송(복사, 올리기)은 파일 작업 목록(`transferStore.ts`)에 두고 파일 작업 창(셸 앱 `transfers`, `TransfersWindow.tsx`)이 그린다. 탐색기 창마다 상태를 따로 두는 원칙의 예외로 모듈 저장소에 둔다(작업은 그 창을 닫아도 이어지고 작업 창 하나에 모인다). 그 자리의 조작(삭제, 옮기기, 휴지통 작업)은 창의 고르기·목록에 묶여 있으므로 여기에 넣지 않고 창 안 배너(`runOp`)로 둔다. 둘은 진행 부품(`TaskProgress.tsx`의 `ProgressMeter`·`TaskCurrent`, 배너는 `TaskBanner`)과 실패 묶음(`groupFailures` + `FailuresBody`)을 함께 쓴다
- 작업은 종류와 관계없이 하나씩 차례로 한다. 올리기 작업 하나는 한 번에 고른 파일들이고(계산은 `uploadJobs.ts`), 진행률은 취소한 파일을 뺀 바이트다. 속도는 0.5초 간격 지수 평활(`nextRate`)이다
- 작업 창은 작업이 400ms를 넘을 때 열고(앱 목록·바로가기에는 보이지 않는다, `appAccess`), 모두 문제없이 끝나면 스스로 닫는다. 하지 못한 항목·건너뛴 특수 파일·멈춘 오류가 있거나 올리기를 취소해 다시 올릴 파일이 남았으면(`uploadJobs.ts`의 `unfinished`) (금방 끝났어도) 열어 둔다. 작업 창을 닫으면 남은 작업을 취소한다(창 저장소를 구독한다. 닫기 애니메이션 동안 목록이 그대로 보이게 목록은 다음 작업을 더할 때 비운다). 세션 만료(401)와 보안 확인 취소는 알림 대화상자 없이 취소로 두고, 다시 올릴 수 있게 작업 창에 남긴다
- 올리지 못한 파일은 이유별로 묶어 보이고, 끝난 작업에서 다시 올린다(`retryUpload`: 같은 이름이 생긴 파일은 "덮어써서 올리기", 그 밖의 실패와 취소한 파일은 "다시 올리기"). 파일 내용(`File`)은 작업이 목록에 있는 동안 둔다
- 보안 확인 대화상자는 작업을 더한 탐색기 창에 띄우고, 그 창이 닫혔으면 작업 창, 그것도 없으면 바탕화면에 띄운다(`liveScope`). 띄울 곳은 요청을 시작할 때가 아니라 `security_required`를 받은 때 고른다(`withStepUp`에 함수로 넘긴다). 사전 확인 뒤 PUT이 거절되면(그사이 정책이 바뀜) 거절은 본문을 다 보낸 뒤에야 오므로 그사이 탐색기 창이 닫힐 수 있다
- 작업하는 동안 세션 활동(`auth/activity.ts`의 `reportActivity`, 세션 유지기가 60초에 한 번 연장)을 30초마다 알리고 `beforeunload`로 경고한다
- 알림(`transferNotices.ts`, `notifications/notify.ts`의 `notify`): 실패한 작업은 작업마다 오류 알림(동작: 파일 작업 창)을 보낸다. 작업 창이 열렸다가(400ms보다 오래 걸림) 모두 문제없이 끝나 창이 스스로 닫히면 완료 알림을 한 번 보낸다(작업 하나면 종류와 항목 수, 여럿이면 작업 수). 금방 끝난 작업과 취소(세션 만료, 보안 확인 취소 포함)는 알리지 않는다. 의존은 `files/` → `notifications/` 한 방향이다

## 휴지통

- 도우미가 FreeDesktop 휴지통 규격을 trash-put과 같은 곳·형식으로 다룬다(`.claude/docs/helper.md`의 "휴지통"). 서버의 `trash-list`·`trash-restore`·`trash-empty`와 같은 휴지통이다
- 라우트(`internal/server/files_trash.go`): `POST /api/files/trash {path}`(넣기, 보이는 폴더는 `root_folder`), `GET /api/files/trash`(모든 휴지통 항목, 시각은 밀리초), `GET /api/files/trash/volumes`(홈·디스크마다 `home`·`shared`·`own`·`none`), `POST /api/files/trash/restore {trash, name, to}`, `POST /api/files/trash/purge {trash, name}`, `POST /api/files/trash/empty`. 넣을 곳이 없으면 409 `no_trash`
  - 되돌리기는 브라우저가 보낸 `to`(목록의 원래 경로나 같은 폴더의 새 이름)를 `splitNew`·`allowedPath`로 거른 뒤 도우미에 넘긴다. 도우미는 `to`로만 되돌리므로 보이는 폴더 밖으로 되돌리지 않는다
  - 휴지통 경로(`trash`)는 도우미가 직접 찾은 사용자의 휴지통 디렉터리와 같을 때만 받는다
- **디스크 휴지통**: OMV 데이터 디스크 맨 위는 보통 root 소유라 사용자가 `.Trash-<uid>`를 만들 수 없다. 관리자가 설정 앱 서버 페이지(`FilesSection`)에서 디스크마다 "휴지통 만들기"를 누르면 `POST /api/site/files/trash {disk}`(관리자, 디스크는 `MountsUnder`에 있어야 함)가 도우미 root 연산 `trash.prepare`로 맨 위에 `.Trash`(1777)를 만든다. 상승하지 않았으면 `elevation_required`이고 화면이 `requestElevation` 뒤 다시 요청한다. 상태는 `GET /api/site/files/trash`(관리자의 사용자 권한으로 `fs.trashdirs`)
- 프런트 삭제(`FilesWindow`의 `deleteItems`): 지금 폴더의 볼륨(`fetchTrashVolumes` + `paths.ts`의 `volumeOf`)이 `none`이면 영구 삭제 확인(`DeleteBody` `noTrash`), 아니면 시안 S-Delete의 세 단추(영구 삭제… / 취소 / 휴지통으로 옮기기, 휴지통 단추에 포커스)다. Shift+Delete는 영구 삭제 확인으로 바로 간다. 휴지통에 넣지 못한 항목(`no_trash`, `cross_device`)은 `runOp`의 `keep`으로 모아 영구 삭제를 따로 묻는다. 사이드바의 휴지통 항목은 `data-drop-path`가 `TRASH`(`'trash:'`)라 끌어 놓으면 휴지통으로 옮긴다
- **휴지통 보기**(`TrashView.tsx`, 시안 AC-Trash): `FilesWindow`의 `trashOpen`이면 목록 대신 그린다(둘러보던 폴더·기록은 그대로, 뒤로 단추와 사이드바 항목으로 나간다). 모든 휴지통 항목을 지운 시각 순으로 이름·원래 위치·지운 날짜·크기 열에 보이고(`virtual.ts`로 보이는 줄만, `selection.ts`로 고르기), 찾기는 도구 막대 찾기어로 이름을 거른다. 되돌리기·영구 삭제·휴지통 비우기와 정보 패널(원래 위치, 지운 날짜, 보관한 곳)을 둔다. 하나를 되돌릴 때 원래 자리에 같은 이름이 있으면 `askName`(`restore`)으로 새 이름을 묻는다. 휴지통이 없는 보이는 폴더는 위에 알린다
- 휴지통이 바뀌면 변경 알림의 `dirs`에 `TRASH`를 넣는다. 사이드바의 항목 수와 휴지통 보기가 다시 받는다
- **SMB 휴지통**(Samba vfs_recycle, OMV 기본값 `.recycle/%U`·keeptree·versions·touch): 보기·되돌리기·영구 삭제·비우기만 하고 넣지는 않는다(탐색기의 삭제는 FreeDesktop 휴지통). 도우미는 공유 폴더를 모르므로 maru가 볼륨·목록·비우기에 찾을 폴더(`recycleRoots`: 홈과 닿을 수 있는 공유 폴더, 숨긴 공유 폴더는 없음, 비우기는 읽기 전용 공유 폴더도 뺌)를 보내고, 도우미가 그 안의 `.recycle/<사용자 소유 폴더>`를 찾는다(`.claude/docs/helper.md`의 "SMB 휴지통"). OMV SMB 설정(`SMB.getShareList`, 관리자 전용)은 읽지 않는다
  - 항목(`TrashItem.smb`)은 휴지통 안의 폴더가 아닌 것이고 `name`은 휴지통 기준 상대 경로, `path`는 공유 폴더 + 상대 경로(`Copy #N of ` 접두사를 뗌), `deletedAt`은 접근 시각이다. 화면 이름은 `path`의 이름(`paths.ts`의 `trashItemName`), 보관한 곳은 `trashStoreOf`
  - 되돌리기·영구 삭제는 `trash`가 `<폴더>/.recycle/<이름>` 꼴이면 상대 경로 이름(`proto.ValidRelName`)을 받고, 휴지통도 `allowedWritePaths`로 거른다(공유 폴더 안이므로 숨긴 공유 폴더는 `outside_roots`, 읽기 전용은 `share_read_only`)
  - OMV `SMB.emptyRecycleBin`은 쓰지 않는다(관리자 전용, root로 그 공유의 모든 사용자 휴지통을 지운다)
  - 읽기 전용 공유 폴더의 SMB 휴지통 항목은 화면이 되돌리기·영구 삭제를 끄고 비우기 개수에서 뺀다(`paths.ts`의 `trashItemLocked`). 찾을 폴더 목록은 도우미 요청 머리 안에 들도록 1024개·JSON 48KiB에서 자른다

## 창(프런트)

- `src/files/`: `filesNav.ts`(다른 앱에서 폴더를 열고 항목을 고른 채로 탐색기 창 열기, `openFilesAt`), `folderDialog.tsx`·`FolderPicker.tsx`(옮길 폴더를 묻는 공통 대화상자 `askFolder`. 폴더를 고르기만 하고 옮기는 일은 부른 쪽이 한다. 지금은 디스크 용량 분석이 쓴다), `FilesWindow.tsx`(사이드바·도구 막대·상태 표시줄, 상태와 이동, 만들기·이름 바꾸기·삭제·옮기기), `FileList.tsx`(가상 목록과 아이콘 보기, 고르기, 끌어서 옮기기), `SearchView.tsx`(하위 폴더 검색 결과), `viewPrefs.ts`(보기 설정 저장소: 보기 모양, 숨긴 공유 폴더), `InfoPane.tsx`(정보 패널), `openWith.ts`·`openWithStore.ts`·`openWithDialog.tsx`·`OpenWithBody.tsx`(다른 형식으로 열기와 연결), `ConflictBody.tsx`·`conflictDialog.tsx`(이름 충돌), `NameForm.tsx`·`nameDialog.tsx`(이름 입력), `DeleteBody.tsx`(삭제 확인, 하지 못한 항목 안내), `TrashView.tsx`(휴지통 보기), `TransfersWindow.tsx`·`transferStore.ts`(파일 작업 창과 작업 목록), `TaskProgress.tsx`(진행 막대·지금 항목·창 안 진행 배너), `uploads.ts`(올리기 전 이름 확인), `stepUp.ts`(쓰기 요청의 보안 확인), 순수 모듈 `paths.ts`, `copyJobs.ts`, `history.ts`, `virtual.ts`, `pageCache.ts`, `kinds.ts`, `uploadJobs.ts`, `messages.ts`, `selection.ts`, `ops.ts`(Vitest `files.test.ts`)
- 셸 앱이고 창을 여러 개 연다(`multiInstance`). 상태는 창마다 컴포넌트에 두며 모듈 저장소에 두지 않는다. 권한 도우미가 없으면(`capabilities.helper`) 앱은 그대로 보이고 창 안에 못 쓰는 이유를 안내한다(`appAccess`의 `helper_missing`, `AddonUnavailable`). 도우미는 설정되어 있는데 닿지 않거나 티켓이 없으면 창이 `/api/files/roots`의 오류(`helper_unavailable`·`helper_reauth`)를 보인다
- 시안: Design 캔버스의 AC-Main·AC-Selected(정보 패널은 파일을 눌렀을 때만, 폴더는 고르기만), AC-Large(가상 스크롤·자리 표시·위치 말풍선), AC-Large-Sort(날짜순 준비 배너), S-Locked(보안 확인), S-Fallback(대체 안내)
- 틀은 `SidebarLayout`의 `header`(도구 막대)를 쓰고 좁은 기준은 720px다. 정보 패널은 내용 너비 640px 아래(컨테이너 쿼리)에서 목록 위에 덮는다
- 가상 목록: 줄 높이 34px(`virtual.ts`의 `ROW_HEIGHT`, CSS `.files-row`와 맞춤), 스크롤 높이가 800만 px를 넘으면 비율로 줄인다(브라우저 요소 높이 한계). 200줄 페이지를 보기마다 캐시하고(60페이지), 스크롤이 90ms 멈춘 뒤 받는다(동시 2페이지). 받은 페이지는 `useMemo`로 만든 보기별 캐시 객체에 쌓고 `bump`로 다시 그린다. 요청을 끊는 컨트롤러는 마운트마다 effect에서 만든다(StrictMode가 정리를 한 번 더 불러도 끊긴 채 남지 않게)
- `role="grid"` + `aria-rowcount`/`aria-rowindex`, 포커스는 스크롤 영역 하나에 두고 고른 줄을 `aria-activedescendant`로 가리킨다. 화살표·PageUp/Down·Home/End로 고르고 Enter로 열며, Backspace는 상위 폴더다. 키보드로 폴더에 들어가면 새 목록에 포커스를 돌려준다
- 비동기 결과는 요청(뿌리 `try`, 목록 `path`, 정보 패널 `path`)과 함께 상태에 두고, 지금 요청과 다르면 받는 중으로 본다(effect 안에서 상태를 동기로 지우지 않는다, oxlint `set-state-in-effect`)
- **아이콘 보기**(시안의 보기 전환): 도구 줄 오른쪽의 목록/아이콘 단추로 바꾼다. `FileList`의 `mode`가 `grid`면 칸(종류 아이콘 48px + 두 줄 이름, `.files-tile`)을 시각 행으로 묶어 같은 가상 스크롤·페이지 캐시·고르기·끌기를 쓴다(`virtual.ts`의 `gridOf`·`itemRange`·`moveKey`, 칸 너비 104px 이상으로 남는 폭을 나눔, 행 높이 108px). ←/→는 칸, ↑/↓는 행이다. 닫힌 정보 패널은 파일을 고르고 400ms 뒤에 연다(`GRID_PANE_DELAY_MS`, 패널이 열리면 칸이 다시 배치되어 두 번 누르기가 빗나가므로). 열 머리 대신 도구 줄의 정렬 메뉴를 쓰고, `role="listbox"`·`option`이다. 썸네일은 그리지 않는다
  - 고른 보기는 사용자 설정 `PUT /api/preferences/files`(`api.FilesPrefs.View`)에 저장해 새로 여는 창의 기본값으로 쓰고(`viewPrefs.ts`), 이미 열린 다른 창은 바꾸지 않는다. 다른 폴더로 가도 보기는 그대로다
- **사이드바의 숨긴 공유 폴더**: 공유 폴더 항목의 메뉴(`useContextMenuTrigger` 하나, 우클릭·Shift+F10·메뉴 키·터치 길게 누르기, 열 수 없는 항목 포함)에서 "사이드바에서 숨기기"를 고른다. 숨긴 것은 묶음 끝의 접힌 줄(`files-nav-hidden-toggle`, 숨긴 수, 메뉴 "모두 보이기")을 펼치면 들여 쓰고 흐리게 보이며(`files-nav-hidden`) 그 메뉴에서 "사이드바에 보이기"를 고른다. 펼침은 창마다 두고 저장하지 않으며, 그 줄을 눌러도 덮어 연 사이드바를 닫지 않는다(`SidebarLayout`의 `navItems`). 나누기는 그릴 때만 한다(`paths.ts`의 `splitShares`). 지금 보고 있는 공유 폴더를 숨겨도 그 자리에 머물고, 처음 여는 폴더는 숨기지 않은 뿌리를 먼저 고른다. 모두 숨겨도 `files.nav.noShares` 안내는 나오지 않는다(거르기 전 목록으로 판단)
  - 저장소(`viewPrefs.ts`)는 보기 모양과 달리 열린 모든 창에 바로 적용한다. 백엔드가 `files` 설정 전체를 바꾸므로 보기·숨긴 목록 어느 쪽을 바꾸든 두 값을 함께 보낸다. 불러오기 전(`ready` 아님)에는 바꾸지 않고 메뉴 항목도 비활성이다. `load(user)`는 다른 사용자면 받기 전에 비우고, 처음 불러오기를 마치기 전(`settled` false)에는 창이 공유 폴더 묶음을 그리지 않는다(숨긴 폴더가 잠깐 보였다 사라지지 않게). 불러오지 못하면 모두 보인다
- 쓰기 요청(이름 대화상자, `runOp`의 항목, 올리기, 휴지통 작업)은 `stepUp.ts`의 `withStepUp`으로 보낸다. `security_required`면 창을 잠그지 않고 확인 대화상자(`requestStepUp`, 동시에 막힌 요청은 대화상자 하나를 함께 쓴다)를 띄운 뒤 한 번 다시 한다. 창 전체의 확인 화면(`SecurityGate`)은 뿌리·목록이 막혔을 때(읽기까지 막는 정책)만 보이고, 뿌리를 처음 받기 전에는 창을 비워 둔다. 정보 패널·미리보기 창·검색은 각자 `security_required`를 받으면 확인 단추(검색은 대화상자)를 보이고 확인 뒤 다시 받는다

## 고르기와 작업(프런트)

- **고르기**(`selection.ts`): 보기 안 자리의 구간(`spans`)과 기준(`anchor`), 위치(`focus`)다. 누르기, Ctrl(⌘)·Shift·Ctrl+Shift 누르기, Shift+화살표, Ctrl+A로 고르고 Esc나 빈 곳 누르기로 지운다. 보기·목록이 바뀌면 지운다. 받지 않은 줄까지 고를 수 있으므로 작업할 때 `FileListHandle.items`가 받은 줄은 그대로 쓰고 빠진 구간은 이름만(`names=1`, 2000개씩) 받아 채운다. 이름이 UTF-8이 아닌 항목은 경로로 가리킬 수 없어 작업에서 뺀다
- 정보 패널은 하나만 골랐고 그 줄이 파일일 때만 연다(여러 개를 고르거나 고르기를 지우면 닫는다). 패널의 이름 바꾸기·삭제 단추는 패널의 파일에 한다
- 메뉴(`FilesWindow`의 `menuItems`): 줄은 (하나일 때) 열기 또는 (열 형식이 있으면) 미리보기·(파일이면) 다른 형식으로 열기 ▸·내려받기 / 이름 바꾸기(F2) / 삭제…(Delete, 여럿이면 "항목 N개 삭제…") / (파일 하나) 정보, 빈 곳은 폴더 만들기·올리기·모두 선택·새로 고침이다. 고르지 않은 줄에서 열면 그 줄 하나를 고른다. 쓸 수 없는 폴더에서는 비활성 이유로 "쓰기 권한 없음"을 보인다
- 이름 대화상자(`NameForm`)는 `PasskeyAdd`처럼 대화상자 안에서 요청하고 실패(`ops.ts`의 `opErrorKey`)를 입력란 아래에 보인다. 처음 포커스를 받을 때 이름 바꾸기는 확장자 앞까지(`stemLength`) 고른다. 새 폴더 이름은 `find`로 "새 폴더", "새 폴더 (2)"…에서 없는 것을 고른다
- 여러 항목 작업(삭제, 옮기기, 휴지통 넣기·되돌리기·영구 삭제·비우기, `ops.ts`의 `RunOp`)은 `runEach`로 하나씩 차례로 한다(도우미의 사용자당 동시 연산 4개 안에서 목록에 자리를 남긴다). 300ms가 지나도 끝나지 않으면 진행 배너(지금 항목 이름과 함께)와 "중지"(하던 항목까지 하고 멈춤)를 보이고, 하지 못한 항목은 이유별로 묶어(`groupFailures`) 알린다. 세션이 끝났거나(401) 보안 확인을 취소했거나 `stopOn`이면 남은 항목도 안 되므로 멈춘다. 옮기기는 미리 알지 못한 `cross_device`(같은 기준 안의 다른 마운트)를 만나면 거기서 멈추고 그 항목부터 복사로 넘긴다
- **끌어서 옮기기·복사하기**(`useRowDrag.ts`, 목록과 검색 결과가 함께 쓴다): HTML5 끌기는 `nativeGuard`가 `dragstart`에서 막으므로 포인터로 한다(마우스·펜만. 터치는 스크롤·길게 누르기 메뉴와 겹친다). 누른 줄에서 6px 넘게 움직이면 그때 pointer capture를 잡는다(그냥 누르기의 click은 줄로 간다). 고르지 않은 줄을 끌면 그 줄 하나를 고르되 정보 패널은 열지 않는다(끄는 도중 목록 폭이 바뀌면 놓을 곳이 움직인다)
  - 놓을 곳은 `elementFromPoint` + `[data-drop-path]`(폴더 줄, 경로 단계, 사이드바 항목, 다른 탐색기 창의 것 포함)다. 목록 자신(`.files-list`)도 쓸 수 있는 폴더면 그 폴더를 가리키므로, 다른 창의 빈 곳이나 파일 줄에 놓으면 그 창의 폴더로 간다(목록 둘레에 점선으로 표시). 지금 폴더와, 끄는 폴더 자신·그 안은 놓을 곳이 아니다. 표시(`DROP_TARGET`)와 이름표(`.files-drag-ghost`, body에 붙이고 포인터를 받지 않음)는 렌더 없이 DOM으로 바꾼다
  - 놓으면 할 일은 창의 `dropMode`(`copyJobs.ts`)가 정하고 이름표에 "옮기기"·"복사"·"휴지통으로"로 보인다. 원본 폴더와 대상이 다른 디스크(휴지통 볼륨의 `top`이 다름)면 복사, 같으면 옮기기다. 옮기기·휴지통은 원본 폴더에 쓸 수 있어야 하므로 읽기 전용 폴더에서도 끌 수 있지만 다른 디스크로만 놓인다. 볼륨을 받지 못했으면 옮겨 본다
  - 목록 위·아래 32px 띠에서는 스크롤하고, Esc나 창 포커스를 잃으면 취소한다. 끌기를 끝낸 뒤 따라오는 click 하나는 무시한다(Esc로 취소하면 놓기 전에 끝나므로 다음 누름까지 남긴다)
- **바깥 파일 끌어 놓기**: `.files-content`가 `dragover`·`drop`을 받는다(`nativeGuard`는 `dragstart`만 막는다). 폴더 줄 위면 그 폴더, 아니면 지금 폴더(쓸 수 있을 때, 목록 자신의 `data-drop-path`는 폴더 줄로 보지 않는다)에 올린다(`uploadFiles`). 폴더(`webkitGetAsEntry().isDirectory`)는 아직 올리지 않고 이름을 알린다
- **창 사이 변경 알림**(`ops.ts`의 `notifyFilesChanged`·`onFilesChanged`): 창마다 상태를 따로 두므로 모듈 저장소 대신 알림만 나눈다. 바뀐 폴더(`dirs`)를 보거나 없어진 경로(`gone`) 아래를 보는 창이 목록을 다시 열고, 없어진 파일의 정보 패널을 닫는다. 올리기가 끝날 때도 같은 알림을 쓴다
  - 같은 세션의 목록 캐시는 경로마다 하나라 여러 창이 함께 `refresh=1`로 읽으면 서로 밀어내고(410) 고르기를 잃는다. 그래서 바꾼 창(`origin`)만 바로 새로 읽고(`refreshed`), 같은 폴더를 보는 다른 창은 300ms 뒤 `refresh` 없이 그 목록을 함께 쓴다. 만든 항목 고르기(`pendingSelect`)는 `listing_expired`면 다음 목록에서 다시 찾는다

## 테스트

- Go: `internal/files`(정렬, 스냅숏 해석 8.0·8.1+, 보기·찾기·자리, 캐시 상한·유휴), `internal/server/files_test.go`(`envOptions{files: true}`가 가짜 도우미 디스크를 디스크·`FilesSrvDir`로 둔다: 뿌리·스냅숏·관리자 로그인 갱신, 범위 밖 403, 목록·범위·prepare·find·410, 내려받기 헤더·Range·If-Range, 올리기 형식·길이·이름·덮어쓰기, 만들기·이름 바꾸기·옮기기(같은 디스크, 홈으로는 `cross_device`)·삭제(`not_empty`)와 `root_folder`(디스크 최상위 보기 포함), 보안 정책)
- Go(휴지통): `TestFilesTrash`(홈·디스크 휴지통, 볼륨 종류, 되돌리기 범위·충돌, 영구 삭제, 비우기), `worker/recycle_test.go`·`TestFilesTrashSMB`(SMB 휴지통 찾기·링크 거절·상한, 되돌리기와 빈 폴더 정리, 이름 검사, 숨긴·읽기 전용 공유 폴더, 비우기), `TestSiteTrashPrepare`(관리자, 상승 필요, 만든 뒤 `.Trash/<uid>`), `TestFilesSecurityWritesOnly`·`TestFilesScopeChangeNeedsStepUp`(쓰기 전용 범위)
- Go(올리기): `TestFilesUploadCheck`(가드·이름·범위, 만들지 않음), `TestDrainRejected`(남은 본문을 받는 양과 상한, 다 받으면 연결 유지, 성공·본문 뒤 오류는 그대로), `TestFilesUploadEarlyRejectNoReset`(본문을 끝까지 보내는 클라이언트가 실제 TCP에서 RST 없이 403을 받음, 루프백 버퍼보다 큰 32MiB)
- Go(복사): `worker/copy_test.go`(다른 디스크로 파일·폴더·링크, 특수 파일 건너뛰기, 시각·실행 비트, 이름마다의 실패, 시작 전 실패, 끊으면 임시 이름 지우기), `TestFilesCopy`(사건 흐름, 같은 이름, 시작 전 오류 응답, 인자 크기)
- Go(3단계): `TestPreviewType`·`TestSniffPreviewType`·`TestPreviewHeaders`·`TestFilesPreview`(형식·CSP·inline·범위, `as`로 고른 형식과 내용으로 정한 형식의 범위 요청, 모르는 `as` 400), `TestSetOpenWithPrefs`·`TestStoreOpenWith`(연결 저장, 탐색기 보기 저장과 서로 지우지 않음, 모양 거절), `worker/search_test.go`(찾기, 링크 안 따라감, 상한·묶음, 거절, 읽지 못한 폴더, 끊으면 멈춤), `TestFilesSearch`(사건 흐름, 시작 전 오류), `TestParseSharesPrivileges`·`TestShareAccess`(권한 해석·계산), `TestRootsFollowPrivileges`(도우미 없이 뿌리·숨김·읽기 전용), `TestFilesFollowPrivileges`(숨김 403, 읽기 전용 쓰기 거절, 디스크 최상위 보기·검색, 끄기), `TestSetFilesPrefs`(보기, 숨긴 공유 폴더 목록과 그 상한·빈 값·길이·중복 거절), `TestStoreFiles`(숨긴 목록 복사)
- Vitest: 고르기 구간, 새 이름 검사·확장자 앞 고르기, 아이콘 보기 배치·키 이동, 보기 설정 저장소(숨긴 공유 폴더 바꾸기와 두 값 함께 저장, 다른 사용자면 비우기), `splitShares`, `isFilesPrefs`(`client.test.ts`), `previewKind`, 다른 형식으로 열기와 연결(`openWith.test.ts`: `openableFile`, `resolveKind`, 열쇠, `withRule`, `parseExt`, 하위 메뉴, 열기 항목, 연결 저장소), 텍스트 보기(`viewer/formats/text/text.test.ts`), 이전·다음 파일(`viewer/siblings.test.ts`), 작업 항목(`entries.test.ts`: 폴더별로 나누기, 함께 고른 폴더 안의 항목 빼기, 없어진 항목 빼기, 여러 폴더의 `entriesDrop`), 미리보기 주소의 `as`(`client.test.ts`), 검색 사건 읽기·미리보기 범위(`client.test.ts`), `moveAllowed`, `volumeOf`, `runEach` 중지·실패 묶기, 변경 알림, 끌어 놓기의 할 일(`dropMode`), 복사 요청 나누기·진행률·속도, 올리기 작업(차례, 다시 올리기·덮어쓰기, 멈추기, 양), 복사 응답 사건 읽기와 올리기 사전 확인(거절하면 본문을 보내지 않음, `client.test.ts`)
- 브라우저(복사): 가짜 홈과 가짜 디스크는 기준 디렉터리가 달라 홈 ↔ 디스크가 복사다. 작업 창을 보려면 파일 수만 개짜리 폴더를 쓴다(큰 파일 하나는 로컬 디스크에서 금방 끝난다)
- 브라우저(휴지통): 가짜 디스크 맨 위(`helper-root/srv/disk1`)는 개발 사용자 소유라 처음에는 `own`이다. `none`(휴지통 없음 안내)은 맨 위를 잠시 `chmod 0555`로 바꿔 보고, 디스크 휴지통 만들기는 상승할 수 있는 `totp`로 확인한다. 서버의 `trash-list --trash-dir=<휴지통>`으로 형식 호환을 볼 수 있다
- `make dev-fake`: 가짜 OMV가 가짜 도우미 디스크(`helper-root/srv/disk1`)에 합성 파일과 공유 폴더(문서, 미디어, 사진, 관리, 폴더 없는 백업, 루트 파일시스템의 kvm)를 만든다(`cmd/fakeomv/files.go`). 문서·미디어에는 SMB 휴지통(`.recycle/user`, 한쪽이라도 `.recycle`이 있으면 다시 만들지 않음)을 둔다. 공유 폴더 권한 따르기를 켜면 `user`에게 사진은 읽기 전용, 관리는 보이지 않는다. `FAKEFILES_LARGE=<n>`이면 사진/휴대폰 백업에 빈 파일 n개를 만든다. maru는 개발 전용 환경 변수 `MARU_DEV_FILES_SRV`(플래그·가동 설정 목록에 넣지 않음)로 그 아래 폴더를 디스크로 본다
- 브라우저: Playwright 컨테이너는 문자셋 때문에 한글 이름 내려받기를 `download`로 저장한다(Blob도 같다). 한글 파일 이름은 실제 브라우저에서 확인한다
  - 끌어서 옮기기는 `page.mouse`(down → 여러 단계 move → up)로, 바깥 파일 끌어 놓기는 페이지 안에서 `DataTransfer`에 `File`을 넣어 `dragover`·`drop` 이벤트를 보내 확인한다
