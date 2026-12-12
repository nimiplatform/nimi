package aiconfig

import (
	"fmt"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

// ReasoningDefault decodes the portable slot preference. Model compatibility
// belongs to invocation, since a binding can change independently of this intent.
func ReasoningDefault(defaults *structpb.Struct) (*runtimev1.ReasoningConfig, error) {
	value, exists := defaults.GetFields()["reasoning"]
	if !exists {
		return nil, nil
	}
	fields := value.GetStructValue().GetFields()
	for key := range fields {
		if key != "activation" && key != "effort" {
			return nil, fmt.Errorf("defaults.reasoning.%s is not a slot preference", key)
		}
	}
	result := &runtimev1.ReasoningConfig{Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_HIDDEN}
	effort, hasEffort := fields["effort"]
	switch fields["activation"].GetStringValue() {
	case "disabled":
		if hasEffort {
			return nil, fmt.Errorf("disabled reasoning cannot specify effort")
		}
		result.Activation = runtimev1.ReasoningActivation_REASONING_ACTIVATION_DISABLED
		return result, nil
	case "required":
		result.Activation = runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED
	case "adaptive":
		result.Activation = runtimev1.ReasoningActivation_REASONING_ACTIVATION_ADAPTIVE
	default:
		return nil, fmt.Errorf("defaults.reasoning requires a valid activation")
	}
	// Explicit activation without an intensity delegates only the intensity.
	level := runtimev1.ReasoningEffort_REASONING_EFFORT_MODEL_DEFAULT
	if hasEffort {
		switch effort.GetStringValue() {
		case "minimal":
			level = runtimev1.ReasoningEffort_REASONING_EFFORT_MINIMAL
		case "low":
			level = runtimev1.ReasoningEffort_REASONING_EFFORT_LOW
		case "medium":
			level = runtimev1.ReasoningEffort_REASONING_EFFORT_MEDIUM
		case "high":
			level = runtimev1.ReasoningEffort_REASONING_EFFORT_HIGH
		case "xhigh":
			level = runtimev1.ReasoningEffort_REASONING_EFFORT_XHIGH
		case "maximum":
			level = runtimev1.ReasoningEffort_REASONING_EFFORT_MAXIMUM
		case "model_default":
		default:
			return nil, fmt.Errorf("defaults.reasoning.effort is invalid")
		}
	}
	result.Intensity = &runtimev1.ReasoningConfig_Effort{Effort: level}
	return result, nil
}
