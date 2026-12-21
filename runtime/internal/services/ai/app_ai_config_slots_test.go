package ai

import (
	"context"
	"slices"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

type stubAppSlotRoutePolicyResolver map[string]runtimev1.RoutePolicyConstraint

func (r stubAppSlotRoutePolicyResolver) SlotMinimumRoutePolicy(_ context.Context, appID, slotID string) (runtimev1.RoutePolicyConstraint, bool) {
	if slotID == "" {
		slotID = "main"
	}
	return r[appID+"/"+slotID], r != nil
}

func TestAccountDefaultOwnerManagerAuthorizedAndLocalAppDenied(t *testing.T) {
	svc := newTestService(nil)
	managerCtx := desktopAccountProductAIConfigContext("account-1")
	accountDefaultOwner := aiconfig.AccountDefaultOwner()

	// Empty account_default returns revision "0" cleanly.
	readEmpty, err := svc.GetAppAIConfig(managerCtx, &runtimev1.GetAppAIConfigRequest{Owner: accountDefaultOwner})
	if err != nil {
		t.Fatalf("GetAppAIConfig(account_default empty): %v", err)
	}
	if readEmpty.GetRevision() != "0" || len(readEmpty.GetConfig().GetCapabilities()) != 0 {
		t.Fatalf("empty account_default = rev=%q caps=%d", readEmpty.GetRevision(), len(readEmpty.GetConfig().GetCapabilities()))
	}

	// Overwrite account_default with text.generate local intent.
	written, err := svc.OverwriteAppAIConfig(managerCtx, &runtimev1.OverwriteAppAIConfigRequest{
		ExpectedRevision: "0",
		Config: &runtimev1.AIConfig{
			Owner:        accountDefaultOwner,
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{localAppAIConfigIntent("text.generate")},
		},
	})
	if err != nil {
		t.Fatalf("OverwriteAppAIConfig(account_default): %v", err)
	}
	if written.GetRevision() == "" || written.GetRevision() == aiconfig.InitialRevision || written.GetConfig().GetOwner().GetAccountDefault() == nil {
		t.Fatalf("written account_default = %+v", written)
	}

	// Local App caller cannot assert account_default; non-manager protected principal is unauthorized.
	localCtx := localAppAIConfigContext("account-1", "app.example", accountservice.LocalAppOperationAppAIConfigRead)
	_, err = svc.GetAppAIConfig(localCtx, &runtimev1.GetAppAIConfigRequest{Owner: accountDefaultOwner})
	assertAppAIConfigError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID)

	nonManagerCtx := protectedAppAIConfigPrincipalContext("account-1", "app.example")
	_, err = svc.GetAppAIConfig(nonManagerCtx, &runtimev1.GetAppAIConfigRequest{Owner: accountDefaultOwner})
	assertAppAIConfigError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	_, err = svc.OverwriteAppAIConfig(nonManagerCtx, &runtimev1.OverwriteAppAIConfigRequest{
		ExpectedRevision: written.GetRevision(),
		Config: &runtimev1.AIConfig{
			Owner:        accountDefaultOwner,
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{localAppAIConfigIntent("text.generate")},
		},
	})
	assertAppAIConfigError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
}

func TestSeedAppAIConfigFromAccountDefaultIdempotentAndRespectsLocalOnly(t *testing.T) {
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://api.openai.com/v1", Config{})
	svc := f.service
	svc.SetAppSlotRoutePolicyResolver(stubAppSlotRoutePolicyResolver{
		"app.seeded/private": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
	})
	managerCtx := desktopAccountProductAIConfigContext("user-001")

	// Install account default containing Cloud text.generate + Local audio.transcribe.
	_, err := svc.OverwriteAppAIConfig(managerCtx, &runtimev1.OverwriteAppAIConfigRequest{
		ExpectedRevision: "0",
		Config: &runtimev1.AIConfig{
			Owner: aiconfig.AccountDefaultOwner(),
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{
				{
					CapabilityContract: "text.generate",
					Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
						ConnectorRef: f.connectorID,
						Target:       cloudModelTargetForDescriptor(f.descriptor, "text.generate"),
					}},
				},
				localAppAIConfigIntent("audio.transcribe"),
			},
		},
	})
	if err != nil {
		t.Fatalf("write account_default: %v", err)
	}

	// Pre-populate "main" slot so seeding must NOT overwrite it.
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "user-001",
		appAIConfig("app.seeded", localAppAIConfigIntent("image.generate"))); err != nil {
		t.Fatal(err)
	}

	seedCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            "user-001",
		AppID:                "app.seeded",
		RegisteredAppSubject: "subject-seeded",
		Operation:            accountservice.LocalAppOperationAppAIConfigSeedFromAccountDefault,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  "runtime.ai.app-config.seed-from-account-default",
	})
	resp, err := svc.SeedAppAIConfigFromAccountDefault(seedCtx, &runtimev1.SeedAppAIConfigFromAccountDefaultRequest{
		Slots: []*runtimev1.SeedSlotSpec{
			{SlotId: "main", CapabilityContracts: []string{"text.generate"}},
			{SlotId: "cloud-ok", CapabilityContracts: []string{"text.generate"}},
			{SlotId: "private", CapabilityContracts: []string{"text.generate", "audio.transcribe"}},
			{SlotId: "req-local", CapabilityContracts: []string{"text.generate"}, RoutePolicy: runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY},
		},
	})
	if err != nil {
		t.Fatalf("SeedAppAIConfigFromAccountDefault: %v", err)
	}
	if !slices.Equal(resp.GetSeededSlots(), []string{"cloud-ok", "private"}) {
		t.Fatalf("seeded slots = %v, want [cloud-ok private]", resp.GetSeededSlots())
	}
	if !slices.Equal(resp.GetMissingSlots(), []string{"req-local"}) {
		t.Fatalf("missing slots = %v, want [req-local]", resp.GetMissingSlots())
	}

	// Verify manifest local-only "private" slot ONLY received local audio.transcribe (never Cloud text.generate).
	readCtx := localAppAIConfigContext("user-001", "app.seeded", accountservice.LocalAppOperationAppAIConfigRead)
	priv, err := svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{SlotId: proto.String("private")})
	if err != nil {
		t.Fatalf("read private slot: %v", err)
	}
	if len(priv.GetConfig().GetCapabilities()) != 1 || priv.GetConfig().GetCapabilities()[0].GetCapabilityContract() != "audio.transcribe" {
		t.Fatalf("private slot caps = %+v, want only local audio.transcribe", priv.GetConfig().GetCapabilities())
	}

	// Verify existing "main" slot was NOT overwritten.
	mainSlot, err := svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{SlotId: proto.String("main")})
	if err != nil {
		t.Fatalf("read main slot: %v", err)
	}
	if len(mainSlot.GetConfig().GetCapabilities()) != 1 || mainSlot.GetConfig().GetCapabilities()[0].GetCapabilityContract() != "image.generate" {
		t.Fatalf("main slot overwritten = %+v", mainSlot.GetConfig().GetCapabilities())
	}

	// Second call is idempotent — already-seeded slots are neither re-seeded nor missing.
	resp2, err := svc.SeedAppAIConfigFromAccountDefault(seedCtx, &runtimev1.SeedAppAIConfigFromAccountDefaultRequest{
		Slots: []*runtimev1.SeedSlotSpec{
			{SlotId: "cloud-ok", CapabilityContracts: []string{"text.generate"}},
		},
	})
	if err != nil {
		t.Fatalf("second seed: %v", err)
	}
	if len(resp2.GetSeededSlots()) != 0 || len(resp2.GetMissingSlots()) != 0 {
		t.Fatalf("second seed = seeded=%v missing=%v, want empty", resp2.GetSeededSlots(), resp2.GetMissingSlots())
	}
}

func TestDeleteAppAIConfigSlotAndOverwriteSlotCreation(t *testing.T) {
	svc := newTestService(nil)
	writeCtx := desktopManagedAppAIConfigContext("account-1", "app.slots")

	// Idempotent slot creation via OverwriteAppAIConfig(slot_id="voice", expected_revision="0").
	created, err := svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("voice"),
		ExpectedRevision: "0",
		Config:           appAIConfig("app.slots", localAppAIConfigIntent("audio.synthesize")),
	})
	if err != nil {
		t.Fatalf("create slot voice: %v", err)
	}
	if created.GetRecord().GetSlotId() != "voice" || created.GetRevision() == "" || created.GetRevision() == aiconfig.InitialRevision {
		t.Fatalf("created slot = %+v", created)
	}

	// Stale revision on delete reports revision conflict without deleting.
	conflict, err := svc.DeleteAppAIConfigSlot(writeCtx, &runtimev1.DeleteAppAIConfigSlotRequest{
		Owner:            appAIConfigOwner("app.slots"),
		SlotId:           "voice",
		ExpectedRevision: "99",
	})
	if err != nil || conflict.GetDeleted() || conflict.GetReasonCode() != runtimev1.ReasonCode_AI_CONFIG_REVISION_CONFLICT || conflict.GetRevision() != created.GetRevision() {
		t.Fatalf("stale delete = %+v, err=%v", conflict, err)
	}

	// Matching revision deletes slot cleanly and leaves ReasonCode UNSPECIFIED.
	deleted, err := svc.DeleteAppAIConfigSlot(writeCtx, &runtimev1.DeleteAppAIConfigSlotRequest{
		Owner:            appAIConfigOwner("app.slots"),
		SlotId:           "voice",
		ExpectedRevision: created.GetRevision(),
	})
	if err != nil || !deleted.GetDeleted() || deleted.GetRevision() != aiconfig.InitialRevision ||
		deleted.GetReasonCode() != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		t.Fatalf("delete slot voice = %+v, err=%v", deleted, err)
	}

	// Deleting again returns NotFound + AI_CONFIG_NOT_FOUND.
	_, err = svc.DeleteAppAIConfigSlot(writeCtx, &runtimev1.DeleteAppAIConfigSlotRequest{
		Owner:            appAIConfigOwner("app.slots"),
		SlotId:           "voice",
		ExpectedRevision: created.GetRevision(),
	})
	assertAppAIConfigError(t, err, codes.NotFound, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
}

func TestUniversalLocalOnlyRejectsPrePopulatedCloudExternalAndRemoteURLs(t *testing.T) {
	svc := newTestService(nil)
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "local-text", "app.gguf")})
	svc.SetLocalTextExecutionHost(&localTextHostStub{
		result: localexecution.TextResult{Text: "offline ok", FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP},
	})

	// 1. Pre-populated Cloud intent with RoutePolicyConstraint_LOCAL_ONLY must fail closed.
	cloudCtx := executionintent.WithIntent(scenarioJobUserContext("app.localonly", "account-1"), executionintent.Intent{
		CapabilityContract: "text.generate",
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       "conn-1",
		CloudModelTarget:   cloudModelTarget("openai", "gpt-6-luna", "text.generate"),
	})
	_, err := svc.ExecuteScenario(cloudCtx, &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "app.localonly",
			SubjectUserId: "account-1",
			RoutePolicy:   runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}},
				},
			},
		},
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	// 2. Pre-populated External intent with manifest-derived LOCAL_ONLY floor must fail closed even when request omits route_policy.
	svc.SetAppSlotRoutePolicyResolver(stubAppSlotRoutePolicyResolver{
		"app.localonly/private": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
	})
	extCtx := executionintent.WithIntent(scenarioJobUserContext("app.localonly", "account-1"), executionintent.Intent{
		CapabilityContract:  "text.generate",
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: "ext-1",
		ExternalTargetRef:   "model-1",
	})
	_, err = svc.ExecuteScenario(extCtx, &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "app.localonly",
			SubjectUserId: "account-1",
			Selection:     &runtimev1.AppAIConfigSelection{SlotId: "private"},
		},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}},
				},
			},
		},
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	// 3. Local route with LOCAL_ONLY rejects non-data: image URL.
	localCtx := executionintent.WithIntent(scenarioJobUserContext("app.localonly", "account-1"), executionintent.Intent{
		CapabilityContract: "text.generate",
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	_, err = svc.ExecuteScenario(localCtx, &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "app.localonly",
			SubjectUserId: "account-1",
			RoutePolicy:   runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input: []*runtimev1.ChatMessage{{
						Role: "user",
						Parts: []*runtimev1.ChatContentPart{{
							Type:    runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
							Content: &runtimev1.ChatContentPart_ImageUrl{ImageUrl: &runtimev1.ChatContentImageURL{Url: "https://example.com/pic.png"}},
						}},
					}},
				},
			},
		},
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	// 4. PresetVoices query fails closed for missing slot and returns voices from the named "voice" slot.
	voiceFixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini-tts", "https://api.openai.com/v1", Config{})
	voiceReadCtx := localAppAIConfigContext("user-001", "app.voice-slot", accountservice.LocalAppOperationAppAIConfigOptionsList)
	_, err = voiceFixture.service.ListAppAIConfigOptions(voiceReadCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_PresetVoices{
			PresetVoices: &runtimev1.AppAIConfigPresetVoiceOptionsQuery{
				SlotId: proto.String("voice"),
			},
		},
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)

	voiceWriteCtx := desktopManagedAppAIConfigContext("user-001", "app.voice-slot")
	if _, err := voiceFixture.service.OverwriteAppAIConfig(voiceWriteCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("voice"),
		ExpectedRevision: "0",
		Config: appAIConfig("app.voice-slot", &runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: capabilitydriver.AudioSynthesizeContract,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: voiceFixture.connectorID,
				Target:       cloudModelTargetForDescriptor(voiceFixture.descriptor, capabilitydriver.AudioSynthesizeContract),
			}},
		}),
	}); err != nil {
		t.Fatalf("configure voice slot: %v", err)
	}
	respVoices, err := voiceFixture.service.ListAppAIConfigOptions(voiceReadCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_PresetVoices{
			PresetVoices: &runtimev1.AppAIConfigPresetVoiceOptionsQuery{
				SlotId: proto.String("voice"),
			},
		},
	})
	if err != nil || len(respVoices.GetPresetVoices().GetOptions()) == 0 {
		t.Fatalf("ListAppAIConfigOptions(PresetVoices configured voice slot) = %+v, err=%v", respVoices, err)
	}
}

func TestLocalOnlyRejectsRemoteAudioVideoAndMediaInputs(t *testing.T) {
	svc := newTestService(nil)
	const localOnly = runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY
	ctx := executionintent.WithIntent(t.Context(), executionintent.Intent{
		CapabilityContract: "text.generate", Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedTextExecutionForTest(t, "local-text", "app.gguf")})
	for _, part := range []*runtimev1.ChatContentPart{
		{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL, Content: &runtimev1.ChatContentPart_VideoUrl{VideoUrl: "https://example.invalid/movie"}},
		{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL, Content: &runtimev1.ChatContentPart_AudioUrl{AudioUrl: "https://example.invalid/speech"}},
	} {
		_, err := svc.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.restricted", SubjectUserId: "user", RoutePolicy: localOnly},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Parts: []*runtimev1.ChatContentPart{part}}},
			}}},
		})
		assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
	ref := &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://example.invalid/input"}}
	inputs := []*runtimev1.MediaInputItem{{Ref: ref}}
	restricted := context.WithValue(t.Context(), appRoutePolicyKey{}, localOnly)
	for _, spec := range []*runtimev1.ScenarioSpec{
		{Spec: &runtimev1.ScenarioSpec_ImageUpscale{ImageUpscale: &runtimev1.MediaUpscaleScenarioSpec{Inputs: inputs}}},
		{Spec: &runtimev1.ScenarioSpec_VideoUpscale{VideoUpscale: &runtimev1.MediaUpscaleScenarioSpec{Inputs: inputs}}},
		{Spec: &runtimev1.ScenarioSpec_VideoPortraitAnimate{VideoPortraitAnimate: &runtimev1.VideoPortraitAnimateScenarioSpec{Inputs: inputs}}},
		{Spec: &runtimev1.ScenarioSpec_VideoTransform{VideoTransform: &runtimev1.VideoTransformScenarioSpec{Inputs: inputs}}},
		{Spec: &runtimev1.ScenarioSpec_TextDecide{TextDecide: &runtimev1.TextDecideScenarioSpec{Inputs: inputs}}},
	} {
		intent := executionintent.Intent{Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL}
		err := enforceLocalRouteRemoteInputPolicy(restricted, intent, spec)
		assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

func TestSlotPolicyChangeBlocksStoredSelectionWithoutRewritingIt(t *testing.T) {
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://api.openai.com/v1", Config{})
	const id = "app.restricted"
	cfg := appAIConfig(id, &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       cloudModelTargetForDescriptor(f.descriptor, "text.generate"),
		}},
	})
	ctx := desktopManagedAppAIConfigContext("user-001", id)
	saved, err := f.service.OverwriteAppAIConfig(ctx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: cfg, SlotId: proto.String("private"), ExpectedRevision: "0",
	})
	if err != nil || !saved.Committed {
		t.Fatalf("setup: %v %v", saved, err)
	}
	for _, policy := range []stubAppSlotRoutePolicyResolver{
		{id + "/private": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY},
		nil, // current declaration unavailable
	} {
		f.service.SetAppSlotRoutePolicyResolver(policy)
		read, err := f.service.GetAppAIConfig(ctx, &runtimev1.GetAppAIConfigRequest{Owner: cfg.Owner, SlotId: proto.String("private")})
		if err != nil || !proto.Equal(read.Config, saved.Config) || read.Revision != saved.Revision ||
			(read.RoutePolicy == nil) != (policy == nil) ||
			(policy != nil && read.GetRoutePolicy() != runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY) ||
			len(read.EffectiveSelections) != 1 || read.EffectiveSelections[0].State != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED ||
			!slices.Contains(read.EffectiveSelections[0].Reasons, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED.String()) {
			t.Fatalf("expected a retained but blocked selection: %v %v", read, err)
		}
		_, _, err = f.service.resolveScenarioExecutionIntent(scenarioJobUserContext(id, "user-001"), &runtimev1.ScenarioRequestHead{
			AppId: id, SubjectUserId: "user-001", Selection: &runtimev1.AppAIConfigSelection{SlotId: "private"},
		}, "text.generate")
		assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
	}
}

func TestOverwriteAppAIConfigRejectsNonLocalIntentsOnLocalOnlySlot(t *testing.T) {
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://api.openai.com/v1", Config{})
	svc := f.service
	svc.SetAppSlotRoutePolicyResolver(stubAppSlotRoutePolicyResolver{
		"app.localonly/private": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
	})
	writeCtx := desktopManagedAppAIConfigContext("user-001", "app.localonly")
	readCtx := localAppAIConfigContext("user-001", "app.localonly", accountservice.LocalAppOperationAppAIConfigRead)

	for slot, want := range map[string]runtimev1.RoutePolicyConstraint{
		"main":    runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_UNSPECIFIED,
		"private": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
	} {
		read, err := svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{SlotId: proto.String(slot)})
		if err != nil || read.Record != nil || read.RoutePolicy == nil || read.GetRoutePolicy() != want {
			t.Fatalf("policy for empty slot %q: %v %v", slot, read, err)
		}
	}

	// Cloud intent written to a LOCAL_ONLY slot fails closed with AI_ROUTE_UNSUPPORTED.
	cloudCfg := appAIConfig("app.localonly", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       cloudModelTargetForDescriptor(f.descriptor, "text.generate"),
		}},
	})
	_, err := svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("private"),
		ExpectedRevision: "0",
		Config:           cloudCfg,
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	// External intent written to a LOCAL_ONLY slot fails closed with AI_ROUTE_UNSUPPORTED.
	externalCfg := appAIConfig("app.localonly", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_External{External: &runtimev1.AIConfigExternalIntent{
			ExecutorRef: "ext-1",
			TargetRef:   "model-1",
		}},
	})
	_, err = svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("private"),
		ExpectedRevision: "0",
		Config:           externalCfg,
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)

	// Nothing was persisted for the rejected slot writes.
	absent, err := svc.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{SlotId: proto.String("private")})
	if err != nil || absent.GetConfig() != nil || absent.GetRevision() != aiconfig.InitialRevision {
		t.Fatalf("rejected LOCAL_ONLY write persisted state: %+v err=%v", absent, err)
	}

	// Local intent written to the same LOCAL_ONLY slot succeeds.
	written, err := svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("private"),
		ExpectedRevision: "0",
		Config:           appAIConfig("app.localonly", localAppAIConfigIntent("text.generate")),
	})
	if err != nil || !written.GetCommitted() || written.GetRecord().GetSlotId() != "private" {
		t.Fatalf("OverwriteAppAIConfig(local on LOCAL_ONLY slot) = %+v, err=%v", written, err)
	}

	// Non-LOCAL_ONLY slot on the same App still accepts Cloud intent.
	mainWritten, err := svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("main"),
		ExpectedRevision: "0",
		Config:           cloudCfg,
	})
	if err != nil || !mainWritten.GetCommitted() || mainWritten.GetRecord().GetSlotId() != "main" {
		t.Fatalf("OverwriteAppAIConfig(cloud on non-LOCAL_ONLY slot) = %+v, err=%v", mainWritten, err)
	}
}

func TestListAppAIConfigPresetVoiceOptionsEnforcesNamedSlotRoutePolicy(t *testing.T) {
	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini-tts", "https://api.openai.com/v1", Config{})
	svc := f.service
	writeCtx := desktopManagedAppAIConfigContext("user-001", "app.voice-slots")
	optionsCtx := localAppAIConfigContext("user-001", "app.voice-slots", accountservice.LocalAppOperationAppAIConfigOptionsList)

	// Commit a Cloud audio.synthesize intent on named slot "voice".
	cloudVoiceCfg := appAIConfig("app.voice-slots", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: capabilitydriver.AudioSynthesizeContract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       cloudModelTargetForDescriptor(f.descriptor, capabilitydriver.AudioSynthesizeContract),
		}},
	})
	if _, err := svc.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		SlotId:           proto.String("voice"),
		ExpectedRevision: "0",
		Config:           cloudVoiceCfg,
	}); err != nil {
		t.Fatalf("OverwriteAppAIConfig(voice cloud): %v", err)
	}

	// Direction 1: main=LOCAL_ONLY, voice=UNSPECIFIED -> cloud preset voices for "voice" slot MUST succeed.
	svc.SetAppSlotRoutePolicyResolver(stubAppSlotRoutePolicyResolver{
		"app.voice-slots/main": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
	})
	allowedResp, err := svc.ListAppAIConfigOptions(optionsCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_PresetVoices{
			PresetVoices: &runtimev1.AppAIConfigPresetVoiceOptionsQuery{SlotId: proto.String("voice")},
		},
	})
	if err != nil {
		t.Fatalf("ListAppAIConfigOptions(voice cloud when main=LOCAL_ONLY): %v", err)
	}
	if len(allowedResp.GetPresetVoices().GetOptions()) == 0 {
		t.Fatalf("expected non-empty preset voice options for cloud voice slot, got %+v", allowedResp.GetPresetVoices())
	}

	// Direction 2: main=UNSPECIFIED, voice=LOCAL_ONLY -> cloud preset voices for "voice" slot MUST fail closed.
	svc.SetAppSlotRoutePolicyResolver(stubAppSlotRoutePolicyResolver{
		"app.voice-slots/voice": runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
	})
	_, err = svc.ListAppAIConfigOptions(optionsCtx, &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_PresetVoices{
			PresetVoices: &runtimev1.AppAIConfigPresetVoiceOptionsQuery{SlotId: proto.String("voice")},
		},
	})
	assertAppAIConfigError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED)
}
