package conformance

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"

	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
)

const (
	importAICatalog      = "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	importServicesPrefix = "github.com/nimiplatform/nimi/runtime/internal/services"
	importRuntimeArt     = "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

// TestArchGuardAlwaysActiveBoundaries enforces repo-wide Runtime import
// boundaries and L1/diagnostic isolation.
func TestArchGuardAlwaysActiveBoundaries(t *testing.T) {
	root := runtimeModuleRoot(t)
	violations := collectAlwaysActiveBoundaryViolations(t, root)
	if len(violations) > 0 {
		t.Fatalf("always-active architecture boundary violations:\n%s", strings.Join(violations, "\n"))
	}
}

// TestArchGuardCloudDomain enforces the Cloud wire-dialect and media-custody
// isolation boundaries unconditionally.
func TestArchGuardCloudDomain(t *testing.T) {
	assertCloudDomainGuards(t, runtimeModuleRoot(t))
}

// TestArchGuardLocalExternalDomain enforces the Local/External L1 custody and
// PrepareLoadout/aicatalog isolation boundaries unconditionally.
func TestArchGuardLocalExternalDomain(t *testing.T) {
	assertLocalExternalDomainGuards(t, runtimeModuleRoot(t))
}

func assertCloudDomainGuards(t *testing.T, runtimeRoot string) {
	t.Helper()
	if violations := collectCloudDomainViolations(t, runtimeRoot); len(violations) > 0 {
		t.Fatalf("Cloud domain architecture violations:\n%s", strings.Join(violations, "\n"))
	}
}

func assertLocalExternalDomainGuards(t *testing.T, runtimeRoot string) {
	t.Helper()
	if violations := collectLocalExternalDomainViolations(t, runtimeRoot); len(violations) > 0 {
		t.Fatalf("Local/External domain architecture violations:\n%s", strings.Join(violations, "\n"))
	}
}

// catalogAuditOnlyFields are the ONLY Catalog model fields exempted from
// CapabilityProfile projection or runtime execution consumption (D-04).
// There is intentionally no multi-category taxonomy: every other exported
// field must be explicitly consumed by production code.
var catalogAuditOnlyFields = map[string]bool{
	"Pricing":   true,
	"SourceRef": true,
}

// findUnconsumedCatalogFields walks exported struct fields of structType
// (recursing into same-package nested structs) and reports any field path for
// which isConsumed returns false, exempting only Pricing and SourceRef.
func findUnconsumedCatalogFields(structType reflect.Type, isConsumed func(fieldPath string) bool) []string {
	for structType.Kind() == reflect.Pointer {
		structType = structType.Elem()
	}
	if structType.Kind() != reflect.Struct {
		return []string{fmt.Sprintf("expected struct type, got %s", structType.Kind())}
	}
	var unconsumed []string
	var walk func(t reflect.Type, prefix string)
	walk = func(t reflect.Type, prefix string) {
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			if !f.IsExported() || catalogAuditOnlyFields[f.Name] {
				continue
			}
			path := f.Name
			if prefix != "" {
				path = prefix + "." + f.Name
			}
			ft := f.Type
			for ft.Kind() == reflect.Pointer {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct && ft.PkgPath() == t.PkgPath() {
				walk(ft, path)
				continue
			}
			if isConsumed != nil && isConsumed(path) {
				continue
			}
			unconsumed = append(unconsumed, path)
		}
	}
	walk(structType, "")
	return unconsumed
}

// collectObservedCatalogFieldSelectors parses all non-test production Go files
// under runtime/internal/ (excluding runtime/internal/aicatalog/) that import
// aicatalog and collects every AST field selector observed in real code.
func collectObservedCatalogFieldSelectors(t *testing.T, runtimeRoot string) map[string]bool {
	t.Helper()
	observed := make(map[string]bool)
	internalDir := filepath.Join(runtimeRoot, "internal")
	fset := token.NewFileSet()
	walkGoFiles(t, internalDir, false, func(path, _ string) {
		rel := relSlash(runtimeRoot, path)
		if strings.HasPrefix(rel, "internal/aicatalog/") {
			return
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", rel, err)
		}
		importsCatalog := false
		for _, spec := range file.Imports {
			imp := unquoteImport(spec)
			if imp == importAICatalog || strings.HasPrefix(imp, importAICatalog+"/") {
				importsCatalog = true
				break
			}
		}
		if !importsCatalog {
			return
		}
		ast.Inspect(file, func(n ast.Node) bool {
			if sel, ok := n.(*ast.SelectorExpr); ok && sel.Sel != nil {
				observed[sel.Sel.Name] = true
			}
			return true
		})
	})
	return observed
}

// TestCatalogModelFieldConsumption proves via live production AST inspection
// that every non-exempt exported field on aicatalog.ModelEntry (and nested
// aicatalog.ModelProfile) is actually consumed outside runtime/internal/aicatalog.
func TestCatalogModelFieldConsumption(t *testing.T) {
	t.Run("AuditExemptFieldsPresent", func(t *testing.T) {
		entryType := reflect.TypeOf(aicatalog.ModelEntry{})
		for fieldName := range catalogAuditOnlyFields {
			if _, ok := entryType.FieldByName(fieldName); !ok {
				t.Fatalf("aicatalog.ModelEntry missing expected audit-only field %q", fieldName)
			}
		}
	})

	t.Run("LiveProductionConsumption", func(t *testing.T) {
		observed := collectObservedCatalogFieldSelectors(t, runtimeModuleRoot(t))
		isConsumed := func(fieldPath string) bool {
			for _, seg := range strings.Split(fieldPath, ".") {
				if !observed[seg] {
					return false
				}
			}
			return true
		}
		if missing := findUnconsumedCatalogFields(reflect.TypeOf(aicatalog.ModelEntry{}), isConsumed); len(missing) > 0 {
			t.Fatalf("unconsumed aicatalog.ModelEntry fields in live production AST (only Pricing and SourceRef are exempt): %v", missing)
		}
	})

	t.Run("DetectsUnconsumedField", func(t *testing.T) {
		type probeEntry struct {
			ConsumedField   string
			UnconsumedField string
			Pricing         aicatalog.Pricing
			SourceRef       aicatalog.SourceRef
		}
		missing := findUnconsumedCatalogFields(reflect.TypeOf(probeEntry{}), func(fieldPath string) bool {
			return fieldPath == "ConsumedField"
		})
		want := []string{"UnconsumedField"}
		if !reflect.DeepEqual(missing, want) {
			t.Fatalf("unconsumed fields = %v, want %v", missing, want)
		}
	})
}

// TestArchGuardRulesDetectViolations verifies every AST guard against synthetic
// temporary Go files so architecture boundaries are proven live, not dead code.
func TestArchGuardRulesDetectViolations(t *testing.T) {
	t.Run("CleanSyntheticTreePassesAllGuards", func(t *testing.T) {
		dir := t.TempDir()
		writeSyntheticGo(t, dir, "internal/mediacustody/custody.go", `package mediacustody
import "context"
func Capture(_ context.Context) error { return nil }
`)
		writeSyntheticGo(t, dir, "internal/aidiagnostic/diag.go", `package aidiagnostic
import "strings"
func Sanitize(s string) string { return strings.TrimSpace(s) }
`)
		writeSyntheticGo(t, dir, "internal/capabilitydriver/llama.go", `package capabilitydriver
// Comments mentioning RemoteModelCatalogID or http.Get must never trigger AST guards.
type LlamaDriver struct{}
`)
		writeSyntheticGo(t, dir, "internal/nimillm/dialect_openai.go", `package nimillm
import "net/http"
func MakeHeader() http.Header { return http.Header{} }
`)
		writeSyntheticGo(t, dir, "internal/externalexec/comfy.go", `package externalexec
import "net/http"
func EmptyHeader() http.Header { return http.Header{} }
`)
		writeSyntheticGo(t, dir, "internal/services/localservice/service_loadout.go", `package localservice
func PrepareLoadout() error { return nil }
`)

		if v := collectAlwaysActiveBoundaryViolations(t, dir); len(v) != 0 {
			t.Fatalf("clean tree failed always-active guard: %v", v)
		}
		if v := collectCloudDomainViolations(t, dir); len(v) != 0 {
			t.Fatalf("clean tree failed Cloud guard: %v", v)
		}
		if v := collectLocalExternalDomainViolations(t, dir); len(v) != 0 {
			t.Fatalf("clean tree failed Local/External guard: %v", v)
		}
	})

	t.Run("AlwaysActiveBoundaryDetectsForbiddenImports", func(t *testing.T) {
		dir := t.TempDir()
		const nimiModule = "github.com/nimiplatform/nimi/"
		writeSyntheticGo(t, dir, "internal/foo/bad_sdk.go", "package foo\nimport _ \""+nimiModule+"sdks/typescript\"\n")
		writeSyntheticGo(t, dir, "internal/bar/bad_app.go", "package bar\nimport _ \""+nimiModule+"apps/desktop\"\n")
		writeSyntheticGo(t, dir, "internal/mediacustody/bad.go", `package mediacustody
import _ "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
import _ "github.com/nimiplatform/nimi/runtime/internal/services/ai"
`)
		writeSyntheticGo(t, dir, "internal/aidiagnostic/bad.go", `package aidiagnostic
import _ "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
`)

		violations := collectAlwaysActiveBoundaryViolations(t, dir)
		if len(violations) != 5 {
			t.Fatalf("got %d always-active violations, want 5:\n%s", len(violations), strings.Join(violations, "\n"))
		}
	})

	t.Run("CloudDomainDetectsAllProhibitedPatterns", func(t *testing.T) {
		dir := t.TempDir()
		writeSyntheticGo(t, dir, "internal/capabilitydriver/cloud_bad.go", `package capabilitydriver
type CloudTextDriver interface{}
type CloudTextRegistry struct{}
func NewCloudTextRegistry() *CloudTextRegistry { return nil }
`)
		writeSyntheticGo(t, dir, "internal/nimillm/bad_cloud.go", `package nimillm
import (
	nethttp "net/http"
	_ "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	_ "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)
type store interface{ Open(string) error }
func bad(artifactStore store, u string) {
	_ = artifactStore.Open("id")
	_, _ = nethttp.Get(u)
	_, _ = nethttp.Head(u)
}
func FetchAudioFromURI(u string) {}
`)
		writeSyntheticGo(t, dir, "internal/services/ai/bad_legacy.go", `package ai
type legacy struct {
	RemoteModelCatalogID string
}
var textBehaviorAdapterRegistry = map[string]string{}
type textBehaviorCloudTarget struct{}
`)

		violations := collectCloudDomainViolations(t, dir)
		joined := strings.Join(violations, "\n")
		for _, wantSubstr := range []string{
			"CloudTextDriver",
			"CloudTextRegistry",
			"NewCloudTextRegistry",
			"aicatalog",
			"runtimeartifact",
			"artifactStore.Open",
			"http.Get",
			"http.Head",
			"FetchAudioFromURI",
			"RemoteModelCatalogID",
			"textBehaviorAdapterRegistry",
			"textBehaviorCloudTarget",
		} {
			if !strings.Contains(joined, wantSubstr) {
				t.Fatalf("expected Cloud violation mentioning %q, got:\n%s", wantSubstr, joined)
			}
		}
	})

	t.Run("LocalExternalDomainDetectsL1AndCatalogBypasses", func(t *testing.T) {
		dir := t.TempDir()
		writeSyntheticGo(t, dir, "internal/capabilitydriver/bad_local.go", `package capabilitydriver
import (
	"net/http"
	_ "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	_ "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)
type holder struct{ artifactStore interface{ Open(string) error } }
func (h holder) bypass(u string) {
	_ = h.artifactStore.Open("x")
	_, _ = http.Get(u)
}
`)
		writeSyntheticGo(t, dir, "internal/externalexec/bad_ext.go", `package externalexec
import "net/http"
func probe(u string) { _, _ = http.Head(u) }
`)
		writeSyntheticGo(t, dir, "internal/services/localservice/service_loadout.go", `package localservice
type Service struct{}
func (s *Service) PrepareLoadout() error { return s.pickFromHelper() }
`)
		writeSyntheticGo(t, dir, "internal/services/localservice/service_loadout_helper.go", `package localservice
import catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
func (s *Service) pickFromHelper() error {
	_, _ = catalog.LoadBuiltInLocalProviderCatalog()
	return nil
}
func validateLocalCatalogLoadoutRecipes() error { return nil }
func uniqueRecommendedModelAssetForRecipeSlot() string { return "" }
`)

		violations := collectLocalExternalDomainViolations(t, dir)
		joined := strings.Join(violations, "\n")
		for _, wantSubstr := range []string{
			"aicatalog",
			"runtimeartifact",
			"artifactStore.Open",
			"http.Get",
			"http.Head",
			"validateLocalCatalogLoadoutRecipes",
			"uniqueRecommendedModelAssetForRecipeSlot",
			"PrepareLoadout -> pickFromHelper",
		} {
			if !strings.Contains(joined, wantSubstr) {
				t.Fatalf("expected Local/External violation mentioning %q, got:\n%s", wantSubstr, joined)
			}
		}
	})
}

func collectAlwaysActiveBoundaryViolations(t *testing.T, runtimeRoot string) []string {
	t.Helper()
	var violations []string

	// 1. runtime/** never imports sdks/** or apps/** (includes test files, skips generated runtime/gen/**).
	type goTarget struct {
		abs string
		rel string
	}
	var targets []goTarget
	walkGoFiles(t, runtimeRoot, true, func(path, rel string) {
		targets = append(targets, goTarget{abs: path, rel: rel})
	})

	workers := runtime.GOMAXPROCS(0)
	if workers < 1 {
		workers = 1
	}
	if workers > 8 {
		workers = 8
	}
	jobs := make(chan goTarget, len(targets))
	for _, target := range targets {
		jobs <- target
	}
	close(jobs)

	var (
		mu       sync.Mutex
		wg       sync.WaitGroup
		parseErr error
	)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fset := token.NewFileSet()
			for target := range jobs {
				file, err := parser.ParseFile(fset, target.abs, nil, parser.ImportsOnly)
				if err != nil {
					mu.Lock()
					if parseErr == nil {
						parseErr = fmt.Errorf("parse imports %s: %w", target.rel, err)
					}
					mu.Unlock()
					return
				}
				for _, spec := range file.Imports {
					imp := unquoteImport(spec)
					if importsForbiddenTopLevel(imp, "sdks") || importsForbiddenTopLevel(imp, "apps") {
						mu.Lock()
						violations = append(violations, fmt.Sprintf("%s: forbidden import %q (runtime must never import sdks/** or apps/**)", target.rel, imp))
						mu.Unlock()
					}
				}
			}
		}()
	}
	wg.Wait()
	if parseErr != nil {
		t.Fatalf("%v", parseErr)
	}

	// 2. runtime/internal/mediacustody & runtime/internal/aidiagnostic (when present)
	// never import runtime/internal/aicatalog or runtime/internal/services/**.
	fset := token.NewFileSet()
	for _, pkgDir := range []string{"internal/mediacustody", "internal/aidiagnostic"} {
		absDir := filepath.Join(runtimeRoot, filepath.FromSlash(pkgDir))
		if !dirExists(absDir) {
			continue
		}
		walkGoFiles(t, absDir, false, func(path, _ string) {
			rel := relSlash(runtimeRoot, path)
			file, err := parser.ParseFile(fset, path, nil, parser.ImportsOnly)
			if err != nil {
				t.Fatalf("parse imports %s: %v", rel, err)
			}
			for _, spec := range file.Imports {
				imp := unquoteImport(spec)
				if imp == importAICatalog || strings.HasPrefix(imp, importAICatalog+"/") ||
					imp == importServicesPrefix || strings.HasPrefix(imp, importServicesPrefix+"/") {
					violations = append(violations, fmt.Sprintf("%s: forbidden import %q (%s must not depend on aicatalog or services/**)", rel, imp, pkgDir))
				}
			}
		})
	}

	sort.Strings(violations)
	return violations
}

func collectCloudDomainViolations(t *testing.T, runtimeRoot string) []string {
	t.Helper()
	var violations []string
	fset := token.NewFileSet()

	// 1. capabilitydriver/: 0 Cloud driver or registry declarations.
	capDir := filepath.Join(runtimeRoot, "internal", "capabilitydriver")
	if dirExists(capDir) {
		walkGoFiles(t, capDir, false, func(path, _ string) {
			rel := relSlash(runtimeRoot, path)
			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatalf("parse %s: %v", rel, err)
			}
			for _, decl := range file.Decls {
				switch d := decl.(type) {
				case *ast.GenDecl:
					if d.Tok != token.TYPE {
						continue
					}
					for _, spec := range d.Specs {
						ts, ok := spec.(*ast.TypeSpec)
						if !ok {
							continue
						}
						if isCloudDriverTypeName(ts.Name.Name) {
							violations = append(violations, fmt.Sprintf("%s: forbidden Cloud driver/registry type %q in capabilitydriver/", rel, ts.Name.Name))
						}
					}
				case *ast.FuncDecl:
					if d.Recv == nil && isCloudDriverRegistrationFunc(d.Name.Name) {
						violations = append(violations, fmt.Sprintf("%s: forbidden Cloud driver registration func %q in capabilitydriver/", rel, d.Name.Name))
					}
				}
			}
		})
	}

	// 2. nimillm/: 0 aicatalog imports, 0 runtimeartifact / artifactStore.Open, 0 http.Get/Head, 0 legacy caller URL fetchers.
	nimillmDir := filepath.Join(runtimeRoot, "internal", "nimillm")
	if dirExists(nimillmDir) {
		walkGoFiles(t, nimillmDir, false, func(path, _ string) {
			rel := relSlash(runtimeRoot, path)
			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatalf("parse %s: %v", rel, err)
			}
			for _, spec := range file.Imports {
				imp := unquoteImport(spec)
				if imp == importAICatalog || strings.HasPrefix(imp, importAICatalog+"/") {
					violations = append(violations, fmt.Sprintf("%s: forbidden aicatalog import %q in nimillm/", rel, imp))
				}
				if imp == importRuntimeArt || strings.HasPrefix(imp, importRuntimeArt+"/") {
					violations = append(violations, fmt.Sprintf("%s: forbidden direct runtimeartifact import %q in nimillm/ (must consume mediacustody.ResolvedMedia)", rel, imp))
				}
			}
			violations = append(violations, collectMediaBypassViolations(rel, file)...)
		})
	}

	// 3. runtime/internal/**: 0 RemoteModelCatalogID and 0 legacy Cloud single-model textBehaviorAdapterRegistry.
	internalDir := filepath.Join(runtimeRoot, "internal")
	if dirExists(internalDir) {
		walkGoFiles(t, internalDir, false, func(path, _ string) {
			rel := relSlash(runtimeRoot, path)
			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatalf("parse %s: %v", rel, err)
			}
			ast.Inspect(file, func(n ast.Node) bool {
				ident, ok := n.(*ast.Ident)
				if !ok {
					return true
				}
				switch ident.Name {
				case "RemoteModelCatalogID", "remoteModelCatalogID":
					violations = append(violations, fmt.Sprintf("%s: forbidden retired identifier %q", rel, ident.Name))
				case "textBehaviorAdapterRegistry", "textBehaviorCloudTarget":
					violations = append(violations, fmt.Sprintf("%s: forbidden legacy Cloud text behavior adapter identifier %q", rel, ident.Name))
				}
				return true
			})
		})
	}

	sort.Strings(violations)
	return dedupeStrings(violations)
}

func collectLocalExternalDomainViolations(t *testing.T, runtimeRoot string) []string {
	t.Helper()
	var violations []string
	fset := token.NewFileSet()

	// 1. capabilitydriver/ & externalexec/: 0 direct L1 bypass for caller media, 0 aicatalog imports.
	for _, pkgDir := range []string{"internal/capabilitydriver", "internal/externalexec"} {
		absDir := filepath.Join(runtimeRoot, filepath.FromSlash(pkgDir))
		if !dirExists(absDir) {
			continue
		}
		walkGoFiles(t, absDir, false, func(path, _ string) {
			rel := relSlash(runtimeRoot, path)
			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatalf("parse %s: %v", rel, err)
			}
			for _, spec := range file.Imports {
				imp := unquoteImport(spec)
				if imp == importAICatalog || strings.HasPrefix(imp, importAICatalog+"/") {
					violations = append(violations, fmt.Sprintf("%s: forbidden aicatalog import %q in %s", rel, imp, pkgDir))
				}
				if imp == importRuntimeArt || strings.HasPrefix(imp, importRuntimeArt+"/") {
					violations = append(violations, fmt.Sprintf("%s: forbidden direct runtimeartifact import %q in %s (must consume mediacustody.ResolvedMedia)", rel, imp, pkgDir))
				}
			}
			violations = append(violations, collectMediaBypassViolations(rel, file)...)
		})
	}

	// 2. D-07: Scan the ENTIRE runtime/internal/services/localservice/ package so
	// PrepareLoadout cannot depend on aicatalog directly OR transitively through
	// sibling helper files, and retired static catalog binding helpers cannot return.
	localServiceDir := filepath.Join(runtimeRoot, "internal", "services", "localservice")
	if dirExists(localServiceDir) {
		type localFuncInfo struct {
			name             string
			file             string
			directCatalogUse bool
			callees          map[string]bool
		}
		funcs := make(map[string]*localFuncInfo)
		addFunc := func(key, displayName, rel string) *localFuncInfo {
			info, ok := funcs[key]
			if !ok {
				info = &localFuncInfo{name: displayName, file: rel, callees: make(map[string]bool)}
				funcs[key] = info
			}
			return info
		}

		walkGoFiles(t, localServiceDir, false, func(path, _ string) {
			rel := relSlash(runtimeRoot, path)
			base := filepath.Base(path)
			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatalf("parse %s: %v", rel, err)
			}
			catalogAliases := importAliasesFor(file, importAICatalog)
			allImportAliases := make(map[string]bool)
			for _, spec := range file.Imports {
				imp := unquoteImport(spec)
				if spec.Name != nil && spec.Name.Name != "_" && spec.Name.Name != "." {
					allImportAliases[spec.Name.Name] = true
				} else if imp != "" {
					if idx := strings.LastIndex(imp, "/"); idx >= 0 {
						allImportAliases[imp[idx+1:]] = true
					} else {
						allImportAliases[imp] = true
					}
				}
				if imp == importAICatalog || strings.HasPrefix(imp, importAICatalog+"/") {
					if base == "service_loadout.go" || base == "service_loadout_execution.go" {
						violations = append(violations, fmt.Sprintf("%s: loadout preparation/execution file must not import aicatalog (%q)", rel, imp))
					}
				}
			}
			ast.Inspect(file, func(n ast.Node) bool {
				ident, ok := n.(*ast.Ident)
				if !ok {
					return true
				}
				switch ident.Name {
				case "validateLocalCatalogLoadoutRecipes", "uniqueRecommendedModelAssetForRecipeSlot", "uniqueRecommendedModelAsset":
					violations = append(violations, fmt.Sprintf("%s: forbidden static catalog loadout helper %q", rel, ident.Name))
				}
				return true
			})
			for _, decl := range file.Decls {
				fn, ok := decl.(*ast.FuncDecl)
				if !ok || fn.Name == nil {
					continue
				}
				key := "fn:" + fn.Name.Name
				if fn.Recv != nil && len(fn.Recv.List) > 0 {
					key = "method:" + fn.Name.Name
				}
				info := addFunc(key, fn.Name.Name, rel)
				ast.Inspect(fn, func(n ast.Node) bool {
					switch node := n.(type) {
					case *ast.SelectorExpr:
						if ident, ok := node.X.(*ast.Ident); ok && catalogAliases[ident.Name] {
							info.directCatalogUse = true
						}
						if node.Sel != nil && node.Sel.Name == "localProviderCatalog" {
							info.directCatalogUse = true
						}
					case *ast.CallExpr:
						switch callee := node.Fun.(type) {
						case *ast.Ident:
							info.callees["fn:"+callee.Name] = true
						case *ast.SelectorExpr:
							if ident, ok := callee.X.(*ast.Ident); ok && allImportAliases[ident.Name] {
								return true
							}
							if callee.Sel != nil {
								info.callees["method:"+callee.Sel.Name] = true
							}
						}
					}
					return true
				})
			}
		})

		for _, entry := range []string{"PrepareLoadout", "SelectLoadout", "ProjectSelectedLocalLoadout"} {
			entryKey := "method:" + entry
			if _, ok := funcs[entryKey]; !ok {
				entryKey = "fn:" + entry
				if _, ok := funcs[entryKey]; !ok {
					continue
				}
			}
			type queueNode struct {
				key  string
				path []string
			}
			visited := map[string]bool{entryKey: true}
			queue := []queueNode{{key: entryKey, path: []string{entry}}}
			for len(queue) > 0 {
				curr := queue[0]
				queue = queue[1:]
				info := funcs[curr.key]
				if info == nil {
					continue
				}
				if info.directCatalogUse {
					violations = append(violations, fmt.Sprintf("%s: %s must not depend on aicatalog (reachable via %s)", info.file, entry, strings.Join(curr.path, " -> ")))
					continue
				}
				calleeKeys := make([]string, 0, len(info.callees))
				for c := range info.callees {
					calleeKeys = append(calleeKeys, c)
				}
				sort.Strings(calleeKeys)
				for _, calleeKey := range calleeKeys {
					if visited[calleeKey] {
						continue
					}
					target, exists := funcs[calleeKey]
					if !exists {
						continue
					}
					visited[calleeKey] = true
					nextPath := append(append([]string(nil), curr.path...), target.name)
					queue = append(queue, queueNode{key: calleeKey, path: nextPath})
				}
			}
		}
	}

	sort.Strings(violations)
	return dedupeStrings(violations)
}

func collectMediaBypassViolations(rel string, file *ast.File) []string {
	var violations []string
	httpAliases := importAliasesFor(file, "net/http")

	ast.Inspect(file, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.FuncDecl:
			if node.Name.Name == "FetchAudioFromURI" || node.Name.Name == "readInlineMediaBytes" {
				violations = append(violations, fmt.Sprintf("%s: forbidden caller-URL fetcher %q (D-05)", rel, node.Name.Name))
			}
		case *ast.CallExpr:
			switch fn := node.Fun.(type) {
			case *ast.Ident:
				if fn.Name == "FetchAudioFromURI" || fn.Name == "readInlineMediaBytes" {
					violations = append(violations, fmt.Sprintf("%s: forbidden call to caller-URL fetcher %q (D-05)", rel, fn.Name))
				}
			case *ast.SelectorExpr:
				if fn.Sel.Name == "FetchAudioFromURI" || fn.Sel.Name == "readInlineMediaBytes" {
					violations = append(violations, fmt.Sprintf("%s: forbidden call to caller-URL fetcher %q (D-05)", rel, fn.Sel.Name))
				}
				if ident, ok := fn.X.(*ast.Ident); ok && httpAliases[ident.Name] && (fn.Sel.Name == "Get" || fn.Sel.Name == "Head") {
					violations = append(violations, fmt.Sprintf("%s: forbidden direct http.%s call (must not fetch caller https_url)", rel, fn.Sel.Name))
				}
				if fn.Sel.Name == "Open" && strings.Contains(strings.ToLower(selectorBaseName(fn.X)), "artifactstore") {
					violations = append(violations, fmt.Sprintf("%s: forbidden direct artifactStore.Open bypass of L1 mediacustody", rel))
				}
			}
		}
		return true
	})
	return violations
}

func isCloudDriverTypeName(name string) bool {
	return strings.HasPrefix(name, "Cloud") && (strings.HasSuffix(name, "Driver") || strings.HasSuffix(name, "Registry"))
}

func isCloudDriverRegistrationFunc(name string) bool {
	if strings.HasPrefix(name, "RegisterCloud") {
		return true
	}
	if strings.HasPrefix(name, "NewCloud") && strings.HasSuffix(name, "Registry") {
		return true
	}
	return strings.HasPrefix(name, "NewProductionCloud")
}

func importsForbiddenTopLevel(importPath, topLevel string) bool {
	if importPath == topLevel || strings.HasPrefix(importPath, topLevel+"/") {
		return true
	}
	if strings.Contains(importPath, "/"+topLevel+"/") || strings.HasSuffix(importPath, "/"+topLevel) {
		// Ignore unrelated external packages only if not under the nimi module;
		// for nimi or relative paths, any sdks/apps segment is forbidden.
		if strings.HasPrefix(importPath, "github.com/nimiplatform/nimi/") || !strings.Contains(importPath, ".") {
			return true
		}
	}
	return false
}

func importAliasesFor(file *ast.File, targetPath string) map[string]bool {
	aliases := make(map[string]bool)
	defaultName := targetPath
	if idx := strings.LastIndex(targetPath, "/"); idx >= 0 {
		defaultName = targetPath[idx+1:]
	}
	for _, spec := range file.Imports {
		if unquoteImport(spec) != targetPath {
			continue
		}
		if spec.Name == nil {
			aliases[defaultName] = true
		} else if spec.Name.Name != "_" && spec.Name.Name != "." {
			aliases[spec.Name.Name] = true
		}
	}
	return aliases
}

func selectorBaseName(expr ast.Expr) string {
	switch e := expr.(type) {
	case *ast.Ident:
		return e.Name
	case *ast.SelectorExpr:
		return e.Sel.Name
	default:
		return ""
	}
}

func unquoteImport(spec *ast.ImportSpec) string {
	if spec == nil || spec.Path == nil {
		return ""
	}
	value, err := strconv.Unquote(spec.Path.Value)
	if err != nil {
		return strings.Trim(spec.Path.Value, `"`)
	}
	return value
}

func runtimeModuleRoot(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatalf("runtime.Caller(0) failed")
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(thisFile), "..", ".."))
	if _, err := os.Stat(filepath.Join(root, "go.mod")); err != nil {
		t.Fatalf("expected runtime go.mod under %s: %v", root, err)
	}
	return root
}

func walkGoFiles(t *testing.T, root string, includeTests bool, visit func(absPath, relSlash string)) {
	t.Helper()
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || name == "testdata" || name == "node_modules" {
				return filepath.SkipDir
			}
			if path != root && filepath.Dir(path) == root && (name == "gen" || name == "licenses" || name == "native" || name == "proto") {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		if !strings.HasSuffix(name, ".go") {
			return nil
		}
		if !includeTests && strings.HasSuffix(name, "_test.go") {
			return nil
		}
		visit(path, relSlash(root, path))
		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", root, err)
	}
}

func relSlash(root, path string) string {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return filepath.ToSlash(path)
	}
	return filepath.ToSlash(rel)
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func dedupeStrings(values []string) []string {
	if len(values) < 2 {
		return values
	}
	out := values[:0]
	for _, v := range values {
		if len(out) == 0 || out[len(out)-1] != v {
			out = append(out, v)
		}
	}
	return out
}

func writeSyntheticGo(t *testing.T, root, rel, src string) {
	t.Helper()
	full := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", full, err)
	}
	if err := os.WriteFile(full, []byte(src), 0o600); err != nil {
		t.Fatalf("write %s: %v", full, err)
	}
}
