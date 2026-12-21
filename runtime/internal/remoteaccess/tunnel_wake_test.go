package remoteaccess

import (
	"context"
	"errors"
	"io"
	"sync"
	"testing"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/pion/webrtc/v4"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func TestRemoteErrorFrameExtractsDiagnosticAndRejectsClientDiagnostic(t *testing.T) {
	diagErr := aidiagnostic.New(
		codes.ResourceExhausted,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         "openai.responses",
			UpstreamStatus:  aidiagnostic.StatusPtr(429),
			UpstreamCode:    "rate_limit_exceeded",
			UpstreamMessage: "Rate limit exceeded",
		},
		"rate limited",
	)
	frame := remoteErrorFrame(42, diagErr)
	if frame.GetDiagnostic() == nil || frame.GetDiagnostic().GetUpstreamCode() != "rate_limit_exceeded" || frame.GetDiagnostic().GetUpstreamStatus() != 429 {
		t.Fatalf("remoteErrorFrame lost diagnostic: %+v", frame.GetDiagnostic())
	}

	p := &Peer{ctx: context.Background(), calls: make(map[uint32]context.CancelFunc)}
	err := p.receive(&runtimev1.RemoteTransportFrame{
		Kind:       runtimev1.RemoteTransportFrameKind_REMOTE_TRANSPORT_FRAME_KIND_REQUEST,
		RequestId:  1,
		Method:     "/nimi.runtime.v1.RuntimeAiService/GetAppAIConfig",
		ChunkEnd:   true,
		Diagnostic: &runtimev1.ExecutionDiagnostic{UpstreamCode: "spoofed"},
	})
	if err == nil {
		t.Fatal("client-sent frame with Diagnostic != nil was accepted")
	}
}

func TestTier1AutoConfirmAndNonTerminalOfferStatus(t *testing.T) {
	if !isNonTerminalOfferStatus("pending") || !isNonTerminalOfferStatus("awaiting_pc_approval") || isNonTerminalOfferStatus("rejected") {
		t.Fatal("non-terminal offer status check mismatch")
	}

	const bindingID = "14e92c91-d872-4a0e-9d72-4ea05bbea918"
	h, run := newApplySyncTestHarness(t, bindingID)
	ctx := h.desktopPrincipalCtx(t)
	scope := run.scope
	confirm := func(client *realmv1.RuntimeClientContextDto, ownerBinding string) error {
		client.Primary = &realmv1.RuntimeClientPrimaryDto{BindingId: bindingID}
		client.OwnerApprovedBindingId = ownerBinding
		pending := pendingOffer{offer: realmv1.RuntimeConnectionOfferDto{ConnectionId: "offer", Context: client}, deadline: time.Now().Add(time.Minute)}
		run.pending["offer"] = pending
		_, err := h.remoteSvc.tryAutoConfirmTier1Source(run, pending)
		return err
	}
	tier1Client := &realmv1.RuntimeClientContextDto{
		AccountId:          scope.AccountID,
		RealmEnvironmentId: scope.RealmEnvironmentID,
		ClientId:           "app.tier1.web",
		AppId:              "publisher.tier1",
		Source: &realmv1.RuntimeClientSourceDto{
			ClientId:       "app.tier1.web",
			AppId:          "publisher.tier1",
			DisplayName:    "Tier 1 App",
			Origin:         "https://tier1.example",
			RedirectUri:    "https://tier1.example/cb",
			Role:           "app",
			SourceRevision: 1,
			AppAccess:      []string{"runtime.consume", "realm.data", "app.activity"},
		},
	}

	// Empty or mismatched ownerApprovedBindingID fails closed.
	if err := confirm(tier1Client, ""); err == nil {
		t.Fatalf("empty ownerApprovedBindingID admitted: %v", err)
	}
	// Tier-2 domain (remote.tunnel) fails closed even with matching ownerApprovedBindingID.
	tier2Client := &realmv1.RuntimeClientContextDto{
		AccountId:          scope.AccountID,
		RealmEnvironmentId: scope.RealmEnvironmentID,
		ClientId:           "app.tier2.web",
		AppId:              "publisher.tier2",
		Source: &realmv1.RuntimeClientSourceDto{
			ClientId:       "app.tier2.web",
			AppId:          "publisher.tier2",
			DisplayName:    "Tier 2 Tunnel App",
			Origin:         "https://tier2.example",
			RedirectUri:    "https://tier2.example/cb",
			Role:           "app",
			SourceRevision: 1,
			AppAccess:      []string{"runtime.consume", "remote.tunnel"},
		},
	}
	if err := confirm(tier2Client, bindingID); err == nil {
		t.Fatalf("Tier-2 remote.tunnel source was auto-confirmed: %v", err)
	}

	// Valid Tier-1 source auto-confirms with AutoApproved=true.
	if err := confirm(tier1Client, bindingID); err != nil {
		t.Fatalf("valid Tier-1 auto-confirm: %v", err)
	}
	// Pausing on PC vetoes subsequent Tier-1 auto-confirm atomically.
	if _, err := h.remoteSvc.SetRemoteSourcePaused(ctx, &runtimev1.SetRemoteSourcePausedRequest{
		ExpectedBindingId: bindingID, ClientId: "app.tier1.web", Paused: true,
	}); err != nil {
		t.Fatal(err)
	}
	tier1Client.Source.SourceRevision = 2
	if err := confirm(tier1Client, bindingID); err == nil {
		t.Fatalf("paused Tier-1 source bypassed veto: %v", err)
	}
}

type mockWakeSubscriberStream struct {
	ctx  context.Context
	mu   sync.Mutex
	sent chan *runtimev1.SubscribeRemoteAppWakeRequestsResponse
}

func (m *mockWakeSubscriberStream) Send(msg *runtimev1.SubscribeRemoteAppWakeRequestsResponse) error {
	m.sent <- msg
	return nil
}
func (m *mockWakeSubscriberStream) Context() context.Context     { return m.ctx }
func (m *mockWakeSubscriberStream) SetHeader(metadata.MD) error  { return nil }
func (m *mockWakeSubscriberStream) SendHeader(metadata.MD) error { return nil }
func (m *mockWakeSubscriberStream) SetTrailer(metadata.MD)       {}
func (m *mockWakeSubscriberStream) SendMsg(any) error            { return nil }
func (m *mockWakeSubscriberStream) RecvMsg(any) error            { return nil }

type mockServeLocalAppTunnelStream struct {
	ctx  context.Context
	recv chan *runtimev1.ServeLocalAppTunnelRequest
	sent chan *runtimev1.ServeLocalAppTunnelResponse
}

func (m *mockServeLocalAppTunnelStream) Send(resp *runtimev1.ServeLocalAppTunnelResponse) error {
	m.sent <- resp
	return nil
}
func (m *mockServeLocalAppTunnelStream) Recv() (*runtimev1.ServeLocalAppTunnelRequest, error) {
	select {
	case <-m.ctx.Done():
		return nil, m.ctx.Err()
	case req, ok := <-m.recv:
		if !ok {
			return nil, io.EOF
		}
		return req, nil
	}
}
func (m *mockServeLocalAppTunnelStream) Context() context.Context     { return m.ctx }
func (m *mockServeLocalAppTunnelStream) SetHeader(metadata.MD) error  { return nil }
func (m *mockServeLocalAppTunnelStream) SendHeader(metadata.MD) error { return nil }
func (m *mockServeLocalAppTunnelStream) SetTrailer(metadata.MD)       {}
func (m *mockServeLocalAppTunnelStream) SendMsg(any) error            { return nil }
func (m *mockServeLocalAppTunnelStream) RecvMsg(any) error            { return nil }

func TestRemoteWakeLifecycleAndHomeOnlySelectors(t *testing.T) {
	h := newRemoteAccessTestHarness(t)
	h.login(t)
	const bindingID = "14e92c91-d872-4a0e-9d72-4ea05bbea919"
	h.prepareAndPromotePrimaryBinding(t, bindingID)
	desktopCtx := h.desktopPrincipalCtx(t)
	if _, err := h.remoteSvc.SetRemoteAccessEnabled(desktopCtx, &runtimev1.SetRemoteAccessEnabledRequest{ExpectedBindingId: bindingID, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	p, err := h.remoteSvc.caller(desktopCtx, true)
	if err != nil {
		t.Fatal(err)
	}
	scope := localappkernel.RemoteAccessScope{RealmEnvironmentID: p.RealmEnvironment, AccountID: p.AccountID, BindingID: bindingID}

	// Register a local installed App (target of remote tunnel & wake), a dev registration (tunnel-only, no wake), and an unrelated local App.
	localReg, err := h.kernel.Registrations().RegisterInstalled(context.Background(), localappkernel.RegisterInstalledInput{
		AppID: "publisher.anythingllm", DisplayName: "AnythingLLM", SourceClass: localappkernel.SourceClassUserImported,
		SourceRef: "user:anythingllm@1.0.0", ProjectRoot: "/installed/anythingllm", ManifestPath: "/installed/anythingllm/app-info.yaml",
		RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, ImmutableLineageID: "lineage-anythingllm-1",
		ProvenanceRevision: 1, ExecutionProfileRef: "windows-x86_64", HostExecutableDigest: "sha256:aaa", PayloadRootDigest: "sha256:bbb",
	})
	if err != nil {
		t.Fatal(err)
	}
	devReg, err := h.kernel.Registrations().RegisterDevelopment(context.Background(), localappkernel.RegisterDevelopmentInput{
		AppID: "publisher.anythingllm", DisplayName: "AnythingLLM Dev", SourceRef: "local:anythingllm",
		ProjectRoot: "/projects/anythingllm", ManifestPath: "/projects/anythingllm/nimi.app.yaml",
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:dev",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.remoteSvc.SetInstalledAppRemoteWakePolicy(desktopCtx, &runtimev1.SetInstalledAppRemoteWakePolicyRequest{
		LaunchSelector: []byte(devReg.RegistrationHandle), AllowRemoteWake: true, ExpectedBindingId: bindingID,
	}); status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("SetInstalledAppRemoteWakePolicy(local_development) err = %v, want FailedPrecondition", err)
	}
	otherAppReg, err := h.kernel.Registrations().RegisterDevelopment(context.Background(), localappkernel.RegisterDevelopmentInput{
		AppID: "publisher.other", DisplayName: "Other App", SourceRef: "local:other",
		ProjectRoot: "/projects/other", ManifestPath: "/projects/other/nimi.app.yaml",
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:bbb",
	})
	if err != nil {
		t.Fatal(err)
	}
	// Stage pending offers on the active hostRun so confirmation goes strictly through ConfirmRemoteSource RPC.
	runCtx, cancelRun := context.WithCancel(context.Background())
	defer cancelRun()
	tunnelReqID := "pending-tunnel-anythingllm"
	nonTunnelReqID := "pending-nontunnel-reader"
	h.remoteSvc.mu.Lock()
	h.remoteSvc.run = &hostRun{
		ctx:               runCtx,
		cancel:            cancelRun,
		scope:             scope,
		accountGeneration: p.AccountGeneration,
		primaryHostEpoch:  h.accountSvc.PrimaryHostIdentityEpoch(),
		pending: map[string]pendingOffer{
			tunnelReqID: {
				deadline: time.Now().Add(time.Minute),
				offer: realmv1.RuntimeConnectionOfferDto{
					ConnectionId: tunnelReqID,
					Context: &realmv1.RuntimeClientContextDto{
						AccountId:          scope.AccountID,
						RealmEnvironmentId: scope.RealmEnvironmentID,
						ClientId:           "anythingllm.web",
						AppId:              "publisher.anythingllm",
						Source: &realmv1.RuntimeClientSourceDto{
							ClientId:       "anythingllm.web",
							AppId:          "publisher.anythingllm",
							DisplayName:    "AnythingLLM Web",
							Origin:         "https://anythingllm.example",
							RedirectUri:    "https://anythingllm.example/cb",
							Role:           "app",
							SourceRevision: 1,
							AppAccess:      []string{"runtime.consume", "remote.tunnel"},
						},
					},
				},
			},
			nonTunnelReqID: {
				deadline: time.Now().Add(time.Minute),
				offer: realmv1.RuntimeConnectionOfferDto{
					ConnectionId: nonTunnelReqID,
					Context: &realmv1.RuntimeClientContextDto{
						AccountId:          scope.AccountID,
						RealmEnvironmentId: scope.RealmEnvironmentID,
						ClientId:           "reader.web",
						AppId:              "publisher.anythingllm",
						Source: &realmv1.RuntimeClientSourceDto{
							ClientId:       "reader.web",
							AppId:          "publisher.anythingllm",
							DisplayName:    "Reader Web",
							Origin:         "https://reader.example",
							RedirectUri:    "https://reader.example/cb",
							Role:           "app",
							SourceRevision: 1,
							AppAccess:      []string{"runtime.consume"},
						},
					},
				},
			},
		},
		awaitingReported: make(map[string]struct{}),
		working:          make(map[string]peerWork),
		peers:            make(map[string]*Peer),
	}
	h.remoteSvc.mu.Unlock()

	// Reject missing selector, unknown selector, and wrong-app selector for remote.tunnel sources.
	for name, selector := range map[string]string{
		"empty":     "",
		"unknown":   "rar_v1_nonexistent",
		"wrong_app": otherAppReg.RegistrationHandle,
	} {
		if _, err := h.remoteSvc.ConfirmRemoteSource(desktopCtx, &runtimev1.ConfirmRemoteSourceRequest{
			PendingRequestId:        tunnelReqID,
			ExpectedBindingId:       bindingID,
			BoundWakeLaunchSelector: selector,
		}); status.Code(err) != codes.InvalidArgument {
			t.Fatalf("ConfirmRemoteSource(%s selector) err = %v, want InvalidArgument", name, err)
		}
	}
	// Reject non-empty selector for a non-tunnel source.
	if _, err := h.remoteSvc.ConfirmRemoteSource(desktopCtx, &runtimev1.ConfirmRemoteSourceRequest{
		PendingRequestId:        nonTunnelReqID,
		ExpectedBindingId:       bindingID,
		BoundWakeLaunchSelector: localReg.RegistrationHandle,
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("ConfirmRemoteSource(non-tunnel with selector) err = %v, want InvalidArgument", err)
	}

	// Confirm the Tier-2 tunnel source through the real ConfirmRemoteSource RPC with exact local selector.
	confirmResp, err := h.remoteSvc.ConfirmRemoteSource(desktopCtx, &runtimev1.ConfirmRemoteSourceRequest{
		PendingRequestId:        tunnelReqID,
		ExpectedBindingId:       bindingID,
		BoundWakeLaunchSelector: localReg.RegistrationHandle,
	})
	if err != nil {
		t.Fatalf("ConfirmRemoteSource(valid tunnel selector): %v", err)
	}
	if len(confirmResp.GetState().GetSources()) == 0 {
		t.Fatalf("ConfirmRemoteSource returned empty sources: %+v", confirmResp.GetState())
	}
	// Also reject binding a remote.tunnel source to a remote registration handle.
	remoteAccessEntry, err := h.kernel.RemoteAccess().Source(context.Background(), scope, "anythingllm.web")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.remoteSvc.ConfirmRemoteSource(desktopCtx, &runtimev1.ConfirmRemoteSourceRequest{
		PendingRequestId:        tunnelReqID,
		ExpectedBindingId:       bindingID,
		BoundWakeLaunchSelector: remoteAccessEntry.RegistrationHandle,
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("ConfirmRemoteSource(remote registration handle) err = %v, want InvalidArgument", err)
	}
	// Clear pending non-tunnel offer so Home state projection checks below stay focused on anythingllm.web.
	h.remoteSvc.mu.Lock()
	delete(h.remoteSvc.run.pending, nonTunnelReqID)
	delete(h.remoteSvc.run.pending, tunnelReqID)
	h.remoteSvc.mu.Unlock()

	remoteReg, err := h.kernel.Registrations().GetActiveByHandle(context.Background(), remoteAccessEntry.RegistrationHandle)
	if err != nil {
		t.Fatal(err)
	}

	remoteDecisionCtx := func(op accountservice.LocalAppOperation) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID:            scope.AccountID,
			RealmEnvironmentID:   scope.RealmEnvironmentID,
			AppID:                remoteReg.AppID,
			RegisteredAppSubject: remoteReg.RegisteredAppSubject,
			Operation:            op,
			TrustClass:           accountservice.LocalAppTrustClassRemote,
		})
	}

	// 1. Default wake policy is OFF -> GetRemoteAppTunnelStatus reports wake_policy_enabled=false & RequestRemoteAppWake returns WAKE_DISABLED.
	st, err := h.remoteSvc.GetRemoteAppTunnelStatus(remoteDecisionCtx(accountservice.LocalAppOperationRemoteAppTunnelStatusGet), &runtimev1.GetRemoteAppTunnelStatusRequest{})
	if err != nil || st.GetTunnelReady() || st.GetWakePolicyEnabled() || st.GetDesktopHomeAvailable() {
		t.Fatalf("initial tunnel status = %+v, err=%v", st, err)
	}
	wakeResp, err := h.remoteSvc.RequestRemoteAppWake(remoteDecisionCtx(accountservice.LocalAppOperationRemoteAppWakeRequest), &runtimev1.RequestRemoteAppWakeRequest{})
	if err != nil || wakeResp.GetStatus() != runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_WAKE_DISABLED {
		t.Fatalf("wake while disabled = %+v, err=%v", wakeResp, err)
	}

	// 2. Remote manager CANNOT call SetInstalledAppRemoteWakePolicy (Home-only) and CANNOT see BoundWakeLaunchSelector or WakePolicies in GetRemoteAccessState.
	remoteMgrPrincipal := protectedprincipal.NewDirect(
		"nimi.account-manager", protectedprincipal.RemoteRuntimeOwnerProfileID, protectedprincipal.RemoteRuntimeOwnerProfileID,
		&runtimev1.AccountProjection{AccountId: p.AccountID, RealmEnvironmentId: p.RealmEnvironment},
		p.AccountGeneration, make(chan struct{}), make(chan struct{}),
	)
	remoteMgrCtx := protectedprincipal.With(context.Background(), remoteMgrPrincipal)
	if _, err := h.remoteSvc.SetInstalledAppRemoteWakePolicy(remoteMgrCtx, &runtimev1.SetInstalledAppRemoteWakePolicyRequest{
		LaunchSelector: []byte(localReg.RegistrationHandle), AllowRemoteWake: true, ExpectedBindingId: bindingID,
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("remote manager mutated wake policy: %v", err)
	}

	// 3. Desktop Home enables wake policy for exact launch_selector.
	setResp, err := h.remoteSvc.SetInstalledAppRemoteWakePolicy(desktopCtx, &runtimev1.SetInstalledAppRemoteWakePolicyRequest{
		LaunchSelector: []byte(localReg.RegistrationHandle), AllowRemoteWake: true, ExpectedBindingId: bindingID,
	})
	if err != nil || len(setResp.GetState().GetWakePolicies()) != 1 || !setResp.GetState().GetWakePolicies()[0].GetAllowRemoteWake() {
		t.Fatalf("SetInstalledAppRemoteWakePolicy = %+v, err=%v", setResp, err)
	}
	if len(setResp.GetState().GetSources()) != 1 || string(setResp.GetState().GetSources()[0].GetBoundWakeLaunchSelector()) != localReg.RegistrationHandle {
		t.Fatalf("Home projection missing bound_wake_launch_selector: %+v", setResp.GetState().GetSources())
	}
	// Remote manager projection MUST omit WakePolicies and BoundWakeLaunchSelector.
	mgrState, err := h.remoteSvc.GetRemoteAccessState(remoteMgrCtx, &runtimev1.GetRemoteAccessStateRequest{})
	if err != nil || len(mgrState.GetWakePolicies()) != 0 || len(mgrState.GetSources()[0].GetBoundWakeLaunchSelector()) != 0 {
		t.Fatalf("remote manager leaked Home-only selector/wake policy: %+v, err=%v", mgrState, err)
	}

	// 4. Wake policy ON + NO Desktop Home subscriber -> IMMEDIATELY returns DESKTOP_HOME_UNAVAILABLE.
	wakeResp, err = h.remoteSvc.RequestRemoteAppWake(remoteDecisionCtx(accountservice.LocalAppOperationRemoteAppWakeRequest), &runtimev1.RequestRemoteAppWakeRequest{})
	if err != nil || wakeResp.GetStatus() != runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_DESKTOP_HOME_UNAVAILABLE {
		t.Fatalf("wake without Home subscriber = %+v, err=%v", wakeResp, err)
	}

	// 5. Attach Desktop Home wake subscriber -> wake request arrives -> Host connects ServeLocalAppTunnel -> returns READY.
	subCtx, cancelSub := context.WithCancel(desktopCtx)
	defer cancelSub()
	subStream := &mockWakeSubscriberStream{ctx: subCtx, sent: make(chan *runtimev1.SubscribeRemoteAppWakeRequestsResponse, 4)}
	subDone := make(chan error, 1)
	go func() {
		subDone <- h.remoteSvc.SubscribeRemoteAppWakeRequests(&runtimev1.SubscribeRemoteAppWakeRequestsRequest{}, subStream)
	}()
	deadline := time.Now().Add(2 * time.Second)
	for !h.remoteSvc.tunnel.hasHomeSubscriber(homeSubscriberKey{realmID: scope.RealmEnvironmentID, accountID: scope.AccountID}) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}

	// Wire manifest route intersection: only /api/workspace/:slug/chats POST is declared.
	h.remoteSvc.SetDeclaredTunnelRoutesResolver(func(_ context.Context, handle string) ([]*runtimev1.RemoteTunnelRouteRule, error) {
		if handle != localReg.RegistrationHandle {
			return nil, errors.New("unknown handle")
		}
		return []*runtimev1.RemoteTunnelRouteRule{
			{Path: "/api/workspace/:slug/chats", Methods: []string{"GET", "POST"}},
		}, nil
	})

	wakeResultCh := make(chan *runtimev1.RequestRemoteAppWakeResponse, 1)
	go func() {
		resp, _ := h.remoteSvc.RequestRemoteAppWake(remoteDecisionCtx(accountservice.LocalAppOperationRemoteAppWakeRequest), &runtimev1.RequestRemoteAppWakeRequest{})
		wakeResultCh <- resp
	}()

	var wakeReq *runtimev1.SubscribeRemoteAppWakeRequestsResponse
	select {
	case wakeReq = <-subStream.sent:
	case <-time.After(2 * time.Second):
		t.Fatal("Home subscriber did not receive wake request")
	}
	if string(wakeReq.GetLaunchSelector()) != localReg.RegistrationHandle || wakeReq.GetWakeId() == "" {
		t.Fatalf("unexpected wake request: %+v", wakeReq)
	}

	// Host connects ServeLocalAppTunnel with extra undeclared route (must be intersected away).
	hostCtx, cancelHost := context.WithCancel(accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            scope.AccountID,
		RealmEnvironmentID:   scope.RealmEnvironmentID,
		AppID:                localReg.AppID,
		RegisteredAppSubject: localReg.RegisteredAppSubject,
		Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
		SessionInvalidated:   t.Context().Done(),
	}))
	defer cancelHost()
	hostStream := &mockServeLocalAppTunnelStream{
		ctx:  hostCtx,
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 4),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 4),
	}
	hostStream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
		Frame: &runtimev1.ServeLocalAppTunnelRequest_Register{
			Register: &runtimev1.LocalAppTunnelRegister{
				Routes: []*runtimev1.RemoteTunnelRouteRule{
					{Path: "/api/workspace/:slug/chats", Methods: []string{"POST", "DELETE"}},
					{Path: "/api/system/env", Methods: []string{"GET"}},
				},
			},
		},
	}
	hostDone := make(chan error, 1)
	go func() {
		hostDone <- h.remoteSvc.ServeLocalAppTunnel(hostStream)
	}()

	var readyMsg *runtimev1.ServeLocalAppTunnelResponse
	select {
	case readyMsg = <-hostStream.sent:
	case <-time.After(2 * time.Second):
		t.Fatal("ServeLocalAppTunnel did not send LocalAppTunnelReady")
	}
	active := readyMsg.GetReady().GetActiveRoutes()
	if len(active) != 1 || active[0].GetPath() != "/api/workspace/:slug/chats" || len(active[0].GetMethods()) != 1 || active[0].GetMethods()[0] != "POST" {
		t.Fatalf("intersected active routes = %+v, want only POST /api/workspace/:slug/chats", active)
	}

	select {
	case wakeRes := <-wakeResultCh:
		if wakeRes.GetStatus() != runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_READY {
			t.Fatalf("wake result = %+v, want READY", wakeRes)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("RequestRemoteAppWake did not resolve READY when host attached")
	}

	// ReportRemoteAppWakeResult cleanly rejects unknown wake_id.
	rep, err := h.remoteSvc.ReportRemoteAppWakeResult(desktopCtx, &runtimev1.ReportRemoteAppWakeResultRequest{
		WakeId: "wake_unknown", Outcome: runtimev1.RemoteAppWakeOutcome_REMOTE_APP_WAKE_OUTCOME_LAUNCHED,
	})
	if err != nil || rep.GetAccepted() {
		t.Fatalf("unknown wake report = %+v, err=%v", rep, err)
	}

	cancelHost()
	if err := <-hostDone; err != nil {
		t.Fatalf("ServeLocalAppTunnel exited with error: %v", err)
	}
	cancelSub()
	if err := <-subDone; err != nil {
		t.Fatalf("SubscribeRemoteAppWakeRequests exited with error: %v", err)
	}
}

func TestTunnelPriorityQueueAndMultiPeerStreamIsolation(t *testing.T) {
	mgr := newTunnelManager()
	defer mgr.Close()

	// Verify RESET, GOAWAY, and CREDIT strictly preempt queued DATA frames.
	b := &peerTunnelBridge{
		ctx:         context.Background(),
		notifyWrite: make(chan struct{}, 1),
	}
	b.enqueue(&runtimev1.RemoteTunnelFrame{Kind: runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA, StreamId: 1})
	b.enqueue(&runtimev1.RemoteTunnelFrame{Kind: runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT, StreamId: 1, WindowBytes: 4096})
	b.enqueue(&runtimev1.RemoteTunnelFrame{Kind: runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET, StreamId: 1, ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_CANCELLED})
	first, ok := b.nextFrame(true)
	if !ok || first.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT {
		t.Fatalf("expected CREDIT to preempt DATA, got %+v", first)
	}
	second, ok := b.nextFrame(true)
	if !ok || second.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET {
		t.Fatalf("expected RESET to preempt DATA, got %+v", second)
	}
	third, ok := b.nextFrame(true)
	if !ok || third.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA {
		t.Fatalf("expected DATA after control frames, got %+v", third)
	}

	// Verify route matcher rejects traversal and undeclared paths.
	routes := []*runtimev1.RemoteTunnelRouteRule{
		{Path: "/api/workspace/:slug/chats", Methods: []string{"POST"}},
		{Path: "/api/agent-stream", Websocket: true},
	}
	if !tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "POST", "/api/workspace/demo/chats?limit=10") {
		t.Fatal("valid HTTP route rejected")
	}
	if tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", "/api/workspace/demo/chats") {
		t.Fatal("disallowed HTTP method admitted")
	}
	if tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "POST", "/api/workspace/../system/chats") {
		t.Fatal("path traversal admitted")
	}
	if !tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_WEBSOCKET, "", "/api/agent-stream") {
		t.Fatal("valid WS route rejected")
	}

	// Verify same-path HTTP GET + WebSocket rules merge cleanly and survive intersection.
	declared := []*runtimev1.RemoteTunnelRouteRule{
		{Path: "/api/events", Methods: []string{"GET", "POST"}},
		{Path: "/api/events", Websocket: true},
		{Path: "/api/*", Methods: []string{"GET"}},
	}
	proposed := []*runtimev1.RemoteTunnelRouteRule{
		{Path: "/api/events", Methods: []string{"GET"}},
		{Path: "/api/events", Websocket: true},
		{Path: "/api/*", Methods: []string{"GET"}},
	}
	intersected := intersectTunnelRoutes(proposed, declared)
	if len(intersected) != 1 || intersected[0].GetPath() != "/api/events" ||
		len(intersected[0].GetMethods()) != 1 || intersected[0].GetMethods()[0] != "GET" ||
		!intersected[0].GetWebsocket() {
		t.Fatalf("same-path HTTP+WS intersection = %+v, want single merged rule with GET + Websocket", intersected)
	}
	if !tunnelRoutesMatch(intersected, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", "/api/events") ||
		!tunnelRoutesMatch(intersected, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_WEBSOCKET, "", "/api/events") ||
		tunnelRoutesMatch(intersected, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "POST", "/api/events") {
		t.Fatalf("merged HTTP+WS route matching failed: %+v", intersected)
	}
}

type fakeTunnelDataChannel struct {
	mu       sync.Mutex
	buffered uint64
	state    webrtc.DataChannelState
	onOpen   func()
	onLow    func()
	sent     chan *runtimev1.RemoteTunnelFrame
}

func (f *fakeTunnelDataChannel) ReadyState() webrtc.DataChannelState {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.state
}

func (f *fakeTunnelDataChannel) OnOpen(fn func()) {
	f.mu.Lock()
	f.onOpen = fn
	f.mu.Unlock()
}

func TestTunnelConnectingRetainsFramesAndBoundsBacklog(t *testing.T) {
	mgr := newTunnelManager()
	defer mgr.Close()
	channel := &fakeTunnelDataChannel{state: webrtc.DataChannelStateConnecting, sent: make(chan *runtimev1.RemoteTunnelFrame, 2)}
	bridge := newPeerTunnelBridge(mgr, nil, channel, tunnelHostKey{})
	defer bridge.closeChannelOnly()
	data := &runtimev1.RemoteTunnelFrame{StreamId: 1, Kind: runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA, Payload: []byte("body")}
	control := &runtimev1.RemoteTunnelFrame{StreamId: 2, Kind: runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT, WindowBytes: 1024}
	bridge.enqueue(data)
	bridge.enqueue(control)
	select {
	case <-channel.sent:
		t.Fatal("sent before the channel opened")
	case <-time.After(30 * time.Millisecond):
	}
	channel.mu.Lock()
	channel.state = webrtc.DataChannelStateOpen
	opened := channel.onOpen
	channel.mu.Unlock()
	opened()
	for _, want := range []*runtimev1.RemoteTunnelFrame{control, data} {
		select {
		case got := <-channel.sent:
			if !proto.Equal(got, want) {
				t.Fatalf("received %v, want %v", got, want)
			}
		case <-time.After(time.Second):
			t.Fatal("opening the tunnel lost queued data or control")
		}
	}
	for _, frame := range []*runtimev1.RemoteTunnelFrame{control, data} {
		slow := &fakeTunnelDataChannel{state: webrtc.DataChannelStateConnecting, sent: make(chan *runtimev1.RemoteTunnelFrame, 1)}
		stalled := newPeerTunnelBridge(mgr, nil, slow, tunnelHostKey{})
		for i := 0; i <= maxQueuedTunnelFrames; i++ {
			stalled.enqueue(frame)
		}
		if slow.ReadyState() != webrtc.DataChannelStateClosed || stalled.ctx.Err() == nil {
			t.Fatal("stalled tunnel accepted unbounded input")
		}
		if channel.ReadyState() != webrtc.DataChannelStateOpen {
			t.Fatal("a stalled tunnel closed another bridge")
		}
	}
}

func (f *fakeTunnelDataChannel) BufferedAmount() uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.buffered
}

func (f *fakeTunnelDataChannel) Send(data []byte) error {
	frame := &runtimev1.RemoteTunnelFrame{}
	if err := proto.Unmarshal(data, frame); err != nil {
		return err
	}
	f.sent <- frame
	return nil
}

func (f *fakeTunnelDataChannel) Close() error {
	f.mu.Lock()
	f.state = webrtc.DataChannelStateClosed
	f.mu.Unlock()
	return nil
}

func (f *fakeTunnelDataChannel) OnBufferedAmountLow(fn func()) {
	f.mu.Lock()
	f.onLow = fn
	f.mu.Unlock()
}

func (f *fakeTunnelDataChannel) setBuffered(amount uint64) {
	f.mu.Lock()
	f.buffered = amount
	cb := f.onLow
	f.mu.Unlock()
	if amount <= tunnelBufferLowThreshold && cb != nil {
		cb()
	}
}

func TestTunnelWriteLoopPreemptsDataBackpressureAndCleansResponseHeadEOS(t *testing.T) {
	mgr := newTunnelManager()
	defer mgr.Close()

	dc := &fakeTunnelDataChannel{
		state:    webrtc.DataChannelStateOpen,
		buffered: tunnelMaxBufferedBytes + 1024,
		sent:     make(chan *runtimev1.RemoteTunnelFrame, 8),
	}
	hostKey := tunnelHostKey{realmID: "realm-a", accountID: "acct-a", handle: "rar_v1_h1"}
	bridge := newPeerTunnelBridge(mgr, nil, dc, hostKey)
	defer bridge.closeChannelOnly()

	// Enqueue DATA while channel is backpressured; it must wait without blocking control frames.
	bridge.enqueue(&runtimev1.RemoteTunnelFrame{
		Kind:     runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA,
		StreamId: 1,
		Payload:  []byte("payload"),
	})
	select {
	case frame := <-dc.sent:
		t.Fatalf("DATA frame sent while backpressured: %+v", frame)
	case <-time.After(40 * time.Millisecond):
	}

	// Enqueue CREDIT and RESET while DATA is stalled; both must preempt immediately.
	bridge.enqueue(&runtimev1.RemoteTunnelFrame{
		Kind:        runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT,
		StreamId:    1,
		WindowBytes: 8192,
	})
	bridge.enqueue(&runtimev1.RemoteTunnelFrame{
		Kind:      runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
		StreamId:  2,
		ResetCode: runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_CANCELLED,
	})
	for _, want := range []runtimev1.RemoteTunnelFrameKind{
		runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_CREDIT,
		runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET,
	} {
		select {
		case got := <-dc.sent:
			if got.GetKind() != want {
				t.Fatalf("preempted frame kind = %v, want %v", got.GetKind(), want)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for control frame %v to preempt backpressured DATA", want)
		}
	}

	// Relieve backpressure; queued DATA frame must now flush cleanly.
	dc.setBuffered(0)
	select {
	case got := <-dc.sent:
		if got.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA {
			t.Fatalf("flushed frame kind = %v, want DATA", got.GetKind())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for DATA frame after backpressure cleared")
	}

	// Verify composite host key isolation across realms/accounts and RESPONSE_HEAD+EOS stream cleanup.
	hostStream := &mockServeLocalAppTunnelStream{
		ctx:  context.Background(),
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 4),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 4),
	}
	_, cancelHost := context.WithCancel(context.Background())
	defer cancelHost()
	host := &tunnelHost{
		key:          hostKey,
		handle:       hostKey.handle,
		appID:        "publisher.demo",
		activeRoutes: []*runtimev1.RemoteTunnelRouteRule{{Path: "/api/ping", Methods: []string{"HEAD"}}},
		stream:       hostStream,
		cancel:       cancelHost,
	}
	if _, ok := mgr.registerHost(host); !ok {
		t.Fatal("registerHost failed")
	}

	// Peer on another account with identical handle MUST NOT reach hostKey.
	otherDC := &fakeTunnelDataChannel{state: webrtc.DataChannelStateOpen, sent: make(chan *runtimev1.RemoteTunnelFrame, 4)}
	otherBridge := newPeerTunnelBridge(mgr, nil, otherDC, tunnelHostKey{realmID: "realm-a", accountID: "acct-b", handle: hostKey.handle})
	defer otherBridge.closeChannelOnly()
	mgr.handlePeerFrame(otherBridge, &runtimev1.RemoteTunnelFrame{
		Kind:         runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:     1,
		StreamKind:   runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Method:       "HEAD",
		PathAndQuery: "/api/ping",
	})
	select {
	case reset := <-otherDC.sent:
		if reset.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET ||
			reset.GetResetCode() != runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_BACKEND_UNAVAILABLE {
			t.Fatalf("cross-account frame got %+v, want BACKEND_UNAVAILABLE reset", reset)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for cross-account BACKEND_UNAVAILABLE reset")
	}

	// Matching (realm, account, handle) opens stream; RESPONSE_HEAD with EndOfStream=true cleans stream table.
	mgr.handlePeerFrame(bridge, &runtimev1.RemoteTunnelFrame{
		Kind:         runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:     1,
		StreamKind:   runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Method:       "HEAD",
		PathAndQuery: "/api/ping",
	})
	var openOnHost *runtimev1.ServeLocalAppTunnelResponse
	select {
	case openOnHost = <-hostStream.sent:
	case <-time.After(2 * time.Second):
		t.Fatal("host did not receive OPEN frame")
	}
	hostStreamID := openOnHost.GetTunnelFrame().GetStreamId()
	mgr.handleHostFrame(host, &runtimev1.RemoteTunnelFrame{
		Kind:        runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD,
		StreamId:    hostStreamID,
		StatusCode:  204,
		EndOfStream: true,
	})
	select {
	case head := <-dc.sent:
		if head.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD || !head.GetEndOfStream() {
			t.Fatalf("unexpected response head: %+v", head)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("peer did not receive RESPONSE_HEAD")
	}
	mgr.mu.Lock()
	remainingHostStreams := len(mgr.byHostStream)
	remainingPeerStreams := len(mgr.byPeerStream)
	mgr.mu.Unlock()
	if remainingHostStreams != 0 || remainingPeerStreams != 0 {
		t.Fatalf("RESPONSE_HEAD+EOS leaked streams: byHost=%d byPeer=%d", remainingHostStreams, remainingPeerStreams)
	}
}

type blockingSendTunnelStream struct {
	mockServeLocalAppTunnelStream
	sendStarted chan struct{}
	releaseSend chan struct{}
	blockFirst  bool
	sentCount   int
}

func (b *blockingSendTunnelStream) Send(resp *runtimev1.ServeLocalAppTunnelResponse) error {
	b.sentCount++
	if b.blockFirst && b.sentCount == 2 {
		close(b.sendStarted)
		<-b.releaseSend
	}
	return b.mockServeLocalAppTunnelStream.Send(resp)
}

func TestServeLocalAppTunnelInvalidationRaceAndSendMuTeardown(t *testing.T) {
	h := newRemoteAccessTestHarness(t)
	h.login(t)
	localReg, err := h.kernel.Registrations().RegisterDevelopment(context.Background(), localappkernel.RegisterDevelopmentInput{
		AppID: "publisher.race", DisplayName: "Race App", SourceRef: "local:race",
		ProjectRoot: "/projects/race", ManifestPath: "/projects/race/nimi.app.yaml",
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "remote.tunnel"}, HostExecutableDigest: "sha256:ccc",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Pre-closed SessionInvalidated must fail before Recv/registerHost.
	preClosed := make(chan struct{})
	close(preClosed)
	closedStream := &mockServeLocalAppTunnelStream{
		ctx: accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID:            "acct-1",
			RealmEnvironmentID:   "realm-local",
			AppID:                localReg.AppID,
			RegisteredAppSubject: localReg.RegisteredAppSubject,
			Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
			SessionInvalidated:   preClosed,
		}),
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 1),
	}
	if err := h.remoteSvc.ServeLocalAppTunnel(closedStream); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("pre-invalidated session err = %v, want PermissionDenied", err)
	}

	// 2. Expired ExpiresAt must fail before Recv/registerHost.
	expiredStream := &mockServeLocalAppTunnelStream{
		ctx: accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID:            "acct-1",
			RealmEnvironmentID:   "realm-local",
			AppID:                localReg.AppID,
			RegisteredAppSubject: localReg.RegisteredAppSubject,
			Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
			ExpiresAt:            time.Now().Add(-time.Second),
			SessionInvalidated:   t.Context().Done(),
		}),
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 1),
	}
	if err := h.remoteSvc.ServeLocalAppTunnel(expiredStream); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("expired session err = %v, want PermissionDenied", err)
	}

	// 3. Invalidating while blocked on initial stream.Recv() exits immediately without registering host.
	invWhileWaiting := make(chan struct{})
	waitStream := &mockServeLocalAppTunnelStream{
		ctx: accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID:            "acct-1",
			RealmEnvironmentID:   "realm-local",
			AppID:                localReg.AppID,
			RegisteredAppSubject: localReg.RegisteredAppSubject,
			Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
			SessionInvalidated:   invWhileWaiting,
		}),
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 1),
	}
	waitDone := make(chan error, 1)
	go func() {
		waitDone <- h.remoteSvc.ServeLocalAppTunnel(waitStream)
	}()
	time.Sleep(20 * time.Millisecond)
	close(invWhileWaiting)
	select {
	case err := <-waitDone:
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("invalidated during initial Recv err = %v, want PermissionDenied", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ServeLocalAppTunnel hung during initial Recv after SessionInvalidated closed")
	}
	hostKey := tunnelHostKey{realmID: "realm-local", accountID: "acct-1", handle: localReg.RegistrationHandle}
	if h.remoteSvc.tunnel.hostReady(hostKey) {
		t.Fatal("invalidated handshake unexpectedly registered host")
	}

	// 4. Teardown acquires host.sendMu so ServeLocalAppTunnel cannot return while handlePeerFrame is inside Send.
	invTeardown := make(chan struct{})
	initialExpiry := time.Now().Add(600 * time.Millisecond)
	blockStream := &blockingSendTunnelStream{
		mockServeLocalAppTunnelStream: mockServeLocalAppTunnelStream{
			ctx: accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
				AccountID:            "acct-1",
				RealmEnvironmentID:   "realm-local",
				AppID:                localReg.AppID,
				RegisteredAppSubject: localReg.RegisteredAppSubject,
				Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
				SessionInvalidated:   invTeardown,
				ExpiresAt:            initialExpiry,
			}),
			recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 2),
			sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 4),
		},
		sendStarted: make(chan struct{}),
		releaseSend: make(chan struct{}),
		blockFirst:  true,
	}
	blockStream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
		Frame: &runtimev1.ServeLocalAppTunnelRequest_Register{
			Register: &runtimev1.LocalAppTunnelRegister{
				Routes: []*runtimev1.RemoteTunnelRouteRule{{Path: "/api/items", Methods: []string{"GET"}}},
			},
		},
	}
	readyCh, alreadyReady, cancelWatch := h.remoteSvc.tunnel.watchHostReady(hostKey)
	defer cancelWatch()
	serveDone := make(chan error, 1)
	go func() {
		serveDone <- h.remoteSvc.ServeLocalAppTunnel(blockStream)
	}()
	select {
	case <-blockStream.sent:
	case <-time.After(2 * time.Second):
		t.Fatal("did not receive LocalAppTunnelReady")
	}
	if !alreadyReady {
		select {
		case <-readyCh:
		case <-time.After(2 * time.Second):
			t.Fatal("host was not registered in tunnelManager")
		}
	}
	// The session owner keeps its invalidation channel open across a valid renewal.
	select {
	case err := <-serveDone:
		t.Fatalf("live tunnel ended at its original session expiry: %v", err)
	case <-time.After(time.Until(initialExpiry) + 20*time.Millisecond):
	}

	peerDC := &fakeTunnelDataChannel{state: webrtc.DataChannelStateOpen, sent: make(chan *runtimev1.RemoteTunnelFrame, 4)}
	bridge := newPeerTunnelBridge(h.remoteSvc.tunnel, nil, peerDC, hostKey)
	defer bridge.closeChannelOnly()
	go h.remoteSvc.tunnel.handlePeerFrame(bridge, &runtimev1.RemoteTunnelFrame{
		Kind:         runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:     1,
		StreamKind:   runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Method:       "GET",
		PathAndQuery: "/api/items",
	})
	select {
	case <-blockStream.sendStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("peer frame did not reach blocking host Send")
	}
	close(invTeardown)
	select {
	case err := <-serveDone:
		t.Fatalf("ServeLocalAppTunnel returned while peer Send was in flight: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(blockStream.releaseSend)
	select {
	case err := <-serveDone:
		if err != nil {
			t.Fatalf("ServeLocalAppTunnel teardown err = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ServeLocalAppTunnel did not return after Send finished")
	}
}

func TestTunnelRoutesKeepPlatformNamespaces(t *testing.T) {
	routes := []*runtimev1.RemoteTunnelRouteRule{{Path: "/:group/:name", Methods: []string{"GET"}}}
	for _, path := range []string{"/.well-known/source", "/api/runtime-access", "/api/Runtime-Access"} {
		if tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", path) {
			t.Errorf("opened reserved path %s", path)
		}
	}
	avatars := []*runtimev1.RemoteTunnelRouteRule{{Path: "/User%20Avatars/:file", Methods: []string{"GET"}}}
	if !tunnelRoutesMatch(avatars, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", "/User%20Avatars/me.png") {
		t.Fatal("rejected encoded space in the App's declared route")
	}
	if !tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", "/api/runtime-accessibility") {
		t.Fatal("rejected independent App route")
	}
}

func TestTunnelRoutesRejectControlCharsAndBackslashEncoding(t *testing.T) {
	routes := []*runtimev1.RemoteTunnelRouteRule{
		{Path: "/api/items/:id", Methods: []string{"GET"}},
	}
	for _, bad := range []string{
		"/api/items/abc%00def",
		"/api/items/abc%0d%0a",
		"/api/items/abc%1f",
		"/api/items/abc%7f",
		"/api/items/abc%5cdef",
		"/api/items/abc\x01def",
	} {
		if tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", bad) {
			t.Fatalf("tunnelRoutesMatch accepted malformed/control path %q", bad)
		}
	}
	if sanitizeTunnelRouteRule(&runtimev1.RemoteTunnelRouteRule{Path: "/api/items\x01", Methods: []string{"GET"}}) != nil {
		t.Fatal("sanitizeTunnelRouteRule accepted control char in rule path")
	}
	if sanitizeTunnelRouteRule(&runtimev1.RemoteTunnelRouteRule{Path: "/api/items%5cfoo", Methods: []string{"GET"}}) != nil {
		t.Fatal("sanitizeTunnelRouteRule accepted %5c in rule path")
	}
}

func TestTunnelRoutesSegmentValidationFragmentAndWhitespace(t *testing.T) {
	routes := []*runtimev1.RemoteTunnelRouteRule{
		{Path: "/api/knowledge-bases/:name/files", Methods: []string{"GET"}},
		{Path: "/api/workspaces/:slug", Methods: []string{"GET"}},
	}

	// Parameterized names containing ".." or "%2e" inside a non-dot segment are valid.
	for _, good := range []string{
		"/api/knowledge-bases/Physics..Notes/files",
		"/api/knowledge-bases/Physics%2e%2eNotes/files",
		"/api/knowledge-bases/v1.2..3/files?page=1&sort=name",
		"/api/workspaces/demo.v2",
	} {
		if !tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", good) {
			t.Fatalf("tunnelRoutesMatch rejected valid parameterized path %q", good)
		}
	}

	// Fragment smuggling, dot segments (raw or percent-encoded), malformed escapes,
	// empty segments, and query-tail whitespace/controls must all be rejected.
	for _, bad := range []string{
		"/api/workspaces/demo#../../admin",
		"/api/workspaces/demo?ok=1#fragment",
		"/api/workspaces/.",
		"/api/workspaces/..",
		"/api/workspaces/%2e",
		"/api/workspaces/%2E",
		"/api/workspaces/%2e%2e",
		"/api/workspaces/.%2e",
		"/api/workspaces/%2e.",
		"/api/workspaces/a%2fb",
		"/api/workspaces/a%5cb",
		"/api/workspaces/a\\b",
		"/api/workspaces/%zz",
		"/api/workspaces/",
		"/api//workspaces/demo",
		"/api/workspaces/demo?q=hello world",
		"/api/workspaces/demo?q=a\r\nX-Inject:1",
		"/api/workspaces/demo?q=a\x00b",
		"/api/workspaces/demo?q=a\x7fb",
		"/api/knowledge-bases/./files",
		"/api/knowledge-bases/../files",
		"/api/knowledge-bases/%2e/files",
		"/api/knowledge-bases/%2e%2e/files",
	} {
		if tunnelRoutesMatch(routes, runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP, "GET", bad) {
			t.Fatalf("tunnelRoutesMatch admitted unsafe path %q", bad)
		}
	}

	// Route rule sanitizer also rejects dot segments, root wildcard, and allows ".." inside a segment.
	if sanitizeTunnelRouteRule(&runtimev1.RemoteTunnelRouteRule{Path: "/", Methods: []string{"GET"}}) != nil {
		t.Fatal("sanitizeTunnelRouteRule accepted root path")
	}
	if sanitizeTunnelRouteRule(&runtimev1.RemoteTunnelRouteRule{Path: "/api/workspaces/.", Methods: []string{"GET"}}) != nil {
		t.Fatal("sanitizeTunnelRouteRule accepted '.' segment")
	}
	if sanitizeTunnelRouteRule(&runtimev1.RemoteTunnelRouteRule{Path: "/api/workspaces/%2e%2e", Methods: []string{"GET"}}) != nil {
		t.Fatal("sanitizeTunnelRouteRule accepted encoded '..' segment")
	}
	if sanitizeTunnelRouteRule(&runtimev1.RemoteTunnelRouteRule{Path: "/api/knowledge-bases/Physics..Notes/files", Methods: []string{"GET"}}) == nil {
		t.Fatal("sanitizeTunnelRouteRule rejected valid segment containing '..'")
	}
}

func TestTunnelOpenFrameWebSocketSubprotocolSanitization(t *testing.T) {
	headers := []*runtimev1.RemoteTunnelHeader{
		{Name: "Sec-WebSocket-Protocol", Value: "graphql-ws, v1.json"},
		{Name: "Sec-WebSocket-Key", Value: "dGhlIHNhbXBsZSBub25jZQ=="},
		{Name: "Sec-Fetch-Site", Value: "same-origin"},
		{Name: "X-Nimi-Internal", Value: "forged"},
		{Name: "Accept", Value: "application/json"},
	}

	// Valid Sec-WebSocket-Protocol passes on WEBSOCKET streams while other sec-* headers stay stripped.
	wsOut := sanitizeTunnelOpenFrame(&runtimev1.RemoteTunnelFrame{
		Kind:       runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:   1,
		StreamKind: runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_WEBSOCKET,
		Headers:    headers,
	}, 99)
	gotWS := make(map[string]string, len(wsOut.GetHeaders()))
	for _, h := range wsOut.GetHeaders() {
		gotWS[h.GetName()] = h.GetValue()
	}
	if gotWS["sec-websocket-protocol"] != "graphql-ws, v1.json" || gotWS["accept"] != "application/json" || len(gotWS) != 2 {
		t.Fatalf("WS sanitized headers = %+v, want only sec-websocket-protocol + accept", gotWS)
	}

	// Sec-WebSocket-Protocol is stripped on HTTP streams.
	httpOut := sanitizeTunnelOpenFrame(&runtimev1.RemoteTunnelFrame{
		Kind:       runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:   2,
		StreamKind: runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Headers:    headers,
	}, 100)
	gotHTTP := make(map[string]string, len(httpOut.GetHeaders()))
	for _, h := range httpOut.GetHeaders() {
		gotHTTP[h.GetName()] = h.GetValue()
	}
	if _, ok := gotHTTP["sec-websocket-protocol"]; ok || gotHTTP["accept"] != "application/json" || len(gotHTTP) != 1 {
		t.Fatalf("HTTP sanitized headers = %+v, want sec-websocket-protocol stripped", gotHTTP)
	}

	// Malformed Sec-WebSocket-Protocol values are stripped even on WEBSOCKET streams.
	for _, badVal := range []string{
		"",
		"graphql-ws, ",
		",graphql-ws",
		"bad space",
		"proto/1",
		"proto;x=1",
		"proto\r\nX-Inject: 1",
	} {
		out := sanitizeTunnelOpenFrame(&runtimev1.RemoteTunnelFrame{
			Kind:       runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
			StreamId:   3,
			StreamKind: runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_WEBSOCKET,
			Headers: []*runtimev1.RemoteTunnelHeader{
				{Name: "Sec-WebSocket-Protocol", Value: badVal},
			},
		}, 101)
		if len(out.GetHeaders()) != 0 {
			t.Fatalf("invalid Sec-WebSocket-Protocol %q was preserved: %+v", badVal, out.GetHeaders())
		}
	}
}

func TestTunnelStaleBridgeDetachDoesNotKillReplacementBridge(t *testing.T) {
	mgr := newTunnelManager()
	defer mgr.Close()

	peer := &Peer{ctx: context.Background()}
	hostKey := tunnelHostKey{realmID: "realm-a", accountID: "acct-a", handle: "rar_v1_swap"}

	hostStream := &mockServeLocalAppTunnelStream{
		ctx:  context.Background(),
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 4),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 8),
	}
	_, cancelHost := context.WithCancel(context.Background())
	defer cancelHost()
	host := &tunnelHost{
		key:          hostKey,
		handle:       hostKey.handle,
		appID:        "publisher.swap",
		activeRoutes: []*runtimev1.RemoteTunnelRouteRule{{Path: "/api/ping", Methods: []string{"GET"}}},
		stream:       hostStream,
		cancel:       cancelHost,
	}
	if _, ok := mgr.registerHost(host); !ok {
		t.Fatal("registerHost failed")
	}

	dcOld := &fakeTunnelDataChannel{state: webrtc.DataChannelStateOpen, sent: make(chan *runtimev1.RemoteTunnelFrame, 4)}
	oldBridge := mgr.attachPeer(peer, dcOld, hostKey)
	if oldBridge == nil {
		t.Fatal("attachPeer(old) returned nil")
	}

	// Attach replacement DC2 bridge for the same peer.
	dcNew := &fakeTunnelDataChannel{state: webrtc.DataChannelStateOpen, sent: make(chan *runtimev1.RemoteTunnelFrame, 4)}
	newBridge := mgr.attachPeer(peer, dcNew, hostKey)
	if newBridge == nil {
		t.Fatal("attachPeer(new) returned nil")
	}

	// Open an active stream on the new bridge.
	mgr.handlePeerFrame(newBridge, &runtimev1.RemoteTunnelFrame{
		Kind:         runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:     1,
		StreamKind:   runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Method:       "GET",
		PathAndQuery: "/api/ping",
	})
	select {
	case <-hostStream.sent:
	case <-time.After(2 * time.Second):
		t.Fatal("new bridge OPEN did not reach host")
	}

	// Simulate delayed OnClose/OnError callback firing for the stale oldBridge.
	mgr.detachBridge(oldBridge, runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_UNSPECIFIED)

	mgr.mu.Lock()
	current := mgr.peerBridges[peer]
	activeNewStreams := len(mgr.byPeerStream)
	mgr.mu.Unlock()
	if current != newBridge {
		t.Fatalf("stale detachBridge evicted replacement bridge: current=%p want=%p", current, newBridge)
	}
	if dcNew.ReadyState() != webrtc.DataChannelStateOpen {
		t.Fatalf("stale detachBridge closed replacement channel: state=%v", dcNew.ReadyState())
	}
	if activeNewStreams != 1 {
		t.Fatalf("stale detachBridge reset replacement bridge streams: count=%d want=1", activeNewStreams)
	}
	if dcOld.ReadyState() != webrtc.DataChannelStateClosed {
		t.Fatalf("old channel was not closed: state=%v", dcOld.ReadyState())
	}
}

func TestTunnelHeaderSmugglingGzipConnectionAndLocationHardening(t *testing.T) {
	openOut := sanitizeTunnelOpenFrame(&runtimev1.RemoteTunnelFrame{
		Kind:       runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:   7,
		StreamKind: runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Method:     "  post \t",
		Headers: []*runtimev1.RemoteTunnelHeader{
			{Name: "Content-Length", Value: "123"},
			{Name: "Accept-Encoding", Value: "gzip, br"},
			{Name: "Connection", Value: "keep-alive, X-Custom-Hop, x-other-hop"},
			{Name: "X-Custom-Hop", Value: "secret-hop"},
			{Name: "X-Other-Hop", Value: "another-hop"},
			{Name: "Bad Name", Value: "space-in-name"},
			{Name: "Bad:Name", Value: "colon-in-name"},
			{Name: "\u212a-Header", Value: "kelvin-sign-non-ascii"},
			{Name: "X-CRLF-Value", Value: "ok\r\nX-Injected: 1"},
			{Name: "X-Nul-Value", Value: "abc\x00def"},
			{Name: "X-Valid-Tab", Value: "a\tb"},
			{Name: "Accept", Value: "application/json"},
		},
	}, 42)
	if openOut.GetStreamId() != 42 {
		t.Fatalf("StreamId = %d, want 42", openOut.GetStreamId())
	}
	if openOut.GetMethod() != "POST" {
		t.Fatalf("Method = %q, want POST", openOut.GetMethod())
	}
	gotReq := make(map[string]string, len(openOut.GetHeaders()))
	for _, h := range openOut.GetHeaders() {
		gotReq[h.GetName()] = h.GetValue()
	}
	if len(gotReq) != 2 || gotReq["accept"] != "application/json" || gotReq["x-valid-tab"] != "a\tb" {
		t.Fatalf("sanitized request headers = %+v, want only accept and x-valid-tab", gotReq)
	}

	// Response Location hardening: reject backslash/scheme-relative/cross-origin/control redirects.
	for _, badLoc := range []string{
		`/\evil.example`,
		`//evil.example/path`,
		`/foo\bar`,
		`/ok` + "\r\nX-Inject: 1",
		"https://evil.example/phish",
		"javascript:alert(1)",
		`http://127.0.0.1:8080/\evil.example`,
		"http://127.0.0.1:8080//evil.example",
	} {
		out := sanitizeTunnelResponseHeaders([]*runtimev1.RemoteTunnelHeader{
			{Name: "Location", Value: badLoc},
			{Name: "Content-Type", Value: "text/plain"},
		})
		for _, h := range out {
			if h.GetName() == "location" {
				t.Fatalf("unsafe Location %q survived sanitization as %q", badLoc, h.GetValue())
			}
		}
	}

	// Safe relative and loopback-rewritten Location headers are preserved; Connection-nominated response headers are stripped.
	respOut := sanitizeTunnelResponseHeaders([]*runtimev1.RemoteTunnelHeader{
		{Name: "Location", Value: "http://127.0.0.1:8080/api/next?page=2"},
		{Name: "Connection", Value: "X-Resp-Hop"},
		{Name: "X-Resp-Hop", Value: "dropped"},
		{Name: "Bad Header", Value: "dropped"},
		{Name: "X-Bad-Val", Value: "x\x00y"},
		{Name: "Content-Type", Value: "application/json"},
	})
	gotResp := make(map[string]string, len(respOut))
	for _, h := range respOut {
		gotResp[h.GetName()] = h.GetValue()
	}
	if len(gotResp) != 2 || gotResp["location"] != "/api/next?page=2" || gotResp["content-type"] != "application/json" {
		t.Fatalf("sanitized response headers = %+v, want rewritten location + content-type", gotResp)
	}
	relOut := sanitizeTunnelResponseHeaders([]*runtimev1.RemoteTunnelHeader{
		{Name: "Location", Value: "/dashboard?tab=1"},
	})
	if len(relOut) != 1 || relOut[0].GetValue() != "/dashboard?tab=1" {
		t.Fatalf("safe relative Location = %+v, want /dashboard?tab=1", relOut)
	}
}
