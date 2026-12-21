package ai

import (
	"context"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const maxVoiceWorkflowReferenceAudioBytes = 20 * 1024 * 1024

func voiceCreateAudioInputItem(creation *runtimev1.VoiceCreateScenarioSpec) (*runtimev1.MediaInputItem, bool, error) {
	if creation == nil || len(creation.GetInputs()) == 0 {
		return nil, false, nil
	}
	if len(creation.GetInputs()) != 1 {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	item := creation.GetInputs()[0]
	if item == nil {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED &&
		item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	switch item.GetRole() {
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED,
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
	default:
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	ref := item.GetRef()
	if ref == nil {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	rawArtID := ref.GetArtifactId()
	artID := strings.TrimSpace(rawArtID)
	rawURL := strings.TrimSpace(ref.GetHttpsUrl())
	if (artID != "") == (rawURL != "") {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	if artID != "" && artID != rawArtID {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
	}
	return item, true, nil
}

func workflowTypeFromScenarioSpec(spec *runtimev1.ScenarioSpec) string {
	if spec == nil || spec.GetVoiceCreate() == nil {
		return ""
	}
	creation := spec.GetVoiceCreate()
	switch creation.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		return "reference_audio"
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		return "text_description"
	default:
		if len(creation.GetInputs()) > 0 {
			return "reference_audio"
		}
		return ""
	}
}

func validateVoiceWorkflowSpec(scenarioType runtimev1.ScenarioType, spec *runtimev1.ScenarioSpec) error {
	if scenarioType != runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE || spec == nil || spec.GetVoiceCreate() == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED)
	}
	creation := spec.GetVoiceCreate()
	switch source := creation.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		input := source.ReferenceAudio
		if input == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		_, hasInput, err := voiceCreateAudioInputItem(creation)
		if err != nil {
			return err
		}
		if !hasInput {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		return nil
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		if len(creation.GetInputs()) > 0 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		input := source.TextDescription
		if input == nil || (strings.TrimSpace(input.GetInstructionText()) == "" && strings.TrimSpace(input.GetPreviewText()) == "") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		return nil
	default:
		_, hasInput, err := voiceCreateAudioInputItem(creation)
		if err != nil || !hasInput {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		return nil
	}
}

func (s *Service) resolveVoiceWorkflow(_ context.Context, providerType string, modelResolved string, workflowType string) (catalog.ResolveVoiceWorkflowResult, error) {
	if s == nil || s.speechCatalog == nil {
		return catalog.ResolveVoiceWorkflowResult{}, catalog.ErrVoiceWorkflowUnsupported
	}
	provider := strings.TrimSpace(strings.ToLower(providerType))
	if provider == "" {
		return catalog.ResolveVoiceWorkflowResult{}, catalog.ErrVoiceWorkflowUnsupported
	}
	return s.speechCatalog.ResolveVoiceWorkflow(provider, modelResolved, workflowType)
}

func (s *Service) executeCapturedVoiceWorkflowJob(
	ctx context.Context,
	jobID string,
) {
	if s == nil || s.voiceAssets == nil || !s.scenarioJobs.startExecution(jobID) {
		return
	}
	ctx = s.scenarioJobOutboundContext(ctx, jobID)
	defer s.finishScenarioJobExecution(jobID)
	budget := newScenarioJobExecutionBudget(ctx)
	ctx = budget
	defer budget.close()
	if _, ok, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_QUEUED, nil); transitionErr != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobQueuedPersistenceFailedReason, transitionErr)
		return
	} else if !ok {
		return
	}
	job, ok := s.scenarioJobs.get(jobID)
	if !ok || job.GetHead() == nil {
		return
	}
	assembly, ok := s.scenarioJobs.cloudResolvedAssembly(jobID)
	if !ok {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		return
	}
	effective, err := s.cloudVoiceWorkflowEffectiveInputsFromResolvedAssembly(assembly)
	if err != nil {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, err)
		return
	}
	defer effective.release()
	resolution := effective.resolution
	assetDraft := newVoiceAssetDraft(&voiceWorkflowSubmitInput{
		Head: job.GetHead(), ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE, Spec: effective.request.GetSpec(),
		ModelResolved: job.GetModelResolved(), TargetModelID: assembly.TargetSynthesisModelID, Provider: resolution.Provider, WorkflowModelID: resolution.WorkflowModelID,
		WorkflowFamily: resolution.WorkflowFamily, OutputPersistence: resolution.OutputPersistence,
		HandlePolicyID: resolution.HandlePolicyID, HandlePersistence: resolution.HandlePolicyPersistence,
		HandleScope: resolution.HandlePolicyScope, HandleDefaultTTL: resolution.HandlePolicyDefaultTTL,
		HandleDeleteSem: resolution.HandlePolicyDeleteSemantics, RuntimeReconcile: resolution.RuntimeReconciliationRequired,
	}, jobID, job.GetCreatedAt())
	if assetDraft == nil || effective.voiceTarget == nil || !effective.voiceTarget.Valid() {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
		return
	}
	release, err := s.acquireAsyncScenarioJobLease(ctx, effective.appID, assembly.endpointKey(), "scenario_job_voice_workflow")
	if err != nil {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, err)
		return
	}
	defer release()
	previewSlots := []runtimeartifact.JobBodySlot{{ArtifactID: jobID + "-voice-preview", MaxBytes: nimillm.MaxVoiceWorkflowPreviewBytes}}
	if err := s.prepareScenarioBodySlots(ctx, jobID, previewSlots); err != nil {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, err)
		return
	}
	if err := budget.start(5 * time.Minute); err != nil {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, err)
		return
	}
	if _, ok, transitionErr := s.transitionScenarioJob(jobID, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING, runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_RUNNING, nil); transitionErr != nil {
		s.failScenarioJobPersistencePrecondition(jobID, scenarioJobRunningPersistenceFailedReason, transitionErr)
		return
	} else if !ok {
		return
	}
	binding := &voiceAssetCloudBinding{
		CapabilityContract: effective.target.CapabilityContract(), Implementation: effective.implementation,
		CloudTarget: effective.cloudTarget, ConnectorID: effective.connector.ConnectorID,
	}
	result, err := s.executeCapturedCloudVoiceWorkflow(ctx, effective)
	budget.stop()
	if result.ProviderVoiceRef != "" && assetDraft.GetPersistence() == runtimev1.VoiceAssetPersistence_VOICE_ASSET_PERSISTENCE_PROVIDER_PERSISTENT {
		defer s.cleanupUnpublishedVoiceResult(ctx, jobID, assetDraft, effective.voiceTarget, binding, result.ProviderVoiceRef)
		if stageErr := s.voiceAssets.stageKnownVoiceResult(assetDraft, effective.voiceTarget, binding, result.ProviderVoiceRef); stageErr != nil {
			s.finishVoiceWorkflowJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
			return
		}
	}
	if err != nil {
		s.finishVoiceWorkflowJobFailure(ctx, jobID, err)
		return
	}
	if result.ExpiresAt != nil {
		if result.ExpiresAt.CheckValid() != nil || !result.ExpiresAt.AsTime().After(time.Now().UTC()) {
			s.finishVoiceWorkflowJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
			return
		}
		assetDraft.ExpiresAt = proto.Clone(result.ExpiresAt).(*timestamppb.Timestamp)
	}
	resultMeta := map[string]any{}
	if result.Metadata != nil {
		for k, v := range result.Metadata.AsMap() {
			resultMeta[k] = v
		}
	}
	resultMeta["voice_asset_id"] = assetDraft.GetVoiceAssetId()
	resultMeta["workflow_model_id"] = resolution.WorkflowModelID
	resultMeta["creation_source"] = resolution.WorkflowType
	if strings.TrimSpace(resolution.WorkflowFamily) != "" {
		resultMeta["workflow_family"] = strings.TrimSpace(resolution.WorkflowFamily)
	}
	if strings.TrimSpace(resolution.HandlePolicyID) != "" {
		resultMeta["voice_handle_policy_id"] = strings.TrimSpace(resolution.HandlePolicyID)
	}
	if strings.TrimSpace(resolution.HandlePolicyPersistence) != "" {
		resultMeta["voice_handle_policy_persistence"] = strings.TrimSpace(resolution.HandlePolicyPersistence)
	}
	if strings.TrimSpace(resolution.HandlePolicyScope) != "" {
		resultMeta["voice_handle_policy_scope"] = strings.TrimSpace(resolution.HandlePolicyScope)
	}
	if strings.TrimSpace(resolution.HandlePolicyDefaultTTL) != "" {
		resultMeta["voice_handle_policy_default_ttl"] = strings.TrimSpace(resolution.HandlePolicyDefaultTTL)
	}
	if strings.TrimSpace(resolution.HandlePolicyDeleteSemantics) != "" {
		resultMeta["voice_handle_policy_delete_semantics"] = strings.TrimSpace(resolution.HandlePolicyDeleteSemantics)
	}
	if resolution.RuntimeReconciliationRequired {
		resultMeta["voice_handle_policy_runtime_reconciliation_required"] = true
	}
	// Provider polling identities remain private to Remote Host. The public
	// workflow state machine is keyed only by the Runtime voice job id.
	var previewArtifacts []*runtimev1.ScenarioArtifact
	if len(result.PreviewAudio) > 0 {
		preview := nimillm.BinaryArtifact(result.PreviewMime, result.PreviewAudio, nil)
		staged, stageErr := s.stageFiniteMediaBodies(ctx, jobID, job.GetHead(), previewSlots, finiteMediaResult{Artifacts: []*runtimev1.ScenarioArtifact{preview}})
		if stageErr != nil {
			s.finishVoiceWorkflowJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
			return
		}
		capabilitydriver.CloseArtifactBodies(staged.ArtifactBodies)
		previewArtifacts, err = bindRuntimeJobArtifacts(jobID, job.GetHead(), staged.Artifacts)
		if err != nil {
			s.finishVoiceWorkflowJobFailure(ctx, jobID, err)
			return
		}
	}
	var transitionErr error
	_, published := s.voiceAssets.publishResult(assetDraft, effective.voiceTarget, binding, result.ProviderVoiceRef, resultMeta, func(asset *runtimev1.VoiceAsset, reference *runtimev1.VoiceReference) bool {
		_, committed, err := s.transitionVoiceScenarioJobCompleted(jobID, asset, reference, func(job *runtimev1.ScenarioJob) {
			job.ProviderJobId = ""
			job.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
			job.ReasonDetail = ""
			job.Diagnostic = nil
			job.Usage = result.Usage
			job.Artifacts = cloneScenarioArtifacts(previewArtifacts)
			job.ProgressPercent = 100
		})
		transitionErr = err
		return committed && err == nil
	}, func() bool { return s.scenarioJobs.hasResultCandidate(jobID) })
	if published || transitionErr != nil {
		return
	}
	if existing, exists := s.scenarioJobs.get(jobID); exists && isTerminalScenarioJobStatus(existing.GetStatus()) {
		return
	}
	s.finishVoiceWorkflowJobFailure(ctx, jobID, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID))
}

func (s *Service) finishVoiceWorkflowJobFailure(ctx context.Context, jobID string, err error) {
	if existing, ok := s.scenarioJobs.get(jobID); ok && isTerminalScenarioJobStatus(existing.GetStatus()) {
		return
	}
	reasonCode := reasonCodeFromMediaError(err)
	if reasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		if extracted, ok := grpcerr.ExtractReasonCode(err); ok {
			reasonCode = extracted
		}
	}
	if reasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		reasonCode = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	}
	statusValue := runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED
	eventType := runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_FAILED
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) || reasonCode == runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT:
		statusValue = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_TIMEOUT
		reasonCode = runtimev1.ReasonCode_AI_EXECUTION_RESOURCE_LIMIT_EXCEEDED
	case (errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled)) && s.scenarioJobs.cancellationRequested(jobID):
		statusValue = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED
		eventType = runtimev1.ScenarioJobEventType_SCENARIO_JOB_EVENT_CANCELED
	}
	_, _, _ = s.transitionScenarioJob(jobID, statusValue, eventType, func(job *runtimev1.ScenarioJob) {
		job.ReasonCode = reasonCode
		job.ReasonDetail = sanitizeScenarioJobReasonDetail(err, reasonCode)
		job.Diagnostic = scenarioJobDiagnostic(err, reasonCode)
	})
}

func normalizeVoiceWorkflowTargetModelID(targetModelID string, resolution catalog.ResolveVoiceWorkflowResult) string {
	value := strings.TrimSpace(targetModelID)
	if value == "" {
		value = strings.TrimSpace(resolution.ModelID)
	}
	if value == "" {
		return ""
	}
	apiModelID := strings.TrimSpace(resolution.APIModelID)
	catalogModelID := strings.TrimSpace(resolution.ModelID)
	if apiModelID != "" && catalogModelID != "" && value == catalogModelID {
		return apiModelID
	}
	return value
}

func validateVoiceWorkflowRequestAgainstMetadata(
	req *runtimev1.SubmitScenarioJobRequest,
	resolution catalog.ResolveVoiceWorkflowResult,
	staged ...pendingJobBodyInput,
) error {
	return validateVoiceInputTransport(req, resolution, false, staged...)
}

func validateVoiceInputTransport(req *runtimev1.SubmitScenarioJobRequest, resolution catalog.ResolveVoiceWorkflowResult, relay bool, staged ...pendingJobBodyInput) error {
	options := resolution.RequestOptions
	if options == nil {
		return nil
	}
	creation := req.GetSpec().GetVoiceCreate()
	if creation == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	switch source := creation.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		input := source.ReferenceAudio
		if input == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		hasArtifact := false
		bytesMIME := ""
		hasURI := false
		for _, item := range staged {
			switch item.input.SourceKind {
			case "artifact":
				hasArtifact = true
				if strings.TrimSpace(item.input.MIMEType) != "" {
					bytesMIME = item.input.MIMEType
				}
			case "https_url":
				hasURI = true
			}
		}
		if hasArtifact {
			accepts := options.ReferenceAudioBytesInput
			if relay {
				accepts = options.ReferenceAudioURIInput
			}
			if accepts == nil || !*accepts {
				return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
			}
			if err := validateVoiceWorkflowReferenceAudioMIME(bytesMIME, options.AllowedReferenceAudioMimeTypes); err != nil {
				return err
			}
		}
		if hasURI && (options.ReferenceAudioURIInput == nil || !*options.ReferenceAudioURIInput) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		if voiceWorkflowFieldModeRequired(options.TextPromptMode) && strings.TrimSpace(input.GetText()) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		if options.TextPromptMode == "unsupported" && strings.TrimSpace(input.GetText()) != "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		input := source.TextDescription
		if input == nil {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		if voiceWorkflowFieldModeRequired(options.InstructionTextMode) && strings.TrimSpace(input.GetInstructionText()) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		if voiceWorkflowFieldModeRequired(options.PreviewTextMode) && strings.TrimSpace(input.GetPreviewText()) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		if (options.InstructionTextMode == "unsupported" && strings.TrimSpace(input.GetInstructionText()) != "") || (options.PreviewTextMode == "unsupported" && strings.TrimSpace(input.GetPreviewText()) != "") {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	return nil
}

func validateVoiceWorkflowReferenceAudioMIME(mimeType string, allowed []string) error {
	normalized := strings.ToLower(strings.TrimSpace(mimeType))
	if normalized == "" || len(allowed) == 0 {
		return nil
	}
	for _, item := range allowed {
		if normalized == strings.ToLower(strings.TrimSpace(item)) {
			return nil
		}
	}
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
}

func voiceWorkflowFieldModeRequired(mode string) bool {
	return strings.EqualFold(strings.TrimSpace(mode), "required")
}

func resolveVoiceWorkflowPreferredName(req *runtimev1.SubmitScenarioJobRequest) string {
	if req == nil || req.GetSpec() == nil {
		return "nimi-voice-" + strings.ToLower(ulid.Make().String())
	}
	creation := req.GetSpec().GetVoiceCreate()
	if creation != nil {
		switch source := creation.GetSource().(type) {
		case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
			if source.ReferenceAudio != nil {
				if name := strings.TrimSpace(source.ReferenceAudio.GetPreferredName()); name != "" {
					return name
				}
			}
		case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
			if source.TextDescription != nil {
				if name := strings.TrimSpace(source.TextDescription.GetPreferredName()); name != "" {
					return name
				}
			}
		}
	}
	return "nimi-voice-" + strings.ToLower(ulid.Make().String())
}
