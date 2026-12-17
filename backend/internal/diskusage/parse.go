package diskusage

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"
)

// ErrIncomplete는 ncdu 출력이 끝까지 오지 않았다는 뜻이다(스캔이 멈췄거나 연결이 끊김). 그때까지의 집계는 쓸 수 있다.
var ErrIncomplete = errors.New("ncdu output ended early")

// maxItem은 항목 하나(JSON 객체)의 최대 크기다. 이름은 255바이트이고 나머지는 숫자다.
const maxItem = 64 << 10

// item은 ncdu 내보내기 형식(버전 1)의 항목 하나다.
type item struct {
	Name  string `json:"name"`
	DSize int64  `json:"dsize"`
	// Dev는 장치 번호다. 맨 위 폴더와, 상위 폴더와 장치가 달라지는 폴더에만 있다.
	Dev uint64 `json:"dev"`
	Ino uint64 `json:"ino"`
	// HLink는 하드 링크가 둘 이상인 파일, NLink는 링크 수다.
	HLink     bool   `json:"hlnkc"`
	NLink     int64  `json:"nlink"`
	UID       uint32 `json:"uid"`
	MTime     int64  `json:"mtime"`
	ReadError bool   `json:"read_error"`
	Excluded  string `json:"excluded"`
}

// Progress는 지금까지 집계한 양이다.
type Progress struct {
	Size  int64
	Files int64
	Dirs  int64
	// Current는 지금 읽는 폴더의 상대 경로다.
	Current string
}

type linkKey struct{ dev, ino uint64 }

type cellKey struct {
	ext, uid int32
	age      uint8
}

// frame은 읽는 중인 폴더다.
type frame struct {
	dev    uint64
	domain int32
	cells  map[cellKey]*Cell
}

// Builder는 ncdu 출력을 읽으며 Tree를 만든다.
type Builder struct {
	t    *Tree
	ids  map[string]int32
	seen map[linkKey]struct{}
	// outside는 스캔하는 폴더 밖에서 이미 센 파일의 inode다(폴더 하나만 다시 스캔할 때).
	outside map[uint64]bool
	rootDev uint64
	// open[i]는 frames[i]의 폴더 번호다. limit가 번호를 바꾸면 함께 고친다.
	open   []int32
	frames []frame
	prog   Progress

	maxDirs, maxFiles int
}

// NewBuilder는 스캔 시각 at(Unix 초)을 기준으로 집계한다. outside는 SeenOutside의 결과다(대상 전체를 스캔하면 nil).
func NewBuilder(at int64, outside map[uint64]bool) *Builder {
	t := &Tree{At: at}
	return &Builder{t: t, ids: t.extIDs(), seen: map[linkKey]struct{}{}, outside: outside, maxDirs: MaxDirs, maxFiles: MaxFiles}
}

// Read는 ncdu 출력(버전 1 JSON)을 끝까지 읽는다. 출력이 중간에 끊기면 ErrIncomplete, 형식이 다르면 그 오류다. 어느
// 쪽이든 Finish로 그때까지의 집계를 얻을 수 있다. report는 항목을 읽는 사이사이에 부른다(nil이면 부르지 않음).
func (b *Builder) Read(r io.Reader, report func(Progress)) error {
	br := bufio.NewReaderSize(r, 256<<10)
	err := b.read(br, report)
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return ErrIncomplete
	}
	return err
}

func (b *Builder) read(br *bufio.Reader, report func(Progress)) error {
	// [<형식>,<부 형식>,{…},[…]]
	if err := expect(br, '['); err != nil {
		return err
	}
	major, err := br.ReadString(',')
	if err != nil {
		return err
	}
	if strings.TrimSpace(strings.TrimSuffix(major, ",")) != "1" {
		return fmt.Errorf("unsupported ncdu export format %.20q", major)
	}
	if _, err := br.ReadString(','); err != nil {
		return err
	}
	var buf []byte
	if _, err := next(br); err != nil {
		return err
	}
	br.UnreadByte()
	if buf, err = object(br, buf); err != nil {
		return err
	}
	if err := expect(br, ','); err != nil {
		return err
	}
	started, n := false, 0
	for {
		c, err := next(br)
		if err != nil {
			return err
		}
		switch c {
		case ',':
			continue
		case '[':
			if started && len(b.open) == 0 {
				return errors.New("ncdu output: more than one root")
			}
			if c, err = next(br); err != nil {
				return err
			}
			if c != '{' {
				return errors.New("ncdu output: directory without info")
			}
			br.UnreadByte()
			if buf, err = object(br, buf); err != nil {
				return err
			}
			it, bad, err := decode(buf)
			if err != nil {
				return err
			}
			b.push(it, bad)
			started = true
			if report != nil {
				b.prog.Current, _ = b.t.Path(b.open[len(b.open)-1])
				report(b.prog)
			}
		case '{':
			if len(b.open) == 0 {
				return errors.New("ncdu output: item outside a directory")
			}
			br.UnreadByte()
			if buf, err = object(br, buf); err != nil {
				return err
			}
			it, bad, err := decode(buf)
			if err != nil {
				return err
			}
			b.add(it, bad)
			if n++; n%4096 == 0 && report != nil {
				report(b.prog)
			}
		case ']':
			if len(b.open) == 0 {
				// 바깥 배열까지 닫혔다. 맨 위 폴더가 없으면 빈 출력이다.
				if !started {
					return errors.New("ncdu output: no directory")
				}
				return nil
			}
			b.pop()
		default:
			return fmt.Errorf("ncdu output: unexpected byte %q", c)
		}
	}
}

// Started는 맨 위 폴더를 읽었는지다. 아니면 Finish의 결과가 비어 있다.
func (b *Builder) Started() bool { return len(b.t.Dirs) > 0 }

// Finish는 아직 열려 있는 폴더를 닫고 집계를 마친다. 그 뒤로 Builder를 쓰지 않는다.
func (b *Builder) Finish() *Tree {
	for len(b.open) > 0 {
		b.pop()
	}
	b.t.mergeCells()
	b.t.sum()
	b.t.limit(b.maxDirs, b.maxFiles, nil)
	b.t.sum()
	return b.t
}

func (b *Builder) push(it item, bad bool) {
	id := int32(len(b.t.Dirs))
	d := Dir{Parent: -1, UID: it.UID, Name: it.Name, Own: it.DSize, Size: it.DSize, MTime: it.MTime}
	f := frame{dev: it.Dev, domain: id}
	if n := len(b.open); n > 0 {
		d.Parent = b.open[n-1]
		p := b.frames[n-1]
		if it.Dev == 0 || it.Dev == p.dev {
			f.dev, f.domain = p.dev, p.domain
		} else {
			d.Flags |= DirDomain
		}
		b.prog.Dirs++
	} else {
		// 맨 위 폴더의 이름은 절대 경로다. 결과의 대상이 따로 알려 준다.
		d.Name, bad = "", false
		b.rootDev = it.Dev
	}
	if bad {
		d.Flags |= DirBadName
	}
	if it.ReadError {
		d.Flags |= DirUnreadable
	}
	b.prog.Size += it.DSize
	b.t.Dirs = append(b.t.Dirs, d)
	b.open = append(b.open, id)
	b.frames = append(b.frames, f)
}

func (b *Builder) pop() {
	n := len(b.open) - 1
	id, f := b.open[n], b.frames[n]
	for _, c := range f.cells {
		c.Dir = id
		b.t.Cells = append(b.t.Cells, *c)
	}
	if n > 0 {
		b.t.Dirs[b.open[n-1]].Size += b.t.Dirs[id].Size
	}
	b.open, b.frames = b.open[:n], b.frames[:n]
	if len(b.t.Dirs) > 2*b.maxDirs || len(b.t.Files) > 2*b.maxFiles {
		b.compact()
	}
}

// compact는 읽는 중에 폴더나 파일이 상한의 두 배를 넘으면 작은 것부터 줄여 메모리가 끝없이 늘지 않게 한다.
func (b *Builder) compact() {
	// 하드 링크 장치의 시작 폴더는 열린 폴더이거나 DirDomain이라 번호만 바뀐다.
	doms := make([]int32, 0, len(b.frames))
	for _, f := range b.frames {
		doms = append(doms, f.domain)
	}
	n := len(b.open)
	all := append(slices.Clone(b.open), doms...)
	b.t.limit(b.maxDirs, b.maxFiles, all)
	copy(b.open, all[:n])
	for i := range b.frames {
		b.frames[i].domain = all[n+i]
	}
}

func (b *Builder) add(it item, bad bool) {
	n := len(b.open) - 1
	dir, f := b.open[n], &b.frames[n]
	if it.Excluded != "" {
		d := Dir{Parent: dir, Name: it.Name, Flags: DirSkipped}
		if bad {
			d.Flags |= DirBadName
		}
		b.t.Dirs = append(b.t.Dirs, d)
		return
	}
	if it.ReadError {
		b.t.Dirs[dir].Flags |= DirUnreadable
	}
	size := it.DSize
	if it.HLink || it.NLink > 1 {
		k := linkKey{f.dev, it.Ino}
		_, dup := b.seen[k]
		if !dup && b.outside != nil && f.dev == b.rootDev {
			dup = b.outside[it.Ino]
		}
		if dup {
			size = 0
		} else {
			b.seen[k] = struct{}{}
			b.t.Links = append(b.t.Links, Link{Domain: f.domain, Dir: dir, Ino: it.Ino})
		}
	}
	b.prog.Size += size
	b.prog.Files++
	b.t.Dirs[dir].Size += size
	if size >= MinFile {
		b.t.Files = append(b.t.Files, File{Dir: dir, UID: it.UID, Name: it.Name, Size: size, MTime: it.MTime, BadName: bad})
		return
	}
	k := cellKey{ext: b.t.extID(b.ids, it.Name), uid: int32(it.UID), age: AgeOf(b.t.At, it.MTime)}
	c := f.cells[k]
	if c == nil {
		if f.cells == nil {
			f.cells = map[cellKey]*Cell{}
		}
		c = &Cell{Ext: k.ext, UID: it.UID, Age: k.age}
		f.cells[k] = c
	}
	c.N++
	c.Size += size
}

// next는 빈칸을 건너뛴 다음 바이트다.
func next(br *bufio.Reader) (byte, error) {
	for {
		c, err := br.ReadByte()
		if err != nil {
			return 0, err
		}
		if c != ' ' && c != '\n' && c != '\r' && c != '\t' {
			return c, nil
		}
	}
}

func expect(br *bufio.Reader, want byte) error {
	c, err := next(br)
	if err != nil {
		return err
	}
	if c != want {
		return fmt.Errorf("ncdu output: want %q, got %q", want, c)
	}
	return nil
}

// object는 객체 하나(중첩 없음, 다만 문자열 안의 괄호는 있을 수 있음)를 buf에 읽는다.
func object(br *bufio.Reader, buf []byte) ([]byte, error) {
	buf = buf[:0]
	inString, escaped, depth := false, false, 0
	for {
		c, err := br.ReadByte()
		if err != nil {
			return buf, err
		}
		if buf = append(buf, c); len(buf) > maxItem {
			return buf, errors.New("ncdu output: item is too large")
		}
		switch {
		case escaped:
			escaped = false
		case inString:
			switch c {
			case '\\':
				escaped = true
			case '"':
				inString = false
			}
		case c == '"':
			inString = true
		case c == '{':
			depth++
		case c == '}':
			if depth--; depth == 0 {
				return buf, nil
			}
		}
	}
}

// decode는 항목을 읽는다. bad는 이름이 UTF-8이 아니거나 U+FFFD가 들어 있다는 뜻이다. encoding/json은 잘못된 바이트를
// U+FFFD로 바꾸므로 서로 다른 이름이 같아질 수 있다.
func decode(b []byte) (it item, bad bool, err error) {
	if err := json.Unmarshal(b, &it); err != nil {
		return it, false, fmt.Errorf("ncdu output: %w", err)
	}
	return it, !utf8.Valid(b) || strings.ContainsRune(it.Name, utf8.RuneError), nil
}
