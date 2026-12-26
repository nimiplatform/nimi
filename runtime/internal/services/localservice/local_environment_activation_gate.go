package localservice

import (
	"context"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

const (
	localEnvironmentActivationStateReady                = "ready"
	localEnvironmentActivationStateSetupRequired        = "setup_required"
	localEnvironmentActivationStateSetupInProgress      = "setup_in_progress"
	localEnvironmentActivationStateRepairRequired       = "repair_required"
	localEnvironmentActivationStateFailed               = "failed"
	localEnvironmentActivationStateCancelled            = "cancelled"
	localEnvironmentActivationStateUnsupported          = "unsupported"
	localEnvironmentActivationReasonReady               = "ready"
	localEnvironmentActivationReasonSetupRequired       = "setup_required"
	localEnvironmentActivationReasonSetupInProgress     = "setup_in_progress"
	localEnvironmentActivationReasonRepairRequired      = "repair_required"
	localEnvironmentActivationReasonFailed              = "failed"
	localEnvironmentActivationReasonCancelled           = "cancelled"
	localEnvironmentActivationReasonUnsupported         = "unsupported"
	localEnvironmentActivationReasonConsumerUnsupported = "unsupported"
)

type localEnvironmentConsumerActivationGateRequest struct {
	ConsumerID      string
	PackID          string
	HostProfile     *runtimev1.LocalDeviceProfile
	RuntimeDataRoot string
}

type localEnvironmentConsumerActivationGate struct {
	ConsumerID           string
	PackID               string
	State                string
	ReasonCode           string
	Detail               string
	BlockingDependencies []localEnvironmentPlanDependency
	Dependencies         []localEnvironmentPlanDependency
}

type localEnvironmentConsumerRequirement struct {
	ConsumerID string
	PackID     string
}

func (s *Service) resolveLocalEnvironmentConsumerActivationGate(ctx context.Context, req localEnvironmentConsumerActivationGateRequest) (localEnvironmentConsumerActivationGate, error) {
	if err := ctx.Err(); err != nil {
		return localEnvironmentConsumerActivationGate{}, err
	}
	consumerID := strings.TrimSpace(req.ConsumerID)
	requirement, ok := localEnvironmentConsumerRequirementByID(consumerID)
	if !ok {
		return localEnvironmentConsumerActivationGate{
			ConsumerID: consumerID,
			State:      localEnvironmentActivationStateUnsupported,
			ReasonCode: localEnvironmentActivationReasonConsumerUnsupported,
			Detail:     "local environment consumer is unsupported: " + consumerID,
		}, nil
	}
	packID := requirement.PackID

	plan, err := s.resolveLocalEnvironmentPlan(ctx, localEnvironmentPlanRequest{
		PackID:          packID,
		ConsumerScope:   consumerID,
		HostProfile:     req.HostProfile,
		RuntimeDataRoot: req.RuntimeDataRoot,
	})
	if err != nil {
		return localEnvironmentConsumerActivationGate{}, err
	}
	gate := localEnvironmentConsumerActivationGate{
		ConsumerID:   consumerID,
		PackID:       plan.PackID,
		State:        localEnvironmentActivationStateReady,
		ReasonCode:   localEnvironmentActivationReasonReady,
		Detail:       "local environment activation gate ready",
		Dependencies: make([]localEnvironmentPlanDependency, 0, len(plan.Dependencies)),
	}
	for _, dep := range plan.Dependencies {
		if err := ctx.Err(); err != nil {
			return localEnvironmentConsumerActivationGate{}, err
		}
		dep = s.resolveLocalEnvironmentActivationDependency(dep, consumerID)
		gate.Dependencies = append(gate.Dependencies, dep)
		if dep.Required && localEnvironmentDependencyBlocksActivation(dep.State) {
			gate.BlockingDependencies = append(gate.BlockingDependencies, dep)
		}
	}
	if len(gate.BlockingDependencies) == 0 {
		return gate, ctx.Err()
	}
	gate.State, gate.ReasonCode = localEnvironmentActivationBlockState(gate.BlockingDependencies)
	gate.Detail = localEnvironmentActivationBlockDetail(gate.BlockingDependencies)
	return gate, ctx.Err()
}

func (s *Service) resolveLocalEnvironmentActivationDependency(dep localEnvironmentPlanDependency, consumerID string) localEnvironmentPlanDependency {
	if dep.DependencyFamily == localEnvironmentFamilyCUDA {
		dep = s.resolveLocalEnvironmentCUDAProjection(dep, consumerID)
	}
	if localEnvironmentDependencyBlocksActivation(dep.State) {
		if job, ok := s.latestLocalEnvironmentDependencyJobForDependency(dep.EnvironmentKey, dep.DependencyFamily, dep.DependencyID, consumerID); ok {
			switch strings.TrimSpace(job.State) {
			case localEnvironmentStateQueued, localEnvironmentStateDownloading, localEnvironmentStateVerifying, localEnvironmentStateInstalling,
				localEnvironmentStateRepairRequired, localEnvironmentStateFailed, localEnvironmentStateCancelled, localEnvironmentStateUnsupported:
				dep.State = strings.TrimSpace(job.State)
				dep.SourceKind = strings.TrimSpace(job.SourceKind)
				dep.CanonicalRoot = strings.TrimSpace(job.CanonicalRoot)
				dep.Detail = strings.TrimSpace(job.FailureDetail)
				dep.ReasonCode = localEnvironmentActivationDependencyReason(dep.State)
			}
		}
	}
	return dep
}

func (s *Service) resolveLocalEnvironmentCUDAProjection(dep localEnvironmentPlanDependency, consumerID string) localEnvironmentPlanDependency {
	if dep.SelectedSourceRecordID != "" {
		return dep
	}
	status := s.resolveSharedCUDADependencyStatusForID(dep.DependencyID, consumerID)
	dep.CanonicalRoot = strings.TrimSpace(status.CanonicalRoot)
	dep.Detail = strings.TrimSpace(status.Detail)
	dep.ReasonCode = localEnvironmentActivationDependencyReason(string(status.State))
	switch status.State {
	case engine.SharedAcceleratorDependencyReadySystem, engine.SharedAcceleratorDependencyReadyManaged:
		sourceKind := localEnvironmentSourceManaged
		if status.State == engine.SharedAcceleratorDependencyReadySystem {
			sourceKind = localEnvironmentSourceSystem
		}
		dep.State = localEnvironmentStateNeedsConfirmation
		dep.SourceKind = sourceKind
		dep.ConfirmationRequired = true
		dep.ReasonCode = "accelerator_runtime_unconfirmed"
	case engine.SharedAcceleratorDependencyRepairRequired:
		dep.State = localEnvironmentStateRepairRequired
		dep.SourceKind = localEnvironmentSourceManaged
	case engine.SharedAcceleratorDependencyFailed:
		dep.State = localEnvironmentStateFailed
		dep.SourceKind = localEnvironmentSourceManaged
	case engine.SharedAcceleratorDependencyUnsupported:
		dep.State = localEnvironmentStateUnsupported
		dep.SourceKind = localEnvironmentSourceUnavailable
	default:
		dep.State = localEnvironmentStateNeedsConfirmation
		dep.SourceKind = localEnvironmentSourceManaged
		dep.ConfirmationRequired = true
	}
	return dep
}

func (s *Service) latestLocalEnvironmentDependencyJobForDependency(environmentKey string, dependencyFamily string, dependencyID string, consumerScope string) (localEnvironmentDependencyJobState, bool) {
	key := strings.TrimSpace(environmentKey)
	family := strings.TrimSpace(dependencyFamily)
	id := strings.TrimSpace(dependencyID)
	consumer := strings.TrimSpace(consumerScope)
	if key == "" {
		return localEnvironmentDependencyJobState{}, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var latest localEnvironmentDependencyJobState
	for _, job := range s.localEnvironmentDependencyJobs {
		if strings.TrimSpace(job.EnvironmentKey) != key {
			continue
		}
		if family != "" && strings.TrimSpace(job.DependencyFamily) != family {
			continue
		}
		if id != "" && strings.TrimSpace(job.DependencyID) != id {
			continue
		}
		if consumer != "" && strings.TrimSpace(job.ConsumerScope) != consumer &&
			!(job.DependencyFamily == localEnvironmentFamilyCUDA && stringSliceContains(job.SharedConsumers, consumer)) {
			continue
		}
		if latest.JobID == "" || localEnvironmentDependencyJobNewer(job, latest) {
			latest = job
		}
	}
	return latest, latest.JobID != ""
}

func localEnvironmentDependencyBlocksActivation(state string) bool {
	switch strings.TrimSpace(state) {
	case localEnvironmentStateReadySystem, localEnvironmentStateReadyManaged:
		return false
	default:
		return true
	}
}

func localEnvironmentActivationBlockState(blocking []localEnvironmentPlanDependency) (string, string) {
	for _, dep := range blocking {
		switch strings.TrimSpace(dep.State) {
		case localEnvironmentStateUnsupported:
			return localEnvironmentActivationStateUnsupported, localEnvironmentActivationReasonUnsupported
		case localEnvironmentStateRepairRequired:
			return localEnvironmentActivationStateRepairRequired, localEnvironmentActivationReasonRepairRequired
		case localEnvironmentStateFailed:
			return localEnvironmentActivationStateFailed, localEnvironmentActivationReasonFailed
		case localEnvironmentStateCancelled:
			return localEnvironmentActivationStateCancelled, localEnvironmentActivationReasonCancelled
		}
	}
	for _, dep := range blocking {
		switch strings.TrimSpace(dep.State) {
		case localEnvironmentStateQueued, localEnvironmentStateDownloading, localEnvironmentStateVerifying, localEnvironmentStateInstalling:
			return localEnvironmentActivationStateSetupInProgress, localEnvironmentActivationReasonSetupInProgress
		}
	}
	return localEnvironmentActivationStateSetupRequired, localEnvironmentActivationReasonSetupRequired
}

func localEnvironmentActivationBlockDetail(blocking []localEnvironmentPlanDependency) string {
	if len(blocking) == 0 {
		return ""
	}
	parts := make([]string, 0, len(blocking))
	for _, dep := range blocking {
		family := strings.TrimSpace(dep.DependencyFamily)
		if family == "" {
			family = "unknown_dependency"
		}
		dependencyID := strings.TrimSpace(dep.DependencyID)
		if dependencyID == "" {
			dependencyID = "unknown"
		}
		state := strings.TrimSpace(dep.State)
		if state == "" {
			state = localEnvironmentStateUnknown
		}
		if detail := strings.TrimSpace(dep.Detail); detail != "" {
			parts = append(parts, fmt.Sprintf("%s:%s state=%s detail=%s", family, dependencyID, state, detail))
			continue
		}
		parts = append(parts, fmt.Sprintf("%s:%s state=%s", family, dependencyID, state))
	}
	return "local environment activation blocked: " + strings.Join(parts, "; ")
}

func localEnvironmentActivationDependencyReason(state string) string {
	switch strings.TrimSpace(state) {
	case localEnvironmentStateReadySystem:
		return localEnvironmentActivationReasonReady
	case localEnvironmentStateReadyManaged:
		return localEnvironmentActivationReasonReady
	case localEnvironmentStateRepairRequired:
		return localEnvironmentActivationReasonRepairRequired
	case localEnvironmentStateUnsupported:
		return localEnvironmentActivationReasonUnsupported
	case localEnvironmentStateFailed:
		return localEnvironmentActivationReasonFailed
	case localEnvironmentStateCancelled:
		return localEnvironmentActivationReasonCancelled
	case localEnvironmentStateQueued, localEnvironmentStateDownloading, localEnvironmentStateVerifying, localEnvironmentStateInstalling:
		return localEnvironmentActivationReasonSetupInProgress
	default:
		return localEnvironmentActivationReasonSetupRequired
	}
}

func localEnvironmentConsumerRequirementByID(consumerID string) (localEnvironmentConsumerRequirement, bool) {
	switch strings.TrimSpace(consumerID) {
	case engine.SpleeterConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.SpleeterConsumerID, PackID: "local-audio-separation"}, true
	case engine.ONNXRuntimeImageConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.ONNXRuntimeImageConsumerID, PackID: "local-image-analysis"}, true
	case engine.ONNXRuntimeDocumentConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.ONNXRuntimeDocumentConsumerID, PackID: "local-document-layout"}, true
	case engine.ONNXRuntimeCPUConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.ONNXRuntimeCPUConsumerID, PackID: "local-music-notes"}, true
	case capabilitydriver.VoxCPMMLXConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: capabilitydriver.VoxCPMMLXConsumerID, PackID: mlxVoxCPMPackID}, true
	case engine.DocumentConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.DocumentConsumerID, PackID: "local-document"}, true
	case engine.GNMHeadConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.GNMHeadConsumerID, PackID: "local-gnm-head"}, true
	case engine.TextAnnotationConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.TextAnnotationConsumerID, PackID: "local-nlp"}, true
	case engine.TextAnnotationTrfConsumerID, engine.TextAnnotationTrfConsumerID + ".cpu":
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-nlp-transformer"}, true
	case engine.FaceSwapConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: engine.FaceSwapConsumerID, PackID: "local-face-swap"}, true
	case engine.VisionLocateConsumerID, engine.VisionLocateConsumerID + ".cuda", engine.VisionLocateConsumerID + ".cpu":
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-vision"}, true
	case engine.GNMTrackConsumerID, engine.GNMTrackConsumerID + ".cuda", engine.GroundingDinoConsumerID, engine.GroundingDinoConsumerID + ".cuda":
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-vision"}, true
	case engine.TextDecisionConsumerID, engine.TextDecisionConsumerID + ".cuda", engine.TextDecisionConsumerID + ".cpu":
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: localDecisionPackID}, true
	case "llama.cpp.cuda", "llama.cpp.metal":
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-text"}, true
	case "stable-diffusion.cpp.metal", stableDiffusionCUDAConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-image-native"}, true
	case audioCppVeVo2CPUConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: audioCppVeVo2CPUConsumerID, PackID: "local-music-native-cpu"}, true
	case audioCppCUDAConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-music-native"}, true
	case audioCppQwen3TTSCUDAConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-speech-native"}, true
	case sherpaSpeakerEmbedCPUConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: sherpaSpeakerEmbedCPUConsumerID, PackID: sherpaSpeakerEmbedPackID}, true
	case sherpaWhisperDiarizationCPUConsumerID:
		return localEnvironmentConsumerRequirement{ConsumerID: sherpaWhisperDiarizationCPUConsumerID, PackID: sherpaSpeechDiarizedPackID}, true
	case "speech.qwen3-asr.python", "speech.qwen3-asr-transformers.python", "speech.qwen3-tts.python", "speech.voxcpm.python", "speech.demucs.python", "speech.faster-whisper.python":
		return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-speech"}, true
	default:
		if audioCppConsumerIDKnown(consumerID) {
			return localEnvironmentConsumerRequirement{ConsumerID: strings.TrimSpace(consumerID), PackID: "local-speech-native"}, true
		}
		return localEnvironmentConsumerRequirement{}, false
	}
}
