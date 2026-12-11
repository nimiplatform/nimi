package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var _ ImageDialect = (*GeminiImagesDialect)(nil)

const (
	maxGeminiImageInlinePayloadBytes = 32 << 20
	QuirkFlagGeminiNanoBanana3Image  = "gemini_nano_banana_3_image"
)

// GeminiImagesDialect implements ImageDialect for the canonical D-02 wire
// dialect "gemini.images" (:generateContent native Gemini image generation and
// ordered multi-reference editing with zero model_id allowlists).
type GeminiImagesDialect struct{}

// NewGeminiImagesDialect constructs a GeminiImagesDialect.
func NewGeminiImagesDialect() *GeminiImagesDialect {
	return &GeminiImagesDialect{}
}

func (d *GeminiImagesDialect) ID() string         { return DialectGeminiImages }
func (d *GeminiImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *GeminiImagesDialect) Surface(quirks *DialectQuirks) WireSurface {
	allowHTTPS := dialectQuirkFlag(quirks, QuirkFlagAllowRemoteHTTPS)
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	var allowMap map[mediacustody.Role]bool
	if allowHTTPS {
		allowMap = map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
		}
	}
	surface := WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: allowHTTPS,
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
		AllowRemoteHTTPS: allowMap,
	}
	if dialectQuirkFlag(quirks, QuirkFlagGeminiNanoBanana3Image) {
		surface.SupportedInputRoles[mediacustody.RoleMask] = MediaRoleSurface{
			Role: mediacustody.RoleMask, MediaKinds: []mediacustody.MediaKind{mediacustody.MediaKindImage},
			MaxItems: 1, MaxBytes: 20 << 20, AcceptedMIMEs: []string{"image/png"},
		}
		surface.SupportedFields["output_format"] = true
		surface.SupportedFields["background"] = true
		surface.SupportedBackgrounds = []string{"auto", "transparent", "opaque"}
		surface.SupportedOutputFormats = []string{"png", "jpeg", "svg"}
		surface.ArtifactOutputsByFormat = map[string][]ArtifactOutput{"svg": {
			{Role: runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY, MIMEType: "image/svg+xml"},
			{Role: runtimev1.ArtifactRole_ARTIFACT_ROLE_PREVIEW, MIMEType: "image/png"},
		}}
	}
	return surface
}

func (d *GeminiImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), maxGeminiImageInlinePayloadBytes)
}

func (d *GeminiImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiImages, status, body, hdr)
}

func (d *GeminiImagesDialect) GenerateImage(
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
	if err := validateGeminiImagesFields(d.ID(), req, surface); err != nil {
		return nil, err
	}

	orderedInputs := orderedMediaByRole(media, mediacustody.RoleSource)
	sourceCount := len(orderedInputs)
	orderedInputs = append(orderedInputs, orderedMediaByRole(media, mediacustody.RoleReference)...)

	masks := orderedMediaByRole(media, mediacustody.RoleMask)
	if len(masks) > 0 {
		if sourceCount == 0 && len(orderedInputs) != 1 {
			return nil, dialectSurfaceError(d.ID(), "inputs", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "a masked edit requires one identifiable base image")
		}
		orderedInputs = append(orderedInputs, masks...)
	}
	parts := make([]map[string]any, 0, len(orderedInputs)+1)
	if len(masks) == 0 {
		parts = append(parts, map[string]any{"text": prompt})
	}
	for i, item := range orderedInputs {
		part, err := buildGeminiMediaInputPart(ctx, d.ID(), surface, media, item)
		if err != nil {
			return nil, err
		}
		if len(masks) > 0 {
			switch {
			case i == 0:
				part["imageMetadata"] = map[string]string{"referenceType": "BASE_IMAGE"}
			case item.Role == mediacustody.RoleMask:
				part["imageMetadata"] = map[string]string{"referenceType": "MASK"}
			}
		}
		parts = append(parts, part)
	}
	if len(masks) > 0 {
		// Google's masked-edit request places the instructions after the tagged images.
		parts = append(parts, map[string]any{"text": prompt})
	}

	genConfig := map[string]any{
		"responseModalities": []string{"IMAGE"},
	}
	if strings.EqualFold(strings.TrimSpace(req.RenderOptions["response_modalities"]), "text_image") {
		genConfig["responseModalities"] = []string{"TEXT", "IMAGE"}
	}
	outputFormat := normalizeImageFormatToken(req.OutputFormat)
	if outputFormat != "" && outputFormat != "svg" {
		genConfig["responseFormat"] = map[string]any{"image": map[string]string{"mimeType": "IMAGE_" + strings.ToUpper(outputFormat)}}
	}
	if req.N > 0 {
		genConfig["candidateCount"] = req.N
	}
	if req.Seed != nil {
		genConfig["seed"] = *req.Seed
	}
	imageConfig := map[string]any{}
	if req.Background != "" {
		imageConfig["background"] = req.Background
	}
	if outputFormat == "svg" {
		if req.N > 1 || len(masks) > 0 {
			return nil, dialectSurfaceError(d.ID(), "svg", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "layered SVG requires a single design without a mask")
		}
		imageConfig["task"] = "SVG_LAYERING"
		genConfig["responseModalities"] = []string{"TEXT", "IMAGE"}
	}
	if ratio := strings.TrimSpace(req.AspectRatio); ratio != "" {
		imageConfig["aspectRatio"] = ratio
	}
	if size := strings.TrimSpace(req.Size); size != "" {
		imageConfig["imageSize"] = size
	}
	if len(imageConfig) > 0 {
		genConfig["imageConfig"] = imageConfig
	}

	payload := map[string]any{
		"contents": []map[string]any{
			{"parts": parts},
		},
		"generationConfig": genConfig,
	}

	if outputFormat == "svg" {
		payload["systemInstruction"] = map[string]any{"parts": []map[string]string{{"text": "Return a self-contained static vector SVG with editable groups and text. Use local generic font families and presentation attributes. Do not import fonts or stylesheets, reference external resources, or include executable content."}}}
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal gemini.images request", err)
	}
	if len(rawBody) > maxGeminiImageInlinePayloadBytes {
		return nil, aidiagnostic.New(
			aidiagnostic.DefaultGRPCCode(aidiagnostic.CustodyOrInput, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE),
			runtimev1.ReasonCode_ARTIFACT_TOO_LARGE,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.CustodyOrInput,
				Dialect:   d.ID(),
				Field:     "inputs",
				Retryable: false,
			},
			"gemini.images request payload exceeds maximum inline byte budget",
		)
	}

	targetURL, err := resolveGeminiImageDialectURL(d.ID(), target)
	if err != nil {
		return nil, err
	}

	resp, err := doDialectHTTPRequest(
		ctx,
		d,
		target,
		http.MethodPost,
		targetURL,
		"application/json",
		"application/json",
		"x-goog-api-key",
		bytes.NewReader(rawBody),
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	maxResponseBytes, maxPixels := int64(maxDialectImageRespBytes), int64(maxDialectImagePixels)
	if dialectQuirkFlag(target.Quirks, QuirkFlagGeminiNanoBanana3Image) && strings.TrimSpace(req.Size) == "8K" {
		// Allow the inline base64 envelope and the rounded canvases of non-square 8K ratios.
		maxResponseBytes, maxPixels = 192<<20, 68<<20
	}
	rawResp, err := readLimitedResponseBody(resp.Body, maxResponseBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading Gemini image response body", err)
	}
	responsePayload := map[string]any{}
	if err := json.Unmarshal(rawResp, &responsePayload); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "Gemini image response is not valid JSON", err)
	}

	return decodeGeminiImageWireResponse(d.ID(), responsePayload, outputFormat, maxResponseBytes, maxPixels)
}

func validateGeminiImagesFields(dialectID string, req *ImageRequest, surface WireSurface) error {
	if err := ValidateImageBackground(req.Background, req.OutputFormat); err != nil {
		return err
	}
	if req.Background != "" && !slices.Contains(surface.SupportedBackgrounds, req.Background) {
		return dialectSurfaceError(dialectID, "background", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "this Gemini target does not support background")
	}
	if strings.TrimSpace(req.NegativePrompt) != "" {
		return dialectSurfaceError(dialectID, "negative_prompt", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.images does not support negative_prompt")
	}
	if strings.TrimSpace(req.Quality) != "" {
		return dialectSurfaceError(dialectID, "quality", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.images does not support quality")
	}
	if strings.TrimSpace(req.Style) != "" {
		return dialectSurfaceError(dialectID, "style", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.images does not support style")
	}
	if format := normalizeImageFormatToken(req.OutputFormat); format != "" && !slices.Contains(surface.SupportedOutputFormats, format) {
		return dialectSurfaceError(dialectID, "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "unsupported Gemini output format")
	}
	if req.Strength != nil {
		return dialectSurfaceError(dialectID, "strength", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return dialectSurfaceError(dialectID, "guidance_scale", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return dialectSurfaceError(dialectID, "steps", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "gemini.images does not support steps")
	}
	for k := range req.RenderOptions {
		key := strings.TrimSpace(k)
		if key != "response_modalities" {
			return dialectSurfaceError(dialectID, "render_options."+key, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("gemini.images does not support render_option %q", key))
		}
	}
	return nil
}

func buildGeminiMediaInputPart(
	ctx context.Context,
	dialectID string,
	surface WireSurface,
	media mediacustody.ResolvedMedia,
	item mediacustody.CapturedInput,
) (map[string]any, error) {
	mimeType := FirstNonEmpty(strings.TrimSpace(item.MIMEType), "image/png")
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		if !surface.AllowsRemoteHTTPS(item.Role) {
			return nil, dialectSurfaceError(
				dialectID,
				string(item.Role),
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				fmt.Sprintf("gemini.images does not allow https_url pass-through for role %q", item.Role),
			)
		}
		// D-05: pure pass-through via fileData without ever fetching the caller URL.
		return map[string]any{
			"fileData": map[string]any{
				"mimeType": mimeType,
				"fileUri":  item.RemoteURL,
			},
		}, nil
	}
	raw, err := media.Bytes(ctx, item)
	if err != nil {
		if diagErr, ok := aidiagnostic.FromError(err); ok {
			return nil, diagErr
		}
		return nil, dialectInputError(dialectID, string(item.Role), "read managed image input", err)
	}
	return map[string]any{
		"inlineData": map[string]any{
			"mimeType": mimeType,
			"data":     base64.StdEncoding.EncodeToString(raw),
		},
	}, nil
}

func resolveGeminiImageDialectURL(dialectID string, target DialectTarget) (string, error) {
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	base = resolveGeminiNativeBaseURL(base)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "Gemini endpoint is required", ErrInvalidDialectTarget)
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Host == "" {
		return "", dialectConfigError(dialectID, "endpoint", "invalid Gemini endpoint URL", err)
	}
	if strings.TrimRight(parsed.Path, "/") == "" {
		parsed.Path = "/v1beta"
		parsed.RawPath = ""
		base = parsed.String()
	}

	model := url.PathEscape(wireModelID(target))
	suffix := fmt.Sprintf("/models/%s:generateContent", model)
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		override := strings.TrimSpace(target.Quirks.PathOverride)
		suffix = strings.ReplaceAll(override, "{model}", model)
	}
	targetURL := JoinURL(base, suffix)
	if targetURL == "" {
		return "", dialectConfigError(dialectID, "endpoint", "could not construct Gemini generateContent URL", ErrInvalidDialectTarget)
	}
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.APIVersionQuery) != "" {
		targetURL, err = appendQueryParam(targetURL, "api-version", strings.TrimSpace(target.Quirks.APIVersionQuery))
		if err != nil {
			return "", dialectConfigError(dialectID, "endpoint", "invalid api-version query", err)
		}
	}
	return targetURL, nil
}

func decodeGeminiImageWireResponse(dialectID string, response map[string]any, outputFormat string, maxBytes, maxPixels int64) (*MediaResult, error) {
	if blockReason := strings.TrimSpace(ValueAsString(MapField(response["promptFeedback"], "blockReason"))); blockReason != "" && blockReason != "BLOCK_REASON_UNSPECIFIED" {
		return nil, dialectContentBlockedError(dialectID, blockReason, "Gemini blocked image prompt: "+blockReason)
	}

	candidates, ok := response["candidates"].([]any)
	if !ok || len(candidates) == 0 {
		return nil, dialectWireDecodeError(dialectID, "candidates", "Gemini image response contained no candidates", nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(candidates))
	bodies := make(map[string]*MediaArtifactBody, len(candidates))

	for candIdx, cand := range candidates {
		finishReason := strings.TrimSpace(ValueAsString(MapField(cand, "finishReason")))
		if err := classifyGeminiImageFinishReason(dialectID, finishReason); err != nil {
			return nil, err
		}
		parts, _ := MapField(MapField(cand, "content"), "parts").([]any)
		for _, item := range parts {
			part, ok := item.(map[string]any)
			if !ok || part["thought"] == true {
				continue
			}
			inline := part["inlineData"]
			if inline == nil {
				inline = part["inline_data"]
			}
			if inline == nil {
				continue
			}
			rawB64 := ValueAsString(MapField(inline, "data"))
			decoded, ok := DecodeBase64ArtifactPayload(rawB64)
			if !ok {
				return nil, dialectWireDecodeError(dialectID, "inlineData", "Gemini inline image data could not be base64 decoded", nil)
			}
			format := outputFormat
			if outputFormat == "svg" {
				switch ValueAsString(MapField(inline, "mimeType")) {
				case "image/svg+xml":
					format = "svg"
				case "image/png":
					format = "png"
				default:
					return nil, dialectWireDecodeError(dialectID, "parts", "unexpected layered SVG output type", nil)
				}
			}
			mimeType, width, height, verifyErr := verifyDialectImageBytes(dialectID, decoded, format, maxBytes, maxPixels)
			if verifyErr != nil {
				return nil, verifyErr
			}
			art := BinaryArtifact(mimeType, decoded, map[string]any{
				"dialect":         dialectID,
				"endpoint":        ":generateContent",
				"candidate_index": candIdx,
				"width":           width,
				"height":          height,
			})
			if outputFormat == "svg" {
				art.ArtifactRole = runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY
				if mimeType == "image/png" {
					art.ArtifactRole = runtimev1.ArtifactRole_ARTIFACT_ROLE_PREVIEW
				}
			}
			art.Width = width
			art.Height = height
			artifacts = append(artifacts, art)
			bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: decoded}
		}
	}

	if outputFormat == "svg" {
		if len(candidates) != 1 || len(artifacts) != 2 || artifacts[0].MimeType == artifacts[1].MimeType {
			return nil, dialectWireDecodeError(dialectID, "parts", "layered output requires one SVG and its PNG preview", nil)
		}
		if artifacts[0].MimeType != "image/svg+xml" {
			artifacts[0], artifacts[1] = artifacts[1], artifacts[0]
		}
	}
	if len(artifacts) == 0 {
		return nil, dialectWireDecodeError(dialectID, "parts", "Gemini image response contained no final image output", nil)
	}

	usage, err := geminiMediaUsage(response)
	if err != nil {
		return nil, dialectWireDecodeError(dialectID, "usageMetadata", "Gemini image response contained invalid usageMetadata", err)
	}

	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		Usage:          usage,
	}, nil
}

func classifyGeminiImageFinishReason(dialectID, reason string) error {
	switch reason {
	case "STOP":
		return nil
	case "SAFETY",
		"RECITATION",
		"AUDIO_RECITATION",
		"IMAGE_SAFETY",
		"IMAGE_RECITATION",
		"BLOCKLIST",
		"PROHIBITED_CONTENT",
		"IMAGE_PROHIBITED_CONTENT",
		"SPII",
		"MODEL_ARMOR",
		"ESCALATION":
		return dialectContentBlockedError(dialectID, reason, "Gemini blocked image generation: "+reason)
	case "NO_IMAGE",
		"IMAGE_OTHER",
		"MAX_TOKENS",
		"OTHER",
		"LANGUAGE",
		"MALFORMED_RESPONSE",
		"FINISH_REASON_UNSPECIFIED",
		"CONTINUATION",
		"PUP_LIMITED_DISABLED",
		"MALFORMED_FUNCTION_CALL",
		"UNEXPECTED_TOOL_CALL",
		"TOO_MANY_TOOL_CALLS",
		"MISSING_THOUGHT_SIGNATURE":
		return aidiagnostic.New(
			aidiagnostic.DefaultGRPCCode(aidiagnostic.WireDecode, runtimev1.ReasonCode_AI_OUTPUT_INVALID),
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.WireDecode,
				Dialect:         dialectID,
				Field:           "finishReason",
				UpstreamCode:    reason,
				UpstreamMessage: "Gemini image generation ended without usable image: " + reason,
				Retryable:       false,
			},
			"Gemini image generation ended without usable image",
		)
	default:
		if reason == "" {
			return dialectWireDecodeError(dialectID, "finishReason", "Gemini candidate missing finishReason", nil)
		}
		return aidiagnostic.New(
			aidiagnostic.DefaultGRPCCode(aidiagnostic.WireDecode, runtimev1.ReasonCode_AI_OUTPUT_INVALID),
			runtimev1.ReasonCode_AI_OUTPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:           aidiagnostic.WireDecode,
				Dialect:         dialectID,
				Field:           "finishReason",
				UpstreamCode:    reason,
				UpstreamMessage: "Gemini returned unrecognized finishReason: " + reason,
				Retryable:       false,
			},
			"Gemini returned unrecognized finishReason",
		)
	}
}
