//go:build !windows

package sherpaworker

import (
	"errors"
	"os"
	"os/exec"
	"strings"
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
	// Provide only minimal Unix OS variables so ambient DYLD_* / LD_* library paths
	// cannot pollute dynamic library resolution inside the isolated Sherpa worker.
	env := []string{"PATH=/usr/bin:/bin"}
	if tmpDir := strings.TrimSpace(os.Getenv("TMPDIR")); tmpDir != "" {
		env = append(env, "TMPDIR="+tmpDir)
	}
	cmd.Env = env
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
	if err := syscall.Kill(-g.pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}

func (g *workerProcessGuard) close() {}
