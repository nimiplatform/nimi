package modelassetintegrity

import (
	"encoding/hex"
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

// The filesystem's opaque handle identifies an inode generation even after unlink.
// Some filesystems, including overlayfs without export support, cannot supply one.
func FileStamp(path string, _ os.FileInfo) string {
	handle, _, err := unix.NameToHandleAt(unix.AT_FDCWD, path, 0)
	if err != nil || len(handle.Bytes()) == 0 {
		return ""
	}
	return strconv.FormatInt(int64(handle.Type()), 16) + ":" + hex.EncodeToString(handle.Bytes())
}
