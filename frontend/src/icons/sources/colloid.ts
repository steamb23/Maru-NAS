// Colloid 아이콘 테마(vendor/icons/colloid, GPL-3.0). 대시보드의 기본 아이콘 출처다.
// 테이블에 import한 파일만 번들에 포함된다. 디렉터리 단위 glob을 쓰면 테마 전체가
// 실행 파일에 들어가므로, 아이콘을 쓸 때마다 여기에 한 줄씩 추가한다.
// Colloid 파일만으로 만든 합성 아이콘(src/icons/composed/)도 테마에 묶이므로 이 테이블에 둔다.

import documentEdit from '@colloid/actions/symbolic/document-edit-symbolic.svg?url'
import documentOpen from '@colloid/actions/symbolic/document-open-symbolic.svg?url'
import documentProperties from '@colloid/actions/symbolic/document-properties-symbolic.svg?url'
import editClearAll from '@colloid/actions/symbolic/edit-clear-all-symbolic.svg?url'
import editCopy from '@colloid/actions/symbolic/edit-copy-symbolic.svg?url'
import editDelete from '@colloid/actions/symbolic/edit-delete-symbolic.svg?url'
import editFind from '@colloid/actions/symbolic/edit-find-symbolic.svg?url'
import externalLink from '@colloid/actions/symbolic/external-link-symbolic.svg?url'
import workspacePerson from '@colloid/actions/symbolic/workspacelistentryicon-person-symbolic.svg?url'
import goNext from '@colloid/actions/symbolic/go-next-symbolic.svg?url'
import goPrevious from '@colloid/actions/symbolic/go-previous-symbolic.svg?url'
import goUp from '@colloid/actions/symbolic/go-up-symbolic.svg?url'
import goDown from '@colloid/actions/symbolic/go-down-symbolic.svg?url'
import networkWiredSymbolic from '@colloid/devices/symbolic/network-wired-symbolic.svg?url'
import mediaOpticalSymbolic from '@colloid/devices/symbolic/media-optical-symbolic.svg?url'
import textXGenericSymbolic from '@colloid/mimetypes/symbolic/text-x-generic-symbolic.svg?url'
import dialogQuestion from '@colloid/status/symbolic/dialog-question-symbolic.svg?url'
import applicationsEngineeringSymbolic from '@colloid/categories/symbolic/applications-engineering-symbolic.svg?url'
import hamburgerMenu from '@colloid/actions/symbolic/hamburger-menu-symbolic.svg?url'
import helpAbout from '@colloid/actions/symbolic/help-about-symbolic.svg?url'
import listAdd from '@colloid/actions/symbolic/list-add-symbolic.svg?url'
import listRemove from '@colloid/actions/symbolic/list-remove-symbolic.svg?url'
import mediaPlaybackStart from '@colloid/actions/symbolic/media-playback-start-symbolic.svg?url'
import mediaPlaybackStop from '@colloid/actions/symbolic/media-playback-stop-symbolic.svg?url'
import mediaPlaybackPause from '@colloid/actions/symbolic/media-playback-pause-symbolic.svg?url'
import formatJustifyLeft from '@colloid/actions/symbolic/format-justify-left-symbolic.svg?url'
import objectSelect from '@colloid/actions/symbolic/object-select-symbolic.svg?url'
import panEnd from '@colloid/actions/symbolic/pan-end-symbolic.svg?url'
import panStart from '@colloid/actions/symbolic/pan-start-symbolic.svg?url'
import processStop from '@colloid/actions/symbolic/process-stop-symbolic.svg?url'
import systemLockScreen from '@colloid/actions/symbolic/system-lock-screen-symbolic.svg?url'
import systemLogOut from '@colloid/actions/symbolic/system-log-out-symbolic.svg?url'
import systemReboot from '@colloid/actions/symbolic/system-reboot-symbolic.svg?url'
import systemShutdown from '@colloid/actions/symbolic/system-shutdown-symbolic.svg?url'
import systemSuspend from '@colloid/actions/symbolic/system-suspend-symbolic.svg?url'
import viewAppGrid from '@colloid/actions/symbolic/view-app-grid-symbolic.svg?url'
import viewConceal from '@colloid/actions/symbolic/view-conceal-symbolic.svg?url'
import viewReveal from '@colloid/actions/symbolic/view-reveal-symbolic.svg?url'
import viewGrid from '@colloid/actions/symbolic/view-grid-symbolic.svg?url'
import viewList from '@colloid/actions/symbolic/view-list-symbolic.svg?url'
import viewMore from '@colloid/actions/symbolic/view-more-symbolic.svg?url'
import viewRefresh from '@colloid/actions/symbolic/view-refresh-symbolic.svg?url'
import viewSortAscending from '@colloid/actions/symbolic/view-sort-ascending-symbolic.svg?url'
import windowClose from '@colloid/actions/symbolic/window-close-symbolic.svg?url'
import windowMaximize from '@colloid/actions/symbolic/window-maximize-symbolic.svg?url'
import windowMinimize from '@colloid/actions/symbolic/window-minimize-symbolic.svg?url'
import windowRestore from '@colloid/actions/symbolic/window-restore-symbolic.svg?url'
// Colloid의 accessories-image-viewer는 eog.svg로 가는 링크다(links/apps/scalable).
import accessoriesImageViewer from '@colloid/apps/scalable/eog.svg?url'
import gnomeDiskUtility from '@colloid/apps/scalable/org.gnome.DiskUtility.svg?url'
import preferencesSystemNetworkEthernet from '@colloid/apps/scalable/preferences-system-network-ethernet.svg?url'
import preferencesSystemNetworkServer from '@colloid/apps/scalable/preferences-system-network-server.svg?url'
import preferencesSystem from '@colloid/apps/scalable/preferences-system.svg?url'
import preferencesVirtualizationContainer from '@colloid/apps/scalable/preferences-virtualization-container.svg?url'
import docker from '@colloid/apps/scalable/docker.svg?url'
import thermalMonitor from '@colloid/apps/scalable/thermal-monitor.svg?url'
import utilitiesSystemMonitor from '@colloid/apps/scalable/utilities-system-monitor.svg?url'
// Colloid의 utilities-terminal은 terminal.svg로 가는 링크다(links/apps/scalable).
import utilitiesTerminal from '@colloid/apps/scalable/terminal.svg?url'
import preferencesDesktopAppearance from '@colloid/apps/symbolic/preferences-desktop-appearance-symbolic.svg?url'
import preferencesDesktopDefaultApplications from '@colloid/apps/symbolic/preferences-desktop-default-applications-symbolic.svg?url'
import preferencesSystemSymbolic from '@colloid/apps/symbolic/preferences-system-symbolic.svg?url'
import systemUsers from '@colloid/apps/symbolic/system-users-symbolic.svg?url'
import utilitiesSystemMonitorSymbolic from '@colloid/apps/symbolic/utilities-system-monitor-symbolic.svg?url'
import preferencesDesktopLocale from '@colloid/categories/symbolic/preferences-desktop-locale-symbolic.svg?url'
import driveHarddisk from '@colloid/devices/scalable/drive-harddisk.svg?url'
import driveHarddiskSymbolic from '@colloid/devices/symbolic/drive-harddisk-symbolic.svg?url'
import applicationPdf from '@colloid/mimetypes/scalable/application-pdf.svg?url'
import applicationXCdImage from '@colloid/mimetypes/scalable/application-x-cd-image.svg?url'
import applicationXExecutable from '@colloid/mimetypes/scalable/application-x-executable.svg?url'
import applicationXAddon from '@colloid/mimetypes/scalable/application-x-addon.svg?url'
import addonSymbolic from '@colloid/apps/symbolic/addon-symbolic.svg?url'
import audioXGeneric from '@colloid/mimetypes/scalable/audio-x-generic.svg?url'
import imageXGeneric from '@colloid/mimetypes/scalable/image-x-generic.svg?url'
import inodeSymlink from '@colloid/mimetypes/scalable/inode-symlink.svg?url'
import packageXGeneric from '@colloid/mimetypes/scalable/package-x-generic.svg?url'
import packageXGenericSymbolic from '@colloid/mimetypes/symbolic/package-x-generic-symbolic.svg?url'
import textHtml from '@colloid/mimetypes/scalable/text-html.svg?url'
import textMarkdown from '@colloid/mimetypes/scalable/text-markdown.svg?url'
import textXGeneric from '@colloid/mimetypes/scalable/text-x-generic.svg?url'
import textXScript from '@colloid/mimetypes/scalable/text-x-script.svg?url'
import iconUnknown from '@colloid/mimetypes/scalable/unknown.svg?url'
import videoXGeneric from '@colloid/mimetypes/scalable/video-x-generic.svg?url'
import xOfficeDocument from '@colloid/mimetypes/scalable/x-office-document.svg?url'
import xOfficePresentation from '@colloid/mimetypes/scalable/x-office-presentation.svg?url'
import xOfficeSpreadsheet from '@colloid/mimetypes/scalable/x-office-spreadsheet.svg?url'
import folder from '@colloid/places/scalable/folder.svg?url'
import folderDownload from '@colloid/places/scalable/folder-download.svg?url'
import folderNew from '@colloid/places/symbolic/folder-new-symbolic.svg?url'
import folderOpen from '@colloid/places/symbolic/folder-open-symbolic.svg?url'
import folderRemote from '@colloid/places/symbolic/folder-remote-symbolic.svg?url'
import folderSavedSearch from '@colloid/places/symbolic/folder-saved-search-symbolic.svg?url'
import networkServer from '@colloid/places/symbolic/network-server-symbolic.svg?url'
import userDesktop from '@colloid/places/symbolic/user-desktop-symbolic.svg?url'
import userHome from '@colloid/places/symbolic/user-home-symbolic.svg?url'
import userTrash from '@colloid/places/symbolic/user-trash-symbolic.svg?url'
import avatarDefault from '@colloid/status/symbolic/avatar-default-symbolic.svg?url'
import channelSecure from '@colloid/status/symbolic/channel-secure-symbolic.svg?url'
import dialogError from '@colloid/status/symbolic/dialog-error-symbolic.svg?url'
import dialogInformation from '@colloid/status/symbolic/dialog-information-symbolic.svg?url'
import dialogWarning from '@colloid/status/symbolic/dialog-warning-symbolic.svg?url'
import download from '@colloid/status/symbolic/download-symbolic.svg?url'
import notification from '@colloid/status/symbolic/notification-symbolic.svg?url'
import processCompleted from '@colloid/status/symbolic/process-completed-symbolic.svg?url'
import securityHigh from '@colloid/status/symbolic/security-high-symbolic.svg?url'
import softwareUpdateAvailable from '@colloid/status/symbolic/software-update-available-symbolic.svg?url'
import upload from '@colloid/status/symbolic/upload-symbolic.svg?url'
import windowNew from '@colloid/status/symbolic/window-new-symbolic.svg?url'
// Colloid의 software-update-available(system-software-update.svg)은 App Store 모양이라 쓰지 않고,
// 그 파란 타일에 software-update-available-symbolic 글리프를 얹은 합성 아이콘을 쓴다(composed/).
import softwareUpdateAvailableApp from '../composed/software-update-available.svg?url'
import type { Icon } from '../types'

export const COLLOID_ICONS = {
  'window-close-symbolic': { url: windowClose, kind: 'symbolic' },
  'window-maximize-symbolic': { url: windowMaximize, kind: 'symbolic' },
  'window-minimize-symbolic': { url: windowMinimize, kind: 'symbolic' },
  'window-restore-symbolic': { url: windowRestore, kind: 'symbolic' },
  'window-new-symbolic': { url: windowNew, kind: 'symbolic' },
  'system-log-out-symbolic': { url: systemLogOut, kind: 'symbolic' },
  'system-shutdown-symbolic': { url: systemShutdown, kind: 'symbolic' },
  'system-reboot-symbolic': { url: systemReboot, kind: 'symbolic' },
  'system-suspend-symbolic': { url: systemSuspend, kind: 'symbolic' },
  'object-select-symbolic': { url: objectSelect, kind: 'symbolic' },
  'pan-start-symbolic': { url: panStart, kind: 'symbolic' },
  'pan-end-symbolic': { url: panEnd, kind: 'symbolic' },
  'list-add-symbolic': { url: listAdd, kind: 'symbolic' },
  'list-remove-symbolic': { url: listRemove, kind: 'symbolic' },
  'document-open-symbolic': { url: documentOpen, kind: 'symbolic' },
  'media-playback-start-symbolic': { url: mediaPlaybackStart, kind: 'symbolic' },
  'media-playback-stop-symbolic': { url: mediaPlaybackStop, kind: 'symbolic' },
  'media-playback-pause-symbolic': { url: mediaPlaybackPause, kind: 'symbolic' },
  'format-justify-left-symbolic': { url: formatJustifyLeft, kind: 'symbolic' },
  'view-refresh-symbolic': { url: viewRefresh, kind: 'symbolic' },
  'view-app-grid-symbolic': { url: viewAppGrid, kind: 'symbolic' },
  // Colloid에서는 이 이름이 가로 점 세 개(⋯)다. view-more-horizontal-symbolic은 세로 점이다.
  'view-more-symbolic': { url: viewMore, kind: 'symbolic' },
  'edit-find-symbolic': { url: editFind, kind: 'symbolic' },
  'view-sort-ascending-symbolic': { url: viewSortAscending, kind: 'symbolic' },
  'preferences-desktop-locale-symbolic': { url: preferencesDesktopLocale, kind: 'symbolic' },
  'avatar-default-symbolic': { url: avatarDefault, kind: 'symbolic' },
  'hamburger-menu-symbolic': { url: hamburgerMenu, kind: 'symbolic' },
  'edit-delete-symbolic': { url: editDelete, kind: 'symbolic' },
  'edit-copy-symbolic': { url: editCopy, kind: 'symbolic' },
  'external-link-symbolic': { url: externalLink, kind: 'symbolic' },
  'help-about-symbolic': { url: helpAbout, kind: 'symbolic' },
  'system-lock-screen-symbolic': { url: systemLockScreen, kind: 'symbolic' },
  'channel-secure-symbolic': { url: channelSecure, kind: 'symbolic' },
  'security-high-symbolic': { url: securityHigh, kind: 'symbolic' },
  'software-update-available-symbolic': { url: softwareUpdateAvailable, kind: 'symbolic' },
  'preferences-desktop-appearance-symbolic': { url: preferencesDesktopAppearance, kind: 'symbolic' },
  'preferences-desktop-default-applications-symbolic': { url: preferencesDesktopDefaultApplications, kind: 'symbolic' },
  'preferences-system-symbolic': { url: preferencesSystemSymbolic, kind: 'symbolic' },
  'system-users-symbolic': { url: systemUsers, kind: 'symbolic' },
  'view-list-symbolic': { url: viewList, kind: 'symbolic' },
  'view-grid-symbolic': { url: viewGrid, kind: 'symbolic' },
  'view-reveal-symbolic': { url: viewReveal, kind: 'symbolic' },
  'view-conceal-symbolic': { url: viewConceal, kind: 'symbolic' },
  'utilities-system-monitor-symbolic': { url: utilitiesSystemMonitorSymbolic, kind: 'symbolic' },
  'network-server-symbolic': { url: networkServer, kind: 'symbolic' },
  'utilities-system-monitor': { url: utilitiesSystemMonitor, kind: 'color' },
  'preferences-system-network-ethernet': { url: preferencesSystemNetworkEthernet, kind: 'color' },
  'thermal-monitor': { url: thermalMonitor, kind: 'color' },
  'preferences-virtualization-container': { url: preferencesVirtualizationContainer, kind: 'color' },
  // 컨테이너 관리자(compose 플러그인의 Docker compose 프로젝트를 다룬다)
  docker: { url: docker, kind: 'color' },
  'preferences-system-network-server': { url: preferencesSystemNetworkServer, kind: 'color' },
  'software-update-available': { url: softwareUpdateAvailableApp, kind: 'color' },
  'org.gnome.DiskUtility': { url: gnomeDiskUtility, kind: 'color' },
  'drive-harddisk': { url: driveHarddisk, kind: 'color' },
  folder: { url: folder, kind: 'color' },
  // 파일 작업 창의 복사(폴더로 들어가는 화살표)
  'folder-download': { url: folderDownload, kind: 'color' },
  'preferences-system': { url: preferencesSystem, kind: 'color' },
  'utilities-terminal': { url: utilitiesTerminal, kind: 'color' },
  'accessories-image-viewer': { url: accessoriesImageViewer, kind: 'color' },
  'go-previous-symbolic': { url: goPrevious, kind: 'symbolic' },
  // 사람 한 명의 윤곽. 디스크 용량 분석의 "내 권한으로 스캔"에 쓴다.
  'workspacelistentryicon-person-symbolic': { url: workspacePerson, kind: 'symbolic' },
  'go-next-symbolic': { url: goNext, kind: 'symbolic' },
  'go-up-symbolic': { url: goUp, kind: 'symbolic' },
  'go-down-symbolic': { url: goDown, kind: 'symbolic' },
  'network-wired-symbolic': { url: networkWiredSymbolic, kind: 'symbolic' },
  'media-optical-symbolic': { url: mediaOpticalSymbolic, kind: 'symbolic' },
  'text-x-generic-symbolic': { url: textXGenericSymbolic, kind: 'symbolic' },
  'dialog-question-symbolic': { url: dialogQuestion, kind: 'symbolic' },
  'applications-engineering-symbolic': { url: applicationsEngineeringSymbolic, kind: 'symbolic' },
  'document-properties-symbolic': { url: documentProperties, kind: 'symbolic' },
  'process-stop-symbolic': { url: processStop, kind: 'symbolic' },
  'drive-harddisk-symbolic': { url: driveHarddiskSymbolic, kind: 'symbolic' },
  'user-desktop-symbolic': { url: userDesktop, kind: 'symbolic' },
  'user-home-symbolic': { url: userHome, kind: 'symbolic' },
  'folder-remote-symbolic': { url: folderRemote, kind: 'symbolic' },
  'folder-open-symbolic': { url: folderOpen, kind: 'symbolic' },
  'folder-saved-search-symbolic': { url: folderSavedSearch, kind: 'symbolic' },
  'folder-new-symbolic': { url: folderNew, kind: 'symbolic' },
  'user-trash-symbolic': { url: userTrash, kind: 'symbolic' },
  'document-edit-symbolic': { url: documentEdit, kind: 'symbolic' },
  'upload-symbolic': { url: upload, kind: 'symbolic' },
  'download-symbolic': { url: download, kind: 'symbolic' },
  'dialog-information-symbolic': { url: dialogInformation, kind: 'symbolic' },
  'dialog-warning-symbolic': { url: dialogWarning, kind: 'symbolic' },
  'dialog-error-symbolic': { url: dialogError, kind: 'symbolic' },
  'process-completed-symbolic': { url: processCompleted, kind: 'symbolic' },
  // 알림 버튼(작업표시줄)과 알림 센터의 빈 상태.
  'notification-symbolic': { url: notification, kind: 'symbolic' },
  'edit-clear-all-symbolic': { url: editClearAll, kind: 'symbolic' },
  'text-x-generic': { url: textXGeneric, kind: 'color' },
  'image-x-generic': { url: imageXGeneric, kind: 'color' },
  'video-x-generic': { url: videoXGeneric, kind: 'color' },
  'audio-x-generic': { url: audioXGeneric, kind: 'color' },
  'package-x-generic': { url: packageXGeneric, kind: 'color' },
  'package-x-generic-symbolic': { url: packageXGenericSymbolic, kind: 'symbolic' },
  'application-x-cd-image': { url: applicationXCdImage, kind: 'color' },
  'x-office-spreadsheet': { url: xOfficeSpreadsheet, kind: 'color' },
  'x-office-document': { url: xOfficeDocument, kind: 'color' },
  'x-office-presentation': { url: xOfficePresentation, kind: 'color' },
  'text-markdown': { url: textMarkdown, kind: 'color' },
  'application-pdf': { url: applicationPdf, kind: 'color' },
  'text-x-script': { url: textXScript, kind: 'color' },
  'text-html': { url: textHtml, kind: 'color' },
  'application-x-executable': { url: applicationXExecutable, kind: 'color' },
  'application-x-addon': { url: applicationXAddon, kind: 'color' },
  'addon-symbolic': { url: addonSymbolic, kind: 'symbolic' },
  'inode-symlink': { url: inodeSymlink, kind: 'color' },
  'unknown': { url: iconUnknown, kind: 'color' },
} as const satisfies Record<string, Icon>
