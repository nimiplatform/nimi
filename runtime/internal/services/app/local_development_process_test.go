package app

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

func openDevelopmentReceiver(t *testing.T, f localAppSessionFixture, owner *protectedlocal.Connection, run, id protectedlocal.Identifier) (*protectedlocal.LocalAppConnection, *reexecutedTestProcess, <-chan struct{}) {
	t.Helper()
	process := &reexecutedTestProcess{
		installedTestProcess: &installedTestProcess{localAppSessionTestLiveness: &localAppSessionTestLiveness{revoked: make(chan struct{})}},
		done:                 make(chan struct{}),
	}
	child := f.process
	child.CreationMarker = fmt.Sprintf("child-%x", id[0])
	c, err := protectedlocal.EstablishLocalAppConnection(t.Context(), localAppSessionTestVerifier{peer: protectedlocal.VerifiedLocalAppLaunchPeer{
		LaunchID: id, Process: child, RuntimeBootEpoch: localAppSessionTestIdentifier(0x43),
		ProcessLiveness: process, TrustClass: protectedlocal.LocalAppTrustLocalDevelopment,
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Revoke)
	if err := owner.BindRevocationHook(run, func() { f.store.endProcess(context.Background(), owner, f.registrationHandle, run) }); err != nil {
		t.Fatal(err)
	}
	f.store.mu.Lock()
	f.store.launches[id] = localDevelopmentLaunchTicket{
		LaunchID: id, DesktopOwner: owner, SupervisorRunID: run, RegistrationHandle: f.registrationHandle,
		Process: child, ExpiresAt: f.store.now().Add(time.Minute),
	}
	f.store.mu.Unlock()
	ctx := protectedlocal.ContextWithLocalAppConnection(t.Context(), c)
	if _, err := f.service.OpenLocalAppSessionProjection(ctx); err != nil {
		t.Fatal(err)
	}
	receipt := func() <-chan struct{} {
		authorized, err := f.service.AuthorizeLocalAppIngress(ctx, localappop.IngressAgentDisplayReceive)
		if err != nil {
			t.Fatal(err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
		if !ok || decision.RunStopped == nil {
			t.Fatal("no process receipt for supervised receiver")
		}
		return decision.RunStopped
	}
	stopped := receipt()
	if _, err := f.service.RenewLocalAppSessionProjection(ctx); err != nil {
		t.Fatal(err)
	}
	if receipt() != stopped {
		t.Fatal("session renewal changed the process observation")
	}
	return c, process, stopped
}

func TestDevelopmentProcessExitRequiresOwnerEndAndVerifiedExit(t *testing.T) {
	for _, scenario := range []string{"success", "exec-only", "owner-loss", "monitor-failure", "wrong-owner", "wrong-registration", "cancelled", "lost-hook"} {
		t.Run(scenario, func(t *testing.T) {
			f := newLocalAppSessionFixture(t, []string{"agent.embodiment"})
			t.Cleanup(func() { _ = f.store.Close() })
			ctx, owner := runAccessDesktop(t, 0x21)
			run := localAppSessionTestIdentifier(0x22)
			c, p, stopped := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x23))
			c.Revoke()
			select {
			case <-p.Revoked():
				t.Fatal("pipe loss discarded the process handle")
			default:
			}
			req := &runtimev1.EndLocalDevelopmentRunRequest{RegistrationHandle: f.registrationHandle[:], SupervisorRunId: run[:]}
			switch scenario {
			case "wrong-owner":
				ctx, _ = runAccessDesktop(t, 0x38)
			case "wrong-registration":
				req.RegistrationHandle = run[:]
			case "cancelled":
				cancelled, cancel := context.WithCancel(ctx)
				cancel()
				ctx = cancelled
			case "lost-hook":
				owner.UnbindRevocationHook(run)
			case "owner-loss":
				owner.Revoke()
			}
			_ = p.Close()
			if scenario != "exec-only" {
				p.exited = scenario != "monitor-failure"
				close(p.done)
			}
			select {
			case <-stopped:
				t.Fatal("revocation alone confirmed a process exit")
			default:
			}
			for i := 0; i < 2; i++ {
				if _, err := f.service.EndLocalDevelopmentRun(ctx, req); err != nil && scenario == "success" {
					t.Fatal(err)
				}
			}
			select {
			case <-stopped:
				if scenario != "success" {
					t.Fatal("unverified stop enabled playback")
				}
			default:
				if scenario == "success" {
					t.Fatal("matching end and exit did not enable future playback")
				}
			}
			if scenario == "exec-only" {
				close(p.done)
			}
		})
	}
}

func TestDevelopmentProcessEarlyEndCannotReleaseReplacementAtSamePID(t *testing.T) {
	f := newLocalAppSessionFixture(t, []string{"agent.embodiment"})
	t.Cleanup(func() { _ = f.store.Close() })
	ctx, owner := runAccessDesktop(t, 0x31)
	run := localAppSessionTestIdentifier(0x32)
	req := &runtimev1.EndLocalDevelopmentRunRequest{RegistrationHandle: f.registrationHandle[:], SupervisorRunId: run[:]}
	first, p, old := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x33))
	if _, err := f.service.EndLocalDevelopmentRun(ctx, req); err != nil {
		t.Fatal(err)
	}
	select {
	case <-old:
		t.Fatal("End without exit confirmed a running child")
	default:
	}
	first.Revoke()
	second, q, next := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x34))
	if old == next {
		t.Fatal("replacement reused the first exit observation")
	}
	p.exited = true
	close(p.done)
	select {
	case <-old:
	case <-time.After(time.Second):
		t.Fatal("lost the actual exit following End")
	}
	select {
	case <-next:
		t.Fatal("old process released its replacement")
	default:
	}
	second.Revoke()
	q.exited = true
	close(q.done)
	if _, err := f.service.EndLocalDevelopmentRun(ctx, req); err != nil {
		t.Fatal(err)
	}
	select {
	case <-next:
	default:
		t.Fatal("replacement did not release its own receipt")
	}
}

func TestDevelopmentProcessRefreshRetainsOriginalReceiptUntilEnd(t *testing.T) {
	for _, shutdown := range []string{"store", "desktop"} {
		t.Run(shutdown, func(t *testing.T) {
			f := newLocalAppSessionFixture(t, []string{"agent.embodiment"})
			t.Cleanup(func() { _ = f.store.Close() })
			ctx, owner := runAccessDesktop(t, 0x41)
			run := localAppSessionTestIdentifier(0x42)
			c, p, old := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x43))
			c.Revoke()
			p.exited = true
			close(p.done)
			// Refreshing the supervision hook does not end a previous display.
			_, q, fresh := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x44))
			select {
			case <-old:
				t.Fatal("refresh confirmed an exit without the owner ending supervision")
			default:
			}
			if _, err := f.service.EndLocalDevelopmentRun(ctx, &runtimev1.EndLocalDevelopmentRunRequest{
				RegistrationHandle: f.registrationHandle[:], SupervisorRunId: run[:],
			}); err != nil {
				t.Fatal(err)
			}
			select {
			case <-old:
			default:
				t.Fatal("lost the completed child during a launch refresh")
			}
			if shutdown == "store" {
				_ = f.store.Close()
			} else {
				owner.Revoke()
			}
			select {
			case <-q.Revoked():
			case <-time.After(time.Second):
				t.Fatal("abandoned process observation was not closed")
			}
			select {
			case <-fresh:
				t.Fatal("closing the monitor confirmed an unobserved exit")
			default:
			}
		})
	}
}

func TestDevelopmentProcessCannotRearmOnStoreShutdown(t *testing.T) {
	f := newLocalAppSessionFixture(t, []string{"agent.embodiment"})
	_, owner := runAccessDesktop(t, 0x51)
	run := localAppSessionTestIdentifier(0x52)
	c, p, stopped := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x53))
	launch, err := f.service.initialLocalAppSessionRegistration(t.Context(), c)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-p.Revoked():
	default:
		t.Fatal("shutdown left a monitor open")
	}
	select {
	case <-stopped:
		t.Fatal("shutdown certified a child exit")
	default:
	}
	if stopped, err := f.store.observeProcess(t.Context(), launch, c); stopped != nil || err != nil {
		t.Fatalf("stale launch acquired a new exit observation after shutdown: stopped=%v err=%v", stopped != nil, err)
	}
}

func TestDevelopmentProcessIdentityFailureRevokesAndRefusesSession(t *testing.T) {
	for _, tc := range []struct {
		name           string
		retainErr      error
		wantSessionErr bool
		wantLive       bool
	}{
		{
			name:           "identity_invalid",
			retainErr:      fmt.Errorf("%w: process image replaced", protectedlocal.ErrDirectProcessIdentityInvalid),
			wantSessionErr: true,
			wantLive:       false,
		},
		{
			name:           "observation_unavailable",
			retainErr:      errors.New("exit observation unavailable on this platform"),
			wantSessionErr: false,
			wantLive:       true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newLocalAppSessionFixture(t, []string{"agent.embodiment"})
			t.Cleanup(func() { _ = f.store.Close() })
			f.store.retainProcess = func(context.Context, *protectedlocal.LocalAppConnection) (protectedlocal.DesktopProcessLiveness, error) {
				return nil, tc.retainErr
			}
			_, owner := runAccessDesktop(t, 0x71)
			run := localAppSessionTestIdentifier(0x72)
			id := localAppSessionTestIdentifier(0x73)
			process := &reexecutedTestProcess{
				installedTestProcess: &installedTestProcess{localAppSessionTestLiveness: &localAppSessionTestLiveness{revoked: make(chan struct{})}},
				done:                 make(chan struct{}),
			}
			child := f.process
			child.CreationMarker = "child-reval"
			c, err := protectedlocal.EstablishLocalAppConnection(t.Context(), localAppSessionTestVerifier{peer: protectedlocal.VerifiedLocalAppLaunchPeer{
				LaunchID: id, Process: child, RuntimeBootEpoch: localAppSessionTestIdentifier(0x43),
				ProcessLiveness: process, TrustClass: protectedlocal.LocalAppTrustLocalDevelopment,
			}})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(c.Revoke)
			if err := owner.BindRevocationHook(run, func() { f.store.endProcess(context.Background(), owner, f.registrationHandle, run) }); err != nil {
				t.Fatal(err)
			}
			f.store.mu.Lock()
			f.store.launches[id] = localDevelopmentLaunchTicket{
				LaunchID: id, DesktopOwner: owner, SupervisorRunID: run, RegistrationHandle: f.registrationHandle,
				Process: child, ExpiresAt: f.store.now().Add(time.Minute),
			}
			f.store.mu.Unlock()
			ctx := protectedlocal.ContextWithLocalAppConnection(t.Context(), c)
			_, openErr := f.service.OpenLocalAppSessionProjection(ctx)
			if (openErr != nil) != tc.wantSessionErr {
				t.Fatalf("OpenLocalAppSessionProjection err=%v wantErr=%v", openErr, tc.wantSessionErr)
			}
			if c.Live() != tc.wantLive {
				t.Fatalf("connection.Live()=%v want %v", c.Live(), tc.wantLive)
			}
		})
	}
}

func TestDevelopmentProcessEarlyRevocationClosesSessionWhileWaitingForPhysicalExit(t *testing.T) {
	f := newLocalAppSessionFixture(t, []string{"agent.embodiment"})
	t.Cleanup(func() { _ = f.store.Close() })
	ctx, owner := runAccessDesktop(t, 0x61)
	run := localAppSessionTestIdentifier(0x62)
	c, p, stopped := openDevelopmentReceiver(t, f, owner, run, localAppSessionTestIdentifier(0x63))
	if !c.Live() {
		t.Fatal("expected live connection")
	}
	// Early process-image revocation closes the connection immediately while
	// keeping the exit receipt open until Desktop ends the run and the OS exit completes.
	connRevoked := make(chan struct{})
	c.OnRevoke(func() { close(connRevoked) })
	_ = p.Close()
	select {
	case <-connRevoked:
	case <-time.After(time.Second):
		t.Fatal("early monitor revocation did not close the connection")
	}
	select {
	case <-stopped:
		t.Fatal("early monitor revocation confirmed physical exit before process exited")
	default:
	}
	if _, err := f.service.EndLocalDevelopmentRun(ctx, &runtimev1.EndLocalDevelopmentRunRequest{
		RegistrationHandle: f.registrationHandle[:], SupervisorRunId: run[:],
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-stopped:
		t.Fatal("End without physical exit confirmed exit")
	default:
	}
	p.exited = true
	close(p.done)
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("physical exit after End did not close stopped receipt")
	}
}
