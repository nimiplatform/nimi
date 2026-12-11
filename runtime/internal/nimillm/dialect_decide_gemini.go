package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"unicode"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

type GeminiDecisionsDialect struct{}

func (*GeminiDecisionsDialect) ID() string         { return DialectGeminiDecisions }
func (*GeminiDecisionsDialect) Capability() string { return aicapabilities.TextDecide }
func (*GeminiDecisionsDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{SupportedFields: map[string]bool{"state": true, "questions": true}, SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
		mediacustody.RoleSource: {Role: mediacustody.RoleSource, MediaKinds: []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindAudio, mediacustody.MediaKindVideo, mediacustody.MediaKindDocument}, MaxItems: 64, MaxBytes: 15_000_000, AcceptedMIMEs: []string{"image/png", "image/jpeg", "image/webp", "audio/wav", "audio/mpeg", "audio/flac", "video/mp4", "application/pdf"}},
	}}
}
func (d *GeminiDecisionsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 15_000_000)
}
func (d *GeminiDecisionsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, hdr)
}

var geminiDecisionQuestionKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

type geminiDecisionQuestion struct {
	Type         string `json:"type"`
	Instructions string `json:"instructions"`
	Criteria     any    `json:"criteria,omitempty"`
}

// Google accepts JSON documents as text. Retain the submitted serialization,
// including number spellings, whitespace, and key order.
func geminiDecisionText(content *runtimev1.TextDecisionContent) string {
	if value, ok := content.GetValue().(*runtimev1.TextDecisionContent_Json); ok {
		return value.Json
	}
	return content.GetText()
}

func (d *GeminiDecisionsDialect) ValidateSpec(spec *runtimev1.TextDecideScenarioSpec) error {
	for _, question := range spec.GetQuestions() {
		if !geminiDecisionQuestionKey.MatchString(question.GetId()) {
			return dialectSurfaceError(d.ID(), "questions.id", runtimev1.ReasonCode_AI_INPUT_INVALID, "Gemini question IDs require ASCII letters, digits, underscores or hyphens")
		}
		for _, candidate := range question.GetChoice().GetCandidates() {
			if strings.ContainsFunc(candidate.GetId(), func(r rune) bool { return r != ' ' && unicode.IsSpace(r) }) {
				return dialectSurfaceError(d.ID(), "candidate.id", runtimev1.ReasonCode_AI_INPUT_INVALID, "Gemini option IDs only allow ASCII spaces as whitespace")
			}
		}
	}
	return nil
}

func encodeGeminiDecisions(ctx context.Context, model string, spec *runtimev1.TextDecideScenarioSpec, media mediacustody.ResolvedMedia) ([]byte, error) {
	questions := make(map[string]geminiDecisionQuestion, len(spec.GetQuestions()))
	for _, question := range spec.GetQuestions() {
		criteria := make(map[string]string)
		wire := geminiDecisionQuestion{Instructions: geminiDecisionText(question.GetInstructions())}
		switch kind := question.GetKind().(type) {
		case *runtimev1.TextDecisionQuestion_Choice:
			wire.Type = "choice"
			for _, candidate := range kind.Choice.GetCandidates() {
				criteria[candidate.GetId()] = geminiDecisionText(candidate.GetDescription())
			}
		case *runtimev1.TextDecisionQuestion_Score:
			wire.Type = "score"
			wire.Criteria = kind.Score.Levels
		case *runtimev1.TextDecisionQuestion_Boolean:
			wire.Type = "noul"
			if c := kind.Boolean.GetTrueCriterion(); c != nil {
				criteria["true_description"] = geminiDecisionText(c)
			}
			if c := kind.Boolean.GetFalseCriterion(); c != nil {
				criteria["false_description"] = geminiDecisionText(c)
			}
		default:
			return nil, dialectInputError(DialectGeminiDecisions, "questions", "unknown decision question kind", nil)
		}
		if len(criteria) > 0 {
			wire.Criteria = criteria
		}
		questions[question.GetId()] = wire
	}
	var input any = geminiDecisionText(spec.State)
	if len(spec.GetInputs()) > 0 {
		items := media.ByRole(mediacustody.RoleSource)
		if len(items) != len(spec.Inputs) {
			return nil, dialectInputError(DialectGeminiDecisions, "inputs", "decision media capture incomplete", nil)
		}
		type block struct {
			Type string `json:"type"`
			Text string `json:"text,omitempty"`
			MIME string `json:"mime_type,omitempty"`
			Data []byte `json:"data,omitempty"`
		}
		blocks := make([]block, 0, len(items)+1)
		if spec.State != nil {
			blocks = append(blocks, block{Type: "text", Text: geminiDecisionText(spec.State)})
		}
		for _, item := range items {
			raw, err := media.Bytes(ctx, item)
			if err != nil {
				return nil, err
			}
			blocks = append(blocks, block{Type: string(item.MediaKind), MIME: item.MIMEType, Data: raw})
		}
		input = blocks
	}
	return json.Marshal(struct {
		Model     string                            `json:"model"`
		Input     any                               `json:"input"`
		Questions map[string]geminiDecisionQuestion `json:"questions"`
	}{model, input, questions})
}

func (d *GeminiDecisionsDialect) Decide(ctx context.Context, target DialectTarget, req *DecideRequest) (*DecideResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || req.Spec == nil {
		return nil, dialectInputError(d.ID(), "request", "a typed decision request is required", nil)
	}
	body, err := encodeGeminiDecisions(ctx, wireModelID(target), req.Spec, req.Media)
	if err != nil {
		return nil, err
	}
	endpoint, err := resolveGeminiResourceURL(d.ID(), target, "/decisions")
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, endpoint, "application/json", "application/json", "x-goog-api-key", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Gemini Decisions response", err)
	}
	top, err := strictDialectJSONObject(raw)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "invalid Gemini Decisions JSON", err)
	}
	decision, err := decodeDecisionAnswers(d.ID(), decisionLayout(req.Spec), top["answers"])
	if err != nil {
		return nil, err
	}
	result := &DecideResponse{Decision: decision, RawBody: raw, MIMEType: "application/json", TraceID: dialectTraceID(resp.Header)}
	if rawUsage, ok := top["usage"]; ok {
		usage, err := strictDialectJSONObject(rawUsage)
		input, validInput := parseStrictNonNegInt64(usage["total_input_tokens"])
		if err != nil || !validInput {
			return nil, dialectWireDecodeError(d.ID(), "usage", "invalid Gemini Decisions input usage", err)
		}
		if rawOutput, present := usage["total_output_tokens"]; present {
			if output, valid := parseStrictNonNegInt64(rawOutput); !valid || output != 0 {
				return nil, dialectWireDecodeError(d.ID(), "usage", "invalid Gemini Decisions output usage", nil)
			}
		}
		result.Usage = &runtimev1.UsageStats{InputTokens: input}
	}
	return result, nil
}
