package externalexec

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/grpc/codes"
)

const (
	maxComfyWorkflowJSONBytes = 4 * 1024 * 1024
	maxComfyMediaSlotOrdinal  = 63
	comfyWorkflowWireDialect  = "comfyui.workflow"
)

// ValidatedComfyWorkflow carries the normalized ComfyUI template, derived
// required node classes, normalized supported features, consumer-safe media
// slot summaries, and canonical content digest.
type ValidatedComfyWorkflow struct {
	Template          ComfyWorkflowTemplate
	SupportedFeatures []string
	MediaSlots        []ComfyMediaSlotSummary
	ContentSHA256     string
}

// @nimi-authority: rule.nimi.runtime.ai-provider.external-comfyui-execution
// ValidateComfyWorkflowTemplate validates a ComfyUI workflow_api.json template
// and its explicit I/O bindings, extracts required_node_classes from the prompt
// graph (never trusting caller-supplied lists), and computes a deterministic
// canonical content_sha256 preserving full 64-bit integer precision.
func ValidateComfyWorkflowTemplate(
	capabilityContract string,
	supportedFeatures []string,
	tpl ComfyWorkflowTemplate,
) (ValidatedComfyWorkflow, error) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	if capabilityContract != aicapabilities.ImageGenerate && capabilityContract != aicapabilities.VideoGenerate {
		return ValidatedComfyWorkflow{}, fmt.Errorf("validate comfy workflow: unsupported capability_contract %q", capabilityContract)
	}

	_, hasCallerInputImage, hasCallerInputMask, err := normalizeComfySupportedFeatures(capabilityContract, supportedFeatures)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}

	rawJSON := strings.TrimSpace(tpl.APIPromptJSON)
	if rawJSON == "" {
		return ValidatedComfyWorkflow{}, errors.New("validate comfy workflow: api_prompt_json is required")
	}
	if len(rawJSON) > maxComfyWorkflowJSONBytes {
		return ValidatedComfyWorkflow{}, fmt.Errorf("validate comfy workflow: api_prompt_json exceeds %d bytes", maxComfyWorkflowJSONBytes)
	}

	nodes, requiredNodeClasses, canonicalPromptJSON, err := parseAndCanonicalizeComfyPrompt(rawJSON)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}

	normalizedInputs, mediaSlots, err := validateComfyInputBindings(nodes, tpl.InputBindings)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}
	derivedFeatures := DeriveComfySupportedFeatures(capabilityContract, mediaSlots)
	hasDerivedImage := false
	hasDerivedMask := false
	for _, f := range derivedFeatures {
		if f == aicapabilities.FeatureInputImage {
			hasDerivedImage = true
		}
		if f == aicapabilities.FeatureInputMask {
			hasDerivedMask = true
		}
	}
	if hasCallerInputImage && !hasDerivedImage {
		return ValidatedComfyWorkflow{}, errors.New("validate comfy workflow: supported_features declares input.image without an image_ref input binding")
	}
	if hasCallerInputMask && !hasDerivedMask {
		return ValidatedComfyWorkflow{}, errors.New("validate comfy workflow: supported_features declares input.mask without a mask.image input binding")
	}

	normalizedOutputs, err := validateComfyOutputBindings(nodes, tpl.OutputBindings)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}

	normalizedTemplate := ComfyWorkflowTemplate{
		APIPromptJSON:       canonicalPromptJSON,
		InputBindings:       normalizedInputs,
		OutputBindings:      normalizedOutputs,
		RequiredNodeClasses: requiredNodeClasses,
	}

	digest, err := computeComfyContentSHA256(capabilityContract, derivedFeatures, normalizedTemplate)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}

	return ValidatedComfyWorkflow{
		Template:          normalizedTemplate,
		SupportedFeatures: derivedFeatures,
		MediaSlots:        mediaSlots,
		ContentSHA256:     digest,
	}, nil
}

// DeriveComfySupportedFeatures derives the authoritative server-side
// supported_features list exclusively from validated ComfyUI media input slots,
// preventing caller-supplied supported_features from disagreeing with required
// media bindings.
func DeriveComfySupportedFeatures(capabilityContract string, mediaSlots []ComfyMediaSlotSummary) []string {
	hasImage := false
	hasMask := false
	for _, slot := range mediaSlots {
		if slot.Key.MediaKind != mediacustody.MediaKindImage {
			continue
		}
		if slot.Key.Role == mediacustody.RoleMask {
			hasMask = true
		} else {
			hasImage = true
		}
	}
	out := make([]string, 0, 2)
	if hasImage && aicapabilities.SupportsStandardizedFeature(capabilityContract, aicapabilities.FeatureInputImage) {
		out = append(out, aicapabilities.FeatureInputImage)
	}
	if hasMask && aicapabilities.SupportsStandardizedFeature(capabilityContract, aicapabilities.FeatureInputMask) {
		out = append(out, aicapabilities.FeatureInputMask)
	}
	if len(out) == 0 {
		return nil
	}
	sort.Strings(out)
	return out
}

// ValidateComfyWorkflowTemplateForAdapter validates a ComfyUI workflow template
// and additionally enforces honest adapter upload media-kind support
// (comfyui_server /upload/image accepts image only; comfy_api_v2 /api/v2/assets
// accepts image, video, and audio).
func ValidateComfyWorkflowTemplateForAdapter(
	adapterKind AdapterKind,
	capabilityContract string,
	supportedFeatures []string,
	tpl ComfyWorkflowTemplate,
) (ValidatedComfyWorkflow, error) {
	if !adapterKind.IsComfy() {
		return ValidatedComfyWorkflow{}, fmt.Errorf("validate comfy workflow: unsupported comfy adapter kind %q", adapterKind)
	}
	validated, err := ValidateComfyWorkflowTemplate(capabilityContract, supportedFeatures, tpl)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}
	for _, slot := range validated.MediaSlots {
		if !adapterKind.SupportsUploadMediaKind(slot.Key.MediaKind) {
			return ValidatedComfyWorkflow{}, fmt.Errorf(
				"validate comfy workflow: adapter %q does not support uploading %s media for slot %s",
				adapterKind, slot.Key.MediaKind, slot.CanonicalKey,
			)
		}
	}
	return validated, nil
}

// ParseComfyMediaSlotKey parses one canonical ComfyUI media input logical_field
// into its (role, media_kind, ordinal) triple (D-09):
//   - reference.image (alias for slot 0) or reference.image.0..63
//   - reference.video (alias for slot 0) or reference.video.0..63
//   - reference.audio (alias for slot 0) or reference.audio.0..63
//   - mask.image (or mask.image.0 alias)
//   - control.image (or control.image.0 alias)
//   - markup.image (or markup.image.0 alias)
//   - first_frame.image (or first_frame.image.0 alias)
//   - last_frame.image (or last_frame.image.0 alias)
//
// isAlias reports whether raw used an alias spelling rather than the primary
// canonical slot string returned by ComfyMediaSlotKey.String().
func ParseComfyMediaSlotKey(raw string) (key ComfyMediaSlotKey, isAlias bool, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed != raw || strings.ContainsAny(trimmed, "\r\n\t ") {
		return ComfyMediaSlotKey{}, false, fmt.Errorf("invalid canonical comfy media slot %q", raw)
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) != 2 && len(parts) != 3 {
		return ComfyMediaSlotKey{}, false, fmt.Errorf("invalid canonical comfy media slot %q", raw)
	}
	role := mediacustody.Role(parts[0])
	kind := mediacustody.MediaKind(parts[1])

	switch role {
	case mediacustody.RoleReference:
		switch kind {
		case mediacustody.MediaKindImage, mediacustody.MediaKindVideo, mediacustody.MediaKindAudio:
		default:
			return ComfyMediaSlotKey{}, false, fmt.Errorf("unsupported media kind %q for reference slot %q", parts[1], raw)
		}
		if len(parts) == 2 {
			return ComfyMediaSlotKey{Role: role, MediaKind: kind, Ordinal: 0}, true, nil
		}
		ordinal, ordErr := parseCanonicalSlotOrdinal(parts[2])
		if ordErr != nil {
			return ComfyMediaSlotKey{}, false, fmt.Errorf("invalid slot ordinal in %q: %w", raw, ordErr)
		}
		return ComfyMediaSlotKey{Role: role, MediaKind: kind, Ordinal: ordinal}, false, nil

	case mediacustody.RoleMask,
		mediacustody.RoleControl,
		mediacustody.RoleMarkup,
		mediacustody.RoleFirstFrame,
		mediacustody.RoleLastFrame:
		if kind != mediacustody.MediaKindImage {
			return ComfyMediaSlotKey{}, false, fmt.Errorf("slot role %q only supports image media kind, got %q", role, parts[1])
		}
		if len(parts) == 2 {
			return ComfyMediaSlotKey{Role: role, MediaKind: kind, Ordinal: 0}, false, nil
		}
		ordinal, ordErr := parseCanonicalSlotOrdinal(parts[2])
		if ordErr != nil {
			return ComfyMediaSlotKey{}, false, fmt.Errorf("invalid slot ordinal in %q: %w", raw, ordErr)
		}
		if ordinal != 0 {
			return ComfyMediaSlotKey{}, false, fmt.Errorf("singleton slot %s.%s does not allow ordinal %d", role, kind, ordinal)
		}
		return ComfyMediaSlotKey{Role: role, MediaKind: kind, Ordinal: 0}, true, nil

	default:
		return ComfyMediaSlotKey{}, false, fmt.Errorf("unsupported comfy media slot role %q in %q", parts[0], raw)
	}
}

// IsComfyMediaSlotField reports whether raw is a valid canonical ComfyUI media
// input slot key or alias.
func IsComfyMediaSlotField(raw string) bool {
	_, _, err := ParseComfyMediaSlotKey(raw)
	return err == nil
}

// ComfySlotKeyForCapturedInput deterministically derives the canonical ComfyUI
// (role, media_kind, ordinal) slot key from an L1 CapturedInput without
// requiring any caller-supplied free-text logical_slot string.
func ComfySlotKeyForCapturedInput(input mediacustody.CapturedInput) (ComfyMediaSlotKey, error) {
	if input.Ordinal < 0 || input.Ordinal > maxComfyMediaSlotOrdinal {
		return ComfyMediaSlotKey{}, fmt.Errorf("comfy media slot ordinal %d out of range [0, %d]", input.Ordinal, maxComfyMediaSlotOrdinal)
	}
	candidate := ComfyMediaSlotKey{
		Role:      input.Role,
		MediaKind: input.MediaKind,
		Ordinal:   input.Ordinal,
	}
	parsed, _, err := ParseComfyMediaSlotKey(candidate.String())
	if err != nil {
		return ComfyMediaSlotKey{}, err
	}
	return parsed, nil
}

func parseCanonicalSlotOrdinal(raw string) (int, error) {
	if raw == "" {
		return 0, errors.New("ordinal is empty")
	}
	if len(raw) > 1 && raw[0] == '0' {
		return 0, fmt.Errorf("ordinal %q must not have leading zeros", raw)
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, fmt.Errorf("ordinal %q must be a non-negative base-10 integer", raw)
		}
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 || n > maxComfyMediaSlotOrdinal {
		return 0, fmt.Errorf("ordinal %q out of range [0, %d]", raw, maxComfyMediaSlotOrdinal)
	}
	return n, nil
}

func comfyValueTypeMatchesMediaKind(vt ComfyValueType, kind mediacustody.MediaKind) bool {
	switch vt {
	case ComfyValueMediaRef:
		return kind == mediacustody.MediaKindImage || kind == mediacustody.MediaKindVideo || kind == mediacustody.MediaKindAudio
	case ComfyValueImageRef:
		return kind == mediacustody.MediaKindImage
	case ComfyValueVideoRef:
		return kind == mediacustody.MediaKindVideo
	case ComfyValueAudioRef:
		return kind == mediacustody.MediaKindAudio
	default:
		return false
	}
}

// SummarizeComfyMediaSlots validates all media input bindings in bindings and
// returns the deterministic, consumer-safe list of logical media slots (never
// exposing internal node IDs, input keys, or APIPromptJSON).
//
// Invariants enforced:
//   - Every media-ref binding must use a canonical (role, media_kind, ordinal)
//     key whose media_kind matches its ComfyValueType.
//   - Non-media scalar bindings must not reuse canonical media slot keys.
//   - Multiple bindings with the SAME exact LogicalField mapping to the same
//     canonical key represent fan-out (1 logical input fed to multiple nodes).
//   - Distinct spellings mapping to the same canonical key (e.g. mixing
//     "reference.image" and "reference.image.0") are rejected as duplicate alias
//     conflicts.
//   - Ordinals within each (role, media_kind) group must be contiguous from 0.
func SummarizeComfyMediaSlots(bindings []ComfyInputBinding) ([]ComfyMediaSlotSummary, error) {
	type slotAccum struct {
		summary  ComfyMediaSlotSummary
		rawField string
	}
	bySlot := make(map[ComfyMediaSlotKey]*slotAccum)

	for i, b := range bindings {
		field := strings.TrimSpace(b.LogicalField)
		if b.ValueType.IsMediaRef() {
			slot, _, err := ParseComfyMediaSlotKey(field)
			if err != nil {
				return nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] %w", i, err)
			}
			if !comfyValueTypeMatchesMediaKind(b.ValueType, slot.MediaKind) {
				return nil, fmt.Errorf(
					"validate comfy workflow: input_bindings[%d] value_type %q does not match media slot %q (%s)",
					i, b.ValueType, field, slot.MediaKind,
				)
			}
			if acc, exists := bySlot[slot]; exists {
				if acc.rawField != field {
					return nil, fmt.Errorf(
						"validate comfy workflow: duplicate alias conflict for canonical media slot %s: bindings mix %q and %q",
						slot.String(), acc.rawField, field,
					)
				}
				acc.summary.FanOutCount++
				if b.Required {
					acc.summary.Required = true
				}
				continue
			}
			bySlot[slot] = &slotAccum{
				summary: ComfyMediaSlotSummary{
					Key:          slot,
					CanonicalKey: slot.String(),
					Required:     b.Required,
					FanOutCount:  1,
				},
				rawField: field,
			}
		} else if IsComfyMediaSlotField(field) {
			return nil, fmt.Errorf(
				"validate comfy workflow: input_bindings[%d] canonical media slot %q requires a media ref value_type, got %q",
				i, field, b.ValueType,
			)
		}
	}

	if len(bySlot) == 0 {
		return nil, nil
	}

	// Verify contiguity starting at ordinal 0 for every (role, media_kind) group.
	type roleKind struct {
		role mediacustody.Role
		kind mediacustody.MediaKind
	}
	ordinalsByGroup := make(map[roleKind][]int)
	for slot := range bySlot {
		rk := roleKind{role: slot.Role, kind: slot.MediaKind}
		ordinalsByGroup[rk] = append(ordinalsByGroup[rk], slot.Ordinal)
	}
	groupKeys := make([]roleKind, 0, len(ordinalsByGroup))
	for rk := range ordinalsByGroup {
		groupKeys = append(groupKeys, rk)
	}
	sort.Slice(groupKeys, func(i, j int) bool {
		if comfyRoleOrder(groupKeys[i].role) != comfyRoleOrder(groupKeys[j].role) {
			return comfyRoleOrder(groupKeys[i].role) < comfyRoleOrder(groupKeys[j].role)
		}
		return comfyMediaKindOrder(groupKeys[i].kind) < comfyMediaKindOrder(groupKeys[j].kind)
	})
	for _, rk := range groupKeys {
		ords := ordinalsByGroup[rk]
		sort.Ints(ords)
		for expected, got := range ords {
			if got != expected {
				return nil, fmt.Errorf(
					"validate comfy workflow: media slots for %s.%s must be contiguous from 0 (missing ordinal %d, got %d)",
					rk.role, rk.kind, expected, got,
				)
			}
		}
	}

	summaries := make([]ComfyMediaSlotSummary, 0, len(bySlot))
	for _, acc := range bySlot {
		summaries = append(summaries, acc.summary)
	}
	sort.Slice(summaries, func(i, j int) bool {
		if comfyRoleOrder(summaries[i].Key.Role) != comfyRoleOrder(summaries[j].Key.Role) {
			return comfyRoleOrder(summaries[i].Key.Role) < comfyRoleOrder(summaries[j].Key.Role)
		}
		if comfyMediaKindOrder(summaries[i].Key.MediaKind) != comfyMediaKindOrder(summaries[j].Key.MediaKind) {
			return comfyMediaKindOrder(summaries[i].Key.MediaKind) < comfyMediaKindOrder(summaries[j].Key.MediaKind)
		}
		return summaries[i].Key.Ordinal < summaries[j].Key.Ordinal
	})
	return summaries, nil
}

// DeriveComfyMediaRoleCapabilities deterministically derives L3
// capabilitydriver.MediaRoleCapabilitySpec entries from validated ComfyUI input
// bindings for adapterKind without leaking APIPromptJSON or internal node IDs.
//
// Only media kinds genuinely uploadable by adapterKind are projected
// (comfyui_server: image only; comfy_api_v2: image, video, audio).
// Multiple fan-out bindings sharing one canonical (role, media_kind, ordinal)
// count as 1 logical input slot; distinct contiguous ordinals 0..N-1 yield
// MaxItems = N.
func DeriveComfyMediaRoleCapabilities(
	adapterKind AdapterKind,
	bindings []ComfyInputBinding,
) ([]capabilitydriver.MediaRoleCapabilitySpec, error) {
	if !adapterKind.IsComfy() {
		return nil, fmt.Errorf("derive comfy media roles: unsupported comfy adapter kind %q", adapterKind)
	}
	slots, err := SummarizeComfyMediaSlots(bindings)
	if err != nil {
		return nil, err
	}
	if len(slots) == 0 {
		return nil, nil
	}

	type roleKind struct {
		role mediacustody.Role
		kind mediacustody.MediaKind
	}
	type groupStats struct {
		count              uint32
		maxRequiredOrdinal int
		hasRequired        bool
	}
	grouped := make(map[roleKind]*groupStats)
	groupOrder := make([]roleKind, 0)

	for _, slot := range slots {
		if !adapterKind.SupportsUploadMediaKind(slot.Key.MediaKind) {
			continue
		}
		rk := roleKind{role: slot.Key.Role, kind: slot.Key.MediaKind}
		stats, exists := grouped[rk]
		if !exists {
			stats = &groupStats{}
			grouped[rk] = stats
			groupOrder = append(groupOrder, rk)
		}
		stats.count++
		if slot.Required && (!stats.hasRequired || slot.Key.Ordinal > stats.maxRequiredOrdinal) {
			stats.hasRequired = true
			stats.maxRequiredOrdinal = slot.Key.Ordinal
		}
	}

	if len(groupOrder) == 0 {
		return nil, nil
	}

	out := make([]capabilitydriver.MediaRoleCapabilitySpec, 0, len(groupOrder))
	for _, rk := range groupOrder {
		stats := grouped[rk]
		maxItems := stats.count
		minItems := uint32(0)
		if stats.hasRequired {
			minItems = uint32(stats.maxRequiredOrdinal + 1)
		}
		spec := capabilitydriver.MediaRoleCapabilitySpec{
			Role:              capabilitydriver.MediaInputRole(rk.role),
			MediaKind:         capabilitydriver.MediaKind(rk.kind),
			MinItems:          minItems,
			MaxItems:          &maxItems,
			AcceptedMIMETypes: adapterKind.AcceptedUploadMIMETypes(rk.kind),
			CarrierMode:       capabilitydriver.MediaCarrierModeArtifactOnly,
		}
		if err := spec.Validate(); err != nil {
			return nil, fmt.Errorf("derive comfy media roles: %w", err)
		}
		out = append(out, spec)
	}
	return out, nil
}

// DeriveComfyCapabilityProfile deterministically projects a consumer-safe L3
// CapabilityProfileSpec (always UNVERIFIED) for a validated ComfyUI workflow
// without exposing APIPromptJSON, node IDs, input keys, or endpoint metadata.
// Input roles and derived video modes are derived exclusively from the
// validated input bindings (single source of truth).
func DeriveComfyCapabilityProfile(
	adapterKind AdapterKind,
	capabilityContract string,
	bindings []ComfyInputBinding,
	outputBindings []ComfyOutputBinding,
	_ []string,
) (*capabilitydriver.CapabilityProfileSpec, capabilitydriver.VerificationState, error) {
	capabilityContract = strings.TrimSpace(capabilityContract)
	if capabilityContract != aicapabilities.ImageGenerate && capabilityContract != aicapabilities.VideoGenerate {
		return nil, "", fmt.Errorf("derive comfy capability profile: unsupported capability_contract %q", capabilityContract)
	}
	inputRoles, err := DeriveComfyMediaRoleCapabilities(adapterKind, bindings)
	if err != nil {
		return nil, "", err
	}

	boundFields := make(map[string]ComfyInputBinding, len(bindings))
	for _, b := range bindings {
		field := strings.TrimSpace(b.LogicalField)
		if _, exists := boundFields[field]; !exists {
			boundFields[field] = b
		}
	}
	_, supportsNeg := boundFields["negative_prompt"]
	_, supportsSeed := boundFields["seed"]
	_, supportsStrength := boundFields["strength"]
	if !supportsStrength {
		_, supportsStrength = boundFields["denoise"]
	}

	profile := &capabilitydriver.CapabilityProfileSpec{
		WireDialect: comfyWorkflowWireDialect,
		InputRoles:  inputRoles,
	}

	switch capabilityContract {
	case aicapabilities.ImageGenerate:
		var outputFormats []string
		for _, out := range outputBindings {
			if fmtName := safeCanonicalImageOutputFormat(out.ExpectedMimeType); fmtName != "" {
				outputFormats = append(outputFormats, fmtName)
			}
		}
		var maxN *uint32
		if batchBinding, hasBatch := boundFields["batch_size"]; hasBatch {
			if batchBinding.MaxInt != nil && *batchBinding.MaxInt > 0 && *batchBinding.MaxInt <= math.MaxUint32 {
				v := uint32(*batchBinding.MaxInt)
				maxN = &v
			}
		} else {
			one := uint32(1)
			maxN = &one
		}
		profile.Image = &capabilitydriver.ImageCapabilityProfileSpec{
			SupportedOutputFormats: outputFormats,
			MaxN:                   maxN,
			SupportsNegativePrompt: supportsNeg,
			SupportsSeed:           supportsSeed,
			SupportsStrength:       supportsStrength,
		}
	case aicapabilities.VideoGenerate:
		profile.Video = &capabilitydriver.VideoCapabilityProfileSpec{
			SupportedModes:         deriveComfyVideoModes(inputRoles),
			SupportsNegativePrompt: supportsNeg,
			SupportsSeed:           supportsSeed,
		}
	}

	normalized, err := capabilitydriver.NormalizeCapabilityProfileSpec(profile)
	if err != nil {
		return nil, "", fmt.Errorf("derive comfy capability profile: %w", err)
	}
	return normalized, capabilitydriver.VerificationStateUnverified, nil
}

func safeCanonicalImageOutputFormat(expectedMime string) string {
	switch strings.ToLower(strings.TrimSpace(expectedMime)) {
	case "image/png":
		return "png"
	case "image/jpeg", "image/jpg":
		return "jpeg"
	case "image/webp":
		return "webp"
	case "image/gif":
		return "gif"
	default:
		return ""
	}
}

func deriveComfyVideoModes(inputRoles []capabilitydriver.MediaRoleCapabilitySpec) []string {
	var (
		hasRequiredMedia bool
		hasFirstFrame    bool
		hasLastFrame     bool
		hasRefImage      bool
		hasRefVideo      bool
	)
	for _, r := range inputRoles {
		if r.MinItems > 0 {
			hasRequiredMedia = true
		}
		switch {
		case r.Role == capabilitydriver.MediaInputRoleFirstFrame && r.MediaKind == capabilitydriver.MediaKindImage:
			hasFirstFrame = true
		case r.Role == capabilitydriver.MediaInputRoleLastFrame && r.MediaKind == capabilitydriver.MediaKindImage:
			hasLastFrame = true
		case r.Role == capabilitydriver.MediaInputRoleReference && r.MediaKind == capabilitydriver.MediaKindImage:
			hasRefImage = true
		case r.Role == capabilitydriver.MediaInputRoleReference && r.MediaKind == capabilitydriver.MediaKindVideo:
			hasRefVideo = true
		}
	}
	modes := make([]string, 0, 4)
	if !hasRequiredMedia {
		modes = append(modes, "t2v")
	}
	if hasFirstFrame || hasRefImage {
		modes = append(modes, "i2v")
	}
	if hasFirstFrame && hasLastFrame {
		modes = append(modes, "flf2v")
	}
	if hasRefVideo {
		modes = append(modes, "v2v")
	}
	return modes
}

// MapCapturedInputsToComfyArtifacts deterministically maps ordered L1
// mediacustody.CapturedInput items onto ComfyUI InputArtifactRef entries by
// their canonical (role, media_kind, ordinal) triple without requiring any
// caller-supplied free-text logical_slot field.
func MapCapturedInputsToComfyArtifacts(
	adapterKind AdapterKind,
	bindings []ComfyInputBinding,
	inputs []mediacustody.CapturedInput,
) ([]InputArtifactRef, error) {
	if !adapterKind.IsComfy() {
		return nil, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.ConfigOrRouting,
				Dialect: comfyWorkflowWireDialect,
				Field:   "adapter_kind",
			},
			fmt.Sprintf("unsupported comfy adapter kind %q", adapterKind),
		)
	}
	slots, err := SummarizeComfyMediaSlots(bindings)
	if err != nil {
		return nil, aidiagnostic.Wrap(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.ConfigOrRouting,
				Dialect: comfyWorkflowWireDialect,
				Field:   "input_bindings",
			},
			"invalid ComfyUI workflow media bindings",
			err,
		)
	}
	slotMap := make(map[ComfyMediaSlotKey]ComfyMediaSlotSummary, len(slots))
	for _, s := range slots {
		slotMap[s.Key] = s
	}

	assigned := make(map[ComfyMediaSlotKey]InputArtifactRef, len(inputs))
	for i, in := range inputs {
		if in.SourceKind == mediacustody.SourceKindHTTPSURL || strings.TrimSpace(in.RemoteURL) != "" {
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.DialectSurface,
					Dialect: comfyWorkflowWireDialect,
					Field:   fmt.Sprintf("inputs[%d].https_url", i),
				},
				"ComfyUI external executors reject https_url media carriers; artifact_id custody is required",
			)
		}
		slotKey, slotErr := ComfySlotKeyForCapturedInput(in)
		if slotErr != nil {
			return nil, aidiagnostic.Wrap(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.DialectSurface,
					Dialect: comfyWorkflowWireDialect,
					Field:   fmt.Sprintf("inputs[%d]", i),
				},
				fmt.Sprintf("ComfyUI workflow does not support media input (%s, %s, %d)", in.Role, in.MediaKind, in.Ordinal),
				slotErr,
			)
		}
		if !adapterKind.SupportsUploadMediaKind(slotKey.MediaKind) {
			return nil, aidiagnostic.New(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.DialectSurface,
					Dialect: comfyWorkflowWireDialect,
					Field:   slotKey.String(),
				},
				fmt.Sprintf("adapter %q does not support uploading %s media for slot %s", adapterKind, slotKey.MediaKind, slotKey.String()),
			)
		}
		if _, declared := slotMap[slotKey]; !declared {
			return nil, aidiagnostic.New(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.DialectSurface,
					Dialect: comfyWorkflowWireDialect,
					Field:   slotKey.String(),
				},
				fmt.Sprintf("target workflow does not declare media binding for canonical slot %q", slotKey.String()),
			)
		}
		if _, dup := assigned[slotKey]; dup {
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: comfyWorkflowWireDialect,
					Field:   slotKey.String(),
				},
				fmt.Sprintf("duplicate media input mapped to canonical slot %q", slotKey.String()),
			)
		}
		custodyBodyID := strings.TrimSpace(in.CustodyBodyID)
		artifactID := strings.TrimSpace(in.ArtifactID)
		if custodyBodyID == "" && artifactID == "" {
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: comfyWorkflowWireDialect,
					Field:   slotKey.String(),
				},
				fmt.Sprintf("captured input for slot %q requires custody_body_id or artifact_id", slotKey.String()),
			)
		}
		assigned[slotKey] = InputArtifactRef{
			LogicalField:  slotKey.String(),
			ArtifactID:    artifactID,
			CustodyBodyID: custodyBodyID,
			Role:          slotKey.Role,
			MediaKind:     slotKey.MediaKind,
			Ordinal:       slotKey.Ordinal,
			MimeType:      strings.TrimSpace(in.MIMEType),
			ContentSHA256: strings.TrimSpace(in.SHA256),
			SizeBytes:     in.SizeBytes,
		}
	}

	// Verify all required workflow media slots are satisfied.
	out := make([]InputArtifactRef, 0, len(assigned))
	for _, slot := range slots {
		ref, provided := assigned[slot.Key]
		if !provided {
			if slot.Required {
				return nil, aidiagnostic.New(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_INVALID,
					aidiagnostic.ExecutionDiagnostic{
						Layer:   aidiagnostic.CustodyOrInput,
						Dialect: comfyWorkflowWireDialect,
						Field:   slot.CanonicalKey,
					},
					fmt.Sprintf("required ComfyUI media input slot %q is missing", slot.CanonicalKey),
				)
			}
			continue
		}
		out = append(out, ref)
	}
	return out, nil
}

func comfyRoleOrder(r mediacustody.Role) int {
	switch r {
	case mediacustody.RoleReference:
		return 0
	case mediacustody.RoleMask:
		return 1
	case mediacustody.RoleControl:
		return 2
	case mediacustody.RoleMarkup:
		return 3
	case mediacustody.RoleFirstFrame:
		return 4
	case mediacustody.RoleLastFrame:
		return 5
	default:
		return 99
	}
}

func comfyMediaKindOrder(k mediacustody.MediaKind) int {
	switch k {
	case mediacustody.MediaKindImage:
		return 0
	case mediacustody.MediaKindVideo:
		return 1
	case mediacustody.MediaKindAudio:
		return 2
	default:
		return 99
	}
}

func normalizeComfySupportedFeatures(capabilityContract string, features []string) ([]string, bool, bool, error) {
	if len(features) == 0 {
		return nil, false, false, nil
	}
	seen := make(map[string]struct{}, len(features))
	out := make([]string, 0, len(features))
	hasInputImage := false
	hasInputMask := false
	for _, raw := range features {
		feature := strings.TrimSpace(raw)
		if feature == "" {
			return nil, false, false, errors.New("validate comfy workflow: supported_features contains empty entry")
		}
		if !aicapabilities.SupportsStandardizedFeature(capabilityContract, feature) {
			return nil, false, false, fmt.Errorf("validate comfy workflow: unsupported feature %q for %q", feature, capabilityContract)
		}
		if _, exists := seen[feature]; exists {
			continue
		}
		seen[feature] = struct{}{}
		out = append(out, feature)
		if feature == aicapabilities.FeatureInputImage {
			hasInputImage = true
		}
		if feature == aicapabilities.FeatureInputMask {
			hasInputMask = true
		}
	}
	sort.Strings(out)
	return out, hasInputImage, hasInputMask, nil
}

func parseAndCanonicalizeComfyPrompt(rawJSON string) (map[string]map[string]any, []string, string, error) {
	dec := json.NewDecoder(strings.NewReader(rawJSON))
	dec.UseNumber()

	var root map[string]any
	if err := dec.Decode(&root); err != nil {
		return nil, nil, "", fmt.Errorf("validate comfy workflow: parse api_prompt_json: %w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, nil, "", errors.New("validate comfy workflow: api_prompt_json contains trailing data")
	}
	if len(root) == 0 {
		return nil, nil, "", errors.New("validate comfy workflow: api_prompt_json must contain at least one node")
	}

	nodes := make(map[string]map[string]any, len(root))
	classSet := make(map[string]struct{}, len(root))
	for nodeID, rawNode := range root {
		if strings.TrimSpace(nodeID) == "" || strings.TrimSpace(nodeID) != nodeID {
			return nil, nil, "", fmt.Errorf("validate comfy workflow: invalid node id %q", nodeID)
		}
		nodeObj, ok := rawNode.(map[string]any)
		if !ok || nodeObj == nil {
			return nil, nil, "", fmt.Errorf("validate comfy workflow: node %q must be a JSON object", nodeID)
		}
		classTypeRaw, exists := nodeObj["class_type"]
		classType, ok := classTypeRaw.(string)
		if !exists || !ok || strings.TrimSpace(classType) == "" {
			return nil, nil, "", fmt.Errorf("validate comfy workflow: node %q missing non-empty string class_type", nodeID)
		}
		classType = strings.TrimSpace(classType)
		classSet[classType] = struct{}{}

		if inputsRaw, hasInputs := nodeObj["inputs"]; hasInputs && inputsRaw != nil {
			if _, ok := inputsRaw.(map[string]any); !ok {
				return nil, nil, "", fmt.Errorf("validate comfy workflow: node %q inputs must be a JSON object", nodeID)
			}
		}
		nodes[nodeID] = nodeObj
	}

	requiredNodeClasses := make([]string, 0, len(classSet))
	for classType := range classSet {
		requiredNodeClasses = append(requiredNodeClasses, classType)
	}
	sort.Strings(requiredNodeClasses)

	canonicalBytes, err := json.Marshal(root)
	if err != nil {
		return nil, nil, "", fmt.Errorf("validate comfy workflow: canonicalize api_prompt_json: %w", err)
	}
	return nodes, requiredNodeClasses, string(canonicalBytes), nil
}

func validateComfyInputBindings(
	nodes map[string]map[string]any,
	bindings []ComfyInputBinding,
) ([]ComfyInputBinding, []ComfyMediaSlotSummary, error) {
	out := make([]ComfyInputBinding, 0, len(bindings))
	seenNodeSlots := make(map[string]struct{}, len(bindings))

	for i, raw := range bindings {
		b := ComfyInputBinding{
			LogicalField:         strings.TrimSpace(raw.LogicalField),
			NodeID:               strings.TrimSpace(raw.NodeID),
			InputKey:             strings.TrimSpace(raw.InputKey),
			ValueType:            raw.ValueType,
			Required:             raw.Required,
			RandomizeWhenOmitted: raw.RandomizeWhenOmitted,
		}
		if raw.MinInt != nil {
			v := *raw.MinInt
			b.MinInt = &v
		}
		if raw.MaxInt != nil {
			v := *raw.MaxInt
			b.MaxInt = &v
		}
		if raw.MinFloat != nil {
			v := *raw.MinFloat
			b.MinFloat = &v
		}
		if raw.MaxFloat != nil {
			v := *raw.MaxFloat
			b.MaxFloat = &v
		}

		if b.LogicalField == "" || strings.ContainsAny(b.LogicalField, "\r\n\t") {
			return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] logical_field is invalid", i)
		}
		if b.NodeID == "" {
			return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] node_id is required", i)
		}
		if b.InputKey == "" || strings.ContainsAny(b.InputKey, "\r\n\t") {
			return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] input_key is invalid", i)
		}
		if !b.ValueType.Valid() {
			return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] has unsupported value_type %q", i, b.ValueType)
		}
		nodeObj, exists := nodes[b.NodeID]
		if !exists {
			return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] references missing node %q", i, b.NodeID)
		}
		if inputsMap, ok := nodeObj["inputs"].(map[string]any); ok {
			if existingVal, hasKey := inputsMap[b.InputKey]; hasKey {
				if _, isLinkArray := existingVal.([]any); isLinkArray {
					return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] targets wired link input %s.%s", i, b.NodeID, b.InputKey)
				}
			}
		}

		slotKey := b.NodeID + "\x00" + b.InputKey
		if _, dup := seenNodeSlots[slotKey]; dup {
			return nil, nil, fmt.Errorf("validate comfy workflow: duplicate input binding for %s.%s", b.NodeID, b.InputKey)
		}
		seenNodeSlots[slotKey] = struct{}{}

		if b.MinInt != nil || b.MaxInt != nil {
			if b.ValueType != ComfyValueInt64 {
				return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_int/max_int require int64 value_type", i)
			}
			if b.MinInt != nil && b.MaxInt != nil && *b.MinInt > *b.MaxInt {
				return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_int exceeds max_int", i)
			}
		}
		if b.MinFloat != nil || b.MaxFloat != nil {
			if b.ValueType != ComfyValueFloat64 {
				return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_float/max_float require float64 value_type", i)
			}
			if b.MinFloat != nil && (math.IsNaN(*b.MinFloat) || math.IsInf(*b.MinFloat, 0)) {
				return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_float must be finite", i)
			}
			if b.MaxFloat != nil && (math.IsNaN(*b.MaxFloat) || math.IsInf(*b.MaxFloat, 0)) {
				return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] max_float must be finite", i)
			}
			if b.MinFloat != nil && b.MaxFloat != nil && *b.MinFloat > *b.MaxFloat {
				return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_float exceeds max_float", i)
			}
		}
		if b.RandomizeWhenOmitted && b.ValueType != ComfyValueInt64 {
			return nil, nil, fmt.Errorf("validate comfy workflow: input_bindings[%d] randomize_when_omitted requires int64 value_type", i)
		}

		out = append(out, b)
	}

	mediaSlots, err := SummarizeComfyMediaSlots(out)
	if err != nil {
		return nil, nil, err
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].LogicalField != out[j].LogicalField {
			return out[i].LogicalField < out[j].LogicalField
		}
		if out[i].NodeID != out[j].NodeID {
			return out[i].NodeID < out[j].NodeID
		}
		return out[i].InputKey < out[j].InputKey
	})
	return out, mediaSlots, nil
}

func validateComfyOutputBindings(
	nodes map[string]map[string]any,
	bindings []ComfyOutputBinding,
) ([]ComfyOutputBinding, error) {
	if len(bindings) == 0 {
		return nil, errors.New("validate comfy workflow: at least one output_binding is required")
	}
	out := make([]ComfyOutputBinding, 0, len(bindings))
	seenSlots := make(map[string]struct{}, len(bindings))
	seenNodeOutputs := make(map[string]struct{}, len(bindings))

	for i, raw := range bindings {
		b := ComfyOutputBinding{
			OutputSlot:       strings.TrimSpace(raw.OutputSlot),
			NodeID:           strings.TrimSpace(raw.NodeID),
			OutputKey:        strings.TrimSpace(raw.OutputKey),
			ExpectedMimeType: strings.TrimSpace(raw.ExpectedMimeType),
			Required:         raw.Required,
		}
		if b.OutputSlot == "" || strings.ContainsAny(b.OutputSlot, "\r\n\t") {
			return nil, fmt.Errorf("validate comfy workflow: output_bindings[%d] output_slot is invalid", i)
		}
		if b.NodeID == "" {
			return nil, fmt.Errorf("validate comfy workflow: output_bindings[%d] node_id is required", i)
		}
		if b.OutputKey == "" || strings.ContainsAny(b.OutputKey, "\r\n\t") {
			return nil, fmt.Errorf("validate comfy workflow: output_bindings[%d] output_key is invalid", i)
		}
		if _, exists := nodes[b.NodeID]; !exists {
			return nil, fmt.Errorf("validate comfy workflow: output_bindings[%d] references missing node %q", i, b.NodeID)
		}
		if _, dup := seenSlots[b.OutputSlot]; dup {
			return nil, fmt.Errorf("validate comfy workflow: duplicate output_slot %q", b.OutputSlot)
		}
		seenSlots[b.OutputSlot] = struct{}{}

		nodeOutKey := b.NodeID + "\x00" + b.OutputKey
		if _, dup := seenNodeOutputs[nodeOutKey]; dup {
			return nil, fmt.Errorf("validate comfy workflow: duplicate output binding for %s.%s", b.NodeID, b.OutputKey)
		}
		seenNodeOutputs[nodeOutKey] = struct{}{}

		out = append(out, b)
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].OutputSlot != out[j].OutputSlot {
			return out[i].OutputSlot < out[j].OutputSlot
		}
		if out[i].NodeID != out[j].NodeID {
			return out[i].NodeID < out[j].NodeID
		}
		return out[i].OutputKey < out[j].OutputKey
	})
	return out, nil
}

func computeComfyContentSHA256(
	capabilityContract string,
	supportedFeatures []string,
	tpl ComfyWorkflowTemplate,
) (string, error) {
	payload := struct {
		SchemaVersion       int                  `json:"schema_version"`
		CapabilityContract  string               `json:"capability_contract"`
		SupportedFeatures   []string             `json:"supported_features"`
		APIPromptJSON       string               `json:"api_prompt_json"`
		InputBindings       []ComfyInputBinding  `json:"input_bindings"`
		OutputBindings      []ComfyOutputBinding `json:"output_bindings"`
		RequiredNodeClasses []string             `json:"required_node_classes"`
	}{
		SchemaVersion:       1,
		CapabilityContract:  capabilityContract,
		SupportedFeatures:   supportedFeatures,
		APIPromptJSON:       tpl.APIPromptJSON,
		InputBindings:       tpl.InputBindings,
		OutputBindings:      tpl.OutputBindings,
		RequiredNodeClasses: tpl.RequiredNodeClasses,
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("validate comfy workflow: marshal canonical hash payload: %w", err)
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}
