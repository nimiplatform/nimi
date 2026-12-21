package comfyui

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

const (
	defaultServerProbeTimeout       = 10 * time.Second
	defaultServerRequestTimeout     = 30 * time.Second
	defaultServerUploadTimeout      = 2 * time.Minute
	defaultServerDownloadTimeout    = 5 * time.Minute
	defaultServerCancelTimeout      = 10 * time.Second
	defaultServerWSHandshakeTimeout = 10 * time.Second
	defaultServerObjectInfoCacheTTL = 30 * time.Second
	defaultServerHistoryPollPeriod  = 500 * time.Millisecond
	defaultServerWSFallbackPoll     = 2 * time.Second
	defaultServerSessionIdleTTL     = 60 * time.Second
	maxObjectInfoCacheEntries       = 64
	maxObjectInfoBodyBytes          = 64 * 1024 * 1024
	maxHistoryBodyBytes             = 16 * 1024 * 1024
	maxPromptResponseBytes          = 4 * 1024 * 1024
	wsEventBufferCapacity           = 256
)

// ServerOptions configures optional timeouts, cache TTLs, polling intervals,
// and transport overrides for ServerAdapter (primarily for deterministic tests).
type ServerOptions struct {
	ClientOptions       externalexec.ClientOptions
	ProbeTimeout        time.Duration
	RequestTimeout      time.Duration
	UploadTimeout       time.Duration
	DownloadTimeout     time.Duration
	CancelTimeout       time.Duration
	WSHandshakeTimeout  time.Duration
	ObjectInfoCacheTTL  time.Duration
	HistoryPollInterval time.Duration
	WSFallbackPoll      time.Duration
	SessionIdleTTL      time.Duration
	MaxArtifactBytes    int64
	Now                 func() time.Time
}

type objectInfoCacheKey struct {
	origin     string
	generation uint64
}

type objectInfoCacheEntry struct {
	classes   map[string]struct{}
	fetchedAt time.Time
}

type wsEvent struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

type wsSession struct {
	conn      *websocket.Conn
	events    chan wsEvent
	hintCh    chan struct{}
	closed    chan struct{}
	closeOnce sync.Once
	idleTimer *time.Timer
}

func newWSSession(conn *websocket.Conn, idleTTL time.Duration, onExpire func()) *wsSession {
	s := &wsSession{
		conn:   conn,
		events: make(chan wsEvent, wsEventBufferCapacity),
		hintCh: make(chan struct{}, 1),
		closed: make(chan struct{}),
	}
	if idleTTL > 0 && onExpire != nil {
		s.idleTimer = time.AfterFunc(idleTTL, onExpire)
	}
	go s.readLoop()
	return s
}

func (s *wsSession) stopIdleTimer() {
	if s != nil && s.idleTimer != nil {
		s.idleTimer.Stop()
	}
}

func (s *wsSession) Close() {
	if s == nil {
		return
	}
	s.closeOnce.Do(func() {
		s.stopIdleTimer()
		_ = s.conn.Close()
	})
}

func (s *wsSession) readLoop() {
	defer close(s.closed)
	for {
		msgType, payload, err := s.conn.ReadMessage()
		if err != nil {
			return
		}
		if msgType != websocket.TextMessage {
			// ComfyUI emits binary preview frames during sampling; ignore them.
			continue
		}
		var evt wsEvent
		if err := json.Unmarshal(payload, &evt); err != nil {
			continue
		}
		switch evt.Type {
		case "execution_success", "execution_error", "execution_interrupted":
			select {
			case s.hintCh <- struct{}{}:
			default:
			}
		case "executing":
			var data struct {
				Node *string `json:"node"`
			}
			if json.Unmarshal(evt.Data, &data) == nil && data.Node == nil {
				select {
				case s.hintCh <- struct{}{}:
				default:
				}
			}
		}
		select {
		case s.events <- evt:
		default:
			// Drop oldest buffered progress event if consumer is slower than sampling burst.
			select {
			case <-s.events:
			default:
			}
			select {
			case s.events <- evt:
			default:
			}
		}
	}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// ServerAdapter implements EndpointInspector and MediaJobExecutor for native
// ComfyUI Server (comfyui_server) endpoints.
type ServerAdapter struct {
	clientOpts          externalexec.ClientOptions
	transportPool       *externalexec.PinnedClientPool
	probeTimeout        time.Duration
	requestTimeout      time.Duration
	uploadTimeout       time.Duration
	downloadTimeout     time.Duration
	cancelTimeout       time.Duration
	wsHandshakeTimeout  time.Duration
	objectInfoCacheTTL  time.Duration
	historyPollInterval time.Duration
	wsFallbackPoll      time.Duration
	sessionIdleTTL      time.Duration
	maxArtifactBytes    int64
	now                 func() time.Time

	cacheMu         sync.Mutex
	objectInfoCache map[objectInfoCacheKey]objectInfoCacheEntry

	sessionsMu sync.Mutex
	sessions   map[string]*wsSession
}

var (
	_ externalexec.EndpointInspector = (*ServerAdapter)(nil)
	_ externalexec.MediaJobExecutor  = (*ServerAdapter)(nil)
)

// NewServerAdapter constructs a production native ComfyUI Server adapter.
func NewServerAdapter() *ServerAdapter {
	return NewServerAdapterWithOptions(ServerOptions{})
}

// NewServerAdapterWithOptions constructs a native ComfyUI Server adapter with
// custom timeouts, cache TTLs, or transport overrides.
func NewServerAdapterWithOptions(opts ServerOptions) *ServerAdapter {
	a := &ServerAdapter{
		clientOpts:          opts.ClientOptions,
		probeTimeout:        opts.ProbeTimeout,
		requestTimeout:      opts.RequestTimeout,
		uploadTimeout:       opts.UploadTimeout,
		downloadTimeout:     opts.DownloadTimeout,
		cancelTimeout:       opts.CancelTimeout,
		wsHandshakeTimeout:  opts.WSHandshakeTimeout,
		objectInfoCacheTTL:  opts.ObjectInfoCacheTTL,
		historyPollInterval: opts.HistoryPollInterval,
		wsFallbackPoll:      opts.WSFallbackPoll,
		sessionIdleTTL:      opts.SessionIdleTTL,
		maxArtifactBytes:    opts.MaxArtifactBytes,
		now:                 opts.Now,
		objectInfoCache:     make(map[objectInfoCacheKey]objectInfoCacheEntry),
		sessions:            make(map[string]*wsSession),
	}
	if a.probeTimeout <= 0 {
		a.probeTimeout = defaultServerProbeTimeout
	}
	if a.requestTimeout <= 0 {
		a.requestTimeout = defaultServerRequestTimeout
	}
	if a.uploadTimeout <= 0 {
		a.uploadTimeout = defaultServerUploadTimeout
	}
	if a.downloadTimeout <= 0 {
		a.downloadTimeout = defaultServerDownloadTimeout
	}
	if a.cancelTimeout <= 0 {
		a.cancelTimeout = defaultServerCancelTimeout
	}
	if a.wsHandshakeTimeout <= 0 {
		a.wsHandshakeTimeout = defaultServerWSHandshakeTimeout
	}
	if a.objectInfoCacheTTL <= 0 {
		a.objectInfoCacheTTL = defaultServerObjectInfoCacheTTL
	}
	if a.historyPollInterval <= 0 {
		a.historyPollInterval = defaultServerHistoryPollPeriod
	}
	if a.wsFallbackPoll <= 0 {
		a.wsFallbackPoll = defaultServerWSFallbackPoll
	}
	if a.sessionIdleTTL <= 0 {
		a.sessionIdleTTL = defaultServerSessionIdleTTL
	}
	if a.now == nil {
		a.now = func() time.Time { return time.Now().UTC() }
	}
	a.transportPool = externalexec.NewPinnedClientPool(a.clientOpts, 0, 0, a.now)
	return a
}

func (a *ServerAdapter) newPinnedClient(ctx context.Context, ep externalexec.ResolvedEndpoint, timeout time.Duration) (*http.Client, error) {
	if a.transportPool != nil {
		return a.transportPool.Client(ctx, ep.Locality, ep.BaseURL, timeout)
	}
	return externalexec.NewPinnedClientWithOptions(ctx, ep.Locality, ep.BaseURL, timeout, a.clientOpts)
}

// Close terminates any unclaimed live WebSocket sessions and closes idle pooled connections.
func (a *ServerAdapter) Close() {
	if a == nil {
		return
	}
	if a.transportPool != nil {
		a.transportPool.CloseIdleConnections()
	}
	a.sessionsMu.Lock()
	sessions := a.sessions
	a.sessions = make(map[string]*wsSession)
	a.sessionsMu.Unlock()
	for _, s := range sessions {
		s.Close()
	}
}

// Kind returns externalexec.AdapterComfyUIServer.
func (a *ServerAdapter) Kind() externalexec.AdapterKind {
	return externalexec.AdapterComfyUIServer
}

// SupportedUploadMediaKinds returns the honest media kinds uploadable via
// native ComfyUI Server POST /upload/image (image only).
func (a *ServerAdapter) SupportedUploadMediaKinds() []mediacustody.MediaKind {
	return externalexec.AdapterComfyUIServer.SupportedUploadMediaKinds()
}

// CheckEndpoint probes GET /system_stats (falling back to GET /object_info on
// 404) using a DNS-pinned client and reports reachability, version, and devices
// without ever leaking BaseURL, raw IPs, or Bearer credentials.
func (a *ServerAdapter) CheckEndpoint(ctx context.Context, ep externalexec.ResolvedEndpoint) (externalexec.EndpointHealth, error) {
	started := a.now()
	client, err := a.newPinnedClient(ctx, ep, a.probeTimeout)
	if err != nil {
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfyui_server health probe")
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, wrapped
	}

	statsURL, err := joinOriginPath(ep.BaseURL, "/system_stats")
	if err != nil {
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			Detail:     "invalid external executor base endpoint",
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, statsURL, nil)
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
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfyui_server health probe")
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, wrapped
	}
	bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	_ = resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		// Some minimal ComfyUI wrappers omit /system_stats; fall back to /object_info.
		return a.probeObjectInfoFallback(ctx, client, ep, started)
	}
	if resp.StatusCode != http.StatusOK {
		_, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, nil
	}

	var parsed struct {
		System *struct {
			ComfyUIVersion string `json:"comfyui_version"`
			OS             string `json:"os"`
		} `json:"system"`
		Devices []struct {
			Name string `json:"name"`
			Type string `json:"type"`
		} `json:"devices"`
	}
	if err := json.Unmarshal(bodyBytes, &parsed); err != nil || parsed.System == nil {
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			Detail:     "endpoint /system_stats did not return a valid ComfyUI system object",
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, nil
	}

	version := strings.TrimSpace(parsed.System.ComfyUIVersion)
	if version == "" {
		version = "comfyui"
	}
	detail := "ComfyUI server reachable"
	if len(parsed.Devices) > 0 {
		types := make([]string, 0, len(parsed.Devices))
		seen := make(map[string]struct{}, len(parsed.Devices))
		for _, d := range parsed.Devices {
			dt := strings.TrimSpace(d.Type)
			if dt == "" {
				dt = "device"
			}
			if _, ok := seen[dt]; !ok {
				seen[dt] = struct{}{}
				types = append(types, dt)
			}
		}
		sort.Strings(types)
		detail = fmt.Sprintf("ComfyUI server reachable (%d device(s): %s)", len(parsed.Devices), strings.Join(types, ", "))
	}

	return externalexec.EndpointHealth{
		OK:            true,
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		Detail:        detail,
		ServerVersion: version,
		LatencyMs:     a.now().Sub(started).Milliseconds(),
		CheckedAt:     a.now(),
	}, nil
}

func (a *ServerAdapter) probeObjectInfoFallback(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	started time.Time,
) (externalexec.EndpointHealth, error) {
	infoURL, err := joinOriginPath(ep.BaseURL, "/object_info")
	if err != nil {
		return externalexec.EndpointHealth{OK: false, ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, infoURL, nil)
	if err != nil {
		return externalexec.EndpointHealth{OK: false, ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_INTERNAL}, err
	}
	if err := applyEndpointAuth(req, ep); err != nil {
		return externalexec.EndpointHealth{OK: false, ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfyui_server object_info probe")
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, wrapped
	}
	bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, maxObjectInfoBodyBytes))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, nil
	}
	if readErr != nil {
		_, reason, detail, wrapped := sanitizeTransportError(readErr, "comfyui_server object_info probe")
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: reason,
			Detail:     detail,
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, wrapped
	}
	var nodesObj map[string]json.RawMessage
	if err := json.Unmarshal(bodyBytes, &nodesObj); err != nil || nodesObj == nil {
		return externalexec.EndpointHealth{
			OK:         false,
			ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			Detail:     "endpoint /object_info did not return a valid ComfyUI JSON object",
			LatencyMs:  a.now().Sub(started).Milliseconds(),
			CheckedAt:  a.now(),
		}, nil
	}
	return externalexec.EndpointHealth{
		OK:            true,
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		Detail:        "ComfyUI server reachable via /object_info",
		ServerVersion: "comfyui",
		LatencyMs:     a.now().Sub(started).Milliseconds(),
		CheckedAt:     a.now(),
	}, nil
}

// DiscoverTargets returns an empty slice because ComfyUI targets are imported
// explicitly via Home's ExternalTarget management store.
func (a *ServerAdapter) DiscoverTargets(_ context.Context, _ externalexec.ResolvedEndpoint, _ string) ([]externalexec.DiscoveredTarget, error) {
	return []externalexec.DiscoveredTarget{}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// SubmitMediaJob executes pre-dispatch validation, /object_info node preflight,
// optional input.image upload (/upload/image with subfolder=nimi/<job_id>),
// WS-before-POST connection (WS /ws?clientId=<uuid>), POST /prompt (client_id),
// mandatory prompt_id receipt persistence BEFORE node_errors evaluation, and
// targeted cancellation if node_errors affect required output branches.
func (a *ServerAdapter) SubmitMediaJob(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
) (externalexec.ExternalJobReceipt, error) {
	notDispatched := externalexec.ExternalJobReceipt{
		IdempotencyKey:    safeCaptureIdempotencyKey(cap),
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED,
	}

	// 1. Validate capture & reject undeclared or unsupported media BEFORE any network I/O.
	if err := ValidateMediaJobCaptureForAdapter(cap, externalexec.AdapterComfyUIServer); err != nil {
		return notDispatched, err
	}

	// 2. Validate endpoint & construct DNS-pinned HTTP client before dispatch.
	client, err := a.newPinnedClient(ctx, ep, a.requestTimeout)
	if err != nil {
		return notDispatched, err
	}

	// 3. Preflight required_node_classes against GET /object_info (short-TTL cache).
	// Always include classes extracted directly from FrozenAPIPromptJSON so a
	// stale or incomplete RequiredNodeClasses slice can never bypass preflight.
	extractedClasses, extractErr := ExtractRequiredNodeClasses(cap.FrozenAPIPromptJSON)
	if extractErr != nil {
		return notDispatched, grpcerr.WrapWithReasonCode(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			extractErr,
			grpcerr.ReasonOptions{Message: "failed extracting required ComfyUI node classes"},
		)
	}
	requiredClasses := mergeDistinctClasses(extractedClasses, cap.RequiredNodeClasses)
	if err := a.preflightNodeClasses(ctx, client, ep, requiredClasses); err != nil {
		return notDispatched, err
	}

	// 4. Upload authorized input.image artifacts to POST /upload/image and inject
	// returned <subfolder>/<name> (or <name>) into a deep copy of the frozen graph.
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
			imageValue, uploadErr := a.uploadInputImage(ctx, uploadClient, ep, cap, art)
			if uploadErr != nil {
				return notDispatched, uploadErr
			}
			uploadedRefs[slot.String()] = imageValue
		}
		injected, injectErr := InjectUploadedImageRefs(cap.FrozenAPIPromptJSON, cap.InputBindings, uploadedRefs, externalexec.AdapterComfyUIServer)
		if injectErr != nil {
			return notDispatched, injectErr
		}
		effectivePromptJSON = injected
	}

	// 5. Connect WS /ws?clientId=<uuid> (camelCase clientId!) BEFORE POST /prompt.
	clientID := uuid.NewString()
	session, err := a.dialWebSocket(ctx, ep, clientID)
	if err != nil {
		return notDispatched, err
	}
	a.storeSession(clientID, session)

	// 6. Prepare POST /prompt with snake_case client_id and raw frozen JSON graph
	// (preserving exact 64-bit integer precision over the wire).
	promptURL, err := joinOriginPath(ep.BaseURL, "/prompt")
	if err != nil {
		a.dropSession(clientID)
		return notDispatched, err
	}
	promptPayload, err := json.Marshal(struct {
		Prompt   json.RawMessage `json:"prompt"`
		ClientID string          `json:"client_id"`
	}{
		Prompt:   json.RawMessage(effectivePromptJSON),
		ClientID: clientID,
	})
	if err != nil {
		a.dropSession(clientID)
		return notDispatched, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			err,
			grpcerr.ReasonOptions{Message: "failed to encode ComfyUI /prompt payload"},
		)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, promptURL, bytes.NewReader(promptPayload))
	if err != nil {
		a.dropSession(clientID)
		return notDispatched, err
	}
	// Disable automatic net/http.Transport replay on POST /prompt so a lost
	// response over a pooled connection never silently submits twice.
	req.GetBody = nil
	req.Header.Set("Content-Type", "application/json")
	if err := applyEndpointAuth(req, ep); err != nil {
		a.dropSession(clientID)
		return notDispatched, err
	}

	// 7. Persist intent inside the create handoff, after final admission.
	resp, doErr := client.Do(externalexec.WithDispatchIntent(req, cap.OnDispatchPossible))
	if doErr != nil {
		a.dropSession(clientID)
		if denied := externalexec.OutboundDenial(doErr); denied != nil {
			return notDispatched, denied
		}
		grpcCode, reason, detail, _ := sanitizeTransportError(doErr, "comfyui_server /prompt submission")
		unknownReceipt := externalexec.ExternalJobReceipt{
			ClientID:          clientID,
			IdempotencyKey:    cap.IdempotencyKey,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			SubmittedAt:       a.now(),
			ObservationIssue:  reasonCodePtr(reason),
			Detail:            detail,
		}
		subErr := &SubmissionError{
			Outcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			ReasonCode: reason,
			Detail:     detail,
		}
		return unknownReceipt, grpcerr.WrapWithReasonCode(grpcCode, reason, subErr, grpcerr.ReasonOptions{Message: detail})
	}
	defer func() { _ = resp.Body.Close() }()

	respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxPromptResponseBytes))
	if readErr != nil {
		a.dropSession(clientID)
		reason := runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE
		detail := "failed reading ComfyUI /prompt response after dispatch"
		unknownReceipt := externalexec.ExternalJobReceipt{
			ClientID:          clientID,
			IdempotencyKey:    cap.IdempotencyKey,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			SubmittedAt:       a.now(),
			ObservationIssue:  reasonCodePtr(reason),
			Detail:            detail,
		}
		subErr := &SubmissionError{
			Outcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
			ReasonCode: reason,
			Detail:     detail,
		}
		return unknownReceipt, grpcerr.WrapWithReasonCode(codes.Unavailable, reason, subErr, grpcerr.ReasonOptions{Message: detail})
	}

	var parsed struct {
		PromptID   string         `json:"prompt_id"`
		NodeErrors map[string]any `json:"node_errors"`
		Error      any            `json:"error"`
	}
	parseErr := json.Unmarshal(respBody, &parsed)
	promptID := strings.TrimSpace(parsed.PromptID)

	// If ComfyUI rejected without assigning a prompt_id, classify honestly.
	if promptID == "" {
		a.dropSession(clientID)
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			reason := runtimev1.ReasonCode_AI_OUTPUT_INVALID
			detail := "ComfyUI /prompt response omitted prompt_id"
			if parseErr != nil {
				detail = "ComfyUI /prompt returned malformed JSON after dispatch"
			}
			unknownReceipt := externalexec.ExternalJobReceipt{
				ClientID:          clientID,
				IdempotencyKey:    cap.IdempotencyKey,
				SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
				SubmittedAt:       a.now(),
				ObservationIssue:  reasonCodePtr(reason),
				Detail:            detail,
			}
			subErr := &SubmissionError{
				Outcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
				ReasonCode: reason,
				Detail:     detail,
			}
			return unknownReceipt, grpcerr.WrapWithReasonCode(codes.Unavailable, reason, subErr, grpcerr.ReasonOptions{Message: detail})
		}
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		if resp.StatusCode == http.StatusBadGateway || resp.StatusCode == http.StatusGatewayTimeout {
			unknownReceipt := externalexec.ExternalJobReceipt{
				ClientID:          clientID,
				IdempotencyKey:    cap.IdempotencyKey,
				SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
				SubmittedAt:       a.now(),
				ObservationIssue:  reasonCodePtr(reason),
				Detail:            detail,
			}
			subErr := &SubmissionError{
				Outcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_UNKNOWN,
				ReasonCode: reason,
				Detail:     detail,
			}
			return unknownReceipt, grpcerr.WrapWithReasonCode(grpcCode, reason, subErr, grpcerr.ReasonOptions{Message: detail})
		}
		if len(parsed.NodeErrors) > 0 {
			keys := sortedMapKeys(parsed.NodeErrors)
			detail = fmt.Sprintf("ComfyUI rejected workflow due to node_errors on node(s): %s", strings.Join(keys, ", "))
		}
		rejectedReceipt := externalexec.ExternalJobReceipt{
			ClientID:          clientID,
			IdempotencyKey:    cap.IdempotencyKey,
			SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED,
			SubmittedAt:       a.now(),
			NodeErrors:        parsed.NodeErrors,
			Detail:            detail,
		}
		subErr := &SubmissionError{
			Outcome:    runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_REJECTED,
			ReasonCode: reason,
			Detail:     detail,
		}
		return rejectedReceipt, grpcerr.WrapWithReasonCode(grpcCode, reason, subErr, grpcerr.ReasonOptions{Message: detail})
	}

	// CRITICAL INVARIANT (V03 / R06):
	// ComfyUI accepted prompt_id into its queue. Persist/report the accepted
	// prompt_id receipt FIRST via cap.OnReceiptAccepted BEFORE evaluating whether
	// node_errors affect bound required output branches.
	receipt := externalexec.ExternalJobReceipt{
		RemoteJobID:       promptID,
		ClientID:          clientID,
		IdempotencyKey:    cap.IdempotencyKey,
		SubmissionOutcome: runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_ACCEPTED,
		SubmittedAt:       a.now(),
		NodeErrors:        parsed.NodeErrors,
	}

	var persistErr error
	if cap.OnReceiptAccepted != nil {
		persistErr = cap.OnReceiptAccepted(receipt)
	}

	// NOW evaluate node_errors against bound required output nodes and ancestors.
	if len(parsed.NodeErrors) > 0 {
		impacted, impactErr := ImpactedRequiredNodeErrors(effectivePromptJSON, cap.OutputBindings, parsed.NodeErrors)
		if impactErr != nil || len(impacted) > 0 {
			a.dropSession(clientID)
			// This is a new request even though the prompt was already accepted.
			cancelCtx, cancelFn := context.WithTimeout(context.WithoutCancel(ctx), a.cancelTimeout)
			_, _ = a.CancelMediaJob(cancelCtx, ep, cap, receipt)
			cancelFn()

			msg := "ComfyUI /prompt reported node_errors affecting required output branch"
			if len(impacted) > 0 {
				msg = fmt.Sprintf("ComfyUI /prompt node_errors impacted required output branch node(s): %s", strings.Join(impacted, ", "))
			}
			receipt.Detail = msg
			return receipt, grpcerr.WithReasonCodeOptions(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
				grpcerr.ReasonOptions{Message: msg},
			)
		}
	}

	if persistErr != nil {
		return receipt, persistErr
	}
	return receipt, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// ObserveMediaJob tracks live ComfyUI WebSocket progress events when available
// and ALWAYS uses GET /history/{prompt_id} as sole terminal state authority,
// seamlessly falling back to /history/{prompt_id} polling on WS disconnect or
// Runtime restart resume.
func (a *ServerAdapter) ObserveMediaJob(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	receipt externalexec.ExternalJobReceipt,
	onProgress externalexec.ProgressFunc,
) (externalexec.ExternalJobObservation, error) {
	promptID := strings.TrimSpace(receipt.RemoteJobID)
	if promptID == "" {
		return externalexec.ExternalJobObservation{}, grpcerr.WithReasonCodeOptions(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND,
			grpcerr.ReasonOptions{Message: "remote ComfyUI prompt_id is required for observation"},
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

	session := a.takeSession(receipt.ClientID)
	if session != nil {
		defer session.Close()
	}

	// If resuming without a live WS session (e.g. after Runtime restart), check
	// authoritative /history/{prompt_id} immediately before entering polling.
	if session == nil {
		obs, terminal, qErr := a.queryHistory(ctx, client, ep, cap, promptID)
		if qErr != nil {
			if isFatalObserveError(qErr) {
				return externalexec.ExternalJobObservation{}, qErr
			}
		} else if terminal {
			return obs, nil
		}
	}

	// Phase 1: Consume live WS progress while session is alive, never treating
	// WS messages as terminal proof without confirming via GET /history/{prompt_id}.
	if session != nil {
		fallbackTicker := time.NewTicker(a.wsFallbackPoll)
		defer fallbackTicker.Stop()

		wsOpen := true
		for wsOpen {
			select {
			case <-ctx.Done():
				_, _, _, wrapped := sanitizeTransportError(ctx.Err(), "comfyui_server job observation")
				return externalexec.ExternalJobObservation{}, wrapped

			case evt := <-session.events:
				shouldCheckHistory := a.handleWSEvent(promptID, evt, onProgress)
				if shouldCheckHistory {
					obs, terminal, qErr := a.queryHistory(ctx, client, ep, cap, promptID)
					if qErr != nil && isFatalObserveError(qErr) {
						return externalexec.ExternalJobObservation{}, qErr
					}
					if qErr == nil && terminal {
						return obs, nil
					}
				}

			case <-session.hintCh:
				drainBufferedWSEvents(promptID, session, a, onProgress)
				obs, terminal, qErr := a.queryHistory(ctx, client, ep, cap, promptID)
				if qErr != nil && isFatalObserveError(qErr) {
					return externalexec.ExternalJobObservation{}, qErr
				}
				if qErr == nil && terminal {
					return obs, nil
				}

			case <-fallbackTicker.C:
				drainBufferedWSEvents(promptID, session, a, onProgress)
				obs, terminal, qErr := a.queryHistory(ctx, client, ep, cap, promptID)
				if qErr != nil && isFatalObserveError(qErr) {
					return externalexec.ExternalJobObservation{}, qErr
				}
				if qErr == nil && terminal {
					return obs, nil
				}

			case <-session.closed:
				// Drain any remaining buffered progress events before transitioning
				// to authoritative /history/{prompt_id} polling.
				drainBufferedWSEvents(promptID, session, a, onProgress)
				wsOpen = false
			}
		}
	}

	// Phase 2: Authoritative /history/{prompt_id} polling fallback (after WS
	// disconnect or when observing a resumed job without an active WS session).
	obs, terminal, qErr := a.queryHistory(ctx, client, ep, cap, promptID)
	if qErr != nil && isFatalObserveError(qErr) {
		return externalexec.ExternalJobObservation{}, qErr
	}
	if qErr == nil && terminal {
		return obs, nil
	}

	pollTicker := time.NewTicker(a.historyPollInterval)
	defer pollTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			_, _, _, wrapped := sanitizeTransportError(ctx.Err(), "comfyui_server history polling")
			return externalexec.ExternalJobObservation{}, wrapped
		case <-pollTicker.C:
			obs, terminal, qErr := a.queryHistory(ctx, client, ep, cap, promptID)
			if qErr != nil {
				if isFatalObserveError(qErr) {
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
// CancelMediaJob calls ComfyUI's atomic targeted POST /api/jobs/{prompt_id}/cancel.
// When an older ComfyUI server returns HTTP 404 (or 405/501), it honestly reports
// SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED and NEVER invokes global /interrupt or /queue.
func (a *ServerAdapter) CancelMediaJob(
	ctx context.Context,
	ep externalexec.ResolvedEndpoint,
	_ *externalexec.MediaJobCapture,
	receipt externalexec.ExternalJobReceipt,
) (externalexec.ExternalCancelOutcome, error) {
	if receipt.ClientID != "" {
		a.dropSession(receipt.ClientID)
	}
	if receipt.SubmissionOutcome == runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_NOT_DISPATCHED,
			ReasonCode:  runtimev1.ReasonCode_ACTION_EXECUTED,
			Detail:      "ComfyUI job was not dispatched",
		}, nil
	}
	promptID := strings.TrimSpace(receipt.RemoteJobID)
	if promptID == "" {
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND,
			Detail:      "no remote ComfyUI prompt_id available to cancel",
		}, nil
	}

	client, err := a.newPinnedClient(ctx, ep, a.cancelTimeout)
	if err != nil {
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfyui_server cancel")
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  reason,
			Detail:      detail,
		}, wrapped
	}

	cancelURL, err := joinOriginPath(ep.BaseURL, "/api/jobs/"+url.PathEscape(promptID)+"/cancel")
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
		_, reason, detail, wrapped := sanitizeTransportError(err, "comfyui_server atomic cancel")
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
		var result struct {
			Cancelled *bool `json:"cancelled"`
		}
		unconfirmed := externalexec.ExternalCancelOutcome{StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED, ReasonCode: runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_CANCELLABLE, Detail: "ComfyUI has not confirmed that the original job stopped"}
		if json.Unmarshal(bodyBytes, &result) != nil || result.Cancelled == nil {
			return unconfirmed, nil
		}
		// A true response means that an interrupt was issued or a pending item
		// was removed. A running sampler can still be finishing its current step.
		read, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(cancelURL, "/cancel"), nil)
		if err != nil {
			return unconfirmed, err
		}
		if err = applyEndpointAuth(read, ep); err != nil {
			return unconfirmed, err
		}
		snapshot, err := client.Do(read)
		if err != nil {
			_, _, _, safeErr := sanitizeTransportError(err, "observe ComfyUI cancellation")
			return unconfirmed, safeErr
		}
		defer func() { _ = snapshot.Body.Close() }()
		var current struct {
			ID     string `json:"id"`
			Status string `json:"status"`
			Error  string `json:"error"`
		}
		if json.NewDecoder(io.LimitReader(snapshot.Body, maxHistoryBodyBytes)).Decode(&current) != nil {
			return unconfirmed, nil
		}
		stopped := snapshot.StatusCode == http.StatusOK && current.ID == promptID && current.Status == "cancelled"
		removed := *result.Cancelled && snapshot.StatusCode == http.StatusNotFound && current.Error == "Job not found"
		if !stopped && !removed {
			return unconfirmed, nil
		}
		return externalexec.ExternalCancelOutcome{StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_CONFIRMED, ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED, Detail: "original ComfyUI job is canceled or dequeued"}, nil

	case http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusNotImplemented:
		// Older ComfyUI without POST /api/jobs/{id}/cancel: honestly report
		// UNCONFIRMED and NEVER fall back to global /interrupt or /queue.
		return externalexec.ExternalCancelOutcome{
			StopOutcome: runtimev1.ScenarioJobStopOutcome_SCENARIO_JOB_STOP_OUTCOME_UNCONFIRMED,
			ReasonCode:  runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_CANCELLABLE,
			Detail:      "ComfyUI server does not support atomic job cancellation; global /interrupt was not called",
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
// CollectMediaArtifacts downloads every bound output from GET /view, validates
// image magic bytes, non-empty size, byte budget, and required output count,
// and streams each artifact into sink.
func (a *ServerAdapter) CollectMediaArtifacts(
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

	client, err := a.newPinnedClient(ctx, ep, a.downloadTimeout)
	if err != nil {
		return nil, err
	}

	viewBaseURL, err := joinOriginPath(ep.BaseURL, "/view")
	if err != nil {
		return nil, err
	}

	collected := make([]externalexec.CollectedArtifact, 0, len(obs.Outputs))
	for _, loc := range obs.Outputs {
		filename := strings.TrimSpace(loc.Filename)
		if filename == "" {
			return nil, grpcerr.WithReasonCodeOptions(
				codes.Internal,
				runtimev1.ReasonCode_AI_OUTPUT_INVALID,
				grpcerr.ReasonOptions{Message: "ComfyUI output locator is missing filename"},
			)
		}
		fileType := strings.TrimSpace(loc.FileType)
		if fileType == "" {
			fileType = "output"
		}

		q := url.Values{}
		q.Set("filename", filename)
		q.Set("subfolder", loc.Subfolder)
		q.Set("type", fileType)
		targetURL := viewBaseURL + "?" + q.Encode()

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return nil, err
		}
		if err := applyEndpointAuth(req, ep); err != nil {
			return nil, err
		}

		resp, err := client.Do(req)
		if err != nil {
			_, _, _, wrapped := sanitizeTransportError(err, "comfyui_server /view download")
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

func (a *ServerAdapter) preflightNodeClasses(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	requiredClasses []string,
) error {
	if len(requiredClasses) == 0 {
		return nil
	}
	installed, err := a.getInstalledNodeClasses(ctx, client, ep)
	if err != nil {
		return err
	}
	missing := make([]string, 0)
	seenMissing := make(map[string]struct{})
	for _, rawClass := range requiredClasses {
		className := strings.TrimSpace(rawClass)
		if className == "" {
			continue
		}
		if _, ok := installed[className]; !ok {
			if _, dup := seenMissing[className]; !dup {
				seenMissing[className] = struct{}{}
				missing = append(missing, className)
			}
		}
	}
	if len(missing) > 0 {
		sort.Strings(missing)
		missingErr := &MissingNodeClassesError{Missing: missing}
		return grpcerr.WrapWithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_MODEL_NOT_READY,
			missingErr,
			grpcerr.ReasonOptions{Message: missingErr.Error()},
		)
	}
	return nil
}

func (a *ServerAdapter) getInstalledNodeClasses(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
) (map[string]struct{}, error) {
	key := objectInfoCacheKey{
		origin:     strings.TrimRight(strings.TrimSpace(ep.BaseURL), "/"),
		generation: ep.Generation,
	}
	now := a.now()

	a.cacheMu.Lock()
	if entry, ok := a.objectInfoCache[key]; ok && now.Sub(entry.fetchedAt) < a.objectInfoCacheTTL {
		a.cacheMu.Unlock()
		return entry.classes, nil
	}
	a.cacheMu.Unlock()

	infoURL, err := joinOriginPath(ep.BaseURL, "/object_info")
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, infoURL, nil)
	if err != nil {
		return nil, err
	}
	if err := applyEndpointAuth(req, ep); err != nil {
		return nil, err
	}

	resp, err := client.Do(req)
	if err != nil {
		_, _, _, wrapped := sanitizeTransportError(err, "comfyui_server /object_info preflight")
		return nil, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorBodyBytes))
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return nil, grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
	}

	var rawNodes map[string]json.RawMessage
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxObjectInfoBodyBytes)).Decode(&rawNodes); err != nil {
		return nil, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "ComfyUI /object_info returned malformed JSON"},
		)
	}

	classes := make(map[string]struct{}, len(rawNodes))
	for className := range rawNodes {
		classes[className] = struct{}{}
	}

	a.cacheMu.Lock()
	if len(a.objectInfoCache) >= maxObjectInfoCacheEntries {
		for k, v := range a.objectInfoCache {
			if now.Sub(v.fetchedAt) >= a.objectInfoCacheTTL {
				delete(a.objectInfoCache, k)
			}
		}
		if len(a.objectInfoCache) >= maxObjectInfoCacheEntries {
			a.objectInfoCache = make(map[objectInfoCacheKey]objectInfoCacheEntry)
		}
	}
	a.objectInfoCache[key] = objectInfoCacheEntry{
		classes:   classes,
		fetchedAt: a.now(),
	}
	a.cacheMu.Unlock()

	return classes, nil
}

func (a *ServerAdapter) uploadInputImage(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	art externalexec.InputArtifactRef,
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
			grpcerr.ReasonOptions{Message: "failed opening authorized input image artifact"},
		)
	}

	effectiveMime := strings.TrimSpace(mimeType)
	if effectiveMime == "" {
		effectiveMime = strings.TrimSpace(art.MimeType)
	}
	if effectiveMime == "" {
		effectiveMime = "image/png"
	}
	if !strings.HasPrefix(strings.ToLower(effectiveMime), "image/") {
		_ = body.Close()
		return "", aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.DialectSurface,
				Dialect: "comfyui.workflow",
				Field:   strings.TrimSpace(art.LogicalField),
			},
			fmt.Sprintf("comfyui_server /upload/image only supports image media, got %q", effectiveMime),
		)
	}

	uploadURL, err := joinOriginPath(ep.BaseURL, "/upload/image")
	if err != nil {
		_ = body.Close()
		return "", err
	}

	subfolder := "nimi/" + sanitizePathToken(cap.JobID)
	filename := sanitizePathToken(openID) + extensionForImageMime(effectiveMime)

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

		if writeErr = mw.WriteField("subfolder", subfolder); writeErr != nil {
			return
		}
		if writeErr = mw.WriteField("type", "input"); writeErr != nil {
			return
		}
		if writeErr = mw.WriteField("overwrite", "true"); writeErr != nil {
			return
		}
		partHeader := make(textproto.MIMEHeader)
		partHeader.Set("Content-Disposition", fmt.Sprintf(`form-data; name="image"; filename="%s"`, filename))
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

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, uploadURL, pr)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", contentType)
	if err := applyEndpointAuth(req, ep); err != nil {
		return "", err
	}

	resp, err := client.Do(req)
	if err != nil {
		_, _, _, wrapped := sanitizeTransportError(err, "comfyui_server /upload/image")
		return "", wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	respBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
	if readErr != nil {
		_, _, _, wrapped := sanitizeTransportError(readErr, "comfyui_server /upload/image response read")
		return "", wrapped
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return "", grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
	}

	var uploaded struct {
		Name      string `json:"name"`
		Subfolder string `json:"subfolder"`
		Type      string `json:"type"`
	}
	if err := json.Unmarshal(respBytes, &uploaded); err != nil {
		return "", grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "ComfyUI /upload/image returned malformed JSON"},
		)
	}
	name := strings.TrimSpace(uploaded.Name)
	if name == "" {
		return "", grpcerr.WithReasonCodeOptions(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			grpcerr.ReasonOptions{Message: "ComfyUI /upload/image response omitted uploaded image name"},
		)
	}
	return formatComfyLoadImageRef(uploaded.Subfolder, name), nil
}

func formatComfyLoadImageRef(subfolder, name string) string {
	cleanSub := strings.ReplaceAll(strings.TrimSpace(subfolder), "\\", "/")
	cleanSub = strings.Trim(cleanSub, "/")
	cleanName := strings.TrimLeft(strings.ReplaceAll(strings.TrimSpace(name), "\\", "/"), "/")
	if cleanSub != "" {
		return cleanSub + "/" + cleanName
	}
	return cleanName
}

func (a *ServerAdapter) dialWebSocket(ctx context.Context, ep externalexec.ResolvedEndpoint, clientID string) (*wsSession, error) {
	wsURL, err := buildComfyWSURL(ep.BaseURL, clientID)
	if err != nil {
		return nil, err
	}
	dialFn, tlsCfg, err := externalexec.NewPinnedDialContextWithOptions(ctx, ep.Locality, wsURL, true, a.clientOpts)
	if err != nil {
		return nil, err
	}
	headers, err := authHeadersForEndpoint(ep)
	if err != nil {
		return nil, err
	}
	var conn *websocket.Conn
	var resp *http.Response
	if denied := externalexec.DispatchOutbound(ctx, func(handoff func()) {
		dialer := websocket.Dialer{
			NetDialContext: func(step context.Context, network, addr string) (net.Conn, error) {
				handoff()
				return dialFn(step, network, addr)
			},
			TLSClientConfig:  tlsCfg,
			HandshakeTimeout: a.wsHandshakeTimeout,
		}
		conn, resp, err = dialer.DialContext(ctx, wsURL, headers)
	}); denied != nil {
		return nil, denied
	}
	if err != nil {
		if resp != nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorBodyBytes))
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
				return nil, grpcerr.WithReasonCodeOptions(
					codes.Unauthenticated,
					runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
					grpcerr.ReasonOptions{Message: "ComfyUI WebSocket authentication failed"},
				)
			}
		}
		_, _, _, wrapped := sanitizeTransportError(err, "comfyui_server WebSocket dial")
		return nil, wrapped
	}

	var sess *wsSession
	sess = newWSSession(conn, a.sessionIdleTTL, func() {
		a.expireSession(clientID, sess)
	})
	return sess, nil
}

func buildComfyWSURL(baseURL string, clientID string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || parsed.Host == "" {
		return "", grpcerr.WithReasonCodeOptions(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			grpcerr.ReasonOptions{Message: "invalid external executor base endpoint"},
		)
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http":
		parsed.Scheme = "ws"
	case "https":
		parsed.Scheme = "wss"
	default:
		return "", grpcerr.WithReasonCodeOptions(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			grpcerr.ReasonOptions{Message: "unsupported external executor URL scheme"},
		)
	}
	basePath := strings.TrimRight(parsed.Path, "/")
	parsed.Path = basePath + "/ws"
	parsed.RawPath = ""
	q := url.Values{}
	// ComfyUI WebSocket query parameter is camelCase clientId.
	q.Set("clientId", clientID)
	parsed.RawQuery = q.Encode()
	parsed.Fragment = ""
	return parsed.String(), nil
}

func (a *ServerAdapter) storeSession(clientID string, session *wsSession) {
	a.sessionsMu.Lock()
	defer a.sessionsMu.Unlock()
	if prev, ok := a.sessions[clientID]; ok {
		prev.Close()
	}
	a.sessions[clientID] = session
}

func (a *ServerAdapter) takeSession(clientID string) *wsSession {
	if strings.TrimSpace(clientID) == "" {
		return nil
	}
	a.sessionsMu.Lock()
	sess := a.sessions[clientID]
	delete(a.sessions, clientID)
	a.sessionsMu.Unlock()
	if sess != nil {
		sess.stopIdleTimer()
	}
	return sess
}

func (a *ServerAdapter) dropSession(clientID string) {
	if sess := a.takeSession(clientID); sess != nil {
		sess.Close()
	}
}

func (a *ServerAdapter) expireSession(clientID string, expected *wsSession) {
	a.sessionsMu.Lock()
	curr, ok := a.sessions[clientID]
	if ok && curr == expected {
		delete(a.sessions, clientID)
		a.sessionsMu.Unlock()
		expected.Close()
		return
	}
	a.sessionsMu.Unlock()
}

// handleWSEvent translates live ComfyUI WS frames into best-effort progress
// callbacks and reports whether GET /history/{prompt_id} should be queried now.
func (a *ServerAdapter) handleWSEvent(promptID string, evt wsEvent, onProgress externalexec.ProgressFunc) bool {
	switch evt.Type {
	case "executing":
		var data struct {
			Node     *string `json:"node"`
			PromptID string  `json:"prompt_id"`
		}
		if json.Unmarshal(evt.Data, &data) != nil {
			return false
		}
		if data.PromptID != "" && data.PromptID != promptID {
			return false
		}
		if data.Node == nil {
			// ComfyUI signals end of prompt execution; verify via /history/{prompt_id}.
			return true
		}
		if onProgress != nil {
			onProgress(externalexec.ExternalJobProgress{
				Stage:   "executing",
				NodeID:  *data.Node,
				Message: "executing node " + *data.Node,
			})
		}
		return false

	case "progress":
		var data struct {
			Value    int32  `json:"value"`
			Max      int32  `json:"max"`
			PromptID string `json:"prompt_id"`
			Node     string `json:"node"`
		}
		if json.Unmarshal(evt.Data, &data) != nil {
			return false
		}
		if data.PromptID != "" && data.PromptID != promptID {
			return false
		}
		if onProgress != nil {
			var pct int32
			if data.Max > 0 {
				pct = (data.Value * 100) / data.Max
				if pct < 0 {
					pct = 0
				}
				if pct > 100 {
					pct = 100
				}
			}
			onProgress(externalexec.ExternalJobProgress{
				Stage:       "progress",
				NodeID:      data.Node,
				CurrentStep: data.Value,
				TotalSteps:  data.Max,
				Percent:     pct,
				Message:     fmt.Sprintf("step %d/%d", data.Value, data.Max),
			})
		}
		return false

	case "executed":
		var data struct {
			Node     string `json:"node"`
			PromptID string `json:"prompt_id"`
		}
		if json.Unmarshal(evt.Data, &data) != nil {
			return false
		}
		if data.PromptID != "" && data.PromptID != promptID {
			return false
		}
		if onProgress != nil {
			onProgress(externalexec.ExternalJobProgress{
				Stage:   "executed",
				NodeID:  data.Node,
				Message: "executed node " + data.Node,
			})
		}
		return false

	case "execution_success", "execution_error", "execution_interrupted":
		var data struct {
			PromptID string `json:"prompt_id"`
		}
		if json.Unmarshal(evt.Data, &data) == nil && data.PromptID != "" && data.PromptID != promptID {
			return false
		}
		// Never treat WS event as terminal proof; trigger authoritative /history check.
		return true

	default:
		return false
	}
}

func (a *ServerAdapter) queryHistory(
	ctx context.Context,
	client *http.Client,
	ep externalexec.ResolvedEndpoint,
	cap *externalexec.MediaJobCapture,
	promptID string,
) (externalexec.ExternalJobObservation, bool, error) {
	historyURL, err := joinOriginPath(ep.BaseURL, "/history/"+url.PathEscape(promptID))
	if err != nil {
		return externalexec.ExternalJobObservation{}, false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, historyURL, nil)
	if err != nil {
		return externalexec.ExternalJobObservation{}, false, err
	}
	if err := applyEndpointAuth(req, ep); err != nil {
		return externalexec.ExternalJobObservation{}, false, err
	}

	resp, err := client.Do(req)
	if err != nil {
		_, _, _, wrapped := sanitizeTransportError(err, "comfyui_server /history query")
		return externalexec.ExternalJobObservation{}, false, wrapped
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorBodyBytes))
		grpcCode, reason, detail := mapHTTPStatusReason(resp.StatusCode)
		return externalexec.ExternalJobObservation{}, false, grpcerr.WithReasonCodeOptions(grpcCode, reason, grpcerr.ReasonOptions{Message: detail})
	}

	var historyMap map[string]comfyHistoryEntry
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxHistoryBodyBytes)).Decode(&historyMap); err != nil {
		return externalexec.ExternalJobObservation{}, false, grpcerr.WrapWithReasonCode(
			codes.Internal,
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			err,
			grpcerr.ReasonOptions{Message: "ComfyUI /history returned malformed JSON"},
		)
	}

	entry, exists := historyMap[promptID]
	if !exists {
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateRunning,
			ObservedAt: a.now(),
		}, false, nil
	}

	// Inspect execution messages for interrupted / error terminal markers.
	interrupted, execErrDetail := inspectHistoryMessages(entry.Status.Messages)
	statusStr := strings.ToLower(strings.TrimSpace(entry.Status.StatusStr))

	if interrupted || statusStr == "canceled" || statusStr == "cancelled" || statusStr == "interrupted" {
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateCanceled,
			ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED,
			Detail:     "ComfyUI execution was interrupted",
			ObservedAt: a.now(),
		}, true, nil
	}
	if statusStr == "error" || execErrDetail != "" {
		detail := execErrDetail
		if detail == "" {
			detail = "ComfyUI execution failed"
		}
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateFailed,
			ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			Detail:     detail,
			ObservedAt: a.now(),
		}, true, nil
	}

	if statusStr == "running" || statusStr == "pending" || statusStr == "queued" || (!entry.Status.Completed && statusStr != "success" && len(entry.Outputs) == 0) {
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateRunning,
			ObservedAt: a.now(),
		}, false, nil
	}

	locators := extractHistoryOutputs(cap.OutputBindings, entry.Outputs)
	if err := VerifyRequiredOutputLocators(cap.OutputBindings, locators); err != nil {
		return externalexec.ExternalJobObservation{
			State:      externalexec.ExternalJobStateFailed,
			ReasonCode: runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			Detail:     "required ComfyUI output node produced empty outputs",
			ObservedAt: a.now(),
		}, true, nil
	}

	return externalexec.ExternalJobObservation{
		State:      externalexec.ExternalJobStateCompleted,
		Outputs:    locators,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
		ObservedAt: a.now(),
	}, true, nil
}

type comfyHistoryEntry struct {
	Outputs map[string]map[string]json.RawMessage `json:"outputs"`
	Status  struct {
		StatusStr string            `json:"status_str"`
		Completed bool              `json:"completed"`
		Messages  []json.RawMessage `json:"messages"`
	} `json:"status"`
}

type comfyHistoryFileItem struct {
	Filename  string `json:"filename"`
	Subfolder string `json:"subfolder"`
	Type      string `json:"type"`
}

func inspectHistoryMessages(messages []json.RawMessage) (interrupted bool, errDetail string) {
	for _, raw := range messages {
		var tuple []json.RawMessage
		if json.Unmarshal(raw, &tuple) != nil || len(tuple) == 0 {
			continue
		}
		var eventType string
		if json.Unmarshal(tuple[0], &eventType) != nil {
			continue
		}
		switch eventType {
		case "execution_interrupted":
			interrupted = true
		case "execution_error":
			detail := "ComfyUI node execution failed"
			if len(tuple) >= 2 {
				var payload struct {
					NodeID        string `json:"node_id"`
					NodeType      string `json:"node_type"`
					ExceptionType string `json:"exception_type"`
				}
				if json.Unmarshal(tuple[1], &payload) == nil {
					parts := make([]string, 0, 3)
					if strings.TrimSpace(payload.NodeID) != "" {
						parts = append(parts, "node="+strings.TrimSpace(payload.NodeID))
					}
					if strings.TrimSpace(payload.NodeType) != "" {
						parts = append(parts, "type="+strings.TrimSpace(payload.NodeType))
					}
					if strings.TrimSpace(payload.ExceptionType) != "" {
						parts = append(parts, "exception="+strings.TrimSpace(payload.ExceptionType))
					}
					if len(parts) > 0 {
						detail = "ComfyUI node execution failed (" + strings.Join(parts, ", ") + ")"
					}
				}
			}
			errDetail = detail
		}
	}
	return interrupted, errDetail
}

func extractHistoryOutputs(
	bindings []externalexec.ComfyOutputBinding,
	outputs map[string]map[string]json.RawMessage,
) []externalexec.ExternalOutputLocator {
	locators := make([]externalexec.ExternalOutputLocator, 0, len(bindings))
	for _, b := range bindings {
		nodeOutputs, ok := outputs[b.NodeID]
		if !ok || nodeOutputs == nil {
			continue
		}
		rawBucket, ok := nodeOutputs[b.OutputKey]
		if !ok || len(rawBucket) == 0 {
			continue
		}
		var items []comfyHistoryFileItem
		if err := json.Unmarshal(rawBucket, &items); err != nil {
			continue
		}
		for _, item := range items {
			filename := strings.TrimSpace(item.Filename)
			if filename == "" {
				continue
			}
			fileType := strings.TrimSpace(item.Type)
			if fileType == "" {
				fileType = "output"
			}
			locators = append(locators, externalexec.ExternalOutputLocator{
				OutputSlot:       b.OutputSlot,
				NodeID:           b.NodeID,
				OutputKey:        b.OutputKey,
				Filename:         filename,
				Subfolder:        item.Subfolder,
				FileType:         fileType,
				ExpectedMimeType: b.ExpectedMimeType,
			})
		}
	}
	return locators
}

func drainBufferedWSEvents(promptID string, session *wsSession, a *ServerAdapter, onProgress externalexec.ProgressFunc) {
	for {
		select {
		case evt := <-session.events:
			a.handleWSEvent(promptID, evt, onProgress)
		default:
			return
		}
	}
}

func isFatalObserveError(err error) bool {
	if err == nil {
		return false
	}
	if externalexec.OutboundDenial(err) != nil {
		return true
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	if errors.Is(err, externalexec.ErrEndpointPolicyRejected) {
		return true
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); ok {
		switch reason {
		case runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN, runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED,
			runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN,
			runtimev1.ReasonCode_AI_MEDIA_JOB_NOT_FOUND,
			runtimev1.ReasonCode_AI_PROVIDER_TASK_CANCELED:
			return true
		}
	}
	return false
}

func safeCaptureIdempotencyKey(cap *externalexec.MediaJobCapture) string {
	if cap == nil {
		return ""
	}
	return strings.TrimSpace(cap.IdempotencyKey)
}

func sortedMapKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func mergeDistinctClasses(a, b []string) []string {
	seen := make(map[string]struct{}, len(a)+len(b))
	out := make([]string, 0, len(a)+len(b))
	for _, list := range [][]string{a, b} {
		for _, item := range list {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" {
				continue
			}
			if _, ok := seen[trimmed]; !ok {
				seen[trimmed] = struct{}{}
				out = append(out, trimmed)
			}
		}
	}
	sort.Strings(out)
	return out
}
