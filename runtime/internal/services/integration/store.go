package integration

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// An unknown stored operation field may carry an effect (such as file
// disclosure). Never interpret an unreadable declaration as JSON-only.
func decodeTarget(raw string, t *target) error {
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(t) != nil || decoder.Decode(new(any)) != io.EOF || t.Public == nil {
		return failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
	}
	return nil
}

func (s *Service) loadTarget(ctx context.Context, account, id string) (target, error) {
	var raw string
	var t target
	if err := s.backend.DB().QueryRowContext(ctx, `SELECT config_json FROM runtime_integration_target WHERE account_id=? AND target_ref=?`, account, id).Scan(&raw); err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return t, failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
		}
		return t, failure(codes.NotFound, "INTEGRATION_TARGET_NOT_FOUND")
	}
	if err := decodeTarget(raw, &t); err != nil {
		return t, failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
	}
	if isNativeAdapter(t.Public.Kind) {
		t.Public.Operations = nativeOperations(t.Public.Kind)
	}
	return t, nil
}

// saveTargetRecorded commits the target row and its owner audit result in one
// Runtime persistence transaction: neither exists without the other.
func (s *Service) saveTargetRecorded(ctx context.Context, t target, record *operationAudit) error {
	raw, err := json.Marshal(t)
	if err != nil {
		return err
	}
	if err := s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		if t.Public.Kind == "app" {
			if err := retainProviderGrants(ctx, tx, t); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO runtime_integration_target(account_id,target_ref,config_json) VALUES(?,?,?) ON CONFLICT(account_id,target_ref) DO UPDATE SET config_json=excluded.config_json`, t.Account, t.Public.TargetRef, string(raw)); err != nil {
			return err
		}
		return record.commitTx(ctx, tx)
	}); err != nil {
		return err
	}
	record.committed()
	return nil
}

// @nimi-authority: rule.nimi.runtime.integration.provider-replacement
func retainProviderGrants(ctx context.Context, tx *sql.Tx, t target) error {
	// A provider replaces its own complete declaration. Old descriptions are
	// evidence for grant continuity only, never an executable contract.
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT config_json FROM runtime_integration_target WHERE account_id=? AND target_ref=?`, t.Account, t.Public.TargetRef).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var previous target
	var descriptor struct {
		Public struct {
			Operations []json.RawMessage `json:"operations"`
		} `json:"public"`
	}
	if json.Unmarshal(raw, &previous) != nil || previous.Public == nil || json.Unmarshal(raw, &descriptor) != nil ||
		previous.Account != t.Account || previous.Subject != t.Subject || previous.Public.TargetRef != t.Public.TargetRef ||
		previous.Public.Kind != "app" || previous.Public.IntegrationId != t.Public.IntegrationId ||
		validateOperations(previous.Public.Operations) != nil || len(previous.Public.Operations) != len(descriptor.Public.Operations) {
		return failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
	}
	keep := make(map[string]bool)
	for i, op := range previous.Public.Operations {
		// Saved operations come from json.Marshal. If any field is unknown or
		// cannot round-trip, this operation cannot inherit permission.
		known, err := json.Marshal(op)
		if err != nil {
			return err
		}
		keep[op.Name] = bytes.Equal(known, descriptor.Public.Operations[i]) && sameContract(op, operation(t, op.Name))
	}
	rows, err := tx.QueryContext(ctx, `SELECT consumer_subject,operations_json FROM runtime_integration_permission WHERE account_id=? AND target_ref=?`, t.Account, t.Public.TargetRef)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	changes := make(map[string]string)
	for rows.Next() {
		var subject, raw string
		if err := rows.Scan(&subject, &raw); err != nil {
			return err
		}
		var names []string
		if err := json.Unmarshal([]byte(raw), &names); err != nil {
			return err
		}
		kept := names[:0]
		for _, name := range names {
			if keep[name] {
				kept = append(kept, name)
			}
		}
		if len(kept) != len(names) {
			encoded, err := json.Marshal(kept)
			if err != nil {
				return err
			}
			changes[subject] = string(encoded)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for subject, raw := range changes {
		if _, err := tx.ExecContext(ctx, `UPDATE runtime_integration_permission SET operations_json=? WHERE account_id=? AND target_ref=? AND consumer_subject=?`, raw, t.Account, t.Public.TargetRef, subject); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) targets(ctx context.Context, d accountservice.LocalAppCallerDecision, providerSubjects map[string]string) ([]*runtimev1.IntegrationTarget, error) {
	rows, err := s.backend.DB().QueryContext(ctx, `SELECT config_json FROM runtime_integration_target WHERE account_id=? ORDER BY target_ref`, d.AccountID)
	if err != nil {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	var stored []target
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			_ = rows.Close()
			return nil, err
		}
		var t target
		if err := decodeTarget(raw, &t); err != nil {
			// Keep unrelated targets available. Never overwrite an unreadable row.
			continue
		}
		stored = append(stored, t)
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil {
		return nil, err
	}
	result := make([]*runtimev1.IntegrationTarget, 0, len(stored))
	for _, t := range stored {
		if t.Public == nil {
			continue
		}
		p := proto.Clone(t.Public).(*runtimev1.IntegrationTarget)
		if isNativeAdapter(p.Kind) {
			// Built-in descriptors belong to the current Runtime, not to a saved
			// connection row. No stored configuration or credential is migrated.
			p.Operations = nativeOperations(p.Kind)
		}
		p.Available = true
		if isNativeAdapter(p.Kind) && (s.adapters[p.Kind].configure == nil || s.adapters[p.Kind].execute == nil) {
			p.Available = false
		}
		if p.Kind == "telegram" && t.TelegramBotID <= 0 {
			p.Available = false
		}
		if p.Kind == "app" {
			if providerSubjects != nil && t.Subject != "" {
				providerSubjects[p.TargetRef] = t.Subject
			}
			s.mu.Lock()
			provider := s.providers[p.TargetRef]
			p.Available = provider != nil && s.scopeLive(provider.ctx, provider.decision, localappop.IngressIntegrationProviderPoll)
			s.mu.Unlock()
		}
		for _, op := range p.Operations {
			if s.permitted(ctx, d.AccountID, d.RegisteredAppSubject, p.TargetRef, op.Name) {
				p.PermittedOperations = append(p.PermittedOperations, op.Name)
			}
		}
		result = append(result, p)
	}
	return result, nil
}
func (s *Service) ListIntegrationCatalog(ctx context.Context, _ *runtimev1.ListIntegrationCatalogRequest) (*runtimev1.ListIntegrationCatalogResponse, error) {
	d, err := s.decision(ctx, localappop.OperationIntegrationCatalogList)
	if err != nil {
		return nil, err
	}
	targets, err := s.targets(ctx, d, nil)
	return &runtimev1.ListIntegrationCatalogResponse{Targets: targets}, err
}
func (s *Service) ListIntegrationConnections(ctx context.Context, _ *runtimev1.ListIntegrationConnectionsRequest) (*runtimev1.ListIntegrationConnectionsResponse, error) {
	d, err := s.decision(ctx, localappop.OperationIntegrationConnectionList)
	if err != nil {
		return nil, err
	}
	targets, err := s.targets(ctx, d, nil)
	if err != nil {
		return nil, err
	}
	result := &runtimev1.ListIntegrationConnectionsResponse{}
	for _, t := range targets {
		if t.Kind != "app" {
			result.Connections = append(result.Connections, t)
		}
	}
	return result, nil
}
func (s *Service) permitted(ctx context.Context, account, subject, targetID, operation string) bool {
	var raw string
	if err := s.backend.DB().QueryRowContext(ctx, `SELECT operations_json FROM runtime_integration_permission WHERE account_id=? AND consumer_subject=? AND target_ref=?`, account, subject, targetID).Scan(&raw); err != nil {
		return false
	}
	var ops []string
	if json.Unmarshal([]byte(raw), &ops) != nil {
		return false
	}
	for _, op := range ops {
		if op == operation {
			return true
		}
	}
	return false
}

// saveFact persists one call fact. A provider completion passes its audit
// result so the terminal fact and its record commit together.
func (s *Service) saveFact(ctx context.Context, d accountservice.LocalAppCallerDecision, c *runtimev1.IntegrationCall, record *operationAudit) error {
	return s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO runtime_integration_call(call_id,account_id,consumer_subject,target_ref,operation,status,error_code,consumer_display_name,created_ms,updated_ms,target_display_name,account_label) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(call_id) DO UPDATE SET status=excluded.status,error_code=excluded.error_code,updated_ms=excluded.updated_ms`, c.CallId, d.AccountID, d.RegisteredAppSubject, c.TargetRef, c.Operation, c.Status, c.ErrorCode, c.ConsumerDisplayName, c.CreatedAt.AsTime().UnixMilli(), c.UpdatedAt.AsTime().UnixMilli(), c.TargetDisplayName, c.AccountLabel)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM runtime_integration_call WHERE account_id=? AND status!='accepted' AND (created_ms<? OR call_id IN (SELECT call_id FROM runtime_integration_call WHERE account_id=? ORDER BY created_ms DESC LIMIT -1 OFFSET 10000))`, d.AccountID, time.Now().Add(-retention).UnixMilli(), d.AccountID)
		if err != nil || record == nil {
			return err
		}
		return record.commitTx(ctx, tx)
	})
}

type scanner interface{ Scan(...any) error }

func scanFact(row scanner) (*runtimev1.IntegrationCall, error) {
	c := &runtimev1.IntegrationCall{}
	var created, updated int64
	err := row.Scan(&c.CallId, &c.TargetRef, &c.Operation, &c.Status, &c.ErrorCode, &c.ConsumerDisplayName, &created, &updated, &c.TargetDisplayName, &c.AccountLabel)
	c.CreatedAt = timestamppb.New(time.UnixMilli(created))
	c.UpdatedAt = timestamppb.New(time.UnixMilli(updated))
	return c, err
}

const factColumns = `call_id,target_ref,operation,status,error_code,consumer_display_name,created_ms,updated_ms,target_display_name,account_label`

// Public facts use the same known outcome on every read surface. A failed
// terminal write cannot turn an ended invocation back into "accepted".
// The caller has already selected the persisted account/subject scope.
func (s *Service) knownFactLocked(fact *runtimev1.IntegrationCall, account string) *runtimev1.IntegrationCall {
	if current := s.calls[fact.CallId]; current != nil && current.decision.AccountID == account {
		return cloneCall(current.fact, false)
	}
	if fact.Status == "accepted" {
		fact.Status, fact.ErrorCode = "unconfirmed", "INTEGRATION_EXECUTOR_UNAVAILABLE"
	}
	return fact
}

func (s *Service) loadFact(ctx context.Context, d accountservice.LocalAppCallerDecision, id string) (*runtimev1.IntegrationCall, error) {
	c, err := scanFact(s.backend.DB().QueryRowContext(ctx, `SELECT `+factColumns+` FROM runtime_integration_call WHERE account_id=? AND consumer_subject=? AND call_id=? AND created_ms>=?`, d.AccountID, d.RegisteredAppSubject, id, time.Now().Add(-retention).UnixMilli()))
	if err != nil {
		return nil, failure(codes.NotFound, "INTEGRATION_CALL_NOT_FOUND")
	}
	return c, nil
}
func (s *Service) listFacts(ctx context.Context, d accountservice.LocalAppCallerDecision, limit uint32, manage bool) ([]*runtimev1.IntegrationCall, error) {
	if limit == 0 {
		limit = 50
	}
	if limit > 100 {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_PAGE_LIMIT")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneCallsLocked(time.Now())
	query := `SELECT ` + factColumns + ` FROM runtime_integration_call WHERE account_id=? AND created_ms>=?`
	args := []any{d.AccountID, time.Now().Add(-retention).UnixMilli()}
	if !manage {
		query += ` AND consumer_subject=?`
		args = append(args, d.RegisteredAppSubject)
	}
	query += ` ORDER BY created_ms DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.backend.DB().QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var result []*runtimev1.IntegrationCall
	for rows.Next() {
		c, err := scanFact(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, s.knownFactLocked(c, d.AccountID))
	}
	return result, rows.Err()
}
func (s *Service) ListIntegrationCalls(ctx context.Context, req *runtimev1.ListIntegrationCallsRequest) (*runtimev1.ListIntegrationCallsResponse, error) {
	d, err := s.decision(ctx, localappop.OperationIntegrationCallList)
	if err != nil {
		return nil, err
	}
	calls, err := s.listFacts(ctx, d, req.GetLimit(), false)
	return &runtimev1.ListIntegrationCallsResponse{Calls: calls}, err
}
func (s *Service) consumerList(ctx context.Context, account string) ([]Consumer, []*runtimev1.IntegrationConsumer, error) {
	if s.registrations == nil {
		return nil, nil, failure(codes.Unavailable, "INTEGRATION_REGISTRATIONS_UNAVAILABLE")
	}
	consumers, err := s.registrations.Consumers(ctx)
	if err != nil {
		return nil, nil, err
	}
	public := make([]*runtimev1.IntegrationConsumer, 0, len(consumers))
	for _, c := range consumers {
		public = append(public, consumerProjection(account, c))
	}
	return consumers, public, nil
}

func consumerProjection(account string, c Consumer) *runtimev1.IntegrationConsumer {
	kind := c.SourceKind
	switch kind {
	case "development", "installed", "platform", "remote":
	default:
		kind = "unknown"
	}
	return &runtimev1.IntegrationConsumer{ConsumerRef: ref("icons_", account, c.Subject), AppId: c.AppID, DisplayName: c.DisplayName, SourceKind: kind}
}

func (s *Service) consumerDisplayName(ctx context.Context, d accountservice.LocalAppCallerDecision) string {
	if s.registrations != nil {
		consumer, found, err := s.registrations.DescribeConsumer(ctx, d.RegisteredAppSubject)
		if err == nil && found && consumer.Subject == d.RegisteredAppSubject && consumer.AppID == d.AppID && strings.TrimSpace(consumer.DisplayName) != "" && len(consumer.DisplayName) <= 512 {
			return consumer.DisplayName
		}
	}
	return d.AppID
}

// @nimi-authority: rule.nimi.runtime.integration.inbound
// Called under the configuration/admission lock before credential persistence.
// The upstream getMe ID, never a username or token spelling, owns the cursor.
func (s *Service) checkTelegramIdentityLocked(ctx context.Context, t target) error {
	if t.Public.Kind != "telegram" {
		return nil
	}
	rows, err := s.backend.DB().QueryContext(ctx, `SELECT config_json FROM runtime_integration_target`)
	if err != nil {
		return failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var raw string
		var existing target
		if err := rows.Scan(&raw); err != nil {
			return failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
		}
		if json.Unmarshal([]byte(raw), &existing) != nil || existing.Public == nil {
			return failure(codes.Unavailable, "INTEGRATION_TARGET_UNAVAILABLE")
		}
		if existing.Public.Kind != "telegram" {
			continue
		}
		if existing.Public.TargetRef == t.Public.TargetRef {
			if existing.TelegramBotID > 0 && existing.TelegramBotID != t.TelegramBotID {
				return failure(codes.FailedPrecondition, "INTEGRATION_NEW_TARGET_REQUIRED")
			}
		} else if existing.TelegramBotID == t.TelegramBotID {
			return failure(codes.AlreadyExists, "INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED")
		}
	}
	return rows.Err()
}

// @nimi-authority: rule.nimi.runtime.integration.standing-permission
func (s *Service) GetIntegrationManagement(ctx context.Context, _ *runtimev1.GetIntegrationManagementRequest) (*runtimev1.GetIntegrationManagementResponse, error) {
	d, err := s.management(ctx, localappop.OperationIntegrationManagementGet)
	if err != nil {
		return nil, err
	}
	providerSubjects := make(map[string]string)
	targets, err := s.targets(ctx, d, providerSubjects)
	if err != nil {
		return nil, err
	}
	candidates, consumers, err := s.consumerList(ctx, d.AccountID)
	if err != nil {
		return nil, err
	}
	developmentShells := make(map[string]string)
	// Neither the App-supplied name nor an App ID can identify a registration.
	// Keep this projection confined to the authenticated management response.
	origins := make(map[string]*runtimev1.IntegrationAppRegistration)
	recordOrigin := func(id string, c Consumer) {
		if c.AppID == "" || c.RegisteredAt.IsZero() {
			return
		}
		origins[id] = &runtimev1.IntegrationAppRegistration{
			AppId: c.AppID, SourceKind: consumerProjection(d.AccountID, c).SourceKind,
			RegisteredAt: timestamppb.New(c.RegisteredAt),
		}
	}
	for id, subject := range providerSubjects {
		c, found, err := s.registrations.DescribeConsumer(ctx, subject)
		if err == nil && found && c.Subject == subject {
			recordOrigin(id, c)
		}
	}
	recordShell := func(consumerRef string, candidate Consumer) {
		recordOrigin(consumerRef, candidate)
		if candidate.SourceKind != "development" {
			return
		}
		switch candidate.DevelopmentShell {
		case runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON:
			developmentShells[consumerRef] = "electron"
		case runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_WEB:
			developmentShells[consumerRef] = "web"
		}
	}
	for _, candidate := range candidates {
		recordShell(ref("icons_", d.AccountID, candidate.Subject), candidate)
	}
	calls, err := s.listFacts(ctx, d, 100, true)
	if err != nil {
		return nil, err
	}
	rows, err := s.backend.DB().QueryContext(ctx, `SELECT consumer_subject,target_ref,operations_json FROM runtime_integration_permission WHERE account_id=?`, d.AccountID)
	if err != nil {
		return nil, err
	}
	var permissions []*runtimev1.IntegrationPermission
	var subjects []string
	for rows.Next() {
		var subject, id, raw string
		if err := rows.Scan(&subject, &id, &raw); err != nil {
			_ = rows.Close()
			return nil, err
		}
		var ops []string
		if err := json.Unmarshal([]byte(raw), &ops); err != nil {
			_ = rows.Close()
			return nil, err
		}
		subjects = append(subjects, subject)
		permissions = append(permissions, &runtimev1.IntegrationPermission{ConsumerRef: ref("icons_", d.AccountID, subject), TargetRef: id, Operations: ops})
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil {
		return nil, err
	}
	// Only the account's saved permission subjects select these descriptions.
	// This optional display lookup never adds an ineligible App to Consumers.
	descriptions := make(map[string]*runtimev1.IntegrationConsumer)
	for index, subject := range subjects {
		description, known := descriptions[subject]
		if !known {
			consumer, found, err := s.registrations.DescribeConsumer(ctx, subject)
			if err == nil && found && consumer.Subject == subject && consumer.AppID != "" && consumer.DisplayName != "" {
				description = consumerProjection(d.AccountID, consumer)
				recordShell(description.ConsumerRef, consumer)
			}
			descriptions[subject] = description
		}
		permissions[index].Consumer = description
	}
	return &runtimev1.GetIntegrationManagementResponse{Targets: targets, Consumers: consumers, Permissions: permissions, Calls: calls,
		DevelopmentConsumerShells: developmentShells, AppRegistrations: origins}, nil
}
func (s *Service) SetIntegrationPermission(ctx context.Context, req *runtimev1.SetIntegrationPermissionRequest) (_ *runtimev1.SetIntegrationPermissionResponse, err error) {
	record := s.beginAudit(ctx, "integration.permission.set")
	defer func() { record.finish(err) }()
	d, err := s.management(ctx, localappop.OperationIntegrationPermissionSet)
	if err != nil {
		return nil, err
	}
	record.bind(d)
	if req == nil {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_INPUT_INVALID")
	}
	record.set("target_ref", req.TargetRef)
	record.set("consumer_ref", req.ConsumerRef)
	if len(req.Operations) == 0 {
		record.operation = "integration.permission.revoke"
		return s.revokeIntegrationPermission(ctx, d, req, record)
	}
	t, err := s.loadTarget(ctx, d.AccountID, req.TargetRef)
	if err != nil {
		return nil, err
	}
	consumers, _, err := s.consumerList(ctx, d.AccountID)
	if err != nil {
		return nil, err
	}
	subject := ""
	var consumer *runtimev1.IntegrationConsumer
	for _, c := range consumers {
		if ref("icons_", d.AccountID, c.Subject) == req.ConsumerRef {
			subject = c.Subject
			consumer = consumerProjection(d.AccountID, c)
			break
		}
	}
	if subject == "" {
		return nil, failure(codes.NotFound, "INTEGRATION_CONSUMER_NOT_FOUND")
	}
	seen := map[string]bool{}
	for _, op := range req.Operations {
		if seen[op] || operation(t, op) == nil {
			return nil, failure(codes.InvalidArgument, "INTEGRATION_PERMISSION_INVALID")
		}
		seen[op] = true
	}
	ops := append([]string{}, req.Operations...)
	sort.Strings(ops)
	raw, _ := json.Marshal(ops)
	record.set("operations", auditStrings(ops))
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.quiesced.Load() {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	current, err := s.loadTarget(ctx, d.AccountID, req.TargetRef)
	if err != nil {
		return nil, err
	}
	for _, op := range ops {
		if !sameContract(operation(t, op), operation(current, op)) {
			return nil, failure(codes.FailedPrecondition, "INTEGRATION_PROVIDER_CONTRACT_CHANGED")
		}
	}
	// The grant row and its audit result commit in one transaction.
	err = s.commitManagementLocked(ctx, d, localappop.IngressIntegrationPermissionSet, func(current context.Context) error {
		return s.backend.WriteTx(current, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(current, `INSERT INTO runtime_integration_permission(account_id,consumer_subject,target_ref,operations_json) VALUES(?,?,?,?) ON CONFLICT(account_id,consumer_subject,target_ref) DO UPDATE SET operations_json=excluded.operations_json`, d.AccountID, subject, req.TargetRef, string(raw)); err != nil {
				return err
			}
			return record.commitTx(current, tx)
		})
	})
	if err != nil {
		return nil, s.permissionCommitFailure(err)
	}
	record.committed()
	s.revokeSnapshotReadsLocked(d.AccountID, subject, req.TargetRef, seen)
	for _, c := range s.calls {
		if c.decision.AccountID == d.AccountID && c.decision.RegisteredAppSubject == subject && c.target.Public.TargetRef == req.TargetRef && !seen[c.op.Name] {
			s.cancelInvocationLocked(c)
		}
	}
	return &runtimev1.SetIntegrationPermissionResponse{Permission: &runtimev1.IntegrationPermission{ConsumerRef: req.ConsumerRef, TargetRef: req.TargetRef, Operations: ops, Consumer: consumer}}, nil
}

func (s *Service) permissionCommitFailure(err error) error {
	if errors.Is(err, auditlog.ErrUnrecorded) {
		return s.auditUnavailable(err)
	}
	return failure(codes.Unavailable, "INTEGRATION_PERMISSION_UNAVAILABLE")
}

func auditStrings(values []string) []any {
	result := make([]any, 0, len(values))
	for _, value := range values {
		result = append(result, value)
	}
	return result
}

// Revocation follows an existing account-owned permission, even when its App
// is no longer eligible or its target is unavailable. It cannot create a grant.
func (s *Service) revokeIntegrationPermission(ctx context.Context, d accountservice.LocalAppCallerDecision, req *runtimev1.SetIntegrationPermissionRequest, record *operationAudit) (*runtimev1.SetIntegrationPermissionResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.quiesced.Load() {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	rows, err := s.backend.DB().QueryContext(ctx, `SELECT consumer_subject FROM runtime_integration_permission WHERE account_id=? AND target_ref=?`, d.AccountID, req.TargetRef)
	if err != nil {
		return nil, failure(codes.Unavailable, "INTEGRATION_PERMISSION_UNAVAILABLE")
	}
	subject := ""
	for rows.Next() {
		var candidate string
		if err := rows.Scan(&candidate); err != nil {
			_ = rows.Close()
			return nil, failure(codes.Unavailable, "INTEGRATION_PERMISSION_UNAVAILABLE")
		}
		if ref("icons_", d.AccountID, candidate) == req.ConsumerRef {
			subject = candidate
		}
	}
	err = rows.Err()
	_ = rows.Close()
	if err != nil {
		return nil, failure(codes.Unavailable, "INTEGRATION_PERMISSION_UNAVAILABLE")
	}
	if subject == "" {
		return nil, failure(codes.NotFound, "INTEGRATION_PERMISSION_NOT_FOUND")
	}
	// The revocation and its audit result commit in one transaction.
	if err := s.commitManagementLocked(ctx, d, localappop.IngressIntegrationPermissionSet, func(current context.Context) error {
		return s.backend.WriteTx(current, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(current, `UPDATE runtime_integration_permission SET operations_json='[]' WHERE account_id=? AND consumer_subject=? AND target_ref=?`, d.AccountID, subject, req.TargetRef); err != nil {
				return err
			}
			return record.commitTx(current, tx)
		})
	}); err != nil {
		return nil, s.permissionCommitFailure(err)
	}
	record.committed()
	s.revokeSnapshotReadsLocked(d.AccountID, subject, req.TargetRef, nil)
	for _, c := range s.calls {
		if c.decision.AccountID == d.AccountID && c.decision.RegisteredAppSubject == subject && c.target.Public.TargetRef == req.TargetRef {
			s.cancelInvocationLocked(c)
		}
	}
	return &runtimev1.SetIntegrationPermissionResponse{Permission: &runtimev1.IntegrationPermission{ConsumerRef: req.ConsumerRef, TargetRef: req.TargetRef, Operations: []string{}}}, nil
}

// @nimi-authority: rule.nimi.runtime.integration.custody
func (s *Service) PutIntegrationConnection(ctx context.Context, req *runtimev1.PutIntegrationConnectionRequest) (_ *runtimev1.PutIntegrationConnectionResponse, err error) {
	record := s.beginAudit(ctx, "integration.connection.put")
	defer func() { record.finish(err) }()
	d, err := s.management(ctx, localappop.OperationIntegrationConnectionPut)
	if err != nil {
		return nil, err
	}
	record.bind(d)
	return s.putConnection(ctx, d, req, record, func(commit func(context.Context) error) error {
		return s.commitManagementLocked(ctx, d, localappop.IngressIntegrationConnectionPut, commit)
	}, nil)
}

func (s *Service) putConnection(ctx context.Context, d accountservice.LocalAppCallerDecision, req *runtimev1.PutIntegrationConnectionRequest, record *operationAudit, guard func(func(context.Context) error) error, committed func(target)) (*runtimev1.PutIntegrationConnectionResponse, error) {
	if req == nil || !validConnectionDisplayName(req.Adapter, req.DisplayName) || len(req.AccountLabel) > 256 || len(req.Secret) > 16384 {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_INPUT_INVALID")
	}
	if err := validateConnectionConfig(req.Adapter, req.Config); err != nil {
		return nil, err
	}
	record.set("adapter", req.Adapter)
	id := req.TargetRef
	var previous *target
	oldSecret := ""
	if id == "" {
		id = "icon_" + ulid.Make().String()
		record.set("disposition", "created")
	} else {
		record.set("disposition", "updated")
		old, err := s.loadTarget(ctx, d.AccountID, id)
		if err != nil {
			return nil, err
		}
		previous = &old
		if old.Public.Kind != req.Adapter || !proto.Equal(old.Config, req.Config) {
			return nil, failure(codes.FailedPrecondition, "INTEGRATION_NEW_TARGET_REQUIRED")
		}
		oldSecret, err = s.captureCredential(old)
		if err != nil {
			return nil, err
		}
	}
	secret := req.Secret
	if previous != nil && secret == "" {
		secret = oldSecret
	}
	record.set("target_ref", id)
	t, err := s.configure(ctx, d.AccountID, id, req, secret)
	if err != nil {
		return nil, err
	}
	if previous != nil && (previous.Identity != t.Identity || !compatibleOperations(previous.Public.Operations, t.Public.Operations) || (req.Adapter == "mcp" && oldSecret != secret)) {
		if req.Adapter == "weixin" {
			s.logger.Info("Weixin setup decision", "stage", "refresh-admission", "identity_equal", previous.Identity == t.Identity, "operations_compatible", compatibleOperations(previous.Public.Operations, t.Public.Operations))
		}
		return nil, failure(codes.FailedPrecondition, "INTEGRATION_NEW_TARGET_REQUIRED")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.quiesced.Load() {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	t.CredentialGeneration = 1
	if s.removing[id] {
		return nil, failure(codes.Unavailable, "INTEGRATION_RECEIVER_DRAINING")
	}
	if previous != nil {
		current, e := s.loadTarget(ctx, d.AccountID, id)
		if e != nil {
			return nil, e
		}
		currentSecret, e := s.captureCredential(current)
		if e != nil {
			return nil, e
		}
		if current.CredentialGeneration != previous.CredentialGeneration || !proto.Equal(current.Config, req.Config) || current.Identity != t.Identity || currentSecret != oldSecret || !compatibleOperations(current.Public.Operations, t.Public.Operations) {
			return nil, failure(codes.FailedPrecondition, "INTEGRATION_CONFIGURATION_CHANGED")
		}
		t.CredentialGeneration = current.CredentialGeneration
		if req.Adapter == "weixin" && strings.TrimSpace(req.DisplayName) == "" {
			// A nameless same-identity refresh retains the current stored label,
			// including a prior explicit remark, after the identity recheck.
			t.Public.DisplayName = current.Public.DisplayName
		}
		if secret != oldSecret || committed != nil {
			t.CredentialGeneration++
		}
	}
	if err := s.checkTelegramIdentityLocked(ctx, t); err != nil {
		return nil, err
	}
	if err := s.checkNativeIdentityLocked(ctx, t); err != nil {
		return nil, err
	}
	err = guard(func(commitCtx context.Context) error {
		if secret != oldSecret {
			if s.secrets == nil {
				return failure(codes.Unavailable, "INTEGRATION_CUSTODY_UNAVAILABLE")
			}
			if err := s.secrets.WriteSecret("integration:"+id, secret); err != nil {
				return failure(codes.Unavailable, "INTEGRATION_CUSTODY_UNAVAILABLE")
			}
		}
		if e := s.saveTargetRecorded(commitCtx, t, record); e != nil {
			if secret != oldSecret && s.secrets != nil {
				if previous == nil {
					_ = s.secrets.DeleteSecret("integration:" + id)
				} else {
					_ = s.secrets.WriteSecret("integration:"+id, oldSecret)
				}
			}
			if errors.Is(e, auditlog.ErrUnrecorded) {
				return s.auditUnavailable(e)
			}
			return fmt.Errorf("integration save connection: %w", e)
		}
		if previous != nil && t.CredentialGeneration != previous.CredentialGeneration {
			for _, c := range s.calls {
				if c.target.Public.TargetRef == id {
					s.cancelInvocationLocked(c)
				}
			}
			if r := s.receivers[id]; r != nil {
				r.cancel()
				// Keep the canceled receiver until done closes. A new generation
				// cannot open a second upstream receiver while the old one drains.
			}
			if r := s.nativeReceivers[id]; r != nil {
				r.cancel()
			}
			if b := s.onebotBridges[id]; b != nil {
				b.cancel()
			}
		}
		if committed != nil {
			committed(t)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &runtimev1.PutIntegrationConnectionResponse{Connection: t.Public}, nil
}
func (s *Service) RemoveIntegrationConnection(ctx context.Context, req *runtimev1.RemoveIntegrationConnectionRequest) (_ *runtimev1.RemoveIntegrationConnectionResponse, err error) {
	record := s.beginAudit(ctx, "integration.connection.remove")
	defer func() { record.finish(err) }()
	d, err := s.management(ctx, localappop.OperationIntegrationConnectionRemove)
	if err != nil {
		return nil, err
	}
	record.bind(d)
	record.set("target_ref", req.GetTargetRef())
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.quiesced.Load() {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	t, err := s.loadTarget(ctx, d.AccountID, req.GetTargetRef())
	if err != nil {
		return nil, err
	}
	if t.Public.Kind == "app" {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_PROVIDER_TARGET")
	}
	if s.removing[t.Public.TargetRef] {
		return nil, failure(codes.Unavailable, "INTEGRATION_RECEIVER_DRAINING")
	}
	// Keep the target and identity reserved while draining, but let a receiver
	// already entering Accept acquire s.mu and observe its canceled lease.
	s.removing[t.Public.TargetRef] = true
	defer delete(s.removing, t.Public.TargetRef)
	record.set("adapter", t.Public.Kind)
	for _, c := range s.calls {
		if c.decision.AccountID == d.AccountID && c.target.Public.TargetRef == t.Public.TargetRef {
			s.cancelInvocationLocked(c)
		}
	}
	var draining []<-chan struct{}
	if r := s.receivers[t.Public.TargetRef]; r != nil {
		r.cancel()
		draining = append(draining, r.done)
	}
	if r := s.nativeReceivers[t.Public.TargetRef]; r != nil {
		r.cancel()
		draining = append(draining, r.done)
	}
	if b := s.onebotBridges[t.Public.TargetRef]; b != nil {
		b.cancel()
		draining = append(draining, b.done)
	}
	stopCtx, stopCancel := context.WithTimeout(ctx, terminalRecordTimeout)
	defer stopCancel()
	err = func() error {
		s.mu.Unlock()
		defer s.mu.Lock()
		for _, done := range draining {
			select {
			case <-stopCtx.Done():
				return failure(codes.Unavailable, "INTEGRATION_RECEIVER_UNAVAILABLE")
			case <-done:
			}
		}
		return nil
	}()
	if err != nil {
		return nil, err
	}
	delete(s.receivers, t.Public.TargetRef)
	delete(s.nativeReceivers, t.Public.TargetRef)
	if s.closed || s.quiesced.Load() {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	// The removal and its audit result commit in one transaction.
	err = s.commitManagementLocked(ctx, d, localappop.IngressIntegrationConnectionRemove, func(commitCtx context.Context) error {
		return s.backend.WriteTx(commitCtx, func(tx *sql.Tx) error {
			for _, table := range []string{"runtime_integration_permission", "runtime_integration_update", "runtime_integration_receiver", "runtime_integration_target"} {
				if _, err := tx.ExecContext(commitCtx, `DELETE FROM `+table+` WHERE account_id=? AND target_ref=?`, d.AccountID, t.Public.TargetRef); err != nil {
					return err
				}
			}
			return record.commitTx(commitCtx, tx)
		})
	})
	if err != nil {
		if errors.Is(err, auditlog.ErrUnrecorded) {
			return nil, s.auditUnavailable(err)
		}
		return nil, err
	}
	record.committed()
	if s.secrets != nil {
		if err := s.secrets.DeleteSecret("integration:" + t.Public.TargetRef); err != nil {
			// The removal already committed; the orphaned custody entry is a
			// separate typed failure, never a rewrite of the removal.
			cleanupErr := failure(codes.Unavailable, "INTEGRATION_CUSTODY_UNAVAILABLE")
			record.recordFailure("integration.connection.credential_cleanup", cleanupErr)
			return nil, cleanupErr
		}
	}
	return &runtimev1.RemoveIntegrationConnectionResponse{Removed: true}, nil
}
