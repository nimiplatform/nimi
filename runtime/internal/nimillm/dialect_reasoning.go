package nimillm

import runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"

// These are wire controls, not a claim that every model accepts every level.
// Explicit activation with native intensity needs a real switch on the wire.
func openAIReasoningControls() *runtimev1.ReasoningInputCapabilities {
	return &runtimev1.ReasoningInputCapabilities{
		FollowsModelDefault: true, SupportsDisabled: true, SupportsRequired: true,
		Efforts:       []string{"minimal", "low", "medium", "high", "xhigh", "maximum"},
		Presentations: []string{"hidden", "summary"},
	}
}

func chatReasoningControls(quirks *DialectQuirks) *runtimev1.ReasoningInputCapabilities {
	controls := openAIReasoningControls()
	if quirks == nil {
		return controls
	}
	switch quirks.ReasoningWireMode {
	case ReasoningWireModeReasoningObject, ReasoningWireModeThinkingObject:
		controls.SupportsBudget = true
		controls.Efforts = append(controls.Efforts, "model-default")
	case ReasoningWireModeEnableThinking:
		controls.SupportsBudget = true
		if !dialectQuirkFlag(quirks, QuirkFlagDashScopePreserveThinking) {
			controls.Efforts = []string{"model-default"}
		}
	case ReasoningWireModeReasoningSplit:
		controls.Efforts = []string{"model-default"}
	case ReasoningWireModeThinkingConfig:
		controls.SupportsBudget = true
		controls.Efforts = nil
	}
	return controls
}

func geminiReasoningControls(budget bool) *runtimev1.ReasoningInputCapabilities {
	return &runtimev1.ReasoningInputCapabilities{
		FollowsModelDefault: true, SupportsRequired: true, SupportsAdaptive: true,
		SupportsDisabled: budget, SupportsBudget: budget,
		Efforts:       []string{"minimal", "low", "medium", "high", "xhigh"},
		Presentations: []string{"hidden", "summary"},
	}
}

func anthropicReasoningControls() *runtimev1.ReasoningInputCapabilities {
	return &runtimev1.ReasoningInputCapabilities{
		FollowsModelDefault: true, SupportsDisabled: true, SupportsAdaptive: true, SupportsBudget: true,
		Efforts:       []string{"model-default", "low", "medium", "high", "xhigh", "maximum"},
		Presentations: []string{"hidden", "summary"},
	}
}
