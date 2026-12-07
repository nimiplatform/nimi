package nimillm

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var _ EmbedDialect = (*OpenAIEmbeddingsDialect)(nil)

// OpenAIEmbeddingsDialect implements EmbedDialect for the canonical D-02 wire
// dialect "openai.embeddings", serving OpenAI, Azure, SiliconFlow, OpenRouter,
// DashScope compat, Together, Mistral, Fireworks, GLM, and arbitrary
// openai_compatible endpoints via DialectQuirks.
//
// Invariants (D-08, §5.4 #5):
//   - Always emits encoding_format: "float".
//   - Permits UNVERIFIED zero-dimension dispatch (Dimensions == nil) and
//     strictly validates non-empty finite vectors with uniform batch width.
type OpenAIEmbeddingsDialect struct{}

// NewOpenAIEmbeddingsDialect constructs an OpenAIEmbeddingsDialect.
func NewOpenAIEmbeddingsDialect() *OpenAIEmbeddingsDialect {
	return &OpenAIEmbeddingsDialect{}
}

func (d *OpenAIEmbeddingsDialect) ID() string         { return DialectOpenAIEmbeddings }
func (d *OpenAIEmbeddingsDialect) Capability() string { return aicapabilities.TextEmbed }

func resolveOpenAIEmbedPurposeMode(quirks *DialectQuirks) EmbedPurposeMode {
	if quirks != nil && quirks.EmbedPurposeMode != "" {
		return quirks.EmbedPurposeMode
	}
	if quirks != nil && quirks.OpenRouterRequireParameters {
		return EmbedPurposeModeInputType
	}
	return EmbedPurposeModeNeutral
}

func (d *OpenAIEmbeddingsDialect) Surface(quirks *DialectQuirks) WireSurface {
	purposeMode := resolveOpenAIEmbedPurposeMode(quirks)
	fields := map[string]bool{
		"texts":      true,
		"dimensions": true,
		"options":    true,
	}
	if purposeMode != EmbedPurposeModeUnsupported {
		fields["purpose"] = true
	}
	surface := WireSurface{
		SupportedFields:  fields,
		EmbedPurposeMode: purposeMode,
	}
	if quirks != nil && quirks.MaxBatchSize > 0 {
		surface.MaxBatchSize = quirks.MaxBatchSize
	}
	return surface
}

func (d *OpenAIEmbeddingsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 0)
}

func (d *OpenAIEmbeddingsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIEmbeddings, status, body, hdr)
}

func (d *OpenAIEmbeddingsDialect) Embed(
	ctx context.Context,
	target DialectTarget,
	req *EmbedRequest,
	media mediacustody.ResolvedMedia,
) (*EmbedResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || len(req.Texts) == 0 {
		return nil, dialectInputError(d.ID(), "texts", "at least one embedding input text is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Truncate) != "" {
		return nil, dialectSurfaceError(d.ID(), "truncate", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.embeddings does not support truncate")
	}
	if req.Dimensions != nil && *req.Dimensions <= 0 {
		return nil, dialectInputError(d.ID(), "dimensions", "embedding dimensions must be positive", nil)
	}
	purposeMode := surface.EmbedPurposeMode
	if req.Options["send_input_type"] == "true" && purposeMode != EmbedPurposeModeUnsupported {
		purposeMode = EmbedPurposeModeInputType
	}
	if err := ValidateEmbedPurpose(d.ID(), purposeMode, req.Purpose); err != nil {
		return nil, err
	}

	body := map[string]any{
		"model":           wireModelID(target),
		"input":           append([]string(nil), req.Texts...),
		"encoding_format": "float",
	}
	if req.Dimensions != nil {
		body["dimensions"] = *req.Dimensions
	}
	if target.Quirks != nil && target.Quirks.OpenRouterRequireParameters {
		body["provider"] = map[string]any{
			"allow_fallbacks": false,
		}
	}
	if purposeMode == EmbedPurposeModeInputType {
		if purpose := mapCohereInputType(req.Purpose); purpose != "" {
			body["input_type"] = purpose
		}
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/embeddings")
	if err != nil {
		return nil, err
	}

	var out struct {
		Data []struct {
			Index     *int       `json:"index"`
			Embedding []*float64 `json:"embedding"`
		} `json:"data"`
		Usage *struct {
			PromptTokens *int64 `json:"prompt_tokens"`
			TotalTokens  *int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &out)
	if err != nil {
		return nil, err
	}
	if len(out.Data) != len(req.Texts) {
		return nil, dialectWireDecodeError(d.ID(), "data", fmt.Sprintf("embedding response returned %d vectors, want %d", len(out.Data), len(req.Texts)), nil)
	}

	vectors := make([][]float64, len(req.Texts))
	seen := make([]bool, len(req.Texts))
	for i, entry := range out.Data {
		idx := i
		if entry.Index != nil {
			idx = *entry.Index
		}
		if idx < 0 || idx >= len(req.Texts) || seen[idx] {
			return nil, dialectWireDecodeError(d.ID(), "data", "invalid or duplicate embedding index", nil)
		}
		seen[idx] = true
		vec, err := validateEmbeddingFloatPtrVector(d.ID(), entry.Embedding)
		if err != nil {
			return nil, err
		}
		vectors[idx] = vec
	}

	dim, err := validateEmbeddingBatchDimensions(d.ID(), vectors, req.Dimensions)
	if err != nil {
		return nil, err
	}

	var usage *runtimev1.UsageStats
	if out.Usage != nil && (out.Usage.PromptTokens != nil || out.Usage.TotalTokens != nil) {
		inTok := int64(0)
		if out.Usage.PromptTokens != nil {
			if *out.Usage.PromptTokens < 0 {
				return nil, dialectWireDecodeError(d.ID(), "usage", "negative prompt_tokens", nil)
			}
			inTok = *out.Usage.PromptTokens
		} else if out.Usage.TotalTokens != nil {
			if *out.Usage.TotalTokens < 0 {
				return nil, dialectWireDecodeError(d.ID(), "usage", "negative total_tokens", nil)
			}
			inTok = *out.Usage.TotalTokens
		}
		usage = &runtimev1.UsageStats{InputTokens: inTok}
	}

	return &EmbedResponse{
		Vectors:   vectors,
		Dimension: dim,
		Usage:     usage,
		TraceID:   dialectTraceID(hdr),
	}, nil
}

func validateEmbeddingFloatPtrVector(dialectID string, raw []*float64) ([]float64, error) {
	if len(raw) == 0 {
		return nil, dialectWireDecodeError(dialectID, "embedding", "embedding vector is empty", nil)
	}
	vec := make([]float64, len(raw))
	for i, ptr := range raw {
		if ptr == nil || math.IsNaN(*ptr) || math.IsInf(*ptr, 0) {
			return nil, dialectWireDecodeError(dialectID, "embedding", "embedding vector contains null or non-finite value", nil)
		}
		vec[i] = *ptr
	}
	return vec, nil
}

func validateEmbeddingBatchDimensions(dialectID string, vectors [][]float64, requested *int32) (int, error) {
	if len(vectors) == 0 {
		return 0, dialectWireDecodeError(dialectID, "data", "embedding response contained zero vectors", nil)
	}
	dim := len(vectors[0])
	if dim == 0 {
		return 0, dialectWireDecodeError(dialectID, "embedding", "embedding vector dimension is zero", nil)
	}
	if requested != nil && *requested > 0 && dim != int(*requested) {
		return 0, dialectWireDecodeError(dialectID, "dimensions", fmt.Sprintf("embedding output width %d does not match requested dimensions %d", dim, *requested), nil)
	}
	for i := 1; i < len(vectors); i++ {
		if len(vectors[i]) != dim {
			return 0, dialectWireDecodeError(dialectID, "embedding", fmt.Sprintf("inconsistent embedding dimensions in batch: item %d has %d, want %d", i, len(vectors[i]), dim), nil)
		}
	}
	return dim, nil
}

func mapCohereInputType(purpose string) string {
	switch strings.ToLower(strings.TrimSpace(purpose)) {
	case "":
		return ""
	case "query", "retrieval_query", "search_query":
		return "search_query"
	case "document", "retrieval_document", "search_document":
		return "search_document"
	case "classification":
		return "classification"
	case "clustering":
		return "clustering"
	default:
		return strings.ToLower(strings.TrimSpace(purpose))
	}
}
