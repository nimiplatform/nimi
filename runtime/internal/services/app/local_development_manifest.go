package app

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
)

type localAppManifest = nimiapppackage.ParsedDeclaration

func loadLocalAppManifest(rootPath string) (string, string, localAppManifest, error) {
	root := strings.TrimSpace(rootPath)
	if root == "" {
		return "", "", localAppManifest{}, errors.New("local app rootPath is required")
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", "", localAppManifest{}, fmt.Errorf("resolve local app rootPath: %w", err)
	}
	info, err := os.Stat(absRoot)
	if err != nil || !info.IsDir() {
		return "", "", localAppManifest{}, errors.New("local app rootPath must be a readable directory")
	}
	canonicalRoot, err := filepath.EvalSymlinks(absRoot)
	if err != nil {
		return "", "", localAppManifest{}, fmt.Errorf("canonicalize local app rootPath: %w", err)
	}
	absRoot = filepath.Clean(canonicalRoot)
	path := filepath.Join(absRoot, "nimi.app.yaml")
	raw, readErr := os.ReadFile(path)
	if readErr != nil {
		if errors.Is(readErr, os.ErrNotExist) {
			return "", "", localAppManifest{}, errors.New("local app rootPath must contain nimi.app.yaml")
		}
		return "", "", localAppManifest{}, fmt.Errorf("nimi.app.yaml is not readable: %w", readErr)
	}
	manifest, docRoot, err := nimiapppackage.ParseDeclarationDocument(raw)
	if err != nil {
		return "", "", localAppManifest{}, fmt.Errorf("nimi.app.yaml is invalid: %w", err)
	}
	if docRoot != nil {
		for index := 0; index+1 < len(docRoot.Content); index += 2 {
			switch docRoot.Content[index].Value {
			case "version":
				return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: version is retired in v2 source manifests; package.json is the sole version source")
			case "display_name":
				return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: top-level display_name is retired in v2 source manifests; use locales.en.display_name")
			case "capability_contract_refs":
				return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: capability_contract_refs is superseded by ai_slots in v2 source manifests")
			case "ai_config_ui":
				return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: ai_config_ui is retired in v2 source manifests; declare allowed_routes on ai_slots entries instead")
			case "summary":
				return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: top-level summary is retired in v2 source manifests; use locales.en.summary")
			}
		}
	}
	if len(manifest.Carriers) == 0 {
		return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: carriers is required in v2 source manifests")
	}
	if strings.TrimSpace(manifest.Locales["en"].DisplayName) == "" {
		return "", "", localAppManifest{}, errors.New("nimi.app.yaml is invalid: locales.en.display_name is required in v2 source manifests")
	}
	return absRoot, path, manifest, nil
}
