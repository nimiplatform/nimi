package remoteexecution

import (
	"context"
	"errors"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
)

func (h *ProviderMediaHost) ExecuteVisualJob(ctx context.Context, conn connector.ConnectorRecord, target CloudDialectTarget, spec *runtimev1.ScenarioSpec, media mediacustody.ResolvedMedia, audit MediaDispatchAudit) (result MediaResponse, err error) {
	defer observeConnectionFailure(h.connectors, h.audit, conn)(&err)
	if err = h.recordDispatch(audit, "dispatch", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		return
	}
	reg := h.dialectRegistry()
	base, err := reg.Resolve(target.WireDialect(), target.CapabilityContract())
	if err != nil {
		return result, h.auditedError(audit, "error", err)
	}
	driver, ok := base.(nimillm.VisualJobDialect)
	if !ok {
		return result, h.auditedError(audit, "error", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED))
	}
	baseCtx := ctx
	ctx = h.jobOutboundContext(ctx, conn, audit)
	remote, err := requestScopedProviderTarget(ctx, h.connectors, h.allowLoopback, audit.AccountID, conn, target)
	if err != nil {
		return result, h.auditedError(audit, "error", err)
	}
	defer clearRequestScopedProviderTarget(remote)
	dest := buildDialectTarget(conn, target, remote)
	defer clearDialectTarget(&dest)
	dispatch := nimillm.WithProviderDispatchObserver(ctx, func() { NotifyImmediateDispatch(ctx) })
	attempt := aitelemetry.Begin(ctx)
	defer func() { finishCloudAttempt(attempt, result.Usage, err) }()
	prepare := h.jobOutboundContext(WithJobDispatchIntent(baseCtx, nil), conn, audit)
	urls, receipts, prepErr := h.prepareRelayInputs(prepare, audit, driver.Surface(dest.Quirks), media, nimillm.StagedInputRecorder(ctx))
	if len(receipts) > 0 {
		defer func() {
			if errors.Is(err, nimillm.ErrAsyncTaskYielded) {
				return
			}
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(prepare), 20*time.Second)
			defer cancel()
			disposition := h.CleanupRelayInputs(cleanup, audit, receipts)
			if cleanupErr := reportInputCleanup(baseCtx, disposition); cleanupErr != nil && err == nil {
				capabilitydriver.CloseArtifactBodies(result.ArtifactBodies)
				result, err = MediaResponse{}, cleanupErr
			}
		}()
	}
	if prepErr != nil {
		return result, h.auditedError(audit, "input_storage_error", prepErr)
	}
	if len(urls) > 0 {
		media = relayResolvedMedia{ResolvedMedia: media, surface: driver.Surface(dest.Quirks), urls: urls}
	}
	dispatch, reportExpiry := wrapProviderManagedExpiryRecorder(dispatch)
	defer func() {
		if reportErr := reportExpiry(baseCtx); reportErr != nil && err == nil {
			capabilitydriver.CloseArtifactBodies(result.ArtifactBodies)
			result, err = MediaResponse{}, reportErr
		}
	}()
	receipt, err := driver.SubmitVisualJob(dispatch, dest, spec, media)
	if err != nil {
		if nimillm.IsNativeCreateResponseUnavailable(err) {
			attempt.Unknown()
		}
		return result, h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	return h.completeAsyncMedia(dispatch, reg, dest, receipt, audit)
}

func wrapProviderManagedExpiryRecorder(ctx context.Context) (context.Context, func(context.Context) error) {
	record := nimillm.StagedInputRecorder(ctx)
	if record == nil {
		return ctx, func(context.Context) error { return nil }
	}
	expiry := make(map[int]struct{})
	wrapped := nimillm.WithStagedInputRecorder(ctx, func(input nimillm.StagedInputRecord) error {
		if err := record(input); err != nil {
			return err
		}
		if input.ProviderManagedExpiry {
			expiry[input.ContentIndex] = struct{}{}
		}
		return nil
	})
	return wrapped, func(baseCtx context.Context) error {
		if len(expiry) == 0 {
			return nil
		}
		return reportInputCleanup(baseCtx, nimillm.InputCleanupResult{
			Scope: "provider_upload", State: "unconfirmed", Unconfirmed: len(expiry),
			ReasonCode: runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED,
		})
	}
}

func (h *ProviderMediaHost) completeAsyncMedia(ctx context.Context, reg *nimillm.DialectRegistry, target nimillm.DialectTarget, receipt *nimillm.AsyncTaskReceipt, audit MediaDispatchAudit) (MediaResponse, error) {
	result, err := h.finishAsyncDialectTask(ctx, reg, target, receipt, audit)
	if errors.Is(err, nimillm.ErrAsyncTaskYielded) {
		return MediaResponse{}, err
	}
	if err != nil {
		return MediaResponse{}, h.auditedError(audit, dispatchExit(ctx, "error"), err)
	}
	if err = h.recordDispatch(audit, "complete", runtimev1.ReasonCode_ACTION_EXECUTED, false); err != nil {
		capabilitydriver.CloseArtifactBodies(result.ArtifactBodies)
		return MediaResponse{}, err
	}
	return result, nil
}
