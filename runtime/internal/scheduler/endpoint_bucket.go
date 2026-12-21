package scheduler

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// Priority defines execution priority within a physical inference endpoint bucket.
// @nimi-authority: rule.nimi.runtime.agent-participation.shared-execution-admission
type Priority uint8

const (
	// PriorityP0Foreground covers foreground chat, voice, and active foreground Harness turns.
	PriorityP0Foreground Priority = 0
	// PriorityP1Interactive covers ordinary interactive multi-session turns.
	PriorityP1Interactive Priority = 1
	// PriorityP2Background covers compaction, background LLM alarms, and proactive life turns.
	PriorityP2Background Priority = 2

	defaultLocalEndpointConcurrency = 1
	defaultCloudEndpointConcurrency = 4
)

// ExecutionAdmission carries caller-declared endpoint priority and cooperative
// preemption callback down into the single physical AI scheduler owner so
// outer layers never double-acquire the same endpoint bucket.
type ExecutionAdmission struct {
	Priority Priority
	Preempt  func()
}

type executionAdmissionContextKey struct{}

// WithExecutionAdmission attaches priority and optional cooperative preemption
// callback to ctx for consumption by AI endpoint admission.
func WithExecutionAdmission(ctx context.Context, priority Priority, preempt func()) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, executionAdmissionContextKey{}, ExecutionAdmission{
		Priority: priority,
		Preempt:  preempt,
	})
}

// ExecutionAdmissionFromContext returns any execution admission metadata
// attached to ctx, or (default P0, false) when unset.
func ExecutionAdmissionFromContext(ctx context.Context) (ExecutionAdmission, bool) {
	if ctx == nil {
		return ExecutionAdmission{Priority: PriorityP0Foreground}, false
	}
	if admission, ok := ctx.Value(executionAdmissionContextKey{}).(ExecutionAdmission); ok {
		return admission, true
	}
	return ExecutionAdmission{Priority: PriorityP0Foreground}, false
}

type slotRequest struct {
	ctx      context.Context
	appID    string
	bucket   *endpointBucket
	priority Priority
	preempt  func()
	granted  chan struct{}
}

type endpointBucket struct {
	cap     int
	holders []*slotRequest
}

func normalizeEndpointKey(endpointKey string) string {
	key := strings.TrimSpace(endpointKey)
	if key == "" {
		return "local:default"
	}
	return key
}

// ExternalEndpointKey maps an external executor's locality and ID to its
// physical scheduler endpoint bucket key. Same-host (and empty/unknown
// localities, failing closed) share the single-GPU "external:same_host" bucket;
// independent LAN and Cloud executors get per-executor multi-slot buckets.
// @nimi-authority: rule.nimi.runtime.agent-participation.shared-execution-admission
func ExternalEndpointKey(locality, executorID string) string {
	id := strings.TrimSpace(executorID)
	switch strings.ToLower(strings.TrimSpace(locality)) {
	case "lan":
		if id != "" {
			return "external:lan:" + id
		}
	case "cloud":
		if id != "" {
			return "external:cloud:" + id
		}
	}
	return "external:same_host"
}

func defaultEndpointCapacity(endpointKey string) int {
	if strings.HasPrefix(endpointKey, "cloud:") ||
		strings.HasPrefix(endpointKey, "external:cloud:") ||
		strings.HasPrefix(endpointKey, "external:lan:") {
		return defaultCloudEndpointConcurrency
	}
	return defaultLocalEndpointConcurrency
}

// SetEndpointCapacity configures the physical slot cap for an endpoint bucket
// (e.g. "local:<loadout_id>" or "cloud:<connector_id>").
func (s *Scheduler) SetEndpointCapacity(endpointKey string, capacity int) {
	if capacity <= 0 {
		return
	}
	key := normalizeEndpointKey(endpointKey)
	s.mu.Lock()
	if s.endpointCaps == nil {
		s.endpointCaps = make(map[string]int)
	}
	s.endpointCaps[key] = capacity
	if bucket := s.endpoints[key]; bucket != nil {
		bucket.cap = capacity
	}
	s.dispatchAndUnlock()
}

func (s *Scheduler) endpointCapacityLocked(key string) int {
	if capacity := s.endpointCaps[key]; capacity > 0 {
		return capacity
	}
	return defaultEndpointCapacity(key)
}

func (s *Scheduler) endpointBucketLocked(key string) *endpointBucket {
	if s.endpoints == nil {
		s.endpoints = make(map[string]*endpointBucket)
	}
	if bucket := s.endpoints[key]; bucket != nil {
		return bucket
	}
	bucket := &endpointBucket{cap: s.endpointCapacityLocked(key)}
	s.endpoints[key] = bucket
	return bucket
}

func (b *endpointBucket) canGrantLocked(priority Priority) bool {
	used := len(b.holders)
	if used >= b.cap {
		return false
	}
	// When cap >= 2, reserve 1 slot exclusively for P0 foreground traffic.
	if b.cap >= 2 && priority != PriorityP0Foreground && used >= b.cap-1 {
		return false
	}
	return true
}

func (s *Scheduler) takePreemptionLocked(r *slotRequest) func() {
	if r.priority != PriorityP0Foreground || r.bucket == nil || r.bucket.cap != 1 {
		return nil
	}
	for _, holder := range r.bucket.holders {
		// Yielding this holder frees one global slot, but only its own
		// App's slot. Never interrupt it for an unrelated App quota.
		if holder.priority == PriorityP2Background && holder.preempt != nil &&
			(s.perApp[r.appID] < s.perSize || holder.appID == r.appID) {
			callback := holder.preempt
			holder.preempt = nil
			return callback
		}
	}
	return nil
}

// No partial reservations: the per-App and global counting semaphores are
// acquired in that order only when the endpoint can also start this request.
func (s *Scheduler) tryGrantLocked(r *slotRequest) bool {
	if s.perApp[r.appID] >= s.perSize || s.globalUsed >= s.globalCap ||
		(r.bucket != nil && !r.bucket.canGrantLocked(r.priority)) {
		return false
	}
	if r.bucket != nil && r.bucket.cap == 1 && r.priority != PriorityP0Foreground {
		for _, waiting := range s.waiters {
			if waiting.priority != PriorityP0Foreground {
				break
			}
			if waiting.bucket == r.bucket && waiting.ctx.Err() == nil {
				return false
			}
		}
	}
	s.perApp[r.appID]++
	s.globalUsed++
	if r.bucket != nil {
		r.bucket.holders = append(r.bucket.holders, r)
	}
	return true
}

func (s *Scheduler) dispatchAndUnlock() {
	var callbacks []func()
	remaining := s.waiters[:0]
	for _, r := range s.waiters {
		if r.ctx.Err() == nil {
			if s.tryGrantLocked(r) {
				close(r.granted)
				continue
			}
			if callback := s.takePreemptionLocked(r); callback != nil {
				callbacks = append(callbacks, callback)
			}
		}
		remaining = append(remaining, r)
	}
	clear(s.waiters[len(remaining):])
	s.waiters = remaining
	s.mu.Unlock()
	for _, callback := range callbacks {
		callback()
	}
}

// EndpointOccupancy reports active and queued counts for a physical endpoint bucket.
type EndpointOccupancy struct {
	EndpointKey string
	Used        int
	Cap         int
	Queued      int
}

// EndpointSnapshot inspects the current state of an endpoint bucket without mutating it.
func (s *Scheduler) EndpointSnapshot(endpointKey string) EndpointOccupancy {
	key := normalizeEndpointKey(endpointKey)
	s.mu.Lock()
	defer s.mu.Unlock()
	snapshot := EndpointOccupancy{EndpointKey: key, Cap: s.endpointCapacityLocked(key)}
	if bucket := s.endpoints[key]; bucket != nil {
		snapshot.Used = len(bucket.holders)
		for _, w := range s.waiters {
			if w.bucket == bucket {
				snapshot.Queued++
			}
		}
	}
	return snapshot
}

// AcquireForEndpoint shares App and global capacity with Acquire. Waiting for
// a physical endpoint cannot consume either quota. Background preemption is
// cooperative: only the actual worker's release frees its slot.
func (s *Scheduler) AcquireForEndpoint(
	ctx context.Context,
	appID, endpointKey string,
	priority Priority,
	preempt func(),
) (func(), AcquireResult, error) {
	return s.acquire(ctx, appID, normalizeEndpointKey(endpointKey), priority, preempt)
}

func (s *Scheduler) acquire(ctx context.Context, appID, endpointKey string, priority Priority, preempt func()) (func(), AcquireResult, error) {
	started := time.Now()
	s.mu.Lock()
	if err := ctx.Err(); err != nil {
		s.mu.Unlock()
		return nil, AcquireResult{}, fmt.Errorf("scheduler acquire: %w", err)
	}
	r := &slotRequest{ctx: ctx, appID: normalizeAppID(appID), priority: priority, preempt: preempt}
	if endpointKey != "" {
		r.bucket = s.endpointBucketLocked(endpointKey)
	}
	var callback func()
	if !s.tryGrantLocked(r) {
		// FIFO among equal priorities. Skip blocked Apps or endpoints when
		// granting, so unrelated work can still use available slots.
		r.granted = make(chan struct{})
		i := sort.Search(len(s.waiters), func(i int) bool { return s.waiters[i].priority > priority })
		s.waiters = slices.Insert(s.waiters, i, r)
		callback = s.takePreemptionLocked(r)
	}
	s.mu.Unlock()

	if callback != nil {
		callback()
	}
	if r.granted != nil {
		select {
		case <-r.granted:
		case <-ctx.Done():
			s.mu.Lock()
			if i := slices.Index(s.waiters, r); i >= 0 {
				s.waiters = slices.Delete(s.waiters, i, i+1)
				s.dispatchAndUnlock()
				return nil, AcquireResult{}, fmt.Errorf("scheduler acquire: %w", ctx.Err())
			}
			// A grant won the race with cancellation. Release it below.
			s.mu.Unlock()
		}
	}

	release := sync.OnceFunc(func() {
		s.mu.Lock()
		if r.bucket != nil {
			i := slices.Index(r.bucket.holders, r)
			r.bucket.holders = slices.Delete(r.bucket.holders, i, i+1)
		}
		s.globalUsed--
		s.perApp[r.appID]--
		if s.perApp[r.appID] == 0 {
			delete(s.perApp, r.appID)
		}
		s.dispatchAndUnlock()
	})
	if err := ctx.Err(); err != nil {
		release()
		return nil, AcquireResult{}, fmt.Errorf("scheduler acquire: %w", err)
	}
	waited := time.Since(started)
	return release, AcquireResult{
		Waited:    waited,
		Starved:   s.starvationThreshold > 0 && waited >= s.starvationThreshold,
		Occupancy: s.occupancySnapshot(r.appID),
	}, nil
}
