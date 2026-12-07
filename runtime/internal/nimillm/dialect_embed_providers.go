package nimillm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ EmbedDialect = (*GeminiEmbedDialect)(nil)
	_ EmbedDialect = (*CohereEmbedV2Dialect)(nil)
	_ EmbedDialect = (*VolcengineMultimodalEmbedDialect)(nil)
	_ EmbedDialect = (*QianfanEmbedV2Dialect)(nil)
)

const maxEmbedImageBytes = 20 << 20

// ---------------------------------------------------------------------------
// 1. GeminiEmbedDialect ("gemini.embed")
// ---------------------------------------------------------------------------

// GeminiEmbedDialect implements EmbedDialect for the canonical D-02 wire
// dialect "gemini.embed", supporting both :embedContent and :batchEmbedContents
// (via DialectQuirks.UseBatchEndpoint), optional taskType (disabled via
// DialectQuirks.DisableTaskType), outputDimensionality, and L1 REFERENCE images.
type GeminiEmbedDialect struct{}

// NewGeminiEmbedDialect constructs a GeminiEmbedDialect.
func NewGeminiEmbedDialect() *GeminiEmbedDialect {
	return &GeminiEmbedDialect{}
}

func (d *GeminiEmbedDialect) ID() string         { return DialectGeminiEmbed }
func (d *GeminiEmbedDialect) Capability() string { return aicapabilities.TextEmbed }

func (d *GeminiEmbedDialect) Surface(quirks *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	purposeMode := EmbedPurposeModeTaskType
	if quirks != nil && quirks.EmbedPurposeMode != "" {
		purposeMode = quirks.EmbedPurposeMode
	} else if quirks != nil && quirks.DisableTaskType {
		purposeMode = EmbedPurposeModeNeutral
	}
	fields := map[string]bool{
		"texts":      true,
		"dimensions": true,
	}
	if purposeMode != EmbedPurposeModeUnsupported {
		fields["purpose"] = true
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         maxEmbedImageBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields:  fields,
		EmbedPurposeMode: purposeMode,
	}
}

func (d *GeminiEmbedDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiEmbedDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiEmbed, status, body, hdr)
}

func (d *GeminiEmbedDialect) Embed(
	ctx context.Context,
	target DialectTarget,
	req *EmbedRequest,
	media mediacustody.ResolvedMedia,
) (*EmbedResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "embed request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if err := ValidateEmbedPurpose(d.ID(), surface.EmbedPurposeMode, req.Purpose); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Truncate) != "" {
		return nil, dialectSurfaceError(d.ID(), "truncate", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.embed does not support truncate")
	}
	if req.Dimensions != nil && (*req.Dimensions <= 0 || *req.Dimensions < 128) {
		return nil, dialectInputError(d.ID(), "dimensions", "Gemini embedding outputDimensionality must be at least 128", nil)
	}

	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(req.Texts) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "texts", "at least one text or reference image is required", nil)
	}

	base, err := resolveGeminiEmbedBase(d.ID(), target)
	if err != nil {
		return nil, err
	}
	model := wireModelID(target)
	modelEsc := url.PathEscape(model)
	taskType := ""
	if surface.EmbedPurposeMode == EmbedPurposeModeTaskType {
		taskType = mapGeminiEmbedTaskType(req.Purpose)
	}

	// Build one embedContent request per logical item (text or image).
	type itemReq struct {
		parts []map[string]any
	}
	items := make([]itemReq, 0, max(len(req.Texts), len(refs)))
	if len(refs) > 0 && len(req.Texts) == 0 {
		for _, ref := range refs {
			raw, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, ref)
			if err != nil {
				return nil, err
			}
			items = append(items, itemReq{
				parts: []map[string]any{{
					"inlineData": map[string]any{
						"mimeType": FirstNonEmpty(mimeType, "image/png"),
						"data":     base64.StdEncoding.EncodeToString(raw),
					},
				}},
			})
		}
	} else {
		if len(refs) > len(req.Texts) {
			return nil, dialectInputError(d.ID(), "inputs", fmt.Sprintf("received %d reference images for %d texts; trailing reference images cannot be paired", len(refs), len(req.Texts)), nil)
		}
		for idx, text := range req.Texts {
			parts := []map[string]any{{"text": text}}
			if idx < len(refs) {
				raw, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, refs[idx])
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{
					"inlineData": map[string]any{
						"mimeType": FirstNonEmpty(mimeType, "image/png"),
						"data":     base64.StdEncoding.EncodeToString(raw),
					},
				})
			}
			items = append(items, itemReq{parts: parts})
		}
	}

	buildSingleReq := func(parts []map[string]any, includeModel bool) map[string]any {
		body := map[string]any{
			"content": map[string]any{"parts": parts},
		}
		if includeModel {
			body["model"] = "models/" + model
		}
		if taskType != "" {
			body["taskType"] = taskType
		}
		if req.Dimensions != nil {
			body["outputDimensionality"] = *req.Dimensions
		}
		return body
	}

	if target.Quirks != nil && target.Quirks.UseBatchEndpoint {
		batchReqs := make([]map[string]any, 0, len(items))
		for _, it := range items {
			batchReqs = append(batchReqs, buildSingleReq(it.parts, true))
		}
		batchURL := JoinURL(base, fmt.Sprintf("/models/%s:batchEmbedContents", modelEsc))
		var out struct {
			Embeddings []struct {
				Values []*float64 `json:"values"`
			} `json:"embeddings"`
		}
		hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, batchURL, "x-goog-api-key", map[string]any{"requests": batchReqs}, &out)
		if err != nil {
			return nil, err
		}
		if len(out.Embeddings) != len(items) {
			return nil, dialectWireDecodeError(d.ID(), "embeddings", fmt.Sprintf("Gemini batchEmbedContents returned %d vectors, want %d", len(out.Embeddings), len(items)), nil)
		}
		vectors := make([][]float64, len(out.Embeddings))
		for i, emb := range out.Embeddings {
			vec, err := validateEmbeddingFloatPtrVector(d.ID(), emb.Values)
			if err != nil {
				return nil, err
			}
			vectors[i] = vec
		}
		dim, err := validateEmbeddingBatchDimensions(d.ID(), vectors, req.Dimensions)
		if err != nil {
			return nil, err
		}
		return &EmbedResponse{Vectors: vectors, Dimension: dim, TraceID: dialectTraceID(hdr)}, nil
	}

	singleURL := JoinURL(base, fmt.Sprintf("/models/%s:embedContent", modelEsc))
	vectors := make([][]float64, 0, len(items))
	var totalPrompt int64
	completeUsage := len(items) > 0
	var traceID string
	for _, it := range items {
		var out struct {
			Embedding *struct {
				Values []*float64 `json:"values"`
			} `json:"embedding"`
			UsageMetadata *struct {
				PromptTokenCount *int64 `json:"promptTokenCount"`
			} `json:"usageMetadata"`
		}
		hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, singleURL, "x-goog-api-key", buildSingleReq(it.parts, false), &out)
		if err != nil {
			return nil, err
		}
		if traceID == "" {
			traceID = dialectTraceID(hdr)
		}
		if out.Embedding == nil {
			return nil, dialectWireDecodeError(d.ID(), "embedding", "Gemini embedContent missing embedding field", nil)
		}
		vec, err := validateEmbeddingFloatPtrVector(d.ID(), out.Embedding.Values)
		if err != nil {
			return nil, err
		}
		vectors = append(vectors, vec)
		if out.UsageMetadata == nil || out.UsageMetadata.PromptTokenCount == nil {
			completeUsage = false
		} else if *out.UsageMetadata.PromptTokenCount < 0 {
			return nil, dialectWireDecodeError(d.ID(), "usageMetadata", "negative promptTokenCount", nil)
		} else {
			totalPrompt += *out.UsageMetadata.PromptTokenCount
		}
	}

	dim, err := validateEmbeddingBatchDimensions(d.ID(), vectors, req.Dimensions)
	if err != nil {
		return nil, err
	}
	var usage *runtimev1.UsageStats
	if completeUsage {
		usage = &runtimev1.UsageStats{InputTokens: totalPrompt}
	}
	return &EmbedResponse{
		Vectors:   vectors,
		Dimension: dim,
		Usage:     usage,
		TraceID:   traceID,
	}, nil
}

func resolveGeminiEmbedBase(dialectID string, target DialectTarget) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	base = resolveGeminiNativeBaseURL(base)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Gemini endpoint is required", ErrInvalidDialectTarget)
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Host == "" {
		return "", dialectConfigError(dialectID, "endpoint", "invalid Gemini endpoint URL", err)
	}
	if strings.TrimRight(parsed.Path, "/") == "" {
		parsed.Path = "/v1beta"
		parsed.RawPath = ""
		base = parsed.String()
	}
	return base, nil
}

func mapGeminiEmbedTaskType(purpose string) string {
	switch strings.ToLower(strings.TrimSpace(purpose)) {
	case "":
		return ""
	case "query", "retrieval_query", "search_query":
		return "RETRIEVAL_QUERY"
	case "document", "retrieval_document", "search_document":
		return "RETRIEVAL_DOCUMENT"
	case "semantic_similarity":
		return "SEMANTIC_SIMILARITY"
	case "classification":
		return "CLASSIFICATION"
	case "clustering":
		return "CLUSTERING"
	default:
		return strings.ToUpper(strings.TrimSpace(purpose))
	}
}

// ---------------------------------------------------------------------------
// 2. CohereEmbedV2Dialect ("cohere.embed_v2")
// ---------------------------------------------------------------------------

// CohereEmbedV2Dialect implements EmbedDialect for the canonical D-02 wire
// dialect "cohere.embed_v2" (POST /v2/embed with truncate: "NONE", float
// embeddings, input_type, output_dimension, and L1 REFERENCE images).
type CohereEmbedV2Dialect struct{}

// NewCohereEmbedV2Dialect constructs a CohereEmbedV2Dialect.
func NewCohereEmbedV2Dialect() *CohereEmbedV2Dialect {
	return &CohereEmbedV2Dialect{}
}

func (d *CohereEmbedV2Dialect) ID() string         { return DialectCohereEmbedV2 }
func (d *CohereEmbedV2Dialect) Capability() string { return aicapabilities.TextEmbed }

func (d *CohereEmbedV2Dialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         maxEmbedImageBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"texts":      true,
			"dimensions": true,
			"purpose":    true,
			"truncate":   true,
		},
		EmbedPurposeMode: EmbedPurposeModeInputType,
	}
}

func (d *CohereEmbedV2Dialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *CohereEmbedV2Dialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectCohereEmbedV2, status, body, hdr)
}

func (d *CohereEmbedV2Dialect) Embed(
	ctx context.Context,
	target DialectTarget,
	req *EmbedRequest,
	media mediacustody.ResolvedMedia,
) (*EmbedResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "embed request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if err := ValidateEmbedPurpose(d.ID(), surface.EmbedPurposeMode, req.Purpose); err != nil {
		return nil, err
	}
	if req.Dimensions != nil && *req.Dimensions <= 0 {
		return nil, dialectInputError(d.ID(), "dimensions", "embedding dimensions must be positive", nil)
	}

	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(req.Texts) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "texts", "at least one text or image input is required", nil)
	}

	inputs := make([]map[string]any, 0, len(req.Texts)+len(refs))
	if len(refs) > 0 && len(req.Texts) == 0 {
		for _, ref := range refs {
			dataURI, err := encodeDialectMediaDataURI(ctx, d.ID(), media, ref, "image/png")
			if err != nil {
				return nil, err
			}
			inputs = append(inputs, map[string]any{
				"content": []map[string]any{
					{"type": "image_url", "image_url": map[string]string{"url": dataURI}},
				},
			})
		}
	} else {
		if len(refs) > len(req.Texts) {
			return nil, dialectInputError(d.ID(), "inputs", fmt.Sprintf("received %d reference images for %d texts; trailing reference images cannot be paired", len(refs), len(req.Texts)), nil)
		}
		for idx, text := range req.Texts {
			parts := []map[string]any{{"type": "text", "text": text}}
			if idx < len(refs) {
				dataURI, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[idx], "image/png")
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{
					"type":      "image_url",
					"image_url": map[string]string{"url": dataURI},
				})
			}
			inputs = append(inputs, map[string]any{"content": parts})
		}
	}

	inputType := FirstNonEmpty(mapCohereInputType(req.Purpose), "search_document")
	truncate := FirstNonEmpty(strings.ToUpper(strings.TrimSpace(req.Truncate)), "NONE")
	switch truncate {
	case "NONE", "START", "END":
	default:
		return nil, dialectSurfaceError(d.ID(), "truncate", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("cohere.embed_v2 does not support truncate %q", req.Truncate))
	}
	body := map[string]any{
		"model":           wireModelID(target),
		"inputs":          inputs,
		"input_type":      inputType,
		"embedding_types": []string{"float"},
		"truncate":        truncate,
	}
	if req.Dimensions != nil {
		body["output_dimension"] = *req.Dimensions
	}

	targetURL, err := resolveCohereDialectURL(d.ID(), target, "/v2/embed")
	if err != nil {
		return nil, err
	}

	var out struct {
		Embeddings struct {
			Float [][]*float64 `json:"float"`
		} `json:"embeddings"`
		Meta *struct {
			Tokens *struct {
				InputTokens  *int64 `json:"input_tokens"`
				OutputTokens *int64 `json:"output_tokens"`
			} `json:"tokens"`
		} `json:"meta"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &out)
	if err != nil {
		return nil, err
	}
	if len(out.Embeddings.Float) != len(inputs) {
		return nil, dialectWireDecodeError(d.ID(), "embeddings", fmt.Sprintf("Cohere embed_v2 returned %d vectors, want %d", len(out.Embeddings.Float), len(inputs)), nil)
	}

	vectors := make([][]float64, len(out.Embeddings.Float))
	for i, rawVec := range out.Embeddings.Float {
		vec, err := validateEmbeddingFloatPtrVector(d.ID(), rawVec)
		if err != nil {
			return nil, err
		}
		vectors[i] = vec
	}
	dim, err := validateEmbeddingBatchDimensions(d.ID(), vectors, req.Dimensions)
	if err != nil {
		return nil, err
	}

	var usage *runtimev1.UsageStats
	if out.Meta != nil && out.Meta.Tokens != nil && (out.Meta.Tokens.InputTokens != nil || out.Meta.Tokens.OutputTokens != nil) {
		u := &runtimev1.UsageStats{}
		if out.Meta.Tokens.InputTokens != nil {
			if *out.Meta.Tokens.InputTokens < 0 {
				return nil, dialectWireDecodeError(d.ID(), "meta.tokens", "negative input_tokens", nil)
			}
			u.InputTokens = *out.Meta.Tokens.InputTokens
		}
		if out.Meta.Tokens.OutputTokens != nil {
			if *out.Meta.Tokens.OutputTokens < 0 {
				return nil, dialectWireDecodeError(d.ID(), "meta.tokens", "negative output_tokens", nil)
			}
			u.OutputTokens = *out.Meta.Tokens.OutputTokens
		}
		usage = u
	}

	return &EmbedResponse{
		Vectors:   vectors,
		Dimension: dim,
		Usage:     usage,
		TraceID:   dialectTraceID(hdr),
	}, nil
}

func resolveCohereDialectURL(dialectID string, target DialectTarget, defaultPath string) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Cohere endpoint is required", ErrInvalidDialectTarget)
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return JoinURL(base, strings.TrimSpace(target.Quirks.PathOverride)), nil
	}
	trimmed := strings.TrimRight(base, "/")
	lower := strings.ToLower(trimmed)
	// Normalize OpenAI-compatible suffix (/compatibility/v1 or /compatibility) back to Cohere root.
	for _, suffix := range []string{"/compatibility/v1", "/compatibility", "/v1", "/v2"} {
		if strings.HasSuffix(lower, suffix) {
			trimmed = trimmed[:len(trimmed)-len(suffix)]
			break
		}
	}
	return JoinURL(trimmed, defaultPath), nil
}

// ---------------------------------------------------------------------------
// 3. VolcengineMultimodalEmbedDialect ("volcengine.multimodal_embed")
// ---------------------------------------------------------------------------

// VolcengineMultimodalEmbedDialect implements EmbedDialect for the canonical
// D-02 wire dialect "volcengine.multimodal_embed" (POST /embeddings/multimodal),
// consuming L1 REFERENCE images (both managed artifacts and D-05 https_url)
// alongside text inputs.
type VolcengineMultimodalEmbedDialect struct{}

// NewVolcengineMultimodalEmbedDialect constructs a VolcengineMultimodalEmbedDialect.
func NewVolcengineMultimodalEmbedDialect() *VolcengineMultimodalEmbedDialect {
	return &VolcengineMultimodalEmbedDialect{}
}

func (d *VolcengineMultimodalEmbedDialect) ID() string         { return DialectVolcengineMultimodalEmbed }
func (d *VolcengineMultimodalEmbedDialect) Capability() string { return aicapabilities.TextEmbed }

func (d *VolcengineMultimodalEmbedDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         maxEmbedImageBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"texts":      true,
			"dimensions": true,
			"options":    true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		},
		EmbedPurposeMode: EmbedPurposeModeUnsupported,
	}
}

func (d *VolcengineMultimodalEmbedDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *VolcengineMultimodalEmbedDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectVolcengineMultimodalEmbed, status, body, hdr)
}

func (d *VolcengineMultimodalEmbedDialect) Embed(
	ctx context.Context,
	target DialectTarget,
	req *EmbedRequest,
	media mediacustody.ResolvedMedia,
) (*EmbedResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "embed request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if err := ValidateEmbedPurpose(d.ID(), surface.EmbedPurposeMode, req.Purpose); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Truncate) != "" {
		return nil, dialectSurfaceError(d.ID(), "truncate", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "volcengine.multimodal_embed does not support truncate")
	}
	if req.Dimensions != nil && *req.Dimensions <= 0 {
		return nil, dialectInputError(d.ID(), "dimensions", "embedding dimensions must be positive", nil)
	}

	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(req.Texts) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "texts", "at least one text or L1 reference image is required", nil)
	}

	// Volcengine Ark /embeddings/multimodal aggregates input[] parts into one vector per request.
	type arkRequestItems struct {
		parts []map[string]any
	}
	var batches []arkRequestItems
	if len(req.Texts) <= 1 {
		parts := make([]map[string]any, 0, len(req.Texts)+len(refs))
		for _, text := range req.Texts {
			if strings.TrimSpace(text) != "" {
				parts = append(parts, map[string]any{"type": "text", "text": text})
			}
		}
		for _, ref := range refs {
			imgURL, err := encodeDialectMediaDataURI(ctx, d.ID(), media, ref, "image/png")
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{
				"type":      "image_url",
				"image_url": map[string]string{"url": imgURL},
			})
		}
		batches = append(batches, arkRequestItems{parts: parts})
	} else {
		if len(refs) > len(req.Texts) {
			return nil, dialectInputError(d.ID(), "inputs", fmt.Sprintf("received %d reference images for %d texts; trailing reference images cannot be paired", len(refs), len(req.Texts)), nil)
		}
		for idx, text := range req.Texts {
			parts := []map[string]any{{"type": "text", "text": text}}
			if idx < len(refs) {
				imgURL, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[idx], "image/png")
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{
					"type":      "image_url",
					"image_url": map[string]string{"url": imgURL},
				})
			}
			batches = append(batches, arkRequestItems{parts: parts})
		}
	}

	targetURL, err := resolveVolcengineEmbedURL(d.ID(), target)
	if err != nil {
		return nil, err
	}

	vectors := make([][]float64, 0, len(batches))
	var totalPrompt int64
	completeUsage := len(batches) > 0
	var traceID string
	expectedModel := wireModelID(target)

	for _, batch := range batches {
		body := map[string]any{
			"model":           expectedModel,
			"input":           batch.parts,
			"encoding_format": "float",
		}
		if req.Dimensions != nil {
			body["dimensions"] = *req.Dimensions
		}
		if instr := strings.TrimSpace(req.Options["instructions"]); instr != "" {
			body["instructions"] = instr
		}

		var out struct {
			Model string `json:"model"`
			Data  *struct {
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
		if traceID == "" {
			traceID = dialectTraceID(hdr)
		}
		if strings.TrimSpace(out.Model) != "" && strings.TrimSpace(out.Model) != expectedModel {
			return nil, dialectWireDecodeError(d.ID(), "model", fmt.Sprintf("volcengine.multimodal_embed returned model %q, want %q", out.Model, expectedModel), nil)
		}
		if out.Data == nil {
			return nil, dialectWireDecodeError(d.ID(), "data", "volcengine.multimodal_embed response missing data", nil)
		}
		vec, err := validateEmbeddingFloatPtrVector(d.ID(), out.Data.Embedding)
		if err != nil {
			return nil, err
		}
		vectors = append(vectors, vec)
		if out.Usage == nil || out.Usage.PromptTokens == nil {
			completeUsage = false
		} else {
			if *out.Usage.PromptTokens < 0 || (out.Usage.TotalTokens != nil && (*out.Usage.TotalTokens < 0 || *out.Usage.TotalTokens < *out.Usage.PromptTokens)) {
				return nil, dialectWireDecodeError(d.ID(), "usage", "invalid volcengine.multimodal_embed usage counters", nil)
			}
			totalPrompt += *out.Usage.PromptTokens
		}
	}

	dim, err := validateEmbeddingBatchDimensions(d.ID(), vectors, req.Dimensions)
	if err != nil {
		return nil, err
	}
	var usage *runtimev1.UsageStats
	if completeUsage {
		usage = &runtimev1.UsageStats{InputTokens: totalPrompt}
	}
	return &EmbedResponse{
		Vectors:   vectors,
		Dimension: dim,
		Usage:     usage,
		TraceID:   traceID,
	}, nil
}

func resolveVolcengineEmbedURL(dialectID string, target DialectTarget) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Volcengine endpoint is required", ErrInvalidDialectTarget)
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return JoinURL(base, strings.TrimSpace(target.Quirks.PathOverride)), nil
	}
	parsed, err := url.Parse(base)
	if err == nil && hasOpenAIVersionedPathSuffix(strings.ToLower(strings.TrimRight(parsed.Path, "/"))) {
		return JoinURL(base, "/embeddings/multimodal"), nil
	}
	return JoinURL(base, "/api/v3/embeddings/multimodal"), nil
}

// ---------------------------------------------------------------------------
// 4. QianfanEmbedV2Dialect ("qianfan.embed_v2")
// ---------------------------------------------------------------------------

// QianfanEmbedV2Dialect implements EmbedDialect for the canonical D-02 wire
// dialect "qianfan.embed_v2" (POST /v2/embeddings) with zero static dimension
// locks so arbitrary Day-0 models work immediately.
type QianfanEmbedV2Dialect struct{}

// NewQianfanEmbedV2Dialect constructs a QianfanEmbedV2Dialect.
func NewQianfanEmbedV2Dialect() *QianfanEmbedV2Dialect {
	return &QianfanEmbedV2Dialect{}
}

func (d *QianfanEmbedV2Dialect) ID() string         { return DialectQianfanEmbedV2 }
func (d *QianfanEmbedV2Dialect) Capability() string { return aicapabilities.TextEmbed }

func (d *QianfanEmbedV2Dialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"texts": true,
		},
		EmbedPurposeMode: EmbedPurposeModeUnsupported,
	}
}

func (d *QianfanEmbedV2Dialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 0)
}

func (d *QianfanEmbedV2Dialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectQianfanEmbedV2, status, body, hdr)
}

func (d *QianfanEmbedV2Dialect) Embed(
	ctx context.Context,
	target DialectTarget,
	req *EmbedRequest,
	media mediacustody.ResolvedMedia,
) (*EmbedResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || len(req.Texts) == 0 {
		return nil, dialectInputError(d.ID(), "texts", "at least one text input is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if err := ValidateEmbedPurpose(d.ID(), surface.EmbedPurposeMode, req.Purpose); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Truncate) != "" {
		return nil, dialectSurfaceError(d.ID(), "truncate", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "qianfan.embed_v2 does not support truncate")
	}
	if req.Dimensions != nil {
		return nil, dialectSurfaceError(d.ID(), "dimensions", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "qianfan.embed_v2 does not support custom output dimensions")
	}
	for _, text := range req.Texts {
		if utf8.RuneCountInString(text) > 1000 {
			return nil, dialectInputError(d.ID(), "texts", "qianfan.embed_v2 input exceeds 1000 characters", nil)
		}
	}

	expectedModel := wireModelID(target)
	body := map[string]any{
		"model": expectedModel,
		"input": append([]string(nil), req.Texts...),
	}

	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	path := resolveNativeV2Path(base, "/embeddings")
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		path = strings.TrimSpace(target.Quirks.PathOverride)
	}
	targetURL := JoinURL(base, path)

	var out struct {
		Model string          `json:"model"`
		Error json.RawMessage `json:"error"`
		Code  json.RawMessage `json:"code"`
		Data  []struct {
			Index     *int       `json:"index"`
			Embedding []*float64 `json:"embedding"`
		} `json:"data"`
		Usage *struct {
			PromptTokens *int64 `json:"prompt_tokens"`
			TotalTokens  *int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &out)
	if err != nil {
		return nil, err
	}
	if (len(out.Error) > 0 && string(out.Error) != "null") || (len(out.Code) > 0 && string(out.Code) != "null") {
		return nil, d.NormalizeError(http.StatusBadGateway, rawResp, hdr)
	}
	if strings.TrimSpace(out.Model) != "" && strings.TrimSpace(out.Model) != expectedModel {
		return nil, dialectWireDecodeError(d.ID(), "model", fmt.Sprintf("qianfan.embed_v2 returned model %q, want %q", out.Model, expectedModel), nil)
	}
	if len(out.Data) != len(req.Texts) {
		return nil, dialectWireDecodeError(d.ID(), "data", fmt.Sprintf("qianfan.embed_v2 returned %d vectors, want %d", len(out.Data), len(req.Texts)), nil)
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
	if out.Usage != nil {
		if (out.Usage.PromptTokens != nil && *out.Usage.PromptTokens < 0) ||
			(out.Usage.TotalTokens != nil && *out.Usage.TotalTokens < 0) ||
			(out.Usage.PromptTokens != nil && out.Usage.TotalTokens != nil && *out.Usage.PromptTokens != *out.Usage.TotalTokens) {
			return nil, dialectWireDecodeError(d.ID(), "usage", "invalid qianfan.embed_v2 usage counters", nil)
		}
		if out.Usage.PromptTokens != nil {
			usage = &runtimev1.UsageStats{InputTokens: *out.Usage.PromptTokens}
		}
	}
	return &EmbedResponse{
		Vectors:   vectors,
		Dimension: dim,
		Usage:     usage,
		TraceID:   dialectTraceID(hdr),
	}, nil
}
