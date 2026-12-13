package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// serveConfig is what `serve` was told: where KesherAI listens, where the state
// lives, and how the node joins the tailnet.
type serveConfig struct {
	dir         string // the tsnet profile, the codes, admin.json
	core        string // the local KesherAI server this tunnel leads to
	authKey     string // a pre-authorized key for this node ("" = the profile in dir)
	hostname    string // this node's name in the tailnet
	tailnetPort int    // where the tunnel listens inside the tailnet
	admin       string // the loopback address of the admin API
}

// readyLine is written to stdout once, so whoever started the sidecar learns
// where the admin API is without reading any file. Everything else the sidecar
// prints goes to stderr.
type readyLine struct {
	V          int    `json:"v"`
	Event      string `json:"event"`
	Admin      string `json:"admin"`
	AdminToken string `json:"adminToken"`
	URL        string `json:"url"`
}

// adminInfo is what `pair` and `status` read from admin.json.
type adminInfo struct {
	Admin string `json:"admin"`
	Token string `json:"token"`
	URL   string `json:"url"`
}

// app is the running sidecar: the tunnel from the tailnet to KesherAI, and the
// loopback API KesherAI calls to mint codes.
type app struct {
	cfg    serveConfig
	codes  *pairingStore
	node   *node
	proxy  *httputil.ReverseProxy
	tunnel *http.Server
}

// runServe brings the node up and serves two things: the admin API on the
// loopback (for KesherAI, with a random token of its own), and every request
// the phone sends through the tailnet.
//
// @param args - The command line after `serve`.
// @returns nil when the sidecar was stopped cleanly.
func runServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	dir := fs.String("dir", defaultDir(), "state folder (the tsnet profile, the codes, admin.json)")
	core := fs.String("core", envOr("KESHER_CORE_URL", "http://127.0.0.1:7420"), "the local KesherAI server this tunnel leads to")
	authKey := fs.String("auth-key", os.Getenv("KESHER_TAILNET_AUTH_KEY"), "pre-authorized key for this node (empty: the profile already in --dir)")
	hostname := fs.String("hostname", "kesherai", "this node's name in the tailnet")
	tailnetPort := fs.Int("tailnet-port", 8443, "port to listen on inside the tailnet")
	admin := fs.String("admin", "127.0.0.1:0", "loopback address of the admin API (port 0 = a free one)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	cfg := serveConfig{dir: *dir, core: *core, authKey: *authKey, hostname: *hostname, tailnetPort: *tailnetPort, admin: *admin}
	if cfg.dir == "" {
		cfg.dir = defaultDir()
	}
	if err := os.MkdirAll(cfg.dir, 0o700); err != nil {
		return err
	}
	target, err := url.Parse(cfg.core)
	if err != nil || target.Scheme == "" {
		return fmt.Errorf("--core must be an address like http://127.0.0.1:7420, got %q", cfg.core)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	codes, err := loadPairing(filepath.Join(cfg.dir, "pairing.json"))
	if err != nil {
		return err
	}
	n, err := startNode(ctx, cfg)
	if err != nil {
		return err
	}
	defer n.close()

	a := &app{cfg: cfg, codes: codes, node: n, proxy: httputil.NewSingleHostReverseProxy(target)}
	a.proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		log.Printf("proxy %s: %v", r.URL.Path, err)
		http.Error(w, "KesherAI is not answering.", http.StatusBadGateway)
	}
	a.tunnel = &http.Server{Handler: http.HandlerFunc(a.tunnelRequest)}

	adminLn, err := net.Listen("tcp", cfg.admin)
	if err != nil {
		return fmt.Errorf("admin API on %s: %w", cfg.admin, err)
	}
	// The admin API carries the codes' keys: it stays on this computer, whatever
	// the flag said.
	if !isLoopbackAddr(adminLn.Addr()) {
		_ = adminLn.Close()
		return fmt.Errorf("the admin API must stay on this computer, not on %s", adminLn.Addr())
	}
	adminToken, err := randomToken()
	if err != nil {
		return err
	}
	adminSrv := &http.Server{Handler: a.adminHandler(adminToken)}
	go func() {
		if err := adminSrv.Serve(adminLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("admin API: %v", err)
		}
	}()
	defer adminSrv.Close()

	info := adminInfo{Admin: adminLn.Addr().String(), Token: adminToken, URL: n.url(cfg.tailnetPort)}
	if err := writeAdminFile(filepath.Join(cfg.dir, "admin.json"), info); err != nil {
		return err
	}
	ready := readyLine{V: 1, Event: "ready", Admin: info.Admin, AdminToken: adminToken, URL: info.URL}
	if err := json.NewEncoder(os.Stdout).Encode(ready); err != nil {
		return err
	}
	log.Printf("tunnel on %s -> %s", info.URL, cfg.core)

	tunnelErr := make(chan error, 1)
	go func() {
		if err := a.tunnel.Serve(n.ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			tunnelErr <- err
			return
		}
		tunnelErr <- nil
	}()

	select {
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = a.tunnel.Shutdown(shutdown)
		<-tunnelErr
		return nil
	case err := <-tunnelErr:
		if err != nil {
			return fmt.Errorf("tunnel: %w", err)
		}
		return nil
	}
}

// tunnelRequest is one request from the phone. The one-time code from the QR is
// swapped for that phone's own device key here, and the request reaches
// KesherAI with the phone's tailnet address — never as this computer itself,
// so KesherAI's own token check still stands.
//
// @param w - Where the answer goes.
// @param r - The request, over the tailnet.
func (a *app) tunnelRequest(w http.ResponseWriter, r *http.Request) {
	peer := peerOf(r)
	// KesherAI reads the address from here and treats the request as traffic
	// through a Tailscale tunnel, so the "internet link" rules apply to it. Both
	// headers are ours, written on the loopback, where no stranger can add them.
	r.Header.Set("X-Forwarded-For", peer)
	r.Header.Set("Tailscale-Funnel-Request", "1")

	q := r.URL.Query()
	if code := q.Get("token"); code != "" {
		key, ok := a.redeem(w, code, peer)
		if !ok {
			return
		}
		if key != "" {
			q.Set("token", key)
			r.URL.RawQuery = q.Encode()
		}
	}
	if h := r.Header.Get("Authorization"); strings.HasPrefix(h, "Bearer ") {
		key, ok := a.redeem(w, strings.TrimPrefix(h, "Bearer "), peer)
		if !ok {
			return
		}
		if key != "" {
			r.Header.Set("Authorization", "Bearer "+key)
		}
	}
	a.proxy.ServeHTTP(w, r)
}

// redeem decides what a presented token becomes: the key it stands for, nothing
// (it is not one of our codes and goes on as it is), or a refusal.
//
// @param w - Where a refusal is written.
// @param code - What the request presented.
// @param peer - The phone's tailnet address.
// @returns The key to swap in, and whether the request may go on.
func (a *app) redeem(w http.ResponseWriter, code, peer string) (string, bool) {
	switch status, key := a.codes.redeem(code, peer, time.Now()); status {
	case redeemExpired:
		http.Error(w, "This QR code has expired. Make a new one on the computer.", http.StatusGone)
		return "", false
	case redeemForeign:
		http.Error(w, "This QR code was already used on another phone.", http.StatusGone)
		return "", false
	case redeemOK:
		return key, true
	default:
		return "", true
	}
}

// adminHandler is the API KesherAI calls over the loopback only: it mints codes
// and reports what the tunnel is. It is never served on the tailnet.
//
// @param token - The bearer token of this run, printed on the ready line.
// @returns The handler.
func (a *app) adminHandler(token string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/status", func(w http.ResponseWriter, r *http.Request) {
		if !a.authorize(w, r, token) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ready": true,
			"url":   a.node.url(a.cfg.tailnetPort),
			"core":  a.cfg.core,
			"codes": a.codes.live(),
		})
	})
	mux.HandleFunc("/v1/pair", func(w http.ResponseWriter, r *http.Request) {
		if !a.authorize(w, r, token) {
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST only"})
			return
		}
		var body struct {
			Key string `json:"key"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unreadable request"})
			return
		}
		code, exp, err := a.codes.mint(body.Key, time.Now())
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"code": code,
			"exp":  exp,
			"url":  a.node.url(a.cfg.tailnetPort),
		})
	})
	return mux
}

// authorize accepts only this run's admin token.
func (a *app) authorize(w http.ResponseWriter, r *http.Request, token string) bool {
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if got != "" && subtle.ConstantTimeCompare([]byte(got), []byte(token)) == 1 {
		return true
	}
	writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "the admin token is required"})
	return false
}

// runPair asks the running sidecar for a code that stands for one device key.
//
// @param args - The command line after `pair`.
// @returns nil when the code was minted and printed as JSON.
func runPair(args []string) error {
	fs := flag.NewFlagSet("pair", flag.ContinueOnError)
	dir := fs.String("dir", defaultDir(), "state folder")
	key := fs.String("key", "", "the device key the code is exchanged for")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	info, err := readAdminFile(filepath.Join(stateDir(*dir), "admin.json"))
	if err != nil {
		return err
	}
	out, err := adminCall(info, http.MethodPost, "/v1/pair", map[string]string{"key": *key})
	if err != nil {
		return err
	}
	fmt.Println(string(out))
	return nil
}

// runStatus prints what the running sidecar reports.
//
// @param args - The command line after `status`.
// @returns nil when the answer was printed.
func runStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	dir := fs.String("dir", defaultDir(), "state folder")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	info, err := readAdminFile(filepath.Join(stateDir(*dir), "admin.json"))
	if err != nil {
		return err
	}
	out, err := adminCall(info, http.MethodGet, "/v1/status", nil)
	if err != nil {
		return err
	}
	fmt.Println(string(out))
	return nil
}

// adminCall reaches the loopback admin API with the run's token.
func adminCall(info adminInfo, method, path string, body any) ([]byte, error) {
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, "http://"+info.Admin+path, rdr)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+info.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	out, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 300 {
		return nil, fmt.Errorf("%s: %s", path, strings.TrimSpace(string(out)))
	}
	return out, nil
}

// writeAdminFile records where the running sidecar's admin API is (0600: it
// carries that run's token).
func writeAdminFile(path string, info adminInfo) error {
	b, err := json.MarshalIndent(info, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// readAdminFile reads what a running sidecar left for `pair` and `status`.
func readAdminFile(path string) (adminInfo, error) {
	var info adminInfo
	b, err := os.ReadFile(path)
	if err != nil {
		return info, fmt.Errorf("the sidecar is not running (no %s): %w", path, err)
	}
	if err := json.Unmarshal(b, &info); err != nil {
		return info, err
	}
	if info.Admin == "" {
		return info, fmt.Errorf("%s has no address", path)
	}
	return info, nil
}

// peerOf the address the request really came from (the tailnet address of the
// phone, since the listener only accepts those).
func peerOf(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// isLoopbackAddr whether the admin API stayed on this computer.
func isLoopbackAddr(a net.Addr) bool {
	tcp, ok := a.(*net.TCPAddr)
	return ok && tcp.IP.IsLoopback()
}

// writeJSON one answer, as JSON.
func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// stateDir the folder a flag pointed at, or the default one.
func stateDir(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	return defaultDir()
}

// defaultDir the state folder: KESHER_SIDECAR_DIR, or the one beside KesherAI.
func defaultDir() string {
	if v := os.Getenv("KESHER_SIDECAR_DIR"); v != "" {
		return v
	}
	return ".kesher-sidecar"
}

// envOr an environment variable, or the fallback.
func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
