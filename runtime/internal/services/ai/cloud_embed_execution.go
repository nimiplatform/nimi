package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const cloudEmbedMaxInputsPerRequest = 2048

type cloudEmbedResult struct {
	Vectors []*runtimev1.EmbeddingVector
	Usage   *runtimev1.UsageStats
}

type cloudEmbedEffectiveInputs struct {
	supportsImageInput bool
	dimension          int
	verificationState  runtimev1.VerificationState
	implementation     *runtimev1.CapabilityImplementationIdentity
	cloudTarget        *runtimev1.CloudModelTarget
	provider           string
	providerModelID    string
	wireDialect        string
	providerBindingID  string
	quirks             *nimillm.DialectQuirks
	connector          connector.ConnectorRecord
	defaults           *structpb.Struct
	request            *runtimev1.TextEmbedScenarioSpec
	traceID            string
	appID              string
	accountID          string
	resolvedAssembly   *cloudResolvedAssembly
	capturedMedia      *mediacustody.CapturedSet
}

func (input *cloudEmbedEffectiveInputs) release() {
	if input == nil {
		return
	}
	if input.capturedMedia != nil {
		_ = input.capturedMedia.Close()
		input.capturedMedia = nil
	}
	input.implementation = nil
	input.cloudTarget = nil
	input.provider = ""
	input.providerModelID = ""
	input.wireDialect = ""
	input.providerBindingID = ""
	input.connector = connector.ConnectorRecord{}
	input.defaults = nil
	input.request = nil
	input.resolvedAssembly = nil
}

func (input *cloudEmbedEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	return input.providerModelID
}

func (input *cloudEmbedEffectiveInputs) inputCount() int {
	if input == nil || input.request == nil {
		return 0
	}
	if len(input.request.GetImageArtifactIds()) > 0 {
		return len(input.request.GetImageArtifactIds())
	}
	return len(input.request.GetInputs())
}

func (input *cloudEmbedEffectiveInputs) dispatchAudit() remoteexecution.EmbedDispatchAudit {
	if input == nil {
		return remoteexecution.EmbedDispatchAudit{}
	}
	return remoteexecution.EmbedDispatchAudit{
		AppID:              input.appID,
		AccountID:          input.accountID,
		TraceID:            input.traceID,
		CapabilityContract: aicapabilities.TextEmbed,
		ImplementationID:   input.implementation.GetImplementationId(),
		DriverID:           input.implementation.GetDriverId(),
		DriverDialect:      input.implementation.GetDriverDialect(),
		ConnectorID:        input.connector.ConnectorID,
		Provider:           input.provider,
		ProviderModelID:    input.providerModelID,
		WireDialect:        input.wireDialect,
	}
}

// captureCloudEmbedEffectiveInputs fixes an immutable, credential-free cloud
// embedding composition before scheduling or dispatch.
func (s *Service) captureCloudEmbedEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	request scenarioRequestLike,
) (*cloudEmbedEffectiveInputs, error) {
	if s == nil || head == nil || request == nil || request.GetSpec().GetTextEmbed() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	binding, err := s.captureCloudEmbedBinding(ctx, head)
	if err != nil {
		return nil, err
	}
	return s.bindCloudEmbedRequest(ctx, binding, request.GetSpec().GetTextEmbed())
}

func (s *Service) captureCloudEmbedBinding(ctx context.Context, head *runtimev1.ScenarioRequestHead) (*cloudEmbedEffectiveInputs, error) {
	intent, err := s.resolveCloudEmbedConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsAIConfigCloud() || intent.CapabilityContract != aicapabilities.TextEmbed {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	accountID := scenarioTargetSubjectUserID(ctx, head)
	resolution, err := connector.ResolveAccountCloudTarget(s.connStore, s.speechCatalog, accountID, aicapabilities.TextEmbed, intent.ConnectorRef, intent.CloudModelTarget)
	if err != nil {
		return nil, err
	}
	connectorRecord := resolution.Record
	provider := strings.TrimSpace(resolution.Target.GetProvider())
	modelID := strings.TrimSpace(resolution.Target.GetModelId())
	wireDialect := strings.TrimSpace(resolution.Target.GetWireDialect())
	providerBindingID := resolvedCloudProviderBindingID(resolution)
	embedDialect, err := connector.CloudDialectRegistry().ResolveEmbed(wireDialect)
	if err != nil || embedDialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	quirks := connector.DialectQuirksForTarget(provider, wireDialect, modelID)
	embedSurface := embedDialect.Surface(quirks)
	implementation := cloudImplementationIdentityForTarget(provider, aicapabilities.TextEmbed)
	cloudTarget, _ := proto.Clone(resolution.Target).(*runtimev1.CloudModelTarget)

	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, &resolution); err != nil {
		return nil, err
	}
	defaults, _ := proto.Clone(intent.Defaults).(*structpb.Struct)
	dimension := int(resolution.EmbeddingDimension)
	if defaults != nil {
		if rawDim, hasDim := defaults.GetFields()["dimensions"]; hasDim && rawDim != nil {
			dim32, ok := defaultInt32(defaults.GetFields(), "dimensions")
			if !ok || dim32 <= 0 {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
			dimension = int(dim32)
		}
	}
	effective := &cloudEmbedEffectiveInputs{
		supportsImageInput: embedSurface.SupportsRole(mediacustody.RoleReference),
		dimension:          dimension,
		verificationState:  resolution.VerificationState,
		implementation:     implementation,
		cloudTarget:        cloudTarget,
		provider:           provider,
		providerModelID:    modelID,
		wireDialect:        wireDialect,
		providerBindingID:  providerBindingID,
		quirks:             quirks.Clone(),
		connector:          connectorRecord,
		defaults:           defaults,
		traceID:            ulid.Make().String(),
		appID:              strings.TrimSpace(head.GetAppId()),
		accountID:          accountID,
	}
	return effective, nil
}

func (s *Service) bindCloudEmbedRequest(ctx context.Context, binding *cloudEmbedEffectiveInputs, spec *runtimev1.TextEmbedScenarioSpec) (*cloudEmbedEffectiveInputs, error) {
	if binding == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if len(spec.GetImageArtifactIds()) > 0 && !binding.supportsImageInput {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	inputs := spec.GetInputs()
	imageIDs := spec.GetImageArtifactIds()
	if (len(inputs) == 0) == (len(imageIDs) == 0) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if len(inputs) > cloudEmbedMaxInputsPerRequest || len(imageIDs) > cloudEmbedMaxInputsPerRequest {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	trimmedInputs := make([]string, len(inputs))
	for i, text := range inputs {
		trimmed := strings.TrimSpace(text)
		if trimmed == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		trimmedInputs[i] = trimmed
	}
	dialect, err := connector.CloudDialectRegistry().ResolveEmbed(binding.wireDialect)
	if err != nil || dialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	quirks := connector.DialectQuirksForTarget(binding.provider, binding.wireDialect, binding.providerModelID)
	surface := dialect.Surface(quirks)
	if len(imageIDs) > 0 && !surface.SupportsRole(mediacustody.RoleReference) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	purposeToken, purposeValid := embedPurposeTokenFromProto(spec.GetPurpose())
	if !purposeValid {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if err := nimillm.ValidateEmbedPurpose(binding.wireDialect, surface.EmbedPurposeMode, purposeToken); err != nil {
		return nil, err
	}
	effective := *binding
	effective.traceID = ulid.Make().String()
	var reqDims *uint32
	if spec.Dimensions != nil {
		if spec.GetDimensions() == 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if !surface.SupportsField("dimensions") {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		v := spec.GetDimensions()
		reqDims = &v
		if binding.wireDialect == nimillm.DialectGeminiEmbed && v < 128 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		if binding.dimension > 0 && int(v) > binding.dimension {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
		effective.dimension = int(v)
	} else if binding.defaults != nil {
		if rawDim, hasDim := binding.defaults.GetFields()["dimensions"]; hasDim && rawDim != nil {
			if dim32, ok := defaultInt32(binding.defaults.GetFields(), "dimensions"); ok && dim32 > 0 {
				if surface.SupportsField("dimensions") {
					v := uint32(dim32)
					reqDims = &v
				}
				effective.dimension = int(dim32)
			}
		}
	}
	effective.request = &runtimev1.TextEmbedScenarioSpec{
		Inputs:           trimmedInputs,
		ImageArtifactIds: append([]string(nil), imageIDs...),
		Dimensions:       reqDims,
		Purpose:          spec.GetPurpose(),
	}
	effective.resolvedAssembly, err = newCloudResolvedAssembly(
		cloudResolvedRequestEmbed, aicapabilities.TextEmbed, effective.implementation, effective.cloudTarget,
		effective.connector, effective.defaults, effective.request, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, cloudMediaStreamNone,
		effective.traceID, effective.appID, effective.accountID, nil,
	)
	if err != nil {
		effective.release()
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "Cloud ResolvedAssembly capture failed"})
	}
	effective.resolvedAssembly.VerificationState = effective.verificationState
	requestHead := &runtimev1.ScenarioRequestHead{AppId: binding.appID, SubjectUserId: binding.accountID}
	capturedMedia, err := s.captureRetrievalImages(ctx, requestHead, binding.wireDialect, spec.ImageArtifactIds)
	if err != nil {
		effective.release()
		return nil, err
	}
	effective.capturedMedia = capturedMedia
	if capturedMedia != nil {
		effective.resolvedAssembly.Inputs = capturedMedia.Inputs()
	}
	effective.resolvedAssembly.EmbeddingDimension = effective.dimension
	// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
	effective.resolvedAssembly.EmbeddingProtocol = effective.wireDialect
	if err := s.auditCloudEmbedCapture(&effective); err != nil {
		effective.release()
		return nil, err
	}
	return &effective, nil
}

func (s *Service) cloudEmbedEffectiveInputsFromResolvedAssembly(assembly *cloudResolvedAssembly) (*cloudEmbedEffectiveInputs, error) {
	if s == nil || assembly == nil || assembly.RequestKind != cloudResolvedRequestEmbed {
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
	request := &runtimev1.TextEmbedScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request, request); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	provider := strings.TrimSpace(cloudTarget.GetProvider())
	modelID := strings.TrimSpace(cloudTarget.GetModelId())
	wireDialect := strings.TrimSpace(cloudTarget.GetWireDialect())
	if !connector.IsCloudDialect(aicapabilities.TextEmbed, wireDialect) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if strings.TrimSpace(assembly.EmbeddingProtocol) != wireDialect {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if request.Dimensions != nil && assembly.EmbeddingDimension > 0 && int(request.GetDimensions()) != assembly.EmbeddingDimension {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	clonedAssembly, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	providerBindingID := strings.TrimSpace(cloudTarget.GetProviderBindingId())
	connectorRecord := connectorRecordWithCredentialCustody(cloneConnectorRecord(assembly.Connector), assembly.CredentialCustodyRef)
	return &cloudEmbedEffectiveInputs{
		dimension:         assembly.EmbeddingDimension,
		implementation:    implementation,
		cloudTarget:       cloudTarget,
		provider:          provider,
		providerModelID:   modelID,
		wireDialect:       wireDialect,
		providerBindingID: providerBindingID,
		quirks:            clonedAssembly.Quirks.Clone(),
		connector:         connectorRecord,
		defaults:          defaults,
		request:           request,
		traceID:           assembly.TraceID,
		appID:             assembly.AppID,
		accountID:         assembly.AccountID,
		resolvedAssembly:  clonedAssembly,
	}, nil
}

func (s *Service) resolveCloudEmbedConsumerIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, aicapabilities.TextEmbed)
	return intent, err
}

func embedPurposeTokenFromProto(purpose runtimev1.TextEmbedPurpose) (string, bool) {
	switch purpose {
	case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED:
		return "", true
	case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT:
		return "retrieval_document", true
	case runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY:
		return "retrieval_query", true
	default:
		return "", false
	}
}

func buildCloudEmbedDialectRequest(effective *cloudEmbedEffectiveInputs) *nimillm.EmbedRequest {
	req := &nimillm.EmbedRequest{
		Texts: append([]string(nil), effective.request.GetInputs()...),
	}
	if effective.request.Dimensions != nil && effective.request.GetDimensions() > 0 {
		d := int32(effective.request.GetDimensions())
		req.Dimensions = &d
	}
	if token, ok := embedPurposeTokenFromProto(effective.request.GetPurpose()); ok {
		req.Purpose = token
	}
	return req
}

func (s *Service) executeCapturedCloudEmbed(ctx context.Context, effective *cloudEmbedEffectiveInputs) (cloudEmbedResult, error) {
	if s == nil || effective == nil || s.remoteEmbedHost == nil {
		return cloudEmbedResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if _, isProviderHost := s.remoteEmbedHost.(*remoteexecution.ProviderEmbedHost); !isProviderHost {
		remoteexecution.NotifyImmediateDispatch(ctx)
	}
	embedReq := buildCloudEmbedDialectRequest(effective)
	var media mediacustody.ResolvedMedia
	if effective.capturedMedia != nil {
		media = effective.capturedMedia
	}
	dialectTarget := remoteexecution.CloudDialectTarget{
		ProviderID: effective.provider,
		ModelID:    effective.providerModelID,
		Dialect:    effective.wireDialect,
		BindingID:  effective.providerBindingID,
		Capability: aicapabilities.TextEmbed,
		Quirks:     effective.quirks.Clone(),
	}
	resp, err := s.remoteEmbedHost.ExecuteEmbed(ctx, effective.connector, dialectTarget, embedReq, media, effective.dispatchAudit())
	if err != nil {
		return cloudEmbedResult{}, err
	}
	if resp == nil {
		return cloudEmbedResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	vectors := make([]*runtimev1.EmbeddingVector, 0, len(resp.Vectors))
	for _, row := range resp.Vectors {
		vectors = append(vectors, &runtimev1.EmbeddingVector{Values: append([]float64(nil), row...)})
	}
	return cloudEmbedResult{Vectors: vectors, Usage: resp.Usage}, nil
}

func (s *Service) executeImmediateCloudEmbed(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	effective *cloudEmbedEffectiveInputs,
) (cloudEmbedResult, string, error) {
	if s == nil || head == nil || effective == nil || effective.resolvedAssembly == nil {
		return cloudEmbedResult{}, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	session, err := s.beginImmediateCloudExecution(
		ctx, head, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED, effective.resolvedAssembly,
	)
	if err != nil {
		return cloudEmbedResult{}, "", err
	}
	var finalUsage *runtimev1.UsageStats
	defer func() { session.finish(finalUsage) }()

	release, acquireResult, err := s.scheduler.Acquire(session.ctx, head.GetAppId())
	if err != nil {
		return cloudEmbedResult{}, "", schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(session.ctx, acquireResult)
	if s.isRuntimeStopping() {
		return cloudEmbedResult{}, "", runtimeJobStopping()
	}
	effective.connector = session.connector
	requestCtx, cancel, err := withTimeout(session.ctx, head.GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return cloudEmbedResult{}, "", err
	}
	defer cancel()
	result, err := s.executeCapturedCloudEmbed(requestCtx, effective)
	finalUsage = result.Usage
	if err != nil {
		return cloudEmbedResult{}, "", err
	}
	expectedDimension := effective.resolvedAssembly.EmbeddingDimension
	if expectedDimension <= 0 && len(result.Vectors) > 0 {
		expectedDimension = len(result.Vectors[0].GetValues())
	}
	if err := validateEmbeddingOutput(result.Vectors, effective.inputCount(), expectedDimension); err != nil {
		return cloudEmbedResult{}, "", err
	}
	return result, session.traceID, nil
}

func (s *Service) runCapturedCloudEmbedJob(jobCtx context.Context, job *runtimev1.ScenarioJob, validate ...func(cloudEmbedResult) error) (cloudEmbedResult, *runtimev1.ScenarioJob, error) {
	return s.runCapturedCloudEmbedJobWithImages(jobCtx, job, nil, validate...)
}

func (s *Service) runCapturedCloudEmbedJobWithImages(jobCtx context.Context, job *runtimev1.ScenarioJob, capturedMedia *mediacustody.CapturedSet, validate ...func(cloudEmbedResult) error) (cloudEmbedResult, *runtimev1.ScenarioJob, error) {
	head := job.GetHead()
	jobID := job.GetJobId()
	defer s.finishScenarioJobExecution(jobID)
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED {
		if err := s.queueImmediateScenarioJob(jobID); err != nil {
			return cloudEmbedResult{}, job, err
		}
	}
	release, acquireResult, err := s.scheduler.Acquire(jobCtx, head.GetAppId())
	if err != nil {
		executionErr := schedulerAcquireError(err)
		s.finishCloudScenarioJobFailure(jobCtx, jobID, executionErr)
		return cloudEmbedResult{}, job, executionErr
	}
	defer release()
	s.attachQueueWaitUnary(jobCtx, acquireResult)
	if err := s.startImmediateScenarioJob(jobID); err != nil {
		return cloudEmbedResult{}, job, err
	}
	assembly, ok := s.scenarioJobs.cloudResolvedAssembly(jobID)
	if !ok {
		err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		s.finishCloudScenarioJobFailure(jobCtx, jobID, err)
		return cloudEmbedResult{}, job, err
	}
	executionEffective, err := s.cloudEmbedEffectiveInputsFromResolvedAssembly(assembly)
	if err != nil {
		s.finishCloudScenarioJobFailure(jobCtx, jobID, err)
		return cloudEmbedResult{}, job, err
	}
	executionEffective.capturedMedia = capturedMedia
	defer func() {
		// Caller owns closing capturedMedia if provided externally.
		executionEffective.capturedMedia = nil
		executionEffective.release()
	}()
	requestCtx, cancel, err := withTimeout(jobCtx, head.GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		s.finishCloudScenarioJobFailure(jobCtx, jobID, err)
		return cloudEmbedResult{}, job, err
	}
	defer cancel()
	result, err := s.executeCapturedCloudEmbed(requestCtx, executionEffective)
	if err != nil {
		s.finishCloudScenarioJobFailure(requestCtx, jobID, err)
		return cloudEmbedResult{}, job, err
	}
	expectedDimension := assembly.EmbeddingDimension
	if expectedDimension <= 0 && len(result.Vectors) > 0 {
		expectedDimension = len(result.Vectors[0].GetValues())
	}
	if err := validateEmbeddingOutput(result.Vectors, executionEffective.inputCount(), expectedDimension); err != nil {
		s.finishCloudScenarioJobFailure(requestCtx, jobID, err)
		return cloudEmbedResult{}, job, err
	}
	for _, check := range validate {
		if err := check(result); err != nil {
			s.finishCloudScenarioJobFailure(requestCtx, jobID, err)
			return cloudEmbedResult{}, job, err
		}
	}
	if err := s.completeImmediateScenarioJob(jobID, nil, result.Usage); err != nil {
		s.finishCloudScenarioJobFailure(requestCtx, jobID, err)
		return cloudEmbedResult{}, job, err
	}
	return result, job, nil
}

func (s *Service) auditCloudEmbedCapture(effective *cloudEmbedEffectiveInputs) error {
	if s == nil || s.audit == nil || effective == nil || effective.request == nil {
		return nil
	}
	raw, err := proto.MarshalOptions{Deterministic: true}.Marshal(effective.request)
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	digest := sha256.Sum256(raw)
	defaults := map[string]any{}
	if effective.defaults != nil {
		defaults = effective.defaults.AsMap()
	}
	target := cloudTargetAuditMap(effective.cloudTarget)
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":       "cloud",
		"capability_contract":   aicapabilities.TextEmbed,
		"implementation_id":     effective.implementation.GetImplementationId(),
		"driver_id":             effective.implementation.GetDriverId(),
		"driver_dialect":        effective.implementation.GetDriverDialect(),
		"wire_dialect":          effective.wireDialect,
		"provider_model_target": target,
		"connector_id":          effective.connector.ConnectorID,
		"defaults":              defaults,
		"request_sha256":        "sha256:" + hex.EncodeToString(digest[:]),
		"request_size_bytes":    len(raw),
		"input_count":           effective.inputCount(),
		"remote_execution_host": remoteexecution.ProviderHTTPEmbedHostID,
		"remote_dispatch_state": "captured",
		"secret_material":       "absent",
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if err := s.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId:         effective.appID,
		SubjectUserId: effective.accountID,
		Domain:        "runtime.ai",
		Operation:     "cloud.embed.composition.capture",
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       effective.traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write cloud embedding composition audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}
