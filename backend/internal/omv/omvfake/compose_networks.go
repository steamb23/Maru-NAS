package omvfake

import "encoding/json"

// fakeNetworks는 컨테이너 관리자 네트워크 보기의 가짜 상태다. Server.networks에 둔다. s.mu를 쥔 채로 읽고 쓴다.
type fakeNetworks struct{}

// initNetworks는 New가 부르는 네트워크 보기의 기본 상태다.
func (s *Server) initNetworks() {}

// handleNetworks는 compose 플러그인의 네트워크 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
func (s *Server) handleNetworks(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	return nil, nil, false
}

// pruneNetworks는 Compose.doPrune의 네트워크 명령(network prune)을 처리한다. 처리했으면 백그라운드 작업과 true를 돌려준다.
// containers.go의 prune이 부른다. s.mu를 쥔 채로 부른다.
func (s *Server) pruneNetworks(command string) (*bgJob, bool) {
	return nil, false
}
