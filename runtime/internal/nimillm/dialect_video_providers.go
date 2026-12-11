package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ VideoDialect               = (*MiniMaxVideoDialect)(nil)
	_ AsyncTaskCancelableDialect = (*MiniMaxVideoDialect)(nil)
	_ VideoDialect               = (*RunwayVideoDialect)(nil)
	_ AsyncTaskCancelableDialect = (*RunwayVideoDialect)(nil)
	_ VideoDialect               = (*PikaVideoDialect)(nil)
	_ AsyncTaskCancelableDialect = (*PikaVideoDialect)(nil)
	_ VideoDialect               = (*XAIVideoDialect)(nil)
	_ VideoDialect               = (*TogetherVideoDialect)(nil)
	_ VideoDialect               = (*OpenRouterVideoDialect)(nil)
	_ VideoDialect               = (*GLMAsyncVideoDialect)(nil)
)

const (
	miniMaxV1QueryPathTemplate    = "/v1/query/video_generation?task_id={task_id}"
	miniMaxV2QueryPathTemplate    = "/v2/query/video_generation/{task_id}"
	runwayVideoQueryPathTemplate  = "/v1/tasks/{task_id}"
	pikaVideoQueryPathTemplate    = "/v1/media/jobs/{task_id}"
	xaiVideoQueryPathTemplate     = "/v1/videos/{task_id}"
	togetherVideoQueryTemplate    = "/v2/videos/{task_id}"
	openRouterVideoQueryTemplate  = "/v1/videos/{task_id}"
	glmVideoDefaultQueryTemplate  = "/api/paas/v4/async-result/{task_id}"
	glmVideoRelativeQueryTemplate = "/async-result/{task_id}"
)

// ===========================================================================
// 1. MiniMaxVideoDialect ("minimax.video")
// ===========================================================================

// MiniMaxVideoDialect implements VideoDialect for "minimax.video" (supports
// MiniMax v1 task+file-retrieve and v2 content task protocols via quirks with
// zero model_id allowlists).
type MiniMaxVideoDialect struct{}

// NewMiniMaxVideoDialect constructs a MiniMaxVideoDialect.
func NewMiniMaxVideoDialect() *MiniMaxVideoDialect { return &MiniMaxVideoDialect{} }

func (d *MiniMaxVideoDialect) ID() string         { return DialectMiniMaxVideo }
func (d *MiniMaxVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *MiniMaxVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	refMIMEs := []string{"image/png", "image/jpeg", "image/webp", "video/mp4", "audio/wav", "audio/mpeg"}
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
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindVideo, mediacustody.MediaKindAudio},
				MaxBytesByKind:   map[mediacustody.MediaKind]int64{mediacustody.MediaKindAudio: 15_000_000},
				MaxItems:         -1,
				MaxBytes:         50 << 20,
				AcceptedMIMEs:    refMIMEs,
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
			mediacustody.RoleReference:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *MiniMaxVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *MiniMaxVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMiniMaxVideo, status, body, hdr)
}

func (d *MiniMaxVideoDialect) SubmitVideo(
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
	prompt := strings.TrimSpace(req.Prompt)
	firstFrames := orderedMediaByRole(media, mediacustody.RoleFirstFrame)
	lastFrames := orderedMediaByRole(media, mediacustody.RoleLastFrame)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if prompt == "" && len(firstFrames) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt is required", nil)
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1", "/v2")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "minimax.video endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)

	useV2 := dialectQuirkFlag(target.Quirks, "minimax_v2") || strings.Contains(strings.ToLower(req.Mode), "reference") || len(refs) > 0
	submitPath := "/v1/video_generation"
	queryTemplate := prefix + miniMaxV1QueryPathTemplate
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
		if strings.Contains(submitPath, "/v2/") {
			useV2 = true
		}
	} else if useV2 {
		submitPath = "/v2/video_generation"
	}
	if useV2 {
		queryTemplate = prefix + miniMaxV2QueryPathTemplate
	}

	var payload map[string]any
	if useV2 {
		parts := []map[string]any{{"type": "text", "text": prompt}}
		for _, item := range firstFrames {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{"type": "image_url", "role": "first_frame", "image_url": map[string]any{"url": val}})
		}
		for _, item := range lastFrames {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			parts = append(parts, map[string]any{"type": "image_url", "role": "last_frame", "image_url": map[string]any{"url": val}})
		}
		for _, item := range refs {
			switch item.MediaKind {
			case mediacustody.MediaKindVideo:
				val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "video/mp4")
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{"type": "video_url", "video_url": map[string]any{"url": val}})
			case mediacustody.MediaKindAudio:
				val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "audio/wav")
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{"type": "audio_url", "audio_url": map[string]any{"url": val}})
			default:
				val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
				if err != nil {
					return nil, err
				}
				parts = append(parts, map[string]any{"type": "image_url", "role": "reference_image", "image_url": map[string]any{"url": val}})
			}
		}
		payload = map[string]any{
			"model":   wireModelID(target),
			"content": parts,
		}
		if res := strings.TrimSpace(req.Resolution); res != "" {
			payload["resolution"] = strings.ToUpper(res)
		}
		if req.DurationSec != nil {
			payload["duration"] = *req.DurationSec
		}
		if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
			payload["ratio"] = ratio
		}
	} else {
		payload = map[string]any{
			"model":  wireModelID(target),
			"prompt": prompt,
		}
		if len(firstFrames) > 0 {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, firstFrames[0], "image/png")
			if err != nil {
				return nil, err
			}
			payload["first_frame_image"] = val
		}
		if len(lastFrames) > 0 {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, lastFrames[0], "image/png")
			if err != nil {
				return nil, err
			}
			payload["last_frame_image"] = val
		}
		if req.DurationSec != nil {
			payload["duration"] = *req.DurationSec
		}
		if res := strings.TrimSpace(req.Resolution); res != "" {
			payload["resolution"] = strings.ToUpper(res)
		}
	}
	if wm := strings.TrimSpace(req.Options["watermark"]); wm != "" {
		payload["aigc_watermark"] = strings.EqualFold(wm, "true")
	}

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(base, submitPath), "", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := firstStringAtPayloadPaths(submitResp,
		payloadStringPath{"task_id"},
		payloadStringPath{"taskId"},
		payloadStringPath{"id"},
	)
	if taskID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "task_id", "minimax.video submit response missing task_id", nil))
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *MiniMaxVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1", "/v2")
	prefix := visualEndpointPrefixPath(base)
	allowed := []string{
		miniMaxV1QueryPathTemplate,
		miniMaxV2QueryPathTemplate,
		prefix + miniMaxV1QueryPathTemplate,
		prefix + miniMaxV2QueryPathTemplate,
	}
	for _, tmpl := range allowed {
		if receipt.QueryPathTemplate == tmpl {
			return nil
		}
	}
	return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "minimax.video receipt query path template is invalid", ErrReceiptPathInvalid)
}

func (d *MiniMaxVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve minimax.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &resp); err != nil {
		return "", nil, err
	}

	// V2 envelope: {"task": {"id": ..., "status": ..., "content": {"url": ...}}}
	if taskObj, ok := resp["task"].(map[string]any); ok {
		if returnedID := ValueAsString(taskObj["id"]); returnedID != "" && returnedID != receipt.TaskID {
			return "", nil, dialectWireDecodeError(d.ID(), "task.id", "minimax.video v2 poll task id mismatch", nil)
		}
		rawStatus := strings.TrimSpace(ValueAsString(taskObj["status"]))
		switch strings.ToLower(rawStatus) {
		case "queued", "pending":
			return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
		case "running", "processing":
			return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
		case "cancelled", "canceled":
			return AsyncTaskStateCanceled, &AsyncTaskObservation{State: AsyncTaskStateCanceled, ProviderStatus: rawStatus}, nil
		case "failed", "fail":
			diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(taskObj))
			return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: rawStatus, Diagnostic: &diag}, nil
		case "succeeded", "success":
		default:
			return "", nil, dialectWireDecodeError(d.ID(), "task.status", fmt.Sprintf("unrecognized minimax.video v2 status %q", rawStatus), nil)
		}
		videoURL := strings.TrimSpace(ValueAsString(MapField(taskObj["content"], "url")))
		if !validNativeVideoArtifactURL(videoURL) {
			return "", nil, dialectWireDecodeError(d.ID(), "task.content.url", "minimax.video v2 succeeded without valid url", nil)
		}
		usage, err := miniMaxH3Usage(taskObj["usage"])
		if err != nil {
			return "", nil, dialectWireDecodeError(d.ID(), "task.usage", "minimax.video v2 invalid usage", err)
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
			Usage:          usage,
		}, nil
	}

	// V1 envelope: {"task_id": ..., "status": "Processing"|"Success"|"Fail", "file_id": ...}
	rawStatus := strings.TrimSpace(ValueAsString(resp["status"]))
	switch strings.ToLower(rawStatus) {
	case "", "queueing", "queued", "pending", "preparing":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
	case "processing", "running", "in_progress":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
	case "fail", "failed", "error":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: rawStatus, Diagnostic: &diag}, nil
	case "success", "succeeded", "completed":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized minimax.video v1 status %q", rawStatus), nil)
	}

	fileID := strings.TrimSpace(ValueAsString(resp["file_id"]))
	if fileID == "" {
		return "", nil, dialectWireDecodeError(d.ID(), "file_id", "minimax.video v1 succeeded without file_id", nil)
	}
	expectedID, parseErr := strconv.ParseInt(fileID, 10, 64)
	if parseErr != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "file_id", "minimax.video v1 file_id is not an int64", parseErr)
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1", "/v2")
	retrieveURL := JoinURL(base, "/v1/files/retrieve?file_id="+url.QueryEscape(fileID))
	var retrieveResp struct {
		File *struct {
			ID          *int64 `json:"file_id"`
			DownloadURL string `json:"download_url"`
		} `json:"file"`
		Base *struct {
			StatusCode *int `json:"status_code"`
		} `json:"base_resp"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, retrieveURL, "", nil, &retrieveResp); err != nil {
		return "", nil, err
	}
	if retrieveResp.Base == nil || retrieveResp.Base.StatusCode == nil || *retrieveResp.Base.StatusCode != 0 ||
		retrieveResp.File == nil || retrieveResp.File.ID == nil || *retrieveResp.File.ID != expectedID {
		return "", nil, dialectWireDecodeError(d.ID(), "file", "minimax.video file retrieve validation failed", nil)
	}
	downloadURL := strings.TrimSpace(retrieveResp.File.DownloadURL)
	if !validNativeVideoArtifactURL(downloadURL) {
		return "", nil, dialectWireDecodeError(d.ID(), "file.download_url", "minimax.video retrieve download_url is invalid", nil)
	}
	art := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID()})
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: downloadURL},
	}, nil
}

func (d *MiniMaxVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "minimax.video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func (d *MiniMaxVideoDialect) CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil {
		return ProviderTaskCleanupFailed, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "minimax.video cancel receipt is required", ErrInvalidReceipt)
	}
	if strings.Contains(receipt.QueryPathTemplate, "/v2/query/video_generation/") {
		return CancelMiniMaxH3Task(ctx, receipt.TaskID, wireModelID(target), mediaAdapterConfigFromDialectTarget(target))
	}
	return ProviderTaskCleanupUnsupported, nil
}

// ===========================================================================
// 2. RunwayVideoDialect ("runway.video")
// ===========================================================================

// RunwayVideoDialect implements VideoDialect for "runway.video".
type RunwayVideoDialect struct{}

// NewRunwayVideoDialect constructs a RunwayVideoDialect.
func NewRunwayVideoDialect() *RunwayVideoDialect { return &RunwayVideoDialect{} }

func (d *RunwayVideoDialect) ID() string         { return DialectRunwayVideo }
func (d *RunwayVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *RunwayVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleFirstFrame: {
				Role:             mediacustody.RoleFirstFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         3_932_100,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":       true,
			"mode":         true,
			"aspect_ratio": true,
			"duration_sec": true,
			"seed":         true,
			"options":      true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *RunwayVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *RunwayVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectRunwayVideo, status, body, hdr)
}

func runwayTargetWithVersion(target DialectTarget) DialectTarget {
	for k := range target.Headers {
		if strings.EqualFold(k, "X-Runway-Version") {
			return target
		}
	}
	return visualWithExtraHeaders(target, map[string]string{"X-Runway-Version": runwayAPIVersion})
}

func (d *RunwayVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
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
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(firstFrames) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or first_frame is required", nil)
	}

	body := map[string]any{"model": wireModelID(target)}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		if !isValidNumericAspectRatio(ratio) {
			return nil, visualSurfaceError(d.ID(), "aspect_ratio", fmt.Sprintf("runway.video invalid ratio %q", ratio))
		}
		body["ratio"] = ratio
	}
	if req.DurationSec != nil {
		body["duration"] = *req.DurationSec
	}
	if prompt != "" {
		body["promptText"] = prompt
	}
	if req.Seed != nil {
		body["seed"] = *req.Seed
	}
	if outFmt := strings.TrimSpace(req.Options["output_format"]); outFmt != "" {
		body["outputFormat"] = outFmt
	}

	resourcePath := "/text_to_video"
	if len(firstFrames) > 0 {
		resourcePath = "/image_to_video"
		uri, err := encodeDialectMediaDataURI(ctx, d.ID(), media, firstFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(uri, "data:") && len(uri) > 5<<20 {
			return nil, aidiagnostic.New(
				codes.ResourceExhausted,
				runtimev1.ReasonCode_ARTIFACT_TOO_LARGE,
				aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.CustodyOrInput, Dialect: d.ID(), Field: "first_frame"},
				"runway.video encoded image data URI exceeds 5 MiB limit",
			)
		}
		body["promptImage"] = []any{map[string]any{"uri": uri, "position": "first"}}
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "runway.video endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	submitURL, err := resolveOpenAIDialectURL(d.ID(), target, resourcePath)
	if err != nil {
		return nil, err
	}
	queryTemplate := prefix + runwayVideoQueryPathTemplate

	var out struct {
		ID string `json:"id"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, runwayTargetWithVersion(target), http.MethodPost, submitURL, "", body, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if strings.TrimSpace(out.ID) == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "id", "runway.video submit response missing id", nil))
	}
	return buildDialectAsyncReceipt(d, target, out.ID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *RunwayVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	prefix := visualEndpointPrefixPath(base)
	if receipt.QueryPathTemplate != runwayVideoQueryPathTemplate && receipt.QueryPathTemplate != prefix+runwayVideoQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "runway.video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *RunwayVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve runway.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}
	var out struct {
		ID          string   `json:"id"`
		Status      string   `json:"status"`
		Output      []string `json:"output"`
		FailureCode string   `json:"failureCode"`
		Failure     string   `json:"failure"`
		Cost        *struct {
			Credits *int64 `json:"credits"`
		} `json:"cost"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, runwayTargetWithVersion(target), http.MethodGet, pollURL, "", nil, &out); err != nil {
		return "", nil, err
	}
	if out.ID != "" && out.ID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "id", "runway.video poll id mismatch", nil)
	}
	switch out.Status {
	case "PENDING", "THROTTLED":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "RUNNING":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "CANCELLED":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{State: AsyncTaskStateCanceled, ProviderStatus: out.Status}, nil
	case "FAILED":
		diag := visualAsyncFailureDiagnostic(d.ID(), FirstNonEmpty(out.FailureCode, out.Status), out.Failure)
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: out.Status, Diagnostic: &diag}, nil
	case "SUCCEEDED":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized runway.video status %q", out.Status), nil)
	}
	if len(out.Output) != 1 || !validNativeVideoArtifactURL(out.Output[0]) {
		return "", nil, dialectWireDecodeError(d.ID(), "output", "runway.video succeeded without valid output URL", nil)
	}
	meta := map[string]any{"dialect": d.ID()}
	if out.Cost != nil && out.Cost.Credits != nil {
		meta["provider_cost_credits"] = strconv.FormatInt(*out.Cost.Credits, 10)
	}
	art := BinaryArtifact("video/mp4", nil, meta)
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: out.Status,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: out.Output[0]},
	}, nil
}

func (d *RunwayVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "runway.video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func (d *RunwayVideoDialect) CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil {
		return ProviderTaskCleanupFailed, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "runway.video cancel receipt is required", ErrInvalidReceipt)
	}
	return cancelRunwayTask(ctx, receipt.TaskID, mediaAdapterConfigFromDialectTarget(target))
}

// ===========================================================================
// 3. PikaVideoDialect ("pika.video")
// ===========================================================================

// PikaVideoDialect implements VideoDialect for "pika.video".
type PikaVideoDialect struct{}

// NewPikaVideoDialect constructs a PikaVideoDialect.
func NewPikaVideoDialect() *PikaVideoDialect { return &PikaVideoDialect{} }

func (d *PikaVideoDialect) ID() string         { return DialectPikaVideo }
func (d *PikaVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *PikaVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	refMIMEs := []string{"image/png", "image/jpeg", "image/webp", "video/mp4", "audio/wav", "audio/mpeg"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleFirstFrame: {
				InputTransportByKind: map[mediacustody.MediaKind]MediaInputTransportMode{mediacustody.MediaKindImage: InputTransportFirstPartyUpload},
				Role:                 mediacustody.RoleFirstFrame,
				MediaKinds:           []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:             1,
				MaxBytes:             20 << 20,
				AcceptedMIMEs:        imageMIMEs,
				AllowRemoteHTTPS:     true,
			},
			mediacustody.RoleLastFrame: {
				InputTransportByKind: map[mediacustody.MediaKind]MediaInputTransportMode{mediacustody.MediaKindImage: InputTransportFirstPartyUpload},
				Role:                 mediacustody.RoleLastFrame,
				MediaKinds:           []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:             1,
				MaxBytes:             20 << 20,
				AcceptedMIMEs:        imageMIMEs,
				AllowRemoteHTTPS:     true,
			},
			mediacustody.RoleReference: {
				InputTransportByKind: map[mediacustody.MediaKind]MediaInputTransportMode{mediacustody.MediaKindImage: InputTransportFirstPartyUpload, mediacustody.MediaKindVideo: InputTransportFirstPartyUpload, mediacustody.MediaKindAudio: InputTransportFirstPartyUpload},
				Role:                 mediacustody.RoleReference,
				MediaKinds:           []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindVideo, mediacustody.MediaKindAudio},
				MaxBytesByKind:       map[mediacustody.MediaKind]int64{mediacustody.MediaKindAudio: 15_000_000},
				MaxItems:             -1,
				MaxBytes:             50 << 20,
				AcceptedMIMEs:        refMIMEs,
				AllowRemoteHTTPS:     true,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": true,
			"mode":            true,
			"aspect_ratio":    true,
			"resolution":      true,
			"duration_sec":    true,
			"seed":            true,
			"options":         true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
			mediacustody.RoleLastFrame:  true,
			mediacustody.RoleReference:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *PikaVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *PikaVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectPikaVideo, status, body, hdr)
}

func isValidNumericAspectRatio(ratio string) bool {
	a, b, ok := strings.Cut(ratio, ":")
	if !ok || a == "" || b == "" {
		return false
	}
	w, errA := strconv.Atoi(a)
	h, errB := strconv.Atoi(b)
	return errA == nil && errB == nil && w > 0 && h > 0
}

func pikaInputContentIndex(item mediacustody.CapturedInput) int {
	if item.Attributes != nil {
		if raw := strings.TrimSpace(item.Attributes["content_index"]); raw != "" {
			if idx, err := strconv.Atoi(raw); err == nil && idx >= 0 {
				return idx
			}
		}
	}
	return item.Ordinal
}

// PreparePikaDialectInputs mints presigned upload slots and uploads owned binary
// inputs before Pika video generation, persisting each hosted URL before PUT and
// marking PutComplete=true after PUT. The caller (Remote Media Host) must invoke
// this with generation dispatch intent disabled while keeping current authority
// and Connector outbound fencing active.
func PreparePikaDialectInputs(ctx context.Context, target DialectTarget, media mediacustody.ResolvedMedia, record func(PikaInputUpload) error) ([]PikaInputUpload, error) {
	if media == nil {
		return nil, nil
	}
	var owned []mediacustody.CapturedInput
	for _, role := range []mediacustody.Role{mediacustody.RoleFirstFrame, mediacustody.RoleLastFrame, mediacustody.RoleReference} {
		for _, item := range orderedMediaByRole(media, role) {
			if item.SourceKind != mediacustody.SourceKindHTTPSURL {
				owned = append(owned, item)
			}
		}
	}
	if len(owned) == 0 {
		return nil, nil
	}
	sort.SliceStable(owned, func(i, j int) bool {
		return pikaInputContentIndex(owned[i]) < pikaInputContentIndex(owned[j])
	})
	if record == nil {
		return nil, fmt.Errorf("Pika input upload has no durable Job owner")
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return nil, dialectConfigError(DialectPikaVideo, "endpoint", "pika.video endpoint is required", ErrInvalidDialectTarget)
	}
	uploadMintURL := JoinURL(base, "/v1/media/uploads")
	reqCtx := dialectRequestContext(ctx, target)
	dialect := NewPikaVideoDialect()

	uploads := make([]PikaInputUpload, 0, len(owned))
	for _, input := range owned {
		raw, mimeType, readErr := readDialectMediaBytes(reqCtx, DialectPikaVideo, media, input)
		if readErr != nil {
			return uploads, readErr
		}
		if mimeType == "" {
			switch input.MediaKind {
			case mediacustody.MediaKindVideo:
				mimeType = "video/mp4"
			case mediacustody.MediaKindAudio:
				mimeType = "audio/wav"
			default:
				mimeType = "image/png"
			}
		}
		var out struct {
			UploadURL string            `json:"upload_url"`
			URL       string            `json:"url"`
			Method    string            `json:"method"`
			Headers   map[string]string `json:"headers"`
			ExpiresIn int               `json:"expires_in"`
			MaxBytes  int64             `json:"max_bytes"`
		}
		if _, _, err := doDialectJSONRequest(reqCtx, dialect, target, http.MethodPost, uploadMintURL, "", map[string]any{
			"content_type": mimeType,
			"size_bytes":   len(raw),
		}, &out); err != nil {
			return uploads, err
		}
		item := PikaInputUpload{ContentIndex: pikaInputContentIndex(input), URL: out.URL}
		if ValidatePikaInputUpload(item) != nil || !validNativeVideoArtifactURL(out.UploadURL) || (out.Method != "" && out.Method != "PUT") || out.ExpiresIn < 1 || out.ExpiresIn > 300 || out.MaxBytes < int64(len(raw)) {
			return uploads, pikaOutputInvalid()
		}
		headers := http.Header{}
		for name, value := range out.Headers {
			switch strings.ToLower(name) {
			case "authorization", "proxy-authorization", "x-api-key", "x-goog-api-key", "api-key", "cookie", "host", "transfer-encoding", "connection":
				return uploads, pikaOutputInvalid()
			}
			headers.Set(name, value)
		}
		length, err := strconv.ParseInt(headers.Get("Content-Length"), 10, 64)
		if err != nil || length != int64(len(raw)) || headers.Get("Content-Type") != mimeType {
			return uploads, pikaOutputInvalid()
		}
		// Persist the owned hosted locator before transmitting any source bytes.
		if err := record(item); err != nil {
			return uploads, err
		}
		uploads = append(uploads, item)
		client, request, err := newSecuredHTTPRequest(reqCtx, http.MethodPut, out.UploadURL, bytes.NewReader(raw))
		if err != nil {
			return uploads, err
		}
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		request.Header = headers
		request.ContentLength = length
		put, err := client.Do(request)
		if err != nil {
			client.CloseIdleConnections()
			return uploads, MapProviderRequestError(err)
		}
		_ = put.Body.Close()
		client.CloseIdleConnections()
		if put.StatusCode < 200 || put.StatusCode >= 300 {
			return uploads, MapProviderHTTPError(put.StatusCode, nil)
		}
		item.PutComplete = true
		uploads[len(uploads)-1] = item
		if err := record(item); err != nil {
			return uploads, err
		}
	}
	return uploads, nil
}

func (d *PikaVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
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

	modelPath, err := escapeSlashPathSegments(wireModelID(target))
	if err != nil {
		return nil, dialectConfigError(d.ID(), "model_id", "invalid pika model path", err)
	}

	prepared := req.PreparedPikaInputs
	hasPrepared := len(prepared) > 0
	hasRecorder := req.PikaUploadRecorder != nil
	hasOwnedBinary := false
	for _, item := range append(append(append([]mediacustody.CapturedInput(nil), firstFrames...), lastFrames...), refs...) {
		if item.SourceKind != mediacustody.SourceKindHTTPSURL {
			hasOwnedBinary = true
			break
		}
	}
	if hasOwnedBinary && !hasPrepared && hasRecorder {
		var prepErr error
		prepared, prepErr = PreparePikaDialectInputs(ctx, target, media, req.PikaUploadRecorder)
		if prepErr != nil {
			return nil, prepErr
		}
		hasPrepared = true
	}
	byIndex := make(map[int]PikaInputUpload, len(prepared))
	for _, u := range prepared {
		byIndex[u.ContentIndex] = u
	}
	resolveMediaURL := func(item mediacustody.CapturedInput, fallbackMIME string) (string, error) {
		if item.SourceKind == mediacustody.SourceKindHTTPSURL {
			return item.RemoteURL, nil
		}
		if hasPrepared || hasRecorder {
			u, ok := byIndex[pikaInputContentIndex(item)]
			if !ok || !u.PutComplete {
				return "", pikaCapturedInputError()
			}
			return u.URL, nil
		}
		return encodeDialectMediaDataURI(ctx, d.ID(), media, item, fallbackMIME)
	}

	body := map[string]any{"prompt": prompt}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		body["resolution"] = res
	}
	if req.DurationSec != nil {
		durField := FirstNonEmpty(dialectQuirkValue(target.Quirks, "duration_field"), "duration_s")
		body[durField] = *req.DurationSec
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		body["negative_prompt"] = neg
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		body["aspect_ratio"] = ratio
	}
	if req.Seed != nil {
		body["seed"] = *req.Seed
	}
	if len(firstFrames) > 0 {
		val, err := resolveMediaURL(firstFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		body["image"] = val
	}
	if len(lastFrames) > 0 {
		val, err := resolveMediaURL(lastFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		body["last_frame_image"] = val
	}
	if len(refs) > 0 {
		refArr := make([]any, 0, len(refs))
		for _, item := range refs {
			kind, fallbackMIME := "image", "image/png"
			switch item.MediaKind {
			case mediacustody.MediaKindVideo:
				kind, fallbackMIME = "video", "video/mp4"
			case mediacustody.MediaKindAudio:
				kind, fallbackMIME = "audio", "audio/wav"
			}
			val, err := resolveMediaURL(item, fallbackMIME)
			if err != nil {
				return nil, err
			}
			refArr = append(refArr, map[string]any{"type": kind, "url": val})
		}
		body["references"] = refArr
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "pika.video endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	submitPath := "/v1/media/" + modelPath
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	queryTemplate := prefix + pikaVideoQueryPathTemplate

	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal pika.video request", err)
	}
	reqCtx := dialectRequestContext(ctx, target)
	client, httpReq, err := newSecuredHTTPRequest(reqCtx, http.MethodPost, JoinURL(base, submitPath), bytes.NewReader(rawBody))
	if err != nil {
		return nil, dialectTransportError(reqCtx, d.ID(), err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	applyDialectHeadersAndAuth(httpReq, target, "")
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(dialectTransportError(reqCtx, d.ID(), err))
	}
	defer func() { _ = resp.Body.Close() }()
	rawResp, readErr := readLimitedResponseBody(resp.Body, 1<<20)
	if readErr != nil {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "response", "pika.video submit response read failed", readErr))
	}
	var out pikaJob
	decodeErr := json.Unmarshal(rawResp, &out)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Rejected admission may still carry a durable failed job on 403/429.
		// Retain its original receipt rather than resubmitting.
		if decodeErr != nil || !validPikaTaskID(out.ID) || out.Status != "failed" || (resp.StatusCode != http.StatusForbidden && resp.StatusCode != http.StatusTooManyRequests) {
			return nil, d.NormalizeError(resp.StatusCode, rawResp, resp.Header)
		}
	} else if decodeErr != nil || !validPikaTaskID(out.ID) || !pikaJobStatus(out.Status) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "id", "pika.video submit response missing valid id or status", decodeErr))
	}
	return buildDialectAsyncReceipt(d, target, out.ID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *PikaVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	prefix := visualEndpointPrefixPath(base)
	if receipt.QueryPathTemplate != pikaVideoQueryPathTemplate && receipt.QueryPathTemplate != prefix+pikaVideoQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "pika.video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *PikaVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve pika.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var out pikaJob
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &out); err != nil {
		return "", nil, err
	}
	if out.ID != receipt.TaskID || !pikaJobStatus(out.Status) {
		return "", nil, dialectWireDecodeError(d.ID(), "id", "pika.video poll response id or status invalid", nil)
	}
	switch out.Status {
	case "queued":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "running":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "cancelled":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{State: AsyncTaskStateCanceled, ProviderStatus: out.Status}, nil
	case "failed":
		errCode := ""
		if out.Error != nil {
			errCode = out.Error.Code
		}
		diag := visualAsyncFailureDiagnostic(d.ID(), FirstNonEmpty(errCode, out.Status), "")
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: out.Status, Diagnostic: &diag}, nil
	case "completed":
	}
	if out.DeletedAt != nil || out.Output == nil || out.Output.MediaType != "video" || out.Output.Video == nil || !validNativeVideoArtifactURL(out.Output.Video.URL) {
		return "", nil, dialectWireDecodeError(d.ID(), "output", "pika.video completed without valid video output", nil)
	}

	meta := map[string]any{"dialect": d.ID()}
	var usage *runtimev1.UsageStats
	if u := out.Usage; u != nil {
		if (u.Input != nil && *u.Input < 0) || (u.Output != nil && *u.Output < 0) || (u.VideoOutput != nil && *u.VideoOutput < 0) ||
			(u.OutputSeconds != nil && (*u.OutputSeconds < 0 || math.IsNaN(*u.OutputSeconds) || math.IsInf(*u.OutputSeconds, 0))) {
			return "", nil, dialectWireDecodeError(d.ID(), "usage", "pika.video returned invalid usage metrics", nil)
		}
		if u.Input != nil && u.Output != nil {
			usage = &runtimev1.UsageStats{InputTokens: *u.Input, OutputTokens: *u.Output}
		}
		if u.VideoOutput != nil {
			meta["provider_video_output_tokens"] = strconv.FormatInt(*u.VideoOutput, 10)
		}
		if u.OutputSeconds != nil {
			meta["provider_output_seconds"] = *u.OutputSeconds
		}
	}
	if b := out.Billing; b != nil {
		if b.Charge != nil && *b.Charge < 0 {
			return "", nil, dialectWireDecodeError(d.ID(), "billing", "pika.video returned negative charge_micro_usd", nil)
		}
		if strings.EqualFold(strings.TrimSpace(b.State), "settled") && b.Charge != nil {
			meta["provider_charge_micro_usd"] = strconv.FormatInt(*b.Charge, 10)
		}
	}
	art := BinaryArtifact("video/mp4", nil, meta)
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: out.Status,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: out.Output.Video.URL},
		Usage:          usage,
	}, nil
}

func (d *PikaVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "pika.video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func (d *PikaVideoDialect) CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil {
		return ProviderTaskCleanupFailed, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "pika.video cancel receipt is required", ErrInvalidReceipt)
	}
	return cancelPikaTask(ctx, receipt.TaskID, mediaAdapterConfigFromDialectTarget(target))
}

// ===========================================================================
// 4. XAIVideoDialect ("xai.video")
// ===========================================================================

// XAIVideoDialect implements VideoDialect for "xai.video".
type XAIVideoDialect struct{}

// NewXAIVideoDialect constructs an XAIVideoDialect.
func NewXAIVideoDialect() *XAIVideoDialect { return &XAIVideoDialect{} }

func (d *XAIVideoDialect) ID() string         { return DialectXAIVideo }
func (d *XAIVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *XAIVideoDialect) Surface(_ *DialectQuirks) WireSurface {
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
}

func (d *XAIVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *XAIVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectXAIVideo, status, body, hdr)
}

func (d *XAIVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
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
	if prompt == "" && len(firstFrames) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or media input is required", nil)
	}

	payload := map[string]any{"model": wireModelID(target)}
	if prompt != "" {
		payload["prompt"] = prompt
	}
	if req.DurationSec != nil {
		payload["duration"] = *req.DurationSec
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		payload["resolution"] = res
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if req.GenerateAudio != nil {
		payload["generate_audio"] = *req.GenerateAudio
	}
	if len(firstFrames) > 0 {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, firstFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		payload["image"] = map[string]any{"url": val}
	}
	if len(lastFrames) > 0 {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, lastFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		payload["last_frame"] = map[string]any{"url": val}
	}
	if len(refs) > 0 {
		encodedRefs := make([]map[string]any, 0, len(refs))
		for _, item := range refs {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			encodedRefs = append(encodedRefs, map[string]any{"url": val})
		}
		payload["reference_images"] = encodedRefs
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "xai.video endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	submitURL, err := resolveOpenAIDialectURL(d.ID(), target, "/videos/generations")
	if err != nil {
		return nil, err
	}
	queryTemplate := prefix + xaiVideoQueryPathTemplate

	var out struct {
		RequestID string `json:"request_id"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "", payload, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if !validXAITaskID(out.RequestID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "request_id", "xai.video submit response missing valid request_id", nil))
	}
	return buildDialectAsyncReceipt(d, target, out.RequestID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *XAIVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	prefix := visualEndpointPrefixPath(base)
	if receipt.QueryPathTemplate != xaiVideoQueryPathTemplate && receipt.QueryPathTemplate != prefix+xaiVideoQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "xai.video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *XAIVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve xai.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var out struct {
		Status string         `json:"status"`
		Error  *xaiTaskError  `json:"error"`
		Usage  *xaiMediaUsage `json:"usage"`
		Video  *struct {
			URL        string `json:"url"`
			Duration   *int32 `json:"duration"`
			Moderation *bool  `json:"respect_moderation"`
		} `json:"video"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &out); err != nil {
		return "", nil, err
	}
	switch out.Status {
	case "pending":
		if out.Error != nil {
			return "", nil, dialectWireDecodeError(d.ID(), "error", "xai.video pending response contained error", nil)
		}
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "running", "processing":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "failed":
		errCode := ""
		if out.Error != nil {
			errCode = out.Error.Code
		}
		diag := visualAsyncFailureDiagnostic(d.ID(), FirstNonEmpty(errCode, out.Status), "xAI video generation failed")
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: out.Status, Diagnostic: &diag}, nil
	case "done":
		if out.Error != nil {
			return "", nil, dialectWireDecodeError(d.ID(), "error", "xai.video done response contained error", nil)
		}
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized xai.video status %q", out.Status), nil)
	}
	if out.Video == nil || !validNativeVideoArtifactURL(out.Video.URL) {
		return "", nil, dialectWireDecodeError(d.ID(), "video", "xai.video done response missing valid video.url", nil)
	}
	if out.Video.Moderation != nil && !*out.Video.Moderation {
		diag := aidiagnostic.ExecutionDiagnostic{
			Layer:           aidiagnostic.UpstreamOrEngine,
			Dialect:         d.ID(),
			UpstreamCode:    "respect_moderation_false",
			UpstreamMessage: "xai.video output blocked by content moderation",
			Retryable:       false,
		}
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: "moderated", Diagnostic: &diag}, nil
	}
	usage, err := out.Usage.normalize()
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "usage", "xai.video returned invalid usage", err)
	}
	meta := map[string]any{"dialect": d.ID()}
	if out.Usage != nil && out.Usage.Cost != nil {
		meta["provider_cost_in_usd_ticks"] = strconv.FormatInt(*out.Usage.Cost, 10)
	}
	art := BinaryArtifact("video/mp4", nil, meta)
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	if out.Video.Duration != nil && *out.Video.Duration > 0 {
		art.DurationMs = int64(*out.Video.Duration) * 1000
	}
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: out.Status,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: out.Video.URL},
		Usage:          usage,
	}, nil
}

func (d *XAIVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "xai.video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

// ===========================================================================
// 5. TogetherVideoDialect ("together.video")
// ===========================================================================

// TogetherVideoDialect implements VideoDialect for "together.video".
type TogetherVideoDialect struct{}

const togetherVideoQueryPath = "/v2/videos/{task_id}"

func validTogetherVideoID(id string) bool {
	return id != "" && len(id) <= 128 && strings.IndexFunc(id, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_')
	}) < 0
}

// NewTogetherVideoDialect constructs a TogetherVideoDialect.
func NewTogetherVideoDialect() *TogetherVideoDialect { return &TogetherVideoDialect{} }

func (d *TogetherVideoDialect) ID() string         { return DialectTogetherVideo }
func (d *TogetherVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *TogetherVideoDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleFirstFrame: {
				Role:             mediacustody.RoleFirstFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleLastFrame: {
				Role:             mediacustody.RoleLastFrame,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": true,
			"mode":            true,
			"aspect_ratio":    true,
			"resolution":      true,
			"duration_sec":    true,
			"fps":             true,
			"seed":            true,
			"generate_audio":  true,
			"options":         true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *TogetherVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *TogetherVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectTogetherVideo, status, body, hdr)
}

func (d *TogetherVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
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

	body := map[string]any{
		"model":         wireModelID(target),
		"prompt":        prompt,
		"output_format": "MP4",
	}
	if req.DurationSec != nil {
		body["seconds"] = strconv.Itoa(int(*req.DurationSec))
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		body["resolution"] = strings.ToUpper(res)
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		body["ratio"] = ratio
	}
	if req.FPS != nil {
		body["fps"] = *req.FPS
	} else {
		body["fps"] = int32(30)
	}
	if req.GenerateAudio != nil {
		body["generate_audio"] = *req.GenerateAudio
	} else {
		body["generate_audio"] = true
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		body["negative_prompt"] = neg
	}
	if req.Seed != nil {
		body["seed"] = *req.Seed
	}
	frames := make([]any, 0, len(firstFrames)+len(lastFrames))
	for _, item := range firstFrames {
		raw, _, err := readDialectMediaBytes(ctx, d.ID(), media, item)
		if err != nil {
			return nil, err
		}
		frames = append(frames, map[string]any{"input_image": base64.StdEncoding.EncodeToString(raw), "frame": "first"})
	}
	for _, item := range lastFrames {
		raw, _, err := readDialectMediaBytes(ctx, d.ID(), media, item)
		if err != nil {
			return nil, err
		}
		frames = append(frames, map[string]any{"input_image": base64.StdEncoding.EncodeToString(raw), "frame": "last"})
	}
	if len(frames) > 0 {
		body["media"] = map[string]any{"frame_images": frames}
	}

	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1", "/v2")
	if base == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "together.video endpoint is required", ErrInvalidDialectTarget)
	}
	prefix := visualEndpointPrefixPath(base)
	submitPath := "/v2/videos"
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	queryTemplate := prefix + togetherVideoQueryTemplate

	var out struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(base, submitPath), "", body, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if !validTogetherVideoID(out.ID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "id", "together.video submit response missing valid id", nil))
	}
	switch out.Status {
	case "", "queued", "in_progress", "completed", "failed":
	default:
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized together.video status %q", out.Status), nil))
	}
	return buildDialectAsyncReceipt(d, target, out.ID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *TogetherVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1", "/v2")
	prefix := visualEndpointPrefixPath(base)
	if receipt.QueryPathTemplate != togetherVideoQueryTemplate && receipt.QueryPathTemplate != prefix+togetherVideoQueryTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "together.video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *TogetherVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve together.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var out struct {
		ID      string `json:"id"`
		Status  string `json:"status"`
		Outputs *struct {
			URL string `json:"video_url"`
		} `json:"outputs"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &out); err != nil {
		return "", nil, err
	}
	if out.ID != "" && out.ID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "id", "together.video poll id mismatch", nil)
	}
	switch out.Status {
	case "queued", "pending":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "in_progress", "running":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "failed":
		diag := visualAsyncFailureDiagnostic(d.ID(), out.Status, "together.video generation failed")
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: out.Status, Diagnostic: &diag}, nil
	case "completed":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized together.video status %q", out.Status), nil)
	}
	if out.Outputs == nil || !validNativeVideoArtifactURL(out.Outputs.URL) {
		return "", nil, dialectWireDecodeError(d.ID(), "outputs.video_url", "together.video completed without valid outputs.video_url", nil)
	}
	art := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID()})
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: out.Status,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: out.Outputs.URL},
	}, nil
}

func (d *TogetherVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "together.video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

// ===========================================================================
// 6. OpenRouterVideoDialect ("openrouter.video")
// ===========================================================================

// OpenRouterVideoDialect implements VideoDialect for "openrouter.video".
// Authenticated content downloads are strictly bound to the target origin's
// /v1/videos/{task_id}/content?index=0 endpoint derived from the original receipt.
type OpenRouterVideoDialect struct{}

// NewOpenRouterVideoDialect constructs an OpenRouterVideoDialect.
func NewOpenRouterVideoDialect() *OpenRouterVideoDialect { return &OpenRouterVideoDialect{} }

func (d *OpenRouterVideoDialect) ID() string         { return DialectOpenRouterVideo }
func (d *OpenRouterVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *OpenRouterVideoDialect) Surface(_ *DialectQuirks) WireSurface {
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
			"prompt":         true,
			"mode":           true,
			"aspect_ratio":   true,
			"resolution":     true,
			"duration_sec":   true,
			"generate_audio": true,
			"options":        true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
			mediacustody.RoleLastFrame:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *OpenRouterVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenRouterVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenRouterVideo, status, body, hdr)
}

func (d *OpenRouterVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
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

	body := map[string]any{
		"model":  wireModelID(target),
		"prompt": prompt,
	}
	if req.DurationSec != nil {
		body["duration"] = *req.DurationSec
	} else {
		body["duration"] = int32(3)
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		if strings.EqualFold(res, "4k") {
			body["resolution"] = "4K"
		} else {
			body["resolution"] = res
		}
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		body["aspect_ratio"] = ratio
	}
	if req.GenerateAudio != nil {
		body["generate_audio"] = *req.GenerateAudio
	} else {
		body["generate_audio"] = true
	}

	frames := make([]any, 0, len(firstFrames)+len(lastFrames))
	for _, item := range firstFrames {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
		if err != nil {
			return nil, err
		}
		frames = append(frames, map[string]any{
			"type":       "image_url",
			"image_url":  map[string]any{"url": val},
			"frame_type": "first_frame",
		})
	}
	for _, item := range lastFrames {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
		if err != nil {
			return nil, err
		}
		frames = append(frames, map[string]any{
			"type":       "image_url",
			"image_url":  map[string]any{"url": val},
			"frame_type": "last_frame",
		})
	}
	if len(frames) > 0 {
		body["frame_images"] = frames
	}

	submitURL, err := resolveOpenAIDialectURL(d.ID(), target, "/videos")
	if err != nil {
		return nil, err
	}
	queryTemplate := openRouterVideoQueryTemplateForTarget(submitURL)

	var out struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "", body, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if !validOpenRouterTaskID(out.ID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "id", "openrouter.video submit response missing valid id", nil))
	}
	switch out.Status {
	case "", "pending", "in_progress", "completed":
	default:
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized openrouter.video status %q", out.Status), nil))
	}
	return buildDialectAsyncReceipt(d, target, out.ID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *OpenRouterVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	submitURL, err := resolveOpenAIDialectURL(d.ID(), target, "/videos")
	if err != nil {
		return err
	}
	expected := openRouterVideoQueryTemplateForTarget(submitURL)
	if receipt.QueryPathTemplate != expected && receipt.QueryPathTemplate != openRouterVideoQueryTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "openrouter.video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *OpenRouterVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve openrouter.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var out struct {
		ID     string   `json:"id"`
		Status string   `json:"status"`
		URLs   []string `json:"unsigned_urls"`
		Usage  *struct {
			Cost *float64 `json:"cost"`
		} `json:"usage"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &out); err != nil {
		return "", nil, err
	}
	if out.ID != "" && out.ID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "id", "openrouter.video poll id mismatch", nil)
	}
	switch out.Status {
	case "pending":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "in_progress":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: out.Status, NextPollAfter: defaultAsyncPollInterval}, nil
	case "cancelled":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{State: AsyncTaskStateCanceled, ProviderStatus: out.Status}, nil
	case "failed":
		diag := visualAsyncFailureDiagnostic(d.ID(), out.Status, "openrouter.video generation failed")
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: out.Status, Diagnostic: &diag}, nil
	case "completed":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized openrouter.video status %q", out.Status), nil)
	}
	if len(out.URLs) == 0 {
		return "", nil, dialectWireDecodeError(d.ID(), "unsigned_urls", "openrouter.video completed without unsigned_urls", nil)
	}

	// Strictly bind authenticated content download to the original task ID on the authorized origin.
	contentURL := strings.TrimRight(pollURL, "/") + "/content?index=0"
	meta := map[string]any{"dialect": d.ID()}
	if out.Usage != nil && out.Usage.Cost != nil {
		if *out.Usage.Cost < 0 {
			return "", nil, dialectWireDecodeError(d.ID(), "usage.cost", "negative openrouter.video cost", nil)
		}
		meta["provider_cost_usd"] = *out.Usage.Cost
	}
	art := BinaryArtifact("video/mp4", nil, meta)
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: out.Status,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: contentURL},
	}, nil
}

func (d *OpenRouterVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) != 1 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "openrouter.video observation must be succeeded with 1 artifact", ErrAsyncObservationInvalid)
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve openrouter.video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return nil, err
	}
	expectedContentURL := strings.TrimRight(pollURL, "/") + "/content?index=0"
	art := obs.Artifacts[0]
	if art == nil || strings.TrimSpace(art.GetArtifactId()) == "" {
		return nil, dialectWireDecodeError(d.ID(), "artifacts", "artifact id is missing", nil)
	}
	if gotURL := strings.TrimSpace(obs.ArtifactURIs[art.GetArtifactId()]); gotURL != "" && gotURL != expectedContentURL {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "openrouter.video content URL does not match authorized task content path", ErrReceiptExternalURL)
	}
	rawBytes, _, err := downloadDialectBinaryURL(ctx, d, target, expectedContentURL, "video/mp4,application/octet-stream", maxDialectVideoRespBytes, true, "")
	if err != nil {
		return nil, err
	}
	mimeType, width, height, err := inspectDialectVideoBytes(d.ID(), rawBytes)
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
	return map[string]*MediaArtifactBody{
		art.GetArtifactId(): {Bytes: rawBytes},
	}, nil
}

func openRouterVideoQueryTemplateForTarget(submitURL string) string {
	if parsed, err := url.Parse(submitURL); err == nil {
		trimmed := strings.TrimRight(parsed.Path, "/")
		if trimmed != "" {
			return trimmed + "/{task_id}"
		}
	}
	return openRouterVideoQueryTemplate
}

// ===========================================================================
// 7. GLMAsyncVideoDialect ("glm.async_video")
// ===========================================================================

// GLMAsyncVideoDialect implements VideoDialect for "glm.async_video" (Zhipu GLM
// /api/paas/v4/videos/generations -> /api/paas/v4/async-result/{task_id}).
type GLMAsyncVideoDialect struct{}

// NewGLMAsyncVideoDialect constructs a GLMAsyncVideoDialect.
func NewGLMAsyncVideoDialect() *GLMAsyncVideoDialect { return &GLMAsyncVideoDialect{} }

func (d *GLMAsyncVideoDialect) ID() string         { return DialectGLMAsyncVideo }
func (d *GLMAsyncVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *GLMAsyncVideoDialect) Surface(_ *DialectQuirks) WireSurface {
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
			"prompt":            true,
			"negative_prompt":   true,
			"mode":              true,
			"aspect_ratio":      true,
			"resolution":        true,
			"duration_sec":      true,
			"fps":               true,
			"seed":              true,
			"generate_audio":    true,
			"return_last_frame": true,
			"camera_fixed":      true,
			"options":           true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleFirstFrame: true,
			mediacustody.RoleLastFrame:  true,
			mediacustody.RoleReference:  true,
		},
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *GLMAsyncVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GLMAsyncVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGLMAsyncVideo, status, body, hdr)
}

func (d *GLMAsyncVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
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
	if prompt == "" && len(firstFrames) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or image input is required", nil)
	}

	payload := map[string]any{
		"model":  wireModelID(target),
		"prompt": prompt,
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		payload["negative_prompt"] = neg
	}
	if mode := strings.TrimSpace(req.Mode); mode != "" {
		payload["mode"] = mode
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		payload["resolution"] = res
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if req.DurationSec != nil {
		payload["duration_sec"] = *req.DurationSec
	}
	if req.FPS != nil {
		payload["fps"] = *req.FPS
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if req.GenerateAudio != nil {
		payload["generate_audio"] = *req.GenerateAudio
	}
	if req.ReturnLastFrame {
		payload["return_last_frame"] = true
	}
	if req.CameraFixed != nil {
		payload["camera_fixed"] = *req.CameraFixed
	}
	if len(firstFrames) > 0 {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, firstFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		payload["image_url"] = val
		payload["first_frame_uri"] = val
	}
	if len(lastFrames) > 0 {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, lastFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		payload["last_frame_uri"] = val
	}
	if len(refs) > 0 {
		encodedRefs := make([]string, 0, len(refs))
		for _, item := range refs {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			encodedRefs = append(encodedRefs, val)
		}
		payload["reference_images"] = encodedRefs
	}

	submitURL, queryTemplate, err := resolveGLMDialectVideoEndpoints(d.ID(), target)
	if err != nil {
		return nil, err
	}
	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := firstStringAtPayloadPaths(submitResp,
		payloadStringPath{"task_id"},
		payloadStringPath{"taskId"},
		payloadStringPath{"id"},
		payloadStringPath{"data", "id"},
	)
	if taskID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "id", "glm.async_video submit response missing task id", nil))
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *GLMAsyncVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	_, expected, err := resolveGLMDialectVideoEndpoints(d.ID(), target)
	if err != nil {
		return err
	}
	if receipt.QueryPathTemplate != expected &&
		receipt.QueryPathTemplate != glmVideoDefaultQueryTemplate &&
		receipt.QueryPathTemplate != glmVideoRelativeQueryTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "glm.async_video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *GLMAsyncVideoDialect) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve glm.async_video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &resp); err != nil {
		return "", nil, err
	}
	if returnedID := firstStringAtPayloadPaths(resp, payloadStringPath{"id"}, payloadStringPath{"task_id"}); returnedID != "" && returnedID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "id", "glm.async_video poll task id mismatch", nil)
	}

	rawStatus := FirstNonEmpty(ValueAsString(resp["task_status"]), ValueAsString(resp["status"]))
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "pending", "queued", "submitted":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
	case "processing", "running", "in_progress":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
	case "canceled", "cancelled":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{State: AsyncTaskStateCanceled, ProviderStatus: rawStatus}, nil
	case "fail", "failed", "error":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: rawStatus, Diagnostic: &diag}, nil
	case "success", "succeeded", "completed":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "task_status", fmt.Sprintf("unrecognized glm.async_video status %q", rawStatus), nil)
	}

	sources, err := nativeArtifactSources(resp)
	if err != nil || len(sources) == 0 || !validNativeVideoArtifactURL(sources[0].uri) {
		return "", nil, dialectWireDecodeError(d.ID(), "video_result", "glm.async_video succeeded without valid video URL", err)
	}
	art := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID()})
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: sources[0].uri},
	}, nil
}

func (d *GLMAsyncVideoDialect) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "glm.async_video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func resolveGLMDialectVideoEndpoints(dialectID string, target DialectTarget) (string, string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", "", dialectConfigError(dialectID, "endpoint", "glm.async_video endpoint is required", ErrInvalidDialectTarget)
	}
	submitRel := resolveGLMAPIPath(base, "videos/generations")
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitRel = strings.TrimSpace(target.Quirks.PathOverride)
	}
	submitURL := JoinURL(base, submitRel)
	prefix := visualEndpointPrefixPath(base)
	queryRel := resolveGLMAPIPath(base, "async-result") + "/{task_id}"
	return submitURL, prefix + queryRel, nil
}

func resolveGLMAPIPath(baseURL string, relative string) string {
	trimmed := strings.Trim(strings.TrimSpace(relative), "/")
	if trimmed == "" {
		return ""
	}
	normalized := strings.ToLower(strings.TrimSpace(baseURL))
	if strings.Contains(normalized, "/api/paas/v4") {
		return "/" + trimmed
	}
	return "/api/paas/v4/" + trimmed
}

func escapeSlashPathSegments(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.HasPrefix(trimmed, "/") || strings.HasSuffix(trimmed, "/") {
		return "", fmt.Errorf("empty or leading/trailing slash segment")
	}
	parts := strings.Split(trimmed, "/")
	escaped := make([]string, len(parts))
	for i, seg := range parts {
		if seg == "" || seg == "." || seg == ".." || strings.Contains(seg, "..") {
			return "", fmt.Errorf("disallowed path segment %q", seg)
		}
		escaped[i] = url.PathEscape(seg)
	}
	return strings.Join(escaped, "/"), nil
}
