//go:build darwin && cgo

package protectedlocal

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"time"

	"golang.org/x/sys/unix"
)

// Prime admits the first verified control peer. A launchd socket-setup or
// Finder recovery wake can have no client at all. Only launchd owns another
// copy of the listeners, so a source Runtime must still wait for its owner.
func (listener *MacOSVerifiedDesktopListener) Prime(ctx context.Context, apps *MacOSVerifiedLocalAppListener) (bool, error) {
	if listener == nil || apps == nil {
		return false, net.ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if listener.state.SourceLocalDevelopment() {
		err := listener.primeVerifiedPeer(ctx)
		return err == nil, err
	}

	pending, err := macOSListenerPending(listener.raw)
	if err != nil {
		return false, err
	}
	if !pending {
		return false, apps.rejectUnboundPeers(ctx)
	}

	// A control probe may disconnect just before the real channel arrives.
	// Allow one Kit control-socket handshake window for initial accepts only.
	if err := listener.raw.SetDeadline(time.Now().Add(time.Second)); err != nil {
		return false, err
	}
	if err := listener.primeVerifiedPeer(ctx); err != nil {
		if errors.Is(err, os.ErrDeadlineExceeded) {
			return false, apps.rejectUnboundPeers(ctx)
		}
		return false, err
	}
	// Home and Supervisor reconnections have no startup deadline.
	if err := listener.raw.SetDeadline(time.Time{}); err != nil {
		return false, err
	}
	return true, nil
}

// This activation is exiting without an interactive identity. No App launch
// lease can exist yet. Leaving queued App connections on launchd's copy
// would cause repeated wakes. A later control connection stays queued.
func (apps *MacOSVerifiedLocalAppListener) rejectUnboundPeers(ctx context.Context) error {
	if err := apps.raw.SetDeadline(time.Now().Add(time.Second)); err != nil {
		return err
	}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		pending, err := macOSListenerPending(apps.raw)
		if err != nil || !pending {
			return err
		}
		orphan, err := apps.raw.AcceptUnix()
		if errors.Is(err, os.ErrDeadlineExceeded) {
			return nil
		}
		if err != nil {
			return err
		}
		_ = orphan.Close()
		apps.state.peerRejections.report(PeerRejectionTransportLocalApp, "launch-lease", nil)
	}
}

// Poll the listening socket, not the client's payload. Kit waits for the
// native peer audit token before it can send any HTTP/2 bytes.
func macOSListenerPending(listener *net.UnixListener) (bool, error) {
	raw, err := listener.SyscallConn()
	if err != nil {
		return false, err
	}
	var pollErr error
	var events int16
	err = raw.Control(func(fd uintptr) {
		fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
		for {
			_, pollErr = unix.Poll(fds, 0)
			if pollErr != unix.EINTR {
				break
			}
		}
		events = fds[0].Revents
	})
	if err != nil || pollErr != nil {
		return false, fmt.Errorf("poll launchd listener: %w", errors.Join(err, pollErr))
	}
	if events&^unix.POLLIN != 0 {
		return false, fmt.Errorf("unexpected launchd listener events: %#x", events)
	}
	return events&unix.POLLIN != 0, nil
}
