//go:build darwin || windows

package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestFixedLlamaLaunchPinsBytesWhileSharedFilesCanBeReplaced(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, llamaBinaryName())
	if err := os.WriteFile(path, []byte("verified executable"), 0755); err != nil {
		t.Fatal(err)
	}
	pin := "ea3574b1aebaf4dec443cf9b4d0c8a96088db20f1a1e89f4c67129f74c299ad6" // pragma: allowlist secret -- Darwin test fixture checksum
	if runtime.GOOS == "windows" {
		pin = "841c2a91a4ba2376addf175246555e87d51a9677982fb2be2edc645e3e1e52e1" // pragma: allowlist secret -- Windows test fixture checksum
	}
	proof := llamaExecutionProof{workRoot: t.TempDir(), bundleSHA256: pin}
	private, release, err := proof.prepare(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	// APFS preserves the pinned clone; Windows holds the shared inode read-only.
	err = os.WriteFile(path, []byte("replacement"), 0755)
	if runtime.GOOS == "darwin" && err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" && err == nil {
		t.Fatal("Windows changed pinned bytes")
	}
	bytes, err := os.ReadFile(private)
	if err != nil || string(bytes) != "verified executable" {
		t.Fatalf("private launch bytes: %q, %v", bytes, err)
	}
	release()
	if _, err := os.Stat(private); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("execution view survived release: %v", err)
	}
	if err := os.WriteFile(path, []byte("replacement"), 0755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := proof.prepare(context.Background(), path); !errors.Is(err, ErrEngineBinaryHashMismatch) {
		t.Fatalf("unexpected release accepted: %v", err)
	}
}
