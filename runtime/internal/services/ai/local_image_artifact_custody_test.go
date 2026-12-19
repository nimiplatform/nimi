package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestValidateLocalAppImageGenerateSpecProjectsExclusiveArtifactReference(t *testing.T) {
	const artifactID = "artifact_qwen_edit_source"
	got, err := validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
		Prompt: "change the background to a forest",
		Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, artifactID)},
	})
	if err != nil {
		t.Fatalf("validate artifact image spec: %v", err)
	}
	if len(got.GetInputs()) != 1 || got.GetInputs()[0].GetRef().GetArtifactId() != artifactID {
		t.Fatalf("projected artifact image spec = %+v", got)
	}

	_, err = validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
		Prompt: "edit",
		Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, " padded-artifact-id ")},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_INVALID_INPUT)
}

func TestValidateLocalAppImageGenerateSpecProjectsMaskArtifactAndStrength(t *testing.T) {
	strength := float32(0.6)
	got, err := validateLocalAppImageGenerateSpec(&runtimev1.ImageGenerateScenarioSpec{
		Prompt: "inpaint the marked region",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_source"),
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_mask"),
		},
		Strength: &strength,
	})
	if err != nil {
		t.Fatalf("validateLocalAppImageGenerateSpec: %v", err)
	}
	if len(got.GetInputs()) != 2 || got.GetInputs()[0].GetRef().GetArtifactId() != "artifact_source" || got.GetInputs()[1].GetRef().GetArtifactId() != "artifact_mask" || got.Strength == nil || got.GetStrength() != strength {
		t.Fatalf("projected mask artifact spec = %+v", got)
	}
	for _, invalid := range []*runtimev1.ImageGenerateScenarioSpec{
		{Prompt: "inpaint", Inputs: []*runtimev1.MediaInputItem{{Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED, Ref: &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "artifact_mask"}}}}},
		{Prompt: "inpaint", Inputs: []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "http://example.com/mask.png")}},
		{Prompt: "inpaint", Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_source"),
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, " padded "),
		}},
	} {
		_, err := validateLocalAppImageGenerateSpec(invalid)
		if err == nil {
			t.Fatalf("invalid mask artifact spec was accepted: %+v", invalid)
		}
	}
}

func TestLocalAppImageArtifactReferenceReachesQwenEditHostAsImmutableBytes(t *testing.T) {
	svc := newTestService(nil)
	installLocalAppImageArtifactTestExecution(t, svc, "local-app-qwen-edit-artifact")
	host := &localImageHostStub{entered: make(chan struct{})}
	svc.SetLocalImageExecutionHost(host)
	payload := l1CarrierPNGBytes(t)
	uploaded, err := streamTestMedia(svc, localAppMediaUploadContext(), "image/png", payload)
	if err != nil {
		t.Fatalf("UploadLocalAppArtifact: %v", err)
	}

	submitted, err := svc.SubmitLocalAppScenarioJob(
		localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
		&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "change the background to a forest",
				Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploaded.GetArtifactId())},
			},
		}},
	)
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, submitted.GetJob().GetJobId())
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("terminal Job = %+v", terminal)
	}
	identity := terminal.GetEffectiveInputIdentity()
	if identity.GetLoadoutId() != "local-app-qwen-edit-artifact" || identity.GetRecipeId() != capabilitydriver.StableDiffusionQwenImageEditRecipeID || len(identity.GetModelAxes()) != 3 ||
		len(identity.GetAdmittedFeatures()) != 1 || identity.GetAdmittedFeatures()[0] != aicapabilities.FeatureInputImage {
		t.Fatalf("image Job ResolvedAssembly = %+v", identity)
	}
	if strings.Contains(identity.String(), uploaded.GetArtifactId()) {
		t.Fatalf("invocation artifact leaked into Loadout identity: %+v", identity)
	}

	host.mu.Lock()
	if len(host.plans) != 1 {
		host.mu.Unlock()
		t.Fatalf("image Host plans = %d, want 1", len(host.plans))
	}
	plan := host.plans[0]
	host.mu.Unlock()
	edit, ok := plan.RequestPlan().(capabilitydriver.StableDiffusionCPPInstructionEditRequestPlan)
	if !ok {
		t.Fatalf("request plan = %T, want instruction edit", plan.RequestPlan())
	}
	source := edit.SourceImage()
	if source.SourceIdentity != uploaded.GetArtifactId() || string(source.ImageBytes) != string(payload) {
		t.Fatalf("resolved source = %+v", source)
	}
	source.ImageBytes[0] ^= 0xff
	if got := edit.SourceImage(); got.SourceIdentity != uploaded.GetArtifactId() || string(got.ImageBytes) != string(payload) {
		t.Fatalf("instruction edit source was mutable: %+v", got)
	}
}

func TestLocalImageBackgroundRejectedBeforeJob(t *testing.T) {
	svc := newTestService(nil)
	installLocalAppImageArtifactTestExecution(t, svc, "local-app-image-background")
	ctx := localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	for _, background := range []string{"auto", "opaque", "transparent"} {
		resp, err := svc.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "portrait", Background: background}},
		})
		assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		if resp.GetJob() != nil || len(svc.scenarioJobs.jobs) != 0 {
			t.Fatal("unsupported local image background created a job")
		}
	}
}

func TestLocalAppImageHTTPSReferenceCannotBypassRuntimeArtifactCustody(t *testing.T) {
	svc := newTestService(nil)
	installLocalAppImageArtifactTestExecution(t, svc, "local-app-qwen-edit-https-reject")
	host := &localImageHostStub{}
	svc.SetLocalImageExecutionHost(host)
	response, err := svc.SubmitLocalAppScenarioJob(
		localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
		&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "edit",
				Inputs: []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/reference.png")},
			},
		}},
	)
	if response != nil {
		t.Fatalf("local HTTPS reference returned Job: %+v", response)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED || statusCode(err) != codes.InvalidArgument {
		t.Fatalf("local HTTPS reference error=%v code=%v reason=%v present=%v", err, statusCode(err), reason, ok)
	}
	host.mu.Lock()
	planCount := len(host.plans)
	host.mu.Unlock()
	svc.scenarioJobs.mu.RLock()
	jobCount := len(svc.scenarioJobs.jobs)
	svc.scenarioJobs.mu.RUnlock()
	if planCount != 0 || jobCount != 0 {
		t.Fatalf("local HTTPS reference created work: host_plans=%d jobs=%d", planCount, jobCount)
	}
}

func TestLocalAppImageArtifactReferenceRejectsCustodyViolationsBeforeHost(t *testing.T) {
	svc := newTestService(nil)
	installLocalAppImageArtifactTestExecution(t, svc, "local-app-qwen-edit-reject")
	host := &localImageHostStub{}
	svc.SetLocalImageExecutionHost(host)
	owner := &runtimeartifact.ArtifactOwner{
		SubjectUserID: "account-1", RegisteredAppSubject: "principal-1", AppID: "producer-app",
	}
	foreignOwner := &runtimeartifact.ArtifactOwner{
		SubjectUserID: "account-1", RegisteredAppSubject: "principal-2", AppID: "producer-app",
	}
	putImageArtifactRecordForTest(t, svc, "artifact_image_foreign", foreignOwner, "image/png", l1CarrierPNGBytes(t))
	putImageArtifactRecordForTest(t, svc, "artifact_image_wrong_mime", owner, "audio/wav", []byte("RIFFaudio"))
	putImageArtifactRecordForTest(t, svc, "artifact_image_oversized", owner, "image/png", make([]byte, runtimeartifact.MaxInlineBytes+1))

	tests := []struct {
		name       string
		artifactID string
		wantCode   codes.Code
		wantReason runtimev1.ReasonCode
	}{
		{name: "foreign owner", artifactID: "artifact_image_foreign", wantCode: codes.PermissionDenied, wantReason: runtimev1.ReasonCode_ARTIFACT_FORBIDDEN},
		{name: "wrong MIME", artifactID: "artifact_image_wrong_mime", wantCode: codes.InvalidArgument, wantReason: runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH},
		{name: "missing", artifactID: "artifact_image_missing", wantCode: codes.PermissionDenied, wantReason: runtimev1.ReasonCode_ARTIFACT_FORBIDDEN},
		{name: "oversized", artifactID: "artifact_image_oversized", wantCode: codes.ResourceExhausted, wantReason: runtimev1.ReasonCode_ARTIFACT_TOO_LARGE},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			response, err := svc.SubmitLocalAppScenarioJob(
				localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
				&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
					ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
						Prompt: "edit",
						Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, test.artifactID)},
					},
				}},
			)
			if response != nil {
				t.Fatalf("rejected artifact returned Job: %+v", response)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != test.wantReason || statusCode(err) != test.wantCode {
				t.Fatalf("submit error=%v code=%v reason=%v present=%v", err, statusCode(err), reason, ok)
			}
		})
	}
	host.mu.Lock()
	planCount := len(host.plans)
	host.mu.Unlock()
	svc.scenarioJobs.mu.RLock()
	jobCount := len(svc.scenarioJobs.jobs)
	svc.scenarioJobs.mu.RUnlock()
	if planCount != 0 || jobCount != 0 {
		t.Fatalf("rejected artifact created work: host_plans=%d jobs=%d", planCount, jobCount)
	}
}

func TestImageArtifactReferenceParticipatesInSelectedAndCatalogFeatures(t *testing.T) {
	spec := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "edit",
		Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_feature_source")},
	}
	if err := requireSelectedImageRequestFeatures(spec, &localexecution.SelectedLocalExecution{RecipeID: "qwen-image-edit-2511", ConfiguredFeatures: []string{aicapabilities.FeatureInputImage}}); err != nil {
		t.Fatalf("selected input.image feature rejected artifact reference: %v", err)
	}
	err := requireSelectedImageRequestFeatures(spec, &localexecution.SelectedLocalExecution{RecipeID: "z-image"})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED {
		t.Fatalf("missing selected feature error=%v reason=%v present=%v", err, reason, ok)
	}

	dialect, err := connector.CloudDialectRegistry().ResolveImage(nimillm.DialectOpenAIImages)
	if err != nil || dialect == nil {
		t.Fatalf("resolve openai.images dialect: %v", err)
	}
	if !dialect.Surface(connector.DialectQuirksForTarget("openai", nimillm.DialectOpenAIImages, "", nil)).SupportsRole(mediacustody.RoleReference) {
		t.Fatal("openai.images surface rejected reference image role")
	}
	noMaskDialect, err := connector.CloudDialectRegistry().ResolveImage(nimillm.DialectMiniMaxImages)
	if err != nil || noMaskDialect == nil {
		t.Fatalf("resolve minimax.images dialect: %v", err)
	}
	if noMaskDialect.Surface(nil).SupportsRole(mediacustody.RoleMask) {
		t.Fatal("minimax.images surface unexpectedly accepted unsupported mask role")
	}
}

// openai.images accepts owned MediaInputItem artifact references through L1
// custody and fails closed on missing/unowned artifacts before Job creation.
func TestCloudImageArtifactReferenceRequiresOwnedCustody(t *testing.T) {
	request := cloudImageJobRequest("edit from Runtime artifact")
	request.GetSpec().GetImageGenerate().Inputs = []*runtimev1.MediaInputItem{
		mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_cloud_image"),
	}

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-2.6-flare", "https://api.openai.com/v1", Config{})
	ctx := withCloudScenarioTestIntent(scenarioJobUserContext("nimi.desktop", "user-001"), capabilitydriver.StableDiffusionCapabilityContract, fixture.targetRef)
	response, err := fixture.service.SubmitScenarioJob(ctx, request)
	if response != nil {
		t.Fatalf("unowned Cloud artifact reference returned Job: %+v", response)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_ARTIFACT_NOT_FOUND || statusCode(err) != codes.NotFound {
		t.Fatalf("missing Cloud artifact submit error=%v code=%v reason=%v present=%v", err, statusCode(err), reason, ok)
	}
	// Foreign-owned artifact must fail closed with ARTIFACT_FORBIDDEN.
	putImageArtifactRecordForTest(t, fixture.service, "artifact_foreign_cloud_image", &runtimeartifact.ArtifactOwner{
		AppID:         "nimi.desktop",
		SubjectUserID: "other-user",
	}, "image/png", l1CarrierPNGBytes(t))
	foreignReq := cloudImageJobRequest("edit from foreign Runtime artifact")
	foreignReq.GetSpec().GetImageGenerate().Inputs = []*runtimev1.MediaInputItem{
		mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_foreign_cloud_image"),
	}
	if resp, ferr := fixture.service.SubmitScenarioJob(ctx, foreignReq); resp != nil {
		t.Fatalf("foreign Cloud artifact returned Job: %+v", resp)
	} else if reason, ok := grpcerr.ExtractReasonCode(ferr); !ok || reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN || statusCode(ferr) != codes.PermissionDenied {
		t.Fatalf("foreign Cloud artifact submit error=%v code=%v reason=%v present=%v", ferr, statusCode(ferr), reason, ok)
	}
	if len(fixture.service.scenarioJobs.jobs) != 0 {
		t.Fatalf("missing Cloud artifact reference created %d jobs", len(fixture.service.scenarioJobs.jobs))
	}
}

func installLocalAppImageArtifactTestExecution(t *testing.T, svc *Service, configurationID string) {
	t.Helper()
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
		appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent(capabilitydriver.StableDiffusionCapabilityContract))); err != nil {
		t.Fatalf("install Local App AIConfig: %v", err)
	}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{
		projection: selectedQwenImageEditExecutionForArtifactTest(t, configurationID),
	})
}

func selectedQwenImageEditExecutionForArtifactTest(t *testing.T, configurationID string) *localexecution.SelectedLocalExecution {
	t.Helper()
	portable, err := structpb.NewStruct(map[string]any{
		"executionOptions": map[string]any{
			"steps": 2.0, "cfgScale": 2.5, "width": 64.0, "height": 64.0,
			"seed": 7.0, "threads": 1.0, "sampler": "euler",
			"diffusionFlashAttention": true, "offloadParamsToCPU": true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	driver := capabilitydriver.StableDiffusionImageDriver{}
	features := []string{aicapabilities.FeatureInputImage}
	requirements, reason := driver.Interpret(capabilitydriver.InterpretInput{
		RecipeID: capabilitydriver.StableDiffusionQwenImageEditRecipeID, PortableConfig: portable, SupportedFeatures: features,
	})
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatalf("Interpret Qwen edit: %v", reason)
	}
	root := t.TempDir()
	bindings := make([]localexecution.ExactBinding, 0, len(requirements))
	for _, requirement := range requirements {
		extension := ".gguf"
		if requirement.GetRequirementId() == capabilitydriver.StableDiffusionVAERequirementID {
			extension = ".safetensors"
		}
		path := filepath.Join(root, requirement.GetRequirementId()+extension)
		content := []byte(requirement.GetRequirementId())
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256(content)
		entrySHA256 := hex.EncodeToString(digest[:])
		modelAssetID := configurationID + "-" + requirement.GetRequirementId()
		bindings = append(bindings, localexecution.ExactBinding{
			RequirementID:     requirement.GetRequirementId(),
			ModelAssetID:      modelAssetID,
			AbsolutePath:      path,
			VerifiedContentID: "sha256:" + entrySHA256,
			EntrySHA256:       entrySHA256,
		})
	}
	return &localexecution.SelectedLocalExecution{
		LoadoutID:          configurationID,
		RecipeID:           capabilitydriver.StableDiffusionQwenImageEditRecipeID,
		RecipeRevision:     "1",
		CapabilityContract: capabilitydriver.StableDiffusionCapabilityContract,
		DisplayName:        configurationID,
		DriverIdentity: (&capabilitydriver.Identity{
			ImplementationID: capabilitydriver.StableDiffusionImplementationID,
			DriverID:         capabilitydriver.StableDiffusionDriverID,
			DriverDialect:    capabilitydriver.StableDiffusionDriverDialect,
		}).Proto(),
		PortableConfig:                  portable,
		Requirements:                    requirements,
		ExactBindings:                   bindings,
		ImplementationSupportedFeatures: append([]string(nil), features...),
		ConfiguredFeatures:              append([]string(nil), features...),
		Configured:                      true,
	}
}

func putImageArtifactRecordForTest(
	t *testing.T,
	svc *Service,
	artifactID string,
	owner *runtimeartifact.ArtifactOwner,
	mimeType string,
	payload []byte,
) {
	t.Helper()
	if err := svc.runtimeArtifacts.Put(artifactID, runtimeartifact.ArtifactRecord{
		Bytes: payload, MimeType: mimeType, Owner: owner,
	}); err != nil {
		t.Fatalf("put image artifact %q: %v", artifactID, err)
	}
}

// Ordered MediaInputItem[] references are admitted for multi-ref Local edit
// loadouts and External ComfyUI (while external raw HTTPS URLs remain rejected).
func TestOrderedImageReferencesRequireAnAdmittedExecutionPath(t *testing.T) {
	spec := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "combine images",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "front"),
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "back"),
		},
	}
	if err := requireSelectedImageRequestFeatures(spec, &localexecution.SelectedLocalExecution{RecipeID: "qwen-image-edit-2511", ConfiguredFeatures: []string{aicapabilities.FeatureInputImage}}); err != nil {
		t.Fatalf("ordered image references on admitted Local edit loadout rejected: %v", err)
	}
	if err := requireSelectedImageRequestFeatures(spec, &localexecution.SelectedLocalExecution{RecipeID: "z-image"}); err == nil {
		t.Fatal("ordered image references admitted on loadout without input.image feature")
	}
	req := &runtimev1.SubmitScenarioJobRequest{ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: spec}}}
	if err := rejectForbiddenExternalMediaRequestInputs(req); err != nil {
		t.Fatalf("ordered owned artifact references rejected on external ComfyUI path: %v", err)
	}
	httpsReq := &runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "combine images",
			Inputs: []*runtimev1.MediaInputItem{mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/front.png")},
		}}},
	}
	err := rejectForbiddenExternalMediaRequestInputs(httpsReq)
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)
}

func makeSizedTestPNGBytes(t *testing.T, width, height int, fill color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, fill)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode %dx%d PNG: %v", width, height, err)
	}
	return buf.Bytes()
}

func TestLocalImageMaskExecutionMetadataValidationAndRehydration(t *testing.T) {
	svc := newTestService(nil)
	selected := selectedQwenImageEditExecutionForArtifactTest(t, "local-app-qwen-edit-mask-metadata")
	selected.ImplementationSupportedFeatures = []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}
	selected.ConfiguredFeatures = []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}
	if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
		appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent(capabilitydriver.StableDiffusionCapabilityContract))); err != nil {
		t.Fatalf("install Local App AIConfig: %v", err)
	}
	svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
	host := &localImageHostStub{entered: make(chan struct{})}
	svc.SetLocalImageExecutionHost(host)

	sourceBytes := makeSizedTestPNGBytes(t, 64, 64, color.RGBA{R: 20, G: 40, B: 80, A: 255})
	maskMatchBytes := makeSizedTestPNGBytes(t, 64, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255})
	maskMismatchBytes := makeSizedTestPNGBytes(t, 128, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255})

	uploadedSource, err := streamTestMedia(svc, localAppMediaUploadContext(), "image/png", sourceBytes)
	if err != nil {
		t.Fatalf("upload source: %v", err)
	}
	uploadedMaskMatch, err := streamTestMedia(svc, localAppMediaUploadContext(), "image/png", maskMatchBytes)
	if err != nil {
		t.Fatalf("upload matching mask: %v", err)
	}
	uploadedMaskMismatch, err := streamTestMedia(svc, localAppMediaUploadContext(), "image/png", maskMismatchBytes)
	if err != nil {
		t.Fatalf("upload mismatched mask: %v", err)
	}
	owner := &runtimeartifact.ArtifactOwner{
		SubjectUserID: "account-1", RegisteredAppSubject: "principal-1", AppID: "producer-app",
	}
	putImageArtifactRecordForTest(t, svc, "artifact_mask_corrupt", owner, "image/png", []byte("corrupt-png-bytes"))

	submitCtx := localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	strength := float32(0.7)

	// 1. Mismatched mask dimensions must fail closed pre-dispatch with AI_INPUT_INVALID and zero jobs.
	_, err = svc.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt:   "inpaint sky",
				Size:     "64x64",
				Strength: &strength,
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedMaskMismatch.GetArtifactId()),
				},
			},
		},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)

	// 2. Corrupt image bytes declared as image/png must fail container sniffing pre-dispatch with ARTIFACT_MIME_MISMATCH.
	_, err = svc.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt: "inpaint sky",
				Size:   "64x64",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "artifact_mask_corrupt"),
				},
			},
		},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)

	// 3. Feature gate rejects mask when input.mask is not configured or recipe does not support masks.
	maskSpec := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "inpaint",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedMaskMatch.GetArtifactId()),
		},
	}
	err = requireSelectedImageRequestFeatures(maskSpec, &localexecution.SelectedLocalExecution{
		RecipeID:           capabilitydriver.StableDiffusionSDXLRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	err = requireSelectedImageRequestFeatures(maskSpec, &localexecution.SelectedLocalExecution{
		RecipeID:           "z-image",
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED)
	if err := requireSelectedImageRequestFeatures(maskSpec, &localexecution.SelectedLocalExecution{
		RecipeID:           capabilitydriver.StableDiffusionSDXLRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputMask},
	}); err != nil {
		t.Fatalf("SDXL inpaint with input.mask feature rejected: %v", err)
	}
	// 3b. SDXL without ControlNet (ConfiguredFeatures: nil) admits ordinary SOURCE img2img without mask.
	sourceOnlySpec := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "restyle source",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
		},
	}
	if err := requireSelectedImageRequestFeatures(sourceOnlySpec, &localexecution.SelectedLocalExecution{
		RecipeID:           capabilitydriver.StableDiffusionSDXLRecipeID,
		ConfiguredFeatures: nil,
	}); err != nil {
		t.Fatalf("SDXL without ControlNet ordinary SOURCE img2img rejected: %v", err)
	}
	// 3c. REFERENCE + MASK without SOURCE must fail closed with AI_INPUT_INVALID.
	refPlusMaskNoSourceSpec := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "edit ref with mask but no source",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedMaskMatch.GetArtifactId()),
		},
	}
	err = requireSelectedImageRequestFeatures(refPlusMaskNoSourceSpec, &localexecution.SelectedLocalExecution{
		RecipeID:           capabilitydriver.StableDiffusionQwenImageEditRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
	})
	assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)

	if len(svc.scenarioJobs.jobs) != 0 {
		t.Fatalf("rejected mask requests created %d jobs", len(svc.scenarioJobs.jobs))
	}

	// 4. Matching 64x64 source + mask succeeds and stages exact non-zero Width/Height metadata in ResolvedAssembly.Inputs.
	effective, err := svc.captureLocalImageEffectiveInputs(submitCtx, &runtimev1.ScenarioRequestHead{AppId: "nimi.realm-persona-studio"}, &runtimev1.ImageGenerateScenarioSpec{
		Prompt:   "inpaint sky",
		Size:     "64x64",
		Strength: &strength,
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedMaskMatch.GetArtifactId()),
		},
	})
	if err != nil {
		t.Fatalf("captureLocalImageEffectiveInputs(matching mask): %v", err)
	}
	if len(effective.resolvedAssembly.Inputs) != 2 {
		t.Fatalf("staged inputs count = %d, want 2", len(effective.resolvedAssembly.Inputs))
	}
	for _, in := range effective.resolvedAssembly.Inputs {
		if in.Width != 64 || in.Height != 64 {
			t.Fatalf("staged input %s dimensions = %dx%d, want 64x64", in.Role, in.Width, in.Height)
		}
	}

	submitted, err := svc.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
				Prompt:   "inpaint sky",
				Size:     "64x64",
				Strength: &strength,
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedSource.GetArtifactId()),
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, uploadedMaskMatch.GetArtifactId()),
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob(matching mask): %v", err)
	}
	terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, submitted.GetJob().GetJobId())
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("terminal mask job = %+v", terminal)
	}
}
