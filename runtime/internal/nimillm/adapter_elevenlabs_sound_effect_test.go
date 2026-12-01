package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
)

func TestElevenLabsSoundEffect(t *testing.T) {
	audio, err := os.ReadFile("testdata/tone-24k.mp3")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		output []byte
		valid  bool
	}{
		{"complete", audio, true}, {"invalid", []byte("not audio"), false}, {"empty", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.Path != "/v1/sound-generation" || r.URL.Query().Get("output_format") != "mp3_44100_128" || r.Header.Get("xi-api-key") != "test-key" {
					t.Error("wrong request")
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				if body["text"] != "雨落在木窗上" || body["model_id"] != "eleven_text_to_sound_v2" || body["duration_seconds"] != 1.5 || body["prompt_influence"] != 0.0 || body["loop"] != true {
					t.Errorf("unexpected sound effect request %v", body)
				}
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = w.Write(tc.output)
			}))
			defer server.Close()
			spec := &runtimev1.SoundEffectGenerateScenarioSpec{Prompt: "雨落在木窗上", DurationSeconds: proto.Float64(1.5), PromptInfluence: proto.Float64(0), Loop: true}
			req := &runtimev1.SubmitScenarioJobRequest{ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SoundEffectGenerate{SoundEffectGenerate: spec}}}
			cfg := MediaAdapterConfig{BaseURL: server.URL, APIKey: "test-key", AllowLoopbackEndpoint: true}
			result, usage, _, err := executeElevenLabsSoundEffect(context.Background(), cfg, req, "eleven_text_to_sound_v2")
			if !tc.valid {
				if err == nil || len(result) > 0 {
					t.Fatal("invalid audio published")
				}
				return
			}
			if err != nil || len(result) != 1 || usage != nil || !bytes.Equal(audio, result[0].GetBytes()) {
				t.Fatalf("sound effect result error: %v", err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			if _, _, _, err := executeElevenLabsSoundEffect(ctx, cfg, req, "eleven_text_to_sound_v2"); err == nil {
				t.Fatal("cancelled generation succeeded")
			}
		})
	}
}
