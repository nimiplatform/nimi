//go:build darwin && !cgo

package localservice

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

func validateProductControlRootPlatform(_ string, security ProductControlDataRootSecurityBinding) error {
	if security.InteractiveUserUID != 0 || security.RuntimeServiceUID != 0 {
		return fmt.Errorf("macOS Product Control security validation requires cgo")
	}
	return nil
}

func validateProductControlDataRootPlatform(root string, security ProductControlDataRootSecurityBinding) error {
	if security.InteractiveUserUID != 0 || security.RuntimeServiceUID != 0 {
		return fmt.Errorf("macOS Product Control data-root security validation requires cgo")
	}
	cleaned := filepath.Clean(strings.TrimSpace(root))
	if cleaned == "." || !filepath.IsAbs(cleaned) || cleaned == string(filepath.Separator) {
		return fmt.Errorf("data root must be an absolute non-root path")
	}
	current := string(filepath.Separator)
	for _, component := range strings.Split(strings.TrimPrefix(cleaned, string(filepath.Separator)), string(filepath.Separator)) {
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
