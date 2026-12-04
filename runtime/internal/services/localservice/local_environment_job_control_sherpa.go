package localservice

import (
	"context"
	"errors"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/grpc/codes"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	localEnvironmentFamilyNativeSherpaONNX = "native-engine-package.sherpa-onnx"
	sherpaONNXPackageDependencyID          = "sherpa-onnx.package"
	sherpaSpeakerEmbedPackID               = "local-speaker-native"
	sherpaSpeechDiarizedPackID             = "local-speech-diarized-native"
	sherpaSpeakerEmbedCPUConsumerID        = "sherpa-onnx.speaker-embed.cpu"
	sherpaWhisperDiarizationCPUConsumerID  = "sherpa-onnx.whisper-diarization.cpu"
)

func sherpaONNXSelectedConsumersForPlatform(platform string) []string {
	if _, err := engine.SherpaPackageForPlatform(platform); err != nil {
		return nil
	}
	return []string{
		sherpaSpeakerEmbedCPUConsumerID,
		sherpaWhisperDiarizationCPUConsumerID,
	}
}

func sherpaONNXConsumerIDKnown(consumer string) bool {
	switch strings.TrimSpace(consumer) {
	case sherpaSpeakerEmbedCPUConsumerID, sherpaWhisperDiarizationCPUConsumerID:
		return true
	default:
		return false
	}
}

func (s *Service) executeNativeSherpaONNXEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	bundledPaths, bundled := engine.BundledInferencePaths(engine.EngineSherpaONNX)
	return s.executeNativeSherpaONNXEnvironmentDependencyJobWithBundled(ctx, job, report, bundledPaths, bundled)
}

func (s *Service) executeNativeSherpaONNXEnvironmentDependencyJobWithBundled(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter, bundledPaths engine.InferencePackagePaths, bundled bool) (localEnvironmentDependencyJobResult, error) {
	consumer := strings.TrimSpace(job.ConsumerScope)
	if strings.TrimSpace(job.DependencyID) != sherpaONNXPackageDependencyID || !sherpaONNXConsumerIDKnown(consumer) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	platform := ""
	if parts := strings.Split(job.EnvironmentKey, "|"); len(parts) == 3 {
		platform = parts[2]
	}
	identity, identityErr := engine.SherpaPackageForPlatform(platform)
	if identityErr != nil || !stringSliceContains(sherpaONNXSelectedConsumersForPlatform(platform), consumer) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	sourceKind := localEnvironmentSourceManaged
	ensureCtx := localEnvironmentEngineDownloadProgressContext(ctx, report)
	if bundled && platform == "darwin/arm64" {
		sourceKind = localEnvironmentSourceBundled
		ensureCtx = ctx
	} else {
		reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	}
	status, err := mgr.EnsureEngineBinaryDependency(ensureCtx, string(engine.EngineSherpaONNX), engine.SherpaPackageVersion)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	primaryPath := strings.TrimSpace(status.BinaryPath)
	canonicalRoot := filepath.Dir(primaryPath)
	pairedORTPath := filepath.Join(canonicalRoot, identity.PairedORTName)
	if status.Platform != platform || primaryPath == "" || !strings.EqualFold(strings.TrimSpace(status.SHA256), identity.ArchiveSHA256) ||
		(sourceKind == localEnvironmentSourceBundled && (!productControlPathsEqual(primaryPath, bundledPaths.Binary) || !productControlPathsEqual(pairedORTPath, bundledPaths.PairedORT))) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      sourceKind,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	return localEnvironmentDependencyJobResult{
		State:         localEnvironmentStateReadyManaged,
		SourceKind:    sourceKind,
		CanonicalRoot: canonicalRoot,
		Version:       engine.SherpaPackageSelectedSourceVersion,
		CompatibilityEvidence: []string{
			strings.TrimSpace(status.Detail),
			"asset=" + identity.AssetName,
			"archive_sha256=" + identity.ArchiveSHA256,
			"ort_asset=" + identity.ORTAssetName,
			"ort_archive_sha256=" + identity.ORTArchiveSHA256,
			"abi=" + identity.ABI,
			"accelerator_plane=" + identity.AcceleratorPlane,
		},
		VerifiedArtifacts: normalizeStringSlice([]string{primaryPath, pairedORTPath}),
		Hashes: map[string]string{
			"archive_sha256":     identity.ArchiveSHA256,
			"ort_archive_sha256": identity.ORTArchiveSHA256,
			"package_digest":     engine.SherpaPackageCompositeDigest(identity),
		},
		SelectedConsumers: sherpaONNXSelectedConsumersForPlatform(platform),
		AuditReasonCode:   "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func (s *Service) captureVerifiedNativeSherpaONNXSource(consumer string, host localEnvironmentHostProfileState) (localexecution.ExactDependencySource, error) {
	record, ok, detail := s.readySelectedSourceForFamilyAndConsumer(localEnvironmentFamilyNativeSherpaONNX, consumer)
	if !ok || strings.TrimSpace(record.DependencyID) != sherpaONNXPackageDependencyID {
		return localexecution.ExactDependencySource{}, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Sherpa-ONNX native engine package is not ready for the exact Loadout and host tuple", map[string]string{
			"dependency_family": localEnvironmentFamilyNativeSherpaONNX,
			"dependency_id":     sherpaONNXPackageDependencyID,
			"detail":            detail,
		})
	}
	if record.SourceKind == localEnvironmentSourceBundled {
		if err := validateBundledInferenceReceipt(record); err != nil {
			return localexecution.ExactDependencySource{}, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Sherpa-ONNX bundled native engine package requires fresh owner verification", map[string]string{
				"dependency_family": localEnvironmentFamilyNativeSherpaONNX,
				"dependency_id":     sherpaONNXPackageDependencyID,
				"detail":            err.Error(),
			})
		}
	}
	mgr := s.engineManagerOrNil()
	recordRoot := filepath.Clean(strings.TrimSpace(record.CanonicalRoot))
	platform := strings.ToLower(strings.TrimSpace(host.OS)) + "/" + strings.ToLower(strings.TrimSpace(host.Arch))
	expectedLibrary := engine.SherpaPrimaryLibraryForPlatform(platform)
	expectedBinaryPath := filepath.Join(recordRoot, expectedLibrary)
	artifactMatches := false
	for _, artifact := range normalizeStringSlice(record.VerifiedArtifacts) {
		candidate := localEnvironmentSelectedSourceArtifactLocalPath(recordRoot, true, artifact)
		if candidate != "" && productControlPathsEqual(filepath.Clean(candidate), expectedBinaryPath) {
			artifactMatches = true
			break
		}
	}
	if mgr == nil || expectedLibrary == "" || !filepath.IsAbs(recordRoot) || strings.TrimSpace(record.Version) != engine.SherpaPackageSelectedSourceVersion || !artifactMatches {
		return localexecution.ExactDependencySource{}, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Sherpa-ONNX native engine package requires fresh owner verification", map[string]string{
			"dependency_family": localEnvironmentFamilyNativeSherpaONNX,
			"dependency_id":     sherpaONNXPackageDependencyID,
			"detail":            "sherpa-onnx native package owner or exact version is unavailable",
		})
	}
	if err := mgr.VerifyEngineBinaryDependency(string(engine.EngineSherpaONNX), engine.SherpaPackageVersion, expectedBinaryPath); err != nil {
		return localexecution.ExactDependencySource{}, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, "Sherpa-ONNX native engine package failed fresh owner verification", map[string]string{
			"dependency_family": localEnvironmentFamilyNativeSherpaONNX,
			"dependency_id":     sherpaONNXPackageDependencyID,
			"detail":            err.Error(),
		})
	}
	return localexecution.ExactDependencySource{
		DependencyFamily:       record.DependencyFamily,
		DependencyID:           record.DependencyID,
		ConsumerScope:          consumer,
		SelectedSourceRecordID: record.RecordID,
		CanonicalRoot:          record.CanonicalRoot,
		Version:                record.Version,
		VerifiedArtifacts:      append([]string(nil), record.VerifiedArtifacts...),
		Hashes:                 cloneStringMap(record.Hashes),
	}, nil
}
