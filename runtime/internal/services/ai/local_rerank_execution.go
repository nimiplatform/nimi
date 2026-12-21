package ai

import (
	"context"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
)

type localRerankHost interface {
	ExecuteRerank(context.Context, *capabilitydriver.RerankInvocationPlan) (*runtimev1.TextRerankOutput, error)
}

func (s *Service) executeLocalRerank(ctx context.Context, req *runtimev1.ExecuteScenarioRequest, intent executionintent.Intent, ignored []*runtimev1.IgnoredScenarioExtension) (*runtimev1.ExecuteScenarioResponse, error) {
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if selected == nil || !selected.Configured || selected.CapabilityContract != aicapabilities.TextRerank || selected.DriverIdentity == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	if err = requireSelectedFeatures(intent.RequiredFeatures, selected.ConfiguredFeatures); err != nil {
		return nil, err
	}
	driver, reason := s.capabilityDrivers.Resolve(aicapabilities.TextRerank, capabilitydriver.IdentityFromProto(selected.DriverIdentity))
	d, ok := driver.(capabilitydriver.LlamaRerankDriver)
	if reason != 0 || !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	request := req.Spec.GetTextRerank()
	plan, err := d.PlanWithContextWindow(selected.RecipeID, selected.PortableConfig, selected.ModelContextWindowTokens, projectInvocationExactBindings(selected.ExactBindings), invocationExactDependencySources(selected.ExactDependencySources), request)
	if err != nil {
		return nil, err
	}
	raw, err := protojson.Marshal(request)
	if err != nil {
		return nil, err
	}
	assembly, err := newLocalResolvedAssembly(selected, "text.rerank", raw)
	if err != nil {
		return nil, err
	}
	assembly.LoadPlan = localResolvedAssemblyLoadPlan{Kind: "rerank"}
	assembly.ProcessIdentity.ProcessKey = plan.ProcessKey
	assembly.ProcessIdentity.ProcessArgs = plan.ProcessArgs
	if _, err := projectResolvedAssemblyEffectiveInputIdentity(assembly); err != nil {
		return nil, err
	}
	session, err := s.beginImmediateLocalExecution(ctx, req.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK, assembly)
	if err != nil {
		return nil, err
	}
	defer session.finish(nil)

	release, wait, err := s.acquireScenarioEndpoint(session.ctx, req.GetHead().GetAppId(), assembly.endpointKey())
	if err != nil {
		return nil, schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(session.ctx, wait)
	if s.isRuntimeStopping() {
		return nil, runtimeJobStopping()
	}
	host, ok := s.localTextHost.load().(localRerankHost)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	requestCtx, cancel, err := withTimeout(session.ctx, req.GetHead().GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()
	output, err := host.ExecuteRerank(requestCtx, plan)
	if err != nil {
		return nil, localExecutionError(err)
	}
	if err = requestCtx.Err(); err != nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output:            &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextRerank{TextRerank: output}},
		FinishReason:      runtimev1.FinishReason_FINISH_REASON_STOP,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		ModelResolved:     selected.DisplayName,
		TraceId:           session.traceID,
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}, nil
}
