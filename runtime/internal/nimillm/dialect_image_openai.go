package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image/gif"
	"mime/multipart"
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
	_ ImageDialect = (*OpenAIImagesDialect)(nil)
	_ ImageDialect = (*OpenAIImagesJSONDialect)(nil)
)

var openAIImagesAllowedRenderOptions = map[string]bool{
	"moderation":         true,
	"output_compression": true,
	"input_fidelity":     true,
	"response_format":    true,
	"user":               true,
	"complexity":         true,
	"frame_count":        true,
	"frame_duration_ms":  true,
}

var openAIImagesJSONReservedKeys = map[string]bool{
	"background":       true,
	"model":            true,
	"prompt":           true,
	"negative_prompt":  true,
	"n":                true,
	"size":             true,
	"width":            true,
	"height":           true,
	"aspect_ratio":     true,
	"quality":          true,
	"style":            true,
	"output_format":    true,
	"seed":             true,
	"strength":         true,
	"guidance_scale":   true,
	"steps":            true,
	"image":            true,
	"mask":             true,
	"reference_images": true,
}

// OpenAIImagesDialect implements ImageDialect for the canonical D-02 wire
// dialect "openai.images": JSON POST /images/generations for text-to-image and
// multipart POST /images/edits with ordered image[] parts + optional mask/markup
// when L1 media inputs are present.
type OpenAIImagesDialect struct{}

// NewOpenAIImagesDialect constructs an OpenAIImagesDialect.
func NewOpenAIImagesDialect() *OpenAIImagesDialect {
	return &OpenAIImagesDialect{}
}

func (d *OpenAIImagesDialect) ID() string         { return DialectOpenAIImages }
func (d *OpenAIImagesDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *OpenAIImagesDialect) Surface(_ *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	pngOnly := []string{"image/png"}
	return WireSurface{
		ArtifactOutputsByFormat: map[string][]ArtifactOutput{"svg": {{Role: runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY, MIMEType: "image/svg+xml"}}},
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleMask: {
				Role:             mediacustody.RoleMask,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    pngOnly,
				AllowRemoteHTTPS: false,
			},
			mediacustody.RoleMarkup: {
				Role:             mediacustody.RoleMarkup,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    pngOnly,
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":         true,
			"n":              true,
			"size":           true,
			"quality":        true,
			"style":          true,
			"output_format":  true,
			"render_options": true,
			"background":     true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp", "svg", "gif"},
		SupportedBackgrounds:   []string{"auto", "transparent", "opaque"},
	}
}

func (d *OpenAIImagesDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIImagesDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIImages, status, body, hdr)
}

func (d *OpenAIImagesDialect) GenerateImage(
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
	outputFormat := req.OutputFormat
	if outputFormat == "" && target.Quirks != nil {
		outputFormat = target.Quirks.DefaultOutputFormat
	}
	if err := ValidateImageBackground(req.Background, outputFormat); err != nil {
		return nil, err
	}
	if err := validateOpenAIImagesFields(d.ID(), req); err != nil {
		return nil, err
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	masks := orderedMediaByRole(media, mediacustody.RoleMask)
	markups := orderedMediaByRole(media, mediacustody.RoleMarkup)

	editImages := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	editImages = append(editImages, sources...)
	editImages = append(editImages, refs...)

	isEdit := len(editImages) > 0 || len(masks) > 0 || len(markups) > 0
	if isEdit && len(editImages) == 0 {
		field := "mask"
		if len(masks) == 0 {
			field = "markup"
		}
		return nil, dialectSurfaceError(d.ID(), field, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images edit requires at least one source or reference image")
	}

	outFmt := normalizeImageFormatToken(req.OutputFormat)
	if isEdit && outFmt == "gif" {
		return nil, dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.images /images/edits does not support output_format %q", outFmt))
	}
	if outFmt == "svg" {
		if strings.TrimSpace(target.SVGAuthorModelID) == "" {
			return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{
				Message:    "SVG output requires an explicitly configured author model",
				ActionHint: "configure_svg_author",
			})
		}
		if req.N != 0 && req.N != 1 {
			return nil, dialectSurfaceError(d.ID(), "n", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images svg output requires n=1")
		}
	}
	if outFmt == "gif" {
		if req.N != 0 && req.N != 1 {
			return nil, dialectSurfaceError(d.ID(), "n", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images gif output requires n=1")
		}
		if sz := strings.TrimSpace(req.Size); sz != "" && sz != "auto" {
			return nil, dialectSurfaceError(d.ID(), "size", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images gif output only supports omitted or auto size")
		}
	}

	var (
		resp *http.Response
		err  error
	)
	if !isEdit {
		resp, err = d.dispatchJSONGeneration(ctx, target, req, prompt)
	} else {
		if strings.TrimSpace(req.Style) != "" {
			return nil, dialectSurfaceError(d.ID(), "style", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images /images/edits does not support style")
		}
		resp, err = d.dispatchMultipartEdit(ctx, target, req, prompt, media, editImages, masks, markups)
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	return decodeOpenAIImageWireResponse(ctx, d, target, req, resp)
}

func validateOpenAIImagesFields(dialectID string, req *ImageRequest) error {
	if strings.TrimSpace(req.NegativePrompt) != "" {
		return dialectSurfaceError(dialectID, "negative_prompt", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images does not support negative_prompt")
	}
	if strings.TrimSpace(req.AspectRatio) != "" {
		return dialectSurfaceError(dialectID, "aspect_ratio", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images does not support aspect_ratio")
	}
	if req.Seed != nil {
		return dialectSurfaceError(dialectID, "seed", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images does not support seed")
	}
	if req.Strength != nil {
		return dialectSurfaceError(dialectID, "strength", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images does not support strength")
	}
	if req.GuidanceScale != nil {
		return dialectSurfaceError(dialectID, "guidance_scale", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images does not support guidance_scale")
	}
	if req.Steps != nil {
		return dialectSurfaceError(dialectID, "steps", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images does not support steps")
	}
	fmtToken := normalizeImageFormatToken(req.OutputFormat)
	if fmtToken != "" {
		switch fmtToken {
		case "png", "jpeg", "webp", "svg", "gif":
		default:
			return dialectSurfaceError(dialectID, "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.images does not support output_format %q", req.OutputFormat))
		}
	}
	for k, rawVal := range req.RenderOptions {
		key := strings.TrimSpace(k)
		if !openAIImagesAllowedRenderOptions[key] {
			return dialectSurfaceError(dialectID, "render_options."+key, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.images does not support render_option %q", key))
		}
		val := strings.TrimSpace(rawVal)
		if val == "" {
			continue
		}
		switch key {
		case "output_compression":
			if fmtToken == "svg" {
				return dialectSurfaceError(dialectID, "render_options.output_compression", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "SVG output does not support output_compression")
			}
		case "frame_count":
			if fmtToken != "gif" {
				return dialectSurfaceError(dialectID, "frame_count", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images frame_count requires output_format=gif")
			}
			parsed, err := strconv.Atoi(val)
			if err != nil || parsed < 2 || parsed > 16 {
				return dialectInputError(dialectID, "frame_count", fmt.Sprintf("openai.images frame_count must be between 2 and 16, got %q", val), err)
			}
		case "frame_duration_ms":
			if fmtToken != "gif" {
				return dialectSurfaceError(dialectID, "frame_duration_ms", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "openai.images frame_duration_ms requires output_format=gif")
			}
			parsed, err := strconv.Atoi(val)
			if err != nil || parsed < 20 || parsed > 2000 {
				return dialectInputError(dialectID, "frame_duration_ms", fmt.Sprintf("openai.images frame_duration_ms must be between 20 and 2000, got %q", val), err)
			}
		}
	}
	return nil
}

func (d *OpenAIImagesDialect) dispatchJSONGeneration(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	prompt string,
) (*http.Response, error) {
	body := map[string]any{
		"model":  wireModelID(target),
		"prompt": prompt,
	}
	if req.N > 0 {
		body["n"] = req.N
	}
	if v := strings.TrimSpace(req.Size); v != "" {
		body["size"] = v
	}
	if v := strings.TrimSpace(req.Quality); v != "" {
		body["quality"] = v
	}
	if v := strings.TrimSpace(req.Style); v != "" {
		body["style"] = v
	}
	outFmt := normalizeImageFormatToken(req.OutputFormat)
	if outFmt != "" {
		body["output_format"] = outFmt
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.DefaultOutputFormat) != "" {
		body["output_format"] = normalizeImageFormatToken(target.Quirks.DefaultOutputFormat)
	}
	if req.Background != "" {
		body["background"] = req.Background
	}
	applyOpenAIImageRenderOptionsJSON(body, req.RenderOptions)
	if outFmt == "svg" {
		body["svg"] = map[string]string{"model": strings.TrimSpace(target.SVGAuthorModelID)}
		body["n"] = 1
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal openai.images request", err)
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/images/generations")
	if err != nil {
		return nil, err
	}
	return doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "application/json", "", bytes.NewReader(rawBody))
}

func (d *OpenAIImagesDialect) dispatchMultipartEdit(
	ctx context.Context,
	target DialectTarget,
	req *ImageRequest,
	prompt string,
	media mediacustody.ResolvedMedia,
	editImages []mediacustody.CapturedInput,
	masks []mediacustody.CapturedInput,
	markups []mediacustody.CapturedInput,
) (*http.Response, error) {
	fields := map[string]string{
		"model":  wireModelID(target),
		"prompt": prompt,
	}
	if req.Background != "" {
		fields["background"] = req.Background
	}
	if req.N > 0 {
		fields["n"] = strconv.FormatInt(int64(req.N), 10)
	}
	if v := strings.TrimSpace(req.Size); v != "" {
		fields["size"] = v
	}
	if v := strings.TrimSpace(req.Quality); v != "" {
		fields["quality"] = v
	}
	if v := normalizeImageFormatToken(req.OutputFormat); v != "" {
		fields["output_format"] = v
		if v == "svg" {
			fields["n"] = "1"
			fields["svg[model]"] = strings.TrimSpace(target.SVGAuthorModelID)
		}
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.DefaultOutputFormat) != "" {
		fields["output_format"] = normalizeImageFormatToken(target.Quirks.DefaultOutputFormat)
	}
	for k, v := range req.RenderOptions {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key == "" || val == "" {
			continue
		}
		fields[key] = val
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
			return nil, dialectInputError(d.ID(), k, "encode multipart field", err)
		}
	}

	// Emit ALL ordered L1 source + reference images as repeated "image[]" parts.
	for idx, item := range editImages {
		raw, err := media.Bytes(ctx, item)
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(d.ID(), string(item.Role), "read managed image input", err)
		}
		mimeType := FirstNonEmpty(strings.TrimSpace(item.MIMEType), "image/png")
		filename := imageFilenameForMIME("image", idx, mimeType)
		if err := writeMediaImagePart(writer, "image[]", filename, mimeType, raw); err != nil {
			return nil, dialectInputError(d.ID(), string(item.Role), "encode multipart image[] part", err)
		}
	}

	if len(masks) > 0 {
		raw, err := media.Bytes(ctx, masks[0])
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleMask), "read managed mask input", err)
		}
		mimeType := FirstNonEmpty(strings.TrimSpace(masks[0].MIMEType), "image/png")
		if err := writeMediaImagePart(writer, "mask", "mask.png", mimeType, raw); err != nil {
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleMask), "encode multipart mask part", err)
		}
	}

	if len(markups) > 0 {
		raw, err := media.Bytes(ctx, markups[0])
		if err != nil {
			if diagErr, ok := aidiagnostic.FromError(err); ok {
				return nil, diagErr
			}
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleMarkup), "read managed markup input", err)
		}
		mimeType := FirstNonEmpty(strings.TrimSpace(markups[0].MIMEType), "image/png")
		if err := writeMediaImagePart(writer, "markup", "markup.png", mimeType, raw); err != nil {
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleMarkup), "encode multipart markup part", err)
		}
	}

	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "multipart", "finalize multipart body", err)
	}

	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/images/edits")
	if err != nil {
		return nil, err
	}
	return doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), "application/json", "", bytes.NewReader(buf.Bytes()))
}

func applyOpenAIImageRenderOptionsJSON(body map[string]any, opts map[string]string) {
	if len(opts) == 0 {
		return
	}
	for k, v := range opts {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key == "" || val == "" {
			continue
		}
		switch key {
		case "output_compression", "frame_count", "frame_duration_ms":
			if parsed, err := strconv.Atoi(val); err == nil {
				body[key] = parsed
			} else {
				body[key] = val
			}
		default:
			body[key] = val
		}
	}
}

// ---------------------------------------------------------------------------
// OpenAIImagesJSONDialect ("openai.images_json")
// ---------------------------------------------------------------------------

// OpenAIImagesJSONDialect implements ImageDialect for the canonical D-02 wire
// dialect "openai.images_json": JSON POST /images/generations covering
// OpenAI-compatible, Azure, SiliconFlow, Together, Seedream, and GLM JSON image
// generation/editing variants parameterized purely via DialectQuirks.
type OpenAIImagesJSONDialect struct{}

// NewOpenAIImagesJSONDialect constructs an OpenAIImagesJSONDialect.
func NewOpenAIImagesJSONDialect() *OpenAIImagesJSONDialect {
	return &OpenAIImagesJSONDialect{}
}

func (d *OpenAIImagesJSONDialect) ID() string         { return DialectOpenAIImagesJSON }
func (d *OpenAIImagesJSONDialect) Capability() string { return aicapabilities.ImageGenerate }

func (d *OpenAIImagesJSONDialect) Surface(quirks *DialectQuirks) WireSurface {
	imageMIMEs := []string{"image/png", "image/jpeg", "image/webp"}
	maxOutputs := 0
	if quirks != nil && quirks.MaxBatchSize > 0 {
		maxOutputs = quirks.MaxBatchSize
	}
	return WireSurface{
		ArtifactOutputsByFormat: map[string][]ArtifactOutput{"svg": {{Role: runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY, MIMEType: "image/svg+xml"}}},
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleSource: {
				Role:             mediacustody.RoleSource,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         -1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleMask: {
				Role:             mediacustody.RoleMask,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				MaxBytes:         maxOpenAIImageEditInputBytes,
				AcceptedMIMEs:    imageMIMEs,
				AllowRemoteHTTPS: true,
			},
		},
		SupportedFields: map[string]bool{
			"prompt":          true,
			"negative_prompt": !dialectQuirkFlag(quirks, "disable_negative_prompt"),
			"n":               true,
			"size":            true,
			"aspect_ratio":    true,
			"quality":         true,
			"style":           true,
			"output_format":   true,
			"seed":            true,
			"strength":        true,
			"guidance_scale":  true,
			"steps":           true,
			"render_options":  true,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleSource:    true,
			mediacustody.RoleReference: true,
			mediacustody.RoleMask:      true,
		},
		SupportedOutputFormats: []string{"png", "jpeg", "webp"},
		MaxOutputs:             maxOutputs,
	}
}

func (d *OpenAIImagesJSONDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *OpenAIImagesJSONDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectOpenAIImagesJSON, status, body, hdr)
}

func (d *OpenAIImagesJSONDialect) GenerateImage(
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
	if fmtToken := normalizeImageFormatToken(req.OutputFormat); fmtToken != "" {
		switch fmtToken {
		case "png", "jpeg", "webp":
		default:
			return nil, dialectSurfaceError(d.ID(), "output_format", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.images_json does not support output_format %q", req.OutputFormat))
		}
	}

	body := map[string]any{
		"model":  wireModelID(target),
		"prompt": prompt,
	}
	if v := strings.TrimSpace(req.NegativePrompt); v != "" {
		body["negative_prompt"] = v
	}
	if req.N > 0 {
		body["n"] = req.N
	}
	if size := strings.TrimSpace(req.Size); size != "" {
		if dialectQuirkValue(target.Quirks, QuirkValueSizeMode) == "width_height" {
			w, h := ParseDimensionPair(size)
			if w <= 0 || h <= 0 {
				return nil, dialectInputError(d.ID(), "size", fmt.Sprintf("invalid WxH image size %q", size), nil)
			}
			body["width"] = w
			body["height"] = h
		} else {
			sizeField := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueSizeField), "size")
			body[sizeField] = size
		}
	}
	if v := strings.TrimSpace(req.AspectRatio); v != "" {
		body["aspect_ratio"] = v
	}
	if v := strings.TrimSpace(req.Quality); v != "" {
		body["quality"] = v
	}
	if v := strings.TrimSpace(req.Style); v != "" {
		body["style"] = v
	}
	if v := normalizeImageFormatToken(req.OutputFormat); v != "" {
		body["output_format"] = v
	} else if target.Quirks != nil && strings.TrimSpace(target.Quirks.DefaultOutputFormat) != "" {
		body["output_format"] = normalizeImageFormatToken(target.Quirks.DefaultOutputFormat)
	}
	if req.Seed != nil {
		body["seed"] = *req.Seed
	}
	if req.Strength != nil {
		body["strength"] = *req.Strength
	}
	if req.GuidanceScale != nil {
		body["guidance_scale"] = *req.GuidanceScale
	}
	if req.Steps != nil {
		body["steps"] = *req.Steps
	}
	if rf := FirstNonEmpty(strings.TrimSpace(req.RenderOptions["response_format"]), dialectQuirkValue(target.Quirks, QuirkValueResponseFormat)); rf != "" {
		body["response_format"] = rf
	}
	for k, v := range req.RenderOptions {
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		if key == "" || val == "" || key == "response_format" {
			continue
		}
		if openAIImagesJSONReservedKeys[key] {
			return nil, dialectSurfaceError(d.ID(), "render_options."+key, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, fmt.Sprintf("openai.images_json render_options cannot override reserved wire key %q", key))
		}
		body[key] = val
	}

	sources := orderedMediaByRole(media, mediacustody.RoleSource)
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	masks := orderedMediaByRole(media, mediacustody.RoleMask)

	orderedImages := make([]mediacustody.CapturedInput, 0, len(sources)+len(refs))
	orderedImages = append(orderedImages, sources...)
	orderedImages = append(orderedImages, refs...)

	if len(orderedImages) > 0 {
		encoded := make([]string, 0, len(orderedImages))
		for _, item := range orderedImages {
			val, err := encodeJSONMediaImageValue(ctx, d.ID(), media, item)
			if err != nil {
				return nil, err
			}
			encoded = append(encoded, val)
		}
		refField := FirstNonEmpty(dialectQuirkValue(target.Quirks, QuirkValueReferenceImagesField), "reference_images")
		switch refField {
		case "image":
			if len(encoded) == 1 && dialectQuirkFlag(target.Quirks, QuirkFlagSingleImageString) {
				body["image"] = encoded[0]
			} else {
				body["image"] = encoded
			}
		case "image_numbered":
			for i, val := range encoded {
				if i == 0 {
					body["image"] = val
				} else {
					body[fmt.Sprintf("image%d", i+1)] = val
				}
			}
		default:
			body[refField] = encoded
		}
	}
	if len(masks) > 0 {
		maskVal, err := encodeJSONMediaImageValue(ctx, d.ID(), media, masks[0])
		if err != nil {
			return nil, err
		}
		body["mask"] = maskVal
	}

	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, dialectInputError(d.ID(), "request", "marshal openai.images_json request", err)
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/images/generations")
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, "application/json", "application/json", "", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	return decodeOpenAIImageWireResponse(ctx, d, target, req, resp)
}

func encodeJSONMediaImageValue(ctx context.Context, dialectID string, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput) (string, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		// D-05: pure pass-through without ever performing HTTP GET/HEAD.
		return item.RemoteURL, nil
	}
	raw, err := media.Bytes(ctx, item)
	if err != nil {
		if diagErr, ok := aidiagnostic.FromError(err); ok {
			return "", diagErr
		}
		return "", dialectInputError(dialectID, string(item.Role), "read managed image input", err)
	}
	mimeType := FirstNonEmpty(strings.TrimSpace(item.MIMEType), "image/png")
	return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
}

// ---------------------------------------------------------------------------
// Shared OpenAI Images / Images-JSON response decoder
// ---------------------------------------------------------------------------

type openAIImageWireEntry struct {
	Index         *int            `json:"index,omitempty"`
	B64JSON       string          `json:"b64_json"`
	URL           string          `json:"url"`
	RevisedPrompt string          `json:"revised_prompt,omitempty"`
	Error         json.RawMessage `json:"error,omitempty"`
}

type openAISVGUsage struct {
	Model           string `json:"model"`
	InputTokens     *int64 `json:"input_tokens"`
	OutputTokens    *int64 `json:"output_tokens"`
	ReasoningTokens *int64 `json:"reasoning_tokens"`
	TotalTokens     *int64 `json:"total_tokens"`
}

type openAIImageWireEnvelope struct {
	Data     []openAIImageWireEntry `json:"data"`
	Images   []openAIImageWireEntry `json:"images"`
	SVGUsage *openAISVGUsage        `json:"svg_usage"`
	Usage    *struct {
		InputTokens  *int64 `json:"input_tokens"`
		OutputTokens *int64 `json:"output_tokens"`
		TotalTokens  *int64 `json:"total_tokens"`
	} `json:"usage"`
	Error json.RawMessage `json:"error,omitempty"`
}

// @nimi-authority: rule.nimi.runtime.ai-provider.openai-svg-author
func decodeOpenAIImageWireResponse(
	ctx context.Context,
	dialect BaseDialect,
	target DialectTarget,
	req *ImageRequest,
	resp *http.Response,
) (*MediaResult, error) {
	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectImageRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(dialect.ID(), "response", "failed reading image response body", err)
	}
	var env openAIImageWireEnvelope
	if err := json.Unmarshal(rawResp, &env); err != nil {
		return nil, dialectWireDecodeError(dialect.ID(), "response", "image response is not valid JSON", err)
	}
	if len(bytes.TrimSpace(env.Error)) > 0 && string(bytes.TrimSpace(env.Error)) != "null" {
		return nil, dialect.NormalizeError(http.StatusBadGateway, rawResp, resp.Header)
	}

	entries := env.Data
	if len(entries) == 0 && len(env.Images) > 0 {
		entries = env.Images
	}
	if len(entries) == 0 {
		return nil, dialectWireDecodeError(dialect.ID(), "data", "image response contained no output items", nil)
	}

	ordered, err := orderOpenAIImageEntries(dialect.ID(), entries)
	if err != nil {
		return nil, err
	}

	expectedFormat := normalizeImageFormatToken(req.OutputFormat)
	isOpenAIImages := dialect.ID() == DialectOpenAIImages
	isNativeSVG := isOpenAIImages && expectedFormat == "svg"
	isNativeGIF := isOpenAIImages && expectedFormat == "gif"

	var usage *runtimev1.UsageStats
	if env.Usage != nil {
		if (env.Usage.InputTokens != nil && *env.Usage.InputTokens < 0) ||
			(env.Usage.OutputTokens != nil && *env.Usage.OutputTokens < 0) ||
			(env.Usage.TotalTokens != nil && *env.Usage.TotalTokens < 0) {
			return nil, dialectWireDecodeError(dialect.ID(), "usage", "negative usage token count", nil)
		}
		if env.Usage.InputTokens != nil || env.Usage.OutputTokens != nil {
			usage = &runtimev1.UsageStats{}
			if env.Usage.InputTokens != nil {
				usage.InputTokens = *env.Usage.InputTokens
			}
			if env.Usage.OutputTokens != nil {
				usage.OutputTokens = *env.Usage.OutputTokens
			}
		}
	}

	authorModel := strings.TrimSpace(target.SVGAuthorModelID)
	var svgUsage *runtimev1.UsageStats
	if isNativeSVG {
		if usage != nil && (usage.InputTokens > 1<<50 || usage.OutputTokens > 1<<50) {
			return nil, dialectWireDecodeError(dialect.ID(), "usage", "image usage token count out of bounds", nil)
		}
		if env.SVGUsage != nil {
			if err := validateOpenAISVGUsage(dialect.ID(), env.SVGUsage, authorModel); err != nil {
				return nil, err
			}
			svgUsage = &runtimev1.UsageStats{
				InputTokens:           *env.SVGUsage.InputTokens,
				OutputTokens:          *env.SVGUsage.OutputTokens,
				ReasoningOutputTokens: *env.SVGUsage.ReasoningTokens,
			}
		}
	}

	if (isNativeSVG || isNativeGIF) && len(ordered) != 1 {
		return nil, dialectWireDecodeError(dialect.ID(), "data", fmt.Sprintf("openai.images %s output must contain exactly one item", expectedFormat), nil)
	}

	artifacts := make([]*runtimev1.ScenarioArtifact, 0, len(ordered))
	bodies := make(map[string]*MediaArtifactBody, len(ordered))

	for idx, item := range ordered {
		if len(bytes.TrimSpace(item.Error)) > 0 && string(bytes.TrimSpace(item.Error)) != "null" {
			return nil, dialect.NormalizeError(http.StatusBadGateway, item.Error, resp.Header)
		}

		var imageBytes []byte
		if b64 := strings.TrimSpace(item.B64JSON); b64 != "" {
			decoded, ok := DecodeBase64ArtifactPayload(b64)
			if !ok {
				return nil, dialectWireDecodeError(dialect.ID(), fmt.Sprintf("data[%d].b64_json", idx), "invalid base64 image payload", nil)
			}
			imageBytes = decoded
		} else if imgURL := strings.TrimSpace(item.URL); imgURL != "" {
			downloaded, dlErr := downloadDialectImageURL(ctx, dialect, target, imgURL)
			if dlErr != nil {
				return nil, dlErr
			}
			imageBytes = downloaded
		} else {
			return nil, dialectWireDecodeError(dialect.ID(), fmt.Sprintf("data[%d]", idx), "image item contains neither b64_json nor url", nil)
		}

		var (
			mimeType   string
			width      int32
			height     int32
			durationMs int64
			verifyErr  error
		)
		if isNativeGIF {
			width, height, durationMs, verifyErr = validateOpenAIAnimatedGIF(dialect.ID(), imageBytes, req.RenderOptions)
			mimeType = "image/gif"
		} else {
			mimeType, width, height, verifyErr = verifyDialectImageBytes(dialect.ID(), imageBytes, expectedFormat, maxDialectImageRespBytes, maxDialectImagePixels)
		}
		if verifyErr != nil {
			return nil, verifyErr
		}

		meta := map[string]any{
			"dialect": dialect.ID(),
			"index":   idx,
			"width":   width,
			"height":  height,
		}
		if durationMs > 0 {
			meta["duration_ms"] = durationMs
		}
		if isNativeSVG && env.SVGUsage != nil {
			meta["svg_usage"] = map[string]any{
				"model":            env.SVGUsage.Model,
				"input_tokens":     *env.SVGUsage.InputTokens,
				"output_tokens":    *env.SVGUsage.OutputTokens,
				"reasoning_tokens": *env.SVGUsage.ReasoningTokens,
				"total_tokens":     *env.SVGUsage.TotalTokens,
			}
		}
		if rp := strings.TrimSpace(item.RevisedPrompt); rp != "" {
			meta["revised_prompt"] = rp
		}
		art := BinaryArtifact(mimeType, imageBytes, meta)
		if isNativeSVG {
			art.ArtifactRole = runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY
		}
		art.Width = width
		art.Height = height
		art.DurationMs = durationMs
		artifacts = append(artifacts, art)
		bodies[art.ArtifactId] = &MediaArtifactBody{Bytes: append([]byte(nil), imageBytes...)}
	}

	if isNativeSVG {
		providerID := FirstNonEmpty(strings.TrimSpace(target.Provider), "openai")
		reportModelUsage(ctx, []*runtimev1.DesktopAIModelUsage{
			{Model: &runtimev1.DesktopAIExecutionModel{ProviderId: providerID, ModelId: target.ModelID, DisplayName: target.ModelID, Role: "image-render"}, Usage: usage},
			{Model: &runtimev1.DesktopAIExecutionModel{ProviderId: providerID, ModelId: authorModel, DisplayName: authorModel, Role: "svg-author"}, Usage: svgUsage},
		})
	}

	return &MediaResult{
		Artifacts:      artifacts,
		ArtifactBodies: bodies,
		Usage:          usage,
	}, nil
}

func validateOpenAISVGUsage(dialectID string, value *openAISVGUsage, authorModel string) error {
	if value == nil {
		return nil
	}
	if authorModel == "" || value.Model != authorModel {
		return dialectWireDecodeError(dialectID, "svg_usage.model", fmt.Sprintf("svg_usage model %q does not match configured author %q", value.Model, authorModel), nil)
	}
	if value.InputTokens == nil || value.OutputTokens == nil || value.ReasoningTokens == nil || value.TotalTokens == nil {
		return dialectWireDecodeError(dialectID, "svg_usage", "svg_usage requires input_tokens, output_tokens, reasoning_tokens, and total_tokens", nil)
	}
	if *value.InputTokens < 0 || *value.OutputTokens < 0 || *value.ReasoningTokens < 0 ||
		*value.ReasoningTokens > *value.OutputTokens ||
		*value.InputTokens > 1<<50 || *value.OutputTokens > 1<<50 ||
		*value.TotalTokens != *value.InputTokens+*value.OutputTokens {
		return dialectWireDecodeError(dialectID, "svg_usage", "svg_usage token counts are invalid or inconsistent", nil)
	}
	return nil
}

func validateOpenAIAnimatedGIF(dialectID string, data []byte, renderOptions map[string]string) (width int32, height int32, durationMs int64, err error) {
	count, err := boundedGIFFrameCount(data)
	if err != nil {
		return 0, 0, 0, dialectWireDecodeError(dialectID, "image", "invalid or oversized animated GIF output", err)
	}
	expectedFrames := 9
	if raw := strings.TrimSpace(renderOptions["frame_count"]); raw != "" {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil || parsed < 2 || parsed > 16 {
			return 0, 0, 0, dialectWireDecodeError(dialectID, "frame_count", "invalid expected GIF frame_count", parseErr)
		}
		expectedFrames = parsed
	}
	if count != expectedFrames {
		return 0, 0, 0, dialectWireDecodeError(dialectID, "image", fmt.Sprintf("animated GIF frame count %d does not match requested %d", count, expectedFrames), nil)
	}
	animation, err := gif.DecodeAll(bytes.NewReader(data))
	if err != nil || len(animation.Image) != count {
		return 0, 0, 0, dialectWireDecodeError(dialectID, "image", "failed decoding animated GIF output", err)
	}
	expectedDelayMs := 200
	if raw := strings.TrimSpace(renderOptions["frame_duration_ms"]); raw != "" {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil || parsed < 20 || parsed > 2000 {
			return 0, 0, 0, dialectWireDecodeError(dialectID, "frame_duration_ms", "invalid expected GIF frame_duration_ms", parseErr)
		}
		expectedDelayMs = parsed
	}
	expectedDelay := (expectedDelayMs + 5) / 10
	for _, actual := range animation.Delay {
		if actual != expectedDelay {
			return 0, 0, 0, dialectWireDecodeError(dialectID, "image", fmt.Sprintf("animated GIF frame delay %d0ms does not match requested %dms", actual, expectedDelayMs), nil)
		}
		durationMs += int64(actual) * 10
	}
	return int32(animation.Config.Width), int32(animation.Config.Height), durationMs, nil
}

// Check frame allocations before the standard GIF decoder allocates palettes
// and rasters. The canvas-times-frame bound also limits downstream compositing.
func boundedGIFFrameCount(data []byte) (int, error) {
	bad := fmt.Errorf("invalid or oversized GIF")
	if len(data) < 14 || len(data) > 32<<20 || (string(data[:6]) != "GIF89a" && string(data[:6]) != "GIF87a") {
		return 0, bad
	}
	width, height := int(binary.LittleEndian.Uint16(data[6:])), int(binary.LittleEndian.Uint16(data[8:]))
	if width == 0 || height == 0 {
		return 0, bad
	}
	pos := 13
	if data[10]&0x80 != 0 {
		pos += 3 * (1 << ((data[10] & 7) + 1))
	}
	blocks := func() bool {
		for pos < len(data) {
			n := int(data[pos])
			pos++
			if n == 0 {
				return true
			}
			if n > len(data)-pos {
				return false
			}
			pos += n
		}
		return false
	}
	count := 0
	for pos < len(data) {
		marker := data[pos]
		pos++
		switch marker {
		case 0x3b:
			if count < 2 || pos != len(data) {
				return 0, bad
			}
			return count, nil
		case 0x21:
			if pos >= len(data) {
				return 0, bad
			}
			pos++
			if !blocks() {
				return 0, bad
			}
		case 0x2c:
			if len(data)-pos < 9 {
				return 0, bad
			}
			left, top := int(binary.LittleEndian.Uint16(data[pos:])), int(binary.LittleEndian.Uint16(data[pos+2:]))
			w, h := int(binary.LittleEndian.Uint16(data[pos+4:])), int(binary.LittleEndian.Uint16(data[pos+6:]))
			packed := data[pos+8]
			pos += 9
			if w == 0 || h == 0 || left+w > width || top+h > height {
				return 0, bad
			}
			count++
			if count > 16 || int64(width)*int64(height)*int64(count) > 64<<20 {
				return 0, bad
			}
			if packed&0x80 != 0 {
				pos += 3 * (1 << ((packed & 7) + 1))
			}
			if pos >= len(data) {
				return 0, bad
			}
			pos++
			if !blocks() {
				return 0, bad
			}
		default:
			return 0, bad
		}
	}
	return 0, bad
}

func orderOpenAIImageEntries(dialectID string, entries []openAIImageWireEntry) ([]openAIImageWireEntry, error) {
	allIndexed := true
	anyIndexed := false
	for _, e := range entries {
		if e.Index != nil {
			anyIndexed = true
		} else {
			allIndexed = false
		}
	}
	if !anyIndexed {
		return entries, nil
	}
	if !allIndexed {
		return nil, dialectWireDecodeError(dialectID, "data", "inconsistent index fields in image response", nil)
	}
	ordered := make([]openAIImageWireEntry, len(entries))
	seen := make([]bool, len(entries))
	for _, e := range entries {
		idx := *e.Index
		if idx < 0 || idx >= len(entries) || seen[idx] {
			return nil, dialectWireDecodeError(dialectID, "data", "invalid or duplicate image output index", nil)
		}
		seen[idx] = true
		ordered[idx] = e
	}
	return ordered, nil
}
