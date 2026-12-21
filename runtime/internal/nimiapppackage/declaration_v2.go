package nimiapppackage

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/appaccess"
	"github.com/nimiplatform/nimi/runtime/internal/tunnelpath"
	"gopkg.in/yaml.v3"
)

var (
	declaredSlotIDPattern     = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	declaredRouteParamPattern = regexp.MustCompile(`^:[A-Za-z_][A-Za-z0-9_-]*$`)
	admittedCarriers          = map[string]struct{}{
		"managed-web": {},
		"native":      {},
		"web":         {},
		"mobile":      {},
	}
	admittedSurfaceTones = map[string]struct{}{
		"light": {},
		"dark":  {},
		"auto":  {},
	}
	admittedAccessModes = map[string]struct{}{
		"auth-required": {},
		"guest-preview": {},
	}
	admittedSlotRoutes = map[string]struct{}{
		"local":    {},
		"cloud":    {},
		"external": {},
	}
	admittedRouteMethods = map[string]struct{}{
		"GET":     {},
		"POST":    {},
		"PUT":     {},
		"PATCH":   {},
		"DELETE":  {},
		"HEAD":    {},
		"OPTIONS": {},
	}
	allowedDeclaredAISlotKeys = map[string]struct{}{
		"slot_id":             {},
		"capability_contract": {},
		"label":               {},
		"description":         {},
		"required":            {},
		"local_only":          {},
		"allowed_routes":      {},
	}
	allowedDeclaredRemoteAccessKeys = map[string]struct{}{
		"mode":   {},
		"routes": {},
	}
	allowedDeclaredTunnelRouteKeys = map[string]struct{}{
		"path":    {},
		"methods": {},
		"kind":    {},
	}
)

const (
	maxDeclaredAISlots      = 32
	maxDeclaredTunnelRoutes = 128
)

type DeclaredAISlot struct {
	SlotID             string   `yaml:"slot_id" json:"slot_id"`
	CapabilityContract string   `yaml:"capability_contract" json:"capability_contract"`
	Label              string   `yaml:"label,omitempty" json:"label,omitempty"`
	Description        string   `yaml:"description,omitempty" json:"description,omitempty"`
	Required           *bool    `yaml:"required,omitempty" json:"required,omitempty"`
	LocalOnly          bool     `yaml:"local_only,omitempty" json:"local_only,omitempty"`
	AllowedRoutes      []string `yaml:"allowed_routes,omitempty" json:"allowed_routes,omitempty"`
}

// DeclaredAISlotIDs projects the launcher's validated declaration for its child host.
func DeclaredAISlotIDs(slots []DeclaredAISlot) []string {
	ids := make([]string, len(slots))
	for i, slot := range slots {
		ids[i] = slot.SlotID
	}
	return ids
}

func (s DeclaredAISlot) RequiresLocalOnly() bool {
	if s.LocalOnly {
		return true
	}
	return len(s.AllowedRoutes) == 1 && s.AllowedRoutes[0] == "local"
}

type DeclaredTunnelRouteRule struct {
	Path    string   `yaml:"path" json:"path"`
	Methods []string `yaml:"methods,omitempty" json:"methods,omitempty"`
	Kind    string   `yaml:"kind,omitempty" json:"kind,omitempty"`
}

func (r DeclaredTunnelRouteRule) IsWebSocket() bool {
	return r.Kind == "websocket"
}

type DeclaredRemoteAccess struct {
	Mode   string                    `yaml:"mode,omitempty" json:"mode,omitempty"`
	Routes []DeclaredTunnelRouteRule `yaml:"routes,omitempty" json:"routes,omitempty"`
}

type DeclaredLocaleText struct {
	DisplayName string `yaml:"display_name,omitempty" json:"display_name,omitempty"`
	Summary     string `yaml:"summary,omitempty" json:"summary,omitempty"`
}

type ParsedDeclaration struct {
	EmbodimentFormats    []string                      `yaml:"embodiment_formats"`
	AcceptsPCWorkHandoff bool                          `yaml:"accepts_pc_work_handoff"`
	AcceptsPartnerChat   bool                          `yaml:"accepts_partner_chat"`
	CrossOriginIsolation bool                          `yaml:"cross_origin_isolation"`
	SchemaVersion        int                           `yaml:"schema_version"`
	AppID                string                        `yaml:"app_id"`
	Version              string                        `yaml:"version"`
	DisplayName          string                        `yaml:"display_name"`
	Locales              map[string]DeclaredLocaleText `yaml:"locales"`
	SurfaceTone          string                        `yaml:"surface_tone"`
	AccessMode           string                        `yaml:"access_mode"`
	AppAccess            *[]string                     `yaml:"app_access"`
	Carriers             []string                      `yaml:"carriers"`
	AISlots              []DeclaredAISlot              `yaml:"ai_slots"`
	RemoteAccess         *DeclaredRemoteAccess         `yaml:"remote_access"`
	StoragePolicy        *AppInfoStoragePolicy         `yaml:"storage_policy"`
}

func validateEmbodimentFormats(formats, access, carriers []string) error {
	if formats == nil && !slices.Contains(access, "agent.embodiment") {
		return nil
	}
	if len(formats) == 0 || !slices.Contains(access, "agent.embodiment") || (!slices.Contains(carriers, "native") && !slices.Contains(carriers, "managed-web")) {
		return fmt.Errorf("embodiment_formats requires a Desktop receiver with agent.embodiment: %w", ErrInvalidPackage)
	}
	for i, f := range formats {
		if slices.Contains(formats[:i], f) || !slices.Contains([]string{"vrm", "live2d", "vrma", "image", "glb", "self"}, f) || (f == "vrma" && !slices.Contains(formats, "vrm")) {
			return fmt.Errorf("invalid embodiment format: %w", ErrInvalidPackage)
		}
	}
	return nil
}

func validatePartnerChatDeclaration(accepts bool, access, carriers []string) error {
	if accepts && (!slices.Contains(carriers, "native") || !slices.Contains(access, "agent.local") ||
		!slices.Contains(access, "agent.companion") || !slices.Contains(access, "app.activity")) {
		return fmt.Errorf("partner chat requires native, agent.local, agent.companion and app.activity: %w", ErrInvalidPackage)
	}
	return nil
}

func validatePCWorkHandoffDeclaration(accepts bool, access, carriers []string) error {
	if accepts && (!slices.Contains(access, "agent.body.pc") || (!slices.Contains(carriers, "native") && !slices.Contains(carriers, "managed-web"))) {
		return fmt.Errorf("PC work handoff requires agent.body.pc and an installed Desktop carrier: %w", ErrInvalidPackage)
	}
	return nil
}

func validateCrossOriginIsolation(enabled bool, carriers []string) error {
	if enabled && !slices.Contains(carriers, "managed-web") && !slices.Contains(carriers, "web") {
		return fmt.Errorf("cross_origin_isolation requires a managed-web or web carrier: %w", ErrInvalidPackage)
	}
	return nil
}

func (d ParsedDeclaration) EffectiveDisplayName() string {
	if trimmed := strings.TrimSpace(d.DisplayName); trimmed != "" {
		return trimmed
	}
	if en, ok := d.Locales["en"]; ok {
		return strings.TrimSpace(en.DisplayName)
	}
	return ""
}

func (d ParsedDeclaration) HasCarrier(carrier string) bool {
	for _, item := range d.Carriers {
		if item == carrier {
			return true
		}
	}
	return false
}

func (d ParsedDeclaration) SlotRequiresLocalOnly(slotID string) bool {
	normalized := strings.TrimSpace(slotID)
	if normalized == "" {
		normalized = "main"
	}
	for _, slot := range d.AISlots {
		if slot.SlotID == normalized {
			return slot.RequiresLocalOnly()
		}
	}
	return false
}

// ParseDeclarationDocument validates and decodes a nimi.app.yaml (v2) manifest
// without reading retired v1 fields, camelCase aliases, or nimi.app.json.
func ParseDeclarationDocument(raw []byte) (ParsedDeclaration, *yaml.Node, error) {
	var document yaml.Node
	if err := yaml.Unmarshal(raw, &document); err != nil || len(document.Content) != 1 || document.Content[0].Kind != yaml.MappingNode {
		return ParsedDeclaration{}, nil, fmt.Errorf("decode nimiapp declaration: %w", ErrInvalidPackage)
	}
	root := document.Content[0]
	keys := make(map[string]struct{}, len(root.Content)/2)
	for index := 0; index < len(root.Content); index += 2 {
		key := root.Content[index]
		if key.Kind != yaml.ScalarNode || key.Tag != "!!str" || key.Value == "" {
			return ParsedDeclaration{}, nil, fmt.Errorf("decode nimiapp declaration keys: %w", ErrInvalidPackage)
		}
		if _, duplicate := keys[key.Value]; duplicate {
			return ParsedDeclaration{}, nil, fmt.Errorf("decode duplicate nimiapp declaration key %s: %w", key.Value, ErrInvalidPackage)
		}
		keys[key.Value] = struct{}{}
		switch key.Value {
		case "permissions", "platform", "storage", "required_standardized_feature_refs", "ai_config_ui", "summary", "appId", "displayName":
			return ParsedDeclaration{}, nil, fmt.Errorf("decode retired nimiapp declaration key %s: %w", key.Value, ErrInvalidPackage)
		case "local_development":
			if mappingContainsKey(root.Content[index+1], "runtime_scoped_binding_requests") {
				return ParsedDeclaration{}, nil, fmt.Errorf("decode legacy nimiapp Runtime bindings: %w", ErrInvalidPackage)
			}
		case "embodiment_formats":
			if root.Content[index+1].Kind != yaml.SequenceNode {
				return ParsedDeclaration{}, nil, fmt.Errorf("invalid embodiment_formats: %w", ErrInvalidPackage)
			}
		case "accepts_pc_work_handoff", "accepts_partner_chat":
			flag := root.Content[index+1]
			if flag.Kind != yaml.ScalarNode || flag.Tag != "!!bool" {
				return ParsedDeclaration{}, nil, fmt.Errorf("%s must be boolean: %w", root.Content[index].Value, ErrInvalidPackage)
			}
		case "cross_origin_isolation":
			flag := root.Content[index+1]
			if flag.Kind != yaml.ScalarNode || flag.Tag != "!!bool" {
				return ParsedDeclaration{}, nil, fmt.Errorf("cross_origin_isolation must be boolean: %w", ErrInvalidPackage)
			}
		case "ai_slots":
			if err := validateAISlotsYAMLNode(root.Content[index+1]); err != nil {
				return ParsedDeclaration{}, nil, err
			}
		case "remote_access":
			if err := validateRemoteAccessYAMLNode(root.Content[index+1]); err != nil {
				return ParsedDeclaration{}, nil, err
			}
		}
	}
	var parsed ParsedDeclaration
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		return ParsedDeclaration{}, nil, fmt.Errorf("decode nimiapp declaration fields: %w", ErrInvalidPackage)
	}
	if parsed.SchemaVersion != 2 {
		return ParsedDeclaration{}, nil, fmt.Errorf("nimiapp declaration requires schema_version 2 (found %d): %w", parsed.SchemaVersion, ErrInvalidPackage)
	}
	if parsed.SurfaceTone != "" {
		if _, ok := admittedSurfaceTones[parsed.SurfaceTone]; !ok {
			return ParsedDeclaration{}, nil, fmt.Errorf("invalid nimiapp surface_tone %q: %w", parsed.SurfaceTone, ErrInvalidPackage)
		}
	}
	if parsed.AccessMode != "" {
		if _, ok := admittedAccessModes[parsed.AccessMode]; !ok {
			return ParsedDeclaration{}, nil, fmt.Errorf("invalid nimiapp access_mode %q: %w", parsed.AccessMode, ErrInvalidPackage)
		}
	}
	if parsed.AppAccess == nil {
		return ParsedDeclaration{}, nil, fmt.Errorf("decode nimiapp declaration app_access missing: %w", ErrInvalidPackage)
	}
	resolvedAppAccess, _, err := appaccess.ResolveDeclaration(*parsed.AppAccess)
	if err != nil {
		return ParsedDeclaration{}, nil, fmt.Errorf("validate nimiapp declaration app_access: %w", ErrInvalidPackage)
	}
	if err := validateEmbodimentFormats(parsed.EmbodimentFormats, resolvedAppAccess, parsed.Carriers); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if err := validatePartnerChatDeclaration(parsed.AcceptsPartnerChat, resolvedAppAccess, parsed.Carriers); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if err := validatePCWorkHandoffDeclaration(parsed.AcceptsPCWorkHandoff, resolvedAppAccess, parsed.Carriers); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if err := validateCrossOriginIsolation(parsed.CrossOriginIsolation, parsed.Carriers); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if err := validateDeclaredCarriers(parsed.Carriers); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if err := validateDeclaredAISlots(parsed.AISlots); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if err := validateDeclaredRemoteAccess(parsed.RemoteAccess, resolvedAppAccess); err != nil {
		return ParsedDeclaration{}, nil, err
	}
	if parsed.StoragePolicy != nil {
		if err := validateDeclaredStoragePolicy(*parsed.StoragePolicy); err != nil {
			return ParsedDeclaration{}, nil, err
		}
	}
	return parsed, root, nil
}

func validateDeclaredCarriers(carriers []string) error {
	if len(carriers) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(carriers))
	for _, carrier := range carriers {
		if _, ok := admittedCarriers[carrier]; !ok {
			return fmt.Errorf("unsupported nimiapp carrier %q: %w", carrier, ErrInvalidPackage)
		}
		if _, dup := seen[carrier]; dup {
			return fmt.Errorf("duplicate nimiapp carrier %q: %w", carrier, ErrInvalidPackage)
		}
		seen[carrier] = struct{}{}
	}
	return nil
}

func validateAISlotsYAMLNode(node *yaml.Node) error {
	if node == nil || (node.Kind == yaml.ScalarNode && node.Tag == "!!null") {
		return nil
	}
	if node.Kind != yaml.SequenceNode {
		return fmt.Errorf("nimiapp ai_slots must be a sequence: %w", ErrInvalidPackage)
	}
	for _, item := range node.Content {
		if item.Kind != yaml.MappingNode {
			return fmt.Errorf("nimiapp ai_slots entry must be a mapping: %w", ErrInvalidPackage)
		}
		seen := make(map[string]struct{}, len(item.Content)/2)
		for i := 0; i < len(item.Content); i += 2 {
			k := item.Content[i]
			if k.Kind != yaml.ScalarNode || k.Tag != "!!str" || k.Value == "" {
				return fmt.Errorf("invalid nimiapp ai_slots key: %w", ErrInvalidPackage)
			}
			if _, dup := seen[k.Value]; dup {
				return fmt.Errorf("duplicate nimiapp ai_slots key %q: %w", k.Value, ErrInvalidPackage)
			}
			seen[k.Value] = struct{}{}
			if _, ok := allowedDeclaredAISlotKeys[k.Value]; !ok {
				return fmt.Errorf("unsupported nimiapp ai_slots field %q: %w", k.Value, ErrInvalidPackage)
			}
		}
	}
	return nil
}

func validateRemoteAccessYAMLNode(node *yaml.Node) error {
	if node == nil || (node.Kind == yaml.ScalarNode && node.Tag == "!!null") {
		return nil
	}
	if node.Kind != yaml.MappingNode {
		return fmt.Errorf("nimiapp remote_access must be a mapping: %w", ErrInvalidPackage)
	}
	seen := make(map[string]struct{}, len(node.Content)/2)
	for i := 0; i < len(node.Content); i += 2 {
		k := node.Content[i]
		v := node.Content[i+1]
		if k.Kind != yaml.ScalarNode || k.Tag != "!!str" || k.Value == "" {
			return fmt.Errorf("invalid nimiapp remote_access key: %w", ErrInvalidPackage)
		}
		if _, dup := seen[k.Value]; dup {
			return fmt.Errorf("duplicate nimiapp remote_access key %q: %w", k.Value, ErrInvalidPackage)
		}
		seen[k.Value] = struct{}{}
		if k.Value == "wake_on_demand" {
			return fmt.Errorf("decode retired nimiapp remote_access.wake_on_demand: %w", ErrInvalidPackage)
		}
		if _, ok := allowedDeclaredRemoteAccessKeys[k.Value]; !ok {
			return fmt.Errorf("unsupported nimiapp remote_access field %q: %w", k.Value, ErrInvalidPackage)
		}
		if k.Value == "routes" && !(v.Kind == yaml.ScalarNode && v.Tag == "!!null") {
			if v.Kind != yaml.SequenceNode {
				return fmt.Errorf("nimiapp remote_access.routes must be a sequence: %w", ErrInvalidPackage)
			}
			for _, routeNode := range v.Content {
				if routeNode.Kind != yaml.MappingNode {
					return fmt.Errorf("nimiapp remote_access route must be a mapping: %w", ErrInvalidPackage)
				}
				seenRouteKeys := make(map[string]struct{}, len(routeNode.Content)/2)
				for j := 0; j < len(routeNode.Content); j += 2 {
					rk := routeNode.Content[j]
					if rk.Kind != yaml.ScalarNode || rk.Tag != "!!str" || rk.Value == "" {
						return fmt.Errorf("invalid nimiapp remote_access route key: %w", ErrInvalidPackage)
					}
					if _, dup := seenRouteKeys[rk.Value]; dup {
						return fmt.Errorf("duplicate nimiapp remote_access route key %q: %w", rk.Value, ErrInvalidPackage)
					}
					seenRouteKeys[rk.Value] = struct{}{}
					if _, ok := allowedDeclaredTunnelRouteKeys[rk.Value]; !ok {
						return fmt.Errorf("unsupported nimiapp remote_access route field %q: %w", rk.Value, ErrInvalidPackage)
					}
				}
			}
		}
	}
	return nil
}

func validateDeclaredAISlots(slots []DeclaredAISlot) error {
	if len(slots) == 0 {
		return nil
	}
	if len(slots) > maxDeclaredAISlots {
		return fmt.Errorf("nimiapp ai_slots exceeds maximum of %d: %w", maxDeclaredAISlots, ErrInvalidPackage)
	}
	seen := make(map[string]struct{}, len(slots))
	for i := range slots {
		slot := &slots[i]
		if !declaredSlotIDPattern.MatchString(slot.SlotID) {
			return fmt.Errorf("invalid nimiapp ai_slots slot_id %q: %w", slot.SlotID, ErrInvalidPackage)
		}
		if _, dup := seen[slot.SlotID]; dup {
			return fmt.Errorf("duplicate nimiapp ai_slots slot_id %q: %w", slot.SlotID, ErrInvalidPackage)
		}
		seen[slot.SlotID] = struct{}{}
		if !infoText(slot.CapabilityContract, 200) {
			return fmt.Errorf("nimiapp ai_slots %q requires singular capability_contract: %w", slot.SlotID, ErrInvalidPackage)
		}
		if !aicapabilities.IsCanonicalCatalogCapability(slot.CapabilityContract) {
			return fmt.Errorf("nimiapp ai_slots %q capability_contract %q is not a canonical catalog capability: %w", slot.SlotID, slot.CapabilityContract, ErrInvalidPackage)
		}
		if slot.Label != "" && !infoText(slot.Label, 80) {
			return fmt.Errorf("invalid nimiapp ai_slots label %q: %w", slot.Label, ErrInvalidPackage)
		}
		if slot.Description != "" && !infoText(slot.Description, 200) {
			return fmt.Errorf("invalid nimiapp ai_slots description: %w", ErrInvalidPackage)
		}
		if slot.AllowedRoutes != nil && len(slot.AllowedRoutes) == 0 {
			return fmt.Errorf("nimiapp ai_slots %q allowed_routes must be non-empty when present: %w", slot.SlotID, ErrInvalidPackage)
		}
		seenRoutes := make(map[string]struct{}, len(slot.AllowedRoutes))
		for _, route := range slot.AllowedRoutes {
			if _, ok := admittedSlotRoutes[route]; !ok {
				return fmt.Errorf("invalid nimiapp ai_slots allowed_routes entry %q: %w", route, ErrInvalidPackage)
			}
			if _, dup := seenRoutes[route]; dup {
				return fmt.Errorf("duplicate nimiapp ai_slots allowed_routes entry %q: %w", route, ErrInvalidPackage)
			}
			seenRoutes[route] = struct{}{}
			if slot.LocalOnly && route != "local" {
				return fmt.Errorf("nimiapp ai_slots %q mixes local_only with route %q: %w", slot.SlotID, route, ErrInvalidPackage)
			}
		}
	}
	return nil
}

func deriveCapabilityContractRefs(slots []DeclaredAISlot) []string {
	out := make([]string, 0, len(slots))
	seen := make(map[string]struct{}, len(slots))
	for _, slot := range slots {
		if slot.CapabilityContract == "" {
			continue
		}
		if _, dup := seen[slot.CapabilityContract]; !dup {
			seen[slot.CapabilityContract] = struct{}{}
			out = append(out, slot.CapabilityContract)
		}
	}
	return out
}

func validateDeclaredRemoteAccess(cfg *DeclaredRemoteAccess, appAccess []string) error {
	if cfg == nil {
		return nil
	}
	switch cfg.Mode {
	case "", "direct":
		if len(cfg.Routes) > 0 {
			return fmt.Errorf("nimiapp remote_access with mode %q must not declare tunnel routes: %w", cfg.Mode, ErrInvalidPackage)
		}
		return nil
	case "pc-app-tunnel":
	default:
		return fmt.Errorf("invalid nimiapp remote_access.mode %q: %w", cfg.Mode, ErrInvalidPackage)
	}
	hasTunnelAccess := false
	for _, item := range appAccess {
		if item == "remote.tunnel" {
			hasTunnelAccess = true
			break
		}
	}
	if !hasTunnelAccess {
		return fmt.Errorf("nimiapp remote_access.mode pc-app-tunnel requires remote.tunnel in app_access: %w", ErrInvalidPackage)
	}
	if len(cfg.Routes) == 0 {
		return fmt.Errorf("nimiapp remote_access.routes must be non-empty when mode is pc-app-tunnel: %w", ErrInvalidPackage)
	}
	if len(cfg.Routes) > maxDeclaredTunnelRoutes {
		return fmt.Errorf("nimiapp remote_access.routes exceeds maximum of %d: %w", maxDeclaredTunnelRoutes, ErrInvalidPackage)
	}
	seenRouteKeys := make(map[string]struct{}, len(cfg.Routes))
	for i := range cfg.Routes {
		route := &cfg.Routes[i]
		if err := validateDeclaredTunnelRoutePath(route.Path); err != nil {
			return err
		}
		effectiveKind := route.Kind
		if effectiveKind == "" {
			effectiveKind = "http"
		}
		switch effectiveKind {
		case "http":
			if len(route.Methods) == 0 {
				return fmt.Errorf("nimiapp remote_access http route %q requires non-empty methods: %w", route.Path, ErrInvalidPackage)
			}
		case "websocket":
			if len(route.Methods) > 0 {
				return fmt.Errorf("nimiapp remote_access websocket route must not declare HTTP methods: %w", ErrInvalidPackage)
			}
		default:
			return fmt.Errorf("invalid nimiapp remote_access route kind %q: %w", route.Kind, ErrInvalidPackage)
		}
		dedupeKey := effectiveKind + ":" + route.Path
		if _, dup := seenRouteKeys[dedupeKey]; dup {
			return fmt.Errorf("duplicate nimiapp remote_access route %q (%s): %w", route.Path, effectiveKind, ErrInvalidPackage)
		}
		seenRouteKeys[dedupeKey] = struct{}{}
		seenMethods := make(map[string]struct{}, len(route.Methods))
		for _, method := range route.Methods {
			upper := strings.ToUpper(strings.TrimSpace(method))
			if upper != method {
				return fmt.Errorf("invalid nimiapp remote_access route method %q: %w", method, ErrInvalidPackage)
			}
			if _, ok := admittedRouteMethods[upper]; !ok {
				return fmt.Errorf("unsupported nimiapp remote_access route method %q: %w", method, ErrInvalidPackage)
			}
			if _, dup := seenMethods[upper]; dup {
				return fmt.Errorf("duplicate nimiapp remote_access route method %q: %w", method, ErrInvalidPackage)
			}
			seenMethods[upper] = struct{}{}
		}
	}
	return nil
}

func validateDeclaredTunnelRoutePath(routePath string) error {
	if !utf8.ValidString(routePath) || routePath == "" || len(routePath) > 256 ||
		!strings.HasPrefix(routePath, "/") ||
		strings.TrimSpace(routePath) != routePath ||
		strings.ContainsAny(routePath, "?#\\") ||
		strings.Contains(strings.ToLower(routePath), "%5c") ||
		hasControlOrSpace(routePath) {
		return fmt.Errorf("invalid nimiapp remote_access route path %q: %w", routePath, ErrInvalidPackage)
	}
	if routePath == "/" {
		return fmt.Errorf("nimiapp remote_access route path must not be root wildcard %q: %w", routePath, ErrInvalidPackage)
	}
	segments := strings.Split(routePath[1:], "/")
	for index, seg := range segments {
		if seg == "" || seg == "." || seg == ".." {
			return fmt.Errorf("invalid nimiapp remote_access route segment in %q: %w", routePath, ErrInvalidPackage)
		}
		if strings.Contains(seg, "*") {
			return fmt.Errorf("nimiapp remote_access route wildcard forbidden in %q: %w", routePath, ErrInvalidPackage)
		}
		if strings.HasPrefix(seg, ":") && !declaredRouteParamPattern.MatchString(seg) {
			return fmt.Errorf("invalid nimiapp remote_access :param segment in %q: %w", routePath, ErrInvalidPackage)
		}
		decoded, err := url.PathUnescape(seg)
		if err != nil || decoded == "" || decoded == "." || decoded == ".." || strings.ContainsAny(decoded, `/\%`) || hasControlASCII(decoded) {
			return fmt.Errorf("invalid encoded nimiapp remote_access route segment in %q: %w", routePath, ErrInvalidPackage)
		}
		segments[index] = decoded
		if tunnelpath.ReservedSegment(index, segments[0], decoded) {
			return fmt.Errorf("nimiapp remote_access route targets a reserved path %q: %w", routePath, ErrInvalidPackage)
		}
	}
	first := strings.ToLower(segments[0])
	second := ""
	if len(segments) > 1 {
		second = strings.ToLower(segments[1])
	}
	if first == "api" {
		if len(segments) == 1 || strings.HasPrefix(second, ":") {
			return fmt.Errorf("nimiapp remote_access route must not expose blanket /api wildcard %q: %w", routePath, ErrInvalidPackage)
		}

	}
	if first == "v1" && (len(segments) == 1 || strings.HasPrefix(second, ":")) {
		return fmt.Errorf("nimiapp remote_access route must not expose blanket /v1 wildcard %q: %w", routePath, ErrInvalidPackage)
	}
	return nil
}

func hasControlOrSpace(value string) bool {
	for _, r := range value {
		if r <= 0x1f || r == 0x7f || unicode.IsControl(r) || unicode.IsSpace(r) {
			return true
		}
	}
	return false
}

func validateDeclaredStoragePolicy(policy AppInfoStoragePolicy) error {
	switch policy.Kind {
	case "nimi-mediated-default":
		if len(policy.OSStorageDisclosure) > 0 {
			return fmt.Errorf("nimiapp mediated storage policy must not declare disclosures: %w", ErrInvalidPackage)
		}
	case "app-owned-os-storage":
		if len(policy.OSStorageDisclosure) == 0 || len(policy.OSStorageDisclosure) > 40 {
			return fmt.Errorf("nimiapp app-owned-os-storage requires bounded disclosures: %w", ErrInvalidPackage)
		}
		for _, item := range policy.OSStorageDisclosure {
			if !infoText(item.PathPattern, 500) || !infoText(item.Purpose, 500) || !infoText(item.ExpectedSizeBand, 500) {
				return fmt.Errorf("nimiapp storage disclosure item invalid: %w", ErrInvalidPackage)
			}
		}
	default:
		return fmt.Errorf("invalid nimiapp storage_policy kind %q: %w", policy.Kind, ErrInvalidPackage)
	}
	return nil
}

func hasControlASCII(value string) bool {
	for i := 0; i < len(value); i++ {
		if value[i] <= 0x1f || value[i] == 0x7f {
			return true
		}
	}
	return false
}
