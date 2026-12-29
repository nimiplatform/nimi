package runtimeagent

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	cognitionservice "github.com/nimiplatform/nimi/runtime/internal/services/cognition"
)

func TestAgentTurnCognitionCandidatesUseIndependentWholeUnitBudget(t *testing.T) {
	input := agentTurnContextTestInput(t, "worldCharacter")
	unit := sourceCognitionTestPartition(t, agentTurnContextTestSnapshot(t, "worldCharacter")).CognitionUnits[0]
	input.Cognition = agentTurnCognitionInput{
		AdapterStatus: "ready", SelectionStatus: "ready", Generation: 1, CandidateCount: 1,
		Candidates: []agentTurnCognitionCandidateInput{{UnitID: unit.StableID, Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: unit.SourceRef, Text: unit.Text, Priority: unit.Priority, Score: 0.9}},
	}
	compiled, err := compileAgentTurnContext(input)
	if err != nil {
		t.Fatal(err)
	}
	if compiled.Manifest.Cognition.AdapterStatus != "ready" || compiled.Manifest.Cognition.SelectionStatus != "ready" || compiled.Manifest.Cognition.IncludedUnitCount != 1 {
		t.Fatalf("Cognition manifest = %#v", compiled.Manifest.Cognition)
	}
	if !strings.Contains(agentTurnContextTestProviderText(compiled.ProviderPrompt), "lane=cognition_source") {
		t.Fatal("selected Cognition whole unit did not reach provider context")
	}

	input.Cognition.Candidates[0].Text = strings.Repeat("large-cognition-unit ", 400)
	compiled, err = compileAgentTurnContext(input)
	if err != nil {
		t.Fatal(err)
	}
	if compiled.Manifest.Cognition.AdapterStatus != "ready" || compiled.Manifest.Cognition.SelectionStatus != "no_result" || compiled.Manifest.Cognition.IncludedUnitCount != 0 || compiled.Manifest.Cognition.OmittedUnitCount != 1 {
		t.Fatalf("budget-filtered Cognition manifest = %#v", compiled.Manifest.Cognition)
	}
}

func TestSourcePartitionProjectsOptionalSectionAsTypedOmission(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "personaCharacter")
	profile, err := decodeRealmSourceCompilerProfileV3(snapshot.Semantic.Source.Profile)
	if err != nil {
		t.Fatal(err)
	}
	profile.Psychology = nil
	raw, err := canonicalizeSourceMaterializationRealmV3(profile)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeSourceMaterializationJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	snapshot.Semantic.Source.Profile, err = normalizeSourceMaterializationJSONValue(decoded)
	if err != nil {
		t.Fatal(err)
	}
	partition, err := projectLocalAgentSourcePartitionV1(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	for _, unit := range partition.CognitionUnits {
		if unit.StableID == "source.psychology" {
			t.Fatal("optional omission became an empty Cognition unit")
		}
	}
	for _, omission := range partition.Omissions {
		if omission.StableID == "source.psychology" {
			if omission.Category != "behavior_detail" || omission.SourcePath != "semanticPayload.canonicalSource.profile.psychology" || omission.OmissionReason != "optional_source_section_absent" || omission.SourceRef.RefID == "" {
				t.Fatalf("typed omission = %#v", omission)
			}
			return
		}
	}
	t.Fatal("typed psychology omission is absent")
}

func TestPersistedSourceSnapshotContainsOnlyCompactPartitionBinding(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	if snapshot.Partition.UnitCount == 0 || snapshot.Partition.PartitionHash == "" {
		t.Fatalf("partition binding = %#v", snapshot.Partition)
	}
	raw, err := encodeLocalAgentSourceSnapshotV2(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeSourceMaterializationJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	root := decoded.(map[string]any)
	partition := root["partition"].(map[string]any)
	if _, exists := partition["cognitionUnits"]; exists {
		t.Fatal("Runtime persisted a parallel Cognition unit corpus")
	}
	if _, exists := partition["omissions"]; exists {
		t.Fatal("Runtime persisted Cognition omission bodies")
	}
}

func TestSourcePartitionCoverageIsExactlyIndexedOrTypedOmitted(t *testing.T) {
	for _, kind := range []string{"worldCharacter", "personaCharacter"} {
		snapshot := agentTurnContextTestSnapshot(t, kind)
		partition := sourceCognitionTestPartition(t, snapshot)
		paths := make(map[string]string)
		for _, unit := range partition.CognitionUnits {
			key := localAgentSourcePathIdentityV1(unit.SourceRef, unit.SourcePath)
			if previous, duplicate := paths[key]; duplicate {
				t.Fatalf("%s source path is multiply indexed: %s / %s", kind, previous, unit.StableID)
			}
			paths[key] = unit.StableID
		}
		for _, omission := range partition.Omissions {
			key := localAgentSourcePathIdentityV1(omission.SourceRef, omission.SourcePath)
			if previous, duplicate := paths[key]; duplicate {
				t.Fatalf("%s source path is both indexed and omitted: %s / %s", kind, previous, omission.StableID)
			}
			paths[key] = omission.StableID
		}
		if uint32(len(partition.CognitionUnits)) != snapshot.Partition.UnitCount || uint32(len(partition.Omissions)) != snapshot.Partition.OmissionCount || partition.PartitionHash != snapshot.Partition.PartitionHash {
			t.Fatalf("%s compact partition binding does not cover transient result", kind)
		}
	}
}

func TestSourcePartitionCategoriesFollowTypedSemanticsWithoutRelabeling(t *testing.T) {
	partition := sourceCognitionTestPartition(t, agentTurnContextTestSnapshot(t, "worldCharacter"))
	byID := make(map[string]string, len(partition.CognitionUnits))
	categories := make(map[string]struct{})
	for _, unit := range partition.CognitionUnits {
		byID[unit.StableID] = unit.Category
		categories[unit.Category] = struct{}{}
	}
	for stableID, category := range map[string]string{
		"source.psychology.drives":     "behavior_detail",
		"source.psychology.boundaries": "source_constraint_detail",
		"source.knowledge.topics":      "source_knowledge_detail",
		"source.knowledge.constraints": "source_constraint_detail",
		"source.assets":                "source_asset_detail",
	} {
		if byID[stableID] != category {
			t.Fatalf("category %s = %q, want %q", stableID, byID[stableID], category)
		}
	}
	for _, unit := range partition.CognitionUnits {
		if unit.Category == "work" || unit.Category == "preference" {
			t.Fatalf("generic source field was inferred as %q: %#v", unit.Category, unit)
		}
	}
	for _, category := range []string{"character_identity_detail", "behavior_detail", "speaking_interaction_detail", "biography_event", "relationship_detail", "source_knowledge_detail", "source_constraint_detail", "source_asset_detail", "dialogue_exemplar", "world_setting_detail", "world_fact", "world_entity", "world_system", "world_scene", "source_evidence"} {
		if _, exists := categories[category]; !exists {
			t.Fatalf("typed source category %q has no official-vector projection", category)
		}
	}
	work, err := normalizeSourceMaterializationJSONValue(map[string]any{"type": "work", "value": "Recorded work"})
	if err != nil {
		t.Fatal(err)
	}
	generic, err := normalizeSourceMaterializationJSONValue(map[string]any{"type": "fixture-fact", "value": true})
	if err != nil {
		t.Fatal(err)
	}
	if explicitLocalAgentFactCategoryV1(work, nil) != "work" || explicitLocalAgentFactCategoryV1(generic, nil) != "world_fact" {
		t.Fatal("explicit fact category mapping is not semantic")
	}
}

func TestSourceProjectorSeparatesLargeProvenanceFromBoundedSemanticText(t *testing.T) {
	makeRefs := func(count int) ([]string, []any) {
		refs := make([]string, count)
		raw := make([]any, count)
		for index := range refs {
			refs[index] = fmt.Sprintf("cbdb:OFFICE_CODES:11405:POSTING_DATA:row-%04d", index)
			raw[index] = refs[index]
		}
		return refs, raw
	}
	factRefs, rawFactRefs := makeRefs(973)
	fact, err := normalizeSourceMaterializationJSONValue(map[string]any{
		"factId": "fact-office-11405", "type": "office-posting", "label": "Recorded office", "value": "short semantic value",
		"confidence": "recorded", "sourceRefs": rawFactRefs,
	})
	if err != nil {
		t.Fatal(err)
	}
	fullFact, err := canonicalLocalAgentCognitionJSONTextV1(fact)
	if err != nil {
		t.Fatal(err)
	}
	text, projectedFactRefs, semanticPresent, err := splitLocalAgentCognitionProvenanceV1(fact)
	if err != nil || !semanticPresent {
		t.Fatalf("split fact = present=%v err=%v", semanticPresent, err)
	}
	if len([]byte(fullFact)) <= localAgentCognitionTextMaxBytes || len([]byte(text)) > localAgentCognitionTextMaxBytes || strings.Contains(text, "sourceRefs") || !slices.Equal(projectedFactRefs, factRefs) {
		t.Fatalf("fact projection lengths/full refs = full=%d semantic=%d refs=%d", len([]byte(fullFact)), len([]byte(text)), len(projectedFactRefs))
	}

	evidenceRefs, rawEvidenceRefs := makeRefs(616)
	evidence, err := normalizeSourceMaterializationJSONValue(map[string]any{"sourceRefs": rawEvidenceRefs, "completeness": "partial"})
	if err != nil {
		t.Fatal(err)
	}
	evidenceText, projectedEvidenceRefs, evidencePresent, err := splitLocalAgentCognitionProvenanceV1(evidence)
	if err != nil || !evidencePresent || evidenceText != `{"completeness":"partial"}` || !slices.Equal(projectedEvidenceRefs, evidenceRefs) {
		t.Fatalf("evidence projection = text=%q refs=%d present=%v err=%v", evidenceText, len(projectedEvidenceRefs), evidencePresent, err)
	}

	provenanceOnly, err := normalizeSourceMaterializationJSONValue(map[string]any{"sourceRefs": rawEvidenceRefs})
	if err != nil {
		t.Fatal(err)
	}
	partition := localAgentSourcePartitionV1{CognitionUnits: []localAgentCognitionSourceUnitV1{}, Omissions: []localAgentCognitionSourceOmissionV1{}}
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	bound := snapshot.Semantic.DependencyClosure.BoundEntity
	if bound == nil {
		t.Fatal("world-character fixture has no bound entity")
	}
	ref := agentTurnContextItemSourceRef{Kind: "worldEntity", WorldID: bound.WorldID, RefID: bound.ID, SchemaVersion: bound.SchemaVersion, ContentHash: bound.ContentHash}
	if err := appendLocalAgentCognitionJSONWithProvenanceV1(&partition, map[string]localAgentCognitionSourceUnitV1{}, map[string]struct{}{}, "source.evidence.provenance-only", "source_evidence", "source.evidence", ref, provenanceOnly); err != nil {
		t.Fatal(err)
	}
	if len(partition.CognitionUnits) != 0 || len(partition.Omissions) != 1 || partition.Omissions[0].OmissionReason != "provenance_only" || !slices.Equal(partition.Omissions[0].ProvenanceRefs, evidenceRefs) {
		t.Fatalf("provenance-only evidence coverage = %#v", partition)
	}
}

func TestSourceProjectorOmitsOverBoundSemanticTextWithoutTruncation(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	ref := realmSourceCompilerSourceRefV3(snapshot)
	partition := localAgentSourcePartitionV1{CognitionUnits: []localAgentCognitionSourceUnitV1{}, Omissions: []localAgentCognitionSourceOmissionV1{}}
	overBound := strings.Repeat("x", localAgentCognitionTextMaxBytes+1)
	if err := appendLocalAgentCognitionUnitV1(&partition, map[string]localAgentCognitionSourceUnitV1{}, map[string]struct{}{}, localAgentCognitionSourceUnitV1{StableID: "over-bound", Category: "biography_event", SourcePath: "profile.narrative", SourceRef: ref, Text: overBound, ProvenanceRefs: []string{"realm:source"}}); err != nil {
		t.Fatal(err)
	}
	if len(partition.CognitionUnits) != 0 || len(partition.Omissions) != 1 || partition.Omissions[0].OmissionReason != "semantic_text_exceeds_ingestion_bound" || partition.Omissions[0].ProvenanceRefs[0] != "realm:source" {
		t.Fatalf("over-bound semantic item was truncated or lost: %#v", partition)
	}
	atBoundPartition := localAgentSourcePartitionV1{CognitionUnits: []localAgentCognitionSourceUnitV1{}, Omissions: []localAgentCognitionSourceOmissionV1{}}
	atBound := strings.Repeat("y", localAgentCognitionTextMaxBytes)
	if err := appendLocalAgentCognitionUnitV1(&atBoundPartition, map[string]localAgentCognitionSourceUnitV1{}, map[string]struct{}{}, localAgentCognitionSourceUnitV1{StableID: "at-bound", Category: "biography_event", SourcePath: "profile.narrative.boundary", SourceRef: ref, Text: atBound, ProvenanceRefs: []string{}}); err != nil {
		t.Fatal(err)
	}
	if len(atBoundPartition.CognitionUnits) != 1 || atBoundPartition.CognitionUnits[0].Text != atBound || len(atBoundPartition.Omissions) != 0 {
		t.Fatalf("at-bound semantic item changed: %#v", atBoundPartition)
	}
	if err := validateLocalAgentCognitionProvenanceRefsV1(atBoundPartition.CognitionUnits[0].ProvenanceRefs); err != nil {
		t.Fatalf("projector lost the explicit empty provenance array: %v", err)
	}
	if err := validateLocalAgentCognitionProvenanceRefsV1(nil); err == nil {
		t.Fatal("nil provenance refs were accepted")
	}
	if err := validateLocalAgentCognitionProvenanceRefsV1([]string{"duplicate", "duplicate"}); err == nil {
		t.Fatal("duplicate provenance refs were accepted")
	}
	if err := validateLocalAgentCognitionProvenanceRefsV1([]string{" not-exact"}); err == nil {
		t.Fatal("non-exact provenance ref was accepted")
	}
}

func TestPublicChatSourceCognitionQueryIncludesBoundedRuntimeOwnedSignals(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	source := sourceCognitionTestTurnView(t, snapshot)
	relationshipRef := "relationship-query-canary"
	source.Partition.Lorebook.Character.RelationshipPostures = []sourceMaterializationCharacterRelationshipPostureV1{{
		TargetRef: "entity-query-canary", RelationshipRef: &relationshipRef, Statement: "trusted posture query canary",
	}}
	query := publicChatSourceCognitionQuery(
		source,
		agentTurnCurrentUserInput{
			Text:  "current-turn-query-canary " + strings.Repeat("current context ", 180),
			Media: []agentTurnContextMedia{{MediaID: "private-media-id", Kind: "image", MIMEType: "image/png", ArtifactRef: "private-artifact-ref"}},
		},
		[]agentTurnTranscriptPairInput{{TurnID: "turn-query-canary", Sequence: 1, UserText: "recent-user-query-canary", AssistantText: "recent-assistant-query-canary"}},
		&agentTurnConversationSummaryInput{Status: "ready", Revision: 2, Text: "summary-topic-query-canary", RouteCorrelation: strings.Repeat("a", 64)},
		[]agentTurnRelationshipInput{{RelationshipID: "runtime-relationship-query-canary", Summary: "runtime-relationship-summary-query-canary"}},
		publicChatAvailableActions{ImageGenerate: publicChatImageActionAvailable},
	)
	for _, required := range []string{
		"current-turn-query-canary",
		"summary-topic-query-canary",
		"entity-query-canary",
		"relationship-query-canary",
		"trusted posture query canary",
		"runtime-relationship-summary-query-canary",
		"recent-user-query-canary",
		"recent-assistant-query-canary",
		"tool=image.generate state=available",
		"media=image mime=image/png",
	} {
		if !strings.Contains(query, required) {
			t.Fatalf("bounded Cognition query omitted Runtime-owned signal %q: %q", required, query)
		}
	}
	if strings.Contains(query, "private-media-id") || strings.Contains(query, "private-artifact-ref") {
		t.Fatalf("bounded Cognition query exposed private media identity: %q", query)
	}
	if len(query) > publicChatSourceCognitionQueryMaxBytes || !utf8.ValidString(query) {
		t.Fatalf("bounded Cognition query bytes=%d valid_utf8=%v", len(query), utf8.ValidString(query))
	}
}

func TestPublicChatSourceCognitionValidatesBoundOutcomeAndPreservesNoResult(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	source := sourceCognitionTestTurnView(t, snapshot)
	partition := sourceCognitionTestPartition(t, snapshot)
	unit := partition.CognitionUnits[0]
	scopeID := sourceCognitionScopeID(snapshot.LocalAgentRef)
	bridge := &sourceCognitionBridgeStub{search: cognitionservice.AgentSourceOutcome{
		Status: "ready", ScopeID: scopeID, SnapshotIdentity: snapshot.SnapshotHash, PartitionIdentity: snapshot.Partition.PartitionHash,
		Generation: 3, UnitCount: snapshot.Partition.UnitCount, OmissionCount: snapshot.Partition.OmissionCount,
		Units: []cognitionservice.AgentSourceUnit{
			{UnitID: unit.StableID, Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: append([]string{}, unit.ProvenanceRefs...), Priority: unit.Priority, Score: 0.9},
			{UnitID: "invalid-candidate", Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: "invalid"}, Text: unit.Text, ProvenanceRefs: []string{}, Priority: unit.Priority, Score: 0.99},
			{UnitID: "invalid-category", Category: "source_prompt_lane", SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: []string{}, Priority: unit.Priority, Score: 0.95},
			{UnitID: "invalid-score", Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: []string{}, Priority: unit.Priority, Score: math.NaN()},
			{UnitID: "foreign-ref", Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: "another-character", SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: []string{}, Priority: unit.Priority, Score: 0.94},
			{UnitID: "corrupt-text", Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: " corrupt text", ProvenanceRefs: []string{}, Priority: unit.Priority, Score: 0.93},
		},
	}}
	runtime := publicChatRuntime{svc: &Service{sourceCognitionBridge: bridge}}
	result := runtime.retrievePublicChatSourceCognition(context.Background(), publicChatAnchorState{OwnerUserID: "owner-1", LocalAgentRef: snapshot.LocalAgentRef}, source, agentTurnCurrentUserInput{Text: "Tell me the biography"}, nil, nil, nil, publicChatAvailableActions{})
	if result.AdapterStatus != "ready" || result.SelectionStatus != "ready" || result.CandidateCount != 6 || len(result.Candidates) != 1 || result.Candidates[0].UnitID != unit.StableID {
		t.Fatalf("guarded result = %#v", result)
	}
	bridge.search.Units[0].Score = 0.01
	bridge.search.Units = bridge.search.Units[:1]
	result = runtime.retrievePublicChatSourceCognition(context.Background(), publicChatAnchorState{OwnerUserID: "owner-1", LocalAgentRef: snapshot.LocalAgentRef}, source, agentTurnCurrentUserInput{Text: "unrelated"}, nil, nil, nil, publicChatAvailableActions{})
	if result.AdapterStatus != "ready" || result.SelectionStatus != "no_result" || len(result.Candidates) != 0 {
		t.Fatalf("low-relevance result = %#v", result)
	}
	bridge.search.SnapshotIdentity = strings.Repeat("f", 64)
	runtime.svc.closed.Store(true)
	result = runtime.retrievePublicChatSourceCognition(context.Background(), publicChatAnchorState{OwnerUserID: "owner-1", LocalAgentRef: snapshot.LocalAgentRef}, source, agentTurnCurrentUserInput{Text: "binding mismatch"}, nil, nil, nil, publicChatAvailableActions{})
	if result.AdapterStatus != "failure" || result.SelectionStatus != "failure" || len(result.Candidates) != 0 {
		t.Fatalf("mismatched bridge outcome was consumed: %#v", result)
	}
}

func TestSourceCognitionTimeoutPreservesExactBodyInTurn(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	source := sourceCognitionTestTurnView(t, snapshot)
	unit := cognitionUnitsFromPartition(sourceCognitionTestPartition(t, snapshot))[0]
	unit.SelectionBasis, unit.MatchedTerm = "source_ref", unit.SourceRef.RefID
	bridge := &sourceCognitionBridgeStub{search: cognitionservice.AgentSourceOutcome{
		Status: "timeout", ExactStatus: "ready", GenerationStatus: "ready", Generation: 2,
		PartitionIdentity: source.Partition.PartitionHash, UnitCount: source.Partition.UnitCount, OmissionCount: source.Partition.OmissionCount,
		Units: []cognitionservice.AgentSourceUnit{unit},
	}}
	runtime := publicChatRuntime{svc: &Service{sourceCognitionBridge: bridge}}
	input := agentTurnContextTestInput(t, "worldCharacter")
	input.Cognition = runtime.retrieveLocalAgentSourceCognition(context.Background(), "owner-1", snapshot.LocalAgentRef, source, agentTurnCurrentUserInput{Text: "tell me about " + unit.MatchedTerm}, nil, nil, nil, publicChatAvailableActions{})
	compiled, err := compileAgentTurnContext(input)
	if err != nil {
		t.Fatal(err)
	}
	manifest := compiled.Manifest.Cognition
	if manifest.AdapterStatus != "unavailable" || manifest.ExactStatus != "ready" || manifest.IncludedUnitCount != 1 || len(manifest.Selections) != 1 || manifest.Selections[0].SemanticScore != nil {
		t.Fatalf("timed out semantic read lost its exact body: %+v", manifest)
	}
	bridge.search.Units[0].Text += " unverified"
	result := runtime.retrieveLocalAgentSourceCognition(context.Background(), "owner-1", snapshot.LocalAgentRef, source, agentTurnCurrentUserInput{Text: "tell me about " + unit.MatchedTerm}, nil, nil, nil, publicChatAvailableActions{})
	if result.SelectionStatus != "no_result" || len(result.Candidates) != 0 {
		t.Fatalf("unverified body survived timeout: %+v", result)
	}
}

func TestActiveSourceCognitionRebuildReplaysSingularSnapshotPartition(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	partition := sourceCognitionTestPartition(t, snapshot)
	bridge := &sourceCognitionBridgeStub{}
	svc := &Service{
		sourceCognitionBridge: bridge,
		agents: map[string]*agentEntry{snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: snapshot.LocalAgentRef, OwnerUserId: "owner-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, SourceContextStatus: localAgentSourceContextStatusV2(snapshot),
		}}},
		publicChatSourceSnapshotResolve: func(context.Context, string) (localAgentSourceSnapshotV2, bool, error) {
			return snapshot, true, nil
		},
	}
	if err := svc.rebuildSourceCognition(context.Background(), sourceCognitionWork{accountID: "owner-1", localAgentRef: snapshot.LocalAgentRef, snapshotHash: snapshot.SnapshotHash}); err != nil {
		t.Fatal(err)
	}
	if seen := bridge.ingestObservation(); seen.calls != 1 || seen.snapshot != snapshot.SnapshotHash || seen.partition != snapshot.Partition.PartitionHash || seen.unitCount != len(partition.CognitionUnits) || seen.omissionsNil {
		t.Fatalf("rebuild projection = %#v", seen)
	}
}

func TestSettingSourceCognitionBridgeReplaysMissingActiveSnapshot(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	bridge := &sourceCognitionBridgeStub{ingestNotify: make(chan struct{}, 1)}
	lifecycleCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc := &Service{
		agents:                          map[string]*agentEntry{snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{LocalAgentRef: snapshot.LocalAgentRef, OwnerUserId: "owner-1", LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, SourceContextStatus: localAgentSourceContextStatusV2(snapshot)}}},
		publicChatSourceSnapshotResolve: func(context.Context, string) (localAgentSourceSnapshotV2, bool, error) { return snapshot, true, nil },
		sourceCognitionLifecycleCtx:     lifecycleCtx,
		sourceCognitionJobs:             make(map[string]bool),
	}
	svc.SetSourceCognitionBridge(bridge)
	select {
	case <-bridge.ingestNotify:
	case <-time.After(2 * time.Second):
		t.Fatal("startup bridge binding did not replay the missing source generation")
	}
	svc.sourceCognitionWG.Wait()
	if seen := bridge.ingestObservation(); seen.snapshot != snapshot.SnapshotHash || seen.partition != snapshot.Partition.PartitionHash {
		t.Fatalf("startup replay binding = %#v", seen)
	}
}

func TestSettingSourceCognitionBridgePreservesReadyGeneration(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	bridge := &sourceCognitionBridgeStub{inspectOutcome: cognitionservice.AgentSourceOutcome{Status: "ready", ScopeID: sourceCognitionScopeID(snapshot.LocalAgentRef), SnapshotIdentity: snapshot.SnapshotHash, PartitionIdentity: snapshot.Partition.PartitionHash, Generation: 7, UnitCount: snapshot.Partition.UnitCount, OmissionCount: snapshot.Partition.OmissionCount}, ingestNotify: make(chan struct{}, 1)}
	lifecycleCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc := &Service{
		agents:                      map[string]*agentEntry{snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{LocalAgentRef: snapshot.LocalAgentRef, OwnerUserId: "owner-1", LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, SourceContextStatus: localAgentSourceContextStatusV2(snapshot)}}},
		turnSourceViews:             map[string]localAgentTurnSourceViewV1{snapshot.LocalAgentRef: sourceCognitionTestTurnView(t, snapshot)},
		sourceCognitionLifecycleCtx: lifecycleCtx,
		sourceCognitionJobs:         make(map[string]bool),
	}
	svc.SetSourceCognitionBridge(bridge)
	svc.sourceCognitionWG.Wait()
	if seen := bridge.ingestObservation(); seen.calls != 0 {
		t.Fatalf("startup validation rotated ready generation: %#v", seen)
	}
}

func TestSettingSourceCognitionBridgeReplaysZeroReadyGeneration(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	bridge := &sourceCognitionBridgeStub{
		inspectOutcome: cognitionservice.AgentSourceOutcome{
			Status: "ready", ScopeID: sourceCognitionScopeID(snapshot.LocalAgentRef), SnapshotIdentity: snapshot.SnapshotHash,
			PartitionIdentity: snapshot.Partition.PartitionHash, Generation: 0,
			UnitCount: snapshot.Partition.UnitCount, OmissionCount: snapshot.Partition.OmissionCount,
		},
		ingestNotify: make(chan struct{}, 1),
	}
	lifecycleCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc := &Service{
		agents: map[string]*agentEntry{snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{
			LocalAgentRef: snapshot.LocalAgentRef, OwnerUserId: "owner-1",
			LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, SourceContextStatus: localAgentSourceContextStatusV2(snapshot),
		}}},
		publicChatSourceSnapshotResolve: func(context.Context, string) (localAgentSourceSnapshotV2, bool, error) { return snapshot, true, nil },
		sourceCognitionLifecycleCtx:     lifecycleCtx,
		sourceCognitionJobs:             make(map[string]bool),
	}
	svc.SetSourceCognitionBridge(bridge)
	select {
	case <-bridge.ingestNotify:
	case <-time.After(2 * time.Second):
		t.Fatal("zero ready generation did not trigger snapshot replay")
	}
	svc.sourceCognitionWG.Wait()
	if seen := bridge.ingestObservation(); seen.calls != 1 || seen.partition != snapshot.Partition.PartitionHash {
		t.Fatalf("zero-generation replay = %#v", seen)
	}
}

func TestSourceCognitionMaterializationBuildsOnlyOnSemanticDemand(t *testing.T) {
	for _, vector := range []string{"world-character", "persona-character"} {
		t.Run(vector, func(t *testing.T) {
			svc, _, closeService := openRealmSourceMaterializationServiceTest(t, vector)
			defer closeService()
			svc.SetAIConfigStore(aiconfig.NewMemoryStore())
			svc.SetMachineLocalExecutionResolver(sharedAIConfigLocalResolver{})
			ctx, request := realmSourceMaterializationServiceTestRequest(t, vector, "lazy-source-"+vector)
			accountID := request.GetContext().GetSubjectUserId()
			owner, err := cognitionservice.NewV1Owner(nil, config.Config{LocalStatePath: filepath.Join(t.TempDir(), "runtime.db")})
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if err := owner.Close(); err != nil {
					t.Error(err)
				}
			}()
			var builds, queries atomic.Int32
			var blocked atomic.Bool
			started, release := make(chan struct{}, 1), make(chan struct{})
			owner.SetAgentSourceEmbeddingExecutor(cognitionservice.AgentSourceEmbeddingExecutor{
				Describe: func(ctx context.Context, account string) cognitionservice.AgentSourceEmbeddingSpace {
					cfg, _, _, err := svc.readSharedLocalAgentAIConfig(ctx, account)
					if err != nil || sharedLocalAgentTextEmbedIntent(cfg) == nil {
						return cognitionservice.AgentSourceEmbeddingSpace{Status: "unconfigured"}
					}
					if blocked.Load() {
						return cognitionservice.AgentSourceEmbeddingSpace{Status: "unavailable"}
					}
					return cognitionservice.AgentSourceEmbeddingSpace{Status: "ready", Identity: "space", Dimension: 2}
				},
				Execute: func(ctx context.Context, account, agent string, texts []string, purpose, expectedSpace string) (cognitionservice.AgentSourceEmbeddingExecution, error) {
					if err := svc.AuthorizeSourceEmbeddingTarget(account, agent); err != nil {
						return cognitionservice.AgentSourceEmbeddingExecution{}, err
					}
					if purpose == "retrieval-document" {
						builds.Add(1)
						select {
						case started <- struct{}{}:
						default:
						}
						select {
						case <-release:
						case <-ctx.Done():
							return cognitionservice.AgentSourceEmbeddingExecution{}, ctx.Err()
						}
					} else {
						queries.Add(1)
					}
					vectors := make([][]float64, len(texts))
					for i := range vectors {
						vectors[i] = []float64{1, 0}
					}
					return cognitionservice.AgentSourceEmbeddingExecution{Status: "ready", Identity: expectedSpace, Dimension: 2, Vectors: vectors}, nil
				},
			})
			svc.SetSourceCognitionBridge(owner)
			rev := "0"
			configure := func(enabled bool) {
				t.Helper()
				capabilities := []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("text.generate")}
				if enabled {
					capabilities = append(capabilities, sharedLocalIntent("text.embed"))
				}
				cfgCtx, cfgRequest := sharedAIConfigTestContext(accountID, "nimi.desktop")
				saved, err := svc.OverwriteSharedLocalAgentAIConfig(cfgCtx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{Context: cfgRequest, ExpectedRevision: rev, Capabilities: capabilities})
				if err != nil || !saved.GetCommitted() {
					t.Fatalf("save config = %+v %v", saved, err)
				}
				rev = saved.GetRevision()
			}
			initialStatus := "unconfigured"
			if vector == "persona-character" {
				configure(true)
				initialStatus = "unavailable"
			}
			response, err := svc.MaterializeRealmSource(ctx, request)
			assertRealmSourceMaterializationSuccess(t, response, err, vector)
			ref := response.GetLocalAgentRef()
			view, ok := svc.turnSourceView(ref)
			if !ok {
				t.Fatal("materialized turn view missing")
			}
			state := func() cognitionservice.AgentSourceOutcome {
				t.Helper()
				out, err := owner.InspectAgentSource(ctx, accountID, sourceCognitionScopeID(ref), view.SnapshotHash)
				if err != nil {
					t.Fatal(err)
				}
				return out
			}
			initial := state()
			svc.SetSourceCognitionBridge(owner)
			svc.sourceCognitionWG.Wait()
			if restored := state(); initial.Status != initialStatus || restored.Generation != initial.Generation || restored.Status != initial.Status {
				t.Fatalf("startup rotated source generation: initial=%+v restored=%+v", initial, restored)
			}
			lookup := func(text string) agentTurnCognitionInput {
				return svc.publicChatRuntime().retrieveLocalAgentSourceCognition(ctx, accountID, ref, view, agentTurnCurrentUserInput{Text: text}, nil, nil, nil, publicChatAvailableActions{})
			}
			exact := view.CognitionUnitBindings[0].SourceRef.RefID
			if initialStatus == "unconfigured" {
				if out := lookup("tell me more about " + exact); out.AdapterStatus != "unconfigured" || out.ExactStatus != "ready" {
					t.Fatalf("unconfigured lookup = %+v", out)
				}
				configure(true)
			}
			blocked.Store(true)
			if out := lookup("tell me more about " + exact); out.AdapterStatus != "unavailable" || out.ExactStatus != "ready" {
				t.Fatalf("blocked lookup = %+v", out)
			}
			svc.sourceCognitionWG.Wait()
			blocked.Store(false)
			if out := lookup(exact); out.ExactStatus != "ready" || len(out.Candidates) == 0 {
				t.Fatalf("direct lookup = %+v", out)
			}
			svc.sourceCognitionWG.Wait()
			if builds.Load() != 0 || queries.Load() != 0 || state().Status != "unavailable" {
				t.Fatalf("unexpected execution before semantic turn: builds=%d queries=%d state=%+v", builds.Load(), queries.Load(), state())
			}
			results := make(chan agentTurnCognitionInput, 6)
			for range cap(results) {
				go func() { results <- lookup("tell me more about " + exact) }()
			}
			for range cap(results) {
				select {
				case result := <-results:
					if result.ExactStatus != "ready" || len(result.Candidates) == 0 || result.Candidates[0].HasSemanticScore {
						t.Fatalf("first turn lost exact text = %+v", result)
					}
				case <-time.After(3 * time.Second):
					t.Fatal("first turn waited for embedding")
				}
			}
			svc.sourceCognitionWG.Wait()
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("no build started")
			}
			if state().Status != "building" || builds.Load() != 1 || queries.Load() != 0 {
				t.Fatalf("concurrent requests started %d builds and %d queries", builds.Load(), queries.Load())
			}
			close(release)
			deadline := time.Now().Add(3 * time.Second)
			for state().Status != "ready" {
				if time.Now().After(deadline) {
					t.Fatalf("build did not finish: %+v", state())
				}
				time.Sleep(time.Millisecond * 10)
			}
			if got := lookup("a semantic question"); got.AdapterStatus != "ready" || builds.Load() != 1 || queries.Load() != 1 {
				t.Fatalf("next query = %+v builds=%d queries=%d", got, builds.Load(), queries.Load())
			}
			configure(false)
			if got := lookup("tell me more about " + exact); state().Status != "unconfigured" || got.ExactStatus != "ready" || len(got.Candidates) == 0 || got.Candidates[0].HasSemanticScore || builds.Load() != 1 || queries.Load() != 1 {
				t.Fatalf("removing configuration lost exact text or dispatched inference: %+v", got)
			}
		})
	}
}

func TestSourceCognitionSearchFailureSchedulesSnapshotOnlyReplay(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	source := sourceCognitionTestTurnView(t, snapshot)
	bridge := &sourceCognitionBridgeStub{
		searchErr: errors.New("storage: runtime source unit is corrupt"),
		inspectOutcome: cognitionservice.AgentSourceOutcome{
			Status: "ready", ScopeID: sourceCognitionScopeID(snapshot.LocalAgentRef), SnapshotIdentity: snapshot.SnapshotHash,
			PartitionIdentity: snapshot.Partition.PartitionHash, Generation: 3,
			UnitCount: snapshot.Partition.UnitCount, OmissionCount: snapshot.Partition.OmissionCount,
		},
		ingestNotify: make(chan struct{}, 1),
	}
	lifecycleCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc := &Service{
		sourceCognitionBridge:           bridge,
		agents:                          map[string]*agentEntry{snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{LocalAgentRef: snapshot.LocalAgentRef, OwnerUserId: "owner-1", LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, SourceContextStatus: localAgentSourceContextStatusV2(snapshot)}}},
		publicChatSourceSnapshotResolve: func(context.Context, string) (localAgentSourceSnapshotV2, bool, error) { return snapshot, true, nil },
		sourceCognitionLifecycleCtx:     lifecycleCtx,
		sourceCognitionJobs:             make(map[string]bool),
	}
	runtime := publicChatRuntime{svc: svc}
	result := runtime.retrievePublicChatSourceCognition(context.Background(), publicChatAnchorState{OwnerUserID: "owner-1", LocalAgentRef: snapshot.LocalAgentRef}, source, agentTurnCurrentUserInput{Text: "missing generation"}, nil, nil, nil, publicChatAvailableActions{})
	if result.AdapterStatus != "failure" || result.SelectionStatus != "failure" {
		t.Fatalf("missing generation query = %#v", result)
	}
	select {
	case <-bridge.ingestNotify:
	case <-time.After(2 * time.Second):
		t.Fatal("missing generation did not trigger snapshot-only replay")
	}
	svc.sourceCognitionWG.Wait()
	if seen := bridge.ingestObservation(); seen.snapshot != snapshot.SnapshotHash || seen.partition != snapshot.Partition.PartitionHash {
		t.Fatalf("query recovery replay binding = %#v", seen)
	}
	bridge.searchErr = fmt.Errorf("index read budget: %w", context.DeadlineExceeded)
	before := bridge.ingestObservation().calls
	result = runtime.retrievePublicChatSourceCognition(context.Background(), publicChatAnchorState{OwnerUserID: "owner-1", LocalAgentRef: snapshot.LocalAgentRef}, source, agentTurnCurrentUserInput{Text: "bounded lookup"}, nil, nil, nil, publicChatAvailableActions{})
	svc.sourceCognitionWG.Wait()
	if seen := bridge.ingestObservation(); result.AdapterStatus != "unavailable" || seen.calls != before {
		t.Fatalf("query budget expiry rebuilt a valid source generation: %+v calls=%d", result, seen.calls)
	}
}

func TestSourceCognitionGenerationCountMismatchForcesSnapshotReplay(t *testing.T) {
	snapshot := agentTurnContextTestSnapshot(t, "worldCharacter")
	source := sourceCognitionTestTurnView(t, snapshot)
	bridge := &sourceCognitionBridgeStub{search: cognitionservice.AgentSourceOutcome{
		Status: "no_hits", ScopeID: sourceCognitionScopeID(snapshot.LocalAgentRef), SnapshotIdentity: snapshot.SnapshotHash,
		PartitionIdentity: snapshot.Partition.PartitionHash, Generation: 4,
		UnitCount: snapshot.Partition.UnitCount - 1, OmissionCount: snapshot.Partition.OmissionCount,
	}, ingestNotify: make(chan struct{}, 1)}
	lifecycleCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	svc := &Service{
		sourceCognitionBridge:           bridge,
		agents:                          map[string]*agentEntry{snapshot.LocalAgentRef: {Agent: &runtimev1.LocalAgentRecord{LocalAgentRef: snapshot.LocalAgentRef, OwnerUserId: "owner-1", LifecycleStatus: runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE, SourceContextStatus: localAgentSourceContextStatusV2(snapshot)}}},
		publicChatSourceSnapshotResolve: func(context.Context, string) (localAgentSourceSnapshotV2, bool, error) { return snapshot, true, nil },
		sourceCognitionLifecycleCtx:     lifecycleCtx,
		sourceCognitionJobs:             make(map[string]bool),
	}
	runtime := publicChatRuntime{svc: svc}
	result := runtime.retrievePublicChatSourceCognition(context.Background(), publicChatAnchorState{OwnerUserID: "owner-1", LocalAgentRef: snapshot.LocalAgentRef}, source, agentTurnCurrentUserInput{Text: "missing stored row"}, nil, nil, nil, publicChatAvailableActions{})
	if result.AdapterStatus != "failure" || result.SelectionStatus != "failure" {
		t.Fatalf("mismatched generation was projected as success: %#v", result)
	}
	select {
	case <-bridge.ingestNotify:
	case <-time.After(2 * time.Second):
		t.Fatal("generation count mismatch did not force snapshot replay")
	}
	svc.sourceCognitionWG.Wait()
	if seen := bridge.ingestObservation(); seen.calls != 1 || seen.partition != snapshot.Partition.PartitionHash {
		t.Fatalf("mismatch replay = %#v", seen)
	}
}

type sourceCognitionBridgeStub struct {
	search         cognitionservice.AgentSourceOutcome
	searchErr      error
	inspectOutcome cognitionservice.AgentSourceOutcome
	inspectErr     error
	mu             sync.Mutex
	seen           sourceIngestObservation
	deleteOutcome  cognitionservice.AgentSourceOutcome
	deleteErr      error
	ingestNotify   chan struct{}
}

type sourceIngestObservation struct {
	calls               int
	snapshot, partition string
	unitCount           int
	omissionsNil        bool
}

func (s *sourceCognitionBridgeStub) ingestObservation() sourceIngestObservation {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seen
}

func (s *sourceCognitionBridgeStub) BuildAgentSource(context.Context, string, string, string, string, string, []cognitionservice.AgentSourceUnit, []cognitionservice.AgentSourceOmission, cognitionservice.AgentSourceBuild) error {
	return errors.New("unexpected index build")
}

func (s *sourceCognitionBridgeStub) InvalidateAgentSourceIndex(context.Context, string, string, string) error {
	return nil
}

func (s *sourceCognitionBridgeStub) IngestAgentSource(_ context.Context, _, _, scopeID, snapshot, partition string, units []cognitionservice.AgentSourceUnit, omissions []cognitionservice.AgentSourceOmission) (cognitionservice.AgentSourceOutcome, error) {
	s.mu.Lock()
	s.seen = sourceIngestObservation{calls: s.seen.calls + 1, snapshot: snapshot, partition: partition, unitCount: len(units), omissionsNil: omissions == nil}
	s.mu.Unlock()
	if s.ingestNotify != nil {
		select {
		case s.ingestNotify <- struct{}{}:
		default:
		}
	}
	return cognitionservice.AgentSourceOutcome{Status: "unconfigured", ScopeID: scopeID, SnapshotIdentity: snapshot, PartitionIdentity: partition, Generation: 1, UnitCount: uint32(len(units)), OmissionCount: uint32(len(omissions))}, nil
}

func (s *sourceCognitionBridgeStub) SearchAgentSource(_ context.Context, _, _, scopeID, snapshot string, _ cognitionservice.AgentSourceQuery) (cognitionservice.AgentSourceOutcome, error) {
	if s.searchErr != nil {
		return cognitionservice.AgentSourceOutcome{}, s.searchErr
	}
	out := s.search
	if out.ScopeID == "" {
		out.ScopeID = scopeID
	}
	if out.SnapshotIdentity == "" {
		out.SnapshotIdentity = snapshot
	}
	return out, nil
}

func (s *sourceCognitionBridgeStub) InspectAgentSource(_ context.Context, _, scopeID, snapshot string) (cognitionservice.AgentSourceOutcome, error) {
	if s.inspectErr != nil {
		return cognitionservice.AgentSourceOutcome{}, s.inspectErr
	}
	if s.inspectOutcome.Status != "" {
		out := s.inspectOutcome
		if out.ScopeID == "" {
			out.ScopeID = scopeID
		}
		if out.SnapshotIdentity == "" {
			out.SnapshotIdentity = snapshot
		}
		return out, nil
	}
	return cognitionservice.AgentSourceOutcome{Status: "unconfigured", ScopeID: scopeID, SnapshotIdentity: snapshot}, nil
}

func (s *sourceCognitionBridgeStub) DeleteAgentSource(_ context.Context, _, scopeID, snapshot string) (cognitionservice.AgentSourceOutcome, error) {
	if s.deleteErr != nil {
		return cognitionservice.AgentSourceOutcome{}, s.deleteErr
	}
	if s.deleteOutcome.Status != "" {
		out := s.deleteOutcome
		if out.ScopeID == "" {
			out.ScopeID = scopeID
		}
		if out.SnapshotIdentity == "" {
			out.SnapshotIdentity = snapshot
		}
		return out, nil
	}
	return cognitionservice.AgentSourceOutcome{Status: "already_absent", ScopeID: scopeID, SnapshotIdentity: snapshot}, nil
}

func sourceCognitionTestPartition(t *testing.T, snapshot localAgentSourceSnapshotV2) localAgentSourcePartitionV1 {
	t.Helper()
	partition, err := projectLocalAgentSourcePartitionV1(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	return partition
}

func sourceCognitionTestTurnView(t *testing.T, snapshot localAgentSourceSnapshotV2) localAgentTurnSourceViewV1 {
	t.Helper()
	view, err := localAgentTurnSourceViewFromSnapshotV1(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

func TestDataRootHandoffClosesAndReopensRuntimeAgentAdmission(t *testing.T) {
	sourceCtx, sourceCancel := context.WithCancel(context.Background())
	memoryCtx, memoryCancel := context.WithCancel(context.Background())
	chatCtx, chatCancel := context.WithCancel(context.Background())
	service := &Service{
		sourceCognitionLifecycleCtx: sourceCtx, sourceCognitionLifecycleCancel: sourceCancel,
		sourceCognitionJobs:         make(map[string]bool),
		cognitionMemoryLifecycleCtx: memoryCtx, cognitionMemoryLifecycleCancel: memoryCancel,
		cognitionMemoryDraining: make(map[string]bool), cognitionMemoryDrainPending: make(map[string]bool),
		chatAsyncLifecycleCtx: chatCtx, chatAsyncLifecycleCancel: chatCancel,
		chatTurns: make(map[string]*publicChatTurnState), chatFollowUps: make(map[string]*publicChatFollowUpState),
		agentRealtimeSessions: make(map[string]*localAppAgentRealtimeSession),
	}
	service.QuiesceDataRoot()
	if !service.isClosed() || sourceCtx.Err() == nil || memoryCtx.Err() == nil || chatCtx.Err() == nil {
		t.Fatal("Runtime Agent root handoff did not close current activation work")
	}
	service.ResumeDataRootAfterAbort()
	if service.isClosed() || service.sourceCognitionLifecycleCtx.Err() != nil || service.cognitionMemoryLifecycleCtx.Err() != nil || service.chatAsyncLifecycleCtx.Err() != nil {
		t.Fatal("pre-commit abort did not reopen Runtime Agent for unchanged activation")
	}
}
