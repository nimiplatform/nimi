//go:build darwin

package app

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/fileio"
	"golang.org/x/sys/unix"
)

func TestLocalDevelopmentProjectIdentityAcrossMounts(t *testing.T) {
	root := t.TempDir()
	id, err := localDevelopmentCanonicalProjectFileID(root)
	if err != nil || id == "" {
		t.Fatalf("observe project: %q, %v", id, err)
	}
	dir, err := os.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	fd := int(dir.Fd())
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		t.Fatal(err)
	}
	volume, err := fileio.VolumeUUID(fd)
	if err != nil || volume == [16]byte{} {
		t.Fatalf("read project volume: %v", err)
	}
	st.Dev++
	if localDevelopmentVnodeID(volume, st) != id {
		t.Fatal("changing the mount device number invalidated the same directory")
	}
	other := volume
	other[15] ^= 1
	if localDevelopmentVnodeID(other, st) == id {
		t.Fatal("a different volume reused the project identity")
	}
	for field, modify := range map[string]func(*unix.Stat_t){
		"inode":      func(s *unix.Stat_t) { s.Ino++ },
		"generation": func(s *unix.Stat_t) { s.Gen++ },
		"birth":      func(s *unix.Stat_t) { s.Btim.Nsec++ },
		"owner":      func(s *unix.Stat_t) { s.Uid++ },
		"group":      func(s *unix.Stat_t) { s.Gid++ },
	} {
		changed := st
		modify(&changed)
		if localDevelopmentVnodeID(volume, changed) == id {
			t.Errorf("ignored altered %s", field)
		}
	}
	if _, err := fileio.VolumeUUID(-1); err == nil {
		t.Fatal("invalid descriptor returned a volume")
	}
}

func TestLocalDevelopmentProjectIdentityReplacement(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "project")
	openID := func(path string) string {
		t.Helper()
		id, err := localDevelopmentCanonicalProjectFileID(path)
		if err != nil || id == "" {
			t.Fatalf("observe project: %v", err)
		}
		return id
	}
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	id := openID(root)
	if err := os.WriteFile(filepath.Join(root, "note"), []byte("edited"), 0600); err != nil {
		t.Fatal(err)
	}
	if openID(root) != id {
		t.Fatal("editing a project changed its identity")
	}
	moved := filepath.Join(parent, "original")
	if err := os.Rename(root, moved); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if openID(root) == id {
		t.Fatal("same-path replacement reused the project identity")
	}
	link := filepath.Join(parent, "link")
	if err := os.Symlink(moved, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{link, filepath.Join(moved, "note")} {
		if _, err := localDevelopmentCanonicalProjectFileID(path); !errors.Is(err, errLocalDevelopmentProjectChanged) {
			t.Errorf("invalid project root %q: %v", path, err)
		}
	}
}
