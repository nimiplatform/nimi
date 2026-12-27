package nimillm

import (
	"encoding/json"
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"google.golang.org/grpc/codes"
)

type openAITextWireError struct {
	Code    string          `json:"code"`
	Message string          `json:"message"`
	Type    string          `json:"type"`
	Param   json.RawMessage `json:"param"`
}

func normalizeOpenAITextHTTPError(dialect string, status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	base := NormalizeDialectHTTPError(dialect, status, body, hdr)
	if (status != http.StatusBadRequest && status != http.StatusUnprocessableEntity) ||
		base.ReasonCode != runtimev1.ReasonCode_AI_INPUT_INVALID {
		return base
	}
	var param json.RawMessage
	if base.Diagnostic.UpstreamCode == "unsupported_parameter" {
		var envelope struct {
			Error openAITextWireError `json:"error"`
		}
		if json.Unmarshal(body, &envelope) != nil || envelope.Error.Code != base.Diagnostic.UpstreamCode {
			return base
		}
		param = envelope.Error.Param
	}
	return classifyOpenAITextParameterError(base, param)
}

// An error in an accepted JSON or SSE response has no HTTP error status.
// In particular a parameter rejection is not a retryable gateway failure.
func (e *openAITextWireError) embeddedParameterError(dialect string) *aidiagnostic.Error {
	if e == nil {
		return nil
	}
	switch e.Code {
	case "unsupported_parameter", "unsupported_value", "invalid_parameter_error":
	default:
		return nil
	}
	diag := aidiagnostic.ExecutionDiagnostic{
		Layer:           aidiagnostic.UpstreamOrEngine,
		Dialect:         dialect,
		UpstreamCode:    e.Code,
		UpstreamMessage: e.Message,
	}.Normalize()
	code, reason, hint, _ := classifyUpstreamHTTPStatus(http.StatusBadRequest, diag.UpstreamMessage, nil, false)
	base := aidiagnostic.New(code, reason, diag, "upstream rejected request").WithActionHint(hint)
	if reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		return base
	}
	return classifyOpenAITextParameterError(base, e.Param)
}

func classifyOpenAITextParameterError(base *aidiagnostic.Error, param json.RawMessage) *aidiagnostic.Error {
	diag := base.Diagnostic
	switch diag.UpstreamCode {
	case "invalid_parameter_error":
		// A provider can abort structured generation before returning a
		// payload. The same code also covers bad schemas and missing inputs.
		msg := strings.ToLower(diag.UpstreamMessage)
		if strings.HasPrefix(msg, "model output ") && strings.Contains(msg, "generating a json response") &&
			strings.Contains(msg, "response_format") && strings.Contains(msg, "generation was aborted") {
			diag.Field = "structured_output"
			return aidiagnostic.New(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, diag,
				"upstream aborted structured text generation").WithActionHint("check_structured_output_or_select_another_model")
		}
	case "unsupported_parameter":
		if field := openAITextControlField(param); field != "" {
			diag.Field = field
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, diag,
				"selected model rejected a text generation control").WithActionHint("omit_unsupported_text_control_or_select_another_model")
		}
	}
	return base
}

// Only project canonical text controls. Untrusted paths and provider
// extensions must never become diagnostic field names.
func openAITextControlField(param json.RawMessage) string {
	var field string
	if json.Unmarshal(param, &field) != nil {
		return ""
	}
	switch field {
	case "temperature", "top_p", "stop", "seed", "max_tokens", "tools", "tool_choice", "parallel_tool_calls", "reasoning":
		return field
	case "max_output_tokens", "max_completion_tokens":
		return "max_tokens"
	case "response_format", "text.format":
		return "structured_output"
	case "reasoning_effort", "reasoning.effort":
		return "reasoning.effort"
	default:
		return ""
	}
}
