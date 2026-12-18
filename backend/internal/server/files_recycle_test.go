package server

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"maru/backend/internal/api"
	"maru/backend/internal/omv/omvfake"
)

// SMB 휴지통(.recycle): 보이는 공유 폴더와 홈의 것만 목록에 보이고, 공유 폴더 권한 따르기의 읽기 전용 공유 폴더에서는
// 되돌리거나 지우지 않는다.
func TestFilesTrashSMB(t *testing.T) {
	e := newFilesEnv(t, envOptions{})
	e.fake.SetVersion(omvfake.Version85)
	d := omvfake.DefaultPluginData()
	d.SharedFolders = []omvfake.SharedFolder{
		{UUID: "u-media", Name: "media", MountDir: e.disk, RelDirPath: "media/", Privileges: []omvfake.Privilege{
			{Type: "user", Name: "user", Perms: 5}, {Type: "user", Name: "admin", Perms: 7}}},
		{UUID: "u-docs", Name: "docs", MountDir: e.disk, RelDirPath: "docs/", Privileges: []omvfake.Privilege{
			{Type: "group", Name: "users", Perms: 0}}},
		{UUID: "u-open", Name: "open", MountDir: e.disk, RelDirPath: "open/"},
	}
	e.fake.SetPluginData(d)
	e.file("media/.recycle/user/영화/a.mkv", "a")
	e.file("docs/.recycle/user/secret.txt", "s")
	e.file("open/.recycle/user/sub/Copy #1 of c.txt", "c")
	e.file("open/.recycle/user/d.txt", "d")
	admin := e.browser()
	admin.login("admin", "admin")
	decode[api.FilesSettings](t, admin.do(http.MethodPost, "/api/site/files/refresh", struct{}{}))
	user := e.browser()
	user.login("user", "user")
	home := e.helper.Home("user")
	if err := os.MkdirAll(home+"/.recycle/user", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(home+"/.recycle/user/h.txt", []byte("h"), 0o644); err != nil {
		t.Fatal(err)
	}
	media, docs, open := e.disk+"/media", e.disk+"/docs", e.disk+"/open"

	names := func() []string {
		list := decode[api.FilesTrashList](t, user.do(http.MethodGet, "/api/files/trash", nil))
		var out []string
		for _, it := range list.Items {
			if !it.SMB {
				t.Fatalf("not smb: %+v", it)
			}
			out = append(out, filepath.Join(it.Trash, it.Name)+" <- "+it.Path)
		}
		slices.Sort(out)
		return out
	}
	want := []string{
		docs + "/.recycle/user/secret.txt <- " + docs + "/secret.txt",
		home + "/.recycle/user/h.txt <- " + home + "/h.txt",
		media + "/.recycle/user/영화/a.mkv <- " + media + "/영화/a.mkv",
		open + "/.recycle/user/d.txt <- " + open + "/d.txt",
		open + "/.recycle/user/sub/Copy #1 of c.txt <- " + open + "/sub/c.txt",
	}
	slices.Sort(want)
	if got := names(); !slices.Equal(got, want) {
		t.Fatalf("items = %q", got)
	}
	if v := decode[api.FilesTrashVolumes](t, user.do(http.MethodGet, "/api/files/trash/volumes", nil)); v.Items != 5 {
		t.Fatalf("count = %d", v.Items)
	}

	decode[api.FilesSettings](t, admin.do(http.MethodPut, "/api/site/files", api.FilesSettingsRequest{FollowPrivileges: new(true)}))
	// 거부된 공유 폴더(docs)의 휴지통은 보이지 않는다.
	if got := names(); !slices.Equal(got, slices.DeleteFunc(slices.Clone(want), func(s string) bool { return strings.HasPrefix(s, docs+"/") })) {
		t.Fatalf("items with privileges = %q", got)
	}

	restore := func(trash, name, to string) *http.Response {
		return user.do(http.MethodPost, "/api/files/trash/restore", api.FilesTrashRestoreRequest{Trash: trash, Name: name, To: to}).Result()
	}
	purge := func(trash, name string) *http.Response {
		return user.do(http.MethodPost, "/api/files/trash/purge", api.FilesTrashItemRequest{Trash: trash, Name: name}).Result()
	}
	wantResp := func(r *http.Response, status int) {
		t.Helper()
		if r.StatusCode != status {
			t.Fatalf("status = %d, want %d", r.StatusCode, status)
		}
	}
	// 읽기 전용 공유 폴더의 휴지통은 되돌리거나 지우지 않는다(되돌릴 곳이 다른 공유 폴더여도).
	wantResp(restore(media+"/.recycle/user", "영화/a.mkv", media+"/a.mkv"), http.StatusForbidden)
	wantResp(restore(media+"/.recycle/user", "영화/a.mkv", open+"/a.mkv"), http.StatusForbidden)
	wantResp(purge(media+"/.recycle/user", "영화/a.mkv"), http.StatusForbidden)
	wantResp(purge(docs+"/.recycle/user", "secret.txt"), http.StatusForbidden)
	// 이름 꼴: SMB 휴지통만 상대 경로를 받는다.
	wantResp(purge(open+"/.recycle/user", "../user/d.txt"), http.StatusBadRequest)
	wantResp(purge(home+"/.local/share/Trash", "a/b"), http.StatusBadRequest)

	wantResp(restore(open+"/.recycle/user", "sub/Copy #1 of c.txt", open+"/sub/c.txt"), http.StatusOK)
	if b, _ := os.ReadFile(open + "/sub/c.txt"); string(b) != "c" {
		t.Fatalf("restored = %q", b)
	}
	if _, err := os.Lstat(open + "/.recycle/user/sub"); !os.IsNotExist(err) {
		t.Fatalf("empty dir left: %v", err)
	}
	wantResp(purge(open+"/.recycle/user", "d.txt"), http.StatusNoContent)

	// 비우기는 쓸 수 있는 공유 폴더와 홈의 SMB 휴지통만 비운다.
	if err := os.WriteFile(open+"/.recycle/user/e.txt", []byte("e"), 0o644); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, user.do(http.MethodPost, "/api/files/trash/empty", struct{}{}), http.StatusNoContent)
	if got := names(); !slices.Equal(got, []string{media + "/.recycle/user/영화/a.mkv <- " + media + "/영화/a.mkv"}) {
		t.Fatalf("after empty = %q", got)
	}
}
