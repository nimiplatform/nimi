package nimillm

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ VideoDialect               = (*VolcengineArkVideoDialect)(nil)
	_ AsyncTaskCancelableDialect = (*VolcengineArkVideoDialect)(nil)
)

const (
	volcengineArkSubmitPath    = "/contents/generations/tasks"
	volcengineArkQueryTemplate = "/contents/generations/tasks/{task_id}"
)

// VolcengineArkVideoDialect implements VideoDialect for the canonical D-02
// wire dialect "volcengine.ark_video" (ByteDance Ark Seedance content tasks,
// zero model_id allowlists).
type VolcengineArkVideoDialect struct{}

// NewVolcengineArkVideoDialect constructs a VolcengineArkVideoDialect.
func NewVolcengineArkVideoDialect() *VolcengineArkVideoDialect {
	return &VolcengineArkVideoDialect{}
}

func (d *VolcengineArkVideoDialect) ID() string         { return DialectVolcengineArkVideo }
func (d *VolcengineArkVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *VolcengineArkVideoDialect) Surface(_ *DialectQuirks) WireSurface {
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
			"prompt":            true,
			"mode":              true,
			"aspect_ratio":      true,
			"resolution":        true,
			"duration_sec":      true,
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

func (d *VolcengineArkVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *VolcengineArkVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectVolcengineArkVideo, status, body, hdr)
}

func (d *VolcengineArkVideoDialect) SubmitVideo(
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

	content := make([]map[string]any, 0, 4)
	if prompt := strings.TrimSpace(req.Prompt); prompt != "" {
		content = append(content, map[string]any{
			"type": "text",
			"text": prompt,
		})
	}
	for _, item := range orderedMediaByRole(media, mediacustody.RoleFirstFrame) {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
		if err != nil {
			return nil, err
		}
		content = append(content, map[string]any{
			"type":      "image_url",
			"role":      "first_frame",
			"image_url": map[string]any{"url": val},
		})
	}
	for _, item := range orderedMediaByRole(media, mediacustody.RoleLastFrame) {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
		if err != nil {
			return nil, err
		}
		content = append(content, map[string]any{
			"type":      "image_url",
			"role":      "last_frame",
			"image_url": map[string]any{"url": val},
		})
	}
	for _, item := range orderedMediaByRole(media, mediacustody.RoleReference) {
		switch item.MediaKind {
		case mediacustody.MediaKindAudio:
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "audio/wav")
			if err != nil {
				return nil, err
			}
			content = append(content, map[string]any{
				"type":      "audio_url",
				"role":      "reference_audio",
				"audio_url": map[string]any{"url": val},
			})
		case mediacustody.MediaKindVideo:
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "video/mp4")
			if err != nil {
				return nil, err
			}
			content = append(content, map[string]any{
				"type":      "video_url",
				"role":      "reference_video",
				"video_url": map[string]any{"url": val},
			})
		default:
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			content = append(content, map[string]any{
				"type":      "image_url",
				"role":      "reference_image",
				"image_url": map[string]any{"url": val},
			})
		}
	}
	if len(content) == 0 {
		return nil, dialectInputError(d.ID(), "content", "volcengine.ark_video requires prompt or media inputs", nil)
	}

	body := map[string]any{
		"model":   wireModelID(target),
		"content": content,
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		body["resolution"] = res
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		body["ratio"] = ratio
	}
	if req.DurationSec != nil {
		body["duration"] = *req.DurationSec
	}
	if req.Seed != nil {
		body["seed"] = *req.Seed
	}
	if req.GenerateAudio != nil {
		body["generate_audio"] = *req.GenerateAudio
	}
	if req.ReturnLastFrame {
		body["return_last_frame"] = true
	}
	if req.CameraFixed != nil {
		body["camera_fixed"] = *req.CameraFixed
	}
	if wm := strings.TrimSpace(req.Options["watermark"]); wm != "" {
		body["watermark"] = strings.EqualFold(wm, "true")
	}
	if draft := strings.TrimSpace(req.Options["draft"]); draft != "" {
		body["draft"] = strings.EqualFold(draft, "true")
	}
	if tier := strings.TrimSpace(req.Options["service_tier"]); tier != "" {
		body["service_tier"] = tier
	}
	if exp := strings.TrimSpace(req.Options["execution_expires_after"]); exp != "" {
		if parsed, err := strconv.Atoi(exp); err == nil && parsed > 0 {
			body["execution_expires_after"] = parsed
		}
	}

	submitURL, err := resolveDialectEndpointURL(d.ID(), target, volcengineArkSubmitPath)
	if err != nil {
		return nil, err
	}
	queryTemplate := volcengineArkQueryTemplateForTarget(target)

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "", body, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := firstStringAtPayloadPaths(submitResp,
		payloadStringPath{"id"},
		payloadStringPath{"task_id"},
		payloadStringPath{"taskId"},
		payloadStringPath{"data", "task_id"},
		payloadStringPath{"data", "id"},
	)
	if taskID == "" {
		return nil, dialectWireDecodeError(d.ID(), "id", "volcengine.ark_video submit response missing task id", nil)
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *VolcengineArkVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	expectedTemplate := volcengineArkQueryTemplateForTarget(target)
	if receipt.QueryPathTemplate != expectedTemplate && receipt.QueryPathTemplate != volcengineArkQueryTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "volcengine.ark_video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *VolcengineArkVideoDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve volcengine.ark_video query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &resp); err != nil {
		return "", nil, err
	}
	if returnedID := ValueAsString(resp["id"]); returnedID != "" && returnedID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "id", "volcengine.ark_video poll id mismatch", nil)
	}

	rawStatus := strings.TrimSpace(ValueAsString(resp["status"]))
	switch strings.ToLower(rawStatus) {
	case "queued", "pending":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "running", "processing":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "cancelled", "canceled":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{
			State:          AsyncTaskStateCanceled,
			ProviderStatus: rawStatus,
		}, nil
	case "expired", "failed":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawStatus,
			Diagnostic:     &diag,
		}, nil
	case "succeeded":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized volcengine.ark_video status %q", rawStatus), nil)
	}

	if resp["error"] != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "error", "volcengine.ark_video succeeded response contains non-null error", nil)
	}
	content, ok := resp["content"].(map[string]any)
	if !ok {
		return "", nil, dialectWireDecodeError(d.ID(), "content", "volcengine.ark_video succeeded response missing content object", nil)
	}
	videoURL := strings.TrimSpace(ValueAsString(content["video_url"]))
	if !validNativeVideoArtifactURL(videoURL) {
		return "", nil, dialectWireDecodeError(d.ID(), "content.video_url", "volcengine.ark_video video_url is missing or invalid", nil)
	}

	mainArt := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID(), "index": 0})
	mainArt.ArtifactId = receipt.TaskID + "-0"
	mainArt.Bytes = nil
	mainArt.Uri = ""
	artifacts := []*runtimev1.ScenarioArtifact{mainArt}
	uris := map[string]string{mainArt.ArtifactId: videoURL}

	if rawLastFrame, exists := content["last_frame_url"]; exists && rawLastFrame != nil {
		frameURL, ok := rawLastFrame.(string)
		if !ok || !validNativeVideoArtifactURL(frameURL) {
			return "", nil, dialectWireDecodeError(d.ID(), "content.last_frame_url", "volcengine.ark_video last_frame_url is invalid", nil)
		}
		lastArt := BinaryArtifact("image/jpeg", nil, map[string]any{"dialect": d.ID(), "index": 1, "role": "last_frame"})
		lastArt.ArtifactId = receipt.TaskID + "-1"
		lastArt.Bytes = nil
		lastArt.Uri = ""
		artifacts = append(artifacts, lastArt)
		uris[lastArt.ArtifactId] = frameURL
	}

	var usage *runtimev1.UsageStats
	if rawUsage := resp["usage"]; rawUsage != nil {
		encoded, err := json.Marshal(rawUsage)
		if err != nil {
			return "", nil, dialectWireDecodeError(d.ID(), "usage", "marshal volcengine usage", err)
		}
		var u struct {
			Completion *int64 `json:"completion_tokens"`
			Total      *int64 `json:"total_tokens"`
		}
		if err := json.Unmarshal(encoded, &u); err != nil || (u.Completion != nil && *u.Completion < 0) || (u.Total != nil && *u.Total < 0) {
			return "", nil, dialectWireDecodeError(d.ID(), "usage", "invalid volcengine usage shape", err)
		}
		if u.Completion != nil && u.Total != nil {
			if *u.Completion != *u.Total {
				return "", nil, dialectWireDecodeError(d.ID(), "usage", "volcengine usage completion_tokens != total_tokens", nil)
			}
			usage = &runtimev1.UsageStats{OutputTokens: *u.Completion}
		}
	}

	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      artifacts,
		ArtifactURIs:   uris,
		Usage:          usage,
	}, nil
}

func (d *VolcengineArkVideoDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "volcengine.ark_video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func (d *VolcengineArkVideoDialect) CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil {
		return ProviderTaskCleanupFailed, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "volcengine.ark_video cancel receipt is required", ErrInvalidReceipt)
	}
	if err := deleteBytedanceARKTask(ctx, receipt.TaskID, mediaAdapterConfigFromDialectTarget(target)); err != nil {
		return ProviderTaskCleanupFailed, err
	}
	return ProviderTaskCleanupUnconfirmed, nil
}

func resolveBytedanceARKVideoSubmitPath() string {
	return firstProviderEndpointPath([]string{volcengineArkSubmitPath})
}

func resolveBytedanceARKVideoQueryPathTemplate() string {
	return resolveTaskQueryPathTemplate([]string{volcengineArkQueryTemplate})
}

func volcengineArkQueryTemplateForTarget(target DialectTarget) string {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	prefix := visualEndpointPrefixPath(base)
	if prefix == "" {
		return volcengineArkQueryTemplate
	}
	return prefix + volcengineArkQueryTemplate
}
