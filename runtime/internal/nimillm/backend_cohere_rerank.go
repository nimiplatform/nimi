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
		Results []struct {
			Index *uint32  `json:"index"`
			Score *float64 `json:"relevance_score"`
		} `json:"results"`
	}
	native := b.WithRequestOverridesAndHeadersWithPolicy(base, b.apiKey, b.headers, b.allowLoopbackEndpoint)
	body := map[string]any{"model": model, "query": spec.Query, "documents": spec.Documents}
	if err := native.postJSON(ctx, "/rerank", body, &response); err != nil {
		return nil, err
	}
	count := len(spec.Documents)
	invalid := func() error { return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID) }
	if count == 0 || len(response.Results) != count {
		return nil, invalid()
	}
	seen := make([]bool, count)
	result := &runtimev1.TextRerankOutput{Results: make([]*runtimev1.RankedDocument, 0, count)}
	previous := math.Inf(1)
	for _, row := range response.Results {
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
	if target == nil || target.ProviderType != "cohere" {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	backend, _ := p.resolveBackendForTarget(target.ProviderModelID, target)
	if backend == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	return backend.RerankCohereV2(ctx, target.ProviderModelID, spec)
}
