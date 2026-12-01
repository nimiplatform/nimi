package runtimeagent

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
)

type sourceMaterializationProfileArrayModeV3 uint8

const (
	sourceMaterializationProfileArraySortedSetV3 sourceMaterializationProfileArrayModeV3 = iota
	sourceMaterializationProfileArraySemanticV3
)

func sourceMaterializationProfileStringV3(value any, path string, nonEmpty bool) (string, error) {
	text, ok := value.(string)
	if !ok {
		return "", sourceMaterializationSchemaErrorV3(path, "must be a string")
	}
	normalized := normalizeSourceMaterializationRealmStringV3(text)
	if nonEmpty && strings.TrimSpace(normalized) == "" {
		return "", sourceMaterializationSchemaErrorV3(path, "must be non-empty after Realm normalization")
	}
	return normalized, nil
}

func sourceMaterializationProfileRequiredStringV3(value any, path string) error {
	_, err := sourceMaterializationProfileStringV3(value, path, true)
	return err
}

func sourceMaterializationProfileOptionalStringV3(record map[string]any, field, path string, nonEmpty bool) error {
	value, exists := record[field]
	if !exists {
		return nil
	}
	_, err := sourceMaterializationProfileStringV3(value, path, nonEmpty)
	return err
}

func sourceMaterializationProfileConstStringV3(value any, path, expected string) error {
	text, err := sourceMaterializationProfileStringV3(value, path, true)
	if err != nil {
		return err
	}
	if text != expected {
		return sourceMaterializationSchemaErrorV3(path, "does not match the admitted schema constant")
	}
	return nil
}

func sourceMaterializationProfileHashStringV3(value any, path string) error {
	text, ok := value.(string)
	if !ok || !isLowerSHA256V3(text) {
		return sourceMaterializationSchemaErrorV3(path, "must be a lowercase SHA-256 digest")
	}
	return nil
}

func sourceMaterializationProfileFiniteNumberV3(value any, path string) error {
	number, ok := value.(json.Number)
	if !ok {
		return sourceMaterializationSchemaErrorV3(path, "must be a finite JSON number")
	}
	if _, err := number.Float64(); err != nil {
		return sourceMaterializationSchemaErrorV3(path, "must be a finite JSON number")
	}
	return nil
}

func sourceMaterializationProfileStringArrayV3(value any, path string, mode sourceMaterializationProfileArrayModeV3) error {
	items, err := sourceMaterializationArrayV3(value, path, 16384, true)
	if err != nil {
		return err
	}
	seen := make(map[string]struct{}, len(items))
	previous := ""
	for index, item := range items {
		itemPath := fmt.Sprintf("%s[%d]", path, index)
		text, err := sourceMaterializationProfileStringV3(item, itemPath, false)
		if err != nil {
			return err
		}
		if _, duplicate := seen[text]; duplicate {
			return sourceMaterializationSchemaErrorV3(itemPath, "duplicates a normalized array value")
		}
		seen[text] = struct{}{}
		if mode == sourceMaterializationProfileArraySortedSetV3 && index > 0 && text < previous {
			return sourceMaterializationSchemaErrorV3(itemPath, "violates normalized UTF-8 byte order")
		}
		previous = text
	}
	return nil
}

func sourceMaterializationProfileStableOrderV3(ids []string, path string) error {
	seen := make(map[string]struct{}, len(ids))
	previous := ""
	for index, id := range ids {
		normalized := normalizeSourceMaterializationRealmStringV3(id)
		itemPath := fmt.Sprintf("%s[%d]", path, index)
		if _, duplicate := seen[normalized]; duplicate {
			return sourceMaterializationSchemaErrorV3(itemPath, "duplicates a normalized stable id")
		}
		seen[normalized] = struct{}{}
		if index > 0 && normalized < previous {
			return sourceMaterializationSchemaErrorV3(itemPath, "violates normalized stable-id byte order")
		}
		previous = normalized
	}
	return nil
}

func sourceMaterializationUnsafeResourceRefIDV3(value string) bool {
	normalized := normalizeSourceMaterializationRealmStringV3(value)
	return sourceMaterializationResourceSchemeV3.MatchString(normalized) ||
		strings.ContainsAny(normalized, "?&#") || sourceMaterializationResourceCredentialV3.MatchString(normalized)
}

func validateSourceMaterializationProfileAssetRefsV3(value any, path string, external bool) error {
	items, err := sourceMaterializationArrayV3(value, path, 16384, true)
	if err != nil {
		return err
	}
	stableIDs := make([]string, 0, len(items))
	for index, item := range items {
		itemPath := fmt.Sprintf("%s[%d]", path, index)
		required := []string{"refId", "kind"}
		if external {
			required = append(required, "uri")
		}
		entry, err := sourceMaterializationClosedObjectV3(item, itemPath, required, []string{"purpose", "label"})
		if err != nil {
			return err
		}
		stableID, err := sourceMaterializationProfileStringV3(entry["refId"], itemPath+".refId", true)
		if err != nil {
			return err
		}
		if !external && sourceMaterializationUnsafeResourceRefIDV3(stableID) {
			return sourceMaterializationSchemaErrorV3(itemPath+".refId", "must be a stable resource id")
		}
		stableIDs = append(stableIDs, stableID)
		if err := sourceMaterializationProfileRequiredStringV3(entry["kind"], itemPath+".kind"); err != nil {
			return err
		}
		for _, field := range []string{"purpose", "label"} {
			if err := sourceMaterializationProfileOptionalStringV3(entry, field, itemPath+"."+field, false); err != nil {
				return err
			}
		}
		if external {
			uri, err := sourceMaterializationProfileStringV3(entry["uri"], itemPath+".uri", true)
			if err != nil {
				return err
			}
			if err := validateSourceMaterializationStableExternalURI(uri, itemPath+".uri"); err != nil {
				return err
			}
		}
	}
	return sourceMaterializationProfileStableOrderV3(stableIDs, path)
}

func validateSourceMaterializationProfileAssetIntentsV3(value any, path string) error {
	items, err := sourceMaterializationArrayV3(value, path, 16384, true)
	if err != nil {
		return err
	}
	stableIDs := make([]string, 0, len(items))
	for index, item := range items {
		itemPath := fmt.Sprintf("%s[%d]", path, index)
		entry, err := sourceMaterializationClosedObjectV3(item, itemPath, []string{"intentId", "kind"}, []string{"summary"})
		if err != nil {
			return err
		}
		stableID, err := sourceMaterializationProfileStringV3(entry["intentId"], itemPath+".intentId", true)
		if err != nil {
			return err
		}
		stableIDs = append(stableIDs, stableID)
		if err := sourceMaterializationProfileRequiredStringV3(entry["kind"], itemPath+".kind"); err != nil {
			return err
		}
		if err := sourceMaterializationProfileOptionalStringV3(entry, "summary", itemPath+".summary", false); err != nil {
			return err
		}
	}
	return sourceMaterializationProfileStableOrderV3(stableIDs, path)
}

func validateSourceMaterializationStableExternalURI(value, path string) error {
	if value != strings.TrimSpace(value) {
		return sourceMaterializationSchemaErrorV3(path, "must be a canonical absolute HTTPS URI")
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" {
		return sourceMaterializationSchemaErrorV3(path, "must be an absolute HTTPS URI")
	}
	if parsed.User != nil {
		return sourceMaterializationSchemaErrorV3(path, "must not carry userinfo credentials")
	}
	if parsed.Fragment != "" {
		return sourceMaterializationSchemaErrorV3(path, "must not carry a fragment")
	}
	if sourceMaterializationEncodedCredentialSeparatorV3.MatchString(value) {
		return sourceMaterializationSchemaErrorV3(path, "must not carry credential or expiring-signature query parameters")
	}
	for name := range parsed.Query() {
		if sourceMaterializationCredentialParameterV3.MatchString(name) {
			return sourceMaterializationSchemaErrorV3(path, "must not carry credential or expiring-signature query parameters")
		}
	}
	return nil
}

func validateSourceMaterializationProfileExtensionJSONV3(value any, path string) error {
	switch typed := value.(type) {
	case nil:
		return sourceMaterializationSchemaErrorV3(path, "must not be null")
	case bool, string:
		return nil
	case json.Number:
		return sourceMaterializationProfileFiniteNumberV3(typed, path)
	case []any:
		for index, child := range typed {
			if err := validateSourceMaterializationProfileExtensionJSONV3(child, fmt.Sprintf("%s[%d]", path, index)); err != nil {
				return err
			}
		}
		return nil
	case map[string]any:
		for key, child := range typed {
			if err := validateSourceMaterializationProfileExtensionJSONV3(child, path+"."+key); err != nil {
				return err
			}
		}
		return nil
	default:
		return sourceMaterializationSchemaErrorV3(path, "must contain only admitted non-null JSON values")
	}
}

func validateSourceMaterializationProfileCoverageShapeV3(value any, path string) error {
	coverage, err := sourceMaterializationClosedObjectV3(value, path, []string{"manifestSchemaVersion", "requiredSections", "optionalSections", "requiredRefs", "optionalRefs", "diagnostics", "aggregateStatus", "profileCoverageHash"}, nil)
	if err != nil {
		return err
	}
	if err := sourceMaterializationProfileConstStringV3(coverage["manifestSchemaVersion"], path+".manifestSchemaVersion", "realm.character-profile-coverage/v1"); err != nil {
		return err
	}
	if err := sourceMaterializationProfileEnumStringV3(coverage["aggregateStatus"], path+".aggregateStatus", "complete", "incomplete", "invalid"); err != nil {
		return err
	}
	if err := sourceMaterializationProfileHashStringV3(coverage["profileCoverageHash"], path+".profileCoverageHash"); err != nil {
		return err
	}
	for _, field := range []string{"requiredSections", "optionalSections"} {
		items, err := sourceMaterializationArrayV3(coverage[field], path+"."+field, 16384, true)
		if err != nil {
			return err
		}
		for index, item := range items {
			itemPath := fmt.Sprintf("%s.%s[%d]", path, field, index)
			entry, err := sourceMaterializationClosedObjectV3(item, itemPath, []string{"path", "state"}, nil)
			if err != nil {
				return err
			}
			if err := validateSourceMaterializationProfileCoveragePathV3(entry["path"], itemPath+".path"); err != nil {
				return err
			}
			if err := sourceMaterializationProfileEnumStringV3(entry["state"], itemPath+".state", "present", "missing", "empty", "invalid"); err != nil {
				return err
			}
		}
	}
	for _, field := range []string{"requiredRefs", "optionalRefs"} {
		items, err := sourceMaterializationArrayV3(coverage[field], path+"."+field, 16384, true)
		if err != nil {
			return err
		}
		for index, item := range items {
			itemPath := fmt.Sprintf("%s.%s[%d]", path, field, index)
			entry, err := sourceMaterializationClosedObjectV3(item, itemPath, []string{"path", "refKind", "refId", "state"}, nil)
			if err != nil {
				return err
			}
			if err := validateSourceMaterializationProfileCoveragePathV3(entry["path"], itemPath+".path"); err != nil {
				return err
			}
			if err := sourceMaterializationProfileRequiredStringV3(entry["refKind"], itemPath+".refKind"); err != nil {
				return err
			}
			if _, err := sourceMaterializationProfileStringV3(entry["refId"], itemPath+".refId", false); err != nil {
				return err
			}
			if err := sourceMaterializationProfileEnumStringV3(entry["state"], itemPath+".state", "resolved", "missing", "empty", "invalid"); err != nil {
				return err
			}
		}
	}
	diagnostics, err := sourceMaterializationArrayV3(coverage["diagnostics"], path+".diagnostics", 16384, true)
	if err != nil {
		return err
	}
	for index, item := range diagnostics {
		itemPath := fmt.Sprintf("%s.diagnostics[%d]", path, index)
		entry, err := sourceMaterializationClosedObjectV3(item, itemPath, []string{"path", "code", "message"}, nil)
		if err != nil {
			return err
		}
		if err := validateSourceMaterializationProfileCoveragePathV3(entry["path"], itemPath+".path"); err != nil {
			return err
		}
		for _, field := range []string{"code", "message"} {
			if err := sourceMaterializationProfileRequiredStringV3(entry[field], itemPath+"."+field); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateSourceMaterializationProfileCoveragePathV3(value any, path string) error {
	text, err := sourceMaterializationProfileStringV3(value, path, true)
	if err != nil {
		return err
	}
	root := text
	if index := strings.IndexByte(root, '.'); index >= 0 {
		root = root[:index]
	}
	switch root {
	case "identity", "presentation", "narrative", "psychology", "knowledge",
		"relationships", "capabilities", "interactionProfile", "assets", "authoring":
		return nil
	default:
		return sourceMaterializationSchemaErrorV3(path, "must target an admitted CharacterProfileCore section")
	}
}

func sourceMaterializationProfileEnumStringV3(value any, path string, admitted ...string) error {
	text, err := sourceMaterializationProfileStringV3(value, path, true)
	if err != nil {
		return err
	}
	for _, candidate := range admitted {
		if text == candidate {
			return nil
		}
	}
	return sourceMaterializationSchemaErrorV3(path, "is not an admitted enum value")
}

func sourceMaterializationClosedObjectV3(value any, path string, required, optional []string) (map[string]any, error) {
	record, ok := value.(map[string]any)
	if !ok {
		return nil, sourceMaterializationSchemaErrorV3(path, "must be an object")
	}
	allowed := make(map[string]struct{}, len(required)+len(optional))
	for _, key := range required {
		allowed[key] = struct{}{}
		if _, exists := record[key]; !exists {
			return nil, sourceMaterializationSchemaErrorV3(path+"."+key, "is required")
		}
	}
	for _, key := range optional {
		allowed[key] = struct{}{}
	}
	for key := range record {
		if _, exists := allowed[key]; !exists {
			return nil, sourceMaterializationSchemaErrorV3(path+"."+key, "is not admitted")
		}
	}
	return record, nil
}

func sourceMaterializationArrayV3(value any, path string, max uint64, allowEmpty bool) ([]any, error) {
	items, ok := value.([]any)
	if !ok {
		return nil, sourceMaterializationSchemaErrorV3(path, "must be an array")
	}
	if (!allowEmpty && len(items) == 0) || uint64(len(items)) > max {
		return nil, sourceMaterializationSchemaErrorV3(path, "has an inadmissible element count")
	}
	return items, nil
}

func validateSourceMaterializationNormalizedKeysV3(value any, path string) error {
	switch typed := value.(type) {
	case map[string]any:
		seen := make(map[string]struct{}, len(typed))
		for key, child := range typed {
			normalized := normalizeSourceMaterializationRealmStringV3(key)
			if _, duplicate := seen[normalized]; duplicate {
				return fmt.Errorf("%s contains duplicate normalized object key %q", path, normalized)
			}
			seen[normalized] = struct{}{}
			if err := validateSourceMaterializationNormalizedKeysV3(child, path+"."+normalized); err != nil {
				return err
			}
		}
	case []any:
		for index, child := range typed {
			if err := validateSourceMaterializationNormalizedKeysV3(child, fmt.Sprintf("%s[%d]", path, index)); err != nil {
				return err
			}
		}
	}
	return nil
}

func sourceMaterializationSchemaErrorV3(path, message string) error {
	return sourceMaterializationV3Error(sourceMaterializationFailurePacketContractV3, "%s %s", path, message)
}
