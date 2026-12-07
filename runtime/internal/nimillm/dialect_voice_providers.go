package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"time"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var (
	_ VoiceDialect = (*ElevenLabsVoiceDialect)(nil)
	_ VoiceDialect = (*FishAudioVoiceDialect)(nil)
	_ VoiceDialect = (*MistralVoiceDialect)(nil)
	_ VoiceDialect = (*GeminiVoiceDialect)(nil)
	_ VoiceDialect = (*StepFunVoiceDialect)(nil)
	_ VoiceDialect = (*MiMoVoiceDialect)(nil)
)

func isNotFoundDialectError(err error) bool {
	if diagErr, ok := aidiagnostic.FromError(err); ok {
		return diagErr.GRPCStatus().Code() == codes.NotFound
	}
	return false
}

func voiceAssetNotFoundDialectError(dialectID string) *aidiagnostic.Error {
	return aidiagnostic.New(
		codes.NotFound,
		runtimev1.ReasonCode_AI_VOICE_ASSET_NOT_FOUND,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.UpstreamOrEngine,
			Dialect:   dialectID,
			Retryable: false,
		},
		"voice asset not found",
	)
}

// ---------------------------------------------------------------------------
// 1. ElevenLabsVoiceDialect ("elevenlabs.voice")
// ---------------------------------------------------------------------------

// ElevenLabsVoiceDialect implements VoiceDialect for ElevenLabs instant voice
// cloning (/v1/voices/add), two-phase voice design (/v1/text-to-voice/design ->
// /v1/text-to-voice), inspect (GET /v1/voices/{id}), and delete (DELETE /v1/voices/{id}).
type ElevenLabsVoiceDialect struct{}

// NewElevenLabsVoiceDialect constructs an ElevenLabsVoiceDialect.
func NewElevenLabsVoiceDialect() *ElevenLabsVoiceDialect {
	return &ElevenLabsVoiceDialect{}
}

func (d *ElevenLabsVoiceDialect) ID() string         { return DialectElevenLabsVoice }
func (d *ElevenLabsVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *ElevenLabsVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                 VoiceHandleLifetimePersistent,
		SupportsInspect:          true,
		SupportsDelete:           true,
		DeleteIdempotentNotFound: true,
		SupportsReferenceAudio:   true,
		SupportsTextDescription:  true,
	}
}

func (d *ElevenLabsVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         0,
				MaxItems:         1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/flac", "audio/mp4", "audio/m4a"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"workflow_kind": true,
			"display_name":  true,
			"description":   true,
			"preview_text":  true,
		},
	}
}

func (d *ElevenLabsVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *ElevenLabsVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectElevenLabsVoice, status, body, hdr)
}

func (d *ElevenLabsVoiceDialect) CreateVoice(
	ctx context.Context,
	target DialectTarget,
	req *VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
) (*VoiceCreateResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "voice create request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}

	name := strings.TrimSpace(FirstNonEmpty(req.DisplayName, "nimi_voice"))

	switch req.WorkflowKind {
	case VoiceWorkflowReferenceAudio:
		refs := orderedMediaByRole(media, mediacustody.RoleReference)
		if len(refs) == 0 {
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleReference), "elevenlabs.voice reference_audio requires reference audio", nil)
		}
		audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, refs[0])
		if err != nil {
			return nil, err
		}
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		if err := writer.WriteField("name", name); err != nil {
			return nil, dialectInputError(d.ID(), "display_name", "write multipart name", err)
		}
		if err := writer.WriteField("remove_background_noise", "false"); err != nil {
			return nil, dialectInputError(d.ID(), "request", "write multipart remove_background_noise", err)
		}
		part, err := writer.CreateFormFile("files", audioFilenameForMIME("reference", audioMIME))
		if err != nil {
			return nil, dialectInputError(d.ID(), "files", "create multipart files part", err)
		}
		if _, err := part.Write(audioBytes); err != nil {
			return nil, dialectInputError(d.ID(), "files", "write multipart audio bytes", err)
		}
		if err := writer.Close(); err != nil {
			return nil, dialectInputError(d.ID(), "request", "close multipart writer", err)
		}

		targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/voices/add")
		if err != nil {
			return nil, err
		}
		resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), "application/json", "xi-api-key", &buf)
		if err != nil {
			return nil, err
		}
		defer func() { _ = resp.Body.Close() }()
		rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
		if err != nil {
			return nil, dialectWireDecodeError(d.ID(), "response", "failed reading elevenlabs.voice response", err)
		}
		var respBody map[string]any
		if err := json.Unmarshal(rawResp, &respBody); err != nil {
			return nil, dialectWireDecodeError(d.ID(), "response", "elevenlabs.voice response is not valid JSON", err)
		}
		voiceRef := strings.TrimSpace(FirstNonEmpty(ValueAsString(respBody["voice_id"]), ValueAsString(respBody["id"])))
		if voiceRef == "" {
			return nil, dialectWireDecodeError(d.ID(), "voice_id", "elevenlabs.voice response missing voice_id", nil)
		}
		return &VoiceCreateResult{
			ProviderVoiceRef: voiceRef,
			ProviderJobID:    dialectTraceID(resp.Header),
			Metadata: map[string]string{
				"provider":      "elevenlabs",
				"workflow_kind": string(req.WorkflowKind),
			},
		}, nil

	case VoiceWorkflowTextDescription:
		desc := strings.TrimSpace(req.Description)
		if desc == "" {
			return nil, dialectInputError(d.ID(), "description", "elevenlabs.voice text_description requires description", nil)
		}
		previewText := strings.TrimSpace(FirstNonEmpty(req.PreviewText, desc))

		designURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/text-to-voice/design")
		if err != nil {
			return nil, err
		}
		var designResp map[string]any
		hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, designURL, "xi-api-key", map[string]any{
			"voice_description": desc,
			"text":              previewText,
		}, &designResp)
		if err != nil {
			return nil, err
		}
		previewID := strings.TrimSpace(extractPreviewIDFromVoiceWorkflowResponse(designResp))
		if previewID == "" {
			voiceRef := strings.TrimSpace(FirstNonEmpty(ValueAsString(designResp["voice_id"]), ValueAsString(designResp["id"])))
			if voiceRef == "" {
				return nil, dialectWireDecodeError(d.ID(), "generated_voice_id", "elevenlabs.voice design response missing generated_voice_id", nil)
			}
			return &VoiceCreateResult{
				ProviderVoiceRef: voiceRef,
				ProviderJobID:    dialectTraceID(hdr),
				Metadata: map[string]string{
					"provider":      "elevenlabs",
					"workflow_kind": string(req.WorkflowKind),
				},
			}, nil
		}

		createURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/text-to-voice")
		if err != nil {
			return nil, err
		}
		var createResp map[string]any
		hdr2, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, createURL, "xi-api-key", map[string]any{
			"generated_voice_id": previewID,
			"voice_name":         name,
			"voice_description":  desc,
		}, &createResp)
		if err != nil {
			return nil, err
		}
		voiceRef := strings.TrimSpace(FirstNonEmpty(ValueAsString(createResp["voice_id"]), ValueAsString(createResp["id"])))
		if voiceRef == "" {
			return nil, dialectWireDecodeError(d.ID(), "voice_id", "elevenlabs.voice create response missing voice_id", nil)
		}
		return &VoiceCreateResult{
			ProviderVoiceRef: voiceRef,
			ProviderJobID:    dialectTraceID(hdr2),
			Metadata: map[string]string{
				"provider":           "elevenlabs",
				"workflow_kind":      string(req.WorkflowKind),
				"generated_voice_id": previewID,
			},
		}, nil

	default:
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, fmt.Sprintf("elevenlabs.voice does not support workflow_kind %q", req.WorkflowKind))
	}
}

func (d *ElevenLabsVoiceDialect) InspectVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) (*VoiceInspectResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if voiceRef == "" {
		return nil, dialectInputError(d.ID(), "provider_voice_ref", "provider_voice_ref is required", nil)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/voices/"+url.PathEscape(voiceRef))
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodGet, targetURL, "xi-api-key", nil, &respBody)
	if err != nil {
		if isNotFoundDialectError(err) {
			return nil, voiceAssetNotFoundDialectError(d.ID())
		}
		return nil, err
	}
	id := strings.TrimSpace(FirstNonEmpty(ValueAsString(respBody["voice_id"]), ValueAsString(respBody["id"]), voiceRef))
	return &VoiceInspectResult{
		ProviderVoiceRef: id,
		State:            "ready",
		DisplayName:      strings.TrimSpace(ValueAsString(respBody["name"])),
		Metadata:         map[string]string{"provider": "elevenlabs"},
	}, nil
}

func (d *ElevenLabsVoiceDialect) DeleteVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) error {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if voiceRef == "" {
		return dialectInputError(d.ID(), "provider_voice_ref", "provider_voice_ref is required", nil)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/v1/voices/"+url.PathEscape(voiceRef))
	if err != nil {
		return err
	}
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodDelete, targetURL, "xi-api-key", nil, nil)
	if isNotFoundDialectError(err) {
		return nil
	}
	return err
}

// ---------------------------------------------------------------------------
// 2. FishAudioVoiceDialect ("fish_audio.voice")
// ---------------------------------------------------------------------------

// FishAudioVoiceDialect implements VoiceDialect for Fish Audio voice cloning
// (POST /model multipart, GET /model/{id}, DELETE /model/{id}).
type FishAudioVoiceDialect struct{}

// NewFishAudioVoiceDialect constructs a FishAudioVoiceDialect.
func NewFishAudioVoiceDialect() *FishAudioVoiceDialect {
	return &FishAudioVoiceDialect{}
}

func (d *FishAudioVoiceDialect) ID() string         { return DialectFishAudioVoice }
func (d *FishAudioVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *FishAudioVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                 VoiceHandleLifetimePersistent,
		SupportsInspect:          true,
		SupportsDelete:           true,
		DeleteIdempotentNotFound: true,
		SupportsReferenceAudio:   true,
		SupportsTextDescription:  false,
	}
}

func (d *FishAudioVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/flac", "audio/mp4", "audio/m4a"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"workflow_kind": true,
			"display_name":  true,
		},
	}
}

func (d *FishAudioVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *FishAudioVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectFishAudioVoice, status, body, hdr)
}

func (d *FishAudioVoiceDialect) CreateVoice(
	ctx context.Context,
	target DialectTarget,
	req *VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
) (*VoiceCreateResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "voice create request is required", nil)
	}
	if req.WorkflowKind != VoiceWorkflowReferenceAudio {
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, "fish_audio.voice only supports reference_audio workflow")
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(refs) == 0 {
		return nil, dialectInputError(d.ID(), string(mediacustody.RoleReference), "fish_audio.voice requires reference audio", nil)
	}
	audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, refs[0])
	if err != nil {
		return nil, err
	}

	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	if err := writer.WriteField("title", strings.TrimSpace(FirstNonEmpty(req.DisplayName, "nimi_voice"))); err != nil {
		return nil, dialectInputError(d.ID(), "display_name", "write multipart title", err)
	}
	if vis := strings.TrimSpace(req.Options["visibility"]); vis != "" {
		_ = writer.WriteField("visibility", vis)
	}
	if mode := strings.TrimSpace(req.Options["train_mode"]); mode != "" {
		_ = writer.WriteField("train_mode", mode)
	}
	part, err := writer.CreateFormFile("voices", audioFilenameForMIME("reference", audioMIME))
	if err != nil {
		return nil, dialectInputError(d.ID(), "voices", "create multipart voices part", err)
	}
	if _, err := part.Write(audioBytes); err != nil {
		return nil, dialectInputError(d.ID(), "voices", "write multipart voices bytes", err)
	}
	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "request", "close multipart writer", err)
	}

	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/model")
	if err != nil {
		return nil, err
	}
	resp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, targetURL, writer.FormDataContentType(), "application/json", "", &buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	rawResp, err := readLimitedResponseBody(resp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "failed reading fish_audio.voice response", err)
	}
	var respBody map[string]any
	if err := json.Unmarshal(rawResp, &respBody); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "response", "fish_audio.voice response is not valid JSON", err)
	}
	voiceRef := extractFishAudioModelID(respBody)
	if voiceRef == "" {
		return nil, dialectWireDecodeError(d.ID(), "_id", "fish_audio.voice response missing model id", nil)
	}
	return &VoiceCreateResult{
		ProviderVoiceRef: voiceRef,
		ProviderJobID:    dialectTraceID(resp.Header),
		Metadata: map[string]string{
			"provider":      "fish_audio",
			"workflow_kind": string(req.WorkflowKind),
		},
	}, nil
}

func (d *FishAudioVoiceDialect) InspectVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) (*VoiceInspectResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if voiceRef == "" {
		return nil, dialectInputError(d.ID(), "provider_voice_ref", "provider_voice_ref is required", nil)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/model/"+url.PathEscape(voiceRef))
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodGet, targetURL, "", nil, &respBody)
	if err != nil {
		if isNotFoundDialectError(err) {
			return nil, voiceAssetNotFoundDialectError(d.ID())
		}
		return nil, err
	}
	return &VoiceInspectResult{
		ProviderVoiceRef: FirstNonEmpty(extractFishAudioModelID(respBody), voiceRef),
		State:            strings.ToLower(FirstNonEmpty(strings.TrimSpace(ValueAsString(respBody["state"])), "ready")),
		DisplayName:      strings.TrimSpace(ValueAsString(respBody["title"])),
		Metadata:         map[string]string{"provider": "fish_audio"},
	}, nil
}

func (d *FishAudioVoiceDialect) DeleteVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) error {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if voiceRef == "" {
		return dialectInputError(d.ID(), "provider_voice_ref", "provider_voice_ref is required", nil)
	}
	targetURL, err := resolveDialectEndpointURL(d.ID(), target, "/model/"+url.PathEscape(voiceRef))
	if err != nil {
		return err
	}
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodDelete, targetURL, "", nil, nil)
	if isNotFoundDialectError(err) {
		return nil
	}
	return err
}

// ---------------------------------------------------------------------------
// 3. MistralVoiceDialect ("mistral.voice")
// ---------------------------------------------------------------------------

// MistralVoiceDialect implements VoiceDialect for Mistral stored custom voices
// (POST/GET/DELETE /v1/audio/voices).
type MistralVoiceDialect struct{}

// NewMistralVoiceDialect constructs a MistralVoiceDialect.
func NewMistralVoiceDialect() *MistralVoiceDialect {
	return &MistralVoiceDialect{}
}

func (d *MistralVoiceDialect) ID() string         { return DialectMistralVoice }
func (d *MistralVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *MistralVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                 VoiceHandleLifetimePersistent,
		SupportsInspect:          true,
		SupportsDelete:           true,
		DeleteIdempotentNotFound: true,
		SupportsReferenceAudio:   true,
		SupportsTextDescription:  false,
	}
}

func (d *MistralVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"workflow_kind": true,
			"display_name":  true,
			"language":      true,
		},
	}
}

func (d *MistralVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *MistralVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMistralVoice, status, body, hdr)
}

func (d *MistralVoiceDialect) CreateVoice(
	ctx context.Context,
	target DialectTarget,
	req *VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
) (*VoiceCreateResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "voice create request is required", nil)
	}
	if req.WorkflowKind != VoiceWorkflowReferenceAudio {
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, "mistral.voice only supports reference_audio workflow")
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(refs) == 0 {
		return nil, dialectInputError(d.ID(), string(mediacustody.RoleReference), "mistral.voice requires reference audio", nil)
	}
	audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, refs[0])
	if err != nil {
		return nil, err
	}
	payload := map[string]any{
		"name":            strings.TrimSpace(FirstNonEmpty(req.DisplayName, "nimi_voice")),
		"sample_audio":    base64.StdEncoding.EncodeToString(audioBytes),
		"sample_filename": audioFilenameForMIME("voice", audioMIME),
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		payload["languages"] = []string{lang}
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/audio/voices")
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		return nil, err
	}
	id, err := validateMistralDialectVoiceResponse(d.ID(), respBody, "")
	if err != nil {
		return nil, err
	}
	return &VoiceCreateResult{
		ProviderVoiceRef: id,
		ProviderJobID:    dialectTraceID(hdr),
		Metadata: map[string]string{
			"provider":      "mistral",
			"workflow_kind": string(req.WorkflowKind),
		},
	}, nil
}

func validateMistralDialectVoiceResponse(dialectID string, respBody map[string]any, expectedID string) (string, error) {
	id := strings.TrimSpace(ValueAsString(respBody["id"]))
	if id == "" || (expectedID != "" && id != expectedID) || ValueAsString(respBody["type"]) != "custom" {
		return "", dialectWireDecodeError(dialectID, "id", "mistral.voice response missing valid custom voice id", nil)
	}
	if createdAt := strings.TrimSpace(ValueAsString(respBody["created_at"])); createdAt != "" {
		if _, err := time.Parse(time.RFC3339Nano, createdAt); err != nil {
			return "", dialectWireDecodeError(dialectID, "created_at", "mistral.voice response has invalid created_at timestamp", err)
		}
	}
	return id, nil
}

func (d *MistralVoiceDialect) InspectVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) (*VoiceInspectResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if voiceRef == "" {
		return nil, dialectInputError(d.ID(), "provider_voice_ref", "provider_voice_ref is required", nil)
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/audio/voices/"+url.PathEscape(voiceRef))
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodGet, targetURL, "", nil, &respBody)
	if err != nil {
		if isNotFoundDialectError(err) {
			return nil, voiceAssetNotFoundDialectError(d.ID())
		}
		return nil, err
	}
	id, err := validateMistralDialectVoiceResponse(d.ID(), respBody, voiceRef)
	if err != nil {
		return nil, err
	}
	return &VoiceInspectResult{
		ProviderVoiceRef: id,
		State:            "ready",
		DisplayName:      strings.TrimSpace(ValueAsString(respBody["name"])),
		Metadata:         map[string]string{"provider": "mistral"},
	}, nil
}

func (d *MistralVoiceDialect) DeleteVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) error {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if voiceRef == "" {
		return dialectInputError(d.ID(), "provider_voice_ref", "provider_voice_ref is required", nil)
	}
	targetURL, err := resolveOpenAIDialectURL(d.ID(), target, "/audio/voices/"+url.PathEscape(voiceRef))
	if err != nil {
		return err
	}
	var respBody map[string]any
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodDelete, targetURL, "", nil, &respBody)
	if isNotFoundDialectError(err) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = validateMistralDialectVoiceResponse(d.ID(), respBody, voiceRef)
	return err
}

// ---------------------------------------------------------------------------
// 4. GeminiVoiceDialect ("gemini.voice")
// ---------------------------------------------------------------------------

// GeminiVoiceDialect implements VoiceDialect for Google Gemini prompted stored
// voices (POST/GET/DELETE /v1beta/voices with x-goog-api-key).
type GeminiVoiceDialect struct{}

// NewGeminiVoiceDialect constructs a GeminiVoiceDialect.
func NewGeminiVoiceDialect() *GeminiVoiceDialect {
	return &GeminiVoiceDialect{}
}

func (d *GeminiVoiceDialect) ID() string         { return DialectGeminiVoice }
func (d *GeminiVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *GeminiVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                 VoiceHandleLifetimeEphemeral,
		SupportsInspect:          true,
		SupportsDelete:           true,
		DeleteIdempotentNotFound: true,
		SupportsReferenceAudio:   false,
		SupportsTextDescription:  true,
	}
}

func (d *GeminiVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedFields: map[string]bool{
			"workflow_kind": true,
			"display_name":  true,
			"description":   true,
			"language":      true,
		},
	}
}

func (d *GeminiVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), mediacustody.DefaultMaxTotalBytes)
}

func (d *GeminiVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectGeminiVoice, status, body, hdr)
}

func resolveGeminiDialectVoicesURL(dialectID string, target DialectTarget, suffix string) (string, error) {
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return resolveDialectEndpointURL(dialectID, target, strings.TrimSpace(target.Quirks.PathOverride)+suffix)
	}
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	if base == "" {
		return "", dialectConfigError(dialectID, "endpoint", "endpoint is required", ErrInvalidDialectTarget)
	}
	geminiBase := resolveGeminiNativeBaseURL(base)
	if geminiBase == "" {
		geminiBase = base
	}
	return JoinURL(geminiBase, "/voices"+suffix), nil
}

func (d *GeminiVoiceDialect) CreateVoice(
	ctx context.Context,
	target DialectTarget,
	req *VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
) (*VoiceCreateResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "voice create request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	if req.WorkflowKind != VoiceWorkflowTextDescription {
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, "gemini.voice only supports text_description workflow")
	}
	desc := strings.TrimSpace(req.Description)
	if desc == "" {
		return nil, dialectInputError(d.ID(), "description", "gemini.voice requires description", nil)
	}
	voice := map[string]any{
		"model":    wireModelID(target),
		"type":     "prompted",
		"prompted": map[string]any{"input": desc},
	}
	if name := strings.TrimSpace(req.DisplayName); name != "" {
		voice["display_name"] = name
	}
	if lang := strings.TrimSpace(req.Language); lang != "" {
		voice["language_code"] = lang
	}

	targetURL, err := resolveGeminiDialectVoicesURL(d.ID(), target, "")
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "x-goog-api-key", map[string]any{
		"store": true,
		"voice": voice,
	}, &respBody)
	if err != nil {
		return nil, err
	}
	return d.decodeStoredVoiceCreate(ctx, respBody, dialectTraceID(hdr))
}

func (d *GeminiVoiceDialect) decodeStoredVoiceCreate(ctx context.Context, respBody map[string]any, traceID string) (*VoiceCreateResult, error) {
	id := strings.TrimSpace(ValueAsString(respBody["id"]))
	if !geminiStoredVoiceIDValid(id) {
		return nil, dialectWireDecodeError(d.ID(), "id", "gemini.voice returned invalid voice handle id", nil)
	}
	known := &VoiceCreateResult{ProviderVoiceRef: id}
	if ValueAsString(respBody["type"]) != "prompted" {
		return known, dialectWireDecodeError(d.ID(), "type", "gemini.voice response type must be prompted", nil)
	}
	expires, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(ValueAsString(respBody["expire_time"])))
	if err != nil || expires.IsZero() {
		return known, dialectWireDecodeError(d.ID(), "expire_time", "gemini.voice response missing valid expire_time", err)
	}
	out := &VoiceCreateResult{
		ProviderVoiceRef: id,
		ProviderJobID:    traceID,
		ExpiresAt:        expires.UTC(),
		Metadata: map[string]string{
			"provider":      "gemini",
			"workflow_kind": string(VoiceWorkflowTextDescription),
		},
	}
	if u, uErr := geminiInteractionUsage(respBody["usage"]); uErr == nil && u != nil {
		out.Usage = u
	}
	if sample, ok := respBody["sample_audio"].(map[string]any); ok {
		encoded := strings.TrimSpace(ValueAsString(sample["data"]))
		if encoded == "" {
			return known, dialectWireDecodeError(d.ID(), "sample_audio", "gemini.voice sample_audio data is empty", nil)
		}
		audio, decErr := base64.StdEncoding.DecodeString(encoded)
		if decErr != nil || len(audio) == 0 {
			return known, dialectWireDecodeError(d.ID(), "sample_audio", "gemini.voice sample_audio base64 decode failed", decErr)
		}
		mimeType, _, _, _, valErr := validateDialectSpeechAudio(ctx, d.ID(), audio, "wav", 0)
		if valErr != nil {
			return known, valErr
		}
		out.PreviewAudio = audio
		out.PreviewMIME = mimeType
	}
	return out, nil
}

func (d *GeminiVoiceDialect) InspectVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) (*VoiceInspectResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if !geminiStoredVoiceIDValid(voiceRef) {
		return nil, dialectInputError(d.ID(), "provider_voice_ref", "invalid gemini voice handle id", nil)
	}
	targetURL, err := resolveGeminiDialectVoicesURL(d.ID(), target, "/"+url.PathEscape(voiceRef))
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodGet, targetURL, "x-goog-api-key", nil, &respBody)
	if err != nil {
		if isNotFoundDialectError(err) {
			return nil, voiceAssetNotFoundDialectError(d.ID())
		}
		return nil, err
	}
	id := strings.TrimSpace(ValueAsString(respBody["id"]))
	if id != voiceRef {
		return nil, dialectWireDecodeError(d.ID(), "id", "gemini.voice inspect returned mismatched id", nil)
	}
	expires, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(ValueAsString(respBody["expire_time"])))
	if err != nil || expires.IsZero() {
		return nil, dialectWireDecodeError(d.ID(), "expire_time", "gemini.voice inspect missing valid expire_time", err)
	}
	return &VoiceInspectResult{
		ProviderVoiceRef: id,
		State:            "ready",
		DisplayName:      strings.TrimSpace(ValueAsString(respBody["display_name"])),
		ExpiresAt:        expires.UTC(),
		Metadata:         map[string]string{"provider": "gemini"},
	}, nil
}

func (d *GeminiVoiceDialect) DeleteVoice(
	ctx context.Context,
	target DialectTarget,
	providerVoiceRef string,
) error {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return err
	}
	voiceRef := strings.TrimSpace(providerVoiceRef)
	if !geminiStoredVoiceIDValid(voiceRef) {
		return dialectInputError(d.ID(), "provider_voice_ref", "invalid gemini voice handle id", nil)
	}
	targetURL, err := resolveGeminiDialectVoicesURL(d.ID(), target, "/"+url.PathEscape(voiceRef))
	if err != nil {
		return err
	}
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodDelete, targetURL, "x-goog-api-key", nil, nil)
	if isNotFoundDialectError(err) {
		return nil
	}
	return err
}

// ---------------------------------------------------------------------------
// 5. StepFunVoiceDialect ("stepfun.voice")
// ---------------------------------------------------------------------------

// StepFunVoiceDialect implements VoiceDialect for StepFun two-step voice
// cloning (POST /files multipart upload -> POST /audio/voices JSON).
type StepFunVoiceDialect struct{}

// NewStepFunVoiceDialect constructs a StepFunVoiceDialect.
func NewStepFunVoiceDialect() *StepFunVoiceDialect {
	return &StepFunVoiceDialect{}
}

func (d *StepFunVoiceDialect) ID() string         { return DialectStepFunVoice }
func (d *StepFunVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *StepFunVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                VoiceHandleLifetimePersistent,
		SupportsInspect:         false,
		SupportsDelete:          false,
		SupportsReferenceAudio:  true,
		SupportsTextDescription: false,
	}
}

func (d *StepFunVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         1,
				MaxItems:         1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"workflow_kind":             true,
			"preview_text":              true,
			"description":               true,
			"target_synthesis_model_id": true,
		},
	}
}

func (d *StepFunVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *StepFunVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectStepFunVoice, status, body, hdr)
}

func (d *StepFunVoiceDialect) CreateVoice(
	ctx context.Context,
	target DialectTarget,
	req *VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
) (*VoiceCreateResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "voice create request is required", nil)
	}
	if req.WorkflowKind != VoiceWorkflowReferenceAudio {
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, "stepfun.voice only supports reference_audio workflow")
	}
	refText := strings.TrimSpace(FirstNonEmpty(req.Options["text"], req.PreviewText, req.Description))
	if refText == "" {
		return nil, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:     aidiagnostic.CustodyOrInput,
				Dialect:   d.ID(),
				Field:     "preview_text",
				Retryable: false,
			},
			"stepfun.voice requires reference audio transcript text",
		)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	refs := orderedMediaByRole(media, mediacustody.RoleReference)
	if len(refs) == 0 {
		return nil, dialectInputError(d.ID(), string(mediacustody.RoleReference), "stepfun.voice requires reference audio", nil)
	}
	audioBytes, audioMIME, err := readDialectMediaBytes(ctx, d.ID(), media, refs[0])
	if err != nil {
		return nil, err
	}

	// Step 1: Upload reference audio via multipart POST /files.
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	if err := writer.WriteField("purpose", "storage"); err != nil {
		return nil, dialectInputError(d.ID(), "purpose", "write multipart purpose", err)
	}
	part, err := writer.CreateFormFile("file", audioFilenameForMIME("reference", audioMIME))
	if err != nil {
		return nil, dialectInputError(d.ID(), "file", "create multipart file part", err)
	}
	if _, err := part.Write(audioBytes); err != nil {
		return nil, dialectInputError(d.ID(), "file", "write multipart file bytes", err)
	}
	if err := writer.Close(); err != nil {
		return nil, dialectInputError(d.ID(), "request", "close multipart writer", err)
	}

	filesURL, err := resolveOpenAIDialectURL(d.ID(), target, "/files")
	if err != nil {
		return nil, err
	}
	uploadResp, err := doDialectHTTPRequest(ctx, d, target, http.MethodPost, filesURL, writer.FormDataContentType(), "application/json", "", &buf)
	if err != nil {
		return nil, err
	}
	defer func() { _ = uploadResp.Body.Close() }()
	rawUpload, err := readLimitedResponseBody(uploadResp.Body, maxDialectJSONRespBytes)
	if err != nil {
		return nil, dialectWireDecodeError(d.ID(), "file_id", "failed reading stepfun.voice file upload response", err)
	}
	var uploadBody map[string]any
	if err := json.Unmarshal(rawUpload, &uploadBody); err != nil {
		return nil, dialectWireDecodeError(d.ID(), "file_id", "stepfun.voice file upload response is not valid JSON", err)
	}
	fileID := strings.TrimSpace(FirstNonEmpty(
		ValueAsString(uploadBody["id"]),
		ValueAsString(MapField(uploadBody["data"], "id")),
		ValueAsString(MapField(uploadBody["result"], "id")),
	))
	if fileID == "" {
		return nil, dialectWireDecodeError(d.ID(), "file_id", "stepfun.voice file upload response missing file id", nil)
	}

	// Step 2: Create voice via POST /audio/voices.
	modelID := strings.TrimSpace(FirstNonEmpty(req.TargetSynthesisModelID, target.TargetSynthesisModelID, wireModelID(target)))
	createPayload := map[string]any{
		"model":   modelID,
		"text":    refText,
		"file_id": fileID,
	}
	if sampleText := strings.TrimSpace(req.Options["sample_text"]); sampleText != "" {
		createPayload["sample_text"] = sampleText
	}
	voicesURL, err := resolveOpenAIDialectURL(d.ID(), target, "/audio/voices")
	if err != nil {
		return nil, err
	}
	var createBody map[string]any
	hdr, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, voicesURL, "", createPayload, &createBody)
	if err != nil {
		return nil, err
	}
	voiceRef := strings.TrimSpace(FirstNonEmpty(
		ValueAsString(createBody["id"]),
		ValueAsString(createBody["voice_id"]),
		ValueAsString(MapField(createBody["data"], "id")),
		ValueAsString(MapField(createBody["result"], "id")),
	))
	if voiceRef == "" {
		return nil, dialectWireDecodeError(d.ID(), "id", "stepfun.voice create response missing voice id", nil)
	}
	return &VoiceCreateResult{
		ProviderVoiceRef: voiceRef,
		ProviderJobID:    dialectTraceID(hdr),
		Metadata: map[string]string{
			"provider": "stepfun",
			"file_id":  fileID,
			"model":    modelID,
		},
	}, nil
}

func (d *StepFunVoiceDialect) InspectVoice(_ context.Context, _ DialectTarget, _ string) (*VoiceInspectResult, error) {
	return nil, dialectSurfaceError(d.ID(), "inspect", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "stepfun.voice does not support voice inspection")
}

func (d *StepFunVoiceDialect) DeleteVoice(_ context.Context, _ DialectTarget, _ string) error {
	return dialectSurfaceError(d.ID(), "delete", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "stepfun.voice does not support remote voice deletion")
}

// ---------------------------------------------------------------------------
// 6. MiMoVoiceDialect ("mimo.voice")
// ---------------------------------------------------------------------------

// MiMoVoiceDialect implements VoiceDialect for stateless/session-ephemeral
// MiMo voice handles (mimo:reference_audio:<dataURI> and
// mimo:text_description:<base64url>).
type MiMoVoiceDialect struct{}

// NewMiMoVoiceDialect constructs a MiMoVoiceDialect.
func NewMiMoVoiceDialect() *MiMoVoiceDialect {
	return &MiMoVoiceDialect{}
}

func (d *MiMoVoiceDialect) ID() string         { return DialectMiMoVoice }
func (d *MiMoVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *MiMoVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                VoiceHandleLifetimeStateless,
		SupportsInspect:         false,
		SupportsDelete:          false,
		SupportsReferenceAudio:  true,
		SupportsTextDescription: true,
	}
}

func (d *MiMoVoiceDialect) Surface(_ *DialectQuirks) WireSurface {
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:         0,
				MaxItems:         1,
				MaxBytes:         16 << 20,
				AcceptedMIMEs:    []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"workflow_kind": true,
			"description":   true,
			"display_name":  true,
		},
	}
}

func (d *MiMoVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *MiMoVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectMiMoVoice, status, body, hdr)
}

func (d *MiMoVoiceDialect) CreateVoice(
	ctx context.Context,
	target DialectTarget,
	req *VoiceCreateRequest,
	media mediacustody.ResolvedMedia,
) (*VoiceCreateResult, error) {
	if err := validateDialectTarget(d.ID(), target); err != nil {
		return nil, err
	}
	if req == nil {
		return nil, dialectInputError(d.ID(), "request", "voice create request is required", nil)
	}
	surface := d.Surface(target.Quirks)
	if err := validateResolvedMediaAgainstSurface(d.ID(), surface, media); err != nil {
		return nil, err
	}
	switch req.WorkflowKind {
	case VoiceWorkflowReferenceAudio:
		refs := orderedMediaByRole(media, mediacustody.RoleReference)
		if len(refs) == 0 {
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleReference), "mimo.voice reference_audio requires reference audio", nil)
		}
		dataURI, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[0], "audio/wav")
		if err != nil {
			return nil, err
		}
		return &VoiceCreateResult{
			ProviderVoiceRef: encodeMimoProviderVoiceRef("reference_audio", dataURI),
			Metadata: map[string]string{
				"provider":      "mimo",
				"workflow_kind": string(req.WorkflowKind),
				"persistence":   "stateless",
			},
		}, nil

	case VoiceWorkflowTextDescription:
		desc := strings.TrimSpace(req.Description)
		if desc == "" {
			return nil, dialectInputError(d.ID(), "description", "mimo.voice text_description requires description", nil)
		}
		return &VoiceCreateResult{
			ProviderVoiceRef: encodeMimoProviderVoiceRef("text_description", desc),
			Metadata: map[string]string{
				"provider":      "mimo",
				"workflow_kind": string(req.WorkflowKind),
				"persistence":   "stateless",
			},
		}, nil

	default:
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, fmt.Sprintf("mimo.voice does not support workflow_kind %q", req.WorkflowKind))
	}
}

func (d *MiMoVoiceDialect) InspectVoice(_ context.Context, _ DialectTarget, _ string) (*VoiceInspectResult, error) {
	return nil, dialectSurfaceError(d.ID(), "inspect", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "mimo.voice handles are stateless and cannot be inspected remotely")
}

func (d *MiMoVoiceDialect) DeleteVoice(_ context.Context, _ DialectTarget, _ string) error {
	return dialectSurfaceError(d.ID(), "delete", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "mimo.voice handles are stateless and have no remote resource to delete")
}
