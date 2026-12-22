//go:build darwin && cgo && !nimi_macos_source_local_development

package protectedlocal

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"
	"time"
)

// Keep the original descriptors open like launchd. A short-lived process
// must close only its copies, leaving an arriving Home for the next wake.
func macOSActivationSocket(t *testing.T) *net.UnixListener {
	t.Helper()
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: shortMacOSSocketTestPath(t), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	return l
}

func macOSActivationCopy(t *testing.T, owner *net.UnixListener) *net.UnixListener {
	t.Helper()
	file, err := owner.File()
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	l, err := net.FileListener(file)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	return l.(*net.UnixListener)
}

func macOSActivationClient(t *testing.T, owner *net.UnixListener) net.Conn {
	t.Helper()
	c, err := net.DialTimeout("unix", owner.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func macOSActivationPair(t *testing.T, control, app *net.UnixListener) (*MacOSVerifiedDesktopListener, *MacOSVerifiedLocalAppListener) {
	t.Helper()
	state := &MacOSRuntimeSecurityState{expectedDesktopExecutable: MacOSDesktopExecutablePath}
	ctx, cancel := context.WithCancel(t.Context())
	desktop := &MacOSVerifiedDesktopListener{ctx: ctx, cancel: cancel, raw: macOSActivationCopy(t, control), state: state}
	appCtx, appCancel := context.WithCancel(t.Context())
	apps := &MacOSVerifiedLocalAppListener{ctx: appCtx, cancel: appCancel, raw: macOSActivationCopy(t, app), state: state}
	t.Cleanup(func() { _ = desktop.Close(); _ = apps.Close() })
	return desktop, apps
}

func TestMacOSLaunchdAcceptsControlAfterRegistrationBeforeGoingIdle(t *testing.T) {
	control, app := macOSActivationSocket(t), macOSActivationSocket(t)
	desktop, apps := macOSActivationPair(t, control, app)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		connected, err := desktop.Prime(ctx, apps)
		if connected {
			err = errors.New("test client was admitted as Home")
		}
		done <- err
	}()

	// SMAppService publishes both sockets before Home finishes registration
	// and opens its first channel. The first Runtime must still be accepting.
	select {
	case err := <-done:
		t.Fatalf("Runtime exited before the first post-registration connection: %v", err)
	case <-time.After(120 * time.Millisecond):
	}
	client := macOSActivationClient(t, control)
	if err := client.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	// No HTTP/2 payload precedes peer verification. Only an actual accept
	// and rejection by this activation will close our silent test client.
	if _, err := client.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("late control connection was not accepted and rejected: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestMacOSLaunchdIdleWakeLeavesLaterDesktopConnectionQueued(t *testing.T) {
	control, app := macOSActivationSocket(t), macOSActivationSocket(t)
	desktop, apps := macOSActivationPair(t, control, app)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if connected, err := desktop.Prime(ctx, apps); err != nil || connected || ctx.Err() != nil {
		t.Fatalf("idle activation outlived its initial accept window: connected=%t err=%v context=%v", connected, err, ctx.Err())
	}
	// A connection with no application data is expected during peer verification.
	client := macOSActivationClient(t, control)
	if err := errors.Join(desktop.Close(), apps.Close()); err != nil {
		t.Fatal(err)
	}
	next := macOSActivationCopy(t, control)
	if pending, err := macOSListenerPending(next); err != nil || !pending {
		t.Fatalf("next activation lost silent client: pending=%t err=%v", pending, err)
	}
	if err := next.SetDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	peer, err := next.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	if _, err := peer.Write([]byte("x")); err != nil {
		t.Fatal(err)
	}
	if err := client.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	var received [1]byte
	if _, err := io.ReadFull(client, received[:]); err != nil || received[0] != 'x' {
		t.Fatalf("pending connection was not usable: %v", err)
	}
}

func TestMacOSLaunchdAppOnlyWakeRejectsUnboundClients(t *testing.T) {
	control, app := macOSActivationSocket(t), macOSActivationSocket(t)
	desktop, apps := macOSActivationPair(t, control, app)
	clients := []net.Conn{macOSActivationClient(t, app), macOSActivationClient(t, app)}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if connected, err := desktop.Prime(ctx, apps); err != nil || connected {
		t.Fatalf("application-only wake: connected=%t err=%v", connected, err)
	}
	for _, client := range clients {
		if err := client.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
		if _, err := client.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
			t.Fatalf("unbound application connection was not closed: %v", err)
		}
	}
	if pending, err := macOSListenerPending(app); err != nil || pending {
		t.Fatalf("unexpected pending application on launchd copy: %t %v", pending, err)
	}
	if _, _, _, bound := desktop.state.InteractiveIdentity(); bound {
		t.Fatal("an App established the interactive identity")
	}
}

func TestMacOSLaunchdRejectsStaleControlAndNeverPrimesAnUntrustedPeer(t *testing.T) {
	control, app := macOSActivationSocket(t), macOSActivationSocket(t)
	desktop, apps := macOSActivationPair(t, control, app)
	_ = macOSActivationClient(t, control).Close()
	// This test executable is not an admitted Home or Supervisor.
	client := macOSActivationClient(t, control)
	orphan := macOSActivationClient(t, app)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if connected, err := desktop.Prime(ctx, apps); err != nil || connected || ctx.Err() != nil {
		t.Fatalf("refused activation remained resident: connected=%t err=%v context=%v", connected, err, ctx.Err())
	}
	for _, peer := range []net.Conn{client, orphan} {
		if err := peer.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
		if _, err := peer.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
			t.Fatalf("refused control or unbound App was not closed: %v", err)
		}
	}
	if _, _, _, bound := desktop.state.InteractiveIdentity(); bound {
		t.Fatal("refused control client established a user identity")
	}
}

func TestMacOSLaunchdClosedListenerIsNotIdle(t *testing.T) {
	control, app := macOSActivationSocket(t), macOSActivationSocket(t)
	desktop, apps := macOSActivationPair(t, control, app)
	if err := desktop.Close(); err != nil {
		t.Fatal(err)
	}
	if connected, err := desktop.Prime(t.Context(), apps); connected || !errors.Is(err, net.ErrClosed) {
		t.Fatalf("lost listener misclassified as idle: %t %v", connected, err)
	}
}
