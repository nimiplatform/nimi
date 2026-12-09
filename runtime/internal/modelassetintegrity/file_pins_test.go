package modelassetintegrity

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestLiveFileStampsExpireWithTheirFileHolds(t *testing.T) {
	dir := t.TempDir()
	var pins FilePins
	defer pins.Clear()
	observe := func(name string) string {
		p := filepath.Join(dir, name)
		info, err := os.Lstat(p)
		if err != nil {
			t.Fatal(err)
		}
		stamp, err := pins.Observe(p, info)
		if err != nil {
			t.Fatal(err)
		}
		return stamp
	}
	create := func(name string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	create("first")
	first := observe("first")
	if first != observe("first") || PersistentStamp(first) != "" {
		t.Fatal("open file must have a process-only stable stamp")
	}
	for i := range maxPinnedFiles {
		name := strconv.Itoa(i)
		create(name)
		observe(name)
	}
	if observe("first") == first {
		t.Fatal("eviction left the file stamp reusable")
	}
	pins.Clear()
	if len(pins.byPath) != 0 {
		t.Fatal("clear retained file descriptions")
	}
}
