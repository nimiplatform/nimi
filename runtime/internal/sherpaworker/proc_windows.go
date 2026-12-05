//go:build windows

package sherpaworker

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

type workerProcessGuard struct {
	mu     sync.Mutex
	job    windows.Handle
	closed bool
}

func configureWorkerCommand(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
	cmd.Env = sanitizedWorkerEnv()
}

// sanitizedWorkerEnv provides only minimal Windows OS variables so ambient PATH
// entries (e.g., another ONNX Runtime or Python installation) cannot pollute DLL lookup.
func sanitizedWorkerEnv() []string {
	sysRoot := strings.TrimSpace(os.Getenv("SystemRoot"))
	if sysRoot == "" {
		sysRoot = `C:\Windows`
	}
	sysDir := filepath.Join(sysRoot, "System32")
	env := []string{
		"SystemRoot=" + sysRoot,
		"WINDIR=" + sysRoot,
		"PATH=" + sysDir,
	}
	if temp := strings.TrimSpace(os.Getenv("TEMP")); temp != "" {
		env = append(env, "TEMP="+temp)
	}
	if tmp := strings.TrimSpace(os.Getenv("TMP")); tmp != "" {
		env = append(env, "TMP="+tmp)
	}
	return env
}

func bindWorkerProcessGuard(cmd *exec.Cmd) (*workerProcessGuard, error) {
	if cmd == nil || cmd.Process == nil || cmd.Process.Pid <= 0 {
		return nil, fmt.Errorf("worker process handle is unavailable")
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, fmt.Errorf("create worker job object: %w", err)
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("configure worker job object: %w", err)
	}
	proc, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("open worker process handle: %w", err)
	}
	defer func() { _ = windows.CloseHandle(proc) }()
	if err := windows.AssignProcessToJobObject(job, proc); err != nil {
		_ = windows.CloseHandle(job)
		return nil, fmt.Errorf("assign worker to job object: %w", err)
	}
	return &workerProcessGuard{job: job}, nil
}

func (g *workerProcessGuard) terminate() error {
	if g == nil {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed || g.job == 0 {
		return nil
	}
	return windows.TerminateJobObject(g.job, 1)
}

func (g *workerProcessGuard) close() {
	if g == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return
	}
	g.closed = true
	if g.job != 0 {
		_ = windows.CloseHandle(g.job)
		g.job = 0
	}
}
