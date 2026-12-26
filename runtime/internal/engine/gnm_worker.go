package engine

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/grpc/codes"
)

// A single process and vision lease own the captured source and model files
// until the supervised process tree has exited and the output has been read.
type gnmWorkerPlan struct {
	expectedConsumer, consumer, root, digest, bundleDigest, protocol string
	bindings                                                         []capabilitydriver.InvocationExactBinding
	source                                                           []byte
	script, filename                                                 string
	args                                                             []string
	limit                                                            int64
}

func (h *VisionExecutionHost) executeGNM(ctx context.Context, plan gnmWorkerPlan, onStart func() error) ([]byte, error) {
	release, err := h.lease.acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer func() {
		release()
		h.residentModelAssets.notifyIdle()
	}()
	if err := h.checkRetiringORTClear(); err != nil {
		return nil, err
	}
	if err := verifyGNMProfile(plan); err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	if h.identity != "" {
		if err := h.stop(); err != nil {
			return nil, err
		}
	}
	h.residentModelAssets.replace(plan.bindings)
	defer h.residentModelAssets.replace(nil)
	if onStart != nil {
		if err := onStart(); err != nil {
			return nil, err
		}
	}
	if err := validateInvocationModelContentWithProofs(ctx, h.manager.fileProofCache(), plan.bindings); err != nil {
		return nil, err
	}
	h.manager.mu.RLock()
	root := h.manager.runtimeWorkRoot
	h.manager.mu.RUnlock()
	if !filepath.IsAbs(root) {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("GNM work root is unavailable"))
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, fmt.Errorf("prepare GNM work root: %w", err)
	}
	work, err := os.MkdirTemp(root, "gnm-")
	if err != nil {
		return nil, fmt.Errorf("create GNM workspace: %w", err)
	}
	defer func() { _ = os.RemoveAll(work) }()
	output := filepath.Join(work, plan.filename)
	args := []string{"-I", "-B", filepath.Join(plan.root, plan.script)}
	args = append(args, plan.args...)
	args = append(args, output)
	cmd := exec.Command(managedPythonPath(plan.root), args...)
	cmd.Dir = plan.root
	cmd.Stdin = bytes.NewReader(plan.source)
	cmd.Env = []string{"JAX_PLATFORMS=cpu"}
	if plan.consumer == GNMTrackConsumerID {
		windows := os.Getenv("SystemRoot")
		cmd.Env = append(cmd.Env, "PATH="+filepath.Join(windows, "System32")+";"+windows, "CUDA_CACHE_PATH="+work)
	}
	for _, key := range []string{"SystemRoot", "WINDIR"} {
		if value, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	for _, key := range managedCommandTempEnvironmentKeys() {
		cmd.Env = append(cmd.Env, key+"="+work)
	}
	if err := runGNMWorker(ctx, cmd); err != nil {
		return nil, err
	}
	payload, err := readGNMOutput(output, plan.limit)
	if err != nil {
		return nil, visionOutputError(err)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return payload, nil
}

func verifyGNMProfile(plan gnmWorkerPlan) error {
	manifest, err := ReadPythonDependencyProfileManifest(plan.root)
	if err != nil {
		return err
	}
	id := manifest.Identity
	if plan.consumer != plan.expectedConsumer || manifest.ValidationConsumer != plan.consumer ||
		id.PlatformTuple != runtime.GOOS+"/"+runtime.GOARCH ||
		id.ProfileDigest != plan.digest || id.DriverBundleDigest != plan.bundleDigest ||
		id.DriverProtocol != plan.protocol {
		return fmt.Errorf("captured GNM profile differs from the installed worker")
	}
	return VerifyPythonDependencyProfileStaticContent(plan.root, plan.consumer, id)
}

func runGNMWorker(ctx context.Context, cmd *exec.Cmd) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	// The private failure channel carries a reason code only. Do not return
	// library diagnostics, model paths or source metadata to the caller.
	status := &boundedDocumentStderr{limit: 256}
	cmd.Stdout = status
	setSupervisorProcessGroup(cmd)
	if err := cmd.Start(); err != nil {
		return executionFailure(localexecution.FailureLoad, fmt.Errorf("start GNM: %w", err))
	}
	lifecycle, err := bindSupervisorProcessLifecycle(cmd)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return executionFailure(localexecution.FailureLoad, fmt.Errorf("bind GNM worker: %w", err))
	}
	aitelemetry.Begin(ctx)
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var workerErr error
	select {
	case workerErr = <-done:
	case <-ctx.Done():
		if err := signalSupervisorProcessLifecycle(lifecycle, syscall.SIGKILL); err != nil {
			_ = cmd.Process.Kill()
		}
		workerErr = <-done
	}
	if err := waitAudioCppProcessTreeExit(ctx, lifecycle); err != nil {
		return executionFailure(localexecution.FailureProcessCrash, err)
	}
	if err := ctx.Err(); err != nil {
		kind := localexecution.FailureCanceled
		if errors.Is(err, context.DeadlineExceeded) {
			kind = localexecution.FailureTimeout
		}
		return &localexecution.ExecutionError{Kind: kind, Err: err, ProcessExitConfirmed: true}
	}
	if workerErr == nil {
		return nil
	}
	switch strings.TrimSpace(status.String()) {
	case "AI_FACE_TARGET_MISSING":
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_FACE_TARGET_MISSING)
	case "AI_FACE_TARGET_AMBIGUOUS":
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_FACE_TARGET_AMBIGUOUS)
	case "AI_INPUT_INVALID":
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	case "AI_OUTPUT_INVALID":
		return visionOutputError(fmt.Errorf("GNM worker produced an invalid output"))
	case "AI_LOCAL_EXECUTION_LOAD_FAILED":
		return executionFailure(localexecution.FailureLoad, fmt.Errorf("load selected GNM models"))
	}
	return executionFailure(localexecution.FailureInference, fmt.Errorf("GNM failed: %w", workerErr))
}

func readGNMOutput(path string, limit int64) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("open GNM result: %w", err)
	}
	defer func() { _ = file.Close() }()
	stat, err := file.Stat()
	if err != nil || !stat.Mode().IsRegular() || stat.Size() == 0 || stat.Size() > limit {
		return nil, fmt.Errorf("invalid GNM result file size")
	}
	data := make([]byte, stat.Size())
	if _, err := io.ReadFull(file, data); err != nil {
		return nil, fmt.Errorf("read GNM result: %w", err)
	}
	return data, nil
}
