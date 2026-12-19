package capabilitydriver

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

const DocumentConsumerID = "document.page.python"
const DocumentLayoutORTConsumerID = "onnxruntime.document"
const DocumentProtocol = "nimi-document-page/1"
const DocumentSlot = "document.model"

// ErrDocumentInputInvalid marks caller-supplied document spec or OCR language
// errors so callers receive AI_INPUT_INVALID rather than a local engine load failure.
var ErrDocumentInputInvalid = errors.New("document input invalid")

var documentLanguage = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,31}$`)
var tesseractTraineddataCode = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,31}$`)

var iso6391ToTesseract = map[string]string{
	"ar": "ara",
	"bg": "bul",
	"bn": "ben",
	"ca": "cat",
	"cs": "ces",
	"da": "dan",
	"de": "deu",
	"el": "ell",
	"en": "eng",
	"es": "spa",
	"et": "est",
	"fa": "fas",
	"fi": "fin",
	"fr": "fra",
	"he": "heb",
	"hi": "hin",
	"hr": "hrv",
	"hu": "hun",
	"id": "ind",
	"in": "ind",
	"it": "ita",
	"iw": "heb",
	"ja": "jpn",
	"ko": "kor",
	"lt": "lit",
	"lv": "lav",
	"ms": "msa",
	"nb": "nor",
	"nl": "nld",
	"no": "nor",
	"pl": "pol",
	"pt": "por",
	"ro": "ron",
	"ru": "rus",
	"sk": "slk",
	"sl": "slv",
	"sr": "srp",
	"sv": "swe",
	"ta": "tam",
	"te": "tel",
	"th": "tha",
	"tr": "tur",
	"uk": "ukr",
	"ur": "urd",
	"vi": "vie",
}

// IsValidDocumentLanguageInput reports whether a caller-supplied OCR language
// identifier matches the bounded BCP-47 / Tesseract token syntax.
func IsValidDocumentLanguageInput(raw string) bool {
	return documentLanguage.MatchString(raw)
}

// NormalizeDocumentOCRLanguage normalizes standard BCP-47 / ISO-639-1 tags
// (such as "en", "zh", "zh-CN", "zh-Hant", "ja") into Tesseract traineddata
// basenames ("eng", "chi_sim", "chi_tra", "jpn") while accepting direct
// Tesseract codes ("eng", "chi_sim", "chi_sim_vert").
func NormalizeDocumentOCRLanguage(raw string) (string, error) {
	if !documentLanguage.MatchString(raw) {
		return "", fmt.Errorf("%w: invalid OCR language %q", ErrDocumentInputInvalid, raw)
	}
	hyphen := strings.ReplaceAll(strings.ToLower(raw), "_", "-")
	parts := strings.Split(hyphen, "-")
	primary := parts[0]
	if primary == "zh" {
		for _, subtag := range parts[1:] {
			switch subtag {
			case "hant", "tw", "hk", "mo":
				return "chi_tra", nil
			case "hans", "cn", "sg":
				return "chi_sim", nil
			}
		}
		if len(parts) == 1 {
			return "chi_sim", nil
		}
		return "", fmt.Errorf("%w: unsupported Chinese OCR language tag %q", ErrDocumentInputInvalid, raw)
	}
	if primary == "sr" {
		for _, subtag := range parts[1:] {
			if subtag == "latn" {
				return "srp_latn", nil
			}
		}
		return "srp", nil
	}
	if mapped, ok := iso6391ToTesseract[primary]; ok {
		return mapped, nil
	}
	if !strings.Contains(raw, "-") && tesseractTraineddataCode.MatchString(raw) {
		return raw, nil
	}
	return "", fmt.Errorf("%w: unsupported OCR language tag %q", ErrDocumentInputInvalid, raw)
}

// NormalizeDocumentOCRLanguages normalizes and deduplicates caller-supplied OCR
// language tags in order.
func NormalizeDocumentOCRLanguages(raw []string) ([]string, error) {
	if len(raw) == 0 || len(raw) > 8 {
		return nil, fmt.Errorf("%w: OCR languages required", ErrDocumentInputInvalid)
	}
	normalized := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, entry := range raw {
		code, err := NormalizeDocumentOCRLanguage(entry)
		if err != nil {
			return nil, err
		}
		if !seen[code] {
			seen[code] = true
			normalized = append(normalized, code)
		}
	}
	return normalized, nil
}

var documentLayoutClassNames = []string{
	"title", "plain text", "abandon", "figure", "figure_caption",
	"table", "table_caption", "table_footnote", "isolate_formula", "formula_caption",
}

type DocumentDriver struct {
	Contract string
	Recipe   string
	Family   string
	Label    string
	Identity Identity
}

var (
	_ CapabilityProfileProjector      = DocumentDriver{}
	_ RecipeCatalogDriver             = DocumentDriver{}
	_ ModelAssetStructuredProbeDriver = DocumentDriver{}
)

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

func (d DocumentDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != d.Contract {
		return nil
	}
	title := "Document layout"
	slotLabel := "Document layout model"
	if d.Contract == OCRDriver.Contract {
		title = "Document optical character recognition"
		slotLabel = "Document optical character recognition model"
	}
	return []RecipeDescriptor{{
		RecipeID:           d.Recipe,
		RecipeRevision:     "1",
		CapabilityContract: capabilityContract,
		Title:              title,
		Identity:           identity,
		SlotDisplayLabels: map[string]string{
			DocumentSlot: slotLabel,
		},
	}}
}

func (d DocumentDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != d.Contract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && recipeID != d.Recipe {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.PortableConfig.GetFields()) > 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	maxOne := uint32(1)
	maxBytes := uint64(32 << 20)
	wireDialect := "doclayout.onnx"
	if d.Contract == OCRDriver.Contract {
		wireDialect = "tesseract.ocr"
	}
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: wireDialect,
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindImage,
			MinItems:          1,
			MaxItems:          &maxOne,
			MaxItemBytes:      &maxBytes,
			AcceptedMIMETypes: []string{"image/png", "image/jpeg", "image/webp"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, DocumentSlot) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d DocumentDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}
func (d DocumentDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}
func (d DocumentDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if recipe != d.Recipe || len(options.GetFields()) > 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) > 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"family": d.Family})
	return []*LocalCapabilityRequirement{{RequirementId: DocumentSlot, DisplayLabel: d.Label, ResourceKind: "auxiliary",
		Role: LocalCapabilityRequirementRoleMain, Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
		Policy: LocalCapabilityRequirementPolicySubstitutable, CompatibilityConstraints: constraints}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d DocumentDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platform != "windows/amd64" && platform != "darwin/arm64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}

func (d DocumentDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if d.Contract == LayoutDriver.Contract {
		if input.Entry && strings.EqualFold(filepath.Ext(input.RelativePath), ".onnx") {
			return MaxAssetFormatProbeBytes
		}
		return 4
	}
	return 4
}

func (d DocumentDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if d.Contract == LayoutDriver.Contract {
		if !input.Entry {
			return nil, nil
		}
		if !strings.EqualFold(filepath.Ext(input.RelativePath), ".onnx") {
			return nil, fmt.Errorf("document layout requires an ONNX model entry")
		}
		return probeONNXModel(source, size)
	}
	if !strings.HasSuffix(input.RelativePath, ".traineddata") {
		return nil, nil
	}
	if size < 4 {
		return nil, fmt.Errorf("tesseract traineddata header is truncated")
	}
	buf := make([]byte, 4)
	if _, err := source.ReadAt(buf, 0); err != nil {
		return nil, err
	}
	return buf, nil
}

func documentLayoutMetadataNamesMatch(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	// Accept JSON map ({"0": "title", ...}) or Python literal dict ({0: 'title', ...}).
	var jsonNames map[string]string
	if json.Unmarshal([]byte(trimmed), &jsonNames) == nil {
		if len(jsonNames) != len(documentLayoutClassNames) {
			return false
		}
		for idx, want := range documentLayoutClassNames {
			if jsonNames[strconv.Itoa(idx)] != want {
				return false
			}
		}
		return true
	}
	if !strings.HasPrefix(trimmed, "{") || !strings.HasSuffix(trimmed, "}") {
		return false
	}
	inner := strings.TrimSpace(trimmed[1 : len(trimmed)-1])
	if inner == "" {
		return false
	}
	parts := strings.Split(inner, ",")
	if len(parts) != len(documentLayoutClassNames) {
		return false
	}
	parsed := make(map[int]string, len(parts))
	for _, part := range parts {
		kv := strings.SplitN(part, ":", 2)
		if len(kv) != 2 {
			return false
		}
		kStr := strings.TrimSpace(kv[0])
		kStr = strings.Trim(kStr, `"'`)
		idx, err := strconv.Atoi(kStr)
		if err != nil {
			return false
		}
		vStr := strings.TrimSpace(kv[1])
		if len(vStr) < 2 || (vStr[0] != '\'' && vStr[0] != '"') || vStr[len(vStr)-1] != vStr[0] {
			return false
		}
		if _, dup := parsed[idx]; dup {
			return false
		}
		parsed[idx] = vStr[1 : len(vStr)-1]
	}
	for idx, want := range documentLayoutClassNames {
		if parsed[idx] != want {
			return false
		}
	}
	return true
}

func documentLayoutModelInterface(model onnxModel) bool {
	if model.IRVersion == 0 || len(model.Inputs) != 1 || len(model.Outputs) != 1 {
		return false
	}
	in := model.Inputs[0]
	if in.Name != "images" || in.Type != 1 {
		return false
	}
	if len(in.Shape) != 0 {
		if len(in.Shape) != 4 || (in.Shape[0] != 1 && in.Shape[0] != -1) || in.Shape[1] != 3 {
			return false
		}
	}
	out := model.Outputs[0]
	if out.Type != 1 {
		return false
	}
	if len(out.Shape) != 0 {
		if len(out.Shape) != 3 || (out.Shape[0] != 1 && out.Shape[0] != -1) || (out.Shape[2] != 6 && out.Shape[2] != -1) {
			return false
		}
	}
	if stride, err := strconv.Atoi(strings.TrimSpace(model.Metadata["stride"])); err != nil || stride != 32 {
		return false
	}
	return documentLayoutMetadataNamesMatch(model.Metadata["names"])
}
func (d DocumentDriver) ProjectModelAssetBinding(in ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if in.RecipeID != d.Recipe || in.Entry.SizeBytes <= 0 {
		return ModelAssetBindingProjection{}, invalid
	}
	descriptor := ModelAssetDescriptor{
		Kind:          runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY,
		Family:        d.Family,
		ArtifactRoles: []string{"document_model"},
	}
	if d.Contract == LayoutDriver.Contract {
		if !strings.EqualFold(filepath.Ext(in.Entry.RelativePath), ".onnx") {
			return ModelAssetBindingProjection{}, invalid
		}
		var model onnxModel
		if json.Unmarshal(in.Entry.FormatProbe, &model) != nil || !documentLayoutModelInterface(model) {
			return ModelAssetBindingProjection{}, invalid
		}
		descriptor.FormatProbe = append([]byte(nil), in.Entry.FormatProbe...)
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
	return validatedModelAssetBindingProjection(in, descriptor, 0, d.ValidateBinding)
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
func (d DocumentDriver) ValidateBinding(r *LocalCapabilityRequirement, b *ModelAssetExactBinding, a ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if r.GetRequirementId() != DocumentSlot || b.GetRequirementId() != DocumentSlot || b.GetModelAssetId() == "" || b.GetModelAssetId() != a.ModelAssetID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if b.GetVerifiedContentId() == "" || b.GetVerifiedContentId() != a.VerifiedContentID || b.GetEntrySha256() == "" || b.GetEntrySha256() != a.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if a.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY || a.Family != d.Family || !contains(a.ArtifactRoles, "document_model") {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if d.Contract == LayoutDriver.Contract {
		var model onnxModel
		if json.Unmarshal(a.FormatProbe, &model) != nil || !documentLayoutModelInterface(model) {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d DocumentDriver) ValidateCombination(r []*LocalCapabilityRequirement, b []*ModelAssetExactBinding, a []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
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
			return nil, fmt.Errorf("%w: page artifact required", ErrDocumentInputInvalid)
		}
		if strings.TrimSpace(plan.Binding.VerifiedContentID) == "" || strings.TrimSpace(plan.Binding.EntrySHA256) == "" ||
			!strings.EqualFold(filepath.Ext(plan.Binding.AbsolutePath), ".onnx") {
			return nil, fmt.Errorf("layout model requires a verified ONNX checkpoint binding")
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
		normalized, err := NormalizeDocumentOCRLanguages(spec.GetDocumentOcr().GetLanguages())
		if err != nil {
			return nil, err
		}
		plan.Languages = normalized
		for _, lang := range plan.Languages {
			if filepath.Base(plan.Binding.AbsolutePath) != lang+".traineddata" && !contains(plan.Binding.DeclaredFiles, lang+".traineddata") {
				return nil, fmt.Errorf("%w: captured OCR model does not contain requested language %s", ErrDocumentInputInvalid, lang)
			}
		}
	default:
		return nil, fmt.Errorf("unsupported document task")
	}
	if plan.ArtifactID == "" {
		return nil, fmt.Errorf("%w: page artifact required", ErrDocumentInputInvalid)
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
