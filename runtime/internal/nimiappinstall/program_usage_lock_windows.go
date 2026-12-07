//go:build windows

package nimiappinstall

import (
	"fmt"
	"path/filepath"

	"golang.org/x/sys/windows"
)

const sharedPackagesLockFileName = ".packages.lock"

func acquireSharedPackagesFileLock(packagesPath string) (func(), error) {
	if packagesPath == "" {
		return nil, ErrInvalidCoordinator
	}
	lockPath := filepath.Join(packagesPath, sharedPackagesLockFileName)
	pathPtr, err := windows.UTF16PtrFromString(lockPath)
	if err != nil {
		return nil, fmt.Errorf("encode shared App packages lock path: %w", err)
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
	if err != nil {
		return nil, fmt.Errorf("open shared App packages lock: %w", err)
	}
	var fileInfo windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &fileInfo); err != nil ||
		fileInfo.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		_ = windows.CloseHandle(handle)
		return nil, fmt.Errorf("shared App packages lock must be a regular file: %s", lockPath)
	}
	var overlapped windows.Overlapped
	if err := windows.LockFileEx(handle, windows.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &overlapped); err != nil {
		_ = windows.CloseHandle(handle)
		return nil, fmt.Errorf("acquire shared App packages lock: %w", err)
	}
	// Never unlink: every slot/process must lock the same file object.
	return func() {
		var unlockOverlapped windows.Overlapped
		_ = windows.UnlockFileEx(handle, 0, 1, 0, &unlockOverlapped)
		_ = windows.CloseHandle(handle)
	}, nil
}
