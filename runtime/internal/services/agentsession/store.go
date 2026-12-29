package agentsession

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	_ "modernc.org/sqlite"
)

const sessionsSchemaVersion = 3

var (
	errSessionNotFound           = errors.New("work session not found")
	errSessionConflict           = errors.New("work session state conflict")
	errReceiverLookup            = errors.New("work receiver lookup failed")
	errLeaseConflict             = errors.New("body carrier lease conflict")
	errTombstoneFence            = errors.New("pending purge or invalidate tombstones must be drained first")
	errSubmissionPayloadConflict = errors.New("idempotent submission payload mismatch")
	errAttentionScopeConflict    = errors.New("attention id belongs to a different account or work session")
	errBodyNamespaceMismatch     = errors.New("work session does not belong to caller body namespace or device")
)

// Store manages the physically isolated sessions.db (WAL + synchronous=FULL)
// with a single-writer pool and a concurrent read-only pool for FTS5 BM25
// routing queries outside write transactions.
// @nimi-authority: rule.nimi.runtime.agent-participation.r001
type Store struct {
	path    string
	writeDB *sql.DB
	readDB  *sql.DB

	hbMu           sync.RWMutex
	liveHeartbeats map[string]time.Time
}

func OpenStore(dbPath string) (*Store, error) {
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" {
		return nil, fmt.Errorf("sessions.db path is required")
	}
	absPath, err := filepath.Abs(filepath.Clean(trimmed))
	if err != nil {
		return nil, fmt.Errorf("resolve sessions.db path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o700); err != nil {
		return nil, fmt.Errorf("create sessions.db dir: %w", err)
	}
	writeDSN := runtimepersistence.SQLiteFileURI(absPath, "_pragma=foreign_keys(ON)&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)&_txlock=immediate")
	writeDB, err := sql.Open("sqlite", writeDSN)
	if err != nil {
		return nil, fmt.Errorf("open sessions.db writer: %w", err)
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)

	if err := verifyAndInitStore(writeDB); err != nil {
		_ = writeDB.Close()
		return nil, err
	}

	readDSN := runtimepersistence.SQLiteFileURI(absPath, "mode=ro&_pragma=busy_timeout(5000)&_pragma=query_only(ON)")
	readDB, err := sql.Open("sqlite", readDSN)
	if err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("open sessions.db reader: %w", err)
	}
	readDB.SetMaxOpenConns(8)
	readDB.SetMaxIdleConns(4)

	return &Store{
		path:           absPath,
		writeDB:        writeDB,
		readDB:         readDB,
		liveHeartbeats: make(map[string]time.Time),
	}, nil
}

func (st *Store) Close() error {
	var firstErr error
	if st.readDB != nil {
		if err := st.readDB.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if st.writeDB != nil {
		if err := st.writeDB.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// FlushWAL checkpoints the WAL file cleanly before data-root handoff.
func (st *Store) FlushWAL(ctx context.Context) error {
	if st == nil || st.writeDB == nil {
		return nil
	}
	_, err := st.writeDB.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE);`)
	return err
}

// putPendingAttention participates in the occurrence receipt and schedule transaction.
func putPendingAttention(ctx context.Context, tx *sql.Tx, accountID string, att *runtimev1.PendingAttentionRecord, now time.Time) error {
	nowStr := formatRFC3339(now)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO runtime_session_pending_attention(
			attention_id, account_id, work_session_ref, agent_binding,
			attention_kind, trust_scope, summary_json, expires_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(attention_id) DO UPDATE SET
			summary_json = excluded.summary_json,
			expires_at = excluded.expires_at,
			updated_at = excluded.updated_at`,
		att.GetAttentionId(),
		accountID,
		att.GetWorkSessionRef(),
		att.GetAgentBinding(),
		att.GetAttentionKind(),
		att.GetTrustScope(),
		att.GetSummaryJson(),
		att.GetExpiresAt(),
		nowStr,
	)
	return err
}

// VerifyDurabilityPragmas reads back SQLite PRAGMA journal_mode and synchronous
// to guarantee WAL + synchronous=FULL (2).
func (st *Store) VerifyDurabilityPragmas(ctx context.Context) (journalMode string, synchronous int, err error) {
	if err := st.writeDB.QueryRowContext(ctx, `PRAGMA journal_mode;`).Scan(&journalMode); err != nil {
		return "", 0, err
	}
	if err := st.writeDB.QueryRowContext(ctx, `PRAGMA synchronous;`).Scan(&synchronous); err != nil {
		return "", 0, err
	}
	return strings.ToLower(strings.TrimSpace(journalMode)), synchronous, nil
}

func verifyAndInitStore(db *sql.DB) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var journalMode string
	if err := db.QueryRowContext(ctx, `PRAGMA journal_mode=WAL;`).Scan(&journalMode); err != nil {
		return fmt.Errorf("enable WAL on sessions.db: %w", err)
	}
	if !strings.EqualFold(strings.TrimSpace(journalMode), "wal") {
		return fmt.Errorf("sessions.db journal_mode=%q want wal", journalMode)
	}
	if _, err := db.ExecContext(ctx, `PRAGMA synchronous=FULL;`); err != nil {
		return fmt.Errorf("set synchronous=FULL on sessions.db: %w", err)
	}
	var syncMode int
	if err := db.QueryRowContext(ctx, `PRAGMA synchronous;`).Scan(&syncMode); err != nil {
		return fmt.Errorf("readback synchronous on sessions.db: %w", err)
	}
	if syncMode != 2 {
		return fmt.Errorf("sessions.db synchronous=%d want 2 (FULL)", syncMode)
	}

	expectedVersion := fmt.Sprintf("%d", sessionsSchemaVersion)
	var metaTable string
	if err := db.QueryRowContext(ctx, `SELECT name FROM sqlite_master WHERE type='table' AND name='runtime_session_meta'`).Scan(&metaTable); err == nil && metaTable == "runtime_session_meta" {
		var existingVersion string
		if err := db.QueryRowContext(ctx, `SELECT value FROM runtime_session_meta WHERE key = 'schema_version'`).Scan(&existingVersion); err == nil {
			if strings.TrimSpace(existingVersion) != expectedVersion {
				return fmt.Errorf("sessions.db schema_version mismatch: got %q, want %q", strings.TrimSpace(existingVersion), expectedVersion)
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("read existing sessions.db schema_version: %w", err)
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("inspect sessions.db metadata table: %w", err)
	}

	ddl := []string{
		workAttachmentSchema,
		`CREATE TABLE IF NOT EXISTS pc_work_handoff_selection (account_id TEXT PRIMARY KEY, subject TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS partner_chat_selection (account_id TEXT PRIMARY KEY, subject TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS runtime_session (
			work_session_ref TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			agent_binding TEXT NOT NULL,
			session_kind TEXT NOT NULL,
			owner_body_kind TEXT NOT NULL,
			device_id TEXT NOT NULL DEFAULT '',
			publisher_scope_key TEXT NOT NULL DEFAULT '',
			parent_session_ref TEXT NOT NULL DEFAULT '',
			forked_from_session_ref TEXT NOT NULL DEFAULT '',
			forked_at_seq INTEGER NOT NULL DEFAULT 0,
			is_primary_companion INTEGER NOT NULL DEFAULT 0,
			is_general_inbox INTEGER NOT NULL DEFAULT 0,
			title TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT 'active',
			trust_tier TEXT NOT NULL DEFAULT 'trusted',
			workspace_root TEXT NOT NULL DEFAULT '',
			permission_mode TEXT NOT NULL DEFAULT 'plan-readonly',
			latest_receipt_json TEXT NOT NULL DEFAULT '{}',
			topic_summary TEXT NOT NULL DEFAULT '',
			routing_goal TEXT NOT NULL DEFAULT '',
			forgotten_memory_count INTEGER,
			projection_seq INTEGER NOT NULL DEFAULT 0,
			projection_lease_epoch INTEGER NOT NULL DEFAULT 0,
			head_seq INTEGER NOT NULL DEFAULT 0,
			inbox_turn_count INTEGER NOT NULL DEFAULT 0,
			last_active_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			archived_at TEXT NOT NULL DEFAULT '',
			body_purge_pending INTEGER NOT NULL DEFAULT 0,
			deleted_at TEXT NOT NULL DEFAULT '',
			handoff_sender_subject TEXT NOT NULL DEFAULT '',
			handoff_recipient_subject TEXT NOT NULL DEFAULT '',
			handoff_recipient_app_id TEXT NOT NULL DEFAULT '',
			content_restricted INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE TABLE IF NOT EXISTS runtime_session_milestone (
			id INTEGER PRIMARY KEY, delivery_id TEXT NOT NULL, account_id TEXT NOT NULL, agent_binding TEXT NOT NULL,
			work_session_ref TEXT NOT NULL, body_kind TEXT NOT NULL, kind TEXT NOT NULL,
			summary TEXT NOT NULL, deliverables TEXT NOT NULL
		);`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_runtime_session_milestone_delivery ON runtime_session_milestone(delivery_id);`,
		`CREATE TRIGGER IF NOT EXISTS capture_session_routing_goal AFTER INSERT ON runtime_session
			BEGIN UPDATE runtime_session SET routing_goal = CASE WHEN NEW.content_restricted != 0 THEN '' ELSE NEW.topic_summary END WHERE account_id=NEW.account_id AND work_session_ref=NEW.work_session_ref; END;`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_session_acct_agent ON runtime_session(account_id, agent_binding, status, updated_at DESC);`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_session_scope ON runtime_session(account_id, publisher_scope_key, status);`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_session_workspace ON runtime_session(account_id, agent_binding, workspace_root, status);`,

		`CREATE TABLE IF NOT EXISTS runtime_body_outbox (
			outbox_id TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			device_id TEXT NOT NULL,
			capability_namespace TEXT NOT NULL,
			work_session_ref TEXT NOT NULL,
			agent_binding TEXT NOT NULL DEFAULT '',
			command_kind INTEGER NOT NULL,
			payload_json TEXT NOT NULL DEFAULT '{}',
			payload_hash TEXT NOT NULL DEFAULT '',
			state TEXT NOT NULL DEFAULT 'pending',
			result_state TEXT NOT NULL DEFAULT '',
            instruction_status TEXT NOT NULL DEFAULT '',
            result_text TEXT NOT NULL DEFAULT '',
            instruction_updated_at TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			acked_at TEXT NOT NULL DEFAULT '',
			input_committed INTEGER NOT NULL DEFAULT 0,
			recipient_subject TEXT NOT NULL DEFAULT '',
			recipient_app_id TEXT NOT NULL DEFAULT '',
			recipient_required INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_body_outbox_pending ON runtime_body_outbox(account_id, device_id, capability_namespace, state, created_at ASC);`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_body_outbox_session ON runtime_body_outbox(work_session_ref, state);`,

		`CREATE TABLE IF NOT EXISTS runtime_body_continuity_ledger (
			work_session_ref TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			agent_binding TEXT NOT NULL,
			last_step_mac TEXT NOT NULL DEFAULT '',
			last_committed_count INTEGER NOT NULL DEFAULT 0,
			post_compaction_mac TEXT NOT NULL DEFAULT '',
			issued_tool_call_ids_json TEXT NOT NULL DEFAULT '[]',
			read_set_epoch INTEGER NOT NULL DEFAULT 0,
			compaction_count INTEGER NOT NULL DEFAULT 0,
			generation INTEGER NOT NULL DEFAULT 0,
			effective_context_budget_tokens INTEGER NOT NULL DEFAULT 64000,
			updated_at TEXT NOT NULL
		);`,

		`CREATE TABLE IF NOT EXISTS runtime_body_issued_tool_call (
			account_id TEXT NOT NULL,
			work_session_ref TEXT NOT NULL,
			call_id TEXT NOT NULL,
			tool_name TEXT NOT NULL,
			args_hash TEXT NOT NULL,
			raw_args_hash TEXT NOT NULL,
			consumed_at TEXT NOT NULL DEFAULT '',
			result_committed_at TEXT NOT NULL DEFAULT '',
			revoked INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			PRIMARY KEY (account_id, work_session_ref, call_id)
		);`,

		`CREATE TABLE IF NOT EXISTS runtime_body_memory_read (
			account_id TEXT NOT NULL, work_session_ref TEXT NOT NULL, binding TEXT NOT NULL, bank TEXT NOT NULL,
			lifecycle TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY(account_id,work_session_ref,binding,bank,lifecycle,ref))`,
		`CREATE TABLE IF NOT EXISTS runtime_body_step_journal (
			account_id TEXT NOT NULL,
			work_session_ref TEXT NOT NULL,
			step_request_id TEXT NOT NULL,
			prev_step_mac TEXT NOT NULL DEFAULT '',
			prev_committed_count INTEGER NOT NULL DEFAULT 0,
			next_step_mac TEXT NOT NULL,
			next_committed_count INTEGER NOT NULL,
			post_compaction_mac TEXT NOT NULL DEFAULT '',
			tool_calls_json TEXT NOT NULL DEFAULT '[]',
			done_json TEXT NOT NULL,
			created_at TEXT NOT NULL,
			PRIMARY KEY (account_id, work_session_ref, step_request_id)
		);`,

		`CREATE TABLE IF NOT EXISTS runtime_pending_agent_purge (
			account_id TEXT NOT NULL,
			agent_binding TEXT NOT NULL,
			created_at TEXT NOT NULL,
			PRIMARY KEY (account_id, agent_binding)
		);`,

		`CREATE TABLE IF NOT EXISTS runtime_session_submission (
			account_id TEXT NOT NULL,
			caller_subject TEXT NOT NULL DEFAULT '',
			client_submission_id TEXT NOT NULL,
			payload_hash TEXT NOT NULL DEFAULT '',
			resolved_work_session_ref TEXT NOT NULL,
			outcome INTEGER NOT NULL,
			route_reason TEXT NOT NULL DEFAULT '',
			session_kind TEXT NOT NULL DEFAULT '',
			owner_body_kind TEXT NOT NULL DEFAULT '',
			effective_permission_mode TEXT NOT NULL DEFAULT '',
			outbox_id TEXT NOT NULL DEFAULT '',
			promoted_handoff_turns INTEGER NOT NULL DEFAULT 0,
			split_record BLOB,
			created_at TEXT NOT NULL,
			PRIMARY KEY (account_id, caller_subject, client_submission_id)
		);`,

		`CREATE TABLE IF NOT EXISTS runtime_brain_event (
			work_session_ref TEXT NOT NULL,
			seq INTEGER NOT NULL,
			event_id TEXT NOT NULL,
			event_type TEXT NOT NULL,
			payload_json TEXT NOT NULL DEFAULT '{}',
			moved_to_work_session_ref TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			PRIMARY KEY (work_session_ref, seq)
		);`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_brain_event_session_seq ON runtime_brain_event(work_session_ref, seq ASC);`,

		`CREATE TABLE IF NOT EXISTS runtime_session_pending_attention (
			attention_id TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			work_session_ref TEXT NOT NULL,
			agent_binding TEXT NOT NULL,
			attention_kind TEXT NOT NULL,
			trust_scope TEXT NOT NULL,
			summary_json TEXT NOT NULL DEFAULT '{}',
			expires_at TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_runtime_attention_acct ON runtime_session_pending_attention(account_id, work_session_ref);`,

		`CREATE TABLE IF NOT EXISTS runtime_body_carrier_lease (
			account_id TEXT NOT NULL,
			device_id TEXT NOT NULL,
			capability_namespace TEXT NOT NULL,
			lease_epoch INTEGER NOT NULL,
			carrier_app_id TEXT NOT NULL,
			carrier_subject TEXT NOT NULL,
			instance_id TEXT NOT NULL,
			capabilities_json TEXT NOT NULL DEFAULT '{}',
			last_heartbeat_at TEXT NOT NULL,
			active INTEGER NOT NULL DEFAULT 1,
			PRIMARY KEY (account_id, device_id, capability_namespace)
		);`,

		`CREATE VIRTUAL TABLE IF NOT EXISTS runtime_session_fts USING fts5(
			work_session_ref UNINDEXED,
			account_id UNINDEXED,
			agent_binding UNINDEXED,
			indexed_text,
			tokenize = 'unicode61'
		);`,

		`CREATE TABLE IF NOT EXISTS runtime_session_meta (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);`,
		fmt.Sprintf(`INSERT OR IGNORE INTO runtime_session_meta(key, value) VALUES ('schema_version', '%d');`, sessionsSchemaVersion),
	}

	for _, stmt := range ddl {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("init sessions.db ddl: %w", err)
		}
	}
	// Existing v3 rows already distinguish ACK from pending delivery. Extend
	// their outbox in place without replaying or discarding those receipts.
	for _, column := range []string{"instruction_status", "result_text", "instruction_updated_at"} {
		var present bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pragma_table_info('runtime_body_outbox') WHERE name = ?)`, column).Scan(&present); err != nil {
			return fmt.Errorf("inspect instruction fields: %w", err)
		}
		if !present {
			if _, err := db.ExecContext(ctx, `ALTER TABLE runtime_body_outbox ADD COLUMN `+column+` TEXT NOT NULL DEFAULT ''`); err != nil {
				return fmt.Errorf("extend outbox instruction: %w", err)
			}
		}
	}
	var rawVersion string
	if err := db.QueryRowContext(ctx, `SELECT value FROM runtime_session_meta WHERE key = 'schema_version'`).Scan(&rawVersion); err != nil {
		return fmt.Errorf("read sessions.db schema_version: %w", err)
	}
	if strings.TrimSpace(rawVersion) != expectedVersion {
		return fmt.Errorf("sessions.db schema_version mismatch: got %q, want %q", strings.TrimSpace(rawVersion), expectedVersion)
	}
	return nil
}

// LoadOrCreateLedgerSecret durably persists a 32-byte HMAC secret in
// runtime_session_meta so continuity ledger MACs survive Runtime restarts.
func (st *Store) LoadOrCreateLedgerSecret(ctx context.Context) ([]byte, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var encoded string
	err = tx.QueryRowContext(ctx, `SELECT value FROM runtime_session_meta WHERE key = 'ledger_secret_hex'`).Scan(&encoded)
	if err == nil && strings.TrimSpace(encoded) != "" {
		decoded, decErr := hex.DecodeString(strings.TrimSpace(encoded))
		if decErr == nil && len(decoded) >= 32 {
			return decoded, nil
		}
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO runtime_session_meta(key, value) VALUES ('ledger_secret_hex', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		hex.EncodeToString(secret),
	); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return secret, nil
}

// ftsIndexedContent mirrors nimi-cognition/memoryv1's Chinese overlapping bigram
// indexer so SQLite unicode61 matches Chinese topic substrings deterministically.
func ftsIndexedContent(value string) string {
	var singles []string
	var bigrams []string
	var run []rune
	flush := func() {
		for _, ch := range run {
			singles = append(singles, string(ch))
		}
		for i := 0; i+1 < len(run); i++ {
			bigrams = append(bigrams, string(run[i:i+2]))
		}
		run = run[:0]
	}
	for _, ch := range value {
		if unicode.Is(unicode.Han, ch) {
			run = append(run, ch)
			continue
		}
		flush()
	}
	flush()
	parts := []string{strings.TrimSpace(value)}
	if len(singles) > 0 {
		parts = append(parts, strings.Join(singles, " "))
	}
	if len(bigrams) > 0 {
		parts = append(parts, strings.Join(bigrams, " "))
	}
	return strings.TrimSpace(strings.Join(parts, " "))
}

func extractSearchTokens(value string) []string {
	var tokens []string
	seen := make(map[string]struct{})
	var wordRun []rune
	var hanRun []rune
	appendToken := func(v string) {
		tok := strings.ToLower(strings.TrimSpace(v))
		if tok == "" {
			return
		}
		if _, exists := seen[tok]; exists {
			return
		}
		seen[tok] = struct{}{}
		tokens = append(tokens, tok)
	}
	flushWord := func() {
		if len(wordRun) == 0 {
			return
		}
		tok := string(wordRun)
		wordRun = wordRun[:0]
		if len([]rune(tok)) < 2 {
			return
		}
		appendToken(tok)
	}
	flushHan := func() {
		if len(hanRun) == 0 {
			return
		}
		if len(hanRun) == 1 {
			appendToken(string(hanRun))
		} else {
			for i := 0; i+1 < len(hanRun); i++ {
				appendToken(string(hanRun[i : i+2]))
			}
		}
		hanRun = hanRun[:0]
	}
	for _, ch := range value {
		switch {
		case unicode.Is(unicode.Han, ch):
			flushWord()
			hanRun = append(hanRun, ch)
		case unicode.IsLetter(ch) || unicode.IsNumber(ch):
			flushHan()
			wordRun = append(wordRun, ch)
		default:
			flushWord()
			flushHan()
		}
	}
	flushWord()
	flushHan()
	return tokens
}

func ftsQuery(value string) string {
	rawTokens := extractSearchTokens(value)
	if len(rawTokens) == 0 {
		return ""
	}
	quoted := make([]string, 0, len(rawTokens))
	for _, tok := range rawTokens {
		quoted = append(quoted, `"`+strings.ReplaceAll(tok, `"`, `""`)+`"`)
	}
	return strings.Join(quoted, " OR ")
}

func newID(prefix string) string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return prefix + "_" + hex.EncodeToString(b[:])
}

const fixedRFC3339Nano = "2006-01-02T15:04:05.000000000Z"

func formatRFC3339(t time.Time) string {
	return t.UTC().Format(fixedRFC3339Nano)
}

func parseRFC3339(raw string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	if err != nil {
		return time.Time{}
	}
	return t.UTC()
}

type sessionRow struct {
	Record                  *runtimev1.WorkSessionRecord
	AccountID               string
	TopicSummary            string
	ProjectionLeaseEpoch    int64
	InboxTurnCount          int
	LastActiveAt            time.Time
	DeletedAt               string
	HandoffSenderSubject    string
	HandoffRecipientSubject string
	HandoffRecipientAppID   string
	ContentRestricted       bool
}

func scanSessionRow(scanner interface{ Scan(dest ...any) error }, extra ...any) (*sessionRow, error) {
	rec := &runtimev1.WorkSessionRecord{}
	var (
		accountID               string
		isPrimaryCompanion      int
		isGeneralInbox          int
		topicSummary            string
		projectionLeaseEpoch    int64
		inboxTurnCount          int
		lastActiveAtRaw         string
		bodyPurgePending        int
		deletedAt               string
		handoffSenderSubject    string
		handoffRecipientSubject string
		handoffRecipientAppID   string
		contentRestricted       int
	)
	fields := []any{
		&rec.WorkSessionRef,
		&accountID,
		&rec.AgentBinding,
		&rec.SessionKind,
		&rec.OwnerBodyKind,
		&rec.DeviceId,
		&rec.PublisherScopeKey,
		&rec.ParentSessionRef,
		&rec.ForkedFromSessionRef,
		&rec.ForkedAtSeq,
		&isPrimaryCompanion,
		&isGeneralInbox,
		&rec.Title,
		&rec.Status,
		&rec.TrustTier,
		&rec.WorkspaceRoot,
		&rec.PermissionMode,
		&rec.LatestReceiptJson,
		&topicSummary,
		&rec.ProjectionSeq,
		&projectionLeaseEpoch,
		&rec.HeadSeq,
		&inboxTurnCount,
		&lastActiveAtRaw,
		&rec.CreatedAt,
		&rec.UpdatedAt,
		&rec.ArchivedAt,
		&bodyPurgePending,
		&deletedAt,
		&handoffSenderSubject,
		&handoffRecipientSubject,
		&handoffRecipientAppID,
		&contentRestricted,
	}
	if err := scanner.Scan(append(fields, extra...)...); err != nil {
		return nil, err
	}
	rec.IsPrimaryCompanion = isPrimaryCompanion != 0
	rec.IsGeneralInbox = isGeneralInbox != 0
	rec.BodyPurgePending = bodyPurgePending != 0
	return &sessionRow{
		Record:                  rec,
		AccountID:               accountID,
		TopicSummary:            topicSummary,
		ProjectionLeaseEpoch:    projectionLeaseEpoch,
		InboxTurnCount:          inboxTurnCount,
		LastActiveAt:            parseRFC3339(lastActiveAtRaw),
		DeletedAt:               deletedAt,
		HandoffSenderSubject:    handoffSenderSubject,
		HandoffRecipientSubject: handoffRecipientSubject,
		HandoffRecipientAppID:   handoffRecipientAppID,
		ContentRestricted:       contentRestricted != 0,
	}, nil
}

const sessionSelectColumns = `
	work_session_ref, account_id, agent_binding, session_kind, owner_body_kind,
	device_id, publisher_scope_key, parent_session_ref, forked_from_session_ref,
	forked_at_seq, is_primary_companion, is_general_inbox, title, status,
	trust_tier, workspace_root, permission_mode, latest_receipt_json,
	topic_summary, projection_seq, projection_lease_epoch, head_seq, inbox_turn_count, last_active_at,
	created_at, updated_at, archived_at, body_purge_pending, deleted_at,
	handoff_sender_subject, handoff_recipient_subject, handoff_recipient_app_id, content_restricted`

const sessionSelectColumnsRuntimeTable = `
	runtime_session.work_session_ref, runtime_session.account_id, runtime_session.agent_binding,
	runtime_session.session_kind, runtime_session.owner_body_kind, runtime_session.device_id,
	runtime_session.publisher_scope_key, runtime_session.parent_session_ref,
	runtime_session.forked_from_session_ref, runtime_session.forked_at_seq,
	runtime_session.is_primary_companion, runtime_session.is_general_inbox,
	runtime_session.title, runtime_session.status, runtime_session.trust_tier,
	runtime_session.workspace_root, runtime_session.permission_mode,
	runtime_session.latest_receipt_json, runtime_session.topic_summary,
	runtime_session.projection_seq, runtime_session.projection_lease_epoch, runtime_session.head_seq,
	runtime_session.inbox_turn_count, runtime_session.last_active_at,
	runtime_session.created_at, runtime_session.updated_at,
	runtime_session.archived_at, runtime_session.body_purge_pending,
	runtime_session.deleted_at,
	runtime_session.handoff_sender_subject, runtime_session.handoff_recipient_subject,
	runtime_session.handoff_recipient_app_id, runtime_session.content_restricted`

func upsertSessionFTSTx(ctx context.Context, tx *sql.Tx, row *sessionRow) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_fts WHERE work_session_ref = ?`, row.Record.GetWorkSessionRef()); err != nil {
		return err
	}
	if row.DeletedAt != "" || row.Record.GetStatus() == "deleting" || row.Record.GetStatus() == "deleted" {
		return nil
	}
	wsBase := ""
	if ws := strings.TrimSpace(row.Record.GetWorkspaceRoot()); ws != "" {
		wsBase = filepath.Base(ws)
	}
	raw := strings.TrimSpace(strings.Join([]string{
		row.Record.GetTitle(),
		row.TopicSummary,
		wsBase,
	}, " "))
	if raw == "" {
		return nil
	}
	_, err := tx.ExecContext(ctx,
		`INSERT INTO runtime_session_fts(work_session_ref, account_id, agent_binding, indexed_text) VALUES (?, ?, ?, ?)`,
		row.Record.GetWorkSessionRef(),
		row.AccountID,
		row.Record.GetAgentBinding(),
		ftsIndexedContent(raw),
	)
	return err
}

func (st *Store) GetSession(ctx context.Context, accountID, workSessionRef string) (*sessionRow, error) {
	row := st.readDB.QueryRowContext(ctx,
		`SELECT `+sessionSelectColumns+` FROM runtime_session WHERE account_id = ? AND work_session_ref = ? AND deleted_at = '' AND status NOT IN ('deleting', 'deleted')`,
		accountID, workSessionRef,
	)
	res, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errSessionNotFound
	}
	return res, err
}

// GetSessionIncludingDeleting loads a live OR in-progress 'deleting' session so
// interrupted DeleteSession calls can be retried idempotently without returning NotFound.
func (st *Store) GetSessionIncludingDeleting(ctx context.Context, accountID, workSessionRef string) (*sessionRow, error) {
	row := st.readDB.QueryRowContext(ctx,
		`SELECT `+sessionSelectColumns+` FROM runtime_session WHERE account_id = ? AND work_session_ref = ?`,
		accountID, workSessionRef,
	)
	res, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errSessionNotFound
	}
	return res, err
}

// ListDeletingSessions returns all sessions stuck in the durable 'deleting'
// transition state so startup/background recovery completes Cognition cleanup
// and PURGE_SESSION outbox enqueueing after crashes.
func (st *Store) ListDeletingSessions(ctx context.Context) ([]*sessionRow, error) {
	rows, err := st.readDB.QueryContext(ctx,
		`SELECT `+sessionSelectColumns+` FROM runtime_session WHERE status = 'deleting' OR (deleted_at <> '' AND forgotten_memory_count IS NULL) ORDER BY updated_at ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []*sessionRow
	for rows.Next() {
		item, scanErr := scanSessionRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

type pendingAgentPurgeItem struct {
	AccountID    string
	AgentBinding string
}

func (st *Store) EnqueuePendingAgentPurge(ctx context.Context, accountID, agentBinding string, now time.Time) error {
	_, err := st.writeDB.ExecContext(ctx, `
		INSERT INTO runtime_pending_agent_purge(account_id, agent_binding, created_at)
		VALUES (?, ?, ?)
		ON CONFLICT(account_id, agent_binding) DO NOTHING`,
		strings.TrimSpace(accountID), strings.TrimSpace(agentBinding), formatRFC3339(now),
	)
	return err
}

func (st *Store) DeletePendingAgentPurge(ctx context.Context, accountID, agentBinding string) error {
	_, err := st.writeDB.ExecContext(ctx, `
		DELETE FROM runtime_pending_agent_purge WHERE account_id = ? AND agent_binding = ?`,
		strings.TrimSpace(accountID), strings.TrimSpace(agentBinding),
	)
	return err
}

func (st *Store) ListPendingAgentPurges(ctx context.Context) ([]pendingAgentPurgeItem, error) {
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT account_id, agent_binding FROM runtime_pending_agent_purge ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []pendingAgentPurgeItem
	for rows.Next() {
		var item pendingAgentPurgeItem
		if err := rows.Scan(&item.AccountID, &item.AgentBinding); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (st *Store) ListDistinctActiveAgentBindings(ctx context.Context) ([]pendingAgentPurgeItem, error) {
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT DISTINCT account_id, agent_binding FROM runtime_session WHERE deleted_at='' AND status!='deleted' ORDER BY account_id, agent_binding`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []pendingAgentPurgeItem
	for rows.Next() {
		var item pendingAgentPurgeItem
		if err := rows.Scan(&item.AccountID, &item.AgentBinding); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (st *Store) HasPendingRecovery(ctx context.Context, includeMilestones bool) (bool, error) {
	var pending bool
	err := st.readDB.QueryRowContext(ctx, `
		SELECT EXISTS(SELECT 1 FROM runtime_session WHERE status='deleting' OR (deleted_at<>'' AND forgotten_memory_count IS NULL))
		OR EXISTS(SELECT 1 FROM runtime_pending_agent_purge)
		OR (? AND EXISTS(SELECT 1 FROM runtime_session_milestone))`, includeMilestones).Scan(&pending)
	return pending, err
}

type readerVisibilityFilter struct {
	PersonalOnly        bool
	ContentOnly         bool
	FullAccount         bool
	IncludePersonal     bool
	IncludeCompanion    bool
	SubjectScopeKey     string
	ChannelPrefix       string
	ReaderSubject       string
	RecipientAuthorized bool
	RecipientAppID      string
}

const personalSessionPredicate = `publisher_scope_key = ? AND ((session_kind='general_inbox' AND owner_body_kind='brain')
        OR (session_kind='pc_work' AND owner_body_kind='` + DefaultPCNamespace + `'))
	AND trust_tier = 'trusted' AND content_restricted = 0`

// Keep object checks and predicate in sync. A native management view may
// include personal work only with its own grant or as the live PC recipient.
// Cross-task matching and recall never inherit the receiving App's exception.
func (v readerVisibilityFilter) canRead(row *sessionRow) bool {
	rec := row.Record
	if rec.PublisherScopeKey == personalScopeKey {
		return isPersonalSession(row) && (v.PersonalOnly || v.FullAccount && !v.ContentOnly &&
			(v.IncludePersonal || rec.SessionKind == "pc_work" && v.isRecipient(row)))
	}
	return !v.PersonalOnly && v.canReadOrdinary(rec)
}

func (v readerVisibilityFilter) canReadOrdinary(rec *runtimev1.WorkSessionRecord) bool {
	return v.FullAccount || v.IncludeCompanion && (rec.SessionKind == "companion" || rec.IsPrimaryCompanion) ||
		v.SubjectScopeKey != "" && rec.PublisherScopeKey == v.SubjectScopeKey ||
		v.ChannelPrefix != "" && strings.HasPrefix(rec.PublisherScopeKey, v.ChannelPrefix)
}

func (v readerVisibilityFilter) isRecipient(row *sessionRow) bool {
	return v.RecipientAuthorized && row.HandoffRecipientSubject == v.ReaderSubject && row.HandoffRecipientAppID == v.RecipientAppID
}

func (v readerVisibilityFilter) canReadContent(row *sessionRow) bool {
	return !row.ContentRestricted || row.HandoffSenderSubject != "" && row.HandoffSenderSubject == v.ReaderSubject || v.isRecipient(row)
}

func encodeSessionPageToken(updatedAt, workSessionRef string) string {
	raw, _ := json.Marshal(struct {
		UpdatedAt      string `json:"u"`
		WorkSessionRef string `json:"r"`
	}{UpdatedAt: updatedAt, WorkSessionRef: workSessionRef})
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeSessionPageToken(token string) (updatedAt, workSessionRef string, ok bool) {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return "", "", false
	}
	raw, err := base64.RawURLEncoding.DecodeString(trimmed)
	if err != nil {
		return "", "", false
	}
	var cursor struct {
		UpdatedAt      string `json:"u"`
		WorkSessionRef string `json:"r"`
	}
	if err := json.Unmarshal(raw, &cursor); err != nil || cursor.UpdatedAt == "" || cursor.WorkSessionRef == "" {
		return "", "", false
	}
	return cursor.UpdatedAt, cursor.WorkSessionRef, true
}

func (v readerVisibilityFilter) predicate(content bool) (string, []any) {
	if v.PersonalOnly {
		return personalSessionPredicate, []any{personalScopeKey}
	}
	var args []any
	scope := "1"
	if !v.FullAccount {
		var parts []string
		if v.IncludeCompanion {
			parts = append(parts, "(session_kind = 'companion' OR is_primary_companion = 1)")
		}
		if v.SubjectScopeKey != "" {
			parts = append(parts, "publisher_scope_key = ?")
			args = append(args, v.SubjectScopeKey)
		}
		if v.ChannelPrefix != "" {
			parts = append(parts, "substr(publisher_scope_key,1,length(?)) = ?")
			args = append(args, v.ChannelPrefix, v.ChannelPrefix)
		}
		if len(parts) == 0 {
			return "0", nil
		}
		scope = "(" + strings.Join(parts, " OR ") + ")"
	}
	scope += " AND (publisher_scope_key != ?"
	args = append(args, personalScopeKey)
	if v.FullAccount && !v.ContentOnly && (v.IncludePersonal || v.RecipientAuthorized) {
		scope += " OR (" + personalSessionPredicate
		args = append(args, personalScopeKey)
		if !v.IncludePersonal {
			scope += ` AND session_kind='pc_work' AND handoff_recipient_subject=? AND handoff_recipient_app_id=?`
			args = append(args, v.ReaderSubject, v.RecipientAppID)
		}
		scope += ")"
	}
	scope += ")"
	if content {
		scope += ` AND (content_restricted=0 OR (handoff_sender_subject!='' AND handoff_sender_subject=?)
                   OR (? AND handoff_recipient_subject!='' AND handoff_recipient_subject=? AND handoff_recipient_app_id=?))`
		args = append(args, v.ReaderSubject, v.RecipientAuthorized, v.ReaderSubject, v.RecipientAppID)
	}
	return scope, args
}

func (st *Store) ListSessions(ctx context.Context, accountID, agentBinding string, includeArchived bool, sessionKinds []string, statusFilter string, searchQuery string, visibility readerVisibilityFilter, pageSize int, pageToken string) ([]*sessionRow, int32, string, error) {
	var args []any
	var where []string
	where = append(where, `account_id = ?`, `deleted_at = ''`, `status != 'deleting'`, `status != 'deleted'`)
	args = append(args, accountID)
	predicate, params := visibility.predicate(visibility.ContentOnly || strings.TrimSpace(searchQuery) != "")
	where = append(where, predicate)
	args = append(args, params...)
	if strings.TrimSpace(agentBinding) != "" {
		where = append(where, `agent_binding = ?`)
		args = append(args, strings.TrimSpace(agentBinding))
	}
	if !includeArchived {
		where = append(where, `archived_at = ''`)
	}
	if strings.TrimSpace(statusFilter) != "" {
		where = append(where, `status = ?`)
		args = append(args, strings.TrimSpace(statusFilter))
	}
	if len(sessionKinds) > 0 {
		placeholders := make([]string, len(sessionKinds))
		for i, k := range sessionKinds {
			placeholders[i] = "?"
			args = append(args, strings.TrimSpace(k))
		}
		where = append(where, `session_kind IN (`+strings.Join(placeholders, ",")+`)`)
	}
	if q := strings.TrimSpace(searchQuery); q != "" && visibility.PersonalOnly {
		// The account-wide FTS index also contains local directory names and
		// internal summaries. Only the displayed title is searchable here.
		terms, _ := json.Marshal(strings.Fields(q))
		where = append(where, `NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(title),lower(value)) = 0)`)
		args = append(args, string(terms))
	} else if q != "" {
		fq := ftsQuery(q)
		if fq != "" {
			where = append(where, `work_session_ref IN (SELECT work_session_ref FROM runtime_session_fts WHERE account_id = ? AND indexed_text MATCH ?)`)
			args = append(args, accountID, fq)
		}
	}
	whereClause := strings.Join(where, " AND ")
	var totalVisible int32
	if err := st.readDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM runtime_session WHERE `+whereClause, args...).Scan(&totalVisible); err != nil {
		return nil, 0, "", err
	}
	limit := pageSize
	if limit <= 0 || limit > 200 {
		limit = 200
	}
	pageWhere := append([]string(nil), where...)
	pageArgs := append([]any(nil), args...)
	if curUpdated, curRef, ok := decodeSessionPageToken(pageToken); ok {
		pageWhere = append(pageWhere, `(updated_at < ? OR (updated_at = ? AND work_session_ref < ?))`)
		pageArgs = append(pageArgs, curUpdated, curUpdated, curRef)
	}
	pageArgs = append(pageArgs, limit+1)
	query := `SELECT ` + sessionSelectColumns + ` FROM runtime_session WHERE ` + strings.Join(pageWhere, " AND ") + ` ORDER BY updated_at DESC, work_session_ref DESC LIMIT ?`
	rows, err := st.readDB.QueryContext(ctx, query, pageArgs...)
	if err != nil {
		return nil, 0, "", err
	}
	defer func() { _ = rows.Close() }()
	var out []*sessionRow
	for rows.Next() {
		item, err := scanSessionRow(rows)
		if err != nil {
			return nil, 0, "", err
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, "", err
	}
	nextToken := ""
	if len(out) > limit {
		out = out[:limit]
		last := out[len(out)-1]
		nextToken = encodeSessionPageToken(last.Record.GetUpdatedAt(), last.Record.GetWorkSessionRef())
	}
	return out, totalVisible, nextToken, nil
}

type ftsMatch struct {
	Row   *sessionRow
	Score float64
}

// QueryFTSCandidates runs strictly against the read-only pool OUTSIDE any write
// transaction so FTS5 BM25 matching never holds SQLite's single writer lock.
// Restricted named-handoff sessions are excluded unless the caller has content
// access to them, so hidden brief terms never influence hits, ranking, or limits.
func (st *Store) QueryFTSCandidates(ctx context.Context, accountID, agentBinding, inputText string, visibility readerVisibilityFilter, limit int) ([]ftsMatch, error) {
	if limit <= 0 {
		limit = 5
	}
	fq := ftsQuery(inputText)
	if fq == "" {
		return nil, nil
	}
	predicate, params := visibility.predicate(true)
	rank := "bm25(runtime_session_fts)"
	queryLimit := limit
	if visibility.PersonalOnly {
		// The FTS index includes private directory names and summaries. Neither
		// may affect which displayed titles match, rank or exhaust the quota.
		predicate += " AND session_kind = 'pc_work'"
		rank = "0.0"
		queryLimit = -1
	}
	args := append([]any{accountID, agentBinding}, params...)
	args = append(args, fq, queryLimit)
	rows, err := st.readDB.QueryContext(ctx, `
        SELECT `+sessionSelectColumnsRuntimeTable+`, `+rank+` AS rank
        FROM runtime_session_fts
        JOIN runtime_session USING (work_session_ref)
        WHERE runtime_session_fts.account_id = ?
          AND runtime_session_fts.agent_binding = ?
          AND runtime_session.deleted_at = ''
          AND runtime_session.archived_at = ''
          AND runtime_session.status NOT IN ('deleting', 'deleted', 'archived')
          AND runtime_session.is_general_inbox = 0
          AND runtime_session.session_kind != 'channel_external'
          AND `+predicate+`
          AND runtime_session_fts.indexed_text MATCH ?
        ORDER BY rank ASC, runtime_session.updated_at DESC
        LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var matches []ftsMatch
	queryTokens := extractSearchTokens(inputText)
	for rows.Next() {
		var rank float64
		session, err := scanSessionRow(rows, &rank)
		if err != nil {
			return nil, err
		}
		rec := session.Record
		// Combine SQLite FTS5 BM25 rank with deterministic query-bigram overlap so
		// small corpora (e.g. N=2 where SQLite FTS5 BM25 IDF ln((2-1+0.5)/(1+0.5)) == 0)
		// still produce accurate calibrated confidence scores.
		absRank := -rank
		if absRank < 0 {
			absRank = 0
		}
		bm25Score := absRank / (absRank + 1.0)
		docText := strings.Join([]string{rec.GetTitle(), session.TopicSummary, filepath.Base(strings.TrimSpace(rec.GetWorkspaceRoot()))}, " ")
		if visibility.PersonalOnly {
			docText = rec.GetTitle()
		}
		docTokenList := extractSearchTokens(docText)
		docTokenSet := make(map[string]struct{}, len(docTokenList))
		for _, tok := range docTokenList {
			docTokenSet[tok] = struct{}{}
		}
		matchedCount := 0
		for _, tok := range queryTokens {
			if _, ok := docTokenSet[tok]; ok {
				matchedCount++
			}
		}
		if visibility.PersonalOnly && matchedCount == 0 {
			continue
		}
		tokenRecall := 0.0
		if len(queryTokens) > 0 {
			tokenRecall = float64(matchedCount) / float64(len(queryTokens))
		}
		score := tokenRecall
		if bm25Score > 0 {
			score = 0.65*tokenRecall + 0.35*bm25Score
		}
		if matchedCount >= 3 && score < 0.72 {
			score = 0.68 + 0.20*tokenRecall
		}
		normInput := strings.ToLower(strings.TrimSpace(inputText))
		normTitle := strings.ToLower(strings.TrimSpace(rec.GetTitle()))
		if normTitle != "" && (strings.Contains(normInput, normTitle) || strings.Contains(normTitle, normInput)) {
			score = 0.92
		}
		matches = append(matches, ftsMatch{Row: session, Score: score})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.SliceStable(matches, func(i, j int) bool {
		if matches[i].Score != matches[j].Score {
			return matches[i].Score > matches[j].Score
		}
		return matches[i].Row.Record.GetUpdatedAt() > matches[j].Row.Record.GetUpdatedAt()
	})
	if len(matches) > limit {
		matches = matches[:limit]
	}
	return matches, nil
}

// FindActiveSessionByWorkspace looks up an active pc_work session bound to the exact workspace root.
func (st *Store) FindActiveSessionByWorkspace(ctx context.Context, accountID, agentBinding, workspaceRoot string, visibility readerVisibilityFilter) (*sessionRow, error) {
	visibility.ContentOnly = true
	predicate, params := visibility.predicate(true)
	rows, err := st.readDB.QueryContext(ctx,
		`SELECT `+sessionSelectColumns+` FROM runtime_session
		 WHERE account_id = ? AND agent_binding = ? AND workspace_root = ? AND `+predicate+`
           AND session_kind = 'pc_work' AND deleted_at = '' AND archived_at = ''
		   AND status NOT IN ('deleting', 'deleted', 'archived')
		 ORDER BY updated_at DESC LIMIT 2`,
		append([]any{accountID, agentBinding, workspaceRoot}, params...)...,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var found []*sessionRow
	for rows.Next() {
		item, err := scanSessionRow(rows)
		if err != nil {
			return nil, err
		}
		found = append(found, item)
	}
	if len(found) == 1 {
		return found[0], nil
	}
	return nil, nil
}

// FindActiveGeneralInbox returns the active general_inbox session visible to
// filter within the 2h window. The router enforces the turn limit on write.
func (st *Store) FindActiveGeneralInbox(ctx context.Context, accountID, agentBinding string, filter readerVisibilityFilter, now time.Time) (*sessionRow, error) {
	query := `SELECT ` + sessionSelectColumns + ` FROM runtime_session
		 WHERE account_id = ? AND agent_binding = ? AND is_general_inbox = 1
		   AND session_kind = 'general_inbox' AND owner_body_kind = 'brain'`
	args := []any{accountID, agentBinding}
	if filter.PersonalOnly {
		// Pick the newest personal window first. Closing it cannot make an
		// older window current again, even if that window was edited later.
		query += ` AND ` + personalSessionPredicate + ` ORDER BY created_at DESC, rowid DESC`
		args = append(args, personalScopeKey)
	} else {
		// Management visibility does not make another publisher's personal
		// inbox the destination for an ordinary native submission.
		query += ` AND deleted_at = '' AND archived_at = '' AND status NOT IN ('deleting', 'deleted', 'archived')
			AND publisher_scope_key != ?`
		args = append(args, personalScopeKey)
		if !filter.FullAccount {
			query += ` AND publisher_scope_key = ?`
			args = append(args, filter.SubjectScopeKey)
		}
		query += ` ORDER BY updated_at DESC`
	}
	row := st.readDB.QueryRowContext(ctx, query+` LIMIT 1`, args...)
	item, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if filter.PersonalOnly && (item.DeletedAt != "" || item.Record.ArchivedAt != "" || item.Record.Status != "active") {
		return nil, nil
	}
	if now.Sub(item.LastActiveAt) > 2*time.Hour {
		return nil, nil
	}
	return item, nil
}

// FindActiveExternalChannelSession isolates external channel peers cleanly.
func (st *Store) FindActiveExternalChannelSession(ctx context.Context, accountID, agentBinding, scopeKey string) (*sessionRow, error) {
	row := st.readDB.QueryRowContext(ctx,
		`SELECT `+sessionSelectColumns+` FROM runtime_session
		 WHERE account_id = ? AND agent_binding = ? AND session_kind = 'channel_external'
		   AND publisher_scope_key = ? AND deleted_at = '' AND archived_at = ''
		   AND status NOT IN ('deleting', 'deleted', 'archived')
		 ORDER BY updated_at DESC LIMIT 1`,
		accountID, agentBinding, scopeKey,
	)
	item, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return item, err
}

const lookupSubmissionSQL = `SELECT payload_hash, resolved_work_session_ref, outcome, route_reason, session_kind,
	owner_body_kind, effective_permission_mode, outbox_id, promoted_handoff_turns, split_record
	FROM runtime_session_submission WHERE account_id = ? AND caller_subject = ? AND client_submission_id = ?`

func readSubmissionReceipt(row *sql.Row, payloadHash string) (*runtimev1.RouteAndSubmitInputResponse, error) {
	var storedHash string
	var outcome int32
	var splitRecord []byte
	resp := &runtimev1.RouteAndSubmitInputResponse{Deduplicated: true}
	err := row.Scan(&storedHash, &resp.ResolvedWorkSessionRef, &outcome, &resp.RouteReason, &resp.SessionKind,
		&resp.OwnerBodyKind, &resp.EffectivePermissionMode, &resp.OutboxId, &resp.PromotedHandoffTurns, &splitRecord)
	if err != nil {
		return nil, err
	}
	if storedHash != "" && payloadHash != "" && storedHash != payloadHash {
		return nil, errSubmissionPayloadConflict
	}
	resp.Outcome = runtimev1.RouteAndSubmitOutcome(outcome)
	if len(splitRecord) > 0 {
		resp.WorkSessionRecord = &runtimev1.WorkSessionRecord{}
		if err := json.Unmarshal(splitRecord, resp.WorkSessionRecord); err != nil {
			return nil, err
		}
	}
	return resp, nil
}

func (st *Store) LookupSubmission(ctx context.Context, accountID, callerSubject, requestID, payloadHash string) (*runtimev1.RouteAndSubmitInputResponse, error) {
	if strings.TrimSpace(requestID) == "" {
		return nil, nil
	}
	row := st.readDB.QueryRowContext(ctx, lookupSubmissionSQL, accountID, callerSubject, requestID)
	resp, err := readSubmissionReceipt(row, payloadHash)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if resp.WorkSessionRecord == nil {
		if sess, err := st.GetSession(ctx, accountID, resp.ResolvedWorkSessionRef); err == nil && sess != nil {
			resp.WorkSessionRecord = sess.Record
		}
	}
	return resp, nil
}

type routedCommitInput struct {
	AccountID                string
	CallerSubject            string
	ClientSubmissionID       string
	SubmissionPayloadHash    string
	Session                  *sessionRow
	ExistingSessionUpdate    bool
	ExplicitPermissionChange bool
	CloseSourceInboxRef      string
	MoveSourceEventSession   string
	MoveSourceEventSeq       int64
	Outcome                  runtimev1.RouteAndSubmitOutcome
	RouteReason              string
	OutboxEnvelope           *runtimev1.BodyOutboxEnvelope
	OutboxPayloadHash        string
	LookupRecipient          func(context.Context, string, string) (InstalledPCWorkReceiver, error)
	WorkArtifactIDs          []string
	EffectivePermissionMode  string
	InterruptedTurn          *runtimev1.BrainSessionEventEnvelope
	BrainEvent               *runtimev1.BrainSessionEventEnvelope
	PromotedTurns            int32
	Now                      time.Time
}

func (st *Store) CommitRoutedSubmission(ctx context.Context, in routedCommitInput) (*runtimev1.RouteAndSubmitInputResponse, bool, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = tx.Rollback() }()

	// Atomic idempotency check inside the BEGIN IMMEDIATE transaction, scoped by
	// (account_id, caller_subject, client_submission_id) with payload_hash conflict detection.
	if in.ClientSubmissionID != "" {
		row := tx.QueryRowContext(ctx, lookupSubmissionSQL, in.AccountID, in.CallerSubject, in.ClientSubmissionID)
		receipt, err := readSubmissionReceipt(row, in.SubmissionPayloadHash)
		if err == nil {
			return receipt, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, false, err
		}
	}

	if in.MoveSourceEventSession != "" {
		var live int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM runtime_session WHERE account_id=? AND work_session_ref=?
			AND deleted_at='' AND status NOT IN ('deleting','deleted')`, in.AccountID, in.MoveSourceEventSession).Scan(&live)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, errSessionNotFound
		}
		if err != nil {
			return nil, false, err
		}
	}

	rec := in.Session.Record
	nowStr := formatRFC3339(in.Now)

	var (
		liveStatus         string
		liveDeletedAt      string
		liveHeadSeq        int64
		liveInboxCount     int
		liveProjSeq        int64
		liveProjEpoch      int64
		liveReceiptJSON    string
		liveCreatedAt      string
		livePermissionMode string
	)
	existsErr := tx.QueryRowContext(ctx, `
		SELECT status, deleted_at, head_seq, inbox_turn_count, projection_seq, projection_lease_epoch, latest_receipt_json, created_at, permission_mode
		FROM runtime_session
		WHERE account_id = ? AND work_session_ref = ?`,
		in.AccountID, rec.WorkSessionRef,
	).Scan(&liveStatus, &liveDeletedAt, &liveHeadSeq, &liveInboxCount, &liveProjSeq, &liveProjEpoch, &liveReceiptJSON, &liveCreatedAt, &livePermissionMode)
	requireHomeDefault := false
	if errors.Is(existsErr, sql.ErrNoRows) && in.Session.HandoffRecipientSubject != "" {
		var selected string
		err := tx.QueryRowContext(ctx, "SELECT subject FROM pc_work_handoff_selection WHERE account_id=?", in.AccountID).Scan(&selected)
		requireHomeDefault = errors.Is(err, sql.ErrNoRows)
		if err != nil && !requireHomeDefault {
			return nil, false, err
		}
		if in.LookupRecipient == nil || !requireHomeDefault && selected != in.Session.HandoffRecipientSubject {
			return nil, false, errSessionConflict
		}
	}
	if existsErr == nil {
		if liveDeletedAt != "" || liveStatus == "deleting" || liveStatus == "deleted" {
			return nil, false, errSessionNotFound
		}
		if isPersonalInbox(rec) && liveStatus != rec.Status {
			return nil, false, errSessionConflict
		}
		if in.ExistingSessionUpdate && isPersonalSession(in.Session) && rec.SessionKind == "pc_work" {
			rec.ArchivedAt = ""
			if rec.Status == "archived" {
				rec.Status = "active"
			}
		}
		rec.HeadSeq = liveHeadSeq
		rec.ProjectionSeq = liveProjSeq
		in.Session.ProjectionLeaseEpoch = liveProjEpoch
		if in.ExistingSessionUpdate && !in.ExplicitPermissionChange && livePermissionMode != "" {
			if in.OutboxEnvelope != nil && rec.PermissionMode != livePermissionMode {
				return nil, false, errSessionConflict
			}
			rec.PermissionMode = livePermissionMode
		}
		if liveReceiptJSON != "" {
			rec.LatestReceiptJson = liveReceiptJSON
		}
		if liveCreatedAt != "" {
			rec.CreatedAt = liveCreatedAt
		}
		if rec.IsGeneralInbox {
			in.Session.InboxTurnCount = liveInboxCount + 1
		}
	} else if errors.Is(existsErr, sql.ErrNoRows) {
		if in.ExistingSessionUpdate {
			return nil, false, errSessionNotFound
		}
	} else {
		return nil, false, existsErr
	}

	if in.LookupRecipient != nil {
		// Registration can change independently of the saved preference
		// while this submission waits for the SQLite writer.
		receiver, err := in.LookupRecipient(ctx, in.AccountID, in.Session.HandoffRecipientSubject)
		if err != nil && !errors.Is(err, ErrNamedRecipientUnavailable) {
			return nil, false, fmt.Errorf("%w: %w", errReceiverLookup, err)
		}
		if err != nil || receiver.Projection.GetAppId() != in.Session.HandoffRecipientAppID || requireHomeDefault && !receiver.Projection.GetIncludedWithHome() {
			return nil, false, errSessionConflict
		}
	}

	if rec.CreatedAt == "" {
		rec.CreatedAt = nowStr
	}
	rec.UpdatedAt = nowStr
	// A superseded inbox turn and the new question commit together, preserving
	// the prior terminal event before the next user event on recovery.
	for _, event := range []*runtimev1.BrainSessionEventEnvelope{in.InterruptedTurn, in.BrainEvent} {
		if event == nil {
			continue
		}
		rec.HeadSeq++
		event.Seq = rec.HeadSeq
		event.WorkSessionRef = rec.WorkSessionRef
		if event.CreatedAt == "" {
			event.CreatedAt = nowStr
		}
		if event.EventId == "" {
			event.EventId = newID("ev")
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_brain_event(work_session_ref, seq, event_id, event_type, payload_json, moved_to_work_session_ref, created_at)
			VALUES (?, ?, ?, ?, ?, '', ?)`,
			event.WorkSessionRef, event.Seq, event.EventId,
			event.EventType, event.PayloadJson, event.CreatedAt,
		); err != nil {
			return nil, false, err
		}
	}

	isPrimary := 0
	if rec.IsPrimaryCompanion {
		isPrimary = 1
	}
	isInbox := 0
	if rec.IsGeneralInbox {
		isInbox = 1
	}
	purgePending := 0
	if rec.BodyPurgePending {
		purgePending = 1
	}
	contentRestricted := 0
	if in.Session.ContentRestricted {
		contentRestricted = 1
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO runtime_session(
			work_session_ref, account_id, agent_binding, session_kind, owner_body_kind,
			device_id, publisher_scope_key, parent_session_ref, forked_from_session_ref,
			forked_at_seq, is_primary_companion, is_general_inbox, title, status,
			trust_tier, workspace_root, permission_mode, latest_receipt_json,
			topic_summary, projection_seq, projection_lease_epoch, head_seq, inbox_turn_count, last_active_at,
			created_at, updated_at, archived_at, body_purge_pending, deleted_at,
			handoff_sender_subject, handoff_recipient_subject, handoff_recipient_app_id, content_restricted
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
		ON CONFLICT(work_session_ref) DO UPDATE SET
			device_id = CASE WHEN excluded.device_id != '' THEN excluded.device_id ELSE runtime_session.device_id END,
			archived_at = excluded.archived_at,
			status = excluded.status,
			permission_mode = excluded.permission_mode,
			head_seq = excluded.head_seq,
			inbox_turn_count = excluded.inbox_turn_count,
			last_active_at = excluded.last_active_at,
			updated_at = excluded.updated_at`,
		rec.WorkSessionRef, in.AccountID, rec.AgentBinding, rec.SessionKind, rec.OwnerBodyKind,
		rec.DeviceId, rec.PublisherScopeKey, rec.ParentSessionRef, rec.ForkedFromSessionRef,
		rec.ForkedAtSeq, isPrimary, isInbox, rec.Title, rec.Status,
		rec.TrustTier, rec.WorkspaceRoot, rec.PermissionMode, rec.LatestReceiptJson,
		in.Session.TopicSummary, rec.ProjectionSeq, in.Session.ProjectionLeaseEpoch, rec.HeadSeq, in.Session.InboxTurnCount, nowStr,
		rec.CreatedAt, rec.UpdatedAt, rec.ArchivedAt, purgePending,
		in.Session.HandoffSenderSubject, in.Session.HandoffRecipientSubject, in.Session.HandoffRecipientAppID, contentRestricted,
	); err != nil {
		return nil, false, err
	}
	if err := upsertSessionFTSTx(ctx, tx, in.Session); err != nil {
		return nil, false, err
	}

	if strings.TrimSpace(in.CloseSourceInboxRef) != "" {
		res, err := tx.ExecContext(ctx, `
			UPDATE runtime_session
			SET status = 'promoted', archived_at = ?, updated_at = ?
			WHERE account_id = ? AND work_session_ref = ? AND is_general_inbox = 1 AND status = 'active' AND deleted_at = ''`,
			nowStr, nowStr, in.AccountID, strings.TrimSpace(in.CloseSourceInboxRef),
		)
		if err != nil {
			return nil, false, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, false, errSessionConflict
		}
	}

	if strings.TrimSpace(in.MoveSourceEventSession) != "" && in.MoveSourceEventSeq > 0 {
		moved, err := tx.ExecContext(ctx, `
			UPDATE runtime_brain_event
			SET moved_to_work_session_ref = ?
			WHERE work_session_ref = ? AND seq = ? AND moved_to_work_session_ref = ''`,
			rec.WorkSessionRef, strings.TrimSpace(in.MoveSourceEventSession), in.MoveSourceEventSeq,
		)
		if err != nil {
			return nil, false, err
		}
		if count, _ := moved.RowsAffected(); count != 1 {
			return nil, false, errSessionConflict
		}
	}

	outboxID := ""
	if in.OutboxEnvelope != nil {
		outboxID = in.OutboxEnvelope.OutboxId
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_body_outbox(
				outbox_id, account_id, device_id, capability_namespace, work_session_ref,
				agent_binding, command_kind, payload_json, payload_hash, state, created_at,
				recipient_subject, recipient_app_id, recipient_required
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
			in.OutboxEnvelope.OutboxId, in.AccountID, in.OutboxEnvelope.DeviceId,
			in.OutboxEnvelope.CapabilityNamespace, in.OutboxEnvelope.WorkSessionRef,
			in.OutboxEnvelope.AgentBinding, int32(in.OutboxEnvelope.CommandKind),
			in.OutboxEnvelope.PayloadJson, in.OutboxPayloadHash, in.OutboxEnvelope.CreatedAt,
			in.Session.HandoffRecipientSubject, in.Session.HandoffRecipientAppID, in.LookupRecipient != nil,
		); err != nil {
			return nil, false, err
		}
		if err := bindWorkAttachments(ctx, tx, in.AccountID, in.CallerSubject, rec.WorkSessionRef, outboxID, in.WorkArtifactIDs); err != nil {
			return nil, false, err
		}
	}

	effective := firstNonEmpty(in.EffectivePermissionMode, rec.PermissionMode)
	if in.ClientSubmissionID != "" {
		var splitRecord []byte
		if in.RouteReason == "split_or_redirect" {
			splitRecord, err = json.Marshal(rec)
			if err != nil {
				return nil, false, err
			}
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_session_submission(
				account_id, caller_subject, client_submission_id, payload_hash, resolved_work_session_ref, outcome,
				route_reason, session_kind, owner_body_kind, effective_permission_mode,
				outbox_id, promoted_handoff_turns, created_at, split_record
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			in.AccountID, in.CallerSubject, in.ClientSubmissionID, in.SubmissionPayloadHash, rec.WorkSessionRef, int32(in.Outcome),
			in.RouteReason, rec.SessionKind, rec.OwnerBodyKind, effective,
			outboxID, in.PromotedTurns, nowStr, splitRecord,
		); err != nil {
			return nil, false, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return &runtimev1.RouteAndSubmitInputResponse{
		Outcome:                 in.Outcome,
		ResolvedWorkSessionRef:  rec.WorkSessionRef,
		RouteReason:             in.RouteReason,
		SessionKind:             rec.SessionKind,
		OwnerBodyKind:           rec.OwnerBodyKind,
		EffectivePermissionMode: effective,
		OutboxId:                outboxID,
		Deduplicated:            false,
		PromotedHandoffTurns:    in.PromotedTurns,
		WorkSessionRecord:       rec,
	}, false, nil
}

// Select before bounding the handoff. An explicitly chosen turn can be anywhere
// in a long inbox, and intermediate deltas are never part of the brief.
func (st *Store) handoffMessages(ctx context.Context, ref string, head int64, turns []string) ([]*runtimev1.BrainSessionEventEnvelope, error) {
	const messages = `SELECT work_session_ref, seq, event_id, event_type, payload_json, created_at, moved_to_work_session_ref
		FROM runtime_brain_event
		WHERE work_session_ref = ? AND seq <= ? AND moved_to_work_session_ref = ''
		  AND event_type IN ('user_message','assistant_message')`
	if len(turns) == 0 {
		return scanBrainEvents(st.readDB.QueryContext(ctx, `SELECT * FROM (`+messages+`
			ORDER BY seq DESC LIMIT ?) ORDER BY seq`, ref, head, 2*maxHandoffHistoryTurns))
	}
	selected, err := json.Marshal(turns)
	if err != nil {
		return nil, err
	}
	return scanBrainEvents(st.readDB.QueryContext(ctx, messages+`
		AND (CASE event_type WHEN 'user_message' THEN event_id ELSE json_extract(payload_json, '$.turnRef') END)
			IN (SELECT value FROM json_each(?))
		ORDER BY seq`, ref, head, string(selected)))
}

func (st *Store) ListBrainEvents(ctx context.Context, workSessionRef string, afterSeq int64, maxSeq int64, limit int) ([]*runtimev1.BrainSessionEventEnvelope, error) {
	if limit <= 0 {
		limit = 200
	}
	var (
		rows *sql.Rows
		err  error
	)
	if maxSeq > 0 {
		rows, err = st.readDB.QueryContext(ctx, `
			SELECT work_session_ref, seq, event_id, event_type, payload_json, created_at, moved_to_work_session_ref
			FROM runtime_brain_event
			WHERE work_session_ref = ? AND seq > ? AND seq <= ? AND moved_to_work_session_ref = ''
			ORDER BY seq ASC LIMIT ?`,
			workSessionRef, afterSeq, maxSeq, limit,
		)
	} else {
		rows, err = st.readDB.QueryContext(ctx, `
			SELECT work_session_ref, seq, event_id, event_type, payload_json, created_at, moved_to_work_session_ref
			FROM runtime_brain_event
			WHERE work_session_ref = ? AND seq > ?
			ORDER BY seq ASC LIMIT ?`,
			workSessionRef, afterSeq, limit,
		)
	}
	return scanBrainEvents(rows, err)
}

// Bound the read to the head already observed by the snapshot or executing
// turn. Newer events belong to the subscription that resumes at that cursor.
func (st *Store) listRecentBrainEvents(ctx context.Context, ref string, head int64, limit int) ([]*runtimev1.BrainSessionEventEnvelope, error) {
	return scanBrainEvents(st.readDB.QueryContext(ctx, `SELECT * FROM (
		SELECT work_session_ref, seq, event_id, event_type, payload_json, created_at, moved_to_work_session_ref
		FROM runtime_brain_event WHERE work_session_ref = ? AND seq <= ? ORDER BY seq DESC LIMIT ?
	) ORDER BY seq ASC`, ref, head, limit))
}

func scanBrainEvents(rows *sql.Rows, err error) ([]*runtimev1.BrainSessionEventEnvelope, error) {
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []*runtimev1.BrainSessionEventEnvelope
	for rows.Next() {
		ev := &runtimev1.BrainSessionEventEnvelope{}
		if err := rows.Scan(
			&ev.WorkSessionRef, &ev.Seq, &ev.EventId, &ev.EventType,
			&ev.PayloadJson, &ev.CreatedAt, &ev.MovedToWorkSessionRef,
		); err != nil {
			return nil, err
		}
		out = append(out, ev)
	}
	return out, rows.Err()
}

// A detached Brain turn cannot survive a host restart. Resolve only an
// unanswered head before accepting traffic, without replaying the question.
func (st *Store) recoverInterruptedInboxTurns(ctx context.Context, now time.Time) error {
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT s.account_id, s.work_session_ref, e.event_id, json_extract(e.payload_json, '$.requestId')
		FROM runtime_session s
		JOIN runtime_brain_event e ON e.work_session_ref = s.work_session_ref AND e.seq = s.head_seq
		WHERE s.publisher_scope_key = ? AND s.session_kind = 'general_inbox' AND s.owner_body_kind = 'brain'
		  AND s.trust_tier = 'trusted' AND s.content_restricted = 0 AND s.deleted_at = ''
		  AND s.status NOT IN ('deleting', 'deleted') AND e.event_type = 'user_message'
		  AND e.moved_to_work_session_ref = '' AND json_extract(e.payload_json, '$.requestId') != ''`, personalScopeKey)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var accountID, ref, turnRef, requestID string
		if err := rows.Scan(&accountID, &ref, &turnRef, &requestID); err != nil {
			return err
		}
		payload, _ := jsonMarshalNoEscape(map[string]string{
			"requestId": requestID, "turnRef": turnRef, "reasonCode": runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED.String(),
		})
		if _, err := st.appendBrainEvent(ctx, accountID, ref, "turn_error", payload, now, false); err != nil {
			return err
		}
	}
	return rows.Err()
}

func (st *Store) AppendBrainEvent(ctx context.Context, accountID, workSessionRef, eventType, payloadJSON string, now time.Time) (*runtimev1.BrainSessionEventEnvelope, error) {
	return st.appendBrainEvent(ctx, accountID, workSessionRef, eventType, payloadJSON, now, true)
}

func (st *Store) appendBrainEvent(ctx context.Context, accountID, workSessionRef, eventType, payloadJSON string, now time.Time, activity bool) (*runtimev1.BrainSessionEventEnvelope, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var headSeq int64
	err = tx.QueryRowContext(ctx, `SELECT head_seq FROM runtime_session WHERE account_id = ? AND work_session_ref = ? AND deleted_at = '' AND status NOT IN ('deleting', 'deleted')`, accountID, workSessionRef).Scan(&headSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errSessionNotFound
	}
	if err != nil {
		return nil, err
	}
	nextSeq := headSeq + 1
	nowStr := formatRFC3339(now)
	ev := &runtimev1.BrainSessionEventEnvelope{
		WorkSessionRef: workSessionRef,
		Seq:            nextSeq,
		EventId:        newID("ev"),
		EventType:      eventType,
		PayloadJson:    payloadJSON,
		CreatedAt:      nowStr,
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO runtime_brain_event(work_session_ref, seq, event_id, event_type, payload_json, moved_to_work_session_ref, created_at)
		VALUES (?, ?, ?, ?, ?, '', ?)`,
		ev.WorkSessionRef, ev.Seq, ev.EventId, ev.EventType, ev.PayloadJson, ev.CreatedAt,
	); err != nil {
		return nil, err
	}
	// Crash recovery records an interruption without extending the Q&A window.
	if _, err := tx.ExecContext(ctx, `UPDATE runtime_session SET head_seq = ?, updated_at = ?,
		last_active_at = CASE WHEN ? THEN ? ELSE last_active_at END
		WHERE work_session_ref = ? AND deleted_at = '' AND status NOT IN ('deleting', 'deleted')`, nextSeq, nowStr, activity, nowStr, workSessionRef); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ev, nil
}

func (st *Store) MarkBrainEventMovedTo(ctx context.Context, workSessionRef string, seq int64, targetRef string) error {
	_, err := st.writeDB.ExecContext(ctx, `
		UPDATE runtime_brain_event SET moved_to_work_session_ref = ?
		WHERE work_session_ref = ? AND seq = ?`,
		targetRef, workSessionRef, seq,
	)
	return err
}

func (st *Store) UpdateSessionFields(ctx context.Context, accountID string, req *runtimev1.UpdateSessionRequest, now time.Time) (*sessionRow, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `SELECT `+sessionSelectColumns+` FROM runtime_session WHERE account_id = ? AND work_session_ref = ? AND deleted_at = '' AND status NOT IN ('deleting', 'deleted')`, accountID, req.GetWorkSessionRef())
	existing, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errSessionNotFound
	}
	if err != nil {
		return nil, err
	}
	nowStr := formatRFC3339(now)
	if req.Title != nil {
		existing.Record.Title = strings.TrimSpace(req.GetTitle())
	}
	if req.Status != nil {
		existing.Record.Status = strings.TrimSpace(req.GetStatus())
	}
	if req.PermissionMode != nil {
		existing.Record.PermissionMode = strings.TrimSpace(req.GetPermissionMode())
	}
	if req.WorkspaceRoot != nil {
		existing.Record.WorkspaceRoot = strings.TrimSpace(req.GetWorkspaceRoot())
	}
	if req.Archived != nil {
		if req.GetArchived() {
			existing.Record.ArchivedAt = nowStr
			existing.Record.Status = "archived"
		} else {
			existing.Record.ArchivedAt = ""
			if existing.Record.Status == "archived" {
				existing.Record.Status = "active"
			}
		}
	}
	existing.Record.UpdatedAt = nowStr
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_session SET title = ?, status = ?, permission_mode = ?, workspace_root = ?, archived_at = ?, updated_at = ?
		WHERE work_session_ref = ?`,
		existing.Record.Title, existing.Record.Status, existing.Record.PermissionMode,
		existing.Record.WorkspaceRoot, existing.Record.ArchivedAt, nowStr, existing.Record.WorkSessionRef,
	); err != nil {
		return nil, err
	}
	if err := upsertSessionFTSTx(ctx, tx, existing); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return existing, nil
}

// MarkSessionDeleting establishes the irreversible sessions.db deletion fence
// BEFORE Cognition memory neutralization/forgetting runs, preventing concurrent
// projections, milestones, or Body NEW_INTENTs from resurrecting it.
func (st *Store) MarkSessionDeleting(ctx context.Context, accountID, workSessionRef string, now time.Time) (*sessionRow, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `SELECT `+sessionSelectColumns+` FROM runtime_session WHERE account_id = ? AND work_session_ref = ? AND deleted_at = ''`, accountID, workSessionRef)
	existing, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errSessionNotFound
	}
	if err != nil {
		return nil, err
	}
	nowStr := formatRFC3339(now)
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_session
		SET status = 'deleting', updated_at = ?
		WHERE account_id = ? AND work_session_ref = ? AND deleted_at = ''`,
		nowStr, accountID, workSessionRef,
	); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_fts WHERE work_session_ref = ?`, workSessionRef); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_pending_attention WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_body_outbox
		SET state = 'cancelled', result_state = 'session_deleted', acked_at = ?
		WHERE account_id = ? AND work_session_ref = ? AND state = 'pending' AND command_kind = ?`,
		nowStr, accountID, workSessionRef, int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT),
	); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	existing.Record.Status = "deleting"
	existing.Record.UpdatedAt = nowStr
	return existing, nil
}

func (st *Store) MarkSessionDeletedAndEnqueuePurge(ctx context.Context, accountID, workSessionRef string, now time.Time) (*sessionRow, *runtimev1.BodyOutboxEnvelope, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `SELECT `+sessionSelectColumns+` FROM runtime_session WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef)
	existing, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, errSessionNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	if existing.DeletedAt != "" {
		return existing, nil, nil
	}
	nowStr := formatRFC3339(now)
	needsBodyPurge := existing.Record.OwnerBodyKind != "" && existing.Record.OwnerBodyKind != "brain"
	purgePending := 0
	if needsBodyPurge {
		purgePending = 1
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_session
		SET status = 'deleted', deleted_at = ?, updated_at = ?, body_purge_pending = ?
		WHERE account_id = ? AND work_session_ref = ?`,
		nowStr, nowStr, purgePending, accountID, workSessionRef,
	); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_fts WHERE work_session_ref = ?`, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_pending_attention WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_milestone WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_body_continuity_ledger WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_body_issued_tool_call WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM runtime_body_memory_read WHERE account_id=? AND work_session_ref=?", accountID, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_body_step_journal WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_body_outbox
		SET state = 'cancelled', result_state = 'session_deleted', acked_at = ?
		WHERE account_id = ? AND work_session_ref = ? AND state = 'pending' AND command_kind = ?`,
		nowStr, accountID, workSessionRef, int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT),
	); err != nil {
		return nil, nil, err
	}

	var purgeEnv *runtimev1.BodyOutboxEnvelope
	if needsBodyPurge {
		deviceID := existing.Record.DeviceId
		if deviceID == "" {
			deviceID = "local-default"
		}
		purgeEnv = &runtimev1.BodyOutboxEnvelope{
			OutboxId:            newID("outbox"),
			DeviceId:            deviceID,
			CapabilityNamespace: existing.Record.OwnerBodyKind,
			WorkSessionRef:      workSessionRef,
			CommandKind:         runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_SESSION,
			PayloadJson:         fmt.Sprintf(`{"workSessionRef":%q,"reason":"session_deleted"}`, workSessionRef),
			CreatedAt:           nowStr,
			AgentBinding:        existing.Record.AgentBinding,
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_body_outbox(
				outbox_id, account_id, device_id, capability_namespace, work_session_ref,
				agent_binding, command_kind, payload_json, payload_hash, state, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 'pending', ?)`,
			purgeEnv.OutboxId, accountID, purgeEnv.DeviceId, purgeEnv.CapabilityNamespace,
			purgeEnv.WorkSessionRef, purgeEnv.AgentBinding, int32(purgeEnv.CommandKind),
			purgeEnv.PayloadJson, nowStr,
		); err != nil {
			return nil, nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	existing.Record.Status = "deleted"
	existing.Record.BodyPurgePending = needsBodyPurge
	existing.DeletedAt = nowStr
	return existing, purgeEnv, nil
}

type purgedSessionMeta struct {
	WorkSessionRef    string
	SessionKind       string
	PublisherScopeKey string
}

// PurgeAgentSessions cascades TerminateAgent into sessions.db:
// marks all sessions for the agent deleted, neutralizes
// pending NEW_INTENTs, and enqueues PURGE_AGENT tombstones for affected Body carriers.
func (st *Store) PurgeAgentSessions(ctx context.Context, accountID, agentBinding string, now time.Time) ([]purgedSessionMeta, []*runtimev1.BodyOutboxEnvelope, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	nowStr := formatRFC3339(now)
	rows, err := tx.QueryContext(ctx, `
		SELECT work_session_ref, session_kind, publisher_scope_key, owner_body_kind, device_id
		FROM runtime_session
		WHERE account_id = ? AND agent_binding = ? AND deleted_at = ''`,
		accountID, agentBinding,
	)
	if err != nil {
		return nil, nil, err
	}
	type targetCarrier struct{ deviceID, ns string }
	carriers := make(map[targetCarrier]struct{})
	var deletedMetas []purgedSessionMeta
	for rows.Next() {
		var ref, kind, scopeKey, ns, dev string
		if err := rows.Scan(&ref, &kind, &scopeKey, &ns, &dev); err != nil {
			_ = rows.Close()
			return nil, nil, err
		}
		deletedMetas = append(deletedMetas, purgedSessionMeta{
			WorkSessionRef:    ref,
			SessionKind:       kind,
			PublisherScopeKey: scopeKey,
		})
		if ns != "" && ns != "brain" {
			if dev == "" {
				dev = "local-default"
			}
			carriers[targetCarrier{deviceID: dev, ns: ns}] = struct{}{}
		}
	}
	if err := rows.Close(); err != nil {
		return nil, nil, err
	}
	// Always target PC Body namespace so any PC body carrier purges cached agent state even if sessions were already cleared.
	carriers[targetCarrier{deviceID: "local-default", ns: DefaultPCNamespace}] = struct{}{}

	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_session
		SET status = 'deleted', deleted_at = ?, updated_at = ?, body_purge_pending = CASE WHEN owner_body_kind != '' AND owner_body_kind != 'brain' THEN 1 ELSE 0 END
		WHERE account_id = ? AND agent_binding = ? AND deleted_at = ''`,
		nowStr, nowStr, accountID, agentBinding,
	); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_fts WHERE account_id = ? AND agent_binding = ?`, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_pending_attention WHERE account_id = ? AND agent_binding = ?`, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_milestone WHERE account_id = ? AND agent_binding = ?`, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_body_continuity_ledger WHERE account_id = ? AND agent_binding = ?`, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_body_issued_tool_call WHERE account_id = ? AND work_session_ref IN (SELECT work_session_ref FROM runtime_session WHERE account_id = ? AND agent_binding = ?)`, accountID, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM runtime_body_memory_read WHERE account_id=? AND work_session_ref IN (SELECT work_session_ref FROM runtime_session WHERE account_id=? AND agent_binding=?)", accountID, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_body_step_journal WHERE account_id = ? AND work_session_ref IN (SELECT work_session_ref FROM runtime_session WHERE account_id = ? AND agent_binding = ?)`, accountID, accountID, agentBinding); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_body_outbox
		SET state = 'cancelled', result_state = 'agent_terminated', acked_at = ?
		WHERE account_id = ? AND agent_binding = ? AND state = 'pending' AND command_kind = ?`,
		nowStr, accountID, agentBinding, int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT),
	); err != nil {
		return nil, nil, err
	}

	var purgeEnvs []*runtimev1.BodyOutboxEnvelope
	for target := range carriers {
		env := &runtimev1.BodyOutboxEnvelope{
			OutboxId:            newID("outbox"),
			DeviceId:            target.deviceID,
			CapabilityNamespace: target.ns,
			WorkSessionRef:      "",
			AgentBinding:        agentBinding,
			CommandKind:         runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_AGENT,
			PayloadJson:         fmt.Sprintf(`{"agentBinding":%q,"reason":"agent_terminated"}`, agentBinding),
			CreatedAt:           nowStr,
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_body_outbox(
				outbox_id, account_id, device_id, capability_namespace, work_session_ref,
				agent_binding, command_kind, payload_json, payload_hash, state, created_at
			) VALUES (?, ?, ?, ?, '', ?, ?, ?, '', 'pending', ?)`,
			env.OutboxId, accountID, env.DeviceId, env.CapabilityNamespace,
			env.AgentBinding, int32(env.CommandKind), env.PayloadJson, nowStr,
		); err != nil {
			return nil, nil, err
		}
		purgeEnvs = append(purgeEnvs, env)
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return deletedMetas, purgeEnvs, nil
}

// RegisterLease persists carrier registration and increments monotonic lease_epoch.
func (st *Store) RegisterLease(ctx context.Context, lease *carrierLease) (int64, []*runtimev1.BodyOutboxEnvelope, []outboxIntentItem, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return 0, nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if strings.HasPrefix(lease.CapabilityNamespace, "app.") {
		var other int
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM runtime_body_carrier_lease
			WHERE account_id=? AND capability_namespace=? AND carrier_subject<>?)`, lease.AccountID, lease.CapabilityNamespace, lease.CarrierSubject).Scan(&other)
		if err != nil {
			return 0, nil, nil, err
		}
		if other != 0 {
			return 0, nil, nil, errLeaseConflict
		}
	}
	// Fork C single-active-subject fence across the ENTIRE (account_id, capability_namespace):
	// a competing RegisteredAppSubject CANNOT bypass exclusivity by inventing a new device_id!
	conflictRows, err := tx.QueryContext(ctx, `
		SELECT device_id, carrier_subject, last_heartbeat_at
		FROM runtime_body_carrier_lease
		WHERE account_id = ? AND capability_namespace = ? AND active = 1 AND (carrier_subject != ? OR device_id != ?)`,
		lease.AccountID, lease.CapabilityNamespace, lease.CarrierSubject, lease.DeviceID,
	)
	if err != nil {
		return 0, nil, nil, err
	}
	for conflictRows.Next() {
		var otherDev, otherSub, otherHB string
		if scanErr := conflictRows.Scan(&otherDev, &otherSub, &otherHB); scanErr != nil {
			_ = conflictRows.Close()
			return 0, nil, nil, scanErr
		}
		otherKey := leaseMapKey(lease.AccountID, otherDev, lease.CapabilityNamespace)
		lastHB := st.effectiveHeartbeat(otherKey, otherHB)
		if lease.LastHeartbeatAt.Sub(lastHB) <= LeaseTTL*2 {
			_ = conflictRows.Close()
			return 0, nil, nil, errLeaseConflict
		}
	}
	if err := conflictRows.Close(); err != nil {
		return 0, nil, nil, err
	}
	// Mark any expired leases from other subjects inactive before taking ownership.
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_body_carrier_lease
		SET active = 0
		WHERE account_id = ? AND capability_namespace = ? AND (carrier_subject != ? OR device_id != ?) AND active = 1`,
		lease.AccountID, lease.CapabilityNamespace, lease.CarrierSubject, lease.DeviceID,
	); err != nil {
		return 0, nil, nil, err
	}

	var prevEpoch int64
	err = tx.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(lease_epoch), 0)
		FROM runtime_body_carrier_lease
		WHERE account_id = ? AND capability_namespace = ?`,
		lease.AccountID, lease.CapabilityNamespace,
	).Scan(&prevEpoch)
	if err != nil {
		return 0, nil, nil, err
	}
	key := leaseMapKey(lease.AccountID, lease.DeviceID, lease.CapabilityNamespace)
	nextEpoch := prevEpoch + 1
	nowStr := formatRFC3339(lease.LastHeartbeatAt)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO runtime_body_carrier_lease(
			account_id, device_id, capability_namespace, lease_epoch,
			carrier_app_id, carrier_subject, instance_id, capabilities_json,
			last_heartbeat_at, active
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
		ON CONFLICT(account_id, device_id, capability_namespace) DO UPDATE SET
			lease_epoch = excluded.lease_epoch,
			carrier_app_id = excluded.carrier_app_id,
			carrier_subject = excluded.carrier_subject,
			instance_id = excluded.instance_id,
			capabilities_json = excluded.capabilities_json,
			last_heartbeat_at = excluded.last_heartbeat_at,
			active = 1`,
		lease.AccountID, lease.DeviceID, lease.CapabilityNamespace, nextEpoch,
		lease.CarrierAppID, lease.CarrierSubject, lease.InstanceID, lease.CapabilitiesJSON, nowStr,
	); err != nil {
		return 0, nil, nil, err
	}
	if err := tx.Commit(); err != nil {
		return 0, nil, nil, err
	}
	st.hbMu.Lock()
	st.liveHeartbeats[key] = lease.LastHeartbeatAt
	st.hbMu.Unlock()

	tombstones, intents, err := st.ListPendingOutboxWithMeta(ctx, lease.AccountID, lease.DeviceID, lease.CapabilityNamespace)
	return nextEpoch, tombstones, intents, err
}

func (st *Store) effectiveHeartbeat(key, storedRaw string) time.Time {
	stored := parseRFC3339(storedRaw)
	st.hbMu.RLock()
	mem, ok := st.liveHeartbeats[key]
	st.hbMu.RUnlock()
	if ok && mem.After(stored) {
		return mem
	}
	return stored
}

func verifyActiveLeaseTx(
	ctx context.Context,
	q interface {
		QueryRowContext(context.Context, string, ...any) *sql.Row
	},
	st *Store,
	accountID, deviceID, ns, carrierSubject string,
	epoch int64,
	now time.Time,
) (bool, error) {
	var (
		storedSubject string
		storedEpoch   int64
		active        int
		heartbeatRaw  string
	)
	err := q.QueryRowContext(ctx, `
		SELECT carrier_subject, lease_epoch, active, last_heartbeat_at
		FROM runtime_body_carrier_lease
		WHERE account_id = ? AND device_id = ? AND capability_namespace = ?`,
		accountID, deviceID, ns,
	).Scan(&storedSubject, &storedEpoch, &active, &heartbeatRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if active == 0 || storedSubject != carrierSubject || storedEpoch != epoch {
		return false, nil
	}
	key := leaseMapKey(accountID, deviceID, ns)
	if now.Sub(st.effectiveHeartbeat(key, heartbeatRaw)) > LeaseTTL*2 {
		return false, nil
	}
	return true, nil
}

// HeartbeatLease verifies active, non-expired carrier ownership via readDB and
// updates liveness purely in memory (zero SQLite disk writes under WAL+FULL).
func (st *Store) HeartbeatLease(ctx context.Context, accountID, deviceID, ns, carrierSubject string, epoch int64, now time.Time) (bool, error) {
	var (
		storedSubject string
		storedEpoch   int64
		active        int
		heartbeatRaw  string
	)
	err := st.readDB.QueryRowContext(ctx, `
		SELECT carrier_subject, lease_epoch, active, last_heartbeat_at
		FROM runtime_body_carrier_lease
		WHERE account_id = ? AND device_id = ? AND capability_namespace = ?`,
		accountID, deviceID, ns,
	).Scan(&storedSubject, &storedEpoch, &active, &heartbeatRaw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if active == 0 || storedSubject != carrierSubject || storedEpoch != epoch {
		return false, nil
	}
	key := leaseMapKey(accountID, deviceID, ns)
	st.hbMu.Lock()
	defer st.hbMu.Unlock()
	storedHB := parseRFC3339(heartbeatRaw)
	effective := storedHB
	if mem, ok := st.liveHeartbeats[key]; ok && mem.After(effective) {
		effective = mem
	}
	if now.Sub(effective) > LeaseTTL*2 {
		return false, nil
	}
	st.liveHeartbeats[key] = now
	return true, nil
}

func (st *Store) UnregisterLease(ctx context.Context, accountID, deviceID, ns, carrierSubject string, epoch int64) (bool, error) {
	res, err := st.writeDB.ExecContext(ctx, `
		UPDATE runtime_body_carrier_lease
		SET active = 0
		WHERE account_id = ? AND device_id = ? AND capability_namespace = ?
		  AND carrier_subject = ? AND lease_epoch = ?`,
		accountID, deviceID, ns, carrierSubject, epoch,
	)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		key := leaseMapKey(accountID, deviceID, ns)
		st.hbMu.Lock()
		delete(st.liveHeartbeats, key)
		st.hbMu.Unlock()
	}
	return n > 0, nil
}

func (st *Store) VerifyActiveLease(ctx context.Context, accountID, deviceID, ns, carrierSubject string, epoch int64, now time.Time) (bool, error) {
	return verifyActiveLeaseTx(ctx, st.readDB, st, accountID, deviceID, ns, carrierSubject, epoch, now)
}

func (st *Store) FindActiveCarrier(ctx context.Context, accountID, ns string, now time.Time) (deviceID string, carrierAppID string, online bool, err error) {
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT device_id, carrier_app_id, last_heartbeat_at
		FROM runtime_body_carrier_lease
		WHERE account_id = ? AND capability_namespace = ? AND active = 1`,
		accountID, ns,
	)
	if err != nil {
		return "", "", false, err
	}
	defer func() { _ = rows.Close() }()
	bestDev := ""
	bestApp := ""
	var bestTime time.Time
	for rows.Next() {
		var devID, appID, hbRaw string
		if err := rows.Scan(&devID, &appID, &hbRaw); err != nil {
			return "", "", false, err
		}
		key := leaseMapKey(accountID, devID, ns)
		eff := st.effectiveHeartbeat(key, hbRaw)
		if now.Sub(eff) <= LeaseTTL*2 && (bestDev == "" || eff.After(bestTime)) {
			bestDev = devID
			bestApp = strings.TrimSpace(appID)
			bestTime = eff
		}
	}
	if err := rows.Err(); err != nil {
		return "", "", false, err
	}
	return bestDev, bestApp, bestDev != "", nil
}

func (st *Store) FindActiveCarrierDevice(ctx context.Context, accountID, ns string, now time.Time) (string, bool, error) {
	dev, _, online, err := st.FindActiveCarrier(ctx, accountID, ns, now)
	return dev, online, err
}

func (st *Store) FindActiveCarrierForSubject(ctx context.Context, accountID, ns, subject string, now time.Time) (string, bool, error) {
	trimmedSubject := strings.TrimSpace(subject)
	if trimmedSubject == "" {
		return "", false, nil
	}
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT device_id, last_heartbeat_at
		FROM runtime_body_carrier_lease
		WHERE account_id = ? AND capability_namespace = ? AND carrier_subject = ? AND active = 1`,
		accountID, ns, trimmedSubject,
	)
	if err != nil {
		return "", false, err
	}
	defer func() { _ = rows.Close() }()
	bestDev := ""
	var bestTime time.Time
	for rows.Next() {
		var devID, hbRaw string
		if err := rows.Scan(&devID, &hbRaw); err != nil {
			return "", false, err
		}
		key := leaseMapKey(accountID, devID, ns)
		eff := st.effectiveHeartbeat(key, hbRaw)
		if now.Sub(eff) <= LeaseTTL*2 && (bestDev == "" || eff.After(bestTime)) {
			bestDev = devID
			bestTime = eff
		}
	}
	if err := rows.Err(); err != nil {
		return "", false, err
	}
	return bestDev, bestDev != "", nil
}

type outboxIntentItem struct {
	Envelope          *runtimev1.BodyOutboxEnvelope
	RecipientSubject  string
	RecipientAppID    string
	RecipientRequired bool
}

func (st *Store) ListPendingOutbox(ctx context.Context, accountID, deviceID, ns string) (tombstones []*runtimev1.BodyOutboxEnvelope, intents []*runtimev1.BodyOutboxEnvelope, err error) {
	tombs, items, err := st.ListPendingOutboxWithMeta(ctx, accountID, deviceID, ns)
	if err != nil {
		return nil, nil, err
	}
	out := make([]*runtimev1.BodyOutboxEnvelope, 0, len(items))
	for _, item := range items {
		out = append(out, item.Envelope)
	}
	return tombs, out, nil
}

func (st *Store) ListPendingOutboxWithMeta(ctx context.Context, accountID, deviceID, ns string) (tombstones []*runtimev1.BodyOutboxEnvelope, intents []outboxIntentItem, err error) {
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT outbox_id, device_id, capability_namespace, work_session_ref, agent_binding,
		       command_kind, payload_json, created_at,
		       recipient_subject, recipient_app_id, recipient_required
		FROM runtime_body_outbox
		WHERE account_id = ? AND (device_id = ? OR device_id = 'local-default')
		  AND capability_namespace = ? AND state = 'pending'
		ORDER BY created_at ASC`,
		accountID, deviceID, ns,
	)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		env := &runtimev1.BodyOutboxEnvelope{}
		var kind int32
		var recipientSubject, recipientAppID string
		var recipientRequired int
		if err := rows.Scan(
			&env.OutboxId, &env.DeviceId, &env.CapabilityNamespace, &env.WorkSessionRef,
			&env.AgentBinding, &kind, &env.PayloadJson, &env.CreatedAt,
			&recipientSubject, &recipientAppID, &recipientRequired,
		); err != nil {
			return nil, nil, err
		}
		env.CommandKind = runtimev1.BodyOutboxCommandKind(kind)
		switch env.CommandKind {
		case runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_INVALIDATE_MEMORY,
			runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_SESSION,
			runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_AGENT:
			tombstones = append(tombstones, env)
		default:
			intents = append(intents, outboxIntentItem{
				Envelope:          env,
				RecipientSubject:  recipientSubject,
				RecipientAppID:    recipientAppID,
				RecipientRequired: recipientRequired != 0,
			})
		}
	}
	return tombstones, intents, rows.Err()
}

// ListEligibleOfflineRecallSessionRefs returns work_session_refs eligible for
// cross-session general Q&A recall for (accountID, agentBinding, visibility).
// Named Harness handoffs (content_restricted=1), untrusted/external channels,
// deleted sessions, and sessions outside the reader's visibility are excluded
// BEFORE Cognition matches or ranks any pointers.
func (st *Store) ListEligibleOfflineRecallSessionRefs(ctx context.Context, accountID, agentBinding string, visibility readerVisibilityFilter) ([]string, error) {
	where := []string{
		`account_id = ?`,
		`deleted_at = ''`,
		`status NOT IN ('deleting', 'deleted')`,
		`trust_tier = 'trusted'`,
		`session_kind != 'channel_external'`,
		`content_restricted = 0`,
	}
	args := []any{accountID}
	if strings.TrimSpace(agentBinding) != "" {
		where = append(where, `agent_binding = ?`)
		args = append(args, strings.TrimSpace(agentBinding))
	}
	visibility.ContentOnly = true
	scope, scopeArgs := visibility.predicate(false)
	where = append(where, scope)
	args = append(args, scopeArgs...)
	rows, err := st.readDB.QueryContext(ctx, `SELECT work_session_ref FROM runtime_session WHERE `+strings.Join(where, " AND "), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var refs []string
	for rows.Next() {
		var ref string
		if err := rows.Scan(&ref); err != nil {
			return nil, err
		}
		refs = append(refs, ref)
	}
	return refs, rows.Err()
}

func (st *Store) EnqueueOutbox(ctx context.Context, accountID string, env *runtimev1.BodyOutboxEnvelope, payloadHash string) error {
	_, err := st.writeDB.ExecContext(ctx, `
		INSERT INTO runtime_body_outbox(
			outbox_id, account_id, device_id, capability_namespace, work_session_ref,
			agent_binding, command_kind, payload_json, payload_hash, state, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
		env.OutboxId, accountID, env.DeviceId, env.CapabilityNamespace, env.WorkSessionRef,
		env.AgentBinding, int32(env.CommandKind), env.PayloadJson, payloadHash, env.CreatedAt,
	)
	return err
}

func (st *Store) AckOutbox(ctx context.Context, accountID, deviceID, ns, carrierSubject string, leaseEpoch int64, outboxID, resultState string, now time.Time, verifyRecipient func(subject, appID string) bool) (bool, string, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return false, "", err
	}
	defer func() { _ = tx.Rollback() }()

	// Verify active lease inside the write transaction so a fenced carrier cannot ACK outbox items.
	activeLease, leaseErr := verifyActiveLeaseTx(ctx, tx, st, accountID, deviceID, ns, carrierSubject, leaseEpoch, now)
	if leaseErr != nil {
		return false, "", leaseErr
	}
	if !activeLease {
		return false, "", errLeaseConflict
	}

	var workSessionRef, agentBinding, payloadJSON, recipientSubject, recipientAppID string
	var cmdKind int32
	var recipientRequired int
	err = tx.QueryRowContext(ctx, `
		SELECT work_session_ref, agent_binding, command_kind, payload_json, recipient_subject, recipient_app_id, recipient_required FROM runtime_body_outbox
		WHERE account_id = ? AND outbox_id = ? AND capability_namespace = ?
		  AND (device_id = ? OR device_id = 'local-default')
		  AND state = 'pending'`,
		accountID, outboxID, ns, deviceID,
	).Scan(&workSessionRef, &agentBinding, &cmdKind, &payloadJSON, &recipientSubject, &recipientAppID, &recipientRequired)
	if errors.Is(err, sql.ErrNoRows) {
		return false, "", nil
	}
	if err != nil {
		return false, "", err
	}
	if recipientRequired != 0 || strings.TrimSpace(recipientSubject) != "" {
		if strings.TrimSpace(recipientSubject) == "" || strings.TrimSpace(recipientSubject) != strings.TrimSpace(carrierSubject) {
			return false, "", errBodyNamespaceMismatch
		}
		if verifyRecipient != nil && !verifyRecipient(recipientSubject, recipientAppID) {
			return false, "", errBodyNamespaceMismatch
		}
	}
	nowStr := formatRFC3339(now)
	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_body_outbox SET state = 'acked', result_state = ?, acked_at = ?
		WHERE account_id = ? AND outbox_id = ? AND capability_namespace = ?`,
		resultState, nowStr, accountID, outboxID, ns,
	); err != nil {
		return false, "", err
	}
	var changed string
	switch runtimev1.BodyOutboxCommandKind(cmdKind) {
	case runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT:
		changed = workSessionRef
		_, err = tx.ExecContext(ctx, "UPDATE runtime_session SET status=CASE WHEN status='queued_body_offline' THEN 'active' ELSE status END, updated_at=? WHERE account_id=? AND work_session_ref=? AND deleted_at=''", nowStr, accountID, workSessionRef)
	case runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_SESSION:
		_, err = tx.ExecContext(ctx, `UPDATE runtime_session SET body_purge_pending = 0 WHERE account_id = ? AND work_session_ref = ?`, accountID, workSessionRef)
	case runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_AGENT:
		_, err = tx.ExecContext(ctx, `UPDATE runtime_session SET body_purge_pending = 0 WHERE account_id = ? AND agent_binding = ? AND owner_body_kind = ?`, accountID, agentBinding, ns)
	case runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_INVALIDATE_MEMORY:
		var inv struct {
			Epoch         int64  `json:"epoch"`
			PreviousEpoch *int64 `json:"previousEpoch,omitempty"`
			Generation    *int64 `json:"generation,omitempty"`
		}
		if err := json.Unmarshal([]byte(payloadJSON), &inv); err != nil || inv.Epoch < 0 || workSessionRef == "" {
			return false, "", errSessionConflict
		}
		var prev, gen any
		if inv.PreviousEpoch != nil {
			prev = *inv.PreviousEpoch
		}
		if inv.Generation != nil {
			gen = *inv.Generation
		}
		res, err := tx.ExecContext(ctx, `UPDATE runtime_body_continuity_ledger SET read_set_epoch=?, generation=generation+1,
			issued_tool_call_ids_json='[]', updated_at=?
			WHERE account_id=? AND work_session_ref=? AND (? IS NULL OR read_set_epoch=?) AND (? IS NULL OR generation=?)`,
			inv.Epoch, nowStr, accountID, workSessionRef, prev, prev, gen, gen)
		if err != nil {
			return false, "", err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return false, "", err
		}
		if n == 1 {
			for _, sql := range []string{
				"DELETE FROM runtime_body_memory_read WHERE account_id=? AND work_session_ref=?",
				"DELETE FROM runtime_body_step_journal WHERE account_id=? AND work_session_ref=?",
				"UPDATE runtime_body_issued_tool_call SET revoked=1 WHERE account_id=? AND work_session_ref=?",
			} {
				if _, err := tx.ExecContext(ctx, sql, accountID, workSessionRef); err != nil {
					return false, "", err
				}
			}
		}
	}
	if err != nil {
		return false, "", err
	}
	if err := tx.Commit(); err != nil {
		return false, "", err
	}
	return true, changed, nil
}

func hasPendingTombstonesTx(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, accountID, deviceID, ns, workSessionRef, agentBinding string) (bool, error) {
	var count int
	if workSessionRef != "" {
		err := q.QueryRowContext(ctx, `
			SELECT COUNT(1) FROM runtime_body_outbox
			WHERE account_id = ? AND capability_namespace = ?
			  AND (device_id = ? OR device_id = 'local-default')
			  AND state = 'pending'
			  AND (
				(command_kind IN (?, ?) AND work_session_ref = ?)
				OR (command_kind = ? AND agent_binding = ?)
			  )`,
			accountID, ns, deviceID,
			int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_INVALIDATE_MEMORY),
			int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_SESSION),
			workSessionRef,
			int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_AGENT),
			agentBinding,
		).Scan(&count)
		return count > 0, err
	}
	err := q.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM runtime_body_outbox
		WHERE account_id = ? AND (device_id = ? OR device_id = 'local-default')
		  AND capability_namespace = ? AND state = 'pending'
		  AND command_kind IN (?, ?, ?)`,
		accountID, deviceID, ns,
		int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_INVALIDATE_MEMORY),
		int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_SESSION),
		int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_PURGE_AGENT),
	).Scan(&count)
	return count > 0, err
}

func (st *Store) HasPendingTombstones(ctx context.Context, accountID, deviceID, ns, workSessionRef, agentBinding string) (bool, error) {
	return hasPendingTombstonesTx(ctx, st.readDB, accountID, deviceID, ns, workSessionRef, agentBinding)
}

type ledgerRecord struct {
	Generation                   int64
	WorkSessionRef               string
	AccountID                    string
	AgentBinding                 string
	LastStepMAC                  string
	LastCommittedCount           int
	PostCompactionMAC            string
	IssuedToolCallIDsJSON        string
	ReadSetEpoch                 int64
	CompactionCount              int64
	EffectiveContextBudgetTokens uint32
	UpdatedAt                    string
}

func (st *Store) GetLedger(ctx context.Context, accountID, workSessionRef string) (*ledgerRecord, error) {
	rec := &ledgerRecord{}
	err := st.readDB.QueryRowContext(ctx, `
		SELECT work_session_ref, account_id, agent_binding, last_step_mac, last_committed_count, post_compaction_mac,
		       issued_tool_call_ids_json, read_set_epoch, compaction_count, effective_context_budget_tokens, updated_at, generation
		FROM runtime_body_continuity_ledger
		WHERE account_id = ? AND work_session_ref = ?`,
		accountID, workSessionRef,
	).Scan(
		&rec.WorkSessionRef, &rec.AccountID, &rec.AgentBinding,
		&rec.LastStepMAC, &rec.LastCommittedCount, &rec.PostCompactionMAC, &rec.IssuedToolCallIDsJSON,
		&rec.ReadSetEpoch, &rec.CompactionCount, &rec.EffectiveContextBudgetTokens, &rec.UpdatedAt, &rec.Generation,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return rec, err
}

type stepJournalRecord struct {
	PublicDeltas       []bodyJournalDelta
	StreamBudget       uint32
	AssistantText      string
	RequestDigest      string
	StepRequestID      string
	PrevStepMAC        string
	PrevCommittedCount int
	NextStepMAC        string
	NextCommittedCount int
	PostCompactionMAC  string
	ToolCalls          []*runtimev1.BodyToolCall
	Done               *runtimev1.BodyStepDone
}

func (st *Store) GetStepJournal(ctx context.Context, accountID, workSessionRef, stepRequestID string) (*stepJournalRecord, error) {
	if strings.TrimSpace(stepRequestID) == "" {
		return nil, nil
	}
	var (
		rec           stepJournalRecord
		toolCallsJSON string
		doneJSON      string
	)
	rec.StepRequestID = strings.TrimSpace(stepRequestID)
	err := st.readDB.QueryRowContext(ctx, `
		SELECT prev_step_mac, prev_committed_count, next_step_mac, next_committed_count,
		       post_compaction_mac, tool_calls_json, done_json
		FROM runtime_body_step_journal
		WHERE account_id = ? AND work_session_ref = ? AND step_request_id = ?`,
		accountID, workSessionRef, rec.StepRequestID,
	).Scan(
		&rec.PrevStepMAC, &rec.PrevCommittedCount, &rec.NextStepMAC, &rec.NextCommittedCount,
		&rec.PostCompactionMAC, &toolCallsJSON, &doneJSON,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var rawCalls []struct {
		CallID        string `json:"callId"`
		Name          string `json:"name"`
		ArgumentsJSON string `json:"argumentsJson"`
	}
	if strings.TrimSpace(toolCallsJSON) != "" && json.Unmarshal([]byte(toolCallsJSON), &rawCalls) == nil {
		for _, c := range rawCalls {
			rec.ToolCalls = append(rec.ToolCalls, &runtimev1.BodyToolCall{
				CallId:        c.CallID,
				Name:          c.Name,
				ArgumentsJson: c.ArgumentsJSON,
			})
		}
	}
	var rawDone struct {
		PublicDeltas                 []bodyJournalDelta
		StreamBudget                 uint32
		AssistantText                string
		RequestDigest                string
		FinishReason                 string `json:"finishReason"`
		UsageInputTokens             int64  `json:"usageInputTokens"`
		UsageOutputTokens            int64  `json:"usageOutputTokens"`
		StepMAC                      string `json:"stepMac"`
		CompactionSummary            string `json:"compactionSummary"`
		PostCompactionMAC            string `json:"postCompactionMac"`
		EffectiveContextBudgetTokens uint32 `json:"effectiveContextBudgetTokens"`
	}
	if err := json.Unmarshal([]byte(doneJSON), &rawDone); err != nil {
		return nil, err
	}
	rec.StreamBudget = rawDone.StreamBudget
	rec.PublicDeltas = rawDone.PublicDeltas
	rec.AssistantText = rawDone.AssistantText
	rec.RequestDigest = rawDone.RequestDigest
	rec.Done = &runtimev1.BodyStepDone{
		FinishReason:                 rawDone.FinishReason,
		UsageInputTokens:             rawDone.UsageInputTokens,
		UsageOutputTokens:            rawDone.UsageOutputTokens,
		StepMac:                      rawDone.StepMAC,
		CompactionSummary:            rawDone.CompactionSummary,
		PostCompactionMac:            rawDone.PostCompactionMAC,
		EffectiveContextBudgetTokens: rawDone.EffectiveContextBudgetTokens,
	}
	return &rec, nil
}

func (st *Store) verifyOutboxInput(ctx context.Context, account, ref, id, text string) (bool, error) {
	var raw string
	err := st.readDB.QueryRowContext(ctx, "SELECT payload_json FROM runtime_body_outbox WHERE account_id=? AND work_session_ref=? AND outbox_id=? AND command_kind=? AND input_committed=0", account, ref, id, int32(runtimev1.BodyOutboxCommandKind_BODY_OUTBOX_COMMAND_KIND_NEW_INTENT)).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var input struct {
		BodyInputText                         *string
		Text, HandoffBriefText, WorkspaceRoot string
		AttachmentPaths                       []string
		HandoffHistory                        []map[string]any
	}
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return false, err
	}
	if input.BodyInputText != nil {
		return *input.BodyInputText == text, nil
	}
	return bodyIntentText(input.Text, input.HandoffBriefText, input.WorkspaceRoot, input.AttachmentPaths, input.HandoffHistory) == text, nil
}

func (st *Store) IsToolResultAlreadyCommitted(ctx context.Context, accountID, workSessionRef, callID string) (bool, error) {
	var committedAt string
	err := st.readDB.QueryRowContext(ctx, `
		SELECT result_committed_at FROM runtime_body_issued_tool_call
		WHERE account_id = ? AND work_session_ref = ? AND call_id = ?`,
		accountID, workSessionRef, strings.TrimSpace(callID),
	).Scan(&committedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(committedAt) != "", nil
}

type commitStepLedgerInput struct {
	MemoryReadSet        cognitionmemory.MemoryReadSet
	PublicDeltas         []bodyJournalDelta
	StreamBudget         uint32
	InputIDs             []string
	OriginalReadEpoch    int64
	AssistantText        string
	RequestDigest        string
	Ledger               *ledgerRecord
	DeviceID             string
	Namespace            string
	CarrierSubject       string
	LeaseEpoch           int64
	SettledToolCallIDs   []string
	NewlyIssuedToolCalls []*runtimev1.BodyToolCall
	StepRequestID        string
	PrevStepMAC          string
	PrevCommittedCount   int
	Done                 *runtimev1.BodyStepDone
	Now                  time.Time
}

// CommitStepLedger atomically re-verifies the active lease and live session,
// marks newly settled tool_call_ids, inserts new per-call rows into
// runtime_body_issued_tool_call WITHOUT ever overwriting consumed_at on prior
// calls, updates the single-anchor ledger, and persists an idempotent replay
// journal entry keyed by step_request_id.
func (st *Store) CommitStepLedger(ctx context.Context, in commitStepLedgerInput) error {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	rec := in.Ledger
	activeLease, err := verifyActiveLeaseTx(ctx, tx, st, rec.AccountID, in.DeviceID, in.Namespace, in.CarrierSubject, in.LeaseEpoch, in.Now)
	if err != nil {
		return err
	}
	if !activeLease {
		return errLeaseConflict
	}

	var status, deletedAt, ownerBodyKind, boundDev string
	err = tx.QueryRowContext(ctx, `
		SELECT status, deleted_at, owner_body_kind, device_id
		FROM runtime_session
		WHERE account_id = ? AND work_session_ref = ?`,
		rec.AccountID, rec.WorkSessionRef,
	).Scan(&status, &deletedAt, &ownerBodyKind, &boundDev)
	if errors.Is(err, sql.ErrNoRows) || deletedAt != "" || status == "deleted" || status == "deleting" {
		return errSessionNotFound
	}
	if err != nil {
		return err
	}
	if ownerBodyKind != in.Namespace || (boundDev != "" && boundDev != "local-default" && boundDev != in.DeviceID) {
		return errBodyNamespaceMismatch
	}

	pending, err := hasPendingTombstonesTx(ctx, tx, rec.AccountID, in.DeviceID, in.Namespace, "", "")
	if err != nil {
		return err
	}
	if pending {
		return errTombstoneFence
	}
	var epoch, generation int64
	if err := tx.QueryRowContext(ctx, "SELECT read_set_epoch, generation FROM runtime_body_continuity_ledger WHERE account_id=? AND work_session_ref=?", rec.AccountID, rec.WorkSessionRef).Scan(&epoch, &generation); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if epoch != in.OriginalReadEpoch || generation != rec.Generation {
		return errTombstoneFence
	}
	for _, ref := range in.MemoryReadSet.Refs {
		_, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO runtime_body_memory_read(account_id,work_session_ref,binding,bank,lifecycle,ref) VALUES(?,?,?,?,?,?)",
			rec.AccountID, rec.WorkSessionRef, in.MemoryReadSet.BindingRef, in.MemoryReadSet.BankRef, in.MemoryReadSet.LifecycleRef, ref)
		if err != nil {
			return err
		}
	}
	for _, id := range in.InputIDs {
		res, err := tx.ExecContext(ctx, "UPDATE runtime_body_outbox SET input_committed=1 WHERE account_id=? AND work_session_ref=? AND outbox_id=? AND input_committed=0", rec.AccountID, rec.WorkSessionRef, id)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return errSessionConflict
		}
	}

	nowStr := formatRFC3339(in.Now)
	for _, callID := range in.SettledToolCallIDs {
		cid := strings.TrimSpace(callID)
		if cid == "" {
			continue
		}
		var existingCommitted string
		qErr := tx.QueryRowContext(ctx, `
			SELECT result_committed_at FROM runtime_body_issued_tool_call
			WHERE account_id = ? AND work_session_ref = ? AND call_id = ?`,
			rec.AccountID, rec.WorkSessionRef, cid,
		).Scan(&existingCommitted)
		if qErr == nil {
			if strings.TrimSpace(existingCommitted) != "" {
				return errSessionConflict
			}
			if _, err := tx.ExecContext(ctx, `
				UPDATE runtime_body_issued_tool_call
				SET result_committed_at = ?
				WHERE account_id = ? AND work_session_ref = ? AND call_id = ? AND result_committed_at = ''`,
				nowStr, rec.AccountID, rec.WorkSessionRef, cid,
			); err != nil {
				return err
			}
		} else if !errors.Is(qErr, sql.ErrNoRows) {
			return qErr
		}
	}

	// Single source of truth for issued tool call metadata: runtime_body_issued_tool_call.
	for _, c := range in.NewlyIssuedToolCalls {
		cid := strings.TrimSpace(c.GetCallId())
		toolName := strings.TrimSpace(c.GetName())
		if cid == "" || toolName == "" {
			continue
		}
		rawArgs := c.GetArgumentsJson()
		canonArgs := canonicalJSONString(rawArgs)
		argsHash := sha256HexString(canonArgs)
		rawHash := sha256HexString(rawArgs)
		// Never overwrite an already-issued call_id row or reset its consumed_at!
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO runtime_body_issued_tool_call(
				account_id, work_session_ref, call_id, tool_name, args_hash, raw_args_hash,
				consumed_at, result_committed_at, created_at
			) VALUES (?, ?, ?, ?, ?, ?, '', '', ?)`,
			rec.AccountID, rec.WorkSessionRef, cid, toolName, argsHash, rawHash, nowStr,
		); err != nil {
			return err
		}
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO runtime_body_continuity_ledger(
			work_session_ref, account_id, agent_binding, last_step_mac, last_committed_count, post_compaction_mac,
			issued_tool_call_ids_json, read_set_epoch, compaction_count, effective_context_budget_tokens, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(work_session_ref) DO UPDATE SET
			last_step_mac = excluded.last_step_mac,
			last_committed_count = excluded.last_committed_count,
			post_compaction_mac = excluded.post_compaction_mac,
			issued_tool_call_ids_json = excluded.issued_tool_call_ids_json,
			read_set_epoch = excluded.read_set_epoch,
			compaction_count = excluded.compaction_count,
			effective_context_budget_tokens = excluded.effective_context_budget_tokens,
			updated_at = excluded.updated_at`,
		rec.WorkSessionRef, rec.AccountID, rec.AgentBinding, rec.LastStepMAC, rec.LastCommittedCount, rec.PostCompactionMAC,
		rec.IssuedToolCallIDsJSON, rec.ReadSetEpoch, rec.CompactionCount, rec.EffectiveContextBudgetTokens, rec.UpdatedAt,
	); err != nil {
		return err
	}

	if stepReqID := strings.TrimSpace(in.StepRequestID); stepReqID != "" && in.Done != nil {
		type serializedCall struct {
			CallID        string `json:"callId"`
			Name          string `json:"name"`
			ArgumentsJSON string `json:"argumentsJson"`
		}
		callsOut := make([]serializedCall, 0, len(in.NewlyIssuedToolCalls))
		for _, c := range in.NewlyIssuedToolCalls {
			callsOut = append(callsOut, serializedCall{
				CallID:        c.GetCallId(),
				Name:          c.GetName(),
				ArgumentsJSON: c.GetArgumentsJson(),
			})
		}
		callsJSON, _ := json.Marshal(callsOut)
		doneJSON, _ := json.Marshal(struct {
			PublicDeltas                 []bodyJournalDelta
			StreamBudget                 uint32
			AssistantText                string
			RequestDigest                string
			FinishReason                 string `json:"finishReason"`
			UsageInputTokens             int64  `json:"usageInputTokens"`
			UsageOutputTokens            int64  `json:"usageOutputTokens"`
			StepMAC                      string `json:"stepMac"`
			CompactionSummary            string `json:"compactionSummary"`
			PostCompactionMAC            string `json:"postCompactionMac"`
			EffectiveContextBudgetTokens uint32 `json:"effectiveContextBudgetTokens"`
		}{
			PublicDeltas:                 in.PublicDeltas,
			StreamBudget:                 in.StreamBudget,
			AssistantText:                in.AssistantText,
			RequestDigest:                in.RequestDigest,
			FinishReason:                 in.Done.GetFinishReason(),
			UsageInputTokens:             in.Done.GetUsageInputTokens(),
			UsageOutputTokens:            in.Done.GetUsageOutputTokens(),
			StepMAC:                      in.Done.GetStepMac(),
			CompactionSummary:            in.Done.GetCompactionSummary(),
			PostCompactionMAC:            in.Done.GetPostCompactionMac(),
			EffectiveContextBudgetTokens: in.Done.GetEffectiveContextBudgetTokens(),
		})
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_body_step_journal(
				account_id, work_session_ref, step_request_id, prev_step_mac, prev_committed_count,
				next_step_mac, next_committed_count, post_compaction_mac, tool_calls_json, done_json, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(account_id, work_session_ref, step_request_id) DO NOTHING`,
			rec.AccountID, rec.WorkSessionRef, stepReqID, in.PrevStepMAC, in.PrevCommittedCount,
			rec.LastStepMAC, rec.LastCommittedCount, rec.PostCompactionMAC, string(callsJSON), string(doneJSON), nowStr,
		); err != nil {
			return err
		}
	}

	return tx.Commit()
}

func (st *Store) UpsertLedger(ctx context.Context, rec *ledgerRecord) error {
	_, err := st.writeDB.ExecContext(ctx, `
		INSERT INTO runtime_body_continuity_ledger(
			work_session_ref, account_id, agent_binding, last_step_mac, last_committed_count, post_compaction_mac,
			issued_tool_call_ids_json, read_set_epoch, compaction_count, effective_context_budget_tokens, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(work_session_ref) DO UPDATE SET
			last_step_mac = excluded.last_step_mac,
			last_committed_count = excluded.last_committed_count,
			post_compaction_mac = excluded.post_compaction_mac,
			issued_tool_call_ids_json = excluded.issued_tool_call_ids_json,
			read_set_epoch = excluded.read_set_epoch,
			compaction_count = excluded.compaction_count,
			effective_context_budget_tokens = excluded.effective_context_budget_tokens,
			updated_at = excluded.updated_at`,
		rec.WorkSessionRef, rec.AccountID, rec.AgentBinding, rec.LastStepMAC, rec.LastCommittedCount, rec.PostCompactionMAC,
		rec.IssuedToolCallIDsJSON, rec.ReadSetEpoch, rec.CompactionCount, rec.EffectiveContextBudgetTokens, rec.UpdatedAt,
	)
	return err
}

type consumeToolCallInput struct {
	Generation     int64
	AccountID      string
	DeviceID       string
	Namespace      string
	CarrierSubject string
	LeaseEpoch     int64
	WorkSessionRef string
	CallID         string
	ToolName       string
	PayloadHash    string
	ActionKind     string
	Now            time.Time
}

// ConsumeAuthorizedToolCall atomically verifies active lease, live session,
// permission_mode, tombstone drain, issued tool_name/args payload hash, and
// once-only consumption inside a single BEGIN IMMEDIATE SQLite write transaction.
func (st *Store) ConsumeAuthorizedToolCall(ctx context.Context, in consumeToolCallInput) (*runtimev1.AuthorizeBodySideEffectResponse, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	activeLease, err := verifyActiveLeaseTx(ctx, tx, st, in.AccountID, in.DeviceID, in.Namespace, in.CarrierSubject, in.LeaseEpoch, in.Now)
	if err != nil {
		return nil, err
	}
	if !activeLease {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "lease_conflict_or_expired",
		}, nil
	}

	var (
		status        string
		deletedAt     string
		purgePending  int
		ownerBodyKind string
		deviceID      string
		permMode      string
		agentBinding  string
	)
	err = tx.QueryRowContext(ctx, `
		SELECT status, deleted_at, body_purge_pending, owner_body_kind, device_id, permission_mode, agent_binding
		FROM runtime_session
		WHERE account_id = ? AND work_session_ref = ?`,
		in.AccountID, in.WorkSessionRef,
	).Scan(&status, &deletedAt, &purgePending, &ownerBodyKind, &deviceID, &permMode, &agentBinding)
	if errors.Is(err, sql.ErrNoRows) || deletedAt != "" || status == "deleted" || status == "deleting" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized:         false,
			DenyReason:         "work_session_deleted",
			WorkSessionDeleted: true,
		}, nil
	}
	if err != nil {
		return nil, err
	}
	if purgePending != 0 {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized:         false,
			DenyReason:         "work_session_purge_pending",
			WorkSessionDeleted: true,
		}, nil
	}
	if ownerBodyKind != in.Namespace {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "work_session_namespace_mismatch",
		}, nil
	}
	if deviceID != "" && deviceID != "local-default" && deviceID != in.DeviceID {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "work_session_device_mismatch",
		}, nil
	}
	if !actionKindAllowedByPermissionMode(permMode, in.ActionKind) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "permission_mode_denies_side_effect",
		}, nil
	}

	hasTombstones, err := hasPendingTombstonesTx(ctx, tx, in.AccountID, in.DeviceID, in.Namespace, in.WorkSessionRef, agentBinding)
	if err != nil {
		return nil, err
	}
	if hasTombstones {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized:        false,
			DenyReason:        "pending_tombstones_must_be_drained",
			MemoryInvalidated: true,
		}, nil
	}

	reqHash := strings.TrimSpace(in.PayloadHash)
	if reqHash == "" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_payload_hash_missing",
		}, nil
	}
	nowStr := formatRFC3339(in.Now)

	var issuedIDsJSON string
	var generation int64
	err = tx.QueryRowContext(ctx, `
		SELECT issued_tool_call_ids_json, generation
		FROM runtime_body_continuity_ledger
		WHERE account_id = ? AND work_session_ref = ?`,
		in.AccountID, in.WorkSessionRef,
	).Scan(&issuedIDsJSON, &generation)
	if errors.Is(err, sql.ErrNoRows) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "session_ledger_uninitialized",
		}, nil
	}
	if err != nil {
		return nil, err
	}

	if generation != in.Generation {
		return &runtimev1.AuthorizeBodySideEffectResponse{DenyReason: "memory_read_set_invalidated", MemoryInvalidated: true}, nil
	}
	issuedWindow := decodeIssuedWindow(issuedIDsJSON)
	if !containsString(issuedWindow, in.CallID) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_call_not_issued_by_runtime",
		}, nil
	}

	// Single relational source of truth: atomic row-level once-only consumption
	// strictly from runtime_body_issued_tool_call (fail closed when row is missing).
	var (
		relToolName   string
		relArgsHash   string
		relRawHash    string
		relConsumedAt string
		relSettledAt  string
		revoked       bool
	)
	relErr := tx.QueryRowContext(ctx, `
		SELECT tool_name, args_hash, raw_args_hash, consumed_at, result_committed_at, revoked
		FROM runtime_body_issued_tool_call
		WHERE account_id = ? AND work_session_ref = ? AND call_id = ?`,
		in.AccountID, in.WorkSessionRef, in.CallID,
	).Scan(&relToolName, &relArgsHash, &relRawHash, &relConsumedAt, &relSettledAt, &revoked)
	if errors.Is(relErr, sql.ErrNoRows) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_call_metadata_missing",
		}, nil
	}
	if relErr != nil {
		return nil, relErr
	}
	if revoked {
		return &runtimev1.AuthorizeBodySideEffectResponse{DenyReason: "memory_read_set_invalidated", MemoryInvalidated: true}, nil
	}
	if strings.TrimSpace(relConsumedAt) != "" {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_call_already_consumed",
		}, nil
	}
	if relSettledAt != "" {
		return &runtimev1.AuthorizeBodySideEffectResponse{DenyReason: "tool_result_already_committed"}, nil
	}
	if strings.TrimSpace(relToolName) == "" || !strings.EqualFold(relToolName, in.ToolName) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_name_mismatch",
		}, nil
	}
	if (relArgsHash == "" && relRawHash == "") ||
		(!strings.EqualFold(reqHash, relArgsHash) && !strings.EqualFold(reqHash, relRawHash)) {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_payload_hash_mismatch",
		}, nil
	}
	res, execErr := tx.ExecContext(ctx, `
		UPDATE runtime_body_issued_tool_call
		SET consumed_at = ?
		WHERE account_id = ? AND work_session_ref = ? AND call_id = ? AND consumed_at = '' AND result_committed_at = ''`,
		nowStr, in.AccountID, in.WorkSessionRef, in.CallID,
	)
	if execErr != nil {
		return nil, execErr
	}
	affected, _ := res.RowsAffected()
	if affected != 1 {
		return &runtimev1.AuthorizeBodySideEffectResponse{
			Authorized: false,
			DenyReason: "tool_call_already_consumed",
		}, nil
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &runtimev1.AuthorizeBodySideEffectResponse{Authorized: true}, nil
}

func permissionModeRank(mode string) (int, bool) {
	switch strings.TrimSpace(mode) {
	case "readonly":
		return 0, true
	case "companion":
		return 1, true
	case "plan-readonly":
		return 2, true
	case "strict":
		return 3, true
	case "workspace-edit":
		return 4, true
	default:
		return -1, false
	}
}

func canBodyUpdatePermissionMode(existing, incoming string) bool {
	inRank, okIn := permissionModeRank(incoming)
	if !okIn {
		return false
	}
	exRank, okEx := permissionModeRank(existing)
	if !okEx {
		return inRank <= 2
	}
	return inRank <= exRank
}

func (st *Store) ApplyBodyProjection(ctx context.Context, accountID, verifiedNS, carrierSubject string, req *runtimev1.ReportBodySessionProjectionRequest, now time.Time) (*runtimev1.ReportBodySessionProjectionResponse, *sessionRow, error) {
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	// Active lease and tombstone fence evaluated INSIDE the write transaction to eliminate TOCTOU.
	activeLease, err := verifyActiveLeaseTx(ctx, tx, st, accountID, req.GetDeviceId(), verifiedNS, carrierSubject, req.GetLeaseEpoch(), now)
	if err != nil {
		return nil, nil, err
	}
	if !activeLease {
		return nil, nil, errLeaseConflict
	}

	hasTombstones, err := hasPendingTombstonesTx(ctx, tx, accountID, req.GetDeviceId(), verifiedNS, "", "")
	if err != nil {
		return nil, nil, err
	}
	if hasTombstones {
		return nil, nil, errTombstoneFence
	}

	row := tx.QueryRowContext(ctx, `SELECT `+sessionSelectColumns+` FROM runtime_session WHERE account_id = ? AND work_session_ref = ?`, accountID, req.GetWorkSessionRef())
	existing, err := scanSessionRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, errSessionNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	if existing.DeletedAt != "" || existing.Record.Status == "deleted" || existing.Record.Status == "deleting" {
		return nil, nil, errSessionNotFound
	}
	// Object-scope binding: caller's verified capability namespace (and bound device) MUST own this session.
	if existing.Record.OwnerBodyKind != verifiedNS {
		return nil, nil, errBodyNamespaceMismatch
	}
	if existing.ContentRestricted || existing.HandoffRecipientSubject != "" {
		if strings.TrimSpace(existing.HandoffRecipientSubject) == "" || strings.TrimSpace(carrierSubject) != strings.TrimSpace(existing.HandoffRecipientSubject) {
			return nil, nil, errBodyNamespaceMismatch
		}
	}
	if existing.Record.DeviceId != "" && existing.Record.DeviceId != "local-default" && req.GetDeviceId() != "" && existing.Record.DeviceId != req.GetDeviceId() {
		return nil, nil, errBodyNamespaceMismatch
	}

	// Strictly monotonic (lease_epoch, projection_seq) fencing:
	// - Older epoch is always stale-ignored.
	// - Same epoch requires strictly higher projection_seq.
	// - Newer epoch resets sequence baseline (so Body restart starting at seq=1 is accepted!).
	incomingEpoch := req.GetLeaseEpoch()
	incomingSeq := req.GetProjectionSeq()
	stale := incomingEpoch < existing.ProjectionLeaseEpoch || incomingEpoch == existing.ProjectionLeaseEpoch && incomingSeq <= existing.Record.ProjectionSeq
	nowStr := formatRFC3339(now)
	if req.GetOutboxId() != "" {
		duplicate, ignored, err := applyInstruction(ctx, tx, existing, req, nowStr, stale)
		if err != nil {
			return nil, nil, err
		}
		// Repeating a status at a newer cursor still fences earlier reports.
		// Do not reapply stale session fields from the duplicate payload.
		if duplicate && !stale {
			if _, err := tx.ExecContext(ctx, `UPDATE runtime_session SET projection_lease_epoch=?, projection_seq=?
				WHERE account_id=? AND work_session_ref=?`, incomingEpoch, incomingSeq, accountID, existing.Record.WorkSessionRef); err != nil {
				return nil, nil, err
			}
			if err := tx.Commit(); err != nil {
				return nil, nil, err
			}
			existing.Record.ProjectionSeq = incomingSeq
		}
		if duplicate || ignored {
			return &runtimev1.ReportBodySessionProjectionResponse{
				Applied: duplicate, CurrentProjectionSeq: existing.Record.ProjectionSeq, StaleIgnored: ignored,
			}, nil, nil
		}
	}
	if stale {
		return &runtimev1.ReportBodySessionProjectionResponse{
			Applied:              false,
			CurrentProjectionSeq: existing.Record.ProjectionSeq,
			StaleIgnored:         true,
		}, existing, nil
	}

	existing.ProjectionLeaseEpoch = incomingEpoch
	existing.Record.ProjectionSeq = incomingSeq
	if req.GetDeviceId() != "" {
		existing.Record.DeviceId = strings.TrimSpace(req.GetDeviceId())
	}
	if s := strings.TrimSpace(req.GetStatus()); s != "" && s != "deleted" && s != "deleting" {
		existing.Record.Status = s
	}
	if t := strings.TrimSpace(req.GetTitle()); t != "" {
		existing.Record.Title = t
	}
	if w := strings.TrimSpace(req.GetWorkspaceRoot()); w != "" {
		existing.Record.WorkspaceRoot = w
	}
	if pm := strings.TrimSpace(req.GetPermissionMode()); pm != "" && req.GetOutboxId() == "" {
		// Bodies may preserve or downgrade permission_mode, never escalate it!
		if !canBodyUpdatePermissionMode(existing.Record.PermissionMode, pm) {
			return nil, nil, errBodyNamespaceMismatch
		}
		existing.Record.PermissionMode = pm
	}
	var milestoneReceipt struct {
		MilestoneRef string `json:"milestoneRef"`
	}
	if r := strings.TrimSpace(req.GetLatestReceiptJson()); r != "" {
		// A delivery cursor for a milestone is not a user-visible task receipt.
		if req.GetMilestoneKind() == "" || json.Unmarshal([]byte(r), &milestoneReceipt) != nil || milestoneReceipt.MilestoneRef == "" {
			existing.Record.LatestReceiptJson = r
		}
	}
	existing.Record.UpdatedAt = nowStr

	if _, err := tx.ExecContext(ctx, `
		UPDATE runtime_session
		SET projection_seq = ?, projection_lease_epoch = ?, device_id = ?, status = ?, title = ?, workspace_root = ?,
		    permission_mode = ?, latest_receipt_json = ?, topic_summary = ?,
		    last_active_at = ?, updated_at = ?
		WHERE account_id = ? AND work_session_ref = ? AND deleted_at = '' AND status NOT IN ('deleting', 'deleted')`,
		existing.Record.ProjectionSeq, existing.ProjectionLeaseEpoch, existing.Record.DeviceId, existing.Record.Status, existing.Record.Title,
		existing.Record.WorkspaceRoot, existing.Record.PermissionMode,
		existing.Record.LatestReceiptJson, existing.TopicSummary,
		nowStr, nowStr, accountID, existing.Record.WorkSessionRef,
	); err != nil {
		return nil, nil, err
	}
	if err := upsertSessionFTSTx(ctx, tx, existing); err != nil {
		return nil, nil, err
	}

	if req.GetClearPendingAttention() {
		if _, err := tx.ExecContext(ctx, `DELETE FROM runtime_session_pending_attention WHERE account_id = ? AND work_session_ref = ?`, accountID, existing.Record.WorkSessionRef); err != nil {
			return nil, nil, err
		}
	}
	if att := req.GetPendingAttention(); att != nil && strings.TrimSpace(att.GetAttentionId()) != "" {
		var existingAcct, existingRef string
		attErr := tx.QueryRowContext(ctx, `SELECT account_id, work_session_ref FROM runtime_session_pending_attention WHERE attention_id = ?`, att.GetAttentionId()).Scan(&existingAcct, &existingRef)
		if attErr == nil && (existingAcct != accountID || existingRef != existing.Record.WorkSessionRef) {
			return nil, nil, errAttentionScopeConflict
		}
		if attErr != nil && !errors.Is(attErr, sql.ErrNoRows) {
			return nil, nil, attErr
		}
		// Force trust_scope to the verified carrier subject; never trust caller-supplied trust_scope.
		forcedTrustScope := "subject:" + strings.TrimSpace(carrierSubject)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO runtime_session_pending_attention(
				attention_id, account_id, work_session_ref, agent_binding,
				attention_kind, trust_scope, summary_json, expires_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(attention_id) DO UPDATE SET
				attention_kind = excluded.attention_kind,
				trust_scope = excluded.trust_scope,
				summary_json = excluded.summary_json,
				expires_at = excluded.expires_at,
				updated_at = excluded.updated_at
			WHERE runtime_session_pending_attention.account_id = excluded.account_id
			  AND runtime_session_pending_attention.work_session_ref = excluded.work_session_ref`,
			att.GetAttentionId(), accountID, existing.Record.WorkSessionRef, existing.Record.AgentBinding,
			att.GetAttentionKind(), forcedTrustScope, att.GetSummaryJson(), att.GetExpiresAt(), nowStr,
		); err != nil {
			return nil, nil, err
		}
	}

	if kind := strings.TrimSpace(req.GetMilestoneKind()); kind != "" && existing.Record.GetTrustTier() == "trusted" && existing.Record.GetSessionKind() != "channel_external" {
		var (
			paths       []byte
			routingGoal string
		)
		if existing.ContentRestricted {
			// Named Harness handoffs permit at most an opaque session reference and
			// content-free metadata in general Memory: exclude brief derivatives and
			// deliverable paths from milestone outbox rows.
			paths = []byte("[]")
			routingGoal = ""
		} else {
			var marshalErr error
			paths, marshalErr = json.Marshal(req.GetDeliverablePaths())
			if marshalErr != nil {
				return nil, nil, marshalErr
			}
			if err := tx.QueryRowContext(ctx, "SELECT routing_goal FROM runtime_session WHERE account_id=? AND work_session_ref=?", accountID, req.GetWorkSessionRef()).Scan(&routingGoal); err != nil {
				return nil, nil, err
			}
		}
		deliveryID := newID("milestone")
		if milestoneReceipt.MilestoneRef != "" {
			deliveryID = "milestone_" + sha256HexString(accountID+"\x00"+req.GetWorkSessionRef()+"\x00"+milestoneReceipt.MilestoneRef)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO runtime_session_milestone
			(delivery_id,account_id,agent_binding,work_session_ref,body_kind,kind,summary,deliverables)
			VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(delivery_id) DO NOTHING`, deliveryID, accountID, existing.Record.GetAgentBinding(), req.GetWorkSessionRef(), verifiedNS, kind, routingGoal, string(paths)); err != nil {
			return nil, nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return &runtimev1.ReportBodySessionProjectionResponse{
		Applied:              true,
		CurrentProjectionSeq: existing.Record.ProjectionSeq,
		StaleIgnored:         false,
	}, existing, nil
}

// @nimi-authority: rule.nimi.runtime.agent-participation.named-pc-handoff-recipient
func (st *Store) listPendingAttention(ctx context.Context, accountID, agent string, reader readerVisibilityFilter, now time.Time) ([]*runtimev1.PendingAttentionRecord, error) {
	// An ordinary carrier can see the status of an attention it owns even
	// without access to the session summary. Personal attention additionally
	// requires access to its task before the limit.
	scope, scopeArgs := reader.predicate(false)
	content, args := reader.predicate(true)
	args = append(args, accountID, formatRFC3339(now), agent, agent, reader.FullAccount, reader.SubjectScopeKey, personalScopeKey)
	args = append(args, scopeArgs...)
	rows, err := st.readDB.QueryContext(ctx, `
		SELECT a.attention_id,a.work_session_ref,a.agent_binding,a.attention_kind,a.trust_scope,
			CASE WHEN a.work_session_ref='' OR (`+content+`) THEN a.summary_json ELSE '{}' END,a.expires_at,a.updated_at
		FROM runtime_session_pending_attention a LEFT JOIN runtime_session s
			ON s.work_session_ref=a.work_session_ref AND s.account_id=a.account_id AND s.agent_binding=a.agent_binding
		WHERE a.account_id=? AND (a.expires_at='' OR julianday(a.expires_at)>julianday(?))
			AND (?='' OR a.agent_binding=?) AND (? OR a.trust_scope=?)
			AND (a.work_session_ref='' OR (s.deleted_at='' AND s.status NOT IN ('deleted','deleting')
				AND (s.publisher_scope_key<>? OR (`+scope+`))))
		ORDER BY a.updated_at DESC LIMIT 100`, args...,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []*runtimev1.PendingAttentionRecord
	for rows.Next() {
		rec := &runtimev1.PendingAttentionRecord{}
		if err := rows.Scan(
			&rec.AttentionId, &rec.WorkSessionRef, &rec.AgentBinding,
			&rec.AttentionKind, &rec.TrustScope, &rec.SummaryJson, &rec.ExpiresAt, &rec.UpdatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// RegisterPrimaryCompanionProjection registers a companion conversation anchor as a
// read-only projection (is_primary_companion = 1) without coupling to any hardcoded app_id.
func (st *Store) RegisterPrimaryCompanionProjection(ctx context.Context, accountID, agentBinding, workSessionRef, title string, now time.Time) error {
	nowStr := formatRFC3339(now)
	tx, err := st.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	_, err = tx.ExecContext(ctx, `
		INSERT INTO runtime_session(
			work_session_ref, account_id, agent_binding, session_kind, owner_body_kind,
			device_id, publisher_scope_key, is_primary_companion, is_general_inbox,
			title, status, trust_tier, permission_mode, latest_receipt_json,
			topic_summary, last_active_at, created_at, updated_at
		) VALUES (?, ?, ?, 'companion', 'brain', '', 'companion:primary', 1, 0, ?, 'active', 'trusted', 'companion', '{}', '', ?, ?, ?)
		ON CONFLICT(work_session_ref) DO UPDATE SET
			title = excluded.title,
			updated_at = excluded.updated_at`,
		workSessionRef, accountID, agentBinding, title, nowStr, nowStr, nowStr,
	)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (st *Store) sessionMemoryReads(ctx context.Context, account, session string) ([]cognitionmemory.MemoryReadSet, error) {
	rows, err := st.readDB.QueryContext(ctx, "SELECT binding,bank,lifecycle,ref FROM runtime_body_memory_read WHERE account_id=? AND work_session_ref=? ORDER BY binding,bank,lifecycle,ref", account, session)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var sets []cognitionmemory.MemoryReadSet
	for rows.Next() {
		var binding, bank, lifecycle, ref string
		if err := rows.Scan(&binding, &bank, &lifecycle, &ref); err != nil {
			return nil, err
		}
		if len(sets) == 0 || sets[len(sets)-1].BindingRef != binding || sets[len(sets)-1].BankRef != bank || sets[len(sets)-1].LifecycleRef != lifecycle || len(sets[len(sets)-1].Refs) >= 512 {
			sets = append(sets, cognitionmemory.MemoryReadSet{BindingRef: binding, BankRef: bank, LifecycleRef: lifecycle})
		}
		last := &sets[len(sets)-1]
		last.Refs = append(last.Refs, ref)
	}
	return sets, rows.Err()
}

// RestrictedSessionRef identifies a content-restricted named handoff session
// in sessions.db whose brief/topic content must never be replayed into general
// Cognition Memory or indexes.
type RestrictedSessionRef struct {
	AccountID      string
	AgentBinding   string
	WorkSessionRef string
}

// IsSessionContentRestricted requires a live session. A missing session must
// neither authorize a topic nor cause replay to discard a pending payload.
func (st *Store) IsSessionContentRestricted(ctx context.Context, agentBinding, workSessionRef string) (bool, error) {
	if st == nil || st.readDB == nil {
		return false, fmt.Errorf("agent session store unavailable")
	}
	agent := strings.TrimSpace(agentBinding)
	ref := strings.TrimSpace(workSessionRef)
	if agent == "" || ref == "" {
		return false, errSessionNotFound
	}
	var restricted int
	err := st.readDB.QueryRowContext(ctx,
		`SELECT content_restricted FROM runtime_session WHERE agent_binding = ? AND work_session_ref = ?
		 AND deleted_at = '' AND status NOT IN ('deleting', 'deleted')`,
		agent, ref,
	).Scan(&restricted)
	if errors.Is(err, sql.ErrNoRows) {
		return false, errSessionNotFound
	}
	return restricted != 0, err
}

// ListRestrictedSessions returns all content_restricted sessions in sessions.db.
func (st *Store) ListRestrictedSessions(ctx context.Context) ([]RestrictedSessionRef, error) {
	if st == nil || st.readDB == nil {
		return nil, fmt.Errorf("agent session store unavailable")
	}
	rows, err := st.readDB.QueryContext(
		ctx,
		`SELECT account_id, agent_binding, work_session_ref FROM runtime_session WHERE content_restricted != 0 ORDER BY agent_binding, work_session_ref`,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var refs []RestrictedSessionRef
	for rows.Next() {
		var item RestrictedSessionRef
		if err := rows.Scan(&item.AccountID, &item.AgentBinding, &item.WorkSessionRef); err != nil {
			return nil, err
		}
		refs = append(refs, item)
	}
	return refs, rows.Err()
}
