//go:build windows

package sherpaworker

import (
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// IsolateProtocolStdout duplicates the inherited stdout handle for exclusive JSON-line
// protocol framing and redirects OS STD_OUTPUT_HANDLE and os.Stdout to stderr so
// any native C/C++ library output cannot corrupt the stdio protocol.
func IsolateProtocolStdout() (*os.File, error) {
	origStdout := os.Stdout
	currentProc := windows.CurrentProcess()
	stdoutHandle, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE)
	if err != nil || stdoutHandle == 0 || stdoutHandle == windows.InvalidHandle {
		return nil, fmt.Errorf("get stdout handle: %w", err)
	}
	stderrHandle, err := windows.GetStdHandle(windows.STD_ERROR_HANDLE)
	if err != nil || stderrHandle == 0 || stderrHandle == windows.InvalidHandle {
		return nil, fmt.Errorf("get stderr handle: %w", err)
	}
	var dup windows.Handle
	if err := windows.DuplicateHandle(currentProc, stdoutHandle, currentProc, &dup, 0, false, windows.DUPLICATE_SAME_ACCESS); err != nil {
		return nil, fmt.Errorf("duplicate protocol stdout handle: %w", err)
	}
	if err := windows.SetStdHandle(windows.STD_OUTPUT_HANDLE, stderrHandle); err != nil {
		_ = windows.CloseHandle(dup)
		return nil, fmt.Errorf("redirect STD_OUTPUT_HANDLE to stderr: %w", err)
	}
	os.Stdout = os.Stderr
	if stdoutHandle != stderrHandle {
		if origStdout != nil && windows.Handle(origStdout.Fd()) == stdoutHandle {
			_ = origStdout.Close()
		} else {
			_ = windows.CloseHandle(stdoutHandle)
		}
	}
	return os.NewFile(uintptr(dup), "sherpa-protocol-stdout"), nil
}
