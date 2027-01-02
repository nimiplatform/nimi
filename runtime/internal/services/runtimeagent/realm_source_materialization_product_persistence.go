package runtimeagent

import (
	"bytes"
	"database/sql"
	"fmt"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"sort"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type preparedRealmSourceMaterializationProductV3 struct {
	svc              *Service
	localAgentRef    string
	previousEntry    *agentEntry
	hadEntry         bool
	initialPin       bool
	media            []accountservice.PartnerFile
	previousEvents   []*agentEvent
	previousSequence uint64
	persisted        persistedRuntimeAgentState
	committedEvents  []*agentEvent
	snapshot         localAgentSourceSnapshotV2
	encodedSnapshot  []byte
	provenanceKey    string
	partition        localAgentSourcePartitionV1
	turnSourceView   localAgentTurnSourceViewV1
	memorySubjectRef string
	commitMu         sync.Mutex
	commitAttempted  bool
	finalizeOnce     sync.Once
}

func (p *preparedRealmSourceMaterializationProductV3) commitTx(tx *sql.Tx) error {
	if p == nil || p.svc == nil || p.svc.stateRepo == nil || tx == nil {
		return fmt.Errorf("prepared Realm source materialization product is unavailable")
	}
	p.commitMu.Lock()
	if p.commitAttempted {
		p.commitMu.Unlock()
		return fmt.Errorf("prepared Realm source materialization product transaction was already attempted")
	}
	p.commitAttempted = true
	p.commitMu.Unlock()
	// @nimi-authority: rule.nimi.runtime.agent-service.r051
	// The prepare lock remains held through this atomic commit. Check after the
	// replay ledger, but before any product or Memory binding is persisted.
	sourceRef := sourceMaterializationProtoRefV3(p.snapshot.Semantic.SourceRef)
	accountID := p.svc.agents[p.localAgentRef].Agent.GetOwnerUserId()
	for ref, existing := range p.svc.agents {
		if ref == p.localAgentRef || existing.Agent.GetOwnerUserId() != accountID ||
			existing.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATED {
			continue
		}
		if p.initialPin {
			return sourceMaterializationV3Error(sourceMaterializationFailureRequestConflictV3, "personal inventory is no longer empty")
		}
		if sameMaterializedCharacter(existing.Agent.GetSourceContextStatus().GetSourceRef(), sourceRef) {
			return sourceMaterializationV3Error(sourceMaterializationFailureRequestConflictV3, "this Character already has a partner on this device")
		}
	}
	if p.initialPin {
		result, err := tx.Exec(`INSERT INTO runtime_local_agent_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`, personalAgentPinKey(accountID), p.localAgentRef)
		if err != nil {
			return fmt.Errorf("store initial personal Agent pin: %w", err)
		}
		if inserted, err := result.RowsAffected(); err != nil {
			return fmt.Errorf("check initial personal Agent pin: %w", err)
		} else if inserted == 0 {
			return sourceMaterializationV3Error(sourceMaterializationFailureRequestConflictV3, "personal Agent preference already exists")
		}
	}
	if err := p.svc.stateRepo.persistSnapshotTx(tx, p.persisted, nil); err != nil {
		return err
	}
	if !p.hadEntry && p.svc.cognitionMemoryStore != nil {
		if _, err := p.svc.cognitionMemoryStore.CreateAgentBindingTx(tx, p.localAgentRef, p.memorySubjectRef, true); err != nil {
			return fmt.Errorf("create Cognition Memory binding with Realm materialization: %w", err)
		}
	}
	if err := persistEncodedLocalAgentSourceSnapshotV2Tx(tx, p.snapshot, p.encodedSnapshot, p.provenanceKey); err != nil {
		return err
	}
	return persistPartnerMedia(tx, p.localAgentRef, p.media)
}

func (p *preparedRealmSourceMaterializationProductV3) committed() {
	if p == nil || p.svc == nil {
		return
	}
	p.finalizeOnce.Do(func() {
		if p.svc.turnSourceViews == nil {
			p.svc.turnSourceViews = make(map[string]localAgentTurnSourceViewV1)
		}
		p.svc.turnSourceViews[p.localAgentRef] = p.turnSourceView
		targets := p.svc.eventStreamRuntime().matchingSubscribersLocked(p.committedEvents)
		p.svc.mu.Unlock()
		p.svc.eventStreamRuntime().broadcast(p.committedEvents, targets)
	})
}

func (p *preparedRealmSourceMaterializationProductV3) rolledBack() {
	if p == nil || p.svc == nil {
		return
	}
	p.finalizeOnce.Do(func() {
		if p.hadEntry {
			p.svc.agents[p.localAgentRef] = p.previousEntry
		} else {
			delete(p.svc.agents, p.localAgentRef)
		}
		p.svc.events = p.previousEvents
		p.svc.sequence = p.previousSequence
		p.svc.mu.Unlock()
	})
}

func persistLocalAgentSourceSnapshotV2Tx(tx *sql.Tx, snapshot localAgentSourceSnapshotV2) error {
	if tx == nil {
		return fmt.Errorf("LocalAgent source snapshot transaction is required")
	}
	typed, err := encodeLocalAgentSourceSnapshotV2(snapshot)
	if err != nil {
		return err
	}
	provenanceKey, err := localAgentRealmSourceProvenanceKeyForValidatedSnapshotV3(snapshot)
	if err != nil {
		return err
	}
	return persistEncodedLocalAgentSourceSnapshotV2Tx(tx, snapshot, typed, provenanceKey)
}

func persistEncodedLocalAgentSourceSnapshotV2Tx(tx *sql.Tx, snapshot localAgentSourceSnapshotV2, typed []byte, provenanceKey string) error {
	if tx == nil {
		return fmt.Errorf("LocalAgent source snapshot transaction is required")
	}
	if len(typed) == 0 || provenanceKey == "" {
		return fmt.Errorf("LocalAgent source snapshot encoded payload is incomplete")
	}
	if _, err := tx.Exec(`
		INSERT INTO runtime_local_agent_source_snapshot_v2(
			local_agent_ref, snapshot_schema_version, snapshot_hash, captured_at,
			packet_id, packet_hash, realm_issuer, signing_key_fingerprint,
			source_kind, source_id, world_id, source_hash, world_content_hash,
			coverage_hash, materialization_context_hash, payload_hash,
			ordered_component_set_hash, closure_set_manifest_hash,
			normalization_version, compiler_compatibility_version, typed_snapshot_json
		) VALUES (?, 3, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, snapshot.LocalAgentRef, snapshot.SnapshotHash, snapshot.CapturedAt,
		snapshot.PacketID, snapshot.PacketHash, snapshot.RealmIssuer, snapshot.SigningKeyFingerprint,
		snapshot.Semantic.SourceRef.Kind, snapshot.Semantic.SourceRef.ID, snapshot.Semantic.SourceRef.WorldID,
		snapshot.Semantic.SourceHash, snapshot.Semantic.WorldContentHash, snapshot.Semantic.CoverageHash,
		snapshot.Semantic.MaterializationContextHash, snapshot.Semantic.PayloadHash,
		snapshot.Semantic.OrderedComponentSetHash, snapshot.Semantic.ClosureSetManifestHash,
		snapshot.NormalizationVersion, snapshot.CompilerCompatibilityVersion, typed); err != nil {
		return fmt.Errorf("insert LocalAgent source snapshot v2: %w", err)
	}
	if _, err := tx.Exec(`
		INSERT INTO runtime_local_agent_source_provenance_v3(
			provenance_key, local_agent_ref, snapshot_hash, materialization_context_hash
		) VALUES (?, ?, ?, ?)
	`, provenanceKey, snapshot.LocalAgentRef, snapshot.SnapshotHash, snapshot.Semantic.MaterializationContextHash); err != nil {
		return fmt.Errorf("insert Realm source provenance v3: %w", err)
	}
	_, readbackKey, readbackBytes, err := readLocalAgentSourceSnapshotWithRawV2Tx(tx, snapshot.LocalAgentRef)
	if err != nil {
		return err
	}
	if readbackKey != provenanceKey || !bytes.Equal(readbackBytes, typed) {
		return fmt.Errorf("LocalAgent source snapshot v2 strict readback mismatch")
	}
	return nil
}

func readLocalAgentSourceSnapshotV2Tx(tx *sql.Tx, localAgentRef string) (localAgentSourceSnapshotV2, string, error) {
	snapshot, provenanceKey, _, err := readLocalAgentSourceSnapshotWithRawV2Tx(tx, localAgentRef)
	return snapshot, provenanceKey, err
}

func readLocalAgentSourceSnapshotWithRawV2Tx(tx *sql.Tx, localAgentRef string) (localAgentSourceSnapshotV2, string, []byte, error) {
	var (
		rowLocalAgentRef, snapshotHash, capturedAt, packetID, packetHash string
		realmIssuer, signingKeyFingerprint                               string
		sourceKind, sourceID, worldID, sourceHash                        string
		worldContentHash, coverageHash, materializationContextHash       string
		payloadHash, orderedComponentSetHash, closureSetManifestHash     string
		normalizationVersion, compilerCompatibilityVersion               string
		typed                                                            []byte
		schemaVersion                                                    int
	)
	err := tx.QueryRow(`
		SELECT local_agent_ref, snapshot_schema_version, snapshot_hash, captured_at,
			packet_id, packet_hash, realm_issuer, signing_key_fingerprint,
			source_kind, source_id, world_id, source_hash, world_content_hash,
			coverage_hash, materialization_context_hash, payload_hash,
			ordered_component_set_hash, closure_set_manifest_hash,
			normalization_version, compiler_compatibility_version, typed_snapshot_json
		FROM runtime_local_agent_source_snapshot_v2 WHERE local_agent_ref = ?
	`, strings.TrimSpace(localAgentRef)).Scan(
		&rowLocalAgentRef, &schemaVersion, &snapshotHash, &capturedAt,
		&packetID, &packetHash, &realmIssuer, &signingKeyFingerprint,
		&sourceKind, &sourceID, &worldID, &sourceHash, &worldContentHash,
		&coverageHash, &materializationContextHash, &payloadHash,
		&orderedComponentSetHash, &closureSetManifestHash,
		&normalizationVersion, &compilerCompatibilityVersion, &typed,
	)
	if err != nil {
		return localAgentSourceSnapshotV2{}, "", nil, fmt.Errorf("read LocalAgent source snapshot v2: %w", err)
	}
	snapshot, err := decodeLocalAgentSourceSnapshotV2(typed)
	if err != nil {
		return localAgentSourceSnapshotV2{}, "", nil, err
	}
	if schemaVersion != 3 || rowLocalAgentRef != snapshot.LocalAgentRef || snapshotHash != snapshot.SnapshotHash ||
		capturedAt != snapshot.CapturedAt || packetID != snapshot.PacketID || packetHash != snapshot.PacketHash ||
		realmIssuer != snapshot.RealmIssuer || signingKeyFingerprint != snapshot.SigningKeyFingerprint ||
		sourceKind != snapshot.Semantic.SourceRef.Kind || sourceID != snapshot.Semantic.SourceRef.ID ||
		worldID != snapshot.Semantic.SourceRef.WorldID || sourceHash != snapshot.Semantic.SourceHash ||
		worldContentHash != snapshot.Semantic.WorldContentHash || coverageHash != snapshot.Semantic.CoverageHash ||
		materializationContextHash != snapshot.Semantic.MaterializationContextHash || payloadHash != snapshot.Semantic.PayloadHash ||
		orderedComponentSetHash != snapshot.Semantic.OrderedComponentSetHash || closureSetManifestHash != snapshot.Semantic.ClosureSetManifestHash ||
		normalizationVersion != snapshot.NormalizationVersion || compilerCompatibilityVersion != snapshot.CompilerCompatibilityVersion {
		return localAgentSourceSnapshotV2{}, "", nil, fmt.Errorf("LocalAgent source snapshot v2 column binding mismatch")
	}
	var provenanceKey, provenanceSnapshotHash, provenanceContextHash string
	if err := tx.QueryRow(`
		SELECT provenance_key, snapshot_hash, materialization_context_hash
		FROM runtime_local_agent_source_provenance_v3 WHERE local_agent_ref = ?
	`, rowLocalAgentRef).Scan(&provenanceKey, &provenanceSnapshotHash, &provenanceContextHash); err != nil {
		return localAgentSourceSnapshotV2{}, "", nil, fmt.Errorf("read Realm source provenance v3: %w", err)
	}
	expectedProvenanceKey, err := localAgentRealmSourceProvenanceKeyForValidatedSnapshotV3(snapshot)
	if err != nil {
		return localAgentSourceSnapshotV2{}, "", nil, fmt.Errorf("derive Realm source provenance v3 key: %w", err)
	}
	if provenanceKey != expectedProvenanceKey || provenanceSnapshotHash != snapshot.SnapshotHash ||
		provenanceContextHash != snapshot.Semantic.MaterializationContextHash {
		return localAgentSourceSnapshotV2{}, "", nil, fmt.Errorf("Realm source provenance v3 binding mismatch")
	}
	return snapshot, provenanceKey, typed, nil
}

func localAgentSourceContextStatusV2(snapshot localAgentSourceSnapshotV2) *runtimev1.LocalAgentSourceContextStatus {
	lorebookReady, lorebookItemCount, lorebookEstimatedTokens := localAgentLorebookStatusProjectionV1(snapshot)
	return localAgentSourceContextStatusWithLorebookV2(snapshot, lorebookReady, lorebookItemCount, lorebookEstimatedTokens)
}

func localAgentSourceContextStatusWithLorebookV2(snapshot localAgentSourceSnapshotV2, lorebookReady bool, lorebookItemCount uint32, lorebookEstimatedTokens uint64) *runtimev1.LocalAgentSourceContextStatus {
	capturedAt, _ := time.Parse(time.RFC3339Nano, snapshot.CapturedAt)
	return &runtimev1.LocalAgentSourceContextStatus{
		SchemaVersion: runtimev1.AgentLocalSourceContextSchemaVersion_AGENT_LOCAL_SOURCE_CONTEXT_SCHEMA_VERSION_V2,
		Ready:         true, State: runtimev1.AgentLocalSourceContextState_AGENT_LOCAL_SOURCE_CONTEXT_STATE_READY,
		ReasonCode:    runtimev1.AgentContextProjectionReasonCode_AGENT_CONTEXT_PROJECTION_REASON_CODE_NONE,
		LocalAgentRef: snapshot.LocalAgentRef, SourceRef: sourceMaterializationProtoRefV3(snapshot.Semantic.SourceRef),
		SourceSchemaVersion:   snapshot.Semantic.Source.SchemaVersion,
		SnapshotSchemaVersion: runtimev1.AgentLocalSourceSnapshotSchemaVersion_AGENT_LOCAL_SOURCE_SNAPSHOT_SCHEMA_VERSION_V3,
		SnapshotHash:          snapshot.SnapshotHash, CapturedAt: timestamppb.New(capturedAt),
		WorldContentHash:           snapshot.Semantic.WorldContentHash,
		MaterializationContextHash: snapshot.Semantic.MaterializationContextHash,
		CoverageSections:           localAgentSourceCoverageProjectionV2(snapshot),
		LorebookReady:              lorebookReady,
		LorebookItemCount:          lorebookItemCount,
		LorebookEstimatedTokens:    lorebookEstimatedTokens,
	}
}

func localAgentLorebookStatusProjectionV1(snapshot localAgentSourceSnapshotV2) (bool, uint32, uint64) {
	view, err := localAgentTurnSourceViewFromSnapshotV1(snapshot)
	if err != nil {
		return false, 0, 0
	}
	return localAgentLorebookStatusFromTurnSourceViewV1(view)
}

func localAgentLorebookStatusFromTurnSourceViewV1(view localAgentTurnSourceViewV1) (bool, uint32, uint64) {
	lanes, err := compileAgentTurnLorebookViewV1(view)
	if err != nil {
		return false, 0, 0
	}
	var itemCount uint32
	var estimatedTokens uint64
	for _, laneID := range agentTurnContextFixedLaneOrder {
		for _, item := range lanes[laneID] {
			tokens, tokenErr := estimateAgentTurnContextItemTokens(item)
			if tokenErr != nil || itemCount == ^uint32(0) {
				return false, 0, 0
			}
			nextTokens, ok := addAgentTurnContextTokens(estimatedTokens, tokens)
			if !ok {
				return false, 0, 0
			}
			itemCount++
			estimatedTokens = nextTokens
		}
	}
	return itemCount > 0 && estimatedTokens > 0, itemCount, estimatedTokens
}

func localAgentSourceCoverageProjectionV2(snapshot localAgentSourceSnapshotV2) []*runtimev1.LocalAgentSourceCoverageSectionStatus {
	type counts struct{ required, resolved, omitted uint32 }
	bySection := make(map[runtimev1.AgentLocalSourceCoverageSection]counts)
	profile, _ := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	profileCoverage, _ := profile["profileCoverage"].(map[string]any)
	applyProfileSections := func(raw any, required bool) {
		sections, _ := raw.([]any)
		for _, item := range sections {
			record, _ := item.(map[string]any)
			path, _ := record["path"].(string)
			state, _ := record["state"].(string)
			section := localAgentSourceProfileCoverageSectionV2(path)
			if section == runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_UNSPECIFIED {
				continue
			}
			value := bySection[section]
			if required {
				value.required++
			}
			if state == "present" {
				value.resolved++
			} else if state == "missing" {
				value.omitted++
			}
			bySection[section] = value
		}
	}
	applyProfileSections(profileCoverage["requiredSections"], true)
	applyProfileSections(profileCoverage["optionalSections"], false)
	applyProfileRefs := func(raw any, required bool) {
		refs, _ := raw.([]any)
		for _, item := range refs {
			record, _ := item.(map[string]any)
			path, _ := record["path"].(string)
			state, _ := record["state"].(string)
			section := localAgentSourceProfileCoverageSectionV2(path)
			if section == runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_UNSPECIFIED {
				continue
			}
			value := bySection[section]
			if required {
				value.required++
			}
			if state == "resolved" {
				value.resolved++
			} else if state == "missing" {
				value.omitted++
			}
			bySection[section] = value
		}
	}
	applyProfileRefs(profileCoverage["requiredRefs"], true)
	applyProfileRefs(profileCoverage["optionalRefs"], false)
	for _, required := range snapshot.Semantic.Coverage.RequiredSections {
		section := localAgentSourceCoverageSection(required.Path)
		if section == runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_UNSPECIFIED {
			continue
		}
		value := bySection[section]
		value.required++
		if required.State == "present" {
			value.resolved++
		}
		bySection[section] = value
	}
	closure := bySection[runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_DEPENDENCY_CLOSURE]
	for _, required := range snapshot.Semantic.Coverage.RequiredRefs {
		closure.required++
		if required.State == "resolved" {
			closure.resolved++
		}
	}
	for _, optional := range snapshot.Semantic.Coverage.OptionalRefs {
		if optional.State == "omitted" {
			closure.omitted++
		}
	}
	bySection[runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_DEPENDENCY_CLOSURE] = closure
	bySection[runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_WORLD_CORE] = counts{required: 1, resolved: 1}
	if snapshot.Semantic.SourceRef.Kind == "worldCharacter" {
		bySection[runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_BOUND_ENTITY] = counts{required: 1, resolved: 1}
	}
	keys := make([]int, 0, len(bySection))
	for section := range bySection {
		keys = append(keys, int(section))
	}
	sort.Ints(keys)
	projection := make([]*runtimev1.LocalAgentSourceCoverageSectionStatus, 0, len(keys))
	for _, key := range keys {
		section := runtimev1.AgentLocalSourceCoverageSection(key)
		value := bySection[section]
		state := runtimev1.AgentLocalSourceCoverageState_AGENT_LOCAL_SOURCE_COVERAGE_STATE_COMPLETE
		if value.resolved < value.required {
			state = runtimev1.AgentLocalSourceCoverageState_AGENT_LOCAL_SOURCE_COVERAGE_STATE_INVALID
		} else if value.required == 0 && value.omitted > 0 {
			state = runtimev1.AgentLocalSourceCoverageState_AGENT_LOCAL_SOURCE_COVERAGE_STATE_OPTIONAL_OMITTED
		}
		projection = append(projection, &runtimev1.LocalAgentSourceCoverageSectionStatus{
			Section: section, State: state, RequiredCount: value.required,
			ResolvedCount: value.resolved, OmittedCount: value.omitted,
		})
	}
	return projection
}

func localAgentSourceProfileCoverageSectionV2(path string) runtimev1.AgentLocalSourceCoverageSection {
	root := strings.TrimSpace(path)
	if index := strings.IndexByte(root, '.'); index >= 0 {
		root = root[:index]
	}
	if root == "narrative" {
		return runtimev1.AgentLocalSourceCoverageSection_AGENT_LOCAL_SOURCE_COVERAGE_SECTION_BIOGRAPHY
	}
	return localAgentSourceCoverageSection("source.core." + root)
}

func localAgentRealmSourceDisplayNameV3(snapshot localAgentSourceSnapshotV2) string {
	profile, _ := snapshot.Semantic.Source.Profile.interfaceValue().(map[string]any)
	presentation, _ := profile["presentation"].(map[string]any)
	identity, _ := profile["identity"].(map[string]any)
	displayName, _ := presentation["displayName"].(string)
	name, _ := identity["name"].(string)
	return firstNonEmpty(strings.TrimSpace(displayName), strings.TrimSpace(name), snapshot.Semantic.SourceRef.ID, snapshot.LocalAgentRef)
}
