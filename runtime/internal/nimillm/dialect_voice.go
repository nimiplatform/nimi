package nimillm

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

var _ VoiceDialect = (*DashScopeVoiceDialect)(nil)

// DashScopeVoiceDialect implements VoiceDialect for Alibaba DashScope voice
// enrollment and voice design (/api/v1/services/audio/tts/customization).
//
// It strictly consumes req.TargetSynthesisModelID (falling back to
// target.TargetSynthesisModelID) into the wire target_model field and fails
// closed if neither is supplied.
type DashScopeVoiceDialect struct{}

// NewDashScopeVoiceDialect constructs a DashScopeVoiceDialect.
func NewDashScopeVoiceDialect() *DashScopeVoiceDialect {
	return &DashScopeVoiceDialect{}
}

func (d *DashScopeVoiceDialect) ID() string         { return DialectDashScopeVoice }
func (d *DashScopeVoiceDialect) Capability() string { return aicapabilities.VoiceCreate }

func (d *DashScopeVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{
		Lifetime:                     VoiceHandleLifetimePersistent,
		SupportsInspect:              true,
		SupportsDelete:               true,
		DeleteIdempotentNotFound:     true,
		RequiresTargetSynthesisModel: true,
		SupportsReferenceAudio:       true,
		SupportsTextDescription:      true,
	}
}

func (d *DashScopeVoiceDialect) Surface(quirks *DialectQuirks) WireSurface {
	var transport map[mediacustody.MediaKind]MediaInputTransportMode
	if d.isCosyVoiceContract(DialectTarget{Quirks: quirks}) {
		transport = map[mediacustody.MediaKind]MediaInputTransportMode{mediacustody.MediaKindAudio: InputTransportRelayRequired}
	}
	allowHTTPS := dialectQuirkFlag(quirks, QuirkFlagAllowRemoteHTTPS)
	var allowMap map[mediacustody.Role]bool
	if allowHTTPS {
		allowMap = map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		}
	}
	return WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				InputTransportByKind: transport,
				Role:                 mediacustody.RoleReference,
				MediaKinds:           []mediacustody.MediaKind{mediacustody.MediaKindAudio},
				MinItems:             0,
				MaxItems:             1,
				MaxBytes:             16 << 20,
				AcceptedMIMEs:        []string{"audio/wav", "audio/x-wav", "audio/wave", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/m4a"},
				AllowRemoteHTTPS:     allowHTTPS,
			},
		},
		SupportedFields: map[string]bool{
			"workflow_kind":             true,
			"display_name":              true,
			"description":               true,
			"preview_text":              true,
			"language":                  true,
			"target_synthesis_model_id": true,
		},
		AllowRemoteHTTPS: allowMap,
	}
}

func (d *DashScopeVoiceDialect) CustodyBudget(quirks *DialectQuirks) mediacustody.CustodyBudget {
	return buildCustodyBudgetFromSurface(d.Surface(quirks), 16<<20)
}

func (d *DashScopeVoiceDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(DialectDashScopeVoice, status, body, hdr)
}

func (d *DashScopeVoiceDialect) isCosyVoiceContract(target DialectTarget) bool {
	return dialectQuirkFlag(target.Quirks, "cosyvoice") || strings.EqualFold(dialectQuirkValue(target.Quirks, "voice_contract"), "cosyvoice")
}

func (d *DashScopeVoiceDialect) resolveCustomizationURL(target DialectTarget) (string, error) {
	if target.Quirks != nil && strings.TrimSpace(target.Quirks.PathOverride) != "" {
		return resolveDialectEndpointURL(d.ID(), target, strings.TrimSpace(target.Quirks.PathOverride))
	}
	base := stripDialectBaseSuffixes(target.Endpoint, target.Quirks)
	base = strings.TrimSuffix(strings.TrimRight(base, "/"), "/compatible-mode/v1")
	base = strings.TrimSuffix(strings.TrimRight(base, "/"), "/v1")
	if base == "" {
		return "", dialectConfigError(d.ID(), "endpoint", "endpoint is required", ErrInvalidDialectTarget)
	}
	return JoinURL(base, "/api/v1/services/audio/tts/customization"), nil
}

func (d *DashScopeVoiceDialect) CreateVoice(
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

	targetSynthModel := strings.TrimSpace(FirstNonEmpty(req.TargetSynthesisModelID, target.TargetSynthesisModelID))
	if targetSynthModel == "" {
		return nil, dialectInputError(d.ID(), "target_synthesis_model_id", "dashscope.voice requires target_synthesis_model_id", nil)
	}

	cosy := d.isCosyVoiceContract(target) || strings.EqualFold(strings.TrimSpace(req.Options["voice_contract"]), "cosyvoice")
	workflowModel := wireModelID(target)
	if cosy {
		workflowModel = "voice-enrollment"
	}
	safeName := normalizeDashScopePreferredName(req.DisplayName)

	var payload map[string]any
	switch req.WorkflowKind {
	case VoiceWorkflowReferenceAudio:
		refs := orderedMediaByRole(media, mediacustody.RoleReference)
		if len(refs) == 0 {
			return nil, dialectInputError(d.ID(), string(mediacustody.RoleReference), "dashscope.voice reference_audio workflow requires reference audio input", nil)
		}
		if cosy {
			sourceURL := refs[0].RemoteURL
			if refs[0].SourceKind == mediacustody.SourceKindArtifact {
				sourceURL = req.PreparedRelayURL
			}
			if sourceURL == "" {
				return nil, dialectSurfaceError(d.ID(), string(mediacustody.RoleReference), runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED, "dashscope.voice cosyvoice reference_audio requires https_url reference")
			}
			input := map[string]any{
				"action":       "create_voice",
				"target_model": targetSynthModel,
				"url":          sourceURL,
				"prefix":       normalizeDashScopeCosyVoicePrefix(req.DisplayName),
			}
			if lang := strings.TrimSpace(req.Language); lang != "" {
				input["language_hints"] = []string{lang}
			}
			payload = map[string]any{
				"model": workflowModel,
				"input": input,
			}
		} else {
			audioData, err := encodeDialectMediaDataURI(ctx, d.ID(), media, refs[0], "audio/wav")
			if err != nil {
				return nil, err
			}
			input := map[string]any{
				"action":         "create",
				"target_model":   targetSynthModel,
				"preferred_name": safeName,
				"prefix":         safeName,
				"audio": map[string]any{
					"data": audioData,
				},
			}
			payload = map[string]any{
				"model": workflowModel,
				"input": input,
			}
		}

	case VoiceWorkflowTextDescription:
		desc := strings.TrimSpace(req.Description)
		previewText := strings.TrimSpace(req.PreviewText)
		if desc == "" {
			return nil, dialectInputError(d.ID(), "description", "dashscope.voice text_description workflow requires description", nil)
		}
		if previewText == "" {
			return nil, dialectInputError(d.ID(), "preview_text", "dashscope.voice text_description workflow requires preview_text", nil)
		}
		action := "create"
		if cosy {
			action = "create_voice"
		}
		input := map[string]any{
			"action":       action,
			"target_model": targetSynthModel,
			"voice_prompt": desc,
			"preview_text": previewText,
		}
		if cosy {
			input["prefix"] = normalizeDashScopeCosyVoicePrefix(req.DisplayName)
			if lang := strings.TrimSpace(req.Language); lang != "" {
				input["language_hints"] = []string{lang}
			}
			payload = map[string]any{
				"model": workflowModel,
				"input": input,
			}
		} else {
			input["preferred_name"] = safeName
			if lang := strings.TrimSpace(req.Language); lang != "" {
				input["language"] = lang
			}
			payload = map[string]any{
				"model":      workflowModel,
				"input":      input,
				"parameters": map[string]any{"sample_rate": 24000, "response_format": "wav"},
			}
		}

	default:
		return nil, dialectSurfaceError(d.ID(), "workflow_kind", runtimev1.ReasonCode_AI_VOICE_WORKFLOW_UNSUPPORTED, fmt.Sprintf("dashscope.voice does not support workflow_kind %q", req.WorkflowKind))
	}

	targetURL, err := d.resolveCustomizationURL(target)
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		return nil, err
	}
	if code := strings.TrimSpace(ValueAsString(respBody["code"])); code != "" {
		return nil, d.NormalizeError(http.StatusBadRequest, rawResp, hdr)
	}

	voiceRef := strings.TrimSpace(FirstNonEmpty(
		ValueAsString(MapField(respBody["output"], "voice")),
		ValueAsString(MapField(respBody["output"], "voice_id")),
		ValueAsString(respBody["voice_id"]),
		ValueAsString(respBody["id"]),
	))
	if voiceRef == "" {
		return nil, dialectWireDecodeError(d.ID(), "output.voice", "dashscope.voice response missing voice handle", nil)
	}

	result := &VoiceCreateResult{
		ProviderVoiceRef: voiceRef,
		ProviderJobID: FirstNonEmpty(
			strings.TrimSpace(ValueAsString(respBody["request_id"])),
			strings.TrimSpace(ValueAsString(respBody["job_id"])),
			strings.TrimSpace(ValueAsString(respBody["task_id"])),
			dialectTraceID(hdr),
		),
		Metadata: map[string]string{
			"provider":                  "dashscope",
			"target_synthesis_model_id": targetSynthModel,
			"workflow_kind":             string(req.WorkflowKind),
		},
	}

	if outputMap, ok := respBody["output"].(map[string]any); ok {
		if previewRaw, exists := outputMap["preview_audio"]; exists && previewRaw != nil {
			known := &VoiceCreateResult{ProviderVoiceRef: voiceRef}
			previewMap, ok := previewRaw.(map[string]any)
			if !ok {
				return known, dialectWireDecodeError(d.ID(), "output.preview_audio", "dashscope.voice preview_audio is not an object", nil)
			}
			// CosyVoice enrollment without preview text returns an empty object.
			if cosy && req.WorkflowKind == VoiceWorkflowReferenceAudio && len(previewMap) == 0 {
				return result, nil
			}
			encoded := strings.TrimSpace(ValueAsString(previewMap["data"]))
			if encoded == "" {
				return known, dialectWireDecodeError(d.ID(), "output.preview_audio", "dashscope.voice preview_audio data is empty", nil)
			}
			audio, decErr := base64.StdEncoding.Strict().DecodeString(encoded)
			if decErr != nil || len(audio) == 0 {
				return known, dialectWireDecodeError(d.ID(), "output.preview_audio", "dashscope.voice preview_audio base64 decode failed", decErr)
			}
			if completed, wavErr := finishCompletedDashScopeWAV(audio); wavErr == nil {
				audio = completed
			}
			mimeType, _, _, _, valErr := validateDialectSpeechAudio(ctx, d.ID(), audio, FirstNonEmpty(ValueAsString(previewMap["response_format"]), "wav"), 0)
			if valErr != nil {
				return known, valErr
			}
			result.PreviewAudio = audio
			result.PreviewMIME = mimeType
		}
	}
	return result, nil
}

func (d *DashScopeVoiceDialect) InspectVoice(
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
	cosy := d.isCosyVoiceContract(target)
	workflowModel := wireModelID(target)
	input := map[string]any{"action": "query", "voice": voiceRef}
	if cosy {
		workflowModel = "voice-enrollment"
		input = map[string]any{"action": "query_voice", "voice_id": voiceRef}
	}
	payload := map[string]any{
		"model": workflowModel,
		"input": input,
	}
	targetURL, err := d.resolveCustomizationURL(target)
	if err != nil {
		return nil, err
	}
	var respBody map[string]any
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		if isNotFoundDialectError(err) {
			return nil, voiceAssetNotFoundDialectError(d.ID())
		}
		return nil, err
	}
	if code := strings.TrimSpace(ValueAsString(respBody["code"])); code != "" {
		return nil, d.NormalizeError(http.StatusBadRequest, rawResp, hdr)
	}
	state := FirstNonEmpty(
		strings.TrimSpace(ValueAsString(MapField(respBody["output"], "status"))),
		strings.TrimSpace(ValueAsString(MapField(respBody["output"], "state"))),
		"ready",
	)
	name := FirstNonEmpty(
		strings.TrimSpace(ValueAsString(MapField(respBody["output"], "preferred_name"))),
		strings.TrimSpace(ValueAsString(MapField(respBody["output"], "prefix"))),
	)
	return &VoiceInspectResult{
		ProviderVoiceRef: voiceRef,
		State:            strings.ToLower(state),
		DisplayName:      name,
		Metadata: map[string]string{
			"provider":   "dashscope",
			"request_id": FirstNonEmpty(strings.TrimSpace(ValueAsString(respBody["request_id"])), dialectTraceID(hdr)),
		},
	}, nil
}

func (d *DashScopeVoiceDialect) DeleteVoice(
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
	cosy := d.isCosyVoiceContract(target)
	workflowModel := wireModelID(target)
	input := map[string]any{"action": "delete", "voice": voiceRef}
	if cosy {
		workflowModel = "voice-enrollment"
		input = map[string]any{"action": "delete_voice", "voice_id": voiceRef}
	}
	payload := map[string]any{
		"model": workflowModel,
		"input": input,
	}
	targetURL, err := d.resolveCustomizationURL(target)
	if err != nil {
		return err
	}
	var respBody map[string]any
	hdr, rawResp, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, targetURL, "", payload, &respBody)
	if err != nil {
		if diagErr, ok := aidiagnostic.FromError(err); ok && diagErr.GRPCStatus().Code() == codes.NotFound {
			return nil
		}
		return err
	}
	if code := strings.TrimSpace(ValueAsString(respBody["code"])); code != "" {
		return d.NormalizeError(http.StatusBadRequest, rawResp, hdr)
	}
	output, ok := respBody["output"].(map[string]any)
	reqID := strings.TrimSpace(ValueAsString(respBody["request_id"]))
	if !ok || reqID == "" {
		return dialectWireDecodeError(d.ID(), "output", "dashscope.voice delete did not confirm deletion", nil)
	}
	if !cosy {
		if echoed := strings.TrimSpace(ValueAsString(output["voice"])); echoed != "" && echoed != voiceRef {
			return dialectWireDecodeError(d.ID(), "output.voice", "dashscope.voice delete returned mismatched voice handle", nil)
		}
	}
	return nil
}
