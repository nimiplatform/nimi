package nimiapppackage

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/png"
	"net/url"
	"reflect"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/nimiplatform/nimi/runtime/internal/appaccess"
	"github.com/nimiplatform/nimi/runtime/internal/appidentity"
	"github.com/nimiplatform/nimi/runtime/internal/appsafety"
	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	"gopkg.in/yaml.v3"
)

const MaxAppInfoBytes = 1024 * 1024

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042d
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-043c
type AppInfo struct {
	EmbodimentFormats      []string              `json:"embodiment_formats,omitempty"`
	AcceptsPCWorkHandoff   bool                  `json:"accepts_pc_work_handoff,omitempty"`
	AcceptsPartnerChat     bool                  `json:"accepts_partner_chat,omitempty"`
	Format                 string                `json:"format"`
	AppID                  string                `json:"app_id"`
	Version                string                `json:"version"`
	TargetID               string                `json:"target_id"`
	DisplayName            string                `json:"display_name"`
	Summary                string                `json:"summary"`
	Icon                   AppInfoIcon           `json:"icon"`
	ReadmeMarkdown         string                `json:"readme_markdown"`
	ReleaseNotesMarkdown   string                `json:"release_notes_markdown"`
	License                AppInfoLicense        `json:"license"`
	Carriers               []string              `json:"carriers"`
	SurfaceTone            string                `json:"surface_tone"`
	AccessMode             string                `json:"access_mode"`
	AppAccess              []string              `json:"app_access"`
	AISlots                []DeclaredAISlot      `json:"ai_slots"`
	CapabilityContractRefs []string              `json:"capability_contract_refs"`
	RemoteAccess           *DeclaredRemoteAccess `json:"remote_access,omitempty"`
	StoragePolicy          AppInfoStoragePolicy  `json:"storage_policy"`
	Author                 string                `json:"author"`
	HomepageURL            string                `json:"homepage_url"`
	SupportURL             string                `json:"support_url"`
	// Optional publisher safety declaration; nil means undeclared. The same v1
	// parser reads documents with and without it.
	SafetyProfile *appsafety.Profile   `json:"safety_profile,omitempty"`
	Localization  *AppInfoLocalization `json:"localization,omitempty"`
}

type AppInfoLocalization struct {
	DefaultLocale string                       `json:"default_locale"`
	Locales       map[string]AppInfoLocaleText `json:"locales"`
}

type AppInfoLocaleText struct {
	DisplayName          string `json:"display_name"`
	Summary              string `json:"summary"`
	IntroductionMarkdown string `json:"introduction_markdown,omitempty"`
}

type AppInfoIcon struct {
	MediaType  string `json:"media_type"`
	DataBase64 string `json:"data_base64"`
}
type AppInfoLicense struct {
	Identifier string `json:"identifier"`
	Text       string `json:"text"`
}
type AppInfoStorageDisclosure struct {
	PathPattern      string `json:"path_pattern" yaml:"path_pattern"`
	Purpose          string `json:"purpose" yaml:"purpose"`
	ExpectedSizeBand string `json:"expected_size_band" yaml:"expected_size_band"`
}
type AppInfoStoragePolicy struct {
	Kind                string                     `json:"kind" yaml:"kind"`
	OSStorageDisclosure []AppInfoStorageDisclosure `json:"os_storage_disclosure" yaml:"os_storage_disclosure"`
}
type AppInfoExpectation struct {
	SHA256                 string
	DisplayName            string
	LicenseIdentifier      string
	CapabilityContractRefs []string
	StoragePolicy          AppInfoStoragePolicy
	SafetyProfile          *appsafety.Profile
}

func ParseAppInfo(raw []byte) (AppInfo, error) {
	var info AppInfo
	invalid := func(field string) (AppInfo, error) {
		return AppInfo{}, fmt.Errorf("App info %s: %w", field, ErrInvalidPackage)
	}
	// A missing capability flag is false. A supplied non-boolean is a malformed package.
	document := struct {
		*AppInfo
		Receiver     json.RawMessage `json:"accepts_pc_work_handoff"`
		ChatReceiver json.RawMessage `json:"accepts_partner_chat"`
	}{AppInfo: &info}
	if len(raw) == 0 || len(raw) > MaxAppInfoBytes || !utf8.Valid(raw) || jsonstrict.Decode(raw, &document) != nil {
		return invalid("document")
	}
	switch string(document.Receiver) {
	case "", "false":
	case "true":
		info.AcceptsPCWorkHandoff = true
	default:
		return invalid("accepts_pc_work_handoff")
	}
	switch string(document.ChatReceiver) {
	case "", "false":
	case "true":
		info.AcceptsPartnerChat = true
	default:
		return invalid("accepts_partner_chat")
	}
	if info.Format != "nimi.app-info/v1" || !appidentity.Valid(info.AppID) || !infoText(info.Version, 200) || !infoText(info.TargetID, 200) {
		return invalid("identity or format")
	}
	if !infoText(info.DisplayName, 120) || !infoText(info.Summary, 280) {
		return invalid("display name or summary")
	}
	if info.Icon.MediaType != "image/png" {
		return invalid("icon media type")
	}
	icon, err := base64.StdEncoding.Strict().DecodeString(info.Icon.DataBase64)
	if err != nil || base64.StdEncoding.EncodeToString(icon) != info.Icon.DataBase64 {
		return invalid("icon encoding")
	}
	if err := ValidateAppIcon(icon); err != nil {
		return AppInfo{}, err
	}
	if !infoDocument(info.ReadmeMarkdown, 96*1024) || (info.ReleaseNotesMarkdown != "" && !infoDocument(info.ReleaseNotesMarkdown, 32*1024)) || !infoDocument(info.License.Text, 128*1024) || !infoText(info.License.Identifier, 200) {
		return invalid("documentation or license")
	}
	if !infoRefs(info.AppAccess) || !infoRefs(info.CapabilityContractRefs) {
		return invalid("requirements declaration")
	}
	if _, _, err := appaccess.ResolveDeclaration(info.AppAccess); err != nil {
		return invalid("App Access declaration")
	}
	if err := validateEmbodimentFormats(info.EmbodimentFormats, info.AppAccess, info.Carriers); err != nil {
		return AppInfo{}, err
	}
	if err := validatePartnerChatDeclaration(info.AcceptsPartnerChat, info.AppAccess, info.Carriers); err != nil {
		return AppInfo{}, err
	}
	if err := validatePCWorkHandoffDeclaration(info.AcceptsPCWorkHandoff, info.AppAccess, info.Carriers); err != nil {
		return AppInfo{}, err
	}
	if len(info.Carriers) == 0 || validateDeclaredCarriers(info.Carriers) != nil {
		return invalid("carriers")
	}
	if _, ok := admittedSurfaceTones[info.SurfaceTone]; !ok {
		return invalid("surface_tone")
	}
	if _, ok := admittedAccessModes[info.AccessMode]; !ok {
		return invalid("access_mode")
	}
	if info.AISlots == nil {
		return invalid("ai_slots")
	}
	if err := validateDeclaredAISlots(info.AISlots); err != nil {
		return invalid("ai_slots")
	}
	for _, slot := range info.AISlots {
		if !infoText(slot.CapabilityContract, 200) {
			return invalid("ai_slots capability_contract")
		}
	}
	if !equalStrings(deriveCapabilityContractRefs(info.AISlots), info.CapabilityContractRefs) {
		return invalid("capability_contract_refs derived from ai_slots")
	}
	if info.RemoteAccess != nil {
		if info.RemoteAccess.Mode == "" {
			return invalid("remote_access mode")
		}
		if err := validateDeclaredRemoteAccess(info.RemoteAccess, info.AppAccess); err != nil {
			return invalid("remote_access")
		}
	}
	switch info.StoragePolicy.Kind {
	case "nimi-mediated-default":
		if info.StoragePolicy.OSStorageDisclosure != nil {
			return invalid("mediated storage disclosure")
		}
	case "app-owned-os-storage":
		if len(info.StoragePolicy.OSStorageDisclosure) == 0 || len(info.StoragePolicy.OSStorageDisclosure) > 40 {
			return invalid("OS storage disclosure")
		}
		for _, item := range info.StoragePolicy.OSStorageDisclosure {
			if !infoText(item.PathPattern, 500) || !infoText(item.Purpose, 500) || !infoText(item.ExpectedSizeBand, 500) {
				return invalid("OS storage item")
			}
		}
	default:
		return invalid("storage kind")
	}
	if (info.Author != "" && !infoText(info.Author, 200)) || !infoURL(info.HomepageURL) || !infoURL(info.SupportURL) {
		return invalid("author or links")
	}
	if err := appsafety.Validate(info.SafetyProfile); err != nil {
		return invalid(err.Error())
	}
	if loc := info.Localization; loc != nil {
		if !validAppInfoLocale(loc.DefaultLocale) || len(loc.Locales) == 0 || len(loc.Locales) > 16 {
			return invalid("localization language declaration")
		}
		if _, ok := loc.Locales[loc.DefaultLocale]; !ok {
			return invalid("localization default_locale missing from locales")
		}
		for key, entry := range loc.Locales {
			introOK := entry.IntroductionMarkdown == ""
			if key == loc.DefaultLocale || entry.IntroductionMarkdown != "" {
				introOK = infoDocument(entry.IntroductionMarkdown, 96*1024)
			}
			if !validAppInfoLocale(key) || !infoText(entry.DisplayName, 120) ||
				!infoText(entry.Summary, 280) || !introOK {
				return invalid("localization text for " + key)
			}
		}
	}
	return info, nil
}

var appInfoLocalePattern = regexp.MustCompile(`^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$`)

func validAppInfoLocale(value string) bool {
	return len(value) <= 16 && appInfoLocalePattern.MatchString(value)
}

func infoText(value string, max int) bool {
	return utf8.ValidString(value) && value != "" && strings.TrimSpace(value) == value && !strings.ContainsAny(value, "\x00\r\n") && utf8.RuneCountInString(value) <= max
}
func infoDocument(value string, max int) bool {
	return utf8.ValidString(value) && strings.TrimSpace(value) != "" && len(value) <= max && !strings.ContainsRune(value, 0)
}
func infoRefs(refs []string) bool {
	if refs == nil {
		return false
	}
	seen := make(map[string]bool, len(refs))
	for _, ref := range refs {
		if !infoText(ref, 200) || seen[ref] {
			return false
		}
		seen[ref] = true
	}
	return true
}
func infoURL(value string) bool {
	if value == "" {
		return true
	}
	u, err := url.Parse(value)
	return infoText(value, 2048) && err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}

func ValidateAppIcon(raw []byte) error {
	invalid := fmt.Errorf("App icon must be a complete, visible, square static PNG (128–1024 px, at most 512 KiB): %w", ErrInvalidPackage)
	if len(raw) < 33 || len(raw) > 512*1024 || !bytes.Equal(raw[:8], []byte("\x89PNG\r\n\x1a\n")) {
		return invalid
	}
	ended := false
	for offset := 8; offset+12 <= len(raw); {
		size := uint64(binary.BigEndian.Uint32(raw[offset:]))
		if size+12 > uint64(len(raw)-offset) {
			return invalid
		}
		kind := string(raw[offset+4 : offset+8])
		if kind == "acTL" {
			return invalid
		}
		offset += int(size) + 12
		if kind == "IEND" {
			ended = size == 0 && offset == len(raw)
			break
		}
	}
	if !ended {
		return invalid
	}
	config, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil || config.Width < 128 || config.Width > 1024 || config.Width != config.Height {
		return invalid
	}
	decoded, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		return invalid
	}
	for y := 0; y < config.Height; y++ {
		for x := 0; x < config.Width; x++ {
			_, _, _, alpha := decoded.At(x, y).RGBA()
			if alpha != 0 {
				return nil
			}
		}
	}
	return invalid
}

func ValidateAppInfoSelection(info AppInfo, raw []byte, expected Expected) error {
	if info.AppID != expected.AppID || info.Version != expected.Version || info.TargetID != expected.TargetID || !equalStrings(info.AppAccess, expected.AppAccess) {
		return fmt.Errorf("App info selection differs: %w", ErrInvalidPackage)
	}
	if approved := expected.AppInfo; approved != nil {
		digest := sha256.Sum256(raw)
		if hex.EncodeToString(digest[:]) != approved.SHA256 || info.DisplayName != approved.DisplayName || info.License.Identifier != approved.LicenseIdentifier || !equalStrings(info.CapabilityContractRefs, approved.CapabilityContractRefs) || !reflect.DeepEqual(info.StoragePolicy, approved.StoragePolicy) || !appsafety.Equal(info.SafetyProfile, approved.SafetyProfile) {
			return fmt.Errorf("App info differs from reviewed target: %w", ErrPackageIntegrity)
		}
	}
	return nil
}

func validateAppInfoDeclaration(info AppInfo, declarationRaw, licenseRaw []byte) error {
	var declaration struct {
		EmbodimentFormats    []string `yaml:"embodiment_formats"`
		AcceptsPCWorkHandoff bool     `yaml:"accepts_pc_work_handoff"`
		AcceptsPartnerChat   bool     `yaml:"accepts_partner_chat"`
		DisplayName          string   `yaml:"display_name"`
		Locales              map[string]struct {
			DisplayName string `yaml:"display_name"`
		} `yaml:"locales"`
		Carriers               []string              `yaml:"carriers"`
		SurfaceTone            string                `yaml:"surface_tone"`
		AccessMode             string                `yaml:"access_mode"`
		AISlots                []DeclaredAISlot      `yaml:"ai_slots"`
		CapabilityContractRefs []string              `yaml:"capability_contract_refs"`
		RemoteAccess           *DeclaredRemoteAccess `yaml:"remote_access"`
		StoragePolicy          AppInfoStoragePolicy  `yaml:"storage_policy"`
		SafetyProfile          *appsafety.Profile    `yaml:"safety_profile"`
	}
	if yaml.Unmarshal(declarationRaw, &declaration) != nil {
		return fmt.Errorf("App info differs from packaged declaration or LICENSE: %w", ErrInvalidPackage)
	}
	declDisplayName := declaration.DisplayName
	if declDisplayName == "" {
		declDisplayName = declaration.Locales["en"].DisplayName
	}
	declCaps := declaration.CapabilityContractRefs
	if declCaps == nil {
		declCaps = deriveCapabilityContractRefs(declaration.AISlots)
	}
	if !equalStrings(declaration.EmbodimentFormats, info.EmbodimentFormats) || declDisplayName != info.DisplayName || declaration.AcceptsPCWorkHandoff != info.AcceptsPCWorkHandoff || declaration.AcceptsPartnerChat != info.AcceptsPartnerChat ||
		!equalStrings(declCaps, info.CapabilityContractRefs) ||
		!reflect.DeepEqual(declaration.StoragePolicy, info.StoragePolicy) ||
		!appsafety.Equal(declaration.SafetyProfile, info.SafetyProfile) ||
		string(licenseRaw) != info.License.Text {
		return fmt.Errorf("App info differs from packaged declaration or LICENSE: %w", ErrInvalidPackage)
	}
	if len(declaration.Carriers) > 0 || len(info.Carriers) > 0 {
		if !equalStrings(declaration.Carriers, info.Carriers) {
			return fmt.Errorf("App info carriers differ from packaged declaration: %w", ErrInvalidPackage)
		}
	}
	if declaration.SurfaceTone != "" || info.SurfaceTone != "" {
		declTone := declaration.SurfaceTone
		if declTone == "" {
			declTone = "auto"
		}
		if info.SurfaceTone != declTone {
			return fmt.Errorf("App info surface_tone differs from packaged declaration: %w", ErrInvalidPackage)
		}
	}
	if declaration.AccessMode != "" || info.AccessMode != "" {
		declMode := declaration.AccessMode
		if declMode == "" {
			declMode = "auth-required"
		}
		if info.AccessMode != declMode {
			return fmt.Errorf("App info access_mode differs from packaged declaration: %w", ErrInvalidPackage)
		}
	}
	if len(declaration.AISlots) > 0 || len(info.AISlots) > 0 {
		if !equalDeclaredAISlots(declaration.AISlots, info.AISlots) {
			return fmt.Errorf("App info ai_slots differ from packaged declaration: %w", ErrInvalidPackage)
		}
	}
	if declaration.RemoteAccess != nil || info.RemoteAccess != nil {
		if !equalDeclaredRemoteAccess(declaration.RemoteAccess, info.RemoteAccess) {
			return fmt.Errorf("App info remote_access differs from packaged declaration: %w", ErrInvalidPackage)
		}
	}
	return nil
}

func equalDeclaredAISlots(left, right []DeclaredAISlot) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		a, b := left[i], right[i]
		if a.SlotID != b.SlotID ||
			a.CapabilityContract != b.CapabilityContract ||
			a.Label != b.Label ||
			a.Description != b.Description ||
			a.LocalOnly != b.LocalOnly ||
			!equalStrings(a.AllowedRoutes, b.AllowedRoutes) {
			return false
		}
		if (a.Required == nil) != (b.Required == nil) {
			return false
		}
		if a.Required != nil && *a.Required != *b.Required {
			return false
		}
	}
	return true
}

func equalDeclaredRemoteAccess(left, right *DeclaredRemoteAccess) bool {
	if left == nil && right == nil {
		return true
	}
	if left == nil || right == nil {
		return false
	}
	leftMode := left.Mode
	if leftMode == "" {
		leftMode = "direct"
	}
	rightMode := right.Mode
	if rightMode == "" {
		rightMode = "direct"
	}
	if leftMode != rightMode || len(left.Routes) != len(right.Routes) {
		return false
	}
	for i := range left.Routes {
		a, b := left.Routes[i], right.Routes[i]
		aKind := a.Kind
		if aKind == "" {
			aKind = "http"
		}
		bKind := b.Kind
		if bKind == "" {
			bKind = "http"
		}
		if a.Path != b.Path || aKind != bKind || !equalStrings(a.Methods, b.Methods) {
			return false
		}
	}
	return true
}
