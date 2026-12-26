package capabilitydriver

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/mediaimage"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	GNMHeadContract         = "vision.head_reconstruct"
	GNMHeadConsumerID       = "vision.gnm.head.python"
	GNMHeadProtocol         = "gnm/head-reconstruct/v1"
	GNMHeadRecipeID         = "gnm.head-reconstruct.v1"
	GNMHeadImplementationID = "local.vision.head-reconstruct.gnm"
	GNMDriverID             = "nimi.runtime.driver.gnm"

	GNMTrackContract         = "vision.face_track"
	GNMTrackConsumerID       = "vision.gnm.track.python"
	GNMTrackProtocol         = "gnm/face-track/v1"
	GNMTrackRecipeID         = "gnm.face-track.v1"
	GNMTrackImplementationID = "local.vision.face-track.gnm"

	GNMHeadMaxGLBBytes   = 64 << 20
	GNMTrackMaxJSONBytes = 16 << 20

	gnmTrackMaxBytes = 256 << 20
	gnmHeadMaxBytes  = 32 << 20
	gnmHeadMaxPixels = 16_000_000
)

var ErrGNMHeadMIME = errors.New("head source must match its declared PNG or JPEG type")

// Both zero-value drivers bind the same fitting models. Their fourth
// model, source media, and managed execution profile remain independent.
type GNMHeadDriver struct{ gnmDriver[gnmHeadTask] }
type GNMTrackDriver struct{ gnmDriver[gnmTrackTask] }
type gnmHeadTask struct{}
type gnmTrackTask struct{}
type gnmDriver[T interface{ recipe() gnmRecipe }] struct{ task T }

type gnmRecipe struct {
	id, contract, title, implementation, protocol, consumer string
	resultSlot                                              gnmSlot
	mediaKind                                               MediaKind
	mimes                                                   []string
	maxBytes                                                uint64
}

func (gnmHeadTask) recipe() gnmRecipe {
	return gnmRecipe{
		id: GNMHeadRecipeID, contract: GNMHeadContract, title: "Head reconstruction", implementation: GNMHeadImplementationID,
		protocol: GNMHeadProtocol, consumer: GNMHeadConsumerID,
		resultSlot: gnmSlot{"openxr_head", "gnm-openxr-head", "npz", "OpenXR facial expressions"},
		mediaKind:  MediaKindImage, mimes: []string{"image/png", "image/jpeg"}, maxBytes: gnmHeadMaxBytes,
	}
}

func (gnmTrackTask) recipe() gnmRecipe {
	return gnmRecipe{
		id: GNMTrackRecipeID, contract: GNMTrackContract, title: "Facial motion capture", implementation: GNMTrackImplementationID,
		protocol: GNMTrackProtocol, consumer: GNMTrackConsumerID,
		resultSlot: gnmSlot{"mapper", "gnm-expression-mapper", "tflite", "Expression mapping"},
		mediaKind:  MediaKindVideo, mimes: []string{"video/mp4"}, maxBytes: gnmTrackMaxBytes,
	}
}

var (
	_ HostPlatformRecipeDriver        = GNMHeadDriver{}
	_ RecipeCatalogDriver             = GNMHeadDriver{}
	_ ModelAssetStructuredProbeDriver = GNMHeadDriver{}
	_ CapabilityProfileProjector      = GNMHeadDriver{}
	_ HostPlatformRecipeDriver        = GNMTrackDriver{}
	_ RecipeCatalogDriver             = GNMTrackDriver{}
	_ ModelAssetStructuredProbeDriver = GNMTrackDriver{}
	_ CapabilityProfileProjector      = GNMTrackDriver{}
)

func (d gnmDriver[T]) Identity() Identity {
	r := d.task.recipe()
	return Identity{ImplementationID: r.implementation, DriverID: GNMDriverID, DriverDialect: r.protocol}
}

type gnmSlot struct{ id, family, format, label string }

func (r gnmRecipe) slots() [4]gnmSlot {
	return [...]gnmSlot{
		{"glr", "gnm-glr", "tflite", "Facial landmarks"},
		{"gmr", "gnm-gmr", "tflite", "Face fitting"},
		{"head", "gnm-head", "npz", "Head geometry"},
		r.resultSlot,
	}
}

func (d gnmDriver[T]) DeclaredRecipes(contract string, identity Identity) []RecipeDescriptor {
	r := d.task.recipe()
	if contract != r.contract || identity != d.Identity() {
		return nil
	}
	labels := make(map[string]string)
	for _, s := range r.slots() {
		labels[s.id] = s.label
	}
	return []RecipeDescriptor{{RecipeID: r.id, RecipeRevision: "1", CapabilityContract: contract, Identity: identity, Title: r.title, SlotDisplayLabels: labels}}
}

func (d gnmDriver[T]) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}

func (d gnmDriver[T]) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if recipe != d.task.recipe().id {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, 0
}

func (d gnmDriver[T]) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (d gnmDriver[T]) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if platform != "windows/amd64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}

func (r gnmRecipe) options(recipe string, options *structpb.Struct, features []string) runtimev1.LocalCapabilityReason {
	if recipe != r.id {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(options) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(features) != 0 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	return 0
}

func (d gnmDriver[T]) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	r := d.task.recipe()
	if reason := r.options(recipe, options, features); reason != 0 {
		return nil, reason
	}
	var out []*LocalCapabilityRequirement
	for _, slot := range r.slots() {
		role := LocalCapabilityRequirementRoleCompanion
		if slot.id == "head" {
			role = LocalCapabilityRequirementRoleMain
		}
		constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "vision", "model_family": slot.family, "artifact_role": "vision_model", "format": slot.format})
		out = append(out, &LocalCapabilityRequirement{
			RequirementId: slot.id, DisplayLabel: slot.label, Role: role, ResourceKind: "vision",
			Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
			Policy:   LocalCapabilityRequirementPolicySubstitutable, CompatibilityConstraints: constraints,
		})
	}
	return out, 0
}

func (d gnmDriver[T]) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	r := d.task.recipe()
	if ctx.CapabilityContract != "" && ctx.CapabilityContract != r.contract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if ctx.PlatformTuple != "" && ctx.PlatformTuple != "windows/amd64" {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	recipe := ctx.RecipeID
	if recipe == "" {
		recipe = r.id
	}
	if reason := r.options(recipe, ctx.PortableConfig, ctx.ConfiguredFeatures); reason != 0 {
		return nil, "", reason
	}
	single, limit := uint32(1), r.maxBytes
	spec, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{WireDialect: "gnm.python", InputRoles: []MediaRoleCapabilitySpec{{
		Role: MediaInputRoleSource, MediaKind: r.mediaKind, MinItems: 1, MaxItems: &single, MaxItemBytes: &limit,
		AcceptedMIMETypes: r.mimes, CarrierMode: MediaCarrierModeArtifactOnly,
	}}})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, "glr", "gmr", "head", r.resultSlot.id) {
		state = VerificationStateVerified
	}
	return spec, state, 0
}

// The probe budget applies to all reads, including indirect FlatBuffer tables
// and compressed NPZ members. ModelAsset separately verifies complete files.
type gnmProbeReader struct {
	source    io.ReaderAt
	remaining int
}

func (r *gnmProbeReader) ReadAt(b []byte, off int64) (int, error) {
	if len(b) > r.remaining {
		return 0, fmt.Errorf("GNM structural probe exceeds its read budget")
	}
	r.remaining -= len(b)
	return r.source.ReadAt(b, off)
}

func (d gnmDriver[T]) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	r := d.task.recipe()
	slots := r.slots()
	if input.RecipeID != r.id || size <= 0 || !slices.ContainsFunc(slots[:], func(s gnmSlot) bool { return s.id == input.RequirementID }) {
		return nil, fmt.Errorf("invalid GNM model probe")
	}
	slot := input.RequirementID
	reader := &gnmProbeReader{source: source, remaining: MaxAssetFormatProbeBytes}
	if !input.Entry {
		if (slot == "glr" || slot == "gmr" || slot == "mapper") && strings.EqualFold(filepath.Ext(input.RelativePath), ".json") {
			if size > MaxAssetFormatProbeBytes {
				return nil, fmt.Errorf("GNM metadata exceeds its bound")
			}
			raw := make([]byte, size)
			if _, err := reader.ReadAt(raw, 0); err != nil {
				return nil, fmt.Errorf("GNM metadata: %w", err)
			}
			return raw, nil
		}
		return nil, nil
	}
	switch slot {
	case "glr", "gmr", "mapper":
		if err := probeGNMTFLite(reader, size, slot, r.id == GNMTrackRecipeID && slot != "mapper"); err != nil {
			return nil, err
		}
		return []byte(slot), nil
	case "head", "openxr_head":
		return probeGNMShape(reader, size, slot, r.id == GNMTrackRecipeID)
	default:
		return nil, fmt.Errorf("unknown GNM model slot %q", slot)
	}
}

// Only the JSON companion in the selected model's own directory is consumed.
func gnmMetadataFile(entry string, files []string) (string, bool) {
	var found string
	for _, name := range files {
		if !strings.EqualFold(filepath.Ext(name), ".json") || filepath.Dir(filepath.FromSlash(entry)) != filepath.Dir(filepath.FromSlash(name)) {
			continue
		}
		if found != "" || !filepath.IsLocal(name) {
			return "", false
		}
		found = name
	}
	return found, found != ""
}

func (d gnmDriver[T]) ProjectModelAssetBinding(in ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if in.RecipeID != d.task.recipe().id || in.Binding == nil || in.Entry.SizeBytes <= 0 || in.Entry.RelativePath == "" {
		return ModelAssetBindingProjection{}, invalid
	}
	for _, slot := range d.task.recipe().slots() {
		if slot.id != in.Requirement.GetRequirementId() {
			continue
		}
		if slot.format == "tflite" {
			names := make([]string, 0, len(in.Files))
			for _, f := range in.Files {
				names = append(names, f.RelativePath)
			}
			name, ok := gnmMetadataFile(in.Entry.RelativePath, names)
			if !ok {
				return ModelAssetBindingProjection{}, invalid
			}
			meta, ok := modelAssetFileFact(in, name)
			if !ok || int64(len(meta.FormatProbe)) != meta.SizeBytes || !gnmMetadataMatches(slot.id, meta.FormatProbe) {
				return ModelAssetBindingProjection{}, invalid
			}
		}
		return validatedModelAssetBindingProjection(in, ModelAssetDescriptor{
			Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VISION, Family: slot.family, Engine: "gnm",
			ArtifactRoles: []string{"vision_model"}, FormatProbe: in.Entry.FormatProbe,
		}, 0, d.ValidateBinding)
	}
	return ModelAssetBindingProjection{}, invalid
}

func (d gnmDriver[T]) ValidateBinding(req *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if req.GetRequirementId() != binding.GetRequirementId() || binding.GetModelAssetId() == "" || binding.GetModelAssetId() != asset.ModelAssetID ||
		binding.GetVerifiedContentId() == "" || binding.GetVerifiedContentId() != asset.VerifiedContentID || binding.GetEntrySha256() == "" ||
		binding.GetEntrySha256() != asset.EntrySHA256 || asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VISION || asset.Engine != "gnm" || !slices.Contains(asset.ArtifactRoles, "vision_model") {
		return invalid
	}
	for _, slot := range d.task.recipe().slots() {
		if slot.id != req.GetRequirementId() || slot.family != asset.Family {
			continue
		}
		if slot.format == "tflite" && string(asset.FormatProbe) == slot.id {
			return 0
		}
		if slot.format == "npz" && len(asset.FormatProbe) == len(slot.id)+32 && bytes.HasPrefix(asset.FormatProbe, []byte(slot.id)) {
			return 0
		}
	}
	return invalid
}

func (d gnmDriver[T]) ValidateCombination(reqs []*LocalCapabilityRequirement, bs []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	slots := d.task.recipe().slots()
	ambiguous := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	if len(reqs) != len(slots) || len(bs) != len(slots) || len(assets) != len(slots) {
		return ambiguous
	}
	for i, slot := range slots {
		if reqs[i].GetRequirementId() != slot.id {
			return ambiguous
		}
		if reason := d.ValidateBinding(reqs[i], bs[i], assets[i]); reason != 0 {
			return reason
		}
	}
	if slots[3].id == "openxr_head" && !bytes.Equal(assets[2].FormatProbe[len("head"):], assets[3].FormatProbe[len("openxr_head"):]) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return 0
}

type GNMHeadPlan struct {
	ImageArtifactID                                                                   string
	Source                                                                            []byte
	Width, Height                                                                     uint32
	Bindings                                                                          []InvocationExactBinding
	GLRPath, GLRMetadataPath, GMRPath, GMRMetadataPath, HeadPath, OpenXRHeadPath      string
	ProfileConsumerID, ProfileRoot, ProfileDigest, DriverBundleDigest, DriverProtocol string
}

type GNMTrackPlan struct {
	VideoArtifactID                                                                              string
	Source                                                                                       []byte
	Bindings                                                                                     []InvocationExactBinding
	GLRPath, GLRMetadataPath, GMRPath, GMRMetadataPath, HeadPath, MapperPath, MapperMetadataPath string
	ProfileConsumerID, ProfileRoot, ProfileDigest, DriverBundleDigest, DriverProtocol            string
}

type gnmInvocation struct {
	bindings                                                     []InvocationExactBinding
	glr, glrMetadata, gmr, gmrMetadata, head, last, lastMetadata string
	profileRoot, profileDigest, driverDigest                     string
}

func (r gnmRecipe) capture(recipe, platform, artifactID string, bindings []InvocationExactBinding, deps []InvocationExactDependencySource) (*gnmInvocation, error) {
	slots := r.slots()
	if recipe != r.id || platform != "windows/amd64" || len(bindings) != len(slots) || strings.TrimSpace(artifactID) == "" {
		return nil, fmt.Errorf("%s requires its Windows recipe, four models and one source artifact", r.title)
	}
	plan := &gnmInvocation{bindings: cloneInvocationExactBindings(bindings)}
	for _, s := range slots {
		idx := slices.IndexFunc(bindings, func(b InvocationExactBinding) bool { return b.RequirementID == s.id })
		if idx < 0 {
			return nil, fmt.Errorf("missing GNM %s binding", s.id)
		}
		b := bindings[idx]
		if b.ModelAssetID == "" || b.VerifiedContentID == "" || b.EntrySHA256 == "" || !filepath.IsAbs(b.AbsolutePath) || filepath.Clean(b.AbsolutePath) != b.AbsolutePath {
			return nil, fmt.Errorf("invalid captured GNM %s model", s.id)
		}
		var meta string
		if s.format == "tflite" {
			entry, err := filepath.Rel(b.BundleDir, b.AbsolutePath)
			if err != nil || !filepath.IsAbs(b.BundleDir) || !filepath.IsLocal(entry) || !slices.Contains(b.DeclaredFiles, filepath.ToSlash(entry)) {
				return nil, fmt.Errorf("invalid captured GNM %s bundle", s.id)
			}
			name, ok := gnmMetadataFile(entry, b.DeclaredFiles)
			if !ok {
				return nil, fmt.Errorf("GNM %s requires a unique metadata companion", s.id)
			}
			meta = filepath.Join(b.BundleDir, filepath.FromSlash(name))
		}
		switch s.id {
		case "glr":
			plan.glr, plan.glrMetadata = b.AbsolutePath, meta
		case "gmr":
			plan.gmr, plan.gmrMetadata = b.AbsolutePath, meta
		case "head":
			plan.head = b.AbsolutePath
		case r.resultSlot.id:
			plan.last, plan.lastMetadata = b.AbsolutePath, meta
		}
	}
	for _, dep := range deps {
		if dep.DependencyFamily != "python.package-set" || dep.ConsumerScope != r.consumer {
			continue
		}
		if plan.profileRoot != "" || !filepath.IsAbs(dep.CanonicalRoot) || filepath.Clean(dep.CanonicalRoot) != dep.CanonicalRoot || dep.SelectedSourceRecordID == "" || dep.Version == "" || dep.Version != dep.Hashes["profile_digest"] || dep.Hashes["driver_bundle_sha256"] == "" {
			return nil, fmt.Errorf("invalid captured GNM profile")
		}
		plan.profileRoot, plan.profileDigest, plan.driverDigest = dep.CanonicalRoot, dep.Version, dep.Hashes["driver_bundle_sha256"]
	}
	if plan.profileRoot == "" {
		return nil, fmt.Errorf("missing captured GNM profile")
	}
	return plan, nil
}

func (d GNMHeadDriver) Plan(recipe, platform, artifactID string, source []byte, declaredMIME string, bindings []InvocationExactBinding, deps []InvocationExactDependencySource) (*GNMHeadPlan, error) {
	// Compare the artifact's canonical MIME before allocating a raster.
	if !(declaredMIME == "image/png" && bytes.HasPrefix(source, []byte("\x89PNG\r\n\x1a\n")) ||
		declaredMIME == "image/jpeg" && bytes.HasPrefix(source, []byte("\xff\xd8\xff"))) {
		return nil, ErrGNMHeadMIME
	}
	info, err := mediaimage.Inspect(source, gnmHeadMaxBytes, gnmHeadMaxPixels)
	if err != nil {
		return nil, fmt.Errorf("head source image: %w", err)
	}
	if max(info.Width, info.Height) > 4*min(info.Width, info.Height) {
		return nil, fmt.Errorf("head source aspect ratio exceeds 4:1")
	}
	return d.Rehydrate(recipe, platform, artifactID, bytes.Clone(source), info.Width, info.Height, bindings, deps)
}

// Rehydrate uses the Job's immutable, verified portrait and captured EXIF-
// oriented dimensions. Plan has already decoded the image at submission.
func (d GNMHeadDriver) Rehydrate(recipe, platform, artifactID string, source []byte, width, height uint32, bindings []InvocationExactBinding, deps []InvocationExactDependencySource) (*GNMHeadPlan, error) {
	p, err := d.task.recipe().capture(recipe, platform, artifactID, bindings, deps)
	if err != nil {
		return nil, err
	}
	return &GNMHeadPlan{
		ImageArtifactID: artifactID, Source: source, Width: width, Height: height, Bindings: p.bindings,
		GLRPath: p.glr, GLRMetadataPath: p.glrMetadata, GMRPath: p.gmr, GMRMetadataPath: p.gmrMetadata, HeadPath: p.head, OpenXRHeadPath: p.last,
		ProfileConsumerID: GNMHeadConsumerID, DriverProtocol: GNMHeadProtocol, ProfileRoot: p.profileRoot, ProfileDigest: p.profileDigest, DriverBundleDigest: p.driverDigest,
	}, nil
}

func (d GNMTrackDriver) Plan(recipe, platform, artifactID string, source []byte, bindings []InvocationExactBinding, deps []InvocationExactDependencySource) (*GNMTrackPlan, error) {
	p, err := d.task.recipe().capture(recipe, platform, artifactID, bindings, deps)
	if err != nil {
		return nil, err
	}
	if len(source) == 0 || len(source) > gnmTrackMaxBytes {
		return nil, fmt.Errorf("face tracking requires a nonempty MP4 of at most 256 MiB")
	}
	// The captured Job owns this immutable source for the worker's lifetime.
	return &GNMTrackPlan{
		VideoArtifactID: artifactID, Source: source, Bindings: p.bindings,
		GLRPath: p.glr, GLRMetadataPath: p.glrMetadata, GMRPath: p.gmr, GMRMetadataPath: p.gmrMetadata, HeadPath: p.head, MapperPath: p.last, MapperMetadataPath: p.lastMetadata,
		ProfileConsumerID: GNMTrackConsumerID, DriverProtocol: GNMTrackProtocol, ProfileRoot: p.profileRoot, ProfileDigest: p.profileDigest, DriverBundleDigest: p.driverDigest,
	}, nil
}
