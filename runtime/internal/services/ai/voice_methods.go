package ai

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const maxListVoiceAssetsPageSize = 200
const maxVoiceAssetReconciliationSweep = 8

func (s *Service) GetVoiceAsset(ctx context.Context, req *runtimev1.GetVoiceAssetRequest) (*runtimev1.GetVoiceAssetResponse, error) {
	if req == nil || strings.TrimSpace(req.GetVoiceAssetId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	asset, ok := s.voiceAssets.getAsset(req.GetVoiceAssetId())
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND)
	}
	if err := authorizeVoiceAssetOwner(ctx, asset); err != nil {
		return nil, err
	}
	asset.Status = projectedVoiceStatus(asset, time.Now())
	return &runtimev1.GetVoiceAssetResponse{Asset: asset}, nil
}

// ResolveRuntimeAgentVoiceAsset is the Runtime-private orchestration lookup
// used after an owner-scoped VoiceAsset has been committed as a LocalAgent
// presentation reference. It does not widen the public Get/List/Delete
// contract: only the in-process RuntimeAgent adapter calls it, and the
// LocalAgent owner must still match the VoiceAsset subject.
func (s *Service) ResolveRuntimeAgentVoiceAsset(
	_ context.Context,
	voiceAssetID string,
	ownerUserID string,
) (*runtimev1.VoiceAsset, *runtimeidentity.Target, error) {
	voiceAssetID = strings.TrimSpace(voiceAssetID)
	ownerUserID = strings.TrimSpace(ownerUserID)
	if voiceAssetID == "" || ownerUserID == "" {
		return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s == nil || s.voiceAssets == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND)
	}
	asset, target, ok := s.voiceAssets.getAssetBinding(voiceAssetID)
	if !ok || asset == nil || target == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND)
	}
	if strings.TrimSpace(asset.GetSubjectUserId()) != ownerUserID {
		return nil, nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN)
	}
	return asset, target, nil
}

// ListRuntimeAgentVoiceAssets is the Runtime-private owner-service delegation
// used by the agent.configure options projection. The protected RuntimeAgent
// handler derives the exact account-plus-App owner before calling this method;
// this method reads the same VoiceAsset store as ListVoiceAssets and exposes no
// create, delete, or cross-owner capability.
// @nimi-authority: rule.nimi.runtime.model-catalog.r044
// @nimi-authority: rule.nimi.runtime.model-catalog.r046
func (s *Service) ListRuntimeAgentVoiceAssets(
	_ context.Context,
	appID string,
	ownerUserID string,
	limit int,
) ([]*runtimev1.VoiceAsset, bool, error) {
	appID = strings.TrimSpace(appID)
	ownerUserID = strings.TrimSpace(ownerUserID)
	if appID == "" || ownerUserID == "" || limit <= 0 || limit > maxListVoiceAssetsPageSize {
		return nil, false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if s == nil || s.voiceAssets == nil {
		return nil, false, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	candidates := s.voiceAssets.listAssets(&runtimev1.ListVoiceAssetsRequest{
		AppId:         appID,
		SubjectUserId: ownerUserID,
		Status:        runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_ACTIVE,
	})
	sort.Slice(candidates, func(i, j int) bool {
		return strings.Compare(candidates[i].GetVoiceAssetId(), candidates[j].GetVoiceAssetId()) < 0
	})
	items := make([]*runtimev1.VoiceAsset, 0, min(limit+1, len(candidates)))
	now := time.Now().UTC()
	for _, candidate := range candidates {
		if candidate == nil {
			continue
		}
		asset, target, ok := s.voiceAssets.getAssetBinding(candidate.GetVoiceAssetId())
		if !ok || !runtimeAgentVoiceAssetBindable(asset, target, candidate.GetVoiceAssetId(), appID, ownerUserID, now) {
			continue
		}
		items = append(items, asset)
		if len(items) > limit {
			break
		}
	}
	truncated := len(items) > limit
	if len(items) > limit {
		items = items[:limit]
	}
	return items, truncated, nil
}

func runtimeAgentVoiceAssetBindable(
	asset *runtimev1.VoiceAsset,
	target *runtimeidentity.Target,
	voiceAssetID string,
	appID string,
	ownerUserID string,
	now time.Time,
) bool {
	if !isPersistableVoiceAsset(asset, target) ||
		strings.TrimSpace(asset.GetVoiceAssetId()) != strings.TrimSpace(voiceAssetID) ||
		strings.TrimSpace(asset.GetAppId()) != strings.TrimSpace(appID) ||
		strings.TrimSpace(asset.GetSubjectUserId()) != strings.TrimSpace(ownerUserID) ||
		asset.GetStatus() != runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_ACTIVE ||
		!runtimeAgentVoiceAssetCreationSourceBindable(asset.GetCreationSource()) {
		return false
	}
	provider := strings.TrimSpace(asset.GetProvider())
	if provider == "" || provider != asset.GetProvider() {
		return false
	}
	if expiresAt := asset.GetExpiresAt(); expiresAt != nil {
		if err := expiresAt.CheckValid(); err != nil || !expiresAt.AsTime().After(now) {
			return false
		}
	}
	cloud := target.GetCloud()
	return cloud == nil || provider == cloud.Provider
}

func runtimeAgentVoiceAssetCreationSourceBindable(source runtimev1.VoiceCreationSource) bool {
	switch source {
	case runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_REFERENCE_AUDIO,
		runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_TEXT_DESCRIPTION:
		return true
	default:
		return false
	}
}

func (s *Service) ListVoiceAssets(ctx context.Context, req *runtimev1.ListVoiceAssetsRequest) (*runtimev1.ListVoiceAssetsResponse, error) {
	if req == nil || strings.TrimSpace(req.GetAppId()) == "" || strings.TrimSpace(req.GetSubjectUserId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if err := authorizeVoiceAssetScope(ctx, req.GetAppId(), req.GetSubjectUserId()); err != nil {
		return nil, err
	}
	items := s.voiceAssets.listAssets(req)
	sort.Slice(items, func(i, j int) bool {
		return strings.Compare(items[i].GetVoiceAssetId(), items[j].GetVoiceAssetId()) < 0
	})

	offset, err := parseVoiceAssetPageToken(req.GetPageToken())
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID, err, grpcerr.ReasonOptions{
			Message: "voice asset page token is invalid",
		})
	}
	if offset > len(items) {
		offset = len(items)
	}

	pageSize := int(req.GetPageSize())
	if pageSize <= 0 || pageSize > maxListVoiceAssetsPageSize {
		pageSize = maxListVoiceAssetsPageSize
	}
	end := offset + pageSize
	if end > len(items) {
		end = len(items)
	}

	nextToken := ""
	if end < len(items) {
		nextToken = strconv.Itoa(end)
	}
	return &runtimev1.ListVoiceAssetsResponse{
		Assets:        items[offset:end],
		NextPageToken: nextToken,
	}, nil
}

func (s *Service) reconcilePendingVoiceAssetDeletes(ctx context.Context, limit int) {
	if s == nil || s.voiceAssets == nil || limit <= 0 {
		return
	}
	assets := s.voiceAssets.listPendingDeleteReconciliationAssets(time.Now().UTC(), limit)
	for _, asset := range assets {
		if asset == nil {
			continue
		}
		if ctx.Err() != nil {
			break
		}
		release, claimed := s.voiceAssets.claimVoiceDelete(asset.GetVoiceAssetId())
		if !claimed {
			continue
		}
		current, target, binding, ok := s.voiceAssets.getAssetCloudBinding(asset.GetVoiceAssetId())
		if !ok || !voiceDeleteRetryDue(current, time.Now().UTC()) {
			release()
			continue
		}
		asset = current
		result := s.deleteProviderPersistentVoiceAsset(ctx, asset, target, binding)
		if !result.Attempted {
			release()
			continue
		}
		if _, err := s.voiceAssets.deleteAssetWithResult(asset.GetVoiceAssetId(), result); err != nil && s.logger != nil {
			s.logger.Error("persist voice delete reconciliation", "voice_asset_id", asset.GetVoiceAssetId(), "error", err)
		}
		s.recordVoiceAssetDeleteAudit(asset, "voice_asset.delete_reconcile_retry", result)
		release()
	}
}

func (s *Service) DeleteVoiceAsset(ctx context.Context, req *runtimev1.DeleteVoiceAssetRequest) (*runtimev1.DeleteVoiceAssetResponse, error) {
	if req == nil || strings.TrimSpace(req.GetVoiceAssetId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	asset, ok := s.voiceAssets.getAsset(req.GetVoiceAssetId())
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND)
	}
	if err := authorizeVoiceAssetOwner(ctx, asset); err != nil {
		return nil, err
	}
	release, claimed := s.voiceAssets.claimVoiceDelete(asset.GetVoiceAssetId())
	if !claimed {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	defer release()
	asset, _ = s.voiceAssets.getAsset(asset.GetVoiceAssetId())
	_, target, binding, _ := s.voiceAssets.getAssetCloudBinding(req.GetVoiceAssetId())
	deleteResult := voiceAssetDeleteResult{}
	providerAlreadyDeleted := asset.GetStatus() == runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_DELETED &&
		asset.GetMetadata().GetFields()["provider_delete_succeeded"].GetBoolValue()
	if !providerAlreadyDeleted {
		deleteResult = s.deleteProviderPersistentVoiceAsset(ctx, asset, target, binding)
	}
	if deleteResult.Attempted && !deleteResult.Succeeded {
		if _, err := s.voiceAssets.deleteAssetWithResult(req.GetVoiceAssetId(), deleteResult); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
		s.recordVoiceAssetDeleteAudit(asset, "voice_asset.delete_failed", deleteResult)
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if strings.TrimSpace(asset.GetProvider()) == "local" && strings.HasPrefix(strings.TrimSpace(asset.GetProviderVoiceRef()), capabilitydriver.AudioCppReferenceVoicePrefix) {
		if err := s.deleteAudioCppReferenceVoice(asset.GetProviderVoiceRef()); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
	}
	// @nimi-authority: rule.nimi.runtime.model-catalog.r029
	if ok, err := s.voiceAssets.deleteAssetWithResult(req.GetVoiceAssetId(), deleteResult); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, err, grpcerr.ReasonOptions{
			Message: "Voice deletion state could not be saved; retry deletion", ActionHint: "retry_voice_asset_delete",
		})
	} else if !ok {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND)
	}
	s.recordVoiceAssetDeleteAudit(asset, "voice_asset.delete", deleteResult)
	return &runtimev1.DeleteVoiceAssetResponse{
		Ack: &runtimev1.Ack{
			Ok:         true,
			ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		},
	}, nil
}

func authorizeVoiceAssetOwner(ctx context.Context, asset *runtimev1.VoiceAsset) error {
	if asset == nil {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND)
	}
	return authorizeVoiceAssetScope(ctx, asset.GetAppId(), asset.GetSubjectUserId())
}

func authorizeVoiceAssetScope(ctx context.Context, appID string, subjectUserID string) error {
	callerAppID := voiceAssetCallerAppID(ctx)
	identity := authn.IdentityFromContext(ctx)
	callerSubjectID := ""
	if identity != nil {
		callerSubjectID = strings.TrimSpace(identity.SubjectUserID)
	}
	if callerAppID == "" || callerSubjectID == "" {
		if callerAppID != "" && strings.TrimSpace(subjectUserID) == anonymousScenarioJobOwner {
			if callerAppID != strings.TrimSpace(appID) {
				return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN)
			}
			return nil
		}
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if callerAppID != strings.TrimSpace(appID) || callerSubjectID != strings.TrimSpace(subjectUserID) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN)
	}
	return nil
}

func voiceAssetCallerAppID(ctx context.Context) string {
	if md, ok := metadata.FromIncomingContext(ctx); ok {
		if values := md.Get("x-nimi-app-id"); len(values) > 0 {
			return strings.TrimSpace(values[0])
		}
	}
	return ""
}

func (s *Service) recordVoiceAssetDeleteAudit(asset *runtimev1.VoiceAsset, operation string, result voiceAssetDeleteResult) {
	if s == nil || s.audit == nil || asset == nil {
		return
	}
	payload, _ := structpb.NewStruct(map[string]any{
		"voice_asset_id":                           strings.TrimSpace(asset.GetVoiceAssetId()),
		"provider":                                 strings.TrimSpace(asset.GetProvider()),
		"delete_semantics":                         strings.TrimSpace(result.DeleteSemantics),
		"provider_delete_attempted":                result.Attempted,
		"provider_delete_succeeded":                result.Succeeded,
		"provider_delete_reconciliation_pending":   result.PendingReconciliation,
		"provider_delete_reconciliation_exhausted": result.Exhausted,
		"provider_delete_retry_attempt_count":      result.RetryAttemptCount,
	})
	if !result.LastAttemptAt.IsZero() {
		payload.Fields["provider_delete_last_attempt_at"], _ = structpb.NewValue(result.LastAttemptAt.UTC().Format(time.RFC3339Nano))
	}
	if !result.NextRetryAfter.IsZero() {
		payload.Fields["provider_delete_next_retry_at"], _ = structpb.NewValue(result.NextRetryAfter.UTC().Format(time.RFC3339Nano))
	}
	if strings.TrimSpace(result.LastError) != "" {
		payload.Fields["provider_delete_last_error"], _ = structpb.NewValue(strings.TrimSpace(result.LastError))
	}
	s.audit.AppendEvent(&runtimev1.AuditEventRecord{
		AuditId:       ulid.Make().String(),
		AppId:         strings.TrimSpace(asset.GetAppId()),
		SubjectUserId: strings.TrimSpace(asset.GetSubjectUserId()),
		Domain:        "runtime.ai",
		Operation:     strings.TrimSpace(operation),
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       ulid.Make().String(),
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	})
}

func (s *Service) deleteProviderPersistentVoiceAsset(ctx context.Context, asset *runtimev1.VoiceAsset, target *runtimeidentity.Target, binding *voiceAssetCloudBinding) voiceAssetDeleteResult {
	result := voiceAssetDeleteResult{}
	if asset != nil && asset.GetMetadata() != nil {
		result.DeleteSemantics = strings.TrimSpace(asset.GetMetadata().GetFields()["voice_handle_policy_delete_semantics"].GetStringValue())
		if asset.GetMetadata().GetFields()["voice_handle_policy_runtime_reconciliation_required"].GetBoolValue() {
			result.ReconciliationRequired = true
		}
	}
	if s == nil || asset == nil {
		return result
	}
	if asset.GetPersistence() != runtimev1.VoiceAssetPersistence_VOICE_ASSET_PERSISTENCE_PROVIDER_PERSISTENT {
		if result.DeleteSemantics == "" {
			result.DeleteSemantics = "runtime_authoritative_delete"
		}
		return result
	}
	assetProvider := strings.TrimSpace(asset.GetProvider())
	providerVoiceRef := strings.TrimSpace(asset.GetProviderVoiceRef())
	if providerVoiceRef == "" {
		if result.DeleteSemantics == "" {
			result.DeleteSemantics = "best_effort_provider_delete"
		}
		return result
	}
	if result.DeleteSemantics == "" {
		result.DeleteSemantics = "best_effort_provider_delete"
	}
	if target == nil || target.Cloud == nil || !target.Cloud.Valid() || assetProvider != target.Cloud.Provider {
		result.Attempted = true
		result.RetryAttemptCount = nextVoiceAssetDeleteRetryAttempt(asset)
		result.LastAttemptAt = time.Now().UTC()
		return voiceAssetDeleteFailure(result, fmt.Errorf("voice asset private cloud target is unavailable or inconsistent"))
	}
	provider := target.Cloud.Provider
	wireDialect := strings.TrimSpace(target.Cloud.WireDialect)
	if wireDialect == "" {
		if resolved, ok := connector.ResolveProviderWireDialect(provider, aicapabilities.VoiceCreate, ""); ok {
			wireDialect = resolved
		}
	}
	voiceDialect, dialectErr := connector.CloudDialectRegistry().ResolveVoice(wireDialect)
	if dialectErr != nil || voiceDialect == nil || !voiceDialect.HandlePolicy().SupportsDelete {
		return result
	}
	result.RetryAttemptCount = nextVoiceAssetDeleteRetryAttempt(asset)
	result.Attempted = true
	result.LastAttemptAt = time.Now().UTC()
	fail := func(err error) voiceAssetDeleteResult { return voiceAssetDeleteFailure(result, err) }
	bound, err := s.resolveVoiceAssetCloudLifecycle(asset, target, binding)
	if err != nil {
		return fail(err)
	}
	if jobID, cleanup := ctx.Value(unpublishedVoiceJobKey{}).(string); cleanup {
		assembly, exists := s.scenarioJobs.cloudResolvedAssembly(jobID)
		if !exists || assembly.CredentialCustodyRef == "" || assembly.Connector.ConnectorID != bound.connector.ConnectorID || assembly.AccountID != asset.GetSubjectUserId() {
			return fail(grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING))
		}
		bound.connector = connectorRecordWithCredentialCustody(assembly.Connector, assembly.CredentialCustodyRef)
	}
	driverTarget, connectorRecord := bound.target, bound.connector
	traceID := ulid.Make().String()
	dispatchAudit := remoteexecution.MediaDispatchAudit{
		AppID: asset.GetAppId(), AccountID: asset.GetSubjectUserId(), TraceID: traceID,
		CapabilityContract: "voice_asset.delete",
		ImplementationID:   bound.implementation.GetImplementationId(),
		DriverID:           bound.implementation.GetDriverId(), DriverDialect: bound.implementation.GetDriverDialect(),
		ConnectorID: connectorRecord.ConnectorID, Provider: driverTarget.Provider(), ProviderModelID: driverTarget.ProviderModelID(),
		WireDialect: driverTarget.WireDialect(), Region: driverTarget.Region(),
	}
	if err := s.auditCloudVoiceDeleteCapture(asset, bound, connectorRecord, driverTarget, traceID); err != nil {
		return fail(err)
	}
	if err := s.remoteMediaHost.DeleteVoiceAsset(ctx, connectorRecord, driverTarget, providerVoiceRef, dispatchAudit); err != nil {
		result = fail(err)
		if s.logger != nil {
			s.logger.Warn("provider voice delete failed",
				"provider", provider,
				"voice_asset_id", strings.TrimSpace(asset.GetVoiceAssetId()),
				"error", err,
			)
		}
		return result
	}
	result.Succeeded = true
	result.PendingReconciliation = false
	result.Exhausted = false
	return result
}

func voiceAssetDeleteFailure(result voiceAssetDeleteResult, err error) voiceAssetDeleteResult {
	result.Succeeded = false
	if result.ReconciliationRequired || result.DeleteSemantics == "best_effort_provider_delete" {
		result.PendingReconciliation = true
	}
	if result.RetryAttemptCount >= maxVoiceAssetDeleteRetryAttempts {
		result.PendingReconciliation = false
		result.Exhausted = true
	} else if result.PendingReconciliation {
		result.NextRetryAfter = nextVoiceAssetDeleteRetryAt(result.LastAttemptAt, result.RetryAttemptCount)
	}
	result.LastError = summarizeVoiceDeleteError(err)
	return result
}

func (s *Service) auditCloudVoiceDeleteCapture(
	asset *runtimev1.VoiceAsset,
	bound *voiceAssetCloudLifecycle,
	connectorRecord connector.ConnectorRecord,
	target remoteexecution.CloudDialectTarget,
	traceID string,
) error {
	if s == nil || s.audit == nil || asset == nil || bound == nil {
		return nil
	}
	providerModelTarget := map[string]any{
		"provider":     bound.cloudTarget.GetProvider(),
		"modelId":      bound.cloudTarget.GetModelId(),
		"wireDialect":  bound.cloudTarget.GetWireDialect(),
		"targetSource": bound.cloudTarget.GetTargetSource().String(),
	}
	if bindingID := strings.TrimSpace(bound.cloudTarget.GetProviderBindingId()); bindingID != "" {
		providerModelTarget["providerBindingId"] = bindingID
	}
	payload, err := structpb.NewStruct(map[string]any{
		"ai_config_route": "cloud", "capability_contract": "voice_asset.delete",
		"ai_config_source_capability_contract": bound.intent.CapabilityContract,
		"implementation_id":                    bound.implementation.GetImplementationId(), "driver_id": bound.implementation.GetDriverId(),
		"driver_dialect": bound.implementation.GetDriverDialect(), "wire_dialect": target.WireDialect(),
		"provider_model_target": providerModelTarget,
		"connector_id":          connectorRecord.ConnectorID, "provider": target.Provider(), "provider_model_id": target.ProviderModelID(),
		"provider_region": target.Region(), "transport_adapter": target.WireDialect(),
		"voice_asset_id": strings.TrimSpace(asset.GetVoiceAssetId()), "remote_execution_host": remoteexecution.ProviderHTTPMediaHostID,
		"remote_dispatch_state": "captured", "provider_voice_ref": "private", "secret_material": "absent",
	})
	if err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, err, grpcerr.ReasonOptions{})
	}
	if err := s.audit.AppendEventChecked(&runtimev1.AuditEventRecord{
		AppId: asset.GetAppId(), SubjectUserId: asset.GetSubjectUserId(), Domain: "runtime.ai",
		Operation: "cloud.voice_asset.delete.composition.capture", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId: traceID, Timestamp: timestamppb.New(time.Now().UTC()), Payload: payload,
	}); err != nil {
		return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, fmt.Errorf("write cloud voice delete composition audit: %w", err), grpcerr.ReasonOptions{})
	}
	return nil
}

func nextVoiceAssetDeleteRetryAttempt(asset *runtimev1.VoiceAsset) int {
	if asset == nil || asset.GetMetadata() == nil {
		return 1
	}
	previous := int(asset.GetMetadata().GetFields()["provider_delete_retry_attempt_count"].GetNumberValue())
	if previous < 0 {
		previous = 0
	}
	return previous + 1
}

func nextVoiceAssetDeleteRetryAt(lastAttempt time.Time, attempt int) time.Time {
	if lastAttempt.IsZero() {
		lastAttempt = time.Now().UTC()
	}
	if attempt < 1 {
		attempt = 1
	}
	backoff := voiceAssetDeleteRetryCooldown
	for i := 1; i < attempt; i++ {
		backoff *= 2
		if backoff > 5*time.Minute {
			backoff = 5 * time.Minute
			break
		}
	}
	return lastAttempt.UTC().Add(backoff)
}

func summarizeVoiceDeleteError(err error) string {
	if err == nil {
		return ""
	}
	message := strings.TrimSpace(err.Error())
	if message == "" {
		return ""
	}
	const maxLen = 240
	if len(message) > maxLen {
		return fmt.Sprintf("%s...", message[:maxLen])
	}
	return message
}

func (s *Service) ListPresetVoices(ctx context.Context, req *runtimev1.ListPresetVoicesRequest) (*runtimev1.ListPresetVoicesResponse, error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	appID, subjectUserID, err := validateListPresetVoicesRequest(req)
	if err != nil {
		return nil, err
	}
	head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: subjectUserID}
	caller, err := scenarioAppAIConfigCaller(ctx, head)
	if err != nil {
		return nil, err
	}
	if caller.accountNamespace != subjectUserID {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN)
	}
	return s.listPresetVoicesFromCapturedIntent(ctx, head)
}

// ListPresetVoicesForCapturedIntent is the Runtime-private owner-service
// delegation seam. The caller must place its canonical audio.synthesize intent
// on the in-process context; this method never consults an App AIConfig.
func (s *Service) ListPresetVoicesForCapturedIntent(ctx context.Context, req *runtimev1.ListPresetVoicesRequest) (*runtimev1.ListPresetVoicesResponse, error) {
	ctx, releaseModelAssets := localexecution.WithModelAssetUseScope(ctx)
	defer releaseModelAssets()

	appID, subjectUserID, err := validateListPresetVoicesRequest(req)
	if err != nil {
		return nil, err
	}
	intent, ok := executionintent.FromContext(ctx)
	if !ok || intent.CapabilityContract != capabilitydriver.AudioSynthesizeContract || (!intent.IsLocal() && !intent.IsAIConfigCloud()) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return s.listPresetVoicesFromCapturedIntent(ctx, &runtimev1.ScenarioRequestHead{
		AppId:         appID,
		SubjectUserId: subjectUserID,
		Selection:     effectiveSelectionForHead(ctx, nil),
	})
}

func validateListPresetVoicesRequest(req *runtimev1.ListPresetVoicesRequest) (string, string, error) {
	if req == nil || len(req.ProtoReflect().GetUnknown()) != 0 {
		return "", "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	appID := strings.TrimSpace(req.GetAppId())
	subjectUserID := strings.TrimSpace(req.GetSubjectUserId())
	if appID == "" || subjectUserID == "" {
		return "", "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	return appID, subjectUserID, nil
}

func (s *Service) listPresetVoicesFromCapturedIntent(ctx context.Context, head *runtimev1.ScenarioRequestHead) (*runtimev1.ListPresetVoicesResponse, error) {
	capturedCtx, intent, err := s.captureScenarioExecutionIntent(ctx, head, capabilitydriver.AudioSynthesizeContract)
	if err != nil {
		return nil, err
	}
	if intent.IsLocal() {
		return s.listSelectedLocalPresetVoices(capturedCtx, head.GetAppId(), head.GetSubjectUserId())
	}
	if !intent.IsAIConfigCloud() {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	return s.listCommittedCloudPresetVoices(capturedCtx, head)
}

// @nimi-authority: rule.nimi.runtime.model-catalog.r046
func (s *Service) listCommittedCloudPresetVoices(
	ctx context.Context,
	head *runtimev1.ScenarioRequestHead,
) (*runtimev1.ListPresetVoicesResponse, error) {
	composition, err := s.resolveCloudMediaRouteComposition(ctx, head, capabilitydriver.AudioSynthesizeContract)
	if err != nil {
		return nil, err
	}
	modelResolved := composition.target.ProviderModelID()
	providerType := composition.target.Provider()
	if composition.resolution.CatalogModel == nil {
		return &runtimev1.ListPresetVoicesResponse{ModelResolved: modelResolved, TraceId: ulid.Make().String()}, nil
	}
	voices, source, catalogVersion, err := resolveCatalogVoicesForSubject(ctx, modelResolved, providerType, s.speechCatalog)
	if err != nil {
		return nil, err
	}
	if catalogVersion == "" {
		catalogVersion = "n/a"
	}
	_ = grpc.SetHeader(ctx, metadata.Pairs(
		"x-nimi-voice-catalog-source", string(source),
		"x-nimi-voice-catalog-version", catalogVersion,
		"x-nimi-voice-count", strconv.Itoa(len(voices)),
	))

	if s.logger != nil {
		s.logger.Debug(
			"voice-list-resolved",
			"source", string(source),
			"catalog_source", string(source),
			"catalog_version", catalogVersion,
			"voice_count", len(voices),
			"model_resolved", strings.TrimSpace(modelResolved),
			"provider_type", providerType,
			"connector_id", composition.connector.ConnectorID,
		)
	}

	return &runtimev1.ListPresetVoicesResponse{
		Voices:        voices,
		ModelResolved: modelResolved,
		TraceId:       ulid.Make().String(),
	}, nil
}

func (s *Service) listSelectedLocalPresetVoices(
	ctx context.Context,
	appID string,
	subjectUserID string,
) (*runtimev1.ListPresetVoicesResponse, error) {
	selected, ok := localexecution.SelectedLocalExecutionFromContext(ctx, capabilitydriver.AudioSynthesizeContract)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if !validSelectedSpeechExecution(selected, capabilitydriver.AudioSynthesizeContract) || len(selected.ExactBindings) != 1 {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
	}
	driver, reason := s.capabilityDrivers.Resolve(
		capabilitydriver.AudioSynthesizeContract,
		capabilitydriver.IdentityFromProto(selected.DriverIdentity),
	)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	speechDriver, ok := driver.(capabilitydriver.SpeechPresetVoiceDriver)
	if !ok {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE)
	}
	bindings := make([]capabilitydriver.InvocationExactBinding, 0, len(selected.ExactBindings))
	for _, binding := range selected.ExactBindings {
		bindings = append(bindings, capabilitydriver.InvocationExactBinding{
			RequirementID:     binding.RequirementID,
			ModelAssetID:      binding.ModelAssetID,
			AbsolutePath:      binding.AbsolutePath,
			BundleDir:         binding.BundleDir,
			DeclaredFiles:     append([]string(nil), binding.DeclaredFiles...),
			VerifiedContentID: binding.VerifiedContentID,
			EntrySHA256:       binding.EntrySHA256,
		})
	}
	voices, err := speechDriver.ListPresetVoices(bindings)
	if err != nil {
		return nil, localSpeechInvocationError(err)
	}
	projected := make([]*runtimev1.VoicePresetDescriptor, 0, len(voices))
	for _, voice := range voices {
		projected = append(projected, &runtimev1.VoicePresetDescriptor{
			VoiceId:        voice.VoiceID,
			Name:           voice.Name,
			SupportedLangs: append([]string(nil), voice.SupportedLangs...),
			Labels: map[string]string{
				"route":      "local",
				"loadout_id": selected.LoadoutID,
			},
			Category: "local-preset",
		})
	}
	modelResolved := selected.ExactBindings[0].ModelAssetID
	_ = grpc.SetHeader(ctx, metadata.Pairs(
		"x-nimi-voice-catalog-source", "selected_local_loadout",
		"x-nimi-voice-count", strconv.Itoa(len(projected)),
		"x-nimi-app-id", appID,
		"x-nimi-subject-user-id", subjectUserID,
	))
	return &runtimev1.ListPresetVoicesResponse{
		Voices:        projected,
		ModelResolved: modelResolved,
		TraceId:       ulid.Make().String(),
	}, nil
}

func parseVoiceAssetPageToken(token string) (int, error) {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return 0, nil
	}
	offset, err := strconv.Atoi(trimmed)
	if err != nil || offset < 0 {
		return 0, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	return offset, nil
}
