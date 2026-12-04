package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

// ExecuteRerank uses the same verified model process lease as other llama tasks.
func (h *ExecutionHost) ExecuteRerank(ctx context.Context, plan *capabilitydriver.RerankInvocationPlan) (*runtimev1.TextRerankOutput, error) {
	if h == nil || h.substrate == nil || h.client == nil || plan == nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("reranking host unavailable"))
	}
	select {
	case <-ctx.Done():
		return nil, executionFailure(localexecution.FailureCanceled, ctx.Err())
	case <-h.lease:
	}
	defer func() { h.lease <- struct{}{}; h.residentModelAssets.notifyIdle(); h.armIdleRelease() }()
	h.residentModelAssets.capture(plan.ModelFiles)
	endpoint, _, err := h.ensureSubstrateInvocation(ctx, llamaInvocationEnsureRequest{
		processKey: plan.ProcessKey, processArgs: plan.ProcessArgs, modelFiles: plan.ModelFiles,
		allowWarmModelContentSkip: true,
		validateDependencies:      func() error { return validateInvocationDependencySources(h.substrate, plan.DependencySources) },
		validateModelContent:      func(ctx context.Context) error { return h.validateInvocationModelContent(ctx, plan.ModelFiles) },
	}, nil)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(endpoint, "/")+"/v1/rerank", bytes.NewReader(plan.RequestBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	authorizeLlamaRequest(req, h.substrate)
	attempt := aitelemetry.Begin(ctx)
	defer attempt.Finish(nil)
	response, err := h.client.Do(req)
	if err != nil {
		return nil, h.embedInferenceFailure(ctx, err)
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return nil, h.embedInferenceFailure(ctx, fmt.Errorf("llama rerank HTTP %d", response.StatusCode))
	}
	output, err := readBGERankings(response.Body, plan.ExpectedCount)
	if err != nil {
		return nil, executionFailure(localexecution.FailureInference, err)
	}
	return output, nil
}

func readBGERankings(body io.Reader, count int) (*runtimev1.TextRerankOutput, error) {
	var wire struct {
		Results []struct {
			Index *int     `json:"index"`
			Score *float64 `json:"relevance_score"`
		} `json:"results"`
	}
	const maxResponseBytes = 1 << 20
	data, err := io.ReadAll(io.LimitReader(body, maxResponseBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxResponseBytes {
		return nil, fmt.Errorf("reranker response exceeds its size limit")
	}
	if err := json.Unmarshal(data, &wire); err != nil {
		return nil, err
	}
	if count < 1 || len(wire.Results) != count {
		return nil, fmt.Errorf("incomplete reranker output")
	}
	seen := make([]bool, count)
	out := &runtimev1.TextRerankOutput{}
	previous := math.Inf(1)
	for _, row := range wire.Results {
		if row.Index == nil || *row.Index < 0 || *row.Index >= count || seen[*row.Index] || row.Score == nil || math.IsNaN(*row.Score) || math.IsInf(*row.Score, 0) || *row.Score > previous {
			return nil, fmt.Errorf("invalid ranked document index or score")
		}
		seen[*row.Index] = true
		previous = *row.Score
		// This BGE classifier returns logits. Its normalized relevance score is sigmoid(logit).
		out.Results = append(out.Results, &runtimev1.RankedDocument{Index: uint32(*row.Index), RelevanceScore: 1 / (1 + math.Exp(-*row.Score))})
	}
	return out, nil
}
