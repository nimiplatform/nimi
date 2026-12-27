package remoteaccess

import (
	"bytes"
	"context"
	"errors"
	"net"
	"strconv"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/pion/webrtc/v4"
	"google.golang.org/protobuf/proto"
)

func testLocalDevIdentifier(seed byte) protectedlocal.Identifier {
	var id protectedlocal.Identifier
	for i := range id {
		id[i] = seed + byte(i)
	}
	return id
}

func testLocalDevWebRegistration(handle, subject string) localappkernel.Registration {
	return localappkernel.Registration{
		RegistrationHandle:    handle,
		RegisteredAppSubject:  subject,
		AppID:                 "nimi.test.shijing",
		DisplayName:           "Shijing Dev",
		SourceClass:           localappkernel.SourceClassLocalDevelopment,
		ShellKind:             int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB),
		RawDeclaration:        []string{"runtime.consume", "integration.consume"},
		ActivatedDomains:      []string{"runtime.consume", "integration.consume"},
		SourceGeneration:      1,
		DeclarationGeneration: 1,
		State:                 localappkernel.RegistrationStateActive,
	}
}

func dialLocalDevClient(t *testing.T, ctx context.Context, svc *Service, req LocalDevPeerConnectRequest, maskOfferHostAsMDNS bool) (LocalDevPeerConnectResult, *webrtc.PeerConnection, *webrtc.DataChannel, <-chan *runtimev1.RemoteTransportFrame) {
	t.Helper()
	clientAPI := loopbackPeerAPI()
	clientPC, err := clientAPI.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = clientPC.Close() })
	protocol := channelProtocol
	dc, err := clientPC.CreateDataChannel(channelLabel, &webrtc.DataChannelInit{Protocol: &protocol})
	if err != nil {
		t.Fatal(err)
	}
	opened := make(chan struct{})
	dc.OnOpen(func() { close(opened) })
	frames := make(chan *runtimev1.RemoteTransportFrame, 16)
	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		frame := &runtimev1.RemoteTransportFrame{}
		if proto.Unmarshal(msg.Data, frame) == nil {
			select {
			case frames <- frame:
			case <-ctx.Done():
			}
		}
	})
	offer, err := clientPC.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered := webrtc.GatheringCompletePromise(clientPC)
	if err := clientPC.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	offerSDP := clientPC.LocalDescription().SDP
	if maskOfferHostAsMDNS {
		// Simulate Chrome hiding its host loopback IP behind an mDNS .local candidate.
		// Chrome still sends UDP STUN binding checks from 127.0.0.1 to Pion's loopback
		// host candidate, so Pion observes the peer as a loopback prflx candidate.
		var masked []string
		for _, line := range strings.Split(offerSDP, "\n") {
			if strings.HasPrefix(line, "a=candidate:") {
				fields := strings.Fields(line)
				if len(fields) >= 5 && net.ParseIP(fields[4]) != nil {
					fields[4] = "00000000-0000-4000-8000-000000000001.local"
					line = strings.Join(fields, " ") + "\r"
				}
			}
			masked = append(masked, line)
		}
		offerSDP = strings.Join(masked, "\n")
	}
	req.OfferSDP = offerSDP
	res, err := svc.ConnectLocalDevPeer(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	for _, peer := range svc.LiveLocalDevPeersForSubject(req.Registration.RegisteredAppSubject) {
		if peer == svc.LocalDevPeerByID(res.ConnectionID) {
			t.Fatal("pending peer counted as an online consumer before answer delivery")
		}
	}
	if err := clientPC.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: res.AnswerSDP}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-opened:
	case <-ctx.Done():
		t.Fatalf("datachannel did not open (maskMDNS=%v): %v", maskOfferHostAsMDNS, ctx.Err())
	}
	assertAppFeatures(t, ctx, frames)
	return res, clientPC, dc, frames
}

func assertAppFeatures(t *testing.T, ctx context.Context, frames <-chan *runtimev1.RemoteTransportFrame) {
	t.Helper()
	select {
	case frame := <-frames:
		var features runtimev1.AppFeatureAvailability
		if frame.GetKind() != runtimev1.RemoteTransportFrameKind_REMOTE_TRANSPORT_FRAME_KIND_APP_FEATURES ||
			frame.RequestId != 0 || !frame.ChunkEnd || frame.Method != "" ||
			proto.Unmarshal(frame.Payload, &features) != nil ||
			!features.ModelSettings || features.LocalAgents || features.AgentManagement {
			t.Fatalf("unexpected App opening frame: %v", frame)
		}
	case <-ctx.Done():
		t.Fatal("missing App availability")
	}
}

func TestPersonalWorkspaceFeatureRequiresConfirmedSourceAndPartnerAccess(t *testing.T) {
	info := PeerInfo{Registration: localappkernel.Registration{ActivatedDomains: []string{"agent.personal", "agent.local"}}}
	if !localappop.FeatureAvailability(info.AppDomains()).GetPersonalWorkspace() {
		t.Fatal("approved personal workspace is missing from feature frame")
	}
	info.DevLocal = true
	if localappop.FeatureAvailability(info.AppDomains()).GetPersonalWorkspace() {
		t.Fatal("local preview inherited personal workspace access")
	}
	info.DevLocal = false
	info.Registration.ActivatedDomains = []string{"agent.personal"}
	if localappop.FeatureAvailability(info.AppDomains()).GetPersonalWorkspace() {
		t.Fatal("supplementary scope cannot activate agent.local")
	}
}

func TestLocalDevWebPeerRealLoopbackConnectAndPrflxAllowed(t *testing.T) {
	for _, maskMDNS := range []bool{false, true} {
		name := "direct-host"
		if maskMDNS {
			name = "mdns-masked-prflx"
		}
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			instance := testLocalDevIdentifier(0x31)
			seenCh := make(chan PeerInfo, 1)
			svc := New(nil, nil, instance, func(_ context.Context, peer *Peer, call Call, _ func([]byte) error) ([]byte, bool, error) {
				info, live := peer.Snapshot()
				if !live {
					return nil, false, errors.New("peer not live")
				}
				seenCh <- info
				return bytes.ToUpper(call.Payload), false, nil
			}, nil, nil)
			t.Cleanup(svc.Close)

			reg := testLocalDevWebRegistration("rar_v1_web_dev_test", "sub_web_dev_test")
			runID := testLocalDevIdentifier(0x11)
			if err := svc.StartLocalDevRun(reg.RegistrationHandle, runID); err != nil {
				t.Fatal(err)
			}
			invalidated := make(chan struct{})
			res, _, dc, frames := dialLocalDevClient(t, ctx, svc, LocalDevPeerConnectRequest{
				Registration:       reg,
				SupervisorRunID:    runID,
				Origin:             "http://shijing.localhost:4421",
				AccountID:          "account-1",
				RealmEnvironmentID: "realm-1",
				AccountGeneration:  7,
				AccountInvalidated: invalidated,
			}, maskMDNS)

			assertLoopbackCandidates(t, res.AnswerSDP)
			peer := svc.LocalDevPeerByID(res.ConnectionID)
			if peer == nil || !peer.Ready() {
				t.Fatalf("expected live ready dev peer for %s", res.ConnectionID)
			}
			if consumers := svc.LiveLocalDevPeersForSubject(reg.RegisteredAppSubject); len(consumers) != 1 || consumers[0] != peer {
				t.Fatal("open data channel missing from online consumers")
			}
			pair, err := peer.SelectedCandidatePair()
			if err != nil || pair == nil {
				t.Fatalf("selected candidate pair unavailable: %v", err)
			}
			if !isLoopbackCandidateAddress(pair.Local.Address) || !isLoopbackCandidateAddress(pair.Remote.Address) {
				t.Fatalf("non-loopback selected pair: local=%s remote=%s", pair.Local.Address, pair.Remote.Address)
			}
			if pair.Local.Typ == webrtc.ICECandidateTypeRelay || pair.Remote.Typ == webrtc.ICECandidateTypeRelay {
				t.Fatalf("relay selected pair forbidden: local=%s remote=%s", pair.Local.Typ, pair.Remote.Typ)
			}
			if maskMDNS && pair.Remote.Typ != webrtc.ICECandidateTypePrflx {
				t.Fatalf("expected peer-reflexive remote candidate for mDNS-masked offer, got %s", pair.Remote.Typ)
			}

			rawReq, err := proto.Marshal(&runtimev1.RemoteTransportFrame{
				Kind:      runtimev1.RemoteTransportFrameKind_REMOTE_TRANSPORT_FRAME_KIND_REQUEST,
				RequestId: 1,
				Method:    "/test/echo",
				Payload:   []byte("shijing"),
				ChunkEnd:  true,
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := dc.Send(rawReq); err != nil {
				t.Fatal(err)
			}
			select {
			case frame := <-frames:
				if frame.Kind != runtimev1.RemoteTransportFrameKind_REMOTE_TRANSPORT_FRAME_KIND_RESPONSE || string(frame.Payload) != "SHIJING" {
					t.Fatalf("unexpected response frame: %v", frame)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			var seenInfo PeerInfo
			select {
			case seenInfo = <-seenCh:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			if !seenInfo.DevLocal || seenInfo.RuntimeInstanceID != instance || !bytes.Equal(seenInfo.DevSupervisorRunID, runID[:]) {
				t.Fatalf("unexpected DevLocal peer info: devLocal=%v instance=%x run=%x", seenInfo.DevLocal, seenInfo.RuntimeInstanceID, seenInfo.DevSupervisorRunID)
			}
		})
	}
}

func TestLocalDevRejectsNonLoopbackOriginsAndRelayOffers(t *testing.T) {
	ctx := context.Background()
	svc := New(nil, nil, testLocalDevIdentifier(0x32), func(context.Context, *Peer, Call, func([]byte) error) ([]byte, bool, error) {
		return nil, false, nil
	}, nil, nil)
	t.Cleanup(svc.Close)
	reg := testLocalDevWebRegistration("rar_v1_origin", "sub_origin")
	runID := testLocalDevIdentifier(0x12)
	if err := svc.StartLocalDevRun(reg.RegistrationHandle, runID); err != nil {
		t.Fatal(err)
	}
	baseReq := LocalDevPeerConnectRequest{
		Registration:       reg,
		SupervisorRunID:    runID,
		OfferSDP:           "v=0\r\n",
		AccountID:          "account-1",
		RealmEnvironmentID: "realm-1",
		AccountGeneration:  1,
		AccountInvalidated: make(chan struct{}),
	}
	for _, badOrigin := range []string{
		"https://shijing.localhost:4421",
		"http://example.com:4421",
		"http://192.168.1.5:4421",
		"http://shijing.localhost:4421/path",
		"http://user@127.0.0.1:4421",
		"http://.localhost:4421",
	} {
		req := baseReq
		req.Origin = badOrigin
		if _, err := svc.ConnectLocalDevPeer(ctx, req); !errors.Is(err, ErrLocalDevOriginInvalid) {
			t.Fatalf("origin %q expected ErrLocalDevOriginInvalid, got %v", badOrigin, err)
		}
	}
	relayReq := baseReq
	relayReq.Origin = "http://shijing.localhost:4421"
	relayReq.OfferSDP = "v=0\r\na=candidate:1 1 udp 16777215 127.0.0.1 12345 typ relay\r\n"
	if _, err := svc.ConnectLocalDevPeer(ctx, relayReq); err == nil {
		t.Fatal("relay offer unexpectedly accepted")
	}
	if len(svc.devPeers) != 0 {
		t.Fatal("failed negotiation retained its peer reservation")
	}
}

func TestLocalDevCountsPendingNegotiationsTowardPeerLimit(t *testing.T) {
	svc := New(nil, nil, testLocalDevIdentifier(0x32), func(context.Context, *Peer, Call, func([]byte) error) ([]byte, bool, error) {
		return nil, false, nil
	}, nil, nil)
	t.Cleanup(svc.Close)
	reg := testLocalDevWebRegistration("rar_v1_capacity", "sub_capacity")
	runID := testLocalDevIdentifier(0x12)
	if err := svc.StartLocalDevRun(reg.RegistrationHandle, runID); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < maxLocalDevPeers; i++ {
		svc.devPeers[strconv.Itoa(i)] = &localDevPeerRecord{runID: runID, registrationHandle: reg.RegistrationHandle}
	}
	_, err := svc.ConnectLocalDevPeer(context.Background(), LocalDevPeerConnectRequest{
		Registration: reg, SupervisorRunID: runID, Origin: "http://app.localhost:4400",
		OfferSDP: "v=0\r\n", AccountID: "account-1", RealmEnvironmentID: "realm-1",
		AccountGeneration: 1, AccountInvalidated: make(chan struct{}),
	})
	if !errors.Is(err, ErrLocalDevPeerLimitReached) {
		t.Fatalf("expected peer capacity error before negotiation, got %v", err)
	}
}

func TestLocalDevDisconnectPeersKeepsRunAliveWhileStopRunClosesAll(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	svc := New(nil, nil, testLocalDevIdentifier(0x33), func(_ context.Context, _ *Peer, _ Call, _ func([]byte) error) ([]byte, bool, error) {
		return []byte("ok"), false, nil
	}, nil, nil)
	t.Cleanup(svc.Close)

	reg := testLocalDevWebRegistration("rar_v1_runs", "sub_runs")
	run1 := testLocalDevIdentifier(0x21)
	run2 := testLocalDevIdentifier(0x22)
	if err := svc.StartLocalDevRun(reg.RegistrationHandle, run1); err != nil {
		t.Fatal(err)
	}
	if err := svc.StartLocalDevRun(reg.RegistrationHandle, run2); err != nil {
		t.Fatal(err)
	}
	invalidated := make(chan struct{})
	base := LocalDevPeerConnectRequest{
		Registration:       reg,
		Origin:             "http://shijing.localhost:4421",
		AccountID:          "account-1",
		RealmEnvironmentID: "realm-1",
		AccountGeneration:  1,
		AccountInvalidated: invalidated,
	}

	req1 := base
	req1.SupervisorRunID = run1
	res1, _, _, _ := dialLocalDevClient(t, ctx, svc, req1, false)
	res2, _, _, _ := dialLocalDevClient(t, ctx, svc, req1, false)

	req2 := base
	req2.SupervisorRunID = run2
	resOther, _, _, _ := dialLocalDevClient(t, ctx, svc, req2, false)

	peer1 := svc.LocalDevPeerByID(res1.ConnectionID)
	peer2 := svc.LocalDevPeerByID(res2.ConnectionID)
	peerOther := svc.LocalDevPeerByID(resOther.ConnectionID)

	// Disconnecting conn1 + foreign connOther under run1 must close ONLY conn1 and keep run1 active!
	closed, err := svc.DisconnectLocalDevPeers(reg.RegistrationHandle, run1, []string{res1.ConnectionID, resOther.ConnectionID})
	if err != nil || closed != 1 {
		t.Fatalf("DisconnectLocalDevPeers closed=%d err=%v, want 1 nil", closed, err)
	}
	if peer1.Live() {
		t.Fatal("disconnected peer1 remained live")
	}
	if !peer2.Live() || !peerOther.Live() {
		t.Fatal("unrelated peer2 or run2 peer closed during targeted disconnect")
	}
	if !svc.IsLocalDevRunActive(reg.RegistrationHandle, run1) {
		t.Fatal("DisconnectLocalDevPeers invalidated active run1")
	}

	// Connecting a fresh peer on run1 after logout disconnect must still succeed!
	res3, _, _, _ := dialLocalDevClient(t, ctx, svc, req1, false)
	peer3 := svc.LocalDevPeerByID(res3.ConnectionID)
	if peer3 == nil || !peer3.Live() {
		t.Fatal("could not reconnect new peer on active run1 after targeted disconnect")
	}

	// Stopping run1 invalidates run1 and synchronously closes all remaining peers under run1.
	svc.StopLocalDevRun(reg.RegistrationHandle, run1)
	if svc.IsLocalDevRunActive(reg.RegistrationHandle, run1) {
		t.Fatal("run1 remained active after StopLocalDevRun")
	}
	if peer2.Live() || peer3.Live() {
		t.Fatal("run1 peers remained live after StopLocalDevRun")
	}
	if err := peer2.Commit(ctx, peer2.info.SessionID, func() error { return nil }); err == nil {
		t.Fatal("stopped run peer still committed")
	}
	if !svc.IsLocalDevRunActive(reg.RegistrationHandle, run2) || !peerOther.Live() {
		t.Fatal("stopping run1 affected independent run2")
	}
}

func TestLocalDevPeerClosesImmediatelyOnAccountInvalidated(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	svc := New(nil, nil, testLocalDevIdentifier(0x34), func(_ context.Context, _ *Peer, _ Call, _ func([]byte) error) ([]byte, bool, error) {
		return nil, false, nil
	}, nil, nil)
	t.Cleanup(svc.Close)

	reg := testLocalDevWebRegistration("rar_v1_acct", "sub_acct")
	runID := testLocalDevIdentifier(0x25)
	if err := svc.StartLocalDevRun(reg.RegistrationHandle, runID); err != nil {
		t.Fatal(err)
	}
	invalidated := make(chan struct{})
	res, _, _, _ := dialLocalDevClient(t, ctx, svc, LocalDevPeerConnectRequest{
		Registration:       reg,
		SupervisorRunID:    runID,
		Origin:             "http://shijing.localhost:4421",
		AccountID:          "account-1",
		RealmEnvironmentID: "realm-1",
		AccountGeneration:  1,
		AccountInvalidated: invalidated,
	}, false)
	peer := svc.LocalDevPeerByID(res.ConnectionID)
	if peer == nil || !peer.Live() {
		t.Fatal("expected live peer before account invalidation")
	}
	close(invalidated)
	select {
	case <-peer.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("dev peer did not close promptly after AccountInvalidated")
	}
	if peer.Live() {
		t.Fatal("peer still live after AccountInvalidated")
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && svc.LocalDevPeerByID(res.ConnectionID) != nil {
		time.Sleep(10 * time.Millisecond)
	}
	if svc.LocalDevPeerByID(res.ConnectionID) != nil {
		t.Fatal("closed dev peer was not reaped from devPeers")
	}
}

func openTestLocalAppKernel(t *testing.T) *localappkernel.Kernel {
	t.Helper()
	root := t.TempDir()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	dbPath, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(context.Background(), dbPath, identity, localappkernel.Options{
		HostInstallID: "local-dev-tunnel-unit",
		DataRoot:      root,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	return kernel
}

func TestLocalDevWebPeerAttachesTunnelDataChannel(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	kernel := openTestLocalAppKernel(t)
	var svc *Service
	svc = New(nil, kernel, testLocalDevIdentifier(0x35), func(callCtx context.Context, peer *Peer, call Call, _ func([]byte) error) ([]byte, bool, error) {
		info, live := peer.Snapshot()
		if !live {
			return nil, false, errors.New("peer not live")
		}
		decision := accountservice.LocalAppCallerDecision{
			AccountID:            info.Scope.AccountID,
			RealmEnvironmentID:   info.Scope.RealmEnvironmentID,
			AppID:                info.Registration.AppID,
			RegisteredAppSubject: info.Registration.RegisteredAppSubject,
			TrustClass:           accountservice.LocalAppTrustClassRemote,
		}
		switch call.Method {
		case "/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus":
			decision.Operation = accountservice.LocalAppOperationRemoteAppTunnelStatusGet
			authCtx := accountservice.ContextWithAuthorizedLocalAppDecision(callCtx, decision)
			resp, err := svc.GetRemoteAppTunnelStatus(authCtx, &runtimev1.GetRemoteAppTunnelStatusRequest{})
			if err != nil {
				return nil, false, err
			}
			payload, err := proto.Marshal(resp)
			return payload, false, err
		case "/nimi.runtime.v1.RuntimeRemoteAccessService/RequestRemoteAppWake":
			decision.Operation = accountservice.LocalAppOperationRemoteAppWakeRequest
			authCtx := accountservice.ContextWithAuthorizedLocalAppDecision(callCtx, decision)
			resp, err := svc.RequestRemoteAppWake(authCtx, &runtimev1.RequestRemoteAppWakeRequest{})
			if err != nil {
				return nil, false, err
			}
			payload, err := proto.Marshal(resp)
			return payload, false, err
		default:
			return []byte("ok"), false, nil
		}
	}, nil, nil)
	t.Cleanup(svc.Close)

	const (
		testAppID       = "nimi.test.shijing"
		testProjectRoot = "/projects/shijing"
		testRealmID     = "realm-1"
		testAccountID   = "account-1"
	)

	webReg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID:                testAppID,
		DisplayName:          "Shijing Web Dev",
		SourceRef:            "local-dev-web:shijing",
		ProjectRoot:          testProjectRoot,
		ManifestPath:         testProjectRoot + "/nimi.app.yaml",
		ShellKind:            int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB),
		RawDeclaration:       []string{"runtime.consume", "remote.tunnel"},
		HostExecutableDigest: "sha256:web-dev",
	})
	if err != nil {
		t.Fatalf("RegisterDevelopment(WEB): %v", err)
	}
	if !registrationHasTunnelDomain(webReg) {
		t.Fatalf("expected WEB registration to activate remote.tunnel: %+v", webReg.ActivatedDomains)
	}
	// Register an unrelated Electron workspace for the same AppID under a different ProjectRoot.
	// It must NOT match or create ambiguity for /projects/shijing.
	if _, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID:                testAppID,
		DisplayName:          "Shijing Other Worktree",
		SourceRef:            "local-dev-electron:shijing-other",
		ProjectRoot:          "/projects/shijing-other",
		ManifestPath:         "/projects/shijing-other/nimi.app.yaml",
		ShellKind:            int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON),
		RawDeclaration:       []string{"runtime.consume", "remote.tunnel"},
		HostExecutableDigest: "sha256:electron-other",
	}); err != nil {
		t.Fatalf("RegisterDevelopment(unrelated ELECTRON): %v", err)
	}

	runID := testLocalDevIdentifier(0x26)
	if err := svc.StartLocalDevRun(webReg.RegistrationHandle, runID); err != nil {
		t.Fatal(err)
	}

	// Dial real loopback WebRTC peer with BOTH DC1 and DC2 (nimi-app-tunnel-v1).
	clientPC, err := loopbackPeerAPI().NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = clientPC.Close() })

	dc1Proto := channelProtocol
	dc1, err := clientPC.CreateDataChannel(channelLabel, &webrtc.DataChannelInit{Protocol: &dc1Proto})
	if err != nil {
		t.Fatal(err)
	}
	dc1Opened := make(chan struct{})
	dc1Frames := make(chan *runtimev1.RemoteTransportFrame, 16)
	dc1.OnOpen(func() { close(dc1Opened) })
	dc1.OnMessage(func(msg webrtc.DataChannelMessage) {
		frame := &runtimev1.RemoteTransportFrame{}
		if proto.Unmarshal(msg.Data, frame) == nil {
			dc1Frames <- frame
		}
	})

	dc2Proto := tunnelChannelProtocol
	ordered := true
	dc2, err := clientPC.CreateDataChannel(tunnelChannelLabel, &webrtc.DataChannelInit{
		Protocol: &dc2Proto,
		Ordered:  &ordered,
	})
	if err != nil {
		t.Fatal(err)
	}
	dc2Opened := make(chan struct{})
	dc2Closed := make(chan struct{})
	dc2Frames := make(chan *runtimev1.RemoteTunnelFrame, 16)
	dc2.OnOpen(func() { close(dc2Opened) })
	dc2.OnClose(func() { close(dc2Closed) })
	dc2.OnMessage(func(msg webrtc.DataChannelMessage) {
		frame := &runtimev1.RemoteTunnelFrame{}
		if proto.Unmarshal(msg.Data, frame) == nil {
			dc2Frames <- frame
		}
	})

	offer, err := clientPC.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered := webrtc.GatheringCompletePromise(clientPC)
	if err := clientPC.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}

	res, err := svc.ConnectLocalDevPeer(ctx, LocalDevPeerConnectRequest{
		Registration:       webReg,
		SupervisorRunID:    runID,
		Origin:             "http://shijing.localhost:4421",
		OfferSDP:           clientPC.LocalDescription().SDP,
		AccountID:          testAccountID,
		RealmEnvironmentID: testRealmID,
		AccountGeneration:  1,
		AccountInvalidated: make(chan struct{}),
	})
	if err != nil {
		t.Fatalf("ConnectLocalDevPeer: %v", err)
	}
	if err := clientPC.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: res.AnswerSDP}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-dc1Opened:
	case <-ctx.Done():
		t.Fatal("DC1 did not open")
	}
	select {
	case <-dc2Opened:
	case <-dc2Closed:
		t.Fatal("DC2 closed immediately instead of attaching to local dev Web peer")
	case <-ctx.Done():
		t.Fatal("DC2 did not open")
	}

	assertAppFeatures(t, ctx, dc1Frames)
	nextDC1ReqID := uint32(0)
	callDC1 := func(method string, out proto.Message) {
		t.Helper()
		nextDC1ReqID++
		raw, marshalErr := proto.Marshal(&runtimev1.RemoteTransportFrame{
			Kind:      runtimev1.RemoteTransportFrameKind_REMOTE_TRANSPORT_FRAME_KIND_REQUEST,
			RequestId: nextDC1ReqID,
			Method:    method,
			ChunkEnd:  true,
		})
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		if sendErr := dc1.Send(raw); sendErr != nil {
			t.Fatalf("dc1.Send(%s): %v", method, sendErr)
		}
		select {
		case frame := <-dc1Frames:
			if frame.GetKind() != runtimev1.RemoteTransportFrameKind_REMOTE_TRANSPORT_FRAME_KIND_RESPONSE {
				t.Fatalf("DC1 %s returned non-response frame: %+v", method, frame)
			}
			if err := proto.Unmarshal(frame.GetPayload(), out); err != nil {
				t.Fatalf("unmarshal %s response: %v", method, err)
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for DC1 %s response", method)
		}
	}

	sendDC2Open := func(streamID uint32, path string) {
		t.Helper()
		openBytes, marshalErr := proto.Marshal(&runtimev1.RemoteTunnelFrame{
			Kind:         runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
			StreamId:     streamID,
			StreamKind:   runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
			Method:       "GET",
			PathAndQuery: path,
		})
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		if sendErr := dc2.Send(openBytes); sendErr != nil {
			t.Fatalf("dc2.Send(OPEN %d): %v", streamID, sendErr)
		}
	}

	// 1. Before any matching Electron registration exists, status reports not running and DC2 fails closed with BACKEND_UNAVAILABLE.
	statusResp := &runtimev1.GetRemoteAppTunnelStatusResponse{}
	callDC1("/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus", statusResp)
	if statusResp.GetTunnelReady() || statusResp.GetAppRunning() || statusResp.GetWakePolicyEnabled() {
		t.Fatalf("status without Electron registration = %+v, want all false", statusResp)
	}
	wakeResp := &runtimev1.RequestRemoteAppWakeResponse{}
	callDC1("/nimi.runtime.v1.RuntimeRemoteAccessService/RequestRemoteAppWake", wakeResp)
	if wakeResp.GetStatus() != runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_WAKE_DISABLED {
		t.Fatalf("wake without Electron registration = %+v, want WAKE_DISABLED", wakeResp)
	}
	sendDC2Open(1, "/api/ping")
	select {
	case resetFrame := <-dc2Frames:
		if resetFrame.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET ||
			resetFrame.GetStreamId() != 1 ||
			resetFrame.GetResetCode() != runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_BACKEND_UNAVAILABLE {
			t.Fatalf("unexpected DC2 frame without Electron host: %+v", resetFrame)
		}
	case <-dc2Closed:
		t.Fatal("DC2 closed when Electron host was absent instead of returning BACKEND_UNAVAILABLE")
	case <-ctx.Done():
		t.Fatal("timed out waiting for BACKEND_UNAVAILABLE reset")
	}

	// 2. Register the matching Electron local-dev registration (H_electron != H_web) and connect via real ServeLocalAppTunnel.
	electronReg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID:                testAppID,
		DisplayName:          "Shijing Electron Dev",
		SourceRef:            "local-dev-electron:shijing",
		ProjectRoot:          testProjectRoot,
		ManifestPath:         testProjectRoot + "/nimi.app.yaml",
		ShellKind:            int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON),
		RawDeclaration:       []string{"runtime.consume", "remote.tunnel"},
		HostExecutableDigest: "sha256:electron-dev",
	})
	if err != nil {
		t.Fatalf("RegisterDevelopment(ELECTRON): %v", err)
	}
	if electronReg.RegistrationHandle == webReg.RegistrationHandle {
		t.Fatalf("expected distinct Electron and Web handles, both were %s", electronReg.RegistrationHandle)
	}

	hostCtx, cancelHost := context.WithCancel(accountservice.ContextWithAuthorizedLocalAppDecision(ctx, accountservice.LocalAppCallerDecision{
		AccountID:            testAccountID,
		RealmEnvironmentID:   testRealmID,
		AppID:                electronReg.AppID,
		RegisteredAppSubject: electronReg.RegisteredAppSubject,
		Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
		SessionInvalidated:   t.Context().Done(),
	}))
	defer cancelHost()
	hostStream := &mockServeLocalAppTunnelStream{
		ctx:  hostCtx,
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 8),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 8),
	}
	hostStream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
		Frame: &runtimev1.ServeLocalAppTunnelRequest_Register{
			Register: &runtimev1.LocalAppTunnelRegister{
				Routes: []*runtimev1.RemoteTunnelRouteRule{
					{Path: "/api/ping", Methods: []string{"GET"}},
				},
			},
		},
	}
	hostDone := make(chan error, 1)
	go func() {
		hostDone <- svc.ServeLocalAppTunnel(hostStream)
	}()
	select {
	case readyMsg := <-hostStream.sent:
		if readyMsg.GetReady() == nil || len(readyMsg.GetReady().GetActiveRoutes()) != 1 {
			t.Fatalf("unexpected ServeLocalAppTunnel ready message: %+v", readyMsg)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for LocalAppTunnelReady on H_electron")
	}

	// Wait briefly for host registration publication right after Ready is sent.
	electronHostKey := tunnelHostKey{realmID: testRealmID, accountID: testAccountID, handle: electronReg.RegistrationHandle}
	readyDeadline := time.Now().Add(2 * time.Second)
	for !svc.tunnel.hostReady(electronHostKey) && time.Now().Before(readyDeadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if !svc.tunnel.hostReady(electronHostKey) {
		t.Fatal("ServeLocalAppTunnel did not publish H_electron host")
	}

	// Status over DevLocal peer now reports ready/running, and wake returns WAKE_DISABLED without DB error.
	statusResp = &runtimev1.GetRemoteAppTunnelStatusResponse{}
	callDC1("/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus", statusResp)
	if !statusResp.GetTunnelReady() || !statusResp.GetAppRunning() || statusResp.GetWakePolicyEnabled() {
		t.Fatalf("status with live Electron host = %+v, want TunnelReady=true AppRunning=true WakePolicyEnabled=false", statusResp)
	}
	wakeResp = &runtimev1.RequestRemoteAppWakeResponse{}
	callDC1("/nimi.runtime.v1.RuntimeRemoteAccessService/RequestRemoteAppWake", wakeResp)
	if wakeResp.GetStatus() != runtimev1.RemoteAppWakeStatus_REMOTE_APP_WAKE_STATUS_WAKE_DISABLED {
		t.Fatalf("wake with live Electron host = %+v, want WAKE_DISABLED", wakeResp)
	}

	// Real DC2 HTTP request/response flows from H_web peer to H_electron host on the already-open DC2.
	sendDC2Open(2, "/api/ping")
	var openOnHost *runtimev1.ServeLocalAppTunnelResponse
	select {
	case openOnHost = <-hostStream.sent:
	case <-dc2Closed:
		t.Fatal("DC2 closed before forwarding OPEN frame to H_electron tunnel host")
	case <-ctx.Done():
		t.Fatal("timed out waiting for OPEN frame on H_electron tunnel host")
	}
	if openOnHost.GetTunnelFrame().GetPathAndQuery() != "/api/ping" || openOnHost.GetTunnelFrame().GetMethod() != "GET" {
		t.Fatalf("unexpected OPEN frame forwarded to H_electron: %+v", openOnHost.GetTunnelFrame())
	}
	hostStreamID := openOnHost.GetTunnelFrame().GetStreamId()
	hostStream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
		Frame: &runtimev1.ServeLocalAppTunnelRequest_TunnelFrame{
			TunnelFrame: &runtimev1.RemoteTunnelFrame{
				Kind:       runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD,
				StreamId:   hostStreamID,
				StatusCode: 200,
			},
		},
	}
	hostStream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
		Frame: &runtimev1.ServeLocalAppTunnelRequest_TunnelFrame{
			TunnelFrame: &runtimev1.RemoteTunnelFrame{
				Kind:        runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA,
				StreamId:    hostStreamID,
				Payload:     []byte(`{"ok":true}`),
				EndOfStream: true,
			},
		},
	}
	select {
	case headFrame := <-dc2Frames:
		if headFrame.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD ||
			headFrame.GetStreamId() != 2 || headFrame.GetStatusCode() != 200 {
			t.Fatalf("unexpected DC2 RESPONSE_HEAD frame: %+v", headFrame)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for RESPONSE_HEAD over local dev DC2")
	}
	select {
	case dataFrame := <-dc2Frames:
		if dataFrame.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_DATA ||
			dataFrame.GetStreamId() != 2 || string(dataFrame.GetPayload()) != `{"ok":true}` || !dataFrame.GetEndOfStream() {
			t.Fatalf("unexpected DC2 DATA frame: %+v", dataFrame)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for DATA over local dev DC2")
	}

	// 3. Ambiguous active Electron registrations for the same (AppID, ProjectRoot) must fail closed.
	electronRegDup, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID:                testAppID,
		DisplayName:          "Shijing Electron Dev Duplicate",
		SourceRef:            "local-dev-electron:shijing-dup",
		ProjectRoot:          testProjectRoot,
		ManifestPath:         testProjectRoot + "/nimi.app.yaml",
		ShellKind:            int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON),
		RawDeclaration:       []string{"runtime.consume", "remote.tunnel"},
		HostExecutableDigest: "sha256:electron-dev-dup",
	})
	if err != nil {
		t.Fatalf("RegisterDevelopment(duplicate ELECTRON): %v", err)
	}
	statusResp = &runtimev1.GetRemoteAppTunnelStatusResponse{}
	callDC1("/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus", statusResp)
	if statusResp.GetTunnelReady() || statusResp.GetAppRunning() {
		t.Fatalf("status with ambiguous Electron registrations = %+v, want TunnelReady=false AppRunning=false", statusResp)
	}
	sendDC2Open(3, "/api/ping")
	select {
	case resetFrame := <-dc2Frames:
		if resetFrame.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESET ||
			resetFrame.GetStreamId() != 3 ||
			resetFrame.GetResetCode() != runtimev1.RemoteTunnelResetCode_REMOTE_TUNNEL_RESET_CODE_BACKEND_UNAVAILABLE {
			t.Fatalf("unexpected DC2 frame with ambiguous Electron hosts: %+v", resetFrame)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for BACKEND_UNAVAILABLE reset under ambiguous Electron hosts")
	}

	// Tombstoning the duplicate immediately restores unique resolution without reconnecting DC2.
	if err := kernel.Registrations().Tombstone(ctx, electronRegDup.RegistrationHandle); err != nil {
		t.Fatalf("Tombstone(duplicate ELECTRON): %v", err)
	}
	statusResp = &runtimev1.GetRemoteAppTunnelStatusResponse{}
	callDC1("/nimi.runtime.v1.RuntimeRemoteAccessService/GetRemoteAppTunnelStatus", statusResp)
	if !statusResp.GetTunnelReady() || !statusResp.GetAppRunning() {
		t.Fatalf("status after clearing duplicate Electron registration = %+v, want ready/running", statusResp)
	}

	// Stopping and replacing Electron with a new handle H_electron_2 works seamlessly on the existing DC2.
	cancelHost()
	if err := <-hostDone; err != nil {
		t.Fatalf("ServeLocalAppTunnel exited with error: %v", err)
	}
	if err := kernel.Registrations().Tombstone(ctx, electronReg.RegistrationHandle); err != nil {
		t.Fatalf("Tombstone(original ELECTRON): %v", err)
	}
	electronRegV2, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID:                testAppID,
		DisplayName:          "Shijing Electron Dev Restarted",
		SourceRef:            "local-dev-electron:shijing-v2",
		ProjectRoot:          testProjectRoot,
		ManifestPath:         testProjectRoot + "/nimi.app.yaml",
		ShellKind:            int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON),
		RawDeclaration:       []string{"runtime.consume", "remote.tunnel"},
		HostExecutableDigest: "sha256:electron-dev-v2",
	})
	if err != nil {
		t.Fatalf("RegisterDevelopment(restarted ELECTRON): %v", err)
	}
	hostV2Ctx, cancelHostV2 := context.WithCancel(accountservice.ContextWithAuthorizedLocalAppDecision(ctx, accountservice.LocalAppCallerDecision{
		AccountID:            testAccountID,
		RealmEnvironmentID:   testRealmID,
		AppID:                electronRegV2.AppID,
		RegisteredAppSubject: electronRegV2.RegisteredAppSubject,
		Operation:            accountservice.LocalAppOperationRemoteAppTunnelServe,
		SessionInvalidated:   t.Context().Done(),
	}))
	defer cancelHostV2()
	hostV2Stream := &mockServeLocalAppTunnelStream{
		ctx:  hostV2Ctx,
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 8),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 8),
	}
	hostV2Stream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
		Frame: &runtimev1.ServeLocalAppTunnelRequest_Register{
			Register: &runtimev1.LocalAppTunnelRegister{
				Routes: []*runtimev1.RemoteTunnelRouteRule{
					{Path: "/api/ping", Methods: []string{"GET"}},
				},
			},
		},
	}
	hostV2Done := make(chan error, 1)
	go func() {
		hostV2Done <- svc.ServeLocalAppTunnel(hostV2Stream)
	}()
	select {
	case readyMsg := <-hostV2Stream.sent:
		if readyMsg.GetReady() == nil {
			t.Fatalf("unexpected restarted ServeLocalAppTunnel ready message: %+v", readyMsg)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for LocalAppTunnelReady on restarted H_electron_2")
	}
	electronV2HostKey := tunnelHostKey{realmID: testRealmID, accountID: testAccountID, handle: electronRegV2.RegistrationHandle}
	readyDeadline = time.Now().Add(2 * time.Second)
	for !svc.tunnel.hostReady(electronV2HostKey) && time.Now().Before(readyDeadline) {
		time.Sleep(5 * time.Millisecond)
	}
	sendDC2Open(4, "/api/ping")
	select {
	case openV2 := <-hostV2Stream.sent:
		if openV2.GetTunnelFrame().GetPathAndQuery() != "/api/ping" {
			t.Fatalf("unexpected OPEN forwarded to restarted H_electron_2: %+v", openV2.GetTunnelFrame())
		}
		hostV2Stream.recv <- &runtimev1.ServeLocalAppTunnelRequest{
			Frame: &runtimev1.ServeLocalAppTunnelRequest_TunnelFrame{
				TunnelFrame: &runtimev1.RemoteTunnelFrame{
					Kind:        runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD,
					StreamId:    openV2.GetTunnelFrame().GetStreamId(),
					StatusCode:  200,
					EndOfStream: true,
				},
			},
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for OPEN frame on restarted H_electron_2")
	}
	select {
	case respV2 := <-dc2Frames:
		if respV2.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD ||
			respV2.GetStreamId() != 4 || respV2.GetStatusCode() != 200 {
			t.Fatalf("unexpected DC2 response from restarted H_electron_2: %+v", respV2)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for RESPONSE_HEAD from restarted H_electron_2")
	}
	cancelHostV2()
	if err := <-hostV2Done; err != nil {
		t.Fatalf("restarted ServeLocalAppTunnel exited with error: %v", err)
	}

	// 4. Verify registrationHasTunnelDomain ignores RawDeclaration-only entries and non-tunnel local dev closes DC2 immediately.
	rawOnlyReg := testLocalDevWebRegistration("rar_v1_dev_raw_only", "sub_dev_raw_only")
	rawOnlyReg.RawDeclaration = []string{"runtime.consume", "remote.tunnel"}
	rawOnlyReg.ActivatedDomains = []string{"runtime.consume"}
	if registrationHasTunnelDomain(rawOnlyReg) {
		t.Fatal("registrationHasTunnelDomain unexpectedly accepted RawDeclaration without ActivatedDomains")
	}

	nonTunnelReg, err := kernel.Registrations().RegisterDevelopment(ctx, localappkernel.RegisterDevelopmentInput{
		AppID:                testAppID,
		DisplayName:          "Shijing No Tunnel",
		SourceRef:            "local-dev-web:shijing-no-tunnel",
		ProjectRoot:          "/projects/shijing-no-tunnel",
		ManifestPath:         "/projects/shijing-no-tunnel/nimi.app.yaml",
		ShellKind:            int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB),
		RawDeclaration:       []string{"runtime.consume"},
		HostExecutableDigest: "sha256:web-no-tunnel",
	})
	if err != nil {
		t.Fatalf("RegisterDevelopment(non-tunnel WEB): %v", err)
	}
	nonTunnelRunID := testLocalDevIdentifier(0x27)
	if err := svc.StartLocalDevRun(nonTunnelReg.RegistrationHandle, nonTunnelRunID); err != nil {
		t.Fatal(err)
	}
	nonTunnelPC, err := loopbackPeerAPI().NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = nonTunnelPC.Close() })
	if _, err := nonTunnelPC.CreateDataChannel(channelLabel, &webrtc.DataChannelInit{Protocol: &dc1Proto}); err != nil {
		t.Fatal(err)
	}
	deniedDC2, err := nonTunnelPC.CreateDataChannel(tunnelChannelLabel, &webrtc.DataChannelInit{
		Protocol: &dc2Proto,
		Ordered:  &ordered,
	})
	if err != nil {
		t.Fatal(err)
	}
	deniedClosed := make(chan struct{})
	deniedDC2.OnClose(func() { close(deniedClosed) })
	deniedOffer, err := nonTunnelPC.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	deniedGathered := webrtc.GatheringCompletePromise(nonTunnelPC)
	if err := nonTunnelPC.SetLocalDescription(deniedOffer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-deniedGathered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	deniedRes, err := svc.ConnectLocalDevPeer(ctx, LocalDevPeerConnectRequest{
		Registration:       nonTunnelReg,
		SupervisorRunID:    nonTunnelRunID,
		Origin:             "http://shijing.localhost:4421",
		OfferSDP:           nonTunnelPC.LocalDescription().SDP,
		AccountID:          testAccountID,
		RealmEnvironmentID: testRealmID,
		AccountGeneration:  1,
		AccountInvalidated: make(chan struct{}),
	})
	if err != nil {
		t.Fatalf("ConnectLocalDevPeer(non-tunnel): %v", err)
	}
	if err := nonTunnelPC.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: deniedRes.AnswerSDP}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-deniedClosed:
	case <-ctx.Done():
		t.Fatal("non-tunnel local dev peer did not close DC2")
	}
}
