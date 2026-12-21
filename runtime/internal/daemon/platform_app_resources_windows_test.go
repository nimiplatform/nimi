//go:build windows && !nimi_windows_source_local_development

package daemon

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveWindowsProtectedPlatformAppResources(t *testing.T) {
	programFiles := t.TempDir()
	installRoot := filepath.Join(programFiles, "Nimi")
	resourcesRoot := filepath.Join(installRoot, "resources")
	if err := os.MkdirAll(filepath.Join(resourcesRoot, "nimi-apps"), 0o755); err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(installRoot, "nimi.exe")
	if err := os.WriteFile(executable, []byte("synthetic signed runtime"), 0o600); err != nil {
		t.Fatal(err)
	}

	actualRoot, err := resolveWindowsProtectedPlatformAppResources(executable, programFiles)
	if err != nil {
		t.Fatalf("resolve fixed Platform resources: %v", err)
	}
	if actualRoot != filepath.Join(resourcesRoot, "nimi-apps") {
		t.Fatalf("resolved platform resources root = %q", actualRoot)
	}

	outside := filepath.Join(t.TempDir(), "nimi.exe")
	if err := os.WriteFile(outside, []byte("synthetic signed runtime"), 0o600); err != nil {
		t.Fatal(err)
	}
	if outsideRoot, err := resolveWindowsProtectedPlatformAppResources(outside, programFiles); err != nil || outsideRoot != "" {
		t.Fatalf("outside Program Files platform resources root = (%q, %v), want fail-closed absence", outsideRoot, err)
	}

	if err := os.RemoveAll(filepath.Join(resourcesRoot, "nimi-apps")); err != nil {
		t.Fatal(err)
	}
	if platformRoot, err := resolveWindowsProtectedPlatformAppResources(executable, programFiles); err == nil || platformRoot != "" {
		t.Fatalf("missing platform resources root = (%q, %v), want fail-closed error", platformRoot, err)
	}
}

func TestResolveWindowsProtectedPlatformAppResourcesRejectsReparse(t *testing.T) {
	programFiles := t.TempDir()
	installRoot := filepath.Join(programFiles, "Nimi")
	if err := os.MkdirAll(installRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(installRoot, "nimi.exe")
	if err := os.WriteFile(executable, []byte("synthetic signed runtime"), 0o600); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.Mkdir(filepath.Join(outside, "nimi-apps"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(installRoot, "resources")); err != nil {
		t.Skipf("Windows symlink privilege unavailable: %v", err)
	}
	if _, err := resolveWindowsProtectedPlatformAppResources(executable, programFiles); err == nil {
		t.Fatal("reparse-point Platform resources were accepted")
	}
}
