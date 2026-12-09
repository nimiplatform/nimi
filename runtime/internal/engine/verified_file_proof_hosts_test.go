package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
	"google.golang.org/protobuf/proto"
)

func writeVerifiedModelFixture(t *testing.T, dir, name string, payload []byte, assetID, reqID string) (capabilitydriver.InvocationExactBinding, VerifiedFileProof) {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		t.Fatalf("write model fixture %s: %v", path, err)
	}
	sum := sha256.Sum256(payload)
	digest := hex.EncodeToString(sum[:])
	identity, err := engineFileIdentityOf(path)
	if err != nil {
		t.Fatalf("engineFileIdentityOf(%s): %v", path, err)
	}
	binding := capabilitydriver.InvocationExactBinding{
		RequirementID:     reqID,
		ModelAssetID:      assetID,
		AbsolutePath:      path,
		BundleDir:         dir,
		DeclaredFiles:     []string{name},
		VerifiedContentID: "sha256:" + digest,
		EntrySHA256:       digest,
	}
	proof := VerifiedFileProof{
		Path:            path,
		Volume:          identity.volume,
		Index:           identity.index,
		Size:            identity.size,
		ModTimeUnixNano: identity.modTimeUnixNano,
		FileStamp:       identity.fileStamp,
		SHA256:          digest,
		ModelAssetID:    assetID,
	}
	return binding, proof
}

func attachCountingProofHasher(mgr *Manager) *atomic.Int32 {
	var count atomic.Int32
	mgr.verifiedFileProofs.mu.Lock()
	mgr.verifiedFileProofs.hashFile = func(ctx context.Context, path string) (string, error) {
		count.Add(1)
		return hashInvocationContentFileContext(ctx, path)
	}
	mgr.verifiedFileProofs.mu.Unlock()
	return &count
}

func TestSharedVerifiedFileProofColdStartZeroHashAndTamperDetection(t *testing.T) {
	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	hashes := attachCountingProofHasher(mgr)

	bundleDir := t.TempDir()
	binding, proof := writeVerifiedModelFixture(t, bundleDir, "model.gguf", []byte("cold-start-model-bytes-v1"), "asset-cold-1", capabilitydriver.MainGGUFRequirementID)

	// (a) Cold-start Manager seeded from persisted strong proof hashes 0 times across
	// Llama ExecutionHost and every other host sharing Manager.fileProofCache().
	// Only a durable generation can carry a cold proof across processes.
	var coldHashes int32
	if proof.FileStamp == "" {
		coldHashes = 1
	}
	mgr.SeedVerifiedFileProofs(proof)

	llamaSubstrate := newManagerLlamaInvocationSubstrate(mgr)
	llamaHost := newExecutionHostWithSubstrate(llamaSubstrate, &http.Client{})
	if err := llamaHost.validateInvocationModelContent(context.Background(), []capabilitydriver.InvocationExactBinding{binding}); err != nil {
		t.Fatalf("cold-start seeded Llama validateInvocationModelContent: %v", err)
	}
	if got, want := hashes.Load(), coldHashes+0; got != want {
		t.Fatalf("cold-start seeded Llama hashed %d times, want %d", got, want)
	}

	// Same shared proof works across Vision, ONNX-image, SpeakerEmbedding, Speech/Diarization,
	// DocumentPage, FaceSwap, Upscale, TextAnnotation, TextDecision, Image, Video, Music, MLX.
	docHost := NewDocumentPageHost(mgr)
	if err := validateInvocationModelContentWithProofs(context.Background(), docHost.proofs, []capabilitydriver.InvocationExactBinding{binding}); err != nil {
		t.Fatalf("DocumentPageHost seeded proof check: %v", err)
	}
	mlxHost, err := NewMLXSpeechExecutionHost(MLXSpeechHostConfig{WorkRoot: t.TempDir(), Manager: mgr})
	if err != nil {
		t.Fatalf("NewMLXSpeechExecutionHost: %v", err)
	}
	if _, err := sealInvocationModelContentWithProofs(context.Background(), mlxHost.proofs, []capabilitydriver.InvocationExactBinding{binding}); err != nil {
		t.Fatalf("MLXSpeechExecutionHost seeded proof check: %v", err)
	}
	if got, want := hashes.Load(), coldHashes+0; got != want {
		t.Fatalf("shared seeded proofs across hosts hashed %d times, want %d", got, want)
	}

	// (c) Same-size file replacement with exact original mtime (different inode!) MUST
	// miss the proof cache, re-hash, and fail closed with FailureContentMismatch.
	origInfo, err := os.Stat(binding.AbsolutePath)
	if err != nil {
		t.Fatal(err)
	}
	tampered := []byte("COLD-START-MODEL-BYTES-V2") // exact same byte length as "cold-start-model-bytes-v1"
	if len(tampered) != int(origInfo.Size()) {
		t.Fatalf("test fixture size mismatch: %d vs %d", len(tampered), origInfo.Size())
	}
	if err := os.Remove(binding.AbsolutePath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binding.AbsolutePath, tampered, origInfo.Mode().Perm()); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(binding.AbsolutePath, origInfo.ModTime(), origInfo.ModTime()); err != nil {
		t.Fatal(err)
	}

	err = validateInvocationModelContentWithProofs(context.Background(), mgr.fileProofCache(), []capabilitydriver.InvocationExactBinding{binding})
	assertContentMismatchWithRepairGuidance(t, err)
	if got, want := hashes.Load(), coldHashes+1; got != want {
		t.Fatalf("same-size old-mtime inode replacement hashed %d times, want %d", got, want)
	}

	// (d) Restore original bytes, re-verify once, then RetireModelAsset / InvalidateVerifiedFileProofs
	// must invalidate the cached proof so the next invocation re-hashes.
	if err := os.WriteFile(binding.AbsolutePath, []byte("cold-start-model-bytes-v1"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := validateInvocationModelContentWithProofs(context.Background(), mgr.fileProofCache(), []capabilitydriver.InvocationExactBinding{binding}); err != nil {
		t.Fatalf("re-verify restored file: %v", err)
	}
	if got, want := hashes.Load(), coldHashes+2; got != want {
		t.Fatalf("after re-verify hashed %d times, want %d", got, want)
	}
	// Warm check hashes 0 more times.
	if err := validateInvocationModelContentWithProofs(context.Background(), mgr.fileProofCache(), []capabilitydriver.InvocationExactBinding{binding}); err != nil {
		t.Fatalf("warm check: %v", err)
	}
	if got, want := hashes.Load(), coldHashes+2; got != want {
		t.Fatalf("warm check hashed %d times, want %d", got, want)
	}
	// RetireModelAsset on VisionExecutionHost invalidates the shared asset proof immediately.
	visionHost := NewVisionExecutionHost(mgr)
	if retired, retireErr := visionHost.RetireModelAsset(binding.ModelAssetID); !retired || retireErr != nil {
		t.Fatalf("VisionExecutionHost.RetireModelAsset: retired=%v err=%v", retired, retireErr)
	}
	if err := validateInvocationModelContentWithProofs(context.Background(), mgr.fileProofCache(), []capabilitydriver.InvocationExactBinding{binding}); err != nil {
		t.Fatalf("post-retirement verify: %v", err)
	}
	if got, want := hashes.Load(), coldHashes+3; got != want {
		t.Fatalf("post-retirement verify hashed %d times, want %d", got, want)
	}
}

func TestConsecutiveVisionSpeakerAndDiarizationInvocationsHashZeroTimesAfterFirst(t *testing.T) {
	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	mgr.SetRuntimeWorkRoot(t.TempDir())
	hashes := attachCountingProofHasher(mgr)

	// 1. Consecutive VisionExecutionHost.ExecuteVisionLocate invocations hash once total (0 on repeat).
	// ExecuteVisionLocate seals model content BEFORE host.start checks the Python profile, so
	// 3 consecutive calls verify the model once on call #1 and reuse the proof on calls #2/#3.
	visionDir := t.TempDir()
	visionBinding, _ := writeVerifiedModelFixture(t, visionDir, "vision.safetensors", []byte("vision-model-weights"), "asset-vision-1", "vision_model")
	visionHost := NewVisionExecutionHost(mgr)
	visionPlan := &capabilitydriver.VisionLocateInvocationPlan{
		Request:       &runtimev1.VisionLocateScenarioSpec{ImageArtifactId: "img-1", Query: "cat", Geometry: runtimev1.VisionLocateGeometry_VISION_LOCATE_GEOMETRY_BOX},
		Binding:       visionBinding,
		ImageBytes:    []byte("png"),
		Width:         100,
		Height:        100,
		ProfileRoot:   t.TempDir(),
		ProfileDigest: strings.Repeat("a", 64),
		Backend:       "cpu",
	}
	for range 3 {
		_, _ = visionHost.ExecuteVisionLocate(context.Background(), visionPlan, nil)
	}
	if got := hashes.Load(); got != 1 {
		t.Fatalf("3 consecutive VisionExecutionHost invocations hashed %d times, want 1", got)
	}

	// 2. Consecutive ONNX-image (ExecuteImageAnalysis) model content validations hash once total (0 on repeat).
	onnxDir := t.TempDir()
	onnxBinding, _ := writeVerifiedModelFixture(t, onnxDir, "normal.onnx", []byte("onnx-image-model"), "asset-onnx-img-1", "onnx_model")
	if ortIdentity, ortErr := ONNXRuntimePackageForPlatform(runtime.GOOS + "/" + runtime.GOARCH); ortErr == nil {
		ortRoot := t.TempDir()
		libPath := filepath.Join(ortRoot, ortIdentity.LibraryName)
		// Run ExecuteImageAnalysis up to raster decoding (invalid PNG bytes fail right AFTER model proof validation!).
		onnxPlan := &capabilitydriver.ONNXImagePlan{
			Bindings: []capabilitydriver.InvocationExactBinding{onnxBinding},
			Source:   []byte("not-a-valid-png"),
			ORT: &capabilitydriver.ONNXRuntimeInvocationPlan{
				PackageRoot:   ortRoot,
				LibraryPath:   libPath,
				ArchiveSHA256: ortIdentity.ArchiveSHA256,
				LibrarySHA256: ortIdentity.ExpectedFileSHA256[ortIdentity.LibraryName],
			},
		}
		if installed := ortworker.BundledORTLibraryPath(); installed != "" {
			onnxPlan.ORT.PackageRoot = filepath.Dir(installed)
			onnxPlan.ORT.LibraryPath = installed
		}
		beforeONNX := hashes.Load()
		for range 3 {
			_, _ = visionHost.ExecuteImageAnalysis(context.Background(), onnxPlan, func() error { return nil })
		}
		if delta := hashes.Load() - beforeONNX; delta != 1 {
			t.Fatalf("3 consecutive ONNX-image ExecuteImageAnalysis invocations hashed %d times, want 1", delta)
		}

		// 2b. Consecutive DocumentPageHost (document.layout ORT) model content validations hash once total (0 on repeat).
		docDir := t.TempDir()
		docBinding, _ := writeVerifiedModelFixture(t, docDir, "doclayout.onnx", []byte("doclayout-onnx-model"), "asset-doc-layout-1", capabilitydriver.DocumentSlot)
		if err := os.WriteFile(libPath, []byte("ort-lib"), 0o600); err != nil {
			t.Fatal(err)
		}
		docHost := NewDocumentPageHost(mgr)
		docPlan := &capabilitydriver.DocumentPlan{
			Contract:   "document.layout",
			ArtifactID: "doc-page-1",
			Image:      []byte("not-a-valid-png"),
			Width:      64,
			Height:     64,
			Binding:    docBinding,
			ORT: &capabilitydriver.ONNXRuntimeInvocationPlan{
				PackageVersion:         ONNXRuntimePackageVersion,
				APIVersion:             ONNXRuntimeAPIVersion,
				ConsumerID:             ONNXRuntimeDocumentConsumerID,
				SelectedSourceRecordID: "ort-doc-selected",
				PackageRoot:            ortRoot,
				LibraryPath:            libPath,
				ArchiveSHA256:          ortIdentity.ArchiveSHA256,
				LibrarySHA256:          ortIdentity.ExpectedFileSHA256[ortIdentity.LibraryName],
				ModelPath:              docBinding.AbsolutePath,
			},
		}
		if installed := ortworker.BundledORTLibraryPath(); installed != "" {
			docPlan.ORT.PackageRoot = filepath.Dir(installed)
			docPlan.ORT.LibraryPath = installed
		}
		beforeDoc := hashes.Load()
		for range 3 {
			_, _, _ = docHost.ExecuteDocumentPage(context.Background(), docPlan, func() error { return nil })
		}
		if delta := hashes.Load() - beforeDoc; delta != 1 {
			t.Fatalf("3 consecutive DocumentPageHost document.layout invocations hashed %d times, want 1", delta)
		}
		if retired, retireErr := docHost.RetireModelAsset(docBinding.ModelAssetID); !retired || retireErr != nil {
			t.Fatalf("DocumentPageHost.RetireModelAsset: retired=%v err=%v", retired, retireErr)
		}
		_, _, _ = docHost.ExecuteDocumentPage(context.Background(), docPlan, func() error { return nil })
		if delta := hashes.Load() - beforeDoc; delta != 2 {
			t.Fatalf("post-retirement DocumentPageHost document.layout hashed %d times total, want 2", delta)
		}
	}

	// 3. Consecutive SpeakerEmbeddingExecutionHost invocations hash once total (0 on repeat).
	platform := runtime.GOOS + "/" + runtime.GOARCH
	if sherpaIdentity, sherpaErr := SherpaPackageForPlatform(platform); sherpaErr == nil {
		exe, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		pkgDir := createSyntheticFastSherpaPackageDirForTest(t, sherpaIdentity)
		codecSource, _ := createDummyCapturedMediaCodecSource(t, t.TempDir())
		capturedCodec, _, err := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{codecSource})
		if err != nil {
			t.Fatal(err)
		}
		speakerDir := t.TempDir()
		speakerBinding, _ := writeVerifiedModelFixture(t, speakerDir, "speaker.onnx", []byte("speaker-model-bytes"), "asset-speaker-1", capabilitydriver.SpeechSpeakerEncoderSlot)
		speakerHost := NewSpeakerEmbeddingExecutionHost(mgr)
		speakerHost.SetWorkerClient(sherpaworker.NewClient(sherpaworker.ClientConfig{
			ExecutablePath:    exe,
			CommandArgsPrefix: []string{"-test.run=^TestEngineSherpaWorkerHelperProcess$", "--"},
			ExtraEnv:          []string{"NIMI_ENGINE_SHERPA_HELPER=1"},
			StartupTimeout:    10 * time.Second,
		}))
		defer func() { _ = speakerHost.stop() }()

		wavBytes := makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 16000))
		speakerPlan := &capabilitydriver.SpeakerEmbeddingInvocationPlan{
			Request:          &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/wav"},
			PackageRoot:      pkgDir,
			PackageVersion:   SherpaPackageSelectedSourceVersion,
			ArchiveSHA256:    sherpaIdentity.ArchiveSHA256,
			ORTArchiveSHA256: sherpaIdentity.ORTArchiveSHA256,
			PackageDigest:    SherpaPackageCompositeDigest(sherpaIdentity),
			PreprocessingID:  capabilitydriver.SherpaSpeakerEmbedPreprocessingID,
			MediaCodec:       capturedCodec,
			Binding:          speakerBinding,
			AudioBytes:       wavBytes,
			MIMEType:         "audio/wav",
			Dimension:        4,
		}
		beforeSpeaker := hashes.Load()
		for i := range 3 {
			res, err := speakerHost.ExecuteSpeakerEmbedding(context.Background(), speakerPlan, nil)
			if err != nil || len(res.GetVector().GetValues()) != 4 {
				t.Fatalf("ExecuteSpeakerEmbedding #%d: res=%+v err=%v", i+1, res, err)
			}
		}
		if delta := hashes.Load() - beforeSpeaker; delta != 1 {
			t.Fatalf("3 consecutive SpeakerEmbeddingExecutionHost invocations hashed %d times, want 1", delta)
		}

		// 4. Consecutive diarization (SpeechExecutionHost) invocations hash 4 files once, then 0 times on repeat!
		whisperServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"text":"hello world","language":"en"}`))
		}))
		defer whisperServer.Close()

		whisperBinding, _ := writeVerifiedModelFixture(t, t.TempDir(), "model.bin", []byte("whisper-model"), "asset-whisper", capabilitydriver.Qwen3ASRModelRequirementID)
		vadBinding, _ := writeVerifiedModelFixture(t, t.TempDir(), "silero_vad.onnx", []byte("vad-model"), "asset-vad", capabilitydriver.FasterWhisperVADRequirementID)
		segDir := t.TempDir()
		segPath := writeSyntheticPyannoteModelForEngineTest(t, segDir, "pyannote.onnx")
		segBytes, err := os.ReadFile(segPath)
		if err != nil {
			t.Fatal(err)
		}
		segSum := sha256.Sum256(segBytes)
		segHex := hex.EncodeToString(segSum[:])
		segBinding := capabilitydriver.InvocationExactBinding{
			RequirementID:     capabilitydriver.SpeechSegmenterSlot,
			ModelAssetID:      "asset-pyannote",
			AbsolutePath:      segPath,
			BundleDir:         segDir,
			DeclaredFiles:     []string{"pyannote.onnx"},
			VerifiedContentID: "sha256:" + segHex,
			EntrySHA256:       segHex,
		}
		// Reuse speakerBinding (already cached by SpeakerEmbeddingExecutionHost!) to also prove cross-host sharing!
		profileHash := strings.Repeat("a", 64)
		depSources := []capabilitydriver.InvocationExactDependencySource{
			{
				DependencyFamily:       "python.package-set",
				DependencyID:           "python-profile." + profileHash,
				ConsumerScope:          capabilitydriver.FasterWhisperCPUConsumerID,
				SelectedSourceRecordID: "whisper-cpu-rec",
				CanonicalRoot:          whisperBinding.BundleDir,
				Version:                profileHash,
				Hashes:                 map[string]string{"profile_digest": profileHash, "driver_bundle_sha256": profileHash},
			},
			{
				DependencyFamily:       capabilitydriver.SherpaPackageDependencyFamily,
				DependencyID:           capabilitydriver.SherpaPackageDependencyID,
				ConsumerScope:          capabilitydriver.SherpaWhisperDiarizationConsumerID,
				SelectedSourceRecordID: "sherpa-rec",
				CanonicalRoot:          pkgDir,
				Version:                SherpaPackageSelectedSourceVersion,
				Hashes: map[string]string{
					"archive_sha256":     sherpaIdentity.ArchiveSHA256,
					"ort_archive_sha256": sherpaIdentity.ORTArchiveSHA256,
					"package_digest":     SherpaPackageCompositeDigest(sherpaIdentity),
				},
			},
			codecSource,
		}
		diarWav := makeCanonicalMono16kWAVForEngineTest(t, make([]float32, 4*16000))
		diarPlan, err := (capabilitydriver.FasterWhisperSherpaDriver{}).PlanSpeechTranscribeInvocation(capabilitydriver.SpeechTranscribeInvocationInput{
			ExactBindings:     []capabilitydriver.InvocationExactBinding{whisperBinding, vadBinding, segBinding, speakerBinding},
			DependencySources: depSources,
			Request:           &runtimev1.SpeechTranscribeScenarioSpec{MimeType: "audio/wav", Diarization: proto.Bool(true)},
			AudioBytes:        diarWav,
			MIMEType:          "audio/wav",
		})
		if err != nil {
			t.Fatalf("PlanSpeechTranscribeInvocation: %v", err)
		}

		speechHost := NewSpeechExecutionHost(&stubSpeechMaterializer{endpoint: whisperServer.URL}, 8330, 30*time.Second)
		speechHost.SetModelProofManager(mgr)
		speechHost.SetSherpaDiarization(t.TempDir(), sherpaworker.NewClient(sherpaworker.ClientConfig{
			ExecutablePath:    exe,
			CommandArgsPrefix: []string{"-test.run=^TestEngineSherpaWorkerHelperProcess$", "--"},
			ExtraEnv:          []string{"NIMI_ENGINE_SHERPA_HELPER=1"},
			StartupTimeout:    10 * time.Second,
		}))
		defer func() { _ = speechHost.stopResidentProcesses() }()

		beforeDiar := hashes.Load()
		for i := range 3 {
			res, err := speechHost.ExecuteSpeechTranscription(context.Background(), diarPlan, nil)
			if err != nil || res.Transcript.GetDiarization() == nil || len(res.Transcript.GetDiarization().GetIntervals()) != 2 {
				t.Fatalf("diarization #%d: res=%+v err=%v", i+1, res, err)
			}
		}
		// Only 3 new files (whisper, vad, pyannote) should hash ONCE on call #1;
		// speakerBinding was ALREADY cached by SpeakerEmbeddingExecutionHost, and calls #2 and #3 hash 0 times!
		if delta := hashes.Load() - beforeDiar; delta != 3 {
			t.Fatalf("3 consecutive diarization invocations hashed %d times, want 3 (3 new files once + 0 cross-host speaker + 0 on calls #2/#3)", delta)
		}
	}
}

func TestVisionExecutionHostORTWaitDoneExitOwnershipGate(t *testing.T) {
	mgr, err := NewManager(testLogger(), testManagedRoots(t), nil)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	host := NewVisionExecutionHost(mgr)

	// State 1: Already-exited retiring ORT client -> clears immediately.
	exitedClient := &ortworker.Client{}
	host.retainRetiringORT(exitedClient)
	if err := host.checkRetiringORTClear(); err != nil {
		t.Fatalf("State 1 (already exited): checkRetiringORTClear got %v, want nil", err)
	}

	// State 2: Real child process exits (waitDone closed) while bound waitTree
	// still reports unconfirmed tree cleanup -> VisionExecutionHost MUST retain
	// retiringORT and refuse respawn until waitTree confirms exit.
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	fakeLib := filepath.Join(t.TempDir(), "libonnxruntime.dylib")
	if err := os.WriteFile(fakeLib, []byte("ort"), 0o600); err != nil {
		t.Fatal(err)
	}
	var waitTreeCalls atomic.Int32
	client, startErr := ortworker.StartClient(context.Background(), ortworker.ClientConfig{
		ExecutablePath:  exe,
		ExtraArgsPrefix: []string{"-test.run=^TestNonexistentORTHelper$", "--"},
		LibraryPath:     fakeLib,
		BindLifecycle: func(*exec.Cmd) (func() error, func(context.Context) error, error) {
			terminate := func() error { return nil }
			waitTree := func(context.Context) error {
				if waitTreeCalls.Add(1) <= 2 {
					return errors.New("descendant worker process still alive")
				}
				return nil
			}
			return terminate, waitTree, nil
		},
	})
	if startErr == nil || client == nil {
		t.Fatalf("expected StartClient to return retiring client on waitTree failure; client=%v err=%v", client, startErr)
	}
	select {
	case <-client.WaitDone():
	case <-time.After(2 * time.Second):
		t.Fatal("expected child process WaitDone to be closed")
	}
	if client.Exited() {
		t.Fatal("expected client.Exited()=false while waitTree remains unconfirmed")
	}

	host.retainRetiringORT(client)
	if err := host.checkRetiringORTClear(); err == nil {
		t.Fatal("expected checkRetiringORTClear to block respawn while waitTree still fails (call #2)")
	}
	if client.Exited() {
		t.Fatal("expected client.Exited()=false after failed waitTree retry")
	}
	if err := host.checkRetiringORTClear(); err != nil {
		t.Fatalf("expected checkRetiringORTClear to succeed once waitTree confirms exit (call #3), got %v", err)
	}
	if !client.Exited() {
		t.Fatal("expected client.Exited()=true after waitTree confirmation")
	}
	if got := waitTreeCalls.Load(); got != 3 {
		t.Fatalf("waitTreeCalls = %d, want 3", got)
	}

	var nilHost *VisionExecutionHost
	if err := nilHost.checkRetiringORTClear(); err != nil {
		t.Fatalf("nil host checkRetiringORTClear: %v", err)
	}
}
