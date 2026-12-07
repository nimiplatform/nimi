//go:build !windows

package nimiappinstall

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

const sharedPackagesLockFileName = ".packages.lock"

func acquireSharedPackagesFileLock(packagesPath string) (func(), error) {
	if packagesPath == "" {
		return nil, ErrInvalidCoordinator
	}
	lockPath := filepath.Join(packagesPath, sharedPackagesLockFileName)
	file, err := os.OpenFile(lockPath, os.O_RDONLY|os.O_CREATE|os.O_EXCL|unix.O_NOFOLLOW, 0o644)
	if err == nil {
		if chmodErr := file.Chmod(0o644); chmodErr != nil {
			_ = file.Close()
			return nil, fmt.Errorf("prepare shared App packages lock permissions: %w", chmodErr)
		}
	} else if errors.Is(err, os.ErrExist) {
		file, err = os.OpenFile(lockPath, os.O_RDONLY|unix.O_NOFOLLOW, 0)
	}
	if err != nil {
		if file != nil {
			_ = file.Close()
		}
		return nil, fmt.Errorf("open shared App packages lock: %w", err)
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, fmt.Errorf("shared App packages lock must be a regular file: %s", lockPath)
	}
	for {
		err = unix.Flock(int(file.Fd()), unix.LOCK_EX)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			_ = file.Close()
			return nil, fmt.Errorf("acquire shared App packages lock: %w", err)
		}
		break
	}
	// Never unlink: every slot/process must lock the same inode.
	return func() {
		_ = unix.Flock(int(file.Fd()), unix.LOCK_UN)
		_ = file.Close()
	}, nil
}
