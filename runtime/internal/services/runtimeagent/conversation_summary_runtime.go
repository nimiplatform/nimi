package runtimeagent

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const publicChatRecentVerbatimTurnLimit = 6
const publicChatConversationSummaryMaxBytes = 6000
const publicChatConversationSummaryInputMaxBytes = 64 * 1024

// publicChatConversationSummaryMaxOutputTokens bounds one summary step. A
// complete summary of a dozen turns alone runs near 500 tokens, and models that
// always think count their reasoning toward the same limit, so at 512 summaries
// stopped mid-sentence and every attempt failed APML validation. The
// 6000-byte summary bound still applies to what is kept.
const publicChatConversationSummaryMaxOutputTokens = 2048

var errPublicChatConversationSummaryUnavailable = errors.New("conversation summary persistence unavailable")

func validatePublicChatConversationSummary(summary *publicChatConversationSummaryState, transcript []publicChatCommittedTranscriptTurn) error {
	return validateConversationSummaryCount(summary, len(transcript))
}
func validateConversationSummaryCount(summary *publicChatConversationSummaryState, count int) error {
	if summary == nil {
		return nil
	}
	attempt := summary.LastAttempt
	if !admittedPublicChatConversationSummaryAttemptStatus(attempt.Status) || attempt.TargetSequenceEnd >= uint64(count) || attempt.AttemptedAt.IsZero() {
		return fmt.Errorf("Runtime conversation summary is invalid")
	}
	valid := summary.LastValid
	if valid != nil && (valid.Revision == 0 || valid.CoveredSequenceStart > valid.CoveredSequenceEnd || valid.CoveredSequenceEnd >= uint64(count) || strings.TrimSpace(valid.Text) == "" || valid.Text != strings.TrimSpace(valid.Text) || len(valid.Text) > publicChatConversationSummaryMaxBytes || valid.GeneratedAt.IsZero() || !validSHA256Hex(valid.RouteCorrelation)) {
		return fmt.Errorf("Runtime conversation summary is invalid")
	}
	if attempt.Status == "ready" {
		if valid == nil || valid.CoveredSequenceEnd != attempt.TargetSequenceEnd {
			return fmt.Errorf("Runtime conversation summary ready attempt has no matching valid summary")
		}
	} else if valid != nil && valid.CoveredSequenceEnd >= attempt.TargetSequenceEnd {
		return fmt.Errorf("Runtime conversation summary failed attempt does not advance the valid summary")
	}
	return nil
}

func admittedPublicChatConversationSummaryAttemptStatus(value string) bool {
	return value == "ready" || value == "failed" || value == "unavailable"
}

type publicChatConversationSummaryJob struct {
	ContextRevision uint64
	Identity        publicChatConversationSummaryIdentity
	LatestTarget    uint64
	Dirty           bool
	Context         context.Context
	Cancel          context.CancelFunc
	Done            chan struct{}
	finishOnce      sync.Once
}

func (job *publicChatConversationSummaryJob) finish() {
	if job == nil {
		return
	}
	job.finishOnce.Do(func() {
		if job.Cancel != nil {
			job.Cancel()
		}
		close(job.Done)
	})
}

// Identity is immutable for the lifetime of one coalesced per-anchor Job.
// A later turn can advance work, but cannot change the Job's account or App.
type publicChatConversationSummaryIdentity struct {
	AgentID          string
	RuntimeSourceRef string
	OwnerUserID      string
	SubjectUserID    string
	CallerAppID      string
}

// Execution is the immutable input/binding carrier for one target attempt.
// Release owns the canonical resolver lease and is transferred exactly once.
type publicChatConversationSummaryExecution struct {
	Input   string
	Binding publicChatExecutionBinding
	Release func()
}

func (execution *publicChatConversationSummaryExecution) release() {
	if execution == nil || execution.Release == nil {
		return
	}
	release := execution.Release
	execution.Release = nil
	release()
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r188
func (s *Service) schedulePublicChatConversationSummary(anchorID string) bool {
	if s == nil {
		return false
	}
	anchorID = strings.TrimSpace(anchorID)
	if anchorID == "" {
		return false
	}

	// Publish Agent-scoped custody before any catalog or provider I/O. This
	// gives termination one cancel/done boundary for resolving and executing.
	s.mu.RLock()
	s.chatSurfaceMu.Lock()
	if s.isClosed() {
		s.chatSurfaceMu.Unlock()
		s.mu.RUnlock()
		return false
	}
	anchor := s.chatAnchors[anchorID]
	targetEnd, due, err := pendingPublicChatConversationSummaryTargetForAnchor(anchor)
	if err != nil {
		s.chatSurfaceMu.Unlock()
		s.mu.RUnlock()
		if s.logger != nil {
			s.logger.Warn("conversation summary target could not be resolved", "status", "failure", "error", err)
		}
		return false
	}
	if !due {
		s.chatSurfaceMu.Unlock()
		s.mu.RUnlock()
		return false
	}
	running := s.chatConversationSummaryJobs[anchorID]
	identity, err := s.capturePublicChatConversationSummaryIdentityLocked(anchor, running)
	if err != nil {
		s.chatSurfaceMu.Unlock()
		s.mu.RUnlock()
		if s.logger != nil {
			s.logger.Warn("conversation summary execution custody could not be captured", "status", "failure", "error", err)
		}
		return false
	}
	if s.chatConversationSummaryJobs == nil {
		s.chatConversationSummaryJobs = make(map[string]*publicChatConversationSummaryJob)
	}
	if running != nil {
		if targetEnd > running.LatestTarget && running.Identity == identity && running.ContextRevision == conversationContextRevision(anchor.ConversationContext) {
			running.LatestTarget = targetEnd
			running.Dirty = true
		}
		s.chatSurfaceMu.Unlock()
		s.mu.RUnlock()
		return false
	}
	lifetime := s.chatAsyncLifecycleCtx
	if lifetime == nil {
		lifetime = context.Background()
	}
	lifetime = runtimeAgentImageActionContext(lifetime, identity.CallerAppID, identity.OwnerUserID)
	lifetime = executionintent.WithRuntimeAccountSubject(lifetime, identity.OwnerUserID)
	jobCtx, cancel := context.WithCancel(lifetime)
	job := &publicChatConversationSummaryJob{
		Identity: identity, LatestTarget: targetEnd, ContextRevision: conversationContextRevision(anchor.ConversationContext),
		Context: jobCtx, Cancel: cancel, Done: make(chan struct{}),
	}
	s.chatConversationSummaryJobs[anchorID] = job
	s.chatAsyncWG.Add(1)
	s.chatSurfaceMu.Unlock()
	s.mu.RUnlock()
	go func() {
		defer s.chatAsyncWG.Done()
		defer job.finish()
		s.runPublicChatConversationSummaryJob(anchorID, job)
	}()
	return true
}

func (s *Service) runPublicChatConversationSummaryJob(anchorID string, job *publicChatConversationSummaryJob) {
	for {
		s.chatSurfaceMu.Lock()
		current := s.chatConversationSummaryJobs[anchorID]
		if current != job {
			s.chatSurfaceMu.Unlock()
			return
		}
		targetEnd := current.LatestTarget
		identity := current.Identity
		current.Dirty = false
		s.chatSurfaceMu.Unlock()

		if err := s.runPublicChatConversationSummaryAttemptAtTarget(job.Context, anchorID, targetEnd, identity, job); err != nil && s.logger != nil {
			s.logger.Warn("conversation summary update did not complete", "status", "failure", "error", err)
		}
		s.chatSurfaceMu.Lock()
		current = s.chatConversationSummaryJobs[anchorID]
		if current != job {
			s.chatSurfaceMu.Unlock()
			return
		}
		latestTarget := current.LatestTarget
		advanced := current.Dirty && latestTarget > targetEnd
		if advanced && !s.isClosed() {
			s.chatSurfaceMu.Unlock()
			continue
		}
		// Publish completion before the map entry disappears. Therefore a
		// terminator that cannot find this Job also cannot outrun its Done edge.
		job.finish()
		delete(s.chatConversationSummaryJobs, anchorID)
		s.chatSurfaceMu.Unlock()
		return
	}
}

// detachAgentPublicChatConversationSummaryJobsLocked removes only the target
// Agent's scheduled summary work. The caller holds chatSurfaceMu after the
// hard-delete transaction commits, cancels the returned Jobs, then waits on
// Done only after releasing Runtime locks.
func (s *Service) detachAgentPublicChatConversationSummaryJobsLocked(localAgentRef string) []*publicChatConversationSummaryJob {
	ref := strings.TrimSpace(localAgentRef)
	if ref == "" || len(s.chatConversationSummaryJobs) == 0 {
		return nil
	}
	jobs := make([]*publicChatConversationSummaryJob, 0, 1)
	for anchorID, job := range s.chatConversationSummaryJobs {
		if job == nil || strings.TrimSpace(job.Identity.AgentID) != ref {
			continue
		}
		delete(s.chatConversationSummaryJobs, anchorID)
		jobs = append(jobs, job)
	}
	return jobs
}

func pendingPublicChatConversationSummaryTargetForAnchor(anchor *publicChatAnchorState) (uint64, bool, error) {
	if anchor == nil {
		return 0, false, nil
	}
	targetEnd, shouldSummarize, err := publicChatConversationSummaryTarget(anchor)
	if err != nil || !shouldSummarize {
		return targetEnd, false, err
	}
	if valid := publicChatLastValidConversationSummary(activeConversationSummary(anchor)); valid != nil && valid.CoveredSequenceEnd >= targetEnd {
		return targetEnd, false, nil
	}
	if state := activeConversationSummary(anchor); state != nil && !state.LastAttempt.AttemptedAt.IsZero() && state.LastAttempt.TargetSequenceEnd >= targetEnd {
		return targetEnd, false, nil
	}
	return targetEnd, true, nil
}

func (s *Service) capturePublicChatConversationSummaryIdentityLocked(anchor *publicChatAnchorState, running *publicChatConversationSummaryJob) (publicChatConversationSummaryIdentity, error) {
	if anchor == nil {
		return publicChatConversationSummaryIdentity{}, fmt.Errorf("conversation summary execution anchor is absent")
	}
	identity := publicChatConversationSummaryIdentity{
		AgentID:          strings.TrimSpace(firstNonEmpty(anchor.LocalAgentRef, anchor.AgentID)),
		RuntimeSourceRef: strings.TrimSpace(anchor.RuntimeSourceRef),
		OwnerUserID:      strings.TrimSpace(anchor.OwnerUserID),
		SubjectUserID:    strings.TrimSpace(anchor.SubjectUserID),
		CallerAppID:      strings.TrimSpace(anchor.CallerAppID),
	}
	if identity.AgentID == "" || identity.RuntimeSourceRef == "" || identity.OwnerUserID == "" || identity.SubjectUserID == "" || identity.CallerAppID == "" || identity.OwnerUserID != identity.SubjectUserID {
		return publicChatConversationSummaryIdentity{}, fmt.Errorf("conversation summary execution custody is invalid")
	}
	entry := s.agents[identity.AgentID]
	agentIdentity := localAgentIdentity{OwnerUserID: identity.OwnerUserID, RuntimeSourceRef: identity.RuntimeSourceRef, LocalAgentRef: identity.AgentID}
	if entry == nil || entry.Agent == nil || validateLocalAgentRecordIdentity(entry.Agent, agentIdentity) != nil || entry.Agent.GetLifecycleStatus() != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE {
		return publicChatConversationSummaryIdentity{}, fmt.Errorf("conversation summary Agent execution custody is not active")
	}
	if running != nil {
		if running.Identity.AgentID != identity.AgentID || running.Identity.RuntimeSourceRef != identity.RuntimeSourceRef || running.Identity.OwnerUserID != identity.OwnerUserID || running.Identity.SubjectUserID != identity.SubjectUserID {
			return publicChatConversationSummaryIdentity{}, fmt.Errorf("conversation summary coalesced execution identity changed")
		}
		identity = running.Identity
	}
	return identity, nil
}

func (s *Service) resolvePublicChatConversationSummaryExecution(ctx context.Context, identity publicChatConversationSummaryIdentity, execution publicChatConversationSummaryExecution) (publicChatConversationSummaryExecution, error) {
	ctx = runtimeAgentImageActionContext(ctx, identity.CallerAppID, identity.OwnerUserID)
	ctx = executionintent.WithRuntimeAccountSubject(ctx, identity.OwnerUserID)
	bindings, err := s.machineExecutionBindingsForCapabilities(ctx, identity.OwnerUserID, runtimeAgentAIConfigCapabilityTextGenerate)
	if err != nil {
		return publicChatConversationSummaryExecution{}, err
	}
	textBinding, ok := bindings[runtimeAgentAIConfigCapabilityTextGenerate]
	if !ok {
		return publicChatConversationSummaryExecution{}, unresolvedSharedAIConfigExecutionBindingError()
	}
	resolved, release, err := s.resolvePublicChatTextExecutionBinding(ctx, identity.OwnerUserID, textBinding, publicChatConversationSummaryResolutionRequest(execution.Input))
	if err != nil {
		return publicChatConversationSummaryExecution{}, err
	}
	cloned := clonePublicChatExecutionBindings(publicChatExecutionBindings{runtimeAgentAIConfigCapabilityTextGenerate: resolved})
	execution.Binding = cloned[runtimeAgentAIConfigCapabilityTextGenerate]
	execution.Release = release
	return execution, nil
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r188
const publicChatConversationSummarySystemPrompt = `Write a short continuity note in the language of the supplied committed conversation. Condense what is needed to continue: each speaker's wishes and choices, relevant context and relationships, conditions, and open questions.
The transcript label user is the visitor; assistant is the character. Keep their statements and intentions separate. Names used to address assistant refer to the character, not the visitor. Input marked "Runtime-admitted follow-up instruction" is a Runtime cue, not a visitor's statement.
Keep claims attributed and preserve conditions and uncertainty without strengthening them. Retained dates, quantities, names, and quoted words keep their original notation. Apply explicit corrections from committed turns; a prior summary is derived context, not independent truth.
Use compact prose rather than a transcript audit, self-check, keyword list, or repeated quotations and explanations. The note should compress the covered turns, not expand them or add commentary.
Return only <message intent="reply" id="conversation-summary">plain text continuity note</message>. The body is plain text with no other tags, cues, or actions.`

func publicChatConversationSummaryResolutionRequest(input string) publicChatTurnRequestPayload {
	return publicChatTurnRequestPayload{
		Messages: []publicChatMessagePayload{
			{Role: "system", Content: publicChatConversationSummarySystemPrompt},
			{Role: "user", Content: strings.TrimSpace(input)},
		},
		MaxOutputTokens: publicChatConversationSummaryMaxOutputTokens,
	}
}

func publicChatConversationSummaryProviderMessages(input string) []*runtimev1.ChatMessage {
	return []*runtimev1.ChatMessage{
		{Role: "system", Content: publicChatConversationSummarySystemPrompt},
		{Role: "user", Content: strings.TrimSpace(input)},
	}
}

func (s *Service) runPublicChatConversationSummaryAttemptAtTarget(ctx context.Context, anchorID string, targetEnd uint64, identity publicChatConversationSummaryIdentity, job *publicChatConversationSummaryJob) error {
	if s == nil {
		return nil
	}
	execution := publicChatConversationSummaryExecution{}
	defer func() { execution.release() }()
	attemptCtx, attemptCancel := context.WithTimeout(ctx, 45*time.Second)
	defer attemptCancel()
	attemptCtx = scheduler.WithExecutionAdmission(attemptCtx, scheduler.PriorityP2Background, attemptCancel)
	s.chatSurfaceMu.Lock()
	anchor := s.chatAnchors[strings.TrimSpace(anchorID)]
	if anchor == nil {
		s.chatSurfaceMu.Unlock()
		return nil
	}
	if job != nil && job.ContextRevision != conversationContextRevision(anchor.ConversationContext) {
		s.chatSurfaceMu.Unlock()
		return context.Canceled
	}
	if targetEnd >= uint64(anchor.transcriptCount()) {
		s.chatSurfaceMu.Unlock()
		return fmt.Errorf("conversation summary target is no longer valid")
	}
	if valid := publicChatLastValidConversationSummary(activeConversationSummary(anchor)); valid != nil && valid.CoveredSequenceEnd >= targetEnd {
		s.chatSurfaceMu.Unlock()
		return nil
	}
	if state := activeConversationSummary(anchor); state != nil && !state.LastAttempt.AttemptedAt.IsZero() && state.LastAttempt.TargetSequenceEnd >= targetEnd {
		s.chatSurfaceMu.Unlock()
		return nil
	}
	revision := conversationContextRevision(anchor.ConversationContext)
	anchorID = anchor.ConversationAnchorID
	input, err := publicChatConversationSummaryInput(anchor, targetEnd)
	s.chatSurfaceMu.Unlock()
	if err != nil {
		if attemptErr := s.commitPublicChatConversationSummaryAttemptForJob(job, anchorID, targetEnd, "failed"); attemptErr != nil {
			return fmt.Errorf("conversation summary input failed (%v) and its typed status could not be persisted: %w", err, attemptErr)
		}
		return err
	}
	execution.Input = input
	resolvedExecution, err := s.resolvePublicChatConversationSummaryExecution(attemptCtx, identity, execution)
	if err != nil {
		attemptStatus := publicChatConversationSummaryAttemptStatusForError(err)
		if attemptErr := s.commitPublicChatConversationSummaryAttemptForJob(job, anchorID, targetEnd, attemptStatus); attemptErr != nil {
			return fmt.Errorf("conversation summary binding failed (%v) and its typed status could not be persisted: %w", err, attemptErr)
		}
		return err
	}
	execution = resolvedExecution
	attemptCtx = withLocalAgentAIObservation(attemptCtx, identity.AgentID, "agent-conversation-summary",
		fmt.Sprintf("%s:%d:%d", anchorID, targetEnd, revision), true)
	summaryText, err := s.executePublicChatConversationSummaryWithExecution(attemptCtx, identity, execution)
	if err == nil {
		err = attemptCtx.Err()
	}
	if err != nil {
		attemptStatus := publicChatConversationSummaryAttemptStatusForError(err)
		if attemptErr := s.commitPublicChatConversationSummaryAttemptForJob(job, anchorID, targetEnd, attemptStatus); attemptErr != nil {
			return fmt.Errorf("conversation summary attempt failed (%v) and its typed status could not be persisted: %w", err, attemptErr)
		}
		return err
	}
	if err := s.commitPublicChatConversationSummaryForJob(job, anchorID, targetEnd, summaryText, execution.Binding.RouteDigest); err != nil {
		attemptStatus := publicChatConversationSummaryAttemptStatusForError(err)
		if attemptErr := s.commitPublicChatConversationSummaryAttemptForJob(job, anchorID, targetEnd, attemptStatus); attemptErr != nil {
			return fmt.Errorf("conversation summary commit failed (%v) and its typed status could not be persisted: %w", err, attemptErr)
		}
		return err
	}
	return nil
}

func publicChatConversationSummaryTarget(anchor *publicChatAnchorState) (uint64, bool, error) {
	if anchor == nil {
		return 0, false, nil
	}
	start, due, err := recentConversationBoundary(anchor)
	if !due || err != nil {
		return 0, false, err
	}
	return anchor.CommittedTranscript[start].Sequence - 1, true, nil
}

func publicChatConversationSummaryInput(anchor *publicChatAnchorState, targetEnd uint64) (string, error) {
	if anchor == nil || targetEnd >= uint64(anchor.transcriptCount()) || targetEnd < anchor.ConversationContext.FirstTurnSequence {
		return "", fmt.Errorf("conversation summary coverage is invalid")
	}
	var builder strings.Builder
	start := anchor.ConversationContext.FirstTurnSequence
	if current := publicChatLastValidConversationSummary(activeConversationSummary(anchor)); current != nil {
		builder.WriteString("Prior sequence-bound summary:\n")
		builder.WriteString(current.Text)
		builder.WriteString("\nNew committed whole turns:\n")
		start = current.CoveredSequenceEnd + 1
	}
	if start > targetEnd {
		return "", fmt.Errorf("conversation summary coverage does not advance continuously")
	}
	for sequence := start; sequence <= targetEnd; sequence++ {
		if sequence < uint64(anchor.transcriptBase) {
			return "", fmt.Errorf("requested summary starts before selected transcript")
		}
		turn := anchor.CommittedTranscript[sequence-uint64(anchor.transcriptBase)]
		userText := publicChatCommittedTranscriptInputText(turn)
		assistantText := turn.AssistantText
		if assistantText == "" {
			assistantText = "[no assistant output was committed for this turn]"
		}
		fmt.Fprintf(&builder, "[turn %d]\nuser=%s\nassistant=%s\n", turn.Sequence, userText, assistantText)
		if builder.Len() > publicChatConversationSummaryInputMaxBytes {
			return "", fmt.Errorf("conversation summary input exceeds bounded capacity")
		}
	}
	return strings.TrimSpace(builder.String()), nil
}

func publicChatConversationSummaryAttemptStatusForError(err error) string {
	if errors.Is(err, errPublicChatConversationSummaryUnavailable) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return "unavailable"
	}
	switch status.Code(err) {
	case codes.Canceled, codes.DeadlineExceeded, codes.Unavailable, codes.ResourceExhausted:
		return "unavailable"
	default:
		return "failed"
	}
}

func publicChatConversationSummaryStreamFailureError(failed *runtimev1.ScenarioStreamFailed) error {
	reason := runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED
	if failed != nil {
		reason = failed.GetReasonCode()
	}
	switch reason {
	case runtimev1.ReasonCode_AI_MODEL_NOT_READY,
		runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
		runtimev1.ReasonCode_AI_STREAM_BROKEN,
		runtimev1.ReasonCode_AI_CONNECTOR_LIMIT_EXCEEDED,
		runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE,
		runtimev1.ReasonCode_AI_LOCAL_SERVICE_UNAVAILABLE,
		runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
		runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		runtimev1.ReasonCode_AGENT_AI_CONFIG_TARGET_UNAVAILABLE,
		runtimev1.ReasonCode_AI_LOCAL_DRIVER_UNAVAILABLE:
		return fmt.Errorf("%w: conversation summary Job failed: %s", errPublicChatConversationSummaryUnavailable, reason)
	default:
		return fmt.Errorf("conversation summary Job failed: %s", reason)
	}
}

func (s *Service) executePublicChatConversationSummaryWithExecution(ctx context.Context, identity publicChatConversationSummaryIdentity, execution publicChatConversationSummaryExecution) (string, error) {
	if strings.TrimSpace(execution.Input) == "" || strings.TrimSpace(identity.OwnerUserID) == "" || strings.TrimSpace(identity.SubjectUserID) == "" || strings.TrimSpace(identity.CallerAppID) == "" {
		return "", fmt.Errorf("conversation summary execution custody is invalid")
	}
	executionCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	executionCtx = executionintent.WithRuntimeAccountSubject(executionCtx, identity.OwnerUserID)
	var output strings.Builder
	var failed *runtimev1.ScenarioStreamFailed
	var completed bool
	var finish runtimev1.FinishReason
	executor := s.currentPublicChatTurnExecutor()
	if _, rejecting := executor.(rejectingPublicChatTurnExecutor); rejecting {
		return "", fmt.Errorf("%w: conversation summary executor is unavailable", errPublicChatConversationSummaryUnavailable)
	}
	err := executor.StreamChatTurn(executionCtx, &PublicChatTurnExecutionRequest{
		AppID: identity.CallerAppID, SubjectUserID: identity.SubjectUserID,
		Messages:             publicChatConversationSummaryProviderMessages(execution.Input),
		ReservedOutputTokens: publicChatConversationSummaryMaxOutputTokens, Binding: execution.Binding,
	}, func(event *runtimev1.StreamScenarioEvent) error {
		if event == nil {
			return nil
		}
		if text := scenarioStreamText(event); text != "" {
			output.WriteString(text)
		}
		if event.GetFailed() != nil {
			failed = event.GetFailed()
		}
		if done := event.GetCompleted(); done != nil {
			completed = true
			finish = done.GetFinishReason()
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if failed != nil {
		return "", publicChatConversationSummaryStreamFailureError(failed)
	}
	if !completed {
		return "", errors.New("conversation summary Job ended without completion")
	}
	// A summary cut off at its output limit is partial even when its APML
	// closes; the prior valid summary stays in place.
	if err := runtimeTaskFinishError("conversation summary", finish); err != nil {
		return "", err
	}
	text, err := parsePublicChatConversationSummaryOutput(output.String())
	if err != nil {
		return "", err
	}
	if len(text) > publicChatConversationSummaryMaxBytes {
		return "", fmt.Errorf("conversation summary output exceeds bounded contract")
	}
	return text, nil
}

func parsePublicChatConversationSummaryOutput(raw string) (string, error) {
	interpreted := interpretPublicChatAPML(raw)
	if interpreted.Err != nil || !interpreted.BodyComplete || interpreted.QuerySeen {
		return "", fmt.Errorf("conversation summary output invalid: incomplete or non-public message")
	}
	// This private task keeps its own exact message-only marker. Public chat
	// identity and optional-cue isolation do not relax summary admission.
	if requirePublicChatAPMLAttrs(interpreted.MessageRoot, "message", "id", "intent") != nil || xmlAttr(interpreted.MessageRoot, "id") != "conversation-summary" {
		return "", fmt.Errorf("conversation summary output invalid: message id must equal conversation-summary")
	}
	structured := interpreted.Envelope
	if interpreted.CuePresent || structured.IntentionSuggested || len(structured.Actions) != 0 {
		return "", fmt.Errorf("conversation summary output invalid: status cues and actions are not admitted")
	}
	text := strings.TrimSpace(structured.Message.Text)
	if text == "" {
		return "", fmt.Errorf("conversation summary output invalid: message text is required")
	}
	return text, nil
}

func (s *Service) commitPublicChatConversationSummary(anchorID string, coveredEnd uint64, text string, routeCorrelation string) error {
	return s.commitPublicChatConversationSummaryForJob(nil, anchorID, coveredEnd, text, routeCorrelation)
}

func (s *Service) commitPublicChatConversationSummaryForJob(job *publicChatConversationSummaryJob, anchorID string, coveredEnd uint64, text string, routeCorrelation string) error {
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()
	if job != nil && s.chatConversationSummaryJobs[strings.TrimSpace(anchorID)] != job {
		return context.Canceled
	}
	anchor := s.chatAnchors[strings.TrimSpace(anchorID)]
	if anchor == nil || coveredEnd >= uint64(anchor.transcriptCount()) {
		return fmt.Errorf("conversation summary commit target changed")
	}
	previous := clonePublicChatConversationSummary(anchor.ConversationSummary)
	if job != nil && job.ContextRevision != conversationContextRevision(anchor.ConversationContext) {
		return context.Canceled
	}
	if valid := publicChatLastValidConversationSummary(activeConversationSummary(anchor)); valid != nil && valid.CoveredSequenceEnd >= coveredEnd {
		return nil
	}
	versionBefore := s.chatSurfaceVersion
	revision := uint64(1)
	if valid := publicChatLastValidConversationSummary(activeConversationSummary(anchor)); valid != nil {
		revision = valid.Revision + 1
	}
	now := time.Now().UTC()
	anchor.ConversationSummary = &publicChatConversationSummaryState{
		ContextRevision: conversationContextRevision(anchor.ConversationContext),
		LastValid: &publicChatConversationSummaryValidState{
			Revision: revision, CoveredSequenceStart: anchor.ConversationContext.FirstTurnSequence, CoveredSequenceEnd: coveredEnd,
			Text: strings.TrimSpace(text), GeneratedAt: now, RouteCorrelation: routeCorrelation,
		},
		LastAttempt: publicChatConversationSummaryAttemptState{
			Status: "ready", TargetSequenceEnd: coveredEnd, AttemptedAt: now,
		},
	}
	if err := validateConversationSummaryCount(anchor.ConversationSummary, anchor.transcriptCount()); err != nil {
		anchor.ConversationSummary = previous
		return err
	}
	if err := s.persistPublicChatSurfaceStateLocked(strings.TrimSpace(anchorID)); err != nil {
		anchor.ConversationSummary = previous
		s.chatSurfaceVersion = versionBefore
		return fmt.Errorf("%w: %v", errPublicChatConversationSummaryUnavailable, err)
	}
	return nil
}

func (s *Service) commitPublicChatConversationSummaryAttempt(anchorID string, coveredEnd uint64, attemptStatus string) error {
	return s.commitPublicChatConversationSummaryAttemptForJob(nil, anchorID, coveredEnd, attemptStatus)
}

func (s *Service) commitPublicChatConversationSummaryAttemptForJob(job *publicChatConversationSummaryJob, anchorID string, coveredEnd uint64, attemptStatus string) error {
	if !admittedPublicChatConversationSummaryAttemptStatus(attemptStatus) || attemptStatus == "ready" {
		return fmt.Errorf("conversation summary attempt status is invalid")
	}
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()
	if job != nil && s.chatConversationSummaryJobs[strings.TrimSpace(anchorID)] != job {
		return context.Canceled
	}
	anchor := s.chatAnchors[strings.TrimSpace(anchorID)]
	if anchor == nil || coveredEnd >= uint64(anchor.transcriptCount()) {
		return fmt.Errorf("conversation summary attempt target changed")
	}
	previous := clonePublicChatConversationSummary(anchor.ConversationSummary)
	if job != nil && job.ContextRevision != conversationContextRevision(anchor.ConversationContext) {
		return context.Canceled
	}
	if valid := publicChatLastValidConversationSummary(activeConversationSummary(anchor)); valid != nil && valid.CoveredSequenceEnd >= coveredEnd {
		return nil
	}
	versionBefore := s.chatSurfaceVersion
	next := clonePublicChatConversationSummary(activeConversationSummary(anchor))
	if next == nil {
		next = &publicChatConversationSummaryState{}
	}
	next.ContextRevision = conversationContextRevision(anchor.ConversationContext)
	next.LastAttempt = publicChatConversationSummaryAttemptState{
		Status: attemptStatus, TargetSequenceEnd: coveredEnd, AttemptedAt: time.Now().UTC(),
	}
	anchor.ConversationSummary = next
	if err := validateConversationSummaryCount(anchor.ConversationSummary, anchor.transcriptCount()); err != nil {
		anchor.ConversationSummary = previous
		return err
	}
	if err := s.persistPublicChatSurfaceStateLocked(strings.TrimSpace(anchorID)); err != nil {
		// LastValid remains the previously committed durable payload, while this
		// bounded attempt is the Runtime-observed truth needed by the next turn.
		// Keep it in the existing anchor state so a continuing persistence outage
		// cannot be misprojected as ready or absent; a later successful surface
		// write will carry it durably without a second persistence truth.
		s.chatSurfaceVersion = versionBefore
		return fmt.Errorf("%w: %v", errPublicChatConversationSummaryUnavailable, err)
	}
	return nil
}

func publicChatLastValidConversationSummary(state *publicChatConversationSummaryState) *publicChatConversationSummaryValidState {
	if state == nil || state.LastValid == nil {
		return nil
	}
	return state.LastValid
}
