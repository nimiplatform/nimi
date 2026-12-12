package ai

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

type countingCustodySecretStore struct {
	mu      sync.Mutex
	values  map[string]string
	writes  int
	reads   int
	deletes int
}

func newCountingCustodySecretStore() *countingCustodySecretStore {
	return &countingCustodySecretStore{values: make(map[string]string)}
}

func (s *countingCustodySecretStore) WriteSecret(id string, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.writes++
	s.values[id] = value
	return nil
}

func (s *countingCustodySecretStore) ReadSecret(id string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reads++
	value, ok := s.values[id]
	return value, ok, nil
}

func (s *countingCustodySecretStore) DeleteSecret(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deletes++
	delete(s.values, id)
	return nil
}

func (s *countingCustodySecretStore) counts() (writes, reads, deletes int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writes, s.reads, s.deletes
}

type syncCloudWriteAuditHarness struct {
	fixture        managedCloudScenarioTestFixture
	store          *scenarioJobStore
	localStatePath string
	artifactRoot   string
	secrets        *countingCustodySecretStore
	storeWrites    atomic.Int32
	attemptsMu     sync.Mutex
	attempts       []scenarioJobPersistenceAttempt
	execReq        *runtimev1.ExecuteScenarioRequest
	streamReq      *runtimev1.StreamScenarioRequest
}

func newSyncCloudWriteAuditHarness(t *testing.T, handler http.HandlerFunc) *syncCloudWriteAuditHarness {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	secrets := newCountingCustodySecretStore()
	connStore := connector.NewConnectorStoreWithSecretStore(t.TempDir(), secrets)
	created, err := connStore.Create(connector.ConnectorRecord{
		ConnectorID: "connector-openai-managed",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "user-001",
		Provider:    "openai",
		Endpoint:    server.URL,
		Label:       "openai Managed",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "test-key")
	if err != nil {
		t.Fatalf("create counted Connector: %v", err)
	}
	connectorSvc := connector.New(logger, connStore, nil)
	listCtx := authn.WithIdentity(
		metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-nimi-app-id", "nimi.desktop")),
		&authn.Identity{SubjectUserID: "user-001"},
	)
	descriptor := connectorModelDescriptorForAITest(t, connectorSvc, listCtx, created.ConnectorID, "gpt-6-luna")
	cfg := Config{
		CloudProviders:        map[string]nimillm.ProviderCredentials{"openai": {BaseURL: server.URL, APIKey: "test-key"}},
		AllowLoopbackEndpoint: true,
	}
	svc, err := newFromProviderConfig(logger, nil, connStore, cfg, 8, 2)
	if err != nil {
		t.Fatalf("new managed cloud ai service: %v", err)
	}
	fixture := managedCloudScenarioTestFixture{
		service:          svc,
		connectorService: connectorSvc,
		context:          listCtx,
		connectorID:      created.ConnectorID,
		descriptor:       descriptor,
		targetRef:        cloudScenarioTargetRefForDescriptor(created.ConnectorID, descriptor),
	}

	store, localStatePath := newDurableScenarioJobStoreForFailureTest(t)
	h := &syncCloudWriteAuditHarness{
		fixture:        fixture,
		store:          store,
		localStatePath: localStatePath,
		artifactRoot:   t.TempDir(),
		secrets:        secrets,
	}
	store.durable.contentWritten = func(int) {
		h.storeWrites.Add(1)
	}
	store.persistenceFailure = func(attempt scenarioJobPersistenceAttempt) error {
		h.attemptsMu.Lock()
		h.attempts = append(h.attempts, attempt)
		h.attemptsMu.Unlock()
		return nil
	}
	fixture.service.scenarioJobs = store

	diskArtifacts, err := runtimeartifact.NewDiskStore(h.artifactRoot)
	if err != nil {
		t.Fatalf("NewDiskStore: %v", err)
	}
	fixture.service.SetRuntimeArtifactStore(diskArtifacts)

	const appID = "app.cloud.write-budget"
	target := cloudModelTargetForDescriptor(fixture.descriptor, "text.generate")
	target.WireDialect = nimillm.DialectOpenAIChatCompletions
	aiCfg := appAIConfig(appID, &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Defaults:           mustCloudDefaults(t, map[string]any{"maxTokens": 32}),
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target:       target,
		}},
	})
	if err := overwriteAIConfigStoreForTest(scenarioJobUserContext(appID, "user-001"), fixture.service.aiConfigStore, "user-001", aiCfg); err != nil {
		t.Fatalf("store AIConfig: %v", err)
	}
	spec := &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{Role: "user", Content: "audit synchronous cloud writes"}},
	}}}
	h.execReq = &runtimev1.ExecuteScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001", TimeoutMs: 10_000},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec:          spec,
	}
	h.streamReq = &runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001", TimeoutMs: 10_000},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec:          spec,
	}
	return h
}

func countFilesUnderDir(t *testing.T, root string) int {
	t.Helper()
	count := 0
	err := filepath.WalkDir(root, func(_ string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			count++
		}
		return nil
	})
	if err != nil {
		t.Fatalf("WalkDir(%s): %v", root, err)
	}
	return count
}

func openTestAIObservationStore(t *testing.T) *aitelemetry.Store {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	backend, err := runtimepersistence.Open(logger, filepath.Join(t.TempDir(), "runtime.json"))
	if err != nil {
		t.Fatalf("runtimepersistence.Open: %v", err)
	}
	owner := aitelemetry.Open(backend, logger)
	t.Cleanup(func() {
		_ = owner.Close()
		_ = backend.Close()
	})
	return owner
}

// TestSynchronousCloudCallWriteCountAndJournalCheckpoints directly verifies
// D14=B zero-write immediate execution on ExecuteScenario (SYNC) and
// StreamScenario (STREAM) cloud text calls:
//   - scenario-jobs.json: 0 writes, 0 persisted ScenarioJobs.
//   - SecretStore: 0 WriteSecret / 0 DeleteSecret.
//   - runtime-artifacts/: 0 files.
//   - aitelemetry still records the completed invocations with usage.
func TestSynchronousCloudCallWriteCountAndJournalCheckpoints(t *testing.T) {
	var providerHits atomic.Int32
	h := newSyncCloudWriteAuditHarness(t, func(w http.ResponseWriter, r *http.Request) {
		providerHits.Add(1)
		if r.Header.Get("Authorization") != "Bearer test-key" {
			http.Error(w, "bad auth", http.StatusUnauthorized)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if stream, _ := body["stream"].(bool); stream {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"stream-ok\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2}}\n\n"))
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"sync-ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2}}`))
	})
	telemetry := openTestAIObservationStore(t)
	h.fixture.service.SetAIObservationStore(telemetry)

	ctx := scenarioJobUserContext("app.cloud.write-budget", "user-001")

	for callIdx := 1; callIdx <= 2; callIdx++ {
		writesBefore := h.storeWrites.Load()
		secretWritesBefore, _, secretDeletesBefore := h.secrets.counts()
		artifactFilesBefore := countFilesUnderDir(t, h.artifactRoot)

		resp, err := h.fixture.service.ExecuteScenario(ctx, h.execReq)
		if err != nil || outputText(resp.GetOutput()) != "sync-ok" {
			t.Fatalf("ExecuteScenario #%d = %+v, err=%v", callIdx, resp, err)
		}
		if resp.GetTraceId() == "" {
			t.Fatalf("ExecuteScenario #%d returned empty trace_id", callIdx)
		}

		storeDelta := h.storeWrites.Load() - writesBefore
		secretWritesAfter, _, secretDeletesAfter := h.secrets.counts()
		artifactFilesAfter := countFilesUnderDir(t, h.artifactRoot)

		if storeDelta != 0 {
			h.attemptsMu.Lock()
			gotAttempts := append([]scenarioJobPersistenceAttempt(nil), h.attempts...)
			h.attemptsMu.Unlock()
			t.Fatalf("ExecuteScenario #%d scenario-jobs.json writes = %d, want 0; attempts=%+v", callIdx, storeDelta, gotAttempts)
		}
		if secretWritesAfter != secretWritesBefore || secretDeletesAfter != secretDeletesBefore {
			t.Fatalf("ExecuteScenario #%d touched durable SecretStore: writes %d->%d deletes %d->%d",
				callIdx, secretWritesBefore, secretWritesAfter, secretDeletesBefore, secretDeletesAfter)
		}
		if artifactFilesAfter != artifactFilesBefore {
			t.Fatalf("ExecuteScenario #%d wrote %d runtime-artifact files, want 0", callIdx, artifactFilesAfter-artifactFilesBefore)
		}
	}

	writesBefore := h.storeWrites.Load()
	secretWritesBefore, _, secretDeletesBefore := h.secrets.counts()
	artifactFilesBefore := countFilesUnderDir(t, h.artifactRoot)
	stream := &mockScenarioEventStream{ctx: ctx}
	if err := h.fixture.service.StreamScenario(h.streamReq, stream); err != nil {
		t.Fatalf("StreamScenario: %v", err)
	}
	if storeDelta := h.storeWrites.Load() - writesBefore; storeDelta != 0 {
		t.Fatalf("StreamScenario scenario-jobs.json writes = %d, want 0", storeDelta)
	}
	secretWritesAfter, _, secretDeletesAfter := h.secrets.counts()
	if secretWritesAfter != secretWritesBefore || secretDeletesAfter != secretDeletesBefore {
		t.Fatalf("StreamScenario touched durable SecretStore: writes %d->%d deletes %d->%d",
			secretWritesBefore, secretWritesAfter, secretDeletesBefore, secretDeletesAfter)
	}
	if artifactFilesAfter := countFilesUnderDir(t, h.artifactRoot); artifactFilesAfter != artifactFilesBefore {
		t.Fatalf("StreamScenario wrote %d runtime-artifact files, want 0", artifactFilesAfter-artifactFilesBefore)
	}
	if providerHits.Load() != 3 {
		t.Fatalf("provider hits = %d, want 3", providerHits.Load())
	}

	h.store.mu.RLock()
	jobCount := len(h.store.jobs)
	h.store.mu.RUnlock()
	if jobCount != 0 {
		t.Fatalf("immediate sync/stream persisted jobs = %d, want 0", jobCount)
	}
	if _, err := os.Stat(h.store.durablePath); !os.IsNotExist(err) {
		t.Fatalf("scenario-jobs.json unexpectedly created: err=%v", err)
	}

	// Verify aitelemetry still observed all 3 immediate Cloud calls cleanly.
	from := time.Now().UTC().Add(-time.Hour)
	deadline := time.Now().Add(3 * time.Second)
	for {
		history, err := telemetry.CloudHistory(ctx, "user-001", "", from, time.Now().UTC().Add(time.Minute), 10, "")
		if err != nil {
			t.Fatalf("telemetry.CloudHistory: %v", err)
		}
		if len(history.GetAttempts()) >= 3 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("aitelemetry cloud history count = %d, want >= 3", len(history.GetAttempts()))
		}
		time.Sleep(10 * time.Millisecond)
	}
	snap := telemetry.Snapshot("user-001", 20)
	if len(snap.GetExecutions()) != 0 {
		t.Fatalf("aitelemetry active executions not settled after FinishOperation: %+v", snap.GetExecutions())
	}
}

func TestImmediateZeroWriteLocalTextAndFortyImageRetrievalAndDurableMemoryEmbedding(t *testing.T) {
	t.Run("local sync and stream text calls write 0 scenario-jobs and 0 runtime-artifacts and report telemetry", func(t *testing.T) {
		store, _ := newDurableScenarioJobStoreForFailureTest(t)
		var storeWrites atomic.Int32
		store.durable.contentWritten = func(int) { storeWrites.Add(1) }

		artifactRoot := t.TempDir()
		diskArtifacts, err := runtimeartifact.NewDiskStore(artifactRoot)
		if err != nil {
			t.Fatalf("NewDiskStore: %v", err)
		}

		svc := newTestService(nil)
		svc.scenarioJobs = store
		svc.SetRuntimeArtifactStore(diskArtifacts)
		telemetry := openTestAIObservationStore(t)
		svc.SetAIObservationStore(telemetry)
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "local-zero-write", "local-zero-write.gguf")})
		svc.SetLocalTextExecutionHost(&localTextHostStub{
			result: localexecution.TextResult{
				Text:         "local sync answer",
				FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP,
				TokenUsage:   &runtimev1.UsageStats{InputTokens: 5, OutputTokens: 3},
				ComputeMS:    12,
			},
			streamDeltas: []localexecution.TextDelta{{Text: "local "}, {Text: "stream"}},
		})

		ctx := localTextIntentContext(scenarioJobUserContext("app.local.zero-write", "user-001"), nil)
		req := localTextExecuteRequestForTest()
		req.Head.AppId = "app.local.zero-write"
		req.Head.SubjectUserId = "user-001"

		resp, err := svc.ExecuteScenario(ctx, req)
		if err != nil || outputText(resp.GetOutput()) != "local sync answer" {
			t.Fatalf("local ExecuteScenario = %+v, err=%v", resp, err)
		}
		stream := &mockScenarioEventStream{ctx: ctx}
		if err := svc.StreamScenario(&runtimev1.StreamScenarioRequest{
			Head:          req.GetHead(),
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
			Spec:          req.GetSpec(),
		}, stream); err != nil {
			t.Fatalf("local StreamScenario: %v", err)
		}

		if got := storeWrites.Load(); got != 0 {
			t.Fatalf("local sync+stream scenario-jobs.json writes = %d, want 0", got)
		}
		store.mu.RLock()
		jobCount := len(store.jobs)
		store.mu.RUnlock()
		if jobCount != 0 {
			t.Fatalf("local sync+stream scenarioJobs count = %d, want 0", jobCount)
		}
		if files := countFilesUnderDir(t, artifactRoot); files != 0 {
			t.Fatalf("local sync+stream wrote %d runtime-artifact files (must not write text/plain artifacts), want 0", files)
		}
		snap := telemetry.Snapshot("user-001", 20)
		if len(snap.GetExecutions()) != 0 {
			t.Fatalf("local immediate telemetry left unsettled active executions: %+v", snap.GetExecutions())
		}
	})

	t.Run("max-batch cloud text.embed (16 images) and text.rerank (40 images) execute with 0 scenario-jobs writes and 0 new artifact writes", func(t *testing.T) {
		const app, user = "app.retrieval.max", "user-001"
		png := l1CarrierPNGBytes(t)
		for _, row := range []struct {
			capability, provider, model string
			imageCount                  int
		}{
			{"text.embed", "cohere", "embed-v5.0-pro", 16},
			{"text.rerank", "dashscope", "qwen3-vl-rerank", 40},
		} {
			t.Run(row.capability, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if row.capability == "text.embed" {
						vecs := make([][]float64, row.imageCount)
						for i := range vecs {
							vecs[i] = make([]float64, 256)
						}
						_ = json.NewEncoder(w).Encode(map[string]any{"embeddings": map[string]any{"float": vecs}})
						return
					}
					results := make([]map[string]any, row.imageCount)
					for i := range results {
						results[i] = map[string]any{"index": i, "relevance_score": 0.5}
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"output": map[string]any{"results": results}})
				}))
				defer server.Close()
				endpoint := server.URL
				if row.provider == "dashscope" {
					endpoint += "/proxy/api/v1"
				}
				f := newManagedCloudScenarioTestFixture(t, row.provider, row.model, endpoint, Config{AllowLoopbackEndpoint: true})
				store, _ := newDurableScenarioJobStoreForFailureTest(t)
				var storeWrites atomic.Int32
				store.durable.contentWritten = func(int) { storeWrites.Add(1) }
				f.service.scenarioJobs = store

				artifactRoot := t.TempDir()
				diskArtifacts, err := runtimeartifact.NewDiskStore(artifactRoot)
				if err != nil {
					t.Fatal(err)
				}
				f.service.SetRuntimeArtifactStore(diskArtifacts)

				ctx := scenarioJobUserContext(app, user)
				intent := publicCloudFeatureIntent(t, f, app, row.capability)
				intent.RequiredFeatures = []string{"input.image"}
				if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, user, appAIConfig(app, intent)); err != nil {
					t.Fatal(err)
				}
				owner := &runtimeartifact.ArtifactOwner{SubjectUserID: user, AppID: app}
				putImageArtifactRecordForTest(t, f.service, "img-shared", owner, "image/png", png)
				ids := make([]string, row.imageCount)
				for i := range ids {
					ids[i] = "img-shared"
				}
				artifactFilesBefore := countFilesUnderDir(t, artifactRoot)

				req := &runtimev1.ExecuteScenarioRequest{
					Head:          &runtimev1.ScenarioRequestHead{AppId: app, SubjectUserId: user},
					ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
					Spec:          &runtimev1.ScenarioSpec{},
				}
				if row.capability == "text.embed" {
					width := uint32(256)
					req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED
					req.Spec.Spec = &runtimev1.ScenarioSpec_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{
						Dimensions:       &width,
						ImageArtifactIds: ids,
						Purpose:          runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY,
					}}
				} else {
					req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK
					req.Spec.Spec = &runtimev1.ScenarioSpec_TextRerank{TextRerank: &runtimev1.TextRerankScenarioSpec{
						Query:            "find matching image",
						ImageArtifactIds: ids,
					}}
				}
				resp, err := f.service.ExecuteScenario(ctx, req)
				if err != nil {
					t.Fatalf("ExecuteScenario(%d-image %s): %v", row.imageCount, row.capability, err)
				}
				if row.capability == "text.embed" && len(resp.GetOutput().GetTextEmbed().GetVectors()) != row.imageCount {
					t.Fatalf("embed vectors = %d, want %d", len(resp.GetOutput().GetTextEmbed().GetVectors()), row.imageCount)
				}
				if row.capability == "text.rerank" && len(resp.GetOutput().GetTextRerank().GetResults()) != row.imageCount {
					t.Fatalf("rerank results = %d, want %d", len(resp.GetOutput().GetTextRerank().GetResults()), row.imageCount)
				}
				if got := storeWrites.Load(); got != 0 {
					t.Fatalf("%d-image %s wrote scenario-jobs.json %d times, want 0", row.imageCount, row.capability, got)
				}
				store.mu.RLock()
				jobCount := len(store.jobs)
				store.mu.RUnlock()
				if jobCount != 0 {
					t.Fatalf("%d-image %s persisted %d jobs, want 0", row.imageCount, row.capability, jobCount)
				}
				if filesAfter := countFilesUnderDir(t, artifactRoot); filesAfter != artifactFilesBefore {
					t.Fatalf("%d-image %s wrote %d new artifact files, want 0", row.imageCount, row.capability, filesAfter-artifactFilesBefore)
				}
			})
		}
	})

	t.Run("CaptureMemoryEmbedding remains durable across shutdown", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"embedding": make([]float64, 1536), "index": 0}}})
		}))
		defer server.Close()
		f := newManagedCloudScenarioTestFixture(t, "openai", "text-embedding-3-small", server.URL, Config{AllowLoopbackEndpoint: true})
		store, localStatePath := newDurableScenarioJobStoreForFailureTest(t)
		var storeWrites atomic.Int32
		store.durable.contentWritten = func(int) { storeWrites.Add(1) }
		f.service.scenarioJobs = store
		dims1536, err := structpb.NewStruct(map[string]any{"dimensions": 1536})
		if err != nil {
			t.Fatal(err)
		}
		if err := overwriteAIConfigStoreForTest(f.context, f.service.aiConfigStore, "user-001", &runtimev1.AIConfig{
			Owner: aiconfig.LocalAgentSubsystemOwner(),
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
				CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
				Defaults:           dims1536,
				Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: f.connectorID,
					Target:       cloudModelTargetForDescriptor(f.descriptor, capabilitydriver.TextEmbedCapabilityContract),
				}},
			}},
		}); err != nil {
			t.Fatal(err)
		}
		desc, err := f.service.DescribeMemoryEmbedding(f.context)
		if err != nil {
			t.Fatalf("DescribeMemoryEmbedding: %v", err)
		}
		_, ref, err := f.service.CaptureMemoryEmbedding(f.context, []string{"durable memory chunk"}, desc.SpaceID, EmbeddingOwner{Kind: "memory", AgentRef: "agent-1", OperationID: "op-1", BankRef: "bank-1", LifecycleRef: "life-1"}, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT)
		if err != nil {
			t.Fatalf("CaptureMemoryEmbedding: %v", err)
		}
		if len(ref) == 0 || storeWrites.Load() == 0 {
			t.Fatalf("CaptureMemoryEmbedding was not durably persisted: writes=%d", storeWrites.Load())
		}
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		if err := f.service.DrainRuntimeJobs(ctx); err != nil {
			t.Fatal(err)
		}
		reopened, err := newScenarioJobStoreForLocalStatePath(localStatePath)
		if err != nil {
			t.Fatalf("reopen durable store: %v", err)
		}
		if len(reopened.jobs) != 1 {
			t.Fatalf("reopened durable memory embedding jobs = %d, want 1", len(reopened.jobs))
		}
		for _, record := range reopened.jobs {
			if record.job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED || record.payload == nil || record.payload.State != "disposed" {
				t.Fatal("shutdown returned before the pending embedding was canceled and its payload disposed")
			}
		}
	})
}

func TestSynchronousCloudZeroWritesPreserveCustodyCancellationAndRestartOutcome(t *testing.T) {
	t.Run("pre-dispatch cancel uses 0 writes and releases custody with 0 provider hits", func(t *testing.T) {
		var providerHits atomic.Int32
		h := newSyncCloudWriteAuditHarness(t, func(w http.ResponseWriter, _ *http.Request) {
			providerHits.Add(1)
			w.WriteHeader(http.StatusOK)
		})
		h.fixture.service.scheduler = scheduler.New(scheduler.Config{GlobalConcurrency: 1, PerAppConcurrency: 1})
		releaseBlocker, _, err := h.fixture.service.scheduler.Acquire(context.Background(), "other.app")
		if err != nil {
			t.Fatalf("acquire blocker: %v", err)
		}
		defer releaseBlocker()

		reqCtx, cancel := context.WithCancel(scenarioJobUserContext("app.cloud.write-budget", "user-001"))
		errCh := make(chan error, 1)
		go func() {
			_, execErr := h.fixture.service.ExecuteScenario(reqCtx, h.execReq)
			errCh <- execErr
		}()

		// Wait deterministically until beginImmediateCloudExecution has sealed
		// ephemeral credential custody and entered scheduler admission.
		deadline := time.Now().Add(3 * time.Second)
		for h.fixture.service.connStore.EphemeralCustodyCount() == 0 {
			if time.Now().After(deadline) {
				t.Fatal("queued immediate request did not capture ephemeral credential custody before timeout")
			}
			time.Sleep(time.Millisecond)
		}
		cancel()

		select {
		case execErr := <-errCh:
			if status.Code(execErr) != codes.Canceled {
				t.Fatalf("pre-dispatch cancel err = %v, want Canceled", execErr)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("canceled queued request did not exit")
		}
		if providerHits.Load() != 0 {
			t.Fatalf("pre-dispatch cancel hit provider %d times", providerHits.Load())
		}
		if got := h.storeWrites.Load(); got != 0 {
			t.Fatalf("pre-dispatch cancel writes = %d, want 0", got)
		}
		if remaining := h.fixture.service.connStore.EphemeralCustodyCount(); remaining != 0 {
			t.Fatalf("pre-dispatch cancel leaked %d ephemeral credential custody entries", remaining)
		}
	})

	t.Run("exact captured input and credential survive connector deletion with 0 store writes and 0 secret writes", func(t *testing.T) {
		var sawAuth string
		var providerHits atomic.Int32
		h := newSyncCloudWriteAuditHarness(t, func(w http.ResponseWriter, r *http.Request) {
			providerHits.Add(1)
			sawAuth = r.Header.Get("Authorization")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"captured-ok"},"finish_reason":"stop"}]}`))
		})
		h.fixture.service.SetRemoteTextExecutionHost(&deleteConnectorBeforeTextHost{
			store:       h.fixture.service.connStore,
			connectorID: h.fixture.connectorID,
			delegate:    h.fixture.service.remoteTextHost,
		})
		secretWritesBefore, _, _ := h.secrets.counts()
		ctx := scenarioJobUserContext("app.cloud.write-budget", "user-001")
		resp, err := h.fixture.service.ExecuteScenario(ctx, h.execReq)
		if err != nil || outputText(resp.GetOutput()) != "captured-ok" {
			t.Fatalf("ExecuteScenario after Connector deletion = %+v, err=%v", resp, err)
		}
		if sawAuth != "Bearer test-key" || providerHits.Load() != 1 {
			t.Fatalf("auth=%q hits=%d, want Bearer test-key and 1", sawAuth, providerHits.Load())
		}
		if got := h.storeWrites.Load(); got != 0 {
			t.Fatalf("writes = %d, want 0", got)
		}
		secretWritesAfter, _, _ := h.secrets.counts()
		if secretWritesAfter != secretWritesBefore {
			t.Fatalf("immediate capture wrote to durable SecretStore: %d -> %d", secretWritesBefore, secretWritesAfter)
		}
	})

	t.Run("post-dispatch client cancel preserves Canceled OUTCOME_UNCERTAIN and 0 writes", func(t *testing.T) {
		dispatched := make(chan struct{})
		release := make(chan struct{})
		var providerHits atomic.Int32
		h := newSyncCloudWriteAuditHarness(t, func(w http.ResponseWriter, r *http.Request) {
			providerHits.Add(1)
			select {
			case <-dispatched:
			default:
				close(dispatched)
			}
			select {
			case <-release:
			case <-r.Context().Done():
			}
		})
		t.Cleanup(func() { close(release) })

		reqCtx, cancel := context.WithCancel(scenarioJobUserContext("app.cloud.write-budget", "user-001"))
		errCh := make(chan error, 1)
		go func() {
			_, execErr := h.fixture.service.ExecuteScenario(reqCtx, h.execReq)
			errCh <- execErr
		}()
		waitForRestartTestSignal(t, dispatched, "provider was not entered")
		cancel()

		select {
		case execErr := <-errCh:
			assertOutcomeUncertainError(t, execErr, runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_UNSPECIFIED, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED)
			if status.Code(execErr) != codes.Canceled {
				t.Fatalf("post-dispatch cancel code = %v, want Canceled", status.Code(execErr))
			}
		case <-time.After(3 * time.Second):
			t.Fatal("canceled running request did not exit")
		}
		if providerHits.Load() != 1 {
			t.Fatalf("provider hits = %d, want 1 (no replay)", providerHits.Load())
		}
		if got := h.storeWrites.Load(); got != 0 {
			t.Fatalf("post-dispatch cancel writes = %d, want 0", got)
		}
	})

	t.Run("post-dispatch restart preserves OUTCOME_UNCERTAIN billing warning and 0 writes", func(t *testing.T) {
		dispatched := make(chan struct{})
		release := make(chan struct{})
		var providerHits atomic.Int32
		h := newSyncCloudWriteAuditHarness(t, func(w http.ResponseWriter, r *http.Request) {
			providerHits.Add(1)
			select {
			case <-dispatched:
			default:
				close(dispatched)
			}
			select {
			case <-release:
			case <-r.Context().Done():
			}
		})
		t.Cleanup(func() { close(release) })

		shutdownCtx, shutdownSignal := rpcctx.WithShutdownSignal(scenarioJobUserContext("app.cloud.write-budget", "user-001"))
		reqCtx, cancel := context.WithCancel(shutdownCtx)
		errCh := make(chan error, 1)
		go func() {
			_, execErr := h.fixture.service.ExecuteScenario(reqCtx, h.execReq)
			errCh <- execErr
		}()
		waitForRestartTestSignal(t, dispatched, "provider was not entered")
		h.fixture.service.BeginRuntimeRestart()
		shutdownSignal.MarkServerShutdown()
		cancel()

		select {
		case execErr := <-errCh:
			assertOutcomeUncertainError(t, execErr, runtimev1.ExecutionInterruptionCause_EXECUTION_INTERRUPTION_CAUSE_RUNTIME_RESTART, runtimev1.ReasonCode_AI_EXECUTION_INTERRUPTED)
		case <-time.After(3 * time.Second):
			t.Fatal("restarted request did not exit")
		}
		if providerHits.Load() != 1 {
			t.Fatalf("provider hits = %d, want 1 (no replay)", providerHits.Load())
		}
		if got := h.storeWrites.Load(); got != 0 {
			t.Fatalf("post-dispatch restart writes = %d, want 0", got)
		}
	})

	t.Run("async cloud job still uses durable credential custody", func(t *testing.T) {
		fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-2.6-flare", "https://api.openai.com/v1", Config{})
		record, found, err := fixture.service.connStore.Get(fixture.connectorID)
		if err != nil || !found {
			t.Fatalf("load fixture Connector: found=%v err=%v", found, err)
		}
		secrets := newCountingCustodySecretStore()
		connStore := connector.NewConnectorStoreWithSecretStore(t.TempDir(), secrets)
		if _, err := connStore.Create(record, "test-key"); err != nil {
			t.Fatalf("create counted Connector: %v", err)
		}
		fixture.service.connStore = connStore
		store, _ := newDurableScenarioJobStoreForFailureTest(t)
		fixture.service.scenarioJobs = store
		host := newControlledRemoteMediaHost(false)
		fixture.service.SetRemoteMediaExecutionHost(host)

		writesBefore, _, deletesBefore := secrets.counts()
		ctx := withCloudScenarioTestIntent(scenarioJobUserContext("nimi.desktop", "user-001"), capabilitydriver.StableDiffusionCapabilityContract, fixture.targetRef)
		submitted, err := fixture.service.SubmitScenarioJob(ctx, cloudImageJobRequest("async durable custody"))
		if err != nil {
			t.Fatalf("SubmitScenarioJob: %v", err)
		}
		<-host.started
		writesDuring, _, _ := secrets.counts()
		if writesDuring != writesBefore+1 {
			t.Fatalf("ASYNC_JOB SecretStore writes = %d, want +1 durable custody write", writesDuring-writesBefore)
		}
		close(host.release)
		waitScenarioJobTerminal(t, fixture.service, submitted.GetJob().GetJobId(), 3*time.Second)
		waitCompletedScenarioJobCleanup(t, fixture.service, submitted.GetJob().GetJobId())
		_, _, deletesAfter := secrets.counts()
		if deletesAfter < deletesBefore+1 {
			t.Fatalf("ASYNC_JOB SecretStore deletes = %d, want at least +1 durable custody delete", deletesAfter-deletesBefore)
		}
	})
}

func TestImmediateCloudEphemeralCustodyReleasedAcrossAllTerminationPaths(t *testing.T) {
	newHarness := func(t *testing.T) (*syncCloudWriteAuditHarness, context.Context, *cloudTextEffectiveInputs) {
		t.Helper()
		h := newSyncCloudWriteAuditHarness(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"unused"},"finish_reason":"stop"}]}`))
		})
		ctx := scenarioJobUserContext("app.cloud.write-budget", "user-001")
		effective, err := h.fixture.service.captureCloudTextEffectiveInputs(ctx, h.execReq.GetHead(), h.execReq, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
		if err != nil {
			t.Fatalf("captureCloudTextEffectiveInputs: %v", err)
		}
		t.Cleanup(effective.release)
		return h, ctx, effective
	}

	t.Run("beginImmediateCloudExecution binds ephemeral custody decoupled from scenarioJobs and finish releases it", func(t *testing.T) {
		h, ctx, effective := newHarness(t)
		h.fixture.service.scenarioJobs = nil

		session, err := h.fixture.service.beginImmediateCloudExecution(
			ctx, h.execReq.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, effective.resolvedAssembly,
		)
		if err != nil {
			t.Fatalf("beginImmediateCloudExecution: %v", err)
		}
		if secret, err := h.fixture.service.connStore.LoadCredentialCustody(session.custodyRef); err != nil || secret != "test-key" {
			t.Fatalf("expected active ephemeral custody before finish: secret=%q err=%v", secret, err)
		}
		session.finish(nil)
		if secret, err := h.fixture.service.connStore.LoadCredentialCustody(session.custodyRef); err != nil || secret != "" {
			t.Fatalf("ephemeral custody leaked after finish: secret=%q err=%v", secret, err)
		}
		if remaining := h.fixture.service.connStore.EphemeralCustodyCount(); remaining != 0 {
			t.Fatalf("ephemeral custody count after finish = %d, want 0", remaining)
		}
		// Calling finish a second time must be idempotent.
		session.finish(nil)
	})

	t.Run("runtimeStopping rejects immediate Cloud execution with 0 writes and 0 leaked custody", func(t *testing.T) {
		h, ctx, effective := newHarness(t)
		h.store.runtimeStopping.Store(true)

		session, err := h.fixture.service.beginImmediateCloudExecution(
			ctx, h.execReq.GetHead(), runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, effective.resolvedAssembly,
		)
		if err == nil || status.Code(err) != codes.Unavailable || session != nil {
			t.Fatalf("beginImmediateCloudExecution on runtimeStopping = session:%v err:%v, want Unavailable", session, err)
		}
		if got := h.storeWrites.Load(); got != 0 {
			t.Fatalf("runtimeStopping wrote scenario-jobs.json %d times, want 0", got)
		}
		if remaining := h.fixture.service.connStore.EphemeralCustodyCount(); remaining != 0 {
			t.Fatalf("runtimeStopping leaked %d ephemeral custody entries", remaining)
		}
		if strings.TrimSpace(effective.resolvedAssembly.CredentialCustodyRef) != "" {
			t.Fatalf("runtimeStopping left custody ref %q", effective.resolvedAssembly.CredentialCustodyRef)
		}
	})
}
