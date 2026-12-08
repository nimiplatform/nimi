package ai

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

type appAIConfigCaller struct {
	accountNamespace string
	appID            string
	managesAppOwners bool
}

// @nimi-authority: rule.nimi.runtime.security-core.r057
// GetAppAIConfig reads the complete current slot-addressed AIConfig. Protected
// Local App calls carry no owner and derive it from the admitted operation
// decision. First-party protected callers retain an exact consistency assertion
// and may read AIConfigAccountDefaultOwner when authorized as owner manager.
func (s *Service) GetAppAIConfig(ctx context.Context, req *runtimev1.GetAppAIConfigRequest) (*runtimev1.GetAppAIConfigResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	caller, err := authenticatedAppAIConfigCaller(ctx)
	if err != nil {
		return nil, err
	}
	owner, err := s.appAIConfigOwnerForCaller(
		ctx,
		caller,
		req.GetOwner(),
		accountservice.LocalAppOperationAppAIConfigRead,
	)
	if err != nil {
		return nil, err
	}
	rawSlotID := req.GetSlotId()
	slotID, err := aiconfig.NormalizeSlotID(rawSlotID)
	if err != nil {
		return nil, invalidAppAIConfigError()
	}
	if s == nil || s.aiConfigStore == nil {
		return nil, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	var config *runtimev1.AIConfig
	var revision string
	var found bool
	var selected aiconfig.RecordSnapshot
	if records, ok := s.aiConfigStore.(aiconfig.RecordStore); ok {
		selected, err = records.ReadRecord(ctx, caller.accountNamespace, owner, slotID, req.GetIncludeRecords())
		config, revision, found = selected.Config, selected.Revision(), selected.Record != nil
	} else {
		if slotID != aiconfig.DefaultSlotID || req.GetIncludeRecords() {
			return nil, appAIConfigPersistenceError(fmt.Errorf("slot records unavailable"))
		}
		config, revision, found, err = s.aiConfigStore.Get(ctx, caller.accountNamespace, owner)
		if found {
			selected.Record = &runtimev1.AppAIConfigRecord{SlotId: aiconfig.DefaultSlotID, Revision: revision}
		}
	}
	if contextErr := ctx.Err(); contextErr != nil {
		return nil, status.FromContextError(contextErr).Err()
	}
	if err != nil {
		return nil, appAIConfigStoreError(err)
	}
	if !found {
		response := &runtimev1.GetAppAIConfigResponse{Revision: revision}
		if req.GetIncludeRecords() {
			response.Directory = &runtimev1.AppAIConfigDirectory{Records: selected.Records}
		}
		return response, nil
	}
	ctx = localexecution.WithReadProjection(ctx)
	effective := s.projectAppAIConfigEffectiveSelections(ctx, caller.accountNamespace, config)
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	if _, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
		config = portableLocalAppAIConfigProjection(config)
	}
	response := &runtimev1.GetAppAIConfigResponse{Config: config, Revision: revision, EffectiveSelections: effective, Record: selected.Record}
	if req.GetIncludeRecords() {
		response.Directory = &runtimev1.AppAIConfigDirectory{Records: selected.Records}
	}
	return response, nil
}

// @nimi-authority: definition.nimi.platform.core-protocol.ai-config
// OverwriteAppAIConfig atomically compare-and-swap replaces the complete
// slot-addressed AIConfig. Empty slot_id defaults to "main"; expected_revision
// "0" atomically creates an absent slot.
func (s *Service) OverwriteAppAIConfig(ctx context.Context, req *runtimev1.OverwriteAppAIConfigRequest) (*runtimev1.OverwriteAppAIConfigResponse, error) {
	caller, err := authenticatedAppAIConfigCaller(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil || req.GetConfig() == nil {
		return nil, invalidAppAIConfigError()
	}
	if !validAppAIConfigRevision(req.GetExpectedRevision()) {
		return nil, invalidAppAIConfigError()
	}
	slotID, err := aiconfig.NormalizeSlotID(req.GetSlotId())
	if err != nil {
		return nil, invalidAppAIConfigError()
	}
	owner, err := s.appAIConfigOwnerForCaller(
		ctx,
		caller,
		req.GetConfig().GetOwner(),
		accountservice.LocalAppOperationAppAIConfigOverwrite,
	)
	if err != nil {
		return nil, err
	}
	if owner.GetAccountDefault() != nil && slotID != aiconfig.DefaultSlotID {
		return nil, invalidAppAIConfigError()
	}
	input, ok := proto.Clone(req.GetConfig()).(*runtimev1.AIConfig)
	if !ok || input == nil {
		return nil, invalidAppAIConfigError()
	}
	input.Owner = owner
	canonical, err := aiconfig.Canonicalize(input)
	if err != nil {
		return nil, invalidAppAIConfigError()
	}
	if owner.GetApp() != nil {
		effectivePolicy, policyErr := s.effectiveRoutePolicyConstraint(
			ctx,
			owner.GetApp().GetAppId(),
			slotID,
			runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED,
		)
		if policyErr != nil {
			return nil, policyErr
		}
		if effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
			for _, capability := range canonical.GetCapabilities() {
				if capability.GetLocal() == nil {
					return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
				}
			}
		}
	}
	if s == nil || s.aiConfigStore == nil {
		return nil, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	if err := s.validateChangedAppAIConfigResourceReferences(ctx, caller.accountNamespace, owner, slotID, canonical); err != nil {
		return nil, err
	}
	var committedConfig *runtimev1.AIConfig
	var revision string
	var committed bool
	var metadata *runtimev1.AppAIConfigRecord
	if records, ok := s.aiConfigStore.(aiconfig.RecordStore); ok {
		result, ok, e := records.OverwriteSlot(ctx, caller.accountNamespace, slotID, req.GetExpectedRevision(), canonical)
		committedConfig, revision, metadata, committed, err = result.Config, result.Revision(), result.Record, ok, e
	} else {
		if slotID != aiconfig.DefaultSlotID {
			return nil, appAIConfigPersistenceError(fmt.Errorf("slot records unavailable"))
		}
		committedConfig, revision, committed, err = s.aiConfigStore.Overwrite(ctx, caller.accountNamespace, req.GetExpectedRevision(), canonical)
		if committed {
			metadata = &runtimev1.AppAIConfigRecord{SlotId: aiconfig.DefaultSlotID, Revision: revision}
		}
	}
	if err != nil {
		return nil, appAIConfigStoreError(err)
	}
	if _, localApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); localApp {
		committedConfig = portableLocalAppAIConfigProjection(committedConfig)
	}
	response := &runtimev1.OverwriteAppAIConfigResponse{
		Config: committedConfig, Revision: revision, Committed: committed, Record: metadata,
	}
	if !committed {
		response.ReasonCode = runtimev1.ReasonCode_AI_CONFIG_REVISION_CONFLICT
	}
	return response, nil
}

// SeedAppAIConfigFromAccountDefault atomically seeds absent App AIConfig slots
// from the caller's account-scoped AIConfigAccountDefaultOwner without ever
// overwriting existing slots or seeding Cloud/External intents into local-only slots.
func (s *Service) SeedAppAIConfigFromAccountDefault(
	ctx context.Context,
	req *runtimev1.SeedAppAIConfigFromAccountDefaultRequest,
) (*runtimev1.SeedAppAIConfigFromAccountDefaultResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	caller, err := authenticatedAppAIConfigCaller(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil {
		return nil, invalidAppAIConfigError()
	}
	owner, err := s.appAIConfigOwnerForCaller(
		ctx,
		caller,
		req.GetOwner(),
		accountservice.LocalAppOperationAppAIConfigSeedFromAccountDefault,
	)
	if err != nil {
		return nil, err
	}
	targetAppID, err := exactAppAIConfigOwner(owner)
	if err != nil {
		return nil, invalidAppAIConfigError()
	}
	if s == nil || s.aiConfigStore == nil {
		return nil, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	records, ok := s.aiConfigStore.(aiconfig.RecordStore)
	if !ok {
		return nil, appAIConfigPersistenceError(fmt.Errorf("slot records unavailable"))
	}

	type normalizedSeedSlot struct {
		slotID        string
		capabilities  []string
		localOnly     bool
	}
	seenSlots := make(map[string]struct{}, len(req.GetSlots()))
	specs := make([]normalizedSeedSlot, 0, len(req.GetSlots()))
	for _, spec := range req.GetSlots() {
		if spec == nil {
			return nil, invalidAppAIConfigError()
		}
		slotID, err := aiconfig.NormalizeSlotID(spec.GetSlotId())
		if err != nil {
			return nil, invalidAppAIConfigError()
		}
		if _, dup := seenSlots[slotID]; dup {
			return nil, invalidAppAIConfigError()
		}
		seenSlots[slotID] = struct{}{}
		effectivePolicy, err := s.effectiveRoutePolicyConstraint(ctx, targetAppID, slotID, spec.GetRoutePolicy())
		if err != nil {
			return nil, invalidAppAIConfigError()
		}
		seenCaps := make(map[string]struct{}, len(spec.GetCapabilityContracts()))
		caps := make([]string, 0, len(spec.GetCapabilityContracts()))
		for _, capContract := range spec.GetCapabilityContracts() {
			if capContract == "" || strings.TrimSpace(capContract) != capContract || !aicapabilities.IsCanonicalCatalogCapability(capContract) {
				return nil, invalidAppAIConfigError()
			}
			if _, dup := seenCaps[capContract]; dup {
				return nil, invalidAppAIConfigError()
			}
			seenCaps[capContract] = struct{}{}
			caps = append(caps, capContract)
		}
		specs = append(specs, normalizedSeedSlot{
			slotID:       slotID,
			capabilities: caps,
			localOnly:    effectivePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		})
	}
	if len(specs) == 0 {
		return &runtimev1.SeedAppAIConfigFromAccountDefaultResponse{}, nil
	}

	accountDefaultSnap, err := records.ReadRecord(ctx, caller.accountNamespace, aiconfig.AccountDefaultOwner(), aiconfig.DefaultSlotID, false)
	if err != nil {
		return nil, appAIConfigStoreError(err)
	}
	defaultsByCap := make(map[string]*runtimev1.AIConfigCapabilityIntent)
	var allDefaultCaps []*runtimev1.AIConfigCapabilityIntent
	if accountDefaultSnap.Config != nil {
		for _, item := range accountDefaultSnap.Config.GetCapabilities() {
			defaultsByCap[item.GetCapabilityContract()] = item
			allDefaultCaps = append(allDefaultCaps, item)
		}
	}

	existingSnap, err := records.ReadRecord(ctx, caller.accountNamespace, owner, aiconfig.DefaultSlotID, true)
	if err != nil {
		return nil, appAIConfigStoreError(err)
	}
	existingSlots := make(map[string]struct{}, len(existingSnap.Records))
	for _, rec := range existingSnap.Records {
		existingSlots[rec.GetSlotId()] = struct{}{}
	}

	entries := make(map[string]*runtimev1.AIConfig)
	missing := make([]string, 0)
	for _, spec := range specs {
		if _, exists := existingSlots[spec.slotID]; exists {
			continue
		}
		var seededCaps []*runtimev1.AIConfigCapabilityIntent
		if len(spec.capabilities) > 0 {
			for _, capContract := range spec.capabilities {
				candidate, ok := defaultsByCap[capContract]
				if !ok || candidate == nil {
					continue
				}
				if spec.localOnly && candidate.GetLocal() == nil {
					continue
				}
				if cloned, ok := proto.Clone(candidate).(*runtimev1.AIConfigCapabilityIntent); ok && cloned != nil {
					seededCaps = append(seededCaps, cloned)
				}
			}
		} else {
			for _, candidate := range allDefaultCaps {
				if candidate == nil {
					continue
				}
				if spec.localOnly && candidate.GetLocal() == nil {
					continue
				}
				if cloned, ok := proto.Clone(candidate).(*runtimev1.AIConfigCapabilityIntent); ok && cloned != nil {
					seededCaps = append(seededCaps, cloned)
				}
			}
		}
		if len(seededCaps) == 0 {
			missing = append(missing, spec.slotID)
			continue
		}
		entries[spec.slotID] = &runtimev1.AIConfig{
			Owner:        owner,
			Capabilities: seededCaps,
		}
	}

	var seeded []string
	if len(entries) > 0 {
		seeded, _, err = records.SeedMissingSlots(ctx, caller.accountNamespace, owner, entries)
		if err != nil {
			return nil, appAIConfigStoreError(err)
		}
	}
	sort.Strings(seeded)
	sort.Strings(missing)
	return &runtimev1.SeedAppAIConfigFromAccountDefaultResponse{
		SeededSlots:  seeded,
		MissingSlots: missing,
	}, nil
}

// DeleteAppAIConfigSlot atomically deletes an App-owned AIConfig slot at its
// expected revision.
func (s *Service) DeleteAppAIConfigSlot(
	ctx context.Context,
	req *runtimev1.DeleteAppAIConfigSlotRequest,
) (*runtimev1.DeleteAppAIConfigSlotResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	caller, err := authenticatedAppAIConfigCaller(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil || !aiconfig.ValidSlotID(req.GetSlotId()) ||
		!validAppAIConfigRevision(req.GetExpectedRevision()) || req.GetExpectedRevision() == aiconfig.InitialRevision {
		return nil, invalidAppAIConfigError()
	}
	owner, err := s.appAIConfigOwnerForCaller(
		ctx,
		caller,
		req.GetOwner(),
		accountservice.LocalAppOperationAppAIConfigSlotDelete,
	)
	if err != nil {
		return nil, err
	}
	if _, err := exactAppAIConfigOwner(owner); err != nil {
		return nil, invalidAppAIConfigError()
	}
	if s == nil || s.aiConfigStore == nil {
		return nil, appAIConfigPersistenceError(fmt.Errorf("AIConfig store is unavailable"))
	}
	records, ok := s.aiConfigStore.(aiconfig.RecordStore)
	if !ok {
		return nil, appAIConfigPersistenceError(fmt.Errorf("slot records unavailable"))
	}
	current, deleted, err := records.DeleteSlot(ctx, caller.accountNamespace, owner, req.GetSlotId(), req.GetExpectedRevision())
	if err != nil {
		return nil, appAIConfigStoreError(err)
	}
	if !deleted {
		return &runtimev1.DeleteAppAIConfigSlotResponse{
			Deleted:    false,
			Revision:   current.Revision(),
			ReasonCode: runtimev1.ReasonCode_AI_CONFIG_REVISION_CONFLICT,
		}, nil
	}
	return &runtimev1.DeleteAppAIConfigSlotResponse{
		Deleted:  true,
		Revision: aiconfig.InitialRevision,
	}, nil
}

func validAppAIConfigRevision(value string) bool {
	if value == "" || (len(value) > 1 && value[0] == '0') {
		return false
	}
	_, err := strconv.ParseUint(value, 10, 64)
	return err == nil
}

func portableLocalAppAIConfigProjection(config *runtimev1.AIConfig) *runtimev1.AIConfig {
	projected, _ := proto.Clone(config).(*runtimev1.AIConfig)
	return projected
}

func (s *Service) appAIConfigOwnerForCaller(
	ctx context.Context,
	caller appAIConfigCaller,
	asserted *runtimev1.AIConfigOwner,
	expectedLocalOperation accountservice.LocalAppOperation,
) (*runtimev1.AIConfigOwner, error) {
	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		if decision.Operation != expectedLocalOperation ||
			decision.AccountID != caller.accountNamespace || decision.AppID != caller.appID {
			return nil, unauthorizedAppAIConfigCallerError()
		}
		// The protected Local App carrier is intentionally owner-free. Accepting
		// even a matching caller assertion would expose a second identity input.
		if asserted != nil {
			return nil, invalidAppAIConfigError()
		}
		return derivedAppAIConfigOwner(caller.appID), nil
	}

	if asserted.GetAccountDefault() != nil {
		if !caller.managesAppOwners {
			return nil, unauthorizedAppAIConfigCallerError()
		}
		return aiconfig.AccountDefaultOwner(), nil
	}

	requestedAppID, err := exactAppAIConfigOwner(asserted)
	if err != nil {
		return nil, invalidAppAIConfigError()
	}
	if requestedAppID == caller.appID {
		return asserted, nil
	}
	if !caller.managesAppOwners {
		return nil, unauthorizedAppAIConfigCallerError()
	}
	authorizedAppID, ok := protectedprincipal.AuthorizedAppOwnerDecisionFromContext(ctx)
	if !ok || authorizedAppID != requestedAppID {
		return nil, unauthorizedAppAIConfigCallerError()
	}
	return asserted, nil
}

func derivedAppAIConfigOwner(appID string) *runtimev1.AIConfigOwner {
	return &runtimev1.AIConfigOwner{
		Owner: &runtimev1.AIConfigOwner_App{
			App: &runtimev1.AIConfigAppOwner{AppId: appID},
		},
	}
}

func authenticatedAppAIConfigCaller(ctx context.Context) (appAIConfigCaller, error) {
	var caller appAIConfigCaller
	bound := false

	if attached, exists := protectedprincipal.AttachedToContext(ctx); exists {
		principal, valid := protectedprincipal.FromContext(ctx)
		if !valid || principal != attached {
			return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
		}
		candidate, valid := exactAppAIConfigCaller(principal.AccountID, principal.AppID)
		if !valid {
			return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
		}
		caller = candidate
		caller.managesAppOwners = principal.IsRuntimeOwnerManager()
		bound = true
	}

	if decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); ok {
		candidate, valid := exactAppAIConfigCaller(decision.AccountID, decision.AppID)
		if !valid {
			return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
		}
		if bound && (candidate.accountNamespace != caller.accountNamespace || candidate.appID != caller.appID) {
			return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
		}
		// A formal self App decision is authoritative for this operation and
		// must not inherit Desktop's projected-owner manager privilege.
		caller = candidate
		bound = true
	}

	if !bound {
		return appAIConfigCaller{}, unauthorizedAppAIConfigCallerError()
	}
	return caller, nil
}

func exactAppAIConfigCaller(accountNamespace string, appID string) (appAIConfigCaller, bool) {
	if !exactNonEmptyCallerIdentity(accountNamespace) || !exactNonEmptyCallerIdentity(appID) {
		return appAIConfigCaller{}, false
	}
	return appAIConfigCaller{accountNamespace: accountNamespace, appID: appID}, true
}

func exactAppAIConfigOwner(owner *runtimev1.AIConfigOwner) (string, error) {
	if owner == nil {
		return "", fmt.Errorf("AIConfig owner is required")
	}
	typed, ok := owner.GetOwner().(*runtimev1.AIConfigOwner_App)
	if !ok || typed.App == nil || !exactNonEmptyCallerIdentity(typed.App.GetAppId()) {
		return "", fmt.Errorf("AIConfig owner must be one exact App")
	}
	return typed.App.GetAppId(), nil
}

func exactNonEmptyCallerIdentity(value string) bool {
	if value == "" || strings.TrimSpace(value) != value {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func invalidAppAIConfigError() error {
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
}

func unauthorizedAppAIConfigCallerError() error {
	return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
}

func appAIConfigPersistenceError(cause error) error {
	return grpcerr.WrapWithReasonCode(
		codes.Internal,
		runtimev1.ReasonCode_AI_CONFIG_PERSISTENCE_UNAVAILABLE,
		cause,
		grpcerr.ReasonOptions{},
	)
}

func appAIConfigStoreError(cause error) error {
	if errors.Is(cause, aiconfig.ErrRecordInvalid) {
		return invalidAppAIConfigError()
	}
	if errors.Is(cause, aiconfig.ErrRecordMissing) {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
	}
	if errors.Is(cause, aiconfig.ErrInvalidPersistedConfig) {
		return grpcerr.WrapWithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_CONFIG_INVALID,
			cause,
			grpcerr.ReasonOptions{},
		)
	}
	return appAIConfigPersistenceError(cause)
}
