//go:build darwin || windows

package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/remoteaccess"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func testLoopbackWebRTCAPI() *webrtc.API {
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	return webrtc.NewAPI(webrtc.WithSettingEngine(settings))
}

func testConnectLocalDevWebPeerClient(t *testing.T, ctx context.Context, desktopCtx context.Context, service *Service, remoteSvc *remoteaccess.Service, handle, runID []byte, origin string) (string, *remoteaccess.Peer) {
	t.Helper()
	api := testLoopbackWebRTCAPI()
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	protocol := "nimi-runtime-protobuf-v1"
	dc, err := pc.CreateDataChannel("nimi-runtime-v1", &webrtc.DataChannelInit{Protocol: &protocol})
	if err != nil {
		t.Fatal(err)
	}
	opened := make(chan struct{})
	dc.OnOpen(func() { close(opened) })
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	resp, err := service.ConnectLocalDevelopmentWebPeer(desktopCtx, &runtimev1.ConnectLocalDevelopmentWebPeerRequest{
		RegistrationHandle: handle,
		SupervisorRunId:    runID,
		Origin:             origin,
		OfferSdp:           pc.LocalDescription().SDP,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: resp.GetAnswerSdp()}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-opened:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	// Local OnOpen and the server's selected-candidate check run independently.
	peer := remoteSvc.LocalDevPeerByID(resp.GetConnectionId())
	if peer == nil {
		t.Fatal("Web peer disappeared during negotiation")
	}
	for !peer.Ready() {
		select {
		case <-peer.Done():
			t.Fatal("Web peer closed before server readiness")
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(time.Millisecond):
		}
	}
	return resp.GetConnectionId(), peer
}

func newLocalDevWebTestHarness(t *testing.T) (context.Context, *Service, *remoteaccess.Service, *remoteSessionTestAccount, context.Context, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)

	root := t.TempDir()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, dbPath, identity, localappkernel.Options{HostInstallID: "web-dev-unit", DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })

	devStore, err := openDirectLocalDevelopmentStore(filepath.Join(root, "local-development.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = devStore.Close() })
	if _, err := devStore.SetDeveloperMode(ctx, true); err != nil {
		t.Fatal(err)
	}

	account := &remoteSessionTestAccount{newLocalAppSessionTestAccount("account-1", "realm-1")}
	instance := localAppSessionTestIdentifier(0x61)
	remoteSvc := remoteaccess.New(nil, kernel, instance, func(_ context.Context, _ *remoteaccess.Peer, _ remoteaccess.Call, _ func([]byte) error) ([]byte, bool, error) {
		return nil, false, nil
	}, nil, nil)
	t.Cleanup(remoteSvc.Close)

	persistence, err := runtimepersistence.Open(nil, filepath.Join(root, "local-state.json"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = persistence.Close() })
	audit, err := auditlog.Open(persistence, nil, 100, 10)
	if err != nil {
		t.Fatal(err)
	}

	service := New(
		nil,
		WithLocalAppKernel(kernel),
		WithAppStorageDataRoot(root),
		WithRuntimeAccountProjectionProvider(account),
		WithDirectLocalDevelopmentAuthority(devStore, nil, nil),
		WithLocalDevelopmentWebPeers(remoteSvc),
		WithAuditStore(audit),
	)
	t.Cleanup(service.CloseLocalAppStorage)

	_, desktopConn := runAccessDesktop(t, 0x71)
	desktopCtx := protectedlocal.ContextWithDesktopConnection(ctx, desktopConn)

	projectRoot := filepath.Join(t.TempDir(), "shijing")
	if err := os.MkdirAll(projectRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	manifest := "schema_version: 2\napp_id: nimi.shijing\ncarriers:\n  - managed-web\n  - web\nlocales:\n  en:\n    display_name: Shijing\napp_access:\n  - runtime.consume\n  - agent.body.pc\n  - integration.consume\n"
	if err := os.WriteFile(filepath.Join(projectRoot, "nimi.app.yaml"), []byte(manifest), 0o600); err != nil {
		t.Fatal(err)
	}
	return ctx, service, remoteSvc, account, desktopCtx, projectRoot
}

func TestConcurrentWebFirstRegistration(t *testing.T) {
	ctx, svc, _, _, desktop, root := newLocalDevWebTestHarness(t)
	type result struct {
		handle []byte
		err    error
	}
	const clients = 8
	start := make(chan struct{})
	results := make(chan result, clients)
	for i := range clients {
		go func() {
			<-start
			run := localAppSessionTestIdentifier(byte(i + 1))
			resp, err := svc.RegisterLocalDevelopmentProject(desktop, &runtimev1.RegisterLocalDevelopmentProjectRequest{
				ExpectedAppId: "nimi.shijing", ProjectRoot: root, SupervisorRunId: run[:],
				ShellKind: runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
			})
			results <- result{resp.GetRegistration().GetRegistrationHandle(), err}
		}()
	}
	close(start)
	var handle []byte
	for range clients {
		r := <-results
		if r.err != nil || len(r.handle) != protectedlocal.IdentifierBytes {
			t.Errorf("registration failed: %v", r.err)
		} else if handle != nil && !bytes.Equal(handle, r.handle) {
			t.Error("concurrent first starts acquired different registrations")
		}
		handle = r.handle
	}
	rows, err := svc.localAppKernel.Registrations().ListDevelopment(ctx)
	if err != nil || len(rows) != 1 {
		t.Fatalf("got %d registrations, error %v", len(rows), err)
	}
}

func TestRegisterLocalDevelopmentWebProjectReusesRegistrationAndManifestDigest(t *testing.T) {
	ctx, service, _, _, desktopCtx, projectRoot := newLocalDevWebTestHarness(t)

	run1 := localAppSessionTestIdentifier(0x11)
	reg1, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: run1[:],
	})
	if err != nil {
		t.Fatal(err)
	}
	handle1 := reg1.GetRegistration().GetRegistrationHandle()
	if len(handle1) != protectedlocal.IdentifierBytes || reg1.GetRegistration().GetProject().GetShellKind() != runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB {
		t.Fatalf("unexpected web registration projection: %v", reg1)
	}
	rawManifest, err := os.ReadFile(filepath.Join(projectRoot, "nimi.app.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(rawManifest)
	wantDigest := "web-dev-manifest:" + hex.EncodeToString(sum[:])
	id1, ok := localDevelopmentIdentifierFromBytes(handle1)
	if !ok {
		t.Fatal("invalid registration handle")
	}
	stored1, err := service.localAppKernel.Registrations().GetActiveByHandle(ctx, localDevelopmentRegistrationHandleRef(id1))
	if err != nil {
		t.Fatal(err)
	}
	if stored1.HostExecutableDigest != wantDigest {
		t.Fatalf("HostExecutableDigest = %q, want %q", stored1.HostExecutableDigest, wantDigest)
	}

	// Second CLI run on the same (app_id, canonical_project_root, WEB) must reuse the exact handle & subject.
	run2 := localAppSessionTestIdentifier(0x12)
	reg2, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: run2[:],
	})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(reg2.GetRegistration().GetRegistrationHandle(), handle1) {
		t.Fatal("restarting Web CLI created a new registration handle instead of reusing")
	}
	if reg2.GetRegistration().GetProject().GetSourceGeneration() != reg1.GetRegistration().GetProject().GetSourceGeneration() ||
		reg2.GetRegistration().GetProject().GetDeclarationGeneration() != reg1.GetRegistration().GetProject().GetDeclarationGeneration() {
		t.Fatal("unchanged nimi.app.yaml unexpectedly bumped generations")
	}

	// Legacy manifests omitting schema_version: 2 must be rejected fail-closed.
	legacyManifest := "app_id: nimi.shijing\ndisplay_name: Shijing\napp_access:\n  - runtime.consume\n"
	if err := os.WriteFile(filepath.Join(projectRoot, "nimi.app.yaml"), []byte(legacyManifest), 0o600); err != nil {
		t.Fatal(err)
	}
	runLegacy := localAppSessionTestIdentifier(0x1f)
	if _, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: runLegacy[:],
	}); err == nil {
		t.Fatal("RegisterLocalDevelopmentProject unexpectedly accepted manifest without schema_version: 2")
	}

	// Editing nimi.app.yaml (valid schema_version: 2) keeps the same handle/subject while advancing source & declaration generations.
	updatedManifest := "schema_version: 2\napp_id: nimi.shijing\ncarriers:\n  - managed-web\n  - web\nlocales:\n  en:\n    display_name: Shijing\napp_access:\n  - runtime.consume\n  - integration.consume\n  - app.activity\n"
	if err := os.WriteFile(filepath.Join(projectRoot, "nimi.app.yaml"), []byte(updatedManifest), 0o600); err != nil {
		t.Fatal(err)
	}
	run3 := localAppSessionTestIdentifier(0x13)
	reg3, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: run3[:],
	})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(reg3.GetRegistration().GetRegistrationHandle(), handle1) {
		t.Fatal("editing nimi.app.yaml created a new handle instead of advancing generations on the same registration")
	}
	if reg3.GetRegistration().GetProject().GetSourceGeneration() <= reg1.GetRegistration().GetProject().GetSourceGeneration() ||
		reg3.GetRegistration().GetProject().GetDeclarationGeneration() <= reg1.GetRegistration().GetProject().GetDeclarationGeneration() {
		t.Fatalf("expected generation bump after manifest edit: before=(%d,%d) after=(%d,%d)",
			reg1.GetRegistration().GetProject().GetSourceGeneration(), reg1.GetRegistration().GetProject().GetDeclarationGeneration(),
			reg3.GetRegistration().GetProject().GetSourceGeneration(), reg3.GetRegistration().GetProject().GetDeclarationGeneration())
	}

	// Native process launch must reject Web local-development registrations.
	if _, err := service.PrepareLocalAppLaunch(desktopCtx, &runtimev1.PrepareLocalAppLaunchRequest{
		LocalAppHandle:  handle1,
		SupervisorRunId: run3[:],
	}); err == nil {
		t.Fatal("PrepareLocalAppLaunch unexpectedly accepted a Web registration")
	}
}

func TestLocalDevelopmentWebPeerLifecycleAdmissionManagerDenialAndInvalidation(t *testing.T) {
	ctx, service, remoteSvc, account, desktopCtx, projectRoot := newLocalDevWebTestHarness(t)

	run1 := localAppSessionTestIdentifier(0x21)
	regResp, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: run1[:],
	})
	if err != nil {
		t.Fatal(err)
	}
	handleBytes := regResp.GetRegistration().GetRegistrationHandle()
	handleID, _ := localDevelopmentIdentifierFromBytes(handleBytes)
	registration, err := service.localAppKernel.Registrations().GetActiveByHandle(ctx, localDevelopmentRegistrationHandleRef(handleID))
	if err != nil {
		t.Fatal(err)
	}

	// Official Remote Access is intentionally disabled & unbound; local Web dev must still work!
	connectionID, peer1 := testConnectLocalDevWebPeerClient(t, ctx, desktopCtx, service, remoteSvc, handleBytes, run1[:], "http://shijing.localhost:4421")

	// Tier 3 integration consumer liveness must see the active DevLocal Web peer even before first RPC.
	if !service.RemoteAppSubjectLive(ctx, registration.RegisteredAppSubject) {
		t.Fatal("RemoteAppSubjectLive did not detect live DevLocal Web peer")
	}

	// AuthorizeRemoteManager MUST hard-reject DevLocal peers!
	if _, err := service.AuthorizeRemoteManager(ctx, peer1); err == nil {
		t.Fatal("AuthorizeRemoteManager unexpectedly admitted a DevLocal peer")
	}

	// Real business write & read through AuthorizeRemoteAppIngress + CommitLocalAppIngress with non-zero RuntimeInstanceID!
	writeCtx, err := service.AuthorizeRemoteAppIngress(ctx, peer1, localappop.IngressStorageJSONWrite)
	if err != nil {
		t.Fatalf("AuthorizeRemoteAppIngress failed for DevLocal Web peer: %v", err)
	}
	if _, err := service.WriteLocalAppStorageJson(writeCtx, &runtimev1.WriteLocalAppStorageJsonRequest{
		RelativePath: "draft.json",
		JsonValue:    []byte(`{"title":"shijing-local-web"}`),
	}); err != nil {
		t.Fatalf("WriteLocalAppStorageJson failed for DevLocal Web peer: %v", err)
	}
	readCtx, err := service.AuthorizeLocalAppIngress(writeCtx, localappop.IngressStorageJSONRead)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := service.ReadLocalAppStorageJson(readCtx, &runtimev1.ReadLocalAppStorageJsonRequest{RelativePath: "draft.json"})
	if err != nil || string(stored.GetJsonValue()) != `{"title":"shijing-local-web"}` {
		t.Fatalf("ReadLocalAppStorageJson mismatch: val=%q err=%v", string(stored.GetJsonValue()), err)
	}

	// agent.body.pc must be stripped even though nimi.app.yaml declared it.
	if _, err := service.AuthorizeRemoteAppIngress(ctx, peer1, localappop.IngressAgentBodyPCRegister); err == nil {
		t.Fatal("DevLocal Web peer unexpectedly activated agent.body.pc")
	}

	// DisconnectLocalDevelopmentWebPeers closes ONLY peer1 and MUST keep run1 alive!
	discResp, err := service.DisconnectLocalDevelopmentWebPeers(desktopCtx, &runtimev1.DisconnectLocalDevelopmentWebPeersRequest{
		RegistrationHandle: handleBytes,
		SupervisorRunId:    run1[:],
		ConnectionIds:      []string{connectionID},
	})
	if err != nil || discResp.GetClosedPeers() != 1 {
		t.Fatalf("DisconnectLocalDevelopmentWebPeers closed=%d err=%v", discResp.GetClosedPeers(), err)
	}
	if peer1.Live() || service.RemoteAppSubjectLive(ctx, registration.RegisteredAppSubject) {
		t.Fatal("disconnected DevLocal peer remained live")
	}
	if _, err := service.WriteLocalAppStorageJson(writeCtx, &runtimev1.WriteLocalAppStorageJsonRequest{
		RelativePath: "after-disconnect.json",
		JsonValue:    []byte(`{"nope":true}`),
	}); err == nil {
		t.Fatal("disconnected DevLocal peer still committed write")
	}

	// run1 is still alive -> reconnecting a new browser session succeeds!
	_, peer2 := testConnectLocalDevWebPeerClient(t, ctx, desktopCtx, service, remoteSvc, handleBytes, run1[:], "http://shijing.localhost:4421")
	writeCtx2, err := service.AuthorizeRemoteAppIngress(ctx, peer2, localappop.IngressStorageJSONWrite)
	if err != nil {
		t.Fatalf("reconnected peer2 on still-active run1 failed admission: %v", err)
	}

	// EndLocalDevelopmentRun marks run1 invalid AND closes peer2 so writes immediately fail!
	if _, err := service.EndLocalDevelopmentRun(desktopCtx, &runtimev1.EndLocalDevelopmentRunRequest{
		RegistrationHandle: handleBytes,
		SupervisorRunId:    run1[:],
	}); err != nil {
		t.Fatal(err)
	}
	if peer2.Live() {
		t.Fatal("peer2 remained live after EndLocalDevelopmentRun")
	}
	if _, err := service.WriteLocalAppStorageJson(writeCtx2, &runtimev1.WriteLocalAppStorageJsonRequest{
		RelativePath: "after-stop.json",
		JsonValue:    []byte(`{"nope":true}`),
	}); err == nil {
		t.Fatal("peer2 committed write after EndLocalDevelopmentRun")
	}
	if _, err := service.ConnectLocalDevelopmentWebPeer(desktopCtx, &runtimev1.ConnectLocalDevelopmentWebPeerRequest{
		RegistrationHandle: handleBytes,
		SupervisorRunId:    run1[:],
		Origin:             "http://shijing.localhost:4421",
		OfferSdp:           "v=0\r\n",
	}); err == nil {
		t.Fatal("ConnectLocalDevelopmentWebPeer accepted ended run1")
	}

	// Developer Mode off must close active DevLocal peers and refuse new ones.
	run2 := localAppSessionTestIdentifier(0x22)
	if _, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: run2[:],
	}); err != nil {
		t.Fatal(err)
	}
	_, peer3 := testConnectLocalDevWebPeerClient(t, ctx, desktopCtx, service, remoteSvc, handleBytes, run2[:], "http://shijing.localhost:4421")
	if _, err := service.SetDeveloperMode(desktopCtx, &runtimev1.SetDeveloperModeRequest{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if peer3.Live() || service.RemoteAppSubjectLive(ctx, registration.RegisteredAppSubject) {
		t.Fatal("peer3 remained live after SetDeveloperMode(false)")
	}
	if _, err := service.ConnectLocalDevelopmentWebPeer(desktopCtx, &runtimev1.ConnectLocalDevelopmentWebPeerRequest{
		RegistrationHandle: handleBytes,
		SupervisorRunId:    run2[:],
		Origin:             "http://shijing.localhost:4421",
		OfferSdp:           "v=0\r\n",
	}); err == nil {
		t.Fatal("ConnectLocalDevelopmentWebPeer succeeded with Developer Mode disabled")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_LOCAL_APP_DEVELOPER_MODE_DISABLED || status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("unexpected error with Developer Mode off: code=%v reason=%v err=%v", status.Code(err), reason, err)
	}

	// Re-enable Developer Mode, connect peer4, then switch account -> peer4 closes immediately!
	if _, err := service.SetDeveloperMode(desktopCtx, &runtimev1.SetDeveloperModeRequest{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	run3 := localAppSessionTestIdentifier(0x23)
	if _, err := service.RegisterLocalDevelopmentProject(desktopCtx, &runtimev1.RegisterLocalDevelopmentProjectRequest{
		ExpectedAppId:   "nimi.shijing",
		ProjectRoot:     projectRoot,
		ShellKind:       runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB,
		SupervisorRunId: run3[:],
	}); err != nil {
		t.Fatal(err)
	}
	_, peer4 := testConnectLocalDevWebPeerClient(t, ctx, desktopCtx, service, remoteSvc, handleBytes, run3[:], "http://shijing.localhost:4421")
	writeCtx4, err := service.AuthorizeRemoteAppIngress(ctx, peer4, localappop.IngressStorageJSONWrite)
	if err != nil {
		t.Fatal(err)
	}
	account.replace("account-2", "realm-1")
	select {
	case <-peer4.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("peer4 did not close promptly after account switch")
	}
	if service.RemoteAppSubjectLive(ctx, registration.RegisteredAppSubject) {
		t.Fatal("RemoteAppSubjectLive stayed true after account switch")
	}
	if _, err := service.WriteLocalAppStorageJson(writeCtx4, &runtimev1.WriteLocalAppStorageJsonRequest{
		RelativePath: "after-account-switch.json",
		JsonValue:    []byte(`{"nope":true}`),
	}); err == nil {
		t.Fatal("peer4 committed write after account switch")
	}
}
