//go:build !windows

package nimiappinstall

import (
	"errors"
	"os"
	"path/filepath"
)

func replaceUsageFile(root *os.Root, from, to string) error {
	if err := root.Rename(from, to); err != nil {
		return err
	}
	dir, err := root.Open(filepath.Dir(to))
	if err != nil {
		return err
	}
	return errors.Join(dir.Sync(), dir.Close())
}
