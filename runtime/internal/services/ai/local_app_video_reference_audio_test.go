package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/proto"
)

// This exercises the real Local App owner, Cloud composition and HTTP mapping.
// The provider is a test server: reaching it does not prove video generation.
func TestLocalAppWanT2VReferenceAudioReachesProvider(t *testing.T) {
	for _, tc := range []struct {
		name, prompt, audioURL, wantPrompt string
	}{
		{name: "top-level only", prompt: "A short harbor scene.", wantPrompt: "A short harbor scene."},
		{name: "top-level and reference audio", prompt: "A short harbor scene.", audioURL: "https://media.example.test/reference.mp3", wantPrompt: "A short harbor scene."},
		{name: "multiline prompt and audio", prompt: "A short harbor scene.\nAt sunset.", audioURL: "https://media.example.test/reference.mp3", wantPrompt: "A short harbor scene.\nAt sunset."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requests := make(chan map[string]any, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != "/api/v1/services/aigc/video-generation/video-synthesis" {
					http.NotFound(w, r)
					return
				}
				var payload map[string]any
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Errorf("decode provider request: %v", err)
				}
				select {
				case requests <- payload:
				default:
					t.Error("provider media rejection was retried")
				}
				// A provider-side media rejection must remain a failed Job.
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"code":"InvalidParameter","message":"reference audio is outside the provider media limits"}`))
			}))
			defer server.Close()

			fixture := newManagedCloudScenarioTestFixture(t, "dashscope", "wan3.0-video", server.URL, Config{AllowLoopbackEndpoint: true})
			intent := &runtimev1.AIConfigCapabilityIntent{
				CapabilityContract: "video.generate",
				Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: fixture.connectorID,
					Target:       cloudModelTargetForDescriptor(fixture.descriptor, "video.generate"),
				}},
			}
			if err := overwriteAIConfigStoreForTest(context.Background(), fixture.service.aiConfigStore, "user-001", appAIConfig("nimi.realm-world-studio", intent)); err != nil {
				t.Fatal(err)
			}
			ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
				AccountID: "user-001", AppID: "nimi.realm-world-studio", RegisteredAppSubject: "protected-world-studio",
				Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
				OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
			})
			var inputs []*runtimev1.MediaInputItem
			if tc.audioURL != "" {
				inputs = append(inputs, mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, tc.audioURL))
			}
			request := &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
					Mode: runtimev1.VideoMode_VIDEO_MODE_T2V, Prompt: tc.prompt, Inputs: inputs,
					Options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(4), Resolution: "720p", Ratio: "16:9"},
				}},
			}
			original := proto.Clone(request)
			response, err := fixture.service.SubmitLocalAppScenarioJob(ctx, request)
			if err != nil {
				t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
			}
			if !proto.Equal(request, original) {
				t.Fatal("normalization mutated the caller request")
			}
			decision, _ := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
			decision.Operation = accountservice.LocalAppOperationScenarioJobGet
			decision.OperationCapability = localappop.AppOperationIDScenarioJobGet
			getCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
			var job *runtimev1.LocalAppScenarioJob
			deadline := time.Now().Add(3 * time.Second)
			for time.Now().Before(deadline) {
				result, err := fixture.service.GetLocalAppScenarioJob(getCtx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: response.GetJob().GetJobId()})
				if err != nil {
					t.Fatalf("GetLocalAppScenarioJob: %v", err)
				}
				job = result.GetJob()
				if isTerminalScenarioJobStatus(job.GetStatus()) {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED || len(job.GetArtifacts()) != 0 {
				t.Fatalf("provider media rejection became a positive result: %v", job)
			}
			select {
			case payload := <-requests:
				input, ok := payload["input"].(map[string]any)
				if !ok || input["prompt"] != tc.wantPrompt {
					t.Fatalf("provider input = %#v", payload["input"])
				}
				if tc.audioURL == "" {
					if _, exists := input["audio_url"]; exists {
						t.Fatal("text-only request acquired an audio input")
					}
				} else if input["audio_url"] != tc.audioURL {
					t.Fatalf("audio_url = %v, want the admitted reference", input["audio_url"])
				}
			default:
				t.Fatalf("request never reached the provider: %v", job)
			}
		})
	}
}

func TestVideoReferenceAudioRetainsModeAndCatalogAdmission(t *testing.T) {
	for _, tc := range []struct {
		name       string
		mode       runtimev1.VideoMode
		audioCount int
		noPrompt   bool
		wrongRole  bool
		image      bool
		provider   string
		model      string
		options    *runtimev1.VideoGenerationOptions
		want       runtimev1.ReasonCode
	}{
		{name: "Wan declares one audio", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, audioCount: 1},
		{name: "Wan minimum seed", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, options: &runtimev1.VideoGenerationOptions{Seed: testInt64(0)}},
		{name: "Wan maximum seed", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, options: &runtimev1.VideoGenerationOptions{Seed: testInt64(2147483647)}},
		{name: "Wan explicit zero duration", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(0)}, want: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
		{name: "Wan explicit unsupported camera control", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, options: &runtimev1.VideoGenerationOptions{CameraFixed: testBool(false)}, want: runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
		{name: "audio does not supply the prompt", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, audioCount: 1, noPrompt: true, want: runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID},
		{name: "audio role must be reference audio", mode: runtimev1.VideoMode_VIDEO_MODE_T2V, audioCount: 1, wrongRole: true, want: runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID},
		{name: "first frame remains required", mode: runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME, audioCount: 1, want: runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID},
		{name: "first and last frames remain required", mode: runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_LAST, audioCount: 1, want: runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID},
		{name: "default model reference image remains required", mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE, audioCount: 0, want: runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec := &runtimev1.VideoGenerateScenarioSpec{Mode: tc.mode, Options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(4)}}
			if tc.options != nil {
				spec.Options = tc.options
			}
			if !tc.noPrompt {
				spec.Prompt = "A harbor."
			}
			for range tc.audioCount {
				role := runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE
				if tc.wrongRole {
					role = runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK
				}
				spec.Inputs = append(spec.Inputs, mediaInputHTTPS(role, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://media.example.test/reference.mp3"))
			}
			if tc.image {
				spec.Inputs = append(spec.Inputs, mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://media.example.test/reference.png"))
			}
			provider := tc.provider
			if provider == "" {
				provider = "dashscope"
			}
			err := validateVideoGenerateScenarioSpec(spec)
			if err == nil {
				dialectID, ok := connector.ResolveProviderWireDialect(provider, aicapabilities.VideoGenerate, "")
				if !ok {
					t.Fatalf("no video wire dialect for provider %q", provider)
				}
				dialect, derr := connector.CloudDialectRegistry().ResolveVideo(dialectID)
				if derr != nil || dialect == nil {
					t.Fatalf("resolve video dialect %q: %v", dialectID, derr)
				}
				surface := dialect.Surface(connector.DialectQuirksForTarget(provider, dialectID, "", nil))
				err = validateCloudVideoSpecAgainstSurface(surface, spec)
			}
			if tc.want == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
				if err != nil {
					t.Fatal(err)
				}
			} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.want {
				t.Fatalf("reason = %v, want %v; error = %v", reason, tc.want, err)
			}
		})
	}
}
