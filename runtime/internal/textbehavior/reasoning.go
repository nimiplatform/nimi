package textbehavior

import (
	"slices"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"google.golang.org/grpc/codes"
)

// EffortName is the public CapabilityProfile vocabulary, before native wire encoding.
func EffortName(effort runtimev1.ReasoningEffort) string {
	switch effort {
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MINIMAL:
		return "minimal"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_LOW:
		return "low"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MEDIUM:
		return "medium"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH:
		return "high"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH:
		return "xhigh"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM:
		return "maximum"
	case runtimev1.ReasoningEffort_REASONING_EFFORT_MODEL_DEFAULT:
		return "model-default"
	default:
		return ""
	}
}

// ValidateReasoningControls checks a well-formed request against the captured
// adapter's controls. A saved preference never grants execution support.
func ValidateReasoningControls(dialect string, controls *runtimev1.ReasoningInputCapabilities, config *runtimev1.ReasoningConfig) error {
	if supportsReasoning(controls, config) {
		return nil
	}
	return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED,
		aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.DialectSurface, Dialect: dialect, Field: "reasoning"},
		"selected model cannot honor the requested thinking control")
}

func supportsReasoning(controls *runtimev1.ReasoningInputCapabilities, config *runtimev1.ReasoningConfig) bool {
	switch config.GetActivation() {
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_UNSPECIFIED:
		return true
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED:
		return controls.GetSupportsDisabled()
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED:
		// A manual budget enables thinking directly, even on a protocol
		// whose named levels are only available with adaptive thinking.
		if !controls.GetSupportsRequired() && config.GetExactBudgetTokens() == 0 {
			return false
		}
	case runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE:
		if !controls.GetSupportsAdaptive() {
			return false
		}
	default:
		return false
	}
	if config.GetPresentation() == runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY && !slices.Contains(controls.GetPresentations(), "summary") {
		return false
	}
	if config.GetExactBudgetTokens() != 0 {
		return controls.GetSupportsBudget()
	}
	return slices.Contains(controls.GetEfforts(), EffortName(config.GetEffort()))
}
