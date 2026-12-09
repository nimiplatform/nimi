package modelassetintegrity

import (
	"os"
	"strconv"
	"syscall"
)

func FileStamp(_ string, info os.FileInfo) string {
	return strconv.FormatInt(info.Sys().(*syscall.Win32FileAttributeData).CreationTime.Nanoseconds(), 16)
}
