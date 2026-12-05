//go:build windows

package engine

import (
	"fmt"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows binds every supervised tree to a Job Object that closes with this
// Runtime, so no owner guard is needed.
type supervisorOwnerRelease struct{}

func guardSupervisorProcessOwner(_ *exec.Cmd, _ time.Duration) (*os.File, *supervisorOwnerRelease, error) {
	return nil, nil, nil
}

func guardStdioWorkerOwner(cmd *exec.Cmd, grace time.Duration) (*os.File, *supervisorOwnerRelease, error) {
	return guardSupervisorProcessOwner(cmd, grace)
}

func (*supervisorOwnerRelease) release() {}

type supervisorProcessLifecycle struct {
	mu            sync.Mutex
	job           windows.Handle
	exitConfirmed bool
}

// JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, returned by the kernel for this Job.
type jobObjectAccounting struct {
	totalUserTime            int64
	totalKernelTime          int64
	thisPeriodUserTime       int64
	thisPeriodKernelTime     int64
	totalPageFaultCount      uint32
	totalProcesses           uint32
	activeProcesses          uint32
	totalTerminatedProcesses uint32
}

func setSupervisorProcessGroup(cmd *exec.Cmd) {
	// Windows services run in Session 0 without an interactive console. Keep
	// supervised console-subsystem engines (notably the managed Python speech
	// host) on the same service-safe creation path as bounded materialization
	// commands. Without CREATE_NO_WINDOW, the Python child can fail during
	// console initialization before its health endpoint is bound.
	configureManagedCommand(cmd)
}

func signalSupervisorProcess(pid int, sig syscall.Signal) error {
	if pid <= 0 {
		return nil
	}
	process, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	if sig == syscall.SIGKILL {
		return process.Kill()
	}
	return process.Signal(sig)
}

func signalSupervisorProcessDirect(pid int, sig syscall.Signal) error {
	return signalSupervisorProcess(pid, sig)
}

func bindSupervisorProcessLifecycle(cmd *exec.Cmd) (*supervisorProcessLifecycle, error) {
	if cmd == nil || cmd.Process == nil || cmd.Process.Pid <= 0 {
		return nil, nil
	}

	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}

	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}

	processHandle, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}
	defer func() {
		_ = windows.CloseHandle(processHandle)
	}()

	if err := windows.AssignProcessToJobObject(job, processHandle); err != nil {
		_ = windows.CloseHandle(job)
		return nil, err
	}

	return &supervisorProcessLifecycle{job: job}, nil
}

func supervisorProcessLifecycleSupportsGracefulTermination(_ *supervisorProcessLifecycle) bool {
	return false
}

func signalSupervisorProcessLifecycle(lifecycle *supervisorProcessLifecycle, sig syscall.Signal) error {
	if lifecycle == nil {
		return fmt.Errorf("supervised process lifecycle is unavailable")
	}
	if sig != syscall.SIGKILL {
		return fmt.Errorf("graceful process-tree termination is unsupported on Windows")
	}
	lifecycle.mu.Lock()
	defer lifecycle.mu.Unlock()
	if lifecycle.exitConfirmed {
		return nil
	}
	if lifecycle.job == 0 {
		return fmt.Errorf("supervised Job Object closed before process exit was confirmed")
	}
	return windows.TerminateJobObject(lifecycle.job, 1)
}

func supervisorProcessLifecycleExited(lifecycle *supervisorProcessLifecycle) (bool, error) {
	if lifecycle == nil {
		return false, fmt.Errorf("supervised process lifecycle is unavailable")
	}
	lifecycle.mu.Lock()
	defer lifecycle.mu.Unlock()
	if lifecycle.exitConfirmed {
		return true, nil
	}
	if lifecycle.job == 0 {
		return false, fmt.Errorf("supervised Job Object closed before process exit was confirmed")
	}
	var accounting jobObjectAccounting
	if err := windows.QueryInformationJobObject(
		lifecycle.job, windows.JobObjectBasicAccountingInformation,
		uintptr(unsafe.Pointer(&accounting)), uint32(unsafe.Sizeof(accounting)), nil,
	); err != nil {
		return false, fmt.Errorf("query supervised Job Object accounting: %w", err)
	}
	// The Job is private and receives no new assignments after binding.
	lifecycle.exitConfirmed = accounting.activeProcesses == 0
	return lifecycle.exitConfirmed, nil
}

func releaseSupervisorProcessLifecycle(lifecycle *supervisorProcessLifecycle) error {
	if lifecycle == nil {
		return nil
	}
	lifecycle.mu.Lock()
	defer lifecycle.mu.Unlock()
	if lifecycle.job == 0 {
		return nil
	}
	err := windows.CloseHandle(lifecycle.job)
	lifecycle.job = 0
	return err
}
