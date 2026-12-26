package localservice

import (
	"context"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
	"google.golang.org/grpc/codes"
)

const (
	localEnvironmentStateUnknown           = "unknown"
	localEnvironmentStateNeedsConfirmation = "needs_confirmation"
	localEnvironmentStateQueued            = "queued"
	localEnvironmentStateDownloading       = "downloading"
	localEnvironmentStateVerifying         = "verifying"
	localEnvironmentStateInstalling        = "installing"
	localEnvironmentStateReadySystem       = "ready_system"
	localEnvironmentStateReadyManaged      = "ready_managed"
	localEnvironmentStateRepairRequired    = "repair_required"
	localEnvironmentStateFailed            = "failed"
	localEnvironmentStateUnsupported       = "unsupported"
	localEnvironmentStateCancelled         = "cancelled"
)

const (
	localEnvironmentFamilyCUDA              = "accelerator.cuda.runtime"
	localEnvironmentFamilyNativeLlama       = "native-engine-package.llama"
	localEnvironmentFamilyNativeSDCPP       = "native-engine-package.stablediffusion-ggml"
	localEnvironmentFamilyNativeAudioCPP    = "native-engine-package.audio-cpp"
	localEnvironmentFamilyNativeONNXRuntime = "native-engine-package.onnxruntime"
	localEnvironmentFamilyESpeakNG          = "native-library.espeak-ng"
	localEnvironmentFamilyMediaCodec        = "native-tool.media-codec"
	localEnvironmentFamilyPythonUV          = "python.tool.uv"
	localEnvironmentFamilyPythonRuntime     = "python.runtime"
	localEnvironmentFamilyPythonVenv        = "python.venv"
	localEnvironmentFamilyPythonPackageSet  = "python.package-set"
	localEnvironmentFamilyPythonTorchWheel  = "python.torch-wheel"
)

type localEnvironmentPlanRequest struct {
	IncludeMediaCodec  bool
	PackID             string
	ConsumerScope      string
	HostProfile        *runtimev1.LocalDeviceProfile
	RuntimeDataRoot    string
	CandidateLoadoutID string
	CandidateRevision  string
}

type localEnvironmentPlan struct {
	PlanID                     string
	PackID                     string
	ProductLabel               string
	HostProfileID              string
	PlatformTuple              string
	RuntimeDataRoot            string
	ConsumerScope              string
	CloudOnlyImpact            string
	State                      string
	ReasonCode                 string
	Dependencies               []localEnvironmentPlanDependency
	RequiredDependencyFamilies []string
	AggregateSizeKnown         bool
	AggregateSizeBytes         int64
	StorageCategories          []string
	SourceOwners               []string
	NoSystemMutation           bool
	CandidateLoadoutID         string
	CandidateRevision          string
}

type localEnvironmentPlanDependency struct {
	DependencyFamily       string
	DependencyID           string
	ConsumerScope          string
	Required               bool
	State                  string
	SourceKind             string
	ConfirmationRequired   bool
	SelectedSourceRecordID string
	EnvironmentKey         string
	CanonicalRoot          string
	ReasonCode             string
	Detail                 string
}

type localComputePackDefinition struct {
	PackID                     string
	ProductLabel               string
	RequiredDependencyFamilies []string
	OptionalDependencyFamilies []string
	CloudOnlyImpact            string
}

// @nimi-authority: rule.nimi.runtime.local-compute.r066
func localEnvironmentTargetForDriver(driver capabilitydriver.Driver, host localEnvironmentHostProfileState) (string, string, bool) {
	switch driver.(type) {
	case capabilitydriver.SpleeterDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") {
			return "local-audio-separation", engine.SpleeterConsumerID, true
		}
		return "", "", false
	case capabilitydriver.ONNXImageDriver:
		if _, err := engine.ONNXRuntimePackageForPlatform(localEnvironmentPlatformTuple(host)); err == nil {
			return "local-image-analysis", engine.ONNXRuntimeImageConsumerID, true
		}
		return "", "", false
	case capabilitydriver.BasicPitchDriver:
		if _, err := engine.ONNXRuntimePackageForPlatform(localEnvironmentPlatformTuple(host)); err == nil {
			return "local-music-notes", engine.ONNXRuntimeCPUConsumerID, true
		}
		return "", "", false
	case capabilitydriver.HyperSwapImageDriver, capabilitydriver.HyperSwapVideoDriver:
		if strings.EqualFold(host.OS, "darwin") && strings.EqualFold(host.Arch, "arm64") {
			return "local-face-swap", engine.FaceSwapConsumerID, true
		}
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") && localEnvironmentHostSupportsCUDA(host) {
			return "local-face-swap", engine.FaceSwapConsumerID, true
		}
		return "", "", false
	case capabilitydriver.InsightFaceImageDriver, capabilitydriver.InsightFaceVideoDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") && localEnvironmentHostSupportsCUDA(host) {
			return "local-face-swap", engine.FaceSwapConsumerID, true
		}
		return "", "", false
	case capabilitydriver.LocateAnythingDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") && localEnvironmentHostSupportsCUDA(host) ||
			strings.EqualFold(host.OS, "darwin") && strings.EqualFold(host.Arch, "arm64") {
			return "local-vision", engine.VisionLocateConsumerID, true
		}
		return "", "", false
	case capabilitydriver.GNMTrackDriver:
		// The consumer is required even when this PC loses CUDA. Keep
		// its identity so readiness can distinguish an unsupported host
		// from a Driver that needs no managed environment.
		return "local-vision", engine.GNMTrackConsumerID, localEnvironmentPlatformTuple(host) == "windows/amd64" && localEnvironmentHostSupportsCUDA(host)
	case capabilitydriver.GroundingDinoDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") && localEnvironmentHostSupportsCUDA(host) {
			return "local-vision", engine.GroundingDinoConsumerID, true
		}
		return "", "", false
	case capabilitydriver.LlamaTextDriver, capabilitydriver.LlamaEmbedDriver, capabilitydriver.LlamaRerankDriver:
		if strings.EqualFold(strings.TrimSpace(host.OS), "windows") &&
			strings.EqualFold(strings.TrimSpace(host.Arch), "amd64") &&
			localEnvironmentHostSupportsCUDA(host) {
			return "local-text", "llama.cpp.cuda", true
		}
		if strings.EqualFold(strings.TrimSpace(host.OS), "darwin") &&
			strings.EqualFold(strings.TrimSpace(host.Arch), "arm64") {
			return "local-text", "llama.cpp.metal", true
		}
		return "", "", false
	case capabilitydriver.Wan22VideoDriver:
		if strings.EqualFold(strings.TrimSpace(host.OS), "windows") && strings.EqualFold(strings.TrimSpace(host.Arch), "amd64") && localEnvironmentHostSupportsCUDA(host) {
			return "local-image-native", stableDiffusionCUDAConsumerID, true
		}
		return "", "", false
	case capabilitydriver.StableDiffusionImageDriver, capabilitydriver.StableDiffusionVideoDriver, capabilitydriver.UpscaleDriver:
		if strings.EqualFold(strings.TrimSpace(host.OS), "windows") && strings.EqualFold(strings.TrimSpace(host.Arch), "amd64") && localEnvironmentHostSupportsCUDA(host) {
			return "local-image-native", stableDiffusionCUDAConsumerID, true
		}
		if strings.EqualFold(strings.TrimSpace(host.OS), "darwin") && strings.EqualFold(strings.TrimSpace(host.Arch), "arm64") {
			return "local-image-native", "stable-diffusion.cpp.metal", true
		}
		return "", "", false
	case capabilitydriver.MiniMaxMusic3AudioCppDriver, capabilitydriver.YuE2AudioCppDriver, capabilitydriver.SheetSage2AudioCppDriver,
		capabilitydriver.HTDemucsAudioCppDriver:
		return "local-music-native", audioCppCUDAConsumerID, true
	case capabilitydriver.SeedVCAudioCppDriver:
		if strings.EqualFold(strings.TrimSpace(host.OS), "darwin") {
			return "", "", false
		}
		return "local-music-native", audioCppCUDAConsumerID, true
	case capabilitydriver.VeVo2AudioCppDriver:
		if host.OS == "darwin" && host.Arch == "arm64" {
			return "local-music-native-cpu", audioCppVeVo2CPUConsumerID, true
		}
		if host.OS == "windows" && host.Arch == "amd64" && localEnvironmentHostSupportsCUDA(host) {
			return "local-music-native", audioCppCUDAConsumerID, true
		}
		return "", "", false
	case capabilitydriver.Qwen3TTSAudioCppDriver:
		return "local-speech-native", audioCppQwen3TTSCUDAConsumerID, true
	case capabilitydriver.AudioCppSpeechRegisteredDriver:
		registration := driver.(capabilitydriver.AudioCppSpeechRegisteredDriver).AudioCppSpeechRegistration()
		return "local-speech-native", registration.ConsumerID, true
	case capabilitydriver.Qwen3TTSDriver, capabilitydriver.Qwen3VoiceCreateDriver, capabilitydriver.Qwen3VoiceLibraryDriver:
		return "local-speech", "speech.qwen3-tts.python", true
	case capabilitydriver.VoxCPMDriver:
		switch localEnvironmentPlatformTuple(host) {
		case "darwin/arm64":
			return mlxVoxCPMPackID, capabilitydriver.VoxCPMMLXConsumerID, true
		case "windows/amd64":
			return "local-speech", "speech.voxcpm.python", true
		default:
			return "", "", false
		}
	case capabilitydriver.Qwen3ASRDriver:
		return "local-speech", "speech.qwen3-asr.python", true
	case capabilitydriver.Qwen3ASRTransformersDriver, capabilitydriver.Qwen3ASRAlignedDriver:
		return "local-speech", "speech.qwen3-asr-transformers.python", true
	case capabilitydriver.FasterWhisperDriver:
		return "local-speech", "speech.faster-whisper.python", true
	case capabilitydriver.FasterWhisperSherpaDriver:
		if _, err := engine.SherpaPackageForPlatform(localEnvironmentPlatformTuple(host)); err == nil {
			return sherpaSpeechDiarizedPackID, sherpaWhisperDiarizationCPUConsumerID, true
		}
		return "", "", false
	case capabilitydriver.SherpaSpeakerEmbedDriver:
		if _, err := engine.SherpaPackageForPlatform(localEnvironmentPlatformTuple(host)); err == nil {
			return sherpaSpeakerEmbedPackID, sherpaSpeakerEmbedCPUConsumerID, true
		}
		return "", "", false
	case capabilitydriver.DemucsDriver:
		return "local-speech", "speech.demucs.python", true
	case capabilitydriver.DocumentDriver:
		if docDriver := driver.(capabilitydriver.DocumentDriver); docDriver.Contract == capabilitydriver.LayoutDriver.Contract {
			if _, err := engine.ONNXRuntimePackageForPlatform(localEnvironmentPlatformTuple(host)); err == nil {
				return "local-document-layout", engine.ONNXRuntimeDocumentConsumerID, true
			}
			return "", "", false
		}
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") || strings.EqualFold(host.OS, "darwin") && strings.EqualFold(host.Arch, "arm64") {
			return "local-document", engine.DocumentConsumerID, true
		}
		return "", "", false
	case capabilitydriver.GNMHeadDriver:
		if localEnvironmentPlatformTuple(host) == "windows/amd64" {
			return "local-gnm-head", engine.GNMHeadConsumerID, true
		}
		return "", "", false
	case capabilitydriver.SpacyDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") || strings.EqualFold(host.OS, "darwin") && strings.EqualFold(host.Arch, "arm64") {
			return "local-nlp", engine.TextAnnotationConsumerID, true
		}
		return "", "", false
	case capabilitydriver.SpacyTrfDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") {
			return "local-nlp-transformer", engine.TextAnnotationTrfConsumerID, true
		}
		return "", "", false
	case capabilitydriver.LayaDriver:
		if strings.EqualFold(host.OS, "windows") && strings.EqualFold(host.Arch, "amd64") || strings.EqualFold(host.OS, "darwin") && strings.EqualFold(host.Arch, "arm64") {
			return localDecisionPackID, engine.TextDecisionConsumerID, true
		}
		return "", "", false
	default:
		return "", "", false
	}
}

func (s *Service) resolveLocalEnvironmentPlan(ctx context.Context, req localEnvironmentPlanRequest) (localEnvironmentPlan, error) {
	if err := ctx.Err(); err != nil {
		return localEnvironmentPlan{}, err
	}
	packID := strings.TrimSpace(req.PackID)
	def, ok := localComputePackByID(packID)
	if !ok {
		return localEnvironmentPlan{
			PlanID:          "localenv_plan_" + shortHash(packID+"|unsupported"),
			PackID:          packID,
			CloudOnlyImpact: "none",
			State:           localEnvironmentStateUnsupported,
			ReasonCode:      "LOCAL_ENVIRONMENT_PACK_UNSUPPORTED",
		}, nil
	}
	if strings.TrimSpace(req.ConsumerScope) == audioCppInflectTTSConsumerID {
		def.RequiredDependencyFamilies = append(def.RequiredDependencyFamilies, localEnvironmentFamilyESpeakNG)
	}
	if req.IncludeMediaCodec && !stringSliceContains(def.RequiredDependencyFamilies, localEnvironmentFamilyMediaCodec) {
		def.RequiredDependencyFamilies = append(def.RequiredDependencyFamilies, localEnvironmentFamilyMediaCodec)
	}

	profile := cloneDeviceProfile(req.HostProfile)
	if profile == nil {
		profile = collectDeviceProfile(ctx)
	}
	if err := ctx.Err(); err != nil {
		return localEnvironmentPlan{}, err
	}
	hostState := localEnvironmentHostProfileFromDeviceProfile(profile)
	runtimeDataRoot := strings.TrimSpace(req.RuntimeDataRoot)
	if runtimeDataRoot == "" {
		runtimeDataRoot = s.localEnvironmentRuntimeDataRoot()
	}
	consumerScope := strings.TrimSpace(req.ConsumerScope)
	if consumerScope == "" {
		consumerScope = def.PackID
	}
	platformTuple := localEnvironmentPlatformTuple(hostState)

	if err := ctx.Err(); err != nil {
		return localEnvironmentPlan{}, err
	}
	s.mu.Lock()
	if err := ctx.Err(); err != nil {
		s.mu.Unlock()
		return localEnvironmentPlan{}, err
	}
	if s.localEnvironmentHostProfiles == nil {
		s.localEnvironmentHostProfiles = make(map[string]localEnvironmentHostProfileState)
	}
	// This is the latest observation, not durable activation or admission
	// evidence. Real state mutations may include it in their existing snapshot;
	// merely refreshing SavedAt must not rewrite the complete local state.
	s.localEnvironmentHostProfiles[hostState.HostProfileID] = hostState
	s.mu.Unlock()

	firstRunLlamaCUDARequired := s.localEnvironmentFirstRunLlamaCUDARequired(def, hostState, consumerScope)

	dependencies := make([]localEnvironmentPlanDependency, 0, len(def.RequiredDependencyFamilies)+len(def.OptionalDependencyFamilies))
	for _, family := range def.RequiredDependencyFamilies {
		if err := ctx.Err(); err != nil {
			return localEnvironmentPlan{}, err
		}
		dependencyConsumerScope := localEnvironmentDependencyConsumerScope(def, family, hostState, consumerScope, firstRunLlamaCUDARequired)
		if resolved, ok := s.resolveExpandedLocalEnvironmentDependencies(def, family, true, hostState, platformTuple, runtimeDataRoot, consumerScope); ok {
			dependencies = append(dependencies, resolved...)
			continue
		}
		dependencies = append(dependencies, s.resolveLocalEnvironmentDependency(def, family, true, hostState, platformTuple, runtimeDataRoot, dependencyConsumerScope))
	}
	for _, family := range def.OptionalDependencyFamilies {
		if err := ctx.Err(); err != nil {
			return localEnvironmentPlan{}, err
		}
		required := localEnvironmentOptionalDependencyRequiredForConsumer(def, family, hostState, consumerScope, firstRunLlamaCUDARequired)
		dependencyConsumerScope := localEnvironmentDependencyConsumerScope(def, family, hostState, consumerScope, firstRunLlamaCUDARequired)
		if resolved, ok := s.resolveExpandedLocalEnvironmentDependencies(def, family, required, hostState, platformTuple, runtimeDataRoot, consumerScope); ok {
			dependencies = append(dependencies, resolved...)
			continue
		}
		dependencies = append(dependencies, s.resolveLocalEnvironmentDependency(def, family, required, hostState, platformTuple, runtimeDataRoot, dependencyConsumerScope))
	}
	for i := range dependencies {
		if err := ctx.Err(); err != nil {
			return localEnvironmentPlan{}, err
		}
		dependencies[i] = s.resolveLocalEnvironmentPlanDependencyJobProjection(dependencies[i])
	}
	if err := ctx.Err(); err != nil {
		return localEnvironmentPlan{}, err
	}
	if err := s.rememberLocalEnvironmentPlanDependencyContracts(ctx, dependencies); err != nil {
		if contextErr := ctx.Err(); contextErr != nil {
			return localEnvironmentPlan{}, contextErr
		}
		s.logger.Error("persist local environment plan dependency contracts", "error", err)
		return localEnvironmentPlan{}, localEnvironmentJobControlError(codes.Internal, "local environment plan dependency contracts could not be persisted", "refresh_local_environment_plan")
	}

	state, reasonCode := localEnvironmentPlanState(dependencies)
	requiredFamilies, aggregateSizeKnown, aggregateSizeBytes, storageCategories, sourceOwners := localEnvironmentPlanConfirmationProjection(dependencies)

	plan := localEnvironmentPlan{
		PackID:                     def.PackID,
		ProductLabel:               def.ProductLabel,
		HostProfileID:              hostState.HostProfileID,
		PlatformTuple:              platformTuple,
		RuntimeDataRoot:            runtimeDataRoot,
		ConsumerScope:              consumerScope,
		CloudOnlyImpact:            def.CloudOnlyImpact,
		State:                      state,
		ReasonCode:                 reasonCode,
		Dependencies:               dependencies,
		RequiredDependencyFamilies: requiredFamilies,
		AggregateSizeKnown:         aggregateSizeKnown,
		AggregateSizeBytes:         aggregateSizeBytes,
		StorageCategories:          storageCategories,
		SourceOwners:               sourceOwners,
		NoSystemMutation:           true,
		CandidateLoadoutID:         strings.TrimSpace(req.CandidateLoadoutID),
		CandidateRevision:          strings.TrimSpace(req.CandidateRevision),
	}
	plan.PlanID = localEnvironmentPlanIdentity(plan)
	if err := ctx.Err(); err != nil {
		return localEnvironmentPlan{}, err
	}
	return plan, nil
}

// localEnvironmentPlanIdentity binds the plan to the candidate execution
// identity when one was resolved, so a material candidate change (a committed
// candidate revision rotation) invalidates the plan and forces recomputation.
// Selection state is never an input, so selecting or clearing a Loadout does
// not disturb a candidate plan.
func localEnvironmentPlanIdentity(plan localEnvironmentPlan) string {
	parts := make([]string, 0, 18+len(plan.Dependencies)*6)
	appendPart := func(value string) {
		parts = append(parts, strconv.Itoa(len(value))+":"+value)
	}
	for _, value := range []string{
		plan.PackID,
		plan.HostProfileID,
		plan.PlatformTuple,
		plan.RuntimeDataRoot,
		plan.ConsumerScope,
		plan.CloudOnlyImpact,
		plan.CandidateLoadoutID,
		plan.CandidateRevision,
	} {
		appendPart(strings.TrimSpace(value))
	}
	for _, dep := range plan.Dependencies {
		if !dep.Required {
			continue
		}
		for _, value := range []string{
			dep.DependencyFamily,
			dep.DependencyID,
			dep.EnvironmentKey,
			dep.SourceKind,
			dep.ConsumerScope,
		} {
			appendPart(strings.TrimSpace(value))
		}
	}
	for _, family := range plan.RequiredDependencyFamilies {
		appendPart(strings.TrimSpace(family))
	}
	appendPart(strconv.FormatBool(plan.AggregateSizeKnown))
	appendPart(strconv.FormatInt(plan.AggregateSizeBytes, 10))
	for _, category := range plan.StorageCategories {
		appendPart(strings.TrimSpace(category))
	}
	for _, owner := range plan.SourceOwners {
		appendPart(strings.TrimSpace(owner))
	}
	appendPart(strconv.FormatBool(plan.NoSystemMutation))
	return "localenv_plan_" + shortHash(strings.Join(parts, "\x1f"))
}

func localEnvironmentPlanConfirmationProjection(dependencies []localEnvironmentPlanDependency) ([]string, bool, int64, []string, []string) {
	requiredFamilies := make([]string, 0, len(dependencies))
	storageCategories := make([]string, 0, 3)
	familySeen := make(map[string]struct{}, len(dependencies))
	categorySeen := make(map[string]struct{}, 3)
	hasRequired := false

	for _, dep := range dependencies {
		if !dep.Required {
			continue
		}
		hasRequired = true
		family := strings.TrimSpace(dep.DependencyFamily)
		if _, ok := familySeen[family]; family != "" && !ok {
			familySeen[family] = struct{}{}
			requiredFamilies = append(requiredFamilies, family)
		}
		category := localEnvironmentDependencyStorageCategory(family)
		if _, ok := categorySeen[category]; category != "" && !ok {
			categorySeen[category] = struct{}{}
			storageCategories = append(storageCategories, category)
		}
	}

	if !hasRequired {
		return requiredFamilies, false, 0, storageCategories, nil
	}
	// The current plan contract has no complete positive byte-size source for
	// every materializer in a capability DAG. Never infer a zero-byte download
	// from ready state or an absent estimate.
	return requiredFamilies, false, 0, storageCategories, []string{"RuntimeLocalService"}
}

func localEnvironmentDependencyStorageCategory(family string) string {
	switch family {
	case localEnvironmentFamilyCUDA, localEnvironmentFamilyMediaCodec, localEnvironmentFamilyESpeakNG, localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonTorchWheel:
		return "dependencies"
	case localEnvironmentFamilyNativeLlama, localEnvironmentFamilyNativeSDCPP, localEnvironmentFamilyNativeAudioCPP, localEnvironmentFamilyNativeONNXRuntime, localEnvironmentFamilyNativeSherpaONNX, capabilitydriver.VoxCPMMLXDependencyFamily,
		localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet:
		return "environments"
	default:
		return ""
	}
}

func (s *Service) resolveLocalEnvironmentPlanDependencyJobProjection(dep localEnvironmentPlanDependency) localEnvironmentPlanDependency {
	if !localEnvironmentDependencyBlocksActivation(dep.State) {
		return dep
	}
	job, ok := s.latestLocalEnvironmentDependencyJobForDependency(dep.EnvironmentKey, dep.DependencyFamily, dep.DependencyID, dep.ConsumerScope)
	if !ok {
		return dep
	}
	switch strings.TrimSpace(job.State) {
	case localEnvironmentStateQueued, localEnvironmentStateDownloading, localEnvironmentStateVerifying, localEnvironmentStateInstalling,
		localEnvironmentStateRepairRequired, localEnvironmentStateFailed, localEnvironmentStateCancelled, localEnvironmentStateUnsupported:
	default:
		return dep
	}
	// A previous materializer refusal must not permanently mask current
	// admission. After a Runtime update, the supported dependency can be
	// started again from this newly resolved plan.
	if strings.TrimSpace(job.State) == localEnvironmentStateUnsupported && dep.State != localEnvironmentStateUnsupported {
		return dep
	}
	dep.State = strings.TrimSpace(job.State)
	dep.ConfirmationRequired = false
	if sourceKind := strings.TrimSpace(job.SourceKind); sourceKind != "" {
		dep.SourceKind = sourceKind
	}
	dep.CanonicalRoot = strings.TrimSpace(job.CanonicalRoot)
	dep.SelectedSourceRecordID = strings.TrimSpace(job.SelectedSourceRecordID)
	dep.Detail = strings.TrimSpace(job.FailureDetail)
	dep.ReasonCode = localEnvironmentActivationDependencyReason(dep.State)
	return dep
}

func localEnvironmentPlanState(dependencies []localEnvironmentPlanDependency) (string, string) {
	state := localEnvironmentStateReadyManaged
	reasonCode := "LOCAL_ENVIRONMENT_PLAN_READY"
	for _, dep := range dependencies {
		if !dep.Required || !localEnvironmentDependencyBlocksActivation(dep.State) {
			continue
		}
		if state == localEnvironmentStateReadyManaged {
			state = localEnvironmentStateNeedsConfirmation
			reasonCode = "LOCAL_ENVIRONMENT_PLAN_REQUIRES_SETUP"
		}
		switch strings.TrimSpace(dep.State) {
		case localEnvironmentStateUnsupported:
			return localEnvironmentStateUnsupported, "LOCAL_ENVIRONMENT_PLAN_UNSUPPORTED"
		case localEnvironmentStateRepairRequired:
			return localEnvironmentStateRepairRequired, "LOCAL_ENVIRONMENT_PLAN_REPAIR_REQUIRED"
		case localEnvironmentStateFailed:
			return localEnvironmentStateFailed, "LOCAL_ENVIRONMENT_PLAN_FAILED"
		case localEnvironmentStateCancelled:
			return localEnvironmentStateCancelled, "LOCAL_ENVIRONMENT_PLAN_CANCELLED"
		case localEnvironmentStateQueued, localEnvironmentStateDownloading, localEnvironmentStateVerifying, localEnvironmentStateInstalling:
			return dep.State, "LOCAL_ENVIRONMENT_PLAN_SETUP_IN_PROGRESS"
		}
	}
	return state, reasonCode
}

func (s *Service) resolveLocalEnvironmentDependency(def localComputePackDefinition, family string, required bool, hostState localEnvironmentHostProfileState, platformTuple string, runtimeDataRoot string, consumerScope string) localEnvironmentPlanDependency {
	dependencyID := defaultLocalEnvironmentDependencyID(def.PackID, family)
	return s.resolveLocalEnvironmentDependencyWithID(def, family, dependencyID, required, hostState, platformTuple, runtimeDataRoot, consumerScope)
}

func (s *Service) resolveLocalEnvironmentDependencyWithID(def localComputePackDefinition, family string, dependencyID string, required bool, hostState localEnvironmentHostProfileState, platformTuple string, runtimeDataRoot string, consumerScope string) localEnvironmentPlanDependency {
	environmentKey := localEnvironmentKey(family, dependencyID, hostState.HostProfileID, platformTuple, runtimeDataRoot)
	var torchIdentityErr error
	switch family {
	case localEnvironmentFamilyNativeLlama:
		s.mu.RLock()
		version := strings.TrimSpace(s.llamaEngineVersion)
		s.mu.RUnlock()
		environmentKey = localEnvironmentNativeLlamaKey(version, platformTuple)
	case localEnvironmentFamilyPythonUV:
		environmentKey = localEnvironmentManagedUVKey(platformTuple, runtimeDataRoot)
	case localEnvironmentFamilyPythonRuntime:
		dependencyID = localEnvironmentPythonRuntimeDependencyID()
		environmentKey = localEnvironmentPythonRuntimeKey(platformTuple, runtimeDataRoot)
	case localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet:
		if strings.HasPrefix(strings.TrimSpace(dependencyID), "python-profile.") {
			environmentKey = localEnvironmentPythonProfileKey(family, dependencyID, runtimeDataRoot)
		}
	case localEnvironmentFamilyPythonTorchWheel:
		var identity engine.PythonTorchWheelDependencyIdentity
		identity, torchIdentityErr = engine.ResolvePythonTorchWheelDependencyIdentity(consumerScope)
		if torchIdentityErr == nil {
			dependencyID = localEnvironmentPythonTorchWheelDependencyID(identity)
			environmentKey = localEnvironmentPythonTorchWheelKey(identity, platformTuple, runtimeDataRoot)
		}
	}
	dep := localEnvironmentPlanDependency{
		DependencyFamily: family,
		DependencyID:     dependencyID,
		ConsumerScope:    strings.TrimSpace(consumerScope),
		Required:         required,
		EnvironmentKey:   environmentKey,
		State:            localEnvironmentStateNeedsConfirmation,
		SourceKind:       localEnvironmentSourceManaged,
		ReasonCode:       "LOCAL_ENVIRONMENT_DEPENDENCY_CONFIRMATION_REQUIRED",
	}
	if torchIdentityErr != nil {
		dep.State = localEnvironmentStateUnsupported
		dep.SourceKind = localEnvironmentSourceUnavailable
		dep.ConfirmationRequired = false
		dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
		dep.Detail = torchIdentityErr.Error()
		return dep
	}

	if family == localEnvironmentFamilyCUDA &&
		!localEnvironmentHostSupportsCUDA(hostState) &&
		!localEnvironmentCUDAConsumerScopeRequiresRuntime(consumerScope) {
		dep.State = localEnvironmentStateUnsupported
		dep.SourceKind = localEnvironmentSourceUnavailable
		dep.ConfirmationRequired = false
		dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
		return dep
	}
	if family == localEnvironmentFamilyNativeSDCPP && strings.TrimSpace(dependencyID) == "stable-diffusion.cpp.package" {
		if _, ok := nativeSDCPPPackageContractForEnvironment(environmentKey, dep.ConsumerScope); !ok {
			dep.State = localEnvironmentStateUnsupported
			dep.SourceKind = localEnvironmentSourceUnavailable
			dep.ConfirmationRequired = false
			dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
			return dep
		}
	}
	if family == localEnvironmentFamilyNativeAudioCPP {
		if _, err := engine.AudioCppPackageForPlatform(platformTuple); err != nil || !stringSliceContains(audioCppSelectedConsumersForPlatform(platformTuple), consumerScope) {
			dep.State, dep.SourceKind, dep.ReasonCode = localEnvironmentStateUnsupported, localEnvironmentSourceUnavailable, "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
			dep.ConfirmationRequired = false
			return dep
		}
	}
	if family == localEnvironmentFamilyNativeONNXRuntime {
		trimmedConsumer := strings.TrimSpace(consumerScope)
		if _, err := engine.ONNXRuntimePackageForPlatform(platformTuple); err != nil ||
			(trimmedConsumer != engine.ONNXRuntimeCPUConsumerID &&
				trimmedConsumer != engine.ONNXRuntimeImageConsumerID &&
				trimmedConsumer != engine.ONNXRuntimeDocumentConsumerID) {
			dep.State, dep.SourceKind, dep.ReasonCode = localEnvironmentStateUnsupported, localEnvironmentSourceUnavailable, "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
			dep.ConfirmationRequired = false
			return dep
		}
	}
	if family == localEnvironmentFamilyNativeMLX {
		if _, err := engine.MLXPackageForPlatform(platformTuple); err != nil || consumerScope != capabilitydriver.VoxCPMMLXConsumerID {
			dep.State, dep.SourceKind, dep.ReasonCode = localEnvironmentStateUnsupported, localEnvironmentSourceUnavailable, "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
			dep.ConfirmationRequired = false
			return dep
		}
	}
	if family == localEnvironmentFamilyNativeSherpaONNX {
		if _, err := engine.SherpaPackageForPlatform(platformTuple); err != nil || !stringSliceContains(sherpaONNXSelectedConsumersForPlatform(platformTuple), consumerScope) {
			dep.State, dep.SourceKind, dep.ReasonCode = localEnvironmentStateUnsupported, localEnvironmentSourceUnavailable, "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
			dep.ConfirmationRequired = false
			return dep
		}
	}
	if family == localEnvironmentFamilyMediaCodec && !engine.MediaCodecSupported(hostState.OS, hostState.Arch) {
		dep.State, dep.SourceKind, dep.ReasonCode = localEnvironmentStateUnsupported, localEnvironmentSourceUnavailable, "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
		dep.ConfirmationRequired = false
		return dep
	}
	if family == localEnvironmentFamilyESpeakNG && (!strings.EqualFold(strings.TrimSpace(hostState.OS), "windows") || !strings.EqualFold(strings.TrimSpace(hostState.Arch), "amd64")) {
		dep.State = localEnvironmentStateUnsupported
		dep.SourceKind = localEnvironmentSourceUnavailable
		dep.ConfirmationRequired = false
		dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
		return dep
	}

	if record, ok := s.localEnvironmentSelectedSourceRecordForDependency(environmentKey, family, dependencyID, dep.ConsumerScope); ok {
		dep.SourceKind = record.SourceKind
		dep.SelectedSourceRecordID = record.RecordID
		dep.CanonicalRoot = record.CanonicalRoot
		if family == localEnvironmentFamilyMediaCodec && !engine.MediaCodecVersionMatches(hostState.OS, hostState.Arch, record.Version) {
			dep.State, dep.ReasonCode = localEnvironmentStateRepairRequired, "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
			return dep
		}
		if err := validateLocalEnvironmentSelectedSourceRecord(record); err != nil {
			dep.State = localEnvironmentStateRepairRequired
			dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
			dep.Detail = err.Error()
			return dep
		}
		if err := validateLocalEnvironmentSelectedSourceLocalArtifacts(record); err != nil {
			dep.State = localEnvironmentStateRepairRequired
			dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
			dep.Detail = err.Error()
			return dep
		}
		if err := validateNativeSelectedSourceVersion(record, dep.ConsumerScope); err != nil {
			dep.State = localEnvironmentStateRepairRequired
			dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
			dep.Detail = err.Error()
			return dep
		}
		if family == localEnvironmentFamilyPythonPackageSet {
			plane := localPythonAcceleratorPlaneForPack(def.PackID, dep.ConsumerScope, hostState)
			expectedProfile, err := engine.ResolvePythonDependencyProfileIdentity(dep.ConsumerScope, platformTuple, plane)
			storedLockHash := strings.TrimSpace(record.Hashes["exact_lock_sha256"])
			storedProfileDigest := strings.TrimSpace(record.Hashes["profile_digest"])
			if err != nil || storedLockHash != expectedProfile.ExactLockDigest || storedProfileDigest != expectedProfile.ProfileDigest || strings.TrimSpace(record.Version) != expectedProfile.ProfileDigest {
				dep.State = localEnvironmentStateRepairRequired
				dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
				dep.Detail = "LOCAL_ENVIRONMENT_DEPENDENCY_PROFILE_DRIFT"
				return dep
			}
			if err := engine.VerifyPythonDependencyProfileStaticContent(record.CanonicalRoot, dep.ConsumerScope, expectedProfile); err != nil {
				dep.State = localEnvironmentStateRepairRequired
				dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
				dep.Detail = "LOCAL_ENVIRONMENT_DEPENDENCY_PROFILE_DRIFT: " + err.Error()
				return dep
			}
		}
		if family == localEnvironmentFamilyPythonTorchWheel {
			expectedIdentity, err := engine.ResolvePythonTorchWheelDependencyIdentity(dep.ConsumerScope)
			storedLockHash := strings.TrimSpace(record.Hashes["wheel_lock_hash"])
			if err != nil || storedLockHash != expectedIdentity.WheelLockHash {
				dep.State = localEnvironmentStateRepairRequired
				dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
				dep.Detail = "LOCAL_ENVIRONMENT_TORCH_WHEEL_LOCK_DRIFT"
				return dep
			}
		}
		switch strings.TrimSpace(record.RepairState) {
		case localEnvironmentRepairRequired, localEnvironmentRepairRunning, localEnvironmentRepairFailed:
			dep.State = localEnvironmentStateRepairRequired
			dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_REPAIR_REQUIRED"
		default:
			if record.SourceKind == localEnvironmentSourceSystem {
				dep.State = localEnvironmentStateReadySystem
				dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_READY_SYSTEM"
			} else if record.SourceKind == localEnvironmentSourceUnavailable {
				dep.State = localEnvironmentStateUnsupported
				dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED"
			} else {
				dep.State = localEnvironmentStateReadyManaged
				dep.ReasonCode = "LOCAL_ENVIRONMENT_DEPENDENCY_READY_MANAGED"
			}
		}
		return dep
	}

	if family == localEnvironmentFamilyCUDA {
		return s.resolveLocalEnvironmentCUDAProjection(dep, consumerScope)
	}

	if family == localEnvironmentFamilyNativeLlama {
		version, valid := localEnvironmentNativeLlamaVersion(environmentKey)
		if mgr := s.engineManagerOrNil(); valid && mgr != nil {
			for _, info := range mgr.ListEngines() {
				if info.Engine == "llama" && info.Version == version && info.BinaryPath != "" && mgr.VerifyEngineBinaryDependency("llama", version, info.BinaryPath) == nil {
					dep.CanonicalRoot = info.BinaryPath
					dep.Detail = "LOCAL_ENVIRONMENT_SHARED_PACKAGE_AVAILABLE"
					break
				}
			}
		}
	}
	dep.ConfirmationRequired = true
	return dep
}

func (s *Service) resolveExpandedLocalEnvironmentDependencies(def localComputePackDefinition, family string, required bool, hostState localEnvironmentHostProfileState, platformTuple string, runtimeDataRoot string, consumerScope string) ([]localEnvironmentPlanDependency, bool) {
	if def.PackID != "local-speech" && def.PackID != sherpaSpeechDiarizedPackID && def.PackID != "local-vision" && def.PackID != "local-face-swap" && def.PackID != "local-document" && def.PackID != "local-gnm-head" && def.PackID != "local-nlp" && def.PackID != "local-nlp-transformer" && def.PackID != "local-audio-separation" && def.PackID != localDecisionPackID {
		return nil, false
	}
	if family != localEnvironmentFamilyPythonUV &&
		family != localEnvironmentFamilyPythonRuntime &&
		family != localEnvironmentFamilyPythonVenv &&
		family != localEnvironmentFamilyPythonPackageSet &&
		family != localEnvironmentFamilyPythonTorchWheel &&
		family != localEnvironmentFamilyCUDA {
		return nil, false
	}
	if family == localEnvironmentFamilyCUDA && !localEnvironmentHostSupportsCUDA(hostState) {
		return nil, false
	}
	consumers := localSpeechPlanConsumers(consumerScope)
	if def.PackID == sherpaSpeechDiarizedPackID {
		consumers = []string{"speech.faster-whisper.python"}
	}
	if def.PackID == "local-audio-separation" {
		consumers = []string{engine.SpleeterConsumerID}
	}
	if def.PackID == "local-document" {
		consumers = []string{engine.DocumentConsumerID}
	}
	if def.PackID == "local-gnm-head" {
		consumers = []string{engine.GNMHeadConsumerID}
	}
	if def.PackID == "local-nlp" {
		consumers = []string{engine.TextAnnotationConsumerID}
	}
	if def.PackID == "local-nlp-transformer" {
		consumers = []string{engine.TextAnnotationTrfConsumerID}
	}
	if def.PackID == "local-vision" {
		visionConsumer := engine.VisionLocateConsumerID
		if consumerScope == engine.GroundingDinoConsumerID || consumerScope == engine.GNMTrackConsumerID {
			visionConsumer = consumerScope
		}
		consumers = []string{visionConsumer}
	}
	if def.PackID == "local-face-swap" {
		consumers = []string{engine.FaceSwapConsumerID}
	}
	if def.PackID == localDecisionPackID {
		consumers = []string{engine.TextDecisionConsumerID}
	}
	dependencies := make([]localEnvironmentPlanDependency, 0, len(consumers))
	for _, consumer := range consumers {
		dependencyID := defaultLocalEnvironmentDependencyID(def.PackID, family)
		dependencyConsumer := consumer
		plane := localPythonAcceleratorPlaneForPack(def.PackID, consumer, hostState)
		if family == localEnvironmentFamilyPythonVenv || family == localEnvironmentFamilyPythonPackageSet {
			identity, err := engine.ResolvePythonDependencyProfileIdentity(consumer, platformTuple, plane)
			if err != nil {
				dependencies = append(dependencies, localEnvironmentUnsupportedPythonProfileDependency(family, required, consumer, runtimeDataRoot, err))
				continue
			}
			dependencyID = identity.DependencyID
		} else if family == localEnvironmentFamilyPythonTorchWheel {
			dependencyConsumer = consumer + "." + plane
		} else if family == localEnvironmentFamilyCUDA {
			dependencyID = cudaUserSpaceRuntimeDependencyID
			dependencyConsumer = consumer + ".cuda"
		}
		dependencies = append(dependencies, s.resolveLocalEnvironmentDependencyWithID(def, family, dependencyID, required, hostState, platformTuple, runtimeDataRoot, dependencyConsumer))
	}
	return dependencies, true
}

func localEnvironmentUnsupportedPythonProfileDependency(family string, required bool, consumer string, runtimeDataRoot string, cause error) localEnvironmentPlanDependency {
	dependencyID := "python-profile.unavailable"
	return localEnvironmentPlanDependency{
		DependencyFamily:     strings.TrimSpace(family),
		DependencyID:         dependencyID,
		ConsumerScope:        strings.TrimSpace(consumer),
		Required:             required,
		State:                localEnvironmentStateUnsupported,
		SourceKind:           localEnvironmentSourceUnavailable,
		EnvironmentKey:       localEnvironmentPythonProfileKey(family, dependencyID, runtimeDataRoot),
		ReasonCode:           "LOCAL_ENVIRONMENT_DEPENDENCY_UNSUPPORTED",
		Detail:               cause.Error(),
		ConfirmationRequired: false,
	}
}

func localSpeechPlanConsumers(consumerScope string) []string {
	switch strings.TrimSpace(consumerScope) {
	case "speech.demucs.python":
		return []string{"speech.demucs.python"}
	case "speech.qwen3-asr.python":
		return []string{"speech.qwen3-asr.python"}
	case "speech.qwen3-asr-transformers.python":
		return []string{"speech.qwen3-asr-transformers.python"}
	case "speech.faster-whisper.python":
		return []string{"speech.faster-whisper.python"}
	case "speech.qwen3-tts.python":
		return []string{"speech.qwen3-tts.python"}
	case "speech.voxcpm.python":
		return []string{"speech.voxcpm.python"}
	default:
		return []string{"speech.qwen3-asr.python", "speech.qwen3-tts.python"}
	}
}

func (s *Service) localEnvironmentFirstRunLlamaCUDARequired(def localComputePackDefinition, hostState localEnvironmentHostProfileState, consumerScope string) bool {
	if def.PackID != "local-text" || !localEnvironmentFirstRunConsumerScope(consumerScope) ||
		!strings.EqualFold(strings.TrimSpace(hostState.OS), "windows") ||
		!strings.EqualFold(strings.TrimSpace(hostState.Arch), "amd64") {
		return false
	}
	// The managed llama package selector and the shared CUDA dependency
	// resolver are both Engine-owned and use the same current-host accelerator
	// detection. Consult that resolver when the detailed device-profile probe
	// could not execute nvidia-smi: otherwise first-run may install the CUDA
	// llama package while omitting its required shared dependency from the
	// confirmed materialization plan.
	status := s.resolveSharedCUDADependencyStatus("llama.cpp.cuda")
	return status.State != engine.SharedAcceleratorDependencyUnsupported
}

func localEnvironmentOptionalDependencyRequiredForConsumer(def localComputePackDefinition, family string, hostState localEnvironmentHostProfileState, consumerScope string, firstRunLlamaCUDARequired bool) bool {
	if family != localEnvironmentFamilyCUDA {
		return false
	}
	scope := strings.TrimSpace(consumerScope)
	if localEnvironmentCUDAConsumerScopeRequiresRuntime(scope) {
		return true
	}
	if (def.PackID == "local-speech" || def.PackID == "local-vision" || def.PackID == localDecisionPackID) && localEnvironmentHostSupportsCUDA(hostState) {
		return true
	}
	return def.PackID == "local-text" &&
		(localEnvironmentHostSupportsCUDA(hostState) || firstRunLlamaCUDARequired) &&
		localEnvironmentFirstRunConsumerScope(scope)
}

func localEnvironmentDependencyConsumerScope(def localComputePackDefinition, family string, hostState localEnvironmentHostProfileState, consumerScope string, firstRunLlamaCUDARequired bool) string {
	if family == localEnvironmentFamilyMediaCodec {
		return "media-codec"
	}
	scope := strings.TrimSpace(consumerScope)
	if !localEnvironmentFirstRunConsumerScope(scope) {
		return scope
	}
	switch def.PackID {
	case "local-text":
		switch family {
		case localEnvironmentFamilyNativeLlama:
			if strings.EqualFold(strings.TrimSpace(hostState.OS), "darwin") && strings.EqualFold(strings.TrimSpace(hostState.Arch), "arm64") {
				return "llama.cpp.metal"
			}
			if strings.EqualFold(strings.TrimSpace(hostState.OS), "windows") && strings.EqualFold(strings.TrimSpace(hostState.Arch), "amd64") &&
				(localEnvironmentHostSupportsCUDA(hostState) || firstRunLlamaCUDARequired) {
				return "llama.cpp.cuda"
			}
			return scope
		case localEnvironmentFamilyCUDA:
			if localEnvironmentHostSupportsCUDA(hostState) || firstRunLlamaCUDARequired {
				return "llama.cpp.cuda"
			}
		}
	}
	return scope
}

func localEnvironmentCUDAConsumerScopeRequiresRuntime(consumerScope string) bool {
	trimmed := strings.TrimSpace(consumerScope)
	switch trimmed {
	case engine.GNMTrackConsumerID + ".cuda", engine.VisionLocateConsumerID + ".cuda", engine.GroundingDinoConsumerID + ".cuda", engine.TextDecisionConsumerID + ".cuda":
		return true
	case audioCppVeVo2CPUConsumerID:
		return false
	case "llama.cpp.cuda", stableDiffusionCUDAConsumerID, audioCppCUDAConsumerID, audioCppQwen3TTSCUDAConsumerID:
		return true
	default:
		return audioCppConsumerIDKnown(trimmed) || strings.HasPrefix(trimmed, "speech.") && strings.HasSuffix(trimmed, ".cuda")
	}
}

func localEnvironmentFirstRunConsumerScope(consumerScope string) bool {
	switch strings.TrimSpace(consumerScope) {
	case "first-run", "desktop.first-run":
		return true
	default:
		return false
	}
}

func localEnvironmentPythonRuntimeDependencyID() string {
	return "python-" + engine.ManagedPythonVersion + "-" + engine.ManagedPythonABI
}

func localEnvironmentPythonTorchWheelDependencyID(identity engine.PythonTorchWheelDependencyIdentity) string {
	return strings.Join([]string{
		"torch-" + strings.TrimSpace(identity.TorchVersion),
		strings.TrimSpace(identity.AcceleratorPlane) + "-" + strings.TrimSpace(identity.CUDAABI),
		"torch-wheel",
	}, ".")
}

func localEnvironmentHostSupportsCUDA(host localEnvironmentHostProfileState) bool {
	return host.GPUAvailable && strings.EqualFold(strings.TrimSpace(host.GPUVendor), "nvidia")
}

func localComputePackByID(packID string) (localComputePackDefinition, bool) {
	for _, def := range localComputePackDefinitions() {
		if def.PackID == strings.TrimSpace(packID) {
			return def, true
		}
	}
	return localComputePackDefinition{}, false
}

func localComputePackDefinitions() []localComputePackDefinition {
	return []localComputePackDefinition{
		{PackID: mlxVoxCPMPackID, ProductLabel: "VoxCPM2 speech synthesis", RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeMLX}, CloudOnlyImpact: "none"},
		{PackID: "local-music-native-cpu", ProductLabel: "Local singing voice conversion", RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeAudioCPP}, CloudOnlyImpact: "none"},
		{PackID: "local-audio-separation", ProductLabel: "Audio separation", RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet}, CloudOnlyImpact: "none"},
		{PackID: "local-image-analysis", ProductLabel: "Image analysis", RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeONNXRuntime}, CloudOnlyImpact: "none"},
		{PackID: "local-document-layout", ProductLabel: "Document layout analysis", RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeONNXRuntime}, CloudOnlyImpact: "none"},
		{PackID: "local-music-notes", ProductLabel: "Music note estimation", RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeONNXRuntime, localEnvironmentFamilyMediaCodec}, CloudOnlyImpact: "none"},
		{PackID: "local-gnm-head", ProductLabel: "3D head reconstruction", RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet}, CloudOnlyImpact: "none"},
		{PackID: "local-document", ProductLabel: "Document page analysis", RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet}, CloudOnlyImpact: "none"},
		{
			PackID: "local-nlp", ProductLabel: "Language analysis",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet},
			CloudOnlyImpact:            "none",
		},
		{
			PackID: "local-nlp-transformer", ProductLabel: "English transformer analysis",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet, localEnvironmentFamilyPythonTorchWheel},
			CloudOnlyImpact:            "none",
		},
		{
			PackID: "local-face-swap", ProductLabel: "Face replacement",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet},
			CloudOnlyImpact:            "none",
		},
		{
			PackID: "local-vision", ProductLabel: "Local vision",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet, localEnvironmentFamilyPythonTorchWheel},
			OptionalDependencyFamilies: []string{localEnvironmentFamilyCUDA}, CloudOnlyImpact: "none",
		},
		{
			PackID:                     "local-text",
			ProductLabel:               "Local text",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeLlama},
			OptionalDependencyFamilies: []string{localEnvironmentFamilyCUDA},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:                     "local-image-native",
			ProductLabel:               "Local image native",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeSDCPP},
			OptionalDependencyFamilies: []string{localEnvironmentFamilyCUDA},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:                     "local-music-native",
			ProductLabel:               "Local music native",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeAudioCPP, localEnvironmentFamilyCUDA},
			OptionalDependencyFamilies: []string{},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:                     "local-speech",
			ProductLabel:               "Local speech",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyPythonUV, localEnvironmentFamilyPythonRuntime, localEnvironmentFamilyPythonVenv, localEnvironmentFamilyPythonPackageSet, localEnvironmentFamilyPythonTorchWheel},
			OptionalDependencyFamilies: []string{localEnvironmentFamilyCUDA},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:                     "local-speech-native",
			ProductLabel:               "Local speech (audio.cpp)",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeAudioCPP, localEnvironmentFamilyCUDA},
			OptionalDependencyFamilies: []string{},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:                     sherpaSpeakerEmbedPackID,
			ProductLabel:               "Local speaker embedding (sherpa-onnx)",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyNativeSherpaONNX, localEnvironmentFamilyMediaCodec},
			OptionalDependencyFamilies: []string{},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:       sherpaSpeechDiarizedPackID,
			ProductLabel: "Local diarized speech (Faster Whisper + sherpa-onnx)",
			RequiredDependencyFamilies: []string{
				localEnvironmentFamilyPythonUV,
				localEnvironmentFamilyPythonRuntime,
				localEnvironmentFamilyPythonVenv,
				localEnvironmentFamilyPythonPackageSet,
				localEnvironmentFamilyPythonTorchWheel,
				localEnvironmentFamilyNativeSherpaONNX,
				localEnvironmentFamilyMediaCodec,
			},
			OptionalDependencyFamilies: []string{},
			CloudOnlyImpact:            "none",
		},
		{
			PackID:                     "local-gpu-support",
			ProductLabel:               "Local GPU support",
			RequiredDependencyFamilies: []string{localEnvironmentFamilyCUDA},
			OptionalDependencyFamilies: []string{},
			CloudOnlyImpact:            "none",
		},
		{PackID: "media-codec", ProductLabel: "Audio and video tools", RequiredDependencyFamilies: []string{localEnvironmentFamilyMediaCodec}, CloudOnlyImpact: "canonical_media_only"},
		localDecisionPackDefinition(),
	}
}

func defaultLocalEnvironmentDependencyID(packID string, family string) string {
	switch family {
	case localEnvironmentFamilyCUDA:
		if packID == "local-music-native" || packID == "local-speech-native" {
			return cuda13UserSpaceRuntimeDependencyID
		}
		return cudaUserSpaceRuntimeDependencyID
	case localEnvironmentFamilyNativeLlama:
		return "llama.cpp.package"
	case localEnvironmentFamilyNativeSDCPP:
		return "stable-diffusion.cpp.package"
	case localEnvironmentFamilyNativeAudioCPP:
		return "audio.cpp.package"
	case localEnvironmentFamilyNativeONNXRuntime:
		return engine.ONNXRuntimeDependencyID
	case localEnvironmentFamilyNativeMLX:
		return engine.MLXDependencyID
	case localEnvironmentFamilyNativeSherpaONNX:
		return sherpaONNXPackageDependencyID
	case localEnvironmentFamilyMediaCodec:
		return engine.MediaCodecDependencyID
	case localEnvironmentFamilyESpeakNG:
		return engine.ESpeakNGDependencyID
	case localEnvironmentFamilyPythonUV:
		return "uv"
	case localEnvironmentFamilyPythonRuntime:
		return "python.runtime"
	case localEnvironmentFamilyPythonVenv:
		return packID + ".venv"
	case localEnvironmentFamilyPythonPackageSet:
		return packID + ".package-set"
	case localEnvironmentFamilyPythonTorchWheel:
		return packID + ".torch-wheel"
	default:
		return strings.ReplaceAll(family, ".", "-")
	}
}

func localPythonAcceleratorPlaneForPack(packID string, consumer string, host localEnvironmentHostProfileState) string {
	if strings.TrimSpace(packID) == sherpaSpeechDiarizedPackID {
		return "cpu"
	}
	return localPythonAcceleratorPlane(consumer, host)
}

func localPythonAcceleratorPlane(consumer string, host localEnvironmentHostProfileState) string {
	if strings.TrimSpace(consumer) != engine.GNMHeadConsumerID && strings.TrimSpace(consumer) != engine.DocumentConsumerID && strings.TrimSpace(consumer) != engine.TextAnnotationConsumerID && strings.TrimSpace(consumer) != engine.TextAnnotationTrfConsumerID && strings.TrimSpace(consumer) != engine.SpleeterConsumerID && localEnvironmentHostSupportsCUDA(host) {
		return "cuda"
	}
	return "cpu"
}
