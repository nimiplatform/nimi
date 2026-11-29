//go:build windows

package audiomedia

import (
	"errors"
	"os/exec"
)

// CodecCouldNotRun reports a codec process that gave no verdict on its input:
// it failed to start, or Windows ended it with a standard NTSTATUS error code
// (0xC0000000..0xCFFFFFFF) such as a missing DLL (0xC0000135) or access
// violation (0xC0000005). Ordinary exit codes — including negative FFmpeg
// AVERROR values returned as 32-bit process exit codes (e.g. -EINVAL =
// 0xFFFFFFEA, AVERROR_EOF = 0xDFB9B0BB) — are the codec's verdict on the input.
// Callers check their own cancellation first.
func CodecCouldNotRun(err error) bool {
	if err == nil {
		return false
	}
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		return true
	}
	return isWindowsNTStatusFailureCode(exitErr.ExitCode())
}

func isWindowsNTStatusFailureCode(exitCode int) bool {
	code := uint32(exitCode)
	return code >= 0xC0000000 && code < 0xD0000000
}
