//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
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

	_, _ = fmt.Fprintln(os.Stdout, "GO_STDOUT_SENTINEL")
	if _, err := unix.Write(1, []byte("POSIX_FD1_SENTINEL\n")); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "unix.Write(1) failed: %v\n", err)
		os.Exit(3)
	}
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
	if !strings.Contains(stderrStr, "GO_STDOUT_SENTINEL") || !strings.Contains(stderrStr, "POSIX_FD1_SENTINEL") {
		t.Fatalf("redirected OS/Go stdout sentinels missing from stderr: %q", stderrStr)
	}
}
