package engine

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

// This opt-in check invokes the real managed Sherpa-ONNX package materializer,
// managed media-codec preparation, exact captured model seal, supervised native
// worker and actual encoder.
func TestSpeakerEncoderActualManagedExecution(t *testing.T) {
	root := os.Getenv("NIMI_TEST_SPEAKER_LIVE_ROOT")
	model := os.Getenv("NIMI_TEST_SPEAKER_ONNX_PATH")
	audio := os.Getenv("NIMI_TEST_SPEAKER_AUDIO_PATH")
	if root == "" || model == "" || audio == "" {
		t.Skip("isolated real speaker inputs not supplied")
	}
	if !filepath.IsAbs(root) || !filepath.IsAbs(model) || !filepath.IsAbs(audio) {
		t.Fatal("live test inputs must be absolute")
	}
	manager, err := NewManager(slog.New(slog.NewTextHandler(io.Discard, nil)), ManagedRoots{Environments: filepath.Join(root, "environments"), Dependencies: filepath.Join(root, "dependencies")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	manager.SetRuntimeWorkRoot(filepath.Join(root, "work"))
	defer func() {
		if err := manager.StopAll(context.Background()); err != nil {
			t.Error(err)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	status, err := manager.EnsureEngineBinaryDependency(ctx, DefaultSherpaONNXConfig())
	if err != nil {
		t.Fatal(err)
	}
	codecStatus, err := manager.EnsureMediaCodecDependency(ctx)
	if err != nil {
		t.Fatal(err)
	}
	capturedCodec, _, err := capabilitydriver.CaptureMediaCodecInvocationPlan([]capabilitydriver.InvocationExactDependencySource{{
		DependencyFamily:       capabilitydriver.MediaCodecDependencyFamily,
		DependencyID:           capabilitydriver.MediaCodecDependencyID,
		ConsumerScope:          capabilitydriver.MediaCodecConsumerScope,
		SelectedSourceRecordID: "live-codec-record",
		CanonicalRoot:          codecStatus.CanonicalRoot,
		Version:                codecStatus.Version,
		VerifiedArtifacts:      codecStatus.VerifiedArtifacts,
		Hashes:                 codecStatus.Hashes,
	}})
	if err != nil {
		t.Fatal(err)
	}
	identity, err := SherpaPackageForPlatform("windows/amd64")
	if err != nil {
		t.Fatal(err)
	}
	digest, err := hashInvocationContentFileContext(ctx, model)
	if err != nil {
		t.Fatal(err)
	}
	audioBytes, err := os.ReadFile(audio)
	if err != nil {
		t.Fatal(err)
	}
	plan := &capabilitydriver.SpeakerEmbeddingInvocationPlan{
		Request:          &runtimev1.AudioSpeakerEmbedScenarioSpec{MimeType: "audio/wav"},
		PackageRoot:      filepath.Dir(status.BinaryPath),
		PackageVersion:   SherpaPackageSelectedSourceVersion,
		PackageDigest:    SherpaPackageCompositeDigest(identity),
		ArchiveSHA256:    identity.ArchiveSHA256,
		ORTArchiveSHA256: identity.ORTArchiveSHA256,
		PreprocessingID:  capabilitydriver.SherpaSpeakerEmbedPreprocessingID,
		MediaCodec:       capturedCodec,
		Binding: capabilitydriver.InvocationExactBinding{
			RequirementID: capabilitydriver.SpeakerEncoderSlot, ModelAssetID: "actual-input-model",
			AbsolutePath: model, BundleDir: filepath.Dir(model), DeclaredFiles: []string{filepath.Base(model)},
			VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
		},
		AudioBytes: audioBytes, MIMEType: "audio/wav", Dimension: 512,
	}
	host := NewSpeakerEmbeddingExecutionHost(manager)
	defer func() { _ = host.stop() }()
	result, err := host.ExecuteSpeakerEmbedding(ctx, plan, func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if err := localexecution.ValidateSpeakerEmbeddingResult(result, 512, false); err != nil {
		t.Fatal(err)
	}
	t.Logf("actual managed native speaker vector width=%d", len(result.GetVector().GetValues()))
}
