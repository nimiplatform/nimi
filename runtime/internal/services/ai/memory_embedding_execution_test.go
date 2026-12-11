package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	"google.golang.org/protobuf/types/known/structpb"
)

// This runs the actual Memory port -> AI Service -> captured canonical Job ->
// HTTP Driver chain. The external server is a protocol fixture, not acceptance.
func TestMemoryEmbeddingBridgeUsesCapturedJobsAfterConfigChange(t *testing.T) {
	for _, badBatch := range []bool{false, true} {
		t.Run(map[bool]string{false: "captured-route", true: "mixed-space"}[badBatch], func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !strings.HasSuffix(r.URL.Path, "/embeddings") {
					http.NotFound(w, r)
					return
				}
				n := calls.Add(1)
				var req struct {
					Model string   `json:"model"`
					Input []string `json:"input"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					w.WriteHeader(400)
					return
				}
				if req.Model != "text-embedding-3-small" {
					t.Errorf("uncaptured model: %s", req.Model)
				}
				dimension := 1536
				if badBatch && n == 2 {
					dimension--
				}
				data := make([]map[string]any, len(req.Input))
				for i := range data {
					v := make([]float64, dimension)
					v[0] = 1
					data[i] = map[string]any{"embedding": v, "index": i}
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
			}))
			defer server.Close()
			f := newManagedCloudScenarioTestFixture(t, "openai", "text-embedding-3-small", server.URL, Config{CloudProviders: map[string]nimillm.ProviderCredentials{}, AllowLoopbackEndpoint: true})
			catalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
			if err != nil {
				t.Fatal(err)
			}
			store, _ := newDurableScenarioJobStoreForFailureTest(t)
			f.service.scenarioJobs = store
			f.service.speechCatalog = catalog
			f.connectorService.SetModelCatalogResolver(catalog)
			dimsDefault, err := structpb.NewStruct(map[string]any{"dimensions": 1536})
			if err != nil {
				t.Fatal(err)
			}
			config := &runtimev1.AIConfig{Owner: aiconfig.LocalAgentSubsystemOwner(), Capabilities: []*runtimev1.AIConfigCapabilityIntent{{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, Defaults: dimsDefault, Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: cloudModelTargetForDescriptor(f.descriptor, capabilitydriver.TextEmbedCapabilityContract)}}}}}
			if err := overwriteAIConfigStoreForTest(f.context, f.service.aiConfigStore, "user-001", config); err != nil {
				t.Fatal(err)
			}
			description, err := f.service.DescribeMemoryEmbedding(f.context)
			if err != nil {
				t.Fatal(err)
			}
			backend, err := runtimepersistence.Open(nil, filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := backend.Close(); err != nil {
					t.Errorf("close Memory backend: %v", err)
				}
			})
			var captured []byte
			port := cognitionmemory.NewRuntimeEmbeddingPort(backend, "user-001", "agent-a",
				func(ctx context.Context, _, _ string, req memoryv1.AIEmbeddingRequest) (cognitionmemory.ResolvedEmbeddingBinding, error) {
					d, raw, err := f.service.CaptureMemoryEmbedding(ctx, req.Inputs, req.EmbeddingSpaceRef, EmbeddingOwner{Kind: "memory", AgentRef: "agent-a", OperationID: req.OperationID, BankRef: "bank-a", LifecycleRef: "life-a"}, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED)
					if err != nil {
						return cognitionmemory.ResolvedEmbeddingBinding{}, err
					}
					captured = raw
					durable, readErr := inspectScenarioJobRowsForTest(store.durablePath)
					if readErr != nil || !bytes.Contains(durable, []byte("ai_config_revision")) || bytes.Contains(durable, []byte("test-key")) {
						t.Fatalf("incomplete or secret-bearing Memory Job capture: %v", readErr)
					}
					if calls.Load() != 0 {
						t.Fatal("provider called before custody")
					}
					if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, "user-001", &runtimev1.AIConfig{Owner: aiconfig.LocalAgentSubsystemOwner()}); err != nil {
						t.Fatal(err)
					}
					return cognitionmemory.ResolvedEmbeddingBinding{ConfigRevision: d.ConfigRevision, EmbeddingSpaceRef: d.SpaceID, Execution: raw, Discard: func() error { return f.service.DiscardMemoryEmbedding(context.WithoutCancel(ctx), raw) }}, nil
				}, func(ctx context.Context, raw []byte) (memoryv1.AIEmbeddingResult, error) {
					r, err := f.service.ExecuteMemoryEmbedding(ctx, raw)
					return memoryv1.AIEmbeddingResult{Vectors: r.Vectors, Dimension: r.Dimension, SpaceID: r.SpaceID}, err
				}, func(ctx context.Context, _, agent string, raw []byte) error {
					return f.service.DisposeMemoryEmbeddingForOwner(ctx, agent, raw)
				})
			req := memoryv1.AIEmbeddingRequest{OperationID: "memory-build", ConfigRevision: description.ConfigRevision, EmbeddingSpaceRef: description.SpaceID, Inputs: make([]string, 21)}
			for i := range req.Inputs {
				req.Inputs[i] = "committed memory text"
			}
			result, err := port.Embed(f.context, req)
			if badBatch {
				if err == nil {
					t.Fatal("mixed actual embedding spaces were accepted")
				}
				if calls.Load() != 2 {
					t.Fatalf("continued after incompatible batch: %d", calls.Load())
				}
				return
			}
			if err != nil || len(result.Vectors) != 21 || result.SpaceID != description.SpaceID {
				t.Fatalf("captured result: %+v %v", result, err)
			}
			if _, err := port.Embed(f.context, req); err != nil {
				t.Fatal(err)
			}
			if calls.Load() != 3 {
				t.Fatalf("result retry re-executed: %d", calls.Load())
			}
			if _, err := f.service.ExecuteMemoryEmbedding(f.context, captured); err == nil {
				t.Fatal("terminal Jobs were redispatched")
			}
		})
	}
}

func newCapturedLocalMemoryTest(t *testing.T, ctx context.Context) (*Service, *mutableLocalExecutionResolver, *localTextHostStub, MemoryEmbeddingDescription, []byte, string) {
	t.Helper()
	s := newTestService(nil)
	store, statePath := newDurableScenarioJobStoreForFailureTest(t)
	s.scenarioJobs = store
	catalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	s.speechCatalog = catalog
	digest := "d4e388894e09cf3816e8b0896d81d265b55e7a9fff9ab03fe8bf4ef5e11295ac" // pragma: allowlist secret - fixture model content digest
	dir := t.TempDir()
	resolver := &mutableLocalExecutionResolver{projection: &localexecution.SelectedLocalExecution{LoadoutID: "old-loadout", CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, RecipeID: capabilitydriver.LlamaEmbedGGUFRecipeID, RecipeRevision: "1", DriverIdentity: (&capabilitydriver.Identity{ImplementationID: capabilitydriver.LlamaEmbedImplementationID, DriverID: capabilitydriver.LlamaDriverID, DriverDialect: capabilitydriver.LlamaEmbedDriverDialect}).Proto(), ModelContextWindowTokens: 8192, EmbeddingDimension: 768, Requirements: []*capabilitydriver.LocalCapabilityRequirement{{RequirementId: capabilitydriver.EmbeddingGGUFRequirementID}}, ExactBindings: []localexecution.ExactBinding{{EmbeddingInputProtocol: capabilitydriver.EmbeddingInputNativeV1, RequirementID: capabilitydriver.EmbeddingGGUFRequirementID, ModelAssetID: "old-asset", AbsolutePath: filepath.Join(dir, "embedding.gguf"), BundleDir: dir, DeclaredFiles: []string{"embedding.gguf"}, VerifiedContentID: "sha256:" + digest, EntrySHA256: digest}}, Configured: true}}
	s.SetLocalExecutionResolver(resolver)
	host := &localTextHostStub{embedResult: localexecution.EmbedResult{Vectors: []*runtimev1.EmbeddingVector{{Values: make([]float64, 768)}}}}
	s.SetLocalTextExecutionHost(host)
	if err := overwriteAIConfigStoreForTest(ctx, s.aiConfigStore, "user-001", &runtimev1.AIConfig{Owner: aiconfig.LocalAgentSubsystemOwner(), Capabilities: []*runtimev1.AIConfigCapabilityIntent{{CapabilityContract: capabilitydriver.TextEmbedCapabilityContract, Route: &runtimev1.AIConfigCapabilityIntent_Local{Local: &runtimev1.AIConfigLocalIntent{}}}}}); err != nil {
		t.Fatal(err)
	}
	d, err := s.DescribeMemoryEmbedding(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, raw, err := s.CaptureMemoryEmbedding(ctx, []string{"memory"}, d.SpaceID, EmbeddingOwner{Kind: "memory", AgentRef: "agent-a", OperationID: "operation-a", BankRef: "bank-a", LifecycleRef: "life-a"}, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED)
	if err != nil {
		t.Fatal(err)
	}
	return s, resolver, host, d, raw, statePath
}

func TestMemoryEmbeddingLocalCaptureIgnoresLaterSelection(t *testing.T) {
	ctx := scenarioJobUserContext("nimi.runtime.memory", "user-001")
	s, resolver, host, d, raw, _ := newCapturedLocalMemoryTest(t, ctx)
	resolver.projection = nil
	result, err := s.ExecuteMemoryEmbedding(ctx, raw)
	if err != nil || result.SpaceID != d.SpaceID {
		t.Fatalf("capture changed: %+v %v", result, err)
	}
	host.mu.Lock()
	defer host.mu.Unlock()
	if host.capturedEmbedPlan.ModelFiles()[0].ModelAssetID != "old-asset" {
		t.Fatal("used current selection")
	}
}

// Exercise description, capture and canonical Job execution together: a valid
// result must agree with the space advertised before executing the model.
func TestMemoryEmbeddingLocalRetrievalSpaceMatchesExecution(t *testing.T) {
	for _, protocol := range []string{capabilitydriver.EmbeddingInputNativeV1, capabilitydriver.EmbeddingInputNomicV1, capabilitydriver.EmbeddingInputGemma2V1} {
		t.Run(protocol, func(t *testing.T) {
			ctx := scenarioJobUserContext("nimi.runtime.memory", "user-001")
			s, resolver, host, _, initial, _ := newCapturedLocalMemoryTest(t, ctx)
			if err := s.DiscardMemoryEmbedding(ctx, initial); err != nil {
				t.Fatal(err)
			}
			selected := resolver.projection
			selected.ExactBindings[0].EmbeddingInputProtocol = protocol
			if protocol == capabilitydriver.EmbeddingInputGemma2V1 {
				gemma2SHA := strings.Repeat("e", 64)
				selected.RecipeID = capabilitydriver.LlamaEmbeddingGemma2RecipeID
				selected.DriverIdentity.DriverDialect = capabilitydriver.LlamaEmbeddingGemma2Dialect
				selected.ExactBindings[0].VerifiedContentID = "sha256:" + gemma2SHA
				selected.ExactBindings[0].EntrySHA256 = gemma2SHA
			}
			host.embedResult.Vectors[0].Values[0] = 1
			description, err := s.DescribeMemoryEmbedding(ctx)
			if err != nil {
				t.Fatal(err)
			}
			for _, purpose := range []runtimev1.TextEmbedPurpose{runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY} {
				owner := EmbeddingOwner{Kind: "memory", AgentRef: "agent-a", OperationID: purpose.String(), BankRef: "bank-a", LifecycleRef: "life-a"}
				_, raw, err := s.CaptureMemoryEmbedding(ctx, []string{"retrieval text"}, description.SpaceID, owner, purpose)
				if err != nil {
					t.Fatal(err)
				}
				result, err := s.ExecuteMemoryEmbedding(ctx, raw)
				if err != nil || result.SpaceID != description.SpaceID || result.Dimension != 768 || len(result.Vectors) != 1 {
					t.Fatalf("%s: described=%+v executed=%+v err=%v", purpose, description, result, err)
				}
			}
		})
	}
}

func TestMemoryEmbeddingCaptureReportsPartialBatchCleanupFailure(t *testing.T) {
	ctx := scenarioJobUserContext("nimi.runtime.memory", "user-001")
	s, _, _, description, initial, _ := newCapturedLocalMemoryTest(t, ctx)
	if err := s.DiscardMemoryEmbedding(ctx, initial); err != nil {
		t.Fatal(err)
	}
	captureErr, cleanupErr := errors.New("second batch capture failed"), errors.New("payload cleanup failed")
	created := 0
	s.scenarioJobs.persistenceFailure = func(attempt scenarioJobPersistenceAttempt) error {
		if attempt.Operation == scenarioJobPersistCreate {
			created++
			if created == 2 {
				return captureErr
			}
		}
		if attempt.Operation == "payload-fence" {
			return cleanupErr
		}
		return nil
	}
	t.Cleanup(func() {
		s.scenarioJobs.mu.Lock()
		s.scenarioJobs.persistenceFailure = nil
		s.scenarioJobs.mu.Unlock()
		if err := s.DisposeAgentMemoryEmbeddingPayloads(ctx, "agent-a"); err != nil {
			t.Errorf("dispose partial capture: %v", err)
		}
	})
	inputs := make([]string, memoryEmbeddingBatchSize+1)
	for i := range inputs {
		inputs[i] = "memory"
	}
	_, raw, err := s.CaptureMemoryEmbedding(ctx, inputs, description.SpaceID, EmbeddingOwner{Kind: "memory", AgentRef: "agent-a", OperationID: "partial-capture", BankRef: "bank-a", LifecycleRef: "life-a"}, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED)
	if raw != nil || !errors.Is(err, captureErr) || !errors.Is(err, cleanupErr) {
		t.Fatalf("lost capture or cleanup failure: capture=%s err=%v", raw, err)
	}
}

func TestMemoryEmbeddingExecutionReportsCleanupFailure(t *testing.T) {
	for _, invalidOutput := range []bool{false, true} {
		t.Run(map[bool]string{false: "valid-output", true: "invalid-output"}[invalidOutput], func(t *testing.T) {
			ctx := scenarioJobUserContext("nimi.runtime.memory", "user-001")
			s, _, host, _, raw, _ := newCapturedLocalMemoryTest(t, ctx)
			if invalidOutput {
				host.embedResult.Vectors[0].Values = []float64{1, 2}
			}
			cleanupErr := errors.New("payload cleanup failed")
			s.scenarioJobs.persistenceFailure = func(attempt scenarioJobPersistenceAttempt) error {
				if attempt.Operation == "payload-dispose" {
					return cleanupErr
				}
				return nil
			}
			t.Cleanup(func() {
				s.scenarioJobs.mu.Lock()
				s.scenarioJobs.persistenceFailure = nil
				s.scenarioJobs.mu.Unlock()
				if err := s.DiscardMemoryEmbedding(ctx, raw); err != nil {
					t.Errorf("retry payload cleanup: %v", err)
				}
			})
			result, err := s.ExecuteMemoryEmbedding(ctx, raw)
			if !errors.Is(err, cleanupErr) || len(result.Vectors) != 0 || result.SpaceID != "" || result.Dimension != 0 {
				t.Fatalf("cleanup failure returned success or a result: %+v %v", result, err)
			}
			if invalidOutput {
				if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("lost original execution reason: %v", err)
				}
			}
			var execution memoryEmbeddingExecution
			if err := json.Unmarshal(raw, &execution); err != nil {
				t.Fatal(err)
			}
			s.scenarioJobs.mu.RLock()
			state := s.scenarioJobs.jobs[execution.Jobs[0]].payload.State
			s.scenarioJobs.mu.RUnlock()
			if state != "pending" {
				t.Fatalf("cleanup obligation was lost: %s", state)
			}
		})
	}
}

func TestMemoryEmbeddingPendingCancellationAndMissingJobFailClosed(t *testing.T) {
	for _, state := range []string{"missing-job", "canceled-before-execution", "restart"} {
		t.Run(state, func(t *testing.T) {
			ctx, cancel := context.WithCancel(scenarioJobUserContext("nimi.runtime.memory", "user-001"))
			defer cancel()
			s, _, host, _, raw, statePath := newCapturedLocalMemoryTest(t, ctx)
			// Keep custody of the real capture even when the request below is corrupt.
			original := append([]byte(nil), raw...)
			defer func() {
				if err := s.DiscardMemoryEmbedding(context.WithoutCancel(ctx), original); err != nil {
					t.Errorf("discard original embedding capture: %v", err)
				}
			}()
			var execution memoryEmbeddingExecution
			if err := json.Unmarshal(raw, &execution); err != nil {
				t.Fatal(err)
			}
			if state == "canceled-before-execution" {
				s.scenarioJobs.mu.RLock()
				done := s.scenarioJobs.jobs[execution.Jobs[0]].done
				s.scenarioJobs.mu.RUnlock()
				cancel()
				select {
				case <-done:
				case <-time.After(2 * time.Second):
					t.Fatal("prepared Job retained custody after cancellation")
				}
				job, _ := s.scenarioJobs.get(execution.Jobs[0])
				if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
					t.Fatalf("unexpected terminal status: %s", job.GetStatus())
				}
			} else if state == "restart" {
				restored, err := newScenarioJobStoreForLocalStatePath(statePath)
				if err != nil {
					t.Fatal(err)
				}
				s.scenarioJobs = restored
			} else {
				// A missing canonical Job is not reconstructed from current configuration.
				execution.Jobs[0] = "missing-canonical-job"
				raw, _ = json.Marshal(execution)
			}
			if _, err := s.ExecuteMemoryEmbedding(context.WithoutCancel(ctx), raw); err == nil {
				t.Fatal("missing or canceled Job executed")
			}
			host.mu.Lock()
			defer host.mu.Unlock()
			if host.capturedEmbedPlan != nil {
				t.Fatal("provider executed without captured Job custody")
			}
		})
	}
}

func TestMemoryEmbeddingExternalOllamaBranch(t *testing.T) {
	adapter := &stubExternalTextEmbedAdapter{}
	svc, extSvc, execID := newExternalSyncTestFixture(t, adapter)
	jobStore, _ := newDurableScenarioJobStoreForFailureTest(t)
	svc.scenarioJobs = jobStore
	ctx := scenarioJobUserContext("nimi.runtime.memory", "acct-ext-1")

	setExtEmbedConfig := func(defaults *structpb.Struct) {
		t.Helper()
		cfg := &runtimev1.AIConfig{
			Owner: aiconfig.LocalAgentSubsystemOwner(),
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
				CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
				Defaults:           defaults,
				Route: &runtimev1.AIConfigCapabilityIntent_External{
					External: &runtimev1.AIConfigExternalIntent{
						ExecutorRef: execID,
						TargetRef:   "nomic-embed-text:latest",
					},
				},
			}},
		}
		if err := overwriteAIConfigStoreForTest(ctx, svc.aiConfigStore, "acct-ext-1", cfg); err != nil {
			t.Fatal(err)
		}
	}

	// 1. Missing persisted snapshot fails closed with 0 outbound network calls.
	setExtEmbedConfig(nil)
	if _, err := svc.DescribeMemoryEmbedding(ctx); err == nil {
		t.Fatal("expected error when no persisted Ollama snapshot exists")
	}
	if adapter.embedCalls != 0 {
		t.Fatalf("DescribeMemoryEmbedding must make 0 outbound calls, got %d", adapter.embedCalls)
	}

	// 2. Snapshot with digest but unknown EmbeddingLength==0 fails with ActionHint=configure_embedding_dimensions.
	execRec, foundRec, err := extSvc.Store().GetExecutor("acct-ext-1", execID)
	if err != nil || !foundRec || execRec.Generation == 0 {
		t.Fatalf("GetExecutor(%s): rec=%+v found=%v err=%v", execID, execRec, foundRec, err)
	}
	if err := extSvc.Store().SaveAccountOllamaSnapshots("acct-ext-1", execID, execRec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:      externalexec.OllamaModelSnapshotVersion,
		ExecutorID:         execID,
		ExecutorGeneration: execRec.Generation,
		ModelName:          "nomic-embed-text:latest",
		Digest:             "sha256:ollama-digest-v1",
		EmbeddingLength:    0,
	}}); err != nil {
		t.Fatal(err)
	}
	_, err = svc.DescribeMemoryEmbedding(ctx)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH {
		t.Fatalf("unknown dimension reason = %v (ok=%v), want CAPABILITY_CATALOG_MISMATCH (err=%v)", reason, ok, err)
	}
	if meta, ok := grpcerr.ExtractReasonMetadata(err); !ok || meta["action_hint"] != "configure_embedding_dimensions" {
		t.Fatalf("expected action_hint=configure_embedding_dimensions, got %+v", meta)
	}

	// 3. Explicit AIConfig.defaults.dimensions resolves unknown dimension with 0 network calls.
	dimsDefaults, _ := structpb.NewStruct(map[string]any{"dimensions": 4})
	setExtEmbedConfig(dimsDefaults)
	descDimOverride, err := svc.DescribeMemoryEmbedding(ctx)
	if err != nil {
		t.Fatalf("DescribeMemoryEmbedding with defaults.dimensions: %v", err)
	}
	if descDimOverride.Dimension != 4 || !strings.HasPrefix(descDimOverride.SpaceID, "emb-v1-") {
		t.Fatalf("unexpected descDimOverride: %+v", descDimOverride)
	}
	ownerOverride := EmbeddingOwner{Kind: "memory", AgentRef: "agent-ext", OperationID: "op-override", BankRef: "bank-a", LifecycleRef: "life-a"}
	_, rawOverride, err := svc.CaptureMemoryEmbedding(ctx, []string{"doc1"}, descDimOverride.SpaceID, ownerOverride, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT)
	if err != nil {
		t.Fatalf("CaptureMemoryEmbedding override: %v", err)
	}
	if adapter.embedCalls != 0 {
		t.Fatalf("CaptureMemoryEmbedding must make 0 outbound calls, got %d", adapter.embedCalls)
	}
	adapter.embedFn = func(_ context.Context, ep externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error) {
		if cap.Dimensions == nil || *cap.Dimensions != 4 || cap.ExpectedDimensions != 4 {
			t.Fatalf("expected Dimensions=4, got %+v", cap)
		}
		if ep.BearerToken != "super-secret-bearer-token-999" {
			t.Fatalf("expected sealed bearer token opened at execution time")
		}
		return externalexec.EmbedOutcome{
			Vectors:       [][]float64{{0.1, 0.2, 0.3, 0.4}},
			Dimensions:    4,
			ModelResolved: cap.ModelName,
			ModelDigest:   "sha256:ollama-digest-v1",
		}, nil
	}
	resOverride, err := svc.ExecuteMemoryEmbedding(ctx, rawOverride)
	if err != nil || resOverride.Dimension != 4 || resOverride.SpaceID != descDimOverride.SpaceID || len(resOverride.Vectors) != 1 {
		t.Fatalf("ExecuteMemoryEmbedding override: res=%+v err=%v", resOverride, err)
	}

	// 4. Native persisted snapshot (EmbeddingLength=3) + config change after Capture + zero secret on disk.
	if err := extSvc.Store().SaveAccountOllamaSnapshots("acct-ext-1", execID, execRec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:      externalexec.OllamaModelSnapshotVersion,
		ExecutorID:         execID,
		ExecutorGeneration: execRec.Generation,
		ModelName:          "nomic-embed-text:latest",
		Digest:             "sha256:ollama-digest-v1",
		EmbeddingLength:    3,
	}}); err != nil {
		t.Fatal(err)
	}
	setExtEmbedConfig(nil)
	descNative, err := svc.DescribeMemoryEmbedding(ctx)
	if err != nil {
		t.Fatalf("DescribeMemoryEmbedding native: %v", err)
	}
	if descNative.Dimension != 3 {
		t.Fatalf("native dimension = %d, want 3", descNative.Dimension)
	}
	ownerNative := EmbeddingOwner{Kind: "memory", AgentRef: "agent-ext", OperationID: "op-native", BankRef: "bank-a", LifecycleRef: "life-a"}
	_, rawNative, err := svc.CaptureMemoryEmbedding(ctx, []string{"alpha", "beta"}, descNative.SpaceID, ownerNative, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY)
	if err != nil {
		t.Fatalf("CaptureMemoryEmbedding native: %v", err)
	}
	durable, readErr := inspectScenarioJobRowsForTest(jobStore.durablePath)
	if readErr != nil || !bytes.Contains(durable, []byte("ai_config_revision")) || bytes.Contains(durable, []byte("super-secret-bearer-token-999")) {
		t.Fatalf("durable External Memory Job capture incomplete or leaked secret: %v", readErr)
	}
	// Clear AIConfig after Capture: captured Job must still execute with frozen revision/origin!
	if err := overwriteAIConfigStoreForTest(ctx, svc.aiConfigStore, "acct-ext-1", &runtimev1.AIConfig{Owner: aiconfig.LocalAgentSubsystemOwner()}); err != nil {
		t.Fatal(err)
	}
	adapter.embedFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error) {
		return externalexec.EmbedOutcome{
			Vectors:       [][]float64{{1, 2, 3}, {4, 5, 6}},
			Dimensions:    3,
			ModelResolved: cap.ModelName,
			ModelDigest:   "sha256:ollama-digest-v1",
		}, nil
	}
	resNative, err := svc.ExecuteMemoryEmbedding(ctx, rawNative)
	if err != nil || resNative.Dimension != 3 || resNative.SpaceID != descNative.SpaceID || len(resNative.Vectors) != 2 {
		t.Fatalf("ExecuteMemoryEmbedding native: res=%+v err=%v", resNative, err)
	}

	// 5. Digest drift between Capture and Execute MUST fail closed with AI_OUTPUT_INVALID.
	setExtEmbedConfig(nil)
	descDrift, err := svc.DescribeMemoryEmbedding(ctx)
	if err != nil {
		t.Fatalf("DescribeMemoryEmbedding drift: %v", err)
	}
	ownerDrift := EmbeddingOwner{Kind: "memory", AgentRef: "agent-ext", OperationID: "op-drift", BankRef: "bank-a", LifecycleRef: "life-a"}
	_, rawDrift, err := svc.CaptureMemoryEmbedding(ctx, []string{"gamma"}, descDrift.SpaceID, ownerDrift, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED)
	if err != nil {
		t.Fatalf("CaptureMemoryEmbedding drift: %v", err)
	}
	adapter.embedFn = func(_ context.Context, _ externalexec.ResolvedEndpoint, cap *externalexec.EmbedCapture) (externalexec.EmbedOutcome, error) {
		return externalexec.EmbedOutcome{
			Vectors:       [][]float64{{1, 2, 3}},
			Dimensions:    3,
			ModelResolved: cap.ModelName,
			ModelDigest:   "sha256:ollama-digest-CHANGED",
		}, nil
	}
	if _, err := svc.ExecuteMemoryEmbedding(ctx, rawDrift); err == nil {
		t.Fatal("expected digest drift during ExecuteMemoryEmbedding to fail closed")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("digest drift reason = %v (ok=%v), want AI_OUTPUT_INVALID (err=%v)", reason, ok, err)
	}

	// 6. Atomic Memory (executor, snapshot) lookup MUST reject cross-generation mismatch
	//    (and generation-0 snapshots on disk) with 0 outbound calls.
	newURL := "http://192.168.1.100:11434"
	updatedRec, err := extSvc.Store().UpdateExecutor("acct-ext-1", execID, externalexecservice.ExecutorMutations{BaseURL: &newURL})
	if err != nil || updatedRec.Generation != execRec.Generation+1 {
		t.Fatalf("UpdateExecutor = (%+v, err=%v), want generation %d", updatedRec, err, execRec.Generation+1)
	}
	// Even if a stale gen-1 or gen-0 snapshot file exists on disk while executor is at gen-2,
	// atomic Memory resolution MUST reject it cleanly.
	staleSnapshots, err := json.Marshal([]externalexec.OllamaModelSnapshot{
		{
			SchemaVersion:      externalexec.OllamaModelSnapshotVersion,
			ExecutorID:         execID,
			ExecutorGeneration: execRec.Generation,
			ModelName:          "nomic-embed-text:latest",
			Digest:             "sha256:stale-gen1-digest",
			EmbeddingLength:    768,
			ObservedAt:         time.Now().UTC(),
		},
		{
			SchemaVersion:      externalexec.OllamaModelSnapshotVersion,
			ExecutorID:         execID,
			ExecutorGeneration: 0,
			ModelName:          "nomic-embed-text:latest",
			Digest:             "sha256:gen0-wildcard-digest",
			EmbeddingLength:    768,
			ObservedAt:         time.Now().UTC(),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(extSvc.Store().StateDir(), "ollama_snapshots.json"), staleSnapshots, 0o600); err != nil {
		t.Fatal(err)
	}
	setExtEmbedConfig(nil)
	callsBefore := adapter.embedCalls
	if _, err := svc.DescribeMemoryEmbedding(ctx); err == nil {
		t.Fatal("DescribeMemoryEmbedding must reject stale/gen-0 snapshot when executor is at gen-2")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH {
		t.Fatalf("cross-generation mismatch reason = %v (ok=%v), want CAPABILITY_CATALOG_MISMATCH (err=%v)", reason, ok, err)
	}
	if adapter.embedCalls != callsBefore {
		t.Fatalf("DescribeMemoryEmbedding must make 0 outbound calls on generation mismatch, got +%d", adapter.embedCalls-callsBefore)
	}
	// Matching gen-2 snapshot succeeds cleanly via the single atomic lookup.
	if err := extSvc.Store().SaveAccountOllamaSnapshots("acct-ext-1", execID, updatedRec.Generation, []externalexec.OllamaModelSnapshot{{
		SchemaVersion:   externalexec.OllamaModelSnapshotVersion,
		ModelName:       "nomic-embed-text:latest",
		Digest:          "sha256:ollama-digest-gen2",
		EmbeddingLength: 1024,
		ObservedAt:      time.Now().UTC(),
	}}); err != nil {
		t.Fatal(err)
	}
	descGen2, err := svc.DescribeMemoryEmbedding(ctx)
	if err != nil || descGen2.Dimension != 1024 {
		t.Fatalf("DescribeMemoryEmbedding(gen2) = (%+v, err=%v), want Dimension=1024", descGen2, err)
	}
}

func TestP23UnverifiedCustomEndpointMemoryEmbeddingRequiresExplicitDimensions(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Model      string   `json:"model"`
			Input      []string `json:"input"`
			Dimensions *int     `json:"dimensions"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		dim := 512
		if req.Dimensions != nil && *req.Dimensions > 0 {
			dim = *req.Dimensions
		}
		data := make([]map[string]any, len(req.Input))
		for i := range data {
			v := make([]float64, dim)
			v[0] = 0.5
			data[i] = map[string]any{"embedding": v, "index": i}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	}))
	defer server.Close()

	f := newManagedCloudScenarioTestFixture(t, "openai", "text-embedding-3-small", server.URL, Config{
		CloudProviders:        map[string]nimillm.ProviderCredentials{},
		AllowLoopbackEndpoint: true,
	})
	catalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	f.service.speechCatalog = catalog
	f.connectorService.SetModelCatalogResolver(catalog)

	// 1. Custom OpenAI endpoint (UNVERIFIED) + text-embedding-3-small WITHOUT defaults.dimensions
	// MUST return CAPABILITY_CATALOG_MISMATCH (must NOT trust official catalog EmbeddingDimension).
	configWithoutDims := &runtimev1.AIConfig{
		Owner: aiconfig.LocalAgentSubsystemOwner(),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: f.connectorID,
				Target:       cloudModelTargetForDescriptor(f.descriptor, capabilitydriver.TextEmbedCapabilityContract),
			}},
		}},
	}
	if err := overwriteAIConfigStoreForTest(f.context, f.service.aiConfigStore, "user-001", configWithoutDims); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.DescribeMemoryEmbedding(f.context); err == nil {
		t.Fatal("UNVERIFIED custom endpoint without defaults.dimensions must not succeed")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_CAPABILITY_CATALOG_MISMATCH {
		t.Fatalf("DescribeMemoryEmbedding reason = %v (ok=%v), want CAPABILITY_CATALOG_MISMATCH (err=%v)", reason, ok, err)
	}

	// 2. Same UNVERIFIED custom endpoint WITH explicit defaults.dimensions=512 succeeds with Dimension=512.
	dims512, err := structpb.NewStruct(map[string]any{"dimensions": 512})
	if err != nil {
		t.Fatal(err)
	}
	configWithDims := &runtimev1.AIConfig{
		Owner: aiconfig.LocalAgentSubsystemOwner(),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
			Defaults:           dims512,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: f.connectorID,
				Target:       cloudModelTargetForDescriptor(f.descriptor, capabilitydriver.TextEmbedCapabilityContract),
			}},
		}},
	}
	if err := overwriteAIConfigStoreForTest(f.context, f.service.aiConfigStore, "user-001", configWithDims); err != nil {
		t.Fatal(err)
	}
	desc, err := f.service.DescribeMemoryEmbedding(f.context)
	if err != nil {
		t.Fatalf("DescribeMemoryEmbedding with explicit defaults.dimensions: %v", err)
	}
	if desc.Dimension != 512 || desc.SpaceID == "" {
		t.Fatalf("DescribeMemoryEmbedding = %+v, want Dimension=512", desc)
	}
	_, captured, err := f.service.CaptureMemoryEmbedding(f.context, []string{"custom memory"}, desc.SpaceID, EmbeddingOwner{
		Kind: "memory", AgentRef: "agent-p23", OperationID: "op-p23", BankRef: "bank-a", LifecycleRef: "life-a",
	}, runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_UNSPECIFIED)
	if err != nil {
		t.Fatalf("CaptureMemoryEmbedding: %v", err)
	}
	t.Cleanup(func() {
		_ = f.service.DiscardMemoryEmbedding(context.WithoutCancel(f.context), captured)
	})
	result, err := f.service.ExecuteMemoryEmbedding(f.context, captured)
	if err != nil || result.Dimension != 512 || len(result.Vectors) != 1 || len(result.Vectors[0]) != 512 {
		t.Fatalf("ExecuteMemoryEmbedding = %+v err=%v, want 512-dim vector", result, err)
	}

	// 3. Official OpenAI default endpoint (VERIFIED) + text-embedding-3-small WITHOUT defaults.dimensions
	// still inherits official catalog Dimension=1536.
	officialConn, err := f.service.connStore.Create(connector.ConnectorRecord{
		ConnectorID: "connector-openai-official-p23",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "user-001",
		Provider:    "openai",
		Label:       "OpenAI Official",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "sk-official-p23")
	if err != nil {
		t.Fatal(err)
	}
	officialCfg := &runtimev1.AIConfig{
		Owner: aiconfig.LocalAgentSubsystemOwner(),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
			CapabilityContract: capabilitydriver.TextEmbedCapabilityContract,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: officialConn.ConnectorID,
				Target:       cloudModelTargetForDescriptor(f.descriptor, capabilitydriver.TextEmbedCapabilityContract),
			}},
		}},
	}
	if err := overwriteAIConfigStoreForTest(f.context, f.service.aiConfigStore, "user-001", officialCfg); err != nil {
		t.Fatal(err)
	}
	verifiedDesc, err := f.service.DescribeMemoryEmbedding(f.context)
	if err != nil || verifiedDesc.Dimension != 1536 {
		t.Fatalf("VERIFIED official endpoint DescribeMemoryEmbedding = %+v err=%v, want Dimension=1536", verifiedDesc, err)
	}
}

type blockingMemoryHost struct {
	*localTextHostStub
	started, canceled, release chan struct{}
}

func (h *blockingMemoryHost) ExecuteEmbed(ctx context.Context, _ *capabilitydriver.EmbedInvocationPlan, _ localexecution.TextProgressFunc) (localexecution.EmbedResult, error) {
	close(h.started)
	<-ctx.Done()
	close(h.canceled)
	<-h.release
	return localexecution.EmbedResult{}, ctx.Err()
}

func TestParentCancellationKeepsClaimedMemoryWorkerInDrain(t *testing.T) {
	parent, cancel := context.WithCancel(scenarioJobUserContext("nimi.runtime.memory", "user-001"))
	defer cancel()
	s, _, base, _, raw, _ := newCapturedLocalMemoryTest(t, parent)
	host := &blockingMemoryHost{base, make(chan struct{}), make(chan struct{}), make(chan struct{})}
	s.SetLocalTextExecutionHost(host)
	release := sync.OnceFunc(func() { close(host.release) })
	defer release()
	executed := make(chan error, 1)
	go func() { _, err := s.ExecuteMemoryEmbedding(context.WithoutCancel(parent), raw); executed <- err }()
	select {
	case <-host.started:
	case <-time.After(3 * time.Second):
		t.Fatal("worker never claimed execution")
	}
	cancel()
	select {
	case <-host.canceled:
	case <-time.After(3 * time.Second):
		t.Fatal("capture cancellation did not reach worker")
	}
	probe, stop := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer stop()
	if err := s.DrainRuntimeJobs(probe); err != context.DeadlineExceeded {
		t.Fatalf("drain lost live worker: %v", err)
	}
	release()
	if err := <-executed; err == nil {
		t.Fatal("canceled execution succeeded")
	}
	drain, stopDrain := context.WithTimeout(t.Context(), 3*time.Second)
	defer stopDrain()
	if err := s.DrainRuntimeJobs(drain); err != nil {
		t.Fatal(err)
	}
}

func TestParentCancellationRacesMemoryEmbeddingClaim(t *testing.T) {
	parent, cancel := context.WithCancel(scenarioJobUserContext("nimi.runtime.memory", "user-001"))
	defer cancel()
	s, _, _, _, raw, _ := newCapturedLocalMemoryTest(t, parent)
	start := make(chan struct{})
	done := make(chan struct{})
	go func() {
		<-start
		_, _ = s.ExecuteMemoryEmbedding(context.WithoutCancel(parent), raw)
		close(done)
	}()
	close(start)
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("concurrent claim did not finish")
	}
	ctx, stop := context.WithTimeout(t.Context(), 3*time.Second)
	defer stop()
	if err := s.DrainRuntimeJobs(ctx); err != nil {
		t.Fatal(err)
	}
	s.scenarioJobs.mu.RLock()
	defer s.scenarioJobs.mu.RUnlock()
	for _, r := range s.scenarioJobs.jobs {
		if r.executionStarted || r.runtimeWorkTracked || !isTerminalScenarioJobStatus(r.job.Status) || r.payload.State != "disposed" {
			t.Fatalf("canceled capture retained work: status=%s payload=%s", r.job.Status, r.payload.State)
		}
	}
}
