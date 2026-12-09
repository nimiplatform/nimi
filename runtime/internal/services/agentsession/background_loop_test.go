package agentsession

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
)

func waitForCondition(t *testing.T, timeout time.Duration, desc string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", desc)
}

func TestBackgroundLoopZeroPollingWhenIdle(t *testing.T) {
	var terminatedChecks atomic.Int32
	svc := newStage2Service(t, Options{
		AgentTerminatedChecker: func(accountID, agentBinding string) bool {
			terminatedChecks.Add(1)
			return false
		},
	})
	// Create one active session so ListDistinctActiveAgentBindings returns a row
	// on startup reconciliation.
	routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
	if _, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:  "agent-idle",
		RequestId:    "req-idle-1",
		Text:         "hello",
		EntrySurface: "new_session",
	}); err != nil {
		t.Fatalf("RouteAndSubmitInput: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc.StartRecoveryLoop(ctx, 15*time.Millisecond)

	waitForCondition(t, 2*time.Second, "startup sweep", func() bool {
		return svc.bgSweeps.Load() >= 1
	})
	// Wait >10x interval and confirm zero additional ticks when all 4 queues are empty.
	time.Sleep(180 * time.Millisecond)
	if got := svc.bgSweeps.Load(); got != 1 {
		t.Fatalf("idle background sweeps = %d, want 1 (startup only)", got)
	}
	if got := terminatedChecks.Load(); got != 1 {
		t.Fatalf("agentTerminatedChecker calls = %d, want 1 (startup only)", got)
	}

	hasPending, err := svc.Store().HasPendingRecovery(context.Background(), true)
	if err != nil {
		t.Fatalf("NextBackgroundSchedule: %v", err)
	}
	if hasPending {
		t.Fatal("idle recovery queue reported pending work")
	}
}

func TestBackgroundLoopEventDrivenWakesRecoveryQueues(t *testing.T) {
	t.Run("deleting_session_recovery_wakes_on_failure_and_hook_update", func(t *testing.T) {
		var cleanupCalls atomic.Int32
		var failCleanup atomic.Bool
		failCleanup.Store(true)

		svc := newStage2Service(t, Options{
			MemoryCleanupHook: func(_ context.Context, _, _, _ string) (uint32, error) {
				cleanupCalls.Add(1)
				if failCleanup.Load() {
					return 0, errors.New("cognition temporarily unavailable")
				}
				return 3, nil
			},
		})
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		// Large interval proves recovery happens via event wakeup, not polling.
		svc.StartRecoveryLoop(ctx, 10*time.Second)
		waitForCondition(t, 2*time.Second, "startup sweep", func() bool {
			return svc.bgSweeps.Load() >= 1
		})

		routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
		res, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle:  "agent-del",
			RequestId:    "req-del-1",
			Text:         "delete me",
			EntrySurface: "new_session",
		})
		if err != nil {
			t.Fatalf("RouteAndSubmitInput: %v", err)
		}

		delCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentSessionManage, localappop.OperationAgentSessionDelete)
		if _, err := svc.DeleteSession(delCtx, &runtimev1.DeleteSessionRequest{
			WorkSessionRef: res.GetResolvedWorkSessionRef(),
			Confirmed:      true,
		}); err == nil {
			t.Fatal("expected DeleteSession to fail while memoryCleanupHook is failing")
		}
		// DeleteSession error immediately wakes the background loop once.
		waitForCondition(t, 2*time.Second, "delete failure wakeup", func() bool {
			return svc.bgSweeps.Load() >= 2
		})

		// Replace hook with a working one -> SetMemoryCleanupHook wakes immediately.
		failCleanup.Store(false)
		var recovered atomic.Bool
		svc.SetMemoryCleanupHook(func(_ context.Context, _, _, ref string) (uint32, error) {
			if ref == res.GetResolvedWorkSessionRef() {
				recovered.Store(true)
			}
			return 3, nil
		})
		waitForCondition(t, 2*time.Second, "deleting session recovery via SetMemoryCleanupHook", func() bool {
			return recovered.Load()
		})
		waitForCondition(t, 2*time.Second, "deleting session cleared from store", func() bool {
			rows, listErr := svc.Store().ListDeletingSessions(context.Background())
			return listErr == nil && len(rows) == 0
		})
	})

	t.Run("pending_agent_purge_wakes_without_rescanning_active_bindings", func(t *testing.T) {
		var terminatedChecks atomic.Int32
		svc := newStage2Service(t, Options{
			AgentTerminatedChecker: func(accountID, agentBinding string) bool {
				terminatedChecks.Add(1)
				return false
			},
		})
		routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
		if _, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle:  "agent-keep",
			RequestId:    "req-keep-1",
			Text:         "stay active",
			EntrySurface: "new_session",
		}); err != nil {
			t.Fatalf("RouteAndSubmitInput keep: %v", err)
		}
		if _, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle:  "agent-purge",
			RequestId:    "req-purge-1",
			Text:         "to purge",
			EntrySurface: "new_session",
		}); err != nil {
			t.Fatalf("RouteAndSubmitInput purge: %v", err)
		}

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		svc.StartRecoveryLoop(ctx, 10*time.Second)
		waitForCondition(t, 2*time.Second, "startup sweep", func() bool {
			return svc.bgSweeps.Load() >= 1
		})
		startupChecks := terminatedChecks.Load()
		if startupChecks == 0 {
			t.Fatal("expected startup reconciliation to invoke agentTerminatedChecker")
		}

		// Simulate an incomplete/queued agent purge row and trigger EnqueueAndPurgeAgent.
		if err := svc.Store().EnqueuePendingAgentPurge(context.Background(), "acct-1", "agent-orphan", time.Now().UTC()); err != nil {
			t.Fatalf("EnqueuePendingAgentPurge: %v", err)
		}
		beforeSweeps := svc.bgSweeps.Load()
		if err := svc.EnqueueAndPurgeAgent(context.Background(), "acct-1", "agent-purge"); err != nil {
			t.Fatalf("EnqueueAndPurgeAgent: %v", err)
		}
		waitForCondition(t, 2*time.Second, "pending agent purge drained by wakeup", func() bool {
			pending, err := svc.Store().ListPendingAgentPurges(context.Background())
			return err == nil && len(pending) == 0 && svc.bgSweeps.Load() > beforeSweeps
		})
		if got := terminatedChecks.Load(); got != startupChecks {
			t.Fatalf("steady-state wakeup rescanned active bindings: checks=%d want=%d", got, startupChecks)
		}
	})

	t.Run("milestone_queue_stays_idle_without_hook_and_wakes_on_set_hook_and_transient_error", func(t *testing.T) {
		svc := newStage2Service(t, Options{})
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		svc.StartRecoveryLoop(ctx, 20*time.Millisecond)
		waitForCondition(t, 2*time.Second, "startup sweep", func() bool {
			return svc.bgSweeps.Load() >= 1
		})

		// Register PC carrier and route a session so we can call ReportBodySessionProjection.
		regCtx := testCallerCtx("nimi.harness", "subj-harness", DomainAgentBodyPC, localappop.OperationAgentBodyPCRegister)
		reg, err := svc.RegisterBodyCarrier(regCtx, &runtimev1.RegisterBodyCarrierRequest{
			DeviceId:            "dev-mile",
			CapabilityNamespace: DefaultPCNamespace,
			InstanceId:          "inst-mile",
		})
		if err != nil {
			t.Fatalf("RegisterBodyCarrier: %v", err)
		}
		routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
		routed, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle:   "agent-mile",
			RequestId:     "req-mile-1",
			Text:          "build report",
			EntrySurface:  "new_session",
			WorkspaceRoot: "/work/mile",
		})
		if err != nil {
			t.Fatalf("RouteAndSubmitInput: %v", err)
		}
		ref := routed.GetResolvedWorkSessionRef()

		// Queue milestone while milestoneHook == nil -> loop must remain idle (zero polling).
		projCtx := testCallerCtx("nimi.harness", "subj-harness", DomainAgentBodyPC, localappop.OperationAgentBodyPCProjectionReport)
		if _, err := svc.ReportBodySessionProjection(projCtx, &runtimev1.ReportBodySessionProjectionRequest{
			WorkSessionRef:      ref,
			DeviceId:            "dev-mile",
			CapabilityNamespace: DefaultPCNamespace,
			LeaseEpoch:          reg.GetLeaseEpoch(),
			ProjectionSeq:       1,
			Status:              "active",
			MilestoneKind:       "completed",
			LatestReceiptJson:   `{"milestoneRef":"ms-1"}`,
		}); err != nil {
			t.Fatalf("ReportBodySessionProjection (nil hook): %v", err)
		}
		sweepsBeforeIdle := svc.bgSweeps.Load()
		time.Sleep(120 * time.Millisecond)
		if got := svc.bgSweeps.Load(); got != sweepsBeforeIdle {
			t.Fatalf("loop polled with nil milestoneHook: sweeps=%d want=%d", got, sweepsBeforeIdle)
		}

		// Wiring SetMilestoneHook immediately wakes loop and delivers the queued milestone.
		var mu sync.Mutex
		var delivered []string
		svc.SetMilestoneHook(func(_ context.Context, ms SessionMilestone) error {
			mu.Lock()
			delivered = append(delivered, ms.WorkSessionRef+":"+ms.Kind)
			mu.Unlock()
			return nil
		})
		waitForCondition(t, 2*time.Second, "queued milestone delivered after SetMilestoneHook", func() bool {
			mu.Lock()
			defer mu.Unlock()
			return len(delivered) == 1 && svc.bgSweeps.Load() > sweepsBeforeIdle
		})

		// Now install a hook that fails once (during ReportBodySessionProjection) then succeeds on background retry.
		sweepsBeforeHook2 := svc.bgSweeps.Load()
		var attempts atomic.Int32
		svc.SetMilestoneHook(func(_ context.Context, ms SessionMilestone) error {
			if attempts.Add(1) == 1 {
				return errors.New("transient milestone error")
			}
			mu.Lock()
			delivered = append(delivered, ms.WorkSessionRef+":"+ms.Kind+":retry")
			mu.Unlock()
			return nil
		})
		waitForCondition(t, 2*time.Second, "SetMilestoneHook wakeup sweep completed", func() bool {
			return svc.bgSweeps.Load() > sweepsBeforeHook2
		})
		sweepsBeforeRetry := svc.bgSweeps.Load()
		if _, err := svc.ReportBodySessionProjection(projCtx, &runtimev1.ReportBodySessionProjectionRequest{
			WorkSessionRef:      ref,
			DeviceId:            "dev-mile",
			CapabilityNamespace: DefaultPCNamespace,
			LeaseEpoch:          reg.GetLeaseEpoch(),
			ProjectionSeq:       2,
			Status:              "completed",
			MilestoneKind:       "completed",
			LatestReceiptJson:   `{"milestoneRef":"ms-2"}`,
		}); err == nil {
			t.Fatal("expected ReportBodySessionProjection error on failing milestoneHook")
		}
		waitForCondition(t, 2*time.Second, "milestone recovered and sweep completed", func() bool {
			mu.Lock()
			got := len(delivered)
			mu.Unlock()
			return got == 2 && svc.bgSweeps.Load() > sweepsBeforeRetry
		})

		// Returns to zero-polling idle after draining.
		stableSweeps := svc.bgSweeps.Load()
		time.Sleep(150 * time.Millisecond)
		if got := svc.bgSweeps.Load(); got != stableSweeps {
			t.Fatalf("loop continued polling after milestone drain: sweeps=%d want=%d", got, stableSweeps)
		}
	})

}

func TestBackgroundLoopQuiesceAndResumeDataRootAfterAbort(t *testing.T) {
	var terminatedChecks atomic.Int32
	svc := newStage2Service(t, Options{
		AgentTerminatedChecker: func(accountID, agentBinding string) bool {
			terminatedChecks.Add(1)
			return false
		},
	})
	routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
	if _, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle:  "agent-qr",
		RequestId:    "req-qr-1",
		Text:         "quiesce test",
		EntrySurface: "new_session",
	}); err != nil {
		t.Fatalf("RouteAndSubmitInput: %v", err)
	}

	parentCtx, parentCancel := context.WithCancel(context.Background())
	defer parentCancel()
	svc.StartRecoveryLoop(parentCtx, 20*time.Millisecond)
	waitForCondition(t, 2*time.Second, "initial startup sweep", func() bool {
		return svc.bgSweeps.Load() >= 1
	})

	// Quiesce cleanly stops the idle event-driven goroutine without hanging.
	qCtx, qCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer qCancel()
	if err := svc.QuiesceDataRootContext(qCtx); err != nil {
		t.Fatalf("QuiesceDataRootContext: %v", err)
	}
	sweepsAfterQuiesce := svc.bgSweeps.Load()
	checksBeforeResume := terminatedChecks.Load()

	// ResumeDataRootAfterAbort restarts the loop and runs its resume sweep.
	svc.ResumeDataRootAfterAbort()
	waitForCondition(t, 2*time.Second, "resume sweep", func() bool {
		return svc.bgSweeps.Load() > sweepsAfterQuiesce && terminatedChecks.Load() > checksBeforeResume
	})

	stableSweeps := svc.bgSweeps.Load()
	time.Sleep(150 * time.Millisecond)
	if got := svc.bgSweeps.Load(); got != stableSweeps {
		t.Fatalf("loop kept polling after resume: got=%d want=%d", got, stableSweeps)
	}
}

func TestBackgroundLoopEnqueueFailureTriggersTerminatedReconcile(t *testing.T) {
	t.Run("enqueue_failure_on_canceled_ctx_triggers_reconcile_and_returns_to_idle", func(t *testing.T) {
		var terminated atomic.Bool
		svc := newStage2Service(t, Options{
			AgentTerminatedChecker: func(_ string, agentBinding string) bool {
				return terminated.Load() && agentBinding == "agent-canceled-purge"
			},
		})
		routeCtx := testCallerCtx("nimi.desktop", "subj-home", DomainAgentLocal, localappop.OperationAgentSessionRouteSubmit)
		if _, err := svc.RouteAndSubmitInput(routeCtx, &runtimev1.RouteAndSubmitInputRequest{
			AgentHandle:  "agent-canceled-purge",
			RequestId:    "req-cancel-1",
			Text:         "active before termination",
			EntrySurface: "new_session",
		}); err != nil {
			t.Fatalf("RouteAndSubmitInput: %v", err)
		}

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		svc.StartRecoveryLoop(ctx, 10*time.Second)
		waitForCondition(t, 2*time.Second, "startup sweep", func() bool {
			return svc.bgSweeps.Load() >= 1
		})

		// Commit termination, then call EnqueueAndPurgeAgent with an already-canceled context.
		// EnqueuePendingAgentPurge fails with context.Canceled, leaving 0 rows in
		// runtime_pending_agent_purge, yet reconcileTerminatedPending must wake the
		// background loop and converge active sessions to 0.
		terminated.Store(true)
		canceledCtx, cancelReq := context.WithCancel(context.Background())
		cancelReq()
		if err := svc.EnqueueAndPurgeAgent(canceledCtx, "acct-1", "agent-canceled-purge"); err == nil {
			t.Fatal("expected EnqueueAndPurgeAgent to fail with canceled context")
		}
		waitForCondition(t, 2*time.Second, "terminated agent reconciled after enqueue failure", func() bool {
			bindings, err := svc.Store().ListDistinctActiveAgentBindings(context.Background())
			return err == nil && len(bindings) == 0
		})
		time.Sleep(25 * time.Millisecond)
		stableSweeps := svc.bgSweeps.Load()
		time.Sleep(120 * time.Millisecond)
		if got := svc.bgSweeps.Load(); got != stableSweeps {
			t.Fatalf("loop kept polling after reconcile drained: got=%d want=%d", got, stableSweeps)
		}
	})

}
