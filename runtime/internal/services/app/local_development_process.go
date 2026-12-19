package app

import (
	"context"
	"errors"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
)

// A running Host can refresh its one-shot launch witness. Keep the exit
// observation with the exact admitted launch, independent of pending tickets.
type developmentProcess struct {
	live    protectedlocal.DesktopProcessLiveness
	stopped chan struct{}
}

func (store *localDevelopmentStore) observeProcess(ctx context.Context, launch localAppSessionLaunchBinding, c *protectedlocal.LocalAppConnection) (<-chan struct{}, error) {
	store.mu.Lock()
	defer store.mu.Unlock()
	select {
	case <-store.closed:
		return nil, nil
	default:
	}
	if c.LaunchID() != launch.launchCorrelation || !launch.desktopOwner.HasBoundRevocationHook(launch.supervisorRunID) {
		return nil, nil
	}
	if p := store.supervised[launch]; p != nil {
		return p.stopped, nil
	}
	retain := store.retainProcess
	if retain == nil {
		retain = func(ctx context.Context, conn *protectedlocal.LocalAppConnection) (protectedlocal.DesktopProcessLiveness, error) {
			return conn.RetainDevelopmentProcess(ctx)
		}
	}
	live, err := retain(ctx, c)
	if err != nil {
		if errors.Is(err, protectedlocal.ErrDirectProcessIdentityInvalid) {
			c.Revoke()
			return nil, errLocalDevelopmentSessionRevoked
		}
		// The receiver can still acknowledge release itself.
		return nil, nil
	}
	if store.supervised == nil {
		store.supervised = make(map[localAppSessionLaunchBinding]*developmentProcess)
		store.closed = make(chan struct{})
	}
	p := &developmentProcess{live: live, stopped: make(chan struct{})}
	store.supervised[launch] = p
	return p.stopped, nil
}

func (store *localDevelopmentStore) endProcess(ctx context.Context, owner *protectedlocal.Connection, handle, run protectedlocal.Identifier) {
	store.mu.Lock()
	registration := localDevelopmentRegistrationHandleRef(handle)
	var processes []*developmentProcess
	for launch, p := range store.supervised {
		if launch.desktopOwner != owner || launch.supervisorRunID != run {
			continue
		}
		if launch.registrationHandle != registration {
			store.mu.Unlock()
			return
		}
		processes = append(processes, p)
	}
	for launch := range store.supervised {
		if launch.desktopOwner == owner && launch.supervisorRunID == run {
			delete(store.supervised, launch)
		}
	}
	owned := owner.HasBoundRevocationHook(run)
	owner.UnbindRevocationHook(run)
	closed := store.closed
	store.mu.Unlock()
	for _, p := range processes {
		if !owned || ctx.Err() != nil || !owner.VerifiedDesktopTransport() {
			_ = p.live.Close()
			continue
		}
		p.confirmExit(owner, closed)
	}
}

func (p *developmentProcess) confirmExit(owner *protectedlocal.Connection, closed <-chan struct{}) {
	// During replacement Desktop ends the lease before terminating its child.
	// Waiting in the RPC would prevent the owner from stopping that Host.
	done := processObservationDone(p.live)
	complete := func() {
		defer func() { _ = p.live.Close() }()
		select {
		case <-closed:
			return
		default:
		}
		if processExited(p.live) && owner.VerifiedDesktopTransport() {
			close(p.stopped)
		}
	}
	select {
	case <-done:
		complete()
	default:
		go func() {
			select {
			case <-done:
				complete()
				return
			case <-owner.Done():
			case <-closed:
			case <-time.After(5 * time.Second):
			}
			_ = p.live.Close()
		}()
	}
}
