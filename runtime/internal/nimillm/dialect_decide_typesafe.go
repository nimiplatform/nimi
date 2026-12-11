package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

var _ DecideDialect = (*TypeSafeSystemOneDialect)(nil)

const typeSafeSystemOneMaxChoiceOptions = 255

// TypeSafeSystemOneDialect implements DecideDialect for the canonical D-02 wire
// dialect "typesafe.systemone".
//
// Invariants (D-03, §5.4 #7):
//   - Strict privacy boundary: non-2xx upstream response bodies are drained
//     directly to io.Discard and NEVER parsed, logged, or surfaced (DiscardBody: true).
//   - Strict JSON object decoding (no duplicate keys, no trailing bytes) and
//     strict answer index/question/candidate/probability [0,1] bounds validation.
//   - Zero model_id allowlists: target.ModelID flows directly on the wire.
type TypeSafeSystemOneDialect struct{}

// NewTypeSafeSystemOneDialect constructs a TypeSafeSystemOneDialect.
func NewTypeSafeSystemOneDialect() *TypeSafeSystemOneDialect {
	return &TypeSafeSystemOneDialect{}
}

func (d *TypeSafeSystemOneDialect) ID() string         { return DialectTypeSafeSystemOne }
func (d *TypeSafeSystemOneDialect) Capability() string { return aicapabilities.TextDecide }

func (d *TypeSafeSystemOneDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"state":     true,
			"questions": true,
		},
	}
}

func (d *TypeSafeSystemOneDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 0)
}

func (d *TypeSafeSystemOneDialect) NormalizeError(status int, _ []byte, hdr http.Header) *aidiagnostic.Error {
	// D-03 privacy boundary: DiscardBody is ALWAYS true and body is ALWAYS nil.
	return SanitizeHTTPError(status, nil, hdr, DialectTypeSafeSystemOne, nil, true)
}

func (d *TypeSafeSystemOneDialect) ValidateSpec(spec *runtimev1.TextDecideScenarioSpec) error {
	if len(spec.GetInputs()) != 0 {
		return dialectSurfaceError(d.ID(), "inputs", runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED, "TypeSafe accepts only decision text or JSON state")
	}
	for _, question := range spec.GetQuestions() {
		if question.GetScore() != nil {
			return dialectSurfaceError(d.ID(), "questions", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "TypeSafe does not accept score questions")
		}
		if len(question.GetChoice().GetCandidates()) > typeSafeSystemOneMaxChoiceOptions {
			return dialectInputError(d.ID(), "questions", "TypeSafe choice question exceeds its candidate limit", nil)
		}
	}
	return nil
}

func (d *TypeSafeSystemOneDialect) Decide(
	ctx context.Context,
	target DialectTarget,
	req *DecideRequest,
) (*DecideResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || req.Spec == nil {
		return nil, dialectInputError(d.ID(), "request", "a typed decision request is required", nil)
	}
	wireBody, err := encodeSystemOneDecisions(wireModelID(target), req.Spec)
	if err != nil {
		return nil, dialectInputError(d.ID(), "questions", "invalid decision request", err)
	}
	expectations := decisionLayout(req.Spec)

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/systemone")
	if err != nil {
		return nil, err
	}

	reqCtx := dialectRequestContext(ctx, target)
	client, httpReq, err := newSecuredHTTPRequest(reqCtx, http.MethodPost, targetURL, bytes.NewReader(wireBody))
	if err != nil {
		return nil, dialectTransportError(reqCtx, d.ID(), err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	applyDialectHeadersAndAuth(httpReq, target, "")

	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, dialectTransportError(reqCtx, d.ID(), err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Privacy boundary: drain directly into io.Discard; NEVER buffer or parse.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxTypeSafeErrorBodyDrainLen))
		return nil, d.NormalizeError(resp.StatusCode, nil, resp.Header)
	}

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading TypeSafe response body", err)
	}

	decision, usage, err := decodeTypeSafeResponse(d.ID(), rawResp, expectations)
	if err != nil {
		return nil, err
	}

	return &DecideResponse{
		Decision: decision,
		RawBody:  rawResp,
		MIMEType: "application/json",
		Usage:    usage,
		TraceID:  dialectTraceID(resp.Header),
	}, nil
}

func decodeTypeSafeResponse(dialectID string, rawResp []byte, expectations []decisionQuestionLayout) (*runtimev1.TextDecisionResult, *runtimev1.UsageStats, error) {
	top, err := strictDialectJSONObject(rawResp)
	if err != nil {
		return nil, nil, dialectWireDecodeError(dialectID, "response", "decision response is not a strict JSON object", err)
	}
	decision, err := decodeDecisionAnswers(dialectID, expectations, top["answers"])
	if err != nil {
		return nil, nil, err
	}
	var usage *runtimev1.UsageStats
	if rawUsage, present := top["usage"]; present && len(bytes.TrimSpace(rawUsage)) > 0 {
		if members, err := strictDialectJSONObject(rawUsage); err == nil {
			inTok, inOK := parseStrictNonNegInt64(members["input_tokens"])
			outTok, outOK := parseStrictNonNegInt64(members["output_tokens"])
			if inOK && outOK {
				usage = &runtimev1.UsageStats{InputTokens: inTok, OutputTokens: outTok}
			}
		}
	}
	return decision, usage, nil
}

var errStrictJSONMismatch = errors.New("malformed strict JSON")

func strictDialectJSONObject(raw json.RawMessage) (map[string]json.RawMessage, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	open, err := dec.Token()
	if err != nil || open != json.Delim('{') {
		return nil, errStrictJSONMismatch
	}
	members := make(map[string]json.RawMessage)
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, errStrictJSONMismatch
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, errStrictJSONMismatch
		}
		if _, dup := members[key]; dup {
			return nil, fmt.Errorf("duplicate object key %q", key)
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return nil, errStrictJSONMismatch
		}
		members[key] = val
	}
	if closeTok, err := dec.Token(); err != nil || closeTok != json.Delim('}') {
		return nil, errStrictJSONMismatch
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("trailing JSON content")
	}
	return members, nil
}

func strictDialectJSONString(raw json.RawMessage) (string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '"' {
		return "", errStrictJSONMismatch
	}
	var out string
	if err := json.Unmarshal(trimmed, &out); err != nil {
		return "", errStrictJSONMismatch
	}
	return out, nil
}

func strictDialectJSONNumber(raw json.RawMessage) (json.Number, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || (trimmed[0] != '-' && (trimmed[0] < '0' || trimmed[0] > '9')) {
		return "", errStrictJSONMismatch
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var num json.Number
	if err := dec.Decode(&num); err != nil {
		return "", errStrictJSONMismatch
	}
	if _, err := dec.Token(); err != io.EOF {
		return "", errStrictJSONMismatch
	}
	return num, nil
}

func strictDialectJSONProbability(raw json.RawMessage) (float64, error) {
	num, err := strictDialectJSONNumber(raw)
	if err != nil {
		return 0, err
	}
	val, err := strconv.ParseFloat(num.String(), 64)
	if err != nil || math.IsNaN(val) || math.IsInf(val, 0) {
		return 0, fmt.Errorf("non-finite probability")
	}
	if val < 0 || val > 1 {
		return 0, fmt.Errorf("probability %g outside [0,1]", val)
	}
	return val, nil
}

func parseStrictNonNegInt64(raw json.RawMessage) (int64, bool) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return 0, false
	}
	num, err := strictDialectJSONNumber(raw)
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseInt(num.String(), 10, 64)
	if err != nil || v < 0 {
		return 0, false
	}
	return v, true
}

func encodeSystemOneDecisions(modelID string, spec *runtimev1.TextDecideScenarioSpec) ([]byte, error) {
	var body bytes.Buffer
	body.WriteString(`{"state":`)
	if err := writeSystemOneContent(&body, spec.GetState(), true); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, fmt.Errorf("decision state: %w", err), grpcerr.ReasonOptions{})
	}
	body.WriteString(`,"model":`)
	if err := writeSystemOneString(&body, modelID); err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID, fmt.Errorf("decision model: %w", err), grpcerr.ReasonOptions{})
	}
	body.WriteString(`,"questions":{`)
	questionIDs := make(map[string]struct{}, len(spec.GetQuestions()))
	for index, question := range spec.GetQuestions() {
		id := question.GetId()
		if !validSystemOneKey(id) {
			return nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
				Message: fmt.Sprintf("decision question %d has an invalid id", index),
			})
		}
		if _, duplicate := questionIDs[id]; duplicate {
			return nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
				Message: "decision question id is duplicated",
			})
		}
		questionIDs[id] = struct{}{}
		if index > 0 {
			body.WriteByte(',')
		}
		if err := writeSystemOneString(&body, id); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, err, grpcerr.ReasonOptions{})
		}
		body.WriteByte(':')
		if err := writeSystemOneQuestion(&body, question); err != nil {
			return nil, grpcerr.WrapWithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, fmt.Errorf("decision question %d: %w", index, err), grpcerr.ReasonOptions{})
		}
	}
	body.WriteString(`}}`)
	if !json.Valid(body.Bytes()) {
		return nil, grpcerr.WithReasonCodeOptions(codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, grpcerr.ReasonOptions{
			Message: "decision request body is not valid JSON",
		})
	}
	return body.Bytes(), nil
}

func writeSystemOneQuestion(body *bytes.Buffer, question *runtimev1.TextDecisionQuestion) error {
	switch kind := question.GetKind().(type) {
	case *runtimev1.TextDecisionQuestion_Choice:
		candidates := kind.Choice.GetCandidates()
		if len(candidates) < 2 || len(candidates) > typeSafeSystemOneMaxChoiceOptions {
			return fmt.Errorf("choice requires 2 to %d candidates", typeSafeSystemOneMaxChoiceOptions)
		}
		body.WriteString(`{"type":"choice","instructions":`)
		if err := writeSystemOneContent(body, question.GetInstructions(), true); err != nil {
			return fmt.Errorf("instructions: %w", err)
		}
		body.WriteString(`,"criteria":{`)
		seen := make(map[string]struct{}, len(candidates))
		for position, candidate := range candidates {
			id := candidate.GetId()
			if !validSystemOneKey(id) {
				return fmt.Errorf("candidate %d has an invalid id", position)
			}
			if _, duplicate := seen[id]; duplicate {
				return fmt.Errorf("candidate id is duplicated")
			}
			seen[id] = struct{}{}
			if position > 0 {
				body.WriteByte(',')
			}
			if err := writeSystemOneString(body, id); err != nil {
				return fmt.Errorf("candidate id: %w", err)
			}
			body.WriteByte(':')
			if err := writeSystemOneContent(body, candidate.GetDescription(), false); err != nil {
				return fmt.Errorf("candidate description: %w", err)
			}
		}
		body.WriteString(`}}`)
		return nil
	case *runtimev1.TextDecisionQuestion_Boolean:
		if kind.Boolean == nil {
			return fmt.Errorf("boolean question is empty")
		}
		body.WriteString(`{"type":"noul","instructions":`)
		if err := writeSystemOneContent(body, question.GetInstructions(), true); err != nil {
			return fmt.Errorf("instructions: %w", err)
		}
		trueCriterion, falseCriterion := kind.Boolean.GetTrueCriterion(), kind.Boolean.GetFalseCriterion()
		hasTrue, hasFalse := systemOneContentPresent(trueCriterion), systemOneContentPresent(falseCriterion)
		if hasTrue || hasFalse {
			body.WriteString(`,"criteria":{`)
			if hasTrue {
				body.WriteString(`"true":`)
				if err := writeSystemOneContent(body, trueCriterion, true); err != nil {
					return fmt.Errorf("true criterion: %w", err)
				}
			}
			if hasFalse {
				if hasTrue {
					body.WriteByte(',')
				}
				body.WriteString(`"false":`)
				if err := writeSystemOneContent(body, falseCriterion, true); err != nil {
					return fmt.Errorf("false criterion: %w", err)
				}
			}
			body.WriteByte('}')
		}
		body.WriteByte('}')
		return nil
	default:
		return fmt.Errorf("question kind is required")
	}
}

func systemOneContentPresent(content *runtimev1.TextDecisionContent) bool {
	return content != nil && content.GetValue() != nil
}

func writeSystemOneContent(body *bytes.Buffer, content *runtimev1.TextDecisionContent, required bool) error {
	if !systemOneContentPresent(content) {
		if required {
			return fmt.Errorf("content is required")
		}
		body.WriteString("null")
		return nil
	}
	switch value := content.GetValue().(type) {
	case *runtimev1.TextDecisionContent_Text:
		if value.Text == "" || !utf8.ValidString(value.Text) {
			return fmt.Errorf("text content is invalid")
		}
		return writeSystemOneString(body, value.Text)
	case *runtimev1.TextDecisionContent_Json:
		raw := []byte(value.Json)
		if !utf8.Valid(raw) || !json.Valid(raw) || !systemOneJSONContainer(raw) {
			return fmt.Errorf("JSON content must be one object or array")
		}
		body.Write(raw)
		return nil
	default:
		return fmt.Errorf("content kind is unsupported")
	}
}

func systemOneJSONContainer(raw []byte) bool {
	trimmed := bytes.TrimLeft(raw, " \t\r\n")
	return len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[')
}

func validSystemOneKey(value string) bool {
	return value != "" && utf8.ValidString(value)
}

func writeSystemOneString(body *bytes.Buffer, value string) error {
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return err
	}
	body.Write(bytes.TrimSuffix(encoded.Bytes(), []byte("\n")))
	return nil
}
