package nimillm

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var _ VideoDialect = (*OpenAIVideoCompatDialect)(nil)

const (
	openAIVideoCompatQueryTemplate      = "/v1/videos/{task_id}"
	openAIVideoGenerationsQueryTemplate = "/v1/video/generations/{task_id}"
)

// OpenAIVideoCompatDialect implements VideoDialect for the canonical D-02 wire
// dialect "openai.video_compat" (POST /v1/videos -> GET /v1/videos/{task_id} ->
// artifact URL or authenticated same-origin /v1/videos/{task_id}/content).
type OpenAIVideoCompatDialect struct{}

// NewOpenAIVideoCompatDialect constructs an OpenAIVideoCompatDialect.
func NewOpenAIVideoCompatDialect() *OpenAIVideoCompatDialect {
	return &OpenAIVideoCompatDialect{}
}

func (d *OpenAIVideoCompatDialect) ID() string         { return DialectOpenAIVideoCompat }
func (d *OpenAIVideoCompatDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *OpenAIVideoCompatDialect) Surface(_ *DialectQuirks) WireSurface {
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

func (d *OpenAIVideoCompatDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIVideoCompatDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIVideoCompat, status, body, hdr)
}

func (d *OpenAIVideoCompatDialect) SubmitVideo(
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
	if prompt == "" && len(firstFrames) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or media input is required", nil)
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
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		payload["resolution"] = res
	}
	if req.DurationSec != nil {
		payload["seconds"] = *req.DurationSec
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
		payload["first_frame_image"] = val
	}
	if len(lastFrames) > 0 {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, lastFrames[0], "image/png")
		if err != nil {
			return nil, err
		}
		payload["last_frame_image"] = val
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
	for k, v := range req.Options {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key != "" && val != "" {
			payload[key] = val
		}
	}

	submitURL, err := resolveOpenAIDialectURL(d.ID(), target, "/videos")
	if err != nil {
		return nil, err
	}
	queryTemplate := openAIVideoCompatQueryTemplate
	if parsed, parseErr := url.Parse(submitURL); parseErr == nil {
		trimmed := strings.TrimRight(parsed.Path, "/")
		if trimmed != "" {
			queryTemplate = trimmed + "/{task_id}"
		}
	}

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "", payload, &submitResp); err != nil {
		return nil, err
	}
	taskID := firstStringAtPayloadPaths(submitResp,
		payloadStringPath{"id"},
		payloadStringPath{"task_id"},
		payloadStringPath{"job_id"},
		payloadStringPath{"data", "id"},
		payloadStringPath{"data", "task_id"},
	)
	if taskID == "" {
		return nil, dialectWireDecodeError(d.ID(), "id", "openai.video_compat submit response missing id", nil)
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *OpenAIVideoCompatDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	expectedURL, err := resolveOpenAIDialectURL(d.ID(), target, "/videos")
	if err != nil {
		return err
	}
	expectedTemplate := openAIVideoCompatQueryTemplate
	if parsed, parseErr := url.Parse(expectedURL); parseErr == nil && strings.TrimRight(parsed.Path, "/") != "" {
		expectedTemplate = strings.TrimRight(parsed.Path, "/") + "/{task_id}"
	}
	if receipt.QueryPathTemplate != expectedTemplate &&
		receipt.QueryPathTemplate != openAIVideoCompatQueryTemplate &&
		receipt.QueryPathTemplate != openAIVideoGenerationsQueryTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "openai.video_compat receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *OpenAIVideoCompatDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve openai.video_compat query path", err)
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
		return "", nil, dialectWireDecodeError(d.ID(), "id", "openai.video_compat poll id mismatch", nil)
	}

	rawStatus := FirstNonEmpty(ValueAsString(resp["status"]), ValueAsString(resp["state"]))
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "queued", "pending", "submitted":
		return AsyncTaskStatePending, &AsyncTaskObservation{
			State:          AsyncTaskStatePending,
			ProviderStatus: rawStatus,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "in_progress", "running", "processing":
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
	case "failed", "error", "expired":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawStatus,
			Diagnostic:     &diag,
		}, nil
	case "completed", "succeeded", "done":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized openai.video_compat status %q", rawStatus), nil)
	}

	var (
		videoURL          string
		sameOriginContent bool
	)
	if sources, srcErr := nativeArtifactSources(resp); srcErr == nil && len(sources) > 0 && validNativeVideoArtifactURL(sources[0].uri) {
		videoURL = sources[0].uri
	} else {
		// Standard OpenAI /v1/videos/{id}/content binary endpoint.
		videoURL = strings.TrimRight(pollURL, "/") + "/content"
		sameOriginContent = true
	}

	art := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID()})
	art.ArtifactId = receipt.TaskID + "-0"
	art.Bytes = nil
	art.Uri = ""
	extra := map[string]string{}
	if sameOriginContent {
		extra["same_origin_content"] = "true"
	} else {
		extra = nil
	}
	usage, err := parseVisualTokenUsage(d.ID(), resp["usage"])
	if err != nil {
		return "", nil, err
	}
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      []*runtimev1.ScenarioArtifact{art},
		ArtifactURIs:   map[string]string{art.ArtifactId: videoURL},
		Usage:          usage,
		Extra:          extra,
	}, nil
}

func (d *OpenAIVideoCompatDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "openai.video_compat observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	attachAuth := obs.Extra != nil && obs.Extra["same_origin_content"] == "true"
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, attachAuth, "")
}
