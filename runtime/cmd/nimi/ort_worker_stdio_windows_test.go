//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestIsolateProtocolStdoutSubprocessHelper(t *testing.T) {
	if os.Getenv("NIMI_TEST_ISOLATE_STDOUT_HELPER") != "1" {
		return
	}
	protoOut, err := isolateProtocolStdout()
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "isolate failed: %v\n", err)
		os.Exit(2)
	}
	defer func() { _ = protoOut.Close() }()

	// Write via Go os.Stdout (must go to stderr).
	_, _ = fmt.Fprintln(os.Stdout, "GO_STDOUT_SENTINEL")

	// Write directly to Win32 STD_OUTPUT_HANDLE (what C/UCRT stdout queries; must go to stderr).
	stdOutHandle, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE)
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "GetStdHandle failed: %v\n", err)
		os.Exit(3)
	}
	var written uint32
	if err := windows.WriteFile(stdOutHandle, []byte("WIN32_STD_OUTPUT_HANDLE_SENTINEL\n"), &written, nil); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "WriteFile(STD_OUTPUT_HANDLE) failed: %v\n", err)
		os.Exit(4)
	}

	// Write exclusively clean payload to protoOut (must be the ONLY bytes on parent stdout).
	_, _ = protoOut.WriteString("PROTO_FRAME_ONLY")
	os.Exit(0)
}

func TestIsolateProtocolStdoutRedirectsOSStdoutToStderr(t *testing.T) {
	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(testExe, "-test.run=^TestIsolateProtocolStdoutSubprocessHelper$")
	cmd.Env = append(os.Environ(), "NIMI_TEST_ISOLATE_STDOUT_HELPER=1")
	var stdoutBuf, stderrBuf strings.Builder
	cmd.Stdout = &stdoutBuf
	cmd.Stderr = &stderrBuf
	if err := cmd.Run(); err != nil {
		t.Fatalf("helper failed: %v (stderr=%q)", err, stderrBuf.String())
	}
	if stdoutBuf.String() != "PROTO_FRAME_ONLY" {
		t.Fatalf("protocol stdout polluted: got %q, want %q", stdoutBuf.String(), "PROTO_FRAME_ONLY")
	}
	stderrStr := stderrBuf.String()
	if !strings.Contains(stderrStr, "GO_STDOUT_SENTINEL") || !strings.Contains(stderrStr, "WIN32_STD_OUTPUT_HANDLE_SENTINEL") {
		t.Fatalf("redirected OS/Go stdout sentinels missing from stderr: %q", stderrStr)
	}
}
