package agentsession

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
)

const (
	ftsHighConfidenceThreshold = 0.65
	ftsAmbiguityMargin         = 0.15
	maxHandoffHistoryTurns     = 6

	// The store always partitions sessions by account_id. This scope never
	// substitutes for the registered subject used to deduplicate submissions.
	personalScopeKey = "personal"
)

func hasPersonalScope(decision accountservice.LocalAppCallerDecision) bool {
	return decision.HasActivatedDomain(DomainAgentLocal) && decision.HasActivatedDomain(string(localappop.DomainAgentPersonal))
}

func isPersonalSession(row *sessionRow) bool {
	kind := row.Record.GetSessionKind()
	return row.Record.GetPublisherScopeKey() == personalScopeKey && !row.ContentRestricted &&
		row.Record.GetTrustTier() == "trusted" && ((kind == "general_inbox" && row.Record.GetOwnerBodyKind() == "brain") || (kind == "pc_work" && row.Record.GetOwnerBodyKind() == DefaultPCNamespace))
}

// A fork may carry the source's title and history. Keep private sources private
// even when the caller can also manage the entire account.
func ordinarySessionScope(decision accountservice.LocalAppCallerDecision, source *sessionRow) string {
	if hasPersonalScope(decision) && (source == nil || isPersonalSession(source)) {
		return personalScopeKey
	}
	return subjectScopeKey(decision)
}

func (s *Service) authorizeSessionView(ctx context.Context, op localappop.Operation, personalOnly bool) (accountservice.LocalAppCallerDecision, error) {
	decision, err := s.authorize(ctx, op)
	if err != nil {
		return decision, err
	}
	if (decision.TrustClass == accountservice.LocalAppTrustClassRemote && !personalOnly) || (personalOnly && !hasPersonalScope(decision)) {
		return accountservice.LocalAppCallerDecision{}, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	return decision, nil
}

func canReadSessionView(decision accountservice.LocalAppCallerDecision, row *sessionRow, personalOnly bool) bool {
	if personalOnly {
		return isPersonalSession(row)
	}
	return readerCanAccessSession(decision, row.Record)
}

func readerCanAccessSession(decision accountservice.LocalAppCallerDecision, rec *runtimev1.WorkSessionRecord) bool {
	if rec == nil {
		return false
	}
	// Any App activating agent.session.manage (or agent.body.pc) sees the account overview
	// without any hardcoded built-in app_id privilege.
	if hasSessionManage(decision) {
		return true
	}
	if hasCompanionScope(decision) && (rec.GetSessionKind() == "companion" || rec.GetIsPrimaryCompanion()) {
		return true
	}
	scopeKey := subjectScopeKey(decision)
	return scopeKey != "" && rec.GetPublisherScopeKey() != "" &&
		(rec.GetPublisherScopeKey() == scopeKey || strings.HasPrefix(rec.GetPublisherScopeKey(), "channel:"+strings.TrimSpace(decision.RegisteredAppSubject)+":"))
}

// @nimi-authority: rule.nimi.runtime.agent-participation.named-pc-handoff-recipient
func (s *Service) canRouteToSession(ctx context.Context, decision accountservice.LocalAppCallerDecision, row *sessionRow) bool {
	return row != nil && readerCanAccessSession(decision, row.Record) &&
		(!row.ContentRestricted || s.readerCanAccessSessionContent(ctx, decision, row))
}

func (s *Service) authorizeFork(ctx context.Context, decision accountservice.LocalAppCallerDecision, source *sessionRow) error {
	if !s.canRouteToSession(ctx, decision, source) {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	// Consent to a named brief covers only that task, including its title.
	if source.ContentRestricted {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	return nil
}

func (s *Service) visibilityForReader(ctx context.Context, decision accountservice.LocalAppCallerDecision, personalOnly bool) readerVisibilityFilter {
	if personalOnly {
		return readerVisibilityFilter{PersonalOnly: true}
	}
	readerSub := strings.TrimSpace(decision.RegisteredAppSubject)
	recipientAuthorized := false
	if readerSub != "" && decision.HasActivatedDomain(DomainAgentBodyPC) {
		if ok, err := s.verifyNamedRecipient(ctx, decision.AccountID, readerSub, decision.AppID); err == nil && ok {
			recipientAuthorized = true
		}
	}
	if hasSessionManage(decision) {
		return readerVisibilityFilter{
			FullAccount:         true,
			RecipientAppID:      decision.AppID,
			ReaderSubject:       readerSub,
			RecipientAuthorized: recipientAuthorized,
		}
	}
	return readerVisibilityFilter{
		IncludeCompanion:    hasCompanionScope(decision),
		RecipientAppID:      decision.AppID,
		SubjectScopeKey:     subjectScopeKey(decision),
		ChannelPrefix:       "channel:" + readerSub + ":",
		ReaderSubject:       readerSub,
		RecipientAuthorized: recipientAuthorized,
	}
}

func readerCanAccessAttention(decision accountservice.LocalAppCallerDecision, att *runtimev1.PendingAttentionRecord) bool {
	if att == nil {
		return false
	}
	if hasSessionManage(decision) {
		return true
	}
	scopeKey := subjectScopeKey(decision)
	return scopeKey != "" && att.GetTrustScope() == scopeKey
}

func routeCandidates(matches []ftsMatch, personal bool, reason string) *runtimev1.RouteAndSubmitInputResponse {
	response := &runtimev1.RouteAndSubmitInputResponse{
		Outcome:     runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_AMBIGUOUS_CANDIDATES,
		RouteReason: reason,
	}
	for _, m := range matches[:min(len(matches), 3)] {
		rec := m.Row.Record
		candidate := &runtimev1.SessionRouteCandidate{
			WorkSessionRef: rec.WorkSessionRef, Title: rec.Title, SessionKind: rec.SessionKind, UpdatedAt: rec.UpdatedAt, Score: m.Score,
		}
		if !personal {
			candidate.OwnerBodyKind = rec.OwnerBodyKind
		}
		response.Candidates = append(response.Candidates, candidate)
	}
	return response
}

func deriveSessionTitle(text, workspaceRoot string) string {
	trimmed := strings.TrimSpace(text)
	if trimmed != "" {
		runes := []rune(trimmed)
		if len(runes) > 48 {
			return string(runes[:48]) + "…"
		}
		return trimmed
	}
	if ws := strings.TrimSpace(workspaceRoot); ws != "" {
		return filepath.Base(ws)
	}
	return "Untitled Session"
}

func sha256HexString(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// bodyIntentText is the literal user input admitted at the routing boundary.
func bodyIntentText(text, brief, root string, attachments []string, history []map[string]any) string {
	var parts []string
	if len(history) > 0 {
		raw, _ := json.Marshal(history)
		parts = append(parts, "Previous Nimi Home dialogue in chronological order:\n"+string(raw))
	}
	if brief = strings.TrimSpace(brief); brief != "" {
		parts = append(parts, "[Handoff Context]\n"+brief)
	}
	var paths []string
	for _, raw := range attachments {
		if raw = strings.TrimSpace(raw); raw == "" {
			continue
		}
		rel := raw
		if filepath.IsAbs(raw) {
			var err error
			rel, err = filepath.Rel(root, raw)
			if err != nil || root == "" || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				paths = append(paths, "- "+filepath.Base(raw)+" (outside active workspace; import into workspace to inspect)")
				continue
			}
		}
		paths = append(paths, "- "+filepath.ToSlash(rel))
	}
	if len(paths) > 0 {
		parts = append(parts, "[Attached Workspace Files]\n"+strings.Join(paths, "\n"))
	}
	if text = strings.TrimSpace(text); text != "" {
		parts = append(parts, text)
	}
	return strings.Join(parts, "\n\n")
}

func looksLikePCWorkIntent(req *runtimev1.RouteAndSubmitInputRequest) bool {
	if strings.TrimSpace(req.GetWorkspaceRoot()) != "" || req.GetWorkspaceWritable() {
		return true
	}
	if len(req.GetAttachmentPaths()) > 0 {
		return true
	}
	if strings.TrimSpace(req.GetHandoffBriefText()) != "" {
		return true
	}
	entry := strings.TrimSpace(req.GetEntrySurface())
	if entry == "pc_work" || entry == "pc_work_new_session" {
		return true
	}
	return false
}

func computeSubmissionPayloadHash(agentBinding string, req *runtimev1.RouteAndSubmitInputRequest) string {
	raw, _ := json.Marshal(struct {
		AgentBinding           string   `json:"agentBinding"`
		PersonalOnly           bool     `json:"personalOnly,omitempty"`
		Text                   string   `json:"text"`
		ExplicitWorkSessionRef string   `json:"explicitWorkSessionRef"`
		SelectedCandidateRef   string   `json:"selectedCandidateRef"`
		EntrySurface           string   `json:"entrySurface"`
		TrustTierHint          string   `json:"trustTierHint"`
		WorkspaceRoot          string   `json:"workspaceRoot"`
		WorkspaceWritable      bool     `json:"workspaceWritable"`
		AttachmentPaths        []string `json:"attachmentPaths"`
		WorkArtifactIDs        []string `json:"workArtifactIds,omitempty"`
		CardSourceSessionRef   string   `json:"cardSourceSessionRef"`
		CardSourceMaxSeq       int64    `json:"cardSourceMaxSeq"`
		CardSourceTurnRefs     []string `json:"cardSourceTurnRefs,omitempty"`
		HandoffBriefText       string   `json:"handoffBriefText"`
		ConfirmedReceiverRef   string   `json:"confirmedHandoffReceiverRef,omitempty"`
		ReplyToMessageRef      string   `json:"replyToMessageRef"`
		DelegationObjectID     string   `json:"delegationObjectId"`
	}{
		AgentBinding:           agentBinding,
		PersonalOnly:           req.GetPersonalOnly(),
		Text:                   req.GetText(),
		ExplicitWorkSessionRef: strings.TrimSpace(req.GetExplicitWorkSessionRef()),
		SelectedCandidateRef:   strings.TrimSpace(req.GetSelectedCandidateRef()),
		EntrySurface:           strings.TrimSpace(req.GetEntrySurface()),
		TrustTierHint:          strings.TrimSpace(req.GetTrustTierHint()),
		WorkspaceRoot:          strings.TrimSpace(req.GetWorkspaceRoot()),
		WorkspaceWritable:      req.GetWorkspaceWritable(),
		AttachmentPaths:        req.GetAttachmentPaths(),
		WorkArtifactIDs:        req.GetWorkArtifactIds(),
		CardSourceSessionRef:   strings.TrimSpace(req.GetCardSourceSessionRef()),
		CardSourceMaxSeq:       req.GetCardSourceMaxSeq(),
		CardSourceTurnRefs:     req.GetCardSourceTurnRefs(),
		HandoffBriefText:       req.GetHandoffBriefText(),
		ConfirmedReceiverRef:   req.GetConfirmedHandoffReceiverRef(),
		ReplyToMessageRef:      strings.TrimSpace(req.GetReplyToMessageRef()),
		DelegationObjectID:     strings.TrimSpace(req.GetDelegationObjectId()),
	})
	return sha256HexString(string(raw))
}

func isLowEntropyShortFollowUp(text string) bool {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return false
	}
	if len([]rune(trimmed)) > 16 {
		return false
	}
	lower := strings.ToLower(trimmed)
	for _, cue := range []string{"继续", "接着", "改一下", "再改", "重试", "看下", "怎么样", "好了吗", "continue", "keep going", "fix it", "retry", "update it", "next"} {
		if strings.Contains(lower, cue) {
			return true
		}
	}
	return false
}

func extractCommittedHandoffEvents(events []*runtimev1.BrainSessionEventEnvelope) ([]map[string]any, int32) {
	var committed []*runtimev1.BrainSessionEventEnvelope
	for _, ev := range events {
		et := strings.ToLower(strings.TrimSpace(ev.GetEventType()))
		if et == "user_message" || et == "assistant_message" {
			committed = append(committed, ev)
		}
	}
	// Interrupted questions may have no assistant message. Count actual
	// user turns rather than assuming every pair is a complete round.
	var turns int32
	for i := len(committed) - 1; i >= 0; i-- {
		if strings.EqualFold(strings.TrimSpace(committed[i].EventType), "user_message") {
			turns++
			if turns == maxHandoffHistoryTurns {
				committed = committed[i:]
				break
			}
		}
	}
	out := make([]map[string]any, 0, len(committed))
	for _, ev := range committed {
		var parsed map[string]any
		_ = json.Unmarshal([]byte(ev.GetPayloadJson()), &parsed)
		out = append(out, map[string]any{
			"seq":       ev.GetSeq(),
			"eventType": ev.GetEventType(),
			"payload":   parsed,
			"createdAt": ev.GetCreatedAt(),
		})
	}
	return out, turns
}

// RouteAndSubmitInput implements the Zero-Cloud-Model Three-Layer Router:
//   - External channel isolation (always runs before explicit anchor!)
//   - L1: explicit work_session_ref / selected_candidate_ref / handoff / promotion
//   - L2: deterministic rules (workspace binding, general_inbox 2h/10-turn sliding window)
//   - L3: local SQLite FTS5 Chinese overlapping-bigram BM25 + low-entropy follow-up gate (strictly outside write tx!)
//
// AMBIGUOUS_CANDIDATES returns a pure read-only preflight and NEVER writes runtime_session_submission.
// @nimi-authority: rule.nimi.runtime.agent-participation.multi-session-router
func (s *Service) RouteAndSubmitInput(ctx context.Context, req *runtimev1.RouteAndSubmitInputRequest) (*runtimev1.RouteAndSubmitInputResponse, error) {
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionRouteSubmit, personalOnly)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetAgentHandle()) == "" || strings.TrimSpace(req.GetRequestId()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if strings.TrimSpace(req.GetText()) == "" && strings.TrimSpace(req.GetHandoffBriefText()) == "" && len(req.GetAttachmentPaths()) == 0 && len(req.GetWorkArtifactIds()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	// Only explicit personal work may carry uploaded artifacts. Validate the
	// entire envelope before a receipt lookup, external routing or Body selection.
	if len(req.WorkArtifactIds) > maxWorkAttachments {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	if (personalOnly && !validPersonalInput(req, decision)) || (!personalOnly && (len(req.WorkArtifactIds) != 0 || len(req.CardSourceTurnRefs) != 0)) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	now := s.now().UTC()
	agentBinding, err := s.resolveAgentBinding(ctx, decision, req.GetAgentHandle(), personalOnly)
	if err != nil {
		return nil, err
	}
	requestID := strings.TrimSpace(req.GetRequestId())
	payloadHash := computeSubmissionPayloadHash(agentBinding, req)

	if (req.GetWorkspaceWritable() || strings.TrimSpace(req.GetWorkspaceRoot()) != "") && !hasSessionManage(decision) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}

	// Fast read-only idempotency check scoped to (account_id, caller_subject, request_id) + payload_hash.
	if existing, err := s.store.LookupSubmission(ctx, decision.AccountID, decision.RegisteredAppSubject, requestID, payloadHash); err != nil {
		if errors.Is(err, errSubmissionPayloadConflict) {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	} else if existing != nil {
		if personalOnly {
			return s.personalReceipt(ctx, decision, existing, nil, requestID)
		}
		s.projectSubmittedSession(ctx, decision, existing)
		return existing, nil
	}

	var (
		targetRow                *sessionRow
		existingTargetUpdate     bool
		explicitPermissionChange bool
		closeSourceInboxRef      string
		routeReason              string
		heuristicDowngraded      bool
		promotedTurns            int32
		handoffHistoryPayload    []map[string]any
	)

	callerScope := subjectScopeKey(decision)
	ordinaryScope := ordinarySessionScope(decision, nil)
	titleRoot := req.GetWorkspaceRoot()
	if ordinaryScope == personalScopeKey {
		// A file-only submission must not expose a local directory as its title.
		titleRoot = ""
	}

	// --- Layer 0 / 2A: External channel isolation MUST run BEFORE explicit anchor for ALL callers ---
	entrySurface := strings.TrimSpace(req.GetEntrySurface())
	trustHint := strings.ToLower(strings.TrimSpace(req.GetTrustTierHint()))
	isExternalChannel := strings.HasPrefix(entrySurface, "channel:") ||
		strings.Contains(strings.ToLower(entrySurface), "external") ||
		trustHint == "external" ||
		trustHint == "external_channel" ||
		trustHint == "untrusted" ||
		trustHint == "tainted"
	handoff := entrySurface == "pc_work_handoff" || strings.TrimSpace(req.GetHandoffBriefText()) != ""
	if handoff && (isExternalChannel || req.GetExplicitWorkSessionRef() != "" || req.GetSelectedCandidateRef() != "" || req.GetCardSourceSessionRef() != "" || strings.HasPrefix(entrySurface, "app.")) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if isExternalChannel {
		channelTag := entrySurface
		if channelTag == "" {
			channelTag = "external"
		}
		scopeKey := "channel:" + strings.TrimSpace(decision.RegisteredAppSubject) + ":" + channelTag
		existing, err := s.store.FindActiveExternalChannelSession(ctx, decision.AccountID, agentBinding, scopeKey)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if existing != nil {
			targetRow = existing
			existingTargetUpdate = true
			routeReason = "l2_external_channel_isolated_continue"
		} else {
			targetRow = &sessionRow{
				AccountID: decision.AccountID,
				Record: &runtimev1.WorkSessionRecord{
					WorkSessionRef:    newID("ws"),
					AgentBinding:      agentBinding,
					SessionKind:       "channel_external",
					OwnerBodyKind:     "brain",
					PublisherScopeKey: scopeKey,
					Title:             deriveSessionTitle(req.GetText(), ""),
					Status:            "active",
					TrustTier:         "external",
					PermissionMode:    "readonly",
					LatestReceiptJson: "{}",
				},
			}
			routeReason = "l2_external_channel_isolated_new"
		}
	}

	// --- Layer 1: Explicit target, __general_inbox__ sentinel, candidate selection ---
	forceNewSession := entrySurface == "new_session" || entrySurface == "pc_work_new_session"
	forceGeneralInbox := false
	if targetRow == nil {
		explicitRef := strings.TrimSpace(req.GetExplicitWorkSessionRef())
		if explicitRef == "" {
			explicitRef = strings.TrimSpace(req.GetSelectedCandidateRef())
		}
		if explicitRef == "__general_inbox__" {
			forceGeneralInbox = true
		} else if explicitRef != "" {
			sess, err := s.store.GetSession(ctx, decision.AccountID, explicitRef)
			if errors.Is(err, errSessionNotFound) {
				return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
			}
			if err != nil {
				return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			if isPersonalSession(sess) && sess.Record.AgentBinding != agentBinding {
				return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
			}
			if (personalOnly && (!isPersonalSession(sess) || sess.Record.GetSessionKind() != "pc_work")) ||
				(!personalOnly && !s.canRouteToSession(ctx, decision, sess)) {
				return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
			}
			if isPersonalInbox(sess.Record) {
				release, err := s.lockSessionStepContext(ctx, "inbox:"+sess.Record.AgentBinding)
				if err != nil {
					return nil, err
				}
				defer release()
			}
			targetRow = sess
			existingTargetUpdate = true
			if strings.TrimSpace(req.GetSelectedCandidateRef()) != "" {
				routeReason = "l1_candidate_confirmed"
			} else {
				routeReason = "l1_explicit_session_ref"
			}
		}
	}

	// A Body App can route an intent into its own registered execution surface.
	// Explicit anchors and external-channel isolation take precedence.
	if targetRow == nil && !forceGeneralInbox && strings.HasPrefix(entrySurface, "app."+decision.AppID+".") && decision.HasActivatedDomain(DomainAgentBodyApp) {
		namespace, err := s.appBodyNamespace(ctx, decision, entrySurface)
		if err != nil {
			return nil, err
		}
		targetRow = &sessionRow{AccountID: decision.AccountID, Record: &runtimev1.WorkSessionRecord{
			WorkSessionRef: newID("ws"), AgentBinding: agentBinding, SessionKind: "app_work",
			OwnerBodyKind: namespace, PublisherScopeKey: callerScope, Title: deriveSessionTitle(req.GetText(), ""),
			Status: "active", TrustTier: "trusted", PermissionMode: "plan-readonly", LatestReceiptJson: "{}",
		}}
		routeReason = "l1_registered_app_body"
	}

	// --- Layer 2B: Card promotion / Zhiyu editable brief handoff ---
	if targetRow == nil && !forceGeneralInbox && strings.TrimSpace(req.GetCardSourceSessionRef()) != "" {
		sourceRef := strings.TrimSpace(req.GetCardSourceSessionRef())
		src, err := s.store.GetSession(ctx, decision.AccountID, sourceRef)
		if errors.Is(err, errSessionNotFound) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
		}
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if personalOnly {
			if !isPersonalSession(src) || !isPersonalInbox(src.Record) || src.Record.AgentBinding != agentBinding {
				return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
			}
			if req.GetCardSourceMaxSeq() > src.Record.HeadSeq {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
			}
		} else if err := s.authorizeFork(ctx, decision, src); err != nil {
			return nil, err
		}
		// Never promote untrusted/external channel sessions into a trusted PC workspace!
		if src.Record.GetTrustTier() != "trusted" || src.Record.GetSessionKind() == "channel_external" {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
		maxSeq := req.GetCardSourceMaxSeq()
		events, err := s.store.ListBrainEvents(ctx, sourceRef, 0, maxSeq, 128)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if personalOnly {
			events = selectedInboxHistory(events, req.CardSourceTurnRefs)
		}
		handoffHistoryPayload, promotedTurns = extractCommittedHandoffEvents(events)
		if personalOnly && int(promotedTurns) != len(req.CardSourceTurnRefs) {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
		}
		permMode := "plan-readonly"
		if req.GetWorkspaceWritable() && strings.TrimSpace(req.GetWorkspaceRoot()) != "" && hasSessionManage(decision) {
			permMode = "workspace-edit"
		}
		if src.Record.GetIsGeneralInbox() {
			closeSourceInboxRef = sourceRef
		}
		targetRow = &sessionRow{
			AccountID:    decision.AccountID,
			TopicSummary: deriveSessionTitle(req.GetText(), titleRoot),
			Record: &runtimev1.WorkSessionRecord{
				WorkSessionRef:       newID("ws"),
				AgentBinding:         agentBinding,
				SessionKind:          "pc_work",
				OwnerBodyKind:        DefaultPCNamespace,
				PublisherScopeKey:    ordinarySessionScope(decision, src),
				ForkedFromSessionRef: sourceRef,
				ForkedAtSeq:          maxSeq,
				Title:                deriveSessionTitle(req.GetText(), titleRoot),
				Status:               "active",
				TrustTier:            src.Record.GetTrustTier(),
				WorkspaceRoot:        strings.TrimSpace(req.GetWorkspaceRoot()),
				PermissionMode:       permMode,
				LatestReceiptJson:    "{}",
			},
		}
		routeReason = "l2_light_qa_promoted_to_pc_work"
	}

	if targetRow == nil && !forceGeneralInbox && handoff {
		briefText := strings.TrimSpace(req.GetHandoffBriefText())
		if briefText == "" || utf8.RuneCountInString(briefText) > MaxHandoffBriefRunes {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		receiver, rErr := s.currentPCWorkReceiver(ctx, decision.AccountID)
		if rErr != nil && !errors.Is(rErr, ErrNamedRecipientUnavailable) {
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if rErr != nil || req.GetConfirmedHandoffReceiverRef() == "" || req.GetConfirmedHandoffReceiverRef() != receiver.Projection.GetActivitySourceRef() {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
		}
		permMode := "plan-readonly"
		if req.GetWorkspaceWritable() && strings.TrimSpace(req.GetWorkspaceRoot()) != "" && hasSessionManage(decision) {
			permMode = "workspace-edit"
		}
		targetRow = &sessionRow{
			AccountID:               decision.AccountID,
			TopicSummary:            "",
			HandoffSenderSubject:    strings.TrimSpace(decision.RegisteredAppSubject),
			HandoffRecipientSubject: receiver.Subject,
			HandoffRecipientAppID:   receiver.Projection.GetAppId(),
			ContentRestricted:       true,
			Record: &runtimev1.WorkSessionRecord{
				WorkSessionRef:    newID("ws"),
				AgentBinding:      agentBinding,
				SessionKind:       "pc_work",
				OwnerBodyKind:     DefaultPCNamespace,
				PublisherScopeKey: callerScope,
				Title:             deriveSessionTitle(firstNonEmpty(req.GetText(), briefText), req.GetWorkspaceRoot()),
				Status:            "active",
				TrustTier:         "trusted",
				WorkspaceRoot:     strings.TrimSpace(req.GetWorkspaceRoot()),
				PermissionMode:    permMode,
				LatestReceiptJson: "{}",
			},
		}
		routeReason = "l2_editable_brief_handoff"
	}

	// --- Layer 2C: Explicit workspace root routing ---
	if targetRow == nil && !forceGeneralInbox && strings.TrimSpace(req.GetWorkspaceRoot()) != "" {
		wsRoot := strings.TrimSpace(req.GetWorkspaceRoot())
		var existing *sessionRow
		if !forceNewSession && ordinaryScope != personalScopeKey {
			var err error
			existing, err = s.store.FindActiveSessionByWorkspace(ctx, decision.AccountID, agentBinding, wsRoot, s.visibilityForReader(ctx, decision, false))
			if err != nil {
				return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
		}
		if s.canRouteToSession(ctx, decision, existing) {
			targetRow = existing
			existingTargetUpdate = true
			routeReason = "l2_workspace_root_match"
		} else {
			permMode := "plan-readonly"
			if req.GetWorkspaceWritable() && hasSessionManage(decision) {
				permMode = "workspace-edit"
				// Personal work already carries the user's local folder grant.
				// A native Body starting its own session still starts in strict mode.
				if !personalOnly && entrySurface == "pc_work_new_session" {
					permMode = "strict"
				}
			}
			targetRow = &sessionRow{
				AccountID:    decision.AccountID,
				TopicSummary: deriveSessionTitle(req.GetText(), titleRoot),
				Record: &runtimev1.WorkSessionRecord{
					WorkSessionRef:    newID("ws"),
					AgentBinding:      agentBinding,
					SessionKind:       "pc_work",
					OwnerBodyKind:     DefaultPCNamespace,
					PublisherScopeKey: ordinaryScope,
					Title:             deriveSessionTitle(req.GetText(), titleRoot),
					Status:            "active",
					TrustTier:         "trusted",
					WorkspaceRoot:     wsRoot,
					PermissionMode:    permMode,
					LatestReceiptJson: "{}",
				},
			}
			routeReason = "l2_workspace_new_pc_work"
		}
	}

	// --- Layer 3: Local FTS5 Chinese Bigram BM25 + low-entropy short follow-up gate (strictly OUTSIDE write tx!) ---
	if targetRow == nil && !forceGeneralInbox && strings.TrimSpace(req.GetText()) != "" && !forceNewSession {
		readerVis := s.visibilityForReader(ctx, decision, ordinaryScope == personalScopeKey)
		readerVis.ContentOnly = true
		visible, err := s.store.QueryFTSCandidates(ctx, decision.AccountID, agentBinding, req.GetText(), readerVis, 5)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if len(visible) > 0 && visible[0].Score >= 0.45 && (readerVis.PersonalOnly || (len(visible) >= 2 && visible[0].Score-visible[1].Score < ftsAmbiguityMargin)) {
			return routeCandidates(visible, readerVis.PersonalOnly, "l3_fts5_ambiguous_candidates"), nil
		}
		if !readerVis.PersonalOnly && len(visible) >= 1 && visible[0].Score >= ftsHighConfidenceThreshold &&
			(len(visible) == 1 || (visible[0].Score-visible[1].Score) >= ftsAmbiguityMargin) {
			targetRow = visible[0].Row
			existingTargetUpdate = true
			routeReason = "l3_fts5_confident_continue"
			if targetRow.Record.GetSessionKind() == "pc_work" && targetRow.Record.GetPermissionMode() == "workspace-edit" {
				targetRow.Record.PermissionMode = "plan-readonly"
				explicitPermissionChange = true
				heuristicDowngraded = true
			}
		} else if isLowEntropyShortFollowUp(req.GetText()) {
			statusFilter := "active"
			if readerVis.PersonalOnly {
				statusFilter = ""
			}
			recent, _, _, err := s.store.ListSessions(ctx, decision.AccountID, agentBinding, false, []string{"pc_work"}, statusFilter, "", readerVis, 3, "")
			if err != nil {
				return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			if len(recent) >= 2 || (readerVis.PersonalOnly && len(recent) == 1) {
				var candidates []ftsMatch
				for _, r := range recent {
					candidates = append(candidates, ftsMatch{Row: r, Score: 0.5})
				}
				return routeCandidates(candidates, readerVis.PersonalOnly, "l3_low_entropy_followup_ambiguous"), nil
			}
		}
	}

	// --- Layer 2D: Fallback to general_inbox (2h / 10-turn sliding window) or new pc_work ---
	if targetRow == nil {
		if !forceGeneralInbox && looksLikePCWorkIntent(req) {
			permMode := "plan-readonly"
			if req.GetWorkspaceWritable() && strings.TrimSpace(req.GetWorkspaceRoot()) != "" && hasSessionManage(decision) {
				permMode = "workspace-edit"
			}
			targetRow = &sessionRow{
				AccountID:    decision.AccountID,
				TopicSummary: deriveSessionTitle(req.GetText(), titleRoot),
				Record: &runtimev1.WorkSessionRecord{
					WorkSessionRef:    newID("ws"),
					AgentBinding:      agentBinding,
					SessionKind:       "pc_work",
					OwnerBodyKind:     DefaultPCNamespace,
					PublisherScopeKey: ordinaryScope,
					Title:             deriveSessionTitle(req.GetText(), titleRoot),
					Status:            "active",
					TrustTier:         "trusted",
					WorkspaceRoot:     strings.TrimSpace(req.GetWorkspaceRoot()),
					PermissionMode:    permMode,
					LatestReceiptJson: "{}",
				},
			}
			routeReason = "l2_new_pc_work"
		} else {
			// Keep discovery, commit and turn registration in the same order on
			// simultaneous first questions from the two personal entry points.
			if ordinaryScope == personalScopeKey {
				release, err := s.lockSessionStepContext(ctx, "inbox:"+agentBinding)
				if err != nil {
					return nil, err
				}
				defer release()
			}
			inbox, err := s.store.FindActiveGeneralInbox(ctx, decision.AccountID, agentBinding, s.visibilityForReader(ctx, decision, ordinaryScope == personalScopeKey), now)
			if err != nil {
				return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			// The tenth turn is still readable. Only the next submission rolls over.
			if inbox != nil && inbox.InboxTurnCount >= 10 {
				inbox = nil
			}
			if inbox != nil {
				targetRow = inbox
				existingTargetUpdate = true
				routeReason = "l2_general_inbox_continue"
			} else {
				targetRow = &sessionRow{
					AccountID:      decision.AccountID,
					InboxTurnCount: 1,
					TopicSummary:   deriveSessionTitle(req.GetText(), ""),
					Record: &runtimev1.WorkSessionRecord{
						WorkSessionRef:    newID("ws"),
						AgentBinding:      agentBinding,
						SessionKind:       "general_inbox",
						OwnerBodyKind:     "brain",
						PublisherScopeKey: ordinaryScope,
						IsGeneralInbox:    true,
						Title:             deriveSessionTitle(req.GetText(), ""),
						Status:            "active",
						TrustTier:         "trusted",
						PermissionMode:    "readonly",
						LatestReceiptJson: "{}",
					},
				}
				routeReason = "l2_general_inbox_new"
			}
		}
	}

	if heuristicDowngraded {
		routeReason += "+downgraded_plan_readonly"
	}

	commitIn := routedCommitInput{
		AccountID:                decision.AccountID,
		CallerSubject:            decision.RegisteredAppSubject,
		ClientSubmissionID:       requestID,
		SubmissionPayloadHash:    payloadHash,
		Session:                  targetRow,
		ExistingSessionUpdate:    existingTargetUpdate,
		ExplicitPermissionChange: explicitPermissionChange,
		CloseSourceInboxRef:      closeSourceInboxRef,
		Outcome:                  runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_ACCEPTED,
		RouteReason:              routeReason,
		PromotedTurns:            promotedTurns,
		WorkArtifactIDs:          req.GetWorkArtifactIds(),
		Now:                      now,
	}

	if targetRow.Record.GetOwnerBodyKind() != "" && targetRow.Record.GetOwnerBodyKind() != "brain" {
		payloadMap := map[string]any{
			"bodyInputText":     bodyIntentText(req.GetText(), req.GetHandoffBriefText(), targetRow.Record.GetWorkspaceRoot(), req.GetAttachmentPaths(), handoffHistoryPayload),
			"text":              req.GetText(),
			"entrySurface":      entrySurface,
			"workspaceWritable": req.GetWorkspaceWritable(),
			"attachmentPaths":   req.GetAttachmentPaths(),
			"handoffBriefText":  req.GetHandoffBriefText(),
			"replyToMessageRef": req.GetReplyToMessageRef(),
			"routeReason":       routeReason,
		}
		if len(handoffHistoryPayload) > 0 {
			payloadMap["handoffHistory"] = handoffHistoryPayload
		}
		bodyContinuation := !personalOnly && req.GetExplicitWorkSessionRef() == targetRow.Record.WorkSessionRef && decision.HasActivatedDomain(DomainAgentBodyPC)
		if err := s.prepareBodyIntent(ctx, decision, &commitIn, req.GetConfirmedHandoffReceiverRef(), bodyContinuation, payloadMap); err != nil {
			return nil, err
		}
	} else {
		payloadBytes, _ := json.Marshal(map[string]any{
			"role":            "user",
			"requestId":       requestID,
			"text":            req.GetText(),
			"attachmentPaths": req.GetAttachmentPaths(),
			"entrySurface":    entrySurface,
		})
		commitIn.BrainEvent = &runtimev1.BrainSessionEventEnvelope{
			EventType:   "user_message",
			PayloadJson: string(payloadBytes),
		}
		if isPersonalInbox(targetRow.Record) {
			commitIn.BrainEvent.EventId = personalTurnRef(decision, targetRow.Record.WorkSessionRef, requestID)
		}
		if existingTargetUpdate && isPersonalInbox(targetRow.Record) {
			s.mu.Lock()
			previous, active := s.brainTurnCancels[targetRow.Record.WorkSessionRef]
			s.mu.Unlock()
			if active {
				commitIn.InterruptedTurn = previous.stoppedEvent()
			}
		}
	}

	resp, deduplicated, err := s.store.CommitRoutedSubmission(ctx, commitIn)
	if err != nil {
		return nil, routedCommitError(err)
	}
	if !deduplicated {
		if commitIn.OutboxEnvelope != nil {
			s.notifyOutboxSubscribers(decision.AccountID, commitIn.OutboxEnvelope.GetDeviceId(), commitIn.OutboxEnvelope.GetCapabilityNamespace(), commitIn.OutboxEnvelope)
		}
		if commitIn.BrainEvent != nil {
			s.notifyBrainEventSubscribers(commitIn.InterruptedTurn, 0)
			s.notifyBrainEventSubscribers(commitIn.BrainEvent, 0)
			s.maybeStartBrainTurn(decision, targetRow.Record, req.GetText(), requestID, commitIn.BrainEvent.EventId)
		}
		changed := []*runtimev1.WorkSessionRecord{targetRow.Record}
		if closeSourceInboxRef != "" {
			changed = append(changed, &runtimev1.WorkSessionRecord{WorkSessionRef: closeSourceInboxRef})
		}
		s.notifyOverviewChange(decision.AccountID, changed, nil)
	}
	if personalOnly {
		return s.personalReceipt(ctx, decision, resp, targetRow, requestID)
	}
	if deduplicated {
		s.projectSubmittedSession(ctx, decision, resp)
	} else {
		resp.WorkSessionRecord = s.projectSessionForReader(ctx, decision, targetRow)
		resp.HandoffReceiver = resp.WorkSessionRecord.GetHandoffReceiver()
	}
	return resp, nil
}

func (s *Service) projectSubmittedSession(ctx context.Context, decision accountservice.LocalAppCallerDecision, receipt *runtimev1.RouteAndSubmitInputResponse) {
	row, err := s.store.GetSessionIncludingDeleting(ctx, decision.AccountID, receipt.GetResolvedWorkSessionRef())
	if err != nil || row == nil || !readerCanAccessSession(decision, row.Record) {
		receipt.WorkSessionRecord = nil
		return
	}
	receipt.WorkSessionRecord = s.projectSessionForReader(ctx, decision, row)
	receipt.HandoffReceiver = receipt.WorkSessionRecord.GetHandoffReceiver()
}

func (s *Service) SplitOrRedirectInput(ctx context.Context, req *runtimev1.SplitOrRedirectInputRequest) (*runtimev1.SplitOrRedirectInputResponse, error) {
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionSplitRedirect, personalOnly)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetSourceWorkSessionRef()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if req.GetTargetWorkSessionRef() != "" {
		return nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID, grpcerr.ReasonOptions{Message: "Splitting creates a new session. Leave target_work_session_ref empty."})
	}
	if len(req.WorkArtifactIds) > maxWorkAttachments {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	sourceRef := strings.TrimSpace(req.GetSourceWorkSessionRef())
	reqID := strings.TrimSpace(req.GetRequestId())
	sourceOutbox := strings.TrimSpace(req.GetSourceOutboxId())
	var agent string
	if personalOnly {
		if reqID == "" || req.GetTargetSessionKind() != "" && req.GetTargetSessionKind() != "pc_work" ||
			(req.GetWorkspaceRoot() != "" || req.GetWorkspaceWritable()) &&
				(decision.TrustClass == accountservice.LocalAppTrustClassRemote || !hasSessionManage(decision) || strings.TrimSpace(req.GetWorkspaceRoot()) == "") {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		agent, err = s.resolveAgentBinding(ctx, decision, req.GetAgentHandle(), true)
		if err != nil {
			return nil, err
		}
	} else if req.SourceOutboxId != nil || len(req.GetWorkArtifactIds()) != 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	src, err := s.store.GetSessionIncludingDeleting(ctx, decision.AccountID, sourceRef)
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if personalOnly {
		if !isPersonalSession(src) || src.Record.AgentBinding != agent {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
		}
		if (src.Record.SessionKind == "pc_work" && (sourceOutbox == "" || req.GetSourceEventSeq() != 0)) ||
			(src.Record.SessionKind == "general_inbox" && req.SourceOutboxId != nil) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
	} else if err := s.authorizeFork(ctx, decision, src); err != nil {
		return nil, err
	}
	targetKind := strings.ToLower(strings.TrimSpace(req.GetTargetSessionKind()))
	if targetKind == "" {
		targetKind = "pc_work"
	}
	switch targetKind {
	case "pc_work", "general_inbox", "channel_external":
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if (req.GetWorkspaceWritable() || strings.TrimSpace(req.GetWorkspaceRoot()) != "") && !hasSessionManage(decision) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	isSourceExternal := src.Record.GetTrustTier() != "trusted" || src.Record.GetSessionKind() == "channel_external"
	if isSourceExternal && targetKind != "channel_external" {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	// The source tombstone retains visibility, while the submission owns the original receipt.
	fields := []any{"split", sourceRef, req.GetSourceEventSeq(), targetKind, strings.TrimSpace(req.GetTitle()), strings.TrimSpace(req.GetWorkspaceRoot()), req.GetWorkspaceWritable()}
	if personalOnly || req.ConfirmedHandoffReceiverRef != nil {
		fields = append(fields, personalOnly, agent, sourceOutbox, req.GetConfirmedHandoffReceiverRef(), req.GetWorkArtifactIds())
	}
	splitPayload, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	payloadHash := sha256HexString(string(splitPayload))
	receipt, err := s.store.LookupSubmission(ctx, decision.AccountID, decision.RegisteredAppSubject, reqID, payloadHash)
	if errors.Is(err, errSubmissionPayloadConflict) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if receipt != nil {
		return s.splitReceipt(ctx, decision, receipt, personalOnly)
	}
	if src.DeletedAt != "" || src.Record.GetStatus() == "deleting" || src.Record.GetStatus() == "deleted" {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	now := s.now().UTC()
	sourceSeq := req.GetSourceEventSeq()
	personalInbox := isPersonalInbox(src.Record)
	if personalInbox && (sourceSeq <= 0 || sourceSeq > src.Record.HeadSeq) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if sourceSeq <= 0 {
		sourceSeq = src.Record.GetHeadSeq()
	}
	var movedText string
	var movedSeq int64
	if sourceOutbox != "" {
		instructions, err := s.store.workInstructions(ctx, decision.AccountID, sourceRef, sourceOutbox)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if len(instructions) == 0 {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
		}
		movedText = instructions[0].Text
		if strings.TrimSpace(movedText) == "" {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
		}
	} else {
		// Keep the moved marker when locating the displayed question. Filtering
		// it out first would let a second split silently pick the previous turn.
		events, err := s.store.listRecentBrainEvents(ctx, sourceRef, sourceSeq, 64)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		var fallbackSeq int64
		fallbackText := ""
		for i := len(events) - 1; i >= 0; i-- {
			ev := events[i]
			if ev == nil || (!personalInbox && ev.MovedToWorkSessionRef != "") {
				continue
			}
			var payload map[string]any
			_ = json.Unmarshal([]byte(ev.GetPayloadJson()), &payload)
			text, _ := payload["text"].(string)
			text = strings.TrimSpace(text)
			if text == "" {
				continue
			}
			if fallbackText == "" {
				fallbackText = text
				fallbackSeq = ev.GetSeq()
			}
			if strings.EqualFold(strings.TrimSpace(ev.GetEventType()), "user_message") {
				movedText = text
				movedSeq = ev.GetSeq()
				break
			}
		}
		if movedText == "" {
			if personalInbox {
				return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
			}
			movedText = fallbackText
			movedSeq = fallbackSeq
		}
	}

	ownerBodyKind := DefaultPCNamespace
	if targetKind != "pc_work" {
		ownerBodyKind = "brain"
	}
	scope := subjectScopeKey(decision)
	titleRoot := req.GetWorkspaceRoot()
	if targetKind != "channel_external" {
		scope = ordinarySessionScope(decision, src)
		if scope == personalScopeKey {
			titleRoot = ""
		}
	}
	title := strings.TrimSpace(req.GetTitle())
	if title == "" {
		if strings.TrimSpace(movedText) != "" {
			title = deriveSessionTitle(movedText, titleRoot)
		} else if srcTitle := strings.TrimSpace(src.Record.GetTitle()); srcTitle != "" && srcTitle != "Untitled Session" {
			title = srcTitle
		} else {
			title = deriveSessionTitle(movedText, titleRoot)
		}
	}
	permMode := "plan-readonly"
	if req.GetWorkspaceWritable() && strings.TrimSpace(req.GetWorkspaceRoot()) != "" {
		permMode = "workspace-edit"
	}
	targetTrustTier := src.Record.GetTrustTier()
	if targetTrustTier == "" {
		targetTrustTier = "trusted"
	}
	targetRow := &sessionRow{
		AccountID:    decision.AccountID,
		TopicSummary: title,
		Record: &runtimev1.WorkSessionRecord{
			WorkSessionRef:       newID("ws"),
			AgentBinding:         src.Record.GetAgentBinding(),
			SessionKind:          targetKind,
			OwnerBodyKind:        ownerBodyKind,
			PublisherScopeKey:    scope,
			ForkedFromSessionRef: src.Record.GetWorkSessionRef(),
			ForkedAtSeq:          sourceSeq,
			Title:                title,
			Status:               "active",
			TrustTier:            targetTrustTier,
			WorkspaceRoot:        strings.TrimSpace(req.GetWorkspaceRoot()),
			PermissionMode:       permMode,
			LatestReceiptJson:    "{}",
		},
	}

	if reqID == "" {
		reqID = newID("split")
	}
	commitIn := routedCommitInput{
		AccountID:              decision.AccountID,
		CallerSubject:          decision.RegisteredAppSubject,
		ClientSubmissionID:     reqID,
		SubmissionPayloadHash:  payloadHash,
		Session:                targetRow,
		MoveSourceEventSession: src.Record.GetWorkSessionRef(),
		MoveSourceEventSeq:     movedSeq,
		Outcome:                runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_ACCEPTED,
		RouteReason:            "split_or_redirect",
		WorkArtifactIDs:        req.GetWorkArtifactIds(),
		Now:                    now,
	}
	if ownerBodyKind != "brain" {
		payload := map[string]any{
			"text": movedText, "bodyInputText": movedText,
			"forkedFromSessionRef": src.Record.WorkSessionRef, "forkedAtSeq": sourceSeq,
			"workspaceWritable": req.GetWorkspaceWritable(),
		}
		if sourceOutbox != "" {
			payload["forkedFromOutboxId"] = sourceOutbox
		}
		if err := s.prepareBodyIntent(ctx, decision, &commitIn, req.GetConfirmedHandoffReceiverRef(), false, payload); err != nil {
			return nil, err
		}
	} else {
		payloadBytes, _ := json.Marshal(map[string]any{"role": "user", "requestId": reqID, "text": movedText, "redirectedFrom": src.Record.GetWorkSessionRef()})
		commitIn.BrainEvent = &runtimev1.BrainSessionEventEnvelope{
			EventType:   "user_message",
			PayloadJson: string(payloadBytes),
		}
		if isPersonalInbox(targetRow.Record) {
			commitIn.BrainEvent.EventId = personalTurnRef(decision, targetRow.Record.WorkSessionRef, reqID)
		}
	}

	resp, deduplicated, err := s.store.CommitRoutedSubmission(ctx, commitIn)
	if err != nil {
		return nil, routedCommitError(err)
	}
	if !deduplicated {
		if commitIn.OutboxEnvelope != nil {
			s.notifyOutboxSubscribers(decision.AccountID, commitIn.OutboxEnvelope.GetDeviceId(), commitIn.OutboxEnvelope.GetCapabilityNamespace(), commitIn.OutboxEnvelope)
		}
		if commitIn.BrainEvent != nil {
			s.notifyBrainEventSubscribers(commitIn.BrainEvent, 0)
			s.maybeStartBrainTurn(decision, targetRow.Record, movedText, reqID, commitIn.BrainEvent.EventId)
		}
		changed := []*runtimev1.WorkSessionRecord{targetRow.Record}
		if movedSeq > 0 {
			changed = append(changed, src.Record)
		}
		s.notifyOverviewChange(decision.AccountID, changed, nil)
	}
	return s.splitReceipt(ctx, decision, resp, personalOnly)
}

func routedCommitError(err error) error {
	switch {
	case errors.Is(err, errWorkAttachmentNotFound):
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
	case errors.Is(err, errReceiverLookup):
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	case errors.Is(err, errSessionConflict):
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
	case errors.Is(err, errSubmissionPayloadConflict):
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	case errors.Is(err, errSessionNotFound):
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	default:
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
}

func (s *Service) splitReceipt(ctx context.Context, decision accountservice.LocalAppCallerDecision, resp *runtimev1.RouteAndSubmitInputResponse, personalOnly bool) (*runtimev1.SplitOrRedirectInputResponse, error) {
	if personalOnly {
		row, err := s.store.GetSession(ctx, decision.AccountID, resp.GetResolvedWorkSessionRef())
		if err != nil && !errors.Is(err, errSessionNotFound) {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if row == nil || !isPersonalSession(row) || row.Record.SessionKind != "pc_work" {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
		}
		if original := resp.GetWorkSessionRecord(); original != nil {
			row.Record = original
		}
		return &runtimev1.SplitOrRedirectInputResponse{TargetWorkSessionRef: row.Record.WorkSessionRef, OutboxId: resp.GetOutboxId(), WorkSessionRecord: s.projectSessionView(ctx, decision, row, true)}, nil
	}
	// Preserve the committed receipt across retries; only the receiver's launch
	// selector is a live projection of the subject selected at submission.
	if rec := resp.GetWorkSessionRecord(); rec != nil {
		row, err := s.store.GetSessionIncludingDeleting(ctx, decision.AccountID, resp.GetResolvedWorkSessionRef())
		if err == nil && row.HandoffRecipientSubject != "" {
			rec.HandoffReceiver = s.projectSessionForReader(ctx, decision, row).GetHandoffReceiver()
		}
	}
	return &runtimev1.SplitOrRedirectInputResponse{
		TargetWorkSessionRef: resp.GetResolvedWorkSessionRef(),
		OutboxId:             resp.GetOutboxId(),
		WorkSessionRecord:    resp.GetWorkSessionRecord(),
	}, nil
}

func (s *Service) GetSession(ctx context.Context, req *runtimev1.GetSessionRequest) (*runtimev1.GetSessionResponse, error) {
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionGet, personalOnly)
	if err != nil {
		return nil, err
	}
	ref := strings.TrimSpace(req.GetWorkSessionRef())
	var sess *sessionRow
	if req != nil && req.InboxAgentHandle != nil {
		if !personalOnly || ref != "" || strings.TrimSpace(req.GetInboxAgentHandle()) == "" {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		agent, resolveErr := s.resolveAgentBinding(ctx, decision, req.GetInboxAgentHandle(), true)
		if resolveErr != nil {
			return nil, resolveErr
		}
		sess, err = s.store.FindActiveGeneralInbox(ctx, decision.AccountID, agent, readerVisibilityFilter{PersonalOnly: true}, s.now().UTC())
		if err == nil && sess == nil {
			return &runtimev1.GetSessionResponse{}, nil
		}
	} else if ref != "" {
		sess, err = s.store.GetSession(ctx, decision.AccountID, ref)
	} else {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !canReadSessionView(decision, sess, personalOnly) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	out := &runtimev1.GetSessionResponse{WorkSessionRecord: s.projectSessionView(ctx, decision, sess, personalOnly)}
	if personalOnly && sess.Record.SessionKind == "pc_work" {
		out.Instructions, err = s.store.workInstructions(ctx, decision.AccountID, ref, "")
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		out.AttentionItems, err = s.store.personalAttention(ctx, decision.AccountID, "", ref, true, s.now().UTC())
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
	}
	if req.GetIncludeRecentEvents() && s.canReadBrainEvents(ctx, decision, sess, personalOnly) {
		limit := int(req.GetMaxEvents())
		if limit <= 0 || limit > 200 {
			limit = 50
		}
		events, err := s.store.listRecentBrainEvents(ctx, sess.Record.GetWorkSessionRef(), sess.Record.HeadSeq, limit)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if personalOnly {
			events = projectInboxHistory(events)
		}
		out.RecentEvents = events
	}
	return out, nil
}

func (s *Service) ListSessions(ctx context.Context, req *runtimev1.ListSessionsRequest) (*runtimev1.ListSessionsResponse, error) {
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionList, personalOnly)
	if err != nil {
		return nil, err
	}
	agentFilter := strings.TrimSpace(req.GetAgentHandle())
	if agentFilter != "" {
		resolved, rErr := s.resolveAgentBinding(ctx, decision, agentFilter, personalOnly)
		if rErr != nil {
			return nil, rErr
		}
		agentFilter = resolved
	}
	rows, totalVisible, nextPageToken, err := s.store.ListSessions(
		ctx,
		decision.AccountID,
		agentFilter,
		req.GetIncludeArchived(),
		req.GetSessionKinds(),
		req.GetStatusFilter(),
		req.GetSearchQuery(),
		s.visibilityForReader(ctx, decision, personalOnly),
		int(req.GetPageSize()),
		req.GetPageToken(),
	)
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	items := make([]*runtimev1.WorkSessionRecord, 0, len(rows))
	for _, r := range rows {
		items = append(items, s.projectSessionView(ctx, decision, r, personalOnly))
	}
	return &runtimev1.ListSessionsResponse{
		Items:             items,
		NextPageToken:     nextPageToken,
		TotalVisibleCount: uint32(totalVisible),
	}, nil
}

func (s *Service) UpdateSession(ctx context.Context, req *runtimev1.UpdateSessionRequest) (*runtimev1.UpdateSessionResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentSessionUpdate)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	// Strict status & permission_mode allowlists: UpdateSession may never bypass DeleteSession or escalate permissions.
	if st := strings.TrimSpace(req.GetStatus()); st != "" {
		switch st {
		case "active", "archived", "paused":
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
	}
	if pm := strings.TrimSpace(req.GetPermissionMode()); pm != "" {
		switch pm {
		case "readonly", "plan-readonly", "strict", "workspace-edit", "companion":
		default:
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		if (pm == "workspace-edit" || pm == "strict") && !hasSessionManage(decision) {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
	}
	existing, err := s.store.GetSession(ctx, decision.AccountID, strings.TrimSpace(req.GetWorkSessionRef()))
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !readerCanAccessSession(decision, existing.Record) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if (req.Title != nil || req.PermissionMode != nil || req.WorkspaceRoot != nil) && !s.readerCanAccessSessionContent(ctx, decision, existing) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	updated, err := s.store.UpdateSessionFields(ctx, decision.AccountID, req, s.now().UTC())
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	s.notifyOverviewChange(decision.AccountID, []*runtimev1.WorkSessionRecord{updated.Record}, nil)
	return &runtimev1.UpdateSessionResponse{WorkSessionRecord: s.projectSessionForReader(ctx, decision, updated)}, nil
}

func (s *Service) completeSessionDeletion(ctx context.Context, accountID string, existing *sessionRow) (*sessionRow, string, uint32, error) {
	ref := existing.Record.GetWorkSessionRef()
	unlock, err := s.lockSessionStepContext(ctx, "delete:"+ref)
	if err != nil {
		return nil, "", 0, err
	}
	defer unlock()
	existing, err = s.store.GetSessionIncludingDeleting(ctx, accountID, ref)
	if err != nil {
		return nil, "", 0, err
	}
	s.cancelBrainTurn(ref)

	// Tombstone and enqueue Body purge in one sessions.db transaction. The nullable
	// count remains a durable cleanup obligation until Cognition acknowledges it.
	deleted, env, err := s.store.MarkSessionDeletedAndEnqueuePurge(ctx, accountID, ref, s.now().UTC())
	if err != nil {
		return nil, "", 0, err
	}
	if env != nil {
		s.notifyOutboxSubscribers(accountID, env.GetDeviceId(), env.GetCapabilityNamespace(), env)
	}
	if existing.DeletedAt == "" {
		s.notifyOverviewChange(accountID, nil, []*runtimev1.WorkSessionRecord{deleted.Record})
	}
	if err := s.deleteWorkAttachments(ctx, accountID, ref); err != nil {
		return nil, "", 0, err
	}
	var count sql.NullInt64
	var outboxID string
	err = s.store.readDB.QueryRowContext(ctx, `SELECT forgotten_memory_count,
		COALESCE((SELECT outbox_id FROM runtime_body_outbox WHERE account_id = s.account_id
		AND work_session_ref = s.work_session_ref AND command_kind = ? ORDER BY created_at LIMIT 1), '')
		FROM runtime_session s WHERE account_id = ? AND work_session_ref = ?`,
		runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_SESSION, accountID, ref).Scan(&count, &outboxID)
	if err != nil {
		return nil, "", 0, err
	}
	if !count.Valid {
		var forgotten uint32
		s.mu.Lock()
		cleanup := s.memoryCleanupHook
		s.mu.Unlock()
		if cleanup != nil {
			forgotten, err = cleanup(ctx, accountID, deleted.Record.GetAgentBinding(), ref)
			if err != nil {
				return nil, "", 0, err
			}
		}
		err = s.store.writeDB.QueryRowContext(ctx, `UPDATE runtime_session SET forgotten_memory_count =
			COALESCE(forgotten_memory_count, ?) WHERE account_id = ? AND work_session_ref = ?
			RETURNING forgotten_memory_count`, forgotten, accountID, ref).Scan(&count)
		if err != nil {
			return nil, "", 0, err
		}
	}
	return deleted, outboxID, uint32(count.Int64), nil
}

func (s *Service) DeleteSession(ctx context.Context, req *runtimev1.DeleteSessionRequest) (*runtimev1.DeleteSessionResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentSessionDelete)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" || !req.GetConfirmed() {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ref := strings.TrimSpace(req.GetWorkSessionRef())
	// Load live OR durable 'deleting' session so retries after crash/Cognition error converge cleanly!
	existing, err := s.store.GetSessionIncludingDeleting(ctx, decision.AccountID, ref)
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !readerCanAccessSession(decision, existing.Record) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}

	deletedRow, outboxID, forgottenCount, err := s.completeSessionDeletion(ctx, decision.AccountID, existing)
	if err != nil {
		s.notifyBackgroundWork()
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}

	return &runtimev1.DeleteSessionResponse{
		WorkSessionRef:       ref,
		Deleted:              true,
		BodyPurgePending:     deletedRow.Record.GetBodyPurgePending(),
		OutboxId:             outboxID,
		ForgottenMemoryCount: forgottenCount,
	}, nil
}

func (s *Service) WatchSessionOverview(req *runtimev1.WatchSessionOverviewRequest, stream grpc.ServerStreamingServer[runtimev1.SessionOverviewDelta]) error {
	ctx := stream.Context()
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionOverviewWatch, personalOnly)
	if err != nil {
		return err
	}
	agentFilter := strings.TrimSpace(req.GetAgentHandle())
	if agentFilter != "" {
		resolved, rErr := s.resolveAgentBinding(ctx, decision, agentFilter, personalOnly)
		if rErr != nil {
			return rErr
		}
		agentFilter = resolved
	}
	sub := &overviewSubscriber{
		ctx:             ctx,
		includeArchived: req.GetIncludeArchived(),
		personalOnly:    personalOnly,
		accountID:       decision.AccountID,
		decision:        decision,
		agentRef:        agentFilter,
		seq:             1,
		overflow:        make(chan struct{}, 1),
		ch:              make(chan *runtimev1.SessionOverviewDelta, 32),
	}
	if personalOnly {
		sub.personalRefs = make(map[string]watchedSession)
	}
	defer func() {
		s.mu.Lock()
		delete(s.overviewSubscribers, sub)
		s.mu.Unlock()
	}()

	var visibleSessions []*runtimev1.WorkSessionRecord
	var visibleAtt []*runtimev1.PendingAttentionRecord
	var activePCCarrierAppID string
	var carrierOnline bool
	if err := func() error {
		s.overviewMu.Lock()
		defer s.overviewMu.Unlock()
		token := ""
		readerVis := s.visibilityForReader(ctx, decision, personalOnly)
		for {
			rows, _, next, err := s.store.ListSessions(ctx, decision.AccountID, agentFilter, req.GetIncludeArchived(), nil, "", "", readerVis, 200, token)
			if err != nil {
				return err
			}
			for _, row := range rows {
				view := s.projectSessionView(ctx, decision, row, personalOnly)
				visibleSessions = append(visibleSessions, view)
				if personalOnly {
					sub.personalRefs[row.Record.WorkSessionRef] = watchedSession{row, view.GetReceiverOnline()}
				}
			}
			if next == "" {
				break
			}
			token = next
		}
		if personalOnly {
			visibleAtt, err = s.store.personalAttention(ctx, decision.AccountID, agentFilter, "", sub.includeArchived, s.now().UTC())
			if err != nil {
				return err
			}
			sub.attention = visibleAtt
		} else {
			att, err := s.store.ListPendingAttention(ctx, decision.AccountID, s.now().UTC())
			if err != nil {
				return err
			}
			for _, item := range att {
				if (agentFilter == "" || agentFilter == item.GetAgentBinding()) && readerCanAccessAttention(decision, item) {
					visibleAtt = append(visibleAtt, s.projectAttentionForReader(ctx, decision, item))
				}
			}
			_, activePCCarrierAppID, carrierOnline, err = s.store.FindActiveCarrier(ctx, decision.AccountID, DefaultPCNamespace, s.now().UTC())
			if err != nil {
				return err
			}
		}
		s.mu.Lock()
		s.overviewSubscribers[sub] = struct{}{}
		s.mu.Unlock()
		return nil
	}(); err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}

	if err := stream.Send(&runtimev1.SessionOverviewDelta{
		OverviewSeq:          1,
		FullBaseline:         true,
		UpsertedSessions:     visibleSessions,
		AttentionItems:       visibleAtt,
		CarrierOnline:        carrierOnline,
		ActivePcCarrierAppId: activePCCarrierAppID,
	}); err != nil {
		return fmt.Errorf("send overview baseline: %w", err)
	}
	var refresh <-chan time.Time
	if personalOnly {
		ticker := time.NewTicker(DefaultHeartbeatMs * time.Millisecond)
		defer ticker.Stop()
		refresh = ticker.C
	}
	for {
		select {
		case <-refresh:
			s.dispatchOverviewChange(decision.AccountID, nil, nil, sub)
		case <-ctx.Done():
			return ctx.Err()
		case <-decision.SessionInvalidated:
			return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		case <-sub.overflow:
			return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
		case delta, ok := <-sub.ch:
			if !ok {
				return nil
			}
			if err := stream.Send(delta); err != nil {
				return err
			}
		}
	}
}

func (s *Service) SubscribeBrainSessionEvents(req *runtimev1.SubscribeBrainSessionEventsRequest, stream grpc.ServerStreamingServer[runtimev1.BrainSessionEventEnvelope]) error {
	ctx := stream.Context()
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionBrainEventsSubscribe, personalOnly)
	if err != nil {
		return err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" || (personalOnly && req.GetAfterSeq() < 0) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ref := strings.TrimSpace(req.GetWorkSessionRef())
	sess, err := s.store.GetSession(ctx, decision.AccountID, ref)
	if errors.Is(err, errSessionNotFound) {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !s.canReadBrainEvents(ctx, decision, sess, personalOnly) {
		return grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}

	sub := &brainEventSubscriber{catchUp: make(chan struct{}, 1), events: make(chan brainEventNotice, 64)}
	s.mu.Lock()
	if s.brainEventSubscribers[ref] == nil {
		s.brainEventSubscribers[ref] = make(map[*brainEventSubscriber]struct{})
	}
	s.brainEventSubscribers[ref][sub] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.brainEventSubscribers[ref], sub)
		if len(s.brainEventSubscribers[ref]) == 0 {
			delete(s.brainEventSubscribers, ref)
		}
		s.mu.Unlock()
	}()

	if err := stream.SendHeader(nil); err != nil {
		return err
	}
	lastSeq := req.GetAfterSeq()
	send := func(event *runtimev1.BrainSessionEventEnvelope) error {
		if isClosed(decision.SessionInvalidated) {
			return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		}
		if personalOnly {
			event = projectInboxEvent(event)
			if event == nil {
				return nil
			}
		}
		return stream.Send(event)
	}
	catchUp := func(through int64) error {
		for {
			select {
			case <-decision.SessionInvalidated:
				return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
			default:
			}
			page, err := s.store.ListBrainEvents(ctx, ref, lastSeq, 0, 200)
			if err != nil {
				return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
			}
			for _, ev := range page {
				if through > 0 && ev.GetSeq() > through {
					return nil
				}
				if err := send(ev); err != nil {
					return err
				}
				lastSeq = ev.GetSeq()
			}
			if len(page) < 200 || (through > 0 && lastSeq >= through) {
				return nil
			}
		}
	}
	if err := catchUp(0); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-decision.SessionInvalidated:
			return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_LOCAL_APP_SESSION_REVOKED)
		case <-sub.catchUp:
			if err := catchUp(0); err != nil {
				return err
			}
		case notice := <-sub.events:
			seq := notice.event.GetSeq()
			if seq > lastSeq+1 || notice.turnSeq > lastSeq {
				if err := catchUp(max(seq, notice.turnSeq)); err != nil {
					return err
				}
			}
			if (seq > 0 && seq <= lastSeq) || (seq == 0 && notice.turnSeq != lastSeq) {
				continue
			}
			if err := send(notice.event); err != nil {
				return err
			}
			lastSeq = max(lastSeq, seq)
		}
	}
}

func (s *Service) StopBrainSessionTurn(ctx context.Context, req *runtimev1.StopBrainSessionTurnRequest) (*runtimev1.StopBrainSessionTurnResponse, error) {
	personalOnly := req.GetPersonalOnly()
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionBrainTurnStop, personalOnly)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" || (personalOnly && strings.TrimSpace(req.GetExpectedTurnRef()) == "") {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ref := strings.TrimSpace(req.GetWorkSessionRef())
	sess, err := s.store.GetSession(ctx, decision.AccountID, ref)
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if !s.canReadBrainEvents(ctx, decision, sess, personalOnly) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	stopped, err := s.stopBrainTurn(ctx, decision.AccountID, sess.Record, req.GetExpectedTurnRef(), personalOnly)
	if err != nil {
		return nil, err
	}
	return &runtimev1.StopBrainSessionTurnResponse{
		WorkSessionRef: ref,
		Stopped:        stopped,
	}, nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
