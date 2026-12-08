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
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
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
	// Wait briefly for server-side OnOpen to mark peer ready.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if peer := svc.LocalDevPeerByID(res.ConnectionID); peer != nil && peer.Ready() {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	return res, clientPC, dc, frames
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

func TestLocalDevWebPeerAttachesTunnelDataChannel(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	svc := New(nil, nil, testLocalDevIdentifier(0x35), func(_ context.Context, _ *Peer, _ Call, _ func([]byte) error) ([]byte, bool, error) {
		return []byte("ok"), false, nil
	}, nil, nil)
	t.Cleanup(svc.Close)

	reg := testLocalDevWebRegistration("rar_v1_dev_tunnel", "sub_dev_tunnel")
	reg.RawDeclaration = []string{"runtime.consume", "remote.tunnel"}
	reg.ActivatedDomains = []string{"runtime.consume", "remote.tunnel"}
	runID := testLocalDevIdentifier(0x26)
	if err := svc.StartLocalDevRun(reg.RegistrationHandle, runID); err != nil {
		t.Fatal(err)
	}

	hostKey := tunnelHostKey{realmID: "realm-1", accountID: "account-1", handle: reg.RegistrationHandle}
	hostStream := &mockServeLocalAppTunnelStream{
		ctx:  ctx,
		recv: make(chan *runtimev1.ServeLocalAppTunnelRequest, 4),
		sent: make(chan *runtimev1.ServeLocalAppTunnelResponse, 8),
	}
	_, cancelHost := context.WithCancel(ctx)
	defer cancelHost()
	host := &tunnelHost{
		key:          hostKey,
		handle:       hostKey.handle,
		appID:        reg.AppID,
		activeRoutes: []*runtimev1.RemoteTunnelRouteRule{{Path: "/api/ping", Methods: []string{"GET"}}},
		stream:       hostStream,
		cancel:       cancelHost,
	}
	if _, ok := svc.tunnel.registerHost(host); !ok {
		t.Fatal("registerHost failed")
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
	dc1.OnOpen(func() { close(dc1Opened) })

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
	dc2Frames := make(chan *runtimev1.RemoteTunnelFrame, 8)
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
		Registration:       reg,
		SupervisorRunID:    runID,
		Origin:             "http://shijing.localhost:4421",
		OfferSDP:           clientPC.LocalDescription().SDP,
		AccountID:          "account-1",
		RealmEnvironmentID: "realm-1",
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

	openBytes, err := proto.Marshal(&runtimev1.RemoteTunnelFrame{
		Kind:         runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_OPEN,
		StreamId:     1,
		StreamKind:   runtimev1.RemoteTunnelStreamKind_REMOTE_TUNNEL_STREAM_KIND_HTTP,
		Method:       "GET",
		PathAndQuery: "/api/ping",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := dc2.Send(openBytes); err != nil {
		t.Fatalf("dc2.Send(OPEN): %v", err)
	}

	var openOnHost *runtimev1.ServeLocalAppTunnelResponse
	select {
	case openOnHost = <-hostStream.sent:
	case <-dc2Closed:
		t.Fatal("DC2 closed before forwarding OPEN frame to local dev tunnel host")
	case <-ctx.Done():
		t.Fatal("timed out waiting for OPEN frame on local dev tunnel host")
	}
	if openOnHost.GetTunnelFrame().GetPathAndQuery() != "/api/ping" || openOnHost.GetTunnelFrame().GetMethod() != "GET" {
		t.Fatalf("unexpected OPEN frame forwarded to host: %+v", openOnHost.GetTunnelFrame())
	}

	svc.tunnel.handleHostFrame(host, &runtimev1.RemoteTunnelFrame{
		Kind:        runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD,
		StreamId:    openOnHost.GetTunnelFrame().GetStreamId(),
		StatusCode:  200,
		EndOfStream: true,
	})
	select {
	case respFrame := <-dc2Frames:
		if respFrame.GetKind() != runtimev1.RemoteTunnelFrameKind_REMOTE_TUNNEL_FRAME_KIND_RESPONSE_HEAD || respFrame.GetStatusCode() != 200 {
			t.Fatalf("unexpected DC2 response frame: %+v", respFrame)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for RESPONSE_HEAD over local dev DC2")
	}

	// Verify a non-tunnel local dev registration still closes DC2 immediately.
	nonTunnelReg := testLocalDevWebRegistration("rar_v1_dev_no_tunnel", "sub_dev_no_tunnel")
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
		AccountID:          "account-1",
		RealmEnvironmentID: "realm-1",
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
