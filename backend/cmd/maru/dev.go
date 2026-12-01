package main

import (
	"log"
	"os"
	"path/filepath"

	"maru/backend/internal/addons/storage"
	"maru/backend/internal/helper/tailscalecli"
)

// envDevUpgradeRoot는 개발 서버(make dev-fake) 전용 환경 변수다. 대시보드에서 업그레이드의 root 쪽 설정 파일과 상태
// 파일 경로 앞에 붙는 가짜 루트이며, 가짜 업그레이드 서비스(cmd/fakeomv)가 그 아래에 쓴다. 운영에서 바꿀 이유가 없는
// 경로이므로 플래그로 두지 않는다(가동 설정 목록에도 넣지 않는다).
const envDevUpgradeRoot = "MARU_DEV_UPGRADE_ROOT"

// envDevNotifyRoot는 개발 서버(make dev-fake) 전용 환경 변수다. APT 업데이트 목록(upgradeindex.json)과 재부팅 권장
// 파일, logind의 예약 파일(run/systemd/shutdown/scheduled)을 읽는 가짜 루트이며, 가짜 OMV 프로세스(cmd/fakeomv)가
// FAKEAPT 시나리오대로, 가짜 도우미가 다시 시작 예약대로 그 아래에 쓴다. 운영에서는 언제나 /이므로 플래그로 두지 않는다
// (가동 설정 목록·설치기 레지스트리에도 넣지 않는다).
const envDevNotifyRoot = "MARU_DEV_NOTIFY_ROOT"

// envDevFilesSrv는 개발 서버(make dev-fake) 전용 환경 변수다. 파일 탐색기가 데이터 디스크로 보는 디렉터리를
// 가짜 권한 도우미의 루트(<상태 디렉터리>/helper-root/srv)로 바꾸고, 그 바로 아래 폴더를 디스크로 본다(가짜 디스크는
// 마운트가 아니라 폴더다). 운영에서는 언제나 /srv이므로 플래그로 두지 않는다(가동 설정 목록에도 넣지 않는다).
const envDevFilesSrv = "MARU_DEV_FILES_SRV"

// envDevTailscale는 개발 서버(make dev-fake) 전용 환경 변수다. tailscale CLI 대신 쓸 가짜 CLI(cmd/faketailscale)의
// 경로이며, 가짜 권한 도우미(cmd/fakeomv)도 같은 경로를 쓴다. 이 경로만 보고 정한 위치(/usr/bin 등)로 넘어가지 않으며
// 소유자도 확인하지 않는다(없는 경로면 설치되지 않은 것으로 본다). 운영에서는 정한 위치의 root 소유 실행 파일만 쓰므로
// 플래그로 두지 않는다(가동 설정 목록·설치기 레지스트리에도 넣지 않는다).
const envDevTailscale = "MARU_DEV_TAILSCALE"

// tailscaleLocator는 tailscale CLI를 찾는 방법이다. 감지(capability)와 실행이 같은 값을 쓴다.
func tailscaleLocator() tailscalecli.Locator {
	if path := os.Getenv(envDevTailscale); path != "" {
		log.Printf("dev tailscale cli: %s", path)
		return tailscalecli.DevLocator(path)
	}
	return tailscalecli.Default
}

// devDisks는 개발 서버의 가짜 디스크(dir 바로 아래 폴더)다.
type devDisks struct{}

func (devDisks) MountsUnder(dir string) ([]storage.MountLabel, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []storage.MountLabel
	for _, e := range entries {
		if e.IsDir() {
			out = append(out, storage.MountLabel{MountPoint: filepath.Join(dir, e.Name())})
		}
	}
	return out, nil
}
