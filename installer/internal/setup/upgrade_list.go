package setup

import "maru/backend/config"

// 업그레이드 계획(--upgrade-plan)이 쓰는 목록. 유지자가 버전을 낼 때 여기에 더한다(.claude/rules/installer.md의
// "수동 재설치 항목과 업그레이드 뒤 할 일"). 이 기능 전의 설치는 설치 기록이 없어 어차피 수동이다.

// manualUpgrade는 대시보드에서 업그레이드로 넘을 수 없는 버전 경계다. 설치된 버전이 Below보다 낮으면 이 버전으로
// 올리는 일을 수동 재설치로 안내한다. 예: 서비스 사용자나 소켓 경로가 바뀔 때, 새 root 구성 요소(유닛 등)가 생길 때,
// 업그레이드 서비스 자체의 동작 방식이 바뀔 때.
type manualUpgrade struct {
	// Below는 그 변경이 처음 들어간 버전이다(config.ReleaseVersion 꼴). 프리릴리스에서 들어갔으면 접미사까지 적는다.
	// 0.11.0-alpha.1에서 들어간 변경을 0.11.0으로 적으면 alpha를 이미 설치한 곳에도 수동 재설치를 안내한다.
	Below string
	// Reason은 화면에 보일 이유다.
	Reason Text
	// Command는 config.UpgradeCommandInstall 또는 config.UpgradeCommandReinstall이다.
	Command string
}

// upgradeNote는 업그레이드한 뒤 할 일이다. 설치된 버전이 Since보다 낮으면 보여 준다.
type upgradeNote struct {
	Since string
	Text  Text
}

// manualUpgrades는 수동 재설치 경계 목록이다(오래된 것부터).
var manualUpgrades = []manualUpgrade{
	{
		Below: "0.11.0-alpha.1",
		Reason: L("This version installs a new system service for the full scan of Disk Usage, so it must be installed over SSH.",
			"이 버전은 디스크 용량 분석의 전체 스캔에 쓰는 새 시스템 서비스를 설치하므로 SSH로 설치해야 합니다."),
		Command: config.UpgradeCommandInstall,
	},
}

// upgradeNotes는 업그레이드 뒤 할 일 목록이다(오래된 것부터).
var upgradeNotes = []upgradeNote{}
