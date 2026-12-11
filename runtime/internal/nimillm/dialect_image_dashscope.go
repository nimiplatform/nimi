package nimillm

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ AsyncImageDialect          = (*DashScopeImagesDialect)(nil)
	_ AsyncTaskCancelableDialect = (*DashScopeImagesDialect)(nil)
)

const (
	dashScopeImagesDefaultSubmitPath = "/api/v1/services/aigc/image-generation/generation"
	dashScopeImagesText2ImagePath    = "/api/v1/services/aigc/text2image/image-synthesis"
	dashScopeTaskQueryPathTemplate   = "/api/v1/tasks/{task_id}"
)

// DashScopeImagesDialect implements AsyncImageDialect for the canonical D-02
// wire dialect "dashscope.images" using DashScope's asynchronous task submit
// and polling API without any model_id allowlists.
type DashScopeImagesDialect struct{}

// NewDashScopeImagesDialect constructs a DashScopeImagesDialect.
func NewDashScopeImagesDialect() *DashScopeImagesDialect {
	return &DashScopeImagesDialect{}
}

func (d *DashScopeImagesDialect) ID() string         { return DialectDashScopeImages }
func (d *DashScopeImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *DashScopeImagesDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleMask: {
				Role:             mediacustody.RoleMask,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": true,
			"n":               true,
			"size":            true,
			"aspect_ratio":    true,
			"quality":         true,
			"style":           true,
			"output_format":   true,
			"seed":            true,
			"render_options":  true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
			mediacustody.RoleMask:      true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *DashScopeImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *DashScopeImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeImages, status, body, hdr)
}

func (d *DashScopeImagesDialect) SubmitImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "image request is required", nil)
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return nil, dialectInputError(d.ID(), "prompt", "image prompt is required", nil)
	}
	if req.N < 0 {
		return nil, dialectInputError(d.ID(), "n", "image count n must be non-negative", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if req.Strength != nil {
		return nil, dialectSurfaceError(d.ID(), "strength", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return nil, dialectSurfaceError(d.ID(), "guidance_scale", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return nil, dialectSurfaceError(d.ID(), "steps", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.images does not support steps")
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt != "" && wantFmt != "png" && wantFmt != "jpeg" && wantFmt != "webp" {
		return nil, dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("dashscope.images does not support output_format %q", req.OutputFormat))
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	masks := orderedMediaByRole(media, mediacustody.RoleMask)
	allImages := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	allImages = append(allImages, sources...)
	allImages = append(allImages, refs...)

	useText2Image := dialectQuirkFlag(target.Quirks, "text2image")
	submitPath := dashScopeImagesDefaultSubmitPath
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
		if strings.Contains(strings.ToLower(submitPath), "text2image") {
			useText2Image = true
		}
	} else if useText2Image {
		submitPath = dashScopeImagesText2ImagePath
	}

	var input map[string]any
	if useText2Image {
		input = map[string]any{"prompt": prompt}
		if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
			input["negative_prompt"] = neg
		}
	} else {
		content := make([]any, 0, 1+len(allImages))
		content = append(content, map[string]any{"text": prompt})
		for _, item := range allImages {
			encoded, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			content = append(content, map[string]any{"image": encoded})
		}
		input = map[string]any{
			"messages": []any{
				map[string]any{
					"role":    "user",
					"content": content,
				},
			},
		}
	}

	params := map[string]any{}
	if req.N > 0 {
		params["n"] = req.N
	}
	if size := normalizeDashScopeImageSize(req.Size); size != "" {
		params["size"] = size
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		params["aspect_ratio"] = ratio
	}
	if quality := strings.TrimSpace(req.Quality); quality != "" {
		params["quality"] = quality
	}
	if style := strings.TrimSpace(req.Style); style != "" {
		params["style"] = style
	}
	if req.Seed != nil {
		params["seed"] = *req.Seed
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" && !useText2Image {
		params["negative_prompt"] = neg
	}
	if wantFmt != "" {
		params["format"] = wantFmt
	}
	if len(masks) > 0 {
		maskVal, err := encodeDialectMediaDataURI(ctx, d.ID(), media, masks[0], "image/png")
		if err != nil {
			return nil, err
		}
		params["mask"] = maskVal
	}
	for k, v := range req.RenderOptions {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key == "" || val == "" {
			continue
		}
		params[key] = val
	}

	payload := map[string]any{
		"model": wireModelID(target),
		"input": input,
	}
	if len(params) > 0 {
		payload["parameters"] = params
	}

	baseURL, queryTemplate, err := resolveDashScopeDialectBaseAndQuery(d.ID(), target)
	if err != nil {
		return nil, err
	}
	submitURL := JoinURL(baseURL, submitPath)
	asyncTarget := visualWithExtraHeaders(target, map[string]string{"X-DashScope-Async": "enable"})

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, asyncTarget, http.MethodPost, submitURL, "", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := extractDashScopeDialectTaskID(submitResp)
	if taskID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "task_id", "dashscope.images submit response missing task_id", nil))
	}

	expectedMIME := "image/png"
	var extra map[string]string
	if wantFmt != "" {
		expectedMIME = "image/" + wantFmt
		extra = map[string]string{"requested_format": wantFmt}
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, expectedMIME, maxDialectImageRespBytes, extra)
}

func (d *DashScopeImagesDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	_, expectedTemplate, err := resolveDashScopeDialectBaseAndQuery(d.ID(), target)
	if err != nil {
		return err
	}
	if receipt.QueryPathTemplate != expectedTemplate && receipt.QueryPathTemplate != dashScopeTaskQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "dashscope.images receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *DashScopeImagesDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve dashscope.images query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &resp); err != nil {
		return "", nil, err
	}
	if returnedID := extractDashScopeDialectTaskID(resp); returnedID != "" && returnedID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "task_id", "dashscope.images poll response task_id mismatch", nil)
	}

	rawStatus := FirstNonEmpty(
		ValueAsString(MapField(resp["output"], "task_status")),
		ValueAsString(resp["task_status"]),
		ValueAsString(resp["status"]),
	)
	normStatus := strings.ToLower(strings.TrimSpace(rawStatus))
	switch normStatus {
	case "pending", "queued", "submitted":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "running", "processing", "in_progress":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "canceled", "cancelled":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{
			State:          AsyncTaskStateCanceled,
			ProviderStatus: rawStatus,
		}, nil
	case "failed", "error", "expired", "unknown":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawStatus,
			Diagnostic:     &diag,
		}, nil
	case "succeeded", "success", "succeed", "completed":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "task_status", fmt.Sprintf("unrecognized dashscope.images task_status %q", rawStatus), nil)
	}

	urls := extractDashScopeImageURLs(resp)
	if len(urls) == 0 {
		return "", nil, dialectWireDecodeError(d.ID(), "output", "dashscope.images succeeded without output image URLs", nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(urls))
	uris := make(map[string]string, len(urls))
	mimeType := FirstNonEmpty(receipt.ExpectedMIME, "image/png")
	for idx, rawURL := range urls {
		if !validNativeVideoArtifactURL(rawURL) {
			return "", nil, dialectWireDecodeError(d.ID(), "output.url", "dashscope.images output image URL is invalid", nil)
		}
		art := BinaryArtifact(mimeType, nil, map[string]any{
			"dialect": d.ID(),
			"index":   idx,
		})
		art.ArtifactId = fmt.Sprintf("%s-%d", receipt.TaskID, idx)
		art.Bytes = nil
		art.Uri = ""
		artifacts = append(artifacts, art)
		uris[art.ArtifactId] = rawURL
	}

	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      artifacts,
		ArtifactURIs:   uris,
	}, nil
}

func (d *DashScopeImagesDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "dashscope.images observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	wantFmt := ""
	if receipt.Extra != nil {
		wantFmt = normalizeImageFormatToken(receipt.Extra["requested_format"])
	}
	return openVisualAsyncImageArtifacts(ctx, d, target, obs, wantFmt)
}

func (d *DashScopeImagesDialect) CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil {
		return ProviderTaskCleanupFailed, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "dashscope.images cancel receipt is required", ErrInvalidReceipt)
	}
	return cancelAlibabaTask(ctx, receipt.TaskID, mediaAdapterConfigFromDialectTarget(target))
}

// ---------------------------------------------------------------------------
// Shared visual helpers for Cloud visual dialects (package-private)
// ---------------------------------------------------------------------------

func visualWithExtraHeaders(target DialectTarget, extra map[string]string) DialectTarget {
	if len(extra) == 0 {
		return target
	}
	cloned := target
	hdrs := make(map[string]string, len(target.Headers)+len(extra))
	maps.Copy(hdrs, target.Headers)
	for k, v := range extra {
		hdrs[k] = v
	}
	cloned.Headers = hdrs
	return cloned
}

func resolveDashScopeDialectBaseAndQuery(dialectID string, target DialectTarget) (string, string, error) {
	rawBase := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	baseURL := alibabaNativeBaseURL(rawBase)
	if baseURL == "" {
		return "", "", dialectConfigError(dialectID, "endpoint", "dashscope endpoint is invalid", ErrInvalidDialectTarget)
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Host == "" {
		return "", "", dialectConfigError(dialectID, "endpoint", "dashscope endpoint is invalid", err)
	}
	prefixPath := strings.TrimRight(parsed.Path, "/")
	if prefixPath == "" {
		return baseURL, dashScopeTaskQueryPathTemplate, nil
	}
	return baseURL, prefixPath + dashScopeTaskQueryPathTemplate, nil
}

func extractDashScopeDialectTaskID(payload map[string]any) string {
	return firstStringAtPayloadPaths(payload,
		payloadStringPath{"output", "task_id"},
		payloadStringPath{"output", "taskId"},
		payloadStringPath{"task_id"},
		payloadStringPath{"taskId"},
	)
}

func extractDashScopeImageURLs(resp map[string]any) []string {
	var urls []string
	seen := map[string]bool{}
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed != "" && !seen[trimmed] {
			seen[trimmed] = true
			urls = append(urls, trimmed)
		}
	}
	if out, ok := resp["output"].(map[string]any); ok {
		if results, ok := out["results"].([]any); ok {
			for _, item := range results {
				if row, ok := item.(map[string]any); ok {
					add(FirstNonEmpty(ValueAsString(row["url"]), ValueAsString(row["image_url"])))
				}
			}
		}
		if choices, ok := out["choices"].([]any); ok {
			for _, c := range choices {
				if msg, ok := MapField(c, "message").(map[string]any); ok {
					if content, ok := msg["content"].([]any); ok {
						for _, part := range content {
							if p, ok := part.(map[string]any); ok {
								add(FirstNonEmpty(ValueAsString(p["image"]), ValueAsString(p["url"])))
							}
						}
					}
				}
			}
		}
	}
	if len(urls) == 0 {
		if sources, err := nativeArtifactSources(resp); err == nil {
			for _, s := range sources {
				add(s.uri)
			}
		}
	}
	return urls
}

func visualAsyncFailureDiagnostic(dialectID, providerStatus, message string) aidiagnostic.ExecutionDiagnostic {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = "provider task failed: " + strings.TrimSpace(providerStatus)
	}
	return aidiagnostic.ExecutionDiagnostic{
		Layer:           aidiagnostic.UpstreamOrEngine,
		Dialect:         dialectID,
		UpstreamCode:    strings.TrimSpace(providerStatus),
		UpstreamMessage: msg,
		Retryable:       false,
	}
}

func openVisualAsyncImageArtifacts(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	obs *AsyncTaskObservation,
	expectedFormat string,
) (map[string]*MediaArtifactBody, error) {
	bodies := make(map[string]*MediaArtifactBody, len(obs.Artifacts))
	for _, art := range obs.Artifacts {
		if art == nil || strings.TrimSpace(art.GetArtifactId()) == "" {
			return nil, dialectWireDecodeError(dialect.ID(), "artifacts", "artifact id is missing in observation", nil)
		}
		artID := art.GetArtifactId()
		rawURL := ""
		if obs.ArtifactURIs != nil {
			rawURL = strings.TrimSpace(obs.ArtifactURIs[artID])
		}
		if rawURL == "" {
			rawURL = strings.TrimSpace(art.GetUri())
		}
		rawBytes, err := downloadDialectImageURL(ctx, dialect, target, rawURL)
		if err != nil {
			return nil, err
		}
		mimeType, width, height, err := verifyDialectImageBytes(dialect.ID(), rawBytes, expectedFormat, maxDialectImageRespBytes, maxDialectImagePixels)
		if err != nil {
			return nil, err
		}
		art.MimeType = mimeType
		art.Width = width
		art.Height = height
		art.SizeBytes = int64(len(rawBytes))
		art.Uri = ""
		art.Bytes = nil
		bodies[artID] = &MediaArtifactBody{Bytes: rawBytes}
	}
	return bodies, nil
}

func openVisualAsyncVideoArtifacts(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	obs *AsyncTaskObservation,
	attachAuth bool,
	defaultAPIKeyHeader string,
) (map[string]*MediaArtifactBody, error) {
	bodies := make(map[string]*MediaArtifactBody, len(obs.Artifacts))
	for _, art := range obs.Artifacts {
		if art == nil || strings.TrimSpace(art.GetArtifactId()) == "" {
			return nil, dialectWireDecodeError(dialect.ID(), "artifacts", "artifact id is missing in observation", nil)
		}
		artID := art.GetArtifactId()
		rawURL := ""
		if obs.ArtifactURIs != nil {
			rawURL = strings.TrimSpace(obs.ArtifactURIs[artID])
		}
		if rawURL == "" {
			rawURL = strings.TrimSpace(art.GetUri())
		}
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(art.GetMimeType())), "image/") {
			rawBytes, err := downloadDialectImageURL(ctx, dialect, target, rawURL)
			if err != nil {
				return nil, err
			}
			mimeType, width, height, err := verifyDialectImageBytes(dialect.ID(), rawBytes, "", maxDialectImageRespBytes, maxDialectImagePixels)
			if err != nil {
				return nil, err
			}
			art.MimeType = mimeType
			art.Width = width
			art.Height = height
			art.SizeBytes = int64(len(rawBytes))
			art.Uri = ""
			art.Bytes = nil
			bodies[artID] = &MediaArtifactBody{Bytes: rawBytes}
			continue
		}
		rawBytes, _, err := downloadDialectBinaryURL(ctx, dialect, target, rawURL, "video/*,application/octet-stream", maxDialectVideoRespBytes, attachAuth, defaultAPIKeyHeader)
		if err != nil {
			return nil, err
		}
		mimeType, width, height, err := inspectDialectVideoBytes(dialect.ID(), rawBytes)
		if err != nil {
			return nil, err
		}
		art.MimeType = mimeType
		if width > 0 && height > 0 {
			art.Width = width
			art.Height = height
		}
		art.SizeBytes = int64(len(rawBytes))
		art.Uri = ""
		art.Bytes = nil
		bodies[artID] = &MediaArtifactBody{Bytes: rawBytes}
	}
	return bodies, nil
}

func stripVisualEndpointSuffix(raw string, suffixes ...string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return strings.TrimRight(strings.TrimSpace(raw), "/")
	}
	path := strings.TrimRight(u.Path, "/")
	lower := strings.ToLower(path)
	for _, suffix := range suffixes {
		clean := strings.TrimRight(strings.TrimSpace(suffix), "/")
		if clean == "" {
			continue
		}
		if strings.HasSuffix(lower, strings.ToLower(clean)) {
			path = path[:len(path)-len(clean)]
			break
		}
	}
	u.Path = strings.TrimRight(path, "/")
	u.RawPath = ""
	return strings.TrimRight(u.String(), "/")
}

func visualEndpointPrefixPath(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	return strings.TrimRight(u.Path, "/")
}

func visualSurfaceError(dialectID, field, msg string) *aidiagnostic.Error {
	return dialectSurfaceError(dialectID, field, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, msg)
}

func visualProviderError(dialectID string, grpcCode codes.Code, reason runtimev1.ReasonCode, upstreamCode, msg, actionHint string) *aidiagnostic.Error {
	err := aidiagnostic.New(
		grpcCode,
		reason,
		aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         dialectID,
			UpstreamCode:    upstreamCode,
			UpstreamMessage: msg,
			Retryable:       false,
		},
		msg,
	)
	if actionHint != "" {
		err = err.WithActionHint(actionHint)
	}
	return err
}

func nativeOriginURL(endpoint string) string {
	trimmed := strings.TrimSpace(endpoint)
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return trimmed
	}
	return u.Scheme + "://" + u.Host
}

func alibabaNativeBaseURL(endpoint string) string {
	u, err := url.Parse(strings.TrimSpace(endpoint))
	if err != nil || u.Host == "" {
		return ""
	}
	path := strings.TrimRight(u.EscapedPath(), "/")
	for _, suffix := range []string{"/compatible-mode/v1", "/api/v1", "/v1"} {
		if strings.HasSuffix(path, suffix) {
			path = strings.TrimSuffix(path, suffix)
			break
		}
	}
	u.RawPath = path
	u.Path, err = url.PathUnescape(path)
	if err != nil {
		return ""
	}
	return u.String()
}

func normalizeDashScopeImageSize(raw string) string {
	trimmed := strings.TrimSpace(raw)
	switch strings.ToLower(trimmed) {
	case "2k":
		return "2048*2048"
	case "3k":
		return "3072*3072"
	case "4k":
		return "4096*4096"
	}
	if trimmed == "" || strings.Contains(trimmed, "*") {
		return trimmed
	}
	normalized := strings.ReplaceAll(strings.ToLower(trimmed), "×", "x")
	normalized = strings.ReplaceAll(normalized, "X", "x")
	parts := strings.Split(normalized, "x")
	if len(parts) != 2 {
		return trimmed
	}
	if _, err := strconv.Atoi(strings.TrimSpace(parts[0])); err != nil {
		return trimmed
	}
	if _, err := strconv.Atoi(strings.TrimSpace(parts[1])); err != nil {
		return trimmed
	}
	return strings.TrimSpace(parts[0]) + "*" + strings.TrimSpace(parts[1])
}
