package engine

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"
)

func TestPortAvailable(t *testing.T) {
	// Port 0 should find an available port.
	if !portAvailable(0) {
		t.Skip("port 0 not available (unusual system)")
	}
}

// --- Manager tests ---

// testManagedRoots returns absolute K-CFG-018 data-plane roots backed by
// distinct temp directories for engine manager construction in tests.
func testManagedRoots(t *testing.T) ManagedRoots {
	t.Helper()
	return ManagedRoots{
		Environments: t.TempDir(),
		Dependencies: t.TempDir(),
	}
}

func TestNewManager(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// ListEngines should include known engines even when not running.
	engines := mgr.ListEngines()
	if len(engines) != 2 {
		t.Fatalf("expected 2 known engines (llama+speech), got %d", len(engines))
	}
	seen := map[EngineKind]bool{}
	for _, info := range engines {
		seen[info.Kind] = true
		if info.Status != StatusStopped {
			t.Fatalf("expected stopped status for non-running engine %s, got %s", info.Kind, info.Status)
		}
	}
	if !seen[EngineLlama] || !seen[EngineSpeech] {
		t.Fatalf("expected list to include llama and speech, got %+v", engines)
	}
	if mgr.logger == nil {
		t.Fatal("expected NewManager to install a default logger when nil is provided")
	}
}

func TestManagerStopAllFencesLateEngineStart(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if err := mgr.StopAll(context.Background()); err != nil {
		t.Error(err)
	}
	err = mgr.StartEngine(context.Background(), EngineConfig{Kind: EngineSpeech})
	if !errors.Is(err, ErrEngineManagerStopped) {
		t.Fatalf("StartEngine after StopAll error = %v, want ErrEngineManagerStopped", err)
	}
	for _, info := range mgr.ListEngines() {
		if info.Status != StatusStopped || info.PID != 0 {
			t.Fatalf("stopped Manager exposed live engine: %+v", info)
		}
	}
}

func TestListEnginesDoesNotProjectRetiredMediaEngine(t *testing.T) {
	roots := testManagedRoots(t)
	retired := EngineKind("media")
	legacyRoot := engineVersionDir(roots.Environments, retired, "0.1.0")
	legacyPython := managedPythonPath(legacyRoot)
	if err := os.MkdirAll(filepath.Dir(legacyPython), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacyPython, []byte("legacy python"), 0o755); err != nil {
		t.Fatal(err)
	}
	mgr, err := NewManager(nil, roots, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	for _, info := range mgr.ListEngines() {
		if info.Kind == retired {
			t.Fatalf("retired media engine projected from a leftover root: %+v", info)
		}
	}
	if _, err := parseEngineKind(string(retired)); err == nil {
		t.Fatal("retired media engine name must not resolve to a supervised engine kind")
	}
}

func TestListEnginesDoesNotProjectLegacyMutableSpeechRoot(t *testing.T) {
	roots := testManagedRoots(t)
	legacyRoot := engineVersionDir(roots.Environments, EngineSpeech, DefaultSpeechConfig().Version)
	legacyPython := managedPythonPath(legacyRoot)
	if err := os.MkdirAll(filepath.Dir(legacyPython), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacyPython, []byte("legacy python"), 0o755); err != nil {
		t.Fatal(err)
	}
	mgr, err := NewManager(nil, roots, nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	for _, info := range mgr.ListEngines() {
		if info.Kind == EngineSpeech && (info.BinaryPath != "" || info.BinarySizeBytes != 0) {
			t.Fatalf("stopped speech projected retired mutable root: %+v", info)
		}
	}
}

func TestEnsureEngineLlamaDoesNotMaterializeMissingDependency(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	_, err = mgr.EnsureEngine(context.Background(), DefaultLlamaConfig())
	if !errors.Is(err, ErrEngineBinaryDependencyNotReady) {
		t.Fatalf("EnsureEngine should fail closed without materializing llama dependency, got %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(mgr.baseDir, string(EngineLlama))); !os.IsNotExist(statErr) {
		t.Fatalf("EnsureEngine created llama package directory or unexpected stat error: %v", statErr)
	}
}

func TestStartEngineLlamaRequiresMaterializedDependency(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	err = mgr.StartEngine(context.Background(), DefaultLlamaConfig())
	if !errors.Is(err, ErrEngineBinaryDependencyNotReady) {
		t.Fatalf("StartEngine should require materialized llama dependency, got %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(mgr.baseDir, string(EngineLlama))); !os.IsNotExist(statErr) {
		t.Fatalf("StartEngine created llama package directory or unexpected stat error: %v", statErr)
	}
}

func TestManagerStopAllEmpty(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// StopAll on empty manager should not panic.
	if err := mgr.StopAll(context.Background()); err != nil {
		t.Error(err)
	}
}

func TestManagerBeginEngineStartGuardsConcurrentStarts(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	if err := mgr.beginEngineStart(EngineLlama); err != nil {
		t.Fatalf("first beginEngineStart: %v", err)
	}
	if err := mgr.beginEngineStart(EngineLlama); err == nil {
		t.Fatal("expected concurrent start guard to reject second begin")
	}

	mgr.finishEngineStart(EngineLlama)
	if err := mgr.beginEngineStart(EngineLlama); err != nil {
		t.Fatalf("beginEngineStart after finish: %v", err)
	}
	mgr.finishEngineStart(EngineLlama)
}

func TestManagerStopAllRemovesStoppedSupervisors(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	mgr.supervisors[EngineSpeech] = NewSupervisor(EngineConfig{Kind: EngineSpeech, ShutdownTimeout: time.Second}, nil, nil)
	mgr.supervisors[engineManagedImageBackend] = NewSupervisor(EngineConfig{Kind: engineManagedImageBackend, ShutdownTimeout: time.Second}, nil, nil)

	if err := mgr.StopAll(context.Background()); err != nil {
		t.Error(err)
	}

	if len(mgr.supervisors) != 0 {
		t.Fatalf("expected StopAll to clear stopped supervisors, got %d entries", len(mgr.supervisors))
	}
}

func TestManagerStopEngineRemovesSupervisor(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	sup := NewSupervisor(EngineConfig{Kind: EngineSpeech, ShutdownTimeout: time.Second}, nil, nil)
	mgr.supervisors[EngineSpeech] = sup

	if err := mgr.StopEngine(EngineSpeech); err != nil {
		t.Fatalf("StopEngine: %v", err)
	}
	if _, exists := mgr.supervisors[EngineSpeech]; exists {
		t.Fatal("expected stopped supervisor to be removed from manager map")
	}
}

func TestManagerStopEngineLlamaRemovesImageBackendSupervisor(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	mgr.supervisors[EngineLlama] = NewSupervisor(EngineConfig{Kind: EngineLlama, ShutdownTimeout: time.Second}, nil, nil)
	mgr.supervisors[engineManagedImageBackend] = NewSupervisor(EngineConfig{Kind: engineManagedImageBackend, ShutdownTimeout: time.Second}, nil, nil)

	if err := mgr.StopEngine(EngineLlama); err != nil {
		t.Fatalf("StopEngine llama: %v", err)
	}
	if _, exists := mgr.supervisors[EngineLlama]; exists {
		t.Fatal("expected llama supervisor to be removed from manager map")
	}
	if _, exists := mgr.supervisors[engineManagedImageBackend]; !exists {
		t.Fatal("expected managed image backend supervisor to remain managed independently from llama")
	}
}

func TestManagerEngineEndpointNotStarted(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	_, err = mgr.EngineEndpoint(EngineLlama)
	if err == nil {
		t.Error("expected error for engine not started, got nil")
	}
}

func TestManagerEngineStatusNotStarted(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	_, err = mgr.EngineStatus(EngineLlama)
	if err == nil {
		t.Error("expected error for engine not started, got nil")
	}
}

// TestManagerStartEngineStopsSupersededUnhealthySupervisor is the regression
// guard for bug B (double-spawn): when StartEngine replaces a non-healthy
// supervisor for the same engine, it must stop the old supervisor — killing its
// process and halting its crash/restart loop — so two supervision cycles never
// spawn the same engine concurrently and race for the same port.
func TestManagerStartEngineStopsSupersededUnhealthySupervisor(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("supervisor process tests require unix signals")
	}
	setSupervisorTestHome(t)

	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Seed a non-healthy supervisor with a real, alive child process — the
	// state the unhealthy speech supervisor sits in after a failed startup.
	priorScript := writeTestScript(t, "sleep 60")
	priorCfg := testSupervisorCfg(priorScript)
	priorCfg.StartupTimeout = 200 * time.Millisecond
	priorCfg.MaxRestarts = 1
	prior := NewSupervisor(priorCfg, testLogger(), nil)
	if err := prior.Start(context.Background()); err != nil {
		t.Fatalf("prior supervisor Start: %v", err)
	}
	priorPID := prior.Info().PID
	t.Cleanup(func() {
		if testProcessAlive(priorPID) {
			_ = signalSupervisorProcessDirect(priorPID, syscall.SIGKILL)
		}
	})
	prior.SetStateForTesting(StatusUnhealthy, time.Time{})
	mgr.SetSupervisorForTesting(EngineSpeech, prior)

	// StartEngine for the same engine: the superseded unhealthy supervisor must
	// be stopped (its process killed) before the replacement spawns.
	nextScript := writeTestScript(t, "sleep 60")
	nextCfg := testSupervisorCfg(nextScript)
	nextCfg.Kind = EngineSpeech
	nextCfg.StartupTimeout = 500 * time.Millisecond
	nextCfg.MaxRestarts = 1
	if err := mgr.StartEngine(context.Background(), nextCfg); err != nil {
		t.Fatalf("StartEngine: %v", err)
	}
	t.Cleanup(func() { _ = mgr.StopEngine(EngineSpeech) })

	if !waitForCondition(3*time.Second, func() bool {
		return !testProcessAlive(priorPID)
	}) {
		t.Fatalf("expected superseded supervisor process %d to be killed by StartEngine", priorPID)
	}

	info, err := mgr.EngineStatus(EngineSpeech)
	if err != nil {
		t.Fatalf("EngineStatus: %v", err)
	}
	if info.PID <= 0 || info.PID == priorPID {
		t.Fatalf("expected a fresh supervised process after supersede, got pid %d", info.PID)
	}
}

func TestManagerStartEngineSelfHealsWhenSupersededSupervisorStopFails(t *testing.T) {
	setSupervisorTestHome(t)

	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	executablePath, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	priorCfg := testSupervisorCfg(executablePath)
	priorCfg.CommandArgs = []string{"-test.run=^TestSupervisorHelperProcess$", "--", "sleep"}
	priorCfg.CommandEnv = map[string]string{"GO_WANT_SUPERVISOR_HELPER_PROCESS": "1"}
	priorCfg.StartupTimeout = 100 * time.Millisecond
	priorCfg.MaxRestarts = 1
	priorCfg.ExecutionHostIdentity = "prior-host"
	prior := NewSupervisor(priorCfg, testLogger(), nil)
	if err := prior.Start(context.Background()); err != nil {
		t.Fatalf("prior supervisor Start: %v", err)
	}
	t.Cleanup(func() { _ = prior.Stop() })
	priorPID := prior.Info().PID
	prior.SetStateForTesting(StatusUnhealthy, time.Time{})
	process := prior.currentProcess()
	if process == nil {
		t.Fatal("prior supervisor has no tracked process")
	}
	process.recordLifecycleError(errors.New("injected process-tree cleanup failure"))
	mgr.SetSupervisorForTesting(EngineSpeech, prior)

	nextCfg := testSupervisorCfg(executablePath)
	nextCfg.CommandArgs = []string{"-test.run=^TestSupervisorHelperProcess$", "--", "sleep"}
	nextCfg.CommandEnv = map[string]string{"GO_WANT_SUPERVISOR_HELPER_PROCESS": "1"}
	nextCfg.StartupTimeout = 100 * time.Millisecond
	nextCfg.MaxRestarts = 1
	nextCfg.ExecutionHostIdentity = "replacement-host"
	if err := mgr.StartEngine(context.Background(), nextCfg); err != nil {
		t.Fatalf("StartEngine did not self-heal when prior supervisor stop reported an error: %v", err)
	}
	t.Cleanup(func() { _ = mgr.StopEngine(EngineSpeech) })

	mgr.mu.RLock()
	managed := mgr.supervisors[EngineSpeech]
	mgr.mu.RUnlock()
	if managed == nil || managed == prior {
		t.Fatal("StartEngine did not replace the failed prior supervisor with a fresh supervisor")
	}
	if info := managed.Info(); info.PID <= 0 || info.PID == priorPID {
		t.Fatalf("expected fresh supervisor PID distinct from prior %d, got %d", priorPID, info.PID)
	}

	// StopEngine also returns cleanup error honestly while detaching the supervisor so a fresh StartEngine succeeds.
	if cur := managed.currentProcess(); cur != nil {
		cur.recordLifecycleError(errors.New("injected stop cleanup error"))
	}
	if stopErr := mgr.StopEngine(EngineSpeech); stopErr == nil {
		t.Fatal("expected StopEngine to surface injected cleanup error honestly")
	}
	if _, err := mgr.EngineStatus(EngineSpeech); err == nil || !strings.Contains(err.Error(), "not started") {
		t.Fatalf("expected StopEngine to detach failed supervisor, got status err=%v", err)
	}
	mgr.mu.RLock()
	_, stillRegistered := mgr.supervisors[EngineSpeech]
	mgr.mu.RUnlock()
	if stillRegistered {
		t.Fatal("expected StopEngine to remove failed supervisor from manager map")
	}
	if err := mgr.StartEngine(context.Background(), nextCfg); err != nil {
		t.Fatalf("StartEngine after failed StopEngine did not self-heal: %v", err)
	}
}

func TestManagerWaitDoneExitOwnershipGate(t *testing.T) {
	setSupervisorTestHome(t)

	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	executablePath, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	nextCfg := func(identity string) EngineConfig {
		cfg := testSupervisorCfg(executablePath)
		cfg.CommandArgs = []string{"-test.run=^TestSupervisorHelperProcess$", "--", "sleep"}
		cfg.CommandEnv = map[string]string{"GO_WANT_SUPERVISOR_HELPER_PROCESS": "1"}
		cfg.StartupTimeout = 100 * time.Millisecond
		cfg.MaxRestarts = 1
		cfg.ExecutionHostIdentity = identity
		return cfg
	}

	// State 2: Process still alive after SIGKILL timeout (done channel stays open) ->
	// StopEngine retains retiring handle and StartEngine returns retryable error
	// WITHOUT spawning a duplicate process.
	stuckDone := make(chan struct{})
	stuckCfg := testSupervisorCfg(executablePath)
	stuckCfg.ShutdownTimeout = 20 * time.Millisecond
	stuckCfg.ForceTerminationTimeout = 30 * time.Millisecond
	stuckSup := NewSupervisor(stuckCfg, testLogger(), nil)
	stuckSup.mu.Lock()
	stuckSup.status = StatusUnhealthy
	stuckSup.cmd = &exec.Cmd{Process: &os.Process{Pid: 0}}
	stuckSup.process = &supervisedProcess{
		cmd:  stuckSup.cmd,
		done: stuckDone,
	}
	stuckSup.mu.Unlock()
	mgr.SetSupervisorForTesting(EngineSpeech, stuckSup)

	if stopErr := mgr.StopEngine(EngineSpeech); stopErr == nil {
		t.Fatal("State 2: expected StopEngine to return error when process remains alive after SIGKILL timeout")
	}
	mgr.mu.RLock()
	retiring := mgr.retiring[EngineSpeech]
	_, hasActive := mgr.supervisors[EngineSpeech]
	mgr.mu.RUnlock()
	if retiring != stuckSup || hasActive {
		t.Fatalf("State 2: expected stuck supervisor in retiring map and cleared from active map; retiring=%v active=%v", retiring == stuckSup, hasActive)
	}

	// StartEngine while waitDone is still open must fail with retryable error and MUST NOT spawn.
	if startErr := mgr.StartEngine(context.Background(), nextCfg("blocked-start")); startErr == nil || !strings.Contains(startErr.Error(), "still terminating") {
		t.Fatalf("State 2: expected retryable still-terminating error, got %v", startErr)
	}
	mgr.mu.RLock()
	_, spawnedWhileAlive := mgr.supervisors[EngineSpeech]
	mgr.mu.RUnlock()
	if spawnedWhileAlive {
		t.Fatal("State 2: StartEngine spawned a duplicate supervisor while retiring process was still alive")
	}

	// State 3: Process exits later (waitDone closes) -> retiring gate clears
	// automatically and the next StartEngine spawns cleanly.
	close(stuckDone)
	if err := mgr.StartEngine(context.Background(), nextCfg("recovered-after-exit")); err != nil {
		t.Fatalf("State 3: StartEngine failed after retiring process exited: %v", err)
	}
	t.Cleanup(func() { _ = mgr.StopEngine(EngineSpeech) })

	mgr.mu.RLock()
	_, stillRetiring := mgr.retiring[EngineSpeech]
	active := mgr.supervisors[EngineSpeech]
	mgr.mu.RUnlock()
	if stillRetiring || active == nil || active == stuckSup {
		t.Fatalf("State 3: expected retiring cleared and fresh supervisor installed; stillRetiring=%v active=%v", stillRetiring, active)
	}
}

func TestManagerAtomicSupervisorToRetiringHandoff(t *testing.T) {
	setSupervisorTestHome(t)

	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	executablePath, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	stuckDone := make(chan struct{})
	stuckCfg := testSupervisorCfg(executablePath)
	stuckCfg.ShutdownTimeout = 20 * time.Millisecond
	stuckCfg.ForceTerminationTimeout = 30 * time.Millisecond
	stuckSup := NewSupervisor(stuckCfg, testLogger(), nil)
	stuckSup.mu.Lock()
	stuckSup.status = StatusHealthy
	stuckSup.cmd = &exec.Cmd{Process: &os.Process{Pid: 0}}
	stuckSup.process = &supervisedProcess{
		cmd:  stuckSup.cmd,
		done: stuckDone,
	}
	stuckSup.mu.Unlock()
	mgr.SetSupervisorForTesting(EngineSpeech, stuckSup)

	// Hammer StartEngine concurrently while StopEngine hands stuckSup from
	// supervisors -> retiring. Neither map may ever be observed empty simultaneously.
	startCfg := testSupervisorCfg(executablePath)
	startCfg.CommandArgs = []string{"-test.run=^TestSupervisorHelperProcess$", "--", "sleep"}
	startCfg.CommandEnv = map[string]string{"GO_WANT_SUPERVISOR_HELPER_PROCESS": "1"}
	startCfg.StartupTimeout = 100 * time.Millisecond
	startCfg.MaxRestarts = 1

	stopDone := make(chan error, 1)
	go func() {
		stopDone <- mgr.StopEngine(EngineSpeech)
	}()

	var wg sync.WaitGroup
	unexpectedStart := make(chan error, 16)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 25 {
				err := mgr.StartEngine(context.Background(), startCfg)
				if err == nil {
					unexpectedStart <- errors.New("StartEngine succeeded while stuck supervisor was still alive")
					return
				}
				time.Sleep(time.Millisecond)
			}
		}()
	}

	if stopErr := <-stopDone; stopErr == nil {
		t.Fatal("expected StopEngine to report still-alive error")
	}
	wg.Wait()
	close(unexpectedStart)
	for err := range unexpectedStart {
		t.Fatal(err)
	}

	mgr.mu.RLock()
	retiring := mgr.retiring[EngineSpeech]
	_, hasActive := mgr.supervisors[EngineSpeech]
	mgr.mu.RUnlock()
	if retiring != stuckSup || hasActive {
		t.Fatalf("expected atomic handoff to retiring map; retiring=%v hasActive=%v", retiring == stuckSup, hasActive)
	}

	// Once the retiring process exits, StartEngine recovers cleanly.
	close(stuckDone)
	if err := mgr.StartEngine(context.Background(), startCfg); err != nil {
		t.Fatalf("StartEngine after retiring exit failed: %v", err)
	}
	t.Cleanup(func() { _ = mgr.StopEngine(EngineSpeech) })
}

func TestSignalSupervisorProcessIgnoresNonPositivePIDs(t *testing.T) {
	for _, pid := range []int{0, -1, -42} {
		if err := signalSupervisorProcess(pid, syscall.SIGKILL); err != nil {
			t.Fatalf("signalSupervisorProcess(%d, SIGKILL) = %v, want nil", pid, err)
		}
		if err := signalSupervisorProcessDirect(pid, syscall.SIGKILL); err != nil {
			t.Fatalf("signalSupervisorProcessDirect(%d, SIGKILL) = %v, want nil", pid, err)
		}
		if err := signalTrackedSupervisorProcess(nil, pid, syscall.SIGKILL); err != nil {
			t.Fatalf("signalTrackedSupervisorProcess(nil, %d, SIGKILL) = %v, want nil", pid, err)
		}
	}
}

// --- Supervisor tests ---

func TestSupervisorInitialStatus(t *testing.T) {
	cfg := DefaultLlamaConfig()
	sup := NewSupervisor(cfg, nil, nil)

	if sup.Status() != StatusStopped {
		t.Errorf("expected initial status %s, got %s", StatusStopped, sup.Status())
	}
}

func TestSupervisorInfo(t *testing.T) {
	cfg := DefaultLlamaConfig()
	cfg.Port = 9999
	sup := NewSupervisor(cfg, nil, nil)

	info := sup.Info()
	if info.Kind != EngineLlama {
		t.Errorf("expected kind %s, got %s", EngineLlama, info.Kind)
	}
	if info.Port != 9999 {
		t.Errorf("expected port 9999, got %d", info.Port)
	}
	if info.Status != StatusStopped {
		t.Errorf("expected status %s, got %s", StatusStopped, info.Status)
	}
	sup.setStatus(StatusUnhealthy, "startup health failed: speech catalog not ready")
	info = sup.Info()
	if info.Detail != "startup health failed: speech catalog not ready" {
		t.Fatalf("expected supervisor status detail, got %q", info.Detail)
	}
	sup.setStatus(StatusUnhealthy, strings.Repeat("语", 2_000))
	info = sup.Info()
	if len(info.Detail) > 4_096 || !utf8.ValidString(info.Detail) {
		t.Fatalf("expected bounded UTF-8 supervisor detail, bytes=%d valid=%t", len(info.Detail), utf8.ValidString(info.Detail))
	}
}

// --- ServiceAdapter tests ---

func TestServiceAdapterListEnginesEmpty(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	adapter := NewServiceAdapter(mgr)
	engines := adapter.ListEngines()
	if len(engines) != 2 {
		t.Fatalf("expected 2 known engines, got %d", len(engines))
	}
	seen := map[string]bool{}
	for _, info := range engines {
		seen[info.Engine] = true
		if info.Status != string(StatusStopped) {
			t.Fatalf("expected stopped status for non-running engine %s, got %s", info.Engine, info.Status)
		}
	}
	if !seen[string(EngineLlama)] || !seen[string(EngineSpeech)] {
		t.Fatalf("expected adapter list to include llama and speech, got %+v", engines)
	}
}

func TestServiceAdapterEngineStatusNotFound(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	adapter := NewServiceAdapter(mgr)
	_, err = adapter.EngineStatus("llama")
	if err == nil {
		t.Error("expected error for engine not started, got nil")
	}
}

func TestServiceAdapterStopEngineNotFound(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	adapter := NewServiceAdapter(mgr)
	err = adapter.StopEngine("llama")
	if err == nil {
		t.Error("expected error for engine not started, got nil")
	}
}

func TestApplySpeechPathsPreservesCapabilityScopedDriverRoots(t *testing.T) {
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	mgr.SetSpeechPaths("models", "tts-default", "asr-default")

	tests := []struct {
		name    string
		config  EngineConfig
		wantTTS string
		wantASR string
	}{
		{
			name: "transcription Host",
			config: EngineConfig{
				Kind:                         EngineSpeech,
				SpeechHostPackageSetRoot:     "asr-exact",
				SpeechQwen3ASRPackageSetRoot: "asr-exact",
			},
			wantASR: "asr-exact",
		},
		{
			name: "synthesis Host",
			config: EngineConfig{
				Kind:                         EngineSpeech,
				SpeechHostPackageSetRoot:     "tts-exact",
				SpeechQwen3TTSPackageSetRoot: "tts-exact",
			},
			wantTTS: "tts-exact",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := mgr.applySpeechPaths(test.config)
			if got.SpeechQwen3TTSPackageSetRoot != test.wantTTS || got.SpeechQwen3ASRPackageSetRoot != test.wantASR {
				t.Fatalf("speech Driver roots = tts %q asr %q, want tts %q asr %q", got.SpeechQwen3TTSPackageSetRoot, got.SpeechQwen3ASRPackageSetRoot, test.wantTTS, test.wantASR)
			}
		})
	}
}

func TestParseEngineKind(t *testing.T) {
	tests := []struct {
		input string
		want  EngineKind
		err   bool
	}{
		{"llama", EngineLlama, false},
		{"media", "", true},
		{"managed-image-backend", engineManagedImageBackend, false},
		{"media-diffusers-backend", "", true},
		{"speech", EngineSpeech, false},
		{"audio-cpp", "", true},
		{"sidecar", EngineKind("sidecar"), false},
		{"media.diffusers", "", true},
		{"unknown", "", true},
		{"", "", true},
	}
	for _, tt := range tests {
		got, err := parseEngineKind(tt.input)
		if (err != nil) != tt.err {
			t.Errorf("parseEngineKind(%q): err=%v, wantErr=%v", tt.input, err, tt.err)
		}
		if got != tt.want {
			t.Errorf("parseEngineKind(%q) = %q, want %q", tt.input, got, tt.want)
		}
	}
}

func TestRestartJitterCap(t *testing.T) {
	tests := []struct {
		name  string
		delay time.Duration
		want  time.Duration
	}{
		{name: "zero", delay: 0, want: 0},
		{name: "short delay stays bounded", delay: 10 * time.Millisecond, want: 10 * time.Millisecond},
		{name: "sub-second delay stays bounded", delay: 500 * time.Millisecond, want: 500 * time.Millisecond},
		{name: "long delay caps at one second", delay: 3 * time.Second, want: time.Second},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := restartJitterCap(tt.delay); got != tt.want {
				t.Fatalf("restartJitterCap(%s) = %s, want %s", tt.delay, got, tt.want)
			}
		})
	}
}

// --- Command construction tests ---

func TestDiscoverInstalledManagedImageBackendRunPathPrefersAlias(t *testing.T) {
	backendsPath := t.TempDir()
	backendDir := filepath.Join(backendsPath, "metal-stablediffusion-ggml")
	if err := os.MkdirAll(backendDir, 0o755); err != nil {
		t.Fatalf("mkdir backend dir: %v", err)
	}
	runPath := filepath.Join(backendDir, "run.sh")
	if err := os.WriteFile(runPath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write run.sh: %v", err)
	}
	if err := os.WriteFile(filepath.Join(backendDir, "metadata.json"), []byte(`{"name":"metal-stablediffusion-ggml","alias":"stablediffusion-ggml"}`), 0o644); err != nil {
		t.Fatalf("write metadata.json: %v", err)
	}

	discovered, err := discoverInstalledManagedImageBackendRunPath(backendsPath, "stablediffusion-ggml")
	if err != nil {
		t.Fatalf("discoverInstalledManagedImageBackendRunPath: %v", err)
	}
	if discovered != runPath {
		t.Fatalf("run path mismatch: got=%q want=%q", discovered, runPath)
	}
}

func TestDiscoverInstalledManagedImageBackendRunPathRejectsMetaBackendTraversal(t *testing.T) {
	backendsPath := t.TempDir()
	backendDir := filepath.Join(backendsPath, "meta-stablediffusion-ggml")
	if err := os.MkdirAll(backendDir, 0o755); err != nil {
		t.Fatalf("mkdir backend dir: %v", err)
	}
	runPath := filepath.Join(backendDir, "run.sh")
	if err := os.WriteFile(runPath, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write run.sh: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(backendDir, "metadata.json"),
		[]byte(`{"name":"meta-stablediffusion-ggml","alias":"stablediffusion-ggml","meta_backend_for":"../escape"}`),
		0o644,
	); err != nil {
		t.Fatalf("write metadata.json: %v", err)
	}
	escapeDir := filepath.Join(backendsPath, "..", "escape")
	if err := os.MkdirAll(escapeDir, 0o755); err != nil {
		t.Fatalf("mkdir escape dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(escapeDir, "run.sh"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write escape run.sh: %v", err)
	}

	_, err := discoverInstalledManagedImageBackendRunPath(backendsPath, "stablediffusion-ggml")
	if err == nil {
		t.Fatal("expected meta_backend_for traversal to be rejected")
	}
}

// --- Adapter/DTO conversion tests ---

func TestResolveEngineConfigOverrides(t *testing.T) {
	// Default values.
	cfg, err := resolveEngineConfig("llama", "", 0)
	if err != nil {
		t.Fatalf("resolveEngineConfig: %v", err)
	}
	if cfg.Version != defaultLlamaVersion {
		t.Errorf("expected default version %s, got %s", defaultLlamaVersion, cfg.Version)
	}
	if cfg.Port != 1234 {
		t.Errorf("expected default port 1234, got %d", cfg.Port)
	}

	// Override version and port.
	cfg2, err := resolveEngineConfig("llama", "2.0", 9999)
	if err != nil {
		t.Fatalf("resolveEngineConfig: %v", err)
	}
	if cfg2.Version != "2.0" {
		t.Errorf("expected overridden version 2.0, got %s", cfg2.Version)
	}
	if cfg2.Port != 9999 {
		t.Errorf("expected overridden port 9999, got %d", cfg2.Port)
	}
}

func TestAudioCppIsAdmittedOnlyAsBinaryDependency(t *testing.T) {
	if _, err := resolveEngineConfig("audio-cpp", "", 0); err == nil {
		t.Fatal("generic supervised lifecycle accepted audio.cpp CLI")
	}
	cfg, err := resolveEngineBinaryDependencyConfig("audio-cpp", AudioCppPackageVersion)
	if err != nil {
		t.Fatalf("resolve audio.cpp binary dependency: %v", err)
	}
	if cfg.Kind != EngineAudioCPP || cfg.Version != AudioCppPackageVersion {
		t.Fatalf("audio.cpp binary dependency config = %#v", cfg)
	}
	mgr, err := NewManager(nil, testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	if _, err := mgr.EnsureEngine(context.Background(), cfg); err == nil {
		t.Fatal("generic Manager.EnsureEngine accepted audio.cpp CLI")
	}
}

func TestSupervisorInfoToDTOTimeFormat(t *testing.T) {
	now := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	info := SupervisorInfo{
		Kind:      EngineLlama,
		Version:   "b8575",
		Port:      1234,
		Status:    StatusHealthy,
		Detail:    "ready",
		StartedAt: now,
	}
	dto := supervisorInfoToDTO(info)

	if dto.StartedAt != "2026-03-01T12:00:00Z" {
		t.Errorf("expected RFC3339 StartedAt, got %s", dto.StartedAt)
	}
	if dto.LastHealthyAt != "" {
		t.Errorf("expected empty LastHealthyAt for zero time, got %s", dto.LastHealthyAt)
	}
	if dto.Detail != "ready" {
		t.Errorf("expected status detail pass-through, got %q", dto.Detail)
	}

	// With LastHealthyAt set.
	info.LastHealthyAt = now.Add(5 * time.Minute)
	dto2 := supervisorInfoToDTO(info)
	if dto2.LastHealthyAt != "2026-03-01T12:05:00Z" {
		t.Errorf("expected RFC3339 LastHealthyAt, got %s", dto2.LastHealthyAt)
	}

	// BinarySizeBytes pass-through.
	info.BinarySizeBytes = 12345
	dto3 := supervisorInfoToDTO(info)
	if dto3.BinarySizeBytes != 12345 {
		t.Errorf("expected BinarySizeBytes 12345, got %d", dto3.BinarySizeBytes)
	}
}

func TestSupervisorInfoBinarySizeBytes(t *testing.T) {
	dir := t.TempDir()
	binaryPath := filepath.Join(dir, "fake-binary")
	content := []byte("0123456789")
	if err := os.WriteFile(binaryPath, content, 0o755); err != nil {
		t.Fatalf("write fake binary: %v", err)
	}

	cfg := DefaultLlamaConfig()
	cfg.BinaryPath = binaryPath
	sup := NewSupervisor(cfg, nil, nil)

	info := sup.Info()
	if info.BinarySizeBytes != int64(len(content)) {
		t.Errorf("expected BinarySizeBytes %d, got %d", len(content), info.BinarySizeBytes)
	}

	// Non-existent path 閳?0.
	cfg2 := DefaultLlamaConfig()
	cfg2.BinaryPath = filepath.Join(dir, "nonexistent")
	sup2 := NewSupervisor(cfg2, nil, nil)
	info2 := sup2.Info()
	if info2.BinarySizeBytes != 0 {
		t.Errorf("expected BinarySizeBytes 0 for missing path, got %d", info2.BinarySizeBytes)
	}
}

// --- Port conflict resolution test ---

// --- State change callback test ---
