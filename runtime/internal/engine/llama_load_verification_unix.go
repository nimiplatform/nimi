//go:build unix

package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"

	"github.com/nimiplatform/nimi/runtime/internal/modelassetintegrity"
)

func engineFileIdentityOf(path string) (engineFileIdentity, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return engineFileIdentity{}, fmt.Errorf("file path is not canonical and absolute")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return engineFileIdentity{}, err
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return engineFileIdentity{}, fmt.Errorf("path is not a direct regular file")
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat == nil {
		return engineFileIdentity{}, fmt.Errorf("file identity is unavailable on this platform")
	}
	return engineFileIdentity{
		volume:          uint64(stat.Dev),
		index:           uint64(stat.Ino),
		size:            info.Size(),
		modTimeUnixNano: info.ModTime().UnixNano(),
		fileStamp:       modelassetintegrity.FileStamp(path, info),
	}, nil
}
