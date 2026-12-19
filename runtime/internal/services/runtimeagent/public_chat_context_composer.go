package runtimeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	publicChatContextRuntimePolicyID     = "local-agent-chat-authority"
	publicChatContextRuntimePolicyV1     = "nimi.runtime.local-agent-chat-policy/v1"
	publicChatContextOutputContractID    = "apml-chat-output"
	publicChatContextOutputContractV1    = "nimi.runtime.apml-chat-output/v1"
	publicChatContextDefaultOutputTokens = uint64(1024)
	publicChatHighEffortOutputTokens     = uint64(4096)
	publicChatContextSafetyTokens        = uint64(512)
	publicChatContextAdapterTokens       = uint64(256)
	publicChatCatalogRevisionHashDomain  = "nimi.runtime.agent-context-catalog-revision/v1\x00"
)

// publicChatTranscriptAttachmentMarker is the model-context representation of
// a committed user attachment message whose text is empty. It is truthful
// (the user did send an image) and carries no artifact bytes or identity.
const publicChatTranscriptAttachmentMarker = "[The user sent an image attachment.]"

type publicChatContextCompositionError struct {
	cause   error
	summary *runtimev1.AgentTurnContextSummary
}

func (e *publicChatContextCompositionError) Error() string {
	if e == nil || e.cause == nil {
		return "runtime LocalAgent context composition failed"
	}
	return e.cause.Error()
}

func (e *publicChatContextCompositionError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}

func (r publicChatRuntime) composePublicChatTurnContext(
	ctx context.Context,
	session publicChatAnchorState,
	turn publicChatTurnState,
	req publicChatTurnRequestPayload,
) (*agentTurnContextCompilation, error) {
	return r.composePublicChatTurnContextWithRecall(ctx, session, turn, req, nil)
}

func (r publicChatRuntime) composePublicChatTurnContextWithRecall(
	ctx context.Context,
	session publicChatAnchorState,
	turn publicChatTurnState,
	req publicChatTurnRequestPayload,
	privateRecall *agentTurnPrivateRecallInput,
) (*agentTurnContextCompilation, error) {

	instruction := publicChatAPMLOutputContractPrompt(turn.AvailableActions)
	if privateRecall != nil || session.ConversationContext.OmitSupplementalContext {
		instruction = publicChatAPMLFinalOutputContractPrompt(turn.AvailableActions)
	}
	if session.ConversationContext.OmitSupplementalContext {
		instruction = strings.Replace(instruction, publicChatRoundTwoFinalOnlyPrompt, "- Supplemental recall is disabled for this Conversation. Answer from the provided context; do not emit a query or claim a lookup occurred.", 1)
	}
	if saved := r.svc.savedSelfIntention(session.ConversationAnchorID, turn.TurnID); saved != nil {
		// Replay the established owner result, not a source-derived explanation
		// captured before Memory or Conversation selection changed.
		result := *saved
		result.Confirmation = ""
		raw, _ := json.Marshal(&result)
		instruction += "\nOriginal Runtime self-intention result: " + string(raw) + ". Restate this result truthfully without proposing or replaying a change."
	}

	if req.proactiveClaim != nil {
		purpose, _ := json.Marshal(req.proactiveClaim.Purpose)
		instruction += "\nRuntime is delivering a DUE expression now, not asking you to configure a future task. Execute this expression in the reply now: " + string(purpose) + ". Do not repeat an earlier user's scheduling request, confirm a schedule, or promise to do this later. For a greeting, greet now; for completion, report the actual completed activity now. No new controls, tools or external effects. Return only the present-tense/past-completion <message>."
	}
	return r.composeLocalAgentTurnContextWithRecall(
		ctx,
		session,
		turn,
		req,
		agentTurnOutputContractInput{
			ContractID:  publicChatContextOutputContractID,
			Version:     publicChatContextOutputContractV1,
			Instruction: instruction,
		},
		publicChatAgentTurnCapabilities(turn.AvailableActions),
		privateRecall,
	)
}

func (r publicChatRuntime) composeLocalAgentTurnContext(
	ctx context.Context,
	session publicChatAnchorState,
	turn publicChatTurnState,
	req publicChatTurnRequestPayload,
	outputContract agentTurnOutputContractInput,
	capabilities []agentTurnCapabilityInput,
) (*agentTurnContextCompilation, error) {
	return r.composeLocalAgentTurnContextWithRecall(ctx, session, turn, req, outputContract, capabilities, nil)
}

func (r publicChatRuntime) composeLocalAgentTurnContextWithRecall(
	ctx context.Context,
	session publicChatAnchorState,
	turn publicChatTurnState,
	req publicChatTurnRequestPayload,
	outputContract agentTurnOutputContractInput,
	capabilities []agentTurnCapabilityInput,
	privateRecall *agentTurnPrivateRecallInput,
) (*agentTurnContextCompilation, error) {
	if r.svc == nil {
		return nil, newPublicChatContextCompositionError(session, turn, nil,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_SOURCE_NOT_MATERIALIZED,
			status.Error(codes.FailedPrecondition, "Runtime LocalAgent turn source view is unavailable"))
	}
	source, found := r.svc.turnSourceView(session.LocalAgentRef)
	if !found {
		return nil, newPublicChatContextCompositionError(session, turn, nil,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_SOURCE_NOT_MATERIALIZED,
			status.Error(codes.FailedPrecondition, "Runtime LocalAgent compact source view is not materialized"))
	}
	if source.WorldTimeDecodeFailure != "" {
		return nil, newPublicChatContextCompositionError(session, turn, &source, runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_SOURCE_SNAPSHOT_INVALID, status.Error(codes.FailedPrecondition, "LocalAgent world time model is invalid; rematerialize its source"))
	}
	if source.LocalAgentRef != session.LocalAgentRef || source.LocalAgentRef != session.AgentID {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_SOURCE_SNAPSHOT_INVALID,
			status.Error(codes.DataLoss, "Runtime LocalAgent turn source identity mismatch"))
	}
	optionalCtx, cancelOptional := context.WithTimeout(ctx, publicChatOptionalContextBudget)
	defer cancelOptional()
	var memory []agentTurnMemoryInput
	var memoryReadSet cognitionmemory.MemoryReadSet
	var err error
	if !session.ConversationContext.OmitSupplementalContext {
		memory, memoryReadSet, err = r.loadPublicChatCognitionMemoryInputs(optionalCtx, session, req)
	} else {
		privateRecall = nil
	}
	if err != nil {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID,
			status.Error(codes.DataLoss, err.Error()))
	}
	relationships := []agentTurnRelationshipInput{}
	history := session.executionHistory
	if history == nil {
		history = captureConversationHistory(session)
	}
	transcript, conversationSummary, err := history.pairs, history.summary, history.err
	if err != nil {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID, status.Error(codes.DataLoss, err.Error()))
	}
	currentTurn, err := publicChatAgentTurnCurrentInput(req.Messages, req.resolvedAttachments)
	if err != nil {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID,
			err)
	}

	cognition := agentTurnCognitionInput{AdapterStatus: "not_requested", SelectionStatus: "not_requested"}
	if !session.ConversationContext.OmitSupplementalContext {
		cognition = r.retrievePublicChatSourceCognition(ctx, session, source, currentTurn, transcript, conversationSummary, relationships, turn.AvailableActions)
	}
	catalogDigest, err := hashSourceMaterializationDomainJCS(publicChatCatalogRevisionHashDomain, struct {
		CatalogRevision string `json:"catalogRevision"`
		ModelRevision   string `json:"modelRevision"`
		ProviderID      string `json:"providerId"`
	}{session.Binding.CatalogRevision, session.Binding.ModelRevision, session.Binding.ProviderID})
	if err != nil {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID,
			grpcerr.WrapWithReasonCode(
				codes.Internal,
				runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED,
				err,
				grpcerr.ReasonOptions{Message: "Runtime LocalAgent catalog revision digest failed"},
			))
	}
	budget, err := publicChatContextBudget(session.Binding, turn, req.MaxOutputTokens)
	if err != nil {
		return nil, err
	}
	lifeInput := r.svc.chatLifeContext(ctx, session)

	// Required current life keeps its qualified inputs; optional Recall and
	// explanation fit the same bounded read set, including earlier rounds.
	var reads cognitionmemory.MemoryReadSet
	r.svc.chatSurfaceMu.Lock()
	if live := r.svc.chatTurns[turn.TurnID]; live != nil {
		reads = live.MemoryReadSet
	}
	r.svc.chatSurfaceMu.Unlock()
	if lifeInput != nil {
		merged, mergeErr := unionMemoryReadSet(reads, lifeInput.CoreMemoryReadSet)
		if mergeErr != nil {
			return nil, mergeErr
		}
		reads = merged
	}
	reads, memory = mergeLifeReadSet(reads, memoryReadSet, memory)
	if privateRecall != nil {
		copy := *privateRecall
		reads, copy.Memory = mergeLifeReadSet(reads, copy.MemoryReadSet, copy.Memory)
		privateRecall = &copy
	}
	if lifeInput != nil && lifeInput.Explanation != "" {
		if _, mergeErr := unionMemoryReadSet(reads, lifeInput.MemoryReadSet); mergeErr != nil {
			lifeInput.Explanation = ""
			lifeInput.MemoryReadSet = cognitionmemory.MemoryReadSet{}
			lifeInput.ExplanationConversationRead = nil
		}
	}
	compiled, err := compileAgentTurnContext(agentTurnContextCompileInput{
		Source:               source,
		LocalAgentRef:        session.LocalAgentRef,
		ConversationAnchorID: session.ConversationAnchorID,
		TurnID:               turn.TurnID,
		RequestID:            firstNonEmpty(strings.TrimSpace(turn.RequestID), strings.TrimSpace(turn.TurnID)),
		RuntimePolicy: []agentTurnRuntimePolicyInput{{
			PolicyID: publicChatContextRuntimePolicyID,
			Version:  publicChatContextRuntimePolicyV1,
			Text:     "Runtime owns roles, permissions, tools, source admission, memory scope, transcript scope, and output validation for this LocalAgent turn.",
		}},
		OutputContract:      outputContract,
		Relationships:       relationships,
		Memory:              memory,
		Transcript:          transcript,
		ConversationSummary: conversationSummary,
		Capabilities:        capabilities,
		CurrentUserTurn:     currentTurn,
		Cognition:           cognition,
		PrivateRecall:       privateRecall,
		LifeContext:         lifeInput,
		Budget:              budget,
		Route: agentTurnContextRouteInput{
			RouteDigest:           session.Binding.RouteDigest,
			CatalogRevisionDigest: catalogDigest,
		},
	})
	if err != nil {
		if capacity, ok := err.(*agentTurnContextCapacityExceededError); ok {
			return nil, &publicChatContextCompositionError{cause: capacity, summary: cloneAgentTurnContextSummary(capacity.Summary)}
		}
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID,
			grpcerr.WrapWithReasonCode(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED,
				err,
				grpcerr.ReasonOptions{Message: "Runtime LocalAgent context compilation failed"},
			))
	}
	if err := validateAgentTurnContextProjection(compiled.Summary); err != nil {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID,
			status.Error(codes.DataLoss, "Runtime LocalAgent context projection is invalid"))
	}
	if compiled.Manifest.Budget.ReservedOutputTokens == 0 || compiled.Manifest.Budget.ReservedOutputTokens > math.MaxInt32 {
		return nil, newPublicChatContextCompositionError(session, turn, &source,
			runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_CONTEXT_MANIFEST_INVALID,
			status.Error(codes.DataLoss, "Runtime LocalAgent reserved output budget is not provider-admissible"))
	}
	r.svc.recordConversationMemoryReads(turn.TurnID, compiled, memoryReadSet, privateRecall, lifeInput, session, conversationSummary)
	return compiled, nil
}

// Use the same immutable defaults as text execution, including on the
// private recall round. Never promote them to request or session overrides.
func publicChatContextBudget(binding publicChatExecutionBinding, turn publicChatTurnState, maxTokens int32) (agentTurnContextBudgetInput, error) {
	reasoning := turn.Reasoning
	text := binding.CapabilityContract == runtimeAgentAIConfigCapabilityTextGenerate
	if text {
		defaults := binding.ExecutionIntent.Defaults
		if reasoning == nil {
			slot, err := aiconfig.ReasoningDefault(defaults)
			if err != nil {
				return agentTurnContextBudgetInput{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
			}
			if slot != nil {
				reasoning = &publicChatReasoningConfig{Activation: slot.GetActivation(), Effort: slot.GetEffort()}
			}
		}
		if maxTokens == 0 {
			for _, key := range []string{"max_tokens", "maxTokens"} {
				if field, ok := defaults.GetFields()[key]; ok {
					value := field.GetNumberValue()
					if value < 1 || value > math.MaxInt32 || math.Trunc(value) != value {
						return agentTurnContextBudgetInput{}, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
					}
					maxTokens = int32(value)
					break
				}
			}
		}
	}
	output := publicChatContextDefaultOutputTokens
	if maxTokens > 0 {
		output = uint64(maxTokens)
	}
	budget := agentTurnContextBudgetInput{
		ContextWindowTokens:     binding.ContextWindowTokens,
		ReservedOutputTokens:    output,
		ReservedReasoningTokens: publicChatReasoningReserveTokens(reasoning, output),
		ReservedSafetyTokens:    publicChatContextSafetyTokens,
		ReservedAdapterTokens:   publicChatContextAdapterTokens,
	}
	// Some targets charge reasoning to the same output allowance as
	// visible text. Only explicitly high foreground efforts opt into growth.
	if text && maxTokens == 0 && budget.ReservedReasoningTokens > 0 && (turn.Origin == publicChatTurnOriginUser || turn.Origin == publicChatTurnOriginApp) {
		switch reasoning.Effort {
		case runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH, runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH, runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM:
			budget.preferredReasoningOutputTokens = publicChatHighEffortOutputTokens
		}
	}
	return budget, nil
}

func publicChatReasoningReserveTokens(reasoning *publicChatReasoningConfig, reservedOutput uint64) uint64 {
	if reasoning == nil || reasoning.Activation == runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED || reasoning.Activation == runtimev1.ReasoningActivation_REASONING_ACTIVATION_UNSPECIFIED {
		return 0
	}
	if reasoning.ExactBudgetTokens > 0 {
		return uint64(reasoning.ExactBudgetTokens)
	}
	// A provider-admitted reasoning mode without an explicit token budget is
	// still capacity-bearing. Reuse this turn's captured output upper bound as
	// the conservative reserve instead of inventing a provider-independent
	// default.
	return reservedOutput
}

func newPublicChatContextCompositionError(
	session publicChatAnchorState,
	turn publicChatTurnState,
	source *localAgentTurnSourceViewV1,
	reason runtimev1.AgentContextProjectionReasonCode,
	cause error,
) *publicChatContextCompositionError {
	summary := &runtimev1.AgentTurnContextSummary{
		SchemaVersion:        runtimev1.AgentTurnContextSummarySchemaVersion_AGENT_TURN_CONTEXT_SUMMARY_SCHEMA_VERSION_V2,
		Ready:                false,
		State:                runtimev1.AgentTurnContextState_AGENT_TURN_CONTEXT_STATE_INVALID,
		ReasonCode:           reason,
		LocalAgentRef:        strings.TrimSpace(session.LocalAgentRef),
		ConversationAnchorId: strings.TrimSpace(session.ConversationAnchorID),
		TurnId:               strings.TrimSpace(turn.TurnID),
	}
	if reason == runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_SOURCE_NOT_MATERIALIZED {
		summary.State = runtimev1.AgentTurnContextState_AGENT_TURN_CONTEXT_STATE_NOT_COMPOSED
	}
	if source != nil {
		summary.SourceSnapshotHash = source.SnapshotHash
		summary.SourceRef = sourceMaterializationProtoRefV3(source.SourceRef)
		summary.WorldContentHash = source.WorldContentHash
		summary.MaterializationContextHash = source.MaterializationContextHash
	}
	return &publicChatContextCompositionError{cause: cause, summary: summary}
}

type admittedConversationHistory struct {
	pairs   []agentTurnTranscriptPairInput
	summary *agentTurnConversationSummaryInput
	err     error
}

func captureConversationHistory(session publicChatAnchorState) *admittedConversationHistory {
	pairs, err := publicChatAgentTurnTranscriptInput(session)
	if err != nil {
		return &admittedConversationHistory{err: err}
	}
	summary, err := publicChatAgentTurnConversationSummaryInput(session, pairs)
	return &admittedConversationHistory{pairs: pairs, summary: summary, err: err}
}

// Locate the start of the most recent complete pairs without materializing
// older inputs. A stale or failed summary may still require the whole gap.
func recentConversationBoundary(session *publicChatAnchorState) (int, bool, error) {
	count := len(session.CommittedTranscript)
	if err := validateConversationContextSelection(session.ConversationContext, session.transcriptCount()); err != nil {
		return 0, false, err
	}
	first := max(0, int(session.ConversationContext.FirstTurnSequence)-session.transcriptBase)
	start, n := count, 0
	for i := count - 1; i >= first; i-- {
		if session.CommittedTranscript[i].AssistantText == "" {
			continue
		}
		if n == publicChatRecentVerbatimTurnLimit {
			return start, true, nil
		}
		start = i
		n++
	}
	return first, false, nil
}

func publicChatAgentTurnTranscriptInput(session publicChatAnchorState) ([]agentTurnTranscriptPairInput, error) {
	start, due, err := recentConversationBoundary(&session)
	if err != nil {
		return nil, err
	}
	first := max(0, int(session.ConversationContext.FirstTurnSequence)-session.transcriptBase)
	summary := activeConversationSummary(&session)
	valid := publicChatLastValidConversationSummary(summary)
	expand := summary != nil && summary.LastAttempt.Status != "ready" && valid != nil
	if due {
		targetEnd := session.CommittedTranscript[start].Sequence - 1
		covered := summary != nil && !summary.LastAttempt.AttemptedAt.IsZero() && summary.LastAttempt.TargetSequenceEnd >= targetEnd
		if !covered {
			if valid == nil {
				start = first
			} else {
				expand = true
			}
		}
	}
	if expand && valid.CoveredSequenceEnd < uint64(session.transcriptBase+start) {
		start = max(first, int(valid.CoveredSequenceEnd)+1-session.transcriptBase)
	}
	return conversationTranscriptPairs(session.CommittedTranscript, start, session.transcriptBase)
}

func conversationTranscriptPairs(turns []publicChatCommittedTranscriptTurn, start, base int) ([]agentTurnTranscriptPairInput, error) {
	pairs := make([]agentTurnTranscriptPairInput, 0, len(turns)-start)
	for i := start; i < len(turns); i++ {
		if err := validateCommittedConversationTurn(turns[i], uint64(base+i)); err != nil {
			return nil, err
		}
		if pair, ok := publicChatCommittedTranscriptPair(turns[i]); ok {
			pairs = append(pairs, pair)
		}
	}
	return pairs, nil
}

func publicChatCommittedTranscriptPair(turn publicChatCommittedTranscriptTurn) (agentTurnTranscriptPairInput, bool) {
	// A feature-mismatch turn may commit only a user attachment. It cannot
	// become a paired model input without an actual committed answer.
	if strings.TrimSpace(turn.AssistantText) == "" {
		return agentTurnTranscriptPairInput{}, false
	}
	return agentTurnTranscriptPairInput{
		TurnID:        turn.TurnID,
		Sequence:      turn.Sequence,
		UserText:      publicChatCommittedTranscriptInputText(turn),
		AssistantText: turn.AssistantText,
	}, true
}

func publicChatCommittedTranscriptInputText(turn publicChatCommittedTranscriptTurn) string {
	inputText := turn.InputText
	if turn.InputQuote != nil {
		inputText = conversationQuoteContext(turn.InputQuote) + "\n\n" + inputText
	}
	if isProactiveOrigin(turn.Origin) {
		inputText = "Runtime-admitted follow-up instruction: " + inputText
	}
	if inputText == "" && turn.InputAttachment != nil {
		// The attachment bytes never re-enter later provider contexts (a
		// route without vision would otherwise be poisoned by history);
		// the model sees this truthful marker while the app-facing
		// projection keeps the real media kind + artifact reference.
		inputText = publicChatTranscriptAttachmentMarker
	}
	return inputText
}

func publicChatAgentTurnConversationSummaryInput(session publicChatAnchorState, transcript []agentTurnTranscriptPairInput) (*agentTurnConversationSummaryInput, error) {
	summary := activeConversationSummary(&session)
	if summary == nil {
		return nil, nil
	}
	if err := validateConversationSummaryCount(summary, session.transcriptCount()); err != nil {
		return nil, err
	}
	input := &agentTurnConversationSummaryInput{Status: summary.LastAttempt.Status}
	valid := publicChatLastValidConversationSummary(summary)
	if valid != nil {
		input.Revision = valid.Revision
		input.CoveredSequenceStart = valid.CoveredSequenceStart
		input.CoveredSequenceEnd = valid.CoveredSequenceEnd
		if len(transcript) == 0 || valid.CoveredSequenceEnd >= transcript[0].Sequence {
			return nil, fmt.Errorf("conversation summary overlaps recent transcript")
		}
		if expected, ok := publicChatFirstEligibleSequenceAfter(session.CommittedTranscript, valid.CoveredSequenceEnd); ok && transcript[0].Sequence != expected {
			input.Status = "unavailable"
			return input, nil
		}
		if summary.LastAttempt.Status == "ready" && valid.CoveredSequenceEnd+1 != transcript[0].Sequence {
			input.Status = "unavailable"
			return input, nil
		}
		input.Text = valid.Text
		input.RouteCorrelation = valid.RouteCorrelation
	}
	return input, nil
}

func publicChatFirstEligibleSequenceAfter(transcript []publicChatCommittedTranscriptTurn, sequence uint64) (uint64, bool) {
	if len(transcript) == 0 || sequence >= transcript[len(transcript)-1].Sequence {
		return 0, false
	}
	for _, turn := range transcript[max(0, int(sequence)+1-int(transcript[0].Sequence)):] {
		if strings.TrimSpace(turn.AssistantText) != "" {
			return turn.Sequence, true
		}
	}
	return 0, false
}

func publicChatAgentTurnCurrentInput(messages []publicChatMessagePayload, attachments []publicChatResolvedAttachment) (agentTurnCurrentUserInput, error) {
	if len(messages) != 1 {
		return agentTurnCurrentUserInput{}, status.Error(codes.InvalidArgument, "Runtime LocalAgent turn requires exactly one current input")
	}
	role := strings.TrimSpace(messages[0].Role)
	if role != "user" && role != publicChatInternalFollowUpInstructionRole {
		return agentTurnCurrentUserInput{}, status.Error(codes.InvalidArgument, "Runtime LocalAgent current input role is not admitted")
	}
	text := strings.TrimSpace(messages[0].Content)
	if text == "" && len(attachments) == 0 {
		return agentTurnCurrentUserInput{}, status.Error(codes.InvalidArgument, "Runtime LocalAgent current input is empty")
	}
	if role == publicChatInternalFollowUpInstructionRole {
		if len(attachments) > 0 {
			return agentTurnCurrentUserInput{}, status.Error(codes.InvalidArgument, "Runtime LocalAgent follow-up input must not carry attachments")
		}
		text = "Runtime-admitted follow-up instruction: " + text
	}
	media := make([]agentTurnContextMedia, 0, len(attachments))
	for _, attachment := range attachments {
		// The artifact store record mime fixed at admission is the only
		// trusted mime; the caller display hint is admitted only when it is a
		// well-formed opaque media identity, otherwise the artifact id is the
		// media identity.
		mediaID := attachment.ArtifactID
		if isAgentTurnContextOpaqueRef(attachment.DisplayName) {
			mediaID = attachment.DisplayName
		}
		media = append(media, agentTurnContextMedia{
			MediaID:     mediaID,
			Kind:        "image",
			MIMEType:    attachment.MimeType,
			ArtifactRef: attachment.ArtifactID,
		})
	}
	return agentTurnCurrentUserInput{Text: text, Media: media, Quote: clonePublicChatQuote(messages[0].quote)}, nil
}

func publicChatAgentTurnCapabilities(actions publicChatAvailableActions) []agentTurnCapabilityInput {
	capability := agentTurnCapabilityInput{
		CapabilityID: "image-generation",
		Kind:         "image",
		Version:      "nimi.runtime.local-agent-image-capability/v1",
	}
	switch actions.ImageGenerate {
	case publicChatImageActionAvailable:
		capability.Description = "Image generation is configured and ready for an admitted APML image action."
		capability.Authorized = true
		capability.Ready = true
	case publicChatImageActionUnavailable:
		capability.Description = "Image generation is configured but its Runtime route is unavailable."
		capability.Authorized = true
	default:
		capability.Description = "Image generation is not configured for this LocalAgent."
	}
	return []agentTurnCapabilityInput{capability}
}

func publicChatAgentTurnProviderMessages(input []agentTurnProviderMessage) []*runtimev1.ChatMessage {
	out := make([]*runtimev1.ChatMessage, 0, len(input))
	for _, message := range input {
		item := &runtimev1.ChatMessage{Role: message.Role, Content: message.Content}
		// Typed multipart input carries both the question and its image. Base
		// Drivers may correctly select Parts instead of the legacy Content field.
		if len(message.Media) > 0 && message.Content != "" {
			item.Content = ""
			item.Parts = append(item.Parts, &runtimev1.ChatContentPart{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_TEXT, Content: &runtimev1.ChatContentPart_Text{Text: message.Content}})
		}
		for _, media := range message.Media {
			item.Parts = append(item.Parts, &runtimev1.ChatContentPart{
				Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF,
				Content: &runtimev1.ChatContentPart_ArtifactRef{ArtifactRef: &runtimev1.ChatContentArtifactRef{
					ArtifactId:  media.ArtifactRef,
					MimeType:    media.MIMEType,
					DisplayName: media.MediaID,
				}},
			})
		}
		out = append(out, item)
	}
	return out
}
