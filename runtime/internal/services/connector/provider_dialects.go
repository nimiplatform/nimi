package connector

import (
	"net/url"
	"slices"
	"sort"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

// ProviderDialectPolicy defines the canonical D-02 wire dialects, endpoint
// policy, auth, connector features, and discovery metadata for a remote
// provider, projected directly from runtime/catalog/cloud/*.yaml.
type ProviderDialectPolicy struct {
	DefaultByCapability      map[string]string
	SelectableByCapability   map[string][]string
	DefaultEndpoint          string
	RequiresExplicitEndpoint bool
	Auth                     aicatalog.CloudProviderAuthMetadata
	ConnectorFeatures        aicatalog.CloudProviderConnectorFeatures
	Discovery                aicatalog.CloudProviderDiscoveryMetadata
	SupportsLiveDiscovery    bool
	SupportsDirectModelID    bool
}

var (
	cloudDialectRegistryOnce sync.Once
	cloudDialectRegistryVal  *nimillm.DialectRegistry
	builtInCatalogOnce       sync.Once
	builtInCatalogVal        *aicatalog.Resolver
)

func builtInCloudCatalog() *aicatalog.Resolver {
	builtInCatalogOnce.Do(func() {
		if resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{}); err == nil {
			builtInCatalogVal = resolver
		}
	})
	return builtInCatalogVal
}

// CloudDialectRegistry returns the shared read-only full Cloud DialectRegistry
// containing all canonical D-02 Cloud wire dialects.
func CloudDialectRegistry() *nimillm.DialectRegistry {
	cloudDialectRegistryOnce.Do(func() {
		reg := nimillm.NewDialectRegistry()
		_ = nimillm.RegisterCloudDialects(reg)
		cloudDialectRegistryVal = reg
	})
	return cloudDialectRegistryVal
}

// IsCloudDialect reports whether (capabilityContract, wireDialect) is served
// by any registered canonical Cloud nimillm Dialect implementation.
func IsCloudDialect(capabilityContract, wireDialect string) bool {
	return CloudDialectRegistry().Has(strings.TrimSpace(wireDialect), strings.TrimSpace(capabilityContract))
}

// ProviderDialectPolicies maps canonical remote provider IDs to their D-02 wire
// dialect matrix and runtime metadata, built directly from the embedded
// runtime/catalog/cloud/*.yaml snapshots (single source of truth).
var ProviderDialectPolicies = buildProviderDialectPolicies()

func buildProviderDialectPolicies() map[string]ProviderDialectPolicy {
	all, err := aicatalog.BuiltInCloudProviderRuntimeMetadata()
	if err != nil {
		return map[string]ProviderDialectPolicy{}
	}
	out := make(map[string]ProviderDialectPolicy, len(all))
	for provider, meta := range all {
		defaults := make(map[string]string, len(meta.Dialects))
		selectable := make(map[string][]string, len(meta.Dialects))
		for capName, spec := range meta.Dialects {
			capKey := strings.TrimSpace(capName)
			if capKey == "" {
				continue
			}
			if def := strings.TrimSpace(spec.Default); def != "" {
				defaults[capKey] = def
			}
			if len(spec.Selectable) > 0 {
				selectable[capKey] = append([]string(nil), spec.Selectable...)
			} else if def := defaults[capKey]; def != "" {
				selectable[capKey] = []string{def}
			}
		}
		var auth aicatalog.CloudProviderAuthMetadata
		if meta.Auth != nil {
			auth = aicatalog.CloudProviderAuthMetadata{
				APIKeySupported: meta.Auth.APIKeySupported,
				OAuthProfiles:   append([]string(nil), meta.Auth.OAuthProfiles...),
			}
		}
		var features aicatalog.CloudProviderConnectorFeatures
		if meta.ConnectorFeatures != nil {
			features = *meta.ConnectorFeatures
		}
		var discovery aicatalog.CloudProviderDiscoveryMetadata
		if meta.Discovery != nil {
			discovery = *meta.Discovery
		}
		transport := strings.ToLower(strings.TrimSpace(discovery.Transport))
		supportsLiveDiscovery := transport != "" && transport != "none"
		out[provider] = ProviderDialectPolicy{
			DefaultByCapability:      defaults,
			SelectableByCapability:   selectable,
			DefaultEndpoint:          strings.TrimSpace(meta.DefaultEndpoint),
			RequiresExplicitEndpoint: meta.RequiresExplicitEndpoint,
			Auth:                     auth,
			ConnectorFeatures:        features,
			Discovery:                discovery,
			SupportsLiveDiscovery:    supportsLiveDiscovery,
			SupportsDirectModelID:    true,
		}
	}
	return out
}

// ProviderDialectPolicyFor returns the dialect policy for provider.
func ProviderDialectPolicyFor(provider string) (ProviderDialectPolicy, bool) {
	p, ok := ProviderDialectPolicies[strings.TrimSpace(provider)]
	return p, ok
}

// ProviderSupportsCapability reports whether provider admits any wire dialect for capabilityContract.
func ProviderSupportsCapability(provider, capabilityContract string) bool {
	policy, ok := ProviderDialectPolicyFor(provider)
	if !ok {
		return false
	}
	capabilityContract = strings.TrimSpace(capabilityContract)
	if policy.DefaultByCapability[capabilityContract] != "" {
		return true
	}
	return len(policy.SelectableByCapability[capabilityContract]) > 0
}

// ResolveProviderWireDialect returns the effective canonical D-02 wire dialect
// for (provider, capabilityContract, requestedDialect), freezing empty requests
// to the provider default and rejecting unknown/unadmitted dialects.
func ResolveProviderWireDialect(provider, capabilityContract, requestedDialect string) (string, bool) {
	policy, ok := ProviderDialectPolicyFor(provider)
	if !ok {
		return "", false
	}
	capabilityContract = strings.TrimSpace(capabilityContract)
	requestedDialect = strings.TrimSpace(requestedDialect)
	if requestedDialect == "" {
		def := strings.TrimSpace(policy.DefaultByCapability[capabilityContract])
		if def == "" {
			return "", false
		}
		return def, true
	}
	if err := nimillm.ValidateDialectID(requestedDialect); err != nil {
		return "", false
	}
	selectable := policy.SelectableByCapability[capabilityContract]
	if slices.Contains(selectable, requestedDialect) {
		return requestedDialect, true
	}
	if policy.DefaultByCapability[capabilityContract] == requestedDialect {
		return requestedDialect, true
	}
	return "", false
}

// ResolveCloudModelWireDialect returns the effective canonical D-02 wire dialect
// for (provider, capabilityContract, requestedDialect, catalogModel). When
// requestedDialect is empty, per-model WireDialectOverrides[capabilityContract]
// takes precedence over the provider default before validation.
func ResolveCloudModelWireDialect(
	provider string,
	capabilityContract string,
	requestedDialect string,
	catalogModel *aicatalog.CatalogModelRecord,
) (string, bool) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	requestedDialect = strings.TrimSpace(requestedDialect)
	if requestedDialect == "" && catalogModel != nil && capabilityContract != "" {
		requestedDialect = strings.TrimSpace(catalogModel.Model.WireDialectOverrides[capabilityContract])
	}
	return ResolveProviderWireDialect(provider, capabilityContract, requestedDialect)
}

// DeriveCloudDialectFeatures derives canonical standardized feature tokens from
// the resolved L2 wire dialect's WireSurface (and VoiceHandlePolicy for voice.create).
func DeriveCloudDialectFeatures(provider, capabilityContract, wireDialect string) ([]string, bool) {
	provider = strings.TrimSpace(provider)
	capabilityContract = strings.TrimSpace(capabilityContract)
	wireDialect = strings.TrimSpace(wireDialect)
	if capabilityContract == "" || wireDialect == "" {
		return nil, false
	}
	base, err := CloudDialectRegistry().Resolve(wireDialect, capabilityContract)
	if err != nil || base == nil {
		return nil, false
	}
	quirks := DialectQuirksForTarget(provider, wireDialect, "")
	surface := base.Surface(quirks)
	featureSet := make(map[string]struct{})
	add := func(feature string) {
		if aicapabilities.SupportsStandardizedFeature(capabilityContract, feature) {
			featureSet[feature] = struct{}{}
		}
	}
	for role, roleSpec := range surface.SupportedInputRoles {
		if roleSpec.MaxItems == 0 {
			continue
		}
		if role == mediacustody.RoleMask {
			add(aicapabilities.FeatureInputMask)
			continue
		}
		for _, kind := range roleSpec.MediaKinds {
			switch kind {
			case mediacustody.MediaKindImage:
				add(aicapabilities.FeatureInputImage)
			case mediacustody.MediaKindAudio:
				add(aicapabilities.FeatureInputAudio)
			case mediacustody.MediaKindVideo:
				add(aicapabilities.FeatureInputVideo)
			case mediacustody.MediaKindDocument:
				for _, m := range roleSpec.AcceptedMIMEs {
					if strings.EqualFold(strings.TrimSpace(m), "application/pdf") {
						add(aicapabilities.FeatureInputPDF)
						break
					}
				}
			}
		}
	}
	if voiceDialect, ok := base.(nimillm.VoiceDialect); ok {
		policy := voiceDialect.HandlePolicy()
		if policy.SupportsReferenceAudio {
			add(aicapabilities.FeatureInputAudio)
		}
		if policy.SupportsTextDescription {
			add(aicapabilities.FeatureInputText)
		}
	}
	if len(featureSet) == 0 {
		return nil, true
	}
	out := make([]string, 0, len(featureSet))
	for feature := range featureSet {
		out = append(out, feature)
	}
	sort.Strings(out)
	return out, true
}

// ResolveCloudSupportedFeatures computes the canonical feature set for a Cloud
// target binding. Unlisted Day-0 targets (catalogModel == nil or without the
// capability) inherit the resolved L2 dialect's wire features; listed catalog
// targets keep their audited model features intersected with what the selected
// wire dialect can actually encode.
func ResolveCloudSupportedFeatures(
	provider string,
	capabilityContract string,
	wireDialect string,
	catalogModel *aicatalog.CatalogModelRecord,
	catalogSupportsCapability bool,
) []string {
	dialectFeatures, dialectResolved := DeriveCloudDialectFeatures(provider, capabilityContract, wireDialect)
	if catalogModel == nil || !catalogSupportsCapability {
		return dialectFeatures
	}
	if !dialectResolved {
		return append([]string(nil), catalogModel.Model.Features...)
	}
	dialectSet := make(map[string]struct{}, len(dialectFeatures))
	for _, f := range dialectFeatures {
		dialectSet[f] = struct{}{}
	}
	out := make([]string, 0, len(catalogModel.Model.Features))
	seen := make(map[string]struct{}, len(catalogModel.Model.Features))
	for _, raw := range catalogModel.Model.Features {
		f := strings.TrimSpace(raw)
		if f == "" {
			continue
		}
		if _, dup := seen[f]; dup {
			continue
		}
		if _, ok := dialectSet[f]; ok {
			seen[f] = struct{}{}
			out = append(out, f)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ProviderDialectProjections builds the proto maps/slices projected onto
// ProviderCatalogEntry and ConnectorModelDescriptor.
func ProviderDialectProjections(provider string, filterCapabilities []string) (map[string]string, []*runtimev1.ProviderCapabilityDialects) {
	policy, ok := ProviderDialectPolicyFor(provider)
	if !ok {
		return nil, nil
	}
	var allowed map[string]bool
	if len(filterCapabilities) > 0 {
		allowed = make(map[string]bool, len(filterCapabilities))
		for _, c := range filterCapabilities {
			if trimmed := strings.TrimSpace(c); trimmed != "" {
				allowed[trimmed] = true
			}
		}
	}
	defaults := make(map[string]string)
	caps := make([]string, 0, len(policy.DefaultByCapability))
	for capName, dialect := range policy.DefaultByCapability {
		if allowed != nil && !allowed[capName] {
			continue
		}
		defaults[capName] = dialect
		caps = append(caps, capName)
	}
	sort.Strings(caps)
	selectable := make([]*runtimev1.ProviderCapabilityDialects, 0, len(caps))
	for _, capName := range caps {
		dialects := policy.SelectableByCapability[capName]
		if len(dialects) == 0 {
			if d := defaults[capName]; d != "" {
				dialects = []string{d}
			}
		}
		selectable = append(selectable, &runtimev1.ProviderCapabilityDialects{
			CapabilityContract: capName,
			WireDialects:       append([]string(nil), dialects...),
		})
	}
	if len(defaults) == 0 {
		return nil, nil
	}
	return defaults, selectable
}

// ValidateCloudModelIDSyntax checks Rule 3 of §4.3: non-empty, trimmed,
// <= 256 Unicode code points, printable, and never a URL or machine-private ref.
func ValidateCloudModelIDSyntax(modelID string) bool {
	if modelID == "" || modelID != strings.TrimSpace(modelID) {
		return false
	}
	if !utf8.ValidString(modelID) || utf8.RuneCountInString(modelID) > 256 {
		return false
	}
	if strings.ContainsFunc(modelID, unicode.IsControl) {
		return false
	}
	lower := strings.ToLower(modelID)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "file://") || strings.HasPrefix(modelID, `\\`) {
		return false
	}
	return true
}

// DialectQuirksForTarget is the single source of truth for provider +
// model-scoped L2 DialectQuirks used uniformly across admission,
// CapabilityProfile projection, and execution.
func DialectQuirksForTarget(provider, wireDialect, modelID string) *nimillm.DialectQuirks {
	canonicalProvider := strings.ToLower(strings.TrimSpace(provider))
	wireDialect = strings.TrimSpace(wireDialect)
	modelID = strings.TrimSpace(modelID)

	var base *nimillm.DialectQuirks
	switch canonicalProvider {
	case "openai":
		if wireDialect == nimillm.DialectOpenAIResponses {
			base = &nimillm.DialectQuirks{
				Flags: map[string]bool{
					nimillm.QuirkFlagForceStreamOnWire:         true,
					nimillm.QuirkFlagIncludeEncryptedReasoning: true,
					nimillm.QuirkFlagForceParallelToolsTrue:    true,
				},
			}
		}
	case "openai_chatgpt_plan":
		base = &nimillm.DialectQuirks{
			Flags: map[string]bool{
				nimillm.QuirkFlagForceStreamOnWire:         true,
				nimillm.QuirkFlagNoRedirects:               true,
				nimillm.QuirkFlagDisallowGenControls:       true,
				nimillm.QuirkFlagIncludeEncryptedReasoning: true,
				nimillm.QuirkFlagChatGPTPlanNamespaceTools: true,
			},
		}
	case "openrouter":
		quirks := &nimillm.DialectQuirks{
			OpenRouterRequireParameters: true,
			ReasoningWireMode:           nimillm.ReasoningWireModeReasoningObject,
			ContinuityCarrier:           nimillm.ContinuityCarrierReasoning,
		}
		if wireDialect == nimillm.DialectOpenAIEmbeddings {
			quirks.EmbedPurposeMode = nimillm.EmbedPurposeModeInputType
		}
		if wireDialect == nimillm.DialectOpenAIAudioTranscriptions {
			quirks.Flags = map[string]bool{
				nimillm.QuirkFlagOpenRouterAudioJSON: true,
			}
		}
		base = quirks
	case "perplexity":
		if wireDialect == nimillm.DialectOpenAIResponses {
			base = &nimillm.DialectQuirks{
				PathOverride: "/agent",
				MaxSteps:     1,
				Flags: map[string]bool{
					nimillm.QuirkFlagForceStreamOnWire: true,
					nimillm.QuirkFlagPerplexityAgent:   true,
				},
			}
		}
	case "spark_maas":
		if wireDialect == nimillm.DialectOpenAIResponses {
			base = &nimillm.DialectQuirks{
				PathOverride:          "/v1/responses",
				StripBasePathSuffixes: []string{"/v2"},
			}
		}
	case "azure":
		quirks := &nimillm.DialectQuirks{
			APIKeyHeader: "api-key",
		}
		if wireDialect == nimillm.DialectOpenAIResponses {
			quirks.Flags = map[string]bool{
				nimillm.QuirkFlagForceStreamOnWire:         true,
				nimillm.QuirkFlagIncludeEncryptedReasoning: true,
			}
		}
		base = quirks
	case "xai":
		if wireDialect == nimillm.DialectOpenAIResponses {
			base = &nimillm.DialectQuirks{
				Flags: map[string]bool{
					nimillm.QuirkFlagForceStreamOnWire:         true,
					nimillm.QuirkFlagIncludeEncryptedReasoning: true,
					nimillm.QuirkFlagXAIResponsesToolStrict:    true,
				},
			}
		} else if wireDialect == nimillm.DialectOpenAIRealtimeWS {
			base = &nimillm.DialectQuirks{
				Values: map[string]string{
					"realtime_profile": "xai",
				},
			}
		}
	case "anthropic":
		base = &nimillm.DialectQuirks{
			APIKeyHeader: "x-api-key",
		}
	case "minimax":
		if wireDialect == nimillm.DialectAnthropicMessages {
			base = &nimillm.DialectQuirks{
				PathOverride:          "/anthropic/v1/messages",
				StripBasePathSuffixes: []string{"/v1", "/anthropic/v1", "/anthropic"},
				Flags: map[string]bool{
					nimillm.QuirkFlagAnthropicBearerAuth:     true,
					nimillm.QuirkFlagAllowVideoInput:         true,
					nimillm.QuirkFlagDefaultAdaptiveThinking: true,
				},
			}
		}
	case "bedrock":
		if wireDialect == nimillm.DialectAnthropicMessages {
			base = &nimillm.DialectQuirks{
				Flags: map[string]bool{
					nimillm.QuirkFlagBedrockClaudeBearer: true,
				},
			}
		} else if wireDialect == nimillm.DialectOpenAIResponses {
			base = &nimillm.DialectQuirks{
				PathOverride: "/openai/v1/responses",
				Flags: map[string]bool{
					nimillm.QuirkFlagIncludeEncryptedReasoning: true,
				},
			}
		}
	case "gemini":
		if strings.HasPrefix(wireDialect, "gemini.") {
			quirks := &nimillm.DialectQuirks{
				APIKeyHeader: "x-goog-api-key",
			}
			if wireDialect == nimillm.DialectGeminiImages {
				model := FindCatalogModelByProviderModelID(builtInCloudCatalog(), "", canonicalProvider, modelID)
				if model != nil && slices.Contains(model.Model.Features, "input.mask") {
					quirks.Flags = map[string]bool{nimillm.QuirkFlagGeminiNanoBanana3Image: true}
				}
			}
			if wireDialect == nimillm.DialectGeminiEmbed &&
				(strings.EqualFold(modelID, "gemini-embedding-2") || strings.EqualFold(modelID, "gemini-embedding-2-preview")) {
				quirks.DisableTaskType = true
			}
			base = quirks
		}
	case "elevenlabs":
		base = &nimillm.DialectQuirks{
			APIKeyHeader: "xi-api-key",
		}
	case "deepseek":
		base = &nimillm.DialectQuirks{
			ReasoningWireMode: nimillm.ReasoningWireModeThinkingObject,
			ContinuityCarrier: nimillm.ContinuityCarrierReasoningContent,
			Flags: map[string]bool{
				nimillm.QuirkFlagDefaultThinkingDisabled: true,
			},
		}
	case "dashscope":
		quirks := &nimillm.DialectQuirks{
			ReasoningWireMode: nimillm.ReasoningWireModeEnableThinking,
			ContinuityCarrier: nimillm.ContinuityCarrierReasoningContent,
			Flags: map[string]bool{
				nimillm.QuirkFlagDashScopePreserveThinking: true,
			},
			Values: map[string]string{
				nimillm.QuirkValueInputAudioDataPrefix: "data:;",
			},
		}
		if wireDialect == nimillm.DialectOpenAIEmbeddings {
			quirks.MaxBatchSize = 10
		}
		if wireDialect == nimillm.DialectDashScopeVoice {
			quirks.Flags = map[string]bool{
				nimillm.QuirkFlagAllowRemoteHTTPS: true,
			}
		}
		if wireDialect == nimillm.DialectOpenAIRealtimeWS {
			quirks.Values["realtime_profile"] = "dashscope"
		}
		base = quirks
	case "volcengine":
		quirks := &nimillm.DialectQuirks{
			ReasoningWireMode: nimillm.ReasoningWireModeThinkingObject,
			ContinuityCarrier: nimillm.ContinuityCarrierReasoningContent,
		}
		if wireDialect == nimillm.DialectOpenAIImagesJSON {
			quirks.Values = map[string]string{
				nimillm.QuirkValueReferenceImagesField: "image",
			}
		}
		base = quirks
	case "flux":
		base = &nimillm.DialectQuirks{
			APIKeyHeader: "x-key",
		}
	case "ideogram":
		base = &nimillm.DialectQuirks{
			APIKeyHeader: "Api-Key",
		}
	case "glm":
		base = &nimillm.DialectQuirks{
			ReasoningWireMode: nimillm.ReasoningWireModeThinkingObject,
			ContinuityCarrier: nimillm.ContinuityCarrierReasoningContent,
			Flags: map[string]bool{
				nimillm.QuirkFlagClearThinkingFalse: true,
				nimillm.QuirkFlagToolStream:         true,
			},
		}
	case "mimo":
		if wireDialect == nimillm.DialectOpenAIChatCompletions {
			base = &nimillm.DialectQuirks{
				ReasoningWireMode: nimillm.ReasoningWireModeThinkingObject,
				ContinuityCarrier: nimillm.ContinuityCarrierReasoningContent,
				Values: map[string]string{
					nimillm.QuirkValueInputAudioDataPrefix: "data:mime",
				},
			}
		}
	case "kimi":
		if wireDialect == nimillm.DialectOpenAIChatCompletions {
			base = &nimillm.DialectQuirks{
				ContinuityCarrier: nimillm.ContinuityCarrierReasoningContent,
				Flags: map[string]bool{
					nimillm.QuirkFlagUseMaxCompletionToken: true,
					nimillm.QuirkFlagAllowVideoInput:       true,
				},
				Values: map[string]string{
					nimillm.QuirkValueDefaultReasoningEffort: "max",
				},
			}
		}
	case "stepfun":
		if wireDialect == nimillm.DialectOpenAIChatCompletions {
			base = &nimillm.DialectQuirks{
				Values: map[string]string{
					nimillm.QuirkValueReasoningFormat: "general",
				},
			}
		}
	case "siliconflow":
		quirks := &nimillm.DialectQuirks{
			UseJSONEnvelope: true,
		}
		if wireDialect == nimillm.DialectOpenAIEmbeddings {
			quirks.EmbedPurposeMode = nimillm.EmbedPurposeModeUnsupported
		}
		if wireDialect == nimillm.DialectCohereRerank {
			quirks.Flags = map[string]bool{
				nimillm.QuirkFlagCohereRerankV1: true,
			}
		}
		if wireDialect == nimillm.DialectOpenAIImagesJSON {
			quirks.MaxBatchSize = 1
			quirks.Values = map[string]string{
				nimillm.QuirkValueSizeField:            "image_size",
				nimillm.QuirkValueReferenceImagesField: "image_numbered",
			}
		}
		if wireDialect == nimillm.DialectOpenAIAudioTranscriptions {
			quirks.Flags = map[string]bool{
				"disable_timestamps": true,
				"disable_diarize":    true,
			}
		}
		base = quirks
	case "together":
		quirks := &nimillm.DialectQuirks{
			UseJSONEnvelope: true,
		}
		if wireDialect == nimillm.DialectOpenAIImagesJSON {
			quirks.DefaultOutputFormat = "png"
			quirks.Flags = map[string]bool{
				"disable_negative_prompt": true,
			}
			quirks.Values = map[string]string{
				nimillm.QuirkValueSizeMode:       "width_height",
				nimillm.QuirkValueResponseFormat: "base64",
			}
		}
		if wireDialect == nimillm.DialectOpenAIAudioSpeech {
			quirks.Flags = map[string]bool{
				"disable_speed": true,
			}
		}
		if wireDialect == nimillm.DialectOpenAIAudioTranscriptions {
			quirks.Flags = map[string]bool{
				"disable_diarize": true,
			}
		}
		base = quirks
	case "google_cloud_tts":
		base = &nimillm.DialectQuirks{
			Values: map[string]string{
				nimillm.QuirkValueAudioDefaultFormat:  "wav",
				nimillm.QuirkValueDefaultSampleRateHz: "24000",
				"default_language":                    "en-US",
			},
		}
	case "volcengine_openspeech":
		base = &nimillm.DialectQuirks{
			APIKeyHeader: "X-Api-Key",
		}
	case "groq":
		if wireDialect == nimillm.DialectOpenAIChatCompletions {
			base = &nimillm.DialectQuirks{
				Flags: map[string]bool{
					nimillm.QuirkFlagUseMaxCompletionToken:         true,
					nimillm.QuirkFlagDisallowToolsWithStrictSchema: true,
				},
				Values: map[string]string{
					nimillm.QuirkValueReasoningFormat: "hidden",
				},
			}
		} else if wireDialect == nimillm.DialectOpenAIAudioSpeech {
			base = &nimillm.DialectQuirks{
				Values: map[string]string{
					nimillm.QuirkValueAudioDefaultFormat: "wav",
				},
			}
		}
	case "mistral":
		if wireDialect == nimillm.DialectOpenAIChatCompletions {
			base = &nimillm.DialectQuirks{
				ContinuityCarrier: nimillm.ContinuityCarrierContentThinking,
			}
		} else if wireDialect == nimillm.DialectOpenAIAudioTranscriptions {
			base = &nimillm.DialectQuirks{
				Flags: map[string]bool{
					"mistral_diarize": true,
				},
			}
		}
	}

	if canonicalProvider == "dashscope" && wireDialect == nimillm.DialectDashScopeVoice && modelID != "" {
		if resolver := builtInCloudCatalog(); resolver != nil {
			for _, workflowType := range []string{"reference_audio", "text_description"} {
				if res, err := resolver.ResolveVoiceWorkflow("dashscope", modelID, workflowType); err == nil &&
					strings.EqualFold(strings.TrimSpace(res.WorkflowFamily), "cosyvoice") {
					if base == nil {
						base = &nimillm.DialectQuirks{}
					}
					if base.Values == nil {
						base.Values = map[string]string{}
					}
					base.Values["voice_contract"] = "cosyvoice"
					break
				}
			}
		}
	}

	return base
}

// IsOfficialDefaultEndpoint reports whether record uses the official audited
// default endpoint for its provider (custom proxies & explicit-endpoint-only
// providers like openai_compatible/nimillm return false).
func IsOfficialDefaultEndpoint(record ConnectorRecord) bool {
	provider := strings.TrimSpace(record.Provider)
	policy, ok := ProviderDialectPolicyFor(provider)
	if !ok || policy.RequiresExplicitEndpoint {
		return false
	}
	defaultEP := normalizeEndpointForComparison(policy.DefaultEndpoint)
	if defaultEP == "" {
		return false
	}
	actualEP := normalizeEndpointForComparison(record.Endpoint)
	if actualEP == "" {
		return true
	}
	if actualEP == defaultEP {
		return true
	}
	// Accept the bare official origin (e.g. "https://api.openai.com" for
	// default "https://api.openai.com/v1") when scheme+host match exactly and
	// the default path is a standard API version root.
	actualU, errA := url.Parse(actualEP)
	defaultU, errD := url.Parse(defaultEP)
	if errA == nil && errD == nil &&
		actualU.Scheme == defaultU.Scheme &&
		actualU.Host == defaultU.Host &&
		actualU.Path == "" {
		switch defaultU.Path {
		case "/v1", "/v2", "/v1beta", "/api/v1", "/compatible-mode/v1":
			return true
		}
	}
	return false
}

// EffectiveDiscoveryEndpoint returns the effective base URL for live model
// discovery. Only when record matches IsOfficialDefaultEndpoint (including an
// admitted official bare origin such as "https://api.openai.com" for official
// default "https://api.openai.com/v1") does it normalize to the audited
// policy.DefaultEndpoint; arbitrary custom endpoints remain exact.
func EffectiveDiscoveryEndpoint(record ConnectorRecord) string {
	actual := strings.TrimSpace(record.Endpoint)
	if IsOfficialDefaultEndpoint(record) {
		if policy, ok := ProviderDialectPolicyFor(record.Provider); ok && strings.TrimSpace(policy.DefaultEndpoint) != "" {
			return strings.TrimSpace(policy.DefaultEndpoint)
		}
	}
	return actual
}

func normalizeEndpointForComparison(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return strings.TrimRight(strings.ToLower(trimmed), "/")
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	u.Path = strings.TrimRight(u.Path, "/")
	return u.String()
}

// FindCatalogModelByProviderModelID looks up a built-in catalog model matching
// provider and modelID (by either ApiModelID or ModelID).
func FindCatalogModelByProviderModelID(modelCatalog *aicatalog.Resolver, _ string, provider, modelID string) *aicatalog.CatalogModelRecord {
	if modelCatalog == nil {
		return nil
	}
	provider = strings.TrimSpace(provider)
	modelID = strings.TrimSpace(modelID)
	if provider == "" || modelID == "" {
		return nil
	}
	models, _, err := modelCatalog.ListCatalogModelsForProvider(provider)
	if err != nil {
		return nil
	}
	for _, item := range models {
		if strings.TrimSpace(item.Model.ModelID) == modelID || catalogProviderModelID(item.Model) == modelID {
			cp := item
			return &cp
		}
	}
	return nil
}

// DeriveCloudVerificationState derives VerificationState orthogonally from
// target_source: official default endpoint + audited dialect + audited catalog
// row supporting capabilityContract -> VERIFIED; everything else -> UNVERIFIED.
func DeriveCloudVerificationState(
	record ConnectorRecord,
	modelCatalog *aicatalog.Resolver,
	accountID string,
	capabilityContract string,
	modelID string,
	wireDialect string,
) (runtimev1.VerificationState, *aicatalog.CatalogModelRecord) {
	provider := strings.TrimSpace(record.Provider)
	capabilityContract = strings.TrimSpace(capabilityContract)
	modelID = strings.TrimSpace(modelID)
	wireDialect = strings.TrimSpace(wireDialect)

	catalogModel := FindCatalogModelByProviderModelID(modelCatalog, accountID, provider, modelID)
	if catalogModel == nil {
		return runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED, nil
	}
	if !IsOfficialDefaultEndpoint(record) {
		return runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED, catalogModel
	}
	if capabilityContract != "" {
		auditedDialect, auditedOK := ResolveCloudModelWireDialect(provider, capabilityContract, "", catalogModel)
		effectiveDialect, ok := ResolveCloudModelWireDialect(provider, capabilityContract, wireDialect, catalogModel)
		if !ok || !auditedOK || effectiveDialect == "" || effectiveDialect != auditedDialect {
			return runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED, catalogModel
		}
		caps := catalogConnectorModelCapabilities(modelCatalog, accountID, provider, catalogModel.Model.ModelID, catalogModel.Model.Capabilities)
		if !containsExact(caps, capabilityContract) {
			return runtimev1.VerificationState_VERIFICATION_STATE_UNVERIFIED, catalogModel
		}
	}
	return runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED, catalogModel
}

// CloudReasoningContinuityKind returns the canonical reasoning replay carrier
// kind for (provider, wireDialect, modelID), or "" when replay is unsupported.
func CloudReasoningContinuityKind(provider, wireDialect, modelID string) string {
	provider = strings.TrimSpace(provider)
	wireDialect = strings.TrimSpace(wireDialect)
	modelID = strings.TrimSpace(modelID)
	switch wireDialect {
	case nimillm.DialectOpenAIResponses:
		switch provider {
		case "openai":
			return "openai.responses.encrypted-reasoning"
		case "openai_chatgpt_plan":
			return "openai_chatgpt_plan.responses.encrypted-reasoning"
		case "azure":
			return "azure.responses.encrypted-reasoning." + modelID
		case "xai":
			return "xai." + modelID + ".responses.encrypted-reasoning"
		case "bedrock":
			return "bedrock.responses.encrypted-reasoning." + modelID
		default:
			if provider != "" {
				return provider + ".responses.encrypted-reasoning"
			}
			return "openai.responses.encrypted-reasoning"
		}
	case nimillm.DialectAnthropicMessages:
		if provider == "minimax" {
			return "minimax.messages.native-reasoning-replay." + modelID
		}
		return "anthropic.messages.thinking"
	case nimillm.DialectGeminiInteractions:
		return "gemini.interactions.thought"
	case nimillm.DialectGeminiGenerateContent:
		return "gemini.generate_content.thought"
	case nimillm.DialectOpenAIChatCompletions:
		quirks := DialectQuirksForTarget(provider, wireDialect, modelID)
		if quirks != nil && quirks.ContinuityCarrier != nimillm.ContinuityCarrierNone {
			return provider + ".chat.native-reasoning-replay." + modelID
		}
		return ""
	default:
		return ""
	}
}

// CloudReasoningControls narrows the dialect's encodable controls using
// the same model facts at selection and request capture. Discovery is scoped
// to the current Connector. Reviewed defaults only describe the audited route.
func CloudReasoningControls(wire *runtimev1.ReasoningInputCapabilities, state runtimev1.VerificationState, row *aicatalog.CatalogModelRecord, live *nimillm.ProbeModel) *runtimev1.ReasoningInputCapabilities {
	if wire == nil {
		return nil
	}
	var declaration *runtimev1.ReasoningInputCapabilities
	if live != nil && live.Reasoning != nil {
		declaration = live.Reasoning
	} else if state == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED && row != nil && row.Model.Profile != nil && row.Model.Profile.Reasoning != nil {
		r := row.Model.Profile.Reasoning
		declaration = &runtimev1.ReasoningInputCapabilities{
			SupportsDisabled: r.SupportsDisabled,
			SupportsAdaptive: r.SupportsAdaptive,
			SupportsRequired: r.SupportsRequired,
			SupportsBudget:   r.SupportsBudget,
		}
		for _, level := range r.Efforts {
			declaration.Efforts = append(declaration.Efforts, strings.ReplaceAll(level, "_", "-"))
		}
	}
	if declaration == nil {
		return wire
	}
	controls := &runtimev1.ReasoningInputCapabilities{
		FollowsModelDefault: true,
		SupportsDisabled:    wire.SupportsDisabled && declaration.SupportsDisabled,
		SupportsRequired:    wire.SupportsRequired && declaration.SupportsRequired,
		SupportsAdaptive:    wire.SupportsAdaptive && declaration.SupportsAdaptive,
		SupportsBudget:      wire.SupportsBudget && declaration.SupportsBudget,
		Presentations:       wire.Presentations,
	}
	for _, level := range declaration.Efforts {
		if slices.Contains(wire.Efforts, level) {
			controls.Efforts = append(controls.Efforts, level)
		}
	}
	// A model may expose only manual thinking with an exact budget.
	if controls.SupportsBudget && !controls.SupportsAdaptive && len(controls.Efforts) == 0 {
		controls.SupportsRequired = true
	}
	return controls
}

// ProjectCloudCapabilityProfile constructs the canonical CapabilityProfile for
// a Cloud selection or catalog row. ContextWindowTokens stays nil when unknown
// (never fabricates a default like 32768).
func ProjectCloudCapabilityProfile(
	provider string,
	capabilityContract string,
	modelID string,
	wireDialect string,
	verificationState runtimev1.VerificationState,
	catalogModel *aicatalog.CatalogModelRecord,
	discovered *nimillm.ProbeModel,
) *runtimev1.CapabilityProfile {
	provider = strings.TrimSpace(provider)
	capabilityContract = strings.TrimSpace(capabilityContract)
	wireDialect = strings.TrimSpace(wireDialect)
	if wireDialect == "" && capabilityContract != "" {
		if def, ok := ResolveCloudModelWireDialect(provider, capabilityContract, "", catalogModel); ok {
			wireDialect = def
		}
	}

	profile := &runtimev1.CapabilityProfile{
		WireDialect: wireDialect,
	}
	if catalogModel != nil && len(catalogModel.Model.SilentIgnoreFields) > 0 {
		profile.SilentIgnoreFields = append([]string(nil), catalogModel.Model.SilentIgnoreFields...)
	}

	// Only populate ContextWindowTokens from audited catalog evidence when VERIFIED
	// (official endpoint + audited dialect), or from explicit live discovery metadata;
	// leave nil when unknown. Unofficial endpoints must never leak audited catalog values.
	if verificationState == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED &&
		catalogModel != nil && catalogModel.Model.ContextWindowTokens > 0 {
		v := catalogModel.Model.ContextWindowTokens
		profile.ContextWindowTokens = &v
	} else if discovered != nil && discovered.ContextWindowTokens != nil && *discovered.ContextWindowTokens > 0 {
		v := *discovered.ContextWindowTokens
		profile.ContextWindowTokens = &v
	}

	quirks := DialectQuirksForTarget(provider, wireDialect, modelID)
	if base, err := CloudDialectRegistry().Resolve(wireDialect, capabilityContract); err == nil && base != nil {
		surface := base.Surface(quirks)
		budget := base.CustodyBudget(quirks)
		profile.InputRoles = wireSurfaceToMediaRoleCapabilities(surface)
		switch capabilityContract {
		case aicapabilities.TextGenerate:
			surface.Reasoning = CloudReasoningControls(surface.Reasoning, verificationState, catalogModel, discovered)
			profile.Detail = &runtimev1.CapabilityProfile_Text{
				Text: wireSurfaceToTextCapabilityProfile(provider, wireDialect, modelID, surface),
			}
		case aicapabilities.ImageGenerate:
			profile.Detail = &runtimev1.CapabilityProfile_Image{
				Image: wireSurfaceToImageCapabilityProfile(surface, budget, verificationState, catalogModel),
			}
		case aicapabilities.VideoGenerate:
			profile.Detail = &runtimev1.CapabilityProfile_Video{
				Video: wireSurfaceToVideoCapabilityProfile(surface, budget, catalogModel),
			}
		case aicapabilities.VideoUpscale:
			if catalogModel != nil && catalogModel.Model.Profile != nil {
				profile.Detail = &runtimev1.CapabilityProfile_Video{Video: &runtimev1.VideoCapabilityProfile{
					SupportedResolutions: append([]string(nil), catalogModel.Model.Profile.VideoResolutions...),
				}}
			}
		case aicapabilities.TextEmbed:
			profile.Detail = &runtimev1.CapabilityProfile_Embed{
				Embed: wireSurfaceToEmbedCapabilityProfile(surface, verificationState, catalogModel),
			}
		case aicapabilities.AudioSynthesize, aicapabilities.AudioTranscribe, aicapabilities.VoiceCreate:
			profile.Detail = &runtimev1.CapabilityProfile_Speech{
				Speech: wireSurfaceToSpeechCapabilityProfile(capabilityContract, wireDialect, base, surface, catalogModel),
			}
		case aicapabilities.MusicGenerate:
			profile.Detail = &runtimev1.CapabilityProfile_Music{
				Music: wireSurfaceToMusicCapabilityProfile(surface),
			}
		case aicapabilities.RealtimeInteract:
			profile.Detail = &runtimev1.CapabilityProfile_Realtime{
				Realtime: wireSurfaceToRealtimeCapabilityProfile(surface),
			}
		}
		return profile
	}

	// Fallback detail projection when a capability has no registered dialect entry.
	switch capabilityContract {
	case aicapabilities.TextGenerate:
		profile.Detail = &runtimev1.CapabilityProfile_Text{
			Text: &runtimev1.TextCapabilityProfile{
				SupportsStreaming: true,
			},
		}
	case aicapabilities.ImageGenerate:
		profile.Detail = &runtimev1.CapabilityProfile_Image{
			Image: wireSurfaceToImageCapabilityProfile(nimillm.WireSurface{}, mediacustody.CustodyBudget{}, verificationState, catalogModel),
		}
	case aicapabilities.VideoGenerate:
		profile.Detail = &runtimev1.CapabilityProfile_Video{
			Video: wireSurfaceToVideoCapabilityProfile(nimillm.WireSurface{}, mediacustody.CustodyBudget{}, catalogModel),
		}
	case aicapabilities.TextEmbed:
		profile.Detail = &runtimev1.CapabilityProfile_Embed{
			Embed: wireSurfaceToEmbedCapabilityProfile(nimillm.WireSurface{}, verificationState, catalogModel),
		}
	case aicapabilities.AudioSynthesize, aicapabilities.AudioTranscribe, aicapabilities.VoiceCreate:
		profile.Detail = &runtimev1.CapabilityProfile_Speech{
			Speech: wireSurfaceToSpeechCapabilityProfile(capabilityContract, wireDialect, nil, nimillm.WireSurface{}, catalogModel),
		}
	case aicapabilities.MusicGenerate:
		profile.Detail = &runtimev1.CapabilityProfile_Music{
			Music: wireSurfaceToMusicCapabilityProfile(nimillm.WireSurface{}),
		}
	case aicapabilities.RealtimeInteract:
		profile.Detail = &runtimev1.CapabilityProfile_Realtime{
			Realtime: wireSurfaceToRealtimeCapabilityProfile(nimillm.WireSurface{}),
		}
	}
	return profile
}

func wireSurfaceToMediaRoleCapabilities(surface nimillm.WireSurface) []*runtimev1.MediaRoleCapability {
	if len(surface.SupportedInputRoles) == 0 {
		return nil
	}
	roles := mediacustody.AllRoles()
	out := make([]*runtimev1.MediaRoleCapability, 0, len(surface.SupportedInputRoles))
	for _, role := range roles {
		spec, ok := surface.SupportedInputRoles[role]
		if !ok || spec.MaxItems == 0 {
			continue
		}
		carrier := runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_ARTIFACT_ONLY
		if spec.AllowRemoteHTTPS || surface.AllowsRemoteHTTPS(role) {
			carrier = runtimev1.MediaCarrierMode_MEDIA_CARRIER_MODE_ARTIFACT_OR_HTTPS_URL
		}
		for _, kind := range spec.MediaKinds {
			capItem := &runtimev1.MediaRoleCapability{
				Role:              role.ToProto(),
				MediaKind:         kind.ToProto(),
				MinItems:          uint32(max(spec.MinItems, 0)),
				AcceptedMimeTypes: append([]string(nil), spec.AcceptedMIMEs...),
				CarrierMode:       carrier,
			}
			if spec.MaxItems > 0 {
				v := uint32(spec.MaxItems)
				capItem.MaxItems = &v
			}
			if spec.MaxBytes > 0 {
				v := uint64(spec.MaxBytes)
				capItem.MaxItemBytes = &v
			}
			out = append(out, capItem)
		}
	}
	return out
}

func wireSurfaceToTextCapabilityProfile(provider, wireDialect, modelID string, surface nimillm.WireSurface) *runtimev1.TextCapabilityProfile {
	out := &runtimev1.TextCapabilityProfile{
		SupportsStreaming: surface.SupportsStreaming,
	}
	if surface.SupportsTools {
		choiceModes := []runtimev1.ToolChoiceMode{
			runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
			runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE,
		}
		if surface.SupportsToolChoice {
			choiceModes = append(choiceModes,
				runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_REQUIRED,
				runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_TOOL,
			)
		}
		out.ToolUse = &runtimev1.ToolUseCapabilityProjection{
			SupportedToolSpecKinds:        []runtimev1.ToolSpecKind{runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION},
			SupportedToolChoiceModes:      choiceModes,
			SupportsSingleCall:            true,
			SupportsMultipleCalls:         true,
			SupportsParallelCalls:         surface.SupportsParallelToolCalls,
			SupportsSync:                  true,
			SupportsStream:                surface.SupportsStreaming,
			SupportsToolOnlyResponse:      true,
			SupportsToolResultRoundTrip:   true,
			SupportsMixedTextAndToolCalls: true,
		}
	}
	if surface.SupportsStructuredOutput || surface.SupportsJSONSchema {
		out.StructuredOutput = &runtimev1.StructuredOutputCapabilityProjection{
			JsonObjectSync:         surface.SupportsStructuredOutput,
			JsonObjectStream:       surface.SupportsStructuredOutput && surface.SupportsStreaming,
			StrictJsonSchemaSync:   surface.SupportsJSONSchema,
			StrictJsonSchemaStream: surface.SupportsJSONSchema && surface.SupportsStreaming,
		}
	}
	out.Reasoning = surface.Reasoning
	if carrierKind := CloudReasoningContinuityKind(provider, wireDialect, modelID); carrierKind != "" {
		modes := []runtimev1.TextReplayExecutionMode{
			runtimev1.TextReplayExecutionMode_TEXT_REPLAY_EXECUTION_MODE_SYNC,
		}
		if surface.SupportsStreaming {
			modes = append(modes, runtimev1.TextReplayExecutionMode_TEXT_REPLAY_EXECUTION_MODE_STREAM)
		}
		out.Replay = &runtimev1.TextReplayCompatibility{
			AcceptedCarriers: []*runtimev1.TextReplayCarrierFormat{
				{
					Kind:           carrierKind,
					Version:        1,
					ExecutionModes: modes,
				},
			},
		}
	}
	mimeSet := make(map[string]struct{})
	for _, spec := range surface.SupportedInputRoles {
		for _, m := range spec.AcceptedMIMEs {
			if trimmed := strings.TrimSpace(m); trimmed != "" {
				mimeSet[trimmed] = struct{}{}
			}
		}
	}
	if len(mimeSet) > 0 {
		mimes := make([]string, 0, len(mimeSet))
		for m := range mimeSet {
			mimes = append(mimes, m)
		}
		sort.Strings(mimes)
		out.AcceptedAttachmentMimes = mimes
	}
	return out
}

func wireSurfaceToImageCapabilityProfile(surface nimillm.WireSurface, budget mediacustody.CustodyBudget, verification runtimev1.VerificationState, catalogModel *aicatalog.CatalogModelRecord) *runtimev1.ImageCapabilityProfile {
	out := &runtimev1.ImageCapabilityProfile{
		SupportedOutputFormats: append([]string(nil), surface.SupportedOutputFormats...),
		SupportsNegativePrompt: surface.SupportsField("negative_prompt"),
		SupportsSeed:           surface.SupportsField("seed"),
		SupportsStrength:       surface.SupportsField("strength"),
	}
	if verification == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED && catalogModel != nil && catalogModel.Model.Profile != nil {
		mp := catalogModel.Model.Profile
		if surface.SupportsField("size") {
			out.SupportedSizes = slices.Clone(mp.ImageSizes)
		}
		if surface.SupportsField("aspect_ratio") {
			out.SupportedAspectRatios = slices.Clone(mp.ImageAspectRatios)
		}
		if surface.SupportsField("background") {
			for _, background := range mp.ImageBackgrounds {
				if slices.Contains(surface.SupportedBackgrounds, background) {
					out.SupportedBackgrounds = append(out.SupportedBackgrounds, background)
				}
			}
		}
	}
	if surface.MaxOutputs > 0 {
		v := uint32(surface.MaxOutputs)
		out.MaxN = &v
	}
	if budget.MaxTotalBytes > 0 {
		v := uint64(budget.MaxTotalBytes)
		out.MaxTotalInputBytes = &v
	}
	return out
}

func wireSurfaceToVideoCapabilityProfile(surface nimillm.WireSurface, budget mediacustody.CustodyBudget, catalogModel *aicatalog.CatalogModelRecord) *runtimev1.VideoCapabilityProfile {
	out := &runtimev1.VideoCapabilityProfile{
		SupportsGenerateAudio:   surface.SupportsField("generate_audio"),
		SupportsReturnLastFrame: surface.SupportsField("return_last_frame"),
		SupportsNegativePrompt:  surface.SupportsField("negative_prompt"),
		SupportsSeed:            surface.SupportsField("seed"),
	}
	if budget.MaxTotalBytes > 0 {
		v := uint64(budget.MaxTotalBytes)
		out.MaxTotalInputBytes = &v
	}
	modes := make([]string, 0, 4)
	if surface.SupportsField("prompt") {
		modes = append(modes, "t2v")
	}
	if surface.SupportsRole(mediacustody.RoleFirstFrame) {
		modes = append(modes, "i2v-first-frame")
		if surface.SupportsRole(mediacustody.RoleLastFrame) {
			modes = append(modes, "i2v-first-last")
		}
	}
	if surface.SupportsRole(mediacustody.RoleReference) {
		modes = append(modes, "i2v-reference")
	}
	out.SupportedModes = modes
	if catalogModel != nil && catalogModel.Model.Profile != nil {
		mp := catalogModel.Model.Profile
		if len(mp.VideoModes) > 0 {
			out.SupportedModes = append([]string(nil), mp.VideoModes...)
		}
		if mp.VideoReturnLastFrame {
			out.SupportsReturnLastFrame = true
		}
		if len(mp.VideoResolutions) > 0 {
			out.SupportedResolutions = append([]string(nil), mp.VideoResolutions...)
		}
		if len(mp.VideoAspectRatios) > 0 {
			out.SupportedAspectRatios = append([]string(nil), mp.VideoAspectRatios...)
		}
		if len(mp.VideoDurationSecs) > 0 {
			out.SupportedDurationSeconds = append([]uint32(nil), mp.VideoDurationSecs...)
		}
	}
	return out
}

func wireSurfaceToEmbedCapabilityProfile(surface nimillm.WireSurface, verificationState runtimev1.VerificationState, catalogModel *aicatalog.CatalogModelRecord) *runtimev1.EmbedCapabilityProfile {
	out := &runtimev1.EmbedCapabilityProfile{
		SupportsCustomDimensions: surface.SupportsField("dimensions"),
	}
	if surface.SupportsField("purpose") {
		out.SupportedPurposes = []string{"retrieval_document", "retrieval_query"}
	}
	if surface.MaxBatchSize > 0 {
		v := uint32(surface.MaxBatchSize)
		out.MaxBatchSize = &v
	}
	if verificationState == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED &&
		catalogModel != nil && catalogModel.Model.EmbeddingDimension > 0 {
		v := uint32(catalogModel.Model.EmbeddingDimension)
		out.OutputDimension = &v
	}
	return out
}

func wireSurfaceToSpeechCapabilityProfile(capabilityContract, wireDialect string, base nimillm.BaseDialect, surface nimillm.WireSurface, catalogModel *aicatalog.CatalogModelRecord) *runtimev1.SpeechCapabilityProfile {
	out := &runtimev1.SpeechCapabilityProfile{
		SupportedAudioFormats:     append([]string(nil), surface.SupportedOutputFormats...),
		SupportsNativeStreaming:   surface.SupportsNativeAudioStream,
		SupportsLanguageSelection: surface.SupportsField("language"),
		SupportsTimestamps:        surface.SupportsField("timestamps") || surface.SupportsField("timestamp_granularities"),
		SupportsDiarization:       surface.SupportsField("diarization") || surface.SupportsField("diarize"),
		SupportsVoiceCloning:      capabilityContract == aicapabilities.VoiceCreate || surface.SupportsRole(mediacustody.RoleReference),
	}
	if refRole, ok := surface.SupportedInputRoles[mediacustody.RoleReference]; ok && refRole.MaxBytes > 0 {
		v := uint64(refRole.MaxBytes)
		out.MaxReferenceBytes = &v
	}
	if capabilityContract == aicapabilities.VoiceCreate {
		refTextMode := runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED
		if voiceDialect, ok := base.(nimillm.VoiceDialect); ok {
			policy := voiceDialect.HandlePolicy()
			switch {
			case strings.TrimSpace(wireDialect) == nimillm.DialectStepFunVoice:
				refTextMode = runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED
			case policy.SupportsReferenceAudio && (surface.SupportsField("reference_text") || surface.SupportsField("preview_text")):
				refTextMode = runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL
			case policy.SupportsTextDescription && !policy.SupportsReferenceAudio:
				refTextMode = runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED
			}
		}
		out.ReferenceTextMode = refTextMode
	}
	if catalogModel != nil {
		if len(catalogModel.Model.VoiceRefKinds) > 0 {
			out.SupportedVoiceRefKinds = catalogVoiceRefKindsToProto(catalogModel.Model.VoiceRefKinds)
		}
		if catalogModel.Model.Profile != nil && catalogModel.Model.Profile.SupportsNativeStreamTTS {
			out.SupportsNativeStreaming = true
		}
	}
	return out
}

func catalogVoiceRefKindsToProto(raw []string) []runtimev1.VoiceReferenceKind {
	if len(raw) == 0 {
		return nil
	}
	out := make([]runtimev1.VoiceReferenceKind, 0, len(raw))
	seen := make(map[runtimev1.VoiceReferenceKind]struct{}, len(raw))
	for _, entry := range raw {
		var kind runtimev1.VoiceReferenceKind
		switch strings.ToLower(strings.TrimSpace(entry)) {
		case "preset", "preset_voice_id":
			kind = runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET
		case "voice_asset", "voice_asset_id":
			kind = runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET
		case "provider_voice_ref":
			kind = runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PROVIDER_VOICE_REF
		default:
			continue
		}
		if _, dup := seen[kind]; dup {
			continue
		}
		seen[kind] = struct{}{}
		out = append(out, kind)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func wireSurfaceToMusicCapabilityProfile(surface nimillm.WireSurface) *runtimev1.MusicCapabilityProfile {
	lyricsMode := runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED
	if surface.SupportsField("lyrics") {
		lyricsMode = runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL
	}
	out := &runtimev1.MusicCapabilityProfile{
		LyricsMode:             lyricsMode,
		ScoreMode:              runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED,
		SupportsSeed:           surface.SupportsField("seed"),
		SupportsInstrumental:   surface.SupportsField("instrumental"),
		SupportedOutputFormats: append([]string(nil), surface.SupportedOutputFormats...),
	}
	if policy := surface.MusicDuration; policy != nil {
		if policy.MaxSeconds > 0 {
			maxSec := uint32(policy.MaxSeconds)
			out.MaxDurationSeconds = &maxSec
		}
		if policy.DefaultSeconds > 0 {
			defSec := uint32(policy.DefaultSeconds)
			out.DefaultDurationSeconds = &defSec
		}
	}
	return out
}

func wireSurfaceToRealtimeCapabilityProfile(surface nimillm.WireSurface) *runtimev1.RealtimeCapabilityProfile {
	return &runtimev1.RealtimeCapabilityProfile{
		SupportedInputCodecs:      append([]string(nil), surface.SupportedInputCodecs...),
		SupportedOutputCodecs:     append([]string(nil), surface.SupportedOutputFormats...),
		SupportedTurnDetections:   append([]string(nil), surface.SupportedTurnDetections...),
		SupportedInteractionModes: append([]string(nil), surface.SupportedInteractionModes...),
		SupportsAudioOutput:       surface.SupportsField("audio_output") || len(surface.SupportedOutputFormats) > 0,
		SupportsTextInput:         surface.SupportsField("text_input"),
		SupportsOwnerContextInput: surface.SupportsField("owner_context_input"),
	}
}
