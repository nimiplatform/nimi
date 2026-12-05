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
	"google.golang.org/protobuf/proto"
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
	capturedSpec, _ := proto.Clone(spec).(*runtimev1.TextRerankScenarioSpec)
	assembly, err := newCloudResolvedAssembly(cloudResolvedRequestRerank, aicapabilities.TextRerank, intent.CloudImplementation, intent.ProviderModelTarget, record, intent.Defaults, capturedSpec, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, capabilitydriver.CloudMediaStreamNone, ulid.Make().String(), head.AppId, account, nil)
	if err != nil {
		return nil, err
	}
	assembly.RetrievalImages, err = s.captureRetrievalImages(ctx, head, capturedSpec.ImageArtifactIds)
	if err != nil {
		return nil, err
	}
	session, err := s.beginImmediateCloudExecution(ctx, head, req.ScenarioType, assembly)
	if err != nil {
		return nil, err
	}
	defer session.finish(nil)

	release, wait, err := s.scheduler.Acquire(session.ctx, head.GetAppId())
	if err != nil {
		return nil, schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(session.ctx, wait)
	if s.isRuntimeStopping() {
		return nil, runtimeJobStopping()
	}
	requestCtx, cancel, err := withTimeout(session.ctx, head.GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()
	requestCtx = nimillm.WithOrderedImageReferences(requestCtx, assembly.RetrievalImages)
	result, err := s.remoteRerankHost.Execute(requestCtx, assembly.AccountID, session.connector, target, capturedSpec)
	if err != nil {
		return nil, err
	}
	if err = requestCtx.Err(); err != nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output:        &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextRerank{TextRerank: result}},
		FinishReason:  runtimev1.FinishReason_FINISH_REASON_STOP,
		RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ModelResolved: target.ProviderModelID(),
		TraceId:       session.traceID,
		IgnoredExtensions: ignored,
	}, nil
}
