package ortworker

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

const testWinORTDLLSHA256 = "aa7737cc5c987286f09f6f12304fa786ea697b11b4ca7ab59a027ff4ce343a9c" // pragma: allowlist secret -- public ORT 1.31.0 win_amd64 DLL checksum

func requireORTLiveFixtureEnv(t *testing.T, envKey string) string {
	t.Helper()
	p := strings.TrimSpace(os.Getenv(envKey))
	if p == "" {
		t.Skipf("live fixture env %s is unset", envKey)
	}
	if _, err := os.Stat(p); err != nil {
		t.Skipf("live fixture %s unavailable at %s: %v", envKey, p, err)
	}
	return p
}

func TestORTWorkerSubprocessHelper(t *testing.T) {
	if os.Getenv("NIMI_TEST_ORT_WORKER_HELPER") != "1" {
		return
	}
	var libPath, expectedSHA string
	for i := 0; i < len(os.Args); i++ {
		if os.Args[i] == "--library" && i+1 < len(os.Args) {
			libPath = os.Args[i+1]
		}
		if os.Args[i] == "--expected-library-sha256" && i+1 < len(os.Args) {
			expectedSHA = os.Args[i+1]
		}
	}
	protoOut := os.Stdout
	os.Stdout = os.Stderr
	if err := RunServer(context.Background(), ServerConfig{
		LibraryPath:           libPath,
		ExpectedLibrarySHA256: expectedSHA,
	}, os.Stdin, protoOut, os.Stderr); err != nil {
		_, _ = io.WriteString(os.Stderr, err.Error()+"\n")
		os.Exit(1)
	}
	os.Exit(0)
}

func TestFramedProtocolRoundTripAndScalarTensor(t *testing.T) {
	f32, err := Float32Tensor("x", []int64{1, 3}, []float32{0.25, -0.5, 1.0})
	if err != nil {
		t.Fatalf("Float32Tensor: %v", err)
	}
	sr, err := Int64Tensor("sr", []int64{}, []int64{16000})
	if err != nil {
		t.Fatalf("Int64Tensor scalar: %v", err)
	}
	metas, err := tensorMetasFromValues([]TensorValue{f32, sr})
	if err != nil {
		t.Fatalf("tensorMetasFromValues: %v", err)
	}
	var buf bytes.Buffer
	req := wireRequest{Op: opRun, Inputs: metas, OutputNames: []string{"y"}}
	if err := writeFramedMessage(&buf, req, []TensorValue{f32, sr}); err != nil {
		t.Fatalf("writeFramedMessage: %v", err)
	}

	var decodedReq wireRequest
	decodedTensors, err := readFramedMessage(&buf, &decodedReq, func() []wireTensorMeta { return decodedReq.Inputs })
	if err != nil {
		t.Fatalf("readFramedMessage: %v", err)
	}
	if decodedReq.Op != opRun || len(decodedTensors) != 2 {
		t.Fatalf("unexpected decoded request: %+v tensors=%d", decodedReq, len(decodedTensors))
	}
	gotF32, err := decodedTensors[0].Float32Data()
	if err != nil || len(gotF32) != 3 || gotF32[0] != 0.25 || gotF32[1] != -0.5 || gotF32[2] != 1.0 {
		t.Fatalf("decoded float32 mismatch: %v %v", gotF32, err)
	}
	gotSR, err := decodedTensors[1].Int64Data()
	if err != nil || len(decodedTensors[1].Shape) != 0 || len(gotSR) != 1 || gotSR[0] != 16000 {
		t.Fatalf("decoded scalar int64 mismatch: shape=%v data=%v err=%v", decodedTensors[1].Shape, gotSR, err)
	}
}

func TestFramedProtocolRejectsOversizedAndMismatchedLength(t *testing.T) {
	var buf bytes.Buffer
	// Header claiming wrong byte length for float32 [1, 4] (says 8 instead of 16).
	badReq := wireRequest{
		Op: opRun,
		Inputs: []wireTensorMeta{{
			Name: "x", DType: DTypeFloat32, Shape: []int64{1, 4}, ByteLength: 8,
		}},
	}
	if err := writeFramedMessage(&buf, badReq, nil); err != nil {
		t.Fatalf("writeFramedMessage: %v", err)
	}
	var out wireRequest
	if _, err := readFramedMessage(&buf, &out, func() []wireTensorMeta { return out.Inputs }); err == nil {
		t.Fatal("expected byte length mismatch error")
	}
}

func TestValidateManagedLibraryPathRejectsAmbientAndWrongBase(t *testing.T) {
	if _, err := validateManagedLibraryPath("onnxruntime.dll", "onnxruntime.dll"); err == nil {
		t.Fatal("relative ambient DLL name was accepted")
	}
	dir := t.TempDir()
	wrong := filepath.Join(dir, "other.dll")
	if err := os.WriteFile(wrong, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := validateManagedLibraryPath(wrong, "onnxruntime.dll"); err == nil {
		t.Fatal("wrong library basename was accepted")
	}
}

func extractTestWinORTDLL(t *testing.T) string {
	t.Helper()
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("Windows amd64 live ORT DLL test")
	}
	wheelPath := requireORTLiveFixtureEnv(t, "NIMI_LIVE_ORT_WHEEL_PATH")
	zr, err := zip.OpenReader(wheelPath)
	if err != nil {
		t.Fatalf("open wheel: %v", err)
	}
	defer func() { _ = zr.Close() }()

	dir := t.TempDir()
	dllPath := filepath.Join(dir, "onnxruntime.dll")
	for _, f := range zr.File {
		if f.Name != "onnxruntime/capi/onnxruntime.dll" {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open wheel entry: %v", err)
		}
		out, err := os.OpenFile(dllPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err != nil {
			_ = rc.Close()
			t.Fatalf("create extracted dll: %v", err)
		}
		h := sha256.New()
		_, copyErr := io.Copy(io.MultiWriter(out, h), rc)
		closeOut := out.Close()
		closeRC := rc.Close()
		if copyErr != nil || closeOut != nil || closeRC != nil {
			t.Fatalf("extract dll failed: copy=%v out=%v rc=%v", copyErr, closeOut, closeRC)
		}
		got := hex.EncodeToString(h.Sum(nil))
		if got != testWinORTDLLSHA256 {
			t.Fatalf("extracted onnxruntime.dll sha256=%s want=%s", got, testWinORTDLLSHA256)
		}
		return dllPath
	}
	t.Fatal("onnxruntime/capi/onnxruntime.dll not found in wheel")
	return ""
}

func TestLiveORTDLLBasicPitchChinesePathAndSileroVADReuse(t *testing.T) {
	dllPath := extractTestWinORTDLL(t)
	basicPitchONNXPath := requireORTLiveFixtureEnv(t, "NIMI_LIVE_BASIC_PITCH_MODEL")
	sileroVADONNXPath := requireORTLiveFixtureEnv(t, "NIMI_LIVE_SILERO_VAD_MODEL")

	// Copy Basic Pitch model to a Chinese non-ASCII path to verify UTF-16 CreateSession on Windows.
	chineseDir := filepath.Join(t.TempDir(), "中文模型目录", "音高测试")
	if err := os.MkdirAll(chineseDir, 0o755); err != nil {
		t.Fatal(err)
	}
	chineseModelPath := filepath.Join(chineseDir, "基本音高_模型.onnx")
	rawModel, err := os.ReadFile(basicPitchONNXPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(chineseModelPath, rawModel, 0o644); err != nil {
		t.Fatal(err)
	}

	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	// Spawn a single isolated ORT worker subprocess and prove model-agnostic reuse
	// across Basic Pitch (ASCII + Chinese path) and Silero VAD (float32 + int64 0-D scalar).
	client, err := StartClient(ctx, ClientConfig{
		ExecutablePath:        testExe,
		ExtraArgsPrefix:       []string{"-test.run=^TestORTWorkerSubprocessHelper$", "--"},
		LibraryPath:           dllPath,
		ExpectedLibrarySHA256: testWinORTDLLSHA256,
		Env:                   append(os.Environ(), "NIMI_TEST_ORT_WORKER_HELPER=1"),
	})
	if err != nil {
		t.Fatalf("StartClient: %v", err)
	}
	defer func() { _ = client.Close() }()

	probe, err := client.Probe(ctx)
	if err != nil {
		t.Fatalf("Probe: %v", err)
	}
	if probe.ORTVersion != ExpectedORTVersion || probe.APIVersion != ORTAPIVersion {
		t.Fatalf("unexpected ORT probe: %+v", probe)
	}
	hasCPU := false
	for _, p := range probe.Providers {
		if p == "CPUExecutionProvider" {
			hasCPU = true
		}
	}
	if !hasCPU {
		t.Fatalf("CPUExecutionProvider missing from providers: %v", probe.Providers)
	}

	// 1. Load Basic Pitch from Chinese/non-ASCII path.
	bpLoad, err := client.Load(ctx, LoadRequest{
		ModelPath:      chineseModelPath,
		IntraOpThreads: 2,
		InterOpThreads: 1,
	})
	if err != nil {
		t.Fatalf("Load Basic Pitch (Chinese path): %v", err)
	}
	if bpLoad.Reused {
		t.Fatal("first load should not report reused=true")
	}
	if len(bpLoad.Inputs) != 1 || bpLoad.Inputs[0].Name != "serving_default_input_2:0" || len(bpLoad.Outputs) != 3 {
		t.Fatalf("unexpected Basic Pitch IO signature: in=%+v out=%+v", bpLoad.Inputs, bpLoad.Outputs)
	}

	// Re-loading identical model/threads must reuse the resident session.
	bpReload, err := client.Load(ctx, LoadRequest{
		ModelPath:      chineseModelPath,
		IntraOpThreads: 2,
		InterOpThreads: 1,
	})
	if err != nil || !bpReload.Reused {
		t.Fatalf("expected resident session reuse: reused=%v err=%v", bpReload.Reused, err)
	}

	// Run Basic Pitch with a deterministic 440 Hz A4 sine wave window [1, 43844, 1].
	samples := make([]float32, 43844)
	for i := range samples {
		samples[i] = float32(0.5 * math.Sin(2*math.Pi*440.0*float64(i)/22050.0))
	}
	bpInput, err := Float32Tensor("serving_default_input_2:0", []int64{1, 43844, 1}, samples)
	if err != nil {
		t.Fatal(err)
	}
	bpOutNames := []string{"StatefulPartitionedCall:1", "StatefulPartitionedCall:2", "StatefulPartitionedCall:0"}
	bpRun, err := client.Run(ctx, RunRequest{Inputs: []TensorValue{bpInput}, OutputNames: bpOutNames})
	if err != nil {
		t.Fatalf("Run Basic Pitch: %v", err)
	}
	if len(bpRun.Outputs) != 3 {
		t.Fatalf("Basic Pitch output count = %d, want 3", len(bpRun.Outputs))
	}
	wantWidths := []int64{88, 88, 264}
	for i, out := range bpRun.Outputs {
		if out.Name != bpOutNames[i] || out.DType != DTypeFloat32 || len(out.Shape) != 3 || out.Shape[0] != 1 || out.Shape[1] != 172 || out.Shape[2] != wantWidths[i] {
			t.Fatalf("Basic Pitch output[%d] shape/meta mismatch: %+v", i, out)
		}
		vals, err := out.Float32Data()
		if err != nil {
			t.Fatal(err)
		}
		maxVal := float32(-1)
		for _, v := range vals {
			if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0 || v > 1 {
				t.Fatalf("Basic Pitch output[%d] contains out-of-range/non-finite value %v", i, v)
			}
			if v > maxVal {
				maxVal = v
			}
		}
		if i == 0 && maxVal < 0.5 {
			t.Fatalf("Basic Pitch note activation for 440 Hz sine wave unexpectedly low: max=%v", maxVal)
		}
	}

	// 2. Load Silero VAD on the EXACT SAME ORT worker process to prove model-agnostic reuse!
	vadLoad, err := client.Load(ctx, LoadRequest{
		ModelPath:      sileroVADONNXPath,
		IntraOpThreads: 1,
		InterOpThreads: 1,
	})
	if err != nil {
		t.Fatalf("Load Silero VAD on same ORT worker: %v", err)
	}
	if vadLoad.Reused {
		t.Fatal("switching to Silero VAD must not report reused=true")
	}
	vadPCM := make([]float32, 512)
	for i := range vadPCM {
		vadPCM[i] = float32(0.1 * math.Sin(2*math.Pi*300.0*float64(i)/16000.0))
	}
	vadInput, err := Float32Tensor("input", []int64{1, 512}, vadPCM)
	if err != nil {
		t.Fatal(err)
	}
	vadState, err := Float32Tensor("state", []int64{2, 1, 128}, make([]float32, 2*1*128))
	if err != nil {
		t.Fatal(err)
	}
	vadSR, err := Int64Tensor("sr", []int64{}, []int64{16000})
	if err != nil {
		t.Fatal(err)
	}
	vadRun, err := client.Run(ctx, RunRequest{
		Inputs:      []TensorValue{vadInput, vadState, vadSR},
		OutputNames: []string{"output", "stateN"},
	})
	if err != nil {
		t.Fatalf("Run Silero VAD on same ORT worker: %v", err)
	}
	if len(vadRun.Outputs) != 2 {
		t.Fatalf("Silero VAD output count = %d, want 2", len(vadRun.Outputs))
	}
	prob, err := vadRun.Outputs[0].Float32Data()
	if err != nil || len(prob) != 1 || math.IsNaN(float64(prob[0])) || prob[0] < 0 || prob[0] > 1 {
		t.Fatalf("invalid Silero VAD probability output: %v %v", prob, err)
	}
	stateN, err := vadRun.Outputs[1].Float32Data()
	if err != nil || len(stateN) != 2*1*128 {
		t.Fatalf("invalid Silero VAD stateN output: len=%d err=%v", len(stateN), err)
	}

	// Verify graceful shutdown.
	if err := client.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if !client.Poisoned() {
		t.Fatal("closed client must report Poisoned()=true")
	}
}

func TestORTWorkerInFlightCancelSubprocessHelper(t *testing.T) {
	if os.Getenv("NIMI_TEST_ORT_WORKER_STALL_HELPER") != "1" {
		return
	}
	protoOut := os.Stdout
	os.Stdout = os.Stderr
	reader := bufio.NewReader(os.Stdin)
	writer := bufio.NewWriter(protoOut)
	for {
		var req wireRequest
		_, err := readFramedMessage(reader, &req, func() []wireTensorMeta { return req.Inputs })
		if err != nil {
			os.Exit(0)
		}
		switch req.Op {
		case opProbe:
			if os.Getenv("NIMI_TEST_ORT_WORKER_STALL_PROBE") == "1" {
				time.Sleep(30 * time.Second)
				os.Exit(0)
			}
			_ = writeServerResponse(writer, wireResponse{
				OK: true,
				Probe: &ProbeResult{
					ORTVersion: ExpectedORTVersion,
					APIVersion: ORTAPIVersion,
					Providers:  []string{"CPUExecutionProvider"},
				},
			}, nil)
		case opRun:
			// Deliberately stall to simulate a long native OrtApi::Run call until
			// the parent hard-terminates the worker on context cancellation.
			time.Sleep(30 * time.Second)
			os.Exit(0)
		case opShutdown:
			_ = writeServerResponse(writer, wireResponse{OK: true}, nil)
			os.Exit(0)
		}
	}
}

func TestClientInFlightCancelKillsWorkerAndPoisonsClient(t *testing.T) {
	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	fakeLib := filepath.Join(t.TempDir(), "onnxruntime.dll")
	if err := os.WriteFile(fakeLib, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}

	client, err := StartClient(context.Background(), ClientConfig{
		ExecutablePath:  testExe,
		ExtraArgsPrefix: []string{"-test.run=^TestORTWorkerInFlightCancelSubprocessHelper$", "--"},
		LibraryPath:     fakeLib,
		Env:             append(os.Environ(), "NIMI_TEST_ORT_WORKER_STALL_HELPER=1"),
	})
	if err != nil {
		t.Fatalf("StartClient: %v", err)
	}
	defer func() { _ = client.Close() }()

	in, err := Float32Tensor("x", []int64{1, 2}, []float32{1, 2})
	if err != nil {
		t.Fatal(err)
	}

	runCtx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()

	start := time.Now()
	_, err = client.Run(runCtx, RunRequest{Inputs: []TensorValue{in}, OutputNames: []string{"y"}})
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("expected cancellation error")
	}
	var we *WorkerError
	if !errors.As(err, &we) || we.Code != ErrCodeCanceled {
		t.Fatalf("expected ErrCodeCanceled, got %T: %v", err, err)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("in-flight cancel took too long to kill worker: %s", elapsed)
	}
	if !client.Poisoned() {
		t.Fatal("canceled client must report Poisoned()=true")
	}
	// Subsequent calls on the poisoned client must fail closed immediately.
	if _, err := client.Probe(context.Background()); err == nil {
		t.Fatal("poisoned client accepted subsequent Probe")
	}
}

func TestStartClientPropagatesTerminationUnconfirmedWhenWaitTreeFails(t *testing.T) {
	testExe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	fakeLib := filepath.Join(t.TempDir(), "onnxruntime.dll")
	if err := os.WriteFile(fakeLib, []byte("stub"), 0o644); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()

	// Helper stalls on opProbe when NIMI_TEST_ORT_WORKER_STALL_PROBE=1.
	_, err = StartClient(ctx, ClientConfig{
		ExecutablePath:  testExe,
		ExtraArgsPrefix: []string{"-test.run=^TestORTWorkerInFlightCancelSubprocessHelper$", "--"},
		LibraryPath:     fakeLib,
		Env:             append(os.Environ(), "NIMI_TEST_ORT_WORKER_STALL_HELPER=1", "NIMI_TEST_ORT_WORKER_STALL_PROBE=1"),
		BindLifecycle: func(cmd *exec.Cmd) (func() error, func(context.Context) error, error) {
			return func() error { return cmd.Process.Kill() }, func(context.Context) error {
				return errors.New("simulated process tree wait timeout")
			}, nil
		},
	})
	if err == nil {
		t.Fatal("expected StartClient to fail on stalled Probe + failed waitTree")
	}
	var we *WorkerError
	if !errors.As(err, &we) || we.Code != ErrCodeTerminationUnconfirmed {
		t.Fatalf("expected ErrCodeTerminationUnconfirmed, got %T: %v", err, err)
	}
}

func TestLiveORTDLLRejectsSHA256Mismatch(t *testing.T) {
	dllPath := extractTestWinORTDLL(t)
	_, err := NewEngine(ServerConfig{
		LibraryPath:           dllPath,
		ExpectedLibrarySHA256: strings.Repeat("0", 64),
	})
	if err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("expected SHA-256 mismatch error, got: %v", err)
	}
}

func TestClientWaitDoneExitOwnershipGate(t *testing.T) {
	// State 1: Process already exited (waitDone closed) -> Close returns nil and releases owner guard.
	alreadyExited := make(chan struct{})
	close(alreadyExited)
	released1 := 0
	c1 := &Client{
		waitDone:         alreadyExited,
		forceKillTimeout: 30 * time.Millisecond,
		release:          func() { released1++ },
	}
	if !c1.Exited() {
		t.Fatal("State 1: expected Exited()=true for closed waitDone")
	}
	if err := c1.Close(); err != nil {
		t.Fatalf("State 1: Close returned %v, want nil", err)
	}
	if released1 != 1 {
		t.Fatalf("State 1: released=%d, want 1", released1)
	}

	// State 2: Process still alive after forced-kill timeout (waitDone open) ->
	// first Close returns retryable error without releasing owner guard; second
	// Close fails fast non-blockingly while still alive.
	stuckDone := make(chan struct{})
	var released2 sync.Mutex
	releaseCount := 0
	releaseCh := make(chan struct{}, 1)
	var terminateCalls int
	c2 := &Client{
		waitDone:         stuckDone,
		forceKillTimeout: 30 * time.Millisecond,
		terminate: func() error {
			terminateCalls++
			return nil
		},
		release: func() {
			released2.Lock()
			releaseCount++
			released2.Unlock()
			select {
			case releaseCh <- struct{}{}:
			default:
			}
		},
	}
	if err := c2.Close(); err == nil {
		t.Fatal("State 2: expected retryable timeout error on open waitDone")
	}
	if c2.Exited() {
		t.Fatal("State 2: expected Exited()=false while waitDone is open")
	}
	released2.Lock()
	gotReleased := releaseCount
	released2.Unlock()
	if gotReleased != 0 {
		t.Fatalf("State 2: released owner guard while process still alive (count=%d)", gotReleased)
	}

	// Subsequent Close while still retiring must fail fast without sleeping full timeout.
	c2.forceKillTimeout = 5 * time.Second
	start := time.Now()
	if err := c2.Close(); err == nil {
		t.Fatal("State 2 retry: expected retryable error while waitDone still open")
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("State 2 retry blocked for %s, expected fast non-blocking check", elapsed)
	}
	if terminateCalls < 2 {
		t.Fatalf("State 2 retry: expected terminate to be re-sent, got %d calls", terminateCalls)
	}

	// State 3: Process exits later (waitDone closes) -> background watcher releases
	// owner guard automatically and subsequent Close succeeds cleanly.
	close(stuckDone)
	select {
	case <-releaseCh:
	case <-time.After(2 * time.Second):
		t.Fatal("State 3: background watcher did not release owner guard after waitDone closed")
	}
	if !c2.Exited() {
		t.Fatal("State 3: expected Exited()=true after waitDone closed")
	}
	if err := c2.Close(); err != nil {
		t.Fatalf("State 3: Close after exit returned %v, want nil", err)
	}
	released2.Lock()
	gotReleased = releaseCount
	released2.Unlock()
	if gotReleased != 1 {
		t.Fatalf("State 3: owner guard release count=%d, want 1", gotReleased)
	}
}

func TestClientExitedTracksWaitTreeConfirmation(t *testing.T) {
	alreadyExited := make(chan struct{})
	close(alreadyExited)

	waitTreeCalls := 0
	terminateCalls := 0
	released := 0
	client := &Client{
		waitDone:         alreadyExited,
		forceKillTimeout: 30 * time.Millisecond,
		terminate: func() error {
			terminateCalls++
			return nil
		},
		waitTree: func(context.Context) error {
			waitTreeCalls++
			if waitTreeCalls == 1 {
				return errors.New("descendant process still running")
			}
			return nil
		},
		release: func() { released++ },
	}

	if client.Exited() {
		t.Fatal("expected Exited()=false before waitTree confirms process-tree exit")
	}
	if err := client.Close(); err == nil {
		t.Fatal("first Close should surface waitTree error")
	}
	if client.Exited() {
		t.Fatal("expected Exited()=false after waitTree failure even though main waitDone is closed")
	}
	if released != 0 {
		t.Fatalf("released=%d after waitTree failure, want 0", released)
	}

	// Second Close re-signals terminate and retries waitTree -> succeeds and marks Exited()=true.
	if err := client.Close(); err != nil {
		t.Fatalf("second Close returned %v, want nil", err)
	}
	if terminateCalls != 1 {
		t.Fatalf("expected second Close after waitTree failure to re-signal terminate once, got %d", terminateCalls)
	}
	if !client.Exited() {
		t.Fatal("expected Exited()=true once waitTree confirms process-tree exit")
	}
	if released != 1 {
		t.Fatalf("released=%d after waitTree confirmation, want 1", released)
	}
}
