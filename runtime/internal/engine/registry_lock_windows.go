//go:build windows

package engine

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

const (
	registryLockFileName        = ".registry.lock"
	environmentSlotLockFileName = ".environments-active.lock"
)

func acquireRegistryFileLock(registryPath string) (func(), error) {
	return acquireWindowsFileLock(filepath.Dir(registryPath), registryLockFileName, true, true, false)
}

func acquireRegistrySharedFileLock(registryPath string) (func(), error) {
	dir := filepath.Dir(registryPath)
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		return func() {}, nil
	}
	return acquireWindowsFileLock(dir, registryLockFileName, false, false, false)
}

func acquireEnvironmentSlotSharedLock(environmentsDir string) (func(), error) {
	return acquireWindowsFileLock(environmentsDir, environmentSlotLockFileName, false, true, false)
}

func tryAcquireEnvironmentSlotExclusiveLock(environmentsDir string) (func(), bool, error) {
	unlock, err := acquireWindowsFileLock(environmentsDir, environmentSlotLockFileName, true, true, true)
	if err != nil {
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, false, nil
		}
		return nil, false, err
	}
	return unlock, true, nil
}

func acquireWindowsFileLock(dir, fileName string, exclusive bool, createDir bool, failImmediately bool) (func(), error) {
	if createDir {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("create engine lock directory: %w", err)
		}
	}
	lockPath := filepath.Join(dir, fileName)
	pathPtr, err := windows.UTF16PtrFromString(lockPath)
	if err != nil {
		return nil, fmt.Errorf("encode engine lock path: %w", err)
	}
	handle, err := windows.CreateFile(
		pathPtr,
		windows.GENERIC_READ|windows.GENERIC_WRITE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
		nil,
		windows.OPEN_ALWAYS,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil && !exclusive {
		// Read-only directories with an existing lock file can still acquire a shared lock.
		handle, err = windows.CreateFile(
			pathPtr,
			windows.GENERIC_READ,
			windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
			nil,
			windows.OPEN_EXISTING,
			windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT,
			0,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("open engine lock: %w", err)
	}
	var fileInfo windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &fileInfo); err != nil ||
		fileInfo.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		_ = windows.CloseHandle(handle)
		return nil, fmt.Errorf("engine lock must be a regular file: %s", lockPath)
	}
	var flags uint32
	if exclusive {
		flags |= windows.LOCKFILE_EXCLUSIVE_LOCK
	}
	if failImmediately {
		flags |= windows.LOCKFILE_FAIL_IMMEDIATELY
	}
	var overlapped windows.Overlapped
	if err := windows.LockFileEx(handle, flags, 0, 1, 0, &overlapped); err != nil {
		_ = windows.CloseHandle(handle)
		if failImmediately && errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, err
		}
		return nil, fmt.Errorf("acquire engine lock: %w", err)
	}
	// Never unlink: every slot/process must lock the same file object.
	return func() {
		var unlockOverlapped windows.Overlapped
		_ = windows.UnlockFileEx(handle, 0, 1, 0, &unlockOverlapped)
		_ = windows.CloseHandle(handle)
	}, nil
}
