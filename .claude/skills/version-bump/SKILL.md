---
name: version-bump
description: 마루 NAS의 버전을 올린다. backend/config의 Version 상수를 바꾼 버전 커밋을 main에 병합하고 v버전 태그를 붙여 push하며, 사용자가 요청할 때만 stable 브랜치와 GitHub Release까지 반영한다. 번호를 주지 않으면 다음 alpha, 정식, 메이저·마이너·패치 중 무엇을 올릴지 제안한다. "버전 올려줘", "0.10.1로 올려", "패치 버전 내줘", "알파 올려줘", "정식으로 내자", "다음 버전 내자", "릴리스해줘", "stable에 반영해줘", "태그 붙여서 올려줘", "bump the version"처럼 버전 번호·버전 태그·stable·릴리스를 바꾸는 요청이면 이름을 말하지 않아도 이 스킬을 쓴다. 정보 페이지의 버전 표시 같은 코드 수정이나 지금 버전을 묻기만 하는 질문에는 쓰지 않는다.
---

# 버전 올리기

`CLAUDE.md`의 "버전"이 기준(마이너·패치를 고르는 법, 태그와 `stable`의 원칙)이다. 이 스킬은 그 절차를 실제로 하는 순서와, 이 저장소에서 정한 선택을 적는다.

## 정해 둔 것

- **로컬 검사·빌드를 하지 않는다.** 버전 커밋은 `Version` 상수 한 줄만 바꾸므로 `make check`, `make build`, 워크트리의 서브모듈·`npm ci` 준비를 모두 건너뛴다(`CLAUDE.md` "작업 방식"의 커밋 전 검사의 예외). 그 대신 push한 뒤 그 커밋의 CI 결과를 끝까지 확인한다. 태그는 CI보다 먼저 올라가므로, 이 CI는 그 버전을 `stable`로 내보내도 되는지 정하는 유일한 검사다.
- **접미사는 `-alpha.N`만 쓴다.** 순서는 alpha → beta → rc → 정식(접미사 없음)이고 코드는 넷을 모두 비교하지만(`backend/config`의 `ReleaseVersion`), `beta`·`rc`는 사용자가 쓰자고 할 때까지 제안하지 않는다.
- **태그는 버전 커밋마다 붙인다(alpha 포함).** 주석 태그 `v<버전>`을 붙이고 `main`과 함께 push한다.
- **`stable` 이동과 GitHub Release는 사용자가 요청할 때만 한다.** 같은 요청에 들어 있거나("올리고 stable에도 반영해줘", "릴리스해줘") 나중에 따로 요청할 때다("stable에 반영해줘"). 요청이 없으면 `stable`은 이전 릴리스에 그대로 둔다. 안정 채널 설치는 `stable`을 따르므로, 이 둘은 사용자에게 버전을 내보내는 일이다. 대상은 정식 버전뿐이고, alpha는 `stable`에 넣지 않는다.
- **버전을 올려 달라는 요청은 버전 커밋을 `main`에 병합하는 승인이다.** 버전 커밋은 `main`에 있어야 태그와 `stable`이 가리킬 수 있기 때문이다. 다만 push와 태그는 되돌릴 수 없으므로 "5. push"에서 한 번 묻는다.
- **클라우드 세션(`CLAUDE_CODE_REMOTE=true`)에서는 하지 않는다.** 그곳에서는 `main` push와 태그 push가 막혀 있다(`.claude/rules/cloud.md`). 로컬 세션에서 하라고 안내하고 멈춘다.

## 1. 상태 확인

- `git fetch origin` 뒤에 다음을 본다.
    - `git log --oneline main..origin/main`이 비어 있어야 한다. 원격이 앞서 있으면 멈추고 알린다(주 체크아웃의 `main`을 먼저 맞춰야 한다).
    - `git log --oneline origin/main..main`에 커밋이 있으면 버전 커밋과 함께 올라가므로 목록을 사용자에게 알린다.
    - 지금 버전은 `backend/config/version.go`의 `Version`, 이전 버전 태그는 `git describe --tags --abbrev=0 --match 'v*' main`이다(이전 정식 태그는 `--exclude 'v*-*'`를 더한다).
    - `gh run list --branch main --workflow CI --limit 3`로 `main` 끝 커밋의 CI를 본다. 실패했으면 그 위에 버전을 올리지 말고 알린다.
- 이전 태그 이후 커밋이 없으면 올릴 것이 없다고 알리고 멈춘다.
- 새 버전을 정한다. 어느 경우든 새 번호는 지금 버전보다 높아야 하고, 같은 이름의 태그가 로컬(`git tag -l`)과 원격(`git ls-remote --tags origin`)에 없어야 한다.
    - 사용자가 번호를 주면("0.10.1로 올려") 그대로 쓴다.
    - 번호를 주지 않았으면 무엇을 올릴지 제안하고, 사용자가 고른 뒤에 2부터 진행한다. 버전 번호는 태그로 남아 되돌릴 수 없으므로 Claude가 혼자 정하지 않는다.
        - 지금 버전이 alpha면(0.11.0-alpha.1) 후보는 다음 alpha(0.11.0-alpha.2)와 정식(0.11.0)이다. 정식은 `stable`로 내보낼 만큼 모였는지 사용자가 정하므로 다음 alpha를 추천한다. 패치로 시작한 alpha에 새 기능이 들어와 마이너로 바꿔야 하면 그 점을 알린다.
        - 지금 버전이 정식이면 아래 기준으로 종류를 고르고, 그 번호의 첫 alpha(0.11.0-alpha.1)와 바로 정식(0.11.0) 중 무엇으로 낼지도 함께 묻는다. 변경을 더 모을 예정이면 alpha를 추천한다.
        - `git log --oneline <이전 정식 태그>..main`을 `CLAUDE.md` "버전"의 기준(업그레이드할 때 사용자가 할 일이 있는지)으로 보고 하나를 추천한다. 새 기능·앱, 플래그·설치 설정 추가, 상태 디렉터리 형식 변경, 프록시 설정·지원 OMV 버전 변경이 하나라도 있으면 마이너, 버그 수정·번역·문구·문서뿐이면 패치다. 메이저는 `0.y.z`에서는 `1.0.0`이다(설치·업그레이드 방법과 상태 디렉터리 형식의 호환을 약속할 때). `1.0.0` 이후에는 호환을 깨는 변경이 있을 때다.
        - 세 후보를 실제 번호로 보여 준다(지금 0.10.0이면 메이저 1.0.0, 마이너 0.11.0, 패치 0.10.1). 추천을 첫 선택지로 두고, 추천의 근거가 된 커밋 몇 개를 함께 적는다. 메이저는 변경 내용만으로 추천하지 않고, 사용자가 고를 수 있는 후보로만 보인다.
        - 질문은 선택지 버튼으로 묻는다(데스크톱 앱이면 `wrap_up`의 질문과 버튼, 아니면 `AskUserQuestion`). 답을 받기 전에는 브랜치를 만들거나 파일을 바꾸지 않는다.
    - 종류만 말했으면("패치 버전 내줘", "알파 올려줘") 그 종류로 번호를 계산한다. 변경 내용이 그 종류의 기준과 맞지 않으면(패치를 요청했는데 새 기능이 있다) 진행하기 전에 그 점을 알리고 확인한다.

## 2. 함께 맞출 것

- **`installer/internal/setup/upgrade_list.go`**: 규칙상 `manualUpgrades`의 `Below`와 `upgradeNotes`의 `Since`는 버전을 올리기 전에 "다음에 올릴 버전"으로 접미사까지 미리 적어 둔다(`.claude/rules/installer.md`). `git diff <이전 태그>..main -- installer/internal/setup/upgrade_list.go`로 이번에 더한 항목을 찾고, 그 버전이 새 버전과 다르면(0.11.0-alpha.2로 적었는데 0.10.1을 내는 경우 등) 새 버전으로 맞출지, 번호를 다시 고를지 사용자에게 묻는다. 어긋난 채로 내면 업그레이드 계획이 수동 재설치를 잘못 안내한다. 이미 낸 alpha로 적힌 항목은 정식을 낼 때 고치지 않는다(그 alpha를 설치한 곳에는 더 안내하지 않고, 이전 정식에서 올라오는 곳에는 안내한다). 고치면 버전 커밋에 함께 넣는다.
- **업그레이드 안내 재료**: 이전 태그와 비교해 두 `go.mod`의 go 지시어, `frontend/package.json`의 `engines.node`, 아이콘 서브모듈 커밋(`git diff <이전 태그>..main --submodule=short`)이 바뀌었는지, 위 두 목록에 항목이 있는지 본다. 커밋 메시지와 릴리스 노트의 업그레이드 문장에 쓴다.
- `Version`을 바꾸면 OMV User-Agent가 바뀌어 업그레이드한 뒤 모든 사용자가 다시 로그인한다(`version.go`의 주석). 릴리스 노트에 적는다.

## 3. 버전 커밋

- 브랜치는 `CLAUDE.md` "작업 방식"대로 만든다. 주 체크아웃(`git worktree list --porcelain`의 첫 항목)에서 `git worktree add -b chore/version-<버전> .claude/worktrees/version-<버전> main`으로 만들고 들어간다. 앱이 만든 워크트리에서 시작한 세션이면 그 브랜치를 쓰되, 브랜치가 `main`과 같은 커밋이어야 한다. 버전과 상관없는 커밋이 있으면 멈추고 묻는다.
    - 검사·빌드를 하지 않으므로 서브모듈·`npm ci` 준비도 하지 않는다.
- `backend/config/version.go`의 `const Version = "…"` 한 줄만 바꾼다. 테스트에 있는 `"0.3.1"` 같은 버전 문자열은 픽스처이므로 건드리지 않는다.
- 커밋 메시지는 한국어로 쓰고, 이전 버전 커밋(`git log --grep '^버전 ' -1`)과 같은 형식을 따른다.

```text
버전 <버전>

<이전 태그> 이후의 변경(정식 버전이면 이전 정식 태그 이후를 모두 묶는다):

- <기능이나 앱>: <생기거나 바뀐 것>
- ...
- 그 밖: <작은 수정을 한 줄로>

<업그레이드할 때 할 일. 없으면 "업그레이드할 때 따로 할 일은 없다."와 근거(도구 버전 그대로 등)>

<시스템이 알려 준 Co-Authored-By 줄>
```

- 커밋을 하나씩 옮기지 말고 기능별로 묶는다. 사용자에게 보이는 변화가 없는 커밋(규칙·설계 문서, 리팩터링, 되돌린 커밋, 테스트만)은 뺀다.

## 4. main 병합과 태그

- 병합 직전에 주 체크아웃을 다시 본다. `git -C <주 체크아웃> status -sb`, 그리고 `git rev-parse main`이 버전 커밋의 부모인지 확인한다. 그사이 `main`이 움직였으면 rebase하고 1의 확인을 다시 한다.
- `git -C <주 체크아웃> merge --ff-only <브랜치>`로 병합한다. `EnterWorktree`로 들어간 세션은 `ExitWorktree`(keep)로 돌아간 뒤 주 체크아웃에서 `git merge --ff-only <브랜치>`를 한다.
- `git tag -a v<버전> -m "v<버전>" main`으로 태그를 붙인다. `git cat-file -t v<버전>`이 `tag`이고, `git rev-parse main 'v<버전>^{}'`의 두 값이 같아야 한다.
- 워크트리 정리는 `CLAUDE.md` "작업 방식"을 따른다.

## 5. push

- 요청에 push나 릴리스가 이미 들어 있지 않으면, 새 버전과 올라갈 커밋·태그를 보여 주고 push해도 되는지 한 번 묻는다. 붙인 태그는 옮기지 않으므로 push한 버전 번호는 되돌릴 수 없다. `stable` 반영도 요청받았다면 같은 질문에 함께 담는다.
- `git push origin main v<버전>`으로 올리고, 원격에서 `git ls-remote --tags origin 'v<버전>*'`로 태그를 확인한다.
- 올린 커밋의 CI를 기다린다. `gh run list --commit <해시> --workflow CI`로 실행을 찾고 `gh run watch <id> --exit-status`를 백그라운드로 돌린다.
- CI가 실패하면 알리고, `stable` 반영을 요청받았더라도 거기서 멈춘다. 이미 올린 태그는 지우거나 옮기지 않는다. `main`에서 고친 뒤 버전을 새로 내고(alpha면 N을, 정식이면 패치를 올린다), 실패한 버전은 `stable`로 내보내지 않는다.

## 6. stable 반영 (요청할 때만)

- 대상은 이번에 올린 버전이나 사용자가 정한 버전이다. 따로 요청받았으면 가장 최근 정식 태그(`git tag -l 'v*' --sort=-v:refname | grep -v -e '-' | head -1`)이고, 그 태그가 `origin/main`에 있어야 한다(`git merge-base --is-ancestor v<버전> origin/main`).
    - alpha를 `stable`에 반영해 달라고 하면 옮기지 말고, 정식으로 낼지 묻는다.
    - git의 버전 정렬은 기본으로 `v0.11.0-alpha.1`을 `v0.11.0`보다 높게 둔다. 프리릴리스까지 늘어놓을 때는 `git -c versionsort.suffix=-alpha -c versionsort.suffix=-beta -c versionsort.suffix=-rc tag -l 'v*' --sort=-v:refname`을 쓴다.
- 그 커밋의 CI가 성공했는지 확인한다(`gh run list --commit <해시> --workflow CI`). 아직 돌고 있으면 기다리고, 실패했거나 실행이 없으면 멈추고 알린다. 로컬 검사를 하지 않으므로 이 확인 없이 `stable`을 옮기지 않는다.
- 옮기기 전에 이전 릴리스 태그를 적어 둔다: `git tag --points-at origin/stable`.
- `git merge-base --is-ancestor origin/stable v<버전>`이 성공해야 한다. `stable`은 앞으로만 간다. 실패하면 멈춘다.
- `git branch -f stable v<버전>` 뒤 `git push origin stable`. `git rev-parse origin/stable 'v<버전>^{}'`의 두 값이 같은지 본다.
- `stable` push가 시작한 문서 사이트 배포(`Documentation` 워크플로)를 기다려 성공을 확인한다.

## 7. GitHub Release (stable 반영과 함께)

- `gh release create v<버전> --verify-tag --title "v<버전>" --latest --notes-file <노트 파일>`. 노트 파일은 scratchpad에 쓰고 커밋하지 않는다.
- 범위는 이전 릴리스(옮기기 전 `stable`의 태그)부터 이번 버전까지다. 그 사이에 `stable`로 내보내지 않은 버전 태그(alpha 포함)가 있으면 그 변경도 넣고, 묶은 버전을 한 줄로 밝힌다.
- 형식:
    - 영어를 먼저, 한국어를 뒤에 두고 `---`로 나눈다. 한국어는 사용자 문서처럼 합니다체로 쓴다.
    - 맨 위에 언어 이동 링크(`[English](#…) · [한국어](#…)`)를 두지 않는다. Release 페이지에서는 제목 앵커 링크가 동작하지 않는다. 본문 안에서도 같은 페이지의 `#…` 링크는 쓰지 않는다.
    - 각 언어는 `## What's new since v<이전>` / `## v<이전> 이후의 변경` 아래 기능별 목록, 그다음 `## Upgrading` / `## 업그레이드` 순서다.
    - 앱·화면 이름은 영어는 `frontend/src/i18n/locales/en.json`, 한국어는 `ko.json`의 문구에 맞춘다(Container Manager, System Updates, Disk Health, Files 등).
    - 문서 링크는 태그 기준의 GitHub 파일 주소로 건다: `<origin의 GitHub 주소>/blob/v<버전>/docs/en/<페이지>.md`, 한국어는 `docs/ko/`. 이 주소에 붙인 문서 안 제목 앵커(`upgrade.md#update-channel`)는 GitHub 문서 화면에서 동작하므로 써도 된다.
    - 업그레이드 절에는 할 일(없으면 없다고), 바뀐 도구 버전, 다시 로그인해야 한다는 점을 적는다.
- 만든 뒤 `gh release list --limit 2`로 `Latest` 표시를 확인한다.

## 마치며 알릴 것

- 새 버전, 커밋 해시, 태그, push한 것, CI 결과를 알린다. `stable`에 반영했으면 Release 주소와 문서 배포 결과도 알린다.
- `stable` 반영을 요청받지 않았으면 `stable`과 Release는 이전 릴리스에 그대로 있다고 밝히고, 나중에 "stable에 반영해줘"로 이 버전을 내보낼 수 있다고 알린다.
