package capabilitydriver

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

const DocumentConsumerID = "document.page.python"
const DocumentLayoutORTConsumerID = "onnxruntime.document"
const DocumentProtocol = "nimi-document-page/1"
const DocumentSlot = "document.model"
const layoutDigest = "fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21" // pragma: allowlist secret -- public model SHA-256

var documentLanguage = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,31}$`)

type DocumentDriver struct {
	Contract string
	Recipe   string
	Family   string
	Label    string
	Identity Identity
}

var LayoutDriver = DocumentDriver{"document.layout", "docstructbench-layout-v1", "docstructbench", "Document layout model",
	Identity{ImplementationID: "local.document.layout.docstructbench", DriverID: "nimi.runtime.driver.docstructbench", DriverDialect: "docstructbench/document-layout/v1"}}
var OCRDriver = DocumentDriver{"document.ocr", "tesseract-page-v1", "tesseract", "Document recognition languages",
	Identity{ImplementationID: "local.document.ocr.tesseract", DriverID: "nimi.runtime.driver.tesseract", DriverDialect: "tesseract/document-ocr/v1"}}

// @nimi-authority: rule.nimi.runtime.ai-provider.document-layout
// @nimi-authority: rule.nimi.runtime.ai-provider.document-ocr
func (d DocumentDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != d.Recipe {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d DocumentDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}
func (d DocumentDriver) Interpret(input InterpretInput) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}
func (d DocumentDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipe != d.Recipe || len(options.GetFields()) > 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) > 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"family": d.Family})
	return []*runtimev1.LocalCapabilityRequirement{{RequirementId: DocumentSlot, DisplayLabel: d.Label, ResourceKind: "auxiliary",
		Role: runtimev1.LocalCapabilityRequirementRole_LOCAL_CAPABILITY_REQUIREMENT_ROLE_MAIN, Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		Policy: runtimev1.LocalCapabilityRequirementPolicy_LOCAL_CAPABILITY_REQUIREMENT_POLICY_SUBSTITUTABLE, CompatibilityConstraints: constraints}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d DocumentDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*runtimev1.LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}
func (d DocumentDriver) ProjectModelAssetBinding(in ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if in.RecipeID != d.Recipe || in.Entry.SizeBytes <= 0 {
		return ModelAssetBindingProjection{}, invalid
	}
	if d.Contract == LayoutDriver.Contract {
		if in.Binding.GetEntrySha256() != layoutDigest {
			return ModelAssetBindingProjection{}, invalid
		}
	} else {
		if !validTrainedData(in.Entry) {
			return ModelAssetBindingProjection{}, invalid
		}
		for _, file := range in.Files {
			if strings.HasSuffix(file.RelativePath, ".traineddata") && !validTrainedData(file) {
				return ModelAssetBindingProjection{}, invalid
			}
		}
	}
	return validatedModelAssetBindingProjection(in, ModelAssetDescriptor{Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY, Family: d.Family, ArtifactRoles: []string{"document_model"}}, 0, d.ValidateBinding)
}
func validTrainedData(f ModelAssetFileFact) bool {
	name := strings.TrimSuffix(f.RelativePath, ".traineddata")
	// The file starts with Tesseract's little-endian component count then its int64 offset table.
	if name == f.RelativePath || !documentLanguage.MatchString(name) || len(f.FormatProbe) < 4 {
		return false
	}
	n := int(f.FormatProbe[0])
	return f.FormatProbe[1] == 0 && f.FormatProbe[2] == 0 && f.FormatProbe[3] == 0 && n >= 17 && n <= 32 && f.SizeBytes > int64(4+8*n)
}
func (d DocumentDriver) ValidateBinding(r *runtimev1.LocalCapabilityRequirement, b *runtimev1.ModelAssetExactBinding, a ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if r.GetRequirementId() != DocumentSlot || b.GetRequirementId() != DocumentSlot || b.GetModelAssetId() == "" || b.GetModelAssetId() != a.ModelAssetID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if b.GetVerifiedContentId() == "" || b.GetVerifiedContentId() != a.VerifiedContentID || b.GetEntrySha256() == "" || b.GetEntrySha256() != a.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if a.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY || a.Family != d.Family || !contains(a.ArtifactRoles, "document_model") || (d.Contract == LayoutDriver.Contract && a.EntrySHA256 != layoutDigest) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d DocumentDriver) ValidateCombination(r []*runtimev1.LocalCapabilityRequirement, b []*runtimev1.ModelAssetExactBinding, a []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(r) != 1 || len(b) != 1 || len(a) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(r[0], b[0], a[0])
}

type DocumentPlan struct {
	Contract, ArtifactID                     string
	Languages                                []string
	Image                                    []byte
	Width, Height                            uint32
	Binding                                  InvocationExactBinding
	ProfileRoot, ProfileDigest, DriverDigest string
	ORT                                      *ONNXRuntimeInvocationPlan
}

func isHexSHA256(value string) bool {
	if len(value) != 64 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

func (d DocumentDriver) Plan(recipe, platform string, spec *runtimev1.ScenarioSpec, image []byte, w, h uint32, bindings []InvocationExactBinding, sources []InvocationExactDependencySource) (*DocumentPlan, error) {
	if recipe != d.Recipe || len(bindings) != 1 || bindings[0].RequirementID != DocumentSlot || !filepath.IsAbs(bindings[0].AbsolutePath) || w == 0 || h == 0 {
		return nil, fmt.Errorf("document Job requires its captured model and page")
	}
	plan := &DocumentPlan{Contract: d.Contract, Width: w, Height: h, Image: image, Binding: cloneInvocationExactBindings(bindings)[0]}
	switch d.Contract {
	case "document.layout":
		plan.ArtifactID = spec.GetDocumentLayout().GetImageArtifactId()
		if plan.ArtifactID == "" {
			return nil, fmt.Errorf("page artifact required")
		}
		if plan.Binding.EntrySHA256 != layoutDigest {
			return nil, fmt.Errorf("layout model content changed")
		}
		var ortSource *InvocationExactDependencySource
		for index := range sources {
			source := &sources[index]
			if source.DependencyFamily == BasicPitchONNXRuntimeDependencyFamily && source.DependencyID == BasicPitchONNXRuntimeDependencyID && source.ConsumerScope == DocumentLayoutORTConsumerID {
				if ortSource != nil {
					return nil, fmt.Errorf("document layout ONNX Runtime capture is ambiguous")
				}
				ortSource = source
			}
		}
		if ortSource == nil {
			return nil, fmt.Errorf("missing captured ONNX Runtime for document layout")
		}
		archiveSHA := strings.TrimSpace(ortSource.Hashes["archive_sha256"])
		librarySHA := strings.TrimSpace(ortSource.Hashes["library_sha256"])
		if strings.TrimSpace(ortSource.SelectedSourceRecordID) == "" ||
			!filepath.IsAbs(ortSource.CanonicalRoot) || filepath.Clean(ortSource.CanonicalRoot) != ortSource.CanonicalRoot ||
			strings.TrimSpace(ortSource.Version) != BasicPitchONNXRuntimeSelectedVersion ||
			!isHexSHA256(archiveSHA) || !isHexSHA256(librarySHA) {
			return nil, fmt.Errorf("invalid captured document layout ONNX Runtime dependency")
		}
		lib, err := basicPitchORTLibraryPath(ortSource.CanonicalRoot, platform)
		if err != nil {
			return nil, err
		}
		plan.ORT = &ONNXRuntimeInvocationPlan{
			PackageVersion:         BasicPitchONNXRuntimeVersion,
			APIVersion:             BasicPitchONNXRuntimeAPIVersion,
			ConsumerID:             DocumentLayoutORTConsumerID,
			SelectedSourceRecordID: strings.TrimSpace(ortSource.SelectedSourceRecordID),
			PackageRoot:            ortSource.CanonicalRoot,
			LibraryPath:            lib,
			ArchiveSHA256:          strings.ToLower(archiveSHA),
			LibrarySHA256:          strings.ToLower(librarySHA),
			ModelPath:              plan.Binding.AbsolutePath,
		}
		return plan, nil
	case "document.ocr":
		plan.ArtifactID = spec.GetDocumentOcr().GetImageArtifactId()
		plan.Languages = append([]string(nil), spec.GetDocumentOcr().GetLanguages()...)
		if len(plan.Languages) == 0 || len(plan.Languages) > 8 {
			return nil, fmt.Errorf("OCR languages required")
		}
		for _, lang := range plan.Languages {
			if !documentLanguage.MatchString(lang) || (filepath.Base(plan.Binding.AbsolutePath) != lang+".traineddata" && !contains(plan.Binding.DeclaredFiles, lang+".traineddata")) {
				return nil, fmt.Errorf("captured OCR model does not contain requested language %s", lang)
			}
		}
	default:
		return nil, fmt.Errorf("unsupported document task")
	}
	if plan.ArtifactID == "" {
		return nil, fmt.Errorf("page artifact required")
	}
	for _, source := range sources {
		if source.ConsumerScope != DocumentConsumerID || source.DependencyFamily != "python.package-set" {
			continue
		}
		if plan.ProfileRoot != "" || source.SelectedSourceRecordID == "" || !filepath.IsAbs(source.CanonicalRoot) || source.Version == "" || source.Hashes["profile_digest"] != source.Version || source.Hashes["driver_bundle_sha256"] == "" {
			return nil, fmt.Errorf("invalid captured document execution profile")
		}
		plan.ProfileRoot, plan.ProfileDigest, plan.DriverDigest = source.CanonicalRoot, source.Version, source.Hashes["driver_bundle_sha256"]
	}
	if plan.ProfileRoot == "" {
		return nil, fmt.Errorf("missing document execution profile")
	}
	return plan, nil
}
