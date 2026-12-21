package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/riskcontrol"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

type localTextEffectiveInputs struct {
	loadoutID              string
	displayName            string
	effectiveInputIdentity *runtimev1.LoadoutEffectiveInputIdentity
	driverIdentity         *runtimev1.CapabilityImplementationIdentity
	portableConfig         *structpb.Struct
	exactBindings          []capabilitydriver.InvocationExactBinding
	contentIDs             []string
	request                *runtimev1.TextGenerateScenarioSpec
	plan                   *capabilitydriver.TextInvocationPlan
	resolvedAssembly       *localResolvedAssembly
	cleanup                func()
}

func (input *localTextEffectiveInputs) release() {
	if input != nil && input.cleanup != nil {
		input.cleanup()
	}
}

func (input *localTextEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	if input.displayName != "" {
		return input.displayName
	}
	return input.loadoutID
}

func (s *Service) captureLocalTextRoutingIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead) (context.Context, bool, error) {
	capturedCtx, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.LlamaCapabilityContract)
	if err != nil {
		return ctx, false, err
	}
	return capturedCtx, intent.IsLocal(), nil
}

func (s *Service) captureLocalTextEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextGenerateScenarioSpec,
	stream bool,
) (*localTextEffectiveInputs, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveLocalTextConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsLocal() || intent.CapabilityContract != capabilitydriver.LlamaCapabilityContract {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
	}
	selected, err := s.resolveReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	if !validSelectedTextExecution(selected) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	if err := requireSelectedFeatures(intent.RequiredFeatures, selected.ConfiguredFeatures); err != nil {
		return nil, err
	}

	identity := capabilitydriver.IdentityFromProto(selected.DriverIdentity)
	driver, reason := s.capabilityDrivers.Resolve(capabilitydriver.LlamaCapabilityContract, identity)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	textDriver, ok := driver.(capabilitydriver.TextInvocationDriver)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}

	normalized, err := normalizeLocalTextRequest(spec, intent.Defaults)
	if err != nil {
		return nil, err
	}
	if err := s.checkTextInputRiskForScope(riskcontrol.ScopeLocal, normalized); err != nil {
		return nil, err
	}
	if budgetDriver, ok := driver.(capabilitydriver.OwnedMediaRequestBudgetDriver); ok {
		if maxBytes := budgetDriver.OwnedMediaMaxRequestBytes(selected.RecipeID); maxBytes > 0 {
			// Reserve encoded body space before opening any owned artifact. The
			// bounded transcript plus per-part native envelope is conservative; the
			// Driver also checks the complete serialized request before dispatch.
			overhead, err := protojson.Marshal(normalized)
			if err != nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
			}
			envelope := int64(len(overhead))
			for _, message := range normalized.GetInput() {
				envelope += int64(len(message.GetParts())) * 256
			}
			budget, err := textbehavior.NewOwnedMediaInputBudget(maxBytes, envelope)
			if err != nil {
				return nil, err
			}
			ctx = textbehavior.WithOwnedMediaInputBudget(ctx, budget)
		}
	}
	resolved, err := s.resolveSelectedLocalTextGenerateScenario(ctx, head, normalized)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*localTextEffectiveInputs, error) {
		resolved.release()
		return nil, err
	}
	if err := requireSelectedRequestFeatures(resolved.spec, selected.ImplementationSupportedFeatures, selected.ConfiguredFeatures); err != nil {
		return fail(err)
	}

	exactBindings := projectInvocationExactBindings(selected.ExactBindings)
	contentIDs := make([]string, 0, len(selected.ExactBindings))
	for _, binding := range selected.ExactBindings {
		contentIDs = append(contentIDs, binding.VerifiedContentID+"/"+binding.EntrySHA256)
	}
	sort.Strings(contentIDs)
	portable, _ := proto.Clone(selected.PortableConfig).(*structpb.Struct)
	request, _ := proto.Clone(resolved.spec).(*runtimev1.TextGenerateScenarioSpec)
	behaviorMatch := projectLocalTextBehaviorAdapterMatchFacts(selected)
	// A Runtime-owned output budget becomes the output limit only where this
	// exact target accepts one; a caller max_tokens stays the hard limit.
	request = textbehavior.ApplyInternalOutputBudget(ctx, request, capabilitydriver.LlamaStructuredOutputRequestSerializer, stream)
	plan, err := textDriver.PlanTextInvocation(capabilitydriver.TextInvocationInput{
		PortableConfig:           portable,
		ModelContextWindowTokens: selected.ModelContextWindowTokens,
		ExactBindings:            append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...),
		ExactDependencySources:   invocationExactDependencySources(selected.ExactDependencySources),
		BehaviorMatch:            behaviorMatch,
		Request:                  request,
		Stream:                   stream,
	})
	if err != nil {
		return fail(localTextInvocationError(err))
	}
	if plan == nil || plan.ProcessKey() == "" {
		return fail(grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE))
	}
	resolvedAssembly, err := localResolvedAssemblyForText(selected, request, plan)
	if err != nil {
		return fail(grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local text ResolvedAssembly capture failed"}))
	}
	effectiveInputIdentity, err := projectResolvedAssemblyEffectiveInputIdentity(resolvedAssembly)
	if err != nil {
		return fail(grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "local text ResolvedAssembly attribution failed"}))
	}
	implementation, _ := proto.Clone(selected.DriverIdentity).(*runtimev1.CapabilityImplementationIdentity)
	return &localTextEffectiveInputs{
		loadoutID:              strings.TrimSpace(selected.LoadoutID),
		displayName:            strings.TrimSpace(selected.DisplayName),
		effectiveInputIdentity: effectiveInputIdentity,
		driverIdentity:         implementation,
		portableConfig:         portable,
		exactBindings:          append([]capabilitydriver.InvocationExactBinding(nil), exactBindings...),
		contentIDs:             append([]string(nil), contentIDs...),
		request:                request,
		plan:                   plan,
		resolvedAssembly:       resolvedAssembly,
		cleanup:                resolved.release,
	}, nil
}

func (s *Service) resolveSelectedLocalTextContextMetadata(ctx context.Context) (publicChatTextContextMetadataResolution, error) {
	if s == nil || s.capabilityDrivers == nil {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_SELECTION_NOT_FOUND)
	}
	selected, ok := localexecution.SelectedLocalExecutionFromContext(ctx, capabilitydriver.LlamaCapabilityContract)
	if !ok {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if !validSelectedTextExecution(selected) {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	driver, reason := s.capabilityDrivers.Resolve(
		capabilitydriver.LlamaCapabilityContract,
		capabilitydriver.IdentityFromProto(selected.DriverIdentity),
	)
	textDriver, ok := driver.(capabilitydriver.TextInvocationDriver)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !ok {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	contextWindow, err := textDriver.TextContextWindow(selected.PortableConfig, selected.ModelContextWindowTokens)
	if err != nil || contextWindow == 0 {
		return publicChatTextContextMetadataResolution{}, localTextInvocationError(err)
	}
	hash := sha256.New()
	contentIDs := make([]string, 0, len(selected.ExactBindings))
	for _, binding := range selected.ExactBindings {
		contentIDs = append(contentIDs, binding.VerifiedContentID+"/"+binding.EntrySHA256)
	}
	sort.Strings(contentIDs)
	for _, contentID := range contentIDs {
		_, _ = hash.Write([]byte(contentID))
		_, _ = hash.Write([]byte{0})
	}
	return publicChatTextContextMetadataResolution{
		contextWindow:  contextWindow,
		catalogVersion: "machine-loadout/v1",
		modelRevision:  hex.EncodeToString(hash.Sum(nil)),
		provider:       "local",
		release:        func() {},
	}, nil
}

func validSelectedTextExecution(selected *localexecution.SelectedLocalExecution) bool {
	return selected != nil && selected.Configured &&
		strings.TrimSpace(selected.LoadoutID) != "" &&
		selected.CapabilityContract == capabilitydriver.LlamaCapabilityContract &&
		selected.DriverIdentity != nil &&
		selectedLocalExecutionBindingsComplete(selected)
}

func selectedLocalExecutionBindingsComplete(selected *localexecution.SelectedLocalExecution) bool {
	if selected == nil || len(selected.Requirements) == 0 {
		return false
	}
	requirements := make(map[string]runtimev1.LocalCapabilityRequirementPresence, len(selected.Requirements))
	for _, requirement := range selected.Requirements {
		if requirement == nil || strings.TrimSpace(requirement.GetRequirementId()) == "" {
			return false
		}
		id := strings.TrimSpace(requirement.GetRequirementId())
		if _, duplicate := requirements[id]; duplicate {
			return false
		}
		presence := requirement.GetPresence()
		if presence == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_UNSPECIFIED {
			presence = runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED
		}
		requirements[id] = presence
	}
	bound := make(map[string]struct{}, len(selected.ExactBindings))
	for _, binding := range selected.ExactBindings {
		id := strings.TrimSpace(binding.RequirementID)
		if _, exists := requirements[id]; !exists {
			return false
		}
		if _, duplicate := bound[id]; duplicate {
			return false
		}
		bound[id] = struct{}{}
	}
	for id, presence := range requirements {
		if presence == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
			if _, exists := bound[id]; !exists {
				return false
			}
		}
	}
	return true
}

func (s *Service) resolveLocalTextConsumerIntent(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.LlamaCapabilityContract)
	return intent, err
}

func scenarioAppAIConfigCaller(ctx context.Context, head *runtimev1.ScenarioRequestHead) (appAIConfigCaller, error) {
	if head == nil {
		return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
	}
	if caller, err := authenticatedAppAIConfigCaller(ctx); err == nil {
		if caller.appID != strings.TrimSpace(head.GetAppId()) {
			return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
		}
		return caller, nil
	}
	identity := authn.IdentityFromContext(ctx)
	appID := incomingAppID(ctx)
	if identity == nil || strings.TrimSpace(identity.SubjectUserID) == "" || appID == "" || appID != strings.TrimSpace(head.GetAppId()) {
		return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
	}
	caller, ok := exactAppAIConfigCaller(strings.TrimSpace(identity.SubjectUserID), appID)
	if !ok {
		return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
	}
	return caller, nil
}

func requireSelectedFeatures(required []string, supported []string) error {
	available := make(map[string]struct{}, len(supported))
	for _, feature := range supported {
		available[strings.TrimSpace(feature)] = struct{}{}
	}
	for _, feature := range required {
		if _, ok := available[strings.TrimSpace(feature)]; !ok {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
		}
	}
	return nil
}

func requireSelectedRequestFeatures(spec *runtimev1.TextGenerateScenarioSpec, implementationSupported []string, configured []string) error {
	required := localTextRequestFeatures(spec)
	if err := requireSelectedFeatures(required, implementationSupported); err != nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	}
	if err := requireSelectedFeatures(required, configured); err != nil {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_ASSET_SLOT_MISSING)
	}
	return nil
}

func localTextRequestFeatures(spec *runtimev1.TextGenerateScenarioSpec) []string {
	required := make([]string, 0, 1)
	if spec == nil {
		return nil
	}
	for _, message := range spec.GetInput() {
		for _, part := range message.GetParts() {
			switch part.GetType() {
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL:
				required = append(required, "input.image")
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL:
				required = append(required, "input.audio")
			case runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL:
				required = append(required, "input.video")
			}
		}
	}
	return normalizeLocalFeatureSet(required)
}

func normalizeLocalTextRequest(
	spec *runtimev1.TextGenerateScenarioSpec,
	defaults *structpb.Struct,
) (*runtimev1.TextGenerateScenarioSpec, error) {
	cloned, _ := proto.Clone(spec).(*runtimev1.TextGenerateScenarioSpec)
	if cloned == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if defaults == nil || len(defaults.GetFields()) == 0 {
		return cloned, nil
	}
	if err := applyTextReasoningDefault(cloned, defaults); err != nil {
		return nil, err
	}
	for key, value := range defaults.GetFields() {
		switch key {
		case "reasoning":
			continue
		case "temperature":
			if cloned.Temperature == nil {
				number, ok := finiteDefaultNumber(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.Temperature = proto.Float32(float32(number))
			}
		case "topP", "top_p":
			if cloned.TopP == nil {
				number, ok := finiteDefaultNumber(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.TopP = proto.Float32(float32(number))
			}
		case "maxTokens", "max_tokens":
			if cloned.MaxTokens == nil {
				number, ok := integerDefault(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.MaxTokens = proto.Int32(int32(number))
			}
		case "topK", "top_k":
			if cloned.TopK == nil {
				number, ok := integerDefault(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.TopK = proto.Int32(int32(number))
			}
		case "presencePenalty", "presence_penalty":
			if cloned.PresencePenalty == nil {
				number, ok := finiteDefaultNumber(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.PresencePenalty = proto.Float32(float32(number))
			}
		case "frequencyPenalty", "frequency_penalty":
			if cloned.FrequencyPenalty == nil {
				number, ok := finiteDefaultNumber(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.FrequencyPenalty = proto.Float32(float32(number))
			}
		case "seed":
			if cloned.Seed == nil {
				number, ok := integerDefault(value)
				if !ok {
					return nil, invalidAppAIConfigError()
				}
				cloned.Seed = proto.Int64(number)
			}
		case "stop":
			if len(cloned.GetStop()) == 0 {
				list := value.GetListValue()
				if list == nil {
					return nil, invalidAppAIConfigError()
				}
				for _, item := range list.GetValues() {
					text := item.GetStringValue()
					if item.GetKind() == nil || strings.TrimSpace(text) == "" {
						return nil, invalidAppAIConfigError()
					}
					cloned.Stop = append(cloned.Stop, text)
				}
			}
		default:
			return nil, invalidAppAIConfigError()
		}
	}
	return cloned, nil
}

func finiteDefaultNumber(value *structpb.Value) (float64, bool) {
	if value == nil {
		return 0, false
	}
	if _, ok := value.GetKind().(*structpb.Value_NumberValue); !ok {
		return 0, false
	}
	number := value.GetNumberValue()
	return number, !math.IsNaN(number) && !math.IsInf(number, 0)
}

func integerDefault(value *structpb.Value) (int64, bool) {
	number, ok := finiteDefaultNumber(value)
	if !ok || math.Trunc(number) != number || number < math.MinInt32 || number > math.MaxInt32 {
		return 0, false
	}
	return int64(number), true
}

func localTextInvocationError(err error) error {
	if _, typed := grpcerr.ExtractReasonCode(err); typed {
		return err
	}
	var invocationErr *capabilitydriver.InvocationError
	if !errors.As(err, &invocationErr) {
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	}
	switch invocationErr.Kind {
	case capabilitydriver.InvocationFailureInvalidRequest:
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
	case capabilitydriver.InvocationFailureUnsupported:
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED, err, grpcerr.ReasonOptions{})
	case capabilitydriver.InvocationFailureUnsupportedEmbeddingPurpose:
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, err, grpcerr.ReasonOptions{})
	case capabilitydriver.InvocationFailureTextBehaviorUnsupported:
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, err, grpcerr.ReasonOptions{})
	case capabilitydriver.InvocationFailureInvalidBinding:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED, err, grpcerr.ReasonOptions{})
	default:
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, err, grpcerr.ReasonOptions{})
	}
}

func localTextExecutionError(err error) error {
	return localExecutionError(err)
}

func localExecutionError(err error) error {
	if err == nil {
		return nil
	}
	kind := localexecution.FailureKindOf(err)
	options := grpcerr.ReasonOptions{Metadata: map[string]string{"execution_phase": string(kind)}}
	retryable := false
	if reason, ok := grpcerr.ExtractReasonCode(err); ok && reason == runtimev1.ReasonCode_AI_REASONING_CONTINUITY_INVALID {
		options.ActionHint = "replace_reasoning_continuity_carrier"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, reason, err, options)
	}
	switch kind {
	case localexecution.FailureInputInvalid:
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, options)
	case localexecution.FailureMediaOptionUnsupported:
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, err, options)
	case localexecution.FailureTimeout:
		options.ActionHint = "request_timed_out"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT, err, options)
	case localexecution.FailureCanceled:
		options.ActionHint = "request_canceled"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.Canceled, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CANCELED, err, options)
	case localexecution.FailureContentMismatch:
		options.ActionHint = "reverify_or_rebind_local_model_content"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CONTENT_MISMATCH, err, options)
	case localexecution.FailureLoad:
		options.ActionHint = "inspect_local_configuration_and_host_resources"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_LOAD_FAILED, err, options)
	case localexecution.FailureProcessCrash:
		retryable = true
		options.ActionHint = "retry_after_local_execution_host_restart"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_PROCESS_CRASHED, err, options)
	case localexecution.FailureOutOfMemory:
		options.ActionHint = "reduce_local_execution_memory_requirement"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_OUT_OF_MEMORY, err, options)
	case localexecution.FailureInputLimit:
		options.ActionHint = "shorten_input_or_choose_a_larger_context"
		options.Retryable = &retryable
		// The Host's token counts tell the caller how much to shorten.
		var executionErr *localexecution.ExecutionError
		if errors.As(err, &executionErr) && executionErr.Err != nil {
			options.Message = executionErr.Err.Error()
		}
		return grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED, err, options)
	case localexecution.FailureTextOutputIncomplete:
		options.ActionHint = "increase_text_output_or_reasoning_budget"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AI_TEXT_OUTPUT_INCOMPLETE, err, options)
	case localexecution.FailureToolCallInvalid:
		return aidiagnostic.Wrap(
			codes.Internal,
			runtimev1.ReasonCode_AI_TOOL_CALL_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.WireDecode,
				Dialect: capabilitydriver.LlamaOpenAIChatWireDialect,
				Field:   "tools",
			},
			"local model tool call wire output could not be decoded",
			err,
		).WithActionHint("inspect_model_tool_adapter_output")
	case localexecution.FailureTextOutputInvalid:
		return aidiagnostic.Wrap(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.WireDecode,
				Dialect: capabilitydriver.LlamaOpenAIChatWireDialect,
				Field:   "response_format",
			},
			"local model text wire output could not be decoded",
			err,
		).WithActionHint("inspect_model_text_adapter_output")
	default:
		retryable = true
		options.ActionHint = "retry_or_adjust_request"
		options.Retryable = &retryable
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_LOCAL_EXECUTION_INFERENCE_FAILED, err, options)
	}
}

func (s *Service) executeCapturedLocalText(
	ctx context.Context,
	effective *localTextEffectiveInputs,
	progress localexecution.TextProgressFunc,
) (localexecution.TextResult, error) {
	if s == nil || s.localTextHost.load() == nil {
		return localexecution.TextResult{}, localTextExecutionError(&localexecution.ExecutionError{
			Kind: localexecution.FailureLoad,
			Err:  fmt.Errorf("local text execution host is unavailable"),
		})
	}
	result, err := s.localTextHost.load().ExecuteText(ctx, effective.plan, progress)
	if err != nil {
		return localexecution.TextResult{TokenUsage: result.TokenUsage, ComputeMS: result.ComputeMS}, localTextExecutionError(err)
	}
	if result.FinishReason == runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
		result.FinishReason = runtimev1.FinishReason_FINISH_REASON_STOP
	}
	return result, nil
}
