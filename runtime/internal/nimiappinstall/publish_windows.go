//go:build windows

package nimiappinstall

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func isReleaseRenameBusy(err error) bool {
	return errors.Is(err, windows.ERROR_ACCESS_DENIED) || errors.Is(err, windows.ERROR_SHARING_VIOLATION)
}

func publishStagedRelease(root *os.Root, stagedName, finalName string) error {
	return publishPackageTree(root, stagedName, root, finalName)
}

func publishPackageTree(work *os.Root, stagedName string, root *os.Root, finalName string) error {
	if root == nil || !runtimeOwnedChild(stagedName) || !runtimeOwnedChild(finalName) || stagedName == finalName {
		return ErrReleasePublication
	}
	staged, err := work.Lstat(stagedName)
	if err != nil || !staged.IsDir() || staged.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("validate staged App release: %w", errors.Join(ErrReleasePublication, err))
	}
	if _, err := root.Lstat(finalName); err == nil {
		return ErrReleasePublication
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("inspect final App release: %w", errors.Join(ErrReleasePublication, err))
	}
	rootPath := filepath.Clean(root.Name())
	if !filepath.IsAbs(rootPath) || rootPath != root.Name() {
		return ErrReleasePublication
	}
	stagedPath := filepath.Join(work.Name(), stagedName)
	finalPath := filepath.Join(rootPath, finalName)
	if !strings.EqualFold(filepath.VolumeName(stagedPath), filepath.VolumeName(finalPath)) {
		return ErrReleasePublication
	}
	stagedPointer, err := windows.UTF16PtrFromString(stagedPath)
	if err != nil {
		return fmt.Errorf("encode staged App release path: %w", errors.Join(ErrReleasePublication, err))
	}
	finalPointer, err := windows.UTF16PtrFromString(finalPath)
	if err != nil {
		return fmt.Errorf("encode final App release path: %w", errors.Join(ErrReleasePublication, err))
	}
	if err := windows.MoveFileEx(stagedPointer, finalPointer, windows.MOVEFILE_WRITE_THROUGH); err != nil {
		return fmt.Errorf("durably publish App release: %w", errors.Join(ErrReleasePublication, err))
	}
	if _, err := work.Lstat(stagedName); !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("verify staged App release removal: %w", errors.Join(ErrReleasePublication, err))
	}
	final, err := root.Lstat(finalName)
	if err != nil || !final.IsDir() || final.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("verify final App release: %w", errors.Join(ErrReleasePublication, err))
	}
	return nil
}

// Replace the shared reservation before SQLite can make the installation visible.
func replaceUsageFile(root *os.Root, from, to string) error {
	source, err := windows.UTF16PtrFromString(filepath.Join(root.Name(), from))
	if err != nil {
		return err
	}
	destination, err := windows.UTF16PtrFromString(filepath.Join(root.Name(), to))
	if err != nil {
		return err
	}
	return windows.MoveFileEx(source, destination, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH)
}
