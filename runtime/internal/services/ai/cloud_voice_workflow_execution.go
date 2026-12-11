package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type cloudVoiceWorkflowEffectiveInputs struct {
	implementation         *runtimev1.CapabilityImplementationIdentity
	cloudTarget            *runtimev1.CloudModelTarget
	target                 remoteexecution.CloudDialectTarget
	wireDialect            string
	targetSynthesisModelID string
	voiceTarget            *runtimeidentity.Target
	connector              connector.ConnectorRecord
	defaults               *structpb.Struct
	request                *runtimev1.SubmitScenarioJobRequest
	extensions             *structpb.Struct
	resolution             catalog.ResolveVoiceWorkflowResult
	traceID                string
	appID                  string
	accountID              string
	jobID                  string
	resolvedAssembly       *cloudResolvedAssembly
	capturedMedia          *mediacustody.CapturedSet
	stagedInputs           []pendingJobBodyInput
}

func (input *cloudVoiceWorkflowEffectiveInputs) release() {
	if input == nil {
		return
	}
	if input.capturedMedia != nil {
		_ = input.capturedMedia.Close()
		input.capturedMedia = nil
	}
	input.implementation = nil
	input.cloudTarget = nil
	input.target = remoteexecution.CloudDialectTarget{}
	input.wireDialect = ""
	input.targetSynthesisModelID = ""
	input.voiceTarget = nil
	input.connector = connector.ConnectorRecord{}
	input.defaults = nil
	input.request = nil
	input.extensions = nil
	input.resolution = catalog.ResolveVoiceWorkflowResult{}
	input.jobID = ""
	input.resolvedAssembly = nil
	releasePendingJobBodyInputs(input.stagedInputs)
	input.stagedInputs = nil
}

func (input *cloudVoiceWorkflowEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	return input.target.ProviderModelID()
}

func (input *cloudVoiceWorkflowEffectiveInputs) dispatchAudit() remoteexecution.MediaDispatchAudit {
	if input == nil {
		return remoteexecution.MediaDispatchAudit{}
	}
	return remoteexecution.MediaDispatchAudit{
		Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, RoutePolicy: input.request.GetHead().GetRoutePolicy(), JobID: input.jobID,
		AppID:              input.appID,
		AccountID:          input.accountID,
		TraceID:            input.traceID,
		CapabilityContract: input.target.CapabilityContract(),
		ImplementationID:   input.implementation.GetImplementationId(),
		DriverID:           input.implementation.GetDriverId(),
		DriverDialect:      input.implementation.GetDriverDialect(),
		ConnectorID:        input.connector.ConnectorID,
		Provider:           input.target.Provider(),
		ProviderModelID:    input.target.ProviderModelID(),
		WireDialect:        input.wireDialect,
		Region:             input.target.Region(),
	}
}

func (s *Service) captureCloudVoiceWorkflowEffectiveInputs(
	ctx context.Context,
	req *runtimev1.SubmitScenarioJobRequest,
) (*cloudVoiceWorkflowEffectiveInputs, error) {
	if s == nil || req == nil || req.GetHead() == nil || req.GetSpec() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	capabilityContract := scenarioTargetCapability(req.GetScenarioType())
	intent, err := scenarioExecutionIntentFromContext(ctx, capabilityContract)
	if err != nil {
		return nil, err
	}
	if !intent.IsAIConfigCloud() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	accountID := scenarioTargetSubjectUserID(ctx, req.GetHead())
	cloudResolution, err := connector.ResolveAccountCloudTarget(s.connStore, s.speechCatalog, accountID, capabilityContract, intent.ConnectorRef, intent.CloudModelTarget)
	if err != nil {
		return nil, err
	}
	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, &cloudResolution); err != nil {
		return nil, err
	}
	connectorRecord := cloudResolution.Record
	provider := strings.TrimSpace(cloudResolution.Target.GetProvider())
	modelID := strings.TrimSpace(cloudResolution.Target.GetModelId())
	wireDialect := strings.TrimSpace(cloudResolution.Target.GetWireDialect())
	providerBindingID := cloudResolution.ProviderBindingID()
	voiceDialect, dialectErr := connector.CloudDialectRegistry().ResolveVoice(wireDialect)
	if dialectErr != nil || voiceDialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED)
	}
	policy := voiceDialect.HandlePolicy()
	workflowType := workflowTypeFromScenarioSpec(req.GetSpec())
	if (workflowType == "reference_audio" && !policy.SupportsReferenceAudio) ||
		(workflowType == "text_description" && !policy.SupportsTextDescription) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED)
	}
	implementation := cloudImplementationIdentityForTarget(provider, capabilityContract)
	cloudTarget, _ := proto.Clone(cloudResolution.Target).(*runtimev1.CloudModelTarget)
	voiceTarget := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID:       connectorRecord.ConnectorID,
		ProviderModelID:   modelID,
		Provider:          provider,
		ProviderBindingID: providerBindingID,
	}}
	if !voiceTarget.Valid() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	resolution, resErr := s.resolveVoiceWorkflow(ctx, provider, modelID, workflowType)
	if resErr != nil {
		if !errors.Is(resErr, catalog.ErrModelNotFound) && !errors.Is(resErr, catalog.ErrVoiceWorkflowUnsupported) {
			return nil, voiceWorkflowResolutionError(resErr)
		}
		// Unlisted or catalog-unconstrained voice model: synthesize lifecycle metadata from VoiceDialect.HandlePolicy.
		resolution = voiceWorkflowResolutionFromPolicy(provider, modelID, workflowType, policy)
	}
	extensionPayload, err := resolveVoiceWorkflowExtensionPayload(req, resolution.Provider)
	if err != nil {
		return nil, err
	}
	var extensions *structpb.Struct
	if len(extensionPayload) > 0 {
		extensions, err = structpb.NewStruct(extensionPayload)
		if err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
	}
	targetSynthesisModelID := s.resolveVoiceTargetSynthesisModelID(ctx, req.GetHead(), resolution, modelID)
	effectiveRequest := cloneSubmitScenarioJobRequest(req)
	if effectiveRequest == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL)
	}
	effectiveRequest.Head = cloneScenarioHead(effectiveRequest.GetHead())
	effectiveRequest.Head.SubjectUserId = accountID
	effectiveRequest.ExecutionMode = runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB
	if creation := effectiveRequest.GetSpec().GetVoiceCreate(); creation != nil && creation.GetSource() == nil && workflowType == "reference_audio" {
		creation.Source = &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: &runtimev1.VoiceV2VInput{}}
	}
	normalizeVoiceWorkflowPreferredName(effectiveRequest)

	quirks := connector.DialectQuirksForTarget(provider, wireDialect, modelID)
	var stagedInputs []pendingJobBodyInput
	if workflowType == "reference_audio" {
		var capErr error
		stagedInputs, capErr = s.captureCloudVoiceReferenceInputs(ctx, effectiveRequest.GetHead(), effectiveRequest.GetSpec().GetVoiceCreate(), voiceDialect, quirks)
		if capErr != nil {
			return nil, capErr
		}
	}
	if resErr == nil {
		relay := voiceDialect.Surface(quirks).SupportedInputRoles[mediacustody.RoleReference].InputTransportByKind[mediacustody.MediaKindAudio] == nimillm.InputTransportRelayRequired
		if err := validateVoiceInputTransport(effectiveRequest, resolution, relay, stagedInputs...); err != nil {
			releasePendingJobBodyInputs(stagedInputs)
			return nil, err
		}
	}
	target := remoteexecution.CloudDialectTarget{
		ProviderID:       provider,
		ModelID:          modelID,
		Dialect:          wireDialect,
		BindingID:        providerBindingID,
		Capability:       capabilityContract,
		SynthesisModelID: targetSynthesisModelID,
		Quirks:           quirks.Clone(),
	}
	defaults, _ := proto.Clone(intent.Defaults).(*structpb.Struct)
	effective := &cloudVoiceWorkflowEffectiveInputs{
		implementation:         implementation,
		cloudTarget:            cloudTarget,
		target:                 target,
		wireDialect:            wireDialect,
		targetSynthesisModelID: targetSynthesisModelID,
		voiceTarget:            voiceTarget,
		connector:              connectorRecord,
		defaults:               defaults,
		request:                effectiveRequest,
		extensions:             extensions,
		resolution:             resolution,
		traceID:                ulid.Make().String(),
		appID:                  strings.TrimSpace(req.GetHead().GetAppId()),
		accountID:              accountID,
	}
	voiceCapture := &cloudVoiceWorkflowCapture{
		Provider: resolution.Provider, ModelID: resolution.ModelID, APIModelID: resolution.APIModelID,
		WorkflowType: resolution.WorkflowType, WorkflowModelID: resolution.WorkflowModelID,
		WorkflowFamily: resolution.WorkflowFamily, OutputPersistence: resolution.OutputPersistence,
		HandlePolicyID: resolution.HandlePolicyID, HandlePolicyPersistence: resolution.HandlePolicyPersistence,
		HandlePolicyScope: resolution.HandlePolicyScope, HandlePolicyDefaultTTL: resolution.HandlePolicyDefaultTTL,
		HandlePolicyDeleteSemantics:    resolution.HandlePolicyDeleteSemantics,
		RuntimeReconciliationRequired:  resolution.RuntimeReconciliationRequired,
		RequiresTargetSynthesisBinding: resolution.RequiresTargetSynthesisBinding,
	}
	if extensions != nil {
		voiceCapture.Extensions, err = (protojson.MarshalOptions{UseProtoNames: true}).Marshal(extensions)
		if err != nil {
			releasePendingJobBodyInputs(stagedInputs)
			effective.release()
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
	}
	effective.resolvedAssembly, err = newCloudResolvedAssembly(
		cloudResolvedRequestVoiceWorkflow, capabilityContract, implementation, cloudTarget, connectorRecord,
		defaults, effectiveRequest, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, cloudMediaStreamNone,
		effective.traceID, effective.appID, effective.accountID, voiceCapture,
	)
	if err != nil {
		releasePendingJobBodyInputs(stagedInputs)
		effective.release()
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "Cloud voice ResolvedAssembly capture failed"})
	}
	effective.resolvedAssembly.TargetSynthesisModelID = targetSynthesisModelID
	effective.resolvedAssembly.VerificationState = cloudResolution.VerificationState
	effective.resolvedAssembly.Quirks = quirks.Clone()
	effective.stagedInputs = stagedInputs
	if len(stagedInputs) > 0 {
		effective.resolvedAssembly.Inputs = metadataCapturedInputsFromPending(stagedInputs)
	}
	if err := s.auditCloudVoiceWorkflowCapture(effective); err != nil {
		effective.release()
		return nil, err
	}
	return effective, nil
}

func (s *Service) captureCloudVoiceReferenceInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	creation *runtimev1.VoiceCreateScenarioSpec,
	dialect nimillm.BaseDialect,
	quirks *nimillm.DialectQuirks,
) ([]pendingJobBodyInput, error) {
	if creation == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	surface := dialect.Surface(quirks)
	budget := dialect.CustodyBudget(quirks)
	maxBytes := int64(maxVoiceWorkflowReferenceAudioBytes)
	if budget.MaxTotalBytes > 0 && budget.MaxTotalBytes < maxBytes {
		maxBytes = budget.MaxTotalBytes
	}
	if roleSurface, ok := surface.SupportedInputRoles[mediacustody.RoleReference]; ok && roleSurface.MaxBytes > 0 && roleSurface.MaxBytes < maxBytes {
		maxBytes = roleSurface.MaxBytes
	}
	if budget.MaxTotalBytes <= 0 || budget.MaxTotalBytes > maxBytes {
		budget.MaxTotalBytes = maxBytes
	}
	item, hasInput, err := voiceCreateAudioInputItem(creation)
	if err != nil {
		return nil, err
	}
	if !hasInput {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
	}
	ref := item.GetRef()
	if strings.TrimSpace(ref.GetHttpsUrl()) != "" {
		if item.GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
		}
		if !surface.AllowsRemoteHTTPS(mediacustody.RoleReference) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
	}
	rawArtID := ref.GetArtifactId()
	artID := strings.TrimSpace(rawArtID)
	if rawArtID != "" && artID != rawArtID {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
	}
	return s.captureCloudJobBodies(ctx, head, mediacustody.CaptureRequest{
		Caller:  s.mediaCustodyCaller(ctx, head),
		Dialect: dialect.ID(),
		Budget:  budget,
		Inputs: []mediacustody.CaptureInput{{
			Role:       mediacustody.RoleReference,
			MediaKind:  mediacustody.MediaKindAudio,
			ArtifactID: artID,
			RemoteURL:  ref.GetHttpsUrl(),
			Attributes: map[string]string{"cloud_slot": cloudSlotVoiceReferenceAudio, "content_index": "0"},
		}},
	})
}

func voiceWorkflowResolutionFromPolicy(provider, modelID, workflowType string, policy nimillm.VoiceHandlePolicy) catalog.ResolveVoiceWorkflowResult {
	outputPersistence := "provider_persistent"
	if policy.Lifetime == nimillm.VoiceHandleLifetimeStateless ||
		(policy.Lifetime == nimillm.VoiceHandleLifetimeEphemeral && !policy.SupportsDelete) {
		outputPersistence = "session_ephemeral"
	}
	deleteSem := "local_only"
	if policy.SupportsDelete {
		deleteSem = "best_effort_provider_delete"
	}
	defaultTTL := ""
	if policy.DefaultTTL > 0 {
		defaultTTL = policy.DefaultTTL.String()
	}
	return catalog.ResolveVoiceWorkflowResult{
		Provider:                      provider,
		ModelID:                       modelID,
		APIModelID:                    modelID,
		WorkflowType:                  workflowType,
		WorkflowModelID:               modelID,
		OutputPersistence:             outputPersistence,
		HandlePolicyPersistence:       outputPersistence,
		HandlePolicyDefaultTTL:        defaultTTL,
		HandlePolicyDeleteSemantics:   deleteSem,
		RuntimeReconciliationRequired: policy.SupportsInspect,
	}
}

func normalizeVoiceWorkflowPreferredName(req *runtimev1.SubmitScenarioJobRequest) {
	if req == nil || req.GetSpec() == nil || req.GetSpec().GetVoiceCreate() == nil {
		return
	}
	creation := req.GetSpec().GetVoiceCreate()
	preferredName := resolveVoiceWorkflowPreferredName(req)
	switch source := creation.GetSource().(type) {
	case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
		if source.ReferenceAudio != nil && strings.TrimSpace(source.ReferenceAudio.GetPreferredName()) == "" {
			source.ReferenceAudio.PreferredName = preferredName
		}
	case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
		if source.TextDescription != nil && strings.TrimSpace(source.TextDescription.GetPreferredName()) == "" {
			source.TextDescription.PreferredName = preferredName
		}
	}
}

func (s *Service) cloudVoiceWorkflowEffectiveInputsFromResolvedAssembly(assembly *cloudResolvedAssembly) (*cloudVoiceWorkflowEffectiveInputs, error) {
	if s == nil || assembly == nil || assembly.RequestKind != cloudResolvedRequestVoiceWorkflow {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if err := validateCloudResolvedAssembly(assembly); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	implementation, err := assembly.implementationProto()
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	cloudTarget, err := assembly.cloudTargetProto()
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	defaults, err := assembly.defaultsProto()
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	request := &runtimev1.SubmitScenarioJobRequest{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request, request); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	provider := strings.TrimSpace(cloudTarget.GetProvider())
	modelID := strings.TrimSpace(cloudTarget.GetModelId())
	wireDialect := strings.TrimSpace(cloudTarget.GetWireDialect())
	if !connector.IsCloudDialect(aicapabilities.VoiceCreate, wireDialect) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED)
	}
	var extensions *structpb.Struct
	if len(assembly.VoiceWorkflow.Extensions) > 0 {
		extensions = &structpb.Struct{}
		if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.VoiceWorkflow.Extensions, extensions); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
	}
	resolution := assembly.VoiceWorkflow.resolution()
	clonedAssembly, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	providerBindingID := strings.TrimSpace(cloudTarget.GetProviderBindingId())
	connectorRecord := connectorRecordWithCredentialCustody(cloneConnectorRecord(assembly.Connector), assembly.CredentialCustodyRef)
	targetSynthesisModelID := strings.TrimSpace(assembly.TargetSynthesisModelID)
	if targetSynthesisModelID == "" {
		targetSynthesisModelID = strings.TrimSpace(resolution.APIModelID)
		if targetSynthesisModelID == "" {
			targetSynthesisModelID = modelID
		}
	}
	target := remoteexecution.CloudDialectTarget{
		ProviderID:       provider,
		ModelID:          modelID,
		Dialect:          wireDialect,
		BindingID:        providerBindingID,
		Capability:       assembly.CapabilityContract,
		SynthesisModelID: targetSynthesisModelID,
		Quirks:           clonedAssembly.Quirks.Clone(),
	}
	jobID, _ := connector.JobIDForCredentialCustodyRef(assembly.CredentialCustodyRef)
	return &cloudVoiceWorkflowEffectiveInputs{
		implementation:         implementation,
		cloudTarget:            cloudTarget,
		target:                 target,
		wireDialect:            wireDialect,
		targetSynthesisModelID: targetSynthesisModelID,
		voiceTarget:            &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{ConnectorID: connectorRecord.ConnectorID, ProviderModelID: modelID, Provider: provider, ProviderBindingID: providerBindingID}},
		connector:              connectorRecord,
		defaults:               defaults,
		request:                request,
		extensions:             extensions,
		resolution:             resolution,
		traceID:                assembly.TraceID,
		appID:                  assembly.AppID,
		accountID:              assembly.AccountID,
		jobID:                  jobID,
		resolvedAssembly:       clonedAssembly,
	}, nil
}

func (s *Service) resolveVoiceTargetSynthesisModelID(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	resolution catalog.ResolveVoiceWorkflowResult,
	fallbackModelID string,
) string {
	provider := strings.TrimSpace(resolution.Provider)
	if s != nil && head != nil {
		if _, synthIntent, err := s.captureScenarioExecutionIntent(ctx, head, aicapabilities.AudioSynthesize); err == nil &&
			synthIntent.IsAIConfigCloud() &&
			strings.EqualFold(strings.TrimSpace(synthIntent.Provider()), provider) {
			if modelID := strings.TrimSpace(synthIntent.ModelID()); modelID != "" {
				if s.speechCatalog != nil && provider != "" {
					if resolved := strings.TrimSpace(s.speechCatalog.ResolveAPIModelID(provider, modelID)); resolved != "" {
						return resolved
					}
				}
				return modelID
			}
		}
	}
	if apiModelID := strings.TrimSpace(resolution.APIModelID); apiModelID != "" {
		return apiModelID
	}
	if modelID := strings.TrimSpace(resolution.ModelID); modelID != "" {
		return modelID
	}
	return strings.TrimSpace(fallbackModelID)
}

func voiceWorkflowResolutionError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, catalog.ErrModelNotFound):
		return grpcerr.WrapWithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND, err, grpcerr.ReasonOptions{Message: "voice workflow catalog model could not be resolved"})
	case errors.Is(err, catalog.ErrVoiceWorkflowUnsupported):
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, err, grpcerr.ReasonOptions{Message: "voice workflow is not supported"})
	default:
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{Message: "voice workflow catalog metadata could not be read"})
	}
}

func buildCloudVoiceCreateDialectRequest(effective *cloudVoiceWorkflowEffectiveInputs) *nimillm.VoiceCreateRequest {
	req := &nimillm.VoiceCreateRequest{
		TargetSynthesisModelID: effective.targetSynthesisModelID,
	}
	if effective.extensions != nil && len(effective.extensions.GetFields()) > 0 {
		opts := make(map[string]string, len(effective.extensions.GetFields())+1)
		for k, v := range effective.extensions.GetFields() {
			if v != nil {
				opts[k] = strings.TrimSpace(fmt.Sprint(v.AsInterface()))
			}
		}
		if len(opts) > 0 {
			req.Options = opts
		}
	}
	if family := strings.TrimSpace(effective.resolution.WorkflowFamily); family != "" {
		if req.Options == nil {
			req.Options = map[string]string{}
		}
		if _, exists := req.Options["voice_contract"]; !exists {
			req.Options["voice_contract"] = family
		}
	}
	if creation := effective.request.GetSpec().GetVoiceCreate(); creation != nil {
		switch src := creation.GetSource().(type) {
		case *runtimev1.VoiceCreateScenarioSpec_ReferenceAudio:
			req.WorkflowKind = nimillm.VoiceWorkflowReferenceAudio
			if src.ReferenceAudio != nil {
				req.DisplayName = src.ReferenceAudio.GetPreferredName()
				req.PreviewText = src.ReferenceAudio.GetText()
				if hints := src.ReferenceAudio.GetLanguageHints(); len(hints) > 0 {
					req.Language = strings.TrimSpace(hints[0])
				}
			}
		case *runtimev1.VoiceCreateScenarioSpec_TextDescription:
			req.WorkflowKind = nimillm.VoiceWorkflowTextDescription
			if src.TextDescription != nil {
				req.DisplayName = src.TextDescription.GetPreferredName()
				req.Description = src.TextDescription.GetInstructionText()
				req.PreviewText = src.TextDescription.GetPreviewText()
				req.Language = src.TextDescription.GetLanguage()
			}
		}
	}
	return req
}

func (s *Service) openCloudVoiceResolvedInputs(effective *cloudVoiceWorkflowEffectiveInputs) (mediacustody.ResolvedMedia, bool, error) {
	if effective == nil {
		return mediacustody.NewEmptyCapturedSet(), true, nil
	}
	if effective.capturedMedia != nil {
		return effective.capturedMedia, false, nil
	}
	if effective.resolvedAssembly != nil && len(effective.resolvedAssembly.Inputs) > 0 {
		jobID := strings.TrimSpace(effective.jobID)
		if jobID == "" && strings.TrimSpace(effective.connector.CredentialCustodyRef) != "" {
			if derived, err := connector.JobIDForCredentialCustodyRef(effective.connector.CredentialCustodyRef); err == nil {
				jobID = derived
			}
		}
		if jobID == "" {
			for _, in := range effective.resolvedAssembly.Inputs {
				if strings.TrimSpace(in.CustodyBodyID) != "" {
					return nil, false, fmt.Errorf("Cloud voice job identity is missing for JobBodyStore rehydration")
				}
			}
		}
		owner := s.runtimeArtifactOwnerForJob(jobID, effective.request.GetHead())
		media, err := s.openResolvedAssemblyMedia(jobID, effective.wireDialect, effective.resolvedAssembly.Inputs, owner)
		if err != nil {
			return nil, false, err
		}
		return media, true, nil
	}
	return mediacustody.NewEmptyCapturedSet(), true, nil
}

func (s *Service) executeCapturedCloudVoiceWorkflow(ctx context.Context, effective *cloudVoiceWorkflowEffectiveInputs) (remoteexecution.VoiceWorkflowResponse, error) {
	if s == nil || effective == nil || s.remoteMediaHost == nil {
		return remoteexecution.VoiceWorkflowResponse{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	voiceReq := buildCloudVoiceCreateDialectRequest(effective)
	media, shouldClose, err := s.openCloudVoiceResolvedInputs(effective)
	if err != nil {
		return remoteexecution.VoiceWorkflowResponse{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "Cloud captured voice reference audio could not be rehydrated from JobBodyStore",
		})
	}
	if shouldClose {
		defer func() { _ = media.Close() }()
	}
	recorder := s.relayInputRecorder(effective.jobID)
	voiceReq.RecordRelayInput = recorder
	ctx = nimillm.WithStagedInputRecorder(ctx, recorder)
	ctx = remoteexecution.WithInputCleanupObserver(ctx, func(r nimillm.InputCleanupResult) error { return s.scenarioJobs.recordInputCleanup(effective.jobID, r) })
	response, err := s.remoteMediaHost.ExecuteVoiceWorkflow(ctx, effective.connector, effective.target, voiceReq, media, effective.dispatchAudit())
	// Known created handles stay private even when a later audit/output check fails;
	// the publication owner must decide cleanup.
	known := remoteexecution.VoiceWorkflowResponse{ProviderVoiceRef: response.ProviderVoiceRef}
	if err != nil {
		return known, err
	}
	if strings.TrimSpace(response.ProviderVoiceRef) == "" {
		return known, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return response, nil
}

func (s *Service) auditCloudVoiceWorkflowCapture(effective *cloudVoiceWorkflowEffectiveInputs) error {
	if s == nil || s.audit == nil || effective == nil {
		return nil
	}
	raw, err := proto.MarshalOptions{Deterministic: true}.Marshal(effective.request)
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	digest := sha256.Sum256(raw)
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":       "cloud",
		"capability_contract":   effective.target.CapabilityContract(),
		"implementation_id":     effective.implementation.GetImplementationId(),
		"driver_id":             effective.implementation.GetDriverId(),
		"driver_dialect":        effective.implementation.GetDriverDialect(),
		"wire_dialect":          effective.wireDialect,
		"provider_model_target": cloudTargetAuditMap(effective.cloudTarget),
		"connector_id":          effective.connector.ConnectorID,
		"request_sha256":        "sha256:" + hex.EncodeToString(digest[:]),
		"request_size_bytes":    len(raw),
		"creation_source":       effective.resolution.WorkflowType,
		"workflow_model_id":     effective.resolution.WorkflowModelID,
		"remote_execution_host": remoteexecution.ProviderHTTPMediaHostID,
		"remote_dispatch_state": "captured",
		"secret_material":       "absent",
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if err := s.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId: effective.appID, SubjectUserId: effective.accountID, Domain: "runtime.ai",
		Operation: "cloud.voice_workflow.composition.capture", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId: effective.traceID, Timestamp: timestamppb.New(time.Now().UTC()), Payload: payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write cloud voice workflow composition audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}
