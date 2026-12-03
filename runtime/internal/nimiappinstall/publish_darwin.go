package nimiappinstall

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

func isReleaseRenameBusy(error) bool { return false }

func publishStagedRelease(root *os.Root, stage, final string) error {
	return publishPackageTree(root, stage, root, final)
}

func publishPackageTree(work *os.Root, stage string, root *os.Root, final string) error {
	directory, err := root.Open(".")
	if err != nil {
		return fmt.Errorf("open macOS release directory: %w", err)
	}
	defer func() { _ = directory.Close() }()
	source, err := work.Open(".")
	if err != nil {
		return fmt.Errorf("open macOS staging directory: %w", err)
	}
	defer func() { _ = source.Close() }()
	if err := work.Chmod(stage, 0o755); err != nil {
		return fmt.Errorf("make verified App bundle traversable: %w", err)
	}
	if err := unix.RenameatxNp(int(source.Fd()), stage, int(directory.Fd()), final, unix.RENAME_EXCL); err != nil {
		return fmt.Errorf("publish macOS App release without replacement: %w", err)
	}
	return nil
}
