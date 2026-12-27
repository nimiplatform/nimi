package agentsession

import (
	"context"
	"crypto/hmac"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

const (
	bodyStepMaxDuration       = 600 * time.Second
	bodyStepMaxRequestBytes   = 2 * 1024 * 1024
	bodyStepMaxResponseBytes  = 2 * 1024 * 1024
	maxIssuedToolCallWindow   = 512
	defaultContextBudgetToken = uint32(64000)

	piDurableSummaryPrefix = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n"
	piDurableSummarySuffix = "\n</summary>"
)

// BodyStepExecutionInput carries validated, ledger-verified inputs into the
// model execution adapter for StreamLocalAgentBodyStep.
type BodyStepExecutionInput struct {
	AccountID           string
	CallerAppID         string
	CallerSubject       string
	AgentBinding        string
	WorkSessionRef      string
	Purpose             runtimev1.BodyStepPurpose
	EndpointKey         string
	Priority            scheduler.Priority
	AdvisoryNonceBlock  string
	Tools               []*runtimev1.BodyToolDefinition
	CanonicalMessages   []*runtimev1.BodyWorkingMessage
	KeptTailMessages    []*runtimev1.BodyWorkingMessage
	ContextBudgetTokens uint32
}

// BodyStepExecutionResult reports model step output & usage.
type BodyStepExecutionResult struct {
	MemoryReadSet       cognitionmemory.MemoryReadSet
	FinishReason        string
	UsageInputTokens    int64
	UsageOutputTokens   int64
	AssistantText       string
	CompactionSummary   string
	IssuedToolCalls     []*runtimev1.BodyToolCall
	ContextBudgetTokens uint32
}

// BodyStepEmitter pushes live streaming deltas from model execution to StreamLocalAgentBodyStep.
type BodyStepEmitter interface {
	SendTextDelta(delta string) error
	SendReasoningSummaryDelta(delta string) error
	SendToolCallActivity(activity textbehavior.ToolCallActivity) error
	SendToolCall(call *runtimev1.BodyToolCall) error
}

// BodyStepExecutor executes one verified Body inference or compaction step.
type BodyStepExecutor func(ctx context.Context, input BodyStepExecutionInput, emitter BodyStepEmitter) (BodyStepExecutionResult, error)

// ReadSetQualifier verifies whether the session's active Cognition read set is
// still valid. Returning (false, epoch, nil) indicates memory was mutated/forgotten.
type ReadSetQualifier func(ctx context.Context, accountID, agentBinding, workSessionRef string, lastEpoch int64) (valid bool, currentEpoch int64, err error)

// SessionMilestone retains its delivery identity across retries and restarts.
type SessionMilestone struct {
	DeliveryID, AccountID, AgentBinding, WorkSessionRef string
	BodyKind, Kind, TopicSummary                        string
	Deliverables                                        []string
}

type MilestoneHook func(context.Context, SessionMilestone) error

// MemoryCleanupHook neutralizes Cognition outbox and forgets session-lineage memories during DeleteSession.
type MemoryCleanupHook func(ctx context.Context, accountID, agentBinding, workSessionRef string) (uint32, error)

// BrainTurnExecutionInput carries verified caller metadata and session history
// into BrainTurnExecutor for Brain-native inline turns.
type BrainTurnExecutionInput struct {
	AccountID      string
	CallerDecision accountservice.LocalAppCallerDecision
	Session        *runtimev1.WorkSessionRecord
	UserText       string
	RequestID      string
	History        []*runtimev1.BrainSessionEventEnvelope
}

// BrainTurnExecutor runs Brain-native inline turns (general_inbox / channel_external).
type BrainTurnExecutor func(ctx context.Context, in BrainTurnExecutionInput, emit func(eventType, payloadJSON string, persist bool) error) error

// StreamLocalAgentBodyStep enforces the single-anchor rolling Brain-Body
// symbiosis ledger across both normal inference and compaction steps, rejects
// non-allowlisted roles (including system/developer) and unauthenticated suffix
// assistant turns, serializes steps per session under an end-to-end 600s
// deadline, supports idempotent replay via step_request_id across stream drops,
// wraps body_advisory_context in a per-turn random-nonce block, qualifies
// Cognition read sets synchronously, propagates P0/P2 priority into the single
// physical AI endpoint scheduler, and commits ledger + relational per-call tool
// grants + replay journal atomically BEFORE flushing executable tool_call frames.
// @nimi-authority: rule.nimi.runtime.agent-participation.body-step-symbiosis
func (s *Service) StreamLocalAgentBodyStep(req *runtimev1.StreamLocalAgentBodyStepRequest, stream grpc.ServerStreamingServer[runtimev1.BodyStepStreamEvent]) error {
	ctx := stream.Context()
	// End-to-end 600s deadline covers step serialization wait, inference, ledger commit, and flushing.
	stepCtx, stepCancel := context.WithTimeout(ctx, bodyStepMaxDuration)
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		stepCancel()
		return status.Error(codes.Unavailable, "Agent sessions are quiescing")
	}
	s.stepSeq++
	stepID := s.stepSeq
	if s.stepCancels == nil {
		s.stepCancels = make(map[uint64]context.CancelFunc)
	}
	s.stepCancels[stepID] = stepCancel
	s.stepWG.Add(1)
	s.mu.Unlock()
	// A transport send can be flow-controlled after our local deadline. Returning
	// the RPC closes that transport, while shutdown still waits for the worker.
	finished := make(chan error, 1)
	go func() {
		defer func() {
			s.mu.Lock()
			delete(s.stepCancels, stepID)
			s.mu.Unlock()
			s.stepWG.Done()
		}()
		finished <- s.executeBodyStep(stepCtx, stepCancel, req, stream)
	}()
	defer stepCancel()
	select {
	case err := <-finished:
		return err
	case <-stepCtx.Done():
		return status.FromContextError(stepCtx.Err()).Err()
	}
}

func (s *Service) executeBodyStep(stepCtx context.Context, stepCancel context.CancelFunc, req *runtimev1.StreamLocalAgentBodyStepRequest, stream grpc.ServerStreamingServer[runtimev1.BodyStepStreamEvent]) error {
	decision, err := s.authorize(stepCtx, localappop.OperationAgentBodyPCStepStream, localappop.OperationAgentBodyAppStepStream)
	if err != nil {
		return err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if proto.Size(req) > bodyStepMaxRequestBytes {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_APP_MESSAGE_PAYLOAD_TOO_LARGE)
	}
	ns, err := s.normalizeBodyNamespace(stepCtx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return err
	}
	deviceID := strings.TrimSpace(req.GetDeviceId())
	now := s.now().UTC()
	activeLease, err := s.store.VerifyActiveLease(stepCtx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, req.GetLeaseEpoch(), now)
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !activeLease {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}

	// Open the authenticated stream before waiting for an earlier step to finish.
	// Queue time belongs to the step deadline, not the client's stream-open timeout.
	if err := stream.SendHeader(nil); err != nil {
		return err
	}
	ref := strings.TrimSpace(req.GetWorkSessionRef())
	unlockStep, lockErr := s.lockSessionStepContext(stepCtx, ref)
	if lockErr != nil {
		return grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
	}
	defer unlockStep()

	// Re-verify active lease AFTER acquiring per-session step serialization lock.
	activeLease, err = s.store.VerifyActiveLease(stepCtx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, req.GetLeaseEpoch(), s.now().UTC())
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !activeLease {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}

	sess, err := s.store.GetSession(stepCtx, decision.AccountID, ref)
	if errors.Is(err, errSessionNotFound) {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if sess.Record.GetOwnerBodyKind() != ns || sess.Record.GetStatus() == "deleted" || sess.Record.GetStatus() == "deleting" {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
	}
	if boundDev := strings.TrimSpace(sess.Record.GetDeviceId()); boundDev != "" && boundDev != "local-default" && boundDev != deviceID {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if !s.verifySessionExecutionRecipient(stepCtx, decision, sess) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}

	if selector := strings.TrimSpace(req.GetAgentHandle()); selector != "" {
		resolved, err := s.resolveAgentBinding(stepCtx, decision, selector, false)
		if err != nil {
			return err
		}
		if resolved != sess.Record.GetAgentBinding() {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
	}
	// 1. Strict role allowlist (user / assistant / tool / toolResult ONLY).
	for _, msg := range append(append([]*runtimev1.BodyWorkingMessage(nil), req.GetWorkingMessages()...), req.GetKeptTailMessages()...) {
		if msg == nil {
			continue
		}
		if !isAllowedBodyWorkingRole(msg.GetRole()) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
		}
	}

	// 2. Load ledger & check idempotent step_request_id replay across dropped streams.
	ledger, err := s.store.GetLedger(stepCtx, decision.AccountID, ref)
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if ledger == nil {
		ledger = &ledgerRecord{
			WorkSessionRef:               ref,
			AccountID:                    decision.AccountID,
			AgentBinding:                 sess.Record.GetAgentBinding(),
			IssuedToolCallIDsJSON:        "[]",
			EffectiveContextBudgetTokens: defaultContextBudgetToken,
		}
	}
	canonicalWorking := canonicalOrderWorkingMessages(req.GetWorkingMessages())
	canonicalKeptTail := canonicalOrderWorkingMessages(req.GetKeptTailMessages())
	if len(req.GetBodyAdvisoryContext().GetWorkspaceInstructions()) > 16*1024 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	stepReqID := strings.TrimSpace(req.GetStepRequestId())

	// 3. Synchronously qualify Cognition read set BEFORE inference.
	originalReadEpoch := ledger.ReadSetEpoch
	s.mu.Lock()
	qualifier, executor := s.readSetQualifier, s.bodyStepExecutor
	s.mu.Unlock()
	readSetEpoch, err := s.checkStepMemoryReadSet(stepCtx, decision.AccountID, sess.Record.GetAgentBinding(), deviceID, ns, ref, ledger, qualifier, now)
	if err != nil {
		return err
	}

	requestDigest, replayed, err := s.replayCommittedBodyStep(stepCtx, decision.AccountID, sess.Record.GetAgentBinding(), ref, stepReqID, req, ledger, canonicalWorking, stream)
	if err != nil {
		return err
	}
	if replayed {
		return nil
	}

	issuedWindow := decodeIssuedWindow(ledger.IssuedToolCallIDsJSON)
	prevStepMAC := ledger.LastStepMAC
	prevCommittedCount := ledger.LastCommittedCount

	settledToolCallIDs, inputIDs, err := s.verifyStepLedgerContinuity(stepCtx, decision.AccountID, ref, req.GetPurpose(), ledger, issuedWindow, canonicalWorking, canonicalKeptTail)
	if err != nil {
		return err
	}

	// 4. Single-owner physical-endpoint admission:
	// Propagate P0/P2 priority & cooperative preemption callback down to ai.Service
	// via context rather than double-acquiring the same physical endpoint bucket.
	isCompaction := req.GetPurpose() == runtimev1.BodyStepPurpose_BODY_STEP_PURPOSE_COMPACTION
	priority := scheduler.PriorityP0Foreground
	if isCompaction {
		priority = scheduler.PriorityP2Background
	}
	endpointKey := s.resolveEndpointKey(sess.Record.GetAgentBinding())

	advisoryBlock := buildUntrustedAdvisoryBlock(req.GetBodyAdvisoryContext())
	budgetTokens := ledger.EffectiveContextBudgetTokens
	if budgetTokens == 0 {
		budgetTokens = defaultContextBudgetToken
	}

	emitter := &bodyStepStreamEmitter{
		captureDeltas: stepReqID != "",
		ctx:           stepCtx,
		stream:        stream,
		budgetTokens:  budgetTokens,
	}

	// Compaction MUST NEVER declare or emit executable tools.
	stepTools := req.GetTools()
	if isCompaction {
		stepTools = nil
	}

	execInput := BodyStepExecutionInput{
		AccountID:           decision.AccountID,
		CallerAppID:         decision.AppID,
		CallerSubject:       decision.RegisteredAppSubject,
		AgentBinding:        sess.Record.GetAgentBinding(),
		WorkSessionRef:      ref,
		Purpose:             req.GetPurpose(),
		EndpointKey:         endpointKey,
		Priority:            priority,
		AdvisoryNonceBlock:  advisoryBlock,
		Tools:               stepTools,
		CanonicalMessages:   canonicalWorking,
		KeptTailMessages:    canonicalKeptTail,
		ContextBudgetTokens: budgetTokens,
	}

	var execResult BodyStepExecutionResult
	if executor != nil {
		execCtx := scheduler.WithExecutionAdmission(stepCtx, priority, stepCancel)
		execCtx = textbehavior.WithToolCallActivityObserver(execCtx, func(act textbehavior.ToolCallActivity) error {
			return emitter.SendToolCallActivity(act)
		})
		execResult, err = executor(execCtx, execInput, emitter)
		if err != nil {
			reason, ok := grpcerr.ExtractReasonCode(err)
			if !ok {
				reason = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
			}
			_ = emitter.send(&runtimev1.BodyStepStreamEvent{
				Payload: &runtimev1.BodyStepStreamEvent_Failed{
					Failed: &runtimev1.BodyStepFailure{
						ReasonCode: reason,
						Message:    err.Error(),
					},
				},
			})
			return err
		}
	} else {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}

	if execResult.ContextBudgetTokens > 0 {
		budgetTokens = execResult.ContextBudgetTokens
	}
	// Merge both executor-returned calls and buffered emitted tool calls so ledger records every issued call.
	allIssuedCalls := append([]*runtimev1.BodyToolCall(nil), execResult.IssuedToolCalls...)
	for _, buffered := range emitter.bufferedToolCalls {
		found := false
		for _, existing := range allIssuedCalls {
			if existing.GetCallId() == buffered.GetCallId() {
				found = true
				break
			}
		}
		if !found {
			allIssuedCalls = append(allIssuedCalls, buffered)
		}
	}

	commitIssuedCalls, doneMsg, err := s.buildStepLedgerCommit(
		ref,
		isCompaction,
		ledger,
		issuedWindow,
		canonicalWorking,
		canonicalKeptTail,
		execResult,
		allIssuedCalls,
		readSetEpoch,
		budgetTokens,
	)
	if err != nil {
		return err
	}
	if isCompaction {
		emitter.bufferedToolCalls = nil
	}

	// Preflight the exact final frames before granting tools or advancing the signed head.
	terminal := make([]*runtimev1.BodyStepStreamEvent, 0, len(commitIssuedCalls)+1)
	for _, call := range commitIssuedCalls {
		terminal = append(terminal, &runtimev1.BodyStepStreamEvent{Payload: &runtimev1.BodyStepStreamEvent_ToolCall{ToolCall: call}})
	}
	terminal = append(terminal, &runtimev1.BodyStepStreamEvent{Payload: &runtimev1.BodyStepStreamEvent_Done{Done: doneMsg}})
	total := emitter.bytesSent
	for i, ev := range terminal {
		ev.EventIndex = emitter.seq + uint32(i+1)
		ev.EffectiveContextBudgetTokens = emitter.budgetTokens
		total += proto.Size(ev)
	}
	if total > bodyStepMaxResponseBytes {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_APP_MESSAGE_PAYLOAD_TOO_LARGE)
	}

	commitErr := s.store.CommitStepLedger(stepCtx, commitStepLedgerInput{
		MemoryReadSet:        execResult.MemoryReadSet,
		Ledger:               ledger,
		OriginalReadEpoch:    originalReadEpoch,
		InputIDs:             inputIDs,
		DeviceID:             deviceID,
		Namespace:            ns,
		CarrierSubject:       decision.RegisteredAppSubject,
		LeaseEpoch:           req.GetLeaseEpoch(),
		SettledToolCallIDs:   settledToolCallIDs,
		NewlyIssuedToolCalls: commitIssuedCalls,
		AssistantText:        execResult.AssistantText,
		PublicDeltas:         emitter.publicDeltas,
		StreamBudget:         emitter.budgetTokens,
		RequestDigest:        requestDigest,
		StepRequestID:        stepReqID,
		PrevStepMAC:          prevStepMAC,
		PrevCommittedCount:   prevCommittedCount,
		Done:                 doneMsg,
		Now:                  s.now().UTC(),
	})
	if errors.Is(commitErr, errLeaseConflict) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}
	if errors.Is(commitErr, errSessionNotFound) {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if errors.Is(commitErr, errBodyNamespaceMismatch) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if errors.Is(commitErr, errTombstoneFence) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_MEMORY_INVALIDATED)
	}
	if errors.Is(commitErr, errSessionConflict) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
	}
	if commitErr != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}

	// Flush executable tool_call frames strictly AFTER the ledger + relational grant transaction commits!
	for _, ev := range terminal {
		if err := emitter.send(ev); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) replayCommittedBodyStep(
	stepCtx context.Context,
	accountID, agentBinding, ref, stepReqID string,
	req *runtimev1.StreamLocalAgentBodyStepRequest,
	ledger *ledgerRecord,
	canonicalWorking []*runtimev1.BodyWorkingMessage,
	stream grpc.ServerStreamingServer[runtimev1.BodyStepStreamEvent],
) (string, bool, error) {
	if stepReqID == "" {
		return "", false, nil
	}
	semantic := proto.Clone(req).(*runtimev1.StreamLocalAgentBodyStepRequest)
	semantic.AgentHandle = agentBinding
	semantic.LeaseEpoch = 0 // A recovering carrier has already proved its new lease.
	encoded, err := (proto.MarshalOptions{Deterministic: true}).Marshal(semantic)
	if err != nil {
		return "", false, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	requestDigest := sha256HexString(string(encoded))
	journal, jErr := s.store.GetStepJournal(stepCtx, accountID, ref, stepReqID)
	if jErr != nil {
		return "", false, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if journal == nil || journal.Done == nil {
		return requestDigest, false, nil
	}
	if journal.RequestDigest != requestDigest || journal.NextStepMAC != ledger.LastStepMAC {
		return "", false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
	}
	prevOK := false
	if journal.PrevCommittedCount == 0 && journal.PrevStepMAC == "" {
		prevOK = true
	} else if len(canonicalWorking) >= journal.PrevCommittedCount {
		expectedPrevMAC := s.computeHMAC([]byte(ref), canonicalizeMessagesBytes(canonicalWorking[:journal.PrevCommittedCount]))
		prevOK = hmac.Equal([]byte(expectedPrevMAC), []byte(journal.PrevStepMAC))
	}
	if !prevOK {
		return "", false, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_LEDGER_INVALID)
	}
	replayEmitter := &bodyStepStreamEmitter{
		ctx:          stepCtx,
		stream:       stream,
		budgetTokens: journal.Done.GetEffectiveContextBudgetTokens(),
	}
	if journal.StreamBudget != 0 {
		replayEmitter.budgetTokens = journal.StreamBudget
	}
	hasText := false
	for _, delta := range journal.PublicDeltas {
		var sendErr error
		if delta.ReasoningSummary {
			sendErr = replayEmitter.SendReasoningSummaryDelta(delta.Text)
		} else {
			hasText = true
			sendErr = replayEmitter.SendTextDelta(delta.Text)
		}
		if sendErr != nil {
			return "", false, sendErr
		}
	}
	if !hasText && journal.AssistantText != "" {
		if err := replayEmitter.SendTextDelta(journal.AssistantText); err != nil {
			return "", false, err
		}
	}
	for _, tc := range journal.ToolCalls {
		if err := replayEmitter.send(&runtimev1.BodyStepStreamEvent{
			Payload: &runtimev1.BodyStepStreamEvent_ToolCall{ToolCall: tc},
		}); err != nil {
			return "", false, err
		}
	}
	if err := replayEmitter.send(&runtimev1.BodyStepStreamEvent{
		Payload: &runtimev1.BodyStepStreamEvent_Done{Done: journal.Done},
	}); err != nil {
		return "", false, err
	}
	return requestDigest, true, nil
}

// Public Body protocol deltas only. Tool-call activity is transient.
type bodyJournalDelta struct {
	Text             string
	ReasoningSummary bool
}

type bodyStepStreamEmitter struct {
	captureDeltas     bool
	publicDeltas      []bodyJournalDelta
	ctx               context.Context
	stream            grpc.ServerStreamingServer[runtimev1.BodyStepStreamEvent]
	budgetTokens      uint32
	seq               uint32
	bytesSent         int
	bufferedToolCalls []*runtimev1.BodyToolCall
}

func (e *bodyStepStreamEmitter) send(ev *runtimev1.BodyStepStreamEvent) error {
	if e.ctx != nil {
		if err := e.ctx.Err(); err != nil {
			return grpcerr.WithReasonCode(codes.DeadlineExceeded, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT)
		}
	}
	e.seq++
	ev.EventIndex = e.seq
	ev.EffectiveContextBudgetTokens = e.budgetTokens
	frameBytes := proto.Size(ev)
	if e.bytesSent+frameBytes > bodyStepMaxResponseBytes {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_APP_MESSAGE_PAYLOAD_TOO_LARGE)
	}
	e.bytesSent += frameBytes
	if err := e.stream.Send(ev); err != nil {
		return err
	}
	if e.captureDeltas {
		switch part := ev.Payload.(type) {
		case *runtimev1.BodyStepStreamEvent_TextDelta:
			e.publicDeltas = append(e.publicDeltas, bodyJournalDelta{Text: part.TextDelta})
		case *runtimev1.BodyStepStreamEvent_ReasoningSummaryDelta:
			e.publicDeltas = append(e.publicDeltas, bodyJournalDelta{Text: part.ReasoningSummaryDelta, ReasoningSummary: true})
		}
	}
	return nil
}

func (e *bodyStepStreamEmitter) SendTextDelta(delta string) error {
	return e.send(&runtimev1.BodyStepStreamEvent{
		Payload: &runtimev1.BodyStepStreamEvent_TextDelta{TextDelta: delta},
	})
}

func (e *bodyStepStreamEmitter) SendReasoningSummaryDelta(delta string) error {
	return e.send(&runtimev1.BodyStepStreamEvent{
		Payload: &runtimev1.BodyStepStreamEvent_ReasoningSummaryDelta{ReasoningSummaryDelta: delta},
	})
}

func (e *bodyStepStreamEmitter) SendToolCallActivity(act textbehavior.ToolCallActivity) error {
	return e.send(&runtimev1.BodyStepStreamEvent{
		Payload: &runtimev1.BodyStepStreamEvent_ToolCallActivity{
			ToolCallActivity: &runtimev1.BodyToolCallActivity{
				CallId:              act.CallID,
				ToolName:            act.ToolName,
				ArgumentsDeltaBytes: uint32(act.ArgumentsDeltaBytes),
				AccumulatedBytes:    uint32(act.AccumulatedBytes),
			},
		},
	})
}

func (e *bodyStepStreamEmitter) SendToolCall(call *runtimev1.BodyToolCall) error {
	if call == nil {
		return nil
	}
	// Buffer executable tool_call frames until the ledger commit succeeds.
	e.bufferedToolCalls = append(e.bufferedToolCalls, call)
	return nil
}
