package ai

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/structpb"
)

func baseScenarioJobRequest() *runtimev1.SubmitScenarioJobRequest {
	return &runtimev1.SubmitScenarioJobRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "nimi.desktop",
			SubjectUserId: "user-1",
		},
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
	}
}

func TestScenarioJobPaymentRequiredIsDistinctFromRateLimit(t *testing.T) {
	for _, tc := range []struct {
		statusCode int
		want       string
	}{
		{402, "provider payment required (HTTP 402): check the provider API account billing and credit balance"},
		{429, "provider rate limit reached"},
	} {
		err := nimillm.MapProviderHTTPError(tc.statusCode, map[string]any{"detail": "private provider response"})
		if got := sanitizeScenarioJobReasonDetail(err, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED); got != tc.want {
			t.Errorf("HTTP %d: got %q", tc.statusCode, got)
		}
	}
}

func TestGeminiImageJobRetainsSafeFailureReason(t *testing.T) {
	dialect, err := connector.CloudDialectRegistry().ResolveImage(nimillm.DialectGeminiImages)
	if err != nil || dialect == nil {
		t.Fatalf("resolve gemini.image dialect: %v", err)
	}
	for _, tc := range []struct {
		response string
		reason   runtimev1.ReasonCode
		detail   string
	}{
		{`{"candidates":[{"finishReason":"NO_IMAGE","finishMessage":"private text"}]}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID, "finishReason=NO_IMAGE"},
		{`{"candidates":[{"finishReason":"MAX_TOKENS"}]}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID, "finishReason=MAX_TOKENS"},
		{`{"candidates":[{"finishReason":"IMAGE_SAFETY"}]}`, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, "finishReason=IMAGE_SAFETY"},
		{`{"promptFeedback":{"blockReason":"SAFETY","blockReasonMessage":"private text"}}`, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, "blockReason=SAFETY"},
		{`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"private text"}]}}]}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID, "no final image"},
		{`{"candidates":[{"finishReason":"private text"}]}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID, "no recognized finish reason"},
		{`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"inlineData":{"image_base64":"bm90LXBuZw=="}}]}}]}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID, "unreadable image data"},
		{`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"inlineData":{"mimeType":"image/png","data":"bm90LXBuZw=="}}]}}]}`, runtimev1.ReasonCode_AI_OUTPUT_INVALID, "image could not be decoded"},
	} {
		t.Run(tc.detail, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprint(w, tc.response)
			}))
			defer server.Close()
			_, err := dialect.GenerateImage(context.Background(), nimillm.DialectTarget{
				Provider:      "gemini",
				ModelID:       "gemini-3-pro-image",
				Endpoint:      server.URL,
				APIKey:        "test",
				AllowLoopback: true,
				Quirks:        connector.DialectQuirksForTarget("gemini", nimillm.DialectGeminiImages, "gemini-3-pro-image", nil),
			}, &nimillm.ImageRequest{Prompt: "test"}, nil)
			reason := reasonCodeFromMediaError(err)
			detail := sanitizeScenarioJobReasonDetail(err, reason)
			job := &runtimev1.ScenarioJob{Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED, ReasonCode: reason, ReasonDetail: detail, Diagnostic: scenarioJobDiagnostic(err, reason)}
			if err := prepareFailedScenarioJobProjection(job); err != nil || reason != tc.reason {
				t.Fatalf("terminal job reason=%s want=%s detail=%q projection error=%v", reason, tc.reason, job.GetReasonDetail(), err)
			}
		})
	}
}

func TestValidateCloudNativeResultUsesDialectOutputSurfaceForLayeredSVG(t *testing.T) {
	req := baseScenarioJobRequest()
	req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE
	req.Spec = &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "logo", OutputFormat: "svg"},
		},
	}
	reqRaw, err := protojson.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	targetRaw, err := protojson.Marshal(&runtimev1.CloudModelTarget{
		Provider:    "gemini",
		ModelId:     "gemini-nano-banana-3",
		WireDialect: nimillm.DialectGeminiImages,
	})
	if err != nil {
		t.Fatal(err)
	}
	resolver, err := catalog.NewResolver(catalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	row := connector.MatchCloudCatalogModel(connector.ConnectorRecord{Provider: "gemini"}, resolver, "", aicapabilities.ImageGenerate, "gemini-nano-banana-3", nimillm.DialectGeminiImages)
	assembly := &cloudResolvedAssembly{
		CapabilityContract: aicapabilities.ImageGenerate,
		CloudTarget:        targetRaw,
		Request:            reqRaw,
		Quirks:             connector.DialectQuirksForTarget("gemini", nimillm.DialectGeminiImages, "gemini-nano-banana-3", row),
	}
	job := &runtimev1.ScenarioJob{
		JobId:             "job-svg",
		ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		RouteDecision:     runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
	}
	primary := &runtimev1.ScenarioArtifact{ArtifactId: "job-svg-result-1", MimeType: "image/svg+xml", SizeBytes: 64, Sha256: strings.Repeat("a", 64), ArtifactRole: runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY}
	preview := &runtimev1.ScenarioArtifact{ArtifactId: "job-svg-result-2", MimeType: "image/png", SizeBytes: 128, Sha256: strings.Repeat("b", 64), ArtifactRole: runtimev1.ArtifactRole_ARTIFACT_ROLE_PREVIEW}
	if err := validateCloudNativeResult(&scenarioJobRecord{
		job:           job,
		cloudAssembly: assembly,
		nativeResult:  &nimillm.AsyncTaskObservation{State: nimillm.AsyncTaskStateSucceeded, Artifacts: []*runtimev1.ScenarioArtifact{primary, preview}},
	}); err != nil {
		t.Fatalf("valid paired layered SVG result was rejected: %v", err)
	}
	if err := validateCloudNativeResult(&scenarioJobRecord{
		job:           job,
		cloudAssembly: assembly,
		nativeResult:  &nimillm.AsyncTaskObservation{State: nimillm.AsyncTaskStateSucceeded, Artifacts: []*runtimev1.ScenarioArtifact{primary}},
	}); err == nil {
		t.Fatal("incomplete single-artifact layered SVG result was accepted")
	}
}

func TestSanitizeScenarioJobReasonDetail_DropsProviderBodyForUnavailable(t *testing.T) {
	const providerMarker = "provider-body-marker"
	err := grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, grpcerr.ReasonOptions{
		Message: "provider request failed",
		Metadata: map[string]string{
			"provider_message": providerMarker,
		},
	})
	if got := sanitizeScenarioJobReasonDetail(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE); got == "" || strings.Contains(got, providerMarker) {
		t.Fatalf("provider body leaked through stable reason detail: %q", got)
	}
}

func TestSanitizeScenarioJobReasonDetail_LocalSpeechReasonsIgnoreTransportText(t *testing.T) {
	const transportDetail = "legacy failure"
	for _, reasonCode := range []runtimev1.ReasonCode{
		runtimev1.ReasonCode_AI_LOCAL_SPEECH_DOWNLOAD_CONFIRMATION_REQUIRED,
		runtimev1.ReasonCode_AI_LOCAL_SPEECH_BUNDLE_DEGRADED,
	} {
		got := sanitizeScenarioJobReasonDetail(status.Error(codes.FailedPrecondition, transportDetail), reasonCode)
		if got == "" || strings.Contains(got, transportDetail) {
			t.Fatalf("transport text leaked for structured reason %v: %q", reasonCode, got)
		}
	}
}

func TestSanitizeScenarioJobReasonDetail_ContentMismatchUsesLocalRecoveryMeaning(t *testing.T) {
	const privatePath = "D:/private/models/model.gguf"
	got := sanitizeScenarioJobReasonDetail(status.Error(codes.FailedPrecondition, privatePath), runtimev1.ReasonCode_AI_LOCAL_EXECUTION_CONTENT_MISMATCH)
	if got != "local model content changed and must be verified again" || strings.Contains(got, privatePath) {
		t.Fatalf("content mismatch detail = %q", got)
	}
}

func TestScenarioJobReasonMetadata_DropsProviderBodyWithoutStructuredRecoveryMetadata(t *testing.T) {
	err := grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, grpcerr.ReasonOptions{
		Message: "provider request failed",
		Metadata: map[string]string{
			"provider_message": "provider-body-marker",
		},
	})
	out := scenarioJobReasonMetadata(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	if out == nil {
		t.Fatal("expected structured recovery metadata")
	}
	values := out.AsMap()
	if got := values["action_hint"]; got != "inspect_reason_code_and_retry_with_corrected_request" {
		t.Fatalf("unexpected action_hint: %#v", got)
	}
	if _, exists := values["retryable"]; exists {
		t.Fatalf("unexpected retryable metadata: %#v", values)
	}
	if _, exists := values["provider_message"]; exists {
		t.Fatalf("provider body must not be projected into scenario job metadata: %#v", values)
	}
}

func TestScenarioJobReasonMetadata_DropsProviderBodyForRateLimited(t *testing.T) {
	const providerMarker = "provider-body-marker"
	err := grpcerr.WithReasonCodeOptions(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, grpcerr.ReasonOptions{
		Message: "provider task failed",
		Metadata: map[string]string{
			"provider_message": providerMarker,
		},
	})
	if got := sanitizeScenarioJobReasonDetail(err, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED); got == "" || strings.Contains(got, providerMarker) {
		t.Fatalf("provider body leaked through stable reason detail: %q", got)
	}
	out := scenarioJobReasonMetadata(err, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED)
	if out == nil {
		t.Fatal("expected structured recovery metadata")
	}
	values := out.AsMap()
	if got := values["action_hint"]; got != "inspect_reason_code_and_retry_with_corrected_request" {
		t.Fatalf("unexpected action_hint: %#v", got)
	}
	if _, exists := values["retryable"]; exists {
		t.Fatalf("unexpected retryable metadata: %#v", values)
	}
	if _, exists := values["provider_message"]; exists {
		t.Fatalf("provider body must not be projected into scenario job metadata: %#v", values)
	}
}

func TestScenarioJobReasonMetadata_DropsCredentialBearingProviderMessage(t *testing.T) {
	const secret = "provider-secret-value"
	err := grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, grpcerr.ReasonOptions{
		ActionHint: "check_provider_endpoint",
		Message:    "provider request failed",
		Metadata: map[string]string{
			"provider_message": "https://provider.invalid/v1?api_key=" + secret,
		},
	})
	out := scenarioJobReasonMetadata(err, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	if out == nil {
		t.Fatal("expected safe structured recovery metadata")
	}
	values := out.AsMap()
	if _, exists := values["provider_message"]; exists {
		t.Fatalf("credential-bearing provider_message must be dropped: %#v", values)
	}
	if got := values["action_hint"]; got != "check_provider_endpoint" {
		t.Fatalf("expected safe action_hint, got %#v", got)
	}
}

func TestValidateSubmitScenarioAsyncJobRequest(t *testing.T) {
	t.Run("image valid", func(t *testing.T) {
		req := baseScenarioJobRequest()
		req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE
		req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cat", N: testInt32(1)}}}
		if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("image invalid n", func(t *testing.T) {
		req := baseScenarioJobRequest()
		req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE
		req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "cat", N: testInt32(99)}}}
		err := validateSubmitScenarioAsyncJobRequest(req)
		reason, _ := grpcerr.ExtractReasonCode(err)
		if reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("unexpected reason: %v", reason)
		}
	})

	t.Run("video valid t2v", func(t *testing.T) {
		req := baseScenarioJobRequest()
		req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE
		req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
			Prompt:  "a running cat",
			Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
			Options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(4), Ratio: "16:9"},
		}}}
		if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("video valid multimodal reference inputs", func(t *testing.T) {
		req := baseScenarioJobRequest()
		req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE
		req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "fruit tea",
			Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/ref.png"),
				mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_VIDEO, "https://example.com/ref.mp4"),
				mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://example.com/ref.mp3"),
			},
			Options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(11), Ratio: "16:9"},
		}}}
		if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("video invalid mode", func(t *testing.T) {
		spec := &runtimev1.VideoGenerateScenarioSpec{Mode: runtimev1.VideoMode_VIDEO_MODE_UNSPECIFIED}
		err := validateVideoGenerateScenarioSpec(spec)
		reason, _ := grpcerr.ExtractReasonCode(err)
		if reason != runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID {
			t.Fatalf("unexpected reason: %v", reason)
		}
	})

	t.Run("stt valid artifact input", func(t *testing.T) {
		req := baseScenarioJobRequest()
		req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE
		req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "art-audio-1"),
			},
		}}}
		if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("stt invalid speaker count", func(t *testing.T) {
		req := baseScenarioJobRequest()
		req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE
		req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
			SpeakerCount: testInt32(100),
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://example.com/a.wav"),
			},
		}}}
		err := validateSubmitScenarioAsyncJobRequest(req)
		reason, _ := grpcerr.ExtractReasonCode(err)
		if reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("unexpected reason: %v", reason)
		}
	})

}

func TestTranscriptionAudioSourceHelpers(t *testing.T) {
	if hasTranscriptionAudioSource(nil) {
		t.Fatalf("nil spec should be false")
	}
	if !hasTranscriptionAudioSource(&runtimev1.SpeechTranscribeScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://example.com/a.wav"),
		},
	}) {
		t.Fatalf("https input source should be true")
	}
	if !hasTranscriptionAudioSource(&runtimev1.SpeechTranscribeScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "art-audio-1"),
		},
	}) {
		t.Fatalf("artifact input source should be true")
	}
}

func TestScenarioJobIdempotencyHelpers(t *testing.T) {
	req := baseScenarioJobRequest()
	req.IdempotencyKey = "idem-1"
	req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE
	req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "p"}}}

	scope1, err := buildScenarioJobIdempotencyScope(context.Background(), req)
	if err != nil || scope1 == "" {
		t.Fatalf("expected non-empty scope, err=%v scope=%q", err, scope1)
	}
	scope2, err := buildScenarioJobIdempotencyScope(context.Background(), req)
	if err != nil || scope2 != scope1 {
		t.Fatalf("idempotency scope should be stable: %q vs %q err=%v", scope1, scope2, err)
	}

	hash, err := hashSubmitScenarioSpec(req)
	if err != nil || hash == "" {
		t.Fatalf("hash should be non-empty, err=%v", err)
	}

}

func TestMediaRoutingHelpers(t *testing.T) {
	resolveDialect := func(capability, provider string) string {
		dialect, _ := connector.ResolveProviderWireDialect(provider, capability, "")
		return dialect
	}
	if got := resolveDialect(aicapabilities.VideoGenerate, "volcengine"); got != nimillm.DialectVolcengineArkVideo {
		t.Fatalf("unexpected adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioSynthesize, "dashscope"); got != nimillm.DialectDashScopeTTS {
		t.Fatalf("unexpected adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioTranscribe, "dashscope"); got != nimillm.DialectDashScopeASR {
		t.Fatalf("unexpected dashscope stt adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioTranscribe, "gemini"); got != nimillm.DialectGeminiTranscribe {
		t.Fatalf("unexpected gemini stt adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioTranscribe, "glm"); got != nimillm.DialectOpenAIAudioTranscriptions {
		t.Fatalf("unexpected glm stt adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioTranscribe, "openai"); got != nimillm.DialectOpenAIAudioTranscriptions {
		t.Fatalf("unexpected openai stt adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.MusicGenerate, "stability"); got != nimillm.DialectStabilityAudio {
		t.Fatalf("unexpected stability music adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.MusicGenerate, "soundverse"); got != nimillm.DialectSoundverseMusic {
		t.Fatalf("unexpected soundverse music adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.MusicGenerate, "mubert"); got != nimillm.DialectMubertMusic {
		t.Fatalf("unexpected mubert music adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.MusicGenerate, "loudly"); got != nimillm.DialectLoudlyMusic {
		t.Fatalf("unexpected loudly music adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioTranscribe, "groq"); got != nimillm.DialectOpenAIAudioTranscriptions {
		t.Fatalf("unexpected groq stt adapter: %s", got)
	}
	if got := resolveDialect(aicapabilities.AudioSynthesize, "groq"); got != nimillm.DialectOpenAIAudioSpeech {
		t.Fatalf("unexpected groq tts adapter: %s", got)
	}

	if got := stringSliceToAny([]string{"  a ", "", "b"}); len(got) != 2 {
		t.Fatalf("unexpected trimmed slice length: %d", len(got))
	}
	if got := stringSliceToAny([]string{"", "  "}); got != nil {
		t.Fatalf("expected nil for empty trimmed values")
	}

	if !supportsTTSCapability([]string{"text.generate", "audio.synthesize"}) {
		t.Fatalf("tts capability should be detected from audio.synthesize")
	}
	if supportsTTSCapability([]string{"text.generate", "image.generate"}) {
		t.Fatalf("tts capability should be false for non-tts capabilities")
	}

	models := []nimillm.ProbeModel{{ModelID: "gpt-4o"}, {ModelID: "gpt-4o-mini@latest"}}
	if resolved, ok := findProbeModelID(models, "gpt-4o"); !ok || resolved != "gpt-4o" {
		t.Fatalf("findProbeModelID exact mismatch: ok=%v resolved=%q", ok, resolved)
	}
	if resolved, ok := findProbeModelID(models, "gpt-4o-mini"); ok || resolved != "" {
		t.Fatalf("findProbeModelID must reject version/base fallback: ok=%v resolved=%q", ok, resolved)
	}
	voiceCatalog, err := catalog.NewResolver(catalog.ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}
	if resolved, ok := resolveConnectorTTSModelID(models, "qwen3-tts-flash", "dashscope", voiceCatalog); !ok || resolved != "qwen3-tts-flash" {
		t.Fatalf("resolveConnectorTTSModelID catalog fallback mismatch: ok=%v resolved=%q", ok, resolved)
	}
	if resolved, ok := resolveConnectorTTSModelID(models, "qwen3-tts-non-existent", "dashscope", voiceCatalog); ok || resolved != "" {
		t.Fatalf("resolveConnectorTTSModelID should reject missing catalog model: ok=%v resolved=%q", ok, resolved)
	}

	req := baseScenarioJobRequest()
	req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE
	req.Extensions = []*runtimev1.ScenarioExtension{
		{
			Namespace: "nimi.scenario.image.request",
			Payload: mustStructPB(t, map[string]any{
				"quality_hint": "high",
			}),
		},
	}
	extracted := extractScenarioExtensions(req)
	if extracted == nil {
		t.Fatalf("extractScenarioExtensions should return the scenario namespace payload")
	}
	if got := extracted.GetFields()["quality_hint"].GetStringValue(); got != "high" {
		t.Fatalf("unexpected extracted extension payload: %q", got)
	}
}

func TestScenarioJobFailureLogPreservesSafeStructuredDiagnostics(t *testing.T) {
	var logs strings.Builder
	svc := newTestService(slog.New(slog.NewTextHandler(&logs, nil)))
	const secret = "provider-secret-marker"
	effective := &cloudMediaEffectiveInputs{
		request: &runtimev1.SubmitScenarioJobRequest{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		},
		traceID: "trace-safe-log",
	}

	svc.finishScenarioAsyncJobFailure(
		context.Background(),
		"missing-job-for-log-test",
		effective,
		status.Error(codes.Internal, "Authorization: Bearer "+secret),
	)

	output := logs.String()
	if strings.Contains(output, secret) || strings.Contains(output, "Authorization") {
		t.Fatalf("scenario job failure log leaked provider credential: %s", output)
	}
	for _, expected := range []string{"reason_code=AI_PROVIDER_UNAVAILABLE", "trace_id=trace-safe-log", "message=\"provider request failed\""} {
		if !strings.Contains(output, expected) {
			t.Fatalf("scenario job failure log missing %q: %s", expected, output)
		}
	}
}

func TestScenarioAsyncJobCancellationClearsFailureMetadata(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)))
	const jobID = "scenario-async-canceled"
	created := svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId:             jobID,
		ScenarioType:      runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		ExecutionMode:     runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Status:            runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
		TraceId:           "trace-canceled",
	}, func() {})
	if created == nil {
		t.Fatal("create ScenarioJob")
	}
	err := grpcerr.WithReasonCodeOptions(codes.Canceled, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, grpcerr.ReasonOptions{
		ActionHint: "retry_provider_request",
		Retryable:  testBool(true),
	})
	if _, ok, err := svc.scenarioJobs.requestCancel(jobID, "explicit owner cancel"); err != nil || !ok {
		t.Fatalf("owner cancel: %v", err)
	}
	svc.finishScenarioAsyncJobFailure(context.Background(), jobID, nil, err)
	terminal, ok := svc.scenarioJobs.get(jobID)
	if !ok {
		t.Fatal("get canceled ScenarioJob")
	}
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		t.Fatalf("status=%s, want CANCELED", terminal.GetStatus())
	}
	if terminal.GetDiagnostic() != nil {
		t.Fatalf("canceled ScenarioJob diagnostic=%+v, want nil", terminal.GetDiagnostic())
	}
}

func TestReasonCodeFromMediaErrorAndVoiceRef(t *testing.T) {
	if got := reasonCodeFromMediaError(nil); got != runtimev1.ReasonCode_ACTION_EXECUTED {
		t.Fatalf("unexpected nil-error reason: %v", got)
	}
	if got := reasonCodeFromMediaError(grpcerr.WithReasonCode(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND)); got != runtimev1.ReasonCode_AI_MODEL_NOT_FOUND {
		t.Fatalf("unexpected grpcerr reason: %v", got)
	}
	if got := reasonCodeFromMediaError(status.Error(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED.String())); got != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("unexpected message-mapped reason: %v", got)
	}
	if got := reasonCodeFromMediaError(status.Error(codes.DeadlineExceeded, "timeout")); got != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
		t.Fatalf("unexpected deadline reason: %v", got)
	}
	if got := reasonCodeFromMediaError(status.Error(codes.ResourceExhausted, "balance")); got != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
		t.Fatalf("unexpected resource exhausted reason: %v", got)
	}
	if got := reasonCodeFromMediaError(status.Error(codes.Canceled, "cancel")); got != runtimev1.ReasonCode_ACTION_EXECUTED {
		t.Fatalf("unexpected canceled reason: %v", got)
	}
	const credentialMarker = "provider-secret-marker"
	if got := sanitizeScenarioJobReasonDetail(status.Error(codes.InvalidArgument, "https://secret.invalid/path?api_key="+credentialMarker), runtimev1.ReasonCode_AI_INPUT_INVALID); got == "" || strings.Contains(got, credentialMarker) {
		t.Fatalf("credential marker leaked through reason detail: %q", got)
	}
	const providerMarker = "provider-rate-marker"
	if got := sanitizeScenarioJobReasonDetail(status.Error(codes.ResourceExhausted, providerMarker), runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED); got == "" || strings.Contains(got, providerMarker) {
		t.Fatalf("provider marker leaked through rate-limit reason detail: %q", got)
	}

	spec := &runtimev1.SpeechSynthesizeScenarioSpec{VoiceRef: &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF, Reference: &runtimev1.VoiceReference_ProviderVoiceRef{ProviderVoiceRef: "voice-1"}}}
	if got := resolveScenarioVoiceRef(spec); got != "voice-1" {
		t.Fatalf("unexpected provider voice ref: %q", got)
	}
	spec.VoiceRef = &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "preset-1"}}
	if got := resolveScenarioVoiceRef(spec); got != "preset-1" {
		t.Fatalf("unexpected preset voice ref: %q", got)
	}
	spec.VoiceRef = &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET, Reference: &runtimev1.VoiceReference_VoiceAssetId{VoiceAssetId: "asset-1"}}
	if got := resolveScenarioVoiceRef(spec); got != "asset-1" {
		t.Fatalf("unexpected asset voice ref: %q", got)
	}
	if got := resolveScenarioVoiceRef(nil); got != "" {
		t.Fatalf("nil spec should resolve empty voice ref")
	}
}

func TestResolveSynthesizeSpeechSpecVoiceRefRejectsExpiredVoiceAsset(t *testing.T) {
	svc := newTestService(slog.New(slog.NewTextHandler(io.Discard, nil)), Config{})
	const assetID = "voice-asset-expired"
	svc.voiceAssets.assets[assetID] = &runtimev1.VoiceAsset{
		VoiceAssetId:     assetID,
		AppId:            "nimi.desktop",
		SubjectUserId:    "user-1",
		Provider:         "dashscope",
		TargetModelId:    "dashscope/qwen3-tts-vc",
		ProviderVoiceRef: "dashscope-provider-voice-ref",
		Persistence:      runtimev1.VoiceAssetPersistence_VOICE_ASSET_PERSISTENCE_PROVIDER_PERSISTENT,
		Status:           runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_EXPIRED,
	}
	target := runtimeAgentVoiceAssetTestTarget("connector-expired")
	svc.voiceAssets.targets[assetID] = target
	ctx := context.Background()

	_, err := svc.resolveSynthesizeSpeechSpecVoiceRefForTarget(ctx, &runtimev1.ScenarioRequestHead{
		AppId:         "nimi.desktop",
		SubjectUserId: "user-1",
	}, target, &runtimev1.SpeechSynthesizeScenarioSpec{
		Text: "should not synthesize with expired voice asset",
		VoiceRef: &runtimev1.VoiceReference{
			Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET,
			Reference: &runtimev1.VoiceReference_VoiceAssetId{
				VoiceAssetId: assetID,
			},
		},
	})
	if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expired voice asset resolve code=%v err=%v, want FailedPrecondition", status.Code(err), err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_VOICE_ASSET_EXPIRED {
		t.Fatalf("expired voice asset reason=%v ok=%v err=%v, want AI_VOICE_ASSET_EXPIRED", reason, ok, err)
	}
}

func init() {
	// Compile-time guard for timeout constants to ensure tests cover helper defaults.
	_ = []time.Duration{defaultGenerateTimeout, defaultTextGenerateJobTimeout, defaultGenerateImageTimeout, defaultGenerateVideoTimeout, defaultSynthesizeTimeout, defaultTranscribeTimeout}
}

func mustStructPB(t *testing.T, values map[string]any) *structpb.Struct {
	t.Helper()
	out, err := structpb.NewStruct(values)
	if err != nil {
		t.Fatalf("structpb.NewStruct: %v", err)
	}
	return out
}

func TestImageBackgroundDefaultsReachWireRequest(t *testing.T) {
	defaults, err := structpb.NewStruct(map[string]any{"background": "transparent", "output_format": "png"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ requested, expected string }{{"", "transparent"}, {"opaque", "opaque"}} {
		spec := &runtimev1.ImageGenerateScenarioSpec{Prompt: "portrait", Background: tc.requested}
		if err := applyCloudImageDefaults(spec, defaults); err != nil {
			t.Fatal(err)
		}
		if req := buildCloudImageRequest(spec); req.Background != tc.expected || req.OutputFormat != "png" {
			t.Fatalf("wire options = %v", req)
		}
	}
	spec := &runtimev1.ImageGenerateScenarioSpec{Prompt: "portrait", OutputFormat: "jpeg"}
	if reason, _ := grpcerr.ExtractReasonCode(applyCloudImageDefaults(spec, defaults)); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("default transparency with JPEG: %v", reason)
	}
}

func TestOpenAITransparentOutputRejectedBeforeJob(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("incompatible image output reached the provider")
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-2.6-flare", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
	ctx := bindImageTargetForTest(t, f, cloudModelTargetForDescriptor(f.descriptor, "image.generate"))
	for _, format := range []string{"svg", "gif"} {
		resp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "portrait", Background: "transparent", OutputFormat: format,
			}},
		})
		reason, _ := grpcerr.ExtractReasonCode(err)
		if resp.GetJob() != nil || status.Code(err) != codes.InvalidArgument || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Errorf("%s with transparency should fail before job creation or SVG author lookup, got job=%v, error=%v", format, resp.GetJob() != nil, err)
		}
	}
}
