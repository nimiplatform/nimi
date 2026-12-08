package ai

import (
	"context"
	"math"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"
)

func localAppScenarioDecisionContext(operation accountservice.LocalAppOperation, capability string) context.Context {
	return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            "account-1",
		AppID:                "nimi.realm-persona-studio",
		RegisteredAppSubject: "principal-1",
		Operation:            operation,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  capability,
	})
}

func TestLocalAppSpeechAlignmentProjectionPreservesZeroAndRejectsMalformedAudio(t *testing.T) {
	alignment := &runtimev1.SpeechAlignment{Unit: runtimev1.SpeechAlignmentUnit_SPEECH_ALIGNMENT_UNIT_WORD, Tokens: []*runtimev1.SpeechAlignmentToken{{Token: "Hello", StartMs: 0, EndMs: 400}, {Token: " ", StartMs: 400, EndMs: 650}, {Token: "Nimi", StartMs: 650, EndMs: 1050}}}
	artifact := &runtimev1.ScenarioArtifact{ArtifactId: "aligned-audio", MimeType: "audio/wav", SizeBytes: 58, SpeechAlignment: alignment}
	projected, err := projectLocalAppScenarioArtifact(artifact)
	if err != nil || projected.GetSpeechAlignment().GetTokens()[0].GetStartMs() != 0 || projected.GetSpeechAlignment().GetTokens()[1].GetToken() != " " || projected.GetSpeechAlignment().GetTokens()[2].GetStartMs() != 650 {
		t.Fatalf("alignment projection = %v %v", projected, err)
	}
	alignment.Tokens[0].Token = "later mutation"
	if projected.SpeechAlignment.Tokens[0].Token != "Hello" {
		t.Fatal("alignment projection was not cloned")
	}
	alignment.Tokens[0].StartMs = -1
	if _, err := projectLocalAppScenarioArtifact(artifact); err == nil {
		t.Fatal("invalid timing projected")
	}
	alignment.Tokens[0].StartMs = 0
	artifact.MimeType = "image/png"
	if _, err := projectLocalAppScenarioArtifact(artifact); err == nil {
		t.Fatal("image alignment projected")
	}
}

func localAppScenarioExecuteContext() context.Context {
	return localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioExecute, localappop.AppOperationIDScenarioExecute)
}

func validLocalAppEmbedExecuteRequest() *runtimev1.ExecuteLocalAppScenarioRequest {
	return &runtimev1.ExecuteLocalAppScenarioRequest{
		Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{
			TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{"embed this"}},
		},
	}
}

func TestValidateLocalAppImageGenerateSpecPreservesBoundedParameters(t *testing.T) {
	got, err := validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
		Prompt: "image", N: testInt32(0), Seed: testInt64(0),
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/reference.png"),
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/mask.png"),
		},
		OutputFormat: "png",
	})
	if err != nil {
		t.Fatalf("validateLocalAppImageGenerateSpec: %v", err)
	}
	if got.N == nil || got.Seed == nil || len(got.GetInputs()) != 2 ||
		got.GetInputs()[1].GetRef().GetHttpsUrl() != "https://example.com/mask.png" || got.GetOutputFormat() != "png" {
		t.Fatalf("projected image spec = %+v", got)
	}
	if _, err := validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
		Prompt: "image", Inputs: []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "http://insecure.example/reference.png")},
	}); err == nil {
		t.Fatal("insecure reference image was accepted")
	}
}

func TestLocalAppImageControlInputPreservesOwnedTypedMap(t *testing.T) {
	strength := float32(0.75)
	controlItem := &runtimev1.MediaInputItem{
		Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL,
		MediaKind:  runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "control-map"}},
		Attributes: &runtimev1.MediaInputAttributes{ControlType: runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_CANNY, Strength: &strength},
	}
	input := &runtimev1.ImageGenerateScenarioSpec{Prompt: "yellow cup", Inputs: []*runtimev1.MediaInputItem{controlItem}}
	got, err := validateLocalAppImageGenerateSpec(input)
	if err != nil || len(got.GetInputs()) != 1 || got.GetInputs()[0].GetRef().GetArtifactId() != "control-map" ||
		got.GetInputs()[0].GetAttributes().GetControlType() != runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_CANNY ||
		got.GetInputs()[0].GetAttributes().GetStrength() != strength {
		t.Fatalf("typed control map was lost: %v %v", got, err)
	}
	input.Inputs[0].Ref.Source = &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "changed"}
	if got.GetInputs()[0].GetRef().GetArtifactId() != "control-map" {
		t.Fatal("control map alias escaped the request boundary")
	}
}

func TestValidateLocalAppImageGenerateSpecPreservesRouteNeutralSeed(t *testing.T) {
	for _, seed := range []int64{math.MinInt64, math.MaxInt64} {
		got, err := validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
			Prompt: "image", Seed: testInt64(seed),
		})
		if err != nil || got == nil || got.Seed == nil || got.GetSeed() != seed {
			t.Fatalf("seed %d projected=%+v error=%v", seed, got, err)
		}
	}
}

func TestSubmitLocalAppImageJobReachesSelectedDriverWithFixedSeed(t *testing.T) {
	svc := newTestService(nil)
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
		appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent("image.generate"))); err != nil {
		t.Fatalf("install Local App AIConfig: %v", err)
	}
	host := &localImageHostStub{}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedImageExecutionForTest(t, "local-app-fixed-image-seed")})
	svc.SetLocalImageExecutionHost(host)
	response, err := svc.SubmitLocalAppScenarioJob(
		localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
		&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", Seed: testInt64(0)},
		}},
	)
	if err != nil || response == nil || response.GetJob() == nil {
		t.Fatalf("submit fixed-seed Local App image Job response=%+v error=%v", response, err)
	}
	captured, ok := svc.scenarioJobs.resolvedAssembly(response.GetJob().GetJobId())
	if !ok {
		t.Fatal("captured local image assembly is unavailable")
	}
	if _, err := svc.localImageEffectiveInputsFromResolvedAssembly(context.Background(), response.GetJob().GetJobId(), captured); err != nil {
		t.Fatalf("rehydrate compact captured local image assembly: %v", err)
	}
	terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, response.GetJob().GetJobId())
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("terminal Job=%+v", terminal)
	}
	host.mu.Lock()
	defer host.mu.Unlock()
	if len(host.plans) != 1 {
		t.Fatalf("captured plans=%d, want 1", len(host.plans))
	}
	requestPlan := host.plans[0].RequestPlan()
	if requestPlan == nil || requestPlan.Seed() != 0 {
		t.Fatalf("captured request plan=%+v, want seed %d", requestPlan, 0)
	}
}

func TestValidateLocalAppImageGenerateSpecPreservesRouteNeutralCountOptions(t *testing.T) {
	for _, count := range []int32{0, 5} {
		got, err := validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
			Prompt: "image",
			N:      testInt32(count),
		})
		if err != nil || got == nil || got.N == nil || got.GetN() != count {
			t.Fatalf("count %d projected=%+v error=%v", count, got, err)
		}
	}
}

func TestLocalAppImageOptionsUseResolvedLocalDriverClassificationBeforeWork(t *testing.T) {
	options := []struct {
		name string
		n    *int32
		size string
		seed *int64
	}{
		{name: "explicit zero count", n: testInt32(0), size: "64x64"},
		{name: "count above local maximum", n: testInt32(5), size: "64x64"},
		{name: "invalid size", n: testInt32(1), size: "65x64"},
		{name: "seed below local carrier", n: testInt32(1), size: "64x64", seed: testInt64(math.MinInt32 - 1)},
		{name: "seed above local carrier", n: testInt32(1), size: "64x64", seed: testInt64(math.MaxInt32 + 1)},
	}
	for _, option := range options {
		t.Run(option.name, func(t *testing.T) {
			svc := newTestService(nil)
			if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
				appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent("image.generate"))); err != nil {
				t.Fatalf("install Local App AIConfig: %v", err)
			}
			host := &localImageHostStub{}
			svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selectedImageExecutionForTest(t, "local-app-image-option-"+option.name)})
			svc.SetLocalImageExecutionHost(host)
			spec := &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", N: option.n, Size: option.size, Seed: option.seed}

			response, err := svc.SubmitLocalAppScenarioJob(
				localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
				&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: spec}},
			)
			if response != nil {
				t.Fatalf("unsupported option returned Local App Job: %+v", response)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED || statusCode(err) != codes.InvalidArgument {
				t.Fatalf("option error=%v code=%v reason=%v present=%v", err, statusCode(err), reason, ok)
			}
			host.mu.Lock()
			planCount := len(host.plans)
			host.mu.Unlock()
			svc.scenarioJobs.mu.RLock()
			jobCount := len(svc.scenarioJobs.jobs)
			svc.scenarioJobs.mu.RUnlock()
			if planCount != 0 || jobCount != 0 {
				t.Fatalf("unsupported Local App option created work: host_plans=%d jobs=%d", planCount, jobCount)
			}
		})
	}
}

func TestExecuteLocalAppScenarioRequiresExactDecision(t *testing.T) {
	svc := &Service{}
	_, err := svc.ExecuteLocalAppScenario(context.Background(), validLocalAppEmbedExecuteRequest())
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)

	wrongOperation := localAppScenarioDecisionContext(accountservice.LocalAppOperationTextTurnStream, localappop.AppOperationIDTextTurnStream)
	_, err = svc.ExecuteLocalAppScenario(wrongOperation, validLocalAppEmbedExecuteRequest())
	assertLocalAppTextCandidateError(t, err, codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
}

func TestExecuteLocalAppScenarioRejectsInvalidInput(t *testing.T) {
	svc := &Service{}
	invalid := []*runtimev1.ExecuteLocalAppScenarioRequest{
		{},
		{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{}}},
		{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{" padded "}}}},
		{Spec: &runtimev1.ExecuteLocalAppScenarioRequest_TextEmbed{TextEmbed: &runtimev1.TextEmbedScenarioSpec{Inputs: []string{strings.Repeat("x", maxLocalAppScenarioEmbedInputBytes+1)}}}},
	}
	for index, request := range invalid {
		_, err := svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), request)
		if err == nil {
			t.Fatalf("invalid request %d was accepted", index)
		}
	}
}

func TestExecuteLocalAppScenarioFailsClosedWithoutAIConfig(t *testing.T) {
	svc := newTestService(nil)
	response, err := svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), validLocalAppEmbedExecuteRequest())
	if response != nil {
		t.Fatalf("response = %+v, want nil", response)
	}
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_NOT_FOUND)
}

func TestExecuteLocalAppScenarioLocalEmbedFailsClosedWithoutMachineSelection(t *testing.T) {
	svc := newTestService(nil)
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1", &runtimev1.AIConfig{
		Owner:        derivedAppAIConfigOwner("nimi.realm-persona-studio"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{localAppAIConfigIntent("text.embed")},
	}); err != nil {
		t.Fatalf("install App AIConfig: %v", err)
	}
	_, err := svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), validLocalAppEmbedExecuteRequest())
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
}

func TestExecuteLocalAppScenarioCloudEmbedFailsClosedWithoutBinding(t *testing.T) {
	svc := newTestService(nil)
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
		appAIConfig("nimi.realm-persona-studio", cloudAIConfigIntent(t, "text.embed"))); err != nil {
		t.Fatalf("install Cloud App AIConfig: %v", err)
	}
	// The request passes admission and clamps and enters owner AIConfig
	// composition; without a resolvable Cloud binding it fails closed.
	_, err := svc.ExecuteLocalAppScenario(localAppScenarioExecuteContext(), validLocalAppEmbedExecuteRequest())
	assertLocalAppTextCandidateError(t, err, codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
}

func TestProjectLocalAppScenarioArtifactTrimsOwnerFields(t *testing.T) {
	metadata, err := structpb.NewStruct(map[string]any{"private": "not-projected"})
	if err != nil {
		t.Fatalf("build artifact metadata: %v", err)
	}
	seed := int32(41)
	projected, err := projectLocalAppScenarioArtifact(&runtimev1.ScenarioArtifact{
		ArtifactId: "artifact-1",
		MimeType:   "image/png",
		Bytes:      []byte("payload"),
		SizeBytes:  7,
		Sha256:     "sha256:abc",
		Uri:        "file:///runtime/private/path.png",
		Metadata:   metadata,
		Seed:       &seed,
	})
	if err != nil {
		t.Fatalf("project artifact: %v", err)
	}
	if projected.GetArtifactId() != "artifact-1" || projected.GetMimeType() != "image/png" ||
		len(projected.GetBytes()) != 0 || projected.GetSizeBytes() != 7 || projected.GetSha256() != "sha256:abc" ||
		projected.Seed == nil || projected.GetSeed() != 41 {
		t.Fatalf("projected artifact = %+v", projected)
	}

	large, err := projectLocalAppScenarioArtifact(&runtimev1.ScenarioArtifact{
		ArtifactId: "artifact-1", MimeType: "image/png", Bytes: make([]byte, maxLocalAppInlineArtifactBytes+1),
		SizeBytes: maxLocalAppInlineArtifactBytes + 1,
	})
	if err != nil || large.GetSizeBytes() != maxLocalAppInlineArtifactBytes+1 || len(large.GetBytes()) != 0 {
		t.Fatalf("large metadata projection = %+v, error=%v", large, err)
	}
	if _, err := projectLocalAppScenarioArtifact(&runtimev1.ScenarioArtifact{MimeType: "image/png"}); err == nil {
		t.Fatal("artifact without id or bytes passed projection")
	}
	if _, err := projectLocalAppScenarioArtifact(&runtimev1.ScenarioArtifact{ArtifactId: " padded ", MimeType: "image/png"}); err == nil {
		t.Fatal("padded artifact id passed projection")
	}
	if _, err := projectLocalAppScenarioArtifact(&runtimev1.ScenarioArtifact{
		ArtifactId: "artifact-invalid-seed-mime", MimeType: "audio/wav", Seed: &seed,
	}); err == nil {
		t.Fatal("non-image artifact seed passed Local App artifact projection")
	}
}

func assertLocalAppTextCandidateError(t *testing.T, err error, code codes.Code, reason runtimev1.ReasonCode) {
	t.Helper()
	if status.Code(err) != code {
		t.Fatalf("error code = %s, want %s: %v", status.Code(err), code, err)
	}
	got, ok := grpcerr.ExtractReasonCode(err)
	if !ok || got != reason {
		t.Fatalf("error reason = %s, %v; want %s: %v", got, ok, reason, err)
	}
}
