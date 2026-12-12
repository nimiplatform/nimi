package catalog

import (
	"errors"
	"log/slog"
)

type CatalogSource string

const (
	SourceBuiltinSnapshot CatalogSource = "builtin_snapshot"
)

type ProviderSource string

const (
	ProviderSourceBuiltin ProviderSource = "builtin"
)

type ModelSource string

const (
	ModelSourceBuiltin ModelSource = "builtin"
)

var (
	ErrModelNotFound                 = errors.New("model catalog entry not found")
	ErrVoiceSetEmpty                 = errors.New("voice set has no entries")
	ErrProviderUnsupported           = errors.New("catalog provider is not supported")
	ErrVoiceWorkflowUnsupported      = errors.New("voice workflow is not supported by model")
	ErrModelContextWindowUnavailable = errors.New("model catalog context window is unavailable")
)

type Pricing struct {
	Unit     string `yaml:"unit" json:"unit"`
	Input    string `yaml:"input" json:"input"`
	Output   string `yaml:"output" json:"output"`
	Currency string `yaml:"currency" json:"currency"`
	AsOf     string `yaml:"as_of" json:"as_of"`
	Notes    string `yaml:"notes" json:"notes"`
}

func (p Pricing) isZero() bool {
	return p.Unit == "" && p.Input == "" && p.Output == "" && p.Currency == "" && p.AsOf == "" && p.Notes == ""
}

type SourceRef struct {
	SourceKind  string `yaml:"source_kind,omitempty" json:"source_kind,omitempty"`
	URL         string `yaml:"url" json:"url"`
	RetrievedAt string `yaml:"retrieved_at" json:"retrieved_at"`
	Note        string `yaml:"note" json:"note"`
}

func (s SourceRef) isZero() bool {
	return s.SourceKind == "" && s.URL == "" && s.RetrievedAt == "" && s.Note == ""
}

// ModelReasoning restricts the wire controls for an audited text model.
// An omitted block leaves the dialect's encodable controls available.
type ModelReasoning struct {
	SupportsDisabled bool     `yaml:"supports_disabled" json:"supports_disabled"`
	SupportsRequired bool     `yaml:"supports_required" json:"supports_required"`
	SupportsAdaptive bool     `yaml:"supports_adaptive" json:"supports_adaptive"`
	SupportsBudget   bool     `yaml:"supports_budget" json:"supports_budget"`
	Efforts          []string `yaml:"efforts" json:"efforts"`
}

// ModelProfile is the compact 1:1 CapabilityProfile projection block carried on
// reviewed Cloud model rows (schema v4, D-04). Explicit reasoning restrictions
// also constrain a captured request on the reviewed route.
type ModelProfile struct {
	Reasoning               *ModelReasoning `yaml:"reasoning,omitempty" json:"reasoning,omitempty"`
	ImageSizes              []string        `yaml:"image_sizes,omitempty" json:"image_sizes,omitempty"`
	ImageAspectRatios       []string        `yaml:"image_aspect_ratios,omitempty" json:"image_aspect_ratios,omitempty"`
	ImageBackgrounds        []string        `yaml:"image_backgrounds,omitempty" json:"image_backgrounds,omitempty"`
	SupportsNativeStreamTTS bool            `yaml:"supports_native_stream_tts,omitempty" json:"supports_native_stream_tts,omitempty"`
	VideoModes              []string        `yaml:"video_modes,omitempty" json:"video_modes,omitempty"`
	VideoResolutions        []string        `yaml:"video_resolutions,omitempty" json:"video_resolutions,omitempty"`
	VideoAspectRatios       []string        `yaml:"video_aspect_ratios,omitempty" json:"video_aspect_ratios,omitempty"`
	VideoDurationSecs       []uint32        `yaml:"video_duration_secs,omitempty" json:"video_duration_secs,omitempty"`
	VideoReturnLastFrame    bool            `yaml:"video_return_last_frame,omitempty" json:"video_return_last_frame,omitempty"`
}

// ModelEntry is a reviewed Cloud provider model row loaded exclusively from
// runtime/catalog/cloud/<provider>.yaml (schema v4). Only Pricing and SourceRef
// are exempted audit-only metadata; every other field is directly consumed by
// CapabilityProfile projection or runtime resolution.
type ModelEntry struct {
	Provider             string            `yaml:"provider" json:"provider"`
	ModelID              string            `yaml:"model_id" json:"model_id"`
	ApiModelID           string            `yaml:"api_model_id,omitempty" json:"api_model_id,omitempty"`
	ModelType            string            `yaml:"model_type" json:"model_type"`
	UpdatedAt            string            `yaml:"updated_at" json:"updated_at"`
	Capabilities         []string          `yaml:"capabilities" json:"capabilities"`
	Features             []string          `yaml:"features,omitempty" json:"features,omitempty"`
	WireDialectOverrides map[string]string `yaml:"wire_dialect_overrides,omitempty" json:"wire_dialect_overrides,omitempty"`
	ContextWindowTokens  uint64            `yaml:"context_window_tokens,omitempty" json:"context_window_tokens,omitempty"`
	EmbeddingDimension   int32             `yaml:"embedding_dimension,omitempty" json:"embedding_dimension,omitempty"`
	VoiceSetID           string            `yaml:"voice_set_id,omitempty" json:"voice_set_id,omitempty"`
	VoiceDiscoveryMode   string            `yaml:"voice_discovery_mode,omitempty" json:"voice_discovery_mode,omitempty"`
	VoiceRefKinds        []string          `yaml:"voice_ref_kinds,omitempty" json:"voice_ref_kinds,omitempty"`
	Profile              *ModelProfile     `yaml:"profile,omitempty" json:"profile,omitempty"`
	SilentIgnoreFields   []string          `yaml:"silent_ignore_fields,omitempty" json:"silent_ignore_fields,omitempty"`
	Pricing              Pricing           `yaml:"pricing,omitempty" json:"pricing,omitempty"`
	SourceRef            SourceRef         `yaml:"source_ref,omitempty" json:"source_ref,omitempty"`
}

type VoiceWorkflowRequestOptions struct {
	TextPromptMode                 string   `yaml:"text_prompt_mode,omitempty" json:"text_prompt_mode,omitempty"`
	InstructionTextMode            string   `yaml:"instruction_text_mode,omitempty" json:"instruction_text_mode,omitempty"`
	PreviewTextMode                string   `yaml:"preview_text_mode,omitempty" json:"preview_text_mode,omitempty"`
	SupportsLanguageHints          *bool    `yaml:"supports_language_hints,omitempty" json:"supports_language_hints,omitempty"`
	SupportsLanguage               *bool    `yaml:"supports_language,omitempty" json:"supports_language,omitempty"`
	SupportsPreferredName          *bool    `yaml:"supports_preferred_name,omitempty" json:"supports_preferred_name,omitempty"`
	ReferenceAudioURIInput         *bool    `yaml:"reference_audio_uri_input,omitempty" json:"reference_audio_uri_input,omitempty"`
	ReferenceAudioBytesInput       *bool    `yaml:"reference_audio_bytes_input,omitempty" json:"reference_audio_bytes_input,omitempty"`
	AllowedReferenceAudioMimeTypes []string `yaml:"allowed_reference_audio_mime_types,omitempty" json:"allowed_reference_audio_mime_types,omitempty"`
}

// CloudProviderDialectSpec captures the default and selectable L2 wire dialects
// for one canonical capability inside a Cloud provider snapshot's runtime block.
type CloudProviderDialectSpec struct {
	Default    string   `yaml:"default" json:"default"`
	Selectable []string `yaml:"selectable" json:"selectable"`
}

// CloudProviderAuthMetadata captures authentication capabilities declared in
// a Cloud provider snapshot's runtime block.
type CloudProviderAuthMetadata struct {
	APIKeySupported bool     `yaml:"api_key_supported" json:"api_key_supported"`
	OAuthProfiles   []string `yaml:"oauth_profiles,omitempty" json:"oauth_profiles,omitempty"`
}

// CloudProviderConnectorFeatures captures optional Connector-level features
// declared in a Cloud provider snapshot's runtime block.
type CloudProviderConnectorFeatures struct {
	SVGAuthor          bool `yaml:"svg_author" json:"svg_author"`
	AzureDeployments   bool `yaml:"azure_deployments" json:"azure_deployments"`
	BedrockInvocations bool `yaml:"bedrock_invocations" json:"bedrock_invocations"`
}

// CloudProviderDiscoveryMetadata captures live model discovery transport config.
type CloudProviderDiscoveryMetadata struct {
	Transport       string `yaml:"transport,omitempty" json:"transport,omitempty"`
	Path            string `yaml:"path,omitempty" json:"path,omitempty"`
	CacheTTLSeconds int    `yaml:"cache_ttl_sec,omitempty" json:"cache_ttl_sec,omitempty"`
}

// CloudProviderRuntimeMetadata captures the complete schema v4 Cloud runtime block.
type CloudProviderRuntimeMetadata struct {
	RuntimePlane              string                              `yaml:"runtime_plane" json:"runtime_plane"`
	ManagedConnectorSupported bool                                `yaml:"managed_connector_supported" json:"managed_connector_supported"`
	InlineSupported           bool                                `yaml:"inline_supported" json:"inline_supported"`
	DefaultEndpoint           string                              `yaml:"default_endpoint,omitempty" json:"default_endpoint,omitempty"`
	RequiresExplicitEndpoint  bool                                `yaml:"requires_explicit_endpoint,omitempty" json:"requires_explicit_endpoint,omitempty"`
	Auth                      *CloudProviderAuthMetadata          `yaml:"auth,omitempty" json:"auth,omitempty"`
	ConnectorFeatures         *CloudProviderConnectorFeatures     `yaml:"connector_features,omitempty" json:"connector_features,omitempty"`
	Discovery                 *CloudProviderDiscoveryMetadata     `yaml:"discovery,omitempty" json:"discovery,omitempty"`
	Dialects                  map[string]CloudProviderDialectSpec `yaml:"dialects,omitempty" json:"dialects,omitempty"`
}

// LocalPlaneHostRequirement is the per-variant host fitness input.
// MinVRAMBytes is meaningful only when Accelerator != "cpu".
type LocalPlaneHostRequirement struct {
	Accelerator  string `yaml:"accelerator" json:"accelerator"`
	MinRAMBytes  int64  `yaml:"min_ram_bytes" json:"min_ram_bytes"`
	MinVRAMBytes int64  `yaml:"min_vram_bytes,omitempty" json:"min_vram_bytes,omitempty"`
}

// LocalPlaneVariant is one installable Local ModelAsset quant variant offer.
type LocalPlaneVariant struct {
	VariantID       string                    `yaml:"variant_id" json:"variant_id"`
	Quant           string                    `yaml:"quant" json:"quant"`
	Entry           string                    `yaml:"entry" json:"entry"`
	Files           []string                  `yaml:"files" json:"files"`
	Hashes          map[string]string         `yaml:"hashes" json:"hashes"`
	TotalSizeBytes  int64                     `yaml:"total_size_bytes" json:"total_size_bytes"`
	HostRequirement LocalPlaneHostRequirement `yaml:"host_requirement" json:"host_requirement"`
	Repo            string                    `yaml:"repo,omitempty" json:"repo,omitempty"`
	Revision        string                    `yaml:"revision,omitempty" json:"revision,omitempty"`
	SourceEntry     string                    `yaml:"source_entry,omitempty" json:"source_entry,omitempty"`
	DriverBackend   string                    `yaml:"driver_backend,omitempty" json:"driver_backend,omitempty"`
	Archive         *LocalPlaneArchive        `yaml:"archive,omitempty" json:"archive,omitempty"`
}

// LocalInstallKindReleaseArchive marks offers whose files are extracted from
// one pinned official release archive instead of fetched file by file.
const LocalInstallKindReleaseArchive = "verified-release-archive"

// LocalPlaneArchive is the pinned release archive of one offer.
type LocalPlaneArchive struct {
	File      string `yaml:"file" json:"file"`
	Format    string `yaml:"format" json:"format"`
	SHA256    string `yaml:"sha256" json:"sha256"`
	SizeBytes int64  `yaml:"size_bytes" json:"size_bytes"`
	Root      string `yaml:"root" json:"root"`
}

type LocalVariantApplicability string

const (
	LocalVariantApplicabilitySupported   LocalVariantApplicability = "supported"
	LocalVariantApplicabilityUnknown     LocalVariantApplicability = "unknown"
	LocalVariantApplicabilityUnsupported LocalVariantApplicability = "unsupported"
)

type RankedLocalVariant struct {
	Variant       LocalPlaneVariant
	Applicability LocalVariantApplicability
	Ordinal       int
}

// LocalPlaneInstall is the installable-fact block shared by every variant of a
// Local download offer row.
type LocalPlaneInstall struct {
	Repo            string   `yaml:"repo" json:"repo"`
	Revision        string   `yaml:"revision" json:"revision"`
	License         string   `yaml:"license,omitempty" json:"license,omitempty"`
	Provenance      string   `yaml:"provenance,omitempty" json:"provenance,omitempty"`
	InstallKind     string   `yaml:"install_kind" json:"install_kind"`
	Entry           string   `yaml:"entry" json:"entry"`
	ArtifactRoles   []string `yaml:"artifact_roles" json:"artifact_roles"`
	PreferredEngine string   `yaml:"preferred_engine,omitempty" json:"preferred_engine,omitempty"`
}

// LocalPlaneFitness is the host-fitness metadata for a Local download offer.
type LocalPlaneFitness struct {
	ParamCount            int64 `yaml:"param_count" json:"param_count"`
	ContextLength         int64 `yaml:"context_length" json:"context_length"`
	AuthoredContextLength int64 `yaml:"authored_context_length,omitempty" json:"authored_context_length,omitempty"`
	KVCacheBytesPerToken  int64 `yaml:"kv_cache_bytes_per_token,omitempty" json:"kv_cache_bytes_per_token,omitempty"`
}

// LocalModelOffer is one pure Local download offer row loaded exclusively from
// runtime/catalog/local/offers.yaml with zero execution contract coupling.
type LocalModelOffer struct {
	Provider           string              `yaml:"provider" json:"provider"`
	ModelID            string              `yaml:"model_id" json:"model_id"`
	ModelType          string              `yaml:"model_type" json:"model_type"`
	Family             string              `yaml:"family,omitempty" json:"family,omitempty"`
	UpdatedAt          string              `yaml:"updated_at" json:"updated_at"`
	Capabilities       []string            `yaml:"capabilities,omitempty" json:"capabilities,omitempty"`
	Features           []string            `yaml:"features,omitempty" json:"features,omitempty"`
	EmbeddingDimension int32               `yaml:"embedding_dimension,omitempty" json:"embedding_dimension,omitempty"`
	Install            *LocalPlaneInstall  `yaml:"install,omitempty" json:"install,omitempty"`
	Variants           []LocalPlaneVariant `yaml:"variants,omitempty" json:"variants,omitempty"`
	Fitness            *LocalPlaneFitness  `yaml:"fitness,omitempty" json:"fitness,omitempty"`
	Pricing            Pricing             `yaml:"pricing,omitempty" json:"pricing,omitempty"`
	SourceRef          SourceRef           `yaml:"source_ref,omitempty" json:"source_ref,omitempty"`
}

// LocalSlotRecommendedVariants holds pure non-binding download offer hints for
// one Driver-owned slot. All slot topology, ModelContract, custody, and
// execution options live exclusively in runtime/internal/capabilitydriver.
type LocalSlotRecommendedVariants struct {
	SlotID                string   `yaml:"slot_id" json:"slot_id"`
	RecommendedVariantIDs []string `yaml:"recommended_variant_ids,omitempty" json:"recommended_variant_ids,omitempty"`
	RecommendedContentIDs []string `yaml:"recommended_content_ids,omitempty" json:"recommended_content_ids,omitempty"`
}

// LocalSlotRecommendation binds pure download variant recommendations to a
// Driver-owned recipe ID.
type LocalSlotRecommendation struct {
	RecipeID           string                         `yaml:"recipe_id" json:"recipe_id"`
	CapabilityContract string                         `yaml:"capability_contract" json:"capability_contract"`
	Title              string                         `yaml:"title" json:"title"`
	Slots              []LocalSlotRecommendedVariants `yaml:"slots" json:"slots"`
}

// LocalOffersDocument is the schema v4 Local offers snapshot parsed from
// runtime/catalog/local/offers.yaml.
type LocalOffersDocument struct {
	SchemaVersion       int                       `yaml:"schema_version" json:"schema_version"`
	Provider            string                    `yaml:"provider" json:"provider"`
	CatalogVersion      string                    `yaml:"catalog_version" json:"catalog_version"`
	Models              []LocalModelOffer         `yaml:"models" json:"models"`
	SlotRecommendations []LocalSlotRecommendation `yaml:"slot_recommendations,omitempty" json:"slot_recommendations,omitempty"`
}

// TextContextMetadata is the bounded catalog input consumed by Runtime Agent
// context composition. It deliberately excludes provider credentials and
// transport state.
type TextContextMetadata struct {
	Provider            string
	ModelID             string
	ModelRevision       string
	CatalogVersion      string
	ContextWindowTokens uint64
}

type VoiceEntry struct {
	VoiceSetID string    `yaml:"voice_set_id" json:"voice_set_id"`
	Provider   string    `yaml:"provider" json:"provider"`
	VoiceID    string    `yaml:"voice_id" json:"voice_id"`
	Name       string    `yaml:"name" json:"name"`
	Langs      []string  `yaml:"langs" json:"langs"`
	ModelIDs   []string  `yaml:"model_ids" json:"model_ids"`
	SourceRef  SourceRef `yaml:"source_ref,omitempty" json:"source_ref,omitempty"`
}

type VoiceWorkflowModel struct {
	Provider          string                       `yaml:"-" json:"provider,omitempty"`
	WorkflowModelID   string                       `yaml:"workflow_model_id" json:"workflow_model_id"`
	WorkflowType      string                       `yaml:"workflow_type" json:"workflow_type"`
	WorkflowFamily    string                       `yaml:"workflow_family" json:"workflow_family"`
	InputContractRef  string                       `yaml:"input_contract_ref,omitempty" json:"input_contract_ref,omitempty"`
	OutputPersistence string                       `yaml:"output_persistence,omitempty" json:"output_persistence,omitempty"`
	RequestOptions    *VoiceWorkflowRequestOptions `yaml:"request_options,omitempty" json:"request_options,omitempty"`
	TargetModelRefs   []string                     `yaml:"target_model_refs" json:"target_model_refs"`
	Langs             []string                     `yaml:"langs,omitempty" json:"langs,omitempty"`
	SourceRef         SourceRef                    `yaml:"source_ref,omitempty" json:"source_ref,omitempty"`
}

type VoiceHandlePolicy struct {
	Provider                      string    `yaml:"provider,omitempty" json:"provider,omitempty"`
	PolicyID                      string    `yaml:"policy_id" json:"policy_id"`
	AppliesToWorkflowTypes        []string  `yaml:"applies_to_workflow_types" json:"applies_to_workflow_types"`
	Persistence                   string    `yaml:"persistence" json:"persistence"`
	DefaultTTL                    string    `yaml:"default_ttl" json:"default_ttl"`
	Scope                         string    `yaml:"scope" json:"scope"`
	DeleteSemantics               string    `yaml:"delete_semantics,omitempty" json:"delete_semantics,omitempty"`
	RuntimeReconciliationRequired bool      `yaml:"runtime_reconciliation_required,omitempty" json:"runtime_reconciliation_required,omitempty"`
	SourceRef                     SourceRef `yaml:"source_ref,omitempty" json:"source_ref,omitempty"`
}

type ModelWorkflowBinding struct {
	Provider          string   `yaml:"-" json:"provider,omitempty"`
	ModelID           string   `yaml:"model_id" json:"model_id"`
	WorkflowModelRefs []string `yaml:"workflow_model_refs" json:"workflow_model_refs"`
	WorkflowTypes     []string `yaml:"workflow_types" json:"workflow_types"`
}

type ProviderDocument struct {
	SchemaVersion         int                           `yaml:"schema_version" json:"schema_version"`
	Provider              string                        `yaml:"provider" json:"provider"`
	CatalogVersion        string                        `yaml:"catalog_version" json:"catalog_version"`
	Runtime               *CloudProviderRuntimeMetadata `yaml:"runtime,omitempty" json:"runtime,omitempty"`
	DefaultTextModel      string                        `yaml:"default_text_model,omitempty" json:"default_text_model,omitempty"`
	Models                []ModelEntry                  `yaml:"models" json:"models"`
	Voices                []VoiceEntry                  `yaml:"voices,omitempty" json:"voices,omitempty"`
	VoiceWorkflowModels   []VoiceWorkflowModel          `yaml:"voice_workflow_models,omitempty" json:"voice_workflow_models,omitempty"`
	ModelWorkflowBindings []ModelWorkflowBinding        `yaml:"model_workflow_bindings,omitempty" json:"model_workflow_bindings,omitempty"`
	VoiceHandlePolicies   []VoiceHandlePolicy           `yaml:"voice_handle_policies,omitempty" json:"voice_handle_policies,omitempty"`

	RawYAML string `yaml:"-" json:"raw_yaml"`
}

type Snapshot struct {
	CatalogVersion        string
	Models                []ModelEntry
	Voices                []VoiceEntry
	VoiceWorkflowModels   []VoiceWorkflowModel
	ModelWorkflowBindings []ModelWorkflowBinding
	VoiceHandlePolicies   []VoiceHandlePolicy
}

type VoiceDescriptor struct {
	VoiceID        string
	Name           string
	Lang           string
	SupportedLangs []string
}

type ResolveVoicesResult struct {
	Provider       string
	ModelID        string
	CatalogVersion string
	Source         CatalogSource
	Voices         []VoiceDescriptor
}

type ResolveVoiceWorkflowResult struct {
	Provider                       string
	ModelID                        string
	APIModelID                     string
	WorkflowType                   string
	WorkflowModelID                string
	WorkflowFamily                 string
	InputContractRef               string
	OutputPersistence              string
	HandlePolicyID                 string
	HandlePolicyPersistence        string
	HandlePolicyScope              string
	HandlePolicyDefaultTTL         string
	HandlePolicyDeleteSemantics    string
	RuntimeReconciliationRequired  bool
	RequestOptions                 *VoiceWorkflowRequestOptions
	RequiresTargetSynthesisBinding bool
	CatalogVersion                 string
	Source                         CatalogSource
}

type CatalogProviderRecord struct {
	Provider         string
	Version          int
	CatalogVersion   string
	DefaultTextModel string
	Source           ProviderSource
	ModelCount       int
	VoiceCount       int
	Capabilities     []string
	Runtime          *CloudProviderRuntimeMetadata
	YAML             string
}

type CatalogModelRecord struct {
	Model  ModelEntry
	Source ModelSource
}

type CatalogModelDetailRecord struct {
	Model                ModelEntry
	Source               ModelSource
	Voices               []VoiceEntry
	VoiceWorkflowModels  []VoiceWorkflowModel
	VoiceHandlePolicies  []VoiceHandlePolicy
	ModelWorkflowBinding *ModelWorkflowBinding
}

type ResolverConfig struct {
	Logger *slog.Logger
}
