package capabilitydriver

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"google.golang.org/protobuf/types/known/structpb"
)

func testStableDiffusionPNGBytes(t *testing.T, width, height int, fill color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, fill)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode %dx%d test PNG: %v", width, height, err)
	}
	return buf.Bytes()
}

func TestStableDiffusionInterpretTxt2ImgProjectsRequiredFamilyComposition(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "z-image"})
	requirements, reason := (StableDiffusionImageDriver{}).Interpret(InterpretInput{RecipeID: "z-image", PortableConfig: portable})
	if reason != success {
		t.Fatalf("Interpret: %v", reason)
	}
	wantIDs := []string{
		StableDiffusionMainRequirementID,
		StableDiffusionTextEncoderRequirementID,
		StableDiffusionVAERequirementID,
	}
	if len(requirements) != len(wantIDs) {
		t.Fatalf("requirements = %#v", requirements)
	}
	for index, wantID := range wantIDs {
		if requirements[index].GetRequirementId() != wantID || requirements[index].GetOccurrenceOrdinal() != 0 || strings.TrimSpace(requirements[index].GetDisplayLabel()) == "" {
			t.Fatalf("requirement[%d] = %#v", index, requirements[index])
		}
	}
	for _, requirement := range requirements {
		if requirement.GetResourceKind() == inputImageFeature {
			t.Fatalf("txt2img projected an input.image resource: %#v", requirements)
		}
		if requirement.GetPolicy() != LocalCapabilityRequirementPolicySubstitutable || requirement.GetPreferredVerifiedContentId() != "" {
			t.Fatalf("image requirement projected asset-selection intent: %#v", requirement)
		}
	}
	if requirements[0].GetRole() != LocalCapabilityRequirementRoleMain ||
		requirements[1].GetRole() != LocalCapabilityRequirementRoleCompanion ||
		requirements[2].GetRole() != LocalCapabilityRequirementRoleCompanion {
		t.Fatalf("roles = %#v", requirements)
	}
	if requirements[1].GetResourceKind() != "auxiliary" || requirements[2].GetResourceKind() != "vae" {
		t.Fatalf("independent model-axis kinds = %#v", requirements)
	}
}

func TestStableDiffusionProjectsTextEncoderFromBoundedGGUFMetadata(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	requirements, reason := driver.ProjectRecipe("z-image", stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "z-image"}), nil)
	if reason != success || len(requirements) != 3 {
		t.Fatalf("ProjectRecipe = requirements=%+v reason=%v", requirements, reason)
	}
	contentDigest := strings.Repeat("a", 64)
	entryDigest := strings.Repeat("b", 64)
	projection, reason := projectLlamaBindingForTest(driver, ModelAssetBindingInput{
		RecipeID:    "z-image",
		Requirement: requirements[1],
		Binding: &ModelAssetExactBinding{
			RequirementId: requirements[1].GetRequirementId(), ModelAssetId: "model/text-encoder",
			VerifiedContentId: "sha256:" + contentDigest, EntrySha256: entryDigest,
		},
		Entry: ModelAssetFileFact{
			RelativePath: "qwen3-text-encoder.gguf", SizeBytes: 1 << 30,
			FormatProbe: boundedLLMGGUFProbeWithTruncatedTokenizer(t, "qwen3", 262144),
		},
	})
	if reason != success || projection.Descriptor.Family != "qwen" {
		t.Fatalf("ProjectModelAssetBinding = projection=%+v reason=%v", projection, reason)
	}
}

func TestStableDiffusionInterpretInputImageSupportMustMatchPortableDeclaration(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	portable := stableDiffusionPortableForTest(t, map[string]any{
		"modelFamily": "qwen-image",
		"recipeId":    "qwen-image-edit-2511",
	})
	requirements, reason := driver.Interpret(InterpretInput{RecipeID: StableDiffusionQwenImageEditRecipeID, PortableConfig: portable, SupportedFeatures: []string{
		aicapabilities.FeatureInputImage,
		aicapabilities.FeatureInputImage,
	}})
	if reason != success || len(requirements) != 3 ||
		requirements[0].GetRequirementId() != StableDiffusionMainRequirementID ||
		requirements[1].GetRequirementId() != StableDiffusionTextEncoderRequirementID ||
		requirements[2].GetRequirementId() != StableDiffusionVAERequirementID {
		t.Fatalf("instruction-edit interpretation = %v %#v", reason, requirements)
	}
	for _, requirement := range requirements {
		if strings.Contains(requirement.GetRequirementId(), "input") || requirement.GetResourceKind() == inputImageFeature {
			t.Fatalf("input.image was incorrectly projected as a LocalAsset requirement: %#v", requirement)
		}
	}
	if _, reason := driver.Interpret(InterpretInput{RecipeID: StableDiffusionQwenImageEditRecipeID, PortableConfig: portable}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED {
		t.Fatalf("missing derived feature claim reason = %v", reason)
	}
	textOnly := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "qwen-image", "recipeId": "qwen-image"})
	if _, reason := driver.Interpret(InterpretInput{RecipeID: StableDiffusionQwenImageRecipeID, PortableConfig: textOnly, SupportedFeatures: []string{inputImageFeature}}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED {
		t.Fatalf("undeclared input.image reason = %v", reason)
	}
}

func TestStableDiffusionInterpretRejectsUnsupportedLoRAConfiguration(t *testing.T) {
	for _, loras := range []any{
		[]any{},
		[]any{map[string]any{"displayLabel": "unsupported", "weight": 0.7}},
	} {
		portable := stableDiffusionPortableForTest(t, map[string]any{
			"modelFamily": "z-image",
			"loras":       loras,
		})
		requirements, reason := (StableDiffusionImageDriver{}).Interpret(InterpretInput{RecipeID: "z-image", PortableConfig: portable})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID || requirements != nil {
			t.Fatalf("LoRA config admission = reason=%v requirements=%#v", reason, requirements)
		}
	}
}

func TestStableDiffusionValidateCombinationRejectsRetiredLoRARequirementTail(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "z-image"})
	requirements, reason := (StableDiffusionImageDriver{}).Interpret(InterpretInput{RecipeID: "z-image", PortableConfig: portable})
	if reason != success {
		t.Fatalf("Interpret: %v", reason)
	}
	requirements = append(requirements, &LocalCapabilityRequirement{
		RequirementId:     "companion.lora.1",
		Role:              LocalCapabilityRequirementRoleCompanion,
		ResourceKind:      "lora",
		Policy:            LocalCapabilityRequirementPolicySubstitutable,
		OccurrenceOrdinal: 1,
		DisplayLabel:      "Retired LoRA",
	})
	reason = (StableDiffusionImageDriver{}).ValidateCombination(
		requirements,
		make([]*ModelAssetExactBinding, len(requirements)),
		make([]ModelAssetDescriptor, len(requirements)),
	)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE {
		t.Fatalf("retired LoRA requirement tail reason = %v", reason)
	}
}

func TestStableDiffusionInterpretRejectsUnknownAndProtectedPortableFields(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	for _, fields := range []map[string]any{
		{"modelFamily": "unknown"},
		{"modelFamily": "z-image-turbo"},
		{"modelFamily": "z-image-base"},
		{"modelFamily": "z-image", "modelPath": "/models/main.gguf"},
		{"modelFamily": "z-image", "mainRequirementPolicy": "strict"},
		{"modelFamily": "z-image", "mainVerifiedContentId": "sha256:" + strings.Repeat("a", 64)},
		{"modelFamily": "z-image", "uncondDiffusionVerifiedContentId": "sha256:" + strings.Repeat("a", 64)},
		{"modelFamily": "z-image", "loras": []any{map[string]any{"occurrenceOrdinal": 2}}},
		{"modelFamily": "z-image", "executionOptions": map[string]any{"steps": 0}},
	} {
		portable, err := structpb.NewStruct(fields)
		if err != nil {
			t.Fatal(err)
		}
		if _, reason := driver.Interpret(InterpretInput{RecipeID: "z-image", PortableConfig: portable}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
			t.Fatalf("fields %#v reason = %v", fields, reason)
		}
	}
}

func TestStableDiffusionIdeogramProjectsUnconditionalDiffusionCompanion(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "ideogram4"})
	requirements, reason := (StableDiffusionImageDriver{}).Interpret(InterpretInput{RecipeID: "ideogram4", PortableConfig: portable})
	if reason != success || len(requirements) != 4 {
		t.Fatalf("Interpret = %v %#v", reason, requirements)
	}
	uncond := requirements[3]
	if uncond.GetRequirementId() != StableDiffusionUncondDiffusionRequirementID || uncond.GetResourceKind() != "image" || uncond.GetOccurrenceOrdinal() != 0 {
		t.Fatalf("unconditional diffusion requirement = %#v", uncond)
	}
}

func TestStableDiffusionEffectiveRequestDefaultsUsePortableExecutionOptions(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{
		"modelFamily":      "z-image",
		"executionOptions": map[string]any{"width": 768, "height": 512, "seed": 13},
	})
	defaults := (StableDiffusionImageDriver{}).EffectiveRequestDefaults("z-image", portable)
	if defaults["n"] != "1" || defaults["size"] != "768x512" || defaults["seed"] != "13" {
		t.Fatalf("effective request defaults = %#v", defaults)
	}
}

func TestStableDiffusionPlanNormalizesRequestAndProtectsCapturedState(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{
		"modelFamily": "z-image",
		"executionOptions": map[string]any{
			"steps": 30, "cfgScale": 4.5, "width": 640, "height": 640, "seed": 13,
			"sampler": "euler_a", "scheduler": "karras", "threads": 8,
			"diffusionFlashAttention": true, "offloadParamsToCPU": true,
		},
	})
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
	}
	plan, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "  a lighthouse  ", NegativePrompt: " fog ", N: testInt32(2), Size: "768x512", Seed: testInt64(99),
		},
	})
	if err != nil {
		t.Fatalf("PlanImageInvocation: %v", err)
	}
	load, ok := plan.LoadPlan().(StableDiffusionCPPLoadPlan)
	if !ok {
		t.Fatalf("load plan type = %T", plan.LoadPlan())
	}
	request, ok := plan.RequestPlan().(StableDiffusionCPPTextToImageRequestPlan)
	if !ok {
		t.Fatalf("request plan type = %T", plan.RequestPlan())
	}
	result, ok := plan.ResultConstraints().(StableDiffusionCPPResultConstraints)
	if !ok {
		t.Fatalf("result constraints type = %T", plan.ResultConstraints())
	}
	if load.Main().AbsolutePath() != filepath.Join(root, "main.gguf") || load.TextEncoder().AbsolutePath() != filepath.Join(root, "text.gguf") || load.VAE().AbsolutePath() != filepath.Join(root, "vae.safetensors") {
		t.Fatalf("plan component paths are incomplete: %#v", plan.ModelFiles())
	}
	if request.Width() != 768 || request.Height() != 512 || request.Steps() != 30 || request.CFGScale() != 4.5 || request.Seed() != 99 || result.ArtifactCount() != 2 ||
		request.Prompt() != "a lighthouse" || request.NegativePrompt() != "fog" || request.Sampler() != "euler_a" || request.Scheduler() != "karras" ||
		load.Threads() != 8 || !load.DiffusionFlashAttention() || !load.OffloadParamsToCPU() || result.MediaType() != "image/png" {
		t.Fatalf("normalized plan sampling fields are incorrect")
	}
	files := plan.ModelFiles()
	files[0] = InvocationExactBinding{}
	if plan.ModelFiles()[0].AbsolutePath == "" {
		t.Fatal("image plan exposed mutable captured state")
	}
}

func TestStableDiffusionQwenGeneratePlansExactThreeSlotTopology(t *testing.T) {
	root := t.TempDir()
	mainPath := filepath.Join(root, "qwen-image.gguf")
	textPath := filepath.Join(root, "qwen-vl.gguf")
	vaePath := filepath.Join(root, "qwen-image-vae.safetensors")
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", vaePath, 'c'),
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", mainPath, 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", textPath, 'b'),
	}
	plan, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
		RecipeID: StableDiffusionQwenImageRecipeID,
		PortableConfig: stableDiffusionPortableForTest(t, map[string]any{
			"modelFamily": "qwen-image", "recipeId": "qwen-image",
		}),
		ExactBindings: bindings,
		Request:       &runtimev1.ImageGenerateScenarioSpec{Prompt: "a moonlit harbor"},
	})
	if err != nil {
		t.Fatalf("PlanImageInvocation: %v", err)
	}
	load, loadOK := plan.LoadPlan().(StableDiffusionCPPLoadPlan)
	_, requestOK := plan.RequestPlan().(StableDiffusionCPPTextToImageRequestPlan)
	files := plan.ModelFiles()
	_, hasUncond := load.UncondDiffusion()
	if !loadOK || !requestOK || load.RecipeID() != "qwen-image" || len(files) != 3 ||
		files[0].AbsolutePath != mainPath || files[1].AbsolutePath != textPath || files[2].AbsolutePath != vaePath ||
		load.Main().AbsolutePath() != mainPath || load.TextEncoder().AbsolutePath() != textPath || load.VAE().AbsolutePath() != vaePath ||
		hasUncond || load.QwenImageZeroCondT() || load.FlowShift() != 3 {
		t.Fatalf("Qwen Image three-slot plan is incomplete: files=%#v load=%#v request=%T", files, load, plan.RequestPlan())
	}
}

func TestQwenImage21PlansOneTextImageWithNativeFlowSchedule(t *testing.T) {
	root := t.TempDir()
	input := ImageInvocationInput{
		RecipeID: StableDiffusionQwenImage21RecipeID,
		ExactBindings: []InvocationExactBinding{
			stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
			stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "encoder", filepath.Join(root, "encoder.gguf"), 'b'),
			stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
		},
		Request: &runtimev1.ImageGenerateScenarioSpec{Prompt: "A lighthouse", NegativePrompt: "fog", Size: "512x384"},
	}
	driver := StableDiffusionImageDriver{}
	plan, err := driver.PlanImageInvocation(input)
	if err != nil {
		t.Fatal(err)
	}
	if load := plan.LoadPlan().(StableDiffusionCPPLoadPlan); load.FlowShift() != 0 || plan.RequestPlan().NegativePrompt() != "fog" {
		t.Fatal("the request must preserve the native flow schedule and the negative prompt")
	}
	input.Request.Size = "520x384"
	if _, err := driver.PlanImageInvocation(input); err == nil {
		t.Fatal("accepted a width that is not divisible by 32")
	}
	input.Request.Size = "512x384"
	two := int32(2)
	input.Request.N = &two
	if _, err := driver.PlanImageInvocation(input); err == nil {
		t.Fatal("accepted a batch of two images")
	}
	input.Request.N = nil
	input.Inputs = []ImageResolvedInput{{Role: ImageResolvedInputRoleSource, SourceIdentity: "owned-image", ImageBytes: []byte("image")}}
	if _, err := driver.PlanImageInvocation(input); err == nil {
		t.Fatal("text-to-image recipe accepted a reference image")
	}
}

func TestStableDiffusionQwenRecipesProjectSubstitutableModelContractSlots(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	for _, test := range []struct {
		name     string
		recipeID string
		features []string
	}{
		{name: "generate", recipeID: StableDiffusionQwenImageRecipeID},
		{name: "edit", recipeID: StableDiffusionQwenImageEditRecipeID, features: []string{aicapabilities.FeatureInputImage}},
	} {
		t.Run(test.name, func(t *testing.T) {
			options := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "qwen-image", "recipeId": test.recipeID})
			requirements, reason := driver.ProjectRecipe(test.recipeID, options, test.features)
			if reason != success || len(requirements) != 3 {
				t.Fatalf("ProjectRecipe = %v %#v", reason, requirements)
			}
			for _, requirement := range requirements {
				if requirement.GetPolicy() != LocalCapabilityRequirementPolicySubstitutable ||
					requirement.GetPreferredVerifiedContentId() != "" {
					t.Fatalf("catalog recommendation leaked into Driver admission: %#v", requirement)
				}
			}
		})
	}
}

func TestStableDiffusionIdeogram4PlansExactFourSlotTopology(t *testing.T) {
	root := t.TempDir()
	mainPath := filepath.Join(root, "ideogram4.gguf")
	textPath := filepath.Join(root, "qwen-vl.gguf")
	vaePath := filepath.Join(root, "flux2-vae.safetensors")
	uncondPath := filepath.Join(root, "ideogram4-uncond.gguf")
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionUncondDiffusionRequirementID, "uncond", uncondPath, 'd'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", vaePath, 'c'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", textPath, 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", mainPath, 'a'),
	}
	plan, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
		RecipeID: "ideogram4",
		PortableConfig: stableDiffusionPortableForTest(t, map[string]any{
			"modelFamily": "ideogram4", "recipeId": "ideogram4",
		}),
		ExactBindings: bindings,
		Request:       &runtimev1.ImageGenerateScenarioSpec{Prompt: "editorial poster"},
	})
	if err != nil {
		t.Fatalf("PlanImageInvocation: %v", err)
	}
	load, loadOK := plan.LoadPlan().(StableDiffusionCPPLoadPlan)
	_, requestOK := plan.RequestPlan().(StableDiffusionCPPTextToImageRequestPlan)
	uncond, hasUncond := load.UncondDiffusion()
	files := plan.ModelFiles()
	if !loadOK || !requestOK || load.RecipeID() != "ideogram4" || len(files) != 4 ||
		files[0].AbsolutePath != mainPath || files[1].AbsolutePath != textPath || files[2].AbsolutePath != vaePath || files[3].AbsolutePath != uncondPath ||
		load.Main().AbsolutePath() != mainPath || load.TextEncoder().AbsolutePath() != textPath || load.VAE().AbsolutePath() != vaePath ||
		!hasUncond || uncond.AbsolutePath() != uncondPath || load.QwenImageZeroCondT() {
		t.Fatalf("Ideogram4 four-slot plan is incomplete: files=%#v load=%#v request=%T", files, load, plan.RequestPlan())
	}
}

func TestStableDiffusionDriverTranslatesOnlyValidBackendObservations(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{
		"modelFamily":      "z-image",
		"executionOptions": map[string]any{"steps": 20, "width": 64, "height": 64},
	})
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
	}
	plan, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", Size: "64x64"},
	})
	if err != nil {
		t.Fatal(err)
	}
	progress, err := plan.TranslateProgress(ImageBackendProgressObservation{CurrentStep: 10, TotalSteps: 20, ProgressPercent: 50})
	if err != nil || progress.CurrentStep != 10 {
		t.Fatalf("valid progress = %+v err=%v", progress, err)
	}
	for _, observation := range []ImageBackendProgressObservation{
		{CurrentStep: 0, TotalSteps: 20, ProgressPercent: 0},
		{CurrentStep: 10, TotalSteps: 19, ProgressPercent: 52},
		{CurrentStep: 10, TotalSteps: 20, ProgressPercent: 49},
	} {
		if _, err := plan.TranslateProgress(observation); err == nil {
			t.Fatalf("invalid progress was accepted: %+v", observation)
		}
	}
	artifact, err := plan.TranslateArtifact(ImageBackendArtifactObservation{
		Index: 1, Seed: 7, Payload: []byte("png"), Format: "png", Width: 64, Height: 64,
	})
	if err != nil || artifact.MediaType != "image/png" || artifact.Seed != 7 {
		t.Fatalf("valid artifact = %+v err=%v", artifact, err)
	}
	for _, observation := range []ImageBackendArtifactObservation{
		{Index: 0, Payload: []byte("png"), Format: "png", Width: 64, Height: 64},
		{Index: 1, Payload: nil, Format: "png", Width: 64, Height: 64},
		{Index: 1, Seed: -1, Payload: []byte("png"), Format: "png", Width: 64, Height: 64},
		{Index: 1, Payload: []byte("png"), Format: "jpeg", Width: 64, Height: 64},
		{Index: 1, Payload: []byte("png"), Format: "png", Width: 128, Height: 64},
	} {
		if _, err := plan.TranslateArtifact(observation); err == nil {
			t.Fatalf("invalid artifact was accepted: %+v", observation)
		}
	}
	if err := plan.TranslateFailure(ImageBackendFailureStage("unknown"), errors.New("backend")); err == nil || !strings.Contains(err.Error(), "stage is unknown") {
		t.Fatalf("unknown failure stage = %v", err)
	}
}

func TestStableDiffusionPlanClassifiesImageCountAndSizeAsInvalidOptions(t *testing.T) {
	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "z-image"})
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
	}
	driver := StableDiffusionImageDriver{}

	valid := []struct {
		name      string
		n         *int32
		size      string
		wantCount int
	}{
		{name: "absent count", wantCount: 1},
		{name: "minimum count and size", n: testInt32(1), size: "64x64", wantCount: 1},
		{name: "maximum count and size", n: testInt32(4), size: "4096x4096", wantCount: 4},
	}
	for _, test := range valid {
		t.Run(test.name, func(t *testing.T) {
			plan, err := driver.PlanImageInvocation(ImageInvocationInput{
				RecipeID:       "z-image",
				PortableConfig: portable,
				ExactBindings:  bindings,
				Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", N: test.n, Size: test.size},
			})
			if err != nil || plan == nil || plan.ImageCount() != test.wantCount {
				t.Fatalf("plan=%v count=%d err=%v", plan, plan.ImageCount(), err)
			}
		})
	}

	invalid := []struct {
		name string
		n    *int32
		size string
	}{
		{name: "explicit zero count", n: testInt32(0)},
		{name: "negative count", n: testInt32(-1)},
		{name: "count above local maximum", n: testInt32(5)},
		{name: "malformed size", size: "not-a-size"},
		{name: "width below minimum", size: "63x64"},
		{name: "height not divisible by eight", size: "64x65"},
		{name: "dimension above maximum", size: "4104x64"},
	}
	for _, test := range invalid {
		t.Run(test.name, func(t *testing.T) {
			_, err := driver.PlanImageInvocation(ImageInvocationInput{
				RecipeID:       "z-image",
				PortableConfig: portable,
				ExactBindings:  bindings,
				Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", N: test.n, Size: test.size},
			})
			var invocationErr *InvocationError
			if !errors.As(err, &invocationErr) || invocationErr.Kind != InvocationFailureInvalidOption {
				t.Fatalf("error=%v kind=%v", err, invocationErr)
			}
		})
	}
}

func TestStableDiffusionImageRecipeModelFamilyIsExact(t *testing.T) {
	for recipeID, want := range map[string]string{
		"z-image":              "z-image",
		"ideogram4":            "ideogram4",
		"qwen-image":           "qwen-image",
		"qwen-image-edit-2511": "qwen-image",
	} {
		if got, ok := StableDiffusionImageRecipeModelFamily(recipeID); !ok || got != want {
			t.Fatalf("recipe %q family=%q present=%v, want %q", recipeID, got, ok, want)
		}
	}
	for _, recipeID := range []string{"", "flux"} {
		if got, ok := StableDiffusionImageRecipeModelFamily(recipeID); ok {
			t.Fatalf("unsupported recipe %q returned family %q", recipeID, got)
		}
	}
}

func TestStableDiffusionPlanOwnsResponseFormatAdmission(t *testing.T) {
	t.Parallel()
	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "z-image"})
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
	}
	driver := StableDiffusionImageDriver{}

	if _, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "image",
		},
	}); err != nil {
		t.Fatalf("basic image invocation: %v", err)
	}

	_, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt:       "image",
			OutputFormat: "binary",
		},
	})
	var invocationErr *InvocationError
	if !errors.As(err, &invocationErr) || invocationErr.Kind != InvocationFailureUnsupported {
		t.Fatalf("unsupported output format error=%v kind=%v", err, invocationErr)
	}
}

func TestStableDiffusionQwenImageEditReferenceMinItemsZeroWhenSourceAllowed(t *testing.T) {
	profile, _, reason := (StableDiffusionImageDriver{}).ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           StableDiffusionQwenImageEditRecipeID,
		PlatformTuple:      "windows/amd64",
	})
	if reason != success || profile == nil {
		t.Fatalf("qwen-image-edit profile failed: profile=%+v reason=%v", profile, reason)
	}
	var refRole, srcRole *MediaRoleCapabilitySpec
	for i := range profile.InputRoles {
		r := &profile.InputRoles[i]
		switch r.Role {
		case MediaInputRoleReference:
			refRole = r
		case MediaInputRoleSource:
			srcRole = r
		}
	}
	if refRole == nil || srcRole == nil {
		t.Fatalf("expected both REFERENCE and SOURCE roles on qwen-image-edit, got %+v", profile.InputRoles)
	}
	if refRole.MinItems != 0 {
		t.Fatalf("qwen-image-edit REFERENCE min_items = %d, want 0 (SOURCE alone is valid)", refRole.MinItems)
	}
}

func TestStableDiffusionSeedAdmissionMatchesManagedInt32Carrier(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	for _, seed := range []int64{-1, 0, math.MaxInt32} {
		portable := stableDiffusionPortableForTest(t, map[string]any{
			"modelFamily":      "z-image",
			"executionOptions": map[string]any{"seed": seed},
		})
		if _, reason := driver.Interpret(InterpretInput{RecipeID: "z-image", PortableConfig: portable}); reason != success {
			t.Fatalf("portable seed %d reason = %v", seed, reason)
		}
		if got := driver.EffectiveRequestDefaults("z-image", portable)["seed"]; got != fmt.Sprint(seed) {
			t.Fatalf("portable seed %d default = %q", seed, got)
		}
	}
	for _, seed := range []int64{-2, math.MinInt32, int64(math.MinInt32) - 1, int64(math.MaxInt32) + 1} {
		portable := stableDiffusionPortableForTest(t, map[string]any{
			"modelFamily":      "z-image",
			"executionOptions": map[string]any{"seed": seed},
		})
		if _, reason := driver.Interpret(InterpretInput{RecipeID: "z-image", PortableConfig: portable}); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
			t.Fatalf("portable seed %d reason = %v", seed, reason)
		}
	}

	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "z-image"})
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
	}
	for _, seed := range []int64{0, -1, math.MaxInt32} {
		plan, err := driver.PlanImageInvocation(ImageInvocationInput{
			RecipeID:       "z-image",
			PortableConfig: portable,
			ExactBindings:  bindings,
			Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", Seed: testInt64(seed)},
		})
		if err != nil || plan.RequestPlan().Seed() != seed {
			t.Fatalf("request seed %d plan=%v err=%v", seed, plan, err)
		}
	}
	omitted, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "image"},
	})
	if err != nil || omitted == nil || omitted.RequestPlan().Seed() != 42 {
		t.Fatalf("omitted request seed plan=%v err=%v", omitted, err)
	}
	for _, seed := range []int64{-2, math.MinInt32, int64(math.MinInt32) - 1, int64(math.MaxInt32) + 1} {
		_, err := driver.PlanImageInvocation(ImageInvocationInput{
			RecipeID:       "z-image",
			PortableConfig: portable,
			ExactBindings:  bindings,
			Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "image", Seed: testInt64(seed)},
		})
		var invocationErr *InvocationError
		if !errors.As(err, &invocationErr) || invocationErr.Kind != InvocationFailureInvalidRequest {
			t.Fatalf("request seed %d error = %v", seed, err)
		}
	}
	_, err = driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "overflow", N: testInt32(2), Seed: testInt64(math.MaxInt32)},
	})
	var overflowErr *InvocationError
	if !errors.As(err, &overflowErr) || overflowErr.Kind != InvocationFailureInvalidRequest {
		t.Fatalf("batch seed overflow error = %v", err)
	}
	bounded, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       "z-image",
		PortableConfig: portable,
		ExactBindings:  bindings,
		Request:        &runtimev1.ImageGenerateScenarioSpec{Prompt: "bounded", N: testInt32(4), Seed: testInt64(math.MaxInt32 - 3)},
	})
	if err != nil {
		t.Fatalf("bounded batch seed plan: %v", err)
	}
	if got, err := bounded.ResolveArtifactSeed(math.MaxInt32-3, 4); err != nil || got != math.MaxInt32 {
		t.Fatalf("last bounded batch seed = %d, err=%v", got, err)
	}
}

func TestStableDiffusionProcessKeyCoversEveryLoadTimeInstruction(t *testing.T) {
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
	}
	plan := func(cfgScale float64, sampler, scheduler, prompt string) *ImageInvocationPlan {
		portable := stableDiffusionPortableForTest(t, map[string]any{
			"modelFamily": "z-image",
			"executionOptions": map[string]any{
				"steps": 9, "cfgScale": cfgScale, "width": 512, "height": 512, "seed": 7,
				"threads": 4, "sampler": sampler, "scheduler": scheduler,
			},
		})
		planned, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
			RecipeID:       "z-image",
			PortableConfig: portable, ExactBindings: bindings,
			Request: &runtimev1.ImageGenerateScenarioSpec{Prompt: prompt, N: testInt32(1), Size: "512x512", Seed: testInt64(7)},
		})
		if err != nil {
			t.Fatal(err)
		}
		return planned
	}
	baseline := plan(1, "euler", "discrete", "first prompt")
	if baseline.ProcessKey() != plan(1, "euler", "discrete", "different request prompt").ProcessKey() {
		t.Fatal("request-only prompt changed the resident process key")
	}
	for _, changed := range []*ImageInvocationPlan{
		plan(2, "euler", "discrete", "first prompt"),
		plan(1, "euler_a", "discrete", "first prompt"),
		plan(1, "euler", "karras", "first prompt"),
	} {
		if baseline.ProcessKey() == changed.ProcessKey() {
			t.Fatal("load-time instruction was omitted from the resident process key")
		}
	}
}

func TestStableDiffusionQwenEditRequiresTypedRecipeAndSource(t *testing.T) {
	root := t.TempDir()
	sourceBytes := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 10, G: 20, B: 30, A: 255})
	source := ImageResolvedInput{Role: ImageResolvedInputRoleSource, SourceIdentity: "artifact_qwen_edit_source", ImageBytes: append([]byte(nil), sourceBytes...), MIMEType: "image/png", Width: 64, Height: 64}
	mainPath := filepath.Join(root, "main.gguf")
	textPath := filepath.Join(root, "text.gguf")
	vaePath := filepath.Join(root, "vae.safetensors")
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", mainPath, 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", textPath, 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", vaePath, 'c'),
	}
	request := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "change the sky to sunset",
	}
	withoutFeature := stableDiffusionPortableForTest(t, map[string]any{
		"modelFamily": "qwen-image", "recipeId": "qwen-image-edit-2511",
	})
	_, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{RecipeID: StableDiffusionQwenImageEditRecipeID, PortableConfig: withoutFeature, ExactBindings: bindings, Request: request, Inputs: []ImageResolvedInput{source}})
	var invocationErr *InvocationError
	if !errors.As(err, &invocationErr) || invocationErr.Kind != InvocationFailureInvalidConfig {
		t.Fatalf("undeclared input.image error = %v", err)
	}
	plan, err := (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
		RecipeID:          StableDiffusionQwenImageEditRecipeID,
		PortableConfig:    withoutFeature,
		SupportedFeatures: []string{aicapabilities.FeatureInputImage},
		ExactBindings:     bindings,
		Request:           request,
		Inputs:            []ImageResolvedInput{source},
	})
	if err != nil {
		t.Fatalf("PlanImageInvocation: %v", err)
	}
	edit, ok := plan.RequestPlan().(StableDiffusionCPPInstructionEditRequestPlan)
	load, loadOK := plan.LoadPlan().(StableDiffusionCPPLoadPlan)
	plannedSource := edit.SourceImage()
	_, hasUncond := load.UncondDiffusion()
	files := plan.ModelFiles()
	if !ok || !loadOK || load.RecipeID() != "qwen-image-edit-2511" || len(files) != 3 ||
		files[0].AbsolutePath != mainPath || files[1].AbsolutePath != textPath || files[2].AbsolutePath != vaePath ||
		load.Main().AbsolutePath() != mainPath || load.TextEncoder().AbsolutePath() != textPath || load.VAE().AbsolutePath() != vaePath ||
		hasUncond ||
		!load.QwenImageZeroCondT() || load.FlowShift() != 3 || plannedSource.SourceIdentity != source.SourceIdentity ||
		!bytes.Equal(plannedSource.ImageBytes, source.ImageBytes) || edit.ImageCount() != 1 {
		t.Fatalf("typed Qwen edit plan is incomplete: plan=%#v load=%#v", plan, load)
	}
	source.ImageBytes[0] = 'X'
	plannedSource.ImageBytes[0] = 'Y'
	if got := edit.SourceImage().ImageBytes; !bytes.Equal(got, sourceBytes) {
		t.Fatalf("Qwen edit plan did not retain immutable source bytes: len=%d", len(got))
	}
	withUnexpected := append(append([]InvocationExactBinding(nil), bindings...),
		stableDiffusionInvocationBindingForTest("companion.unexpected", "unexpected", filepath.Join(root, "unexpected.gguf"), 'd'))
	_, err = (StableDiffusionImageDriver{}).PlanImageInvocation(ImageInvocationInput{
		RecipeID:          StableDiffusionQwenImageEditRecipeID,
		PortableConfig:    withoutFeature,
		SupportedFeatures: []string{aicapabilities.FeatureInputImage},
		ExactBindings:     withUnexpected,
		Request:           request,
		Inputs:            []ImageResolvedInput{{Role: ImageResolvedInputRoleSource, SourceIdentity: "artifact_qwen_edit_source", ImageBytes: append([]byte(nil), sourceBytes...), MIMEType: "image/png", Width: 64, Height: 64}},
	})
	if !errors.As(err, &invocationErr) || invocationErr.Kind != InvocationFailureInvalidBinding {
		t.Fatalf("Qwen edit unexpected binding error = %v", err)
	}
}

func TestStableDiffusionRecipesOwnImageInputSemantics(t *testing.T) {
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
	}
	portable := stableDiffusionPortableForTest(t, map[string]any{
		"modelFamily": "qwen-image", "recipeId": "qwen-image-edit-2511",
	})
	driver := StableDiffusionImageDriver{}

	sourcePNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 12, G: 34, B: 56, A: 255})
	maskPNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255})
	maskMismatchPNG := testStableDiffusionPNGBytes(t, 128, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255})

	// Legitimate negative cases: missing required source, raw unresolved mask/reference
	// identifiers bypassing L1 custody, or invalid edit parameters.
	for _, test := range []struct {
		name       string
		features   []string
		inputs     []ImageResolvedInput
		specInputs []*runtimev1.MediaInputItem
		strength   *float32
		wantKind   InvocationFailureKind
	}{
		{
			name:     "edit missing source",
			features: []string{aicapabilities.FeatureInputImage},
			wantKind: InvocationFailureUnsupported,
		},
		{
			name:       "edit rejects unresolved mask path",
			features:   []string{aicapabilities.FeatureInputImage},
			inputs:     []ImageResolvedInput{{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_source", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64}},
			specInputs: []*runtimev1.MediaInputItem{testImageMaskURL("mask.png")},
			wantKind:   InvocationFailureUnsupported,
		},
		{
			name:     "edit rejects unresolved mask artifact id",
			features: []string{aicapabilities.FeatureInputImage},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_source", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask", ImageBytes: maskPNG, MIMEType: "image/png", Width: 64, Height: 64},
			},
			specInputs: []*runtimev1.MediaInputItem{testImageMaskArtifact("artifact_mask")},
			wantKind:   InvocationFailureUnsupported,
		},
		{
			name:       "edit rejects unresolved reference artifact id",
			features:   []string{aicapabilities.FeatureInputImage},
			inputs:     []ImageResolvedInput{{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_source", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64}},
			specInputs: []*runtimev1.MediaInputItem{testImageArtifactRef("artifact_source")},
			wantKind:   InvocationFailureUnsupported,
		},
		{
			name:     "edit rejects out-of-range strength",
			features: []string{aicapabilities.FeatureInputImage},
			inputs:   []ImageResolvedInput{{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_source", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64}},
			strength: testFloat32(1.5),
			wantKind: InvocationFailureInvalidOption,
		},
		{
			name:     "edit rejects mask without input.mask feature",
			features: []string{aicapabilities.FeatureInputImage},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleInit, SourceIdentity: "artifact_init", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask", ImageBytes: maskPNG, MIMEType: "image/png", Width: 64, Height: 64},
			},
			wantKind: InvocationFailureUnsupported,
		},
		{
			name:     "edit rejects multiple masks",
			features: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleInit, SourceIdentity: "artifact_init", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask_1", ImageBytes: maskPNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask_2", ImageBytes: maskPNG, MIMEType: "image/png", Width: 64, Height: 64},
			},
			wantKind: InvocationFailureUnsupported,
		},
		{
			name:     "edit rejects reference plus mask without source init_image",
			features: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_ref", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask", ImageBytes: maskPNG, MIMEType: "image/png", Width: 64, Height: 64},
			},
			wantKind: InvocationFailureInvalidRequest,
		},
		{
			name:     "edit rejects mask pixel geometry mismatch against init",
			features: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleInit, SourceIdentity: "artifact_init", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask_bad_size", ImageBytes: maskMismatchPNG, MIMEType: "image/png", Width: 128, Height: 64},
			},
			wantKind: InvocationFailureInvalidRequest,
		},
		{
			name:     "edit rejects missing custody dimensions or MIME metadata",
			features: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleInit, SourceIdentity: "artifact_init", ImageBytes: sourcePNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask_unverified", ImageBytes: maskPNG},
			},
			wantKind: InvocationFailureInvalidRequest,
		},
		{
			name:     "edit rejects unsupported custody MIME",
			features: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleInit, SourceIdentity: "artifact_init", ImageBytes: sourcePNG, MIMEType: "image/gif", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask", ImageBytes: maskPNG, MIMEType: "image/png", Width: 64, Height: 64},
			},
			wantKind: InvocationFailureInvalidRequest,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := driver.PlanImageInvocation(ImageInvocationInput{
				RecipeID:          StableDiffusionQwenImageEditRecipeID,
				PortableConfig:    portable,
				SupportedFeatures: test.features,
				ExactBindings:     bindings,
				Request: &runtimev1.ImageGenerateScenarioSpec{
					Prompt:   "edit",
					Inputs:   test.specInputs,
					Strength: test.strength,
				},
				Inputs: test.inputs,
			})
			var invocationErr *InvocationError
			if !errors.As(err, &invocationErr) || invocationErr.Kind != test.wantKind {
				t.Fatalf("recipe input error = %v, want kind %s", err, test.wantKind)
			}
		})
	}

	// Category A evolution: ordered multi-reference (2-3+) + mask + init + strength
	// + negative_prompt + n>1 are admitted per descriptor capability without
	// hardcoded single-image/qwen-image-edit model bans.
	t.Run("ordered multi-reference with mask init strength negative_prompt and batch n>1", func(t *testing.T) {
		portraitPNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 200, G: 20, B: 20, A: 255})
		garmentPNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 20, G: 200, B: 20, A: 255})
		posePNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 20, G: 20, B: 200, A: 255})
		initPNG := testStableDiffusionPNGBytes(t, 96, 64, color.RGBA{R: 100, G: 100, B: 100, A: 255})
		inpaintMaskPNG := testStableDiffusionPNGBytes(t, 96, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255})
		inputs := []ImageResolvedInput{
			{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_portrait", ImageBytes: append([]byte(nil), portraitPNG...), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_garment", ImageBytes: append([]byte(nil), garmentPNG...), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleReference, SourceIdentity: "artifact_pose", ImageBytes: append([]byte(nil), posePNG...), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleInit, SourceIdentity: "artifact_init", ImageBytes: append([]byte(nil), initPNG...), MIMEType: "image/png", Width: 96, Height: 64},
			{Role: ImageResolvedInputRoleMask, SourceIdentity: "artifact_mask", ImageBytes: append([]byte(nil), inpaintMaskPNG...), MIMEType: "image/png", Width: 96, Height: 64},
		}
		plan, err := driver.PlanImageInvocation(ImageInvocationInput{
			RecipeID:          StableDiffusionQwenImageEditRecipeID,
			PortableConfig:    portable,
			SupportedFeatures: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			ExactBindings:     bindings,
			Request: &runtimev1.ImageGenerateScenarioSpec{
				Prompt:         "compose portrait wearing garment in pose",
				NegativePrompt: "blurry, watermark",
				Strength:       testFloat32(0.65),
				N:              testInt32(3),
				Seed:           testInt64(100),
			},
			Inputs: inputs,
		})
		if err != nil {
			t.Fatalf("multi-ref edit PlanImageInvocation failed: %v", err)
		}
		if err := plan.Validate(); err != nil {
			t.Fatalf("multi-ref edit plan.Validate() failed: %v", err)
		}
		edit, ok := plan.RequestPlan().(StableDiffusionCPPInstructionEditRequestPlan)
		if !ok {
			t.Fatalf("request plan type = %T, want StableDiffusionCPPInstructionEditRequestPlan", plan.RequestPlan())
		}
		refs := edit.ReferenceImages()
		if len(refs) != 3 {
			t.Fatalf("len(ReferenceImages) = %d, want 3", len(refs))
		}
		wantOrder := []struct {
			id   string
			body []byte
		}{
			{"artifact_portrait", portraitPNG},
			{"artifact_garment", garmentPNG},
			{"artifact_pose", posePNG},
		}
		for i, want := range wantOrder {
			if refs[i].SourceIdentity != want.id || !bytes.Equal(refs[i].ImageBytes, want.body) || refs[i].Width != 64 || refs[i].Height != 64 {
				t.Fatalf("ref[%d] = (%q, %dx%d), want (%q, 64x64)", i, refs[i].SourceIdentity, refs[i].Width, refs[i].Height, want.id)
			}
		}
		initImg, hasInit := edit.InitImage()
		if !hasInit || initImg.SourceIdentity != "artifact_init" || !bytes.Equal(initImg.ImageBytes, initPNG) || initImg.Width != 96 || initImg.Height != 64 {
			t.Fatalf("InitImage = (%+v, %t)", initImg, hasInit)
		}
		maskImg, hasMask := edit.MaskImage()
		if !hasMask || maskImg.SourceIdentity != "artifact_mask" || !bytes.Equal(maskImg.ImageBytes, inpaintMaskPNG) || maskImg.Width != 96 || maskImg.Height != 64 {
			t.Fatalf("MaskImage = (%+v, %t)", maskImg, hasMask)
		}
		strength, hasStrength := edit.Strength()
		if !hasStrength || math.Abs(strength-0.65) > 1e-6 {
			t.Fatalf("Strength = (%v, %t), want (0.65, true)", strength, hasStrength)
		}
		if edit.NegativePrompt() != "blurry, watermark" || edit.ImageCount() != 3 {
			t.Fatalf("negative=%q count=%d", edit.NegativePrompt(), edit.ImageCount())
		}
		// Mutating original input slices must not mutate captured plan bytes.
		inputs[0].ImageBytes[0] = 'X'
		refs[1].ImageBytes[0] = 'Y'
		if !bytes.Equal(edit.ReferenceImages()[0].ImageBytes, portraitPNG) || !bytes.Equal(edit.ReferenceImages()[1].ImageBytes, garmentPNG) {
			t.Fatal("mutating caller input leaked into captured multi-ref plan")
		}
	})

	t.Run("flux3-klein supports multi-ref mask strength and n>1", func(t *testing.T) {
		refAPNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 1, G: 2, B: 3, A: 255})
		refBPNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 4, G: 5, B: 6, A: 255})
		fluxMaskPNG := testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255})
		plan, err := driver.PlanImageInvocation(ImageInvocationInput{
			RecipeID:          StableDiffusionFlux3KleinRecipeID,
			SupportedFeatures: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			ExactBindings:     bindings,
			Request: &runtimev1.ImageGenerateScenarioSpec{
				Prompt:   "merge two scenes",
				Strength: testFloat32(0.5),
				N:        testInt32(2),
			},
			Inputs: []ImageResolvedInput{
				{Role: ImageResolvedInputRoleReference, SourceIdentity: "ref-a", ImageBytes: refAPNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleReference, SourceIdentity: "ref-b", ImageBytes: refBPNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleInit, SourceIdentity: "init-flux", ImageBytes: refAPNG, MIMEType: "image/png", Width: 64, Height: 64},
				{Role: ImageResolvedInputRoleMask, SourceIdentity: "mask-1", ImageBytes: fluxMaskPNG, MIMEType: "image/png", Width: 64, Height: 64},
			},
		})
		if err != nil {
			t.Fatalf("flux3-klein multi-ref plan failed: %v", err)
		}
		if err := plan.Validate(); err != nil {
			t.Fatalf("flux3-klein multi-ref plan validate failed: %v", err)
		}
		if got := len(plan.RequestPlan().ReferenceImages()); got != 2 || plan.ImageCount() != 2 {
			t.Fatalf("flux3-klein refs=%d count=%d, want 2/2", got, plan.ImageCount())
		}
	})
}

func TestStableDiffusionCapabilityProfileProjector(t *testing.T) {
	var projector CapabilityProfileProjector = StableDiffusionImageDriver{}
	verifiedMain := ProfileBindingFacts{
		RequirementID:     StableDiffusionMainRequirementID,
		ModelAssetID:      "asset-main",
		VerifiedContentID: "sha256:" + strings.Repeat("a", 64),
		EntrySHA256:       strings.Repeat("a", 64),
	}

	// 1. Qwen edit with verified main binding -> VERIFIED + REFERENCE(min=1,unbounded)/SOURCE/MASK + sdcpp.diffusion.
	editProfile, editState, editReason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           StableDiffusionQwenImageEditRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
		PlatformTuple:      "windows/amd64",
		Bindings:           []ProfileBindingFacts{verifiedMain},
	})
	if editReason != success || editState != VerificationStateVerified || editProfile == nil {
		t.Fatalf("qwen-edit profile = (%+v, %q, %v)", editProfile, editState, editReason)
	}
	if err := editProfile.Validate(); err != nil {
		t.Fatalf("qwen-edit profile.Validate(): %v", err)
	}
	if editProfile.WireDialect != StableDiffusionWireDialect || editProfile.ContextWindowTokens != nil {
		t.Fatalf("dialect=%q ctx=%v", editProfile.WireDialect, editProfile.ContextWindowTokens)
	}
	if editProfile.Image == nil || editProfile.Image.MaxN == nil || *editProfile.Image.MaxN != 4 ||
		!editProfile.Image.SupportsNegativePrompt || !editProfile.Image.SupportsStrength || !editProfile.Image.SupportsSeed {
		t.Fatalf("qwen-edit image detail = %+v", editProfile.Image)
	}
	rolesByKey := map[MediaInputRole]MediaRoleCapabilitySpec{}
	for _, r := range editProfile.InputRoles {
		rolesByKey[r.Role] = r
		if r.CarrierMode != MediaCarrierModeArtifactOnly {
			t.Fatalf("local image role %s carrier = %q, want artifact_only", r.Role, r.CarrierMode)
		}
	}
	if refRole, ok := rolesByKey[MediaInputRoleReference]; !ok || refRole.MinItems != 0 || refRole.MaxItems != nil {
		t.Fatalf("qwen-edit REFERENCE role = %+v (ok=%t)", refRole, ok)
	}
	if maskRole, ok := rolesByKey[MediaInputRoleMask]; !ok || maskRole.MaxItems == nil || *maskRole.MaxItems != 1 {
		t.Fatalf("qwen-edit MASK role = %+v (ok=%t)", maskRole, ok)
	}
	if _, hasControl := rolesByKey[MediaInputRoleControl]; hasControl {
		t.Fatalf("qwen-edit unexpectedly projected CONTROL role")
	}

	// 2. Same recipe without verified main binding -> UNVERIFIED (2-state VerificationState).
	_, unverifiedState, unverifiedReason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           StableDiffusionQwenImageEditRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage},
	})
	if unverifiedReason != success || unverifiedState != VerificationStateUnverified {
		t.Fatalf("unverified projection = (%q, %v), want (unverified, unspecified)", unverifiedState, unverifiedReason)
	}

	// 3. SDXL without ControlNet omits CONTROL; with ControlNet projects CONTROL + 8 control types.
	sdxlNoCN, _, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           StableDiffusionSDXLRecipeID,
		Bindings:           []ProfileBindingFacts{verifiedMain},
	})
	if reason != success || sdxlNoCN == nil || len(sdxlNoCN.Image.SupportedControlTypes) != 0 {
		t.Fatalf("sdxl without ControlNet = (%+v, %v)", sdxlNoCN, reason)
	}
	for _, r := range sdxlNoCN.InputRoles {
		if r.Role == MediaInputRoleControl || r.Role == MediaInputRoleReference {
			t.Fatalf("sdxl without ControlNet projected unexpected role %s", r.Role)
		}
	}
	sdxlWithCN, sdxlState, reason := projector.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           StableDiffusionSDXLRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage},
		Bindings: []ProfileBindingFacts{
			verifiedMain,
			{RequirementID: StableDiffusionControlNetRequirementID, ModelAssetID: "asset-cn"},
		},
	})
	if reason != success || sdxlState != VerificationStateVerified || len(sdxlWithCN.Image.SupportedControlTypes) != 8 {
		t.Fatalf("sdxl with ControlNet = (%+v, %q, %v)", sdxlWithCN, sdxlState, reason)
	}
	sawControl := false
	for _, r := range sdxlWithCN.InputRoles {
		if r.Role == MediaInputRoleControl && r.MaxItems != nil && *r.MaxItems == 1 {
			sawControl = true
		}
	}
	if !sawControl {
		t.Fatalf("sdxl with ControlNet missing CONTROL role: %+v", sdxlWithCN.InputRoles)
	}

	// 4. Rejects wrong contract, unknown recipe, and unsupported host tuple.
	if _, _, r := projector.ProjectCapabilityProfile(ProfileContext{CapabilityContract: "text.generate", RecipeID: StableDiffusionSDXLRecipeID}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED {
		t.Fatalf("wrong contract reason = %v", r)
	}
	if _, _, r := projector.ProjectCapabilityProfile(ProfileContext{CapabilityContract: StableDiffusionCapabilityContract, RecipeID: "nonexistent"}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("unknown recipe reason = %v", r)
	}
	if _, _, r := projector.ProjectCapabilityProfile(ProfileContext{CapabilityContract: StableDiffusionCapabilityContract, RecipeID: StableDiffusionFlux3KleinRecipeID, PlatformTuple: "darwin/arm64"}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("unsupported host reason = %v", r)
	}
}

func TestStableDiffusionGenerateRecipeRejectsInputImageAfterExactBinding(t *testing.T) {
	root := t.TempDir()
	bindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "main.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "text", filepath.Join(root, "text.gguf"), 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
	}
	portable := stableDiffusionPortableForTest(t, map[string]any{"modelFamily": "qwen-image", "recipeId": "qwen-image"})
	driver := StableDiffusionImageDriver{}
	if _, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       StableDiffusionQwenImageRecipeID,
		PortableConfig: portable, ExactBindings: bindings,
		Request: &runtimev1.ImageGenerateScenarioSpec{Prompt: "generate"},
	}); err != nil {
		t.Fatalf("exact generate bindings were not valid: %v", err)
	}
	_, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:       StableDiffusionQwenImageRecipeID,
		PortableConfig: portable, ExactBindings: bindings,
		Request: &runtimev1.ImageGenerateScenarioSpec{Prompt: "generate"},
		Inputs:  []ImageResolvedInput{{Role: ImageResolvedInputRoleSource, SourceIdentity: "artifact_source", ImageBytes: []byte("source")}},
	})
	var invocationErr *InvocationError
	if !errors.As(err, &invocationErr) || invocationErr.Kind != InvocationFailureUnsupported ||
		!strings.Contains(err.Error(), "input.image") || strings.Contains(strings.ToLower(err.Error()), "binding") {
		t.Fatalf("generate input.image must fail at request semantics after exact binding: %v", err)
	}
}

func stableDiffusionPortableForTest(t *testing.T, fields map[string]any) *structpb.Struct {
	t.Helper()
	owned := make(map[string]any, len(fields))
	for key, value := range fields {
		if key == "modelFamily" || key == "recipeId" {
			continue
		}
		owned[key] = value
	}
	portable, err := structpb.NewStruct(owned)
	if err != nil {
		t.Fatalf("NewStruct: %v", err)
	}
	return portable
}

func stableDiffusionInvocationBindingForTest(requirementID, modelAssetID, absolutePath string, marker byte) InvocationExactBinding {
	digest := strings.Repeat(string(marker), 64)
	return InvocationExactBinding{
		RequirementID: requirementID, ModelAssetID: modelAssetID, AbsolutePath: absolutePath,
		VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
	}
}
