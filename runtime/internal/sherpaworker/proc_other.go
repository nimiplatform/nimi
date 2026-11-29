//go:build !windows

package sherpaworker

import (
	"os/exec"
	"syscall"
)

type workerProcessGuard struct {
	pid int
}

func configureWorkerCommand(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
}

func bindWorkerProcessGuard(cmd *exec.Cmd) (*workerProcessGuard, error) {
	if cmd == nil || cmd.Process == nil {
		return &workerProcessGuard{}, nil
	}
	return &workerProcessGuard{pid: cmd.Process.Pid}, nil
}

func (g *workerProcessGuard) terminate() error {
	if g == nil || g.pid <= 0 {
		return nil
	}
	return syscall.Kill(-g.pid, syscall.SIGKILL)
}

func (g *workerProcessGuard) close() {}
