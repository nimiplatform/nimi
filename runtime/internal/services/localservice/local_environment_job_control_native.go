package localservice

import (
	"context"
	"errors"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func (s *Service) executeNativeAudioCPPEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	consumer := strings.TrimSpace(job.ConsumerScope)
	if strings.TrimSpace(job.DependencyID) != "audio.cpp.package" || !audioCppConsumerIDKnown(consumer) {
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
	identity, identityErr := engine.AudioCppPackageForPlatform(platform)
	if identityErr != nil || !stringSliceContains(audioCppSelectedConsumersForPlatform(platform), consumer) {
		return localEnvironmentDependencyJobResult{State: localEnvironmentStateUnsupported, SourceKind: localEnvironmentSourceUnavailable, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	status, err := mgr.EnsureEngineBinaryDependency(localEnvironmentEngineDownloadProgressContext(ctx, report), "audio-cpp", engine.AudioCppPackageVersion)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if status.Platform != platform || strings.TrimSpace(status.BinaryPath) == "" || !strings.EqualFold(strings.TrimSpace(status.SHA256), identity.ArchiveSHA256) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	return localEnvironmentDependencyJobResult{
		State:         localEnvironmentStateReadyManaged,
		SourceKind:    localEnvironmentSourceManaged,
		CanonicalRoot: filepath.Dir(strings.TrimSpace(status.BinaryPath)),
		Version:       engine.AudioCppSelectedSourceVersion,
		CompatibilityEvidence: []string{
			strings.TrimSpace(status.Detail),
			"asset=" + identity.AssetName,
			"archive_sha256=" + identity.ArchiveSHA256,
			"accelerator_plane=" + identity.AcceleratorPlane,
		},
		VerifiedArtifacts: normalizeStringSlice([]string{strings.TrimSpace(status.BinaryPath)}),
		Hashes:            map[string]string{"archive_sha256": identity.ArchiveSHA256},
		SelectedConsumers: audioCppSelectedConsumersForPlatform(platform),
		AuditReasonCode:   "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
func (s *Service) executeNativeONNXRuntimeEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	consumer := strings.TrimSpace(job.ConsumerScope)
	if strings.TrimSpace(job.DependencyID) != engine.ONNXRuntimeDependencyID ||
		(consumer != engine.ONNXRuntimeCPUConsumerID &&
			consumer != engine.ONNXRuntimeImageConsumerID &&
			consumer != engine.ONNXRuntimeDocumentConsumerID) {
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
	identity, identityErr := engine.ONNXRuntimePackageForPlatform(platform)
	if identityErr != nil {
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
	if _, bundled := engine.BundledInferencePaths(engine.EngineONNXRuntime); bundled {
		sourceKind = localEnvironmentSourceBundled
	} else {
		reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	}
	status, err := mgr.EnsureEngineBinaryDependency(localEnvironmentEngineDownloadProgressContext(ctx, report), "onnxruntime", engine.ONNXRuntimePackageVersion)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if status.Platform != platform || strings.TrimSpace(status.BinaryPath) == "" || !strings.EqualFold(strings.TrimSpace(status.SHA256), identity.ArchiveSHA256) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	librarySHA256 := identity.ExpectedFileSHA256[identity.LibraryName]
	return localEnvironmentDependencyJobResult{
		State:         localEnvironmentStateReadyManaged,
		SourceKind:    sourceKind,
		CanonicalRoot: filepath.Dir(strings.TrimSpace(status.BinaryPath)),
		Version:       engine.ONNXRuntimeSelectedSourceVersion,
		CompatibilityEvidence: []string{
			strings.TrimSpace(status.Detail),
			"asset=" + identity.AssetName,
			"archive_sha256=" + identity.ArchiveSHA256,
			"library_sha256=" + librarySHA256,
			"accelerator_plane=" + identity.AcceleratorPlane,
		},
		VerifiedArtifacts: normalizeStringSlice([]string{strings.TrimSpace(status.BinaryPath)}),
		Hashes: map[string]string{
			"archive_sha256": identity.ArchiveSHA256,
			"library_sha256": librarySHA256,
		},
		SelectedConsumers: []string{consumer},
		AuditReasonCode:   "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func (s *Service) executeESpeakNGEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if strings.TrimSpace(job.DependencyID) != engine.ESpeakNGDependencyID || strings.TrimSpace(job.ConsumerScope) != audioCppInflectTTSConsumerID {
		return localEnvironmentDependencyJobResult{State: localEnvironmentStateUnsupported, SourceKind: localEnvironmentSourceUnavailable, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	status, err := mgr.EnsureESpeakNGDependency(localEnvironmentEngineDownloadProgressContext(ctx, report))
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if strings.TrimSpace(status.CanonicalRoot) == "" || strings.TrimSpace(status.LibraryPath) == "" || strings.TrimSpace(status.DataPath) == "" || len(status.VerifiedArtifacts) < 4 || !strings.EqualFold(status.SourceSHA256, engine.ESpeakNGWheelSHA256) {
		return localEnvironmentDependencyJobResult{State: localEnvironmentStateRepairRequired, SourceKind: localEnvironmentSourceManaged, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"}, nil
	}
	hashes := make(map[string]string, len(status.Hashes)+1)
	hashes["archive_sha256"] = engine.ESpeakNGWheelSHA256
	for path, hash := range status.Hashes {
		hashes[path] = hash
	}
	return localEnvironmentDependencyJobResult{
		State: localEnvironmentStateReadyManaged, SourceKind: localEnvironmentSourceManaged, CanonicalRoot: status.CanonicalRoot, Version: status.Version,
		CompatibilityEvidence: []string{status.Detail, "wheel=" + engine.ESpeakNGWheelName, "wheel_sha256=" + engine.ESpeakNGWheelSHA256},
		VerifiedArtifacts:     normalizeStringSlice(status.VerifiedArtifacts), Hashes: hashes, SelectedConsumers: []string{audioCppInflectTTSConsumerID}, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func (s *Service) executeNativeLlamaEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if strings.TrimSpace(job.DependencyID) != "llama.cpp.package" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	version, ok := localEnvironmentNativeLlamaVersion(job.EnvironmentKey)
	if !ok {
		return localEnvironmentDependencyJobResult{State: localEnvironmentStateUnsupported, SourceKind: localEnvironmentSourceUnavailable, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	status, err := mgr.EnsureEngineBinaryDependency(localEnvironmentEngineDownloadProgressContext(ctx, report), "llama", version)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if strings.TrimSpace(status.BinaryPath) == "" || strings.TrimSpace(status.SHA256) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceManaged,
		CanonicalRoot:         strings.TrimSpace(status.BinaryPath),
		Version:               strings.TrimSpace(status.Version),
		CompatibilityEvidence: []string{strings.TrimSpace(status.Detail), "asset=" + strings.TrimSpace(status.AssetName), "accelerator_plane=" + strings.TrimSpace(status.AcceleratorPlane)},
		VerifiedArtifacts:     normalizeStringSlice([]string{strings.TrimSpace(status.BinaryPath)}),
		Hashes:                map[string]string{"sha256": strings.TrimSpace(status.SHA256)},
		SelectedConsumers:     nativeLlamaSelectedConsumers(job),
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func nativeLlamaSelectedConsumers(job localEnvironmentDependencyJobState) []string {
	if consumer := strings.TrimSpace(job.ConsumerScope); consumer != "" {
		return []string{consumer}
	}
	environmentKey := strings.TrimSpace(job.EnvironmentKey)
	switch {
	case strings.Contains(environmentKey, "|llama.cpp.cuda"):
		return []string{"llama.cpp.cuda"}
	case strings.Contains(environmentKey, "|llama.cpp.metal"):
		return []string{"llama.cpp.metal"}
	default:
		return []string{"llama.cpp"}
	}
}

func (s *Service) executeNativeSDCPPEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if strings.TrimSpace(job.DependencyID) != "stable-diffusion.cpp.package" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	consumer := strings.TrimSpace(job.ConsumerScope)
	if localEnvironmentCUDAConsumerScopeRequiresRuntime(consumer) {
		if _, ready, _ := s.readySelectedSourceForFamilyAndConsumer(localEnvironmentFamilyCUDA, consumer); !ready {
			if prerequisiteJob, exists := s.latestLocalEnvironmentDependencyJobForFamilyAndConsumer(localEnvironmentFamilyCUDA, consumer); exists {
				if localEnvironmentDependencyJobActiveForPlanApply(prerequisiteJob.State) || localEnvironmentDependencyJobBlocksPrerequisiteWait(prerequisiteJob.State) {
					if _, ok, detail := s.waitForSelectedSourceForFamilyAndConsumerDetail(ctx, localEnvironmentFamilyCUDA, consumer); !ok {
						return failedPrerequisiteDependencyResult(detail), nil
					}
				}
			}
		}
	}
	contract, ok := nativeSDCPPPackageContractForEnvironment(job.EnvironmentKey, consumer)
	if !ok {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			FailureDetail:   "stable-diffusion.cpp package source cannot be resolved for selected host/consumer",
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	status, err := mgr.EnsureManagedImageBackendDependency(ctx, &engine.ManagedImageBackendConfig{
		Mode:             engine.ManagedImageBackendOfficial,
		BackendName:      "stablediffusion-ggml",
		PackageSource:    contract.PackageSource,
		Address:          "127.0.0.1:50052",
		DownloadProgress: localEnvironmentManagedImageBackendDownloadProgress(report),
	})
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if strings.TrimSpace(status.CanonicalRoot) == "" || len(status.VerifiedArtifacts) == 0 {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	if !nativeSDCPPPackageStatusMatchesContract(status, contract) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			FailureDetail:   "stable-diffusion.cpp package source does not match selected host/consumer contract",
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	return localEnvironmentDependencyJobResult{
		State:         localEnvironmentStateReadyManaged,
		SourceKind:    localEnvironmentSourceManaged,
		CanonicalRoot: strings.TrimSpace(status.CanonicalRoot),
		Version:       strings.TrimSpace(status.ReleaseTag),
		CompatibilityEvidence: []string{
			strings.TrimSpace(status.Detail),
			"package_source=" + strings.TrimSpace(status.PackageSource),
			"package_format=" + strings.TrimSpace(status.PackageFormat),
			"launch_mode=" + strings.TrimSpace(status.LaunchMode),
			"release_tag=" + strings.TrimSpace(status.ReleaseTag),
			"source_commit=" + strings.TrimSpace(status.SourceCommit),
			"archive_url=" + strings.TrimSpace(status.ArchiveURL),
			"archive_sha256=" + strings.TrimSpace(status.ArchiveSHA256),
			"supported_model_families=" + strings.Join(normalizeStringSlice(status.SupportedModelFamilies), ","),
		},
		VerifiedArtifacts: normalizeStringSlice(status.VerifiedArtifacts),
		Hashes:            map[string]string{"archive_sha256": strings.TrimSpace(status.ArchiveSHA256)},
		SelectedConsumers: []string{contract.Consumer},
		AuditReasonCode:   "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func localEnvironmentManagedImageBackendDownloadProgress(report localEnvironmentDependencyJobProgressReporter) func(bytesReceived, bytesTotal int64) {
	return func(bytesReceived, bytesTotal int64) {
		reportLocalEnvironmentJobDownloadProgress(report, localEnvironmentDependencyJobProgress{
			BytesReceived: bytesReceived,
			BytesTotal:    bytesTotal,
		})
	}
}

type nativeSDCPPPackageContract struct {
	Consumer      string
	PackageSource string
	PackageFormat string
	LaunchMode    string
}

func nativeSDCPPPackageContractForEnvironment(environmentKey string, consumer string) (nativeSDCPPPackageContract, bool) {
	hostOS := nativeSDCPPEnvironmentHostOS(environmentKey)
	switch strings.TrimSpace(consumer) {
	case "stable-diffusion.cpp.cuda":
		if hostOS == "windows" {
			return nativeSDCPPPackageContract{
				Consumer:      "stable-diffusion.cpp.cuda",
				PackageSource: "canonical_runtime_wrapper",
				PackageFormat: "direct_archive",
				LaunchMode:    "runtime_wrapper",
			}, true
		}
	case "stable-diffusion.cpp.metal":
		if hostOS == "darwin" {
			return nativeSDCPPPackageContract{
				Consumer:      "stable-diffusion.cpp.metal",
				PackageSource: "canonical_runtime_wrapper",
				PackageFormat: "direct_archive",
				LaunchMode:    "runtime_wrapper",
			}, true
		}
	}
	return nativeSDCPPPackageContract{}, false
}

func nativeSDCPPPackageStatusMatchesContract(status engine.ManagedImageBackendDependencyStatus, contract nativeSDCPPPackageContract) bool {
	return strings.TrimSpace(status.PackageSource) == contract.PackageSource &&
		strings.TrimSpace(status.PackageFormat) == contract.PackageFormat &&
		strings.TrimSpace(status.LaunchMode) == contract.LaunchMode &&
		strings.TrimSpace(status.ReleaseTag) != "" &&
		strings.TrimSpace(status.SourceCommit) != "" &&
		strings.TrimSpace(status.ArchiveURL) != "" &&
		strings.TrimSpace(status.ArchiveSHA256) != ""
}

func nativeSDCPPEnvironmentHostOS(environmentKey string) string {
	parts := strings.Split(strings.TrimSpace(environmentKey), "|")
	if len(parts) < 3 {
		return ""
	}
	platform := strings.TrimSpace(parts[2])
	if before, _, ok := strings.Cut(platform, "/"); ok {
		return strings.ToLower(strings.TrimSpace(before))
	}
	return strings.ToLower(platform)
}

// @nimi-authority: rule.nimi.runtime.local-compute.media-codec-dependency
func (s *Service) executeMediaCodecEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if job.DependencyID != engine.MediaCodecDependencyID || job.ConsumerScope != "media-codec" {
		return localEnvironmentDependencyJobResult{State: localEnvironmentStateUnsupported, SourceKind: localEnvironmentSourceUnavailable, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime dependency manager unavailable")
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	supply, err := mgr.EnsureMediaCodecDependency(localEnvironmentEngineDownloadProgressContext(ctx, report))
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	return localEnvironmentDependencyJobResult{State: localEnvironmentStateReadyManaged, SourceKind: localEnvironmentSourceManaged, CanonicalRoot: supply.CanonicalRoot, Version: supply.Version, VerifiedArtifacts: supply.VerifiedArtifacts, Hashes: supply.Hashes, CompatibilityEvidence: []string{"ffmpeg_ffprobe_verified", "license=GPL-3.0-or-later"}, SelectedConsumers: []string{"media-codec"}, AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED"}, nil
}

// ResolveMediaCodecDependency observes selected supply without starting work.
func (s *Service) ResolveMediaCodecDependency(ctx context.Context) (string, string, error) {
	if s == nil {
		return "", "", errors.New("media codec owner unavailable")
	}
	record, ready, _ := s.readySelectedSourceForFamilyAndConsumer(localEnvironmentFamilyMediaCodec, "media-codec")
	if !ready {
		return "", "", errors.New("media codec needs explicit component preparation")
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return "", "", errors.New("media codec manager unavailable")
	}
	ffmpeg, probe, err := mgr.ResolveMediaCodecDependency(ctx)
	if err != nil {
		return "", "", err
	}
	if filepath.Dir(filepath.Dir(ffmpeg)) != record.CanonicalRoot {
		return "", "", errors.New("media codec selected source differs from current supply")
	}
	return ffmpeg, probe, nil
}
