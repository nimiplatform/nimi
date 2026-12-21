package ai

import (
	"context"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

// Keep the reported measurement for in-process callers without exposing any
// rejected output or suggesting the turn completed successfully.
func rejectedTextGeneration(usage *runtimev1.UsageStats, err error) (*runtimev1.ExecuteScenarioResponse, error) {
	if usage == nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{Usage: usage}, err
}

func executeTextGenerateScenario(ctx context.Context, s *Service, req *runtimev1.ExecuteScenarioRequest, ignored []*runtimev1.IgnoredScenarioExtension) (_ *runtimev1.ExecuteScenarioResponse, callErr error) {
	started := time.Now()
	if req == nil || req.GetHead() == nil || req.GetSpec().GetTextGenerate() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	spec := req.GetSpec().GetTextGenerate()
	if len(spec.GetInput()) == 0 && strings.TrimSpace(spec.GetSystemPrompt()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	capturedCtx, localText, err := s.captureLocalTextRoutingIntent(ctx, req.GetHead())
	if err != nil {
		return nil, err
	}
	if localText {
		return executeLocalTextGenerateScenario(capturedCtx, s, req, ignored)
	}
	if intent, ok := executionintent.FromContext(capturedCtx); ok && intent.IsExternal() {
		return executeExternalTextGenerateScenario(capturedCtx, s, req, intent, ignored)
	}
	effective, err := s.captureCloudTextEffectiveInputs(capturedCtx, req.GetHead(), req, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
	if err != nil {
		return nil, err
	}
	defer effective.release()
	session, err := s.beginImmediateCloudExecution(
		capturedCtx, req.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, effective.resolvedAssembly,
	)
	if err != nil {
		return nil, err
	}
	var finalUsage *runtimev1.UsageStats
	defer func() { session.finish(finalUsage) }()

	timing := cloudTextTiming{start: started, phase: "queue"}
	defer func() { timing.report(s, session, "sync", callErr) }()
	queuedAt := time.Now()
	release, acquireResult, acquireErr := s.acquireScenarioEndpoint(session.ctx, req.GetHead().GetAppId(), effective.resolvedAssembly.endpointKey())
	if acquireErr != nil {
		timing.queueWait = time.Since(queuedAt)
		return nil, schedulerAcquireError(acquireErr)
	}
	timing.queueWait = acquireResult.Waited
	timing.phase = "opening"
	defer release()
	s.attachQueueWaitUnary(session.ctx, acquireResult)
	s.logQueueWait("execute_scenario_text_generate", req.GetHead().GetAppId(), acquireResult)

	if s.isRuntimeStopping() {
		return nil, runtimeJobStopping()
	}
	effective.connector = session.connector
	requestCtx, cancel, err := withTimeout(session.ctx, req.GetHead().GetTimeoutMs(), defaultGenerateTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()
	result, err := s.executeCapturedCloudText(timing.dispatch(requestCtx), effective)
	finalUsage = result.Usage
	if err == nil {
		timing.phase = "output"
		err = s.checkTextResultRisk(result.Text, result.Items, effective.request.GetResponseFormat())
	}
	if err != nil {
		return rejectedTextGeneration(result.Usage, err)
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextGenerate{
			TextGenerate: canonicalTextGenerateOutputFromOrdered(result.Items),
		}},
		FinishReason:      result.FinishReason,
		Usage:             result.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ModelResolved:     effective.modelResolved(),
		TraceId:           session.traceID,
		IgnoredExtensions: ignored,
	}, nil
}

func executeTextEmbedScenario(ctx context.Context, s *Service, req *runtimev1.ExecuteScenarioRequest, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.ExecuteScenarioResponse, error) {
	if req == nil || req.GetHead() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	spec := req.GetSpec().GetTextEmbed()
	if spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if (len(spec.GetInputs()) == 0) == (len(spec.GetImageArtifactIds()) == 0) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	for _, input := range spec.GetInputs() {
		if strings.TrimSpace(input) == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
		}
	}
	intent, err := scenarioExecutionIntentFromContext(ctx, aicapabilities.TextEmbed)
	if err != nil {
		return nil, err
	}
	if len(spec.GetImageArtifactIds()) != 0 && !intent.IsAIConfigCloud() {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
	if intent.IsLocal() {
		return executeLocalTextEmbedScenario(ctx, s, req, ignored)
	}
	if intent.IsExternal() {
		return executeExternalTextEmbedScenario(ctx, s, req, intent, ignored)
	}

	effective, err := s.captureCloudEmbedEffectiveInputs(ctx, req.GetHead(), req)
	if err != nil {
		return nil, err
	}
	defer effective.release()
	result, traceID, err := s.executeImmediateCloudEmbed(ctx, req.GetHead(), effective)
	if err != nil {
		return nil, err
	}
	spaceID, err := cloudEmbeddingSpaceID(effective, result.Vectors)
	if err != nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedOutput{Vectors: result.Vectors, SpaceId: spaceID},
		}},
		FinishReason:      runtimev1.FinishReason_FINISH_REASON_STOP,
		Usage:             result.Usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ModelResolved:     effective.modelResolved(),
		TraceId:           traceID,
		IgnoredExtensions: ignored,
	}, nil
}
