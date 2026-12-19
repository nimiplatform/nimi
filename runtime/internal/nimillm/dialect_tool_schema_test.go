package nimillm

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/status"
)

func TestUnknownToolDoesNotEchoProviderTextOrArguments(t *testing.T) {
	declared := map[string]TextToolDefinition{"inspect": {Name: "inspect"}}
	for _, name := range []string{"private_unavailable", "inspect"} {
		err := validateStrictToolCallArguments(DialectGeminiGenerateContent, name, "private_json", declared)
		diag, ok := aidiagnostic.Extract(err)
		if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Retryable ||
			(diag.Field == "tool_calls.undeclared") != (name != "inspect") ||
			strings.Contains(status.Convert(err).Proto().String(), "private_") || errors.Unwrap(err) != nil {
			t.Fatalf("unsafe tool rejection: %q", diag.Field)
		}
		if name != "inspect" {
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
				t.Fatalf("undeclared tool call reason = %v, want AI_TOOL_CALL_INVALID", err)
			}
		} else {
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
				t.Fatalf("malformed tool call args reason = %v, want AI_TOOL_CALL_INVALID", err)
			}
		}
	}
}

func TestMalformedToolCallArgumentsReturnToolCallInvalid(t *testing.T) {
	declared := map[string]TextToolDefinition{"inspect": {Name: "inspect"}}
	for _, tc := range []struct {
		name string
		args string
	}{
		{"empty", "   "},
		{"invalid_json", `{"secret":`},
		{"trailing_data", `{"ok":true}{"secret":1}`},
		{"non_object", `["secret"]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validateStrictToolCallArguments(DialectOpenAIChatCompletions, "inspect", tc.args, declared)
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
				t.Fatalf("%s reason = %v, want AI_TOOL_CALL_INVALID", tc.name, err)
			}
			diag, ok := aidiagnostic.Extract(err)
			if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Field != "tool_calls" || diag.Retryable {
				t.Fatalf("%s diagnostic = %+v ok=%v", tc.name, diag, ok)
			}
			if strings.Contains(status.Convert(err).Proto().String(), "secret") {
				t.Fatalf("%s leaked argument content", tc.name)
			}
		})
	}
}

func TestUndeclaredToolCallRejectedWhenNoToolsDeclared(t *testing.T) {
	for _, declared := range []map[string]TextToolDefinition{nil, {}} {
		err := validateStrictToolCallArguments(DialectOpenAIChatCompletions, "private_tool", `{"secret":"value"}`, declared)
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_TOOL_CALL_INVALID {
			t.Fatalf("empty declared tools must reject with AI_TOOL_CALL_INVALID, got %v", err)
		}
		diag, ok := aidiagnostic.Extract(err)
		if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Field != "tool_calls.undeclared" || diag.Retryable {
			t.Fatalf("unexpected diagnostic: %+v ok=%v", diag, ok)
		}
		if strings.Contains(status.Convert(err).Proto().String(), "private_tool") || strings.Contains(status.Convert(err).Proto().String(), "secret") {
			t.Fatal("undeclared tool rejection leaked private content")
		}
	}
}

func TestToolParameterDiagnosticOnlyIdentifiesAnUnambiguousConstraint(t *testing.T) {
	const name = "private_tool"
	for _, tc := range []struct{ label, schema, value, keyword string }{
		{"type", `{"type":"integer"}`, `"private_value"`, "type"},
		{"required", `{"required":["private_required"]}`, `{}`, "required"},
		{"unknown key", `{"additionalProperties":false}`, `{"private_key":true}`, "additionalProperties"},
		{"pattern", `{"pattern":"^private_pattern$"}`, `"private_value"`, "pattern"},
		{"short", `{"minLength":20}`, `"private_value"`, "minLength"},
		{"long", `{"maxLength":2}`, `"private_value"`, "maxLength"},
		{"few", `{"minItems":2}`, `["private_value"]`, "minItems"},
		{"many", `{"maxItems":1}`, `["private_value","private_other"]`, "maxItems"},
		{"low", `{"minimum":2}`, `1`, "minimum"},
		{"high", `{"maximum":1}`, `2`, "maximum"},
		{"enum", `{"enum":["private_choice"]}`, `"private_value"`, "enum"},
		{"constant", `{"const":"private_choice"}`, `"private_value"`, "const"},
		{"repeated", `{"items":{"type":"integer"}}`, `[false,"private_value"]`, "type"},
		{"mixed", `{"minLength":20,"pattern":"^private_pattern$"}`, `"private_value"`, ""},
		{"alternatives", `{"anyOf":[{"type":"integer"},{"type":"array"}]}`, `"private_value"`, ""},
		{"unrecognized", `{"uniqueItems":true}`, `[1,1]`, ""},
	} {
		t.Run(tc.label, func(t *testing.T) {
			declared := map[string]TextToolDefinition{name: {
				Name:                 name,
				ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"private_field":` + tc.schema + `}}`),
			}}
			err := validateStrictToolCallArguments(DialectGeminiGenerateContent, name, `{"private_field":`+tc.value+`}`, declared)
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
				t.Fatal("missing typed rejection")
			}
			want := "tool_calls.parameters"
			if tc.keyword != "" {
				want += "." + tc.keyword
			}
			diag, ok := aidiagnostic.Extract(err)
			if !ok || diag.Layer != aidiagnostic.WireDecode || diag.Dialect != DialectGeminiGenerateContent ||
				diag.Field != want || diag.Retryable || diag.UpstreamCode != "" || diag.UpstreamMessage != "" {
				t.Fatalf("expected bounded diagnostic %s, got field %q", want, diag.Field)
			}
			if errors.Unwrap(err) != nil || strings.Contains(err.Error(), "private_") ||
				strings.Contains(status.Convert(err).Proto().String(), "private_") {
				t.Fatal("tool schema or arguments escaped the decoder")
			}
		})
	}
}
