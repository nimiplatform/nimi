package nimiappinstall

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// The service writes public immutable software; the interactive user must be
// able to traverse and execute it. Work files and App-private data stay private.
func preparePackageDirectories(root string) error {
	for _, directory := range []string{root, filepath.Join(root, packageReleaseDirectory), filepath.Join(root, "leases")} {
		info, err := os.Stat(directory)
		if err != nil {
			return err
		}
		if stat, ok := info.Sys().(*syscall.Stat_t); ok && stat.Uid != uint32(os.Geteuid()) {
			continue
		}
		if info.Mode().Perm()&0o755 == 0o755 {
			continue
		}
		if err := os.Chmod(directory, info.Mode().Perm()|0o755); err != nil {
			return fmt.Errorf("prepare macOS public App code directory: %w", err)
		}
	}
	return nil
}
