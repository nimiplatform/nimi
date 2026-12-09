package nimiapppackage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"github.com/nimiplatform/nimi/runtime/internal/appsafety"
	"image"
	"image/png"
	"strings"
	"testing"
)

func TestPrivateAppInfoReadsLocalizedTextWithoutStorefront(t *testing.T) {
	info := testAppInfo(t)
	info.Localization = &AppInfoLocalization{DefaultLocale: "en", Locales: map[string]AppInfoLocaleText{
		"en": {DisplayName: "Garden", Summary: "A private journal.", IntroductionMarkdown: "# Your garden"},
		"zh": {DisplayName: "花园", Summary: "私人手记。", IntroductionMarkdown: "# 我的花园"},
	}}
	got, err := ParseAppInfo(mustJSON(t, info))
	if err != nil || got.Localization == nil || got.Localization.Locales["zh"].IntroductionMarkdown != "# 我的花园" {
		t.Fatalf("offline text did not round trip: %v", err)
	}

	// Non-default locale may omit introduction_markdown so offline readers fall back to default prose.
	info.Localization.Locales["zh"] = AppInfoLocaleText{DisplayName: "花园", Summary: "私人手记。"}
	got, err = ParseAppInfo(mustJSON(t, info))
	if err != nil || got.Localization == nil || got.Localization.Locales["zh"].IntroductionMarkdown != "" {
		t.Fatalf("expected optional non-default introduction to pass, got %v", err)
	}

	// Blank non-default introduction must still be rejected.
	info.Localization.Locales["zh"] = AppInfoLocaleText{DisplayName: "花园", Summary: "私人手记。", IntroductionMarkdown: " "}
	if _, err := ParseAppInfo(mustJSON(t, info)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("expected an invalid blank introduction, got %v", err)
	}

	// Default locale still requires a non-empty introduction_markdown.
	missingDefaultIntro := testAppInfo(t)
	missingDefaultIntro.Localization = &AppInfoLocalization{DefaultLocale: "en", Locales: map[string]AppInfoLocaleText{
		"en": {DisplayName: "Garden", Summary: "A private journal."},
		"zh": {DisplayName: "花园", Summary: "私人手记。", IntroductionMarkdown: "# 我的花园"},
	}}
	if _, err := ParseAppInfo(mustJSON(t, missingDefaultIntro)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("expected missing default locale introduction to be rejected, got %v", err)
	}

	// default_locale must be present in locales.
	missingDefaultKey := testAppInfo(t)
	missingDefaultKey.Localization = &AppInfoLocalization{DefaultLocale: "fr", Locales: map[string]AppInfoLocaleText{
		"en": {DisplayName: "Garden", Summary: "A private journal.", IntroductionMarkdown: "# Your garden"},
	}}
	if _, err := ParseAppInfo(mustJSON(t, missingDefaultKey)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("expected default_locale missing from locales to be rejected, got %v", err)
	}
}

func TestAppInfoRejectsIncompleteDocumentsAndInvisibleArtwork(t *testing.T) {
	for name, mutate := range map[string]func(*AppInfo){
		"name":                    func(info *AppInfo) { info.DisplayName = "" },
		"summary":                 func(info *AppInfo) { info.Summary = "" },
		"blank readme":            func(info *AppInfo) { info.ReadmeMarkdown = "  " },
		"missing introduction":    func(info *AppInfo) { info.ReadmeMarkdown = "" },
		"blank notes":             func(info *AppInfo) { info.ReleaseNotesMarkdown = "\n" },
		"license":                 func(info *AppInfo) { info.License.Identifier = "" },
		"undeclared requirements": func(info *AppInfo) { info.CapabilityContractRefs = nil },
		"storage":                 func(info *AppInfo) { info.StoragePolicy.Kind = "" },
		"truncated PNG": func(info *AppInfo) {
			raw, _ := base64.StdEncoding.DecodeString(info.Icon.DataBase64)
			info.Icon.DataBase64 = base64.StdEncoding.EncodeToString(raw[:16])
		},
		"oversized notes": func(info *AppInfo) { info.ReleaseNotesMarkdown = string(bytes.Repeat([]byte("x"), 32*1024+1)) },
	} {
		t.Run(name, func(t *testing.T) {
			info := testAppInfo(t)
			mutate(&info)
			if _, err := ParseAppInfo(mustJSON(t, info)); !errors.Is(err, ErrInvalidPackage) {
				t.Fatalf("invalid %s accepted: %v", name, err)
			}
		})
	}
	for _, size := range []int{1, 128} {
		var raw bytes.Buffer
		if err := png.Encode(&raw, image.NewNRGBA(image.Rect(0, 0, size, size))); err != nil {
			t.Fatal(err)
		}
		if err := ValidateAppIcon(raw.Bytes()); !errors.Is(err, ErrInvalidPackage) {
			t.Fatalf("transparent %d px placeholder accepted: %v", size, err)
		}
	}
}

func TestPCWorkHandoffRequiresDeclaredBodyAccessAndMatchingPackageInfo(t *testing.T) {
	info := testAppInfo(t)
	raw := string(mustJSON(t, info))
	for _, bad := range []string{"null", "1", `"true"`} {
		if _, err := ParseAppInfo([]byte(strings.Replace(raw, "{", `{"accepts_pc_work_handoff":`+bad+",", 1))); !errors.Is(err, ErrInvalidPackage) {
			t.Fatalf("accepted invalid receiver flag %s: %v", bad, err)
		}
	}
	info.AcceptsPCWorkHandoff = true
	if _, err := ParseAppInfo(mustJSON(t, info)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("received PC work without PC Body access: %v", err)
	}
	info.AppAccess = append(info.AppAccess, "agent.body.pc")
	got, err := ParseAppInfo(mustJSON(t, info))
	if err != nil || !got.AcceptsPCWorkHandoff {
		t.Fatalf("declared receiver not preserved: %v", err)
	}
	entries := validArchiveEntries(t)
	decl := append(entries[2].bytes, []byte("  - agent.body.pc\n")...)
	if err := validateAppInfoDeclaration(info, decl, []byte(info.License.Text)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("mismatched receiver declaration accepted: %v", err)
	}
	decl = append(decl, []byte("accepts_pc_work_handoff: true\n")...)
	parsed, _, err := ParseDeclarationDocument(decl)
	if err != nil || !parsed.AcceptsPCWorkHandoff {
		t.Fatalf("declared PC work receiver not parsed: %v", err)
	}
	if err := validateAppInfoDeclaration(info, decl, []byte(info.License.Text)); err != nil {
		t.Fatal(err)
	}
}

func TestAppInfoIsBoundToReviewedAssetAndArchiveDeclaration(t *testing.T) {
	entries := validArchiveEntries(t)
	info := testAppInfo(t)
	digest := sha256.Sum256(entries[6].bytes)
	archive, expected := writeArchiveFixture(t, entries)
	expected.AppInfo = &AppInfoExpectation{SHA256: hex.EncodeToString(digest[:]), DisplayName: info.DisplayName, LicenseIdentifier: info.License.Identifier, CapabilityContractRefs: info.CapabilityContractRefs, StoragePolicy: info.StoragePolicy}
	if _, err := Inspect(context.Background(), archive, expected); err != nil {
		t.Fatal(err)
	}
	info.Summary = "Changed since Registry review."
	entries[6].bytes = mustJSON(t, info)
	changed, changedExpected := writeArchiveFixture(t, entries)
	changedExpected.AppInfo = expected.AppInfo
	if _, err := Inspect(context.Background(), changed, changedExpected); !errors.Is(err, ErrPackageIntegrity) {
		t.Fatalf("changed info asset accepted: %v", err)
	}
	info.DisplayName = "Different from declaration"
	entries[6].bytes = mustJSON(t, info)
	changed, changedExpected = writeArchiveFixture(t, entries)
	if _, err := Inspect(context.Background(), changed, changedExpected); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("conflicting declaration accepted: %v", err)
	}
	legacy, legacyExpected := writeArchiveFixture(t, validArchiveEntries(t)[:6])
	if _, err := Inspect(context.Background(), legacy, legacyExpected); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("package without portable info accepted: %v", err)
	}
}

func testSafetyProfile() *appsafety.Profile {
	return &appsafety.Profile{
		IntendedAudience: "general", ContentDescriptors: []string{},
		AI:                     appsafety.AI{DirectInteraction: appsafety.Bool(true), InteractionNotice: "absent", RiskFeatures: []string{}, SubjectNotice: "not-applicable", Outputs: []appsafety.Output{{Modality: "text", Exposure: "exportable", PublicationControl: "not-applicable", InProductNotice: "absent", ExportVisibleMarking: "absent", MachineReadableMarking: "absent"}}},
		DataPractices:          appsafety.DataPractices{PublisherDirectExternalNetwork: appsafety.Bool(false), Telemetry: []string{}, ThirdPartyAccount: "none", UserContentSharing: "none", CommercialFeatures: []string{}, SensitiveDataCategories: []string{}},
		HighImpactDecisionUses: []string{},
	}
}

func TestAppInfoParserReadsDeclaredAndUndeclaredDocumentsWithOneParser(t *testing.T) {
	undeclared := testAppInfo(t)
	parsed, err := ParseAppInfo(mustJSON(t, undeclared))
	if err != nil || parsed.SafetyProfile != nil {
		t.Fatalf("undeclared document must parse with nil declaration: %+v %v", parsed.SafetyProfile, err)
	}
	if strings.Contains(string(mustJSON(t, undeclared)), "safety_profile") {
		t.Fatal("undeclared information must not serialize an empty declaration")
	}
	declared := testAppInfo(t)
	declared.SafetyProfile = testSafetyProfile()
	parsed, err = ParseAppInfo(mustJSON(t, declared))
	if err != nil || !appsafety.Equal(parsed.SafetyProfile, declared.SafetyProfile) {
		t.Fatalf("declared document lost its declaration: %+v %v", parsed.SafetyProfile, err)
	}
	for name, raw := range map[string][]byte{
		"unknown nested key":  []byte(strings.Replace(string(mustJSON(t, declared)), `"intended_audience":"general"`, `"intended_audience":"general","certified_safe":true`, 1)),
		"invalid audience":    []byte(strings.Replace(string(mustJSON(t, declared)), `"intended_audience":"general"`, `"intended_audience":"everyone"`, 1)),
		"contradiction":       []byte(strings.Replace(string(mustJSON(t, declared)), `"interaction_notice":"absent"`, `"interaction_notice":"not-applicable"`, 1)),
		"missing boolean":     []byte(strings.Replace(string(mustJSON(t, declared)), `"publisher_direct_external_network":false,`, ``, 1)),
		"missing interaction": []byte(strings.Replace(string(mustJSON(t, declared)), `"direct_interaction":true,`, ``, 1)),
		"boolean as string":   []byte(strings.Replace(string(mustJSON(t, declared)), `"direct_interaction":true`, `"direct_interaction":"true"`, 1)),
	} {
		if _, err := ParseAppInfo(raw); !errors.Is(err, ErrInvalidPackage) {
			t.Fatalf("%s accepted: %v", name, err)
		}
	}
}

func TestDeclaredInformationMustMatchReviewedTargetAndPackagedDeclaration(t *testing.T) {
	info := testAppInfo(t)
	info.SafetyProfile = testSafetyProfile()
	raw := mustJSON(t, info)
	digest := sha256.Sum256(raw)
	expected := Expected{AppID: info.AppID, Version: info.Version, TargetID: info.TargetID, AppAccess: info.AppAccess, AppInfo: &AppInfoExpectation{
		SHA256: hex.EncodeToString(digest[:]), DisplayName: info.DisplayName, LicenseIdentifier: info.License.Identifier, CapabilityContractRefs: info.CapabilityContractRefs,
		StoragePolicy: info.StoragePolicy, SafetyProfile: testSafetyProfile(),
	}}
	if err := ValidateAppInfoSelection(info, raw, expected); err != nil {
		t.Fatal(err)
	}
	expected.AppInfo.SafetyProfile = nil
	if err := ValidateAppInfoSelection(info, raw, expected); !errors.Is(err, ErrPackageIntegrity) {
		t.Fatalf("declared information must not pass an undeclared reviewed target: %v", err)
	}
	expected.AppInfo.SafetyProfile = testSafetyProfile()
	expected.AppInfo.SafetyProfile.IntendedAudience = "adult"
	if err := ValidateAppInfoSelection(info, raw, expected); !errors.Is(err, ErrPackageIntegrity) {
		t.Fatalf("changed declaration must not pass: %v", err)
	}
	declaration := "display_name: Example App\ncarriers: [native]\nsurface_tone: dark\naccess_mode: auth-required\ncapability_contract_refs: []\nstorage_policy:\n  kind: nimi-mediated-default\n"
	profileYAML := "safety_profile:\n  intended_audience: general\n  content_descriptors: []\n  ai:\n    direct_interaction: true\n    interaction_notice: absent\n    risk_features: []\n    subject_notice: not-applicable\n    outputs:\n      - modality: text\n        exposure: exportable\n        publication_control: not-applicable\n        in_product_notice: absent\n        export_visible_marking: absent\n        machine_readable_marking: absent\n  data_practices:\n    publisher_direct_external_network: false\n    telemetry: []\n    third_party_account: none\n    user_content_sharing: none\n    commercial_features: []\n    sensitive_data_categories: []\n  high_impact_decision_uses: []\n"
	if err := validateAppInfoDeclaration(info, []byte(declaration+profileYAML), []byte(info.License.Text)); err != nil {
		t.Fatalf("matching packaged declaration rejected: %v", err)
	}
	if err := validateAppInfoDeclaration(info, []byte(declaration), []byte(info.License.Text)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("packaged declaration without the profile must not match declared information: %v", err)
	}
	undeclared := testAppInfo(t)
	if err := validateAppInfoDeclaration(undeclared, []byte(declaration), []byte(undeclared.License.Text)); err != nil {
		t.Fatalf("undeclared information and declaration still match: %v", err)
	}
}

func TestDeclarationV2ParsesCarriersSlotsRoutesAndRejectsRetiredFields(t *testing.T) {
	raw := []byte(
		"schema_version: 2\n" +
			"app_id: publisher.v2-app\n" +
			"version: 1.0.0\n" +
			"locales:\n  en:\n    display_name: V2 App\n    summary: Demo\n" +
			"carriers:\n  - managed-web\n  - web\n" +
			"app_access:\n  - runtime.consume\n  - remote.tunnel\n" +
			"ai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    local_only: true\n    allowed_routes: [local]\n" +
			"remote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/workspaces\n      methods: [GET, POST]\n      kind: http\n" +
			"storage_policy:\n  kind: nimi-mediated-default\n",
	)
	parsed, _, err := ParseDeclarationDocument(raw)
	if err != nil {
		t.Fatalf("ParseDeclarationDocument v2: %v", err)
	}
	if parsed.EffectiveDisplayName() != "V2 App" || !parsed.HasCarrier("managed-web") || !parsed.SlotRequiresLocalOnly("main") || parsed.RemoteAccess == nil || len(parsed.RemoteAccess.Routes) != 1 {
		t.Fatalf("unexpected parsed v2 declaration: %+v", parsed)
	}
	for name, bad := range map[string]string{
		"missing schema_version":    "app_id: publisher.v2-app\napp_access: []\n",
		"schema_version 1":          "schema_version: 1\napp_id: publisher.v2-app\napp_access: []\n",
		"schema_version 3":          "schema_version: 3\napp_id: publisher.v2-app\napp_access: []\n",
		"retired platform":          "schema_version: 2\napp_id: publisher.v2-app\nplatform: desktop\napp_access: []\n",
		"retired storage":           "schema_version: 2\napp_id: publisher.v2-app\nstorage: { kind: nimi-mediated-default }\napp_access: []\n",
		"retired wake_on_demand":    "schema_version: 2\napp_id: publisher.v2-app\napp_access: []\nremote_access:\n  wake_on_demand: true\n",
		"retired required_std":      "schema_version: 2\napp_id: publisher.v2-app\nrequired_standardized_feature_refs: []\napp_access: []\n",
		"retired ai_config_ui":      "schema_version: 2\napp_id: publisher.v2-app\nai_config_ui: {}\napp_access: []\n",
		"retired top-level summary": "schema_version: 2\napp_id: publisher.v2-app\nsummary: Legacy summary\napp_access: []\n",
		"camelCase appId":           "schema_version: 2\nappId: publisher.v2-app\napp_access: []\n",
		"invalid slot_id":           "schema_version: 2\napp_id: publisher.v2-app\napp_access: []\nai_slots:\n  - slot_id: BadSlot\n    capability_contract: text.generate\n",
		"missing capability_contract": "schema_version: 2\napp_id: publisher.v2-app\napp_access: []\nai_slots:\n  - slot_id: main\n",
		"non-canonical capability_contract": "schema_version: 2\napp_id: publisher.v2-app\napp_access: []\nai_slots:\n  - slot_id: main\n    capability_contract: text.genrate\n",
		"plural capability_contracts": "schema_version: 2\napp_id: publisher.v2-app\napp_access: []\nai_slots:\n  - slot_id: main\n    capability_contracts: [text.generate]\n",
		"local_only cloud conflict": "schema_version: 2\napp_id: publisher.v2-app\napp_access: []\nai_slots:\n  - slot_id: main\n    capability_contract: text.generate\n    local_only: true\n    allowed_routes: [cloud]\n",
		"tunnel route wildcard":     "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/workspaces/*\n      methods: [GET]\n      kind: http\n",
		"route websocket bool key":  "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/events\n      methods: [GET]\n      kind: http\n      websocket: true\n",
		"direct mode with routes":   "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: direct\n  routes:\n    - path: /api/events\n      methods: [GET]\n      kind: http\n",
		"empty mode with routes":    "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  routes:\n    - path: /api/events\n      methods: [GET]\n      kind: http\n",
		"tunnel mode empty routes":  "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes: []\n",
		"tunnel missing app_access": "schema_version: 2\napp_id: publisher.v2-app\napp_access: [runtime.consume]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/events\n      methods: [GET]\n      kind: http\n",
		"tunnel root path":          "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /\n      methods: [GET]\n      kind: http\n",
		"tunnel blanket /api":       "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api\n      methods: [GET]\n      kind: http\n",
		"tunnel blanket /api/:id":   "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/:any\n      methods: [GET]\n      kind: http\n",
		"tunnel forbidden __nimi":   "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /__nimi/state\n      methods: [GET]\n      kind: http\n",
		"tunnel forbidden admin":    "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /admin/users\n      methods: [GET]\n      kind: http\n",
		"tunnel forbidden mcp":      "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /mcp/tools\n      methods: [GET]\n      kind: http\n",
		"tunnel forbidden system":   "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/system/env\n      methods: [GET]\n      kind: http\n",
		"tunnel forbidden well-known": "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /.well-known/openid\n      methods: [GET]\n      kind: http\n",
		"tunnel dot segment":        "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/workspaces/.\n      methods: [GET]\n      kind: http\n",
		"tunnel dotdot segment":     "schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/workspaces/..\n      methods: [GET]\n      kind: http\n",
	} {
		if _, _, err := ParseDeclarationDocument([]byte(bad)); !errors.Is(err, ErrInvalidPackage) {
			t.Fatalf("%s accepted: %v", name, err)
		}
	}

	// Valid route containing ".." inside a non-dot segment must pass.
	dottedSegYAML := []byte(
		"schema_version: 2\n" +
			"app_id: publisher.v2-app\n" +
			"app_access: [remote.tunnel]\n" +
			"remote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/knowledge-bases/Physics..Notes/files\n      methods: [GET]\n      kind: http\n",
	)
	if _, _, err := ParseDeclarationDocument(dottedSegYAML); err != nil {
		t.Fatalf("valid route containing '..' within segment rejected: %v", err)
	}
}

func TestAppInfoParsesFullV2AppToolsShapeAndCrossValidatesDeclaration(t *testing.T) {
	reqTrue := true
	reqFalse := false
	info := testAppInfo(t)
	info.Carriers = []string{"managed-web", "web"}
	info.SurfaceTone = "dark"
	info.AccessMode = "guest-preview"
	info.AppAccess = []string{"runtime.consume", "remote.tunnel"}
	info.AISlots = []DeclaredAISlot{
		{
			SlotID:             "main",
			CapabilityContract: "text.generate",
			Label:              "Primary Chat",
			Description:        "Primary text model for user conversations.",
			Required:           &reqTrue,
			LocalOnly:          true,
			AllowedRoutes:      []string{"local"},
		},
		{
			SlotID:             "voice",
			CapabilityContract: "audio.synthesize",
			Label:              "Voice Synth",
			Description:        "Optional voice synthesis model.",
			Required:           &reqFalse,
			AllowedRoutes:      []string{"local", "cloud"},
		},
	}
	info.CapabilityContractRefs = []string{"text.generate", "audio.synthesize"}
	info.RemoteAccess = &DeclaredRemoteAccess{
		Mode: "pc-app-tunnel",
		Routes: []DeclaredTunnelRouteRule{
			{Path: "/api/events", Methods: []string{"GET"}, Kind: "http"},
			{Path: "/api/events", Kind: "websocket"},
		},
	}

	raw := mustJSON(t, info)
	parsed, err := ParseAppInfo(raw)
	if err != nil {
		t.Fatalf("ParseAppInfo full v2 shape failed: %v", err)
	}
	if parsed.SurfaceTone != "dark" || parsed.AccessMode != "guest-preview" ||
		len(parsed.Carriers) != 2 || len(parsed.AISlots) != 2 ||
		parsed.AISlots[0].Label != "Primary Chat" || parsed.AISlots[0].Description != "Primary text model for user conversations." ||
		parsed.RemoteAccess == nil || len(parsed.RemoteAccess.Routes) != 2 || !parsed.RemoteAccess.Routes[1].IsWebSocket() {
		t.Fatalf("unexpected parsed full v2 AppInfo: %+v", parsed)
	}

	declarationYAML := []byte(
		"schema_version: 2\n" +
			"app_id: publisher.example-app\n" +
			"version: 1.2.3\n" +
			"locales:\n  en:\n    display_name: Example App\n    summary: Example package test application.\n" +
			"carriers:\n  - managed-web\n  - web\n" +
			"surface_tone: dark\n" +
			"access_mode: guest-preview\n" +
			"app_access:\n  - runtime.consume\n  - remote.tunnel\n" +
			"ai_slots:\n" +
			"  - slot_id: main\n    capability_contract: text.generate\n    label: Primary Chat\n    description: Primary text model for user conversations.\n    required: true\n    local_only: true\n    allowed_routes: [local]\n" +
			"  - slot_id: voice\n    capability_contract: audio.synthesize\n    label: Voice Synth\n    description: Optional voice synthesis model.\n    required: false\n    allowed_routes: [local, cloud]\n" +
			"remote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/events\n      methods: [GET]\n      kind: http\n    - path: /api/events\n      kind: websocket\n" +
			"storage_policy:\n  kind: nimi-mediated-default\n",
	)
	if err := validateAppInfoDeclaration(parsed, declarationYAML, []byte(info.License.Text)); err != nil {
		t.Fatalf("validateAppInfoDeclaration full v2 match failed: %v", err)
	}

	// Drift in surface_tone, carriers, ai_slots, or remote_access must fail cross-validation.
	driftedTone := parsed
	driftedTone.SurfaceTone = "light"
	if err := validateAppInfoDeclaration(driftedTone, declarationYAML, []byte(info.License.Text)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("drifted surface_tone accepted: %v", err)
	}

	// Invalid v2 fields in app-info.json must fail ParseAppInfo.
	badInfo := info
	badInfo.RemoteAccess = &DeclaredRemoteAccess{
		Mode:   "pc-app-tunnel",
		Routes: []DeclaredTunnelRouteRule{{Path: "/api/*", Methods: []string{"GET"}, Kind: "http"}},
	}
	if _, err := ParseAppInfo(mustJSON(t, badInfo)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("wildcard tunnel route in app-info.json accepted: %v", err)
	}

	badCapInfo := info
	badCapInfo.CapabilityContractRefs = []string{"text.generate"}
	if _, err := ParseAppInfo(mustJSON(t, badCapInfo)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("mismatched capability_contract_refs vs ai_slots accepted: %v", err)
	}

	typoCapInfo := info
	typoCapInfo.AISlots = []DeclaredAISlot{{SlotID: "main", CapabilityContract: "text.genrate"}}
	typoCapInfo.CapabilityContractRefs = []string{"text.genrate"}
	if _, err := ParseAppInfo(mustJSON(t, typoCapInfo)); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("misspelled capability_contract in app-info.json accepted: %v", err)
	}

	// Required v2 fields must not be omitted in app-info.json.
	for name, mutate := range map[string]func(*AppInfo){
		"missing carriers":     func(i *AppInfo) { i.Carriers = nil },
		"missing surface_tone": func(i *AppInfo) { i.SurfaceTone = "" },
		"missing access_mode":  func(i *AppInfo) { i.AccessMode = "" },
		"missing ai_slots":     func(i *AppInfo) { i.AISlots = nil },
	} {
		t.Run(name, func(t *testing.T) {
			candidate := testAppInfo(t)
			mutate(&candidate)
			if _, err := ParseAppInfo(mustJSON(t, candidate)); !errors.Is(err, ErrInvalidPackage) {
				t.Fatalf("app-info with %s was accepted", name)
			}
		})
	}

	// HTTP tunnel route without methods and route with ASCII control char must fail.
	noMethodsYAML := []byte("schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: /api/items\n      kind: http\n")
	if _, _, err := ParseDeclarationDocument(noMethodsYAML); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("http tunnel route without methods accepted: %v", err)
	}
	ctrlCharYAML := []byte("schema_version: 2\napp_id: publisher.v2-app\napp_access: [remote.tunnel]\nremote_access:\n  mode: pc-app-tunnel\n  routes:\n    - path: \"/api/items\\x01\"\n      methods: [GET]\n      kind: http\n")
	if _, _, err := ParseDeclarationDocument(ctrlCharYAML); !errors.Is(err, ErrInvalidPackage) {
		t.Fatalf("tunnel route with ASCII control char accepted: %v", err)
	}
}
