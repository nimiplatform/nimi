//go:build !windows && !darwin

package localservice

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

func validateProductControlDataRootPlatform(root string, _ ProductControlDataRootSecurityBinding) error {
	cleaned := filepath.Clean(strings.TrimSpace(root))
	if cleaned == "." || !filepath.IsAbs(cleaned) || cleaned == string(filepath.Separator) {
		return fmt.Errorf("data root must be an absolute non-root path")
	}
	volume := filepath.VolumeName(cleaned)
	current := volume + string(filepath.Separator)
	for _, component := range strings.Split(strings.TrimPrefix(cleaned, current), string(filepath.Separator)) {
		if component == "" {
			continue
		}
		current = filepath.Join(current, component)
		info, err := os.Lstat(current)
		if err != nil {
			return err
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("data root component is not a direct directory")
		}
	}
	return nil
}

func validateProductControlRootPlatform(string, ProductControlDataRootSecurityBinding) error {
	return nil
}

func prepareTraversableEnvironmentContainer(path string, _ ProductControlDataRootSecurityBinding) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		if err := os.Mkdir(path, 0o755); err != nil {
			return err
		}
		if err := os.Chmod(path, 0o755); err != nil {
			return err
		}
		info, err = os.Lstat(path)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return fmt.Errorf("Runtime state container %q must be a direct directory", path)
	}
	if stat, ok := info.Sys().(*syscall.Stat_t); ok && stat.Uid == uint32(os.Geteuid()) {
		desired := info.Mode().Perm() | 0o755
		if info.Mode().Perm() != desired {
			if err := os.Chmod(path, desired); err != nil {
				return err
			}
		}
	}
	return nil
}

func createPrivateEnvironmentDirectory(path string, _ ProductControlDataRootSecurityBinding) error {
	return os.Mkdir(path, 0o700)
}

func validatePrivateEnvironmentDirectory(_ string, _ os.FileInfo, _ ProductControlDataRootSecurityBinding) error {
	return nil
}
