package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPrivateLlamaAdoptsIndependentBytesOnce(t *testing.T) {
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		t.Skip("desktop release fixture")
	}
	root := t.TempDir()
	m := &Manager{baseDir: filepath.Join(root, "core", "engines"), sharedBaseDir: filepath.Join(root, "environments")}
	dir := filepath.Join(m.sharedBaseDir, "llama", "v1")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, llamaBinaryName())
	if err := os.WriteFile(file, []byte("verified executable"), 0755); err != nil {
		t.Fatal(err)
	}
	pin := "ea3574b1aebaf4dec443cf9b4d0c8a96088db20f1a1e89f4c67129f74c299ad6" // pragma: allowlist secret -- test release checksum
	if runtime.GOOS == "windows" {
		pin = "841c2a91a4ba2376addf175246555e87d51a9677982fb2be2edc645e3e1e52e1" // pragma: allowlist secret -- test release checksum
	}
	private, err := m.adoptSharedLlama(context.Background(), "v1", managedBinaryReleaseAsset{ExecutionSHA256: pin})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, []byte("replaced"), 0755); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(private)
	if err != nil || string(b) != "verified executable" {
		t.Fatalf("shared write changed service bytes: %q %v", b, err)
	}
	if _, err = m.adoptSharedLlama(context.Background(), "v1", managedBinaryReleaseAsset{ExecutionSHA256: pin}); !errors.Is(err, ErrEngineBinaryHashMismatch) {
		t.Fatalf("bad source accepted: %v", err)
	}
	b, err = os.ReadFile(private)
	if err != nil || string(b) != "verified executable" {
		t.Fatal("failed preparation displaced the service version")
	}
}

func TestPinnedReleaseArchiveReusedOffline(t *testing.T) {
	root := t.TempDir()
	content := []byte("immutable package archive")
	pin := sha256Hex(content)
	source := filepath.Join(root, pin)
	if err := os.WriteFile(source, content, 0644); err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(context.Background(), releaseArchiveDirectoryKey{}, root)
	dest := filepath.Join(t.TempDir(), "private.zip")
	if _, err := acquireReleaseArchive(ctx, "", pin, dest, nil); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(source, []byte("changed"), 0644); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(dest)
	if err != nil || string(b) != string(content) {
		t.Fatal("archive staging reused a writable file identity")
	}
	if _, err = acquireReleaseArchive(ctx, "", pin, filepath.Join(t.TempDir(), "bad.zip"), nil); !errors.Is(err, ErrEngineBinaryHashMismatch) {
		t.Fatalf("corrupt archive accepted: %v", err)
	}
}
