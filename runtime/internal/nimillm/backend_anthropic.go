package nimillm

import "strings"

const anthropicVersionHeaderValue = "2023-06-01"

func (b *Backend) supportsAnthropicMessages() bool {
	if b == nil || b.azureOpenAI {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(b.discoveryTransport), "anthropic_models") {
		return true
	}
	return normalizeProbeProviderToken(b.Name) == "anthropic"
}
