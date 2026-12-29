// Package agentsession implements the Runtime Brain Multi-Session, Brain-Body
// symbiosis, and deterministic alarm / directed trigger delegation owner.
// @nimi-authority: rule.nimi.platform.core-protocol.agent-session-operations
// @nimi-authority: rule.nimi.runtime.agent-participation.multi-session-router
// @nimi-authority: rule.nimi.runtime.agent-participation.body-step-symbiosis
package agentsession

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

const (
	DomainAgentLocal         = "agent.local"
	DomainAgentSessionManage = "agent.session.manage"
	DomainAgentCompanion     = "agent.companion"
	DomainAgentBodyPC        = "agent.body.pc"
	DomainAgentBodyApp       = "agent.body.app"

	CorePCNamespacePrefix = "os.pc."
	DefaultPCNamespace    = "os.pc.workspace"
	DefaultHeartbeatMs    = 10_000
	LeaseTTL              = 35 * time.Second

	MaxHandoffBriefRunes = 4000
)

var (
	ErrNamedRecipientUnavailable = errors.New("named handoff recipient unavailable")
)

type AgentHandleResolver func(ctx context.Context, decision accountservice.LocalAppCallerDecision, agentHandle string, currentHandleOnly bool) (string, error)

type MemoryQualifier func(context.Context, string, cognitionmemory.MemoryReadSet) (map[string]bool, error)

type Options struct {
	WorkArtifacts          runtimeartifact.Store
	QualifyMemory          MemoryQualifier
	BodyNamespaceOwner     func(context.Context, string) (string, error)
	PCWorkReceivers        PCWorkReceivers
	PartnerChatReceivers   PartnerChatReceivers
	PCWorkOwner            func(context.Context) (string, bool)
	Logger                 *slog.Logger
	Now                    func() time.Time
	Store                  *Store
	DBPath                 string
	RequirePersistentDB    bool
	LedgerSecret           []byte
	Scheduler              *scheduler.Scheduler
	EndpointResolver       func(agentBinding string) string
	AgentHandleResolver    AgentHandleResolver
	MintAgentBinding       func(accountservice.LocalAppCallerDecision, string) string
	BodyStepExecutor       BodyStepExecutor
	ReadSetQualifier       ReadSetQualifier
	MilestoneHook          MilestoneHook
	MemoryCleanupHook      MemoryCleanupHook
	BrainTurnExecutor      BrainTurnExecutor
	AgentTerminatedChecker func(accountID, agentBinding string) bool
}

type carrierLease struct {
	AccountID           string
	DeviceID            string
	CapabilityNamespace string
	LeaseEpoch          int64
	CarrierAppID        string
	CarrierSubject      string
	InstanceID          string
	CapabilitiesJSON    string
	LastHeartbeatAt     time.Time
	Active              bool
}

type outboxSubscriber struct {
	leaseEpoch int64
	wakeup     chan struct{}
	closed     chan struct{}
	closeOnce  sync.Once
}

func (sub *outboxSubscriber) close() {
	sub.closeOnce.Do(func() {
		close(sub.closed)
	})
}

type watchedSession struct {
	row    *sessionRow
	online bool
}

type overviewSubscriber struct {
	ctx             context.Context
	includeArchived bool
	personalOnly    bool
	personalRefs    map[string]watchedSession
	attention       []*runtimev1.PendingAttentionRecord
	overflow        chan struct{}
	accountID       string
	decision        accountservice.LocalAppCallerDecision
	agentRef        string
	seq             uint64
	ch              chan *runtimev1.SessionOverviewDelta
}

type brainEventSubscriber struct {
	catchUp chan struct{}
	events  chan brainEventNotice
}

type brainEventNotice struct {
	event *runtimev1.BrainSessionEventEnvelope
	// A live fragment belongs to the durable user event that started its turn.
	turnSeq int64
}

type Service struct {
	workArtifacts        runtimeartifact.Store
	qualifyMemory        MemoryQualifier
	stepCancels          map[uint64]context.CancelFunc
	stepSeq              uint64
	stepWG               sync.WaitGroup
	bodyNamespaceOwner   func(context.Context, string) (string, error)
	pcWorkReceivers      PCWorkReceivers
	partnerChatReceivers PartnerChatReceivers
	pcWorkOwner          func(context.Context) (string, bool)
	runtimev1.UnimplementedAgentSessionServiceServer

	logger              *slog.Logger
	now                 func() time.Time
	store               *Store
	ownsStore           bool
	tempDir             string
	ledgerSecret        []byte
	scheduler           *scheduler.Scheduler
	endpointResolver    func(agentBinding string) string
	agentHandleResolver AgentHandleResolver
	mintAgentBinding    func(accountservice.LocalAppCallerDecision, string) string

	bodyStepExecutor       BodyStepExecutor
	readSetQualifier       ReadSetQualifier
	milestoneMu            sync.Mutex
	milestoneHook          MilestoneHook
	memoryCleanupHook      MemoryCleanupHook
	brainTurnExecutor      BrainTurnExecutor
	agentTerminatedChecker func(accountID, agentBinding string) bool

	mu                         sync.Mutex
	closed                     bool
	outboxSubscribers          map[string]map[*outboxSubscriber]struct{}
	overviewSubscribers        map[*overviewSubscriber]struct{}
	brainEventSubscribers      map[string]map[*brainEventSubscriber]struct{}
	brainTurnCancels           map[string]brainTurnCancelEntry
	brainTurnsWg               sync.WaitGroup
	sessionStepLocks           map[string]*sessionLock
	recoveryLoopParent         context.Context
	recoveryLoopInterval       time.Duration
	recoveryLoopCancel         context.CancelFunc
	recoveryLoopDone           chan struct{}
	nextWorkUploadSweep        time.Time
	bgWakeup                   chan struct{}
	bgSweeps                   atomic.Int64
	reconcileTerminatedPending atomic.Bool
	overviewMu                 sync.Mutex
}

type brainTurnCancelEntry struct {
	turnRef   string
	requestID string
	cancel    context.CancelFunc
}

// Open initializes an AgentSessionService backed by a physically isolated
// WAL+FULL sessions.db store.
func Open(opts Options) (*Service, error) {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	store := opts.Store
	ownsStore := false
	tempDir := ""
	if store == nil {
		dbPath := strings.TrimSpace(opts.DBPath)
		if dbPath == "" {
			if opts.RequirePersistentDB {
				return nil, fmt.Errorf("sessions.db persistent DBPath is required")
			}
			dir, err := os.MkdirTemp("", "nimi-agentsession-*")
			if err != nil {
				return nil, fmt.Errorf("create temp dir for sessions.db: %w", err)
			}
			tempDir = dir
			dbPath = filepath.Join(dir, "sessions.db")
		}
		opened, err := OpenStore(dbPath)
		if err != nil {
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			return nil, err
		}
		store = opened
		ownsStore = true
		if opts.BrainTurnExecutor != nil && tempDir == "" {
			if err := store.recoverInterruptedInboxTurns(context.Background(), now().UTC()); err != nil {
				_ = store.Close()
				return nil, fmt.Errorf("recover interrupted inbox turns: %w", err)
			}
		}
	}

	secret := append([]byte(nil), opts.LedgerSecret...)
	if len(secret) == 0 {
		loaded, err := store.LoadOrCreateLedgerSecret(context.Background())
		if err != nil {
			if ownsStore {
				_ = store.Close()
			}
			if tempDir != "" {
				_ = os.RemoveAll(tempDir)
			}
			return nil, fmt.Errorf("load or persist continuity ledger secret: %w", err)
		}
		secret = loaded
	}

	return &Service{
		workArtifacts:          opts.WorkArtifacts,
		logger:                 opts.Logger,
		now:                    now,
		store:                  store,
		ownsStore:              ownsStore,
		tempDir:                tempDir,
		ledgerSecret:           secret,
		scheduler:              opts.Scheduler,
		endpointResolver:       opts.EndpointResolver,
		agentHandleResolver:    opts.AgentHandleResolver,
		mintAgentBinding:       opts.MintAgentBinding,
		bodyStepExecutor:       opts.BodyStepExecutor,
		readSetQualifier:       opts.ReadSetQualifier,
		qualifyMemory:          opts.QualifyMemory,
		milestoneHook:          opts.MilestoneHook,
		memoryCleanupHook:      opts.MemoryCleanupHook,
		brainTurnExecutor:      opts.BrainTurnExecutor,
		bodyNamespaceOwner:     opts.BodyNamespaceOwner,
		pcWorkReceivers:        opts.PCWorkReceivers,
		partnerChatReceivers:   opts.PartnerChatReceivers,
		pcWorkOwner:            opts.PCWorkOwner,
		agentTerminatedChecker: opts.AgentTerminatedChecker,
		outboxSubscribers:      make(map[string]map[*outboxSubscriber]struct{}),
		overviewSubscribers:    make(map[*overviewSubscriber]struct{}),
		brainEventSubscribers:  make(map[string]map[*brainEventSubscriber]struct{}),
		brainTurnCancels:       make(map[string]brainTurnCancelEntry),
		sessionStepLocks:       make(map[string]*sessionLock),
		bgWakeup:               make(chan struct{}, 1),
	}, nil
}

// New opens a Service with the provided options and panics if the isolated
// SQLite store cannot be initialized. Production callers should prefer Open.
func New(opts Options) *Service {
	svc, err := Open(opts)
	if err != nil {
		panic(fmt.Sprintf("agentsession.New: %v", err))
	}
	return svc
}

// Quiesce marks the service closed to new background brain turns, stops the
// alarm/recovery ticker, and waits for in-flight brain turns to finish.
func (s *Service) Quiesce() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.closed = true
	recoveryCancel := s.recoveryLoopCancel
	recoveryDone := s.recoveryLoopDone
	s.recoveryLoopCancel = nil
	for _, cancel := range s.stepCancels {
		cancel()
	}
	cancels := make([]context.CancelFunc, 0, len(s.brainTurnCancels))
	for ref, entry := range s.brainTurnCancels {
		cancels = append(cancels, entry.cancel)
		delete(s.brainTurnCancels, ref)
	}
	s.mu.Unlock()
	if recoveryCancel != nil {
		recoveryCancel()
	}
	for _, cancel := range cancels {
		cancel()
	}
	if recoveryDone != nil {
		<-recoveryDone
	}
	s.brainTurnsWg.Wait()
	s.stepWG.Wait()
}

// Close cancels active brain turns and closes any owned sessions.db store.
func (s *Service) Close() error {
	if s == nil {
		return nil
	}
	s.Quiesce()
	var err error
	if s.ownsStore && s.store != nil {
		err = s.store.Close()
	}
	if s.tempDir != "" {
		_ = os.RemoveAll(s.tempDir)
	}
	return err
}

func (s *Service) Store() *Store {
	return s.store
}

func (s *Service) SetBodyStepExecutor(fn BodyStepExecutor) {
	s.mu.Lock()
	s.bodyStepExecutor = fn
	s.mu.Unlock()
}

func (s *Service) SetReadSetQualifier(fn ReadSetQualifier) {
	s.mu.Lock()
	s.readSetQualifier = fn
	s.mu.Unlock()
}

func (s *Service) SetMilestoneHook(fn MilestoneHook) {
	s.mu.Lock()
	s.milestoneHook = fn
	s.mu.Unlock()
	s.notifyBackgroundWork()
}

func (s *Service) SetMemoryCleanupHook(fn MemoryCleanupHook) {
	s.mu.Lock()
	s.memoryCleanupHook = fn
	s.mu.Unlock()
	s.notifyBackgroundWork()
}

func (s *Service) SetBrainTurnExecutor(fn BrainTurnExecutor) {
	s.mu.Lock()
	s.brainTurnExecutor = fn
	s.mu.Unlock()
}

func (s *Service) SetEndpointResolver(fn func(agentBinding string) string) {
	s.mu.Lock()
	s.endpointResolver = fn
	s.mu.Unlock()
}

func (s *Service) SetAgentHandleResolver(fn AgentHandleResolver) {
	s.mu.Lock()
	s.agentHandleResolver = fn
	s.mu.Unlock()
}

func (s *Service) projectSessionReceiver(ctx context.Context, row *sessionRow, owner bool) (*runtimev1.PcWorkHandoffReceiver, bool) {
	receiver, err := s.installedPCWorkReceiver(ctx, row.AccountID, row.HandoffRecipientSubject)
	if err != nil || receiver.Projection.GetAppId() != row.HandoffRecipientAppID {
		return &runtimev1.PcWorkHandoffReceiver{
			AppId:             row.HandoffRecipientAppID,
			ActivitySourceRef: appactivity.AppSourceRef(row.AccountID, row.HandoffRecipientSubject),
		}, false
	}
	if owner {
		return receiver.Projection, true
	}
	return handoffReceiverForApp(receiver.Projection), true
}

// A batch lives for one account's list, baseline or update only. Device
// affinity belongs to each task, even when several share one registration.
type receiverKey struct{ subject, appID, namespace string }
type receiverState struct {
	projection *runtimev1.PcWorkHandoffReceiver
	device     string
}
type receiverBatch map[receiverKey]receiverState

func (s *Service) personalReceiver(ctx context.Context, row *sessionRow, batch receiverBatch) (*runtimev1.PcWorkHandoffReceiver, bool) {
	key := receiverKey{row.HandoffRecipientSubject, row.HandoffRecipientAppID, row.Record.OwnerBodyKind}
	state, ok := batch[key]
	if !ok {
		projection, verified := s.projectSessionReceiver(ctx, row, false)
		state.projection = projection
		if verified {
			device, online, err := s.store.FindActiveCarrierForSubject(ctx, row.AccountID, key.namespace, key.subject, s.now().UTC())
			if err == nil && online {
				state.device = device
			}
		}
		if batch != nil {
			batch[key] = state
		}
	}
	device := row.Record.DeviceId
	return state.projection, state.device != "" && (device == "" || device == "local-default" || device == state.device)
}

func (s *Service) projectSessionView(ctx context.Context, decision accountservice.LocalAppCallerDecision, row *sessionRow, reader readerVisibilityFilter, batch receiverBatch) *runtimev1.WorkSessionRecord {
	if !reader.PersonalOnly {
		return s.projectSessionForReader(ctx, reader, row)
	}
	return s.projectPersonalSession(ctx, decision, row, batch)
}

func (s *Service) projectPersonalSession(ctx context.Context, decision accountservice.LocalAppCallerDecision, row *sessionRow, batch receiverBatch) *runtimev1.WorkSessionRecord {
	rec := row.Record
	out := &runtimev1.WorkSessionRecord{
		WorkSessionRef: rec.WorkSessionRef,
		SessionKind:    rec.SessionKind,
		Title:          rec.Title,
		Status:         rec.Status,
		CreatedAt:      rec.CreatedAt,
		UpdatedAt:      rec.UpdatedAt,
		ArchivedAt:     rec.ArchivedAt,
	}
	if s.mintAgentBinding != nil {
		out.AgentBinding = s.mintAgentBinding(decision, rec.AgentBinding)
	}
	if rec.GetSessionKind() == "general_inbox" {
		out.HeadSeq = rec.HeadSeq
	}
	if row.HandoffRecipientSubject != "" {
		projection, online := s.personalReceiver(ctx, row, batch)
		out.HandoffReceiver = projection
		out.ReceiverOnline = proto.Bool(online)
	}
	return out
}

func (s *Service) projectSessionForReader(ctx context.Context, reader readerVisibilityFilter, row *sessionRow) *runtimev1.WorkSessionRecord {
	if row == nil || row.Record == nil {
		return nil
	}
	cloned := proto.Clone(row.Record).(*runtimev1.WorkSessionRecord)
	contentAllowed := reader.canReadContent(row)
	if row.HandoffRecipientSubject != "" {
		owner := false
		if s.pcWorkOwner != nil {
			ownerAccount, ok := s.pcWorkOwner(ctx)
			owner = ok && ownerAccount == row.AccountID
		}
		if contentAllowed || owner {
			cloned.HandoffReceiver, _ = s.projectSessionReceiver(ctx, row, owner)
		}
	}
	if !contentAllowed {
		cloned.Title = ""
		cloned.LatestReceiptJson = "{}"
		cloned.WorkspaceRoot = ""
	}
	return cloned
}

func (s *Service) canDeliverOutboxIntent(ctx context.Context, decision accountservice.LocalAppCallerDecision, item outboxIntentItem) bool {
	if item.Envelope == nil {
		return false
	}
	if !item.RecipientRequired && strings.TrimSpace(item.RecipientSubject) == "" {
		return true
	}
	targetSub := strings.TrimSpace(item.RecipientSubject)
	if targetSub == "" || strings.TrimSpace(decision.RegisteredAppSubject) != targetSub {
		return false
	}
	ok, err := s.verifyNamedRecipient(ctx, decision.AccountID, targetSub, item.RecipientAppID)
	return err == nil && ok
}

// EligibleOfflineRecallSlotKeys returns the Cognition session_pointer slot keys
// eligible for cross-session general Q&A recall under decision and agentBinding.
// Content-restricted named handoffs are excluded before matching, ranking, or quotas.
func (s *Service) EligibleOfflineRecallSlotKeys(ctx context.Context, in BrainTurnExecutionInput) ([]string, error) {
	if s == nil || s.store == nil || in.Session.GetAgentBinding() == "" {
		return nil, nil
	}
	decision := in.CallerDecision
	personal := in.Session.GetPublisherScopeKey() == personalScopeKey
	if personal && (!isPersonalInbox(in.Session) || !hasPersonalScope(decision)) {
		return nil, nil
	}
	refs, err := s.store.ListEligibleOfflineRecallSessionRefs(ctx, decision.AccountID, in.Session.GetAgentBinding(), s.visibilityForReader(ctx, decision, personal))
	if err != nil {
		return nil, err
	}
	slots := make([]string, 0, len(refs))
	for _, ref := range refs {
		if trimmed := strings.TrimSpace(ref); trimmed != "" {
			slots = append(slots, "session_ref:"+trimmed)
		}
	}
	return slots, nil
}

func (s *Service) notifyBackgroundWork() {
	if s == nil || s.bgWakeup == nil {
		return
	}
	select {
	case s.bgWakeup <- struct{}{}:
	default:
	}
}

func (s *Service) runBackgroundSweep(ctx context.Context, reconcileTerminated bool) error {
	defer s.bgSweeps.Add(1)
	if s == nil || s.store == nil {
		return nil
	}
	delErr := s.RecoverPendingDeletions(ctx)
	purgeErr := s.recoverPendingAgentPurgesOnly(ctx)
	var reconcileErr error
	if reconcileTerminated || s.reconcileTerminatedPending.Swap(false) {
		reconcileErr = s.reconcileTerminatedAgents(ctx)
		if reconcileErr != nil {
			s.reconcileTerminatedPending.Store(true)
		}
	}
	mileErr := s.deliverMilestones(ctx, "")
	uploadErr := s.sweepWorkUploads(ctx, reconcileTerminated)
	return errors.Join(delErr, purgeErr, reconcileErr, mileErr, uploadErr)
}

func (s *Service) nextBackgroundSweep(ctx context.Context, interval time.Duration) (time.Duration, bool) {
	s.mu.Lock()
	includeMilestones := s.milestoneHook != nil
	uploadSweep := s.nextWorkUploadSweep
	s.mu.Unlock()
	pending, err := s.store.HasPendingRecovery(ctx, includeMilestones)
	retry := err != nil || pending || s.reconcileTerminatedPending.Load()
	if uploadSweep.IsZero() {
		return interval, retry
	}
	delay := uploadSweep.Sub(s.now())
	if retry {
		delay = min(delay, interval)
	}
	return delay, true
}

// StartRecoveryLoop reconciles deletes, purges, milestones and abandoned uploads.
// Its single timer wakes for pending recovery or the earliest upload expiry.
func (s *Service) StartRecoveryLoop(parent context.Context, interval time.Duration) {
	if s == nil {
		return
	}
	if parent == nil {
		parent = context.Background()
	}
	if interval <= 0 {
		interval = 15 * time.Second
	}
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		cancel()
		return
	}
	prevCancel := s.recoveryLoopCancel
	prevDone := s.recoveryLoopDone
	s.recoveryLoopParent = parent
	s.recoveryLoopInterval = interval
	s.recoveryLoopCancel = cancel
	s.recoveryLoopDone = done
	s.mu.Unlock()
	if prevCancel != nil {
		prevCancel()
	}
	if prevDone != nil {
		<-prevDone
	}

	go func() {
		defer close(done)
		// Drain any wakeup queued before the startup sweep starts; wakeups
		// arriving during the sweep stay buffered so none are lost.
		if s.bgWakeup != nil {
			select {
			case <-s.bgWakeup:
			default:
			}
		}
		// Startup/resume also recovers the next upload expiry from the artifact store.
		sweepErr := s.runBackgroundSweep(ctx, true)

		var timer *time.Timer
		stopTimer := func() {
			if timer != nil {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer = nil
			}
		}
		defer stopTimer()

		for {
			if ctx.Err() != nil {
				return
			}
			delay, useTimer := interval, true
			if sweepErr == nil {
				delay, useTimer = s.nextBackgroundSweep(ctx, interval)
			}
			var timerCh <-chan time.Time
			if useTimer {
				timer = time.NewTimer(delay)
				timerCh = timer.C
			}

			select {
			case <-ctx.Done():
				stopTimer()
				return
			case <-s.bgWakeup:
				stopTimer()
			case <-timerCh:
				timer = nil
			}

			if ctx.Err() != nil {
				return
			}
			sweepErr = s.runBackgroundSweep(ctx, false)
		}
	}()
}

// QuiesceDataRootContext stops the recovery loop, cancels in-flight
// brain turns, and flushes sessions.db WAL before Product Control switches roots.
func (s *Service) QuiesceDataRootContext(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	s.closed = true
	recoveryCancel := s.recoveryLoopCancel
	recoveryDone := s.recoveryLoopDone
	s.recoveryLoopCancel = nil
	for _, cancel := range s.stepCancels {
		cancel()
	}
	cancels := make([]context.CancelFunc, 0, len(s.brainTurnCancels))
	for ref, entry := range s.brainTurnCancels {
		if entry.cancel != nil {
			cancels = append(cancels, entry.cancel)
		}
		delete(s.brainTurnCancels, ref)
	}
	s.mu.Unlock()
	if recoveryCancel != nil {
		recoveryCancel()
	}
	for _, cancel := range cancels {
		cancel()
	}
	if recoveryDone != nil {
		select {
		case <-recoveryDone:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	turnsDone := make(chan struct{})
	go func() {
		s.brainTurnsWg.Wait()
		s.stepWG.Wait()
		close(turnsDone)
	}()
	select {
	case <-turnsDone:
	case <-ctx.Done():
		return ctx.Err()
	}
	if s.store != nil {
		return s.store.FlushWAL(ctx)
	}
	return nil
}

// ResumeDataRootAfterAbort restarts the recovery loop if Product Control aborts
// a data-root handoff.
func (s *Service) ResumeDataRootAfterAbort() {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.closed = false
	parent := s.recoveryLoopParent
	interval := s.recoveryLoopInterval
	active := s.recoveryLoopCancel != nil
	s.mu.Unlock()
	if !active && parent != nil && parent.Err() == nil && interval > 0 {
		s.StartRecoveryLoop(parent, interval)
	}
}

// EnqueueAndPurgeAgent durably records a pending agent purge BEFORE cascading
// into sessions.db so a transient failure or crash always converges on restart.
func (s *Service) EnqueueAndPurgeAgent(ctx context.Context, accountID, agentBinding string) error {
	return s.enqueueAndPurgeAgent(ctx, accountID, agentBinding, true)
}

func (s *Service) enqueueAndPurgeAgent(ctx context.Context, accountID, agentBinding string, notify bool) error {
	if s == nil || s.store == nil || strings.TrimSpace(accountID) == "" || strings.TrimSpace(agentBinding) == "" {
		return nil
	}
	acct := strings.TrimSpace(accountID)
	agent := strings.TrimSpace(agentBinding)
	if err := s.store.EnqueuePendingAgentPurge(ctx, acct, agent, s.now().UTC()); err != nil {
		if notify {
			s.reconcileTerminatedPending.Store(true)
			s.notifyBackgroundWork()
		}
		return err
	}
	if err := s.PurgeAgent(ctx, acct, agent); err != nil {
		if notify {
			s.notifyBackgroundWork()
		}
		return err
	}
	if err := s.store.DeletePendingAgentPurge(ctx, acct, agent); err != nil {
		if notify {
			s.notifyBackgroundWork()
		}
		return err
	}
	if notify {
		s.notifyBackgroundWork()
	}
	return nil
}

// RecoverPendingDeletions finishes any sessions left in durable 'deleting' state
// across crashes or transient Cognition errors so memory cutoffs, lineage forgets,
// and PURGE_SESSION tombstones always converge.
func (s *Service) RecoverPendingDeletions(ctx context.Context) error {
	if s == nil || s.store == nil {
		return nil
	}
	deleting, err := s.store.ListDeletingSessions(ctx)
	if err != nil {
		return err
	}
	var firstErr error
	for _, row := range deleting {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if _, _, _, compErr := s.completeSessionDeletion(ctx, row.AccountID, row); compErr != nil && firstErr == nil {
			firstErr = compErr
		}
	}
	return firstErr
}

// RecoverPendingAgentPurges replays durable pending agent purges AND reconciles
// any active sessions whose LocalAgent is already terminated (closing the
// startup hook-ordering window).
func (s *Service) RecoverPendingAgentPurges(ctx context.Context) error {
	purgeErr := s.recoverPendingAgentPurgesOnly(ctx)
	reconcileErr := s.reconcileTerminatedAgents(ctx)
	if purgeErr != nil {
		return purgeErr
	}
	return reconcileErr
}

func (s *Service) recoverPendingAgentPurgesOnly(ctx context.Context) error {
	if s == nil || s.store == nil {
		return nil
	}
	pending, err := s.store.ListPendingAgentPurges(ctx)
	if err != nil {
		return err
	}
	var firstErr error
	for _, item := range pending {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := s.PurgeAgent(ctx, item.AccountID, item.AgentBinding); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if delErr := s.store.DeletePendingAgentPurge(ctx, item.AccountID, item.AgentBinding); delErr != nil && firstErr == nil {
			firstErr = delErr
		}
	}
	return firstErr
}

func (s *Service) reconcileTerminatedAgents(ctx context.Context) error {
	if s == nil || s.store == nil {
		return nil
	}
	s.mu.Lock()
	checker := s.agentTerminatedChecker
	s.mu.Unlock()
	if checker == nil {
		return nil
	}
	active, listErr := s.store.ListDistinctActiveAgentBindings(ctx)
	if listErr != nil {
		return listErr
	}
	var firstErr error
	for _, item := range active {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if checker(item.AccountID, item.AgentBinding) {
			if err := s.enqueueAndPurgeAgent(ctx, item.AccountID, item.AgentBinding, false); err != nil && firstErr == nil {
				firstErr = err
			}
		}
	}
	return firstErr
}

// PurgeAgent cascades LocalAgent termination into sessions.db: cancels active
// brain turns, marks all agent sessions deleted,
// neutralizes pending NEW_INTENTs, and enqueues PURGE_AGENT tombstones.
func (s *Service) PurgeAgent(ctx context.Context, accountID, agentBinding string) error {
	if s == nil || s.store == nil || strings.TrimSpace(accountID) == "" || strings.TrimSpace(agentBinding) == "" {
		return nil
	}
	deletedMetas, purgeEnvs, err := s.store.PurgeAgentSessions(ctx, strings.TrimSpace(accountID), strings.TrimSpace(agentBinding), s.now().UTC())
	if err != nil {
		return err
	}
	for _, meta := range deletedMetas {
		s.cancelBrainTurn(meta.WorkSessionRef)
	}
	for _, env := range purgeEnvs {
		s.notifyOutboxSubscribers(accountID, env.GetDeviceId(), env.GetCapabilityNamespace(), env)
	}
	if len(deletedMetas) > 0 {
		removedRecords := make([]*runtimev1.WorkSessionRecord, 0, len(deletedMetas))
		for _, meta := range deletedMetas {
			removedRecords = append(removedRecords, &runtimev1.WorkSessionRecord{
				WorkSessionRef:    meta.WorkSessionRef,
				AgentBinding:      agentBinding,
				SessionKind:       meta.SessionKind,
				PublisherScopeKey: meta.PublisherScopeKey,
			})
		}
		s.notifyOverviewChange(accountID, nil, removedRecords)
	}
	for _, meta := range deletedMetas {
		if err := s.deleteWorkAttachments(ctx, accountID, meta.WorkSessionRef); err != nil {
			return err
		}
	}
	return nil
}

type sessionLock struct {
	gate  chan struct{}
	users int
}

// Retain the same gate until both the holder and all queued callers have left.
func (s *Service) lockSessionStepContext(ctx context.Context, key string) (func(), error) {
	s.mu.Lock()
	if s.sessionStepLocks == nil {
		s.sessionStepLocks = make(map[string]*sessionLock)
	}
	lock := s.sessionStepLocks[key]
	if lock == nil {
		lock = &sessionLock{gate: make(chan struct{}, 1)}
		s.sessionStepLocks[key] = lock
	}
	lock.users++
	s.mu.Unlock()
	drop := func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		lock.users--
		if lock.users == 0 {
			delete(s.sessionStepLocks, key)
		}
	}
	select {
	case lock.gate <- struct{}{}:
		return func() { <-lock.gate; drop() }, nil
	case <-ctx.Done():
		drop()
		return nil, ctx.Err()
	}
}

func (s *Service) resolveAgentBinding(ctx context.Context, decision accountservice.LocalAppCallerDecision, rawHandle string, currentHandleOnly bool) (string, error) {
	trimmed := strings.TrimSpace(rawHandle)
	if trimmed == "" {
		return "", grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	s.mu.Lock()
	resolver := s.agentHandleResolver
	s.mu.Unlock()
	if resolver != nil {
		resolved, err := resolver(ctx, decision, trimmed, currentHandleOnly)
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(resolved) == "" {
			return "", grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
		}
		return strings.TrimSpace(resolved), nil
	}
	if currentHandleOnly {
		return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	return trimmed, nil
}

// RegisterPrimaryCompanionProjection registers or refreshes Zhiyu's V1
// read-only companion session projection (is_primary_companion = 1) without
// mutating Zhiyu's existing conversation_* tables.
func (s *Service) RegisterPrimaryCompanionProjection(ctx context.Context, accountID, agentBinding, workSessionRef, title string) error {
	if err := s.store.RegisterPrimaryCompanionProjection(ctx, accountID, agentBinding, workSessionRef, title, s.now().UTC()); err != nil {
		return err
	}
	if row, err := s.store.GetSession(ctx, accountID, workSessionRef); err == nil && row != nil {
		s.notifyOverviewChange(accountID, []*runtimev1.WorkSessionRecord{row.Record}, nil)
	}
	return nil
}

func (s *Service) resolveEndpointKey(agentBinding string) string {
	s.mu.Lock()
	resolver := s.endpointResolver
	s.mu.Unlock()
	if resolver != nil {
		if key := strings.TrimSpace(resolver(agentBinding)); key != "" {
			return key
		}
	}
	trimmed := strings.TrimSpace(agentBinding)
	if trimmed == "" {
		return "local:default"
	}
	return "agent:" + trimmed
}

func (s *Service) authorize(ctx context.Context, allowedOps ...localappop.Operation) (accountservice.LocalAppCallerDecision, error) {
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || decision.AuthorityClass != localappop.AuthorityClassAppAccess ||
		strings.TrimSpace(decision.AccountID) == "" ||
		strings.TrimSpace(decision.RegisteredAppSubject) == "" ||
		decision.ExpiresAt.IsZero() || !s.now().UTC().Before(decision.ExpiresAt.UTC()) || isClosed(decision.SessionInvalidated) {
		return accountservice.LocalAppCallerDecision{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	for _, op := range allowedOps {
		if decision.Operation == op {
			return decision, nil
		}
	}
	return accountservice.LocalAppCallerDecision{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
}

func isClosed(ch <-chan struct{}) bool {
	if ch == nil {
		return false
	}
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

func hasSessionManage(decision accountservice.LocalAppCallerDecision) bool {
	return decision.HasActivatedDomain(DomainAgentSessionManage)
}

func hasCompanionScope(decision accountservice.LocalAppCallerDecision) bool {
	return decision.HasActivatedDomain(DomainAgentCompanion)
}

func subjectScopeKey(decision accountservice.LocalAppCallerDecision) string {
	sub := strings.TrimSpace(decision.RegisteredAppSubject)
	if sub == "" {
		return ""
	}
	return "subject:" + sub
}

func (s *Service) normalizeBodyNamespace(ctx context.Context, decision accountservice.LocalAppCallerDecision, requested string) (string, error) {
	ns := strings.TrimSpace(requested)
	switch decision.OperationCapability {
	case DomainAgentBodyPC:
		// Zero-privilege capability admission: ANY local formal App that activated
		// agent.body.pc may bind os.pc.* under single-active-subject lease fencing.
		// Remote sessions never activate agent.body.pc.
		if !decision.HasActivatedDomain(DomainAgentBodyPC) {
			return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
		if ns == "" {
			ns = DefaultPCNamespace
		}
		if !strings.HasPrefix(ns, CorePCNamespacePrefix) || len(ns) > 128 {
			return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
		return ns, nil
	case DomainAgentBodyApp:
		return s.appBodyNamespace(ctx, decision, ns)
	default:
		return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
}

func (s *Service) appBodyNamespace(ctx context.Context, decision accountservice.LocalAppCallerDecision, ns string) (string, error) {
	if !decision.HasActivatedDomain(DomainAgentBodyApp) {
		return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if s.bodyNamespaceOwner != nil {
		owner, err := s.bodyNamespaceOwner(ctx, ns)
		if err != nil || owner != decision.AppID {
			return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
	} else if i := strings.LastIndexByte(ns, '.'); i < 0 || ns[:i] != "app."+decision.AppID {
		return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	expectedPrefix := "app." + decision.AppID + "."
	if decision.AppID == "" || !strings.HasPrefix(ns, expectedPrefix) || len(ns) <= len(expectedPrefix) || len(ns) > 128 {
		return "", grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	return ns, nil
}

func leaseMapKey(accountID, deviceID, namespace string) string {
	return accountID + "\x00" + deviceID + "\x00" + namespace
}

// RegisterBodyCarrier binds a verified Body carrier lease and returns any
// pending tombstones (PURGE/INVALIDATE) that must be drained and ACKed before
// reconciliation, followed by pending NEW_INTENT items.
func (s *Service) RegisterBodyCarrier(ctx context.Context, req *runtimev1.RegisterBodyCarrierRequest) (*runtimev1.RegisterBodyCarrierResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCRegister, localappop.OperationAgentBodyAppRegister)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetDeviceId()) == "" || strings.TrimSpace(req.GetInstanceId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return nil, err
	}
	deviceID := strings.TrimSpace(req.GetDeviceId())
	instanceID := strings.TrimSpace(req.GetInstanceId())
	now := s.now().UTC()

	nextEpoch, tombstones, intentItems, err := s.store.RegisterLease(ctx, &carrierLease{
		AccountID:           decision.AccountID,
		DeviceID:            deviceID,
		CapabilityNamespace: ns,
		CarrierAppID:        decision.AppID,
		CarrierSubject:      decision.RegisteredAppSubject,
		InstanceID:          instanceID,
		CapabilitiesJSON:    req.GetCapabilitiesJson(),
		LastHeartbeatAt:     now,
		Active:              true,
	})
	if errors.Is(err, errLeaseConflict) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	intents := make([]*runtimev1.BodyOutboxEnvelope, 0, len(intentItems))
	for _, item := range intentItems {
		if s.canDeliverOutboxIntent(ctx, decision, item) {
			intents = append(intents, item.Envelope)
		}
	}

	// Close any superseded outbox streams bound to an older lease_epoch on this carrier.
	s.evictSupersededOutboxSubscribers(decision.AccountID, deviceID, ns, nextEpoch)
	s.notifyOverviewChange(decision.AccountID, nil, nil)
	return &runtimev1.RegisterBodyCarrierResponse{
		LeaseEpoch:          nextEpoch,
		CapabilityNamespace: ns,
		PendingTombstones:   tombstones,
		PendingIntents:      intents,
		HeartbeatIntervalMs: DefaultHeartbeatMs,
	}, nil
}

// HeartbeatBodyCarrier renews active carrier liveness purely in memory (zero SQLite disk writes).
func (s *Service) HeartbeatBodyCarrier(ctx context.Context, req *runtimev1.HeartbeatBodyCarrierRequest) (*runtimev1.HeartbeatBodyCarrierResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCHeartbeat, localappop.OperationAgentBodyAppHeartbeat)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return nil, err
	}
	alive, err := s.store.HeartbeatLease(ctx, decision.AccountID, strings.TrimSpace(req.GetDeviceId()), ns, decision.RegisteredAppSubject, req.GetLeaseEpoch(), s.now().UTC())
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !alive {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}
	return &runtimev1.HeartbeatBodyCarrierResponse{
		Alive:           true,
		LeaseEpoch:      req.GetLeaseEpoch(),
		NextHeartbeatMs: DefaultHeartbeatMs,
	}, nil
}

func (s *Service) UnregisterBodyCarrier(ctx context.Context, req *runtimev1.UnregisterBodyCarrierRequest) (*runtimev1.UnregisterBodyCarrierResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCUnregister, localappop.OperationAgentBodyAppUnregister)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return nil, err
	}
	unregistered, err := s.store.UnregisterLease(ctx, decision.AccountID, strings.TrimSpace(req.GetDeviceId()), ns, decision.RegisteredAppSubject, req.GetLeaseEpoch())
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if unregistered {
		s.evictSupersededOutboxSubscribers(decision.AccountID, strings.TrimSpace(req.GetDeviceId()), ns, req.GetLeaseEpoch()+1)
		s.notifyOverviewChange(decision.AccountID, nil, nil)
	}
	return &runtimev1.UnregisterBodyCarrierResponse{Unregistered: unregistered}, nil
}

func (s *Service) evictSupersededOutboxSubscribers(accountID, deviceID, ns string, newEpoch int64) {
	key := leaseMapKey(accountID, deviceID, ns)
	s.mu.Lock()
	var stale []*outboxSubscriber
	for sub := range s.outboxSubscribers[key] {
		if sub.leaseEpoch < newEpoch {
			stale = append(stale, sub)
			delete(s.outboxSubscribers[key], sub)
		}
	}
	if len(s.outboxSubscribers[key]) == 0 {
		delete(s.outboxSubscribers, key)
	}
	s.mu.Unlock()
	for _, sub := range stale {
		sub.close()
	}
}

func (s *Service) SubscribeBodyOutbox(req *runtimev1.SubscribeBodyOutboxRequest, stream grpc.ServerStreamingServer[runtimev1.BodyOutboxEnvelope]) error {
	ctx := stream.Context()
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCOutboxSubscribe, localappop.OperationAgentBodyAppOutboxSubscribe)
	if err != nil {
		return err
	}
	if req == nil || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return err
	}
	deviceID := strings.TrimSpace(req.GetDeviceId())
	leaseEpoch := req.GetLeaseEpoch()
	active, err := s.store.VerifyActiveLease(ctx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, leaseEpoch, s.now().UTC())
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !active {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}

	key := leaseMapKey(decision.AccountID, deviceID, ns)
	sub := &outboxSubscriber{
		leaseEpoch: leaseEpoch,
		wakeup:     make(chan struct{}, 1),
		closed:     make(chan struct{}),
	}
	s.mu.Lock()
	if s.outboxSubscribers[key] == nil {
		s.outboxSubscribers[key] = make(map[*outboxSubscriber]struct{})
	}
	s.outboxSubscribers[key][sub] = struct{}{}
	s.mu.Unlock()

	defer func() {
		sub.close()
		s.mu.Lock()
		delete(s.outboxSubscribers[key], sub)
		if len(s.outboxSubscribers[key]) == 0 {
			delete(s.outboxSubscribers, key)
		}
		s.mu.Unlock()
	}()

	if err := stream.SendHeader(nil); err != nil {
		return err
	}

	// Bounded sent-cursor tracking: only tracks currently-pending unacked IDs
	// and prunes any ID no longer pending in SQLite so memory stays strictly bounded
	// while never silently dropping outbox envelopes under load.
	sentPending := make(map[string]struct{})
	drainPending := func() error {
		alive, lErr := s.store.VerifyActiveLease(ctx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, leaseEpoch, s.now().UTC())
		if lErr != nil {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if !alive {
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
		}
		tombstones, intentItems, err := s.store.ListPendingOutboxWithMeta(ctx, decision.AccountID, deviceID, ns)
		if err != nil {
			return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		stillPending := make(map[string]struct{}, len(tombstones)+len(intentItems))
		for _, env := range tombstones {
			id := env.GetOutboxId()
			stillPending[id] = struct{}{}
			if _, already := sentPending[id]; !already {
				if err := stream.Send(env); err != nil {
					return err
				}
				sentPending[id] = struct{}{}
			}
		}
		for _, item := range intentItems {
			if !s.canDeliverOutboxIntent(ctx, decision, item) {
				continue
			}
			env := item.Envelope
			id := env.GetOutboxId()
			stillPending[id] = struct{}{}
			if _, already := sentPending[id]; !already {
				if err := stream.Send(env); err != nil {
					return err
				}
				sentPending[id] = struct{}{}
			}
		}
		// Prune acked/cancelled IDs so sentPending never grows unboundedly.
		for id := range sentPending {
			if _, ok := stillPending[id]; !ok {
				delete(sentPending, id)
			}
		}
		return nil
	}

	if err := drainPending(); err != nil {
		return err
	}

	leaseCheckTicker := time.NewTicker(5 * time.Second)
	defer leaseCheckTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-decision.SessionInvalidated:
			return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		case <-sub.closed:
			return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
		case <-sub.wakeup:
			if err := drainPending(); err != nil {
				return err
			}
		case <-leaseCheckTicker.C:
			if err := drainPending(); err != nil {
				return err
			}
		}
	}
}

func (s *Service) AckBodyOutbox(ctx context.Context, req *runtimev1.AckBodyOutboxRequest) (*runtimev1.AckBodyOutboxResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCOutboxAck, localappop.OperationAgentBodyAppOutboxAck)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetOutboxId()) == "" || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return nil, err
	}
	deviceID := strings.TrimSpace(req.GetDeviceId())
	active, err := s.store.VerifyActiveLease(ctx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, req.GetLeaseEpoch(), s.now().UTC())
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !active {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}
	outboxID := strings.TrimSpace(req.GetOutboxId())
	resultState := strings.TrimSpace(req.GetResultState())
	if resultState == "" {
		resultState = "acked"
	}
	acked, changed, err := s.store.AckOutbox(ctx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, req.GetLeaseEpoch(), outboxID, resultState, s.now().UTC(), func(sub, appID string) bool {
		ok, vErr := s.verifyNamedRecipient(ctx, decision.AccountID, sub, appID)
		return vErr == nil && ok
	})
	if errors.Is(err, errLeaseConflict) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}
	if errors.Is(err, errBodyNamespaceMismatch) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if changed != "" {
		s.notifyOverviewChange(decision.AccountID, []*runtimev1.WorkSessionRecord{{WorkSessionRef: changed}}, nil)
	}
	return &runtimev1.AckBodyOutboxResponse{Acked: acked, OutboxId: outboxID}, nil
}

// EnqueueBodyOutbox persists an outbox command in runtime_body_outbox and notifies active subscribers.
func (s *Service) EnqueueBodyOutbox(accountID, deviceID, capabilityNamespace string, env *runtimev1.BodyOutboxEnvelope) {
	if env == nil {
		return
	}
	if strings.TrimSpace(env.OutboxId) == "" {
		env.OutboxId = newID("outbox")
	}
	if strings.TrimSpace(env.DeviceId) == "" {
		env.DeviceId = strings.TrimSpace(deviceID)
	}
	if strings.TrimSpace(env.CapabilityNamespace) == "" {
		env.CapabilityNamespace = strings.TrimSpace(capabilityNamespace)
	}
	if strings.TrimSpace(env.CreatedAt) == "" {
		env.CreatedAt = formatRFC3339(s.now().UTC())
	}
	_ = s.store.EnqueueOutbox(context.Background(), accountID, env, sha256HexString(env.GetPayloadJson()))
	s.notifyOutboxSubscribers(accountID, env.GetDeviceId(), env.GetCapabilityNamespace(), env)
}

func (s *Service) notifyOutboxSubscribers(accountID, deviceID, capabilityNamespace string, env *runtimev1.BodyOutboxEnvelope) {
	if env == nil {
		return
	}
	dev := strings.TrimSpace(deviceID)
	ns := strings.TrimSpace(capabilityNamespace)
	exactKey := leaseMapKey(accountID, dev, ns)
	prefix := accountID + "\x00"
	suffix := "\x00" + ns

	s.mu.Lock()
	var subs []*outboxSubscriber
	if dev == "" || dev == "local-default" {
		for k, set := range s.outboxSubscribers {
			if strings.HasPrefix(k, prefix) && strings.HasSuffix(k, suffix) {
				for sub := range set {
					subs = append(subs, sub)
				}
			}
		}
	} else {
		for sub := range s.outboxSubscribers[exactKey] {
			subs = append(subs, sub)
		}
	}
	s.mu.Unlock()

	for _, sub := range subs {
		select {
		case sub.wakeup <- struct{}{}:
		default:
		}
	}
}

func (s *Service) notifyOverviewChange(accountID string, upserted []*runtimev1.WorkSessionRecord, removed []*runtimev1.WorkSessionRecord) {
	s.dispatchOverviewChange(accountID, upserted, removed, nil)
}

func (s *Service) dispatchOverviewChange(accountID string, upserted, removed []*runtimev1.WorkSessionRecord, refresh *overviewSubscriber) {
	s.overviewMu.Lock()
	defer s.overviewMu.Unlock()

	s.mu.Lock()
	subs := make([]*overviewSubscriber, 0, len(s.overviewSubscribers))
	needHostState := false
	for sub := range s.overviewSubscribers {
		if sub.accountID == accountID && (refresh == nil || refresh == sub) {
			subs = append(subs, sub)
			needHostState = needHostState || !sub.personalOnly
		}
	}
	s.mu.Unlock()
	if len(subs) == 0 {
		return
	}

	var activePCCarrierAppID string
	var carrierOnline bool
	var hostErr error
	if needHostState {
		_, activePCCarrierAppID, carrierOnline, hostErr = s.store.FindActiveCarrier(context.Background(), accountID, DefaultPCNamespace, s.now().UTC())
	}

	// Notifications can arrive after a newer transaction. Read the current record
	// while serializing dispatch so an earlier callback cannot restore old state.
	current := make([]*sessionRow, 0, len(upserted))
	var recordErr error
	for _, record := range upserted {
		row, err := s.store.GetSessionIncludingDeleting(context.Background(), accountID, record.GetWorkSessionRef())
		if err != nil {
			recordErr = err
			break
		}
		if row.DeletedAt != "" || row.Record.Status == "deleting" {
			removed = append(removed, row.Record)
		} else {
			current = append(current, row)
		}
	}
	for _, sub := range subs {
		if (!sub.personalOnly && hostErr != nil) || recordErr != nil {
			select {
			case sub.overflow <- struct{}{}:
			default:
			}
			continue
		}
		var visibleRemoved []string
		var visibleSessions []*runtimev1.WorkSessionRecord
		reader := s.visibilityForReader(sub.ctx, sub.decision, sub.personalOnly)
		batch := make(receiverBatch)
		if !sub.personalOnly && !reader.IncludePersonal && !reader.RecipientAuthorized {
			// A PC receiver can lose its registration between task updates.
			for ref := range sub.personalRefs {
				visibleRemoved = append(visibleRemoved, ref)
				delete(sub.personalRefs, ref)
			}
		}
		remove := func(rec *runtimev1.WorkSessionRecord) {
			ref := rec.GetWorkSessionRef()
			if sub.personalOnly || rec.PublisherScopeKey == personalScopeKey {
				// Only remove references this subscription has actually seen.
				if _, ok := sub.personalRefs[ref]; !ok {
					return
				}
				delete(sub.personalRefs, ref)
			} else if !reader.canReadOrdinary(rec) {
				return
			}
			visibleRemoved = append(visibleRemoved, ref)
		}
		for _, row := range current {
			rec := row.Record
			if sub.agentRef != "" && rec.GetAgentBinding() != sub.agentRef {
				continue
			}
			if rec.GetArchivedAt() != "" && !sub.includeArchived {
				remove(rec)
			} else if reader.canRead(row) {
				view := s.projectSessionView(sub.ctx, sub.decision, row, reader, batch)
				visibleSessions = append(visibleSessions, view)
				if isPersonalSession(row) {
					sub.personalRefs[rec.WorkSessionRef] = watchedSession{row, view.GetReceiverOnline()}
				}
			} else if rec.PublisherScopeKey == personalScopeKey {
				remove(rec)
			}
		}
		for _, rec := range removed {
			if sub.agentRef != "" && rec.GetAgentBinding() != sub.agentRef {
				continue
			}
			remove(rec)
		}
		attentionChanged := false
		if sub.personalOnly {
			// Registration, disconnect, lease expiry and attention expiry can
			// change the view without updating the underlying session row.
			if len(upserted) == 0 && len(removed) == 0 {
				for ref, watched := range sub.personalRefs {
					if watched.row.HandoffRecipientSubject == "" {
						continue
					}
					if _, online := s.personalReceiver(sub.ctx, watched.row, batch); online == watched.online {
						continue
					}
					view := s.projectPersonalSession(sub.ctx, sub.decision, watched.row, batch)
					visibleSessions = append(visibleSessions, view)
					sub.personalRefs[ref] = watchedSession{watched.row, view.GetReceiverOnline()}
				}
			}
			attention, err := s.store.personalAttention(sub.ctx, sub.accountID, sub.agentRef, "", sub.includeArchived, s.now().UTC())
			if err != nil {
				select {
				case sub.overflow <- struct{}{}:
				default:
				}
				continue
			}
			attentionChanged = !slices.EqualFunc(sub.attention, attention, func(a, b *runtimev1.PendingAttentionRecord) bool { return proto.Equal(a, b) })
			sub.attention = attention
		}
		if !attentionChanged && (sub.personalOnly || len(current) > 0 || len(removed) > 0) && len(visibleSessions) == 0 && len(visibleRemoved) == 0 {
			continue
		}
		if !sub.personalOnly {
			attention, err := s.store.listPendingAttention(sub.ctx, accountID, sub.agentRef, reader, s.now().UTC())
			if err != nil {
				select {
				case sub.overflow <- struct{}{}:
				default:
				}
				continue
			}
			sub.attention = attention
		}
		delta := &runtimev1.SessionOverviewDelta{
			UpsertedSessions: visibleSessions, RemovedWorkSessionRefs: visibleRemoved,
		}
		if !sub.personalOnly {
			delta.CarrierOnline = carrierOnline
			delta.ActivePcCarrierAppId = activePCCarrierAppID
		}
		sub.enqueueOverview(delta)
	}
}

// NotifyPersonalInventoryChanged reuses the personal feed, without scanning tasks
// or disclosing the account's inventory to other session readers.
func (s *Service) NotifyPersonalInventoryChanged(accountID string) {
	s.overviewMu.Lock()
	defer s.overviewMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	for sub := range s.overviewSubscribers {
		if sub.personalOnly && sub.accountID == accountID {
			sub.enqueueOverview(&runtimev1.SessionOverviewDelta{InventoryChanged: proto.Bool(true)})
		}
	}
}

// Both publishers hold overviewMu, including while assigning the stream sequence.
func (sub *overviewSubscriber) enqueueOverview(delta *runtimev1.SessionOverviewDelta) {
	sub.seq++
	delta.OverviewSeq = sub.seq
	delta.AttentionItems = sub.attention
	select {
	case sub.ch <- delta:
	default:
		select {
		case sub.overflow <- struct{}{}:
		default:
		}
	}
}

func (s *Service) notifyBrainEventSubscribers(env *runtimev1.BrainSessionEventEnvelope, turnSeq int64) {
	if env == nil {
		return
	}
	ref := strings.TrimSpace(env.GetWorkSessionRef())
	s.mu.Lock()
	subs := make([]*brainEventSubscriber, 0, len(s.brainEventSubscribers[ref]))
	for sub := range s.brainEventSubscribers[ref] {
		subs = append(subs, sub)
	}
	s.mu.Unlock()
	for _, sub := range subs {
		select {
		case sub.events <- brainEventNotice{event: env, turnSeq: turnSeq}:
		default:
			if env.GetSeq() > 0 {
				select {
				case sub.catchUp <- struct{}{}:
				default:
				}
			}
		}
	}
}

func (s *Service) maybeStartBrainTurn(decision accountservice.LocalAppCallerDecision, session *runtimev1.WorkSessionRecord, userText, requestID, turnRef string) {
	if session == nil {
		return
	}
	accountID := decision.AccountID
	ref := session.GetWorkSessionRef()
	ctx, cancel := context.WithCancel(context.Background())

	s.mu.Lock()
	if s.closed || s.brainTurnExecutor == nil {
		s.mu.Unlock()
		cancel()
		return
	}
	executor := s.brainTurnExecutor
	if prev, ok := s.brainTurnCancels[ref]; ok && prev.cancel != nil {
		prev.cancel()
	}
	s.brainTurnCancels[ref] = brainTurnCancelEntry{requestID: requestID, turnRef: turnRef, cancel: cancel}
	// Add(1) strictly under s.mu while !s.closed so Close()/Quiesce() Wait() never races.
	s.brainTurnsWg.Add(1)
	s.mu.Unlock()

	go func() {
		defer s.brainTurnsWg.Done()
		defer func() {
			cancel()
			s.mu.Lock()
			if current, ok := s.brainTurnCancels[ref]; ok && current.turnRef == turnRef {
				delete(s.brainTurnCancels, ref)
			}
			s.mu.Unlock()
		}()
		personal := isPersonalInbox(session)
		emit := func(eventType, payloadJSON string, persist bool) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if personal {
				var payload map[string]any
				if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil || payload == nil {
					return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
				}
				payload["requestId"], payload["turnRef"] = requestID, turnRef
				payloadJSON, _ = jsonMarshalNoEscape(payload)
			}
			if !persist {
				s.notifyBrainEventSubscribers(&runtimev1.BrainSessionEventEnvelope{
					WorkSessionRef: ref,
					Seq:            0,
					EventId:        newID("ev"),
					EventType:      eventType,
					PayloadJson:    payloadJSON,
					CreatedAt:      formatRFC3339(s.now().UTC()),
				}, session.GetHeadSeq())
				return nil
			}
			if personal {
				// Serialize the terminal commit with explicit stop and replacement.
				release, err := s.lockSessionStepContext(ctx, "inbox:"+session.AgentBinding)
				if err != nil {
					return err
				}
				defer release()
				if !s.isCurrentBrainTurn(ref, turnRef) {
					return context.Canceled
				}
			}
			env, err := s.store.AppendBrainEvent(ctx, accountID, ref, eventType, payloadJSON, s.now().UTC())
			if err != nil {
				return err
			}
			if personal {
				s.cancelBrainTurn(ref)
			}
			s.notifyBrainEventSubscribers(env, 0)
			if personal {
				s.notifyOverviewChange(accountID, []*runtimev1.WorkSessionRecord{session}, nil)
			}
			return nil
		}
		history, _ := s.store.listRecentBrainEvents(ctx, ref, session.HeadSeq, 64)
		if personal {
			history = projectInboxHistory(history)
		}
		err := executor(ctx, BrainTurnExecutionInput{
			AccountID:      accountID,
			CallerDecision: decision,
			Session:        session,
			UserText:       userText,
			RequestID:      requestID,
			History:        history,
		}, emit)
		if err != nil && ctx.Err() == nil {
			payload := map[string]string{
				"requestId": requestID,
				"error":     err.Error(),
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); ok && reason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
				payload["reasonCode"] = reason.String()
			}
			errPayload, _ := jsonMarshalNoEscape(payload)
			_ = emit("turn_error", errPayload, true)
		}
	}()
}

func (s *Service) isCurrentBrainTurn(ref, turnRef string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.brainTurnCancels[ref].turnRef == turnRef
}

func (s *Service) cancelBrainTurn(workSessionRef string) bool {
	return s.cancelBrainTurnExpected(workSessionRef, "")
}

func (s *Service) cancelBrainTurnExpected(workSessionRef, requestID string) bool {
	s.mu.Lock()
	entry, ok := s.brainTurnCancels[workSessionRef]
	if !ok || (requestID != "" && entry.requestID != requestID) {
		s.mu.Unlock()
		return false
	}
	delete(s.brainTurnCancels, workSessionRef)
	s.mu.Unlock()
	if entry.cancel != nil {
		entry.cancel()
		return true
	}
	return false
}

// IsSessionContentRestricted reports whether (agentBinding, workSessionRef) is
// a content-restricted named handoff session in sessions.db.
func (s *Service) IsSessionContentRestricted(ctx context.Context, agentBinding, workSessionRef string) (bool, error) {
	if s == nil || s.store == nil {
		return false, fmt.Errorf("agent session service unavailable")
	}
	return s.store.IsSessionContentRestricted(ctx, agentBinding, workSessionRef)
}

// ListRestrictedSessions returns all content-restricted named handoff sessions
// persisted in sessions.db so startup replay fences legacy general-memory outbox rows.
func (s *Service) ListRestrictedSessions(ctx context.Context) ([]RestrictedSessionRef, error) {
	if s == nil || s.store == nil {
		return nil, fmt.Errorf("agent session service unavailable")
	}
	return s.store.ListRestrictedSessions(ctx)
}
