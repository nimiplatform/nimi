package nimillm

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var _ VideoDialect = (*GeminiOmniVideoDialect)(nil)

const geminiOmniVideoQueryPathTemplate = "/files/{task_id}"

// GeminiOmniVideoDialect implements VideoDialect for the canonical D-02 wire
// dialect "gemini.omni_video". It dynamically derives the Gemini Files API
// download prefix from target.Endpoint via DeriveGeminiFilePrefix and strictly
// verifies artifact download URLs via ValidateGeminiArtifactDownloadURL without
// ever hardcoding a fixed upstream host or model_id allowlist.
type GeminiOmniVideoDialect struct{}

// NewGeminiOmniVideoDialect constructs a GeminiOmniVideoDialect.
func NewGeminiOmniVideoDialect() *GeminiOmniVideoDialect {
	return &GeminiOmniVideoDialect{}
}

func (d *GeminiOmniVideoDialect) ID() string         { return DialectGeminiOmniVideo }
func (d *GeminiOmniVideoDialect) Capability() string { return aicapabilities.VideoGenerate }

func (d *GeminiOmniVideoDialect) Surface(_ *DialectQuirks) WireSurface {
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
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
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
		SupportedOutputFormats: []string{"mp4"},
	}
}

func (d *GeminiOmniVideoDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiOmniVideoDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiOmniVideo, status, body, hdr)
}

func (d *GeminiOmniVideoDialect) SubmitVideo(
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

	filePrefix, err := DeriveGeminiFilePrefix(target)
	if err != nil {
		return nil, dialectConfigError(d.ID(), "endpoint", "failed deriving Gemini file prefix from target endpoint", err)
	}
	nativeBase := resolveGeminiNativeBaseURL(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	if nativeBase == "" {
		return nil, dialectConfigError(d.ID(), "endpoint", "gemini.omni_video endpoint is required", ErrInvalidDialectTarget)
	}

	firstFrames := orderedMediaByRole(media, mediacustody.RoleFirstFrame)
	lastFrames := orderedMediaByRole(media, mediacustody.RoleLastFrame)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(firstFrames) == 0 && len(refs) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "video prompt or image input is required", nil)
	}

	task := "text_to_video"
	if len(refs) > 0 || strings.Contains(strings.ToLower(req.Mode), "reference") {
		task = "reference_to_video"
	} else if len(firstFrames) > 0 || len(lastFrames) > 0 || strings.Contains(strings.ToLower(req.Mode), "i2v") {
		task = "image_to_video"
	}

	input := make([]map[string]any, 0, len(firstFrames)+len(lastFrames)+len(refs)+1)
	appendImage := func(roleTag string, item mediacustody.CapturedInput) error {
		raw, mimeType, readErr := readDialectMediaBytes(ctx, d.ID(), media, item)
		if readErr != nil {
			return readErr
		}
		part := map[string]any{
			"type":      "image",
			"mime_type": FirstNonEmpty(mimeType, "image/png"),
			"data":      base64.StdEncoding.EncodeToString(raw),
		}
		if roleTag != "" {
			part["role"] = roleTag
		}
		input = append(input, part)
		return nil
	}
	for _, item := range firstFrames {
		if err := appendImage("first_frame", item); err != nil {
			return nil, err
		}
	}
	for _, item := range lastFrames {
		if err := appendImage("last_frame", item); err != nil {
			return nil, err
		}
	}
	for _, item := range refs {
		if err := appendImage("reference", item); err != nil {
			return nil, err
		}
	}
	input = append(input, map[string]any{"type": "text", "text": prompt})

	output := map[string]any{
		"type":     "video",
		"delivery": "uri",
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		output["aspect_ratio"] = ratio
	}
	if res := strings.TrimSpace(req.Resolution); res != "" {
		output["resolution"] = res
	}
	if req.DurationSec != nil && *req.DurationSec > 0 {
		output["duration"] = strconv.Itoa(int(*req.DurationSec)) + "s"
	}

	payload := map[string]any{
		"model":           wireModelID(target),
		"input":           input,
		"response_format": output,
		"store":           true,
		"stream":          false,
		"background":      false,
		"generation_config": map[string]any{
			"video_config": map[string]any{
				"task": task,
			},
		},
	}

	submitPath := "/interactions"
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	submitURL := JoinURL(nativeBase, submitPath)

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "x-goog-api-key", payload, &resp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}

	interactionID, ok := resp["id"].(string)
	if !ok || !validGeminiInteractionID(interactionID) || resp["status"] != "completed" || resp["object"] != "interaction" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "response", "gemini.omni_video submit response failed interaction validation", nil))
	}
	steps, ok := resp["steps"].([]any)
	if !ok || len(steps) == 0 {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "steps", "gemini.omni_video submit response missing steps", nil))
	}

	var (
		fileID      string
		downloadURI string
	)
	for _, rawStep := range steps {
		step, ok := rawStep.(map[string]any)
		if !ok {
			return nil, dialectWireDecodeError(d.ID(), "steps", "gemini.omni_video step is not an object", nil)
		}
		if step["type"] == "user_input" || step["type"] == "thought" {
			continue
		}
		if step["type"] != "model_output" {
			return nil, dialectWireDecodeError(d.ID(), "steps", fmt.Sprintf("unexpected gemini.omni_video step type %v", step["type"]), nil)
		}
		content, ok := step["content"].([]any)
		if !ok || len(content) != 1 || fileID != "" {
			return nil, dialectWireDecodeError(d.ID(), "steps.content", "gemini.omni_video expected single video content part", nil)
		}
		part, ok := content[0].(map[string]any)
		if !ok || part["type"] != "video" || part["mime_type"] != "video/mp4" || part["data"] != nil {
			return nil, dialectWireDecodeError(d.ID(), "steps.content[0]", "gemini.omni_video content part must be URI-delivered video/mp4", nil)
		}
		uri, ok := part["uri"].(string)
		if !ok {
			return nil, dialectWireDecodeError(d.ID(), "steps.content[0].uri", "gemini.omni_video video part missing uri", nil)
		}
		verifiedID, verifyErr := ValidateGeminiArtifactDownloadURL(target, uri)
		if verifyErr != nil {
			return nil, dialectWireDecodeError(d.ID(), "steps.content[0].uri", "gemini.omni_video artifact URL failed derived endpoint prefix validation", verifyErr)
		}
		fileID = verifiedID
		downloadURI = uri
	}
	if fileID == "" {
		return nil, dialectWireDecodeError(d.ID(), "steps", "gemini.omni_video response contained no video artifact URI", nil)
	}

	extra := map[string]string{
		ReceiptExtraFilePrefix:    filePrefix,
		ReceiptExtraFileURL:       downloadURI,
		ReceiptExtraInteractionID: interactionID,
	}
	return buildDialectAsyncReceipt(d, target, fileID, geminiOmniVideoQueryPathTemplate, "video/mp4", maxDialectVideoRespBytes, extra)
}

func (d *GeminiOmniVideoDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	if receipt.QueryPathTemplate != geminiOmniVideoQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "gemini.omni_video receipt query path template must be /files/{task_id}", ErrReceiptPathInvalid)
	}
	filePrefix, err := DeriveGeminiFilePrefix(target)
	if err != nil {
		return receiptError(d.ID(), aidiagnostic.ConfigOrRouting, "failed deriving Gemini file prefix", err)
	}
	if receipt.Extra != nil {
		if rawPrefix := receipt.Extra[ReceiptExtraFilePrefix]; rawPrefix != "" && rawPrefix != filePrefix {
			return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "gemini.omni_video receipt file_prefix mismatch", ErrReceiptExternalURL)
		}
		if rawURL := receipt.Extra[ReceiptExtraFileURL]; rawURL != "" {
			fileID, verifyErr := ValidateGeminiArtifactDownloadURL(target, rawURL)
			if verifyErr != nil {
				return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "gemini.omni_video receipt file_url failed derived prefix check", verifyErr)
			}
			if fileID != receipt.TaskID {
				return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "gemini.omni_video receipt file_url file id mismatch", ErrReceiptExternalURL)
			}
		}
	}
	return nil
}

func (d *GeminiOmniVideoDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	filePrefix, err := DeriveGeminiFilePrefix(target)
	if err != nil {
		return "", nil, dialectConfigError(d.ID(), "endpoint", "failed deriving Gemini file prefix", err)
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve gemini.omni_video query path", err)
	}
	nativeBase := resolveGeminiNativeBaseURL(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	if nativeBase == "" {
		nativeBase = strings.TrimSuffix(filePrefix, "/files/")
	}
	pollURL := nativeBase + relPath

	var resp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "x-goog-api-key", nil, &resp); err != nil {
		return "", nil, err
	}
	if resp["name"] != "files/"+receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "name", "gemini.omni_video file name mismatch", nil)
	}

	rawState := strings.TrimSpace(ValueAsString(resp["state"]))
	switch rawState {
	case "PROCESSING":
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: rawState,
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	case "FAILED":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawState, ProviderTaskFailureMessage(resp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: rawState,
			Diagnostic:     &diag,
		}, nil
	case "ACTIVE":
		if resp["mimeType"] != "video/mp4" {
			return "", nil, dialectWireDecodeError(d.ID(), "mimeType", "gemini.omni_video active file mimeType is not video/mp4", nil)
		}
		downloadURL := filePrefix + receipt.TaskID + ":download?alt=media"
		verifiedID, verifyErr := ValidateGeminiArtifactDownloadURL(target, downloadURL)
		if verifyErr != nil || verifiedID != receipt.TaskID {
			return "", nil, dialectWireDecodeError(d.ID(), "download_url", "gemini.omni_video derived download URL failed validation", verifyErr)
		}
		art := BinaryArtifact("video/mp4", nil, map[string]any{"dialect": d.ID()})
		art.ArtifactId = receipt.TaskID + "-0"
		art.Bytes = nil
		art.Uri = ""
		return AsyncTaskStateSucceeded, &AsyncTaskObservation{
			State:          AsyncTaskStateSucceeded,
			ProviderStatus: rawState,
			Artifacts:      []*runtimev1.ScenarioArtifact{art},
			ArtifactURIs:   map[string]string{art.ArtifactId: downloadURL},
		}, nil
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "state", fmt.Sprintf("unrecognized gemini.omni_video state %q", rawState), nil)
	}
}

func (d *GeminiOmniVideoDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "gemini.omni_video observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	bodies := make(map[string]*MediaArtifactBody, len(obs.Artifacts))
	for _, art := range obs.Artifacts {
		if art == nil || strings.TrimSpace(art.GetArtifactId()) == "" {
			return nil, dialectWireDecodeError(d.ID(), "artifacts", "artifact id is missing", nil)
		}
		artID := art.GetArtifactId()
		rawURL := ""
		if obs.ArtifactURIs != nil {
			rawURL = strings.TrimSpace(obs.ArtifactURIs[artID])
		}
		if rawURL == "" {
			rawURL = strings.TrimSpace(art.GetUri())
		}
		fileID, verifyErr := ValidateGeminiArtifactDownloadURL(target, rawURL)
		if verifyErr != nil || fileID != receipt.TaskID {
			return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "gemini.omni_video download URL failed derived endpoint validation", ErrReceiptExternalURL)
		}
		rawBytes, _, err := downloadDialectBinaryURL(ctx, d, target, rawURL, "video/mp4,application/octet-stream", maxDialectVideoRespBytes, true, "x-goog-api-key")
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
		bodies[artID] = &MediaArtifactBody{Bytes: rawBytes}
	}
	return bodies, nil
}
