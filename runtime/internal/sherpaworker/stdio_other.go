//go:build !windows

package sherpaworker

import (
	"fmt"
	"os"
	"syscall"
)

// IsolateProtocolStdout duplicates fd 1 for exclusive JSON-line protocol framing
// and redirects fd 1 and os.Stdout to stderr so native C/C++ output cannot corrupt stdout.
func IsolateProtocolStdout() (*os.File, error) {
	dupFD, err := syscall.Dup(int(os.Stdout.Fd()))
	if err != nil {
		return nil, fmt.Errorf("duplicate protocol stdout fd: %w", err)
	}
	syscall.CloseOnExec(dupFD)
	_ = syscall.Dup2(int(os.Stderr.Fd()), int(os.Stdout.Fd()))
	os.Stdout = os.Stderr
	return os.NewFile(uintptr(dupFD), "sherpa-protocol-stdout"), nil
}
