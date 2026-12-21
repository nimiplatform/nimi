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
	SlotMinimumRoutePolicy(ctx context.Context, appID string, slotID string) (runtimev1.RoutePolicyConstraint, bool)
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
	// The resolver also checks the registration and declaration generation.
	// A stricter request cannot replace those checks.
	if s != nil && s.appSlotPolicyResolver != nil && strings.TrimSpace(appID) != "" {
		policy, known := s.appSlotPolicyResolver.SlotMinimumRoutePolicy(ctx, appID, slotID)
		if !known {
			return policy, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		if policy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
			return policy, nil
		}
	}
	if ctxPolicy, _ := ctx.Value(appRoutePolicyKey{}).(runtimev1.RoutePolicyConstraint); ctxPolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		return ctxPolicy, nil
	}
	return requested, nil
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
	return s.captureResolvedExecution(capturedCtx, head, intent)
}

func (s *Service) captureResolvedExecution(ctx context.Context, head *runtimev1.ScenarioRequestHead, intent executionintent.Intent) (context.Context, executionintent.Intent, error) {
	capturedCtx, err := s.captureReferencedLocalExecution(ctx, intent)
	if err == nil {
		intent, _ = executionintent.FromContext(capturedCtx)
		if sel := effectiveSelectionForHead(capturedCtx, head); sel != nil && sel.GetExpectedLocalLoadoutRef() != "" {
			local, ok := localexecution.SelectedLocalExecutionFromContext(capturedCtx, intent.CapabilityContract)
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
	intent, captured := executionintent.FromContext(ctx)
	var caller appAIConfigCaller
	policyAppID := head.GetAppId()
	if !captured {
		caller, err = scenarioAppAIConfigCaller(ctx, head)
		if err != nil {
			return ctx, executionintent.Intent{}, err
		}
		policyAppID = caller.appID
	} else if intent.ConfigOwner.GetRuntimeLocalAgentSubsystem() != nil || intent.ConfigOwner.GetAccountDefault() != nil {
		// Shared configurations have no App slot. Explicit call restrictions
		// still apply, including when the execution App owns a VoiceAsset.
		policyAppID = ""
	} else if intent.AppConfigRef != "" {
		if sel != nil && slotID != intent.AppConfigRef {
			return ctx, executionintent.Intent{}, selectionConflict()
		}
		slotID = intent.AppConfigRef
	}
	effectivePolicy, err := s.effectiveRoutePolicyConstraint(ctx, policyAppID, slotID, head.GetRoutePolicy())
	if err != nil {
		return ctx, executionintent.Intent{}, err
	}
	if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		ctx = context.WithValue(ctx, appRoutePolicyKey{}, effectivePolicy)
	}

	if captured {
		if intent.CapabilityContract != capabilityContract {
			return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		if !s.scenarioJobRouteRegistry().validIntent(intent) {
			return ctx, executionintent.Intent{}, missingAIConfigRouteError()
		}
		if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY && !intent.IsLocal() {
			return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
		}
		return ctx, intent, nil
	}

	if s == nil || s.aiConfigStore == nil {
		return ctx, executionintent.Intent{}, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	owner := derivedAppAIConfigOwner(caller.appID)
	selected, err := s.aiConfigStore.ReadRecord(ctx, caller.accountNamespace, owner, slotID, false)
	if err != nil {
		return ctx, executionintent.Intent{}, appAIConfigPersistenceError(err)
	}
	if selected.Record == nil || selected.Config == nil {
		return ctx, executionintent.Intent{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
	}
	if expected := sel.GetExpectedRevision(); expected != "" && expected != selected.Revision() {
		return ctx, executionintent.Intent{}, selectionConflict()
	}
	for _, capability := range selected.Config.GetCapabilities() {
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
		intent.ConfigOwner = owner
		intent.AppConfigRef = selected.Record.SlotId
		intent.AppConfigRevision = selected.Revision()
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
	for _, msg := range spec.GetTextGenerate().GetInput() {
		for _, part := range msg.GetParts() {
			for _, raw := range []string{part.GetImageUrl().GetUrl(), part.GetAudioUrl(), part.GetVideoUrl()} {
				if url := strings.TrimSpace(raw); url != "" && !strings.HasPrefix(strings.ToLower(url), "data:") {
					return true
				}
			}
		}
	}
	for _, inputs := range [][]*runtimev1.MediaInputItem{
		spec.GetImageGenerate().GetInputs(), spec.GetImageUpscale().GetInputs(), visualJobInputs(spec),
		spec.GetSpeechSynthesize().GetInputs(), spec.GetSpeechTranscribe().GetInputs(),
		spec.GetAudioSeparate().GetInputs(), spec.GetVoiceCreate().GetInputs(),
		spec.GetMusicGenerate().GetInputs(), spec.GetMusicTranscribe().GetInputs(),
		spec.GetAudioVoiceConvert().GetInputs(), spec.GetAudioSpeakerEmbed().GetInputs(),
		spec.GetWorldGenerate().GetInputs(), spec.GetTextDecide().GetInputs(),
	} {
		for _, item := range inputs {
			if item.GetRef().GetHttpsUrl() != "" {
				return true
			}
		}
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
