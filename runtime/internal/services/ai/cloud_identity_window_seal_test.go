package ai

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestPublicChatContextMetadataZeroWindowOnCustomProxyAndUnverifiedDialect(t *testing.T) {
	t.Run("official endpoint and audited dialect adopts catalog context window", func(t *testing.T) {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{})
		targetRef := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
			ConnectorID:     f.connectorID,
			Provider:        "openai",
			ProviderModelID: "gpt-4o-mini",
			WireDialect:     nimillm.DialectOpenAIResponses,
		}}
		window, catVer, modRev, provider, _, err := f.service.ResolvePublicChatTextContextMetadata(
			scenarioJobUserContext("nimi.desktop", "user-001"),
			runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			"gpt-4o-mini",
			targetRef,
		)
		if err != nil {
			t.Fatalf("ResolvePublicChatTextContextMetadata(official): %v", err)
		}
		if window == 0 || catVer == "unverified" || modRev == "unverified" || provider != "openai" {
			t.Fatalf("official verified target got window=%d cat=%q rev=%q provider=%q, want positive catalog window", window, catVer, modRev, provider)
		}
	})

	t.Run("custom proxy endpoint with official model name gets contextWindow 0", func(t *testing.T) {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://proxy.example.com/v1", Config{})
		targetRef := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
			ConnectorID:     f.connectorID,
			Provider:        "openai",
			ProviderModelID: "gpt-4o-mini",
			WireDialect:     nimillm.DialectOpenAIResponses,
		}}
		window, catVer, modRev, provider, _, err := f.service.ResolvePublicChatTextContextMetadata(
			scenarioJobUserContext("nimi.desktop", "user-001"),
			runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			"gpt-4o-mini",
			targetRef,
		)
		if err != nil {
			t.Fatalf("ResolvePublicChatTextContextMetadata(proxy): %v", err)
		}
		if window != 0 || catVer != "unverified" || modRev != "unverified" || provider != "openai" {
			t.Fatalf("custom proxy leaked official window: window=%d cat=%q rev=%q provider=%q, want window=0 unverified", window, catVer, modRev, provider)
		}
	})

	t.Run("official endpoint with unverified dialect gets contextWindow 0", func(t *testing.T) {
		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{})
		targetRef := &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
			ConnectorID:     f.connectorID,
			Provider:        "openai",
			ProviderModelID: "gpt-4o-mini",
			WireDialect:     nimillm.DialectOpenAIChatCompletions,
		}}
		window, catVer, modRev, provider, _, err := f.service.ResolvePublicChatTextContextMetadata(
			scenarioJobUserContext("nimi.desktop", "user-001"),
			runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			"gpt-4o-mini",
			targetRef,
		)
		if err != nil {
			t.Fatalf("ResolvePublicChatTextContextMetadata(unverified dialect): %v", err)
		}
		if window != 0 || catVer != "unverified" || modRev != "unverified" || provider != "openai" {
			t.Fatalf("unverified dialect leaked official window: window=%d cat=%q rev=%q provider=%q, want window=0 unverified", window, catVer, modRev, provider)
		}
	})
}

func TestCloudResolvedAssemblyFreezesVerificationStateAndWindowWithoutDuplicateDialectFields(t *testing.T) {
	// Official verified OpenAI text capture captures VERIFIED + positive context window.
	official := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://api.openai.com/v1", Config{})
	const appID = "app.frozen-identity"
	head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001", TimeoutMs: 10_000}
	writeCtx := protectedAppAIConfigPrincipalContext("user-001", appID)
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.TextGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: official.connectorID,
			Target: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-4o-mini",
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
	if eff.resolvedAssembly.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		t.Fatalf("official VerificationState = %v, want VERIFIED", eff.resolvedAssembly.VerificationState)
	}
	if eff.resolvedAssembly.ContextWindowTokens == 0 {
		t.Fatal("official VERIFIED assembly missing ContextWindowTokens")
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

	// Custom proxy OpenAI capture captures UNVERIFIED + 0 context window.
	proxy := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini", "https://proxy.example.com/v1", Config{})
	proxyIntent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.TextGenerate,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: proxy.connectorID,
			Target: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-4o-mini",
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
	if proxyEff.resolvedAssembly.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("proxy VerificationState = %v, want UNVERIFIED", proxyEff.resolvedAssembly.VerificationState)
	}
	if proxyEff.resolvedAssembly.ContextWindowTokens != 0 {
		t.Fatalf("proxy UNVERIFIED assembly leaked ContextWindowTokens=%d, want 0", proxyEff.resolvedAssembly.ContextWindowTokens)
	}

	// Durable draft validator rejects unverified assembly claiming a positive catalog context window.
	badReq := cloudImageJobRequest("test")
	badReq.Head = head
	badDraft, err := newCloudResolvedAssembly(
		cloudResolvedRequestMedia,
		aicapabilities.ImageGenerate,
		cloudImplementationIdentityForTarget("openai", aicapabilities.ImageGenerate),
		&runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "gpt-image-1.5",
			WireDialect:  nimillm.DialectOpenAIImages,
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		},
		proxyEff.connector,
		nil,
		badReq,
		runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		cloudMediaStreamNone,
		"trace-bad-window",
		appID,
		"user-001",
		nil,
	)
	if err != nil {
		t.Fatalf("newCloudResolvedAssembly: %v", err)
	}
	badDraft.VerificationState = runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED
	badDraft.ContextWindowTokens = 128000
	if err := validateCloudResolvedAssemblyDraft(badDraft); err == nil || !strings.Contains(err.Error(), "context window") {
		t.Fatalf("expected validateCloudResolvedAssemblyDraft to reject unverified context window, got %v", err)
	}

	// Mutating a valid persisted assembly copy to UNSPECIFIED + ContextWindowTokens=128000 MUST fail validateCloudResolvedAssembly.
	validPersisted, err := cloneCloudResolvedAssembly(badDraft)
	if err != nil {
		t.Fatalf("cloneCloudResolvedAssembly: %v", err)
	}
	validPersisted.VerificationState = runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED
	validPersisted.ContextWindowTokens = 128000
	validPersisted.CredentialCustodyRef = "custody-ref-r040"
	if err := validateCloudResolvedAssembly(validPersisted); err != nil {
		t.Fatalf("expected valid verified persisted assembly to pass, got %v", err)
	}
	unspecifiedCopy, err := cloneCloudResolvedAssembly(validPersisted)
	if err != nil {
		t.Fatalf("cloneCloudResolvedAssembly(unspecified): %v", err)
	}
	unspecifiedCopy.VerificationState = runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED
	unspecifiedCopy.ContextWindowTokens = 128000
	if err := validateCloudResolvedAssembly(unspecifiedCopy); err == nil {
		t.Fatal("expected validateCloudResolvedAssembly to reject UNSPECIFIED + ContextWindowTokens=128000")
	}
	unspecifiedZeroCopy, err := cloneCloudResolvedAssembly(validPersisted)
	if err != nil {
		t.Fatalf("cloneCloudResolvedAssembly(unspecified-zero): %v", err)
	}
	unspecifiedZeroCopy.VerificationState = runtimev1.VerificationState_VERIFICATION_STATE_UNSPECIFIED
	unspecifiedZeroCopy.ContextWindowTokens = 0
	if err := validateCloudResolvedAssembly(unspecifiedZeroCopy); err == nil {
		t.Fatal("expected validateCloudResolvedAssembly to reject UNSPECIFIED even with ContextWindowTokens=0")
	}

	// Azure & Bedrock persisted assemblies with empty target.ProviderBindingId MUST fail
	// validateCloudResolvedAssembly even when assembly.Connector has valid deployment/invocation maps.
	azureConnector := connector.ConnectorRecord{
		ConnectorID: "conn-azure-r040",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "user-001",
		Provider:    "azure",
		Endpoint:    "https://example.openai.azure.com/openai/v1",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		HasCredential: true,
		AzureDeployments: &connector.AzureDeploymentsConfig{
			Deployments: []connector.AzureDeployment{{
				ProviderModelID: "gpt-image-1.5",
				DeploymentName:  "valid-azure-deployment",
			}},
		},
	}
	azureTargetRaw, err := json.Marshal(map[string]any{
		"provider":      "azure",
		"model_id":      "gpt-image-1.5",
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
		dashConn,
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
