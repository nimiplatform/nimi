package nimillm

import (
	"context"
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

const viduQueryPath = "/ent/v2/tasks/{task_id}/creations"

func (p *CloudProvider) probeViduConnector(ctx context.Context, endpoint, rawKey string) error {
	key, err := requireProviderAPIKey(rawKey)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, p.probeTimeout())
	defer cancel()
	target := DialectTarget{Provider: "vidu", Endpoint: endpoint, AuthKind: AuthKindToken, APIKey: key, AllowLoopback: p.allowLoopbackEndpoint}
	var balance struct {
		Remains []struct{} `json:"remains"`
	}
	_, _, err = doDialectJSONRequest(ctx, viduTaskDialect{id: "vidu.connector"}, target, http.MethodGet, JoinURL(endpoint, "/ent/v2/credits"), "", nil, &balance)
	if err != nil {
		return err
	}
	if balance.Remains == nil {
		return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return nil
}

type viduTaskDialect struct {
	id, capability, mime string
	maxBytes             int64
}

type viduImageDialect struct{ viduTaskDialect }
type viduVideoDialect struct{ viduTaskDialect }

func (d viduTaskDialect) ID() string         { return d.id }
func (d viduTaskDialect) Capability() string { return d.capability }
func (d viduTaskDialect) NormalizeError(status int, body []byte, headers http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(d.id, status, body, headers)
}

func (d viduTaskDialect) Surface(_ *DialectQuirks) WireSurface {
	roles := map[mediacustody.Role]MediaRoleSurface{}
	remote := map[mediacustody.Role]bool{}
	fields := map[string]bool{"prompt": true, "seed": true, "aspect_ratio": true}
	imageRole := func(role mediacustody.Role, limit int) {
		remote[role] = true
		roles[role] = MediaRoleSurface{Role: role, MediaKinds: []mediacustody.MediaKind{mediacustody.MediaKindImage}, MaxItems: limit, MaxBytes: 50 << 20, AcceptedMIMEs: []string{"image/png", "image/jpeg", "image/webp"}, AllowRemoteHTTPS: true}
	}
	if d.capability == "image.generate" {
		imageRole(mediacustody.RoleSource, 1)
		imageRole(mediacustody.RoleReference, 7)
		fields["size"] = true
	} else {
		imageRole(mediacustody.RoleFirstFrame, 1)
		imageRole(mediacustody.RoleLastFrame, 1)
		imageRole(mediacustody.RoleReference, 18)
		reference := roles[mediacustody.RoleReference]
		reference.MediaKinds = append(reference.MediaKinds, mediacustody.MediaKindAudio)
		reference.AcceptedMIMEs = append(reference.AcceptedMIMEs, "audio/mpeg")
		roles[mediacustody.RoleReference] = reference
		fields["duration_sec"], fields["resolution"], fields["generate_audio"] = true, true, true
	}
	return WireSurface{SupportedInputRoles: roles, AllowRemoteHTTPS: remote, SupportedFields: fields, MaxOutputs: 1}
}

func (d viduTaskDialect) CustodyBudget(q *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(q), 15<<20)
}

type viduGenerationRequest struct {
	Model       string   `json:"model"`
	Prompt      string   `json:"prompt"`
	Images      []string `json:"images,omitempty"`
	Sounds      []string `json:"sounds,omitempty"`
	AspectRatio string   `json:"aspect_ratio,omitempty"`
	Resolution  string   `json:"resolution,omitempty"`
	Seed        *int64   `json:"seed,omitempty"`
	Duration    *int32   `json:"duration,omitempty"`
	Audio       *bool    `json:"audio,omitempty"`
}

func (d *viduImageDialect) SubmitImage(ctx context.Context, target DialectTarget, req *ImageRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	if req == nil || strings.TrimSpace(req.Prompt) == "" {
		return nil, dialectInputError(d.id, "prompt", "image prompt is required", nil)
	}
	if req.N > 1 || req.NegativePrompt != "" || req.Quality != "" || req.Style != "" || req.OutputFormat != "" || req.Strength != nil || req.GuidanceScale != nil || req.Steps != nil || len(req.RenderOptions) > 0 {
		return nil, visualSurfaceError(d.id, "options", "unsupported image generation option")
	}
	if err := validateResolvedMediaAgainstSurface(d.id, d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	items := append(orderedMediaByRole(media, mediacustody.RoleSource), orderedMediaByRole(media, mediacustody.RoleReference)...)
	if len(items) > 7 {
		return nil, visualSurfaceError(d.id, "images", "at most seven images per task")
	}
	body := viduGenerationRequest{Model: wireModelID(target), Prompt: req.Prompt, AspectRatio: req.AspectRatio, Resolution: req.Size, Seed: req.Seed}
	for _, item := range items {
		value, err := encodeDialectMediaDataURI(ctx, d.id, media, item, "image/png")
		if err != nil {
			return nil, err
		}
		body.Images = append(body.Images, value)
	}
	return d.submit(ctx, target, "/ent/v2/reference2image", body)
}

func (d *viduVideoDialect) SubmitVideo(ctx context.Context, target DialectTarget, req *VideoRequest, media mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	if req == nil || strings.TrimSpace(req.Prompt) == "" {
		return nil, dialectInputError(d.id, "prompt", "video prompt is required", nil)
	}
	if req.NegativePrompt != "" || req.FPS != nil || req.CameraFixed != nil || req.ReturnLastFrame || len(req.Options) > 0 {
		return nil, visualSurfaceError(d.id, "options", "unsupported video generation option")
	}
	if err := validateResolvedMediaAgainstSurface(d.id, d.Surface(target.Quirks), media); err != nil {
		return nil, err
	}
	first, last, refs := orderedMediaByRole(media, mediacustody.RoleFirstFrame), orderedMediaByRole(media, mediacustody.RoleLastFrame), orderedMediaByRole(media, mediacustody.RoleReference)
	var path string
	var items []mediacustody.CapturedInput
	switch {
	case req.Mode == "t2v" && len(first)+len(last)+len(refs) == 0:
		path = "/ent/v2/text2video"
	case req.Mode == "i2v_first_frame" && len(first) == 1 && len(last)+len(refs) == 0:
		path = "/ent/v2/img2video"
		items = first
	case req.Mode == "i2v_first_last" && len(first) == 1 && len(last) == 1 && len(refs) == 0:
		if wireModelID(target) == "viduq4-preview" && req.Resolution == "540p" {
			return nil, visualSurfaceError(d.id, "resolution", "first and last frame generation requires a higher resolution")
		}
		if wireModelID(target) == "viduq4-preview" && req.DurationSec != nil && *req.DurationSec == 3 {
			return nil, visualSurfaceError(d.id, "duration_sec", "three-second first and last frame generation is unavailable")
		}
		path = "/ent/v2/start-end2video"
		items = append(first, last...)
	case req.Mode == "i2v_reference" && len(first)+len(last) == 0 && len(refs) > 0:
		path = "/ent/v2/reference2video"
		items = refs
	default:
		return nil, visualSurfaceError(d.id, "mode", "media roles do not match the requested video mode")
	}
	if len(first) > 0 && req.AspectRatio != "" {
		return nil, visualSurfaceError(d.id, "aspect_ratio", "frame-conditioned output follows the first image")
	}
	body := viduGenerationRequest{Model: wireModelID(target), Prompt: req.Prompt, AspectRatio: req.AspectRatio, Resolution: req.Resolution, Duration: req.DurationSec, Seed: req.Seed, Audio: req.GenerateAudio}
	for _, item := range items {
		value, err := encodeDialectMediaDataURI(ctx, d.id, media, item, item.MIMEType)
		if err != nil {
			return nil, err
		}
		switch item.MediaKind {
		case mediacustody.MediaKindImage:
			body.Images = append(body.Images, value)
		case mediacustody.MediaKindAudio:
			body.Sounds = append(body.Sounds, value)
		default:
			return nil, visualSurfaceError(d.id, "media_kind", "reference must be an image or MP3 audio")
		}
	}
	if req.Mode == "i2v_reference" && (len(body.Images) < 1 || len(body.Images) > 15 || len(body.Sounds) > 3) {
		return nil, visualSurfaceError(d.id, "references", "expected one to fifteen images and up to three audio references")
	}
	return d.submit(ctx, target, path, body)
}

func (d viduTaskDialect) submit(ctx context.Context, target DialectTarget, path string, body any) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.id, target); err != nil {
		return nil, err
	}
	if target.AuthKind != AuthKindRawKey {
		target.AuthKind = AuthKindToken
	}
	var out struct {
		TaskID string `json:"task_id"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(target.Endpoint, path), "", body, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	if out.TaskID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.id, "task_id", "missing task id", nil))
	}
	return buildDialectAsyncReceipt(d, target, out.TaskID, viduQueryPath, d.mime, d.maxBytes, nil)
}

func (d viduTaskDialect) ValidateReceipt(target DialectTarget, r *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, r); err != nil {
		return err
	}
	if r.QueryPathTemplate != viduQueryPath {
		return receiptError(d.id, aidiagnostic.CustodyOrInput, "invalid Vidu task query path", ErrReceiptPathInvalid)
	}
	return nil
}

func (d viduTaskDialect) ObserveTask(ctx context.Context, target DialectTarget, r *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, r); err != nil {
		return "", nil, err
	}
	path, err := r.ResolveQueryPath()
	if err != nil {
		return "", nil, err
	}
	target.AuthKind = AuthKindToken
	var out struct {
		State     string   `json:"state"`
		ErrorCode string   `json:"err_code"`
		Credits   *float64 `json:"credits"`
		Creations []struct {
			URL string `json:"url"`
		} `json:"creations"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, r.EndpointOrigin+path, "", nil, &out); err != nil {
		return "", nil, err
	}
	obs := &AsyncTaskObservation{ProviderStatus: out.State}
	switch out.State {
	case "created", "queueing":
		obs.State = AsyncTaskStatePending
	case "processing":
		obs.State = AsyncTaskStateRunning
	case "failed":
		obs.State = AsyncTaskStateFailed
		diag := visualAsyncFailureDiagnostic(d.id, out.ErrorCode, "Vidu task failed")
		obs.Diagnostic = &diag
	case "success":
		if len(out.Creations) != 1 || !validNativeVideoArtifactURL(out.Creations[0].URL) {
			return "", nil, dialectWireDecodeError(d.id, "creations", "expected one output URL", nil)
		}
		meta := map[string]any{"dialect": d.id, "provider_task_id": r.TaskID}
		if out.Credits != nil {
			meta["credits"] = *out.Credits
		}
		artifact := BinaryArtifact(d.mime, nil, meta)
		artifact.ArtifactId = r.TaskID + "-0"
		obs.State = AsyncTaskStateSucceeded
		obs.Artifacts = []*runtimev1.ScenarioArtifact{artifact}
		obs.ArtifactURIs = map[string]string{artifact.ArtifactId: out.Creations[0].URL}
	default:
		return "", nil, dialectWireDecodeError(d.id, "state", "unknown Vidu task state", nil)
	}
	obs.NextPollAfter = defaultAsyncPollInterval
	return obs.State, obs, nil
}

func (d viduTaskDialect) OpenArtifacts(ctx context.Context, target DialectTarget, r *AsyncTaskReceipt, o *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, r); err != nil {
		return nil, err
	}
	if o == nil || o.State != AsyncTaskStateSucceeded || len(o.Artifacts) != 1 {
		return nil, receiptError(d.id, aidiagnostic.CustodyOrInput, "expected a completed Vidu task", ErrAsyncObservationInvalid)
	}
	if d.capability == "image.generate" {
		return openVisualAsyncImageArtifacts(ctx, d, target, o, "")
	}
	if strings.HasPrefix(d.mime, "audio/") {
		a := o.Artifacts[0]
		raw, _, err := downloadDialectBinaryURL(ctx, d, target, o.ArtifactURIs[a.GetArtifactId()], "audio/*", d.maxBytes, false, "")
		if err != nil {
			return nil, err
		}
		mime, rate, channels, duration, err := validateDialectMusicAudio(ctx, d.id, raw, "")
		if err != nil {
			return nil, err
		}
		a.MimeType, a.SampleRateHz, a.Channels, a.DurationMs, a.SizeBytes = mime, rate, channels, duration, int64(len(raw))
		return map[string]*MediaArtifactBody{a.GetArtifactId(): {Bytes: raw}}, nil
	}
	return openVisualAsyncVideoArtifacts(ctx, d, target, o, false, "")
}

func (d viduTaskDialect) CancelTask(ctx context.Context, target DialectTarget, r *AsyncTaskReceipt) (ProviderTaskCleanupOutcome, error) {
	if err := d.ValidateReceipt(target, r); err != nil {
		return ProviderTaskCleanupFailed, err
	}
	path, err := r.ResolveQueryPath()
	if err != nil {
		return ProviderTaskCleanupFailed, err
	}
	target.AuthKind = AuthKindToken
	var out struct {
		Code int `json:"code"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, r.EndpointOrigin+strings.TrimSuffix(path, "/creations")+"/cancel", "", map[string]string{"id": r.TaskID}, &out); err != nil {
		return ProviderTaskCleanupFailed, err
	}
	if out.Code != 0 {
		return ProviderTaskCleanupNotCancelable, nil
	}
	return ProviderTaskCleanupCanceled, nil
}
