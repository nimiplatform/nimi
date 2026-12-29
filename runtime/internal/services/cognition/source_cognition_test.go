package cognition

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/config"
)

func TestProjectAgentSourceOmissionsPreservesExplicitEmptyCoverage(t *testing.T) {
	omissions := projectAgentSourceOmissions([]AgentSourceOmission{})
	if omissions == nil || len(omissions) != 0 {
		t.Fatalf("explicit empty omissions = %#v", omissions)
	}
}

func TestCognitionCheckSyncRootMatchesPortableRuntimeOwnerState(t *testing.T) {
	dataRoot := t.TempDir()
	service, err := NewV1Owner(nil, config.Config{LocalStatePath: filepath.Join(dataRoot, "accounts", "runtime", "local-state.json")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := service.Close(); err != nil {
			t.Errorf("close Cognition owner: %v", err)
		}
	})
	resources, err := service.CheckSyncStateDirectory(context.Background(), filepath.Join(dataRoot, "accounts", "runtime"))
	if err != nil || len(resources) != 2 {
		t.Fatalf("Cognition owner inspection=%+v err=%v", resources, err)
	}
	for _, resource := range resources {
		if resource.Status != "available" || !strings.HasSuffix(resource.Reason, "_EMPTY") {
			t.Fatalf("fresh Cognition owner resource=%+v", resource)
		}
	}
	if _, err := service.CheckSyncStateDirectory(context.Background(), t.TempDir()); err == nil {
		t.Fatal("Cognition owner accepted a non-current data root")
	}
}

func testSourceExecutor(identity string, dimension int, execute func(context.Context, string, string, []string, string) (AgentSourceEmbeddingExecution, error)) AgentSourceEmbeddingExecutor {
	return AgentSourceEmbeddingExecutor{
		Describe: func(context.Context, string) AgentSourceEmbeddingSpace {
			return AgentSourceEmbeddingSpace{Status: "ready", Identity: identity, Dimension: dimension}
		},
		Execute: func(ctx context.Context, account, agent string, texts []string, purpose, expectedSpace string) (AgentSourceEmbeddingExecution, error) {
			if expectedSpace != identity {
				return AgentSourceEmbeddingExecution{}, fmt.Errorf("expected space %q, got %q", identity, expectedSpace)
			}
			return execute(ctx, account, agent, texts, purpose)
		},
	}
}

func TestAgentSourceGenerationCommitsBuildingBeforeTerminalReady(t *testing.T) {
	svc, cleanup := newSourceTestService(t)
	defer cleanup()
	started := make(chan struct{}, 1)
	embeddedTexts := make(chan []string, 1)
	release := make(chan struct{})
	svc.SetAgentSourceEmbeddingExecutor(testSourceExecutor("embed-test", 2, func(ctx context.Context, _, _ string, texts []string, _ string) (AgentSourceEmbeddingExecution, error) {
		select {
		case embeddedTexts <- append([]string(nil), texts...):
		default:
		}
		select {
		case started <- struct{}{}:
		default:
		}
		select {
		case <-release:
		case <-ctx.Done():
			return AgentSourceEmbeddingExecution{Status: "failure"}, ctx.Err()
		}
		vectors := make([][]float64, len(texts))
		for index := range vectors {
			vectors[index] = []float64{1, 0}
		}
		return AgentSourceEmbeddingExecution{Status: "ready", Identity: "embed-test", Dimension: 2, Vectors: vectors}, nil
	}))
	scopeID := "agent_source_generation_test"
	snapshot := strings.Repeat("a", 64)
	ref := AgentSourceRef{Kind: "worldCharacter", WorldID: "world-1", RefID: "character-1", SchemaVersion: "realm.world-character-core/v1", ContentHash: strings.Repeat("b", 64)}
	provenanceRefs := make([]string, 973)
	for index := range provenanceRefs {
		provenanceRefs[index] = "cbdb:OFFICE_CODES:" + string(rune('a'+index%26)) + fmt.Sprintf(":%d", index)
	}
	units := []AgentSourceUnit{{UnitID: "unit-1", Category: "biography_event", SourcePath: "profile.narrative", SourceRef: ref, Text: "source text", ProvenanceRefs: provenanceRefs, Priority: 10}}
	omissions := []AgentSourceOmission{{UnitID: "unit-omitted", Category: "behavior_detail", SourcePath: "profile.psychology", SourceRef: ref, OmissionReason: "optional_source_section_absent", ProvenanceRefs: []string{}}}
	text, err := svc.IngestAgentSource(context.Background(), "account-1", "local-agent-1", scopeID, snapshot, strings.Repeat("c", 64), units, omissions)
	if err != nil || text.Status != "unavailable" || text.Generation == 0 || len(started) != 0 {
		t.Fatalf("text ingestion = %+v, err=%v", text, err)
	}
	query := AgentSourceQuery{Text: "search", PartitionIdentity: text.PartitionIdentity, UnitCount: 1, OmissionCount: 1, Limit: 12}
	out, err := svc.SearchAgentSource(context.Background(), "account-1", "local-agent-1", scopeID, snapshot, query)
	if err != nil || out.Build.Generation != text.Generation || len(started) != 0 {
		t.Fatalf("first semantic request = %+v, err=%v", out, err)
	}
	if err := svc.BuildAgentSource(context.Background(), "account-1", "local-agent-1", scopeID, snapshot, text.PartitionIdentity, units, omissions, out.Build); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("embedding generation did not start")
	}
	select {
	case texts := <-embeddedTexts:
		if len(texts) != 1 || texts[0] != "source text" || strings.Contains(texts[0], "OFFICE_CODES") {
			t.Fatalf("embedding input includes provenance refs: %#v", texts)
		}
	default:
		t.Fatal("embedding input was not captured")
	}
	inspected, err := svc.InspectAgentSource(context.Background(), "account-1", scopeID, snapshot)
	if err != nil || inspected.Status != "building" || inspected.Generation != text.Generation+1 || inspected.PartitionIdentity != text.PartitionIdentity || inspected.UnitCount != 1 || inspected.OmissionCount != 1 {
		t.Fatalf("building inspection = %#v, err=%v", inspected, err)
	}
	// Configuration commit and its invalidation pass can straddle a request
	// that already claimed the new space. Preserve that in-flight build.
	if err := svc.InvalidateAgentSourceIndex(context.Background(), "account-1", scopeID, snapshot); err != nil {
		t.Fatal(err)
	}
	current, err := svc.InspectAgentSource(context.Background(), "account-1", scopeID, snapshot)
	if err != nil || current.Status != "building" || current.Generation != inspected.Generation {
		t.Fatalf("matching configuration discarded the current build: %+v, err=%v", current, err)
	}
	close(release)
	deadline := time.Now().Add(2 * time.Second)
	for {
		inspected, err = svc.InspectAgentSource(context.Background(), "account-1", scopeID, snapshot)
		if err == nil && inspected.Status == "ready" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("terminal inspection = %#v, err=%v", inspected, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if inspected.Generation != text.Generation+1 || inspected.ScopeID != scopeID || inspected.SnapshotIdentity != snapshot {
		t.Fatalf("terminal generation changed binding = %#v", inspected)
	}
}

func newSourceTestService(t testing.TB) (*Service, func()) {
	t.Helper()
	svc, err := NewV1Owner(nil, config.Config{LocalStatePath: filepath.Join(t.TempDir(), "runtime.db")})
	if err != nil {
		t.Fatalf("NewV1Owner: %v", err)
	}
	return svc, func() {
		if err := svc.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	}
}
