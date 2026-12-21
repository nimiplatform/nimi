//go:build !windows

package engine

import (
	"errors"
	"math"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"time"
)

const supervisorOwnerGuardShell = "/bin/sh"

// supervisorOwnerGuardScript lets a supervised engine end with this Runtime.
// A watcher reads a pipe only the Runtime writes. Keep a separate descriptor:
// dash redirects an asynchronous list's stdin to /dev/null even with <&0.
// Ignore TERM before forking so the watcher is protected even before its first
// instruction; restore the default for the engine. The script passes the pipe
// to the watcher, then closes it while execing the engine, which keeps this pid
// and process group. Use the shell's read builtin so a new pipe reader
// cannot be forked during the supervisor's group-wide kill. The Runtime
// writes a newline on release. EOF without it means the Runtime is gone
// (a crash, a kill, a stop that ran out of time): the watcher stops its own
// group and escalates after the engine's shutdown budget. A group id is never
// reused while its members live, so nothing outside the group is signalled.
const supervisorOwnerWatch = "trap '' TERM\n" +
	"(IFS= read -r released || { kill -TERM 0 2>/dev/null; sleep \"$0\"; kill -KILL 0 2>/dev/null; }) <&3 3<&- >/dev/null 2>&1 &\n" +
	"trap - TERM\n"

const supervisorOwnerGuardScript = "exec 3<&0\n" + supervisorOwnerWatch + "exec \"$@\" </dev/null 3<&-"
const stdioWorkerOwnerGuardScript = "PATH=/usr/bin:/bin\n" + supervisorOwnerWatch + "exec \"$@\" 3<&-"

// supervisorOwnerRelease is the Runtime's end of an engine's owner pipe.
type supervisorOwnerRelease struct {
	writer *os.File
}

// guardSupervisorProcessOwner runs cmd under the owner guard. The returned
// reader must be closed once the process started; the release is the
// Runtime's end of the pipe and lives as long as the process does.
// @nimi-authority: rule.nimi.runtime.local-compute.r035
func guardSupervisorProcessOwner(cmd *exec.Cmd, grace time.Duration) (*os.File, *supervisorOwnerRelease, error) {
	reader, release, err := prepareOwnerGuard(cmd, grace, supervisorOwnerGuardScript)
	if err == nil {
		cmd.Stdin = reader
	}
	return reader, release, err
}

// ORT and MLX exchange requests on stdin. Give the watcher its own fd 3
// and close it before exec so only the watcher retains the owner pipe.
func guardStdioWorkerOwner(cmd *exec.Cmd, grace time.Duration) (*os.File, *supervisorOwnerRelease, error) {
	if len(cmd.ExtraFiles) != 0 {
		return nil, nil, errors.New("stdio worker owner pipe requires descriptor 3")
	}
	reader, release, err := prepareOwnerGuard(cmd, grace, stdioWorkerOwnerGuardScript)
	if err == nil {
		cmd.ExtraFiles = []*os.File{reader}
	}
	return reader, release, err
}

func prepareOwnerGuard(cmd *exec.Cmd, grace time.Duration, script string) (*os.File, *supervisorOwnerRelease, error) {
	if cmd.Err != nil {
		return nil, nil, cmd.Err
	}
	if _, err := os.Stat(cmd.Path); err != nil {
		return nil, nil, err
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		return nil, nil, err
	}
	seconds := int(math.Ceil(grace.Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	cmd.Args = append([]string{
		supervisorOwnerGuardShell, "-c", script, strconv.Itoa(seconds), cmd.Path,
	}, cmd.Args[1:]...)
	cmd.Path = supervisorOwnerGuardShell
	return reader, &supervisorOwnerRelease{writer: writer}, nil
}

// release closes the owner pipe after the tracked tree has ended.
func (r *supervisorOwnerRelease) release() {
	if r == nil || r.writer == nil {
		return
	}
	_, _ = r.writer.Write([]byte{'\n'})
	_ = r.writer.Close()
}

type supervisorProcessLifecycle struct {
	processGroupID int
}

func setSupervisorProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func signalSupervisorProcess(pid int, sig syscall.Signal) error {
	if pid <= 0 {
		return nil
	}
	return syscall.Kill(-pid, sig)
}

func signalSupervisorProcessDirect(pid int, sig syscall.Signal) error {
	if pid <= 0 {
		return nil
	}
	return syscall.Kill(pid, sig)
}

func bindSupervisorProcessLifecycle(cmd *exec.Cmd) (*supervisorProcessLifecycle, error) {
	if cmd == nil || cmd.Process == nil || cmd.Process.Pid <= 0 {
		return nil, nil
	}
	return &supervisorProcessLifecycle{processGroupID: cmd.Process.Pid}, nil
}

func supervisorProcessLifecycleSupportsGracefulTermination(_ *supervisorProcessLifecycle) bool {
	return true
}

func signalSupervisorProcessLifecycle(lifecycle *supervisorProcessLifecycle, sig syscall.Signal) error {
	if lifecycle == nil || lifecycle.processGroupID <= 0 {
		return nil
	}
	err := syscall.Kill(-lifecycle.processGroupID, sig)
	if err == syscall.ESRCH {
		return nil
	}
	return err
}

func supervisorProcessLifecycleExited(lifecycle *supervisorProcessLifecycle) (bool, error) {
	if lifecycle == nil || lifecycle.processGroupID <= 0 {
		return true, nil
	}
	err := syscall.Kill(-lifecycle.processGroupID, 0)
	switch err {
	case nil, syscall.EPERM:
		return false, nil
	case syscall.ESRCH:
		return true, nil
	default:
		return false, err
	}
}

func releaseSupervisorProcessLifecycle(_ *supervisorProcessLifecycle) error {
	return nil
}
