package ai

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func requireRealMusicTestFFmpeg(t *testing.T) (string, string) {
	t.Helper()
	codec := os.Getenv("NIMI_TEST_FFMPEG_DIR")
	if codec == "" {
		t.Skip("exact engineering codec fixture not supplied")
	}
	ffmpeg, ffprobe := filepath.Join(codec, "ffmpeg"), filepath.Join(codec, "ffprobe")
	if runtime.GOOS == "windows" {
		ffmpeg += ".exe"
		ffprobe += ".exe"
	}
	return ffmpeg, ffprobe
}

func makeRealMusicTestAudio(t *testing.T, ffmpeg, format string) []byte {
	t.Helper()
	file := filepath.Join(t.TempDir(), "tone."+format)
	if raw, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "1", "-ac", "2", file).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg %s: %v %s", format, err, raw)
	}
	audio, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return audio
}

func runOmittedDurationCloudMusicJob(
	t *testing.T,
	provider string,
	model string,
	endpoint string,
	cfg Config,
	ffmpeg string,
	ffprobe string,
) (*runtimev1.ScenarioJob, *scenarioJobStore) {
	t.Helper()
	f := newManagedCloudScenarioTestFixture(t, provider, model, endpoint, cfg)
	var err error
	f.service.canonicalAudio, err = audiomedia.New(ffmpeg, ffprobe)
	if err != nil {
		t.Fatal(err)
	}
	f.service.localMusicStagingRoot = t.TempDir()
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	f.service.scenarioJobs = store
	bodies, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetRuntimeArtifactStore(bodies)
	owner := scenarioJobUserContext("app-1", "user-001")
	submitted, err := f.service.SubmitScenarioJob(
		withCloudScenarioTestIntent(owner, aicapabilities.MusicGenerate, f.targetRef),
		&runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-001"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
			Spec: &runtimev1.ScenarioSpec{
				Spec: &runtimev1.ScenarioSpec_MusicGenerate{
					MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{
						Prompt:          "calm ambient cue",
						DurationSeconds: 0,
					},
				},
			},
		},
	)
	if err != nil {
		t.Fatalf("%s/%s SubmitScenarioJob(duration=0) failed: %v", provider, model, err)
	}
	jobID := submitted.GetJob().GetJobId()
	var terminal *runtimev1.ScenarioJob
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := f.service.GetScenarioJob(owner, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatal(err)
		}
		terminal = resp.GetJob()
		if isTerminalScenarioJobStatus(terminal.GetStatus()) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if terminal == nil || terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("%s/%s omitted-duration job did not complete: %+v", provider, model, terminal)
	}
	if err := validateMusicGenerationResult(terminal); err != nil {
		t.Fatalf("%s/%s invalid music result: %v", provider, model, err)
	}
	return terminal, store
}

func TestMubertOmittedDurationFreezesDefaultAndSucceeds(t *testing.T) {
	ffmpeg, ffprobe := requireRealMusicTestFFmpeg(t)
	mp3 := makeRealMusicTestAudio(t, ffmpeg, "mp3")
	var gotDuration atomic.Int32
	var endpoint string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/public/tracks":
			var body struct {
				Duration int32 `json:"duration"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			gotDuration.Store(body.Duration)
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprint(w, `{"data":{"id":"track-1","generations":[{"session_id":"gen-1","format":"mp3","status":"processing"}]}}`)
		case "/public/tracks/track-1":
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"data":{"id":"track-1","generations":[{"session_id":"gen-1","format":"mp3","status":"done","url":"%s/result.mp3"}]}}`, endpoint)
		case "/result.mp3":
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	endpoint = srv.URL

	job, _ := runOmittedDurationCloudMusicJob(t, "mubert", "mubert-track-v3", endpoint, Config{
		AllowLoopbackEndpoint: true,
		CloudProviders:        map[string]nimillm.ProviderCredentials{"mubert": {APIKey: "customer::token"}},
	}, ffmpeg, ffprobe)
	if gotDuration.Load() != 30 {
		t.Fatalf("mubert omitted duration sent %d, want 30", gotDuration.Load())
	}
	if dur := job.GetMusicGeneration().GetAudioInfo().GetDurationMs(); dur < 900 || dur > 1200 {
		t.Fatalf("mubert unexpected measured duration: %d", dur)
	}
}

func TestStabilityOmittedDurationFreezesDefaultAndSucceeds(t *testing.T) {
	ffmpeg, ffprobe := requireRealMusicTestFFmpeg(t)
	mp3 := makeRealMusicTestAudio(t, ffmpeg, "mp3")
	wav := makeRealMusicTestAudio(t, ffmpeg, "wav")
	taskID := strings.Repeat("d", 64)

	for _, tc := range []struct {
		model       string
		wantAsync   bool
		wantDialect string
		wantPost    string
	}{
		{model: "stable-audio-2", wantAsync: false, wantDialect: nimillm.DialectStabilityAudio, wantPost: "/v2beta/audio/stable-audio-2/text-to-audio"},
		{model: "stable-audio-2.5", wantAsync: false, wantDialect: nimillm.DialectStabilityAudio, wantPost: "/v2beta/audio/stable-audio-2/text-to-audio"},
		{model: "stable-audio-3", wantAsync: true, wantDialect: nimillm.DialectStabilityAudioAsync, wantPost: "/v2beta/audio/stable-audio/text-to-audio"},
	} {
		t.Run(tc.model, func(t *testing.T) {
			var gotDuration atomic.Value
			var gotPostPath atomic.Value
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodPost {
					gotPostPath.Store(r.URL.Path)
					if err := r.ParseMultipartForm(1 << 20); err != nil {
						t.Error(err)
						return
					}
					defer func() { _ = r.MultipartForm.RemoveAll() }()
					gotDuration.Store(r.FormValue("duration"))
					if tc.wantAsync {
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(http.StatusAccepted)
						_ = json.NewEncoder(w).Encode(map[string]string{"id": taskID})
						return
					}
					w.Header().Set("Content-Type", "audio/mpeg")
					w.Header().Set("finish-reason", "SUCCESS")
					w.Header().Set("seed", "12345")
					_, _ = w.Write(mp3)
					return
				}
				if r.Method == http.MethodGet && r.URL.Path == "/v2beta/audio/results/"+taskID {
					w.Header().Set("Content-Type", "audio/wav")
					w.Header().Set("finish-reason", "SUCCESS")
					w.Header().Set("seed", "12345")
					_, _ = w.Write(wav)
					return
				}
				http.NotFound(w, r)
			}))
			defer srv.Close()

			job, store := runOmittedDurationCloudMusicJob(t, "stability", tc.model, srv.URL, Config{
				AllowLoopbackEndpoint: true,
				CloudProviders:        map[string]nimillm.ProviderCredentials{"stability": {APIKey: "fixture"}},
			}, ffmpeg, ffprobe)
			if got := fmt.Sprint(gotPostPath.Load()); got != tc.wantPost {
				t.Fatalf("%s POST path = %q, want %q", tc.model, got, tc.wantPost)
			}
			if got := fmt.Sprint(gotDuration.Load()); got != "30" {
				t.Fatalf("%s omitted duration sent %q, want \"30\"", tc.model, got)
			}
			receipt := store.originalNativeReceipt(job.GetJobId())
			if tc.wantAsync {
				if receipt == nil || receipt.DialectID != tc.wantDialect {
					t.Fatalf("%s receipt dialect = %+v, want %q", tc.model, receipt, tc.wantDialect)
				}
			} else if receipt != nil {
				t.Fatalf("%s sync dialect unexpectedly persisted async receipt: %+v", tc.model, receipt)
			}
		})
	}
}

func TestLoudlyOmittedDurationFreezesDefaultAndSucceeds(t *testing.T) {
	ffmpeg, ffprobe := requireRealMusicTestFFmpeg(t)
	mp3 := makeRealMusicTestAudio(t, ffmpeg, "mp3")
	var gotDuration atomic.Value
	var endpoint string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/ai/prompt/songs":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
				return
			}
			defer func() { _ = r.MultipartForm.RemoveAll() }()
			gotDuration.Store(r.FormValue("duration"))
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":                  "song-1",
				"model":               "VEGA_2",
				"duration":            1000,
				"music_file_path_mp3": endpoint + "/result.mp3",
			})
		case "/result.mp3":
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(mp3)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	endpoint = srv.URL

	runOmittedDurationCloudMusicJob(t, "loudly", "VEGA_2", endpoint, Config{AllowLoopbackEndpoint: true}, ffmpeg, ffprobe)
	if got := fmt.Sprint(gotDuration.Load()); got != "30" {
		t.Fatalf("loudly omitted duration sent %q, want \"30\"", got)
	}
}

func TestSoundverseAndMiniMaxOmittedDurationFreezeCeilingAndSucceed(t *testing.T) {
	ffmpeg, ffprobe := requireRealMusicTestFFmpeg(t)
	mp3 := makeRealMusicTestAudio(t, ffmpeg, "mp3")

	t.Run("soundverse", func(t *testing.T) {
		var sawDurationField atomic.Bool
		var endpoint string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v7/generate/song":
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				if _, ok := body["duration"]; ok {
					sawDurationField.Store(true)
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusCreated)
				_, _ = fmt.Fprint(w, `{"job_id":"job-1","status":"queued"}`)
			case "/v7/status":
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprint(w, `{"job_id":"job-1","status":"completed","output":{"assets":[{"file_id":"file-1"}]}}`)
			case "/v1/files/file-1/url":
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"file_id":    "file-1",
					"mime_type":  "audio/mpeg",
					"url":        endpoint + "/signed.mp3",
					"expires_at": time.Now().Add(time.Minute).UTC().Format(time.RFC3339),
				})
			case "/signed.mp3":
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = w.Write(mp3)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		endpoint = srv.URL

		runOmittedDurationCloudMusicJob(t, "soundverse", "v7", endpoint, Config{AllowLoopbackEndpoint: true}, ffmpeg, ffprobe)
		if sawDurationField.Load() {
			t.Fatal("soundverse must not send duration on wire")
		}
	})

	t.Run("minimax", func(t *testing.T) {
		var sawDurationField atomic.Bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/music_generation" {
				http.NotFound(w, r)
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, ok := body["duration"]; ok {
				sawDurationField.Store(true)
			}
			if _, ok := body["duration_seconds"]; ok {
				sawDurationField.Store(true)
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model":     "music-3.0",
				"base_resp": map[string]any{"status_code": 0},
				"data": map[string]any{
					"status": 2,
					"audio":  hex.EncodeToString(mp3),
				},
			})
		}))
		defer srv.Close()

		runOmittedDurationCloudMusicJob(t, "minimax", "music-3.0", srv.URL+"/v1", Config{AllowLoopbackEndpoint: true}, ffmpeg, ffprobe)
		if sawDurationField.Load() {
			t.Fatal("minimax must not send duration on wire")
		}
	})
}

func TestElevenLabsOmittedDurationFreezesAndSendsProfileDefault30s(t *testing.T) {
	ffmpeg, ffprobe := requireRealMusicTestFFmpeg(t)
	mp3 := makeRealMusicTestAudio(t, ffmpeg, "mp3")

	profile := connector.ProjectCloudCapabilityProfile(
		"elevenlabs",
		aicapabilities.MusicGenerate,
		"music_v2",
		nimillm.DialectElevenLabsMusic,
		runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED,
		nil,
		nil,
	)
	musicProfile := profile.GetMusic()
	if musicProfile == nil || musicProfile.GetDefaultDurationSeconds() != 30 || musicProfile.GetMaxDurationSeconds() != 300 {
		t.Fatalf("unexpected elevenlabs.music profile: %+v", musicProfile)
	}

	var gotLengthMS atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/music" {
			http.NotFound(w, r)
			return
		}
		var body struct {
			MusicLengthMS int64 `json:"music_length_ms"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		gotLengthMS.Store(body.MusicLengthMS)
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(mp3)
	}))
	defer srv.Close()

	runOmittedDurationCloudMusicJob(t, "elevenlabs", "music_v2", srv.URL, Config{AllowLoopbackEndpoint: true}, ffmpeg, ffprobe)
	if got := gotLengthMS.Load(); got != 30000 {
		t.Fatalf("elevenlabs omitted duration sent music_length_ms=%d, want 30000 (NOT 600000)", got)
	}
}
