//go:build darwin && cgo

package protectedlocal

import (
	"bufio"
	"context"
	"io"
	"os/exec"
	"testing"
	"time"
)

func TestInstalledMacOSProcessDistinguishesExitExecAndMonitorClose(t *testing.T) {
	for _, action := range []string{"exit", "exec", "exec-close", "close"} {
		t.Run(action, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			child := exec.CommandContext(ctx, "/bin/sh", "-c", `echo ready; read mode; if [ "$mode" = exec ]; then exec /bin/cat; fi; exit 0`)
			in, err := child.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			out, err := child.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := child.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				_ = in.Close()
				if err := child.Wait(); err != nil {
					t.Errorf("waiting for test child: %v", err)
				}
			}()
			reader := bufio.NewReader(out)
			if _, err := reader.ReadString('\n'); err != nil {
				t.Fatal(err)
			}
			live, err := watchInstalledMacOSProcess(uint32(child.Process.Pid))
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = live.Close() }()
			if live.ProcessExited() {
				t.Fatal("live child already reported as exited")
			}
			if action == "close" {
				_ = live.Close()
			} else {
				mode := action
				if action == "exec-close" {
					mode = "exec"
				}
				if _, err := io.WriteString(in, mode+"\n"); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case <-live.Revoked():
			case <-ctx.Done():
				t.Fatal("no process event")
			}
			if action == "exec" || action == "exec-close" {
				if live.ProcessExited() {
					t.Fatal("exec alone certified process exit")
				}
				if _, err := io.WriteString(in, "running\n"); err != nil {
					t.Fatal(err)
				}
				if line, err := reader.ReadString('\n'); err != nil || line != "running\n" {
					t.Fatalf("replacement image was not running: %v", err)
				}
				if action == "exec-close" {
					_ = live.Close()
				}
				_ = in.Close()
			}
			select {
			case <-live.ProcessObservationDone():
			case <-ctx.Done():
				t.Fatal("the original queue lost the final exit")
			}
			_ = live.Close()
			if live.ProcessExited() != (action == "exit" || action == "exec") {
				t.Fatalf("incorrect exit evidence after %s", action)
			}
		})
	}
}
