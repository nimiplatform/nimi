//go:build liveprobe

package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/providerregistry"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

const (
	liveProbeAppID                           = "nimi.liveprobe.matrix"
	liveProbeUserID                          = "liveprobe-user"
	liveProbeReportSchemaVersion             = "nimi.liveprobe.conformance.v1"
	liveProbeVoiceTextDescriptionInstruction = "Warm, calm, natural narrator voice with steady pacing, clear diction, low background noise, gentle emotional range, and a polished studio delivery for long-form spoken content."
	liveProbeVoiceReferenceAudioText         = "Hello from Nimi liveprobe reference-audio voice creation."
	liveProbeVolcengineSeedancePrompt        = "Keep the framing grounded in the supplied references. Show a short first-person fruit tea product ad with clean motion, clear cup detail, and natural lighting."
	liveProbeVolcengineReferenceImage1       = "https://ark-project.tos-cn-beijing.volces.com/doc_image/r2v_tea_pic1.jpg"
	liveProbeVolcengineReferenceImage2       = "https://ark-project.tos-cn-beijing.volces.com/doc_image/r2v_tea_pic2.jpg"
	liveProbeVolcengineReferenceVideo1       = "https://ark-project.tos-cn-beijing.volces.com/doc_video/r2v_tea_video1.mp4"
	liveProbeVolcengineReferenceAudio1       = "https://ark-project.tos-cn-beijing.volces.com/doc_audio/r2v_tea_audio1.mp3"
)

type liveProbeOutcome string

const (
	liveProbeOutcomePass        liveProbeOutcome = "PASS"
	liveProbeOutcomeFail        liveProbeOutcome = "FAIL"
	liveProbeOutcomeNotVerified liveProbeOutcome = "NOT-VERIFIED"
)

var liveProbeCanonicalCapabilities = []string{
	aicapabilities.TextGenerate,
	aicapabilities.TextEmbed,
	aicapabilities.TextRerank,
	aicapabilities.TextDecide,
	aicapabilities.ImageGenerate,
	aicapabilities.VideoGenerate,
	aicapabilities.WorldGenerate,
	aicapabilities.AudioSynthesize,
	aicapabilities.AudioTranscribe,
	aicapabilities.VoiceCreate,
	aicapabilities.MusicGenerate,
	aicapabilities.SoundEffectGenerate,
	aicapabilities.RealtimeInteract,
}

var liveProbeTargetModes = []runtimev1.CloudModelTargetSource{
	runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED,
	runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
}

type liveProbeSummary struct {
	Total       int `json:"total"`
	Pass        int `json:"pass"`
	Fail        int `json:"fail"`
	NotVerified int `json:"not_verified"`
}

func (s *liveProbeSummary) add(outcome liveProbeOutcome) {
	s.Total++
	switch outcome {
	case liveProbeOutcomePass:
		s.Pass++
	case liveProbeOutcomeFail:
		s.Fail++
	default:
		s.NotVerified++
	}
}

type liveProbeCellResult struct {
	Provider        string           `json:"provider"`
	TargetSource    string           `json:"target_source"`
	Capability      string           `json:"capability"`
	ProbeKind       string           `json:"probe_kind"`
	WireDialect     string           `json:"wire_dialect,omitempty"`
	ModelID         string           `json:"model_id,omitempty"`
	Outcome         liveProbeOutcome `json:"outcome"`
	DurationMS      int64            `json:"duration_ms"`
	ReasonCode      string           `json:"reason_code,omitempty"`
	DiagnosticLayer string           `json:"diagnostic_layer,omitempty"`
	UpstreamStatus  int32            `json:"upstream_status,omitempty"`
	UpstreamCode    string           `json:"upstream_code,omitempty"`
	Detail          string           `json:"detail,omitempty"`
}

type liveProbeReport struct {
	SchemaVersion string                      `json:"schema_version"`
	GeneratedAt   string                      `json:"generated_at"`
	RunID         string                      `json:"run_id"`
	Summary       liveProbeSummary            `json:"summary"`
	ByMode        map[string]liveProbeSummary `json:"by_mode"`
	ByCapability  map[string]liveProbeSummary `json:"by_capability"`
	Cells         []liveProbeCellResult       `json:"cells"`
}

type liveProbeReportRecorder struct {
	mu      sync.Mutex
	runTime time.Time
	cells   []liveProbeCellResult
}

func newLiveProbeReportRecorder() *liveProbeReportRecorder {
	return &liveProbeReportRecorder{
		runTime: time.Now().UTC(),
	}
}

func (r *liveProbeReportRecorder) Record(cell liveProbeCellResult) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.cells = append(r.cells, cell)
}

func (r *liveProbeReportRecorder) Snapshot() liveProbeReport {
	r.mu.Lock()
	cells := append([]liveProbeCellResult(nil), r.cells...)
	generatedAt := r.runTime
	r.mu.Unlock()

	sort.Slice(cells, func(i, j int) bool {
		if cells[i].Provider != cells[j].Provider {
			return cells[i].Provider < cells[j].Provider
		}
		if cells[i].TargetSource != cells[j].TargetSource {
			return cells[i].TargetSource < cells[j].TargetSource
		}
		if cells[i].Capability != cells[j].Capability {
			return cells[i].Capability < cells[j].Capability
		}
		if cells[i].ProbeKind != cells[j].ProbeKind {
			return cells[i].ProbeKind < cells[j].ProbeKind
		}
		return cells[i].WireDialect < cells[j].WireDialect
	})

	report := liveProbeReport{
		SchemaVersion: liveProbeReportSchemaVersion,
		GeneratedAt:   generatedAt.Format(time.RFC3339),
		RunID:         generatedAt.Format("20060102T150405Z"),
		ByMode:        map[string]liveProbeSummary{},
		ByCapability:  map[string]liveProbeSummary{},
		Cells:         cells,
	}
	for _, cell := range cells {
		report.Summary.add(cell.Outcome)
		modeSummary := report.ByMode[cell.TargetSource]
		modeSummary.add(cell.Outcome)
		report.ByMode[cell.TargetSource] = modeSummary

		capSummary := report.ByCapability[cell.Capability]
		capSummary.add(cell.Outcome)
		report.ByCapability[cell.Capability] = capSummary
	}
	return report
}

func resolveLiveProbeReportDir() string {
	if override := strings.TrimSpace(os.Getenv("NIMI_LIVE_REPORT_DIR")); override != "" {
		return override
	}
	if wd, err := os.Getwd(); err == nil {
		cur := wd
		for {
			if info, statErr := os.Stat(filepath.Join(cur, ".nimi")); statErr == nil && info.IsDir() {
				return filepath.Join(cur, ".nimi", "local", "live-conformance")
			}
			if _, statErr := os.Stat(filepath.Join(cur, ".git")); statErr == nil {
				return filepath.Join(cur, ".nimi", "local", "live-conformance")
			}
			parent := filepath.Dir(cur)
			if parent == cur {
				break
			}
			cur = parent
		}
	}
	return filepath.Join(os.TempDir(), "nimi-live-conformance")
}

func (r *liveProbeReportRecorder) WriteReports() (string, string, error) {
	report := r.Snapshot()
	dir := resolveLiveProbeReportDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		fallback := filepath.Join(os.TempDir(), "nimi-live-conformance")
		if mkErr := os.MkdirAll(fallback, 0o755); mkErr != nil {
			return "", "", fmt.Errorf("create liveprobe report dir (%s / %s): %w", dir, fallback, mkErr)
		}
		dir = fallback
	}
	baseName := "liveprobe-" + report.RunID
	jsonPath := filepath.Join(dir, baseName+".json")
	mdPath := filepath.Join(dir, baseName+".md")

	rawJSON, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return "", "", fmt.Errorf("marshal liveprobe report json: %w", err)
	}
	rawJSON = append(rawJSON, '\n')
	if err := os.WriteFile(jsonPath, rawJSON, 0o644); err != nil {
		return "", "", fmt.Errorf("write liveprobe json report %s: %w", jsonPath, err)
	}
	if err := os.WriteFile(mdPath, []byte(renderLiveProbeMarkdownReport(report)), 0o644); err != nil {
		return "", "", fmt.Errorf("write liveprobe markdown report %s: %w", mdPath, err)
	}
	return jsonPath, mdPath, nil
}

func renderLiveProbeMarkdownReport(report liveProbeReport) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Nimi Liveprobe Conformance Report (%s)\n\n", report.RunID)
	fmt.Fprintf(&b, "- **Schema**: `%s`\n", report.SchemaVersion)
	fmt.Fprintf(&b, "- **Generated At**: `%s`\n", report.GeneratedAt)
	fmt.Fprintf(&b, "- **Totals**: `total=%d` | `PASS=%d` | `FAIL=%d` | `NOT-VERIFIED=%d`\n\n",
		report.Summary.Total, report.Summary.Pass, report.Summary.Fail, report.Summary.NotVerified)

	b.WriteString("## Summary by Target Source\n\n")
	b.WriteString("| Target Source | Total | PASS | FAIL | NOT-VERIFIED |\n")
	b.WriteString("| --- | ---: | ---: | ---: | ---: |\n")
	modes := make([]string, 0, len(report.ByMode))
	for mode := range report.ByMode {
		modes = append(modes, mode)
	}
	sort.Strings(modes)
	for _, mode := range modes {
		s := report.ByMode[mode]
		fmt.Fprintf(&b, "| %s | %d | %d | %d | %d |\n",
			escapeMarkdownCell(mode), s.Total, s.Pass, s.Fail, s.NotVerified)
	}

	b.WriteString("\n## Summary by Capability\n\n")
	b.WriteString("| Capability | Total | PASS | FAIL | NOT-VERIFIED |\n")
	b.WriteString("| --- | ---: | ---: | ---: | ---: |\n")
	caps := make([]string, 0, len(report.ByCapability))
	for capName := range report.ByCapability {
		caps = append(caps, capName)
	}
	sort.Strings(caps)
	for _, capName := range caps {
		s := report.ByCapability[capName]
		fmt.Fprintf(&b, "| `%s` | %d | %d | %d | %d |\n",
			escapeMarkdownCell(capName), s.Total, s.Pass, s.Fail, s.NotVerified)
	}

	b.WriteString("\n## Probe Cells\n\n")
	b.WriteString("| Provider | Mode | Capability | Probe | Dialect | Model | Outcome | Duration (ms) | Reason | Status | Detail |\n")
	b.WriteString("| --- | --- | --- | --- | --- | --- | --- | ---: | --- | ---: | --- |\n")
	for _, cell := range report.Cells {
		statusCol := ""
		if cell.UpstreamStatus > 0 {
			statusCol = strconv.Itoa(int(cell.UpstreamStatus))
		}
		fmt.Fprintf(&b, "| %s | %s | `%s` | %s | `%s` | `%s` | **%s** | %d | %s | %s | %s |\n",
			escapeMarkdownCell(cell.Provider),
			escapeMarkdownCell(cell.TargetSource),
			escapeMarkdownCell(cell.Capability),
			escapeMarkdownCell(cell.ProbeKind),
			escapeMarkdownCell(cell.WireDialect),
			escapeMarkdownCell(cell.ModelID),
			escapeMarkdownCell(string(cell.Outcome)),
			cell.DurationMS,
			escapeMarkdownCell(cell.ReasonCode),
			statusCol,
			escapeMarkdownCell(cell.Detail),
		)
	}
	return b.String()
}

func escapeMarkdownCell(raw string) string {
	s := strings.ReplaceAll(raw, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "|", "\\|")
	return strings.TrimSpace(s)
}

// ---------------------------------------------------------------------------
// Universal 3-state failure classification (including HTTP 402/429 quota/balance)
// ---------------------------------------------------------------------------

type liveProbeFailureInfo struct {
	ReasonCode       runtimev1.ReasonCode
	DiagnosticLayer  string
	UpstreamStatus   int32
	UpstreamCode     string
	ActionHint       string
	Detail           string
	QuotaOrRateLimit bool
}

func classifyLiveProbeFailure(err error, job *runtimev1.ScenarioJob, streamFail *runtimev1.ScenarioStreamFailed, redactSecrets ...string) liveProbeFailureInfo {
	var info liveProbeFailureInfo
	var diag *runtimev1.ExecutionDiagnostic
	var statusMeta string

	if job != nil {
		info.ReasonCode = job.GetReasonCode()
		info.Detail = strings.TrimSpace(job.GetReasonDetail())
		diag = job.GetDiagnostic()
	}
	if streamFail != nil {
		if info.ReasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			info.ReasonCode = streamFail.GetReasonCode()
		}
		if info.ActionHint == "" {
			info.ActionHint = strings.TrimSpace(streamFail.GetActionHint())
		}
		if diag == nil {
			diag = streamFail.GetDiagnostic()
		}
	}
	if err != nil {
		if info.ReasonCode == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			if rc, ok := grpcerr.ExtractReasonCode(err); ok {
				info.ReasonCode = rc
			}
		}
		if md, ok := grpcerr.ExtractReasonMetadata(err); ok {
			if info.ActionHint == "" {
				info.ActionHint = strings.TrimSpace(md["action_hint"])
			}
			if statusMeta == "" {
				if v := strings.TrimSpace(md["provider_http_status"]); v != "" {
					statusMeta = v
				} else if v := strings.TrimSpace(md["upstream_status"]); v != "" {
					statusMeta = v
				}
			}
		}
		if diag == nil {
			diag = aidiagnostic.ExtractProto(err)
		}
		if info.Detail == "" {
			if st, ok := status.FromError(err); ok && strings.TrimSpace(st.Message()) != "" {
				info.Detail = strings.TrimSpace(st.Message())
			} else {
				info.Detail = strings.TrimSpace(err.Error())
			}
		}
	}

	if diag != nil {
		if diag.GetLayer() != runtimev1.RejectionLayer_REJECTION_LAYER_UNSPECIFIED {
			info.DiagnosticLayer = diag.GetLayer().String()
		}
		if diag.UpstreamStatus != nil {
			info.UpstreamStatus = diag.GetUpstreamStatus()
		}
		info.UpstreamCode = strings.TrimSpace(diag.GetUpstreamCode())
		if strings.TrimSpace(diag.GetUpstreamMessage()) != "" {
			info.Detail = strings.TrimSpace(diag.GetUpstreamMessage())
		}
	}
	if info.UpstreamStatus == 0 && statusMeta != "" {
		if parsed, parseErr := strconv.Atoi(statusMeta); parseErr == nil && parsed > 0 {
			info.UpstreamStatus = int32(parsed)
		}
	}

	info.Detail = sanitizeLiveProbeDetail(info.Detail, redactSecrets...)
	info.QuotaOrRateLimit = isLiveProbeQuotaOrBalanceOrRateLimit(err, info)
	return info
}

func isLiveProbeQuotaOrBalanceOrRateLimit(err error, info liveProbeFailureInfo) bool {
	if info.UpstreamStatus == http.StatusPaymentRequired || info.UpstreamStatus == http.StatusTooManyRequests {
		return true
	}
	if info.ReasonCode == runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
		return true
	}
	if err != nil && status.Code(err) == codes.ResourceExhausted {
		return true
	}
	if strings.EqualFold(info.ActionHint, "replenish_provider_balance_or_adjust_quota") {
		return true
	}
	combined := strings.ToLower(strings.Join([]string{info.UpstreamCode, info.ActionHint, info.Detail}, " "))
	for _, token := range []string{
		"insufficient_quota",
		"insufficient_balance",
		"quota_exceeded",
		"rate_limit",
		"rate limit",
		"payment_required",
		"payment required",
		"billing_hard_limit",
		"credit balance is too low",
		"exceeded your current quota",
		"too many requests",
		"status 402",
		"status=402",
		"http 402",
		"status 429",
		"status=429",
		"http 429",
	} {
		if strings.Contains(combined, token) {
			return true
		}
	}
	return false
}

func sanitizeLiveProbeDetail(detail string, redactSecrets ...string) string {
	out := strings.TrimSpace(detail)
	for _, secret := range redactSecrets {
		trimmed := strings.TrimSpace(secret)
		if trimmed != "" {
			out = strings.ReplaceAll(out, trimmed, "[REDACTED]")
		}
	}
	return aidiagnostic.SanitizeUpstreamText(out, aidiagnostic.MaxUpstreamMessageBytes)
}

// ---------------------------------------------------------------------------
// Canonical Cloud Provider Harness (Zero legacy Cloud* / CatalogID / ProfileID)
// ---------------------------------------------------------------------------

type liveProbeProviderHarness struct {
	providerID       string
	envToken         string
	policy           connector.ProviderDialectPolicy
	record           providerregistry.ProviderRecord
	hasRecord        bool
	baseURL          string
	apiKey           string
	headers          map[string]string
	connectorID      string
	connectorStore   *connector.ConnectorStore
	connectorService *connector.Service
	service          *Service
	callerCtx        context.Context

	snapshotOnce   sync.Once
	snapshotModels []*runtimev1.ConnectorModelDescriptor
	snapshotErr    error

	liveOnce   sync.Once
	liveModels []*runtimev1.ConnectorModelDescriptor
	liveErr    error
}

type liveProbePrerequisiteError struct {
	reason string
}

func (e liveProbePrerequisiteError) Error() string {
	return e.reason
}

func isLiveProbePrerequisiteError(err error) bool {
	var prereq liveProbePrerequisiteError
	return errors.As(err, &prereq)
}

func liveProbeEnvToken(providerID string) string {
	token := strings.TrimSpace(strings.ToUpper(providerID))
	token = strings.ReplaceAll(token, "-", "_")
	token = strings.ReplaceAll(token, ".", "_")
	token = strings.ReplaceAll(token, " ", "_")
	for strings.Contains(token, "__") {
		token = strings.ReplaceAll(token, "__", "_")
	}
	return strings.Trim(token, "_")
}

func liveProbeEnvFirst(keys ...string) string {
	for _, key := range keys {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
	}
	return ""
}

func liveProbeEnvFirstOrDefault(fallback string, keys ...string) string {
	if v := liveProbeEnvFirst(keys...); v != "" {
		return v
	}
	return strings.TrimSpace(fallback)
}

func liveProbeProviderAPIKey(providerID string, envToken string) (string, []string) {
	keys := []string{"NIMI_LIVE_" + envToken + "_API_KEY"}
	switch strings.ToLower(strings.TrimSpace(providerID)) {
	case "mimo":
		keys = append(keys, "MIMO_API_KEY")
	case "vidu":
		keys = append(keys, "VIDU_API_KEY")
	case "openai_chatgpt_plan":
		keys = append(keys, "NIMI_LIVE_OPENAI_CHATGPT_PLAN_ACCESS_TOKEN")
	}
	if val := liveProbeEnvFirst(keys...); val != "" {
		return val, keys
	}
	if strings.EqualFold(strings.TrimSpace(providerID), "mubert") {
		customerID := liveProbeEnvFirst("NIMI_LIVE_MUBERT_CUSTOMER_ID")
		accessToken := liveProbeEnvFirst("NIMI_LIVE_MUBERT_ACCESS_TOKEN")
		if customerID != "" && accessToken != "" {
			return customerID + "::" + accessToken, append(keys, "NIMI_LIVE_MUBERT_CUSTOMER_ID+NIMI_LIVE_MUBERT_ACCESS_TOKEN")
		}
	}
	return "", keys
}

func liveProbeProviderHeaders(providerID string) map[string]string {
	if !strings.EqualFold(strings.TrimSpace(providerID), "mubert") {
		return nil
	}
	headers := map[string]string{}
	if customerID := liveProbeEnvFirst("NIMI_LIVE_MUBERT_CUSTOMER_ID"); customerID != "" {
		headers["customer-id"] = customerID
	}
	if accessToken := liveProbeEnvFirst("NIMI_LIVE_MUBERT_ACCESS_TOKEN"); accessToken != "" {
		headers["access-token"] = accessToken
	}
	if len(headers) == 0 {
		return nil
	}
	return headers
}

func liveProbeCloudConnectorID(providerID string) string {
	return "liveprobe-cloud-" + strings.ToLower(strings.TrimSpace(providerID))
}

func newLiveProbeProviderHarness(t *testing.T, providerID string, policy connector.ProviderDialectPolicy) (*liveProbeProviderHarness, error) {
	t.Helper()
	normalizedProvider := strings.TrimSpace(providerID)
	if normalizedProvider == "" || normalizedProvider == "local" {
		return nil, liveProbePrerequisiteError{reason: "non-cloud provider"}
	}
	envToken := liveProbeEnvToken(normalizedProvider)
	record, hasRecord := providerregistry.Lookup(normalizedProvider)

	apiKey, checkedKeys := liveProbeProviderAPIKey(normalizedProvider, envToken)
	if apiKey == "" {
		return nil, liveProbePrerequisiteError{
			reason: fmt.Sprintf("missing API key env (%s)", strings.Join(checkedKeys, " or ")),
		}
	}

	baseURLKey := "NIMI_LIVE_" + envToken + "_BASE_URL"
	baseURL := liveProbeEnvFirstOrDefault(record.DefaultEndpoint, baseURLKey)
	if baseURL == "" && (!hasRecord || record.RequiresExplicitEndpoint) {
		return nil, liveProbePrerequisiteError{
			reason: fmt.Sprintf("missing explicit endpoint env (%s)", baseURLKey),
		}
	}

	headers := liveProbeProviderHeaders(normalizedProvider)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	connectorID := liveProbeCloudConnectorID(normalizedProvider)
	created, err := store.Create(connector.ConnectorRecord{
		ConnectorID: connectorID,
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     liveProbeUserID,
		Provider:    normalizedProvider,
		Endpoint:    baseURL,
		Label:       "Liveprobe " + normalizedProvider,
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
		AuthKind:    runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY,
	}, apiKey)
	if err != nil {
		return nil, fmt.Errorf("create liveprobe cloud connector %s: %w", normalizedProvider, err)
	}

	connectorSvc := connector.New(logger, store, nil)
	connectorSvc.SetCloudProvider(nimillm.NewCloudProvider(nimillm.CloudConfig{
		HTTPTimeout: 30 * time.Second,
	}))

	svc, err := newFromProviderConfig(logger, nil, store, Config{
		CloudProviders: map[string]nimillm.ProviderCredentials{
			normalizedProvider: {
				BaseURL: baseURL,
				APIKey:  apiKey,
				Headers: headers,
			},
		},
	}, 8, 2)
	if err != nil {
		return nil, fmt.Errorf("create liveprobe ai service %s: %w", normalizedProvider, err)
	}
	if normalizedProvider == "vidu" {
		artifacts, err := runtimeartifact.NewDiskStore(t.TempDir())
		if err != nil {
			return nil, err
		}
		svc.SetRuntimeArtifactStore(artifacts)
	}

	return &liveProbeProviderHarness{
		providerID:       normalizedProvider,
		envToken:         envToken,
		policy:           policy,
		record:           record,
		hasRecord:        hasRecord,
		baseURL:          baseURL,
		apiKey:           apiKey,
		headers:          headers,
		connectorID:      created.ConnectorID,
		connectorStore:   store,
		connectorService: connectorSvc,
		service:          svc,
		callerCtx:        scenarioJobUserContext(liveProbeAppID, liveProbeUserID),
	}, nil
}

func (h *liveProbeProviderHarness) scenarioHead(timeoutMS int32) *runtimev1.ScenarioRequestHead {
	return &runtimev1.ScenarioRequestHead{
		AppId:         liveProbeAppID,
		SubjectUserId: liveProbeUserID,
		TimeoutMs:     timeoutMS,
	}
}

func (h *liveProbeProviderHarness) listModels(mode runtimev1.ConnectorModelListMode, forceRefresh bool) ([]*runtimev1.ConnectorModelDescriptor, error) {
	var out []*runtimev1.ConnectorModelDescriptor
	pageToken := ""
	for {
		resp, err := h.connectorService.ListConnectorModels(h.callerCtx, &runtimev1.ListConnectorModelsRequest{
			ConnectorId:  h.connectorID,
			PageSize:     200,
			PageToken:    pageToken,
			Mode:         mode,
			ForceRefresh: forceRefresh,
		})
		if err != nil {
			return nil, err
		}
		out = append(out, resp.GetModels()...)
		pageToken = strings.TrimSpace(resp.GetNextPageToken())
		if pageToken == "" {
			return out, nil
		}
	}
}

func (h *liveProbeProviderHarness) snapshotCatalog() ([]*runtimev1.ConnectorModelDescriptor, error) {
	h.snapshotOnce.Do(func() {
		h.snapshotModels, h.snapshotErr = h.listModels(runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_SNAPSHOT, false)
	})
	return h.snapshotModels, h.snapshotErr
}

func (h *liveProbeProviderHarness) liveDiscoveredCatalog() ([]*runtimev1.ConnectorModelDescriptor, error) {
	h.liveOnce.Do(func() {
		h.liveModels, h.liveErr = h.listModels(runtimev1.ConnectorModelListMode_CONNECTOR_MODEL_LIST_MODE_LIVE, true)
	})
	return h.liveModels, h.liveErr
}

func (h *liveProbeProviderHarness) intentContext(capabilityContract string, target *runtimev1.CloudModelTarget) context.Context {
	return executionintent.WithIntent(h.callerCtx, executionintent.Intent{
		CapabilityContract: capabilityContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       h.connectorID,
		CloudModelTarget:   target,
	})
}

func (h *liveProbeProviderHarness) providerBindingID(capabilityContract string) string {
	capSuffix := liveProbeCapabilityEnvSuffix(capabilityContract)
	return liveProbeEnvFirst(
		"NIMI_LIVE_"+h.envToken+"_"+capSuffix+"_PROVIDER_BINDING_ID",
		"NIMI_LIVE_"+h.envToken+"_PROVIDER_BINDING_ID",
	)
}

func (h *liveProbeProviderHarness) buildCloudModelTarget(
	capabilityContract string,
	modelID string,
	requestedDialect string,
	source runtimev1.CloudModelTargetSource,
	descriptor *runtimev1.ConnectorModelDescriptor,
) (*runtimev1.CloudModelTarget, error) {
	trimmedModel := strings.TrimSpace(modelID)
	if trimmedModel == "" {
		return nil, liveProbePrerequisiteError{reason: fmt.Sprintf("missing model_id for %s/%s (%s)", h.providerID, capabilityContract, targetSourceLabel(source))}
	}
	effectiveDialect := strings.TrimSpace(requestedDialect)
	if effectiveDialect == "" && descriptor != nil {
		effectiveDialect = strings.TrimSpace(descriptor.GetDefaultWireDialectByCapability()[capabilityContract])
	}
	resolvedDialect, ok := connector.ResolveProviderWireDialect(h.providerID, capabilityContract, effectiveDialect)
	if !ok {
		return nil, fmt.Errorf("provider %s does not admit wire dialect %q for %s", h.providerID, effectiveDialect, capabilityContract)
	}
	return &runtimev1.CloudModelTarget{
		Provider:          h.providerID,
		ModelId:           trimmedModel,
		WireDialect:       resolvedDialect,
		TargetSource:      source,
		ProviderBindingId: h.providerBindingID(capabilityContract),
	}, nil
}

func (h *liveProbeProviderHarness) isSingleCapabilityProvider() bool {
	return len(h.policy.DefaultByCapability) == 1
}

func (h *liveProbeProviderHarness) resolveRequestedDialect(capabilityContract string, source runtimev1.CloudModelTargetSource) string {
	capSuffix := liveProbeCapabilityEnvSuffix(capabilityContract)
	modeToken := targetSourceLabel(source)
	return liveProbeEnvFirst(
		"NIMI_LIVE_"+h.envToken+"_"+modeToken+"_"+capSuffix+"_WIRE_DIALECT",
		"NIMI_LIVE_"+h.envToken+"_"+modeToken+"_WIRE_DIALECT",
		"NIMI_LIVE_"+h.envToken+"_"+capSuffix+"_WIRE_DIALECT",
		"NIMI_LIVE_"+h.envToken+"_WIRE_DIALECT",
	)
}

func (h *liveProbeProviderHarness) resolveDialectsForCell(capabilityContract string, source runtimev1.CloudModelTargetSource) []string {
	if explicit := h.resolveRequestedDialect(capabilityContract, source); explicit != "" {
		return []string{explicit}
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("NIMI_LIVE_ALL_DIALECTS")), "1") ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("NIMI_LIVE_ALL_DIALECTS")), "true") {
		if selectable := h.policy.SelectableByCapability[capabilityContract]; len(selectable) > 0 {
			return append([]string(nil), selectable...)
		}
	}
	if def := strings.TrimSpace(h.policy.DefaultByCapability[capabilityContract]); def != "" {
		return []string{def}
	}
	return nil
}

func (h *liveProbeProviderHarness) resolveTargetForCell(
	capabilityContract string,
	probeKind string,
	source runtimev1.CloudModelTargetSource,
	requestedDialect string,
) (*runtimev1.CloudModelTarget, error) {
	switch source {
	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG:
		models, err := h.snapshotCatalog()
		if err != nil {
			return nil, err
		}
		desc, modelID, err := h.selectDescriptorModel(models, capabilityContract, probeKind, source)
		if err != nil {
			return nil, err
		}
		return h.buildCloudModelTarget(capabilityContract, modelID, requestedDialect, source, desc)

	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED:
		if !h.policy.SupportsLiveDiscovery {
			return nil, liveProbePrerequisiteError{reason: "provider policy does not support LIVE model discovery"}
		}
		models, err := h.liveDiscoveredCatalog()
		if err != nil {
			return nil, err
		}
		desc, modelID, err := h.selectDescriptorModel(models, capabilityContract, probeKind, source)
		if err != nil {
			return nil, err
		}
		return h.buildCloudModelTarget(capabilityContract, modelID, requestedDialect, source, desc)

	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT:
		if !h.policy.SupportsDirectModelID {
			return nil, liveProbePrerequisiteError{reason: "provider policy does not support DIRECT model IDs"}
		}
		modelID := h.resolveDirectModelID(capabilityContract, probeKind)
		if modelID == "" {
			return nil, liveProbePrerequisiteError{
				reason: fmt.Sprintf("set %s to probe DIRECT mode", strings.Join(h.directModelEnvKeys(capabilityContract, probeKind), " or ")),
			}
		}
		return h.buildCloudModelTarget(capabilityContract, modelID, requestedDialect, source, nil)

	default:
		return nil, fmt.Errorf("unsupported CloudModelTargetSource: %v", source)
	}
}

func (h *liveProbeProviderHarness) catalogModelEnvKeys(capabilityContract string, probeKind string, modePrefix string) []string {
	prefix := "NIMI_LIVE_" + h.envToken + "_"
	if modePrefix != "" {
		prefix += modePrefix + "_"
	}
	var keys []string
	switch probeKind {
	case "voice_reference_audio":
		keys = append(keys, prefix+"VOICE_REFERENCE_AUDIO_MODEL_ID", prefix+"VOICE_MODEL_ID", prefix+"TTS_MODEL_ID")
	case "voice_text_description":
		keys = append(keys, prefix+"VOICE_TEXT_DESCRIPTION_MODEL_ID", prefix+"VOICE_MODEL_ID", prefix+"TTS_MODEL_ID")
	default:
		capSuffix := liveProbeCapabilityEnvSuffix(capabilityContract)
		if capabilityContract == aicapabilities.TextGenerate {
			keys = append(keys, prefix+"TEXT_MODEL_ID", prefix+"MODEL_ID")
		} else {
			keys = append(keys, prefix+capSuffix+"_MODEL_ID")
			if h.isSingleCapabilityProvider() {
				keys = append(keys, prefix+"MODEL_ID")
			}
		}
	}
	return keys
}

func (h *liveProbeProviderHarness) directModelEnvKeys(capabilityContract string, probeKind string) []string {
	keys := h.catalogModelEnvKeys(capabilityContract, probeKind, "DIRECT")
	// Always honor the canonical provider-level NIMI_LIVE_<PROVIDER>_DIRECT_MODEL_ID for text or single-capability providers.
	generic := "NIMI_LIVE_" + h.envToken + "_DIRECT_MODEL_ID"
	if (capabilityContract == aicapabilities.TextGenerate || h.isSingleCapabilityProvider()) && !slices.Contains(keys, generic) {
		keys = append(keys, generic)
	}
	return keys
}

func (h *liveProbeProviderHarness) resolveDirectModelID(capabilityContract string, probeKind string) string {
	return liveProbeEnvFirst(h.directModelEnvKeys(capabilityContract, probeKind)...)
}

func (h *liveProbeProviderHarness) selectDescriptorModel(
	models []*runtimev1.ConnectorModelDescriptor,
	capabilityContract string,
	probeKind string,
	source runtimev1.CloudModelTargetSource,
) (*runtimev1.ConnectorModelDescriptor, string, error) {
	byID := make(map[string]*runtimev1.ConnectorModelDescriptor, len(models))
	for _, m := range models {
		if m == nil {
			continue
		}
		if id := strings.TrimSpace(m.GetProviderModelId()); id != "" {
			byID[id] = m
		}
	}

	var envKeys []string
	if source == runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED {
		envKeys = append(envKeys, h.catalogModelEnvKeys(capabilityContract, probeKind, "DISCOVERED")...)
	}
	envKeys = append(envKeys, h.catalogModelEnvKeys(capabilityContract, probeKind, "")...)

	if explicit := liveProbeEnvFirst(envKeys...); explicit != "" {
		if desc := byID[explicit]; desc != nil {
			return desc, explicit, nil
		}
		return nil, "", liveProbePrerequisiteError{
			reason: fmt.Sprintf("configured %s model %q not present in %s connector model list (%d models)", targetSourceLabel(source), explicit, targetSourceLabel(source), len(models)),
		}
	}

	// Auto-select from available descriptors matching the requested capability.
	if capabilityContract == aicapabilities.TextGenerate && strings.TrimSpace(h.record.DefaultTextModel) != "" {
		if desc := byID[strings.TrimSpace(h.record.DefaultTextModel)]; desc != nil && descriptorSupportsCapability(desc, capabilityContract) {
			return desc, strings.TrimSpace(desc.GetProviderModelId()), nil
		}
	}
	// For DISCOVERED mode, prefer a VERIFIED descriptor when one matches the capability.
	if source == runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED {
		for _, m := range models {
			if m != nil && m.GetVerificationState() == runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED && descriptorSupportsCapability(m, capabilityContract) {
				return m, strings.TrimSpace(m.GetProviderModelId()), nil
			}
		}
	}
	for _, m := range models {
		if m != nil && descriptorSupportsCapability(m, capabilityContract) {
			return m, strings.TrimSpace(m.GetProviderModelId()), nil
		}
	}
	return nil, "", liveProbePrerequisiteError{
		reason: fmt.Sprintf("no %s model found for %s/%s (set %s)", targetSourceLabel(source), h.providerID, capabilityContract, strings.Join(envKeys, " or ")),
	}
}

func descriptorSupportsCapability(desc *runtimev1.ConnectorModelDescriptor, capabilityContract string) bool {
	if desc == nil {
		return false
	}
	for _, c := range desc.GetCapabilities() {
		if strings.EqualFold(strings.TrimSpace(c), strings.TrimSpace(capabilityContract)) {
			return true
		}
	}
	return false
}

func liveProbeCapabilityEnvSuffix(capabilityContract string) string {
	switch capabilityContract {
	case aicapabilities.TextGenerate:
		return "TEXT"
	case aicapabilities.TextEmbed:
		return "EMBED"
	case aicapabilities.TextRerank:
		return "RERANK"
	case aicapabilities.TextDecide:
		return "DECIDE"
	case aicapabilities.ImageGenerate:
		return "IMAGE"
	case aicapabilities.VideoGenerate:
		return "VIDEO"
	case aicapabilities.WorldGenerate:
		return "WORLD"
	case aicapabilities.AudioSynthesize:
		return "TTS"
	case aicapabilities.AudioTranscribe:
		return "STT"
	case aicapabilities.VoiceCreate:
		return "VOICE"
	case aicapabilities.MusicGenerate:
		return "MUSIC"
	case aicapabilities.SoundEffectGenerate:
		return "SFX"
	case aicapabilities.RealtimeInteract:
		return "REALTIME"
	default:
		return liveProbeEnvToken(capabilityContract)
	}
}

func targetSourceLabel(source runtimev1.CloudModelTargetSource) string {
	switch source {
	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG:
		return "CATALOG"
	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED:
		return "DISCOVERED"
	case runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT:
		return "DIRECT"
	default:
		return "UNSPECIFIED"
	}
}

// ---------------------------------------------------------------------------
// Self-contained StreamScenario collector
// ---------------------------------------------------------------------------

type liveProbeScenarioStream struct {
	ctx    context.Context
	mu     sync.Mutex
	events []*runtimev1.StreamScenarioEvent
}

func (s *liveProbeScenarioStream) Send(ev *runtimev1.StreamScenarioEvent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, ev)
	return nil
}

func (s *liveProbeScenarioStream) Context() context.Context       { return s.ctx }
func (s *liveProbeScenarioStream) SendHeader(_ metadata.MD) error { return nil }
func (s *liveProbeScenarioStream) SetHeader(_ metadata.MD) error  { return nil }
func (s *liveProbeScenarioStream) SetTrailer(_ metadata.MD)       {}
func (s *liveProbeScenarioStream) RecvMsg(any) error              { return nil }
func (s *liveProbeScenarioStream) SendMsg(any) error              { return nil }

// ---------------------------------------------------------------------------
// Canonical MediaInputItem and Scenario Spec Builders
// ---------------------------------------------------------------------------

func liveProbeMediaInputHTTPS(role runtimev1.MediaInputRole, kind runtimev1.MediaKind, rawURL string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      role,
		MediaKind: kind,
		Ref: &runtimev1.MediaInputRef{
			Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: strings.TrimSpace(rawURL)},
		},
	}
}

func liveProbeVideoGenerateSpec(providerID string, modelID string) *runtimev1.VideoGenerateScenarioSpec {
	if providerID == "vidu" {
		return &runtimev1.VideoGenerateScenarioSpec{
			Prompt:  "A ceramic cup on a sunlit desk, the camera moves slowly.",
			Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
			Options: &runtimev1.VideoGenerationOptions{DurationSeconds: proto.Int32(5), Resolution: "720p"},
		}
	}
	if strings.EqualFold(strings.TrimSpace(providerID), "volcengine") &&
		strings.Contains(strings.ToLower(strings.TrimSpace(modelID)), "seedance") {
		return &runtimev1.VideoGenerateScenarioSpec{
			Prompt: liveProbeEnvFirstOrDefault(
				liveProbeVolcengineSeedancePrompt,
				"NIMI_LIVE_VOLCENGINE_VIDEO_PROMPT",
				"NIMI_LIVE_VOLCENGINE_SEEDANCE_PROMPT",
			),
			Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
			Inputs: []*runtimev1.MediaInputItem{
				liveProbeMediaInputHTTPS(
					runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
					runtimev1.MediaKind_MEDIA_KIND_IMAGE,
					liveProbeEnvFirstOrDefault(liveProbeVolcengineReferenceImage1, "NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_IMAGE_1_URL"),
				),
				liveProbeMediaInputHTTPS(
					runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
					runtimev1.MediaKind_MEDIA_KIND_IMAGE,
					liveProbeEnvFirstOrDefault(liveProbeVolcengineReferenceImage2, "NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_IMAGE_2_URL"),
				),
				liveProbeMediaInputHTTPS(
					runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
					runtimev1.MediaKind_MEDIA_KIND_VIDEO,
					liveProbeEnvFirstOrDefault(liveProbeVolcengineReferenceVideo1, "NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_VIDEO_1_URL"),
				),
				liveProbeMediaInputHTTPS(
					runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
					runtimev1.MediaKind_MEDIA_KIND_AUDIO,
					liveProbeEnvFirstOrDefault(liveProbeVolcengineReferenceAudio1, "NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_AUDIO_1_URL"),
				),
			},
			Options: &runtimev1.VideoGenerationOptions{
				DurationSeconds: proto.Int32(11),
				Ratio:           "16:9",
				Resolution:      "480p",
				GenerateAudio:   proto.Bool(true),
				ReturnLastFrame: proto.Bool(true),
				Watermark:       proto.Bool(false),
			},
		}
	}

	envToken := liveProbeEnvToken(providerID)
	if firstFrameURL := liveProbeEnvFirst("NIMI_LIVE_" + envToken + "_VIDEO_FIRST_FRAME_URL"); firstFrameURL != "" {
		return &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "A short cinematic camera pan across a sunlit coastline.",
			Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
			Inputs: []*runtimev1.MediaInputItem{
				liveProbeMediaInputHTTPS(
					runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME,
					runtimev1.MediaKind_MEDIA_KIND_IMAGE,
					firstFrameURL,
				),
			},
			Options: &runtimev1.VideoGenerationOptions{DurationSeconds: proto.Int32(4)},
		}
	}

	return &runtimev1.VideoGenerateScenarioSpec{
		Prompt:  "A short cinematic scene of sunrise over calm ocean waves.",
		Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
		Options: &runtimev1.VideoGenerationOptions{DurationSeconds: proto.Int32(4)},
	}
}

func liveProbeImageGenerateSpec(providerID string) *runtimev1.ImageGenerateScenarioSpec {
	spec := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: "A tiny planet floating above a calm turquoise sea.",
	}
	envToken := liveProbeEnvToken(providerID)
	if providerID == "vidu" {
		spec.Prompt = "Studio portrait of one fictional adult performer, face centered, facing the camera, soft light, neutral background."
		spec.AspectRatio = "1:1"
	}
	if refURL := liveProbeEnvFirst("NIMI_LIVE_" + envToken + "_IMAGE_REFERENCE_URL"); refURL != "" {
		spec.Inputs = append(spec.Inputs, liveProbeMediaInputHTTPS(
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			refURL,
		))
	}
	return spec
}

func liveProbeWorldGenerateSpec(providerID string) *runtimev1.WorldGenerateScenarioSpec {
	spec := &runtimev1.WorldGenerateScenarioSpec{
		DisplayName: "Nimi Liveprobe World",
		TextPrompt:  "A quiet sunlit stone courtyard with olive trees and a small fountain.",
	}
	envToken := liveProbeEnvToken(providerID)
	if refURL := liveProbeEnvFirst("NIMI_LIVE_" + envToken + "_WORLD_REFERENCE_IMAGE_URL"); refURL != "" {
		spec.Inputs = append(spec.Inputs, liveProbeMediaInputHTTPS(
			runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			refURL,
		))
	}
	return spec
}

func liveProbeDecideSpec() *runtimev1.TextDecideScenarioSpec {
	return &runtimev1.TextDecideScenarioSpec{
		State: &runtimev1.TextDecisionContent{
			Value: &runtimev1.TextDecisionContent_Json{
				Json: `{"ticket":"Payouts failing for 3 days","tier":"pro"}`,
			},
		},
		Questions: []*runtimev1.TextDecisionQuestion{
			{
				Id: "team",
				Instructions: &runtimev1.TextDecisionContent{
					Value: &runtimev1.TextDecisionContent_Text{Text: "Which team should handle this ticket?"},
				},
				Kind: &runtimev1.TextDecisionQuestion_Choice{
					Choice: &runtimev1.TextDecisionChoice{
						Candidates: []*runtimev1.TextDecisionCandidate{
							{
								Id: "technical",
								Description: &runtimev1.TextDecisionContent{
									Value: &runtimev1.TextDecisionContent_Text{Text: "Bugs, outages, integrations"},
								},
							},
							{
								Id: "billing",
								Description: &runtimev1.TextDecisionContent{
									Value: &runtimev1.TextDecisionContent_Text{Text: "Payments, payouts, refunds"},
								},
							},
						},
					},
				},
			},
			{
				Id: "urgent",
				Instructions: &runtimev1.TextDecisionContent{
					Value: &runtimev1.TextDecisionContent_Text{Text: "Is this urgent?"},
				},
				Kind: &runtimev1.TextDecisionQuestion_Boolean{
					Boolean: &runtimev1.TextDecisionBoolean{
						TrueCriterion: &runtimev1.TextDecisionContent{
							Value: &runtimev1.TextDecisionContent_Text{Text: "Customer-facing money or outage impact"},
						},
					},
				},
			},
		},
	}
}

func resolveLiveProbeAudioMIME(resource string) string {
	lower := strings.ToLower(strings.TrimSpace(resource))
	switch {
	case strings.HasSuffix(lower, ".mp3"):
		return "audio/mpeg"
	case strings.HasSuffix(lower, ".m4a"):
		return "audio/mp4"
	case strings.HasSuffix(lower, ".ogg"):
		return "audio/ogg"
	case strings.HasSuffix(lower, ".flac"):
		return "audio/flac"
	default:
		return "audio/wav"
	}
}

func resolveLiveProbeTTSVoiceRef(svc *Service, providerID string, modelID string) string {
	token := liveProbeEnvToken(providerID)
	if voiceID := liveProbeEnvFirst(
		"NIMI_LIVE_"+token+"_TTS_VOICE_ID",
		"NIMI_LIVE_"+token+"_VOICE_ID",
		"NIMI_LIVE_TTS_VOICE_ID",
	); voiceID != "" {
		return voiceID
	}
	if svc == nil || svc.speechCatalog == nil {
		return ""
	}
	voices, _, _, err := resolveSpeechVoicesForModelWithProviderType(modelID, providerID, svc.speechCatalog)
	if err != nil || len(voices) == 0 {
		return ""
	}
	if strings.EqualFold(strings.TrimSpace(providerID), "dashscope") {
		return strings.TrimSpace(voices[0].GetName())
	}
	return strings.TrimSpace(voices[0].GetVoiceId())
}

func (h *liveProbeProviderHarness) stageLiveProbeAudioArtifact(prefix string, mimeType string, audioBytes []byte) (string, error) {
	if h == nil || h.service == nil || h.service.runtimeArtifacts == nil {
		return "", fmt.Errorf("liveprobe runtime artifact store unavailable")
	}
	artifactID := fmt.Sprintf("liveprobe-%s-%d", prefix, time.Now().UnixNano())
	head := h.scenarioHead(0)
	if err := h.service.runtimeArtifacts.Put(artifactID, runtimeartifact.ArtifactRecord{
		MimeType: mimeType,
		Owner:    runtimeArtifactOwner(head),
		Bytes:    audioBytes,
	}); err != nil {
		return "", err
	}
	return artifactID, nil
}

func (h *liveProbeProviderHarness) resolveLiveProbeTranscriptionAudioInputs() ([]*runtimev1.MediaInputItem, string, error) {
	providerToken := h.envToken
	if audioPath := liveProbeEnvFirst(
		"NIMI_LIVE_"+providerToken+"_STT_AUDIO_PATH",
		"NIMI_LIVE_STT_AUDIO_PATH",
	); audioPath != "" {
		audioBytes, err := os.ReadFile(audioPath)
		if err != nil {
			return nil, "", fmt.Errorf("read stt liveprobe audio path %s: %w", audioPath, err)
		}
		if len(audioBytes) == 0 {
			return nil, "", fmt.Errorf("stt liveprobe audio path %s is empty", audioPath)
		}
		mimeType := resolveLiveProbeAudioMIME(audioPath)
		artifactID, err := h.stageLiveProbeAudioArtifact("stt", mimeType, audioBytes)
		if err != nil {
			return nil, "", err
		}
		return []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, artifactID),
		}, mimeType, nil
	}
	if audioURI := liveProbeEnvFirst(
		"NIMI_LIVE_"+providerToken+"_STT_AUDIO_URI",
		"NIMI_LIVE_STT_AUDIO_URI",
	); audioURI != "" {
		return []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, audioURI),
		}, resolveLiveProbeAudioMIME(audioURI), nil
	}
	return nil, "", liveProbePrerequisiteError{
		reason: fmt.Sprintf("missing STT audio env (NIMI_LIVE_%s_STT_AUDIO_PATH, NIMI_LIVE_STT_AUDIO_PATH, or NIMI_LIVE_STT_AUDIO_URI)", providerToken),
	}
}

func (h *liveProbeProviderHarness) resolveLiveProbeVoiceReferenceAudioInput() ([]*runtimev1.MediaInputItem, *runtimev1.VoiceV2VInput, error) {
	providerToken := h.envToken
	liveText := liveProbeEnvFirst(
		"NIMI_LIVE_"+providerToken+"_VOICE_REFERENCE_AUDIO_TEXT",
		"NIMI_LIVE_VOICE_REFERENCE_AUDIO_TEXT",
	)
	if liveText == "" && strings.EqualFold(strings.TrimSpace(providerToken), "STEPFUN") {
		liveText = liveProbeVoiceReferenceAudioText
	}
	if strings.EqualFold(strings.TrimSpace(providerToken), "DASHSCOPE") {
		if audioURI := liveProbeEnvFirst(
			"NIMI_LIVE_"+providerToken+"_VOICE_REFERENCE_AUDIO_URI",
			"NIMI_LIVE_VOICE_REFERENCE_AUDIO_URI",
		); audioURI != "" {
			return []*runtimev1.MediaInputItem{
				mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, audioURI),
			}, &runtimev1.VoiceV2VInput{Text: liveText}, nil
		}
	}
	if audioPath := liveProbeEnvFirst(
		"NIMI_LIVE_"+providerToken+"_VOICE_REFERENCE_AUDIO_PATH",
		"NIMI_LIVE_VOICE_REFERENCE_AUDIO_PATH",
	); audioPath != "" {
		audioBytes, err := os.ReadFile(audioPath)
		if err != nil {
			return nil, nil, fmt.Errorf("read voice reference audio path %s: %w", audioPath, err)
		}
		if len(audioBytes) == 0 {
			return nil, nil, fmt.Errorf("voice reference audio path %s is empty", audioPath)
		}
		artifactID, err := h.stageLiveProbeAudioArtifact("voice-ref", resolveLiveProbeAudioMIME(audioPath), audioBytes)
		if err != nil {
			return nil, nil, err
		}
		return []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, artifactID),
		}, &runtimev1.VoiceV2VInput{Text: liveText}, nil
	}
	if audioURI := liveProbeEnvFirst(
		"NIMI_LIVE_"+providerToken+"_VOICE_REFERENCE_AUDIO_URI",
		"NIMI_LIVE_VOICE_REFERENCE_AUDIO_URI",
	); audioURI != "" {
		return []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, audioURI),
		}, &runtimev1.VoiceV2VInput{Text: liveText}, nil
	}
	return nil, nil, liveProbePrerequisiteError{
		reason: fmt.Sprintf("missing voice reference audio env (NIMI_LIVE_%s_VOICE_REFERENCE_AUDIO_PATH or NIMI_LIVE_VOICE_REFERENCE_AUDIO_URI)", providerToken),
	}
}

func liveProbeTimeoutMS(scenarioType runtimev1.ScenarioType) int32 {
	switch scenarioType {
	case runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE:
		return 300_000
	case runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK,
		runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE:
		return 45_000
	default:
		return 120_000
	}
}

func liveProbeShouldOnlyVerifyAsyncAcceptance(providerID string, scenarioType runtimev1.ScenarioType) bool {
	return scenarioType == runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE &&
		strings.EqualFold(strings.TrimSpace(providerID), "volcengine")
}

// ---------------------------------------------------------------------------
// Async ScenarioJob polling helpers
// ---------------------------------------------------------------------------

func waitLiveProbeScenarioJob(ctx context.Context, svc *Service, jobID string, maxWait time.Duration) (*runtimev1.GetScenarioJobResponse, error) {
	pollCtx, cancel := context.WithTimeout(ctx, maxWait)
	defer cancel()
	for {
		resp, err := svc.GetScenarioJob(pollCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			return nil, fmt.Errorf("GetScenarioJob(%s): %w", jobID, err)
		}
		job := resp.GetJob()
		if job == nil {
			return nil, fmt.Errorf("GetScenarioJob(%s) returned nil job", jobID)
		}
		switch job.GetStatus() {
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT:
			return resp, nil
		}
		select {
		case <-pollCtx.Done():
			return resp, fmt.Errorf("scenario job %s did not reach terminal state before deadline (last_status=%s): %w", jobID, job.GetStatus().String(), pollCtx.Err())
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func waitLiveProbeScenarioJobAccepted(ctx context.Context, svc *Service, jobID string, maxWait time.Duration) (*runtimev1.ScenarioJob, error) {
	pollCtx, cancel := context.WithTimeout(ctx, maxWait)
	defer cancel()
	for {
		resp, err := svc.GetScenarioJob(pollCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			return nil, fmt.Errorf("GetScenarioJob(%s): %w", jobID, err)
		}
		job := resp.GetJob()
		if job == nil {
			return nil, fmt.Errorf("GetScenarioJob(%s) returned nil job", jobID)
		}
		if strings.TrimSpace(job.GetProviderJobId()) != "" || job.GetNextPollAt() != nil {
			return job, nil
		}
		switch job.GetStatus() {
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_CANCELED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_TIMEOUT:
			return job, nil
		}
		select {
		case <-pollCtx.Done():
			return job, fmt.Errorf("scenario job %s did not expose async acceptance before deadline (last_status=%s): %w", jobID, job.GetStatus().String(), pollCtx.Err())
		case <-time.After(500 * time.Millisecond):
		}
	}
}

// ---------------------------------------------------------------------------
// Real Nimi RPC Probe Executors
// ---------------------------------------------------------------------------

type liveProbeExecResult struct {
	err        error
	job        *runtimev1.ScenarioJob
	streamFail *runtimev1.ScenarioStreamFailed
	detail     string
}

func (h *liveProbeProviderHarness) executeProbeCell(
	capabilityContract string,
	probeKind string,
	target *runtimev1.CloudModelTarget,
) liveProbeExecResult {
	switch probeKind {
	case "generate":
		return h.probeTextGenerate(target)
	case "stream":
		return h.probeTextStream(target)
	case "embed":
		return h.probeTextEmbed(target)
	case "rerank":
		return h.probeTextRerank(target)
	case "decide":
		return h.probeTextDecide(target)
	case "image":
		return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE, aicapabilities.ImageGenerate, target, &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: liveProbeImageGenerateSpec(h.providerID),
			},
		})
	case "video":
		return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_VIDEO_GENERATE, aicapabilities.VideoGenerate, target, &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_VideoGenerate{
				VideoGenerate: liveProbeVideoGenerateSpec(h.providerID, target.GetModelId()),
			},
		})
	case "world":
		return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_WORLD_GENERATE, aicapabilities.WorldGenerate, target, &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_WorldGenerate{
				WorldGenerate: liveProbeWorldGenerateSpec(h.providerID),
			},
		})
	case "tts":
		return h.probeTTS(target)
	case "stt":
		return h.probeSTT(target)
	case "voice_reference_audio":
		return h.probeVoiceCreate(target, runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_REFERENCE_AUDIO)
	case "voice_text_description":
		return h.probeVoiceCreate(target, runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_TEXT_DESCRIPTION)
	case "music":
		return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE, aicapabilities.MusicGenerate, target, &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_MusicGenerate{
				MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{
					Prompt: "A short cinematic electronic cue with warm synths and a steady pulse.",
					Title:  "Nimi Liveprobe Cue",
				},
			},
		})
	case "sfx":
		return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_SOUND_EFFECT_GENERATE, aicapabilities.SoundEffectGenerate, target, &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_SoundEffectGenerate{
				SoundEffectGenerate: &runtimev1.SoundEffectGenerateScenarioSpec{
					Prompt:          "Gentle rain falling on a wooden windowpane.",
					DurationSeconds: proto.Float64(2.0),
				},
			},
		})
	case "realtime":
		return h.probeRealtime(target)
	default:
		return liveProbeExecResult{err: fmt.Errorf("unsupported probe kind %q for capability %q", probeKind, capabilityContract)}
	}
}

func (h *liveProbeProviderHarness) probeTextGenerate(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	ctx := h.intentContext(aicapabilities.TextGenerate, target)
	resp, err := h.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:          h.scenarioHead(liveProbeTimeoutMS(runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE)),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "Reply with a short greeting from Nimi liveprobe."}},
					MaxTokens: proto.Int32(64),
				},
			},
		},
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	text := strings.TrimSpace(outputText(resp.GetOutput()))
	if text == "" {
		return liveProbeExecResult{err: fmt.Errorf("text.generate returned empty output")}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("received %d chars", len(text))}
}

func (h *liveProbeProviderHarness) probeTextStream(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	ctx := h.intentContext(aicapabilities.TextGenerate, target)
	stream := &liveProbeScenarioStream{ctx: ctx}
	err := h.service.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          h.scenarioHead(liveProbeTimeoutMS(runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE)),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextGenerate{
				TextGenerate: &runtimev1.TextGenerateScenarioSpec{
					Input:     []*runtimev1.ChatMessage{{Role: "user", Content: "Stream a brief hello for Nimi liveprobe."}},
					MaxTokens: proto.Int32(64),
				},
			},
		},
	}, stream)
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	var textBuf strings.Builder
	var completed *runtimev1.ScenarioStreamCompleted
	for _, ev := range stream.events {
		if failed := ev.GetFailed(); failed != nil {
			return liveProbeExecResult{streamFail: failed}
		}
		if d := ev.GetDelta(); d != nil {
			if item := d.GetTextOutputItem(); item != nil {
				if tx := item.GetText(); tx != nil {
					textBuf.WriteString(tx.GetText())
				}
			}
		}
		if c := ev.GetCompleted(); c != nil {
			completed = c
		}
	}
	if completed == nil {
		return liveProbeExecResult{err: fmt.Errorf("text.generate stream ended without COMPLETED event (%d events)", len(stream.events))}
	}
	if strings.TrimSpace(textBuf.String()) == "" {
		return liveProbeExecResult{err: fmt.Errorf("text.generate stream completed with empty text output")}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("streamed %d chars across %d events", textBuf.Len(), len(stream.events))}
}

func (h *liveProbeProviderHarness) probeTextEmbed(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	ctx := h.intentContext(aicapabilities.TextEmbed, target)
	resp, err := h.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:          h.scenarioHead(liveProbeTimeoutMS(runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED)),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_EMBED,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextEmbed{
				TextEmbed: &runtimev1.TextEmbedScenarioSpec{
					Inputs: []string{"Nimi liveprobe embedding check."},
				},
			},
		},
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	count := outputVectorCount(resp.GetOutput())
	if count == 0 {
		return liveProbeExecResult{err: fmt.Errorf("text.embed returned zero vectors")}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("vectors=%d", count)}
}

func (h *liveProbeProviderHarness) probeTextRerank(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	ctx := h.intentContext(aicapabilities.TextRerank, target)
	resp, err := h.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:          h.scenarioHead(liveProbeTimeoutMS(runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK)),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_RERANK,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextRerank{
				TextRerank: &runtimev1.TextRerankScenarioSpec{
					Query:     "capital of France",
					Documents: []string{"Berlin is in Germany.", "Paris is the capital of France."},
				},
			},
		},
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	results := resp.GetOutput().GetTextRerank().GetResults()
	if len(results) == 0 {
		return liveProbeExecResult{err: fmt.Errorf("text.rerank returned empty results")}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("ranked=%d top_index=%d", len(results), results[0].GetIndex())}
}

func (h *liveProbeProviderHarness) probeTextDecide(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	ctx := h.intentContext(aicapabilities.TextDecide, target)
	resp, err := h.service.ExecuteScenario(ctx, &runtimev1.ExecuteScenarioRequest{
		Head:          h.scenarioHead(liveProbeTimeoutMS(runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE)),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_TextDecide{
				TextDecide: liveProbeDecideSpec(),
			},
		},
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	answers := resp.GetOutput().GetTextDecision().GetAnswers()
	if len(answers) == 0 {
		return liveProbeExecResult{err: fmt.Errorf("text.decide returned empty answers")}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("answers=%d", len(answers))}
}

func (h *liveProbeProviderHarness) probeTTS(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	speechText := "Hello from Nimi liveprobe."
	language := ""
	audioFormat := ""
	if strings.EqualFold(h.providerID, "dashscope") {
		speechText = liveProbeEnvFirstOrDefault("你好，这是 Nimi DashScope liveprobe。", "NIMI_LIVE_DASHSCOPE_TTS_TEXT")
		language = liveProbeEnvFirstOrDefault("zh", "NIMI_LIVE_DASHSCOPE_TTS_LANGUAGE")
		audioFormat = liveProbeEnvFirstOrDefault("mp3", "NIMI_LIVE_DASHSCOPE_TTS_AUDIO_FORMAT")
	}
	spec := &runtimev1.SpeechSynthesizeScenarioSpec{
		Text:        speechText,
		Language:    language,
		AudioFormat: audioFormat,
	}
	if voiceRef := resolveLiveProbeTTSVoiceRef(h.service, h.providerID, target.GetModelId()); voiceRef != "" {
		spec.VoiceRef = &runtimev1.VoiceReference{
			Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
			Reference: &runtimev1.VoiceReference_PresetVoiceId{
				PresetVoiceId: voiceRef,
			},
		}
	}
	return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE, aicapabilities.AudioSynthesize, target, &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{SpeechSynthesize: spec},
	})
}

func (h *liveProbeProviderHarness) probeSTT(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	inputs, mimeType, err := h.resolveLiveProbeTranscriptionAudioInputs()
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	return h.probeAsyncScenario(runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE, aicapabilities.AudioTranscribe, target, &runtimev1.ScenarioSpec{
		Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{
			SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
				MimeType: mimeType,
				Inputs:   inputs,
			},
		},
	})
}

func (h *liveProbeProviderHarness) probeAsyncScenario(
	scenarioType runtimev1.ScenarioType,
	capabilityContract string,
	target *runtimev1.CloudModelTarget,
	spec *runtimev1.ScenarioSpec,
) liveProbeExecResult {
	submitCtx, submitCancel := context.WithTimeout(h.intentContext(capabilityContract, target), time.Duration(liveProbeTimeoutMS(scenarioType))*time.Millisecond)
	defer submitCancel()
	submitResp, err := h.service.SubmitScenarioJob(submitCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:          h.scenarioHead(0),
		ScenarioType:  scenarioType,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec:          spec,
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	jobID := submitResp.GetJob().GetJobId()
	if liveProbeShouldOnlyVerifyAsyncAcceptance(h.providerID, scenarioType) {
		job, waitErr := waitLiveProbeScenarioJobAccepted(h.callerCtx, h.service, jobID, 45*time.Second)
		if waitErr != nil {
			return liveProbeExecResult{err: waitErr, job: job}
		}
		switch job.GetStatus() {
		case runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED,
			runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_SUBMITTED:
			return liveProbeExecResult{detail: fmt.Sprintf("async accepted status=%s provider_job_id=%s", job.GetStatus().String(), job.GetProviderJobId())}
		default:
			return liveProbeExecResult{
				err: fmt.Errorf("async acceptance failed with status=%s", job.GetStatus().String()),
				job: job,
			}
		}
	}
	wait := 6 * time.Minute
	if h.providerID == "vidu" {
		wait = 20 * time.Minute
	}
	terminalResp, waitErr := waitLiveProbeScenarioJob(h.callerCtx, h.service, jobID, wait)
	job := terminalResp.GetJob()
	if waitErr != nil {
		return liveProbeExecResult{err: waitErr, job: job}
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		return liveProbeExecResult{
			err: fmt.Errorf("scenario job status=%s", job.GetStatus().String()),
			job: job,
		}
	}
	if h.providerID == "vidu" {
		result, err := h.service.GetScenarioArtifacts(h.callerCtx, &runtimev1.GetScenarioArtifactsRequest{JobId: jobID})
		if err != nil {
			return liveProbeExecResult{err: err}
		}
		if len(result.GetArtifacts()) != 1 {
			return liveProbeExecResult{err: fmt.Errorf("completed Vidu job did not deliver exactly one artifact")}
		}
		artifact := result.GetArtifacts()[0]
		record, ok := h.service.runtimeArtifacts.Get(artifact.GetArtifactId())
		if !ok || record.Owner == nil || record.Owner.AppID != liveProbeAppID || record.Owner.SubjectUserID != liveProbeUserID || len(record.Bytes) == 0 {
			return liveProbeExecResult{err: fmt.Errorf("missing owned artifact bytes for job %s", jobID)}
		}
		ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "video/mp4": ".mp4", "audio/wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a"}[artifact.GetMimeType()]
		if ext == "" {
			return liveProbeExecResult{err: fmt.Errorf("unexpected Vidu artifact format %q", artifact.GetMimeType())}
		}
		dir := resolveLiveProbeReportDir()
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return liveProbeExecResult{err: err}
		}
		if err := os.WriteFile(filepath.Join(dir, jobID+ext), record.Bytes, 0o600); err != nil {
			return liveProbeExecResult{err: err}
		}
		return liveProbeExecResult{detail: fmt.Sprintf("job_id=%s provider_task_id=%s artifact=%s bytes=%d credits=%v", jobID, job.GetProviderJobId(), jobID+ext, len(record.Bytes), artifact.GetMetadata().AsMap()["credits"])}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("completed job_id=%s artifacts=%d", job.GetJobId(), len(job.GetArtifacts()))}
}

func (h *liveProbeProviderHarness) probeVoiceCreate(
	target *runtimev1.CloudModelTarget,
	creationSource runtimev1.VoiceCreationSource,
) liveProbeExecResult {
	spec := &runtimev1.ScenarioSpec{}
	switch creationSource {
	case runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_REFERENCE_AUDIO:
		refInputs, refInput, err := h.resolveLiveProbeVoiceReferenceAudioInput()
		if err != nil {
			return liveProbeExecResult{err: err}
		}
		spec.Spec = &runtimev1.ScenarioSpec_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Inputs: refInputs,
				Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: refInput},
			},
		}
	case runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_TEXT_DESCRIPTION:
		previewText := liveProbeEnvFirstOrDefault(
			"Hello from Nimi liveprobe text-description voice creation.",
			"NIMI_LIVE_"+h.envToken+"_VOICE_TEXT_DESCRIPTION_PREVIEW_TEXT",
			"NIMI_LIVE_VOICE_TEXT_DESCRIPTION_PREVIEW_TEXT",
		)
		spec.Spec = &runtimev1.ScenarioSpec_VoiceCreate{
			VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
				Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{
					TextDescription: &runtimev1.VoiceT2VInput{
						InstructionText: liveProbeVoiceTextDescriptionInstruction,
						PreviewText:     previewText,
					},
				},
			},
		}
	default:
		return liveProbeExecResult{err: fmt.Errorf("unsupported voice creation source: %v", creationSource)}
	}

	submitCtx, submitCancel := context.WithTimeout(h.intentContext(aicapabilities.VoiceCreate, target), 120*time.Second)
	defer submitCancel()
	submitResp, err := h.service.SubmitScenarioJob(submitCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:          h.scenarioHead(0),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec:          spec,
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	terminalResp, waitErr := waitLiveProbeScenarioJob(h.callerCtx, h.service, submitResp.GetJob().GetJobId(), 6*time.Minute)
	job := terminalResp.GetJob()
	if waitErr != nil {
		return liveProbeExecResult{err: waitErr, job: job}
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		return liveProbeExecResult{
			err: fmt.Errorf("voice.create job status=%s", job.GetStatus().String()),
			job: job,
		}
	}
	voiceAssetID := strings.TrimSpace(terminalResp.GetVoiceCreate().GetAsset().GetVoiceAssetId())
	if voiceAssetID == "" || terminalResp.GetVoiceCreate().GetVoiceReference().GetVoiceAssetId() != voiceAssetID {
		return liveProbeExecResult{err: fmt.Errorf("voice.create completed without canonical VoiceCreateResult asset reference")}
	}
	defer func() {
		_, _ = h.service.DeleteVoiceAsset(h.callerCtx, &runtimev1.DeleteVoiceAssetRequest{VoiceAssetId: voiceAssetID})
	}()

	if strings.EqualFold(h.providerID, "mimo") {
		if synthRes := h.probeSpeechSynthesizeWithVoiceAsset(target, voiceAssetID); synthRes.err != nil || synthRes.job != nil {
			return synthRes
		}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("created and cleaned up voice_asset_id=%s", voiceAssetID)}
}

func (h *liveProbeProviderHarness) probeSpeechSynthesizeWithVoiceAsset(voiceTarget *runtimev1.CloudModelTarget, voiceAssetID string) liveProbeExecResult {
	ttsTarget, err := h.buildCloudModelTarget(
		aicapabilities.AudioSynthesize,
		voiceTarget.GetModelId(),
		"",
		voiceTarget.GetTargetSource(),
		nil,
	)
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	submitCtx, submitCancel := context.WithTimeout(h.intentContext(aicapabilities.AudioSynthesize, ttsTarget), 120*time.Second)
	defer submitCancel()
	submitResp, err := h.service.SubmitScenarioJob(submitCtx, &runtimev1.SubmitScenarioJobRequest{
		Head:          h.scenarioHead(0),
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_SYNTHESIZE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_SpeechSynthesize{
				SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{
					Text: "Hello from Nimi liveprobe voice asset synthesis.",
					VoiceRef: &runtimev1.VoiceReference{
						Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_VOICE_ASSET,
						Reference: &runtimev1.VoiceReference_VoiceAssetId{
							VoiceAssetId: voiceAssetID,
						},
					},
				},
			},
		},
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	terminalResp, waitErr := waitLiveProbeScenarioJob(h.callerCtx, h.service, submitResp.GetJob().GetJobId(), 6*time.Minute)
	job := terminalResp.GetJob()
	if waitErr != nil {
		return liveProbeExecResult{err: waitErr, job: job}
	}
	if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		return liveProbeExecResult{err: fmt.Errorf("voice asset tts job status=%s", job.GetStatus().String()), job: job}
	}
	artifactsResp, err := h.service.GetScenarioArtifacts(h.callerCtx, &runtimev1.GetScenarioArtifactsRequest{JobId: job.GetJobId()})
	if err != nil {
		return liveProbeExecResult{err: fmt.Errorf("GetScenarioArtifacts(%s): %w", job.GetJobId(), err)}
	}
	if len(artifactsResp.GetArtifacts()) == 0 {
		return liveProbeExecResult{err: fmt.Errorf("voice asset tts returned no artifacts")}
	}
	first := artifactsResp.GetArtifacts()[0]
	if len(first.GetBytes()) == 0 && strings.TrimSpace(first.GetUri()) == "" {
		return liveProbeExecResult{err: fmt.Errorf("voice asset tts artifact has neither bytes nor uri")}
	}
	return liveProbeExecResult{}
}

func (h *liveProbeProviderHarness) probeRealtime(target *runtimev1.CloudModelTarget) liveProbeExecResult {
	interactionMode := runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_OWNER_CONTROLLED
	turnDetection := runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_SERVER_VAD
	switch strings.TrimSpace(target.GetWireDialect()) {
	case "gemini.bidi_ws", "openai.live_ws":
		interactionMode = runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS
		turnDetection = runtimev1.AiRealtimeTurnDetectionMode_AI_REALTIME_TURN_DETECTION_MODE_UNSPECIFIED
	}

	ctx := h.intentContext(aicapabilities.RealtimeInteract, target)
	openResp, err := h.service.OpenRealtimeSession(ctx, &runtimev1.OpenRealtimeSessionRequest{
		InputAudio: &runtimev1.AiRealtimeAudioFormat{
			Codec:             runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
			SampleRateHz:      16000,
			ChannelCount:      1,
			FrameDurationMs:   20,
			MaximumFrameBytes: 640,
		},
		AudioOutputEnabled: true,
		TurnDetection:      turnDetection,
		InitialInstruction: "You are a concise Nimi liveprobe realtime verification assistant.",
		InteractionMode:    interactionMode,
	})
	if err != nil {
		return liveProbeExecResult{err: err}
	}
	sessionID := strings.TrimSpace(openResp.GetRealtimeSessionId())
	if sessionID == "" {
		return liveProbeExecResult{err: fmt.Errorf("OpenRealtimeSession returned empty realtime_session_id")}
	}
	_, closeErr := h.service.CloseRealtimeSession(h.callerCtx, &runtimev1.CloseRealtimeSessionRequest{
		RealtimeSessionId: sessionID,
		Generation:        openResp.GetGeneration(),
	})
	if closeErr != nil {
		return liveProbeExecResult{err: fmt.Errorf("CloseRealtimeSession(%s): %w", sessionID, closeErr)}
	}
	return liveProbeExecResult{detail: fmt.Sprintf("opened and closed session_id=%s channel_id=%s", sessionID, openResp.GetChannelId())}
}

// ---------------------------------------------------------------------------
// Matrix Filter & Probe Enumeration Helpers
// ---------------------------------------------------------------------------

func parseLiveProbeEnvFilter(key string) map[string]bool {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	out := map[string]bool{}
	for _, part := range strings.Split(raw, ",") {
		if trimmed := strings.ToLower(strings.TrimSpace(part)); trimmed != "" {
			out[trimmed] = true
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func liveProbeOrderedCloudProviders() []string {
	providers := make([]string, 0, len(connector.ProviderDialectPolicies))
	for providerID := range connector.ProviderDialectPolicies {
		if strings.TrimSpace(providerID) == "" || providerID == "local" {
			continue
		}
		providers = append(providers, providerID)
	}
	sort.Strings(providers)
	return providers
}

type liveProbeCapabilityTask struct {
	capability string
	probeKind  string
}

func liveProbeTasksForProvider(providerID string, policy connector.ProviderDialectPolicy) []liveProbeCapabilityTask {
	record, hasRecord := providerregistry.Lookup(providerID)
	var tasks []liveProbeCapabilityTask
	for _, capName := range liveProbeCanonicalCapabilities {
		if policy.DefaultByCapability[capName] == "" && len(policy.SelectableByCapability[capName]) == 0 {
			continue
		}
		switch capName {
		case aicapabilities.TextGenerate:
			tasks = append(tasks,
				liveProbeCapabilityTask{capability: capName, probeKind: "generate"},
				liveProbeCapabilityTask{capability: capName, probeKind: "stream"},
			)
		case aicapabilities.TextEmbed:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "embed"})
		case aicapabilities.TextRerank:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "rerank"})
		case aicapabilities.TextDecide:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "decide"})
		case aicapabilities.ImageGenerate:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "image"})
		case aicapabilities.VideoGenerate:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "video"})
		case aicapabilities.WorldGenerate:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "world"})
		case aicapabilities.AudioSynthesize:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "tts"})
		case aicapabilities.AudioTranscribe:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "stt"})
		case aicapabilities.VoiceCreate:
			reference, description := record.SupportsVoiceReferenceAudio, record.SupportsVoiceTextDescription
			if !hasRecord || (!reference && !description) {
				for _, id := range policy.SelectableByCapability[capName] {
					if d, err := connector.CloudDialectRegistry().ResolveVoice(id); err == nil {
						ref := d.HandlePolicy()
						reference = reference || ref.SupportsReferenceAudio
						description = description || ref.SupportsTextDescription
					}
				}
			}
			if reference {
				tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "voice_reference_audio"})
			}
			if description {
				tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "voice_text_description"})
			}
		case aicapabilities.MusicGenerate:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "music"})
		case aicapabilities.SoundEffectGenerate:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "sfx"})
		case aicapabilities.RealtimeInteract:
			tasks = append(tasks, liveProbeCapabilityTask{capability: capName, probeKind: "realtime"})
		}
	}
	return tasks
}

// ---------------------------------------------------------------------------
// Live Conformance Matrix Test Entrypoint
// ---------------------------------------------------------------------------

func TestLiveProbeCloudProviderMatrix(t *testing.T) {
	providerFilter := parseLiveProbeEnvFilter("NIMI_LIVE_PROVIDERS")
	capabilityFilter := parseLiveProbeEnvFilter("NIMI_LIVE_CAPABILITIES")
	modeFilter := parseLiveProbeEnvFilter("NIMI_LIVE_MODES")

	recorder := newLiveProbeReportRecorder()
	t.Cleanup(func() {
		jsonPath, mdPath, err := recorder.WriteReports()
		if err != nil {
			t.Logf("liveprobe conformance report write warning: %v", err)
			return
		}
		summary := recorder.Snapshot().Summary
		t.Logf("liveprobe conformance summary: total=%d PASS=%d FAIL=%d NOT-VERIFIED=%d",
			summary.Total, summary.Pass, summary.Fail, summary.NotVerified)
		t.Logf("liveprobe conformance reports: json=%s md=%s", jsonPath, mdPath)
	})

	for _, providerID := range liveProbeOrderedCloudProviders() {
		providerID := providerID
		if providerFilter != nil && !providerFilter[strings.ToLower(providerID)] {
			continue
		}
		policy := connector.ProviderDialectPolicies[providerID]
		tasks := liveProbeTasksForProvider(providerID, policy)
		if len(tasks) == 0 {
			continue
		}

		t.Run(providerID, func(t *testing.T) {
			harness, harnessErr := newLiveProbeProviderHarness(t, providerID, policy)
			if harnessErr != nil {
				for _, mode := range liveProbeTargetModes {
					modeLabel := targetSourceLabel(mode)
					if modeFilter != nil && !modeFilter[strings.ToLower(modeLabel)] {
						continue
					}
					for _, task := range tasks {
						if capabilityFilter != nil && !capabilityFilter[strings.ToLower(task.capability)] && !capabilityFilter[strings.ToLower(task.probeKind)] {
							continue
						}
						outcome := liveProbeOutcomeNotVerified
						if !isLiveProbePrerequisiteError(harnessErr) {
							outcome = liveProbeOutcomeFail
						}
						recorder.Record(liveProbeCellResult{
							Provider:     providerID,
							TargetSource: modeLabel,
							Capability:   task.capability,
							ProbeKind:    task.probeKind,
							WireDialect:  policy.DefaultByCapability[task.capability],
							Outcome:      outcome,
							Detail:       sanitizeLiveProbeDetail(harnessErr.Error()),
						})
					}
				}
				if isLiveProbePrerequisiteError(harnessErr) {
					t.Skipf("NOT-VERIFIED [%s]: %v", providerID, harnessErr)
				}
				t.Fatalf("FAIL [%s]: %v", providerID, harnessErr)
			}

			for _, mode := range liveProbeTargetModes {
				mode := mode
				modeLabel := targetSourceLabel(mode)
				if modeFilter != nil && !modeFilter[strings.ToLower(modeLabel)] {
					continue
				}

				t.Run(strings.ToLower(modeLabel), func(t *testing.T) {
					if mode == runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DISCOVERED {
						t.Run("list_models_live", func(t *testing.T) {
							start := time.Now()
							if !policy.SupportsLiveDiscovery {
								recorder.Record(liveProbeCellResult{
									Provider:     providerID,
									TargetSource: modeLabel,
									Capability:   "connector.discovery",
									ProbeKind:    "list_models_live",
									Outcome:      liveProbeOutcomeNotVerified,
									DurationMS:   time.Since(start).Milliseconds(),
									Detail:       "provider policy does not support LIVE discovery",
								})
								t.Skipf("NOT-VERIFIED [%s/DISCOVERED/discovery]: live discovery unsupported by policy", providerID)
							}
							models, discErr := harness.liveDiscoveredCatalog()
							dur := time.Since(start).Milliseconds()
							if discErr != nil {
								info := classifyLiveProbeFailure(discErr, nil, nil, harness.apiKey)
								outcome := liveProbeOutcomeFail
								if info.QuotaOrRateLimit {
									outcome = liveProbeOutcomeNotVerified
								}
								recorder.Record(liveProbeCellResult{
									Provider:        providerID,
									TargetSource:    modeLabel,
									Capability:      "connector.discovery",
									ProbeKind:       "list_models_live",
									Outcome:         outcome,
									DurationMS:      dur,
									ReasonCode:      info.ReasonCode.String(),
									DiagnosticLayer: info.DiagnosticLayer,
									UpstreamStatus:  info.UpstreamStatus,
									UpstreamCode:    info.UpstreamCode,
									Detail:          info.Detail,
								})
								if outcome == liveProbeOutcomeNotVerified {
									t.Skipf("NOT-VERIFIED [%s/DISCOVERED/discovery]: quota/rate-limit/balance status=%d reason=%s detail=%s",
										providerID, info.UpstreamStatus, info.ReasonCode.String(), info.Detail)
								}
								t.Fatalf("FAIL [%s/DISCOVERED/discovery]: reason=%s status=%d detail=%s",
									providerID, info.ReasonCode.String(), info.UpstreamStatus, info.Detail)
							}
							recorder.Record(liveProbeCellResult{
								Provider:     providerID,
								TargetSource: modeLabel,
								Capability:   "connector.discovery",
								ProbeKind:    "list_models_live",
								Outcome:      liveProbeOutcomePass,
								DurationMS:   dur,
								Detail:       fmt.Sprintf("discovered %d live models", len(models)),
							})
						})
					}

					for _, task := range tasks {
						task := task
						if capabilityFilter != nil && !capabilityFilter[strings.ToLower(task.capability)] && !capabilityFilter[strings.ToLower(task.probeKind)] {
							continue
						}
						dialects := harness.resolveDialectsForCell(task.capability, mode)
						if len(dialects) == 0 {
							dialects = []string{""}
						}
						for _, reqDialect := range dialects {
							reqDialect := reqDialect
							subtestName := task.probeKind
							if len(dialects) > 1 && reqDialect != "" {
								subtestName = task.probeKind + "/" + reqDialect
							}
							t.Run(subtestName, func(t *testing.T) {
								start := time.Now()
								target, targetErr := harness.resolveTargetForCell(task.capability, task.probeKind, mode, reqDialect)
								if targetErr != nil {
									dur := time.Since(start).Milliseconds()
									if isLiveProbePrerequisiteError(targetErr) {
										recorder.Record(liveProbeCellResult{
											Provider:     providerID,
											TargetSource: modeLabel,
											Capability:   task.capability,
											ProbeKind:    task.probeKind,
											WireDialect:  reqDialect,
											Outcome:      liveProbeOutcomeNotVerified,
											DurationMS:   dur,
											Detail:       sanitizeLiveProbeDetail(targetErr.Error(), harness.apiKey),
										})
										t.Skipf("NOT-VERIFIED [%s/%s/%s]: %v", providerID, modeLabel, subtestName, targetErr)
									}
									info := classifyLiveProbeFailure(targetErr, nil, nil, harness.apiKey)
									outcome := liveProbeOutcomeFail
									if info.QuotaOrRateLimit {
										outcome = liveProbeOutcomeNotVerified
									}
									recorder.Record(liveProbeCellResult{
										Provider:        providerID,
										TargetSource:    modeLabel,
										Capability:      task.capability,
										ProbeKind:       task.probeKind,
										WireDialect:     reqDialect,
										Outcome:         outcome,
										DurationMS:      dur,
										ReasonCode:      info.ReasonCode.String(),
										DiagnosticLayer: info.DiagnosticLayer,
										UpstreamStatus:  info.UpstreamStatus,
										UpstreamCode:    info.UpstreamCode,
										Detail:          info.Detail,
									})
									if outcome == liveProbeOutcomeNotVerified {
										t.Skipf("NOT-VERIFIED [%s/%s/%s]: quota/rate-limit/balance status=%d reason=%s detail=%s",
											providerID, modeLabel, subtestName, info.UpstreamStatus, info.ReasonCode.String(), info.Detail)
									}
									t.Fatalf("FAIL [%s/%s/%s]: %v", providerID, modeLabel, subtestName, targetErr)
								}

								execRes := harness.executeProbeCell(task.capability, task.probeKind, target)
								dur := time.Since(start).Milliseconds()

								if execRes.err == nil && execRes.streamFail == nil && execRes.job == nil {
									recorder.Record(liveProbeCellResult{
										Provider:     providerID,
										TargetSource: modeLabel,
										Capability:   task.capability,
										ProbeKind:    task.probeKind,
										WireDialect:  target.GetWireDialect(),
										ModelID:      target.GetModelId(),
										Outcome:      liveProbeOutcomePass,
										DurationMS:   dur,
										Detail:       sanitizeLiveProbeDetail(execRes.detail, harness.apiKey),
									})
									return
								}

								if isLiveProbePrerequisiteError(execRes.err) {
									recorder.Record(liveProbeCellResult{
										Provider:     providerID,
										TargetSource: modeLabel,
										Capability:   task.capability,
										ProbeKind:    task.probeKind,
										WireDialect:  target.GetWireDialect(),
										ModelID:      target.GetModelId(),
										Outcome:      liveProbeOutcomeNotVerified,
										DurationMS:   dur,
										Detail:       sanitizeLiveProbeDetail(execRes.err.Error(), harness.apiKey),
									})
									t.Skipf("NOT-VERIFIED [%s/%s/%s]: %v", providerID, modeLabel, subtestName, execRes.err)
								}

								info := classifyLiveProbeFailure(execRes.err, execRes.job, execRes.streamFail, harness.apiKey)
								outcome := liveProbeOutcomeFail
								if info.QuotaOrRateLimit {
									outcome = liveProbeOutcomeNotVerified
								}
								recorder.Record(liveProbeCellResult{
									Provider:        providerID,
									TargetSource:    modeLabel,
									Capability:      task.capability,
									ProbeKind:       task.probeKind,
									WireDialect:     target.GetWireDialect(),
									ModelID:         target.GetModelId(),
									Outcome:         outcome,
									DurationMS:      dur,
									ReasonCode:      info.ReasonCode.String(),
									DiagnosticLayer: info.DiagnosticLayer,
									UpstreamStatus:  info.UpstreamStatus,
									UpstreamCode:    info.UpstreamCode,
									Detail:          info.Detail,
								})
								if outcome == liveProbeOutcomeNotVerified {
									t.Skipf("NOT-VERIFIED [%s/%s/%s model=%s dialect=%s]: quota/rate-limit/balance status=%d reason=%s detail=%s",
										providerID, modeLabel, subtestName, target.GetModelId(), target.GetWireDialect(), info.UpstreamStatus, info.ReasonCode.String(), info.Detail)
								}
								t.Fatalf("FAIL [%s/%s/%s model=%s dialect=%s]: reason=%s layer=%s status=%d code=%s detail=%s",
									providerID, modeLabel, subtestName, target.GetModelId(), target.GetWireDialect(),
									info.ReasonCode.String(), info.DiagnosticLayer, info.UpstreamStatus, info.UpstreamCode, info.Detail)
							})
						}
					}
				})
			}
		})
	}
}

// ---------------------------------------------------------------------------
// Offline Harness Invariant Tests (safe under -tags=liveprobe without network)
// ---------------------------------------------------------------------------

func TestLiveProbeCanonicalCloudContextTarget(t *testing.T) {
	harness := &liveProbeProviderHarness{
		providerID:  "openai",
		envToken:    "OPENAI",
		policy:      connector.ProviderDialectPolicies["openai"],
		connectorID: liveProbeCloudConnectorID("openai"),
		callerCtx:   scenarioJobUserContext(liveProbeAppID, liveProbeUserID),
	}
	for _, src := range liveProbeTargetModes {
		target, err := harness.buildCloudModelTarget(aicapabilities.TextGenerate, "gpt-4o-mini", "", src, nil)
		if err != nil {
			t.Fatalf("buildCloudModelTarget(%v): %v", src, err)
		}
		ctx := harness.intentContext(aicapabilities.TextGenerate, target)
		intent, ok := executionintent.FromContext(ctx)
		if !ok || !intent.IsAIConfigCloud() || intent.CloudTarget != nil {
			t.Fatalf("expected canonical AIConfig cloud intent without legacy CloudTarget: %+v", intent)
		}
		if intent.ModelID() != "gpt-4o-mini" || intent.Provider() != "openai" || intent.ConnectorID() != harness.connectorID {
			t.Fatalf("unexpected intent identity: model=%q provider=%q connector=%q", intent.ModelID(), intent.Provider(), intent.ConnectorID())
		}
		if intent.WireDialect() != nimillm.DialectOpenAIResponses {
			t.Fatalf("wire dialect = %q, want %q", intent.WireDialect(), nimillm.DialectOpenAIResponses)
		}
		if intent.CloudModelTarget.GetTargetSource() != src {
			t.Fatalf("target_source = %v, want %v", intent.CloudModelTarget.GetTargetSource(), src)
		}
	}
}

func TestLiveProbeOutcomeClassificationQuotaAndBalanceAcrossAnyProvider(t *testing.T) {
	cases := []struct {
		name       string
		err        error
		job        *runtimev1.ScenarioJob
		streamFail *runtimev1.ScenarioStreamFailed
		wantQuota  bool
	}{
		{
			name: "diagnostic HTTP 402 payment required",
			err: aidiagnostic.New(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         "openai.responses",
				UpstreamStatus:  aidiagnostic.StatusPtr(http.StatusPaymentRequired),
				UpstreamCode:    "insufficient_balance",
				UpstreamMessage: "payment required for account",
			}, "provider balance exhausted"),
			wantQuota: true,
		},
		{
			name: "diagnostic HTTP 429 rate limited",
			err: aidiagnostic.New(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         "anthropic.messages",
				UpstreamStatus:  aidiagnostic.StatusPtr(http.StatusTooManyRequests),
				UpstreamCode:    "rate_limit_error",
				UpstreamMessage: "rate limit exceeded",
				Retryable:       true,
			}, "rate limited"),
			wantQuota: true,
		},
		{
			name: "async job 402 diagnostic",
			job: &runtimev1.ScenarioJob{
				Status:     runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED,
				ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
				Diagnostic: &runtimev1.ExecutionDiagnostic{
					Layer:          runtimev1.RejectionLayer_REJECTION_LAYER_UPSTREAM_OR_ENGINE,
					UpstreamStatus: proto.Int32(http.StatusPaymentRequired),
				},
			},
			wantQuota: true,
		},
		{
			name: "stream failed 429 diagnostic",
			streamFail: &runtimev1.ScenarioStreamFailed{
				ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
				Diagnostic: &runtimev1.ExecutionDiagnostic{
					Layer:          runtimev1.RejectionLayer_REJECTION_LAYER_UPSTREAM_OR_ENGINE,
					UpstreamStatus: proto.Int32(http.StatusTooManyRequests),
				},
			},
			wantQuota: true,
		},
		{
			name: "500 internal provider failure remains FAIL",
			err: aidiagnostic.New(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.UpstreamOrEngine,
				Dialect:         "openai.responses",
				UpstreamStatus:  aidiagnostic.StatusPtr(http.StatusInternalServerError),
				UpstreamMessage: "internal server error",
			}, "provider internal failure"),
			wantQuota: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			info := classifyLiveProbeFailure(tc.err, tc.job, tc.streamFail)
			if info.QuotaOrRateLimit != tc.wantQuota {
				t.Fatalf("QuotaOrRateLimit = %v, want %v (info=%+v)", info.QuotaOrRateLimit, tc.wantQuota, info)
			}
		})
	}
}

func TestLiveProbeVolcengineVideoUsesCanonicalMediaInputs(t *testing.T) {
	t.Setenv("NIMI_LIVE_VOLCENGINE_VIDEO_PROMPT", "")
	t.Setenv("NIMI_LIVE_VOLCENGINE_SEEDANCE_PROMPT", "")
	t.Setenv("NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_IMAGE_1_URL", "")
	t.Setenv("NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_IMAGE_2_URL", "")
	t.Setenv("NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_VIDEO_1_URL", "")
	t.Setenv("NIMI_LIVE_VOLCENGINE_VIDEO_REFERENCE_AUDIO_1_URL", "")

	spec := liveProbeVideoGenerateSpec("volcengine", "doubao-seedance-2-0-260128")
	if spec == nil || strings.TrimSpace(spec.GetPrompt()) == "" {
		t.Fatalf("expected non-empty prompt on Seedance video spec: %+v", spec)
	}
	if len(spec.GetInputs()) != 4 {
		t.Fatalf("expected 4 canonical MediaInputItem entries, got %d", len(spec.GetInputs()))
	}
	wantKinds := []runtimev1.MediaKind{
		runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		runtimev1.MediaKind_MEDIA_KIND_VIDEO,
		runtimev1.MediaKind_MEDIA_KIND_AUDIO,
	}
	for i, wantKind := range wantKinds {
		item := spec.GetInputs()[i]
		if item.GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE ||
			item.GetMediaKind() != wantKind ||
			strings.TrimSpace(item.GetRef().GetHttpsUrl()) == "" {
			t.Fatalf("input[%d] = %+v, want reference kind=%v https_url!=empty", i, item, wantKind)
		}
	}
}

func TestLiveProbeReportWritesJSONAndMarkdown(t *testing.T) {
	outDir := filepath.Join(t.TempDir(), "conformance-reports")
	t.Setenv("NIMI_LIVE_REPORT_DIR", outDir)

	recorder := newLiveProbeReportRecorder()
	recorder.Record(liveProbeCellResult{
		Provider:     "openai",
		TargetSource: "CATALOG",
		Capability:   aicapabilities.TextGenerate,
		ProbeKind:    "generate",
		WireDialect:  nimillm.DialectOpenAIResponses,
		ModelID:      "gpt-4o-mini",
		Outcome:      liveProbeOutcomePass,
		DurationMS:   420,
		Detail:       "received 18 chars",
	})
	recorder.Record(liveProbeCellResult{
		Provider:       "anthropic",
		TargetSource:   "DIRECT",
		Capability:     aicapabilities.TextGenerate,
		ProbeKind:      "stream",
		WireDialect:    "anthropic.messages",
		ModelID:        "claude-day0",
		Outcome:        liveProbeOutcomeNotVerified,
		UpstreamStatus: http.StatusTooManyRequests,
		ReasonCode:     runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED.String(),
		Detail:         "rate limited",
	})

	jsonPath, mdPath, err := recorder.WriteReports()
	if err != nil {
		t.Fatalf("WriteReports: %v", err)
	}
	rawJSON, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatalf("read json report: %v", err)
	}
	var parsed liveProbeReport
	if err := json.Unmarshal(rawJSON, &parsed); err != nil {
		t.Fatalf("unmarshal json report: %v", err)
	}
	if parsed.Summary.Total != 2 || parsed.Summary.Pass != 1 || parsed.Summary.NotVerified != 1 || parsed.Summary.Fail != 0 {
		t.Fatalf("unexpected report summary: %+v", parsed.Summary)
	}
	rawMD, err := os.ReadFile(mdPath)
	if err != nil {
		t.Fatalf("read markdown report: %v", err)
	}
	if !strings.Contains(string(rawMD), "# Nimi Liveprobe Conformance Report") || !strings.Contains(string(rawMD), "**NOT-VERIFIED**") {
		t.Fatalf("unexpected markdown content:\n%s", string(rawMD))
	}
}
