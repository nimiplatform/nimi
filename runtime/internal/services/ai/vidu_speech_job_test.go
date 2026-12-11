package ai

import (
	"encoding/json"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestViduSpeechJobAdoptsSignedOutput(t *testing.T) {
	sample, err := os.ReadFile("../../nimillm/testdata/tone-24k.mp3")
	if err != nil {
		t.Fatal(err)
	}
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("Connector credential reached the output origin")
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(sample)
	}))
	defer cdn.Close()
	create := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ent/v2/audio-tts" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "voice-test", "state": "success", "file_url": cdn.URL + "/speech.mp3?sig=fixture", "credits": 10})
	}))
	defer create.Close()
	f := newManagedCloudScenarioTestFixture(t, "vidu", "audio-tts", create.URL, Config{AllowLoopbackEndpoint: true})
	ctx := withCloudScenarioTestIntent(scenarioJobUserContext("app-1", "user-001"), "audio.synthesize", f.targetRef)
	result, err := f.service.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{Head: &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-001"}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Test speech.", VoiceRef: &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "sample"}}}}}})
	if err != nil {
		t.Fatal(err)
	}
	job := waitVoiceWorkflowExecutionForTest(t, f.service, result.GetJob().GetJobId())
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.GetArtifacts()) != 1 {
		t.Fatalf("status=%s reason=%s detail=%s", job.GetStatus(), job.GetReasonCode(), job.GetReasonDetail())
	}
	if job.Artifacts[0].MimeType != "audio/mpeg" {
		t.Fatalf("unexpected MIME %s", job.Artifacts[0].MimeType)
	}
}
