package capabilitydriver

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const (
	SpleeterConsumerID       = "audio.spleeter.python"
	SpleeterProtocol         = "nimi-spleeter-tf-checkpoint/1"
	SpleeterImplementationID = "local.audio.separate.spleeter.tf-cpu"
	SpleeterDriverID         = "nimi.runtime.driver.python.spleeter"
	SpleeterDriverDialect    = "python/spleeter-tf/audio-separate/v1"
	SpleeterRecipe2          = "spleeter.2stems.tf-cpu.v1"
	SpleeterRecipe4          = "spleeter.4stems.tf-cpu.v1"
)

func spleeterRecipeGroup(recipe string) int {
	if recipe == SpleeterRecipe2 {
		return 2
	}
	if recipe == SpleeterRecipe4 {
		return 4
	}
	return 0
}

// @nimi-authority: rule.nimi.runtime.ai-provider.spleeter-local-separation
type SpleeterDriver struct{}

var (
	_ AudioSeparateInvocationDriver   = SpleeterDriver{}
	_ CapabilityProfileProjector      = SpleeterDriver{}
	_ RecipeCatalogDriver             = SpleeterDriver{}
	_ ModelAssetStructuredProbeDriver = SpleeterDriver{}
)

func (SpleeterDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	if spleeterRecipeGroup(recipe) == 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (SpleeterDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	if capabilityContract != AudioSeparateContract {
		return nil
	}
	return []RecipeDescriptor{
		{
			RecipeID:           SpleeterRecipe2,
			RecipeRevision:     "1",
			CapabilityContract: capabilityContract,
			Title:              "Spleeter 2 stems CPU",
			Identity:           identity,
			SlotDisplayLabels: map[string]string{
				DemucsModelRequirementID: "Spleeter 2 stems checkpoint",
			},
		},
		{
			RecipeID:           SpleeterRecipe4,
			RecipeRevision:     "1",
			CapabilityContract: capabilityContract,
			Title:              "Spleeter 4 stems CPU",
			Identity:           identity,
			SlotDisplayLabels: map[string]string{
				DemucsModelRequirementID: "Spleeter 4 stems checkpoint",
			},
		},
	}
}

func (SpleeterDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != AudioSeparateContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	recipeID := strings.TrimSpace(ctx.RecipeID)
	group := spleeterRecipeGroup(recipeID)
	if group == 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if !musicStructIsEmpty(ctx.PortableConfig) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	maxOne := uint32(1)
	normalized, err := NormalizeCapabilityProfileSpec(&CapabilityProfileSpec{
		WireDialect: "spleeter.tf_checkpoint",
		InputRoles: []MediaRoleCapabilitySpec{{
			Role:              MediaInputRoleSource,
			MediaKind:         MediaKindAudio,
			MinItems:          1,
			MaxItems:          &maxOne,
			AcceptedMIMETypes: []string{"audio/wav", "audio/mpeg", "audio/flac", "audio/ogg"},
			CarrierMode:       MediaCarrierModeArtifactOnly,
		}},
	})
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	state := VerificationStateUnverified
	if profileBindingsHaveVerifiedSlots(ctx.Bindings, DemucsModelRequirementID) {
		state = VerificationStateVerified
	}
	return normalized, state, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d SpleeterDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}
func (d SpleeterDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, host string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if host != "windows/amd64" {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}
func (SpleeterDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	group := spleeterRecipeGroup(input.RecipeID)
	if group == 0 || !musicStructIsEmpty(input.PortableConfig) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(input.SupportedFeatures) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}
	constraints, _ := structpb.NewStruct(map[string]any{"asset_kind": "music", "model_family": "spleeter", "artifact_role": "music_model", "format": "tensorflow-checkpoint", "model_group": group})
	return []*LocalCapabilityRequirement{{RequirementId: DemucsModelRequirementID, Role: LocalCapabilityRequirementRoleMain, Presence: runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED, ResourceKind: "music", Policy: LocalCapabilityRequirementPolicyStrict, CompatibilityConstraints: constraints, DisplayLabel: fmt.Sprintf("Spleeter %d stems checkpoint", group)}}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

type spleeterProbe struct {
	Format    string `json:"format"`
	Group     int    `json:"group"`
	Variables int    `json:"variables,omitempty"`
}

func isSpleeterDataShardPath(relativePath string) bool {
	if strings.ContainsAny(relativePath, `/\`) || !strings.HasPrefix(relativePath, "model.data-") {
		return false
	}
	rest := strings.TrimPrefix(relativePath, "model.data-")
	parts := strings.Split(rest, "-of-")
	if len(parts) != 2 || len(parts[0]) == 0 || len(parts[1]) == 0 {
		return false
	}
	shard, err1 := strconv.Atoi(parts[0])
	total, err2 := strconv.Atoi(parts[1])
	return err1 == nil && err2 == nil && total >= 1 && shard >= 0 && shard < total
}

func validateSpleeterCheckpointFiles(files []ModelAssetFileFact, entry ModelAssetFileFact) bool {
	if entry.RelativePath != "model.meta" || entry.SizeBytes <= 0 {
		return false
	}
	seen := make(map[string]bool, len(files))
	hasCheckpoint, hasMeta, hasIndex, hasDataShard := false, false, false, false
	for _, file := range files {
		if file.RelativePath == "" || file.SizeBytes <= 0 || seen[file.RelativePath] {
			return false
		}
		if strings.EqualFold(filepath.Ext(file.RelativePath), ".onnx") {
			return false
		}
		seen[file.RelativePath] = true
		switch {
		case file.RelativePath == "checkpoint":
			hasCheckpoint = true
		case file.RelativePath == "model.meta":
			hasMeta = true
		case file.RelativePath == "model.index":
			hasIndex = true
		case isSpleeterDataShardPath(file.RelativePath):
			hasDataShard = true
		}
	}
	return hasCheckpoint && hasMeta && hasIndex && hasDataShard
}

func validateSpleeterDeclaredFiles(paths []string) error {
	seen := make(map[string]bool, len(paths))
	hasCheckpoint, hasMeta, hasIndex, hasDataShard := false, false, false, false
	for _, p := range paths {
		if p == "" || seen[p] {
			return fmt.Errorf("checkpoint file set repeats or is empty")
		}
		if strings.EqualFold(filepath.Ext(p), ".onnx") {
			return fmt.Errorf("checkpoint must be TensorFlow format, not ONNX")
		}
		seen[p] = true
		switch {
		case p == "checkpoint":
			hasCheckpoint = true
		case p == "model.meta":
			hasMeta = true
		case p == "model.index":
			hasIndex = true
		case isSpleeterDataShardPath(p):
			hasDataShard = true
		}
	}
	if !hasCheckpoint || !hasMeta || !hasIndex || !hasDataShard {
		return fmt.Errorf("checkpoint requires checkpoint, model.meta, model.index, and model.data-*-of-* files")
	}
	return nil
}

func inspectSpleeterMetaGraphDef(data []byte) (spleeterProbe, error) {
	if len(data) == 0 {
		return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph is empty")
	}
	var graphDef []byte
	rem := data
	for fields := 0; len(rem) > 0; fields++ {
		if fields >= 100000 {
			return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph exceeds field bound")
		}
		num, kind, n := protowire.ConsumeTag(rem)
		if n < 0 {
			return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph is not valid TensorFlow protobuf")
		}
		rem = rem[n:]
		valLen := protowire.ConsumeFieldValue(num, kind, rem)
		if valLen < 0 {
			return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph has malformed protobuf field")
		}
		if num == 2 && kind == protowire.BytesType {
			raw, consumed := protowire.ConsumeBytes(rem)
			if consumed < 0 {
				return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph graph_def is malformed")
			}
			graphDef = raw
		}
		rem = rem[valLen:]
	}
	if len(graphDef) == 0 {
		return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph missing TensorFlow GraphDef")
	}
	var (
		hasSlice3        bool
		hasLearningPhase bool
		hasVocals        bool
		hasAccompaniment bool
		hasDrums         bool
		hasBass          bool
		hasOther         bool
		variables        int
	)
	grem := graphDef
	for nodes := 0; len(grem) > 0; nodes++ {
		if nodes >= 200000 {
			return spleeterProbe{}, fmt.Errorf("Spleeter GraphDef exceeds node bound")
		}
		num, kind, n := protowire.ConsumeTag(grem)
		if n < 0 {
			return spleeterProbe{}, fmt.Errorf("Spleeter GraphDef is malformed")
		}
		grem = grem[n:]
		valLen := protowire.ConsumeFieldValue(num, kind, grem)
		if valLen < 0 {
			return spleeterProbe{}, fmt.Errorf("Spleeter GraphDef has malformed field")
		}
		if num == 1 && kind == protowire.BytesType {
			nodeBytes, consumed := protowire.ConsumeBytes(grem)
			if consumed < 0 {
				return spleeterProbe{}, fmt.Errorf("Spleeter NodeDef is malformed")
			}
			var nodeName, nodeOp string
			nrem := nodeBytes
			for len(nrem) > 0 {
				nf, nk, nn := protowire.ConsumeTag(nrem)
				if nn < 0 {
					return spleeterProbe{}, fmt.Errorf("Spleeter NodeDef tag is malformed")
				}
				nrem = nrem[nn:]
				nv := protowire.ConsumeFieldValue(nf, nk, nrem)
				if nv < 0 {
					return spleeterProbe{}, fmt.Errorf("Spleeter NodeDef field is malformed")
				}
				if (nf == 1 || nf == 2) && nk == protowire.BytesType {
					strBytes, c := protowire.ConsumeBytes(nrem)
					if c < 0 || !utf8.Valid(strBytes) {
						return spleeterProbe{}, fmt.Errorf("Spleeter NodeDef string is invalid")
					}
					if nf == 1 {
						nodeName = string(strBytes)
					} else {
						nodeOp = string(strBytes)
					}
				}
				nrem = nrem[nv:]
			}
			switch nodeName {
			case "strided_slice_3":
				hasSlice3 = true
			case "keras_learning_phase":
				hasLearningPhase = true
			case "vocals_spectrogram/mul":
				hasVocals = true
			case "accompaniment_spectrogram/mul":
				hasAccompaniment = true
			case "drums_spectrogram/mul":
				hasDrums = true
			case "bass_spectrogram/mul":
				hasBass = true
			case "other_spectrogram/mul":
				hasOther = true
			}
			if nodeOp == "VariableV2" || nodeOp == "Variable" || nodeOp == "VarHandleOp" {
				variables++
			}
		}
		grem = grem[valLen:]
	}
	if !hasSlice3 || !hasLearningPhase || !hasVocals {
		return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph missing required TensorFlow inference tensors")
	}
	group := 0
	if hasAccompaniment && !hasDrums && !hasBass && !hasOther {
		group = 2
	} else if !hasAccompaniment && hasDrums && hasBass && hasOther {
		group = 4
	}
	if group == 0 {
		return spleeterProbe{}, fmt.Errorf("Spleeter MetaGraph does not declare a valid 2-stem or 4-stem TensorFlow graph")
	}
	return spleeterProbe{Format: "tensorflow-checkpoint", Group: group, Variables: variables}, nil
}

func (d SpleeterDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	group := spleeterRecipeGroup(input.RecipeID)
	if group == 0 || input.Binding == nil {
		return ModelAssetBindingProjection{}, invalid
	}
	var probe spleeterProbe
	if json.Unmarshal(input.Entry.FormatProbe, &probe) != nil || probe.Format != "tensorflow-checkpoint" || probe.Group != group {
		return ModelAssetBindingProjection{}, invalid
	}
	if !validateSpleeterCheckpointFiles(input.Files, input.Entry) {
		return ModelAssetBindingProjection{}, invalid
	}
	descriptor := ModelAssetDescriptor{Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC, Family: "spleeter", Engine: "python", ArtifactRoles: []string{"music_model"}, FormatProbe: append([]byte(nil), input.Entry.FormatProbe...)}
	return validatedModelAssetBindingProjection(input, descriptor, 0, d.ValidateBinding)
}
func (SpleeterDriver) ValidateBinding(req *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if req == nil || binding == nil || req.GetRequirementId() != DemucsModelRequirementID || binding.GetRequirementId() != DemucsModelRequirementID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	if binding.GetModelAssetId() == "" || binding.GetModelAssetId() != asset.ModelAssetID {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if binding.GetVerifiedContentId() == "" || binding.GetEntrySha256() == "" ||
		binding.GetVerifiedContentId() != asset.VerifiedContentID || binding.GetEntrySha256() != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if asset.Kind != runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_MUSIC || asset.Family != "spleeter" || asset.Engine != "python" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	group := int(req.GetCompatibilityConstraints().GetFields()["model_group"].GetNumberValue())
	var probe spleeterProbe
	if (group != 2 && group != 4) || json.Unmarshal(asset.FormatProbe, &probe) != nil || probe.Group != group || probe.Format != "tensorflow-checkpoint" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}
func (d SpleeterDriver) ValidateCombination(req []*LocalCapabilityRequirement, b []*ModelAssetExactBinding, a []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(req) != 1 || len(b) != 1 || len(a) != 1 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	return d.ValidateBinding(req[0], b[0], a[0])
}
func (SpleeterDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	return nil
}
func (SpleeterDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if input.Entry && input.RelativePath == "model.meta" {
		return MaxAssetFormatProbeBytes
	}
	return 4
}
func (SpleeterDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if !input.Entry || input.RelativePath != "model.meta" {
		return nil, nil
	}
	if size <= 0 || size > MaxAssetFormatProbeBytes {
		return nil, fmt.Errorf("Spleeter MetaGraph size %d is outside probe bounds", size)
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(io.NewSectionReader(source, 0, size), data); err != nil {
		return nil, err
	}
	probe, err := inspectSpleeterMetaGraphDef(data)
	if err != nil {
		return nil, err
	}
	return json.Marshal(probe)
}
func (SpleeterDriver) PlanAudioSeparateInvocation(input AudioSeparateInvocationInput) (*AudioSeparateInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, s string) (*AudioSeparateInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("Spleeter %s", s))
	}
	group := spleeterRecipeGroup(input.RecipeID)
	if group == 0 || !musicStructIsEmpty(input.PortableConfig) {
		return bad(InvocationFailureInvalidConfig, "recipe is invalid")
	}
	if input.Request == nil {
		return bad(InvocationFailureInvalidRequest, "request is missing")
	}
	if group == 2 && input.Request.GetIncludeInstrumentParts() {
		return bad(InvocationFailureUnsupported, "2 stems cannot provide instrument parts")
	}
	if len(input.ExactBindings) != 1 {
		return bad(InvocationFailureInvalidBinding, "binding is not exact")
	}
	binding := input.ExactBindings[0]
	if binding.RequirementID != DemucsModelRequirementID ||
		strings.TrimSpace(binding.VerifiedContentID) == "" ||
		strings.TrimSpace(binding.EntrySHA256) == "" ||
		!filepath.IsAbs(binding.BundleDir) ||
		binding.AbsolutePath != filepath.Join(binding.BundleDir, "model.meta") {
		return bad(InvocationFailureInvalidBinding, "checkpoint identity or entry is invalid")
	}
	if err := validateSpleeterDeclaredFiles(binding.DeclaredFiles); err != nil {
		return bad(InvocationFailureInvalidBinding, err.Error())
	}
	info := input.SourceInfo
	if info == nil || info.GetSampleRateHz() != 44100 || info.GetChannels() != 2 || info.GetFrameCount() == 0 || info.GetFrameCount() > 600*44100 || !filepath.IsAbs(input.StagingDir) || input.SourcePath != filepath.Join(input.StagingDir, "source.wav") {
		return bad(InvocationFailureUnsupported, "requires captured 44100 Hz stereo canonical source")
	}
	var profile *InvocationExactDependencySource
	for i := range input.DependencySources {
		p := &input.DependencySources[i]
		if p.DependencyFamily == "python.package-set" && p.ConsumerScope == SpleeterConsumerID {
			if profile != nil {
				return bad(InvocationFailureInvalidConfig, "profile is ambiguous")
			}
			profile = p
		}
	}
	if profile == nil || !filepath.IsAbs(profile.CanonicalRoot) || profile.SelectedSourceRecordID == "" || profile.Version == "" || profile.Version != profile.Hashes["profile_digest"] || len(profile.Hashes["driver_bundle_sha256"]) != 64 {
		return bad(InvocationFailureInvalidConfig, "captured CPU profile is missing")
	}
	python := &PythonInvocationPlan{ConsumerID: SpleeterConsumerID, ProfileRoot: profile.CanonicalRoot, ProfileDigest: profile.Version, DriverBundleDigest: profile.Hashes["driver_bundle_sha256"], SelectedSourceRecordID: profile.SelectedSourceRecordID, InterpreterPath: filepath.Join(profile.CanonicalRoot, "Scripts", "python.exe"), ScriptPath: filepath.Join(profile.CanonicalRoot, "spleeter_driver.py")}
	h := sha256.New()
	for _, value := range append(invocationExactBindingIdentity(binding), input.RecipeID, profile.SelectedSourceRecordID, profile.Version, python.DriverBundleDigest, SpleeterDriverDialect) {
		_, _ = h.Write([]byte(value))
		_, _ = h.Write([]byte{0})
	}
	request, _ := proto.Clone(input.Request).(*runtimev1.AudioSeparateScenarioSpec)
	out := filepath.Join(input.StagingDir, "stems")
	return &AudioSeparateInvocationPlan{modelFiles: []InvocationExactBinding{binding}, request: request, mimeType: "audio/wav", nativeProcessKey: hex.EncodeToString(h.Sum(nil)), nativeDriverIdentity: Identity{ImplementationID: SpleeterImplementationID, DriverID: SpleeterDriverID, DriverDialect: SpleeterDriverDialect}, nativeModelRoot: binding.BundleDir, sourcePath: input.SourcePath, sourceInfo: proto.Clone(info).(*runtimev1.LocalAppAudioInfo), nativeOutDir: out, includeInstrument: request.GetIncludeInstrumentParts(), python: python, spleeterGroup: group, nativeCLIArgs: []string{python.ScriptPath, "--model-root", binding.BundleDir, "--group", fmt.Sprint(group), "--audio", input.SourcePath, "--output-dir", out}}, nil
}
