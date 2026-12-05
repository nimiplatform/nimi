package sherpaworker

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protowire"
)

type mockEmbedder struct {
	dim     int
	vec     []float64
	err     error
	calls   int
	closed  bool
	onStart func()
}

func (m *mockEmbedder) Dim() int { return m.dim }
func (m *mockEmbedder) Compute(_ int32, _ []float32) ([]float64, error) {
	m.calls++
	if m.onStart != nil {
		m.onStart()
	}
	if m.err != nil {
		return nil, m.err
	}
	return append([]float64(nil), m.vec...), nil
}
func (m *mockEmbedder) Close() { m.closed = true }

type mockDiarizer struct {
	segments        []RawSegment
	err             error
	calls           int
	setClusterCalls int
	lastClusters    int32
	closed          bool
}

func (m *mockDiarizer) SampleRate() int32 { return SampleRateHz }
func (m *mockDiarizer) SetClustering(numClusters int32, _ float32) {
	m.setClusterCalls++
	m.lastClusters = numClusters
}
func (m *mockDiarizer) Process(_ []float32) ([]RawSegment, error) {
	m.calls++
	if m.err != nil {
		return nil, m.err
	}
	return append([]RawSegment(nil), m.segments...), nil
}
func (m *mockDiarizer) Close() { m.closed = true }

type mockBackend struct {
	embedCreateCount int
	diarCreateCount  int
	embedder         *mockEmbedder
	diarizer         *mockDiarizer
	closed           bool
}

func (b *mockBackend) SherpaVersion() string      { return PackageVersion }
func (b *mockBackend) OnnxRuntimeVersion() string { return PairedORTVersion }
func (b *mockBackend) Close() error               { b.closed = true; return nil }
func (b *mockBackend) NewSpeakerEmbeddingExtractor(string, int32, string) (Embedder, error) {
	b.embedCreateCount++
	return b.embedder, nil
}
func (b *mockBackend) NewOfflineSpeakerDiarizer(DiarizerConfig) (Diarizer, error) {
	b.diarCreateCount++
	return b.diarizer, nil
}

func writeTestRawPCM(t *testing.T, dir string, name string, samples []float32) string {
	t.Helper()
	path := filepath.Join(dir, name)
	buf := make([]byte, len(samples)*4)
	for i, s := range samples {
		binary.LittleEndian.PutUint32(buf[i*4:i*4+4], math.Float32bits(s))
	}
	if err := os.WriteFile(path, buf, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func writeSyntheticPyannoteModel(t *testing.T, dir string, name string) string {
	t.Helper()
	var buf []byte
	buf = protowire.AppendTag(buf, 1, protowire.VarintType)
	buf = protowire.AppendVarint(buf, 8)
	for k, v := range map[string]string{
		"model_type":            "pyannote-segmentation-3.0",
		"version":               "1",
		"sample_rate":           "16000",
		"window_size":           "160000",
		"receptive_field_size":  "991",
		"receptive_field_shift": "270",
	} {
		var entry []byte
		entry = protowire.AppendTag(entry, 1, protowire.BytesType)
		entry = protowire.AppendString(entry, k)
		entry = protowire.AppendTag(entry, 2, protowire.BytesType)
		entry = protowire.AppendString(entry, v)
		buf = protowire.AppendTag(buf, 14, protowire.BytesType)
		buf = protowire.AppendBytes(buf, entry)
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, buf, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestRunServerResidentReuseAndValidation(t *testing.T) {
	dir := t.TempDir()
	pcmShort := writeTestRawPCM(t, dir, "short.pcm", make([]float32, 16000))
	pcmLong := writeTestRawPCM(t, dir, "long.pcm", make([]float32, 176000)) // 11s > 10s window
	segPath := writeSyntheticPyannoteModel(t, dir, "seg.onnx")
	encPath := filepath.Join(dir, "enc.onnx")
	if err := os.WriteFile(encPath, []byte("stub"), 0o600); err != nil {
		t.Fatal(err)
	}

	embedder := &mockEmbedder{dim: 4, vec: []float64{0.25, -0.5, 0.75, 1.0}}
	diarizer := &mockDiarizer{segments: []RawSegment{
		{Start: 0.5, End: 4.0, Speaker: 0},
		{Start: 5.0, End: 11.02, Speaker: 1}, // inside padded support (11.0309s), clamped to 11.0
	}}
	backend := &mockBackend{embedder: embedder, diarizer: diarizer}

	reqs := []Request{
		{ID: "1", Protocol: WorkerProtocol, Op: OpPing},
		{ID: "2", Protocol: WorkerProtocol, Op: OpSpeakerEmbed, Embed: &EmbedRequest{ModelPath: encPath, ExpectedDim: 4, PCMPath: pcmShort, RawPCM: true, SampleRate: 16000, SampleCount: 16000}},
		{ID: "3", Protocol: WorkerProtocol, Op: OpSpeakerEmbed, Embed: &EmbedRequest{ModelPath: encPath, ExpectedDim: 4, PCMPath: pcmShort, RawPCM: true, SampleRate: 16000, SampleCount: 16000}},
		{ID: "4", Protocol: WorkerProtocol, Op: OpSpeakerDiarize, Diarize: &DiarizeRequest{SegmenterModelPath: segPath, EncoderModelPath: encPath, PCMPath: pcmShort, RawPCM: true, SampleRate: 16000, SampleCount: 16000, SpeakerCount: 2}},
		{ID: "5", Protocol: WorkerProtocol, Op: OpSpeakerDiarize, Diarize: &DiarizeRequest{SegmenterModelPath: segPath, EncoderModelPath: encPath, PCMPath: pcmLong, RawPCM: true, SampleRate: 16000, SampleCount: 176000, SpeakerCount: 0}},
		{ID: "6", Protocol: WorkerProtocol, Op: OpSpeakerDiarize, Diarize: &DiarizeRequest{SegmenterModelPath: segPath, EncoderModelPath: encPath, PCMPath: pcmLong, RawPCM: true, SampleRate: 16000, SampleCount: 176000, SpeakerCount: 2}},
		{ID: "7", Protocol: WorkerProtocol, Op: OpShutdown},
	}

	var stdin bytes.Buffer
	for _, r := range reqs {
		line, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		stdin.Write(line)
		stdin.WriteByte('\n')
	}
	var stdout, stderr bytes.Buffer
	if err := RunServer(context.Background(), ServerConfig{
		PackageDir:  dir,
		OpenBackend: func(string) (Backend, error) { return backend, nil },
	}, &stdin, &stdout, &stderr); err != nil {
		t.Fatalf("RunServer failed: %v", err)
	}

	lines := bytes.Split(bytes.TrimSpace(stdout.Bytes()), []byte("\n"))
	if len(lines) != len(reqs) {
		t.Fatalf("got %d responses, want %d\nstdout=%s", len(lines), len(reqs), stdout.String())
	}
	var resps []Response
	for _, line := range lines {
		var r Response
		if err := json.Unmarshal(line, &r); err != nil {
			t.Fatalf("unmarshal response %q: %v", string(line), err)
		}
		resps = append(resps, r)
	}

	if !resps[0].OK || resps[0].Info.SherpaVersion != PackageVersion {
		t.Fatalf("unexpected ping response: %+v", resps[0])
	}
	if !resps[1].OK || !resps[2].OK || backend.embedCreateCount != 1 || embedder.calls != 2 {
		t.Fatalf("expected resident embedder reuse: creates=%d calls=%d", backend.embedCreateCount, embedder.calls)
	}
	if resps[3].OK || resps[3].ErrorKind != ErrorKindUnsupported {
		t.Fatalf("expected short-window speaker_count rejection, got %+v", resps[3])
	}
	if !resps[4].OK || resps[4].Diarization == nil || len(resps[4].Diarization.Intervals) != 2 || resps[4].Diarization.Intervals[1].EndSeconds != 11.0 {
		t.Fatalf("unexpected diarization[4]: %+v", resps[4])
	}
	if !resps[5].OK || backend.diarCreateCount != 1 || diarizer.setClusterCalls != 1 || diarizer.lastClusters != 2 {
		t.Fatalf("expected resident diarizer reuse with SetClustering: creates=%d setCluster=%d last=%d", backend.diarCreateCount, diarizer.setClusterCalls, diarizer.lastClusters)
	}
	if !embedder.closed || !diarizer.closed || !backend.closed {
		t.Fatalf("expected clean close of native handles on shutdown")
	}
}

// TestSherpaWorkerHelperProcess runs as a child subprocess for Client lifecycle/cancel/stdio tests.
func TestSherpaWorkerHelperProcess(t *testing.T) {
	if os.Getenv("NIMI_SHERPA_TEST_HELPER") != "1" {
		return
	}
	protoOut, err := IsolateProtocolStdout()
	if err != nil {
		fmt.Fprintf(os.Stderr, "isolate stdout failed: %v\n", err)
		os.Exit(2)
	}
	defer func() { _ = protoOut.Close() }()

	// Deliberately print noise to os.Stdout (must be redirected to stderr, NEVER corrupting protoOut!).
	fmt.Println("STRAY_STDOUT_NOISE_MUST_GO_TO_STDERR")

	slowFile := os.Getenv("NIMI_SHERPA_HELPER_SLOW_MODEL")
	embedder := &mockEmbedder{
		dim: 3,
		vec: []float64{float64(os.Getpid()), 0.5, -0.25},
	}
	backend := &mockBackend{embedder: embedder}
	customOpen := func(string) (Backend, error) {
		return &helperBackend{inner: backend, slowModel: slowFile}, nil
	}

	if err := RunServer(context.Background(), ServerConfig{
		PackageDir:  t.TempDir(),
		OpenBackend: customOpen,
	}, os.Stdin, protoOut, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "helper server error: %v\n", err)
		os.Exit(1)
	}
	os.Exit(0)
}

type helperBackend struct {
	inner     *mockBackend
	slowModel string
}

func (h *helperBackend) SherpaVersion() string      { return h.inner.SherpaVersion() }
func (h *helperBackend) OnnxRuntimeVersion() string { return h.inner.OnnxRuntimeVersion() }
func (h *helperBackend) Close() error               { return h.inner.Close() }
func (h *helperBackend) NewOfflineSpeakerDiarizer(cfg DiarizerConfig) (Diarizer, error) {
	return h.inner.NewOfflineSpeakerDiarizer(cfg)
}
func (h *helperBackend) NewSpeakerEmbeddingExtractor(modelPath string, numThreads int32, provider string) (Embedder, error) {
	e := &mockEmbedder{
		dim: 3,
		vec: []float64{float64(os.Getpid()), 0.5, -0.25},
	}
	if modelPath == h.slowModel {
		e.onStart = func() { time.Sleep(10 * time.Second) }
	}
	return e, nil
}

func TestClientSubprocessIsolationResidencyAndCancelKill(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	pcmPath := writeTestRawPCM(t, dir, "sample.pcm", make([]float32, 16000))
	fastModel := filepath.Join(dir, "fast.onnx")
	slowModel := filepath.Join(dir, "slow.onnx")
	for _, p := range []string{fastModel, slowModel} {
		if err := os.WriteFile(p, []byte("stub"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	client := NewClient(ClientConfig{
		ExecutablePath:    exe,
		CommandArgsPrefix: []string{"-test.run=^TestSherpaWorkerHelperProcess$", "--"},
		ExtraEnv: []string{
			"NIMI_SHERPA_TEST_HELPER=1",
			"NIMI_SHERPA_HELPER_SLOW_MODEL=" + slowModel,
		},
		StartupTimeout: 10 * time.Second,
	})
	defer func() { _ = client.Close() }()

	// 1. Two sequential calls must reuse the exact same worker PID and survive stray stdout noise.
	vec1, err := client.Embed(context.Background(), dir, EmbedRequest{
		ModelPath: fastModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
	})
	if err != nil {
		t.Fatalf("first Embed failed: %v", err)
	}
	vec2, err := client.Embed(context.Background(), dir, EmbedRequest{
		ModelPath: fastModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
	})
	if err != nil {
		t.Fatalf("second Embed failed: %v", err)
	}
	if vec1[0] != vec2[0] {
		t.Fatalf("expected resident worker reuse (same PID), got pid1=%v pid2=%v", vec1[0], vec2[0])
	}

	// 2. Canceling a blocking call must hard-kill the worker before releasing the lease,
	// and a subsequent call must spawn a fresh worker (different PID) and succeed.
	cancelCtx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_, err = client.Embed(cancelCtx, dir, EmbedRequest{
		ModelPath: slowModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
	})
	if !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation error, got %v", err)
	}

	vec3, err := client.Embed(context.Background(), dir, EmbedRequest{
		ModelPath: fastModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
	})
	if err != nil {
		t.Fatalf("recovery Embed after cancel failed: %v", err)
	}
	if vec3[0] == vec1[0] {
		t.Fatalf("expected new worker PID after hard termination on cancel, still got %v", vec3[0])
	}

	// 3. Queued caller cancellation must NOT disrupt an active caller.
	var wg sync.WaitGroup
	var activeCompleted atomic.Bool
	wg.Add(1)
	go func() {
		defer wg.Done()
		// Start a call that takes briefly longer? Even fast call holds lease; hold lease via slowModel then cancel waiter.
		slowCtx, slowCancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
		defer slowCancel()
		_, _ = client.Embed(slowCtx, dir, EmbedRequest{
			ModelPath: slowModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
		})
		activeCompleted.Store(true)
	}()
	time.Sleep(50 * time.Millisecond)
	waiterCtx, waiterCancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer waiterCancel()
	_, waiterErr := client.Embed(waiterCtx, dir, EmbedRequest{
		ModelPath: fastModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
	})
	if !errors.Is(waiterErr, context.DeadlineExceeded) {
		t.Fatalf("expected queued waiter timeout, got %v", waiterErr)
	}
	wg.Wait()
	if !activeCompleted.Load() {
		t.Fatal("active caller did not finish cleanly")
	}

	// Confirm clean final call works.
	if _, err := client.Ping(context.Background(), dir); err != nil {
		t.Fatalf("final Ping failed: %v", err)
	}
	_ = io.Discard
}

func TestClientWaitDoneExitOwnershipGate(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	pcmPath := writeTestRawPCM(t, dir, "sample.pcm", make([]float32, 16000))
	fastModel := filepath.Join(dir, "fast.onnx")
	if err := os.WriteFile(fastModel, []byte("stub"), 0o600); err != nil {
		t.Fatal(err)
	}

	client := NewClient(ClientConfig{
		ExecutablePath:    exe,
		CommandArgsPrefix: []string{"-test.run=^TestSherpaWorkerHelperProcess$", "--"},
		ExtraEnv:          []string{"NIMI_SHERPA_TEST_HELPER=1"},
		StartupTimeout:    10 * time.Second,
	})
	defer func() { _ = client.Close() }()

	// State 1: Process already exited (waitDone closed) -> respawns immediately.
	alreadyExited := make(chan struct{})
	close(alreadyExited)
	client.proc = &workerProcess{
		packageDir: dir,
		guard:      &workerProcessGuard{},
		waitDone:   alreadyExited,
	}
	info, err := client.Ping(context.Background(), dir)
	if err != nil || info.SherpaVersion != PackageVersion {
		t.Fatalf("State 1 (already exited): Ping got info=%+v err=%v", info, err)
	}
	if err := client.Close(); err != nil {
		t.Fatalf("Close after State 1: %v", err)
	}

	// State 2: Process still alive after forced-termination timeout (waitDone open) ->
	// Close fails honestly, retains retiring handle, and subsequent calls return a
	// retryable error WITHOUT spawning a duplicate worker.
	client.forceKillWaitTimeout = 30 * time.Millisecond
	stuckWaitDone := make(chan struct{})
	client.proc = &workerProcess{
		packageDir: dir,
		guard:      &workerProcessGuard{},
		waitDone:   stuckWaitDone,
	}
	if err := client.Close(); KindOf(err) != ErrorKindProcessCrash {
		t.Fatalf("State 2 (still alive) Close: got kind=%q err=%v, want process_crash", KindOf(err), err)
	}
	client.forceKillWaitTimeout = 5 * time.Second
	if _, err := client.Ping(context.Background(), dir); KindOf(err) != ErrorKindProcessCrash {
		t.Fatalf("State 2 (still alive) Ping: got kind=%q err=%v, want retryable process_crash", KindOf(err), err)
	}
	if client.proc != nil {
		t.Fatal("State 2 (still alive): spawned a duplicate worker while retiring process was still alive")
	}

	// State 3: Process exits later (waitDone closes) -> gate clears automatically
	// and the next call spawns a fresh resident worker and succeeds cleanly.
	close(stuckWaitDone)
	info, err = client.Ping(context.Background(), dir)
	if err != nil {
		t.Fatalf("State 3 (exited later) Ping failed to respawn cleanly: %v", err)
	}
	if info.SherpaVersion != PackageVersion {
		t.Fatalf("State 3 Ping version = %q, want %q", info.SherpaVersion, PackageVersion)
	}
	vec, err := client.Embed(context.Background(), dir, EmbedRequest{
		ModelPath: fastModel, ExpectedDim: 3, PCMPath: pcmPath, RawPCM: true, SampleRate: 16000, SampleCount: 16000,
	})
	if err != nil || len(vec) != 3 {
		t.Fatalf("State 3 Embed after recovery failed: vec=%v err=%v", vec, err)
	}
}
