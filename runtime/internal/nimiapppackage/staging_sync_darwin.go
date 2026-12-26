package nimiapppackage

import (
	"os"
	"runtime"

	"golang.org/x/sys/unix"
)

// All entries are created in one new staging tree on the same device.
// Darwin fcntl(2) guarantees that F_FULLFSYNC flushes all preceding fsyncs
// on that device. Keep the device barrier before verification/publication,
// without draining the entire drive queue for every small bundle resource.
func syncStagedFile(file *os.File, last bool) error {
	if last {
		return file.Sync()
	}
	fd := int(file.Fd())
	err := unix.Fsync(fd)
	for err == unix.EINTR {
		err = unix.Fsync(fd)
	}
	runtime.KeepAlive(file)
	return err
}
