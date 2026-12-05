package aiconfig

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

// RemoteModelCatalogIDRewriter maps a persisted cloud target's
// (accountNamespace, connectorRef, provider, providerModelID, remoteModelCatalogID)
// to a migrated remoteModelCatalogID when fail-closed startup migration applies.
type RemoteModelCatalogIDRewriter func(accountNamespace, connectorRef, provider, providerModelID, remoteModelCatalogID string) (string, bool)

func rewriteAIConfigRemoteModelCatalogIDs(
	accountNamespace string,
	config *runtimev1.AIConfig,
	rewrite RemoteModelCatalogIDRewriter,
) (*runtimev1.AIConfig, int, error) {
	if config == nil || rewrite == nil {
		return nil, 0, nil
	}
	cloned := cloneConfig(config)
	changed := 0
	for _, capability := range cloned.GetCapabilities() {
		cloud := capability.GetCloud()
		if cloud == nil {
			continue
		}
		target := cloud.GetProviderModelTarget()
		if target == nil || target.Fields == nil {
			continue
		}
		connectorRef := strings.TrimSpace(cloud.GetConnectorRef())
		provider := strings.TrimSpace(target.Fields["provider"].GetStringValue())
		providerModelID := strings.TrimSpace(target.Fields["providerModelId"].GetStringValue())
		oldID := strings.TrimSpace(target.Fields["remoteModelCatalogId"].GetStringValue())
		if connectorRef == "" || provider == "" || providerModelID == "" || oldID == "" {
			continue
		}
		nextID, ok := rewrite(accountNamespace, connectorRef, provider, providerModelID, oldID)
		nextID = strings.TrimSpace(nextID)
		if !ok || nextID == "" || nextID == oldID {
			continue
		}
		target.Fields["remoteModelCatalogId"] = structpb.NewStringValue(nextID)
		changed++
	}
	if changed == 0 {
		return nil, 0, nil
	}
	canonical, err := Canonicalize(cloned)
	if err != nil {
		return nil, 0, fmt.Errorf("canonicalize migrated AIConfig: %w", err)
	}
	return canonical, changed, nil
}

// MigrateRemoteModelCatalogIDs rewrites matching cloud target catalog IDs
// in-place across all stored configurations. It is idempotent and writes only
// rows that changed.
func (s *MemoryStore) MigrateRemoteModelCatalogIDs(ctx context.Context, rewrite RemoteModelCatalogIDRewriter) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if s == nil || rewrite == nil {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	migratedRows := 0
	for key, row := range s.rows {
		updated, changed, err := rewriteAIConfigRemoteModelCatalogIDs(key.accountNamespace, row.config, rewrite)
		if err != nil {
			return 0, err
		}
		if changed == 0 {
			continue
		}
		row.config = updated
		s.rows[key] = row
		migratedRows++
	}
	return migratedRows, nil
}

// MigrateRemoteModelCatalogIDs rewrites matching cloud target catalog IDs
// atomically across healthy rows in runtime_ai_config. Corrupt individual rows
// are skipped and left for their owning App's repair path rather than blocking
// Runtime startup. It is idempotent and performs zero UPDATEs when no rows
// require migration.
func (s *SQLiteStore) MigrateRemoteModelCatalogIDs(ctx context.Context, rewrite RemoteModelCatalogIDRewriter) (int, error) {
	return s.MigrateRemoteModelCatalogIDsWithLogger(ctx, nil, rewrite)
}

// MigrateRemoteModelCatalogIDsWithLogger migrates healthy runtime_ai_config
// rows while logging any skipped corrupt individual rows.
func (s *SQLiteStore) MigrateRemoteModelCatalogIDsWithLogger(ctx context.Context, logger *slog.Logger, rewrite RemoteModelCatalogIDRewriter) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if s == nil || s.backend == nil || rewrite == nil {
		return 0, nil
	}
	type pendingRowUpdate struct {
		accountNamespace string
		ownerKind        int32
		ownerID          string
		configRef        string
		blob             []byte
	}
	migratedRows := 0
	err := s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT account_namespace, owner_kind, owner_id, config_ref, config_blob FROM runtime_ai_config ORDER BY account_namespace, owner_kind, owner_id, config_ref`)
		if err != nil {
			return fmt.Errorf("read runtime_ai_config for migration: %w", err)
		}
		var updates []pendingRowUpdate
		for rows.Next() {
			var accountNamespace, ownerID, configRef string
			var ownerKind int32
			var raw []byte
			if err := rows.Scan(&accountNamespace, &ownerKind, &ownerID, &configRef, &raw); err != nil {
				_ = rows.Close()
				return err
			}
			cfg := &runtimev1.AIConfig{}
			if err := proto.Unmarshal(raw, cfg); err != nil {
				if logger != nil {
					logger.Warn("skipping corrupt runtime_ai_config row during remoteModelCatalogId migration",
						"owner_id", ownerID,
						"config_ref", configRef,
						"error", err,
					)
				}
				continue
			}
			updated, changed, err := rewriteAIConfigRemoteModelCatalogIDs(accountNamespace, cfg, rewrite)
			if err != nil {
				if logger != nil {
					logger.Warn("skipping invalid runtime_ai_config row during remoteModelCatalogId migration",
						"owner_id", ownerID,
						"config_ref", configRef,
						"error", err,
					)
				}
				continue
			}
			if changed == 0 {
				continue
			}
			encoded, err := proto.MarshalOptions{Deterministic: true}.Marshal(updated)
			if err != nil {
				_ = rows.Close()
				return err
			}
			updates = append(updates, pendingRowUpdate{
				accountNamespace: accountNamespace,
				ownerKind:        ownerKind,
				ownerID:          ownerID,
				configRef:        configRef,
				blob:             encoded,
			})
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		for _, u := range updates {
			if _, err := tx.ExecContext(ctx,
				`UPDATE runtime_ai_config SET config_blob = ? WHERE account_namespace = ? AND owner_kind = ? AND owner_id = ? AND config_ref = ?`,
				u.blob, u.accountNamespace, u.ownerKind, u.ownerID, u.configRef,
			); err != nil {
				return fmt.Errorf("update migrated runtime_ai_config row: %w", err)
			}
		}
		migratedRows = len(updates)
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("migrate runtime_ai_config remoteModelCatalogId: %w", err)
	}
	return migratedRows, nil
}
