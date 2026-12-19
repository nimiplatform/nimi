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
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type cloudTextEffectiveInputs struct {
	implementation    *runtimev1.CapabilityImplementationIdentity
	cloudTarget       *runtimev1.CloudModelTarget
	wireDialect       string
	providerBindingID string
	quirks            *nimillm.DialectQuirks
	connector         connector.ConnectorRecord
	defaults          *structpb.Struct
	request           *runtimev1.TextGenerateScenarioSpec
	media             *mediacustody.CapturedSet
	partMediaOrdinals map[textMediaPartKey]int
	traceID           string
	appID             string
	accountID         string
	cleanup           func()
	resolvedAssembly  *cloudResolvedAssembly
}

func (input *cloudTextEffectiveInputs) release() {
	if input == nil {
		return
	}
	if input.media != nil {
		_ = input.media.Close()
		input.media = nil
	}
	if input.cleanup != nil {
		input.cleanup()
	}
}

func (input *cloudTextEffectiveInputs) modelResolved() string {
	if input == nil {
		return ""
	}
	return strings.TrimSpace(input.cloudTarget.GetModelId())
}

func (input *cloudTextEffectiveInputs) providerName() string {
	if input == nil {
		return ""
	}
	if p := strings.TrimSpace(input.cloudTarget.GetProvider()); p != "" {
		return p
	}
	return strings.TrimSpace(input.connector.Provider)
}

func (input *cloudTextEffectiveInputs) dispatchAudit() remoteexecution.TextDispatchAudit {
	if input == nil {
		return remoteexecution.TextDispatchAudit{}
	}
	return remoteexecution.TextDispatchAudit{
		AppID:              input.appID,
		AccountID:          input.accountID,
		TraceID:            input.traceID,
		CapabilityContract: aicapabilities.TextGenerate,
		ImplementationID:   input.implementation.GetImplementationId(),
		DriverID:           input.implementation.GetDriverId(),
		DriverDialect:      input.implementation.GetDriverDialect(),
		ConnectorID:        input.connector.ConnectorID,
		Provider:           input.providerName(),
		ProviderModelID:    input.modelResolved(),
		WireDialect:        input.wireDialect,
	}
}

// captureCloudTextEffectiveInputs is the r006 fixation point. Every field is
// cloned before return, and the returned graph contains no credential payload.
func (s *Service) captureCloudTextEffectiveInputs(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	request scenarioRequestLike,
	mode runtimev1.ExecutionMode,
) (*cloudTextEffectiveInputs, error) {
	stream := mode == runtimev1.ExecutionMode_EXECUTION_MODE_STREAM
	if s == nil || head == nil || request == nil || request.GetSpec().GetTextGenerate() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	intent, err := s.resolveCloudTextConsumerIntent(ctx, head)
	if err != nil {
		return nil, err
	}
	if !intent.IsAIConfigCloud() || intent.CapabilityContract != aicapabilities.TextGenerate {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	accountID := scenarioTargetSubjectUserID(ctx, head)
	resolution, err := connector.ResolveAccountCloudTarget(
		s.connStore,
		s.speechCatalog,
		accountID,
		aicapabilities.TextGenerate,
		intent.ConnectorRef,
		intent.CloudModelTarget,
	)
	if err != nil {
		return nil, err
	}
	if err := requireCloudRequiredFeatures(intent.RequiredFeatures, &resolution); err != nil {
		return nil, err
	}
	connectorRecord := resolution.Record
	provider := strings.TrimSpace(resolution.Target.GetProvider())
	modelID := strings.TrimSpace(resolution.Target.GetModelId())
	wireDialect := strings.TrimSpace(resolution.Target.GetWireDialect())
	providerBindingID := resolution.ProviderBindingID()

	baseDialect, dialectErr := connector.CloudDialectRegistry().ResolveText(wireDialect)
	if dialectErr != nil || baseDialect == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	quirks := connector.DialectQuirksForTarget(provider, wireDialect, modelID, resolution.CatalogModel)
	surface := baseDialect.Surface(quirks)

	implementation := cloudImplementationIdentityForTarget(provider, aicapabilities.TextGenerate)

	preSpec, _ := proto.Clone(request.GetSpec().GetTextGenerate()).(*runtimev1.TextGenerateScenarioSpec)
	if preSpec == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if preSpec.GetIncludeRawChunks() {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if err := applyCloudTextDefaults(preSpec, intent.Defaults); err != nil {
		return nil, err
	}
	if err := validateReasoningConfig(preSpec); err != nil {
		return nil, err
	}
	controls := connector.CloudReasoningControls(surface.Reasoning, resolution.CatalogModel, resolution.Discovered)
	if err := textbehavior.ValidateReasoningControls(wireDialect, controls, preSpec.Reasoning); err != nil {
		return nil, err
	}
	if err := validateTextBehaviorToolRequestShape(preSpec); err != nil {
		return nil, err
	}
	if err := validateCloudReasoningContinuityReplay(provider, wireDialect, modelID, preSpec); err != nil {
		return nil, err
	}
	if provider == "openai_chatgpt_plan" && stream && (len(preSpec.GetTools()) > 0 || preSpec.GetResponseFormat() != nil) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
	}
	if err := s.checkTextInputRisk(preSpec); err != nil {
		return nil, err
	}
	resolveCtx := ctx
	mediaLimit := baseDialect.CustodyBudget(quirks).MaxTotalBytes
	if textSpecContainsPDF(preSpec) && s.cloudPDFDocumentLimit > 0 {
		mediaLimit = s.cloudPDFDocumentLimit
	}
	if mediaLimit <= 0 {
		mediaLimit = mediacustody.DefaultMaxTotalBytes
	}
	mediaBudget, budgetErr := textbehavior.NewOwnedMediaInputBudget(mediaLimit, 0)
	if budgetErr != nil {
		return nil, budgetErr
	}
	resolveCtx = textbehavior.WithOwnedMediaInputBudget(resolveCtx, mediaBudget)
	resolved, err := s.resolveCloudTextGenerateScenario(resolveCtx, head, preSpec, baseDialect, quirks)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*cloudTextEffectiveInputs, error) {
		resolved.release()
		return nil, err
	}
	if resolved.spec.MaxTokens != nil && !surface.SupportsField("max_tokens") {
		return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
	}
	if resolved.spec.Temperature != nil && !surface.SupportsField("temperature") {
		return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
	}
	if resolved.spec.TopP != nil && !surface.SupportsField("top_p") {
		return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
	}
	if len(resolved.spec.GetStop()) > 0 && !surface.SupportsField("stop") {
		return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
	}
	if resolved.spec.GetResponseFormat() != nil {
		switch resolved.spec.GetResponseFormat().GetKind() {
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_OBJECT:
			if !surface.SupportsStructuredOutput {
				return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
			}
		case runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA:
			if !surface.SupportsJSONSchema {
				return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
			}
		}
	}
	if len(resolved.spec.GetTools()) > 0 && !surface.SupportsTools {
		return fail(grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED))
	}
	var budgetSerializer textbehavior.RequestSerializer
	if !surface.SupportsField("max_tokens") {
		budgetSerializer = func(spec *runtimev1.TextGenerateScenarioSpec, _ bool) (textbehavior.SerializedRequest, error) {
			if spec != nil && spec.MaxTokens != nil {
				return textbehavior.SerializedRequest{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED)
			}
			return textbehavior.SerializedRequest{}, nil
		}
	}
	effectiveRequest := textbehavior.ApplyInternalOutputBudget(ctx, resolved.spec, budgetSerializer, stream)
	cloudTarget, _ := proto.Clone(resolution.Target).(*runtimev1.CloudModelTarget)
	defaults, _ := proto.Clone(intent.Defaults).(*structpb.Struct)
	effective := &cloudTextEffectiveInputs{
		implementation:    implementation,
		cloudTarget:       cloudTarget,
		wireDialect:       wireDialect,
		providerBindingID: providerBindingID,
		quirks:            quirks.Clone(),
		connector:         connectorRecord,
		defaults:          defaults,
		request:           effectiveRequest,
		media:             resolved.media,
		partMediaOrdinals: resolved.partMediaOrdinals,
		traceID:           ulid.Make().String(),
		appID:             strings.TrimSpace(head.GetAppId()),
		accountID:         accountID,
		cleanup:           resolved.cleanup,
	}
	effective.resolvedAssembly, err = newImmediateCloudTextAssembly(
		cloudTarget, connectorRecord, quirks, resolution.CapabilityProfile.GetContextWindowTokens(),
		mode, effective.traceID, effective.appID, effective.accountID,
	)
	if err != nil {
		return fail(grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{Message: "Cloud immediate text assembly capture failed"}))
	}
	if err := s.auditCloudTextCapture(effective, stream); err != nil {
		return fail(err)
	}
	return effective, nil
}

func (s *Service) resolveCloudTextConsumerIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead) (executionintent.Intent, error) {
	if intent, ok := executionintent.FromContext(ctx); ok {
		return intent, nil
	}
	_, intent, err := s.captureScenarioExecutionIntent(ctx, head, aicapabilities.TextGenerate)
	return intent, err
}

func (s *Service) executeCapturedCloudText(ctx context.Context, effective *cloudTextEffectiveInputs) (cloudTextResult, error) {
	if s == nil || effective == nil || s.remoteTextHost == nil {
		return cloudTextResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if _, isProviderHost := s.remoteTextHost.(*remoteexecution.ProviderTextHost); !isProviderHost {
		remoteexecution.NotifyImmediateDispatch(ctx)
	}
	textReq, media := buildCloudTextRequestWithMedia(effective.request, effective.media, effective.partMediaOrdinals)
	dialectTarget := remoteexecution.CloudDialectTarget{
		ProviderID: effective.providerName(),
		ModelID:    effective.modelResolved(),
		Dialect:    effective.wireDialect,
		BindingID:  effective.providerBindingID,
		Capability: aicapabilities.TextGenerate,
		Quirks:     effective.quirks.Clone(),
	}
	resp, err := s.remoteTextHost.ExecuteText(ctx, effective.connector, dialectTarget, textReq, media, effective.dispatchAudit())
	if err != nil {
		if resp != nil {
			return cloudTextResult{Usage: resp.Usage}, err
		}
		return cloudTextResult{}, err
	}
	return cloudTextResultFromResponse(effective.request, effective.providerName(), effective.wireDialect, effective.modelResolved(), resp)
}

func (s *Service) streamCapturedCloudText(ctx context.Context, effective *cloudTextEffectiveInputs, onDelta func(textbehavior.OrderedDelta) error) (cloudTextResult, error) {
	if s == nil || effective == nil || s.remoteTextHost == nil || onDelta == nil {
		return cloudTextResult{}, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if _, isProviderHost := s.remoteTextHost.(*remoteexecution.ProviderTextHost); !isProviderHost {
		remoteexecution.NotifyImmediateDispatch(ctx)
	}
	textReq, media := buildCloudTextRequestWithMedia(effective.request, effective.media, effective.partMediaOrdinals)
	dialectTarget := remoteexecution.CloudDialectTarget{
		ProviderID: effective.providerName(),
		ModelID:    effective.modelResolved(),
		Dialect:    effective.wireDialect,
		BindingID:  effective.providerBindingID,
		Capability: aicapabilities.TextGenerate,
		Quirks:     effective.quirks.Clone(),
	}
	acc := newCloudStreamAccumulator(ctx, effective.request, effective.providerName(), effective.wireDialect, effective.modelResolved(), onDelta)
	if err := s.remoteTextHost.StreamText(ctx, effective.connector, dialectTarget, textReq, media, acc, effective.dispatchAudit()); err != nil {
		return cloudTextResult{Usage: acc.usage}, err
	}
	return acc.finalize()
}

func textSpecContainsPDF(spec *runtimev1.TextGenerateScenarioSpec) bool {
	if spec == nil {
		return false
	}
	for _, msg := range spec.GetInput() {
		if msg == nil {
			continue
		}
		for _, part := range msg.GetParts() {
			if part == nil {
				continue
			}
			if ref := part.GetArtifactRef(); ref != nil && strings.EqualFold(strings.TrimSpace(ref.GetMimeType()), "application/pdf") {
				return true
			}
		}
	}
	return false
}

func (s *Service) auditCloudTextCapture(effective *cloudTextEffectiveInputs, stream bool) error {
	if s == nil || s.audit == nil || effective == nil {
		return nil
	}
	// The durable audit plane records the exact request identity, never the
	// prompt content itself, matching the other Cloud execution captures.
	requestRaw, err := proto.MarshalOptions{Deterministic: true}.Marshal(effective.request)
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	requestDigest := sha256.Sum256(requestRaw)
	defaults := map[string]any{}
	if effective.defaults != nil {
		defaults = effective.defaults.AsMap()
	}
	target := cloudTargetAuditMap(effective.cloudTarget)
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route":       "cloud",
		"capability_contract":   aicapabilities.TextGenerate,
		"implementation_id":     effective.implementation.GetImplementationId(),
		"driver_id":             effective.implementation.GetDriverId(),
		"driver_dialect":        effective.implementation.GetDriverDialect(),
		"provider_model_target": target,
		"connector_id":          effective.connector.ConnectorID,
		"defaults":              defaults,
		"request_sha256":        "sha256:" + hex.EncodeToString(requestDigest[:]),
		"request_size_bytes":    len(requestRaw),
		"stream":                stream,
		"remote_execution_host": remoteexecution.ProviderHTTPTextHostID,
		"remote_dispatch_state": "captured",
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if err := s.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId:         effective.appID,
		SubjectUserId: effective.accountID,
		Domain:        "runtime.ai",
		Operation:     "cloud.composition.capture",
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       effective.traceID,
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write cloud composition audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}

func cloudImplementationIdentityForTarget(provider, capability string) *runtimev1.CapabilityImplementationIdentity {
	provider = strings.TrimSpace(provider)
	capability = strings.TrimSpace(capability)
	return &runtimev1.CapabilityImplementationIdentity{
		ImplementationId: "cloud." + capability + "." + provider,
		DriverId:         "nimi.runtime.driver." + provider,
		DriverDialect:    provider + "/" + capability + "/v2",
	}
}
