package capabilitydriver

import (
	"fmt"
	"io"
	"path/filepath"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

// @nimi-authority: rule.nimi.runtime.local-compute.face-swap-video-driver
const (
	VideoFaceSwapContract            = "video.face_swap"
	InsightFaceVideoImplementationID = "local.video.face-swap.insightface"
	InsightFaceVideoDriverDialect    = "insightface/video-face-swap/v1"
	InsightFaceVideoRecipeID         = "insightface.video-face-swap.v1"
)

// The independent video Driver shares the exact ONNX Model Contract only.
type InsightFaceVideoDriver struct{ InsightFaceImageDriver }

var (
	_ CapabilityProfileProjector      = InsightFaceVideoDriver{}
	_ RecipeCatalogDriver             = InsightFaceVideoDriver{}
	_ ModelAssetStructuredProbeDriver = InsightFaceVideoDriver{}
)

func (InsightFaceVideoDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != VideoFaceSwapContract {
		return nil
	}
	return []RecipeDescriptor{{
		RecipeID:           InsightFaceVideoRecipeID,
		RecipeRevision:     "1",
		CapabilityContract: capabilityContract,
		Title:              "Video face replacement",
		Identity:           identity,
		SlotDisplayLabels: map[string]string{
			FaceDetectorSlot:   "Face detector",
			FaceRecognizerSlot: "Face identity encoder",
			FaceSwapperSlot:    "Face replacement model",
		},
	}}
}

func (InsightFaceVideoDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != VideoFaceSwapContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && recipeID != InsightFaceVideoRecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.PortableConfig.GetFields()) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	maxOne := uint32(1)
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "insightface.onnx",
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleSource,
				MediaKind:         MediaKindVideo,
				MinItems:          1,
				MaxItems:          &maxOne,
				AcceptedMIMETypes: []string{"video/mp4", "video/webm", "video/quicktime"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
			{
				Role:              MediaInputRoleIdentity,
				MediaKind:         MediaKindImage,
				MinItems:          1,
				MaxItems:          &maxOne,
				AcceptedMIMETypes: []string{"image/png", "image/jpeg", "image/webp"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, FaceDetectorSlot, FaceRecognizerSlot, FaceSwapperSlot) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver InsightFaceVideoDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platform != "windows/amd64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return driver.ProjectRecipe(recipe, options, features)
}

func (driver InsightFaceVideoDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return driver.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (InsightFaceVideoDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipe != InsightFaceVideoRecipeID || len(options.GetFields()) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	return insightFaceModelRequirements(InsightFaceVideoDriverDialect), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (InsightFaceVideoDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != InsightFaceVideoRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (InsightFaceVideoDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if !input.Entry {
		return nil, nil
	}
	if input.RecipeID != InsightFaceVideoRecipeID || filepath.Ext(input.RelativePath) != ".onnx" {
		return nil, fmt.Errorf("video face replacement requires an ONNX model entry")
	}
	return probeONNXModel(source, size)
}

func (driver InsightFaceVideoDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != InsightFaceVideoRecipeID {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	input.RecipeID = InsightFaceRecipeID
	return driver.InsightFaceImageDriver.ProjectModelAssetBinding(input)
}

type VideoFaceSwapInvocationPlan struct {
	Models         FaceSwapModelPlan
	ReferenceImage []byte
	TargetVideo    []byte
	NoFacePolicy   string
}

func (InsightFaceVideoDriver) PlanVideoFaceSwapSession(platform, recipe string, reference []byte, bindings []InvocationExactBinding, dependencies []InvocationExactDependencySource) (FaceSwapModelPlan, error) {
	if platform != "windows/amd64" || recipe != InsightFaceVideoRecipeID || len(reference) == 0 {
		return FaceSwapModelPlan{}, fmt.Errorf("video Session requires its exact supported model and reference composition")
	}
	return planFaceSwapModels(bindings, dependencies)
}

func (InsightFaceVideoDriver) PlanVideoFaceSwapInvocation(platform, recipe string, reference, target []byte, noFacePolicy string, bindings []InvocationExactBinding, dependencies []InvocationExactDependencySource) (*VideoFaceSwapInvocationPlan, error) {
	if platform != "windows/amd64" || recipe != InsightFaceVideoRecipeID || len(reference) == 0 || len(target) == 0 || (noFacePolicy != "fail" && noFacePolicy != "preserve_frame") {
		return nil, fmt.Errorf("video face replacement has an unsupported host or incomplete captured inputs")
	}
	models, err := planFaceSwapModels(bindings, dependencies)
	if err != nil {
		return nil, err
	}
	return &VideoFaceSwapInvocationPlan{Models: models, ReferenceImage: append([]byte(nil), reference...), TargetVideo: append([]byte(nil), target...), NoFacePolicy: noFacePolicy}, nil
}
