package localservice

import (
	"encoding/hex"
	"sort"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func normalizeVerifiedContentID(value string) string {
	normalized := normalizeExactSHA256Hex(value)
	if normalized == "" {
		return ""
	}
	return "sha256:" + normalized
}

func normalizeExactSHA256Hex(value string) string {
	normalized := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(value)), "sha256:")
	if len(normalized) != 64 {
		return ""
	}
	if _, err := hex.DecodeString(normalized); err != nil {
		return ""
	}
	return normalized
}

func normalizeStableStringSet(values []string) []string {
	set := make(map[string]struct{}, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" {
			set[value] = struct{}{}
		}
	}
	result := make([]string, 0, len(set))
	for value := range set {
		result = append(result, value)
	}
	sort.Strings(result)
	return result
}

func cloneLocalCapabilityRequirements(inputs []*capabilitydriver.LocalCapabilityRequirement) []*capabilitydriver.LocalCapabilityRequirement {
	return capabilitydriver.CloneLocalCapabilityRequirements(inputs)
}

func cloneLocalCapabilityRequirement(input *capabilitydriver.LocalCapabilityRequirement) *capabilitydriver.LocalCapabilityRequirement {
	return input.Clone()
}

func cloneModelAssetExactBindings(inputs []*capabilitydriver.ModelAssetExactBinding) []*capabilitydriver.ModelAssetExactBinding {
	return capabilitydriver.CloneModelAssetExactBindings(inputs)
}

func cloneModelAssetExactBinding(input *capabilitydriver.ModelAssetExactBinding) *capabilitydriver.ModelAssetExactBinding {
	return input.Clone()
}

func cloneCapabilityDriverModelAssetDescriptor(input capabilitydriver.ModelAssetDescriptor) capabilitydriver.ModelAssetDescriptor {
	input.ArtifactRoles = append([]string(nil), input.ArtifactRoles...)
	input.FormatProbe = append([]byte(nil), input.FormatProbe...)
	return input
}

func cloneCapabilityDriverModelAssetDescriptors(inputs []capabilitydriver.ModelAssetDescriptor) []capabilitydriver.ModelAssetDescriptor {
	result := make([]capabilitydriver.ModelAssetDescriptor, 0, len(inputs))
	for _, input := range inputs {
		result = append(result, cloneCapabilityDriverModelAssetDescriptor(input))
	}
	return result
}

func cloneAnyMap(input map[string]any) map[string]any {
	if len(input) == 0 {
		return map[string]any{}
	}
	result := make(map[string]any, len(input))
	for key, value := range input {
		switch typed := value.(type) {
		case map[string]any:
			result[key] = cloneAnyMap(typed)
		case []any:
			result[key] = append([]any(nil), typed...)
		default:
			result[key] = typed
		}
	}
	return result
}
