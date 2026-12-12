package nimillm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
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
	_ AsyncImageDialect          = (*FluxAsyncImageDialect)(nil)
	_ VideoDialect               = (*FluxAsyncVideoDialect)(nil)
	_ AsyncImageDialect          = (*LumaAgentsImageDialect)(nil)
	_ AsyncTaskCancelableDialect = (*LumaAgentsImageDialect)(nil)
	_ VideoDialect               = (*LumaAgentsVideoDialect)(nil)
	_ AsyncTaskCancelableDialect = (*LumaAgentsVideoDialect)(nil)
	_ AsyncImageDialect          = (*KlingAsyncImageDialect)(nil)
	_ VideoDialect               = (*KlingAsyncVideoDialect)(nil)
)

const (
	fluxAsyncQueryPathTemplate       = "/v1/get_result?id={task_id}"
	lumaAgentsQueryPathTemplate      = "/v1/generations/{task_id}"
	klingAsyncVideoQueryPathTemplate = "/tasks?task_ids={task_id}"
	klingAsyncV1T2VQueryPathTemplate = "/v1/videos/text2video/{task_id}"
	klingAsyncV1I2VQueryPathTemplate = "/v1/videos/image2video/{task_id}"
)

// ===========================================================================
// 1. Flux Async ("flux.async") — Image + Video
// ===========================================================================

// FluxAsyncImageDialect implements AsyncImageDialect for "flux.async" (BFL API).
type FluxAsyncImageDialect struct{}

// NewFluxAsyncImageDialect constructs a FluxAsyncImageDialect.
func NewFluxAsyncImageDialect() *FluxAsyncImageDialect { return &FluxAsyncImageDialect{} }

func (d *FluxAsyncImageDialect) ID() string         { return DialectFluxAsync }
func (d *FluxAsyncImageDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *FluxAsyncImageDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleMask: {
				Role: mediacustody.RoleMask, MediaKinds: []mediacustody.MediaKind{mediacustody.MediaKindImage}, MaxItems: 1,
				MaxBytes: 20 << 20, AcceptedMIMEs: imageMIMEs, AllowRemoteHTTPS: true,
			},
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
		},
		SupportedFields: map[string]bool{
			"prompt":         true,
			"size":           true,
			"aspect_ratio":   true,
			"output_format":  true,
			"seed":           true,
			"steps":          true,
			"guidance_scale": true,
			"render_options": true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleMask:      true,
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *FluxAsyncImageDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *FluxAsyncImageDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, hdr)
}

func (d *FluxAsyncImageDialect) SubmitImage(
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
	if req.N > 1 {
		return nil, visualSurfaceError(d.ID(), "n", "flux.async generates one image per task (n <= 1)")
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.NegativePrompt) != "" {
		return nil, visualSurfaceError(d.ID(), "negative_prompt", "flux.async does not support negative_prompt")
	}
	if strings.TrimSpace(req.Quality) != "" {
		return nil, visualSurfaceError(d.ID(), "quality", "flux.async does not support quality")
	}
	if strings.TrimSpace(req.Style) != "" {
		return nil, visualSurfaceError(d.ID(), "style", "flux.async does not support style")
	}
	if req.Strength != nil {
		return nil, visualSurfaceError(d.ID(), "strength", "flux.async does not support strength")
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt != "" && wantFmt != "png" && wantFmt != "jpeg" && wantFmt != "webp" {
		return nil, visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("flux.async does not support output_format %q", req.OutputFormat))
	}

	payload := map[string]any{"prompt": prompt}
	if size := strings.TrimSpace(req.Size); size != "" {
		if w, h := ParseDimensionPair(size); w > 0 && h > 0 {
			payload["width"] = w
			payload["height"] = h
		} else {
			payload["resolution"] = size
		}
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if req.Steps != nil {
		payload["steps"] = *req.Steps
	}
	if req.GuidanceScale != nil {
		payload["guidance"] = *req.GuidanceScale
	}
	if wantFmt != "" {
		payload["output_format"] = wantFmt
	}
	for k, v := range req.RenderOptions {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key != "" && val != "" {
			payload[key] = val
		}
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	orderedInputs := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedInputs = append(orderedInputs, sources...)
	orderedInputs = append(orderedInputs, refs...)
	if masks := orderedMediaByRole(media, mediacustody.RoleMask); len(masks) > 0 {
		if len(sources) == 0 {
			return nil, dialectInputError(d.ID(), "mask", "a local edit needs a source image", nil)
		}
		if len(orderedInputs) > 9 {
			return nil, visualSurfaceError(d.ID(), "images", "masked FLUX edits support at most nine input images")
		}
		mask, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, masks[0])
		if err != nil {
			return nil, err
		}
		payload["mask"] = mask
	}
	if len(orderedInputs) > 0 {
		encoded := make([]string, 0, len(orderedInputs))
		for _, item := range orderedInputs {
			val, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, item)
			if err != nil {
				return nil, err
			}
			encoded = append(encoded, val)
		}
		payload["images"] = encoded
	}

	expectedMIME := "image/jpeg"
	extra := map[string]string{}
	if wantFmt != "" {
		expectedMIME = "image/" + wantFmt
		extra["requested_format"] = wantFmt
	}
	return submitFluxAsyncTask(ctx, d, target, payload, expectedMIME, maxDialectImageRespBytes, extra)
}

func (d *FluxAsyncImageDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	return validateFluxAsyncReceipt(d, target, receipt)
}

func (d *FluxAsyncImageDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	return observeFluxAsyncTask(ctx, d, target, receipt, FirstNonEmpty(receipt.ExpectedMIME, "image/jpeg"))
}

func (d *FluxAsyncImageDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "flux.async observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	wantFmt := ""
	if receipt.Extra != nil {
		wantFmt = normalizeImageFormatToken(receipt.Extra["requested_format"])
	}
	return openVisualAsyncImageArtifacts(ctx, d, target, obs, wantFmt)
}

// FluxAsyncVideoDialect shares the BFL task API across keyframe and reference requests.
type FluxAsyncVideoDialect struct{ referenceVideo bool }

// NewFluxAsyncVideoDialect constructs a FluxAsyncVideoDialect.
func NewFluxAsyncVideoDialect() *FluxAsyncVideoDialect { return &FluxAsyncVideoDialect{} }

func (d *FluxAsyncVideoDialect) ID() string {
	if d.referenceVideo {
		return DialectFluxReferenceVideo
	}
	return DialectFluxAsync
}

func (d *FluxAsyncVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *FluxAsyncVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	surface := WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleFirstFrame: {
				Role:             mediacustody.RoleFirstFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleLastFrame: {
				Role:             mediacustody.RoleLastFrame,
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
		},
		SupportedFields: map[string]bool{
			"prompt":         true,
			"mode":           true,
			"aspect_ratio":   true,
			"resolution":     true,
			"duration_sec":   true,
			"seed":           true,
			"generate_audio": true,
			"options":        true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
			mediacustody.RoleLastFrame:  true,
			mediacustody.RoleReference:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
	if d.referenceVideo {
		delete(surface.SupportedInputRoles, mediacustody.RoleLastFrame)
		delete(surface.AllowRemoteHTTPS, mediacustody.RoleLastFrame)
		delete(surface.SupportedFields, "seed")
		delete(surface.SupportedFields, "generate_audio")
		delete(surface.SupportedFields, "options")
		surface.SupportedInputRoles[mediacustody.RoleReference] = MediaRoleSurface{
			Role: mediacustody.RoleReference, MaxItems: 8, AllowRemoteHTTPS: true,
			MediaKinds: []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindVideo, mediacustody.MediaKindAudio},
			MaxBytes:   50 << 20, MaxBytesByKind: map[mediacustody.MediaKind]int64{mediacustody.MediaKindImage: 20 << 20, mediacustody.MediaKindAudio: 20 << 20},
			AcceptedMIMEs: append(imageMIMEs, "video/mp4", "audio/wav", "audio/mpeg"),
		}
	}
	return surface
}

func (d *FluxAsyncVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *FluxAsyncVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, hdr)
}

func (d *FluxAsyncVideoDialect) SubmitVideo(
	ctx context.Context,
	target DialectTarget,
	req *VideoRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "video request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	firstFrames := orderedMediaByRole(media, mediacustody.RoleFirstFrame)
	lastFrames := orderedMediaByRole(media, mediacustody.RoleLastFrame)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(firstFrames) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or first_frame is required", nil)
	}

	payload := map[string]any{"prompt": prompt}
	if d.referenceVideo {
		if req.Seed != nil || req.GenerateAudio != nil || len(req.Options) > 0 {
			return nil, visualSurfaceError(d.ID(), "options", "FLUX reference video does not support seed, audio generation switches or draft mode")
		}
		if req.DurationSec != nil && *req.DurationSec != -1 && (*req.DurationSec < 5 || *req.DurationSec > 20) {
			return nil, visualSurfaceError(d.ID(), "duration_sec", "FLUX reference video requires 5 to 20 seconds or auto")
		}
		if err := d.encodeReferences(ctx, media, payload, firstFrames, refs); err != nil {
			return nil, err
		}
	} else {
		payload["mode"] = "t2v"
		frames := make([]string, 0, len(firstFrames)+len(lastFrames)+len(refs))
		for _, item := range append(append(firstFrames, lastFrames...), refs...) {
			val, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, item)
			if err != nil {
				return nil, err
			}
			frames = append(frames, val)
		}
		if len(frames) > 0 {
			payload["mode"] = "i2v"
			payload["keyframes"] = frames
		}
	}
	if req.DurationSec != nil {
		if *req.DurationSec == -1 {
			payload["duration"] = "auto"
		} else {
			payload["duration"] = *req.DurationSec
		}
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		if mapped, ok := map[string]string{"720p": "hd", "1080p": "fhd", "1440p": "qhd", "4k": "uhd"}[strings.ToLower(res)]; ok {
			payload["resolution"] = mapped
		} else {
			payload["resolution"] = res
		}
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		if strings.EqualFold(ratio, "adaptive") {
			ratio = "auto"
		}
		payload["aspect_ratio"] = ratio
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if req.GenerateAudio != nil {
		payload["generate_audio"] = *req.GenerateAudio
	}
	if draft := strings.TrimSpace(req.Options["draft"]); draft != "" {
		payload["draft"] = strings.EqualFold(draft, "true")
	}

	return submitFluxAsyncTask(ctx, d, target, payload, "video/mp4", maxDialectVideoRespBytes, nil)
}

// A starting frame is a single source. Ordered references identify both the
// media kind and whether the value is a URL or inline data.
func (d *FluxAsyncVideoDialect) encodeReferences(ctx context.Context, media mediacustody.ResolvedMedia, payload map[string]any, firstFrames, refs []mediacustody.CapturedInput) error {
	if len(firstFrames) > 0 {
		if len(refs) > 0 {
			return dialectInputError(d.ID(), "references", "start_frame and references are mutually exclusive", nil)
		}
		value, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, firstFrames[0])
		if err != nil {
			return err
		}
		payload["start_frame"] = value
		return nil
	}
	if len(refs) == 0 {
		return nil
	}
	inputs := make([]map[string]string, 0, len(refs))
	for _, item := range refs {
		value, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, item)
		if err != nil {
			return err
		}
		key := "base64"
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			key = "url"
		}
		inputs = append(inputs, map[string]string{"type": string(item.MediaKind), key: value})
	}
	payload["references"] = inputs
	return nil
}

func (d *FluxAsyncVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	return validateFluxAsyncReceipt(d, target, receipt)
}

func (d *FluxAsyncVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	return observeFluxAsyncTask(ctx, d, target, receipt, "video/mp4")
}

func (d *FluxAsyncVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "flux.async observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func resolveFluxDialectBaseAndQuery(dialectID string, target DialectTarget) (string, string, error) {
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return "", "", dialectConfigError(dialectID, "endpoint", "flux.async endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	if prefix == "" {
		return base, fluxAsyncQueryPathTemplate, nil
	}
	return base, prefix + fluxAsyncQueryPathTemplate, nil
}

func fluxDialectTarget(target DialectTarget) DialectTarget {
	if target.AuthKind == "" || target.AuthKind == AuthKindBearer {
		if target.Quirks == nil || strings.TrimSpace(target.Quirks.APIKeyHeader) == "" {
			target.AuthKind = AuthKindAPIKeyHeader
		}
	}
	return target
}

func submitFluxAsyncTask(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	payload map[string]any,
	expectedMIME string,
	maxBytes int64,
	extra map[string]string,
) (*AsyncTaskReceipt, error) {
	base, queryTemplate, err := resolveFluxDialectBaseAndQuery(dialect.ID(), target)
	if err != nil {
		return nil, err
	}
	submitPath := "/v1/" + url.PathEscape(wireModelID(target))
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	submitURL := JoinURL(base, submitPath)

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, dialect, fluxDialectTarget(target), http.MethodPost, submitURL, "x-key", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := firstStringAtPayloadPaths(submitResp, payloadStringPath{"id"}, payloadStringPath{"data", "id"})
	if taskID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(dialect.ID(), "id", "flux.async submit response missing id", nil))
	}

	receiptExtra := map[string]string{}
	for k, v := range extra {
		receiptExtra[k] = v
	}
	if pollingURL := strings.TrimSpace(ValueAsString(submitResp["polling_url"])); pollingURL != "" {
		origin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
		if err != nil {
			return nil, dialectConfigError(dialect.ID(), "endpoint", "invalid flux.async endpoint origin", err)
		}
		if err := validateSameOriginURL(origin, target.AllowLoopback, pollingURL); err != nil {
			return nil, dialectWireDecodeError(dialect.ID(), "polling_url", "flux.async polling_url origin mismatch", err)
		}
		receiptExtra[ReceiptExtraPollingURL] = pollingURL
	}
	if len(receiptExtra) == 0 {
		receiptExtra = nil
	}
	return buildDialectAsyncReceipt(dialect, target, taskID, queryTemplate, expectedMIME, maxBytes, receiptExtra)
}

func validateFluxAsyncReceipt(dialect BaseDialect, target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(dialect, target, receipt); err != nil {
		return err
	}
	_, expectedTemplate, err := resolveFluxDialectBaseAndQuery(dialect.ID(), target)
	if err != nil {
		return err
	}
	if receipt.QueryPathTemplate != expectedTemplate && receipt.QueryPathTemplate != fluxAsyncQueryPathTemplate {
		return receiptError(dialect.ID(), aidiagnostic.CustodyOrInput, "flux.async receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func observeFluxAsyncTask(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	defaultMIME string,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := validateFluxAsyncReceipt(dialect, target, receipt); err != nil {
		return "", nil, err
	}
	var pollURL string
	if receipt.Extra != nil && strings.TrimSpace(receipt.Extra[ReceiptExtraPollingURL]) != "" {
		pollURL = strings.TrimSpace(receipt.Extra[ReceiptExtraPollingURL])
	} else {
		relPath, err := receipt.ResolveQueryPath()
		if err != nil {
			return "", nil, receiptError(dialect.ID(), aidiagnostic.CustodyOrInput, "resolve flux.async query path", err)
		}
		pollURL, err = resolveDialectOriginURL(dialect.ID(), target, relPath)
		if err != nil {
			return "", nil, err
		}
	}

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, dialect, fluxDialectTarget(target), http.MethodGet, pollURL, "x-key", nil, &resp); err != nil {
		return "", nil, err
	}
	if returnedID := ValueAsString(resp["id"]); returnedID != "" && returnedID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(dialect.ID(), "id", "flux.async poll response id mismatch", nil)
	}

	rawStatus := strings.TrimSpace(ValueAsString(resp["status"]))
	switch rawStatus {
	case "Pending", "Queued":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "Reasoning", "Generating", "Processing", "Running":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "Request Moderated", "Content Moderated":
		diag := aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         dialect.ID(),
			UpstreamCode:    rawStatus,
			UpstreamMessage: "flux.async content moderated",
			Retryable:       false,
		}
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawStatus,
			Diagnostic:     &diag,
		}, nil
	case "Task not found", "No Card Generated", "Error", "Failed":
		diag := visualAsyncFailureDiagnostic(dialect.ID(), rawStatus, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawStatus,
			Diagnostic:     &diag,
		}, nil
	case "Ready":
	default:
		return "", nil, dialectWireDecodeError(dialect.ID(), "status", fmt.Sprintf("unrecognized flux.async status %q", rawStatus), nil)
	}

	sampleURL := strings.TrimSpace(ValueAsString(MapField(MapField(resp, "result"), "sample")))
	if !validNativeVideoArtifactURL(sampleURL) {
		return "", nil, dialectWireDecodeError(dialect.ID(), "result.sample", "flux.async Ready response missing valid result.sample URL", nil)
	}
	art := BinaryArtifact(defaultMIME, nil, map[string]any{"dialect": dialect.ID()})
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: sampleURL},
	}, nil
}

// ===========================================================================
// 2. Luma Agents ("luma.agents") — Image + Video
// ===========================================================================

// LumaAgentsImageDialect implements AsyncImageDialect for "luma.agents".
type LumaAgentsImageDialect struct{}

// NewLumaAgentsImageDialect constructs a LumaAgentsImageDialect.
func NewLumaAgentsImageDialect() *LumaAgentsImageDialect { return &LumaAgentsImageDialect{} }

func (d *LumaAgentsImageDialect) ID() string         { return DialectLumaAgents }
func (d *LumaAgentsImageDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *LumaAgentsImageDialect) Surface(_ *DialectQuirks) WireSurface {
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
		},
		SupportedFields: map[string]bool{
			"prompt":         true,
			"aspect_ratio":   true,
			"style":          true,
			"output_format":  true,
			"render_options": true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"png", "jpeg"},
	}
}

func (d *LumaAgentsImageDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *LumaAgentsImageDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectLumaAgents, status, body, hdr)
}

func (d *LumaAgentsImageDialect) SubmitImage(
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
	if req.N > 1 {
		return nil, visualSurfaceError(d.ID(), "n", "luma.agents generates one image per task (n <= 1)")
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt == "" {
		wantFmt = "png"
	}
	if wantFmt != "png" && wantFmt != "jpeg" {
		return nil, visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("luma.agents does not support output_format %q", req.OutputFormat))
	}

	kind := "image"
	payload := map[string]any{
		"model":         wireModelID(target),
		"prompt":        prompt,
		"output_format": wantFmt,
		"web_search":    false,
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if style := strings.TrimSpace(req.Style); style != "" {
		payload["style"] = style
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	orderedInputs := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedInputs = append(orderedInputs, sources...)
	orderedInputs = append(orderedInputs, refs...)
	if len(orderedInputs) > 0 {
		kind = "image_edit"
		firstObj, err := encodeLumaMediaObject(ctx, d.ID(), media, orderedInputs[0])
		if err != nil {
			return nil, err
		}
		payload["source"] = firstObj
		if len(orderedInputs) > 1 {
			extraRefs := make([]map[string]any, 0, len(orderedInputs)-1)
			for _, item := range orderedInputs[1:] {
				obj, err := encodeLumaMediaObject(ctx, d.ID(), media, item)
				if err != nil {
					return nil, err
				}
				extraRefs = append(extraRefs, obj)
			}
			payload["image_ref"] = extraRefs
		}
	}
	payload["type"] = kind

	return submitLumaAgentsTask(ctx, d, target, payload, kind, "image/"+wantFmt, maxDialectImageRespBytes, map[string]string{
		"generation_type":  kind,
		"requested_format": wantFmt,
	})
}

func (d *LumaAgentsImageDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	return validateLumaAgentsReceipt(d, target, receipt)
}

func (d *LumaAgentsImageDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	genType := "image"
	if receipt != nil && receipt.Extra != nil && strings.TrimSpace(receipt.Extra["generation_type"]) != "" {
		genType = strings.TrimSpace(receipt.Extra["generation_type"])
	}
	return observeLumaAgentsTask(ctx, d, target, receipt, genType, "image", FirstNonEmpty(receipt.ExpectedMIME, "image/png"))
}

func (d *LumaAgentsImageDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "luma.agents observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	wantFmt := ""
	if receipt.Extra != nil {
		wantFmt = normalizeImageFormatToken(receipt.Extra["requested_format"])
	}
	return openVisualAsyncImageArtifacts(ctx, d, target, obs, wantFmt)
}

func (d *LumaAgentsImageDialect) CancelTask(_ context.Context, _ DialectTarget, _ *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	// Luma generation DELETE only accepts finished jobs and starts asynchronous
	// data deletion; it is not a provider cancellation operation.
	return ProviderTaskCleanupNotCancelable, nil
}

// LumaAgentsVideoDialect implements VideoDialect for "luma.agents".
type LumaAgentsVideoDialect struct{}

// NewLumaAgentsVideoDialect constructs a LumaAgentsVideoDialect.
func NewLumaAgentsVideoDialect() *LumaAgentsVideoDialect { return &LumaAgentsVideoDialect{} }

func (d *LumaAgentsVideoDialect) ID() string         { return DialectLumaAgents }
func (d *LumaAgentsVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *LumaAgentsVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleFirstFrame: {
				Role:             mediacustody.RoleFirstFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleLastFrame: {
				Role:             mediacustody.RoleLastFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":       true,
			"mode":         true,
			"aspect_ratio": true,
			"resolution":   true,
			"duration_sec": true,
			"options":      true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
			mediacustody.RoleLastFrame:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *LumaAgentsVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *LumaAgentsVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectLumaAgents, status, body, hdr)
}

func (d *LumaAgentsVideoDialect) SubmitVideo(
	ctx context.Context,
	target DialectTarget,
	req *VideoRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "video request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	firstFrames := orderedMediaByRole(media, mediacustody.RoleFirstFrame)
	lastFrames := orderedMediaByRole(media, mediacustody.RoleLastFrame)
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(firstFrames) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or first_frame is required", nil)
	}

	duration := int32(5)
	if req.DurationSec != nil && *req.DurationSec > 0 {
		duration = *req.DurationSec
	}
	videoBlock := map[string]any{
		"duration": strconv.Itoa(int(duration)) + "s",
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		videoBlock["resolution"] = res
	}
	frames := make([]map[string]any, 0, len(firstFrames)+len(lastFrames))
	positions := make([]int, 0, len(firstFrames)+len(lastFrames))
	for _, item := range firstFrames {
		obj, err := encodeLumaMediaObject(ctx, d.ID(), media, item)
		if err != nil {
			return nil, err
		}
		frames = append(frames, obj)
		positions = append(positions, 0)
	}
	for _, item := range lastFrames {
		obj, err := encodeLumaMediaObject(ctx, d.ID(), media, item)
		if err != nil {
			return nil, err
		}
		frames = append(frames, obj)
		positions = append(positions, int(duration)*24)
	}
	if len(frames) > 0 {
		videoBlock["keyframes"] = frames
		videoBlock["keyframe_indexes"] = positions
	}

	payload := map[string]any{
		"model":  wireModelID(target),
		"type":   "video",
		"prompt": prompt,
		"video":  videoBlock,
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	return submitLumaAgentsTask(ctx, d, target, payload, "video", "video/mp4", maxDialectVideoRespBytes, map[string]string{
		"generation_type": "video",
	})
}

func (d *LumaAgentsVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	return validateLumaAgentsReceipt(d, target, receipt)
}

func (d *LumaAgentsVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	return observeLumaAgentsTask(ctx, d, target, receipt, "video", "video", "video/mp4")
}

func (d *LumaAgentsVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "luma.agents observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func (d *LumaAgentsVideoDialect) CancelTask(_ context.Context, _ DialectTarget, _ *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	// Luma generation DELETE only accepts finished jobs and starts asynchronous
	// data deletion; it is not a provider cancellation operation.
	return ProviderTaskCleanupNotCancelable, nil
}

func resolveLumaDialectBaseAndQuery(dialectID string, target DialectTarget) (string, string, error) {
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return "", "", dialectConfigError(dialectID, "endpoint", "luma.agents endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	if prefix == "" {
		return base, lumaAgentsQueryPathTemplate, nil
	}
	return base, prefix + lumaAgentsQueryPathTemplate, nil
}

func encodeLumaMediaObject(ctx context.Context, dialectID string, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput) (map[string]any, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		return map[string]any{"url": item.RemoteURL}, nil
	}
	raw, mimeType, err := readDialectMediaBytes(ctx, dialectID, media, item)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"data":       base64.StdEncoding.EncodeToString(raw),
		"media_type": FirstNonEmpty(mimeType, "image/png"),
	}, nil
}

func submitLumaAgentsTask(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	payload map[string]any,
	expectedKind string,
	expectedMIME string,
	maxBytes int64,
	extra map[string]string,
) (*AsyncTaskReceipt, error) {
	base, queryTemplate, err := resolveLumaDialectBaseAndQuery(dialect.ID(), target)
	if err != nil {
		return nil, err
	}
	submitPath := "/v1/generations"
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, dialect, target, http.MethodPost, JoinURL(base, submitPath), "", payload, &resp); err != nil {
		return nil, err
	}
	taskID := strings.TrimSpace(ValueAsString(resp["id"]))
	if taskID == "" {
		return nil, dialectWireDecodeError(dialect.ID(), "id", "luma.agents submit response missing id", nil)
	}
	if respType := strings.TrimSpace(ValueAsString(resp["type"])); respType != "" && respType != expectedKind {
		return nil, dialectWireDecodeError(dialect.ID(), "type", fmt.Sprintf("luma.agents returned type %q, want %q", respType, expectedKind), nil)
	}
	return buildDialectAsyncReceipt(dialect, target, taskID, queryTemplate, expectedMIME, maxBytes, extra)
}

func validateLumaAgentsReceipt(dialect BaseDialect, target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(dialect, target, receipt); err != nil {
		return err
	}
	_, expectedTemplate, err := resolveLumaDialectBaseAndQuery(dialect.ID(), target)
	if err != nil {
		return err
	}
	if receipt.QueryPathTemplate != expectedTemplate && receipt.QueryPathTemplate != lumaAgentsQueryPathTemplate {
		return receiptError(dialect.ID(), aidiagnostic.CustodyOrInput, "luma.agents receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func observeLumaAgentsTask(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	expectedGenType string,
	expectedOutputType string,
	defaultMIME string,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := validateLumaAgentsReceipt(dialect, target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(dialect.ID(), aidiagnostic.CustodyOrInput, "resolve luma.agents query path", err)
	}
	pollURL, err := resolveDialectOriginURL(dialect.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, dialect, target, http.MethodGet, pollURL, "", nil, &resp); err != nil {
		return "", nil, err
	}
	if id := strings.TrimSpace(ValueAsString(resp["id"])); id != "" && id != receipt.TaskID {
		return "", nil, dialectWireDecodeError(dialect.ID(), "id", "luma.agents poll response id mismatch", nil)
	}
	if genType := strings.TrimSpace(ValueAsString(resp["type"])); genType != "" && expectedGenType != "" && genType != expectedGenType {
		return "", nil, dialectWireDecodeError(dialect.ID(), "type", fmt.Sprintf("luma.agents poll type %q disagreed with %q", genType, expectedGenType), nil)
	}

	stateStr := strings.ToLower(strings.TrimSpace(ValueAsString(resp["state"])))
	switch stateStr {
	case "queued":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: stateStr,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "processing", "dreaming":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: stateStr,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "failed":
		failCode := strings.TrimSpace(ValueAsString(resp["failure_code"]))
		diag := visualAsyncFailureDiagnostic(dialect.ID(), FirstNonEmpty(failCode, stateStr), ValueAsString(resp["failure_reason"]))
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: stateStr,
			Diagnostic:     &diag,
		}, nil
	case "completed":
	default:
		return "", nil, dialectWireDecodeError(dialect.ID(), "state", fmt.Sprintf("unrecognized luma.agents state %q", stateStr), nil)
	}

	var urls []string
	if rows, ok := resp["output"].([]any); ok && len(rows) > 0 {
		for _, rawRow := range rows {
			row, ok := rawRow.(map[string]any)
			if !ok {
				return "", nil, dialectWireDecodeError(dialect.ID(), "output", "invalid luma.agents output row", nil)
			}
			if rowType := strings.TrimSpace(ValueAsString(row["type"])); rowType != "" && rowType != expectedOutputType {
				return "", nil, dialectWireDecodeError(dialect.ID(), "output.type", fmt.Sprintf("luma.agents output type %q != %q", rowType, expectedOutputType), nil)
			}
			u := strings.TrimSpace(ValueAsString(row["url"]))
			if !validNativeVideoArtifactURL(u) {
				return "", nil, dialectWireDecodeError(dialect.ID(), "output.url", "luma.agents output url is invalid", nil)
			}
			urls = append(urls, u)
		}
	} else if assets, ok := resp["assets"].(map[string]any); ok {
		if u := strings.TrimSpace(ValueAsString(assets[expectedOutputType])); validNativeVideoArtifactURL(u) {
			urls = append(urls, u)
		}
	}
	if len(urls) == 0 {
		return "", nil, dialectWireDecodeError(dialect.ID(), "output", "luma.agents completed without valid output URL", nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(urls))
	uris := make(map[string]string, len(urls))
	for idx, u := range urls {
		art := BinaryArtifact(defaultMIME, nil, map[string]any{"dialect": dialect.ID(), "index": idx})
		art.ArtifactId = fmt.Sprintf("%s-%d", receipt.TaskID, idx)
		art.Bytes = nil
		art.Uri = ""
		artifacts = append(artifacts, art)
		uris[art.ArtifactId] = u
	}
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: stateStr,
		Artifacts:      artifacts,
		ArtifactURIs:   uris,
	}, nil
}

// ===========================================================================
// 3. Kling Async ("kling.async") — Image + Video
// ===========================================================================

// KlingAsyncImageDialect keeps the generation and Omni task paths separate.
type KlingAsyncImageDialect struct{ omni bool }

// NewKlingAsyncImageDialect constructs a KlingAsyncImageDialect.
func NewKlingAsyncImageDialect() *KlingAsyncImageDialect { return &KlingAsyncImageDialect{} }

func (d *KlingAsyncImageDialect) ID() string {
	if d.omni {
		return DialectKlingOmniImage
	}
	return DialectKlingAsync
}

func (d *KlingAsyncImageDialect) taskPath() string {
	if d.omni {
		return "/v1/images/omni-image"
	}
	return "/v1/images/generations"
}

func (d *KlingAsyncImageDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *KlingAsyncImageDialect) Surface(_ *DialectQuirks) WireSurface {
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
		},
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": true,
			"n":               true,
			"size":            true,
			"aspect_ratio":    true,
			"render_options":  true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *KlingAsyncImageDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *KlingAsyncImageDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, hdr)
}

func (d *KlingAsyncImageDialect) SubmitImage(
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

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "kling.async endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)

	submitPath := d.taskPath()
	queryTemplate := prefix + submitPath + "/{task_id}"
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}

	body := map[string]any{
		"model_name": wireModelID(target),
		"prompt":     prompt,
	}
	if req.N > 0 {
		body["n"] = req.N
	}
	if size := strings.TrimSpace(req.Size); size != "" {
		body["resolution"] = size
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		body["aspect_ratio"] = ratio
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		body["negative_prompt"] = neg
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	orderedInputs := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedInputs = append(orderedInputs, sources...)
	orderedInputs = append(orderedInputs, refs...)
	if d.omni {
		body["result_type"] = "single"
		if len(orderedInputs) > 0 {
			list := make([]any, 0, len(orderedInputs))
			for _, item := range orderedInputs {
				val, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, item)
				if err != nil {
					return nil, err
				}
				list = append(list, map[string]any{"image": val})
			}
			body["image_list"] = list
		}
	} else if len(orderedInputs) > 0 {
		val, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, orderedInputs[0])
		if err != nil {
			return nil, err
		}
		body["image"] = val
	}

	var out struct {
		Code    *int   `json:"code"`
		Message string `json:"message"`
		Data    struct {
			TaskID     string `json:"task_id"`
			TaskStatus string `json:"task_status"`
		} `json:"data"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(base, submitPath), "", body, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if err := klingDialectEnvelopeError(d.ID(), out.Code, out.Message); err != nil {
		return nil, err
	}
	if !validKlingTaskID(out.Data.TaskID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "data.task_id", "kling.async submit response missing valid task_id", nil))
	}
	switch out.Data.TaskStatus {
	case "", "submitted", "processing", "succeed", "succeeded", "failed":
	default:
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "data.task_status", fmt.Sprintf("kling.async returned unrecognized task_status %q", out.Data.TaskStatus), nil))
	}

	return buildDialectAsyncReceipt(d, target, out.Data.TaskID, queryTemplate, "image/png", maxDialectImageRespBytes, nil)
}

func (d *KlingAsyncImageDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	prefix := visualEndpointPrefixPath(base)
	expected := d.taskPath() + "/{task_id}"
	if receipt.QueryPathTemplate == expected || receipt.QueryPathTemplate == prefix+expected {
		return nil
	}
	return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "kling.async image receipt query path template is invalid", ErrReceiptPathInvalid)
}

func (d *KlingAsyncImageDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve kling.async image query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}
	var out struct {
		Code    *int   `json:"code"`
		Message string `json:"message"`
		Data    struct {
			TaskID     string `json:"task_id"`
			TaskStatus string `json:"task_status"`
			StatusMsg  string `json:"task_status_msg"`
			Result     struct {
				Images []struct {
					URL string `json:"url"`
				} `json:"images"`
			} `json:"task_result"`
		} `json:"data"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &out); err != nil {
		return "", nil, err
	}
	if err := klingDialectEnvelopeError(d.ID(), out.Code, out.Message); err != nil {
		return "", nil, err
	}
	if out.Data.TaskID != "" && out.Data.TaskID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "data.task_id", "kling.async poll task_id mismatch", nil)
	}
	switch strings.ToLower(strings.TrimSpace(out.Data.TaskStatus)) {
	case "submitted", "queued", "pending":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: out.Data.TaskStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "processing", "running":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: out.Data.TaskStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "failed":
		diag := visualAsyncFailureDiagnostic(d.ID(), out.Data.TaskStatus, out.Data.StatusMsg)
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: out.Data.TaskStatus,
			Diagnostic:     &diag,
		}, nil
	case "succeed", "succeeded":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "data.task_status", fmt.Sprintf("unrecognized kling.async image status %q", out.Data.TaskStatus), nil)
	}
	if len(out.Data.Result.Images) == 0 || len(out.Data.Result.Images) > 9 {
		return "", nil, dialectWireDecodeError(d.ID(), "data.task_result.images", "kling.async succeeded with invalid image count", nil)
	}
	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(out.Data.Result.Images))
	uris := make(map[string]string, len(out.Data.Result.Images))
	for idx, img := range out.Data.Result.Images {
		if !validNativeVideoArtifactURL(img.URL) {
			return "", nil, dialectWireDecodeError(d.ID(), "data.task_result.images", "kling.async image url is invalid", nil)
		}
		art := BinaryArtifact("image/png", nil, map[string]any{"dialect": d.ID(), "index": idx})
		art.ArtifactId = fmt.Sprintf("%s-%d", receipt.TaskID, idx)
		art.Bytes = nil
		art.Uri = ""
		artifacts = append(artifacts, art)
		uris[art.ArtifactId] = img.URL
	}
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: out.Data.TaskStatus,
		Artifacts:      artifacts,
		ArtifactURIs:   uris,
	}, nil
}

func (d *KlingAsyncImageDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "kling.async observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncImageArtifacts(ctx, d, target, obs, "")
}

// KlingAsyncVideoDialect implements VideoDialect for "kling.async".
type KlingAsyncVideoDialect struct{}

// NewKlingAsyncVideoDialect constructs a KlingAsyncVideoDialect.
func NewKlingAsyncVideoDialect() *KlingAsyncVideoDialect { return &KlingAsyncVideoDialect{} }

func (d *KlingAsyncVideoDialect) ID() string         { return DialectKlingAsync }
func (d *KlingAsyncVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *KlingAsyncVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleFirstFrame: {
				Role:             mediacustody.RoleFirstFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleLastFrame: {
				Role:             mediacustody.RoleLastFrame,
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
			"mode":            true,
			"aspect_ratio":    true,
			"resolution":      true,
			"duration_sec":    true,
			"options":         true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
			mediacustody.RoleLastFrame:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *KlingAsyncVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *KlingAsyncVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.ID(), status, body, hdr)
}

func (d *KlingAsyncVideoDialect) SubmitVideo(
	ctx context.Context,
	target DialectTarget,
	req *VideoRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "video request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}

	firstFrames := orderedMediaByRole(media, mediacustody.RoleFirstFrame)
	lastFrames := orderedMediaByRole(media, mediacustody.RoleLastFrame)
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(firstFrames) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or first_frame is required", nil)
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "kling.async endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	modelSeg := url.PathEscape(wireModelID(target))

	settings := map[string]any{}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		settings["resolution"] = res
	}
	if req.DurationSec != nil {
		settings["duration"] = *req.DurationSec
	}

	body := map[string]any{"settings": settings}
	var submitPath string
	queryTemplate := prefix + klingAsyncVideoQueryPathTemplate
	if len(firstFrames) == 0 && len(lastFrames) == 0 {
		submitPath = "/text-to-video/" + modelSeg
		body["prompt"] = prompt
		if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
			settings["aspect_ratio"] = ratio
		}
	} else {
		submitPath = "/image-to-video/" + modelSeg
		parts := []any{map[string]any{"type": "prompt", "text": prompt}}
		for _, item := range firstFrames {
			val, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, item)
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{"type": "first_frame", "url": val, "id": "first_frame"})
		}
		for _, item := range lastFrames {
			val, err := encodeVisualRawBase64OrHTTPS(ctx, d.ID(), media, item)
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{"type": "last_frame", "url": val, "id": "last_frame"})
		}
		body["contents"] = parts
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		body["negative_prompt"] = neg
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
		switch submitPath {
		case "/v1/videos/text2video":
			queryTemplate = prefix + klingAsyncV1T2VQueryPathTemplate
		case "/v1/videos/image2video":
			queryTemplate = prefix + klingAsyncV1I2VQueryPathTemplate
		}
	}

	var out struct {
		Code    *int   `json:"code"`
		Message string `json:"message"`
		Data    struct {
			ID         string `json:"id"`
			Status     string `json:"status"`
			TaskID     string `json:"task_id"`
			TaskStatus string `json:"task_status"`
		} `json:"data"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(base, submitPath), "", body, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if err := klingDialectEnvelopeError(d.ID(), out.Code, out.Message); err != nil {
		return nil, err
	}
	taskID := FirstNonEmpty(out.Data.ID, out.Data.TaskID)
	statusStr := FirstNonEmpty(out.Data.Status, out.Data.TaskStatus)
	if !validKlingTaskID(taskID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "data.id", "kling.async video submit response missing valid task id", nil))
	}
	switch strings.ToLower(strings.TrimSpace(statusStr)) {
	case "", "submitted", "processing", "succeeded", "succeed", "failed":
	default:
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "data.status", fmt.Sprintf("kling.async video returned unrecognized status %q", statusStr), nil))
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *KlingAsyncVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	prefix := visualEndpointPrefixPath(base)
	allowed := []string{
		klingAsyncVideoQueryPathTemplate,
		klingAsyncV1T2VQueryPathTemplate,
		klingAsyncV1I2VQueryPathTemplate,
		prefix + klingAsyncVideoQueryPathTemplate,
		prefix + klingAsyncV1T2VQueryPathTemplate,
		prefix + klingAsyncV1I2VQueryPathTemplate,
	}
	for _, tmpl := range allowed {
		if receipt.QueryPathTemplate == tmpl {
			return nil
		}
	}
	return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "kling.async video receipt query path template is invalid", ErrReceiptPathInvalid)
}

func (d *KlingAsyncVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve kling.async video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var envelope struct {
		Code    *int            `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &envelope); err != nil {
		return "", nil, err
	}
	if err := klingDialectEnvelopeError(d.ID(), envelope.Code, envelope.Message); err != nil {
		return "", nil, err
	}

	var (
		taskID    string
		rawStatus string
		videoURL  string
	)
	var arr []struct {
		ID      string `json:"id"`
		Status  string `json:"status"`
		Outputs []struct {
			Type string `json:"type"`
			URL  string `json:"url"`
		} `json:"outputs"`
	}
	if err := json.Unmarshal(envelope.Data, &arr); err == nil {
		if len(arr) != 1 {
			return "", nil, dialectWireDecodeError(d.ID(), "data", "kling.async video poll expected 1 task record", nil)
		}
		taskID = arr[0].ID
		rawStatus = arr[0].Status
		if len(arr[0].Outputs) > 0 {
			if arr[0].Outputs[0].Type != "" && arr[0].Outputs[0].Type != "video" {
				return "", nil, dialectWireDecodeError(d.ID(), "data[0].outputs[0].type", "kling.async video output type mismatch", nil)
			}
			videoURL = arr[0].Outputs[0].URL
		}
	} else {
		var obj struct {
			TaskID     string `json:"task_id"`
			TaskStatus string `json:"task_status"`
			Result     struct {
				Videos []struct {
					URL string `json:"url"`
				} `json:"videos"`
			} `json:"task_result"`
		}
		if objErr := json.Unmarshal(envelope.Data, &obj); objErr != nil {
			return "", nil, dialectWireDecodeError(d.ID(), "data", "kling.async video poll data is invalid", objErr)
		}
		taskID = obj.TaskID
		rawStatus = obj.TaskStatus
		if len(obj.Result.Videos) > 0 {
			videoURL = obj.Result.Videos[0].URL
		}
	}

	if taskID != "" && taskID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "data.id", "kling.async video poll task id mismatch", nil)
	}
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "submitted", "queued", "pending":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "processing", "running":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "failed":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, envelope.Message)
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawStatus,
			Diagnostic:     &diag,
		}, nil
	case "succeeded", "succeed":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized kling.async video status %q", rawStatus), nil)
	}
	if !validNativeVideoArtifactURL(videoURL) {
		return "", nil, dialectWireDecodeError(d.ID(), "outputs", "kling.async video succeeded without valid video URL", nil)
	}
	art := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID()})
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: videoURL},
	}, nil
}

func (d *KlingAsyncVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "kling.async observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func encodeVisualRawBase64OrHTTPS(ctx context.Context, dialectID string, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput) (string, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		return item.RemoteURL, nil
	}
	raw, _, err := readDialectMediaBytes(ctx, dialectID, media, item)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(raw), nil
}

func klingDialectEnvelopeError(dialectID string, code *int, msg string) *aidiagnostic.Error {
	if code == nil {
		return dialectWireDecodeError(dialectID, "code", "kling.async response missing envelope code", nil)
	}
	if *code == 0 {
		return nil
	}
	codeStr := strconv.Itoa(*code)
	safeMsg := strings.TrimSpace(msg)
	if safeMsg == "" {
		safeMsg = "kling.async returned error code " + codeStr
	}
	switch {
	case *code >= 1000 && *code <= 1004:
		return visualProviderError(dialectID, codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codeStr, safeMsg, "refresh_provider_api_key_or_reconnect_connector")
	case *code == 1103:
		return visualProviderError(dialectID, codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, codeStr, safeMsg, "refresh_provider_api_key_or_reconnect_connector")
	case *code == 1100 || *code == 1101 || *code == 1102 || *code == 1302 || *code == 1303:
		return visualProviderError(dialectID, codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, codeStr, safeMsg, "replenish_provider_balance_or_adjust_quota")
	case *code >= 1200 && *code <= 1203:
		return visualProviderError(dialectID, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID, codeStr, safeMsg, "")
	case *code == 1300 || *code == 1301:
		return dialectContentBlockedError(dialectID, codeStr, safeMsg)
	default:
		return visualProviderError(dialectID, codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, codeStr, safeMsg, "")
	}
}
