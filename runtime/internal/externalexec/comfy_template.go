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
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

const maxComfyWorkflowJSONBytes = 4 * 1024 * 1024

// ValidatedComfyWorkflow carries the normalized ComfyUI template, derived
// required node classes, normalized supported features, and canonical content digest.
type ValidatedComfyWorkflow struct {
	Template          ComfyWorkflowTemplate
	SupportedFeatures []string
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

	normalizedFeatures, hasInputImageFeature, err := normalizeComfySupportedFeatures(capabilityContract, supportedFeatures)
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

	normalizedInputs, hasImageRefBinding, err := validateComfyInputBindings(nodes, tpl.InputBindings)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}
	if hasInputImageFeature && !hasImageRefBinding {
		return ValidatedComfyWorkflow{}, errors.New("validate comfy workflow: supported_features declares input.image without an image_ref input binding")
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

	digest, err := computeComfyContentSHA256(capabilityContract, normalizedFeatures, normalizedTemplate)
	if err != nil {
		return ValidatedComfyWorkflow{}, err
	}

	return ValidatedComfyWorkflow{
		Template:          normalizedTemplate,
		SupportedFeatures: normalizedFeatures,
		ContentSHA256:     digest,
	}, nil
}

func normalizeComfySupportedFeatures(capabilityContract string, features []string) ([]string, bool, error) {
	if len(features) == 0 {
		return nil, false, nil
	}
	seen := make(map[string]struct{}, len(features))
	out := make([]string, 0, len(features))
	hasInputImage := false
	for _, raw := range features {
		feature := strings.TrimSpace(raw)
		if feature == "" {
			return nil, false, errors.New("validate comfy workflow: supported_features contains empty entry")
		}
		if !aicapabilities.SupportsStandardizedFeature(capabilityContract, feature) {
			return nil, false, fmt.Errorf("validate comfy workflow: unsupported feature %q for %q", feature, capabilityContract)
		}
		if _, exists := seen[feature]; exists {
			continue
		}
		seen[feature] = struct{}{}
		out = append(out, feature)
		if feature == aicapabilities.FeatureInputImage {
			hasInputImage = true
		}
	}
	sort.Strings(out)
	return out, hasInputImage, nil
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
) ([]ComfyInputBinding, bool, error) {
	out := make([]ComfyInputBinding, 0, len(bindings))
	seenNodeSlots := make(map[string]struct{}, len(bindings))
	hasImageRef := false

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
			return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] logical_field is invalid", i)
		}
		if b.NodeID == "" {
			return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] node_id is required", i)
		}
		if b.InputKey == "" || strings.ContainsAny(b.InputKey, "\r\n\t") {
			return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] input_key is invalid", i)
		}
		if !b.ValueType.Valid() {
			return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] has unsupported value_type %q", i, b.ValueType)
		}
		nodeObj, exists := nodes[b.NodeID]
		if !exists {
			return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] references missing node %q", i, b.NodeID)
		}
		if inputsMap, ok := nodeObj["inputs"].(map[string]any); ok {
			if existingVal, hasKey := inputsMap[b.InputKey]; hasKey {
				if _, isLinkArray := existingVal.([]any); isLinkArray {
					return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] targets wired link input %s.%s", i, b.NodeID, b.InputKey)
				}
			}
		}

		slotKey := b.NodeID + "\x00" + b.InputKey
		if _, dup := seenNodeSlots[slotKey]; dup {
			return nil, false, fmt.Errorf("validate comfy workflow: duplicate input binding for %s.%s", b.NodeID, b.InputKey)
		}
		seenNodeSlots[slotKey] = struct{}{}

		if b.MinInt != nil || b.MaxInt != nil {
			if b.ValueType != ComfyValueInt64 {
				return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_int/max_int require int64 value_type", i)
			}
			if b.MinInt != nil && b.MaxInt != nil && *b.MinInt > *b.MaxInt {
				return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_int exceeds max_int", i)
			}
		}
		if b.MinFloat != nil || b.MaxFloat != nil {
			if b.ValueType != ComfyValueFloat64 {
				return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_float/max_float require float64 value_type", i)
			}
			if b.MinFloat != nil && (math.IsNaN(*b.MinFloat) || math.IsInf(*b.MinFloat, 0)) {
				return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_float must be finite", i)
			}
			if b.MaxFloat != nil && (math.IsNaN(*b.MaxFloat) || math.IsInf(*b.MaxFloat, 0)) {
				return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] max_float must be finite", i)
			}
			if b.MinFloat != nil && b.MaxFloat != nil && *b.MinFloat > *b.MaxFloat {
				return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] min_float exceeds max_float", i)
			}
		}
		if b.RandomizeWhenOmitted && b.ValueType != ComfyValueInt64 {
			return nil, false, fmt.Errorf("validate comfy workflow: input_bindings[%d] randomize_when_omitted requires int64 value_type", i)
		}
		if b.ValueType == ComfyValueImageRef {
			hasImageRef = true
		}

		out = append(out, b)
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
	return out, hasImageRef, nil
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
