package agentsession

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"strings"
	"time"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	workUploadGrace       = 24 * time.Hour
	maxWorkAttachments    = 8
	maxPendingWorkUploads = 64
	maxPendingWorkBytes   = 256 << 20
)

var errWorkAttachmentNotFound = errors.New("work attachment not found")

// Only metadata lives in sessions.db. The submit transaction changes an
// uploader-owned candidate into a member of one instruction and its task.
const workAttachmentSchema = `CREATE TABLE IF NOT EXISTS runtime_work_attachment (
	artifact_id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL,
	uploader_subject TEXT NOT NULL,
	display_name TEXT NOT NULL,
	mime_type TEXT NOT NULL,
	size_bytes INTEGER NOT NULL,
	work_session_ref TEXT NOT NULL DEFAULT '',
	outbox_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_work_attachment_pending ON runtime_work_attachment(account_id)
	WHERE work_session_ref='' AND outbox_id='';`

func (s *Service) UploadWorkAttachment(ctx context.Context, req *runtimev1.UploadWorkAttachmentRequest) (*runtimev1.UploadWorkAttachmentResponse, error) {
	decision, err := s.authorizeSessionView(ctx, localappop.OperationAgentSessionAttachmentUpload, true)
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(req.GetDisplayName())
	kind, _, parseErr := mime.ParseMediaType(req.GetMimeType())
	if name == "" || len(name) > 255 || strings.HasSuffix(name, ".") || strings.ContainsAny(name, "/\\:") ||
		strings.ContainsFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) }) ||
		parseErr != nil || !strings.Contains(kind, "/") || len(kind) > 127 || len(req.GetContent()) == 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
	}
	if len(req.Content) > runtimeartifact.MaxInlineBytes {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	if s.workArtifacts == nil || !runtimeartifact.HasAppUploadCommit(ctx) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
	}
	// Reserve the account's space and the artifact ID in one SQLite write.
	// On interruption the normal sweep can now find either a missing body or
	// a committed, unbound one. Exclude this ID from sweeps during publication.
	id := "artifact_" + ulid.Make().String()
	release, err := s.lockSessionStepContext(ctx, "upload:"+id)
	if err != nil {
		return nil, err
	}
	defer release()
	size := int64(len(req.Content))
	result, err := s.store.writeDB.ExecContext(ctx, `INSERT INTO runtime_work_attachment
		(artifact_id, account_id, uploader_subject, display_name, mime_type, size_bytes)
		SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) < ? AND COALESCE(SUM(size_bytes),0) <= ?
			FROM runtime_work_attachment WHERE account_id=? AND work_session_ref='' AND outbox_id='')`,
		id, decision.AccountID, decision.RegisteredAppSubject, name, kind, size,
		maxPendingWorkUploads, maxPendingWorkBytes-size, decision.AccountID)
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_APP_STORAGE_QUOTA_EXCEEDED)
	}
	// PutStream uses the original App commit fence. No generic App read grant.
	record := runtimeartifact.ArtifactRecord{MimeType: kind, SizeBytes: size}
	err = s.workArtifacts.PutStream(ctx, id, record, io.NopCloser(bytes.NewReader(req.Content)))
	if err == nil {
		if _, ok := s.workArtifacts.Stat(id); !ok {
			err = grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
	}
	if err != nil {
		if cleanupErr := s.discardPendingWorkUpload(ctx, id); cleanupErr != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		// The commit fence can reject an otherwise valid upload. Only the
		// storage backend's unclassified failure is private to this machine.
		if _, ok := status.FromError(err); ok || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return nil, err
		}
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	s.mu.Lock()
	if s.nextWorkUploadSweep.IsZero() {
		s.nextWorkUploadSweep = s.now()
		s.notifyBackgroundWork()
	}
	s.mu.Unlock()
	return &runtimev1.UploadWorkAttachmentResponse{Attachment: &runtimev1.WorkAttachment{
		ArtifactId: id, DisplayName: name, MimeType: kind, SizeBytes: size,
	}}, nil
}

func (s *Service) workAttachments(ctx context.Context, caller accountservice.LocalAppCallerDecision, ids []string) ([]*runtimev1.WorkAttachment, error) {
	items := make([]*runtimev1.WorkAttachment, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
		}
		seen[id] = true
		item := &runtimev1.WorkAttachment{ArtifactId: id}
		// A concurrent retry may already have bound the file. Only the
		// transaction can decide whether to replay the receipt or adopt it.
		err := s.store.readDB.QueryRowContext(ctx, `SELECT display_name,mime_type,size_bytes FROM runtime_work_attachment
			WHERE artifact_id=? AND account_id=? AND uploader_subject=?`,
			id, caller.AccountID, caller.RegisteredAppSubject).Scan(&item.DisplayName, &item.MimeType, &item.SizeBytes)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
		}
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		// A crash after file removal but before SQLite commit can leave a
		// candidate row behind. Never submit that reference to the receiver.
		source, err := s.openWorkAttachment(ctx, item)
		if err != nil {
			return nil, err
		}
		_ = source.Body.Close()
		items = append(items, item)
	}
	return items, nil
}

// Stat alone cannot tell whether the disk payload still exists and matches
// its metadata. Verify the same body before admission and when reading it.
func (s *Service) openWorkAttachment(ctx context.Context, item *runtimev1.WorkAttachment) (*runtimeartifact.ArtifactSource, error) {
	if s.workArtifacts == nil {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
	}
	source, err := s.workArtifacts.OpenChecked(ctx, item.ArtifactId, func(record runtimeartifact.ArtifactRecord) error {
		if record.SizeBytes > runtimeartifact.MaxInlineBytes {
			return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		if record.SizeBytes != item.SizeBytes || record.MimeType != item.MimeType {
			return runtimeartifact.ErrInvalidArtifactRecord
		}
		return nil
	})
	switch {
	case err == nil:
		return source, nil
	case status.Code(err) == codes.ResourceExhausted:
		return nil, err
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return nil, status.FromContextError(err).Err()
	case errors.Is(err, runtimeartifact.ErrInvalidArtifactRecord):
		return nil, grpcerr.WithReasonCode(codes.DataLoss, runtimev1.ReasonCode_ARTIFACT_CONTENT_INVALID)
	case errors.Is(err, runtimeartifact.ErrArtifactRead):
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_ARTIFACT_READ_FAILED)
	default:
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
	}
}

func bindWorkAttachments(ctx context.Context, tx *sql.Tx, account, uploader, ref, outboxID string, ids []string) error {
	for _, id := range ids {
		result, err := tx.ExecContext(ctx, `UPDATE runtime_work_attachment SET work_session_ref=?, outbox_id=?
			WHERE artifact_id=? AND account_id=? AND uploader_subject=? AND work_session_ref='' AND outbox_id=''`, ref, outboxID, id, account, uploader)
		if err != nil {
			return err
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return errWorkAttachmentNotFound
		}
	}
	return nil
}

func (s *Service) sweepWorkUploads(ctx context.Context, startup bool) error {
	if s.workArtifacts == nil {
		return nil
	}
	now := s.now()
	s.mu.Lock()
	if !startup && (s.nextWorkUploadSweep.IsZero() || now.Before(s.nextWorkUploadSweep)) {
		s.mu.Unlock()
		return nil
	}
	// A concurrent upload can request an earlier wake during this scan.
	s.nextWorkUploadSweep = time.Time{}
	s.mu.Unlock()
	next, err := s.reclaimPendingWorkUploads(ctx, "", now)
	if err != nil {
		next = now
	}
	s.mu.Lock()
	if s.nextWorkUploadSweep.IsZero() {
		s.nextWorkUploadSweep = next
	}
	s.mu.Unlock()
	return err
}

// PurgeAccountWorkUploads runs under the durable Realm account deletion fence.
// Bound files follow the existing task deletion path.
func (s *Service) PurgeAccountWorkUploads(ctx context.Context, accountID string) error {
	if accountID == "" {
		return errors.New("missing deleted account")
	}
	_, err := s.reclaimPendingWorkUploads(ctx, accountID, time.Time{})
	return err
}

func (s *Service) reclaimPendingWorkUploads(ctx context.Context, deletedAccount string, now time.Time) (next time.Time, err error) {
	rows, err := s.store.readDB.QueryContext(ctx, `SELECT artifact_id FROM runtime_work_attachment
		WHERE work_session_ref='' AND outbox_id='' AND (?='' OR account_id=?)`, deletedAccount, deletedAccount)
	if err != nil {
		return next, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return next, err
		}
		release, err := s.lockSessionStepContext(ctx, "upload:"+id)
		if err != nil {
			return next, err
		}
		record, ok := s.workArtifacts.Stat(id)
		release()
		if deletedAccount == "" && ok {
			if record.CreatedAt.IsZero() {
				continue
			}
			expires := record.CreatedAt.Add(workUploadGrace)
			if expires.After(now) {
				if next.IsZero() || expires.Before(next) {
					next = expires
				}
				continue
			}
		}
		if err := s.discardPendingWorkUpload(ctx, id); err != nil {
			return next, err
		}
	}
	return next, rows.Err()
}

func (s *Service) discardPendingWorkUpload(ctx context.Context, id string) error {
	// Canceled uploads still owe the reservation. Keep the same writer as
	// submission until both the unbound file and its metadata are gone.
	ctx = context.WithoutCancel(ctx)
	tx, err := s.store.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, `DELETE FROM runtime_work_attachment
		WHERE artifact_id=? AND work_session_ref='' AND outbox_id=''`, id)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 0 {
		return err
	}
	if err := s.workArtifacts.Delete(id); err != nil {
		return fmt.Errorf("remove pending work upload: %w", err)
	}
	return tx.Commit()
}

func workAttachmentPayload(items []*runtimev1.WorkAttachment) []map[string]any {
	out := make([]map[string]any, 0, len(items))
	for _, a := range items {
		out = append(out, map[string]any{"artifactId": a.ArtifactId, "displayName": a.DisplayName, "mimeType": a.MimeType, "sizeBytes": a.SizeBytes})
	}
	return out
}

func decodeWorkAttachments(raw json.RawMessage) []*runtimev1.WorkAttachment {
	var items []struct {
		ArtifactID, DisplayName, MimeType string
		SizeBytes                         int64
	}
	if len(raw) == 0 || json.Unmarshal(raw, &items) != nil {
		return nil
	}
	out := make([]*runtimev1.WorkAttachment, 0, len(items))
	for _, a := range items {
		out = append(out, &runtimev1.WorkAttachment{ArtifactId: a.ArtifactID, DisplayName: a.DisplayName, MimeType: a.MimeType, SizeBytes: a.SizeBytes})
	}
	return out
}

func withWorkAttachments(text string, items []*runtimev1.WorkAttachment) string {
	files, _ := json.Marshal(workAttachmentPayload(items))
	return strings.TrimSpace(text + "\n\n[Read-only task attachments]\n" + string(files))
}

func (s *Service) ReadWorkAttachment(ctx context.Context, req *runtimev1.ReadWorkAttachmentRequest) (*runtimev1.ReadWorkAttachmentResponse, error) {
	decision, err := s.authorize(ctx, localappop.OperationAgentSessionAttachmentRead, localappop.OperationAgentBodyPCAttachmentRead)
	if err != nil {
		return nil, err
	}
	body := decision.Operation == localappop.OperationAgentBodyPCAttachmentRead
	if (!body && !hasPersonalScope(decision)) || (body && (decision.TrustClass == accountservice.LocalAppTrustClassRemote || req.GetCapabilityNamespace() != DefaultPCNamespace)) {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
	}
	ref := req.GetWorkSessionRef()
	row, err := s.store.GetSession(ctx, decision.AccountID, ref)
	if err != nil && !errors.Is(err, errSessionNotFound) {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	if row == nil || !isPersonalSession(row) || row.Record.SessionKind != "pc_work" {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AGENT_SESSION_NOT_FOUND)
	}
	if body {
		device := row.Record.DeviceId
		if device != "" && device != "local-default" && device != req.DeviceId ||
			row.HandoffRecipientSubject == "" || row.HandoffRecipientAppID != decision.AppID || !s.verifySessionExecutionRecipient(ctx, decision, row) {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
		}
		ok, err := s.store.VerifyActiveLease(ctx, decision.AccountID, req.DeviceId, req.CapabilityNamespace, decision.RegisteredAppSubject, req.LeaseEpoch, s.now().UTC())
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
		}
		if !ok {
			return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AGENT_BODY_LEASE_CONFLICT)
		}
	}
	item := &runtimev1.WorkAttachment{ArtifactId: req.ArtifactId}
	err = s.store.readDB.QueryRowContext(ctx, `SELECT display_name,mime_type,size_bytes FROM runtime_work_attachment
		WHERE artifact_id=? AND account_id=? AND work_session_ref=? AND outbox_id<>''`, req.ArtifactId, decision.AccountID, ref).
		Scan(&item.DisplayName, &item.MimeType, &item.SizeBytes)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_ARTIFACT_NOT_FOUND)
	}
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_APP_STORAGE_UNAVAILABLE)
	}
	source, err := s.openWorkAttachment(ctx, item)
	if err != nil {
		return nil, err
	}
	defer func() { _ = source.Body.Close() }()
	content, err := io.ReadAll(io.LimitReader(source.Body, runtimeartifact.MaxInlineBytes+1))
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_ARTIFACT_READ_FAILED)
	}
	if len(content) > runtimeartifact.MaxInlineBytes {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	if int64(len(content)) != item.SizeBytes {
		return nil, grpcerr.WithReasonCode(codes.DataLoss, runtimev1.ReasonCode_ARTIFACT_CONTENT_INVALID)
	}
	return &runtimev1.ReadWorkAttachmentResponse{Attachment: item, Content: content}, nil
}

func (s *Service) deleteWorkAttachments(ctx context.Context, accountID, ref string) error {
	if s.workArtifacts == nil {
		return nil
	}
	rows, err := s.store.readDB.QueryContext(ctx, `SELECT artifact_id FROM runtime_work_attachment WHERE account_id=? AND work_session_ref=?`, accountID, ref)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		if err := s.workArtifacts.Delete(id); err != nil {
			return fmt.Errorf("remove work attachment: %w", err)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_, err = s.store.writeDB.ExecContext(ctx, `DELETE FROM runtime_work_attachment WHERE account_id=? AND work_session_ref=?`, accountID, ref)
	return err
}
