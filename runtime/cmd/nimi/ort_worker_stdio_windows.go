//go:build windows

package main

import (
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// isolateProtocolStdout duplicates the real stdout pipe to a private protocol
// handle and redirects both Windows STD_OUTPUT_HANDLE and Go os.Stdout to
// stderr before any native ORT DLL (and its UCRT lowio stdout fd 1) is loaded.
func isolateProtocolStdout() (*os.File, error) {
	origStdout := os.Stdout
	proc := windows.CurrentProcess()
	var dupHandle windows.Handle
	if err := windows.DuplicateHandle(
		proc,
		windows.Handle(origStdout.Fd()),
		proc,
		&dupHandle,
		0,
		false,
		windows.DUPLICATE_SAME_ACCESS,
	); err != nil {
		return nil, fmt.Errorf("duplicate Windows stdout handle: %w", err)
	}
	stderrHandle := windows.Handle(os.Stderr.Fd())
	if err := windows.SetStdHandle(windows.STD_OUTPUT_HANDLE, stderrHandle); err != nil {
		_ = windows.CloseHandle(dupHandle)
		return nil, fmt.Errorf("redirect Windows STD_OUTPUT_HANDLE to stderr: %w", err)
	}
	protoFile := os.NewFile(uintptr(dupHandle), "ort-worker-proto-stdout")
	if protoFile == nil {
		_ = windows.CloseHandle(dupHandle)
		return nil, fmt.Errorf("wrap duplicated Windows stdout handle")
	}
	os.Stdout = os.Stderr
	_ = origStdout.Close()
	return protoFile, nil
}
