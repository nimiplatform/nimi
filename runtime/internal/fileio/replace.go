package fileio

import (
	"fmt"
	"os"
	"path/filepath"
)

// Replace publishes an already-synced temporary file from the same directory.
// Root.Rename uses handle-relative rename with POSIX replacement semantics on
// Windows, allowing a compatible reader to finish on its original handle.
func Replace(source, target string) error {
	dir := filepath.Dir(target)
	if filepath.Dir(source) != dir {
		return fmt.Errorf("atomic replacement requires files in the same directory")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	// Closing the directory handle cannot undo a completed rename.
	defer func() { _ = root.Close() }()
	return root.Rename(filepath.Base(source), filepath.Base(target))
}
