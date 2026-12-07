package ai

import (
	"context"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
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
	account := scenarioTargetSubjectUserID(ctx, head)
	resolution, err := connector.ResolveAccountCloudTarget(s.connStore, s.speechCatalog, account, aicapabilities.TextRerank, intent.ConnectorRef, intent.CloudModelTarget)
	if err != nil {
		return nil, err
	}
	record := resolution.Record
	provider := strings.TrimSpace(resolution.Target.GetProvider())
	modelID := strings.TrimSpace(resolution.Target.GetModelId())
	wireDialect := strings.TrimSpace(resolution.Target.GetWireDialect())
	providerBindingID := resolvedCloudProviderBindingID(resolution)
	dialect, dialectErr := connector.CloudDialectRegistry().ResolveRerank(wireDialect)
	if dialectErr != nil || dialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	quirks := connector.DialectQuirksForTarget(provider, wireDialect, modelID)
	surface := dialect.Surface(quirks)
	if provider == "dashscope" && len(spec.Documents) > 100 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, &resolution); err != nil {
		return nil, err
	}
	if len(spec.ImageArtifactIds) > 0 && !surface.SupportsRole(mediacustody.RoleReference) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	implementation := cloudImplementationIdentityForTarget(provider, aicapabilities.TextRerank)
	capturedSpec, _ := proto.Clone(spec).(*runtimev1.TextRerankScenarioSpec)
	assembly, err := newCloudResolvedAssembly(cloudResolvedRequestRerank, aicapabilities.TextRerank, implementation, resolution.Target, record, intent.Defaults, capturedSpec, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, cloudMediaStreamNone, ulid.Make().String(), head.AppId, account, nil)
	if err != nil {
		return nil, err
	}
	assembly.VerificationState = resolution.VerificationState
	capturedMedia, err := s.captureRetrievalImages(ctx, head, wireDialect, capturedSpec.ImageArtifactIds)
	if err != nil {
		return nil, err
	}
	if capturedMedia != nil {
		defer func() { _ = capturedMedia.Close() }()
		assembly.Inputs = capturedMedia.Inputs()
	}
	session, err := s.beginImmediateCloudExecution(ctx, head, req.ScenarioType, assembly)
	if err != nil {
		return nil, err
	}
	var finalUsage *runtimev1.UsageStats
	defer func() { session.finish(finalUsage) }()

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
	rerankReq := buildCloudRerankDialectRequest(capturedSpec, capturedMedia)
	var media mediacustody.ResolvedMedia
	if capturedMedia != nil {
		media = capturedMedia
	}
	target := remoteexecution.CloudDialectTarget{
		ProviderID: provider,
		ModelID:    modelID,
		Dialect:    wireDialect,
		BindingID:  providerBindingID,
		Capability: aicapabilities.TextRerank,
		Quirks:     quirks.Clone(),
	}
	resp, err := s.remoteRerankHost.Execute(requestCtx, assembly.AccountID, session.connector, target, rerankReq, media)
	if resp != nil {
		finalUsage = resp.Usage
	}
	if err != nil {
		return nil, err
	}
	if err = requestCtx.Err(); err != nil {
		return nil, err
	}
	if resp == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	items := make([]*runtimev1.RankedDocument, 0, len(resp.Results))
	for _, r := range resp.Results {
		items = append(items, &runtimev1.RankedDocument{
			Index:          uint32(r.Index),
			RelevanceScore: r.Score,
		})
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output:            &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextRerank{TextRerank: &runtimev1.TextRerankOutput{Results: items}}},
		FinishReason:      runtimev1.FinishReason_FINISH_REASON_STOP,
		Usage:             resp.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ModelResolved:     modelID,
		TraceId:           session.traceID,
		IgnoredExtensions: ignored,
	}, nil
}

func buildCloudRerankDialectRequest(spec *runtimev1.TextRerankScenarioSpec, capturedMedia *mediacustody.CapturedSet) *nimillm.RerankRequest {
	req := &nimillm.RerankRequest{
		Query: spec.GetQuery(),
	}
	if capturedMedia != nil && len(capturedMedia.Inputs()) > 0 {
		inputs := capturedMedia.Inputs()
		req.Documents = make([]nimillm.RerankDocument, 0, len(inputs))
		for i, in := range inputs {
			ord := i
			req.Documents = append(req.Documents, nimillm.RerankDocument{
				ID:           in.ArtifactID,
				MediaOrdinal: &ord,
			})
		}
		return req
	}
	req.Documents = make([]nimillm.RerankDocument, 0, len(spec.GetDocuments()))
	for _, doc := range spec.GetDocuments() {
		req.Documents = append(req.Documents, nimillm.RerankDocument{Text: doc})
	}
	return req
}
