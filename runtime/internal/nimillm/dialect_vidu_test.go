package nimillm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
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
		w.Write([]byte(`{"task_id":"fixture-1","state":"created"}`))
	})
	mux.HandleFunc("GET /ent/v2/tasks/fixture-1/creations", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{"state":"processing","progress":99}`)) })
	mux.HandleFunc("POST /ent/v2/tasks/fixture-1/cancel", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{"code":400,"reason":"BadRequest"}`)) })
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
