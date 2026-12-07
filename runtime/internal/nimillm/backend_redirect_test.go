package nimillm

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

func TestCapturedTextControlDoesNotFollowRedirects(t *testing.T) {
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		for _, destination := range []string{"same-origin", "other-port", "forbidden"} {
			t.Run(http.StatusText(status)+"/"+destination, func(t *testing.T) {
				var initialCalls, targetCalls atomic.Int32
				target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { targetCalls.Add(1); w.WriteHeader(400) }))
				defer target.Close()
				location := target.URL + "/redirected"
				if destination == "forbidden" {
					location = "http://169.254.169.254/redirected"
				}
				initial := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					initialCalls.Add(1)
					if r.URL.Path != "/v1/chat/completions" {
						w.WriteHeader(400)
						return
					}
					w.Header().Set("Location", location)
					w.WriteHeader(status)
				}))
				defer initial.Close()
				if destination == "same-origin" {
					location = initial.URL + "/redirected"
				}
				provider := NewCloudProvider(CloudConfig{HTTPTimeout: time.Second, AllowLoopbackEndpoint: true})
				ctx := WithOutboundTransportProvider(context.Background(), provider)
				_, err := NewOpenAIChatCompletionsDialect().GenerateSync(ctx, DialectTarget{
					Provider:      "openai",
					ModelID:       "captured-model",
					Endpoint:      initial.URL,
					APIKey:        "fixture",
					AllowLoopback: true,
					Quirks:        &DialectQuirks{Flags: map[string]bool{QuirkFlagNoRedirects: true}},
				}, &TextRequest{
					Messages: []TextMessage{{
						Role:  TextMessageRoleUser,
						Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "fixture request"}},
					}},
				}, nil)
				if err == nil || initialCalls.Load() != 1 || targetCalls.Load() != 0 {
					t.Fatalf("control redirect followed: initial=%d target=%d err=%v", initialCalls.Load(), targetCalls.Load(), err)
				}
			})
		}
	}
}

func TestCloudDialectNoRedirectsBlocksControlRedirects(t *testing.T) {
	d := NewOpenAIResponsesDialect()
	for _, status := range []int{http.StatusFound, http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		for _, destination := range []string{"same-origin", "other-port", "forbidden"} {
			t.Run(http.StatusText(status)+"/"+destination, func(t *testing.T) {
				var initialCalls, targetCalls atomic.Int32
				target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					targetCalls.Add(1)
					w.WriteHeader(http.StatusBadRequest)
				}))
				defer target.Close()
				location := target.URL + "/redirected"
				if destination == "forbidden" {
					location = "http://169.254.169.254/redirected"
				}
				initial := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					initialCalls.Add(1)
					w.Header().Set("Location", location)
					w.WriteHeader(status)
				}))
				defer initial.Close()
				if destination == "same-origin" {
					location = initial.URL + "/redirected"
				}
				_, err := d.GenerateSync(context.Background(), DialectTarget{
					Provider:      "openai",
					ModelID:       "captured-model",
					Endpoint:      initial.URL,
					APIKey:        "fixture",
					AllowLoopback: true,
					Quirks:        &DialectQuirks{Flags: map[string]bool{QuirkFlagNoRedirects: true}},
				}, &TextRequest{
					Messages: []TextMessage{{
						Role:  TextMessageRoleUser,
						Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hello"}},
					}},
				}, nil)
				diagErr, ok := aidiagnostic.FromError(err)
				if !ok || diagErr.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN || initialCalls.Load() != 1 || targetCalls.Load() != 0 {
					t.Fatalf("dialect control redirect not blocked: initial=%d target=%d err=%v", initialCalls.Load(), targetCalls.Load(), err)
				}
			})
		}
	}
}
