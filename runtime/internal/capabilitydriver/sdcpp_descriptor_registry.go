package capabilitydriver

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/ggufmeta"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"gopkg.in/yaml.v3"
)

//go:embed descriptors/sdcpp_descriptors.yaml
var embeddedSDCppDescriptorsYAML []byte

const (
	StableDiffusionGenericCheckpointRecipeID = "sdcpp.checkpoint.generic"
	StableDiffusionGenericSplitRecipeID      = "sdcpp.split.generic"
	StableDiffusionVideoWireDialect          = "sdcpp.video"
	StableDiffusionUpscaleWireDialect        = "sdcpp.upscale"

	StableDiffusionVideoImplementationID   = StableDiffusionImplementationID
	StableDiffusionVideoDriverID           = StableDiffusionDriverID
	StableDiffusionVideoDriverDialect      = "stable-diffusion.cpp/minimax-h3-video-generate/v1"
	StableDiffusionVideoCapabilityContract = "video.generate"
	StableDiffusionVideoRecipeID           = "minimax-h3"
	HyperFlowH3VideoRecipeID               = "hyperflow-h3-flash"
	HyperFlowH3VideoDialect                = "stable-diffusion.cpp/hyperflow-h3-flash-video-generate/v1"

	StableDiffusionVideoFL2VARequirementID   = "diffusion.fl2va"
	StableDiffusionVideoRef2VARequirementID  = "diffusion.ref2va"
	StableDiffusionVideoEncoderRequirementID = "encoder.h3-combined"
	StableDiffusionVideoVAERequirementID     = "vae.video"
	StableDiffusionAudioVAERequirementID     = "vae.audio"
	stableDiffusionVideoMaxFrames            = 512
	stableDiffusionVideoMaxDurationSec       = 20

	stableDiffusionVideoReferenceImageFeature = aicapabilities.FeatureInputImage

	Wan22VideoImplementationID = "local.video.generate.wan22.stable-diffusion-cpp"
	Wan22VideoDialect          = "stable-diffusion.cpp/wan22-ti2v-video-generate/v1"
	Wan22VideoRecipeID         = "wan22-ti2v-5b"
	wan22MainSlot              = "diffusion.wan22-ti2v"
	wan22EncoderSlot           = "encoder.umt5-xxl"

	ImageUpscaleContract    = "image.upscale"
	VideoUpscaleContract    = "video.upscale"
	UpscaleImplementationID = "local.media.upscale.stable-diffusion-cpp"
	UpscaleDriverID         = "nimi.runtime.driver.stable-diffusion-cpp.upscale"
	UpscaleDriverDialect    = "stable-diffusion.cpp/media-upscale/v1"
	UpscaleTransformerSlot  = "upscale.transformer"
	UpscaleVAESlot          = "upscale.vae"
)

// SDCppImageSlotDescriptor describes one embedded slot contract for an image
// generation recipe or generic primitive.
type SDCppImageSlotDescriptor struct {
	Label                    string   `yaml:"label"`
	ResourceKind             string   `yaml:"resource_kind,omitempty"`
	ArtifactRole             string   `yaml:"artifact_role,omitempty"`
	Formats                  []string `yaml:"formats"`
	CompatibleFamilies       []string `yaml:"compatible_families,omitempty"`
	GGUFArchitectures        []string `yaml:"gguf_architectures,omitempty"`
	GGUFArchitectureFamilies []string `yaml:"gguf_architecture_families,omitempty"`
	GGUFFamilies             []string `yaml:"gguf_families,omitempty"`
	TensorContract           string   `yaml:"tensor_contract,omitempty"`
	ProbeBytes               int64    `yaml:"probe_bytes,omitempty"`
}

func (s SDCppImageSlotDescriptor) clone() SDCppImageSlotDescriptor {
	s.Formats = append([]string(nil), s.Formats...)
	s.CompatibleFamilies = append([]string(nil), s.CompatibleFamilies...)
	s.GGUFArchitectures = append([]string(nil), s.GGUFArchitectures...)
	s.GGUFArchitectureFamilies = append([]string(nil), s.GGUFArchitectureFamilies...)
	s.GGUFFamilies = append([]string(nil), s.GGUFFamilies...)
	return s
}

func (s *SDCppImageSlotDescriptor) clonePtr() *SDCppImageSlotDescriptor {
	if s == nil {
		return nil
	}
	c := s.clone()
	return &c
}

// SDCppImageCapabilitiesDescriptor describes the runtime input/output
// capabilities of one sd.cpp image recipe or primitive.
type SDCppImageCapabilitiesDescriptor struct {
	SupportsReferenceImages bool `yaml:"supports_reference_images"`
	RequiresReferenceOrInit bool `yaml:"requires_reference_or_init"`
	SupportsInitImage       bool `yaml:"supports_init_image"`
	SupportsMask            bool `yaml:"supports_mask"`
	SupportsControl         bool `yaml:"supports_control"`
	SupportsNegativePrompt  bool `yaml:"supports_negative_prompt"`
	SupportsStrength        bool `yaml:"supports_strength"`
	MaxN                    int  `yaml:"max_n"`
	DimensionAlignment      int  `yaml:"dimension_alignment"`
}

// SDCppImageExecutionDefaultsDescriptor declares default execution options for
// an sd.cpp image recipe or primitive.
type SDCppImageExecutionDefaultsDescriptor struct {
	Steps                   int     `yaml:"steps"`
	CFGScale                float64 `yaml:"cfg_scale"`
	Width                   int     `yaml:"width"`
	Height                  int     `yaml:"height"`
	Seed                    int64   `yaml:"seed"`
	Sampler                 string  `yaml:"sampler,omitempty"`
	Scheduler               string  `yaml:"scheduler,omitempty"`
	FlowShift               float64 `yaml:"flow_shift,omitempty"`
	FixedFlowShift          bool    `yaml:"fixed_flow_shift,omitempty"`
	LockedExecution         bool    `yaml:"locked_execution,omitempty"`
	DiffusionFlashAttention bool    `yaml:"diffusion_flash_attention,omitempty"`
	OffloadParamsToCPU      bool    `yaml:"offload_params_to_cpu,omitempty"`
}

// SDCppImageDescriptor is one embedded image recipe or generic primitive
// loaded from descriptors/sdcpp_descriptors.yaml.
type SDCppImageDescriptor struct {
	RecipeID                  string                                `yaml:"recipe_id"`
	Revision                  string                                `yaml:"revision"`
	Title                     string                                `yaml:"title"`
	CapabilityContract        string                                `yaml:"capability_contract"`
	ImplementationID          string                                `yaml:"implementation_id"`
	DriverID                  string                                `yaml:"driver_id"`
	DriverDialect             string                                `yaml:"driver_dialect"`
	WireDialect               string                                `yaml:"wire_dialect"`
	Verified                  bool                                  `yaml:"verified"`
	Primitive                 string                                `yaml:"primitive,omitempty"`
	IsCheckpoint              bool                                  `yaml:"is_checkpoint"`
	QwenZeroCondT             bool                                  `yaml:"qwen_zero_cond_t,omitempty"`
	ModelFamily               string                                `yaml:"model_family"`
	PackageFamily             string                                `yaml:"package_family"`
	HostPlatforms             []string                              `yaml:"host_platforms"`
	SupportedFeatures         []string                              `yaml:"supported_features"`
	RequiresInputImageFeature bool                                  `yaml:"requires_input_image_feature"`
	SlotDisplayLabels         map[string]string                     `yaml:"slot_display_labels"`
	MainSlot                  SDCppImageSlotDescriptor              `yaml:"main_slot"`
	TextEncoderSlot           *SDCppImageSlotDescriptor             `yaml:"text_encoder_slot,omitempty"`
	VAESlot                   *SDCppImageSlotDescriptor             `yaml:"vae_slot,omitempty"`
	CLIPLSlot                 *SDCppImageSlotDescriptor             `yaml:"clip_l_slot,omitempty"`
	UncondDiffusionSlot       *SDCppImageSlotDescriptor             `yaml:"uncond_diffusion_slot,omitempty"`
	ControlNetSlot            *SDCppImageSlotDescriptor             `yaml:"controlnet_slot,omitempty"`
	Capabilities              SDCppImageCapabilitiesDescriptor      `yaml:"capabilities"`
	DefaultExecution          SDCppImageExecutionDefaultsDescriptor `yaml:"default_execution"`
}

// Clone returns a deep copy of d.
func (d SDCppImageDescriptor) Clone() SDCppImageDescriptor {
	d.HostPlatforms = append([]string(nil), d.HostPlatforms...)
	d.SupportedFeatures = append([]string(nil), d.SupportedFeatures...)
	d.SlotDisplayLabels = cloneStringMap(d.SlotDisplayLabels)
	d.MainSlot = d.MainSlot.clone()
	d.TextEncoderSlot = d.TextEncoderSlot.clonePtr()
	d.VAESlot = d.VAESlot.clonePtr()
	d.CLIPLSlot = d.CLIPLSlot.clonePtr()
	d.UncondDiffusionSlot = d.UncondDiffusionSlot.clonePtr()
	d.ControlNetSlot = d.ControlNetSlot.clonePtr()
	return d
}

// Identity returns the exact three-part implementation identity for d.
func (d SDCppImageDescriptor) Identity() Identity {
	return Identity{
		ImplementationID: d.ImplementationID,
		DriverID:         d.DriverID,
		DriverDialect:    d.DriverDialect,
	}
}

// RecipeDescriptor projects d into the canonical Registry RecipeDescriptor.
func (d SDCppImageDescriptor) RecipeDescriptor() RecipeDescriptor {
	return RecipeDescriptor{
		RecipeID:           d.RecipeID,
		RecipeRevision:     d.Revision,
		Title:              d.Title,
		CapabilityContract: d.CapabilityContract,
		Identity:           d.Identity(),
		DefaultOptions:     map[string]any{},
		SupportedFeatures:  append([]string(nil), d.SupportedFeatures...),
		SlotDisplayLabels:  cloneStringMap(d.SlotDisplayLabels),
	}
}

// SDCppVideoSlotDescriptor describes one slot in an sd.cpp video recipe.
type SDCppVideoSlotDescriptor struct {
	ID           string `yaml:"id"`
	Role         string `yaml:"role"`
	ResourceKind string `yaml:"resource_kind"`
	ArtifactRole string `yaml:"artifact_role,omitempty"`
	Format       string `yaml:"format"`
	DisplayLabel string `yaml:"display_label"`
	ProbeBytes   int64  `yaml:"probe_bytes,omitempty"`
}

// SDCppVideoExecutionDefaultsDescriptor declares default video execution params.
type SDCppVideoExecutionDefaultsDescriptor struct {
	CFGScale                float64 `yaml:"cfg_scale"`
	FlowShift               float64 `yaml:"flow_shift"`
	SampleSteps             int     `yaml:"sample_steps"`
	SampleMethod            string  `yaml:"sample_method,omitempty"`
	Scheduler               string  `yaml:"scheduler,omitempty"`
	DiffusionFlashAttention bool    `yaml:"diffusion_flash_attention"`
	OffloadToCPU            bool    `yaml:"offload_to_cpu"`
	RNG                     string  `yaml:"rng"`
}

// SDCppVideoDescriptor is one embedded sd.cpp video recipe loaded from
// descriptors/sdcpp_descriptors.yaml.
type SDCppVideoDescriptor struct {
	RecipeID              string                                `yaml:"recipe_id"`
	Revision              string                                `yaml:"revision"`
	Title                 string                                `yaml:"title"`
	CapabilityContract    string                                `yaml:"capability_contract"`
	ImplementationID      string                                `yaml:"implementation_id"`
	DriverID              string                                `yaml:"driver_id"`
	DriverDialect         string                                `yaml:"driver_dialect"`
	WireDialect           string                                `yaml:"wire_dialect"`
	Verified              bool                                  `yaml:"verified"`
	EngineFamily          string                                `yaml:"engine_family"`
	HyperFlow             bool                                  `yaml:"hyperflow"`
	HostPlatforms         []string                              `yaml:"host_platforms"`
	SupportedFeatures     []string                              `yaml:"supported_features"`
	AudioRequired         bool                                  `yaml:"audio_required"`
	FPS                   int                                   `yaml:"fps"`
	DefaultWidth          int                                   `yaml:"default_width"`
	DefaultHeight         int                                   `yaml:"default_height"`
	DefaultFrames         int                                   `yaml:"default_frames"`
	DefaultSeed           int64                                 `yaml:"default_seed"`
	MaxFrames             int                                   `yaml:"max_frames"`
	MaxDurationSec        int                                   `yaml:"max_duration_sec"`
	FrameStride           int                                   `yaml:"frame_stride"`
	FrameOffset           int                                   `yaml:"frame_offset"`
	DimensionAlignment    int                                   `yaml:"dimension_alignment"`
	MaxPixels             int64                                 `yaml:"max_pixels,omitempty"`
	SupportedModes        []string                              `yaml:"supported_modes"`
	SupportedResolutions  []string                              `yaml:"supported_resolutions"`
	SupportedAspectRatios []string                              `yaml:"supported_aspect_ratios"`
	DefaultExecution      SDCppVideoExecutionDefaultsDescriptor `yaml:"default_execution"`
	Slots                 []SDCppVideoSlotDescriptor            `yaml:"slots"`
}

// Clone returns a deep copy of d.
func (d SDCppVideoDescriptor) Clone() SDCppVideoDescriptor {
	d.HostPlatforms = append([]string(nil), d.HostPlatforms...)
	d.SupportedFeatures = append([]string(nil), d.SupportedFeatures...)
	d.SupportedModes = append([]string(nil), d.SupportedModes...)
	d.SupportedResolutions = append([]string(nil), d.SupportedResolutions...)
	d.SupportedAspectRatios = append([]string(nil), d.SupportedAspectRatios...)
	d.Slots = append([]SDCppVideoSlotDescriptor(nil), d.Slots...)
	return d
}

// Identity returns the exact three-part implementation identity for d.
func (d SDCppVideoDescriptor) Identity() Identity {
	return Identity{
		ImplementationID: d.ImplementationID,
		DriverID:         d.DriverID,
		DriverDialect:    d.DriverDialect,
	}
}

// RecipeDescriptor projects d into the canonical Registry RecipeDescriptor.
func (d SDCppVideoDescriptor) RecipeDescriptor() RecipeDescriptor {
	labels := make(map[string]string, len(d.Slots))
	for _, slot := range d.Slots {
		labels[slot.ID] = slot.DisplayLabel
	}
	return RecipeDescriptor{
		RecipeID:           d.RecipeID,
		RecipeRevision:     d.Revision,
		Title:              d.Title,
		CapabilityContract: d.CapabilityContract,
		Identity:           d.Identity(),
		DefaultOptions:     map[string]any{},
		SupportedFeatures:  append([]string(nil), d.SupportedFeatures...),
		SlotDisplayLabels:  labels,
	}
}

// SDCppUpscaleDescriptor is one embedded sd.cpp super-resolution recipe loaded
// from descriptors/sdcpp_descriptors.yaml.
type SDCppUpscaleDescriptor struct {
	RecipeID            string            `yaml:"recipe_id"`
	Revision            string            `yaml:"revision"`
	Title               string            `yaml:"title"`
	CapabilityContract  string            `yaml:"capability_contract"`
	ImplementationID    string            `yaml:"implementation_id"`
	DriverID            string            `yaml:"driver_id"`
	DriverDialect       string            `yaml:"driver_dialect"`
	WireDialect         string            `yaml:"wire_dialect"`
	Verified            bool              `yaml:"verified"`
	ModelID             string            `yaml:"model_id"`
	Family              string            `yaml:"family"`
	RequiredScale       uint32            `yaml:"required_scale"`
	DefaultScale        uint32            `yaml:"default_scale"`
	DefaultSeed         int64             `yaml:"default_seed"`
	TransformerContract string            `yaml:"transformer_contract"`
	VAEContract         string            `yaml:"vae_contract"`
	HostPlatforms       []string          `yaml:"host_platforms"`
	SupportedFeatures   []string          `yaml:"supported_features"`
	SlotDisplayLabels   map[string]string `yaml:"slot_display_labels"`
}

// Clone returns a deep copy of d.
func (d SDCppUpscaleDescriptor) Clone() SDCppUpscaleDescriptor {
	d.HostPlatforms = append([]string(nil), d.HostPlatforms...)
	d.SupportedFeatures = append([]string(nil), d.SupportedFeatures...)
	d.SlotDisplayLabels = cloneStringMap(d.SlotDisplayLabels)
	return d
}

// Identity returns the exact three-part implementation identity for d.
func (d SDCppUpscaleDescriptor) Identity() Identity {
	return Identity{
		ImplementationID: d.ImplementationID,
		DriverID:         d.DriverID,
		DriverDialect:    d.DriverDialect,
	}
}

// RecipeDescriptor projects d into the canonical Registry RecipeDescriptor.
func (d SDCppUpscaleDescriptor) RecipeDescriptor() RecipeDescriptor {
	return RecipeDescriptor{
		RecipeID:           d.RecipeID,
		RecipeRevision:     d.Revision,
		Title:              d.Title,
		CapabilityContract: d.CapabilityContract,
		Identity:           d.Identity(),
		DefaultOptions:     map[string]any{},
		SupportedFeatures:  append([]string(nil), d.SupportedFeatures...),
		SlotDisplayLabels:  cloneStringMap(d.SlotDisplayLabels),
	}
}

type sdcppDescriptorsDocument struct {
	SchemaVersion  int                      `yaml:"schema_version"`
	ImageRecipes   []SDCppImageDescriptor   `yaml:"image_recipes"`
	VideoRecipes   []SDCppVideoDescriptor   `yaml:"video_recipes"`
	UpscaleRecipes []SDCppUpscaleDescriptor `yaml:"upscale_recipes"`
}

type sdcppDescriptorsTable struct {
	imageRecipes   []SDCppImageDescriptor
	imageByID      map[string]SDCppImageDescriptor
	videoRecipes   []SDCppVideoDescriptor
	videoByID      map[string]SDCppVideoDescriptor
	upscaleRecipes []SDCppUpscaleDescriptor
	upscaleByID    map[string]SDCppUpscaleDescriptor
}

var (
	sdcppDescriptorsOnce   sync.Once
	sdcppDescriptorsCached sdcppDescriptorsTable
	sdcppDescriptorsErr    error
)

func loadSDCppDescriptorsTable() sdcppDescriptorsTable {
	sdcppDescriptorsOnce.Do(func() {
		sdcppDescriptorsCached, sdcppDescriptorsErr = parseSDCppDescriptorsYAML(embeddedSDCppDescriptorsYAML)
	})
	if sdcppDescriptorsErr != nil {
		panic(fmt.Sprintf("load embedded descriptors/sdcpp_descriptors.yaml: %v", sdcppDescriptorsErr))
	}
	return sdcppDescriptorsCached
}

func parseSDCppDescriptorsYAML(raw []byte) (sdcppDescriptorsTable, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return sdcppDescriptorsTable{}, fmt.Errorf("sdcpp descriptors YAML is empty")
	}
	var doc sdcppDescriptorsDocument
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(&doc); err != nil {
		return sdcppDescriptorsTable{}, fmt.Errorf("decode sdcpp descriptors YAML: %w", err)
	}
	if doc.SchemaVersion != 1 {
		return sdcppDescriptorsTable{}, fmt.Errorf("unsupported sdcpp descriptors schema_version %d", doc.SchemaVersion)
	}
	if len(doc.ImageRecipes) == 0 || len(doc.VideoRecipes) == 0 || len(doc.UpscaleRecipes) == 0 {
		return sdcppDescriptorsTable{}, fmt.Errorf("sdcpp descriptors require image_recipes, video_recipes, and upscale_recipes")
	}
	seenRecipeIDs := make(map[string]struct{}, len(doc.ImageRecipes)+len(doc.VideoRecipes)+len(doc.UpscaleRecipes))
	table := sdcppDescriptorsTable{
		imageRecipes:   make([]SDCppImageDescriptor, 0, len(doc.ImageRecipes)),
		imageByID:      make(map[string]SDCppImageDescriptor, len(doc.ImageRecipes)),
		videoRecipes:   make([]SDCppVideoDescriptor, 0, len(doc.VideoRecipes)),
		videoByID:      make(map[string]SDCppVideoDescriptor, len(doc.VideoRecipes)),
		upscaleRecipes: make([]SDCppUpscaleDescriptor, 0, len(doc.UpscaleRecipes)),
		upscaleByID:    make(map[string]SDCppUpscaleDescriptor, len(doc.UpscaleRecipes)),
	}
	for _, rawImage := range doc.ImageRecipes {
		desc, err := validateSDCppImageDescriptor(rawImage)
		if err != nil {
			return sdcppDescriptorsTable{}, err
		}
		if _, dup := seenRecipeIDs[desc.RecipeID]; dup {
			return sdcppDescriptorsTable{}, fmt.Errorf("duplicate sdcpp recipe_id %q", desc.RecipeID)
		}
		seenRecipeIDs[desc.RecipeID] = struct{}{}
		table.imageRecipes = append(table.imageRecipes, desc)
		table.imageByID[desc.RecipeID] = desc
	}
	for _, rawVideo := range doc.VideoRecipes {
		desc, err := validateSDCppVideoDescriptor(rawVideo)
		if err != nil {
			return sdcppDescriptorsTable{}, err
		}
		if _, dup := seenRecipeIDs[desc.RecipeID]; dup {
			return sdcppDescriptorsTable{}, fmt.Errorf("duplicate sdcpp recipe_id %q", desc.RecipeID)
		}
		seenRecipeIDs[desc.RecipeID] = struct{}{}
		table.videoRecipes = append(table.videoRecipes, desc)
		table.videoByID[desc.RecipeID] = desc
	}
	for _, rawUpscale := range doc.UpscaleRecipes {
		desc, err := validateSDCppUpscaleDescriptor(rawUpscale)
		if err != nil {
			return sdcppDescriptorsTable{}, err
		}
		if _, dup := seenRecipeIDs[desc.RecipeID]; dup {
			return sdcppDescriptorsTable{}, fmt.Errorf("duplicate sdcpp recipe_id %q", desc.RecipeID)
		}
		seenRecipeIDs[desc.RecipeID] = struct{}{}
		table.upscaleRecipes = append(table.upscaleRecipes, desc)
		table.upscaleByID[desc.RecipeID] = desc
	}
	return table, nil
}

func validateSDCppImageDescriptor(raw SDCppImageDescriptor) (SDCppImageDescriptor, error) {
	desc := raw.Clone()
	desc.RecipeID = strings.TrimSpace(desc.RecipeID)
	desc.Revision = strings.TrimSpace(desc.Revision)
	desc.Title = strings.TrimSpace(desc.Title)
	desc.CapabilityContract = strings.TrimSpace(desc.CapabilityContract)
	desc.ImplementationID = strings.TrimSpace(desc.ImplementationID)
	desc.DriverID = strings.TrimSpace(desc.DriverID)
	desc.DriverDialect = strings.TrimSpace(desc.DriverDialect)
	desc.WireDialect = strings.TrimSpace(desc.WireDialect)
	desc.Primitive = strings.TrimSpace(desc.Primitive)
	desc.ModelFamily = strings.TrimSpace(desc.ModelFamily)
	desc.PackageFamily = strings.TrimSpace(desc.PackageFamily)
	if desc.RecipeID == "" || desc.Title == "" || desc.ModelFamily == "" || desc.PackageFamily == "" {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q missing required identity fields", desc.RecipeID)
	}
	if desc.Revision == "" {
		desc.Revision = "1"
	}
	if desc.CapabilityContract != StableDiffusionCapabilityContract {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q has invalid capability_contract %q", desc.RecipeID, desc.CapabilityContract)
	}
	if desc.WireDialect != StableDiffusionWireDialect {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q has invalid wire_dialect %q", desc.RecipeID, desc.WireDialect)
	}
	if err := ValidateWireDialect(desc.WireDialect); err != nil {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q: %w", desc.RecipeID, err)
	}
	if desc.ImplementationID == "" || desc.DriverID == "" || desc.DriverDialect == "" {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q missing driver identity", desc.RecipeID)
	}
	if len(desc.HostPlatforms) == 0 {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q requires host_platforms", desc.RecipeID)
	}
	for i, platform := range desc.HostPlatforms {
		platform = strings.ToLower(strings.TrimSpace(platform))
		if platform == "" {
			return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q has empty host platform", desc.RecipeID)
		}
		desc.HostPlatforms[i] = platform
	}
	if err := validateSDCppImageSlot(desc.RecipeID, "main_slot", &desc.MainSlot); err != nil {
		return SDCppImageDescriptor{}, err
	}
	if desc.IsCheckpoint {
		if desc.TextEncoderSlot != nil || desc.VAESlot != nil || desc.CLIPLSlot != nil || desc.UncondDiffusionSlot != nil {
			return SDCppImageDescriptor{}, fmt.Errorf("checkpoint image descriptor %q cannot declare split companion slots", desc.RecipeID)
		}
		if desc.ControlNetSlot != nil {
			if err := validateSDCppImageSlot(desc.RecipeID, "controlnet_slot", desc.ControlNetSlot); err != nil {
				return SDCppImageDescriptor{}, err
			}
		}
	} else {
		if desc.TextEncoderSlot == nil || desc.VAESlot == nil {
			return SDCppImageDescriptor{}, fmt.Errorf("split image descriptor %q requires text_encoder_slot and vae_slot", desc.RecipeID)
		}
		if err := validateSDCppImageSlot(desc.RecipeID, "text_encoder_slot", desc.TextEncoderSlot); err != nil {
			return SDCppImageDescriptor{}, err
		}
		if err := validateSDCppImageSlot(desc.RecipeID, "vae_slot", desc.VAESlot); err != nil {
			return SDCppImageDescriptor{}, err
		}
		if desc.CLIPLSlot != nil {
			if err := validateSDCppImageSlot(desc.RecipeID, "clip_l_slot", desc.CLIPLSlot); err != nil {
				return SDCppImageDescriptor{}, err
			}
		}
		if desc.UncondDiffusionSlot != nil {
			if err := validateSDCppImageSlot(desc.RecipeID, "uncond_diffusion_slot", desc.UncondDiffusionSlot); err != nil {
				return SDCppImageDescriptor{}, err
			}
		}
	}
	if desc.Capabilities.MaxN < 1 || desc.Capabilities.MaxN > 4 {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q has invalid max_n %d", desc.RecipeID, desc.Capabilities.MaxN)
	}
	if desc.Capabilities.DimensionAlignment < 8 || desc.Capabilities.DimensionAlignment%8 != 0 {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q has invalid dimension_alignment %d", desc.RecipeID, desc.Capabilities.DimensionAlignment)
	}
	if desc.DefaultExecution.Steps < 1 || desc.DefaultExecution.Steps > 150 ||
		!stableDiffusionDimension(desc.DefaultExecution.Width) || !stableDiffusionDimension(desc.DefaultExecution.Height) ||
		desc.DefaultExecution.CFGScale < 0 || desc.DefaultExecution.CFGScale > 30 ||
		(desc.DefaultExecution.Sampler != "" && !validStableDiffusionSampler(desc.DefaultExecution.Sampler)) ||
		(desc.DefaultExecution.Scheduler != "" && !validStableDiffusionScheduler(desc.DefaultExecution.Scheduler)) {
		return SDCppImageDescriptor{}, fmt.Errorf("image descriptor %q has invalid default_execution", desc.RecipeID)
	}
	return desc, nil
}

func validateSDCppImageSlot(recipeID, name string, slot *SDCppImageSlotDescriptor) error {
	slot.Label = strings.TrimSpace(slot.Label)
	slot.ResourceKind = strings.TrimSpace(slot.ResourceKind)
	slot.ArtifactRole = strings.TrimSpace(slot.ArtifactRole)
	slot.TensorContract = strings.TrimSpace(slot.TensorContract)
	if slot.Label == "" {
		return fmt.Errorf("image descriptor %q %s requires label", recipeID, name)
	}
	if len(slot.Formats) == 0 {
		return fmt.Errorf("image descriptor %q %s requires formats", recipeID, name)
	}
	for i, format := range slot.Formats {
		format = strings.ToLower(strings.TrimSpace(format))
		if format != "gguf" && format != "safetensors" {
			return fmt.Errorf("image descriptor %q %s has unsupported format %q", recipeID, name, format)
		}
		slot.Formats[i] = format
	}
	if slot.ProbeBytes < 0 || slot.ProbeBytes > MaxDriverAssetFormatProbeBytes {
		return fmt.Errorf("image descriptor %q %s has invalid probe_bytes %d", recipeID, name, slot.ProbeBytes)
	}
	return nil
}

func validateSDCppVideoDescriptor(raw SDCppVideoDescriptor) (SDCppVideoDescriptor, error) {
	desc := raw.Clone()
	desc.RecipeID = strings.TrimSpace(desc.RecipeID)
	desc.Revision = strings.TrimSpace(desc.Revision)
	desc.Title = strings.TrimSpace(desc.Title)
	desc.CapabilityContract = strings.TrimSpace(desc.CapabilityContract)
	desc.ImplementationID = strings.TrimSpace(desc.ImplementationID)
	desc.DriverID = strings.TrimSpace(desc.DriverID)
	desc.DriverDialect = strings.TrimSpace(desc.DriverDialect)
	desc.WireDialect = strings.TrimSpace(desc.WireDialect)
	desc.EngineFamily = strings.TrimSpace(desc.EngineFamily)
	if desc.RecipeID == "" || desc.Title == "" {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q missing required identity fields", desc.RecipeID)
	}
	if desc.Revision == "" {
		desc.Revision = "1"
	}
	if desc.CapabilityContract != StableDiffusionVideoCapabilityContract {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q has invalid capability_contract %q", desc.RecipeID, desc.CapabilityContract)
	}
	if desc.WireDialect != StableDiffusionVideoWireDialect {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q has invalid wire_dialect %q", desc.RecipeID, desc.WireDialect)
	}
	if err := ValidateWireDialect(desc.WireDialect); err != nil {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q: %w", desc.RecipeID, err)
	}
	if desc.EngineFamily != "h3" && desc.EngineFamily != "wan22" {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q has invalid engine_family %q", desc.RecipeID, desc.EngineFamily)
	}
	if desc.ImplementationID == "" || desc.DriverID == "" || desc.DriverDialect == "" {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q missing driver identity", desc.RecipeID)
	}
	if len(desc.HostPlatforms) == 0 || len(desc.Slots) == 0 {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q requires host_platforms and slots", desc.RecipeID)
	}
	for i, platform := range desc.HostPlatforms {
		platform = strings.ToLower(strings.TrimSpace(platform))
		if platform == "" {
			return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q has empty host platform", desc.RecipeID)
		}
		desc.HostPlatforms[i] = platform
	}
	if desc.FPS <= 0 || desc.DefaultWidth <= 0 || desc.DefaultHeight <= 0 || desc.DefaultFrames <= 0 ||
		desc.MaxFrames <= 0 || desc.MaxDurationSec <= 0 || desc.FrameStride <= 0 || desc.DimensionAlignment <= 0 {
		return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q has invalid video geometry/duration constraints", desc.RecipeID)
	}
	seenSlots := make(map[string]struct{}, len(desc.Slots))
	for i := range desc.Slots {
		slot := &desc.Slots[i]
		slot.ID = strings.TrimSpace(slot.ID)
		slot.Role = strings.ToLower(strings.TrimSpace(slot.Role))
		slot.ResourceKind = strings.TrimSpace(slot.ResourceKind)
		slot.ArtifactRole = strings.TrimSpace(slot.ArtifactRole)
		slot.Format = strings.ToLower(strings.TrimSpace(slot.Format))
		slot.DisplayLabel = strings.TrimSpace(slot.DisplayLabel)
		if slot.ID == "" || slot.DisplayLabel == "" || (slot.Role != "main" && slot.Role != "companion") ||
			(slot.Format != "gguf" && slot.Format != "safetensors") ||
			sdcppVideoAssetKind(slot.ResourceKind) == runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED {
			return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q slot %q is invalid", desc.RecipeID, slot.ID)
		}
		if _, dup := seenSlots[slot.ID]; dup {
			return SDCppVideoDescriptor{}, fmt.Errorf("video descriptor %q has duplicate slot %q", desc.RecipeID, slot.ID)
		}
		seenSlots[slot.ID] = struct{}{}
	}
	return desc, nil
}

func validateSDCppUpscaleDescriptor(raw SDCppUpscaleDescriptor) (SDCppUpscaleDescriptor, error) {
	desc := raw.Clone()
	desc.RecipeID = strings.TrimSpace(desc.RecipeID)
	desc.Revision = strings.TrimSpace(desc.Revision)
	desc.Title = strings.TrimSpace(desc.Title)
	desc.CapabilityContract = strings.TrimSpace(desc.CapabilityContract)
	desc.ImplementationID = strings.TrimSpace(desc.ImplementationID)
	desc.DriverID = strings.TrimSpace(desc.DriverID)
	desc.DriverDialect = strings.TrimSpace(desc.DriverDialect)
	desc.WireDialect = strings.TrimSpace(desc.WireDialect)
	desc.ModelID = strings.TrimSpace(desc.ModelID)
	desc.Family = strings.TrimSpace(desc.Family)
	desc.TransformerContract = strings.TrimSpace(desc.TransformerContract)
	desc.VAEContract = strings.TrimSpace(desc.VAEContract)
	if desc.RecipeID == "" || desc.Title == "" || desc.ModelID == "" || desc.Family == "" || desc.TransformerContract == "" || desc.VAEContract == "" {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q missing required fields", desc.RecipeID)
	}
	if desc.Revision == "" {
		desc.Revision = "1"
	}
	if desc.CapabilityContract != ImageUpscaleContract && desc.CapabilityContract != VideoUpscaleContract {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q has invalid capability_contract %q", desc.RecipeID, desc.CapabilityContract)
	}
	if desc.WireDialect != StableDiffusionUpscaleWireDialect {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q has invalid wire_dialect %q", desc.RecipeID, desc.WireDialect)
	}
	if err := ValidateWireDialect(desc.WireDialect); err != nil {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q: %w", desc.RecipeID, err)
	}
	if desc.ImplementationID == "" || desc.DriverID == "" || desc.DriverDialect == "" {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q missing driver identity", desc.RecipeID)
	}
	if desc.RequiredScale != 0 && desc.RequiredScale != 2 && desc.RequiredScale != 4 {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q has invalid required_scale %d", desc.RecipeID, desc.RequiredScale)
	}
	if desc.DefaultScale != 2 && desc.DefaultScale != 4 {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q has invalid default_scale %d", desc.RecipeID, desc.DefaultScale)
	}
	if len(desc.HostPlatforms) == 0 {
		return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q requires host_platforms", desc.RecipeID)
	}
	for i, platform := range desc.HostPlatforms {
		platform = strings.ToLower(strings.TrimSpace(platform))
		if platform == "" {
			return SDCppUpscaleDescriptor{}, fmt.Errorf("upscale descriptor %q has empty host platform", desc.RecipeID)
		}
		desc.HostPlatforms[i] = platform
	}
	return desc, nil
}

// SDCppImageDescriptors returns a deep copy of all embedded sd.cpp image
// descriptors (curated recipes and generic primitives).
func SDCppImageDescriptors() []SDCppImageDescriptor {
	table := loadSDCppDescriptorsTable()
	out := make([]SDCppImageDescriptor, len(table.imageRecipes))
	for i, desc := range table.imageRecipes {
		out[i] = desc.Clone()
	}
	return out
}

// LookupSDCppImageDescriptor resolves one image recipe or generic primitive
// from descriptors/sdcpp_descriptors.yaml.
func LookupSDCppImageDescriptor(recipeID string) (SDCppImageDescriptor, bool) {
	table := loadSDCppDescriptorsTable()
	desc, ok := table.imageByID[strings.TrimSpace(recipeID)]
	if !ok {
		return SDCppImageDescriptor{}, false
	}
	return desc.Clone(), true
}

// SDCppVideoDescriptors returns a deep copy of all embedded sd.cpp video
// descriptors.
func SDCppVideoDescriptors() []SDCppVideoDescriptor {
	table := loadSDCppDescriptorsTable()
	out := make([]SDCppVideoDescriptor, len(table.videoRecipes))
	for i, desc := range table.videoRecipes {
		out[i] = desc.Clone()
	}
	return out
}

// LookupSDCppVideoDescriptor resolves one video recipe descriptor from
// descriptors/sdcpp_descriptors.yaml.
func LookupSDCppVideoDescriptor(recipeID string) (SDCppVideoDescriptor, bool) {
	table := loadSDCppDescriptorsTable()
	desc, ok := table.videoByID[strings.TrimSpace(recipeID)]
	if !ok {
		return SDCppVideoDescriptor{}, false
	}
	return desc.Clone(), true
}

// SDCppUpscaleDescriptors returns a deep copy of all embedded sd.cpp upscale
// descriptors.
func SDCppUpscaleDescriptors() []SDCppUpscaleDescriptor {
	table := loadSDCppDescriptorsTable()
	out := make([]SDCppUpscaleDescriptor, len(table.upscaleRecipes))
	for i, desc := range table.upscaleRecipes {
		out[i] = desc.Clone()
	}
	return out
}

// LookupSDCppUpscaleDescriptor resolves one upscale recipe descriptor from
// descriptors/sdcpp_descriptors.yaml.
func LookupSDCppUpscaleDescriptor(recipeID string) (SDCppUpscaleDescriptor, bool) {
	table := loadSDCppDescriptorsTable()
	desc, ok := table.upscaleByID[strings.TrimSpace(recipeID)]
	if !ok {
		return SDCppUpscaleDescriptor{}, false
	}
	return desc.Clone(), true
}

func cloneStringMap(in map[string]string) map[string]string {
	if in == nil {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func sdcppProfileHasVerifiedSlotBinding(bindings []ProfileBindingFacts, requirementID string) bool {
	for _, binding := range bindings {
		if strings.TrimSpace(binding.RequirementID) != requirementID {
			continue
		}
		if strings.TrimSpace(binding.ModelAssetID) != "" &&
			canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) {
			return true
		}
	}
	return false
}

// DeclaredRecipes implements RecipeCatalogDriver for StableDiffusionImageDriver.
func (StableDiffusionImageDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	table := loadSDCppDescriptorsTable()
	var out []RecipeDescriptor
	for _, desc := range table.imageRecipes {
		if capabilityContract != "" && desc.CapabilityContract != capabilityContract {
			continue
		}
		if identity != (Identity{}) && desc.Identity() != identity {
			continue
		}
		out = append(out, desc.RecipeDescriptor())
	}
	return out
}

// -----------------------------------------------------------------------------
// Consolidated standalone diffusion checkpoint probing
// (retired: stablediffusion_checkpoint.go)
// -----------------------------------------------------------------------------

// DiffusionCheckpointLayout identifies a verified standalone checkpoint layout
// detected from bounded safetensors header facts.
type DiffusionCheckpointLayout string

const (
	DiffusionCheckpointLayoutNone DiffusionCheckpointLayout = ""
	DiffusionCheckpointLayoutSDXL DiffusionCheckpointLayout = "sdxl"
	DiffusionCheckpointLayoutSD1  DiffusionCheckpointLayout = "sd1"
)

// ProbeStandaloneDiffusionCheckpoint recognizes self-contained SD 1.x and SDXL
// base files for acquisition and reports the detected layout so callers can
// disclose host recipe availability before download.
// @nimi-authority: rule.nimi.runtime.local-compute.r015
func ProbeStandaloneDiffusionCheckpoint(source io.Reader, size int64) (DiffusionCheckpointLayout, error) {
	header, tensors, err := readSafetensorsHeader(source, size)
	if errors.Is(err, errInvalidSafetensorsHeader) {
		return DiffusionCheckpointLayoutNone, nil
	}
	if err != nil {
		return DiffusionCheckpointLayoutNone, err
	}
	if !matchTensorShapes(tensors, map[string][]int64{
		"model.diffusion_model.input_blocks.0.0.weight":      {320, 4, 3, 3},
		"model.diffusion_model.out.2.weight":                 {4, 320, 3, 3},
		"first_stage_model.encoder.conv_in.weight":           {128, 3, 3, 3},
		"first_stage_model.encoder.mid.block_1.norm1.weight": {512},
		"first_stage_model.decoder.conv_in.weight":           {512, 4, 3, 3},
		"first_stage_model.decoder.mid.block_1.norm1.weight": {512},
		"first_stage_model.decoder.conv_out.weight":          {3, 128, 3, 3},
	}) {
		return DiffusionCheckpointLayoutNone, nil
	}
	sd1 := matchTensorShapes(tensors, map[string][]int64{
		"cond_stage_model.transformer.text_model.embeddings.token_embedding.weight":    {49408, 768},
		"cond_stage_model.transformer.text_model.encoder.layers.11.layer_norm2.weight": {768},
		"model.diffusion_model.middle_block.1.transformer_blocks.0.attn2.to_k.weight":  {1280, 768},
		"model.diffusion_model.output_blocks.11.0.in_layers.0.weight":                  {640},
	})
	sdxl := matchesSDXLTensors("sdxl-base-checkpoint", tensors) && matchTensorShapes(tensors, map[string][]int64{
		"conditioner.embedders.0.transformer.text_model.encoder.layers.11.layer_norm2.weight": {768},
		"conditioner.embedders.1.model.transformer.resblocks.31.ln_2.weight":                  {1280},
		"model.diffusion_model.middle_block.1.transformer_blocks.0.attn2.to_k.weight":         {1280, 2048},
		"model.diffusion_model.output_blocks.8.0.in_layers.0.weight":                          {640},
	})
	var layout DiffusionCheckpointLayout
	switch {
	case sdxl:
		layout = DiffusionCheckpointLayoutSDXL
	case sd1:
		layout = DiffusionCheckpointLayoutSD1
	default:
		return DiffusionCheckpointLayoutNone, nil
	}
	offsets := make([][]int64, 0, len(tensors))
	for _, t := range tensors {
		if !validCheckpointTensorSize(t, size) {
			return DiffusionCheckpointLayoutNone, nil
		}
		offsets = append(offsets, t.DataOffsets)
	}
	slices.SortFunc(offsets, func(a, b []int64) int {
		return cmp.Or(cmp.Compare(a[0], b[0]), cmp.Compare(a[1], b[1]))
	})
	var end int64
	for _, span := range offsets {
		if span[0] != end {
			return DiffusionCheckpointLayoutNone, nil
		}
		end = span[1]
	}
	if end <= 0 || end != size-int64(len(header)) {
		return DiffusionCheckpointLayoutNone, nil
	}
	return layout, nil
}

func validCheckpointTensorSize(t safetensorsTensorFact, fileSize int64) bool {
	var n int64
	switch t.DType {
	case "BOOL", "U8", "I8", "F8_E4M3", "F8_E5M2":
		n = 1
	case "F16", "BF16", "I16", "U16":
		n = 2
	case "F32", "I32", "U32":
		n = 4
	case "F64", "I64", "U64":
		n = 8
	default:
		return false
	}
	for _, dim := range t.Shape {
		if dim < 0 || (n != 0 && dim > fileSize/n) {
			return false
		}
		n *= dim
	}
	return n == t.DataOffsets[1]-t.DataOffsets[0]
}

// -----------------------------------------------------------------------------
// Consolidated SDXL ControlNet, FLUX, Qwen Image, and MiniMax-H3-Image tensor
// contracts (retired: stablediffusion_controlnet.go, stablediffusion_flux.go,
// stablediffusion_minimax_h3_image.go)
// -----------------------------------------------------------------------------

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func sdxlControlNetTensorContract(contract string, probe []byte) bool {
	tensors, ok := safetensorsTensorFacts(probe)
	if !ok {
		return false
	}
	return matchesSDXLTensors(contract, tensors)
}

func matchesSDXLTensors(contract string, tensors map[string]safetensorsTensorFact) bool {
	var expected map[string][]int64
	switch contract {
	case "sdxl-base-checkpoint":
		expected = map[string][]int64{
			"model.diffusion_model.input_blocks.0.0.weight":                                    {320, 4, 3, 3},
			"conditioner.embedders.0.transformer.text_model.embeddings.token_embedding.weight": {49408, 768},
			"conditioner.embedders.1.model.token_embedding.weight":                             {49408, 1280},
			"first_stage_model.decoder.conv_in.weight":                                         {512, 4, 3, 3},
		}
	case "sdxl-controlnet-union-promax":
		expected = map[string][]int64{
			"task_embedding": {8, 320},
			"controlnet_cond_embedding.conv_in.weight": {16, 3, 3, 3},
			"controlnet_down_blocks.0.weight":          {320, 320, 1, 1},
		}
	default:
		return false
	}
	return matchTensorShapes(tensors, expected)
}

func validSDXLControlType(value string) bool {
	return slices.Contains([]string{"openpose", "depth", "scribble", "canny", "normal", "segment", "tile", "repaint"}, value)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r064
// These contracts describe the architecture accepted by the pinned sd.cpp
// loader. Names, catalog recommendations and filenames are not model identity.
func stableDiffusionCLIPLRequirement() *LocalCapabilityRequirement {
	desc, ok := LookupSDCppImageDescriptor(StableDiffusionFluxSchnellRecipeID)
	if !ok || desc.CLIPLSlot == nil {
		return stableDiffusionRequirement(StableDiffusionCLIPLRequirementID,
			LocalCapabilityRequirementRoleCompanion,
			"auxiliary", 0, "CLIP-L text encoder", map[string]any{
				"asset_kind": "auxiliary", "artifact_role": "text_encoder",
				"compatible_families": []any{"clip-l"}, "format": "safetensors", "tensor_contract": "clip-l-768",
			})
	}
	slot := desc.CLIPLSlot
	return stableDiffusionRequirement(StableDiffusionCLIPLRequirementID,
		LocalCapabilityRequirementRoleCompanion,
		slot.ResourceKind, 0, slot.Label, map[string]any{
			"asset_kind": slot.ResourceKind, "artifact_role": slot.ArtifactRole,
			"compatible_families": stableDiffusionAnyStrings(slot.CompatibleFamilies),
			"format":              slot.Formats[0], "tensor_contract": slot.TensorContract,
		})
}

func stableDiffusionCLIPLRequirementValid(requirement *LocalCapabilityRequirement) bool {
	return stableDiffusionRequirementShape(requirement, StableDiffusionCLIPLRequirementID, "auxiliary", 0) &&
		requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED &&
		proto.Equal(requirement.GetCompatibilityConstraints(), stableDiffusionCLIPLRequirement().GetCompatibilityConstraints())
}

func stableDiffusionSafetensorsContractFamily(contract string, probe []byte) (string, bool) {
	switch contract {
	case "minimax-h3-image-pdd", "minimax-h3-image-vae":
		return stableDiffusionMiniMaxH3SafetensorsFamily(contract, probe)
	case "sdxl-base-checkpoint":
		if sdxlControlNetTensorContract(contract, probe) {
			return StableDiffusionSDXLRecipeID, true
		}
		return "", false
	case "sdxl-controlnet-union-promax":
		if sdxlControlNetTensorContract(contract, probe) {
			return contract, true
		}
		return "", false
	case "clip-l-768":
	default:
		return stableDiffusionVAETensorContractFamily(contract, probe)
	}
	tensors, ok := safetensorsTensorFacts(probe)
	if !ok {
		return "", false
	}
	for name, shape := range map[string][]int64{
		"text_model.embeddings.token_embedding.weight":         {49408, 768},
		"text_model.embeddings.position_embedding.weight":      {77, 768},
		"text_model.encoder.layers.0.self_attn.q_proj.weight":  {768, 768},
		"text_model.encoder.layers.11.self_attn.q_proj.weight": {768, 768},
		"text_model.final_layer_norm.weight":                   {768},
	} {
		fact, exists := tensors[name]
		if !exists || !slices.Equal(fact.Shape, shape) || (fact.DType != "F16" && fact.DType != "F32" && fact.DType != "BF16") {
			return "", false
		}
	}
	if _, exists := tensors["text_model.encoder.layers.12.self_attn.q_proj.weight"]; exists {
		return "", false
	}
	return "clip-l", true
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func stableDiffusionGGUFTensorContractValid(contract string, summary ggufmeta.Summary) bool {
	switch contract {
	case "qwen-image-21-diffusion":
		// Upstream identifies Qwen Image 2.1 by its text normalization tensor.
		return slices.Equal(summary.TensorShapes["txt_in.text_norm.weight"], []uint64{4096}) &&
			slices.Equal(summary.TensorShapes["img_in.weight"], []uint64{64, 4096})
	case "qwen3-vl-8b-encoder":
		return ggufmeta.LLMDetectedArchitecture(summary) == "qwen3vl" &&
			slices.Equal(summary.TensorShapes["token_embd.weight"], []uint64{4096, 151936}) &&
			slices.Equal(summary.TensorShapes["output_norm.weight"], []uint64{4096})
	case "minimax-h3-qwen3-vl-encoder":
		return stableDiffusionMiniMaxH3EncoderValid(summary)
	case "flux3-klein":
		// This GGUF has no general.architecture metadata. The distilled flow-map
		// tensors and exact encoder/latent dimensions establish the model contract.
		for name, shape := range map[string][]uint64{
			"emb_in.image.weight": {128, 3072}, "emb_in.image_cond.weight": {128, 3072}, "txt_in.weight": {20480, 3072},
			"ref_time_in.in_layer.weight": {256, 3072}, "content_mode_blocks.image.4.q_proj.weight": {3072, 3072},
			"content_mode_blocks.image_cond.4.q_proj.weight": {3072, 3072}, "txt_mode_blocks.4.q_proj.weight": {3072, 3072},
			"single_blocks.0.mlp_in.weight": {3072, 18432}, "single_blocks.27.mlp_out.weight": {9216, 3072}, "final_layer.image.linear.weight": {3072, 128},
		} {
			if !slices.Equal(summary.TensorShapes[name], shape) {
				return false
			}
		}
		for _, prefix := range []string{"content_mode_blocks.image.5.", "content_mode_blocks.image_cond.5.", "txt_mode_blocks.5.", "single_blocks.28."} {
			for _, name := range summary.TensorNames {
				if strings.HasPrefix(name, prefix) {
					return false
				}
			}
		}
		return true
	case "qwen3-vl-4b-encoder":
		if ggufmeta.LLMDetectedArchitecture(summary) != "qwen3vl" {
			return false
		}
		for name, shape := range map[string][]uint64{"token_embd.weight": {2560, 151936}, "output_norm.weight": {2560}, "blk.0.attn_q.weight": {2560, 4096}, "blk.35.attn_output.weight": {4096, 2560}, "blk.35.ffn_up.weight": {2560, 9728}} {
			if !slices.Equal(summary.TensorShapes[name], shape) {
				return false
			}
		}

		for key, want := range map[string]uint64{"qwen3vl.embedding_length": 2560, "qwen3vl.block_count": 36, "qwen3vl.feed_forward_length": 9728, "qwen3vl.attention.head_count": 32, "qwen3vl.attention.head_count_kv": 8} {
			found := false
			for _, entry := range summary.Entries {
				if entry.Key == key {
					if found || !entry.HasUint64Value || entry.Uint64Value != want {
						return false
					}
					found = true
				}
			}
			if !found {
				return false
			}
		}
		return true
	case "flux1-schnell":
		if ggufmeta.LLMDetectedArchitecture(summary) != "flux" {
			return false
		}
		for _, name := range summary.TensorNames {
			if strings.HasPrefix(name, "guidance_in.") {
				return false
			}
		}
		for name, shape := range map[string][]uint64{
			"img_in.weight": {64, 3072}, "txt_in.weight": {4096, 3072},
			"vector_in.in_layer.weight":             {768, 3072},
			"double_blocks.18.img_attn.proj.weight": {3072, 3072},
			"single_blocks.37.linear1.weight":       {3072, 21504},
			"final_layer.linear.weight":             {3072, 64},
		} {
			if !slices.Equal(summary.TensorShapes[name], shape) {
				return false
			}
		}
		return true
	case "t5-v1_1-xxl-encoder":
		if ggufmeta.LLMDetectedArchitecture(summary) != "t5encoder" {
			return false
		}
		for name, shape := range map[string][]uint64{
			"token_embd.weight": {4096, 32128}, "enc.blk.0.attn_q.weight": {4096, 4096},
			"enc.blk.23.ffn_up.weight": {4096, 10240}, "enc.output_norm.weight": {4096},
		} {
			if !slices.Equal(summary.TensorShapes[name], shape) {
				return false
			}
		}
		for key, expected := range map[string]uint64{
			"t5encoder.embedding_length": 4096, "t5encoder.feed_forward_length": 10240,
			"t5encoder.block_count": 24, "t5encoder.attention.head_count": 64,
		} {
			found := false
			for _, entry := range summary.Entries {
				if entry.Key == key {
					if found || !entry.HasUint64Value || entry.Uint64Value != expected {
						return false
					}
					found = true
				}
			}
			if !found {
				return false
			}
		}
		return true
	default:
		return false
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func stableDiffusionMiniMaxH3SafetensorsFamily(contract string, probe []byte) (string, bool) {
	tensors, ok := safetensorsTensorFacts(probe)
	if !ok {
		return "", false
	}
	if contract == "minimax-h3-image-vae" {
		if slices.Equal(tensors["decoder.x_embedder.weight"].Shape, []int64{1024, 24}) &&
			slices.Equal(tensors["decoder.proj_out.weight"].Shape, []int64{768, 1024}) &&
			slices.Equal(tensors["encoder.conv_out.weight"].Shape, []int64{48, 1024, 3, 3, 3}) {
			return "minimax-h3-image-vae", true
		}
		return "", false
	}
	for name, shape := range map[string][]int64{
		"condition_proj.weight":          {5376, 5120},
		"video_patch_proj.weight":        {5376, 96},
		"blocks.0.attn.qkv_proj.weight":  {21504, 5376},
		"blocks.49.attn.qkv_proj.weight": {21504, 5376},
		"final_layer.video_out.weight":   {576, 5376},
	} {
		if !slices.Equal(tensors[name].Shape, shape) {
			return "", false
		}
	}
	if _, hasAudio := tensors["audio_patch_proj.weight"]; hasAudio {
		return "", false
	}
	switch tensors["blocks.0.attn.qkv_proj.weight"].DType {
	case "BF16", "F16":
	case "I8":
		if !slices.Equal(tensors["blocks.0.attn.qkv_proj.weight_scale"].Shape, []int64{21504, 1}) ||
			!slices.Equal(tensors["blocks.0.attn.qkv_proj.comfy_quant"].Shape, []int64{72}) {
			return "", false
		}
	default:
		return "", false
	}
	return StableDiffusionMiniMaxH3ImageRecipeID, true
}

func stableDiffusionMiniMaxH3EncoderValid(summary ggufmeta.Summary) bool {
	// The combined checkpoint uses native tensor names and has no architecture
	// metadata. The last language layer and DeepStack projections identify it.
	for name, shape := range map[string][]uint64{
		"model.embed_tokens.weight":                        {5120, 151936},
		"model.layers.0.self_attn.q_proj.weight":           {5120, 8192},
		"model.layers.49.mlp.up_proj.weight":               {5120, 25600},
		"visual.deepstack_merger_list.0.linear_fc2.weight": {4608, 5120},
		"visual.deepstack_merger_list.1.linear_fc2.weight": {4608, 5120},
		"visual.deepstack_merger_list.2.linear_fc2.weight": {4608, 5120},
	} {
		if !slices.Equal(summary.TensorShapes[name], shape) {
			return false
		}
	}
	for _, name := range summary.TensorNames {
		if strings.HasPrefix(name, "model.layers.50.") || name == "model.norm.weight" {
			return false
		}
	}
	return true
}

// -----------------------------------------------------------------------------
// Consolidated StableDiffusionVideoDriver & HyperFlow H3 Flash
// (retired: stablediffusion_video.go, stablediffusion_hyperflow.go)
// -----------------------------------------------------------------------------

// StableDiffusionVideoDriver owns the stable-diffusion.cpp MiniMax-H3 and
// HyperFlow H3 Flash video dialects backed by descriptors/sdcpp_descriptors.yaml.
type StableDiffusionVideoDriver struct{ hyperFlow bool }

var (
	_ RecipeCatalogDriver        = StableDiffusionVideoDriver{}
	_ CapabilityProfileProjector = StableDiffusionVideoDriver{}
)

type stableDiffusionVideoSlotSpec struct {
	id           string
	role         LocalCapabilityRequirementRole
	resourceKind string
	assetKind    runtimev1.LocalAssetKind
	artifactRole string
	format       string
	displayLabel string
	probeBytes   int64
}

func sdcppVideoAssetKind(resourceKind string) runtimev1.LocalAssetKind {
	switch resourceKind {
	case "video":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VIDEO
	case "chat":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_CHAT
	case "auxiliary":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_AUXILIARY
	case "vae":
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VAE
	default:
		return runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_UNSPECIFIED
	}
}

func sdcppVideoRoleProto(role string) LocalCapabilityRequirementRole {
	if role == "main" {
		return LocalCapabilityRequirementRoleMain
	}
	return LocalCapabilityRequirementRoleCompanion
}

func sdcppVideoSlotsFromDescriptor(desc SDCppVideoDescriptor) []stableDiffusionVideoSlotSpec {
	slots := make([]stableDiffusionVideoSlotSpec, 0, len(desc.Slots))
	for _, slot := range desc.Slots {
		slots = append(slots, stableDiffusionVideoSlotSpec{
			id:           slot.ID,
			role:         sdcppVideoRoleProto(slot.Role),
			resourceKind: slot.ResourceKind,
			assetKind:    sdcppVideoAssetKind(slot.ResourceKind),
			artifactRole: slot.ArtifactRole,
			format:       slot.Format,
			displayLabel: slot.DisplayLabel,
			probeBytes:   slot.ProbeBytes,
		})
	}
	return slots
}

func mustSDCppVideoDescriptor(recipeID string) SDCppVideoDescriptor {
	desc, ok := LookupSDCppVideoDescriptor(recipeID)
	if !ok {
		panic(fmt.Sprintf("embedded sdcpp video descriptor %q not found", recipeID))
	}
	return desc
}

var (
	stableDiffusionVideoSlots = sdcppVideoSlotsFromDescriptor(mustSDCppVideoDescriptor(StableDiffusionVideoRecipeID))
	wan22Slots                = sdcppVideoSlotsFromDescriptor(mustSDCppVideoDescriptor(Wan22VideoRecipeID))
)

func (driver StableDiffusionVideoDriver) recipeID() string {
	if driver.hyperFlow {
		return HyperFlowH3VideoRecipeID
	}
	return StableDiffusionVideoRecipeID
}

func (driver StableDiffusionVideoDriver) descriptor() SDCppVideoDescriptor {
	return mustSDCppVideoDescriptor(driver.recipeID())
}

func (driver StableDiffusionVideoDriver) dialect() string {
	return driver.descriptor().DriverDialect
}

func (driver StableDiffusionVideoDriver) slots() []stableDiffusionVideoSlotSpec {
	return sdcppVideoSlotsFromDescriptor(driver.descriptor())
}

func (driver StableDiffusionVideoDriver) slot(id string) (stableDiffusionVideoSlotSpec, bool) {
	for _, slot := range driver.slots() {
		if slot.id == id {
			return slot, true
		}
	}
	return stableDiffusionVideoSlotSpec{}, false
}

// DeclaredRecipes implements RecipeCatalogDriver for StableDiffusionVideoDriver.
func (driver StableDiffusionVideoDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	desc := driver.descriptor()
	if capabilityContract != "" && desc.CapabilityContract != capabilityContract {
		return nil
	}
	if identity != (Identity{}) && desc.Identity() != identity {
		return nil
	}
	return []RecipeDescriptor{desc.RecipeDescriptor()}
}

// ProjectCapabilityProfile implements CapabilityProfileProjector for
// StableDiffusionVideoDriver using canonical wire dialect sdcpp.video.
func (driver StableDiffusionVideoDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	desc := driver.descriptor()
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != desc.CapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && recipeID != desc.RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if platform := strings.ToLower(strings.TrimSpace(ctx.PlatformTuple)); platform != "" && !contains(desc.HostPlatforms, platform) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if _, reason := driver.parseConfig(ctx.PortableConfig); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}
	for _, feature := range ctx.ConfiguredFeatures {
		if strings.TrimSpace(feature) != stableDiffusionVideoReferenceImageFeature {
			return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
		}
	}

	one := uint32(1)
	durations := make([]uint32, 0, desc.MaxDurationSec)
	for sec := 1; sec <= desc.MaxDurationSec; sec++ {
		durations = append(durations, uint32(sec))
	}
	spec := &CapabilityProfileSpec{
		ContextWindowTokens: nil,
		WireDialect:         desc.WireDialect,
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleReference,
				MediaKind:         MediaKindImage,
				MinItems:          0,
				MaxItems:          &one,
				AcceptedMIMETypes: []string{"image/png", "image/jpeg", "image/webp"},
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		},
		Video: &VideoCapabilityProfileSpec{
			SupportedModes:           append([]string(nil), desc.SupportedModes...),
			SupportedResolutions:     append([]string(nil), desc.SupportedResolutions...),
			SupportedAspectRatios:    append([]string(nil), desc.SupportedAspectRatios...),
			SupportedDurationSeconds: durations,
			SupportsGenerateAudio:    desc.AudioRequired,
			SupportsReturnLastFrame:  true,
			SupportsNegativePrompt:   true,
			SupportsSeed:             true,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	verificationState := VerificationStateUnverified
	if desc.Verified && sdcppProfileHasVerifiedSlotBinding(ctx.Bindings, StableDiffusionVideoFL2VARequirementID) {
		verificationState = VerificationStateVerified
	}
	return normalized, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver StableDiffusionVideoDriver) ImplementationSupportedFeatures(recipeID string) ([]string, runtimev1.LocalCapabilityReason) {
	desc := driver.descriptor()
	if strings.TrimSpace(recipeID) != desc.RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return append([]string(nil), desc.SupportedFeatures...), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver StableDiffusionVideoDriver) EffectiveRequestDefaults(_ string, _ *structpb.Struct) map[string]string {
	desc := driver.descriptor()
	return map[string]string{
		"options.resolution": strconv.Itoa(desc.DefaultWidth) + "x" + strconv.Itoa(desc.DefaultHeight),
		"options.frames":     strconv.Itoa(desc.DefaultFrames),
		"options.seed":       strconv.FormatInt(desc.DefaultSeed, 10),
	}
}

// ProjectRecipe keeps the MiniMax-H3 recipe identity in the versioned Driver
// dialect. Catalog metadata decorates the five projected slots but cannot
// create a second topology or pin a model content identity.
func (driver StableDiffusionVideoDriver) ProjectRecipe(recipeID string, options *structpb.Struct, supportedFeatures []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if strings.TrimSpace(recipeID) != driver.recipeID() {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	return driver.Interpret(InterpretInput{RecipeID: recipeID, PortableConfig: options, SupportedFeatures: supportedFeatures})
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func (driver StableDiffusionVideoDriver) ProjectRecipeForHost(recipeID string, options *structpb.Struct, supportedFeatures []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	desc := driver.descriptor()
	if !contains(desc.HostPlatforms, strings.ToLower(strings.TrimSpace(platform))) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return driver.ProjectRecipe(recipeID, options, supportedFeatures)
}

func (driver StableDiffusionVideoDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	slot, ok := driver.slot(input.Requirement.GetRequirementId())
	if !ok || filepath.Ext(strings.ToLower(input.Entry.RelativePath)) != "."+slot.format {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor := ModelAssetDescriptor{Kind: slot.assetKind, Engine: "media", FormatProbe: input.Entry.FormatProbe}
	if slot.artifactRole != "" {
		descriptor.ArtifactRoles = []string{slot.artifactRole}
	}
	return validatedModelAssetBindingProjection(input, descriptor, 0, driver.ValidateBinding)
}

type stableDiffusionVideoPortableConfig struct {
	recipe stableDiffusionVideoRecipe
}

type stableDiffusionVideoRecipe struct {
	cfgScale                float64
	flowShift               float64
	sampleMethod            string
	scheduler               string
	diffusionFlashAttention bool
	offloadToCPU            bool
	rng                     string
}

func defaultStableDiffusionVideoRecipe() stableDiffusionVideoRecipe {
	exec := mustSDCppVideoDescriptor(StableDiffusionVideoRecipeID).DefaultExecution
	return stableDiffusionVideoRecipe{
		cfgScale:                exec.CFGScale,
		flowShift:               exec.FlowShift,
		sampleMethod:            exec.SampleMethod,
		scheduler:               exec.Scheduler,
		diffusionFlashAttention: exec.DiffusionFlashAttention,
		offloadToCPU:            exec.OffloadToCPU,
		rng:                     exec.RNG,
	}
}

func (driver StableDiffusionVideoDriver) sampleSteps() int {
	return driver.descriptor().DefaultExecution.SampleSteps
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func (driver StableDiffusionVideoDriver) parseConfig(value *structpb.Struct) (stableDiffusionVideoPortableConfig, runtimev1.LocalCapabilityReason) {
	config, reason := parseStableDiffusionVideoPortableConfig(value)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !driver.hyperFlow {
		return config, reason
	}
	if config.recipe.cfgScale != 1 || config.recipe.flowShift != 12 ||
		(config.recipe.sampleMethod != "" && config.recipe.sampleMethod != "euler") || config.recipe.scheduler != "" {
		return stableDiffusionVideoPortableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	config.recipe.sampleMethod = "euler"
	return config, reason
}

func hyperFlowH3TransformerProbeValid(probe []byte) bool {
	tensors, ok := safetensorsTensorFacts(probe)
	if !ok {
		return false
	}
	for name, shape := range map[string][]int64{
		"hyperflow_gate": {1}, "hyperflow_sigmas": {7},
		"video_patch_proj.weight": {5376, 96}, "audio_patch_proj.weight": {5376, 32},
		"condition_proj.weight": {5376, 5120}, "final_layer.video_out.weight": {96, 5376},
	} {
		if !slices.Equal(tensors[name].Shape, shape) {
			return false
		}
	}
	return true
}

func solH3VAEProbeValid(probe []byte) bool {
	tensors, ok := safetensorsTensorFacts(probe)
	return ok && slices.Equal(tensors["decoder.x_embedder.weight"].Shape, []int64{2048, 24}) &&
		slices.Equal(tensors["decoder.proj_out.weight"].Shape, []int64{3072, 2048}) &&
		slices.Equal(tensors["encoder.conv_out.weight"].Shape, []int64{48, 1024, 3, 3, 3})
}

func (driver StableDiffusionVideoDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	_, reason := driver.parseConfig(input.PortableConfig)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, reason
	}
	for _, feature := range input.SupportedFeatures {
		if feature != stableDiffusionVideoReferenceImageFeature {
			return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
		}
	}
	slots := driver.slots()
	requirements := make([]*LocalCapabilityRequirement, 0, len(slots))
	for _, slot := range slots {
		constraintValues := map[string]any{
			"asset_kind": slot.resourceKind,
			"format":     slot.format,
		}
		// Constraints stay limited to generic facts that asset projection can
		// actually produce: imported assets carry engines such as media/llama
		// and no minimax-h3 family projection exists, so engine/model_family
		// constraints would be unsatisfiable. Exact H3 admission is owned by
		// the bounded content probe in stableDiffusionVideoSlotFormatValid.
		// Passive VAE file imports project no artifact roles. DiT and encoder
		// requirements use only the generic roles produced by formal import.
		if slot.artifactRole != "" {
			constraintValues["artifact_role"] = slot.artifactRole
		}
		constraints, _ := structpb.NewStruct(constraintValues)
		requirements = append(requirements, &LocalCapabilityRequirement{
			RequirementId:            slot.id,
			Role:                     slot.role,
			Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
			ResourceKind:             slot.resourceKind,
			Policy:                   LocalCapabilityRequirementPolicySubstitutable,
			CompatibilityConstraints: constraints,
			OccurrenceOrdinal:        0,
			DisplayLabel:             slot.displayLabel,
		})
	}
	return requirements, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver StableDiffusionVideoDriver) ValidateBinding(
	requirement *LocalCapabilityRequirement,
	binding *ModelAssetExactBinding,
	asset ModelAssetDescriptor,
) runtimev1.LocalCapabilityReason {
	if requirement == nil || binding == nil || binding.GetRequirementId() != requirement.GetRequirementId() {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	slot, ok := driver.slot(requirement.GetRequirementId())
	if !ok || !validStableDiffusionVideoRequirement(requirement, slot) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if strings.TrimSpace(binding.GetModelAssetId()) == "" || strings.TrimSpace(asset.ModelAssetID) == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if !canonicalInvocationSHA256(binding.GetVerifiedContentId(), binding.GetEntrySha256()) ||
		!canonicalInvocationSHA256(asset.VerifiedContentID, asset.EntrySHA256) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_UNVERIFIED
	}
	if binding.GetModelAssetId() != asset.ModelAssetID || binding.GetVerifiedContentId() != asset.VerifiedContentID ||
		binding.GetEntrySha256() != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if asset.Kind != slot.assetKind || (slot.artifactRole != "" && !contains(asset.ArtifactRoles, slot.artifactRole)) ||
		!stableDiffusionVideoSlotFormatValid(slot.id, slot.format, asset.FormatProbe) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (driver StableDiffusionVideoDriver) ValidateCombination(
	requirements []*LocalCapabilityRequirement,
	bindings []*ModelAssetExactBinding,
	assets []ModelAssetDescriptor,
) runtimev1.LocalCapabilityReason {
	slots := driver.slots()
	if len(bindings) < len(slots) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	if len(requirements) != len(slots) || len(bindings) != len(slots) || len(assets) != len(bindings) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	byRequirement := make(map[string]*LocalCapabilityRequirement, len(requirements))
	for index, slot := range slots {
		requirement := requirements[index]
		if !validStableDiffusionVideoRequirement(requirement, slot) {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		byRequirement[slot.id] = requirement
	}
	seen := make(map[string]struct{}, len(bindings))
	for index, binding := range bindings {
		if binding == nil || byRequirement[binding.GetRequirementId()] == nil {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		if _, exists := seen[binding.GetRequirementId()]; exists {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		seen[binding.GetRequirementId()] = struct{}{}
		if reason := driver.ValidateBinding(byRequirement[binding.GetRequirementId()], binding, assets[index]); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return reason
		}
	}
	if len(seen) != len(slots) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func validStableDiffusionVideoRequirement(requirement *LocalCapabilityRequirement, slot stableDiffusionVideoSlotSpec) bool {
	if requirement == nil || requirement.GetRequirementId() != slot.id || requirement.GetRole() != slot.role ||
		requirement.GetResourceKind() != slot.resourceKind || requirement.GetOccurrenceOrdinal() != 0 ||
		requirement.GetDisplayLabel() != slot.displayLabel ||
		requirement.GetPolicy() != LocalCapabilityRequirementPolicySubstitutable ||
		requirement.GetPreferredVerifiedContentId() != "" {
		return false
	}
	constraints := requirement.GetCompatibilityConstraints()
	want := map[string]string{
		"asset_kind": slot.resourceKind,
		"format":     slot.format,
	}
	if slot.artifactRole != "" {
		want["artifact_role"] = slot.artifactRole
	}
	if constraints == nil || len(constraints.GetFields()) != len(want) {
		return false
	}
	for key, expected := range want {
		value := constraints.GetFields()[key]
		text, ok := portableStringValue(value)
		if !ok || text != expected {
			return false
		}
	}
	return true
}

func stableDiffusionVideoSlotFormatValid(requirementID, format string, probe []byte) bool {
	if len(probe) > MaxAssetFormatProbeBytes {
		return false
	}
	switch format {
	case "gguf":
		if len(probe) < 4 || !bytes.Equal(probe[:4], []byte("GGUF")) {
			return false
		}
		signatures := stableDiffusionVideoGGUFSignatures(requirementID)
		return len(signatures) > 0 && probeContainsAll(probe, signatures...)
	case "safetensors":
		if len(probe) < 10 {
			return false
		}
		headerLength := binary.LittleEndian.Uint64(probe[:8])
		if headerLength < 2 || headerLength > MaxSafetensorsHeaderBytes || headerLength > uint64(len(probe)-8) {
			return false
		}
		var header map[string]json.RawMessage
		if json.Unmarshal(probe[8:8+headerLength], &header) != nil || header == nil {
			return false
		}
		switch requirementID {
		case StableDiffusionVideoFL2VARequirementID, StableDiffusionVideoRef2VARequirementID:
			return hyperFlowH3TransformerProbeValid(probe)
		case StableDiffusionVideoVAERequirementID:
			if _, ok := header["decoder.mask_token"]; ok {
				return true
			}
			return solH3VAEProbeValid(probe)
		case StableDiffusionAudioVAERequirementID:
			for name := range header {
				if strings.HasPrefix(name, "dec_in_proj.") {
					return true
				}
			}
			return false
		default:
			return false
		}
	default:
		return false
	}
}

// The two DiT routes deliberately share markers. Slot/binding identity still
// belongs to the original requirement and combination contract.
func stableDiffusionVideoGGUFSignatures(requirementID string) []string {
	switch requirementID {
	case StableDiffusionVideoFL2VARequirementID, StableDiffusionVideoRef2VARequirementID:
		return []string{"blocks.0.adaln_proj.linear.", "condition_proj.", "audio_patch_proj."}
	case StableDiffusionVideoEncoderRequirementID:
		return []string{"visual.deepstack_merger_list."}
	default:
		return nil
	}
}

func probeContainsAll(probe []byte, signatures ...string) bool {
	for _, signature := range signatures {
		if !bytes.Contains(probe, []byte(signature)) {
			return false
		}
	}
	return true
}

func parseStableDiffusionVideoPortableConfig(value *structpb.Struct) (stableDiffusionVideoPortableConfig, runtimev1.LocalCapabilityReason) {
	result := stableDiffusionVideoPortableConfig{
		recipe: defaultStableDiffusionVideoRecipe(),
	}
	if value == nil {
		return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
	}
	for key := range value.GetFields() {
		if key != "executionOptions" {
			return stableDiffusionVideoPortableConfig{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	var reason runtimev1.LocalCapabilityReason
	result.recipe, reason = stableDiffusionVideoRecipeFromValue(value.GetFields()["executionOptions"], result.recipe)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return stableDiffusionVideoPortableConfig{}, reason
	}
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func stableDiffusionVideoRecipeFromValue(
	value *structpb.Value,
	defaults stableDiffusionVideoRecipe,
) (stableDiffusionVideoRecipe, runtimev1.LocalCapabilityReason) {
	if value == nil {
		return defaults, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
	}
	object := value.GetStructValue()
	if object == nil {
		return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	fields := object.GetFields()
	for key := range fields {
		switch key {
		case "cfgScale", "flowShift", "sampleMethod", "scheduler", "diffusionFlashAttention", "offloadParamsToCPU", "rng":
		default:
			return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
	}
	result := defaults
	for key, target := range map[string]*float64{"cfgScale": &result.cfgScale, "flowShift": &result.flowShift} {
		field := fields[key]
		if field == nil {
			continue
		}
		if _, ok := field.Kind.(*structpb.Value_NumberValue); !ok {
			return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		number := field.GetNumberValue()
		if math.IsNaN(number) || math.IsInf(number, 0) || number < 0 || number > math.MaxFloat32 || (key == "cfgScale" && number > 30) {
			return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		*target = number
	}
	for key, target := range map[string]*string{"sampleMethod": &result.sampleMethod, "scheduler": &result.scheduler} {
		field := fields[key]
		if field == nil {
			continue
		}
		text, ok := portableStringValue(field)
		if !ok || !stableDiffusionOptionToken(text) {
			return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		if text == "engine-default" {
			text = ""
		}
		*target = text
	}
	for key, target := range map[string]*bool{
		"diffusionFlashAttention": &result.diffusionFlashAttention,
		"offloadParamsToCPU":      &result.offloadToCPU,
	} {
		field := fields[key]
		if field == nil {
			continue
		}
		if _, ok := field.Kind.(*structpb.Value_BoolValue); !ok {
			return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		*target = field.GetBoolValue()
	}
	if field := fields["rng"]; field != nil {
		text, ok := portableStringValue(field)
		if !ok || (text != "std_default" && text != "cuda" && text != "cpu") {
			return stableDiffusionVideoRecipe{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
		}
		result.rng = text
	}
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func stableDiffusionVideoEngineOptionIdentity(value string) string {
	if value == "" {
		return "engine-default"
	}
	return value
}

func (driver StableDiffusionVideoDriver) PlanVideoInvocation(input VideoInvocationInput) (*VideoInvocationPlan, error) {
	if input.LoadoutID == "" || input.LoadoutID != strings.TrimSpace(input.LoadoutID) {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion video Loadout identity is required"))
	}
	portable, reason := driver.parseConfig(input.PortableConfig)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, invocationError(InvocationFailureInvalidConfig, fmt.Errorf("stable-diffusion video portable config: %s", reason.String()))
	}
	desc := driver.descriptor()
	slots := sdcppVideoSlotsFromDescriptor(desc)
	bindings, err := exactStableDiffusionVideoInvocationBindings(slots, input.ExactBindings)
	if err != nil {
		return nil, invocationError(InvocationFailureInvalidBinding, err)
	}
	request, err := normalizeStableDiffusionVideoRequest(desc, input.Request)
	if err != nil {
		return nil, err
	}

	allBindings := make([]InvocationExactBinding, 0, len(slots))
	for _, slot := range slots {
		allBindings = append(allBindings, bindings[slot.id])
	}
	diffusionRequirementID := StableDiffusionVideoFL2VARequirementID
	if request.conditioningMode == VideoConditioningModeRef2VAImage {
		diffusionRequirementID = StableDiffusionVideoRef2VARequirementID
	}
	loadedIDs := []string{
		diffusionRequirementID,
		StableDiffusionVideoEncoderRequirementID,
		StableDiffusionVideoVAERequirementID,
		StableDiffusionAudioVAERequirementID,
	}
	modelFiles := make([]InvocationExactBinding, 0, len(loadedIDs))
	for _, requirementID := range loadedIDs {
		modelFiles = append(modelFiles, bindings[requirementID])
	}

	identity := desc.Identity()
	hasher := sha256.New()
	for _, value := range []string{
		identity.ImplementationID,
		identity.DriverID,
		identity.DriverDialect,
		string(request.conditioningMode),
		strconv.FormatFloat(portable.recipe.cfgScale, 'g', -1, 64),
		strconv.FormatFloat(portable.recipe.flowShift, 'g', -1, 64),
		stableDiffusionVideoEngineOptionIdentity(portable.recipe.sampleMethod),
		stableDiffusionVideoEngineOptionIdentity(portable.recipe.scheduler),
		strconv.FormatBool(portable.recipe.diffusionFlashAttention),
		strconv.FormatBool(portable.recipe.offloadToCPU),
		portable.recipe.rng,
	} {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	for _, binding := range modelFiles {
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

	return &VideoInvocationPlan{
		processKey:              hex.EncodeToString(hasher.Sum(nil)),
		loadoutID:               input.LoadoutID,
		recipeID:                desc.RecipeID,
		driverIdentity:          identity,
		portableConfig:          cloneStruct(input.PortableConfig),
		exactBindings:           allBindings,
		modelFiles:              modelFiles,
		dependencySources:       cloneInvocationExactDependencySources(input.ExactDependencySources),
		diffusionModelPath:      bindings[diffusionRequirementID].AbsolutePath,
		encoderPath:             bindings[StableDiffusionVideoEncoderRequirementID].AbsolutePath,
		videoVAEPath:            bindings[StableDiffusionVideoVAERequirementID].AbsolutePath,
		audioVAEPath:            bindings[StableDiffusionAudioVAERequirementID].AbsolutePath,
		prompt:                  request.prompt,
		negativePrompt:          request.negativePrompt,
		width:                   request.width,
		height:                  request.height,
		frameCount:              request.frameCount,
		fps:                     desc.FPS,
		seed:                    request.seed,
		audioRequired:           desc.AudioRequired,
		returnLastFrame:         request.returnLastFrame,
		conditioningMode:        request.conditioningMode,
		referenceImage:          request.referenceImage,
		cfgScale:                portable.recipe.cfgScale,
		flowShift:               portable.recipe.flowShift,
		sampleMethod:            portable.recipe.sampleMethod,
		sampleSteps:             driver.sampleSteps(),
		scheduler:               portable.recipe.scheduler,
		diffusionFlashAttention: portable.recipe.diffusionFlashAttention,
		offloadToCPU:            portable.recipe.offloadToCPU,
		rng:                     portable.recipe.rng,
	}, nil
}

func exactStableDiffusionVideoInvocationBindings(slots []stableDiffusionVideoSlotSpec, values []InvocationExactBinding) (map[string]InvocationExactBinding, error) {
	expected := make(map[string]struct{}, len(slots))
	for _, slot := range slots {
		expected[slot.id] = struct{}{}
	}
	bindings := make(map[string]InvocationExactBinding, len(values))
	for _, binding := range values {
		requirementID := strings.TrimSpace(binding.RequirementID)
		if requirementID != binding.RequirementID {
			return nil, fmt.Errorf("stable-diffusion video invocation contains a non-canonical requirement %q", binding.RequirementID)
		}
		if _, ok := expected[requirementID]; !ok {
			return nil, fmt.Errorf("stable-diffusion video invocation contains an unknown requirement %q", binding.RequirementID)
		}
		if _, exists := bindings[requirementID]; exists {
			return nil, fmt.Errorf("stable-diffusion video invocation contains duplicate requirement %q", requirementID)
		}
		if binding.ModelAssetID == "" || binding.ModelAssetID != strings.TrimSpace(binding.ModelAssetID) ||
			binding.VerifiedContentID == "" || binding.VerifiedContentID != strings.TrimSpace(binding.VerifiedContentID) ||
			binding.EntrySHA256 == "" || binding.EntrySHA256 != strings.TrimSpace(binding.EntrySHA256) ||
			!canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) ||
			!filepath.IsAbs(binding.AbsolutePath) || filepath.Clean(binding.AbsolutePath) != binding.AbsolutePath {
			return nil, fmt.Errorf("stable-diffusion video invocation requirement %q is not an exact absolute binding", requirementID)
		}
		bindings[requirementID] = cloneInvocationExactBindings([]InvocationExactBinding{binding})[0]
	}
	for _, slot := range slots {
		if _, ok := bindings[slot.id]; !ok {
			return nil, fmt.Errorf("stable-diffusion video invocation requirement %q is required", slot.id)
		}
	}
	if len(bindings) != len(slots) {
		return nil, fmt.Errorf("stable-diffusion video invocation contains ambiguous bindings")
	}
	return bindings, nil
}

type normalizedStableDiffusionVideoRequest struct {
	prompt           string
	negativePrompt   string
	width            int
	height           int
	frameCount       int
	seed             int64
	returnLastFrame  bool
	conditioningMode VideoConditioningMode
	referenceImage   *VideoResolvedInput
}

func normalizeStableDiffusionVideoRequest(desc SDCppVideoDescriptor, request VideoInvocationRequest) (normalizedStableDiffusionVideoRequest, error) {
	prompt := strings.TrimSpace(request.Prompt)
	if prompt == "" {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate prompt is required"))
	}
	// The canonical ratio profiles keep the 288px short-edge baseline while
	// remaining exactly 32-aligned. Square uses the balanced 384px profile:
	// 16:9=512x288, 4:3=384x288, 1:1=384x384, 3:4=288x384,
	// 9:16=288x512, and 21:9=672x288.
	width, height := request.Width, request.Height
	ratio := strings.TrimSpace(request.Ratio)
	if width == 0 && height == 0 {
		if ratio == "" {
			width, height = desc.DefaultWidth, desc.DefaultHeight
		} else {
			var ok bool
			width, height, ok = stableDiffusionVideoSizeForRatio(ratio)
			if !ok {
				return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate ratio %q cannot determine a local resolution", ratio))
			}
		}
	}
	align := desc.DimensionAlignment
	if align <= 0 {
		align = 32
	}
	if width <= 0 || height <= 0 || width%align != 0 || height%align != 0 {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate width and height must be positive multiples of %d", align))
	}
	if ratio != "" && !stableDiffusionVideoResolutionMatchesRatio(width, height, ratio) {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate resolution %dx%d contradicts ratio %q", width, height, ratio))
	}
	fps := request.FPS
	if fps == 0 {
		fps = desc.FPS
	}
	if fps != desc.FPS {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate fps must be %d", desc.FPS))
	}
	if request.DurationSec < 0 || request.DurationSec > desc.MaxDurationSec || (request.DurationSec > 0 && request.FrameCount > 0) {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate duration and frame count are invalid"))
	}
	frameCount := request.FrameCount
	if request.DurationSec > 0 {
		frameCount = stableDiffusionVideoDurationFrameCount(request.DurationSec)
	} else if frameCount == 0 {
		frameCount = desc.DefaultFrames
	}
	if frameCount < desc.FrameOffset || frameCount > desc.MaxFrames || (frameCount-desc.FrameOffset)%desc.FrameStride != 0 {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate frame count must be %dk+%d and no greater than %d", desc.FrameStride, desc.FrameOffset, desc.MaxFrames))
	}
	// MiniMax-H3 always generates audio. Absence means the caller did not
	// request a control; an explicit false contradicts this exact recipe.
	if desc.AudioRequired && request.GenerateAudio != nil && !*request.GenerateAudio {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate audio is required for MiniMax-H3"))
	}
	result := normalizedStableDiffusionVideoRequest{
		prompt:           prompt,
		negativePrompt:   strings.TrimSpace(request.NegativePrompt),
		width:            width,
		height:           height,
		frameCount:       frameCount,
		seed:             request.Seed,
		returnLastFrame:  request.ReturnLastFrame,
		conditioningMode: VideoConditioningModeFL2VAT2VA,
	}
	if len(request.Inputs) == 0 {
		return result, nil
	}
	if len(request.Inputs) != 1 || request.Inputs[0].Role != VideoInputRoleReferenceImage {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureUnsupported, fmt.Errorf("stable-diffusion H3 supports prompt-only or exactly one reference image"))
	}
	reference := request.Inputs[0]
	if reference.SourceIdentity == "" || reference.SourceIdentity != strings.TrimSpace(reference.SourceIdentity) || len(reference.ImageBytes) == 0 {
		return normalizedStableDiffusionVideoRequest{}, invocationError(InvocationFailureInvalidRequest, fmt.Errorf("video.generate resolved reference image is incomplete"))
	}
	reference.ImageBytes = append([]byte(nil), reference.ImageBytes...)
	result.conditioningMode = VideoConditioningModeRef2VAImage
	result.referenceImage = &reference
	return result, nil
}

func stableDiffusionVideoDurationFrameCount(durationSec int) int {
	target := int(math.Ceil(float64(durationSec) * 24))
	if target <= 5 {
		return 5
	}
	return ((target-5+16)/17)*17 + 5
}

func stableDiffusionVideoSizeForRatio(ratio string) (int, int, bool) {
	switch strings.TrimSpace(ratio) {
	case "16:9":
		return 512, 288, true
	case "4:3":
		return 384, 288, true
	case "1:1":
		return 384, 384, true
	case "3:4":
		return 288, 384, true
	case "9:16":
		return 288, 512, true
	case "21:9":
		return 672, 288, true
	default:
		return 0, 0, false
	}
}

func stableDiffusionVideoResolutionMatchesRatio(width int, height int, ratio string) bool {
	var numerator, denominator int
	switch strings.TrimSpace(ratio) {
	case "16:9":
		numerator, denominator = 16, 9
	case "4:3":
		numerator, denominator = 4, 3
	case "1:1":
		numerator, denominator = 1, 1
	case "3:4":
		numerator, denominator = 3, 4
	case "9:16":
		numerator, denominator = 9, 16
	case "21:9":
		numerator, denominator = 21, 9
	default:
		return false
	}
	return width*denominator == height*numerator
}

// -----------------------------------------------------------------------------
// Consolidated Wan22VideoDriver (retired: stablediffusion_wan22.go)
// -----------------------------------------------------------------------------

// Wan22VideoDriver owns the stable-diffusion.cpp Wan2.2 TI2V 5B video dialect
// backed by descriptors/sdcpp_descriptors.yaml.
type Wan22VideoDriver struct{}

var (
	_ RecipeCatalogDriver        = Wan22VideoDriver{}
	_ CapabilityProfileProjector = Wan22VideoDriver{}
)

func wan22Descriptor() SDCppVideoDescriptor {
	return mustSDCppVideoDescriptor(Wan22VideoRecipeID)
}

func wan22Slot(id string) (stableDiffusionVideoSlotSpec, bool) {
	for _, slot := range wan22Slots {
		if slot.id == id {
			return slot, true
		}
	}
	return stableDiffusionVideoSlotSpec{}, false
}

// DeclaredRecipes implements RecipeCatalogDriver for Wan22VideoDriver.
func (Wan22VideoDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	desc := wan22Descriptor()
	if capabilityContract != "" && desc.CapabilityContract != capabilityContract {
		return nil
	}
	if identity != (Identity{}) && desc.Identity() != identity {
		return nil
	}
	return []RecipeDescriptor{desc.RecipeDescriptor()}
}

// ProjectCapabilityProfile implements CapabilityProfileProjector for
// Wan22VideoDriver using canonical wire dialect sdcpp.video.
func (Wan22VideoDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	desc := wan22Descriptor()
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != desc.CapabilityContract {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	if recipeID := strings.TrimSpace(ctx.RecipeID); recipeID != "" && recipeID != desc.RecipeID {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if platform := strings.ToLower(strings.TrimSpace(ctx.PlatformTuple)); platform != "" && !contains(desc.HostPlatforms, platform) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if _, _, reason := parseWan22Options(ctx.PortableConfig); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, "", reason
	}
	for _, feature := range ctx.ConfiguredFeatures {
		if strings.TrimSpace(feature) != stableDiffusionVideoReferenceImageFeature {
			return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
		}
	}

	one := uint32(1)
	acceptedMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	durations := make([]uint32, 0, desc.MaxDurationSec)
	for sec := 1; sec <= desc.MaxDurationSec; sec++ {
		durations = append(durations, uint32(sec))
	}
	spec := &CapabilityProfileSpec{
		ContextWindowTokens: nil,
		WireDialect:         desc.WireDialect,
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleFirstFrame,
				MediaKind:         MediaKindImage,
				MinItems:          0,
				MaxItems:          &one,
				AcceptedMIMETypes: acceptedMIMEs,
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
			{
				Role:              MediaInputRoleReference,
				MediaKind:         MediaKindImage,
				MinItems:          0,
				MaxItems:          &one,
				AcceptedMIMETypes: acceptedMIMEs,
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		},
		Video: &VideoCapabilityProfileSpec{
			SupportedModes:           append([]string(nil), desc.SupportedModes...),
			SupportedResolutions:     append([]string(nil), desc.SupportedResolutions...),
			SupportedAspectRatios:    append([]string(nil), desc.SupportedAspectRatios...),
			SupportedDurationSeconds: durations,
			SupportsGenerateAudio:    desc.AudioRequired,
			SupportsReturnLastFrame:  true,
			SupportsNegativePrompt:   true,
			SupportsSeed:             true,
		},
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	verificationState := VerificationStateUnverified
	if desc.Verified && sdcppProfileHasVerifiedSlotBinding(ctx.Bindings, wan22MainSlot) {
		verificationState = VerificationStateVerified
	}
	return normalized, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (Wan22VideoDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	desc := wan22Descriptor()
	if recipe != desc.RecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return append([]string(nil), desc.SupportedFeatures...), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (Wan22VideoDriver) EffectiveRequestDefaults(string, *structpb.Struct) map[string]string {
	desc := wan22Descriptor()
	return map[string]string{
		"options.resolution": strconv.Itoa(desc.DefaultWidth) + "x" + strconv.Itoa(desc.DefaultHeight),
		"options.frames":     strconv.Itoa(desc.DefaultFrames),
		"options.seed":       strconv.FormatInt(desc.DefaultSeed, 10),
	}
}

func (d Wan22VideoDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.Interpret(InterpretInput{RecipeID: recipe, PortableConfig: options, SupportedFeatures: features})
}

func (d Wan22VideoDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	desc := wan22Descriptor()
	if !contains(desc.HostPlatforms, strings.ToLower(strings.TrimSpace(platform))) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.dialect-local-diffusion
func (Wan22VideoDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	if input.RecipeID != Wan22VideoRecipeID {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if _, _, reason := parseWan22Options(input.PortableConfig); reason != 0 {
		return nil, reason
	}
	for _, feature := range input.SupportedFeatures {
		if feature != stableDiffusionVideoReferenceImageFeature {
			return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
		}
	}
	result := make([]*LocalCapabilityRequirement, 0, len(wan22Slots))
	for _, slot := range wan22Slots {
		facts := map[string]any{"asset_kind": slot.resourceKind, "format": slot.format}
		if slot.artifactRole != "" {
			facts["artifact_role"] = slot.artifactRole
		}
		constraints, _ := structpb.NewStruct(facts)
		result = append(result, &LocalCapabilityRequirement{
			RequirementId:            slot.id,
			Role:                     slot.role,
			Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
			ResourceKind:             slot.resourceKind,
			Policy:                   LocalCapabilityRequirementPolicySubstitutable,
			CompatibilityConstraints: constraints,
			DisplayLabel:             slot.displayLabel,
		})
	}
	return result, 0
}

func parseWan22Options(value *structpb.Struct) (stableDiffusionVideoRecipe, int, runtimev1.LocalCapabilityReason) {
	exec := wan22Descriptor().DefaultExecution
	recipe := stableDiffusionVideoRecipe{
		cfgScale:                exec.CFGScale,
		flowShift:               exec.FlowShift,
		sampleMethod:            exec.SampleMethod,
		scheduler:               exec.Scheduler,
		diffusionFlashAttention: exec.DiffusionFlashAttention,
		offloadToCPU:            exec.OffloadToCPU,
		rng:                     exec.RNG,
	}
	steps := exec.SampleSteps
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	if value == nil {
		return recipe, steps, 0
	}
	for key := range value.Fields {
		if key != "executionOptions" {
			return recipe, 0, invalid
		}
	}
	options := value.Fields["executionOptions"]
	if options == nil {
		return recipe, steps, 0
	}
	if options.GetStructValue() == nil {
		return recipe, 0, invalid
	}
	copied := proto.Clone(options).(*structpb.Value)
	if field := copied.GetStructValue().Fields["steps"]; field != nil {
		n, ok := field.Kind.(*structpb.Value_NumberValue)
		if !ok || n.NumberValue < 1 || n.NumberValue > 100 || float64(int(n.NumberValue)) != n.NumberValue {
			return recipe, 0, invalid
		}
		steps = int(n.NumberValue)
		delete(copied.GetStructValue().Fields, "steps")
	}
	recipe, reason := stableDiffusionVideoRecipeFromValue(copied, recipe)
	return recipe, steps, reason
}

func (d Wan22VideoDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	slot, ok := wan22Slot(input.Requirement.GetRequirementId())
	if !ok || filepath.Ext(strings.ToLower(input.Entry.RelativePath)) != "."+slot.format {
		return ModelAssetBindingProjection{}, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	descriptor := ModelAssetDescriptor{Kind: slot.assetKind, Engine: "media", FormatProbe: input.Entry.FormatProbe}
	if slot.artifactRole != "" {
		descriptor.ArtifactRoles = []string{slot.artifactRole}
	}
	return validatedModelAssetBindingProjection(input, descriptor, 0, d.ValidateBinding)
}

func (Wan22VideoDriver) ValidateBinding(requirement *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	slot, ok := wan22Slot(requirement.GetRequirementId())
	if !ok || !validStableDiffusionVideoRequirement(requirement, slot) || binding == nil || binding.RequirementId != slot.id {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	if binding.ModelAssetId == "" || asset.ModelAssetID == "" {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_NOT_FOUND
	}
	if !canonicalInvocationSHA256(binding.VerifiedContentId, binding.EntrySha256) || !canonicalInvocationSHA256(asset.VerifiedContentID, asset.EntrySHA256) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_UNVERIFIED
	}
	if binding.ModelAssetId != asset.ModelAssetID || binding.VerifiedContentId != asset.VerifiedContentID || binding.EntrySha256 != asset.EntrySHA256 {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_CONTENT_MISMATCH
	}
	if asset.Kind != slot.assetKind || slot.artifactRole != "" && !contains(asset.ArtifactRoles, slot.artifactRole) || !wan22ProbeValid(slot.id, asset.FormatProbe) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	}
	return 0
}

func (d Wan22VideoDriver) ValidateCombination(requirements []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	if len(bindings) < len(wan22Slots) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_REQUIRED_BINDING_MISSING
	}
	if len(requirements) != len(wan22Slots) || len(bindings) != len(wan22Slots) || len(assets) != len(wan22Slots) {
		return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	}
	byID := map[string]*LocalCapabilityRequirement{}
	for i, slot := range wan22Slots {
		if !validStableDiffusionVideoRequirement(requirements[i], slot) {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
		}
		byID[slot.id] = requirements[i]
	}
	seen := map[string]bool{}
	for i, binding := range bindings {
		if binding == nil || seen[binding.GetRequirementId()] || byID[binding.GetRequirementId()] == nil {
			return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
		}
		seen[binding.RequirementId] = true
		if reason := d.ValidateBinding(byID[binding.RequirementId], binding, assets[i]); reason != 0 {
			return reason
		}
	}
	return 0
}

type wan22Probe struct {
	Schema       string              `json:"schema"`
	Slot         string              `json:"slot"`
	Architecture string              `json:"architecture"`
	Shapes       map[string][]uint64 `json:"shapes"`
}

func (Wan22VideoDriver) ModelAssetFormatProbeBytes(input ModelAssetFormatProbeInput) int64 {
	if input.Entry && input.RecipeID == Wan22VideoRecipeID {
		if slot, ok := wan22Slot(input.RequirementID); ok && slot.probeBytes > 0 {
			return slot.probeBytes
		}
	}
	return MaxAssetFormatProbeBytes
}

func (d Wan22VideoDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if !input.Entry {
		return nil, nil
	}
	slot, ok := wan22Slot(input.RequirementID)
	if !ok || input.RecipeID != Wan22VideoRecipeID || filepath.Ext(strings.ToLower(input.RelativePath)) != "."+slot.format {
		return nil, fmt.Errorf("Wan2.2 probe contract mismatch")
	}
	if slot.format == "safetensors" {
		return readSDDeclaredSafetensorsHeader(source, size)
	}
	reader, err := newGGUFProbeReader(source, size, d.ModelAssetFormatProbeBytes(input))
	if err != nil {
		return nil, err
	}
	summary, err := ggufmeta.Inspect(reader)
	if err != nil {
		return nil, err
	}
	if err = reader.actualFailure(); err != nil {
		return nil, err
	}
	architecture, _ := summary.StringValue("general.architecture")
	facts := wan22Probe{Schema: "wan22-gguf/v1", Slot: slot.id, Architecture: architecture, Shapes: map[string][]uint64{}}
	for _, name := range []string{"patch_embedding.weight", "head.head.weight", "text_embedding.0.weight", "blocks.29.self_attn.q.weight", "token_embd.weight", "enc.blk.23.attn_q.weight"} {
		if shape, ok := summary.TensorShapes[name]; ok {
			facts.Shapes[name] = shape
		}
	}
	data, err := json.Marshal(facts)
	if err != nil {
		return nil, err
	}
	if !wan22ProbeValid(slot.id, data) {
		return nil, fmt.Errorf("Wan2.2 model tensor contract mismatch")
	}
	return data, nil
}

func wan22ProbeValid(slot string, data []byte) bool {
	if len(data) > MaxAssetFormatProbeBytes {
		return false
	}
	if slot == StableDiffusionVideoVAERequirementID {
		if len(data) < 10 {
			return false
		}
		size := binary.LittleEndian.Uint64(data[:8])
		if size < 2 || size > uint64(len(data)-8) {
			return false
		}
		var tensors map[string]struct {
			Shape []uint64 `json:"shape"`
		}
		if json.Unmarshal(data[8:8+size], &tensors) != nil {
			return false
		}
		return slices.Equal(tensors["decoder.conv1.weight"].Shape, []uint64{1024, 48, 3, 3, 3}) && slices.Equal(tensors["encoder.conv1.weight"].Shape, []uint64{160, 12, 3, 3, 3}) && slices.Equal(tensors["conv2.weight"].Shape, []uint64{48, 48, 1, 1, 1})
	}
	var facts wan22Probe
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&facts) != nil || decoder.Decode(new(any)) != io.EOF || facts.Schema != "wan22-gguf/v1" || facts.Slot != slot {
		return false
	}
	if slot == wan22MainSlot {
		return facts.Architecture == "wan" && slices.Equal(facts.Shapes["patch_embedding.weight"], []uint64{2, 2, 1, 48, 3072}) && slices.Equal(facts.Shapes["head.head.weight"], []uint64{3072, 192}) && slices.Equal(facts.Shapes["text_embedding.0.weight"], []uint64{4096, 3072}) && slices.Equal(facts.Shapes["blocks.29.self_attn.q.weight"], []uint64{3072, 3072})
	}
	return slot == wan22EncoderSlot && facts.Architecture == "t5encoder" && slices.Equal(facts.Shapes["token_embd.weight"], []uint64{4096, 256384}) && slices.Equal(facts.Shapes["enc.blk.23.attn_q.weight"], []uint64{4096, 4096})
}

func (Wan22VideoDriver) PlanVideoInvocation(input VideoInvocationInput) (*VideoInvocationPlan, error) {
	bad := func(kind InvocationFailureKind, message string) (*VideoInvocationPlan, error) {
		return nil, invocationError(kind, fmt.Errorf("%s", message))
	}
	if input.LoadoutID == "" || input.LoadoutID != strings.TrimSpace(input.LoadoutID) {
		return bad(InvocationFailureInvalidConfig, "Wan2.2 Loadout identity is required")
	}
	desc := wan22Descriptor()
	recipe, steps, reason := parseWan22Options(input.PortableConfig)
	if reason != 0 {
		return bad(InvocationFailureInvalidConfig, "invalid Wan2.2 options")
	}
	bindings := map[string]InvocationExactBinding{}
	for _, binding := range input.ExactBindings {
		_, known := wan22Slot(binding.RequirementID)
		_, duplicate := bindings[binding.RequirementID]
		if !known || duplicate || binding.ModelAssetID == "" || !canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) || !filepath.IsAbs(binding.AbsolutePath) || filepath.Clean(binding.AbsolutePath) != binding.AbsolutePath {
			return bad(InvocationFailureInvalidBinding, "Wan2.2 requires three exact independent bindings")
		}
		bindings[binding.RequirementID] = binding
	}
	if len(bindings) != len(wan22Slots) {
		return bad(InvocationFailureInvalidBinding, "Wan2.2 requires transformer, UMT5 and VAE")
	}
	r := input.Request
	if strings.TrimSpace(r.Prompt) == "" || r.Seed < 0 || r.Seed > 2147483647 || r.GenerateAudio != nil && *r.GenerateAudio {
		return bad(InvocationFailureInvalidRequest, "Wan2.2 requires a prompt, nonnegative 31-bit seed and silent output")
	}
	width, height := r.Width, r.Height
	if width == 0 && height == 0 {
		width, height = desc.DefaultWidth, desc.DefaultHeight
		if r.Ratio != "" {
			var ok bool
			width, height, ok = stableDiffusionVideoSizeForRatio(r.Ratio)
			if !ok {
				return bad(InvocationFailureInvalidRequest, "unsupported Wan2.2 aspect ratio")
			}
		}
	}
	maxPixels := desc.MaxPixels
	if maxPixels <= 0 {
		maxPixels = 1280 * 768
	}
	align := desc.DimensionAlignment
	if align <= 0 {
		align = 32
	}
	if width < align || height < align || width%align != 0 || height%align != 0 || int64(width)*int64(height) > maxPixels || r.Ratio != "" && !stableDiffusionVideoResolutionMatchesRatio(width, height, r.Ratio) {
		return bad(InvocationFailureInvalidRequest, "Wan2.2 dimensions must be multiples of 32 within the admitted pixel bound")
	}
	if r.FPS != 0 && r.FPS != desc.FPS || r.DurationSec < 0 || r.DurationSec > desc.MaxDurationSec || r.DurationSec > 0 && r.FrameCount > 0 {
		return bad(InvocationFailureInvalidRequest, "invalid Wan2.2 frame rate or duration")
	}
	frames := r.FrameCount
	if r.DurationSec > 0 {
		frames = ((r.DurationSec*desc.FPS-desc.FrameOffset+(desc.FrameStride-1))/desc.FrameStride)*desc.FrameStride + desc.FrameOffset
	} else if frames == 0 {
		frames = desc.DefaultFrames
	}
	if frames < 5 || frames > desc.MaxFrames || (frames-desc.FrameOffset)%desc.FrameStride != 0 {
		return bad(InvocationFailureInvalidRequest, "Wan2.2 frames must be 4n+1 between 5 and 121")
	}
	mode := VideoConditioningModeWan22Text
	var reference *VideoResolvedInput
	if len(r.Inputs) > 0 {
		if len(r.Inputs) != 1 || (r.Inputs[0].Role != VideoInputRoleReferenceImage && r.Inputs[0].Role != VideoInputRoleFirstFrame) || r.Inputs[0].SourceIdentity == "" || len(r.Inputs[0].ImageBytes) == 0 {
			return bad(InvocationFailureUnsupported, "Wan2.2 admits at most one owned first image")
		}
		copied := r.Inputs[0]
		copied.ImageBytes = append([]byte(nil), copied.ImageBytes...)
		reference = &copied
		mode = VideoConditioningModeWan22Image
	}
	identity := desc.Identity()
	modelFiles := make([]InvocationExactBinding, 0, len(wan22Slots))
	for _, slot := range wan22Slots {
		modelFiles = append(modelFiles, bindings[slot.id])
	}
	hasher := sha256.New()
	values := []string{identity.ImplementationID, identity.DriverID, identity.DriverDialect, string(mode), strconv.Itoa(steps), strconv.FormatFloat(recipe.cfgScale, 'g', -1, 64), strconv.FormatFloat(recipe.flowShift, 'g', -1, 64), recipe.sampleMethod, recipe.scheduler, strconv.FormatBool(recipe.diffusionFlashAttention), strconv.FormatBool(recipe.offloadToCPU), recipe.rng}
	for _, binding := range modelFiles {
		values = append(values, invocationExactBindingIdentity(binding)...)
	}
	for _, source := range input.ExactDependencySources {
		values = append(values, invocationExactDependencySourceIdentity(source)...)
	}
	for _, value := range values {
		_, _ = hasher.Write([]byte(value))
		_, _ = hasher.Write([]byte{0})
	}
	return &VideoInvocationPlan{
		processKey:              hex.EncodeToString(hasher.Sum(nil)),
		loadoutID:               input.LoadoutID,
		recipeID:                desc.RecipeID,
		driverIdentity:          identity,
		portableConfig:          cloneStruct(input.PortableConfig),
		exactBindings:           cloneInvocationExactBindings(modelFiles),
		modelFiles:              cloneInvocationExactBindings(modelFiles),
		dependencySources:       cloneInvocationExactDependencySources(input.ExactDependencySources),
		diffusionModelPath:      bindings[wan22MainSlot].AbsolutePath,
		encoderPath:             bindings[wan22EncoderSlot].AbsolutePath,
		videoVAEPath:            bindings[StableDiffusionVideoVAERequirementID].AbsolutePath,
		prompt:                  strings.TrimSpace(r.Prompt),
		negativePrompt:          r.NegativePrompt,
		width:                   width,
		height:                  height,
		frameCount:              frames,
		fps:                     desc.FPS,
		seed:                    r.Seed,
		audioRequired:           false,
		returnLastFrame:         r.ReturnLastFrame,
		conditioningMode:        mode,
		referenceImage:          reference,
		cfgScale:                recipe.cfgScale,
		flowShift:               recipe.flowShift,
		sampleMethod:            recipe.sampleMethod,
		sampleSteps:             steps,
		scheduler:               recipe.scheduler,
		diffusionFlashAttention: recipe.diffusionFlashAttention,
		offloadToCPU:            recipe.offloadToCPU,
		rng:                     recipe.rng,
	}, nil
}

// -----------------------------------------------------------------------------
// Consolidated UpscaleDriver (retired: upscale.go)
// -----------------------------------------------------------------------------

// UpscaleDriver owns the stable-diffusion.cpp super-resolution dialect for
// image.upscale and video.upscale backed by descriptors/sdcpp_descriptors.yaml.
type UpscaleDriver struct{ Video bool }

var (
	_ RecipeCatalogDriver        = UpscaleDriver{}
	_ CapabilityProfileProjector = UpscaleDriver{}
)

// UpscaleInvocationPlan is the immutable Driver/Host plan for image/video
// super-resolution execution.
type UpscaleInvocationPlan struct {
	RecipeID     string
	Family       string
	Video        bool
	Scale        uint32
	Seed         int64
	Source       []byte
	MIMEType     string
	Bindings     []InvocationExactBinding
	Dependencies []InvocationExactDependencySource
}

func (d UpscaleDriver) contract() string {
	if d.Video {
		return VideoUpscaleContract
	}
	return ImageUpscaleContract
}

func (d UpscaleDriver) descriptor(recipe string) (SDCppUpscaleDescriptor, bool) {
	desc, ok := LookupSDCppUpscaleDescriptor(recipe)
	if !ok || desc.CapabilityContract != d.contract() {
		return SDCppUpscaleDescriptor{}, false
	}
	return desc, true
}

// DeclaredRecipes implements RecipeCatalogDriver for UpscaleDriver.
func (d UpscaleDriver) DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor {
	table := loadSDCppDescriptorsTable()
	wantContract := d.contract()
	if capabilityContract != "" && capabilityContract != wantContract {
		return nil
	}
	var out []RecipeDescriptor
	for _, desc := range table.upscaleRecipes {
		if desc.CapabilityContract != wantContract {
			continue
		}
		if identity != (Identity{}) && desc.Identity() != identity {
			continue
		}
		out = append(out, desc.RecipeDescriptor())
	}
	return out
}

// ProjectCapabilityProfile implements CapabilityProfileProjector for
// UpscaleDriver using canonical wire dialect sdcpp.upscale.
func (d UpscaleDriver) ProjectCapabilityProfile(ctx ProfileContext) (*CapabilityProfileSpec, VerificationState, runtimev1.LocalCapabilityReason) {
	if contract := strings.TrimSpace(ctx.CapabilityContract); contract != "" && contract != d.contract() {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED
	}
	desc, ok := d.descriptor(ctx.RecipeID)
	if !ok {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if platform := strings.ToLower(strings.TrimSpace(ctx.PlatformTuple)); platform != "" && !contains(desc.HostPlatforms, platform) {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	if len(ctx.PortableConfig.GetFields()) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	if len(ctx.ConfiguredFeatures) != 0 {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_FEATURE_UNSUPPORTED
	}

	one := uint32(1)
	sourceKind := MediaKindImage
	acceptedMIMEs := []string{"image/png", "image/jpeg"}
	if d.Video {
		sourceKind = MediaKindVideo
		acceptedMIMEs = []string{"video/mp4"}
	}
	supportedScales := []uint32{2, 4}
	if desc.RequiredScale > 0 {
		supportedScales = []uint32{desc.RequiredScale}
	}
	spec := &CapabilityProfileSpec{
		ContextWindowTokens: nil,
		WireDialect:         desc.WireDialect,
		InputRoles: []MediaRoleCapabilitySpec{
			{
				Role:              MediaInputRoleSource,
				MediaKind:         sourceKind,
				MinItems:          1,
				MaxItems:          &one,
				AcceptedMIMETypes: acceptedMIMEs,
				CarrierMode:       MediaCarrierModeArtifactOnly,
			},
		},
	}
	if d.Video {
		spec.Video = &VideoCapabilityProfileSpec{
			SupportsSeed:    true,
			SupportedScales: supportedScales,
		}
	} else {
		spec.Image = &ImageCapabilityProfileSpec{
			SupportedOutputFormats: []string{"png"},
			SupportsSeed:           true,
			SupportedScales:        supportedScales,
		}
	}
	normalized, err := NormalizeCapabilityProfileSpec(spec)
	if err != nil {
		return nil, "", runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	verificationState := VerificationStateUnverified
	if desc.Verified && sdcppProfileHasVerifiedSlotBinding(ctx.Bindings, UpscaleTransformerSlot) {
		verificationState = VerificationStateVerified
	}
	return normalized, verificationState, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d UpscaleDriver) EffectiveRequestDefaults(recipe string, _ *structpb.Struct) map[string]string {
	scale := "2"
	seed := "42"
	if desc, ok := d.descriptor(recipe); ok {
		scale = strconv.FormatUint(uint64(desc.DefaultScale), 10)
		seed = strconv.FormatInt(desc.DefaultSeed, 10)
	}
	return map[string]string{"scale": scale, "seed": seed}
}

func (d UpscaleDriver) ImplementationSupportedFeatures(recipe string) ([]string, runtimev1.LocalCapabilityReason) {
	desc, ok := d.descriptor(recipe)
	if !ok {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return append([]string(nil), desc.SupportedFeatures...), runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d UpscaleDriver) Interpret(input InterpretInput) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	return d.ProjectRecipe(input.RecipeID, input.PortableConfig, input.SupportedFeatures)
}

func (d UpscaleDriver) ProjectRecipeForHost(recipe string, options *structpb.Struct, features []string, platform string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	desc, ok := d.descriptor(recipe)
	if !ok {
		if strings.ToLower(strings.TrimSpace(platform)) != "windows/amd64" && strings.ToLower(strings.TrimSpace(platform)) != "darwin/arm64" {
			return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
		}
		return d.ProjectRecipe(recipe, options, features)
	}
	if !contains(desc.HostPlatforms, strings.ToLower(strings.TrimSpace(platform))) {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED
	}
	return d.ProjectRecipe(recipe, options, features)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.media-upscale-contract
func (d UpscaleDriver) ProjectRecipe(recipe string, options *structpb.Struct, features []string) ([]*LocalCapabilityRequirement, runtimev1.LocalCapabilityReason) {
	desc, valid := d.descriptor(recipe)
	if !valid || len(options.GetFields()) != 0 || len(features) != 0 {
		return nil, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID
	}
	transformerLabel := desc.SlotDisplayLabels[UpscaleTransformerSlot]
	if transformerLabel == "" {
		transformerLabel = "Super-resolution model"
	}
	vaeLabel := desc.SlotDisplayLabels[UpscaleVAESlot]
	if vaeLabel == "" {
		vaeLabel = "Super-resolution VAE"
	}
	var result []*LocalCapabilityRequirement
	for _, slot := range []struct{ id, kind, label, contract string }{
		{UpscaleTransformerSlot, "image", transformerLabel, desc.TransformerContract},
		{UpscaleVAESlot, "vae", vaeLabel, desc.VAEContract},
	} {
		role := LocalCapabilityRequirementRoleCompanion
		if slot.id == UpscaleTransformerSlot {
			role = LocalCapabilityRequirementRoleMain
		}
		constraints, _ := structpb.NewStruct(map[string]any{"format": "safetensors", "tensor_contract": slot.contract, "asset_kind": slot.kind})
		result = append(result, &LocalCapabilityRequirement{
			RequirementId:            slot.id,
			ResourceKind:             slot.kind,
			DisplayLabel:             slot.label,
			Role:                     role,
			Presence:                 runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED,
			Policy:                   LocalCapabilityRequirementPolicySubstitutable,
			CompatibilityConstraints: constraints,
		})
	}
	return result, runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d UpscaleDriver) ProbeModelAsset(input ModelAssetFormatProbeInput, source io.ReaderAt, size int64) ([]byte, error) {
	if !input.Entry {
		return nil, nil
	}
	_, validRecipe := d.descriptor(input.RecipeID)
	if !validRecipe || (input.RequirementID != UpscaleTransformerSlot && input.RequirementID != UpscaleVAESlot) || filepath.Ext(input.RelativePath) != ".safetensors" {
		return nil, fmt.Errorf("unsupported super-resolution model probe")
	}
	return readSDDeclaredSafetensorsHeader(source, size)
}

func (d UpscaleDriver) ProjectModelAssetBinding(input ModelAssetBindingInput) (ModelAssetBindingProjection, runtimev1.LocalCapabilityReason) {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if input.Requirement == nil || filepath.Ext(input.Entry.RelativePath) != ".safetensors" {
		return ModelAssetBindingProjection{}, invalid
	}
	contract := input.Requirement.GetCompatibilityConstraints().GetFields()["tensor_contract"].GetStringValue()
	if !upscaleTensorContractValid(contract, input.Entry.FormatProbe) {
		return ModelAssetBindingProjection{}, invalid
	}
	descriptor := ModelAssetDescriptor{Kind: runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_IMAGE, Engine: "media", Family: contract, FormatProbe: input.Entry.FormatProbe}
	if input.Requirement.RequirementId == UpscaleVAESlot {
		descriptor.Kind = runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VAE
	}
	return validatedModelAssetBindingProjection(input, descriptor, 0, d.ValidateBinding)
}

func (d UpscaleDriver) ValidateBinding(req *LocalCapabilityRequirement, binding *ModelAssetExactBinding, asset ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	bad := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_LOCAL_ASSET_INCOMPATIBLE
	if req == nil || binding == nil || req.RequirementId != binding.RequirementId || binding.ModelAssetId == "" || binding.ModelAssetId != asset.ModelAssetID ||
		binding.VerifiedContentId != asset.VerifiedContentID || binding.EntrySha256 != asset.EntrySHA256 || !canonicalInvocationSHA256(asset.VerifiedContentID, asset.EntrySHA256) {
		return bad
	}
	contract := req.GetCompatibilityConstraints().GetFields()["tensor_contract"].GetStringValue()
	expectedKind := runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_IMAGE
	switch req.RequirementId {
	case UpscaleTransformerSlot:
	case UpscaleVAESlot:
		expectedKind = runtimev1.LocalAssetKind_LOCAL_ASSET_KIND_VAE
	default:
		return bad
	}
	if asset.Kind != expectedKind || asset.Family != contract || !upscaleTensorContractValid(contract, asset.FormatProbe) {
		return bad
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d UpscaleDriver) ValidateCombination(reqs []*LocalCapabilityRequirement, bindings []*ModelAssetExactBinding, assets []ModelAssetDescriptor) runtimev1.LocalCapabilityReason {
	invalid := runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_BINDING_AMBIGUOUS
	if len(reqs) != 2 || len(bindings) != 2 || len(assets) != 2 {
		return invalid
	}
	recipe := reqs[0].GetCompatibilityConstraints().GetFields()["tensor_contract"].GetStringValue()
	expected, reason := d.ProjectRecipe(recipe+"."+d.contract(), nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return reason
	}
	for i, req := range reqs {
		if !req.Equal(expected[i]) {
			return invalid
		}
		if reason := d.ValidateBinding(req, bindings[i], assets[i]); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return reason
		}
	}
	return runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED
}

func (d UpscaleDriver) PlanUpscale(recipe string, spec *runtimev1.MediaUpscaleScenarioSpec, source []byte, mime string, bindings []InvocationExactBinding, dependencies []InvocationExactDependencySource) (*UpscaleInvocationPlan, error) {
	desc, valid := d.descriptor(recipe)
	if !valid || spec == nil || (spec.Scale != 2 && spec.Scale != 4) || (desc.RequiredScale != 0 && spec.Scale != desc.RequiredScale) || len(source) == 0 || len(bindings) != 2 {
		return nil, fmt.Errorf("super-resolution recipe, source or scale is invalid")
	}
	seed := desc.DefaultSeed
	if spec.Seed != nil {
		seed = *spec.Seed
	}
	if seed < 0 || seed > 2147483647 || (d.Video && mime != "video/mp4") || (!d.Video && mime != "image/png" && mime != "image/jpeg") {
		return nil, fmt.Errorf("super-resolution media type or seed is invalid")
	}
	for index, slot := range []string{UpscaleTransformerSlot, UpscaleVAESlot} {
		binding := bindings[index]
		if binding.RequirementID != slot || !filepath.IsAbs(binding.AbsolutePath) || filepath.Clean(binding.AbsolutePath) != binding.AbsolutePath || !canonicalInvocationSHA256(binding.VerifiedContentID, binding.EntrySHA256) {
			return nil, fmt.Errorf("super-resolution requires exact ordered model bindings")
		}
	}
	return &UpscaleInvocationPlan{
		RecipeID:     recipe,
		Family:       desc.Family,
		Video:        d.Video,
		Scale:        spec.Scale,
		Seed:         seed,
		Source:       append([]byte(nil), source...),
		MIMEType:     mime,
		Bindings:     cloneInvocationExactBindings(bindings),
		Dependencies: cloneInvocationExactDependencySources(dependencies),
	}, nil
}

func upscaleTensorContractValid(contract string, probe []byte) bool {
	tensors, ok := safetensorsTensorFacts(probe)
	if !ok {
		return false
	}
	var shapes map[string][]int64
	switch contract {
	case "relayvsr-2x", "relayvsr-4x":
		width := int64(192)
		if contract == "relayvsr-4x" {
			width = 768
		}
		shapes = map[string][]int64{"patch_embedding.weight": {3072, 48, 1, 2, 2}, "lq_proj_in.conv1.weight": {768, width, 1, 1}, "positive_conditioning": {512, 4096}}
	case "relayvsr-2x-vae", "relayvsr-4x-vae":
		scale := 2
		if contract == "relayvsr-4x-vae" {
			scale = 4
		}
		if !relayVSRVAEMetadataMatches(probe, scale) {
			return false
		}
		shapes = map[string][]int64{"condition_encoder.projection.weight": {512, 48, 1, 1}, "residual_projection.weight": {768, 1024}, "video_type_embedding": {1, 1, 512}}
	case "seedvr2-3b", "seedvr2-7b-sharp":
		width := int64(2560)
		if contract == "seedvr2-7b-sharp" {
			width = 3072
		}
		shapes = map[string][]int64{"vid_in.proj.weight": {width, 132}, "vid_out.proj.weight": {64, width}, "txt_in.weight": {width, 5120}}
	case "seedvr2-vae":
		shapes = map[string][]int64{"decoder.conv_in.weight": {512, 16, 3, 3, 3}, "decoder.conv_out.weight": {3, 128, 3, 3, 3}}
	default:
		return false
	}
	for name, shape := range shapes {
		fact := tensors[name]
		if !slices.Equal(fact.Shape, shape) || (fact.DType != "F16" && fact.DType != "F32" && fact.DType != "BF16") {
			return false
		}
	}
	return true
}

// Both RelayVSR VAE variants have the same tensor shapes. The model-authored
// configuration distinguishes their training scale without a content pin.
// The enclosing tensor parser has already bounded this header.
func relayVSRVAEMetadataMatches(probe []byte, scale int) bool {
	length := binary.LittleEndian.Uint64(probe[:8])
	var header struct {
		Metadata struct {
			Config string `json:"config"`
		} `json:"__metadata__"`
	}
	if json.Unmarshal(probe[8:8+length], &header) != nil {
		return false
	}
	var config struct {
		UpscaleFactor int `json:"upscale_factor"`
	}
	return json.Unmarshal([]byte(header.Metadata.Config), &config) == nil && config.UpscaleFactor == scale
}
