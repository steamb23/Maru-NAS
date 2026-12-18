package worker

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"maru/backend/internal/helper/proto"
)

// recycleEnv는 공유 폴더 media(e.disk/media) 안에 SMB 휴지통(.recycle/alice)을 만든다. Samba vfs_recycle의
// keeptree·versions처럼 폴더 구조와 "Copy #N of" 이름을 둔다.
func recycleEnv(t *testing.T) (*env, string, string) {
	t.Helper()
	e := newEnv(t)
	share := filepath.Join(e.disk, "media")
	bin := filepath.Join(share, ".recycle", "alice")
	e.file(filepath.Join(bin, "사진", "2024", "a.jpg"), "a")
	e.file(filepath.Join(bin, "b.txt"), "b1")
	e.file(filepath.Join(bin, "Copy #1 of b.txt"), "b2")
	if err := os.MkdirAll(filepath.Join(bin, "빈 폴더"), 0o700); err != nil {
		t.Fatal(err)
	}
	// 지운 시각은 접근 시각이다(recycle:touch).
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	for i, n := range []string{"사진/2024/a.jpg", "b.txt", "Copy #1 of b.txt"} {
		ts := at.Add(time.Duration(i) * time.Hour)
		if err := os.Chtimes(filepath.Join(bin, n), ts, at.Add(-48*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	return e, share, bin
}

func TestRecycleList(t *testing.T) {
	e, share, bin := recycleEnv(t)
	// .recycle이 심볼릭 링크인 공유 폴더와 사용자 폴더가 링크인 것은 보지 않는다.
	other := filepath.Join(e.disk, "other")
	e.file(filepath.Join(e.disk, "elsewhere", "u", "x.txt"), "x")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.disk, "elsewhere"), filepath.Join(other, ".recycle")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.disk, "elsewhere", "u"), filepath.Join(share, ".recycle", "link")); err != nil {
		t.Fatal(err)
	}

	// 인자가 없으면 SMB 휴지통을 보지 않는다.
	var list proto.TrashListResult
	e.ok(&list, proto.ScopeUser, proto.ActionTrashList, nil, nil)
	if len(list.Items) != 0 {
		t.Fatalf("items without recycle roots = %+v", list.Items)
	}

	roots := proto.RecycleParams{Recycle: []string{share, other, "/outside", e.home}}
	e.ok(&list, proto.ScopeUser, proto.ActionTrashList, roots, nil)
	want := []proto.TrashItem{
		{Trash: bin, Name: "Copy #1 of b.txt", Path: share + "/b.txt", Type: proto.TypeFile, Size: 2, DeletedAt: 1796115600 + 2*3600, SMB: true},
		{Trash: bin, Name: "b.txt", Path: share + "/b.txt", Type: proto.TypeFile, Size: 2, DeletedAt: 1796115600 + 3600, SMB: true},
		{Trash: bin, Name: "사진/2024/a.jpg", Path: share + "/사진/2024/a.jpg", Type: proto.TypeFile, Size: 1, DeletedAt: 1796115600, SMB: true},
	}
	if len(list.Items) != len(want) || list.Truncated {
		t.Fatalf("items = %+v", list)
	}
	for i, w := range want {
		got := list.Items[i]
		got.ModTime = 0
		if got != w {
			t.Fatalf("item %d = %+v, want %+v", i, got, w)
		}
	}

	var vols proto.TrashDirsResult
	e.ok(&vols, proto.ScopeUser, proto.ActionTrashDirs, roots, nil)
	if vols.Items != 3 {
		t.Fatalf("count = %d", vols.Items)
	}

	// 상한
	defer func(n int) { MaxRecycleVisit = n }(MaxRecycleVisit)
	MaxRecycleVisit = 2
	e.ok(&list, proto.ScopeUser, proto.ActionTrashList, roots, nil)
	if !list.Truncated || len(list.Items) > 2 {
		t.Fatalf("limited = %+v", list)
	}
}

func TestRecycleRestorePurge(t *testing.T) {
	e, share, bin := recycleEnv(t)

	// 폴더를 새로 만들어 되돌리고, 비게 된 휴지통 안 폴더는 지운다(휴지통 폴더 자신은 둔다).
	var ent proto.Entry
	e.ok(&ent, proto.ScopeUser, proto.ActionTrashRestore,
		proto.TrashRestoreParams{Trash: bin, Name: "사진/2024/a.jpg", To: share + "/사진/2024/a.jpg"}, nil)
	if readFile(t, filepath.Join(share, "사진", "2024", "a.jpg")) != "a" || ent.Name != "a.jpg" {
		t.Fatalf("restore = %+v", ent)
	}
	if _, err := os.Lstat(filepath.Join(bin, "사진")); !os.IsNotExist(err) {
		t.Fatalf("empty dirs left: %v", err)
	}
	if _, err := os.Lstat(bin); err != nil {
		t.Fatal(err)
	}

	// 같은 이름이 있으면 exists, 원래 경로에서 뗀 이름은 브라우저가 정한다.
	e.file(filepath.Join(share, "b.txt"), "now")
	e.fail(proto.CodeExists, proto.ActionTrashRestore, proto.TrashRestoreParams{Trash: bin, Name: "b.txt", To: share + "/b.txt"}, nil)
	e.ok(nil, proto.ScopeUser, proto.ActionTrashRestore, proto.TrashRestoreParams{Trash: bin, Name: "b.txt", To: share + "/b (1).txt"}, nil)
	if readFile(t, filepath.Join(share, "b (1).txt")) != "b1" {
		t.Fatal("renamed restore")
	}

	// 휴지통 안이나 다른 디스크로는 되돌리지 않는다.
	e.fail(proto.CodeBadRequest, proto.ActionTrashRestore,
		proto.TrashRestoreParams{Trash: bin, Name: "Copy #1 of b.txt", To: bin + "/c.txt"}, nil)
	e.fail(proto.CodeCrossDevice, proto.ActionTrashRestore,
		proto.TrashRestoreParams{Trash: bin, Name: "Copy #1 of b.txt", To: e.disk2 + "/c.txt"}, nil)

	// 이름 검사: 위로 가는 경로, 폴더(항목이 아님), 없는 항목
	e.fail(proto.CodeBadRequest, proto.ActionTrashPurge, proto.TrashItemParams{Trash: bin, Name: "../alice/b.txt"}, nil)
	e.fail(proto.CodeBadRequest, proto.ActionTrashPurge, proto.TrashItemParams{Trash: bin, Name: "빈 폴더"}, nil)
	e.fail(proto.CodeNotFound, proto.ActionTrashPurge, proto.TrashItemParams{Trash: bin, Name: "없음.txt"}, nil)
	// 휴지통이 아닌 폴더(.recycle 자신, 공유 폴더 안의 다른 폴더)
	e.fail(proto.CodeNotFound, proto.ActionTrashPurge, proto.TrashItemParams{Trash: filepath.Join(share, ".recycle"), Name: "alice"}, nil)
	e.fail(proto.CodeNotFound, proto.ActionTrashPurge, proto.TrashItemParams{Trash: filepath.Join(share, "사진"), Name: "2024"}, nil)
	// FreeDesktop 휴지통 이름에는 상대 경로를 받지 않는다.
	e.file(filepath.Join(e.home, "x.txt"), "x")
	var tr proto.TrashResult
	e.ok(&tr, proto.ScopeUser, proto.ActionTrash, proto.PathParams{Path: filepath.Join(e.home, "x.txt")}, nil)
	e.fail(proto.CodeBadRequest, proto.ActionTrashPurge, proto.TrashItemParams{Trash: tr.Trash, Name: "files/x.txt"}, nil)

	e.ok(nil, proto.ScopeUser, proto.ActionTrashPurge, proto.TrashItemParams{Trash: bin, Name: "Copy #1 of b.txt"}, nil)
	if _, err := os.Lstat(filepath.Join(bin, "Copy #1 of b.txt")); !os.IsNotExist(err) {
		t.Fatalf("purged item left: %v", err)
	}
}

func TestRecycleEmpty(t *testing.T) {
	e, share, bin := recycleEnv(t)
	e.file(filepath.Join(e.home, "x.txt"), "x")
	e.ok(nil, proto.ScopeUser, proto.ActionTrash, proto.PathParams{Path: filepath.Join(e.home, "x.txt")}, nil)

	// 인자가 없으면 SMB 휴지통은 그대로다.
	e.ok(nil, proto.ScopeUser, proto.ActionTrashEmpty, nil, nil)
	if _, err := os.Lstat(filepath.Join(bin, "b.txt")); err != nil {
		t.Fatal(err)
	}
	e.ok(nil, proto.ScopeUser, proto.ActionTrashEmpty, proto.RecycleParams{Recycle: []string{share}}, nil)
	ents, err := os.ReadDir(bin)
	if err != nil || len(ents) != 0 {
		t.Fatalf("bin after empty = %v %v", ents, err)
	}
	var list proto.TrashListResult
	e.ok(&list, proto.ScopeUser, proto.ActionTrashList, proto.RecycleParams{Recycle: []string{share}}, nil)
	if len(list.Items) != 0 {
		t.Fatalf("items = %+v", list.Items)
	}

	// 폴더가 너무 많으면 거절한다.
	many := make([]string, proto.MaxRecycleRoots+1)
	for i := range many {
		many[i] = share
	}
	e.fail(proto.CodeBadRequest, proto.ActionTrashList, proto.RecycleParams{Recycle: many}, nil)
}

func TestRecycleOrigName(t *testing.T) {
	for in, want := range map[string]string{
		"Copy #1 of b.txt":   "b.txt",
		"Copy #12 of 사진.jpg": "사진.jpg",
		"Copy #1 of ":        "Copy #1 of ",
		"Copy of b.txt":      "Copy of b.txt",
		"b.txt":              "b.txt",
	} {
		if got := recycleOrigName(in); got != want {
			t.Fatalf("recycleOrigName(%q) = %q, want %q", in, got, want)
		}
	}
	for name, ok := range map[string]bool{
		"a/b.txt": true, "a": true, "": false, "a//b": false, "../a": false, "a/./b": false, "/a": false, "a/": false,
	} {
		if proto.ValidRelName(name) != ok {
			t.Fatalf("ValidRelName(%q) != %t", name, ok)
		}
	}
}
