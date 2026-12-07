package nimillm

import "strings"

const anthropicVersionHeaderValue = "2023-06-01"

var anthropicCommonBetas = []string{
	"fine-grained-tool-streaming-2025-05-14",
}

var anthropicOAuthBetas = []string{
	"claude-code-20250219",
	"oauth-2025-04-20",
}

func (b *Backend) supportsAnthropicMessages() bool {
	if b == nil || b.azureOpenAI {
		return false
	}
	lowerName := strings.ToLower(strings.TrimSpace(b.Name))
	// These provider identities are captured by the Cloud backend factory.
	// A proxy directory named /anthropic cannot change their credential scheme.
	switch strings.TrimPrefix(lowerName, "cloud-") {
	case "openai", "openai_compatible", "openrouter", "together", "siliconflow", "qianfan", "spark", "spark_reasoning", "spark_maas", "loudly", "mubert", "volcengine_openspeech", "minimax-audio":
		return false
	}
	lowerBase := strings.ToLower(strings.TrimSpace(b.baseURL))
	return strings.Contains(lowerName, "anthropic") ||
		strings.Contains(lowerBase, "api.anthropic.com") ||
		strings.HasSuffix(strings.TrimSuffix(lowerBase, "/"), "/anthropic")
}

func isAnthropicOAuthToken(token string) bool {
	normalized := strings.TrimSpace(token)
	if normalized == "" {
		return false
	}
	if strings.HasPrefix(normalized, "sk-ant-api") {
		return false
	}
	return strings.HasPrefix(normalized, "sk-ant-") || strings.HasPrefix(normalized, "eyJ")
}

func anthropicCredentialHeaders(token string) map[string]string {
	headers := map[string]string{
		"anthropic-version": anthropicVersionHeaderValue,
	}
	if isAnthropicOAuthToken(token) {
		betas := append([]string{}, anthropicCommonBetas...)
		betas = append(betas, anthropicOAuthBetas...)
		headers["anthropic-beta"] = strings.Join(betas, ",")
		headers["user-agent"] = "claude-cli/2.1.74 (external, cli)"
		headers["x-app"] = "cli"
	}
	return headers
}
