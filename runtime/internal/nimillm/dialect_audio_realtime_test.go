package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

// ---------------------------------------------------------------------------
// Test fixture helpers (real container-valid MP3, WAV, FLAC, AAC, Ogg Opus/Vorbis, PCM)
// ---------------------------------------------------------------------------

type cloudAudioMemMedia struct {
	byRole map[mediacustody.Role][]mediacustody.CapturedInput
	bytes  map[string][]byte
}

func newCloudAudioMemMedia(items ...struct {
	input mediacustody.CapturedInput
	raw   []byte
}) *cloudAudioMemMedia {
	m := &cloudAudioMemMedia{
		byRole: make(map[mediacustody.Role][]mediacustody.CapturedInput),
		bytes:  make(map[string][]byte),
	}
	for _, it := range items {
		m.byRole[it.input.Role] = append(m.byRole[it.input.Role], it.input)
		if it.input.ArtifactID != "" {
			m.bytes[it.input.ArtifactID] = it.raw
		}
	}
	return m
}

func (m *cloudAudioMemMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	if m == nil {
		return nil
	}
	return m.byRole[role]
}

func (m *cloudAudioMemMedia) Open(_ context.Context, input mediacustody.CapturedInput) (io.ReadCloser, error) {
	raw, ok := m.bytes[input.ArtifactID]
	if !ok {
		return nil, mediacustody.ErrArtifactNotFound
	}
	return io.NopCloser(bytes.NewReader(raw)), nil
}

func (m *cloudAudioMemMedia) Bytes(_ context.Context, input mediacustody.CapturedInput) ([]byte, error) {
	raw, ok := m.bytes[input.ArtifactID]
	if !ok {
		return nil, mediacustody.ErrArtifactNotFound
	}
	return append([]byte(nil), raw...), nil
}

func (m *cloudAudioMemMedia) BorrowFile(_ context.Context, _ mediacustody.CapturedInput) (string, func(), error) {
	return "", func() {}, mediacustody.ErrArtifactNotFound
}

func (m *cloudAudioMemMedia) Close() error { return nil }

func cloudSingleAudioMedia(role mediacustody.Role, mimeType string, raw []byte) mediacustody.ResolvedMedia {
	return newCloudAudioMemMedia(struct {
		input mediacustody.CapturedInput
		raw   []byte
	}{
		input: mediacustody.CapturedInput{
			Role:       role,
			MediaKind:  mediacustody.MediaKindAudio,
			Ordinal:    0,
			SourceKind: mediacustody.SourceKindArtifact,
			ArtifactID: "art-audio-1",
			MIMEType:   mimeType,
			SizeBytes:  int64(len(raw)),
		},
		raw: raw,
	})
}

func cloudSingleVideoMedia(role mediacustody.Role, raw []byte) mediacustody.ResolvedMedia {
	return newCloudAudioMemMedia(struct {
		input mediacustody.CapturedInput
		raw   []byte
	}{
		input: mediacustody.CapturedInput{
			Role:       role,
			MediaKind:  mediacustody.MediaKindVideo,
			Ordinal:    0,
			SourceKind: mediacustody.SourceKindArtifact,
			ArtifactID: "art-video-1",
			MIMEType:   "video/mp4",
			SizeBytes:  int64(len(raw)),
		},
		raw: raw,
	})
}

func cloudTestMP3(t *testing.T) []byte {
	t.Helper()
	raw, err := os.ReadFile("testdata/tone-24k.mp3")
	if err != nil {
		t.Fatalf("read testdata/tone-24k.mp3: %v", err)
	}
	return raw
}

func cloudOggPage(serial, seq uint32, flags byte, granule uint64, packet []byte) []byte {
	var page bytes.Buffer
	page.WriteString("OggS")
	page.WriteByte(0)
	page.WriteByte(flags)
	_ = binary.Write(&page, binary.LittleEndian, granule)
	_ = binary.Write(&page, binary.LittleEndian, serial)
	_ = binary.Write(&page, binary.LittleEndian, seq)
	_ = binary.Write(&page, binary.LittleEndian, uint32(0)) // CRC placeholder
	page.WriteByte(1)                                       // 1 segment
	page.WriteByte(byte(len(packet)))
	page.Write(packet)

	out := page.Bytes()
	var crc uint32
	for _, value := range out {
		crc ^= uint32(value) << 24
		for range 8 {
			if crc&0x80000000 != 0 {
				crc = (crc << 1) ^ 0x04c11db7
			} else {
				crc <<= 1
			}
		}
	}
	binary.LittleEndian.PutUint32(out[22:26], crc)
	return out
}

func cloudTestOggOpus() []byte {
	head := make([]byte, 19)
	copy(head[:8], "OpusHead")
	head[8] = 1                                       // version
	head[9] = 1                                       // mono
	binary.LittleEndian.PutUint16(head[10:12], 312)   // pre-skip
	binary.LittleEndian.PutUint32(head[12:16], 48000) // input rate
	tags := append([]byte("OpusTags"), make([]byte, 8)...)
	audioPkt := []byte{0xFC, 0xFF, 0xFE, 0x01, 0x02, 0x03}

	var out []byte
	out = append(out, cloudOggPage(42, 0, 2, 0, head)...)
	out = append(out, cloudOggPage(42, 1, 0, 0, tags)...)
	out = append(out, cloudOggPage(42, 2, 4, 48000+312, audioPkt)...)
	return out
}

func cloudTestOggVorbis(rate uint32) []byte {
	head := make([]byte, 30)
	head[0] = 1
	copy(head[1:7], "vorbis")
	binary.LittleEndian.PutUint32(head[7:11], 0)
	head[11] = 1
	binary.LittleEndian.PutUint32(head[12:16], rate)
	head[29] = 1
	comment := append([]byte{3}, []byte("vorbis\x00\x00\x00\x00")...)
	setup := append([]byte{5}, []byte("vorbis\x01")...)
	data := []byte{0x00, 0x01, 0x02, 0x03}

	var out []byte
	out = append(out, cloudOggPage(77, 0, 2, 0, head)...)
	out = append(out, cloudOggPage(77, 1, 0, 0, comment)...)
	out = append(out, cloudOggPage(77, 2, 0, 0, setup)...)
	out = append(out, cloudOggPage(77, 3, 4, uint64(rate/2), data)...)
	return out
}

func cloudTestWAV(rate uint32) []byte {
	numSamples := int(rate / 10) // 100ms mono PCM16
	dataSize := uint32(numSamples * 2)
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")
	buf.WriteString("fmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, rate)
	_ = binary.Write(&buf, binary.LittleEndian, rate*2)
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, dataSize)
	buf.Write(make([]byte, dataSize))
	return buf.Bytes()
}

func cloudTestMP4() []byte {
	b := make([]byte, 32)
	binary.BigEndian.PutUint32(b[0:4], 16)
	copy(b[4:8], "ftyp")
	copy(b[8:12], "isom")
	return b
}

func cloudFloat32Ptr(v float32) *float32 { return &v }
func cloudInt32Ptr(v int32) *int32       { return &v }
func cloudInt64Ptr(v int64) *int64       { return &v }

func all38AudioRealtimeDialects() []BaseDialect {
	return []BaseDialect{
		// 13 TTS
		NewOpenAIAudioSpeechDialect(),
		NewOpenAIChatAudioDialect(),
		NewAzureSpeechTTSDialect(),
		NewAWSPollyTTSDialect(),
		NewGoogleCloudTTSDialect(),
		NewGeminiTTSDialect(),
		NewDashScopeTTSDialect(),
		NewDashScopeTTSWSDialect(),
		NewElevenLabsTTSDialect(),
		NewFishAudioTTSDialect(),
		NewMiniMaxTTSDialect(),
		NewOpenSpeechTTSDialect(),
		NewMistralTTSDialect(),
		NewXAITTSDialect(),
		// 6 STT
		NewOpenAIAudioTranscriptionsDialect(),
		NewOpenAIChatTranscribeDialect(),
		NewGeminiTranscribeDialect(),
		NewDashScopeASRDialect(),
		NewDashScopeASRWSDialect(),
		NewOpenSpeechASRDialect(),
		NewXAITranscribeDialect(),
		// 7 Voice
		NewDashScopeVoiceDialect(),
		NewElevenLabsVoiceDialect(),
		NewFishAudioVoiceDialect(),
		NewMistralVoiceDialect(),
		NewGeminiVoiceDialect(),
		NewStepFunVoiceDialect(),
		NewMiMoVoiceDialect(),
		// 9 Music + 1 SFX
		NewOpenAIMusicCompatDialect(),
		NewGeminiLyriaDialect(),
		NewElevenLabsMusicDialect(),
		NewMiniMaxMusicDialect(),
		NewStabilityAudioDialect(),
		NewStabilityAudioAsyncDialect(),
		NewLoudlyMusicDialect(),
		NewMubertMusicDialect(),
		NewSoundverseMusicDialect(),
		NewElevenLabsSoundEffectsDialect(),
		// 4 Realtime
		NewOpenAIRealtimeWSDialect(),
		NewDashScopeRealtime38WSDialect(),
		NewOpenAILiveWSDialect(),
		NewGeminiBidiWSDialect(),
	}
}

// ---------------------------------------------------------------------------
// 1. Registry + D-05 Surface/CustodyBudget Parity across all 41 registrations
// ---------------------------------------------------------------------------

func TestCloudAudioRealtimeRegistryAndSurfaceParity(t *testing.T) {
	dialects := all38AudioRealtimeDialects()
	if len(dialects) != 42 {
		t.Fatalf("expected 42 dialects, got %d", len(dialects))
	}

	reg := NewDialectRegistry()
	httpsQuirk := &DialectQuirks{Flags: map[string]bool{QuirkFlagAllowRemoteHTTPS: true}}

	for _, d := range dialects {
		if err := reg.Register(d); err != nil {
			t.Fatalf("Register(%s, %s) failed: %v", d.ID(), d.Capability(), err)
		}
		if err := d.Surface(nil).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(nil)); err != nil {
			t.Fatalf("dialect %s nil-quirks parity failed: %v", d.ID(), err)
		}
		if err := d.Surface(httpsQuirk).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(httpsQuirk)); err != nil {
			t.Fatalf("dialect %s https-quirks parity failed: %v", d.ID(), err)
		}
		normErr := d.NormalizeError(http.StatusTooManyRequests, []byte(`{"error":{"message":"rate limit exceeded","code":"rate_limit"}}`), http.Header{"Content-Type": []string{"application/json"}})
		if normErr == nil || normErr.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine || !normErr.Diagnostic.Retryable {
			t.Fatalf("dialect %s NormalizeError(429) unexpected: %+v", d.ID(), normErr)
		}
	}

	if got := len(reg.ListIDsByCapability(aicapabilities.AudioSynthesize)); got != 14 {
		t.Fatalf("expected 14 TTS dialects, got %d", got)
	}
	if got := len(reg.ListIDsByCapability(aicapabilities.AudioTranscribe)); got != 7 {
		t.Fatalf("expected 7 STT dialects, got %d", got)
	}
	if got := len(reg.ListIDsByCapability(aicapabilities.VoiceCreate)); got != 7 {
		t.Fatalf("expected 7 Voice dialects, got %d", got)
	}
	if got := len(reg.ListIDsByCapability(aicapabilities.MusicGenerate)); got != 9 {
		t.Fatalf("expected 9 Music dialects, got %d", got)
	}
	if got := len(reg.ListIDsByCapability(aicapabilities.SoundEffectGenerate)); got != 1 {
		t.Fatalf("expected 1 SFX dialect, got %d", got)
	}
	if got := len(reg.ListIDsByCapability(aicapabilities.RealtimeInteract)); got != 4 {
		t.Fatalf("expected 4 Realtime dialects, got %d", got)
	}

	// Verify typed family resolution: stability.audio is sync-only, stability.audio_async is async-only.
	if _, err := reg.ResolveMusic(DialectStabilityAudio); err != nil {
		t.Fatalf("ResolveMusic(%s): %v", DialectStabilityAudio, err)
	}
	if _, err := reg.ResolveAsyncMusic(DialectStabilityAudio); err == nil {
		t.Fatalf("ResolveAsyncMusic(%s) unexpectedly succeeded", DialectStabilityAudio)
	}
	if _, err := reg.ResolveAsyncMusic(DialectStabilityAudioAsync); err != nil {
		t.Fatalf("ResolveAsyncMusic(%s): %v", DialectStabilityAudioAsync, err)
	}
	if _, err := reg.ResolveMusic(DialectStabilityAudioAsync); err == nil {
		t.Fatalf("ResolveMusic(%s) unexpectedly succeeded", DialectStabilityAudioAsync)
	}
	// Verify dual sync+async Music dialects.
	for _, id := range []string{DialectMubertMusic, DialectSoundverseMusic} {
		if _, err := reg.ResolveMusic(id); err != nil {
			t.Fatalf("ResolveMusic(%s): %v", id, err)
		}
		if _, err := reg.ResolveAsyncMusic(id); err != nil {
			t.Fatalf("ResolveAsyncMusic(%s): %v", id, err)
		}
	}
}

// ---------------------------------------------------------------------------
// 2. OpenAI Audio Speech: 6 formats, instructions/speed, L2 rejections, stream
// ---------------------------------------------------------------------------

func TestOpenAIAudioSpeechDialectFormatsAndL2Rejections(t *testing.T) {
	ctx := cloudLoopbackCtx()
	dialect := NewOpenAIAudioSpeechDialect()
	if !dialect.SupportsNativeStream() {
		t.Fatal("openai.audio_speech must report SupportsNativeStream() == true")
	}

	fixtures := map[string]struct {
		bytes []byte
		mime  string
	}{
		"mp3":  {cloudTestMP3(t), "audio/mpeg"},
		"opus": {cloudTestOggOpus(), "audio/ogg"},
		"aac":  {buildValidTestAACADTS(6, 1, 3), "audio/aac"},
		"flac": {buildValidTestFLAC(24000, 1, 12000), "audio/flac"},
		"wav":  {cloudTestWAV(24000), "audio/wav"},
		"pcm":  {make([]byte, 4800), "audio/pcm"},
	}

	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/audio/speech" {
			http.NotFound(w, r)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		format, _ := body["response_format"].(string)
		fx, ok := fixtures[format]
		if !ok {
			http.Error(w, "unknown format", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", fx.mime)
		w.Header().Set("x-request-id", "req-"+format)
		_, _ = w.Write(fx.bytes)
	}))
	defer srv.Close()

	target := DialectTarget{
		Provider:      "openai",
		ModelID:       "gpt-4o-mini-tts-day0-future",
		Endpoint:      srv.URL,
		APIKey:        "sk-test",
		AllowLoopback: true,
	}

	// Verify all 6 formats succeed with real container validation.
	for format, fx := range fixtures {
		t.Run("format_"+format, func(t *testing.T) {
			art, err := dialect.Synthesize(ctx, target, &SpeechRequest{
				Text:         "Hello Nimi",
				VoiceRef:     "coral",
				AudioFormat:  format,
				Speed:        cloudFloat32Ptr(1.25),
				Instructions: "Speak warmly",
			}, nil)
			if err != nil {
				t.Fatalf("Synthesize(%s): %v", format, err)
			}
			defer func() { _ = art.Close() }()
			if art.MIMEType != fx.mime || !bytes.Equal(art.Bytes, fx.bytes) || art.TraceID != "req-"+format {
				t.Fatalf("unexpected artifact for %s: mime=%s len=%d trace=%s", format, art.MIMEType, len(art.Bytes), art.TraceID)
			}
		})
	}

	// Verify native streaming emits chunks and terminal Finish=true frame.
	var streamed []byte
	var sawFinish bool
	if err := dialect.SynthesizeStream(ctx, target, &SpeechRequest{
		Text:        "Stream test",
		VoiceRef:    "alloy",
		AudioFormat: "mp3",
	}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
		streamed = append(streamed, c.Bytes...)
		if c.Finish {
			sawFinish = true
		}
		return nil
	})); err != nil {
		t.Fatalf("SynthesizeStream: %v", err)
	}
	if !sawFinish || !bytes.Equal(streamed, fixtures["mp3"].bytes) {
		t.Fatalf("stream mismatch: finish=%v len=%d want=%d", sawFinish, len(streamed), len(fixtures["mp3"].bytes))
	}

	// Verify L2 DialectSurface pre-send rejections of pitch, volume, timing_mode (0 HTTP calls!).
	callsBefore := calls.Load()
	for name, req := range map[string]*SpeechRequest{
		"pitch":       {Text: "hi", Pitch: cloudFloat32Ptr(1.1)},
		"volume":      {Text: "hi", Volume: cloudFloat32Ptr(0.8)},
		"timing_mode": {Text: "hi", TimingMode: "word"},
		"bad_format":  {Text: "hi", AudioFormat: "midi"},
	} {
		_, err := dialect.Synthesize(ctx, target, req, nil)
		diag, ok := aidiagnostic.FromError(err)
		if !ok || diag.Diagnostic.Layer != aidiagnostic.DialectSurface {
			t.Fatalf("case %s expected DialectSurface rejection, got err=%v", name, err)
		}
	}
	if calls.Load() != callsBefore {
		t.Fatalf("L2 DialectSurface rejection must happen pre-send (got %d extra HTTP calls)", calls.Load()-callsBefore)
	}

	// Verify corrupt payload fails with WireDecode.
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write([]byte("not-a-valid-mp3"))
	}))
	defer badSrv.Close()
	badTarget := target
	badTarget.Endpoint = badSrv.URL
	_, err := dialect.Synthesize(ctx, badTarget, &SpeechRequest{Text: "hi", AudioFormat: "mp3"}, nil)
	if diag, ok := aidiagnostic.FromError(err); !ok || diag.Diagnostic.Layer != aidiagnostic.WireDecode {
		t.Fatalf("expected WireDecode for corrupt audio, got %v", err)
	}

	// Verify real OpenAI streaming RIFF WAV (0xFFFFFFFF sentinel riff_size & data_size)
	// is finalized cleanly into valid playable WAV, while malformed 0xFFFFFFFF WAVs still fail closed.
	t.Run("streaming_wav_0xffffffff_finalization_and_fail_closed", func(t *testing.T) {
		validStreamingWAV := append([]byte(nil), fixtures["wav"].bytes...)
		binary.LittleEndian.PutUint32(validStreamingWAV[4:8], wavUnknownChunkSize)
		binary.LittleEndian.PutUint32(validStreamingWAV[40:44], wavUnknownChunkSize)

		streamWAVSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			w.Header().Set("Content-Type", "audio/wav")
			switch body["input"] {
			case "ok":
				_, _ = w.Write(validStreamingWAV)
			case "misaligned":
				_, _ = w.Write(validStreamingWAV[:len(validStreamingWAV)-1])
			case "empty_data":
				_, _ = w.Write(validStreamingWAV[:44])
			default:
				http.Error(w, "unexpected input", http.StatusBadRequest)
			}
		}))
		defer streamWAVSrv.Close()

		wavTarget := target
		wavTarget.Endpoint = streamWAVSrv.URL
		art, err := dialect.Synthesize(ctx, wavTarget, &SpeechRequest{
			Text:        "ok",
			VoiceRef:    "coral",
			AudioFormat: "wav",
		}, nil)
		if err != nil {
			t.Fatalf("expected streaming WAV normalization to succeed, got: %v", err)
		}
		defer func() { _ = art.Close() }()
		if art.MIMEType != "audio/wav" || art.SampleRateHz != 24000 || art.Channels != 1 || art.DurationMs <= 0 {
			t.Fatalf("unexpected streaming WAV metadata: %+v", art)
		}
		if !bytes.Equal(art.Bytes, fixtures["wav"].bytes) {
			t.Fatalf("finalized WAV bytes did not match expected canonical finite WAV")
		}
		if _, _, _, _, wavErr := inspectFiniteWAVEncoding(art.Bytes, 1); wavErr != nil {
			t.Fatalf("finalized WAV failed inspectFiniteWAVEncoding: %v", wavErr)
		}

		for _, badInput := range []string{"misaligned", "empty_data"} {
			if _, err := dialect.Synthesize(ctx, wavTarget, &SpeechRequest{
				Text:        badInput,
				VoiceRef:    "coral",
				AudioFormat: "wav",
			}, nil); err == nil {
				t.Fatalf("expected malformed streaming WAV (%s) to fail closed", badInput)
			} else if diag, ok := aidiagnostic.FromError(err); !ok || diag.Diagnostic.Layer != aidiagnostic.WireDecode || diag.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
				t.Fatalf("expected WireDecode/AI_OUTPUT_INVALID for %s, got %v", badInput, err)
			}
		}
	})
}

// ---------------------------------------------------------------------------
// 3. Remaining 12 TTS Dialects (MiMo, Azure, Polly, Google Cloud, Gemini,
//    DashScope, ElevenLabs, Fish Audio, MiniMax, OpenSpeech, Mistral, xAI)
// ---------------------------------------------------------------------------

func TestCloudAudioTTSAllRemainingDialects(t *testing.T) {
	ctx := cloudLoopbackCtx()
	mp3Bytes := cloudTestMP3(t)
	wav24k := cloudTestWAV(24000)
	oggVorbis := cloudTestOggVorbis(24000)

	t.Run("openai.chat_audio", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/chat/completions" {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{
					"message": map[string]any{
						"audio": map[string]any{
							"data": base64.StdEncoding.EncodeToString(wav24k),
						},
					},
				}},
				"usage": map[string]any{"prompt_tokens": 5, "completion_tokens": 10},
			})
		}))
		defer srv.Close()
		d := NewOpenAIChatAudioDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "mimo-v2.5-tts", Endpoint: srv.URL, APIKey: "k", AllowLoopback: true}, &SpeechRequest{
			Text:         "hello",
			AudioFormat:  "wav",
			VoiceRefKind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF,
			VoiceRef:     encodeMimoProviderVoiceRef("text_description", "warm radio host"),
		}, nil)
		if err != nil || art.MIMEType != "audio/wav" || art.Usage == nil || art.Usage.InputTokens != 5 {
			t.Fatalf("openai.chat_audio failed: art=%+v err=%v", art, err)
		}
		var chunks int
		if err := d.SynthesizeStream(ctx, DialectTarget{ModelID: "mimo-v2.5-tts", Endpoint: srv.URL, APIKey: "k", AllowLoopback: true}, &SpeechRequest{Text: "hello"}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
			chunks++
			return nil
		})); err != nil || chunks == 0 {
			t.Fatalf("openai.chat_audio stream fallback failed: chunks=%d err=%v", chunks, err)
		}
	})

	t.Run("azure_speech.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/cognitiveservices/v1" || r.Header.Get("Ocp-Apim-Subscription-Key") != "az-key" || r.Header.Get("X-Microsoft-OutputFormat") != "riff-24khz-16bit-mono-pcm" {
				http.Error(w, "bad azure request", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/wav")
			_, _ = w.Write(wav24k)
		}))
		defer srv.Close()
		d := NewAzureSpeechTTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "azure-neural-tts", Endpoint: srv.URL, APIKey: "az-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi Azure", VoiceRef: "en-US-JennyNeural", Language: "en-US", Emotion: "cheerful", AudioFormat: "wav", SampleRateHz: 24000,
		}, nil)
		if err != nil || art.MIMEType != "audio/wav" {
			t.Fatalf("azure_speech.tts failed: %v", err)
		}
	})

	t.Run("aws_polly.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if r.URL.Path != "/v1/speech" || body["OutputFormat"] != "ogg_vorbis" || body["Engine"] != "neural" {
				http.Error(w, "bad polly request", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/ogg")
			_, _ = w.Write(oggVorbis)
		}))
		defer srv.Close()
		d := NewAWSPollyTTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "polly-neural-tts", Endpoint: srv.URL, APIKey: "aws-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi Polly", VoiceRef: "Joanna", AudioFormat: "ogg", SampleRateHz: 24000,
		}, nil)
		if err != nil || art.MIMEType != "audio/ogg" {
			t.Fatalf("aws_polly.tts failed: %v", err)
		}
	})

	t.Run("google_cloud.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/text:synthesize" {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"audioContent": base64.StdEncoding.EncodeToString(wav24k),
			})
		}))
		defer srv.Close()
		d := NewGoogleCloudTTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "chirp-next", Endpoint: srv.URL, APIKey: "gcp-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi GCP", VoiceRef: "en-US-Wavenet-A", Language: "en-US", AudioFormat: "wav", SampleRateHz: 24000, Speed: cloudFloat32Ptr(1.0),
		}, nil)
		if err != nil || art.MIMEType != "audio/wav" {
			t.Fatalf("google_cloud.tts failed: %v", err)
		}
	})

	t.Run("gemini.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("x-goog-api-key") != "gem-key" || !strings.HasSuffix(r.URL.Path, "/models/gemini-2.5-flash-tts:generateContent") {
				http.Error(w, "bad gemini tts request", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{{
					"finishReason": "STOP",
					"content": map[string]any{
						"parts": []map[string]any{{
							"inlineData": map[string]any{
								"mimeType": "audio/wav",
								"data":     base64.StdEncoding.EncodeToString(wav24k),
							},
						}},
					},
				}},
			})
		}))
		defer srv.Close()
		d := NewGeminiTTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "gemini-2.5-flash-tts", Endpoint: srv.URL, APIKey: "gem-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi Gemini", VoiceRef: "Kore", Emotion: "happy",
		}, nil)
		if err != nil || art.MIMEType != "audio/wav" {
			t.Fatalf("gemini.tts failed: %v", err)
		}
	})

	t.Run("dashscope.tts_sync_and_native_sse", func(t *testing.T) {
		var cdnAuthSeen atomic.Bool
		cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "" {
				cdnAuthSeen.Store(true)
			}
			w.Header().Set("Content-Type", "audio/wav")
			_, _ = w.Write(wav24k)
		}))
		defer cdn.Close()

		var seenPaths []string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seenPaths = append(seenPaths, r.URL.Path)
			if r.URL.Path != "/api/v1/services/aigc/multimodal-generation/generation" {
				http.NotFound(w, r)
				return
			}
			if r.Header.Get("X-DashScope-SSE") == "enable" {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, "data: "+`{"request_id":"sse-1","output":{"audio":{"data":"`+base64.StdEncoding.EncodeToString(wav24k[:len(wav24k)/2])+`"}}}`+"\n\n")
				_, _ = io.WriteString(w, "data: "+`{"request_id":"sse-1","output":{"finish_reason":"stop","audio":{"data":"`+base64.StdEncoding.EncodeToString(wav24k[len(wav24k)/2:])+`"}},"usage":{"input_tokens":3,"output_tokens":7}}`+"\n\n")
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "ds-1",
				"output": map[string]any{
					"finish_reason": "stop",
					"audio":         map[string]any{"url": cdn.URL + "/audio.wav"},
				},
				"usage": map[string]any{"input_tokens": 4, "output_tokens": 9},
			})
		}))
		defer srv.Close()

		d := NewDashScopeTTSDialect()
		if !d.SupportsNativeStream() {
			t.Fatal("dashscope.tts must support native stream")
		}
		target := DialectTarget{ModelID: "qwen3-tts-flash", Endpoint: srv.URL + "/compatible-mode/v1", APIKey: "ds-secret", AllowLoopback: true}
		for _, timing := range []string{"word", "char"} {
			_, err := d.Synthesize(ctx, target, &SpeechRequest{Text: "你好", VoiceRef: "Cherry", TimingMode: timing}, nil)
			if diag, ok := aidiagnostic.FromError(err); !ok || diag.ReasonCode != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED || len(seenPaths) != 0 {
				t.Fatalf("Qwen %s timing must be rejected before sending: err=%v paths=%v", timing, err, seenPaths)
			}
		}
		art, err := d.Synthesize(ctx, target, &SpeechRequest{Text: "你好", VoiceRef: "Cherry", AudioFormat: "wav"}, nil)
		if err != nil || !bytes.Equal(art.Bytes, wav24k) || cdnAuthSeen.Load() || art.Usage == nil || art.Usage.OutputTokens != 9 {
			t.Fatalf("dashscope.tts sync failed: err=%v cdnAuth=%v art=%+v", err, cdnAuthSeen.Load(), art)
		}
		var got []byte
		var sawFin bool
		if err := d.SynthesizeStream(ctx, target, &SpeechRequest{Text: "你好", VoiceRef: "Cherry", AudioFormat: "wav"}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
			got = append(got, c.Bytes...)
			if c.Finish {
				sawFin = true
			}
			return nil
		})); err != nil || !sawFin || !bytes.Equal(got, wav24k) {
			t.Fatalf("dashscope.tts native SSE failed: err=%v fin=%v len=%d", err, sawFin, len(got))
		}
		if len(seenPaths) != 2 {
			t.Fatalf("expected 2 requests on native DashScope path, got %v", seenPaths)
		}
		resolvedURL, _, _, err := d.buildPayloadAndURL(DialectTarget{
			ModelID:  "qwen3-tts-flash",
			Endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		}, &SpeechRequest{Text: "你好", VoiceRef: "Cherry", AudioFormat: "wav"}, nil)
		if err != nil || resolvedURL != "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation" {
			t.Fatalf("dashscope.tts canonical URL mismatch: url=%q err=%v", resolvedURL, err)
		}
	})

	t.Run("elevenlabs.tts_sync_and_native_stream", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("xi-api-key") != "xi-key" {
				http.Error(w, "missing xi-api-key", http.StatusUnauthorized)
				return
			}
			if r.URL.Path != "/v1/text-to-speech/voice1" && r.URL.Path != "/v1/text-to-speech/voice1/stream" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer srv.Close()
		d := NewElevenLabsTTSDialect()
		if !d.SupportsNativeStream() {
			t.Fatal("elevenlabs.tts must support native stream")
		}
		target := DialectTarget{ModelID: "eleven_multilingual_v2", Endpoint: srv.URL, APIKey: "xi-key", AllowLoopback: true}
		art, err := d.Synthesize(ctx, target, &SpeechRequest{Text: "Hello", VoiceRef: "voice1", AudioFormat: "mp3", SampleRateHz: 24000}, nil)
		if err != nil || art.MIMEType != "audio/mpeg" {
			t.Fatalf("elevenlabs.tts sync failed: %v", err)
		}
		var streamed []byte
		if err := d.SynthesizeStream(ctx, target, &SpeechRequest{Text: "Hello", VoiceRef: "voice1", AudioFormat: "mp3", SampleRateHz: 24000}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
			streamed = append(streamed, c.Bytes...)
			return nil
		})); err != nil || !bytes.Equal(streamed, mp3Bytes) {
			t.Fatalf("elevenlabs.tts stream failed: err=%v len=%d", err, len(streamed))
		}
	})

	t.Run("fish_audio.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/tts" || r.Header.Get("model") != "speech-1.6" {
				http.Error(w, "bad fish audio request", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer srv.Close()
		d := NewFishAudioTTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "speech-1.6", Endpoint: srv.URL, APIKey: "fish-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi Fish", VoiceRef: "ref-1", AudioFormat: "mp3",
		}, cloudSingleAudioMedia(mediacustody.RoleReference, "audio/wav", wav24k))
		if err != nil || art.MIMEType != "audio/mpeg" {
			t.Fatalf("fish_audio.tts failed: %v", err)
		}
	})

	t.Run("minimax.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/t2a_v2" {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model":     "speech-02-hd",
				"base_resp": map[string]any{"status_code": 0},
				"data": map[string]any{
					"status": 2,
					"audio":  hex.EncodeToString(mp3Bytes),
				},
				"extra_info": map[string]any{
					"audio_sample_rate": 24000,
					"audio_format":      "mp3",
					"audio_size":        len(mp3Bytes),
					"audio_channel":     1,
				},
			})
		}))
		defer srv.Close()
		d := NewMiniMaxTTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "speech-02-hd", Endpoint: srv.URL, APIKey: "mm-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi MiniMax", VoiceRef: "male-qn-qingse", Language: "zh", AudioFormat: "mp3", SampleRateHz: 24000,
		}, nil)
		if err != nil || !bytes.Equal(art.Bytes, mp3Bytes) {
			t.Fatalf("minimax.tts failed: %v", err)
		}
	})

	t.Run("openspeech.tts_sync_and_native_sse", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/v3/tts/unidirectional/sse" || r.Header.Get("X-Api-Key") != "os-key" || r.Header.Get("X-Api-Resource-Id") != "seed-tts-2.0" {
				http.Error(w, "bad openspeech request", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "event: 352\ndata: "+`{"code":0,"data":"`+base64.StdEncoding.EncodeToString(mp3Bytes)+`"}`+"\n\n")
			_, _ = io.WriteString(w, "event: 152\ndata: "+`{"code":20000000}`+"\n\n")
		}))
		defer srv.Close()
		d := NewOpenSpeechTTSDialect()
		target := DialectTarget{ModelID: "seed-tts-2.0", Endpoint: srv.URL + "/api/v1", APIKey: "os-key", AllowLoopback: true}
		art, err := d.Synthesize(ctx, target, &SpeechRequest{Text: "你好", VoiceRef: "zh_female_1", AudioFormat: "mp3"}, nil)
		if err != nil || !bytes.Equal(art.Bytes, mp3Bytes) {
			t.Fatalf("openspeech.tts sync failed: %v", err)
		}
		var got []byte
		if err := d.SynthesizeStream(ctx, target, &SpeechRequest{Text: "你好", VoiceRef: "zh_female_1", AudioFormat: "mp3"}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
			got = append(got, c.Bytes...)
			return nil
		})); err != nil || !bytes.Equal(got, mp3Bytes) {
			t.Fatalf("openspeech.tts stream failed: %v", err)
		}
	})

	t.Run("mistral.tts_sync_and_native_sse", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["stream"] == true {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, "event: speech.audio.delta\ndata: "+`{"type":"speech.audio.delta","audio_data":"`+base64.StdEncoding.EncodeToString(wav24k)+`"}`+"\n\n")
				_, _ = io.WriteString(w, "event: speech.audio.done\ndata: "+`{"type":"speech.audio.done"}`+"\n\n")
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"audio_data": base64.StdEncoding.EncodeToString(wav24k),
			})
		}))
		defer srv.Close()
		d := NewMistralTTSDialect()
		if !d.SupportsNativeStream() {
			t.Fatal("mistral.tts must support native stream")
		}
		target := DialectTarget{ModelID: "voxtral-tts", Endpoint: srv.URL, APIKey: "m-key", AllowLoopback: true}
		art, err := d.Synthesize(ctx, target, &SpeechRequest{Text: "Bonjour", VoiceRef: "v1", AudioFormat: "wav"}, nil)
		if err != nil || !bytes.Equal(art.Bytes, wav24k) {
			t.Fatalf("mistral.tts sync failed: %v", err)
		}
		var got []byte
		var sawFin bool
		if err := d.SynthesizeStream(ctx, target, &SpeechRequest{Text: "Bonjour", VoiceRef: "v1", AudioFormat: "wav"}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
			got = append(got, c.Bytes...)
			if c.Finish {
				sawFin = true
			}
			return nil
		})); err != nil || !sawFin || !bytes.Equal(got, wav24k) {
			t.Fatalf("mistral.tts stream failed: err=%v fin=%v len=%d", err, sawFin, len(got))
		}
	})

	t.Run("xai.tts", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, hasModel := body["model"]; hasModel || r.URL.Path != "/v1/tts" {
				http.Error(w, "xai.tts must not send model field", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer srv.Close()
		d := NewXAITTSDialect()
		art, err := d.Synthesize(ctx, DialectTarget{ModelID: "grok-tts", Endpoint: srv.URL, APIKey: "xai-key", AllowLoopback: true}, &SpeechRequest{
			Text: "Hi xAI", VoiceRef: "eve", Language: "en", AudioFormat: "mp3", SampleRateHz: 24000,
		}, nil)
		if err != nil || !bytes.Equal(art.Bytes, mp3Bytes) {
			t.Fatalf("xai.tts failed: %v", err)
		}
	})
}

// ---------------------------------------------------------------------------
// 4. All 6 STT Dialects + LocalOnly rejection + OpenAI 6 formats + OpenRouter quirk
// ---------------------------------------------------------------------------

func TestCloudAudioSTTAllSixDialects(t *testing.T) {
	ctx := cloudLoopbackCtx()
	wavBytes := cloudTestWAV(16000)
	audioMedia := cloudSingleAudioMedia(mediacustody.RoleSource, "audio/wav", wavBytes)

	// ALL 6 STT dialects MUST reject LocalOnly == true pre-send with ConfigOrRouting / AI_ROUTE_UNSUPPORTED.
	sttDialects := []TranscribeDialect{
		NewOpenAIAudioTranscriptionsDialect(),
		NewOpenAIChatTranscribeDialect(),
		NewGeminiTranscribeDialect(),
		NewDashScopeASRDialect(),
		NewDashScopeASRWSDialect(),
		NewOpenSpeechASRDialect(),
		NewXAITranscribeDialect(),
	}
	for _, d := range sttDialects {
		_, err := d.Transcribe(ctx, DialectTarget{ModelID: "m", Endpoint: "https://example.invalid", APIKey: "k"}, &TranscribeRequest{LocalOnly: true}, audioMedia)
		diag, ok := aidiagnostic.FromError(err)
		if !ok || diag.Diagnostic.Layer != aidiagnostic.ConfigOrRouting || diag.ReasonCode != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
			t.Fatalf("STT dialect %s LocalOnly rejection mismatch: err=%v", d.ID(), err)
		}
	}

	t.Run("openai.audio_transcriptions_all_6_formats_and_openrouter_quirk", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/v1/audio/transcriptions" && strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"text": "openrouter transcript",
				})
				return
			}
			if err := r.ParseMultipartForm(10 << 20); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			rf := r.FormValue("response_format")
			switch rf {
			case "text":
				w.Header().Set("Content-Type", "text/plain")
				_, _ = io.WriteString(w, "plain transcript")
			case "srt":
				w.Header().Set("Content-Type", "text/plain")
				_, _ = io.WriteString(w, "1\n00:00:00,000 --> 00:00:01,000\nsrt transcript\n")
			case "vtt":
				w.Header().Set("Content-Type", "text/vtt")
				_, _ = io.WriteString(w, "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nvtt transcript\n")
			case "json":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"text":  "json transcript",
					"usage": map[string]any{"type": "tokens", "input_tokens": 12, "output_tokens": 4},
				})
			case "verbose_json":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"text":     "verbose transcript",
					"language": "english",
					"duration": 1.5,
					"words":    []map[string]any{{"word": "verbose", "start": 0.0, "end": 0.5}},
				})
			case "diarized_json":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"text":     "hello there",
					"language": "en",
					"duration": 2.0,
					"segments": []map[string]any{{
						"id": 0, "start": 0.0, "end": 2.0, "text": "hello there", "speaker": "spk_0",
						"words": []map[string]any{{"word": "hello", "start": 0.0, "end": 0.5, "speaker": "spk_0"}},
					}},
				})
			default:
				http.Error(w, "unexpected format", http.StatusBadRequest)
			}
		}))
		defer srv.Close()

		d := NewOpenAIAudioTranscriptionsDialect()
		target := DialectTarget{ModelID: "whisper-1", Endpoint: srv.URL, APIKey: "sk-key", AllowLoopback: true}
		for _, tc := range []struct {
			rf        string
			wantSub   string
			wantLang  string
			wantSegs  int
			wantSpk   string
			wantUsage bool
		}{
			{"json", "json transcript", "", 0, "", true},
			{"text", "plain transcript", "", 0, "", false},
			{"srt", "srt transcript", "", 0, "", false},
			{"vtt", "vtt transcript", "", 0, "", false},
			{"verbose_json", "verbose transcript", "en", 1, "", false},
			{"diarized_json", "hello there", "en", 1, "spk_0", false},
		} {
			res, err := d.Transcribe(ctx, target, &TranscribeRequest{ResponseFormat: tc.rf}, audioMedia)
			if err != nil {
				t.Fatalf("format %s failed: %v", tc.rf, err)
			}
			if !strings.Contains(res.Text, tc.wantSub) || res.Language != tc.wantLang || len(res.Segments) != tc.wantSegs {
				t.Fatalf("format %s unexpected res=%+v", tc.rf, res)
			}
			if tc.wantSpk != "" && res.Segments[0].Speaker != tc.wantSpk {
				t.Fatalf("format %s speaker=%q want=%q", tc.rf, res.Segments[0].Speaker, tc.wantSpk)
			}
			if tc.wantUsage && (res.Usage == nil || res.Usage.InputTokens != 12) {
				t.Fatalf("format %s missing usage", tc.rf)
			}
		}

		// OpenRouter Audio JSON quirk.
		orTarget := target
		orTarget.Quirks = &DialectQuirks{Flags: map[string]bool{QuirkFlagOpenRouterAudioJSON: true}}
		res, err := d.Transcribe(ctx, orTarget, &TranscribeRequest{Language: "en"}, audioMedia)
		if err != nil || res.Text != "openrouter transcript" {
			t.Fatalf("openrouter_audio_json quirk failed: res=%+v err=%v", res, err)
		}
	})

	t.Run("openai.chat_transcribe", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{"message": map[string]any{"content": "mimo transcript"}}},
			})
		}))
		defer srv.Close()
		res, err := NewOpenAIChatTranscribeDialect().Transcribe(ctx, DialectTarget{ModelID: "mimo-asr", Endpoint: srv.URL, APIKey: "k", AllowLoopback: true}, &TranscribeRequest{Language: "zh"}, audioMedia)
		if err != nil || res.Text != "mimo transcript" {
			t.Fatalf("openai.chat_transcribe failed: res=%+v err=%v", res, err)
		}
	})

	t.Run("gemini.transcribe", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("x-goog-api-key") != "g-key" || !strings.HasSuffix(r.URL.Path, "/interactions") {
				http.Error(w, "bad gemini transcribe", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": "completed",
				"steps": []map[string]any{{
					"type": "model_output",
					"content": []map[string]any{{
						"type": "text",
						"text": "hello gemini",
						"annotations": []map[string]any{{
							"type": "word_info", "text": "hello", "start_offset": "0.1s", "end_offset": "0.4s",
						}},
					}},
				}},
				"usage": map[string]any{"total_input_tokens": 10, "total_output_tokens": 3},
			})
		}))
		defer srv.Close()
		res, err := NewGeminiTranscribeDialect().Transcribe(ctx, DialectTarget{ModelID: "gemini-transcribe-1", Endpoint: srv.URL, APIKey: "g-key", AllowLoopback: true}, &TranscribeRequest{TimestampGranularities: []string{"word"}}, audioMedia)
		if err != nil || res.Text != "hello gemini" || len(res.Segments) != 1 || len(res.Segments[0].Words) != 1 || res.Usage == nil || res.Usage.InputTokens != 10 {
			t.Fatalf("gemini.transcribe failed: res=%+v err=%v", res, err)
		}
	})

	t.Run("gemini.transcribe_untimed_segments", func(t *testing.T) {
		// The Interactions REST response can contain word_info even when
		// the caller requested only plain verbatim transcription.
		for _, tc := range []struct {
			name        string
			annotations string
			timed       bool
			wantInvalid bool
			language    string
		}{
			{"plain Chinese", `[{"type":"word_info","text":"你好，今天好吗？","language_code":"zh-CN"}]`, false, false, "zh-CN"},
			{"conflicting languages", `[{"type":"word_info","text":"你好，","language_code":"zh-CN"},{"type":"word_info","text":"今天好吗？","language_code":"yue"}]`, false, false, ""},
			{"invalid language", `[{"type":"word_info","text":"你好","language_code":"zh\ninvalid"}]`, false, true, ""},
			{"disordered words", `[{"type":"word_info","text":"你","start_offset":"0.3s","end_offset":"0.4s"},{"type":"word_info","text":"好","start_offset":"0.1s","end_offset":"0.2s"}]`, true, true, ""},
			{"no annotations", `[]`, false, false, ""},
			{"timestamp request without words", `[]`, true, true, ""},
			{"timestamp request with segment only", `[{"type":"word_info","text":"你好","language_code":"zh"}]`, true, true, ""},
			{"partial offset", `[{"type":"word_info","text":"你好","start_offset":"0.1s"}]`, false, true, ""},
			{"null offsets", `[{"type":"word_info","text":"你好","start_offset":null,"end_offset":null}]`, false, true, ""},
			{"backwards offset", `[{"type":"word_info","text":"你好","start_offset":"0.2s","end_offset":"0.1s"}]`, true, true, ""},
			{"negative offset", `[{"type":"word_info","text":"你好","start_offset":"-0.1s","end_offset":"0.1s"}]`, true, true, ""},
			{"no segment text", `[{"type":"word_info","language_code":"zh"}]`, false, true, ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					var sent map[string]any
					if err := json.NewDecoder(r.Body).Decode(&sent); err != nil || (sent["generation_config"] != nil) != tc.timed || sent["store"] != false {
						t.Error("unexpected transcription request")
					}
					_, _ = io.WriteString(w, `{"status":"completed","steps":[{"type":"model_output","content":[{"type":"text","text":"你好，今天好吗？","annotations":`+tc.annotations+`}]}]}`)
				}))
				defer srv.Close()
				req := &TranscribeRequest{}
				if tc.timed {
					req.TimestampGranularities = []string{"word"}
				}
				response, err := NewGeminiTranscribeDialect().Transcribe(ctx, DialectTarget{ModelID: "gemini-transcribe-1", Endpoint: srv.URL, APIKey: "fixture", AllowLoopback: true}, req, audioMedia)
				if tc.wantInvalid {
					diag, ok := aidiagnostic.FromError(err)
					if !ok || diag.Diagnostic.Layer != aidiagnostic.WireDecode || diag.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID || response != nil {
						t.Fatalf("malformed receipt accepted or wrong rejection: %v", err)
					}
					return
				}
				if err != nil || response.Text != "你好，今天好吗？" || len(response.Segments) != 0 || response.Language != tc.language {
					t.Fatalf("untimed result: %+v, err=%v", response, err)
				}
			})
		}
	})

	t.Run("dashscope.asr", func(t *testing.T) {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			if r.URL.Path != "/api/v1/services/aigc/multimodal-generation/generation" {
				http.NotFound(w, r)
				return
			}
			if r.Header.Get("X-DashScope-SSE") != "disable" {
				http.Error(w, "missing X-DashScope-SSE", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"request_id": "asr-1",
				"output":     map[string]any{"text": "dashscope transcript"},
			})
		}))
		defer srv.Close()
		res, err := NewDashScopeASRDialect().Transcribe(ctx, DialectTarget{ModelID: "qwen-audio-asr", Endpoint: srv.URL + "/compatible-mode/v1", APIKey: "ds-key", AllowLoopback: true}, &TranscribeRequest{Language: "zh"}, audioMedia)
		if err != nil || res.Text != "dashscope transcript" || res.TraceID != "asr-1" || gotPath != "/api/v1/services/aigc/multimodal-generation/generation" {
			t.Fatalf("dashscope.asr failed: res=%+v path=%q err=%v", res, gotPath, err)
		}
		resolvedURL, err := resolveDashScopeEndpointURL(DialectDashScopeASR, DialectTarget{
			Endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		}, "/api/v1/services/aigc/multimodal-generation/generation")
		if err != nil || resolvedURL != "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation" {
			t.Fatalf("dashscope.asr canonical URL mismatch: url=%q err=%v", resolvedURL, err)
		}
	})

	t.Run("openspeech.asr", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Api-Sequence") != "-1" || r.Header.Get("X-Api-Key") != "os-key" {
				http.Error(w, "bad openspeech headers", http.StatusBadRequest)
				return
			}
			w.Header().Set("X-Api-Status-Code", "20000000")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"result": map[string]any{
					"text": "openspeech text",
					"utterances": []map[string]any{{
						"text":       "openspeech text",
						"start_time": 0,
						"end_time":   900,
						"words":      []map[string]any{{"text": "openspeech", "start_time": 0, "end_time": 500}},
					}},
				},
			})
		}))
		defer srv.Close()
		res, err := NewOpenSpeechASRDialect().Transcribe(ctx, DialectTarget{ModelID: "volc.bigasr.auc_turbo", Endpoint: srv.URL, APIKey: "os-key", AllowLoopback: true}, &TranscribeRequest{TimestampGranularities: []string{"word"}}, audioMedia)
		if err != nil || res.Text != "openspeech text" || len(res.Segments) != 1 || len(res.Segments[0].Words) != 1 {
			t.Fatalf("openspeech.asr failed: res=%+v err=%v", res, err)
		}
	})

	t.Run("xai.transcribe_file_part_last", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil {
				http.Error(w, "bad content-type", http.StatusBadRequest)
				return
			}
			mr := multipart.NewReader(r.Body, params["boundary"])
			var partNames []string
			for {
				p, err := mr.NextPart()
				if err == io.EOF {
					break
				}
				if err != nil {
					http.Error(w, err.Error(), http.StatusBadRequest)
					return
				}
				partNames = append(partNames, p.FormName())
			}
			if len(partNames) == 0 || partNames[len(partNames)-1] != "file" {
				http.Error(w, "file part must be last", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"text":     "xai transcript",
				"language": "en",
				"duration": 1.2,
				"words":    []map[string]any{{"text": "xai", "start": 0.0, "end": 0.4, "speaker": 0}},
			})
		}))
		defer srv.Close()
		res, err := NewXAITranscribeDialect().Transcribe(ctx, DialectTarget{ModelID: "grok-stt", Endpoint: srv.URL, APIKey: "xai-key", AllowLoopback: true}, &TranscribeRequest{Diarize: true}, audioMedia)
		if err != nil || res.Text != "xai transcript" || len(res.Segments) != 1 || res.Segments[0].Words[0].Speaker != "0" {
			t.Fatalf("xai.transcribe failed: res=%+v err=%v", res, err)
		}
	})
}

// ---------------------------------------------------------------------------
// 5. All 7 Voice Dialects (including DashScope target_model requirement)
// ---------------------------------------------------------------------------

func TestCloudAudioVoiceAllSevenDialects(t *testing.T) {
	ctx := cloudLoopbackCtx()
	wavBytes := cloudTestWAV(24000)
	refMedia := cloudSingleAudioMedia(mediacustody.RoleReference, "audio/wav", wavBytes)

	t.Run("dashscope.voice_requires_target_synthesis_model_id", func(t *testing.T) {
		d := NewDashScopeVoiceDialect()
		if !d.HandlePolicy().RequiresTargetSynthesisModel {
			t.Fatal("dashscope.voice HandlePolicy().RequiresTargetSynthesisModel must be true")
		}

		var lastTargetModel string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			input, _ := body["input"].(map[string]any)
			action, _ := input["action"].(string)
			switch action {
			case "create":
				lastTargetModel, _ = input["target_model"].(string)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"request_id": "ds-v-1",
					"output": map[string]any{
						"voice": "qwen-voice-99",
						"preview_audio": map[string]any{
							"response_format": "wav",
							"sample_rate":     24000,
							"data":            base64.StdEncoding.EncodeToString(wavBytes),
						},
					},
				})
			case "query":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"request_id": "ds-v-2",
					"output":     map[string]any{"status": "OK", "preferred_name": "hero"},
				})
			case "delete":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"request_id": "ds-v-3",
					"output":     map[string]any{"voice": input["voice"]},
				})
			default:
				http.Error(w, "unknown action", http.StatusBadRequest)
			}
		}))
		defer srv.Close()

		baseTarget := DialectTarget{ModelID: "qwen-voice-design", Endpoint: srv.URL, APIKey: "ds-key", AllowLoopback: true}

		// Missing target_synthesis_model_id MUST fail closed pre-send.
		if _, err := d.CreateVoice(ctx, baseTarget, &VoiceCreateRequest{
			WorkflowKind: VoiceWorkflowTextDescription,
			Description:  "calm narrator",
			PreviewText:  "hello world",
		}, nil); err == nil {
			t.Fatal("expected fail-closed error when TargetSynthesisModelID is missing")
		}

		// Explicit req.TargetSynthesisModelID populates wire target_model.
		res, err := d.CreateVoice(ctx, baseTarget, &VoiceCreateRequest{
			WorkflowKind:           VoiceWorkflowTextDescription,
			DisplayName:            "Hero Voice",
			Description:            "calm narrator",
			PreviewText:            "hello world",
			TargetSynthesisModelID: "qwen3-tts-vd-2026-01-26",
		}, nil)
		if err != nil || res.ProviderVoiceRef != "qwen-voice-99" || lastTargetModel != "qwen3-tts-vd-2026-01-26" || len(res.PreviewAudio) == 0 {
			t.Fatalf("dashscope.voice req target_model failed: res=%+v targetModel=%q err=%v", res, lastTargetModel, err)
		}

		// Fallback to target.TargetSynthesisModelID when req.TargetSynthesisModelID is empty.
		fallbackTarget := baseTarget
		fallbackTarget.TargetSynthesisModelID = "qwen3-tts-vc-fallback"
		if _, err := d.CreateVoice(ctx, fallbackTarget, &VoiceCreateRequest{
			WorkflowKind: VoiceWorkflowReferenceAudio,
			DisplayName:  "Clone Voice",
		}, refMedia); err != nil || lastTargetModel != "qwen3-tts-vc-fallback" {
			t.Fatalf("dashscope.voice target fallback failed: targetModel=%q err=%v", lastTargetModel, err)
		}

		ins, err := d.InspectVoice(ctx, baseTarget, "qwen-voice-99")
		if err != nil || ins.DisplayName != "hero" {
			t.Fatalf("dashscope.voice inspect failed: ins=%+v err=%v", ins, err)
		}
		if err := d.DeleteVoice(ctx, baseTarget, "qwen-voice-99"); err != nil {
			t.Fatalf("dashscope.voice delete failed: %v", err)
		}
	})

	t.Run("elevenlabs.voice", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("xi-api-key") != "xi-key" {
				http.Error(w, "unauth", http.StatusUnauthorized)
				return
			}
			switch {
			case r.Method == http.MethodPost && r.URL.Path == "/v1/voices/add":
				_ = json.NewEncoder(w).Encode(map[string]any{"voice_id": "el-clone-1"})
			case r.Method == http.MethodPost && r.URL.Path == "/v1/text-to-voice/design":
				_ = json.NewEncoder(w).Encode(map[string]any{"previews": []map[string]any{{"generated_voice_id": "prev-1"}}})
			case r.Method == http.MethodPost && r.URL.Path == "/v1/text-to-voice":
				_ = json.NewEncoder(w).Encode(map[string]any{"voice_id": "el-design-1"})
			case r.Method == http.MethodGet && r.URL.Path == "/v1/voices/el-design-1":
				_ = json.NewEncoder(w).Encode(map[string]any{"voice_id": "el-design-1", "name": "Designer"})
			case r.Method == http.MethodDelete && r.URL.Path == "/v1/voices/el-design-1":
				w.WriteHeader(http.StatusNotFound)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		d := NewElevenLabsVoiceDialect()
		target := DialectTarget{ModelID: "eleven_v2", Endpoint: srv.URL, APIKey: "xi-key", AllowLoopback: true}
		r1, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowReferenceAudio, DisplayName: "Clone"}, refMedia)
		if err != nil || r1.ProviderVoiceRef != "el-clone-1" {
			t.Fatalf("elevenlabs clone failed: %+v %v", r1, err)
		}
		r2, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowTextDescription, DisplayName: "Designer", Description: "deep baritone", PreviewText: "Hello world"}, nil)
		if err != nil || r2.ProviderVoiceRef != "el-design-1" {
			t.Fatalf("elevenlabs design failed: %+v %v", r2, err)
		}
		if ins, err := d.InspectVoice(ctx, target, "el-design-1"); err != nil || ins.DisplayName != "Designer" {
			t.Fatalf("elevenlabs inspect failed: %+v %v", ins, err)
		}
		if err := d.DeleteVoice(ctx, target, "el-design-1"); err != nil {
			t.Fatalf("elevenlabs 404 delete must be idempotent: %v", err)
		}
	})

	t.Run("fish_audio.voice", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == http.MethodPost && r.URL.Path == "/model":
				_ = json.NewEncoder(w).Encode(map[string]any{"_id": "fish-m-1"})
			case r.Method == http.MethodGet && r.URL.Path == "/model/fish-m-1":
				_ = json.NewEncoder(w).Encode(map[string]any{"_id": "fish-m-1", "title": "Fish1", "state": "trained"})
			case r.Method == http.MethodDelete && r.URL.Path == "/model/fish-m-1":
				w.WriteHeader(http.StatusOK)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		d := NewFishAudioVoiceDialect()
		target := DialectTarget{ModelID: "fish-clone", Endpoint: srv.URL, APIKey: "fk", AllowLoopback: true}
		res, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowReferenceAudio, DisplayName: "Fish1"}, refMedia)
		if err != nil || res.ProviderVoiceRef != "fish-m-1" {
			t.Fatalf("fish_audio.voice create failed: %+v %v", res, err)
		}
		if ins, err := d.InspectVoice(ctx, target, "fish-m-1"); err != nil || ins.DisplayName != "Fish1" {
			t.Fatalf("fish_audio.voice inspect failed: %+v %v", ins, err)
		}
		if err := d.DeleteVoice(ctx, target, "fish-m-1"); err != nil {
			t.Fatalf("fish_audio.voice delete failed: %v", err)
		}
	})

	t.Run("mistral.voice", func(t *testing.T) {
		voiceID := "11111111-2222-3333-4444-555555555555"
		nowStr := time.Now().UTC().Format(time.RFC3339Nano)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodPost, http.MethodGet, http.MethodDelete:
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id": voiceID, "type": "custom", "name": "M1", "created_at": nowStr,
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		d := NewMistralVoiceDialect()
		target := DialectTarget{ModelID: "voxtral-voice", Endpoint: srv.URL, APIKey: "mk", AllowLoopback: true}
		res, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowReferenceAudio, DisplayName: "M1"}, refMedia)
		if err != nil || res.ProviderVoiceRef != voiceID {
			t.Fatalf("mistral.voice create failed: %+v %v", res, err)
		}
		if ins, err := d.InspectVoice(ctx, target, voiceID); err != nil || ins.DisplayName != "M1" {
			t.Fatalf("mistral.voice inspect failed: %+v %v", ins, err)
		}
		if err := d.DeleteVoice(ctx, target, voiceID); err != nil {
			t.Fatalf("mistral.voice delete failed: %v", err)
		}
	})

	t.Run("gemini.voice", func(t *testing.T) {
		exp := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339Nano)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("x-goog-api-key") != "gk" {
				http.Error(w, "unauth", http.StatusUnauthorized)
				return
			}
			switch r.Method {
			case http.MethodPost:
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id": "voice_gem123", "type": "prompted", "expire_time": exp,
					"sample_audio": map[string]any{"mime_type": "audio/wav", "data": base64.StdEncoding.EncodeToString(wavBytes)},
				})
			case http.MethodGet:
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id": "voice_gem123", "type": "prompted", "display_name": "GemVoice", "expire_time": exp,
				})
			case http.MethodDelete:
				w.WriteHeader(http.StatusOK)
			}
		}))
		defer srv.Close()
		d := NewGeminiVoiceDialect()
		target := DialectTarget{ModelID: "gemini-3.8-flash-tts", Endpoint: srv.URL, APIKey: "gk", AllowLoopback: true}
		res, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowTextDescription, DisplayName: "GemVoice", Description: "crisp narrator"}, nil)
		if err != nil || res.ProviderVoiceRef != "voice_gem123" || res.ExpiresAt.IsZero() || len(res.PreviewAudio) == 0 {
			t.Fatalf("gemini.voice create failed: %+v %v", res, err)
		}
		if ins, err := d.InspectVoice(ctx, target, "voice_gem123"); err != nil || ins.DisplayName != "GemVoice" {
			t.Fatalf("gemini.voice inspect failed: %+v %v", ins, err)
		}
		if err := d.DeleteVoice(ctx, target, "voice_gem123"); err != nil {
			t.Fatalf("gemini.voice delete failed: %v", err)
		}
	})

	t.Run("stepfun.voice", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1/files":
				_ = json.NewEncoder(w).Encode(map[string]any{"id": "file-sf-1"})
			case "/v1/audio/voices":
				_ = json.NewEncoder(w).Encode(map[string]any{"id": "voice-sf-1"})
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		d := NewStepFunVoiceDialect()
		target := DialectTarget{ModelID: "step-tts-mini", Endpoint: srv.URL, APIKey: "sfk", AllowLoopback: true}
		res, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowReferenceAudio, PreviewText: "sample transcript"}, refMedia)
		if err != nil || res.ProviderVoiceRef != "voice-sf-1" {
			t.Fatalf("stepfun.voice create failed: %+v %v", res, err)
		}
	})

	t.Run("mimo.voice_stateless", func(t *testing.T) {
		d := NewMiMoVoiceDialect()
		if d.HandlePolicy().Lifetime != VoiceHandleLifetimeStateless {
			t.Fatal("mimo.voice must declare stateless handle lifetime")
		}
		target := DialectTarget{ModelID: "mimo-tts", Endpoint: "https://example.invalid", AllowLoopback: true}
		r1, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowReferenceAudio}, refMedia)
		if err != nil || !strings.HasPrefix(r1.ProviderVoiceRef, "mimo:reference_audio:data:audio/wav;base64,") {
			t.Fatalf("mimo.voice reference_audio failed: %+v %v", r1, err)
		}
		r2, err := d.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowTextDescription, Description: "bright voice"}, nil)
		if err != nil || !strings.HasPrefix(r2.ProviderVoiceRef, "mimo:text_description:") {
			t.Fatalf("mimo.voice text_description failed: %+v %v", r2, err)
		}
	})
}

// ---------------------------------------------------------------------------
// 6. All 8 Music Dialects (including Instrumental+Lyrics L2 rejection) + 1 SFX
// ---------------------------------------------------------------------------

func TestCloudAudioMusicAndSFXAllNineDialects(t *testing.T) {
	ctx := cloudLoopbackCtx()
	mp3Bytes := cloudTestMP3(t)
	wavBytes := cloudTestWAV(24000)

	// ALL 8 music dialects MUST L2 DialectSurface reject Instrumental && Lyrics != "" pre-send!
	musicDialects := []MusicDialect{
		NewOpenAIMusicCompatDialect(),
		NewGeminiLyriaDialect(),
		NewElevenLabsMusicDialect(),
		NewMiniMaxMusicDialect(),
		NewStabilityAudioDialect(),
		NewLoudlyMusicDialect(),
		NewMubertMusicDialect(),
		NewSoundverseMusicDialect(),
	}
	for _, d := range musicDialects {
		_, err := d.GenerateMusic(ctx, DialectTarget{ModelID: "m", Endpoint: "https://example.invalid", APIKey: "cid::tok"}, &MusicRequest{
			Prompt:       "upbeat synthwave",
			Instrumental: true,
			Lyrics:       "singing words",
		}, nil)
		diag, ok := aidiagnostic.FromError(err)
		if !ok || diag.Diagnostic.Layer != aidiagnostic.DialectSurface {
			t.Fatalf("music dialect %s failed to L2 reject instrumental+lyrics: err=%v", d.ID(), err)
		}
	}
	if _, err := NewStabilityAudioAsyncDialect().SubmitMusic(ctx, DialectTarget{ModelID: "m", Endpoint: "https://example.invalid", APIKey: "st-key"}, &MusicRequest{
		Prompt:       "upbeat synthwave",
		Instrumental: true,
		Lyrics:       "singing words",
	}, nil); err == nil {
		t.Fatal("stability.audio_async failed to L2 reject instrumental+lyrics")
	} else if diag, ok := aidiagnostic.FromError(err); !ok || diag.Diagnostic.Layer != aidiagnostic.DialectSurface {
		t.Fatalf("stability.audio_async unexpected error layer: %v", err)
	}

	t.Run("openai.music_compat", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer srv.Close()
		res, err := NewOpenAIMusicCompatDialect().GenerateMusic(ctx, DialectTarget{ModelID: "music-1", Endpoint: srv.URL, APIKey: "k", AllowLoopback: true}, &MusicRequest{Prompt: "lo-fi beats", Instrumental: true}, nil)
		if err != nil || len(res.Artifacts) != 1 || res.Artifacts[0].GetMimeType() != "audio/mpeg" {
			t.Fatalf("openai.music_compat failed: %+v %v", res, err)
		}
	})

	t.Run("gemini.lyria", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{{
					"finishReason": "STOP",
					"content": map[string]any{
						"parts": []map[string]any{{
							"inlineData": map[string]any{"mimeType": "audio/mpeg", "data": base64.StdEncoding.EncodeToString(mp3Bytes)},
						}},
					},
				}},
			})
		}))
		defer srv.Close()
		res, err := NewGeminiLyriaDialect().GenerateMusic(ctx, DialectTarget{ModelID: "lyria-3.5", Endpoint: srv.URL, APIKey: "gk", AllowLoopback: true}, &MusicRequest{Prompt: "ambient piano"}, nil)
		if err != nil || len(res.Artifacts) != 1 {
			t.Fatalf("gemini.lyria failed: %+v %v", res, err)
		}
	})

	t.Run("elevenlabs.music_json_and_video_to_music", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("xi-api-key") != "xi-key" {
				http.Error(w, "unauth", http.StatusUnauthorized)
				return
			}
			if r.URL.Path != "/v1/music" && r.URL.Path != "/v1/music/video-to-music" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer srv.Close()
		d := NewElevenLabsMusicDialect()
		target := DialectTarget{ModelID: "music_v2", Endpoint: srv.URL, APIKey: "xi-key", AllowLoopback: true}
		if res, err := d.GenerateMusic(ctx, target, &MusicRequest{Prompt: "cinematic strings", DurationSec: cloudInt32Ptr(30), Instrumental: true}, nil); err != nil || len(res.Artifacts) != 1 {
			t.Fatalf("elevenlabs.music json failed: %v", err)
		}
		if res, err := d.GenerateMusic(ctx, target, &MusicRequest{Prompt: "match mood"}, cloudSingleVideoMedia(mediacustody.RoleReference, cloudTestMP4())); err != nil || len(res.Artifacts) != 1 {
			t.Fatalf("elevenlabs.music video-to-music failed: %v", err)
		}
	})

	t.Run("minimax.music", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model":     "music-2.0",
				"base_resp": map[string]any{"status_code": 0},
				"data":      map[string]any{"status": 2, "audio": hex.EncodeToString(mp3Bytes)},
			})
		}))
		defer srv.Close()
		res, err := NewMiniMaxMusicDialect().GenerateMusic(ctx, DialectTarget{ModelID: "music-2.0", Endpoint: srv.URL, APIKey: "mk", AllowLoopback: true}, &MusicRequest{Prompt: "pop ballad", Lyrics: "[verse] hello"}, nil)
		if err != nil || len(res.Artifacts) != 1 {
			t.Fatalf("minimax.music failed: %v", err)
		}
	})

	t.Run("stability.audio_sync_and_async", func(t *testing.T) {
		taskID := strings.Repeat("a", 64)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v2beta/audio/stable-audio-2/text-to-audio":
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = w.Write(mp3Bytes)
			case "/v2beta/audio/stable-audio/audio-to-audio":
				w.WriteHeader(http.StatusAccepted)
				_ = json.NewEncoder(w).Encode(map[string]any{"id": taskID})
			case "/v2beta/audio/results/" + taskID:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write(wavBytes)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		syncDialect := NewStabilityAudioDialect()
		target := DialectTarget{ModelID: "stable-audio-2.5", Endpoint: srv.URL, APIKey: "st-key", AllowLoopback: true}
		if res, err := syncDialect.GenerateMusic(ctx, target, &MusicRequest{Prompt: "drum loop", DurationSec: cloudInt32Ptr(10), Seed: cloudInt64Ptr(42)}, nil); err != nil || len(res.Artifacts) != 1 {
			t.Fatalf("stability.audio sync failed: %v", err)
		}
		asyncDialect := NewStabilityAudioAsyncDialect()
		asyncTarget := DialectTarget{ModelID: "stable-audio-3", Endpoint: srv.URL, APIKey: "st-key", AllowLoopback: true, ConnectorID: "conn-stab-1"}
		receipt, err := asyncDialect.SubmitMusic(ctx, asyncTarget, &MusicRequest{Prompt: "remix", OutputFormat: "wav"}, cloudSingleAudioMedia(mediacustody.RoleReference, "audio/wav", wavBytes))
		if err != nil || receipt == nil || receipt.DialectID != DialectStabilityAudioAsync || receipt.TaskID != taskID {
			t.Fatalf("stability.audio_async submit failed: receipt=%+v err=%v", receipt, err)
		}
		state, obs, err := asyncDialect.ObserveTask(ctx, asyncTarget, receipt)
		if err != nil || state != AsyncTaskStateSucceeded || obs == nil || len(obs.Artifacts) != 1 {
			t.Fatalf("stability.audio_async observe failed: state=%v obs=%+v err=%v", state, obs, err)
		}
		bodies, err := asyncDialect.OpenArtifacts(ctx, asyncTarget, receipt, obs)
		if err != nil || len(bodies) != 1 {
			t.Fatalf("stability.audio_async open artifacts failed: err=%v", err)
		}
	})

	t.Run("loudly.music_unauthenticated_cdn", func(t *testing.T) {
		var cdnLeaked atomic.Bool
		cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("API-KEY") != "" || r.Header.Get("Authorization") != "" {
				cdnLeaked.Store(true)
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer cdn.Close()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("API-KEY") != "ld-secret" || r.URL.Path != "/api/ai/prompt/songs" {
				http.Error(w, "bad loudly req", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":                  "song-1",
				"model":               "VEGA_2",
				"duration":            30,
				"music_file_path_mp3": cdn.URL + "/song.mp3",
			})
		}))
		defer srv.Close()
		res, err := NewLoudlyMusicDialect().GenerateMusic(ctx, DialectTarget{ModelID: "VEGA_2", Endpoint: srv.URL, APIKey: "ld-secret", AllowLoopback: true}, &MusicRequest{Prompt: "jazz trio"}, nil)
		if err != nil || cdnLeaked.Load() || len(res.Artifacts) != 1 {
			t.Fatalf("loudly.music failed: err=%v cdnLeaked=%v", err, cdnLeaked.Load())
		}
	})

	t.Run("mubert.music_pair_auth_and_poll", func(t *testing.T) {
		var pollCount atomic.Int32
		var cdnLeaked atomic.Bool
		cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("customer-id") != "" || r.Header.Get("access-token") != "" || r.Header.Get("Authorization") != "" {
				cdnLeaked.Store(true)
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer cdn.Close()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("customer-id") != "cust-1" || r.Header.Get("access-token") != "tok-1" {
				http.Error(w, "bad mubert headers", http.StatusUnauthorized)
				return
			}
			switch r.Method {
			case http.MethodPost:
				_ = json.NewEncoder(w).Encode(map[string]any{
					"data": map[string]any{
						"id":          "trk-1",
						"generations": []map[string]any{{"session_id": "gen-1", "format": "mp3", "status": "processing"}},
					},
				})
			case http.MethodGet:
				status := "processing"
				audioURL := ""
				if pollCount.Add(1) >= 2 {
					status = "done"
					audioURL = cdn.URL + "/track.mp3"
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"data": map[string]any{
						"id":          "trk-1",
						"generations": []map[string]any{{"session_id": "gen-1", "format": "mp3", "status": status, "url": audioURL}},
					},
				})
			}
		}))
		defer srv.Close()
		pollCtx := WithProviderPollWait(ctx, immediateProviderPollWait)
		res, err := NewMubertMusicDialect().GenerateMusic(pollCtx, DialectTarget{ModelID: "mubert-track", Endpoint: srv.URL, APIKey: "cust-1::tok-1", AllowLoopback: true}, &MusicRequest{Prompt: "focus electro"}, nil)
		if err != nil || cdnLeaked.Load() || len(res.Artifacts) != 1 {
			t.Fatalf("mubert.music failed: err=%v cdnLeaked=%v", err, cdnLeaked.Load())
		}
	})

	t.Run("soundverse.music_v2_and_legacy_reject", func(t *testing.T) {
		d := NewSoundverseMusicDialect()
		if _, err := d.GenerateMusic(ctx, DialectTarget{ModelID: "sv5", Endpoint: "https://api.soundverse.ai", APIKey: "k"}, &MusicRequest{Prompt: "rock"}, nil); err == nil {
			t.Fatal("legacy api.soundverse.ai must be rejected")
		}
		cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer cdn.Close()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == http.MethodPost && r.URL.Path == "/sv5/generate/music":
				w.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(w).Encode(map[string]any{"job_id": "sv-job-1", "status": "queued"})
			case r.Method == http.MethodGet && r.URL.Path == "/sv5/status":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"job_id": "sv-job-1",
					"status": "completed",
					"output": map[string]any{"assets": []map[string]any{{"file_id": "file-sv-1"}}},
				})
			case r.Method == http.MethodGet && r.URL.Path == "/v1/files/file-sv-1/url":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"file_id":    "file-sv-1",
					"url":        cdn.URL + "/sv.mp3",
					"mime_type":  "audio/mpeg",
					"expires_at": time.Now().UTC().Add(time.Hour).Format(time.RFC3339Nano),
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		res, err := d.GenerateMusic(ctx, DialectTarget{ModelID: "sv5", Endpoint: srv.URL, APIKey: "svk", AllowLoopback: true}, &MusicRequest{Prompt: "epic score", Instrumental: true}, nil)
		if err != nil || len(res.Artifacts) != 1 {
			t.Fatalf("soundverse.music failed: %v", err)
		}
	})

	t.Run("elevenlabs.sound_effects", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/sound-generation" || r.Header.Get("xi-api-key") != "xi-key" {
				http.Error(w, "bad sfx req", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3Bytes)
		}))
		defer srv.Close()
		res, err := NewElevenLabsSoundEffectsDialect().GenerateSoundEffect(ctx, DialectTarget{ModelID: "eleven_sfx_v2", Endpoint: srv.URL, APIKey: "xi-key", AllowLoopback: true}, &SoundEffectRequest{
			Prompt:          "thunderclap",
			DurationSec:     cloudFloat32Ptr(3.5),
			PromptInfluence: cloudFloat32Ptr(0.6),
			Loop:            true,
		})
		if err != nil || len(res.Artifacts) != 1 || res.Artifacts[0].GetMimeType() != "audio/mpeg" {
			t.Fatalf("elevenlabs.sound_effects failed: %+v %v", res, err)
		}
	})
}

// ---------------------------------------------------------------------------
// 7. All 3 Realtime Dialects: Zero Raw API Keys in WSConnectPlan + Full Codecs
// ---------------------------------------------------------------------------

func assertWSPlanHasNoSecret(t *testing.T, plan *WSConnectPlan, secret string) {
	t.Helper()
	if strings.Contains(plan.EndpointURL, secret) {
		t.Fatalf("WSConnectPlan.EndpointURL leaked secret: %s", plan.EndpointURL)
	}
	for k, vals := range plan.Headers {
		if isSensitiveAuthHeaderName(k) {
			t.Fatalf("WSConnectPlan.Headers must not contain auth header %q", k)
		}
		for _, v := range vals {
			if strings.Contains(v, secret) {
				t.Fatalf("WSConnectPlan.Headers[%q] leaked secret", k)
			}
		}
	}
}

func TestCloudRealtimeAllThreeDialectsAndZeroSecretHeaders(t *testing.T) {
	ctx := context.Background()
	const secret = "sk-super-secret-do-not-attach"

	t.Run("openai.realtime_ws_openai_xai_dashscope", func(t *testing.T) {
		d := NewOpenAIRealtimeWSDialect()
		cases := []struct {
			name     string
			provider string
			endpoint string
			model    string
			wantPath string
		}{
			{"openai", "openai", "https://api.openai.com/v1", "gpt-realtime-2.1", "/v1/realtime"},
			{"xai", "xai", "https://api.x.ai/v1", "grok-voice-3.0", "/v1/realtime"},
			{"dashscope", "dashscope", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.8-omni-flash-realtime", "/api-ws/v1/realtime"},
		}
		for _, tc := range cases {
			target := DialectTarget{
				Provider: tc.provider,
				ModelID:  tc.model,
				Endpoint: tc.endpoint,
				APIKey:   secret,
				Quirks: &DialectQuirks{
					ExtraHeaders: map[string]string{
						"Authorization":  "Bearer " + secret,
						"OpenAI-Beta":    "realtime=v1",
						"x-goog-api-key": secret,
					},
				},
			}
			plan, err := d.BuildConnectPlan(ctx, target, &RealtimeSessionRequest{
				TurnDetection: runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD,
			})
			if err != nil {
				t.Fatalf("%s BuildConnectPlan: %v", tc.name, err)
			}
			assertWSPlanHasNoSecret(t, plan, secret)
			if plan.Path != tc.wantPath || !plan.ModelQuery || !strings.Contains(plan.EndpointURL, "model="+tc.model) || plan.Headers.Get("OpenAI-Beta") != "realtime=v1" {
				t.Fatalf("%s unexpected plan: %+v", tc.name, plan)
			}

			codec, err := d.NewSessionCodec(target, &RealtimeSessionRequest{
				SystemInstructions: "Be concise.",
				VoiceRef:           "coral",
				TurnDetection:      runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD,
				Tools:              []TextToolDefinition{{Name: "get_weather", Description: "Weather lookup"}},
			})
			if err != nil {
				t.Fatalf("%s NewSessionCodec: %v", tc.name, err)
			}
			defer codec.Close()

			openFrames, err := codec.OpenFrames("sess-1")
			if err != nil || len(openFrames) != 1 || !strings.Contains(string(openFrames[0]), `"session.update"`) {
				t.Fatalf("%s OpenFrames unexpected: %s %v", tc.name, string(bytes.Join(openFrames, nil)), err)
			}
			txtEff, err := codec.EncodeTextInput("sess-1", "hi")
			if err != nil || len(txtEff.OutboundFrames) != 2 {
				t.Fatalf("%s EncodeTextInput failed: %v", tc.name, err)
			}
			audEff, err := codec.EncodeAudioInput("sess-1", []byte{1, 2, 3, 4}, true)
			if err != nil || len(audEff.OutboundFrames) != 2 {
				t.Fatalf("%s EncodeAudioInput failed: %v", tc.name, err)
			}
			// Decode sequence: session.updated -> audio delta -> text delta -> tool call -> response.done.
			evs, err := codec.DecodeFrame([]byte(`{"type":"session.updated"}`))
			if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
				t.Fatalf("%s session.updated decode failed: %+v %v", tc.name, evs, err)
			}
			evs, err = codec.DecodeFrame([]byte(`{"type":"response.output_audio.delta","response_id":"resp-1","delta":"` + base64.StdEncoding.EncodeToString([]byte{1, 2, 3, 4}) + `"}`))
			if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventAudioDelta || len(evs[0].AudioBytes) != 4 {
				t.Fatalf("%s audio delta decode failed: %+v %v", tc.name, evs, err)
			}
			evs, err = codec.DecodeFrame([]byte(`{"type":"response.function_call_arguments.done","response_id":"resp-1","call_id":"call-1","name":"get_weather","arguments":"{\"city\":\"NYC\"}"}`))
			if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventToolCall || evs[0].ToolCall.Name != "get_weather" {
				t.Fatalf("%s tool call decode failed: %+v %v", tc.name, evs, err)
			}
			evs, err = codec.DecodeFrame([]byte(`{"type":"response.done","response":{"id":"resp-1","status":"completed","usage":{"input_tokens":5,"output_tokens":7}}}`))
			if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventTurnCompleted || evs[0].Usage.OutputTokens != 7 {
				t.Fatalf("%s response.done decode failed: %+v %v", tc.name, evs, err)
			}
			// Interrupting a subsequent response sets up native stop confirmation cleanly.
			intEff, err := codec.EncodeInterrupt("sess-1", "resp-2")
			if err != nil || !intEff.AwaitNativeStop || intEff.ResponseKey != "resp-2" {
				t.Fatalf("%s EncodeInterrupt failed: %+v %v", tc.name, intEff, err)
			}
			evs, err = codec.DecodeFrame([]byte(`{"type":"response.done","response":{"id":"resp-2","status":"cancelled"}}`))
			if err != nil || len(evs) != 0 {
				t.Fatalf("%s interrupted response.done should resolve native stop: %+v %v", tc.name, evs, err)
			}
			if waiter, ok := codec.(RealtimeStopWaiter); ok {
				stopRes, waitErr := waiter.WaitNativeStop(ctx, "resp-2")
				if waitErr != nil || stopRes.Status != RealtimeResponseStatusCancelled {
					t.Fatalf("%s WaitNativeStop failed: res=%+v err=%v", tc.name, stopRes, waitErr)
				}
			}
		}
	})

	t.Run("openai.live_ws", func(t *testing.T) {
		d := NewOpenAILiveWSDialect()
		target := DialectTarget{Provider: "openai", ModelID: "gpt-live-1", Endpoint: "https://api.openai.com/v1", APIKey: secret}
		plan, err := d.BuildConnectPlan(ctx, target, nil)
		if err != nil {
			t.Fatalf("openai.live_ws BuildConnectPlan: %v", err)
		}
		assertWSPlanHasNoSecret(t, plan, secret)
		if plan.Path != "/v1/live/sessions" || plan.ModelQuery || strings.Contains(plan.EndpointURL, "model=") {
			t.Fatalf("openai.live_ws unexpected plan: %+v", plan)
		}
		codec, err := d.NewSessionCodec(target, &RealtimeSessionRequest{SystemInstructions: "Live host"})
		if err != nil {
			t.Fatalf("openai.live_ws NewSessionCodec: %v", err)
		}
		defer codec.Close()
		openFrames, err := codec.OpenFrames("live-1")
		if err != nil || len(openFrames) != 1 || !strings.Contains(string(openFrames[0]), `"session.start"`) {
			t.Fatalf("openai.live_ws OpenFrames: %v", err)
		}
		evs, err := codec.DecodeFrame([]byte(`{"type":"session.started","session":{"id":"native-live-1"}}`))
		if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
			t.Fatalf("openai.live_ws session.started: %+v %v", evs, err)
		}
		closeFrame, hasClose, err := codec.CloseFrame("live-1")
		if err != nil || !hasClose || !strings.Contains(string(closeFrame), `"session.close"`) {
			t.Fatalf("openai.live_ws CloseFrame: has=%v err=%v", hasClose, err)
		}
		evs, err = codec.DecodeFrame([]byte(`{"type":"session.closed","reason":"close_requested"}`))
		if err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionClosed {
			t.Fatalf("openai.live_ws session.closed: %+v %v", evs, err)
		}
	})

	t.Run("gemini.bidi_ws", func(t *testing.T) {
		d := NewGeminiBidiWSDialect()
		if d.AuthHeaderName() != "x-goog-api-key" {
			t.Fatalf("gemini.bidi_ws AuthHeaderName = %q, want x-goog-api-key", d.AuthHeaderName())
		}
		target := DialectTarget{
			Provider: "gemini",
			ModelID:  "gemini-4-live",
			Endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
			APIKey:   secret,
		}
		plan, err := d.BuildConnectPlan(ctx, target, nil)
		if err != nil {
			t.Fatalf("gemini.bidi_ws BuildConnectPlan: %v", err)
		}
		assertWSPlanHasNoSecret(t, plan, secret)
		wantPath := "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
		if plan.Path != wantPath || plan.ModelQuery || strings.Contains(plan.EndpointURL, "model=") || !strings.HasSuffix(plan.EndpointURL, wantPath) {
			t.Fatalf("gemini.bidi_ws unexpected plan: %+v", plan)
		}

		codec, err := d.NewSessionCodec(target, &RealtimeSessionRequest{
			SystemInstructions: "Be helpful",
			VoiceRef:           "Aoede",
		})
		if err != nil {
			t.Fatalf("gemini.bidi_ws NewSessionCodec: %v", err)
		}
		defer codec.Close()

		openFrames, err := codec.OpenFrames("gem-1")
		if err != nil || len(openFrames) != 1 {
			t.Fatalf("gemini.bidi_ws OpenFrames failed: %v", err)
		}
		var setupPayload map[string]any
		if err := json.Unmarshal(openFrames[0], &setupPayload); err != nil {
			t.Fatalf("unmarshal gemini setup: %v", err)
		}
		setupObj, _ := setupPayload["setup"].(map[string]any)
		if setupObj["model"] != "models/gemini-4-live" {
			t.Fatalf("gemini setup.model = %v, want models/gemini-4-live", setupObj["model"])
		}

		if evs, err := codec.DecodeFrame([]byte(`{"setupComplete":{}}`)); err != nil || len(evs) != 1 || evs[0].Kind != RealtimeEventSessionOpened {
			t.Fatalf("gemini setupComplete failed: %+v %v", evs, err)
		}
		if eff, err := codec.EncodeAudioInput("gem-1", []byte{1, 2, 3, 4}, true); err != nil || len(eff.OutboundFrames) != 2 {
			t.Fatalf("gemini EncodeAudioInput failed: %v", err)
		}
		if eff, err := codec.EncodeTextInput("gem-1", "hello"); err != nil || len(eff.OutboundFrames) != 1 {
			t.Fatalf("gemini EncodeTextInput failed: %v", err)
		}
		serverFrame := `{"serverContent":{"outputTranscription":{"text":"hi"},"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + base64.StdEncoding.EncodeToString([]byte{5, 6, 7, 8}) + `"}}]},"turnComplete":true}}`
		evs, err := codec.DecodeFrame([]byte(serverFrame))
		if err != nil || len(evs) != 3 || evs[0].Kind != RealtimeEventTranscriptDelta || evs[1].Kind != RealtimeEventAudioDelta || evs[2].Kind != RealtimeEventTurnCompleted {
			t.Fatalf("gemini serverContent decode failed: %+v %v", evs, err)
		}
	})
}

func TestOpenAIRealtimeResponseDoneProjectsStatusDetailsError(t *testing.T) {
	d := NewOpenAIRealtimeWSDialect()
	target := DialectTarget{
		Provider: "openai",
		ModelID:  "gpt-realtime-2.1",
		Endpoint: "https://api.openai.com/v1",
		APIKey:   "sk-test-secret",
	}
	codec, err := d.NewSessionCodec(target, &RealtimeSessionRequest{})
	if err != nil {
		t.Fatalf("NewSessionCodec: %v", err)
	}
	defer codec.Close()

	tests := []struct {
		name       string
		frame      string
		wantReason runtimev1.ReasonCode
		wantCode   string
		wantMsg    string
	}{
		{
			name:       "failed_with_rate_limit_error",
			frame:      `{"type":"response.done","response":{"id":"resp-fail-1","status":"failed","status_details":{"type":"failed","error":{"type":"rate_limit_error","code":"rate_limit_exceeded","message":"Rate limit hit for Bearer sk-secret-token-123"}}}}`,
			wantReason: runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
			wantCode:   "rate_limit_exceeded",
			wantMsg:    "Rate limit hit for Bearer [REDACTED]",
		},
		{
			name:       "incomplete_with_invalid_request_error",
			frame:      `{"type":"response.done","response":{"id":"resp-inc-1","status":"incomplete","status_details":{"type":"incomplete","reason":"content_filter","error":{"type":"invalid_request_error","code":"invalid_value","message":"Response rejected by safety filter"}}}}`,
			wantReason: runtimev1.ReasonCode_AI_INPUT_INVALID,
			wantCode:   "invalid_value",
			wantMsg:    "Response rejected by safety filter",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			evs, err := codec.DecodeFrame([]byte(tc.frame))
			if err != nil {
				t.Fatalf("DecodeFrame: %v", err)
			}
			if len(evs) != 1 {
				t.Fatalf("len(evs) = %d, want 1", len(evs))
			}
			ev := evs[0]
			if ev.Kind != RealtimeEventTurnCompleted || ev.ResponseStatus != RealtimeResponseStatusFailed {
				t.Fatalf("unexpected terminal event kind/status: %+v", ev)
			}
			if ev.FailureReason != tc.wantReason {
				t.Fatalf("FailureReason = %v, want %v", ev.FailureReason, tc.wantReason)
			}
			if ev.Diagnostic == nil {
				t.Fatal("expected projected Diagnostic on failed/incomplete response.done")
			}
			if ev.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine ||
				ev.Diagnostic.Dialect != DialectOpenAIRealtimeWS ||
				ev.Diagnostic.UpstreamCode != tc.wantCode ||
				ev.Diagnostic.UpstreamMessage != tc.wantMsg {
				t.Fatalf("unexpected Diagnostic: %+v", ev.Diagnostic)
			}
		})
	}
}
