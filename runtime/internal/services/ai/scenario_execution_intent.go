package ai

import (
	"context"
	"fmt"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

type appConfigSelectionKey struct{}
type appRoutePolicyKey struct{}

// AppSlotRoutePolicyResolver supplies the minimum RoutePolicyConstraint derived
// from the verified installed/declared nimi.app.yaml v2 ai_slots entry for an App.
type AppSlotRoutePolicyResolver interface {
	SlotMinimumRoutePolicy(ctx context.Context, appID string, slotID string) runtimev1.RoutePolicyConstraint
}

func (s *Service) SetAppSlotRoutePolicyResolver(resolver AppSlotRoutePolicyResolver) {
	if s != nil {
		s.appSlotPolicyResolver = resolver
	}
}

func validateAppAIConfigSelection(sel *runtimev1.AppAIConfigSelection) (string, error) {
	if sel == nil {
		return aiconfig.DefaultSlotID, nil
	}
	slotID, err := aiconfig.NormalizeSlotID(sel.GetSlotId())
	if err != nil {
		return "", invalidAppAIConfigError()
	}
	if (sel.GetExpectedRevision() != "" && (!validAppAIConfigRevision(sel.GetExpectedRevision()) || sel.GetExpectedRevision() == "0")) ||
		(sel.GetExpectedLocalLoadoutRef() == "") != (sel.GetExpectedLocalLoadoutRevision() == "") ||
		len(sel.GetExpectedLocalLoadoutRef()) > 256 || len(sel.GetExpectedLocalLoadoutRevision()) > 256 {
		return "", invalidAppAIConfigError()
	}
	return slotID, nil
}

func validateRoutePolicyConstraint(policy runtimev1.RoutePolicyConstraint) error {
	switch policy {
	case runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED,
		runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY:
		return nil
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
}

// appConfigSelectionContext validates and attaches an explicit AppAIConfigSelection
// and RoutePolicyConstraint onto the call context.
func appConfigSelectionContext(
	ctx context.Context,
	sel *runtimev1.AppAIConfigSelection,
	policy runtimev1.RoutePolicyConstraint,
) (context.Context, error) {
	if _, err := validateAppAIConfigSelection(sel); err != nil {
		return ctx, err
	}
	if err := validateRoutePolicyConstraint(policy); err != nil {
		return ctx, err
	}
	if sel != nil {
		ctx = context.WithValue(ctx, appConfigSelectionKey{}, sel)
	}
	if policy != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED {
		ctx = context.WithValue(ctx, appRoutePolicyKey{}, policy)
	}
	return ctx, nil
}

func selectionConflict() error {
	return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_REVISION_CONFLICT)
}

func (s *Service) effectiveRoutePolicyConstraint(
	ctx context.Context,
	appID string,
	slotID string,
	requested runtimev1.RoutePolicyConstraint,
) (runtimev1.RoutePolicyConstraint, error) {
	if err := validateRoutePolicyConstraint(requested); err != nil {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, err
	}
	if requested == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY, nil
	}
	if ctxPolicy, ok := ctx.Value(appRoutePolicyKey{}).(runtimev1.RoutePolicyConstraint); ok &&
		ctxPolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY, nil
	}
	if s != nil && s.appSlotPolicyResolver != nil && strings.TrimSpace(appID) != "" {
		if s.appSlotPolicyResolver.SlotMinimumRoutePolicy(ctx, appID, slotID) == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
			return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY, nil
		}
	}
	return runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED, nil
}

func effectiveSelectionForHead(ctx context.Context, head *runtimev1.ScenarioRequestHead) *runtimev1.AppAIConfigSelection {
	if head != nil && head.GetSelection() != nil {
		return head.GetSelection()
	}
	if sel, _ := ctx.Value(appConfigSelectionKey{}).(*runtimev1.AppAIConfigSelection); sel != nil {
		return sel
	}
	return nil
}

// captureScenarioExecutionIntent resolves caller-owned AIConfig once and puts
// an immutable private snapshot on the in-process context. Public Scenario
// fields never carry route, model, connector, target, or fallback truth.
func (s *Service) captureScenarioExecutionIntent(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	capabilityContract string,
) (context.Context, executionintent.Intent, error) {
	capturedCtx, intent, err := s.resolveScenarioExecutionIntent(ctx, head, capabilityContract)
	if err != nil {
		return capturedCtx, executionintent.Intent{}, err
	}
	capturedCtx, err = s.captureReferencedLocalExecution(capturedCtx, intent)
	if err == nil {
		intent, _ = executionintent.FromContext(capturedCtx)
		if sel := effectiveSelectionForHead(capturedCtx, head); sel != nil && sel.GetExpectedLocalLoadoutRef() != "" {
			local, ok := localexecution.SelectedLocalExecutionFromContext(capturedCtx, capabilityContract)
			if !ok || local.LoadoutID != sel.GetExpectedLocalLoadoutRef() || local.LoadoutRevision != sel.GetExpectedLocalLoadoutRevision() {
				return capturedCtx, executionintent.Intent{}, selectionConflict()
			}
		}
	}
	return capturedCtx, intent, err
}

// resolveScenarioExecutionIntent snapshots canonical route/defaults/features
// without consulting mutable Local machine selection. This lets an
// idempotent retry find its already-published Job before new admission work.
// Universal RoutePolicyConstraint.LOCAL_ONLY is enforced on BOTH pre-populated
// intent paths and AIConfig-resolved paths without early-return bypass.
func (s *Service) resolveScenarioExecutionIntent(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
	capabilityContract string,
) (context.Context, executionintent.Intent, error) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	if head == nil || capabilityContract == "" {
		return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	sel := effectiveSelectionForHead(ctx, head)
	slotID, err := validateAppAIConfigSelection(sel)
	if err != nil {
		return ctx, executionintent.Intent{}, err
	}
	effectivePolicy, err := s.effectiveRoutePolicyConstraint(ctx, head.GetAppId(), slotID, head.GetRoutePolicy())
	if err != nil {
		return ctx, executionintent.Intent{}, err
	}
	if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		ctx = context.WithValue(ctx, appRoutePolicyKey{}, effectivePolicy)
	}

	if intent, ok := executionintent.FromContext(ctx); ok {
		if intent.CapabilityContract != capabilityContract {
			return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		if !s.scenarioJobRouteRegistry().validIntent(intent) {
			return ctx, executionintent.Intent{}, missingAIConfigRouteError()
		}
		if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY && !intent.IsLocal() {
			return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		return executionintent.WithIntent(ctx, intent), intent, nil
	}

	caller, err := scenarioAppAIConfigCaller(ctx, head)
	if err != nil {
		return ctx, executionintent.Intent{}, err
	}
	// Re-evaluate manifest floor using the authenticated caller.appID as well.
	if effectivePolicy != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY && caller.appID != head.GetAppId() {
		effectivePolicy, err = s.effectiveRoutePolicyConstraint(ctx, caller.appID, slotID, head.GetRoutePolicy())
		if err != nil {
			return ctx, executionintent.Intent{}, err
		}
		if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
			ctx = context.WithValue(ctx, appRoutePolicyKey{}, effectivePolicy)
		}
	}
	if s == nil || s.aiConfigStore == nil {
		return ctx, executionintent.Intent{}, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	owner := derivedAppAIConfigOwner(caller.appID)
	var ref, revision string
	var config *runtimev1.AIConfig
	var found bool
	if records, ok := s.aiConfigStore.(aiconfig.RecordStore); ok {
		r, e := records.ReadRecord(ctx, caller.accountNamespace, owner, slotID, false)
		if e == nil && r.Record != nil && sel != nil && sel.GetExpectedRevision() != "" && sel.GetExpectedRevision() != r.Revision() {
			return ctx, executionintent.Intent{}, selectionConflict()
		}
		config, found, err = r.Config, r.Record != nil, e
		if r.Record != nil {
			ref, revision = r.Record.SlotId, r.Record.Revision
		}
	} else {
		if slotID != aiconfig.DefaultSlotID {
			return ctx, executionintent.Intent{}, appAIConfigPersistenceError(fmt.Errorf("slot records unavailable"))
		}
		config, revision, found, err = s.aiConfigStore.Get(ctx, caller.accountNamespace, owner)
		if found {
			ref = aiconfig.DefaultSlotID
		}
		if err == nil && found && sel != nil && sel.GetExpectedRevision() != "" && sel.GetExpectedRevision() != revision {
			return ctx, executionintent.Intent{}, selectionConflict()
		}
	}
	if err != nil {
		return ctx, executionintent.Intent{}, appAIConfigPersistenceError(err)
	}
	if !found || config == nil {
		return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
	}
	for _, capability := range config.GetCapabilities() {
		if strings.TrimSpace(capability.GetCapabilityContract()) != capabilityContract {
			continue
		}
		intent, err := executionintent.FromCapability(capability)
		if err != nil {
			return ctx, executionintent.Intent{}, grpcerr.WrapWithReasonCode(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_CONFIG_INVALID,
				err,
				grpcerr.ReasonOptions{Message: "AIConfig capability execution intent is incomplete"},
			)
		}
		if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY && !intent.IsLocal() {
			return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		intent.AppConfigRef = ref
		intent.AppConfigRevision = revision
		return executionintent.WithIntent(ctx, intent), intent, nil
	}
	return ctx, executionintent.Intent{}, grpcerr.WithReasonCodeOptions(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_CONFIG_INVALID,
		grpcerr.ReasonOptions{
			Message:  "AIConfig capability route is missing",
			Metadata: map[string]string{"capability_contract": capabilityContract},
		},
	)
}

// enforceLocalRouteRemoteInputPolicy guarantees zero egress on Local routes
// (including universal RoutePolicyConstraint.LOCAL_ONLY) by rejecting any
// MediaInputRef.https_url and any non-data: ChatContentImageURL.url.
func enforceLocalRouteRemoteInputPolicy(ctx context.Context, intent executionintent.Intent, spec *runtimev1.ScenarioSpec) error {
	localOnly, _ := ctx.Value(appRoutePolicyKey{}).(runtimev1.RoutePolicyConstraint)
	if !intent.IsLocal() && localOnly != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		return nil
	}
	if scenarioSpecHasRemoteMediaOrImageURL(spec) {
		if localOnly == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	}
	return nil
}

func scenarioSpecHasRemoteMediaOrImageURL(spec *runtimev1.ScenarioSpec) bool {
	if spec == nil {
		return false
	}
	hasHTTPS := func(items []*runtimev1.MediaInputItem) bool {
		for _, item := range items {
			if item != nil && item.GetRef() != nil && item.GetRef().GetHttpsUrl() != "" {
				return true
			}
		}
		return false
	}
	if tg := spec.GetTextGenerate(); tg != nil {
		for _, msg := range tg.GetInput() {
			if msg == nil {
				continue
			}
			for _, part := range msg.GetParts() {
				if part == nil {
					continue
				}
				if part.GetType() == runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL || part.GetImageUrl() != nil {
					rawURL := strings.TrimSpace(part.GetImageUrl().GetUrl())
					if rawURL != "" && !strings.HasPrefix(strings.ToLower(rawURL), "data:") {
						return true
					}
				}
			}
		}
	}
	if s := spec.GetImageGenerate(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetVideoGenerate(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetSpeechSynthesize(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetSpeechTranscribe(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetAudioSeparate(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetVoiceCreate(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetMusicGenerate(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetMusicTranscribe(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetAudioVoiceConvert(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetAudioSpeakerEmbed(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	if s := spec.GetWorldGenerate(); s != nil && hasHTTPS(s.GetInputs()) {
		return true
	}
	return false
}

// @nimi-authority: rule.nimi.runtime.security-core.r063
func (s *Service) captureReferencedLocalExecution(
	ctx context.Context,
	intent executionintent.Intent,
) (context.Context, error) {
	if !intent.IsLocal() {
		return ctx, nil
	}
	if captured, ok := localexecution.SelectedLocalExecutionFromContext(ctx, intent.CapabilityContract); ok {
		if owner, holdsFiles := s.localExecution.(localexecution.ModelAssetCaptureResolver); holdsFiles && captured.ModelAssetUse == nil {
			use, err := owner.HoldCapturedLocalExecution(captured)
			if err != nil {
				return ctx, err
			}
			captured.ModelAssetUse = use
		}
		if err := localexecution.TrackModelAssetUse(ctx, captured.ModelAssetUse); err != nil {
			return ctx, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
		}
		intent.LocalLoadoutRef = captured.LoadoutID
		return localexecution.WithSelectedLocalExecution(executionintent.WithIntent(ctx, intent), captured), nil
	}
	if s == nil || s.localExecution == nil {
		return ctx, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	var (
		resolved *localexecution.SelectedLocalExecution
		err      error
	)
	if owner, holdsFiles := s.localExecution.(localexecution.ModelAssetCaptureResolver); holdsFiles {
		resolved, err = owner.CaptureLocalExecution(ctx, intent.CapabilityContract, intent.LocalLoadoutRef)
	} else if strings.TrimSpace(intent.LocalLoadoutRef) != "" {
		resolved, err = s.localExecution.ResolveLocalExecution(intent.CapabilityContract, intent.LocalLoadoutRef)
	} else {
		resolved, err = s.localExecution.ResolveSelectedLocalExecution(intent.CapabilityContract)
	}
	if err != nil {
		return ctx, err
	}
	if err := localexecution.TrackModelAssetUse(ctx, resolved.ModelAssetUse); err != nil {
		return ctx, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE, err, grpcerr.ReasonOptions{})
	}
	intent.LocalLoadoutRef = resolved.LoadoutID
	return localexecution.WithSelectedLocalExecution(executionintent.WithIntent(ctx, intent), resolved), nil
}

func (s *Service) resolveReferencedLocalExecution(
	ctx context.Context,
	intent executionintent.Intent,
) (*localexecution.SelectedLocalExecution, error) {
	capturedCtx, err := s.captureReferencedLocalExecution(ctx, intent)
	if err != nil {
		return nil, err
	}
	resolved, ok := localexecution.SelectedLocalExecutionFromContext(capturedCtx, intent.CapabilityContract)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return resolved, nil
}

func missingAIConfigRouteError() error {
	return grpcerr.WithReasonCodeOptions(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_CONFIG_INVALID,
		grpcerr.ReasonOptions{Message: "AIConfig capability route is required"},
	)
}

func scenarioExecutionIntentFromContext(
	ctx context.Context,
	capabilityContract string,
) (executionintent.Intent, error) {
	intent, ok := executionintent.FromContext(ctx)
	if !ok || intent.CapabilityContract != strings.TrimSpace(capabilityContract) {
		return executionintent.Intent{}, missingAIConfigRouteError()
	}
	if !defaultScenarioJobRouteRegistry().validIntent(intent) {
		return executionintent.Intent{}, missingAIConfigRouteError()
	}
	return intent, nil
}
