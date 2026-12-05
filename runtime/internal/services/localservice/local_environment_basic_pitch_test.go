package localservice

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func TestBasicPitchEnvironmentPlanBindsNativeONNXRuntimeAndMediaCodec(t *testing.T) {
	winHost := &runtimev1.LocalDeviceProfile{Os: "windows", Arch: "amd64", Gpu: &runtimev1.LocalGpuProfile{Available: true, Vendor: "nvidia"}}
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()
	svc.SetEngineManager(&mockEngineManager{})
	pack, consumer, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchDriver{}, localEnvironmentHostProfileFromDeviceProfile(winHost))
	if !ok || pack != "local-music-notes" || consumer != engine.ONNXRuntimeCPUConsumerID {
		t.Fatal("Windows Basic Pitch ORT environment target is unavailable", pack, consumer)
	}
	plan := resolveEnvironmentPlanForTest(t, svc, localEnvironmentPlanRequest{PackID: pack, ConsumerScope: consumer, HostProfile: winHost, RuntimeDataRoot: svc.runtimeDataRoot})
	if plan.State == localEnvironmentStateUnsupported {
		t.Fatal("native ORT CPU plan is unsupported", plan)
	}
	ortDep := findLocalEnvironmentDependency(t, plan, localEnvironmentFamilyNativeONNXRuntime)
	if ortDep.DependencyID != engine.ONNXRuntimeDependencyID || ortDep.ConsumerScope != consumer || !ortDep.Required || ortDep.State == localEnvironmentStateUnsupported {
		t.Fatalf("native ORT package dependency not captured: %+v", ortDep)
	}
	codecDep := findLocalEnvironmentDependency(t, plan, localEnvironmentFamilyMediaCodec)
	if codecDep.DependencyID != engine.MediaCodecDependencyID || !codecDep.Required || codecDep.State == localEnvironmentStateUnsupported {
		t.Fatalf("managed media-codec dependency not captured: %+v", codecDep)
	}
	for _, dep := range plan.Dependencies {
		if dep.DependencyFamily == localEnvironmentFamilyCUDA ||
			dep.DependencyFamily == localEnvironmentFamilyPythonUV ||
			dep.DependencyFamily == localEnvironmentFamilyPythonRuntime ||
			dep.DependencyFamily == localEnvironmentFamilyPythonVenv ||
			dep.DependencyFamily == localEnvironmentFamilyPythonPackageSet ||
			dep.DependencyFamily == localEnvironmentFamilyPythonTorchWheel ||
			dep.DependencyFamily == localEnvironmentFamilyNativeAudioCPP {
			t.Fatal("unadmitted Python/CUDA/audio.cpp substrate in native ORT CPU plan", dep)
		}
	}
	for _, unsupported := range []localEnvironmentHostProfileState{
		{OS: "windows", Arch: "arm64"},
		{OS: "darwin", Arch: "amd64"},
	} {
		if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchDriver{}, unsupported); ok {
			t.Fatalf("unverified or unsupported host %+v admitted for native ORT Basic Pitch", unsupported)
		}
	}

	if pack, consumer, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchDriver{}, localEnvironmentHostProfileState{OS: "darwin", Arch: "arm64"}); !ok || pack != "local-music-notes" || consumer != engine.ONNXRuntimeCPUConsumerID {
		t.Fatalf("Apple Silicon Basic Pitch native environment unavailable: %q %q", pack, consumer)
	}
}

func TestExecuteNativeONNXRuntimeEnvironmentDependencyJobAndCheckSyncMaterial(t *testing.T) {
	platform := localRuntimeGOOS + "/" + localRuntimeGOARCH
	identity, err := engine.ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("ONNX Runtime native package not admitted on %s: %v", platform, err)
	}
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()

	ortDir := filepath.Join(svc.runtimeDataRoot, "engines", "onnxruntime", engine.ONNXRuntimePackageVersion)
	libPath := filepath.Join(ortDir, identity.LibraryName)
	envKey := localEnvironmentKey(localEnvironmentFamilyNativeONNXRuntime, engine.ONNXRuntimeDependencyID, "", platform, svc.runtimeDataRoot)
	mgr := &mockEngineManager{
		engineBinaryDependencyStatus: &engine.EngineBinaryDependencyStatus{
			Engine:           "onnxruntime",
			Version:          engine.ONNXRuntimePackageVersion,
			BinaryPath:       libPath,
			BinarySizeBytes:  identity.ArchiveBytes,
			SHA256:           identity.ArchiveSHA256,
			Platform:         identity.Platform,
			AssetName:        identity.AssetName,
			AcceleratorPlane: identity.AcceleratorPlane,
			Detail:           "ONNX Runtime verified",
		},
	}
	svc.SetEngineManager(mgr)

	res, err := svc.executeNativeONNXRuntimeEnvironmentDependencyJob(context.Background(), localEnvironmentDependencyJobState{
		DependencyFamily: localEnvironmentFamilyNativeONNXRuntime,
		DependencyID:     engine.ONNXRuntimeDependencyID,
		ConsumerScope:    engine.ONNXRuntimeCPUConsumerID,
		EnvironmentKey:   envKey,
	}, localEnvironmentDependencyJobProgressReporter{})
	if err != nil {
		t.Fatalf("executeNativeONNXRuntimeEnvironmentDependencyJob: %v", err)
	}
	if res.State != localEnvironmentStateReadyManaged || res.CanonicalRoot != ortDir || res.Version != engine.ONNXRuntimeSelectedSourceVersion {
		t.Fatalf("unexpected ORT dependency job result: %+v", res)
	}
	if res.Hashes["archive_sha256"] != identity.ArchiveSHA256 || res.Hashes["library_sha256"] != identity.ExpectedFileSHA256[identity.LibraryName] {
		t.Fatalf("missing ORT hashes in job result: %+v", res.Hashes)
	}

	// Verify Check & Sync native engine material matches the promoted record.
	locator, ok := localEnvironmentOwnerRelativeLocator(svc.runtimeDataRoot, libPath)
	if !ok {
		t.Fatalf("failed to compute owner-relative locator for %s", libPath)
	}
	record := localEnvironmentSelectedSourceRecordState{
		DependencyFamily:  localEnvironmentFamilyNativeONNXRuntime,
		DependencyID:      engine.ONNXRuntimeDependencyID,
		EnvironmentKey:    envKey,
		SourceKind:        localEnvironmentSourceManaged,
		CanonicalRoot:     ortDir,
		Version:           res.Version,
		VerifiedArtifacts: res.VerifiedArtifacts,
		SelectedConsumers: res.SelectedConsumers,
		Hashes:            res.Hashes,
	}
	matched := productControlCheckSyncNativeEngineMaterial(record, []engine.ManagedEnvironmentCheckResult{{
		Kind:         "engine_package",
		Reference:    string(engine.EngineONNXRuntime) + "/" + engine.ONNXRuntimePackageVersion,
		Locator:      locator,
		Status:       "available",
		Reason:       "ENGINE_REGISTRY_REUSED",
		EngineSHA256: identity.ArchiveSHA256,
	}}, svc.runtimeDataRoot)
	if matched == nil || matched.Status != "available" {
		t.Fatalf("expected Check & Sync ORT material match, got: %+v", matched)
	}

	// Mismatched archive SHA-256 must fail closed as repair_required.
	mgr.engineBinaryDependencyStatus.SHA256 = "0000000000000000000000000000000000000000000000000000000000000000"
	badRes, err := svc.executeNativeONNXRuntimeEnvironmentDependencyJob(context.Background(), localEnvironmentDependencyJobState{
		DependencyFamily: localEnvironmentFamilyNativeONNXRuntime,
		DependencyID:     engine.ONNXRuntimeDependencyID,
		ConsumerScope:    engine.ONNXRuntimeCPUConsumerID,
		EnvironmentKey:   envKey,
	}, localEnvironmentDependencyJobProgressReporter{})
	if err != nil {
		t.Fatalf("unexpected error on hash mismatch: %v", err)
	}
	if badRes.State != localEnvironmentStateRepairRequired {
		t.Fatalf("expected repair_required on archive SHA mismatch, got: %+v", badRes)
	}
}

type basicPitchAdmissionMockManager struct {
	*mockEngineManager
	ffmpegPath  string
	ffprobePath string
	codecErr    error
}

func (m *basicPitchAdmissionMockManager) ResolveMediaCodecDependency(context.Context) (string, string, error) {
	if m.codecErr != nil {
		return "", "", m.codecErr
	}
	return m.ffmpegPath, m.ffprobePath, nil
}

func TestONNXAdmissionsCaptureTheSelectedConsumersDependencies(t *testing.T) {
	setLocalRuntimePlatformForTest(t, "windows", "amd64")
	platform := localRuntimeGOOS + "/" + localRuntimeGOARCH
	identity, err := engine.ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		t.Skipf("ONNX Runtime native package not admitted on %s: %v", platform, err)
	}
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()

	ortDir := filepath.Join(svc.runtimeDataRoot, "engines", "onnxruntime", engine.ONNXRuntimePackageVersion)
	libPath := filepath.Join(ortDir, identity.LibraryName)
	if err := os.MkdirAll(ortDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(libPath, []byte("ort-lib"), 0o755); err != nil {
		t.Fatal(err)
	}

	codecRoot := filepath.Join(svc.runtimeDataRoot, "dependencies", "media-codec", "ffmpeg-test")
	codecBinDir := filepath.Join(codecRoot, "bin")
	if err := os.MkdirAll(codecBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	ffmpegPath := filepath.Join(codecBinDir, "ffmpeg")
	ffprobePath := filepath.Join(codecBinDir, "ffprobe")
	if localRuntimeGOOS == "windows" {
		ffmpegPath += ".exe"
		ffprobePath += ".exe"
	}
	if err := os.WriteFile(ffmpegPath, []byte("ffmpeg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ffprobePath, []byte("ffprobe"), 0o755); err != nil {
		t.Fatal(err)
	}

	mgr := &basicPitchAdmissionMockManager{
		mockEngineManager: &mockEngineManager{},
		ffmpegPath:        ffmpegPath,
		ffprobePath:       ffprobePath,
	}
	svc.SetEngineManager(mgr)

	ortEnvKey := localEnvironmentKey(localEnvironmentFamilyNativeONNXRuntime, engine.ONNXRuntimeDependencyID, "", platform, svc.runtimeDataRoot)
	ortRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID:          "ort-selected",
		DependencyFamily:  localEnvironmentFamilyNativeONNXRuntime,
		DependencyID:      engine.ONNXRuntimeDependencyID,
		EnvironmentKey:    ortEnvKey,
		CanonicalRoot:     ortDir,
		Version:           engine.ONNXRuntimeSelectedSourceVersion,
		VerifiedArtifacts: []string{libPath},
		SelectedConsumers: []string{engine.ONNXRuntimeCPUConsumerID},
		Hashes: map[string]string{
			"archive_sha256": identity.ArchiveSHA256,
			"library_sha256": identity.ExpectedFileSHA256[identity.LibraryName],
		},
	})
	svc.upsertLocalEnvironmentSelectedSourceRecord(ortRecord)

	bpIdentity := (&capabilitydriver.Identity{
		ImplementationID: capabilitydriver.BasicPitchImplementationID,
		DriverID:         capabilitydriver.BasicPitchDriverID,
		DriverDialect:    capabilitydriver.BasicPitchDriverDialect,
	}).Proto()
	profile := &runtimev1.LocalDeviceProfile{Os: localRuntimeGOOS, Arch: localRuntimeGOARCH}

	// Without media-codec ready, Basic Pitch admission must fail closed with AI_MEDIA_CODEC_UNAVAILABLE.
	if _, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilitydriver.MusicTranscribeCapabilityContract, capabilitydriver.BasicPitchDriver{}, bpIdentity, profile); err == nil {
		t.Fatal("Basic Pitch admitted without verified media-codec")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_CODEC_UNAVAILABLE {
		t.Fatalf("missing media-codec reason = %v, want AI_MEDIA_CODEC_UNAVAILABLE (err=%v)", reason, err)
	}

	// Once media-codec is ready and verified, admission succeeds and captures BOTH ORT and media-codec.
	codecEnvKey := localEnvironmentKey(localEnvironmentFamilyMediaCodec, engine.MediaCodecDependencyID, "", platform, svc.runtimeDataRoot)
	codecRelPrefix := "bin/"
	codecSuffix := ""
	if localRuntimeGOOS == "windows" {
		codecSuffix = ".exe"
	}
	codecRecord := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID:          "media-codec-selected",
		DependencyFamily:  localEnvironmentFamilyMediaCodec,
		DependencyID:      engine.MediaCodecDependencyID,
		EnvironmentKey:    codecEnvKey,
		CanonicalRoot:     codecRoot,
		Version:           "ffmpeg-9.0.2",
		VerifiedArtifacts: []string{ffmpegPath, ffprobePath},
		SelectedConsumers: []string{"media-codec"},
		Hashes: map[string]string{
			codecRelPrefix + "ffmpeg" + codecSuffix:  strings.Repeat("1", 64),
			codecRelPrefix + "ffprobe" + codecSuffix: strings.Repeat("2", 64),
		},
	})
	svc.upsertLocalEnvironmentSelectedSourceRecord(codecRecord)

	sources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilitydriver.MusicTranscribeCapabilityContract, capabilitydriver.BasicPitchDriver{}, bpIdentity, profile)
	if err != nil {
		t.Fatalf("Basic Pitch admission with ORT + media-codec failed: %v", err)
	}
	if len(sources) != 2 {
		t.Fatalf("expected 2 dependency sources (onnxruntime + media-codec), got %d: %+v", len(sources), sources)
	}
	if sources[0].DependencyFamily != localEnvironmentFamilyNativeONNXRuntime || sources[1].DependencyFamily != localEnvironmentFamilyMediaCodec {
		t.Fatalf("unexpected dependency sources order/families: %+v", sources)
	}
	if mgr.verifyEngineBinaryDependencyCalls != 2 {
		t.Fatalf("expected 2 fresh ORT owner verification calls across both admissions, got %d", mgr.verifyEngineBinaryDependencyCalls)
	}

	imageDriver := capabilitydriver.ONNXImageDriver{}
	imageID := imageDriver.Identity()
	if _, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilitydriver.MaterialNormalsContract, imageDriver, imageID.Proto(), profile); err == nil {
		t.Fatal("image analysis admitted ORT selected only for music transcription")
	}
	ortRecord.SelectedConsumers = append(ortRecord.SelectedConsumers, engine.ONNXRuntimeImageConsumerID)
	svc.upsertLocalEnvironmentSelectedSourceRecord(ortRecord)
	for _, driver := range []capabilitydriver.ONNXImageDriver{{Hand: true}, {}} {
		contract := capabilitydriver.MaterialNormalsContract
		if driver.Hand {
			contract = capabilitydriver.HandLandmarksContract
		}
		identity := driver.Identity()
		sources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), contract, driver, identity.Proto(), profile)
		if err != nil || len(sources) != 1 || sources[0].ConsumerScope != engine.ONNXRuntimeImageConsumerID ||
			sources[0].SelectedSourceRecordID != ortRecord.RecordID || sources[0].Hashes["library_sha256"] != ortRecord.Hashes["library_sha256"] {
			t.Fatalf("%s captured dependencies: %+v, error: %v", contract, sources, err)
		}
	}

	// Document layout uses its own ORT consumer (onnxruntime.document), isolated from music/image ORT consumers.
	layoutDriver := capabilitydriver.LayoutDriver
	if _, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), layoutDriver.Contract, layoutDriver, layoutDriver.Identity.Proto(), profile); err == nil {
		t.Fatal("document.layout admitted ORT selected only for music/image consumers")
	}
	ortRecord.SelectedConsumers = append(ortRecord.SelectedConsumers, engine.ONNXRuntimeDocumentConsumerID)
	svc.upsertLocalEnvironmentSelectedSourceRecord(ortRecord)
	docSources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), layoutDriver.Contract, layoutDriver, layoutDriver.Identity.Proto(), profile)
	if err != nil || len(docSources) != 1 || docSources[0].DependencyFamily != localEnvironmentFamilyNativeONNXRuntime ||
		docSources[0].ConsumerScope != engine.ONNXRuntimeDocumentConsumerID ||
		docSources[0].SelectedSourceRecordID != ortRecord.RecordID ||
		docSources[0].Hashes["library_sha256"] != ortRecord.Hashes["library_sha256"] {
		t.Fatalf("document.layout captured dependencies: %+v, error: %v", docSources, err)
	}
}

func TestDocumentLayoutEnvironmentPlanGateAndNativeJobSplitFromOCR(t *testing.T) {
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()
	svc.SetEngineManager(&mockEngineManager{})

	for _, host := range []*runtimev1.LocalDeviceProfile{
		{Os: "windows", Arch: "amd64"},
		{Os: "darwin", Arch: "arm64"},
	} {
		hostState := localEnvironmentHostProfileFromDeviceProfile(host)
		layoutPack, layoutConsumer, ok := localEnvironmentTargetForDriver(capabilitydriver.LayoutDriver, hostState)
		if !ok || layoutPack != "local-document-layout" || layoutConsumer != engine.ONNXRuntimeDocumentConsumerID {
			t.Fatalf("LayoutDriver target on %s/%s = (%q, %q, %v)", host.Os, host.Arch, layoutPack, layoutConsumer, ok)
		}
		ocrPack, ocrConsumer, ok := localEnvironmentTargetForDriver(capabilitydriver.OCRDriver, hostState)
		if !ok || ocrPack != "local-document" || ocrConsumer != engine.DocumentConsumerID {
			t.Fatalf("OCRDriver target on %s/%s = (%q, %q, %v)", host.Os, host.Arch, ocrPack, ocrConsumer, ok)
		}

		plan := resolveEnvironmentPlanForTest(t, svc, localEnvironmentPlanRequest{
			PackID:          layoutPack,
			ConsumerScope:   layoutConsumer,
			HostProfile:     host,
			RuntimeDataRoot: svc.runtimeDataRoot,
		})
		if plan.State == localEnvironmentStateUnsupported || len(plan.Dependencies) != 1 {
			t.Fatalf("unexpected local-document-layout plan on %s/%s: %+v", host.Os, host.Arch, plan)
		}
		ortDep := findLocalEnvironmentDependency(t, plan, localEnvironmentFamilyNativeONNXRuntime)
		if ortDep.DependencyID != engine.ONNXRuntimeDependencyID || ortDep.ConsumerScope != engine.ONNXRuntimeDocumentConsumerID || !ortDep.Required {
			t.Fatalf("unexpected local-document-layout ORT dep: %+v", ortDep)
		}

		gate, err := svc.resolveLocalEnvironmentConsumerActivationGate(context.Background(), localEnvironmentConsumerActivationGateRequest{
			ConsumerID:      engine.ONNXRuntimeDocumentConsumerID,
			HostProfile:     host,
			RuntimeDataRoot: svc.runtimeDataRoot,
		})
		if err != nil || gate.PackID != "local-document-layout" || gate.State == localEnvironmentActivationStateUnsupported {
			t.Fatalf("activation gate for %s on %s/%s: gate=%+v err=%v", engine.ONNXRuntimeDocumentConsumerID, host.Os, host.Arch, gate, err)
		}
	}

	for _, unsupported := range []localEnvironmentHostProfileState{
		{OS: "linux", Arch: "amd64"},
		{OS: "darwin", Arch: "amd64"},
		{OS: "windows", Arch: "arm64"},
	} {
		if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.LayoutDriver, unsupported); ok {
			t.Fatalf("LayoutDriver admitted unsupported host %+v", unsupported)
		}
	}

	// Execute native ORT dependency job for onnxruntime.document consumer on supported host.
	platform := localRuntimeGOOS + "/" + localRuntimeGOARCH
	if identity, err := engine.ONNXRuntimePackageForPlatform(platform); err == nil {
		ortDir := filepath.Join(svc.runtimeDataRoot, "engines", "onnxruntime", engine.ONNXRuntimePackageVersion)
		libPath := filepath.Join(ortDir, identity.LibraryName)
		envKey := localEnvironmentKey(localEnvironmentFamilyNativeONNXRuntime, engine.ONNXRuntimeDependencyID, "", platform, svc.runtimeDataRoot)
		svc.SetEngineManager(&mockEngineManager{
			engineBinaryDependencyStatus: &engine.EngineBinaryDependencyStatus{
				Engine:           "onnxruntime",
				Version:          engine.ONNXRuntimePackageVersion,
				BinaryPath:       libPath,
				BinarySizeBytes:  identity.ArchiveBytes,
				SHA256:           identity.ArchiveSHA256,
				Platform:         identity.Platform,
				AssetName:        identity.AssetName,
				AcceleratorPlane: identity.AcceleratorPlane,
				Detail:           "ONNX Runtime verified",
			},
		})
		res, err := svc.executeNativeONNXRuntimeEnvironmentDependencyJob(context.Background(), localEnvironmentDependencyJobState{
			DependencyFamily: localEnvironmentFamilyNativeONNXRuntime,
			DependencyID:     engine.ONNXRuntimeDependencyID,
			ConsumerScope:    engine.ONNXRuntimeDocumentConsumerID,
			EnvironmentKey:   envKey,
		}, localEnvironmentDependencyJobProgressReporter{})
		if err != nil {
			t.Fatalf("executeNativeONNXRuntimeEnvironmentDependencyJob(onnxruntime.document): %v", err)
		}
		if res.State != localEnvironmentStateReadyManaged || len(res.SelectedConsumers) != 1 || res.SelectedConsumers[0] != engine.ONNXRuntimeDocumentConsumerID {
			t.Fatalf("unexpected document ORT dependency job result: %+v", res)
		}
	}
}
