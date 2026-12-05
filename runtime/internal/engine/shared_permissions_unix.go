//go:build !windows

package engine

import (
	"os"
	"path/filepath"
	"syscall"
)

// normalizeSharedFileMode ensures files written into shared data-plane
// environments/ and dependencies/ remain readable (and executable when owner
// execute is set) across principals even when the fixed service runs with a
// restrictive Umask such as 077. It preserves read-only modes (0400 -> 0444)
// and never grants group or world write bits.
func normalizeSharedFileMode(mode os.FileMode) os.FileMode {
	perm := mode.Perm() | 0o444
	if perm&0o111 != 0 {
		perm |= 0o111
	}
	return perm
}

func isOwnedByCurrentProcess(info os.FileInfo) bool {
	if info == nil {
		return false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Geteuid())
}

// ensureSharedOwnedDirMode ensures an existing directory owned by the current
// process is traversable and readable (at least 0755) across principals.
// Directories owned by another principal are left untouched so chmod never
// fails with EPERM on cross-principal shared roots.
func ensureSharedOwnedDirMode(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || !isOwnedByCurrentProcess(info) {
		return nil
	}
	desired := info.Mode().Perm() | 0o755
	if info.Mode().Perm() == desired {
		return nil
	}
	return os.Chmod(path, desired)
}

// normalizeSharedTreePermissions walks a newly materialized tree beneath
// environments/ or dependencies/ without following symlinks and ensures every
// entry owned by the current process has shared read/execute mode bits
// (0755 for directories and executables, 0644/0444 for data files).
func normalizeSharedTreePermissions(root string) error {
	if root == "" {
		return nil
	}
	return filepath.Walk(root, func(path string, info os.FileInfo, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if info.Mode()&os.ModeSymlink != 0 || !isOwnedByCurrentProcess(info) {
			return nil
		}
		perm := info.Mode().Perm()
		var desired os.FileMode
		if info.IsDir() {
			desired = perm | 0o755
		} else if info.Mode().IsRegular() {
			desired = normalizeSharedFileMode(perm)
		} else {
			return nil
		}
		if perm == desired {
			return nil
		}
		return os.Chmod(path, desired)
	})
}
