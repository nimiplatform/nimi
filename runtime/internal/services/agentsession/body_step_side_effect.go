package agentsession

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

func actionKindAllowedByPermissionMode(permissionMode, actionKind string) bool {
	kind := strings.ToLower(strings.TrimSpace(actionKind))
	mode := strings.ToLower(strings.TrimSpace(permissionMode))
	switch kind {
	case "file_write", "file_edit", "file_delete", "shell_exec", "process_exec", "integration_write", "outbound_network":
		// Closed allowlist: only writable workspace modes (including Harness default
		// per-action interactive approval mode 'strict') authorize side effects;
		// plan-readonly, readonly, companion, or unknown modes strictly fail closed!
		return mode == "strict" || mode == "workspace-edit" || mode == "full" || mode == "developer"
	default:
		// Unknown or empty action_kind ALWAYS fails closed.
		return false
	}
}

func (s *Service) verifySessionExecutionRecipient(ctx context.Context, decision accountservice.LocalAppCallerDecision, sess *sessionRow) bool {
	if sess == nil || (!sess.ContentRestricted && sess.HandoffRecipientSubject == "") {
		return true
	}
	targetSub := strings.TrimSpace(sess.HandoffRecipientSubject)
	if targetSub == "" || strings.TrimSpace(decision.RegisteredAppSubject) != targetSub {
		return false
	}
	ok, vErr := s.verifyNamedRecipient(ctx, decision.AccountID, targetSub, sess.HandoffRecipientAppID)
	return vErr == nil && ok
}

// AuthorizeBodySideEffect is the synchronous fail-closed fence called by the Body
// immediately before launching any high-risk side effect (file mutation, shell, etc.).
// Enforces closed action_kind + permission_mode allowlist, non-empty tool_name +
// exact payload_hash verification, read-set qualification, and atomic once-only
// call_id consumption inside SQLite.
func (s *Service) AuthorizeBodySideEffect(ctx context.Context, req *runtimev1.AuthorizeBodySideEffectRequest) (*runtimev1.AuthorizeBodySideEffectResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCSideEffectAuthorize, localappop.OperationAgentBodyAppSideEffectAuthorize)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 || strings.TrimSpace(req.GetPayloadHash()) == "" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "invalid_request_envelope",
		}, nil
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "namespace_unauthorized",
		}, nil
	}
	deviceID := strings.TrimSpace(req.GetDeviceId())
	ref := strings.TrimSpace(req.GetWorkSessionRef())
	callID := strings.TrimSpace(req.GetCallId())
	reqTool := strings.TrimSpace(req.GetToolName())
	reqHash := strings.TrimSpace(req.GetPayloadHash())
	if callID == "" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "missing_tool_call_id",
		}, nil
	}
	if reqTool == "" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "missing_tool_name",
		}, nil
	}
	s.mu.Lock()
	qualifier := s.readSetQualifier
	s.mu.Unlock()
	if qualifier == nil {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "read_set_qualifier_unconfigured",
		}, nil
	}

	now := s.now().UTC()
	activeLease, err := s.store.VerifyActiveLease(ctx, decision.AccountID, deviceID, ns, decision.RegisteredAppSubject, req.GetLeaseEpoch(), now)
	if err != nil || !activeLease {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "lease_conflict_or_expired",
		}, nil
	}

	sess, err := s.store.GetSession(ctx, decision.AccountID, ref)
	if errors.Is(err, errSessionNotFound) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized:         false,
			DenyReason:         "work_session_deleted",
			WorkSessionDeleted: true,
		}, nil
	}
	if err != nil {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "store_unavailable",
		}, nil
	}
	if sess.Record.GetBodyPurgePending() || sess.Record.GetStatus() == "deleted" || sess.Record.GetStatus() == "deleting" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized:         false,
			DenyReason:         "work_session_purge_pending",
			WorkSessionDeleted: true,
		}, nil
	}
	if sess.Record.GetOwnerBodyKind() != ns {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "work_session_namespace_mismatch",
		}, nil
	}
	if sess.Record.GetDeviceId() != "" && sess.Record.GetDeviceId() != "local-default" && sess.Record.GetDeviceId() != deviceID {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "work_session_device_mismatch",
		}, nil
	}
	if !s.verifySessionExecutionRecipient(ctx, decision, sess) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "named_recipient_unauthorized",
		}, nil
	}
	if !actionKindAllowedByPermissionMode(sess.Record.GetPermissionMode(), req.GetActionKind()) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "permission_mode_denies_side_effect",
		}, nil
	}

	ledger, ledgerErr := s.store.GetLedger(ctx, decision.AccountID, ref)
	if ledgerErr != nil {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "ledger_unavailable",
		}, nil
	}
	if ledger == nil {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "session_ledger_uninitialized",
		}, nil
	}
	valid, _, qErr := s.qualifyLedger(ctx, ledger, qualifier)
	if qErr != nil || !valid {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized:        false,
			DenyReason:        "memory_read_set_invalidated",
			MemoryInvalidated: true,
		}, nil
	}

	// Atomically verify lease, session status, tombstones, tool_name, args payload_hash,
	// and consume call_id once-only inside a single SQLite write transaction!
	resp, err := s.store.ConsumeAuthorizedToolCall(ctx, consumeToolCallInput{
		Generation:     ledger.Generation,
		AccountID:      decision.AccountID,
		DeviceID:       deviceID,
		Namespace:      ns,
		CarrierSubject: decision.RegisteredAppSubject,
		LeaseEpoch:     req.GetLeaseEpoch(),
		WorkSessionRef: ref,
		CallID:         callID,
		ToolName:       reqTool,
		PayloadHash:    reqHash,
		ActionKind:     req.GetActionKind(),
		Now:            s.now().UTC(),
	})
	if err != nil {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "store_unavailable",
		}, nil
	}
	return resp, nil
}

// Retry after owner outages without moving the projection sequence backwards.
func (s *Service) deliverMilestones(ctx context.Context, ref string) error {
	s.milestoneMu.Lock()
	defer s.milestoneMu.Unlock()
	s.mu.Lock()
	hook := s.milestoneHook
	s.mu.Unlock()
	if hook == nil {
		return nil
	}
	rows, err := s.store.readDB.QueryContext(ctx, `
		SELECT m.delivery_id, m.account_id, m.agent_binding, m.work_session_ref, m.body_kind, m.kind, m.summary, m.deliverables,
		       COALESCE(s.content_restricted, 0)
		FROM runtime_session_milestone m
		LEFT JOIN runtime_session s ON s.account_id = m.account_id AND s.work_session_ref = m.work_session_ref
		WHERE (?='' OR m.work_session_ref=?)
		ORDER BY m.id`, ref, ref)
	if err != nil {
		return err
	}
	type entry struct {
		SessionMilestone
		paths             string
		contentRestricted int
	}
	var pending []entry
	for rows.Next() {
		var e entry
		if err := rows.Scan(&e.DeliveryID, &e.AccountID, &e.AgentBinding, &e.WorkSessionRef, &e.BodyKind, &e.Kind, &e.TopicSummary, &e.paths, &e.contentRestricted); err != nil {
			_ = rows.Close()
			return err
		}
		pending = append(pending, e)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	var failures error
	blocked := make(map[string]bool)
	for _, e := range pending {
		if blocked[e.WorkSessionRef] {
			continue
		}
		var err error
		if e.contentRestricted != 0 {
			// Named Harness handoffs must only emit content-free session reference metadata.
			e.TopicSummary = ""
			e.Deliverables = nil
		} else {
			err = json.Unmarshal([]byte(e.paths), &e.Deliverables)
		}
		if err == nil {
			err = hook(ctx, e.SessionMilestone)
		}
		if err == nil {
			_, err = s.store.writeDB.ExecContext(ctx, "DELETE FROM runtime_session_milestone WHERE delivery_id=?", e.DeliveryID)
		}
		if err != nil {
			failures = errors.Join(failures, err)
			blocked[e.WorkSessionRef] = true
		}
	}
	return failures
}

// ReportBodySessionProjection persists Body-owned session progress with
// strictly monotonic (lease_epoch, projection_seq) fencing and tombstone drain enforcement.
func (s *Service) ReportBodySessionProjection(ctx context.Context, req *runtimev1.ReportBodySessionProjectionRequest) (*runtimev1.ReportBodySessionProjectionResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentBodyPCProjectionReport, localappop.OperationAgentBodyAppProjectionReport)
	if err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.GetWorkSessionRef()) == "" || strings.TrimSpace(req.GetDeviceId()) == "" || req.GetLeaseEpoch() <= 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	ns, err := s.normalizeBodyNamespace(ctx, decision, req.GetCapabilityNamespace())
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	if req.OutboxId != nil || req.InstructionStatus != nil || req.ResultText != nil {
		if strings.TrimSpace(req.GetOutboxId()) == "" || utf8.RuneCountInString(req.GetResultText()) > 4096 ||
			!validInstructionReport(req.GetInstructionStatus(), req.GetResultText()) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
	}
	switch strings.TrimSpace(req.GetStatus()) {
	case "", "active", "idle", "running", "waiting", "waiting_approval", "error", "completed", "archived", "paused", "stopped":
	default:
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if existingSess, getErr := s.store.GetSession(ctx, decision.AccountID, strings.TrimSpace(req.GetWorkSessionRef())); getErr == nil && !s.verifySessionExecutionRecipient(ctx, decision, existingSess) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	resp, updatedRow, err := s.store.ApplyBodyProjection(ctx, decision.AccountID, ns, decision.RegisteredAppSubject, req, now)
	if errors.Is(err, errLeaseConflict) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
	}
	if errors.Is(err, errTombstoneFence) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_SESSION_CONFLICT)
	}
	if errors.Is(err, errBodyNamespaceMismatch) || errors.Is(err, errAttentionScopeConflict) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	if errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if resp.GetApplied() && updatedRow != nil {
		s.notifyOverviewChange(decision.AccountID, []*runtimev1.WorkSessionRecord{updatedRow.Record}, nil)
	}
	if req.GetMilestoneKind() != "" {
		if err := s.deliverMilestones(ctx, req.GetWorkSessionRef()); err != nil {
			s.notifyBackgroundWork()
			return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
	}
	return resp, nil
}
