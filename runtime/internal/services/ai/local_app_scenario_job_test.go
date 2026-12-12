package ai

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
)

func localAppScenarioJobContext(operation accountservice.LocalAppOperation, capability string) context.Context {
	return localAppScenarioDecisionContext(operation, capability)
}

func localAppScenarioJobContextForSubject(operation accountservice.LocalAppOperation, capability string, subject string) context.Context {
	return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "account-1", AppID: "nimi.realm-persona-studio", RegisteredAppSubject: subject,
		Operation: operation, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: capability,
	})
}

func TestLocalAppJobSpecsPreservePresenceAndOwnerClamps(t *testing.T) {
	tts, err := validateLocalAppSpeechSynthesizeJobSpec(&runtimev1.SpeechSynthesizeScenarioSpec{
		Text: "hello", SampleRateHz: testInt32(0), Speed: testFloat32(4), Pitch: testFloat32(-24), Volume: testFloat32(4),
	})
	if err != nil || tts.SampleRateHz == nil || tts.Speed == nil || tts.Pitch == nil || tts.Volume == nil || tts.GetPitch() != -24 {
		t.Fatalf("TTS carrier projection=%+v error=%v", tts, err)
	}
	if _, err := validateLocalAppSpeechSynthesizeJobSpec(&runtimev1.SpeechSynthesizeScenarioSpec{
		Text: "hello", Speed: testFloat32(4.1),
	}); err == nil {
		t.Fatal("TTS speed above owner clamp was accepted")
	}

	video, err := validateLocalAppVideoGenerationOptions(&runtimev1.VideoGenerationOptions{
		Ratio: "16:9", DurationSeconds: testInt32(2), ReturnLastFrame: testBool(true),
		Seed: testInt64(0), GenerateAudio: testBool(false), CameraFixed: testBool(false),
	})
	if err != nil || video.Seed == nil || video.GenerateAudio == nil || video.CameraFixed == nil ||
		video.DurationSeconds == nil || video.ReturnLastFrame == nil || video.GetRatio() != "16:9" || video.GetDurationSeconds() != 2 ||
		!video.GetReturnLastFrame() || video.GetGenerateAudio() {
		t.Fatalf("video carrier projection=%+v error=%v", video, err)
	}

	stt, err := validateLocalAppSpeechTranscribeJobSpec(&runtimev1.SpeechTranscribeScenarioSpec{
		MimeType: "audio/wav", Timestamps: testBool(false), Diarization: testBool(false), SpeakerCount: testInt32(0),
		Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "audio-artifact-1")},
	})
	if err != nil || stt.Timestamps == nil || stt.Diarization == nil || stt.SpeakerCount == nil || len(stt.GetInputs()) != 1 {
		t.Fatalf("STT carrier projection=%+v error=%v", stt, err)
	}
}

func TestLocalAppWorldJobUsesTextOnlyAndProjectsOnlyPortableArchive(t *testing.T) {
	if err := validateWorldGenerateScenarioSpec(&runtimev1.WorldGenerateScenarioSpec{TextPrompt: "a garden", DisplayName: strings.Repeat("园", 64)}); err != nil {
		t.Fatalf("64-character world title rejected: %v", err)
	}
	spec, scenario, err := validateLocalAppScenarioJobRequest(&runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_WorldGenerate{WorldGenerate: &runtimev1.WorldGenerateScenarioSpec{
			TextPrompt: "a botanical conservatory", DisplayName: "Garden",
		}},
	})
	if err != nil || scenario != runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE || spec.GetWorldGenerate().GetTextPrompt() != "a botanical conservatory" {
		t.Fatalf("world request: %v %v %v", spec, scenario, err)
	}
	job, err := projectLocalAppScenarioJob(&runtimev1.ScenarioJob{
		JobId: "world-job", ScenarioType: scenario, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		Artifacts: []*runtimev1.ScenarioArtifact{
			{ArtifactId: "provider-manifest", MimeType: "application/vnd.nimi.world-manifest+json"},
			{ArtifactId: "world-archive", MimeType: "application/vnd.nimi.world+zip"},
		},
	})
	if err != nil || len(job.GetArtifacts()) != 1 || job.GetArtifacts()[0].GetArtifactId() != "world-archive" {
		t.Fatalf("world job projection: %v %v", job, err)
	}
}

func TestLocalAppSpeechTranscriptionEnforcesSingleAudioInputRail(t *testing.T) {
	accepted, err := validateLocalAppSpeechTranscribeJobSpec(&runtimev1.SpeechTranscribeScenarioSpec{
		MimeType: "audio/wav",
		Inputs:   []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://assets.example.test/sample.wav")},
	})
	if err != nil || len(accepted.GetInputs()) != 1 || accepted.GetInputs()[0].GetRef().GetHttpsUrl() != "https://assets.example.test/sample.wav" {
		t.Fatalf("https audio input rejected: got=%+v err=%v", accepted, err)
	}

	for _, bad := range []*runtimev1.SpeechTranscribeScenarioSpec{
		{MimeType: "audio/wav"},
		{
			MimeType: "audio/wav",
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "a1"),
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "a2"),
			},
		},
		{
			MimeType: "audio/wav",
			Inputs:   []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "http://insecure.example/sample.wav")},
		},
		{
			MimeType: "audio/wav",
			Inputs:   []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "not-audio")},
		},
	} {
		if _, err := validateLocalAppSpeechTranscribeJobSpec(bad); err == nil {
			t.Fatalf("invalid speech transcribe spec was accepted: %+v", bad)
		}
	}
}

func TestLocalAppVideoSeedUsesCanonicalRange(t *testing.T) {
	video, err := validateLocalAppVideoGenerationOptions(&runtimev1.VideoGenerationOptions{
		Seed: testInt64(-1),
	})
	if err != nil || video.GetSeed() != -1 {
		t.Fatalf("random sentinel projection=%+v error=%v", video, err)
	}
	video, err = validateLocalAppVideoGenerationOptions(&runtimev1.VideoGenerationOptions{
		Seed: testInt64(4_294_967_295),
	})
	if err != nil || video.GetSeed() != 4_294_967_295 {
		t.Fatalf("maximum seed projection=%+v error=%v", video, err)
	}
	if _, err := validateLocalAppVideoGenerationOptions(&runtimev1.VideoGenerationOptions{
		Seed: testInt64(4_294_967_296),
	}); err == nil {
		t.Fatal("seed above canonical maximum was accepted")
	}
}

// Category B sacred privacy redline: SpeechTranscribeScenarioSpec.local_only = true
// rejects non-Local routes with AI_ROUTE_UNSUPPORTED and upstream_requests == 0 on
// BOTH protected Local App and first-party SubmitScenarioJob entrances.
func TestLocalSpeechTranscriptionRejectsConfiguredCloudRoute(t *testing.T) {
	var upstreamRequests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		upstreamRequests.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-transcribe", server.URL, Config{AllowLoopbackEndpoint: true})
	svc := fixture.service
	cloudIntent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: capabilitydriver.AudioTranscribeContract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target:       cloudModelTargetForDescriptor(fixture.descriptor, capabilitydriver.AudioTranscribeContract),
		}},
	}
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "user-001", appAIConfig("nimi.realm-persona-studio", cloudIntent)); err != nil {
		t.Fatal(err)
	}
	spec := &runtimev1.SpeechTranscribeScenarioSpec{
		MimeType: "audio/wav",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "local-only-audio"),
		},
	}

	// 1. Protected Local App entrance.
	protectedCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: "nimi.realm-persona-studio", RegisteredAppSubject: "principal-1",
		Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})
	protectedRes, err := svc.SubmitLocalAppScenarioJob(protectedCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		RoutePolicy: runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		Spec:        &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechTranscribe{SpeechTranscribe: spec},
	})
	if protectedRes != nil || len(svc.scenarioJobs.jobs) != 0 || upstreamRequests.Load() != 0 {
		t.Fatalf("protected local_only submission leaked job or upstream request: res=%v jobs=%d upstream=%d", protectedRes, len(svc.scenarioJobs.jobs), upstreamRequests.Load())
	}
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	// 2. First-party entrance.
	firstPartyCtx := scenarioJobUserContext("nimi.realm-persona-studio", "user-001")
	firstPartyRes, err := svc.SubmitScenarioJob(firstPartyCtx, &runtimev1.SubmitScenarioJobRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "nimi.realm-persona-studio",
			SubjectUserId: "user-001",
			RoutePolicy:   runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec:          &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: spec}},
	})
	if firstPartyRes != nil || len(svc.scenarioJobs.jobs) != 0 || upstreamRequests.Load() != 0 {
		t.Fatalf("first-party local_only submission leaked job or upstream request: res=%v jobs=%d upstream=%d", firstPartyRes, len(svc.scenarioJobs.jobs), upstreamRequests.Load())
	}
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
}

func TestSubmitLocalAppScenarioJobRequiresExactDecision(t *testing.T) {
	svc := &Service{}
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "a persona portrait"},
		},
	}
	_, err := svc.SubmitLocalAppScenarioJob(context.Background(), request)
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)

	wrong := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	_, err = svc.SubmitLocalAppScenarioJob(wrong, request)
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
}

func TestSubmitLocalAppScenarioJobRejectsOutOfClosedSetInput(t *testing.T) {
	svc := &Service{}
	ctx := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	invalid := []*runtimev1.SubmitLocalAppScenarioJobRequest{
		{},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate{VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "clip",
			Inputs: []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "http://insecure.example/image.png")},
		}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{
			Text: "hello",
			VoiceRef: &runtimev1.VoiceReference{
				Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF,
				Reference: &runtimev1.VoiceReference_ProviderVoiceRef{ProviderVoiceRef: "provider-handle"},
			},
		}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
			MimeType: "audio/wav",
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "http://insecure.example/audio.wav"),
			},
		}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{}}},
		{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
			Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{InstructionText: strings.Repeat("x", maxLocalAppScenarioVideoContentText+1)}},
		}}},
	}
	for index, request := range invalid {
		_, err := svc.SubmitLocalAppScenarioJob(ctx, request)
		if err == nil {
			t.Fatalf("invalid job request %d was accepted", index)
		}
	}
}

func TestSubmitLocalAppScenarioJobFailsClosedWithoutAIConfig(t *testing.T) {
	svc := newTestService(nil)
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "a persona portrait"},
		},
	}
	response, err := svc.SubmitLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit), request)
	if response != nil {
		t.Fatalf("response = %+v, want nil", response)
	}
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
}

func TestSubmitLocalAppSpeechJobAcceptsTypedVoiceSpecAndBindsOwner(t *testing.T) {
	svc := newTestService(nil)
	host := &localSpeechHostStub{entered: make(chan struct{}), release: make(chan struct{})}
	selected := selectedSpeechExecutionForTest(
		t,
		capabilitydriver.AudioSynthesizeContract,
		"speech-tts",
	)
	selected.ExecutionTarget = &runtimeidentity.Target{Local: &runtimeidentity.LocalTarget{ReadinessRef: "model-asset://speech-tts"}}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
	const voiceAssetID = "voice-asset-for-selected-tts"
	svc.voiceAssets.assets[voiceAssetID] = &runtimev1.VoiceAsset{
		VoiceAssetId: voiceAssetID, AppId: "nimi.realm-persona-studio", SubjectUserId: "account-1",
		CreationSource: runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_REFERENCE_AUDIO,
		Provider:       "local", TargetModelId: selected.ExactBindings[0].ModelAssetID,
		ProviderVoiceRef: "captured-test-voice-workflow-handle",
		Persistence:      runtimev1.VoiceAssetPersistence_VOICE_ASSET_PERSISTENCE_SESSION_EPHEMERAL,
		Status:           runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_ACTIVE,
	}
	svc.voiceAssets.targets[voiceAssetID] = selected.ExecutionTarget.Clone()
	svc.SetLocalSpeechExecutionHost(host)
	ctx := executionintent.WithIntent(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
		executionintent.Intent{
			CapabilityContract: capabilitydriver.AudioSynthesizeContract,
			LocalLoadoutRef:    "test-loadout:" + capabilitydriver.AudioSynthesizeContract,
			Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
		},
	)
	response, err := svc.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechSynthesize{
			SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{
				Text:       "Synthesize a short Runtime acceptance sentence.",
				TimingMode: runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE,
				VoiceRef: &runtimev1.VoiceReference{
					Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET,
					Reference: &runtimev1.VoiceReference_VoiceAssetId{VoiceAssetId: voiceAssetID},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	if response.GetJob().GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE {
		t.Fatalf("scenario type = %v", response.GetJob().GetScenarioType())
	}
	select {
	case <-host.entered:
	case <-time.After(2 * time.Second):
		t.Fatal("local speech Host was not entered")
	}
	close(host.release)
	job := waitLocalSpeechJobTerminal(t, svc, response.GetJob().GetJobId())
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("job status = %v", job.GetStatus())
	}
	readback, err := svc.GetLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet),
		&runtimev1.GetLocalAppScenarioJobRequest{JobId: response.GetJob().GetJobId()},
	)
	if err != nil {
		t.Fatalf("GetLocalAppScenarioJob: %v", err)
	}
	if readback.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("readback job status = %v", readback.GetJob().GetStatus())
	}
}

func TestSubmitLocalAppScenarioJobVoiceWorkflowWithoutCurrentAccountConnectorFailsClosed(t *testing.T) {
	catalogFixture := newManagedCloudScenarioTestFixture(t, "dashscope", "qwen-audio-3.1-tts-plus", "https://example.invalid", Config{})
	svc := newTestService(nil)
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
		appAIConfig("nimi.realm-persona-studio", cloudVoiceAIConfigIntent(t, catalogFixture.connectorID, catalogFixture.descriptor))); err != nil {
		t.Fatalf("install Cloud App AIConfig: %v", err)
	}
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{InstructionText: "warm narrator voice"}},
			},
		},
	}
	// The wrapper fills target_model_id from a complete Connector-scoped target,
	// so owner spec validation passes and exact Connector resolution is
	// the first failing boundary. The protected App supplies no execution-route input.
	_, err := svc.SubmitLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit), request)
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
}

func TestSubmitLocalAppScenarioJobVoiceWorkflowMapsProviderUnauthorizedThroughRemoteHost(t *testing.T) {
	var providerCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		providerCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":"InvalidApiKey","message":"invalid api key"}`))
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "dashscope", "qwen-audio-3.1-tts-plus", server.URL, Config{AllowLoopbackEndpoint: true})
	if err := overwriteAIConfigStoreForTest(context.Background(), fixture.service.aiConfigStore, "user-001",
		appAIConfig("nimi.realm-persona-studio", cloudVoiceAIConfigIntent(t, fixture.connectorID, fixture.descriptor))); err != nil {
		t.Fatalf("install Cloud App AIConfig: %v", err)
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            "user-001",
		AppID:                "nimi.realm-persona-studio",
		RegisteredAppSubject: "protected-app-principal",
		Operation:            accountservice.LocalAppOperationScenarioJobSubmit,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  localappop.AppOperationIDScenarioJobSubmit,
	})
	response, err := fixture.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{
					InstructionText: "warm narrator voice",
					PreviewText:     "Hello from Nimi.",
				}},
			},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	var job *runtimev1.ScenarioJob
	for time.Now().Before(deadline) {
		job, _ = fixture.service.scenarioJobs.get(response.GetJob().GetJobId())
		if isTerminalScenarioJobStatus(job.GetStatus()) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
		job.GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("voice workflow status=%s reason=%s detail=%q", job.GetStatus(), job.GetReasonCode(), job.GetReasonDetail())
	}
	if providerCalls.Load() != 1 {
		t.Fatalf("provider calls = %d, want exactly one and no fallback", providerCalls.Load())
	}
}

type replaceAIConfigAfterFirstGetStore struct {
	delegate    aiconfig.Store
	replacement *runtimev1.AIConfig
	getCount    atomic.Int32
}

func (s *replaceAIConfigAfterFirstGetStore) Get(
	ctx context.Context,
	accountNamespace string,
	owner *runtimev1.AIConfigOwner,
) (*runtimev1.AIConfig, string, bool, error) {
	config, revision, found, err := s.delegate.Get(ctx, accountNamespace, owner)
	if err != nil || !found || s.getCount.Add(1) != 1 {
		return config, revision, found, err
	}
	if _, _, committed, err := s.delegate.Overwrite(ctx, accountNamespace, revision, s.replacement); err != nil || !committed {
		if err == nil {
			err = errors.New("replacement AIConfig conflicted")
		}
		return nil, "", false, err
	}
	return config, revision, found, nil
}

func (s *replaceAIConfigAfterFirstGetStore) Overwrite(
	ctx context.Context,
	accountNamespace string,
	expectedRevision string,
	config *runtimev1.AIConfig,
) (*runtimev1.AIConfig, string, bool, error) {
	return s.delegate.Overwrite(ctx, accountNamespace, expectedRevision, config)
}

func TestSubmitLocalAppScenarioJobVoiceWorkflowUsesOneCapturedAIConfigSnapshot(t *testing.T) {
	var providerCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		providerCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":"InvalidApiKey","message":"invalid api key"}`))
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "dashscope", "qwen-audio-3.1-tts-plus", server.URL, Config{AllowLoopbackEndpoint: true})
	baseStore := fixture.service.aiConfigStore
	if err := overwriteAIConfigStoreForTest(context.Background(), baseStore, "user-001",
		appAIConfig("nimi.realm-persona-studio", cloudVoiceAIConfigIntent(t, fixture.connectorID, fixture.descriptor))); err != nil {
		t.Fatalf("install initial Cloud App AIConfig: %v", err)
	}
	switchingStore := &replaceAIConfigAfterFirstGetStore{
		delegate: baseStore,
		replacement: appAIConfig("nimi.realm-persona-studio",
			localAppAIConfigIntent(capabilitydriver.VoiceCreateContract)),
	}
	fixture.service.aiConfigStore = switchingStore

	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            "user-001",
		AppID:                "nimi.realm-persona-studio",
		RegisteredAppSubject: "protected-app-principal",
		Operation:            accountservice.LocalAppOperationScenarioJobSubmit,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  localappop.AppOperationIDScenarioJobSubmit,
	})
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{
		ClientSubmissionId: "voice-captured-action",
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{
					InstructionText: "warm narrator voice",
					PreviewText:     "Hello from the captured Cloud route.",
				}},
			},
		},
	}
	response, err := fixture.service.SubmitLocalAppScenarioJob(ctx, request)
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	if response == nil || response.GetJob() == nil {
		t.Fatalf("response = %+v, want accepted captured Cloud Job", response)
	}
	if switchingStore.getCount.Load() != 1 {
		t.Fatalf("AIConfig reads = %d, want exactly one", switchingStore.getCount.Load())
	}

	deadline := time.Now().Add(3 * time.Second)
	var job *runtimev1.ScenarioJob
	for time.Now().Before(deadline) {
		job, _ = fixture.service.scenarioJobs.get(response.GetJob().GetJobId())
		if isTerminalScenarioJobStatus(job.GetStatus()) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
		job.GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
		t.Fatalf("captured Cloud workflow status=%s reason=%s detail=%q", job.GetStatus(), job.GetReasonCode(), job.GetReasonDetail())
	}
	repeated, retryErr := fixture.service.SubmitLocalAppScenarioJob(ctx, request)
	if retryErr != nil || repeated.GetJob().GetJobId() != response.GetJob().GetJobId() || switchingStore.getCount.Load() != 1 {
		t.Fatalf("voice recovery did not reuse captured Job: %v %v", repeated, retryErr)
	}
	if providerCalls.Load() != 1 {
		t.Fatalf("provider calls = %d, want captured Cloud route to execute exactly once", providerCalls.Load())
	}
}

func cloudVoiceAIConfigIntent(t *testing.T, connectorRef string, descriptor *runtimev1.ConnectorModelDescriptor) *runtimev1.AIConfigCapabilityIntent {
	t.Helper()
	return &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "voice.create",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: connectorRef,
			Target:       cloudModelTargetForDescriptor(descriptor, "voice.create"),
		}},
	}
}

func TestSubmitLocalAppScenarioJobLocalVoiceWorkflowRequiresSelectedImplementation(t *testing.T) {
	svc := newTestService(nil)
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1", &runtimev1.AIConfig{
		Owner:        derivedAppAIConfigOwner("nimi.realm-persona-studio"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{localAppAIConfigIntent("voice.create")},
	}); err != nil {
		t.Fatalf("install App AIConfig: %v", err)
	}
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{InstructionText: "warm narrator voice"}},
			},
		},
	}
	_, err := svc.SubmitLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit), request)
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
}

func createLocalAppScenarioJobForTest(
	svc *Service,
	jobID string,
	appID string,
	accountID string,
	registeredAppSubject string,
	status runtimev1.ScenarioJobStatus,
) {
	svc.scenarioJobs.createOwned(&runtimev1.ScenarioJob{
		JobId:        jobID,
		Head:         &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: accountID},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Status:       status,
		TraceId:      "trace-" + jobID,
	}, nil, &localAppJobOwner{
		AccountID:            accountID,
		RegisteredAppSubject: registeredAppSubject,
		ProducerAppID:        appID,
	})
}

func TestGetLocalAppScenarioJobProjectsTrimmedJob(t *testing.T) {
	svc := newTestService(nil)
	createLocalAppScenarioJobForTest(svc, "job-1", "nimi.realm-persona-studio", "account-1", "principal-1", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	seed := int32(44)
	svc.scenarioJobs.mu.Lock()
	svc.scenarioJobs.jobs["job-1"].job.Artifacts = []*runtimev1.ScenarioArtifact{{
		ArtifactId: "artifact-seeded", MimeType: "image/png", Seed: &seed,
	}}
	svc.scenarioJobs.mu.Unlock()
	response, err := svc.GetLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet),
		&runtimev1.GetLocalAppScenarioJobRequest{JobId: "job-1"})
	if err != nil {
		t.Fatalf("GetLocalAppScenarioJob: %v", err)
	}
	job := response.GetJob()
	if job.GetJobId() != "job-1" || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING ||
		job.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE || job.GetTraceId() != "trace-job-1" ||
		len(job.GetArtifacts()) != 1 || job.GetArtifacts()[0].Seed == nil || job.GetArtifacts()[0].GetSeed() != 44 {
		t.Fatalf("job projection = %+v", job)
	}
}

func TestGetLocalAppScenarioJobRejectsCrossOwnerAndUnknown(t *testing.T) {
	svc := newTestService(nil)
	createLocalAppScenarioJobForTest(svc, "job-other-subject", "nimi.realm-persona-studio", "account-1", "principal-2", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	createLocalAppScenarioJobForTest(svc, "job-other-account", "nimi.realm-persona-studio", "account-2", "principal-1", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId: "job-historical", Head: &runtimev1.ScenarioRequestHead{AppId: "nimi.realm-persona-studio", SubjectUserId: "account-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Status:       runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING,
	}, nil)
	ctx := localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	_, err := svc.GetLocalAppScenarioJob(ctx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: "job-other-subject"})
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	_, err = svc.GetLocalAppScenarioJob(ctx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: "job-other-account"})
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	_, err = svc.GetLocalAppScenarioJob(ctx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: "job-historical"})
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	_, err = svc.GetLocalAppScenarioJob(ctx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: "job-missing"})
	assertLocalAppTextCandidateError(t, err, codes.NotFound, runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND)
	_, err = svc.GetLocalAppScenarioJob(ctx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: " padded "})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
}

func TestCancelLocalAppScenarioJobCancelsOwnedJob(t *testing.T) {
	svc := newTestService(nil)
	createLocalAppScenarioJobForTest(svc, "job-cancel", "nimi.realm-persona-studio", "account-1", "principal-1", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED)
	response, err := svc.CancelLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobCancel, localappop.AppOperationIDScenarioJobCancel),
		&runtimev1.CancelLocalAppScenarioJobRequest{JobId: "job-cancel", Reason: "user stopped"})
	if err != nil {
		t.Fatalf("CancelLocalAppScenarioJob: %v", err)
	}
	if response.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED {
		t.Fatalf("cancel projection = %+v", response.GetJob())
	}
}

type mockLocalAppScenarioJobEventStream struct {
	ctx    context.Context
	events []*runtimev1.LocalAppScenarioJobEvent
}

func (m *mockLocalAppScenarioJobEventStream) Send(event *runtimev1.LocalAppScenarioJobEvent) error {
	m.events = append(m.events, event)
	return nil
}

func (m *mockLocalAppScenarioJobEventStream) Context() context.Context     { return m.ctx }
func (m *mockLocalAppScenarioJobEventStream) SendHeader(metadata.MD) error { return nil }
func (m *mockLocalAppScenarioJobEventStream) SetHeader(metadata.MD) error  { return nil }
func (m *mockLocalAppScenarioJobEventStream) SetTrailer(metadata.MD)       {}
func (m *mockLocalAppScenarioJobEventStream) RecvMsg(any) error            { return nil }
func (m *mockLocalAppScenarioJobEventStream) SendMsg(any) error            { return nil }

func TestSubscribeLocalAppScenarioJobEventsProjectsTerminalBacklog(t *testing.T) {
	svc := newTestService(nil)
	createLocalAppScenarioJobForTest(svc, "job-done", "nimi.realm-persona-studio", "account-1", "principal-1", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED)
	stream := &mockLocalAppScenarioJobEventStream{
		ctx: localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe),
	}
	if err := svc.SubscribeLocalAppScenarioJobEvents(&runtimev1.SubscribeLocalAppScenarioJobEventsRequest{JobId: "job-done"}, stream); err != nil {
		t.Fatalf("SubscribeLocalAppScenarioJobEvents: %v", err)
	}
	if len(stream.events) != 1 || stream.events[0].GetJob().GetJobId() != "job-done" ||
		stream.events[0].GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("subscribed events = %+v", stream.events)
	}
}

func TestLocalAppTranscriptionJobProjectsImmutableTextOnGetAndSubscribe(t *testing.T) {
	svc := newTestService(nil)
	svc.scenarioJobs.createOwned(&runtimev1.ScenarioJob{
		JobId: "job-transcribe", Head: &runtimev1.ScenarioRequestHead{AppId: "producer-app", SubjectUserId: "account-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		Status:       runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		Transcription: &runtimev1.SpeechTranscript{
			Status: runtimev1.SpeechTranscriptStatus_SPEECH_TRANSCRIPT_STATUS_TRANSCRIBED,
			Text:   "hello from immutable state",
		},
		Artifacts: []*runtimev1.ScenarioArtifact{{ArtifactId: "artifact-transcript", MimeType: "text/plain", SizeBytes: 26}},
	}, nil, &localAppJobOwner{AccountID: "account-1", RegisteredAppSubject: "principal-1", ProducerAppID: "producer-app"})
	response, err := svc.GetLocalAppScenarioJob(
		localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet),
		&runtimev1.GetLocalAppScenarioJobRequest{JobId: "job-transcribe"})
	if err != nil || response.GetJob().GetTranscription().GetText() != "hello from immutable state" ||
		len(response.GetJob().GetArtifacts()) != 1 || len(response.GetJob().GetArtifacts()[0].GetBytes()) != 0 {
		t.Fatalf("get transcription projection=%+v err=%v", response, err)
	}
	stream := &mockLocalAppScenarioJobEventStream{
		ctx: localAppScenarioJobContext(accountservice.LocalAppOperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe),
	}
	if err := svc.SubscribeLocalAppScenarioJobEvents(&runtimev1.SubscribeLocalAppScenarioJobEventsRequest{JobId: "job-transcribe"}, stream); err != nil {
		t.Fatal(err)
	}
	if len(stream.events) != 1 || stream.events[0].GetJob().GetTranscription().GetText() != "hello from immutable state" {
		t.Fatalf("subscribe transcription projection=%+v", stream.events)
	}
}

func TestLocalAppJobControlRejectsSameAppIDCrossSubjectAndHistoricalOwner(t *testing.T) {
	svc := newTestService(nil)
	createLocalAppScenarioJobForTest(svc, "job-subject-1", "nimi.realm-persona-studio", "account-1", "principal-1", runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED)
	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId: "job-historical-control", Head: &runtimev1.ScenarioRequestHead{AppId: "nimi.realm-persona-studio", SubjectUserId: "account-1"},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED,
	}, nil)
	for _, jobID := range []string{"job-subject-1", "job-historical-control"} {
		_, err := svc.CancelLocalAppScenarioJob(
			localAppScenarioJobContextForSubject(accountservice.LocalAppOperationScenarioJobCancel, localappop.AppOperationIDScenarioJobCancel, "principal-2"),
			&runtimev1.CancelLocalAppScenarioJobRequest{JobId: jobID})
		assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		stream := &mockLocalAppScenarioJobEventStream{
			ctx: localAppScenarioJobContextForSubject(accountservice.LocalAppOperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe, "principal-2"),
		}
		err = svc.SubscribeLocalAppScenarioJobEvents(&runtimev1.SubscribeLocalAppScenarioJobEventsRequest{JobId: jobID}, stream)
		assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		if len(stream.events) != 0 {
			t.Fatalf("forbidden job %q leaked events: %+v", jobID, stream.events)
		}
	}
}

func TestLocalAppVisualJobProjectsSubmissionAndCompletedArtifact(t *testing.T) {
	for _, scenario := range []runtimev1.ScenarioType{
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_PORTRAIT_ANIMATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_TRANSFORM,
	} {
		t.Run(scenario.String(), func(t *testing.T) {
			job := &runtimev1.ScenarioJob{JobId: "performance", ScenarioType: scenario, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED}
			if _, err := projectLocalAppScenarioJob(job); err != nil {
				t.Fatalf("submit: %v", err)
			}
			job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED
			job.Artifacts = []*runtimev1.ScenarioArtifact{{ArtifactId: "performance-mp4", MimeType: "video/mp4"}}
			result, err := projectLocalAppScenarioJob(job)
			if err != nil || len(result.GetArtifacts()) != 1 || result.GetArtifacts()[0].GetArtifactId() != "performance-mp4" {
				t.Fatalf("completion: %v, %v", result, err)
			}
		})
	}
}

func TestProjectLocalAppScenarioJobFailsClosedOnOwnerOnlyShapes(t *testing.T) {
	if _, err := projectLocalAppScenarioJob(&runtimev1.ScenarioJob{
		JobId: "job-1", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING,
	}); err == nil {
		t.Fatal("text-generate Job passed the local-app job projection")
	}
	if _, err := projectLocalAppScenarioJob(&runtimev1.ScenarioJob{
		JobId: "job-1", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_UNSPECIFIED,
	}); err == nil {
		t.Fatal("unspecified-status Job passed the local-app job projection")
	}
	if _, err := projectLocalAppScenarioJob(&runtimev1.ScenarioJob{
		JobId: "job-1", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED, ReasonDetail: strings.Repeat("x", maxLocalAppScenarioJobReasonBytes+1),
	}); err == nil {
		t.Fatal("oversized reason detail passed the local-app job projection")
	}
	projected, err := projectLocalAppScenarioJob(&runtimev1.ScenarioJob{
		JobId: "job-2", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		Status:        runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED,
		Head:          &runtimev1.ScenarioRequestHead{AppId: "nimi.realm-persona-studio", SubjectUserId: "account-1"},
		RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL, ModelResolved: "private-model",
		ProviderJobId: "provider-job", TraceId: "trace-2",
	})
	if err != nil {
		t.Fatalf("project job: %v", err)
	}
	if projected.GetJobId() != "job-2" || projected.GetTraceId() != "trace-2" ||
		projected.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED {
		t.Fatalf("job projection = %+v", projected)
	}
}

func TestProjectLocalAppScenarioJobAdmitsCompletedMusicArtifact(t *testing.T) {
	projected, err := projectLocalAppScenarioJob(&runtimev1.ScenarioJob{
		JobId: "job-music", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
		Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId: "trace-music", Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: "artifact-music", MimeType: "audio/wav", SizeBytes: 7056058,
			Sha256:     strings.Repeat("a", 64),
			DurationMs: 20000, SampleRateHz: 44100, Channels: 2, FrameCount: 882000,
		}},
		MusicGeneration: &runtimev1.MusicGeneration{MixArtifactId: "artifact-music", Termination: runtimev1.MusicGenerationTermination_MUSIC_GENERATION_TERMINATION_UNKNOWN, AudioInfo: &runtimev1.LocalAppAudioInfo{SampleRateHz: 44100, Channels: 2, FrameCount: 882000, DurationMs: 20000}},
	})
	if err != nil {
		t.Fatalf("project completed Music Job: %v", err)
	}
	if projected.GetScenarioType() != runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE || len(projected.GetArtifacts()) != 1 || projected.GetArtifacts()[0].GetMimeType() != "audio/wav" {
		t.Fatalf("Music Job projection = %+v", projected)
	}
}

func TestLocalAppMusicDurationIsBoundedAndPreserved(t *testing.T) {
	for _, seconds := range []int32{0, 20, 120, 180, 240, 600, 601} {
		result, err := validateLocalAppMusicGenerateJobSpec(&runtimev1.MusicGenerateScenarioSpec{Prompt: "Synth pop", Lyrics: "City lights", DurationSeconds: seconds})
		if seconds > 600 {
			if err == nil {
				t.Fatal("oversized music duration passed")
			}
		} else if err != nil || result.GetDurationSeconds() != seconds {
			t.Fatalf("duration %d: result=%+v err=%v", seconds, result, err)
		}
	}
}
func TestDocumentJobCanCrossProtectedAppProjection(t *testing.T) {
	for _, kind := range []runtimev1.ScenarioType{runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_OCR, runtimev1.ScenarioType_SCENARIO_TYPE_DOCUMENT_LAYOUT} {
		for _, state := range []runtimev1.ScenarioJobStatus{runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED} {
			job := &runtimev1.ScenarioJob{JobId: "document-page-job", ScenarioType: kind, Status: state}
			projected, err := projectLocalAppScenarioJob(job)
			if err != nil || projected.GetScenarioType() != kind || projected.GetStatus() != state {
				t.Fatalf("projection failed for %s / %s: %v", kind, state, err)
			}
		}
	}
}
