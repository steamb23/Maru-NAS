package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/netip"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// result는 명령 하나의 출력이다. main은 stdout을 쓰고 wait만큼 기다린 뒤 stderr를 쓴다(로그인 대기처럼 JSON을 먼저
// 내고 시간이 다 된 뒤 실패하는 순서를 흉내 낸다).
type result struct {
	stdout, stderr []byte
	code           int
	wait           time.Duration
}

// 실제 CLI의 문구(1.104.7).
const (
	msgDaemonDown      = "failed to connect to local tailscaled; it doesn't appear to be running (sudo systemctl start tailscaled ?)\n"
	msgUpTimeout       = "timeout waiting for Tailscale service to enter a Running state; check health with \"tailscale status\"\n"
	msgExitConflict    = "Cannot advertise an exit node and use an exit node at the same time.\n"
	accidentalUpPrefix = "Error: changing settings via 'tailscale up' requires mentioning all\n" +
		"non-default flags. To proceed, either re-run your command with --reset or\n" +
		"use the command below to explicitly mention the current value of\n" +
		"all non-default settings:\n\n" +
		"\ttailscale up"
)

// upLoginWait는 로그인 주소를 낸 up --json이 시간 초과로 끝나기까지 기다리는 시간이다(실제로는 --timeout만큼 기다린다).
const upLoginWait = 1500 * time.Millisecond

func run(st *state, args []string, now time.Time) result {
	if len(args) == 0 {
		return fail(2, "usage: tailscale <command> [flags]\n")
	}
	if st.DaemonDown {
		return fail(1, msgDaemonDown)
	}
	st.advance(now)
	cmd, rest := args[0], args[1:]
	switch {
	case cmd == "status":
		if !slices.Equal(rest, []string{"--json"}) {
			return fail(2, "faketailscale: only `status --json` is supported\n")
		}
		return jsonOut(statusJSON(st, now), "  ")
	case cmd == "get":
		if !slices.Equal(rest, []string{"--json"}) {
			return fail(2, "faketailscale: only `get --json` is supported\n")
		}
		return jsonOut(st.Prefs, "  ")
	case cmd == "dns" && slices.Equal(rest, []string{"status", "--json"}):
		return jsonOut(dnsStatusJSON(st), "  ")
	case (cmd == "serve" || cmd == "funnel") && slices.Equal(rest, []string{"status", "--json"}):
		return serveStatus(st)
	case cmd == "lock" && slices.Equal(rest, []string{"status", "--json"}):
		return jsonOut(map[string]any{
			"Enabled":       false,
			"PublicKey":     fmt.Sprintf("tlpub:%x", sha256.Sum256([]byte("lock "+selfOSName))),
			"NodeKey":       nodeKey(selfOSName),
			"SchemaVersion": "1",
		}, "  ")
	case cmd == "ping":
		return ping(st, rest, now)
	case cmd == "up":
		return up(st, rest, now)
	case cmd == "down":
		if len(rest) > 0 {
			return fail(1, "too many non-flag arguments: "+strconv.Quote(strings.Join(rest, " "))+"\n")
		}
		if st.Backend == stateRunning {
			st.Backend = stateStopped
		}
		return result{}
	case cmd == "logout":
		if len(rest) > 0 {
			return fail(1, "too many non-flag arguments: "+strconv.Quote(strings.Join(rest, " "))+"\n")
		}
		st.Backend = stateNeedsLogin
		st.AuthURL = ""
		st.LoginAt = time.Time{}
		return result{}
	case cmd == "set":
		return set(st, rest)
	}
	return fail(2, fmt.Sprintf("faketailscale: unsupported command %q\n", strings.Join(args, " ")))
}

func fail(code int, msg string) result {
	return result{stderr: []byte(msg), code: code}
}

func jsonOut(v any, indent string) result {
	b, err := json.MarshalIndent(v, "", indent)
	if err != nil {
		return fail(1, err.Error()+"\n")
	}
	return result{stdout: append(b, '\n')}
}

// flagArg는 --이름=값, --이름 값, --이름(불) 꼴의 플래그 하나다.
type flagArg struct {
	name, value string
	hasValue    bool
}

// parseFlags는 Go flag 패키지처럼 플래그를 읽는다. bools는 값 없이 쓸 수 있는 이름이다. 플래그가 아닌 인자는 rest다.
func parseFlags(args []string, bools func(string) bool) (flags []flagArg, rest []string, err error) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") || a == "-" {
			rest = append(rest, args[i:]...)
			break
		}
		name := strings.TrimLeft(a, "-")
		f := flagArg{name: name}
		if n, v, ok := strings.Cut(name, "="); ok {
			f = flagArg{name: n, value: v, hasValue: true}
		} else if !bools(name) {
			if i+1 >= len(args) {
				return nil, nil, fmt.Errorf("flag needs an argument: -%s", name)
			}
			i++
			f.value, f.hasValue = args[i], true
		}
		flags = append(flags, f)
	}
	return flags, rest, nil
}

func isBoolPref(name string) bool {
	_, ok := prefDefaults[name].(bool)
	return ok
}

// prefValue는 플래그 값을 설정 타입으로 바꾼다.
func prefValue(f flagArg) (any, error) {
	def, ok := prefDefaults[f.name]
	if !ok {
		return nil, fmt.Errorf("flag provided but not defined: -%s", f.name)
	}
	if _, isBool := def.(bool); isBool {
		if !f.hasValue {
			return true, nil
		}
		b, err := strconv.ParseBool(f.value)
		if err != nil {
			return nil, fmt.Errorf("invalid boolean value %q for -%s: parse error", f.value, f.name)
		}
		return b, nil
	}
	return f.value, nil
}

// normalizeRoutes는 --advertise-routes 값을 검사한다. 출구 노드 경로(0.0.0.0/0과 ::/0)는 함께 있을 때만 받고 따로
// 돌려준다.
func normalizeRoutes(v string) (routes string, exit bool, err error) {
	var out []string
	var v4Default, v6Default bool
	for r := range strings.SplitSeq(v, ",") {
		r = strings.TrimSpace(r)
		if r == "" {
			continue
		}
		p, err := netip.ParsePrefix(r)
		if err != nil {
			return "", false, fmt.Errorf("%q is not a valid IP address or CIDR prefix", r)
		}
		if p != p.Masked() {
			return "", false, fmt.Errorf("%s has non-address bits set; expected %s", p, p.Masked())
		}
		switch {
		case p.Bits() == 0 && p.Addr().Is4():
			v4Default = true
		case p.Bits() == 0:
			v6Default = true
		default:
			out = append(out, p.String())
		}
	}
	if v4Default != v6Default {
		return "", false, fmt.Errorf("--advertise-routes: 0.0.0.0/0 and ::/0 must be advertised together (use --advertise-exit-node)")
	}
	return strings.Join(out, ","), v4Default, nil
}

// applyPrefs는 플래그를 설정에 반영하고 서로 맞지 않는 조합을 거절한다. 실패하면 설정을 바꾸지 않는다.
func applyPrefs(st *state, flags []flagArg) error {
	next := map[string]any{}
	for k, v := range st.Prefs {
		next[k] = v
	}
	for _, f := range flags {
		v, err := prefValue(f)
		if err != nil {
			return err
		}
		switch f.name {
		case "advertise-routes":
			routes, exit, err := normalizeRoutes(v.(string))
			if err != nil {
				return err
			}
			v = routes
			if exit {
				next["advertise-exit-node"] = true
			}
		case "exit-node":
			ip := v.(string)
			if ip != "" {
				p, ok := peerByIP(ip)
				if !ok {
					p, ok = peerByName(ip)
				}
				if !ok {
					return fmt.Errorf("invalid value %q for --exit-node; must be IP or unique node name, or empty string to not use an exit node", ip)
				}
				if !p.exitOption {
					return fmt.Errorf("node %s is not advertising an exit node", p.v4)
				}
				v = p.v4
			}
		}
		next[f.name] = v
	}
	if b, _ := next["advertise-exit-node"].(bool); b {
		if s, _ := next["exit-node"].(string); s != "" {
			return fmt.Errorf("%s", strings.TrimSuffix(msgExitConflict, "\n"))
		}
	}
	st.Prefs = next
	return nil
}

func set(st *state, args []string) result {
	flags, rest, err := parseFlags(args, isBoolPref)
	switch {
	case err != nil:
		return fail(1, err.Error()+"\n")
	case len(rest) > 0:
		return fail(1, "too many non-flag arguments: "+strconv.Quote(strings.Join(rest, " "))+"\n")
	case len(flags) == 0:
		return fail(1, "no flags specified\n")
	}
	if err := applyPrefs(st, flags); err != nil {
		return fail(1, err.Error()+"\n")
	}
	return result{}
}

// up은 tailscale up을 흉내 낸다. 되돌림 검사(로그인한 적이 있으면 기본값이 아닌 up 설정을 모두 적어야 함), 플래그 없는
// up(연결만 켬), 로그인 주소 발급(--json이면 JSON, 아니면 stderr 안내)을 한다.
func up(st *state, args []string, now time.Time) result {
	upOnly := map[string]bool{"json": true, "reset": true, "qr": true, "timeout": true}
	flags, rest, err := parseFlags(args, func(n string) bool { return isBoolPref(n) || n == "json" || n == "reset" || n == "qr" })
	switch {
	case err != nil:
		return fail(1, err.Error()+"\n")
	case len(rest) > 0:
		return fail(1, "too many non-flag arguments: "+strconv.Quote(strings.Join(rest, " "))+"\n")
	}
	var asJSON, reset bool
	var prefFlags []flagArg
	mentioned := map[string]bool{}
	for _, f := range flags {
		mentioned[f.name] = true
		switch {
		case f.name == "json":
			asJSON = !f.hasValue || f.value == "true"
		case f.name == "reset":
			reset = !f.hasValue || f.value == "true"
		case upOnly[f.name]:
			if f.name == "timeout" {
				if _, err := time.ParseDuration(f.value); err != nil {
					return fail(1, fmt.Sprintf("invalid value %q for flag -timeout: parse error\n", f.value))
				}
			}
		case slices.Contains(upPrefs, f.name):
			prefFlags = append(prefFlags, f)
		default:
			return fail(1, fmt.Sprintf("flag provided but not defined: -%s\n", f.name))
		}
	}
	if mentioned["exit-node-allow-lan-access"] && !mentioned["exit-node"] {
		return fail(1, "--exit-node-allow-lan-access can only be used with --exit-node\n")
	}
	if st.LoggedIn && !reset {
		if len(flags) == 0 && st.Backend != stateNeedsLogin {
			// 플래그 없는 up: 설정을 바꾸지 않고 연결만 켠다.
			st.Backend = stateRunning
			return result{}
		}
		if missing := revertedPrefs(st, mentioned); len(missing) > 0 {
			return fail(1, accidentalUpPrefix+" "+strings.Join(missing, " ")+"\n")
		}
	}
	// 적지 않은 up 설정은 기본값이 된다.
	next := map[string]any{}
	for k, v := range st.Prefs {
		next[k] = v
	}
	for _, name := range upPrefs {
		if !mentioned[name] {
			next[name] = prefDefaults[name]
		}
	}
	prev := st.Prefs
	st.Prefs = next
	if err := applyPrefs(st, prefFlags); err != nil {
		st.Prefs = prev
		return fail(1, err.Error()+"\n")
	}
	var warn string
	if st.str("advertise-routes") != "" || st.flag("advertise-exit-node") {
		warn = "Warning: IPv6 forwarding is disabled.\nSubnet routes and exit nodes may not work correctly.\nSee https://tailscale.com/s/ip-forwarding\n"
	}
	if st.Backend != stateNeedsLogin {
		st.Backend = stateRunning
		if asJSON {
			return result{stdout: []byte(warn + "{\n\t\"BackendState\": \"Running\"\n}\n")}
		}
		return result{stdout: []byte(warn)}
	}
	// 로그인이 필요하다. Start가 set 전용 설정을 기본값으로 덮는다.
	for k, v := range prefDefaults {
		if !slices.Contains(upPrefs, k) {
			st.Prefs[k] = v
		}
	}
	st.LoginCount++
	st.AuthURL = fmt.Sprintf("https://login.example.com/a/%x", sha256.Sum256([]byte(fmt.Sprint("login ", st.LoginCount, now.UnixNano()))))[:52]
	st.LoginAt = now
	if asJSON {
		js, _ := json.MarshalIndent(map[string]string{"AuthURL": st.AuthURL, "QR": fakeQRDataURL, "BackendState": stateNeedsLogin}, "", "\t")
		return result{stdout: []byte(warn + string(js) + "\n"), stderr: []byte(msgUpTimeout), code: 1, wait: upLoginWait}
	}
	return result{stdout: []byte(warn), stderr: []byte("\nTo authenticate, visit:\n\n\t" + st.AuthURL + "\n\n" + msgUpTimeout), code: 1, wait: upLoginWait}
}

// revertedPrefs는 적지 않아 기본값으로 돌아갈 up 설정이다(실제 CLI가 제안하는 --이름=값 꼴, 이름순).
func revertedPrefs(st *state, mentioned map[string]bool) []string {
	var missing []string
	for _, name := range upPrefs {
		if mentioned[name] {
			continue
		}
		cur, def := st.Prefs[name], prefDefaults[name]
		if fmt.Sprint(cur) == fmt.Sprint(def) {
			continue
		}
		if name == "stateful-filtering" && cur == true {
			continue
		}
		if s, ok := cur.(string); ok {
			missing = append(missing, "--"+name+"="+s)
		} else {
			missing = append(missing, fmt.Sprintf("--%s=%v", name, cur))
		}
	}
	for name, v := range st.HiddenUpPrefs {
		if !mentioned[name] {
			missing = append(missing, "--"+name+"="+v)
		}
	}
	sort.Strings(missing)
	return missing
}

// ping은 tailscale ping을 흉내 낸다. 직접 연결된 기기는 첫 응답에서 끝나고(--until-direct 기본), DERP로만 닿는 기기는
// 횟수를 채운 뒤 "direct connection not established"로 실패한다. 오프라인 기기는 시간 초과다.
func ping(st *state, args []string, now time.Time) result {
	count, untilDirect := 10, true
	timeout := 5 * time.Second
	flags, rest, err := parseFlags(args, func(n string) bool {
		return n == "until-direct" || n == "verbose" || n == "tsmp" || n == "icmp" || n == "peerapi"
	})
	if err != nil {
		return fail(1, err.Error()+"\n")
	}
	for _, f := range flags {
		switch f.name {
		case "c":
			n, err := strconv.Atoi(f.value)
			if err != nil || n < 1 {
				return fail(1, fmt.Sprintf("invalid value %q for flag -c: parse error\n", f.value))
			}
			count = n
		case "timeout":
			d, err := time.ParseDuration(f.value)
			if err != nil {
				return fail(1, fmt.Sprintf("invalid value %q for flag -timeout: parse error\n", f.value))
			}
			timeout = d
		case "until-direct":
			untilDirect = !f.hasValue || f.value == "true"
		case "verbose", "tsmp", "icmp", "peerapi", "size":
		default:
			return fail(1, fmt.Sprintf("flag provided but not defined: -%s\n", f.name))
		}
	}
	switch st.Backend {
	case stateStopped:
		return result{stdout: []byte("Tailscale is stopped.\n"), code: 1}
	case stateNeedsLogin, stateNoState:
		msg := "Logged out.\n"
		if st.AuthURL != "" {
			msg = "Logged out.\nLog in at: " + st.AuthURL + "\n"
		}
		return result{stdout: []byte(msg), code: 1}
	}
	if len(rest) != 1 || rest[0] == "" {
		return fail(1, "usage: tailscale ping <hostname-or-IP>\n")
	}
	target := rest[0]
	if target == selfIPv4 || target == selfIPv6 {
		return result{stdout: []byte(target + " is local Tailscale IP\n")}
	}
	p, ok := peerByIP(target)
	if !ok {
		p, ok = peerByName(target)
	}
	if !ok {
		return fail(1, "unknown hostname or IP: "+strconv.Quote(target)+"\n")
	}
	ip := p.v4
	if target == p.v6 {
		ip = p.v6
	}
	var out bytes.Buffer
	const interval = 150 * time.Millisecond
	if !p.online {
		for range count {
			fmt.Fprintf(&out, "ping %q timed out\n", ip)
		}
		return result{stdout: out.Bytes(), stderr: []byte("no reply\n"), code: 1, wait: min(timeout, time.Second)}
	}
	via := p.endpoint
	if via == "" {
		via = "DERP(" + p.relay + ")"
	}
	for i := range count {
		latency := p.latency + time.Duration(i%3)*time.Millisecond
		fmt.Fprintf(&out, "pong from %s (%s) via %s in %v\n", p.name, ip, via, latency)
		if p.endpoint != "" && untilDirect {
			return result{stdout: out.Bytes(), wait: interval}
		}
	}
	if untilDirect {
		return result{stdout: out.Bytes(), stderr: []byte("direct connection not established\n"), code: 1, wait: time.Duration(count) * interval}
	}
	return result{stdout: out.Bytes(), wait: time.Duration(count) * interval}
}

func serveStatus(st *state) result {
	if len(st.Serve) == 0 {
		return result{stdout: []byte("{}\n")}
	}
	var buf bytes.Buffer
	if err := json.Indent(&buf, st.Serve, "", "  "); err != nil {
		return fail(1, err.Error()+"\n")
	}
	buf.WriteByte('\n')
	return result{stdout: buf.Bytes()}
}
