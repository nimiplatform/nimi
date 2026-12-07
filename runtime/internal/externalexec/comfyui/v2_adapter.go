package comfyui

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	defaultV2ProbeTimeout    = 10 * time.Second
	defaultV2RequestTimeout  = 30 * time.Second
	defaultV2UploadTimeout   = 2 * time.Minute
	defaultV2DownloadTimeout = 5 * time.Minute
	defaultV2CancelTimeout   = 10 * time.Second
	defaultV2PollInterval    = 500 * time.Millisecond
	maxV2ResponseBodyBytes   = 8 * 1024 * 1024
	maxSSEScannerLineBytes   = 1024 * 1024
)

// V2Options configures optional timeouts, polling intervals, SSE enablement,
// and transport overrides for V2Adapter (primarily for deterministic tests).
type V2Options struct {
	ClientOptions    externalexec.ClientOptions
	ProbeTimeout     time.Duration
	RequestTimeout   time.Duration
	UploadTimeout    time.Duration
	DownloadTimeout  time.Duration
	CancelTimeout    time.Duration
	PollInterval     time.Duration
	MaxArtifactBytes int64
	DisableSSE       bool
	Now              func() time.Time
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// V2Adapter implements EndpointInspector and MediaJobExecutor for Comfy API v2
// endpoints (Comfy Cloud and self-hosted comfy-api-proxy), reusing the exact
// same frozen workflow graph, 64-bit seed, binding validation, and image
// artifact validation logic as ServerAdapter.
type V2Adapter struct {
	clientOpts       externalexec.ClientOptions
	transportPool    *externalexec.PinnedClientPool
	probeTimeout     time.Duration
	requestTimeout   time.Duration
	uploadTimeout    time.Duration
	downloadTimeout  time.Duration
	cancelTimeout    time.Duration
	pollInterval     time.Duration
	maxArtifactBytes int64
	enableSSE        bool
	now              func() time.Time
}

var (
	_ externalexec.EndpointInspector = (*V2Adapter)(nil)
	_ externalexec.MediaJobExecutor  = (*V2Adapter)(nil)
)

// NewV2Adapter constructs a production Comfy API v2 adapter.
func NewV2Adapter() *V2Adapter {
	return NewV2AdapterWithOptions(V2Options{})
}

// NewV2AdapterWithOptions constructs a Comfy API v2 adapter with custom
// timeouts, polling intervals, or transport overrides.
func NewV2AdapterWithOptions(opts V2Options) *V2Adapter {
	a := &V2Adapter{
		clientOpts:       opts.ClientOptions,
		probeTimeout:     opts.ProbeTimeout,
		requestTimeout:   opts.RequestTimeout,
		uploadTimeout:    opts.UploadTimeout,
		downloadTimeout:  opts.DownloadTimeout,
		cancelTimeout:    opts.CancelTimeout,
		pollInterval:     opts.PollInterval,
		maxArtifactBytes: opts.MaxArtifactBytes,
		enableSSE:        !opts.DisableSSE,
		now:              opts.Now,
	}
	if a.probeTimeout <= 0 {
		a.probeTimeout = defaultV2ProbeTimeout
	}
	if a.requestTimeout <= 0 {
		a.requestTimeout = defaultV2RequestTimeout
	}
	if a.uploadTimeout <= 0 {
		a.uploadTimeout = defaultV2UploadTimeout
	}
	if a.downloadTimeout <= 0 {
		a.downloadTimeout = defaultV2DownloadTimeout
	}
	if a.cancelTimeout <= 0 {
		a.cancelTimeout = defaultV2CancelTimeout
	}
	if a.pollInterval <= 0 {
		a.pollInterval = defaultV2PollInterval
	}
	if a.now == nil {
		a.now = func() time.Time { return time.Now().UTC() }
	}
	a.transportPool = externalexec.NewPinnedClientPool(a.clientOpts, 0, 0, a.now)
	return a
}

func (a *V2Adapter) newPinnedClient(ctx context.Context, ep externalexec.ResolvedEndpoint, timeout time.Duration) (*http.Client, error) {
	if a.transportPool != nil {
		return a.transportPool.Client(ctx, ep.Locality, ep.BaseURL, timeout)
	}
	return externalexec.NewPinnedClientWithOptions(ctx, ep.Locality, ep.BaseURL, timeout, a.clientOpts)
}

// Close releases idle connections held by pooled origin-confined transports.
func (a *V2Adapter) Close() {
	if a != nil && a.transportPool != nil {
		a.transportPool.CloseIdleConnections()
	}
}

// Kind returns externalexec.AdapterComfyAPIV2.
func (a *V2Adapter) Kind() externalexec.AdapterKind {
	return externalexec.AdapterComfyAPIV2
}

// SupportedUploadMediaKinds returns the honest media kinds uploadable via
// Comfy API v2 POST /api/v2/assets (image, video, and audio).
func (a *V2Adapter) SupportedUploadMediaKinds() []mediacustody.MediaKind {
	return externalexec.AdapterComfyAPIV2.SupportedUploadMediaKinds()
}

// CheckEndpoint probes reachability and optional Bearer authentication on the
// Comfy API v2 endpoint using a DNS-pinned client without leaking BaseURL,
// raw IPs, or Bearer tokens.
func (a *V2Adapter) CheckEndpoint(ctx context.Context, ep externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	started := a.now()
	client, err := a.newPinnedClient(ctx, ep, a.probeTimeout)
	if err != nil {
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfy_api_v2 health probe")
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, wrapped
	}

	probePaths := []string{"/api/v2/health", "/health", "/api/v2/jobs?limit=1"}
	var lastStatus int
	for _, probePath := range probePaths {
		targetURL, buildErr := joinOriginPathWithQuery(ep.BaseURL, probePath)
		if buildErr != nil {
			return externalexec.EndpointHealth{
				OK:         false,
				ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
				Detail:     "invalid external executor base endpoint",
				LatencyMs:  a.now().Sub(started).Milliseconds(),
				CheckedAt:  a.now(),
			}, buildErr
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return externalexec.EndpointHealth{OK: false, ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_INTERNAL}, err
		}
		if err := applyEndpointAuth(req, ep); err != nil {
			return externalexec.EndpointHealth{
				OK:         false,
				ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
				Detail:     "external executor bearer token credential is missing",
				LatencyMs:  a.now().Sub(started).Milliseconds(),
				CheckedAt:  a.now(),
			}, err
		}
		resp, err := client.Do(req)
		if err != nil {
			_, reason, detail, wrapped := sanitizeTransportError(err, "comfy_api_v2 health probe")
			return externalexec.EndpointHealth{
				OK:         false,
				ReasonCode: reason,
				Detail:     detail,
				LatencyMs:  a.now().Sub(started).Milliseconds(),
				CheckedAt:  a.now(),
			}, wrapped
		}
		bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		_ = resp.Body.Close()
		lastStatus = resp.StatusCode

		if resp.StatusCode == http.StatusOK {
			var obj map[string]json.RawMessage
			if err := json.Unmarshal(bodyBytes, &obj); err != nil || obj == nil {
				return externalexec.EndpointHealth{
					OK:         false,
					ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
					Detail:     "Comfy API v2 health probe did not return a valid JSON object",
					LatencyMs:  a.now().Sub(started).Milliseconds(),
					CheckedAt:  a.now(),
				}, nil
			}
			var healthBody struct {
				Version string `json:"version"`
			}
			_ = json.Unmarshal(bodyBytes, &healthBody)
			version := strings.TrimSpace(healthBody.Version)
			if version == "" {
				version = "comfy-api-v2"
			}
			return externalexec.EndpointHealth{
				OK:            true,
				ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
				Detail:        "Comfy API v2 endpoint reachable",
				ServerVersion: version,
				LatencyMs:     a.now().Sub(started).Milliseconds(),
				CheckedAt:     a.now(),
			}, nil
		}
		if resp.StatusCode == http.StatusNotFound {
			continue
		}
		_, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, nil
	}

	_, reason, detail := mapHTTPStatusReason(lastStatus)
	return externalexec.EndpointHealth{
		OK:         false,
		ReasonCode: reason,
		Detail:     detail,
		LatencyMs:  a.now().Sub(started).Milliseconds(),
		CheckedAt:  a.now(),
	}, nil
}

// DiscoverTargets returns an empty slice because ComfyUI targets are imported
// explicitly via Home's ExternalTarget management store.
func (a *V2Adapter) DiscoverTargets(_ context.Context, _ externalexec.ResolvedEndpoint, _ string) ([]externalexec.DiscoveredTarget, error) {
	return []externalexec.DiscoveredTarget{}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// SubmitMediaJob validates the frozen capture, streams authorized input.image
// assets to POST /api/v2/assets and injects remote asset references into the
// frozen API graph, invokes OnDispatchPossible before POST /api/v2/jobs carrying
// the complete populated workflow graph (STRICTLY NO top-level "inputs" key)
// and per-job Idempotency-Key header, and preserves dual-state anti-replay
// semantics on dropped responses / timeouts / HTTP 422 idempotency_key_reuse.
func (a *V2Adapter) SubmitMediaJob(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
) (externalexec.ExternalJobReceipt, error) {
	idempotencyKey := resolveV2IdempotencyKey(cap)
	notDispatched := externalexec.ExternalJobReceipt{
		IdempotencyKey:    idempotencyKey,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
	}

	// 1. Validate frozen capture & reject undeclared or unsupported media BEFORE any I/O.
	if err := ValidateMediaJobCaptureForAdapter(cap, externalexec.AdapterComfyAPIV2); err != nil {
		return notDispatched, err
	}
	if idempotencyKey == "" {
		return notDispatched, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			grpcerr.ReasonOptions{Message: "Comfy API v2 submission requires a non-empty idempotency_key or job_id"},
		)
	}

	// 2. Validate endpoint & construct DNS-pinned HTTP client before dispatch.
	client, err := a.newPinnedClient(ctx, ep, a.requestTimeout)
	if err != nil {
		return notDispatched, err
	}

	// 3. Stream authorized media artifacts to POST /api/v2/assets and
	// inject returned asset references into a deep copy of the frozen graph.
	effectivePromptJSON := cap.FrozenAPIPromptJSON
	if len(cap.InputArtifacts) > 0 {
		uploadClient, uploadClientErr := a.newPinnedClient(ctx, ep, a.uploadTimeout)
		if uploadClientErr != nil {
			return notDispatched, uploadClientErr
		}
		uploadedRefs := make(map[string]string, len(cap.InputArtifacts))
		for _, art := range cap.InputArtifacts {
			slot, slotErr := resolveInputArtifactSlot(art)
			if slotErr != nil {
				return notDispatched, grpcerr.WithReasonCodeOptions(
					codes.FailedPrecondition,
					runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
					grpcerr.ReasonOptions{Message: "invalid ComfyUI input media slot"},
				)
			}
			assetRef, uploadErr := a.uploadAsset(ctx, uploadClient, ep, cap, art, slot.MediaKind)
			if uploadErr != nil {
				return notDispatched, uploadErr
			}
			uploadedRefs[slot.String()] = assetRef
		}
		injected, injectErr := InjectUploadedImageRefs(cap.FrozenAPIPromptJSON, cap.InputBindings, uploadedRefs, externalexec.AdapterComfyAPIV2)
		if injectErr != nil {
			return notDispatched, injectErr
		}
		effectivePromptJSON = injected
	}

	// 4. Construct POST /api/v2/jobs payload containing ONLY the populated frozen
	// API graph under "workflow" — STRICTLY NO top-level "inputs" field.
	jobsURL, err := joinOriginPath(ep.BaseURL, "/api/v2/jobs")
	if err != nil {
		return notDispatched, err
	}
	payloadBytes, err := json.Marshal(struct {
		Workflow json.RawMessage `json:"workflow"`
	}{
		Workflow: json.RawMessage(effectivePromptJSON),
	})
	if err != nil {
		return notDispatched, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			err,
			grpcerr.ReasonOptions{Message: "failed to encode Comfy API v2 job payload"},
		)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, jobsURL, bytes.NewReader(payloadBytes))
	if err != nil {
		return notDispatched, err
	}
	// Prevent net/http.Transport from automatically replaying POST /api/v2/jobs
	// over a pooled keep-alive connection when an EOF occurs after dispatch
	// (Go stdlib treats POST with Idempotency-Key + non-nil GetBody as replayable).
	req.GetBody = nil
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", idempotencyKey)
	if err := applyEndpointAuth(req, ep); err != nil {
		return notDispatched, err
	}

	// 5. Durably record possible-dispatch intent IMMEDIATELY BEFORE transmitting
	// POST /api/v2/jobs so lost receipts never cause silent replay.
	if cap.OnDispatchPossible != nil {
		if err := cap.OnDispatchPossible(); err != nil {
			return notDispatched, err
		}
	}

	// 6. Transmit POST /api/v2/jobs ONCE — never retry or regenerate Idempotency-Key.
	resp, doErr := client.Do(req)
	if doErr != nil {
		grpcCode, reason, detail, _ := sanitizeTransportError(doErr, "comfy_api_v2 /api/v2/jobs submission")
		return a.buildUnknownSubmissionResult(idempotencyKey, grpcCode, reason, false, detail)
	}
	defer func() { _ = resp.Body.Close() }()

	respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxV2ResponseBodyBytes))
	if readErr != nil {
		return a.buildUnknownSubmissionResult(
			idempotencyKey,
			codes.Unavailable,
			runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE,
			false,
			"lost Comfy API v2 /api/v2/jobs response after dispatch",
		)
	}

	// 7. Dual-state anti-replay (R10 / V07):
	// HTTP 422 (or 409) with idempotency_key_reuse means the original key was
	// already claimed — keep RUNNING + submission_outcome=UNKNOWN + observation_issue
	// and NEVER mint a new Idempotency-Key to replay.
	if (resp.StatusCode == http.StatusUnprocessableEntity || resp.StatusCode == http.StatusConflict) && isIdempotencyKeyReuseBody(respBody) {
		return a.buildUnknownSubmissionResult(
			idempotencyKey,
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_MEDIA_IDEMPOTENCY_CONFLICT,
			true,
			"Comfy API v2 reported idempotency_key_reuse; submission outcome is unknown and will not replay",
		)
	}

	if resp.StatusCode >= 500 {
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return a.buildUnknownSubmissionResult(idempotencyKey, grpcCode, reason, false, detail)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		rejectedReceipt := externalexec.ExternalJobReceipt{
			IdempotencyKey:    idempotencyKey,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED,
			SubmittedAt:       a.now(),
			Detail:            detail,
		}
		subErr := &SubmissionError{
			Outcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED,
			ReasonCode: reason,
			Detail:     detail,
		}
		return rejectedReceipt, grpcerr.WrapWithReasonCode(grpcCode, reason, subErr, grpcerr.ReasonOptions{Message: detail})
	}

	jobID, parseErr := extractV2JobID(respBody)
	if parseErr != nil || jobID == "" {
		return a.buildUnknownSubmissionResult(
			idempotencyKey,
			codes.Unavailable,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			false,
			"Comfy API v2 /api/v2/jobs returned 2xx without a valid job id",
		)
	}

	receipt := externalexec.ExternalJobReceipt{
		RemoteJobID:       jobID,
		IdempotencyKey:    idempotencyKey,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
		SubmittedAt:       a.now(),
	}
	if cap.OnReceiptAccepted != nil {
		if persistErr := cap.OnReceiptAccepted(receipt); persistErr != nil {
			return receipt, persistErr
		}
	}
	return receipt, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// ObserveMediaJob treats GET /api/v2/jobs/{id} as authoritative job state,
// optionally consuming SSE progress events when exposed by the server and
// always confirming terminal outcomes through GET /api/v2/jobs/{id}.
func (a *V2Adapter) ObserveMediaJob(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	receipt externalexec.ExternalJobReceipt,
	onProgress externalexec.ProgressFunc,
) (externalexec.ExternalJobObservation, error) {
	jobID := strings.TrimSpace(receipt.RemoteJobID)
	if jobID == "" {
		return externalexec.ExternalJobObservation{}, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND,
			grpcerr.ReasonOptions{Message: "remote Comfy API v2 job_id is required for observation"},
		)
	}
	if cap == nil {
		return externalexec.ExternalJobObservation{}, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			grpcerr.ReasonOptions{Message: "media job capture is required for observation"},
		)
	}

	client, err := a.newPinnedClient(ctx, ep, a.requestTimeout)
	if err != nil {
		return externalexec.ExternalJobObservation{}, err
	}

	// Query authoritative state immediately before opening SSE or sleeping.
	obs, terminal, qErr := a.queryJobStatus(ctx, client, ep, cap, jobID, onProgress)
	if qErr != nil && (isFatalObserveError(qErr) || status.Code(qErr) == codes.DataLoss) {
		return externalexec.ExternalJobObservation{}, qErr
	}
	if qErr == nil && terminal {
		return obs, nil
	}

	// Optional SSE progress stream enhancement: falls back cleanly if unsupported.
	if a.enableSSE {
		a.consumeOptionalSSE(ctx, ep, jobID, onProgress)
		if ctx.Err() != nil {
			_, _, _, wrapped := sanitizeTransportError(ctx.Err(), "comfy_api_v2 job observation")
			return externalexec.ExternalJobObservation{}, wrapped
		}
		// Always confirm terminal status via authoritative GET /api/v2/jobs/{id}.
		obs, terminal, qErr = a.queryJobStatus(ctx, client, ep, cap, jobID, onProgress)
		if qErr != nil && (isFatalObserveError(qErr) || status.Code(qErr) == codes.DataLoss) {
			return externalexec.ExternalJobObservation{}, qErr
		}
		if qErr == nil && terminal {
			return obs, nil
		}
	}

	pollTicker := time.NewTicker(a.pollInterval)
	defer pollTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			_, _, _, wrapped := sanitizeTransportError(ctx.Err(), "comfy_api_v2 job polling")
			return externalexec.ExternalJobObservation{}, wrapped
		case <-pollTicker.C:
			obs, terminal, qErr := a.queryJobStatus(ctx, client, ep, cap, jobID, onProgress)
			if qErr != nil {
				if isFatalObserveError(qErr) || status.Code(qErr) == codes.DataLoss {
					return externalexec.ExternalJobObservation{}, qErr
				}
				continue
			}
			if terminal {
				return obs, nil
			}
		}
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// CancelMediaJob issues targeted cancellation via POST /api/v2/jobs/{id}/cancel.
func (a *V2Adapter) CancelMediaJob(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	_ *externalexec.MediaJobCapture,
	receipt externalexec.ExternalJobReceipt,
) (externalexec.ExternalCancelOutcome, error) {
	if receipt.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_NOT_DISPATCHED,
			ReasonCode:  runtimev1.ReasonCode_ACTION_EXECUTED,
			Detail:      "Comfy API v2 job was not dispatched",
		}, nil
	}
	jobID := strings.TrimSpace(receipt.RemoteJobID)
	if jobID == "" {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND,
			Detail:      "no remote Comfy API v2 job_id available to cancel",
		}, nil
	}

	client, err := a.newPinnedClient(ctx, ep, a.cancelTimeout)
	if err != nil {
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfy_api_v2 cancel")
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  reason,
			Detail:      detail,
		}, wrapped
	}

	cancelURL, err := joinOriginPath(ep.BaseURL, "/api/v2/jobs/"+url.PathEscape(jobID)+"/cancel")
	if err != nil {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			Detail:      "invalid external executor base endpoint",
		}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cancelURL, nil)
	if err != nil {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
		}, err
	}
	if err := applyEndpointAuth(req, ep); err != nil {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			Detail:      "external executor bearer token credential is missing",
		}, err
	}

	resp, err := client.Do(req)
	if err != nil {
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfy_api_v2 cancel")
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  reason,
			Detail:      detail,
		}, wrapped
	}
	bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
	_ = resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK, http.StatusAccepted, http.StatusNoContent:
		var job v2JobStatusResponse
		if json.Unmarshal(bodyBytes, &job) == nil && job.ID == jobID && job.Status == "canceled" {
			return externalexec.ExternalCancelOutcome{StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED, Detail: "Comfy API v2 job canceled"}, nil
		}
		return externalexec.ExternalCancelOutcome{StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED, ReasonCode: runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_CANCELLABLE, Detail: "Comfy API v2 job stop is not confirmed"}, nil

	case http.StatusNotFound:
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND,
			Detail:      "Comfy API v2 job not found for cancellation",
		}, nil

	case http.StatusConflict:
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_CANCELLABLE,
			Detail:      "Comfy API v2 job cannot be canceled in its current state",
		}, nil

	default:
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  reason,
			Detail:      detail,
		}, grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// CollectMediaArtifacts downloads every required output using
// externalexec.NewRedirectSafeDownloadClientWithOptions so valid HTTPS 302
// redirects to signed object storage succeed while completely stripping
// Authorization: Bearer on redirected/cross-origin requests and rejecting any
// non-HTTPS redirects. Each image is validated via shared magic-byte and byte
// budget checks before streaming into sink.
func (a *V2Adapter) CollectMediaArtifacts(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	obs externalexec.ExternalJobObservation,
	sink externalexec.ArtifactSink,
) ([]externalexec.CollectedArtifact, error) {
	if cap == nil {
		return nil, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			grpcerr.ReasonOptions{Message: "media job capture is required for artifact collection"},
		)
	}
	if sink == nil {
		return nil, grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			grpcerr.ReasonOptions{Message: "artifact sink is required"},
		)
	}
	if err := VerifyRequiredOutputLocators(cap.OutputBindings, obs.Outputs); err != nil {
		return nil, err
	}

	// Pass ep.BaseURL as the initial origin so same-origin requests use the
	// executor's locality policy (with Bearer auth), while ANY redirect or
	// cross-origin signed storage URL enforces HTTPS-only + strips Authorization.
	downloadClient, err := externalexec.NewRedirectSafeDownloadClientWithOptions(
		ctx,
		ep.Locality,
		ep.BaseURL,
		a.downloadTimeout,
		a.clientOpts,
	)
	if err != nil {
		return nil, err
	}
	defer downloadClient.CloseIdleConnections()

	collected := make([]externalexec.CollectedArtifact, 0, len(obs.Outputs))
	for _, loc := range obs.Outputs {
		targetURL, resolveErr := resolveV2DownloadURL(ep.BaseURL, loc.DownloadURL)
		if resolveErr != nil {
			return nil, resolveErr
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return nil, err
		}
		// Defense-in-depth: only attach origin Bearer token when requesting the
		// executor's own origin; NewRedirectSafeDownloadClient also strips it on
		// every redirect hop and any cross-origin request.
		if sameURLOrigin(targetURL, ep.BaseURL) {
			if err := applyEndpointAuth(req, ep); err != nil {
				return nil, err
			}
		}

		resp, err := downloadClient.Do(req)
		if err != nil {
			_, _, _, wrapped := sanitizeTransportError(err, "comfy_api_v2 artifact download")
			return nil, wrapped
		}
		if resp.StatusCode != http.StatusOK {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorBodyBytes))
			_ = resp.Body.Close()
			grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
			return nil, grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
		}

		artifact, streamErr := ValidateAndStreamMediaArtifact(
			ctx,
			cap.CapabilityContract,
			resp.Body,
			resp.ContentLength,
			loc.OutputSlot,
			loc.ExpectedMimeType,
			effectiveMaxArtifactBytes(a.maxArtifactBytes, cap.CapabilityContract),
			sink,
		)
		_ = resp.Body.Close()
		if streamErr != nil {
			return nil, streamErr
		}
		collected = append(collected, artifact)
	}

	if err := VerifyRequiredOutputsCollected(cap.OutputBindings, collected); err != nil {
		return nil, err
	}
	return collected, nil
}

// --- Internal helpers ---

func (a *V2Adapter) uploadAsset(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	art externalexec.InputArtifactRef,
	mediaKind mediacustody.MediaKind,
) (string, error) {
	openID := strings.TrimSpace(art.CustodyBodyID)
	if openID == "" {
		openID = strings.TrimSpace(art.ArtifactID)
	}
	body, mimeType, _, err := cap.OpenInputArtifact(ctx, openID)
	if err != nil {
		return "", grpcerr.WrapWithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "failed opening authorized input media artifact"},
		)
	}

	effectiveMime := strings.TrimSpace(mimeType)
	if effectiveMime == "" {
		effectiveMime = strings.TrimSpace(art.MimeType)
	}
	if effectiveMime == "" {
		effectiveMime = defaultMimeForMediaKind(mediaKind)
	}

	assetsURL, err := joinOriginPath(ep.BaseURL, "/api/v2/assets")
	if err != nil {
		_ = body.Close()
		return "", err
	}

	filename := sanitizePathToken(openID) + extensionForMediaMime(effectiveMime, mediaKind)

	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	contentType := mw.FormDataContentType()

	uploadDone := make(chan struct{})
	go func() {
		defer close(uploadDone)
		var writeErr error
		defer func() {
			if writeErr != nil {
				_ = pw.CloseWithError(writeErr)
			} else {
				_ = pw.Close()
			}
		}()

		if writeErr = mw.WriteField("content_type", effectiveMime); writeErr != nil {
			return
		}
		if writeErr = mw.WriteField("file_path", filename); writeErr != nil {
			return
		}
		partHeader := make(textproto.MIMEHeader)
		partHeader.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, filename))
		partHeader.Set("Content-Type", effectiveMime)
		part, err := mw.CreatePart(partHeader)
		if err != nil {
			writeErr = err
			return
		}
		if _, err := io.Copy(part, body); err != nil {
			writeErr = err
			return
		}
		writeErr = mw.Close()
	}()
	defer func() {
		_ = pr.Close()
		<-uploadDone
		_ = body.Close()
	}()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, assetsURL, pr)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", contentType)
	if err := applyEndpointAuth(req, ep); err != nil {
		return "", err
	}

	resp, err := client.Do(req)
	if err != nil {
		_, _, _, wrapped := sanitizeTransportError(err, "comfy_api_v2 /api/v2/assets upload")
		return "", wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	respBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
	if readErr != nil {
		_, _, _, wrapped := sanitizeTransportError(readErr, "comfy_api_v2 /api/v2/assets response read")
		return "", wrapped
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return "", grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
	}

	assetRef, parseErr := extractV2AssetRef(respBytes)
	if parseErr != nil || assetRef == "" {
		return "", grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			grpcerr.ReasonOptions{Message: "Comfy API v2 /api/v2/assets response omitted asset reference"},
		)
	}
	return assetRef, nil
}

func (a *V2Adapter) buildUnknownSubmissionResult(
	idempotencyKey string,
	grpcCode codes.Code,
	reason runtimev1.ReasonCode,
	idempotencyReuse bool,
	detail string,
) (externalexec.ExternalJobReceipt, error) {
	receipt := externalexec.ExternalJobReceipt{
		IdempotencyKey:    idempotencyKey,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
		SubmittedAt:       a.now(),
		ObservationIssue:  reasonCodePtr(reason),
		Detail:            detail,
	}
	subErr := &SubmissionError{
		Outcome:             runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
		ReasonCode:          reason,
		IdempotencyKeyReuse: idempotencyReuse,
		Detail:              detail,
	}
	return receipt, grpcerr.WrapWithReasonCode(grpcCode, reason, subErr, grpcerr.ReasonOptions{Message: detail})
}

func (a *V2Adapter) queryJobStatus(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	jobID string,
	onProgress externalexec.ProgressFunc,
) (externalexec.ExternalJobObservation, bool, error) {
	statusURL, err := joinOriginPath(ep.BaseURL, "/api/v2/jobs/"+url.PathEscape(jobID))
	if err != nil {
		return externalexec.ExternalJobObservation{}, false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, statusURL, nil)
	if err != nil {
		return externalexec.ExternalJobObservation{}, false, err
	}
	if err := applyEndpointAuth(req, ep); err != nil {
		return externalexec.ExternalJobObservation{}, false, err
	}

	resp, err := client.Do(req)
	if err != nil {
		_, _, _, wrapped := sanitizeTransportError(err, "comfy_api_v2 job status query")
		return externalexec.ExternalJobObservation{}, false, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, maxV2ResponseBodyBytes))
	if readErr != nil {
		_, _, _, wrapped := sanitizeTransportError(readErr, "comfy_api_v2 job status response read")
		return externalexec.ExternalJobObservation{}, false, wrapped
	}
	if resp.StatusCode != http.StatusOK {
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return externalexec.ExternalJobObservation{}, false, grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
	}

	var parsed v2JobStatusResponse
	if err := json.Unmarshal(bodyBytes, &parsed); err != nil {
		return externalexec.ExternalJobObservation{}, false, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "Comfy API v2 job status returned malformed JSON"},
		)
	}

	if parsed.ID != jobID {
		return externalexec.ExternalJobObservation{}, false, grpcerr.WithReasonCode(codes.DataLoss, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}

	if onProgress != nil && parsed.Progress != nil {
		onProgress(parsed.Progress.project())
	}

	statusNorm := strings.ToLower(strings.TrimSpace(parsed.Status))
	switch statusNorm {
	case "pending", "queued", "submitted":
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStatePending,
			ObservedAt: a.now(),
		}, false, nil

	case "running", "in_progress", "canceling", "cancelling":
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateRunning,
			ObservedAt: a.now(),
		}, false, nil

	case "canceled", "cancelled":
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateCanceled,
			ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED,
			Detail:     "Comfy API v2 job canceled",
			ObservedAt: a.now(),
		}, true, nil

	case "expired":
		return externalexec.ExternalJobObservation{State: externalexec.ExternalJobStateExpired, ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_TASK_EXPIRED, ObservedAt: a.now()}, true, nil
	case "failed", "error", "timed_out", "timeout":
		reason := runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
		if statusNorm == "timed_out" || statusNorm == "timeout" {
			reason = runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT
		}
		detail := parsed.sanitizedErrorDetail()
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateFailed,
			ReasonCode: reason,
			Detail:     detail,
			ObservedAt: a.now(),
		}, true, nil

	case "completed", "succeeded":
		locators := extractV2Outputs(ep.BaseURL, cap.CapabilityContract, cap.OutputBindings, parsed.Outputs)
		if err := VerifyRequiredOutputLocators(cap.OutputBindings, locators); err != nil {
			return externalexec.ExternalJobObservation{
				State:      externalexec.ExternalJobStateFailed,
				ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				Detail:     "Comfy API v2 job completed without required media outputs",
				ObservedAt: a.now(),
			}, true, nil
		}
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateCompleted,
			Outputs:    locators,
			ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
			ObservedAt: a.now(),
		}, true, nil

	default:
		return externalexec.ExternalJobObservation{}, false, grpcerr.WithReasonCode(codes.DataLoss, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
}

// consumeOptionalSSE attaches to GET /api/v2/jobs/{id}/events for best-effort
// live progress updates when exposed by the server. Any non-SSE response or
// stream disconnect returns silently so ObserveMediaJob falls back cleanly to
// authoritative GET /api/v2/jobs/{id} polling.
func (a *V2Adapter) consumeOptionalSSE(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	jobID string,
	onProgress externalexec.ProgressFunc,
) {
	sseURL, err := joinOriginPath(ep.BaseURL, "/api/v2/jobs/"+url.PathEscape(jobID)+"/events")
	if err != nil {
		return
	}
	// Use zero client timeout so streaming respects ctx cancellation directly.
	sseClient, err := a.newPinnedClient(ctx, ep, 0)
	if err != nil {
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sseURL, nil)
	if err != nil {
		return
	}
	req.Header.Set("Accept", "text/event-stream")
	if err := applyEndpointAuth(req, ep); err != nil {
		return
	}

	resp, err := sseClient.Do(req)
	if err != nil {
		return
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return
	}
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if !strings.HasPrefix(ct, "text/event-stream") {
		return
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 4096), maxSSEScannerLineBytes)

	var currentEvent string
	var dataLines []string

	flushEvent := func() bool {
		if len(dataLines) == 0 && currentEvent == "" {
			return false
		}
		eventName := strings.ToLower(strings.TrimSpace(currentEvent))
		rawData := strings.TrimSpace(strings.Join(dataLines, "\n"))
		currentEvent = ""
		dataLines = dataLines[:0]

		switch eventName {
		case "progress":
			var progress v2Progress
			if onProgress != nil && json.Unmarshal([]byte(rawData), &progress) == nil {
				onProgress(progress.project())
			}
		case "status":
			var job v2JobStatusResponse
			if json.Unmarshal([]byte(rawData), &job) == nil {
				switch job.Status {
				case "succeeded", "failed", "expired", "canceled":
					return true
				}
			}
		}

		return false
	}

	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if flushEvent() {
				return
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "event:") {
			currentEvent = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		} else if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
	flushEvent()
}

type v2JobStatusResponse struct {
	ID       string          `json:"id"`
	Status   string          `json:"status"`
	Progress *v2Progress     `json:"progress"`
	Outputs  json.RawMessage `json:"outputs"`
	Error    json.RawMessage `json:"error"`
}

type v2Progress struct {
	Value float64 `json:"value"`
	Node  string  `json:"current_node"`
	Stage string  `json:"current_node_class"`
	Step  int32   `json:"step"`
	Steps int32   `json:"steps"`
}

func (p v2Progress) project() externalexec.ExternalJobProgress {
	return externalexec.ExternalJobProgress{Stage: p.Stage, NodeID: p.Node, CurrentStep: p.Step, TotalSteps: p.Steps, Percent: int32(100 * max(0, min(1, p.Value)))}
}

func (r v2JobStatusResponse) sanitizedErrorDetail() string {
	if len(r.Error) == 0 || string(r.Error) == "null" {
		return "Comfy API v2 job failed"
	}
	var errObj struct {
		Code   string `json:"code"`
		NodeID string `json:"node_id"`
	}
	if json.Unmarshal(r.Error, &errObj) == nil {
		parts := make([]string, 0, 2)
		if code := strings.TrimSpace(errObj.Code); code != "" {
			parts = append(parts, "code="+code)
		}
		if nodeID := strings.TrimSpace(errObj.NodeID); nodeID != "" {
			parts = append(parts, "node="+nodeID)
		}
		if len(parts) > 0 {
			return "Comfy API v2 job failed (" + strings.Join(parts, ", ") + ")"
		}
	}
	return "Comfy API v2 job failed"
}

type v2OutputItem struct {
	NodeID    string `json:"node_id"`
	OutputKey string `json:"output_key,omitempty"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	URL       string `json:"url"`
}

// v2 identifies outputs by their producing node (and optional output_key) and
// media type so CollectMediaArtifacts verifies downloaded bytes against
// capabilityContract.
func extractV2Outputs(baseURL string, capabilityContract string, bindings []externalexec.ComfyOutputBinding, raw json.RawMessage) []externalexec.ExternalOutputLocator {
	var outputs []v2OutputItem
	if json.Unmarshal(raw, &outputs) != nil {
		return nil
	}
	var locators []externalexec.ExternalOutputLocator
	for _, binding := range bindings {
		for _, output := range outputs {
			if !v2OutputMatchesBinding(capabilityContract, binding, output) {
				continue
			}
			downloadURL, err := resolveV2DownloadURL(baseURL, output.URL)
			if err != nil {
				continue
			}
			locators = append(locators, externalexec.ExternalOutputLocator{
				OutputSlot:       binding.OutputSlot,
				NodeID:           binding.NodeID,
				OutputKey:        binding.OutputKey,
				Filename:         output.Name,
				DownloadURL:      downloadURL,
				ExpectedMimeType: binding.ExpectedMimeType,
			})
		}
	}
	return locators
}

func v2OutputMatchesBinding(capabilityContract string, binding externalexec.ComfyOutputBinding, output v2OutputItem) bool {
	if strings.TrimSpace(output.NodeID) != strings.TrimSpace(binding.NodeID) {
		return false
	}
	bindingKey := strings.ToLower(strings.TrimSpace(binding.OutputKey))
	if outKey := strings.ToLower(strings.TrimSpace(output.OutputKey)); outKey != "" && bindingKey != "" && outKey != bindingKey {
		return false
	}
	outType := strings.ToLower(strings.TrimSpace(output.Type))
	genericType := outType == "" || outType == "output" || outType == "file" || outType == "media"
	if strings.TrimSpace(capabilityContract) == aicapabilities.VideoGenerate {
		if outType == "audio" {
			return false
		}
		switch bindingKey {
		case "videos":
			return genericType || outType == "video" || outType == "videos"
		case "gifs":
			return genericType || outType == "gif" || outType == "gifs" || outType == "video" || outType == "videos" || outType == "image" || outType == "images" || outType == "webp" || outType == "animation" || outType == "animated_image"
		case "images", "":
			return genericType || outType == "image" || outType == "images" || outType == "gif" || outType == "gifs" || outType == "webp" || outType == "video" || outType == "videos" || outType == "animation" || outType == "animated_image"
		default:
			return false
		}
	}
	if bindingKey != "" && bindingKey != "images" {
		return false
	}
	return genericType || outType == "image" || outType == "images"
}

func resolveV2IdempotencyKey(cap *externalexec.MediaJobCapture) string {
	if cap == nil {
		return ""
	}
	if key := strings.TrimSpace(cap.IdempotencyKey); key != "" {
		return key
	}
	if jobID := strings.TrimSpace(cap.JobID); jobID != "" {
		return "nimi-job-" + jobID
	}
	return ""
}

func extractV2JobID(body []byte) (string, error) {
	var parsed struct {
		ID    string `json:"id"`
		JobID string `json:"job_id"`
		Data  *struct {
			ID    string `json:"id"`
			JobID string `json:"job_id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", err
	}
	if id := strings.TrimSpace(parsed.ID); id != "" {
		return id, nil
	}
	if id := strings.TrimSpace(parsed.JobID); id != "" {
		return id, nil
	}
	if parsed.Data != nil {
		if id := strings.TrimSpace(parsed.Data.ID); id != "" {
			return id, nil
		}
		if id := strings.TrimSpace(parsed.Data.JobID); id != "" {
			return id, nil
		}
	}
	return "", nil
}

func extractV2AssetRef(body []byte) (string, error) {
	var asset struct {
		ID string `json:"id"`
	}
	err := json.Unmarshal(body, &asset)
	return strings.TrimSpace(asset.ID), err
}

func isIdempotencyKeyReuseBody(body []byte) bool {
	if len(bytes.TrimSpace(body)) == 0 {
		return false
	}
	var parsed struct {
		Code    string `json:"code"`
		Type    string `json:"type"`
		Detail  string `json:"detail"`
		Message string `json:"message"`
		Error   any    `json:"error"`
	}
	if json.Unmarshal(body, &parsed) == nil {
		candidates := []string{parsed.Code, parsed.Type, parsed.Detail, parsed.Message}
		switch errVal := parsed.Error.(type) {
		case string:
			candidates = append(candidates, errVal)
		case map[string]any:
			for _, k := range []string{"code", "type", "detail", "message"} {
				if s, ok := errVal[k].(string); ok {
					candidates = append(candidates, s)
				}
			}
		}
		for _, c := range candidates {
			if strings.Contains(strings.ToLower(c), "idempotency_key_reuse") {
				return true
			}
		}
	}
	return strings.Contains(strings.ToLower(string(body)), "idempotency_key_reuse")
}

func resolveV2DownloadURL(baseURL, raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			grpcerr.ReasonOptions{Message: "Comfy API v2 output locator is missing download_url"},
		)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			grpcerr.ReasonOptions{Message: "Comfy API v2 output download_url is invalid"},
		)
	}
	if parsed.IsAbs() {
		return parsed.String(), nil
	}
	baseParsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || baseParsed.Host == "" {
		return "", grpcerr.WithReasonCodeOptions(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			grpcerr.ReasonOptions{Message: "invalid external executor base endpoint"},
		)
	}
	if !strings.HasPrefix(trimmed, "/") {
		baseCopy := *baseParsed
		if !strings.HasSuffix(baseCopy.Path, "/") {
			baseCopy.Path += "/"
		}
		return baseCopy.ResolveReference(parsed).String(), nil
	}
	return baseParsed.ResolveReference(parsed).String(), nil
}

func joinOriginPathWithQuery(baseURL string, pathAndQuery string) (string, error) {
	pathPart, queryPart, hasQuery := strings.Cut(pathAndQuery, "?")
	full, err := joinOriginPath(baseURL, pathPart)
	if err != nil {
		return "", err
	}
	if hasQuery {
		return full + "?" + queryPart, nil
	}
	return full, nil
}
