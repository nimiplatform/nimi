package runtimeagent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"github.com/nimiplatform/nimi/runtime/internal/storedformat"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	runtimeAgentMetaPublicChatSurfaceVersionKey = "public_chat_surface_version"
	runtimeAgentMetaPublicChatSurfaceStateKey   = "public_chat_surface_state"
	runtimeAgentMetaConversationAnchorMetadata  = "public_chat_anchor_metadata:"
	conversationStorageOwner                    = "runtimeagent.conversation"
)

func conversationStateRepairRefusal(cause error) *storedformat.Refusal {
	return storedformat.Refuse(conversationStorageOwner, storedformat.OfflineRepair, runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_CONVERSATION_REPAIR,
		fmt.Errorf("public chat surface state requires explicit offline repair: %w", cause))
}

// @nimi-authority: rule.nimi.runtime.service-operations.r092
// PreflightStoredConversation checks read-only before opening the root whether
// the current-schema conversation storage under localStatePath triggers an
// explicit stored-format refusal.
func PreflightStoredConversation(localStatePath string) *storedformat.Refusal {
	err := runtimepersistence.InspectStoredDatabase(localStatePath, func(db *sql.DB) error {
		return ValidateConversationStorage(db, false)
	})
	refusal, _ := storedformat.As(err)
	return refusal
}

// ValidateConversationStorage validates current-schema conversation storage on
// startup and during isolated database recovery.
func ValidateConversationStorage(db *sql.DB, recovery bool) error {
	var tables int
	if err := db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='runtime_local_agent_meta'`).Scan(&tables); err != nil || tables == 0 {
		return err
	}
	var raw string
	if err := db.QueryRow(`SELECT value FROM runtime_local_agent_meta WHERE key = ?`, runtimeAgentMetaPublicChatSurfaceStateKey).Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var persisted persistedPublicChatSurfaceState
	var err error
	if recovery {
		persisted, err = readConversationRows(db, raw)
	} else {
		persisted, _, err = readConversationHeaders(db, raw)
	}
	if err != nil {
		return err
	}
	if err := validatePersistedPublicChatConversationSingletons(persisted.Anchors); err != nil {
		return conversationStateRepairRefusal(err)
	}
	return nil
}

// persistedPublicChatSurfaceState persists Runtime-owned LocalAgent
// conversation truth. More than one durable anchor for the same LocalAgent is
// invalid; Runtime fails closed and never mutates historical conversation truth
// during startup.
type persistedPublicChatSurfaceState struct {
	StorageVersion int                           `json:"storageVersion,omitempty"`
	AnchorScope    []string                      `json:"-"`
	Version        uint64                        `json:"version"`
	SavedAt        string                        `json:"savedAt"`
	Anchors        []persistedPublicChatAnchor   `json:"anchors"`
	FollowUps      []persistedPublicChatFollowUp `json:"followUps"`
}

type persistedPublicChatAnchor struct {
	coldFollowUpTurn             string
	coldFollowUpSequence         uint64
	storedTurnCount              int
	capturedTurns                map[string]uint64
	capturedActive, capturedLast *publicChatTurnProjectionState

	ActiveTurnID                string                                      `json:"activeTurnId,omitempty"`
	EffectiveFreeContactEnabled bool                                        `json:"freeContactEnabled,omitempty"`
	ActiveSnapshotID            string                                      `json:"activeSnapshotId,omitempty"`
	LastSnapshotID              string                                      `json:"lastSnapshotId,omitempty"`
	LatestAcceptedTurnID        string                                      `json:"latestAcceptedTurnId,omitempty"`
	Recoveries                  map[string]*publicChatTurnRecovery          `json:"-"`
	ConversationContext         publicChatConversationContextSelection      `json:"conversationContext,omitempty"`
	TranscriptFrom              int                                         `json:"-"`
	ConversationAnchorID        string                                      `json:"conversationAnchorId"`
	AgentID                     string                                      `json:"agentId"`
	LocalAgentRef               string                                      `json:"localAgentRef"`
	OwnerUserID                 string                                      `json:"ownerUserId"`
	RuntimeSourceRef            string                                      `json:"runtimeSourceRef"`
	CallerAppID                 string                                      `json:"callerAppId"`
	RegisteredAppSubject        string                                      `json:"registeredAppSubject,omitempty"`
	SubjectUserID               string                                      `json:"subjectUserId"`
	ThreadID                    string                                      `json:"threadId"`
	Binding                     publicChatExecutionBinding                  `json:"binding"`
	Bindings                    publicChatExecutionBindings                 `json:"bindings,omitempty"`
	ConfigRevision              uint64                                      `json:"configRevision,omitempty"`
	MaxTokens                   int32                                       `json:"maxTokens"`
	Reasoning                   *publicChatReasoningConfig                  `json:"reasoning,omitempty"`
	CommittedTranscript         []publicChatCommittedTranscriptTurn         `json:"committedTranscript"`
	ConversationSummary         *publicChatConversationSummaryState         `json:"conversationSummary,omitempty"`
	ActiveTurnSnapshot          *persistedPublicChatTurnSnapshot            `json:"activeTurnSnapshot,omitempty"`
	LastTurnSnapshot            *persistedPublicChatTurnSnapshot            `json:"lastTurnSnapshot,omitempty"`
	CompletedTurnSnapshots      map[string]*persistedPublicChatTurnSnapshot `json:"completedTurnSnapshots,omitempty"`
	VoiceRenderRequests         map[string]string                           `json:"voiceRenderRequests,omitempty"`
	VoiceSidecars               map[string]*publicChatVoiceSidecarState     `json:"voiceSidecars,omitempty"`
	PendingFollowUpID           string                                      `json:"pendingFollowUpId,omitempty"`
	Status                      int32                                       `json:"status,omitempty"`
	LastTurnID                  string                                      `json:"lastTurnId,omitempty"`
	LastMessageID               string                                      `json:"lastMessageId,omitempty"`
	LocalAppSequence            uint64                                      `json:"localAppSequence,omitempty"`
	CreatedAt                   string                                      `json:"createdAt,omitempty"`
	UpdatedAt                   string                                      `json:"updatedAt,omitempty"`
}

type persistedPublicChatTurnSnapshot struct {
	TranscriptFields  uint8                             `json:"transcriptFields,omitempty"`
	TurnID            string                            `json:"turnId"`
	StreamID          string                            `json:"streamId,omitempty"`
	Status            string                            `json:"status"`
	TraceID           string                            `json:"traceId,omitempty"`
	StreamSequence    uint64                            `json:"streamSequence"`
	TimelineStartedAt string                            `json:"timelineStartedAt,omitempty"`
	Origin            string                            `json:"origin,omitempty"`
	ChainID           string                            `json:"chainId,omitempty"`
	FollowUpDepth     int                               `json:"followUpDepth,omitempty"`
	MaxFollowUpTurns  int                               `json:"maxFollowUpTurns,omitempty"`
	SourceTurnID      string                            `json:"sourceTurnId,omitempty"`
	SourceActionID    string                            `json:"sourceActionId,omitempty"`
	ModelResolved     string                            `json:"modelResolved,omitempty"`
	RouteDecision     runtimev1.RoutePolicy             `json:"routeDecision,omitempty"`
	OutputObserved    bool                              `json:"outputObserved,omitempty"`
	ReasoningObserved bool                              `json:"reasoningObserved,omitempty"`
	MessageID         string                            `json:"messageId,omitempty"`
	AssistantText     string                            `json:"assistantText,omitempty"`
	Structured        *publicChatStructuredEnvelope     `json:"structured,omitempty"`
	FollowUp          *publicChatFollowUpOutcome        `json:"followUp,omitempty"`
	ContextSummary    *persistedAgentTurnContextSummary `json:"contextSummary,omitempty"`
	FinishReason      string                            `json:"finishReason,omitempty"`
	StreamSimulated   bool                              `json:"streamSimulated,omitempty"`
	ReasonCode        runtimev1.ReasonCode              `json:"reasonCode,omitempty"`
	ReasonCodeToken   string                            `json:"reasonCodeToken,omitempty"`
	ActionHint        string                            `json:"actionHint,omitempty"`
	Message           string                            `json:"message,omitempty"`
	ActionStatus      string                            `json:"actionStatus,omitempty"`
	ActionReasonCode  runtimev1.ReasonCode              `json:"actionReasonCode,omitempty"`
	ActionMessage     string                            `json:"actionMessage,omitempty"`
	UpdatedAt         string                            `json:"updatedAt,omitempty"`
}

// persistedAgentTurnContextSummary uses strict proto JSON so persistence
// cannot silently accept unknown summary fields. Raw lanes and prompt text are
// structurally absent from the bounded protobuf.
type persistedAgentTurnContextSummary struct {
	Summary *runtimev1.AgentTurnContextSummary
}

func (p persistedAgentTurnContextSummary) MarshalJSON() ([]byte, error) {
	if p.Summary == nil {
		return []byte("null"), nil
	}
	return (protojson.MarshalOptions{UseProtoNames: true}).Marshal(p.Summary)
}

func (p *persistedAgentTurnContextSummary) UnmarshalJSON(raw []byte) error {
	if p == nil {
		return fmt.Errorf("unmarshal agent turn context summary into nil target")
	}
	if strings.TrimSpace(string(raw)) == "" || strings.TrimSpace(string(raw)) == "null" {
		p.Summary = nil
		return nil
	}
	summary := &runtimev1.AgentTurnContextSummary{}
	if err := (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(raw, summary); err != nil {
		return fmt.Errorf("unmarshal agent turn context summary: %w", err)
	}
	p.Summary = summary
	return nil
}

func formatOptionalTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339Nano)
}

func parseOptionalTime(value string) time.Time {
	if strings.TrimSpace(value) == "" {
		return time.Time{}
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return parsed.UTC()
}

type persistedPublicChatFollowUp struct {
	Revision             uint64          `json:"revision"`
	FollowUpID           string          `json:"followUpId"`
	ConversationAnchorID string          `json:"conversationAnchorId"`
	AgentID              string          `json:"agentId"`
	CallerAppID          string          `json:"callerAppId"`
	SubjectUserID        string          `json:"subjectUserId"`
	ThreadID             string          `json:"threadId"`
	ScheduledFor         string          `json:"scheduledFor"`
	ChainID              string          `json:"chainId"`
	FollowUpDepth        int             `json:"followUpDepth"`
	MaxFollowUpTurns     int             `json:"maxFollowUpTurns"`
	SourceTurnID         string          `json:"sourceTurnId"`
	SourceActionID       string          `json:"sourceActionId"`
	HookIntent           json.RawMessage `json:"hookIntent,omitempty"`
}

func (s *Service) capturePublicChatSurfaceSnapshotLocked(anchorIDs ...string) (persistedPublicChatSurfaceState, error) {
	capacity := len(s.chatAnchors)
	if len(anchorIDs) > 0 {
		capacity = len(anchorIDs)
	}
	s.chatSurfaceVersion++
	snapshot := persistedPublicChatSurfaceState{
		StorageVersion: conversationStorageVersion,
		AnchorScope:    anchorIDs,
		Version:        s.chatSurfaceVersion,
		SavedAt:        time.Now().UTC().Format(time.RFC3339Nano),
		Anchors:        make([]persistedPublicChatAnchor, 0, capacity),
		FollowUps:      nil,
	}
	anchors := s.chatAnchors
	selected := make(map[string]bool, len(anchorIDs))
	if len(anchorIDs) > 0 {
		anchors = make(map[string]*publicChatAnchorState, len(anchorIDs))
		for _, id := range anchorIDs {
			anchors[id] = s.chatAnchors[id]
			selected[id] = true
		}
	}
	for _, session := range anchors {
		if session == nil {
			continue
		}
		if err := validateConversationContextSelection(session.ConversationContext, session.transcriptCount()); err != nil {
			return persistedPublicChatSurfaceState{}, err
		}
		if err := validateConversationSummaryCount(session.ConversationSummary, session.transcriptCount()); err != nil {
			return persistedPublicChatSurfaceState{}, fmt.Errorf("capture conversation anchor %s summary: %w", session.ConversationAnchorID, err)
		}
		from := 0
		if len(anchorIDs) > 0 || session.coldFacts || session.transcriptBase > 0 {
			from = session.persistedTranscriptCount
		}
		if from > session.transcriptCount() {
			return persistedPublicChatSurfaceState{}, fmt.Errorf("committed transcript was truncated")
		}
		item := persistedPublicChatAnchor{
			LatestAcceptedTurnID: session.LatestAcceptedTurnID,
			ActiveTurnID:         session.ActiveTurnID, EffectiveFreeContactEnabled: session.EffectiveFreeContactEnabled,

			TranscriptFrom:       from,
			ConversationAnchorID: session.ConversationAnchorID,
			AgentID:              session.AgentID,
			LocalAgentRef:        session.LocalAgentRef,
			OwnerUserID:          session.OwnerUserID,
			RuntimeSourceRef:     session.RuntimeSourceRef,
			CallerAppID:          session.CallerAppID,
			RegisteredAppSubject: session.RegisteredAppSubject,
			SubjectUserID:        session.SubjectUserID,
			ThreadID:             session.ThreadID,
			Binding:              session.Binding,
			Bindings:             clonePublicChatExecutionBindings(session.Bindings),
			ConfigRevision:       session.ConfigRevision,
			MaxTokens:            session.MaxTokens,
			Reasoning:            clonePublicChatReasoningConfig(session.Reasoning),

			PendingFollowUpID:   session.PendingFollowUpID,
			CommittedTranscript: clonePublicChatCommittedTranscript(session.CommittedTranscript[min(from-session.transcriptBase, len(session.CommittedTranscript)):]),
			ConversationSummary: clonePublicChatConversationSummary(session.ConversationSummary),
			ConversationContext: session.ConversationContext,
			Status:              int32(session.Status),
			LastTurnID:          session.LastTurnID,
			LastMessageID:       session.LastMessageID,
			LocalAppSequence:    session.LocalAppSequence,
		}
		item.captureTurnChanges(session, len(anchorIDs) == 0)
		if !session.CreatedAt.IsZero() {
			item.CreatedAt = session.CreatedAt.UTC().Format(time.RFC3339Nano)
		}
		if !session.UpdatedAt.IsZero() {
			item.UpdatedAt = session.UpdatedAt.UTC().Format(time.RFC3339Nano)
		}
		snapshot.Anchors = append(snapshot.Anchors, item)
	}
	for _, followUp := range s.chatFollowUps {
		if followUp == nil || (len(anchorIDs) > 0 && !selected[followUp.ConversationAnchorID]) {
			continue
		}
		item := persistedPublicChatFollowUp{
			FollowUpID:           followUp.FollowUpID,
			Revision:             followUp.Revision,
			ConversationAnchorID: followUp.ConversationAnchorID,
			AgentID:              followUp.AgentID,
			CallerAppID:          followUp.CallerAppID,
			SubjectUserID:        followUp.SubjectUserID,
			ThreadID:             followUp.ThreadID,
			ScheduledFor:         followUp.ScheduledFor.UTC().Format(time.RFC3339Nano),
			ChainID:              followUp.ChainID,
			FollowUpDepth:        followUp.FollowUpDepth,
			MaxFollowUpTurns:     followUp.MaxFollowUpTurns,
			SourceTurnID:         followUp.SourceTurnID,
			SourceActionID:       followUp.SourceActionID,
		}
		if followUp.HookIntent != nil {
			raw, err := marshalHookIntentJSON(followUp.HookIntent)
			if err != nil {
				return persistedPublicChatSurfaceState{}, fmt.Errorf("marshal public chat follow-up hook intent: %w", err)
			}
			item.HookIntent = append(json.RawMessage(nil), raw...)
		}
		snapshot.FollowUps = append(snapshot.FollowUps, item)
	}
	return snapshot, nil
}

func (r *publicChatSurfaceStateRepository) persistPublicChatSurfaceState(snapshot persistedPublicChatSurfaceState) error {
	return r.persistPublicChatSurfaceStateWithTxHook(snapshot, nil)
}

func (r *publicChatSurfaceStateRepository) persistPublicChatSurfaceStateWithTxHook(snapshot persistedPublicChatSurfaceState, txHook runtimeAgentStateTxHook) error {
	if r == nil || r.backend == nil {
		return nil
	}
	return r.backend.WriteTx(context.Background(), func(tx *sql.Tx) error {
		if err := persistPublicChatSurfaceStateTx(tx, snapshot); err != nil {
			return err
		}
		if txHook != nil {
			return txHook(tx)
		}
		return nil
	})
}

func (r *publicChatSurfaceStateRepository) persistPublicChatSurfaceStateWithAnchorMetadata(snapshot persistedPublicChatSurfaceState, anchorID string, metadata *structpb.Struct) (*structpb.Struct, error) {
	return r.persistPublicChatSurfaceStateWithAnchorMetadataTxHook(snapshot, anchorID, metadata, nil)
}

func (r *publicChatSurfaceStateRepository) persistPublicChatSurfaceStateWithAnchorMetadataTxHook(snapshot persistedPublicChatSurfaceState, anchorID string, metadata *structpb.Struct, txHook runtimeAgentStateTxHook) (*structpb.Struct, error) {
	if r == nil || r.backend == nil {
		return nil, fmt.Errorf("public chat surface persistence unavailable")
	}
	metadataJSON, err := marshalConversationAnchorMetadata(metadata)
	if err != nil {
		return nil, err
	}
	key := runtimeAgentConversationAnchorMetadataKey(anchorID)
	if err := r.backend.WriteTx(context.Background(), func(tx *sql.Tx) error {
		if err := persistPublicChatSurfaceStateTx(tx, snapshot); err != nil {
			return err
		}
		if key != "" {
			if strings.TrimSpace(metadataJSON) == "" {
				if _, err := tx.Exec(`DELETE FROM runtime_local_agent_meta WHERE key = ?`, key); err != nil {
					return err
				}
			} else if _, err := tx.Exec(
				`INSERT INTO runtime_local_agent_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
				key,
				metadataJSON,
			); err != nil {
				return err
			}
		}
		if txHook != nil {
			return txHook(tx)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return parseConversationAnchorMetadata(metadataJSON)
}

func runtimeAgentConversationAnchorMetadataKey(anchorID string) string {
	trimmed := strings.TrimSpace(anchorID)
	if trimmed == "" {
		return ""
	}
	return runtimeAgentMetaConversationAnchorMetadata + trimmed
}

func marshalConversationAnchorMetadata(metadata *structpb.Struct) (string, error) {
	if metadata == nil {
		return "", nil
	}
	raw, err := protojson.Marshal(metadata)
	if err != nil {
		return "", fmt.Errorf("marshal conversation anchor metadata: %w", err)
	}
	return string(raw), nil
}

func parseConversationAnchorMetadata(raw string) (*structpb.Struct, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	metadata := &structpb.Struct{}
	if err := protojson.Unmarshal([]byte(raw), metadata); err != nil {
		return nil, fmt.Errorf("parse conversation anchor metadata: %w", err)
	}
	return metadata, nil
}

func (r *publicChatSurfaceStateRepository) loadConversationAnchorMetadata(anchorID string) (*structpb.Struct, error) {
	if r == nil || r.stateRepo == nil {
		return nil, fmt.Errorf("public chat surface persistence unavailable")
	}
	key := runtimeAgentConversationAnchorMetadataKey(anchorID)
	if key == "" {
		return nil, nil
	}
	raw, err := r.stateRepo.runtimeAgentMetaValue(key)
	if err != nil {
		return nil, err
	}
	return parseConversationAnchorMetadata(raw)
}

func (s *Service) persistCurrentPublicChatSurfaceState(anchorIDs ...string) {
	if s == nil || s.isClosed() || s.chatStateRepo == nil {
		return
	}
	s.chatSurfaceMu.Lock()
	snapshot, err := s.capturePublicChatSurfaceSnapshotLocked(anchorIDs...)
	s.chatSurfaceMu.Unlock()
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("capture public chat surface state failed", "error", err)
		}
		return
	}
	if err := s.chatStateRepo.persistPublicChatSurfaceState(snapshot); err != nil {
		if s.logger != nil {
			s.logger.Warn("persist public chat surface state failed", "version", snapshot.Version, "error", err)
		}
	} else {
		s.chatSurfaceMu.Lock()
		s.markPersistedTranscriptLocked(snapshot)
		s.chatSurfaceMu.Unlock()
	}
}

// persistPublicChatSurfaceStateLocked is the fail-closed persistence path for
// irreversible public-chat state transitions. The caller must hold
// chatSurfaceMu for the entire capture and SQLite transaction so the in-memory
// transcript cannot advance independently of its durable representation.
// Best-effort projection updates continue to use
// persistCurrentPublicChatSurfaceState; they are not commit boundaries.
func (s *Service) persistPublicChatSurfaceStateLocked(anchorIDs ...string) error {
	return s.persistPublicChatSurfaceStateWithTxHookLocked(nil, anchorIDs...)
}

func (s *Service) persistPublicChatSurfaceStateWithTxHookLocked(txHook runtimeAgentStateTxHook, anchorIDs ...string) error {
	if s == nil || s.isClosed() || s.chatStateRepo == nil {
		return fmt.Errorf("public chat surface persistence unavailable")
	}
	snapshot, err := s.capturePublicChatSurfaceSnapshotLocked(anchorIDs...)
	if err != nil {
		return fmt.Errorf("capture public chat surface state: %w", err)
	}
	if err := s.chatStateRepo.persistPublicChatSurfaceStateWithTxHook(snapshot, txHook); err != nil {
		return fmt.Errorf("persist public chat surface state version %d: %w", snapshot.Version, err)
	}
	s.markPersistedTranscriptLocked(snapshot)
	return nil
}

func (s *Service) loadPublicChatSurfaceStateFromDB() error {
	if s == nil || s.chatStateRepo == nil {
		return nil
	}
	return s.chatStateRepo.loadPublicChatSurfaceStateFromDB(s)
}

func (r *publicChatSurfaceStateRepository) loadPublicChatSurfaceStateFromDB(s *Service) error {
	tx, err := r.backend.DB().BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	raw, err := readRuntimeAgentMetaValue(tx, runtimeAgentMetaPublicChatSurfaceStateKey)
	if err != nil || strings.TrimSpace(raw) == "" {
		return err
	}
	persisted, err := readConversationStartup(tx, raw)
	if err != nil {
		return err
	}
	versionRaw, err := readRuntimeAgentMetaValue(tx, runtimeAgentMetaPublicChatSurfaceVersionKey)
	if err != nil {
		return err
	}
	if versionRaw != "" {
		version, err := decodeSequenceValue(versionRaw)
		if err != nil {
			return err
		}
		persisted.Version = max(version, persisted.Version)
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if err := validatePersistedPublicChatConversationSingletons(persisted.Anchors); err != nil {
		return conversationStateRepairRefusal(err)
	}
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()
	s.chatSurfaceVersion = persisted.Version
	for key := range s.chatAnchors {
		delete(s.chatAnchors, key)
	}
	for key := range s.chatTurns {
		delete(s.chatTurns, key)
	}
	for key := range s.chatFollowUps {
		delete(s.chatFollowUps, key)
	}
	for key := range s.chatActiveByAgent {
		delete(s.chatActiveByAgent, key)
	}
	repaired := map[string]bool{}
	for _, item := range persisted.Anchors {
		if _, err := validateLocalAgentIdentity(item.OwnerUserID, item.RuntimeSourceRef, item.LocalAgentRef); err != nil {
			return fmt.Errorf("persisted conversation anchor %s local identity invalid: %w", item.ConversationAnchorID, err)
		}
		if err := validatePublicChatCommittedTranscript(item.CommittedTranscript); err != nil {
			return fmt.Errorf("persisted conversation anchor %s continuity invalid: %w", item.ConversationAnchorID, err)
		}
		if err := validateConversationSummaryCount(item.ConversationSummary, item.storedTurnCount); err != nil {
			return fmt.Errorf("persisted conversation anchor %s summary invalid: %w", item.ConversationAnchorID, err)
		}
		createdAt := time.Time{}
		updatedAt := time.Time{}
		if strings.TrimSpace(item.CreatedAt) != "" {
			if parsed, err := time.Parse(time.RFC3339Nano, item.CreatedAt); err == nil {
				createdAt = parsed.UTC()
			}
		}
		if strings.TrimSpace(item.UpdatedAt) != "" {
			if parsed, err := time.Parse(time.RFC3339Nano, item.UpdatedAt); err == nil {
				updatedAt = parsed.UTC()
			}
		}
		status := runtimev1.ConversationAnchorStatus(item.Status)
		switch status {
		case runtimev1.ConversationAnchorStatus_CONVERSATION_ANCHOR_STATUS_UNSPECIFIED:
			status = runtimev1.ConversationAnchorStatus_CONVERSATION_ANCHOR_STATUS_ACTIVE
		case runtimev1.ConversationAnchorStatus_CONVERSATION_ANCHOR_STATUS_ACTIVE,
			runtimev1.ConversationAnchorStatus_CONVERSATION_ANCHOR_STATUS_CLOSED:
		default:
			return fmt.Errorf("persisted conversation anchor %s status is invalid", item.ConversationAnchorID)
		}
		bindings := clonePublicChatExecutionBindings(item.Bindings)
		if len(bindings) == 0 && strings.TrimSpace(item.Binding.ModelID) != "" {
			bindings = publicChatExecutionBindings{"text.generate": item.Binding}
		}
		binding := item.Binding
		if strings.TrimSpace(binding.ModelID) == "" {
			binding = bindings["text.generate"]
		}
		if err := validateConversationContextSelection(item.ConversationContext, item.storedTurnCount); err != nil {
			return err
		}
		s.chatAnchors[item.ConversationAnchorID] = &publicChatAnchorState{
			LatestAcceptedTurnID:     item.LatestAcceptedTurnID,
			Recoveries:               clonePublicChatRecoveries(item.Recoveries),
			ConversationAnchorID:     item.ConversationAnchorID,
			AgentID:                  item.AgentID,
			LocalAgentRef:            item.LocalAgentRef,
			OwnerUserID:              item.OwnerUserID,
			RuntimeSourceRef:         item.RuntimeSourceRef,
			CallerAppID:              item.CallerAppID,
			RegisteredAppSubject:     item.RegisteredAppSubject,
			SubjectUserID:            item.SubjectUserID,
			ThreadID:                 item.ThreadID,
			Binding:                  binding,
			Bindings:                 bindings,
			ConfigRevision:           item.ConfigRevision,
			ActiveTurnID:             "",
			MaxTokens:                item.MaxTokens,
			Reasoning:                clonePublicChatReasoningConfig(item.Reasoning),
			CommittedTranscript:      clonePublicChatCommittedTranscript(item.CommittedTranscript),
			persistedTranscriptCount: item.storedTurnCount, coldFacts: true, coldFollowUpTurn: item.coldFollowUpTurn, coldFollowUpSequence: item.coldFollowUpSequence,
			ConversationSummary:         clonePublicChatConversationSummary(item.ConversationSummary),
			ConversationContext:         item.ConversationContext,
			ActiveTurnSnapshot:          fromPersistedPublicChatTurnSnapshot(item.ActiveTurnSnapshot),
			LastTurnSnapshot:            fromPersistedPublicChatTurnSnapshot(item.LastTurnSnapshot),
			CompletedTurnSnapshots:      fromPersistedPublicChatTurnSnapshotMap(item.CompletedTurnSnapshots),
			VoiceSidecars:               clonePublicChatVoiceSidecars(item.VoiceSidecars),
			VoiceRenderRequests:         cloneVoiceRenderRequests(item.VoiceRenderRequests),
			PendingFollowUpID:           item.PendingFollowUpID,
			EffectiveFreeContactEnabled: s.agents[item.LocalAgentRef] != nil && s.agents[item.LocalAgentRef].Agent.GetAutonomy().GetConfig().GetFreeContactEnabled(),
			Status:                      status,
			LastTurnID:                  item.LastTurnID,
			LastMessageID:               item.LastMessageID,
			LocalAppSequence:            item.LocalAppSequence,
			CreatedAt:                   createdAt,
			UpdatedAt:                   updatedAt,
		}
		if item.ActiveTurnID != "" {
			repaired[item.ConversationAnchorID] = true
		}
		if restored := s.chatAnchors[item.ConversationAnchorID]; restored != nil && restored.ActiveTurnSnapshot != nil {
			repaired[item.ConversationAnchorID] = true
			recovered := clonePublicChatTurnProjectionState(restored.ActiveTurnSnapshot)
			recovered.Status = publicChatTurnStatusInterrupted
			recovered.ReasonCode = runtimev1.ReasonCode_AI_STREAM_BROKEN
			recovered.Message = "public chat turn interrupted by runtime restart"
			if recovered.ActionStatus == publicChatActionStatusPlanned || recovered.ActionStatus == publicChatActionStatusStarted {
				recovered.ActionStatus = publicChatActionStatusFailed
				recovered.ActionReasonCode = runtimev1.ReasonCode_AI_STREAM_BROKEN
				recovered.ActionMessage = "public chat image action interrupted by runtime restart"
			}
			recovered.UpdatedAt = time.Now().UTC()
			restored.LastTurnSnapshot = recovered
			if restored.CompletedTurnSnapshots == nil {
				restored.CompletedTurnSnapshots = make(map[string]*publicChatTurnProjectionState)
			}
			restored.CompletedTurnSnapshots[recovered.TurnID] = clonePublicChatTurnProjectionState(recovered)
			restored.markTurnChanged(recovered.TurnID)
			restored.ActiveTurnSnapshot = nil
			restored.ActiveTurnID = ""
		}
	}
	for _, anchor := range s.chatAnchors {
		for id, projection := range anchor.CompletedTurnSnapshots {
			if projection == nil || publicChatTurnProjectionIsTerminal(projection) {
				continue
			}
			recovered := clonePublicChatTurnProjectionState(projection)
			recovered.Status = publicChatTurnStatusInterrupted
			recovered.ReasonCode = runtimev1.ReasonCode_AI_STREAM_BROKEN
			recovered.Message = "Media execution ended when Runtime restarted; the saved reply is kept."
			if recovered.ActionStatus == publicChatActionStatusPlanned || recovered.ActionStatus == publicChatActionStatusStarted {
				recovered.ActionStatus = publicChatActionStatusFailed
				recovered.ActionReasonCode = runtimev1.ReasonCode_AI_STREAM_BROKEN
				recovered.ActionMessage = "Media execution interrupted by Runtime restart."
			}
			repaired[anchor.ConversationAnchorID] = true
			anchor.CompletedTurnSnapshots[id] = recovered
			anchor.markTurnChanged(id)
			if anchor.LastTurnSnapshot != nil && anchor.LastTurnSnapshot.TurnID == id {
				anchor.LastTurnSnapshot = recovered
			}
		}
	}

	for _, item := range persisted.FollowUps {
		scheduledFor, err := time.Parse(time.RFC3339Nano, item.ScheduledFor)
		if err != nil {
			return fmt.Errorf("parse public chat follow-up scheduled time: %w", err)
		}
		var intent *hookIntent
		if len(item.HookIntent) > 0 {
			intent = &hookIntent{}
			if err := unmarshalHookIntentJSON(item.HookIntent, intent); err != nil {
				return fmt.Errorf("unmarshal public chat follow-up hook intent: %w", err)
			}
		}
		s.chatFollowUps[item.FollowUpID] = &publicChatFollowUpState{
			FollowUpID:           item.FollowUpID,
			Revision:             item.Revision,
			ConversationAnchorID: item.ConversationAnchorID,
			AgentID:              item.AgentID,
			CallerAppID:          item.CallerAppID,
			SubjectUserID:        item.SubjectUserID,
			ThreadID:             item.ThreadID,
			ScheduledFor:         scheduledFor.UTC(),
			ChainID:              item.ChainID,
			FollowUpDepth:        item.FollowUpDepth,
			MaxFollowUpTurns:     item.MaxFollowUpTurns,
			SourceTurnID:         item.SourceTurnID,
			SourceActionID:       item.SourceActionID,
			HookIntent:           intent,
		}
	}
	if len(repaired) > 0 {
		ids := make([]string, 0, len(repaired))
		for id := range repaired {
			ids = append(ids, id)
		}
		return s.persistPublicChatSurfaceStateLocked(ids...)
	}
	return nil
}

func validatePersistedPublicChatConversationSingletons(anchors []persistedPublicChatAnchor) error {
	anchorByOwnerAgent := make(map[string]string, len(anchors))
	for _, anchor := range anchors {
		ownerUserID := strings.TrimSpace(anchor.OwnerUserID)
		localAgentRef := strings.TrimSpace(anchor.LocalAgentRef)
		anchorID := strings.TrimSpace(anchor.ConversationAnchorID)
		if ownerUserID == "" || localAgentRef == "" || anchorID == "" {
			continue
		}
		key := ownerUserID + "\x00" + localAgentRef
		if existingAnchorID, duplicate := anchorByOwnerAgent[key]; duplicate {
			return fmt.Errorf(
				"multiple durable conversation anchors for owner_user_id %q and local_agent_ref %q: %q and %q",
				ownerUserID,
				localAgentRef,
				existingAnchorID,
				anchorID,
			)
		}
		anchorByOwnerAgent[key] = anchorID
	}
	for _, anchor := range anchors {
		if runtimev1.ConversationAnchorStatus(anchor.Status) ==
			runtimev1.ConversationAnchorStatus_CONVERSATION_ANCHOR_STATUS_CLOSED {
			return fmt.Errorf(
				"durable conversation anchor %q is closed and cannot satisfy LocalAgent singleton continuity",
				strings.TrimSpace(anchor.ConversationAnchorID),
			)
		}
	}
	return nil
}

func (s *Service) resolveCommittedChatTurnOrigin(agentID string, turnID string) stateEventOrigin {
	if s == nil {
		return stateEventOrigin{}
	}
	trimmedAgentID := strings.TrimSpace(agentID)
	trimmedTurnID := strings.TrimSpace(turnID)
	if trimmedAgentID == "" || trimmedTurnID == "" {
		return stateEventOrigin{}
	}
	s.chatSurfaceMu.Lock()
	defer s.chatSurfaceMu.Unlock()

	matches := make(map[string]stateEventOrigin)
	record := func(origin stateEventOrigin) {
		if strings.TrimSpace(origin.ConversationAnchorID) == "" || strings.TrimSpace(origin.OriginatingTurnID) == "" {
			return
		}
		key := origin.ConversationAnchorID + "|" + origin.OriginatingTurnID
		current, exists := matches[key]
		if !exists || (strings.TrimSpace(current.OriginatingStreamID) == "" && strings.TrimSpace(origin.OriginatingStreamID) != "") {
			matches[key] = origin
		}
	}

	if turn := s.chatTurns[trimmedTurnID]; turn != nil && strings.TrimSpace(turn.AgentID) == trimmedAgentID {
		record(stateEventOrigin{
			ConversationAnchorID: strings.TrimSpace(turn.ConversationAnchorID),
			OriginatingTurnID:    strings.TrimSpace(turn.TurnID),
			OriginatingStreamID:  strings.TrimSpace(turn.StreamID),
		})
	}
	for _, anchor := range s.chatAnchors {
		if anchor == nil || strings.TrimSpace(anchor.AgentID) != trimmedAgentID {
			continue
		}
		if snapshot := anchor.ActiveTurnSnapshot; snapshot != nil && strings.TrimSpace(snapshot.TurnID) == trimmedTurnID {
			record(stateEventOrigin{
				ConversationAnchorID: strings.TrimSpace(anchor.ConversationAnchorID),
				OriginatingTurnID:    trimmedTurnID,
			})
		}
		if snapshot := anchor.LastTurnSnapshot; snapshot != nil && strings.TrimSpace(snapshot.TurnID) == trimmedTurnID {
			record(stateEventOrigin{
				ConversationAnchorID: strings.TrimSpace(anchor.ConversationAnchorID),
				OriginatingTurnID:    trimmedTurnID,
			})
		}
	}
	if len(matches) != 1 {
		return stateEventOrigin{}
	}
	for _, origin := range matches {
		return origin
	}
	return stateEventOrigin{}
}
