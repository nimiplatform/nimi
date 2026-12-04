package capabilitydriver

import (
	"net/http"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestSpaitialStandardUsesExactWorldDriverWithoutHQFallback(t *testing.T) {
	driver, target := cloudMediaDriverTarget(t, "spaitial", "echo-2", "world.generate")
	request := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE,
		Spec:         &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_WorldGenerate{WorldGenerate: &runtimev1.WorldGenerateScenarioSpec{TextPrompt: "A reading room."}}},
	}
	mapped, err := driver.MapRequest(target, request, nil, CloudMediaStreamNone)
	if err != nil || mapped.Adapter() != CloudMediaAdapterSpaitialNative || mapped.ProviderModelID() != "echo-2" {
		t.Fatalf("Standard world mapping: %+v err=%v", mapped, err)
	}
	for _, model := range []string{"default", "echo-hq", "Echo 2 (HQ)"} {
		bad, _ := structpb.NewStruct(map[string]any{"provider": "spaitial", "providerModelId": model, "remoteModelCatalogId": "catalog-unadmitted"})
		_, err = driver.ValidateTarget(Identity{ImplementationID: "cloud.world.generate.spaitial", DriverID: "nimi.runtime.driver.spaitial", DriverDialect: "provider/media-v1"}, bad, "world.generate")
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MODEL_NOT_FOUND {
			t.Fatalf("unadmitted target %s must be rejected: %v", model, err)
		}
	}
}

func TestDashScopeFiniteASRCapturesExactTransport(t *testing.T) {
	for _, model := range []string{"qwen-audio-3.0-asr-flash-streaming", "fun-asr-realtime", "fun-asr-realtime-2026-02-28", "fun-asr-realtime-2025-09-15"} {
		driver, target := cloudMediaDriverTarget(t, "dashscope", model, "audio.transcribe")
		request := &runtimev1.SubmitScenarioJobRequest{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
				MimeType: "audio/wav", Timestamps: testBool(true),
				AudioSource: &runtimev1.SpeechTranscriptionAudioSource{Source: &runtimev1.SpeechTranscriptionAudioSource_AudioBytes{AudioBytes: []byte("audio")}},
			}}},
		}
		mapped, err := driver.MapRequest(target, request, nil, CloudMediaStreamNone)
		if err != nil || mapped.Adapter() != "dashscope_finite_asr_adapter" || mapped.ProviderModelID() != model {
			t.Fatalf("exact ASR mapping %s: %+v %v", model, mapped, err)
		}
		request.GetSpec().GetSpeechTranscribe().Diarization = testBool(true)
		if _, err := driver.MapRequest(target, request, nil, CloudMediaStreamNone); err == nil {
			t.Fatal("finite ASR accepted unsupported diarization")
		}
	}
}

func TestApplyCloudMediaDefaultsExplicitZeroOverridesDefaults(t *testing.T) {
	request := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "image", N: testInt32(0), Seed: testInt64(0),
		}}},
	}
	defaults, _ := structpb.NewStruct(map[string]any{"n": 3.0, "seed": 19.0})
	if err := applyCloudMediaDefaults(request, defaults); err != nil {
		t.Fatalf("applyCloudMediaDefaults: %v", err)
	}
	spec := request.GetSpec().GetImageGenerate()
	if spec.N == nil || spec.Seed == nil || spec.GetN() != 0 || spec.GetSeed() != 0 {
		t.Fatalf("explicit zero values were replaced by defaults: %+v", spec)
	}

	transcribe := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
			Timestamps: testBool(false), Diarization: testBool(false), SpeakerCount: testInt32(0),
		}}},
	}
	transcribeDefaults, _ := structpb.NewStruct(map[string]any{"timestamps": true, "diarization": true, "speaker_count": 2.0})
	if err := applyCloudMediaDefaults(transcribe, transcribeDefaults); err != nil {
		t.Fatalf("applyCloudMediaDefaults(STT): %v", err)
	}
	stt := transcribe.GetSpec().GetSpeechTranscribe()
	if stt.Timestamps == nil || stt.Diarization == nil || stt.SpeakerCount == nil ||
		stt.GetTimestamps() || stt.GetDiarization() || stt.GetSpeakerCount() != 0 {
		t.Fatalf("explicit false/zero values were replaced by defaults: %+v", stt)
	}
}

func TestCloudMediaDriverReasonNormalizationTables(t *testing.T) {
	cases := []struct {
		capability string
		status     int
		want       runtimev1.ReasonCode
	}{
		{"audio.synthesize", http.StatusUnauthorized, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED},
		{"audio.synthesize", http.StatusForbidden, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED},
		{"audio.synthesize", http.StatusTooManyRequests, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED},
		{"audio.synthesize", http.StatusBadRequest, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
		{"audio.synthesize", http.StatusUnprocessableEntity, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
		{"audio.synthesize", http.StatusInternalServerError, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL},
		{"audio.synthesize", http.StatusServiceUnavailable, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL},
		{"audio.synthesize", http.StatusGatewayTimeout, runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT},
		{"audio.synthesize", http.StatusNotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND},
		{"audio.synthesize", http.StatusUnsupportedMediaType, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
		{"audio.transcribe", http.StatusBadRequest, runtimev1.ReasonCode_AI_INPUT_INVALID},
		{"image.generate", http.StatusUnprocessableEntity, runtimev1.ReasonCode_AI_INPUT_INVALID},
		{"voice.create", http.StatusBadRequest, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID},
	}
	for _, tc := range cases {
		if got := CloudMediaReasonForHTTPStatus(tc.capability, tc.status); got != tc.want {
			t.Errorf("%s HTTP %d reason=%s, want=%s", tc.capability, tc.status, got, tc.want)
		}
	}
}

func TestCloudMediaDriverHTTPStatusOverridesGenericProviderClassification(t *testing.T) {
	driver, target := cloudMediaDriverTarget(t, "dashscope", "qwen3-tts-vc", "audio.synthesize")
	transportErr := grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, grpcerr.ReasonOptions{
		Metadata: map[string]string{"provider_http_status": "503"},
	})
	normalized := driver.NormalizeReason(target, transportErr)
	if reason, ok := grpcerr.ExtractReasonCode(normalized); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_INTERNAL {
		t.Fatalf("503 normalized reason=%v present=%v err=%v", reason, ok, normalized)
	}
	optionAware := grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{
		Metadata: map[string]string{"provider_http_status": "503"},
	})
	normalized = driver.NormalizeReason(target, optionAware)
	if reason, ok := grpcerr.ExtractReasonCode(normalized); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("body-aware 503 reason=%v present=%v err=%v", reason, ok, normalized)
	}

	bodyAware := grpcerr.WithReasonCodeOptions(codes.NotFound, runtimev1.ReasonCode_AI_MODEL_NOT_FOUND, grpcerr.ReasonOptions{
		Metadata: map[string]string{"provider_http_status": "400"},
	})
	normalized = driver.NormalizeReason(target, bodyAware)
	if reason, ok := grpcerr.ExtractReasonCode(normalized); !ok || reason != runtimev1.ReasonCode_AI_MODEL_NOT_FOUND {
		t.Fatalf("body-aware 400 reason=%v present=%v err=%v", reason, ok, normalized)
	}
}

func TestCloudMediaDriverMapsDefaultsAndKeepsCaptureImmutable(t *testing.T) {
	driver, target := cloudMediaDriverTarget(t, "openai", "gpt-image-1.5", "image.generate")
	request := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "captured image",
		}}},
	}
	defaults, _ := structpb.NewStruct(map[string]any{"size": "1024x1024", "n": 1.0, "quality": "high"})
	mapped, err := driver.MapRequest(target, request, defaults, CloudMediaStreamNone)
	if err != nil {
		t.Fatalf("MapRequest: %v", err)
	}
	request.GetSpec().GetImageGenerate().Prompt = "mutated"
	defaults.Fields["size"] = structpb.NewStringValue("1x1")
	got := mapped.Request().GetSpec().GetImageGenerate()
	if got.GetPrompt() != "captured image" || got.GetSize() != "1024x1024" || got.GetN() != 1 || got.GetQuality() != "high" {
		t.Fatalf("mapped request mutated or defaults missing: %+v", got)
	}
	if mapped.Adapter() != CloudMediaAdapterOpenAIImages {
		t.Fatalf("adapter=%q", mapped.Adapter())
	}
	unsupported, _ := structpb.NewStruct(map[string]any{"model": "must-not-be-a-default"})
	if _, err := driver.MapRequest(target, request, unsupported, CloudMediaStreamNone); cloudInvocationKind(err) != CloudInvocationFailureTarget {
		t.Fatalf("Driver must classify unsupported default field as target config error, got kind=%q err=%v", cloudInvocationKind(err), err)
	}
	invalidType, _ := structpb.NewStruct(map[string]any{"n": "not-an-integer"})
	if _, err := driver.MapRequest(target, request, invalidType, CloudMediaStreamNone); cloudInvocationKind(err) != CloudInvocationFailureTarget {
		t.Fatalf("Driver must classify invalid default value as target config error, got kind=%q err=%v", cloudInvocationKind(err), err)
	}
	unsupportedScenarioReq := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_UNSPECIFIED,
	}
	if err := applyCloudMediaDefaults(unsupportedScenarioReq, defaults); cloudInvocationKind(err) != CloudInvocationFailureTarget {
		t.Fatalf("applyCloudMediaDefaults must classify unsupported scenario defaults as target config error, got kind=%q err=%v", cloudInvocationKind(err), err)
	}
}

func TestCloudVoiceWorkflowDriverMapsRequestAndNormalizesResponse(t *testing.T) {
	driver, target := cloudMediaDriverTarget(t, "dashscope", "qwen3-tts-vc", "voice.create")
	request := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VoiceCreate{VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
			TargetModelId: "qwen3-tts-vc",
			Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: &runtimev1.VoiceV2VInput{
				ReferenceAudioBytes: []byte("voice"), ReferenceAudioMime: "audio/wav", LanguageHints: []string{"zh"},
			}},
		}}},
	}
	mapped, err := driver.MapVoiceWorkflowRequest(target, request, nil, CloudVoiceWorkflowConfig{
		WorkflowType: "reference_audio", WorkflowModelID: "qwen-voice-enrollment", CatalogModelID: "qwen3-tts-vc",
	})
	if err != nil {
		t.Fatalf("MapVoiceWorkflowRequest: %v", err)
	}
	if mapped.Provider() != "dashscope" || mapped.Adapter() != CloudMediaAdapterDashScopeVoiceWorkflow || mapped.WorkflowType() != "reference_audio" || mapped.Payload()["target_model_id"] != "qwen3-tts-vc" {
		t.Fatalf("mapped voice workflow=%+v", mapped.Payload())
	}
	metadata, _ := structpb.NewStruct(map[string]any{"provider": "dashscope"})
	result, err := driver.NormalizeVoiceWorkflowResponse(CloudVoiceWorkflowTransportResponse{
		ProviderVoiceRef: "voice-ref", Metadata: metadata,
	})
	if err != nil || result.ProviderVoiceRef != "voice-ref" || result.Metadata["provider"] != "dashscope" {
		t.Fatalf("NormalizeVoiceWorkflowResponse=%+v err=%v", result, err)
	}
}

func TestCloudVoiceWorkflowResponseClonesExpiryPreviewAndUsagePresence(t *testing.T) {
	driver, _ := cloudMediaDriverTarget(t, "dashscope", "qwen3-tts-vc", "voice.create")
	expiry := timestamppb.New(time.Now().Add(time.Hour))
	preview := []byte{1, 2, 3}
	for _, usage := range []*runtimev1.UsageStats{nil, {InputTokens: 0, OutputTokens: 0}} {
		result, err := driver.NormalizeVoiceWorkflowResponse(CloudVoiceWorkflowTransportResponse{
			ProviderVoiceRef: "created-ref", ExpiresAt: expiry, PreviewAudio: preview, PreviewMime: "audio/wav", Usage: usage,
		})
		if err != nil || result.ExpiresAt.AsTime() != expiry.AsTime() || result.PreviewMime != "audio/wav" || (result.Usage == nil) != (usage == nil) {
			t.Fatalf("private carrier projection = %+v %v", result, err)
		}
		result.ExpiresAt.Seconds++
		result.PreviewAudio[0] = 99
		if preview[0] != 1 || result.ExpiresAt.Seconds == expiry.Seconds {
			t.Fatal("normalized result aliases transport input")
		}
	}
	_, err := driver.NormalizeVoiceWorkflowResponse(CloudVoiceWorkflowTransportResponse{ProviderVoiceRef: "created-ref", ExpiresAt: &timestamppb.Timestamp{Nanos: -1}})
	if cloudInvocationKind(err) != CloudInvocationFailureResponse {
		t.Fatalf("invalid provider expiry accepted: %v", err)
	}
}

func TestCloudVoiceDeleteDriverMapsExactDialect(t *testing.T) {
	// Lifecycle deletion reuses the exact voice-workflow AIConfig intent that
	// created the durable provider handle; it never fabricates a delete intent.
	driver, target := cloudMediaDriverTarget(t, "elevenlabs", "eleven_turbo_v2_5", "voice.create")
	mapped, err := driver.MapVoiceDeleteRequest(target, "voice-private", "")
	if err != nil {
		t.Fatalf("MapVoiceDeleteRequest: %v", err)
	}
	if mapped.Provider() != "elevenlabs" || mapped.Adapter() != CloudMediaAdapterElevenLabsVoiceDelete || mapped.ProviderVoiceRef() != "voice-private" {
		t.Fatalf("mapped voice delete provider=%q adapter=%q", mapped.Provider(), mapped.Adapter())
	}
	if !CloudVoiceDeleteSupported("dashscope") {
		t.Fatal("DashScope voice lifecycle has no delete dialect")
	}
}

func TestDashScopeVoiceDeleteUsesCapturedTargetDialect(t *testing.T) {
	for model, adapter := range map[string]string{
		"qwen3-tts-vc-2026-01-22":          CloudMediaAdapterQwenCloneVoiceDelete,
		"qwen3-tts-vd-2026-01-26":          CloudMediaAdapterQwenDesignVoiceDelete,
		"qwen3-tts-vc-realtime-2026-01-15": CloudMediaAdapterQwenCloneVoiceDelete,
		"qwen3-tts-vd-realtime-2026-01-15": CloudMediaAdapterQwenDesignVoiceDelete,
		"cosyvoice-v3.5-plus":              CloudMediaAdapterDashScopeVoiceDelete,
		"qwen-audio-3.0-tts-plus":          CloudMediaAdapterDashScopeVoiceDelete,
	} {
		driver, target := cloudMediaDriverTarget(t, "dashscope", model, "voice.create")
		workflow := "voice-enrollment-design"
		if adapter == CloudMediaAdapterQwenCloneVoiceDelete {
			workflow = "qwen-voice-enrollment"
		}
		if adapter == CloudMediaAdapterQwenDesignVoiceDelete {
			workflow = "qwen-voice-design"
		}
		mapped, err := driver.MapVoiceDeleteRequest(target, "opaque-handle-without-model-prefix", workflow)
		if _, mismatch := driver.MapVoiceDeleteRequest(target, "opaque-handle-without-model-prefix", "unknown-workflow"); mismatch == nil {
			t.Fatal("unknown workflow admitted")
		}
		if err != nil || mapped.Adapter() != adapter || mapped.ProviderVoiceRef() != "opaque-handle-without-model-prefix" {
			t.Fatalf("model=%s mapped=%+v err=%v", model, mapped, err)
		}
	}
	driver, target := cloudMediaDriverTarget(t, "dashscope", "qwen3-tts-vc-unreviewed", "voice.create")
	if _, err := driver.MapVoiceDeleteRequest(target, "qwen3-tts-vc-2026-01-22-handle", "qwen-voice-enrollment"); err == nil {
		t.Fatal("unreviewed target inferred a delete dialect from the handle")
	}
}

func TestCloudMediaDriverPreservesTypedStreamFailure(t *testing.T) {
	driver, _ := cloudMediaDriverTarget(t, "openai", "tts-1", "audio.synthesize")
	_, err := driver.NormalizeStreamChunk(CloudMediaStreamChunk{FailureReason: runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
		t.Fatalf("stream failure reason=%v ok=%v err=%v", reason, ok, err)
	}
}

func TestCloudMediaDriverRejectsRegistryCapabilityWithoutImplementedDialect(t *testing.T) {
	registry := NewProductionCloudMediaRegistry()
	target, _ := structpb.NewStruct(map[string]any{
		"provider": "elevenlabs", "providerModelId": "scribe_v1", "remoteModelCatalogId": "catalog-scribe-v1",
	})
	if _, _, err := registry.Resolve(Identity{ImplementationID: "cloud.stt.elevenlabs", DriverID: "driver.elevenlabs", DriverDialect: "elevenlabs/stt/v1"}, target, "audio.transcribe"); err == nil {
		t.Fatal("Driver admitted ElevenLabs STT without an implemented transport dialect")
	}
}

func TestCloudMediaDriverRejectsUncustodiedRemoteArtifact(t *testing.T) {
	driver, _ := cloudMediaDriverTarget(t, "openai", "gpt-image-1.5", "image.generate")
	_, err := driver.NormalizeResponse(CloudMediaTransportResponse{Artifacts: []*runtimev1.ScenarioArtifact{{
		ArtifactId: "remote-only", MimeType: "image/png", Uri: "https://provider.invalid/image.png",
	}}})
	if err == nil {
		t.Fatal("Driver accepted a remote URI without Runtime-owned bytes")
	}
}

func TestCloudMediaDriverHidesProviderURLsAndPollingMetadata(t *testing.T) {
	driver, _ := cloudMediaDriverTarget(t, "openai", "gpt-image-1.5", "image.generate")
	metadata, _ := structpb.NewStruct(map[string]any{
		"provider_job_id": "provider-job", "uri": "https://provider.invalid/image.png", "adapter": "openai_compat",
		"response": map[string]any{"task_id": "provider-task", "status": "done"},
	})
	body, _ := NewBoundedArtifactBody([]byte("owned"))
	result, err := driver.NormalizeResponse(CloudMediaTransportResponse{Artifacts: []*runtimev1.ScenarioArtifact{{
		ArtifactId: "runtime-artifact", MimeType: "image/png", SizeBytes: 5, Metadata: metadata,
	}}, ArtifactBodies: map[string]*ArtifactBody{"runtime-artifact": body}})
	if err != nil {
		t.Fatalf("NormalizeResponse: %v", err)
	}
	artifact := result.Artifacts[0]
	if artifact.GetUri() != "" || len(artifact.GetBytes()) != 0 || string(result.ArtifactBodies["runtime-artifact"].BoundedBytes()) != "owned" {
		t.Fatalf("provider URI escaped Driver: %q", artifact.GetUri())
	}
	values := artifact.GetMetadata().AsMap()
	if _, ok := values["provider_job_id"]; ok {
		t.Fatalf("provider polling id escaped Driver: %+v", values)
	}
	if _, ok := values["response"]; ok {
		t.Fatalf("provider response envelope escaped Driver: %+v", values)
	}
	if values["adapter"] != "openai_compat" {
		t.Fatalf("safe dialect metadata was not preserved: %+v", values)
	}
}

func TestElevenLabsSoundEffectAcceptsCatalogDeclaredModelsWithoutHardcode(t *testing.T) {
	for _, model := range []string{"eleven_text_to_sound_v2", "eleven_text_to_sound_v3"} {
		driver, target := cloudMediaDriverTarget(t, "elevenlabs", model, "audio.sound_effect.generate")
		dur := 2.5
		req := &runtimev1.SubmitScenarioJobRequest{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SoundEffectGenerate{SoundEffectGenerate: &runtimev1.SoundEffectGenerateScenarioSpec{
				Prompt:          "rain on wood window",
				DurationSeconds: &dur,
			}}},
		}
		mapped, err := driver.MapRequest(target, req, nil, CloudMediaStreamNone)
		if err != nil || mapped.Adapter() != CloudMediaAdapterElevenLabsSoundEffect || mapped.ProviderModelID() != model {
			t.Fatalf("%s: mapped=%+v err=%v", model, mapped, err)
		}
		badDur := 45.0
		req.GetSpec().GetSoundEffectGenerate().DurationSeconds = &badDur
		if _, err := driver.MapRequest(target, req, nil, CloudMediaStreamNone); err == nil {
			t.Fatalf("%s accepted out-of-range duration", model)
		}
	}
}

func cloudMediaDriverTarget(t *testing.T, provider string, model string, capability string) (CloudMediaDriver, CloudMediaTarget) {
	t.Helper()
	raw, _ := structpb.NewStruct(map[string]any{
		"provider": provider, "providerModelId": model, "remoteModelCatalogId": "catalog-" + model,
	})
	driver, target, err := NewProductionCloudMediaRegistry().Resolve(Identity{
		ImplementationID: "cloud." + capability + "." + provider,
		DriverID:         "nimi.runtime.driver." + provider,
		DriverDialect:    "provider/media-v1",
	}, raw, capability)
	if err != nil {
		t.Fatalf("Resolve(%s/%s): %v", provider, capability, err)
	}
	return driver, target
}
