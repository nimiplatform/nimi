package localservice

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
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
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
)

type spyMediaCodecEngineManager struct {
	*mockEngineManager
	ffmpegPath         string
	ffprobePath        string
	resolveCalls       atomic.Int32
	failResolve        atomic.Bool
	verifyBinaryCalls  atomic.Int32
}

func (m *spyMediaCodecEngineManager) ResolveMediaCodecDependency(context.Context) (string, string, error) {
	m.resolveCalls.Add(1)
	if m.failResolve.Load() {
		return "", "", errors.New("live media codec selected-source entered repair")
	}
	return m.ffmpegPath, m.ffprobePath, nil
}

func (m *spyMediaCodecEngineManager) VerifyEngineBinaryDependency(string, string, string) error {
	m.verifyBinaryCalls.Add(1)
	return nil
}

func sha256FileForLocalServiceTest(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func copyFileForLocalServiceTest(t *testing.T, src, dst string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, raw, 0o755); err != nil {
		t.Fatal(err)
	}
}

// TestCapturedMediaCodecExecutesWithoutLiveResolveEvenAfterSelectedSourceEntersRepair
// proves P2 #4 end-to-end:
//  (a) After Job capture, mutating/repairing live media-codec selected-source state in
//      localservice breaks new admissions, yet the already-captured Job executes cleanly
//      using its Job-captured ffmpeg/ffprobe binaries with ZERO calls to live
//      ResolveMediaCodecDependency;
//  (b) Tampering with the captured ffmpeg binary on disk fails closed with
//      FailureContentMismatch.
func TestCapturedMediaCodecExecutesWithoutLiveResolveEvenAfterSelectedSourceEntersRepair(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("live managed Windows ffmpeg + Sherpa-ONNX test runs on windows/amd64")
	}
	srcFFmpeg := strings.TrimSpace(os.Getenv("NIMI_LIVE_FFMPEG_PATH"))
	srcFFprobe := strings.TrimSpace(os.Getenv("NIMI_LIVE_FFPROBE_PATH"))
	srcSherpaRoot := strings.TrimSpace(os.Getenv("NIMI_LIVE_SHERPA_ROOT"))
	srcSpeakerONNX := strings.TrimSpace(os.Getenv("NIMI_LIVE_3DSPEAKER_MODEL"))
	srcSpeakerWAV := strings.TrimSpace(os.Getenv("NIMI_LIVE_SPEAKER_A_WAV"))
	if srcFFmpeg == "" || srcFFprobe == "" || srcSherpaRoot == "" || srcSpeakerONNX == "" || srcSpeakerWAV == "" {
		t.Skip("live managed ffmpeg/sherpa fixture env vars unset")
	}
	for _, p := range []string{srcFFmpeg, srcFFprobe, filepath.Join(srcSherpaRoot, "sherpa-onnx-c-api.dll"), srcSpeakerONNX, srcSpeakerWAV} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("local managed asset absent (%s): %v", p, err)
		}
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	root := t.TempDir()
	svc, err := NewWithProductControlDataRoot(logger, nil, filepath.Join(root, "local.json"), 0, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	// Copy managed ffmpeg/ffprobe into an isolated temp directory so we can also
	// test on-disk binary tampering without mutating the source installation.
	codecRoot := filepath.Join(root, "dependencies", "media-codec", "ffmpeg-9.0.2-windows-amd64")
	capturedFFmpeg := filepath.Join(codecRoot, "bin", "ffmpeg.exe")
	capturedFFprobe := filepath.Join(codecRoot, "bin", "ffprobe.exe")
	copyFileForLocalServiceTest(t, srcFFmpeg, capturedFFmpeg)
	copyFileForLocalServiceTest(t, srcFFprobe, capturedFFprobe)
	ffmpegSHA := sha256FileForLocalServiceTest(t, capturedFFmpeg)
	ffprobeSHA := sha256FileForLocalServiceTest(t, capturedFFprobe)

	spyMgr := &spyMediaCodecEngineManager{
		mockEngineManager: &mockEngineManager{},
		ffmpegPath:        capturedFFmpeg,
		ffprobePath:       capturedFFprobe,
	}
	svc.SetEngineManager(spyMgr)

	platform := localRuntimeGOOS + "/" + localRuntimeGOARCH
	codecEnvKey := localEnvironmentKey(localEnvironmentFamilyMediaCodec, engine.MediaCodecDependencyID, "", platform, svc.runtimeDataRoot)
	codecRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID:          "media-codec-captured-rec",
		DependencyFamily:  localEnvironmentFamilyMediaCodec,
		DependencyID:      engine.MediaCodecDependencyID,
		EnvironmentKey:    codecEnvKey,
		CanonicalRoot:     codecRoot,
		Version:           "9.0.2-gyan",
		VerifiedArtifacts: []string{capturedFFmpeg, capturedFFprobe},
		SelectedConsumers: []string{"media-codec"},
		Hashes: map[string]string{
			"bin/ffmpeg.exe":  ffmpegSHA,
			"bin/ffprobe.exe": ffprobeSHA,
		},
	})
	svc.upsertLocalEnvironmentSelectedSourceRecord(codecRecord)

	sherpaIdentity, err := engine.SherpaPackageForPlatform(platform)
	if err != nil {
		t.Fatal(err)
	}
	sherpaPrimary := filepath.Join(srcSherpaRoot, sherpaIdentity.PrimaryLibraryName)
	sherpaEnvKey := localEnvironmentKey(localEnvironmentFamilyNativeSherpaONNX, sherpaONNXPackageDependencyID, "", platform, svc.runtimeDataRoot)
	sherpaRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID:          "sherpa-captured-rec",
		DependencyFamily:  localEnvironmentFamilyNativeSherpaONNX,
		DependencyID:      sherpaONNXPackageDependencyID,
		EnvironmentKey:    sherpaEnvKey,
		CanonicalRoot:     srcSherpaRoot,
		Version:           engine.SherpaPackageSelectedSourceVersion,
		VerifiedArtifacts: []string{sherpaPrimary, filepath.Join(srcSherpaRoot, sherpaIdentity.PairedORTName)},
		SelectedConsumers: []string{sherpaSpeakerEmbedCPUConsumerID},
		Hashes: map[string]string{
			"archive_sha256":     sherpaIdentity.ArchiveSHA256,
			"ort_archive_sha256": sherpaIdentity.ORTArchiveSHA256,
			"package_digest":     engine.SherpaPackageCompositeDigest(sherpaIdentity),
		},
	})
	svc.upsertLocalEnvironmentSelectedSourceRecord(sherpaRecord)

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	// Admission capture: resolves Sherpa + media-codec once at admission.
	profile := &runtimev1.LocalDeviceProfile{Os: localRuntimeGOOS, Arch: localRuntimeGOARCH}
	sherpaDeps, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(ctx, capabilitydriver.SpeakerEmbedContract, capabilitydriver.SherpaSpeakerEmbedDriver{}, nil, profile)
	if err != nil {
		t.Fatalf("resolve sherpa deps: %v", err)
	}
	codecDep, err := svc.captureLlamaMediaCodecSource(ctx)
	if err != nil {
		t.Fatalf("capture media-codec source: %v", err)
	}
	if spyMgr.resolveCalls.Load() != 1 {
		t.Fatalf("expected exactly 1 ResolveMediaCodecDependency call during admission, got %d", spyMgr.resolveCalls.Load())
	}

	// Generate a 3GP/AAC sample so execution MUST actually invoke ffmpeg (cannot take WAV fast path).
	sample3GP := filepath.Join(root, "speaker-a.3gp")
	if out, err := exec.Command(capturedFFmpeg, "-nostdin", "-v", "error", "-y", "-i", srcSpeakerWAV, "-c:a", "aac", "-b:a", "64k", "-f", "3gp", sample3GP).CombinedOutput(); err != nil {
		t.Fatalf("encode 3GP sample: %v (%s)", err, string(out))
	}
	sample3GPBytes, err := os.ReadFile(sample3GP)
	if err != nil {
		t.Fatal(err)
	}
	modelSHA := sha256FileForLocalServiceTest(t, srcSpeakerONNX)

	depInputs := make([]capabilitydriver.InvocationExactDependencySource, 0, len(sherpaDeps)+1)
	for _, d := range append(sherpaDeps, codecDep) {
		depInputs = append(depInputs, capabilitydriver.InvocationExactDependencySource{
			DependencyFamily:       d.DependencyFamily,
			DependencyID:           d.DependencyID,
			ConsumerScope:          d.ConsumerScope,
			SelectedSourceRecordID: d.SelectedSourceRecordID,
			CanonicalRoot:          d.CanonicalRoot,
			Version:                d.Version,
			VerifiedArtifacts:      append([]string(nil), d.VerifiedArtifacts...),
			Hashes:                 cloneStringMap(d.Hashes),
		})
	}
	plan, err := (capabilitydriver.SherpaSpeakerEmbedDriver{}).PlanSpeakerEmbeddingInvocation(capabilitydriver.SpeakerEmbeddingInvocationInput{
		RecipeID: capabilitydriver.SherpaSpeakerEmbedRecipeID,
		Request:  &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/3gpp"},
		Bindings: []capabilitydriver.InvocationExactBinding{{
			RequirementID:     capabilitydriver.SpeakerEncoderSlot,
			ModelAssetID:      "speaker-captured-model",
			AbsolutePath:      srcSpeakerONNX,
			BundleDir:         filepath.Dir(srcSpeakerONNX),
			DeclaredFiles:     []string{filepath.Base(srcSpeakerONNX)},
			VerifiedContentID: "sha256:" + modelSHA,
			EntrySHA256:       modelSHA,
		}},
		DependencySources: depInputs,
		AudioBytes:        sample3GPBytes,
		MIMEType:          "audio/3gpp",
		Dimension:         512,
	})
	if err != nil {
		t.Fatalf("PlanSpeakerEmbeddingInvocation: %v", err)
	}

	// Mutate live media-codec selected-source AFTER Job capture: mark unavailable/broken
	// and make live ResolveMediaCodecDependency fail.
	repairRecord := codecRecord
	repairRecord.SourceKind = localEnvironmentSourceUnavailable
	repairRecord.CanonicalRoot = filepath.Join(root, "replaced-broken-codec")
	svc.upsertLocalEnvironmentSelectedSourceRecord(repairRecord)
	spyMgr.failResolve.Store(true)

	// New admission MUST now fail closed with AI_MEDIA_CODEC_UNAVAILABLE.
	if _, err := svc.captureLlamaMediaCodecSource(ctx); err == nil {
		t.Fatal("new admission succeeded after live media-codec entered repair")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE {
		t.Fatalf("new admission error reason = %v, want AI_MEDIA_CODEC_UNAVAILABLE (err=%v)", reason, err)
	}

	callsBeforeExec := spyMgr.resolveCalls.Load()

	// Build nimi binary so the supervised sherpa-worker executes for real.
	nimiBin := filepath.Join(root, "nimi.exe")
	buildCmd := exec.Command("go", "build", "-o", nimiBin, "../../../cmd/nimi")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("build nimi binary for sherpa-worker: %v\n%s", err, string(out))
	}
	mgr, err := engine.NewManager(logger, engine.ManagedRoots{
		Environments: filepath.Join(root, "environments"),
		Dependencies: filepath.Join(root, "dependencies"),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	mgr.SetRuntimeWorkRoot(filepath.Join(root, "work"))
	host := engine.NewSpeakerEmbeddingExecutionHost(mgr)
	workerClient := sherpaworker.NewClient(sherpaworker.ClientConfig{
		ExecutablePath:    nimiBin,
		CommandArgsPrefix: []string{"sherpa-worker"},
		StartupTimeout:    15 * time.Second,
	})
	host.SetWorkerClient(workerClient)
	defer func() {
		if err := workerClient.Close(); err != nil {
			t.Errorf("close sherpa worker client: %v", err)
		}
		_ = mgr.StopAll(context.Background())
	}()

	// (a) Already-captured Job MUST execute cleanly using its captured ffmpeg/ffprobe
	//     binaries with ZERO calls to live ResolveMediaCodecDependency.
	res, err := host.ExecuteSpeakerEmbedding(ctx, plan, nil)
	if err != nil {
		t.Fatalf("captured Job failed after live media-codec entered repair: %v", err)
	}
	if err := localexecution.ValidateSpeakerEmbeddingResult(res, 512, false); err != nil {
		t.Fatalf("invalid speaker vector: %v", err)
	}
	if gotCalls := spyMgr.resolveCalls.Load(); gotCalls != callsBeforeExec {
		t.Fatalf("execution reread live ResolveMediaCodecDependency %d times, want 0", gotCalls-callsBeforeExec)
	}

	// (b) Tampering with the captured ffmpeg binary on disk MUST fail closed with FailureContentMismatch.
	if err := os.WriteFile(capturedFFmpeg, []byte("tampered-ffmpeg-bytes"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := host.ExecuteSpeakerEmbedding(ctx, plan, nil); localexecution.FailureKindOf(err) != localexecution.FailureContentMismatch {
		t.Fatalf("tampered captured ffmpeg failure kind = %q (%v), want content_mismatch", localexecution.FailureKindOf(err), err)
	}
}
