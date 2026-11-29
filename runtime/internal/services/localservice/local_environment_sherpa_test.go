package localservice

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func TestLocalEnvironmentPlanRoutesSherpaSpeakerEmbedToNativePack(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	root := t.TempDir()
	svc, err := NewWithProductControlDataRoot(logger, nil, filepath.Join(root, "local.json"), 0, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	nvidiaHost := &runtimev1.LocalDeviceProfile{
		Os:   "windows",
		Arch: "amd64",
		Gpu:  &runtimev1.LocalGpuProfile{Available: true, Vendor: "nvidia", Model: "RTX 4090"},
	}
	packID, consumerID, ok := localEnvironmentTargetForDriver(capabilitydriver.SherpaSpeakerEmbedDriver{}, localEnvironmentHostProfileFromDeviceProfile(nvidiaHost))
	if !ok || packID != sherpaSpeakerEmbedPackID || consumerID != sherpaSpeakerEmbedCPUConsumerID {
		t.Fatalf("localEnvironmentTargetForDriver(SherpaSpeakerEmbedDriver) = (%q, %q, %v), want (%q, %q, true)", packID, consumerID, ok, sherpaSpeakerEmbedPackID, sherpaSpeakerEmbedCPUConsumerID)
	}

	plan, err := svc.resolveLocalEnvironmentPlan(context.Background(), localEnvironmentPlanRequest{
		PackID:            packID,
		ConsumerScope:     consumerID,
		HostProfile:       nvidiaHost,
		RuntimeDataRoot:   root,
		IncludeMediaCodec: true, // verify deduplication
	})
	if err != nil {
		t.Fatalf("resolveLocalEnvironmentPlan: %v", err)
	}
	if len(plan.Dependencies) != 2 {
		t.Fatalf("expected exactly 2 dependencies (sherpa-onnx + media-codec), got %d: %+v", len(plan.Dependencies), plan.Dependencies)
	}
	seenFamilies := map[string]localEnvironmentPlanDependency{}
	for _, dep := range plan.Dependencies {
		seenFamilies[dep.DependencyFamily] = dep
	}
	sherpaDep, hasSherpa := seenFamilies[localEnvironmentFamilyNativeSherpaONNX]
	codecDep, hasCodec := seenFamilies[localEnvironmentFamilyMediaCodec]
	if !hasSherpa || !hasCodec {
		t.Fatalf("speaker plan missing required native families: %+v", plan.Dependencies)
	}
	if sherpaDep.DependencyID != sherpaONNXPackageDependencyID || sherpaDep.ConsumerScope != sherpaSpeakerEmbedCPUConsumerID {
		t.Fatalf("unexpected sherpa dependency: %+v", sherpaDep)
	}
	if codecDep.ConsumerScope != "media-codec" {
		t.Fatalf("unexpected media-codec dependency: %+v", codecDep)
	}
}

func TestLocalEnvironmentPlanRoutesDiarizedWhisperToCPUPlanePlusSherpaOnCUDAHost(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	root := t.TempDir()
	svc, err := NewWithProductControlDataRoot(logger, nil, filepath.Join(root, "local.json"), 0, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	nvidiaHost := &runtimev1.LocalDeviceProfile{
		Os:   "windows",
		Arch: "amd64",
		Gpu:  &runtimev1.LocalGpuProfile{Available: true, Vendor: "nvidia", Model: "RTX 4090"},
	}
	packID, consumerID, ok := localEnvironmentTargetForDriver(capabilitydriver.FasterWhisperSherpaDriver{}, localEnvironmentHostProfileFromDeviceProfile(nvidiaHost))
	if !ok || packID != sherpaSpeechDiarizedPackID || consumerID != sherpaWhisperDiarizationCPUConsumerID {
		t.Fatalf("localEnvironmentTargetForDriver(FasterWhisperSherpaDriver) = (%q, %q, %v), want (%q, %q, true)", packID, consumerID, ok, sherpaSpeechDiarizedPackID, sherpaWhisperDiarizationCPUConsumerID)
	}

	plan, err := svc.resolveLocalEnvironmentPlan(context.Background(), localEnvironmentPlanRequest{
		PackID:            packID,
		ConsumerScope:     consumerID,
		HostProfile:       nvidiaHost,
		RuntimeDataRoot:   root,
		IncludeMediaCodec: true,
	})
	if err != nil {
		t.Fatalf("resolveLocalEnvironmentPlan: %v", err)
	}
	wantCPUWhisper, err := engine.ResolvePythonDependencyProfileIdentity(capabilitydriver.FasterWhisperCPUConsumerID, "windows/amd64", "cpu")
	if err != nil {
		t.Fatal(err)
	}

	hasSherpa := false
	hasCodec := false
	hasWhisperCPU := false
	for _, dep := range plan.Dependencies {
		if dep.DependencyFamily == localEnvironmentFamilyCUDA {
			t.Fatalf("diarized Whisper on NVIDIA host must NOT pull CUDA dependency: %+v", dep)
		}
		if dep.DependencyFamily == localEnvironmentFamilyNativeSherpaONNX && dep.DependencyID == sherpaONNXPackageDependencyID && dep.ConsumerScope == sherpaWhisperDiarizationCPUConsumerID {
			hasSherpa = true
		}
		if dep.DependencyFamily == localEnvironmentFamilyMediaCodec && dep.ConsumerScope == "media-codec" {
			hasCodec = true
		}
		if dep.DependencyFamily == localEnvironmentFamilyPythonPackageSet {
			if dep.DependencyID != wantCPUWhisper.DependencyID || dep.ConsumerScope != capabilitydriver.FasterWhisperCPUConsumerID {
				t.Fatalf("diarized Whisper package-set = (%s, %s), want CPU Faster Whisper (%s, %s)", dep.DependencyID, dep.ConsumerScope, wantCPUWhisper.DependencyID, capabilitydriver.FasterWhisperCPUConsumerID)
			}
			hasWhisperCPU = true
		}
		if dep.DependencyFamily == localEnvironmentFamilyPythonTorchWheel && dep.ConsumerScope != capabilitydriver.FasterWhisperCPUConsumerID+".cpu" {
			t.Fatalf("diarized Whisper torch wheel must stay on CPU plane, got %+v", dep)
		}
	}
	if !hasSherpa || !hasCodec || !hasWhisperCPU {
		t.Fatalf("diarized Whisper plan incomplete (sherpa=%v codec=%v whisperCPU=%v): %+v", hasSherpa, hasCodec, hasWhisperCPU, plan.Dependencies)
	}
}
