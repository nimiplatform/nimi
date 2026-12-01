package nimillm

import (
	"context"
	"encoding/json"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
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
