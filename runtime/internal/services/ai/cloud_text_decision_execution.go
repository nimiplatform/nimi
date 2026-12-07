package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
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

const typeSafeMaxChoiceOptions = 255

type cloudDecideResult struct {
	Result *runtimev1.TextDecisionResult
	Usage  *runtimev1.UsageStats
}

type cloudDecideQuestionLayout struct {
	id         string
	boolean    bool
	candidates []string
}

// cloudDecideEffectiveInputs is the immutable, credential-free Cloud
// text.decide composition captured before the immediate Job is published.
type cloudDecideEffectiveInputs struct {
	implementation    *runtimev1.CapabilityImplementationIdentity
	cloudTarget       *runtimev1.CloudModelTarget
	provider          string
	providerModelID   string
	wireDialect       string
	providerBindingID string
	quirks            *nimillm.DialectQuirks
	connector         connector.ConnectorRecord
	defaults          *structpb.Struct
	request           *runtimev1.TextDecideScenarioSpec
	wireBody          []byte
	questions         []cloudDecideQuestionLayout
	traceID           string
	appID             string
	accountID         string
	resolvedAssembly  *cloudResolvedAssembly
}

func (input *cloudDecideEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	return input.providerModelID
}

func (input *cloudDecideEffectiveInputs) dispatchAudit() remoteexecution.DecideDispatchAudit {
	if input == nil {
		return remoteexecution.DecideDispatchAudit{}
	}
	return remoteexecution.DecideDispatchAudit{
		AppID:              input.appID,
		AccountID:          input.accountID,
		TraceID:            input.traceID,
		CapabilityContract: aicapabilities.TextDecide,
		ImplementationID:   input.implementation.GetImplementationId(),
		DriverID:           input.implementation.GetDriverId(),
		DriverDialect:      input.implementation.GetDriverDialect(),
		ConnectorID:        input.connector.ConnectorID,
		Provider:           input.provider,
		ProviderModelID:    input.providerModelID,
		WireDialect:        input.wireDialect,
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.typesafe-cloud-decision
// executeCloudTextDecision captures and runs one immediate Cloud text.decide
// execution through the exact committed Connector and provider-model target.
// It never retries through another provider, model, or route.
func (s *Service) executeCloudTextDecision(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextDecideScenarioSpec,
	ignored []*runtimev1.IgnoredScenarioExtension,
) (textDecisionExecution, error) {
	effective, err := s.captureCloudDecideEffectiveInputs(ctx, head, spec)
	if err != nil {
		return textDecisionExecution{}, err
	}
	session, err := s.beginImmediateCloudExecution(
		ctx, head, runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE, effective.resolvedAssembly,
	)
	if err != nil {
		return textDecisionExecution{}, err
	}
	var finalUsage *runtimev1.UsageStats
	defer func() { session.finish(finalUsage) }()

	release, acquireResult, err := s.scheduler.Acquire(session.ctx, head.GetAppId())
	if err != nil {
		return textDecisionExecution{}, schedulerAcquireError(err)
	}
	defer release()
	s.attachQueueWaitUnary(session.ctx, acquireResult)
	if s.isRuntimeStopping() {
		return textDecisionExecution{}, runtimeJobStopping()
	}
	effective.connector = session.connector
	requestCtx, cancel, err := withTimeout(session.ctx, head.GetTimeoutMs(), defaultDecideTimeout)
	if err != nil {
		return textDecisionExecution{}, err
	}
	defer cancel()
	result, err := s.executeCapturedCloudDecide(requestCtx, effective)
	finalUsage = result.Usage
	if err != nil {
		s.logCloudDecideTransportFailure(requestCtx, session.opID, err)
		return textDecisionExecution{}, err
	}
	if err := validateTextDecisionResult(effective.request, result.Result); err != nil {
		return textDecisionExecution{}, err
	}
	if ctxErr := requestCtx.Err(); ctxErr != nil {
		if scenarioDeadlineElapsed(requestCtx) {
			ctxErr = context.DeadlineExceeded
		}
		return textDecisionExecution{}, normalizeCloudDecideError(ctxErr)
	}
	return textDecisionExecution{
		result:        result.Result,
		usage:         result.Usage,
		traceID:       session.traceID,
		route:         runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		modelResolved: effective.modelResolved(),
	}, nil
}

// captureCloudDecideEffectiveInputs fixes the exact Connector, dialect target,
// mapped provider request and secret-free ResolvedAssembly before scheduling.
// Missing credentials, Connectors or targets fail here, before any dispatch.
func (s *Service) captureCloudDecideEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	spec *runtimev1.TextDecideScenarioSpec,
) (*cloudDecideEffectiveInputs, error) {
	if s == nil || head == nil || spec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveCloudDecideConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsAIConfigCloud() || intent.CapabilityContract != aicapabilities.TextDecide {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	accountID := scenarioTargetSubjectUserID(ctx, head)
	resolution, err := connector.ResolveAccountCloudTarget(s.connStore, s.speechCatalog, accountID, aicapabilities.TextDecide, intent.ConnectorRef, intent.CloudModelTarget)
	if err != nil {
		return nil, err
	}
	connectorRecord := resolution.Record
	provider := strings.TrimSpace(resolution.Target.GetProvider())
	modelID := strings.TrimSpace(resolution.Target.GetModelId())
	wireDialect := strings.TrimSpace(resolution.Target.GetWireDialect())
	providerBindingID := resolvedCloudProviderBindingID(resolution)
	if !connector.IsCloudDialect(aicapabilities.TextDecide, wireDialect) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	implementation := cloudImplementationIdentityForTarget(provider, aicapabilities.TextDecide)
	cloudTarget, _ := proto.Clone(resolution.Target).(*runtimev1.CloudModelTarget)
	capturedSpec, _ := proto.Clone(spec).(*runtimev1.TextDecideScenarioSpec)
	wireBody, questions, err := buildSystemOneDecidePayload(modelID, capturedSpec, intent.Defaults)
	if err != nil {
		return nil, err
	}
	defaults, _ := proto.Clone(intent.Defaults).(*structpb.Struct)
	appID := strings.TrimSpace(head.GetAppId())
	effective := &cloudDecideEffectiveInputs{
		implementation:    implementation,
		cloudTarget:       cloudTarget,
		provider:          provider,
		providerModelID:   modelID,
		wireDialect:       wireDialect,
		providerBindingID: providerBindingID,
		connector:         connectorRecord,
		defaults:          defaults,
		request:           capturedSpec,
		wireBody:          wireBody,
		questions:         questions,
		traceID:           ulid.Make().String(),
		appID:             appID,
		accountID:         accountID,
	}
	effective.resolvedAssembly, err = newCloudResolvedAssembly(
		cloudResolvedRequestDecide, aicapabilities.TextDecide, implementation, cloudTarget,
		connectorRecord, defaults, capturedSpec, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, cloudMediaStreamNone,
		effective.traceID, effective.appID, effective.accountID, nil,
	)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "Cloud ResolvedAssembly capture failed"})
	}
	effective.resolvedAssembly.VerificationState = resolution.VerificationState
	effective.resolvedAssembly.ContextWindowTokens = resolvedCloudContextWindowTokens(resolution)
	effective.quirks = effective.resolvedAssembly.Quirks.Clone()
	if err := s.auditCloudDecideCapture(effective); err != nil {
		return nil, err
	}
	return effective, nil
}

func (s *Service) resolveCloudDecideConsumerIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, aicapabilities.TextDecide)
	return intent, err
}

// cloudDecideEffectiveInputsFromResolvedAssembly rebuilds the execution
// inputs only from the durable Job capture, never from current configuration.
func (s *Service) cloudDecideEffectiveInputsFromResolvedAssembly(assembly *cloudResolvedAssembly) (*cloudDecideEffectiveInputs, error) {
	if s == nil || assembly == nil || assembly.RequestKind != cloudResolvedRequestDecide {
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
	request := &runtimev1.TextDecideScenarioSpec{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(assembly.Request, request); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	provider := strings.TrimSpace(cloudTarget.GetProvider())
	modelID := strings.TrimSpace(cloudTarget.GetModelId())
	wireDialect := strings.TrimSpace(cloudTarget.GetWireDialect())
	if !connector.IsCloudDialect(aicapabilities.TextDecide, wireDialect) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	wireBody, questions, err := buildSystemOneDecidePayload(modelID, request, defaults)
	if err != nil {
		return nil, err
	}
	clonedAssembly, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
	}
	providerBindingID := strings.TrimSpace(cloudTarget.GetProviderBindingId())
	return &cloudDecideEffectiveInputs{
		implementation:    implementation,
		cloudTarget:       cloudTarget,
		provider:          provider,
		providerModelID:   modelID,
		wireDialect:       wireDialect,
		providerBindingID: providerBindingID,
		quirks:            clonedAssembly.Quirks.Clone(),
		connector:         connectorRecordWithCredentialCustody(cloneConnectorRecord(assembly.Connector), assembly.CredentialCustodyRef),
		defaults:          defaults,
		request:           request,
		wireBody:          wireBody,
		questions:         questions,
		traceID:           assembly.TraceID,
		appID:             assembly.AppID,
		accountID:         assembly.AccountID,
		resolvedAssembly:  clonedAssembly,
	}, nil
}

func (s *Service) executeCapturedCloudDecide(ctx context.Context, effective *cloudDecideEffectiveInputs) (cloudDecideResult, error) {
	if s == nil || effective == nil || s.remoteDecideHost == nil {
		return cloudDecideResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if _, isProviderHost := s.remoteDecideHost.(*remoteexecution.ProviderDecideHost); !isProviderHost {
		remoteexecution.NotifyImmediateDispatch(ctx)
	}
	dialectTarget := remoteexecution.CloudDialectTarget{
		ProviderID: effective.provider,
		ModelID:    effective.providerModelID,
		Dialect:    effective.wireDialect,
		BindingID:  effective.providerBindingID,
		Capability: aicapabilities.TextDecide,
		Quirks:     effective.quirks.Clone(),
	}
	resp, err := s.remoteDecideHost.ExecuteDecide(ctx, effective.connector, dialectTarget, &nimillm.DecideRequest{
		RawPayload: append(json.RawMessage(nil), effective.wireBody...),
	}, effective.dispatchAudit())
	if err != nil {
		return cloudDecideResult{}, normalizeCloudDecideError(err)
	}
	if resp == nil {
		return cloudDecideResult{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return parseSystemOneDecideResponse(effective.questions, resp.RawBody, resp.Usage)
}

func normalizeCloudDecideError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
	}
	if errors.Is(err, context.Canceled) {
		return grpcerr.WithReasonCode(codes.Canceled, runtimev1.ReasonCode_ACTION_EXECUTED)
	}
	if _, ok := grpcerr.ExtractReasonCode(err); ok {
		return err
	}
	return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
}

// logCloudDecideTransportFailure records how a live call's provider request
// failed before the provider returned any status, so a later occurrence can be
// told apart. Only the failure class is kept, never addresses, URLs, or
// provider text.
func (s *Service) logCloudDecideTransportFailure(ctx context.Context, jobID string, err error) {
	if s.logger == nil || ctx.Err() != nil {
		return
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE {
		return
	}
	if diag, ok := aidiagnostic.Extract(err); ok && diag.UpstreamStatus != nil {
		return
	}
	if metadata, ok := grpcerr.ExtractReasonMetadata(err); ok && metadata["provider_http_status"] != "" {
		return
	}
	s.logger.Warn("cloud decision request failed before a provider status", "job_id", jobID, "failure_class", nimillm.ProviderRequestFailureClass(err))
}

func (s *Service) auditCloudDecideCapture(effective *cloudDecideEffectiveInputs) error {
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
		"capability_contract":   aicapabilities.TextDecide,
		"implementation_id":     effective.implementation.GetImplementationId(),
		"driver_id":             effective.implementation.GetDriverId(),
		"driver_dialect":        effective.implementation.GetDriverDialect(),
		"wire_dialect":          effective.wireDialect,
		"provider_model_target": target,
		"connector_id":          effective.connector.ConnectorID,
		"defaults":              defaults,
		"request_sha256":        "sha256:" + hex.EncodeToString(digest[:]),
		"request_size_bytes":    len(raw),
		"question_count":        len(effective.request.GetQuestions()),
		"remote_execution_host": remoteexecution.ProviderHTTPDecideHostID,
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
		Operation:     "cloud.decide.composition.capture",
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       effective.traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write cloud decision composition audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}

func buildSystemOneDecidePayload(modelID string, spec *runtimev1.TextDecideScenarioSpec, defaults *structpb.Struct) ([]byte, []cloudDecideQuestionLayout, error) {
	if defaults != nil && len(defaults.GetFields()) > 0 {
		return nil, nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, grpcerr.ReasonOptions{
			Message: fmt.Sprintf("%s defaults are unsupported", aicapabilities.TextDecide),
		})
	}
	if spec == nil || len(spec.GetQuestions()) == 0 {
		return nil, nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
			Message: fmt.Sprintf("%s questions are required", aicapabilities.TextDecide),
		})
	}
	var body bytes.Buffer
	body.WriteString(`{"state":`)
	if err := writeSystemOneContent(&body, spec.GetState(), true); err != nil {
		return nil, nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, fmt.Errorf("decision state: %w", err), grpcerr.ReasonOptions{})
	}
	body.WriteString(`,"model":`)
	if err := writeSystemOneString(&body, modelID); err != nil {
		return nil, nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, fmt.Errorf("decision model: %w", err), grpcerr.ReasonOptions{})
	}
	body.WriteString(`,"questions":{`)
	layouts := make([]cloudDecideQuestionLayout, 0, len(spec.GetQuestions()))
	questionIDs := make(map[string]struct{}, len(spec.GetQuestions()))
	for index, question := range spec.GetQuestions() {
		id := question.GetId()
		if !validSystemOneKey(id) {
			return nil, nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
				Message: fmt.Sprintf("decision question %d has an invalid id", index),
			})
		}
		if _, duplicate := questionIDs[id]; duplicate {
			return nil, nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
				Message: "decision question id is duplicated",
			})
		}
		questionIDs[id] = struct{}{}
		if index > 0 {
			body.WriteByte(',')
		}
		if err := writeSystemOneString(&body, id); err != nil {
			return nil, nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
		body.WriteByte(':')
		layout, err := writeSystemOneQuestion(&body, question)
		if err != nil {
			return nil, nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, fmt.Errorf("decision question %d: %w", index, err), grpcerr.ReasonOptions{})
		}
		layout.id = id
		layouts = append(layouts, layout)
	}
	body.WriteString(`}}`)
	if !json.Valid(body.Bytes()) {
		return nil, nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
			Message: "decision request body is not valid JSON",
		})
	}
	return append([]byte(nil), body.Bytes()...), layouts, nil
}

func writeSystemOneQuestion(body *bytes.Buffer, question *runtimev1.TextDecisionQuestion) (cloudDecideQuestionLayout, error) {
	switch kind := question.GetKind().(type) {
	case *runtimev1.TextDecisionQuestion_Choice:
		candidates := kind.Choice.GetCandidates()
		if len(candidates) < 2 || len(candidates) > typeSafeMaxChoiceOptions {
			return cloudDecideQuestionLayout{}, fmt.Errorf("choice requires 2 to %d candidates", typeSafeMaxChoiceOptions)
		}
		body.WriteString(`{"type":"choice","instructions":`)
		if err := writeSystemOneContent(body, question.GetInstructions(), true); err != nil {
			return cloudDecideQuestionLayout{}, fmt.Errorf("instructions: %w", err)
		}
		body.WriteString(`,"criteria":{`)
		ids := make([]string, 0, len(candidates))
		seen := make(map[string]struct{}, len(candidates))
		for position, candidate := range candidates {
			id := candidate.GetId()
			if !validSystemOneKey(id) {
				return cloudDecideQuestionLayout{}, fmt.Errorf("candidate %d has an invalid id", position)
			}
			if _, duplicate := seen[id]; duplicate {
				return cloudDecideQuestionLayout{}, fmt.Errorf("candidate id is duplicated")
			}
			seen[id] = struct{}{}
			if position > 0 {
				body.WriteByte(',')
			}
			if err := writeSystemOneString(body, id); err != nil {
				return cloudDecideQuestionLayout{}, fmt.Errorf("candidate id: %w", err)
			}
			body.WriteByte(':')
			if err := writeSystemOneContent(body, candidate.GetDescription(), false); err != nil {
				return cloudDecideQuestionLayout{}, fmt.Errorf("candidate description: %w", err)
			}
			ids = append(ids, id)
		}
		body.WriteString(`}}`)
		return cloudDecideQuestionLayout{candidates: ids}, nil
	case *runtimev1.TextDecisionQuestion_Boolean:
		if kind.Boolean == nil {
			return cloudDecideQuestionLayout{}, fmt.Errorf("boolean question is empty")
		}
		body.WriteString(`{"type":"noul","instructions":`)
		if err := writeSystemOneContent(body, question.GetInstructions(), true); err != nil {
			return cloudDecideQuestionLayout{}, fmt.Errorf("instructions: %w", err)
		}
		trueCriterion, falseCriterion := kind.Boolean.GetTrueCriterion(), kind.Boolean.GetFalseCriterion()
		hasTrue, hasFalse := systemOneContentPresent(trueCriterion), systemOneContentPresent(falseCriterion)
		if hasTrue || hasFalse {
			body.WriteString(`,"criteria":{`)
			if hasTrue {
				body.WriteString(`"true":`)
				if err := writeSystemOneContent(body, trueCriterion, true); err != nil {
					return cloudDecideQuestionLayout{}, fmt.Errorf("true criterion: %w", err)
				}
			}
			if hasFalse {
				if hasTrue {
					body.WriteByte(',')
				}
				body.WriteString(`"false":`)
				if err := writeSystemOneContent(body, falseCriterion, true); err != nil {
					return cloudDecideQuestionLayout{}, fmt.Errorf("false criterion: %w", err)
				}
			}
			body.WriteByte('}')
		}
		body.WriteByte('}')
		return cloudDecideQuestionLayout{boolean: true}, nil
	default:
		return cloudDecideQuestionLayout{}, fmt.Errorf("question kind is required")
	}
}

func systemOneContentPresent(content *runtimev1.TextDecisionContent) bool {
	return content != nil && content.GetValue() != nil
}

func writeSystemOneContent(body *bytes.Buffer, content *runtimev1.TextDecisionContent, required bool) error {
	if !systemOneContentPresent(content) {
		if required {
			return fmt.Errorf("content is required")
		}
		body.WriteString("null")
		return nil
	}
	switch value := content.GetValue().(type) {
	case *runtimev1.TextDecisionContent_Text:
		if value.Text == "" || !utf8.ValidString(value.Text) {
			return fmt.Errorf("text content is invalid")
		}
		return writeSystemOneString(body, value.Text)
	case *runtimev1.TextDecisionContent_Json:
		raw := []byte(value.Json)
		if !utf8.Valid(raw) || !json.Valid(raw) || !systemOneJSONContainer(raw) {
			return fmt.Errorf("JSON content must be one object or array")
		}
		body.Write(raw)
		return nil
	default:
		return fmt.Errorf("content kind is unsupported")
	}
}

func systemOneJSONContainer(raw []byte) bool {
	trimmed := bytes.TrimLeft(raw, " \t\r\n")
	return len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[')
}

func validSystemOneKey(value string) bool {
	return value != "" && utf8.ValidString(value)
}

func writeSystemOneString(body *bytes.Buffer, value string) error {
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return err
	}
	body.Write(bytes.TrimSuffix(encoded.Bytes(), []byte("\n")))
	return nil
}

func parseSystemOneDecideResponse(questions []cloudDecideQuestionLayout, body []byte, dialectUsage *runtimev1.UsageStats) (cloudDecideResult, error) {
	invalid := func(format string, args ...any) (cloudDecideResult, error) {
		return cloudDecideResult{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, fmt.Errorf(format, args...), grpcerr.ReasonOptions{
			Message: "provider decision output is invalid",
		})
	}
	if len(questions) == 0 {
		return invalid("decision response has no submitted question layout")
	}
	top, err := strictSystemOneJSONObjectMembers(body)
	if err != nil {
		return invalid("decision response is not one JSON object: %v", err)
	}
	answers, err := strictSystemOneJSONObjectMembers(top["answers"])
	if err != nil {
		return invalid("decision response answers are invalid: %v", err)
	}
	if len(answers) != len(questions) {
		return invalid("decision response answers %d questions, want %d", len(answers), len(questions))
	}
	result := &runtimev1.TextDecisionResult{Answers: make([]*runtimev1.TextDecisionAnswer, 0, len(questions))}
	for _, question := range questions {
		rawAnswer, ok := answers[question.id]
		if !ok {
			return invalid("decision response omits a submitted question")
		}
		answer, err := strictSystemOneJSONObjectMembers(rawAnswer)
		if err != nil {
			return invalid("decision answer is not an object: %v", err)
		}
		answerType, err := strictSystemOneJSONString(answer["type"])
		if err != nil {
			return invalid("decision answer type is invalid: %v", err)
		}
		if question.boolean {
			if answerType != "noul" {
				return invalid("boolean question received a %q answer", answerType)
			}
			probability, err := strictSystemOneJSONProbability(answer["noul"])
			if err != nil {
				return invalid("boolean answer probability is invalid: %v", err)
			}
			result.Answers = append(result.Answers, &runtimev1.TextDecisionAnswer{
				QuestionId: question.id,
				Result: &runtimev1.TextDecisionAnswer_Boolean{Boolean: &runtimev1.TextDecisionBooleanAnswer{
					TrueProbability: probability,
				}},
			})
			continue
		}
		if answerType != "choice" {
			return invalid("choice question received a %q answer", answerType)
		}
		selected, err := strictSystemOneJSONString(answer["choice"])
		if err != nil {
			return invalid("choice answer selection is invalid: %v", err)
		}
		probabilities, err := strictSystemOneJSONObjectMembers(answer["probabilities"])
		if err != nil {
			return invalid("choice answer probabilities are invalid: %v", err)
		}
		if len(probabilities) != len(question.candidates) {
			return invalid("choice answer covers %d candidates, want %d", len(probabilities), len(question.candidates))
		}
		ordered := make([]*runtimev1.TextDecisionCandidateProbability, 0, len(question.candidates))
		selectedSubmitted := false
		for _, candidate := range question.candidates {
			rawProbability, ok := probabilities[candidate]
			if !ok {
				return invalid("choice answer omits a submitted candidate")
			}
			probability, err := strictSystemOneJSONProbability(rawProbability)
			if err != nil {
				return invalid("choice candidate probability is invalid: %v", err)
			}
			if candidate == selected {
				selectedSubmitted = true
			}
			ordered = append(ordered, &runtimev1.TextDecisionCandidateProbability{CandidateId: candidate, Probability: probability})
		}
		if !selectedSubmitted {
			return invalid("choice answer selects an unknown candidate")
		}
		result.Answers = append(result.Answers, &runtimev1.TextDecisionAnswer{
			QuestionId: question.id,
			Result: &runtimev1.TextDecisionAnswer_Choice{Choice: &runtimev1.TextDecisionChoiceAnswer{
				SelectedCandidateId: selected,
				Probabilities:       ordered,
			}},
		})
	}
	usage := dialectUsage
	if usage == nil {
		usage = parseSystemOneUsage(top["usage"])
	}
	return cloudDecideResult{Result: result, Usage: usage}, nil
}

func parseSystemOneUsage(raw json.RawMessage) *runtimev1.UsageStats {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	members, err := strictSystemOneJSONObjectMembers(raw)
	if err != nil {
		return nil
	}
	count := func(key string) (int64, bool, bool) {
		value, present := members[key]
		if !present {
			return 0, false, true
		}
		number, err := strictSystemOneJSONNumber(value)
		if err != nil {
			return 0, true, false
		}
		parsed, err := strconv.ParseInt(number.String(), 10, 64)
		if err != nil || parsed < 0 {
			return 0, true, false
		}
		return parsed, true, true
	}
	input, inputPresent, inputValid := count("input_tokens")
	output, outputPresent, outputValid := count("output_tokens")
	if !inputValid || !outputValid || !inputPresent || !outputPresent {
		return nil
	}
	return &runtimev1.UsageStats{InputTokens: input, OutputTokens: output}
}

var errSystemOneJSONSchema = errors.New("value does not match the System One response schema")

func strictSystemOneJSONObjectMembers(raw json.RawMessage) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	open, err := decoder.Token()
	if err != nil || open != json.Delim('{') {
		return nil, errSystemOneJSONSchema
	}
	members := make(map[string]json.RawMessage)
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return nil, errSystemOneJSONSchema
		}
		key, ok := keyToken.(string)
		if !ok {
			return nil, errSystemOneJSONSchema
		}
		if _, duplicate := members[key]; duplicate {
			return nil, fmt.Errorf("duplicate object key")
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return nil, errSystemOneJSONSchema
		}
		members[key] = value
	}
	if closing, err := decoder.Token(); err != nil || closing != json.Delim('}') {
		return nil, errSystemOneJSONSchema
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, fmt.Errorf("trailing data after JSON object")
	}
	return members, nil
}

func strictSystemOneJSONString(raw json.RawMessage) (string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '"' {
		return "", errSystemOneJSONSchema
	}
	var value string
	if err := json.Unmarshal(trimmed, &value); err != nil {
		return "", errSystemOneJSONSchema
	}
	return value, nil
}

func strictSystemOneJSONNumber(raw json.RawMessage) (json.Number, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || (trimmed[0] != '-' && (trimmed[0] < '0' || trimmed[0] > '9')) {
		return "", errSystemOneJSONSchema
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.UseNumber()
	var number json.Number
	if err := decoder.Decode(&number); err != nil {
		return "", errSystemOneJSONSchema
	}
	if _, err := decoder.Token(); err != io.EOF {
		return "", errSystemOneJSONSchema
	}
	return number, nil
}

func strictSystemOneJSONProbability(raw json.RawMessage) (float64, error) {
	number, err := strictSystemOneJSONNumber(raw)
	if err != nil {
		return 0, err
	}
	value, err := strconv.ParseFloat(number.String(), 64)
	if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 1 {
		return 0, errSystemOneJSONSchema
	}
	return value, nil
}
