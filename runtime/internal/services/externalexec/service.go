package externalexec

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/pagination"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	maxExternalExecutorsPerAccount = 64
	maxDisplayNameRunes            = 128
	executorProbeTimeout           = 30 * time.Second
)

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-app-isolation
// Service implements runtimev1.RuntimeExternalExecutorServiceServer for trusted
// Home management and exposes read-only projection and execution resolution
// helpers for services/ai and services/runtimeagent.
type Service struct {
	runtimev1.UnimplementedRuntimeExternalExecutorServiceServer

	logger   *slog.Logger
	store    *Store
	registry *externalexec.Registry
	audit    *auditlog.Store
	resolver externalexec.HostResolver

	cacheMu        sync.RWMutex
	discoveryCache map[discoveryCacheKey]discoveryCacheEntry
}

// ServiceOption configures optional Service collaborators (such as custom DNS resolver in tests).
type ServiceOption func(*Service)

// WithHostResolver injects a custom HostResolver for deterministic endpoint validation tests.
func WithHostResolver(resolver externalexec.HostResolver) ServiceOption {
	return func(s *Service) { s.resolver = resolver }
}

// New constructs a RuntimeExternalExecutorService backed by store, registry, and audit.
func New(
	logger *slog.Logger,
	store *Store,
	registry *externalexec.Registry,
	audit *auditlog.Store,
	options ...ServiceOption,
) *Service {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if registry == nil {
		registry = externalexec.NewRegistry()
	}
	svc := &Service{
		logger:         logger,
		store:          store,
		registry:       registry,
		audit:          audit,
		discoveryCache: make(map[discoveryCacheKey]discoveryCacheEntry),
	}
	for _, opt := range options {
		if opt != nil {
			opt(svc)
		}
	}
	return svc
}

// Store returns the underlying ExternalExecutor Store.
func (s *Service) Store() *Store {
	return s.store
}

// Registry returns the underlying externalexec.Registry.
func (s *Service) Registry() *externalexec.Registry {
	return s.registry
}

func (s *Service) CreateExternalExecutor(
	ctx context.Context,
	req *runtimev1.CreateExternalExecutorRequest,
) (*runtimev1.CreateExternalExecutorResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}

	displayName, err := validateDisplayName(req.GetDisplayName())
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	adapterKind, ok := externalexec.AdapterKindFromProto(req.GetAdapterKind())
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	locality, ok := externalexec.LocalityFromProto(req.GetLocality())
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	authKind, ok := externalexec.AuthKindFromProto(req.GetAuthKind())
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}

	rawToken := req.GetBearerToken()
	switch authKind {
	case externalexec.AuthNone:
		if strings.TrimSpace(rawToken) != "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
		}
	case externalexec.AuthBearerToken:
		if strings.TrimSpace(rawToken) == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
		}
		if _, tokenErr := validateBearerToken(rawToken); tokenErr != nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
		}
	}

	normalizedURL, err := externalexec.ValidateBaseURLOffline(locality, req.GetBaseUrl())
	if err != nil {
		return nil, err
	}

	rec := ExecutorRecord{
		ExecutorID:     ulid.Make().String(),
		OwnerAccountID: accountID,
		DisplayName:    displayName,
		AdapterKind:    adapterKind,
		Locality:       locality,
		BaseURL:        normalizedURL,
		AuthKind:       authKind,
		Status:         externalexec.StatusActive,
	}

	var created ExecutorRecord
	committed, commitErr := s.commitRecorded(ctx, "external_executor.create", map[string]any{
		"executor_id":  rec.ExecutorID,
		"adapter_kind": string(adapterKind),
		"locality":     string(locality),
		"auth_kind":    string(authKind),
	}, func() error {
		var writeErr error
		created, writeErr = s.store.CreateExecutor(rec, rawToken, maxExternalExecutorsPerAccount)
		return writeErr
	})
	if !committed {
		if errors.Is(commitErr, auditlog.ErrUnrecorded) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE)
		}
		if errors.Is(commitErr, ErrExecutorLimitExceeded) {
			return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_LIMIT_EXCEEDED)
		}
		if errors.Is(commitErr, ErrProtectedExternalExecCustodyRequired) {
			return nil, grpcerr.WrapWithReasonCode(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING,
				commitErr,
				grpcerr.ReasonOptions{Message: "protected credential custody is unavailable"},
			)
		}
		s.emitAudit(ctx, "external_executor.create", runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, map[string]any{
			"adapter_kind": string(adapterKind),
		})
		return nil, s.internalError("create_external_executor.persist", commitErr)
	}
	if commitErr != nil {
		s.logger.Warn("external executor create committed with audit diagnostic", "executor_id", created.ExecutorID, "error", commitErr)
	}

	return &runtimev1.CreateExternalExecutorResponse{
		Executor: executorRecordToProto(created),
	}, nil
}

func (s *Service) UpdateExternalExecutor(
	ctx context.Context,
	req *runtimev1.UpdateExternalExecutorRequest,
) (*runtimev1.UpdateExternalExecutorResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}

	executorID := strings.TrimSpace(req.GetExecutorId())
	if executorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}

	existing, found, err := s.store.GetExecutor(accountID, executorID)
	if err != nil {
		return nil, s.internalError("update_external_executor.load", err)
	}
	if !found {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}

	updatePaths := req.GetUpdateMask().GetPaths()
	if len(updatePaths) == 0 {
		if req.DisplayName != nil {
			updatePaths = append(updatePaths, "display_name")
		}
		if req.Locality != nil {
			updatePaths = append(updatePaths, "locality")
		}
		if req.BaseUrl != nil {
			updatePaths = append(updatePaths, "base_url")
		}
		if req.AuthKind != nil {
			updatePaths = append(updatePaths, "auth_kind")
		}
		if req.BearerToken != nil {
			updatePaths = append(updatePaths, "bearer_token")
		}
		if req.GetClearCredential() {
			updatePaths = append(updatePaths, "clear_credential")
		}
		if req.GetStatus() != runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_UNSPECIFIED {
			updatePaths = append(updatePaths, "status")
		}
	}

	var mut ExecutorMutations
	seen := make(map[string]bool, len(updatePaths))
	hasChange := false
	nextLocality := existing.Locality
	nextBaseURL := existing.BaseURL
	nextAuthKind := existing.AuthKind
	needEndpointValidation := false

	for _, rawPath := range updatePaths {
		path := strings.TrimSpace(rawPath)
		if path == "" || seen[path] {
			continue
		}
		seen[path] = true
		switch path {
		case "display_name":
			if req.DisplayName == nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			val, valErr := validateDisplayName(req.GetDisplayName())
			if valErr != nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			mut.DisplayName = &val
			hasChange = true
		case "locality":
			if req.Locality == nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			loc, ok := externalexec.LocalityFromProto(req.GetLocality())
			if !ok {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			mut.Locality = &loc
			nextLocality = loc
			needEndpointValidation = true
			hasChange = true
		case "base_url":
			if req.BaseUrl == nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			rawURL := strings.TrimSpace(req.GetBaseUrl())
			if rawURL == "" {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			nextBaseURL = rawURL
			needEndpointValidation = true
			hasChange = true
		case "auth_kind":
			if req.AuthKind == nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			ak, ok := externalexec.AuthKindFromProto(req.GetAuthKind())
			if !ok {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			mut.AuthKind = &ak
			nextAuthKind = ak
			hasChange = true
		case "bearer_token":
			if req.BearerToken == nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			token, tokenErr := validateBearerToken(req.GetBearerToken())
			if tokenErr != nil {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			mut.BearerToken = &token
			hasChange = true
		case "clear_credential":
			if !req.GetClearCredential() {
				continue
			}
			mut.ClearCredential = true
			hasChange = true
		case "status":
			st, ok := externalexec.ExecutorStatusFromProto(req.GetStatus())
			if !ok {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
			}
			mut.Status = &st
			hasChange = true
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
		}
	}

	if !hasChange {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	if mut.ClearCredential && mut.BearerToken != nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	if nextAuthKind == externalexec.AuthNone && mut.BearerToken != nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	if nextAuthKind == externalexec.AuthBearerToken && existing.AuthKind != externalexec.AuthBearerToken && !mut.ClearCredential && mut.BearerToken == nil && !existing.HasCredential {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING)
	}

	if needEndpointValidation {
		normalizedURL, valErr := externalexec.ValidateBaseURLOffline(nextLocality, nextBaseURL)
		if valErr != nil {
			return nil, valErr
		}
		if seen["base_url"] || normalizedURL != existing.BaseURL {
			mut.BaseURL = &normalizedURL
		}
	}

	var updated ExecutorRecord
	committed, commitErr := s.commitRecorded(ctx, "external_executor.update", map[string]any{
		"executor_id": executorID,
	}, func() error {
		var writeErr error
		updated, writeErr = s.store.UpdateExecutor(accountID, executorID, mut)
		return writeErr
	})
	if !committed {
		if errors.Is(commitErr, auditlog.ErrUnrecorded) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE)
		}
		if errors.Is(commitErr, ErrExecutorNotFound) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
		if errors.Is(commitErr, ErrProtectedExternalExecCustodyRequired) {
			return nil, grpcerr.WrapWithReasonCode(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING,
				commitErr,
				grpcerr.ReasonOptions{Message: "protected credential custody is unavailable"},
			)
		}
		s.emitAudit(ctx, "external_executor.update", runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, map[string]any{
			"executor_id": executorID,
		})
		return nil, s.internalError("update_external_executor.persist", commitErr)
	}
	if commitErr != nil {
		s.logger.Warn("external executor update committed with audit diagnostic", "executor_id", executorID, "error", commitErr)
	}

	s.invalidateDiscoveryCache(executorID)
	return &runtimev1.UpdateExternalExecutorResponse{
		Executor: executorRecordToProto(updated),
	}, nil
}

func (s *Service) DeleteExternalExecutor(
	ctx context.Context,
	req *runtimev1.DeleteExternalExecutorRequest,
) (*runtimev1.DeleteExternalExecutorResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	executorID := strings.TrimSpace(req.GetExecutorId())
	if executorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}

	_, found, err := s.store.GetExecutor(accountID, executorID)
	if err != nil {
		return nil, s.internalError("delete_external_executor.load", err)
	}
	if !found {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}

	var deleted bool
	committed, commitErr := s.commitRecorded(ctx, "external_executor.delete", map[string]any{
		"executor_id": executorID,
	}, func() error {
		var delErr error
		deleted, delErr = s.store.DeleteExecutor(accountID, executorID)
		return delErr
	})
	if !committed {
		if errors.Is(commitErr, auditlog.ErrUnrecorded) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE)
		}
		s.emitAudit(ctx, "external_executor.delete", runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, map[string]any{
			"executor_id": executorID,
		})
		return nil, s.internalError("delete_external_executor.persist", commitErr)
	}
	if !deleted {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if commitErr != nil {
		s.logger.Warn("external executor delete committed with audit diagnostic", "executor_id", executorID, "error", commitErr)
	}

	s.invalidateDiscoveryCache(executorID)
	return &runtimev1.DeleteExternalExecutorResponse{
		Ack: &runtimev1.Ack{Ok: true},
	}, nil
}

func (s *Service) ListExternalExecutors(
	ctx context.Context,
	req *runtimev1.ListExternalExecutorsRequest,
) (*runtimev1.ListExternalExecutorsResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	records, err := s.store.ListExecutors(accountID)
	if err != nil {
		return nil, s.internalError("list_external_executors.load", err)
	}

	adapterFilter := req.GetAdapterKindFilter()
	localityFilter := req.GetLocalityFilter()
	statusFilter := req.GetStatusFilter()

	filterDigest := pagination.FilterDigest(accountID, adapterFilter.String(), localityFilter.String(), statusFilter.String())
	cursor, err := pagination.ValidatePageToken(req.GetPageToken(), filterDigest)
	if err != nil {
		return nil, err
	}

	filtered := make([]ExecutorRecord, 0, len(records))
	for _, r := range records {
		if adapterFilter != runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_UNSPECIFIED && r.AdapterKind.Proto() != adapterFilter {
			continue
		}
		if localityFilter != runtimev1.ExternalExecutorLocality_EXTERNAL_EXECUTOR_LOCALITY_UNSPECIFIED && r.Locality.Proto() != localityFilter {
			continue
		}
		if statusFilter != runtimev1.ExternalExecutorStatus_EXTERNAL_EXECUTOR_STATUS_UNSPECIFIED && r.Status.Proto() != statusFilter {
			continue
		}
		filtered = append(filtered, r)
	}

	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].CreatedAt != filtered[j].CreatedAt {
			return filtered[i].CreatedAt > filtered[j].CreatedAt
		}
		return filtered[i].ExecutorID < filtered[j].ExecutorID
	})

	startIdx, endIdx, nextToken, err := paginateBounds(len(filtered), int(req.GetPageSize()), cursor, filterDigest)
	if err != nil {
		return nil, err
	}

	result := make([]*runtimev1.ExternalExecutor, 0, endIdx-startIdx)
	for _, r := range filtered[startIdx:endIdx] {
		result = append(result, executorRecordToProto(r))
	}
	return &runtimev1.ListExternalExecutorsResponse{
		Executors:     result,
		NextPageToken: nextToken,
	}, nil
}

func (s *Service) TestExternalExecutor(
	ctx context.Context,
	req *runtimev1.TestExternalExecutorRequest,
) (*runtimev1.TestExternalExecutorResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	executorID := strings.TrimSpace(req.GetExecutorId())
	if executorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}

	auditPayload := map[string]any{"executor_id": executorID}
	rec, found, err := s.store.GetExecutor(accountID, executorID)
	if err != nil {
		return nil, s.internalError("test_external_executor.load", err)
	}
	if !found {
		s.emitAudit(ctx, "external_executor.test", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND, auditPayload)
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}

	if rec.Status == externalexec.StatusDisabled {
		health := externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED,
			Detail:     "external executor is disabled",
			CheckedAt:  s.store.now(),
		}
		s.emitAudit(ctx, "external_executor.test", runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED, auditPayload)
		return &runtimev1.TestExternalExecutorResponse{
			Health:   health.ToProto(),
			Executor: executorRecordToProto(rec),
		}, nil
	}

	captured, token, capErr := s.store.CaptureEndpoint(accountID, executorID)
	if capErr != nil {
		if errors.Is(capErr, ErrExecutorNotFound) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
		reason := runtimev1.ReasonCode_EXTERNAL_EXECUTOR_CREDENTIAL_MISSING
		if extracted, ok := grpcerr.ExtractReasonCode(capErr); ok {
			reason = extracted
		}
		return s.finishHealthCheck(ctx, rec, externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     "credential missing or unavailable",
			CheckedAt:  s.store.now(),
		}, auditPayload)
	}

	normalizedOrigin, valErr := externalexec.ValidateBaseURLForDispatch(ctx, s.resolver, nil, captured.Locality, captured.BaseURL)
	if valErr != nil {
		reason := runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN
		if extracted, ok := grpcerr.ExtractReasonCode(valErr); ok {
			reason = extracted
		}
		return s.finishHealthCheck(ctx, captured, externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     "endpoint rejected by locality policy",
			CheckedAt:  s.store.now(),
		}, auditPayload)
	}

	inspector, ok := s.registry.Inspector(captured.AdapterKind)
	if !ok {
		return s.finishHealthCheck(ctx, captured, externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			Detail:     "adapter inspector is not registered",
			CheckedAt:  s.store.now(),
		}, auditPayload)
	}

	ep := externalexec.ResolvedEndpoint{
		ExecutorID:  captured.ExecutorID,
		AdapterKind: captured.AdapterKind,
		Locality:    captured.Locality,
		BaseURL:     normalizedOrigin,
		AuthKind:    captured.AuthKind,
		BearerToken: token,
		Generation:  captured.Generation,
	}

	probeCtx, cancel := context.WithTimeout(ctx, executorProbeTimeout)
	defer cancel()
	started := time.Now()
	health, probeErr := inspector.CheckEndpoint(s.inspectionContext(probeCtx, accountID, ep), ep)
	elapsedMs := time.Since(started).Milliseconds()
	if probeErr != nil {
		reason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		if extracted, ok := grpcerr.ExtractReasonCode(probeErr); ok {
			reason = extracted
		}
		detail := strings.TrimSpace(health.Detail)
		if detail == "" {
			if pubMsg, hasMsg := grpcerr.ExtractPublicMessage(probeErr); hasMsg {
				detail = pubMsg
			} else {
				detail = "endpoint health check failed"
			}
		}
		health = externalexec.EndpointHealth{
			OK:            false,
			ReasonCode:    reason,
			Detail:        detail,
			ServerVersion: health.ServerVersion,
			LatencyMs:     elapsedMs,
			CheckedAt:     s.store.now(),
		}
	} else {
		if health.OK && health.ReasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			health.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
		}
		if !health.OK && health.ReasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			health.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		}
		if health.LatencyMs <= 0 {
			health.LatencyMs = elapsedMs
		}
		if health.CheckedAt.IsZero() {
			health.CheckedAt = s.store.now()
		}
	}

	return s.finishHealthCheck(ctx, captured, health, auditPayload)
}

func (s *Service) finishHealthCheck(
	ctx context.Context,
	captured ExecutorRecord,
	health externalexec.EndpointHealth,
	auditPayload map[string]any,
) (*runtimev1.TestExternalExecutorResponse, error) {
	updated, accepted, err := s.store.SaveHealthCheck(captured, health)
	if err != nil {
		return nil, s.internalError("test_external_executor.persist", err)
	}
	if !accepted {
		updated = captured
	}
	auditReason := health.ReasonCode
	if health.OK {
		auditReason = runtimev1.ReasonCode_ACTION_EXECUTED
	}
	s.emitAudit(ctx, "external_executor.test", auditReason, auditPayload)
	return &runtimev1.TestExternalExecutorResponse{
		Health:   health.ToProto(),
		Executor: executorRecordToProto(updated),
	}, nil
}

func (s *Service) DiscoverExternalTargets(
	ctx context.Context,
	req *runtimev1.DiscoverExternalTargetsRequest,
) (*runtimev1.DiscoverExternalTargetsResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	executorID := strings.TrimSpace(req.GetExecutorId())
	if executorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	capabilityFilter := strings.TrimSpace(req.GetCapabilityContract())
	if capabilityFilter != "" && !aicapabilities.IsCanonicalCatalogCapability(capabilityFilter) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}

	rec, found, err := s.store.GetExecutor(accountID, executorID)
	if err != nil {
		return nil, s.internalError("discover_external_targets.load", err)
	}
	if !found {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if rec.Status == externalexec.StatusDisabled {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED)
	}

	discovered, discoveredAt, err := s.discoverTargetsForExecutor(ctx, rec, req.GetForceRefresh())
	if err != nil {
		return nil, err
	}

	targets := make([]*runtimev1.ExternalTarget, 0, len(discovered))
	warningSet := make(map[string]struct{})
	warnings := make([]string, 0)
	for _, item := range discovered {
		for _, w := range item.Warnings {
			trimmed := strings.TrimSpace(w)
			if trimmed == "" {
				continue
			}
			if _, exists := warningSet[trimmed]; !exists {
				warningSet[trimmed] = struct{}{}
				warnings = append(warnings, trimmed)
			}
		}
		if capabilityFilter != "" && item.CapabilityContract != capabilityFilter {
			continue
		}
		targets = append(targets, discoveredTargetToProto(rec.ExecutorID, item, discoveredAt))
	}

	return &runtimev1.DiscoverExternalTargetsResponse{
		Targets:      targets,
		DiscoveredAt: timestamppb.New(discoveredAt.UTC()),
		Warnings:     warnings,
	}, nil
}

func (s *Service) SaveExternalTarget(
	ctx context.Context,
	req *runtimev1.SaveExternalTargetRequest,
) (*runtimev1.SaveExternalTargetResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	executorID := strings.TrimSpace(req.GetExecutorId())
	if executorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	displayName, err := validateDisplayName(req.GetDisplayName())
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	capabilityContract := strings.TrimSpace(req.GetCapabilityContract())
	if !aicapabilities.IsCanonicalCatalogCapability(capabilityContract) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	execRec, found, err := s.store.GetExecutor(accountID, executorID)
	if err != nil {
		return nil, s.internalError("save_external_target.load_executor", err)
	}
	if !found {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}
	if !execRec.AdapterKind.IsComfy() {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID)
	}
	if req.GetComfyWorkflow() == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	rawTpl := externalexec.ComfyWorkflowTemplateFromProto(req.GetComfyWorkflow())
	validated, err := externalexec.ValidateComfyWorkflowTemplateForAdapter(execRec.AdapterKind, capabilityContract, req.GetSupportedFeatures(), *rawTpl)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			err,
			grpcerr.ReasonOptions{Message: err.Error()},
		)
	}

	targetRec := TargetRecord{
		TargetID:           strings.TrimSpace(req.GetTargetId()),
		ExecutorID:         execRec.ExecutorID,
		OwnerAccountID:     accountID,
		DisplayName:        displayName,
		CapabilityContract: capabilityContract,
		SupportedFeatures:  validated.SupportedFeatures,
		ContentSHA256:      validated.ContentSHA256,
		ComfyWorkflow:      validated.Template.Clone(),
	}

	var saved TargetRecord
	committed, commitErr := s.commitRecorded(ctx, "external_target.save", map[string]any{
		"executor_id":         execRec.ExecutorID,
		"capability_contract": capabilityContract,
		"content_sha256":      validated.ContentSHA256,
	}, func() error {
		var writeErr error
		saved, writeErr = s.store.SaveTarget(targetRec)
		return writeErr
	})
	if !committed {
		if errors.Is(commitErr, auditlog.ErrUnrecorded) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE)
		}
		if errors.Is(commitErr, ErrExecutorNotFound) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
		if errors.Is(commitErr, ErrTargetNotFound) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
		}
		s.emitAudit(ctx, "external_target.save", runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, map[string]any{
			"executor_id": execRec.ExecutorID,
		})
		return nil, s.internalError("save_external_target.persist", commitErr)
	}
	if commitErr != nil {
		s.logger.Warn("external target save committed with audit diagnostic", "target_id", saved.TargetID, "error", commitErr)
	}

	return &runtimev1.SaveExternalTargetResponse{
		Target: targetRecordToProto(saved),
	}, nil
}

func (s *Service) DeleteExternalTarget(
	ctx context.Context,
	req *runtimev1.DeleteExternalTargetRequest,
) (*runtimev1.DeleteExternalTargetResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	executorID := strings.TrimSpace(req.GetExecutorId())
	targetID := strings.TrimSpace(req.GetTargetId())
	if executorID == "" || targetID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}

	_, found, err := s.store.GetExecutor(accountID, executorID)
	if err != nil {
		return nil, s.internalError("delete_external_target.load_executor", err)
	}
	if !found {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
	}

	_, targetFound, err := s.store.GetTarget(accountID, executorID, targetID)
	if err != nil {
		return nil, s.internalError("delete_external_target.load_target", err)
	}
	if !targetFound {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}

	var deleted bool
	committed, commitErr := s.commitRecorded(ctx, "external_target.delete", map[string]any{
		"executor_id": executorID,
		"target_id":   targetID,
	}, func() error {
		var delErr error
		deleted, delErr = s.store.DeleteTarget(accountID, executorID, targetID)
		return delErr
	})
	if !committed {
		if errors.Is(commitErr, auditlog.ErrUnrecorded) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AUDIT_RECORD_UNAVAILABLE)
		}
		return nil, s.internalError("delete_external_target.persist", commitErr)
	}
	if !deleted {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)
	}
	if commitErr != nil {
		s.logger.Warn("external target delete committed with audit diagnostic", "target_id", targetID, "error", commitErr)
	}

	return &runtimev1.DeleteExternalTargetResponse{
		Ack: &runtimev1.Ack{Ok: true},
	}, nil
}

func (s *Service) ListExternalTargets(
	ctx context.Context,
	req *runtimev1.ListExternalTargetsRequest,
) (*runtimev1.ListExternalTargetsResponse, error) {
	accountID, err := requireManagementAccountID(ctx)
	if err != nil {
		return nil, err
	}
	executorID := strings.TrimSpace(req.GetExecutorId())
	capabilityContract := strings.TrimSpace(req.GetCapabilityContract())
	if capabilityContract != "" && !aicapabilities.IsCanonicalCatalogCapability(capabilityContract) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if executorID != "" {
		_, found, err := s.store.GetExecutor(accountID, executorID)
		if err != nil {
			return nil, s.internalError("list_external_targets.load_executor", err)
		}
		if !found {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND)
		}
	}

	filterDigest := pagination.FilterDigest(accountID, executorID, capabilityContract)
	cursor, err := pagination.ValidatePageToken(req.GetPageToken(), filterDigest)
	if err != nil {
		return nil, err
	}

	targets, err := s.store.ListTargets(accountID, executorID, capabilityContract)
	if err != nil {
		return nil, s.internalError("list_external_targets.load", err)
	}
	sort.Slice(targets, func(i, j int) bool {
		if targets[i].CreatedAt != targets[j].CreatedAt {
			return targets[i].CreatedAt > targets[j].CreatedAt
		}
		return targets[i].TargetID < targets[j].TargetID
	})

	startIdx, endIdx, nextToken, err := paginateBounds(len(targets), int(req.GetPageSize()), cursor, filterDigest)
	if err != nil {
		return nil, err
	}

	out := make([]*runtimev1.ExternalTarget, 0, endIdx-startIdx)
	for _, t := range targets[startIdx:endIdx] {
		out = append(out, targetRecordToProto(t))
	}
	return &runtimev1.ListExternalTargetsResponse{
		Targets:       out,
		NextPageToken: nextToken,
	}, nil
}

// --- authz, audit, pagination, and proto conversion helpers ---

// @nimi-authority: rule.nimi.runtime.security-core.external-executor-app-isolation
func requireManagementAccountID(ctx context.Context) (string, error) {
	if _, isLocalApp := accountservice.AuthorizedLocalAppDecisionFromContext(ctx); isLocalApp {
		return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if principal, attached := protectedprincipal.AttachedToContext(ctx); attached {
		if !principal.Valid() {
			return "", grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
		}
		if !principal.IsRuntimeOwnerManager() {
			return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
		}
		accountID := strings.TrimSpace(principal.AccountID)
		if accountID == "" {
			return "", grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
		}
		return accountID, nil
	}
	identity := authn.IdentityFromContext(ctx)
	if identity != nil {
		subject := strings.TrimSpace(identity.SubjectUserID)
		if subject != "" {
			return subject, nil
		}
	}
	return "", grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
}

func validateDisplayName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", errors.New("display_name is required")
	}
	if utf8.RuneCountInString(name) > maxDisplayNameRunes {
		return "", errors.New("display_name is too long")
	}
	if strings.ContainsAny(name, "\r\n\t") {
		return "", errors.New("display_name contains control characters")
	}
	return name, nil
}

func paginateBounds(total int, requestedPageSize int, cursor string, filterDigest string) (int, int, string, error) {
	startIdx := 0
	if cursor != "" {
		idx, err := strconv.Atoi(cursor)
		if err != nil || idx < 0 || idx > total {
			return 0, 0, "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PAGE_TOKEN_INVALID)
		}
		startIdx = idx
	}
	pageSize := requestedPageSize
	if pageSize <= 0 {
		pageSize = 50
	} else if pageSize > 200 {
		pageSize = 200
	}
	endIdx := startIdx + pageSize
	if endIdx > total {
		endIdx = total
	}
	nextToken := ""
	if endIdx < total {
		nextToken = pagination.Encode(strconv.Itoa(endIdx), filterDigest)
	}
	return startIdx, endIdx, nextToken, nil
}

func executorRecordToProto(r ExecutorRecord) *runtimev1.ExternalExecutor {
	out := &runtimev1.ExternalExecutor{
		ExecutorId:    r.ExecutorID,
		DisplayName:   r.DisplayName,
		AdapterKind:   r.AdapterKind.Proto(),
		Locality:      r.Locality.Proto(),
		BaseUrl:       r.BaseURL,
		AuthKind:      r.AuthKind.Proto(),
		HasCredential: r.HasCredential,
		Status:        r.Status.Proto(),
		Generation:    r.Generation,
		CreatedAt:     timestamppb.New(time.UnixMilli(r.CreatedAt).UTC()),
		UpdatedAt:     timestamppb.New(time.UnixMilli(r.UpdatedAt).UTC()),
	}
	if r.LastHealth != nil {
		out.LastHealth = r.LastHealth.ToProto()
	}
	return out
}

func targetRecordToProto(r TargetRecord) *runtimev1.ExternalTarget {
	out := &runtimev1.ExternalTarget{
		TargetId:           r.TargetID,
		ExecutorId:         r.ExecutorID,
		DisplayName:        r.DisplayName,
		CapabilityContract: r.CapabilityContract,
		SupportedFeatures:  append([]string(nil), r.SupportedFeatures...),
		ContentSha256:      r.ContentSHA256,
		CreatedAt:          timestamppb.New(time.UnixMilli(r.CreatedAt).UTC()),
		UpdatedAt:          timestamppb.New(time.UnixMilli(r.UpdatedAt).UTC()),
	}
	if r.ComfyWorkflow != nil {
		out.Spec = &runtimev1.ExternalTarget_ComfyWorkflow{
			ComfyWorkflow: r.ComfyWorkflow.ToProto(),
		}
	}
	return out
}

func discoveredTargetToProto(executorID string, item externalexec.DiscoveredTarget, discoveredAt time.Time) *runtimev1.ExternalTarget {
	ts := timestamppb.New(discoveredAt.UTC())
	out := &runtimev1.ExternalTarget{
		TargetId:           item.TargetID,
		ExecutorId:         executorID,
		DisplayName:        item.DisplayName,
		CapabilityContract: item.CapabilityContract,
		SupportedFeatures:  append([]string(nil), item.SupportedFeatures...),
		ContentSha256:      item.ContentSHA256,
		CreatedAt:          ts,
		UpdatedAt:          ts,
	}
	if item.OllamaModel != nil {
		out.Spec = &runtimev1.ExternalTarget_OllamaModel{
			OllamaModel: item.OllamaModel.ToProto(),
		}
	}
	return out
}

func (s *Service) internalError(operation string, err error) error {
	if err != nil {
		s.logger.Error("external executor service internal error", "operation", operation, "error", err)
	} else {
		s.logger.Error("external executor service internal error", "operation", operation)
	}
	return grpcerr.WrapWithReasonCode(
		codes.Internal,
		runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
		err,
		grpcerr.ReasonOptions{ActionHint: "retry_or_check_runtime_logs"},
	)
}

func (s *Service) auditEvent(ctx context.Context, operation string, reason runtimev1.ReasonCode, payload map[string]any) *runtimev1.AuditEventRecord {
	var payloadStruct *structpb.Struct
	if len(payload) > 0 {
		built, err := structpb.NewStruct(payload)
		if err != nil {
			s.logger.Warn("external executor audit payload serialization failed", "operation", operation, "error", err)
		} else {
			payloadStruct = built
		}
	}
	traceID := strings.TrimSpace(envelope.ParseTraceIDFromContext(ctx))
	subjectUserID, _ := requireManagementAccountID(ctx)
	return &runtimev1.AuditEventRecord{
		Domain:        "runtime.external_executor",
		Timestamp:     timestamppb.New(s.store.now()),
		Operation:     operation,
		SubjectUserId: subjectUserID,
		ReasonCode:    reason,
		TraceId:       traceID,
		Payload:       payloadStruct,
	}
}

func (s *Service) commitRecorded(ctx context.Context, operation string, payload map[string]any, commit func() error) (bool, error) {
	if s.audit == nil {
		return false, auditlog.ErrUnrecorded
	}
	return s.audit.CommitRecorded(s.auditEvent(ctx, operation, runtimev1.ReasonCode_ACTION_EXECUTED, payload), commit)
}

func (s *Service) emitAudit(ctx context.Context, operation string, reason runtimev1.ReasonCode, payload map[string]any) {
	if s.audit == nil {
		return
	}
	event := s.auditEvent(ctx, operation, reason, payload)
	var err error
	if reason == runtimev1.ReasonCode_ACTION_EXECUTED {
		err = s.audit.AppendEventChecked(event)
	} else {
		err = s.audit.AppendRefusal(event)
	}
	if err != nil {
		s.audit.ReportUnrecorded("runtime.external_executor", operation, err)
	}
}
