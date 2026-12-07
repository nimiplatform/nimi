package remoteexecution

import (
	"context"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

type OwnedMediaCleanupHost interface {
	CleanupOwnedMedia(context.Context, connector.ConnectorRecord, CloudDialectTarget, []nimillm.CloudVideoMediaReference, MediaDispatchAudit) nimillm.InputCleanupResult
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

func (h *ProviderMediaHost) openOSSInputClient(ctx context.Context, creds *ossmedia.Credentials) (*nimillm.OSSInputClient, error) {
	if h != nil && h.ossClientFactory != nil {
		return h.ossClientFactory(ctx, creds)
	}
	return nimillm.NewOSSInputClient(ctx, creds)
}

func (h *ProviderMediaHost) recordOSSInputCleanup(audit MediaDispatchAudit, result nimillm.InputCleanupResult) error {
	return h.recordDispatch(audit, "input_storage_cleanup", result.ReasonCode, false, &nimillm.ProviderTaskCleanupObservation{Outcome: result.Outcome(), ReasonCode: result.ReasonCode, OSSInputs: &result})
}

// @nimi-authority: rule.nimi.runtime.ai-provider.oss-input-storage
func (h *ProviderMediaHost) CleanupOwnedMedia(ctx context.Context, captured connector.ConnectorRecord, target CloudDialectTarget, references []nimillm.CloudVideoMediaReference, audit MediaDispatchAudit) (result nimillm.InputCleanupResult) {
	result = nimillm.InputCleanupResult{State: "unconfirmed", ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE}
	defer func() {
		if err := h.recordOSSInputCleanup(audit, result); err != nil {
			result.State = "unconfirmed"
			result.ReasonCode = mediaReasonCode(err)
		}
	}()
	jobID, err := connector.JobIDForCredentialCustodyRef(captured.CredentialCustodyRef)
	if err != nil || captured.MediaStorage == nil || target.Provider() != "dashscope" {
		return result
	}
	objects, err := nimillm.OSSObjectsForMedia(*captured.MediaStorage, jobID, references)
	if err != nil {
		return result
	}
	if len(objects) == 0 {
		result.State = "not_required"
		result.ReasonCode = runtimev1.ReasonCode_ACTION_EXECUTED
		return result
	}
	result.Unconfirmed = len(objects)
	if jobAuthorityFromContext(ctx) == nil {
		result.ReasonCode = runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN
		return result
	}
	ctx = h.jobOutboundContext(WithAsyncJob(ctx), captured, audit)
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, captured, target)
	if err != nil {
		result.ReasonCode = mediaReasonCode(err)
		return result
	}
	defer clearRequestScopedProviderTarget(remote)
	client, err := h.openOSSInputClient(ctx, remote.MediaStorage)
	if err != nil {
		result.ReasonCode = mediaReasonCode(err)
		return result
	}
	defer client.Close()
	bounded, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return client.Cleanup(bounded, objects)
}
