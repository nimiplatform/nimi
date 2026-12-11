package nimillm

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

var (
	_ VideoDialect               = (*DashScopeVideoDialect)(nil)
	_ AsyncTaskCancelableDialect = (*DashScopeVideoDialect)(nil)
)

const dashScopeVideoDefaultSubmitPath = "/api/v1/services/aigc/video-generation/video-synthesis"

// DashScopeVideoDialect implements VideoDialect for the canonical D-02 wire
// dialect "dashscope.video" (DashScope async video synthesis with zero
// model_id allowlists).
type DashScopeVideoDialect struct{}

// NewDashScopeVideoDialect constructs a DashScopeVideoDialect.
func NewDashScopeVideoDialect() *DashScopeVideoDialect {
	return &DashScopeVideoDialect{}
}

func (d *DashScopeVideoDialect) ID() string         { return DialectDashScopeVideo }
func (d *DashScopeVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *DashScopeVideoDialect) Surface(_ *DialectQuirks) WireSurface {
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
				Role:                 mediacustody.RoleReference,
				MediaKinds:           []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindVideo, mediacustody.MediaKindAudio},
				MaxItems:             -1,
				MaxBytes:             100_000_000,
				MaxBytesByKind:       map[mediacustody.MediaKind]int64{mediacustody.MediaKindImage: 20_000_000, mediacustody.MediaKindAudio: 15_000_000, mediacustody.MediaKindVideo: 100_000_000},
				InputTransportByKind: map[mediacustody.MediaKind]MediaInputTransportMode{mediacustody.MediaKindVideo: InputTransportRelayRequired, mediacustody.MediaKindAudio: InputTransportRelayRequired},
				AcceptedMIMEs:        refMIMEs,
				AllowRemoteHTTPS:     true,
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

func (d *DashScopeVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 512<<20)
}

func (d *DashScopeVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeVideo, status, body, hdr)
}

func (d *DashScopeVideoDialect) SubmitVideo(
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
	params, err := buildDashScopeVideoParameters(d.ID(), req)
	if err != nil {
		return nil, err
	}

	firstFrames := orderedMediaByRole(media, mediacustody.RoleFirstFrame)
	lastFrames := orderedMediaByRole(media, mediacustody.RoleLastFrame)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(firstFrames) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or media input is required", nil)
	}

	input := map[string]any{}
	if prompt != "" {
		input["prompt"] = prompt
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		input["negative_prompt"] = neg
	}

	var mediaEntries []map[string]any
	appendMedia := func(kind string, item mediacustody.CapturedInput, fallbackMIME string) error {
		val, err := resolveDashScopeMediaURL(ctx, d.ID(), req.PreparedRelayURLs, media, item, fallbackMIME)
		if err != nil {
			return err
		}
		mediaEntries = append(mediaEntries, map[string]any{"type": kind, "url": val})
		return nil
	}
	for _, item := range firstFrames {
		if err := appendMedia("first_frame", item, "image/png"); err != nil {
			return nil, err
		}
	}
	for _, item := range lastFrames {
		if err := appendMedia("last_frame", item, "image/png"); err != nil {
			return nil, err
		}
	}
	for _, item := range refs {
		if item.MediaKind == mediacustody.MediaKindAudio && len(firstFrames) == 0 && len(lastFrames) == 0 {
			val, err := resolveDashScopeMediaURL(ctx, d.ID(), req.PreparedRelayURLs, media, item, "audio/wav")
			if err != nil {
				return nil, err
			}
			input["audio_url"] = val
			continue
		}
		kind, fallbackMIME := "reference_image", "image/png"
		switch item.MediaKind {
		case mediacustody.MediaKindVideo:
			kind, fallbackMIME = "reference_video", "video/mp4"
		case mediacustody.MediaKindAudio:
			kind, fallbackMIME = "driving_audio", "audio/wav"
		}
		if err := appendMedia(kind, item, fallbackMIME); err != nil {
			return nil, err
		}
	}
	if len(mediaEntries) > 0 {
		input["media"] = mediaEntries
	}

	payload := map[string]any{
		"model":      wireModelID(target),
		"input":      input,
		"parameters": params,
	}

	baseURL, queryTemplate, err := resolveDashScopeDialectBaseAndQuery(d.ID(), target)
	if err != nil {
		return nil, err
	}
	submitPath := dashScopeVideoDefaultSubmitPath
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	asyncTarget := visualWithExtraHeaders(target, map[string]string{"X-DashScope-Async": "enable"})

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, asyncTarget, http.MethodPost, JoinURL(baseURL, submitPath), "", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := extractDashScopeDialectTaskID(submitResp)
	if taskID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "task_id", "dashscope.video submit response missing task_id", nil))
	}
	return buildDialectAsyncReceipt(d, target, taskID, queryTemplate, "video/mp4", maxDialectVideoRespBytes, nil)
}

func (d *DashScopeVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	_, expectedTemplate, err := resolveDashScopeDialectBaseAndQuery(d.ID(), target)
	if err != nil {
		return err
	}
	if receipt.QueryPathTemplate != expectedTemplate && receipt.QueryPathTemplate != dashScopeTaskQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "dashscope.video receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *DashScopeVideoDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve dashscope.video query path", err)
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
		return "", nil, dialectWireDecodeError(d.ID(), "task_id", "dashscope.video poll task_id mismatch", nil)
	}

	rawStatus := FirstNonEmpty(
		ValueAsString(MapField(resp["output"], "task_status")),
		ValueAsString(resp["task_status"]),
		ValueAsString(resp["status"]),
	)
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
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
		return "", nil, dialectWireDecodeError(d.ID(), "task_status", fmt.Sprintf("unrecognized dashscope.video status %q", rawStatus), nil)
	}

	videoURL := strings.TrimSpace(FirstNonEmpty(
		ValueAsString(MapField(resp["output"], "video_url")),
		ValueAsString(MapField(resp["output"], "url")),
	))
	if videoURL == "" {
		if sources, srcErr := nativeArtifactSources(resp); srcErr == nil && len(sources) > 0 {
			videoURL = strings.TrimSpace(sources[0].uri)
		}
	}
	if !validNativeVideoArtifactURL(videoURL) {
		return "", nil, dialectWireDecodeError(d.ID(), "output.video_url", "dashscope.video succeeded without valid video_url", nil)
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

func (d *DashScopeVideoDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "dashscope.video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, obs, false, "")
}

func (d *DashScopeVideoDialect) CancelTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil {
		return ProviderTaskCleanupFailed, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "dashscope.video cancel receipt is required", ErrInvalidReceipt)
	}
	return cancelAlibabaTask(ctx, receipt.TaskID, mediaAdapterConfigFromDialectTarget(target))
}

// ValidateDashScopeVideoRequest validates explicit DashScope video parameters
// pre-send so unsupported options fail before any OSS upload or HTTP dispatch.
func (*DashScopeVideoDialect) ValidateVideoRequest(req *VideoRequest) error {
	_, err := buildDashScopeVideoParameters(DialectDashScopeVideo, req)
	return err
}

func buildDashScopeVideoParameters(dialectID string, req *VideoRequest) (map[string]any, error) {
	if req == nil {
		return nil, dialectInputError(dialectID, "request", "video request is required", nil)
	}
	if req.CameraFixed != nil {
		return nil, dialectSurfaceError(dialectID, "camera_fixed", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.video does not support camera_fixed")
	}
	params := map[string]any{}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		params["resolution"] = strings.ToUpper(res)
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		params["ratio"] = ratio
	}
	if req.DurationSec != nil {
		if *req.DurationSec == 0 || *req.DurationSec < -1 {
			return nil, dialectSurfaceError(dialectID, "duration_sec", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.video duration_sec must be positive or -1")
		}
		params["duration"] = *req.DurationSec
	}
	if req.FPS != nil {
		if *req.FPS <= 0 {
			return nil, dialectSurfaceError(dialectID, "fps", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.video fps must be positive")
		}
		params["fps"] = *req.FPS
	}
	if req.Seed != nil {
		params["seed"] = *req.Seed
	}
	if req.GenerateAudio != nil {
		params["audio"] = *req.GenerateAudio
	}
	if req.ReturnLastFrame {
		params["return_last_frame"] = true
	}
	if len(req.Options) > 0 {
		keys := make([]string, 0, len(req.Options))
		for k := range req.Options {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, rawKey := range keys {
			key := strings.TrimSpace(rawKey)
			val := strings.TrimSpace(req.Options[rawKey])
			if key == "" || val == "" {
				continue
			}
			switch key {
			case "watermark":
				if strings.EqualFold(val, "true") {
					params["watermark"] = true
				} else if strings.EqualFold(val, "false") {
					params["watermark"] = false
				} else {
					return nil, dialectInputError(dialectID, "watermark", "dashscope.video watermark option must be true or false", nil)
				}
			default:
				return nil, dialectSurfaceError(dialectID, key, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("dashscope.video does not support option %q", key))
			}
		}
	}
	return params, nil
}

func resolveDashScopeMediaURL(
	ctx context.Context,
	dialectID string,
	preparedRelayURLs map[int]string,
	media mediacustody.ResolvedMedia,
	item mediacustody.CapturedInput,
	fallbackMIME string,
) (string, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		u := strings.TrimSpace(item.RemoteURL)
		if u == "" {
			return "", dialectInputError(dialectID, "media", "remote media URL is empty", nil)
		}
		return u, nil
	}
	if item.SourceKind == mediacustody.SourceKindArtifact && (item.MediaKind == mediacustody.MediaKindVideo || item.MediaKind == mediacustody.MediaKindAudio) {
		signedURL := strings.TrimSpace(preparedRelayURLs[videoInputContentIndex(item)])
		if signedURL == "" {
			return "", grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, grpcerr.ReasonOptions{
				Message:    "Reference media has no verified relay lease",
				ActionHint: "check_realm_connection",
			})
		}
		return signedURL, nil
	}
	return encodeDialectMediaDataURI(ctx, dialectID, media, item, fallbackMIME)
}

func videoInputContentIndex(item mediacustody.CapturedInput) int {
	if item.Attributes != nil {
		if rawIdx, ok := item.Attributes["content_index"]; ok {
			if parsed, err := strconv.Atoi(strings.TrimSpace(rawIdx)); err == nil && parsed >= 0 {
				return parsed
			}
		}
	}
	return item.Ordinal
}
