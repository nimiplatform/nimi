package memoryv1

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
)

// CorrectionTarget contains only the metadata needed to authorize a correction.
type CorrectionTarget struct {
	ScopeTag   string
	HasContent bool
	SessionRef string
}

func (c *Core) QualifyCorrectionTarget(ctx context.Context, bindingRef, bankRef, lifecycleRef, memoryRef string) (CorrectionTarget, error) {
	if !validOpaqueRef(memoryRef) {
		return CorrectionTarget{}, contractError(OutcomeInvalid, "correction_target")
	}
	tx, err := c.beginQualifiedRead(ctx, bindingRef, bankRef, lifecycleRef)
	if err != nil {
		return CorrectionTarget{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var target CorrectionTarget
	err = tx.QueryRowContext(ctx, `
		SELECT m.scope_tag, m.content <> '', COALESCE(l.ref_value, '')
		FROM visible_session_memories m
		LEFT JOIN memory_lineage l ON l.memory_ref = m.memory_ref AND l.ref_type = 'source' AND l.ref_kind = 'session'
		WHERE m.bank_ref = ? AND m.memory_ref = ? AND m.lifecycle = ?`, bankRef, memoryRef, LifecycleCurrent).
		Scan(&target.ScopeTag, &target.HasContent, &target.SessionRef)
	if err != nil {
		return CorrectionTarget{}, fmt.Errorf("qualify correction target: %w", err)
	}
	return target, tx.Commit()
}

// QualifyMemoryRefs rechecks bounded consumed references without returning
// content, creating Recall work or inspecting derived indexes.
func (c *Core) QualifyMemoryRefs(ctx context.Context, bindingRef, bankRef, lifecycleRef string, refs []string) (map[string]bool, error) {
	if len(refs) > 8192 {
		return nil, contractError(OutcomeInvalid, "memory_read_set")
	}
	for _, ref := range refs {
		if !validOpaqueRef(ref) {
			return nil, contractError(OutcomeInvalid, "memory_read_ref")
		}
	}
	tx, err := c.beginQualifiedRead(ctx, bindingRef, bankRef, lifecycleRef)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	result, err := qualifyMemoryRefsTx(ctx, tx, bankRef, refs)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}

func (c *Core) beginQualifiedRead(ctx context.Context, bindingRef, bankRef, lifecycleRef string) (*sql.Tx, error) {
	if !validOpaqueRef(bindingRef) || !validOpaqueRef(bankRef) || !validOpaqueRef(lifecycleRef) {
		return nil, contractError(OutcomeInvalid, "memory_read_set")
	}
	tx, err := c.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	if err := validateRecallSnapshotTx(ctx, tx, RecallRequest{BindingRef: bindingRef, BankRef: bankRef, LifecycleRef: lifecycleRef}); err != nil {
		_ = tx.Rollback()
		return nil, err
	}
	return tx, nil
}

func qualifyMemoryRefsTx(ctx context.Context, tx *sql.Tx, bankRef string, refs []string) (map[string]bool, error) {
	raw, err := json.Marshal(refs)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT memory_ref FROM visible_session_memories WHERE bank_ref=? AND lifecycle=? AND memory_ref IN (SELECT value FROM json_each(?))`, bankRef, LifecycleCurrent, string(raw))
	if err != nil {
		return nil, fmt.Errorf("qualify memory reads: %w", err)
	}
	result := map[string]bool{}
	for rows.Next() {
		var ref string
		if err := rows.Scan(&ref); err != nil {
			_ = rows.Close()
			return nil, err
		}
		result[ref] = true
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	return result, nil
}
