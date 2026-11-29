//go:build !windows

package main

import (
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

// isolateProtocolStdout duplicates OS stdout (FD 1) to a private close-on-exec
// file descriptor and dup2s OS stderr onto FD 1 so native C/C++ writes inside
// libonnxruntime cannot corrupt the binary-framed stdio protocol.
func isolateProtocolStdout() (*os.File, error) {
	stdoutFD := int(os.Stdout.Fd())
	stderrFD := int(os.Stderr.Fd())
	dupFD, err := unix.Dup(stdoutFD)
	if err != nil {
		return nil, fmt.Errorf("duplicate stdout fd: %w", err)
	}
	unix.CloseOnExec(dupFD)
	if err := unix.Dup2(stderrFD, stdoutFD); err != nil {
		_ = unix.Close(dupFD)
		return nil, fmt.Errorf("redirect stdout fd %d to stderr: %w", stdoutFD, err)
	}
	protoFile := os.NewFile(uintptr(dupFD), "ort-worker-proto-stdout")
	if protoFile == nil {
		_ = unix.Close(dupFD)
		return nil, fmt.Errorf("wrap duplicated stdout fd")
	}
	os.Stdout = os.Stderr
	return protoFile, nil
}
