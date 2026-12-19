// @nimi-authority: rule.nimi.runtime.local-compute.r107

package capabilitydriver

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	StableDiffusionImplementationID   = "local.image.generate.stable-diffusion-cpp"
	StableDiffusionDriverID           = "nimi.runtime.driver.stable-diffusion-cpp"
	StableDiffusionDriverDialect      = "stable-diffusion.cpp/image-generate/v5"
	StableDiffusionCapabilityContract = "image.generate"
	StableDiffusionWireDialect        = "sdcpp.diffusion"

	StableDiffusionMainRequirementID            = "main.diffusion"
	StableDiffusionTextEncoderRequirementID     = "companion.text-encoder"
	StableDiffusionCLIPLRequirementID           = "companion.clip-l"
	StableDiffusionVAERequirementID             = "companion.vae"
	StableDiffusionUncondDiffusionRequirementID = "companion.uncond-diffusion"
	StableDiffusionControlNetRequirementID      = "companion.controlnet"

	StableDiffusionQwenImageRecipeID      = "qwen-image"
	StableDiffusionQwenImage21RecipeID    = "qwen-image-21"
	StableDiffusionQwenImageEditRecipeID  = "qwen-image-edit-2511"
	StableDiffusionFluxSchnellRecipeID    = "flux1-schnell"
	StableDiffusionFlux3KleinRecipeID     = "flux3-klein"
	StableDiffusionMiniMaxH3ImageRecipeID = "minimax-h3-image"
	StableDiffusionSDXLRecipeID           = "sdxl"
)

const (
	stableDiffusionGenericFamily = "sdcpp.generic"
)

// @nimi-authority: definition.nimi.platform.core-protocol.capability-implementation-driver
// @nimi-authority: rule.nimi.runtime.ai-provider.r063
// @nimi-authority: rule.nimi.runtime.ai-provider.r064
// StableDiffusionImageDriver owns the stable-diffusion.cpp portable dialect.
type StableDiffusionImageDriver struct{}

var (
	_ RecipeCatalogDriver        = StableDiffusionImageDriver{}
	_ CapabilityProfileProjector = StableDiffusionImageDriver{}
)

type stableDiffusionRecipeCapabilities struct {
	supportsReferenceImages bool
	requiresReferenceOrInit bool
	supportsInitImage       bool
	supportsMask            bool
	supportsControl         bool
	supportsNegativePrompt  bool
	supportsStrength        bool
	maxN                    int
	dimensionAlignment      int
	verifiedRecipe          bool
}

func stableDiffusionRecipeCapabilitiesFromDescriptor(desc SDCppImageDescriptor) stableDiffusionRecipeCapabilities {
	return stableDiffusionRecipeCapabilities{
		supportsReferenceImages: desc.Capabilities.SupportsReferenceImages,
		requiresReferenceOrInit: desc.Capabilities.RequiresReferenceOrInit,
		supportsInitImage:       desc.Capabilities.SupportsInitImage,
		supportsMask:            desc.Capabilities.SupportsMask,
		supportsControl:         desc.Capabilities.SupportsControl,
		supportsNegativePrompt:  desc.Capabilities.SupportsNegativePrompt,
		supportsStrength:        desc.Capabilities.SupportsStrength,
		maxN:                    desc.Capabilities.MaxN,
		dimensionAlignment:      desc.Capabilities.DimensionAlignment,
		verifiedRecipe:          desc.Verified,
	}
}

func stableDiffusionRecipeCapabilitiesFor(recipeID string) (stableDiffusionRecipeCapabilities, bool) {
	desc, ok := LookupSDCppImageDescriptor(recipeID)
	if !ok {
		return stableDiffusionRecipeCapabilities{}, false
	}
	return stableDiffusionRecipeCapabilitiesFromDescriptor(desc), true
}

func stableDiffusionRecipeSupportedOnHost(recipeID string, platformTuple string) bool {
	desc, ok := LookupSDCppImageDescriptor(recipeID)
	if !ok {
		return false
	}
	platform := strings.ToLower(strings.TrimSpace(platformTuple))
	return contains(desc.HostPlatforms, platform)
}

func allStableDiffusionControlTypes() []runtimev1.ImageControlType {
	return []runtimev1.ImageControlType{
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_OPENPOSE,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_DEPTH,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_SCRIBBLE,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_CANNY,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_NORMAL,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_SEGMENT,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_TILE,
		runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_REPAINT,
	}
}

func stableDiffusionProfileHasBinding(bindings []ProfileBindingFacts, requirementID string) bool {
	for _, binding := range bindings {
		if strings.TrimSpace(binding.RequirementID) == requirementID {
			return true
		}
	}
	return false
}

// ProjectCapabilityProfile projects the canonical L3 CapabilityProfileSpec and
// 2-state VerificationState for a stable-diffusion.cpp image configuration.
func (StableDiffusionImageDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != StableDiffusionCapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	desc, ok := LookupSDCppImageDescriptor(ctx.RecipeID)
	if !ok {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	caps := stableDiffusionRecipeCapabilitiesFromDescriptor(desc)
	if strings.TrimSpace(ctx.PlatformTuple) != "" && !stableDiffusionRecipeSupportedOnHost(desc.RecipeID, ctx.PlatformTuple) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if _, reason := parseStableDiffusionPortableConfig(desc.RecipeID, ctx.PortableConfig); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}
	features, reason := normalizedStableDiffusionFeatures(ctx.ConfiguredFeatures)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}
	if contains(features, aicapabilities.FeatureInputMask) && !caps.supportsMask {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}

	acceptedMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	one := uint32(1)
	var inputRoles []MediaRoleCapabilitySpec
	if caps.supportsReferenceImages {
		minItems := uint32(0)
		if caps.requiresReferenceOrInit && !caps.supportsInitImage {
			minItems = 1
		}
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleReference,
			MediaKind:         MediaKindImage,
			MinItems:          minItems,
			MaxItems:          nil,
			AcceptedMIMETypes: acceptedMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
	}
	if caps.supportsInitImage {
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindImage,
			MinItems:          0,
			MaxItems:          &one,
			AcceptedMIMETypes: acceptedMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
	}
	if caps.supportsMask {
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleMask,
			MediaKind:         MediaKindImage,
			MinItems:          0,
			MaxItems:          &one,
			AcceptedMIMETypes: acceptedMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
	}
	var supportedControlTypes []runtimev1.ImageControlType
	controlActive := caps.supportsControl && (contains(features, aicapabilities.FeatureInputImage) || stableDiffusionProfileHasBinding(ctx.Bindings, StableDiffusionControlNetRequirementID))
	if controlActive {
		inputRoles = append(inputRoles, MediaRoleCapabilitySpec{
			Role:              MediaInputRoleControl,
			MediaKind:         MediaKindImage,
			MinItems:          0,
			MaxItems:          &one,
			AcceptedMIMETypes: acceptedMIMEs,
			CarrierMode:       MediaCarrierModeArtifactOnly,
		})
		supportedControlTypes = allStableDiffusionControlTypes()
	}

	maxN := uint32(caps.maxN)
	spec := &CapabilityProfileSpec{
		ContextWindowTokens: nil,
		WireDialect:         desc.WireDialect,
		InputRoles:          inputRoles,
		Image: &ImageCapabilityProfileSpec{
			SupportedControlTypes:  supportedControlTypes,
			SupportedOutputFormats: []string{"png"},
			MaxN:                   &maxN,
			SupportsNegativePrompt: caps.supportsNegativePrompt,
			SupportsSeed:           true,
			SupportsStrength:       caps.supportsStrength,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	verificationState := VerificationStateUnverified
	if caps.verifiedRecipe && sdcppProfileHasVerifiedSlotBinding(ctx.Bindings, StableDiffusionMainRequirementID) {
		verificationState = VerificationStateVerified
	}
	return normalized, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (StableDiffusionImageDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	desc, ok := LookupSDCppImageDescriptor(recipeID)
	if !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(desc.SupportedFeatures) == 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
	}
	return append([]string(nil), desc.SupportedFeatures...), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (StableDiffusionImageDriver) EffectiveRequestDefaults(recipeID string, value *structpb.Struct) map[string]string {
	portable, reason := parseStableDiffusionPortableConfig(recipeID, value)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil
	}
	return map[string]string{
		"n":    "1",
		"size": strconv.Itoa(portable.execution.width) + "x" + strconv.Itoa(portable.execution.height),
		"seed": strconv.FormatInt(portable.execution.seed, 10),
	}
}

type stableDiffusionExecutionOptions struct {
	steps                   int
	cfgScale                float64
	width                   int
	height                  int
	seed                    int64
	sampler                 string
	scheduler               string
	threads                 int
	diffusionFlashAttention bool
	offloadParamsToCPU      bool
	flowShift               float64
}

type stableDiffusionPortableConfig struct {
	desc          SDCppImageDescriptor
	recipeID      string
	qwenZeroCondT bool
	execution     stableDiffusionExecutionOptions
}

// StableDiffusionImageRecipeModelFamily returns the exact managed package
// family required by one image recipe or generic primitive. It is a static
// dialect fact backed by descriptors/sdcpp_descriptors.yaml, not a live
// package or catalog selector.
func StableDiffusionImageRecipeModelFamily(recipeID string) (string, bool) {
	desc, ok := LookupSDCppImageDescriptor(recipeID)
	if !ok {
		return "", false
	}
	return desc.PackageFamily, true
}

func stableDiffusionApplyFormatConstraint(constraints map[string]any, formats []string) {
	if len(formats) == 1 {
		constraints["format"] = formats[0]
		return
	}
	if len(formats) > 1 {
		constraints["formats"] = stableDiffusionAnyStrings(formats)
	}
}

func stableDiffusionSlotAllowedFormats(requirement *LocalCapabilityRequirement) ([]string, bool) {
	if format, ok := stableDiffusionRequirementConstraintString(requirement, "format"); ok {
		return []string{format}, true
	}
	if formats, ok := stableDiffusionRequirementConstraintStrings(requirement, "formats"); ok {
		return formats, true
	}
	return nil, false
}

func stableDiffusionSlotFormatForPath(requirement *LocalCapabilityRequirement, relativePath string) (string, bool) {
	formats, ok := stableDiffusionSlotAllowedFormats(requirement)
	if !ok {
		return "", false
	}
	ext := strings.TrimPrefix(filepath.Ext(strings.ToLower(relativePath)), ".")
	if ext == "" || !contains(formats, ext) {
		return "", false
	}
	return ext, true
}

func stableDiffusionSlotFormatsMatch(requirement *LocalCapabilityRequirement, expected []string) bool {
	if len(expected) == 1 {
		actual, ok := stableDiffusionRequirementConstraintString(requirement, "format")
		_, hasMulti := stableDiffusionRequirementConstraintStrings(requirement, "formats")
		return ok && actual == expected[0] && !hasMulti
	}
	actual, ok := stableDiffusionRequirementConstraintStrings(requirement, "formats")
	_, hasSingle := stableDiffusionRequirementConstraintString(requirement, "format")
	return ok && stableDiffusionStringSlicesEqual(actual, expected) && !hasSingle
}

func stableDiffusionMainRequirement(desc SDCppImageDescriptor) *LocalCapabilityRequirement {
	mainConstraints := map[string]any{
		"asset_kind":    "image",
		"model_family":  desc.ModelFamily,
		"recipe_id":     desc.RecipeID,
		"artifact_role": desc.MainSlot.ArtifactRole,
	}
	stableDiffusionApplyFormatConstraint(mainConstraints, desc.MainSlot.Formats)
	if len(desc.MainSlot.GGUFArchitectures) > 0 {
		mainConstraints["gguf_architectures"] = stableDiffusionAnyStrings(desc.MainSlot.GGUFArchitectures)
	}
	if len(desc.MainSlot.GGUFFamilies) > 0 {
		mainConstraints["gguf_families"] = stableDiffusionAnyStrings(desc.MainSlot.GGUFFamilies)
	}
	if desc.MainSlot.TensorContract != "" {
		mainConstraints["tensor_contract"] = desc.MainSlot.TensorContract
	}
	return stableDiffusionRequirement(
		StableDiffusionMainRequirementID,
		LocalCapabilityRequirementRoleMain,
		"image",
		0,
		desc.MainSlot.Label,
		mainConstraints,
	)
}

func stableDiffusionControlNetRequirement(desc SDCppImageDescriptor) *LocalCapabilityRequirement {
	slot := desc.ControlNetSlot
	constraints := map[string]any{
		"asset_kind": "auxiliary",
	}
	stableDiffusionApplyFormatConstraint(constraints, slot.Formats)
	if slot.TensorContract != "" {
		constraints["tensor_contract"] = slot.TensorContract
	}
	controlNet := stableDiffusionRequirement(
		StableDiffusionControlNetRequirementID,
		LocalCapabilityRequirementRoleCompanion,
		"auxiliary",
		0,
		slot.Label,
		constraints,
	)
	controlNet.Presence = runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL
	controlNet.ConditionalFeatures = []string{aicapabilities.FeatureInputImage}
	return controlNet
}

func stableDiffusionTextEncoderRequirement(desc SDCppImageDescriptor) *LocalCapabilityRequirement {
	slot := desc.TextEncoderSlot
	textKind := slot.ResourceKind
	if textKind == "" {
		textKind = "auxiliary"
	}
	textRole := slot.ArtifactRole
	if textRole == "" {
		textRole = "text_encoder"
	}
	constraints := map[string]any{
		"asset_kind":    textKind,
		"artifact_role": textRole,
	}
	stableDiffusionApplyFormatConstraint(constraints, slot.Formats)
	if len(slot.CompatibleFamilies) > 0 {
		constraints["compatible_families"] = stableDiffusionAnyStrings(slot.CompatibleFamilies)
	}
	if len(slot.GGUFArchitectures) > 0 {
		constraints["gguf_architectures"] = stableDiffusionAnyStrings(slot.GGUFArchitectures)
	}
	if len(slot.GGUFArchitectureFamilies) > 0 {
		constraints["gguf_architecture_families"] = stableDiffusionAnyStrings(slot.GGUFArchitectureFamilies)
	}
	if slot.TensorContract != "" {
		constraints["tensor_contract"] = slot.TensorContract
	}
	return stableDiffusionRequirement(
		StableDiffusionTextEncoderRequirementID,
		LocalCapabilityRequirementRoleCompanion,
		textKind,
		0,
		slot.Label,
		constraints,
	)
}

func stableDiffusionVAERequirement(desc SDCppImageDescriptor) *LocalCapabilityRequirement {
	slot := desc.VAESlot
	constraints := map[string]any{
		"asset_kind": "vae",
	}
	stableDiffusionApplyFormatConstraint(constraints, slot.Formats)
	if len(slot.CompatibleFamilies) > 0 {
		constraints["compatible_families"] = stableDiffusionAnyStrings(slot.CompatibleFamilies)
	}
	if slot.TensorContract != "" {
		constraints["tensor_contract"] = slot.TensorContract
	}
	return stableDiffusionRequirement(
		StableDiffusionVAERequirementID,
		LocalCapabilityRequirementRoleCompanion,
		"vae",
		0,
		slot.Label,
		constraints,
	)
}

func stableDiffusionUncondDiffusionRequirement(desc SDCppImageDescriptor) *LocalCapabilityRequirement {
	slot := desc.UncondDiffusionSlot
	constraints := map[string]any{
		"asset_kind":    "image",
		"model_family":  desc.ModelFamily,
		"artifact_role": slot.ArtifactRole,
	}
	stableDiffusionApplyFormatConstraint(constraints, slot.Formats)
	if len(slot.GGUFFamilies) > 0 {
		constraints["gguf_families"] = stableDiffusionAnyStrings(slot.GGUFFamilies)
	}
	return stableDiffusionRequirement(
		StableDiffusionUncondDiffusionRequirementID,
		LocalCapabilityRequirementRoleCompanion,
		"image",
		0,
		slot.Label,
		constraints,
	)
}

func (StableDiffusionImageDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	portable, reason := parseStableDiffusionPortableConfig(input.RecipeID, input.PortableConfig)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	features, reason := normalizedStableDiffusionFeatures(input.SupportedFeatures)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	desc := portable.desc
	caps := stableDiffusionRecipeCapabilitiesFromDescriptor(desc)
	if contains(features, aicapabilities.FeatureInputMask) && !caps.supportsMask {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	if desc.IsCheckpoint {
		requirements := []*LocalCapabilityRequirement{
			stableDiffusionMainRequirement(desc),
		}
		if contains(features, aicapabilities.FeatureInputImage) && desc.ControlNetSlot != nil {
			requirements = append(requirements, stableDiffusionControlNetRequirement(desc))
		}
		return requirements, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
	}
	if desc.Verified && desc.RequiresInputImageFeature != contains(features, aicapabilities.FeatureInputImage) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}

	requirements := []*LocalCapabilityRequirement{
		stableDiffusionMainRequirement(desc),
		stableDiffusionTextEncoderRequirement(desc),
		stableDiffusionVAERequirement(desc),
	}
	if desc.CLIPLSlot != nil {
		requirements = append(requirements, stableDiffusionCLIPLRequirement())
	}
	if desc.UncondDiffusionSlot != nil {
		requirements = append(requirements, stableDiffusionUncondDiffusionRequirement(desc))
	}
	return requirements, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

// ProjectRecipe projects only stable facts owned by this exact Driver dialect.
// Recommended ModelAsset identities remain catalog metadata and never become
// slot-admission pins.
func (driver StableDiffusionImageDriver) ProjectRecipe(recipeID string, options *structpb.Struct, supportedFeatures []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.Interpret(InterpretInput{RecipeID: recipeID, PortableConfig: options, SupportedFeatures: supportedFeatures})
}

// ProjectRecipeForHost gates each image recipe or primitive against the exact
// host platform tuples declared in descriptors/sdcpp_descriptors.yaml so
// unsupported hosts project UNSUPPORTED before Prepare or environment setup.
func (driver StableDiffusionImageDriver) ProjectRecipeForHost(recipeID string, options *structpb.Struct, supportedFeatures []string, platformTuple string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if !stableDiffusionRecipeSupportedOnHost(recipeID, platformTuple) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return driver.ProjectRecipe(recipeID, options, supportedFeatures)
}

func (driver StableDiffusionImageDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	requirement := input.Requirement
	if requirement == nil || requirement.GetCompatibilityConstraints() == nil {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	format, ok := stableDiffusionSlotFormatForPath(requirement, input.Entry.RelativePath)
	if !ok {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor := ModelAssetDescriptor{Engine: "media", FormatProbe: input.Entry.FormatProbe}
	assetKind, ok := stableDiffusionRequirementConstraintString(requirement, "asset_kind")
	if !ok {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor.Kind = stableDiffusionAssetKind(assetKind)
	if descriptor.Kind == runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if role, exists := stableDiffusionRequirementConstraintString(requirement, "artifact_role"); exists {
		descriptor.ArtifactRoles = []string{role}
	}
	switch format {
	case "gguf":
		facts, err := decodeSDImageGGUFProbe(input.Entry.FormatProbe)
		if err != nil || facts.RecipeID != input.RecipeID {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		family, valid := sdGGUFRequirementFamily(requirement, facts)
		if !valid {
			return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		descriptor.Family = family
	case "safetensors":
		if contract, hasContract := stableDiffusionRequirementConstraintString(requirement, "tensor_contract"); hasContract {
			family, valid := stableDiffusionSafetensorsContractFamily(contract, input.Entry.FormatProbe)
			if !valid {
				return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
			}
			descriptor.Family = family
		} else {
			// Generic primitive safetensors slot: require a valid non-empty
			// safetensors header with well-formed tensor shapes and offsets.
			if _, hasMulti := stableDiffusionRequirementConstraintStrings(requirement, "formats"); !hasMulti {
				return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
			}
			if _, valid := safetensorsTensorFacts(input.Entry.FormatProbe); !valid {
				return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
			}
			if configured, exists := stableDiffusionRequirementConstraintString(requirement, "model_family"); exists {
				descriptor.Family = configured
			} else {
				descriptor.Family = stableDiffusionGenericFamily
			}
		}
	default:
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return validatedModelAssetBindingProjection(input, descriptor, 0, driver.ValidateBinding)
}

func stableDiffusionGGUFArchitectureFamily(architecture string) string {
	architecture = strings.ToLower(strings.TrimSpace(architecture))
	if !strings.HasPrefix(architecture, "qwen") {
		return ""
	}
	if strings.Contains(architecture, "vl") {
		return "qwen-vl"
	}
	return "qwen"
}

func stableDiffusionVAETensorContractFamily(contract string, probe []byte) (string, bool) {
	tensors, ok := safetensorsTensorFacts(probe)
	if !ok {
		return "", false
	}
	switch contract {
	case "qwen-image-21-vae":
		decoder := tensors["decoder.conv1.weight"].Shape
		output := tensors["decoder.head.2.weight"].Shape
		if len(decoder) == 5 && decoder[1] == 64 && len(output) == 5 && output[0] == 4 {
			return contract, true
		}
	case "qwen-image-vae-3d":
		decoder, decoderOK := tensors["decoder.conv1.weight"]
		output, outputOK := tensors["decoder.head.2.weight"]
		if !decoderOK || !outputOK || len(output.Shape) == 0 || output.Shape[0] != 3 {
			return "", false
		}
		if len(decoder.Shape) == 5 && len(output.Shape) == 5 && len(decoder.Shape) > 1 && decoder.Shape[1] == 16 {
			return "qwen-image-vae", true
		}
	case "flux1-vae-16ch", "flux2-vae":
		decoder, decoderOK := tensors["decoder.conv_in.weight"]
		output, outputOK := tensors["decoder.conv_out.weight"]
		if !decoderOK || !outputOK || len(output.Shape) == 0 || output.Shape[0] != 3 {
			return "", false
		}
		if len(decoder.Shape) != 4 || len(output.Shape) != 4 || len(decoder.Shape) < 2 {
			return "", false
		}
		family := ""
		switch decoder.Shape[1] {
		case 16:
			family = "flux1-vae"
		case 32:
			family = "flux2-vae"
		}
		if (contract == "flux1-vae-16ch" && family == "flux1-vae") || (contract == "flux2-vae" && family == "flux2-vae") {
			return family, true
		}
	}
	return "", false
}

func stableDiffusionAnyStrings(values []string) []any {
	result := make([]any, 0, len(values))
	for _, value := range values {
		result = append(result, value)
	}
	return result
}

func stableDiffusionRequirement(
	id string,
	role LocalCapabilityRequirementRole,
	resourceKind string,
	ordinal uint32,
	displayLabel string,
	constraints map[string]any,
) *LocalCapabilityRequirement {
	compatibility, _ := structpb.NewStruct(constraints)
	return &LocalCapabilityRequirement{
		RequirementId:            id,
		Role:                     role,
		Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		ResourceKind:             resourceKind,
		Policy:                   LocalCapabilityRequirementPolicySubstitutable,
		CompatibilityConstraints: compatibility,
		OccurrenceOrdinal:        ordinal,
		DisplayLabel:             displayLabel,
	}
}

func (StableDiffusionImageDriver) ValidateBinding(
	requirement *LocalCapabilityRequirement,
	binding *ModelAssetExactBinding,
	asset ModelAssetDescriptor,
) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || binding.GetRequirementId() != requirement.GetRequirementId() {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if strings.TrimSpace(binding.GetModelAssetId()) == "" || strings.TrimSpace(asset.ModelAssetID) == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if !canonicalInvocationSHA256(binding.GetVerifiedContentId(), binding.GetEntrySha256()) ||
		!canonicalInvocationSHA256(asset.VerifiedContentID, asset.EntrySHA256) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_UNVERIFIED
	}
	if binding.GetModelAssetId() != asset.ModelAssetID ||
		binding.GetVerifiedContentId() != asset.VerifiedContentID ||
		binding.GetEntrySha256() != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if !stableDiffusionAssetCompatible(requirement, asset) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver StableDiffusionImageDriver) ValidateCombination(
	requirements []*LocalCapabilityRequirement,
	bindings []*ModelAssetExactBinding,
	assets []ModelAssetDescriptor,
) runtimev1.LocalCapabilityReason {
	if len(requirements) == 0 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	if len(bindings) > len(requirements) || len(assets) != len(bindings) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if !validStableDiffusionRequirementSequence(requirements) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}

	byRequirement := make(map[string]*LocalCapabilityRequirement, len(requirements))
	for _, requirement := range requirements {
		if requirement == nil || strings.TrimSpace(requirement.GetRequirementId()) == "" {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if _, exists := byRequirement[requirement.GetRequirementId()]; exists {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		byRequirement[requirement.GetRequirementId()] = requirement
	}
	seenBindings := make(map[string]struct{}, len(bindings))
	for index, binding := range bindings {
		if binding == nil {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		requirement := byRequirement[binding.GetRequirementId()]
		if requirement == nil {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if _, exists := seenBindings[binding.GetRequirementId()]; exists {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		seenBindings[binding.GetRequirementId()] = struct{}{}
		if reason := driver.ValidateBinding(requirement, binding, assets[index]); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return reason
		}
	}
	for _, requirement := range requirements {
		if _, exists := seenBindings[requirement.GetRequirementId()]; exists {
			continue
		}
		if requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL {
			continue
		}
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func validStableDiffusionRequirementSequence(requirements []*LocalCapabilityRequirement) bool {
	if len(requirements) == 0 || !stableDiffusionRequirementShape(requirements[0], StableDiffusionMainRequirementID, "image", 0) {
		return false
	}
	recipeID, ok := stableDiffusionRequirementConstraintString(requirements[0], "recipe_id")
	if !ok {
		return false
	}
	desc, ok := LookupSDCppImageDescriptor(recipeID)
	if !ok {
		return false
	}
	family, ok := stableDiffusionRequirementConstraintString(requirements[0], "model_family")
	if !ok || family != desc.ModelFamily {
		return false
	}
	mainRole, mainRoleOK := stableDiffusionRequirementConstraintString(requirements[0], "artifact_role")
	if !mainRoleOK || mainRole != desc.MainSlot.ArtifactRole ||
		!stableDiffusionSlotFormatsMatch(requirements[0], desc.MainSlot.Formats) ||
		!stableDiffusionRequirementConstraintStringsMatch(requirements[0], "gguf_architectures", desc.MainSlot.GGUFArchitectures) ||
		!stableDiffusionRequirementConstraintStringsMatch(requirements[0], "gguf_families", desc.MainSlot.GGUFFamilies) {
		return false
	}
	actualMainContract, hasMainContract := stableDiffusionRequirementConstraintString(requirements[0], "tensor_contract")
	if (desc.MainSlot.TensorContract != "") != hasMainContract || actualMainContract != desc.MainSlot.TensorContract {
		return false
	}
	if desc.IsCheckpoint {
		if requirements[0].GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
			return false
		}
		if len(requirements) == 1 {
			return true
		}
		if len(requirements) != 2 || desc.ControlNetSlot == nil {
			return false
		}
		controlNet := requirements[1]
		if !stableDiffusionRequirementShape(controlNet, StableDiffusionControlNetRequirementID, "auxiliary", 0) ||
			controlNet.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL ||
			!stableDiffusionStringSlicesEqual(controlNet.GetConditionalFeatures(), []string{aicapabilities.FeatureInputImage}) ||
			!stableDiffusionSlotFormatsMatch(controlNet, desc.ControlNetSlot.Formats) {
			return false
		}
		cnContract, cnContractOK := stableDiffusionRequirementConstraintString(controlNet, "tensor_contract")
		return (desc.ControlNetSlot.TensorContract != "") == cnContractOK && cnContract == desc.ControlNetSlot.TensorContract
	}
	if len(requirements) < 3 || desc.TextEncoderSlot == nil || desc.VAESlot == nil ||
		!stableDiffusionRequirementShape(requirements[2], StableDiffusionVAERequirementID, "vae", 0) {
		return false
	}
	textSlot := desc.TextEncoderSlot
	textKind := textSlot.ResourceKind
	if textKind == "" {
		textKind = "auxiliary"
	}
	textRoleExpected := textSlot.ArtifactRole
	if textRoleExpected == "" {
		textRoleExpected = "text_encoder"
	}
	if !stableDiffusionRequirementShape(requirements[1], StableDiffusionTextEncoderRequirementID, textKind, 0) {
		return false
	}
	textRole, textRoleOK := stableDiffusionRequirementConstraintString(requirements[1], "artifact_role")
	if !textRoleOK || textRole != textRoleExpected ||
		!stableDiffusionSlotFormatsMatch(requirements[1], textSlot.Formats) ||
		!stableDiffusionRequirementConstraintStringsMatch(requirements[1], "compatible_families", textSlot.CompatibleFamilies) ||
		!stableDiffusionRequirementConstraintStringsMatch(requirements[1], "gguf_architectures", textSlot.GGUFArchitectures) ||
		!stableDiffusionRequirementConstraintStringsMatch(requirements[1], "gguf_architecture_families", textSlot.GGUFArchitectureFamilies) {
		return false
	}
	actualTextContract, hasTextContract := stableDiffusionRequirementConstraintString(requirements[1], "tensor_contract")
	if (textSlot.TensorContract != "") != hasTextContract || actualTextContract != textSlot.TensorContract {
		return false
	}
	vaeSlot := desc.VAESlot
	actualVAEContract, hasVAEContract := stableDiffusionRequirementConstraintString(requirements[2], "tensor_contract")
	if !stableDiffusionSlotFormatsMatch(requirements[2], vaeSlot.Formats) ||
		!stableDiffusionRequirementConstraintStringsMatch(requirements[2], "compatible_families", vaeSlot.CompatibleFamilies) ||
		(vaeSlot.TensorContract != "") != hasVAEContract || actualVAEContract != vaeSlot.TensorContract {
		return false
	}
	index := 3
	if desc.CLIPLSlot != nil {
		if len(requirements) <= index || !stableDiffusionCLIPLRequirementValid(requirements[index]) {
			return false
		}
		index++
	}
	if desc.UncondDiffusionSlot != nil {
		uncondSlot := desc.UncondDiffusionSlot
		if len(requirements) <= index || !stableDiffusionRequirementShape(requirements[index], StableDiffusionUncondDiffusionRequirementID, "image", 0) {
			return false
		}
		if uncondFamily, ok := stableDiffusionRequirementConstraintString(requirements[index], "model_family"); !ok || uncondFamily != desc.ModelFamily {
			return false
		}
		if !stableDiffusionSlotFormatsMatch(requirements[index], uncondSlot.Formats) {
			return false
		}
		if role, ok := stableDiffusionRequirementConstraintString(requirements[index], "artifact_role"); !ok || role != uncondSlot.ArtifactRole {
			return false
		}
		if !stableDiffusionRequirementConstraintStringsMatch(requirements[index], "gguf_families", uncondSlot.GGUFFamilies) {
			return false
		}
		index++
	} else if len(requirements) > index && requirements[index].GetRequirementId() == StableDiffusionUncondDiffusionRequirementID {
		return false
	}
	return index == len(requirements)
}

func stableDiffusionRequirementShape(requirement *LocalCapabilityRequirement, id, resourceKind string, ordinal uint32) bool {
	if requirement == nil || requirement.GetRequirementId() != id || requirement.GetResourceKind() != resourceKind ||
		requirement.GetOccurrenceOrdinal() != ordinal || strings.TrimSpace(requirement.GetDisplayLabel()) == "" ||
		requirement.GetDisplayLabel() != strings.TrimSpace(requirement.GetDisplayLabel()) ||
		requirement.GetPolicy() != LocalCapabilityRequirementPolicySubstitutable ||
		requirement.GetPreferredVerifiedContentId() != "" {
		return false
	}
	if id == StableDiffusionMainRequirementID {
		return requirement.GetRole() == LocalCapabilityRequirementRoleMain
	}
	return requirement.GetRole() == LocalCapabilityRequirementRoleCompanion
}

func stableDiffusionAssetCompatible(requirement *LocalCapabilityRequirement, asset ModelAssetDescriptor) bool {
	constraints := requirement.GetCompatibilityConstraints()
	if constraints == nil || !stableDiffusionConstraintKeysValid(requirement, constraints.GetFields()) {
		return false
	}
	assetKind, ok := stableDiffusionRequirementConstraintString(requirement, "asset_kind")
	if !ok || assetKind != requirement.GetResourceKind() || asset.Kind != stableDiffusionAssetKind(assetKind) {
		return false
	}
	if family, exists := stableDiffusionRequirementConstraintString(requirement, "model_family"); exists {
		if asset.Family != family {
			return false
		}
	}
	if families, exists := stableDiffusionRequirementConstraintStrings(requirement, "compatible_families"); exists {
		matched := false
		for _, family := range families {
			if asset.Family == family {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if role, exists := stableDiffusionRequirementConstraintString(requirement, "artifact_role"); exists && !contains(asset.ArtifactRoles, role) {
		return false
	}
	if format, exists := stableDiffusionRequirementConstraintString(requirement, "format"); exists {
		if format == "gguf" {
			facts, err := decodeSDImageGGUFProbe(asset.FormatProbe)
			if err != nil {
				return false
			}
			family, valid := sdGGUFRequirementFamily(requirement, facts)
			if !valid || family != asset.Family {
				return false
			}
		} else {
			if !stableDiffusionImageFormatValid(format, asset.FormatProbe) {
				return false
			}
			if format == "safetensors" {
				if contract, hasContract := stableDiffusionRequirementConstraintString(requirement, "tensor_contract"); hasContract &&
					(contract == "sdxl-base-checkpoint" || contract == "sdxl-controlnet-union-promax") {
					family, valid := stableDiffusionSafetensorsContractFamily(contract, asset.FormatProbe)
					if !valid || family != asset.Family {
						return false
					}
				}
			}
		}
		return true
	}
	if formats, exists := stableDiffusionRequirementConstraintStrings(requirement, "formats"); exists {
		if contains(formats, "gguf") {
			if facts, err := decodeSDImageGGUFProbe(asset.FormatProbe); err == nil {
				family, valid := sdGGUFRequirementFamily(requirement, facts)
				return valid && family == asset.Family
			}
		}
		if contains(formats, "safetensors") {
			if _, valid := safetensorsTensorFacts(asset.FormatProbe); valid {
				return strings.TrimSpace(asset.Family) != ""
			}
		}
		return false
	}
	return false
}

func stableDiffusionConstraintKeysValid(requirement *LocalCapabilityRequirement, fields map[string]*structpb.Value) bool {
	allowed := map[string]struct{}{"asset_kind": {}}
	required := map[string]struct{}{"asset_kind": {}}
	expectedCount := 0
	switch requirement.GetRequirementId() {
	case StableDiffusionMainRequirementID:
		allowed["model_family"] = struct{}{}
		allowed["recipe_id"] = struct{}{}
		allowed["artifact_role"] = struct{}{}
		allowed["format"] = struct{}{}
		allowed["formats"] = struct{}{}
		allowed["gguf_architectures"] = struct{}{}
		allowed["gguf_families"] = struct{}{}
		allowed["tensor_contract"] = struct{}{}
		desc, ok := LookupSDCppImageDescriptor(fields["recipe_id"].GetStringValue())
		if !ok || fields["model_family"].GetStringValue() != desc.ModelFamily {
			return false
		}
		for _, key := range []string{"model_family", "recipe_id", "artifact_role"} {
			required[key] = struct{}{}
		}
		if len(desc.MainSlot.Formats) == 1 {
			required["format"] = struct{}{}
		} else {
			required["formats"] = struct{}{}
		}
		if len(desc.MainSlot.GGUFArchitectures) > 0 {
			required["gguf_architectures"] = struct{}{}
		}
		if len(desc.MainSlot.GGUFFamilies) > 0 {
			required["gguf_families"] = struct{}{}
		}
		if desc.MainSlot.TensorContract != "" {
			required["tensor_contract"] = struct{}{}
		}
		expectedCount = len(required)
	case StableDiffusionTextEncoderRequirementID:
		allowed["artifact_role"] = struct{}{}
		if fields["formats"] != nil {
			allowed["formats"] = struct{}{}
			required["artifact_role"] = struct{}{}
			required["formats"] = struct{}{}
			expectedCount = 3
		} else {
			allowed["compatible_families"] = struct{}{}
			allowed["format"] = struct{}{}
			allowed["gguf_architectures"] = struct{}{}
			allowed["gguf_architecture_families"] = struct{}{}
			allowed["tensor_contract"] = struct{}{}
			for _, key := range []string{"artifact_role", "compatible_families", "format"} {
				required[key] = struct{}{}
			}
			expectedCount = 5
			if fields["tensor_contract"] != nil && fields["asset_kind"].GetStringValue() == "auxiliary" {
				expectedCount++
			}
		}
	case StableDiffusionCLIPLRequirementID:
		return stableDiffusionCLIPLRequirementValid(requirement)
	case StableDiffusionVAERequirementID:
		if fields["formats"] != nil {
			allowed["formats"] = struct{}{}
			required["formats"] = struct{}{}
			expectedCount = 2
		} else {
			allowed["compatible_families"] = struct{}{}
			allowed["format"] = struct{}{}
			allowed["tensor_contract"] = struct{}{}
			for _, key := range []string{"compatible_families", "format", "tensor_contract"} {
				required[key] = struct{}{}
			}
			expectedCount = 4
		}
	case StableDiffusionUncondDiffusionRequirementID:
		allowed["model_family"] = struct{}{}
		allowed["artifact_role"] = struct{}{}
		allowed["format"] = struct{}{}
		allowed["gguf_families"] = struct{}{}
		for _, key := range []string{"model_family", "artifact_role", "format", "gguf_families"} {
			required[key] = struct{}{}
		}
		expectedCount = 5
	case StableDiffusionControlNetRequirementID:
		if fields["formats"] != nil {
			allowed["formats"] = struct{}{}
			required["formats"] = struct{}{}
			expectedCount = 2
		} else {
			allowed["format"] = struct{}{}
			allowed["tensor_contract"] = struct{}{}
			for _, key := range []string{"format", "tensor_contract"} {
				required[key] = struct{}{}
			}
			expectedCount = 3
		}
	default:
		return false
	}
	if len(fields) != expectedCount {
		return false
	}
	for key := range required {
		if fields[key] == nil {
			return false
		}
	}
	for key := range fields {
		if _, ok := allowed[key]; !ok {
			return false
		}
	}
	return true
}

func stableDiffusionImageFormatValid(format string, probe []byte) bool {
	if len(probe) > MaxAssetFormatProbeBytes {
		return false
	}
	switch format {
	case "gguf":
		_, err := decodeSDImageGGUFProbe(probe)
		return err == nil
	case "safetensors":
		if len(probe) < 10 {
			return false
		}
		headerLength := binary.LittleEndian.Uint64(probe[:8])
		if headerLength < 2 || headerLength > MaxSafetensorsHeaderBytes || headerLength > uint64(len(probe)-8) {
			return false
		}
		var header map[string]json.RawMessage
		return json.Unmarshal(probe[8:8+headerLength], &header) == nil && len(header) > 0
	default:
		return false
	}
}

func stableDiffusionRequirementConstraintStringsMatch(requirement *LocalCapabilityRequirement, key string, expected []string) bool {
	actual, exists := stableDiffusionRequirementConstraintStrings(requirement, key)
	if len(expected) == 0 {
		return !exists
	}
	return exists && stableDiffusionStringSlicesEqual(actual, expected)
}

func stableDiffusionStringSlicesEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func stableDiffusionAssetKind(value string) runtimev1.LocalAssetKind {
	switch value {
	case "image":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_IMAGE
	case "auxiliary":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY
	case "chat":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT
	case "vae":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VAE
	default:
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED
	}
}

func stableDiffusionRequirementConstraintString(requirement *LocalCapabilityRequirement, key string) (string, bool) {
	if requirement == nil || requirement.GetCompatibilityConstraints() == nil {
		return "", false
	}
	value := requirement.GetCompatibilityConstraints().GetFields()[key]
	if value == nil {
		return "", false
	}
	text, ok := portableStringValue(value)
	if !ok || text == "" || text != strings.TrimSpace(text) {
		return "", false
	}
	return text, true
}

func stableDiffusionRequirementConstraintStrings(requirement *LocalCapabilityRequirement, key string) ([]string, bool) {
	if requirement == nil || requirement.GetCompatibilityConstraints() == nil {
		return nil, false
	}
	value := requirement.GetCompatibilityConstraints().GetFields()[key]
	if value == nil || value.GetListValue() == nil || len(value.GetListValue().GetValues()) == 0 {
		return nil, false
	}
	result := make([]string, 0, len(value.GetListValue().GetValues()))
	for _, item := range value.GetListValue().GetValues() {
		text, ok := portableStringValue(item)
		if !ok || text == "" || text != strings.TrimSpace(text) {
			return nil, false
		}
		result = append(result, text)
	}
	return result, true
}

func (StableDiffusionImageDriver) PlanImageInvocation(input ImageInvocationInput) (*ImageInvocationPlan, error) {
	portable, reason := parseStableDiffusionPortableConfig(input.RecipeID, input.PortableConfig)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion portable config: %s", reason.String()))
	}
	desc := portable.desc
	bindings, orderedIDs, err := exactStableDiffusionInvocationBindings(desc, input.ExactBindings)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	features, reason := normalizedStableDiffusionFeatures(input.SupportedFeatures)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion supported features do not match the portable configuration"))
	}
	caps := stableDiffusionRecipeCapabilitiesFromDescriptor(desc)
	if contains(features, aicapabilities.FeatureInputMask) && !caps.supportsMask {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion recipe does not support input.mask"))
	}
	_, hasControlNet := bindings[StableDiffusionControlNetRequirementID]
	if desc.IsCheckpoint {
		if desc.Verified {
			if hasControlNet != contains(features, aicapabilities.FeatureInputImage) {
				return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion supported features do not match the bound SDXL ControlNet slot"))
			}
		} else if hasControlNet && !contains(features, aicapabilities.FeatureInputImage) {
			return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion ControlNet slot requires input.image feature"))
		}
	} else if desc.Verified && desc.RequiresInputImageFeature != contains(features, aicapabilities.FeatureInputImage) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion supported features do not match the portable configuration"))
	}
	request, err := normalizeStableDiffusionImageRequest(input.Request, input.Inputs, portable, caps, features, hasControlNet)
	if err != nil {
		return nil, err
	}

	modelFiles := make([]InvocationExactBinding, 0, len(orderedIDs))
	for _, requirementID := range orderedIDs {
		modelFiles = append(modelFiles, cloneInvocationExactBindings([]InvocationExactBinding{bindings[requirementID]})[0])
	}
	hasher := sha256.New()
	for _, value := range []string{
		StableDiffusionDriverDialect,
		desc.ModelFamily,
		portable.recipeID,
		strconv.FormatBool(desc.IsCheckpoint),
		strconv.Itoa(portable.execution.threads),
		strconv.FormatFloat(portable.execution.cfgScale, 'g', -1, 64),
		portable.execution.sampler,
		portable.execution.scheduler,
		strconv.FormatBool(portable.execution.diffusionFlashAttention),
		strconv.FormatBool(portable.execution.offloadParamsToCPU),
		strconv.FormatFloat(portable.execution.flowShift, 'g', -1, 64),
		strconv.FormatBool(portable.qwenZeroCondT),
	} {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	for _, requirementID := range orderedIDs {
		binding := bindings[requirementID]
		for _, value := range invocationExactBindingIdentity(binding) {
			_, _ = hasher.Write([]byte(value))
			_, _ = hasher.Write([]byte{0})
		}
	}
	for _, source := range input.ExactDependencySources {
		for _, value := range invocationExactDependencySourceIdentity(source) {
			_, _ = hasher.Write([]byte(value))
			_, _ = hasher.Write([]byte{0})
		}
	}
	load := StableDiffusionCPPLoadPlan{
		checkpoint:              desc.IsCheckpoint,
		recipeID:                portable.recipeID,
		main:                    stableDiffusionImageModelFile(bindings[StableDiffusionMainRequirementID]),
		flowShift:               portable.execution.flowShift,
		qwenImageZeroCondT:      portable.qwenZeroCondT,
		threads:                 portable.execution.threads,
		cfgScale:                portable.execution.cfgScale,
		sampler:                 portable.execution.sampler,
		scheduler:               portable.execution.scheduler,
		diffusionFlashAttention: portable.execution.diffusionFlashAttention,
		offloadParamsToCPU:      portable.execution.offloadParamsToCPU,
	}
	if !desc.IsCheckpoint {
		load.textEncoder = stableDiffusionImageModelFile(bindings[StableDiffusionTextEncoderRequirementID])
		load.vae = stableDiffusionImageModelFile(bindings[StableDiffusionVAERequirementID])
	}
	if binding, ok := bindings[StableDiffusionControlNetRequirementID]; ok {
		value := stableDiffusionImageModelFile(binding)
		load.controlNet = &value
	}
	if binding, ok := bindings[StableDiffusionUncondDiffusionRequirementID]; ok {
		value := stableDiffusionImageModelFile(binding)
		load.uncondDiffusion = &value
	}
	if binding, ok := bindings[StableDiffusionCLIPLRequirementID]; ok {
		value := stableDiffusionImageModelFile(binding)
		load.clipL = &value
	}
	requestFields := stableDiffusionCPPRequestFields{
		prompt: request.prompt, negativePrompt: request.negativePrompt,
		width: request.width, height: request.height, steps: portable.execution.steps,
		cfgScale: portable.execution.cfgScale, seed: request.seed, imageCount: request.imageCount,
		sampler: portable.execution.sampler, scheduler: portable.execution.scheduler,
	}
	var requestPlan ImageRequestPlan
	switch request.kind {
	case stableDiffusionRequestTextToImage:
		requestPlan = StableDiffusionCPPTextToImageRequestPlan{stableDiffusionCPPRequestFields: requestFields}
	case stableDiffusionRequestInstructionEdit:
		editPlan := StableDiffusionCPPInstructionEditRequestPlan{
			stableDiffusionCPPRequestFields: requestFields,
			referenceImages:                 cloneImageResolvedInputs(request.referenceImages),
			initImage:                       cloneImageResolvedInputPtr(request.initImage),
			maskImage:                       cloneImageResolvedInputPtr(request.maskImage),
			controlImages:                   cloneImageResolvedInputs(request.controlImages),
			strength:                        cloneFloat64Ptr(request.strength),
		}
		if editPlan.initImage != nil {
			editPlan.sourceImage = cloneImageResolvedInput(*editPlan.initImage)
		} else if len(editPlan.referenceImages) > 0 {
			editPlan.sourceImage = cloneImageResolvedInput(editPlan.referenceImages[0])
		}
		requestPlan = editPlan
	case stableDiffusionRequestControl:
		controls := cloneImageResolvedInputs(request.controlImages)
		primaryControl := ImageResolvedInput{}
		if len(controls) > 0 {
			primaryControl = cloneImageResolvedInput(controls[0])
		}
		requestPlan = StableDiffusionCPPControlRequestPlan{
			stableDiffusionCPPRequestFields: requestFields,
			controlImage:                    primaryControl,
			controlImages:                   controls,
			controlType:                     request.controlType,
			controlStrength:                 request.controlStrength,
			referenceImages:                 cloneImageResolvedInputs(request.referenceImages),
			initImage:                       cloneImageResolvedInputPtr(request.initImage),
			maskImage:                       cloneImageResolvedInputPtr(request.maskImage),
			strength:                        cloneFloat64Ptr(request.strength),
		}
	default:
		return nil, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("stable-diffusion image recipe request variant is unsupported"))
	}
	return &ImageInvocationPlan{
		processKey:        hex.EncodeToString(hasher.Sum(nil)),
		modelFiles:        modelFiles,
		dependencySources: cloneInvocationExactDependencySources(input.ExactDependencySources),
		loadPlan:          load,
		requestPlan:       requestPlan,
		resultConstraints: StableDiffusionCPPResultConstraints{
			artifactCount: request.imageCount,
			mediaType:     "image/png",
			format:        "png",
			width:         request.width,
			height:        request.height,
		},
		translator: stableDiffusionImageTranslator{},
	}, nil
}

func stableDiffusionImageModelFile(binding InvocationExactBinding) ImageModelFile {
	return ImageModelFile{
		modelAssetID:      binding.ModelAssetID,
		absolutePath:      binding.AbsolutePath,
		verifiedContentID: binding.VerifiedContentID,
		entrySHA256:       binding.EntrySHA256,
	}
}

type stableDiffusionImageTranslator struct{}

func (stableDiffusionImageTranslator) validateImagePlan(plan *ImageInvocationPlan) error {
	if plan == nil || strings.TrimSpace(plan.processKey) == "" || len(plan.modelFiles) < 1 || len(plan.modelFiles) > 5 {
		return fmt.Errorf("stable-diffusion image plan is incomplete")
	}
	load, ok := plan.loadPlan.(StableDiffusionCPPLoadPlan)
	if !ok {
		return fmt.Errorf("stable-diffusion image load variant is unknown")
	}
	request, err := stableDiffusionCPPRequestFieldsFromPlan(plan.requestPlan)
	if err != nil {
		return err
	}
	constraints, ok := plan.resultConstraints.(StableDiffusionCPPResultConstraints)
	if !ok || constraints.artifactCount != request.imageCount || constraints.mediaType != "image/png" || constraints.format != "png" ||
		constraints.width != request.width || constraints.height != request.height {
		return fmt.Errorf("stable-diffusion image result constraints are inconsistent")
	}
	if request.prompt == "" || request.prompt != strings.TrimSpace(request.prompt) ||
		!stableDiffusionDimension(request.width) || !stableDiffusionDimension(request.height) ||
		request.steps < 1 || request.steps > 150 || math.IsNaN(request.cfgScale) || math.IsInf(request.cfgScale, 0) ||
		request.cfgScale < 0 || request.cfgScale > 30 || request.seed < -1 || request.seed > math.MaxInt32 ||
		request.imageCount < 1 || request.imageCount > 4 ||
		(request.sampler != "" && !validStableDiffusionSampler(request.sampler)) ||
		(request.scheduler != "" && !validStableDiffusionScheduler(request.scheduler)) {
		return fmt.Errorf("stable-diffusion image request variant is incomplete")
	}
	if request.seed != -1 {
		if _, err := (stableDiffusionImageTranslator{}).resolveImageArtifactSeed(plan, request.seed, int32(request.imageCount)); err != nil {
			return err
		}
	}
	if load.recipeID == "" || load.recipeID != strings.TrimSpace(load.recipeID) ||
		math.IsNaN(load.flowShift) || math.IsInf(load.flowShift, 0) || load.flowShift < -100 || load.flowShift > 100 ||
		load.threads < 0 || load.threads > 1024 || load.cfgScale != request.cfgScale ||
		load.sampler != request.sampler || load.scheduler != request.scheduler {
		return fmt.Errorf("stable-diffusion image load and request variants are inconsistent")
	}
	desc, hasDesc := LookupSDCppImageDescriptor(load.recipeID)
	if !hasDesc {
		return fmt.Errorf("stable-diffusion image recipe %q is unsupported", load.recipeID)
	}
	if desc.QwenZeroCondT != load.qwenImageZeroCondT ||
		(desc.DefaultExecution.FixedFlowShift && load.flowShift != desc.DefaultExecution.FlowShift) {
		return fmt.Errorf("stable-diffusion image recipe load facts are inconsistent")
	}
	if load.checkpoint != desc.IsCheckpoint {
		return fmt.Errorf("checkpoint image plan mode does not match recipe %q", load.recipeID)
	}
	var files []ImageModelFile
	if load.checkpoint {
		files = []ImageModelFile{load.main}
		if controlNet, present := load.ControlNet(); present {
			if !desc.Capabilities.SupportsControl {
				return fmt.Errorf("ControlNet is not admitted by recipe %q", load.recipeID)
			}
			files = append(files, controlNet)
		}
	} else {
		if _, hasControlNet := load.ControlNet(); hasControlNet {
			return fmt.Errorf("ControlNet is only admitted by checkpoint recipes")
		}
		files = []ImageModelFile{load.main, load.textEncoder, load.vae}
	}
	if clip, exists := load.CLIPL(); exists {
		if desc.CLIPLSlot == nil {
			return fmt.Errorf("CLIP-L is not admitted by this image recipe")
		}
		files = append(files, clip)
	} else if desc.CLIPLSlot != nil {
		return fmt.Errorf("recipe %q requires independent CLIP-L and T5 encoders", load.recipeID)
	}
	if uncond, exists := load.UncondDiffusion(); exists {
		if desc.UncondDiffusionSlot == nil {
			return fmt.Errorf("unconditional diffusion companion is not admitted by recipe %q", load.recipeID)
		}
		files = append(files, uncond)
	} else if desc.UncondDiffusionSlot != nil {
		return fmt.Errorf("recipe %q requires unconditional diffusion companion", load.recipeID)
	}
	if len(files) != len(plan.modelFiles) {
		return fmt.Errorf("stable-diffusion image load content is inconsistent")
	}
	for index, file := range files {
		if file.modelAssetID == "" || file.verifiedContentID == "" || file.entrySHA256 == "" ||
			!filepath.IsAbs(file.absolutePath) || filepath.Clean(file.absolutePath) != file.absolutePath ||
			!canonicalInvocationSHA256(file.verifiedContentID, file.entrySHA256) {
			return fmt.Errorf("stable-diffusion image load content is not exact")
		}
		if file != stableDiffusionImageModelFile(plan.modelFiles[index]) {
			return fmt.Errorf("stable-diffusion image load content does not match custody inputs")
		}
	}
	caps := stableDiffusionRecipeCapabilitiesFromDescriptor(desc)
	if request.imageCount > caps.maxN {
		return fmt.Errorf("stable-diffusion image count %d exceeds recipe maximum %d", request.imageCount, caps.maxN)
	}
	if edit, isEdit := plan.requestPlan.(StableDiffusionCPPInstructionEditRequestPlan); isEdit {
		refs := edit.ReferenceImages()
		initImg, hasInit := edit.InitImage()
		maskImg, hasMask := edit.MaskImage()
		strength, hasStrength := edit.Strength()
		if len(refs) == 0 && !hasInit {
			return fmt.Errorf("stable-diffusion instruction-edit request is incomplete")
		}
		if len(refs) > 0 {
			if load.checkpoint || !caps.supportsReferenceImages {
				return fmt.Errorf("stable-diffusion recipe %q does not admit reference images", load.recipeID)
			}
			for _, ref := range refs {
				if !validStableDiffusionCustodyImageInput(ref, true) {
					return fmt.Errorf("stable-diffusion instruction-edit reference image is incomplete")
				}
			}
		}
		if hasInit {
			if !caps.supportsInitImage || !validStableDiffusionCustodyImageInput(initImg, true) {
				return fmt.Errorf("stable-diffusion init_image input is invalid")
			}
		}
		if hasMask {
			if !caps.supportsMask || !hasInit || !validStableDiffusionCustodyImageInput(maskImg, true) {
				return fmt.Errorf("stable-diffusion mask_image input is invalid")
			}
			if maskImg.Width != initImg.Width || maskImg.Height != initImg.Height {
				return fmt.Errorf("stable-diffusion mask_image dimensions %dx%d do not match init_image dimensions %dx%d", maskImg.Width, maskImg.Height, initImg.Width, initImg.Height)
			}
		}
		if hasStrength {
			if !caps.supportsStrength || math.IsNaN(strength) || math.IsInf(strength, 0) || strength < 0 || strength > 1 {
				return fmt.Errorf("stable-diffusion strength is invalid")
			}
		}
	}
	if control, isControl := plan.requestPlan.(StableDiffusionCPPControlRequestPlan); isControl {
		_, hasControlNet := load.ControlNet()
		controls := control.ControlImages()
		if !load.checkpoint || !hasControlNet || len(controls) != 1 {
			return fmt.Errorf("ControlNet request is incomplete")
		}
		if controls[0].Role != ImageResolvedInputRoleControl || !validStableDiffusionCustodyImageInput(controls[0], false) ||
			controls[0].Width != request.width || controls[0].Height != request.height ||
			!validSDXLControlType(control.controlType) || math.IsNaN(control.controlStrength) || math.IsInf(control.controlStrength, 0) ||
			control.controlStrength < 0 || control.controlStrength > 2 {
			return fmt.Errorf("ControlNet request is incomplete")
		}
		if refs := control.ReferenceImages(); len(refs) > 0 {
			if !caps.supportsReferenceImages {
				return fmt.Errorf("stable-diffusion recipe %q does not admit reference images", load.recipeID)
			}
			for _, ref := range refs {
				if !validStableDiffusionCustodyImageInput(ref, true) {
					return fmt.Errorf("stable-diffusion reference image is incomplete")
				}
			}
		}
		if initImg, hasInit := control.InitImage(); hasInit {
			if !caps.supportsInitImage || !validStableDiffusionCustodyImageInput(initImg, true) {
				return fmt.Errorf("stable-diffusion init_image input is invalid")
			}
		}
		if maskImg, hasMask := control.MaskImage(); hasMask {
			initImg, hasInit := control.InitImage()
			if !caps.supportsMask || !hasInit || !validStableDiffusionCustodyImageInput(maskImg, true) {
				return fmt.Errorf("stable-diffusion mask_image input is invalid")
			}
			if maskImg.Width != initImg.Width || maskImg.Height != initImg.Height {
				return fmt.Errorf("stable-diffusion mask_image dimensions %dx%d do not match init_image dimensions %dx%d", maskImg.Width, maskImg.Height, initImg.Width, initImg.Height)
			}
		}
		if strength, hasStrength := control.Strength(); hasStrength {
			_, hasInit := control.InitImage()
			if !caps.supportsStrength || math.IsNaN(strength) || math.IsInf(strength, 0) || strength < 0 || strength > 1 || (!hasInit && len(control.ReferenceImages()) == 0) {
				return fmt.Errorf("stable-diffusion strength is invalid")
			}
		}
	}
	return nil
}

func validStableDiffusionResolvedInput(input ImageResolvedInput) bool {
	return input.SourceIdentity != "" &&
		input.SourceIdentity == strings.TrimSpace(input.SourceIdentity) &&
		len(input.ImageBytes) > 0
}

const (
	stableDiffusionMaxInputDimension = 1 << 15 // 32768 px per side
	stableDiffusionMaxInputPixels    = 64 << 20
)

func validStableDiffusionCustodyImageInput(input ImageResolvedInput, allowWebP bool) bool {
	if !validStableDiffusionResolvedInput(input) {
		return false
	}
	if input.Width <= 0 || input.Height <= 0 ||
		input.Width > stableDiffusionMaxInputDimension || input.Height > stableDiffusionMaxInputDimension ||
		int64(input.Width)*int64(input.Height) > stableDiffusionMaxInputPixels {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(input.MIMEType)) {
	case "image/png", "image/jpeg":
		return true
	case "image/webp":
		return allowWebP
	default:
		return false
	}
}

func (stableDiffusionImageTranslator) resolveImageArtifactSeed(plan *ImageInvocationPlan, baseSeed int64, index int32) (int64, error) {
	request, err := stableDiffusionCPPRequestFieldsFromPlan(plan.RequestPlan())
	if err != nil {
		return 0, err
	}
	if index < 1 || int(index) > request.imageCount || baseSeed < 0 || baseSeed > math.MaxInt32 {
		return 0, fmt.Errorf("stable-diffusion artifact seed input is invalid")
	}
	seed := baseSeed + int64(index-1)
	if seed < 0 || seed > math.MaxInt32 {
		return 0, fmt.Errorf("stable-diffusion artifact seed overflows signed int32")
	}
	return seed, nil
}

func stableDiffusionCPPRequestFieldsFromPlan(plan ImageRequestPlan) (stableDiffusionCPPRequestFields, error) {
	switch typed := plan.(type) {
	case StableDiffusionCPPTextToImageRequestPlan:
		return typed.stableDiffusionCPPRequestFields, nil
	case StableDiffusionCPPInstructionEditRequestPlan:
		return typed.stableDiffusionCPPRequestFields, nil
	case StableDiffusionCPPControlRequestPlan:
		return typed.stableDiffusionCPPRequestFields, nil
	default:
		return stableDiffusionCPPRequestFields{}, fmt.Errorf("stable-diffusion image request variant is unknown")
	}
}

func (stableDiffusionImageTranslator) translateImageProgress(plan *ImageInvocationPlan, observation ImageBackendProgressObservation) (ImageProgress, error) {
	request, err := stableDiffusionCPPRequestFieldsFromPlan(plan.RequestPlan())
	if err != nil {
		return ImageProgress{}, err
	}
	if observation.CurrentStep <= 0 || observation.TotalSteps != int32(request.steps) || observation.CurrentStep > observation.TotalSteps ||
		observation.ProgressPercent < 0 || observation.ProgressPercent > 100 {
		return ImageProgress{}, fmt.Errorf("stable-diffusion backend progress is invalid")
	}
	expectedPercent := int32((int64(observation.CurrentStep) * 100) / int64(observation.TotalSteps))
	if observation.ProgressPercent != expectedPercent {
		return ImageProgress{}, fmt.Errorf("stable-diffusion backend progress percent is inconsistent")
	}
	return ImageProgress(observation), nil
}

func (stableDiffusionImageTranslator) translateImageArtifact(plan *ImageInvocationPlan, observation ImageBackendArtifactObservation) (ImageArtifact, error) {
	constraints, ok := plan.ResultConstraints().(StableDiffusionCPPResultConstraints)
	if !ok {
		return ImageArtifact{}, fmt.Errorf("stable-diffusion result constraints are unavailable")
	}
	if observation.Index < 1 || int(observation.Index) > constraints.artifactCount || len(observation.Payload) == 0 ||
		observation.Seed < 0 || observation.Seed > math.MaxInt32 ||
		observation.Format != constraints.format || observation.Width != constraints.width || observation.Height != constraints.height {
		return ImageArtifact{}, fmt.Errorf("stable-diffusion backend artifact violates result constraints")
	}
	return ImageArtifact{Index: observation.Index, Seed: observation.Seed, Payload: append([]byte(nil), observation.Payload...), MediaType: constraints.mediaType}, nil
}

func (stableDiffusionImageTranslator) translateImageFailure(stage ImageBackendFailureStage, err error) error {
	if err == nil {
		return fmt.Errorf("stable-diffusion backend %s failed without an error", stage)
	}
	switch stage {
	case ImageBackendFailureLoad, ImageBackendFailureProgress, ImageBackendFailureGenerate, ImageBackendFailureResult:
		return fmt.Errorf("stable-diffusion backend %s: %w", stage, err)
	default:
		return fmt.Errorf("stable-diffusion backend failure stage is unknown: %w", err)
	}
}

func exactStableDiffusionInvocationBindings(
	desc SDCppImageDescriptor,
	values []InvocationExactBinding,
) (map[string]InvocationExactBinding, []string, error) {
	var required []string
	allowed := map[string]struct{}{}
	if desc.IsCheckpoint {
		required = []string{StableDiffusionMainRequirementID}
		allowed[StableDiffusionMainRequirementID] = struct{}{}
		if desc.ControlNetSlot != nil {
			allowed[StableDiffusionControlNetRequirementID] = struct{}{}
		}
	} else {
		required = []string{
			StableDiffusionMainRequirementID,
			StableDiffusionTextEncoderRequirementID,
			StableDiffusionVAERequirementID,
		}
		if desc.CLIPLSlot != nil {
			required = append(required, StableDiffusionCLIPLRequirementID)
		}
		if desc.UncondDiffusionSlot != nil {
			required = append(required, StableDiffusionUncondDiffusionRequirementID)
		}
		for _, requirementID := range required {
			allowed[requirementID] = struct{}{}
		}
	}
	bindings := make(map[string]InvocationExactBinding, len(values))
	for _, binding := range values {
		requirementID := strings.TrimSpace(binding.RequirementID)
		if requirementID != binding.RequirementID {
			return nil, nil, fmt.Errorf("stable-diffusion invocation contains a non-canonical requirement %q", binding.RequirementID)
		}
		if _, ok := allowed[requirementID]; !ok {
			return nil, nil, fmt.Errorf("stable-diffusion invocation contains an unknown requirement %q", binding.RequirementID)
		}
		if _, exists := bindings[requirementID]; exists {
			return nil, nil, fmt.Errorf("stable-diffusion invocation contains duplicate requirement %q", requirementID)
		}
		if binding.ModelAssetID == "" || binding.ModelAssetID != strings.TrimSpace(binding.ModelAssetID) ||
			binding.VerifiedContentID == "" || binding.VerifiedContentID != strings.TrimSpace(binding.VerifiedContentID) ||
			binding.EntrySHA256 == "" || binding.EntrySHA256 != strings.TrimSpace(binding.EntrySHA256) ||
			!canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) ||
			!filepath.IsAbs(binding.AbsolutePath) || filepath.Clean(binding.AbsolutePath) != binding.AbsolutePath {
			return nil, nil, fmt.Errorf("stable-diffusion invocation requirement %q is not an exact absolute binding", requirementID)
		}
		bindings[requirementID] = cloneInvocationExactBindings([]InvocationExactBinding{binding})[0]
	}
	ordered := make([]string, 0, len(bindings))
	for _, requirementID := range required {
		if _, exists := bindings[requirementID]; !exists {
			return nil, nil, fmt.Errorf("stable-diffusion invocation requirement %q is required", requirementID)
		}
		ordered = append(ordered, requirementID)
	}
	if desc.IsCheckpoint {
		if _, exists := bindings[StableDiffusionControlNetRequirementID]; exists {
			ordered = append(ordered, StableDiffusionControlNetRequirementID)
		}
	}
	if len(bindings) != len(ordered) {
		return nil, nil, fmt.Errorf("stable-diffusion invocation contains ambiguous bindings")
	}
	return bindings, ordered, nil
}

type stableDiffusionRequestKind uint8

const (
	stableDiffusionRequestTextToImage stableDiffusionRequestKind = iota + 1
	stableDiffusionRequestInstructionEdit
	stableDiffusionRequestControl
)

type normalizedStableDiffusionImageRequest struct {
	kind            stableDiffusionRequestKind
	prompt          string
	negativePrompt  string
	referenceImages []ImageResolvedInput
	initImage       *ImageResolvedInput
	maskImage       *ImageResolvedInput
	controlImages   []ImageResolvedInput
	controlType     string
	controlStrength float64
	strength        *float64
	width           int
	height          int
	seed            int64
	imageCount      int
}

func normalizeStableDiffusionImageRequest(
	spec *runtimev1.ImageGenerateScenarioSpec,
	inputs []ImageResolvedInput,
	portable stableDiffusionPortableConfig,
	caps stableDiffusionRecipeCapabilities,
	features []string,
	hasControlNet bool,
) (normalizedStableDiffusionImageRequest, error) {
	if spec == nil {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate request is required"))
	}
	prompt := strings.TrimSpace(spec.GetPrompt())
	if prompt == "" {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate prompt is required"))
	}
	imageCount := 1
	if spec.N != nil {
		imageCount = int(spec.GetN())
		if imageCount < 1 || imageCount > 4 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidOption, fmt.Errorf("image.generate image count is outside the supported range"))
		}
		if imageCount > caps.maxN {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected image recipe supports at most %d output(s) per request", caps.maxN))
		}
	}
	width := portable.execution.width
	height := portable.execution.height
	if size := strings.TrimSpace(spec.GetSize()); size != "" {
		var ok bool
		width, height, ok = parseStableDiffusionSize(size)
		if !ok {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidOption, fmt.Errorf("image.generate size must be WIDTHxHEIGHT with multiples of eight from 64 through 4096"))
		}
	}
	if caps.dimensionAlignment > 8 && (width%caps.dimensionAlignment != 0 || height%caps.dimensionAlignment != 0) {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidOption, fmt.Errorf("selected image recipe requires width and height divisible by %d", caps.dimensionAlignment))
	}
	if strings.TrimSpace(spec.GetAspectRatio()) != "" || strings.TrimSpace(spec.GetQuality()) != "" || strings.TrimSpace(spec.GetStyle()) != "" {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion invocation does not support aspect_ratio, quality, or style"))
	}
	if format := strings.ToLower(strings.TrimSpace(spec.GetOutputFormat())); format != "" && format != "png" {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected local image recipe only supports png output_format, got %q", spec.GetOutputFormat()))
	}
	if spec.GetComplexity() != "" || len(ImageSpecMarkupInputs(spec)) > 0 || spec.FrameCount != nil || spec.FrameDurationMs != nil {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected local image recipe does not admit these render controls"))
	}
	// Custody boundary: drivers never accept unresolved raw mask/reference paths,
	// URLs, or artifact IDs; all media inputs must enter via L1 resolved Inputs.
	if len(ImageSpecMaskInputs(spec)) > 0 {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion driver requires resolved mask bytes via L1 custody"))
	}
	if len(ImageSpecReferenceInputs(spec)) > 0 {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion driver requires resolved reference image bytes via L1 custody"))
	}

	referenceInputs := make([]ImageResolvedInput, 0, len(inputs))
	initInputs := make([]ImageResolvedInput, 0, 1)
	controlInputs := make([]ImageResolvedInput, 0, 1)
	maskInputs := make([]ImageResolvedInput, 0, 1)
	for _, input := range inputs {
		switch input.Role {
		case ImageResolvedInputRoleReference, ImageResolvedInputRoleSource:
			referenceInputs = append(referenceInputs, input)
		case ImageResolvedInputRoleInit:
			initInputs = append(initInputs, input)
		case ImageResolvedInputRoleControl:
			controlInputs = append(controlInputs, input)
		case ImageResolvedInputRoleMask:
			maskInputs = append(maskInputs, input)
		default:
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate resolved input role is invalid"))
		}
	}

	negativePrompt := strings.TrimSpace(spec.GetNegativePrompt())
	if negativePrompt != "" && !caps.supportsNegativePrompt {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected image recipe does not admit negative_prompt"))
	}

	if len(referenceInputs) > 0 {
		if !caps.supportsReferenceImages {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected image recipe does not admit input.image reference images"))
		}
		if !contains(features, aicapabilities.FeatureInputImage) {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("image.generate input.image is not declared by this configuration"))
		}
		for i, ref := range referenceInputs {
			if !validStableDiffusionCustodyImageInput(ref, true) {
				return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate resolved reference input is invalid"))
			}
			referenceInputs[i] = cloneImageResolvedInput(ref)
		}
	}

	var initImage *ImageResolvedInput
	if len(initInputs) > 0 {
		if !caps.supportsInitImage {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected image recipe does not admit init_image"))
		}
		if len(initInputs) > 1 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion supports at most one init_image"))
		}
		if !validStableDiffusionCustodyImageInput(initInputs[0], true) {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate resolved init_image is invalid"))
		}
		cloned := cloneImageResolvedInput(initInputs[0])
		initImage = &cloned
	}

	if caps.requiresReferenceOrInit && len(referenceInputs) == 0 && initImage == nil {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected edit recipe requires at least one reference or init image"))
	}

	var maskImage *ImageResolvedInput
	if len(maskInputs) > 0 {
		if !caps.supportsMask {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected stable-diffusion recipe does not admit a mask"))
		}
		if !contains(features, aicapabilities.FeatureInputMask) {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("image.generate input.mask is not declared by this configuration"))
		}
		if len(maskInputs) > 1 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion supports at most one mask_image"))
		}
		if initImage == nil {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate mask_image requires a source init_image"))
		}
		if !validStableDiffusionCustodyImageInput(maskInputs[0], true) {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate resolved mask_image is invalid"))
		}
		if maskInputs[0].Width != initImage.Width || maskInputs[0].Height != initImage.Height {
			return normalizedStableDiffusionImageRequest{}, invocationError(
				InvocationFailureInvalidRequest,
				fmt.Errorf("image.generate mask_image dimensions %dx%d must match init_image dimensions %dx%d", maskInputs[0].Width, maskInputs[0].Height, initImage.Width, initImage.Height),
			)
		}
		cloned := cloneImageResolvedInput(maskInputs[0])
		maskImage = &cloned
	}

	var strength *float64
	if spec.Strength != nil {
		if !caps.supportsStrength {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected stable-diffusion recipe does not admit strength"))
		}
		value := float64(spec.GetStrength())
		if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 1 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidOption, fmt.Errorf("image.generate strength must be finite and within [0, 1]"))
		}
		if len(referenceInputs) == 0 && initImage == nil {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate strength requires at least one reference or init image"))
		}
		strength = &value
	}

	var controlImages []ImageResolvedInput
	controlType := ""
	controlStrength := float64(0)
	specControls := ImageSpecControlInputs(spec)
	if len(specControls) > 0 || len(controlInputs) > 0 {
		if !caps.supportsControl {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("selected local image recipe does not admit control_image"))
		}
		if !contains(features, aicapabilities.FeatureInputImage) || !hasControlNet {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("control_image requires the optional companion.controlnet binding"))
		}
		if len(controlInputs) == 0 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("ControlNet requires one captured control image"))
		}
		if len(controlInputs) > 1 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion.cpp ControlNet supports at most one control image"))
		}
		controlImage := cloneImageResolvedInput(controlInputs[0])
		if !validStableDiffusionCustodyImageInput(controlImage, false) || controlImage.Width != width || controlImage.Height != height {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("control map must be PNG or JPEG with the requested canvas dimensions"))
		}
		controlType = strings.ToLower(strings.TrimSpace(controlImage.ControlType))
		if controlType == "" && len(specControls) > 0 && specControls[0].GetAttributes() != nil {
			controlType = strings.TrimPrefix(strings.ToLower(specControls[0].GetAttributes().GetControlType().String()), "image_control_type_")
		}
		controlStrength = 1
		if controlImage.ControlStrength != nil {
			controlStrength = *controlImage.ControlStrength
		} else if len(specControls) > 0 && specControls[0].GetAttributes() != nil && specControls[0].GetAttributes().Strength != nil {
			controlStrength = float64(specControls[0].GetAttributes().GetStrength())
		}
		if !validSDXLControlType(controlType) || math.IsNaN(controlStrength) || math.IsInf(controlStrength, 0) || controlStrength < 0 || controlStrength > 2 {
			return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("control map type or strength is invalid"))
		}
		cs := controlStrength
		controlImage.ControlType = controlType
		controlImage.ControlStrength = &cs
		controlImages = []ImageResolvedInput{controlImage}
	}

	kind := stableDiffusionRequestTextToImage
	switch {
	case len(controlImages) > 0:
		kind = stableDiffusionRequestControl
	case len(referenceInputs) > 0 || initImage != nil:
		kind = stableDiffusionRequestInstructionEdit
	}

	seed := portable.execution.seed
	if spec.Seed != nil {
		seed = spec.GetSeed()
	}
	if seed < -1 || seed > math.MaxInt32 {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate seed is outside the supported random-or-nonnegative signed-int32 range"))
	}
	if seed != -1 && seed+int64(imageCount-1) > math.MaxInt32 {
		return normalizedStableDiffusionImageRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("image.generate batch seed progression overflows the stable-diffusion.cpp signed-int32 range"))
	}
	return normalizedStableDiffusionImageRequest{
		kind:            kind,
		prompt:          prompt,
		negativePrompt:  negativePrompt,
		referenceImages: cloneImageResolvedInputs(referenceInputs),
		initImage:       initImage,
		maskImage:       maskImage,
		controlImages:   controlImages,
		controlType:     controlType,
		controlStrength: controlStrength,
		strength:        strength,
		width:           width,
		height:          height,
		seed:            seed,
		imageCount:      imageCount,
	}, nil
}

func cloneImageResolvedInput(input ImageResolvedInput) ImageResolvedInput {
	input.ImageBytes = append([]byte(nil), input.ImageBytes...)
	input.ControlStrength = cloneFloat64Ptr(input.ControlStrength)
	return input
}

func cloneImageResolvedInputPtr(input *ImageResolvedInput) *ImageResolvedInput {
	if input == nil {
		return nil
	}
	cloned := cloneImageResolvedInput(*input)
	return &cloned
}

func cloneImageResolvedInputs(inputs []ImageResolvedInput) []ImageResolvedInput {
	if len(inputs) == 0 {
		return nil
	}
	cloned := make([]ImageResolvedInput, len(inputs))
	for i, item := range inputs {
		cloned[i] = cloneImageResolvedInput(item)
	}
	return cloned
}

func cloneFloat64Ptr(value *float64) *float64 {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func parseStableDiffusionSize(value string) (int, int, bool) {
	left, right, ok := strings.Cut(strings.ToLower(strings.TrimSpace(value)), "x")
	if !ok || left == "" || right == "" || strings.Contains(right, "x") {
		return 0, 0, false
	}
	width, widthErr := strconv.Atoi(left)
	height, heightErr := strconv.Atoi(right)
	if widthErr != nil || heightErr != nil || !stableDiffusionDimension(width) || !stableDiffusionDimension(height) {
		return 0, 0, false
	}
	return width, height, true
}

// StableDiffusionImageSizeSupported reports whether value is an exact size
// admitted by the stable-diffusion.cpp Local Driver.
func StableDiffusionImageSizeSupported(value string) bool {
	_, _, ok := parseStableDiffusionSize(value)
	return ok
}

func stableDiffusionDimension(value int) bool {
	return value >= 64 && value <= 4096 && value%8 == 0
}

func parseStableDiffusionPortableConfig(recipeID string, value *structpb.Struct) (stableDiffusionPortableConfig, runtimev1.LocalCapabilityReason) {
	desc, ok := LookupSDCppImageDescriptor(recipeID)
	if !ok {
		return stableDiffusionPortableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if value == nil {
		value = &structpb.Struct{}
	}
	fields := value.GetFields()
	for key := range fields {
		if key != "executionOptions" {
			return stableDiffusionPortableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	defaults := desc.DefaultExecution
	result := stableDiffusionPortableConfig{
		desc:          desc,
		recipeID:      desc.RecipeID,
		qwenZeroCondT: desc.QwenZeroCondT,
		execution: stableDiffusionExecutionOptions{
			steps:                   defaults.Steps,
			cfgScale:                defaults.CFGScale,
			width:                   defaults.Width,
			height:                  defaults.Height,
			seed:                    defaults.Seed,
			sampler:                 defaults.Sampler,
			scheduler:               defaults.Scheduler,
			flowShift:               defaults.FlowShift,
			diffusionFlashAttention: defaults.DiffusionFlashAttention,
			offloadParamsToCPU:      defaults.OffloadParamsToCPU,
		},
	}
	var reason runtimev1.LocalCapabilityReason
	if result.execution, reason = stableDiffusionExecutionOptionsFromValue(fields["executionOptions"], result.execution); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return stableDiffusionPortableConfig{}, reason
	}
	if defaults.LockedExecution {
		options := result.execution
		if options.steps != defaults.Steps || options.cfgScale != defaults.CFGScale ||
			options.sampler != defaults.Sampler || options.scheduler != defaults.Scheduler {
			return stableDiffusionPortableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	if align := desc.Capabilities.DimensionAlignment; align > 8 {
		if result.execution.width%align != 0 || result.execution.height%align != 0 {
			return stableDiffusionPortableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func stableDiffusionExecutionOptionsFromValue(
	value *structpb.Value,
	defaults stableDiffusionExecutionOptions,
) (stableDiffusionExecutionOptions, runtimev1.LocalCapabilityReason) {
	if value == nil {
		return defaults, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
	}
	object := value.GetStructValue()
	if object == nil {
		return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	fields := object.GetFields()
	for key := range fields {
		switch key {
		case "steps", "cfgScale", "width", "height", "seed", "sampler", "scheduler", "threads", "diffusionFlashAttention", "offloadParamsToCPU":
		default:
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	result := defaults
	if field := fields["steps"]; field != nil {
		value, ok := stableDiffusionInteger(field, 1, 150)
		if !ok {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.steps = int(value)
	}
	if field := fields["cfgScale"]; field != nil {
		if _, ok := field.Kind.(*structpb.Value_NumberValue); !ok {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.cfgScale = field.GetNumberValue()
		if math.IsNaN(result.cfgScale) || math.IsInf(result.cfgScale, 0) || result.cfgScale < 0 || result.cfgScale > 30 {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	for key, target := range map[string]*int{"width": &result.width, "height": &result.height} {
		if field := fields[key]; field != nil {
			value, ok := stableDiffusionInteger(field, 64, 4096)
			if !ok || !stableDiffusionDimension(int(value)) {
				return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
			}
			*target = int(value)
		}
	}
	if field := fields["seed"]; field != nil {
		value, ok := stableDiffusionInteger(field, -1, math.MaxInt32)
		if !ok {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.seed = value
	}
	if field := fields["sampler"]; field != nil {
		text, ok := portableStringValue(field)
		if !ok || !validStableDiffusionSampler(text) {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.sampler = text
	}
	if field := fields["scheduler"]; field != nil {
		text, ok := portableStringValue(field)
		if !ok || !validStableDiffusionScheduler(text) {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.scheduler = text
	}
	if field := fields["threads"]; field != nil {
		value, ok := stableDiffusionInteger(field, 1, 1024)
		if !ok {
			return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.threads = int(value)
	}
	for key, target := range map[string]*bool{
		"diffusionFlashAttention": &result.diffusionFlashAttention,
		"offloadParamsToCPU":      &result.offloadParamsToCPU,
	} {
		if field := fields[key]; field != nil {
			if _, ok := field.Kind.(*structpb.Value_BoolValue); !ok {
				return stableDiffusionExecutionOptions{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
			}
			*target = field.GetBoolValue()
		}
	}
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func stableDiffusionInteger(value *structpb.Value, minimum, maximum int64) (int64, bool) {
	if value == nil {
		return 0, false
	}
	if _, ok := value.Kind.(*structpb.Value_NumberValue); !ok {
		return 0, false
	}
	number := value.GetNumberValue()
	if math.IsNaN(number) || math.IsInf(number, 0) || math.Trunc(number) != number || number < float64(minimum) || number > float64(maximum) {
		return 0, false
	}
	return int64(number), true
}

// Pinned stable-diffusion.cpp master-1147-3b0426f sampling methods and sigma
// schedulers (verified via sd-server --help and examples/common/common.cpp).
// Rejecting unknown values at portable-config validation prevents sd-server
// from silently falling back to model defaults and freezing an unhonored option.
func validStableDiffusionSampler(value string) bool {
	switch value {
	case "euler", "euler_a", "heun", "dpm2", "dpm++2s_a", "dpm++2m", "dpm++2mv2",
		"ipndm", "ipndm_v", "lcm", "ddim_trailing", "tcd", "res_multistep", "res_2s",
		"er_sde", "euler_cfg_pp", "euler_a_cfg_pp", "euler_ge", "dpm++2m_sde",
		"dpm++2m_sde_bt", "lms":
		return true
	default:
		return false
	}
}

func validStableDiffusionScheduler(value string) bool {
	switch value {
	case "discrete", "normal", "karras", "exponential", "ays", "gits",
		"sgm_uniform", "simple", "smoothstep", "kl_optimal", "lcm", "bong_tangent",
		"ltx2", "logit_normal", "flux2", "flux", "beta", "llada_image":
		return true
	default:
		return false
	}
}

func stableDiffusionOptionToken(value string) bool {
	if value == "" || value != strings.TrimSpace(value) || len(value) > 64 {
		return false
	}
	for _, character := range value {
		if character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' ||
			character >= '0' && character <= '9' || strings.ContainsRune("+_.-", character) {
			continue
		}
		return false
	}
	return true
}

func normalizedStableDiffusionFeatures(features []string) ([]string, runtimev1.LocalCapabilityReason) {
	set := make(map[string]struct{}, len(features))
	for _, feature := range features {
		feature = strings.TrimSpace(feature)
		if feature != aicapabilities.FeatureInputImage && feature != aicapabilities.FeatureInputMask {
			return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
		}
		set[feature] = struct{}{}
	}
	result := make([]string, 0, len(set))
	for feature := range set {
		result = append(result, feature)
	}
	sort.Strings(result)
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
