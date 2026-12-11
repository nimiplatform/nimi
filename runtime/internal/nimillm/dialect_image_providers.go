package nimillm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime"
	"mime/multipart"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ ImageDialect      = (*OpenAIChatImagesDialect)(nil)
	_ ImageDialect      = (*OpenRouterImagesDialect)(nil)
	_ ImageDialect      = (*XAIImagesDialect)(nil)
	_ AsyncImageDialect = (*XAIImagesDialect)(nil)
	_ ImageDialect      = (*IdeogramImagesDialect)(nil)
	_ ImageDialect      = (*StabilityImagesDialect)(nil)
	_ ImageDialect      = (*MiniMaxImagesDialect)(nil)
)

// ---------------------------------------------------------------------------
// 1. OpenAIChatImagesDialect ("openai.chat_images")
// ---------------------------------------------------------------------------

// OpenAIChatImagesDialect implements ImageDialect for chat-completions
// multimodal image generation (e.g. Kimi / OpenAI-compatible chat image APIs).
type OpenAIChatImagesDialect struct{}

// NewOpenAIChatImagesDialect constructs an OpenAIChatImagesDialect.
func NewOpenAIChatImagesDialect() *OpenAIChatImagesDialect {
	return &OpenAIChatImagesDialect{}
}

func (d *OpenAIChatImagesDialect) ID() string         { return DialectOpenAIChatImages }
func (d *OpenAIChatImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *OpenAIChatImagesDialect) Surface(_ *DialectQuirks) WireSurface {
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

func (d *OpenAIChatImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIChatImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIChatImages, status, body, hdr)
}

func (d *OpenAIChatImagesDialect) GenerateImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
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
		return nil, visualSurfaceError(d.ID(), "strength", "openai.chat_images does not support strength")
	}
	if req.GuidanceScale != nil {
		return nil, visualSurfaceError(d.ID(), "guidance_scale", "openai.chat_images does not support guidance_scale")
	}
	if req.Steps != nil {
		return nil, visualSurfaceError(d.ID(), "steps", "openai.chat_images does not support steps")
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt != "" && wantFmt != "png" && wantFmt != "jpeg" && wantFmt != "webp" {
		return nil, visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("openai.chat_images does not support output_format %q", req.OutputFormat))
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	masks := orderedMediaByRole(media, mediacustody.RoleMask)
	orderedImages := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedImages = append(orderedImages, sources...)
	orderedImages = append(orderedImages, refs...)

	contentParts := make([]any, 0, 1+len(orderedImages))
	contentParts = append(contentParts, map[string]any{"type": "text", "text": prompt})
	for _, item := range orderedImages {
		val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
		if err != nil {
			return nil, err
		}
		contentParts = append(contentParts, map[string]any{
			"type":      "image_url",
			"image_url": map[string]any{"url": val},
		})
	}

	responseBlock := map[string]any{"modalities": []string{"image"}}
	if wantFmt != "" {
		responseBlock["output_image_format"] = wantFmt
	}
	if req.N > 0 {
		responseBlock["n"] = req.N
	}

	payload := map[string]any{
		"model": wireModelID(target),
		"messages": []any{
			map[string]any{
				"role":    "user",
				"content": contentParts,
			},
		},
		"modalities": []string{"image"},
		"response":   responseBlock,
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		payload["negative_prompt"] = neg
	}
	if size := strings.TrimSpace(req.Size); size != "" {
		payload["size"] = size
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if quality := strings.TrimSpace(req.Quality); quality != "" {
		payload["quality"] = quality
	}
	if style := strings.TrimSpace(req.Style); style != "" {
		payload["style"] = style
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if len(masks) > 0 {
		maskVal, err := encodeDialectMediaDataURI(ctx, d.ID(), media, masks[0], "image/png")
		if err != nil {
			return nil, err
		}
		payload["mask"] = maskVal
	}
	for k, v := range req.RenderOptions {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key != "" && val != "" {
			payload[key] = val
		}
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/chat/completions")
	if err != nil {
		return nil, err
	}
	var respPayload map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respPayload)
	if err != nil {
		return nil, err
	}

	sourcesOut, err := extractChatImagePayloads(respPayload)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", err.Error(), err)
	}
	if len(sourcesOut) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "choices", "openai.chat_images response contained no image outputs", nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(sourcesOut))
	bodies := make(map[string]*MediaArtifactBody, len(sourcesOut))
	for idx, src := range sourcesOut {
		var imgBytes []byte
		if len(src.data) > 0 {
			imgBytes = src.data
		} else if src.uri != "" {
			downloaded, dlErr := downloadDialectImageURL(ctx, d, target, src.uri)
			if dlErr != nil {
				return nil, dlErr
			}
			imgBytes = downloaded
		}
		mimeType, w, h, verifyErr := verifyDialectImageBytes(d.ID(), imgBytes, wantFmt, maxDialectImageRespBytes, maxDialectImagePixels)
		if verifyErr != nil {
			return nil, verifyErr
		}
		art := BinaryArtifact(mimeType, imgBytes, map[string]any{
			"dialect": d.ID(),
			"index":   idx,
			"width":   w,
			"height":  h,
		})
		art.Width = w
		art.Height = h
		artifacts = append(artifacts, art)
		bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: append([]byte(nil), imgBytes...)}
	}

	usage, err := parseVisualTokenUsage(d.ID(), respPayload["usage"])
	if err != nil {
		return nil, err
	}
	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		Usage:          usage,
		TraceID:        dialectTraceID(hdr),
	}, nil
}

func extractChatImagePayloads(payload map[string]any) ([]nativeArtifactSource, error) {
	var out []nativeArtifactSource
	collectDataURIOrURL := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		if strings.HasPrefix(strings.ToLower(trimmed), "data:") {
			if decoded, ok := DecodeBase64ArtifactPayload(trimmed); ok {
				out = append(out, nativeArtifactSource{data: decoded})
			}
			return
		}
		if strings.HasPrefix(trimmed, "https://") || strings.HasPrefix(trimmed, "http://") {
			out = append(out, nativeArtifactSource{uri: trimmed})
			return
		}
		if decoded, ok := DecodeBase64ArtifactPayload(trimmed); ok {
			out = append(out, nativeArtifactSource{data: decoded})
		}
	}

	if choices, ok := payload["choices"].([]any); ok {
		for _, c := range choices {
			msg, ok := MapField(c, "message").(map[string]any)
			if !ok {
				continue
			}
			if imgs, ok := msg["images"].([]any); ok {
				for _, item := range imgs {
					switch typed := item.(type) {
					case string:
						collectDataURIOrURL(typed)
					case map[string]any:
						if b64 := ValueAsString(typed["b64_json"]); b64 != "" {
							collectDataURIOrURL(b64)
						} else if imgURL := MapField(typed, "image_url"); imgURL != nil {
							if s, ok := imgURL.(string); ok {
								collectDataURIOrURL(s)
							} else {
								collectDataURIOrURL(ValueAsString(MapField(imgURL, "url")))
							}
						} else if u := ValueAsString(typed["url"]); u != "" {
							collectDataURIOrURL(u)
						}
					}
				}
			}
			if parts, ok := msg["content"].([]any); ok {
				for _, item := range parts {
					part, ok := item.(map[string]any)
					if !ok {
						continue
					}
					if b64 := ValueAsString(part["b64_json"]); b64 != "" {
						collectDataURIOrURL(b64)
						continue
					}
					if imgURL := part["image_url"]; imgURL != nil {
						if s, ok := imgURL.(string); ok {
							collectDataURIOrURL(s)
						} else {
							collectDataURIOrURL(ValueAsString(MapField(imgURL, "url")))
						}
						continue
					}
					if inline := part["inline_data"]; inline != nil {
						collectDataURIOrURL(ValueAsString(MapField(inline, "data")))
					}
				}
			}
		}
	}
	if len(out) > 0 {
		return out, nil
	}
	return nativeArtifactSources(payload)
}

// ---------------------------------------------------------------------------
// 2. OpenRouterImagesDialect ("openrouter.images")
// ---------------------------------------------------------------------------

// OpenRouterImagesDialect implements ImageDialect for the canonical D-02 wire
// dialect "openrouter.images" (POST /v1/images with input_references).
type OpenRouterImagesDialect struct{}

// NewOpenRouterImagesDialect constructs an OpenRouterImagesDialect.
func NewOpenRouterImagesDialect() *OpenRouterImagesDialect {
	return &OpenRouterImagesDialect{}
}

func (d *OpenRouterImagesDialect) ID() string         { return DialectOpenRouterImages }
func (d *OpenRouterImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *OpenRouterImagesDialect) Surface(_ *DialectQuirks) WireSurface {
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
			"n":              true,
			"size":           true,
			"aspect_ratio":   true,
			"quality":        true,
			"output_format":  true,
			"render_options": true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *OpenRouterImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenRouterImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenRouterImages, status, body, hdr)
}

func (d *OpenRouterImagesDialect) GenerateImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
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
	if strings.TrimSpace(req.NegativePrompt) != "" {
		return nil, visualSurfaceError(d.ID(), "negative_prompt", "openrouter.images does not support negative_prompt")
	}
	if strings.TrimSpace(req.Style) != "" {
		return nil, visualSurfaceError(d.ID(), "style", "openrouter.images does not support style")
	}
	if req.Seed != nil {
		return nil, visualSurfaceError(d.ID(), "seed", "openrouter.images does not support seed")
	}
	if req.Strength != nil {
		return nil, visualSurfaceError(d.ID(), "strength", "openrouter.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return nil, visualSurfaceError(d.ID(), "guidance_scale", "openrouter.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return nil, visualSurfaceError(d.ID(), "steps", "openrouter.images does not support steps")
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt != "" && wantFmt != "png" && wantFmt != "jpeg" && wantFmt != "webp" {
		return nil, visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("openrouter.images does not support output_format %q", req.OutputFormat))
	}

	n := req.N
	if n == 0 {
		n = 1
	}
	body := map[string]any{
		"model":  wireModelID(target),
		"prompt": prompt,
		"n":      n,
	}
	if size := strings.TrimSpace(req.Size); size != "" && !strings.EqualFold(size, "auto") {
		sizeField := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueSizeField), "size")
		body[sizeField] = size
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		body["aspect_ratio"] = ratio
	}
	if quality := strings.TrimSpace(req.Quality); quality != "" {
		body["quality"] = quality
	}
	if wantFmt != "" {
		body["output_format"] = wantFmt
	}
	if complexity := strings.TrimSpace(req.RenderOptions["complexity"]); complexity != "" {
		body["provider"] = map[string]any{
			"options": map[string]any{
				"openai": map[string]any{"complexity": complexity},
			},
		}
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	orderedInputs := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedInputs = append(orderedInputs, sources...)
	orderedInputs = append(orderedInputs, refs...)
	if len(orderedInputs) > 0 {
		inputRefs := make([]any, 0, len(orderedInputs))
		for _, item := range orderedInputs {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			inputRefs = append(inputRefs, map[string]any{
				"type":      "image_url",
				"image_url": map[string]any{"url": val},
			})
		}
		body["input_references"] = inputRefs
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/images")
	if err != nil {
		return nil, err
	}
	var out struct {
		Data []struct {
			B64JSON   string `json:"b64_json"`
			URL       string `json:"url"`
			MediaType string `json:"media_type"`
		} `json:"data"`
		Usage *openRouterUsage `json:"usage"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", body, &out)
	if err != nil {
		return nil, err
	}
	if len(out.Data) == 0 || (req.N > 0 && len(out.Data) != int(req.N)) {
		return nil, dialectWireDecodeError(d.ID(), "data", fmt.Sprintf("openrouter.images returned %d items", len(out.Data)), nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(out.Data))
	bodies := make(map[string]*MediaArtifactBody, len(out.Data))
	for idx, entry := range out.Data {
		var imgBytes []byte
		if b64 := strings.TrimSpace(entry.B64JSON); b64 != "" {
			decoded, ok := DecodeBase64ArtifactPayload(b64)
			if !ok {
				return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d].b64_json", idx), "invalid base64 image payload", nil)
			}
			imgBytes = decoded
		} else if imgURL := strings.TrimSpace(entry.URL); imgURL != "" {
			downloaded, dlErr := downloadDialectImageURL(ctx, d, target, imgURL)
			if dlErr != nil {
				return nil, dlErr
			}
			imgBytes = downloaded
		} else {
			return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d]", idx), "image item missing b64_json and url", nil)
		}
		mimeType, w, h, verifyErr := verifyDialectImageBytes(d.ID(), imgBytes, wantFmt, maxDialectImageRespBytes, maxDialectImagePixels)
		if verifyErr != nil {
			return nil, verifyErr
		}
		if declared := strings.TrimSpace(entry.MediaType); declared != "" && declared != mimeType {
			return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d].media_type", idx), fmt.Sprintf("declared media_type %q disagreed with decoded %q", declared, mimeType), nil)
		}
		art := BinaryArtifact(mimeType, imgBytes, map[string]any{
			"dialect": d.ID(),
			"index":   idx,
			"width":   w,
			"height":  h,
		})
		art.Width = w
		art.Height = h
		artifacts = append(artifacts, art)
		bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: append([]byte(nil), imgBytes...)}
	}

	usage, err := out.Usage.stats()
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "usage", "openrouter.images returned invalid usage", err)
	}
	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		Usage:          usage,
		TraceID:        dialectTraceID(hdr),
	}, nil
}

// ---------------------------------------------------------------------------
// 3. XAIImagesDialect ("xai.images")
// ---------------------------------------------------------------------------

// XAIImagesDialect implements synchronous ImageDialect for the canonical D-02
// wire dialect "xai.images" (POST /v1/images/generations and /v1/images/edits).
type XAIImagesDialect struct{}

// NewXAIImagesDialect constructs an XAIImagesDialect.
func NewXAIImagesDialect() *XAIImagesDialect {
	return &XAIImagesDialect{}
}

func (d *XAIImagesDialect) ID() string         { return DialectXAIImages }
func (d *XAIImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *XAIImagesDialect) Surface(_ *DialectQuirks) WireSurface {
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
			"n":              true,
			"size":           true,
			"aspect_ratio":   true,
			"quality":        true,
			"output_format":  true,
			"render_options": true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *XAIImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *XAIImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectXAIImages, status, body, hdr)
}

func (d *XAIImagesDialect) buildRequest(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
	deferred bool,
) (string, map[string]any, string, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return "", nil, "", err
	}
	if req == nil {
		return "", nil, "", dialectInputError(d.ID(), "request", "image request is required", nil)
	}
	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		return "", nil, "", dialectInputError(d.ID(), "prompt", "image prompt is required", nil)
	}
	if req.N < 0 {
		return "", nil, "", dialectInputError(d.ID(), "n", "image count n must be non-negative", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return "", nil, "", err
	}
	if strings.TrimSpace(req.NegativePrompt) != "" {
		return "", nil, "", visualSurfaceError(d.ID(), "negative_prompt", "xai.images does not support negative_prompt")
	}
	if strings.TrimSpace(req.Style) != "" {
		return "", nil, "", visualSurfaceError(d.ID(), "style", "xai.images does not support style")
	}
	if req.Seed != nil {
		return "", nil, "", visualSurfaceError(d.ID(), "seed", "xai.images does not support seed")
	}
	if req.Strength != nil {
		return "", nil, "", visualSurfaceError(d.ID(), "strength", "xai.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return "", nil, "", visualSurfaceError(d.ID(), "guidance_scale", "xai.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return "", nil, "", visualSurfaceError(d.ID(), "steps", "xai.images does not support steps")
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt != "" && wantFmt != "png" && wantFmt != "jpeg" && wantFmt != "webp" {
		return "", nil, "", visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("xai.images does not support output_format %q", req.OutputFormat))
	}

	payload := map[string]any{
		"model":  wireModelID(target),
		"prompt": prompt,
	}
	if req.N > 0 {
		payload["n"] = req.N
	}
	if deferred {
		payload["deferred"] = true
		payload["response_format"] = "url"
	}
	if size := strings.TrimSpace(req.Size); size != "" {
		sizeField := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueSizeField), "resolution")
		payload[sizeField] = size
	}
	if quality := strings.TrimSpace(req.Quality); quality != "" {
		payload["quality"] = quality
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	if rf := FirstNonEmpty(strings.TrimSpace(req.RenderOptions["response_format"]), dialectQuirkValue(target.Quirks, QuirkValueResponseFormat)); rf != "" {
		payload["response_format"] = rf
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	orderedInputs := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedInputs = append(orderedInputs, sources...)
	orderedInputs = append(orderedInputs, refs...)

	resourcePath := "/images/generations"
	if len(orderedInputs) > 0 {
		resourcePath = "/images/edits"
		encoded := make([]map[string]any, 0, len(orderedInputs))
		for _, item := range orderedInputs {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return "", nil, "", err
			}
			encoded = append(encoded, map[string]any{"url": val})
		}
		if len(encoded) == 1 {
			payload["image"] = encoded[0]
		} else {
			payload["images"] = encoded
		}
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, resourcePath)
	if err != nil {
		return "", nil, "", err
	}
	return targetURL, payload, wantFmt, nil
}

func (d *XAIImagesDialect) GenerateImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
	if HasAsyncTaskPublisher(ctx) {
		receipt, err := d.SubmitImage(ctx, target, req, media)
		if err != nil {
			return nil, err
		}
		if _, pubErr := PublishAsyncTaskReceipt(ctx, receipt); pubErr != nil {
			return nil, pubErr
		}
		return nil, ErrAsyncTaskYielded
	}
	targetURL, payload, wantFmt, err := d.buildRequest(ctx, target, req, media, false)
	if err != nil {
		return nil, err
	}
	var out struct {
		RequestID string `json:"request_id"`
		Data      []struct {
			B64JSON       string `json:"b64_json"`
			URL           string `json:"url"`
			RevisedPrompt string `json:"revised_prompt,omitempty"`
		} `json:"data"`
		Usage *xaiMediaUsage `json:"usage"`
	}
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &out)
	if err != nil {
		return nil, err
	}
	if len(out.Data) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "data", "xai.images response contained no image items", nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(out.Data))
	bodies := make(map[string]*MediaArtifactBody, len(out.Data))
	for idx, entry := range out.Data {
		var imgBytes []byte
		if b64 := strings.TrimSpace(entry.B64JSON); b64 != "" {
			decoded, ok := DecodeBase64ArtifactPayload(b64)
			if !ok {
				return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d].b64_json", idx), "invalid base64 image payload", nil)
			}
			imgBytes = decoded
		} else if imgURL := strings.TrimSpace(entry.URL); imgURL != "" {
			downloaded, dlErr := downloadDialectImageURL(ctx, d, target, imgURL)
			if dlErr != nil {
				return nil, dlErr
			}
			imgBytes = downloaded
		} else {
			return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d]", idx), "xai.images entry missing b64_json and url", nil)
		}
		mimeType, w, h, verifyErr := verifyDialectImageBytes(d.ID(), imgBytes, wantFmt, maxDialectImageRespBytes, maxDialectImagePixels)
		if verifyErr != nil {
			return nil, verifyErr
		}
		meta := map[string]any{
			"dialect": d.ID(),
			"index":   idx,
			"width":   w,
			"height":  h,
		}
		if rp := strings.TrimSpace(entry.RevisedPrompt); rp != "" {
			meta["revised_prompt"] = rp
		}
		if out.Usage != nil && out.Usage.Cost != nil {
			meta["provider_cost_in_usd_ticks"] = strconv.FormatInt(*out.Usage.Cost, 10)
		}
		art := BinaryArtifact(mimeType, imgBytes, meta)
		art.Width = w
		art.Height = h
		artifacts = append(artifacts, art)
		bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: append([]byte(nil), imgBytes...)}
	}

	usage, err := out.Usage.normalize()
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "usage", "xai.images returned invalid usage", err)
	}
	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		Usage:          usage,
		TraceID:        dialectTraceID(hdr),
	}, nil
}

func (d *XAIImagesDialect) SubmitImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*AsyncTaskReceipt, error) {
	targetURL, payload, _, err := d.buildRequest(ctx, target, req, media, true)
	if err != nil {
		return nil, err
	}
	var out struct {
		RequestID string `json:"request_id"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &out); err != nil {
		return nil, wrapDialectSubmitResponseUnavailable(err)
	}
	taskID := strings.TrimSpace(out.RequestID)
	if !validXAITaskID(taskID) {
		return nil, wrapDialectSubmitResponseUnavailable(dialectWireDecodeError(d.ID(), "request_id", "xai.images deferred submit response missing valid request_id", nil))
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	prefix := visualEndpointPrefixPath(base)
	return buildDialectAsyncReceipt(d, target, taskID, prefix+xaiImageQueryPath, "image/jpeg", maxDialectImageRespBytes, nil)
}

func (d *XAIImagesDialect) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if err := ValidateReceiptForDialect(d, target, receipt); err != nil {
		return err
	}
	if !validXAITaskID(receipt.TaskID) {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "invalid xai.images task_id", ErrReceiptTaskIDInvalid)
	}
	base := stripVisualEndpointSuffix(stripDialectBaseSuffixes(target.Endpoint, target.Quirks), "/v1")
	expected := visualEndpointPrefixPath(base) + xaiImageQueryPath
	if receipt.QueryPathTemplate != expected && receipt.QueryPathTemplate != xaiImageQueryPath {
		return receiptError(d.ID(), aidiagnostic.CustodyOrInput, "invalid xai.images query path", ErrReceiptPathInvalid)
	}
	return nil
}

func (d *XAIImagesDialect) ObserveTask(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
) (AsyncTaskState, *AsyncTaskObservation, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return "", nil, err
	}
	relPath, err := receipt.ResolveQueryPath()
	if err != nil {
		return "", nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "resolve xai.images query path", err)
	}
	pollURL, err := resolveDialectOriginURL(d.ID(), target, relPath)
	if err != nil {
		return "", nil, err
	}
	var resp struct {
		RequestID string         `json:"request_id"`
		Status    string         `json:"status"`
		Error     *xaiTaskError  `json:"error"`
		Usage     *xaiMediaUsage `json:"usage"`
		Data      []struct {
			URL  string `json:"url"`
			MIME string `json:"mime_type"`
		} `json:"data"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, pollURL, "", nil, &resp); err != nil {
		return "", nil, err
	}
	if resp.RequestID != "" && resp.RequestID != receipt.TaskID {
		return "", nil, dialectWireDecodeError(d.ID(), "request_id", "xai.images poll request_id mismatch", nil)
	}
	switch resp.Status {
	case "pending":
		return AsyncTaskStateRunning, &AsyncTaskObservation{State: AsyncTaskStateRunning, ProviderStatus: resp.Status}, nil
	case "failed":
		code := ""
		if resp.Error != nil {
			code = resp.Error.Code
		}
		return AsyncTaskStateFailed, &AsyncTaskObservation{
			State:          AsyncTaskStateFailed,
			ProviderStatus: resp.Status,
			Diagnostic:     &aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.UpstreamOrEngine, Dialect: d.ID(), UpstreamCode: code, UpstreamMessage: "xAI generation task failed"},
		}, nil
	case "done":
	default:
		return "", nil, dialectWireDecodeError(d.ID(), "status", fmt.Sprintf("unknown xai.images status %q", resp.Status), nil)
	}
	if len(resp.Data) == 0 {
		return "", nil, dialectWireDecodeError(d.ID(), "data", "xai.images completed task missing data", nil)
	}
	usage, err := resp.Usage.normalize()
	if err != nil {
		return "", nil, dialectWireDecodeError(d.ID(), "usage", "xai.images returned invalid usage", err)
	}
	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(resp.Data))
	uris := make(map[string]string, len(resp.Data))
	for i, item := range resp.Data {
		if strings.TrimSpace(item.URL) == "" {
			return "", nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d].url", i), "xai.images output url is empty", nil)
		}
		mimeType := FirstNonEmpty(strings.TrimSpace(item.MIME), "image/jpeg")
		art := BinaryArtifact(mimeType, nil, resp.Usage.metadata(d.ID()))
		artifacts = append(artifacts, art)
		uris[art.ArtifactId] = strings.TrimSpace(item.URL)
	}
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{
		State:          AsyncTaskStateSucceeded,
		ProviderStatus: resp.Status,
		Artifacts:      artifacts,
		ArtifactURIs:   uris,
		Usage:          usage,
	}, nil
}

func (d *XAIImagesDialect) OpenArtifacts(
	ctx context.Context,
	target DialectTarget,
	receipt *AsyncTaskReceipt,
	obs *AsyncTaskObservation,
) (map[string]*MediaArtifactBody, error) {
	if err := d.ValidateReceipt(target, receipt); err != nil {
		return nil, err
	}
	if obs == nil || obs.State != AsyncTaskStateSucceeded || len(obs.Artifacts) == 0 {
		return nil, receiptError(d.ID(), aidiagnostic.CustodyOrInput, "xai.images observation must be succeeded with artifacts", ErrAsyncObservationInvalid)
	}
	return openVisualAsyncImageArtifacts(ctx, d, target, obs, "")
}

// ---------------------------------------------------------------------------
// 4. IdeogramImagesDialect ("ideogram.images")
// ---------------------------------------------------------------------------

// IdeogramImagesDialect implements ImageDialect for the canonical D-02 wire
// dialect "ideogram.images" using Api-Key authentication and multipart v3 or
// JSON envelope endpoints without any model_id allowlists.
type IdeogramImagesDialect struct{}

// NewIdeogramImagesDialect constructs an IdeogramImagesDialect.
func NewIdeogramImagesDialect() *IdeogramImagesDialect {
	return &IdeogramImagesDialect{}
}

func (d *IdeogramImagesDialect) ID() string         { return DialectIdeogramImages }
func (d *IdeogramImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *IdeogramImagesDialect) Surface(_ *DialectQuirks) WireSurface {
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
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleMask: {
				Role:             mediacustody.RoleMask,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    []string{"image/png"},
				AllowRemoteHTTPS: false,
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
			"seed":            true,
			"render_options":  true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *IdeogramImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *IdeogramImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectIdeogramImages, status, body, hdr)
}

func (d *IdeogramImagesDialect) GenerateImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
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
		return nil, visualSurfaceError(d.ID(), "strength", "ideogram.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return nil, visualSurfaceError(d.ID(), "guidance_scale", "ideogram.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return nil, visualSurfaceError(d.ID(), "steps", "ideogram.images does not support steps")
	}
	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	if wantFmt != "" && wantFmt != "png" && wantFmt != "jpeg" && wantFmt != "webp" {
		return nil, visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("ideogram.images does not support output_format %q", req.OutputFormat))
	}

	var (
		resp *http.Response
		err  error
	)
	if target.Quirks != nil && target.Quirks.UseJSONEnvelope {
		imageReq := map[string]any{
			"model":  wireModelID(target),
			"prompt": prompt,
		}
		if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
			imageReq["negative_prompt"] = neg
		}
		if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
			imageReq["aspect_ratio"] = "ASPECT_" + strings.ReplaceAll(ratio, ":", "_")
		}
		if style := strings.TrimSpace(req.Style); style != "" {
			imageReq["style_type"] = strings.ToUpper(style)
		}
		if req.Seed != nil {
			imageReq["seed"] = *req.Seed
		}
		if req.N > 0 {
			imageReq["num_images"] = req.N
		}
		targetURL, urlErr := resolveDialectEndpointURL(d.ID(), target, "/generate")
		if urlErr != nil {
			return nil, urlErr
		}
		rawBody, marshalErr := json.Marshal(map[string]any{"image_request": imageReq})
		if marshalErr != nil {
			return nil, dialectInputError(d.ID(), "request", "marshal ideogram.images request", marshalErr)
		}
		ideoTarget := target
		if ideoTarget.AuthKind == "" || ideoTarget.AuthKind == AuthKindBearer {
			if ideoTarget.Quirks == nil || strings.TrimSpace(ideoTarget.Quirks.APIKeyHeader) == "" {
				ideoTarget.AuthKind = AuthKindAPIKeyHeader
			}
		}
		resp, err = doDialectHTTPRequest(ctx, d, ideoTarget, http.MethodPost, targetURL, "application/json", "application/json", "Api-Key", bytes.NewReader(rawBody))
	} else {
		fields := map[string]string{
			"model":  wireModelID(target),
			"prompt": prompt,
		}
		if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
			fields["negative_prompt"] = neg
		}
		if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
			fields["aspect_ratio"] = strings.ReplaceAll(ratio, ":", "x")
		}
		if size := strings.TrimSpace(req.Size); size != "" {
			fields["resolution"] = size
		}
		if quality := strings.TrimSpace(req.Quality); quality != "" {
			fields["rendering_speed"] = strings.ToUpper(quality)
		}
		if style := strings.TrimSpace(req.Style); style != "" {
			fields["style_type"] = strings.ToUpper(style)
		}
		if req.Seed != nil {
			fields["seed"] = strconv.FormatInt(*req.Seed, 10)
		}
		if req.N > 0 {
			fields["num_images"] = strconv.FormatInt(int64(req.N), 10)
		}
		for k, v := range req.RenderOptions {
			key := strings.TrimSpace(k)
			val := strings.TrimSpace(v)
			if key != "" && val != "" {
				fields[key] = val
			}
		}

		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		keys := make([]string, 0, len(fields))
		for k := range fields {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if writeErr := writer.WriteField(k, fields[k]); writeErr != nil {
				return nil, dialectInputError(d.ID(), k, "encode ideogram multipart field", writeErr)
			}
		}
		for _, item := range orderedMediaByRole(media, mediacustody.RoleSource) {
			raw, mimeType, readErr := readDialectMediaBytes(ctx, d.ID(), media, item)
			if readErr != nil {
				return nil, readErr
			}
			mimeType = FirstNonEmpty(mimeType, "image/png")
			if partErr := writeMediaImagePart(writer, "image", imageFilenameForMIME("source", -1, mimeType), mimeType, raw); partErr != nil {
				return nil, dialectInputError(d.ID(), "source", "encode ideogram source image part", partErr)
			}
		}
		for idx, item := range orderedMediaByRole(media, mediacustody.RoleReference) {
			raw, mimeType, readErr := readDialectMediaBytes(ctx, d.ID(), media, item)
			if readErr != nil {
				return nil, readErr
			}
			mimeType = FirstNonEmpty(mimeType, "image/png")
			if partErr := writeMediaImagePart(writer, "style_reference_images", imageFilenameForMIME("ref", idx, mimeType), mimeType, raw); partErr != nil {
				return nil, dialectInputError(d.ID(), "reference", "encode ideogram reference image part", partErr)
			}
		}
		for _, item := range orderedMediaByRole(media, mediacustody.RoleMask) {
			raw, mimeType, readErr := readDialectMediaBytes(ctx, d.ID(), media, item)
			if readErr != nil {
				return nil, readErr
			}
			mimeType = FirstNonEmpty(mimeType, "image/png")
			if partErr := writeMediaImagePart(writer, "mask", "mask.png", mimeType, raw); partErr != nil {
				return nil, dialectInputError(d.ID(), "mask", "encode ideogram mask part", partErr)
			}
		}
		if closeErr := writer.Close(); closeErr != nil {
			return nil, dialectInputError(d.ID(), "multipart", "finalize ideogram multipart body", closeErr)
		}
		targetURL, urlErr := resolveDialectEndpointURL(d.ID(), target, "/v1/ideogram-v3/generate")
		if urlErr != nil {
			return nil, urlErr
		}
		ideoTarget := target
		if ideoTarget.AuthKind == "" || ideoTarget.AuthKind == AuthKindBearer {
			if ideoTarget.Quirks == nil || strings.TrimSpace(ideoTarget.Quirks.APIKeyHeader) == "" {
				ideoTarget.AuthKind = AuthKindAPIKeyHeader
			}
		}
		resp, err = doDialectHTTPRequest(ctx, d, ideoTarget, http.MethodPost, targetURL, writer.FormDataContentType(), "application/json", "Api-Key", bytes.NewReader(buf.Bytes()))
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectImageRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading ideogram response body", err)
	}
	var parsed struct {
		Data []struct {
			URL         string `json:"url"`
			B64JSON     string `json:"b64_json"`
			IsImageSafe *bool  `json:"is_image_safe"`
			Seed        *int64 `json:"seed"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rawResp, &parsed); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "ideogram response is not valid JSON", err)
	}
	if len(parsed.Data) == 0 {
		return nil, dialectWireDecodeError(d.ID(), "data", "ideogram response contained no images", nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(parsed.Data))
	bodies := make(map[string]*MediaArtifactBody, len(parsed.Data))
	for idx, row := range parsed.Data {
		if row.IsImageSafe != nil && !*row.IsImageSafe {
			return nil, dialectContentBlockedError(d.ID(), "is_image_safe_false", "ideogram flagged generated image as unsafe")
		}
		var imgBytes []byte
		if b64 := strings.TrimSpace(row.B64JSON); b64 != "" {
			decoded, ok := DecodeBase64ArtifactPayload(b64)
			if !ok {
				return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d].b64_json", idx), "invalid base64 image payload", nil)
			}
			imgBytes = decoded
		} else if imgURL := strings.TrimSpace(row.URL); imgURL != "" {
			downloaded, dlErr := downloadDialectImageURL(ctx, d, target, imgURL)
			if dlErr != nil {
				return nil, dlErr
			}
			imgBytes = downloaded
		} else {
			return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data[%d]", idx), "ideogram row missing url and b64_json", nil)
		}
		mimeType, w, h, verifyErr := verifyDialectImageBytes(d.ID(), imgBytes, wantFmt, maxDialectImageRespBytes, maxDialectImagePixels)
		if verifyErr != nil {
			return nil, verifyErr
		}
		art := BinaryArtifact(mimeType, imgBytes, map[string]any{
			"dialect": d.ID(),
			"index":   idx,
			"width":   w,
			"height":  h,
		})
		art.Width = w
		art.Height = h
		if row.Seed != nil {
			s32 := int32(*row.Seed)
			art.Seed = &s32
		}
		artifacts = append(artifacts, art)
		bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: append([]byte(nil), imgBytes...)}
	}

	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		TraceID:        dialectTraceID(resp.Header),
	}, nil
}

// ---------------------------------------------------------------------------
// 5. StabilityImagesDialect ("stability.images")
// ---------------------------------------------------------------------------

// StabilityImagesDialect implements ImageDialect for the canonical D-02 wire
// dialect "stability.images" (multipart POST returning raw binary image bytes).
type StabilityImagesDialect struct{}

// NewStabilityImagesDialect constructs a StabilityImagesDialect.
func NewStabilityImagesDialect() *StabilityImagesDialect {
	return &StabilityImagesDialect{}
}

func (d *StabilityImagesDialect) ID() string         { return DialectStabilityImages }
func (d *StabilityImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *StabilityImagesDialect) Surface(_ *DialectQuirks) WireSurface {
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
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleMask: {
				Role:             mediacustody.RoleMask,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    []string{"image/png"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": true,
			"aspect_ratio":    true,
			"style":           true,
			"output_format":   true,
			"seed":            true,
			"strength":        true,
			"render_options":  true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *StabilityImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *StabilityImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	switch status {
	case http.StatusForbidden:
		return dialectContentBlockedError(DialectStabilityImages, "403", "stability.images blocked content")
	case http.StatusPaymentRequired:
		return visualProviderError(DialectStabilityImages, codes.ResourceExhausted, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, "402", "provider account has insufficient credits", "replenish_provider_balance_or_adjust_quota")
	case http.StatusRequestEntityTooLarge:
		return visualProviderError(DialectStabilityImages, codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE, "413", "stability.images request payload too large", "")
	default:
		return NormalizeDialectHTTPError(DialectStabilityImages, status, body, hdr)
	}
}

func (d *StabilityImagesDialect) GenerateImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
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
		return nil, visualSurfaceError(d.ID(), "n", "stability.images supports single image generation (n <= 1)")
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Size) != "" {
		return nil, visualSurfaceError(d.ID(), "size", "stability.images uses aspect_ratio rather than WxH size")
	}
	if strings.TrimSpace(req.Quality) != "" {
		return nil, visualSurfaceError(d.ID(), "quality", "stability.images does not support quality")
	}
	if req.GuidanceScale != nil {
		return nil, visualSurfaceError(d.ID(), "guidance_scale", "stability.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return nil, visualSurfaceError(d.ID(), "steps", "stability.images does not support steps")
	}

	outFmt := normalizeImageFormatToken(req.OutputFormat)
	if outFmt == "" && target.Quirks != nil {
		outFmt = normalizeImageFormatToken(target.Quirks.DefaultOutputFormat)
	}
	if outFmt == "" {
		outFmt = "png"
	}
	if outFmt != "png" && outFmt != "jpeg" && outFmt != "webp" {
		return nil, visualSurfaceError(d.ID(), "output_format", fmt.Sprintf("stability.images does not support output_format %q", req.OutputFormat))
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	masks := orderedMediaByRole(media, mediacustody.RoleMask)
	var inputImage *mediacustody.CapturedInput
	if len(sources) > 0 {
		inputImage = &sources[0]
	} else if len(refs) > 0 {
		inputImage = &refs[0]
	}

	fields := map[string]string{
		"model":         wireModelID(target),
		"prompt":        prompt,
		"output_format": outFmt,
		"mode":          "text-to-image",
	}
	if neg := strings.TrimSpace(req.NegativePrompt); neg != "" {
		fields["negative_prompt"] = neg
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		fields["aspect_ratio"] = ratio
	}
	if style := strings.TrimSpace(req.Style); style != "" {
		fields["style_preset"] = style
	}
	if req.Seed != nil {
		fields["seed"] = strconv.FormatInt(*req.Seed, 10)
	}
	if inputImage != nil {
		fields["mode"] = "image-to-image"
		if req.Strength != nil {
			fields["strength"] = strconv.FormatFloat(float64(*req.Strength), 'f', -1, 32)
		}
	}
	for k, v := range req.RenderOptions {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key != "" && val != "" {
			fields[key] = val
		}
	}

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if err := writer.WriteField(k, fields[k]); err != nil {
			return nil, dialectInputError(d.ID(), k, "encode stability multipart field", err)
		}
	}
	if inputImage != nil {
		raw, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, *inputImage)
		if err != nil {
			return nil, err
		}
		mimeType = FirstNonEmpty(mimeType, "image/png")
		if err := writeMediaImagePart(writer, "image", imageFilenameForMIME("image", -1, mimeType), mimeType, raw); err != nil {
			return nil, dialectInputError(d.ID(), "image", "encode stability image part", err)
		}
	}
	if len(masks) > 0 {
		raw, mimeType, err := readDialectMediaBytes(ctx, d.ID(), media, masks[0])
		if err != nil {
			return nil, err
		}
		mimeType = FirstNonEmpty(mimeType, "image/png")
		if err := writeMediaImagePart(writer, "mask", "mask.png", mimeType, raw); err != nil {
			return nil, dialectInputError(d.ID(), "mask", "encode stability mask part", err)
		}
	}
	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "multipart", "finalize stability multipart body", err)
	}

	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v2beta/stable-image/generate/sd3")
	if err != nil {
		return nil, err
	}
	noRedirectTarget := target
	noRedirectQuirks := target.Quirks.Clone()
	if noRedirectQuirks == nil {
		noRedirectQuirks = &DialectQuirks{}
	}
	if noRedirectQuirks.Flags == nil {
		noRedirectQuirks.Flags = map[string]bool{}
	}
	noRedirectQuirks.Flags[QuirkFlagNoRedirects] = true
	noRedirectTarget.Quirks = noRedirectQuirks

	resp, err := doDialectHTTPRequest(ctx, d, noRedirectTarget, http.MethodPost, targetURL, writer.FormDataContentType(), "image/*", "", bytes.NewReader(buf.Bytes()))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	finishReason := strings.TrimSpace(resp.Header.Get("finish-reason"))
	if finishReason == "CONTENT_FILTERED" {
		return nil, dialectContentBlockedError(d.ID(), finishReason, "stability.images filtered output content")
	}
	if finishReason != "" && finishReason != "SUCCESS" {
		return nil, dialectWireDecodeError(d.ID(), "finish-reason", fmt.Sprintf("unexpected stability finish-reason %q", finishReason), nil)
	}

	var parsedSeed *int32
	if rawSeed := strings.TrimSpace(resp.Header.Get("seed")); rawSeed != "" {
		seedVal, parseErr := strconv.ParseUint(rawSeed, 10, 32)
		if parseErr != nil {
			return nil, dialectWireDecodeError(d.ID(), "seed", "stability returned non-numeric seed header", parseErr)
		}
		if req.Seed != nil && *req.Seed != 0 && int64(seedVal) != *req.Seed {
			return nil, dialectWireDecodeError(d.ID(), "seed", "stability response seed disagreed with requested seed", nil)
		}
		s32 := int32(seedVal)
		parsedSeed = &s32
	}

	rawImg, err := readLimitedResponseBody(resp.Body, maxDialectImageRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading stability image body", err)
	}
	mimeType, w, h, err := verifyDialectImageBytes(d.ID(), rawImg, outFmt, maxDialectImageRespBytes, maxDialectImagePixels)
	if err != nil {
		return nil, err
	}
	if ct := strings.TrimSpace(resp.Header.Get("Content-Type")); ct != "" {
		if mediaType, _, parseErr := mime.ParseMediaType(ct); parseErr == nil && strings.HasPrefix(mediaType, "image/") && mediaType != mimeType {
			return nil, dialectWireDecodeError(d.ID(), "content-type", fmt.Sprintf("stability Content-Type %q disagreed with decoded %q", mediaType, mimeType), nil)
		}
	}

	art := BinaryArtifact(mimeType, rawImg, map[string]any{
		"dialect": d.ID(),
		"width":   w,
		"height":  h,
	})
	art.Width = w
	art.Height = h
	art.Seed = parsedSeed
	return &MediaResult{
		Artifacts: []*runtimev1.ScenarioArtifact{art},
		ArtifactBodies: map[string]*MediaArtifactBody{
			art.ArtifactId: {Bytes: append([]byte(nil), rawImg...)},
		},
		TraceID: dialectTraceID(resp.Header),
	}, nil
}

// ---------------------------------------------------------------------------
// 6. MiniMaxImagesDialect ("minimax.images")
// ---------------------------------------------------------------------------

// MiniMaxImagesDialect implements ImageDialect for the canonical D-02 wire
// dialect "minimax.images" (JSON POST /v1/image_generation).
type MiniMaxImagesDialect struct{}

// NewMiniMaxImagesDialect constructs a MiniMaxImagesDialect.
func NewMiniMaxImagesDialect() *MiniMaxImagesDialect {
	return &MiniMaxImagesDialect{}
}

func (d *MiniMaxImagesDialect) ID() string         { return DialectMiniMaxImages }
func (d *MiniMaxImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *MiniMaxImagesDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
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
			"n":              true,
			"size":           true,
			"aspect_ratio":   true,
			"seed":           true,
			"render_options": true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
	}
}

func (d *MiniMaxImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *MiniMaxImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMiniMaxImages, status, body, hdr)
}

func (d *MiniMaxImagesDialect) GenerateImage(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	media mediacustody.ResolvedMedia,
) (*MediaResult, error) {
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
	if utf8.RuneCountInString(prompt) > 1500 {
		return nil, visualSurfaceError(d.ID(), "prompt", "minimax.images prompt exceeds 1500 rune limit")
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.NegativePrompt) != "" {
		return nil, visualSurfaceError(d.ID(), "negative_prompt", "minimax.images does not support negative_prompt")
	}
	if strings.TrimSpace(req.Quality) != "" {
		return nil, visualSurfaceError(d.ID(), "quality", "minimax.images does not support quality")
	}
	if strings.TrimSpace(req.Style) != "" {
		return nil, visualSurfaceError(d.ID(), "style", "minimax.images does not support style")
	}
	if req.Strength != nil {
		return nil, visualSurfaceError(d.ID(), "strength", "minimax.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return nil, visualSurfaceError(d.ID(), "guidance_scale", "minimax.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return nil, visualSurfaceError(d.ID(), "steps", "minimax.images does not support steps")
	}

	n := req.N
	if n == 0 {
		n = 1
	}
	if n < 1 || n > 9 {
		return nil, visualSurfaceError(d.ID(), "n", "minimax.images requires 1 <= n <= 9")
	}
	respFormat := strings.ToLower(FirstNonEmpty(strings.TrimSpace(req.RenderOptions["response_format"]), dialectQuirkValue(target.Quirks, QuirkValueResponseFormat), "url"))
	if respFormat != "url" && respFormat != "base64" {
		return nil, visualSurfaceError(d.ID(), "render_options.response_format", fmt.Sprintf("minimax.images does not support response_format %q", respFormat))
	}

	payload := map[string]any{
		"model":           wireModelID(target),
		"prompt":          prompt,
		"n":               n,
		"response_format": respFormat,
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if size := strings.TrimSpace(req.Size); size != "" {
		w, h := ParseDimensionPair(size)
		if w < 512 || w > 2048 || h < 512 || h > 2048 || w%8 != 0 || h%8 != 0 {
			return nil, visualSurfaceError(d.ID(), "size", fmt.Sprintf("minimax.images size %q must be 512..2048 and divisible by 8", size))
		}
		payload["width"] = w
		payload["height"] = h
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		payload["aspect_ratio"] = ratio
	}
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(refs) > 0 {
		subRefs := make([]map[string]any, 0, len(refs))
		for _, item := range refs {
			val, err := encodeDialectMediaDataURI(ctx, d.ID(), media, item, "image/png")
			if err != nil {
				return nil, err
			}
			subRefs = append(subRefs, map[string]any{
				"type":       "character",
				"image_file": val,
			})
		}
		payload["subject_reference"] = subRefs
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/image_generation")
	if err != nil {
		return nil, err
	}
	var respPayload map[string]any
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respPayload)
	if err != nil {
		return nil, err
	}

	baseResp, ok := respPayload["base_resp"].(map[string]any)
	if !ok {
		return nil, dialectWireDecodeError(d.ID(), "base_resp", "minimax.images response missing base_resp", nil)
	}
	statusCode, err := strictMiniMaxCount(baseResp["status_code"])
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "base_resp.status_code", "minimax.images returned invalid status_code", err)
	}
	if statusCode != 0 {
		return nil, d.NormalizeError(mapMiniMaxStatusCodeToHTTP(statusCode), rawResp, hdr)
	}

	dataObj, ok := respPayload["data"].(map[string]any)
	if !ok {
		return nil, dialectWireDecodeError(d.ID(), "data", "minimax.images response missing data object", nil)
	}
	fieldKey := "image_urls"
	if respFormat == "base64" {
		fieldKey = "image_base64"
	}
	values, ok := dataObj[fieldKey].([]any)
	if !ok || len(values) != int(n) {
		return nil, dialectWireDecodeError(d.ID(), "data."+fieldKey, fmt.Sprintf("minimax.images expected %d outputs", n), nil)
	}
	if respFormat != "base64" {
		urlArtifacts := make([]*runtimev1.ScenarioArtifact, 0, len(values))
		for idx, rawItem := range values {
			strVal, ok := rawItem.(string)
			if !ok || strings.TrimSpace(strVal) == "" {
				return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data.%s[%d]", fieldKey, idx), "empty minimax image entry", nil)
			}
			art := BinaryArtifact("image/jpeg", nil, map[string]any{"dialect": d.ID(), "index": idx})
			art.Uri = strings.TrimSpace(strVal)
			urlArtifacts = append(urlArtifacts, art)
		}
		if retained, retainErr := retainFiniteMediaResult(ctx, urlArtifacts, nil); retained {
			return nil, retainErr
		}
	}

	wantFmt := normalizeImageFormatToken(req.OutputFormat)
	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(values))
	bodies := make(map[string]*MediaArtifactBody, len(values))
	for idx, rawItem := range values {
		strVal, ok := rawItem.(string)
		if !ok || strings.TrimSpace(strVal) == "" {
			return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data.%s[%d]", fieldKey, idx), "empty minimax image entry", nil)
		}
		var imgBytes []byte
		if respFormat == "base64" {
			decoded, ok := DecodeBase64ArtifactPayload(strVal)
			if !ok {
				return nil, dialectWireDecodeError(d.ID(), fmt.Sprintf("data.%s[%d]", fieldKey, idx), "invalid base64 minimax image", nil)
			}
			imgBytes = decoded
		} else {
			downloaded, dlErr := downloadDialectImageURL(ctx, d, target, strVal)
			if dlErr != nil {
				return nil, dlErr
			}
			imgBytes = downloaded
		}
		mimeType, w, h, verifyErr := verifyDialectImageBytes(d.ID(), imgBytes, wantFmt, maxDialectImageRespBytes, maxDialectImagePixels)
		if verifyErr != nil {
			return nil, verifyErr
		}
		art := BinaryArtifact(mimeType, imgBytes, map[string]any{
			"dialect": d.ID(),
			"index":   idx,
			"width":   w,
			"height":  h,
		})
		art.Width = w
		art.Height = h
		artifacts = append(artifacts, art)
		bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: append([]byte(nil), imgBytes...)}
	}

	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		TraceID:        FirstNonEmpty(dialectTraceID(hdr), ValueAsString(respPayload["id"])),
	}, nil
}

// ---------------------------------------------------------------------------
// Shared usage parser for visual dialects
// ---------------------------------------------------------------------------

func parseVisualTokenUsage(dialectID string, raw any) (*runtimev1.UsageStats, error) {
	if raw == nil {
		return nil, nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return nil, dialectWireDecodeError(dialectID, "usage", "marshal usage payload", err)
	}
	var parsed openRouterUsage
	if err := json.Unmarshal(encoded, &parsed); err != nil {
		return nil, dialectWireDecodeError(dialectID, "usage", "invalid usage object", err)
	}
	stats, err := parsed.stats()
	if err != nil {
		return nil, dialectWireDecodeError(dialectID, "usage", "inconsistent or negative token usage", err)
	}
	return stats, nil
}

func strictMiniMaxCount(value any) (int, error) {
	switch v := value.(type) {
	case float64:
		if v < 0 || v > 1<<31 || v != float64(int(v)) {
			return 0, fmt.Errorf("invalid MiniMax count")
		}
		return int(v), nil
	case string:
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return 0, fmt.Errorf("invalid MiniMax count")
		}
		return n, nil
	}
	return 0, fmt.Errorf("invalid MiniMax count")
}
