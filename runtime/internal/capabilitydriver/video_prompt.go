package capabilitydriver

import (
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// VideoPrompt returns the trimmed prompt text from a VideoGenerateScenarioSpec.
// @nimi-authority: rule.nimi.runtime.ai-provider.r075
func VideoPrompt(spec *runtimev1.VideoGenerateScenarioSpec) string {
	if spec == nil {
		return ""
	}
	return strings.TrimSpace(spec.GetPrompt())
}
