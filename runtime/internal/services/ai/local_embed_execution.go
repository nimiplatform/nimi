package ai

import (
	"context"
	"fmt"
	"math"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

type localEmbedEffectiveInputs struct {
	loadoutID              string
	displayName            string
	effectiveInputIdentity *runtimev1.LoadoutEffectiveInputIdentity
	driverIdentity         *runtimev1.CapabilityImplementationIdentity
	portableConfig         *structpb.Struct
	exactBindings          []capabilitydriver.InvocationExactBinding
	request                *runtimev1.TextEmbedScenarioSpec
	plan                   *capabilitydriver.EmbedInvocationPlan
	resolvedAssembly       *localResolvedAssembly
}

func (input *localEmbedEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	if input.displayName != "" {
		return input.displayName
	}
	return input.loadoutID
}

func (s *Service) captureLocalEmbedEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextEmbedScenarioSpec,
) (*localEmbedEffectiveInputs, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveLocalEmbedConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsLocal() || intent.CapabilityContract != capabilitydriver.TextEmbedCapabilityContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	return s.captureSelectedLocalEmbedEffectiveInputs(spec, selected, intent.RequiredFeatures)
}

func (s *Service) captureSelectedLocalEmbedEffectiveInputs(
	spec *runtimev1.TextEmbedScenarioSpec,
	selected *localexecution.SelectedLocalExecution,
	requiredFeatures []string,
) (*localEmbedEffectiveInputs, error) {
	if s == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if !validSelectedEmbedExecution(selected) || selected.EmbeddingDimension <= 0 {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	if err := requireSelectedFeatures(requiredFeatures, selected.ConfiguredFeatures); err != nil {
		return nil, err
	}
	driver, reason := s.capabilityDrivers.Resolve(
		capabilitydriver.TextEmbedCapabilityContract,
		capabilitydriver.IdentityFromProto(selected.DriverIdentity),
	)
	embedDriver, ok := driver.(capabilitydriver.EmbedInvocationDriver)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}

	exactBindings := projectInvocationExactBindings(selected.ExactBindings)
	portable, _ := proto.Clone(selected.PortableConfig).(*structpb.Struct)
	request, _ := proto.Clone(spec).(*runtimev1.TextEmbedScenarioSpec)
	plan, err := embedDriver.PlanEmbedInvocation(capabilitydriver.EmbedInvocationInput{
		RecipeID:                 selected.RecipeID,
		PortableConfig:           portable,
		ModelContextWindowTokens: selected.ModelContextWindowTokens,
		ExactBindings:            append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...),
		ExactDependencySources:   invocationExactDependencySources(selected.ExactDependencySources),
		Request:                  request,
	})
	if err != nil {
		return nil, localTextInvocationError(err)
	}
	if plan == nil || plan.ProcessKey() == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	resolvedAssembly, err := localResolvedAssemblyForEmbed(selected, request, plan)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local embed ResolvedAssembly capture failed"})
	}
	effectiveInputIdentity, err := projectResolvedAssemblyEffectiveInputIdentity(resolvedAssembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local embed ResolvedAssembly attribution failed"})
	}
	implementation, _ := proto.Clone(selected.DriverIdentity).(*runtimev1.CapabilityImplementationIdentity)
	return &localEmbedEffectiveInputs{
		loadoutID:              strings.TrimSpace(selected.LoadoutID),
		displayName:            strings.TrimSpace(selected.DisplayName),
		effectiveInputIdentity: effectiveInputIdentity,
		driverIdentity:         implementation,
		portableConfig:         portable,
		exactBindings:          exactBindings,
		request:                request,
		plan:                   plan,
		resolvedAssembly:       resolvedAssembly,
	}, nil
}

func (s *Service) localEmbedEffectiveInputsFromResolvedAssembly(assembly *localResolvedAssembly) (*localEmbedEffectiveInputs, error) {
	if err := validateLocalResolvedAssembly(assembly); err != nil {
		return nil, err
	}
	if assembly.CapabilityContract != capabilitydriver.TextEmbedCapabilityContract || assembly.Request.Kind != "text.embed" ||
		assembly.LoadPlan.Kind != "embed" || assembly.LoadPlan.Embed == nil {
		return nil, fmt.Errorf("local embed ResolvedAssembly contract is mismatched")
	}
	request := &runtimev1.TextEmbedScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request.Payload, request); err != nil {
		return nil, fmt.Errorf("decode local embed ResolvedAssembly request: %w", err)
	}
	portable, err := resolvedAssemblyPortableConfig(assembly)
	if err != nil {
		return nil, err
	}
	if s == nil || s.capabilityDrivers == nil {
		return nil, fmt.Errorf("local embed Driver registry is unavailable")
	}
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.TextEmbedCapabilityContract, capabilitydriver.Identity{
		ImplementationID: assembly.DriverIdentity.ImplementationID,
		DriverID:         assembly.DriverIdentity.DriverID,
		DriverDialect:    assembly.DriverIdentity.DriverDialect,
	})
	embedDriver, ok := driver.(capabilitydriver.EmbedInvocationDriver)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !ok {
		return nil, fmt.Errorf("captured local embed Driver is unavailable")
	}
	plan, err := embedDriver.PlanEmbedInvocation(capabilitydriver.EmbedInvocationInput{
		RecipeID:                 assembly.RecipeID,
		PortableConfig:           portable,
		ModelContextWindowTokens: assembly.LoadPlan.Embed.ContextWindowTokens,
		ExactBindings:            resolvedAssemblyExactBindings(assembly),
		ExactDependencySources:   resolvedAssemblyExactDependencySources(assembly),
		Request:                  request,
	})
	if err != nil {
		return nil, err
	}
	selected := selectedLocalExecutionFromResolvedAssembly(assembly)
	selected.PortableConfig = portable
	selected.ModelContextWindowTokens = assembly.LoadPlan.Embed.ContextWindowTokens
	selected.EmbeddingDimension = assembly.EmbeddingDimension
	reprojected, err := localResolvedAssemblyForEmbed(selected, request, plan)
	if err != nil {
		return nil, err
	}
	if err := validateRehydratedResolvedAssemblyPlan(assembly, reprojected); err != nil {
		return nil, err
	}
	identity, err := projectResolvedAssemblyEffectiveInputIdentity(assembly)
	if err != nil {
		return nil, err
	}
	return &localEmbedEffectiveInputs{loadoutID: assembly.LoadoutID, request: request, plan: plan, effectiveInputIdentity: identity, resolvedAssembly: assembly}, nil
}

func validSelectedEmbedExecution(selected *localexecution.SelectedLocalExecution) bool {
	return selected != nil && selected.Configured &&
		strings.TrimSpace(selected.LoadoutID) != "" &&
		selected.CapabilityContract == capabilitydriver.TextEmbedCapabilityContract &&
		selected.DriverIdentity != nil &&
		len(selected.Requirements) > 0 && len(selected.Requirements) == len(selected.ExactBindings)
}

func (s *Service) resolveLocalEmbedConsumerIntent(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.TextEmbedCapabilityContract)
	return intent, err
}

func (s *Service) executeCapturedLocalEmbed(
	ctx context.Context,
	effective *localEmbedEffectiveInputs,
) (localexecution.EmbedResult, error) {
	if s == nil || effective == nil {
		return localexecution.EmbedResult{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	host, ok := s.localTextHost.load().(localexecution.EmbedExecutionHost)
	if !ok || host == nil {
		return localexecution.EmbedResult{}, localExecutionError(&localexecution.ExecutionError{
			Kind: localexecution.FailureLoad,
			Err:  fmt.Errorf("local embedding execution host is unavailable"),
		})
	}
	result, err := host.ExecuteEmbed(ctx, effective.plan, nil)
	if err != nil {
		return localexecution.EmbedResult{}, localExecutionError(err)
	}
	if effective.plan.RepresentationFamily() == capabilitydriver.EmbeddingRepresentationGemma2V1 {
		vectors, err := effective.plan.ProjectEmbeddingGemma2Vectors(result.Vectors)
		if err != nil {
			return localexecution.EmbedResult{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
		result.Vectors = vectors
		return result, nil
	}
	if len(result.Vectors) != len(effective.request.GetInputs()) {
		return localexecution.EmbedResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	dimension := 0
	for _, vector := range result.Vectors {
		if vector == nil || len(vector.GetValues()) == 0 {
			return localexecution.EmbedResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
		if dimension == 0 {
			dimension = len(vector.GetValues())
		} else if len(vector.GetValues()) != dimension {
			return localexecution.EmbedResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		}
	}
	if effective.effectiveInputIdentity.GetRecipeId() == capabilitydriver.LlamaQwen3EmbedRecipeID && !qwen3EmbeddingVectorsNormalized(result.Vectors) {
		return localexecution.EmbedResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return result, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.embedding-output-contract
func qwen3EmbeddingVectorsNormalized(vectors []*runtimev1.EmbeddingVector) bool {
	if len(vectors) == 0 {
		return false
	}
	for _, vector := range vectors {
		if vector == nil || len(vector.GetValues()) == 0 {
			return false
		}
		normSquared := 0.0
		for _, value := range vector.GetValues() {
			normSquared += value * value
		}
		if math.IsNaN(normSquared) || math.IsInf(normSquared, 0) || math.Abs(normSquared-1) > 0.01 {
			return false
		}
	}
	return true
}

func (s *Service) executeImmediateLocalEmbed(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	effective *localEmbedEffectiveInputs,
) (localexecution.EmbedResult, *runtimev1.UsageStats, string, error) {
	if s == nil || head == nil || effective == nil || effective.resolvedAssembly == nil {
		return localexecution.EmbedResult{}, nil, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	session, err := s.beginImmediateLocalExecution(
		ctx, head, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED, effective.resolvedAssembly,
	)
	if err != nil {
		return localexecution.EmbedResult{}, nil, "", err
	}
	var finalUsage *runtimev1.UsageStats
	defer func() { session.finish(finalUsage) }()

	release, acquireResult, err := s.acquireScenarioEndpoint(session.ctx, head.GetAppId(), effective.resolvedAssembly.endpointKey())
	if err != nil {
		return localexecution.EmbedResult{}, nil, "", schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(session.ctx, acquireResult)
	if s.isRuntimeStopping() {
		return localexecution.EmbedResult{}, nil, "", runtimeJobStopping()
	}
	requestCtx, cancel, err := withTimeout(session.ctx, head.GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		return localexecution.EmbedResult{}, nil, "", err
	}
	defer cancel()
	result, err := s.executeCapturedLocalEmbed(requestCtx, effective)
	if err != nil {
		return localexecution.EmbedResult{}, nil, "", err
	}
	if err := validateEmbeddingOutput(result.Vectors, len(effective.request.GetInputs()), effective.resolvedAssembly.EmbeddingDimension); err != nil {
		return localexecution.EmbedResult{}, nil, "", err
	}
	var usage *runtimev1.UsageStats
	if result.InputTokens != 0 || result.ComputeMS != 0 {
		usage = &runtimev1.UsageStats{InputTokens: result.InputTokens, ComputeMs: result.ComputeMS}
	}
	finalUsage = usage
	return result, usage, session.traceID, nil
}

func (s *Service) runCapturedLocalEmbedJob(jobCtx context.Context, job *runtimev1.ScenarioJob, validate ...func(localexecution.EmbedResult) error) (localexecution.EmbedResult, *runtimev1.UsageStats, *runtimev1.ScenarioJob, error) {
	head := job.GetHead()
	jobID := job.GetJobId()
	defer s.finishScenarioJobExecution(jobID)
	if err := s.queueImmediateScenarioJob(jobID); err != nil {
		return localexecution.EmbedResult{}, nil, job, err
	}
	captured, ok := s.scenarioJobs.resolvedAssembly(jobID)
	if !ok {
		err := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
		s.finishLocalTextScenarioJobFailure(jobCtx, jobID, err)
		return localexecution.EmbedResult{}, nil, job, err
	}
	release, acquireResult, err := s.acquireScenarioEndpoint(jobCtx, head.GetAppId(), captured.endpointKey())
	if err != nil {
		executionErr := schedulerAcquireError(err)
		s.finishLocalTextScenarioJobFailure(jobCtx, jobID, executionErr)
		return localexecution.EmbedResult{}, nil, job, executionErr
	}
	defer release()
	s.attachQueueWaitUnary(jobCtx, acquireResult)
	if err := s.startImmediateScenarioJob(jobID); err != nil {
		return localexecution.EmbedResult{}, nil, job, err
	}
	requestCtx, cancel, err := withTimeout(jobCtx, head.GetTimeoutMs(), defaultEmbedTimeout)
	if err != nil {
		s.finishLocalTextScenarioJobFailure(jobCtx, jobID, err)
		return localexecution.EmbedResult{}, nil, job, err
	}
	defer cancel()
	rehydrated, err := s.localEmbedEffectiveInputsFromResolvedAssembly(captured)
	if err != nil {
		s.finishLocalTextScenarioJobFailure(requestCtx, jobID, err)
		return localexecution.EmbedResult{}, nil, job, err
	}
	result, err := s.executeCapturedLocalEmbed(requestCtx, rehydrated)
	if err != nil {
		s.finishLocalTextScenarioJobFailure(requestCtx, jobID, err)
		return localexecution.EmbedResult{}, nil, job, err
	}
	if err := validateEmbeddingOutput(result.Vectors, len(rehydrated.request.GetInputs()), captured.EmbeddingDimension); err != nil {
		s.finishLocalTextScenarioJobFailure(requestCtx, jobID, err)
		return localexecution.EmbedResult{}, nil, job, err
	}
	for _, check := range validate {
		if err := check(result); err != nil {
			s.finishLocalTextScenarioJobFailure(requestCtx, jobID, err)
			return localexecution.EmbedResult{}, nil, job, err
		}
	}
	var usage *runtimev1.UsageStats
	if result.InputTokens != 0 || result.ComputeMS != 0 {
		usage = &runtimev1.UsageStats{InputTokens: result.InputTokens, ComputeMs: result.ComputeMS}
	}
	if err := s.completeImmediateScenarioJob(jobID, nil, usage); err != nil {
		s.finishLocalTextScenarioJobFailure(requestCtx, jobID, err)
		return localexecution.EmbedResult{}, nil, job, err
	}
	return result, usage, job, nil
}

func executeLocalTextEmbedScenario(
	ctx context.Context,
	s *Service,
	req *runtimev1.ExecuteScenarioRequest,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (*runtimev1.ExecuteScenarioResponse, error) {
	effective, err := s.captureLocalEmbedEffectiveInputs(ctx, req.GetHead(), req.GetSpec().GetTextEmbed())
	if err != nil {
		return nil, err
	}
	result, usage, traceID, err := s.executeImmediateLocalEmbed(ctx, req.GetHead(), effective)
	if err != nil {
		return nil, err
	}
	spaceID, err := localEmbeddingSpaceID(effective, result.Vectors)
	if err != nil {
		return nil, err
	}
	return &runtimev1.ExecuteScenarioResponse{
		Output: &runtimev1.ScenarioOutput{Output: &runtimev1.ScenarioOutput_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedOutput{Vectors: result.Vectors, SpaceId: spaceID},
		}},
		FinishReason:      runtimev1.FinishReason_FINISH_REASON_STOP,
		Usage:             usage,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		ModelResolved:     effective.modelResolved(),
		TraceId:           traceID,
		IgnoredExtensions: cloneIgnoredScenarioExtensions(ignored),
	}, nil
}
