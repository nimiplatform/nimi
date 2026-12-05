//go:build windows

package engine

import "os"

func normalizeSharedFileMode(mode os.FileMode) os.FileMode {
	perm := mode.Perm() | 0o444
	if perm&0o111 != 0 {
		perm |= 0o111
	}
	return perm
}

func ensureSharedOwnedDirMode(string) error {
	return nil
}

func normalizeSharedTreePermissions(string) error {
	return nil
}
