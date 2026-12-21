package remoteexecution

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type AIInputRelay interface {
	PrepareAIInputStaging(context.Context, string, realmv1.PrepareAiInputStagingDto, func() error) (realmv1.PreparedAiInputsDto, error)
	FinalizeAIInputStaging(context.Context, string, realmv1.AiInputLeaseSetDto, func() error) (realmv1.ReadyAiInputsDto, error)
	ReleaseAIInputStaging(context.Context, string, realmv1.AiInputLeaseSetDto, func() error) (realmv1.ReleasedAiInputsDto, error)
}

func (h *ProviderMediaHost) SetAIInputRelay(client AIInputRelay) { h.relay = client }

func (h *ProviderMediaHost) CleanupRelayInputs(ctx context.Context, audit MediaDispatchAudit, records []nimillm.StagedInputRecord) nimillm.InputCleanupResult {
	result := nimillm.InputCleanupResult{Scope: "realm_relay", State: "not_required", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}
	if len(records) == 0 {
		return result
	}
	set := realmv1.AiInputLeaseSetDto{AppId: audit.AppID, JobId: audit.JobID}
	for _, r := range records {
		set.LeaseIds = append(set.LeaseIds, r.StagingID)
	}
	result.State = "unconfirmed"
	result.Unconfirmed = len(records)
	result.ReasonCode = runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED
	if h.relay == nil {
		return result
	}
	admit := func() error { return withJobOutboundAuthority(ctx, audit.JobID, ctx.Err) }
	out, err := h.relay.ReleaseAIInputStaging(ctx, audit.AccountID, set, admit)
	if err != nil {
		return result
	}
	result.Unconfirmed = 0
	for _, r := range out.Items {
		switch r.State {
		case "deleted":
			result.Deleted++
		case "absent":
			result.Absent++
		case "failed":
			result.Failed++
		}
	}
	if result.Failed > 0 {
		result.State = "failed"
	} else {
		result.State = "deleted"
		result.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
	}
	return result
}

func (h *ProviderMediaHost) prepareRelayInputs(ctx context.Context, audit MediaDispatchAudit, surface nimillm.WireSurface, media mediacustody.ResolvedMedia, record func(nimillm.StagedInputRecord) error) (map[int]string, []nimillm.StagedInputRecord, error) {
	if media == nil {
		return nil, nil, nil
	}
	req := realmv1.PrepareAiInputStagingDto{AppId: audit.AppID, JobId: audit.JobID}
	var inputs []mediacustody.CapturedInput
	for _, role := range mediacustody.AllRoles() {
		rule := surface.SupportedInputRoles[role]
		for _, item := range media.ByRole(role) {
			mode := rule.InputTransportByKind[item.MediaKind]
			if item.SourceKind != mediacustody.SourceKindArtifact || mode != nimillm.InputTransportRelayRequired {
				continue
			}
			index := item.Ordinal
			if raw, ok := item.Attributes["content_index"]; ok {
				n, err := strconv.Atoi(raw)
				if err != nil {
					return nil, nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
				}
				index = n
			}
			inputs = append(inputs, item)
			req.Items = append(req.Items, realmv1.AiInputItemDto{ContentIndex: int64(index), MediaKind: strings.ToUpper(string(item.MediaKind)), MimeType: item.MIMEType, SizeBytes: item.SizeBytes, Sha256: strings.TrimPrefix(item.SHA256, "sha256:")})
		}
	}
	if len(inputs) == 0 {
		return nil, nil, nil
	}
	if audit.Route != runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD || audit.RoutePolicy == runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY {
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	if h.relay == nil || audit.JobID == "" || record == nil {
		return nil, nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_UNAVAILABLE)
	}
	// Realm controls its own HTTP attempts. The upload itself is guarded
	// by the provider HTTP transport.
	admit := func() error { return withJobOutboundAuthority(ctx, audit.JobID, ctx.Err) }
	prepared, err := h.relay.PrepareAIInputStaging(ctx, audit.AccountID, req, admit)
	if err != nil {
		return nil, nil, err
	}
	scope := realmv1.AiInputLeaseSetDto{AppId: audit.AppID, JobId: audit.JobID}
	receipts := make([]nimillm.StagedInputRecord, len(inputs))
	for i, r := range prepared.Items {
		scope.LeaseIds = append(scope.LeaseIds, r.LeaseId)
		receipts[i] = nimillm.StagedInputRecord{Mode: "realm_relay", ContentIndex: int(r.ContentIndex), StagingID: r.LeaseId, SHA256: req.Items[i].Sha256, ExpiresAt: r.PutExpiresAt}
	}
	for _, receipt := range receipts {
		if err := record(receipt); err != nil {
			return nil, receipts, err
		}
	}
	for i, r := range prepared.Items {
		if err := h.putRelayInput(ctx, media, inputs[i], r); err != nil {
			return nil, receipts, err
		}
		receipts[i].PutComplete = true
		if err := record(receipts[i]); err != nil {
			return nil, receipts, err
		}
	}
	final, err := h.relay.FinalizeAIInputStaging(ctx, audit.AccountID, scope, admit)
	if err != nil {
		return nil, receipts, err
	}
	urls := make(map[int]string, len(final.Items))
	for i, r := range final.Items {
		receipts[i].ExpiresAt = r.DownloadExpiresAt
		if err := record(receipts[i]); err != nil {
			return nil, receipts, err
		}
		urls[receipts[i].ContentIndex] = r.DownloadUrl
	}
	return urls, receipts, nil
}

func (h *ProviderMediaHost) putRelayInput(ctx context.Context, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput, prepared realmv1.PreparedAiInputDto) error {
	body, err := media.Open(ctx, item)
	if err != nil {
		return err
	}
	seconds := min(int64(600), max(int64(60), (item.SizeBytes+262143)/262144))
	ctx, cancel := context.WithTimeout(ctx, time.Duration(seconds)*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, prepared.UploadUrl, body)
	if err != nil {
		_ = body.Close()
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONTRACT_INVALID)
	}
	req.ContentLength = item.SizeBytes
	for key, value := range prepared.RequiredHeaders {
		if key != "content-length" {
			req.Header.Set(key, value)
		}
	}
	client, err := nimillm.NewSecuredHTTPClient(ctx, prepared.UploadUrl, h.allowLoopback)
	if err != nil {
		_ = body.Close()
		return err
	}
	client.Timeout = 0 // The upload context owns the size-dependent deadline.
	res, err := client.Do(req)
	if err == nil {
		_ = res.Body.Close()
		if res.StatusCode >= 200 && res.StatusCode < 300 {
			return nil
		}
	} else if requestErr, ok := err.(*url.Error); ok {
		// Keep the original admission error without the signed upload URL
		// added by http.Client. Network and storage errors remain retryable.
		switch status.Code(requestErr.Err) {
		case codes.FailedPrecondition, codes.PermissionDenied, codes.Unauthenticated:
			if _, typed := grpcerr.ExtractReasonCode(requestErr.Err); typed {
				return requestErr.Err
			}
		}
	}
	return aidiagnostic.New(codes.Unavailable, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.Transport, Retryable: true}, "temporary media upload failed")
}

type inputCleanupObserverKey struct{}

func WithInputCleanupObserver(ctx context.Context, observer func(nimillm.InputCleanupResult) error) context.Context {
	return context.WithValue(ctx, inputCleanupObserverKey{}, observer)
}

func reportInputCleanup(ctx context.Context, result nimillm.InputCleanupResult) error {
	if observer, _ := ctx.Value(inputCleanupObserverKey{}).(func(nimillm.InputCleanupResult) error); observer != nil {
		return observer(result)
	}
	return nil
}

type relayResolvedMedia struct {
	mediacustody.ResolvedMedia
	surface nimillm.WireSurface
	urls    map[int]string
}

func (m relayResolvedMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	items := append([]mediacustody.CapturedInput(nil), m.ResolvedMedia.ByRole(role)...)
	for i := range items {
		item := &items[i]
		if item.SourceKind != mediacustody.SourceKindArtifact || m.surface.SupportedInputRoles[role].InputTransportByKind[item.MediaKind] != nimillm.InputTransportRelayRequired {
			continue
		}
		index := item.Ordinal
		if raw := item.Attributes["content_index"]; raw != "" {
			index, _ = strconv.Atoi(raw)
		}
		item.SourceKind, item.RemoteURL = mediacustody.SourceKindHTTPSURL, m.urls[index]
	}
	return items
}
