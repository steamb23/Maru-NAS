package worker

import (
	"errors"
	"io/fs"
	"net"
	"os"
	"syscall"
	"time"

	"maru/backend/config"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/scan"
)

// 디스크 용량 분석의 스캔. fs.scan은 worker가 이미 강등된 사용자 권한으로 ncdu를 실행하고, disk.scan은 별도의 읽기 전용
// 스캔 서비스(maru-scan)에 맡기고 그 출력을 전달만 한다. 도우미는 root여도 남의 파일을 읽을 권한
// (CAP_DAC_READ_SEARCH)이 없고, 그 권한을 더하지 않으려고 나눴다(.claude/docs/disk-usage.md의 "전체 스캔").

// scanConfig는 fs.scan이 쓰는 스캔 설정이다.
func (c Config) scanConfig() scan.Config {
	s := c.Scan
	if s.MountInfo == nil {
		s.MountInfo = c.MountInfo
	}
	return s
}

func scanFolder(job Job, cfg Config, c idleConn) error {
	return scan.Folder(c.conn, c, cfg.scanConfig(), func() (*os.File, error) {
		var p proto.ScanParams
		if err := proto.DecodeParams(job.Params, &p); err != nil {
			return nil, err
		}
		bs, err := bases(job, cfg)
		if err != nil {
			return nil, err
		}
		t, err := resolve(p.Path, bs)
		if err != nil {
			return nil, err
		}
		return scan.OpenDir(t.base, t.rel)
	})
}

// dialScan은 스캔 서비스의 소켓에 붙는다.
func dialScan() (net.Conn, error) {
	return net.DialTimeout("unix", config.ScanSocket, 5*time.Second)
}

// scanDisk는 요청을 스캔 서비스에 넘기고 응답과 스트림을 그대로 전달한다. 대상 검사는 스캔 서비스가 한다.
func scanDisk(job Job, cfg Config, c idleConn) error {
	var sc net.Conn
	resp, err := func() (proto.Response, error) {
		var p proto.DiskScanParams
		if err := proto.DecodeParams(job.Params, &p); err != nil {
			return proto.Response{}, err
		}
		var err error
		if sc, err = cfg.ScanDial(); err != nil {
			if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED) {
				return proto.Response{}, proto.NewError(proto.CodeScanUnavailable)
			}
			return proto.Response{}, err
		}
		req := proto.Request{V: proto.Version, Op: proto.OpRun, Scope: proto.ScopeRoot, Action: proto.ActionDiskScan, Params: job.Params}
		if err := proto.WriteRequest(sc, req); err != nil {
			return proto.Response{}, err
		}
		sc.SetReadDeadline(time.Now().Add(opWait))
		resp, err := proto.ReadResponse(sc)
		if err != nil {
			// 동시에 실행할 수 있는 수를 넘으면 systemd가 연결을 바로 닫는다.
			return proto.Response{}, proto.NewError(proto.CodeBusy)
		}
		return resp, resp.Err()
	}()
	if sc != nil {
		defer sc.Close()
	}
	if err != nil {
		e := toError(err)
		c.respond(proto.Fail(e))
		return e
	}
	if err := c.respond(resp); err != nil {
		return proto.NewError(proto.CodeCanceled)
	}
	// maru가 연결을 끊으면 스캔 서비스와의 연결도 닫아 ncdu를 끝낸다.
	go func() {
		var b [1]byte
		c.conn.Read(b[:])
		sc.Close()
	}()
	// 스캔 서비스는 조용한 동안에도 신호를 보내므로 조각마다 마감 시각을 늦춘다. 중간에 끊기면 연결만 끊겨, 받는 쪽이
	// 잘린 결과임을 안다.
	return proto.RelayStream(c, &liveConn{sc})
}

// opWait는 스캔 서비스의 첫 응답과 조각 사이를 기다리는 시간이다(신호 간격 15초보다 길다).
const opWait = time.Minute

// liveConn은 읽을 때마다 마감 시각을 늦춘다.
type liveConn struct{ net.Conn }

func (l *liveConn) Read(p []byte) (int, error) {
	l.SetReadDeadline(time.Now().Add(opWait))
	return l.Conn.Read(p)
}
