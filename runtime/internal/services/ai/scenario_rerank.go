package ai

import (
	"context"
	"slices"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

func validateRerankSpec(spec *runtimev1.TextRerankScenarioSpec) error {
	if strings.TrimSpace(spec.GetQuery()) == "" || (len(spec.GetDocuments()) == 0) == (len(spec.GetImageArtifactIds()) == 0) || len(spec.GetDocuments()) > 1000 || len(spec.GetImageArtifactIds()) > 40 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	for _, document := range spec.Documents {
		if strings.TrimSpace(document) == "" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	return nil
}

func (s *Service) executeTextRerank(ctx context.Context, req *runtimev1.ExecuteScenarioRequest, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.ExecuteScenarioResponse, error) {
	head, spec := req.GetHead(), req.GetSpec().GetTextRerank()
	if err := validateRerankSpec(spec); err != nil {
		return nil, err
	}
	intent, err := scenarioExecutionIntentFromContext(ctx, aicapabilities.TextRerank)
	if err != nil {
		return nil, err
	}
	if intent.IsLocal() {
		if len(spec.ImageArtifactIds) != 0 {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		return s.executeLocalRerank(ctx, req, intent, ignored)
	}
	if !intent.IsAIConfigCloud() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	target, err := capabilitydriver.ResolveCloudRerankTarget(intent.CloudImplementation, intent.ProviderModelTarget, intent.Defaults)
	if err != nil {
		return nil, err
	}
	if target.Provider() == "dashscope" && len(spec.Documents) > 100 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	account := scenarioTargetSubjectUserID(ctx, head)
	record, binding, err := connector.ResolveExactAccountConnectorBinding(s.connStore, s.speechCatalog, account, connector.RemoteModelCatalogRef{
		ConnectorID: intent.ConnectorRef, RemoteModelCatalogID: target.RemoteModelCatalogID(),
		ProviderModelID: target.ProviderModelID(), Provider: target.Provider(),
	})
	if err != nil {
		return nil, err
	}
	if binding == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, binding); err != nil {
		return nil, err
	}
	if len(spec.ImageArtifactIds) > 0 && (target.Provider() != "dashscope" || !slices.Contains(binding.Features, aicapabilities.FeatureInputImage)) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	catalog := &nimillm.RemoteTarget{ProviderType: target.Provider(), ProviderModelID: target.ProviderModelID(), RemoteModelCatalogID: target.RemoteModelCatalogID(), ConnectorID: record.ConnectorID}
	applyRemoteModelCatalogBinding(catalog, binding)
	if err = s.validateScenarioCapability(ctx, req, target.ProviderModelID(), catalog, s.cloudTextProvider); err != nil {
		return nil, err
	}
	assembly, err := newCloudResolvedAssembly(cloudResolvedRequestRerank, aicapabilities.TextRerank, intent.CloudImplementation, intent.ProviderModelTarget, record, intent.Defaults, spec, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, capabilitydriver.CloudMediaStreamNone, ulid.Make().String(), head.AppId, account, nil)
	if err != nil {
		return nil, err
	}
	assembly.RetrievalImages, err = s.captureRetrievalImages(ctx, head, spec.ImageArtifactIds)
	if err != nil {
		return nil, err
	}
	job, jobCtx, err := s.captureImmediateCloudScenarioJob(ctx, head, req.ScenarioType, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, target.ProviderModelID(), ignored, assembly)
	if err != nil {
		return nil, err
	}
	result, err := s.runRerankJob(jobCtx, job)
	if err != nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output:       &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextRerank{TextRerank: result}},
		FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, RouteDecision: job.RouteDecision,
		ModelResolved: job.ModelResolved, TraceId: job.TraceId, IgnoredExtensions: ignored,
	}, nil
}

func (s *Service) runRerankJob(jobCtx context.Context, job *runtimev1.ScenarioJob) (result *runtimev1.TextRerankOutput, err error) {
	jobID := job.JobId
	defer s.finishScenarioJobExecution(jobID)
	defer func() {
		if err != nil {
			s.finishCloudScenarioJobFailure(jobCtx, jobID, err)
		}
	}()
	release, wait, err := s.scheduler.Acquire(jobCtx, job.Head.AppId)
	if err != nil {
		return nil, schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(jobCtx, wait)
	if err = s.startImmediateScenarioJob(jobID); err != nil {
		return nil, err
	}
	captured, ok := s.scenarioJobs.cloudResolvedAssembly(jobID)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	identity, err := captured.implementationProto()
	if err != nil {
		return nil, err
	}
	raw, err := captured.providerTargetProto()
	if err != nil {
		return nil, err
	}
	target, err := capabilitydriver.ResolveCloudRerankTarget(identity, raw, nil)
	if err != nil {
		return nil, err
	}
	var spec runtimev1.TextRerankScenarioSpec
	if err = protojson.Unmarshal(captured.Request, &spec); err != nil {
		return nil, err
	}
	requestCtx, cancel, err := withTimeout(jobCtx, job.Head.TimeoutMs, defaultEmbedTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()
	record := connectorRecordWithCredentialCustody(captured.Connector, captured.CredentialCustodyRef)
	requestCtx = nimillm.WithOrderedImageReferences(requestCtx, captured.RetrievalImages)
	result, err = s.remoteRerankHost.Execute(requestCtx, captured.AccountID, record, target, &spec)
	if err != nil {
		return nil, err
	}
	if err = requestCtx.Err(); err != nil {
		return nil, err
	}
	if err = s.completeImmediateScenarioJob(jobID, nil, nil); err != nil {
		return nil, err
	}
	return result, nil
}
