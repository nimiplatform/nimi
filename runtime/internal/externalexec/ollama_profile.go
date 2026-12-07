package externalexec

import (
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

const (
	// OllamaChatWireDialect is the canonical D-02 wire dialect for Ollama /api/chat.
	OllamaChatWireDialect = "ollama.chat"
	// OllamaEmbedWireDialect is the canonical D-02 wire dialect for Ollama /api/embed.
	OllamaEmbedWireDialect = "ollama.embed"
)

// OllamaToolUseCapabilityProjection returns the implemented tool-use wire surface
// supported by Nimi's native ollama.chat dialect.
func OllamaToolUseCapabilityProjection() *runtimev1.ToolUseCapabilityProjection {
	return &runtimev1.ToolUseCapabilityProjection{
		SupportedToolSpecKinds: []runtimev1.ToolSpecKind{
			runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION,
		},
		SupportedToolChoiceModes: []runtimev1.ToolChoiceMode{
			runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
			runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_NONE,
		},
		SupportsSingleCall:            true,
		SupportsMultipleCalls:         true,
		SupportsParallelCalls:         true,
		SupportsSync:                  true,
		SupportsStream:                true,
		SupportsToolOnlyResponse:      true,
		SupportsToolResultRoundTrip:   true,
		SupportsMixedTextAndToolCalls: true,
	}
}

// OllamaReasoningInputCapabilities returns the implemented reasoning wire surface
// supported by Nimi's native ollama.chat dialect.
func OllamaReasoningInputCapabilities() *runtimev1.ReasoningInputCapabilities {
	return &runtimev1.ReasoningInputCapabilities{
		FollowsModelDefault: true,
		SupportsDisabled:    true,
		SupportsRequired:    true,
		SupportsAdaptive:    true,
		Efforts:             []string{"low", "medium", "high"},
		Presentations:       []string{"hidden", "summary"},
	}
}

// OllamaStructuredOutputCapabilityProjection returns the implemented structured
// output wire surface supported by Nimi's native ollama.chat dialect.
func OllamaStructuredOutputCapabilityProjection() *runtimev1.StructuredOutputCapabilityProjection {
	return &runtimev1.StructuredOutputCapabilityProjection{
		JsonObjectSync:         true,
		JsonObjectStream:       true,
		StrictJsonSchemaSync:   true,
		StrictJsonSchemaStream: true,
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// DeriveOllamaCapabilityProfile deterministically projects a consumer-safe,
// always-UNVERIFIED L3 CapabilityProfileSpec from Ollama /api/show metadata
// intersected with Nimi's implemented ollama.chat / ollama.embed wire handlers.
// Unknown ContextWindowTokens or OutputDimension always remain nil (never fabricated),
// and no private endpoints, IPs, or credentials are ever included.
func DeriveOllamaCapabilityProfile(
	capabilityContract string,
	meta *OllamaTargetMetadata,
) (*capabilitydriver.CapabilityProfileSpec, capabilitydriver.VerificationState, error) {
	contract := strings.TrimSpace(capabilityContract)
	var contextWindow *uint64
	if meta != nil && meta.ContextLength != nil && *meta.ContextLength > 0 {
		v := *meta.ContextLength
		contextWindow = &v
	}

	var profile *capabilitydriver.CapabilityProfileSpec
	switch contract {
	case aicapabilities.TextGenerate:
		declared := make(map[string]struct{})
		if meta != nil {
			for _, raw := range meta.DeclaredCapabilities {
				if token := strings.ToLower(strings.TrimSpace(raw)); token != "" {
					declared[token] = struct{}{}
				}
			}
		}
		legacyOmitted := len(declared) == 0
		textDetail := &capabilitydriver.TextCapabilityProfileSpec{
			SupportsStreaming: true,
		}
		var inputRoles []capabilitydriver.MediaRoleCapabilitySpec
		if !legacyOmitted {
			if _, hasTools := declared["tools"]; hasTools {
				textDetail.ToolUse = OllamaToolUseCapabilityProjection()
			}
			if _, hasThinking := declared["thinking"]; hasThinking {
				textDetail.Reasoning = OllamaReasoningInputCapabilities()
			}
			if _, hasCompletion := declared["completion"]; hasCompletion {
				textDetail.StructuredOutput = OllamaStructuredOutputCapabilityProjection()
			}
			if _, hasVision := declared["vision"]; hasVision {
				imageMIMEs := AdapterOllama.AcceptedUploadMIMETypes(mediacustody.MediaKindImage)
				textDetail.AcceptedAttachmentMIMEs = append([]string(nil), imageMIMEs...)
				inputRoles = []capabilitydriver.MediaRoleCapabilitySpec{
					{
						Role:              capabilitydriver.MediaInputRoleReference,
						MediaKind:         capabilitydriver.MediaKindImage,
						MinItems:          0,
						AcceptedMIMETypes: append([]string(nil), imageMIMEs...),
						CarrierMode:       capabilitydriver.MediaCarrierModeArtifactOnly,
					},
				}
			}
		}
		profile = &capabilitydriver.CapabilityProfileSpec{
			ContextWindowTokens: contextWindow,
			WireDialect:         OllamaChatWireDialect,
			InputRoles:          inputRoles,
			Text:                textDetail,
		}

	case aicapabilities.TextEmbed:
		var outDim *uint32
		if meta != nil && meta.EmbeddingDimensions != nil && *meta.EmbeddingDimensions > 0 {
			v := *meta.EmbeddingDimensions
			outDim = &v
		}
		profile = &capabilitydriver.CapabilityProfileSpec{
			ContextWindowTokens: contextWindow,
			WireDialect:         OllamaEmbedWireDialect,
			Embed: &capabilitydriver.EmbedCapabilityProfileSpec{
				OutputDimension:          outDim,
				SupportsCustomDimensions: true,
			},
		}

	default:
		return nil, "", fmt.Errorf("derive ollama capability profile: unsupported capability_contract %q", contract)
	}

	normalized, err := capabilitydriver.NormalizeCapabilityProfileSpec(profile)
	if err != nil {
		return nil, "", fmt.Errorf("derive ollama capability profile: %w", err)
	}
	return normalized, capabilitydriver.VerificationStateUnverified, nil
}

// DeriveOllamaCapabilityProfileFromSnapshot projects a conservative, zero-network
// CapabilityProfileSpec from a persisted OllamaModelSnapshot (for example when
// an executor is disabled or queried offline without making outbound calls).
func DeriveOllamaCapabilityProfileFromSnapshot(
	capabilityContract string,
	snap *OllamaModelSnapshot,
) (*capabilitydriver.CapabilityProfileSpec, capabilitydriver.VerificationState, error) {
	var meta *OllamaTargetMetadata
	if snap != nil {
		meta = &OllamaTargetMetadata{
			ModelName: snap.ModelName,
			Digest:    snap.Digest,
		}
		if snap.ContextLength > 0 {
			v := snap.ContextLength
			meta.ContextLength = &v
		}
		if snap.EmbeddingLength > 0 {
			v := snap.EmbeddingLength
			meta.EmbeddingDimensions = &v
		}
	}
	return DeriveOllamaCapabilityProfile(capabilityContract, meta)
}
