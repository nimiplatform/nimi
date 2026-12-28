package memoryv1

import (
	"context"
	"database/sql"
	"fmt"
)

func (c *Core) recallHits(ctx context.Context, request RecallRequest, filter recallFilter, pipeline PipelineName, hits []Memory) (RecallResult, error) {
	if request.IncludeRecentLife {
		var err error
		hits, err = c.includeRecentLife(ctx, request, filter, hits)
		if err != nil {
			return RecallResult{Outcome: errorOutcome(err), Pipeline: pipeline}, err
		}
	}
	if len(hits) == 0 {
		return RecallResult{Outcome: OutcomeNoHits, Pipeline: pipeline}, nil
	}
	return RecallResult{Outcome: OutcomeReady, Pipeline: pipeline, Hits: hits}, nil
}

// @nimi-authority: rule.nimi.cognition.memory.simulated-life-activity
func (c *Core) includeRecentLife(ctx context.Context, request RecallRequest, filter recallFilter, topicHits []Memory) ([]Memory, error) {
	tx, err := c.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := validateRecallSnapshotTx(ctx, tx, request); err != nil {
		return nil, err
	}
	query := `SELECT m.memory_ref,m.bank_ref,m.content,m.epistemic_status,m.lifecycle,m.occurred_at,m.updated_at,m.source_explanation,m.event_ref,m.scope_tag,m.slot_key FROM visible_session_memories m WHERE m.bank_ref=? AND m.lifecycle=? AND EXISTS (SELECT 1 FROM memory_lineage l WHERE l.memory_ref=m.memory_ref AND l.ref_type='source' AND l.ref_kind='life_change')`
	args := []any{request.BankRef, LifecycleCurrent}
	query += filter.clause
	args = append(args, filter.args...)
	query += ` ORDER BY m.occurred_at DESC,m.memory_ref LIMIT ?`
	args = append(args, min(2, max(1, request.Limit/2)))
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("recall recent life: %w", err)
	}
	recent, err := scanMemories(rows)
	if err != nil {
		return nil, err
	}
	if err := populateLineageTx(ctx, tx, recent); err != nil {
		return nil, err
	}
	refs := make([]string, 0, len(topicHits))
	for _, hit := range topicHits {
		refs = append(refs, hit.MemoryRef)
	}
	qualified, err := qualifyMemoryRefsTx(ctx, tx, request.BankRef, refs)
	if err != nil {
		return nil, err
	}
	current := make([]Memory, 0, len(topicHits))
	for _, hit := range topicHits {
		if qualified[hit.MemoryRef] {
			current = append(current, hit)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	hits := make([]Memory, 0, request.Limit)
	for _, m := range append(recent, current...) {
		if !seen[m.MemoryRef] && len(hits) < request.Limit {
			seen[m.MemoryRef] = true
			hits = append(hits, m)
		}
	}
	return hits, nil
}
