package nimillm

import (
	"context"
	"math"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.document-reranking
func (b *Backend) RerankCohereV2(ctx context.Context, model string, spec *runtimev1.TextRerankScenarioSpec) (*runtimev1.TextRerankOutput, error) {
	base, err := b.cohereV2Base()
	if err != nil {
		return nil, err
	}
	var response struct {
		Results []rerankScore `json:"results"`
	}
	native := b.WithRequestOverridesAndHeadersWithPolicy(base, b.apiKey, b.headers, b.allowLoopbackEndpoint)
	body := map[string]any{"model": model, "query": spec.Query, "documents": spec.Documents}
	if err := native.postJSON(ctx, "/rerank", body, &response); err != nil {
		return nil, err
	}
	return rankedDocuments(response.Results, len(spec.Documents))
}

type rerankScore struct {
	Index *uint32  `json:"index"`
	Score *float64 `json:"relevance_score"`
}

func (b *Backend) rerankDashScope(ctx context.Context, target *RemoteTarget, spec *runtimev1.TextRerankScenarioSpec) (*runtimev1.TextRerankOutput, error) {
	var candidates any = spec.Documents
	count := len(spec.Documents)
	if len(spec.ImageArtifactIds) > 0 {
		refs, _ := ctx.Value(orderedImageReferencesContextKey{}).([]CapturedMediaReference)
		if len(refs) != len(spec.ImageArtifactIds) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		images := make([]map[string]string, len(refs))
		for i, r := range refs {
			if r.ArtifactID != spec.ImageArtifactIds[i] {
				return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
			}
			images[i] = map[string]string{"image": r.DataURL()}
		}
		candidates = images
		count = len(images)
	}
	base := alibabaNativeBaseURL(target.Endpoint)
	if base == "" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN)
	}
	body := map[string]any{"model": target.ProviderModelID, "input": map[string]any{"query": spec.Query, "documents": candidates}, "parameters": map[string]any{"return_documents": false}}
	var response struct {
		Output struct {
			Results []rerankScore `json:"results"`
		} `json:"output"`
	}
	if err := b.postJSONAbsolute(ctx, JoinURL(base, "/api/v1/services/rerank/text-rerank/text-rerank"), body, &response); err != nil {
		return nil, err
	}
	return rankedDocuments(response.Output.Results, count)
}

func rankedDocuments(rows []rerankScore, count int) (*runtimev1.TextRerankOutput, error) {
	invalid := func() error { return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID) }
	if count == 0 || len(rows) != count {
		return nil, invalid()
	}
	seen := make([]bool, count)
	result := &runtimev1.TextRerankOutput{Results: make([]*runtimev1.RankedDocument, 0, count)}
	previous := math.Inf(1)
	for _, row := range rows {
		if row.Index == nil || uint64(*row.Index) >= uint64(count) || seen[*row.Index] || row.Score == nil {
			return nil, invalid()
		}
		score := *row.Score
		if math.IsNaN(score) || math.IsInf(score, 0) || score > previous {
			return nil, invalid()
		}
		previous = score
		seen[*row.Index] = true
		result.Results = append(result.Results, &runtimev1.RankedDocument{Index: *row.Index, RelevanceScore: score})
	}
	return result, nil
}

func (p *CloudProvider) RerankWithTarget(ctx context.Context, spec *runtimev1.TextRerankScenarioSpec, target *RemoteTarget) (*runtimev1.TextRerankOutput, error) {
	if target == nil || !(target.ProviderType == "cohere" && target.ProviderModelID == "rerank-v5.0-pro" && len(spec.GetImageArtifactIds()) == 0 || target.ProviderType == "dashscope" && target.ProviderModelID == "qwen3-vl-rerank") {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	backend, _ := p.resolveBackendForTarget(target.ProviderModelID, target)
	if backend == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if target.ProviderType == "dashscope" {
		return backend.rerankDashScope(ctx, target, spec)
	}
	return backend.RerankCohereV2(ctx, target.ProviderModelID, spec)
}
