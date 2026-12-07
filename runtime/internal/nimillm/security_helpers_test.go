package nimillm

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func TestIsContentFilterMessageRequiresSpecificPatterns(t *testing.T) {
	if !IsContentFilterMessage("request blocked by safety policy") {
		t.Fatal("expected specific safety-policy message to match")
	}
	if IsContentFilterMessage("safety review pending") {
		t.Fatal("generic safety wording should not match")
	}
	if IsContentFilterMessage("request blocked in queue") {
		t.Fatal("generic blocked wording should not match")
	}
}

func TestDoJSONOrBinaryRequestRejectsLoopbackWithoutExplicitOptIn(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(make([]byte, maxJSONOrBinaryResponseBytes+1))
	}))
	defer func() { server.Close() }()

	_, err := DoJSONOrBinaryRequest(context.Background(), http.MethodPost, server.URL, "", map[string]any{"ok": true}, nil)
	if err == nil {
		t.Fatal("expected loopback without explicit opt-in to fail")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
		t.Fatalf("unexpected reason: ok=%v reason=%v err=%v", ok, reason, err)
	}
}

func TestApplyProviderRequestHeadersRejectsSensitiveOverrides(t *testing.T) {
	request, err := http.NewRequest(http.MethodPost, "https://example.com", nil)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	applyProviderRequestHeaders(request, map[string]string{
		"Authorization": "Bearer injected",
		"Host":          "evil.example.com",
		"X-Trace-Id":    "trace-1",
	})
	request.Header.Set("Authorization", "Bearer real-key")

	if got := request.Header.Get("Authorization"); got != "Bearer real-key" {
		t.Fatalf("unexpected Authorization header: %q", got)
	}
	if got := request.Header.Get("X-Trace-Id"); got != "trace-1" {
		t.Fatalf("unexpected X-Trace-Id header: %q", got)
	}
	if got := request.Header.Get("Host"); got != "" {
		t.Fatalf("host header should be filtered, got %q", got)
	}
}

func TestDecodeBase64ArtifactPayloadSupportsRawAndURLSafeVariants(t *testing.T) {
	payload := []byte("hello-audio")
	for _, encoded := range []string{
		base64.RawStdEncoding.EncodeToString(payload),
		base64.RawURLEncoding.EncodeToString(payload),
	} {
		decoded, ok := DecodeBase64ArtifactPayload(encoded)
		if !ok || string(decoded) != string(payload) {
			t.Fatalf("expected decode success for %q", encoded)
		}
	}
}

func TestExtractBinaryArtifactBytesAndMIMEDecodesURLSafeBase64(t *testing.T) {
	payload := []byte("artifact")
	decoded, _, _ := ExtractBinaryArtifactBytesAndMIME(context.Background(), map[string]any{
		"audio_base64": base64.RawURLEncoding.EncodeToString(payload),
	})
	if string(decoded) != "artifact" {
		t.Fatalf("decoded artifact mismatch: %q", string(decoded))
	}
}

func TestFetchBinaryArtifactRejectsLoopbackWithoutExplicitOptIn(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(make([]byte, maxDecodedMediaURLBytes+1))
	}))
	defer func() { server.Close() }()

	_, _, err := fetchBinaryArtifact(context.Background(), server.URL)
	if err == nil {
		t.Fatal("expected loopback artifact fetch without explicit opt-in to fail")
	}
}

func TestExtractBinaryArtifactBytesAndMIMEHonorsCanceledContext(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("detached fetch would succeed"))
	}))
	defer func() { server.Close() }()

	ctx, cancel := context.WithCancel(loopbackProviderTestContext(context.Background()))
	cancel()

	artifactBytes, _, _ := ExtractBinaryArtifactBytesAndMIME(ctx, map[string]any{
		"url": server.URL,
	})
	if len(artifactBytes) != 0 {
		t.Fatalf("expected canceled context to prevent artifact fetch, got %q", string(artifactBytes))
	}
}

func TestIsAsyncTaskPendingStatusUsesNormalizedStatus(t *testing.T) {
	if !IsAsyncTaskPendingStatus(ResolveAsyncTaskStatus(map[string]any{"status": " Pending "})) {
		t.Fatal("normalized pending status should match")
	}
	if IsAsyncTaskPendingStatus(" Pending ") {
		t.Fatal("unnormalized status should not be re-normalized here")
	}
	if IsAsyncTaskPendingStatus("") {
		t.Fatal("empty status should not be treated as pending")
	}
}

func TestValueAsPositiveInt32RejectsNegativeValues(t *testing.T) {
	if got := ValueAsPositiveInt32(-5); got != 0 {
		t.Fatalf("negative values should clamp to 0, got %d", got)
	}
	if got := ValueAsInt32("12"); got != 12 {
		t.Fatalf("ValueAsInt32 should parse full int32 values, got %d", got)
	}
	if got := ValueAsInt32(-5); got != -5 {
		t.Fatalf("ValueAsInt32 should preserve negative values in range, got %d", got)
	}
}

func TestExtractSpeechArtifactFromResponseBodyRejectsTextOnlyJSON(t *testing.T) {
	artifactBytes, mimeType := ExtractSpeechArtifactFromResponseBody(context.Background(), &JSONOrBinaryBody{
		Bytes: []byte(`{"text":"not-audio"}`),
		Text:  "not-audio",
		MIME:  "application/json",
	})
	if len(artifactBytes) != 0 {
		t.Fatalf("expected no artifact bytes, got %q", string(artifactBytes))
	}
	if mimeType != "" {
		t.Fatalf("expected empty mime type when response is text only, got %q", mimeType)
	}
}
