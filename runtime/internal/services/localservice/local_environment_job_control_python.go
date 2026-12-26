package localservice

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

const defaultLocalEnvironmentPythonVersion = engine.ManagedPythonVersion

func (s *Service) executePythonUVEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if strings.TrimSpace(job.DependencyID) != "uv" {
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
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateDownloading)
	status, err := mgr.EnsureUVToolDependency(localEnvironmentEngineDownloadProgressContext(ctx, report))
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if strings.TrimSpace(status.ExecutablePath) == "" || strings.TrimSpace(status.Version) == "" || strings.TrimSpace(status.ArchiveSHA256) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceManaged,
		CanonicalRoot:         strings.TrimSpace(status.ExecutablePath),
		Version:               strings.TrimSpace(status.Version),
		CompatibilityEvidence: []string{strings.TrimSpace(status.Detail), "asset=" + strings.TrimSpace(status.ArchiveAssetName), "platform=" + strings.TrimSpace(status.Platform)},
		VerifiedArtifacts:     normalizeStringSlice([]string{strings.TrimSpace(status.ExecutablePath)}),
		Hashes:                map[string]string{"archive_sha256": strings.TrimSpace(status.ArchiveSHA256)},
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func (s *Service) executePythonRuntimeEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if !pythonRuntimeDependencyIDSupported(job.DependencyID) {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	consumer := pythonMaterializerConsumerForJob(job)
	hostState := localEnvironmentHostProfileFromDeviceProfile(hostProfileOrCollected(nil))
	platformTuple := localEnvironmentPlatformTuple(hostState)
	runtimeDataRoot := s.localEnvironmentRuntimeDataRoot()
	// Prerequisite ordering is runtime authority: the desktop fires uv ->
	// python.runtime concurrently, so wait (bounded, on the job ctx) for uv's
	// selected-source record rather than failing closed when this job races
	// ahead of the uv job. A genuinely absent uv record still fails closed once
	// the bounded wait elapses.
	uvRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentManagedUVKey(platformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonUV,
		"uv",
		consumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateInstalling)
	if strings.TrimSpace(uvRecord.CanonicalRoot) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	engineName, version := pythonRuntimeEngineTarget(consumer)
	status, err := mgr.EnsurePythonRuntimeDependency(ctx, uvRecord.CanonicalRoot, engineName, version, defaultLocalEnvironmentPythonVersion)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	if strings.TrimSpace(status.InterpreterPath) == "" || strings.TrimSpace(status.PythonVersion) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceManaged,
		CanonicalRoot:         strings.TrimSpace(status.InterpreterPath),
		Version:               strings.TrimSpace(status.PythonVersion),
		CompatibilityEvidence: []string{strings.TrimSpace(status.Detail), "selected_uv_record=" + strings.TrimSpace(uvRecord.RecordID)},
		VerifiedArtifacts:     normalizeStringSlice([]string{strings.TrimSpace(status.InterpreterPath), strings.TrimSpace(status.UVExecutable)}),
		Hashes:                map[string]string{"selected_uv_record": strings.TrimSpace(uvRecord.RecordID)},
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func pythonRuntimeDependencyIDSupported(dependencyID string) bool {
	return strings.TrimSpace(dependencyID) == localEnvironmentPythonRuntimeDependencyID()
}

func (s *Service) executePythonVenvEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if !strings.HasPrefix(strings.TrimSpace(job.DependencyID), "python-profile.") {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	identity, consumer, err := resolvePythonDependencyProfileForJob(job, true)
	if err != nil {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_PROFILE_UNSUPPORTED",
			FailureDetail:   err.Error(),
		}, nil
	}
	// Prerequisite ordering (runtime authority): wait for uv then python.runtime
	// rather than failing closed under concurrent unordered desktop Start calls.
	runtimeDataRoot := s.localEnvironmentRuntimeDataRoot()
	uvRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentManagedUVKey(identity.PlatformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonUV,
		"uv",
		consumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	runtimeRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentPythonRuntimeKey(identity.PlatformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonRuntime,
		localEnvironmentPythonRuntimeDependencyID(),
		consumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	if identity.AcceleratorPlane == "cuda" && consumer != engine.FaceSwapConsumerID {
		cudaConsumer := consumer
		if strings.HasPrefix(cudaConsumer, "speech.") || cudaConsumer == engine.VisionLocateConsumerID || cudaConsumer == engine.GNMTrackConsumerID || cudaConsumer == engine.GroundingDinoConsumerID || cudaConsumer == engine.TextDecisionConsumerID {
			cudaConsumer += ".cuda"
		}
		hostState := localEnvironmentHostProfileFromDeviceProfile(hostProfileOrCollected(nil))
		cudaEnvironmentKey := localEnvironmentKey(localEnvironmentFamilyCUDA, cudaUserSpaceRuntimeDependencyID, hostState.HostProfileID, identity.PlatformTuple, runtimeDataRoot)
		if _, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(ctx, cudaEnvironmentKey, localEnvironmentFamilyCUDA, cudaUserSpaceRuntimeDependencyID, cudaConsumer); !ok {
			return failedPrerequisiteDependencyResult(detail), nil
		}
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateInstalling)
	if strings.TrimSpace(uvRecord.CanonicalRoot) == "" || strings.TrimSpace(runtimeRecord.CanonicalRoot) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	status, err := mgr.EnsurePythonDependencyProfile(ctx, uvRecord.CanonicalRoot, runtimeRecord.CanonicalRoot, consumer, identity.PlatformTuple, identity.AcceleratorPlane)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	if err := validatePythonDependencyProfileStatus(status, identity); err != nil {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
			FailureDetail:   err.Error(),
		}, nil
	}
	verifiedArtifacts := normalizeStringSlice(append([]string{strings.TrimSpace(status.InterpreterPath)}, status.DriverScripts...))
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceManaged,
		CanonicalRoot:         strings.TrimSpace(status.ProfileRoot),
		Version:               identity.ProfileDigest,
		CompatibilityEvidence: pythonDependencyProfileCompatibilityEvidence(status, uvRecord.RecordID, runtimeRecord.RecordID),
		VerifiedArtifacts:     verifiedArtifacts,
		Hashes:                pythonDependencyProfileHashes(identity),
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func (s *Service) executePythonPackageSetEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if !strings.HasPrefix(strings.TrimSpace(job.DependencyID), "python-profile.") {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	identity, consumer, err := resolvePythonDependencyProfileForJob(job, true)
	if err != nil {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_PROFILE_UNSUPPORTED",
			FailureDetail:   err.Error(),
		}, nil
	}
	// The package-set row is the profile's consumer activation projection. It
	// only consumes the already promoted immutable profile and never installs
	// into the venv row.
	runtimeDataRoot := s.localEnvironmentRuntimeDataRoot()
	uvRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentManagedUVKey(identity.PlatformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonUV,
		"uv",
		consumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	venvRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentPythonProfileKey(localEnvironmentFamilyPythonVenv, identity.DependencyID, runtimeDataRoot),
		localEnvironmentFamilyPythonVenv,
		identity.DependencyID,
		consumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	runtimeRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentPythonRuntimeKey(identity.PlatformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonRuntime,
		localEnvironmentPythonRuntimeDependencyID(),
		consumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if strings.TrimSpace(uvRecord.CanonicalRoot) == "" || strings.TrimSpace(runtimeRecord.CanonicalRoot) == "" || strings.TrimSpace(venvRecord.CanonicalRoot) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	status, err := mgr.EnsurePythonDependencyProfile(ctx, uvRecord.CanonicalRoot, runtimeRecord.CanonicalRoot, consumer, identity.PlatformTuple, identity.AcceleratorPlane)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	if err := validatePythonDependencyProfileStatus(status, identity); err != nil || !sameLocalEnvironmentPath(status.ProfileRoot, venvRecord.CanonicalRoot) {
		failureDetail := "python dependency profile root does not match promoted venv projection"
		if err != nil {
			failureDetail = err.Error()
		}
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
			FailureDetail:   failureDetail,
		}, nil
	}
	verifiedArtifacts := normalizeStringSlice([]string{strings.TrimSpace(status.InterpreterPath), strings.TrimSpace(status.UVExecutable)})
	verifiedArtifacts = append(verifiedArtifacts, normalizeStringSlice(status.DriverScripts)...)
	for _, dist := range status.InstalledDistributions {
		verifiedArtifacts = append(verifiedArtifacts, "distribution="+strings.TrimSpace(dist))
	}
	compatibilityEvidence := []string{
		strings.TrimSpace(status.Detail),
		"profile_digest=" + identity.ProfileDigest,
		"selected_uv_record=" + strings.TrimSpace(uvRecord.RecordID),
		"selected_venv_record=" + strings.TrimSpace(venvRecord.RecordID),
		"selected_python_runtime_record=" + strings.TrimSpace(runtimeRecord.RecordID),
	}
	for _, probe := range status.ImportProbes {
		compatibilityEvidence = append(compatibilityEvidence, "import_probe="+strings.TrimSpace(probe))
	}
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceManaged,
		CanonicalRoot:         strings.TrimSpace(status.ProfileRoot),
		Version:               identity.ProfileDigest,
		CompatibilityEvidence: normalizeStringSlice(compatibilityEvidence),
		VerifiedArtifacts:     normalizeStringSlice(verifiedArtifacts),
		Hashes:                pythonDependencyProfileHashes(identity),
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func (s *Service) executePythonTorchWheelEnvironmentDependencyJob(ctx context.Context, job localEnvironmentDependencyJobState, report localEnvironmentDependencyJobProgressReporter) (localEnvironmentDependencyJobResult, error) {
	if !strings.HasSuffix(strings.TrimSpace(job.DependencyID), ".torch-wheel") {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	consumer := pythonMaterializerConsumerForJob(job)
	if !strings.HasPrefix(strings.TrimSpace(consumer), "speech.") &&
		consumer != engine.VisionLocateConsumerID+".cuda" && consumer != engine.VisionLocateConsumerID+".cpu" &&
		consumer != engine.GNMTrackConsumerID+".cuda" && consumer != engine.GroundingDinoConsumerID+".cuda" &&
		consumer != engine.TextAnnotationTrfConsumerID+".cpu" &&
		consumer != engine.TextDecisionConsumerID+".cuda" && consumer != engine.TextDecisionConsumerID+".cpu" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		}, nil
	}
	// Torch is a consumer-independent selected source. The exact profile already
	// consumed that source through one frozen lock; this row verifies that
	// consumption without installing or storing a consumer-local profile root.
	prerequisiteConsumer := pythonTorchWheelPrerequisiteConsumer(consumer)
	identity, resolvedConsumer, err := resolvePythonDependencyProfileForJob(job, false)
	if err != nil || resolvedConsumer != prerequisiteConsumer {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_PROFILE_UNSUPPORTED",
			FailureDetail:   localEnvironmentErrorDetail(err, "python dependency profile consumer mismatch"),
		}, nil
	}
	torchIdentity, err := engine.ResolvePythonTorchWheelDependencyIdentity(consumer)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	wantDependencyID := localEnvironmentPythonTorchWheelDependencyID(torchIdentity)
	wantEnvironmentKey := localEnvironmentPythonTorchWheelKey(torchIdentity, identity.PlatformTuple, s.localEnvironmentRuntimeDataRoot())
	if strings.TrimSpace(job.DependencyID) != wantDependencyID || strings.TrimSpace(job.EnvironmentKey) != wantEnvironmentKey {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateUnsupported,
			SourceKind:      localEnvironmentSourceUnavailable,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_PROFILE_UNSUPPORTED",
			FailureDetail:   "python Torch selected-source identity does not match the current resolved plan",
		}, nil
	}
	runtimeDataRoot := s.localEnvironmentRuntimeDataRoot()
	uvRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentManagedUVKey(identity.PlatformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonUV,
		"uv",
		prerequisiteConsumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	runtimeRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentPythonRuntimeKey(identity.PlatformTuple, runtimeDataRoot),
		localEnvironmentFamilyPythonRuntime,
		localEnvironmentPythonRuntimeDependencyID(),
		prerequisiteConsumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	if strings.Contains(strings.TrimSpace(consumer), ".cuda") {
		hostState := localEnvironmentHostProfileFromDeviceProfile(hostProfileOrCollected(nil))
		cudaEnvironmentKey := localEnvironmentKey(localEnvironmentFamilyCUDA, cudaUserSpaceRuntimeDependencyID, hostState.HostProfileID, identity.PlatformTuple, runtimeDataRoot)
		if _, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(ctx, cudaEnvironmentKey, localEnvironmentFamilyCUDA, cudaUserSpaceRuntimeDependencyID, consumer); !ok {
			return failedPrerequisiteDependencyResult(detail), nil
		}
	}
	packageRecord, ok, detail := s.waitForSelectedSourceForDependencyAndConsumerDetail(
		ctx,
		localEnvironmentPythonProfileKey(localEnvironmentFamilyPythonPackageSet, identity.DependencyID, runtimeDataRoot),
		localEnvironmentFamilyPythonPackageSet,
		identity.DependencyID,
		prerequisiteConsumer,
	)
	if !ok {
		return failedPrerequisiteDependencyResult(detail), nil
	}
	reportLocalEnvironmentJobProgress(report, localEnvironmentStateVerifying)
	if strings.TrimSpace(uvRecord.CanonicalRoot) == "" || strings.TrimSpace(runtimeRecord.CanonicalRoot) == "" || strings.TrimSpace(packageRecord.CanonicalRoot) == "" {
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
		}, nil
	}
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return localEnvironmentDependencyJobResult{}, errors.New("runtime engine manager unavailable")
	}
	status, err := mgr.EnsurePythonDependencyProfile(ctx, uvRecord.CanonicalRoot, runtimeRecord.CanonicalRoot, prerequisiteConsumer, identity.PlatformTuple, identity.AcceleratorPlane)
	if err != nil {
		return localEnvironmentDependencyJobResult{}, err
	}
	if err := validatePythonDependencyProfileStatus(status, identity); err != nil || !sameLocalEnvironmentPath(status.ProfileRoot, packageRecord.CanonicalRoot) {
		failureDetail := "python dependency profile root does not match package-set consumption projection"
		if err != nil {
			failureDetail = err.Error()
		}
		return localEnvironmentDependencyJobResult{
			State:           localEnvironmentStateRepairRequired,
			SourceKind:      localEnvironmentSourceManaged,
			AuditReasonCode: "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED",
			FailureDetail:   failureDetail,
		}, nil
	}
	hashes := map[string]string{
		"wheel_lock_hash": strings.TrimSpace(torchIdentity.WheelLockHash),
	}
	compatibilityEvidence := []string{
		strings.TrimSpace(status.Detail),
		"wheel_index=" + strings.TrimPrefix(identity.PackageSource, "pypi=https://pypi.org/simple;pytorch="),
		"accelerator_plane=" + identity.AcceleratorPlane,
		"cuda_abi=" + identity.CUDAABI,
		"torch_version=" + identity.TorchVersion,
	}
	for _, probe := range torchIdentity.ImportProbes {
		compatibilityEvidence = append(compatibilityEvidence, "import_probe="+strings.TrimSpace(probe))
	}
	return localEnvironmentDependencyJobResult{
		State:                 localEnvironmentStateReadyManaged,
		SourceKind:            localEnvironmentSourceManaged,
		CanonicalRoot:         strings.TrimSpace(status.PackageCacheRoot),
		Version:               identity.TorchVersion,
		CompatibilityEvidence: normalizeStringSlice(compatibilityEvidence),
		VerifiedArtifacts:     []string{strings.TrimSpace(status.PackageCacheRoot)},
		Hashes:                hashes,
		AuditReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED",
	}, nil
}

func pythonTorchWheelPrerequisiteConsumer(consumer string) string {
	trimmed := strings.TrimSpace(consumer)
	if trimmed == engine.VisionLocateConsumerID+".cuda" || trimmed == engine.VisionLocateConsumerID+".cpu" {
		return engine.VisionLocateConsumerID
	}
	if trimmed == engine.GNMTrackConsumerID+".cuda" {
		return engine.GNMTrackConsumerID
	}
	if trimmed == engine.GroundingDinoConsumerID+".cuda" {
		return engine.GroundingDinoConsumerID
	}
	if trimmed == engine.TextDecisionConsumerID+".cuda" || trimmed == engine.TextDecisionConsumerID+".cpu" {
		return engine.TextDecisionConsumerID
	}
	if trimmed == engine.TextAnnotationTrfConsumerID+".cpu" {
		return engine.TextAnnotationTrfConsumerID
	}
	if strings.HasPrefix(trimmed, "speech.") {
		trimmed = strings.TrimSuffix(trimmed, ".cuda")
		trimmed = strings.TrimSuffix(trimmed, ".cpu")
	}
	return trimmed
}

func pythonSelectedConsumersForDependency(dependencyID string) []string {
	switch {
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-demucs."):
		return []string{"speech.demucs.python"}
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-qwen3-asr."):
		return []string{"speech.qwen3-asr.python"}
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-qwen3-asr-transformers."):
		return []string{"speech.qwen3-asr-transformers.python"}
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-qwen3-tts."):
		return []string{"speech.qwen3-tts.python"}
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech."):
		return []string{"speech.qwen3-asr.python", "speech.qwen3-tts.python"}
	case strings.TrimSpace(dependencyID) == localEnvironmentPythonRuntimeDependencyID(),
		strings.TrimSpace(dependencyID) == "uv":
		return []string{

			engine.SpleeterConsumerID,
			"stable-diffusion.cpp.cpu",
			"stable-diffusion.cpp.metal",
			"stable-diffusion.cpp.cuda",
			"speech.qwen3-asr.python",
			"speech.qwen3-asr-transformers.python",
			"speech.faster-whisper.python",
			"speech.qwen3-tts.python",
			"speech.voxcpm.python",
			"speech.demucs.python",
			engine.VisionLocateConsumerID + ".cuda",
			engine.VisionLocateConsumerID + ".cpu",
			engine.GNMTrackConsumerID + ".cuda",
			engine.GroundingDinoConsumerID + ".cuda",
			engine.TextDecisionConsumerID + ".cuda",
			engine.TextDecisionConsumerID + ".cpu",
			engine.TextAnnotationTrfConsumerID + ".cpu",
		}
	default:
		return []string{"python.pipeline"}
	}
}

func resolvePythonDependencyProfileForJob(job localEnvironmentDependencyJobState, requireProfileDependencyID bool) (engine.PythonDependencyProfileIdentity, string, error) {
	rawConsumer := pythonMaterializerConsumerForJob(job)
	consumer := pythonTorchWheelPrerequisiteConsumer(rawConsumer)
	if !strings.HasPrefix(strings.TrimSpace(consumer), "speech.") && consumer != engine.FaceSwapConsumerID && consumer != engine.VisionLocateConsumerID && consumer != engine.GroundingDinoConsumerID && consumer != engine.GNMTrackConsumerID && consumer != engine.GNMHeadConsumerID && consumer != engine.DocumentConsumerID && consumer != engine.TextAnnotationConsumerID && consumer != engine.TextAnnotationTrfConsumerID && consumer != engine.TextDecisionConsumerID && consumer != engine.SpleeterConsumerID {
		return engine.PythonDependencyProfileIdentity{}, "", fmt.Errorf("python dependency profile is not admitted for consumer %s", consumer)
	}
	hostState := localEnvironmentHostProfileFromDeviceProfile(hostProfileOrCollected(nil))
	platformTuple := localEnvironmentPlatformTuple(hostState)
	acceleratorPlane := localPythonAcceleratorPlane(consumer, hostState)
	if strings.HasSuffix(strings.TrimSpace(rawConsumer), ".cpu") {
		acceleratorPlane = "cpu"
	}
	identity, err := engine.ResolvePythonDependencyProfileIdentity(consumer, platformTuple, acceleratorPlane)
	if err != nil {
		return engine.PythonDependencyProfileIdentity{}, "", err
	}
	if requireProfileDependencyID && strings.TrimSpace(job.DependencyID) != identity.DependencyID {
		if consumer == "speech.faster-whisper.python" && acceleratorPlane != "cpu" {
			if cpuIdentity, cpuErr := engine.ResolvePythonDependencyProfileIdentity(consumer, platformTuple, "cpu"); cpuErr == nil && strings.TrimSpace(job.DependencyID) == cpuIdentity.DependencyID {
				return cpuIdentity, consumer, nil
			}
		}
		return engine.PythonDependencyProfileIdentity{}, "", fmt.Errorf("python dependency profile identity mismatch: requested=%s resolved=%s", strings.TrimSpace(job.DependencyID), identity.DependencyID)
	}
	return identity, consumer, nil
}

func validatePythonDependencyProfileStatus(status engine.PythonDependencyProfileStatus, expected engine.PythonDependencyProfileIdentity) error {
	if status.Identity.ProfileDigest != expected.ProfileDigest || status.Identity.DependencyID != expected.DependencyID {
		return fmt.Errorf("python dependency profile status identity mismatch")
	}
	if strings.TrimSpace(status.ProfileRoot) == "" || strings.TrimSpace(status.InterpreterPath) == "" || strings.TrimSpace(status.PackageCacheRoot) == "" {
		return fmt.Errorf("python dependency profile status is missing canonical paths")
	}
	if status.ObservedPythonVersion != expected.PythonVersion || strings.SplitN(strings.TrimSpace(status.ObservedTorchVersion), "+", 2)[0] != expected.TorchVersion || (expected.CUDAABI != "" && status.ObservedCUDAABI == "") {
		return fmt.Errorf("python dependency profile status version or accelerator proof is incomplete")
	}
	if len(status.InstalledDistributions) == 0 || len(status.ImportProbes) == 0 {
		return fmt.Errorf("python dependency profile consumption verification is incomplete")
	}
	return nil
}

func pythonDependencyProfileHashes(identity engine.PythonDependencyProfileIdentity) map[string]string {
	return map[string]string{
		"profile_digest":        identity.ProfileDigest,
		"exact_lock_sha256":     identity.ExactLockDigest,
		"project_input_sha256":  identity.ProjectInputDigest,
		"driver_bundle_sha256":  identity.DriverBundleDigest,
		"torch_wheel_lock_hash": identity.TorchWheelLockHash,
	}
}

func pythonDependencyProfileCompatibilityEvidence(status engine.PythonDependencyProfileStatus, uvRecordID string, runtimeRecordID string) []string {
	identity := status.Identity
	return normalizeStringSlice([]string{
		strings.TrimSpace(status.Detail),
		"python_version=" + identity.PythonVersion,
		"python_abi=" + identity.PythonABI,
		"platform=" + identity.PlatformTuple,
		"accelerator_plane=" + identity.AcceleratorPlane,
		"torch_version=" + identity.TorchVersion,
		"cuda_abi=" + identity.CUDAABI,
		"torch_wheel_index=" + identity.TorchWheelIndex,
		"torch_package_source=" + identity.TorchPackageSource,
		"package_source=" + identity.PackageSource,
		"driver_protocol=" + identity.DriverProtocol,
		"selected_uv_record=" + strings.TrimSpace(uvRecordID),
		"selected_python_runtime_record=" + strings.TrimSpace(runtimeRecordID),
	})
}

func localEnvironmentErrorDetail(err error, fallback string) string {
	if err != nil {
		return err.Error()
	}
	return fallback
}

func pythonMaterializerConsumerForDependency(dependencyID string) string {
	switch {
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-demucs."):
		return "speech.demucs.python"
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-vision."):
		return engine.VisionLocateConsumerID
	case strings.HasPrefix(strings.TrimSpace(dependencyID), localDecisionPackID+"."):
		return engine.TextDecisionConsumerID
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-qwen3-asr."):
		return "speech.qwen3-asr.python"
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-qwen3-asr-transformers."):
		return "speech.qwen3-asr-transformers.python"
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech-qwen3-tts."):
		return "speech.qwen3-tts.python"
	case strings.HasPrefix(strings.TrimSpace(dependencyID), "local-speech."):
		return ""
	default:
		return ""
	}
}

func pythonMaterializerConsumerForJob(job localEnvironmentDependencyJobState) string {
	for _, consumer := range []string{job.ConsumerScope, localEnvironmentConsumerScopeFromKey(job.EnvironmentKey)} {
		if pythonMaterializerConsumerScope(consumer) {
			return strings.TrimSpace(consumer)
		}
	}
	if consumer := pythonMaterializerConsumerForDependency(job.DependencyID); strings.TrimSpace(consumer) != "" {
		return consumer
	}
	return ""
}

func pythonMaterializerConsumerScope(consumer string) bool {
	trimmed := strings.TrimSpace(consumer)
	return trimmed == engine.GNMTrackConsumerID || trimmed == engine.GNMTrackConsumerID+".cuda" || trimmed == engine.GNMHeadConsumerID || trimmed == engine.DocumentConsumerID || trimmed == engine.SpleeterConsumerID || trimmed == engine.TextAnnotationConsumerID || trimmed == engine.TextAnnotationTrfConsumerID || trimmed == engine.TextAnnotationTrfConsumerID+".cpu" || trimmed == engine.VisionLocateConsumerID || trimmed == engine.VisionLocateConsumerID+".cpu" || trimmed == engine.VisionLocateConsumerID+".cuda" || trimmed == engine.GroundingDinoConsumerID || trimmed == engine.GroundingDinoConsumerID+".cuda" ||
		localDecisionPythonConsumerScope(trimmed) ||
		strings.HasPrefix(trimmed, "stable-diffusion.cpp.") ||
		trimmed == engine.FaceSwapConsumerID ||
		strings.HasPrefix(trimmed, "speech.")
}

func localEnvironmentConsumerScopeFromKey(environmentKey string) string {
	parts := strings.Split(strings.TrimSpace(environmentKey), "|")
	if len(parts) == 0 {
		return ""
	}
	candidate := strings.TrimSpace(parts[len(parts)-1])
	if !pythonMaterializerConsumerScope(candidate) {
		return ""
	}
	return candidate
}

func pythonRuntimeEngineTarget(consumer string) (string, string) {
	// The exact managed interpreter is a consumer-independent Runtime source.
	// Consumer/package isolation starts at the immutable dependency profile,
	// never by cloning the same Python payload under engine- or consumer-named
	// roots.
	return "python", defaultLocalEnvironmentPythonVersion
}
