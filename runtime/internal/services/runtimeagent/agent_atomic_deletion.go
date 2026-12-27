package runtimeagent

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
)

// agentAtomicProjectionDeletionHook persists every Runtime Agent deletion
// target inside the Runtime state transaction. The Runtime snapshot rewrite
// and this hook therefore share one SQLite commit/rollback boundary.
func agentAtomicProjectionDeletionHook(
	svc *Service,
	localAgentRef string,
	chatSnapshot persistedPublicChatSurfaceState,
	removedAnchorIDs []string,
) (runtimeAgentStateTxHook, error) {
	if svc == nil || svc.stateRepo == nil {
		return nil, fmt.Errorf("runtime agent deletion store is unavailable")
	}
	ref := strings.TrimSpace(localAgentRef)
	if ref == "" {
		return nil, fmt.Errorf("runtime agent deletion local_agent_ref is required")
	}
	return func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM runtime_local_agent_behavioral_posture WHERE local_agent_ref = ?`, ref); err != nil {
			return fmt.Errorf("delete Runtime behavioral posture: %w", err)
		}
		if err := deleteLocalAgentSourceSnapshotV2Tx(tx, ref); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM runtime_display_preference WHERE local_agent_ref = ?`, ref); err != nil {
			return fmt.Errorf("delete display preference: %w", err)
		}
		if _, err := tx.Exec(`
			DELETE FROM runtime_realm_source_materialization_replay_v3
			WHERE (materializer_account_id, request_id) IN (
				SELECT materializer_account_id, request_id
				FROM runtime_realm_source_materialization_attempt_v3
				WHERE local_agent_ref = ?
			)
		`, ref); err != nil {
			return fmt.Errorf("delete Realm source materialization v3 replay ledger: %w", err)
		}
		if _, err := tx.Exec(`DELETE FROM runtime_realm_source_materialization_attempt_v3 WHERE local_agent_ref = ?`, ref); err != nil {
			return fmt.Errorf("delete Realm source materialization v3 safe result: %w", err)
		}
		rows, err := tx.Query(`SELECT anchor_id FROM runtime_conversation_anchor WHERE local_agent_ref=? AND anchor_json IS NOT NULL`, ref)
		if err != nil {
			return err
		}
		anchorIDs := append([]string(nil), removedAnchorIDs...)
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				_ = rows.Close()
				return err
			}
			anchorIDs = append(anchorIDs, id)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		chatSnapshot.AnchorScope = uniqueAgentDeletionStrings(anchorIDs)
		for _, anchorID := range chatSnapshot.AnchorScope {
			if _, err := tx.Exec(`DELETE FROM runtime_local_agent_meta WHERE key = ?`, runtimeAgentConversationAnchorMetadataKey(anchorID)); err != nil {
				return fmt.Errorf("delete conversation anchor metadata: %w", err)
			}
		}
		if len(chatSnapshot.AnchorScope) > 0 {
			if err := persistPublicChatSurfaceStateTx(tx, chatSnapshot); err != nil {
				return fmt.Errorf("persist public chat deletion snapshot: %w", err)
			}
		}
		// @nimi-authority: rule.nimi.runtime.agent-service.r054
		if _, err := appactivity.RemoveAgentActivityTx(context.Background(), tx, ref, time.Now()); err != nil {
			return fmt.Errorf("delete LocalAgent App activity: %w", err)
		}
		return nil
	}, nil
}

// Hold one writer reservation through the live transaction and every owned
// recovery copy. A failed cleanup leaves the durable termination fence for retry.
func (s *Service) commitAgentProjectionDeletion(ctx context.Context, identity localAgentIdentity, persist runtimeAgentStateTxHook) error {
	return s.backend.WithSerializedWriter(ctx, func(ctx context.Context) error {
		return s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
			if persist != nil {
				if err := persist(tx); err != nil {
					return err
				}
			}
			// Keep an explicit empty preference so deletion cannot re-enable
			// first-use preselection or silently select a replacement partner.
			if _, err := tx.ExecContext(ctx, `INSERT INTO runtime_local_agent_meta(key, value) VALUES (?, '')
				ON CONFLICT(key) DO UPDATE SET value='' WHERE value=?`, personalAgentPinKey(identity.OwnerUserID), identity.LocalAgentRef); err != nil {
				return fmt.Errorf("clear deleted Agent pin: %w", err)
			}
			if err := deleteAgentPresentationMaterials(tx, identity, false); err != nil {
				return err
			}
			return s.backend.RewriteRecoverySnapshots(ctx, func(backup *sql.Tx) error {
				return deleteAgentPresentationMaterials(backup, identity, true)
			})
		})
	})
}

// The Beta table remains untouched during normal reads, recovery and edits.
// Both generations store bytes under the exact local Agent reference. Only
// the live owner or a matching identity in a recovery copy permits deletion.
func deleteAgentPresentationMaterials(tx *sql.Tx, identity localAgentIdentity, recovery bool) error {
	ownerVerified := !recovery
	for _, table := range []string{"runtime_agent_presentation_material", "runtime_agent_presentation_asset"} {
		var present bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)`, table).Scan(&present); err != nil {
			return fmt.Errorf("check presentation material table: %w", err)
		}
		if !present {
			continue
		}
		if !ownerVerified {
			var ownedRows bool
			if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM "+table+" WHERE local_agent_ref=?)", identity.LocalAgentRef).Scan(&ownedRows); err != nil {
				return fmt.Errorf("check recovery presentation materials: %w", err)
			}
			if !ownedRows {
				continue
			}
			var stored string
			if err := tx.QueryRow(`SELECT agent_json FROM runtime_local_agent WHERE local_agent_ref=?`, identity.LocalAgentRef).Scan(&stored); err != nil {
				return fmt.Errorf("resolve presentation recovery owner: %w", err)
			}
			entry, err := decodeStoredAgent([]byte(stored))
			if err != nil {
				return fmt.Errorf("read presentation recovery owner: %w", err)
			}
			if err := validateLocalAgentRecordIdentity(entry.Agent, identity); err != nil {
				return fmt.Errorf("verify presentation recovery owner: %w", err)
			}
			ownerVerified = true
		}
		if _, err := tx.Exec("DELETE FROM "+table+" WHERE local_agent_ref=?", identity.LocalAgentRef); err != nil {
			return fmt.Errorf("delete runtime agent presentation materials: %w", err)
		}
	}
	return nil
}

func uniqueAgentDeletionStrings(values []string) []string {
	out := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, exists := seen[trimmed]; exists {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}
