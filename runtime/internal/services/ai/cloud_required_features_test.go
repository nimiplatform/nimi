package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func publicCloudFeatureIntent(t *testing.T, fixture managedCloudScenarioTestFixture, appID, contract string) *runtimev1.AIConfigCapabilityIntent {
	t.Helper()
	options, err := fixture.service.ListAppAIConfigOptions(localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigOptionsList), &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_CloudTargets{CloudTargets: &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: contract, ConnectorRef: fixture.connectorID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, option := range options.GetCloudTargets().GetOptions() {
		if option.GetTarget().GetModelId() == fixture.descriptor.GetProviderModelId() {
			return &runtimev1.AIConfigCapabilityIntent{CapabilityContract: contract, Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: fixture.connectorID, Target: option.GetTarget(),
			}}}
		}
	}
	t.Fatal("exact public target option missing")
	return nil
}

func TestCloudRequiredFeaturesPublicConfigAndCapture(t *testing.T) {
	for _, tc := range []struct{ contract, provider, model, supported, unsupported string }{
		{"text.generate", "openai", "gpt-4o-mini", "input.image", "input.video"},
		{"image.generate", "minimax", "image-01", "input.image", "input.mask"},
	} {
		t.Run(tc.contract, func(t *testing.T) {
			fixture := newManagedCloudScenarioTestFixture(t, tc.provider, tc.model, "https://provider.example.test", Config{})
			appID := "app.required-features"
			intent := publicCloudFeatureIntent(t, fixture, appID, tc.contract)
			writeCtx := protectedAppAIConfigPrincipalContext("user-001", appID)
			readCtx := localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead)
			captureCtx := scenarioJobUserContext(appID, "user-001")
			head := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001", TimeoutMs: 10_000}
			capture := func() (any, func(), error) {
				if tc.contract == "image.generate" {
					req := cloudImageJobRequest("plain prompt without mask")
					req.Head = head
					value, err := fixture.service.captureCloudMediaEffectiveInputs(captureCtx, head, req, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB)
					if err != nil {
						return nil, func() {}, err
					}
					return value.resolvedAssembly, value.release, nil
				}
				req := &runtimev1.ExecuteScenarioRequest{Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
					Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{TextGenerate: &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Content: "plain text"}}}}}}
				value, err := fixture.service.captureCloudTextEffectiveInputs(captureCtx, head, req, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC)
				if err != nil {
					return nil, func() {}, err
				}
				return value.resolvedAssembly, value.release, nil
			}
			intent.RequiredFeatures = []string{tc.unsupported}
			written, err := fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, intent), ExpectedRevision: "0"})
			if err != nil || !written.GetCommitted() {
				t.Fatalf("public overwrite mismatch: %v %v", written, err)
			}
			read, err := fixture.service.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
			selection := read.GetEffectiveSelections()[0]
			if err != nil || selection.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || selection.GetCloud().GetTarget().GetState() != selection.GetState() ||
				len(selection.GetReasons()) != 1 || selection.GetReasons()[0] != runtimev1.ReasonCode_AI_CONFIG_INVALID.String() || read.GetConfig().GetCapabilities()[0].GetRequiredFeatures()[0] != tc.unsupported {
				t.Fatalf("mismatch Get = %v %v", read, err)
			}
			if _, _, err := capture(); status.Code(err) != codes.FailedPrecondition {
				t.Fatalf("mismatch capture = %v", err)
			} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
				t.Fatalf("capture reason = %v", err)
			}
			// The protected handler must also reject before publishing a Job or
			// dispatching plain text, even though the request has no media input.
			decision := func(op accountservice.LocalAppOperation, capability string) context.Context {
				return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: appID, RegisteredAppSubject: "required-feature-principal", Operation: op, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: capability})
			}
			if tc.contract == "image.generate" {
				response, err := fixture.service.SubmitLocalAppScenarioJob(decision(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit), &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "plain prompt"}}})
				if response != nil || status.Code(err) != codes.FailedPrecondition {
					t.Fatalf("protected submit mismatch = %v %v", response, err)
				}
			} else {
				response, err := fixture.service.ExecuteLocalAppScenario(decision(accountservice.LocalAppOperationScenarioExecute, localappop.AppOperationIDScenarioExecute), &runtimev1.ExecuteLocalAppScenarioRequest{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: &runtimev1.StreamLocalAppTextTurnRequest{Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "plain text"}}}}})
				if response != nil || status.Code(err) != codes.FailedPrecondition {
					t.Fatalf("protected text mismatch = %v %v", response, err)
				}
			}
			intent.RequiredFeatures = nil
			if tc.supported != "" {
				intent.RequiredFeatures = []string{tc.supported}
			}
			written, err = fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, intent), ExpectedRevision: written.GetRevision()})
			if err != nil || !written.GetCommitted() {
				t.Fatalf("public supported overwrite = %v %v", written, err)
			}
			read, err = fixture.service.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
			if err != nil || read.GetEffectiveSelections()[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
				t.Fatalf("supported Get = %v %v", read, err)
			}
			captured, release, err := capture()
			if err != nil {
				t.Fatalf("supported capture: %v", err)
			}
			defer release()
			before, err := json.Marshal(captured)
			if err != nil {
				t.Fatal(err)
			}
			changed := proto.Clone(intent).(*runtimev1.AIConfigCapabilityIntent)
			changed.RequiredFeatures = []string{tc.unsupported}
			written, err = fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, changed), ExpectedRevision: written.GetRevision()})
			if err != nil || !written.GetCommitted() {
				t.Fatalf("later config: %v %v", written, err)
			}
			after, err := json.Marshal(captured)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatalf("captured inputs changed after overwrite: %v", err)
			}
			if _, _, err := capture(); err == nil {
				t.Fatal("new capture ignored changed required features")
			}
		})
	}
}

func TestCloudVoiceRequiredFeaturesRejectBeforePublication(t *testing.T) {
	fixture := newManagedCloudScenarioTestFixture(t, "fish_audio", "s2.1-pro", "https://provider.example.test", Config{})
	const appID = "app.voice-required-features"
	intent := publicCloudFeatureIntent(t, fixture, appID, "voice.create")
	intent.RequiredFeatures = []string{"input.text"}
	writeCtx := protectedAppAIConfigPrincipalContext("user-001", appID)
	written, err := fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, intent), ExpectedRevision: "0"})
	if err != nil || !written.GetCommitted() {
		t.Fatalf("public overwrite = %v %v", written, err)
	}
	read, err := fixture.service.GetAppAIConfig(localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead), &runtimev1.GetAppAIConfigRequest{})
	if err != nil || read.GetEffectiveSelections()[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
		t.Fatalf("voice mismatch Get = %v %v", read, err)
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: appID, RegisteredAppSubject: "voice-required-feature-principal", Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDScenarioJobSubmit})
	response, err := fixture.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
		Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{InstructionText: "warm narrator", PreviewText: "Hello from Nimi."}},
	}}})
	if response != nil || status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("voice mismatch Submit = %v %v", response, err)
	}
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("voice mismatch reason = %v", err)
	}
	intent.RequiredFeatures = []string{"input.audio"}
	written, err = fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, intent), ExpectedRevision: written.GetRevision()})
	if err != nil || !written.GetCommitted() {
		t.Fatalf("voice compatible overwrite = %v %v", written, err)
	}
	read, err = fixture.service.GetAppAIConfig(localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead), &runtimev1.GetAppAIConfigRequest{})
	if err != nil || read.GetEffectiveSelections()[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		t.Fatalf("voice compatible Get = %v %v", read, err)
	}
}

func TestP13UnlistedDay0CloudModelWithRequiredFeaturesReadyAndProtectedSubmit(t *testing.T) {
	// Official OpenAI Connector (empty Endpoint -> official default) + unlisted Day-0
	// DIRECT model + openai.images + requiredFeatures=["input.image"] MUST return READY
	// and allow protected submission, while unsupported features (e.g. "input.video")
	// MUST still fail closed with AI_CONFIG_INVALID.
	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-1.5", "", Config{})
	const appID = "app.p13-day0-features"
	writeCtx := protectedAppAIConfigPrincipalContext("user-001", appID)
	readCtx := localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead)
	submitCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: appID, RegisteredAppSubject: "p13-day0-principal",
		Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})

	unlistedTarget := &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "gpt-image-day0-unlisted-2026",
		WireDialect:  nimillm.DialectOpenAIImages,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	}

	// Verify connector resolution derives dialect features ("input.image", "input.mask")
	// even when catalogModel == nil.
	res, err := connector.ResolveAccountCloudTarget(fixture.service.connStore, fixture.service.speechCatalog, "user-001", "image.generate", fixture.connectorID, unlistedTarget)
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget unlisted DIRECT: %v", err)
	}
	if res.CatalogModel != nil {
		t.Fatalf("expected unlisted model to have nil CatalogModel, got %+v", res.CatalogModel)
	}
	if res.VerificationState != runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED {
		t.Fatalf("expected UNVERIFIED for unlisted model, got %v", res.VerificationState)
	}

	// 1. Supported dialect feature ["input.image"] -> GetAppAIConfig READY and protected submission succeeds.
	supportedIntent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		RequiredFeatures:   []string{"input.image"},
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target:       unlistedTarget,
		}},
	}
	written, err := fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: appAIConfig(appID, supportedIntent), ExpectedRevision: "0",
	})
	if err != nil || !written.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig supported Day-0: written=%v err=%v", written, err)
	}
	read, err := fixture.service.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
	if err != nil || len(read.GetEffectiveSelections()) != 1 {
		t.Fatalf("GetAppAIConfig supported Day-0: read=%v err=%v", read, err)
	}
	if got := read.GetEffectiveSelections()[0].GetState(); got != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		t.Fatalf("GetAppAIConfig state = %v reasons=%v, want READY", got, read.GetEffectiveSelections()[0].GetReasons())
	}
	submitted, err := fixture.service.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "A ceramic teapot on oak",
		}},
	})
	if err != nil || submitted.GetJob().GetJobId() == "" {
		t.Fatalf("SubmitLocalAppScenarioJob supported Day-0 failed: resp=%v err=%v", submitted, err)
	}
	_, _ = fixture.service.CancelScenarioJob(scenarioJobUserContext(appID, "user-001"), &runtimev1.CancelScenarioJobRequest{JobId: submitted.GetJob().GetJobId()})

	// 2a. Requesting an unsupported feature (input.video on openai.images) MUST fail closed with AI_CONFIG_INVALID!
	unsupportedVideoIntent := proto.Clone(supportedIntent).(*runtimev1.AIConfigCapabilityIntent)
	unsupportedVideoIntent.RequiredFeatures = []string{"input.video"}
	if _, err := fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: appAIConfig(appID, unsupportedVideoIntent), ExpectedRevision: written.GetRevision(),
	}); err == nil {
		t.Fatal("OverwriteAppAIConfig admitted input.video on image.generate")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("input.video write reason = %v, want AI_CONFIG_INVALID", reason)
	}
	if err := requireCloudRequiredFeatures([]string{"input.video"}, &res); err == nil {
		t.Fatal("requireCloudRequiredFeatures admitted input.video on openai.images")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("requireCloudRequiredFeatures(input.video) reason = %v, want AI_CONFIG_INVALID", reason)
	}

	// 2b. Selecting a dialect that truly cannot encode a capability-valid feature (input.video on openai.responses)
	// MUST project BLOCKED and reject protected execution with AI_CONFIG_INVALID.
	unsupportedDialectIntent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		RequiredFeatures:   []string{"input.video"},
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-day0-unlisted-2026",
				WireDialect:  nimillm.DialectOpenAIResponses,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			},
		}},
	}
	written, err = fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: appAIConfig(appID, unsupportedDialectIntent), ExpectedRevision: written.GetRevision(),
	})
	if err != nil || !written.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig openai.responses + input.video: written=%v err=%v", written, err)
	}
	read, err = fixture.service.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
	if err != nil || len(read.GetEffectiveSelections()) != 1 {
		t.Fatalf("GetAppAIConfig unsupported feature: read=%v err=%v", read, err)
	}
	sel := read.GetEffectiveSelections()[0]
	if sel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED ||
		len(sel.GetReasons()) != 1 || sel.GetReasons()[0] != runtimev1.ReasonCode_AI_CONFIG_INVALID.String() {
		t.Fatalf("unsupported feature selection = %+v, want BLOCKED with AI_CONFIG_INVALID", sel)
	}
	execCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: appID, RegisteredAppSubject: "p13-day0-principal",
		Operation: accountservice.LocalAppOperationScenarioExecute, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDScenarioExecute,
	})
	blockedResp, err := fixture.service.ExecuteLocalAppScenario(execCtx, &runtimev1.ExecuteLocalAppScenarioRequest{
		Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextGenerate{TextGenerate: &runtimev1.StreamLocalAppTextTurnRequest{
			Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "hello"}},
		}},
	})
	if blockedResp != nil || status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("unsupported feature execute = %v %v, want FailedPrecondition", blockedResp, err)
	}
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("unsupported feature execute reason = %v, want AI_CONFIG_INVALID", reason)
	}
}

func TestCloudRequiredFeaturesEvaluatesWireDialectNotNarrowedCatalogRow(t *testing.T) {
	// Custom proxy endpoint with a catalog-named model (gpt-image-1.5) whose catalog row
	// omits input.mask, using openai.images whose L2 WireSurface DOES encode input.mask:
	// requiredFeatures=["input.mask"] MUST be admitted (READY) and NOT falsely blocked!
	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-1.5", "https://proxy.example.test/v1", Config{})
	const appID = "app.dialect-required-features"
	writeCtx := protectedAppAIConfigPrincipalContext("user-001", appID)
	readCtx := localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead)
	submitCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: appID, RegisteredAppSubject: "dialect-features-principal",
		Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
		OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})

	proxyTarget := &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "gpt-image-1.5",
		WireDialect:  nimillm.DialectOpenAIImages,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	}
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		RequiredFeatures:   []string{"input.mask"},
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: fixture.connectorID,
			Target:       proxyTarget,
		}},
	}
	written, err := fixture.service.OverwriteAppAIConfig(writeCtx, &runtimev1.OverwriteAppAIConfigRequest{
		Config: appAIConfig(appID, intent), ExpectedRevision: "0",
	})
	if err != nil || !written.GetCommitted() {
		t.Fatalf("OverwriteAppAIConfig(proxy openai.images + input.mask): written=%v err=%v", written, err)
	}
	read, err := fixture.service.GetAppAIConfig(readCtx, &runtimev1.GetAppAIConfigRequest{})
	if err != nil || len(read.GetEffectiveSelections()) != 1 {
		t.Fatalf("GetAppAIConfig(proxy openai.images + input.mask): read=%v err=%v", read, err)
	}
	sel := read.GetEffectiveSelections()[0]
	if sel.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_READY {
		t.Fatalf("expected READY for custom endpoint using openai.images with input.mask, got state=%v reasons=%v", sel.GetState(), sel.GetReasons())
	}
	submitted, err := fixture.service.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "A bronze owl",
		}},
	})
	if err != nil || submitted.GetJob().GetJobId() == "" {
		t.Fatalf("SubmitLocalAppScenarioJob(proxy openai.images + input.mask) failed: resp=%v err=%v", submitted, err)
	}
	_, _ = fixture.service.CancelScenarioJob(scenarioJobUserContext(appID, "user-001"), &runtimev1.CancelScenarioJobRequest{JobId: submitted.GetJob().GetJobId()})
}
