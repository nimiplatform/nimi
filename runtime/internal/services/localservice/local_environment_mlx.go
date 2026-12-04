// @nimi-authority: rule.nimi.runtime.local-compute.r110
package localservice

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

const (
	mlxVoxCPMPackID                 = "local-speech-voxcpm-mlx"
	localEnvironmentFamilyNativeMLX = capabilitydriver.VoxCPMMLXDependencyFamily
)

func (s *Service) executeMLXEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	parts := strings.Split(job.EnvironmentKey, "|")
	if len(parts) != 3 {
		return localEnvironmentDependencyJobResult{}, fmt.Errorf("invalid MLX dependency environment key")
	}
	platform := parts[2]
	if _, err := engine.MLXPackageForPlatform(platform); err != nil || job.DependencyID != engine.MLXDependencyID || job.ConsumerScope != capabilitydriver.VoxCPMMLXConsumerID {
		return localEnvironmentDependencyJobResult{State: localEnvironmentStateUnsupported, SourceKind: localEnvironmentSourceUnavailable, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, fmt.Errorf("Runtime engine manager is unavailable")
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	supply, err := mgr.EnsureEngineBinaryDependency(ctx, string(engine.EngineMLX), engine.MLXPackageVersion)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	runnerSHA := supply.PackageFileSHA256[engine.MLXRunnerExecutableName]
	metallibSHA := supply.PackageFileSHA256[engine.MLXMetallibFilename]
	if supply.Platform != platform || !filepath.IsAbs(supply.BinaryPath) || filepath.Base(supply.BinaryPath) != engine.MLXRunnerExecutableName ||
		len(runnerSHA) != 64 || len(metallibSHA) != 64 || len(supply.SHA256) != 64 {
		return localEnvironmentDependencyJobResult{}, fmt.Errorf("incomplete MLX package identity")
	}
	paths, ok := engine.BundledInferencePaths(engine.EngineMLX)
	if !ok {
		return localEnvironmentDependencyJobResult{}, fmt.Errorf("MLX package paths are unavailable")
	}
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceBundled,
		CanonicalRoot:         paths.Root,
		Version:               engine.MLXSelectedSourceVersion,
		CompatibilityEvidence: []string{engine.MLXRunnerProtocolVersion, "voxcpm2", "metal", supply.Detail},
		VerifiedArtifacts:     []string{supply.BinaryPath, paths.Metallib},
		Hashes:                map[string]string{"package_digest": supply.SHA256, "runner_sha256": runnerSHA, "metallib_sha256": metallibSHA},
		SelectedConsumers:     []string{capabilitydriver.VoxCPMMLXConsumerID},
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

// A bundled receipt records the dependency selected by Prepare. Reconstruct its
// machine paths from this Runtime, including after a same-dialect App update.
func bundledInferenceReceipt(record localEnvironmentSelectedSourceRecordState) (engine.EngineKind, engine.InferencePackagePaths, bool) {
	kind, ok := bundledInferenceReceiptKind(record)
	if !ok {
		return "", engine.InferencePackagePaths{}, false
	}
	paths, ok := engine.BundledInferencePaths(kind)
	return kind, paths, ok
}

func bundledInferenceReceiptKind(record localEnvironmentSelectedSourceRecordState) (engine.EngineKind, bool) {
	if record.EnvironmentKey != localEnvironmentKey(record.DependencyFamily, record.DependencyID, "", "darwin/arm64", "") {
		return "", false
	}
	switch {
	case record.DependencyFamily == localEnvironmentFamilyNativeMLX && record.DependencyID == engine.MLXDependencyID && record.Version == engine.MLXSelectedSourceVersion:
		return engine.EngineMLX, true
	case record.DependencyFamily == localEnvironmentFamilyNativeONNXRuntime && record.DependencyID == engine.ONNXRuntimeDependencyID && record.Version == engine.ONNXRuntimeSelectedSourceVersion:
		return engine.EngineONNXRuntime, true
	case record.DependencyFamily == localEnvironmentFamilyNativeSherpaONNX && record.DependencyID == sherpaONNXPackageDependencyID && record.Version == engine.SherpaPackageSelectedSourceVersion:
		return engine.EngineSherpaONNX, true
	default:
		return "", false
	}
}

func bundledInferenceArtifacts(paths engine.InferencePackagePaths) []string {
	if paths.Metallib != "" {
		return []string{paths.Binary, paths.Metallib}
	}
	if paths.PairedORT != "" {
		return []string{paths.Binary, paths.PairedORT}
	}
	return []string{paths.Binary}
}

func validateBundledInferenceReceipt(record localEnvironmentSelectedSourceRecordState) error {
	_, paths, ok := bundledInferenceReceipt(record)
	if !ok {
		return fmt.Errorf("bundled inference receipt differs from the Runtime-owned package")
	}
	return validateBundledInferenceReceiptWithPaths(record, paths)
}

func validateBundledInferenceReceiptWithPaths(record localEnvironmentSelectedSourceRecordState, paths engine.InferencePackagePaths) error {
	if record.SourceKind != localEnvironmentSourceBundled || record.CanonicalRoot != paths.Root ||
		!checkSyncArtifactSetsEqual(record.VerifiedArtifacts, bundledInferenceArtifacts(paths)) {
		return fmt.Errorf("bundled inference receipt differs from the Runtime-owned package")
	}
	return nil
}

func restoreBundledInferenceReceipt(record localEnvironmentSelectedSourceRecordState, kind engine.EngineKind, paths engine.InferencePackagePaths) localEnvironmentSelectedSourceRecordState {
	status, err := engine.InspectBundledInferencePackage(kind)
	if err != nil {
		detachLocalEnvironmentSelectedSourceForStorage(&record)
		return record
	}
	return applyBundledInferenceReceiptStatus(record, kind, paths, status)
}

func applyBundledInferenceReceiptStatus(record localEnvironmentSelectedSourceRecordState, kind engine.EngineKind, paths engine.InferencePackagePaths, status engine.EngineBinaryDependencyStatus) localEnvironmentSelectedSourceRecordState {
	record.SourceKind = localEnvironmentSourceBundled
	record.CanonicalRoot = paths.Root
	record.VerifiedArtifacts = normalizeStringSlice(bundledInferenceArtifacts(paths))
	switch kind {
	case engine.EngineMLX:
		record.Hashes = map[string]string{"package_digest": status.SHA256, "runner_sha256": status.PackageFileSHA256[engine.MLXRunnerExecutableName], "metallib_sha256": status.PackageFileSHA256[engine.MLXMetallibFilename]}
	case engine.EngineSherpaONNX:
		identity, _ := engine.SherpaPackageForPlatform(status.Platform)
		record.Hashes = map[string]string{
			"archive_sha256":     identity.ArchiveSHA256,
			"ort_archive_sha256": identity.ORTArchiveSHA256,
			"package_digest":     engine.SherpaPackageCompositeDigest(identity),
		}
	default:
		identity, _ := engine.ONNXRuntimePackageForPlatform(status.Platform)
		record.Hashes = map[string]string{"archive_sha256": identity.ArchiveSHA256, "library_sha256": identity.ExpectedFileSHA256[identity.LibraryName]}
	}
	return record
}
