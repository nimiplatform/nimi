package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestPublicChatContextMetadataZeroWindowOnCustomProxyAndAlternateDialect(t *testing.T) {
	t.Run("official endpoint and audited dialect adopts catalog context window", func(t *testing.T) {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://api.openai.com/v1", Config{})
		targetRef := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
			ConnectorID:     f.connectorID,
			Provider:        "openai",
			ProviderModelID: "gpt-6-luna",
			WireDialect:     nimillm.DialectOpenAIResponses,
		}}
		window, catVer, modRev, provider, _, err := f.service.ResolvePublicChatTextContextMetadata(
			scenarioJobUserContext("nimi.desktop", "user-001"),
			runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			"gpt-6-luna",
			targetRef,
		)
		if err != nil {
			t.Fatalf("ResolvePublicChatTextContextMetadata(official): %v", err)
		}
		if window == 0 || catVer == "" || modRev == "" || provider != "openai" {
			t.Fatalf("official catalog target got window=%d cat=%q rev=%q provider=%q, want positive catalog window", window, catVer, modRev, provider)
		}
	})

	t.Run("custom proxy endpoint with official model name gets contextWindow 0", func(t *testing.T) {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://proxy.example.com/v1", Config{})
		targetRef := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
			ConnectorID:     f.connectorID,
			Provider:        "openai",
			ProviderModelID: "gpt-6-luna",
			WireDialect:     nimillm.DialectOpenAIResponses,
		}}
		window, catVer, modRev, provider, _, err := f.service.ResolvePublicChatTextContextMetadata(
			scenarioJobUserContext("nimi.desktop", "user-001"),
			runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			"gpt-6-luna",
			targetRef,
		)
		if err != nil {
			t.Fatalf("ResolvePublicChatTextContextMetadata(proxy): %v", err)
		}
		if window != 0 || catVer != "" || modRev != "" || provider != "openai" {
			t.Fatalf("custom proxy leaked official window: window=%d cat=%q rev=%q provider=%q, want window=0 without catalog metadata", window, catVer, modRev, provider)
		}
	})

	t.Run("official endpoint with alternate dialect gets contextWindow 0", func(t *testing.T) {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://api.openai.com/v1", Config{})
		targetRef := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
			ConnectorID:     f.connectorID,
			Provider:        "openai",
			ProviderModelID: "gpt-6-luna",
			WireDialect:     nimillm.DialectOpenAIChatCompletions,
		}}
		window, catVer, modRev, provider, _, err := f.service.ResolvePublicChatTextContextMetadata(
			scenarioJobUserContext("nimi.desktop", "user-001"),
			runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			"gpt-6-luna",
			targetRef,
		)
		if err != nil {
			t.Fatalf("ResolvePublicChatTextContextMetadata(alternate dialect): %v", err)
		}
		if window != 0 || catVer != "" || modRev != "" || provider != "openai" {
			t.Fatalf("alternate dialect leaked official window: window=%d cat=%q rev=%q provider=%q, want window=0 without catalog metadata", window, catVer, modRev, provider)
		}
	})
}

func TestCloudResolvedAssemblyFreezesWindowWithoutDuplicateDialectFields(t *testing.T) {
	// An official catalog row supplies a positive window.
	official := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://api.openai.com/v1", Config{})
	const appID = "app.frozen-identity"
	head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001", TimeoutMs: 10_000}
	writeCtx := protectedAppAIConfigPrincipalContext("user-001", appID)
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.TextGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: official.connectorID,
			Target: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-6-luna",
				WireDialect:  nimillm.DialectOpenAIResponses,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
			},
		}},
	}
	if _, err := official.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: appAIConfig(appID, intent), ExpectedRevision: "0",
	}); err != nil {
		t.Fatal(err)
	}
	req := &runtimev1.ExecuteScenarioRequest{
		Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hi"}},
			},
		}},
	}
	eff, err := official.service.captureCloudTextEffectiveInputs(scenarioJobUserContext(appID, "user-001"), head, req, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
	if err != nil {
		t.Fatalf("captureCloudTextEffectiveInputs(official): %v", err)
	}
	defer eff.release()
	if eff.resolvedAssembly.ContextWindowTokens == 0 {
		t.Fatal("official assembly missing ContextWindowTokens")
	}
	if eff.resolvedAssembly.wireDialect() != nimillm.DialectOpenAIResponses {
		t.Fatalf("wireDialect() = %q, want openai.responses", eff.resolvedAssembly.wireDialect())
	}
	rawJSON, err := json.Marshal(eff.resolvedAssembly)
	if err != nil {
		t.Fatal(err)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(rawJSON, &top); err != nil {
		t.Fatal(err)
	}
	if _, dup := top["wire_dialect"]; dup {
		t.Fatalf("cloudResolvedAssembly must not duplicate top-level wire_dialect: %s", string(rawJSON))
	}
	if _, dup := top["provider_binding_id"]; dup {
		t.Fatalf("cloudResolvedAssembly must not duplicate top-level provider_binding_id: %s", string(rawJSON))
	}

	// Custom proxy OpenAI capture captures + 0 context window.
	proxy := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", "https://proxy.example.com/v1", Config{})
	proxyIntent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.TextGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: proxy.connectorID,
			Target: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-6-luna",
				WireDialect:  nimillm.DialectOpenAIResponses,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			},
		}},
	}
	if _, err := proxy.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: appAIConfig(appID, proxyIntent), ExpectedRevision: "0",
	}); err != nil {
		t.Fatal(err)
	}
	proxyEff, err := proxy.service.captureCloudTextEffectiveInputs(scenarioJobUserContext(appID, "user-001"), head, req, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
	if err != nil {
		t.Fatalf("captureCloudTextEffectiveInputs(proxy): %v", err)
	}
	defer proxyEff.release()
	if proxyEff.resolvedAssembly.ContextWindowTokens != 0 {
		t.Fatalf("proxy assembly leaked ContextWindowTokens=%d, want 0", proxyEff.resolvedAssembly.ContextWindowTokens)
	}

	// A captured window remains valid independent of how the model was selected.
	badReq := cloudImageJobRequest("test")
	badReq.Head = head
	draft, err := newCloudResolvedAssembly(
		cloudResolvedRequestMedia,
		aicapabilities.ImageGenerate,
		cloudImplementationIdentityForTarget("openai", aicapabilities.ImageGenerate),
		&runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "gpt-image-2.6-flare",
			WireDialect:  nimillm.DialectOpenAIImages,
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		},
		proxyEff.connector, nil,
		nil,
		badReq,
		runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		cloudMediaStreamNone,
		"trace-window-roundtrip",
		appID,
		"user-001",
		nil,
	)
	if err != nil {
		t.Fatalf("newCloudResolvedAssembly: %v", err)
	}
	draft.ContextWindowTokens = 128000
	if err := validateCloudResolvedAssemblyDraft(draft); err != nil {
		t.Fatal(err)
	}
	validPersisted, err := cloneCloudResolvedAssembly(draft)
	if err != nil {
		t.Fatalf("cloneCloudResolvedAssembly: %v", err)
	}
	validPersisted.CredentialCustodyRef = "custody-ref-r040"
	if err := validateCloudResolvedAssembly(validPersisted); err != nil {
		t.Fatalf("expected valid catalog persisted assembly to pass, got %v", err)
	}
	for _, window := range []uint64{0, 128000} {
		validPersisted.ContextWindowTokens = window
		roundTrip, err := cloneCloudResolvedAssembly(validPersisted)
		if err != nil || roundTrip.ContextWindowTokens != window {
			t.Fatalf("captured context window %d changed: %v", window, err)
		}
		if err := validateCloudResolvedAssembly(roundTrip); err != nil {
			t.Fatal(err)
		}
	}

	// Provider bindings must remain explicit during recovery.
	azureConnector := connector.ConnectorRecord{
		ConnectorID:   "conn-azure-r040",
		Kind:          runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:     runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:       "user-001",
		Provider:      "azure",
		Endpoint:      "https://example.openai.azure.com/openai/v1",
		Status:        runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		HasCredential: true,
		AzureDeployments: &connector.AzureDeploymentsConfig{
			Deployments: []connector.AzureDeployment{{
				ProviderModelID: "gpt-image-2.6-flare",
				DeploymentName:  "valid-azure-deployment",
			}},
		},
	}
	azureTargetRaw, err := json.Marshal(map[string]any{
		"provider":      "azure",
		"model_id":      "gpt-image-2.6-flare",
		"wire_dialect":  nimillm.DialectOpenAIImages,
		"target_source": "CLOUD_MODEL_TARGET_SOURCE_DIRECT",
	})
	if err != nil {
		t.Fatal(err)
	}
	azureEmptyBinding, err := cloneCloudResolvedAssembly(validPersisted)
	if err != nil {
		t.Fatal(err)
	}
	azureEmptyBinding.Connector = azureConnector
	azureEmptyBinding.CloudTarget = azureTargetRaw
	if err := validateCloudResolvedAssembly(azureEmptyBinding); err == nil {
		t.Fatal("expected Azure assembly with empty target.ProviderBindingId to fail validateCloudResolvedAssembly despite valid Connector.AzureDeployments")
	}

	bedrockConnector := connector.ConnectorRecord{
		ConnectorID:   "conn-bedrock-r040",
		Kind:          runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:     runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:       "user-001",
		Provider:      "bedrock",
		Endpoint:      "https://bedrock-runtime.us-east-1.amazonaws.com",
		Status:        runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		HasCredential: true,
		BedrockInvocations: &connector.BedrockInvocationsConfig{
			Invocations: []connector.BedrockInvocation{{
				ProviderModelID:   "amazon.nova-canvas-v1:0",
				InvocationModelID: "us.amazon.nova-canvas-v1:0",
			}},
		},
	}
	bedrockTargetRaw, err := json.Marshal(map[string]any{
		"provider":      "bedrock",
		"model_id":      "amazon.nova-canvas-v1:0",
		"wire_dialect":  nimillm.DialectOpenAIImages,
		"target_source": "CLOUD_MODEL_TARGET_SOURCE_DIRECT",
	})
	if err != nil {
		t.Fatal(err)
	}
	bedrockEmptyBinding, err := cloneCloudResolvedAssembly(validPersisted)
	if err != nil {
		t.Fatal(err)
	}
	bedrockEmptyBinding.Connector = bedrockConnector
	bedrockEmptyBinding.CloudTarget = bedrockTargetRaw
	if err := validateCloudResolvedAssembly(bedrockEmptyBinding); err == nil {
		t.Fatal("expected Bedrock assembly with empty target.ProviderBindingId to fail validateCloudResolvedAssembly despite valid Connector.BedrockInvocations")
	}

	// Persisted Voice Job assembly carries frozen quirks (dashscope.voice voice_contract)
	// and recovery rebuild passes those exact frozen quirks into CloudDialectTarget without re-querying live catalog.
	voiceReq := &runtimev1.SubmitScenarioJobRequest{
		Head:          head,
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{
					TextDescription: &runtimev1.VoiceT2VInput{InstructionText: "warm calm voice"},
				},
			},
		}},
	}
	dashConn := connector.ConnectorRecord{
		ConnectorID:   "conn-dashscope-voice-r040",
		Kind:          runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:     runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:       "user-001",
		Provider:      "dashscope",
		Endpoint:      "https://dashscope.aliyuncs.com/compatible-mode/v1",
		Status:        runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		HasCredential: true,
	}
	voiceAssembly, err := newCloudResolvedAssembly(
		cloudResolvedRequestVoiceWorkflow,
		aicapabilities.VoiceCreate,
		cloudImplementationIdentityForTarget("dashscope", aicapabilities.VoiceCreate),
		&runtimev1.CloudModelTarget{
			Provider:     "dashscope",
			ModelId:      "cosyvoice-v3.5-plus",
			WireDialect:  nimillm.DialectDashScopeVoice,
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		},
		dashConn, connector.DialectQuirksForTarget("dashscope", nimillm.DialectDashScopeVoice, "cosyvoice-v3.5-plus", nil),
		nil,
		voiceReq,
		runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		cloudMediaStreamNone,
		"trace-dashscope-voice-quirks",
		appID,
		"user-001",
		&cloudVoiceWorkflowCapture{
			Provider:          "dashscope",
			ModelID:           "cosyvoice-v3.5-plus",
			APIModelID:        "cosyvoice-v3.5-plus",
			WorkflowType:      "text_description",
			WorkflowModelID:   "voice-enrollment",
			WorkflowFamily:    "cosyvoice",
			OutputPersistence: "provider_persistent",
		},
	)
	if err != nil {
		t.Fatalf("newCloudResolvedAssembly(dashscope.voice): %v", err)
	}
	voiceAssembly.CredentialCustodyRef = "custody-dashscope-voice-r040"
	if voiceAssembly.Quirks == nil || voiceAssembly.Quirks.Values["voice_contract"] != "cosyvoice" {
		t.Fatalf("captured dashscope.voice assembly Quirks = %+v, want voice_contract=cosyvoice", voiceAssembly.Quirks)
	}
	// Mutate the frozen quirks on the persisted copy and verify recovery rebuild preserves the frozen value verbatim.
	voiceAssembly.Quirks.Values["voice_contract"] = "frozen-custom-contract"
	persistedVoice, err := cloneCloudResolvedAssembly(voiceAssembly)
	if err != nil {
		t.Fatalf("cloneCloudResolvedAssembly(voice): %v", err)
	}
	rebuiltVoice, err := proxy.service.cloudVoiceWorkflowEffectiveInputsFromResolvedAssembly(persistedVoice)
	if err != nil {
		t.Fatalf("cloudVoiceWorkflowEffectiveInputsFromResolvedAssembly: %v", err)
	}
	if rebuiltVoice.target.Quirks == nil || rebuiltVoice.target.Quirks.Values["voice_contract"] != "frozen-custom-contract" {
		t.Fatalf("rebuilt voice target Quirks = %+v, want frozen-custom-contract (must not re-query live catalog)", rebuiltVoice.target.Quirks)
	}
	_ = context.Background()
}

func TestDiscoveredContextFlowsFromPickerToTextCaptureAndAgent(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1beta/models" {
			t.Errorf("unexpected upstream request: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"models":[
			{"name":"models/day-zero-window","inputTokenLimit":150000,"supportedGenerationMethods":["generateContent"]},
			{"name":"models/other-window","supportedGenerationMethods":["generateContent"]},
			{"name":"models/gemini-3.5-flash-lite","inputTokenLimit":75000,"supportedGenerationMethods":["generateContent"]}
		]}`)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-3.5-flash-lite", server.URL, Config{AllowLoopbackEndpoint: true})
	f.connectorService.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{AllowLoopbackEndpoint: true}))
	const appID = "app.discovery-window"
	const account = "user-001"
	for i, tc := range []struct {
		id     string
		source runtimev1.CloudModelTargetSource
		window uint64
	}{
		{"day-zero-window", runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED, 150000},
		{"other-window", runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED, 0},
		{"gemini-3.5-flash-lite", runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG, 75000},
	} {
		t.Run(tc.id, func(t *testing.T) {
			query := &runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: f.connectorID, CapabilityContract: aicapabilities.TextGenerate, Search: tc.id, RefreshLive: i == 0}
			options, _, err := connector.ListAIConfigCloudTargetOptions(f.context, f.service.connStore, f.service.speechCatalog, account, query, 100)
			if err != nil || len(options) != 1 {
				t.Fatalf("picker: %v %v", options, err)
			}
			target := options[0].Target
			if target.GetTargetSource() != tc.source || options[0].CapabilityProfile.GetContextWindowTokens() != tc.window {
				t.Fatalf("unexpected source or window: %+v", options[0])
			}
			intent := &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: target}
			selection := f.service.projectCloudEffectiveSelection(f.context, account, aicapabilities.TextGenerate, intent, nil)
			if selection.GetCapabilityProfile().GetContextWindowTokens() != tc.window || selection.GetVerificationState() != runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED {
				t.Fatalf("effective selection: %v", selection)
			}
			if tc.window == 0 && selection.GetCapabilityProfile().ContextWindowTokens != nil {
				t.Fatal("published a made-up window")
			}
			ctx := executionintent.WithIntent(scenarioJobUserContext(appID, account), executionintent.Intent{
				CapabilityContract: aicapabilities.TextGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, ConnectorRef: f.connectorID, CloudModelTarget: target,
			})
			head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: account}
			req := &runtimev1.ExecuteScenarioRequest{Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
				Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input: []*runtimev1.ChatMessage{{Role: "user", Content: "hello"}},
				}}},
			}
			captured, err := f.service.captureCloudTextEffectiveInputs(ctx, head, req, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
			if err != nil {
				t.Fatal(err)
			}
			defer captured.release()
			if got := captured.resolvedAssembly.ContextWindowTokens; got != tc.window {
				t.Fatalf("captured %d, want %d", got, tc.window)
			}
			ref := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{Provider: "gemini", ConnectorID: f.connectorID, ProviderModelID: tc.id, WireDialect: target.WireDialect}}
			window, cat, rev, _, _, err := f.service.ResolvePublicChatTextContextMetadata(ctx, runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, tc.id, ref)
			if err != nil || window != tc.window || cat != "" || rev != "" {
				t.Fatalf("agent metadata: %d, %q, %q, %v", window, cat, rev, err)
			}
		})
	}
	if calls.Load() != 1 {
		t.Fatalf("discovery made %d requests", calls.Load())
	}
}

func TestCloudImageMaskUsesExactCatalogBinding(t *testing.T) {
	const id = "gemini-nano-banana-3"
	for _, tc := range []struct {
		name, endpoint string
		wantMask       bool
	}{
		{"official", "", true},
		{"proxy", "https://proxy.example.test/v1", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newManagedCloudScenarioTestFixture(t, "gemini", id, tc.endpoint, Config{})
			opts, _, err := connector.ListAIConfigCloudTargetOptions(f.context, f.service.connStore, f.service.speechCatalog, "user-001",
				&runtimev1.AIConfigCloudTargetOptionsQuery{ConnectorRef: f.connectorID, CapabilityContract: aicapabilities.ImageGenerate, Search: id}, 100)
			if err != nil || len(opts) != 1 {
				t.Fatalf("options: %v %v", opts, err)
			}
			if slices.Contains(opts[0].SupportedFeatures, "input.mask") != tc.wantMask {
				t.Fatalf("picker features: %v", opts[0].SupportedFeatures)
			}
			target := opts[0].Target
			target.TargetSource = runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT
			ctx := executionintent.WithIntent(scenarioJobUserContext("app.mask", "user-001"), executionintent.Intent{
				CapabilityContract: aicapabilities.ImageGenerate, Route: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
				ConnectorRef: f.connectorID, CloudModelTarget: target, RequiredFeatures: []string{"input.mask"},
			})
			composition, err := f.service.resolveCloudMediaRouteComposition(ctx, &runtimev1.ScenarioRequestHead{AppId: "app.mask", SubjectUserId: "user-001"}, aicapabilities.ImageGenerate)
			if !tc.wantMask {
				if err == nil {
					t.Fatal("custom proxy inherited an official image control")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			surface := nimillm.NewGeminiImagesDialect().Surface(composition.target.Quirks)
			if !surface.SupportsRole(mediacustody.RoleMask) || !surface.SupportsField("background") {
				t.Fatalf("incomplete image surface: %v", surface)
			}
		})
	}
}
