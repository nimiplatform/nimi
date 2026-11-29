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
		{OS: "darwin", Arch: "arm64"},
		{OS: "darwin", Arch: "amd64"},
	} {
		if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchDriver{}, unsupported); ok {
			t.Fatalf("unverified or unsupported host %+v admitted for native ORT Basic Pitch", unsupported)
		}
	}

	// macOS arm64 retains its official Python v2 path (music-basic-pitch-macos-cpu) until Apple Silicon ORT acceptance passes.
	macHost := &runtimev1.LocalDeviceProfile{Os: "darwin", Arch: "arm64", Gpu: &runtimev1.LocalGpuProfile{Available: true, Vendor: "apple"}}
	macPack, macConsumer, macOK := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchPythonDriver{}, localEnvironmentHostProfileFromDeviceProfile(macHost))
	if !macOK || macPack != "local-music-notes-python" || macConsumer != engine.BasicPitchConsumerID {
		t.Fatalf("macOS arm64 Python Basic Pitch environment target = (%q, %q, %v)", macPack, macConsumer, macOK)
	}
	macPlan := resolveEnvironmentPlanForTest(t, svc, localEnvironmentPlanRequest{PackID: macPack, ConsumerScope: macConsumer, HostProfile: macHost, RuntimeDataRoot: svc.runtimeDataRoot})
	if macPlan.State == localEnvironmentStateUnsupported {
		t.Fatalf("macOS arm64 Python Basic Pitch plan is unsupported: %+v", macPlan)
	}
	pkgDep := findLocalEnvironmentDependency(t, macPlan, localEnvironmentFamilyPythonPackageSet)
	if pkgDep.ConsumerScope != engine.BasicPitchConsumerID || !pkgDep.Required || pkgDep.State == localEnvironmentStateUnsupported {
		t.Fatalf("macOS Python Basic Pitch package-set dependency invalid: %+v", pkgDep)
	}
	for _, dep := range macPlan.Dependencies {
		if dep.DependencyFamily == localEnvironmentFamilyCUDA ||
			dep.DependencyFamily == localEnvironmentFamilyPythonTorchWheel ||
			dep.DependencyFamily == localEnvironmentFamilyNativeONNXRuntime ||
			dep.DependencyFamily == localEnvironmentFamilyNativeAudioCPP {
			t.Fatalf("unadmitted substrate in macOS Python Basic Pitch plan: %+v", dep)
		}
	}
	if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchPythonDriver{}, localEnvironmentHostProfileState{OS: "windows", Arch: "amd64"}); ok {
		t.Fatal("retired Windows Python Basic Pitch environment target was admitted")
	}
	if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchPythonDriver{}, localEnvironmentHostProfileState{OS: "darwin", Arch: "amd64"}); ok {
		t.Fatal("unsupported Intel Mac Python Basic Pitch environment target was admitted")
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

func TestBasicPitchAdmissionRequiresVerifiedONNXRuntimeAndMediaCodec(t *testing.T) {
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
}

func TestBasicPitchPythonAdmissionPreservesMacOSPathAndRejectsWindows(t *testing.T) {
	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()

	macProfile := &runtimev1.LocalDeviceProfile{Os: "darwin", Arch: "arm64"}
	winProfile := &runtimev1.LocalDeviceProfile{Os: "windows", Arch: "amd64"}
	pyIdentity := (&capabilitydriver.Identity{
		ImplementationID: capabilitydriver.BasicPitchPythonImplementationID,
		DriverID:         capabilitydriver.BasicPitchPythonDriverID,
		DriverDialect:    capabilitydriver.BasicPitchPythonDriverDialect,
	}).Proto()

	// Windows must fail closed even before looking up any Python profile.
	if _, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilitydriver.MusicTranscribeCapabilityContract, capabilitydriver.BasicPitchPythonDriver{}, pyIdentity, winProfile); err == nil {
		t.Fatal("retired Windows Python Basic Pitch admission unexpectedly succeeded")
	}

	// macOS arm64 admits the exact verified music-basic-pitch-macos-cpu package-set.
	identity, err := engine.ResolvePythonDependencyProfileIdentity(engine.BasicPitchConsumerID, "darwin/arm64", "cpu")
	if err != nil {
		t.Fatalf("ResolvePythonDependencyProfileIdentity(darwin/arm64): %v", err)
	}
	profileRoot := svc.managedPythonProfileRoot(identity.ProfileDigest)
	if err := os.MkdirAll(profileRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	staticFiles, err := engine.PythonDependencyProfileStaticFiles(engine.BasicPitchConsumerID, identity)
	if err != nil {
		t.Fatalf("PythonDependencyProfileStaticFiles: %v", err)
	}
	for _, file := range staticFiles {
		dst := filepath.Join(profileRoot, filepath.FromSlash(file.RelativePath))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dst, file.Content, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	interpreterPath := filepath.Join(profileRoot, "bin", "python")
	if err := os.MkdirAll(filepath.Dir(interpreterPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(interpreterPath, []byte("python"), 0o755); err != nil {
		t.Fatal(err)
	}
	envKey := localEnvironmentPythonProfileKey(localEnvironmentFamilyPythonPackageSet, identity.DependencyID, svc.localEnvironmentRuntimeDataRoot())
	record := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID:          "mac-basic-pitch-py-selected",
		DependencyFamily:  localEnvironmentFamilyPythonPackageSet,
		DependencyID:      identity.DependencyID,
		EnvironmentKey:    envKey,
		CanonicalRoot:     profileRoot,
		Version:           identity.ProfileDigest,
		VerifiedArtifacts: []string{interpreterPath, filepath.Join(profileRoot, "basic_pitch_driver.py")},
		Hashes:            pythonDependencyProfileHashes(identity),
		LastVerifiedAt:    "2026-11-29T00:00:00Z",
	})
	record.SelectedConsumers = nil
	record = svc.upsertLocalEnvironmentSelectedSourceRecord(record)
	svc.mu.Lock()
	svc.localEnvironmentDependencyJobs["job-mac-basic-pitch-py"] = localEnvironmentDependencyJobState{
		JobID:                  "job-mac-basic-pitch-py",
		DependencyFamily:       localEnvironmentFamilyPythonPackageSet,
		DependencyID:           identity.DependencyID,
		ConsumerScope:          engine.BasicPitchConsumerID,
		EnvironmentKey:         envKey,
		State:                  localEnvironmentStateReadyManaged,
		SourceKind:             localEnvironmentSourceManaged,
		CanonicalRoot:          profileRoot,
		SelectedSourceRecordID: record.RecordID,
		UpdatedAt:              "2026-11-29T00:00:00Z",
	}
	svc.mu.Unlock()

	sources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithContextAndProfile(context.Background(), capabilitydriver.MusicTranscribeCapabilityContract, capabilitydriver.BasicPitchPythonDriver{}, pyIdentity, macProfile)
	if err != nil {
		_, _, ok, detail := svc.selectedPythonPackageSetSourceForConsumerOnHost(engine.BasicPitchConsumerID, func(root string) string { return filepath.Join(root, "basic_pitch_driver.py") }, macProfile)
		t.Fatalf("macOS arm64 Python Basic Pitch admission failed (ok=%v detail=%q): %v", ok, detail, err)
	}
	if len(sources) != 1 || sources[0].DependencyFamily != localEnvironmentFamilyPythonPackageSet || sources[0].ConsumerScope != engine.BasicPitchConsumerID || sources[0].CanonicalRoot != profileRoot {
		t.Fatalf("unexpected macOS Python Basic Pitch dependency sources: %+v", sources)
	}
}
