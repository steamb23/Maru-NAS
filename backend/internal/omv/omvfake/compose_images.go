package omvfake

import "encoding/json"

// fakeImages는 컨테이너 관리자 이미지 보기의 가짜 상태다. Server.images에 둔다. s.mu를 쥔 채로 읽고 쓴다.
type fakeImages struct{}

// initImages는 New가 부르는 이미지 보기의 기본 상태다.
func (s *Server) initImages() {}

// handleImages는 compose 플러그인의 이미지 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
func (s *Server) handleImages(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	return nil, nil, false
}

// pruneImages는 Compose.doPrune의 이미지 명령(image prune, image prune --all)을 처리한다. 처리했으면 백그라운드 작업과 true를 돌려준다.
// containers.go의 prune이 부른다. s.mu를 쥔 채로 부른다.
func (s *Server) pruneImages(command string) (*bgJob, bool) {
	return nil, false
}
