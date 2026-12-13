package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// how long a code waits for a phone to scan it.
const pairTTL = 10 * time.Minute

// redeemResult says what to do with a token that arrived with a request.
type redeemResult int

const (
	redeemUnknown redeemResult = iota // not a one-time code: it goes on unchanged
	redeemOK                          // swap it for the key it stands for
	redeemExpired                     // never scanned in time: refuse
	redeemForeign                     // another phone already claimed it: refuse
)

// tokenState is what one minted code is now. Only the SHA-256 of the code is
// ever written to disk, so the state file is useless without the QR code, and
// `claimed` is the tailnet address of the phone that first used it: that is
// what makes the code one-time — one phone, not a photo passed around.
type tokenState struct {
	Expires int64  `json:"expires"`
	Claimed string `json:"claimed,omitempty"`
	Key     string `json:"key,omitempty"`
}

// pairingStore holds every code, in memory and in one file beside the tsnet
// profile. It is written under the store's mutex.
type pairingStore struct {
	mu      sync.Mutex
	path    string
	entries map[string]tokenState
}

// loadPairing reads the codes (a missing file is an empty store).
//
// @param path - The state file, `pairing.json` in the sidecar's folder.
// @returns The store, or the reason it could not be read.
func loadPairing(path string) (*pairingStore, error) {
	s := &pairingStore{path: path, entries: map[string]tokenState{}}
	b, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return s, nil
		}
		return nil, err
	}
	if len(b) > 0 {
		if err := json.Unmarshal(b, &s.entries); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
	}
	return s, nil
}

// mint makes a fresh code for one device key.
//
// @param key - The device key the phone gets on its first request (never the shared token).
// @param now - The clock, so the tests can move it.
// @returns The code (put in the QR), and its expiry in Unix seconds.
func (s *pairingStore) mint(key string, now time.Time) (string, int64, error) {
	if key == "" {
		return "", 0, errors.New("a code needs a device key to stand for")
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", 0, err
	}
	code := base64.RawURLEncoding.EncodeToString(raw)
	exp := now.Add(pairTTL).Unix()

	s.mu.Lock()
	defer s.mu.Unlock()
	// Codes nobody scanned are swept as they are made.
	for h, e := range s.entries {
		if e.Claimed == "" && e.Expires < now.Unix() {
			delete(s.entries, h)
		}
	}
	s.entries[hashOf(code)] = tokenState{Expires: exp, Key: key}
	if err := s.save(); err != nil {
		return "", 0, err
	}
	return code, exp, nil
}

// redeem checks a token that arrived with a request from peer (the phone's
// tailnet address). The first phone to use an unclaimed code claims it — with
// the key it stands for, and for as long as the sidecar runs; a code nobody
// scanned in time is dead, and a code another phone claimed is refused.
//
// @param code - What the request presented as its token.
// @param peer - The address the request came from.
// @param now - The clock, so the tests can move it.
// @returns What to do, and the key to swap in when it is redeemOK.
func (s *pairingStore) redeem(code, peer string, now time.Time) (redeemResult, string) {
	hash := hashOf(code)
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.entries[hash]
	if !ok {
		return redeemUnknown, ""
	}
	if st.Claimed != "" {
		if st.Claimed == peer {
			return redeemOK, st.Key
		}
		return redeemForeign, ""
	}
	if now.Unix() > st.Expires {
		return redeemExpired, ""
	}
	st.Claimed = peer
	s.entries[hash] = st
	// The claim must survive a restart, or a restart would hand the code to a second phone.
	_ = s.save()
	return redeemOK, st.Key
}

// live counts the codes that still exist (claimed or waiting).
func (s *pairingStore) live() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.entries)
}

// save writes the store (called with the mutex held).
func (s *pairingStore) save() error {
	b, err := json.Marshal(s.entries)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// hashOf what a code is filed under.
func hashOf(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

// randomToken is a bearer token for one run (the admin API's).
func randomToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}
