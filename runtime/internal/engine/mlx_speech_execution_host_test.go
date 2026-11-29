package engine

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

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
			emitHelperJSON(map[string]any{
				"ok":                  true,
				"request_id":          reqID,
				"protocol":            MLXRunnerProtocolVersion,
				"audio_path":          outPath,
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

func TestMLXSpeechExecutionHostPreflightSynthesizeAndResidency(t *testing.T) {
	pidLog := filepath.Join(t.TempDir(), "pids.txt")
	host, bundleDir := newTestMLXHost(t, "", "", pidLog)

	preflight, err := host.Preflight(context.Background())
	if err != nil {
		t.Fatalf("Preflight failed: %v", err)
	}
	if preflight.DriverFamily != "voxcpm" || preflight.DriverBackend != "mlx-swift" || preflight.MetalArchitecture != "applegpu_g16g" {
		t.Fatalf("unexpected preflight result: %+v", preflight)
	}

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

func TestMLXSpeechExecutionHostPreflightRejectsContractMismatch(t *testing.T) {
	host, _ := newTestMLXHost(t, "bad_preflight", "", "")
	_, err := host.Preflight(context.Background())
	if err == nil {
		t.Fatal("expected bad preflight contract to fail closed")
	}
	if localexecution.FailureKindOf(err) != localexecution.FailureLoad {
		t.Fatalf("expected FailureLoad, got %q (%v)", localexecution.FailureKindOf(err), err)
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
