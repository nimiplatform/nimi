package connector

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"time"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/pagination"
)

// An explicit connection check must allow a cold DNS/TLS round trip and the
// provider's response. It still inherits an earlier caller cancellation.
const (
	connectorProbeTimeout        = 30 * time.Second
	defaultLiveDiscoveryCacheTTL = 5 * time.Minute
)

func connectorCheckFailure(err error) (runtimev1.ReasonCode, string) {
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok {
		reason = runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
	}
	metadata, _ := grpcerr.ExtractReasonMetadata(err)
	return reason, metadata["action_hint"]
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r025
func (s *Service) TestConnector(ctx context.Context, req *runtimev1.TestConnectorRequest) (*runtimev1.TestConnectorResponse, error) {
	connectorID := strings.TrimSpace(req.GetConnectorId())
	if connectorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}

	auditPayload := map[string]any{"connector_id": connectorID}

	ownerID, hasOwner := subjectUserIDFromContext(ctx)
	rec, found, err := s.store.Get(connectorID)
	if err != nil {
		return nil, s.internalProviderError("test_connector.load", err)
	}
	if !found || !connectorVisibleToCaller(rec, ownerID, hasOwner) {
		s.emitAudit(ctx, "connector.test", runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND, auditPayload)
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}

	if rec.Status == runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED {
		s.emitAudit(ctx, "connector.test", runtimev1.ReasonCode_AI_CONNECTOR_DISABLED, auditPayload)
		return &runtimev1.TestConnectorResponse{
			Ack: &runtimev1.Ack{Ok: false, ReasonCode: runtimev1.ReasonCode_AI_CONNECTOR_DISABLED},
		}, nil
	}

	if !isValidConnectorKind(rec.Kind) {
		s.emitAudit(ctx, "connector.test", runtimev1.ReasonCode_AI_CONNECTOR_INVALID, auditPayload)
		return &runtimev1.TestConnectorResponse{
			Ack: &runtimev1.Ack{Ok: false, ReasonCode: runtimev1.ReasonCode_AI_CONNECTOR_INVALID},
		}, nil
	}
	if !storedConnectorProviderAdmitted(rec) {
		s.emitAudit(ctx, "connector.test", runtimev1.ReasonCode_AI_CONNECTOR_INVALID, auditPayload)
		return &runtimev1.TestConnectorResponse{
			Ack: &runtimev1.Ack{Ok: false, ReasonCode: runtimev1.ReasonCode_AI_CONNECTOR_INVALID},
		}, nil
	}
	rec, secretPayload, found, err := s.store.captureCheck(connectorID)
	if err != nil {
		return nil, s.internalProviderError("test_connector.load_credential", err)
	}
	if !found || !connectorVisibleToCaller(rec, ownerID, hasOwner) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}
	if rec.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	started := s.store.now().UnixNano()
	finish := func(reason runtimev1.ReasonCode, hint string) (*runtimev1.TestConnectorResponse, error) {
		check := ConnectionCheck{OK: reason == runtimev1.ReasonCode_ACTION_EXECUTED, Reason: reason, CheckedAt: s.store.now().UnixMilli(), StartedAt: started}
		updated, accepted, err := s.store.saveConnectionCheck(rec, check)
		if err != nil {
			return nil, s.internalProviderError("test_connector.persist", err)
		}
		if !accepted {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
		}
		s.emitAudit(ctx, "connector.test", reason, auditPayload)
		return &runtimev1.TestConnectorResponse{Ack: &runtimev1.Ack{Ok: check.OK, ReasonCode: reason, ActionHint: hint}, Connector: recordToProto(updated)}, nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, connectorProbeTimeout)
	defer cancel()
	if IsChatGPTPlanRecord(rec) {
		reason, hint := s.testChatGPTPlanConnector(probeCtx, rec)
		return finish(reason, hint)
	}
	resolvedCredential, err := ResolveCredential(rec, secretPayload)
	if err != nil {
		return finish(connectorCheckFailure(err))
	}
	if resolvedCredential.APIKey == "" {
		return finish(runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING, "")
	}

	cloud := s.store.cloudProvider()
	if cloud == nil {
		return finish(runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, "")
	}
	probeErr := cloud.ProbeConnector(probeCtx, rec.Provider, rec.Endpoint, resolvedCredential.APIKey, nil)
	if probeErr != nil {
		reason, hint := connectorCheckFailure(probeErr)
		s.logger.Warn("connector test probe failed", "connector_id", connectorID, "reason_code", reason)
		return finish(reason, hint)
	}

	return finish(runtimev1.ReasonCode_ACTION_EXECUTED, "")
}

func (s *Service) ListConnectorModels(ctx context.Context, req *runtimev1.ListConnectorModelsRequest) (*runtimev1.ListConnectorModelsResponse, error) {
	connectorID := strings.TrimSpace(req.GetConnectorId())
	if connectorID == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}

	ownerID, hasOwner := subjectUserIDFromContext(ctx)
	rec, found, err := s.store.Get(connectorID)
	if err != nil {
		return nil, s.internalProviderError("list_connector_models.load", err)
	}
	if !found || !connectorVisibleToCaller(rec, ownerID, hasOwner) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}

	if rec.Status == runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	if !isValidConnectorKind(rec.Kind) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}
	if !storedConnectorProviderAdmitted(rec) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}

	mode := req.GetMode()
	if mode == runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_UNSPECIFIED {
		mode = runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_SNAPSHOT
	}

	filterDigest := pagination.FilterDigest(connectorID, mode.String())
	cursor, err := pagination.ValidatePageToken(req.GetPageToken(), filterDigest)
	if err != nil {
		return nil, err
	}

	var models []*runtimev1.ConnectorModelDescriptor
	switch mode {
	case runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE:
		if IsChatGPTPlanRecord(rec) {
			models, err = s.listChatGPTPlanConnectorModels(ctx, ownerID, rec)
		} else {
			models, err = s.listLiveConnectorModels(ctx, ownerID, rec, req.GetForceRefresh())
		}
	case runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_SNAPSHOT:
		// SNAPSHOT mode performs strictly zero outbound network calls.
		models, err = s.listCatalogConnectorModels(ownerID, rec.Provider, rec)
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
	}
	if err != nil {
		return nil, err
	}

	sort.Slice(models, func(i, j int) bool {
		if models[i].GetProviderModelId() == models[j].GetProviderModelId() {
			return models[i].GetModelLabel() < models[j].GetModelLabel()
		}
		return models[i].GetProviderModelId() < models[j].GetProviderModelId()
	})

	startIdx := 0
	if cursor != "" {
		if idx, convErr := strconv.Atoi(cursor); convErr == nil && idx >= 0 && idx <= len(models) {
			startIdx = idx
		} else {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PAGE_TOKEN_INVALID)
		}
	}

	pageSize := int(req.GetPageSize())
	if pageSize <= 0 {
		pageSize = 50
	} else if pageSize > 200 {
		pageSize = 200
	}
	endIdx := startIdx + pageSize
	if endIdx > len(models) {
		endIdx = len(models)
	}

	nextToken := ""
	if endIdx < len(models) {
		nextToken = pagination.Encode(strconv.Itoa(endIdx), filterDigest)
	}

	return &runtimev1.ListConnectorModelsResponse{
		Models:        models[startIdx:endIdx],
		NextPageToken: nextToken,
	}, nil
}

// The Connector store shares raw inventory across listing, App and Agent reads.
// Each consumer projects the requested capability from the same immutable data.
type liveDiscoveryCacheEntry struct {
	ownerID, provider, endpoint, credentialRevision string
	models                                          []nimillm.ProbeModel
	expiresAt                                       time.Time
}

func (e liveDiscoveryCacheEntry) matches(rec ConnectorRecord) bool {
	return e.ownerID == rec.OwnerID && e.provider == rec.Provider &&
		e.endpoint == EffectiveDiscoveryEndpoint(rec) && e.credentialRevision == rec.CredentialRevision
}

func (s *ConnectorStore) cachedModels(rec ConnectorRecord) ([]nimillm.ProbeModel, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.discoveryCache[rec.ConnectorID]
	if !ok || !s.now().Before(entry.expiresAt) || !entry.matches(rec) {
		return nil, false
	}
	return entry.models, true
}

// CachedCloudModel returns immutable metadata from this exact connection without probing.
func (s *ConnectorStore) CachedCloudModel(rec ConnectorRecord, modelID string) *nimillm.ProbeModel {
	models, ok := s.cachedModels(rec)
	if !ok {
		return nil
	}
	for i := range models {
		if models[i].ModelID == modelID {
			return &models[i]
		}
	}
	return nil
}

func (s *ConnectorStore) refreshModels(ctx context.Context, rec ConnectorRecord) ([]nimillm.ProbeModel, error) {
	policy, ok := ProviderDialectPolicyFor(rec.Provider)
	if !ok || !policy.SupportsLiveDiscovery {
		return nil, grpcerr.WithReasonCodeOptions(codes.Unimplemented, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
			grpcerr.ReasonOptions{Message: "provider does not support live model discovery", ActionHint: "use_snapshot_catalog_or_direct_model_id"})
	}
	captured, secretPayload, found, err := s.captureCheck(rec.ConnectorID)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	entry := liveDiscoveryCacheEntry{ownerID: rec.OwnerID, provider: rec.Provider, endpoint: EffectiveDiscoveryEndpoint(rec), credentialRevision: rec.CredentialRevision}
	if !found || !entry.matches(captured) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
	}
	if captured.Status != runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
	}
	credential, err := ResolveCredential(captured, secretPayload)
	if err != nil {
		return nil, err
	}
	if credential.APIKey == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	}
	cloud := s.cloudProvider()
	if cloud == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	probeCtx, cancel := context.WithTimeout(ctx, connectorProbeTimeout)
	defer cancel()
	entry.models, err = cloud.DiscoverConnectorModels(probeCtx, captured.Provider, entry.endpoint, credential.APIKey, nil, nimillm.DiscoverySpec{
		Transport: policy.Discovery.Transport, Path: policy.Discovery.Path,
	})
	if err != nil {
		return nil, err
	}
	ttl := defaultLiveDiscoveryCacheTTL
	if policy.Discovery.CacheTTLSeconds > 0 {
		ttl = time.Duration(policy.Discovery.CacheTTLSeconds) * time.Second
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current, found, err := s.getRecordLocked(rec.ConnectorID)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if !found || !entry.matches(current) || current.Status != captured.Status {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}
	entry.expiresAt = s.now().Add(ttl)
	s.discoveryCache[rec.ConnectorID] = entry
	return entry.models, nil
}

func (s *Service) listLiveConnectorModels(ctx context.Context, ownerID string, rec ConnectorRecord, forceRefresh bool) ([]*runtimev1.ConnectorModelDescriptor, error) {
	provider := rec.Provider
	probeModels, hit := s.store.cachedModels(rec)
	if forceRefresh || !hit {
		var err error
		probeModels, err = s.store.refreshModels(ctx, rec)
		if err != nil {
			return nil, err
		}
	}
	policy, _ := ProviderDialectPolicyFor(provider)

	// Only the official connection can inherit model-specific parameters and dialects.
	catalogByID := make(map[string]*runtimev1.ConnectorModelDescriptor)
	if IsOfficialDefaultEndpoint(rec) {
		catalogModels, err := s.listCatalogConnectorModels(ownerID, provider, rec)
		if err != nil {
			return nil, err
		}
		for _, item := range catalogModels {
			catalogByID[item.ProviderModelId] = item
		}
	}

	seen := make(map[string]struct{}, len(probeModels))
	descriptors := make([]*runtimev1.ConnectorModelDescriptor, 0, len(probeModels))
	for _, item := range probeModels {
		modelID := strings.TrimSpace(item.ModelID)
		if modelID == "" {
			continue
		}
		if _, dup := seen[modelID]; dup {
			continue
		}
		seen[modelID] = struct{}{}

		label := strings.TrimSpace(item.ModelLabel)
		if label == "" {
			label = modelID
		}
		var caps []string
		var ctxWindow *uint64
		catalogMatch, hasCatalogMatch := catalogByID[modelID]
		if hasCatalogMatch {
			caps = append([]string(nil), catalogMatch.GetCapabilities()...)
			ctxWindow = catalogMatch.ContextWindowTokens
		}
		if !hasCatalogMatch && item.CapabilitiesDeclared {
			for _, capName := range item.Capabilities {
				if _, supported := policy.DefaultByCapability[capName]; supported {
					caps = append(caps, capName)
				}
			}
			if len(caps) == 0 {
				continue
			}
		}
		if ctxWindow == nil && item.ContextWindowTokens != nil && *item.ContextWindowTokens > 0 {
			v := *item.ContextWindowTokens
			ctxWindow = &v
		}
		defaults, selectable := ProviderDialectProjections(provider, caps)
		if hasCatalogMatch && len(catalogMatch.DefaultWireDialectByCapability) > 0 {
			applyCatalogModelDialectOverrides(provider, defaults, catalogMatch.DefaultWireDialectByCapability)
		}
		descriptors = append(descriptors, &runtimev1.ConnectorModelDescriptor{
			ModelLabel:                     label,
			Available:                      item.Available,
			Capabilities:                   caps,
			ProviderModelId:                modelID,
			Provider:                       provider,
			TargetSource:                   runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
			DefaultWireDialectByCapability: defaults,
			SelectableDialects:             selectable,
			ContextWindowTokens:            ctxWindow,
		})
	}
	return descriptors, nil
}
