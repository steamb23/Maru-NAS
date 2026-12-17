package main

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"
)

// 디스크 용량 분석 개발용 합성 데이터. 크기만 큰 희소 파일이라 실제로는 공간을 차지하지 않고, 가짜 ncdu(cmd/fakencdu)가
// 겉보기 크기를 차지하는 크기로 보고한다. 이름·크기·날짜는 모두 지어낸 값이다. 한 번만 만든다(표시 파일). 개발하면서
// 지우거나 옮긴 것은 다시 생기지 않는다.

type bigFile struct {
	name string
	mib  int64
	days int
}

// seedDiskUsage는 가짜 디스크·시스템 디스크·홈에 큰 희소 파일을 만든다.
func seedDiskUsage(root, disk, system string) {
	mark := filepath.Join(root, ".disk-usage-seeded")
	if _, err := os.Stat(mark); err == nil {
		return
	}
	now := time.Now()
	put := func(base string, list []bigFile) {
		for _, f := range list {
			p := filepath.Join(base, filepath.FromSlash(f.name))
			if err := sparse(p, f.mib<<20, now.AddDate(0, 0, -f.days)); err != nil {
				log.Printf("fake disk usage files: %v", err)
			}
		}
	}
	media := []bigFile{
		{"media/원본 영상/여행 2025/DJI_0001.mov", 3900, 40}, {"media/원본 영상/여행 2025/DJI_0002.mov", 2600, 40},
		{"media/원본 영상/여행 2025/편집본.mp4", 1450, 35}, {"media/원본 영상/돌잔치/원본 A캠.mxf", 5200, 900},
		{"media/원본 영상/돌잔치/원본 B캠.mxf", 4100, 900}, {"media/원본 영상/렌더 캐시/cache-001.bin", 2300, 500},
		{"media/원본 영상/렌더 캐시/cache-002.bin", 1800, 500}, {"media/음악/무손실 모음.tar", 2900, 1200},
		{"docs/백업/메일함 2021.pst", 1700, 1600}, {"docs/백업/노트북 이미지.vhdx", 6100, 420}, {"docs/백업/설정.zip", 12, 20},
		{"photos/RAW/2024 가을.tar.zst", 3300, 410}, {"photos/RAW/2025 봄.tar.zst", 2750, 230},
		{"docker/overlay2/images.layer", 4700, 3}, {"docker/volumes/db/ibdata1", 1900, 1}, {"docker/volumes/db/binlog.000041", 640, 2},
		{"home-backup/예전 사용자/사진.zip", 2400, 2000},
	}
	for i := range 60 {
		media = append(media, bigFile{fmt.Sprintf("media/드라마/시즌 %d/%02d화.mkv", i/12+1, i%12+1), 380 + int64(i*37%210), 300 + i*9})
	}
	for i := range 240 {
		media = append(media, bigFile{fmt.Sprintf("photos/RAW/낱장/DSC_%04d.arw", i+1), 24 + int64(i*7%19), 100 + i})
	}
	put(disk, media)
	put(system, []bigFile{{"usr/lib/libheavy.so", 210, 60}, {"usr/lib/modules/6.12.0/kernel.ko", 130, 60}, {"var/log/journal/system.journal", 900, 1},
		{"var/cache/apt/archives/linux-image.deb", 105, 12}, {"var/lib/openmediavault/db.tar", 45, 5}, {"root/메모.bin", 3, 80}})
	for i := range 40 {
		put(system, []bigFile{{fmt.Sprintf("usr/share/pkg-%02d/data.bin", i), 2 + int64(i%9), 90}})
	}
	for _, u := range []string{"user", "totp"} {
		home := filepath.Join(root, "home", u)
		put(home, []bigFile{{"다운로드/배포판.iso", 2200, 60}, {"다운로드/드라이버.exe", 640, 800}, {"프로젝트/build/output.bin", 310, 2}, {"문서/스캔 모음.pdf", 85, 400}})
	}
	if err := os.WriteFile(mark, nil, 0o644); err != nil {
		log.Printf("fake disk usage files: %v", err)
	}
}

// sparse는 크기가 size이고 수정 시각이 at인 빈 파일을 만든다(내용을 쓰지 않으므로 공간을 쓰지 않는다).
func sparse(p string, size int64, at time.Time) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if os.IsExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := f.Truncate(size); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Chtimes(p, at, at)
}
