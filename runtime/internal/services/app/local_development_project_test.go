package app

import (
	"os"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestResolveLocalDevelopmentProjectKeepsUnknownAppAccessInert(t *testing.T) {
	root := t.TempDir()
	manifest := "schema_version: 2\napp_id: nimi.example\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access:\n  - realm.data\n  - future.domain\n"
	if err := os.WriteFile(filepath.Join(root, "nimi.app.yaml"), []byte(manifest), 0o600); err != nil {
		t.Fatal(err)
	}
	project, err := resolveLocalDevelopmentProject(root, "nimi.example", runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON)
	if err != nil {
		t.Fatal(err)
	}
	if len(project.RawAppAccess) != 2 || len(project.ActivatedDomains) != 1 || project.ActivatedDomains[0] != "realm.data" {
		t.Fatalf("declaration = raw:%v activated:%v", project.RawAppAccess, project.ActivatedDomains)
	}
}

func TestResolveLocalDevelopmentProjectRejectsLegacyPermissionShapeAndMissingSchemaVersion(t *testing.T) {
	for name, manifest := range map[string]string{
		"legacy_permissions":     "schema_version: 2\napp_id: nimi.example\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\npermissions:\n  - id: agents.interact\n    reason: legacy\n",
		"missing_schema_version": "app_id: nimi.example\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"schema_version_1":       "schema_version: 1\napp_id: nimi.example\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"retired_top_display":     "schema_version: 2\napp_id: nimi.example\ndisplay_name: Example\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"retired_version":         "schema_version: 2\napp_id: nimi.example\nversion: 1.0.0\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"retired_cap_refs":        "schema_version: 2\napp_id: nimi.example\ncapability_contract_refs: []\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"retired_ai_config_ui":    "schema_version: 2\napp_id: nimi.example\nai_config_ui: {}\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"retired_top_summary":     "schema_version: 2\napp_id: nimi.example\nsummary: Legacy\ncarriers:\n  - native\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"missing_carriers":        "schema_version: 2\napp_id: nimi.example\nlocales:\n  en:\n    display_name: Example\napp_access: []\n",
		"missing_en_locale":       "schema_version: 2\napp_id: nimi.example\ncarriers:\n  - native\napp_access: []\n",
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			if err := os.WriteFile(filepath.Join(root, "nimi.app.yaml"), []byte(manifest), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := resolveLocalDevelopmentProject(root, "nimi.example", runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON); err == nil {
				t.Fatalf("%s declaration unexpectedly accepted", name)
			}
		})
	}
}
