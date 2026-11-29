package localservice

import (
	"context"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func TestBasicPitchEnvironmentPlanBindsNativeONNXRuntimeAndMediaCodec(t *testing.T) {
	for _, host := range []*runtimev1.LocalDeviceProfile{
		{Os: "windows", Arch: "amd64", Gpu: &runtimev1.LocalGpuProfile{Available: true, Vendor: "nvidia"}},
		{Os: "darwin", Arch: "arm64", Gpu: &runtimev1.LocalGpuProfile{Available: true, Vendor: "apple"}},
	} {
		t.Run(host.Os, func(t *testing.T) {
			svc := newLocalEnvironmentTestService(t)
			defer svc.Close()
			svc.SetEngineManager(&mockEngineManager{})
			pack, consumer, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchDriver{}, localEnvironmentHostProfileFromDeviceProfile(host))
			if !ok || pack != "local-music-notes" || consumer != engine.ONNXRuntimeCPUConsumerID {
				t.Fatal("Basic Pitch environment target is unavailable", pack, consumer)
			}
			plan := resolveEnvironmentPlanForTest(t, svc, localEnvironmentPlanRequest{PackID: pack, ConsumerScope: consumer, HostProfile: host, RuntimeDataRoot: svc.runtimeDataRoot})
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
		})
	}
	if _, _, ok := localEnvironmentTargetForDriver(capabilitydriver.BasicPitchDriver{}, localEnvironmentHostProfileState{OS: "darwin", Arch: "amd64"}); ok {
		t.Fatal("unadmitted Intel Mac environment plan")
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
