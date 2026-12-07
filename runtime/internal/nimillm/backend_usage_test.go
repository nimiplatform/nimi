package nimillm

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestSpeechArtifactBodyDoesNotEstimateUsageFromContentLength(t *testing.T) {
	audio := bytes.Repeat([]byte{0x52, 0x49, 0x46, 0x46}, 4096)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/wav")
		_, _ = w.Write(audio)
	}))
	defer server.Close()
	backend := NewBackend("generic", server.URL, "", time.Second)
	body, usage, err := backend.SynthesizeSpeechArtifactBody(context.Background(), "speech", &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Hello from the provider."}, nil)
	if err != nil || body == nil || usage != nil {
		t.Fatalf("body=%v usage=%v err=%v", body, usage, err)
	}
	defer func() {
		if err := body.Body.Close(); err != nil {
			t.Errorf("close speech body: %v", err)
		}
	}()
	got, err := io.ReadAll(body.Body)
	if err != nil || !bytes.Equal(got, audio) {
		t.Fatalf("audio size=%d err=%v", len(got), err)
	}
}
