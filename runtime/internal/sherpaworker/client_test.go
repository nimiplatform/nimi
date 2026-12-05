package sherpaworker

import (
	"os"
	"os/exec"
	"sync"
	"testing"
	"time"
)

func TestSherpaWorkerGuardSleepHelperProcess(t *testing.T) {
	if os.Getenv("NIMI_SHERPA_GUARD_SLEEP_HELPER") != "1" {
		return
	}
	time.Sleep(10 * time.Second)
	os.Exit(0)
}

func TestWorkerProcessGuardConcurrentTerminateAndClose(t *testing.T) {
	t.Run("real_retiring_subprocess_guard", func(t *testing.T) {
		exe, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(exe, "-test.run=^TestSherpaWorkerGuardSleepHelperProcess$")
		configureWorkerCommand(cmd)
		cmd.Env = append(cmd.Env, "NIMI_SHERPA_GUARD_SLEEP_HELPER=1")
		if err := cmd.Start(); err != nil {
			t.Fatalf("start helper process: %v", err)
		}
		guard, err := bindWorkerProcessGuard(cmd)
		if err != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			t.Fatalf("bindWorkerProcessGuard: %v", err)
		}

		waitDone := make(chan struct{})
		go func() {
			_ = cmd.Wait()
			guard.close()
			close(waitDone)
		}()

		client := NewClient(ClientConfig{})
		proc := &workerProcess{
			cmd:      cmd,
			guard:    guard,
			waitDone: waitDone,
		}
		client.retainRetiring(proc)

		start := make(chan struct{})
		var wg sync.WaitGroup
		for range 8 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				for range 32 {
					_ = client.checkRetiringClear()
					_ = guard.terminate()
				}
			}()
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			guard.close()
		}()
		close(start)

		select {
		case <-waitDone:
		case <-time.After(5 * time.Second):
			_ = cmd.Process.Kill()
			t.Fatal("timed out waiting for helper process exit")
		}
		wg.Wait()

		// Once closed, terminate() must be a guaranteed no-op.
		guard.mu.Lock()
		closed := guard.closed
		guard.mu.Unlock()
		if !closed {
			t.Fatal("workerProcessGuard was not marked closed after process exit")
		}
		if err := guard.terminate(); err != nil {
			t.Fatalf("terminate() after close() returned error: %v", err)
		}
		// Idempotent extra close must also remain safe.
		guard.close()
	})

	t.Run("retiring_guard_high_contention_race", func(t *testing.T) {
		for range 64 {
			client := NewClient(ClientConfig{})
			guard := &workerProcessGuard{}
			waitDone := make(chan struct{})
			proc := &workerProcess{
				guard:    guard,
				waitDone: waitDone,
			}
			client.retainRetiring(proc)

			start := make(chan struct{})
			var wg sync.WaitGroup
			for range 4 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-start
					for range 16 {
						_ = client.checkRetiringClear()
						_ = guard.terminate()
					}
				}()
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				close(waitDone)
			}()
			close(start)
			wg.Wait()

			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				guard.mu.Lock()
				closed := guard.closed
				guard.mu.Unlock()
				if closed {
					break
				}
				time.Sleep(time.Millisecond)
			}
			guard.mu.Lock()
			closed := guard.closed
			guard.mu.Unlock()
			if !closed {
				t.Fatal("retiring guard was not closed after waitDone closed")
			}
			if err := guard.terminate(); err != nil {
				t.Fatalf("terminate() after close() returned error: %v", err)
			}
		}
	})
}
