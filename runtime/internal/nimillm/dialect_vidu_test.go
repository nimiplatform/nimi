package nimillm

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

func TestViduOfflineVoiceOutlivesTheSessionUntilExpiry(t *testing.T) {
	offline := (&viduVoiceDialect{}).HandlePolicy()
	live := (&viduVoiceDialect{live: true}).HandlePolicy()
	if offline.Lifetime != VoiceHandleLifetimePersistent || offline.DefaultTTL != 168*time.Hour || offline.SupportsInspect || offline.SupportsDelete {
		t.Fatalf("offline voice retention: %+v", offline)
	}
	if live.Lifetime != VoiceHandleLifetimePersistent || live.DefaultTTL != 0 || !live.SupportsInspect || !live.SupportsDelete {
		t.Fatalf("live voice retention: %+v", live)
	}
}

func TestViduConnectorUsesAuthenticatedCreditRead(t *testing.T) {
	p := NewCloudProvider(CloudConfig{AllowLoopbackEndpoint: true})
	body := `{"remains":[]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/ent/v2/credits" || r.Header.Get("Authorization") != "Token test-credit-read" {
			t.Error("unexpected Vidu connection check")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	if err := p.ProbeConnector(context.Background(), "vidu", server.URL, "test-credit-read", nil); err != nil {
		t.Fatal(err)
	}
	body = `{}`
	if err := p.ProbeConnector(context.Background(), "vidu", server.URL, "test-credit-read", nil); err == nil {
		t.Fatal("unrecognized upstream response passed the connection check")
	}
}

func TestViduSoundEffectTimingAndCancellation(t *testing.T) {
	var submitted []struct {
		From   float64 `json:"from"`
		To     float64 `json:"to"`
		Prompt string  `json:"prompt"`
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /ent/v2/timing2audio", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Token fixture" {
			t.Error("missing Token authentication")
		}
		var body struct {
			Timing   json.RawMessage `json:"timing_prompts"`
			Duration float64         `json:"duration"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Duration != 3 || json.Unmarshal(body.Timing, &submitted) != nil {
			t.Error("invalid timed request")
		}
		_, _ = w.Write([]byte(`{"task_id":"fixture-1","state":"created"}`))
	})
	mux.HandleFunc("GET /ent/v2/tasks/fixture-1/creations", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":"processing","progress":99}`))
	})
	mux.HandleFunc("POST /ent/v2/tasks/fixture-1/cancel", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":400,"reason":"BadRequest"}`))
	})
	s := httptest.NewServer(mux)
	defer s.Close()
	driver := newViduSoundEffectDialect()
	target := DialectTarget{Provider: "vidu", ModelID: "audio1.0", Endpoint: s.URL, APIKey: "fixture", AllowLoopback: true}
	duration := float32(3)
	receipt, err := driver.SubmitSoundEffect(context.Background(), target, &SoundEffectRequest{DurationSec: &duration, TimingCues: []*runtimev1.SoundEffectTimingCue{{StartSeconds: 0, EndSeconds: 2, Prompt: "rain"}, {StartSeconds: 1, EndSeconds: 3, Prompt: "footsteps"}}})
	if err != nil {
		t.Fatal(err)
	}
	if len(submitted) != 2 || submitted[1].From != 1 || submitted[0].To != 2 {
		t.Fatal("timing cues lost")
	}
	state, _, err := driver.ObserveTask(context.Background(), target, receipt)
	if err != nil || state != AsyncTaskStateRunning {
		t.Fatal("invalid pending observation", err)
	}
	outcome, err := driver.CancelTask(context.Background(), target, receipt)
	if err != nil || outcome != ProviderTaskCleanupNotCancelable {
		t.Fatal("provider refused cancellation", outcome, err)
	}
}

func TestViduTTSAsyncFailurePreservesUpstreamDiagnostic(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /ent/v2/audio-tts", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"task_id":"voice-123","state":"processing"}`))
	})
	mux.HandleFunc("GET /ent/v2/tasks/voice-123/creations", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":"failed","err_code":"VoiceNotAvailable"}`))
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	target := DialectTarget{Provider: "vidu", ModelID: "speech-test", Endpoint: server.URL, APIKey: "fixture", AllowLoopback: true}
	_, err := newViduSpeechDialect().Synthesize(context.Background(), target, &SpeechRequest{Text: "Hello", VoiceRef: "voice"}, nil)
	diagnostic, ok := aidiagnostic.Extract(err)
	if !ok || diagnostic.Layer != aidiagnostic.UpstreamOrEngine || diagnostic.UpstreamCode != "VoiceNotAvailable" {
		t.Fatalf("unexpected polling diagnostic: %+v %v", diagnostic, err)
	}
	t.Logf("poll failure retained %s (%s)", diagnostic.Layer, diagnostic.UpstreamCode)
}

func makeMinimalTestMP4(width, height uint32, handler string, rotated90 bool) []byte {
	box := func(kind string, payload []byte) []byte {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, uint32(8+len(payload)))
		buf.WriteString(kind)
		buf.Write(payload)
		return buf.Bytes()
	}
	ftyp := box("ftyp", []byte("isom\x00\x00\x02\x00isommp41"))
	tkhdBody := make([]byte, 84)
	if rotated90 {
		// 90° clockwise matrix: a=0, b=0x00010000, c=0xffff0000, d=0
		binary.BigEndian.PutUint32(tkhdBody[44:48], 0x00010000)
		binary.BigEndian.PutUint32(tkhdBody[52:56], 0xffff0000)
	} else {
		binary.BigEndian.PutUint32(tkhdBody[40:44], 0x00010000)
		binary.BigEndian.PutUint32(tkhdBody[56:60], 0x00010000)
	}
	binary.BigEndian.PutUint32(tkhdBody[76:80], width<<16)
	binary.BigEndian.PutUint32(tkhdBody[80:84], height<<16)
	hdlrBody := make([]byte, 24)
	copy(hdlrBody[8:12], handler)
	trak := box("trak", append(box("tkhd", tkhdBody), box("mdia", box("hdlr", hdlrBody))...))
	moov := box("moov", trak)
	return append(append(ftyp, moov...), box("mdat", []byte{1, 2, 3, 4})...)
}

func TestInspectDialectVideoBytesExtractsMP4DimensionsAndRejectsAudioOnly(t *testing.T) {
	landscape := makeMinimalTestMP4(1920, 1080, "vide", false)
	mime, w, h, err := inspectDialectVideoBytes(ViduUpscaleDialectID, landscape)
	if err != nil || mime != "video/mp4" || w != 1920 || h != 1080 {
		t.Fatalf("landscape MP4 = (%q, %dx%d, %v)", mime, w, h, err)
	}
	portrait := makeMinimalTestMP4(1920, 1080, "vide", true)
	mime, w, h, err = inspectDialectVideoBytes(ViduUpscaleDialectID, portrait)
	if err != nil || mime != "video/mp4" || w != 1080 || h != 1920 {
		t.Fatalf("rotated portrait MP4 = (%q, %dx%d, %v)", mime, w, h, err)
	}
	for name, invalid := range map[string][]byte{
		"audio-only":      makeMinimalTestMP4(0, 0, "soun", false),
		"missing moov":    landscape[:24],
		"missing handler": makeMinimalTestMP4(1920, 1080, "", false),
	} {
		if _, _, _, err := inspectDialectVideoBytes(ViduUpscaleDialectID, invalid); err == nil {
			t.Errorf("accepted MP4 with %s", name)
		}
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(landscape)
	}))
	defer server.Close()
	driver := newViduUpscaleDialect()
	target := DialectTarget{Provider: "vidu", ModelID: "upscale-new", Endpoint: server.URL, APIKey: "fixture", AllowLoopback: true}
	receipt, err := buildDialectAsyncReceipt(driver, target, "up-1", viduQueryPath, driver.mime, driver.maxBytes, nil)
	if err != nil {
		t.Fatal(err)
	}
	obs := &AsyncTaskObservation{
		State:        AsyncTaskStateSucceeded,
		Artifacts:    []*runtimev1.ScenarioArtifact{{ArtifactId: "up-1-0", MimeType: "video/mp4"}},
		ArtifactURIs: map[string]string{"up-1-0": server.URL + "/output.mp4"},
	}
	bodies, err := driver.OpenArtifacts(context.Background(), target, receipt, obs)
	if err != nil || len(bodies) != 1 || obs.Artifacts[0].GetWidth() != 1920 || obs.Artifacts[0].GetHeight() != 1080 {
		t.Fatalf("upscale artifact geometry = %dx%d err=%v", obs.Artifacts[0].GetWidth(), obs.Artifacts[0].GetHeight(), err)
	}
}
