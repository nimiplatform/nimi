package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

const worldLabsManifestMIME = "application/vnd.nimi.world+json"

var (
	_ WorldDialect               = (*WorldLabsWorldsDialect)(nil)
	_ WorldDialect               = (*SpAItialWorldsDialect)(nil)
	_ AsyncTaskCancelableDialect = (*SpAItialWorldsDialect)(nil)
)

const (
	worldLabsQueryPathTemplate = "/marble/v1/operations/{task_id}"
	spaitialQueryPathTemplate  = "/v1/worlds/requests/{task_id}/status"
)

// ===========================================================================
// 1. WorldLabsWorldsDialect ("worldlabs.worlds")
// ===========================================================================

// WorldLabsWorldsDialect implements WorldDialect for the canonical D-02 wire
// dialect "worldlabs.worlds" (World Labs Marble async world generation).
// Output world bundles are verified through verifiedSpaitialSPZStream (for SPZ
// splats) and packaged through streamWorldArchive without any model_id allowlists.
type WorldLabsWorldsDialect struct{}

// NewWorldLabsWorldsDialect constructs a WorldLabsWorldsDialect.
func NewWorldLabsWorldsDialect() *WorldLabsWorldsDialect {
	return &WorldLabsWorldsDialect{}
}

func (d *WorldLabsWorldsDialect) ID() string         { return DialectWorldLabsWorlds }
func (d *WorldLabsWorldsDialect) Capability() string { return aicapabilities.WorldGenerate }

func (d *WorldLabsWorldsDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	refMIMEs := []string{"image/png", "image/jpeg", "image/webp", "video/mp4"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         worldLabsImageMaxBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindVideo},
				MaxItems:         -1,
				MaxBytes:         worldLabsImageMaxBytes,
				AcceptedMIMEs:    refMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":        true,
			"display_name":  true,
			"seed":          true,
			"tags":          true,
			"output_format": true,
			"options":       true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"spz", "world_bundle"},
	}
}

func (d *WorldLabsWorldsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *WorldLabsWorldsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectWorldLabsWorlds, status, body, hdr)
}

func (d *WorldLabsWorldsDialect) SubmitWorld(
	ctx context.Context,
	target DialectTarget,
	req *WorldRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "world request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	prompt := strings.TrimSpace(req.Prompt)
	if utf8.RuneCountInString(prompt) > 2000 {
		return nil, visualSurfaceError(d.ID(), "prompt", "worldlabs.worlds prompt exceeds 2000 rune limit")
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)

	worldPrompt := map[string]any{}
	switch {
	case len(sources) > 0:
		mediaAssetID, err := d.uploadPreparedImage(ctx, target, media, sources[0])
		if err != nil {
			return nil, err
		}
		worldPrompt["type"] = "image"
		worldPrompt["image_prompt"] = map[string]any{
			"source":         "media_asset",
			"media_asset_id": mediaAssetID,
		}
		worldPrompt["is_pano"] = strings.EqualFold(strings.TrimSpace(req.Options["projection"]), "equirectangular_360") ||
			strings.EqualFold(strings.TrimSpace(req.Options["is_pano"]), "true")
		if prompt != "" {
			worldPrompt["text_prompt"] = prompt
		}
	case len(refs) > 0:
		if len(refs) == 1 && refs[0].MediaKind == mediacustody.MediaKindVideo {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[0], "video/mp4")
			if err != nil {
				return nil, err
			}
			worldPrompt["type"] = "video"
			worldPrompt["video_prompt"] = map[string]any{"source": "uri", "uri": val}
		} else {
			images := make([]map[string]any, 0, len(refs))
			for idx, item := range refs {
				val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
				if err != nil {
					return nil, err
				}
				images = append(images, map[string]any{
					"azimuth": idx * 90,
					"content": map[string]any{"source": "uri", "uri": val},
				})
			}
			worldPrompt["type"] = "multi-image"
			worldPrompt["multi_image_prompt"] = images
		}
		if prompt != "" {
			worldPrompt["text_prompt"] = prompt
		}
	default:
		if prompt == "" {
			return nil, dialectInputError(d.ID(), "prompt", "worldlabs.worlds requires prompt or image input", nil)
		}
		worldPrompt["type"] = "text"
		worldPrompt["text_prompt"] = prompt
	}

	payload := map[string]any{
		"model":        wireModelID(target),
		"world_prompt": worldPrompt,
		"permission":   map[string]any{"public": false},
	}
	if name := strings.TrimSpace(req.DisplayName); name != "" {
		payload["display_name"] = name
	}
	if len(req.Tags) > 0 {
		payload["tags"] = append([]string(nil), req.Tags...)
	}
	if req.Seed != nil && *req.Seed > 0 {
		payload["seed"] = *req.Seed
	}

	submitURL, err := resolveDialectEndpointURL(d.ID(), target, "/marble/v1/worlds:generate")
	if err != nil {
		return nil, err
	}
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	queryTemplate := prefix + worldLabsQueryPathTemplate

	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, submitURL, "WLT-Api-Key", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	operationID := strings.TrimSpace(ValueAsString(submitResp["operation_id"]))
	if operationID == "" {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "operation_id", "worldlabs.worlds submit response missing operation_id", nil))
	}
	return buildDialectAsyncReceipt(d, target, operationID, queryTemplate, WorldBundleMIME, maxStreamedMediaArtifactBytes, nil)
}

func (d *WorldLabsWorldsDialect) uploadPreparedImage(
	ctx context.Context,
	target DialectTarget,
	media mediacustody.ResolvedMedia,
	item mediacustody.CapturedInput,
) (string, error) {
	rawBytes, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, item)
	if err != nil {
		return "", err
	}
	mimeType = FirstNonEmpty(mimeType, "image/png")
	ext := strings.TrimPrefix(mimeType, "image/")
	if ext == "jpeg" {
		ext = "jpg"
	}

	prepURL, err := resolveDialectEndpointURL(d.ID(), target, "/marble/v1/media-assets:prepare_upload")
	if err != nil {
		return "", err
	}
	var prepResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, prepURL, "WLT-Api-Key", map[string]any{
		"file_name": "world-input." + ext,
		"extension": ext,
		"kind":      "image",
	}, &prepResp); err != nil {
		return "", err
	}
	asset, _ := prepResp["media_asset"].(map[string]any)
	info, _ := prepResp["upload_info"].(map[string]any)
	assetID, ok := asset["media_asset_id"].(string)
	if !ok || strings.TrimSpace(assetID) != assetID || assetID == "" || len(assetID) > 512 || asset["kind"] != "image" {
		return "", dialectWireDecodeError(d.ID(), "media_asset", "worldlabs.worlds prepare_upload returned invalid media_asset", nil)
	}
	uploadURL, ok := info["upload_url"].(string)
	if !ok || strings.TrimSpace(uploadURL) != uploadURL || uploadURL == "" || info["upload_method"] != http.MethodPut {
		return "", dialectWireDecodeError(d.ID(), "upload_info", "worldlabs.worlds prepare_upload returned invalid upload_info", nil)
	}
	reqHeaders, ok := info["required_headers"].(map[string]any)
	if !ok {
		return "", dialectWireDecodeError(d.ID(), "upload_info.required_headers", "worldlabs.worlds prepare_upload missing required_headers", nil)
	}

	reqCtx := dialectRequestContext(ctx, target)
	client, putReq, err := newSecuredHTTPRequest(reqCtx, http.MethodPut, uploadURL, bytes.NewReader(rawBytes))
	if err != nil {
		return "", dialectTransportError(reqCtx, d.ID(), err)
	}
	// Signed upload target must NEVER receive WLT-Api-Key or follow redirects.
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	putReq.Header.Set("Content-Type", mimeType)
	seen := map[string]bool{}
	for name, rawVal := range reqHeaders {
		key := strings.ToLower(name)
		val, valid := rawVal.(string)
		if !valid || seen[key] || !utf8.ValidString(val) || strings.ContainsAny(name+val, "\r\n") || strings.TrimSpace(name) != name ||
			!(key == "content-type" || strings.HasPrefix(key, "x-goog-") || strings.HasPrefix(key, "x-amz-")) {
			return "", dialectWireDecodeError(d.ID(), "upload_info.required_headers", "worldlabs.worlds prepare_upload returned disallowed upload header", nil)
		}
		seen[key] = true
		if key == "content-type" {
			mt, _, parseErr := mime.ParseMediaType(val)
			if parseErr != nil || mt != mimeType {
				return "", dialectWireDecodeError(d.ID(), "upload_info.required_headers", "worldlabs.worlds upload content-type mismatch", nil)
			}
		}
		putReq.Header.Set(name, val)
	}
	putResp, err := client.Do(putReq)
	if err != nil {
		return "", dialectTransportError(reqCtx, d.ID(), err)
	}
	defer func() { _ = putResp.Body.Close() }()
	if putResp.StatusCode < 200 || putResp.StatusCode >= 300 {
		errBody, _ := readLimitedResponseBody(putResp.Body, maxDialectErrorBodyBytes)
		return "", d.NormalizeError(putResp.StatusCode, errBody, putResp.Header)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(putResp.Body, 32<<10))
	return assetID, nil
}

func (d *WorldLabsWorldsDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	prefix := visualEndpointPrefixPath(stripDialectBaseSuffixes(target.Endpoint, target.Quirks))
	if receipt.QueryPathTemplate != worldLabsQueryPathTemplate && receipt.QueryPathTemplate != prefix+worldLabsQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "worldlabs.worlds receipt query path template is invalid", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *WorldLabsWorldsDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve worldlabs.worlds query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}

	var opResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "WLT-Api-Key", nil, &opResp); err != nil {
		return "", nil, err
	}
	if !ValueAsBool(opResp["done"]) {
		return AsyncTaskStateRunning, &AsyncTaskObservation{
			State:          AsyncTaskStateRunning,
			ProviderStatus: "running",
			NextPollAfter:  defaultAsyncPollInterval,
		}, nil
	}
	if errObj, ok := opResp["error"].(map[string]any); ok && len(errObj) > 0 {
		msg := FirstNonEmpty(ValueAsString(errObj["message"]), ValueAsString(errObj["detail"]), "worldlabs operation failed")
		diag := visualAsyncFailureDiagnostic(d.ID(), "error", msg)
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: "failed",
			Diagnostic:     &diag,
		}, nil
	}

	worldID, err := worldLabsOperationWorldID(opResp)
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "world_id", "worldlabs.worlds completed operation missing valid world_id", err)
	}
	worldURL, err := resolveDialectEndpointURL(d.ID(), target, "/marble/v1/worlds/"+url.PathEscape(worldID))
	if err != nil {
		return "", nil, err
	}
	var getResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, worldURL, "WLT-Api-Key", nil, &getResp); err != nil {
		return "", nil, err
	}
	world, _, err := normalizeWorldLabsGetResponse(getResp, worldID)
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "world", "worldlabs.worlds get world response invalid", err)
	}

	// Verify calibration & SPZ availability before declaring succeeded.
	if _, _, err := parseWorldLabsBundlePlan(d.ID(), world); err != nil {
		return "", nil, err
	}
	manifestRaw, meta, err := buildWorldLabsManifest(world, receipt.TaskID)
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "manifest", "worldlabs.worlds manifest build failed", err)
	}
	worldPayloadBytes, err := json.Marshal(world)
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "world_payload", "marshal worldlabs world payload", err)
	}

	meta["dialect"] = d.ID()
	manifestArt := BinaryArtifact(worldLabsManifestMIME, nil, meta)
	manifestArt.ArtifactId = receipt.TaskID + "-manifest"
	manifestArt.SizeBytes = int64(len(manifestRaw))
	manifestArt.Bytes = nil
	manifestArt.Uri = ""

	bundleArt := BinaryArtifact(WorldBundleMIME, nil, map[string]any{
		"dialect":  d.ID(),
		"world_id": worldID,
	})
	bundleArt.ArtifactId = receipt.TaskID + "-bundle"
	bundleArt.Bytes = nil
	bundleArt.Uri = ""

	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: "done",
		Artifacts:      []*runtimev1.ScenarioArtifact{manifestArt, bundleArt},
		Extra: map[string]string{
			"world_payload": string(worldPayloadBytes),
			"manifest_json": string(manifestRaw),
		},
	}, nil
}

func (d *WorldLabsWorldsDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) != 2 || obs.Extra == nil {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "worldlabs.worlds observation must be succeeded with manifest and bundle artifacts", ErrAsyncObservationInvalid)
	}
	var world map[string]any
	if err := json.Unmarshal([]byte(obs.Extra["world_payload"]), &world); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "world_payload", "decode worldlabs world payload", err)
	}
	metadata, fileSpecs, err := parseWorldLabsBundlePlan(d.ID(), world)
	if err != nil {
		return nil, err
	}

	assets := make([]worldArchiveAsset, 0, len(fileSpecs))
	for _, spec := range fileSpecs {
		fileSpec := spec
		assets = append(assets, worldArchiveAsset{
			Name: fileSpec.name,
			Open: func(inner context.Context) (io.ReadCloser, error) {
				reqCtx := dialectRequestContext(inner, target)
				stream, _, _, dlErr := openBinaryArtifactStream(reqCtx, fileSpec.uri)
				if dlErr != nil {
					return nil, dialectTransportError(reqCtx, d.ID(), dlErr)
				}
				if strings.HasSuffix(fileSpec.name, ".spz") {
					return verifiedSpaitialSPZStream(stream), nil
				}
				return stream, nil
			},
		})
	}

	archiveStream, err := streamWorldArchive(ctx, metadata, assets)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "archive", "stream worldlabs portable world archive", err)
	}

	manifestRaw := []byte(obs.Extra["manifest_json"])
	if len(manifestRaw) == 0 {
		var mfErr error
		manifestRaw, _, mfErr = buildWorldLabsManifest(world, receipt.TaskID)
		if mfErr != nil {
			_ = archiveStream.Close()
			return nil, dialectWireDecodeError(d.ID(), "manifest", "rebuild worldlabs manifest", mfErr)
		}
	}
	return map[string]*MediaArtifactBody{
		obs.Artifacts[0].GetArtifactId(): {Bytes: manifestRaw},
		obs.Artifacts[1].GetArtifactId(): {Stream: archiveStream},
	}, nil
}

type worldLabsAssetSpec struct {
	name string
	uri  string
}

func parseWorldLabsBundlePlan(dialectID string, world map[string]any) (portableWorldArchiveMetadata, []worldLabsAssetSpec, error) {
	assetsObj := MapField(world, "assets")
	splats := MapField(assetsObj, "splats")
	semantics := MapField(splats, "semantics_metadata")
	scale, scaleOK := MapField(semantics, "metric_scale_factor").(float64)
	ground, groundOK := MapField(semantics, "ground_plane_offset").(float64)
	if !scaleOK || !groundOK || scale <= 0 || math.IsNaN(scale) || math.IsInf(scale, 0) || math.IsNaN(ground) || math.IsInf(ground, 0) {
		return portableWorldArchiveMetadata{}, nil, dialectWireDecodeError(dialectID, "semantics_metadata", "worldlabs scale metadata is unavailable or invalid", nil)
	}
	worldID := strings.TrimSpace(ValueAsString(world["world_id"]))
	spzURLs := normalizeStringMap(MapField(splats, "spz_urls"))
	splatResolution := "500k"
	splatURL := strings.TrimSpace(spzURLs["500k"])
	if splatURL == "" {
		for k, v := range spzURLs {
			if strings.TrimSpace(v) != "" {
				splatResolution = k
				splatURL = strings.TrimSpace(v)
				break
			}
		}
	}
	if worldID == "" || !validNativeVideoArtifactURL(splatURL) {
		return portableWorldArchiveMetadata{}, nil, dialectWireDecodeError(dialectID, "spz_urls", "worldlabs world identity or SPZ asset URL is missing or invalid", nil)
	}

	meta := portableWorldArchiveMetadata{
		WorldID:               worldID,
		DisplayName:           ValueAsString(world["display_name"]),
		Caption:               ValueAsString(MapField(assetsObj, "caption")),
		SplatCoordinateSystem: "opencv",
		CalibrationState:      "calibrated",
		MetricScaleFactor:     &scale,
		GroundPlaneOffset:     &ground,
		SplatResolution:       splatResolution,
		SplatPath:             "world.spz",
	}
	files := []worldLabsAssetSpec{{name: "world.spz", uri: splatURL}}

	if colliderURL := strings.TrimSpace(ValueAsString(MapField(MapField(assetsObj, "mesh"), "collider_mesh_url"))); colliderURL != "" {
		if !validNativeVideoArtifactURL(colliderURL) {
			return portableWorldArchiveMetadata{}, nil, dialectWireDecodeError(dialectID, "collider_mesh_url", "worldlabs collider URL is invalid", nil)
		}
		meta.ColliderPath = "collider.glb"
		files = append(files, worldLabsAssetSpec{name: "collider.glb", uri: colliderURL})
	}
	if panoURL := strings.TrimSpace(ValueAsString(MapField(MapField(assetsObj, "imagery"), "pano_url"))); panoURL != "" {
		if !validNativeVideoArtifactURL(panoURL) {
			return portableWorldArchiveMetadata{}, nil, dialectWireDecodeError(dialectID, "pano_url", "worldlabs panorama URL is invalid", nil)
		}
		meta.PanoramaPath = "panorama.image"
		files = append(files, worldLabsAssetSpec{name: "panorama.image", uri: panoURL})
	}
	if thumbURL := strings.TrimSpace(ValueAsString(MapField(assetsObj, "thumbnail_url"))); thumbURL != "" {
		if !validNativeVideoArtifactURL(thumbURL) {
			return portableWorldArchiveMetadata{}, nil, dialectWireDecodeError(dialectID, "thumbnail_url", "worldlabs thumbnail URL is invalid", nil)
		}
		meta.ThumbnailPath = "thumbnail.image"
		files = append(files, worldLabsAssetSpec{name: "thumbnail.image", uri: thumbURL})
	}
	return meta, files, nil
}

// ===========================================================================
// 2. SpAItialWorldsDialect ("spaitial.worlds")
// ===========================================================================

// SpAItialWorldsDialect implements WorldDialect for the canonical D-02 wire
// dialect "spaitial.worlds". It forwards arbitrary Day-0 model IDs verbatim
// without model allowlists while preserving strict control/asset credential
// domain isolation: Bearer auth is sent only to the control origin with
// CheckRedirect=ErrUseLastResponse; 302 Location signed asset URLs are
// downloaded uncredentialed via downloadDialectBinaryURL(..., attachAuth=false),
// validated via verifiedSpaitialSPZStream, and packaged via streamWorldArchive.
type SpAItialWorldsDialect struct{}

// NewSpAItialWorldsDialect constructs a SpAItialWorldsDialect.
func NewSpAItialWorldsDialect() *SpAItialWorldsDialect {
	return &SpAItialWorldsDialect{}
}

func (d *SpAItialWorldsDialect) ID() string         { return DialectSpAItialWorlds }
func (d *SpAItialWorldsDialect) Capability() string { return aicapabilities.WorldGenerate }

func (d *SpAItialWorldsDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":        true,
			"display_name":  true,
			"output_format": true,
			"options":       true,
		},
		SupportedOutputFormats: []string{"spz", "world_bundle"},
	}
}

func (d *SpAItialWorldsDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *SpAItialWorldsDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	if status == http.StatusPaymentRequired {
		return visualProviderError(
			DialectSpAItialWorlds,
			codes.ResourceExhausted,
			runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED,
			"402",
			"provider account has insufficient credits",
			"replenish_provider_balance_or_adjust_quota",
		)
	}
	return NormalizeDialectHTTPError(DialectSpAItialWorlds, status, body, hdr)
}

func spaitialNoRedirectTarget(target DialectTarget, extraHeaders map[string]string) DialectTarget {
	t := visualWithExtraHeaders(target, extraHeaders)
	q := t.Quirks.Clone()
	if q == nil {
		q = &DialectQuirks{}
	}
	if q.Flags == nil {
		q.Flags = map[string]bool{}
	}
	q.Flags[QuirkFlagNoRedirects] = true
	t.Quirks = q
	return t
}

func (d *SpAItialWorldsDialect) SubmitWorld(
	ctx context.Context,
	target DialectTarget,
	req *WorldRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "world request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if req.Seed != nil {
		return nil, visualSurfaceError(d.ID(), "seed", "spaitial.worlds does not support seed")
	}
	if len(req.Tags) > 0 {
		return nil, visualSurfaceError(d.ID(), "tags", "spaitial.worlds does not support tags")
	}

	origin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
	if err != nil {
		return nil, dialectConfigError(d.ID(), "endpoint", "invalid spaitial.worlds control endpoint", err)
	}
	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" && len(sources) == 0 {
		return nil, dialectInputError(d.ID(), "prompt", "spaitial.worlds requires prompt or source image", nil)
	}

	var input map[string]any
	if len(sources) > 0 {
		fileID, uploadErr := d.uploadControlImage(ctx, target, origin, media, sources[0])
		if uploadErr != nil {
			return nil, uploadErr
		}
		isPano := strings.EqualFold(strings.TrimSpace(req.Options["projection"]), "equirectangular_360") ||
			strings.EqualFold(strings.TrimSpace(req.Options["is_pano"]), "true")
		input = map[string]any{
			"type":    "file_id",
			"file_id": fileID,
			"is_pano": isPano,
		}
	} else {
		input = map[string]any{
			"type":   "text",
			"prompt": prompt,
		}
	}

	payload := map[string]any{
		"input":         input,
		"model":         wireModelID(target),
		"output_format": "spz",
		"visibility": map[string]any{
			"is_public": false,
			"is_listed": false,
		},
	}
	if name := strings.TrimSpace(req.DisplayName); name != "" {
		payload["title"] = name
	}

	var extraHeaders map[string]string
	if idemKey := strings.TrimSpace(req.Options["idempotency_key"]); idemKey != "" {
		extraHeaders = map[string]string{"Idempotency-Key": idemKey}
	}
	controlTarget := spaitialNoRedirectTarget(target, extraHeaders)

	submitPath := "/v1/worlds"
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		submitPath = strings.TrimSpace(target.Quirks.PathOverride)
	}
	var submitResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, controlTarget, http.MethodPost, origin+submitPath, "", payload, &submitResp); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	requestID, ok := submitResp["request_id"].(string)
	if !ok || !validSpaitialID(requestID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "request_id", "spaitial.worlds submit response missing valid request_id", nil))
	}
	return buildDialectAsyncReceipt(d, target, requestID, spaitialQueryPathTemplate, WorldBundleMIME, maxStreamedMediaArtifactBytes, nil)
}

func (d *SpAItialWorldsDialect) uploadControlImage(
	ctx context.Context,
	target DialectTarget,
	origin string,
	media mediacustody.ResolvedMedia,
	item mediacustody.CapturedInput,
) (string, error) {
	rawBytes, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, item)
	if err != nil {
		return "", err
	}
	mimeType = FirstNonEmpty(mimeType, "image/png")

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	hdr := textproto.MIMEHeader{}
	hdr.Set("Content-Disposition", `form-data; name="file"; filename="world-input.`+strings.TrimPrefix(mimeType, "image/")+`"`)
	hdr.Set("Content-Type", mimeType)
	part, err := writer.CreatePart(hdr)
	if err != nil {
		return "", dialectInputError(d.ID(), "source", "create spaitial multipart image part", err)
	}
	if _, err := part.Write(rawBytes); err != nil {
		return "", dialectInputError(d.ID(), "source", "write spaitial multipart image part", err)
	}
	if err := writer.Close(); err != nil {
		return "", dialectInputError(d.ID(), "source", "finalize spaitial multipart body", err)
	}

	controlTarget := spaitialNoRedirectTarget(target, nil)
	resp, err := doDialectHTTPRequest(ctx, d, controlTarget, http.MethodPost, origin+"/v1/files", writer.FormDataContentType(), "application/json", "", bytes.NewReader(buf.Bytes()))
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return "", dialectWireDecodeError(d.ID(), "response", "read spaitial upload response", err)
	}
	var result map[string]any
	if err := json.Unmarshal(rawResp, &result); err != nil {
		return "", dialectWireDecodeError(d.ID(), "response", "spaitial upload response is not valid JSON", err)
	}
	fileID, ok := result["file_id"].(string)
	if !ok || !validSpaitialID(fileID) {
		return "", dialectWireDecodeError(d.ID(), "file_id", "spaitial upload response missing valid file_id", nil)
	}
	return fileID, nil
}

func (d *SpAItialWorldsDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	if receipt.QueryPathTemplate != spaitialQueryPathTemplate {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "spaitial.worlds receipt query path template must be /v1/worlds/requests/{task_id}/status", ErrReceiptPathInvalid)
	}
	if !validSpaitialID(receipt.TaskID) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "spaitial.worlds receipt task_id is invalid", ErrReceiptTaskIDInvalid)
	}
	return nil
}

func (d *SpAItialWorldsDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve spaitial.worlds query path", err)
	}
	statusURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}
	controlTarget := spaitialNoRedirectTarget(target, nil)

	var stateResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, controlTarget, http.MethodGet, statusURL, "", nil, &stateResp); err != nil {
		return "", nil, err
	}
	if id, present := stateResp["request_id"]; present && id != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "request_id", "spaitial.worlds status request_id mismatch", nil)
	}
	rawStatus := strings.TrimSpace(ValueAsString(stateResp["status"]))
	switch rawStatus {
	case "PENDING":
		return AsyncTaskStatePending, &AsyncTaskObservation{State: AsyncTaskStatePending, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
	case "PROCESSING":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: rawStatus, NextPollAfter: defaultAsyncPollInterval}, nil
	case "FAILED":
		diag := visualAsyncFailureDiagnostic(d.ID(), rawStatus, ProviderTaskFailureMessage(stateResp))
		return AsyncTaskStateFailed, &AsyncTaskObservation{State: AsyncTaskStateFailed, ProviderStatus: rawStatus, Diagnostic: &diag}, nil
	case "CANCELLED":
		return AsyncTaskStateCanceled, &AsyncTaskObservation{State: AsyncTaskStateCanceled, ProviderStatus: rawStatus}, nil
	case "COMPLETED":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unrecognized spaitial.worlds status %q", rawStatus), nil)
	}

	resultURL, err := resolveDialectOriginURL(d.ID(), target, "/v1/worlds/requests/"+url.PathEscape(receipt.TaskID))
	if err != nil {
		return "", nil, err
	}
	var resultResp map[string]any
	if _, _, err := doDialectJSONRequest(ctx, d, controlTarget, http.MethodGet, resultURL, "", nil, &resultResp); err != nil {
		return "", nil, err
	}
	world, ok := resultResp["world"].(map[string]any)
	if !ok || resultResp["request_id"] != receipt.TaskID || resultResp["status"] != "COMPLETED" || world["splat_format"] != "spz" {
		return "", nil, dialectWireDecodeError(d.ID(), "world", "spaitial.worlds completed result identity or format invalid", nil)
	}
	worldID, ok := world["id"].(string)
	if !ok || !validSpaitialID(worldID) {
		return "", nil, dialectWireDecodeError(d.ID(), "world.id", "spaitial.worlds world identity missing or invalid", nil)
	}
	title, titleOK := world["title"].(string)
	caption, captionOK := world["description"].(string)
	if (world["title"] != nil && !titleOK) || (world["description"] != nil && !captionOK) {
		return "", nil, dialectWireDecodeError(d.ID(), "world", "spaitial.worlds display metadata invalid", nil)
	}
	if pano, present := world["panorama_url"]; present && pano != nil {
		if _, ok := pano.(string); !ok {
			return "", nil, dialectWireDecodeError(d.ID(), "world.panorama_url", "spaitial.worlds panorama_url must be string", nil)
		}
	}

	manifestRaw, err := json.Marshal(map[string]any{
		"world_id":     worldID,
		"display_name": title,
		"caption":      caption,
	})
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "manifest", "marshal spaitial manifest", err)
	}
	resultPayloadBytes, err := json.Marshal(resultResp)
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "world_payload", "marshal spaitial world payload", err)
	}

	manifestArt := BinaryArtifact(worldLabsManifestMIME, nil, map[string]any{
		"dialect":  d.ID(),
		"world_id": worldID,
	})
	manifestArt.ArtifactId = receipt.TaskID + "-manifest"
	manifestArt.SizeBytes = int64(len(manifestRaw))
	manifestArt.Bytes = nil
	manifestArt.Uri = ""

	bundleArt := BinaryArtifact(WorldBundleMIME, nil, map[string]any{
		"dialect":           d.ID(),
		"world_id":          worldID,
		"calibration_state": "uncalibrated",
	})
	bundleArt.ArtifactId = receipt.TaskID + "-bundle"
	bundleArt.Bytes = nil
	bundleArt.Uri = ""

	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: rawStatus,
		Artifacts:      []*runtimev1.ScenarioArtifact{manifestArt, bundleArt},
		Extra: map[string]string{
			"world_payload": string(resultPayloadBytes),
			"manifest_json": string(manifestRaw),
		},
	}, nil
}

func (d *SpAItialWorldsDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) != 2 || obs.Extra == nil {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "spaitial.worlds observation must be succeeded with manifest and bundle artifacts", ErrAsyncObservationInvalid)
	}
	var resultResp map[string]any
	if err := json.Unmarshal([]byte(obs.Extra["world_payload"]), &resultResp); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "world_payload", "decode spaitial world payload", err)
	}
	world, ok := resultResp["world"].(map[string]any)
	if !ok || resultResp["request_id"] != receipt.TaskID || resultResp["status"] != "COMPLETED" || world["splat_format"] != "spz" {
		return nil, dialectWireDecodeError(d.ID(), "world", "spaitial.worlds result invalid", nil)
	}
	worldID, ok := world["id"].(string)
	if !ok || !validSpaitialID(worldID) {
		return nil, dialectWireDecodeError(d.ID(), "world.id", "spaitial.worlds world_id invalid", nil)
	}
	title, _ := world["title"].(string)
	caption, _ := world["description"].(string)

	metadata := portableWorldArchiveMetadata{
		WorldID:               worldID,
		DisplayName:           title,
		Caption:               caption,
		SplatCoordinateSystem: "opencv",
		CalibrationState:      "uncalibrated",
		SplatPath:             "world.spz",
	}
	assets := []worldArchiveAsset{
		{
			Name: "world.spz",
			Open: func(inner context.Context) (io.ReadCloser, error) {
				stream, err := d.openIsolatedSignedAssetStream(inner, target, receipt.TaskID, "splat")
				if err != nil {
					return nil, err
				}
				return verifiedSpaitialSPZStream(stream), nil
			},
		},
	}
	if rawPano, present := world["panorama_url"]; present && rawPano != nil {
		if panoStr, ok := rawPano.(string); ok && strings.TrimSpace(panoStr) != "" {
			metadata.PanoramaPath = "panorama.image"
			assets = append(assets, worldArchiveAsset{
				Name: "panorama.image",
				Open: func(inner context.Context) (io.ReadCloser, error) {
					return d.openIsolatedSignedAssetStream(inner, target, receipt.TaskID, "panorama")
				},
			})
		}
	}

	archiveStream, err := streamWorldArchive(ctx, metadata, assets)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "archive", "stream spaitial portable world archive", err)
	}
	manifestRaw := []byte(obs.Extra["manifest_json"])
	if len(manifestRaw) == 0 {
		manifestRaw, _ = json.Marshal(map[string]any{
			"world_id":     worldID,
			"display_name": title,
			"caption":      caption,
		})
	}
	return map[string]*MediaArtifactBody{
		obs.Artifacts[0].GetArtifactId(): {Bytes: manifestRaw},
		obs.Artifacts[1].GetArtifactId(): {Stream: archiveStream},
	}, nil
}

func (d *SpAItialWorldsDialect) CancelTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (ProviderTaskCleanupOutcome, error) {
	if receipt == nil || !validSpaitialID(receipt.TaskID) {
		return ProviderTaskCleanupFailed, spaitialOutputError("cancel identity invalid")
	}
	allowLoopback := target.AllowLoopback || allowLoopbackProviderEndpointFromContext(ctx)
	origin, err := CanonicalEndpointOrigin(target.Endpoint, allowLoopback)
	if err != nil {
		return ProviderTaskCleanupFailed, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN)
	}
	if _, err := requireProviderAPIKey(target.APIKey); err != nil {
		return ProviderTaskCleanupFailed, err
	}
	controlTarget := spaitialNoRedirectTarget(target, nil)
	controlTarget.AllowLoopback = allowLoopback
	ack := map[string]any{}
	if _, _, err := doDialectJSONRequest(ctx, d, controlTarget, http.MethodPost, origin+"/v1/worlds/requests/"+url.PathEscape(receipt.TaskID)+"/cancel", "", nil, &ack); err != nil {
		return ProviderTaskCleanupFailed, err
	}
	state := map[string]any{}
	if _, _, err := doDialectJSONRequest(ctx, d, controlTarget, http.MethodGet, origin+"/v1/worlds/requests/"+url.PathEscape(receipt.TaskID)+"/status", "", nil, &state); err != nil {
		return ProviderTaskCleanupUnconfirmed, err
	}
	if state["request_id"] == receipt.TaskID && state["status"] == "CANCELLED" {
		return ProviderTaskCleanupCanceled, nil
	}
	return ProviderTaskCleanupUnconfirmed, nil
}

// openIsolatedSignedAssetStream preserves strict control/asset credential
// domain isolation while streaming the signed asset body directly (avoiding
// whole-asset in-memory buffering): Bearer auth is sent ONLY to the control
// origin with CheckRedirect=ErrUseLastResponse; the 302 Location signed asset
// URL is then streamed uncredentialed via openBinaryArtifactStream.
func (d *SpAItialWorldsDialect) openIsolatedSignedAssetStream(
	ctx context.Context,
	target DialectTarget,
	taskID string,
	kind string,
) (io.ReadCloser, error) {
	if !validSpaitialID(taskID) || (kind != "splat" && kind != "panorama") {
		return nil, dialectWireDecodeError(d.ID(), "asset", "spaitial artifact identity invalid", nil)
	}
	origin, err := CanonicalEndpointOrigin(target.Endpoint, target.AllowLoopback)
	if err != nil {
		return nil, dialectConfigError(d.ID(), "endpoint", "invalid spaitial control origin", err)
	}
	reqCtx := dialectRequestContext(ctx, target)
	controlURL := origin + "/v1/worlds/requests/" + url.PathEscape(taskID) + "/" + kind

	client, req, err := newSecuredHTTPRequest(reqCtx, http.MethodGet, controlURL, nil)
	if err != nil {
		return nil, dialectTransportError(reqCtx, d.ID(), err)
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	applyDialectHeadersAndAuth(req, target, "")

	resp, err := client.Do(req)
	if err != nil {
		return nil, dialectTransportError(reqCtx, d.ID(), err)
	}
	errBody, _ := readLimitedResponseBody(resp.Body, maxDialectErrorBodyBytes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusFound {
		if resp.StatusCode >= 400 {
			return nil, d.NormalizeError(resp.StatusCode, errBody, resp.Header)
		}
		return nil, dialectWireDecodeError(d.ID(), "location", "spaitial control proxy did not return 302 signed redirect", nil)
	}

	rawLoc := strings.TrimSpace(resp.Header.Get("Location"))
	dest, err := url.Parse(rawLoc)
	allowLoopback := target.AllowLoopback || allowLoopbackProviderEndpointFromContext(reqCtx)
	validScheme := dest != nil && (dest.Scheme == "https" || (allowLoopback && dest.Scheme == "http" && isLoopbackHostName(dest.Hostname())))
	if err != nil || dest == nil || !validScheme || dest.Host == "" || dest.User != nil || dest.Fragment != "" {
		return nil, dialectWireDecodeError(d.ID(), "location", "spaitial signed asset redirect location is invalid", err)
	}

	stream, _, _, err := openBinaryArtifactStream(reqCtx, dest.String())
	if err != nil {
		return nil, dialectTransportError(reqCtx, d.ID(), err)
	}
	return stream, nil
}

// ---------------------------------------------------------------------------
// WorldLabs & SpAItial protocol helpers
// ---------------------------------------------------------------------------

func worldLabsOperationWorldID(operation map[string]any) (string, error) {
	invalid := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	worldID := ""
	if value := MapField(operation["metadata"], "world_id"); value != nil {
		id, ok := value.(string)
		if !ok || id == "" || strings.TrimSpace(id) != id {
			return "", invalid
		}
		worldID = id
	}
	response, _ := operation["response"].(map[string]any)
	_, hasID := response["id"]
	_, hasWorldID := response["world_id"]
	if hasID && hasWorldID {
		return "", invalid
	}
	field := "world_id"
	if hasID {
		field = "id"
	}
	if value, present := response[field]; present {
		id, ok := value.(string)
		if !ok || id == "" || strings.TrimSpace(id) != id || (worldID != "" && worldID != id) {
			return "", invalid
		}
		worldID = id
	}
	if worldID == "" {
		return "", invalid
	}
	return worldID, nil
}

func normalizeWorldLabsGetResponse(response map[string]any, expectedWorldID string) (map[string]any, string, error) {
	invalid := grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	world := response
	field, envelope := "world_id", "bare-world-id"
	if value, wrapped := response["world"]; wrapped {
		var ok bool
		world, ok = value.(map[string]any)
		if !ok || response["world_id"] != nil || response["id"] != nil || world["world_id"] != nil {
			return nil, "", invalid
		}
		field, envelope = "id", "wrapped-world-id"
	} else if response["id"] != nil {
		return nil, "", invalid
	}
	id, ok := world[field].(string)
	if !ok || id != expectedWorldID || id == "" || strings.TrimSpace(id) != id {
		return nil, "", invalid
	}
	normalized := make(map[string]any, len(world))
	for key, value := range world {
		if key != "id" {
			normalized[key] = value
		}
	}
	normalized["world_id"] = id
	return normalized, envelope, nil
}

func buildWorldLabsManifest(world map[string]any, _ string) ([]byte, map[string]any, error) {
	if len(world) == 0 {
		return nil, nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	assets := MapField(world, "assets")
	splats := MapField(assets, "splats")
	imagery := MapField(assets, "imagery")
	mesh := MapField(assets, "mesh")
	manifest := map[string]any{
		"world_id":           strings.TrimSpace(ValueAsString(world["world_id"])),
		"display_name":       strings.TrimSpace(ValueAsString(world["display_name"])),
		"world_marble_url":   strings.TrimSpace(ValueAsString(world["world_marble_url"])),
		"caption":            strings.TrimSpace(ValueAsString(MapField(assets, "caption"))),
		"thumbnail_url":      strings.TrimSpace(ValueAsString(MapField(assets, "thumbnail_url"))),
		"pano_url":           strings.TrimSpace(ValueAsString(MapField(imagery, "pano_url"))),
		"collider_mesh_url":  strings.TrimSpace(ValueAsString(MapField(mesh, "collider_mesh_url"))),
		"spz_urls":           normalizeStringMap(MapField(splats, "spz_urls")),
		"semantics_metadata": normalizeWorldSemanticsMetadata(MapField(splats, "semantics_metadata")),
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		return nil, nil, MapProviderRequestError(err)
	}
	meta := map[string]any{
		"dialect":           DialectWorldLabsWorlds,
		"world_id":          manifest["world_id"],
		"world_marble_url":  manifest["world_marble_url"],
		"thumbnail_url":     manifest["thumbnail_url"],
		"pano_url":          manifest["pano_url"],
		"collider_mesh_url": manifest["collider_mesh_url"],
		"spz_urls":          manifest["spz_urls"],
	}
	return raw, meta, nil
}

func normalizeStringMap(input any) map[string]string {
	values, ok := input.(map[string]any)
	if !ok || len(values) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(values))
	for key, value := range values {
		trimmed := strings.TrimSpace(ValueAsString(value))
		if trimmed == "" {
			continue
		}
		out[key] = trimmed
	}
	return out
}

func normalizeWorldSemanticsMetadata(input any) map[string]any {
	values, ok := input.(map[string]any)
	if !ok || len(values) == 0 {
		return nil
	}
	out := map[string]any{}
	if ground := ValueAsFloat64(values["ground_plane_offset"]); ground != 0 {
		out["ground_plane_offset"] = ground
	}
	if scale := ValueAsFloat64(values["metric_scale_factor"]); scale != 0 {
		out["metric_scale_factor"] = scale
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func validSpaitialID(id string) bool {
	if id == "" || len(id) > 200 {
		return false
	}
	for _, ch := range id {
		if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '_' || ch == '-') {
			return false
		}
	}
	return true
}

func spaitialControlOrigin(ctx context.Context, raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || u.RawPath != "" {
		return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN)
	}
	if u.Scheme != "https" || u.Host != "api.spaitial.ai" {
		if !allowLoopbackProviderEndpointFromContext(ctx) || (u.Scheme != "http" && u.Scheme != "https") || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1") {
			return "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN)
		}
	}
	return u.Scheme + "://" + u.Host, nil
}

func spaitialRequest(ctx context.Context, cfg MediaAdapterConfig, method, path string, body io.Reader, contentType, key string, target *map[string]any) error {
	origin, err := spaitialControlOrigin(ctx, cfg.BaseURL)
	if err != nil {
		return err
	}
	apiKey, err := requireProviderAPIKey(cfg.APIKey)
	if err != nil {
		return err
	}
	client, req, err := newSecuredHTTPRequest(ctx, method, origin+path, body)
	if err != nil {
		return err
	}
	client.Timeout = 30 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	req, obs := observeProviderHTTP(DialectSpAItialWorlds, 0, req)
	resp, err := client.Do(req)
	obs.finish(resp, err)
	if err != nil {
		return markNativeCreateResponseUnavailable(ctx, MapProviderRequestError(err))
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var payload map[string]any
		_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload)
		if resp.StatusCode == http.StatusPaymentRequired {
			return grpcerr.WithReasonCodeOptions(codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, grpcerr.ReasonOptions{
				Message: "provider account has insufficient credits", ActionHint: "replenish_provider_balance_or_adjust_quota",
				Metadata: providerHTTPStatusMetadata(resp.StatusCode),
			})
		}
		return MapProviderHTTPError(resp.StatusCode, payload)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(target); err != nil {
		return markNativeCreateResponseUnavailable(ctx, providerResponseDecodeError(err))
	}
	return nil
}

func spaitialJSON(ctx context.Context, cfg MediaAdapterConfig, method, path string, payload any, key string, target *map[string]any) error {
	var reader io.Reader
	ct := ""
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return fmt.Errorf("encode SpAItial request: %w", err)
		}
		reader = bytes.NewReader(raw)
		ct = "application/json"
	}
	return spaitialRequest(ctx, cfg, method, path, reader, ct, key, target)
}

func spaitialOutputError(message string) error {
	return grpcerr.WithReasonCodeOptions(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID, grpcerr.ReasonOptions{Message: message})
}
