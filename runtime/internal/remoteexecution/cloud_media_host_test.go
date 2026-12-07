package remoteexecution

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

type stubSimulatedSpeechDialect struct {
	id           string
	payload      []byte
	mimeType     string
	sampleRateHz int32
	synthCalls   int
	streamCalls  int
	lastModelID  string
	lastFormat   string
}

func (s *stubSimulatedSpeechDialect) ID() string         { return s.id }
func (s *stubSimulatedSpeechDialect) Capability() string { return aicapabilities.AudioSynthesize }
func (s *stubSimulatedSpeechDialect) Surface(_ *nimillm.DialectQuirks) nimillm.WireSurface {
	return nimillm.WireSurface{SupportedFields: map[string]bool{"text": true}}
}
func (s *stubSimulatedSpeechDialect) CustodyBudget(_ *nimillm.DialectQuirks) mediacustody.CustodyBudget {
	return mediacustody.CustodyBudget{}
}
func (s *stubSimulatedSpeechDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return nimillm.NormalizeDialectHTTPError(s.id, status, body, hdr)
}
func (s *stubSimulatedSpeechDialect) SupportsNativeStream() bool { return false }
func (s *stubSimulatedSpeechDialect) Synthesize(_ context.Context, target nimillm.DialectTarget, req *nimillm.SpeechRequest, _ mediacustody.ResolvedMedia) (*nimillm.SpeechArtifact, error) {
	s.synthCalls++
	s.lastModelID = target.ModelID
	s.lastFormat = req.AudioFormat
	return &nimillm.SpeechArtifact{
		Body:         io.NopCloser(bytes.NewReader(s.payload)),
		MIMEType:     s.mimeType,
		SizeBytes:    int64(len(s.payload)),
		SampleRateHz: s.sampleRateHz,
		Usage:        &runtimev1.UsageStats{InputTokens: 7},
	}, nil
}
func (s *stubSimulatedSpeechDialect) SynthesizeStream(_ context.Context, _ nimillm.DialectTarget, _ *nimillm.SpeechRequest, _ mediacustody.ResolvedMedia, _ nimillm.AudioChunkEmitter) error {
	s.streamCalls++
	return nil
}

func TestStreamSpeechDialectSimulatedInvokesSynthesizeAndChunksCleanly(t *testing.T) {
	// 80 KiB payload -> 3 chunks (32 KiB + 32 KiB + 16 KiB).
	payload := bytes.Repeat([]byte("A"), 80<<10)
	stub := &stubSimulatedSpeechDialect{
		id:           nimillm.DialectAzureSpeechTTS,
		payload:      payload,
		mimeType:     "audio/wav",
		sampleRateHz: 24000,
	}

	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(connector.ConnectorRecord{
		Kind:      runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:   "account-a",
		Provider:  "azure_speech",
		Endpoint:  "https://eastus.tts.speech.microsoft.com",
		Status:    runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "azure-speech-secret")
	if err != nil {
		t.Fatal(err)
	}

	host := NewProviderMediaHost(store, nil, auditlog.New(16, 16), true)
	var chunks [][]byte
	var mimes []string
	var rates []int32
	usage, simulated, err := host.StreamSpeechDialect(
		context.Background(),
		record,
		CloudDialectTarget{
			ProviderID: "azure_speech",
			ModelID:    "azure-day0-neural-2027",
			Dialect:    nimillm.DialectAzureSpeechTTS,
		},
		stub,
		&nimillm.SpeechRequest{Text: "hello simulated stream", AudioFormat: "wav"},
		nil,
		nimillm.AudioChunkEmitterFunc(func(chunk nimillm.SpeechStreamChunk) error {
			chunks = append(chunks, chunk.Bytes)
			mimes = append(mimes, chunk.MIMEType)
			rates = append(rates, chunk.SampleRateHz)
			return nil
		}),
		MediaDispatchAudit{
			AppID:              "app",
			AccountID:          "account-a",
			TraceID:            "trace-sim-speech",
			CapabilityContract: aicapabilities.AudioSynthesize,
			ConnectorID:        record.ConnectorID,
			Provider:           "azure_speech",
			ProviderModelID:    "azure-day0-neural-2027",
			WireDialect:        nimillm.DialectAzureSpeechTTS,
		},
	)
	if err != nil {
		t.Fatalf("StreamSpeechDialect failed: %v", err)
	}
	if !simulated || stub.synthCalls != 1 || stub.streamCalls != 0 {
		t.Fatalf("expected simulated Synthesize call: simulated=%v synth=%d stream=%d", simulated, stub.synthCalls, stub.streamCalls)
	}
	if stub.lastModelID != "azure-day0-neural-2027" || stub.lastFormat != "wav" {
		t.Fatalf("unexpected wire target/format: model=%q format=%q", stub.lastModelID, stub.lastFormat)
	}
	if len(chunks) != 3 || len(chunks[0]) != 32<<10 || len(chunks[1]) != 32<<10 || len(chunks[2]) != 16<<10 {
		t.Fatalf("unexpected chunk sizes: count=%d", len(chunks))
	}
	if !bytes.Equal(bytes.Join(chunks, nil), payload) {
		t.Fatal("reassembled simulated speech stream did not match synthesized bytes")
	}
	for i := range chunks {
		if mimes[i] != "audio/wav" || rates[i] != 24000 {
			t.Fatalf("chunk[%d] metadata mismatch: mime=%q rate=%d", i, mimes[i], rates[i])
		}
	}
	if usage == nil || usage.GetInputTokens() != 7 {
		t.Fatalf("unexpected usage: %+v", usage)
	}
}

func TestRealtimeAllowlistedHostAuthHeaders(t *testing.T) {
	// 1. OpenAI Realtime: Bearer auth + allowlisted protocol headers; strips injected/secret headers.
	cred := connector.ResolvedCredential{
		APIKey: "sk-live-secret",
		Headers: map[string]string{
			"OpenAI-Organization": "org-123",
			"Authorization":       "Bearer ATTACKER_OVERRIDE",
			"Cookie":              "session=evil",
			"X-Evil-Header":       "smuggled",
			"Host":                "attacker.invalid",
		},
	}
	planHdr := http.Header{
		"OpenAI-Beta":   []string{"realtime=v1"},
		"Authorization": []string{"Bearer PLAN_OVERRIDE"},
		"X-Plan-Smug":   []string{"nope"},
	}
	hdr, err := buildAllowlistedRealtimeHeaders(nimillm.DialectOpenAIRealtimeWS, "", cred, planHdr)
	if err != nil {
		t.Fatalf("OpenAI allowlisted headers failed: %v", err)
	}
	if hdr.Get("Authorization") != "Bearer sk-live-secret" {
		t.Fatalf("Authorization = %q, want Bearer sk-live-secret", hdr.Get("Authorization"))
	}
	if hdr.Get("OpenAI-Beta") != "realtime=v1" || hdr.Get("OpenAI-Organization") != "org-123" {
		t.Fatalf("missing allowlisted headers: %+v", hdr)
	}
	for _, forbidden := range []string{"Cookie", "X-Evil-Header", "Host", "X-Plan-Smug"} {
		if hdr.Get(forbidden) != "" {
			t.Fatalf("forbidden header %q leaked into WebSocket handshake: %+v", forbidden, hdr)
		}
	}

	// 2. Gemini Bidi WS: x-goog-api-key automatically selected by dialect even on custom provider!
	gemHdr, err := buildAllowlistedRealtimeHeaders(nimillm.DialectGeminiBidiWS, "", connector.ResolvedCredential{APIKey: "AIza-gem-secret"}, nil)
	if err != nil {
		t.Fatalf("Gemini allowlisted headers failed: %v", err)
	}
	if gemHdr.Get("x-goog-api-key") != "AIza-gem-secret" || gemHdr.Get("Authorization") != "" {
		t.Fatalf("unexpected Gemini auth headers: %+v", gemHdr)
	}

	// 3. Azure api-key header allowed.
	azHdr, err := buildAllowlistedRealtimeHeaders(nimillm.DialectOpenAIRealtimeWS, "api-key", connector.ResolvedCredential{APIKey: "az-secret"}, nil)
	if err != nil || azHdr.Get("api-key") != "az-secret" || azHdr.Get("Authorization") != "" {
		t.Fatalf("unexpected Azure auth headers: hdr=%+v err=%v", azHdr, err)
	}

	// 4. Disallowed custom APIKeyHeader MUST fail closed with AI_PROVIDER_ENDPOINT_FORBIDDEN.
	_, err = buildAllowlistedRealtimeHeaders(nimillm.DialectOpenAIRealtimeWS, "X-Arbitrary-Key", connector.ResolvedCredential{APIKey: "secret"}, nil)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
		t.Fatalf("expected AI_PROVIDER_ENDPOINT_FORBIDDEN for disallowed APIKeyHeader, got %v", err)
	}
}

func makeValidTestWAV(pcmBytes int) []byte {
	const sampleRate = 24000
	const channels = 1
	const bitsPerSample = 16
	byteRate := sampleRate * channels * bitsPerSample / 8
	blockAlign := channels * bitsPerSample / 8
	buf := bytes.NewBuffer(make([]byte, 0, 44+pcmBytes))
	buf.WriteString("RIFF")
	_ = binary.Write(buf, binary.LittleEndian, uint32(36+pcmBytes))
	buf.WriteString("WAVEfmt ")
	_ = binary.Write(buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(buf, binary.LittleEndian, uint16(channels))
	_ = binary.Write(buf, binary.LittleEndian, uint32(sampleRate))
	_ = binary.Write(buf, binary.LittleEndian, uint32(byteRate))
	_ = binary.Write(buf, binary.LittleEndian, uint16(blockAlign))
	_ = binary.Write(buf, binary.LittleEndian, uint16(bitsPerSample))
	buf.WriteString("data")
	_ = binary.Write(buf, binary.LittleEndian, uint32(pcmBytes))
	buf.Write(bytes.Repeat([]byte{0x11, 0x22}, pcmBytes/2))
	return buf.Bytes()
}

func TestProviderMediaHostStreamSpeechSimulatedUsesCanonicalSpeechDialect(t *testing.T) {
	wavPayload := makeValidTestWAV(70 << 10) // > 64 KiB -> 3 chunks (32+32+~6 KiB)
	var capturedPath string
	var capturedBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPath = r.URL.Path
		rawBody, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(rawBody, &capturedBody)
		w.Header().Set("Content-Type", "audio/wav")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(wavPayload)
	}))
	defer server.Close()

	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(connector.ConnectorRecord{
		Kind:      runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:   "account-a",
		Provider:  "openai_compatible",
		Endpoint:  server.URL + "/v1",
		Status:    runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "compat-secret")
	if err != nil {
		t.Fatal(err)
	}

	target := CloudDialectTarget{
		ProviderID: "openai_compatible",
		ModelID:    "day0-custom-tts-2027",
		Dialect:    nimillm.DialectOpenAIAudioSpeech,
		Capability: aicapabilities.AudioSynthesize,
	}
	req := &nimillm.SpeechRequest{
		Text:        "simulated stream via dialect",
		AudioFormat: "wav",
		VoiceRef:    "alloy",
	}

	// Transport is intentionally nil: streaming must invoke SpeechDialect directly.
	host := NewProviderMediaHost(store, nil, auditlog.New(16, 16), true)
	var chunks [][]byte
	resp, err := host.StreamSpeech(
		context.Background(),
		record,
		target,
		req,
		nil,
		func(chunk MediaStreamChunk) error {
			if len(chunk.Bytes) > 0 {
				chunks = append(chunks, chunk.Bytes)
			}
			return nil
		},
		MediaDispatchAudit{
			AppID:              "app",
			AccountID:          "account-a",
			TraceID:            "trace-compat-sim",
			CapabilityContract: aicapabilities.AudioSynthesize,
			ConnectorID:        record.ConnectorID,
			Provider:           "openai_compatible",
			ProviderModelID:    "day0-custom-tts-2027",
			WireDialect:        nimillm.DialectOpenAIAudioSpeech,
		},
	)
	if err != nil {
		t.Fatalf("StreamSpeech simulated failed: %v", err)
	}
	if !resp.Streamed {
		t.Fatal("expected Streamed=true from simulated speech streaming")
	}
	if capturedPath != "/v1/audio/speech" {
		t.Fatalf("unexpected path %q", capturedPath)
	}
	if capturedBody["response_format"] != "wav" {
		t.Fatalf("expected standard OpenAI response_format=wav on wire, got %+v", capturedBody)
	}
	if _, hasLegacy := capturedBody["audio_format"]; hasLegacy {
		t.Fatalf("legacy non-standard audio_format leaked on wire: %+v", capturedBody)
	}
	if len(chunks) < 3 {
		t.Fatalf("expected >=3 streamed chunks, got %d", len(chunks))
	}
	if !bytes.Equal(bytes.Join(chunks, nil), wavPayload) {
		t.Fatal("reassembled WAV bytes did not match upstream payload")
	}
}

func TestCloudDialectRegistryCoversEveryConnectorProviderPolicy(t *testing.T) {
	reg := CloudDialectRegistry()
	for provider, policy := range connector.ProviderDialectPolicies {
		for capability, defDialect := range policy.DefaultByCapability {
			d, err := reg.Resolve(defDialect, capability)
			if err != nil {
				t.Fatalf("provider %q default (%s, %s) missing from CloudDialectRegistry: %v", provider, defDialect, capability, err)
			}
			quirks := connector.DialectQuirksForTarget(provider, defDialect, "")
			if err := d.Surface(quirks).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(quirks)); err != nil {
				t.Fatalf("provider %q default (%s, %s) failed D-05 parity: %v", provider, defDialect, capability, err)
			}
		}
		for capability, selectable := range policy.SelectableByCapability {
			for _, dialectID := range selectable {
				d, err := reg.Resolve(dialectID, capability)
				if err != nil {
					t.Fatalf("provider %q selectable (%s, %s) missing from CloudDialectRegistry: %v", provider, dialectID, capability, err)
				}
				quirks := connector.DialectQuirksForTarget(provider, dialectID, "")
				if err := d.Surface(quirks).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(quirks)); err != nil {
					t.Fatalf("provider %q selectable (%s, %s) failed D-05 parity: %v", provider, dialectID, capability, err)
				}
			}
		}
	}
}
