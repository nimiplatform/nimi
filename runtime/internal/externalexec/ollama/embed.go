package ollama

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
)

type ollamaEmbedRequest struct {
	Model string   `json:"model"`
	Input []string `json:"input"`
	// Truncate MUST NOT carry omitempty: Ollama defaults omitted truncate to true,
	// so explicit false is required to reject over-length inputs instead of silently truncating.
	Truncate   bool `json:"truncate"`
	Dimensions *int `json:"dimensions,omitempty"`
}

type ollamaEmbedResponse struct {
	Model           string      `json:"model"`
	Digest          string      `json:"digest"`
	Embeddings      [][]float64 `json:"embeddings"`
	TotalDuration   *int64      `json:"total_duration"`
	PromptEvalCount *int64      `json:"prompt_eval_count"`
	Error           string      `json:"error"`
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// ExecuteEmbed executes synchronous batch embeddings via POST /api/embed with
// explicit truncate semantics (defaulting to truncate=false to prevent silent
// truncation), strictly validates vector count, order, finite floats, and
// uniform positive dimensions, and ensures ModelDigest is populated for
// externalEmbeddingSpaceID computation.
func (a *Adapter) ExecuteEmbed(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.EmbedCapture,
) (externalexec.EmbedOutcome, error) {
	if err := validateEndpointMeta(ep); err != nil {
		return externalexec.EmbedOutcome{}, err
	}
	if cap == nil {
		return externalexec.EmbedOutcome{}, invalidInputError("embed capture is required")
	}
	modelName := strings.TrimSpace(cap.ModelName)
	if modelName == "" || strings.ContainsAny(modelName, "\r\n\t") {
		return externalexec.EmbedOutcome{}, invalidInputError("valid ollama model_name is required")
	}
	if len(cap.Inputs) == 0 {
		return externalexec.EmbedOutcome{}, invalidInputError("at least one embedding input is required")
	}
	if cap.ExpectedDimensions < 0 {
		return externalexec.EmbedOutcome{}, invalidInputError("expected_dimensions must be non-negative")
	}
	if cap.Dimensions != nil && *cap.Dimensions <= 0 {
		return externalexec.EmbedOutcome{}, invalidInputError("dimensions must be positive")
	}

	embedReq := ollamaEmbedRequest{
		Model:    modelName,
		Input:    append([]string(nil), cap.Inputs...),
		Truncate: cap.Truncate,
	}
	if cap.Dimensions != nil {
		d := *cap.Dimensions
		embedReq.Dimensions = &d
	}

	payload, err := json.Marshal(embedReq)
	if err != nil {
		return externalexec.EmbedOutcome{}, invalidInputError("failed to encode ollama embed request")
	}

	reqCtx, cancel := withDefaultTimeout(ctx, a.requestTimeout)
	defer cancel()

	client, err := a.newPinnedClient(reqCtx, ep, a.requestTimeout)
	if err != nil {
		return externalexec.EmbedOutcome{}, err
	}

	statusCode, body, err := a.doRequest(reqCtx, client, ep, http.MethodPost, "/api/embed", payload, "application/json", maxEmbedResponseBytes)
	if err != nil {
		return externalexec.EmbedOutcome{}, err
	}
	if statusCode != http.StatusOK {
		return externalexec.EmbedOutcome{}, mapHTTPError("execute_embed.embed", statusCode, body, ep)
	}

	var parsed ollamaEmbedResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return externalexec.EmbedOutcome{}, invalidOutputError("execute_embed.decode", "ollama embed response is malformed JSON", err)
	}
	if strings.TrimSpace(parsed.Error) != "" {
		return externalexec.EmbedOutcome{}, mapOllamaErrorMessage("execute_embed.error", http.StatusOK, parsed.Error, ep)
	}

	modelResolved := strings.TrimSpace(parsed.Model)
	if modelResolved == "" {
		modelResolved = modelName
	}

	explicitDims := 0
	if cap.Dimensions != nil {
		explicitDims = *cap.Dimensions
	}

	dims, err := validateEmbeddings(parsed.Embeddings, len(cap.Inputs), explicitDims)
	if err != nil {
		return externalexec.EmbedOutcome{}, err
	}

	modelDigest := strings.TrimSpace(parsed.Digest)
	showDims := 0
	if modelDigest == "" {
		// Always observe live model digest from /api/tags (with /api/show fallback)
		// when /api/embed omits "digest": never short-circuit on cached cap.ModelDigest,
		// so same-name/same-dimension model updates immediately rotate space_id (V06).
		observedDigest, observedShowDims, resolveErr := a.resolveModelDigestAndDims(reqCtx, client, ep, modelResolved, modelName)
		if resolveErr != nil {
			return externalexec.EmbedOutcome{}, resolveErr
		}
		modelDigest = strings.TrimSpace(observedDigest)
		showDims = observedShowDims
	}
	if modelDigest == "" {
		return externalexec.EmbedOutcome{}, invalidOutputError("execute_embed.digest", "ollama embedding model digest could not be observed", nil)
	}

	if cap.Dimensions == nil {
		cachedDigest := strings.TrimSpace(cap.ModelDigest)
		if cap.ExpectedDimensions > 0 && (cachedDigest == "" || modelDigest == cachedDigest) {
			if dims != cap.ExpectedDimensions {
				return externalexec.EmbedOutcome{}, invalidOutputError(
					"execute_embed.expected_dims",
					fmt.Sprintf("ollama returned embedding dimension %d, expected %d", dims, cap.ExpectedDimensions),
					nil,
				)
			}
		} else if showDims > 0 {
			if dims != showDims {
				return externalexec.EmbedOutcome{}, invalidOutputError(
					"execute_embed.show_dims_mismatch",
					fmt.Sprintf("ollama returned embedding dimension %d, expected %d from model metadata", dims, showDims),
					nil,
				)
			}
		} else if snap, ok := a.LookupModelSnapshotForDigest(ep.ExecutorID, modelResolved, modelDigest); ok && snap.EmbeddingLength > 0 && dims != int(snap.EmbeddingLength) {
			// Cross-check against any persisted versioned (digest, embedding_length)
			// snapshot matching the live digest without initiating any extra outbound call.
			return externalexec.EmbedOutcome{}, invalidOutputError(
				"execute_embed.snapshot_dims_mismatch",
				fmt.Sprintf("ollama returned embedding dimension %d, expected %d from versioned model snapshot", dims, snap.EmbeddingLength),
				nil,
			)
		}
	}

	usage, err := buildEmbedUsageStats(parsed.PromptEvalCount, parsed.TotalDuration)
	if err != nil {
		return externalexec.EmbedOutcome{}, err
	}

	vectors := make([][]float64, len(parsed.Embeddings))
	for i, vec := range parsed.Embeddings {
		vectors[i] = append([]float64(nil), vec...)
	}

	return externalexec.EmbedOutcome{
		Vectors:       vectors,
		Dimensions:    dims,
		ModelResolved: modelResolved,
		ModelDigest:   modelDigest,
		Usage:         usage,
	}, nil
}

// validateEmbeddings enforces exact batch count, non-empty uniform positive
// dimensions (matching expectedDims when positive), and finite float values.
func validateEmbeddings(vectors [][]float64, expectedCount int, expectedDims int) (int, error) {
	if expectedCount <= 0 {
		return 0, invalidInputError("expected embedding count must be positive")
	}
	if len(vectors) != expectedCount {
		return 0, invalidOutputError(
			"execute_embed.count",
			fmt.Sprintf("ollama returned %d embedding vectors for %d inputs", len(vectors), expectedCount),
			nil,
		)
	}
	dims := len(vectors[0])
	if dims <= 0 {
		return 0, invalidOutputError("execute_embed.empty_vector", "ollama returned an empty embedding vector", nil)
	}
	if expectedDims > 0 && dims != expectedDims {
		return 0, invalidOutputError(
			"execute_embed.expected_dims",
			fmt.Sprintf("ollama returned embedding dimension %d, expected %d", dims, expectedDims),
			nil,
		)
	}
	for i, vec := range vectors {
		if len(vec) != dims {
			return 0, invalidOutputError(
				"execute_embed.dims_mismatch",
				fmt.Sprintf("ollama embedding vector %d has dimension %d, expected uniform %d", i, len(vec), dims),
				nil,
			)
		}
		for j, val := range vec {
			if math.IsNaN(val) || math.IsInf(val, 0) {
				return 0, invalidOutputError(
					"execute_embed.non_finite",
					fmt.Sprintf("ollama embedding vector %d contains non-finite value at index %d", i, j),
					nil,
				)
			}
		}
	}
	return dims, nil
}

func buildEmbedUsageStats(promptEvalCount, totalDurationNs *int64) (*runtimev1.UsageStats, error) {
	if promptEvalCount != nil && *promptEvalCount < 0 {
		return nil, invalidOutputError("embed.usage", "ollama returned negative prompt_eval_count", nil)
	}
	if totalDurationNs != nil && *totalDurationNs < 0 {
		return nil, invalidOutputError("embed.usage", "ollama returned negative total_duration", nil)
	}
	if promptEvalCount == nil {
		return nil, nil
	}
	stats := &runtimev1.UsageStats{
		InputTokens: *promptEvalCount,
	}
	if totalDurationNs != nil && *totalDurationNs > 0 {
		stats.ComputeMs = *totalDurationNs / int64(time.Millisecond)
	}
	return stats, nil
}
