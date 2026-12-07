package remoteexecution

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestMistralNativeSpeechStreamUsesFrozenAdapterThroughExecutionHost(t *testing.T) {
	audio, err := os.ReadFile("../nimillm/testdata/tone-24k.mp3")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		if r.URL.Path != "/v1/audio/speech" || r.Header.Get("Authorization") != "Bearer voice-fixture" || payload["voice_id"] != "voice_3142" || payload["voice"] != nil || payload["stream"] != true {
			t.Errorf("host used a generic dialect: %+v", payload)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range [][]byte{audio[:30], audio[30:]} {
			_, _ = fmt.Fprintf(w, "data: {\"type\":\"speech.audio.delta\",\"audio_data\":\"%s\"}\n\n", base64.StdEncoding.EncodeToString(chunk))
		}
		_, _ = fmt.Fprint(w, `data: {"type":"speech.audio.done","usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}`+"\n\n")
	}))
	defer server.Close()
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(connector.ConnectorRecord{Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED, OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-a", Provider: "mistral", Endpoint: server.URL + "/v1", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE}, "voice-fixture")
	if err != nil {
		t.Fatal(err)
	}
	const mistralVoxtralTTS3 = "voxtral-mini-tts-3-0"
	target := CloudDialectTarget{
		ProviderID: "mistral",
		ModelID:    mistralVoxtralTTS3,
		Dialect:    nimillm.DialectMistralTTS,
		Capability: "audio.synthesize",
	}
	req := &nimillm.SpeechRequest{
		Text:        "你好",
		AudioFormat: "mp3",
		VoiceRef:    "voice_3142",
	}
	host := NewProviderMediaHost(store, nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}), auditlog.New(16, 16), true)
	var received []byte
	result, err := host.StreamSpeech(context.Background(), record, target, req, nil, func(chunk MediaStreamChunk) error {
		if chunk.MIMEType != "audio/mpeg" || chunk.SampleRateHz != 24000 {
			t.Error("native audio facts lost")
		}
		received = append(received, chunk.Bytes...)
		return nil
	}, MediaDispatchAudit{AppID: "app", AccountID: "account-a", TraceID: "mistral-stream", CapabilityContract: "audio.synthesize", ImplementationID: "cloud.audio.synthesize.mistral", DriverID: "nimi.runtime.driver.mistral", DriverDialect: nimillm.DialectMistralTTS, ConnectorID: record.ConnectorID, Provider: "mistral", ProviderModelID: mistralVoxtralTTS3, WireDialect: nimillm.DialectMistralTTS})
	if err != nil || !result.Streamed || !bytes.Equal(received, audio) || result.Usage.GetInputTokens() != 1 || result.FinishReason != runtimev1.FinishReason_FINISH_REASON_STOP {
		t.Fatalf("host native stream %+v %v", result, err)
	}
}
