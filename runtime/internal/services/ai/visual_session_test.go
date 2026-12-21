package ai

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

type visualCloseControl struct {
	nimillm.VisualControl
	ended bool
	done  chan struct{}
}

func (c *visualCloseControl) Close(context.Context) (nimillm.VisualAccounting, error) {
	close(c.done)
	return nimillm.VisualAccounting{Ended: c.ended}, errors.New("incomplete provider accounting")
}

func (c *visualCloseControl) Done() <-chan struct{} { return c.done }
func (c *visualCloseControl) EndReason() runtimev1.VisualSessionEndReason {
	return runtimev1.VisualSessionEndReason_VISUAL_SESSION_END_REASON_CLOSED
}

type blockedVisualClose struct {
	visualCloseControl
	calls   atomic.Int32
	started chan struct{}
	resume  chan struct{}
}

func (c *blockedVisualClose) Close(ctx context.Context) (nimillm.VisualAccounting, error) {
	first := c.calls.Add(1) == 1
	if first {
		close(c.started)
	}
	select {
	case <-ctx.Done():
		return nimillm.VisualAccounting{}, ctx.Err()
	case <-c.resume:
		if first {
			close(c.done)
		}
		return nimillm.VisualAccounting{Ended: true}, nil
	}
}

func TestCloseVisualSessionWaitersCanCancelBeforeLocalTermination(t *testing.T) {
	ctx := scenarioJobUserContext("app.visual", "owner")
	caller, err := realtimeAppCaller(ctx)
	if err != nil {
		t.Fatal(err)
	}
	control := &blockedVisualClose{
		visualCloseControl: visualCloseControl{done: make(chan struct{})},
		started:            make(chan struct{}), resume: make(chan struct{}),
	}
	resume := sync.OnceFunc(func() { close(control.resume) })
	defer resume()
	svc := &Service{}
	svc.visualSessions.Store("session", &visualSessionRecord{owner: caller, control: control})
	req := &runtimev1.CloseVisualSessionRequest{VisualSessionId: "session"}
	wait, cancel := context.WithCancel(ctx)
	defer cancel()
	results := make(chan error, 2)
	closeSession := func() {
		_, err := svc.CloseVisualSession(wait, req)
		results <- err
	}
	go closeSession()
	select {
	case <-control.started:
	case <-time.After(time.Second):
		t.Fatal("provider close did not start")
	}
	go closeSession()
	cancel()
	for range 2 {
		select {
		case err := <-results:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("canceled waiter got %v", err)
			}
		case <-time.After(time.Second):
			t.Fatal("canceled waiter was blocked by cleanup")
		}
	}
	resume()
	response, err := svc.CloseVisualSession(ctx, req)
	if err != nil || !response.GetEnded() || control.calls.Load() != 1 {
		t.Fatalf("close response=%v err=%v provider calls=%d", response, err, control.calls.Load())
	}
}

type visualEndStream struct {
	runtimev1.RuntimeAiVisualSessionService_ReadVisualSessionEventsServer
	ctx    context.Context
	events []*runtimev1.VisualSessionEvent
}

func (s *visualEndStream) Context() context.Context { return s.ctx }
func (s *visualEndStream) Send(event *runtimev1.VisualSessionEvent) error {
	s.events = append(s.events, event)
	return nil
}

func TestCloseVisualSessionPreservesConfirmationAndTerminalEvent(t *testing.T) {
	ctx := scenarioJobUserContext("app.visual", "owner")
	caller, err := realtimeAppCaller(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, ended := range []bool{false, true} {
		svc := &Service{}
		control := &visualCloseControl{ended: ended, done: make(chan struct{})}
		svc.visualSessions.Store("session", &visualSessionRecord{owner: caller, control: control})
		closed, err := svc.CloseVisualSession(ctx, &runtimev1.CloseVisualSessionRequest{VisualSessionId: "session"})
		if err != nil || closed == nil || closed.GetEnded() != ended {
			t.Fatalf("confirmation=%v response=%v err=%v", ended, closed, err)
		}
		stream := &visualEndStream{ctx: ctx}
		if err := svc.ReadVisualSessionEvents(&runtimev1.ReadVisualSessionEventsRequest{VisualSessionId: "session"}, stream); err != nil ||
			len(stream.events) != 1 || stream.events[0].EndReason != control.EndReason() {
			t.Fatalf("ended=%v events=%v err=%v", ended, stream.events, err)
		}
	}
}
