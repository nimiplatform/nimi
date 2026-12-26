package conformance

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"go/parser"
	"go/token"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/structpb"
	"gopkg.in/yaml.v3"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec/ollama"
	"github.com/nimiplatform/nimi/runtime/internal/grpcserver"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	connectorservice "github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
)

const (
	matrixDay0UnlistedModel = "day0-unlisted-future-model-99"
	matrixSecretSentinel    = "MATRIX_UPSTREAM_SECRET_DO_NOT_LEAK_998877"
)

type canonicalCapabilityCatalogYAML struct {
	Version      int `yaml:"version"`
	Capabilities []struct {
		CapabilityID string `yaml:"capabilityId"`
	} `yaml:"capabilities"`
}

type capabilityRouteSpec struct {
	CloudSupported     bool
	LocalSupported     bool
	ExternalKind       string // "", "ollama", "comfyui"
	CloudDialects      []string
	CloudProfileSample struct {
		Provider string
		Dialect  string
	}
}

var canonicalMatrixRouteSpecs = map[string]capabilityRouteSpec{
	aicapabilities.TextGenerate: {
		CloudSupported: true,
		LocalSupported: true,
		ExternalKind:   "ollama",
		CloudDialects: []string{
			nimillm.DialectAnthropicMessages,
			nimillm.DialectBedrockConverse,
			nimillm.DialectGeminiGenerateContent,
			nimillm.DialectGeminiInteractions,
			nimillm.DialectOpenAIChatCompletions,
			nimillm.DialectOpenAIResponses,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIChatCompletions},
	},
	aicapabilities.TextEmbed: {
		CloudSupported: true,
		LocalSupported: true,
		ExternalKind:   "ollama",
		CloudDialects: []string{
			nimillm.DialectCohereEmbedV2,
			nimillm.DialectGeminiEmbed,
			nimillm.DialectOpenAIEmbeddings,
			nimillm.DialectQianfanEmbedV2,
			nimillm.DialectVolcengineMultimodalEmbed,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIEmbeddings},
	},
	aicapabilities.TextRerank: {
		CloudSupported: true,
		LocalSupported: true,
		CloudDialects: []string{
			nimillm.DialectCohereRerank,
			nimillm.DialectDashScopeRerank,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "cohere", Dialect: nimillm.DialectCohereRerank},
	},
	aicapabilities.TextDecide: {
		CloudSupported: true,
		LocalSupported: true,
		CloudDialects: []string{
			nimillm.DialectGeminiDecisions,
			nimillm.DialectTypeSafeSystemOne,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "typesafe", Dialect: nimillm.DialectTypeSafeSystemOne},
	},
	aicapabilities.TextAnnotate: {
		LocalSupported: true,
	},
	aicapabilities.ImageGenerate: {
		CloudSupported: true,
		LocalSupported: true,
		ExternalKind:   "comfyui",
		CloudDialects: []string{
			"vidu.async_image",
			nimillm.DialectDashScopeImages,
			nimillm.DialectFluxAsync,
			nimillm.DialectGeminiImages,
			nimillm.DialectIdeogramImages,
			nimillm.DialectKlingAsync,
			nimillm.DialectKlingOmniImage,
			nimillm.DialectLumaAgents,
			nimillm.DialectMiniMaxImages,
			nimillm.DialectOpenAIChatImages,
			nimillm.DialectOpenAIImages,
			nimillm.DialectOpenAIImagesJSON,
			nimillm.DialectOpenRouterImages,
			nimillm.DialectStabilityImages,
			nimillm.DialectXAIImages,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIImages},
	},
	aicapabilities.VideoGenerate: {
		CloudSupported: true,
		LocalSupported: true,
		ExternalKind:   "comfyui",
		CloudDialects: []string{
			"vidu.async_video",
			nimillm.DialectDashScopeVideo,
			nimillm.DialectFluxAsync,
			nimillm.DialectFluxReferenceVideo,
			nimillm.DialectGeminiOmniVideo,
			nimillm.DialectGLMAsyncVideo,
			nimillm.DialectKlingAsync,
			nimillm.DialectLumaAgents,
			nimillm.DialectMiniMaxVideo,
			nimillm.DialectOpenAIVideoCompat,
			nimillm.DialectOpenRouterVideo,
			nimillm.DialectPikaVideo,
			nimillm.DialectRunwayVideo,
			nimillm.DialectTogetherVideo,
			nimillm.DialectVolcengineArkVideo,
			nimillm.DialectXAIVideo,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIVideoCompat},
	},
	aicapabilities.AudioSynthesize: {
		CloudSupported: true,
		LocalSupported: true,
		CloudDialects: []string{
			nimillm.ViduTTSDialectID,
			nimillm.DialectAWSPollyTTS,
			nimillm.DialectAzureSpeechTTS,
			nimillm.DialectDashScopeTTS,
			nimillm.DialectDashScopeTTSWS,
			nimillm.DialectElevenLabsTTS,
			nimillm.DialectFishAudioTTS,
			nimillm.DialectGeminiTTS,
			nimillm.DialectGoogleCloudTTS,
			nimillm.DialectMiniMaxTTS,
			nimillm.DialectMistralTTS,
			nimillm.DialectOpenAIAudioSpeech,
			nimillm.DialectOpenAIChatAudio,
			nimillm.DialectOpenSpeechTTS,
			nimillm.DialectXAITTS,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIAudioSpeech},
	},
	aicapabilities.AudioTranscribe: {
		CloudSupported: true,
		LocalSupported: true,
		CloudDialects: []string{
			nimillm.DialectDashScopeASR,
			nimillm.DialectDashScopeASRWS,
			nimillm.DialectGeminiTranscribe,
			nimillm.DialectOpenAIAudioTranscriptions,
			nimillm.DialectOpenAIChatTranscribe,
			nimillm.DialectOpenSpeechASR,
			nimillm.DialectXAITranscribe,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIAudioTranscriptions},
	},
	aicapabilities.VoiceCreate: {
		CloudSupported: true,
		LocalSupported: true,
		CloudDialects: []string{
			"vidu.s3_voice",
			"vidu.voice",
			nimillm.DialectDashScopeVoice,
			nimillm.DialectElevenLabsVoice,
			nimillm.DialectFishAudioVoice,
			nimillm.DialectGeminiVoice,
			nimillm.DialectMiMoVoice,
			nimillm.DialectMistralVoice,
			nimillm.DialectStepFunVoice,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "dashscope", Dialect: nimillm.DialectDashScopeVoice},
	},
	aicapabilities.MusicGenerate: {
		CloudSupported: true,
		LocalSupported: true,
		CloudDialects: []string{
			nimillm.DialectElevenLabsMusic,
			nimillm.DialectGeminiLyria,
			nimillm.DialectLoudlyMusic,
			nimillm.DialectMiniMaxMusic,
			nimillm.DialectMubertMusic,
			nimillm.DialectOpenAIMusicCompat,
			nimillm.DialectSoundverseMusic,
			nimillm.DialectStabilityAudio,
			nimillm.DialectStabilityAudioAsync,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai_compatible", Dialect: nimillm.DialectOpenAIMusicCompat},
	},
	aicapabilities.SoundEffectGenerate: {
		CloudSupported: true,
		LocalSupported: false,
		CloudDialects: []string{
			nimillm.ViduSoundEffectDialectID,
			nimillm.DialectElevenLabsSoundEffects,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "elevenlabs", Dialect: nimillm.DialectElevenLabsSoundEffects},
	},
	aicapabilities.WorldGenerate: {
		CloudSupported: true,
		LocalSupported: false,
		CloudDialects: []string{
			nimillm.DialectSpAItialWorlds,
			nimillm.DialectWorldLabsWorlds,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "worldlabs", Dialect: nimillm.DialectWorldLabsWorlds},
	},
	aicapabilities.RealtimeInteract: {
		CloudSupported: true,
		LocalSupported: false,
		CloudDialects: []string{
			"vidu.hosted_avatar",
			nimillm.DialectDashScopeRealtime38WS,
			nimillm.DialectGeminiBidiWS,
			nimillm.DialectOpenAILiveWS,
			nimillm.DialectOpenAIRealtimeWS,
		},
		CloudProfileSample: struct {
			Provider string
			Dialect  string
		}{Provider: "openai", Dialect: nimillm.DialectOpenAIRealtimeWS},
	},
	aicapabilities.AudioSeparate:     {LocalSupported: true},
	aicapabilities.AudioSpeakerEmbed: {LocalSupported: true},
	aicapabilities.MusicTranscribe:   {LocalSupported: true},
	aicapabilities.AudioVoiceConvert: {LocalSupported: true},
	aicapabilities.DocumentLayout:    {LocalSupported: true},
	aicapabilities.DocumentOCR:       {LocalSupported: true},
	aicapabilities.VisionLocate:      {LocalSupported: true},
	aicapabilities.ImageFaceSwap:     {LocalSupported: true},
	aicapabilities.VideoFaceSwap:     {LocalSupported: true},
	aicapabilities.ImageUpscale:      {LocalSupported: true},
	aicapabilities.VideoUpscale: {LocalSupported: true, CloudSupported: true, CloudDialects: []string{nimillm.ViduUpscaleDialectID}, CloudProfileSample: struct {
		Provider string
		Dialect  string
	}{"vidu", nimillm.ViduUpscaleDialectID}},
	aicapabilities.VideoPortraitAnimate: {CloudSupported: true, CloudDialects: []string{nimillm.ViduPortraitDialectID}, CloudProfileSample: struct {
		Provider string
		Dialect  string
	}{"vidu", nimillm.ViduPortraitDialectID}},
	aicapabilities.VideoTransform: {CloudSupported: true, CloudDialects: []string{nimillm.ViduTransformDialectID}, CloudProfileSample: struct {
		Provider string
		Dialect  string
	}{"vidu", nimillm.ViduTransformDialectID}},
	aicapabilities.HandLandmarks:   {LocalSupported: true},
	aicapabilities.HeadReconstruct: {LocalSupported: true},
	aicapabilities.FaceTrack:       {LocalSupported: true},
	aicapabilities.MaterialNormals: {LocalSupported: true},
}

// TestPipelineMatrix is the canonical capability × 3-route (Cloud, Local, External)
// end-to-end conformance matrix. It dynamically parses
// config/platform-canonical-capability-catalog.yaml and verifies all declared
// supported routes and all fail-closed unsupported route rejections without
// skipping any matrix cell.
func TestPipelineMatrix(t *testing.T) {
	runtimeRoot := runtimeModuleRoot(t)
	catalogCaps := loadCanonicalCapabilityCatalogFromYAML(t, runtimeRoot)

	t.Run("CatalogCapabilityParity", func(t *testing.T) {
		goCaps := aicapabilities.CanonicalCatalog()
		sortedYAML := append([]string(nil), catalogCaps...)
		sortedGo := append([]string(nil), goCaps...)
		sort.Strings(sortedYAML)
		sort.Strings(sortedGo)
		if !slices.Equal(sortedYAML, sortedGo) {
			t.Fatalf("catalog YAML vs aicapabilities.CanonicalCatalog mismatch:\nyaml=%v\ngo  =%v", sortedYAML, sortedGo)
		}

		specCaps := make([]string, 0, len(canonicalMatrixRouteSpecs))
		for capID := range canonicalMatrixRouteSpecs {
			specCaps = append(specCaps, capID)
		}
		sort.Strings(specCaps)
		if !slices.Equal(sortedYAML, specCaps) {
			t.Fatalf("catalog YAML vs matrix route spec mismatch:\nyaml=%v\nspec=%v", sortedYAML, specCaps)
		}
	})

	cloudReg := nimillm.NewDialectRegistry()
	if err := nimillm.RegisterCloudDialects(cloudReg); err != nil {
		t.Fatalf("nimillm.RegisterCloudDialects failed: %v", err)
	}

	localReg := capabilitydriver.NewProductionRegistry()

	extReg, err := grpcserver.NewDefaultExternalExecutorRegistry()
	if err != nil {
		t.Fatalf("grpcserver.NewDefaultExternalExecutorRegistry failed: %v", err)
	}

	t.Run("GlobalRouteInvariants", func(t *testing.T) {
		// Local: ValidateTopology passes with zero aicatalog imports in capabilitydriver/,
		// and sdcpp descriptors + audiocpp primitive recipes resolve in NewProductionRegistry().
		if err := localReg.ValidateTopology(); err != nil {
			t.Fatalf("capabilitydriver.NewProductionRegistry().ValidateTopology() failed: %v", err)
		}
		assertZeroAICatalogImportsInPackage(t, filepath.Join(runtimeRoot, "internal", "capabilitydriver"))

		sdImages := capabilitydriver.SDCppImageDescriptors()
		sdVideos := capabilitydriver.SDCppVideoDescriptors()
		sdUpscales := capabilitydriver.SDCppUpscaleDescriptors()
		if len(sdImages) == 0 || len(sdVideos) == 0 || len(sdUpscales) == 0 {
			t.Fatalf("expected non-empty sdcpp descriptors: image=%d video=%d upscale=%d", len(sdImages), len(sdVideos), len(sdUpscales))
		}
		for _, desc := range sdImages {
			if _, drv, ok := localReg.ResolveRecipe(desc.RecipeID); !ok || drv == nil {
				t.Fatalf("sdcpp image descriptor %q failed to resolve in production registry", desc.RecipeID)
			}
		}
		for _, desc := range sdVideos {
			if _, drv, ok := localReg.ResolveRecipe(desc.RecipeID); !ok || drv == nil {
				t.Fatalf("sdcpp video descriptor %q failed to resolve in production registry", desc.RecipeID)
			}
		}
		for _, desc := range sdUpscales {
			if _, drv, ok := localReg.ResolveRecipe(desc.RecipeID); !ok || drv == nil {
				t.Fatalf("sdcpp upscale descriptor %q failed to resolve in production registry", desc.RecipeID)
			}
		}
		var audioCppRecipes []capabilitydriver.RecipeDescriptor
		for _, desc := range localReg.Recipes() {
			if strings.HasPrefix(desc.Identity.DriverDialect, "audio.cpp/") {
				audioCppRecipes = append(audioCppRecipes, desc)
			}
		}
		if len(audioCppRecipes) == 0 {
			t.Fatal("expected non-empty audio.cpp recipes in production registry")
		}
		for _, desc := range audioCppRecipes {
			if _, drv, ok := localReg.ResolveRecipe(desc.RecipeID); !ok || drv == nil {
				t.Fatalf("audiocpp recipe %q (%s) failed to resolve in production registry", desc.RecipeID, desc.CapabilityContract)
			}
		}

		// External: verify default ExternalExecutorRegistry registers narrow interfaces strictly.
		if _, ok := extReg.Inspector(externalexec.AdapterOllama); !ok {
			t.Fatal("external registry missing Ollama EndpointInspector")
		}
		if _, ok := extReg.TextEmbed(externalexec.AdapterOllama); !ok {
			t.Fatal("external registry missing Ollama TextEmbedExecutor")
		}
		if _, ok := extReg.MediaJob(externalexec.AdapterOllama); ok {
			t.Fatal("Ollama must not be registered as MediaJobExecutor")
		}
		for _, comfyKind := range []externalexec.AdapterKind{externalexec.AdapterComfyUIServer, externalexec.AdapterComfyAPIV2} {
			if _, ok := extReg.Inspector(comfyKind); !ok {
				t.Fatalf("external registry missing %s EndpointInspector", comfyKind)
			}
			if _, ok := extReg.MediaJob(comfyKind); !ok {
				t.Fatalf("external registry missing %s MediaJobExecutor", comfyKind)
			}
			if _, ok := extReg.TextEmbed(comfyKind); ok {
				t.Fatalf("%s must not be registered as TextEmbedExecutor", comfyKind)
			}
		}
	})

	// Pre-group local recipes by capability contract for O(1) lookup per cell.
	localRecipesByCap := make(map[string][]capabilitydriver.RecipeDescriptor)
	for _, desc := range localReg.Recipes() {
		localRecipesByCap[desc.CapabilityContract] = append(localRecipesByCap[desc.CapabilityContract], desc)
	}

	for _, capID := range catalogCaps {
		spec := canonicalMatrixRouteSpecs[capID]
		t.Run("Capability/"+capID, func(t *testing.T) {
			t.Run("Cloud", func(t *testing.T) {
				if spec.CloudSupported {
					verifyCloudSupportedCapability(t, cloudReg, capID, spec)
				} else {
					verifyCloudUnsupportedCapability(t, cloudReg, capID)
				}
			})

			t.Run("Local", func(t *testing.T) {
				if spec.LocalSupported {
					verifyLocalSupportedCapability(t, localReg, capID, localRecipesByCap[capID])
				} else {
					verifyLocalUnsupportedCapability(t, localReg, capID, localRecipesByCap[capID])
				}
			})

			t.Run("External", func(t *testing.T) {
				if spec.ExternalKind != "" {
					verifyExternalSupportedCapability(t, capID, spec.ExternalKind)
				} else {
					verifyExternalUnsupportedCapability(t, capID)
				}
			})
		})
	}
}

func loadCanonicalCapabilityCatalogFromYAML(t *testing.T, runtimeRoot string) []string {
	t.Helper()
	repoRoot := filepath.Dir(runtimeRoot)
	catalogPath := filepath.Join(repoRoot, "config", "platform-canonical-capability-catalog.yaml")
	raw, err := os.ReadFile(catalogPath)
	if err != nil {
		t.Fatalf("read %s: %v", catalogPath, err)
	}
	var doc canonicalCapabilityCatalogYAML
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal %s: %v", catalogPath, err)
	}
	seen := make(map[string]struct{}, len(doc.Capabilities))
	caps := make([]string, 0, len(doc.Capabilities))
	for _, entry := range doc.Capabilities {
		id := strings.TrimSpace(entry.CapabilityID)
		if id == "" {
			t.Fatalf("%s contains empty capabilityId", catalogPath)
		}
		if _, dup := seen[id]; dup {
			t.Fatalf("%s contains duplicate capabilityId %q", catalogPath, id)
		}
		seen[id] = struct{}{}
		caps = append(caps, id)
	}
	return caps
}

func assertZeroAICatalogImportsInPackage(t *testing.T, pkgDir string) {
	t.Helper()
	fset := token.NewFileSet()
	entries, err := os.ReadDir(pkgDir)
	if err != nil {
		t.Fatalf("read dir %s: %v", pkgDir, err)
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		fullPath := filepath.Join(pkgDir, entry.Name())
		file, err := parser.ParseFile(fset, fullPath, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse imports %s: %v", fullPath, err)
		}
		for _, spec := range file.Imports {
			imp := unquoteImport(spec)
			if imp == importAICatalog || strings.HasPrefix(imp, importAICatalog+"/") {
				t.Fatalf("%s imports forbidden aicatalog package %q", fullPath, imp)
			}
		}
	}
}

// ===========================================================================
// Cloud Route Verification (13 Supported + 14 Fail-Closed Unsupported)
// ===========================================================================

func verifyCloudSupportedCapability(t *testing.T, reg *nimillm.DialectRegistry, capID string, spec capabilityRouteSpec) {
	t.Helper()

	// 1. Verify exact D-02 dialect ID set registered for this capability.
	gotIDs := reg.ListIDsByCapability(capID)
	wantIDs := append([]string(nil), spec.CloudDialects...)
	sort.Strings(wantIDs)
	if !slices.Equal(gotIDs, wantIDs) {
		t.Fatalf("Cloud dialects for %s = %v, want %v", capID, gotIDs, wantIDs)
	}

	oversizedSecretBody := []byte(`{"error":{"code":"upstream_bad_gateway","message":"` + matrixSecretSentinel + " " + strings.Repeat("X", 400) + `"}}`)
	jsonHdr := http.Header{"Content-Type": []string{"application/json"}}

	for _, dialect := range reg.ListByCapability(capID) {
		if err := nimillm.ValidateDialectID(dialect.ID()); err != nil {
			t.Fatalf("dialect %q failed D-02 ID validation: %v", dialect.ID(), err)
		}
		if dialect.Capability() != capID {
			t.Fatalf("dialect %q capability = %q, want %q", dialect.ID(), dialect.Capability(), capID)
		}
		if err := dialect.Surface(nil).ValidateAllowRemoteHTTPSParity(dialect.CustodyBudget(nil)); err != nil {
			t.Fatalf("dialect (%s, %s) failed D-05 AllowRemoteHTTPS parity: %v", dialect.ID(), capID, err)
		}

		// Verify concrete family interface resolution.
		verifyCloudDialectFamilyResolution(t, reg, capID, dialect.ID())

		// Verify NormalizeError contract (sanitized <= 256B, TypeSafe body discard).
		normErr := dialect.NormalizeError(http.StatusBadGateway, oversizedSecretBody, jsonHdr)
		assertNormalizedUpstreamError(t, dialect.ID(), normErr, http.StatusBadGateway)

		// Verify connector.ProjectCloudCapabilityProfile for unlisted Day-0 model.
		profile := connectorservice.ProjectCloudCapabilityProfile(
			spec.CloudProfileSample.Provider,
			capID,
			matrixDay0UnlistedModel,
			dialect.ID(),

			nil,
			nil,
		)
		if profile == nil {
			t.Fatalf("ProjectCloudCapabilityProfile(%s, %s, %s) returned nil", spec.CloudProfileSample.Provider, capID, dialect.ID())
		}
		if profile.GetWireDialect() != dialect.ID() {
			t.Fatalf("ProjectCloudCapabilityProfile wire_dialect = %q, want %q", profile.GetWireDialect(), dialect.ID())
		}
		if profile.ContextWindowTokens != nil {
			t.Fatalf("ProjectCloudCapabilityProfile fabricated ContextWindowTokens=%d for unlisted model", profile.GetContextWindowTokens())
		}
	}

	// Also verify default-dialect resolution when wireDialect is omitted.
	defaultProfile := connectorservice.ProjectCloudCapabilityProfile(
		spec.CloudProfileSample.Provider,
		capID,
		matrixDay0UnlistedModel,
		"",

		nil,
		nil,
	)
	if defaultProfile == nil || defaultProfile.GetWireDialect() == "" {
		t.Fatalf("ProjectCloudCapabilityProfile default dialect empty for (%s, %s): %+v", spec.CloudProfileSample.Provider, capID, defaultProfile)
	}
	if defaultProfile.ContextWindowTokens != nil {
		t.Fatalf("ProjectCloudCapabilityProfile default fabricated ContextWindowTokens=%d for unlisted model", defaultProfile.GetContextWindowTokens())
	}

	// 2. Exercise live Day-0 unlisted model + L2 Wire-Honesty against httptest.NewServer.
	exerciseCloudCapabilityLiveDay0AndWireHonesty(t, reg, capID)
}

func verifyCloudDialectFamilyResolution(t *testing.T, reg *nimillm.DialectRegistry, capID, dialectID string) {
	t.Helper()
	switch capID {
	case aicapabilities.TextGenerate:
		if _, err := reg.ResolveText(dialectID); err != nil {
			t.Fatalf("ResolveText(%q): %v", dialectID, err)
		}
	case aicapabilities.TextEmbed:
		if _, err := reg.ResolveEmbed(dialectID); err != nil {
			t.Fatalf("ResolveEmbed(%q): %v", dialectID, err)
		}
	case aicapabilities.TextRerank:
		if _, err := reg.ResolveRerank(dialectID); err != nil {
			t.Fatalf("ResolveRerank(%q): %v", dialectID, err)
		}
	case aicapabilities.TextDecide:
		if _, err := reg.ResolveDecide(dialectID); err != nil {
			t.Fatalf("ResolveDecide(%q): %v", dialectID, err)
		}
	case aicapabilities.ImageGenerate:
		_, syncErr := reg.ResolveImage(dialectID)
		_, asyncErr := reg.ResolveAsyncImage(dialectID)
		if syncErr != nil && asyncErr != nil {
			t.Fatalf("Image dialect %q implements neither ImageDialect (%v) nor AsyncImageDialect (%v)", dialectID, syncErr, asyncErr)
		}
	case aicapabilities.VideoGenerate:
		if _, err := reg.ResolveVideo(dialectID); err != nil {
			t.Fatalf("ResolveVideo(%q): %v", dialectID, err)
		}
	case aicapabilities.AudioSynthesize:
		if _, err := reg.ResolveSpeech(dialectID); err != nil {
			t.Fatalf("ResolveSpeech(%q): %v", dialectID, err)
		}
	case aicapabilities.AudioTranscribe:
		if _, err := reg.ResolveTranscribe(dialectID); err != nil {
			t.Fatalf("ResolveTranscribe(%q): %v", dialectID, err)
		}
	case aicapabilities.VoiceCreate:
		if _, err := reg.ResolveVoice(dialectID); err != nil {
			t.Fatalf("ResolveVoice(%q): %v", dialectID, err)
		}
	case aicapabilities.MusicGenerate:
		_, syncErr := reg.ResolveMusic(dialectID)
		_, asyncErr := reg.ResolveAsyncMusic(dialectID)
		if syncErr != nil && asyncErr != nil {
			t.Fatalf("Music dialect %q implements neither MusicDialect (%v) nor AsyncMusicDialect (%v)", dialectID, syncErr, asyncErr)
		}
	case aicapabilities.SoundEffectGenerate:
		if _, err := reg.ResolveSoundEffect(dialectID); err != nil {
			if _, asyncErr := reg.ResolveAsyncSoundEffect(dialectID); asyncErr != nil {
				t.Fatal(asyncErr)
			}
		}
	case aicapabilities.WorldGenerate:
		if _, err := reg.ResolveWorld(dialectID); err != nil {
			t.Fatalf("ResolveWorld(%q): %v", dialectID, err)
		}
	case aicapabilities.RealtimeInteract:
		if _, err := reg.ResolveRealtime(dialectID); err != nil {
			d, _ := reg.Resolve(dialectID, capID)
			if _, ok := d.(nimillm.VisualSessionDialect); !ok {
				t.Fatal(err)
			}
		}
	case aicapabilities.VideoTransform, aicapabilities.VideoPortraitAnimate, aicapabilities.VideoUpscale:
		d, err := reg.Resolve(dialectID, capID)
		if _, ok := d.(nimillm.VisualJobDialect); err != nil || !ok {
			t.Fatalf("invalid visual job dialect %s", dialectID)
		}
	default:
		t.Fatalf("unhandled Cloud capability %q", capID)
	}
}

func verifyCloudUnsupportedCapability(t *testing.T, reg *nimillm.DialectRegistry, capID string) {
	t.Helper()
	if got := reg.ListByCapability(capID); len(got) != 0 {
		t.Fatalf("Local-only capability %q unexpectedly has %d Cloud dialects registered: %v", capID, len(got), reg.ListIDsByCapability(capID))
	}
	if _, err := reg.Resolve(nimillm.DialectOpenAIChatCompletions, capID); err == nil {
		t.Fatalf("DialectRegistry.Resolve succeeded for unsupported Cloud capability %q", capID)
	} else {
		diagErr, ok := aidiagnostic.FromError(err)
		if !ok || diagErr.Diagnostic.Layer != aidiagnostic.ConfigOrRouting || diagErr.ReasonCode != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
			t.Fatalf("Resolve(%q) error = %+v, want ConfigOrRouting/AI_ROUTE_UNSUPPORTED", capID, err)
		}
	}
	for provider := range connectorservice.ProviderDialectPolicies {
		if connectorservice.ProviderSupportsCapability(provider, capID) {
			t.Fatalf("Cloud provider %q unexpectedly admits Local-only capability %q", provider, capID)
		}
	}
}

func exerciseCloudCapabilityLiveDay0AndWireHonesty(t *testing.T, reg *nimillm.DialectRegistry, capID string) {
	t.Helper()
	ctx := context.Background()

	switch capID {
	case aicapabilities.VideoTransform, aicapabilities.VideoUpscale, aicapabilities.VideoPortraitAnimate:
		spec := &runtimev1.ScenarioSpec{}
		kind := mediacustody.MediaKindVideo
		mime := "video/mp4"
		switch capID {
		case aicapabilities.VideoUpscale:
			spec.Spec = &runtimev1.ScenarioSpec_VideoUpscale{VideoUpscale: &runtimev1.MediaUpscaleScenarioSpec{TargetResolution: "1080p"}}
		case aicapabilities.VideoTransform:
			spec.Spec = &runtimev1.ScenarioSpec_VideoTransform{VideoTransform: &runtimev1.VideoTransformScenarioSpec{TransformKind: runtimev1.VideoTransformOperation_VIDEO_TRANSFORM_OPERATION_STYLE_TRANSFER, Instruction: "painted"}}
		case aicapabilities.VideoPortraitAnimate:
			kind = mediacustody.MediaKindImage
			mime = "image/png"
			spec.Spec = &runtimev1.ScenarioSpec_VideoPortraitAnimate{VideoPortraitAnimate: &runtimev1.VideoPortraitAnimateScenarioSpec{Text: "Hello"}}
		}
		var reply atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if capID != aicapabilities.VideoUpscale && body["model"] != matrixDay0UnlistedModel {
				t.Errorf("model changed: %v", body["model"])
			}
			if reply.Load() == 1 {
				_, _ = w.Write([]byte(`{}`))
				return
			}
			_, _ = w.Write([]byte(`{"task_id":"day0","state":"created"}`))
		}))
		defer srv.Close()
		d := reg.ListByCapability(capID)[0].(nimillm.VisualJobDialect)
		target := matrixCloudTarget("vidu", srv.URL)
		media := &matrixMemResolvedMedia{byRole: map[mediacustody.Role][]mediacustody.CapturedInput{mediacustody.RoleSource: {{Role: mediacustody.RoleSource, MediaKind: kind, MIMEType: mime, SourceKind: mediacustody.SourceKindHTTPSURL, RemoteURL: "https://example.com/source"}}}}
		receipt, err := d.SubmitVisualJob(ctx, target, spec, media)
		if err != nil || receipt == nil || receipt.TaskID != "day0" {
			t.Fatal("visual creation failed", err)
		}
		reply.Store(1)
		_, err = d.SubmitVisualJob(ctx, target, spec, media)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
	case aicapabilities.TextGenerate:
		d, err := reg.ResolveText(nimillm.DialectOpenAIChatCompletions)
		if err != nil {
			t.Fatalf("ResolveText: %v", err)
		}
		var mode atomic.Int32 // 0=ok, 1=malformed, 2=http502
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"choices": "not-an-array"`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id": "chatcmpl-day0",
					"choices": []map[string]any{{
						"finish_reason": "stop",
						"message":       map[string]any{"role": "assistant", "content": "day0-ok"},
					}},
					"usage": map[string]any{"prompt_tokens": 5, "completion_tokens": 2},
				})
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		req := &nimillm.TextRequest{
			Messages: []nimillm.TextMessage{{
				Role:  nimillm.TextMessageRoleUser,
				Parts: []nimillm.TextContentPart{{Kind: nimillm.TextContentPartKindText, Text: "ping"}},
			}},
		}
		// (a) Day-0 unlisted model executes cleanly.
		resp, err := d.GenerateSync(ctx, target, req, nil)
		if err != nil || resp == nil || resp.Text != "day0-ok" {
			t.Fatalf("text.generate Day-0 failed: resp=%+v err=%v", resp, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("text.generate wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		// (b1) Pre-send DialectSurface rejection (zero upstream requests).
		beforeHits := hits.Load()
		badReq := *req
		badReq.PreviousResponseID = "resp_unsupported_on_chat"
		_, err = d.GenerateSync(ctx, target, &badReq, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatalf("pre-send DialectSurface rejection leaked HTTP request")
		}
		// Unsupported media role fails pre-send with DialectSurface.
		_, err = d.GenerateSync(ctx, target, req, matrixSingleMedia(mediacustody.RoleMask, mediacustody.MediaKindImage, "image/png", makeMatrixPNG(t)))
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatalf("unsupported media role leaked HTTP request")
		}
		// (b2) Malformed upstream payload -> WireDecode.
		mode.Store(1)
		_, err = d.GenerateSync(ctx, target, req, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		// (b3) Upstream HTTP error -> UpstreamOrEngine, sanitized <= 256B.
		mode.Store(2)
		_, err = d.GenerateSync(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.TextEmbed:
		d, err := reg.ResolveEmbed(nimillm.DialectOpenAIEmbeddings)
		if err != nil {
			t.Fatalf("ResolveEmbed: %v", err)
		}
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"data":[{"index":0,"embedding":[]}]}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"data":  []map[string]any{{"index": 0, "embedding": []float64{0.25, -0.5, 0.75}}},
					"usage": map[string]any{"prompt_tokens": 3},
				})
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		req := &nimillm.EmbedRequest{Texts: []string{"hello day0"}}
		resp, err := d.Embed(ctx, target, req, nil)
		if err != nil || resp == nil || resp.Dimension != 3 || len(resp.Vectors) != 1 {
			t.Fatalf("text.embed Day-0 failed: resp=%+v err=%v", resp, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("text.embed wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		beforeHits := hits.Load()
		_, err = d.Embed(ctx, target, &nimillm.EmbedRequest{Texts: []string{"hi"}, Truncate: "END"}, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatal("text.embed pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.Embed(ctx, target, req, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.Embed(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.TextRerank:
		d, err := reg.ResolveRerank(nimillm.DialectCohereRerank)
		if err != nil {
			t.Fatalf("ResolveRerank: %v", err)
		}
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"results":[{"index":999,"relevance_score":0.9}]}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"results": []map[string]any{
						{"index": 1, "relevance_score": 0.95},
						{"index": 0, "relevance_score": 0.25},
					},
				})
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("cohere", srv.URL)
		req := &nimillm.RerankRequest{
			Query: "capital of france",
			Documents: []nimillm.RerankDocument{
				{ID: "d0", Text: "Berlin"},
				{ID: "d1", Text: "Paris"},
			},
		}
		resp, err := d.Rerank(ctx, target, req, nil)
		if err != nil || resp == nil || len(resp.Results) != 2 || resp.Results[0].Index != 1 {
			t.Fatalf("text.rerank Day-0 failed: resp=%+v err=%v", resp, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("text.rerank wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		beforeHits := hits.Load()
		ord0 := 0
		_, err = d.Rerank(ctx, target, &nimillm.RerankRequest{
			Query:     "q",
			Documents: []nimillm.RerankDocument{{ID: "img0", MediaOrdinal: &ord0}},
		}, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatal("text.rerank pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.Rerank(ctx, target, req, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.Rerank(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.TextDecide:
		d, err := reg.ResolveDecide(nimillm.DialectTypeSafeSystemOne)
		if err != nil {
			t.Fatalf("ResolveDecide: %v", err)
		}
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				// Invalid probability > 1.0 fails strict decode with WireDecode.
				_, _ = w.Write([]byte(`{"answers":{"q1":{"type":"noul","noul":1.5}}}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"answers":{"q1":{"type":"noul","noul":0.82}},"usage":{"input_tokens":10,"output_tokens":2}}`))
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("typesafe", srv.URL)
		req := &nimillm.DecideRequest{
			Spec: &runtimev1.TextDecideScenarioSpec{
				State:     &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Json{Json: `{"topic":"deploy"}`}},
				Questions: []*runtimev1.TextDecisionQuestion{{Id: "q1", Instructions: &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Text{Text: "Is this urgent?"}}, Kind: &runtimev1.TextDecisionQuestion_Boolean{Boolean: &runtimev1.TextDecisionBoolean{}}}},
			},
		}
		resp, err := d.Decide(ctx, target, req)
		if err != nil || resp == nil || len(resp.RawBody) == 0 {
			t.Fatalf("text.decide Day-0 failed: resp=%+v err=%v", resp, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("text.decide wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		// Pre-send L1/L2 rejection: media input on typesafe.systemone rejected at DialectSurface; invalid question rejected pre-send.
		beforeHits := hits.Load()
		_, capErr := mediacustody.Capture(ctx, mediacustody.CaptureDeps{}, mediacustody.CaptureRequest{
			Dialect: d.ID(),
			Budget:  d.CustodyBudget(nil),
			Inputs:  []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://example.com/a.png"}},
		})
		assertDiagnosticLayer(t, d.ID(), capErr, aidiagnostic.DialectSurface)
		_, err = d.Decide(ctx, target, &nimillm.DecideRequest{
			Spec: &runtimev1.TextDecideScenarioSpec{
				State:     &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Json{Json: "{}"}},
				Questions: []*runtimev1.TextDecisionQuestion{{Id: "q1"}},
			},
		})
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.CustodyOrInput)
		if hits.Load() != beforeHits {
			t.Fatal("text.decide pre-send rejection leaked HTTP request")
		}
		// Malformed / out-of-range response -> WireDecode.
		mode.Store(1)
		_, err = d.Decide(ctx, target, req)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		// Upstream HTTP error MUST strictly discard upstream error body!
		mode.Store(2)
		_, err = d.Decide(ctx, target, req)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.ImageGenerate:
		syncDialect, err := reg.ResolveImage(nimillm.DialectOpenAIImages)
		if err != nil {
			t.Fatalf("ResolveImage: %v", err)
		}
		asyncDialect, err := reg.ResolveAsyncImage(nimillm.DialectFluxAsync)
		if err != nil {
			t.Fatalf("ResolveAsyncImage: %v", err)
		}
		validPNG := makeMatrixPNG(t)
		pngB64 := base64.StdEncoding.EncodeToString(validPNG)

		var mode atomic.Int32
		var hits atomic.Int32
		var seenSyncModel, seenAsyncPath atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			if strings.HasPrefix(r.URL.Path, "/v1/"+matrixDay0UnlistedModel) {
				seenAsyncPath.Store(r.URL.Path)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"id":"flux-job-day0-1"}`))
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenSyncModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				// Disguised non-PNG bytes must fail integrity check with WireDecode.
				badB64 := base64.StdEncoding.EncodeToString([]byte("not-a-valid-png"))
				_, _ = w.Write([]byte(`{"data":[{"b64_json":"` + badB64 + `"}]}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"data":[{"b64_json":"` + pngB64 + `"}]}`))
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		req := &nimillm.ImageRequest{Prompt: "aurora over mountains", N: 1, OutputFormat: "png"}
		res, err := syncDialect.GenerateImage(ctx, target, req, nil)
		if err != nil || res == nil || len(res.Artifacts) != 1 {
			t.Fatalf("image.generate sync Day-0 failed: res=%+v err=%v", res, err)
		}
		if got := fmt.Sprint(seenSyncModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("image.generate sync wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		// AsyncImageDialect (flux.async) Day-0 unlisted model submit + ValidateReceipt.
		fluxTarget := matrixCloudTarget("flux", srv.URL)
		receipt, err := asyncDialect.SubmitImage(ctx, fluxTarget, &nimillm.ImageRequest{Prompt: "neon bridge"}, nil)
		if err != nil || receipt == nil || receipt.TaskID != "flux-job-day0-1" {
			t.Fatalf("image.generate async Day-0 SubmitImage failed: receipt=%+v err=%v", receipt, err)
		}
		if gotPath := fmt.Sprint(seenAsyncPath.Load()); !strings.Contains(gotPath, matrixDay0UnlistedModel) {
			t.Fatalf("flux.async submit path = %q, want to include %q", gotPath, matrixDay0UnlistedModel)
		}
		if err := asyncDialect.ValidateReceipt(fluxTarget, receipt); err != nil {
			t.Fatalf("flux.async ValidateReceipt failed: %v", err)
		}

		// Pre-send DialectSurface rejection (negative_prompt unsupported on openai.images)
		// and CustodyOrInput rejection for disallowed https_url on L1 Capture.
		beforeHits := hits.Load()
		_, err = syncDialect.GenerateImage(ctx, target, &nimillm.ImageRequest{Prompt: "sky", NegativePrompt: "clouds"}, nil)
		assertDiagnosticLayer(t, syncDialect.ID(), err, aidiagnostic.DialectSurface)
		_, capErr := mediacustody.Capture(ctx, mediacustody.CaptureDeps{}, mediacustody.CaptureRequest{
			Dialect: syncDialect.ID(),
			Budget:  syncDialect.CustodyBudget(nil),
			Inputs:  []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://example.com/a.png"}},
		})
		assertDiagnosticLayer(t, syncDialect.ID(), capErr, aidiagnostic.CustodyOrInput)
		if hits.Load() != beforeHits {
			t.Fatal("image.generate pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = syncDialect.GenerateImage(ctx, target, req, nil)
		assertDiagnosticLayer(t, syncDialect.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = syncDialect.GenerateImage(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, syncDialect.ID(), err, http.StatusBadGateway)

	case aicapabilities.VideoGenerate:
		d, err := reg.ResolveVideo(nimillm.DialectOpenAIVideoCompat)
		if err != nil {
			t.Fatalf("ResolveVideo: %v", err)
		}
		validMP4 := makeMatrixMP4()
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			switch {
			case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/videos"):
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				seenModel.Store(fmt.Sprint(body["model"]))
				switch mode.Load() {
				case 1:
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"no_id":true}`))
				case 2:
					writeOversizedUpstreamError(w)
				default:
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"id":"vid-day0-1"}`))
				}
			case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/videos/vid-day0-1"):
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"id":"vid-day0-1","status":"completed"}`))
			case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/videos/vid-day0-1/content"):
				w.Header().Set("Content-Type", "video/mp4")
				_, _ = w.Write(validMP4)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		req := &nimillm.VideoRequest{Prompt: "ocean waves at sunset"}
		receipt, err := d.SubmitVideo(ctx, target, req, nil)
		if err != nil || receipt == nil || receipt.TaskID != "vid-day0-1" {
			t.Fatalf("video.generate Day-0 SubmitVideo failed: receipt=%+v err=%v", receipt, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("video.generate wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		state, obs, err := d.ObserveTask(ctx, target, receipt)
		if err != nil || state != nimillm.AsyncTaskStateSucceeded || obs == nil {
			t.Fatalf("video.generate ObserveTask failed: state=%q obs=%+v err=%v", state, obs, err)
		}
		bodies, err := d.OpenArtifacts(ctx, target, receipt, obs)
		if err != nil || len(bodies) != 1 {
			t.Fatalf("video.generate OpenArtifacts failed: len=%d err=%v", len(bodies), err)
		}
		for _, body := range bodies {
			_ = body.Close()
		}

		beforeHits := hits.Load()
		_, err = d.SubmitVideo(ctx, target, req, matrixSingleMedia(mediacustody.RoleMask, mediacustody.MediaKindImage, "image/png", makeMatrixPNG(t)))
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatal("video.generate pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.SubmitVideo(ctx, target, req, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.SubmitVideo(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.AudioSynthesize:
		d, err := reg.ResolveSpeech(nimillm.DialectOpenAIAudioSpeech)
		if err != nil {
			t.Fatalf("ResolveSpeech: %v", err)
		}
		validWAV := makeMatrixWAV(24000)
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write([]byte("corrupt-not-a-wav"))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write(validWAV)
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		req := &nimillm.SpeechRequest{Text: "hello day0 speech", VoiceRef: "alloy", AudioFormat: "wav"}
		art, err := d.Synthesize(ctx, target, req, nil)
		if err != nil || art == nil || len(art.Bytes) == 0 {
			t.Fatalf("audio.synthesize Day-0 failed: art=%+v err=%v", art, err)
		}
		_ = art.Close()
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("audio.synthesize wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		beforeHits := hits.Load()
		pitch := float32(1.2)
		_, err = d.Synthesize(ctx, target, &nimillm.SpeechRequest{Text: "hi", Pitch: &pitch}, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatal("audio.synthesize pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.Synthesize(ctx, target, req, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.Synthesize(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.AudioTranscribe:
		d, err := reg.ResolveTranscribe(nimillm.DialectOpenAIAudioTranscriptions)
		if err != nil {
			t.Fatalf("ResolveTranscribe: %v", err)
		}
		validWAV := makeMatrixWAV(16000)
		media := matrixSingleMedia(mediacustody.RoleSource, mediacustody.MediaKindAudio, "audio/wav", validWAV)
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			_ = r.ParseMultipartForm(4 << 20)
			seenModel.Store(r.FormValue("model"))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"not_text":123}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"text":"hello day0 transcript"}`))
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		req := &nimillm.TranscribeRequest{Language: "en", ResponseFormat: "json"}
		resp, err := d.Transcribe(ctx, target, req, media)
		if err != nil || resp == nil || resp.Text != "hello day0 transcript" {
			t.Fatalf("audio.transcribe Day-0 failed: resp=%+v err=%v", resp, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("audio.transcribe wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		beforeHits := hits.Load()
		_, err = d.Transcribe(ctx, target, &nimillm.TranscribeRequest{ResponseFormat: "xml"}, media)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		_, capErr := mediacustody.Capture(ctx, mediacustody.CaptureDeps{}, mediacustody.CaptureRequest{
			Dialect: d.ID(),
			Budget:  d.CustodyBudget(nil),
			Inputs:  []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, MediaKind: mediacustody.MediaKindAudio, RemoteURL: "https://example.com/a.wav"}},
		})
		assertDiagnosticLayer(t, d.ID(), capErr, aidiagnostic.CustodyOrInput)
		if hits.Load() != beforeHits {
			t.Fatal("audio.transcribe pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.Transcribe(ctx, target, req, media)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.Transcribe(ctx, target, req, media)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.VoiceCreate:
		d, err := reg.ResolveVoice(nimillm.DialectDashScopeVoice)
		if err != nil {
			t.Fatalf("ResolveVoice: %v", err)
		}
		validWAV := makeMatrixWAV(24000)
		media := matrixSingleMedia(mediacustody.RoleReference, mediacustody.MediaKindAudio, "audio/wav", validWAV)
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"output":{}}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"request_id":"req-voice-1","output":{"voice":"voice-day0-handle"}}`))
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("dashscope", srv.URL)
		req := &nimillm.VoiceCreateRequest{
			WorkflowKind:           nimillm.VoiceWorkflowReferenceAudio,
			DisplayName:            "Day0Voice",
			TargetSynthesisModelID: "day0-tts-synth-v99",
		}
		res, err := d.CreateVoice(ctx, target, req, media)
		if err != nil || res == nil || res.ProviderVoiceRef != "voice-day0-handle" {
			t.Fatalf("voice.create Day-0 failed: res=%+v err=%v", res, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("voice.create wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		beforeHits := hits.Load()
		_, err = d.CreateVoice(ctx, target, &nimillm.VoiceCreateRequest{
			WorkflowKind:           nimillm.VoiceWorkflowKind("unsupported_workflow"),
			TargetSynthesisModelID: "day0-tts-synth-v99",
		}, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		_, capErr := mediacustody.Capture(ctx, mediacustody.CaptureDeps{}, mediacustody.CaptureRequest{
			Dialect: d.ID(),
			Budget:  d.CustodyBudget(nil),
			Inputs:  []mediacustody.CaptureInput{{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindAudio, RemoteURL: "https://example.com/ref.wav"}},
		})
		assertDiagnosticLayer(t, d.ID(), capErr, aidiagnostic.CustodyOrInput)
		if hits.Load() != beforeHits {
			t.Fatal("voice.create pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.CreateVoice(ctx, target, req, media)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.CreateVoice(ctx, target, req, media)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.MusicGenerate:
		syncDialect, err := reg.ResolveMusic(nimillm.DialectOpenAIMusicCompat)
		if err != nil {
			t.Fatalf("ResolveMusic: %v", err)
		}
		asyncDialect, err := reg.ResolveAsyncMusic(nimillm.DialectStabilityAudioAsync)
		if err != nil {
			t.Fatalf("ResolveAsyncMusic: %v", err)
		}
		validWAV := makeMatrixWAV(44100)
		var mode atomic.Int32
		var hits atomic.Int32
		stabDay0TaskID := strings.Repeat("a", 64)
		var seenSyncModel, seenAsyncModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			if strings.Contains(r.URL.Path, "/v2beta/") {
				_ = r.ParseMultipartForm(4 << 20)
				seenAsyncModel.Store(r.FormValue("model"))
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"id":"` + stabDay0TaskID + `"}`))
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenSyncModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write([]byte("corrupt-music-bytes"))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write(validWAV)
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai_compatible", srv.URL)
		req := &nimillm.MusicRequest{Prompt: "ambient synth pads", OutputFormat: "wav"}
		res, err := syncDialect.GenerateMusic(ctx, target, req, nil)
		if err != nil || res == nil || len(res.Artifacts) != 1 {
			t.Fatalf("music.generate sync Day-0 failed: res=%+v err=%v", res, err)
		}
		if got := fmt.Sprint(seenSyncModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("music.generate sync wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		// AsyncMusicDialect (stability.audio_async) Day-0 unlisted model submit + ValidateReceipt.
		stabTarget := matrixCloudTarget("stability", srv.URL)
		receipt, err := asyncDialect.SubmitMusic(ctx, stabTarget, &nimillm.MusicRequest{Prompt: "lo-fi beat", OutputFormat: "wav"}, nil)
		if err != nil || receipt == nil || receipt.TaskID != stabDay0TaskID {
			t.Fatalf("music.generate async Day-0 SubmitMusic failed: receipt=%+v err=%v", receipt, err)
		}
		if got := fmt.Sprint(seenAsyncModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("stability.audio_async wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		if err := asyncDialect.ValidateReceipt(stabTarget, receipt); err != nil {
			t.Fatalf("stability.audio_async ValidateReceipt failed: %v", err)
		}

		beforeHits := hits.Load()
		_, err = syncDialect.GenerateMusic(ctx, target, &nimillm.MusicRequest{Prompt: "track", Instrumental: true, Lyrics: "forbidden lyrics"}, nil)
		assertDiagnosticLayer(t, syncDialect.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatal("music.generate pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = syncDialect.GenerateMusic(ctx, target, req, nil)
		assertDiagnosticLayer(t, syncDialect.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = syncDialect.GenerateMusic(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, syncDialect.ID(), err, http.StatusBadGateway)

	case aicapabilities.SoundEffectGenerate:
		d, err := reg.ResolveSoundEffect(nimillm.DialectElevenLabsSoundEffects)
		if err != nil {
			t.Fatalf("ResolveSoundEffect: %v", err)
		}
		validWAV := makeMatrixWAV(44100)
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model_id"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write([]byte("not-a-valid-sfx-wav"))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write(validWAV)
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("elevenlabs", srv.URL)
		req := &nimillm.SoundEffectRequest{Prompt: "thunderclap", OutputFormat: "wav"}
		res, err := d.GenerateSoundEffect(ctx, target, req)
		if err != nil || res == nil || len(res.Artifacts) != 1 {
			t.Fatalf("audio.sound_effect.generate Day-0 failed: res=%+v err=%v", res, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("audio.sound_effect.generate wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		beforeHits := hits.Load()
		_, err = d.GenerateSoundEffect(ctx, target, &nimillm.SoundEffectRequest{Prompt: "boom", OutputFormat: "unsupported_codec"})
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		if hits.Load() != beforeHits {
			t.Fatal("audio.sound_effect.generate pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.GenerateSoundEffect(ctx, target, req)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.GenerateSoundEffect(ctx, target, req)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.WorldGenerate:
		d, err := reg.ResolveWorld(nimillm.DialectWorldLabsWorlds)
		if err != nil {
			t.Fatalf("ResolveWorld: %v", err)
		}
		var mode atomic.Int32
		var hits atomic.Int32
		var seenModel atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModel.Store(fmt.Sprint(body["model"]))
			switch mode.Load() {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"missing_operation_id":true}`))
			case 2:
				writeOversizedUpstreamError(w)
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"operation_id":"world-op-day0-1"}`))
			}
		}))
		defer srv.Close()

		target := matrixCloudTarget("worldlabs", srv.URL)
		req := &nimillm.WorldRequest{Prompt: "sunlit coastal courtyard", DisplayName: "Day0 World"}
		receipt, err := d.SubmitWorld(ctx, target, req, nil)
		if err != nil || receipt == nil || receipt.TaskID != "world-op-day0-1" {
			t.Fatalf("world.generate Day-0 SubmitWorld failed: receipt=%+v err=%v", receipt, err)
		}
		if got := fmt.Sprint(seenModel.Load()); got != matrixDay0UnlistedModel {
			t.Fatalf("world.generate wire model = %q, want %q", got, matrixDay0UnlistedModel)
		}
		if err := d.ValidateReceipt(target, receipt); err != nil {
			t.Fatalf("world.generate ValidateReceipt failed: %v", err)
		}
		beforeHits := hits.Load()
		_, err = d.SubmitWorld(ctx, target, req, matrixSingleMedia(mediacustody.RoleMask, mediacustody.MediaKindImage, "image/png", makeMatrixPNG(t)))
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)
		_, capErr := mediacustody.Capture(ctx, mediacustody.CaptureDeps{}, mediacustody.CaptureRequest{
			Dialect: d.ID(),
			Budget:  d.CustodyBudget(nil),
			Inputs:  []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://example.com/world.png"}},
		})
		assertDiagnosticLayer(t, d.ID(), capErr, aidiagnostic.CustodyOrInput)
		if hits.Load() != beforeHits {
			t.Fatal("world.generate pre-send rejection leaked HTTP request")
		}
		mode.Store(1)
		_, err = d.SubmitWorld(ctx, target, req, nil)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)
		mode.Store(2)
		_, err = d.SubmitWorld(ctx, target, req, nil)
		assertNormalizedUpstreamError(t, d.ID(), err, http.StatusBadGateway)

	case aicapabilities.RealtimeInteract:
		d, err := reg.ResolveRealtime(nimillm.DialectOpenAIRealtimeWS)
		if err != nil {
			t.Fatalf("ResolveRealtime: %v", err)
		}
		// Local httptest server provides a loopback endpoint URL and exercises HTTP handshake error normalization.
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			writeOversizedUpstreamError(w)
		}))
		defer srv.Close()

		target := matrixCloudTarget("openai", srv.URL)
		rtReq := &nimillm.RealtimeSessionRequest{
			SessionID:          "rt-day0-1",
			SystemInstructions: "be concise",
			VoiceRef:           "alloy",
			InteractionMode:    runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_OWNER_CONTROLLED,
		}
		plan, err := d.BuildConnectPlan(ctx, target, rtReq)
		if err != nil || plan == nil {
			t.Fatalf("realtime.interact BuildConnectPlan failed: plan=%+v err=%v", plan, err)
		}
		if !strings.HasPrefix(plan.EndpointURL, "ws://") || !strings.Contains(plan.EndpointURL, "model="+matrixDay0UnlistedModel) {
			t.Fatalf("realtime.interact EndpointURL = %q, want ws:// with model=%s", plan.EndpointURL, matrixDay0UnlistedModel)
		}
		if strings.Contains(plan.EndpointURL, target.APIKey) {
			t.Fatalf("realtime.interact BuildConnectPlan leaked APIKey into URL: %q", plan.EndpointURL)
		}
		codec, err := d.NewSessionCodec(target, rtReq)
		if err != nil || codec == nil {
			t.Fatalf("realtime.interact NewSessionCodec failed: %v", err)
		}
		defer codec.Close()

		openFrames, err := codec.OpenFrames(rtReq.SessionID)
		if err != nil || len(openFrames) == 0 {
			t.Fatalf("realtime.interact OpenFrames failed: len=%d err=%v", len(openFrames), err)
		}
		textEff, err := codec.EncodeTextInput(rtReq.SessionID, "hello realtime day0")
		if err != nil || len(textEff.OutboundFrames) == 0 {
			t.Fatalf("realtime.interact EncodeTextInput failed: eff=%+v err=%v", textEff, err)
		}
		events, err := codec.DecodeFrame([]byte(`{"type":"response.output_text.delta","response_id":"resp-1","delta":"ok"}`))
		if err != nil || len(events) != 1 || events[0].Kind != nimillm.RealtimeEventTextDelta || events[0].TextDelta != "ok" {
			t.Fatalf("realtime.interact DecodeFrame valid event failed: events=%+v err=%v", events, err)
		}

		// Pre-send DialectSurface rejection for unsupported continuous interaction mode.
		badRTReq := *rtReq
		badRTReq.InteractionMode = runtimev1.AiRealtimeInteractionMode_AI_REALTIME_INTERACTION_MODE_CONTINUOUS
		_, err = d.BuildConnectPlan(ctx, target, &badRTReq)
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.DialectSurface)

		// Malformed upstream WebSocket frame -> WireDecode.
		_, err = codec.DecodeFrame([]byte(`{malformed-json`))
		assertDiagnosticLayer(t, d.ID(), err, aidiagnostic.WireDecode)

		// Upstream HTTP handshake error against httptest.NewServer -> sanitized UpstreamOrEngine <= 256B.
		httpResp, httpErr := srv.Client().Get(srv.URL)
		if httpErr != nil {
			t.Fatalf("realtime mock HTTP error fetch failed: %v", httpErr)
		}
		errBody, _ := io.ReadAll(httpResp.Body)
		_ = httpResp.Body.Close()
		assertNormalizedUpstreamError(t, d.ID(), d.NormalizeError(httpResp.StatusCode, errBody, httpResp.Header), http.StatusBadGateway)

	default:
		t.Fatalf("missing live Cloud verifier for %q", capID)
	}
}

func assertDiagnosticLayer(t *testing.T, dialectID string, err error, wantLayer aidiagnostic.RejectionLayer) {
	t.Helper()
	if err == nil {
		t.Fatalf("dialect %q: expected error with layer %q, got nil", dialectID, wantLayer)
	}
	diag, ok := aidiagnostic.Extract(err)
	if !ok {
		t.Fatalf("dialect %q: error %v does not carry ExecutionDiagnostic", dialectID, err)
	}
	if diag.Layer != wantLayer {
		t.Fatalf("dialect %q: diagnostic layer = %q, want %q (err=%v)", dialectID, diag.Layer, wantLayer, err)
	}
}

func assertNormalizedUpstreamError(t *testing.T, dialectID string, err error, wantStatus int) {
	t.Helper()
	if err == nil {
		t.Fatalf("dialect %q: expected upstream HTTP error, got nil", dialectID)
	}
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok {
		t.Fatalf("dialect %q: upstream error %T (%v) is not *aidiagnostic.Error", dialectID, err, err)
	}
	if diagErr.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine {
		t.Fatalf("dialect %q: upstream error layer = %q, want UpstreamOrEngine", dialectID, diagErr.Diagnostic.Layer)
	}
	if diagErr.Diagnostic.UpstreamStatus == nil || int(*diagErr.Diagnostic.UpstreamStatus) != wantStatus {
		t.Fatalf("dialect %q: upstream_status = %v, want %d", dialectID, diagErr.Diagnostic.UpstreamStatus, wantStatus)
	}
	if len(diagErr.Diagnostic.UpstreamMessage) > aidiagnostic.MaxUpstreamMessageBytes {
		t.Fatalf("dialect %q: upstream_message length = %d, exceeds %dB cap", dialectID, len(diagErr.Diagnostic.UpstreamMessage), aidiagnostic.MaxUpstreamMessageBytes)
	}
	if dialectID == nimillm.DialectTypeSafeSystemOne {
		wantSummary := aidiagnostic.SafeStatusSummary(wantStatus)
		if diagErr.Diagnostic.UpstreamMessage != wantSummary {
			t.Fatalf("typesafe.systemone MUST discard upstream error body and emit only status summary %q, got %q", wantSummary, diagErr.Diagnostic.UpstreamMessage)
		}
		if diagErr.Diagnostic.UpstreamCode != "" {
			t.Fatalf("typesafe.systemone MUST NOT parse upstream_code from discarded body, got %q", diagErr.Diagnostic.UpstreamCode)
		}
		if strings.Contains(diagErr.Error(), matrixSecretSentinel) || strings.Contains(diagErr.Diagnostic.UpstreamMessage, matrixSecretSentinel) {
			t.Fatalf("typesafe.systemone leaked upstream error secret: %+v", diagErr)
		}
	}
}

// ===========================================================================
// Local Route Verification (24 Supported + 3 Fail-Closed Unsupported)
// ===========================================================================

func verifyLocalSupportedCapability(
	t *testing.T,
	reg *capabilitydriver.Registry,
	capID string,
	recipes []capabilitydriver.RecipeDescriptor,
) {
	t.Helper()
	if len(recipes) == 0 {
		t.Fatalf("Local-supported capability %q has zero registered recipes/drivers in NewProductionRegistry()", capID)
	}

	for _, desc := range recipes {
		resolvedDesc, driver, ok := reg.ResolveRecipe(desc.RecipeID)
		if !ok || driver == nil {
			t.Fatalf("ResolveRecipe(%q) for %s failed", desc.RecipeID, capID)
		}
		if resolvedDesc.CapabilityContract != capID {
			t.Fatalf("recipe %q capability = %q, want %q", desc.RecipeID, resolvedDesc.CapabilityContract, capID)
		}

		projector, isProjector := driver.(capabilitydriver.CapabilityProfileProjector)
		if !isProjector {
			t.Fatalf("Local driver for %s (recipe=%q, identity=%+v) does not implement CapabilityProfileProjector", capID, desc.RecipeID, desc.Identity)
		}

		portableCfg, err := structpb.NewStruct(desc.DefaultOptions)
		if err != nil {
			t.Fatalf("structpb.NewStruct(%q default options): %v", desc.RecipeID, err)
		}
		profile, state, reason := projector.ProjectCapabilityProfile(capabilitydriver.ProfileContext{
			CapabilityContract: capID,
			RecipeID:           desc.RecipeID,
			PortableConfig:     portableCfg,
			ConfiguredFeatures: desc.SupportedFeatures,
		})
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			t.Fatalf("ProjectCapabilityProfile(%s, %q) failed: reason=%s", capID, desc.RecipeID, reason.String())
		}
		if profile == nil {
			t.Fatalf("ProjectCapabilityProfile(%s, %q) returned nil profile", capID, desc.RecipeID)
		}
		if err := profile.Validate(); err != nil {
			t.Fatalf("ProjectCapabilityProfile(%s, %q) invalid profile: %v", capID, desc.RecipeID, err)
		}
		if err := capabilitydriver.ValidateWireDialect(profile.WireDialect); err != nil {
			t.Fatalf("ProjectCapabilityProfile(%s, %q) invalid wire_dialect %q: %v", capID, desc.RecipeID, profile.WireDialect, err)
		}
		if err := capabilitydriver.ValidateVerificationState(state); err != nil {
			t.Fatalf("ProjectCapabilityProfile(%s, %q) invalid verification state: %v", capID, desc.RecipeID, err)
		}
	}
}

func verifyLocalUnsupportedCapability(
	t *testing.T,
	reg *capabilitydriver.Registry,
	capID string,
	recipes []capabilitydriver.RecipeDescriptor,
) {
	t.Helper()
	if len(recipes) != 0 {
		t.Fatalf("Cloud-only capability %q unexpectedly has %d Local recipes registered", capID, len(recipes))
	}
	drv, reason := reg.Resolve(capID, capabilitydriver.Identity{
		ImplementationID: "local." + capID + ".unregistered",
		DriverID:         "nimi.runtime.driver.unregistered",
		DriverDialect:    "unregistered/v1",
	})
	if drv != nil || reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_IMPLEMENTATION_UNSUPPORTED {
		t.Fatalf("Local Resolve(%q) = (%v, %s), want (nil, IMPLEMENTATION_UNSUPPORTED)", capID, drv, reason.String())
	}
}

// ===========================================================================
// External Route Verification (4 Supported + 23 Fail-Closed Unsupported)
// ===========================================================================

func verifyExternalSupportedCapability(t *testing.T, capID, externalKind string) {
	t.Helper()
	ctx := context.Background()

	switch externalKind {
	case "ollama":
		// Verify ComfyUI rejects Ollama-only capabilities fail-closed.
		if _, err := externalexec.ValidateComfyWorkflowTemplate(capID, nil, minimalValidComfyTemplate()); err == nil {
			t.Fatalf("ComfyUI unexpectedly accepted Ollama capability %q", capID)
		}
		if _, _, err := externalexec.DeriveComfyCapabilityProfile(externalexec.AdapterComfyUIServer, capID, nil, nil, nil); err == nil {
			t.Fatalf("DeriveComfyCapabilityProfile unexpectedly accepted Ollama capability %q", capID)
		}

		// Live mock Ollama server serving /api/tags and /api/show.
		const (
			chatDigest  = "sha256:day0ollamachatdigest001"
			embedDigest = "sha256:day0ollamaembeddigest001"
		)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/tags":
				_, _ = w.Write([]byte(`{"models":[` +
					`{"name":"day0-ollama-chat:8b","model":"day0-ollama-chat:8b","digest":"` + chatDigest + `","size":1024},` +
					`{"name":"day0-ollama-embed:latest","model":"day0-ollama-embed:latest","digest":"` + embedDigest + `","size":512}` +
					`]}`))
			case "/api/show":
				var req struct {
					Model string `json:"model"`
				}
				_ = json.NewDecoder(r.Body).Decode(&req)
				switch req.Model {
				case "day0-ollama-chat:8b":
					_, _ = w.Write([]byte(`{
						"capabilities":["completion","tools","thinking","vision"],
						"model_info":{"general.architecture":"qwen3","qwen3.context_length":65536}
					}`))
				case "day0-ollama-embed:latest":
					_, _ = w.Write([]byte(`{
						"capabilities":["embedding"],
						"model_info":{"general.architecture":"nomic-bert","nomic-bert.embedding_length":768}
					}`))
				default:
					http.NotFound(w, r)
				}
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		store := externalexecservice.NewStore(t.TempDir(), &matrixMemorySecretStore{})
		createdExec, err := store.CreateExecutor(externalexecservice.ExecutorRecord{
			ExecutorID:     "ext-ollama-matrix-1",
			OwnerAccountID: "acct-ollama-matrix-1",
			DisplayName:    "Matrix Ollama",
			AdapterKind:    externalexec.AdapterOllama,
			Locality:       externalexec.LocalitySameHost,
			BaseURL:        srv.URL,
			AuthKind:       externalexec.AuthNone,
		}, "", 0)
		if err != nil {
			t.Fatalf("CreateExecutor failed: %v", err)
		}
		adapter := ollama.NewAdapter()
		ep := externalexec.ResolvedEndpoint{
			ExecutorID:  createdExec.ExecutorID,
			AdapterKind: createdExec.AdapterKind,
			Locality:    createdExec.Locality,
			BaseURL:     createdExec.BaseURL,
			AuthKind:    createdExec.AuthKind,
			Generation:  createdExec.Generation,
		}

		targets, err := adapter.DiscoverTargets(ctx, ep, "")
		if err != nil {
			t.Fatalf("Ollama DiscoverTargets failed: %v", err)
		}
		// Single-writer invariant: adapter-side DiscoverTargets must NEVER write directly to SnapshotStore.
		if _, found, err := store.GetOllamaSnapshot(ep.ExecutorID, "day0-ollama-embed:latest"); err != nil || found {
			t.Fatalf("Ollama adapter wrote snapshot directly during DiscoverTargets: found=%v err=%v", found, err)
		}

		var matched *externalexec.DiscoveredTarget
		for i := range targets {
			if targets[i].CapabilityContract == capID {
				matched = &targets[i]
				break
			}
		}
		if matched == nil {
			t.Fatalf("Ollama DiscoverTargets did not emit target for %q: %+v", capID, targets)
		}
		if matched.VerificationState != capabilitydriver.VerificationStateUnverified {
			t.Fatalf("Ollama target VerificationState = %q, want unverified", matched.VerificationState)
		}
		if matched.CapabilityProfile == nil {
			t.Fatalf("Ollama target for %q missing CapabilityProfile", capID)
		}
		if err := matched.CapabilityProfile.Validate(); err != nil {
			t.Fatalf("Ollama CapabilityProfile invalid for %q: %v", capID, err)
		}

		if capID == aicapabilities.TextGenerate {
			if matched.CapabilityProfile.WireDialect != externalexec.OllamaChatWireDialect {
				t.Fatalf("Ollama text wire_dialect = %q, want %q", matched.CapabilityProfile.WireDialect, externalexec.OllamaChatWireDialect)
			}
			if matched.CapabilityProfile.ContextWindowTokens == nil || *matched.CapabilityProfile.ContextWindowTokens != 65536 {
				t.Fatalf("Ollama text ContextWindowTokens = %v, want 65536", matched.CapabilityProfile.ContextWindowTokens)
			}
			if matched.CapabilityProfile.Text == nil || matched.CapabilityProfile.Text.ToolUse == nil || matched.CapabilityProfile.Text.Reasoning == nil || matched.CapabilityProfile.Text.StructuredOutput == nil {
				t.Fatalf("Ollama /api/show capability profile missing expected text capabilities: %+v", matched.CapabilityProfile.Text)
			}
			// Unknown context_length must stay nil (never fabricated).
			unknownProf, _, err := externalexec.DeriveOllamaCapabilityProfile(aicapabilities.TextGenerate, &externalexec.OllamaTargetMetadata{ModelName: "unknown-ctx:latest"})
			if err != nil || unknownProf.ContextWindowTokens != nil {
				t.Fatalf("Ollama unknown context window should stay nil: prof=%+v err=%v", unknownProf, err)
			}
		} else {
			if matched.CapabilityProfile.WireDialect != externalexec.OllamaEmbedWireDialect {
				t.Fatalf("Ollama embed wire_dialect = %q, want %q", matched.CapabilityProfile.WireDialect, externalexec.OllamaEmbedWireDialect)
			}
			if matched.CapabilityProfile.Embed == nil || matched.CapabilityProfile.Embed.OutputDimension == nil || *matched.CapabilityProfile.Embed.OutputDimension != 768 {
				t.Fatalf("Ollama embed OutputDimension = %+v, want 768", matched.CapabilityProfile.Embed)
			}
			// Verify persisted (digest, embedding_length) snapshot read zero-network.
			snap := externalexec.OllamaModelSnapshot{
				SchemaVersion:       externalexec.OllamaModelSnapshotVersion,
				ExecutorID:          ep.ExecutorID,
				ExecutorGeneration:  ep.Generation,
				ModelName:           matched.TargetID,
				Digest:              embedDigest,
				EmbeddingLength:     768,
				CapabilityContracts: []string{aicapabilities.TextEmbed},
				ObservedAt:          time.Now().UTC(),
			}
			if err := store.SaveAccountOllamaSnapshots(createdExec.OwnerAccountID, ep.ExecutorID, ep.Generation, []externalexec.OllamaModelSnapshot{snap}); err != nil {
				t.Fatalf("SaveAccountOllamaSnapshots failed: %v", err)
			}
			loaded, ok, err := store.GetOllamaSnapshot(ep.ExecutorID, matched.TargetID)
			if err != nil || !ok || loaded.Digest != embedDigest || loaded.EmbeddingLength != 768 {
				t.Fatalf("GetOllamaSnapshot = (%+v, ok=%v, err=%v), want digest=%s dim=768", loaded, ok, err, embedDigest)
			}
			snapProf, snapState, err := externalexec.DeriveOllamaCapabilityProfileFromSnapshot(aicapabilities.TextEmbed, &loaded)
			if err != nil || snapState != capabilitydriver.VerificationStateUnverified || snapProf.Embed == nil || snapProf.Embed.OutputDimension == nil || *snapProf.Embed.OutputDimension != 768 {
				t.Fatalf("DeriveOllamaCapabilityProfileFromSnapshot failed: prof=%+v state=%q err=%v", snapProf, snapState, err)
			}
		}

	case "comfyui":
		// Verify Ollama rejects ComfyUI-only capabilities fail-closed.
		if _, _, err := externalexec.DeriveOllamaCapabilityProfile(capID, nil); err == nil {
			t.Fatalf("DeriveOllamaCapabilityProfile unexpectedly accepted ComfyUI capability %q", capID)
		}

		if capID == aicapabilities.ImageGenerate {
			tpl := externalexec.ComfyWorkflowTemplate{
				APIPromptJSON: `{
					"6":  {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
					"10": {"class_type": "LoadImage", "inputs": {"image": "ref0.png"}},
					"11": {"class_type": "LoadImage", "inputs": {"image": "ref1.png"}},
					"12": {"class_type": "LoadImageMask", "inputs": {"image": "mask.png"}},
					"9":  {"class_type": "SaveImage", "inputs": {"images": ["6", 0]}}
				}`,
				InputBindings: []externalexec.ComfyInputBinding{
					{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
					{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
					{LogicalField: "reference.image.1", NodeID: "11", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: false},
					{LogicalField: "mask.image", NodeID: "12", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: false},
				},
				OutputBindings: []externalexec.ComfyOutputBinding{
					{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
				},
			}
			validated, err := externalexec.ValidateComfyWorkflowTemplateForAdapter(
				externalexec.AdapterComfyUIServer,
				aicapabilities.ImageGenerate,
				[]string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
				tpl,
			)
			if err != nil {
				t.Fatalf("ValidateComfyWorkflowTemplateForAdapter(image): %v", err)
			}
			// Verify mask-first caller ordering binds each CustodyBodyID by (Role, MediaKind, Ordinal), never positional index.
			mapped, err := externalexec.MapCapturedInputsToComfyArtifacts(externalexec.AdapterComfyUIServer, validated.Template.InputBindings, []mediacustody.CapturedInput{
				{Role: mediacustody.RoleMask, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-mask-0", MIMEType: "image/png"},
				{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-ref-0", MIMEType: "image/png"},
				{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, Ordinal: 1, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-ref-1", MIMEType: "image/png"},
			})
			if err != nil || len(mapped) != 3 ||
				mapped[0].LogicalField != "reference.image.0" || mapped[0].CustodyBodyID != "body-ref-0" ||
				mapped[1].LogicalField != "reference.image.1" || mapped[1].CustodyBodyID != "body-ref-1" ||
				mapped[2].LogicalField != "mask.image" || mapped[2].CustodyBodyID != "body-mask-0" {
				t.Fatalf("ComfyUI image canonical slot mapping failed: mapped=%+v err=%v", mapped, err)
			}
			// ComfyUI must reject https_url carriers fail-closed at DialectSurface.
			_, err = externalexec.MapCapturedInputsToComfyArtifacts(externalexec.AdapterComfyUIServer, validated.Template.InputBindings, []mediacustody.CapturedInput{
				{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindHTTPSURL, RemoteURL: "https://example.com/a.png"},
			})
			assertDiagnosticLayer(t, "comfyui.workflow", err, aidiagnostic.DialectSurface)

			profile, verifyState, err := externalexec.DeriveComfyCapabilityProfile(externalexec.AdapterComfyUIServer, aicapabilities.ImageGenerate, validated.Template.InputBindings, validated.Template.OutputBindings, []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask})
			if err != nil || verifyState != capabilitydriver.VerificationStateUnverified || profile == nil || profile.WireDialect != "comfyui.workflow" || profile.Image == nil {
				t.Fatalf("DeriveComfyCapabilityProfile(image) failed: prof=%+v state=%q err=%v", profile, verifyState, err)
			}
		} else {
			tpl := externalexec.ComfyWorkflowTemplate{
				APIPromptJSON: `{
					"1": {"class_type": "LoadImage", "inputs": {"image": "first.png"}},
					"2": {"class_type": "LoadImage", "inputs": {"image": "last.png"}},
					"3": {"class_type": "LoadVideo", "inputs": {"video": "clip.mp4"}},
					"4": {"class_type": "LoadAudio", "inputs": {"audio": "track.wav"}},
					"9": {"class_type": "SaveVideo", "inputs": {"videos": ["3", 0]}}
				}`,
				InputBindings: []externalexec.ComfyInputBinding{
					{LogicalField: "first_frame.image", NodeID: "1", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
					{LogicalField: "last_frame.image", NodeID: "2", InputKey: "image", ValueType: externalexec.ComfyValueImageRef},
					{LogicalField: "reference.video.0", NodeID: "3", InputKey: "video", ValueType: externalexec.ComfyValueVideoRef, Required: true},
					{LogicalField: "reference.audio.0", NodeID: "4", InputKey: "audio", ValueType: externalexec.ComfyValueAudioRef},
				},
				OutputBindings: []externalexec.ComfyOutputBinding{
					{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
				},
			}
			// comfyui_server must honestly reject video/audio upload slots; comfy_api_v2 admits image+video+audio.
			if _, err := externalexec.ValidateComfyWorkflowTemplateForAdapter(externalexec.AdapterComfyUIServer, aicapabilities.VideoGenerate, []string{aicapabilities.FeatureInputImage}, tpl); err == nil {
				t.Fatal("comfyui_server unexpectedly admitted video/audio upload slots")
			}
			validated, err := externalexec.ValidateComfyWorkflowTemplateForAdapter(externalexec.AdapterComfyAPIV2, aicapabilities.VideoGenerate, []string{aicapabilities.FeatureInputImage}, tpl)
			if err != nil {
				t.Fatalf("ValidateComfyWorkflowTemplateForAdapter(v2 video): %v", err)
			}
			mapped, err := externalexec.MapCapturedInputsToComfyArtifacts(externalexec.AdapterComfyAPIV2, validated.Template.InputBindings, []mediacustody.CapturedInput{
				{Role: mediacustody.RoleFirstFrame, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-ff-0", MIMEType: "image/png"},
				{Role: mediacustody.RoleLastFrame, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-lf-0", MIMEType: "image/png"},
				{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindVideo, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-vid-0", MIMEType: "video/mp4"},
				{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindAudio, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-aud-0", MIMEType: "audio/wav"},
			})
			if err != nil || len(mapped) != 4 {
				t.Fatalf("ComfyUI v2 video canonical slot mapping failed: mapped=%+v err=%v", mapped, err)
			}
			profile, verifyState, err := externalexec.DeriveComfyCapabilityProfile(externalexec.AdapterComfyAPIV2, aicapabilities.VideoGenerate, validated.Template.InputBindings, validated.Template.OutputBindings, []string{aicapabilities.FeatureInputImage})
			if err != nil || verifyState != capabilitydriver.VerificationStateUnverified || profile == nil || profile.WireDialect != "comfyui.workflow" || profile.Video == nil {
				t.Fatalf("DeriveComfyCapabilityProfile(video) failed: prof=%+v state=%q err=%v", profile, verifyState, err)
			}
		}

	default:
		t.Fatalf("unknown ExternalKind %q for %q", externalKind, capID)
	}
}

func verifyExternalUnsupportedCapability(t *testing.T, capID string) {
	t.Helper()
	if _, _, err := externalexec.DeriveOllamaCapabilityProfile(capID, nil); err == nil {
		t.Fatalf("Ollama unexpectedly admitted unsupported External capability %q", capID)
	}
	if _, err := externalexec.ValidateComfyWorkflowTemplate(capID, nil, minimalValidComfyTemplate()); err == nil {
		t.Fatalf("ComfyUI ValidateComfyWorkflowTemplate unexpectedly admitted unsupported External capability %q", capID)
	}
	if _, _, err := externalexec.DeriveComfyCapabilityProfile(externalexec.AdapterComfyUIServer, capID, nil, nil, nil); err == nil {
		t.Fatalf("ComfyUI DeriveComfyCapabilityProfile unexpectedly admitted unsupported External capability %q", capID)
	}
}

// ===========================================================================
// Test Fixture Helpers
// ===========================================================================

func matrixCloudTarget(provider, endpoint string) nimillm.DialectTarget {
	return nimillm.DialectTarget{
		Provider:      provider,
		ModelID:       matrixDay0UnlistedModel,
		Endpoint:      endpoint,
		AuthKind:      nimillm.AuthKindBearer,
		APIKey:        "sk-matrix-day0-test-key",
		AllowLoopback: true,
		ConnectorID:   "conn-matrix-day0",
	}
}

func writeOversizedUpstreamError(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusBadGateway)
	_, _ = w.Write([]byte(`{"error":{"code":"upstream_502","message":"` + matrixSecretSentinel + " " + strings.Repeat("Z", 420) + `"}}`))
}

func minimalValidComfyTemplate() externalexec.ComfyWorkflowTemplate {
	return externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: `{"6":{"class_type":"CLIPTextEncode","inputs":{"text":""}},"9":{"class_type":"SaveImage","inputs":{"images":["6",0]}}}`,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
}

func makeMatrixPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, 4, 4))
	for y := 0; y < 4; y++ {
		for x := 0; x < 4; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 30, G: 140, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode PNG fixture: %v", err)
	}
	return buf.Bytes()
}

func makeMatrixWAV(sampleRate uint32) []byte {
	numSamples := int(sampleRate / 20) // 50ms mono PCM16
	dataSize := uint32(numSamples * 2)
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")
	buf.WriteString("fmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, sampleRate)
	_ = binary.Write(&buf, binary.LittleEndian, sampleRate*2)
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, dataSize)
	buf.Write(make([]byte, dataSize))
	return buf.Bytes()
}

func makeMatrixMP4() []byte {
	box := func(kind string, payload []byte) []byte {
		out := binary.BigEndian.AppendUint32(nil, uint32(8+len(payload)))
		return append(append(out, kind...), payload...)
	}
	header := box("ftyp", []byte("isom\x00\x00\x02\x00isom"))
	trackHeader := make([]byte, 84)
	binary.BigEndian.PutUint32(trackHeader[76:80], 640<<16)
	binary.BigEndian.PutUint32(trackHeader[80:84], 480<<16)
	handler := make([]byte, 24)
	copy(handler[8:12], "vide")
	track := append(box("tkhd", trackHeader), box("mdia", box("hdlr", handler))...)
	movie := box("moov", box("trak", track))
	return append(append(header, movie...), box("mdat", []byte{1, 2, 3, 4})...)
}

type matrixMemResolvedMedia struct {
	byRole map[mediacustody.Role][]mediacustody.CapturedInput
	data   map[string][]byte
}

func matrixSingleMedia(role mediacustody.Role, kind mediacustody.MediaKind, mimeType string, raw []byte) mediacustody.ResolvedMedia {
	artID := "matrix-art-" + string(role) + "-" + string(kind)
	item := mediacustody.CapturedInput{
		Role:       role,
		MediaKind:  kind,
		Ordinal:    0,
		SourceKind: mediacustody.SourceKindArtifact,
		ArtifactID: artID,
		MIMEType:   mimeType,
		SizeBytes:  int64(len(raw)),
	}
	return &matrixMemResolvedMedia{
		byRole: map[mediacustody.Role][]mediacustody.CapturedInput{role: {item}},
		data:   map[string][]byte{artID: append([]byte(nil), raw...)},
	}
}

func (m *matrixMemResolvedMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	if m == nil {
		return nil
	}
	return m.byRole[role]
}

func (m *matrixMemResolvedMedia) Open(_ context.Context, input mediacustody.CapturedInput) (io.ReadCloser, error) {
	raw, ok := m.data[input.ArtifactID]
	if !ok {
		return nil, mediacustody.ErrArtifactNotFound
	}
	return io.NopCloser(bytes.NewReader(raw)), nil
}

func (m *matrixMemResolvedMedia) Bytes(_ context.Context, input mediacustody.CapturedInput) ([]byte, error) {
	raw, ok := m.data[input.ArtifactID]
	if !ok {
		return nil, mediacustody.ErrArtifactNotFound
	}
	return append([]byte(nil), raw...), nil
}

func (m *matrixMemResolvedMedia) BorrowFile(_ context.Context, _ mediacustody.CapturedInput) (string, func(), error) {
	return "", func() {}, mediacustody.ErrArtifactNotFound
}

func (m *matrixMemResolvedMedia) Close() error { return nil }

type matrixMemorySecretStore struct {
	mu      sync.Mutex
	secrets map[string]string
}

func (s *matrixMemorySecretStore) WriteSecret(id, payload string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.secrets == nil {
		s.secrets = make(map[string]string)
	}
	s.secrets[id] = payload
	return nil
}

func (s *matrixMemorySecretStore) ReadSecret(id string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.secrets[id]
	return v, ok, nil
}

func (s *matrixMemorySecretStore) DeleteSecret(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.secrets, id)
	return nil
}
