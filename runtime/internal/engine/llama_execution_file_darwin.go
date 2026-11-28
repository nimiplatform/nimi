package engine

import (
	"golang.org/x/sys/unix"
	"os"
)

func pinLlamaExecutionFile(source, target string) (*os.File, error) {
	fd, err := unix.Open(source, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)
	return nil, unix.Fclonefileat(fd, unix.AT_FDCWD, target, unix.CLONE_NOOWNERCOPY)
}
