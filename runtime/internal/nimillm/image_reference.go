package nimillm

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

// CapturedMediaReference contains owner-authorized execution material captured before
// Job publication. It is never an App input or a provider file handle.
// Persisted async Jobs hold private JobBodyStore custody metadata (JobBodyID +
// SHA256 + SizeBytes with empty Bytes); inline Bytes are used only at capture,
// immediate sync execution, and ephemeral dispatch materialization.
type CapturedMediaReference struct {
	ArtifactID string `json:"artifact_id"`
	JobBodyID  string `json:"job_body_id,omitempty"`
	MIMEType   string `json:"mime_type"`
	SHA256     string `json:"sha256"`
	SizeBytes  int64  `json:"size_bytes,omitempty"`
	Bytes      []byte `json:"bytes,omitempty"`
}

func (r CapturedMediaReference) HasJobBody() bool {
	return r.JobBodyID != ""
}

func (r CapturedMediaReference) EffectiveSizeBytes() int64 {
	if len(r.Bytes) > 0 {
		return int64(len(r.Bytes))
	}
	return r.SizeBytes
}

func IsLowerHexSHA256(digest string) bool {
	if len(digest) != 64 {
		return false
	}
	for i := 0; i < len(digest); i++ {
		c := digest[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

func validateCapturedMediaReferenceMetadata(reference *CapturedMediaReference, artifactID string, maxBytes int64) error {
	if reference == nil || artifactID == "" || reference.ArtifactID != artifactID ||
		reference.JobBodyID == "" || strings.TrimSpace(reference.JobBodyID) != reference.JobBodyID || len(reference.JobBodyID) > 160 ||
		len(reference.Bytes) != 0 || reference.SizeBytes <= 0 || !IsLowerHexSHA256(reference.SHA256) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if maxBytes <= 0 || maxBytes > 32<<20 {
		maxBytes = 32 << 20
	}
	if reference.SizeBytes > maxBytes {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	return nil
}

func isAllowedRasterMIMEType(mimeType string) bool {
	return mimeType == "image/png" || mimeType == "image/jpeg" || mimeType == "image/webp"
}

func isAllowedDecodedMediaImageMIME(mimeType string) bool {
	return mimeType == "image/png" || mimeType == "image/jpeg"
}

func (r CapturedMediaReference) DataURL() string {
	return "data:" + r.MIMEType + ";base64," + base64.StdEncoding.EncodeToString(r.Bytes)
}

type imageReferenceContextKey struct{}
type orderedImageReferencesContextKey struct{}

// WithOrderedImageReferences supplies the already frozen, owner-authorized job inputs.
func WithOrderedImageReferences(ctx context.Context, references []CapturedMediaReference) context.Context {
	if len(references) == 0 {
		return ctx
	}
	return context.WithValue(ctx, orderedImageReferencesContextKey{}, references)
}

const GeminiImagePayloadMaxBytes = 20_000_000

func geminiOwnedImageParts(spec *runtimev1.ImageGenerateScenarioSpec, references []CapturedMediaReference) ([]map[string]any, error) {
	ids := spec.GetReferenceImageArtifactIds()
	if len(ids) < 2 || len(ids) > 14 || len(ids) != len(references) || spec.GetReferenceImageArtifactId() != "" || len(spec.GetReferenceImages()) != 0 {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	parts := make([]map[string]any, 0, len(ids))
	remaining := GeminiImagePayloadMaxBytes
	for i, id := range ids {
		reference := &references[i]
		remaining -= base64.StdEncoding.EncodedLen(len(reference.Bytes))
		if remaining <= 0 {
			return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		if err := ValidateImageReference(reference, id); err != nil {
			return nil, err
		}
		parts = append(parts, geminiOwnedImagePart(reference))
	}
	return parts, nil
}

func ValidateGeminiOwnedImageSet(spec *runtimev1.ImageGenerateScenarioSpec, references []CapturedMediaReference) error {
	ids := spec.GetReferenceImageArtifactIds()
	if len(ids) < 2 || len(ids) > 14 || len(ids) != len(references) || spec.GetReferenceImageArtifactId() != "" || len(spec.GetReferenceImages()) != 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	jobBacked := 0
	for i := range references {
		if references[i].HasJobBody() {
			jobBacked++
		}
	}
	if jobBacked > 0 {
		if jobBacked != len(references) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		return validateGeminiOwnedImageSetMetadata(spec, references)
	}
	parts, err := geminiOwnedImageParts(spec, references)
	if err != nil {
		return err
	}
	payload, err := geminiImageGeneratePayload(spec, parts)
	if err != nil {
		return err
	}
	return validateGeminiImagePayloadSize(payload)
}

func validateGeminiOwnedImageSetMetadata(spec *runtimev1.ImageGenerateScenarioSpec, references []CapturedMediaReference) error {
	ids := spec.GetReferenceImageArtifactIds()
	const maxRawTotal = int64(GeminiImagePayloadMaxBytes / 4 * 3)
	remainingEncoded := GeminiImagePayloadMaxBytes
	var rawTotal int64
	placeholderParts := make([]map[string]any, 0, len(ids))
	for i, id := range ids {
		reference := &references[i]
		if err := validateCapturedMediaReferenceMetadata(reference, id, maxRawTotal); err != nil {
			return err
		}
		if !isAllowedDecodedMediaImageMIME(reference.MIMEType) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		rawTotal += reference.SizeBytes
		if rawTotal > maxRawTotal {
			return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		encodedLen := base64.StdEncoding.EncodedLen(int(reference.SizeBytes))
		remainingEncoded -= encodedLen
		if remainingEncoded <= 0 {
			return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		placeholderParts = append(placeholderParts, map[string]any{"inlineData": map[string]any{
			"mimeType": reference.MIMEType, "data": "",
		}})
	}
	payload, err := geminiImageGeneratePayload(spec, placeholderParts)
	if err != nil {
		return err
	}
	overhead, err := json.Marshal(payload)
	if err != nil || len(overhead)+(GeminiImagePayloadMaxBytes-remainingEncoded) > GeminiImagePayloadMaxBytes {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	return nil
}

func WithImageReference(ctx context.Context, reference *CapturedMediaReference) context.Context {
	if reference == nil {
		return ctx
	}
	copy := *reference
	copy.Bytes = bytes.Clone(reference.Bytes)
	return context.WithValue(ctx, imageReferenceContextKey{}, &copy)
}

// @nimi-authority: rule.nimi.runtime.ai-provider.gemini-owned-image-reference
func ValidateImageReference(reference *CapturedMediaReference, artifactID string) error {
	if err := validateCapturedMediaReferenceIdentity(reference, artifactID); err != nil {
		return err
	}
	_, format, valid := decodedMediaImageConfig(reference.Bytes)
	if !valid || reference.MIMEType != "image/"+format {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	}
	return nil
}

func validateCapturedMediaReferenceIdentity(reference *CapturedMediaReference, artifactID string) error {
	if reference == nil || artifactID == "" || reference.ArtifactID != artifactID || reference.JobBodyID != "" || len(reference.Bytes) == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if reference.SizeBytes != 0 && reference.SizeBytes != int64(len(reference.Bytes)) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if len(reference.Bytes) > 32<<20 {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	digest := sha256.Sum256(reference.Bytes)
	if reference.SHA256 != hex.EncodeToString(digest[:]) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	return nil
}

func geminiOwnedImagePart(reference *CapturedMediaReference) map[string]any {
	return map[string]any{"inlineData": map[string]any{
		"mimeType": reference.MIMEType, "data": base64.StdEncoding.EncodeToString(reference.Bytes),
	}}
}

func geminiImageGeneratePayload(spec *runtimev1.ImageGenerateScenarioSpec, references []map[string]any) (map[string]any, error) {
	config := map[string]any{"responseModalities": []string{"IMAGE"}}
	if ratio := strings.TrimSpace(spec.GetAspectRatio()); ratio != "" {
		config["imageConfig"] = map[string]any{"aspectRatio": ratio}
	}
	// Only the exact Nano Banana 2.1 Driver admits nonempty size on this path.
	if strings.TrimSpace(spec.GetSize()) != "" {
		size, err := capabilitydriver.GeminiNanoBanana21ImageSize(spec)
		if err != nil {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
		}
		imageConfig := map[string]any{"imageSize": size}
		ratio := strings.TrimSpace(spec.GetAspectRatio())
		if ratio != "" {
			imageConfig["aspectRatio"] = ratio
		}
		config["imageConfig"] = imageConfig
	}
	parts := append([]map[string]any{{"text": strings.TrimSpace(spec.GetPrompt())}}, references...)
	return map[string]any{"contents": []map[string]any{{"parts": parts}}, "generationConfig": config}, nil
}

func validateGeminiImagePayloadSize(payload map[string]any) error {
	raw, err := json.Marshal(payload)
	if err != nil || len(raw) > GeminiImagePayloadMaxBytes {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	return nil
}

// ValidateGeminiImageReferenceRequest applies the same serialization budget at
// admission and dispatch, without credentials, provider calls or artifact reads.
func ValidateGeminiImageReferenceRequest(spec *runtimev1.ImageGenerateScenarioSpec, reference *CapturedMediaReference) error {
	if spec == nil || len(spec.GetReferenceImages()) != 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if reference != nil && reference.HasJobBody() {
		const maxRaw = int64(GeminiImagePayloadMaxBytes / 4 * 3)
		if err := validateCapturedMediaReferenceMetadata(reference, spec.GetReferenceImageArtifactId(), maxRaw); err != nil {
			return err
		}
		if !isAllowedDecodedMediaImageMIME(reference.MIMEType) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		payload, err := geminiImageGeneratePayload(spec, []map[string]any{{"inlineData": map[string]any{"mimeType": reference.MIMEType, "data": ""}}})
		if err != nil {
			return err
		}
		overhead, err := json.Marshal(payload)
		if err != nil || len(overhead)+base64.StdEncoding.EncodedLen(int(reference.SizeBytes)) > GeminiImagePayloadMaxBytes {
			return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		return nil
	}
	if err := ValidateImageReference(reference, spec.GetReferenceImageArtifactId()); err != nil {
		return err
	}
	payload, err := geminiImageGeneratePayload(spec, []map[string]any{geminiOwnedImagePart(reference)})
	if err != nil {
		return err
	}
	return validateGeminiImagePayloadSize(payload)
}

func validateCloudImageReferenceMetadata(provider, model string, spec *runtimev1.ImageGenerateScenarioSpec, reference *CapturedMediaReference) error {
	id := spec.GetReferenceImageArtifactId()
	switch {
	case provider == "volcengine" && capabilitydriver.IsSeedreamImageModel(model):
		if err := validateCapturedMediaReferenceMetadata(reference, id, 30_000_000); err != nil {
			return err
		}
		if !isAllowedRasterMIMEType(reference.MIMEType) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		return nil
	case provider == "openrouter" && capabilitydriver.IsOpenRouterImageModel(model),
		provider == "xai" && model == capabilitydriver.XAIImage2Model,
		provider == "stability" && capabilitydriver.StabilityImageReferenceSupported(model),
		provider == "luma" && capabilitydriver.IsLumaUniImageModel(model),
		capabilitydriver.SupportsGPTImageOwnedInputs(provider, model),
		provider == "flux" && capabilitydriver.IsFlux3ImageModel(model) && spec != nil && len(spec.GetReferenceImages()) == 0:
		if err := validateCapturedMediaReferenceMetadata(reference, id, 32<<20); err != nil {
			return err
		}
		if !isAllowedRasterMIMEType(reference.MIMEType) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		return nil
	case provider == "kling" && capabilitydriver.IsKlingImageModel(model):
		if err := validateCapturedMediaReferenceMetadata(reference, id, 10_000_000); err != nil {
			return err
		}
		if reference.MIMEType != "image/png" && reference.MIMEType != "image/jpeg" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		return nil
	case provider == "siliconflow" && model == capabilitydriver.SiliconFlowImageEditModel:
		if err := validateCapturedMediaReferenceMetadata(reference, id, 32<<20); err != nil {
			return err
		}
		if reference.MIMEType != "image/png" && reference.MIMEType != "image/jpeg" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		return nil
	case provider == "ideogram" && model == capabilitydriver.Ideogram45Model:
		if err := validateCapturedMediaReferenceMetadata(reference, id, 25_000_000); err != nil {
			return err
		}
		if !isAllowedRasterMIMEType(reference.MIMEType) {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		return nil
	case provider == "gemini":
		return ValidateGeminiImageReferenceRequest(spec, reference)
	default:
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
	}
}

func ValidateCloudImageReferenceRequest(provider, model string, spec *runtimev1.ImageGenerateScenarioSpec, reference *CapturedMediaReference) error {
	if reference != nil && reference.HasJobBody() {
		return validateCloudImageReferenceMetadata(provider, model, spec, reference)
	}
	if provider == "volcengine" && capabilitydriver.IsSeedreamImageModel(model) {
		if reference == nil || len(reference.Bytes) > 30_000_000 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if err := validateCapturedRasterReference(reference, spec.GetReferenceImageArtifactId(), 36_000_000, 24000); err != nil {
			return err
		}
		c, _, _ := image.DecodeConfig(bytes.NewReader(reference.Bytes))
		if c.Width <= 14 || c.Height <= 14 || c.Width > 16*c.Height || c.Height > 16*c.Width {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		return nil
	}
	if provider == "openrouter" && capabilitydriver.IsOpenRouterImageModel(model) {
		return validateCapturedRasterReference(reference, spec.GetReferenceImageArtifactId(), 16<<20, 8000)
	}
	if provider == "xai" && model == capabilitydriver.XAIImage2Model {
		return validateCapturedXAIImage(reference, spec.GetReferenceImageArtifactId())
	}
	if provider == "stability" && capabilitydriver.StabilityImageReferenceSupported(model) {
		if err := validateCapturedRasterReference(reference, spec.GetReferenceImageArtifactId(), 16384*16384, 16384); err != nil {
			return err
		}
		geometry, _, _ := image.DecodeConfig(bytes.NewReader(reference.Bytes))
		if geometry.Width < 64 || geometry.Height < 64 {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		return nil
	}
	if provider == "luma" && capabilitydriver.IsLumaUniImageModel(model) {
		return validateCapturedRasterReference(reference, spec.GetReferenceImageArtifactId(), 16<<20, 8000)
	}
	if provider == "kling" && capabilitydriver.IsKlingImageModel(model) {
		return validateKlingOwnedRaster(reference, spec.GetReferenceImageArtifactId(), 10_000_000)
	}
	if provider == "siliconflow" && model == capabilitydriver.SiliconFlowImageEditModel {
		if reference == nil || reference.MIMEType != "image/png" && reference.MIMEType != "image/jpeg" {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
		}
		return validateCapturedRasterReference(reference, spec.GetReferenceImageArtifactId(), 16<<20, 8000)
	}
	if provider == "ideogram" && model == capabilitydriver.Ideogram45Model {
		return ValidateIdeogram45OwnedSource(spec, reference)
	}
	if capabilitydriver.SupportsGPTImageOwnedInputs(provider, model) {
		if err := validateCapturedMediaReferenceIdentity(reference, spec.GetReferenceImageArtifactId()); err != nil {
			return err
		}
		_, err := validateOpenAIInputImage(reference.Bytes, reference.MIMEType)
		return err
	}
	if provider == "gemini" {
		return ValidateGeminiImageReferenceRequest(spec, reference)
	}
	if provider == "flux" && capabilitydriver.IsFlux3ImageModel(model) && spec != nil && len(spec.GetReferenceImages()) == 0 {
		return validateFlux3Reference(reference, spec.GetReferenceImageArtifactId())
	}
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED)
}

func validateCapturedXAIImage(reference *CapturedMediaReference, id string) error {
	if err := validateCapturedMediaReferenceIdentity(reference, id); err != nil {
		return err
	}
	geometry, format, err := image.DecodeConfig(bytes.NewReader(reference.Bytes))
	if err != nil || geometry.Width <= 0 || geometry.Height <= 0 || (format != "png" && format != "jpeg" && format != "webp") || reference.MIMEType != "image/"+format {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	}
	return nil
}

func validateKlingOwnedRaster(reference *CapturedMediaReference, id string, byteLimit int) error {
	if reference == nil || reference.MIMEType != "image/png" && reference.MIMEType != "image/jpeg" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	}
	if len(reference.Bytes) > byteLimit {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	if err := validateCapturedRasterReference(reference, id, 16<<20, 8000); err != nil {
		return err
	}
	c, _, _ := image.DecodeConfig(bytes.NewReader(reference.Bytes))
	if c.Width < 300 || c.Height < 300 || c.Width*2 > c.Height*5 || c.Height*2 > c.Width*5 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	return nil
}

// Reviewed raster callers choose finite decoder geometry without changing custody.
func validateCapturedRasterReference(reference *CapturedMediaReference, id string, maxPixels int64, maxSide int) error {
	if err := validateCapturedMediaReferenceIdentity(reference, id); err != nil {
		return err
	}
	c, format, err := image.DecodeConfig(bytes.NewReader(reference.Bytes))
	invalid := grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	if err != nil || (format != "png" && format != "jpeg" && format != "webp") || reference.MIMEType != "image/"+format || c.Width <= 0 || c.Height <= 0 || c.Width > maxSide || c.Height > maxSide || int64(c.Width)*int64(c.Height) > maxPixels {
		return invalid
	}
	if _, _, err = image.Decode(bytes.NewReader(reference.Bytes)); err != nil {
		return invalid
	}
	return nil
}
