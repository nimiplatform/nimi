package cognitionmemory

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/oklog/ulid/v2"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type CapabilityProvider func(context.Context, Binding) (memoryv1.CapabilitySnapshot, memoryv1.EmbeddingPort, error)

type Facade struct {
	store                *Store
	owner                OwnerPort
	bridge               *Bridge
	authorize            DrainAuthorizer
	capabilities         CapabilityProvider
	embeddingMu          sync.Mutex // protects only the bank gate map
	embeddingBanks       map[string]*embeddingBankGate
	pointerThrottleMu    sync.Mutex
	pointerThrottleCache map[sessionPointerThrottleKey]sessionPointerThrottleState
}

type RecallIntent struct {
	// NoModelWork admits only local indexes for a latency-bounded optional
	// phase. Cognition still selects and binds its pipeline before execution.
	NoModelWork       bool
	IncludeRecentLife bool
	LocalAgentRef     string
	OperationID       string
	Query             string
	Limit             int
	ScopeTags         []string
	FilterSlotKeys    bool
	AllowedSlotKeys   []string
}

type InspectIntent struct {
	LocalAgentRef string
	Limit         int
	PageToken     string
}

type RecallOutcome struct {
	Outcome     memoryv1.Outcome
	OperationID string
	Hits        []memoryv1.Memory
	ReadSet     MemoryReadSet
}

type MemoryReadSet struct {
	BindingRef   string   `json:"bindingRef"`
	BankRef      string   `json:"bankRef"`
	LifecycleRef string   `json:"lifecycleRef"`
	Refs         []string `json:"refs"`
}

func (f *Facade) QualifyReadSet(ctx context.Context, localAgentRef string, read MemoryReadSet) (map[string]bool, error) {
	if len(read.Refs) == 0 {
		return map[string]bool{}, nil
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return nil, err
	}
	if !binding.Enabled || binding.AdoptionRequired || binding.BindingRef != read.BindingRef || binding.BankRef != read.BankRef || binding.LifecycleRef != read.LifecycleRef {
		return map[string]bool{}, nil
	}
	if err := f.authorize(ctx, binding); err != nil {
		return nil, err
	}
	return f.owner.QualifyMemoryRefs(ctx, read.BindingRef, read.BankRef, read.LifecycleRef, read.Refs)
}

type Projection struct {
	Outcome          memoryv1.Outcome
	Enabled          bool
	AdoptionRequired bool
	LifecycleRef     string
	Items            []memoryv1.Memory
	CurrentCount     int
	SupersededCount  int
	ForgottenCount   int
	NextPageToken    string
}

// InspectBinding verifies the exact Runtime-owned Agent-to-Memory owner
// binding without enumerating canonical Memory rows.
func (f *Facade) InspectBinding(ctx context.Context, localAgentRef string) (Projection, error) {
	if f == nil || f.store == nil || f.owner == nil || f.authorize == nil || !validRef(localAgentRef) {
		return Projection{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("inspect cognition memory binding: invalid input")
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return Projection{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if err := f.authorize(ctx, binding); err != nil {
		return Projection{Outcome: memoryv1.OutcomeInvalid}, err
	}
	projection := Projection{
		Enabled:          binding.Enabled,
		AdoptionRequired: binding.AdoptionRequired,
		LifecycleRef:     binding.LifecycleRef,
	}
	if binding.BankRef == "" {
		projection.Outcome = memoryv1.OutcomeUnconfigured
		return projection, nil
	}
	status, err := f.owner.InspectStatusSummary(ctx, binding.BindingRef, binding.BankRef)
	if err != nil {
		return Projection{Outcome: memoryv1.OutcomeUnavailable, Enabled: binding.Enabled, AdoptionRequired: binding.AdoptionRequired}, err
	}
	projection.CurrentCount = status.Current
	projection.SupersededCount = status.Superseded
	projection.ForgottenCount = status.Forgotten
	if !binding.Enabled || binding.AdoptionRequired {
		projection.Outcome = memoryv1.OutcomeUnconfigured
	} else {
		projection.Outcome = memoryv1.OutcomeReady
	}
	return projection, nil
}

type MutationOutcome struct {
	Outcome            memoryv1.Outcome
	AffectedMemoryRefs []string
	Projection         Projection
}

func NewFacade(store *Store, owner OwnerPort, bridge *Bridge, authorize DrainAuthorizer, capabilities CapabilityProvider) *Facade {
	return &Facade{store: store, owner: owner, bridge: bridge, authorize: authorize, capabilities: capabilities}
}

func (f *Facade) lockAgent(localAgentRef string) func() {
	if f == nil || f.bridge == nil {
		return func() {}
	}
	return f.bridge.lockAgent(localAgentRef)
}

func (f *Facade) ProcessRemember(ctx context.Context, localAgentRef, operationID string) (memoryv1.DecisionResult, error) {
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	return f.processRememberLocked(ctx, localAgentRef, operationID)
}

func (f *Facade) processRememberLocked(ctx context.Context, localAgentRef, operationID string) (memoryv1.DecisionResult, error) {
	if f == nil || f.store == nil || f.owner == nil || f.authorize == nil || !validRef(localAgentRef) || !validRef(operationID) {
		return memoryv1.DecisionResult{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("process cognition memory Remember: invalid input")
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return memoryv1.DecisionResult{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if !binding.Enabled || binding.AdoptionRequired {
		return memoryv1.DecisionResult{Outcome: memoryv1.OutcomeNoEffect}, ErrMemoryDisabled
	}
	if err := f.authorize(ctx, binding); err != nil {
		return memoryv1.DecisionResult{Outcome: memoryv1.OutcomeInvalid}, err
	}
	return f.owner.ExecuteRemember(ctx, operationID)
}

// @nimi-authority: rule.nimi.runtime.memory-world.r021
func (f *Facade) Recall(ctx context.Context, intent RecallIntent) (RecallOutcome, error) {
	if f == nil || f.store == nil || f.owner == nil || f.authorize == nil || f.capabilities == nil || !validRef(intent.LocalAgentRef) || intent.Query == "" {
		return RecallOutcome{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("recall cognition memory: invalid intent")
	}
	binding, err := f.store.BindingForAgent(ctx, intent.LocalAgentRef)
	if err != nil {
		return RecallOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if !binding.Enabled || binding.AdoptionRequired {
		return RecallOutcome{Outcome: memoryv1.OutcomeUnconfigured}, nil
	}
	if err := f.authorize(ctx, binding); err != nil {
		return RecallOutcome{Outcome: memoryv1.OutcomeInvalid}, err
	}
	// A new agent can be enabled before the bridge binds its first bank.
	if binding.BankRef == "" && binding.LifecycleRef == "" {
		return RecallOutcome{Outcome: memoryv1.OutcomeUnconfigured}, nil
	}
	snapshot := memoryv1.CapabilitySnapshot{Available: []memoryv1.Capability{memoryv1.CapabilityFTSIndex}}
	var port memoryv1.EmbeddingPort
	if !intent.NoModelWork {
		snapshot, port, err = f.capabilities(ctx, binding)
		if err != nil {
			return RecallOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
	}
	operationID := intent.OperationID
	if operationID == "" {
		operationID = "cmrecall_" + ulid.Make().String()
	}
	limit := intent.Limit
	if limit <= 0 {
		limit = 8
	}
	recallCtx := ctx
	var allowedSlots map[string]struct{}
	if intent.FilterSlotKeys {
		allowedSlots = make(map[string]struct{}, len(intent.AllowedSlotKeys))
		cleaned := make([]string, 0, len(intent.AllowedSlotKeys))
		for _, raw := range intent.AllowedSlotKeys {
			key := strings.TrimSpace(raw)
			if key == "" {
				continue
			}
			if _, dup := allowedSlots[key]; dup {
				continue
			}
			allowedSlots[key] = struct{}{}
			cleaned = append(cleaned, key)
		}
		if len(cleaned) == 0 {
			return RecallOutcome{Outcome: memoryv1.OutcomeNoHits, OperationID: operationID}, nil
		}
		recallCtx = withRecallSlotKeyFilter(ctx, recallSlotKeyFilter{Enabled: true, AllowedSlotKeys: cleaned})
	}
	result, err := f.owner.Recall(recallCtx, &runtimev1.CognitionMemoryRecallRequest{
		ContractVersion:   memoryv1.ContractVersion,
		BankBinding:       &runtimev1.CognitionMemoryBankBindingRef{Value: binding.BindingRef},
		Bank:              &runtimev1.CognitionMemoryBankRef{Value: binding.BankRef},
		Operation:         &runtimev1.CognitionMemoryOperationRef{Value: operationID},
		Query:             intent.Query,
		IncludeRecentLife: intent.IncludeRecentLife,
		SubjectScope:      []*runtimev1.CognitionMemorySubjectRef{{Kind: "account_subject", Value: binding.AccountSubjectRef}},
		Limit:             uint32(limit),
		ScopeTags:         intent.ScopeTags,
		Capabilities:      ownerProtoCapabilitySnapshot(snapshot),
	}, port)
	outcome := ownerMemoryOutcome(result.GetOutcome())
	mapped := make([]memoryv1.Memory, 0, len(result.GetHits()))
	for _, hit := range result.GetHits() {
		item, mapErr := ownerMemoryFromProto(hit)
		if mapErr != nil {
			return RecallOutcome{Outcome: memoryv1.OutcomeFailed, OperationID: operationID}, mapErr
		}
		if intent.FilterSlotKeys {
			if _, ok := allowedSlots[strings.TrimSpace(item.SlotKey)]; !ok {
				continue
			}
		}
		mapped = append(mapped, item)
	}
	if intent.FilterSlotKeys && outcome == memoryv1.OutcomeReady && len(mapped) == 0 {
		outcome = memoryv1.OutcomeNoHits
	}
	read := MemoryReadSet{BindingRef: binding.BindingRef, BankRef: binding.BankRef, LifecycleRef: binding.LifecycleRef}
	for _, hit := range mapped {
		read.Refs = append(read.Refs, hit.MemoryRef)
	}
	return RecallOutcome{Outcome: outcome, OperationID: operationID, Hits: mapped, ReadSet: read}, err
}

// ResumeLifecycle restores required owner barriers without starting Remember
// backlog or optional model work. The Runtime lifecycle admission lock covers
// this phase and the minimum Ensure/Bind handoff.
func (f *Facade) ResumeLifecycle(ctx context.Context, localAgentRef string) error {
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	if err := f.resumeCutoffLocked(ctx, localAgentRef); err != nil {
		return err
	}
	_, _, err := f.resumeForget(ctx, localAgentRef)
	return err
}

// ResumePending finishes canonical Remember custody and ordinary cleanup.
// Callers run this outside the cross-Agent lifecycle admission lock.
// cleanupErr reports ordinary disposal debt; only err blocks derived work.
func (f *Facade) ResumePending(ctx context.Context, localAgentRef string) (cleanupErr, err error) {
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	// Ordinary cleanup debt is reported independently; it must not stop
	// canonical Remember processing or a new, unrelated index build.
	cleanupErr = errors.Join(f.store.DisposeAgentEmbeddingPayloads(ctx, localAgentRef, false), f.store.disposeSettledOutboxCopies(ctx, localAgentRef))
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return cleanupErr, err
	}
	if !binding.Enabled || binding.AdoptionRequired || binding.BankRef == "" {
		return cleanupErr, nil
	}
	if err := f.authorize(ctx, binding); err != nil {
		return cleanupErr, err
	}
	pending, err := f.owner.ListPendingEvents(ctx, binding.BindingRef, binding.BankRef)
	if err != nil {
		return cleanupErr, err
	}
	for _, event := range pending {
		if _, err := f.processRememberLocked(ctx, localAgentRef, event.OperationID); err != nil {
			return cleanupErr, err
		}
	}
	return cleanupErr, nil
}

// ResumeDerived is optional, tracked Runtime work. Only competing builds for
// this bank serialize; Forget/cutoff never wait on a model through this gate.
// @nimi-authority: rule.nimi.cognition.runtime-bridge.r022
func (f *Facade) ResumeDerived(ctx context.Context, localAgentRef string) error {
	if f == nil || f.store == nil || f.owner == nil || f.capabilities == nil || f.authorize == nil {
		return nil
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return err
	}
	if !binding.Enabled || binding.AdoptionRequired || binding.BankRef == "" {
		return nil
	}
	bankRef := binding.BankRef
	release, err := f.acquireEmbeddingBank(ctx, bankRef)
	if err != nil {
		return err
	}
	defer release()
	// A queued rebuild may outlive disable/delete or a binding rotation.
	// Re-read the owner after admission instead of reusing the pre-wait view.
	binding, err = f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return err
	}
	if !binding.Enabled || binding.AdoptionRequired {
		return nil
	}
	if binding.BankRef != bankRef {
		return ErrConflict
	}
	if err := f.authorize(ctx, binding); err != nil {
		return err
	}
	snapshot, port, err := f.capabilities(ctx, binding)
	if err != nil || port == nil {
		return err
	}
	cleanupErr := f.owner.ResumeEmbeddingDispositions(ctx, binding.BankRef, port)
	pending, err := f.owner.PendingEmbeddingRebuilds(ctx, binding.BankRef)
	if err != nil {
		return err
	}
	for _, interrupted := range pending {
		outcome, rebuildErr := f.owner.RebuildEmbedding(ctx, interrupted.OperationID, binding.BankRef, interrupted.Snapshot, port)
		if rebuildErr != nil {
			if interrupted.Stale && outcome == memoryv1.OutcomeConflict && memoryv1.IsOutcome(rebuildErr, memoryv1.OutcomeConflict) {
				continue
			}
			return rebuildErr
		}
	}
	needsRebuild, err := f.owner.NeedsEmbeddingRebuild(ctx, binding.BankRef, snapshot)
	if err != nil || !needsRebuild {
		return errors.Join(cleanupErr, err)
	}
	_, err = f.owner.RebuildEmbedding(ctx, "cmindex_"+ulid.Make().String(), binding.BankRef, snapshot, port)
	return errors.Join(cleanupErr, err)
}

func (f *Facade) Inspect(ctx context.Context, intent InspectIntent) (Projection, error) {
	if f == nil || f.store == nil || f.owner == nil || f.authorize == nil || !validRef(intent.LocalAgentRef) {
		return Projection{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("inspect cognition memory: invalid input")
	}
	binding, err := f.store.BindingForAgent(ctx, intent.LocalAgentRef)
	if err != nil {
		return Projection{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if err := f.authorize(ctx, binding); err != nil {
		return Projection{Outcome: memoryv1.OutcomeInvalid}, err
	}
	projection := Projection{Enabled: binding.Enabled, AdoptionRequired: binding.AdoptionRequired}
	if binding.BankRef == "" {
		projection.Outcome = memoryv1.OutcomeUnconfigured
		return projection, nil
	}
	statusResponse, err := f.owner.InspectStatusSummary(ctx, binding.BindingRef, binding.BankRef)
	if err != nil {
		return Projection{Outcome: memoryv1.OutcomeUnavailable, Enabled: binding.Enabled, AdoptionRequired: binding.AdoptionRequired}, err
	}
	limit := intent.Limit
	if limit <= 0 {
		limit = 100
	}
	inspectResponse, err := f.owner.Inspect(ctx, &runtimev1.CognitionMemoryInspectRequest{
		ContractVersion: memoryv1.ContractVersion,
		BankBinding:     &runtimev1.CognitionMemoryBankBindingRef{Value: binding.BindingRef},
		Bank:            &runtimev1.CognitionMemoryBankRef{Value: binding.BankRef},
		Operation:       &runtimev1.CognitionMemoryOperationRef{Value: "cminspect_" + ulid.Make().String()},
		Limit:           uint32(limit),
		PageToken:       intent.PageToken,
	})
	if err != nil {
		return Projection{Outcome: memoryv1.OutcomeUnavailable, Enabled: binding.Enabled, AdoptionRequired: binding.AdoptionRequired}, err
	}
	checkSession := f.bridge.getSessionRestrictionChecker()
	for _, hit := range inspectResponse.GetMemories() {
		item, mapErr := ownerMemoryFromProto(hit)
		if mapErr != nil {
			return Projection{Outcome: memoryv1.OutcomeFailed, Enabled: binding.Enabled, AdoptionRequired: binding.AdoptionRequired}, mapErr
		}
		// A stored topic can predate the session's current restriction. Keep
		// the link inspectable and forgettable even when the topic is private.
		if item.ScopeTag == memoryv1.ScopeTagSessionPointer && item.Content != "" && !canInspectSessionTopic(ctx, checkSession, intent.LocalAgentRef, sessionSource(item.Sources)) {
			item.Content = ""
		}
		projection.Items = append(projection.Items, item)
	}
	projection.CurrentCount = statusResponse.Current
	projection.SupersededCount = statusResponse.Superseded
	projection.ForgottenCount = statusResponse.Forgotten
	projection.NextPageToken = inspectResponse.GetNextPageToken()
	if !binding.Enabled || binding.AdoptionRequired {
		projection.Outcome = memoryv1.OutcomeUnconfigured
	} else {
		projection.Outcome = memoryv1.OutcomeReady
	}
	return projection, nil
}

func sessionSource(sources []memoryv1.TypedRef) string {
	for _, source := range sources {
		if source.Kind == "session" {
			return source.Value
		}
	}
	return ""
}

func canInspectSessionTopic(ctx context.Context, check SessionRestrictionChecker, agent, session string) bool {
	if check == nil || session == "" {
		return false
	}
	restricted, err := check(ctx, agent, session)
	return err == nil && !restricted
}

var ErrMemoryCorrectionDenied = errors.New("memory correction target is not accessible")

func (f *Facade) Correct(ctx context.Context, localAgentRef, memoryRef, correctedContent string, admission sync.Locker) (MutationOutcome, error) {
	if f == nil || f.bridge == nil || !validRef(memoryRef) || strings.TrimSpace(correctedContent) == "" {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("correct cognition memory: invalid intent")
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if !binding.Enabled || binding.AdoptionRequired {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnconfigured}, ErrMemoryDisabled
	}
	if err := f.authorize(ctx, binding); err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, err
	}
	// Check the original session before a correction can enter durable custody.
	target, err := f.owner.QualifyCorrectionTarget(ctx, binding.BindingRef, binding.BankRef, binding.LifecycleRef, memoryRef)
	if errors.Is(err, sql.ErrNoRows) {
		return MutationOutcome{}, ErrMemoryCorrectionDenied
	}
	if err != nil {
		return MutationOutcome{}, err
	}
	if target.ScopeTag == memoryv1.ScopeTagSessionPointer && (!target.HasContent ||
		!canInspectSessionTopic(ctx, f.bridge.getSessionRestrictionChecker(), localAgentRef, target.SessionRef)) {
		return MutationOutcome{}, ErrMemoryCorrectionDenied
	}
	eventRef := "cmevt_" + ulid.Make().String()
	operationID := "cmop_" + ulid.Make().String()
	envelope := &runtimev1.CognitionMemoryCommittedEventEnvelope{
		Event: &runtimev1.CognitionMemoryEventRef{Value: eventRef}, Operation: &runtimev1.CognitionMemoryOperationRef{Value: operationID},
		Subjects:    []*runtimev1.CognitionMemorySubjectRef{{Kind: "account_subject", Value: binding.AccountSubjectRef}},
		Sources:     []*runtimev1.CognitionMemorySourceRef{{Kind: "agent_center_correction", Value: operationID}},
		CommittedAt: timestamppb.New(time.Now().UTC()),
		Fact:        &runtimev1.CognitionMemoryCommittedEventEnvelope_CorrectionCommitted{CorrectionCommitted: &runtimev1.CognitionMemoryCorrectionCommitted{TargetMemory: &runtimev1.CognitionMemoryRef{Value: memoryRef}, CorrectedContent: strings.TrimSpace(correctedContent)}},
	}
	if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		_, err := f.store.EnqueueCommittedEventTx(tx, localAgentRef, envelope)
		return err
	}); err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	var decision memoryv1.DecisionResult
	for {
		if admission != nil {
			admission.Lock()
		}
		drained, err := f.bridge.DrainOne(ctx, localAgentRef)
		if admission != nil {
			admission.Unlock()
		}
		if err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, fmt.Errorf("correct cognition memory: custody transfer failed: %w", err)
		}
		if !drained.Drained {
			// A concurrent Runtime worker may already have transferred this exact
			// operation. ExecuteRemember is idempotent over owner custody/results.
			decision, err = f.ProcessRemember(ctx, localAgentRef, operationID)
			if err != nil && (!decision.Outcome.TerminalRemember() || decision.OperationID != operationID) {
				return MutationOutcome{Outcome: decision.Outcome}, err
			}
			break
		}
		if drained.Outcome == memoryv1.OutcomeNoEffect || drained.Outcome == memoryv1.OutcomeRejected {
			if drained.OperationID == operationID {
				decision = memoryv1.DecisionResult{Outcome: drained.Outcome, OperationID: operationID}
				break
			}
			continue
		}
		decision, err = f.ProcessRemember(ctx, localAgentRef, drained.OperationID)
		if err != nil && (!decision.Outcome.TerminalRemember() || decision.OperationID != drained.OperationID) {
			return MutationOutcome{Outcome: decision.Outcome}, err
		}
		if drained.OperationID == operationID {
			break
		}
	}
	cleanupErr, pendingErr := f.ResumePending(ctx, localAgentRef)
	if err := errors.Join(cleanupErr, pendingErr); err != nil && !decision.Outcome.TerminalRemember() {
		return MutationOutcome{Outcome: decision.Outcome, AffectedMemoryRefs: decision.AffectedMemoryRefs}, err
	}
	projection, inspectErr := f.Inspect(ctx, InspectIntent{LocalAgentRef: localAgentRef, Limit: 100})
	if inspectErr != nil && decision.Outcome.TerminalRemember() {
		projection = Projection{Outcome: memoryv1.OutcomeUnavailable, Enabled: binding.Enabled, AdoptionRequired: binding.AdoptionRequired}
		inspectErr = nil
	}
	return MutationOutcome{Outcome: decision.Outcome, AffectedMemoryRefs: decision.AffectedMemoryRefs, Projection: projection}, inspectErr
}

func (f *Facade) Forget(ctx context.Context, localAgentRef string, memoryRefs []string, confirmed bool) (MutationOutcome, error) {
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	return f.forgetLocked(ctx, localAgentRef, memoryRefs, confirmed)
}

func (f *Facade) forgetLocked(ctx context.Context, localAgentRef string, memoryRefs []string, confirmed bool) (MutationOutcome, error) {
	if !confirmed || len(memoryRefs) == 0 {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("forget cognition memory: exact confirmed targets are required")
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if err := f.authorize(ctx, binding); err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, err
	}
	operation := "cmforget_" + ulid.Make().String()
	err = f.prepareForget(ctx, binding, memoryRefs, operation)
	if errors.Is(err, ErrConflict) {
		if _, _, resumeErr := f.resumeForget(ctx, localAgentRef); resumeErr != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, resumeErr
		}
		err = f.prepareForget(ctx, binding, memoryRefs, operation)
	}
	if err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	mutation, _, err := f.resumeForget(ctx, localAgentRef)
	if err != nil {
		return mutation, err
	}
	affected := mutation.AffectedMemoryRefs
	projection, inspectErr := f.Inspect(ctx, InspectIntent{LocalAgentRef: localAgentRef, Limit: 100})
	return MutationOutcome{Outcome: mutation.Outcome, AffectedMemoryRefs: affected, Projection: projection}, inspectErr
}

func (f *Facade) SetEnabled(ctx context.Context, localAgentRef string, enabled bool) (MutationOutcome, error) {
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if err := f.authorize(ctx, binding); err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, err
	}
	if enabled {
		if _, found, pendingErr := f.pendingCutoff(ctx, localAgentRef); pendingErr != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, pendingErr
		} else if found {
			return MutationOutcome{Outcome: memoryv1.OutcomeConflict}, ErrConflict
		}
		if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error { return f.store.SetEnabledTx(tx, localAgentRef, true) }); err != nil {
			if errors.Is(err, ErrConflict) {
				return MutationOutcome{Outcome: memoryv1.OutcomeConflict}, err
			}
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
		projection, err := f.Inspect(ctx, InspectIntent{LocalAgentRef: localAgentRef, Limit: 100})
		return MutationOutcome{Outcome: memoryv1.OutcomeCommitted, Projection: projection}, err
	}
	return f.applyCutoff(ctx, localAgentRef, false)
}

func (f *Facade) DeleteAll(ctx context.Context, localAgentRef string, confirmed bool) (MutationOutcome, error) {
	if !confirmed {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, fmt.Errorf("delete all cognition memory: confirmation is required")
	}
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if err := f.authorize(ctx, binding); err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeInvalid}, err
	}
	return f.applyCutoff(ctx, localAgentRef, true)
}

// ResumeCutoff completes only a previously persisted cutoff saga. It creates
// no new lifecycle operation and is safe to call during startup replay.
func (f *Facade) ResumeCutoff(ctx context.Context, localAgentRef string) error {
	if f == nil || f.store == nil || f.owner == nil || f.authorize == nil || !validRef(localAgentRef) {
		return fmt.Errorf("resume cognition memory cutoff: invalid input")
	}
	unlock := f.lockAgent(localAgentRef)
	defer unlock()
	return f.resumeCutoffLocked(ctx, localAgentRef)
}

func (f *Facade) resumeCutoffLocked(ctx context.Context, localAgentRef string) error {
	if f == nil || f.store == nil || f.owner == nil || f.authorize == nil || !validRef(localAgentRef) {
		return fmt.Errorf("resume cognition memory cutoff: invalid input")
	}
	row, found, err := f.pendingCutoff(ctx, localAgentRef)
	if err != nil || !found {
		return err
	}
	binding, err := f.store.BindingForAgent(ctx, localAgentRef)
	if err != nil {
		return err
	}
	if err := f.authorize(ctx, binding); err != nil {
		return err
	}
	_, err = f.applyCutoff(ctx, localAgentRef, row.DeleteAll)
	return err
}

type cutoffRow struct {
	OperationID, LocalAgentRef, OldBindingRef, ReplacementBindingRef, BankRef, OldLifecycleRef, NewLifecycleRef, Phase string
	DeleteAll, PreviousEnabled, DesiredEnabled                                                                         bool
}

func (f *Facade) applyCutoff(ctx context.Context, localAgentRef string, deleteAll bool) (MutationOutcome, error) {
	row, found, err := f.pendingCutoff(ctx, localAgentRef)
	if err != nil {
		return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
	}
	if found && row.DeleteAll != deleteAll {
		return MutationOutcome{Outcome: memoryv1.OutcomeConflict}, ErrConflict
	}
	if !found {
		binding, err := f.store.BindingForAgent(ctx, localAgentRef)
		if err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
		// The fence temporarily disables the bank. Only a new operation captures
		// the setting to restore; a retry uses the setting in the durable row.
		desiredEnabled := deleteAll && binding.Enabled
		if binding.BankRef == "" || binding.LifecycleRef == "" {
			row = cutoffRow{OperationID: "cmcut_" + ulid.Make().String(), LocalAgentRef: localAgentRef, OldBindingRef: binding.BindingRef, ReplacementBindingRef: "cmb_" + ulid.Make().String(), NewLifecycleRef: "cmop_" + ulid.Make().String(), Phase: "cognition_committed", DeleteAll: deleteAll, PreviousEnabled: binding.Enabled, DesiredEnabled: desiredEnabled}
			now := time.Now().UTC().Format(time.RFC3339Nano)
			if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error {
				updated, err := tx.Exec(`UPDATE runtime_cognition_memory_agent SET enabled = 0, updated_at = ? WHERE local_agent_ref = ? AND current_binding_ref = ?`, now, localAgentRef, binding.BindingRef)
				if err != nil {
					return err
				}
				if count, rowsErr := updated.RowsAffected(); rowsErr != nil || count != 1 {
					return ErrConflict
				}
				if err := insertCutoffTx(tx, row, now); err != nil {
					return err
				}
				if err := f.store.RotateUnboundCutoffTx(tx, localAgentRef, row.OldBindingRef, row.ReplacementBindingRef, row.NewLifecycleRef, row.DesiredEnabled); err != nil {
					return err
				}
				_, err = tx.Exec(`UPDATE runtime_cognition_memory_cutoff SET phase = 'completed', updated_at = ? WHERE operation_id = ?`, now, row.OperationID)
				return err
			}); err != nil {
				if errors.Is(err, ErrConflict) {
					return MutationOutcome{Outcome: memoryv1.OutcomeConflict}, err
				}
				return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
			}
			row.Phase = "completed"
		} else {
			row = cutoffRow{OperationID: "cmcut_" + ulid.Make().String(), LocalAgentRef: localAgentRef, OldBindingRef: binding.BindingRef, ReplacementBindingRef: "cmb_" + ulid.Make().String(), BankRef: binding.BankRef, OldLifecycleRef: binding.LifecycleRef, NewLifecycleRef: "cmcutref_" + ulid.Make().String(), Phase: "prepared", DeleteAll: deleteAll, PreviousEnabled: binding.Enabled, DesiredEnabled: desiredEnabled}
			now := time.Now().UTC().Format(time.RFC3339Nano)
			if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error {
				updated, err := tx.Exec(`UPDATE runtime_cognition_memory_agent SET enabled = 0, updated_at = ? WHERE local_agent_ref = ? AND current_binding_ref = ?`, now, localAgentRef, binding.BindingRef)
				if err != nil {
					return err
				}
				if count, rowsErr := updated.RowsAffected(); rowsErr != nil || count != 1 {
					return ErrConflict
				}
				return insertCutoffTx(tx, row, now)
			}); err != nil {
				if errors.Is(err, ErrConflict) {
					return MutationOutcome{Outcome: memoryv1.OutcomeConflict}, err
				}
				return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
			}
		}
	}
	if row.Phase == "prepared" {
		result, err := f.owner.ApplyCutoff(ctx, &runtimev1.CognitionMemoryApplyCutoffRequest{
			ContractVersion:        memoryv1.ContractVersion,
			BankBinding:            &runtimev1.CognitionMemoryBankBindingRef{Value: row.OldBindingRef},
			Bank:                   &runtimev1.CognitionMemoryBankRef{Value: row.BankRef},
			Operation:              &runtimev1.CognitionMemoryOperationRef{Value: row.OperationID},
			Cutoff:                 &runtimev1.CognitionMemoryLifecycleCutoffRef{Value: row.NewLifecycleRef},
			DeleteAll:              row.DeleteAll,
			ReplacementBankBinding: &runtimev1.CognitionMemoryBankBindingRef{Value: row.ReplacementBindingRef},
		})
		outcome := ownerMemoryOutcome(result.GetOutcome())
		if err != nil || outcome != memoryv1.OutcomeCommitted || result.GetCutoff().GetValue() != row.NewLifecycleRef || result.GetReplacementBankBinding().GetValue() != row.ReplacementBindingRef {
			if err == nil {
				err = fmt.Errorf("apply Cognition Memory cutoff: invalid owner response")
			}
			if outcome == memoryv1.OutcomeCommitted {
				outcome = memoryv1.OutcomeUnavailable
			}
			return MutationOutcome{Outcome: outcome}, err
		}
		if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.Exec(`UPDATE runtime_cognition_memory_cutoff SET phase = 'cognition_committed', updated_at = ? WHERE operation_id = ?`, time.Now().UTC().Format(time.RFC3339Nano), row.OperationID)
			return err
		}); err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
		row.Phase = "cognition_committed"
	}
	if row.Phase == "cognition_committed" {
		// The old stream is already fenced. Retire only its pending copies
		// before mirroring those settled handoff facts into owner backups.
		if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.Exec(`UPDATE runtime_cognition_memory_outbox SET state = 'cutoff_non_effecting', outcome = 'no_effect', payload = NULL WHERE binding_ref = ? AND state = 'pending'`, row.OldBindingRef)
			return err
		}); err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
		if err := f.store.disposeSettledOutboxCopies(ctx, localAgentRef); err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
		if err := f.store.DisposeAgentEmbeddingPayloads(ctx, localAgentRef, true); err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
		if row.BankRef != "" {
			if err := f.owner.ResumeEmbeddingDispositions(ctx, row.BankRef, f.store.EmbeddingDispositionPort(localAgentRef)); err != nil {
				return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
			}
		}
		if err := f.store.backend.WriteTx(ctx, func(tx *sql.Tx) error {
			if row.BankRef == "" {
				if err := f.store.RotateUnboundCutoffTx(tx, localAgentRef, row.OldBindingRef, row.ReplacementBindingRef, row.NewLifecycleRef, row.DesiredEnabled); err != nil {
					return err
				}
			} else {
				if err := f.store.RotateCutoffTx(tx, localAgentRef, row.OldBindingRef, row.ReplacementBindingRef, row.OperationID, row.BankRef, row.NewLifecycleRef, row.DesiredEnabled, row.DeleteAll); err != nil {
					return err
				}
			}
			_, err := tx.Exec(`UPDATE runtime_cognition_memory_cutoff SET phase = 'completed', updated_at = ? WHERE operation_id = ?`, time.Now().UTC().Format(time.RFC3339Nano), row.OperationID)
			return err
		}); err != nil {
			return MutationOutcome{Outcome: memoryv1.OutcomeUnavailable}, err
		}
	}
	projection, err := f.Inspect(ctx, InspectIntent{LocalAgentRef: localAgentRef, Limit: 100})
	return MutationOutcome{Outcome: memoryv1.OutcomeCommitted, Projection: projection}, err
}

func insertCutoffTx(tx *sql.Tx, row cutoffRow, now string) error {
	result, err := tx.Exec(`INSERT INTO runtime_cognition_memory_cutoff(operation_id, local_agent_ref, old_binding_ref, replacement_binding_ref, bank_ref, old_lifecycle_ref, new_lifecycle_ref, delete_all, previous_enabled, desired_enabled, phase, created_at, updated_at)
		SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
		WHERE NOT EXISTS (SELECT 1 FROM runtime_cognition_memory_cutoff WHERE local_agent_ref = ? AND phase <> 'completed')`, row.OperationID, row.LocalAgentRef, row.OldBindingRef, row.ReplacementBindingRef, row.BankRef, row.OldLifecycleRef, row.NewLifecycleRef, boolInt(row.DeleteAll), boolInt(row.PreviousEnabled), boolInt(row.DesiredEnabled), row.Phase, now, now, row.LocalAgentRef)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil || count != 1 {
		return ErrConflict
	}
	return nil
}

func (f *Facade) pendingCutoff(ctx context.Context, localAgentRef string) (cutoffRow, bool, error) {
	var row cutoffRow
	var deleteAll, previousEnabled, desiredEnabled int
	err := f.store.backend.DB().QueryRowContext(ctx, `SELECT operation_id, local_agent_ref, old_binding_ref, replacement_binding_ref, bank_ref, old_lifecycle_ref, new_lifecycle_ref, delete_all, previous_enabled, desired_enabled, phase FROM runtime_cognition_memory_cutoff WHERE local_agent_ref = ? AND phase <> 'completed' ORDER BY created_at LIMIT 1`, localAgentRef).Scan(&row.OperationID, &row.LocalAgentRef, &row.OldBindingRef, &row.ReplacementBindingRef, &row.BankRef, &row.OldLifecycleRef, &row.NewLifecycleRef, &deleteAll, &previousEnabled, &desiredEnabled, &row.Phase)
	if errors.Is(err, sql.ErrNoRows) {
		return cutoffRow{}, false, nil
	}
	if err != nil {
		return cutoffRow{}, false, err
	}
	row.DeleteAll, row.PreviousEnabled, row.DesiredEnabled = deleteAll == 1, previousEnabled == 1, desiredEnabled == 1
	return row, true, nil
}
