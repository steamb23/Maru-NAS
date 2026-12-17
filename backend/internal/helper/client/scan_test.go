package client

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"maru/backend/internal/helper/helperfake"
	"maru/backend/internal/helper/proto"
)

// startScan은 셸 스크립트를 ncdu로 쓰는 가짜 도우미다. logs는 감사 로그다.
func startScan(t *testing.T, script string, opts helperfake.Options) (*Client, *helperfake.Server, func() string) {
	t.Helper()
	if os.Getuid() == 0 {
		t.Skip("the helper rejects a root client; run as a normal user")
	}
	dir := t.TempDir()
	opts.Ncdu = filepath.Join(dir, "ncdu")
	if err := os.WriteFile(opts.Ncdu, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var log strings.Builder
	opts.FailDelay = -1
	opts.Logf = func(f string, a ...any) { mu.Lock(); defer mu.Unlock(); fmt.Fprintf(&log, f+"\n", a...) }
	fake, err := helperfake.Start(filepath.Join(dir, "helper.sock"), filepath.Join(dir, "root"), helperfake.DefaultUsers(), opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(fake.Close)
	return New(fake.Socket), fake, func() string { mu.Lock(); defer mu.Unlock(); return log.String() }
}

func TestScan(t *testing.T) {
	c, fake, logs := startScan(t, `echo "$PWD $*"`, helperfake.Options{})
	ctx := context.Background()
	res, err := c.Open(ctx, "totp", "totp", false)
	if err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(fake.Disk(), "비밀 폴더")
	os.MkdirAll(secret, 0o755)

	r, err := c.ScanFolder(ctx, res.Ticket, secret)
	if err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(r)
	r.Close()
	if err != nil || !strings.HasSuffix(string(out), " -x .\n") {
		t.Errorf("own scan = %q %v", out, err)
	}
	if _, err := c.ScanFolder(ctx, res.Ticket, "/etc"); proto.CodeOf(err) != proto.CodeOutsideRoots {
		t.Errorf("outside: %v", err)
	}

	if _, err := c.ScanDisk(ctx, res.Ticket, fake.Disk(), ""); proto.CodeOf(err) != proto.CodeElevationRequired {
		t.Errorf("not elevated: %v", err)
	}
	if _, err := c.Elevate(ctx, res.Ticket, "totp"); err != nil {
		t.Fatal(err)
	}
	if r, err = c.ScanDisk(ctx, res.Ticket, fake.Disk(), secret); err != nil {
		t.Fatal(err)
	}
	out, err = io.ReadAll(r)
	r.Close()
	if err != nil || !strings.HasSuffix(string(out), " -x .\n") {
		t.Errorf("full scan = %q %v", out, err)
	}
	if _, err := c.ScanDisk(ctx, res.Ticket, fake.Home("totp"), ""); proto.CodeOf(err) != proto.CodeOutsideRoots {
		t.Errorf("home as disk: %v", err)
	}
	// 감사 로그는 응답 뒤에 남는다.
	deadline := time.Now().Add(5 * time.Second)
	for strings.Count(logs(), "disk.scan") < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	l := logs()
	if strings.Contains(l, "비밀") {
		t.Errorf("폴더 이름이 로그에 남음:\n%s", l)
	}
	if want := fmt.Sprintf("scope=root action=disk.scan disk=%q result=ok", fake.Disk()); !strings.Contains(l, want) {
		t.Errorf("감사 로그에 %q가 없음:\n%s", want, l)
	}
}

func TestScanFailures(t *testing.T) {
	c, fake, _ := startScan(t, "echo x; exit 3", helperfake.Options{NoScanService: true})
	ctx := context.Background()
	res, err := c.Open(ctx, "totp", "totp", false)
	if err != nil {
		t.Fatal(err)
	}
	c.Elevate(ctx, res.Ticket, "totp")
	if _, err := c.ScanDisk(ctx, res.Ticket, fake.Disk(), ""); proto.CodeOf(err) != proto.CodeScanUnavailable {
		t.Errorf("no service: %v", err)
	}
	r, err := c.ScanFolder(ctx, res.Ticket, fake.Disk())
	if err != nil {
		t.Fatal(err)
	}
	if out, err := io.ReadAll(r); string(out) != "x\n" || proto.CodeOf(err) != proto.CodeScanFailed {
		t.Errorf("failed scan = %q %v", out, err)
	}
	os.Remove(fake.Root + "/../ncdu")
	if _, err := c.ScanFolder(ctx, res.Ticket, fake.Disk()); proto.CodeOf(err) != proto.CodeToolMissing {
		t.Errorf("no ncdu: %v", err)
	}
}

// 스캔은 몇 시간씩 걸리므로 파일 탐색기가 쓰는 자리를 차지하지 않는다.
func TestScanSlots(t *testing.T) {
	c, fake, _ := startScan(t, "echo start; exec sleep 60", helperfake.Options{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	res, err := c.Open(ctx, "totp", "totp", false)
	if err != nil {
		t.Fatal(err)
	}
	// 사용자마다 8개다(daemon의 maxUserScans).
	for range 8 {
		r, err := c.ScanFolder(ctx, res.Ticket, fake.Disk())
		if err != nil {
			t.Fatal(err)
		}
		defer r.Close()
	}
	if _, err := c.ScanFolder(ctx, res.Ticket, fake.Disk()); proto.CodeOf(err) != proto.CodeBusy {
		t.Errorf("ninth scan: %v", err)
	}
	for range 3 {
		if _, err := c.List(ctx, res.Ticket, fake.Disk()); err != nil {
			t.Errorf("list while scanning: %v", err)
		}
	}
	// 연결을 닫으면 자리가 돌아온다.
	cancel()
	deadline := time.Now().Add(10 * time.Second)
	for {
		r, err := c.ScanFolder(context.Background(), res.Ticket, fake.Disk())
		if err == nil {
			r.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("자리가 돌아오지 않음: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
