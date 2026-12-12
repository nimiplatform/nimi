// Package ollama implements Nimi's native Ollama ExternalExecutor dialect for
// endpoint health inspection, live model discovery (/api/tags + /api/show with
// strict capability intersection), synchronous and NDJSON streaming text
// generation (/api/chat), and synchronous batch embeddings (/api/embed).
package ollama

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const (
	defaultProbeTimeout       = 15 * time.Second
	defaultDiscoverTimeout    = 30 * time.Second
	defaultRequestTimeout     = 5 * time.Minute
	maxErrorBodyBytes         = 64 * 1024
	maxMetadataResponseBytes  = 16 * 1024 * 1024
	maxChatResponseBytes      = 32 * 1024 * 1024
	maxEmbedResponseBytes     = 64 * 1024 * 1024
	maxConcurrentShowRequests = 4
)

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// dialectImplementedCapabilities defines the exact top-level Nimi
// CapabilityContracts implemented by this Ollama wire dialect (text.generate
// via /api/chat and text.embed via /api/embed). Sub-capabilities for
// text.generate (tools, vision, thinking) are intersected against /api/show
// declarations on top of completion; unimplemented tokens (such as insert) are
// intentionally excluded so projection is strictly /api/show ∩ implemented
// handlers — never a per-model hardcoded allowlist.
var dialectImplementedCapabilities = map[string]string{
	"completion": aicapabilities.TextGenerate,
	"embedding":  aicapabilities.TextEmbed,
}

const (
	ollamaChatWireDialect  = externalexec.OllamaChatWireDialect
	ollamaEmbedWireDialect = externalexec.OllamaEmbedWireDialect
)

// Options configures optional Adapter collaborators and timeouts.
// Production callers should use NewAdapter() directly.
type Options struct {
	ClientOptions   externalexec.ClientOptions
	SnapshotStore   externalexec.OllamaSnapshotStore
	ProbeTimeout    time.Duration
	DiscoverTimeout time.Duration
	RequestTimeout  time.Duration
	StreamTimeout   time.Duration
	Now             func() time.Time
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// Adapter implements externalexec.EndpointInspector and externalexec.TextEmbedExecutor
// for native Ollama HTTP endpoints.
//
// SnapshotStore is read-only from the adapter; services/externalexec is the
// single generation-guarded writer into SnapshotStore.
type Adapter struct {
	clientOptions   externalexec.ClientOptions
	snapshotStore   externalexec.OllamaSnapshotStore
	transportPool   *externalexec.PinnedClientPool
	probeTimeout    time.Duration
	discoverTimeout time.Duration
	requestTimeout  time.Duration
	streamTimeout   time.Duration
	now             func() time.Time
}

var (
	_ externalexec.EndpointInspector = (*Adapter)(nil)
	_ externalexec.TextEmbedExecutor = (*Adapter)(nil)
)

// NewAdapter constructs a native Ollama ExternalExecutor adapter with production defaults.
func NewAdapter() *Adapter {
	return NewAdapterWithOptions(Options{})
}

// NewAdapterWithOptions constructs a native Ollama ExternalExecutor adapter with custom options.
func NewAdapterWithOptions(opts Options) *Adapter {
	probeTimeout := opts.ProbeTimeout
	if probeTimeout <= 0 {
		probeTimeout = defaultProbeTimeout
	}
	discoverTimeout := opts.DiscoverTimeout
	if discoverTimeout <= 0 {
		discoverTimeout = defaultDiscoverTimeout
	}
	requestTimeout := opts.RequestTimeout
	if requestTimeout <= 0 {
		requestTimeout = defaultRequestTimeout
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Adapter{
		clientOptions:   opts.ClientOptions,
		snapshotStore:   opts.SnapshotStore,
		transportPool:   externalexec.NewPinnedClientPool(opts.ClientOptions, 0, 0, nowFn),
		probeTimeout:    probeTimeout,
		discoverTimeout: discoverTimeout,
		requestTimeout:  requestTimeout,
		streamTimeout:   opts.StreamTimeout,
		now:             nowFn,
	}
}

// LookupModelSnapshot reads the last persisted versioned (digest, embedding_length)
// snapshot for (executorID, modelName) directly from SnapshotStore without
// maintaining an adapter-local cache or making any outbound network calls (D-08).
func (a *Adapter) LookupModelSnapshot(executorID, modelName string) (externalexec.OllamaModelSnapshot, bool) {
	if a == nil || a.snapshotStore == nil {
		return externalexec.OllamaModelSnapshot{}, false
	}
	execID := strings.TrimSpace(executorID)
	canonical := externalexec.CanonicalOllamaModelName(modelName)
	if execID == "" || canonical == "" {
		return externalexec.OllamaModelSnapshot{}, false
	}
	persisted, ok, err := a.snapshotStore.GetOllamaSnapshot(execID, canonical)
	if err == nil && ok && persisted.SchemaVersion == externalexec.OllamaModelSnapshotVersion {
		return persisted.Clone(), true
	}
	return externalexec.OllamaModelSnapshot{}, false
}

// LookupModelSnapshotForDigest returns the versioned snapshot for
// (executorID, modelName) ONLY when its recorded digest matches expectedDigest,
// without making any outbound network calls.
func (a *Adapter) LookupModelSnapshotForDigest(executorID, modelName, expectedDigest string) (externalexec.OllamaModelSnapshot, bool) {
	wantDigest := strings.TrimSpace(expectedDigest)
	if wantDigest == "" {
		return externalexec.OllamaModelSnapshot{}, false
	}
	snap, ok := a.LookupModelSnapshot(executorID, modelName)
	if !ok || strings.TrimSpace(snap.Digest) != wantDigest {
		return externalexec.OllamaModelSnapshot{}, false
	}
	return snap, true
}

// Close releases idle connections held by pooled origin-confined transports.
func (a *Adapter) Close() {
	if a != nil && a.transportPool != nil {
		a.transportPool.CloseIdleConnections()
	}
}

// Kind identifies this adapter as the native Ollama dialect.
func (a *Adapter) Kind() externalexec.AdapterKind {
	return externalexec.AdapterOllama
}

// CheckEndpoint probes an Ollama endpoint via GET /api/version, falling back
// gracefully to GET /api/tags on older servers that do not expose /api/version.
func (a *Adapter) CheckEndpoint(ctx context.Context, ep externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	started := a.now()
	makeUnhealthy := func(err error, fallbackDetail string) (externalexec.EndpointHealth, error) {
		checkedAt := a.now()
		reason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		if extracted, ok := grpcerr.ExtractReasonCode(err); ok {
			reason = extracted
		}
		detail := fallbackDetail
		if pubMsg, ok := grpcerr.ExtractPublicMessage(err); ok && strings.TrimSpace(pubMsg) != "" {
			detail = pubMsg
		}
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  nonNegativeMillis(checkedAt.Sub(started)),
			CheckedAt:  checkedAt,
		}, err
	}

	if err := validateEndpointMeta(ep); err != nil {
		return makeUnhealthy(err, "invalid ollama executor configuration")
	}
	probeCtx, cancel := withDefaultTimeout(ctx, a.probeTimeout)
	defer cancel()

	client, err := a.newPinnedClient(probeCtx, ep, a.probeTimeout)
	if err != nil {
		return makeUnhealthy(err, "ollama endpoint rejected by locality policy")
	}

	statusCode, body, err := a.doRequest(probeCtx, client, ep, http.MethodGet, "/api/version", nil, "application/json", maxMetadataResponseBytes)
	if err != nil {
		return makeUnhealthy(err, "ollama endpoint unreachable")
	}

	if statusCode == http.StatusOK {
		var verResp ollamaVersionResponse
		if unmarshalErr := json.Unmarshal(body, &verResp); unmarshalErr != nil {
			outErr := invalidOutputError("check_endpoint.version", "ollama version response is invalid", unmarshalErr)
			return makeUnhealthy(outErr, "ollama version response is invalid")
		}
		if version := strings.TrimSpace(verResp.Version); version != "" {
			checkedAt := a.now()
			return externalexec.EndpointHealth{
				OK:            true,
				ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
				Detail:        "ollama endpoint reachable",
				ServerVersion: version,
				LatencyMs:     nonNegativeMillis(checkedAt.Sub(started)),
				CheckedAt:     checkedAt,
			}, nil
		}
		// Valid JSON without a version string: verify /api/tags to confirm Ollama identity.
	} else if statusCode != http.StatusNotFound && statusCode != http.StatusMethodNotAllowed && statusCode != http.StatusNotImplemented {
		httpErr := mapHTTPError("check_endpoint.version", statusCode, body, ep)
		return makeUnhealthy(httpErr, "ollama endpoint health check failed")
	}

	// Fallback probe: GET /api/tags.
	tagsStatus, tagsBody, tagsErr := a.doRequest(probeCtx, client, ep, http.MethodGet, "/api/tags", nil, "application/json", maxMetadataResponseBytes)
	if tagsErr != nil {
		return makeUnhealthy(tagsErr, "ollama endpoint unreachable")
	}
	if tagsStatus != http.StatusOK {
		httpErr := mapHTTPError("check_endpoint.tags", tagsStatus, tagsBody, ep)
		return makeUnhealthy(httpErr, "ollama endpoint health check failed")
	}
	if _, parseErr := parseTagsResponse(tagsBody, ep); parseErr != nil {
		return makeUnhealthy(parseErr, "ollama tags response is invalid")
	}

	checkedAt := a.now()
	return externalexec.EndpointHealth{
		OK:         true,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		Detail:     "ollama endpoint reachable",
		LatencyMs:  nonNegativeMillis(checkedAt.Sub(started)),
		CheckedAt:  checkedAt,
	}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// DiscoverTargets enumerates installed models via GET /api/tags and inspects
// each model via POST /api/show, intersecting /api/show declared capabilities
// with Nimi's implemented Ollama dialect capabilities.
func (a *Adapter) DiscoverTargets(ctx context.Context, ep externalexec.ResolvedEndpoint, targetID string) ([]externalexec.DiscoveredTarget, error) {
	if err := validateEndpointMeta(ep); err != nil {
		return nil, err
	}
	discCtx, cancel := withDefaultTimeout(ctx, a.discoverTimeout)
	defer cancel()

	client, err := a.newPinnedClient(discCtx, ep, a.discoverTimeout)
	if err != nil {
		return nil, err
	}

	tags, err := a.fetchTags(discCtx, client, ep)
	if err != nil {
		return nil, err
	}
	if targetID != "" {
		selected := findMatchingTagModel(tags, targetID)
		if selected == nil {
			return nil, nil
		}
		tags = []ollamaTagModel{*selected}
	}
	if len(tags) == 0 {
		return []externalexec.DiscoveredTarget{}, nil
	}

	type inspectResult struct {
		targets  []externalexec.DiscoveredTarget
		warnings []string
		err      error
		fatal    bool
	}

	results := make([]inspectResult, len(tags))
	sem := make(chan struct{}, maxConcurrentShowRequests)
	var wg sync.WaitGroup
	inspectCtx, cancelInspect := context.WithCancel(discCtx)
	defer cancelInspect()

	for idx, entry := range tags {
		wg.Add(1)
		go func(i int, tag ollamaTagModel) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-inspectCtx.Done():
				results[i] = inspectResult{
					err:   mapTransportError(inspectCtx, "discover_targets.show", inspectCtx.Err(), ep),
					fatal: true,
				}
				return
			}

			showResp, showErr := a.fetchShow(inspectCtx, client, ep, tag.resolvedName())
			if showErr != nil {
				fatal := isFatalDiscoveryError(showErr)
				if fatal {
					cancelInspect()
				}
				results[i] = inspectResult{
					err:      showErr,
					fatal:    fatal,
					warnings: []string{fmt.Sprintf("skipped ollama model %s: metadata inspection unavailable", tag.resolvedName())},
				}
				return
			}

			builtTargets, capWarnings := buildDiscoveredTargets(tag, showResp)
			var skipWarns []string
			if len(builtTargets) == 0 && len(capWarnings) > 0 {
				for _, w := range capWarnings {
					skipWarns = append(skipWarns, fmt.Sprintf("skipped ollama model %s: %s", tag.resolvedName(), w))
				}
			}
			results[i] = inspectResult{
				targets:  builtTargets,
				warnings: skipWarns,
			}
		}(idx, entry)
	}
	wg.Wait()

	var (
		allTargets    []externalexec.DiscoveredTarget
		skipWarnings  []string
		firstShowErr  error
		succeededShow int
	)
	for _, res := range results {
		if res.err != nil {
			if res.fatal {
				return nil, res.err
			}
			if firstShowErr == nil {
				firstShowErr = res.err
			}
			if len(res.warnings) > 0 {
				skipWarnings = append(skipWarnings, res.warnings...)
			}
			continue
		}
		succeededShow++
		if len(res.warnings) > 0 {
			skipWarnings = append(skipWarnings, res.warnings...)
		}
		allTargets = append(allTargets, res.targets...)
	}

	if succeededShow == 0 && firstShowErr != nil {
		return nil, firstShowErr
	}

	sort.Slice(allTargets, func(i, j int) bool {
		if allTargets[i].TargetID != allTargets[j].TargetID {
			return allTargets[i].TargetID < allTargets[j].TargetID
		}
		return allTargets[i].CapabilityContract < allTargets[j].CapabilityContract
	})

	if len(skipWarnings) > 0 && len(allTargets) > 0 {
		allTargets[0].Warnings = append(allTargets[0].Warnings, skipWarnings...)
	}
	if allTargets == nil {
		allTargets = []externalexec.DiscoveredTarget{}
	}
	return allTargets, nil
}

func isFatalDiscoveryError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok {
		return false
	}
	switch reason {
	case runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
		runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
		runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED,
		runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING,
		runtimev1.ReasonCode_AI_CONNECTOR_INVALID:
		return true
	default:
		return false
	}
}

// --- Ollama metadata wire types ---

type ollamaVersionResponse struct {
	Version string `json:"version"`
}

type ollamaModelDetails struct {
	ParentModel       string   `json:"parent_model"`
	Format            string   `json:"format"`
	Family            string   `json:"family"`
	Families          []string `json:"families"`
	ParameterSize     string   `json:"parameter_size"`
	QuantizationLevel string   `json:"quantization_level"`
}

type ollamaTagModel struct {
	Name       string             `json:"name"`
	Model      string             `json:"model"`
	ModifiedAt string             `json:"modified_at"`
	Size       int64              `json:"size"`
	Digest     string             `json:"digest"`
	Details    ollamaModelDetails `json:"details"`
}

func (m ollamaTagModel) resolvedName() string {
	if name := strings.TrimSpace(m.Name); name != "" {
		return name
	}
	return strings.TrimSpace(m.Model)
}

type ollamaTagsResponse struct {
	Models []ollamaTagModel `json:"models"`
	Error  string           `json:"error"`
}

type ollamaShowRequest struct {
	Model string `json:"model"`
}

type ollamaThinking struct {
	externalexec.OllamaThinkingValues
}

func (t *ollamaThinking) UnmarshalJSON(data []byte) error {
	var raw struct {
		Values []any `json:"values"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return fmt.Errorf("decode Ollama thinking controls: %w", err)
	}
	if raw.Values == nil {
		return errors.New("missing Ollama thinking values")
	}
	for _, value := range raw.Values {
		switch v := value.(type) {
		case bool:
			if v {
				t.On = true
			} else {
				t.Off = true
			}
		case string:
			if v == "" || v != strings.TrimSpace(v) {
				return errors.New("invalid Ollama thinking level")
			}
			t.Levels = append(t.Levels, v)
		default:
			return errors.New("invalid Ollama thinking value")
		}
	}
	return nil
}

type ollamaShowResponse struct {
	Thinking     *ollamaThinking    `json:"thinking"`
	Modelfile    string             `json:"modelfile"`
	Parameters   string             `json:"parameters"`
	Template     string             `json:"template"`
	Digest       string             `json:"digest"`
	Details      ollamaModelDetails `json:"details"`
	ModelInfo    map[string]any     `json:"model_info"`
	Capabilities *[]string          `json:"capabilities"`
	ModifiedAt   string             `json:"modified_at"`
	Error        string             `json:"error"`
}

func parseTagsResponse(body []byte, ep externalexec.ResolvedEndpoint) ([]ollamaTagModel, error) {
	// Require a JSON object containing a "models" key so arbitrary non-Ollama JSON
	// (such as {"status":"ok"}) is rejected instead of appearing as an empty Ollama instance.
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, invalidOutputError("tags.decode", "ollama tags response is malformed JSON", err)
	}
	if rawErr, exists := raw["error"]; exists {
		var msg string
		if json.Unmarshal(rawErr, &msg) == nil && strings.TrimSpace(msg) != "" {
			return nil, mapOllamaErrorMessage("tags.error", http.StatusOK, msg, ep)
		}
	}
	if _, hasModels := raw["models"]; !hasModels {
		return nil, invalidOutputError("tags.decode", "ollama tags response missing models field", nil)
	}
	var parsed ollamaTagsResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, invalidOutputError("tags.decode", "ollama tags response is invalid", err)
	}
	out := make([]ollamaTagModel, 0, len(parsed.Models))
	seen := make(map[string]struct{}, len(parsed.Models))
	for _, m := range parsed.Models {
		name := m.resolvedName()
		if name == "" || strings.ContainsAny(name, "\r\n\t") {
			continue
		}
		if _, dup := seen[name]; dup {
			continue
		}
		seen[name] = struct{}{}
		m.Name = name
		m.Digest = strings.TrimSpace(m.Digest)
		out = append(out, m)
	}
	return out, nil
}

func (a *Adapter) fetchTags(ctx context.Context, client *http.Client, ep externalexec.ResolvedEndpoint) ([]ollamaTagModel, error) {
	statusCode, body, err := a.doRequest(ctx, client, ep, http.MethodGet, "/api/tags", nil, "application/json", maxMetadataResponseBytes)
	if err != nil {
		return nil, err
	}
	if statusCode != http.StatusOK {
		return nil, mapHTTPError("discover_targets.tags", statusCode, body, ep)
	}
	return parseTagsResponse(body, ep)
}

func (a *Adapter) fetchShow(ctx context.Context, client *http.Client, ep externalexec.ResolvedEndpoint, modelName string) (ollamaShowResponse, error) {
	payload, err := json.Marshal(ollamaShowRequest{Model: modelName})
	if err != nil {
		return ollamaShowResponse{}, invalidInputError("failed to encode ollama show request")
	}
	statusCode, body, err := a.doRequest(ctx, client, ep, http.MethodPost, "/api/show", payload, "application/json", maxMetadataResponseBytes)
	if err != nil {
		return ollamaShowResponse{}, err
	}
	if statusCode != http.StatusOK {
		return ollamaShowResponse{}, mapHTTPError("discover_targets.show", statusCode, body, ep)
	}
	var parsed ollamaShowResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return ollamaShowResponse{}, invalidOutputError("discover_targets.show", "ollama show response is malformed JSON", err)
	}
	if strings.TrimSpace(parsed.Error) != "" {
		return ollamaShowResponse{}, mapOllamaErrorMessage("discover_targets.show", http.StatusOK, parsed.Error, ep)
	}
	return parsed, nil
}

func buildDiscoveredTargets(tag ollamaTagModel, show ollamaShowResponse) ([]externalexec.DiscoveredTarget, []string) {
	modelName := tag.resolvedName()
	digest := strings.TrimSpace(show.Digest)
	if digest == "" {
		digest = strings.TrimSpace(tag.Digest)
	}

	declaredCaps, supportedCaps, warnings := intersectCapabilities(show)
	if len(supportedCaps) == 0 {
		return nil, warnings
	}
	declaredSet := make(map[string]struct{}, len(declaredCaps))
	for _, token := range declaredCaps {
		declaredSet[token] = struct{}{}
	}

	ctxLen, embLen := extractModelInfoMetrics(show.ModelInfo)

	family := strings.TrimSpace(show.Details.Family)
	if family == "" {
		family = strings.TrimSpace(tag.Details.Family)
	}
	paramSize := strings.TrimSpace(show.Details.ParameterSize)
	if paramSize == "" {
		paramSize = strings.TrimSpace(tag.Details.ParameterSize)
	}
	quant := strings.TrimSpace(show.Details.QuantizationLevel)
	if quant == "" {
		quant = strings.TrimSpace(tag.Details.QuantizationLevel)
	}
	modifiedAt := parseOllamaTimestamp(show.ModifiedAt)
	if modifiedAt.IsZero() {
		modifiedAt = parseOllamaTimestamp(tag.ModifiedAt)
	}

	targets := make([]externalexec.DiscoveredTarget, 0, len(supportedCaps))
	for _, contract := range supportedCaps {
		meta := &externalexec.OllamaTargetMetadata{
			ModelName:             modelName,
			Digest:                digest,
			DeclaredCapabilities:  append([]string(nil), declaredCaps...),
			SupportedCapabilities: append([]string(nil), supportedCaps...),
			Family:                family,
			ParameterSize:         paramSize,
			QuantizationLevel:     quant,
			SizeBytes:             tag.Size,
			ModifiedAt:            modifiedAt,
		}
		if show.Thinking != nil && contract == aicapabilities.TextGenerate {
			meta.Thinking = show.Thinking.Clone()
			if meta.Thinking.On || len(meta.Thinking.Levels) > 0 {
				declaredSet["thinking"] = struct{}{}
			} else {
				delete(declaredSet, "thinking")
			}
		}
		if ctxLen != nil {
			v := *ctxLen
			meta.ContextLength = &v
		}
		if contract == aicapabilities.TextEmbed && embLen != nil {
			v := *embLen
			meta.EmbeddingDimensions = &v
		}

		target := externalexec.DiscoveredTarget{
			TargetID:           modelName,
			DisplayName:        modelName,
			CapabilityContract: contract,
			ContentSHA256:      digest,
			OllamaModel:        meta,
			VerificationState:  capabilitydriver.VerificationStateUnverified,
			Warnings:           append([]string(nil), warnings...),
		}
		switch contract {
		case aicapabilities.TextGenerate:
			if _, hasVision := declaredSet["vision"]; hasVision {
				target.SupportedFeatures = []string{aicapabilities.FeatureInputImage}
			}
			target.TextBehaviors = projectOllamaTextBehaviors(declaredSet)
		}
		if profile, verifyState, err := externalexec.DeriveOllamaCapabilityProfile(contract, meta); err == nil && profile != nil {
			target.CapabilityProfile = profile
			target.VerificationState = verifyState
		}
		targets = append(targets, target)
	}
	return targets, warnings
}

// intersectCapabilities computes `/api/show` declared capabilities ∩ Nimi Ollama
// dialect implemented capabilities. Capabilities are projected strictly from
// explicit `/api/show` declarations; when `capabilities` is absent or empty,
// supported contracts are empty with an honest warning — never guessed from
// GGUF metadata or model names.
func intersectCapabilities(show ollamaShowResponse) (declared []string, supported []string, warnings []string) {
	if show.Capabilities == nil {
		return nil, nil, []string{"ollama server omitted /api/show capabilities; refusing to infer capabilities without explicit declaration"}
	}
	seenDecl := make(map[string]struct{}, len(*show.Capabilities))
	seenSupp := make(map[string]struct{}, len(dialectImplementedCapabilities))
	for _, raw := range *show.Capabilities {
		token := strings.ToLower(strings.TrimSpace(raw))
		if token == "" {
			continue
		}
		if _, exists := seenDecl[token]; exists {
			continue
		}
		seenDecl[token] = struct{}{}
		declared = append(declared, token)

		if contract, implemented := dialectImplementedCapabilities[token]; implemented {
			if _, ok := seenSupp[contract]; !ok {
				seenSupp[contract] = struct{}{}
				supported = append(supported, contract)
			}
		}
	}
	sortSupportedContracts(supported)
	if len(declared) == 0 {
		return nil, nil, []string{"ollama model declared empty /api/show capabilities; no supported contracts"}
	}
	return declared, supported, nil
}

func sortSupportedContracts(contracts []string) {
	sort.Slice(contracts, func(i, j int) bool {
		// Deterministic canonical ordering: text.generate before text.embed.
		return contractOrder(contracts[i]) < contractOrder(contracts[j])
	})
}

func contractOrder(c string) int {
	switch c {
	case aicapabilities.TextGenerate:
		return 0
	case aicapabilities.TextEmbed:
		return 1
	default:
		return 2
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-ollama-execution
// projectOllamaTextBehaviors projects tool-use, reasoning, and structured-output
// behaviors as the strict intersection of /api/show declared capabilities and
// Nimi's implemented ollama.chat wire handlers.
func projectOllamaTextBehaviors(
	declared map[string]struct{},
) []*runtimev1.TextBehaviorCapabilityProjection {
	_, hasTools := declared["tools"]
	_, hasThinking := declared["thinking"]
	_, hasCompletion := declared["completion"]

	toolConfigured := hasTools
	reasoningConfigured := hasThinking
	structuredConfigured := hasCompletion

	toolProj := &runtimev1.TextBehaviorCapabilityProjection{
		Kind:                    runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE,
		ImplementationSupported: true,
		ImplementationToolUse:   externalexec.OllamaToolUseCapabilityProjection(),
	}
	if toolConfigured {
		toolProj.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
		toolProj.ConfiguredToolUse = externalexec.OllamaToolUseCapabilityProjection()
	} else {
		toolProj.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
		toolProj.Reasons = []runtimev1.LocalCapabilityReason{
			runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE,
		}
	}

	reasoningProj := &runtimev1.TextBehaviorCapabilityProjection{
		Kind:                    runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING,
		ImplementationSupported: true,
	}
	if reasoningConfigured {
		reasoningProj.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
	} else {
		reasoningProj.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
		reasoningProj.Reasons = []runtimev1.LocalCapabilityReason{
			runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE,
		}
	}

	structuredProj := &runtimev1.TextBehaviorCapabilityProjection{
		Kind:                    runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT,
		ImplementationSupported: true,
	}
	if structuredConfigured {
		structuredProj.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
	} else {
		structuredProj.ConfigurationState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
		structuredProj.Reasons = []runtimev1.LocalCapabilityReason{
			runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_TEXT_BEHAVIOR_UNAVAILABLE,
		}
	}

	return []*runtimev1.TextBehaviorCapabilityProjection{
		toolProj,
		reasoningProj,
		structuredProj,
	}
}

func extractModelInfoMetrics(modelInfo map[string]any) (contextLength *uint64, embeddingDimensions *uint32) {
	if len(modelInfo) == 0 {
		return nil, nil
	}
	arch := ""
	if rawArch, ok := modelInfo["general.architecture"].(string); ok {
		arch = strings.TrimSpace(rawArch)
	}

	if v, ok := lookupModelInfoUint64(modelInfo, arch, "context_length"); ok && v > 0 {
		contextLength = &v
	}
	// D-08: prefer explicit output width (<arch>.embedding_length_out) before
	// internal embedding_length for architectures whose projection head differs.
	if v, ok := lookupModelInfoUint64(modelInfo, arch, "embedding_length_out"); ok && v > 0 && v <= math.MaxUint32 {
		dim := uint32(v)
		embeddingDimensions = &dim
	} else if v, ok := lookupModelInfoUint64(modelInfo, arch, "embedding_length"); ok && v > 0 && v <= math.MaxUint32 {
		dim := uint32(v)
		embeddingDimensions = &dim
	}
	return contextLength, embeddingDimensions
}

func lookupModelInfoUint64(modelInfo map[string]any, arch, suffix string) (uint64, bool) {
	if arch != "" {
		if v, ok := parsePositiveUint64(modelInfo[arch+"."+suffix]); ok {
			return v, true
		}
	}
	if v, ok := parsePositiveUint64(modelInfo[suffix]); ok {
		return v, true
	}

	keys := make([]string, 0, len(modelInfo))
	for k := range modelInfo {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	dotSuffix := "." + suffix
	// First pass: skip multimodal sub-encoder keys (vision/audio/clip) so primary
	// text/embedding model metrics take precedence.
	for _, k := range keys {
		lower := strings.ToLower(k)
		if !strings.HasSuffix(lower, dotSuffix) {
			continue
		}
		if strings.Contains(lower, ".vision.") || strings.Contains(lower, ".audio.") || strings.HasPrefix(lower, "clip.") {
			continue
		}
		if v, ok := parsePositiveUint64(modelInfo[k]); ok {
			return v, true
		}
	}
	return 0, false
}

func parsePositiveUint64(raw any) (uint64, bool) {
	switch v := raw.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 || math.Trunc(v) != v || v > float64(math.MaxUint64) {
			return 0, false
		}
		return uint64(v), true
	case int:
		if v <= 0 {
			return 0, false
		}
		return uint64(v), true
	case int64:
		if v <= 0 {
			return 0, false
		}
		return uint64(v), true
	case uint64:
		if v == 0 {
			return 0, false
		}
		return v, true
	case json.Number:
		i, err := v.Int64()
		if err != nil || i <= 0 {
			return 0, false
		}
		return uint64(i), true
	default:
		return 0, false
	}
}

func parseOllamaTimestamp(raw string) time.Time {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return time.Time{}
	}
	if ts, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return ts.UTC()
	}
	if ts, err := time.Parse(time.RFC3339, trimmed); err == nil {
		return ts.UTC()
	}
	return time.Time{}
}

// --- Shared HTTP / Auth / Digest helpers ---

func validateEndpointMeta(ep externalexec.ResolvedEndpoint) error {
	if ep.AdapterKind != "" && ep.AdapterKind != externalexec.AdapterOllama {
		return grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_CONNECTOR_INVALID,
			grpcerr.ReasonOptions{Message: "resolved endpoint adapter kind does not match ollama"},
		)
	}
	switch ep.AuthKind {
	case "", externalexec.AuthNone:
		return nil
	case externalexec.AuthBearerToken:
		token := strings.TrimSpace(ep.BearerToken)
		if token == "" {
			return grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING,
				grpcerr.ReasonOptions{Message: "ollama bearer token credential is missing"},
			)
		}
		if strings.ContainsAny(token, "\r\n\t") {
			return grpcerr.WithReasonCodeOptions(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_CONNECTOR_INVALID,
				grpcerr.ReasonOptions{Message: "ollama bearer token contains invalid control characters"},
			)
		}
		return nil
	default:
		return grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_CONNECTOR_INVALID,
			grpcerr.ReasonOptions{Message: "unsupported external executor auth kind"},
		)
	}
}

func (a *Adapter) newPinnedClient(ctx context.Context, ep externalexec.ResolvedEndpoint, timeout time.Duration) (*http.Client, error) {
	if a.transportPool != nil {
		return a.transportPool.Client(ctx, ep.Locality, ep.BaseURL, timeout)
	}
	return externalexec.NewPinnedClientWithOptions(ctx, ep.Locality, ep.BaseURL, timeout, a.clientOptions)
}

func joinEndpointURL(baseURL, apiPath string) string {
	return strings.TrimRight(strings.TrimSpace(baseURL), "/") + apiPath
}

func newHTTPRequest(ctx context.Context, ep externalexec.ResolvedEndpoint, method, apiPath string, body []byte, accept string) (*http.Request, error) {
	var bodyReader io.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, joinEndpointURL(ep.BaseURL, apiPath), bodyReader)
	if err != nil {
		return nil, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_CONNECTOR_INVALID,
			grpcerr.ReasonOptions{Message: "failed to construct ollama request"},
		)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if ep.AuthKind == externalexec.AuthBearerToken {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(ep.BearerToken))
	}
	return req, nil
}

func (a *Adapter) doRequest(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	method string,
	apiPath string,
	reqBody []byte,
	accept string,
	maxRespBytes int64,
) (int, []byte, error) {
	req, err := newHTTPRequest(ctx, ep, method, apiPath, reqBody, accept)
	if err != nil {
		return 0, nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, mapTransportError(ctx, method+" "+apiPath, err, ep)
	}
	defer func() { _ = resp.Body.Close() }()

	limit := maxRespBytes
	if resp.StatusCode != http.StatusOK && limit > maxErrorBodyBytes {
		limit = maxErrorBodyBytes
	}
	body, readErr := readBoundedBody(resp.Body, limit)
	if readErr != nil {
		if errors.Is(readErr, errBodyTooLarge) {
			return resp.StatusCode, nil, invalidOutputError(method+" "+apiPath, "ollama response exceeded maximum size limit", readErr)
		}
		return resp.StatusCode, nil, mapTransportError(ctx, method+" "+apiPath, readErr, ep)
	}
	return resp.StatusCode, body, nil
}

var errBodyTooLarge = errors.New("response body exceeded limit")

func readBoundedBody(r io.Reader, maxBytes int64) ([]byte, error) {
	if maxBytes <= 0 {
		return io.ReadAll(r)
	}
	limited := io.LimitReader(r, maxBytes+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errBodyTooLarge
	}
	return data, nil
}

// resolveModelDigestAndDims resolves a model's live digest (and optional /api/show
// embedding_length) via GET /api/tags and POST /api/show when not pre-populated
// in EmbedCapture.
func (a *Adapter) resolveModelDigestAndDims(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	modelNames ...string,
) (digest string, embeddingDims int, err error) {
	tags, tagsErr := a.fetchTags(ctx, client, ep)
	if tagsErr == nil {
		for _, candidate := range modelNames {
			if matched := findMatchingTagModel(tags, candidate); matched != nil && matched.Digest != "" {
				digest = matched.Digest
				break
			}
		}
	} else if isFatalDiscoveryError(tagsErr) {
		return "", 0, tagsErr
	}

	if digest != "" {
		return digest, 0, nil
	}

	// Fall back to POST /api/show (for proxies or Ollama builds where /api/show returns digest).
	primaryModel := ""
	for _, candidate := range modelNames {
		if trimmed := strings.TrimSpace(candidate); trimmed != "" {
			primaryModel = trimmed
			break
		}
	}
	if primaryModel != "" {
		showResp, showErr := a.fetchShow(ctx, client, ep, primaryModel)
		if showErr != nil {
			if tagsErr != nil {
				return "", 0, tagsErr
			}
			return "", 0, showErr
		}
		digest = strings.TrimSpace(showResp.Digest)
		_, embLen := extractModelInfoMetrics(showResp.ModelInfo)
		if embLen != nil {
			embeddingDims = int(*embLen)
		}
	}
	if digest == "" && tagsErr != nil {
		return "", embeddingDims, tagsErr
	}
	return digest, embeddingDims, nil
}

func findMatchingTagModel(tags []ollamaTagModel, requested string) *ollamaTagModel {
	reqTrim := strings.TrimSpace(requested)
	if reqTrim == "" {
		return nil
	}
	for i := range tags {
		if tags[i].resolvedName() == reqTrim {
			return &tags[i]
		}
	}
	reqCanonical := externalexec.CanonicalOllamaModelName(reqTrim)
	for i := range tags {
		if externalexec.CanonicalOllamaModelName(tags[i].resolvedName()) == reqCanonical {
			return &tags[i]
		}
	}
	return nil
}

func withDefaultTimeout(ctx context.Context, timeout time.Duration) (context.Context, context.CancelFunc) {
	if ctx == nil {
		ctx = context.Background()
	}
	if timeout <= 0 {
		return ctx, func() {}
	}
	if _, hasDeadline := ctx.Deadline(); hasDeadline {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, timeout)
}

func nonNegativeMillis(d time.Duration) int64 {
	ms := d.Milliseconds()
	if ms < 0 {
		return 0
	}
	return ms
}
