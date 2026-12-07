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
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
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
			"raw_payload": true,
			"options":     true,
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

type typeSafeQuestionExpectation struct {
	id         string
	isChoice   bool
	candidates map[string]struct{}
}

func (d *TypeSafeSystemOneDialect) Decide(
	ctx context.Context,
	target DialectTarget,
	req *DecideRequest,
) (*DecideResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || len(bytes.TrimSpace(req.RawPayload)) == 0 {
		return nil, dialectInputError(d.ID(), "raw_payload", "typesafe.systemone request payload is required", nil)
	}

	wireBody, expectations, err := prepareAndValidateTypeSafeRequest(d.ID(), wireModelID(target), req.RawPayload)
	if err != nil {
		return nil, err
	}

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

	usage, err := validateTypeSafeResponse(d.ID(), rawResp, expectations)
	if err != nil {
		return nil, err
	}

	return &DecideResponse{
		RawBody:  rawResp,
		MIMEType: "application/json",
		Usage:    usage,
		TraceID:  dialectTraceID(resp.Header),
	}, nil
}

func prepareAndValidateTypeSafeRequest(dialectID, modelID string, rawPayload json.RawMessage) ([]byte, []typeSafeQuestionExpectation, error) {
	if !utf8.Valid(rawPayload) {
		return nil, nil, dialectInputError(dialectID, "raw_payload", "payload must be valid UTF-8 JSON", nil)
	}
	top, err := strictDialectJSONObject(rawPayload)
	if err != nil {
		return nil, nil, dialectInputError(dialectID, "raw_payload", "payload must be a strict JSON object", err)
	}
	if _, hasState := top["state"]; !hasState {
		return nil, nil, dialectInputError(dialectID, "state", "decision state is required", nil)
	}
	rawQuestions, hasQuestions := top["questions"]
	if !hasQuestions {
		return nil, nil, dialectInputError(dialectID, "questions", "decision questions are required", nil)
	}
	qMembers, err := strictDialectJSONObject(rawQuestions)
	if err != nil || len(qMembers) == 0 {
		return nil, nil, dialectInputError(dialectID, "questions", "questions must be a non-empty strict JSON object", err)
	}

	expectations := make([]typeSafeQuestionExpectation, 0, len(qMembers))
	for qID, qRaw := range qMembers {
		if qID == "" {
			return nil, nil, dialectInputError(dialectID, "questions", "question id must be non-empty", nil)
		}
		qObj, err := strictDialectJSONObject(qRaw)
		if err != nil {
			return nil, nil, dialectInputError(dialectID, "questions."+qID, "question must be a strict JSON object", err)
		}
		qType, err := strictDialectJSONString(qObj["type"])
		if err != nil {
			return nil, nil, dialectInputError(dialectID, "questions."+qID+".type", "question type must be a JSON string", err)
		}
		switch qType {
		case "choice":
			criteria, err := strictDialectJSONObject(qObj["criteria"])
			if err != nil || len(criteria) < 2 || len(criteria) > typeSafeSystemOneMaxChoiceOptions {
				return nil, nil, dialectInputError(dialectID, "questions."+qID+".criteria", fmt.Sprintf("choice question requires 2..%d criteria", typeSafeSystemOneMaxChoiceOptions), err)
			}
			cands := make(map[string]struct{}, len(criteria))
			for cID := range criteria {
				if cID == "" {
					return nil, nil, dialectInputError(dialectID, "questions."+qID+".criteria", "candidate id must be non-empty", nil)
				}
				cands[cID] = struct{}{}
			}
			expectations = append(expectations, typeSafeQuestionExpectation{
				id:         qID,
				isChoice:   true,
				candidates: cands,
			})
		case "noul":
			expectations = append(expectations, typeSafeQuestionExpectation{
				id:       qID,
				isChoice: false,
			})
		default:
			return nil, nil, dialectInputError(dialectID, "questions."+qID+".type", fmt.Sprintf("unsupported question type %q", qType), nil)
		}
	}

	// Ensure frozen target.ModelID is carried on the wire; never allow caller rawPayload["model"] to override it.
	if rawModel, hasModel := top["model"]; hasModel {
		payloadModel, err := strictDialectJSONString(rawModel)
		if err != nil {
			return nil, nil, dialectInputError(dialectID, "model", "raw_payload model must be a JSON string", err)
		}
		if strings.TrimSpace(payloadModel) != modelID {
			return nil, nil, dialectInputError(dialectID, "model", fmt.Sprintf("raw_payload model %q does not match frozen target model %q", payloadModel, modelID), nil)
		}
		return append([]byte(nil), rawPayload...), expectations, nil
	}
	modelJSON, err := json.Marshal(modelID)
	if err != nil {
		return nil, nil, dialectInputError(dialectID, "model", "marshal model id", err)
	}
	top["model"] = json.RawMessage(modelJSON)
	out, err := json.Marshal(top)
	if err != nil {
		return nil, nil, dialectInputError(dialectID, "raw_payload", "marshal request payload", err)
	}
	return out, expectations, nil
}

func validateTypeSafeResponse(dialectID string, rawResp []byte, expectations []typeSafeQuestionExpectation) (*runtimev1.UsageStats, error) {
	top, err := strictDialectJSONObject(rawResp)
	if err != nil {
		return nil, dialectWireDecodeError(dialectID, "response", "decision response is not a strict JSON object", err)
	}
	answers, err := strictDialectJSONObject(top["answers"])
	if err != nil {
		return nil, dialectWireDecodeError(dialectID, "answers", "decision response answers must be a strict JSON object", err)
	}
	if len(answers) != len(expectations) {
		return nil, dialectWireDecodeError(dialectID, "answers", fmt.Sprintf("decision response answered %d questions, want %d", len(answers), len(expectations)), nil)
	}

	for _, exp := range expectations {
		rawAns, ok := answers[exp.id]
		if !ok {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id, "decision response omitted submitted question", nil)
		}
		ansObj, err := strictDialectJSONObject(rawAns)
		if err != nil {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id, "decision answer must be a strict JSON object", err)
		}
		ansType, err := strictDialectJSONString(ansObj["type"])
		if err != nil {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".type", "decision answer type must be a JSON string", err)
		}
		if !exp.isChoice {
			if ansType != "noul" {
				return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".type", fmt.Sprintf("boolean question received %q answer", ansType), nil)
			}
			if _, err := strictDialectJSONProbability(ansObj["noul"]); err != nil {
				return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".noul", "boolean probability outside [0,1] or malformed", err)
			}
			continue
		}
		if ansType != "choice" {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".type", fmt.Sprintf("choice question received %q answer", ansType), nil)
		}
		selected, err := strictDialectJSONString(ansObj["choice"])
		if err != nil {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".choice", "choice selection must be a JSON string", err)
		}
		if _, ok := exp.candidates[selected]; !ok {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".choice", "choice answer selected an unknown candidate", nil)
		}
		probs, err := strictDialectJSONObject(ansObj["probabilities"])
		if err != nil {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".probabilities", "choice probabilities must be a strict JSON object", err)
		}
		if len(probs) != len(exp.candidates) {
			return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".probabilities", fmt.Sprintf("choice probabilities covered %d candidates, want %d", len(probs), len(exp.candidates)), nil)
		}
		for candID := range exp.candidates {
			rawProb, ok := probs[candID]
			if !ok {
				return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".probabilities", "choice answer omitted submitted candidate", nil)
			}
			if _, err := strictDialectJSONProbability(rawProb); err != nil {
				return nil, dialectWireDecodeError(dialectID, "answers."+exp.id+".probabilities", "choice candidate probability outside [0,1] or malformed", err)
			}
		}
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
	return usage, nil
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
