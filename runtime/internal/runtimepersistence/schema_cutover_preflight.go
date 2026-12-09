package runtimepersistence

import (
	"database/sql"
	"errors"
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/storedformat"
)

const (
	aiConfigSlotStorageOwner             = "runtimepersistence.ai-config-slot"
	localAgentSourceSnapshotStorageOwner = "runtimepersistence.local-agent-source-snapshot"
)

var requiredLocalAgentSourceSnapshotV3Columns = []string{
	"local_agent_ref",
	"snapshot_schema_version",
	"snapshot_hash",
	"captured_at",
	"packet_id",
	"packet_hash",
	"realm_issuer",
	"signing_key_fingerprint",
	"source_kind",
	"source_id",
	"world_id",
	"source_hash",
	"world_content_hash",
	"coverage_hash",
	"materialization_context_hash",
	"payload_hash",
	"ordered_component_set_hash",
	"closure_set_manifest_hash",
	"normalization_version",
	"compiler_compatibility_version",
	"typed_snapshot_json",
}

// @nimi-authority: rule.nimi.runtime.service-operations.r092
// PreflightStoredAIConfigSlot recognizes pre-cutover runtime_ai_config storage
// lacking the slot_id column before schema initialization can write to the
// selected root. An absent table is a fresh schema, while an unreadable
// database remains an unclassified startup failure.
func PreflightStoredAIConfigSlot(localStatePath string) *storedformat.Refusal {
	err := InspectStoredDatabase(localStatePath, validateAIConfigSlotStorage)
	refusal, _ := storedformat.As(err)
	return refusal
}

func validateAIConfigSlotStorage(db *sql.DB) error {
	var columns, slotColumns int
	if err := db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(lower(name) = 'slot_id'), 0)
		FROM pragma_table_info('runtime_ai_config')`).Scan(&columns, &slotColumns); err != nil {
		return err
	}
	if columns == 0 || slotColumns != 0 {
		return nil
	}
	return storedformat.Refuse(aiConfigSlotStorageOwner, storedformat.OfflineConversion, runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_AI_CONFIG_SLOT_CONVERSION,
		errors.New("unsupported AIConfig slot schema: runtime_ai_config lacks slot_id and requires explicit offline conversion or a fresh data root while Runtime is stopped"))
}

// @nimi-authority: rule.nimi.runtime.service-operations.r092
// PreflightStoredLocalAgentSourceSnapshot recognizes pre-cutover
// runtime_local_agent_source_snapshot_v2 storage missing required v3 columns
// or the snapshot_schema_version = 3 check constraint before schema
// initialization can write to the selected root. An absent table is a fresh
// schema, while an unreadable database remains an unclassified startup failure.
func PreflightStoredLocalAgentSourceSnapshot(localStatePath string) *storedformat.Refusal {
	err := InspectStoredDatabase(localStatePath, validateLocalAgentSourceSnapshotStorage)
	refusal, _ := storedformat.As(err)
	return refusal
}

func validateLocalAgentSourceSnapshotStorage(db *sql.DB) error {
	var ddl sql.NullString
	err := db.QueryRow(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'runtime_local_agent_source_snapshot_v2'`).Scan(&ddl)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	rows, err := db.Query(`SELECT lower(name) FROM pragma_table_info('runtime_local_agent_source_snapshot_v2')`)
	if err != nil {
		return err
	}
	present := make(map[string]struct{}, len(requiredLocalAgentSourceSnapshotV3Columns))
	for rows.Next() {
		var col string
		if scanErr := rows.Scan(&col); scanErr != nil {
			_ = rows.Close()
			return scanErr
		}
		present[col] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, required := range requiredLocalAgentSourceSnapshotV3Columns {
		if _, ok := present[required]; !ok {
			return storedformat.Refuse(localAgentSourceSnapshotStorageOwner, storedformat.OfflineConversion, runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_AGENT_SOURCE_SNAPSHOT_CONVERSION,
				fmt.Errorf("unsupported LocalAgent source snapshot schema: missing required v3 column %s", required))
		}
	}
	if !hasSnapshotSchemaVersionV3Check(ddl.String) {
		return storedformat.Refuse(localAgentSourceSnapshotStorageOwner, storedformat.OfflineConversion, runtimev1.RuntimeMaintenanceCause_RUNTIME_MAINTENANCE_CAUSE_AGENT_SOURCE_SNAPSHOT_CONVERSION,
			errors.New("unsupported LocalAgent source snapshot schema: snapshot_schema_version must be hard-cut to 3"))
	}
	return nil
}

func hasSnapshotSchemaVersionV3Check(ddl string) bool {
	normalized := strings.ToLower(strings.Join(strings.Fields(ddl), " "))
	return strings.Contains(normalized, "check(snapshot_schema_version = 3)") ||
		strings.Contains(normalized, "check (snapshot_schema_version = 3)") ||
		strings.Contains(normalized, "check(snapshot_schema_version=3)") ||
		strings.Contains(normalized, "check (snapshot_schema_version=3)")
}
