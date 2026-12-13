package main

import (
	"path/filepath"
	"testing"
	"time"
)

// A code works for the phone that first uses it, with its own key, every time.
func TestRedeemClaimsForOnePhone(t *testing.T) {
	s := &pairingStore{path: filepath.Join(t.TempDir(), "pairing.json"), entries: map[string]tokenState{}}
	now := time.Unix(1_700_000_000, 0)
	code, exp, err := s.mint("kd_test", now)
	if err != nil {
		t.Fatalf("mint: %v", err)
	}
	if exp != now.Add(pairTTL).Unix() {
		t.Fatalf("expiry = %d, want %d", exp, now.Add(pairTTL).Unix())
	}
	if status, key := s.redeem(code, "100.64.1.2", now); status != redeemOK || key != "kd_test" {
		t.Fatalf("first redeem = %v %q, want redeemOK kd_test", status, key)
	}
	if status, key := s.redeem(code, "100.64.1.2", now.Add(time.Minute)); status != redeemOK || key != "kd_test" {
		t.Fatalf("same phone again = %v %q, want redeemOK", status, key)
	}
	if status, _ := s.redeem(code, "100.64.1.9", now); status != redeemForeign {
		t.Fatalf("another phone = %v, want redeemForeign", status)
	}
	if status, _ := s.redeem("not-a-code", "100.64.1.2", now); status != redeemUnknown {
		t.Fatalf("stranger = %v, want redeemUnknown", status)
	}
}

// A code nobody scans in time is dead.
func TestRedeemExpires(t *testing.T) {
	s := &pairingStore{path: filepath.Join(t.TempDir(), "pairing.json"), entries: map[string]tokenState{}}
	now := time.Unix(1_700_000_000, 0)
	code, _, err := s.mint("kd_test", now)
	if err != nil {
		t.Fatalf("mint: %v", err)
	}
	if status, _ := s.redeem(code, "100.64.1.2", now.Add(pairTTL+time.Second)); status != redeemExpired {
		t.Fatalf("late scan = %v, want redeemExpired", status)
	}
}

// A claim survives a restart: the file holds the hash of the code, who claimed
// it and the key it stands for.
func TestClaimSurvivesRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pairing.json")
	now := time.Unix(1_700_000_000, 0)
	first, err := loadPairing(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	code, _, err := first.mint("kd_test", now)
	if err != nil {
		t.Fatalf("mint: %v", err)
	}
	if status, _ := first.redeem(code, "100.64.1.2", now); status != redeemOK {
		t.Fatalf("first redeem = %v, want redeemOK", status)
	}
	again, err := loadPairing(path)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if status, key := again.redeem(code, "100.64.1.2", now); status != redeemOK || key != "kd_test" {
		t.Fatalf("after restart = %v %q, want redeemOK kd_test", status, key)
	}
	if status, _ := again.redeem(code, "100.64.1.9", now); status != redeemForeign {
		t.Fatalf("another phone after restart = %v, want redeemForeign", status)
	}
}

// A code needs a key to stand for: minting without one is refused.
func TestMintNeedsKey(t *testing.T) {
	s := &pairingStore{path: filepath.Join(t.TempDir(), "pairing.json"), entries: map[string]tokenState{}}
	if _, _, err := s.mint("", time.Now()); err == nil {
		t.Fatal("mint without a key succeeded, want an error")
	}
}
