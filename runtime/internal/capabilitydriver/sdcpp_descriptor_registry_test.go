package capabilitydriver

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestSDCppDescriptorsEmbeddedYAMLAndRegistryTopology(t *testing.T) {
	images := SDCppImageDescriptors()
	videos := SDCppVideoDescriptors()
	upscales := SDCppUpscaleDescriptors()
	if len(images) != 11 {
		t.Fatalf("embedded image descriptors = %d, want 11 (9 curated + 2 generic)", len(images))
	}
	if len(videos) != 3 {
		t.Fatalf("embedded video descriptors = %d, want 3", len(videos))
	}
	if len(upscales) != 8 {
		t.Fatalf("embedded upscale descriptors = %d, want 8", len(upscales))
	}

	wantImageIDs := []string{
		StableDiffusionSDXLRecipeID,
		StableDiffusionFluxSchnellRecipeID,
		StableDiffusionFlux3KleinRecipeID,
		"z-image",
		"ideogram4",
		StableDiffusionQwenImageRecipeID,
		StableDiffusionQwenImage21RecipeID,
		StableDiffusionQwenImageEditRecipeID,
		StableDiffusionMiniMaxH3ImageRecipeID,
		StableDiffusionGenericCheckpointRecipeID,
		StableDiffusionGenericSplitRecipeID,
	}
	for _, id := range wantImageIDs {
		desc, ok := LookupSDCppImageDescriptor(id)
		if !ok {
			t.Fatalf("missing embedded image descriptor %q", id)
		}
		isGeneric := id == StableDiffusionGenericCheckpointRecipeID || id == StableDiffusionGenericSplitRecipeID
		if desc.Verified == isGeneric {
			t.Fatalf("image descriptor %q verified=%v, want %v", id, desc.Verified, !isGeneric)
		}
	}
	for _, id := range []string{StableDiffusionVideoRecipeID, HyperFlowH3VideoRecipeID, Wan22VideoRecipeID} {
		if _, ok := LookupSDCppVideoDescriptor(id); !ok {
			t.Fatalf("missing embedded video descriptor %q", id)
		}
	}
	for _, id := range []string{
		"relayvsr-2x.image.upscale", "relayvsr-2x.video.upscale",
		"relayvsr-4x.image.upscale", "relayvsr-4x.video.upscale",
		"seedvr2-3b.image.upscale", "seedvr2-3b.video.upscale",
		"seedvr2-7b-sharp.image.upscale", "seedvr2-7b-sharp.video.upscale",
	} {
		if _, ok := LookupSDCppUpscaleDescriptor(id); !ok {
			t.Fatalf("missing embedded upscale descriptor %q", id)
		}
	}

	// Build an isolated sd.cpp Registry and verify ValidateTopology succeeds across all 22 recipes.
	sdcppRegistry, err := NewRegistry(map[RegistrationKey]Driver{
		{CapabilityContract: StableDiffusionCapabilityContract, Identity: Identity{ImplementationID: StableDiffusionImplementationID, DriverID: StableDiffusionDriverID, DriverDialect: StableDiffusionDriverDialect}}:                     StableDiffusionImageDriver{},
		{CapabilityContract: StableDiffusionVideoCapabilityContract, Identity: Identity{ImplementationID: StableDiffusionVideoImplementationID, DriverID: StableDiffusionVideoDriverID, DriverDialect: StableDiffusionVideoDriverDialect}}: StableDiffusionVideoDriver{},
		{CapabilityContract: StableDiffusionVideoCapabilityContract, Identity: Identity{ImplementationID: StableDiffusionVideoImplementationID, DriverID: StableDiffusionVideoDriverID, DriverDialect: HyperFlowH3VideoDialect}}:           StableDiffusionVideoDriver{hyperFlow: true},
		{CapabilityContract: StableDiffusionVideoCapabilityContract, Identity: Identity{ImplementationID: Wan22VideoImplementationID, DriverID: StableDiffusionVideoDriverID, DriverDialect: Wan22VideoDialect}}:                           Wan22VideoDriver{},
		{CapabilityContract: ImageUpscaleContract, Identity: Identity{ImplementationID: UpscaleImplementationID, DriverID: UpscaleDriverID, DriverDialect: UpscaleDriverDialect}}:                                                          UpscaleDriver{},
		{CapabilityContract: VideoUpscaleContract, Identity: Identity{ImplementationID: UpscaleImplementationID, DriverID: UpscaleDriverID, DriverDialect: UpscaleDriverDialect}}:                                                          UpscaleDriver{Video: true},
	})
	if err != nil {
		t.Fatalf("NewRegistry(sdcpp): %v", err)
	}
	if len(sdcppRegistry.Recipes()) != 22 {
		t.Fatalf("sdcpp Registry.Recipes() = %d, want 22", len(sdcppRegistry.Recipes()))
	}
	if err := sdcppRegistry.ValidateTopology(); err != nil {
		t.Fatalf("sdcpp Registry.ValidateTopology(): %v", err)
	}

	// Verify NewProductionRegistry also resolves every sd.cpp recipe with exact revision/labels.
	prod := NewProductionRegistry()
	for _, expected := range sdcppRegistry.Recipes() {
		got, drv, ok := prod.ResolveRecipe(expected.RecipeID)
		if !ok || drv == nil {
			t.Fatalf("NewProductionRegistry.ResolveRecipe(%q) failed", expected.RecipeID)
		}
		if got.RecipeRevision != "1" || got.CapabilityContract != expected.CapabilityContract || got.Identity != expected.Identity {
			t.Fatalf("recipe %q metadata mismatch: got=%+v want=%+v", expected.RecipeID, got, expected)
		}
	}

	// Spot-check exact catalog display labels for curated slots.
	for recipeID, wantLabels := range map[string]map[string]string{
		StableDiffusionSDXLRecipeID: {
			StableDiffusionMainRequirementID:       "SDXL Base checkpoint",
			StableDiffusionControlNetRequirementID: "ControlNet Union ProMax",
		},
		StableDiffusionFlux3KleinRecipeID: {
			StableDiffusionMainRequirementID:        "Distilled diffusion model",
			StableDiffusionTextEncoderRequirementID: "Qwen3-VL 4B text encoder",
			StableDiffusionVAERequirementID:         "FLUX2 VAE",
		},
		StableDiffusionQwenImageEditRecipeID: {
			StableDiffusionMainRequirementID:        "Edit diffusion model",
			StableDiffusionTextEncoderRequirementID: "Text encoder",
			StableDiffusionVAERequirementID:         "VAE",
		},
		StableDiffusionMiniMaxH3ImageRecipeID: {
			StableDiffusionMainRequirementID:        "Diffusion model",
			StableDiffusionTextEncoderRequirementID: "MiniMax-H3 Qwen3-VL text encoder",
			StableDiffusionVAERequirementID:         "MiniMax-H3-Image VAE",
		},
		HyperFlowH3VideoRecipeID: {
			StableDiffusionVideoFL2VARequirementID:  "HyperFlow H3 Flash FL2VA transformer",
			StableDiffusionVideoRef2VARequirementID: "HyperFlow H3 Flash Ref2VA transformer",
		},
		Wan22VideoRecipeID: {
			wan22MainSlot:                        "Wan2.2 TI2V 5B transformer",
			wan22EncoderSlot:                     "UMT5 XXL text encoder",
			StableDiffusionVideoVAERequirementID: "Wan2.2 48-channel video VAE",
		},
		"relayvsr-2x.image.upscale": {
			UpscaleTransformerSlot: "Super-resolution model",
			UpscaleVAESlot:         "Super-resolution VAE",
		},
	} {
		desc, _, ok := prod.ResolveRecipe(recipeID)
		if !ok {
			t.Fatalf("ResolveRecipe(%q) missing", recipeID)
		}
		for slotID, wantLabel := range wantLabels {
			if got := desc.SlotDisplayLabels[slotID]; got != wantLabel {
				t.Fatalf("recipe %q slot %q display_label = %q, want %q", recipeID, slotID, got, wantLabel)
			}
		}
	}
}

func TestSDCppDescriptorsYAMLValidationRejectsMalformedInput(t *testing.T) {
	for name, raw := range map[string]string{
		"empty":          "",
		"bad_schema":     "schema_version: 2\nimage_recipes: []\nvideo_recipes: []\nupscale_recipes: []\n",
		"unknown_field":  "schema_version: 1\nunexpected_key: true\n",
		"missing_groups": "schema_version: 1\nimage_recipes: []\n",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := parseSDCppDescriptorsYAML([]byte(raw)); err == nil {
				t.Fatalf("malformed YAML %q was unexpectedly accepted", name)
			}
		})
	}
}

func TestSDCppGenericCheckpointProbeBindPlanAndUnverifiedProfile(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	recipe := StableDiffusionGenericCheckpointRecipeID

	if fam, ok := StableDiffusionImageRecipeModelFamily(recipe); !ok || fam == "" {
		t.Fatalf("StableDiffusionImageRecipeModelFamily(%q) = (%q, %v)", recipe, fam, ok)
	}

	// Standalone single-slot projection without ControlNet feature.
	standaloneReqs, reason := driver.ProjectRecipe(recipe, nil, nil)
	if reason != success || len(standaloneReqs) != 1 || standaloneReqs[0].GetRequirementId() != StableDiffusionMainRequirementID {
		t.Fatalf("standalone generic checkpoint requirements = (%+v, %v)", standaloneReqs, reason)
	}
	if !validStableDiffusionRequirementSequence(standaloneReqs) {
		t.Fatal("standalone generic checkpoint sequence rejected")
	}

	// With input.image + input.mask, optional ControlNet companion is projected.
	fullFeatures, reason := driver.ImplementationSupportedFeatures(recipe)
	if reason != success || !slices.Equal(fullFeatures, []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}) {
		t.Fatalf("generic checkpoint features = (%v, %v)", fullFeatures, reason)
	}
	withCNReqs, reason := driver.ProjectRecipe(recipe, nil, fullFeatures)
	if reason != success || len(withCNReqs) != 2 ||
		withCNReqs[1].GetRequirementId() != StableDiffusionControlNetRequirementID ||
		withCNReqs[1].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL {
		t.Fatalf("generic checkpoint with ControlNet requirements = (%+v, %v)", withCNReqs, reason)
	}

	// Probe and bind an arbitrary community safetensors checkpoint (non-SDXL shapes!).
	communityST := fluxSafetensorsForTest(t, map[string][]int64{
		"community.unet.conv_in.weight": {320, 4, 3, 3},
		"community.vae.conv_out.weight": {3, 128, 3, 3},
	})
	stProbe, err := driver.ProbeModelAsset(ModelAssetFormatProbeInput{
		RecipeID: recipe, RequirementID: StableDiffusionMainRequirementID, RelativePath: "community-v1.safetensors", Entry: true,
	}, bytes.NewReader(communityST), int64(len(communityST)))
	if err != nil {
		t.Fatalf("ProbeModelAsset(generic checkpoint safetensors): %v", err)
	}
	digestA := strings.Repeat("a", 64)
	mainBinding := &ModelAssetExactBinding{
		RequirementId: StableDiffusionMainRequirementID, ModelAssetId: "community-ckpt",
		VerifiedContentId: "sha256:" + digestA, EntrySha256: digestA,
	}
	stProj, reason := driver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: recipe, Requirement: standaloneReqs[0], Binding: mainBinding,
		Entry: ModelAssetFileFact{RelativePath: "community-v1.safetensors", SizeBytes: int64(len(communityST)), FormatProbe: stProbe},
	})
	if reason != success || stProj.Descriptor.Family != recipe {
		t.Fatalf("ProjectModelAssetBinding(safetensors) = (%+v, %v)", stProj, reason)
	}
	if combReason := driver.ValidateCombination(withCNReqs, []*ModelAssetExactBinding{mainBinding}, []ModelAssetDescriptor{stProj.Descriptor}); combReason != success {
		t.Fatalf("ValidateCombination(standalone bound against optional ControlNet) = %v", combReason)
	}

	// Probe and bind an arbitrary community GGUF checkpoint (even without general.architecture).
	communityGGUF := fluxGGUFForTest("", nil, map[string][]uint64{"community.block.0.weight": {128, 128}})
	ggufProbe, err := driver.ProbeModelAsset(ModelAssetFormatProbeInput{
		RecipeID: recipe, RequirementID: StableDiffusionMainRequirementID, RelativePath: "community-q4.gguf", Entry: true,
	}, bytes.NewReader(communityGGUF), int64(len(communityGGUF)))
	if err != nil {
		t.Fatalf("ProbeModelAsset(generic checkpoint gguf): %v", err)
	}
	if _, reason := driver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: recipe, Requirement: standaloneReqs[0], Binding: mainBinding,
		Entry: ModelAssetFileFact{RelativePath: "community-q4.gguf", SizeBytes: int64(len(communityGGUF)), FormatProbe: ggufProbe},
	}); reason != success {
		t.Fatalf("ProjectModelAssetBinding(gguf) = %v", reason)
	}

	// Reject malformed safetensors ({}) and unsupported extension (.bin).
	emptyST := safetensorsProbeForTest([]byte(`{}`))
	if _, reason := driver.ProjectModelAssetBinding(ModelAssetBindingInput{
		RecipeID: recipe, Requirement: standaloneReqs[0], Binding: mainBinding,
		Entry: ModelAssetFileFact{RelativePath: "empty.safetensors", SizeBytes: int64(len(emptyST)), FormatProbe: emptyST},
	}); reason == success {
		t.Fatal("empty safetensors admitted by generic checkpoint")
	}
	if _, err := driver.ProbeModelAsset(ModelAssetFormatProbeInput{
		RecipeID: recipe, RequirementID: StableDiffusionMainRequirementID, RelativePath: "model.bin", Entry: true,
	}, bytes.NewReader(communityST), int64(len(communityST))); err == nil {
		t.Fatal(".bin extension admitted by generic checkpoint")
	}

	// CapabilityProfile must ALWAYS be UNVERIFIED even with verified SHA-256 bindings.
	verifiedMain := ProfileBindingFacts{
		RequirementID: StableDiffusionMainRequirementID, ModelAssetID: "community-ckpt",
		VerifiedContentID: "sha256:" + digestA, EntrySHA256: digestA,
	}
	profile, state, reason := driver.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           recipe,
		ConfiguredFeatures: fullFeatures,
		PlatformTuple:      "darwin/arm64",
		Bindings:           []ProfileBindingFacts{verifiedMain},
	})
	if reason != success || state != VerificationStateUnverified || profile == nil {
		t.Fatalf("generic checkpoint profile = (%+v, %q, %v), want UNVERIFIED", profile, state, reason)
	}
	if err := profile.Validate(); err != nil {
		t.Fatalf("generic checkpoint profile.Validate(): %v", err)
	}
	if profile.WireDialect != StableDiffusionWireDialect {
		t.Fatalf("wire_dialect=%q", profile.WireDialect)
	}
	if profile.Image == nil || !profile.Image.SupportsNegativePrompt || !profile.Image.SupportsStrength || len(profile.Image.SupportedControlTypes) != 8 {
		t.Fatalf("generic checkpoint image detail = %+v", profile.Image)
	}
	roleSet := map[MediaInputRole]bool{}
	for _, r := range profile.InputRoles {
		roleSet[r.Role] = true
	}
	if !roleSet[MediaInputRoleSource] || !roleSet[MediaInputRoleMask] || !roleSet[MediaInputRoleControl] || roleSet[MediaInputRoleReference] {
		t.Fatalf("generic checkpoint input roles = %+v", profile.InputRoles)
	}

	// PlanImageInvocation supports init+mask+strength without ControlNet, and ControlNet when bound.
	root := t.TempDir()
	exactMain := stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "community-ckpt", filepath.Join(root, "ckpt.safetensors"), 'a')
	exactCN := stableDiffusionInvocationBindingForTest(StableDiffusionControlNetRequirementID, "community-cn", filepath.Join(root, "cn.safetensors"), 'b')
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, image.NewRGBA(image.Rect(0, 0, 512, 512))); err != nil {
		t.Fatal(err)
	}
	inpaintPlan, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:          recipe,
		SupportedFeatures: fullFeatures,
		ExactBindings:     []InvocationExactBinding{exactMain},
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "a painted mountain", NegativePrompt: "blurry", Size: "512x512", N: proto.Int32(2), Strength: proto.Float32(0.65),
		},
		Inputs: []ImageResolvedInput{
			{Role: ImageResolvedInputRoleInit, SourceIdentity: "init-1", ImageBytes: pngBuf.Bytes(), MIMEType: "image/png", Width: 512, Height: 512},
			{Role: ImageResolvedInputRoleMask, SourceIdentity: "mask-1", ImageBytes: pngBuf.Bytes(), MIMEType: "image/png", Width: 512, Height: 512},
		},
	})
	if err != nil || inpaintPlan.Validate() != nil {
		t.Fatalf("generic checkpoint inpaint plan = (%v, validate=%v)", err, inpaintPlan.Validate())
	}
	// Control image without ControlNet binding must fail closed.
	if _, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:          recipe,
		SupportedFeatures: fullFeatures,
		ExactBindings:     []InvocationExactBinding{exactMain},
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "canny test", Size: "512x512",
			Inputs: []*runtimev1.MediaInputItem{testImageControlArtifact("ctrl-1", runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_CANNY)},
		},
		Inputs: []ImageResolvedInput{{Role: ImageResolvedInputRoleControl, SourceIdentity: "ctrl-1", ImageBytes: pngBuf.Bytes(), MIMEType: "image/png", Width: 512, Height: 512}},
	}); err == nil {
		t.Fatal("generic checkpoint admitted control_image without companion.controlnet binding")
	}
	// Control image WITH ControlNet binding succeeds.
	ctrlPlan, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:          recipe,
		SupportedFeatures: fullFeatures,
		ExactBindings:     []InvocationExactBinding{exactMain, exactCN},
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "canny test", Size: "512x512",
			Inputs: []*runtimev1.MediaInputItem{testImageControlArtifact("ctrl-1", runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_CANNY)},
		},
		Inputs: []ImageResolvedInput{{Role: ImageResolvedInputRoleControl, SourceIdentity: "ctrl-1", ImageBytes: pngBuf.Bytes(), MIMEType: "image/png", Width: 512, Height: 512}},
	})
	if err != nil || ctrlPlan.Validate() != nil {
		t.Fatalf("generic checkpoint control plan = (%v, validate=%v)", err, ctrlPlan.Validate())
	}
}

func TestSDCppGenericSplitProbeBindPlanAndUnverifiedProfile(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	recipe := StableDiffusionGenericSplitRecipeID

	features, reason := driver.ImplementationSupportedFeatures(recipe)
	if reason != success || !slices.Equal(features, []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}) {
		t.Fatalf("generic split features = (%v, %v)", features, reason)
	}
	reqs, reason := driver.ProjectRecipe(recipe, nil, features)
	if reason != success || len(reqs) != 3 ||
		reqs[0].GetRequirementId() != StableDiffusionMainRequirementID ||
		reqs[1].GetRequirementId() != StableDiffusionTextEncoderRequirementID ||
		reqs[2].GetRequirementId() != StableDiffusionVAERequirementID {
		t.Fatalf("generic split requirements = (%+v, %v)", reqs, reason)
	}
	if !validStableDiffusionRequirementSequence(reqs) {
		t.Fatal("generic split requirement sequence rejected")
	}
	if driver.ModelAssetFormatProbeBytes(ModelAssetFormatProbeInput{RecipeID: recipe, RequirementID: StableDiffusionTextEncoderRequirementID, Entry: true}) != 8<<20 {
		t.Fatal("generic split text encoder probe budget should be 8 MiB")
	}

	// Probe + bind community GGUF main, GGUF text encoder, safetensors VAE.
	mainRaw := fluxGGUFForTest("", nil, map[string][]uint64{"dit.block.0.weight": {64, 64}})
	encRaw := fluxGGUFForTest("qwen3", nil, map[string][]uint64{"token_embd.weight": {128, 1024}})
	vaeRaw := fluxSafetensorsForTest(t, map[string][]int64{"decoder.conv_out.weight": {3, 64, 3, 3}})
	var (
		bindings []*ModelAssetExactBinding
		assets   []ModelAssetDescriptor
	)
	for i, slot := range []struct {
		path string
		raw  []byte
	}{
		{"dit.gguf", mainRaw},
		{"encoder.gguf", encRaw},
		{"vae.safetensors", vaeRaw},
	} {
		probe, err := driver.ProbeModelAsset(ModelAssetFormatProbeInput{
			RecipeID: recipe, RequirementID: reqs[i].GetRequirementId(), RelativePath: slot.path, Entry: true,
		}, bytes.NewReader(slot.raw), int64(len(slot.raw)))
		if err != nil {
			t.Fatalf("ProbeModelAsset(%s): %v", slot.path, err)
		}
		digest := strings.Repeat(string(rune('a'+i)), 64)
		binding := &ModelAssetExactBinding{
			RequirementId: reqs[i].GetRequirementId(), ModelAssetId: "asset-" + reqs[i].GetRequirementId(),
			VerifiedContentId: "sha256:" + digest, EntrySha256: digest,
		}
		proj, why := driver.ProjectModelAssetBinding(ModelAssetBindingInput{
			RecipeID: recipe, Requirement: reqs[i], Binding: binding,
			Entry: ModelAssetFileFact{RelativePath: slot.path, SizeBytes: int64(len(slot.raw)), FormatProbe: probe},
		})
		if why != success {
			t.Fatalf("ProjectModelAssetBinding(%s) = %v", slot.path, why)
		}
		bindings = append(bindings, binding)
		assets = append(assets, proj.Descriptor)
	}
	if combReason := driver.ValidateCombination(reqs, bindings, assets); combReason != success {
		t.Fatalf("ValidateCombination(generic split) = %v", combReason)
	}

	// CapabilityProfile must ALWAYS be UNVERIFIED with REFERENCE/SOURCE/MASK.
	profile, state, reason := driver.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionCapabilityContract,
		RecipeID:           recipe,
		ConfiguredFeatures: features,
		PlatformTuple:      "windows/amd64",
		Bindings: []ProfileBindingFacts{
			{RequirementID: StableDiffusionMainRequirementID, ModelAssetID: "asset-main", VerifiedContentID: "sha256:" + strings.Repeat("a", 64), EntrySHA256: strings.Repeat("a", 64)},
		},
	})
	if reason != success || state != VerificationStateUnverified || profile == nil {
		t.Fatalf("generic split profile = (%+v, %q, %v), want UNVERIFIED", profile, state, reason)
	}
	if err := profile.Validate(); err != nil {
		t.Fatalf("generic split profile.Validate(): %v", err)
	}
	if profile.WireDialect != StableDiffusionWireDialect {
		t.Fatalf("wire_dialect=%q", profile.WireDialect)
	}
	roles := map[MediaInputRole]MediaRoleCapabilitySpec{}
	for _, r := range profile.InputRoles {
		roles[r.Role] = r
	}
	if ref, ok := roles[MediaInputRoleReference]; !ok || ref.MinItems != 0 || ref.MaxItems != nil {
		t.Fatalf("generic split REFERENCE role = %+v (ok=%v)", ref, ok)
	}
	if !roles[MediaInputRoleSource].Role.IsValid() || !roles[MediaInputRoleMask].Role.IsValid() || roles[MediaInputRoleControl].Role.IsValid() {
		t.Fatalf("generic split roles = %+v", profile.InputRoles)
	}

	// Multi-reference + mask + strength + negative_prompt invocation plan validates cleanly.
	root := t.TempDir()
	exactBindings := []InvocationExactBinding{
		stableDiffusionInvocationBindingForTest(StableDiffusionMainRequirementID, "main", filepath.Join(root, "dit.gguf"), 'a'),
		stableDiffusionInvocationBindingForTest(StableDiffusionTextEncoderRequirementID, "enc", filepath.Join(root, "encoder.gguf"), 'b'),
		stableDiffusionInvocationBindingForTest(StableDiffusionVAERequirementID, "vae", filepath.Join(root, "vae.safetensors"), 'c'),
	}
	plan, err := driver.PlanImageInvocation(ImageInvocationInput{
		RecipeID:          recipe,
		SupportedFeatures: features,
		ExactBindings:     exactBindings,
		Request: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "combine portrait, outfit, and pose", NegativePrompt: "deformed", Size: "512x512", N: proto.Int32(2), Strength: proto.Float32(0.75),
		},
		Inputs: []ImageResolvedInput{
			{Role: ImageResolvedInputRoleReference, SourceIdentity: "portrait", ImageBytes: testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 10, G: 10, B: 10, A: 255}), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleReference, SourceIdentity: "outfit", ImageBytes: testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 20, G: 20, B: 20, A: 255}), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleReference, SourceIdentity: "pose", ImageBytes: testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 30, G: 30, B: 30, A: 255}), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleInit, SourceIdentity: "init", ImageBytes: testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 40, G: 40, B: 40, A: 255}), MIMEType: "image/png", Width: 64, Height: 64},
			{Role: ImageResolvedInputRoleMask, SourceIdentity: "mask", ImageBytes: testStableDiffusionPNGBytes(t, 64, 64, color.RGBA{R: 255, G: 255, B: 255, A: 255}), MIMEType: "image/png", Width: 64, Height: 64},
		},
	})
	if err != nil || plan.Validate() != nil {
		t.Fatalf("generic split multi-ref plan = (%v, validate=%v)", err, plan.Validate())
	}
	editPlan, ok := plan.RequestPlan().(StableDiffusionCPPInstructionEditRequestPlan)
	if !ok || len(editPlan.ReferenceImages()) != 3 {
		t.Fatalf("generic split request plan = %#v", plan.RequestPlan())
	}
}

func TestSDCppCuratedImageRecipesProjectVerifiedState(t *testing.T) {
	driver := StableDiffusionImageDriver{}
	digest := strings.Repeat("c", 64)
	verifiedMain := ProfileBindingFacts{
		RequirementID: StableDiffusionMainRequirementID, ModelAssetID: "verified-main",
		VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
	}
	curated := []string{
		StableDiffusionSDXLRecipeID,
		StableDiffusionFluxSchnellRecipeID,
		StableDiffusionFlux3KleinRecipeID,
		"z-image",
		"ideogram4",
		StableDiffusionQwenImageRecipeID,
		StableDiffusionQwenImage21RecipeID,
		StableDiffusionQwenImageEditRecipeID,
		StableDiffusionMiniMaxH3ImageRecipeID,
	}
	for _, recipe := range curated {
		features, _ := driver.ImplementationSupportedFeatures(recipe)
		profile, state, reason := driver.ProjectCapabilityProfile(ProfileContext{
			CapabilityContract: StableDiffusionCapabilityContract,
			RecipeID:           recipe,
			ConfiguredFeatures: features,
			PlatformTuple:      "windows/amd64",
			Bindings:           []ProfileBindingFacts{verifiedMain},
		})
		if reason != success || state != VerificationStateVerified || profile == nil {
			t.Fatalf("curated recipe %q profile = (%+v, %q, %v), want VERIFIED", recipe, profile, state, reason)
		}
		if err := profile.Validate(); err != nil {
			t.Fatalf("curated recipe %q profile.Validate(): %v", recipe, err)
		}
	}
}

func TestSDCppVideoCapabilityProfileProjectors(t *testing.T) {
	digest := strings.Repeat("d", 64)

	// 1. MiniMax-H3 (Windows only, audio required).
	h3 := StableDiffusionVideoDriver{}
	h3Profile, h3State, reason := h3.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionVideoCapabilityContract,
		RecipeID:           StableDiffusionVideoRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage},
		PlatformTuple:      "windows/amd64",
		Bindings: []ProfileBindingFacts{
			{RequirementID: StableDiffusionVideoFL2VARequirementID, ModelAssetID: "h3-fl2va", VerifiedContentID: "sha256:" + digest, EntrySHA256: digest},
		},
	})
	if reason != success || h3State != VerificationStateVerified || h3Profile == nil {
		t.Fatalf("minimax-h3 profile = (%+v, %q, %v)", h3Profile, h3State, reason)
	}
	if err := h3Profile.Validate(); err != nil {
		t.Fatalf("minimax-h3 profile.Validate(): %v", err)
	}
	if h3Profile.WireDialect != StableDiffusionVideoWireDialect || h3Profile.Video == nil || !h3Profile.Video.SupportsGenerateAudio || len(h3Profile.Video.SupportedDurationSeconds) != 20 {
		t.Fatalf("minimax-h3 video profile = %+v", h3Profile)
	}
	if _, _, r := h3.ProjectCapabilityProfile(ProfileContext{RecipeID: StableDiffusionVideoRecipeID, PlatformTuple: "darwin/arm64"}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("minimax-h3 on darwin/arm64 reason = %v", r)
	}
	if _, state, r := h3.ProjectCapabilityProfile(ProfileContext{RecipeID: StableDiffusionVideoRecipeID}); r != success || state != VerificationStateUnverified {
		t.Fatalf("minimax-h3 unbound = (%q, %v), want UNVERIFIED", state, r)
	}

	// 2. HyperFlow H3 Flash (Windows + Darwin Metal).
	hf := StableDiffusionVideoDriver{hyperFlow: true}
	hfProfile, hfState, reason := hf.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionVideoCapabilityContract,
		RecipeID:           HyperFlowH3VideoRecipeID,
		PlatformTuple:      "darwin/arm64",
		Bindings: []ProfileBindingFacts{
			{RequirementID: StableDiffusionVideoFL2VARequirementID, ModelAssetID: "hf-fl2va", VerifiedContentID: "sha256:" + digest, EntrySHA256: digest},
		},
	})
	if reason != success || hfState != VerificationStateVerified || hfProfile == nil || hfProfile.WireDialect != StableDiffusionVideoWireDialect {
		t.Fatalf("hyperflow profile = (%+v, %q, %v)", hfProfile, hfState, reason)
	}

	// 3. Wan2.2 TI2V 5B (Windows only, silent video, FIRST_FRAME + REFERENCE).
	wan := Wan22VideoDriver{}
	wanProfile, wanState, reason := wan.ProjectCapabilityProfile(ProfileContext{
		CapabilityContract: StableDiffusionVideoCapabilityContract,
		RecipeID:           Wan22VideoRecipeID,
		ConfiguredFeatures: []string{aicapabilities.FeatureInputImage},
		PlatformTuple:      "windows/amd64",
		Bindings: []ProfileBindingFacts{
			{RequirementID: wan22MainSlot, ModelAssetID: "wan-main", VerifiedContentID: "sha256:" + digest, EntrySHA256: digest},
		},
	})
	if reason != success || wanState != VerificationStateVerified || wanProfile == nil {
		t.Fatalf("wan22 profile = (%+v, %q, %v)", wanProfile, wanState, reason)
	}
	if err := wanProfile.Validate(); err != nil {
		t.Fatalf("wan22 profile.Validate(): %v", err)
	}
	if wanProfile.WireDialect != StableDiffusionVideoWireDialect || wanProfile.Video == nil || wanProfile.Video.SupportsGenerateAudio || len(wanProfile.Video.SupportedDurationSeconds) != 5 {
		t.Fatalf("wan22 video detail = %+v", wanProfile.Video)
	}
	wanRoles := map[MediaInputRole]bool{}
	for _, r := range wanProfile.InputRoles {
		wanRoles[r.Role] = true
		if r.CarrierMode != MediaCarrierModeArtifactOnly {
			t.Fatalf("wan22 input role %s carrier = %q", r.Role, r.CarrierMode)
		}
	}
	if !wanRoles[MediaInputRoleFirstFrame] || !wanRoles[MediaInputRoleReference] {
		t.Fatalf("wan22 input roles = %+v", wanProfile.InputRoles)
	}
	if _, _, r := wan.ProjectCapabilityProfile(ProfileContext{RecipeID: Wan22VideoRecipeID, PlatformTuple: "darwin/arm64"}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("wan22 on darwin/arm64 reason = %v", r)
	}
}

func TestSDCppUpscaleCapabilityProfileProjectors(t *testing.T) {
	digest := strings.Repeat("e", 64)
	verifiedSlot := ProfileBindingFacts{
		RequirementID: UpscaleTransformerSlot, ModelAssetID: "upscale-main",
		VerifiedContentID: "sha256:" + digest, EntrySHA256: digest,
	}

	for _, tc := range []struct {
		video      bool
		contract   string
		recipe     string
		wantKind   MediaKind
		wantScales []uint32
	}{
		{false, ImageUpscaleContract, "relayvsr-2x.image.upscale", MediaKindImage, []uint32{2}},
		{false, ImageUpscaleContract, "relayvsr-4x.image.upscale", MediaKindImage, []uint32{4}},
		{false, ImageUpscaleContract, "seedvr2-3b.image.upscale", MediaKindImage, []uint32{2, 4}},
		{false, ImageUpscaleContract, "seedvr2-7b-sharp.image.upscale", MediaKindImage, []uint32{2, 4}},
		{true, VideoUpscaleContract, "relayvsr-2x.video.upscale", MediaKindVideo, []uint32{2}},
		{true, VideoUpscaleContract, "relayvsr-4x.video.upscale", MediaKindVideo, []uint32{4}},
		{true, VideoUpscaleContract, "seedvr2-3b.video.upscale", MediaKindVideo, []uint32{2, 4}},
		{true, VideoUpscaleContract, "seedvr2-7b-sharp.video.upscale", MediaKindVideo, []uint32{2, 4}},
	} {
		driver := UpscaleDriver{Video: tc.video}
		profile, state, reason := driver.ProjectCapabilityProfile(ProfileContext{
			CapabilityContract: tc.contract,
			RecipeID:           tc.recipe,
			PlatformTuple:      "darwin/arm64",
			Bindings:           []ProfileBindingFacts{verifiedSlot},
		})
		if reason != success || state != VerificationStateVerified || profile == nil {
			t.Fatalf("upscale %q profile = (%+v, %q, %v)", tc.recipe, profile, state, reason)
		}
		if err := profile.Validate(); err != nil {
			t.Fatalf("upscale %q profile.Validate(): %v", tc.recipe, err)
		}
		var gotScales []uint32
		if tc.video {
			if profile.Video == nil {
				t.Fatalf("upscale %q missing Video detail", tc.recipe)
			}
			gotScales = profile.Video.SupportedScales
		} else {
			if profile.Image == nil {
				t.Fatalf("upscale %q missing Image detail", tc.recipe)
			}
			gotScales = profile.Image.SupportedScales
		}
		if profile.WireDialect != StableDiffusionUpscaleWireDialect || !slices.Equal(gotScales, tc.wantScales) {
			t.Fatalf("upscale %q dialect=%q scales=%v want=%v", tc.recipe, profile.WireDialect, gotScales, tc.wantScales)
		}
		if len(profile.InputRoles) != 1 || profile.InputRoles[0].Role != MediaInputRoleSource || profile.InputRoles[0].MediaKind != tc.wantKind || profile.InputRoles[0].MinItems != 1 || profile.InputRoles[0].CarrierMode != MediaCarrierModeArtifactOnly {
			t.Fatalf("upscale %q input roles = %+v", tc.recipe, profile.InputRoles)
		}
	}

	// Reject wrong contract, unsupported host, unexpected options, unexpected features, and unbound -> UNVERIFIED.
	imgUp := UpscaleDriver{}
	if _, state, r := imgUp.ProjectCapabilityProfile(ProfileContext{CapabilityContract: ImageUpscaleContract, RecipeID: "relayvsr-2x.image.upscale"}); r != success || state != VerificationStateUnverified {
		t.Fatalf("unbound upscale = (%q, %v), want UNVERIFIED", state, r)
	}
	if _, _, r := imgUp.ProjectCapabilityProfile(ProfileContext{CapabilityContract: VideoUpscaleContract, RecipeID: "relayvsr-2x.image.upscale"}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED {
		t.Fatalf("wrong contract reason = %v", r)
	}
	if _, _, r := imgUp.ProjectCapabilityProfile(ProfileContext{CapabilityContract: ImageUpscaleContract, RecipeID: "relayvsr-2x.image.upscale", PlatformTuple: "linux/amd64"}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
		t.Fatalf("unsupported host reason = %v", r)
	}
	badOpts, _ := structpb.NewStruct(map[string]any{"extra": true})
	if _, _, r := imgUp.ProjectCapabilityProfile(ProfileContext{CapabilityContract: ImageUpscaleContract, RecipeID: "relayvsr-2x.image.upscale", PortableConfig: badOpts}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
		t.Fatalf("unexpected portable config reason = %v", r)
	}
	if _, _, r := imgUp.ProjectCapabilityProfile(ProfileContext{CapabilityContract: ImageUpscaleContract, RecipeID: "relayvsr-2x.image.upscale", ConfiguredFeatures: []string{"input.image"}}); r != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED {
		t.Fatalf("unexpected feature reason = %v", r)
	}
}

func TestCheckpointStandaloneProbePreservedInDescriptorRegistry(t *testing.T) {
	buildCheckpoint := func(extra map[string][]int64) []byte {
		shapes := map[string][]int64{
			"model.diffusion_model.input_blocks.0.0.weight":      {320, 4, 3, 3},
			"model.diffusion_model.out.2.weight":                 {4, 320, 3, 3},
			"first_stage_model.encoder.conv_in.weight":           {128, 3, 3, 3},
			"first_stage_model.encoder.mid.block_1.norm1.weight": {512},
			"first_stage_model.decoder.conv_in.weight":           {512, 4, 3, 3},
			"first_stage_model.decoder.mid.block_1.norm1.weight": {512},
			"first_stage_model.decoder.conv_out.weight":          {3, 128, 3, 3},
		}
		for k, v := range extra {
			shapes[k] = v
		}
		header := fluxSafetensorsForTest(t, shapes)
		var total int64
		for _, s := range shapes {
			n := int64(2)
			for _, d := range s {
				n *= d
			}
			total += n
		}
		// Avoid allocating gigabytes: validate small header-only with synthetic size match.
		_ = total
		return header
	}
	sd1Shapes := map[string][]int64{
		"cond_stage_model.transformer.text_model.embeddings.token_embedding.weight":    {49408, 768},
		"cond_stage_model.transformer.text_model.encoder.layers.11.layer_norm2.weight": {768},
		"model.diffusion_model.middle_block.1.transformer_blocks.0.attn2.to_k.weight":  {1280, 768},
		"model.diffusion_model.output_blocks.11.0.in_layers.0.weight":                  {640},
	}
	header := buildCheckpoint(sd1Shapes)
	headerLen := int64(binary.LittleEndian.Uint64(header[:8])) + 8
	tensors, ok := safetensorsTensorFacts(header)
	if !ok {
		t.Fatal("failed to parse test safetensors header")
	}
	var payloadBytes int64
	for _, fact := range tensors {
		if fact.DataOffsets[1] > payloadBytes {
			payloadBytes = fact.DataOffsets[1]
		}
	}
	layout, err := ProbeStandaloneDiffusionCheckpoint(bytes.NewReader(header), headerLen+payloadBytes)
	if err != nil || layout != DiffusionCheckpointLayoutSD1 {
		t.Fatalf("ProbeStandaloneDiffusionCheckpoint(SD1) = (%q, %v)", layout, err)
	}
	if layout, err := ProbeStandaloneDiffusionCheckpoint(bytes.NewReader(header), headerLen+payloadBytes-1); err != nil || layout != DiffusionCheckpointLayoutNone {
		t.Fatalf("truncated checkpoint = (%q, %v), want none", layout, err)
	}
}
