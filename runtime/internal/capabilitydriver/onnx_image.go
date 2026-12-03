package capabilitydriver

import (
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	HandLandmarksContract   = "vision.hand_landmarks"
	MaterialNormalsContract = "image.normal_map"
)

type ONNXImageDriver struct{ Hand bool }
type imageModelSlot struct{ id, family string }

func (d ONNXImageDriver) Identity() Identity {
	if d.Hand {
		return Identity{ImplementationID: "local.vision.hand-landmarks.mediapipe.onnx-cpu", DriverID: "nimi.runtime.driver.onnxruntime.hands", DriverDialect: "onnxruntime/mediapipe/hand-landmarks/v1"}
	}
	return Identity{ImplementationID: "local.image.normal-map.deepbump.onnx-cpu", DriverID: "nimi.runtime.driver.onnxruntime.normals", DriverDialect: "onnxruntime/deepbump/normal-map/v1"}
}
func (d ONNXImageDriver) recipe() string {
	if d.Hand {
		return "mediapipe-hands.onnx-cpu.v1"
	}
	return "deepbump.onnx-cpu.v1"
}
func (d ONNXImageDriver) slots() []imageModelSlot {
	if d.Hand {
		return []imageModelSlot{{"vision.palms", "mediapipe-palm"}, {"vision.hands", "mediapipe-hand"}}
	}
	return []imageModelSlot{{"image.normals", "deepbump"}}
}
func (d ONNXImageDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != d.recipe() {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d ONNXImageDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}
func (d ONNXImageDriver) Interpret(input InterpretInput) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != d.recipe() || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	var out []*runtimev1.LocalCapabilityRequirement
	for _, slot := range d.slots() {
		role := runtimev1.LocalCapabilityRequirementRole_LOCAL_CAPABILITY_REQUIREMENT_ROLE_MAIN
		if slot.id == "vision.palms" {
			role = runtimev1.LocalCapabilityRequirementRole_LOCAL_CAPABILITY_REQUIREMENT_ROLE_COMPANION
		}
		constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "vision", "model_family": slot.family, "artifact_role": "vision_model", "format": "onnx"})
		out = append(out, &runtimev1.LocalCapabilityRequirement{RequirementId: slot.id, Role: role, Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED, ResourceKind: "vision", Policy: runtimev1.LocalCapabilityRequirementPolicy_LOCAL_CAPABILITY_REQUIREMENT_POLICY_SUBSTITUTABLE, CompatibilityConstraints: constraints, DisplayLabel: slot.family})
	}
	return out, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d ONNXImageDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}
func (d ONNXImageDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}
func (d ONNXImageDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if strings.EqualFold(filepath.Ext(input.RelativePath), ".onnx") {
		return MaxAssetFormatProbeBytes
	}
	return 4
}
func (d ONNXImageDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, src io.ReaderAt, size int64) ([]byte, error) {
	if !strings.EqualFold(filepath.Ext(input.RelativePath), ".onnx") {
		return nil, nil
	}
	return probeONNXModel(src, size)
}
func imageGraphMatches(family string, model onnxModel) bool {
	if len(model.Inputs) != 1 || model.Inputs[0].Type != 1 {
		return false
	}
	input := model.Inputs[0]
	has := func(name string, shape []int64) bool {
		return slices.ContainsFunc(model.Outputs, func(t onnxTensor) bool { return t.Name == name && t.Type == 1 && slices.Equal(t.Shape, shape) })
	}
	switch family {
	case "deepbump":
		return input.Name == "input" && slices.Equal(input.Shape, []int64{1, 1, 256, 256}) && len(model.Outputs) == 1 && model.Outputs[0].Type == 1 && slices.Equal(model.Outputs[0].Shape, []int64{1, 3, 256, 256})
	case "mediapipe-palm":
		return input.Name == "input_1" && slices.Equal(input.Shape, []int64{1, 192, 192, 3}) && has("Identity", []int64{1, 2016, 18}) && has("Identity_1", []int64{1, 2016, 1})
	case "mediapipe-hand":
		return input.Name == "input_1" && slices.Equal(input.Shape, []int64{1, 224, 224, 3}) && has("Identity", []int64{1, 63}) && has("Identity_1", []int64{1, 1})
	default:
		return false
	}
}
func (d ONNXImageDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if input.RecipeID != d.recipe() || input.Binding == nil {
		return ModelAssetBindingProjection{}, invalid
	}
	file, ok := basicPitchUniqueONNXFileFact(input)
	if !ok {
		return ModelAssetBindingProjection{}, invalid
	}
	for _, slot := range d.slots() {
		if slot.id == input.Requirement.GetRequirementId() {
			return validatedModelAssetBindingProjection(input, ModelAssetDescriptor{Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VISION, Family: slot.family, Engine: "onnxruntime", ArtifactRoles: []string{"vision_model"}, FormatProbe: file.FormatProbe}, 0, d.ValidateBinding)
		}
	}
	return ModelAssetBindingProjection{}, invalid
}
func (d ONNXImageDriver) ValidateBinding(req *runtimev1.LocalCapabilityRequirement, b *runtimev1.ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if req.GetRequirementId() != b.GetRequirementId() || b.GetModelAssetId() == "" || b.GetModelAssetId() != asset.ModelAssetID || b.GetVerifiedContentId() == "" || b.GetVerifiedContentId() != asset.VerifiedContentID || b.GetEntrySha256() == "" || b.GetEntrySha256() != asset.EntrySHA256 || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VISION || asset.Engine != "onnxruntime" {
		return invalid
	}
	var model onnxModel
	if json.Unmarshal(asset.FormatProbe, &model) != nil {
		return invalid
	}
	for _, slot := range d.slots() {
		if slot.id == req.GetRequirementId() && slot.family == asset.Family && imageGraphMatches(slot.family, model) {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
		}
	}
	return invalid
}
func (d ONNXImageDriver) ValidateCombination(reqs []*runtimev1.LocalCapabilityRequirement, bs []*runtimev1.ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	slots := d.slots()
	if len(reqs) != len(slots) || len(bs) != len(slots) || len(assets) != len(slots) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	for i, slot := range slots {
		if reqs[i].GetRequirementId() != slot.id {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if reason := d.ValidateBinding(reqs[i], bs[i], assets[i]); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return reason
		}
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

type ONNXImagePlan struct {
	Driver          ONNXImageDriver
	ImageArtifactID string
	Source          []byte
	Spec            *runtimev1.NormalMapScenarioSpec
	Models          []string
	Bindings        []InvocationExactBinding
	ORT             *ONNXRuntimeInvocationPlan
}

func (d ONNXImageDriver) Plan(recipe, platform, artifactID string, spec *runtimev1.NormalMapScenarioSpec, source []byte, bindings []InvocationExactBinding, deps []InvocationExactDependencySource) (*ONNXImagePlan, error) {
	slots := d.slots()
	if recipe != d.recipe() || len(bindings) != len(slots) || len(source) == 0 || len(source) > 32<<20 || artifactID == "" || d.Hand != (spec == nil) {
		return nil, fmt.Errorf("invalid image analysis inputs")
	}
	plan := &ONNXImagePlan{Driver: d, ImageArtifactID: artifactID, Source: source, Spec: spec, Bindings: bindings}
	for _, slot := range slots {
		idx := slices.IndexFunc(bindings, func(b InvocationExactBinding) bool { return b.RequirementID == slot.id })
		if idx < 0 || bindings[idx].VerifiedContentID == "" || bindings[idx].EntrySHA256 == "" {
			return nil, fmt.Errorf("missing verified model for %s", slot.id)
		}
		model, err := basicPitchResolveONNXModelPath(bindings[idx])
		if err != nil {
			return nil, err
		}
		plan.Models = append(plan.Models, model)
	}
	for _, dep := range deps {
		if dep.DependencyFamily != BasicPitchONNXRuntimeDependencyFamily || dep.DependencyID != BasicPitchONNXRuntimeDependencyID || dep.ConsumerScope != "onnxruntime.image" {
			continue
		}
		if plan.ORT != nil || !filepath.IsAbs(dep.CanonicalRoot) || filepath.Clean(dep.CanonicalRoot) != dep.CanonicalRoot || dep.SelectedSourceRecordID == "" || dep.Version != BasicPitchONNXRuntimeSelectedVersion {
			return nil, fmt.Errorf("invalid captured image ONNX Runtime dependency")
		}
		lib, err := basicPitchORTLibraryPath(dep.CanonicalRoot, platform)
		if err != nil {
			return nil, err
		}
		plan.ORT = &ONNXRuntimeInvocationPlan{PackageVersion: BasicPitchONNXRuntimeVersion, APIVersion: BasicPitchONNXRuntimeAPIVersion, ConsumerID: dep.ConsumerScope, SelectedSourceRecordID: dep.SelectedSourceRecordID, PackageRoot: dep.CanonicalRoot, LibraryPath: lib, ArchiveSHA256: dep.Hashes["archive_sha256"], LibrarySHA256: dep.Hashes["library_sha256"]}
	}
	if plan.ORT == nil {
		return nil, fmt.Errorf("missing captured ONNX Runtime for image analysis")
	}
	return plan, nil
}
