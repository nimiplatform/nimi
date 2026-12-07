//go:build !windows

package engine

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

const (
	registryLockFileName        = ".registry.lock"
	environmentSlotLockFileName = ".environments-active.lock"
)

func acquireRegistryFileLock(registryPath string) (func(), error) {
	return acquireUnixFileLock(filepath.Dir(registryPath), registryLockFileName, unix.LOCK_EX, true)
}

func acquireRegistrySharedFileLock(registryPath string) (func(), error) {
	dir := filepath.Dir(registryPath)
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		return func() {}, nil
	}
	return acquireUnixFileLock(dir, registryLockFileName, unix.LOCK_SH, false)
}

func acquireEnvironmentSlotSharedLock(environmentsDir string) (func(), error) {
	return acquireUnixFileLock(environmentsDir, environmentSlotLockFileName, unix.LOCK_SH, true)
}

func tryAcquireEnvironmentSlotExclusiveLock(environmentsDir string) (func(), bool, error) {
	unlock, err := acquireUnixFileLock(environmentsDir, environmentSlotLockFileName, unix.LOCK_EX|unix.LOCK_NB, true)
	if err != nil {
		if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
			return nil, false, nil
		}
		return nil, false, err
	}
	return unlock, true, nil
}

func acquireUnixFileLock(dir, fileName string, how int, createDir bool) (func(), error) {
	if createDir {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("create engine lock directory: %w", err)
		}
		if err := ensureSharedOwnedDirMode(dir); err != nil {
			return nil, fmt.Errorf("prepare engine lock directory: %w", err)
		}
	}
	lockPath := filepath.Join(dir, fileName)
	file, err := os.OpenFile(lockPath, os.O_RDONLY|os.O_CREATE|os.O_EXCL|unix.O_NOFOLLOW, 0o644)
	if err == nil {
		if chmodErr := file.Chmod(0o644); chmodErr != nil {
			_ = file.Close()
			return nil, fmt.Errorf("prepare engine lock permissions: %w", chmodErr)
		}
	} else if errors.Is(err, os.ErrExist) {
		file, err = os.OpenFile(lockPath, os.O_RDONLY|unix.O_NOFOLLOW, 0)
	}
	if err != nil {
		if file != nil {
			_ = file.Close()
		}
		return nil, fmt.Errorf("open engine lock: %w", err)
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, fmt.Errorf("engine lock must be a regular file: %s", lockPath)
	}
	for {
		err = unix.Flock(int(file.Fd()), how)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			_ = file.Close()
			if how&unix.LOCK_NB != 0 && (errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN)) {
				return nil, err
			}
			return nil, fmt.Errorf("acquire engine lock: %w", err)
		}
		break
	}
	// Never unlink: every slot/process must lock the same inode.
	return func() {
		_ = unix.Flock(int(file.Fd()), unix.LOCK_UN)
		_ = file.Close()
	}, nil
}
