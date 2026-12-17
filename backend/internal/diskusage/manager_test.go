package diskusage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"testing"

	"maru/backend/internal/api"
)

// 다른 대상은 같은 디스크에서도 함께 스캔하고, 같은 기록을 만드는 스캔과 한도를 넘는 스캔은 거절한다.
func TestManagerParallel(t *testing.T) {
	m := NewManager(OpenStore(""))
	defer m.Close()
	start := func(user, mode, target string) error {
		_, err := m.Start(context.Background(), StartRequest{Target: target, Name: target, Mode: mode, User: user, Disk: "/srv/a",
			Open: func(ctx context.Context) (io.ReadCloser, error) {
				r, w := io.Pipe()
				context.AfterFunc(ctx, func() { w.CloseWithError(ctx.Err()) })
				return r, nil
			}})
		return err
	}
	steps := []struct {
		user, mode, target string
		want               error
	}{
		{"bob", api.DiskUsageFull, "/srv/a", nil},
		{"bob", api.DiskUsageFull, "/srv/a/share", nil},
		{"bob", api.DiskUsageOwn, "/srv/a", ErrBusy},
		{"eve", api.DiskUsageFull, "/srv/a", ErrBusy},
		{"eve", api.DiskUsageOwn, "/srv/a", nil},
		{"bob", api.DiskUsageFull, "/srv/b", nil},
	}
	for _, s := range steps {
		if err := start(s.user, s.mode, s.target); !errors.Is(err, s.want) {
			t.Errorf("%s %s %s = %v, want %v", s.user, s.mode, s.target, err, s.want)
		}
	}
	for i := 3; i < maxUserScans; i++ {
		if err := start("bob", api.DiskUsageOwn, fmt.Sprintf("/srv/u%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := start("bob", api.DiskUsageOwn, "/srv/more"); !errors.Is(err, ErrLimit) {
		t.Errorf("user limit = %v", err)
	}
	for i := maxUserScans + 1; i < maxScans; i++ {
		if err := start(fmt.Sprintf("u%d", i), api.DiskUsageOwn, "/srv/a"); err != nil {
			t.Fatal(err)
		}
	}
	if err := start("new", api.DiskUsageOwn, "/srv/a"); !errors.Is(err, ErrLimit) {
		t.Errorf("total limit = %v", err)
	}
	if n := len(m.Running()); n != maxScans {
		t.Errorf("running = %d", n)
	}
}
