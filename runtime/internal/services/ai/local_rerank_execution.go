package ai

import (
	"context"
	"fmt"
	"slices"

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
	plan, err := d.Plan(selected.RecipeID, selected.PortableConfig, projectInvocationExactBindings(selected.ExactBindings), invocationExactDependencySources(selected.ExactDependencySources), request)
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
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, err
	}
	job, jobCtx, err := s.captureImmediateLocalScenarioJob(ctx, req.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, selected.DisplayName, ignored, identity, assembly)
	if err != nil {
		return nil, err
	}
	output, err := s.runLocalRerank(jobCtx, job, d)
	if err != nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextRerank{TextRerank: output}}, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP, RouteDecision: job.RouteDecision, ModelResolved: job.ModelResolved, TraceId: job.TraceId, IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored)}, nil
}

func (s *Service) runLocalRerank(ctx context.Context, job *runtimev1.ScenarioJob, driver capabilitydriver.LlamaRerankDriver) (result *runtimev1.TextRerankOutput, err error) {
	id := job.JobId
	defer s.finishScenarioJobExecution(id)
	defer func() {
		if err != nil {
			s.finishLocalTextScenarioJobFailure(ctx, id, err)
		}
	}()
	if err = s.queueImmediateScenarioJob(id); err != nil {
		return nil, err
	}
	release, wait, err := s.scheduler.Acquire(ctx, job.Head.AppId)
	if err != nil {
		return nil, schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(ctx, wait)
	if err = s.startImmediateScenarioJob(id); err != nil {
		return nil, err
	}
	captured, ok := s.scenarioJobs.resolvedAssembly(id)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	if err = validateLocalResolvedAssembly(captured); err != nil {
		return nil, err
	}
	var request runtimev1.TextRerankScenarioSpec
	if err = protojson.Unmarshal(captured.Request.Payload, &request); err != nil {
		return nil, err
	}
	portable, err := resolvedAssemblyPortableConfig(captured)
	if err != nil {
		return nil, err
	}
	plan, err := driver.Plan(captured.RecipeID, portable, resolvedAssemblyExactBindings(captured), resolvedAssemblyExactDependencySources(captured), &request)
	if err != nil {
		return nil, err
	}
	if captured.ProcessIdentity.ProcessKey != plan.ProcessKey || !slices.Equal(captured.ProcessIdentity.ProcessArgs, plan.ProcessArgs) {
		return nil, fmt.Errorf("reranker process identity changed after admission")
	}
	host, ok := s.localTextHost.(localRerankHost)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	requestCtx, cancel, err := withTimeout(ctx, job.Head.TimeoutMs, defaultEmbedTimeout)
	if err != nil {
		return nil, err
	}
	defer cancel()
	out, err := host.ExecuteRerank(requestCtx, plan)
	if err != nil {
		return nil, localExecutionError(err)
	}
	if err = requestCtx.Err(); err != nil {
		return nil, err
	}
	if err = s.completeImmediateScenarioJob(id, nil, nil); err != nil {
		return nil, err
	}
	return out, nil
}
