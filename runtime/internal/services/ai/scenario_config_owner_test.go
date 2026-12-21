package ai

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

func protectedVoiceApp(t *testing.T, svc *Service) accountservice.LocalAppCallerDecision {
	t.Helper()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 88)
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	db, err := localappkernel.CanonicalRegistrationDatabasePath(root)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(t.Context(), db, identity, localappkernel.Options{
		Random: rand.Reader, HostInstallID: "voice-host", DataRoot: root,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	resolver := appservice.New(nil, appservice.WithLocalAppKernel(kernel))
	t.Cleanup(resolver.Close)
	svc.SetAppSlotRoutePolicyResolver(resolver)
	project := t.TempDir()
	path := filepath.Join(project, "nimi.app.yaml")
	if err := os.WriteFile(path, []byte(`schema_version: 2
app_id: test.voice
locales:
  en:
    display_name: Voice
app_access: [runtime.consume, agent.local]
ai_slots:
  - slot_id: main
    capability_contract: audio.synthesize
    local_only: true
    allowed_routes: [local]
`), 0600); err != nil {
		t.Fatal(err)
	}
	reg, err := kernel.Registrations().RegisterDevelopment(t.Context(), localappkernel.RegisterDevelopmentInput{
		AppID: "test.voice", DisplayName: "Voice", SourceRef: "local:voice", ProjectRoot: project, ManifestPath: path,
		ShellKind: 1, RawDeclaration: []string{"runtime.consume", "agent.local"}, HostExecutableDigest: "sha256:abc",
	})
	if err != nil {
		t.Fatal(err)
	}
	return accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: reg.AppID, RegisteredAppSubject: reg.RegisteredAppSubject,
		SourceGeneration: reg.SourceGeneration, DeclarationGeneration: reg.DeclarationGeneration,
		LocalAgentID: "agent-1", OperationCapability: "agent.local", SessionInvalidated: make(chan struct{}),
	}
}

func TestProtectedVoiceJobsUseAgentRouteAndAppArtifactAuthority(t *testing.T) {
	for _, contract := range []string{capabilitydriver.AudioTranscribeContract, capabilitydriver.AudioSynthesizeContract} {
		t.Run(contract, func(t *testing.T) {
			svc := newTestService(nil)
			d := protectedVoiceApp(t, svc)
			svc.jobWorkAuthorizer = newNativeMediaWorkAuthorizer(d.AccountID, d.AppID, d.RegisteredAppSubject)
			svc.requireJobWorkAuthority = true
			svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedSpeechExecutionForTest(t, contract, "speech")})
			svc.SetLocalSpeechExecutionHost(&localSpeechHostStub{entered: make(chan struct{})})
			req := &runtimev1.SubmitScenarioJobRequest{Head: &runtimev1.ScenarioRequestHead{SubjectUserId: d.AccountID}}
			if contract == capabilitydriver.AudioTranscribeContract {
				d.Operation = accountservice.LocalAppOperationConversationVoiceTranscribe
				req.Head.AppId = "runtime.agent.voice_input"
				req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE
				req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
					MimeType: "audio/wav", Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "recording")},
				}}}
				putImageArtifactRecordForTest(t, svc, "recording", &runtimeartifact.ArtifactOwner{
					AppID: d.AppID, RegisteredAppSubject: d.RegisteredAppSubject, SubjectUserID: d.AccountID,
				}, "audio/wav", []byte("original-audio"))
			} else {
				d.Operation = accountservice.LocalAppOperationConversationVoiceRender
				req.Head.AppId = "other.voice-owner"
				req.ScenarioType = runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE
				req.Spec = &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: localQwen3SpeechSpecForTest("hello")}}
			}
			ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), d)
			if contract == capabilitydriver.AudioSynthesizeContract {
				ctx = accountservice.ContextWithAgentVoiceJobOrigin(ctx, ctx, req.Head.AppId, d.AccountID, d.LocalAgentID)
			}
			ctx = executionintent.WithIntent(ctx, executionintent.Intent{
				ConfigOwner: aiconfig.LocalAgentSubsystemOwner(), CapabilityContract: contract,
				LocalLoadoutRef: "test-loadout:" + contract, Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
			})
			sub, err := svc.SubmitScenarioJob(ctx, req)
			if err != nil {
				t.Fatal(err)
			}
			job := waitLocalSpeechJobTerminal(t, svc, sub.GetJob().GetJobId())
			if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || job.GetHead().GetAppId() != req.Head.AppId ||
				len(job.GetArtifacts()) != 1 {
				t.Fatalf("agent-owned speech job: %+v", job)
			}
			if contract == capabilitydriver.AudioTranscribeContract && job.GetTranscription().GetText() != "captured transcript" {
				t.Fatalf("transcript: %+v", job.GetTranscription())
			}
			other := d
			other.RegisteredAppSubject = "different-app"
			_, err = svc.GetScenarioJob(accountservice.ContextWithAuthorizedLocalAppDecision(ctx, other), &runtimev1.GetScenarioJobRequest{JobId: job.GetJobId()})
			assertAppAIConfigError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		})
	}
}

func TestAppSpeechJobUsesSelectedSlotPresetUnlessVoiceIsExplicit(t *testing.T) {
	audio, err := os.ReadFile("../../nimillm/testdata/tone-24k.mp3")
	if err != nil {
		t.Fatal(err)
	}
	var cloudVoice atomic.Value
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ VoiceID string }
		if r.URL.Path != "/v1/speech" || json.NewDecoder(r.Body).Decode(&body) != nil {
			http.Error(w, "unexpected speech request", http.StatusBadRequest)
			return
		}
		cloudVoice.Store(body.VoiceID)
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(audio)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "aws_polly", "polly-neural-tts", server.URL, Config{AllowLoopbackEndpoint: true})
	host := installQwen3TTSAudioCppForTest(t, f.service)
	const appID = "test.voice"
	const contract = capabilitydriver.AudioSynthesizeContract
	manager := desktopManagedAppAIConfigContext("user-001", appID)
	save := func(slot, voice string, intent *runtimev1.AIConfigCapabilityIntent) {
		t.Helper()
		intent.Defaults = mustCloudDefaults(t, map[string]any{"voiceId": voice})
		saved, err := f.service.OverwriteAppAIConfig(manager, &runtimev1.OverwriteAppAIConfigRequest{
			SlotId: proto.String(slot), ExpectedRevision: "0", Config: appAIConfig(appID, intent),
		})
		if err != nil || !saved.GetCommitted() {
			t.Fatalf("OverwriteAppAIConfig(%s) = %v, %v", slot, saved, err)
		}
	}
	save("main", "Matthew", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID, Target: cloudModelTargetForDescriptor(f.descriptor, contract),
		}},
	})
	save("narration", "Vivian", localAppAIConfigIntent(contract))
	save("malformed", " Vivian ", localAppAIConfigIntent(contract))
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: appID, RegisteredAppSubject: "protected-app-principal",
		Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})
	submit := func(slot string, spec *runtimev1.SpeechSynthesizeScenarioSpec) (*runtimev1.SubmitLocalAppScenarioJobResponse, error) {
		return f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Selection: &runtimev1.AppAIConfigSelection{SlotId: slot},
			Spec:      &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechSynthesize{SpeechSynthesize: spec},
		})
	}
	for _, tc := range []struct{ name, slot, format, explicit, want string }{
		{"local_named_slot", "narration", "wav", "", "Vivian"},
		{"cloud_default", "main", "mp3", "", "Matthew"},
		{"cloud_explicit", "main", "mp3", "Joanna", "Joanna"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec := &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Hello, Nimi.", Language: "en", AudioFormat: tc.format}
			if tc.explicit != "" {
				spec.VoiceRef = &runtimev1.VoiceReference{
					Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
					Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: tc.explicit},
				}
			}
			sub, err := submit(tc.slot, spec)
			if err != nil {
				t.Fatal(err)
			}
			job := waitLocalSpeechJobTerminal(t, f.service, sub.GetJob().GetJobId())
			if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
				t.Fatalf("speech job: %v", job)
			}
			if tc.slot == "narration" {
				host.mu.Lock()
				defer host.mu.Unlock()
				plan, ok := host.synthesizePlan.(*capabilitydriver.Qwen3TTSAudioCppInvocationPlan)
				if !ok || plan.Speaker() != tc.want {
					t.Fatalf("Qwen3 plan = %v, want speaker %q", host.synthesizePlan, tc.want)
				}
			} else if got := cloudVoice.Load(); got != tc.want {
				t.Fatalf("Polly VoiceId = %v, want %q", got, tc.want)
			}
		})
	}
	t.Run("foreign_asset_does_not_fall_back", func(t *testing.T) {
		const id = "voice-owned-by-another-app"
		f.service.voiceAssets.assets[id] = &runtimev1.VoiceAsset{
			VoiceAssetId: id, AppId: "another.app", SubjectUserId: "user-001", Status: runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_ACTIVE,
		}
		f.service.voiceAssets.targets[id] = f.targetRef.Clone()
		_, err := submit("main", runtimeAgentVoiceAssetTestSpec(id))
		assertAppAIConfigError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_AI_VOICE_ASSET_SCOPE_FORBIDDEN)
	})
	t.Run("malformed_default", func(t *testing.T) {
		_, err := submit("malformed", &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Test invalid voice."})
		assertAppAIConfigError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	})
}

func TestSharedAgentSpeechJobDoesNotUseAppPresetDefaults(t *testing.T) {
	svc := newTestService(nil)
	d := protectedVoiceApp(t, svc)
	d.Operation = accountservice.LocalAppOperationConversationVoiceRender
	installQwen3TTSAudioCppForTest(t, svc)
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), d)
	ctx = accountservice.ContextWithAgentVoiceJobOrigin(ctx, ctx, d.AppID, d.AccountID, d.LocalAgentID)
	ctx = executionintent.WithIntent(ctx, executionintent.Intent{
		ConfigOwner: aiconfig.LocalAgentSubsystemOwner(), CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL, Defaults: mustCloudDefaults(t, map[string]any{"voiceId": "Vivian"}),
	})
	_, err := svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: d.AppID, SubjectUserId: d.AccountID},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
			SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Test shared voice."},
		}},
	})
	assertAppAIConfigError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID)
}

func TestPresetVoicesRespectActualConfigurationOwner(t *testing.T) {
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini-tts", "https://api.openai.com/v1", Config{})
	svc := f.service
	d := protectedVoiceApp(t, svc)
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), d)
	const contract = capabilitydriver.AudioSynthesizeContract
	capability := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID, Target: cloudModelTargetForDescriptor(f.descriptor, contract),
		}},
	}
	intent, err := executionintent.FromCapability(capability)
	if err != nil {
		t.Fatal(err)
	}
	list := func(ctx context.Context, owner *runtimev1.AIConfigOwner) (*runtimev1.ListPresetVoicesResponse, error) {
		intent.ConfigOwner = owner
		return svc.ListPresetVoicesForCapturedIntent(executionintent.WithIntent(ctx, intent), &runtimev1.ListPresetVoicesRequest{
			AppId: d.AppID, SubjectUserId: d.AccountID,
		})
	}
	for _, owner := range []*runtimev1.AIConfigOwner{nil, derivedAppAIConfigOwner(d.AppID)} {
		_, err := list(ctx, owner)
		assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	shared, err := list(ctx, aiconfig.LocalAgentSubsystemOwner())
	if err != nil || len(shared.GetVoices()) == 0 {
		t.Fatalf("shared voices: %v %v", shared, err)
	}
	restricted := context.WithValue(ctx, appRoutePolicyKey{}, runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY)
	_, err = list(restricted, aiconfig.LocalAgentSubsystemOwner())
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	d.DeclarationGeneration++
	stale := accountservice.ContextWithAuthorizedLocalAppDecision(ctx, d)
	_, err = svc.effectiveRoutePolicyConstraint(stale, d.AppID, "main", runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY)
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	manager := desktopAccountProductAIConfigContext(d.AccountID)
	svc.SetAppSlotRoutePolicyResolver(stubAppSlotRoutePolicyResolver{"nimi.desktop/main": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY})
	owner := aiconfig.AccountDefaultOwner()
	if _, err := svc.OverwriteAppAIConfig(manager, &runtimev1.OverwriteAppAIConfigRequest{
		ExpectedRevision: "0", Config: &runtimev1.AIConfig{Owner: owner, Capabilities: []*runtimev1.AIConfigCapabilityIntent{capability}},
	}); err != nil {
		t.Fatal(err)
	}
	result, err := svc.ListAppAIConfigOptions(manager, &runtimev1.ListAppAIConfigOptionsRequest{
		Owner: owner, Query: &runtimev1.ListAppAIConfigOptionsRequest_PresetVoices{PresetVoices: &runtimev1.AppAIConfigPresetVoiceOptionsQuery{}},
	})
	if err != nil || len(result.GetPresetVoices().GetOptions()) == 0 {
		t.Fatalf("account default voices: %v %v", result, err)
	}
}
