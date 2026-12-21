package runtimeagent

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const (
	publicChatTurnStatusAccepted    = "accepted"
	publicChatTurnStatusStarted     = "started"
	publicChatTurnStatusStreaming   = "streaming"
	publicChatTurnStatusCommitted   = "committed"
	publicChatTurnStatusCompleted   = "completed"
	publicChatTurnStatusFailed      = "failed"
	publicChatTurnStatusInterrupted = "interrupted"
)

type publicChatTurnProjectionState struct {
	TurnID            string
	StreamID          string
	Status            string
	TraceID           string
	StreamSequence    uint64
	TimelineStartedAt time.Time
	Origin            string
	ChainID           string
	FollowUpDepth     int
	MaxFollowUpTurns  int
	SourceTurnID      string
	SourceActionID    string
	ModelResolved     string
	RouteDecision     runtimev1.RoutePolicy
	OutputObserved    bool
	ReasoningObserved bool
	MessageID         string
	AssistantText     string
	Structured        *publicChatStructuredEnvelope
	FollowUp          *publicChatFollowUpOutcome
	ContextSummary    *runtimev1.AgentTurnContextSummary
	FinishReason      string
	StreamSimulated   bool
	Usage             *runtimev1.UsageStats
	ReasonCode        runtimev1.ReasonCode
	// ReasonCodeToken, when set, is the exact reason code string projected to
	// consumers in place of the enum label (e.g. the typed
	// turn-attachment-route-vision-unsupported failure of
	// rule.nimi.runtime.agent-participation.r174).
	ReasonCodeToken  string
	ActionHint       string
	Message          string
	ActionStatus     string
	ActionReasonCode runtimev1.ReasonCode
	ActionMessage    string
	UpdatedAt        time.Time
}

func newPublicChatTurnProjection(turn *publicChatTurnState) *publicChatTurnProjectionState {
	if turn == nil {
		return nil
	}
	return &publicChatTurnProjectionState{
		TurnID:            turn.TurnID,
		StreamID:          turn.StreamID,
		Status:            publicChatTurnStatusAccepted,
		TimelineStartedAt: turn.TimelineStartedAt,
		Origin:            firstNonEmpty(strings.TrimSpace(turn.Origin), publicChatTurnOriginUser),
		ChainID:           strings.TrimSpace(turn.ChainID),
		FollowUpDepth:     turn.FollowUpDepth,
		MaxFollowUpTurns:  turn.MaxFollowUpTurns,
		SourceTurnID:      strings.TrimSpace(turn.SourceTurnID),
		SourceActionID:    strings.TrimSpace(turn.SourceActionID),
		UpdatedAt:         time.Now().UTC(),
	}
}

func clonePublicChatTurnProjectionState(input *publicChatTurnProjectionState) *publicChatTurnProjectionState {
	if input == nil {
		return nil
	}
	out := *input
	out.Structured = clonePublicChatStructuredEnvelope(input.Structured)
	out.FollowUp = clonePublicChatFollowUpOutcome(input.FollowUp)
	out.ContextSummary = cloneAgentTurnContextSummary(input.ContextSummary)
	if input.Usage != nil {
		out.Usage = proto.Clone(input.Usage).(*runtimev1.UsageStats)
	}
	return &out
}

func cloneAgentTurnContextSummary(input *runtimev1.AgentTurnContextSummary) *runtimev1.AgentTurnContextSummary {
	if input == nil {
		return nil
	}
	return proto.Clone(input).(*runtimev1.AgentTurnContextSummary)
}

// commitPublicChatTurnTranscript appends the current user message and its
// committed assistant response as one Runtime-owned transcript turn.
// Request-carried history is never admitted here.
func (s *Service) commitPublicChatTurnTranscript(anchorID string, currentUser *runtimev1.ChatMessage, assistantText string) error {
	return s.commitPublicChatTurnTranscriptForTurn(anchorID, "", currentUser, assistantText)
}

func (s *Service) commitPublicChatTurnTranscriptForTurn(anchorID string, turnID string, currentUser *runtimev1.ChatMessage, assistantText string) error {
	return s.commitPublicChatTurnTranscriptForTurnWithProjection(context.Background(), anchorID, turnID, currentUser, assistantText, nil)
}

func (s *Service) commitPublicChatTurnTranscriptForTurnWithProjection(
	commitContext context.Context,
	anchorID string,
	turnID string,
	currentUser *runtimev1.ChatMessage,
	assistantText string,
	finalizeProjection func(*publicChatTurnProjectionState),
) error {
	if strings.TrimSpace(anchorID) == "" || !validRuntimeOwnedCurrentUserMessage(currentUser) || strings.TrimSpace(assistantText) == "" {
		return status.Error(codes.InvalidArgument, "committed transcript requires anchor, current user, and assistant text")
	}
	origin := publicChatTurnOriginUser
	s.chatSurfaceMu.Lock()
	if turn := s.chatTurns[turnID]; turn != nil && turn.Origin == publicChatTurnOriginApp {
		origin = publicChatTurnOriginApp
	}
	s.chatSurfaceMu.Unlock()
	return s.commitPublicChatTranscriptTurn(
		commitContext,
		anchorID,
		turnID,
		origin,
		currentUser.GetContent(),
		publicChatCommittedAttachmentFromMessage(currentUser),
		assistantText,
		finalizeProjection,
	)
}

func (s *Service) commitPublicChatFollowUpTranscript(anchorID string, turnID string, instruction string, assistantText string) error {
	return s.commitPublicChatFollowUpTranscriptWithProjection(context.Background(), anchorID, turnID, instruction, assistantText, nil)
}

func (s *Service) commitPublicChatFollowUpTranscriptWithProjection(
	commitContext context.Context,
	anchorID string,
	turnID string,
	instruction string,
	assistantText string,
	finalizeProjection func(*publicChatTurnProjectionState),
) error {
	if strings.TrimSpace(anchorID) == "" || strings.TrimSpace(turnID) == "" || strings.TrimSpace(instruction) == "" || strings.TrimSpace(assistantText) == "" {
		return status.Error(codes.InvalidArgument, "committed follow-up transcript requires anchor, turn, instruction, and assistant text")
	}
	origin := publicChatTurnOriginFollowUp
	s.chatSurfaceMu.Lock()
	if turn := s.chatTurns[turnID]; turn != nil && isProactiveOrigin(turn.Origin) {
		origin = turn.Origin
	}
	s.chatSurfaceMu.Unlock()
	return s.commitPublicChatTranscriptTurn(
		commitContext,
		anchorID,
		turnID,
		origin,
		instruction,
		nil,
		assistantText,
		finalizeProjection,
	)
}

// commitPublicChatTranscriptTurn is the irreversible Runtime turn boundary.
// It appends the canonical transcript record and, for live turns, installs the
// committed-message projection in one chatSurfaceMu-serialized durable
// transaction. The turn remains active while independent post-turn work runs;
// terminal projection is installed only when the reservation is released.
// Any capture or SQLite failure restores the exact pre-commit in-memory state;
// callers may then classify the still-uncommitted turn as failed.
func (s *Service) commitPublicChatTranscriptTurn(
	commitContext context.Context,
	anchorID string,
	turnID string,
	origin string,
	inputText string,
	inputAttachment *publicChatCommittedTranscriptAttachment,
	assistantText string,
	finalizeProjection func(*publicChatTurnProjectionState),
) error {
	if s == nil {
		return status.Error(codes.FailedPrecondition, "public chat service unavailable")
	}
	trimmedAnchorID := strings.TrimSpace(anchorID)
	trimmedTurnID := strings.TrimSpace(turnID)
	trimmedInput := strings.TrimSpace(inputText)
	trimmedAssistant := strings.TrimSpace(assistantText)
	inputAttachment = normalizePublicChatCommittedTranscriptAttachment(inputAttachment)
	userOnlyAttachmentFailure := origin == publicChatTurnOriginUser && inputAttachment != nil && trimmedAssistant == ""
	if trimmedAnchorID == "" || (trimmedInput == "" && inputAttachment == nil) || (trimmedAssistant == "" && !userOnlyAttachmentFailure) ||
		(origin != publicChatTurnOriginUser && !isProactiveOrigin(origin) && origin != publicChatTurnOriginApp) ||
		(isProactiveOrigin(origin) && (trimmedTurnID == "" || inputAttachment != nil)) {
		return status.Error(codes.InvalidArgument, "committed transcript turn is invalid")
	}

	s.cognitionMemoryOwnerLifecycleMu.Lock()
	defer s.cognitionMemoryOwnerLifecycleMu.Unlock()
	if finalizeProjection != nil {
		s.chatSurfaceMu.Lock()
		anchor := s.chatAnchors[trimmedAnchorID]
		ref := ""
		if anchor != nil {
			ref = anchor.LocalAgentRef
		}
		s.chatSurfaceMu.Unlock()
		if err := s.qualifyConversationMemoryReads(commitContext, ref, trimmedTurnID); err != nil {
			return err
		}
	}
	s.displays.mu.Lock()
	defer s.displays.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()

	session := s.chatAnchors[trimmedAnchorID]
	if session == nil {
		return status.Error(codes.NotFound, "conversation anchor not found")
	}
	if session.coldFacts {
		if err := s.loadConversationRowsLocked(commitContext, session, true); err != nil {
			return err
		}
	}

	var turn *publicChatTurnState
	if finalizeProjection != nil {
		turn = s.chatTurns[trimmedTurnID]
		if turn == nil || strings.TrimSpace(turn.ConversationAnchorID) != trimmedAnchorID {
			return status.Error(codes.FailedPrecondition, "committed transcript live turn is unavailable under conversation anchor")
		}
		if commitContext == nil {
			return status.Error(codes.FailedPrecondition, "durable transcript commit context is unavailable")
		}
		if err := commitContext.Err(); err != nil {
			return status.FromContextError(err).Err()
		}
		if turn.Interrupted {
			return status.Errorf(codes.Canceled, "public chat turn interrupted before durable commit: %s", firstNonEmpty(strings.TrimSpace(turn.InterruptReason), "user_cancel"))
		}
	}

	transcriptBefore := session.CommittedTranscript
	inputTurnID := ""
	var inputQuote *publicChatMessageQuote
	if recovery := session.Recoveries[trimmedTurnID]; recovery != nil {
		original := publicChatRecoveryInputForTurn(session, recovery)
		if original == nil || strings.TrimSpace(original.Text) != trimmedInput || !publicChatCommittedTranscriptAttachmentsEqual(original.Attachment, inputAttachment) {
			return status.Error(codes.DataLoss, "committed input differs from durable admission")
		}
		if recovery.InputTurnID != trimmedTurnID {
			inputTurnID = recovery.InputTurnID
		}
		inputQuote = clonePublicChatQuote(original.Quote)
	}
	activeBefore := clonePublicChatTurnProjectionState(session.ActiveTurnSnapshot)
	lastBefore := clonePublicChatTurnProjectionState(session.LastTurnSnapshot)
	lastTurnIDBefore := session.LastTurnID
	lastMessageIDBefore := session.LastMessageID
	updatedAtBefore := session.UpdatedAt
	versionBefore := s.chatSurfaceVersion
	var projectionBefore *publicChatTurnProjectionState
	if turn != nil {
		projectionBefore = clonePublicChatTurnProjectionState(turn.Projection)
	}
	var recoveryBefore *publicChatTurnRecovery
	var publicTextBefore string
	var originalBefore *publicChatTurnRecovery
	var inputBefore *publicChatRecoveryInput
	rollback := func() {
		session.CommittedTranscript = transcriptBefore
		if recoveryBefore != nil {
			recoveryBefore.PublicText = publicTextBefore
		}
		if originalBefore != nil {
			originalBefore.Input = inputBefore
		}
		session.ActiveTurnSnapshot = activeBefore
		session.LastTurnSnapshot = lastBefore
		session.LastTurnID = lastTurnIDBefore
		session.LastMessageID = lastMessageIDBefore
		session.UpdatedAt = updatedAtBefore
		s.chatSurfaceVersion = versionBefore
		if turn != nil {
			turn.Projection = projectionBefore
		}
	}

	replayed := false
	committedTurnID := trimmedTurnID
	if committedTurnID == "" && len(session.CommittedTranscript) > 0 {
		last := session.CommittedTranscript[len(session.CommittedTranscript)-1]
		replayed = last.Origin == origin && last.InputText == trimmedInput && last.AssistantText == trimmedAssistant &&
			publicChatCommittedTranscriptAttachmentsEqual(last.InputAttachment, inputAttachment)
		if replayed {
			committedTurnID = last.TurnID
		}
	}
	if !replayed {
		sequence := uint64(session.transcriptCount())
		committedTurnID = publicChatCommittedTranscriptTurnID(committedTurnID, sequence, origin, trimmedInput, inputAttachment, trimmedAssistant)
		stored, err := s.committedTurn(session, committedTurnID)
		if err != nil {
			return err
		}
		if stored != nil {
			if stored.Origin != origin || stored.InputText != trimmedInput || stored.AssistantText != trimmedAssistant ||
				!publicChatCommittedTranscriptAttachmentsEqual(stored.InputAttachment, inputAttachment) {
				return status.Error(codes.DataLoss, "Runtime committed transcript turn id conflicts with existing content")
			}
			replayed = true
		}
		if !replayed {
			session.CommittedTranscript = append(session.CommittedTranscript, publicChatCommittedTranscriptTurn{
				CommittedAt:     time.Now().UTC(),
				TurnID:          committedTurnID,
				InputTurnID:     inputTurnID,
				Sequence:        sequence,
				Origin:          origin,
				InputText:       trimmedInput,
				AssistantText:   trimmedAssistant,
				InputAttachment: inputAttachment,
				InputQuote:      inputQuote,
			})
		}
	}

	if replayed && finalizeProjection == nil {
		return nil
	}
	if trimmedAssistant != "" {
		if item := session.Recoveries[trimmedTurnID]; item != nil {
			recoveryBefore, publicTextBefore = item, item.PublicText
			session.markTurnChanged(item.TurnID)
			item.PublicText = ""
			if original := session.Recoveries[item.InputTurnID]; original != nil {
				originalBefore, inputBefore = original, original.Input
				session.markTurnChanged(original.TurnID)
				original.Input = nil
			}
		}
	}
	if finalizeProjection != nil {
		if turn.Projection == nil {
			turn.Projection = newPublicChatTurnProjection(turn)
		}
		finalizeProjection(turn.Projection)
		turn.Projection.UpdatedAt = time.Now().UTC()
		if turn.Projection.Status != publicChatTurnStatusCommitted ||
			(!userOnlyAttachmentFailure && (strings.TrimSpace(turn.Projection.MessageID) == "" ||
				strings.TrimSpace(turn.Projection.AssistantText) == "")) {
			rollback()
			return status.Error(codes.FailedPrecondition, "durable transcript commit requires committed message projection")
		}
		session.ActiveTurnSnapshot = clonePublicChatTurnProjectionState(turn.Projection)
		session.LastTurnID = trimmedTurnID
		session.LastMessageID = strings.TrimSpace(turn.Projection.MessageID)
	}
	session.UpdatedAt = time.Now().UTC()
	memoryHook, memoryQueued, err := s.cognitionMemoryTranscriptTxHook(session, committedTurnID, origin, trimmedInput, inputAttachment, trimmedAssistant)
	if err != nil {
		rollback()
		return status.Error(codes.FailedPrecondition, err.Error())
	}
	var activityHook runtimeAgentStateTxHook
	activityPublished := new(bool)
	if trimmedAssistant != "" {
		activityHook, activityPublished = s.appActivityTurnTxHook(session, committedTurnID, session.UpdatedAt)
	}
	nextAgent, proactiveHook, err := s.prepareProactiveMessageCommit(commitContext, s.agents[session.LocalAgentRef], turn, session.UpdatedAt)
	if err != nil {
		rollback()
		return err
	}
	var habitatHook runtimeAgentStateTxHook
	if turn != nil && trimmedAssistant != "" && !replayed {
		base := nextAgent
		if base == nil {
			base = s.agents[session.LocalAgentRef]
		}
		observed, hook, observationErr := s.prepareHabitatObservationCommit(commitContext, base, turn.LifeSpaceRead)
		if observationErr != nil {
			rollback()
			return observationErr
		}
		if observed != nil {
			nextAgent, habitatHook = observed, hook
		}
	}
	if err := s.persistPublicChatSurfaceStateWithTxHookLocked(chainRuntimeAgentStateTxHooks(memoryHook, activityHook, proactiveHook, habitatHook), trimmedAnchorID); err != nil {
		rollback()
		return grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED,
			err,
			grpcerr.ReasonOptions{Message: "committed Runtime transcript could not be persisted"},
		)
	}
	if nextAgent != nil {
		s.agents[session.LocalAgentRef] = nextAgent
	}
	if turn != nil && !replayed && !userOnlyAttachmentFailure && !isProactiveOrigin(origin) && turn.RetryOfTurnID == "" {
		s.captureDisplaySpeechLocked(session, committedTurnID, session.LastMessageID)
	}
	if memoryQueued {
		s.triggerCognitionMemory(session.LocalAgentRef)
	}
	if *activityPublished {
		go s.notifyAppActivity(strings.TrimSpace(session.OwnerUserID))
	}
	return nil
}

func validatePublicChatCommittedTranscript(transcript []publicChatCommittedTranscriptTurn) error {
	seen := make(map[string]struct{}, len(transcript))
	for index, turn := range transcript {
		if err := validateCommittedConversationTurn(turn, uint64(index)); err != nil {
			return err
		}
		if _, duplicate := seen[turn.TurnID]; duplicate {
			return fmt.Errorf("Runtime committed transcript contains duplicate turn id")
		}
		seen[turn.TurnID] = struct{}{}
	}
	return nil
}

func validateCommittedConversationTurn(turn publicChatCommittedTranscriptTurn, sequence uint64) error {
	if err := validateStoredConversationQuote(turn.InputQuote); err != nil {
		return err
	}
	attachment := normalizePublicChatCommittedTranscriptAttachment(turn.InputAttachment)
	userOnlyAttachmentFailure := turn.Origin == publicChatTurnOriginUser && attachment != nil && strings.TrimSpace(turn.AssistantText) == ""
	if turn.Sequence != sequence || strings.TrimSpace(turn.TurnID) == "" || turn.TurnID != strings.TrimSpace(turn.TurnID) ||
		(strings.TrimSpace(turn.InputText) == "" && attachment == nil) || (strings.TrimSpace(turn.AssistantText) == "" && !userOnlyAttachmentFailure) ||
		turn.InputText != strings.TrimSpace(turn.InputText) || turn.AssistantText != strings.TrimSpace(turn.AssistantText) ||
		(turn.Origin != publicChatTurnOriginUser && !isProactiveOrigin(turn.Origin) && turn.Origin != publicChatTurnOriginApp) ||
		(isProactiveOrigin(turn.Origin) && attachment != nil) ||
		!publicChatCommittedTranscriptAttachmentsEqual(turn.InputAttachment, attachment) {
		return fmt.Errorf("Runtime committed transcript turn is invalid")
	}
	seenOutputs := make(map[string]struct{}, len(turn.OutputArtifacts))
	for outputIndex := range turn.OutputArtifacts {
		output := turn.OutputArtifacts[outputIndex]
		normalized := normalizePublicChatCommittedTranscriptAttachment(&output)
		if normalized == nil || !publicChatCommittedTranscriptAttachmentsEqual(&output, normalized) {
			return fmt.Errorf("Runtime committed transcript output artifact is invalid")
		}
		if _, duplicate := seenOutputs[normalized.ArtifactID]; duplicate {
			return fmt.Errorf("Runtime committed transcript contains duplicate output artifact id")
		}
		seenOutputs[normalized.ArtifactID] = struct{}{}
	}
	return nil
}

// commitPublicChatTurnOutputArtifact adds a store-validated assistant media
// reference to the already committed turn. This is a second irreversible
// boundary because action execution occurs after the text commit; event
// delivery is projected only after this durable reference succeeds.
func (s *Service) commitPublicChatTurnOutputArtifact(anchorID string, turnID string, artifact publicChatCommittedTranscriptAttachment) error {
	if s == nil {
		return status.Error(codes.FailedPrecondition, "public chat service unavailable")
	}
	trimmedAnchorID := strings.TrimSpace(anchorID)
	trimmedTurnID := strings.TrimSpace(turnID)
	normalized := normalizePublicChatCommittedTranscriptAttachment(&artifact)
	if trimmedAnchorID == "" || trimmedTurnID == "" || normalized == nil {
		return status.Error(codes.InvalidArgument, "committed transcript output artifact is invalid")
	}

	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()

	session := s.chatAnchors[trimmedAnchorID]
	if session == nil {
		return status.Error(codes.NotFound, "conversation anchor not found")
	}
	live := s.chatTurns[trimmedTurnID]
	if live == nil || live.ConversationAnchorID != trimmedAnchorID || live.Interrupted || s.agentTerminationFencedLocked(session.LocalAgentRef) {
		return status.Error(codes.Canceled, "media adoption no longer belongs to a live turn")
	}
	turn, err := s.committedTurn(session, trimmedTurnID)
	if err != nil {
		return err
	}
	if turn == nil {
		return status.Error(codes.FailedPrecondition, "committed transcript turn is unavailable for output artifact")
	}
	for _, existing := range turn.OutputArtifacts {
		if existing.ArtifactID != normalized.ArtifactID {
			continue
		}
		if existing.MimeType == normalized.MimeType {
			return nil
		}
		return status.Error(codes.DataLoss, "committed transcript output artifact mime conflicts with existing reference")
	}

	before := turn.OutputArtifacts
	updatedAtBefore, versionBefore := session.UpdatedAt, s.chatSurfaceVersion
	turn.OutputArtifacts = append(append([]publicChatCommittedTranscriptAttachment(nil), before...), *normalized)
	session.UpdatedAt = time.Now().UTC()
	var amend runtimeAgentStateTxHook
	if int(turn.Sequence) < session.persistedTranscriptCount {
		amend = func(tx *sql.Tx) error {
			return writeCommittedConversationTurn(tx, trimmedAnchorID, *turn, turn.Sequence, true)
		}
	}
	if err := s.persistPublicChatSurfaceStateWithTxHookLocked(amend, trimmedAnchorID); err != nil {
		turn.OutputArtifacts = before
		session.UpdatedAt = updatedAtBefore
		s.chatSurfaceVersion = versionBefore
		return grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED,
			err,
			grpcerr.ReasonOptions{Message: "committed Runtime output artifact could not be persisted"},
		)
	}
	if session.messageLookup != nil && int(turn.Sequence) >= session.transcriptBase {
		turnIndex := int(turn.Sequence) - session.transcriptBase
		messageID := localAppConversationMessageID(turnID, "image", artifact.ArtifactID)
		session.messageLookup.byMessage[messageID] = conversationMessageLocation{turnID, turnIndex}
	}
	return nil
}

// normalizePublicChatCommittedTranscriptAttachment validates the durable
// attachment truth of a committed turn. A malformed attachment normalizes to
// nil so callers fail closed through the caller-side validity checks.
func normalizePublicChatCommittedTranscriptAttachment(input *publicChatCommittedTranscriptAttachment) *publicChatCommittedTranscriptAttachment {
	if input == nil {
		return nil
	}
	artifactID := strings.TrimSpace(input.ArtifactID)
	mimeType := strings.ToLower(strings.TrimSpace(input.MimeType))
	displayName := strings.TrimSpace(input.DisplayName)
	if artifactID == "" || artifactID != input.ArtifactID {
		return nil
	}
	if !utf8.ValidString(displayName) || len([]byte(displayName)) > localAppConversationMaxDisplayNameBytes || strings.ContainsRune(displayName, '\x00') {
		return nil
	}
	switch mimeType {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		return nil
	}
	return &publicChatCommittedTranscriptAttachment{ArtifactID: artifactID, MimeType: mimeType, DisplayName: displayName}
}

func publicChatCommittedTranscriptAttachmentsEqual(left, right *publicChatCommittedTranscriptAttachment) bool {
	if (left == nil) != (right == nil) {
		return false
	}
	if left == nil {
		return true
	}
	return left.ArtifactID == right.ArtifactID && left.MimeType == right.MimeType && left.DisplayName == right.DisplayName
}

// Durable rows already passed validation at the storage boundary. Only the
// unacknowledged suffix can be missing from the stable turn-id index.
func (s *Service) committedTurn(session *publicChatAnchorState, turnID string) (*publicChatCommittedTranscriptTurn, error) {
	for i := session.persistedTranscriptCount - session.transcriptBase; i < len(session.CommittedTranscript); i++ {
		if session.CommittedTranscript[i].TurnID == turnID {
			return &session.CommittedTranscript[i], nil
		}
	}
	var sequence int
	var raw string
	err := s.backend.DB().QueryRow(`SELECT sequence,turn_json FROM runtime_conversation_turn WHERE anchor_id=? AND turn_id=?`, session.ConversationAnchorID, turnID).Scan(&sequence, &raw)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if i := sequence - session.transcriptBase; i >= 0 && i < len(session.CommittedTranscript) {
		if session.CommittedTranscript[i].TurnID != turnID {
			return nil, status.Error(codes.DataLoss, "conversation turn index conflicts with resident transcript")
		}
		return &session.CommittedTranscript[i], nil
	}
	var stored publicChatCommittedTranscriptTurn
	if err := decodeConversationRow(raw, &stored); err != nil {
		return nil, err
	}
	if stored.TurnID != turnID || sequence < 0 {
		return nil, status.Error(codes.DataLoss, "stored conversation turn identity changed")
	}
	if err := validateCommittedConversationTurn(stored, uint64(sequence)); err != nil {
		return nil, err
	}
	return &stored, nil
}

func publicChatCommittedTranscriptTurnID(turnID string, sequence uint64, origin string, inputText string, inputAttachment *publicChatCommittedTranscriptAttachment, assistantText string) string {
	if trimmed := strings.TrimSpace(turnID); trimmed != "" {
		return trimmed
	}
	attachmentRef := ""
	if inputAttachment == nil {
		digest := sha256HexBytes([]byte(fmt.Sprintf("%d\x00%s\x00%s\x00%s", sequence, origin, inputText, assistantText)))
		return "agent_turn_committed_" + digest[:24]
	}
	attachmentRef = inputAttachment.ArtifactID + "\x00" + inputAttachment.MimeType
	digest := sha256HexBytes([]byte(fmt.Sprintf("%d\x00%s\x00%s\x00%s\x00%s", sequence, origin, inputText, attachmentRef, assistantText)))
	return "agent_turn_committed_" + digest[:24]
}

func clonePublicChatCommittedTranscript(input []publicChatCommittedTranscriptTurn) []publicChatCommittedTranscriptTurn {
	if len(input) == 0 {
		return nil
	}
	out := append([]publicChatCommittedTranscriptTurn(nil), input...)
	for index := range out {
		out[index].InputQuote = clonePublicChatQuote(input[index].InputQuote)
		if input[index].InputAttachment != nil {
			attachment := *input[index].InputAttachment
			out[index].InputAttachment = &attachment
		}
		out[index].OutputArtifacts = append([]publicChatCommittedTranscriptAttachment(nil), input[index].OutputArtifacts...)
	}
	return out
}

// publicChatTranscriptProjection derives the app-facing message
// history from the canonical committed transcript. Runtime follow-up turns are
// intentionally absent from this projection while remaining available to the
// next context composition.
func publicChatTranscriptProjection(transcript []publicChatCommittedTranscriptTurn) ([]*runtimev1.ChatMessage, error) {
	if err := validatePublicChatCommittedTranscript(transcript); err != nil {
		return nil, err
	}
	messages := make([]*runtimev1.ChatMessage, 0, len(transcript)*3)
	for _, turn := range transcript {
		if turn.Origin != publicChatTurnOriginUser && turn.Origin != publicChatTurnOriginApp {
			continue
		}
		role := "user"
		if turn.Origin == publicChatTurnOriginApp {
			role = "system"
		}
		userMessage := &runtimev1.ChatMessage{Role: role, Content: turn.InputText}
		if attachment := normalizePublicChatCommittedTranscriptAttachment(turn.InputAttachment); attachment != nil {
			userMessage.Parts = []*runtimev1.ChatContentPart{{
				Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF,
				Content: &runtimev1.ChatContentPart_ArtifactRef{ArtifactRef: &runtimev1.ChatContentArtifactRef{
					ArtifactId:  attachment.ArtifactID,
					MimeType:    attachment.MimeType,
					DisplayName: attachment.DisplayName,
				}},
			}}
		}
		messages = append(messages, userMessage)
		if strings.TrimSpace(turn.AssistantText) != "" {
			messages = append(messages, &runtimev1.ChatMessage{Role: "assistant", Content: turn.AssistantText})
		}
		for outputIndex := range turn.OutputArtifacts {
			output := turn.OutputArtifacts[outputIndex]
			attachment := normalizePublicChatCommittedTranscriptAttachment(&output)
			if attachment == nil {
				return nil, fmt.Errorf("Runtime committed transcript output artifact is invalid")
			}
			messages = append(messages, &runtimev1.ChatMessage{
				Role: "assistant",
				Parts: []*runtimev1.ChatContentPart{{
					Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF,
					Content: &runtimev1.ChatContentPart_ArtifactRef{ArtifactRef: &runtimev1.ChatContentArtifactRef{
						ArtifactId:  attachment.ArtifactID,
						MimeType:    attachment.MimeType,
						DisplayName: attachment.DisplayName,
					}},
				}},
			})
		}
	}
	return messages, nil
}

// validRuntimeOwnedCurrentUserMessage admits the Runtime-owned current user
// message at the transcript commit point. Beyond plain text, exactly one
// artifact_ref image part (the admitted user attachment) may accompany or
// replace the text; every other part shape stays rejected.
func validRuntimeOwnedCurrentUserMessage(message *runtimev1.ChatMessage) bool {
	if message == nil || strings.TrimSpace(message.GetRole()) != "user" || strings.TrimSpace(message.GetName()) != "" ||
		len(message.GetTurnItems()) > 0 {
		return false
	}
	if len(message.GetParts()) == 0 {
		return strings.TrimSpace(message.GetContent()) != ""
	}
	return publicChatCommittedAttachmentFromMessage(message) != nil
}

// publicChatCommittedAttachmentFromMessage extracts the admitted user
// attachment from a current user message: exactly one artifact_ref part with
// an opaque local artifact id and an admitted image mime. Any other part
// shape yields nil so the commit fails closed.
func publicChatCommittedAttachmentFromMessage(message *runtimev1.ChatMessage) *publicChatCommittedTranscriptAttachment {
	if message == nil || len(message.GetParts()) != 1 {
		return nil
	}
	part := message.GetParts()[0]
	if part == nil || part.GetType() != runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF {
		return nil
	}
	ref := part.GetArtifactRef()
	if ref == nil {
		return nil
	}
	return normalizePublicChatCommittedTranscriptAttachment(&publicChatCommittedTranscriptAttachment{
		ArtifactID:  ref.GetArtifactId(),
		MimeType:    ref.GetMimeType(),
		DisplayName: ref.GetDisplayName(),
	})
}

func clonePublicChatTurnProjectionStateMap(input map[string]*publicChatTurnProjectionState) map[string]*publicChatTurnProjectionState {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string]*publicChatTurnProjectionState, len(input))
	for key, projection := range input {
		trimmedKey := strings.TrimSpace(key)
		if trimmedKey == "" && projection != nil {
			trimmedKey = strings.TrimSpace(projection.TurnID)
		}
		if trimmedKey == "" || projection == nil {
			continue
		}
		out[trimmedKey] = clonePublicChatTurnProjectionState(projection)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (p *publicChatTurnProjectionState) payload() map[string]any {
	if p == nil {
		return map[string]any{}
	}
	out := map[string]any{
		"turn_id":             strings.TrimSpace(p.TurnID),
		"stream_id":           strings.TrimSpace(p.StreamID),
		"status":              strings.TrimSpace(p.Status),
		"stream_sequence":     p.StreamSequence,
		"turn_origin":         firstNonEmpty(strings.TrimSpace(p.Origin), publicChatTurnOriginUser),
		"follow_up_depth":     p.FollowUpDepth,
		"max_follow_up_turns": p.MaxFollowUpTurns,
		"output_observed":     p.OutputObserved,
		"reasoning_observed":  p.ReasoningObserved,
		"updated_at":          p.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
	if !p.TimelineStartedAt.IsZero() {
		out["timeline_started_at"] = p.TimelineStartedAt.UTC().Format(time.RFC3339Nano)
	}
	if strings.TrimSpace(p.TraceID) != "" {
		out["trace_id"] = strings.TrimSpace(p.TraceID)
	}
	if strings.TrimSpace(p.ChainID) != "" {
		out["chain_id"] = strings.TrimSpace(p.ChainID)
	}
	if strings.TrimSpace(p.SourceTurnID) != "" {
		out["source_turn_id"] = strings.TrimSpace(p.SourceTurnID)
	}
	if strings.TrimSpace(p.SourceActionID) != "" {
		out["source_action_id"] = strings.TrimSpace(p.SourceActionID)
	}
	if strings.TrimSpace(p.ModelResolved) != "" {
		out["model_resolved"] = strings.TrimSpace(p.ModelResolved)
	}
	if p.RouteDecision != runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED {
		out["route_decision"] = publicChatRouteLabel(p.RouteDecision)
	}
	if strings.TrimSpace(p.MessageID) != "" {
		out["message_id"] = strings.TrimSpace(p.MessageID)
	}
	if strings.TrimSpace(p.AssistantText) != "" {
		out["text"] = strings.TrimSpace(p.AssistantText)
	}
	if p.Structured != nil {
		out["structured"] = p.Structured.payload()
	}
	if p.FollowUp != nil {
		out["follow_up"] = p.FollowUp.payload()
	}
	if contextSummary := publicChatTurnContextSummaryPayload(p.ContextSummary); contextSummary != nil {
		out["context_summary"] = contextSummary
	}
	if strings.TrimSpace(p.FinishReason) != "" {
		out["finish_reason"] = strings.TrimSpace(p.FinishReason)
	}
	if p.StreamSimulated {
		out["stream_simulated"] = true
	}
	if p.Usage != nil {
		out["usage"] = usagePayload(p.Usage)
	}
	if strings.TrimSpace(p.ReasonCodeToken) != "" {
		out["reason_code"] = strings.TrimSpace(p.ReasonCodeToken)
	} else if p.ReasonCode != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		out["reason_code"] = publicChatReasonCodeLabel(p.ReasonCode)
	}
	if strings.TrimSpace(p.ActionHint) != "" {
		out["action_hint"] = strings.TrimSpace(p.ActionHint)
	}
	if strings.TrimSpace(p.Message) != "" {
		out["message"] = strings.TrimSpace(p.Message)
	}
	return out
}

func publicChatTurnContextSummaryPayload(input *runtimev1.AgentTurnContextSummary) map[string]any {
	if input == nil {
		return nil
	}
	raw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(input)
	if err != nil {
		return nil
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil
	}
	return out
}

func publicChatExecutionBindingProjectionPayload(binding publicChatExecutionBinding) map[string]any {
	out := map[string]any{
		"route":    publicChatRouteLabel(binding.RoutePolicy),
		"model_id": strings.TrimSpace(binding.ModelID),
	}
	if strings.TrimSpace(binding.BindingAlias) != "" {
		out["binding_alias"] = strings.TrimSpace(binding.BindingAlias)
	}
	if strings.TrimSpace(binding.ConnectorID) != "" {
		out["connector_id"] = strings.TrimSpace(binding.ConnectorID)
	}
	return out
}

func publicChatExecutionBindingsProjectionPayload(bindings publicChatExecutionBindings, textBinding publicChatExecutionBinding) map[string]any {
	effective := clonePublicChatExecutionBindings(bindings)
	if len(effective) == 0 && strings.TrimSpace(textBinding.ModelID) != "" {
		effective = publicChatExecutionBindings{"text.generate": textBinding}
	}
	out := make(map[string]any, len(effective))
	for capability, binding := range effective {
		trimmedCapability := strings.TrimSpace(capability)
		if trimmedCapability == "" {
			continue
		}
		out[trimmedCapability] = publicChatExecutionBindingProjectionPayload(binding)
	}
	return out
}

func publicChatPendingFollowUpPayload(followUp *publicChatFollowUpState) map[string]any {
	if followUp == nil {
		return map[string]any{}
	}
	return map[string]any{
		"status":              "scheduled",
		"follow_up_id":        followUp.FollowUpID,
		"scheduled_for":       followUp.ScheduledFor.UTC().Format(time.RFC3339Nano),
		"chain_id":            followUp.ChainID,
		"follow_up_depth":     followUp.FollowUpDepth,
		"max_follow_up_turns": followUp.MaxFollowUpTurns,
		"source_turn_id":      followUp.SourceTurnID,
		"source_action_id":    followUp.SourceActionID,
	}
}

func (s *Service) mutatePublicChatTurnProjection(turnID string, persist bool, mutate func(*publicChatTurnProjectionState)) *publicChatTurnProjectionState {
	trimmedTurnID := strings.TrimSpace(turnID)
	if trimmedTurnID == "" {
		return nil
	}
	s.chatSurfaceMu.Lock()
	turn := s.chatTurns[trimmedTurnID]
	if turn == nil {
		s.chatSurfaceMu.Unlock()
		return nil
	}
	if turn.Projection == nil {
		turn.Projection = newPublicChatTurnProjection(turn)
	}
	projection := turn.Projection
	if mutate != nil {
		mutate(projection)
	}
	projection.UpdatedAt = time.Now().UTC()
	if session := s.chatAnchors[turn.ConversationAnchorID]; session != nil {
		if session.ActiveTurnID == turn.TurnID {
			session.ActiveTurnSnapshot = clonePublicChatTurnProjectionState(projection)
		} else {
			if session.CompletedTurnSnapshots == nil {
				session.CompletedTurnSnapshots = make(map[string]*publicChatTurnProjectionState)
			}
			session.CompletedTurnSnapshots[turn.TurnID] = clonePublicChatTurnProjectionState(projection)
			session.markTurnChanged(turn.TurnID)
		}
	}
	out := clonePublicChatTurnProjectionState(projection)
	s.chatSurfaceMu.Unlock()
	if persist {
		s.persistCurrentPublicChatSurfaceState(turn.ConversationAnchorID)
	}
	return out
}

func (s *Service) finalizePublicChatTurnProjection(turnID string, persist bool, mutate func(*publicChatTurnProjectionState)) *publicChatTurnProjectionState {
	trimmedTurnID := strings.TrimSpace(turnID)
	if trimmedTurnID == "" {
		return nil
	}
	s.chatSurfaceMu.Lock()
	turn := s.chatTurns[trimmedTurnID]
	if turn == nil {
		var terminalSession *publicChatAnchorState
		for _, session := range s.chatAnchors {
			if session == nil || (session.CompletedTurnSnapshots[trimmedTurnID] == nil && (session.LastTurnID != trimmedTurnID || session.LastTurnSnapshot == nil)) {
				continue
			}
			if terminalSession != nil {
				s.chatSurfaceMu.Unlock()
				return nil
			}
			terminalSession = session
		}
		if terminalSession == nil {
			s.chatSurfaceMu.Unlock()
			return nil
		}
		projection := clonePublicChatTurnProjectionState(terminalSession.CompletedTurnSnapshots[trimmedTurnID])
		if projection == nil {
			projection = clonePublicChatTurnProjectionState(terminalSession.LastTurnSnapshot)
		}
		if mutate != nil {
			mutate(projection)
		}
		projection.UpdatedAt = time.Now().UTC()
		if terminalSession.LastTurnID == trimmedTurnID {
			terminalSession.LastTurnSnapshot = clonePublicChatTurnProjectionState(projection)
			if projection.MessageID != "" {
				terminalSession.LastMessageID = projection.MessageID
			}
		}
		if publicChatTurnProjectionIsTerminal(projection) {
			if terminalSession.CompletedTurnSnapshots == nil {
				terminalSession.CompletedTurnSnapshots = make(map[string]*publicChatTurnProjectionState)
			}
			terminalSession.CompletedTurnSnapshots[trimmedTurnID] = clonePublicChatTurnProjectionState(projection)
			terminalSession.markTurnChanged(trimmedTurnID)
		}
		terminalSession.UpdatedAt = time.Now().UTC()
		out := clonePublicChatTurnProjectionState(projection)
		s.chatSurfaceMu.Unlock()
		if persist {
			s.persistCurrentPublicChatSurfaceState(terminalSession.ConversationAnchorID)
		}
		return out
	}
	projection := clonePublicChatTurnProjectionState(turn.Projection)
	if projection == nil {
		projection = newPublicChatTurnProjection(turn)
	}
	if mutate != nil {
		mutate(projection)
	}
	projection.UpdatedAt = time.Now().UTC()
	turn.TerminalProjection = projection
	out := clonePublicChatTurnProjectionState(projection)
	s.chatSurfaceMu.Unlock()
	if persist {
		s.persistCurrentPublicChatSurfaceState(turn.ConversationAnchorID)
	}
	return out
}

func publicChatTurnProjectionIsTerminal(projection *publicChatTurnProjectionState) bool {
	if projection == nil || strings.TrimSpace(projection.TurnID) == "" {
		return false
	}
	return terminalProjectionStatus(projection.Status)
}

func terminalProjectionStatus(status string) bool {
	switch status {
	case publicChatTurnStatusCompleted, publicChatTurnStatusFailed, publicChatTurnStatusInterrupted:
		return true
	default:
		return false
	}
}

// snapshotPublicChatAnchorForCaller returns an anchor snapshot for a given
// caller. Per K-AGCORE-034 the lookup key is `conversation_anchor_id` (the
// only admitted cross-surface continuity scope). Late-join surfaces recover
// continuity through this anchor-native snapshot, not through app-local
// history replay.
func (s *Service) snapshotPublicChatAnchorForCaller(callerAppID string, anchorID string) (publicChatAnchorState, *publicChatTurnProjectionState, *publicChatTurnProjectionState, *publicChatFollowUpState, error) {
	trimmedAnchorID := strings.TrimSpace(anchorID)
	if strings.TrimSpace(callerAppID) == "" || trimmedAnchorID == "" {
		return publicChatAnchorState{}, nil, nil, nil, status.Error(codes.InvalidArgument, "public chat anchor snapshot requires caller app and conversation_anchor_id")
	}
	return s.snapshotPublicChatAnchor(trimmedAnchorID, "", false)
}

func (s *Service) snapshotPublicChatAnchor(anchorID string, callerAppID string, enforceCaller bool) (publicChatAnchorState, *publicChatTurnProjectionState, *publicChatTurnProjectionState, *publicChatFollowUpState, error) {
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()
	session := s.chatAnchors[anchorID]
	if session == nil {
		return publicChatAnchorState{}, nil, nil, nil, status.Error(codes.NotFound, "conversation anchor not found")
	}
	if err := s.loadConversationFactsLocked(context.Background(), session); err != nil {
		return publicChatAnchorState{}, nil, nil, nil, err
	}
	if err := validatePublicChatCommittedTranscript(session.CommittedTranscript); err != nil {
		return publicChatAnchorState{}, nil, nil, nil, status.Error(codes.DataLoss, err.Error())
	}
	_ = callerAppID
	_ = enforceCaller
	snapshot := *session
	snapshot.Reasoning = clonePublicChatReasoningConfig(session.Reasoning)
	snapshot.CommittedTranscript = clonePublicChatCommittedTranscript(session.CommittedTranscript)
	snapshot.ActiveTurnSnapshot = clonePublicChatTurnProjectionState(session.ActiveTurnSnapshot)
	snapshot.LastTurnSnapshot = clonePublicChatTurnProjectionState(session.LastTurnSnapshot)
	snapshot.CompletedTurnSnapshots = clonePublicChatTurnProjectionStateMap(session.CompletedTurnSnapshots)
	var activeTurn *publicChatTurnProjectionState
	if trimmedActiveTurnID := strings.TrimSpace(session.ActiveTurnID); trimmedActiveTurnID != "" {
		if turn := s.chatTurns[trimmedActiveTurnID]; turn != nil {
			activeTurn = clonePublicChatTurnProjectionState(turn.Projection)
		}
	}
	if activeTurn == nil {
		activeTurn = clonePublicChatTurnProjectionState(session.ActiveTurnSnapshot)
	}
	lastTurn := clonePublicChatTurnProjectionState(session.LastTurnSnapshot)
	var pendingFollowUp *publicChatFollowUpState
	if trimmedFollowUpID := strings.TrimSpace(session.PendingFollowUpID); trimmedFollowUpID != "" {
		if followUp := s.chatFollowUps[trimmedFollowUpID]; followUp != nil {
			copyFollowUp := *followUp
			pendingFollowUp = &copyFollowUp
		}
	}
	return snapshot, activeTurn, lastTurn, pendingFollowUp, nil
}

func publicChatSessionStatus(activeTurn *publicChatTurnProjectionState, pendingFollowUp *publicChatFollowUpState) string {
	if activeTurn != nil && strings.TrimSpace(activeTurn.TurnID) != "" {
		return "turn_active"
	}
	if pendingFollowUp != nil && strings.TrimSpace(pendingFollowUp.FollowUpID) != "" {
		return "follow_up_pending"
	}
	return "idle"
}

func clonePublicChatStructuredEnvelope(input *publicChatStructuredEnvelope) *publicChatStructuredEnvelope {
	if input == nil {
		return nil
	}
	out := &publicChatStructuredEnvelope{
		ControlError: input.ControlError,
		SchemaID:     strings.TrimSpace(input.SchemaID),
		Message: publicChatStructuredMessage{
			MessageID: strings.TrimSpace(input.Message.MessageID),
			Text:      strings.TrimSpace(input.Message.Text),
		},
		Actions: make([]publicChatStructuredAction, 0, len(input.Actions)),
	}
	if input.StatusCue != nil {
		statusCue := *input.StatusCue
		if input.StatusCue.Intensity != nil {
			intensity := *input.StatusCue.Intensity
			statusCue.Intensity = &intensity
		}
		out.StatusCue = &statusCue
	}
	for _, action := range input.Actions {
		out.Actions = append(out.Actions, action)
	}
	return out
}

func clonePublicChatFollowUpOutcome(input *publicChatFollowUpOutcome) *publicChatFollowUpOutcome {
	if input == nil {
		return nil
	}
	out := *input
	return &out
}
