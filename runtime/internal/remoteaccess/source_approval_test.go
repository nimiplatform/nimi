package remoteaccess

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
)

type approvalAuditBackend struct {
	*runtimepersistence.Backend
	beforeWrite func()
	failCommit  bool
}

func (b *approvalAuditBackend) WriteTx(ctx context.Context, write func(*sql.Tx) error) error {
	if b.beforeWrite != nil {
		b.beforeWrite()
	}
	return b.Backend.WriteTx(ctx, func(tx *sql.Tx) error {
		if err := write(tx); err != nil {
			return err
		}
		if b.failCommit {
			return errors.New("audit-only commit unavailable")
		}
		return nil
	})
}

func stageApproval(t *testing.T) (*applySyncTestHarness, *hostRun, pendingOffer) {
	t.Helper()
	const bindingID = "14e92c91-d872-4a0e-9d72-4ea05bbea922"
	h, run := newApplySyncTestHarness(t, bindingID)
	poll := makeTestSyncPoll(h.binding, "test-offer", "pending", "", "same.web.source", "publisher.app", "app", []string{"runtime.consume"}, 3, bindingID)
	pending := pendingOffer{offer: poll.Projection.Offers[0], deadline: time.Now().Add(time.Minute)}
	run.pending[pending.offer.ConnectionId] = pending
	return h, run, pending
}

func TestAutoApprovalAuditAndAccountCommitFailures(t *testing.T) {
	for _, stage := range []string{"before-write", "account-logout", "rebound", "host-promoted", "manual-host-promoted", "after-effect"} {
		t.Run(stage, func(t *testing.T) {
			h, run, pending := stageApproval(t)
			db, err := runtimepersistence.Open(nil, filepath.Join(t.TempDir(), "local-state.json"))
			if err != nil {
				t.Fatal(err)
			}
			backend := &approvalAuditBackend{Backend: db}
			t.Cleanup(func() { _ = db.Close() })
			h.remoteSvc.audit, err = auditlog.Open(backend, nil, 100)
			if err != nil {
				t.Fatal(err)
			}
			switch stage {
			case "before-write":
				if err := db.Close(); err != nil {
					t.Fatal(err)
				}
			case "account-logout":
				backend.beforeWrite = func() {
					result, err := h.accountSvc.Logout(context.Background(), &runtimev1.LogoutRequest{Caller: h.desktopCaller})
					if err != nil || !result.GetAccepted() {
						t.Fatalf("logout before final admission: %v", err)
					}
				}
			case "rebound":
				replacement := run.scope
				replacement.BindingID = "another-binding"
				if err := h.kernel.RemoteAccess().SetEnabled(run.ctx, replacement, true); err != nil {
					t.Fatal(err)
				}
			case "host-promoted", "manual-host-promoted":
				backend.beforeWrite = func() {
					ctx := h.desktopPrincipalCtx(t)
					if _, err := h.accountSvc.PreparePrimaryRuntime(ctx, &runtimev1.PreparePrimaryRuntimeRequest{
						Action: "reinitialize", DisplayName: "Replacement", ExpectedBindingId: run.scope.BindingID,
					}); err != nil {
						t.Fatal(err)
					}
					h.mu.Lock()
					next := *h.binding
					next.BindingId = "14e92c91-d872-4a0e-9d72-4ea05bbea923"
					next.RuntimeId, next.PublicKey, next.DisplayName = h.prepared.RuntimeId, h.prepared.PublicKey, h.prepared.DisplayName
					h.binding = &next
					h.mu.Unlock()
					state, err := h.accountSvc.GetPrimaryRuntimeState(ctx, &runtimev1.GetPrimaryRuntimeStateRequest{})
					if err != nil || !state.GetThisRuntime() || state.GetBindingId() != next.BindingId || h.accountSvc.PrimaryHostIdentityEpoch() == run.primaryHostEpoch {
						t.Fatalf("host was not replaced before approval: %v %v", state, err)
					}
				}
			case "after-effect":
				backend.failCommit = true
			}
			var diagnostic *runtimev1.ErrorInfo
			if stage == "manual-host-promoted" {
				_, err = h.remoteSvc.ConfirmRemoteSource(h.desktopPrincipalCtx(t), &runtimev1.ConfirmRemoteSourceRequest{
					PendingRequestId: pending.offer.ConnectionId, ExpectedBindingId: run.scope.BindingID,
				})
			} else {
				diagnostic, err = h.remoteSvc.tryAutoConfirmTier1Source(run, pending)
			}
			access, readErr := h.kernel.RemoteAccess().Source(context.Background(), run.scope, pending.offer.Context.ClientId)
			if stage == "after-effect" {
				if err != nil || diagnostic.GetReasonCode() != runtimev1.ReasonCode_AUDIT_RESULT_UNRECORDED ||
					readErr != nil || !access.AutoApproved || access.ApprovedRevision != 3 {
					t.Fatalf("committed source = %+v, diagnostic = %v, err = %v / %v", access, diagnostic, err, readErr)
				}
				backend.failCommit = false
				if _, err := h.remoteSvc.tryAutoConfirmTier1Source(run, pending); err == nil {
					t.Fatal("repeated consent granted the same revision twice")
				}
			} else if err == nil || diagnostic != nil || !errors.Is(readErr, localappkernel.ErrNotFound) {
				t.Fatalf("unauthorized grant = %+v, diagnostic = %v, err = %v / %v", access, diagnostic, err, readErr)
			}
			if stage != "before-write" && len(h.confirmations(t)) != 0 {
				t.Fatal("failed audit or denied approval left a grant record")
			}
		})
	}
}

func TestManualSourceApprovalAndPauseUseTheCurrentBinding(t *testing.T) {
	h, run, pending := stageApproval(t)
	ctx := h.desktopPrincipalCtx(t)
	clientID := pending.offer.Context.ClientId
	pending.offer.Context.OwnerApprovedBindingId = ""
	if _, err := h.remoteSvc.ConfirmRemoteSource(ctx, &runtimev1.ConfirmRemoteSourceRequest{
		PendingRequestId: pending.offer.ConnectionId, ExpectedBindingId: run.scope.BindingID,
	}); err != nil {
		t.Fatal(err)
	}
	events := h.confirmations(t)
	if len(events) != 1 {
		t.Fatalf("manual grants = %d, want 1", len(events))
	}
	fields := events[0].Payload.AsMap()
	if events[0].AppId != "nimi.desktop" || events[0].SubjectUserId != run.scope.AccountID ||
		fields["actor_role"] != "host-home" || fields["auto_approved"] != false ||
		fields["account_generation"] != strconv.FormatUint(run.accountGeneration, 10) ||
		fields["source_revision"] != float64(3) || fields["binding_id"] != run.scope.BindingID || fields["client_id"] != clientID {
		t.Fatalf("incorrect manual audit: %v", events[0])
	}
	peer := managementPeer(t, run.scope, run.accountGeneration)
	run.peers["existing"] = peer
	change := func(pause bool) *runtimev1.GetRemoteAccessStateResponse {
		result, err := h.remoteSvc.SetRemoteSourcePaused(ctx, &runtimev1.SetRemoteSourcePausedRequest{
			ClientId: clientID, ExpectedBindingId: run.scope.BindingID, Paused: pause,
		})
		if err != nil || result.State.BindingId != run.scope.BindingID || len(result.State.Sources) != 1 {
			t.Fatalf("pause %v: result = %v, err = %v", pause, result, err)
		}
		return result.State
	}
	if got := change(true); got.Sources[0].State != runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_PAUSED || peer.Live() || len(got.Connections) > 0 {
		t.Fatalf("paused source retained access: %v", got)
	}
	if got := change(false); got.Sources[0].State != runtimev1.RemoteSourceAccessState_REMOTE_SOURCE_ACCESS_STATE_ALLOWED || peer.Live() {
		t.Fatalf("resume revived the old peer or left the source paused: %v", got)
	}
	replacement := run.scope
	replacement.BindingID = "another-binding"
	if err := h.kernel.RemoteAccess().SetEnabled(ctx, replacement, true); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remoteSvc.SetRemoteSourcePaused(ctx, &runtimev1.SetRemoteSourcePausedRequest{
		ClientId: clientID, ExpectedBindingId: run.scope.BindingID, Paused: true,
	}); err == nil {
		t.Fatal("accepted a pause on an obsolete binding")
	}
}
