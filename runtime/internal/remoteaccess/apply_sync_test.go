package remoteaccess

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/pion/webrtc/v4"
)

type applySyncTestHarness struct {
	accountSvc    *accountservice.Service
	kernel        *localappkernel.Kernel
	remoteSvc     *Service
	desktopCaller *runtimev1.AccountCaller
	secrets       *memoryBinarySecretStore
	server        *httptest.Server

	mu              sync.Mutex
	binding         *realmv1.PrimaryRuntimeBindingDto
	prepared        realmv1.PrimaryRuntimePrepareDto
	statusFailCount int
	statusCalls     []realmv1.RuntimeConnectionStatusDto
	answerCalls     []realmv1.RuntimeConnectionAnswerDto
	answerCh        chan realmv1.RuntimeConnectionAnswerDto
}

func newApplySyncTestHarness(t *testing.T, bindingID string) (*applySyncTestHarness, *hostRun) {
	t.Helper()
	h := &applySyncTestHarness{
		secrets:  newMemoryBinarySecretStore(),
		answerCh: make(chan realmv1.RuntimeConnectionAnswerDto, 8),
		desktopCaller: &runtimev1.AccountCaller{
			AppId:         "nimi.desktop",
			AppInstanceId: "desktop-1",
			DeviceId:      "device-1",
			Mode:          runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL,
		},
	}

	const controlSessionID = "2893d76e-607e-446c-bb9d-52a634ea3514"

	verifyProof := func(pubKeyB64, signatureB64 string, fields []any) {
		t.Helper()
		pubBytes, err := base64.RawURLEncoding.DecodeString(pubKeyB64)
		if err != nil {
			t.Errorf("decode public key: %v", err)
			return
		}
		sigBytes, err := base64.RawURLEncoding.DecodeString(signatureB64)
		if err != nil {
			t.Errorf("decode signature: %v", err)
			return
		}
		payload, _ := json.Marshal(append([]any{"nimi.primary-runtime/v1", "realm-local"}, fields...))
		if !ed25519.Verify(ed25519.PublicKey(pubBytes), payload, sigBytes) {
			t.Errorf("primary runtime control proof verification failed for fields %+v", fields)
		}
	}
	signalHash := func(parts []string) string {
		encoded, _ := json.Marshal(parts)
		sum := sha256.Sum256(encoded)
		return hex.EncodeToString(sum[:])
	}

	h.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case realmv1.GetMyPrimaryRuntimePath:
			h.mu.Lock()
			binding := h.binding
			h.mu.Unlock()
			_ = json.NewEncoder(w).Encode(realmv1.PrimaryRuntimeSnapshotDto{
				AccountId:  "acct-1",
				Binding:    binding,
				ServerTime: time.Now().UTC().Format(time.RFC3339Nano),
			})
		case realmv1.PrepareMyPrimaryRuntimePath:
			var req realmv1.PrimaryRuntimePrepareDto
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			h.mu.Lock()
			h.prepared = req
			h.mu.Unlock()
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(realmv1.PrimaryRuntimeIntentDto{
				IntentId:          "6b05fd00-4c98-40dd-9c0c-2ca0d9d60ab7",
				ExpectedAccountId: "acct-1",
				RuntimeId:         req.RuntimeId,
				DisplayName:       req.DisplayName,
				Operation:         req.Operation,
				ExpiresAt:         time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano),
				ConfirmationUrl:   "https://nimi.ai/account/runtime?intent=6b05fd00-4c98-40dd-9c0c-2ca0d9d60ab7",
			})
		case realmv1.RegisterPrimaryRuntimeControlPath:
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(realmv1.RuntimeControlRegisterResultDto{
				ControlSessionId: controlSessionID,
			})
		case realmv1.UpdatePrimaryRuntimeConnectionStatusPath:
			var req realmv1.RuntimeConnectionStatusDto
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			h.mu.Lock()
			binding := h.binding
			failRemaining := h.statusFailCount
			if failRemaining > 0 {
				h.statusFailCount--
			}
			h.statusCalls = append(h.statusCalls, req)
			h.mu.Unlock()
			if binding != nil {
				verifyProof(binding.PublicKey, req.Signature, []any{
					"signal-status",
					"acct-1",
					binding.RuntimeId,
					binding.BindingId,
					controlSessionID,
					signalHash([]string{req.ConnectionId, req.Status}),
					req.SignedAt,
				})
			}
			if failRemaining > 0 {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"reasonCode":"RUNTIME_COORDINATION_UNAVAILABLE"}`))
				return
			}
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(realmv1.RuntimeConnectionStateDto{
				ConnectionId: req.ConnectionId,
				BindingId:    req.BindingId,
				Status:       req.Status,
				ExpiresAt:    time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano),
			})
		case realmv1.AnswerPrimaryRuntimeConnectionPath:
			var req realmv1.RuntimeConnectionAnswerDto
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			h.mu.Lock()
			binding := h.binding
			h.answerCalls = append(h.answerCalls, req)
			h.mu.Unlock()
			if binding != nil {
				verifyProof(binding.PublicKey, req.Signature, []any{
					"signal-answer",
					"acct-1",
					binding.RuntimeId,
					binding.BindingId,
					controlSessionID,
					signalHash([]string{req.ConnectionId, req.AnswerSdp, req.RejectionReason}),
					req.SignedAt,
				})
			}
			statusText := "answered"
			if req.RejectionReason != "" {
				statusText = "rejected"
			}
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(realmv1.RuntimeConnectionStateDto{
				ConnectionId:    req.ConnectionId,
				BindingId:       req.BindingId,
				Status:          statusText,
				AnswerSdp:       req.AnswerSdp,
				RejectionReason: req.RejectionReason,
				ExpiresAt:       time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano),
			})
			select {
			case h.answerCh <- req:
			default:
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(h.server.Close)

	root := t.TempDir()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	db, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(context.Background(), db, identity, localappkernel.Options{HostInstallID: "apply-sync-unit", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	h.kernel = kernel

	custody := &memoryAccountCustody{}
	loginMaterial := accountservice.AccountMaterial{
		AccountID:          "acct-1",
		DisplayName:        "Nimi User",
		RealmEnvironmentID: "realm-local",
		RealmOrigin:        h.server.URL,
		AccessToken:        "access-1",
		AccessTokenExpires: time.Now().UTC().Add(10 * time.Minute),
		RefreshToken:       "refresh-1",
	}
	auditStore := auditlog.New(128)
	h.accountSvc = accountservice.New(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		accountservice.WithNonProductionHarnessMode(),
		accountservice.WithCustody(custody),
		accountservice.WithCustodyPartition("apply-sync-test"),
		accountservice.WithLoginExchanger(staticLoginExchanger{material: loginMaterial}),
		accountservice.WithRealmBaseURL(h.server.URL),
		accountservice.WithRealmHTTPClient(h.server.Client()),
		accountservice.WithAuditStore(auditStore),
		accountservice.WithPrimaryHostSecrets(h.secrets, "install-apply-sync\x00os-user"),
	)

	var instance protectedlocal.Identifier
	instance[0] = 9
	dispatch := func(context.Context, *Peer, Call, func([]byte) error) ([]byte, bool, error) {
		return nil, false, errors.New("unused")
	}
	h.remoteSvc = New(h.accountSvc, kernel, instance, dispatch, slog.New(slog.NewTextHandler(io.Discard, nil)), auditStore)
	t.Cleanup(h.remoteSvc.Close)

	begin, err := h.accountSvc.BeginLogin(context.Background(), &runtimev1.BeginLoginRequest{Caller: h.desktopCaller})
	if err != nil || !begin.GetAccepted() {
		t.Fatalf("BeginLogin: %v", err)
	}
	complete, err := h.accountSvc.CompleteLogin(context.Background(), &runtimev1.CompleteLoginRequest{
		Caller:         h.desktopCaller,
		LoginAttemptId: begin.GetLoginAttemptId(),
		Code:           "auth-code",
		State:          begin.GetState(),
		Nonce:          begin.GetNonce(),
	})
	if err != nil || !complete.GetAccepted() {
		t.Fatalf("CompleteLogin: %v", err)
	}

	desktopCtx := h.desktopPrincipalCtx(t)
	if _, err := h.accountSvc.PreparePrimaryRuntime(desktopCtx, &runtimev1.PreparePrimaryRuntimeRequest{
		Action:      "bind",
		DisplayName: "Test PC",
	}); err != nil {
		t.Fatalf("PreparePrimaryRuntime: %v", err)
	}
	h.mu.Lock()
	h.binding = &realmv1.PrimaryRuntimeBindingDto{
		BindingId:   bindingID,
		RuntimeId:   h.prepared.RuntimeId,
		PublicKey:   h.prepared.PublicKey,
		DisplayName: h.prepared.DisplayName,
		ValidAfter:  time.Now().Add(-time.Minute).UTC().Format(time.RFC3339Nano),
	}
	h.mu.Unlock()

	if _, err := h.remoteSvc.SetRemoteAccessEnabled(desktopCtx, &runtimev1.SetRemoteAccessEnabledRequest{
		ExpectedBindingId: bindingID,
		Enabled:           true,
	}); err != nil {
		t.Fatalf("SetRemoteAccessEnabled: %v", err)
	}

	control, err := h.accountSvc.BindPrimaryRuntimeControl(context.Background())
	if err != nil {
		t.Fatalf("BindPrimaryRuntimeControl: %v", err)
	}
	if err := h.accountSvc.RegisterPrimaryRuntimeControl(context.Background(), control); err != nil {
		t.Fatalf("RegisterPrimaryRuntimeControl: %v", err)
	}

	runCtx, runCancel := context.WithCancel(h.remoteSvc.ctx)
	t.Cleanup(runCancel)
	run := &hostRun{
		ctx:               runCtx,
		cancel:            runCancel,
		accountGeneration: control.State().AccountGeneration,
		primaryHostEpoch:  h.accountSvc.PrimaryHostIdentityEpoch(),
		scope: localappkernel.RemoteAccessScope{
			RealmEnvironmentID: "realm-local",
			AccountID:          "acct-1",
			BindingID:          bindingID,
		},
		control:          control,
		state:            runtimev1.RemoteAccessConnectionState_REMOTE_ACCESS_CONNECTION_STATE_LISTENING,
		pending:          make(map[string]pendingOffer),
		awaitingReported: make(map[string]struct{}),
		working:          make(map[string]peerWork),
		peers:            make(map[string]*Peer),
	}
	h.remoteSvc.mu.Lock()
	h.remoteSvc.run = run
	h.remoteSvc.mu.Unlock()

	return h, run
}

func (h *applySyncTestHarness) desktopPrincipalCtx(t *testing.T) context.Context {
	t.Helper()
	proj, gen, invalidated, ok := h.accountSvc.BindAuthenticatedRuntimeGeneration(context.Background())
	if !ok {
		t.Fatal("account not authenticated for desktop principal")
	}
	p := protectedprincipal.NewDirect("nimi.desktop", protectedlocal.DesktopAccountProductProfileID, protectedlocal.DesktopAccountProductProfileID, proj, gen, invalidated, make(chan struct{}))
	return protectedprincipal.With(context.Background(), p)
}

func (h *applySyncTestHarness) recordedStatusCalls() []realmv1.RuntimeConnectionStatusDto {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]realmv1.RuntimeConnectionStatusDto(nil), h.statusCalls...)
}

func (h *applySyncTestHarness) recordedAnswerCalls() []realmv1.RuntimeConnectionAnswerDto {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]realmv1.RuntimeConnectionAnswerDto(nil), h.answerCalls...)
}

func (h *applySyncTestHarness) confirmations(t *testing.T) []*runtimev1.AuditEventRecord {
	t.Helper()
	result, err := h.remoteSvc.audit.ListEvents(&runtimev1.ListAuditEventsRequest{Domain: "runtime.remote-access"})
	if err != nil {
		t.Fatal(err)
	}
	var events []*runtimev1.AuditEventRecord
	for _, event := range result.Events {
		if event.Operation == "remote_source.confirm" {
			events = append(events, event)
		}
	}
	return events
}

func makeRealWebRTCOfferSDP(t *testing.T) string {
	t.Helper()
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatalf("NewPeerConnection: %v", err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	if _, err := pc.CreateDataChannel("nimi-rpc", nil); err != nil {
		t.Fatalf("CreateDataChannel: %v", err)
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatalf("CreateOffer: %v", err)
	}
	done := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatalf("SetLocalDescription: %v", err)
	}
	<-done
	return pc.LocalDescription().SDP
}

func makeTestSyncPoll(
	binding *realmv1.PrimaryRuntimeBindingDto,
	connectionID string,
	offerStatus string,
	offerSDP string,
	clientID string,
	appID string,
	role string,
	appAccess []string,
	sourceRevision float64,
	ownerApprovedBindingID string,
) *accountservice.PrimaryRuntimeSync {
	now := time.Now().UTC()
	contextDTO := &realmv1.RuntimeClientContextDto{
		AccountId:              "acct-1",
		RealmEnvironmentId:     "realm-local",
		AppId:                  appID,
		ClientId:               clientID,
		ContextId:              "43515b26-263b-40f6-875e-04b022c37039",
		DisplayName:            "Remote App",
		ExpiresAt:              now.Add(time.Hour).Format(time.RFC3339Nano),
		OwnerApprovedBindingId: ownerApprovedBindingID,
		Primary: &realmv1.RuntimeClientPrimaryDto{
			BindingId:   binding.BindingId,
			RuntimeId:   binding.RuntimeId,
			PublicKey:   binding.PublicKey,
			DisplayName: binding.DisplayName,
			ValidAfter:  binding.ValidAfter,
		},
		Source: &realmv1.RuntimeClientSourceDto{
			AppId:          appID,
			ClientId:       clientID,
			DisplayName:    "Remote App",
			Kind:           "web",
			Origin:         "https://remote.example",
			RedirectUri:    "https://remote.example/callback",
			Role:           role,
			SourceRevision: sourceRevision,
			AppAccess:      appAccess,
		},
	}
	return &accountservice.PrimaryRuntimeSync{
		ObservedAt:        now,
		AuthorityDeadline: now.Add(time.Minute),
		Projection: &realmv1.RuntimeConnectionSyncResultDto{
			ServerTime:             now.Format(time.RFC3339Nano),
			AuthorizationExpiresAt: now.Add(time.Minute).Format(time.RFC3339Nano),
			SignalRevision:         "9f005926-59a2-45e0-9f5c-32bb68576901",
			Offers: []realmv1.RuntimeConnectionOfferDto{
				{
					ConnectionId: connectionID,
					Status:       offerStatus,
					OfferSdp:     offerSDP,
					ExpiresAt:    now.Add(time.Minute).Format(time.RFC3339Nano),
					Context:      contextDTO,
				},
			},
		},
	}
}

func TestApplySyncAutoAdmitsTier1OfferWhenOwnerApprovedBindingMatchesAndNotPaused(t *testing.T) {
	const (
		bindingID    = "14e92c91-d872-4a0e-9d72-4ea05bbea911"
		connectionID = "feb29b08-c6b3-46c4-a1fb-afb0a7344101"
	)
	h, run := newApplySyncTestHarness(t, bindingID)
	offerSDP := makeRealWebRTCOfferSDP(t)
	poll := makeTestSyncPoll(
		h.binding,
		connectionID,
		"pending",
		offerSDP,
		"app.tier1.web",
		"publisher.tier1",
		"app",
		[]string{"runtime.consume", "realm.data", "app.activity"},
		1,
		bindingID,
	)

	h.remoteSvc.applySync(run, poll)

	select {
	case answer := <-h.answerCh:
		if answer.ConnectionId != connectionID || answer.RejectionReason != "" || answer.AnswerSdp == "" {
			t.Fatalf("unexpected auto-admit answer: %+v", answer)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for auto-admitted Tier-1 WebRTC answer")
	}

	if calls := h.recordedStatusCalls(); len(calls) != 0 {
		t.Fatalf("auto-admitted Tier-1 offer must not report awaiting_pc_approval, got %+v", calls)
	}

	access, err := h.kernel.RemoteAccess().Source(context.Background(), run.scope, "app.tier1.web")
	if err != nil {
		t.Fatalf("expected auto-admitted source in kernel: %v", err)
	}
	if !access.AutoApproved || access.Paused || access.ApprovedRevision != 1 {
		t.Fatalf("unexpected auto-admitted source state: %+v", access)
	}
	h.remoteSvc.applySync(run, poll)
	events := h.confirmations(t)
	if len(events) != 1 {
		t.Fatalf("repeated poll recorded %d grants, want 1", len(events))
	}
	fields := events[0].Payload.AsMap()
	if events[0].SubjectUserId != run.scope.AccountID || events[0].AppId != "" ||
		fields["actor_role"] != "realm-owner" || fields["auto_approved"] != true ||
		fields["realm_environment_id"] != run.scope.RealmEnvironmentID ||
		fields["account_generation"] != strconv.FormatUint(run.accountGeneration, 10) ||
		fields["client_id"] != access.ClientID || fields["source_app_id"] != "publisher.tier1" ||
		fields["source_revision"] != float64(1) || fields["binding_id"] != bindingID {
		t.Fatalf("auto approval attributed to wrong owner: %v", events[0])
	}
}

func TestApplySyncRefusesAutoAdmitWhenPausedAndRejectsOffer(t *testing.T) {
	const (
		bindingID    = "14e92c91-d872-4a0e-9d72-4ea05bbea912"
		connectionID = "feb29b08-c6b3-46c4-a1fb-afb0a7344102"
	)
	h, run := newApplySyncTestHarness(t, bindingID)
	ctx := h.desktopPrincipalCtx(t)

	// Confirm Tier-1 source at rev 1, then pause it on PC.
	if err := h.kernel.RemoteAccess().ConfirmRegistrationWithOptions(ctx, run.scope, localappkernel.RegisterRemoteInput{
		AppID:              "publisher.tier1",
		DisplayName:        "Remote App",
		RealmEnvironmentID: run.scope.RealmEnvironmentID,
		ClientID:           "app.tier1.web",
		Origin:             "https://remote.example",
		RedirectURI:        "https://remote.example/callback",
		Role:               "app",
		SourceRevision:     1,
		RawDeclaration:     []string{"runtime.consume"},
	}, localappkernel.ConfirmRegistrationOptions{AutoApproved: true}); err != nil {
		t.Fatalf("seed source: %v", err)
	}
	if _, err := h.remoteSvc.SetRemoteSourcePaused(ctx, &runtimev1.SetRemoteSourcePausedRequest{
		ExpectedBindingId: bindingID,
		ClientId:          "app.tier1.web",
		Paused:            true,
	}); err != nil {
		t.Fatalf("SetRemoteSourcePaused: %v", err)
	}

	// Send rev 2 Tier-1 offer with matching ownerApprovedBindingId: Paused veto MUST hold.
	poll := makeTestSyncPoll(
		h.binding,
		connectionID,
		"pending",
		"v=0\r\ns=paused-offer\r\n",
		"app.tier1.web",
		"publisher.tier1",
		"app",
		[]string{"runtime.consume", "realm.data"},
		2,
		bindingID,
	)
	h.remoteSvc.applySync(run, poll)

	answers := h.recordedAnswerCalls()
	if len(answers) != 1 || answers[0].ConnectionId != connectionID || answers[0].RejectionReason != "SOURCE_NOT_ALLOWED" {
		t.Fatalf("expected paused source rejection SOURCE_NOT_ALLOWED, got %+v", answers)
	}
	if calls := h.recordedStatusCalls(); len(calls) != 0 {
		t.Fatalf("paused source must not report awaiting_pc_approval, got %+v", calls)
	}
	access, err := h.kernel.RemoteAccess().Source(context.Background(), run.scope, "app.tier1.web")
	if err != nil {
		t.Fatalf("read paused source: %v", err)
	}
	if !access.Paused || access.ApprovedRevision != 1 {
		t.Fatalf("paused veto was bypassed: %+v", access)
	}
	if events := h.confirmations(t); len(events) != 0 {
		t.Fatalf("paused veto recorded a grant: %v", events)
	}
	h.remoteSvc.mu.Lock()
	_, stillPending := run.pending[connectionID]
	h.remoteSvc.mu.Unlock()
	if stillPending {
		t.Fatal("rejected paused offer remained in run.pending")
	}
}

func TestApplySyncRefusesAutoAdmitAndReportsAwaitingPCApproval(t *testing.T) {
	const bindingID = "14e92c91-d872-4a0e-9d72-4ea05bbea913"
	const otherBindingID = "99999999-d872-4a0e-9d72-4ea05bbea913"

	cases := []struct {
		name                   string
		connectionID           string
		clientID               string
		role                   string
		appAccess              []string
		ownerApprovedBindingID string
	}{
		{
			name:                   "empty_owner_approved_binding",
			connectionID:           "feb29b08-c6b3-46c4-a1fb-afb0a7344110",
			clientID:               "app.nobinding.web",
			role:                   "app",
			appAccess:              []string{"runtime.consume"},
			ownerApprovedBindingID: "",
		},
		{
			name:                   "mismatched_owner_approved_binding",
			connectionID:           "feb29b08-c6b3-46c4-a1fb-afb0a7344111",
			clientID:               "app.wrongbinding.web",
			role:                   "app",
			appAccess:              []string{"runtime.consume", "realm.data"},
			ownerApprovedBindingID: otherBindingID,
		},
		{
			name:                   "tier2_remote_tunnel_scope",
			connectionID:           "feb29b08-c6b3-46c4-a1fb-afb0a7344112",
			clientID:               "app.tunnel.web",
			role:                   "app",
			appAccess:              []string{"runtime.consume", "remote.tunnel"},
			ownerApprovedBindingID: bindingID,
		},
		{
			name:                   "tier2_official_manager_role",
			connectionID:           "feb29b08-c6b3-46c4-a1fb-afb0a7344113",
			clientID:               "nimi.manager.web",
			role:                   "official_manager",
			appAccess:              []string{"runtime.consume"},
			ownerApprovedBindingID: bindingID,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, run := newApplySyncTestHarness(t, bindingID)
			poll := makeTestSyncPoll(
				h.binding,
				tc.connectionID,
				"pending",
				"v=0\r\ns=pending-offer\r\n",
				tc.clientID,
				"publisher.app",
				tc.role,
				tc.appAccess,
				1,
				tc.ownerApprovedBindingID,
			)

			h.remoteSvc.applySync(run, poll)

			if _, err := h.kernel.RemoteAccess().Source(context.Background(), run.scope, tc.clientID); !errors.Is(err, localappkernel.ErrNotFound) {
				t.Fatalf("expected source NOT to be auto-admitted, got err=%v", err)
			}
			if events := h.confirmations(t); len(events) != 0 {
				t.Fatalf("denied auto approval recorded a grant: %v", events)
			}
			if answers := h.recordedAnswerCalls(); len(answers) != 0 {
				t.Fatalf("pending non-auto-admitted offer must not be answered/rejected, got %+v", answers)
			}
			statuses := h.recordedStatusCalls()
			if len(statuses) != 1 || statuses[0].ConnectionId != tc.connectionID || statuses[0].Status != "awaiting_pc_approval" || statuses[0].BindingId != bindingID {
				t.Fatalf("expected single awaiting_pc_approval report, got %+v", statuses)
			}
			h.remoteSvc.mu.Lock()
			pending, ok := run.pending[tc.connectionID]
			h.remoteSvc.mu.Unlock()
			if !ok || pending.offer.Status != "awaiting_pc_approval" {
				t.Fatalf("expected pending offer updated to awaiting_pc_approval, got ok=%v status=%q", ok, pending.offer.Status)
			}
		})
	}
}

func TestApplySyncDeduplicatesAwaitingPCApprovalAndRetriesTransientFailure(t *testing.T) {
	const (
		bindingID     = "14e92c91-d872-4a0e-9d72-4ea05bbea914"
		connAlready   = "feb29b08-c6b3-46c4-a1fb-afb0a7344120"
		connPending   = "feb29b08-c6b3-46c4-a1fb-afb0a7344121"
		connTransient = "feb29b08-c6b3-46c4-a1fb-afb0a7344122"
	)
	h, run := newApplySyncTestHarness(t, bindingID)

	// 1. Offer already marked awaiting_pc_approval on Realm MUST NOT be duplicate-reported.
	alreadyPoll := makeTestSyncPoll(
		h.binding,
		connAlready,
		"awaiting_pc_approval",
		"v=0\r\ns=already-awaiting\r\n",
		"app.already.web",
		"publisher.app",
		"app",
		[]string{"runtime.consume", "remote.tunnel"},
		1,
		bindingID,
	)
	h.remoteSvc.applySync(run, alreadyPoll)
	if calls := h.recordedStatusCalls(); len(calls) != 0 {
		t.Fatalf("offer already in awaiting_pc_approval triggered duplicate status call: %+v", calls)
	}

	// 2. Pending offer reports awaiting_pc_approval once, then does NOT duplicate on subsequent syncs
	// whether Realm echoes awaiting_pc_approval or pending.
	pendingPoll := makeTestSyncPoll(
		h.binding,
		connPending,
		"pending",
		"v=0\r\ns=pending-once\r\n",
		"app.once.web",
		"publisher.app",
		"app",
		[]string{"runtime.consume"},
		1,
		"",
	)
	h.remoteSvc.applySync(run, pendingPoll)
	if calls := h.recordedStatusCalls(); len(calls) != 1 || calls[0].ConnectionId != connPending {
		t.Fatalf("expected 1 status report after initial pending sync, got %+v", calls)
	}
	awaitingFollowup := makeTestSyncPoll(
		h.binding,
		connPending,
		"awaiting_pc_approval",
		"v=0\r\ns=pending-once\r\n",
		"app.once.web",
		"publisher.app",
		"app",
		[]string{"runtime.consume"},
		1,
		"",
	)
	h.remoteSvc.applySync(run, awaitingFollowup)
	h.remoteSvc.applySync(run, pendingPoll)
	if calls := h.recordedStatusCalls(); len(calls) != 1 {
		t.Fatalf("subsequent syncs duplicated awaiting_pc_approval report: %+v", calls)
	}

	// 3. Transient failure on status endpoint does not poison dedup; next sync retries and then dedups.
	h.mu.Lock()
	h.statusFailCount = 1
	h.mu.Unlock()
	transientPoll := makeTestSyncPoll(
		h.binding,
		connTransient,
		"pending",
		"v=0\r\ns=transient\r\n",
		"app.transient.web",
		"publisher.app",
		"app",
		[]string{"runtime.consume"},
		1,
		"",
	)
	h.remoteSvc.applySync(run, transientPoll)
	h.remoteSvc.applySync(run, transientPoll)
	h.remoteSvc.applySync(run, transientPoll)
	var transientReports int
	for _, call := range h.recordedStatusCalls() {
		if call.ConnectionId == connTransient {
			transientReports++
		}
	}
	if transientReports != 2 {
		t.Fatalf("expected 1 failed attempt + 1 successful retry = 2 calls, got %d", transientReports)
	}
}
