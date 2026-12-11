package engine

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

const testMLXHelperEnv = "NIMI_TEST_MLX_RUNNER_HELPER"
const testMLXHelperModeEnv = "NIMI_TEST_MLX_RUNNER_MODE"
const testMLXHelperSignalFileEnv = "NIMI_TEST_MLX_RUNNER_SIGNAL_FILE"
const testMLXHelperPIDLogEnv = "NIMI_TEST_MLX_RUNNER_PID_LOG"

// TestMLXRunnerHelperProcess acts as a deterministic mock nimi-mlx-runner
// child speaking nimi-mlx-runner/1 over stdio so Host tests run cleanly on
// Windows and macOS without requiring Apple Metal hardware.
func TestMLXRunnerHelperProcess(t *testing.T) {
	if os.Getenv(testMLXHelperEnv) != "1" {
		return
	}
	mode := os.Getenv(testMLXHelperModeEnv)
	signalFile := os.Getenv(testMLXHelperSignalFileEnv)
	pidLog := os.Getenv(testMLXHelperPIDLogEnv)

	if pidLog != "" {
		f, err := os.OpenFile(pidLog, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err == nil {
			_, _ = fmt.Fprintf(f, "%d\n", os.Getpid())
			_ = f.Close()
		}
	}

	if os.Getenv("HF_HUB_OFFLINE") != "1" || os.Getenv("TRANSFORMERS_OFFLINE") != "1" || os.Getenv("HF_TOKEN") != "" {
		_, _ = fmt.Fprintf(os.Stderr, "offline env contract violated\n")
		os.Exit(11)
	}

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64<<10), mlxMaxWireResponseBytes)
	loadedIdentity := ""

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req map[string]any
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			emitHelperJSON(map[string]any{
				"ok":          false,
				"request_id":  "",
				"protocol":    MLXRunnerProtocolVersion,
				"reason_code": "AI_INPUT_INVALID",
				"detail":      "invalid JSON",
			})
			continue
		}
		reqID, _ := req["request_id"].(string)
		op, _ := req["operation"].(string)

		switch op {
		case "worker.shutdown":
			emitHelperJSON(map[string]any{
				"ok":         true,
				"request_id": reqID,
				"protocol":   MLXRunnerProtocolVersion,
				"status":     "shutting_down",
			})
			os.Exit(0)

		case "driver.preflight":
			if mode == "bad_preflight" {
				emitHelperJSON(map[string]any{
					"ok":             true,
					"request_id":     reqID,
					"protocol":       MLXRunnerProtocolVersion,
					"driver_family":  "wrong",
					"driver_backend": "mlx-swift",
				})
				continue
			}
			emitHelperJSON(map[string]any{
				"ok":                                true,
				"request_id":                        reqID,
				"protocol":                          MLXRunnerProtocolVersion,
				"driver_family":                     "voxcpm",
				"driver_backend":                    "mlx-swift",
				"mlx_audio_swift_version":           "0.2.1",
				"mlx_swift_version":                 "0.33.0",
				"supported_modules":                 []string{"voxcpm2"},
				"supports":                          []string{"audio.synthesize"},
				"metal_architecture":                "applegpu_g16g",
				"memory_size_bytes":                 17179869184,
				"max_recommended_working_set_bytes": 11453246122,
				"metallib_path":                     os.Getenv("NIMI_RUNTIME_MLX_METALLIB_PATH"),
			})

		case "audio.synthesize":
			if mode == "pollute_stdout" {
				_, _ = fmt.Fprintln(os.Stdout, "[VoxCPM2] stray stdout print pollution")
				continue
			}
			if mode == "hang_until_killed" {
				if signalFile != "" {
					_ = os.WriteFile(signalFile, []byte("started"), 0o600)
				}
				time.Sleep(30 * time.Second)
				continue
			}
			if mode == "slow_then_succeed" {
				if signalFile != "" {
					_ = os.WriteFile(signalFile, []byte("started"), 0o600)
				}
				time.Sleep(250 * time.Millisecond)
			}

			outPath, _ := req["output_path"].(string)
			bundleDir, _ := req["bundle_dir"].(string)
			contentID, _ := req["verified_content_id"].(string)
			identity := bundleDir + "|" + contentID
			reused := false
			if loadedIdentity != "" {
				if loadedIdentity != identity {
					emitHelperJSON(map[string]any{
						"ok":          false,
						"request_id":  reqID,
						"protocol":    MLXRunnerProtocolVersion,
						"reason_code": "AI_LOCAL_EXECUTION_LOAD_FAILED",
						"detail":      "loading identity changed",
					})
					continue
				}
				reused = true
			} else {
				loadedIdentity = identity
			}

			wavBytes := buildTestPCM16WAV(48000, []int16{0, 1200, -1200, 600})
			if err := os.WriteFile(outPath, wavBytes, 0o600); err != nil {
				emitHelperJSON(map[string]any{
					"ok":          false,
					"request_id":  reqID,
					"protocol":    MLXRunnerProtocolVersion,
					"reason_code": "AI_LOCAL_EXECUTION_INFERENCE_FAILED",
					"detail":      err.Error(),
				})
				continue
			}
			// Mirror Swift BundlePathValidator returning canonical realpath(output_path).
			reportedPath := outPath
			if resolved, err := filepath.EvalSymlinks(outPath); err == nil {
				reportedPath = filepath.Clean(resolved)
			}
			emitHelperJSON(map[string]any{
				"ok":                  true,
				"request_id":          reqID,
				"protocol":            MLXRunnerProtocolVersion,
				"audio_path":          reportedPath,
				"content_type":        "audio/wav",
				"sample_rate_hz":      48000,
				"sample_count":        4,
				"byte_count":          len(wavBytes),
				"duration_ms":         1,
				"compute_ms":          12,
				"model_load_ms":       0,
				"model_reused":        reused,
				"peak_memory_bytes":   1024,
				"active_memory_bytes": 512,
			})
		}
	}
	os.Exit(0)
}

func emitHelperJSON(payload map[string]any) {
	raw, _ := json.Marshal(payload)
	_, _ = os.Stdout.Write(append(raw, '\n'))
}

func buildTestPCM16WAV(sampleRate uint32, samples []int16) []byte {
	dataBytes := uint32(len(samples) * 2)
	buf := make([]byte, 44+dataBytes)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], 36+dataBytes)
	copy(buf[8:12], "WAVE")
	copy(buf[12:16], "fmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 16)
	binary.LittleEndian.PutUint16(buf[20:22], 1)
	binary.LittleEndian.PutUint16(buf[22:24], 1)
	binary.LittleEndian.PutUint32(buf[24:28], sampleRate)
	binary.LittleEndian.PutUint32(buf[28:32], sampleRate*2)
	binary.LittleEndian.PutUint16(buf[32:34], 2)
	binary.LittleEndian.PutUint16(buf[34:36], 16)
	copy(buf[36:40], "data")
	binary.LittleEndian.PutUint32(buf[40:44], dataBytes)
	for i, s := range samples {
		binary.LittleEndian.PutUint16(buf[44+i*2:46+i*2], uint16(s))
	}
	return buf
}

func newTestMLXHost(t *testing.T, mode, signalFile, pidLog string) (*MLXSpeechExecutionHost, string) {
	t.Helper()
	t.Setenv("HF_TOKEN", "should-be-stripped")
	root := t.TempDir()
	workRoot := filepath.Join(root, "work")
	runnerStub := filepath.Join(root, MLXRunnerExecutableName)
	metallibStub := filepath.Join(root, MLXMetallibFilename)
	bundleDir := filepath.Join(root, "bundle")
	if err := os.MkdirAll(bundleDir, 0o755); err != nil {
		t.Fatalf("mkdir bundle: %v", err)
	}
	if err := os.WriteFile(runnerStub, []byte("stub-runner"), 0o755); err != nil {
		t.Fatalf("write runner stub: %v", err)
	}
	if err := os.WriteFile(metallibStub, []byte("stub-metallib"), 0o644); err != nil {
		t.Fatalf("write metallib stub: %v", err)
	}

	builder := func(_ MLXResolvedBundle, _ string) *exec.Cmd {
		return exec.Command(os.Args[0], "-test.run=^TestMLXRunnerHelperProcess$")
	}
	t.Setenv(testMLXHelperEnv, "1")
	t.Setenv(testMLXHelperModeEnv, mode)
	t.Setenv(testMLXHelperSignalFileEnv, signalFile)
	t.Setenv(testMLXHelperPIDLogEnv, pidLog)

	host, err := newMLXSpeechExecutionHost(MLXSpeechHostConfig{
		TrustConfig: MLXBundleTrustConfig{
			DevRunnerPath:   runnerStub,
			DevMetallibPath: metallibStub,
		},
		WorkRoot: workRoot,
		Timeout:  10 * time.Second,
	}, builder)
	if err != nil {
		t.Fatalf("newMLXSpeechExecutionHost: %v", err)
	}
	t.Cleanup(func() { _ = host.Stop() })
	return host, bundleDir
}

func TestMLXSpeechExecutionHostSynthesizeAndResidency(t *testing.T) {
	pidLog := filepath.Join(t.TempDir(), "pids.txt")
	host, bundleDir := newTestMLXHost(t, "", "", pidLog)

	req := MLXSpeechSynthesizeRequest{
		Text:              "Hello 2026 from Nimi.",
		Voice:             "default",
		AudioFormat:       "wav",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors", "tokenizer.json", "tokenizer_config.json"},
	}
	res1, err := host.Synthesize(context.Background(), req, nil)
	if err != nil {
		t.Fatalf("first Synthesize failed: %v", err)
	}
	defer func() { _ = os.Remove(res1.StagingWAVPath) }()
	if res1.MIMEType != "audio/wav" || res1.SizeBytes != 52 {
		t.Fatalf("unexpected first synthesis result: %+v", res1)
	}

	// Second request with identical loading identity must reuse the resident worker PID.
	res2, err := host.Synthesize(context.Background(), req, nil)
	if err != nil {
		t.Fatalf("second Synthesize failed: %v", err)
	}
	defer func() { _ = os.Remove(res2.StagingWAVPath) }()

	pids := readNonEmptyLines(t, pidLog)
	if len(pids) != 1 {
		t.Fatalf("expected resident worker reuse (1 PID), got %v", pids)
	}

	// Changing VerifiedContentID must cleanly restart the worker with a new PID.
	reqV2 := req
	reqV2.VerifiedContentID = "sha256:model-v2"
	res3, err := host.Synthesize(context.Background(), reqV2, nil)
	if err != nil {
		t.Fatalf("third Synthesize (new identity) failed: %v", err)
	}
	defer func() { _ = os.Remove(res3.StagingWAVPath) }()

	pids = readNonEmptyLines(t, pidLog)
	if len(pids) != 2 || pids[0] == pids[1] {
		t.Fatalf("expected fresh worker on identity switch (2 distinct PIDs), got %v", pids)
	}
}

func TestMLXSpeechHostRejectsChangedModelBeforeStartingWorker(t *testing.T) {
	pidLog := filepath.Join(t.TempDir(), "started-pids")
	host, _ := newTestMLXHost(t, "", "", pidLog)
	binding := speechBindingFixture(t, "model.safetensors", map[string][]byte{
		"model.safetensors": []byte("original-weights"), "tokenizer.json": []byte("original-tokenizer"),
	})
	if err := os.WriteFile(filepath.Join(binding.BundleDir, "tokenizer.json"), []byte("changed-tokenizer"), 0600); err != nil {
		t.Fatal(err)
	}
	_, err := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text: "Check model drift", BundleDir: binding.BundleDir, VerifiedContentID: binding.VerifiedContentID,
		DeclaredFiles: binding.DeclaredFiles, ModelBindings: []capabilitydriver.InvocationExactBinding{binding},
	}, nil)
	if localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("changed tokenizer: %v", err)
	}
	if _, err := os.Stat(pidLog); !os.IsNotExist(err) {
		t.Fatalf("unexpected worker launch: %v", err)
	}
}

func TestMLXResidentModelVerifiedUntilNextLoad(t *testing.T) {
	host, _ := newTestMLXHost(t, "", "", "")
	binding := speechBindingFixture(t, "model.safetensors", map[string][]byte{
		"model.safetensors": []byte("weights-a"), "tokenizer.json": []byte("tokenizer"),
	})
	req := MLXSpeechSynthesizeRequest{Text: "Verify residency", BundleDir: binding.BundleDir, VerifiedContentID: binding.VerifiedContentID, DeclaredFiles: binding.DeclaredFiles, ModelBindings: []capabilitydriver.InvocationExactBinding{binding}}
	dir, err := canonicalNonSymlinkDirectory(binding.BundleDir, "model")
	if err != nil {
		t.Fatal(err)
	}
	result, err := host.Synthesize(context.Background(), req, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(result.StagingWAVPath); err != nil {
		t.Fatal(err)
	}
	if !host.HasVerifiedResidentMLXModel(dir, req.VerifiedContentID) {
		t.Fatal("successful load did not publish resident identity")
	}
	if err := os.WriteFile(binding.AbsolutePath, []byte("weights-b"), 0600); err != nil {
		t.Fatal(err)
	}
	result, err = host.Synthesize(context.Background(), req, nil)
	if err != nil {
		t.Fatalf("same resident model was reopened: %v", err)
	}
	if err := os.Remove(result.StagingWAVPath); err != nil {
		t.Fatal(err)
	}
	host.InvalidateModelAssetVerification()
	if host.HasVerifiedResidentMLXModel(dir, req.VerifiedContentID) {
		t.Fatal("invalidated worker still authorizes warm admission")
	}
	if _, err := host.Synthesize(context.Background(), req, nil); localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("reopen did not reject weight drift: %v", err)
	}
}

func TestMLXSpeechHostPublishesCompleteAudioBody(t *testing.T) {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" {
		t.Skip("the MLX speech adapter runs on Apple Silicon")
	}
	host, bundle := newTestMLXHost(t, "", "", "")
	result, err := host.synthesizeAudioBody(context.Background(), MLXSpeechSynthesizeRequest{
		Text: "Publish the complete WAV", BundleDir: bundle, VerifiedContentID: "sha256:test",
		DeclaredFiles: []string{"config.json", "model.safetensors"},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.AudioBody == nil || result.StagingWAVPath != "" || len(result.AudioBytes) != 0 {
		t.Fatal("MLX output did not supply a single readable artifact body")
	}
	t.Cleanup(func() {
		if err := result.AudioBody.Close(); err != nil {
			t.Error(err)
		}
	})
	entries, err := os.ReadDir(host.workRoot)
	if err != nil || len(entries) != 0 {
		t.Fatalf("private MLX staging contains %v: %v", entries, err)
	}
	data, err := io.ReadAll(result.AudioBody)
	if err != nil || int64(len(data)) != result.SizeBytes || len(data) < 44 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		t.Fatalf("could not retrieve complete WAV after staging cleanup: bytes=%d expected=%d err=%v", len(data), result.SizeBytes, err)
	}
}

func TestMLXSpeechExecutionHostRejectsUnsupportedOptionsAndReferences(t *testing.T) {
	host, bundleDir := newTestMLXHost(t, "", "", "")
	base := MLXSpeechSynthesizeRequest{
		Text:              "Test prompt.",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors", "tokenizer.json", "tokenizer_config.json"},
	}

	ref := "UklGRg=="
	speed := 1.1
	rate := 24000
	cases := []struct {
		name   string
		mutate func(*MLXSpeechSynthesizeRequest)
	}{
		{name: "identity_audio", mutate: func(r *MLXSpeechSynthesizeRequest) { r.IdentityAudioBase64 = &ref }},
		{name: "performance_audio", mutate: func(r *MLXSpeechSynthesizeRequest) { r.PerformanceAudioBase64 = &ref }},
		{name: "performance_text", mutate: func(r *MLXSpeechSynthesizeRequest) { r.PerformanceText = &ref }},
		{name: "non_default_voice", mutate: func(r *MLXSpeechSynthesizeRequest) { r.Voice = "custom" }},
		{name: "non_wav_format", mutate: func(r *MLXSpeechSynthesizeRequest) { r.AudioFormat = "mp3" }},
		{name: "language", mutate: func(r *MLXSpeechSynthesizeRequest) { r.Language = "en" }},
		{name: "emotion", mutate: func(r *MLXSpeechSynthesizeRequest) { r.Emotion = "calm" }},
		{name: "speed", mutate: func(r *MLXSpeechSynthesizeRequest) { r.Speed = &speed }},
		{name: "sample_rate", mutate: func(r *MLXSpeechSynthesizeRequest) { r.SampleRateHz = &rate }},
		{name: "timing_mode", mutate: func(r *MLXSpeechSynthesizeRequest) { r.TimingMode = "word" }},
		{name: "extensions", mutate: func(r *MLXSpeechSynthesizeRequest) { r.Extensions = map[string]any{"x": 1} }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := base
			tc.mutate(&req)
			_, err := host.Synthesize(context.Background(), req, nil)
			if err == nil {
				t.Fatalf("expected %s to fail closed", tc.name)
			}
			if localexecution.FailureKindOf(err) != localexecution.FailureMediaOptionUnsupported {
				t.Fatalf("FailureKindOf(%v) = %q, want %q", err, localexecution.FailureKindOf(err), localexecution.FailureMediaOptionUnsupported)
			}
		})
	}
}

func TestMLXSpeechExecutionHostFailsClosedOnStdoutPollution(t *testing.T) {
	host, bundleDir := newTestMLXHost(t, "pollute_stdout", "", "")
	_, err := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "Hello",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if err == nil {
		t.Fatal("expected stdout protocol pollution to fail closed")
	}
	if localexecution.FailureKindOf(err) != localexecution.FailureProcessCrash {
		t.Fatalf("expected FailureProcessCrash, got %q (%v)", localexecution.FailureKindOf(err), err)
	}
}

func TestMLXSpeechExecutionHostCancellationKillsWorkerAndReleasesLease(t *testing.T) {
	signalFile := filepath.Join(t.TempDir(), "started")
	host, bundleDir := newTestMLXHost(t, "hang_until_killed", signalFile, "")

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := host.Synthesize(ctx, MLXSpeechSynthesizeRequest{
			Text:              "Cancel me",
			BundleDir:         bundleDir,
			VerifiedContentID: "sha256:model-v1",
			DeclaredFiles:     []string{"config.json", "model.safetensors"},
		}, nil)
		errCh <- err
	}()

	waitForFile(t, signalFile, 5*time.Second)
	cancel()

	err := <-errCh
	if err == nil {
		t.Fatal("expected canceled synthesis to return error")
	}
	var execErr *localexecution.ExecutionError
	if !errors.As(err, &execErr) || execErr.Kind != localexecution.FailureCanceled || !execErr.ProcessExitConfirmed {
		t.Fatalf("expected confirmed cancellation error, got %#v (%v)", execErr, err)
	}

	// Lease must now be free and a subsequent non-hanging run must succeed.
	t.Setenv(testMLXHelperModeEnv, "")
	res, err := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "After cancel",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if err != nil {
		t.Fatalf("subsequent synthesis after cancellation failed: %v", err)
	}
	defer func() { _ = os.Remove(res.StagingWAVPath) }()
	if res.SizeBytes != 52 {
		t.Fatalf("unexpected wav size after recovery: %d", res.SizeBytes)
	}
}

func TestMLXSpeechExecutionHostQueuedCancellationPreservesActiveJob(t *testing.T) {
	signalFile := filepath.Join(t.TempDir(), "active-started")
	host, bundleDir := newTestMLXHost(t, "slow_then_succeed", signalFile, "")
	req := MLXSpeechSynthesizeRequest{
		Text:              "First active job",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}

	activeDone := make(chan localexecution.SpeechSynthesisResult, 1)
	activeErr := make(chan error, 1)
	go func() {
		res, err := host.Synthesize(context.Background(), req, nil)
		activeDone <- res
		activeErr <- err
	}()

	waitForFile(t, signalFile, 5*time.Second)

	queuedCtx, cancelQueued := context.WithCancel(context.Background())
	queuedErrCh := make(chan error, 1)
	go func() {
		_, err := host.Synthesize(queuedCtx, req, nil)
		queuedErrCh <- err
	}()

	time.Sleep(40 * time.Millisecond)
	cancelQueued()

	queuedErr := <-queuedErrCh
	if localexecution.FailureKindOf(queuedErr) != localexecution.FailureCanceled {
		t.Fatalf("expected queued job to fail with FailureCanceled, got %v", queuedErr)
	}

	if err := <-activeErr; err != nil {
		t.Fatalf("active job was disturbed by queued cancellation: %v", err)
	}
	res := <-activeDone
	defer func() { _ = os.Remove(res.StagingWAVPath) }()
	if res.SizeBytes != 52 {
		t.Fatalf("unexpected active job WAV size: %d", res.SizeBytes)
	}
}

func TestMLXSpeechExecutionHostCanonicalizesSymlinkedAncestorWorkRoot(t *testing.T) {
	t.Setenv("HF_TOKEN", "should-be-stripped")
	t.Setenv(testMLXHelperEnv, "1")
	t.Setenv(testMLXHelperModeEnv, "")
	t.Setenv(testMLXHelperSignalFileEnv, "")
	t.Setenv(testMLXHelperPIDLogEnv, "")

	root := t.TempDir()
	realParent := filepath.Join(root, "private-var")
	realWork := filepath.Join(realParent, "work")
	if err := os.MkdirAll(realWork, 0o755); err != nil {
		t.Fatalf("mkdir realWork: %v", err)
	}
	linkParent := filepath.Join(root, "var-link")
	createTestDirLink(t, realParent, linkParent)

	// Leaf workRoot itself as a symlink must be rejected fail-closed.
	leafLink := filepath.Join(root, "work-leaf-link")
	createTestDirLink(t, realWork, leafLink)
	runnerStub := filepath.Join(root, MLXRunnerExecutableName)
	metallibStub := filepath.Join(root, MLXMetallibFilename)
	bundleDir := filepath.Join(root, "bundle")
	if err := os.MkdirAll(bundleDir, 0o755); err != nil {
		t.Fatalf("mkdir bundle: %v", err)
	}
	if err := os.WriteFile(runnerStub, []byte("stub-runner"), 0o755); err != nil {
		t.Fatalf("write runner: %v", err)
	}
	if err := os.WriteFile(metallibStub, []byte("stub-metallib"), 0o644); err != nil {
		t.Fatalf("write metallib: %v", err)
	}

	if _, err := newMLXSpeechExecutionHost(MLXSpeechHostConfig{
		TrustConfig: MLXBundleTrustConfig{DevRunnerPath: runnerStub, DevMetallibPath: metallibStub},
		WorkRoot:    leafLink,
	}, nil); err == nil {
		t.Fatal("expected symlink leaf workRoot to be rejected")
	}

	// Non-symlink leaf under a symlinked ancestor (like macOS /var -> /private/var)
	// must canonicalize cleanly and match Swift realpath() audio_path responses.
	aliasedWork := filepath.Join(linkParent, "work")
	host, err := newMLXSpeechExecutionHost(MLXSpeechHostConfig{
		TrustConfig: MLXBundleTrustConfig{DevRunnerPath: runnerStub, DevMetallibPath: metallibStub},
		WorkRoot:    aliasedWork,
		Timeout:     10 * time.Second,
	}, func(_ MLXResolvedBundle, _ string) *exec.Cmd {
		return exec.Command(os.Args[0], "-test.run=^TestMLXRunnerHelperProcess$")
	})
	if err != nil {
		t.Fatalf("newMLXSpeechExecutionHost(symlinked ancestor) failed: %v", err)
	}
	t.Cleanup(func() { _ = host.Stop() })

	expectedCanonicalWork, err := filepath.EvalSymlinks(realWork)
	if err != nil {
		t.Fatalf("EvalSymlinks(realWork): %v", err)
	}
	if host.workRoot != filepath.Clean(expectedCanonicalWork) {
		t.Fatalf("host.workRoot = %q, want canonical %q", host.workRoot, filepath.Clean(expectedCanonicalWork))
	}

	res, err := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "Ancestor symlink canonicalization check.",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if err != nil {
		t.Fatalf("Synthesize under symlinked ancestor work root failed: %v", err)
	}
	defer func() { _ = os.Remove(res.StagingWAVPath) }()
	if filepath.Dir(res.StagingWAVPath) != filepath.Clean(expectedCanonicalWork) {
		t.Fatalf("StagingWAVPath = %q, want under %q", res.StagingWAVPath, expectedCanonicalWork)
	}
}

func TestMLXSpeechExecutionHostConcurrentStopDoesNotRace(t *testing.T) {
	signalFile := filepath.Join(t.TempDir(), "stop-race-started")
	host, bundleDir := newTestMLXHost(t, "hang_until_killed", signalFile, "")

	synthErrCh := make(chan error, 1)
	go func() {
		_, err := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
			Text:              "Active synthesis during concurrent Stop",
			BundleDir:         bundleDir,
			VerifiedContentID: "sha256:model-v1",
			DeclaredFiles:     []string{"config.json", "model.safetensors"},
		}, nil)
		synthErrCh <- err
	}()

	waitForFile(t, signalFile, 5*time.Second)

	stopErrCh := make(chan error, 2)
	for range 2 {
		go func() {
			stopErrCh <- host.Stop()
		}()
	}

	for range 2 {
		if err := <-stopErrCh; err != nil {
			t.Fatalf("concurrent Stop() returned error: %v", err)
		}
	}
	synthErr := <-synthErrCh
	if synthErr == nil {
		t.Fatal("expected synthesis interrupted by Stop() to fail")
	}

	// Host must refuse new work after Stop().
	_, afterErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{Text: "next", BundleDir: bundleDir, VerifiedContentID: "sha256:model-v1", DeclaredFiles: []string{"config.json", "model.safetensors"}}, nil)
	if localexecution.FailureKindOf(afterErr) != localexecution.FailureCanceled {
		t.Fatalf("expected FailureCanceled after Stop(), got %v", afterErr)
	}
}

func TestMLXSpeechExecutionHostWaitDoneExitOwnershipGate(t *testing.T) {
	signalFile := filepath.Join(t.TempDir(), "poison-started")
	spawnLog := filepath.Join(t.TempDir(), "spawns.log")
	host, bundleDir := newTestMLXHost(t, "hang_until_killed", signalFile, spawnLog)
	host.terminateTimeout = 40 * time.Millisecond
	host.forceWaitTimeout = 40 * time.Millisecond

	// State 1: Process already exited (proc.exited closed) -> retainRetiringProcess returns false
	// so terminateProcess falls through cleanly to lifecycle/owner cleanup and next call respawns immediately.
	alreadyExited := make(chan struct{})
	close(alreadyExited)
	exitedLifecycle := testExitedSupervisorProcessLifecycle()
	if host.retainRetiringProcess(&mlxRunnerProcess{exited: alreadyExited, lifecycle: exitedLifecycle}) {
		t.Fatal("State 1: retainRetiringProcess must return false for already-exited proc")
	}
	host.procMu.Lock()
	host.proc = &mlxRunnerProcess{exited: alreadyExited, lifecycle: exitedLifecycle}
	host.procMu.Unlock()
	if err := host.stopResidentWorker(); err != nil {
		t.Fatalf("State 1 stopResidentWorker on already-exited proc: %v", err)
	}

	var leakedProc atomic.Pointer[mlxRunnerProcess]
	host.processKiller = func(proc *mlxRunnerProcess) {
		leakedProc.Store(proc)
		// Intentionally do not kill proc yet to simulate a stuck child still alive after SIGKILL timeout.
	}
	t.Cleanup(func() {
		if proc := leakedProc.Load(); proc != nil && proc.cmd != nil && proc.cmd.Process != nil {
			defaultMLXProcessKiller(proc)
			_ = waitMLXProcessExit(proc.exited, 3*time.Second)
		}
	})

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := host.Synthesize(ctx, MLXSpeechSynthesizeRequest{
			Text:              "Trigger failed stop recovery",
			BundleDir:         bundleDir,
			VerifiedContentID: "sha256:model-v1",
			DeclaredFiles:     []string{"config.json", "model.safetensors"},
		}, nil)
		errCh <- err
	}()

	waitForFile(t, signalFile, 5*time.Second)
	cancel()

	err := <-errCh
	if err == nil {
		t.Fatal("expected failed-stop cancellation to return error")
	}
	var execErr *localexecution.ExecutionError
	if !errors.As(err, &execErr) || execErr.Kind != localexecution.FailureProcessCrash || execErr.ProcessExitConfirmed {
		t.Fatalf("expected unconfirmed FailureProcessCrash on failed stop, got %#v (%v)", execErr, err)
	}
	if proc := leakedProc.Load(); proc == nil || proc.stdoutCloser == nil {
		t.Fatal("expected retiring MLX runner to retain stdoutCloser")
	} else if _, readErr := proc.stdout.ReadByte(); readErr == nil {
		t.Fatal("expected retiring MLX runner stdout pipe to be closed to unblock reader goroutine")
	}

	// State 2: Process still alive (exited channel still open) -> next call MUST
	// return a retryable error WITHOUT spawning a duplicate child process!
	t.Setenv(testMLXHelperModeEnv, "normal")
	_, blockedErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "blocked while retiring",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if localexecution.FailureKindOf(blockedErr) != localexecution.FailureProcessCrash {
		t.Fatalf("State 2 (still alive): got kind=%q err=%v, want retryable process_crash", localexecution.FailureKindOf(blockedErr), blockedErr)
	}
	if spawns := len(readNonEmptyLines(t, spawnLog)); spawns != 1 {
		t.Fatalf("State 2 (still alive): spawn count=%d, want 1 (must not double-spawn)", spawns)
	}

	// State 3: Retiring process exits later -> gate clears automatically and
	// next synthesis spawns a fresh worker and succeeds cleanly.
	host.processKiller = defaultMLXProcessKiller
	if proc := leakedProc.Load(); proc != nil {
		defaultMLXProcessKiller(proc)
		if !waitMLXProcessExit(proc.exited, 5*time.Second) {
			t.Fatal("leaked MLX helper process did not exit after kill")
		}
	}
	if !waitForCondition(5*time.Second, func() bool {
		host.procMu.Lock()
		defer host.procMu.Unlock()
		return host.retiring == nil
	}) {
		t.Fatal("MLX runner remained owned after its process tree exited")
	}
	res, nextErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{Text: "recovered", BundleDir: bundleDir, VerifiedContentID: "sha256:model-v1", DeclaredFiles: []string{"config.json", "model.safetensors"}}, nil)
	if nextErr != nil {
		t.Fatalf("State 3 (exited later): expected host to recover on next synthesis, got %v", nextErr)
	}
	if res.SizeBytes <= 0 || res.StagingWAVPath == "" {
		t.Fatalf("State 3: expected valid WAV result after recovery, got %+v", res)
	}
	if spawns := len(readNonEmptyLines(t, spawnLog)); spawns != 2 {
		t.Fatalf("State 3: spawn count=%d, want 2", spawns)
	}
	_ = os.Remove(res.StagingWAVPath)
}

func TestMLXSpeechExecutionHostRetainsProcessUntilTreeExitConfirmed(t *testing.T) {
	signalFile := filepath.Join(t.TempDir(), "tree-exit-started")
	spawnLog := filepath.Join(t.TempDir(), "spawns.log")
	host, bundleDir := newTestMLXHost(t, "hang_until_killed", signalFile, spawnLog)
	host.terminateTimeout = 200 * time.Millisecond
	host.forceWaitTimeout = 200 * time.Millisecond
	host.treeExitTimeout = 60 * time.Millisecond

	var descendantsExited atomic.Bool
	var lifecycleReleased atomic.Int32
	var ownerReleased atomic.Int32
	host.treeExitedCheck = func(_ *supervisorProcessLifecycle) (bool, error) {
		return descendantsExited.Load(), nil
	}
	host.treeSignal = func(_ *supervisorProcessLifecycle, _ syscall.Signal) error {
		return nil
	}
	host.treeRelease = func(lifecycle *supervisorProcessLifecycle) error {
		lifecycleReleased.Add(1)
		return releaseSupervisorProcessLifecycle(lifecycle)
	}
	host.onOwnerRelease = func(_ *mlxRunnerProcess) {
		ownerReleased.Add(1)
	}

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := host.Synthesize(ctx, MLXSpeechSynthesizeRequest{
			Text:              "Trigger tree exit timeout",
			BundleDir:         bundleDir,
			VerifiedContentID: "sha256:model-v1",
			DeclaredFiles:     []string{"config.json", "model.safetensors"},
		}, nil)
		errCh <- err
	}()

	waitForFile(t, signalFile, 5*time.Second)
	cancel()

	err := <-errCh
	if err == nil || !strings.Contains(err.Error(), "confirm MLX runner process-tree exit") {
		t.Fatalf("expected process-tree exit timeout error, got %v", err)
	}
	if lifecycleReleased.Load() != 0 {
		t.Fatalf("lifecycle was prematurely released before descendants exited: count=%d", lifecycleReleased.Load())
	}
	if ownerReleased.Load() != 0 {
		t.Fatalf("ownerRelease was prematurely called before descendants exited: count=%d", ownerReleased.Load())
	}

	// Next request must be blocked without spawning a second worker while descendants are still alive.
	t.Setenv(testMLXHelperModeEnv, "normal")
	_, blockedErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "blocked while descendants remain",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if localexecution.FailureKindOf(blockedErr) != localexecution.FailureProcessCrash {
		t.Fatalf("expected retryable FailureProcessCrash while descendants live, got %v", blockedErr)
	}
	if spawns := len(readNonEmptyLines(t, spawnLog)); spawns != 1 {
		t.Fatalf("spawn count while descendants live = %d, want 1", spawns)
	}

	// Once OS confirms zero active descendants, resources release and next request recovers cleanly.
	descendantsExited.Store(true)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && (lifecycleReleased.Load() == 0 || ownerReleased.Load() == 0) {
		time.Sleep(15 * time.Millisecond)
	}
	if lifecycleReleased.Load() != 1 || ownerReleased.Load() != 1 {
		t.Fatalf("expected lifecycle/owner release after tree exit, got lifecycle=%d owner=%d", lifecycleReleased.Load(), ownerReleased.Load())
	}

	res, nextErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "recovered after tree exit",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if nextErr != nil {
		t.Fatalf("expected clean recovery after descendants exited, got %v", nextErr)
	}
	if spawns := len(readNonEmptyLines(t, spawnLog)); spawns != 2 {
		t.Fatalf("spawn count after recovery = %d, want 2", spawns)
	}
	_ = os.Remove(res.StagingWAVPath)
}

func TestMLXSpeechExecutionHostRetainsProcessAcrossOSQueryErrorUntilConfirmedExit(t *testing.T) {
	signalFile := filepath.Join(t.TempDir(), "query-err-started")
	spawnLog := filepath.Join(t.TempDir(), "spawns.log")
	host, bundleDir := newTestMLXHost(t, "hang_until_killed", signalFile, spawnLog)
	host.terminateTimeout = 200 * time.Millisecond
	host.forceWaitTimeout = 200 * time.Millisecond
	host.treeExitTimeout = 60 * time.Millisecond

	// State machine: 0 = running, 1 = OS query error, 2 = confirmed exited.
	var state atomic.Int32
	var queryErrorsSeen atomic.Int32
	var lifecycleReleased atomic.Int32
	var ownerReleased atomic.Int32
	host.treeExitedCheck = func(_ *supervisorProcessLifecycle) (bool, error) {
		switch state.Load() {
		case 0:
			return false, nil
		case 1:
			queryErrorsSeen.Add(1)
			return false, errors.New("simulated OS job object query error")
		default:
			return true, nil
		}
	}
	host.treeSignal = func(_ *supervisorProcessLifecycle, _ syscall.Signal) error {
		return nil
	}
	host.treeRelease = func(lifecycle *supervisorProcessLifecycle) error {
		lifecycleReleased.Add(1)
		return releaseSupervisorProcessLifecycle(lifecycle)
	}
	host.onOwnerRelease = func(_ *mlxRunnerProcess) {
		ownerReleased.Add(1)
	}

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		_, err := host.Synthesize(ctx, MLXSpeechSynthesizeRequest{
			Text:              "Trigger OS query error retention",
			BundleDir:         bundleDir,
			VerifiedContentID: "sha256:model-v1",
			DeclaredFiles:     []string{"config.json", "model.safetensors"},
		}, nil)
		errCh <- err
	}()

	waitForFile(t, signalFile, 5*time.Second)
	// Transition to OS query error before cancellation hits the timeout / reaper.
	state.Store(1)
	cancel()

	err := <-errCh
	if err == nil || !strings.Contains(err.Error(), "confirm MLX runner process-tree exit") {
		t.Fatalf("expected process-tree exit error during OS query error, got %v", err)
	}

	// Wait until the background reaper has observed multiple OS query errors.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && queryErrorsSeen.Load() < 3 {
		time.Sleep(15 * time.Millisecond)
	}
	if queryErrorsSeen.Load() < 3 {
		t.Fatalf("expected reaper to keep polling across OS query errors, saw %d", queryErrorsSeen.Load())
	}
	// Ownership and lifecycle MUST remain retained across OS query errors.
	if lifecycleReleased.Load() != 0 || ownerReleased.Load() != 0 {
		t.Fatalf("reaper prematurely released resources on OS query error: lifecycle=%d owner=%d", lifecycleReleased.Load(), ownerReleased.Load())
	}
	t.Setenv(testMLXHelperModeEnv, "normal")
	if _, blockedErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "must stay blocked during query error",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil); localexecution.FailureKindOf(blockedErr) != localexecution.FailureProcessCrash {
		t.Fatalf("expected blocked FailureProcessCrash while OS query error persists, got %v", blockedErr)
	}
	if spawns := len(readNonEmptyLines(t, spawnLog)); spawns != 1 {
		t.Fatalf("spawn count during OS query error = %d, want 1", spawns)
	}

	// Confirm exit: resources release and next synthesis recovers cleanly.
	state.Store(2)
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && (lifecycleReleased.Load() == 0 || ownerReleased.Load() == 0) {
		time.Sleep(15 * time.Millisecond)
	}
	if lifecycleReleased.Load() != 1 || ownerReleased.Load() != 1 {
		t.Fatalf("expected release after confirmed exit, got lifecycle=%d owner=%d", lifecycleReleased.Load(), ownerReleased.Load())
	}
	res, nextErr := host.Synthesize(context.Background(), MLXSpeechSynthesizeRequest{
		Text:              "recovered after query error cleared",
		BundleDir:         bundleDir,
		VerifiedContentID: "sha256:model-v1",
		DeclaredFiles:     []string{"config.json", "model.safetensors"},
	}, nil)
	if nextErr != nil {
		t.Fatalf("expected clean recovery after confirmed exit, got %v", nextErr)
	}
	if spawns := len(readNonEmptyLines(t, spawnLog)); spawns != 2 {
		t.Fatalf("spawn count after recovery = %d, want 2", spawns)
	}
	_ = os.Remove(res.StagingWAVPath)
}

func TestMLXSpeechExecutionHostReleasesResourcesWhenTreeExitsRightAfterTimeout(t *testing.T) {
	host, _ := newTestMLXHost(t, "", "", "")
	host.treeExitTimeout = 30 * time.Millisecond

	var checks atomic.Int32
	var lifecycleReleased atomic.Int32
	var ownerReleased atomic.Int32
	// Simulate waitProcessTreeExitBounded timing out while signalLifecycle runs
	// on the timeout branch, then the tree confirming exited right as
	// retainRetiringProcess checks it.
	var timedOut atomic.Bool
	host.treeExitedCheck = func(_ *supervisorProcessLifecycle) (bool, error) {
		checks.Add(1)
		return timedOut.Load(), nil
	}
	host.treeSignal = func(_ *supervisorProcessLifecycle, _ syscall.Signal) error {
		// Second SIGKILL in waitProcessTreeExitBounded happens right before returning timeout.
		if checks.Load() >= 2 {
			timedOut.Store(true)
		}
		return nil
	}
	host.treeRelease = func(lifecycle *supervisorProcessLifecycle) error {
		lifecycleReleased.Add(1)
		return releaseSupervisorProcessLifecycle(lifecycle)
	}
	host.onOwnerRelease = func(_ *mlxRunnerProcess) {
		ownerReleased.Add(1)
	}

	alreadyExited := make(chan struct{})
	close(alreadyExited)
	proc := &mlxRunnerProcess{exited: alreadyExited, lifecycle: testExitedSupervisorProcessLifecycle()}
	if err := host.terminateProcess(proc, false); err != nil {
		t.Fatalf("terminateProcess when tree exited right after timeout returned error: %v", err)
	}
	if lifecycleReleased.Load() != 1 || ownerReleased.Load() != 1 {
		t.Fatalf("cleanup skipped when tree exited right after timeout: lifecycle=%d owner=%d", lifecycleReleased.Load(), ownerReleased.Load())
	}
}

func createTestDirLink(t *testing.T, target, linkPath string) {
	t.Helper()
	if err := os.Symlink(target, linkPath); err == nil {
		return
	}
	// Windows without Developer Mode may disallow os.Symlink; directory junctions
	// report ModeSymlink on Lstat and resolve through filepath.EvalSymlinks.
	cmd := exec.Command("cmd", "/c", "mklink", "/J", linkPath, target)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("create directory link %s -> %s: %v (%s)", linkPath, target, err, strings.TrimSpace(string(out)))
	}
}

func waitForFile(t *testing.T, path string, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", path)
}

func readNonEmptyLines(t *testing.T, path string) []string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var out []string
	for _, line := range strings.Split(string(raw), "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
