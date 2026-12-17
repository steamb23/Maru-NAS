package diskusage

import (
	"strings"
)

// AgeDays는 마지막으로 수정한 지 며칠이 지났는지로 나누는 기간의 경계다. 기간 번호 i는 AgeDays[i]일 이내이고, 마지막
// 번호는 그보다 오래된 것이다(30일, 1년, 2년, 3년, 5년).
var AgeDays = []int64{30, 365, 730, 1095, 1825}

// AgeBuckets는 기간의 수다.
const AgeBuckets = 6

// AgeOf는 스캔 시각 at(Unix 초)을 기준으로 mtime이 속한 기간 번호다. 앞으로의 시각은 가장 최근으로 본다.
func AgeOf(at, mtime int64) uint8 {
	days := (at - mtime) / 86400
	for i, d := range AgeDays {
		if days <= d {
			return uint8(i)
		}
	}
	return AgeBuckets - 1
}

const (
	// maxExt는 확장자로 보는 최대 글자 수(점 제외), maxExts는 결과 하나가 구분하는 확장자 수다. 임의의 문자열이 확장자
	// 자리에 오는 파일(백업·캐시)이 표를 채우지 않게 한다.
	maxExt  = 10
	maxExts = 4096
)

// ExtOf는 파일 이름의 확장자다(점 포함 소문자). 확장자로 볼 수 없으면 빈 문자열이다.
func ExtOf(name string) string {
	i := strings.LastIndexByte(name, '.')
	// 점으로 시작하는 이름(.bashrc)은 확장자가 없는 것으로 본다.
	if i <= 0 || i == len(name)-1 || len(name)-i-1 > maxExt {
		return ""
	}
	digits := true
	for _, c := range []byte(name[i+1:]) {
		switch {
		case c >= '0' && c <= '9':
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c == '_', c == '-', c == '+':
			digits = false
		default:
			return ""
		}
	}
	// 번호로 끝나는 이름(로그 순환, 버전)은 종류를 뜻하지 않는다.
	if digits {
		return ""
	}
	return strings.ToLower(name[i:])
}

func (t *Tree) extIDs() map[string]int32 {
	if len(t.Exts) == 0 {
		t.Exts = []string{""}
	}
	ids := make(map[string]int32, len(t.Exts))
	for i, e := range t.Exts {
		ids[e] = int32(i)
	}
	return ids
}

// extID는 이름의 확장자 번호다. 처음 보는 확장자는 더한다(상한을 넘으면 확장자 없음으로 본다).
func (t *Tree) extID(ids map[string]int32, name string) int32 {
	e := ExtOf(name)
	if id, ok := ids[e]; ok {
		return id
	}
	if len(t.Exts) >= maxExts {
		return 0
	}
	id := int32(len(t.Exts))
	t.Exts = append(t.Exts, e)
	ids[e] = id
	return id
}

// 파일 종류. 화면이 이 이름으로 문구를 고른다.
const (
	KindVideo    = "video"
	KindImage    = "image"
	KindAudio    = "audio"
	KindArchive  = "archive"
	KindDisk     = "disk"
	KindDocument = "document"
	KindData     = "data"
	KindCode     = "code"
	KindOther    = "other"
)

// Kinds는 종류의 고정 순서다.
var Kinds = []string{KindVideo, KindImage, KindAudio, KindArchive, KindDisk, KindDocument, KindData, KindCode, KindOther}

var kindOf = func() map[string]string {
	m := map[string]string{}
	for kind, list := range map[string]string{
		KindVideo:    "mkv mp4 m4v avi mov wmv webm mpg mpeg m2ts mts flv 3gp ogv vob rmvb asf mxf",
		KindImage:    "jpg jpeg png gif webp heic heif bmp tif tiff svg avif raw nef cr2 cr3 arw dng orf rw2 raf psd xcf ai",
		KindAudio:    "mp3 flac wav m4a aac ogg opus wma ape alac aiff aif dsf dff mka mid",
		KindArchive:  "zip 7z rar tar gz tgz bz2 tbz2 xz txz zst tzst lz4 lzma cab deb rpm jar apk br",
		KindDisk:     "img iso qcow2 vmdk vdi vhd vhdx dmg ova wim sparsebundle",
		KindDocument: "pdf doc docx odt rtf txt md hwp hwpx xls xlsx ods csv ppt pptx odp epub mobi azw3 djvu srt smi ass",
		KindData:     "db sqlite sqlite3 sqlite-wal sqlite-shm db-wal db-shm mdb ibd myd frm wal parquet pack idx rdb aof dat log journal bak dump sql json xml yaml yml",
		KindCode:     "c h cc cpp hpp go rs py pyc js mjs cjs ts tsx jsx java class rb php sh cs swift kt lua css scss html htm map wasm so a o dll exe ko",
	} {
		for _, e := range strings.Fields(list) {
			m["."+e] = kind
		}
	}
	return m
}()

// KindOf는 확장자(점 포함 소문자)의 종류다.
func KindOf(ext string) string {
	if k, ok := kindOf[ext]; ok {
		return k
	}
	return KindOther
}
