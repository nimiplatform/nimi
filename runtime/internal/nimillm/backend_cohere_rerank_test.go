package nimillm

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func TestCohereRerankPreservesCandidateIdentity(t *testing.T) {
	spec := &runtimev1.TextRerankScenarioSpec{Query: "会议在哪里？", Documents: []string{"相同的内容", "相同的内容", "另一个地点"}}
	for _, tc := range []struct {
		name, body string
		valid      bool
	}{
		{"complete", `{"results":[{"index":2,"relevance_score":0.9},{"index":0,"relevance_score":0.4},{"index":1,"relevance_score":0.4}]}`, true},
		{"missing", `{"results":[]}`, false},
		{"duplicate", `{"results":[{"index":0,"relevance_score":1},{"index":0,"relevance_score":0},{"index":2,"relevance_score":0}]}`, false},
		{"invalid-index", `{"results":[{"index":3,"relevance_score":1},{"index":1,"relevance_score":0},{"index":2,"relevance_score":0}]}`, false},
		{"unsorted", `{"results":[{"index":0,"relevance_score":0},{"index":1,"relevance_score":1},{"index":2,"relevance_score":0}]}`, false},
		{"missing-fields", `{"results":[{},{"index":1,"relevance_score":0},{"index":2,"relevance_score":0}]}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Query, Model string
					Documents    []string
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				if r.Method != "POST" || r.URL.Path != "/v2/rerank" || body.Model != "rerank-v5.0-pro" || body.Query != spec.Query || !reflect.DeepEqual(body.Documents, spec.Documents) {
					t.Error("incorrect request mapping")
				}
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			backend := NewBackend("cloud-cohere", server.URL+"/compatibility/v1", "example", time.Second)
			out, err := backend.RerankCohereV2(loopbackProviderTestContext(context.Background()), "rerank-v5.0-pro", spec)
			if !tc.valid {
				if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("expected invalid output, got %v", err)
				}
				return
			}
			if err != nil || out.GetResults()[0].GetIndex() != 2 || out.Results[0].RelevanceScore != 0.9 {
				t.Fatalf("result=%v error=%v", out, err)
			}
		})
	}
}

func TestCloudProviderRerankWithTargetAdmitsCatalogModelsAndEnforcesModality(t *testing.T) {
	provider := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})

	t.Run("cohere catalog model text rerank", func(t *testing.T) {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			var body struct {
				Model     string   `json:"model"`
				Query     string   `json:"query"`
				Documents []string `json:"documents"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			if r.Method != http.MethodPost || r.URL.Path != "/v2/rerank" || body.Model != "rerank-v4.0-fast" || body.Query != "capital" || len(body.Documents) != 2 {
				t.Errorf("unexpected Cohere request: path=%s body=%+v", r.URL.Path, body)
			}
			_, _ = io.WriteString(w, `{"results":[{"index":1,"relevance_score":0.95},{"index":0,"relevance_score":0.2}]}`)
		}))
		defer server.Close()
		target := &RemoteTarget{
			ProviderType:    "cohere",
			ProviderModelID: "rerank-v4.0-fast",
			Endpoint:        server.URL + "/compatibility/v1",
			APIKey:          "test-key",
			AllowLoopback:   true,
		}
		out, err := provider.RerankWithTarget(context.Background(), &runtimev1.TextRerankScenarioSpec{
			Query:     "capital",
			Documents: []string{"osaka", "tokyo"},
		}, target)
		if err != nil || calls.Load() != 1 || len(out.GetResults()) != 2 || out.GetResults()[0].GetIndex() != 1 {
			t.Fatalf("cohere rerank: calls=%d out=%v err=%v", calls.Load(), out, err)
		}
	})

	t.Run("cohere rejects image artifacts before dispatch", func(t *testing.T) {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer server.Close()
		target := &RemoteTarget{
			ProviderType:    "cohere",
			ProviderModelID: "rerank-v5.0-pro",
			Endpoint:        server.URL + "/compatibility/v1",
			APIKey:          "test-key",
			AllowLoopback:   true,
		}
		_, err := provider.RerankWithTarget(context.Background(), &runtimev1.TextRerankScenarioSpec{
			Query:            "diagram",
			ImageArtifactIds: []string{"img-1"},
		}, target)
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID || calls.Load() != 0 {
			t.Fatalf("expected AI_CONFIG_INVALID without dispatch, got err=%v calls=%d", err, calls.Load())
		}
	})

	t.Run("dashscope catalog text model rerank", func(t *testing.T) {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			var body struct {
				Model string `json:"model"`
				Input struct {
					Query     string   `json:"query"`
					Documents []string `json:"documents"`
				} `json:"input"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			if r.Method != http.MethodPost || r.URL.Path != "/api/v1/services/rerank/text-rerank/text-rerank" || body.Model != "gte-rerank-v2" || body.Input.Query != "weather" || len(body.Input.Documents) != 2 {
				t.Errorf("unexpected DashScope text request: path=%s body=%+v", r.URL.Path, body)
			}
			_, _ = io.WriteString(w, `{"output":{"results":[{"index":0,"relevance_score":0.88},{"index":1,"relevance_score":0.12}]}}`)
		}))
		defer server.Close()
		target := &RemoteTarget{
			ProviderType:    "dashscope",
			ProviderModelID: "gte-rerank-v2",
			Endpoint:        server.URL + "/compatible-mode/v1",
			APIKey:          "test-key",
			AllowLoopback:   true,
		}
		out, err := provider.RerankWithTarget(context.Background(), &runtimev1.TextRerankScenarioSpec{
			Query:     "weather",
			Documents: []string{"sunny", "database"},
		}, target)
		if err != nil || calls.Load() != 1 || len(out.GetResults()) != 2 || out.GetResults()[0].GetIndex() != 0 {
			t.Fatalf("dashscope text rerank: calls=%d out=%v err=%v", calls.Load(), out, err)
		}
	})

	t.Run("dashscope catalog multimodal image rerank", func(t *testing.T) {
		ref := CapturedMediaReference{ArtifactID: "img-a", MIMEType: "image/png", Bytes: []byte("png-bytes")}
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			var body struct {
				Model string `json:"model"`
				Input struct {
					Query     string `json:"query"`
					Documents []struct {
						Image string `json:"image"`
					} `json:"documents"`
				} `json:"input"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			if r.Method != http.MethodPost || r.URL.Path != "/api/v1/services/rerank/text-rerank/text-rerank" || body.Model != "qwen3-vl-rerank-pro" || len(body.Input.Documents) != 1 || body.Input.Documents[0].Image != ref.DataURL() {
				t.Errorf("unexpected DashScope image request: path=%s body=%+v", r.URL.Path, body)
			}
			_, _ = io.WriteString(w, `{"output":{"results":[{"index":0,"relevance_score":0.91}]}}`)
		}))
		defer server.Close()
		target := &RemoteTarget{
			ProviderType:    "dashscope",
			ProviderModelID: "qwen3-vl-rerank-pro",
			Endpoint:        server.URL + "/compatible-mode/v1",
			APIKey:          "test-key",
			AllowLoopback:   true,
		}
		ctx := WithOrderedImageReferences(context.Background(), []CapturedMediaReference{ref})
		out, err := provider.RerankWithTarget(ctx, &runtimev1.TextRerankScenarioSpec{
			Query:            "chart",
			ImageArtifactIds: []string{"img-a"},
		}, target)
		if err != nil || calls.Load() != 1 || len(out.GetResults()) != 1 || out.GetResults()[0].GetIndex() != 0 {
			t.Fatalf("dashscope image rerank: calls=%d out=%v err=%v", calls.Load(), out, err)
		}
	})

	t.Run("rejects invalid targets before dispatch", func(t *testing.T) {
		spec := &runtimev1.TextRerankScenarioSpec{Query: "q", Documents: []string{"d"}}
		for name, target := range map[string]*RemoteTarget{
			"nil":              nil,
			"empty model":      {ProviderType: "cohere", ProviderModelID: "", Endpoint: "http://127.0.0.1:1", APIKey: "k", AllowLoopback: true},
			"whitespace model": {ProviderType: "dashscope", ProviderModelID: " gte-rerank-v2 ", Endpoint: "http://127.0.0.1:1", APIKey: "k", AllowLoopback: true},
			"unknown provider": {ProviderType: "openai", ProviderModelID: "rerank-1", Endpoint: "http://127.0.0.1:1", APIKey: "k", AllowLoopback: true},
		} {
			if _, err := provider.RerankWithTarget(context.Background(), spec, target); err == nil {
				t.Fatalf("%s unexpectedly admitted", name)
			} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
				t.Fatalf("%s: got err=%v, want AI_CONFIG_INVALID", name, err)
			}
		}
	})
}
