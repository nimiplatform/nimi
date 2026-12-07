package engine

import (
	"context"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

const (
	audioCppMaxDiagnosticBytes     = 32 << 10
	audioCppProcessTerminationWait = 15 * time.Second
	audioCppProcessForceWait       = 3 * time.Second
)

type audioCppProcessSpec struct {
	executablePath    string
	workingDir        string
	cuda13Root        string
	pythonProfileRoot string
	nativeCPU         bool
	noCUDA            bool
	args              []string
	stagingOutputPath string
	modelBindings     []capabilitydriver.InvocationExactBinding
	fileProofs        *verifiedFileProofCache
	outputObserver    capabilitydriver.MusicOutputObserver
}

type audioCppProcessOutcome struct {
	sizeBytes int64
	computeMS int64
}

func runAudioCppProcess(ctx context.Context, spec audioCppProcessSpec) (audioCppProcessOutcome, error) {
	if !filepath.IsAbs(spec.executablePath) || !filepath.IsAbs(spec.workingDir) || !filepath.IsAbs(spec.stagingOutputPath) || len(spec.args) == 0 {
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("audio.cpp process specification is incomplete"))
	}
	if spec.pythonProfileRoot != "" {
		if !filepath.IsAbs(spec.pythonProfileRoot) || spec.workingDir != spec.pythonProfileRoot || spec.executablePath != managedPythonPath(spec.pythonProfileRoot) || spec.cuda13Root != "" {
			return audioCppProcessOutcome{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("Python music process capture is invalid"))
		}
	} else if spec.nativeCPU {
		if currentGOOS() != "darwin" || currentGOARCH() != "arm64" || spec.cuda13Root != "" || filepath.Dir(spec.executablePath) != spec.workingDir || filepath.Base(spec.executablePath) != "audiocpp_cli" || !audioCppArgsContainPair(spec.args, "--backend", "cpu") {
			return audioCppProcessOutcome{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("audio.cpp Mac CPU process capture is invalid"))
		}
	} else if spec.noCUDA {
		exeBase := filepath.Base(spec.executablePath)
		if spec.cuda13Root != "" || (!strings.EqualFold(exeBase, "audiocpp_cli.exe") && exeBase != "audiocpp_cli") {
			return audioCppProcessOutcome{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("audio.cpp non-CUDA process capture is invalid"))
		}
	} else if !filepath.IsAbs(spec.cuda13Root) {
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("audio.cpp CUDA process capture is invalid"))
	}
	output := spec.stagingOutputPath
	tempOutput := output + ".tmp"
	if _, err := os.Stat(output); err == nil {
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("audio.cpp staging output already exists"))
	} else if !os.IsNotExist(err) {
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("stat audio.cpp staging output: %w", err))
	}
	if info, err := os.Stat(filepath.Dir(output)); err != nil || !info.IsDir() {
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("audio.cpp staging directory is unavailable"))
	}
	if err := validateInvocationModelContentWithProofs(ctx, spec.fileProofs, spec.modelBindings); err != nil {
		if ctx != nil && ctx.Err() != nil {
			return audioCppProcessOutcome{}, audioCppContextFailure(ctx.Err())
		}
		return audioCppProcessOutcome{}, err
	}

	command := exec.Command(spec.executablePath, append([]string(nil), spec.args...)...)
	command.Dir = spec.workingDir
	setSupervisorProcessGroup(command)
	if spec.pythonProfileRoot != "" {
		command.Env = managedCommandProcessEnvironment(os.Environ(), pythonDependencyProfileReadOnlyEnv())
	} else if spec.nativeCPU {
		command.Env = os.Environ()
	} else if spec.noCUDA {
		if currentGOOS() == "windows" {
			command.Env = managedCommandProcessEnvironment(os.Environ(), map[string]string{
				"PATH": spec.workingDir + string(os.PathListSeparator) + os.Getenv("PATH"),
			})
		} else {
			command.Env = os.Environ()
		}
	} else {
		command.Env = append(os.Environ(), "PATH="+spec.cuda13Root+string(os.PathListSeparator)+spec.workingDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	if currentGOOS() == "windows" && spec.pythonProfileRoot == "" {
		// Native model loading may unpack embedded GGUF data. The restricted
		// service cannot write Windows SystemTemp; use this invocation's owned
		// staging directory, including GetTempPath2's SYSTEM-only override.
		tempDir, err := os.MkdirTemp(filepath.Dir(output), ".audio-cpp-temp-")
		if err != nil {
			return audioCppProcessOutcome{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("create audio.cpp invocation temp: %w", err))
		}
		defer func() { _ = os.RemoveAll(tempDir) }()
		tempEnv := make(map[string]string)
		for _, key := range managedCommandTempEnvironmentKeys() {
			tempEnv[key] = tempDir
		}
		command.Env = managedCommandProcessEnvironment(command.Env, tempEnv)
	}
	stdout := &boundedAudioCppOutput{limit: audioCppMaxDiagnosticBytes}
	stderr := &boundedAudioCppOutput{limit: audioCppMaxDiagnosticBytes}
	command.Stdout = stdout
	command.Stderr = stderr
	if spec.outputObserver != nil {
		command.Stdout = io.MultiWriter(stdout, audioCppObservedOutput{observer: spec.outputObserver, stream: 0})
		command.Stderr = io.MultiWriter(stderr, audioCppObservedOutput{observer: spec.outputObserver, stream: 1})
	}
	ownerReader, ownerRelease, guardErr := guardSupervisorProcessOwner(command, audioCppProcessForceWait)
	if guardErr != nil {
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("bind audio.cpp Runtime owner: %w", guardErr))
	}
	if ownerReader != nil {
		defer func() { _ = ownerReader.Close() }()
	}
	started := time.Now()
	if err := command.Start(); err != nil {
		ownerRelease.release()
		cleanupAudioCppStaging(output, tempOutput)
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("start audio.cpp CLI"))
	}
	aitelemetry.Begin(ctx)
	if ownerReader != nil {
		_ = ownerReader.Close()
	}
	lifecycle, err := bindSupervisorProcessLifecycle(command)
	if err != nil {
		_ = command.Process.Kill()
		_ = command.Wait()
		ownerRelease.release()
		cleanupAudioCppStaging(output, tempOutput)
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("bind audio.cpp process tree"))
	}
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()
	var waitErr error
	select {
	case waitErr = <-done:
	case <-ctx.Done():
		if err := signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL); err != nil {
			_ = command.Process.Kill()
		}
		if _, err := waitAudioCppProcessExit(done, audioCppProcessTerminationWait); err != nil {
			// A stop budget is not proof of exit. Keep this Host claim and all
			// captured resources until the owned process actually acknowledges it.
			for {
				_ = signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL)
				_ = command.Process.Kill()
				if _, err := waitAudioCppProcessExit(done, audioCppProcessForceWait); err == nil {
					break
				}
			}
		}
	}
	treeReleaseErr := waitAudioCppProcessTreeExit(ctx, lifecycle)
	ownerRelease.release()
	if canceled := ctx.Err(); canceled != nil {
		cleanupAudioCppStaging(output, tempOutput)
		kind := localexecution.FailureCanceled
		if errors.Is(canceled, context.DeadlineExceeded) {
			kind = localexecution.FailureTimeout
		}
		return audioCppProcessOutcome{}, &localexecution.ExecutionError{
			Kind: kind, Err: errors.Join(canceled, treeReleaseErr), ProcessExitConfirmed: true,
		}
	}
	if treeReleaseErr != nil {
		cleanupAudioCppStaging(output, tempOutput)
		return audioCppProcessOutcome{}, executionFailure(localexecution.FailureProcessCrash, treeReleaseErr)
	}
	if waitErr != nil {
		cleanupAudioCppStaging(output, tempOutput)
		kind, detail := classifyAudioCppProcessFailure(stdout, stderr)
		return audioCppProcessOutcome{}, executionFailure(kind, fmt.Errorf("%s", detail))
	}
	outcome := audioCppProcessOutcome{computeMS: time.Since(started).Milliseconds()}
	if info, statErr := os.Stat(output); statErr == nil && info.Mode().IsRegular() {
		outcome.sizeBytes = info.Size()
	}
	return outcome, nil
}

type audioCppObservedOutput struct {
	observer capabilitydriver.MusicOutputObserver
	stream   int
}

func (w audioCppObservedOutput) Write(chunk []byte) (int, error) {
	w.observer.Observe(w.stream, chunk)
	return len(chunk), nil
}

func waitAudioCppProcessExit(done <-chan error, timeout time.Duration) (error, error) {
	if timeout <= 0 {
		return nil, fmt.Errorf("audio.cpp process exit wait is not bounded")
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case waitErr := <-done:
		return waitErr, nil
	case <-timer.C:
		return nil, fmt.Errorf("timed out waiting for audio.cpp CLI process exit")
	}
}

func cleanupAudioCppStaging(paths ...string) {
	for _, path := range paths {
		if strings.TrimSpace(path) != "" {
			_ = os.Remove(path)
		}
	}
}

func audioCppContextFailure(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return executionFailure(localexecution.FailureTimeout, context.DeadlineExceeded)
	}
	return executionFailure(localexecution.FailureCanceled, context.Canceled)
}

func audioCppOutOfMemory(stderr string) bool {
	normalized := strings.ToLower(stderr)
	return strings.Contains(normalized, "out of memory") || strings.Contains(normalized, "cuda_error_out_of_memory")
}

func classifyAudioCppProcessFailure(stdout, stderr *boundedAudioCppOutput) (localexecution.FailureKind, string) {
	if (stdout != nil && stdout.OutOfMemory()) || (stderr != nil && stderr.OutOfMemory()) {
		return localexecution.FailureOutOfMemory, "audio.cpp CLI ran out of memory"
	}
	diagnostic := ""
	if stderr != nil {
		diagnostic += " " + stderr.String()
	}
	if stdout != nil {
		diagnostic += " " + stdout.String()
	}
	normalized := strings.ToLower(diagnostic)
	for _, marker := range []string{
		"could not load cuda", "failed to load cuda", "cuda driver version is insufficient",
		"no cuda-capable device", "could not load dynamic library", "shared library",
		"dll not found", "library not found", "dyld:",
	} {
		if strings.Contains(normalized, marker) {
			return localexecution.FailureLoad, "audio.cpp CLI dependency initialization failed"
		}
	}
	for _, marker := range []string{
		"failed to load model", "could not load model", "invalid model", "invalid gguf",
		"gguf_init_from_file: failed", "model file is invalid",
	} {
		if strings.Contains(normalized, marker) {
			return localexecution.FailureLoad, "audio.cpp CLI model load failed"
		}
	}
	return localexecution.FailureProcessCrash, "audio.cpp CLI process crashed"
}

type boundedAudioCppOutput struct {
	mu      sync.Mutex
	limit   int
	data    []byte
	oom     bool
	oomTail []byte
}

func (b *boundedAudioCppOutput) Write(value []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.oom {
		probe := make([]byte, 0, len(b.oomTail)+len(value))
		probe = append(probe, b.oomTail...)
		probe = append(probe, value...)
		b.oom = audioCppOutOfMemory(string(probe))
		const markerOverlap = len("cuda_error_out_of_memory") - 1
		if !b.oom {
			if len(probe) > markerOverlap {
				probe = probe[len(probe)-markerOverlap:]
			}
			b.oomTail = append(b.oomTail[:0], probe...)
		}
	}
	remaining := b.limit - len(b.data)
	if remaining > 0 {
		if len(value) < remaining {
			remaining = len(value)
		}
		b.data = append(b.data, value[:remaining]...)
	}
	return len(value), nil
}

func (b *boundedAudioCppOutput) OutOfMemory() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.oom
}

func (b *boundedAudioCppOutput) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return string(append([]byte(nil), b.data...))
}

// The parent exit alone does not release a Job's private source/output files:
// native/Python descendants belong to the same captured process lifecycle.
// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-execution-scope
func waitAudioCppProcessTreeExit(ctx context.Context, lifecycle *supervisorProcessLifecycle) error {
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	canceled := ctx.Done()
	killSent := false
	for {
		exited, err := supervisorProcessLifecycleExited(lifecycle)
		if err == nil && exited {
			return releaseSupervisorProcessLifecycle(lifecycle)
		}
		if !killSent {
			killSent = signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL) == nil
		}
		// Cancellation can force an immediate recheck. The Host keeps its
		// resources until the exit is observed or its Runtime owner exits.
		select {
		case <-canceled:
			canceled = nil
		case <-ticker.C:
		}
	}
}
