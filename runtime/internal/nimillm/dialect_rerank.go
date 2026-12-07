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

var (
	_ RerankDialect = (*CohereRerankDialect)(nil)
	_ RerankDialect = (*DashScopeRerankDialect)(nil)
)

const maxRerankImageBytes = 20 << 20

// ---------------------------------------------------------------------------
// 1. CohereRerankDialect ("cohere.rerank")
// ---------------------------------------------------------------------------

// CohereRerankDialect implements RerankDialect for the canonical D-02 wire
// dialect "cohere.rerank", supporting /v2/rerank by default and /v1/rerank
// via DialectQuirks (QuirkFlagCohereRerankV1 or PathOverride) for Cohere,
// SiliconFlow, and compatible endpoints.
type CohereRerankDialect struct{}

// NewCohereRerankDialect constructs a CohereRerankDialect.
func NewCohereRerankDialect() *CohereRerankDialect {
	return &CohereRerankDialect{}
}

func (d *CohereRerankDialect) ID() string         { return DialectCohereRerank }
func (d *CohereRerankDialect) Capability() string { return aicapabilities.TextRerank }

func (d *CohereRerankDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"query":            true,
			"documents":        true,
			"top_n":            true,
			"return_documents": true,
		},
	}
}

func (d *CohereRerankDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 0)
}

func (d *CohereRerankDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectCohereRerank, status, body, hdr)
}

func (d *CohereRerankDialect) Rerank(
	ctx context.Context,
	target DialectTarget,
	req *RerankRequest,
	media mediacustody.ResolvedMedia,
) (*RerankResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.Query) == "" {
		return nil, dialectInputError(d.ID(), "query", "rerank query is required", nil)
	}
	if len(req.Documents) == 0 {
		return nil, dialectInputError(d.ID(), "documents", "at least one rerank document is required", nil)
	}
	if err := validateResolvedMediaAgainstSurface(d.ID(), d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	if req.TopN != nil && *req.TopN <= 0 {
		return nil, dialectInputError(d.ID(), "top_n", "top_n must be positive", nil)
	}

	docs := make([]string, len(req.Documents))
	for i, doc := range req.Documents {
		if doc.MediaOrdinal != nil {
			return nil, dialectSurfaceError(d.ID(), "documents", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "cohere.rerank supports text documents only")
		}
		docs[i] = doc.Text
	}

	body := map[string]any{
		"model":     wireModelID(target),
		"query":     req.Query,
		"documents": docs,
	}
	if req.TopN != nil {
		body["top_n"] = *req.TopN
	}
	if req.ReturnDocuments {
		body["return_documents"] = true
	}

	defaultPath := "/v2/rerank"
	if dialectQuirkFlag(target.Quirks, QuirkFlagCohereRerankV1) {
		defaultPath = "/v1/rerank"
	} else if override := dialectQuirkValue(target.Quirks, QuirkValueRerankPathOverride); override != "" {
		defaultPath = override
	}
	targetURL, err := resolveCohereDialectURL(d.ID(), target, defaultPath)
	if err != nil {
		return nil, err
	}

	var out struct {
		Results []dialectRerankRow `json:"results"`
		Meta    *struct {
			BilledUnits *struct {
				SearchUnits *int64 `json:"search_units"`
			} `json:"billed_units"`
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

	items, err := validateDialectRerankResults(d.ID(), out.Results, req.Documents, req.TopN)
	if err != nil {
		return nil, err
	}

	var usage *runtimev1.UsageStats
	if out.Meta != nil && out.Meta.Tokens != nil && (out.Meta.Tokens.InputTokens != nil || out.Meta.Tokens.OutputTokens != nil) {
		u := &runtimev1.UsageStats{}
		if out.Meta.Tokens.InputTokens != nil && *out.Meta.Tokens.InputTokens >= 0 {
			u.InputTokens = *out.Meta.Tokens.InputTokens
		}
		if out.Meta.Tokens.OutputTokens != nil && *out.Meta.Tokens.OutputTokens >= 0 {
			u.OutputTokens = *out.Meta.Tokens.OutputTokens
		}
		usage = u
	}
	return &RerankResponse{
		Results: items,
		Usage:   usage,
		TraceID: dialectTraceID(hdr),
	}, nil
}

// ---------------------------------------------------------------------------
// 2. DashScopeRerankDialect ("dashscope.rerank")
// ---------------------------------------------------------------------------

// DashScopeRerankDialect implements RerankDialect for the canonical D-02 wire
// dialect "dashscope.rerank", supporting both text candidates and multimodal
// image+text candidates consuming L1 mediacustody RoleReference inputs.
type DashScopeRerankDialect struct{}

// NewDashScopeRerankDialect constructs a DashScopeRerankDialect.
func NewDashScopeRerankDialect() *DashScopeRerankDialect {
	return &DashScopeRerankDialect{}
}

func (d *DashScopeRerankDialect) ID() string         { return DialectDashScopeRerank }
func (d *DashScopeRerankDialect) Capability() string { return aicapabilities.TextRerank }

func (d *DashScopeRerankDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         maxRerankImageBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"query":            true,
			"documents":        true,
			"top_n":            true,
			"return_documents": true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		},
	}
}

func (d *DashScopeRerankDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *DashScopeRerankDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeRerank, status, body, hdr)
}

func (d *DashScopeRerankDialect) Rerank(
	ctx context.Context,
	target DialectTarget,
	req *RerankRequest,
	media mediacustody.ResolvedMedia,
) (*RerankResponse, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil || strings.TrimSpace(req.Query) == "" {
		return nil, dialectInputError(d.ID(), "query", "rerank query is required", nil)
	}
	if len(req.Documents) == 0 {
		return nil, dialectInputError(d.ID(), "documents", "at least one rerank candidate is required", nil)
	}
	if err := validateResolvedMediaAgainstSurface(d.ID(), d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	if req.TopN != nil && *req.TopN <= 0 {
		return nil, dialectInputError(d.ID(), "top_n", "top_n must be positive", nil)
	}

	hasMultimodal := false
	for _, doc := range req.Documents {
		if doc.MediaOrdinal != nil {
			hasMultimodal = true
			break
		}
	}

	var candidates any
	if !hasMultimodal {
		texts := make([]string, len(req.Documents))
		for i, doc := range req.Documents {
			texts[i] = doc.Text
		}
		candidates = texts
	} else {
		mmDocs := make([]map[string]any, len(req.Documents))
		for i, doc := range req.Documents {
			entry := map[string]any{}
			if strings.TrimSpace(doc.Text) != "" {
				entry["text"] = doc.Text
			}
			if doc.MediaOrdinal != nil {
				item, ok := findResolvedMediaInput(media, mediacustody.RoleReference, *doc.MediaOrdinal)
				if !ok {
					return nil, dialectInputError(d.ID(), fmt.Sprintf("documents[%d].media_ordinal", i), fmt.Sprintf("referenced image ordinal %d not found in ResolvedMedia", *doc.MediaOrdinal), nil)
				}
				imgVal, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
				if err != nil {
					return nil, err
				}
				entry["image"] = imgVal
			}
			if len(entry) == 0 {
				return nil, dialectInputError(d.ID(), fmt.Sprintf("documents[%d]", i), "multimodal rerank candidate requires text or image", nil)
			}
			mmDocs[i] = entry
		}
		candidates = mmDocs
	}

	params := map[string]any{
		"return_documents": req.ReturnDocuments,
	}
	if req.TopN != nil {
		params["top_n"] = *req.TopN
	}

	body := map[string]any{
		"model": wireModelID(target),
		"input": map[string]any{
			"query":     req.Query,
			"documents": candidates,
		},
		"parameters": params,
	}

	base := alibabaNativeBaseURL(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "DashScope endpoint is invalid", ErrInvalidDialectTarget)
	}
	path := "/api/v1/services/rerank/text-rerank/text-rerank"
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		path = strings.TrimSpace(target.Quirks.PathOverride)
	}
	targetURL := JoinURL(base, path)

	var out struct {
		Output struct {
			Results []dialectRerankRow `json:"results"`
		} `json:"output"`
		Usage *struct {
			TotalTokens *int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &out)
	if err != nil {
		return nil, err
	}

	items, err := validateDialectRerankResults(d.ID(), out.Output.Results, req.Documents, req.TopN)
	if err != nil {
		return nil, err
	}
	var usage *runtimev1.UsageStats
	if out.Usage != nil && out.Usage.TotalTokens != nil && *out.Usage.TotalTokens >= 0 {
		usage = &runtimev1.UsageStats{InputTokens: *out.Usage.TotalTokens}
	}
	return &RerankResponse{
		Results: items,
		Usage:   usage,
		TraceID: dialectTraceID(hdr),
	}, nil
}

type dialectRerankRow struct {
	Index          *int     `json:"index"`
	RelevanceScore *float64 `json:"relevance_score"`
}

func validateDialectRerankResults(dialectID string, rows []dialectRerankRow, docs []RerankDocument, topN *int32) ([]RerankItem, error) {
	count := len(docs)
	if count == 0 || len(rows) == 0 || len(rows) > count {
		return nil, dialectWireDecodeError(dialectID, "results", fmt.Sprintf("rerank returned %d results for %d documents", len(rows), count), nil)
	}
	if topN != nil && *topN > 0 {
		expected := min(int(*topN), count)
		if len(rows) > expected {
			return nil, dialectWireDecodeError(dialectID, "results", fmt.Sprintf("rerank returned %d results exceeding top_n=%d", len(rows), expected), nil)
		}
	} else if len(rows) != count {
		return nil, dialectWireDecodeError(dialectID, "results", fmt.Sprintf("rerank returned %d results, want %d", len(rows), count), nil)
	}

	seen := make([]bool, count)
	out := make([]RerankItem, 0, len(rows))
	prev := math.Inf(1)
	for _, row := range rows {
		if row.Index == nil || *row.Index < 0 || *row.Index >= count || seen[*row.Index] || row.RelevanceScore == nil {
			return nil, dialectWireDecodeError(dialectID, "results", "rerank item has invalid or duplicate index or missing score", nil)
		}
		score := *row.RelevanceScore
		if math.IsNaN(score) || math.IsInf(score, 0) || score > prev {
			return nil, dialectWireDecodeError(dialectID, "results", "rerank score is non-finite or not sorted descending", nil)
		}
		prev = score
		seen[*row.Index] = true
		out = append(out, RerankItem{
			Index:      *row.Index,
			Score:      score,
			DocumentID: docs[*row.Index].ID,
		})
	}
	return out, nil
}
