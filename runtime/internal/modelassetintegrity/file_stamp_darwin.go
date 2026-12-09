package modelassetintegrity

import (
	"os"
	"strconv"
	"syscall"
)

func FileStamp(_ string, info os.FileInfo) string {
	s := info.Sys().(*syscall.Stat_t)
	if s.Gen == 0 {
		return ""
	}
	return strconv.FormatUint(uint64(s.Gen), 16) + ":" + strconv.FormatInt(s.Birthtimespec.Nano(), 16)
}
