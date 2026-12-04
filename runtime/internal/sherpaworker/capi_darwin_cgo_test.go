//go:build darwin && arm64 && cgo

package sherpaworker

import (
	"errors"
	"path/filepath"
	"testing"
)

func TestVerifyDarwinSherpaPackageTrustBundledVsExternal(t *testing.T) {
	bundledDir := filepath.Join(t.TempDir(), "Nimi.app", "Contents", "Frameworks", "sherpa-onnx")
	externalDir := filepath.Join(t.TempDir(), "managed-sherpa")

	// Dev mode (no embedded Team ID -> bundled == "") permits managed directories without bundled signature verification.
	verifyCalls := 0
	if err := verifyDarwinSherpaPackageTrustWith(externalDir, "", func() error {
		verifyCalls++
		return nil
	}); err != nil {
		t.Fatalf("dev mode unexpectedly failed: %v", err)
	}
	if verifyCalls != 0 {
		t.Fatalf("dev mode invoked bundled signature verifier %d times, want 0", verifyCalls)
	}

	// Production signed mode with exact bundled dir verifies Developer ID signatures.
	if err := verifyDarwinSherpaPackageTrustWith(bundledDir, bundledDir, func() error {
		verifyCalls++
		return nil
	}); err != nil {
		t.Fatalf("matching bundled dir failed: %v", err)
	}
	if verifyCalls != 1 {
		t.Fatalf("matching bundled dir verifier calls = %d, want 1", verifyCalls)
	}

	// Signature verification failure must fail closed.
	sigErr := errors.New("invalid Developer ID signature")
	if err := verifyDarwinSherpaPackageTrustWith(bundledDir, bundledDir, func() error {
		return sigErr
	}); !errors.Is(err, sigErr) {
		t.Fatalf("signature failure = %v, want %v", err, sigErr)
	}

	// External directory must fail closed unconditionally when bundledDir is set,
	// even if bundledDir does not exist on disk (no silent fallback to managed dir).
	if err := verifyDarwinSherpaPackageTrustWith(externalDir, bundledDir, func() error {
		t.Fatal("verifier must not be called for non-bundled directory")
		return nil
	}); err == nil {
		t.Fatal("external package directory unexpectedly succeeded in signed bundled mode")
	}
}
