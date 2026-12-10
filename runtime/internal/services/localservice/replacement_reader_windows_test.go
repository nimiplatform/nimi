//go:build windows

package localservice

import (
	"github.com/nimiplatform/nimi/runtime/internal/fileio"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestAtomicReplacementPreservesAnOpenMetadataReader(t *testing.T) {
	dir := t.TempDir()
	path, next := filepath.Join(dir, "record"), filepath.Join(dir, "next")
	for k, v := range map[string]string{path: "original", next: "replacement"} {
		if err := os.WriteFile(k, []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	reader, err := fileio.OpenSharedRead(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := reader.Close(); err != nil {
			t.Errorf("reader.Close: %v", err)
		}
	}()
	if err := writeFileAtomically(path, []byte("replacement"), 0600); err != nil {
		t.Fatalf("replace with an open reader: %v", err)
	}
	original, err := io.ReadAll(reader)
	if err != nil || string(original) != "original" {
		t.Fatalf("open reader: %q, %v", original, err)
	}
	current, err := fileio.ReadFile(path)
	if err != nil || string(current) != "replacement" {
		t.Fatalf("new reader: %q, %v", current, err)
	}
}
