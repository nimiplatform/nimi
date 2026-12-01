package remoteaccess

import (
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/pion/webrtc/v4"
)

func TestPeerDisconnectGraceDefaultIsFourPointFiveSeconds(t *testing.T) {
	if defaultDisconnectGrace != 4500*time.Millisecond {
		t.Fatalf("expected 4.5s default disconnect grace, got %v", defaultDisconnectGrace)
	}
}

func TestPeerDisconnectRecoveryWithinGraceKeepsPeerOpen(t *testing.T) {
	p := managementPeer(t, localappkernel.RemoteAccessScope{AccountID: "account"}, 1)
	p.disconnectGrace = 120 * time.Millisecond

	p.handleConnectionStateChange(webrtc.PeerConnectionStateDisconnected)
	p.mu.Lock()
	armed := p.disconnectTimer != nil
	p.mu.Unlock()
	if !armed || !p.Live() || !p.Ready() {
		t.Fatalf("expected peer to stay open with armed grace timer on transient disconnect (armed=%v live=%v ready=%v)", armed, p.Live(), p.Ready())
	}

	p.handleConnectionStateChange(webrtc.PeerConnectionStateConnected)
	p.mu.Lock()
	cleared := p.disconnectTimer == nil
	p.mu.Unlock()
	if !cleared {
		t.Fatal("expected disconnect grace timer to be cleared on recovery")
	}

	select {
	case <-p.Done():
		t.Fatal("peer closed even though connection recovered before grace expired")
	case <-time.After(180 * time.Millisecond):
	}
	if !p.Live() || !p.Ready() {
		t.Fatal("recovered peer did not remain live and ready past original grace window")
	}

	// A later sustained disconnect must still arm a fresh timer and close the peer.
	p.disconnectGrace = 50 * time.Millisecond
	p.handleConnectionStateChange(webrtc.PeerConnectionStateDisconnected)
	select {
	case <-p.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("peer did not close after subsequent sustained disconnect")
	}
	if p.Live() || p.Ready() {
		t.Fatal("peer remained live after subsequent sustained disconnect")
	}
}

func TestPeerSustainedDisconnectClosesAfterGrace(t *testing.T) {
	p := managementPeer(t, localappkernel.RemoteAccessScope{AccountID: "account"}, 1)
	const grace = 60 * time.Millisecond
	p.disconnectGrace = grace

	start := time.Now()
	p.handleConnectionStateChange(webrtc.PeerConnectionStateDisconnected)
	if !p.Live() || !p.Ready() {
		t.Fatal("peer closed synchronously instead of waiting for disconnect grace")
	}
	p.mu.Lock()
	firstTimer := p.disconnectTimer
	p.mu.Unlock()
	if firstTimer == nil {
		t.Fatal("expected disconnect grace timer to be armed")
	}

	// Repeated disconnected notifications must not reset or extend the bounded window.
	p.handleConnectionStateChange(webrtc.PeerConnectionStateDisconnected)
	p.mu.Lock()
	secondTimer := p.disconnectTimer
	p.mu.Unlock()
	if secondTimer != firstTimer {
		t.Fatal("repeated disconnect replaced active grace timer")
	}

	select {
	case <-p.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("peer did not close after sustained disconnect exceeded grace")
	}
	if elapsed := time.Since(start); elapsed < grace/2 {
		t.Fatalf("peer closed too early (%v < %v)", elapsed, grace/2)
	}
	if p.Live() || p.Ready() {
		t.Fatal("closed peer still reported live or ready")
	}
}

func TestPeerFailedAndClosedCloseImmediatelyIgnoringDisconnectGrace(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state webrtc.PeerConnectionState
	}{
		{name: "failed", state: webrtc.PeerConnectionStateFailed},
		{name: "closed", state: webrtc.PeerConnectionStateClosed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := managementPeer(t, localappkernel.RemoteAccessScope{AccountID: "account"}, 1)
			p.disconnectGrace = 10 * time.Second

			p.handleConnectionStateChange(webrtc.PeerConnectionStateDisconnected)
			if !p.Live() {
				t.Fatal("peer closed immediately on disconnect")
			}

			p.handleConnectionStateChange(tc.state)
			select {
			case <-p.Done():
			case <-time.After(500 * time.Millisecond):
				t.Fatalf("state %s did not close peer immediately", tc.state)
			}
			p.mu.Lock()
			timer := p.disconnectTimer
			p.mu.Unlock()
			if timer != nil {
				t.Fatalf("state %s left disconnect grace timer armed", tc.state)
			}
		})
	}
}
