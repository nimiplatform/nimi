package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

func TestOpenRouterProtectedEmbeddingWidthsPurposesAndSpaces(t *testing.T) {
	for _, model := range []string{"cohere/embed-5-fast", "cohere/embed-5-pro", "openai/text-embedding-3-small", "openai/text-embedding-3-large"} {
		t.Run(model, func(t *testing.T) {
			wantDim := 1536
			if model == "cohere/embed-5-fast" || model == "cohere/embed-5-pro" {
				wantDim = 2048
			} else if model == "openai/text-embedding-3-large" {
				wantDim = 3072
			}
			var query, wrong atomic.Bool
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var b struct {
					Model      string   `json:"model"`
					Input      []string `json:"input"`
					Dimensions uint32   `json:"dimensions"`
					InputType  string   `json:"input_type"`
				}
				if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
					t.Error(err)
					return
				}
				if r.URL.Path != "/proxy/openai/v1/embeddings" || r.Header.Get("Authorization") != "Bearer test-key" || b.Model != model || len(b.Input) != 2 {
					t.Error("native target or input changed")
				}
				wantInputType := "search_document"
				if query.Load() {
					wantInputType = "search_query"
				}
				if b.InputType != wantInputType {
					t.Errorf("retrieval purpose lost: got %q want %q", b.InputType, wantInputType)
				}
				width := wantDim
				if b.Dimensions > 0 {
					width = int(b.Dimensions)
				}
				if wrong.Load() {
					width++
				}
				first, second := make([]float64, width), make([]float64, width)
				first[0] = 1
				second[0] = 2
				nativeModel := model
				if model == "cohere/embed-5-fast" {
					nativeModel = "embed-v5.0-fast"
				} else if model == "cohere/embed-5-pro" {
					nativeModel = "embed-v5.0-pro"
				}
				if err := json.NewEncoder(w).Encode(map[string]any{"model": nativeModel, "data": []any{map[string]any{"index": 1, "embedding": second}, map[string]any{"index": 0, "embedding": first}}, "usage": map[string]any{"prompt_tokens": 8, "total_tokens": 8}}); err != nil {
					t.Error(err)
					return
				}
			}))
			defer server.Close()
			f := newManagedCloudScenarioTestFixture(t, "openrouter", model, server.URL+"/proxy/openai/v1", Config{AllowLoopbackEndpoint: true})
			config := appAIConfig("app.embed", &runtimev1.AIConfigCapabilityIntent{CapabilityContract: "text.embed", Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: cloudModelTargetForDescriptor(f.descriptor, "text.embed")}}})
			if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", config); err != nil {
				t.Fatal(err)
			}
			ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: "app.embed", RegisteredAppSubject: "embed-subject", Operation: accountservice.LocalAppOperationScenarioExecute, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDScenarioExecute})
			spec := &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"local models", "cloud services"}, Purpose: runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_DOCUMENT}
			request := &runtimev1.ExecuteLocalAppScenarioRequest{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{TextEmbed: spec}}
			r, err := f.service.ExecuteLocalAppScenario(ctx, request)
			if err != nil {
				t.Fatal(err)
			}
			out := r.GetTextEmbed()
			if len(out.GetVectors()) != 2 || len(out.Vectors[0].Values) != wantDim || out.Vectors[0].Values[0] != 1 || out.Vectors[1].Values[0] != 2 || out.GetUsage().GetInputTokens() != 8 {
				t.Fatal(out)
			}
			space := out.GetSpaceId()
			query.Store(true)
			spec.Purpose = runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY
			r, err = f.service.ExecuteLocalAppScenario(ctx, request)
			if err != nil || r.GetTextEmbed().GetSpaceId() != space {
				t.Fatal("query and document space mismatch", err)
			}
			spec.Dimensions = proto.Uint32(256)
			r, err = f.service.ExecuteLocalAppScenario(ctx, request)
			if err != nil || len(r.GetTextEmbed().GetVectors()[0].GetValues()) != 256 || r.GetTextEmbed().GetSpaceId() == space {
				t.Fatal("width capture", err)
			}
			wrong.Store(true)
			if _, err = f.service.ExecuteLocalAppScenario(ctx, request); err == nil {
				t.Fatal("wrong native width succeeded")
			}
		})
	}
}
