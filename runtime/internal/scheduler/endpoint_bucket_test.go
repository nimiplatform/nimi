package scheduler

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestEndpointSnapshotDoesNotCreateBuckets(t *testing.T) {
	s := New(Config{})
	s.SetEndpointCapacity("cloud:custom", 6)
	if got := s.EndpointSnapshot("cloud:custom"); got.Cap != 6 || got.Used != 0 || got.Queued != 0 {
		t.Fatalf("configured endpoint: %+v", got)
	}
	if got := s.EndpointSnapshot("local:unseen"); got.Cap != 1 || len(s.endpoints) != 0 {
		t.Fatalf("read-only lookup created state: %+v, buckets=%d", got, len(s.endpoints))
	}
}

func TestSingleSlotForegroundWaitsForAppQuotaBeforePreemption(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(Config{PerAppConcurrency: 1, GlobalConcurrency: 4})
		busy, _, err := s.Acquire(t.Context(), "chat")
		if err != nil {
			t.Fatal(err)
		}
		var calls atomic.Int32
		background, _, err := s.AcquireForEndpoint(t.Context(), "life", "local:shared", PriorityP2Background, func() {
			s.EndpointSnapshot("local:shared") // callback must run outside the lock
			calls.Add(1)
		})
		if err != nil {
			t.Fatal(err)
		}
		granted := make(chan func(), 1)
		go func() {
			release, _, err := s.AcquireForEndpoint(t.Context(), "chat", "local:shared", PriorityP0Foreground, nil)
			if err != nil {
				t.Error(err)
			}
			granted <- release
		}()
		synctest.Wait()
		if calls.Load() != 0 {
			t.Error("interrupted background while foreground lacked App quota")
		}
		busy()
		synctest.Wait()
		if calls.Load() != 1 || len(granted) != 0 {
			t.Error("foreground should request cancellation once and wait for actual exit")
		}
		background()
		(<-granted)()
	})
}

func TestSingleSlotBackgroundCannotBypassQueuedForeground(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(Config{PerAppConcurrency: 1, GlobalConcurrency: 4})
		busy, _, err := s.Acquire(t.Context(), "chat")
		if err != nil {
			t.Fatal(err)
		}
		defer busy()
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go func() {
			if _, _, err := s.AcquireForEndpoint(ctx, "chat", "local:shared", PriorityP0Foreground, nil); !errors.Is(err, context.Canceled) {
				t.Errorf("foreground wait: %v", err)
			}
		}()
		synctest.Wait()
		granted := make(chan func(), 1)
		go func() {
			release, _, err := s.AcquireForEndpoint(t.Context(), "life", "local:shared", PriorityP2Background, nil)
			if err != nil {
				t.Error(err)
			}
			granted <- release
		}()
		synctest.Wait()
		if snapshot := s.EndpointSnapshot("local:shared"); snapshot.Used != 0 || snapshot.Queued != 2 {
			t.Errorf("background bypassed queued chat: %+v", snapshot)
		}
		cancel()
		synctest.Wait()
		if len(granted) != 1 {
			t.Error("canceled foreground still blocks free endpoint")
			busy()
		}
		(<-granted)()
	})
}

func TestEndpointAdmissionSharesAppAndGlobalLimits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(Config{})
		for i := range 8 {
			appID := fmt.Sprintf("app.%d", i/2)
			if i < 2 {
				appID = ""
			}
			release, result, err := s.AcquireForEndpoint(t.Context(), appID, fmt.Sprintf("local:%d", i), PriorityP0Foreground, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			if got := result.Occupancy; got.GlobalUsed != i+1 || got.AppUsed != 1+i%2 || got.GlobalCap != 8 || got.AppCap != 2 {
				t.Fatalf("grant %d: %+v", i, got)
			}
			if i == 1 {
				ctx, cancel := context.WithTimeout(t.Context(), time.Second)
				_, _, err := s.AcquireForEndpoint(ctx, "_default", "local:other", PriorityP0Foreground, nil)
				cancel()
				if !errors.Is(err, context.DeadlineExceeded) {
					t.Fatalf("third request bypassed App limit: %v", err)
				}
			}
		}
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		_, _, err := s.Acquire(ctx, "another.app")
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("generic request bypassed global limit: %v", err)
		}
		ctx, cancel = context.WithTimeout(t.Context(), time.Second)
		_, _, err = s.AcquireForEndpoint(ctx, "another.app", "local:other", PriorityP0Foreground, nil)
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) || s.EndpointSnapshot("local:other").Queued != 0 {
			t.Fatalf("endpoint bypassed global limit or retained cancelled waiter: %v", err)
		}
	})
}

func TestEndpointQueueDoesNotReserveCapacityAndReportsWholeWait(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := New(Config{PerAppConcurrency: 1, GlobalConcurrency: 2, StarvationThreshold: time.Second})
		first, _, err := s.AcquireForEndpoint(t.Context(), "a", "local:shared", PriorityP1Interactive, nil)
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan AcquireResult, 1)
		go func() {
			release, result, err := s.AcquireForEndpoint(t.Context(), "b", "local:shared", PriorityP0Foreground, nil)
			if err != nil {
				t.Error(err)
			} else {
				release()
			}
			done <- result
		}()
		synctest.Wait()
		if got := s.Peek(t.Context(), PeekInput{AppID: "b"}).Occupancy; got.GlobalUsed != 1 || got.AppUsed != 0 {
			t.Fatalf("queued work reserved slots: %+v", got)
		}
		other, _, err := s.Acquire(t.Context(), "b")
		if err != nil {
			t.Fatal(err)
		}
		first()
		if got := s.EndpointSnapshot("local:shared"); got.Queued != 1 || got.Used != 0 {
			t.Fatalf("App waiter reserved endpoint: %+v", got)
		}
		time.Sleep(2 * time.Second)
		other()
		if got := <-done; !got.Starved || got.Waited < 2*time.Second || got.Occupancy.GlobalUsed != 1 || got.Occupancy.AppUsed != 1 {
			t.Fatalf("incorrect wait or grant: %+v", got)
		}
		if got := s.occupancySnapshot("b"); got.AppUsed != 0 || got.GlobalUsed != 0 {
			t.Fatalf("leaked slots: %+v", got)
		}
	})
}

func TestAcquireForEndpointIsolatesDistinctPhysicalEndpoints(t *testing.T) {
	sched := New(Config{GlobalConcurrency: 8, PerAppConcurrency: 2})
	sched.SetEndpointCapacity("local:loadout-a", 1)
	sched.SetEndpointCapacity("cloud:connector-b", 2)

	relLocal, _, err := sched.AcquireForEndpoint(context.Background(), "app", "local:loadout-a", PriorityP1Interactive, nil)
	if err != nil {
		t.Fatalf("acquire local: %v", err)
	}
	defer relLocal()

	// Cloud endpoint must proceed immediately without waiting on saturated local:loadout-a.
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	relCloud, _, err := sched.AcquireForEndpoint(ctx, "app", "cloud:connector-b", PriorityP1Interactive, nil)
	if err != nil {
		t.Fatalf("cloud endpoint blocked by local endpoint: %v", err)
	}
	relCloud()
}

func TestAcquireForEndpointReservesP0SlotWhenCapAtLeastTwo(t *testing.T) {
	sched := New(Config{GlobalConcurrency: 8, PerAppConcurrency: 2})
	sched.SetEndpointCapacity("cloud:openai-main", 2)

	relP1, _, err := sched.AcquireForEndpoint(context.Background(), "app", "cloud:openai-main", PriorityP1Interactive, nil)
	if err != nil {
		t.Fatalf("acquire first P1: %v", err)
	}
	defer relP1()

	// Second P1 must wait because slot 2 is reserved for P0 foreground.
	p1BlockedCtx, p1Cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer p1Cancel()
	if rel, _, err := sched.AcquireForEndpoint(p1BlockedCtx, "app", "cloud:openai-main", PriorityP1Interactive, nil); err == nil {
		rel()
		t.Fatal("expected second P1 to wait while P0 reservation slot is active")
	}

	// P0 foreground acquires the reserved slot immediately!
	p0Ctx, p0Cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer p0Cancel()
	relP0, _, err := sched.AcquireForEndpoint(p0Ctx, "app", "cloud:openai-main", PriorityP0Foreground, nil)
	if err != nil {
		t.Fatalf("P0 foreground must acquire reserved slot immediately: %v", err)
	}
	relP0()
}

func TestAcquireForEndpointSingleSlotP0CooperativelyPreemptsP2WithoutDualOccupancy(t *testing.T) {
	sched := New(Config{GlobalConcurrency: 8, PerAppConcurrency: 2})
	sched.SetEndpointCapacity("local:single-gpu", 1)

	var concurrent atomic.Int32
	var maxConcurrent atomic.Int32
	p2Preempted := make(chan struct{})
	p2Exited := make(chan struct{})

	relP2, _, err := sched.AcquireForEndpoint(context.Background(), "app", "local:single-gpu", PriorityP2Background, func() {
		close(p2Preempted)
	})
	if err != nil {
		t.Fatalf("acquire P2: %v", err)
	}
	concurrent.Add(1)
	maxConcurrent.Store(1)

	// Simulate P2 stream cooperatively shutting down only after receiving preempt signal.
	go func() {
		<-p2Preempted
		time.Sleep(40 * time.Millisecond)
		concurrent.Add(-1)
		relP2()
		close(p2Exited)
	}()

	p0Acquired := make(chan struct{})
	var p0Err error
	go func() {
		relP0, _, err := sched.AcquireForEndpoint(context.Background(), "app", "local:single-gpu", PriorityP0Foreground, nil)
		if err != nil {
			p0Err = err
			close(p0Acquired)
			return
		}
		cur := concurrent.Add(1)
		for {
			prev := maxConcurrent.Load()
			if cur <= prev || maxConcurrent.CompareAndSwap(prev, cur) {
				break
			}
		}
		close(p0Acquired)
		time.Sleep(10 * time.Millisecond)
		concurrent.Add(-1)
		relP0()
	}()

	select {
	case <-p2Preempted:
	case <-time.After(time.Second):
		t.Fatal("expected P0 to cooperatively trigger P2 preemption")
	}
	select {
	case <-p0Acquired:
	case <-time.After(time.Second):
		t.Fatal("expected P0 to acquire single slot after P2 exited")
	}
	<-p2Exited
	if p0Err != nil {
		t.Fatalf("P0 acquire error: %v", p0Err)
	}
	if maxConcurrent.Load() != 1 {
		t.Fatalf("dual VRAM occupancy violation: maxConcurrent=%d want 1", maxConcurrent.Load())
	}
}

func TestEndpointBucketCapGe2P0BypassesQueuedP1IntoReservedSlot(t *testing.T) {
	sched := New(Config{GlobalConcurrency: 8, PerAppConcurrency: 8})
	sched.SetEndpointCapacity("cloud:openai-shared", 2)

	// Occupy slot 1 with P1.
	relP1First, _, err := sched.AcquireForEndpoint(context.Background(), "app", "cloud:openai-shared", PriorityP1Interactive, nil)
	if err != nil {
		t.Fatalf("P1 #1 acquire: %v", err)
	}
	defer relP1First()

	// Queue P1 #2 (blocked because slot 2 is reserved for P0) and KEEP it queued!
	p1SecondCtx, cancelP1Second := context.WithCancel(context.Background())
	defer cancelP1Second()
	p1SecondDone := make(chan struct{})
	go func() {
		defer close(p1SecondDone)
		rel, _, err := sched.AcquireForEndpoint(p1SecondCtx, "app", "cloud:openai-shared", PriorityP1Interactive, nil)
		if err == nil && rel != nil {
			rel()
		}
	}()
	// Wait until P1 #2 is actually queued in bucket.waiters.
	deadline := time.Now().Add(time.Second)
	for sched.EndpointSnapshot("cloud:openai-shared").Queued == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if snap := sched.EndpointSnapshot("cloud:openai-shared"); snap.Queued != 1 {
		t.Fatalf("expected P1 #2 queued, got %+v", snap)
	}

	// P0 MUST acquire the free reserved slot immediately EVEN WHILE P1 #2 is waiting!
	p0Ctx, cancelP0 := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancelP0()
	relP0, _, err := sched.AcquireForEndpoint(p0Ctx, "app", "cloud:openai-shared", PriorityP0Foreground, nil)
	if err != nil {
		t.Fatalf("P0 blocked behind queued P1 despite free reserved slot: %v", err)
	}
	relP0()
	cancelP1Second()
	<-p1SecondDone
}

func TestEndpointBucketSingleSlotQueuedP2HasPreemptInstalledAtomically(t *testing.T) {
	sched := New(Config{GlobalConcurrency: 8, PerAppConcurrency: 8})
	sched.SetEndpointCapacity("local:atomic-preempt", 1)

	// Hold slot 1 initially with P1.
	relP1, _, err := sched.AcquireForEndpoint(context.Background(), "app", "local:atomic-preempt", PriorityP1Interactive, nil)
	if err != nil {
		t.Fatal(err)
	}
	preempted := make(chan struct{})
	p2Started := make(chan struct{})
	p2Done := make(chan struct{})
	go func() {
		defer close(p2Done)
		relP2, _, err := sched.AcquireForEndpoint(context.Background(), "app", "local:atomic-preempt", PriorityP2Background, func() {
			close(preempted)
		})
		if err != nil {
			return
		}
		close(p2Started)
		<-preempted
		relP2()
	}()
	// Wait until P2 is queued.
	deadline := time.Now().Add(time.Second)
	for sched.EndpointSnapshot("local:atomic-preempt").Queued == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	// Release P1 -> dispatch atomically promotes P2 WITH preempt installed.
	relP1()
	// Immediately request P0 right after relP1 (zero sleep!) -> preempt MUST fire!
	p0Ctx, cancelP0 := context.WithTimeout(context.Background(), time.Second)
	defer cancelP0()
	relP0, _, err := sched.AcquireForEndpoint(p0Ctx, "app", "local:atomic-preempt", PriorityP0Foreground, nil)
	if err != nil {
		t.Fatalf("expected P0 to preempt queued->granted P2 immediately, got %v", err)
	}
	relP0()
	<-p2Started
	<-p2Done
}

func TestExternalEndpointKeyAndDefaultCapacities(t *testing.T) {
	cases := []struct {
		locality   string
		executorID string
		wantKey    string
		wantCap    int
	}{
		{"same_host", "exec-ollama-1", "external:same_host", 1},
		{"", "exec-ollama-1", "external:same_host", 1},
		{"unknown", "exec-ollama-1", "external:same_host", 1},
		{"lan", "", "external:same_host", 1},
		{"cloud", "", "external:same_host", 1},
		{"lan", "exec-lan-1", "external:lan:exec-lan-1", defaultCloudEndpointConcurrency},
		{"cloud", "exec-cloud-1", "external:cloud:exec-cloud-1", defaultCloudEndpointConcurrency},
	}
	sched := New(Config{GlobalConcurrency: 16, PerAppConcurrency: 8})
	for _, tc := range cases {
		got := ExternalEndpointKey(tc.locality, tc.executorID)
		if got != tc.wantKey {
			t.Fatalf("ExternalEndpointKey(%q, %q) = %q, want %q", tc.locality, tc.executorID, got, tc.wantKey)
		}
		snap := sched.EndpointSnapshot(got)
		if snap.Cap != tc.wantCap {
			t.Fatalf("EndpointSnapshot(%q).Cap = %d, want %d", got, snap.Cap, tc.wantCap)
		}
	}

	// Same-host Ollama and ComfyUI share the single cap=1 bucket; P0 cooperatively preempts P2.
	sameHostKey := ExternalEndpointKey("same_host", "exec-ollama-local")
	if sameHostKey != ExternalEndpointKey("same_host", "exec-comfy-local") {
		t.Fatal("same_host executors must share external:same_host bucket")
	}
	preempted := make(chan struct{})
	relP2, _, err := sched.AcquireForEndpoint(context.Background(), "app", sameHostKey, PriorityP2Background, func() {
		close(preempted)
	})
	if err != nil {
		t.Fatalf("acquire same_host P2: %v", err)
	}
	go func() {
		<-preempted
		relP2()
	}()
	p0Ctx, cancelP0 := context.WithTimeout(context.Background(), time.Second)
	defer cancelP0()
	relP0, _, err := sched.AcquireForEndpoint(p0Ctx, "app", sameHostKey, PriorityP0Foreground, nil)
	if err != nil {
		t.Fatalf("same_host P0 must preempt P2: %v", err)
	}
	defer relP0()

	// LAN and Cloud executors run concurrently while same_host is occupied, and reserve 1 P0 slot.
	lanKey := ExternalEndpointKey("lan", "exec-lan-1")
	cloudKey := ExternalEndpointKey("cloud", "exec-cloud-1")
	var releases []func()
	defer func() {
		for _, r := range releases {
			r()
		}
	}()
	for i := 0; i < defaultCloudEndpointConcurrency-1; i++ {
		rel, _, err := sched.AcquireForEndpoint(context.Background(), "app", lanKey, PriorityP1Interactive, nil)
		if err != nil {
			t.Fatalf("lan P1 slot %d blocked: %v", i, err)
		}
		releases = append(releases, rel)
	}
	blockedCtx, cancelBlocked := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancelBlocked()
	if rel, _, err := sched.AcquireForEndpoint(blockedCtx, "app", lanKey, PriorityP1Interactive, nil); err == nil {
		rel()
		t.Fatal("expected lan P1 to wait for reserved P0 slot")
	}
	lanP0Ctx, cancelLanP0 := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancelLanP0()
	relLanP0, _, err := sched.AcquireForEndpoint(lanP0Ctx, "app", lanKey, PriorityP0Foreground, nil)
	if err != nil {
		t.Fatalf("lan P0 must acquire reserved slot: %v", err)
	}
	releases = append(releases, relLanP0)

	cloudCtx, cancelCloud := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancelCloud()
	relCloud, _, err := sched.AcquireForEndpoint(cloudCtx, "app", cloudKey, PriorityP1Interactive, nil)
	if err != nil {
		t.Fatalf("cloud executor must not be blocked by same_host or lan: %v", err)
	}
	releases = append(releases, relCloud)
}
