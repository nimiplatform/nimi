package ollama

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

type memoryOllamaSnapshotStore struct {
	mu      sync.Mutex
	records map[string]externalexec.OllamaModelSnapshot
}

func newMemoryOllamaSnapshotStore() *memoryOllamaSnapshotStore {
	return &memoryOllamaSnapshotStore{records: make(map[string]externalexec.OllamaModelSnapshot)}
}

func (m *memoryOllamaSnapshotStore) key(executorID, modelName string) string {
	return strings.TrimSpace(executorID) + "|" + externalexec.CanonicalOllamaModelName(modelName)
}

func (m *memoryOllamaSnapshotStore) PutOllamaSnapshot(snapshot externalexec.OllamaModelSnapshot) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.records[m.key(snapshot.ExecutorID, snapshot.ModelName)] = snapshot.Clone()
	return nil
}

func (m *memoryOllamaSnapshotStore) GetOllamaSnapshot(executorID, modelName string) (externalexec.OllamaModelSnapshot, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	snap, ok := m.records[m.key(executorID, modelName)]
	if !ok {
		return externalexec.OllamaModelSnapshot{}, false, nil
	}
	return snap.Clone(), true, nil
}

func (m *memoryOllamaSnapshotStore) DeleteOllamaSnapshotsForExecutor(executorID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	prefix := strings.TrimSpace(executorID) + "|"
	for k := range m.records {
		if strings.HasPrefix(k, prefix) {
			delete(m.records, k)
		}
	}
	return nil
}

func TestOllamaVersionedEmbeddingSnapshot_ZeroNetworkLookupAndDigestRotation(t *testing.T) {
	var (
		httpCalls       atomic.Int32
		currentDigest   atomic.Value
		currentOutDims  atomic.Int32
		returnEmbedDims atomic.Int32
	)
	currentDigest.Store("sha256:gemma-embed-v1")
	currentOutDims.Store(768)
	returnEmbedDims.Store(768)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		httpCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/tags":
			d := currentDigest.Load().(string)
			_, _ = fmt.Fprintf(w, `{
				"models": [
					{"name": "embeddinggemma:latest", "digest": %q},
					{"name": "chat-only:latest", "digest": "sha256:chat-hidden-dim"}
				]
			}`, d)
		case "/api/show":
			var req ollamaShowRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req.Model {
			case "embeddinggemma:latest":
				// D-08: embedding_length_out (768) MUST take precedence over internal embedding_length (512)!
				_, _ = fmt.Fprintf(w, `{
					"capabilities": ["embedding"],
					"model_info": {
						"general.architecture": "gemma3",
						"gemma3.context_length": 2048,
						"gemma3.embedding_length": 512,
						"gemma3.embedding_length_out": %d
					}
				}`, currentOutDims.Load())
			case "chat-only:latest":
				// Chat model hidden embedding_length MUST NOT be exposed as an embedding snapshot dimension.
				_, _ = w.Write([]byte(`{
					"capabilities": ["completion", "tools"],
					"model_info": {
						"general.architecture": "llama",
						"llama.context_length": 8192,
						"llama.embedding_length": 4096
					}
				}`))
			default:
				http.NotFound(w, r)
			}
		case "/api/embed":
			dim := int(returnEmbedDims.Load())
			vec := make([]float64, dim)
			for i := range vec {
				vec[i] = 0.25
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model":      "embeddinggemma:latest",
				"digest":     currentDigest.Load().(string),
				"embeddings": [][]float64{vec},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	snapStore := newMemoryOllamaSnapshotStore()
	adapter := NewAdapterWithOptions(Options{SnapshotStore: snapStore})
	ep := testEndpoint(srv.URL)

	// 1. DiscoverTargets returns discovered metadata WITHOUT writing to SnapshotStore
	// (services/externalexec is the single generation-guarded writer).
	targets, err := adapter.DiscoverTargets(context.Background(), ep, "")
	if err != nil {
		t.Fatalf("DiscoverTargets: %v", err)
	}
	if len(targets) != 2 {
		t.Fatalf("expected 2 targets, got %d", len(targets))
	}
	callsAfterDiscover := httpCalls.Load()
	if callsAfterDiscover == 0 {
		t.Fatalf("expected /api/tags + /api/show calls during DiscoverTargets")
	}
	if _, leaked := adapter.LookupModelSnapshot(ep.ExecutorID, "embeddinggemma"); leaked {
		t.Fatalf("adapter.DiscoverTargets must not write directly into SnapshotStore")
	}

	// Simulate services/externalexec persisting the discovered snapshots as the single writer.
	for _, tgt := range targets {
		if tgt.OllamaModel == nil {
			continue
		}
		snap := externalexec.OllamaModelSnapshot{
			SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
			ExecutorID:          ep.ExecutorID,
			ExecutorGeneration:  ep.Generation,
			ModelName:           tgt.OllamaModel.ModelName,
			Digest:              tgt.OllamaModel.Digest,
			CapabilityContracts: []string{tgt.CapabilityContract},
		}
		if tgt.OllamaModel.ContextLength != nil {
			snap.ContextLength = *tgt.OllamaModel.ContextLength
		}
		if tgt.CapabilityContract == "text.embed" && tgt.OllamaModel.EmbeddingDimensions != nil {
			snap.EmbeddingLength = *tgt.OllamaModel.EmbeddingDimensions
		}
		if err := snapStore.PutOllamaSnapshot(snap); err != nil {
			t.Fatalf("PutOllamaSnapshot: %v", err)
		}
	}

	// 2. Zero-network reads (including bare name without :latest and cold adapter backed by SnapshotStore)
	// MUST make ZERO outbound HTTP calls!
	snap, ok := adapter.LookupModelSnapshot(ep.ExecutorID, "embeddinggemma")
	if !ok {
		t.Fatalf("expected persisted snapshot for embeddinggemma")
	}
	if snap.SchemaVersion != externalexec.OllamaModelSnapshotVersion || snap.Digest != "sha256:gemma-embed-v1" || snap.EmbeddingLength != 768 || snap.ContextLength != 2048 {
		t.Fatalf("unexpected embedding snapshot: %+v", snap)
	}
	if _, ok := adapter.LookupModelSnapshotForDigest(ep.ExecutorID, "embeddinggemma:latest", "sha256:wrong-digest"); ok {
		t.Fatalf("LookupModelSnapshotForDigest must not match wrong digest")
	}
	if matched, ok := adapter.LookupModelSnapshotForDigest(ep.ExecutorID, "embeddinggemma", "sha256:gemma-embed-v1"); !ok || matched.EmbeddingLength != 768 {
		t.Fatalf("LookupModelSnapshotForDigest matched=%+v ok=%v", matched, ok)
	}

	// Chat-only model must NOT record its internal hidden layer width as EmbeddingLength.
	chatSnap, ok := adapter.LookupModelSnapshot(ep.ExecutorID, "chat-only:latest")
	if !ok || chatSnap.EmbeddingLength != 0 || chatSnap.ContextLength != 8192 {
		t.Fatalf("unexpected chat-only snapshot: ok=%v snap=%+v", ok, chatSnap)
	}

	// Cold adapter reading strictly from persisted SnapshotStore makes ZERO HTTP calls.
	coldAdapter := NewAdapterWithOptions(Options{SnapshotStore: snapStore})
	coldSnap, ok := coldAdapter.LookupModelSnapshot(ep.ExecutorID, "embeddinggemma:latest")
	if !ok || coldSnap.Digest != "sha256:gemma-embed-v1" || coldSnap.EmbeddingLength != 768 {
		t.Fatalf("cold snapshot lookup failed: ok=%v snap=%+v", ok, coldSnap)
	}
	if httpCalls.Load() != callsAfterDiscover {
		t.Fatalf("zero-network snapshot reads made %d unexpected outbound calls", httpCalls.Load()-callsAfterDiscover)
	}

	// 3. ExecuteEmbed against matching digest with mismatched actual width MUST fail with REJECTION_LAYER_WIRE_DECODE!
	returnEmbedDims.Store(512)
	_, err = coldAdapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
		ModelName: "embeddinggemma:latest",
		Inputs:    []string{"hello"},
	})
	if err == nil {
		t.Fatalf("expected snapshot width mismatch failure when actual width (512) disagrees with versioned snapshot (768)")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
	}
	if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.embed" {
		t.Fatalf("diag = %+v (ok=%v), want WireDecode + ollama.embed", diag, ok)
	}

	// 4. Digest rotation to v2 with new dimension 1024 succeeds without adapter-side snapshot writes.
	currentDigest.Store("sha256:gemma-embed-v2")
	currentOutDims.Store(1024)
	returnEmbedDims.Store(1024)

	out, err := coldAdapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
		ModelName: "embeddinggemma:latest",
		Inputs:    []string{"hello"},
	})
	if err != nil {
		t.Fatalf("ExecuteEmbed after digest rotation to v2 (1024): %v", err)
	}
	if out.ModelDigest != "sha256:gemma-embed-v2" || out.Dimensions != 1024 {
		t.Fatalf("unexpected v2 outcome: %+v", out)
	}
	// Adapter must NOT mutate SnapshotStore during ExecuteEmbed; single-writer store still holds v1 until services/externalexec updates it.
	if _, ok := coldAdapter.LookupModelSnapshotForDigest(ep.ExecutorID, "embeddinggemma:latest", "sha256:gemma-embed-v2"); ok {
		t.Fatalf("adapter ExecuteEmbed must not write directly into SnapshotStore")
	}
}

func TestOllamaToolCallIDRejectsPriorTurnAndSynthesizedCollisions(t *testing.T) {
	prep := &preparedChatRequest{
		toolsActive:       true,
		turnIndex:         1,
		declaredToolNames: map[string]struct{}{"lookup": {}},
	}

	// Case 1: upstream tool call ID collides with a prior turn's tool call ID in usedIDs.
	nextIdx := 0
	usedPrior := map[string]struct{}{"call_prior_1": {}}
	_, err := decodeWireToolCalls([]ollamaWireToolCall{
		{ID: "call_prior_1", Function: ollamaWireToolCallFunc{Name: "lookup", Arguments: json.RawMessage(`{"q":"a"}`)}},
	}, prep, &nextIdx, usedPrior, map[string]struct{}{})
	if err == nil {
		t.Fatalf("expected error when upstream tool call ID collides with prior turn ID")
	}
	if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.WireDecode {
		t.Fatalf("diag = %+v (ok=%v), want WireDecode", diag, ok)
	}

	// Case 2: first call lacks ID (synthesized as call_1_0), second call returns upstream ID "call_1_0".
	nextIdx = 0
	usedSynth := map[string]struct{}{}
	_, err = decodeWireToolCalls([]ollamaWireToolCall{
		{ID: "", Function: ollamaWireToolCallFunc{Name: "lookup", Arguments: json.RawMessage(`{"q":"a"}`)}},
		{ID: "call_1_0", Function: ollamaWireToolCallFunc{Name: "lookup", Arguments: json.RawMessage(`{"q":"b"}`)}},
	}, prep, &nextIdx, usedSynth, map[string]struct{}{})
	if err == nil {
		t.Fatalf("expected error when upstream tool call ID collides with synthesized ID in same turn")
	}
	if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.WireDecode {
		t.Fatalf("diag = %+v (ok=%v), want WireDecode", diag, ok)
	}
}

func TestExecuteEmbed_RequestedDimensionsWireDecodeValidation(t *testing.T) {
	t.Run("requested dimensions forwarded and Matryoshka truncation preserves native snapshot", func(t *testing.T) {
		var wireBody string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/tags":
				_, _ = w.Write([]byte(`{"models":[{"name":"mrl-embed:latest","digest":"sha256:mrl-v1"}]}`))
			case "/api/show":
				_, _ = w.Write([]byte(`{"capabilities":["embedding"],"model_info":{"bert.embedding_length":768}}`))
			case "/api/embed":
				raw, _ := io.ReadAll(r.Body)
				wireBody = string(raw)
				_, _ = w.Write([]byte(`{"model":"mrl-embed:latest","digest":"sha256:mrl-v1","embeddings":[[0.1,0.2,0.3,0.4],[0.5,0.6,0.7,0.8]]}`))
			}
		}))
		defer srv.Close()

		snapStore := newMemoryOllamaSnapshotStore()
		adapter := NewAdapterWithOptions(Options{SnapshotStore: snapStore})
		ep := testEndpoint(srv.URL)
		_ = snapStore.PutOllamaSnapshot(externalexec.OllamaModelSnapshot{
			SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
			ExecutorID:          ep.ExecutorID,
			ModelName:           "mrl-embed:latest",
			Digest:              "sha256:mrl-v1",
			EmbeddingLength:     768,
			CapabilityContracts: []string{"text.embed"},
		})
		if _, err := adapter.DiscoverTargets(context.Background(), ep, ""); err != nil {
			t.Fatalf("DiscoverTargets: %v", err)
		}

		reqDims := 4
		out, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:  "mrl-embed:latest",
			Inputs:     []string{"a", "b"},
			Dimensions: &reqDims,
		})
		if err != nil {
			t.Fatalf("ExecuteEmbed(dimensions=4): %v", err)
		}
		if !strings.Contains(wireBody, `"dimensions":4`) || !strings.Contains(wireBody, `"truncate":false`) {
			t.Fatalf("unexpected wire payload: %s", wireBody)
		}
		if out.Dimensions != 4 || len(out.Vectors) != 2 {
			t.Fatalf("unexpected outcome: %+v", out)
		}
		// Native snapshot from /api/show MUST remain 768 (not overwritten by truncated 4-dim call!).
		snap, ok := adapter.LookupModelSnapshot(ep.ExecutorID, "mrl-embed:latest")
		if !ok || snap.EmbeddingLength != 768 {
			t.Fatalf("Matryoshka call corrupted native snapshot embedding_length: ok=%v snap=%+v", ok, snap)
		}
	})

	t.Run("mismatch against requested dimensions, empty, ragged, and non-finite fail with REJECTION_LAYER_WIRE_DECODE", func(t *testing.T) {
		req4 := 4
		cases := []struct {
			name    string
			body    string
			reqDims *int
		}{
			{
				name:    "requested_dimensions_ignored_by_server",
				body:    `{"model":"m","digest":"sha256:d1","embeddings":[[0.1,0.2,0.3],[0.4,0.5,0.6]]}`,
				reqDims: &req4,
			},
			{
				name: "empty_embeddings_array",
				body: `{"model":"m","digest":"sha256:d1","embeddings":[]}`,
			},
			{
				name: "empty_vector_row",
				body: `{"model":"m","digest":"sha256:d1","embeddings":[[],[]]}`,
			},
			{
				name: "ragged_batch_width",
				body: `{"model":"m","digest":"sha256:d1","embeddings":[[0.1,0.2,0.3],[0.4,0.5]]}`,
			},
			{
				name: "wire_nan_value",
				body: `{"model":"m","digest":"sha256:d1","embeddings":[[0.1,NaN],[0.3,0.4]]}`,
			},
			{
				name: "wire_inf_overflow",
				body: `{"model":"m","digest":"sha256:d1","embeddings":[[0.1,1e309],[0.3,0.4]]}`,
			},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(tc.body))
				}))
				defer srv.Close()

				adapter := NewAdapter()
				_, err := adapter.ExecuteEmbed(context.Background(), testEndpoint(srv.URL), &externalexec.EmbedCapture{
					ModelName:  "m",
					Inputs:     []string{"first", "second"},
					Dimensions: tc.reqDims,
				})
				if err == nil {
					t.Fatalf("expected WIRE_DECODE error for %s", tc.name)
				}
				if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("%s: reason = %v (ok=%v), want AI_OUTPUT_INVALID", tc.name, reason, ok)
				}
				diag, ok := aidiagnostic.Extract(err)
				if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.embed" {
					t.Fatalf("%s: diag = %+v (ok=%v), want WireDecode + ollama.embed", tc.name, diag, ok)
				}
			})
		}

		// Direct NaN / +Inf / -Inf check on validateEmbeddings also emits REJECTION_LAYER_WIRE_DECODE.
		for _, vec := range [][][]float64{
			{{0.1, math.NaN()}},
			{{math.Inf(1), 0.2}},
			{{0.1, math.Inf(-1)}},
		} {
			_, err := validateEmbeddings(vec, 1, 2)
			if err == nil {
				t.Fatalf("expected error for non-finite vector %v", vec)
			}
			diag, ok := aidiagnostic.Extract(err)
			if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != "ollama.embed" {
				t.Fatalf("non-finite diag = %+v (ok=%v), want WireDecode + ollama.embed", diag, ok)
			}
		}
	})
}
