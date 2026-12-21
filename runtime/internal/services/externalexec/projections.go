package externalexec

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

const (
	discoveryCacheTTL   = 15 * time.Second
	maxSafeJSIntegerU64 = uint64(9007199254740991)
)

// ResolvedExecution holds the validated endpoint and target definition resolved
// at execution admission time for services/ai and services/runtimeagent.
type ResolvedExecution struct {
	Executor   ExecutorRecord
	Endpoint   externalexec.ResolvedEndpoint
	Target     *TargetRecord
	Discovered *externalexec.DiscoveredTarget
	FromCache  bool
}

type discoveryCacheKey struct {
	executorID string
	generation uint64
}

type discoveryCacheEntry struct {
	targets      []externalexec.DiscoveredTarget
	discoveredAt time.Time
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-app-isolation
// ListExecutorProjections returns safe consumer-facing projections for all
// ExternalExecutors owned by accountID. It never exposes base_url, raw IP
// addresses, Bearer tokens, or raw ComfyUI workflow graphs.
func (s *Service) ListExecutorProjections(accountID string) ([]*runtimev1.AIConfigExternalExecutorProjection, error) {
	projections, _, err := s.ListExecutorProjectionsForCapability(accountID, "", "", 0)
	return projections, err
}

// ListExecutorProjectionsForCapability returns safe consumer-facing executor
// projections filtered by optional capabilityContract and search query.
// Search matches only safe display_name and adapter_kind (never base_url).
func (s *Service) ListExecutorProjectionsForCapability(
	accountID string,
	capabilityContract string,
	search string,
	limit int,
) ([]*runtimev1.AIConfigExternalExecutorProjection, bool, error) {
	accountID = strings.TrimSpace(accountID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	searchLower := strings.ToLower(strings.TrimSpace(search))
	if accountID == "" {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if capabilityContract != "" && !aicapabilities.IsCanonicalCatalogCapability(capabilityContract) {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	records, err := s.store.ListExecutors(accountID)
	if err != nil {
		return nil, false, s.internalError("list_executor_projections", err)
	}
	out := make([]*runtimev1.AIConfigExternalExecutorProjection, 0, len(records))
	for _, rec := range records {
		if capabilityContract != "" && !adapterSupportsCapability(rec.AdapterKind, capabilityContract) {
			continue
		}
		if searchLower != "" {
			haystack := strings.ToLower(rec.DisplayName + " " + string(rec.AdapterKind))
			if !strings.Contains(haystack, searchLower) {
				continue
			}
		}
		out = append(out, executorRecordToSafeProjection(rec))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].GetDisplayName() != out[j].GetDisplayName() {
			return out[i].GetDisplayName() < out[j].GetDisplayName()
		}
		return out[i].GetExecutorRef() < out[j].GetExecutorRef()
	})
	if limit > 0 && len(out) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-app-isolation
// ListTargetProjections returns safe consumer-facing target projections for an
// account (optionally scoped to executorID and capabilityContract). It never
// exposes base_url, raw IP addresses, Bearer tokens, or raw ComfyUI workflow graphs.
func (s *Service) ListTargetProjections(
	ctx context.Context,
	accountID string,
	executorID string,
	capabilityContract string,
) ([]*runtimev1.AIConfigExternalTargetProjection, error) {
	projections, _, err := s.ListTargetProjectionsFiltered(ctx, accountID, executorID, capabilityContract, "", 0)
	return projections, err
}

// ListTargetProjectionsFiltered returns safe consumer-facing target projections
// with optional search filtering and result limit.
func (s *Service) ListTargetProjectionsFiltered(
	ctx context.Context,
	accountID string,
	executorID string,
	capabilityContract string,
	search string,
	limit int,
) ([]*runtimev1.AIConfigExternalTargetProjection, bool, error) {
	accountID = strings.TrimSpace(accountID)
	executorID = strings.TrimSpace(executorID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	searchLower := strings.ToLower(strings.TrimSpace(search))
	if accountID == "" {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if capabilityContract != "" && !aicapabilities.IsCanonicalCatalogCapability(capabilityContract) {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	var executors []ExecutorRecord
	if executorID != "" {
		rec, found, err := s.store.GetExecutor(accountID, executorID)
		if err != nil {
			return nil, false, s.internalError("list_target_projections.load_executor", err)
		}
		if !found {
			return nil, false, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
		executors = []ExecutorRecord{rec}
	} else {
		var err error
		executors, err = s.store.ListExecutors(accountID)
		if err != nil {
			return nil, false, s.internalError("list_target_projections.list_executors", err)
		}
	}

	execByID := make(map[string]ExecutorRecord, len(executors))
	for _, rec := range executors {
		execByID[rec.ExecutorID] = rec
	}

	out := make([]*runtimev1.AIConfigExternalTargetProjection, 0)

	// Saved targets (ComfyUI workflows).
	savedTargets, err := s.store.ListTargets(accountID, executorID, capabilityContract)
	if err != nil {
		return nil, false, s.internalError("list_target_projections.list_targets", err)
	}
	for _, target := range savedTargets {
		execRec, ok := execByID[target.ExecutorID]
		if !ok {
			continue
		}
		if searchLower != "" {
			haystack := strings.ToLower(target.DisplayName + " " + target.TargetID + " " + target.CapabilityContract)
			if !strings.Contains(haystack, searchLower) {
				continue
			}
		}
		out = append(out, savedTargetToSafeProjection(execRec, target))
	}

	// Live-discovered targets (Ollama models) for active executors with registered inspector.
	for _, execRec := range executors {
		if execRec.AdapterKind != externalexec.AdapterOllama {
			continue
		}
		if capabilityContract != "" && !adapterSupportsCapability(execRec.AdapterKind, capabilityContract) {
			continue
		}
		state, _ := executorEffectiveState(execRec)
		if state != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
			continue
		}
		discovered, _, discErr := s.discoverTargetsForExecutor(ctx, execRec, false)
		if discErr != nil {
			if executorID != "" {
				return nil, false, discErr
			}
			continue
		}
		for _, item := range discovered {
			if capabilityContract != "" && item.CapabilityContract != capabilityContract {
				continue
			}
			proj := discoveredTargetToSafeProjection(execRec, item)
			if proj == nil {
				continue
			}
			if searchLower != "" {
				haystack := strings.ToLower(proj.GetDisplayName() + " " + proj.GetTargetRef() + " " + proj.GetModelName())
				if !strings.Contains(haystack, searchLower) {
					continue
				}
			}
			out = append(out, proj)
		}
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].GetDisplayName() != out[j].GetDisplayName() {
			return out[i].GetDisplayName() < out[j].GetDisplayName()
		}
		if out[i].GetExecutorRef() != out[j].GetExecutorRef() {
			return out[i].GetExecutorRef() < out[j].GetExecutorRef()
		}
		return out[i].GetTargetRef() < out[j].GetTargetRef()
	})
	if limit > 0 && len(out) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}

// ProjectEffectiveSelection projects one committed AIConfig External intent
// (executorRef + targetRef) into a safe consumer-facing resource projection
// without exposing base_url, raw IP, credentials, or raw workflow graphs.
//
// Wire contract invariant (matching projectCloudEffectiveSelection and
// kit/shell/protected-local app_ai_config.rs):
//   - Returns nil resource whenever the executor or target cannot be completely
//     resolved into valid READY/BLOCKED projections (for example: missing
//     executor, missing target, discovery unavailable, store error, or invalid
//     capability mismatch).
//   - Whenever a non-nil AIConfigExternalResourceProjection is returned, BOTH
//     Executor and Target are complete valid projections with non-empty
//     display_name, valid adapter_kind/locality, and state strictly in {READY, BLOCKED}.
func (s *Service) ProjectEffectiveSelection(
	ctx context.Context,
	accountID string,
	executorRef string,
	targetRef string,
	capabilityContract string,
) (*runtimev1.AIConfigExternalResourceProjection, runtimev1.AIConfigEffectiveState, []string) {
	executorRef = strings.TrimSpace(executorRef)
	targetRef = strings.TrimSpace(targetRef)
	capabilityContract = strings.TrimSpace(capabilityContract)

	if executorRef == "" || targetRef == "" || (capabilityContract != "" && !aicapabilities.IsCanonicalCatalogCapability(capabilityContract)) {
		return nil,
			runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED,
			[]string{runtimev1.ReasonCode_AI_CONFIG_INVALID.String()}
	}

	execRec, found, err := s.store.GetExecutor(accountID, executorRef)
	if err != nil {
		return nil,
			runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE,
			[]string{runtimev1.ReasonCode_AI_PROVIDER_INTERNAL.String()}
	}
	if !found {
		return nil,
			runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING,
			[]string{runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND.String()}
	}

	if capabilityContract != "" && !adapterSupportsCapability(execRec.AdapterKind, capabilityContract) {
		return nil,
			runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED,
			[]string{runtimev1.ReasonCode_AI_CONFIG_INVALID.String()}
	}

	execProj := executorRecordToSafeProjection(execRec)

	if execRec.AdapterKind.IsComfy() {
		targetRec, targetFound, targetErr := s.store.GetTarget(accountID, execRec.ExecutorID, targetRef)
		if targetErr != nil {
			return nil,
				runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE,
				[]string{runtimev1.ReasonCode_AI_PROVIDER_INTERNAL.String()}
		}
		if !targetFound {
			return nil,
				runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING,
				[]string{runtimev1.ReasonCode_AI_MODEL_NOT_FOUND.String()}
		}
		if capabilityContract != "" && targetRec.CapabilityContract != capabilityContract {
			return nil,
				runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED,
				[]string{runtimev1.ReasonCode_AI_CONFIG_INVALID.String()}
		}
		targetProj := savedTargetToSafeProjection(execRec, targetRec)
		return &runtimev1.AIConfigExternalResourceProjection{Executor: execProj, Target: targetProj},
			targetProj.GetState(),
			append([]string(nil), targetProj.GetReasons()...)
	}

	// Ollama live target projection.
	if execProj.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		if capabilityContract == "" {
			return nil, execProj.GetState(), append([]string(nil), execProj.GetReasons()...)
		}
		var snapPtr *externalexec.OllamaModelSnapshot
		if snap, ok, snapErr := s.store.GetAccountOllamaSnapshot(accountID, execRec.ExecutorID, targetRef); snapErr == nil && ok {
			snapCopy := snap.Clone()
			snapPtr = &snapCopy
		}
		targetProj := &runtimev1.AIConfigExternalTargetProjection{
			ExecutorRef:        execRec.ExecutorID,
			TargetRef:          targetRef,
			DisplayName:        targetRef,
			CapabilityContract: capabilityContract,
			AdapterKind:        execRec.AdapterKind.Proto(),
			Locality:           execRec.Locality.Proto(),
			ModelName:          targetRef,
			State:              execProj.GetState(),
			Reasons:            append([]string(nil), execProj.GetReasons()...),
			VerificationState:  runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED,
		}
		if snapPtr != nil {
			targetProj.ContentSha256 = strings.TrimSpace(snapPtr.Digest)
			if snapPtr.ContextLength > 0 && snapPtr.ContextLength <= maxSafeJSIntegerU64 {
				v := snapPtr.ContextLength
				targetProj.ContextLength = &v
			}
			if capabilityContract == aicapabilities.TextEmbed && snapPtr.EmbeddingLength > 0 {
				v := snapPtr.EmbeddingLength
				targetProj.EmbeddingDimensions = &v
			}
		}
		if profile, verifyState, profErr := externalexec.DeriveOllamaCapabilityProfileFromSnapshot(capabilityContract, snapPtr); profErr == nil && profile != nil {
			targetProj.VerificationState = verifyState.ToProto()
			targetProj.CapabilityProfile = profile.ToProto()
		}
		return &runtimev1.AIConfigExternalResourceProjection{Executor: execProj, Target: targetProj},
			execProj.GetState(),
			append([]string(nil), execProj.GetReasons()...)
	}

	discovered, _, discErr := s.discoverTargetsForExecutor(ctx, execRec, false)
	if discErr != nil {
		reason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		if extracted, ok := grpcerr.ExtractReasonCode(discErr); ok {
			reason = extracted
		}
		return nil,
			runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE,
			[]string{reason.String()}
	}
	if match := findDiscoveredTarget(discovered, targetRef, capabilityContract); match != nil {
		targetProj := discoveredTargetToSafeProjection(execRec, *match)
		if targetProj != nil {
			return &runtimev1.AIConfigExternalResourceProjection{Executor: execProj, Target: targetProj},
				targetProj.GetState(),
				append([]string(nil), targetProj.GetReasons()...)
		}
	}
	return nil,
		runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING,
		[]string{runtimev1.ReasonCode_AI_MODEL_NOT_FOUND.String()}
}

// ValidateAIConfigSelection validates an AIConfigExternalIntent at OverwriteAppAIConfig time.
func (s *Service) ValidateAIConfigSelection(
	ctx context.Context,
	accountID string,
	executorRef string,
	targetRef string,
	capabilityContract string,
) error {
	accountID = strings.TrimSpace(accountID)
	executorRef = strings.TrimSpace(executorRef)
	targetRef = strings.TrimSpace(targetRef)
	capabilityContract = strings.TrimSpace(capabilityContract)
	if accountID == "" || executorRef == "" || targetRef == "" || !aicapabilities.IsCanonicalCatalogCapability(capabilityContract) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	execRec, found, err := s.store.GetExecutor(accountID, executorRef)
	if err != nil {
		return s.internalError("validate_ai_config_selection", err)
	}
	if !found {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if !adapterSupportsCapability(execRec.AdapterKind, capabilityContract) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if execRec.AdapterKind.IsComfy() {
		targetRec, targetFound, targetErr := s.store.GetTarget(accountID, execRec.ExecutorID, targetRef)
		if targetErr != nil {
			return s.internalError("validate_ai_config_selection.target", targetErr)
		}
		if !targetFound {
			return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
		}
		if targetRec.CapabilityContract != capabilityContract {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		return nil
	}
	// For Ollama live targets, reject control chars in model name.
	if strings.ContainsAny(targetRef, "\r\n\t") {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return nil
}

// ResolveForCapabilityExecution verifies account ownership and active status,
// validates the endpoint under its locality policy, opens any optional Bearer
// credential, and resolves the exact target definition matching capabilityContract
// (filtering both saved ComfyUI targets and multi-capability live Ollama targets).
func (s *Service) ResolveForCapabilityExecution(
	ctx context.Context,
	accountID string,
	executorID string,
	targetID string,
	capabilityContract string,
) (*ResolvedExecution, error) {
	accountID = strings.TrimSpace(accountID)
	executorID = strings.TrimSpace(executorID)
	targetID = strings.TrimSpace(targetID)
	capabilityContract = strings.TrimSpace(capabilityContract)
	if accountID == "" || executorID == "" || targetID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if capabilityContract != "" && !aicapabilities.IsCanonicalCatalogCapability(capabilityContract) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	rec, token, err := s.store.CaptureEndpoint(accountID, executorID)
	if err != nil {
		if errors.Is(err, ErrExecutorNotFound) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
		if _, typed := grpcerr.ExtractReasonCode(err); typed {
			return nil, err
		}
		return nil, s.internalError("resolve_for_execution.load_executor", err)
	}
	if rec.Status != externalexec.StatusActive {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	}
	if capabilityContract != "" && !adapterSupportsCapability(rec.AdapterKind, capabilityContract) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	normalizedOrigin, err := externalexec.ValidateBaseURLForDispatch(ctx, s.resolver, nil, rec.Locality, rec.BaseURL)
	if err != nil {
		return nil, err
	}

	ep := externalexec.ResolvedEndpoint{
		ExecutorID:  rec.ExecutorID,
		AdapterKind: rec.AdapterKind,
		Locality:    rec.Locality,
		BaseURL:     normalizedOrigin,
		AuthKind:    rec.AuthKind,
		BearerToken: token,
		Generation:  rec.Generation,
	}

	if rec.AdapterKind.IsComfy() {
		target, found, targetErr := s.store.GetTarget(accountID, rec.ExecutorID, targetID)
		if targetErr != nil {
			return nil, s.internalError("resolve_for_execution.load_target", targetErr)
		}
		if !found {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
		}
		if capabilityContract != "" && target.CapabilityContract != capabilityContract {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		targetCopy := target.Clone()
		return &ResolvedExecution{
			Executor: rec,
			Endpoint: ep,
			Target:   &targetCopy,
		}, nil
	}

	return s.resolveDiscoveredTarget(ctx, rec, ep, targetID, capabilityContract)
}

// RefreshCapturedTarget verifies a changed embedding digest against the same
// endpoint and credential generation that produced the response.
func (s *Service) RefreshCapturedTarget(ctx context.Context, resolved *ResolvedExecution) (*ResolvedExecution, error) {
	rec, ep := resolved.Executor, resolved.Endpoint
	if _, err := s.CheckExecutionAccess(rec.OwnerAccountID, ep.ExecutorID, ep.Generation); err != nil {
		return nil, err
	}
	return s.resolveDiscoveredTarget(ctx, rec, ep, resolved.Discovered.TargetID, resolved.Discovered.CapabilityContract)
}

func (s *Service) resolveDiscoveredTarget(ctx context.Context, rec ExecutorRecord, ep externalexec.ResolvedEndpoint, targetID, capabilityContract string) (*ResolvedExecution, error) {
	discovered, _, fromCache, err := s.discoverTargetsWithEndpoint(ctx, rec, ep, false)
	if err != nil {
		return nil, err
	}
	if match := findDiscoveredTarget(discovered, targetID, capabilityContract); match != nil {
		return &ResolvedExecution{Executor: rec, Endpoint: ep, Discovered: match, FromCache: fromCache}, nil
	}
	refreshed, refreshErr := s.inspectTargets(ctx, rec.OwnerAccountID, ep, targetID)
	if refreshErr != nil {
		return nil, refreshErr
	}

	if match := findDiscoveredTarget(refreshed, targetID, capabilityContract); match != nil {
		return &ResolvedExecution{
			Executor:   rec,
			Endpoint:   ep,
			Discovered: match,
			FromCache:  false,
		}, nil
	}
	return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
}

// LookupOllamaEmbeddingSnapshot returns the persisted versioned
// (digest, embedding_length) snapshot for an account-owned Ollama executor and
// model strictly from local state without making any outbound network calls
// (D-08 / Cognition Memory DescribeMemoryEmbedding).
func (s *Service) LookupOllamaEmbeddingSnapshot(
	accountID string,
	executorID string,
	modelName string,
) (externalexec.OllamaModelSnapshot, bool, error) {
	accountID = strings.TrimSpace(accountID)
	executorID = strings.TrimSpace(executorID)
	modelName = strings.TrimSpace(modelName)
	if accountID == "" || executorID == "" || modelName == "" {
		return externalexec.OllamaModelSnapshot{}, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return s.store.GetAccountOllamaSnapshot(accountID, executorID, modelName)
}

// ResolveOllamaEmbeddingSnapshotAccess atomically verifies execution access for
// an account-owned Ollama executor and reads its matching persisted
// (digest, embedding_length) snapshot under a single store lock, guaranteeing
// snapshot.ExecutorGeneration == executor.Generation with 0 outbound calls.
func (s *Service) ResolveOllamaEmbeddingSnapshotAccess(
	accountID string,
	executorID string,
	modelName string,
) (ExecutorRecord, externalexec.OllamaModelSnapshot, bool, error) {
	accountID = strings.TrimSpace(accountID)
	executorID = strings.TrimSpace(executorID)
	modelName = strings.TrimSpace(modelName)
	if accountID == "" || executorID == "" || modelName == "" {
		return ExecutorRecord{}, externalexec.OllamaModelSnapshot{}, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return s.store.CheckExecutionAccessAndOllamaSnapshot(accountID, executorID, modelName)
}

// InvalidateDiscoveryCache drops cached live target discovery entries for
// executorID so subsequent execution resolution re-inspects live metadata.
func (s *Service) InvalidateDiscoveryCache(executorID string) {
	if s == nil {
		return
	}
	trimmed := strings.TrimSpace(executorID)
	if trimmed == "" {
		return
	}
	s.invalidateDiscoveryCache(trimmed)
}

// CheckExecutionAccess checks ownership, active status, credential presence, and
// optional generation match for in-flight revocation / generation checks.
func (s *Service) CheckExecutionAccess(accountID, executorID string, expectedGeneration uint64) (ExecutorRecord, error) {
	return s.store.CheckExecutionAccess(accountID, executorID, expectedGeneration)
}

// BeginJobOutbound linearizes one outbound handoff against ExternalExecutor mutations.
func (s *Service) BeginJobOutbound(
	ctx context.Context,
	accountID, executorID string,
	expectedGeneration uint64,
	handoff func() error,
) error {
	return s.store.BeginJobOutbound(ctx, accountID, executorID, expectedGeneration, handoff)
}

func (s *Service) discoverTargetsForExecutor(
	ctx context.Context,
	rec ExecutorRecord,
	forceRefresh bool,
) ([]externalexec.DiscoveredTarget, time.Time, error) {
	capturedRec, token, err := s.store.CaptureEndpoint(rec.OwnerAccountID, rec.ExecutorID)
	if err != nil {
		if errors.Is(err, ErrExecutorNotFound) {
			return nil, time.Time{}, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
		if _, typed := grpcerr.ExtractReasonCode(err); typed {
			return nil, time.Time{}, err
		}
		return nil, time.Time{}, s.internalError("discover_targets.capture", err)
	}
	if capturedRec.Status != externalexec.StatusActive {
		return nil, time.Time{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	}
	normalizedOrigin, err := externalexec.ValidateBaseURLForDispatch(ctx, s.resolver, nil, capturedRec.Locality, capturedRec.BaseURL)
	if err != nil {
		return nil, time.Time{}, err
	}
	ep := externalexec.ResolvedEndpoint{
		ExecutorID:  capturedRec.ExecutorID,
		AdapterKind: capturedRec.AdapterKind,
		Locality:    capturedRec.Locality,
		BaseURL:     normalizedOrigin,
		AuthKind:    capturedRec.AuthKind,
		BearerToken: token,
		Generation:  capturedRec.Generation,
	}
	targets, discoveredAt, _, err := s.discoverTargetsWithEndpoint(ctx, capturedRec, ep, forceRefresh)
	return targets, discoveredAt, err
}

func (s *Service) discoverTargetsWithEndpoint(
	ctx context.Context,
	rec ExecutorRecord,
	ep externalexec.ResolvedEndpoint,
	forceRefresh bool,
) ([]externalexec.DiscoveredTarget, time.Time, bool, error) {
	key := discoveryCacheKey{executorID: rec.ExecutorID, generation: rec.Generation}
	now := s.store.now()
	if !forceRefresh {
		s.cacheMu.RLock()
		entry, ok := s.discoveryCache[key]
		s.cacheMu.RUnlock()
		if ok && now.Sub(entry.discoveredAt) < discoveryCacheTTL {
			return cloneDiscoveredTargets(entry.targets), entry.discoveredAt, true, nil
		}
	}

	targets, err := s.inspectTargets(ctx, rec.OwnerAccountID, ep, "")
	if err != nil {
		return nil, time.Time{}, false, err
	}
	discoveredAt := s.store.now()
	// Guard discovery cache write against concurrent UpdateExecutor / DeleteExecutor.
	if current, found, lookupErr := s.store.GetExecutor(rec.OwnerAccountID, rec.ExecutorID); lookupErr == nil && found && current.Generation == rec.Generation {
		s.cacheMu.Lock()
		if s.discoveryCache == nil {
			s.discoveryCache = make(map[discoveryCacheKey]discoveryCacheEntry)
		}
		s.discoveryCache[key] = discoveryCacheEntry{
			targets:      cloneDiscoveredTargets(targets),
			discoveredAt: discoveredAt,
		}
		s.cacheMu.Unlock()
	}
	return cloneDiscoveredTargets(targets), discoveredAt, false, nil
}

func (s *Service) inspectionContext(ctx context.Context, accountID string, ep externalexec.ResolvedEndpoint) context.Context {
	return externalexec.WithOutboundGate(ctx, func(step context.Context, handoff func() error) error {
		return s.BeginJobOutbound(step, accountID, ep.ExecutorID, ep.Generation, handoff)
	})
}

// inspectTargets bypasses the picker cache when capturing a specific model.
func (s *Service) inspectTargets(ctx context.Context, accountID string, ep externalexec.ResolvedEndpoint, targetID string) ([]externalexec.DiscoveredTarget, error) {
	inspector, ok := s.registry.Inspector(ep.AdapterKind)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}

	probeCtx, cancel := context.WithTimeout(ctx, executorProbeTimeout)
	defer cancel()

	probeCtx = s.inspectionContext(probeCtx, accountID, ep)
	observedAt := s.store.now().UTC()
	targets, err := inspector.DiscoverTargets(probeCtx, ep, targetID)
	if err != nil {
		if _, typed := grpcerr.ExtractReasonCode(err); typed {
			return nil, err
		}
		return nil, grpcerr.WrapWithReasonCode(
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			err,
			grpcerr.ReasonOptions{Message: "external target discovery failed"},
		)
	}
	if ep.AdapterKind == externalexec.AdapterOllama && len(targets) > 0 && s.store != nil && s.store.StateDir() != "" {
		s.persistDiscoveredOllamaSnapshots(accountID, ep.ExecutorID, ep.Generation, targets, observedAt)
	}
	return targets, nil
}

// RecordObservedOllamaEmbedSnapshot enriches an existing generation-matched
// persisted Ollama snapshot from an execution-time /api/embed observation ONLY
// when Digest matches and ObservedAt is monotonic. Stale pre-edit generations
// and mismatched digests are dropped cleanly.
func (s *Service) RecordObservedOllamaEmbedSnapshot(
	accountID string,
	executorID string,
	expectedGeneration uint64,
	modelName string,
	digest string,
	embeddingLength uint32,
) {
	if s == nil || s.store == nil || s.store.StateDir() == "" {
		return
	}
	modelName = strings.TrimSpace(modelName)
	digest = strings.TrimSpace(digest)
	if modelName == "" || digest == "" {
		return
	}
	snap := externalexec.OllamaModelSnapshot{
		SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
		ExecutorID:          strings.TrimSpace(executorID),
		ExecutorGeneration:  expectedGeneration,
		ModelName:           modelName,
		Digest:              digest,
		EmbeddingLength:     embeddingLength,
		CapabilityContracts: []string{aicapabilities.TextEmbed},
		ObservedAt:          s.store.now().UTC(),
	}
	if err := s.store.EnrichAccountOllamaSnapshot(accountID, executorID, expectedGeneration, snap); err != nil && !errors.Is(err, ErrStaleExecutorGeneration) {
		s.logger.Warn("failed to enrich observed ollama embed snapshot", "executor_id", executorID, "error", err)
	}
}

func (s *Service) persistDiscoveredOllamaSnapshots(
	accountID string,
	executorID string,
	expectedGeneration uint64,
	targets []externalexec.DiscoveredTarget,
	observedAt time.Time,
) {
	byModel := make(map[string]*externalexec.OllamaModelSnapshot)
	order := make([]string, 0)
	for _, tgt := range targets {
		if tgt.OllamaModel == nil {
			continue
		}
		modelName := strings.TrimSpace(tgt.OllamaModel.ModelName)
		if modelName == "" {
			modelName = strings.TrimSpace(tgt.TargetID)
		}
		canonical := externalexec.CanonicalOllamaModelName(modelName)
		digest := strings.TrimSpace(tgt.OllamaModel.Digest)
		if digest == "" {
			digest = strings.TrimSpace(tgt.ContentSHA256)
		}
		if canonical == "" || digest == "" {
			continue
		}
		snap, exists := byModel[canonical]
		if !exists {
			snap = &externalexec.OllamaModelSnapshot{
				SchemaVersion:      externalexec.OllamaModelSnapshotVersion,
				ExecutorID:         executorID,
				ExecutorGeneration: expectedGeneration,
				ModelName:          modelName,
				Digest:             digest,
				ObservedAt:         observedAt.UTC(),
			}
			byModel[canonical] = snap
			order = append(order, canonical)
		}
		if contract := strings.TrimSpace(tgt.CapabilityContract); contract != "" {
			already := false
			for _, existing := range snap.CapabilityContracts {
				if existing == contract {
					already = true
					break
				}
			}
			if !already {
				snap.CapabilityContracts = append(snap.CapabilityContracts, contract)
			}
		}
		if tgt.CapabilityContract == aicapabilities.TextGenerate {
			snap.Thinking = tgt.OllamaModel.Thinking.Clone()
		}
		if tgt.OllamaModel.ContextLength != nil && *tgt.OllamaModel.ContextLength > 0 && snap.ContextLength == 0 {
			snap.ContextLength = *tgt.OllamaModel.ContextLength
		}
		if tgt.CapabilityContract == aicapabilities.TextEmbed && tgt.OllamaModel.EmbeddingDimensions != nil && *tgt.OllamaModel.EmbeddingDimensions > 0 {
			snap.EmbeddingLength = *tgt.OllamaModel.EmbeddingDimensions
		}
	}
	if len(order) == 0 {
		return
	}
	sort.Strings(order)
	batch := make([]externalexec.OllamaModelSnapshot, 0, len(order))
	for _, k := range order {
		batch = append(batch, byModel[k].Clone())
	}
	if err := s.store.SaveAccountOllamaSnapshots(accountID, executorID, expectedGeneration, batch); err != nil && !errors.Is(err, ErrStaleExecutorGeneration) {
		s.logger.Warn("failed to persist ollama model snapshots", "executor_id", executorID, "error", err)
	}
}

func (s *Service) invalidateDiscoveryCache(executorID string) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	for k := range s.discoveryCache {
		if k.executorID == executorID {
			delete(s.discoveryCache, k)
		}
	}
}

func ollamaTargetNamesMatch(candidate, requested string) bool {
	c := strings.TrimSpace(candidate)
	r := strings.TrimSpace(requested)
	if c == "" || r == "" {
		return false
	}
	if c == r {
		return true
	}
	return externalexec.CanonicalOllamaModelName(c) == externalexec.CanonicalOllamaModelName(r)
}

func findDiscoveredTarget(
	targets []externalexec.DiscoveredTarget,
	targetID string,
	capabilityContract string,
) *externalexec.DiscoveredTarget {
	requested := strings.TrimSpace(targetID)
	for i := range targets {
		if capabilityContract != "" && strings.TrimSpace(targets[i].CapabilityContract) != capabilityContract {
			continue
		}
		if strings.TrimSpace(targets[i].TargetID) == requested {
			cp := cloneDiscoveredTarget(targets[i])
			return &cp
		}
		if targets[i].OllamaModel != nil && strings.TrimSpace(targets[i].OllamaModel.ModelName) == requested {
			cp := cloneDiscoveredTarget(targets[i])
			return &cp
		}
	}
	// Second pass: normalize standard Ollama names without explicit `:latest` tag.
	for i := range targets {
		if capabilityContract != "" && strings.TrimSpace(targets[i].CapabilityContract) != capabilityContract {
			continue
		}
		if targets[i].OllamaModel == nil {
			continue
		}
		if ollamaTargetNamesMatch(targets[i].TargetID, requested) || ollamaTargetNamesMatch(targets[i].OllamaModel.ModelName, requested) {
			cp := cloneDiscoveredTarget(targets[i])
			return &cp
		}
	}
	return nil
}

func cloneDiscoveredTargets(in []externalexec.DiscoveredTarget) []externalexec.DiscoveredTarget {
	out := make([]externalexec.DiscoveredTarget, len(in))
	for i, item := range in {
		out[i] = cloneDiscoveredTarget(item)
	}
	return out
}

func cloneDiscoveredTarget(item externalexec.DiscoveredTarget) externalexec.DiscoveredTarget {
	cp := item
	cp.SupportedFeatures = append([]string(nil), item.SupportedFeatures...)
	cp.Warnings = append([]string(nil), item.Warnings...)
	cp.OllamaModel = item.OllamaModel.Clone()
	cp.CapabilityProfile = item.CapabilityProfile.Clone()
	if len(item.TextBehaviors) > 0 {
		cp.TextBehaviors = make([]*runtimev1.TextBehaviorCapabilityProjection, len(item.TextBehaviors))
		for i, tb := range item.TextBehaviors {
			if tb != nil {
				cp.TextBehaviors[i], _ = proto.Clone(tb).(*runtimev1.TextBehaviorCapabilityProjection)
			}
		}
	}
	return cp
}

func adapterSupportsCapability(kind externalexec.AdapterKind, capabilityContract string) bool {
	switch kind {
	case externalexec.AdapterComfyUIServer, externalexec.AdapterComfyAPIV2:
		return capabilityContract == aicapabilities.ImageGenerate || capabilityContract == aicapabilities.VideoGenerate
	case externalexec.AdapterOllama:
		return capabilityContract == aicapabilities.TextGenerate || capabilityContract == aicapabilities.TextEmbed
	default:
		return false
	}
}

func executorEffectiveState(rec ExecutorRecord) (runtimev1.AIConfigEffectiveState, []string) {
	reasons := make([]string, 0, 2)
	if rec.Status != externalexec.StatusActive {
		reasons = append(reasons, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED.String())
	}
	if rec.AuthKind == externalexec.AuthBearerToken && !rec.HasCredential {
		reasons = append(reasons, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING.String())
	}
	if len(reasons) > 0 {
		return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED, reasons
	}
	return runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY, nil
}

func executorRecordToSafeProjection(rec ExecutorRecord) *runtimev1.AIConfigExternalExecutorProjection {
	state, reasons := executorEffectiveState(rec)
	displayName := strings.TrimSpace(rec.DisplayName)
	if displayName == "" {
		displayName = strings.TrimSpace(rec.ExecutorID)
	}
	return &runtimev1.AIConfigExternalExecutorProjection{
		ExecutorRef: strings.TrimSpace(rec.ExecutorID),
		DisplayName: displayName,
		AdapterKind: rec.AdapterKind.Proto(),
		Locality:    rec.Locality.Proto(),
		State:       state,
		Reasons:     reasons,
	}
}

func savedTargetToSafeProjection(execRec ExecutorRecord, target TargetRecord) *runtimev1.AIConfigExternalTargetProjection {
	state, reasons := executorEffectiveState(execRec)
	displayName := strings.TrimSpace(target.DisplayName)
	if displayName == "" {
		displayName = strings.TrimSpace(target.TargetID)
	}
	out := &runtimev1.AIConfigExternalTargetProjection{
		ExecutorRef:        strings.TrimSpace(execRec.ExecutorID),
		TargetRef:          strings.TrimSpace(target.TargetID),
		DisplayName:        displayName,
		CapabilityContract: strings.TrimSpace(target.CapabilityContract),
		AdapterKind:        execRec.AdapterKind.Proto(),
		Locality:           execRec.Locality.Proto(),
		SupportedFeatures:  trimmedNonEmptyStrings(target.SupportedFeatures),
		State:              state,
		Reasons:            reasons,
		ContentSha256:      strings.TrimSpace(target.ContentSHA256),
		VerificationState:  runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED,
	}
	if target.ComfyWorkflow != nil {
		if profile, verifyState, err := externalexec.DeriveComfyCapabilityProfile(
			execRec.AdapterKind,
			target.CapabilityContract,
			target.ComfyWorkflow.InputBindings,
			target.ComfyWorkflow.OutputBindings,
			target.SupportedFeatures,
		); err == nil && profile != nil {
			out.VerificationState = verifyState.ToProto()
			out.CapabilityProfile = profile.ToProto()
		}
	}
	return out
}

func discoveredTargetToSafeProjection(execRec ExecutorRecord, item externalexec.DiscoveredTarget) *runtimev1.AIConfigExternalTargetProjection {
	targetRef := strings.TrimSpace(item.TargetID)
	capabilityContract := strings.TrimSpace(item.CapabilityContract)
	if targetRef == "" || capabilityContract == "" {
		return nil
	}
	displayName := strings.TrimSpace(item.DisplayName)
	if displayName == "" {
		if item.OllamaModel != nil && strings.TrimSpace(item.OllamaModel.ModelName) != "" {
			displayName = strings.TrimSpace(item.OllamaModel.ModelName)
		} else {
			displayName = targetRef
		}
	}
	state, reasons := executorEffectiveState(execRec)
	verification := item.VerificationState.ToProto()
	if verification == runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED {
		verification = runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED
	}
	var projectedProfile *runtimev1.CapabilityProfile
	if item.CapabilityProfile != nil {
		if normalized, err := capabilitydriver.NormalizeCapabilityProfileSpec(item.CapabilityProfile); err == nil && normalized != nil {
			projectedProfile = normalized.ToProto()
		}
	} else if execRec.AdapterKind == externalexec.AdapterOllama {
		if derived, verifyState, err := externalexec.DeriveOllamaCapabilityProfile(capabilityContract, item.OllamaModel); err == nil && derived != nil {
			verification = verifyState.ToProto()
			projectedProfile = derived.ToProto()
		}
	}
	out := &runtimev1.AIConfigExternalTargetProjection{
		ExecutorRef:        strings.TrimSpace(execRec.ExecutorID),
		TargetRef:          targetRef,
		DisplayName:        displayName,
		CapabilityContract: capabilityContract,
		AdapterKind:        execRec.AdapterKind.Proto(),
		Locality:           execRec.Locality.Proto(),
		SupportedFeatures:  trimmedNonEmptyStrings(item.SupportedFeatures),
		State:              state,
		Reasons:            reasons,
		ContentSha256:      strings.TrimSpace(item.ContentSHA256),
		VerificationState:  verification,
		CapabilityProfile:  projectedProfile,
	}
	if item.OllamaModel != nil {
		out.ModelName = strings.TrimSpace(item.OllamaModel.ModelName)
		if item.OllamaModel.ContextLength != nil && *item.OllamaModel.ContextLength > 0 && *item.OllamaModel.ContextLength <= maxSafeJSIntegerU64 {
			v := *item.OllamaModel.ContextLength
			out.ContextLength = &v
		}
		if item.OllamaModel.EmbeddingDimensions != nil && *item.OllamaModel.EmbeddingDimensions > 0 {
			v := *item.OllamaModel.EmbeddingDimensions
			out.EmbeddingDimensions = &v
		}
	}
	return out
}

func trimmedNonEmptyStrings(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	out := make([]string, 0, len(values))
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
