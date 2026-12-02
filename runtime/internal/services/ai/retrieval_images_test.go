package ai

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func TestOwnedImageRetrieval(t *testing.T) {
	const app, user = "app.retrieval", "user-001"
	png := l1CarrierPNGBytes(t)
	uri := "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
	for _, row := range []struct{ capability, provider, model string }{
		{"text.embed", "cohere", "embed-v5.0-pro"},
		{"text.embed", "gemini", "gemini-embedding-2"},
		{"text.rerank", "dashscope", "qwen3-vl-rerank"},
	} {
		t.Run(row.model, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				var body struct {
					Content struct {
						Parts []struct {
							InlineData struct {
								MIMEType string
								Data     []byte
							}
						}
					}
					Inputs []struct {
						Content []struct {
							Type     string
							ImageURL struct{ URL string } `json:"image_url"`
						} `json:"content"`
					}
					InputType string `json:"input_type"`
					Input     struct {
						Query     string
						Documents []struct{ Image string }
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
					return
				}
				if row.provider == "gemini" {
					if r.URL.Path != "/v1beta/models/gemini-embedding-2:embedContent" || len(body.Content.Parts) != 1 || body.Content.Parts[0].InlineData.MIMEType != "image/png" || string(body.Content.Parts[0].InlineData.Data) != string(png) {
						t.Errorf("invalid native image request: %s", r.URL.Path)
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"embedding": map[string]any{"values": make([]float64, 256)}})
				} else if row.capability == "text.embed" {
					if r.URL.Path != "/v2/embed" || len(body.Inputs) != 2 || len(body.Inputs[0].Content) != 1 || body.Inputs[0].Content[0].ImageURL.URL != uri || body.InputType != "search_query" {
						t.Errorf("invalid native image embed request on %s", r.URL.Path)
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"embeddings": map[string]any{"float": [][]float64{make([]float64, 256), make([]float64, 256)}}})
				} else {
					if r.URL.Path != "/proxy/api/v1/services/rerank/text-rerank/text-rerank" || body.Input.Query != "图表" || len(body.Input.Documents) != 2 || body.Input.Documents[1].Image != uri {
						t.Errorf("invalid native image ranking request on %s", r.URL.Path)
					}
					_, _ = w.Write([]byte(`{"output":{"results":[{"index":1,"relevance_score":0.9},{"index":0,"relevance_score":0.4}]}}`))
				}
			}))
			defer server.Close()
			endpoint := server.URL
			if row.provider == "gemini" {
				endpoint += "/v1beta/openai"
			} else if row.provider == "dashscope" {
				endpoint += "/proxy/api/v1"
			}
			f := newManagedCloudScenarioTestFixture(t, row.provider, row.model, endpoint, Config{AllowLoopbackEndpoint: true})
			ctx := scenarioJobUserContext(app, user)
			intent := publicCloudFeatureIntent(t, f, app, row.capability)
			intent.RequiredFeatures = []string{"input.image"}
			cfg := appAIConfig(app, intent)
			if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, user, cfg); err != nil {
				t.Fatal(err)
			}
			owner := &runtimeartifact.ArtifactOwner{SubjectUserID: user, AppID: app}
			putImageArtifactRecordForTest(t, f.service, "picture", owner, "image/png", png)
			putImageArtifactRecordForTest(t, f.service, "private", &runtimeartifact.ArtifactOwner{SubjectUserID: user, AppID: "another.app"}, "image/png", png)
			ids := []string{"picture", "private"}
			req := &runtimev1.ExecuteScenarioRequest{Head: &runtimev1.ScenarioRequestHead{AppId: app, SubjectUserId: user}, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, Spec: &runtimev1.ScenarioSpec{}}
			if row.capability == "text.embed" {
				width := uint32(256)
				req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED
				req.Spec.Spec = &runtimev1.ScenarioSpec_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{Dimensions: &width, ImageArtifactIds: ids, Purpose: runtimev1.TextEmbedPurpose_TEXT_EMBED_PURPOSE_RETRIEVAL_QUERY}}
			} else {
				req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK
				req.Spec.Spec = &runtimev1.ScenarioSpec_TextRerank{TextRerank: &runtimev1.TextRerankScenarioSpec{Query: "图表", ImageArtifactIds: ids}}
			}
			if _, err := f.service.ExecuteScenario(ctx, req); err == nil || calls != 0 {
				t.Fatal("a foreign image must be rejected before dispatch")
			}
			ids[1] = "picture"
			got, err := f.service.ExecuteScenario(ctx, req)
			if err != nil {
				t.Fatal(err)
			}
			wantCalls := 1
			if row.provider == "gemini" {
				wantCalls = 2
			}
			if calls != wantCalls {
				t.Fatalf("dispatches=%d", calls)
			}
			if row.capability == "text.embed" {
				result := got.GetOutput().GetTextEmbed()
				if len(result.GetVectors()) != 2 || result.GetSpaceId() == "" {
					t.Fatal("missing embeddings or space identity")
				}
			} else {
				res := got.GetOutput().GetTextRerank().GetResults()
				if len(res) != 2 || res[0].Index != 1 {
					t.Fatal("lost candidate positions")
				}
			}

			protectedCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
				AccountID: user, AppID: app, RegisteredAppSubject: "retrieval-principal",
				Operation: accountservice.LocalAppOperationScenarioExecute, AuthorityClass: localappop.AuthorityClassAppAccess,
				OperationCapability: localappop.AppOperationIDScenarioExecute,
			})
			protected := &runtimev1.ExecuteLocalAppScenarioRequest{}
			if spec := req.Spec.GetTextEmbed(); spec != nil {
				protected.Spec = &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{TextEmbed: &runtimev1.LocalAppTextEmbedScenarioSpec{
					ImageArtifactIds: ids, Purpose: spec.Purpose, Dimensions: spec.Dimensions,
				}}
			} else {
				protected.Spec = &runtimev1.ExecuteLocalAppScenarioRequest_TextRerank{TextRerank: req.Spec.GetTextRerank()}
			}
			// Even the same account and App ID cannot reuse an ordinary caller's artifact.
			if _, err := f.service.ExecuteLocalAppScenario(protectedCtx, protected); err == nil || calls != wantCalls {
				t.Fatalf("unregistered image on protected request: %v (%d calls)", err, calls)
			}
			putImageArtifactRecordForTest(t, f.service, "registered", &runtimeartifact.ArtifactOwner{
				SubjectUserID: user, AppID: app, RegisteredAppSubject: "retrieval-principal",
			}, "image/png", png)
			ids[0], ids[1] = "registered", "registered"
			out, err := f.service.ExecuteLocalAppScenario(protectedCtx, protected)
			if err != nil || calls != 2*wantCalls {
				t.Fatalf("protected request: %v (%d calls)", err, calls)
			}
			if row.capability == "text.embed" {
				if len(out.GetTextEmbed().GetVectors()) != 2 || out.GetTextEmbed().GetSpaceId() != got.GetOutput().GetTextEmbed().GetSpaceId() {
					t.Fatal("protected embedding projection differs")
				}
			} else if len(out.GetTextRerank().GetResults()) != 2 || out.GetTextRerank().Results[0].Index != 1 {
				t.Fatal("protected reranking lost candidate positions")
			}
		})
	}
}

func TestRetrievalRequiresConfiguredFeaturesEvenForText(t *testing.T) {
	const app, user = "app.retrieval", "user-001"
	for _, row := range []struct{ contract, provider, model string }{
		{"text.embed", "openai", "text-embedding-3-small"},
		{"text.rerank", "cohere", "rerank-v5.0-pro"},
	} {
		t.Run(row.contract, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++; w.WriteHeader(http.StatusBadRequest) }))
			defer server.Close()
			f := newManagedCloudScenarioTestFixture(t, row.provider, row.model, server.URL, Config{AllowLoopbackEndpoint: true})
			intent := publicCloudFeatureIntent(t, f, app, row.contract)
			intent.RequiredFeatures = []string{"input.image"}
			ctx := scenarioJobUserContext(app, user)
			if err := overwriteAIConfigStoreForTest(ctx, f.service.aiConfigStore, user, appAIConfig(app, intent)); err != nil {
				t.Fatal(err)
			}
			req := &runtimev1.ExecuteScenarioRequest{Head: &runtimev1.ScenarioRequestHead{AppId: app, SubjectUserId: user}, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, Spec: &runtimev1.ScenarioSpec{}}
			if row.contract == "text.embed" {
				req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED
				req.Spec.Spec = &runtimev1.ScenarioSpec_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"text"}}}
			} else {
				req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK
				req.Spec.Spec = &runtimev1.ScenarioSpec_TextRerank{TextRerank: &runtimev1.TextRerankScenarioSpec{Query: "query", Documents: []string{"text"}}}
			}
			_, err := f.service.ExecuteScenario(ctx, req)
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID || calls != 0 {
				t.Fatalf("expected blocked configuration before dispatch, got %v (%d calls)", err, calls)
			}
		})
	}
}
