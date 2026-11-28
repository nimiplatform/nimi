// Package sharedpublish prepares staged Runtime-owned content for its shared destination.
package sharedpublish

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// PrepareTree applies the destination sharing policy while the tree is private.
// Callers atomically publish the tree only after this completes.
func PrepareTree(stagingRoot, destinationParent string) error {
	prepare, err := destinationPolicy(destinationParent)
	if err != nil {
		return err
	}
	return filepath.WalkDir(stagingRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 {
			// Apply only the platform's link metadata policy, never the target's.
			return prepareSharedLink(path, destinationParent)
		}
		if !entry.IsDir() && !entry.Type().IsRegular() {
			return fmt.Errorf("unsupported staged entry type at %q", path)
		}
		if err := prepare(path, entry.IsDir()); err != nil {
			return fmt.Errorf("prepare shared access for %q: %w", path, err)
		}
		return nil
	})
}
