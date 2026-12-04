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

func TestLocalEnvironmentPlanRoutesSherpaSpeakerEmbedAndDiarizedWhisperOnDarwinArm64(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	root := t.TempDir()
	svc, err := NewWithProductControlDataRoot(logger, nil, filepath.Join(root, "local.json"), 0, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	macHost := &runtimev1.LocalDeviceProfile{
		Os:   "darwin",
		Arch: "arm64",
		Gpu:  &runtimev1.LocalGpuProfile{Available: true, Vendor: "apple", Model: "Apple M4 Max"},
	}

	// 1. Speaker embedding on darwin/arm64 routes to native Sherpa-ONNX + media-codec.
	embedPack, embedConsumer, ok := localEnvironmentTargetForDriver(capabilitydriver.SherpaSpeakerEmbedDriver{}, localEnvironmentHostProfileFromDeviceProfile(macHost))
	if !ok || embedPack != sherpaSpeakerEmbedPackID || embedConsumer != sherpaSpeakerEmbedCPUConsumerID {
		t.Fatalf("localEnvironmentTargetForDriver(SherpaSpeakerEmbedDriver, darwin/arm64) = (%q, %q, %v), want (%q, %q, true)", embedPack, embedConsumer, ok, sherpaSpeakerEmbedPackID, sherpaSpeakerEmbedCPUConsumerID)
	}
	embedPlan, err := svc.resolveLocalEnvironmentPlan(context.Background(), localEnvironmentPlanRequest{
		PackID:            embedPack,
		ConsumerScope:     embedConsumer,
		HostProfile:       macHost,
		RuntimeDataRoot:   root,
		IncludeMediaCodec: true,
	})
	if err != nil {
		t.Fatalf("resolveLocalEnvironmentPlan(speaker embed darwin/arm64): %v", err)
	}
	if len(embedPlan.Dependencies) != 2 {
		t.Fatalf("expected 2 dependencies for darwin/arm64 speaker embed, got %d: %+v", len(embedPlan.Dependencies), embedPlan.Dependencies)
	}
	for _, dep := range embedPlan.Dependencies {
		if dep.State == localEnvironmentStateUnsupported {
			t.Fatalf("darwin/arm64 speaker embed dependency unexpectedly unsupported: %+v", dep)
		}
	}

	// 2. Diarized Faster Whisper on darwin/arm64 routes to Faster Whisper CPU + Sherpa-ONNX + media-codec.
	diarPack, diarConsumer, ok := localEnvironmentTargetForDriver(capabilitydriver.FasterWhisperSherpaDriver{}, localEnvironmentHostProfileFromDeviceProfile(macHost))
	if !ok || diarPack != sherpaSpeechDiarizedPackID || diarConsumer != sherpaWhisperDiarizationCPUConsumerID {
		t.Fatalf("localEnvironmentTargetForDriver(FasterWhisperSherpaDriver, darwin/arm64) = (%q, %q, %v), want (%q, %q, true)", diarPack, diarConsumer, ok, sherpaSpeechDiarizedPackID, sherpaWhisperDiarizationCPUConsumerID)
	}
	diarPlan, err := svc.resolveLocalEnvironmentPlan(context.Background(), localEnvironmentPlanRequest{
		PackID:            diarPack,
		ConsumerScope:     diarConsumer,
		HostProfile:       macHost,
		RuntimeDataRoot:   root,
		IncludeMediaCodec: true,
	})
	if err != nil {
		t.Fatalf("resolveLocalEnvironmentPlan(diarized whisper darwin/arm64): %v", err)
	}
	wantCPUWhisper, err := engine.ResolvePythonDependencyProfileIdentity(capabilitydriver.FasterWhisperCPUConsumerID, "darwin/arm64", "cpu")
	if err != nil {
		t.Fatal(err)
	}
	hasSherpa, hasCodec, hasWhisperCPU := false, false, false
	for _, dep := range diarPlan.Dependencies {
		if dep.State == localEnvironmentStateUnsupported {
			t.Fatalf("darwin/arm64 diarized Whisper dependency unexpectedly unsupported: %+v", dep)
		}
		if dep.DependencyFamily == localEnvironmentFamilyCUDA {
			t.Fatalf("darwin/arm64 diarized Whisper must NOT pull CUDA dependency: %+v", dep)
		}
		if dep.DependencyFamily == localEnvironmentFamilyNativeSherpaONNX && dep.DependencyID == sherpaONNXPackageDependencyID && dep.ConsumerScope == sherpaWhisperDiarizationCPUConsumerID {
			hasSherpa = true
		}
		if dep.DependencyFamily == localEnvironmentFamilyMediaCodec && dep.ConsumerScope == "media-codec" {
			hasCodec = true
		}
		if dep.DependencyFamily == localEnvironmentFamilyPythonPackageSet {
			if dep.DependencyID != wantCPUWhisper.DependencyID || dep.ConsumerScope != capabilitydriver.FasterWhisperCPUConsumerID {
				t.Fatalf("darwin/arm64 diarized Whisper package-set = (%s, %s), want (%s, %s)", dep.DependencyID, dep.ConsumerScope, wantCPUWhisper.DependencyID, capabilitydriver.FasterWhisperCPUConsumerID)
			}
			hasWhisperCPU = true
		}
	}
	if !hasSherpa || !hasCodec || !hasWhisperCPU {
		t.Fatalf("darwin/arm64 diarized Whisper plan incomplete (sherpa=%v codec=%v whisperCPU=%v): %+v", hasSherpa, hasCodec, hasWhisperCPU, diarPlan.Dependencies)
	}

	// 3. Unsupported host platform (linux/amd64) remains rejected cleanly.
	linuxHost := localEnvironmentHostProfileFromDeviceProfile(&runtimev1.LocalDeviceProfile{Os: "linux", Arch: "amd64"})
	if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.SherpaSpeakerEmbedDriver{}, linuxHost); ok {
		t.Fatal("linux/amd64 must remain unsupported for SherpaSpeakerEmbedDriver")
	}
	if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.FasterWhisperSherpaDriver{}, linuxHost); ok {
		t.Fatal("linux/amd64 must remain unsupported for FasterWhisperSherpaDriver")
	}
}

func TestExecuteNativeSherpaONNXEnvironmentDependencyJobBundledAndManaged(t *testing.T) {
	identity, err := engine.SherpaPackageForPlatform("darwin/arm64")
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	root := t.TempDir()
	bundledRoot := filepath.Join(root, "Nimi.app", "Contents", "Frameworks", "sherpa-onnx")
	bundledPrimary := filepath.Join(bundledRoot, identity.PrimaryLibraryName)
	bundledORT := filepath.Join(bundledRoot, identity.PairedORTName)
	bundledPaths := engine.InferencePackagePaths{
		Root:      bundledRoot,
		Binary:    bundledPrimary,
		PairedORT: bundledORT,
	}

	mockMgr := &mockEngineManager{
		engineBinaryDependencyStatus: &engine.EngineBinaryDependencyStatus{
			Engine:           string(engine.EngineSherpaONNX),
			Version:          engine.SherpaPackageVersion,
			BinaryPath:       bundledPrimary,
			SHA256:           identity.ArchiveSHA256,
			Platform:         "darwin/arm64",
			AssetName:        identity.AssetName,
			AcceleratorPlane: identity.AcceleratorPlane,
			Detail:           "Bundled sherpa-onnx CPU libraries verified",
		},
	}
	svc, err := NewWithProductControlDataRoot(logger, nil, filepath.Join(root, "local.json"), 0, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	svc.SetEngineManager(mockMgr)

	job := localEnvironmentDependencyJobState{
		DependencyFamily: localEnvironmentFamilyNativeSherpaONNX,
		DependencyID:     sherpaONNXPackageDependencyID,
		ConsumerScope:    sherpaSpeakerEmbedCPUConsumerID,
		EnvironmentKey:   localEnvironmentKey(localEnvironmentFamilyNativeSherpaONNX, sherpaONNXPackageDependencyID, "", "darwin/arm64", root),
	}

	// 1. Bundled signed macOS mode selects bundled source without download progress.
	var bundledStates []string
	bundledProgressCalls := 0
	bundledResult, err := svc.executeNativeSherpaONNXEnvironmentDependencyJobWithBundled(
		context.Background(),
		job,
		localEnvironmentDependencyJobProgressReporter{
			State:    func(state string) { bundledStates = append(bundledStates, state) },
			Progress: func(localEnvironmentDependencyJobProgress) { bundledProgressCalls++ },
		},
		bundledPaths,
		true,
	)
	if err != nil {
		t.Fatalf("bundled executeNativeSherpaONNXEnvironmentDependencyJob: %v", err)
	}
	if bundledResult.State != localEnvironmentStateReadyManaged || bundledResult.SourceKind != localEnvironmentSourceBundled {
		t.Fatalf("bundled result = (state=%q source=%q), want (ready_managed, bundled)", bundledResult.State, bundledResult.SourceKind)
	}
	if bundledResult.CanonicalRoot != bundledRoot {
		t.Fatalf("bundled CanonicalRoot = %q, want %q", bundledResult.CanonicalRoot, bundledRoot)
	}
	if !checkSyncArtifactSetsEqual(bundledResult.VerifiedArtifacts, []string{bundledPrimary, bundledORT}) {
		t.Fatalf("bundled VerifiedArtifacts = %v, want [%s %s]", bundledResult.VerifiedArtifacts, bundledPrimary, bundledORT)
	}
	if bundledProgressCalls != 0 {
		t.Fatalf("bundled Sherpa preparation reported %d download byte progress callbacks, want 0", bundledProgressCalls)
	}
	for _, state := range bundledStates {
		if state == localEnvironmentStateDownloading {
			t.Fatalf("bundled Sherpa preparation must not report downloading progress: %v", bundledStates)
		}
	}

	// Receipt classification, validation, and restoration mirror bundled ORT/MLX.
	receipt := localEnvironmentSelectedSourceRecordState{
		RecordID:          "selected-sherpa-bundled",
		DependencyFamily:  localEnvironmentFamilyNativeSherpaONNX,
		DependencyID:      sherpaONNXPackageDependencyID,
		EnvironmentKey:    job.EnvironmentKey,
		Version:           bundledResult.Version,
		SourceKind:        bundledResult.SourceKind,
		CanonicalRoot:     bundledResult.CanonicalRoot,
		VerifiedArtifacts: bundledResult.VerifiedArtifacts,
		Hashes:            bundledResult.Hashes,
	}
	if kind, ok := bundledInferenceReceiptKind(receipt); !ok || kind != engine.EngineSherpaONNX {
		t.Fatalf("bundledInferenceReceiptKind = (%q, %v), want (%q, true)", kind, ok, engine.EngineSherpaONNX)
	}
	if err := validateBundledInferenceReceiptWithPaths(receipt, bundledPaths); err != nil {
		t.Fatalf("validateBundledInferenceReceiptWithPaths: %v", err)
	}
	restored := applyBundledInferenceReceiptStatus(
		localEnvironmentSelectedSourceRecordState{
			RecordID:         receipt.RecordID,
			DependencyFamily: receipt.DependencyFamily,
			DependencyID:     receipt.DependencyID,
			EnvironmentKey:   receipt.EnvironmentKey,
			Version:          receipt.Version,
			SourceKind:       localEnvironmentSourceManaged,
		},
		engine.EngineSherpaONNX,
		bundledPaths,
		*mockMgr.engineBinaryDependencyStatus,
	)
	if restored.SourceKind != localEnvironmentSourceBundled || restored.CanonicalRoot != bundledRoot ||
		!checkSyncArtifactSetsEqual(restored.VerifiedArtifacts, []string{bundledPrimary, bundledORT}) ||
		restored.Hashes["archive_sha256"] != identity.ArchiveSHA256 ||
		restored.Hashes["ort_archive_sha256"] != identity.ORTArchiveSHA256 ||
		restored.Hashes["package_digest"] != engine.SherpaPackageCompositeDigest(identity) {
		t.Fatalf("restored bundled Sherpa receipt mismatch: %+v", restored)
	}

	// Bundled mode fails closed to repair_required if engine manager returns a non-bundled binary path.
	managedRoot := filepath.Join(root, "environments", "sherpa-onnx", engine.SherpaPackageVersion)
	managedPrimary := filepath.Join(managedRoot, identity.PrimaryLibraryName)
	mockMgr.engineBinaryDependencyStatus.BinaryPath = managedPrimary
	mismatchResult, err := svc.executeNativeSherpaONNXEnvironmentDependencyJobWithBundled(
		context.Background(),
		job,
		localEnvironmentDependencyJobProgressReporter{},
		bundledPaths,
		true,
	)
	if err != nil {
		t.Fatalf("bundled mismatch job returned unexpected error: %v", err)
	}
	if mismatchResult.State != localEnvironmentStateRepairRequired || mismatchResult.SourceKind != localEnvironmentSourceBundled {
		t.Fatalf("bundled path mismatch result = (state=%q source=%q), want (repair_required, bundled)", mismatchResult.State, mismatchResult.SourceKind)
	}

	// 2. Dev / non-bundled mode selects managed source and emits downloading progress.
	var managedStates []string
	managedResult, err := svc.executeNativeSherpaONNXEnvironmentDependencyJobWithBundled(
		context.Background(),
		job,
		localEnvironmentDependencyJobProgressReporter{
			State: func(state string) { managedStates = append(managedStates, state) },
		},
		engine.InferencePackagePaths{},
		false,
	)
	if err != nil {
		t.Fatalf("managed executeNativeSherpaONNXEnvironmentDependencyJob: %v", err)
	}
	if managedResult.State != localEnvironmentStateReadyManaged || managedResult.SourceKind != localEnvironmentSourceManaged {
		t.Fatalf("managed result = (state=%q source=%q), want (ready_managed, managed)", managedResult.State, managedResult.SourceKind)
	}
	if managedResult.CanonicalRoot != managedRoot {
		t.Fatalf("managed CanonicalRoot = %q, want %q", managedResult.CanonicalRoot, managedRoot)
	}
	sawDownloading := false
	for _, state := range managedStates {
		if state == localEnvironmentStateDownloading {
			sawDownloading = true
		}
	}
	if !sawDownloading {
		t.Fatalf("managed Sherpa preparation did not report downloading progress: %v", managedStates)
	}
}
