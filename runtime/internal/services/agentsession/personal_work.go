package agentsession

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func validPersonalInput(req *runtimev1.RouteAndSubmitInputRequest, decision accountservice.LocalAppCallerDecision) bool {
	accepted := &runtimev1.RouteAndSubmitInputRequest{
		AgentHandle: req.AgentHandle, RequestId: req.RequestId, Text: req.Text,
		ExplicitWorkSessionRef: req.ExplicitWorkSessionRef, PersonalOnly: proto.Bool(true),
	}
	if strings.TrimSpace(req.ExplicitWorkSessionRef) != req.ExplicitWorkSessionRef {
		return false
	}
	if req.ExplicitWorkSessionRef == "__general_inbox__" {
		return proto.Equal(req, accepted)
	}
	explicit := strings.TrimSpace(req.ExplicitWorkSessionRef) != ""
	if req.EntrySurface != "pc_work" && req.EntrySurface != "pc_work_new_session" && !(explicit && req.EntrySurface == "") {
		return false
	}
	if explicit && (req.EntrySurface == "pc_work_new_session" || req.CardSourceSessionRef != "" || req.ConfirmedHandoffReceiverRef == nil) {
		return false
	}
	if req.CardSourceSessionRef != "" {
		if strings.TrimSpace(req.CardSourceSessionRef) == "" || req.CardSourceMaxSeq <= 0 ||
			len(req.CardSourceTurnRefs) == 0 || len(req.CardSourceTurnRefs) > maxHandoffHistoryTurns {
			return false
		}
		accepted.CardSourceSessionRef = req.CardSourceSessionRef
		accepted.CardSourceMaxSeq = req.CardSourceMaxSeq
		accepted.CardSourceTurnRefs = req.CardSourceTurnRefs
	}
	if !explicit && decision.TrustClass != accountservice.LocalAppTrustClassRemote && hasSessionManage(decision) && strings.TrimSpace(req.WorkspaceRoot) != "" {
		accepted.WorkspaceRoot = req.WorkspaceRoot
		accepted.WorkspaceWritable = req.WorkspaceWritable
	}
	accepted.EntrySurface = req.EntrySurface
	accepted.ConfirmedHandoffReceiverRef = req.ConfirmedHandoffReceiverRef
	accepted.WorkArtifactIds = req.WorkArtifactIds
	return proto.Equal(req, accepted)
}

func (s *Service) personalReceipt(ctx context.Context, decision accountservice.LocalAppCallerDecision, receipt *runtimev1.RouteAndSubmitInputResponse, row *sessionRow, requestID string) (*runtimev1.RouteAndSubmitInputResponse, error) {
	if receipt.SessionKind == "general_inbox" {
		return s.personalInboxReceipt(ctx, decision, receipt, row, requestID)
	}
	if receipt.Deduplicated {
		current, err := s.store.GetSession(ctx, decision.AccountID, receipt.ResolvedWorkSessionRef)
		if err != nil && !errors.Is(err, errSessionNotFound) {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		row = current
	}
	if row == nil || !isPersonalSession(row) || row.Record.SessionKind != "pc_work" {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	projected := s.projectPersonalSession(ctx, decision, row, nil)
	return &runtimev1.RouteAndSubmitInputResponse{
		Outcome: receipt.Outcome, ResolvedWorkSessionRef: receipt.ResolvedWorkSessionRef,
		SessionKind: receipt.SessionKind, OutboxId: receipt.OutboxId, Deduplicated: receipt.Deduplicated,
		EffectivePermissionMode: receipt.EffectivePermissionMode, PromotedHandoffTurns: receipt.PromotedHandoffTurns,
		WorkSessionRecord: projected, HandoffReceiver: projected.HandoffReceiver,
	}, nil
}

// Reading a receipt cannot submit, rebind to today's receiver or re-adopt an upload.
func (s *Service) LookupSessionSubmission(ctx context.Context, req *runtimev1.LookupSessionSubmissionRequest) (*runtimev1.LookupSessionSubmissionResponse, error) {
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionSubmissionLookup, true)
	if err != nil {
		return nil, err
	}
	id := strings.TrimSpace(req.GetRequestId())
	if id == "" {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	receipt, err := s.store.LookupSubmission(ctx, decision.AccountID, decision.RegisteredAppSubject, id, "")
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	response := &runtimev1.LookupSessionSubmissionResponse{}
	if receipt == nil {
		return response, nil
	}
	projected, err := s.personalReceipt(ctx, decision, receipt, nil, id)
	if status.Code(err) == codes.NotFound {
		return response, nil
	}
	if err != nil {
		return nil, err
	}
	response.Submission = projected
	return response, nil
}

// Personal work is pinned to the registration the user saw. The preference is
// consulted only for a new task and is rechecked in the admission transaction.
func (s *Service) bindPersonalReceiver(ctx context.Context, row *sessionRow, existing bool, confirmed string) error {
	var receiver InstalledPCWorkReceiver
	var err error
	if existing {
		receiver, err = s.installedPCWorkReceiver(ctx, row.AccountID, row.HandoffRecipientSubject)
	} else {
		receiver, err = s.currentPCWorkReceiver(ctx, row.AccountID)
	}
	if err != nil && !errors.Is(err, ErrNamedRecipientUnavailable) {
		return grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if err != nil || confirmed == "" || receiver.Projection.GetActivitySourceRef() != confirmed || (existing && row.HandoffRecipientAppID != receiver.Projection.GetAppId()) {
		return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
	}
	row.HandoffRecipientSubject = receiver.Subject
	row.HandoffRecipientAppID = receiver.Projection.GetAppId()
	return nil
}

// All submissions use one Body delivery path, including a split or promotion.
func (s *Service) prepareBodyIntent(ctx context.Context, decision accountservice.LocalAppCallerDecision, in *routedCommitInput, confirmed string, bodyContinuation bool, payload map[string]any) error {
	row := in.Session
	rec := row.Record
	ns := rec.OwnerBodyKind
	var deviceID string
	var online bool
	var err error
	if isPersonalSession(row) {
		// The local receiving App is already inside this exact task. Its
		// continuation cannot select a different recipient or a new task.
		if bodyContinuation {
			if row.HandoffRecipientSubject == "" || row.HandoffRecipientAppID != decision.AppID || !s.verifySessionExecutionRecipient(ctx, decision, row) {
				return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
			}
		} else if !hasPersonalScope(decision) {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		} else if err := s.bindPersonalReceiver(ctx, row, in.ExistingSessionUpdate, confirmed); err != nil {
			return err
		}
	} else if !in.ExistingSessionUpdate {
		if err := s.bindHomePCWorkReceiver(ctx, row); err != nil {
			return err
		}
	}
	if row.ContentRestricted || row.HandoffRecipientSubject != "" {
		subject := row.HandoffRecipientSubject
		deviceID, online, err = s.store.FindActiveCarrierForSubject(ctx, decision.AccountID, ns, subject, in.Now)
		in.LookupRecipient = s.installedPCWorkReceiver
	} else {
		deviceID, online, err = s.store.FindActiveCarrierDevice(ctx, decision.AccountID, ns, in.Now)
	}
	if err != nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if in.ExistingSessionUpdate && rec.DeviceId != "" && rec.DeviceId != "local-default" {
		online = online && deviceID == rec.DeviceId
		deviceID = rec.DeviceId
	}
	if deviceID == "" {
		deviceID = "local-default"
	}
	rec.DeviceId = deviceID
	if !online {
		in.Outcome = runtimev1.RouteAndSubmitOutcome_ROUTE_AND_SUBMIT_OUTCOME_DEFERRED_BODY_OFFLINE
		rec.Status = "queued_body_offline"
	}
	remote := decision.TrustClass == accountservice.LocalAppTrustClassRemote
	in.EffectivePermissionMode = rec.PermissionMode
	if remote && in.EffectivePermissionMode == "workspace-edit" {
		in.EffectivePermissionMode = "strict"
	}
	payload["requestId"] = in.ClientSubmissionID
	payload["workspaceRoot"] = rec.WorkspaceRoot
	payload["permissionMode"] = in.EffectivePermissionMode
	payload["remoteTurn"] = remote
	if len(in.WorkArtifactIDs) != 0 {
		attachments, err := s.workAttachments(ctx, decision, in.WorkArtifactIDs)
		if err != nil {
			return err
		}
		payload["workAttachments"] = workAttachmentPayload(attachments)
		payload["bodyInputText"] = withWorkAttachments(payload["bodyInputText"].(string), attachments)
	}
	data, _ := json.Marshal(payload)
	in.OutboxEnvelope = &runtimev1.BodyOutboxEnvelope{
		OutboxId: newID("outbox"), DeviceId: deviceID, CapabilityNamespace: ns,
		WorkSessionRef: rec.WorkSessionRef, CommandKind: runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT,
		PayloadJson: string(data), CreatedAt: formatRFC3339(in.Now), AgentBinding: rec.AgentBinding,
	}
	in.OutboxPayloadHash = sha256HexString(string(data))
	return nil
}

func (st *Store) workInstructions(ctx context.Context, accountID, ref, outboxID string) ([]*runtimev1.WorkInstruction, error) {
	query := `SELECT outbox_id, payload_json,
        CASE WHEN instruction_status != '' THEN instruction_status WHEN state = 'acked' THEN 'received' ELSE 'queued' END,
        result_text,created_at,COALESCE(NULLIF(instruction_updated_at,''),NULLIF(acked_at,''),created_at)
        FROM runtime_body_outbox WHERE account_id=? AND work_session_ref=? AND command_kind=?`
	args := []any{accountID, ref, runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT}
	if outboxID != "" {
		query += " AND outbox_id=?"
		args = append(args, outboxID)
	}
	rows, err := st.readDB.QueryContext(ctx, query+" ORDER BY rowid", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []*runtimev1.WorkInstruction
	for rows.Next() {
		in := &runtimev1.WorkInstruction{}
		var raw string
		if err := rows.Scan(&in.OutboxId, &raw, &in.Status, &in.ResultText, &in.CreatedAt, &in.UpdatedAt); err != nil {
			return nil, err
		}
		var payload struct {
			Text            string          `json:"text"`
			WorkAttachments json.RawMessage `json:"workAttachments"`
		}
		if err := json.Unmarshal([]byte(raw), &payload); err != nil {
			return nil, err
		}
		in.Text = payload.Text
		in.Attachments = decodeWorkAttachments(payload.WorkAttachments)
		out = append(out, in)
	}
	return out, rows.Err()
}

func terminalInstruction(status string) bool {
	return status == "completed" || status == "stopped" || status == "failed"
}

func validInstructionReport(status, result string) bool {
	return terminalInstruction(status) || result == "" && (status == "received" || status == "running" || status == "waiting_approval" || status == "paused")
}

// A carrier may report progress before its ACK reaches Runtime. Transport
// state is independent and never overwrites this execution state.
func applyInstruction(ctx context.Context, tx *sql.Tx, row *sessionRow, req *runtimev1.ReportBodySessionProjectionRequest, now string, stale bool) (duplicate, ignored bool, err error) {
	var previous, result string
	err = tx.QueryRowContext(ctx, `SELECT instruction_status,result_text FROM runtime_body_outbox
        WHERE account_id=? AND work_session_ref=? AND agent_binding=? AND outbox_id=?
        AND capability_namespace=? AND device_id IN (?, 'local-default') AND command_kind=?
        AND recipient_subject=? AND recipient_app_id=? AND state IN ('pending','acked')`,
		row.AccountID, row.Record.WorkSessionRef, row.Record.AgentBinding, req.GetOutboxId(),
		row.Record.OwnerBodyKind, req.GetDeviceId(), runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT,
		row.HandoffRecipientSubject, row.HandoffRecipientAppID).Scan(&previous, &result)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, errBodyNamespaceMismatch
	}
	if err != nil {
		return false, false, err
	}
	next := req.GetInstructionStatus()
	if previous != "" && (next == "received" || (previous == next && result == req.GetResultText())) {
		return true, false, nil
	}
	if stale || terminalInstruction(previous) {
		return false, true, nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE runtime_body_outbox SET instruction_status=?, result_text=?,instruction_updated_at=? WHERE outbox_id=?`,
		next, req.GetResultText(), now, req.GetOutboxId())
	return false, false, err
}

func (st *Store) personalAttention(ctx context.Context, account, agent, ref string, includeArchived bool, now time.Time) ([]*runtimev1.PendingAttentionRecord, error) {
	// Resolve the linked live task before any quota. Never expose the Body's
	// trust scope, summary JSON, tool details or local path.
	rows, err := st.readDB.QueryContext(ctx, `SELECT a.attention_id,a.work_session_ref,a.attention_kind,a.expires_at,a.updated_at
        FROM runtime_session_pending_attention a JOIN runtime_session s ON s.work_session_ref=a.work_session_ref
        AND s.account_id=a.account_id AND s.agent_binding=a.agent_binding
        WHERE a.account_id=? AND `+personalSessionPredicate+` AND s.session_kind='pc_work'
        AND s.deleted_at='' AND s.status NOT IN ('deleted','deleting')
        AND (? OR s.archived_at='') AND (?='' OR s.agent_binding=?) AND (?='' OR s.work_session_ref=?)
        AND (a.expires_at='' OR julianday(a.expires_at)>julianday(?))
        ORDER BY a.updated_at DESC,a.attention_id`, account, personalScopeKey, includeArchived, agent, agent, ref, ref, formatRFC3339(now))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []*runtimev1.PendingAttentionRecord
	for rows.Next() {
		item := &runtimev1.PendingAttentionRecord{}
		if err := rows.Scan(&item.AttentionId, &item.WorkSessionRef, &item.AttentionKind, &item.ExpiresAt, &item.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
