package ollama

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func testEndpoint(baseURL string) externalexec.ResolvedEndpoint {
	return externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-ollama-test",
		AdapterKind: externalexec.AdapterOllama,
		Locality:    externalexec.LocalitySameHost,
		BaseURL:     baseURL,
		AuthKind:    externalexec.AuthNone,
		Generation:  1,
	}
}

func assertNoSecretLeak(t *testing.T, ep externalexec.ResolvedEndpoint, err error, extraTexts ...string) {
	t.Helper()
	forbidden := []string{}
	if ep.BaseURL != "" {
		forbidden = append(forbidden, ep.BaseURL)
	}
	if ep.BearerToken != "" {
		forbidden = append(forbidden, ep.BearerToken)
	}
	// Also check host:port portion from BaseURL.
	hostPort := strings.TrimPrefix(strings.TrimPrefix(ep.BaseURL, "http://"), "https://")
	if idx := strings.Index(hostPort, "/"); idx >= 0 {
		hostPort = hostPort[:idx]
	}
	if hostPort != "" {
		forbidden = append(forbidden, hostPort)
	}

	candidates := append([]string{}, extraTexts...)
	if err != nil {
		candidates = append(candidates, err.Error())
		if pub, ok := grpcerr.ExtractPublicMessage(err); ok {
			candidates = append(candidates, pub)
		}
		for cur := errors.Unwrap(err); cur != nil; cur = errors.Unwrap(cur) {
			candidates = append(candidates, cur.Error())
		}
	}

	for _, text := range candidates {
		for _, secret := range forbidden {
			if secret != "" && strings.Contains(text, secret) {
				t.Fatalf("leaked sensitive value %q in %q", secret, text)
			}
		}
	}
}

func TestRegistryRegistration_NarrowInterfaces(t *testing.T) {
	adapter := NewAdapter()
	if adapter.Kind() != externalexec.AdapterOllama {
		t.Fatalf("Kind() = %q, want %q", adapter.Kind(), externalexec.AdapterOllama)
	}

	reg := externalexec.NewRegistry()
	if err := reg.RegisterInspector(adapter); err != nil {
		t.Fatalf("RegisterInspector: %v", err)
	}
	if err := reg.RegisterTextEmbed(adapter.Kind(), adapter); err != nil {
		t.Fatalf("RegisterTextEmbed: %v", err)
	}

	if _, ok := reg.Inspector(externalexec.AdapterOllama); !ok {
		t.Fatalf("expected ollama inspector in registry")
	}
	if _, ok := reg.TextEmbed(externalexec.AdapterOllama); !ok {
		t.Fatalf("expected ollama text/embed executor in registry")
	}
	if _, ok := reg.MediaJob(externalexec.AdapterOllama); ok {
		t.Fatalf("ollama must not be registered as MediaJobExecutor")
	}
}

func TestCheckEndpoint_VersionAndTagsFallback(t *testing.T) {
	t.Run("version ok", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/api/version" && r.Method == http.MethodGet {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"version":"0.11.4"}`))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)
		health, err := adapter.CheckEndpoint(context.Background(), ep)
		if err != nil {
			t.Fatalf("CheckEndpoint: %v", err)
		}
		if !health.OK {
			t.Fatalf("expected OK=true, got %+v", health)
		}
		if health.ServerVersion != "0.11.4" {
			t.Fatalf("ServerVersion = %q, want 0.11.4", health.ServerVersion)
		}
		if health.ReasonCode != runtimev1.ReasonCode_ACTION_EXECUTED {
			t.Fatalf("ReasonCode = %v, want ACTION_EXECUTED", health.ReasonCode)
		}
		if health.CheckedAt.IsZero() {
			t.Fatalf("expected non-zero CheckedAt")
		}
		assertNoSecretLeak(t, ep, nil, health.Detail)
	})

	t.Run("falls back to /api/tags when /api/version is 404", func(t *testing.T) {
		var sawTags atomic.Bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/version":
				http.NotFound(w, r)
			case "/api/tags":
				sawTags.Store(true)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"models":[]}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		health, err := adapter.CheckEndpoint(context.Background(), testEndpoint(srv.URL))
		if err != nil {
			t.Fatalf("CheckEndpoint fallback: %v", err)
		}
		if !health.OK || !sawTags.Load() {
			t.Fatalf("expected healthy fallback via /api/tags, got health=%+v sawTags=%v", health, sawTags.Load())
		}
	})

	t.Run("rejects non-ollama HTML or unrelated JSON", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			if r.URL.Path == "/api/version" {
				_, _ = w.Write([]byte(`{}`))
				return
			}
			_, _ = w.Write([]byte(`{"status":"not-ollama"}`))
		}))
		defer srv.Close()

		adapter := NewAdapter()
		health, err := adapter.CheckEndpoint(context.Background(), testEndpoint(srv.URL))
		if err == nil || health.OK {
			t.Fatalf("expected failure for non-ollama endpoint, got health=%+v err=%v", health, err)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
		}
	})

	t.Run("rejects locality policy violation without leaking URL", func(t *testing.T) {
		adapter := NewAdapter()
		ep := externalexec.ResolvedEndpoint{
			ExecutorID:  "exec-bad",
			AdapterKind: externalexec.AdapterOllama,
			Locality:    externalexec.LocalitySameHost,
			BaseURL:     "http://192.168.1.99:11434",
			AuthKind:    externalexec.AuthNone,
		}
		health, err := adapter.CheckEndpoint(context.Background(), ep)
		if err == nil || health.OK {
			t.Fatalf("expected policy rejection, got health=%+v err=%v", health, err)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
			t.Fatalf("reason = %v, want AI_PROVIDER_ENDPOINT_FORBIDDEN", reason)
		}
		assertNoSecretLeak(t, ep, err, health.Detail)
	})
}

func TestDiscoverTargets_CapabilityIntersectionAndNoWhitelist(t *testing.T) {
	const (
		secretToken = "tok-discovery-super-secret-999"
		chatDigest  = "sha256:aaaa1111bbbb2222cccc3333dddd4444"
		embedDigest = "sha256:eeee5555ffff66667777888899990000"
		dualDigest  = "sha256:1234567890abcdef1234567890abcdef"
	)

	var seenAuthCount atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+secretToken {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}
		seenAuthCount.Add(1)
		w.Header().Set("Content-Type", "application/json")

		switch r.URL.Path {
		case "/api/tags":
			_, _ = w.Write([]byte(`{
				"models": [
					{
						"name": "brandnew-unseen-model-2099:14b",
						"model": "brandnew-unseen-model-2099:14b",
						"modified_at": "2026-11-29T10:00:00Z",
						"size": 8589934592,
						"digest": "` + chatDigest + `",
						"details": {"family": "futurearch", "parameter_size": "14B", "quantization_level": "Q4_K_M"}
					},
					{
						"name": "nomic-embed-text:latest",
						"model": "nomic-embed-text:latest",
						"modified_at": "2026-11-29T09:00:00Z",
						"size": 274302450,
						"digest": "` + embedDigest + `",
						"details": {"family": "nomic-bert", "parameter_size": "137M", "quantization_level": "F16"}
					},
					{
						"name": "dual-capable:v2",
						"model": "dual-capable:v2",
						"size": 1000000,
						"digest": "` + dualDigest + `"
					},
					{
						"name": "insert-only:v1",
						"model": "insert-only:v1",
						"size": 500000,
						"digest": "sha256:deadbeef"
					},
					{
						"name": "plain-chat:1b",
						"model": "plain-chat:1b",
						"size": 500000,
						"digest": "sha256:plain1111"
					},
					{
						"name": "empty-caps:v1",
						"model": "empty-caps:v1",
						"size": 500000,
						"digest": "sha256:cafebabe"
					}
				]
			}`))
		case "/api/show":
			var req ollamaShowRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			switch req.Model {
			case "brandnew-unseen-model-2099:14b":
				_, _ = w.Write([]byte(`{
					"capabilities": ["completion", "tools", "vision", "thinking"],
					"details": {"family": "futurearch", "parameter_size": "14B", "quantization_level": "Q4_K_M"},
					"model_info": {
						"general.architecture": "futurearch",
						"futurearch.context_length": 65536,
						"futurearch.vision.embedding_length": 1152,
						"futurearch.embedding_length": 5120
					}
				}`))
			case "nomic-embed-text:latest":
				_, _ = w.Write([]byte(`{
					"capabilities": ["embedding"],
					"details": {"family": "nomic-bert", "parameter_size": "137M", "quantization_level": "F16"},
					"model_info": {
						"general.architecture": "nomic-bert",
						"nomic-bert.context_length": 2048,
						"nomic-bert.embedding_length": 768
					}
				}`))
			case "dual-capable:v2":
				_, _ = w.Write([]byte(`{
					"capabilities": ["completion", "embedding", "tools"],
					"model_info": {
						"general.architecture": "qwen3",
						"qwen3.context_length": 32768,
						"qwen3.embedding_length": 1024
					}
				}`))
			case "insert-only:v1":
				_, _ = w.Write([]byte(`{
					"capabilities": ["insert", "vision"]
				}`))
			case "plain-chat:1b":
				_, _ = w.Write([]byte(`{
					"capabilities": ["completion"],
					"model_info": {"llama.context_length": 4096}
				}`))
			case "empty-caps:v1":
				_, _ = w.Write([]byte(`{
					"capabilities": []
				}`))
			default:
				http.NotFound(w, r)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	ep := testEndpoint(srv.URL)
	ep.AuthKind = externalexec.AuthBearerToken
	ep.BearerToken = secretToken

	adapter := NewAdapter()
	targets, err := adapter.DiscoverTargets(context.Background(), ep, "")
	if err != nil {
		t.Fatalf("DiscoverTargets: %v", err)
	}
	// Expected targets:
	// 1. brandnew-unseen-model-2099:14b -> text.generate (with input.image + TOOL_USE; thinking NOT exposed)
	// 2. dual-capable:v2 -> text.embed + text.generate (TOOL_USE, no vision)
	// 3. nomic-embed-text:latest -> text.embed ONLY
	// 4. plain-chat:1b -> text.generate ONLY (no vision, no tools)
	// insert-only:v1 and empty-caps:v1 -> 0 targets!
	if len(targets) != 5 {
		t.Fatalf("got %d targets, want 5: %+v", len(targets), targets)
	}
	if seenAuthCount.Load() != 7 {
		t.Fatalf("expected 7 authenticated HTTP calls (1 tags + 6 show), got %d", seenAuthCount.Load())
	}

	selected, err := adapter.DiscoverTargets(context.Background(), ep, "nomic-embed-text:latest")
	if err != nil || len(selected) != 1 || selected[0].TargetID != "nomic-embed-text:latest" || seenAuthCount.Load() != 9 {
		t.Fatalf("selected-model capture must inspect only the requested model: %+v, %d calls, %v", selected, seenAuthCount.Load(), err)
	}
	byKey := make(map[string]externalexec.DiscoveredTarget, len(targets))
	for _, tgt := range targets {
		key := tgt.TargetID + "|" + tgt.CapabilityContract
		byKey[key] = tgt
		// Ensure zero leakage of BaseURL or BearerToken in any discovered field.
		raw, _ := json.Marshal(tgt)
		assertNoSecretLeak(t, ep, nil, string(raw))
	}

	chatTgt, ok := byKey["brandnew-unseen-model-2099:14b|"+aicapabilities.TextGenerate]
	if !ok {
		t.Fatalf("missing newly pulled brandnew-unseen-model-2099:14b text.generate target")
	}
	if !slices.Equal(chatTgt.SupportedFeatures, []string{aicapabilities.FeatureInputImage}) {
		t.Fatalf("vision capability must unlock input.image in SupportedFeatures, got %v", chatTgt.SupportedFeatures)
	}
	if chatTgt.VerificationState != capabilitydriver.VerificationStateUnverified {
		t.Fatalf("VerificationState = %q, want %q", chatTgt.VerificationState, capabilitydriver.VerificationStateUnverified)
	}
	if chatTgt.ContentSHA256 != chatDigest || chatTgt.OllamaModel.Digest != chatDigest {
		t.Fatalf("digest mismatch: sha=%q meta=%q", chatTgt.ContentSHA256, chatTgt.OllamaModel.Digest)
	}
	wantDeclared := []string{"completion", "tools", "vision", "thinking"}
	if !slices.Equal(chatTgt.OllamaModel.DeclaredCapabilities, wantDeclared) {
		t.Fatalf("DeclaredCapabilities = %v, want %v", chatTgt.OllamaModel.DeclaredCapabilities, wantDeclared)
	}
	wantSupported := []string{aicapabilities.TextGenerate}
	if !slices.Equal(chatTgt.OllamaModel.SupportedCapabilities, wantSupported) {
		t.Fatalf("SupportedCapabilities = %v, want %v", chatTgt.OllamaModel.SupportedCapabilities, wantSupported)
	}
	if chatTgt.OllamaModel.ContextLength == nil || *chatTgt.OllamaModel.ContextLength != 65536 {
		t.Fatalf("ContextLength = %v, want 65536", chatTgt.OllamaModel.ContextLength)
	}
	if chatTgt.OllamaModel.EmbeddingDimensions != nil {
		t.Fatalf("text.generate target should not set EmbeddingDimensions, got %v", *chatTgt.OllamaModel.EmbeddingDimensions)
	}
	// Verify /api/show capability intersection unlocks TOOL_USE, REASONING, and STRUCTURED_OUTPUT.
	if len(chatTgt.TextBehaviors) != 3 {
		t.Fatalf("expected 3 TextBehaviors on text.generate target, got %d", len(chatTgt.TextBehaviors))
	}
	for _, tb := range chatTgt.TextBehaviors {
		if !tb.GetImplementationSupported() || tb.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
			t.Fatalf("intersected text behavior %v must be CONFIGURED, got %+v", tb.GetKind(), tb)
		}
		if tb.GetKind() == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_TOOL_USE {
			if tb.GetImplementationToolUse() == nil || tb.GetConfiguredToolUse() == nil || !tb.GetConfiguredToolUse().GetSupportsStream() {
				t.Fatalf("TOOL_USE projection must populate ConfiguredToolUse with stream support, got %+v", tb)
			}
		}
	}
	if chatTgt.CapabilityProfile == nil {
		t.Fatalf("expected CapabilityProfile on text.generate target")
	}
	if err := chatTgt.CapabilityProfile.Validate(); err != nil {
		t.Fatalf("CapabilityProfile.Validate(): %v", err)
	}
	if chatTgt.CapabilityProfile.WireDialect != "ollama.chat" || chatTgt.CapabilityProfile.ContextWindowTokens == nil || *chatTgt.CapabilityProfile.ContextWindowTokens != 65536 {
		t.Fatalf("unexpected CapabilityProfile header: %+v", chatTgt.CapabilityProfile)
	}
	if chatTgt.CapabilityProfile.Text == nil || chatTgt.CapabilityProfile.Text.ToolUse == nil || chatTgt.CapabilityProfile.Text.Reasoning == nil || chatTgt.CapabilityProfile.Text.StructuredOutput == nil {
		t.Fatalf("CapabilityProfile.Text must expose tools/reasoning/structured_output, got %+v", chatTgt.CapabilityProfile.Text)
	}
	if len(chatTgt.CapabilityProfile.InputRoles) != 1 || chatTgt.CapabilityProfile.InputRoles[0].Role != capabilitydriver.MediaInputRoleReference || chatTgt.CapabilityProfile.InputRoles[0].MediaKind != capabilitydriver.MediaKindImage || chatTgt.CapabilityProfile.InputRoles[0].CarrierMode != capabilitydriver.MediaCarrierModeArtifactOnly {
		t.Fatalf("CapabilityProfile.InputRoles must project artifact-only reference image for vision model, got %+v", chatTgt.CapabilityProfile.InputRoles)
	}

	plainTgt, ok := byKey["plain-chat:1b|"+aicapabilities.TextGenerate]
	if !ok {
		t.Fatalf("missing plain-chat:1b text.generate target")
	}
	if len(plainTgt.SupportedFeatures) != 0 {
		t.Fatalf("non-vision model must not expose input.image, got %v", plainTgt.SupportedFeatures)
	}
	for _, tb := range plainTgt.TextBehaviors {
		if tb.GetKind() == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_STRUCTURED_OUTPUT {
			if !tb.GetImplementationSupported() || tb.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED {
				t.Fatalf("completion model must project STRUCTURED_OUTPUT as CONFIGURED, got %+v", tb)
			}
			continue
		}
		if tb.GetConfigurationState() != runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE {
			t.Fatalf("non-tools/non-thinking model must keep %v UNAVAILABLE, got %+v", tb.GetKind(), tb)
		}
	}

	embedTgt, ok := byKey["nomic-embed-text:latest|"+aicapabilities.TextEmbed]
	if !ok {
		t.Fatalf("missing nomic-embed-text:latest text.embed target")
	}
	if embedTgt.OllamaModel.EmbeddingDimensions == nil || *embedTgt.OllamaModel.EmbeddingDimensions != 768 {
		t.Fatalf("EmbeddingDimensions = %v, want 768", embedTgt.OllamaModel.EmbeddingDimensions)
	}
	if embedTgt.OllamaModel.ContextLength == nil || *embedTgt.OllamaModel.ContextLength != 2048 {
		t.Fatalf("ContextLength = %v, want 2048", embedTgt.OllamaModel.ContextLength)
	}
	if len(embedTgt.TextBehaviors) != 0 {
		t.Fatalf("text.embed target must not carry TextBehaviors, got %+v", embedTgt.TextBehaviors)
	}

	dualGen, ok := byKey["dual-capable:v2|"+aicapabilities.TextGenerate]
	if !ok {
		t.Fatalf("missing dual-capable text.generate target")
	}
	dualEmb, ok := byKey["dual-capable:v2|"+aicapabilities.TextEmbed]
	if !ok {
		t.Fatalf("missing dual-capable text.embed target")
	}
	if !slices.Equal(dualGen.OllamaModel.SupportedCapabilities, []string{aicapabilities.TextGenerate, aicapabilities.TextEmbed}) {
		t.Fatalf("dual SupportedCapabilities = %v", dualGen.OllamaModel.SupportedCapabilities)
	}
	if dualEmb.OllamaModel.EmbeddingDimensions == nil || *dualEmb.OllamaModel.EmbeddingDimensions != 1024 {
		t.Fatalf("dual embed EmbeddingDimensions = %v, want 1024", dualEmb.OllamaModel.EmbeddingDimensions)
	}
	// Verify partial capability intersection on dual-capable:v2 (["completion", "embedding", "tools"] without vision/thinking):
	if len(dualGen.SupportedFeatures) != 0 {
		t.Fatalf("non-vision dualGen must not project input.image, got %v", dualGen.SupportedFeatures)
	}
	for _, tb := range dualGen.TextBehaviors {
		wantState := runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_CONFIGURED
		if tb.GetKind() == runtimev1.TextBehaviorKind_TEXT_BEHAVIOR_KIND_REASONING {
			wantState = runtimev1.TextBehaviorConfigurationState_TEXT_BEHAVIOR_CONFIGURATION_STATE_UNAVAILABLE
		}
		if tb.GetConfigurationState() != wantState {
			t.Fatalf("dualGen behavior %v state = %v, want %v", tb.GetKind(), tb.GetConfigurationState(), wantState)
		}
	}
}

func TestDiscoverTargets_OmittedCapabilitiesRefusesGuessing(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/tags":
			_, _ = w.Write([]byte(`{
				"models": [
					{"name": "legacy-chat:latest", "digest": "sha256:1111"},
					{"name": "legacy-encoder:latest", "digest": "sha256:2222"}
				]
			}`))
		case "/api/show":
			var req ollamaShowRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req.Model {
			case "legacy-chat:latest":
				// Server omits "capabilities" completely: must NOT guess text.generate.
				_, _ = w.Write([]byte(`{
					"template": "{{ .Prompt }}",
					"model_info": {"general.architecture": "llama", "llama.context_length": 8192}
				}`))
			case "legacy-encoder:latest":
				// Structural GGUF pooling_type with empty template: must NOT guess text.embed.
				_, _ = w.Write([]byte(`{
					"template": "",
					"model_info": {"general.architecture": "bert", "bert.context_length": 512, "bert.embedding_length": 384, "bert.pooling_type": 1}
				}`))
			}
		}
	}))
	defer srv.Close()

	adapter := NewAdapter()
	targets, err := adapter.DiscoverTargets(context.Background(), testEndpoint(srv.URL), "")
	if err != nil {
		t.Fatalf("DiscoverTargets omitted capabilities: %v", err)
	}
	if len(targets) != 0 {
		t.Fatalf("got %d inferred targets, want 0 (strict no-guessing): %+v", len(targets), targets)
	}

	// Verify intersectCapabilities returns 0 contracts with an honest warning for both omitted and empty capabilities.
	declOmitted, suppOmitted, warnOmitted := intersectCapabilities(ollamaShowResponse{
		Template:  "",
		ModelInfo: map[string]any{"bert.pooling_type": 1, "bert.embedding_length": 384},
	})
	if len(declOmitted) != 0 || len(suppOmitted) != 0 || len(warnOmitted) == 0 {
		t.Fatalf("intersectCapabilities(omitted) = (decl=%v, supp=%v, warn=%v), want empty contracts with warning", declOmitted, suppOmitted, warnOmitted)
	}
	emptyCaps := []string{}
	declEmpty, suppEmpty, warnEmpty := intersectCapabilities(ollamaShowResponse{
		Capabilities: &emptyCaps,
	})
	if len(declEmpty) != 0 || len(suppEmpty) != 0 || len(warnEmpty) == 0 {
		t.Fatalf("intersectCapabilities(empty) = (decl=%v, supp=%v, warn=%v), want empty contracts with warning", declEmpty, suppEmpty, warnEmpty)
	}
}

func TestDiscoverTargets_PartialShowFailureAndAuthAbort(t *testing.T) {
	t.Run("skips single broken /api/show model with warning while returning valid models", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/tags":
				_, _ = w.Write([]byte(`{"models":[{"name":"good:1b","digest":"sha256:good"},{"name":"vanished:1b","digest":"sha256:gone"}]}`))
			case "/api/show":
				var req ollamaShowRequest
				_ = json.NewDecoder(r.Body).Decode(&req)
				if req.Model == "vanished:1b" {
					w.WriteHeader(http.StatusNotFound)
					_, _ = w.Write([]byte(`{"error":"model vanished:1b not found"}`))
					return
				}
				_, _ = w.Write([]byte(`{"capabilities":["completion"],"model_info":{"llama.context_length":4096}}`))
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		targets, err := adapter.DiscoverTargets(context.Background(), testEndpoint(srv.URL), "")
		if err != nil {
			t.Fatalf("DiscoverTargets partial failure: %v", err)
		}
		if len(targets) != 1 || targets[0].TargetID != "good:1b" {
			t.Fatalf("expected only good:1b, got %+v", targets)
		}
		if len(targets[0].Warnings) == 0 || !strings.Contains(targets[0].Warnings[0], "vanished:1b") {
			t.Fatalf("expected non-secret skip warning for vanished:1b, got %v", targets[0].Warnings)
		}
	})

	t.Run("401 during /api/show aborts discovery with AI_PROVIDER_AUTH_FAILED", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/tags":
				_, _ = w.Write([]byte(`{"models":[{"name":"good:1b","digest":"sha256:good"}]}`))
			case "/api/show":
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"token expired"}`))
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		_, err := adapter.DiscoverTargets(context.Background(), testEndpoint(srv.URL), "")
		if err == nil {
			t.Fatalf("expected auth error to abort discovery")
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
			t.Fatalf("reason = %v, want AI_PROVIDER_AUTH_FAILED", reason)
		}
	})
}

func TestExecuteTextSync_MultiTurnOptionsUsageAndErrors(t *testing.T) {
	t.Run("multi-turn sync preserves message order, options, usage, done_reason, digest", func(t *testing.T) {
		var capturedReq map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/chat" || r.Method != http.MethodPost {
				http.NotFound(w, r)
				return
			}
			body, _ := io.ReadAll(r.Body)
			if err := json.Unmarshal(body, &capturedReq); err != nil {
				t.Errorf("decode request: %v", err)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"model": "qwen3:8b",
				"message": {"role": "assistant", "content": "Paris is the capital of France.", "thinking": "Checking geography."},
				"done": true,
				"done_reason": "stop",
				"total_duration": 250000000,
				"prompt_eval_count": 42,
				"eval_count": 9
			}`))
		}))
		defer srv.Close()

		temp := 0.25
		topP := 0.9
		topK := int32(40)
		maxTok := int32(128)
		seed := int64(1337)
		cap := &externalexec.TextCapture{
			ModelName:    "qwen3:8b",
			ModelDigest:  "sha256:chatdigest123",
			SystemPrompt: "Be concise.",
			Messages: []externalexec.TextMessage{
				{Role: "user", Content: "Hi"},
				{Role: "assistant", Content: "Hello!"},
				{Role: "user", Content: "Capital of France?"},
			},
			Temperature: &temp,
			TopP:        &topP,
			TopK:        &topK,
			MaxTokens:   &maxTok,
			Seed:        &seed,
			Stop:        []string{"\n\n", "END"},
		}

		adapter := NewAdapter()
		out, err := adapter.ExecuteTextSync(context.Background(), testEndpoint(srv.URL), cap)
		if err != nil {
			t.Fatalf("ExecuteTextSync: %v", err)
		}

		if capturedReq["stream"] != false {
			t.Fatalf("stream = %v, want false", capturedReq["stream"])
		}
		rawMsgs, _ := capturedReq["messages"].([]any)
		if len(rawMsgs) != 4 {
			t.Fatalf("expected 4 ordered messages (system + 3 turns), got %d", len(rawMsgs))
		}
		wantOrder := []struct{ role, content string }{
			{"system", "Be concise."},
			{"user", "Hi"},
			{"assistant", "Hello!"},
			{"user", "Capital of France?"},
		}
		for i, want := range wantOrder {
			m := rawMsgs[i].(map[string]any)
			if m["role"] != want.role || m["content"] != want.content {
				t.Fatalf("message[%d] = %+v, want %+v", i, m, want)
			}
		}
		opts := capturedReq["options"].(map[string]any)
		if opts["temperature"] != 0.25 || opts["top_p"] != 0.9 || opts["top_k"] != float64(40) || opts["num_predict"] != float64(128) || opts["seed"] != float64(1337) {
			t.Fatalf("unexpected options forwarded: %+v", opts)
		}

		if out.Text != "Paris is the capital of France." {
			t.Fatalf("Text = %q", out.Text)
		}
		encoded, _ := json.Marshal(out)
		if strings.Contains(string(encoded), "Checking geography.") {
			t.Fatal("raw thinking escaped the Ollama adapter")
		}
		if out.FinishReason != runtimev1.FinishReason_FINISH_REASON_STOP || out.RawDoneReason != "stop" {
			t.Fatalf("FinishReason=%v RawDoneReason=%q", out.FinishReason, out.RawDoneReason)
		}
		if out.Usage == nil || out.Usage.GetInputTokens() != 42 || out.Usage.GetOutputTokens() != 9 || out.Usage.GetComputeMs() != 250 {
			t.Fatalf("unexpected Usage: %+v", out.Usage)
		}
		if out.ModelResolved != "qwen3:8b" || out.ModelDigest != "sha256:chatdigest123" {
			t.Fatalf("identity mismatch: model=%q digest=%q", out.ModelResolved, out.ModelDigest)
		}
	})

	t.Run("does not fabricate missing usage and maps done_reason=length", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"Truncated"},"done":true,"done_reason":"length"}`))
		}))
		defer srv.Close()

		adapter := NewAdapter()
		out, err := adapter.ExecuteTextSync(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Long story"}},
		})
		if err != nil {
			t.Fatalf("ExecuteTextSync: %v", err)
		}
		if out.Usage != nil {
			t.Fatalf("expected nil Usage when Ollama omits token counts, got %+v", out.Usage)
		}
		if out.FinishReason != runtimev1.FinishReason_FINISH_REASON_LENGTH || out.RawDoneReason != "length" {
			t.Fatalf("FinishReason=%v RawDoneReason=%q, want LENGTH/length", out.FinishReason, out.RawDoneReason)
		}
	})

	t.Run("rejects done=false, malformed JSON, missing message, unload, unsupported role, and image inputs", func(t *testing.T) {
		var mode atomic.Value
		mode.Store("done_false")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch mode.Load().(string) {
			case "done_false":
				_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"partial"},"done":false}`))
			case "malformed":
				_, _ = w.Write([]byte(`{broken json`))
			case "missing_message":
				_, _ = w.Write([]byte(`{"model":"qwen3:8b","done":true,"done_reason":"stop"}`))
			case "unload":
				_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":""},"done":true,"done_reason":"unload"}`))
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)
		basicCap := &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "hi"}},
		}

		for _, tc := range []struct {
			mode       string
			wantReason runtimev1.ReasonCode
		}{
			{"done_false", runtimev1.ReasonCode_AI_OUTPUT_INVALID},
			{"malformed", runtimev1.ReasonCode_AI_OUTPUT_INVALID},
			{"missing_message", runtimev1.ReasonCode_AI_OUTPUT_INVALID},
			{"unload", runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE},
		} {
			mode.Store(tc.mode)
			_, err := adapter.ExecuteTextSync(context.Background(), ep, basicCap)
			if err == nil {
				t.Fatalf("mode %s: expected error", tc.mode)
			}
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.wantReason {
				t.Fatalf("mode %s: reason = %v, want %v", tc.mode, reason, tc.wantReason)
			}
		}

		// Unsupported roles, tool role missing id/name, non-user/non-tool image, and empty image payload must fail pre-dispatch.
		for _, badMsg := range []externalexec.TextMessage{
			{Role: "developer", Content: "hi"},
			{Role: "function", Content: "{}"},
			{Role: "tool", Content: "{}"},
			{Role: "assistant", Content: "describe", Images: [][]byte{{0x89, 'P', 'N', 'G'}}},
			{Role: "user", Content: "describe", Images: [][]byte{{}}},
		} {
			if _, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
				ModelName: "qwen3:8b",
				Messages:  []externalexec.TextMessage{badMsg},
			}); err == nil {
				t.Fatalf("expected error for invalid message %+v", badMsg)
			} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
				t.Fatalf("reason = %v, want AI_INPUT_INVALID", reason)
			}
		}
	})
}

func TestExecuteTextStream_V05PositiveAndTruncatedDisconnectNegatives(t *testing.T) {
	t.Run("V05 positive: NDJSON incremental streaming with done=true frame", func(t *testing.T) {
		var sawStreamTrue atomic.Bool
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var req ollamaChatRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			sawStreamTrue.Store(req.Stream)

			w.Header().Set("Content-Type", "application/x-ndjson")
			flusher, _ := w.(http.Flusher)
			frames := []string{
				`{"model":"qwen3:8b","message":{"role":"assistant","content":"Hel"},"done":false}`,
				`{"model":"qwen3:8b","message":{"role":"assistant","content":"lo, "},"done":false}`,
				`{"model":"qwen3:8b","message":{"role":"assistant","content":"world!"},"done":true,"done_reason":"stop","total_duration":180000000,"prompt_eval_count":14,"eval_count":4}`,
			}
			for _, f := range frames {
				_, _ = fmt.Fprintln(w, f)
				if flusher != nil {
					flusher.Flush()
				}
			}
		}))
		defer srv.Close()

		var deltas []string
		adapter := NewAdapter()
		out, err := adapter.ExecuteTextStream(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName:   "qwen3:8b",
			ModelDigest: "sha256:streamdigest",
			Messages:    []externalexec.TextMessage{{Role: "user", Content: "Say hello"}},
		}, func(d externalexec.TextDelta) error {
			deltas = append(deltas, d.Text)
			return nil
		})
		if err != nil {
			t.Fatalf("ExecuteTextStream: %v", err)
		}
		if !sawStreamTrue.Load() {
			t.Fatalf("expected stream=true in request payload")
		}
		wantDeltas := []string{"Hel", "lo, ", "world!"}
		if !slices.Equal(deltas, wantDeltas) {
			t.Fatalf("deltas = %v, want %v", deltas, wantDeltas)
		}
		if out.Text != "Hello, world!" {
			t.Fatalf("out.Text = %q, want Hello, world!", out.Text)
		}
		if out.FinishReason != runtimev1.FinishReason_FINISH_REASON_STOP || out.RawDoneReason != "stop" {
			t.Fatalf("FinishReason=%v RawDoneReason=%q", out.FinishReason, out.RawDoneReason)
		}
		if out.Usage == nil || out.Usage.GetInputTokens() != 14 || out.Usage.GetOutputTokens() != 4 || out.Usage.GetComputeMs() != 180 {
			t.Fatalf("unexpected stream usage: %+v", out.Usage)
		}
		if out.ModelDigest != "sha256:streamdigest" {
			t.Fatalf("ModelDigest = %q", out.ModelDigest)
		}
	})

	t.Run("V05 negative: EOF without done=true MUST fail", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/x-ndjson")
			_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"Partial "},"done":false}`)
			_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"text"},"done":false}`)
			// Intentionally ends stream WITHOUT a done: true frame.
		}))
		defer srv.Close()

		var emitted []string
		adapter := NewAdapter()
		_, err := adapter.ExecuteTextStream(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Stream"}},
		}, func(d externalexec.TextDelta) error {
			emitted = append(emitted, d.Text)
			return nil
		})
		if err == nil {
			t.Fatalf("expected non-nil error when NDJSON stream reaches EOF without done=true")
		}
		if !errors.Is(err, ErrStreamIncomplete) {
			t.Fatalf("expected ErrStreamIncomplete, got %v", err)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_STREAM_BROKEN {
			t.Fatalf("reason = %v, want AI_STREAM_BROKEN", reason)
		}
		if len(emitted) != 2 {
			t.Fatalf("expected 2 emitted partial chunks before failure, got %v", emitted)
		}
	})

	t.Run("V05 negative: mid-stream TCP disconnect MUST fail", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hj, ok := w.(http.Hijacker)
			if !ok {
				t.Fatalf("ResponseWriter does not support Hijacker")
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				t.Fatalf("Hijack: %v", err)
			}
			// Send valid chunked HTTP response with one done=false frame, then abruptly close TCP without 0\r\n\r\n.
			chunk := `{"model":"qwen3:8b","message":{"role":"assistant","content":"Halfway"},"done":false}` + "\n"
			_, _ = fmt.Fprintf(rw, "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\n\r\n%x\r\n%s\r\n", len(chunk), chunk)
			_ = rw.Flush()
			_ = conn.Close()
		}))
		defer srv.Close()

		var emitted []string
		adapter := NewAdapter()
		_, err := adapter.ExecuteTextStream(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Disconnect test"}},
		}, func(d externalexec.TextDelta) error {
			emitted = append(emitted, d.Text)
			return nil
		})
		if err == nil {
			t.Fatalf("expected error on mid-stream TCP disconnect")
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_STREAM_BROKEN {
			t.Fatalf("reason = %v, want AI_STREAM_BROKEN (err=%v)", reason, err)
		}
		if !slices.Equal(emitted, []string{"Halfway"}) {
			t.Fatalf("expected partial delta before disconnect, got %v", emitted)
		}
	})

	t.Run("V05 negative: empty 200 stream body MUST fail", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		adapter := NewAdapter()
		if _, err := adapter.ExecuteTextStream(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Empty"}},
		}, nil); err == nil {
			t.Fatalf("expected error on empty 200 stream")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_STREAM_BROKEN {
			t.Fatalf("reason = %v, want AI_STREAM_BROKEN", reason)
		}
	})

	t.Run("V05 negative: malformed NDJSON frame fails with AI_OUTPUT_INVALID", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/x-ndjson")
			_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"ok"},"done":false}`)
			_, _ = fmt.Fprintln(w, `{not valid json`)
		}))
		defer srv.Close()

		adapter := NewAdapter()
		if _, err := adapter.ExecuteTextStream(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Bad JSON"}},
		}, nil); err == nil {
			t.Fatalf("expected error on malformed NDJSON frame")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
		}
	})

	t.Run("V05 negative: in-stream error frame, abnormal unload, and emit callback cancellation", func(t *testing.T) {
		var mode atomic.Value
		mode.Store("error_frame")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/x-ndjson")
			switch mode.Load().(string) {
			case "error_frame":
				_, _ = fmt.Fprintln(w, `{"error":"model \"missing:1b\" not found"}`)
			case "unload":
				_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"aborted"},"done":true,"done_reason":"unload"}`)
			case "emit_stop":
				_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"one"},"done":false}`)
				_, _ = fmt.Fprintln(w, `{"model":"qwen3:8b","message":{"role":"assistant","content":"two"},"done":true,"done_reason":"stop"}`)
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)
		cap := &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "test"}},
		}

		mode.Store("error_frame")
		if _, err := adapter.ExecuteTextStream(context.Background(), ep, cap, nil); err == nil {
			t.Fatalf("expected error for in-stream error frame")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MODEL_NOT_FOUND {
			t.Fatalf("reason = %v, want AI_MODEL_NOT_FOUND", reason)
		}

		mode.Store("unload")
		if _, err := adapter.ExecuteTextStream(context.Background(), ep, cap, nil); err == nil {
			t.Fatalf("expected error for done_reason=unload")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_STREAM_BROKEN {
			t.Fatalf("reason = %v, want AI_STREAM_BROKEN", reason)
		}

		mode.Store("emit_stop")
		stopErr := errors.New("consumer closed stream")
		if _, err := adapter.ExecuteTextStream(context.Background(), ep, cap, func(externalexec.TextDelta) error {
			return stopErr
		}); !errors.Is(err, stopErr) {
			t.Fatalf("expected emit callback error %v, got %v", stopErr, err)
		}
	})
}

func TestExecuteEmbed_V06PositiveDigestUpdateAndNegatives(t *testing.T) {
	t.Run("V06 positive: batch order, explicit truncate=false on wire, uniform dims, live digest update detection", func(t *testing.T) {
		var currentDigest atomic.Value
		currentDigest.Store("sha256:digest-version-1")
		var lastRawReq atomic.Value

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/embed":
				raw, _ := io.ReadAll(r.Body)
				lastRawReq.Store(string(raw))
				_, _ = w.Write([]byte(`{
					"model": "nomic-embed-text:latest",
					"embeddings": [
						[0.1, 0.2, 0.3],
						[0.4, 0.5, 0.6],
						[-0.7, 0.8, 0.9]
					],
					"total_duration": 15000000,
					"prompt_eval_count": 12
				}`))
			case "/api/tags":
				d := currentDigest.Load().(string)
				_, _ = w.Write([]byte(`{
					"models": [
						{"name": "nomic-embed-text:latest", "digest": "` + d + `"}
					]
				}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)

		// Call 1 with empty ModelDigest (omitted tag ":latest" too) => observes digest-version-1 via /api/tags.
		out1, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:          "nomic-embed-text",
			Inputs:             []string{"alpha", "beta", "gamma"},
			ExpectedDimensions: 3,
		})
		if err != nil {
			t.Fatalf("ExecuteEmbed #1: %v", err)
		}
		rawWire := lastRawReq.Load().(string)
		if !strings.Contains(rawWire, `"truncate":false`) {
			t.Fatalf("wire request MUST explicitly include \"truncate\":false, got %s", rawWire)
		}
		if out1.Dimensions != 3 || len(out1.Vectors) != 3 {
			t.Fatalf("unexpected dims/count: %+v", out1)
		}
		if out1.Vectors[0][0] != 0.1 || out1.Vectors[1][0] != 0.4 || out1.Vectors[2][0] != -0.7 {
			t.Fatalf("vector ordering corrupted: %+v", out1.Vectors)
		}
		if out1.ModelDigest != "sha256:digest-version-1" {
			t.Fatalf("ModelDigest #1 = %q, want sha256:digest-version-1", out1.ModelDigest)
		}
		if out1.Usage == nil || out1.Usage.GetInputTokens() != 12 || out1.Usage.GetComputeMs() != 15 {
			t.Fatalf("unexpected embed usage: %+v", out1.Usage)
		}

		// Simulate same-name, same-dimension model updated on Ollama server to a new digest!
		currentDigest.Store("sha256:digest-version-2")
		out2, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:          "nomic-embed-text",
			Inputs:             []string{"alpha", "beta", "gamma"},
			ExpectedDimensions: 3,
		})
		if err != nil {
			t.Fatalf("ExecuteEmbed #2: %v", err)
		}
		if out2.ModelDigest != "sha256:digest-version-2" {
			t.Fatalf("ModelDigest #2 = %q, want sha256:digest-version-2", out2.ModelDigest)
		}
		if out1.ModelDigest == out2.ModelDigest {
			t.Fatalf("same-name model update must yield distinct observed ModelDigest")
		}
	})

	t.Run("V06 positive: pre-populated stale cap.ModelDigest never suppresses live v2 digest from /api/tags", func(t *testing.T) {
		var liveDigest atomic.Value
		liveDigest.Store("sha256:fresh-digest-v2")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/embed":
				// Like live Ollama v0.40.19, /api/embed omits "digest".
				_, _ = w.Write([]byte(`{"model":"nomic-embed-text:latest","embeddings":[[0.1,0.2,0.3]]}`))
			case "/api/tags":
				d := liveDigest.Load().(string)
				_, _ = w.Write([]byte(`{"models":[{"name":"nomic-embed-text:latest","digest":"` + d + `"}]}`))
			case "/api/show":
				_, _ = w.Write([]byte(`{"capabilities":["embedding"],"model_info":{"nomic-bert.embedding_length":3}}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		ep := testEndpoint(srv.URL)

		out, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:          "nomic-embed-text:latest",
			ModelDigest:        "sha256:stale-cached-digest-v1",
			Inputs:             []string{"alpha"},
			ExpectedDimensions: 3,
		})
		if err != nil {
			t.Fatalf("ExecuteEmbed with stale cap.ModelDigest: %v", err)
		}
		if out.ModelDigest != "sha256:fresh-digest-v2" {
			t.Fatalf("ModelDigest = %q, want live sha256:fresh-digest-v2 (must not short-circuit on stale cached digest)", out.ModelDigest)
		}

		// Even when cap.ModelDigest is populated, if live digest cannot be observed, fail closed.
		liveDigest.Store("")
		if _, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:          "nomic-embed-text:latest",
			ModelDigest:        "sha256:stale-cached-digest-v1",
			Inputs:             []string{"alpha"},
			ExpectedDimensions: 3,
		}); err == nil {
			t.Fatalf("expected fail-closed error when live digest is unavailable despite stale cap.ModelDigest")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
		}
	})

	t.Run("V06 negative: truncate=false over-length returns AI_INPUT_LIMIT_EXCEEDED", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw, _ := io.ReadAll(r.Body)
			if !strings.Contains(string(raw), `"truncate":false`) {
				t.Errorf("expected explicit truncate=false, got %s", string(raw))
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"the input length exceeds the context length"}`))
		}))
		defer srv.Close()

		adapter := NewAdapter()
		_, err := adapter.ExecuteEmbed(context.Background(), testEndpoint(srv.URL), &externalexec.EmbedCapture{
			ModelName:   "nomic-embed-text:latest",
			ModelDigest: "sha256:d1",
			Inputs:      []string{strings.Repeat("very long input ", 5000)},
			Truncate:    false,
		})
		if err == nil {
			t.Fatalf("expected error on over-length input with truncate=false")
		}
		if !errors.Is(err, ErrInputLengthExceeded) {
			t.Fatalf("expected ErrInputLengthExceeded, got %v", err)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED {
			t.Fatalf("reason = %v, want AI_INPUT_LIMIT_EXCEEDED", reason)
		}
	})

	t.Run("V06 negative: mismatched count, ragged dimensions, empty vector, expected-dim mismatch, non-finite JSON", func(t *testing.T) {
		cases := []struct {
			name               string
			body               string
			expectedDimensions int
		}{
			{
				name: "mismatched vector count",
				body: `{"model":"m","embeddings":[[0.1,0.2]]}`,
			},
			{
				name: "empty vector",
				body: `{"model":"m","embeddings":[[],[]]}`,
			},
			{
				name: "ragged dimension mismatch",
				body: `{"model":"m","embeddings":[[0.1,0.2,0.3],[0.4,0.5]]}`,
			},
			{
				name:               "expected dimensions mismatch",
				body:               `{"model":"m","embeddings":[[0.1,0.2],[0.3,0.4]]}`,
				expectedDimensions: 768,
			},
			{
				name: "wire NaN token rejected",
				body: `{"model":"m","embeddings":[[0.1,NaN],[0.3,0.4]]}`,
			},
			{
				name: "wire float64 overflow Inf rejected",
				body: `{"model":"m","embeddings":[[0.1,1e309],[0.3,0.4]]}`,
			},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(tc.body))
				}))
				defer srv.Close()

				adapter := NewAdapter()
				_, err := adapter.ExecuteEmbed(context.Background(), testEndpoint(srv.URL), &externalexec.EmbedCapture{
					ModelName:          "m",
					ModelDigest:        "sha256:d1",
					Inputs:             []string{"a", "b"},
					ExpectedDimensions: tc.expectedDimensions,
				})
				if err == nil {
					t.Fatalf("expected error for %s", tc.name)
				}
				if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("%s: reason = %v, want AI_OUTPUT_INVALID (err=%v)", tc.name, reason, err)
				}
			})
		}
	})

	t.Run("V06 negative: validateEmbeddings explicitly rejects NaN, +Inf, -Inf", func(t *testing.T) {
		nonFiniteCases := []struct {
			name    string
			vectors [][]float64
		}{
			{"NaN", [][]float64{{0.1, math.NaN()}}},
			{"+Inf", [][]float64{{math.Inf(1), 0.2}}},
			{"-Inf", [][]float64{{0.1, math.Inf(-1)}}},
		}
		for _, tc := range nonFiniteCases {
			t.Run(tc.name, func(t *testing.T) {
				if _, err := validateEmbeddings(tc.vectors, 1, 2); err == nil {
					t.Fatalf("expected validateEmbeddings to reject %s", tc.name)
				} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
				}
			})
		}
	})

	t.Run("V06 negative: missing observable digest fails closed", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/embed":
				_, _ = w.Write([]byte(`{"model":"nomic-embed-text:latest","embeddings":[[0.1,0.2]]}`))
			case "/api/tags":
				_, _ = w.Write([]byte(`{"models":[{"name":"nomic-embed-text:latest","digest":""}]}`))
			case "/api/show":
				_, _ = w.Write([]byte(`{"capabilities":["embedding"],"model_info":{"nomic-bert.embedding_length":2}}`))
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		_, err := adapter.ExecuteEmbed(context.Background(), testEndpoint(srv.URL), &externalexec.EmbedCapture{
			ModelName: "nomic-embed-text:latest",
			Inputs:    []string{"hello"},
		})
		if err == nil {
			t.Fatalf("expected ExecuteEmbed to fail closed when ModelDigest cannot be observed")
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
		}
	})

	t.Run("V06 positive & negative: /api/show digest fallback and Matryoshka dimensions enforcement", func(t *testing.T) {
		var gotWire string
		var showDims atomic.Int32
		showDims.Store(2)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/embed":
				raw, _ := io.ReadAll(r.Body)
				gotWire = string(raw)
				_, _ = w.Write([]byte(`{"model":"embed-show:v1","embeddings":[[0.25,0.75]]}`))
			case "/api/tags":
				// Tags omits digest -> forces /api/show fallback.
				_, _ = w.Write([]byte(`{"models":[{"name":"embed-show:v1","digest":""}]}`))
			case "/api/show":
				_, _ = fmt.Fprintf(w, `{"digest":"sha256:from-show-999","capabilities":["embedding"],"model_info":{"bert.embedding_length":%d}}`, showDims.Load())
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		reqDims := 2
		out, err := adapter.ExecuteEmbed(context.Background(), testEndpoint(srv.URL), &externalexec.EmbedCapture{
			ModelName:  "embed-show:v1",
			Inputs:     []string{"hello"},
			Dimensions: &reqDims,
		})
		if err != nil {
			t.Fatalf("ExecuteEmbed with /api/show fallback: %v", err)
		}
		if !strings.Contains(gotWire, `"dimensions":2`) {
			t.Fatalf("expected dimensions=2 in wire payload, got %s", gotWire)
		}
		if out.ModelDigest != "sha256:from-show-999" || out.Dimensions != 2 {
			t.Fatalf("unexpected outcome: %+v", out)
		}

		// When /api/show declares 768 dims and no Matryoshka override is set, 2-dim response must fail!
		showDims.Store(768)
		if _, err := adapter.ExecuteEmbed(context.Background(), testEndpoint(srv.URL), &externalexec.EmbedCapture{
			ModelName: "embed-show:v1",
			Inputs:    []string{"hello"},
		}); err == nil {
			t.Fatalf("expected error when returned dims disagree with /api/show embedding_length")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
		}
	})

	t.Run("V06 simultaneous digest and dimension change defers cached ExpectedDimensions to live digest", func(t *testing.T) {
		var liveDigest atomic.Value
		liveDigest.Store("sha256:digest-v1")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/embed":
				_, _ = w.Write([]byte(`{"model":"nomic-embed-text:latest","embeddings":[[0.1,0.2,0.3]]}`))
			case "/api/tags":
				_, _ = fmt.Fprintf(w, `{"models":[{"name":"nomic-embed-text:latest","digest":%q}]}`, liveDigest.Load().(string))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		defer adapter.Close()
		ep := testEndpoint(srv.URL)

		// Same digest as cache but wrong dimension (3 != 4) MUST still fail closed with AI_OUTPUT_INVALID.
		if _, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:          "nomic-embed-text:latest",
			ModelDigest:        "sha256:digest-v1",
			Inputs:             []string{"alpha"},
			ExpectedDimensions: 4,
		}); err == nil {
			t.Fatal("expected dimension mismatch under unchanged digest to fail")
		} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v, want AI_OUTPUT_INVALID", reason)
		}

		// Live digest changed (v1 -> v2) alongside dimension change (4 -> 3): adapter returns live digest + 3-dim vector.
		liveDigest.Store("sha256:digest-v2")
		out, err := adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:          "nomic-embed-text:latest",
			ModelDigest:        "sha256:digest-v1",
			Inputs:             []string{"alpha"},
			ExpectedDimensions: 4,
		})
		if err != nil {
			t.Fatalf("ExecuteEmbed after simultaneous digest+dim change: %v", err)
		}
		if out.ModelDigest != "sha256:digest-v2" || out.Dimensions != 3 || len(out.Vectors) != 1 || len(out.Vectors[0]) != 3 {
			t.Fatalf("unexpected outcome: %+v", out)
		}
	})
}

func TestBearerAuthAndZeroSecretLeakage(t *testing.T) {
	const secretToken = "sk-ollama-ultra-secret-token-xyz789"

	t.Run("Bearer header sent and never leaked when echoed by 401/500 responses", func(t *testing.T) {
		var receivedAuth atomic.Value
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			receivedAuth.Store(r.Header.Get("Authorization"))
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			// Hostile/misconfigured proxy echoes both token and URL in the error body!
			_, _ = fmt.Fprintf(w, `{"error":"rejected token %s at http://%s%s"}`, secretToken, r.Host, r.URL.Path)
		}))
		defer srv.Close()

		ep := testEndpoint(srv.URL)
		ep.AuthKind = externalexec.AuthBearerToken
		ep.BearerToken = secretToken
		adapter := NewAdapter()

		// 1. CheckEndpoint
		health, err := adapter.CheckEndpoint(context.Background(), ep)
		if err == nil || health.OK {
			t.Fatalf("expected 401 failure from CheckEndpoint")
		}
		if receivedAuth.Load() != "Bearer "+secretToken {
			t.Fatalf("Authorization header = %v, want Bearer <token>", receivedAuth.Load())
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
			t.Fatalf("reason = %v, want AI_PROVIDER_AUTH_FAILED", reason)
		}
		assertNoSecretLeak(t, ep, err, health.Detail)

		// 2. ExecuteTextSync
		_, err = adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "hi"}},
		})
		if err == nil {
			t.Fatalf("expected 401 failure from ExecuteTextSync")
		}
		assertNoSecretLeak(t, ep, err)

		// 3. ExecuteEmbed
		_, err = adapter.ExecuteEmbed(context.Background(), ep, &externalexec.EmbedCapture{
			ModelName:   "nomic-embed-text:latest",
			ModelDigest: "sha256:abc",
			Inputs:      []string{"hi"},
		})
		if err == nil {
			t.Fatalf("expected 401 failure from ExecuteEmbed")
		}
		assertNoSecretLeak(t, ep, err)
	})

	t.Run("AuthNone never sends Authorization header even if BearerToken field is populated", func(t *testing.T) {
		var gotAuth string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotAuth = r.Header.Get("Authorization")
			_, _ = w.Write([]byte(`{"version":"0.11.4"}`))
		}))
		defer srv.Close()

		ep := testEndpoint(srv.URL)
		ep.AuthKind = externalexec.AuthNone
		ep.BearerToken = secretToken

		adapter := NewAdapter()
		if _, err := adapter.CheckEndpoint(context.Background(), ep); err != nil {
			t.Fatalf("CheckEndpoint: %v", err)
		}
		if gotAuth != "" {
			t.Fatalf("expected empty Authorization header for AuthNone, got %q", gotAuth)
		}
	})

	t.Run("AuthBearerToken with empty token fails closed pre-request", func(t *testing.T) {
		ep := testEndpoint("http://127.0.0.1:11434")
		ep.AuthKind = externalexec.AuthBearerToken
		ep.BearerToken = "   "

		adapter := NewAdapter()
		_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "hi"}},
		})
		if err == nil {
			t.Fatalf("expected credential missing error")
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING {
			t.Fatalf("reason = %v, want AI_CONNECTOR_CREDENTIAL_MISSING", reason)
		}
	})

	t.Run("HTTP 302 redirect is refused and never forwards Bearer token", func(t *testing.T) {
		var redirectTargetHit atomic.Bool
		targetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			redirectTargetHit.Store(true)
			w.WriteHeader(http.StatusOK)
		}))
		defer targetSrv.Close()

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, targetSrv.URL+"/steal", http.StatusFound)
		}))
		defer srv.Close()

		ep := testEndpoint(srv.URL)
		ep.AuthKind = externalexec.AuthBearerToken
		ep.BearerToken = secretToken

		adapter := NewAdapter()
		_, err := adapter.CheckEndpoint(context.Background(), ep)
		if err == nil {
			t.Fatalf("expected redirect refusal")
		}
		if redirectTargetHit.Load() {
			t.Fatalf("redirect target must NEVER be contacted")
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
			t.Fatalf("reason = %v, want AI_PROVIDER_ENDPOINT_FORBIDDEN (err=%v)", reason, err)
		}
		assertNoSecretLeak(t, ep, err)
	})
}

type staticResolver map[string][]string

func (r staticResolver) LookupHost(_ context.Context, host string) ([]string, error) {
	if ips, ok := r[strings.ToLower(host)]; ok {
		return append([]string(nil), ips...), nil
	}
	return nil, errors.New("no such host")
}

func TestLocalityLAN_WithPinnedClientOptions(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"version":"0.12.0"}`))
	}))
	defer srv.Close()

	var dialedAddr atomic.Value
	adapter := NewAdapterWithOptions(Options{
		ClientOptions: externalexec.ClientOptions{
			Resolver: staticResolver{"ollama-box.lan": {"192.168.1.42"}},
			DialFn: func(ctx context.Context, network, addr string) (net.Conn, error) {
				dialedAddr.Store(addr)
				var d net.Dialer
				return d.DialContext(ctx, network, srv.Listener.Addr().String())
			},
		},
		ProbeTimeout: 5 * time.Second,
	})

	ep := externalexec.ResolvedEndpoint{
		ExecutorID:  "exec-lan",
		AdapterKind: externalexec.AdapterOllama,
		Locality:    externalexec.LocalityLAN,
		BaseURL:     "http://ollama-box.lan:11434",
		AuthKind:    externalexec.AuthNone,
	}
	health, err := adapter.CheckEndpoint(context.Background(), ep)
	if err != nil {
		t.Fatalf("CheckEndpoint LAN: %v", err)
	}
	if !health.OK || health.ServerVersion != "0.12.0" {
		t.Fatalf("unexpected LAN health: %+v", health)
	}
	if dialedAddr.Load() != "192.168.1.42:11434" {
		t.Fatalf("expected DNS-pinned dial to 192.168.1.42:11434, got %v", dialedAddr.Load())
	}

	t.Run("failed LAN dial never leaks resolved IPv4 or IPv6 address in error or unwrapped cause", func(t *testing.T) {
		const (
			resolvedIPv4 = "192.168.1.42"
			sourceIPv4   = "192.168.1.10"
			resolvedIPv6 = "fd12:3456:789a::42"
			secretToken  = "sk-lan-secret-token-777"
		)

		failCases := []struct {
			name     string
			host     string
			resolved string
			dialErr  error
		}{
			{
				name:     "IPv4 net.OpError with Source and Addr",
				host:     "ollama-box.lan",
				resolved: resolvedIPv4,
				dialErr: &net.OpError{
					Op:     "dial",
					Net:    "tcp",
					Source: &net.TCPAddr{IP: net.ParseIP(sourceIPv4), Port: 55123},
					Addr:   &net.TCPAddr{IP: net.ParseIP(resolvedIPv4), Port: 11434},
					Err:    errors.New("connect: connection refused"),
				},
			},
			{
				name:     "IPv6 ULA net.OpError with Addr",
				host:     "ollama-v6.lan",
				resolved: resolvedIPv6,
				dialErr: &net.OpError{
					Op:   "dial",
					Net:  "tcp",
					Addr: &net.TCPAddr{IP: net.ParseIP(resolvedIPv6), Port: 11434},
					Err:  errors.New("connect: no route to host"),
				},
			},
			{
				name:     "plain error embedding resolved IP:port",
				host:     "ollama-box.lan",
				resolved: resolvedIPv4,
				dialErr:  fmt.Errorf("dial tcp %s:11434->%s:55123: connection reset", resolvedIPv4, sourceIPv4),
			},
		}

		for _, tc := range failCases {
			t.Run(tc.name, func(t *testing.T) {
				failingAdapter := NewAdapterWithOptions(Options{
					ClientOptions: externalexec.ClientOptions{
						Resolver: staticResolver{tc.host: {tc.resolved}},
						DialFn: func(ctx context.Context, network, addr string) (net.Conn, error) {
							return nil, tc.dialErr
						},
					},
					ProbeTimeout: 5 * time.Second,
				})
				failEP := externalexec.ResolvedEndpoint{
					ExecutorID:  "exec-lan-fail",
					AdapterKind: externalexec.AdapterOllama,
					Locality:    externalexec.LocalityLAN,
					BaseURL:     "http://" + tc.host + ":11434",
					AuthKind:    externalexec.AuthBearerToken,
					BearerToken: secretToken,
				}

				assertNoIPLeak := func(label string, err error, extra ...string) {
					t.Helper()
					if err == nil {
						t.Fatalf("%s: expected dial failure", label)
					}
					if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE {
						t.Fatalf("%s: reason = %v, want AI_PROVIDER_UNAVAILABLE", label, reason)
					}
					assertNoSecretLeak(t, failEP, err, extra...)

					// Explicitly check resolved destination IP and source IP across error AND all unwrapped causes.
					texts := append([]string{err.Error()}, extra...)
					if pub, ok := grpcerr.ExtractPublicMessage(err); ok {
						texts = append(texts, pub)
					}
					for cur := errors.Unwrap(err); cur != nil; cur = errors.Unwrap(cur) {
						texts = append(texts, cur.Error())
					}
					for _, text := range texts {
						for _, ip := range []string{tc.resolved, sourceIPv4} {
							if strings.Contains(text, ip) {
								t.Fatalf("%s: leaked resolved IP %q in %q", label, ip, text)
							}
						}
					}
				}

				health, err := failingAdapter.CheckEndpoint(context.Background(), failEP)
				assertNoIPLeak("CheckEndpoint", err, health.Detail)

				_, err = failingAdapter.DiscoverTargets(context.Background(), failEP, "")
				assertNoIPLeak("DiscoverTargets", err)

				_, err = failingAdapter.ExecuteTextSync(context.Background(), failEP, &externalexec.TextCapture{
					ModelName: "qwen3:8b",
					Messages:  []externalexec.TextMessage{{Role: "user", Content: "hi"}},
				})
				assertNoIPLeak("ExecuteTextSync", err)

				_, err = failingAdapter.ExecuteTextStream(context.Background(), failEP, &externalexec.TextCapture{
					ModelName: "qwen3:8b",
					Messages:  []externalexec.TextMessage{{Role: "user", Content: "hi"}},
				}, nil)
				assertNoIPLeak("ExecuteTextStream", err)

				_, err = failingAdapter.ExecuteEmbed(context.Background(), failEP, &externalexec.EmbedCapture{
					ModelName: "nomic-embed-text:latest",
					Inputs:    []string{"hi"},
				})
				assertNoIPLeak("ExecuteEmbed", err)
			})
		}
	})
}

func TestExecuteText_VisionToolsAndPooledConnectionReuse(t *testing.T) {
	t.Run("vision user images base64 encoded on /api/chat", func(t *testing.T) {
		rawPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 1, 2, 3, 4}
		var capturedReq map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &capturedReq)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"llava:latest","message":{"role":"assistant","content":"looks like a test png"},"done":true,"done_reason":"stop"}`))
		}))
		defer srv.Close()

		adapter := NewAdapter()
		defer adapter.Close()
		out, err := adapter.ExecuteTextSync(context.Background(), testEndpoint(srv.URL), &externalexec.TextCapture{
			ModelName: "llava:latest",
			Messages: []externalexec.TextMessage{
				{Role: "user", Content: "describe", Images: [][]byte{rawPNG}},
			},
		})
		if err != nil {
			t.Fatalf("ExecuteTextSync(vision): %v", err)
		}
		if out.Text != "looks like a test png" {
			t.Fatalf("Text = %q", out.Text)
		}
		msgs := capturedReq["messages"].([]any)
		imgs := msgs[0].(map[string]any)["images"].([]any)
		if len(imgs) != 1 || imgs[0] != base64.StdEncoding.EncodeToString(rawPNG) {
			t.Fatalf("unexpected encoded images: %+v", imgs)
		}
	})

	t.Run("tools sync, stream, fallback IDs, tool_choice modes, and tool result round-trip", func(t *testing.T) {
		var capturedReqs []map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			var req map[string]any
			_ = json.Unmarshal(body, &req)
			capturedReqs = append(capturedReqs, req)

			stream, _ := req["stream"].(bool)
			msgs, _ := req["messages"].([]any)
			hasToolResult := false
			for _, m := range msgs {
				if m.(map[string]any)["role"] == "tool" {
					hasToolResult = true
				}
			}
			if !stream {
				w.Header().Set("Content-Type", "application/json")
				if hasToolResult {
					_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"It is 22C in Tokyo."},"done":true,"done_reason":"stop"}`))
					return
				}
				if _, hasTools := req["tools"]; !hasTools {
					_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"no tools offered"},"done":true,"done_reason":"stop"}`))
					return
				}
				// Deliberately omit id and use done_reason="stop" as real Ollama often does!
				_, _ = w.Write([]byte(`{
					"model": "qwen3:8b",
					"message": {
						"role": "assistant",
						"content": "",
						"tool_calls": [
							{"function": {"name": "get_weather", "arguments": {"city": "Tokyo"}}}
						]
					},
					"done": true,
					"done_reason": "stop"
				}`))
				return
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			flusher, _ := w.(http.Flusher)
			frames := []string{
				`{"model":"qwen3:8b","message":{"role":"assistant","content":"Checking "},"done":false}`,
				`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"get_weather","arguments":{"city":"Osaka"}}}]},"done":false}`,
				`{"model":"qwen3:8b","message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":15,"eval_count":8}`,
			}
			for _, f := range frames {
				_, _ = fmt.Fprintln(w, f)
				if flusher != nil {
					flusher.Flush()
				}
			}
		}))
		defer srv.Close()

		adapter := NewAdapter()
		defer adapter.Close()
		ep := testEndpoint(srv.URL)
		tools := []externalexec.TextToolDefinition{{
			Name:                 "get_weather",
			Description:          "Lookup city weather",
			ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"city":{"type":"string"}}}`),
		}}

		// Forced tool_choice must fail closed with AI_MEDIA_OPTION_UNSUPPORTED.
		for _, forced := range []string{"required", "tool"} {
			_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
				ModelName:  "qwen3:8b",
				Messages:   []externalexec.TextMessage{{Role: "user", Content: "weather?"}},
				Tools:      tools,
				ToolChoice: &externalexec.TextToolChoice{Mode: forced},
			})
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
				t.Fatalf("tool_choice=%s reason=%v, want AI_MEDIA_OPTION_UNSUPPORTED", forced, reason)
			}
		}

		// tool_choice="none" omits tools on /api/chat.
		noneOut, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName:  "qwen3:8b",
			Messages:   []externalexec.TextMessage{{Role: "user", Content: "weather?"}},
			Tools:      tools,
			ToolChoice: &externalexec.TextToolChoice{Mode: "none"},
		})
		if err != nil || noneOut.Text != "no tools offered" {
			t.Fatalf("tool_choice=none out=%+v err=%v", noneOut, err)
		}
		if _, hasTools := capturedReqs[len(capturedReqs)-1]["tools"]; hasTools {
			t.Fatal("tool_choice=none must omit tools from /api/chat payload")
		}

		// Sync tool call with fallback ID + promoted FINISH_REASON_TOOL_CALL.
		callOut, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName:  "qwen3:8b",
			Messages:   []externalexec.TextMessage{{Role: "user", Content: "Tokyo weather?"}},
			Tools:      tools,
			ToolChoice: &externalexec.TextToolChoice{Mode: "auto"},
		})
		if err != nil {
			t.Fatalf("ExecuteTextSync(tools): %v", err)
		}
		if callOut.FinishReason != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL {
			t.Fatalf("FinishReason = %v, want FINISH_REASON_TOOL_CALL", callOut.FinishReason)
		}
		if len(callOut.ToolCalls) != 1 || callOut.ToolCalls[0].ID != "call_0_0" ||
			callOut.ToolCalls[0].Name != "get_weather" || callOut.ToolCalls[0].ArgumentsJSON != `{"city":"Tokyo"}` {
			t.Fatalf("unexpected sync ToolCalls: %+v", callOut.ToolCalls)
		}

		// Round-trip assistant tool_call + role="tool" result.
		rtOut, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Tools:     tools,
			Messages: []externalexec.TextMessage{
				{Role: "user", Content: "Tokyo weather?"},
				{Role: "assistant", ToolCalls: callOut.ToolCalls},
				{Role: "tool", Name: "get_weather", ToolCallID: callOut.ToolCalls[0].ID, Content: `{"temp_c":22}`},
			},
		})
		if err != nil || rtOut.Text != "It is 22C in Tokyo." {
			t.Fatalf("round-trip out=%+v err=%v", rtOut, err)
		}
		lastMsgs := capturedReqs[len(capturedReqs)-1]["messages"].([]any)
		assistantWire := lastMsgs[1].(map[string]any)
		toolWire := lastMsgs[2].(map[string]any)
		if len(assistantWire["tool_calls"].([]any)) != 1 || toolWire["tool_name"] != "get_weather" || toolWire["tool_call_id"] != callOut.ToolCalls[0].ID {
			t.Fatalf("unexpected wire messages: assistant=%+v tool=%+v", assistantWire, toolWire)
		}

		// Streaming mixed text + tool_call delta on a subsequent turn synthesizes distinct call_1_0.
		var sawText strings.Builder
		var streamedCalls []externalexec.TextToolCall
		turnOne := 1
		streamOut, err := adapter.ExecuteTextStream(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "Osaka weather?"}},
			Tools:     tools,
			TurnIndex: &turnOne,
		}, func(d externalexec.TextDelta) error {
			sawText.WriteString(d.Text)
			streamedCalls = append(streamedCalls, d.ToolCalls...)
			return nil
		})
		if err != nil {
			t.Fatalf("ExecuteTextStream(tools): %v", err)
		}
		if streamOut.FinishReason != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL || sawText.String() != "Checking " {
			t.Fatalf("unexpected streamOut=%+v text=%q", streamOut, sawText.String())
		}
		if len(streamedCalls) != 1 || streamedCalls[0].ID != "call_1_0" ||
			streamedCalls[0].ID == callOut.ToolCalls[0].ID || streamedCalls[0].ArgumentsJSON != `{"city":"Osaka"}` {
			t.Fatalf("unexpected streamedCalls: %+v (syncID=%q)", streamedCalls, callOut.ToolCalls[0].ID)
		}
	})

	t.Run("pooled origin-confined transport reuses TCP connections and checks outbound on every call", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/api/version":
				_, _ = w.Write([]byte(`{"version":"0.12.0"}`))
			case "/api/chat":
				_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"ok"},"done":true,"done_reason":"stop"}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		var dialCount atomic.Int32
		adapter := NewAdapterWithOptions(Options{
			ClientOptions: externalexec.ClientOptions{
				DialFn: func(ctx context.Context, network, addr string) (net.Conn, error) {
					dialCount.Add(1)
					var d net.Dialer
					return d.DialContext(ctx, network, addr)
				},
			},
		})
		defer adapter.Close()

		ep := testEndpoint(srv.URL)
		var outboundAllowed atomic.Bool
		outboundAllowed.Store(true)
		var outboundChecks atomic.Int32
		ctx := externalexec.WithOutboundGate(context.Background(), func(_ context.Context, handoff func() error) error {
			outboundChecks.Add(1)
			if !outboundAllowed.Load() {
				return grpcerr.WithReasonCode(0, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
			}
			return handoff()
		})

		if health, err := adapter.CheckEndpoint(ctx, ep); err != nil || !health.OK {
			t.Fatalf("CheckEndpoint: %+v, %v", health, err)
		}
		for i := 0; i < 3; i++ {
			if _, err := adapter.ExecuteTextSync(ctx, ep, &externalexec.TextCapture{
				ModelName: "qwen3:8b",
				Messages:  []externalexec.TextMessage{{Role: "user", Content: "ping"}},
			}); err != nil {
				t.Fatalf("ExecuteTextSync #%d: %v", i, err)
			}
		}
		if gotDials := dialCount.Load(); gotDials != 1 {
			t.Fatalf("expected pooled transport to reuse single TCP connection (dialCount=1), got %d", gotDials)
		}
		if gotChecks := outboundChecks.Load(); gotChecks != 4 {
			t.Fatalf("expected admission on every pooled request (4), got %d", gotChecks)
		}

		// Revoking outbound check must block subsequent calls on the already-pooled transport!
		outboundAllowed.Store(false)
		if _, err := adapter.ExecuteTextSync(ctx, ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Messages:  []externalexec.TextMessage{{Role: "user", Content: "blocked"}},
		}); err == nil {
			t.Fatal("expected revoked outbound check to fail on pooled transport")
		}
	})
}

func TestExecuteText_ToolCallLargeIntegersUpstreamIDAndInvalidArguments(t *testing.T) {
	const wantArgs = `{"order_id":9007199254740993,"nested":{"ticket":9223372036854775807}}`
	const spacedArgs = `{ "order_id": 9007199254740993 , "nested": { "ticket": 9223372036854775807 } }`

	var (
		mode        atomic.Value
		lastRawWire atomic.Value
	)
	mode.Store("sync_object")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		lastRawWire.Store(string(raw))

		var req map[string]any
		_ = json.Unmarshal(raw, &req)
		stream, _ := req["stream"].(bool)

		if stream {
			w.Header().Set("Content-Type", "application/x-ndjson")
			flusher, _ := w.(http.Flusher)
			frames := []string{
				`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup_order","arguments":` + spacedArgs + `}}]},"done":false}`,
				`{"model":"qwen3:8b","message":{"role":"assistant","content":""},"done":true,"done_reason":"stop"}`,
			}
			for _, f := range frames {
				_, _ = fmt.Fprintln(w, f)
				if flusher != nil {
					flusher.Flush()
				}
			}
			return
		}

		w.Header().Set("Content-Type", "application/json")
		switch mode.Load().(string) {
		case "sync_object":
			_, _ = w.Write([]byte(`{
				"model": "qwen3:8b",
				"message": {
					"role": "assistant",
					"content": "",
					"tool_calls": [
						{"function": {"name": "lookup_order", "arguments": ` + spacedArgs + `}}
					]
				},
				"done": true,
				"done_reason": "stop"
			}`))
		case "sync_string_args_and_upstream_id":
			encodedArgs, _ := json.Marshal(spacedArgs)
			_, _ = w.Write([]byte(`{
				"model": "qwen3:8b",
				"message": {
					"role": "assistant",
					"content": "",
					"tool_calls": [
						{"id": "upstream_call_42", "function": {"name": "lookup_order", "arguments": ` + string(encodedArgs) + `}}
					]
				},
				"done": true,
				"done_reason": "stop"
			}`))
		case "replay_ok":
			_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"order confirmed"},"done":true,"done_reason":"stop"}`))
		case "bad_array_args":
			_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup_order","arguments":[1,2,3]}}]},"done":true,"done_reason":"stop"}`))
		case "bad_string_trailing_args":
			_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup_order","arguments":"{} {}"}}]},"done":true,"done_reason":"stop"}`))
		case "bad_string_null_trailing_args":
			_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup_order","arguments":"{} null"}}]},"done":true,"done_reason":"stop"}`))
		case "bad_string_non_object_args":
			_, _ = w.Write([]byte(`{"model":"qwen3:8b","message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"lookup_order","arguments":"[1,2]"}}]},"done":true,"done_reason":"stop"}`))
		}
	}))
	defer srv.Close()

	adapter := NewAdapter()
	defer adapter.Close()
	ep := testEndpoint(srv.URL)
	tools := []externalexec.TextToolDefinition{{Name: "lookup_order"}}

	// 1. Sync JSON object decode preserves >2^53 and int64 max verbatim.
	mode.Store("sync_object")
	syncOut, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3:8b",
		Tools:     tools,
		Messages:  []externalexec.TextMessage{{Role: "user", Content: "check order"}},
	})
	if err != nil {
		t.Fatalf("ExecuteTextSync(large int): %v", err)
	}
	if len(syncOut.ToolCalls) != 1 || syncOut.ToolCalls[0].ID != "call_0_0" {
		t.Fatalf("unexpected sync tool calls: %+v", syncOut.ToolCalls)
	}
	if syncOut.ToolCalls[0].ArgumentsJSON != wantArgs {
		t.Fatalf("sync ArgumentsJSON = %s, want %s", syncOut.ToolCalls[0].ArgumentsJSON, wantArgs)
	}

	// 2. Sync string-encoded JSON arguments preserve >2^53 verbatim and preserve upstream ID verbatim.
	mode.Store("sync_string_args_and_upstream_id")
	strOut, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3:8b",
		Tools:     tools,
		Messages:  []externalexec.TextMessage{{Role: "user", Content: "check order string args"}},
	})
	if err != nil {
		t.Fatalf("ExecuteTextSync(string args): %v", err)
	}
	if len(strOut.ToolCalls) != 1 || strOut.ToolCalls[0].ID != "upstream_call_42" || strOut.ToolCalls[0].ArgumentsJSON != wantArgs {
		t.Fatalf("unexpected string-args ToolCalls: %+v", strOut.ToolCalls)
	}

	// 3. Streaming decode preserves >2^53 verbatim and synthesizes a distinct per-turn ID.
	var streamed []externalexec.TextToolCall
	turnOne := 1
	streamOut, err := adapter.ExecuteTextStream(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3:8b",
		Tools:     tools,
		Messages:  []externalexec.TextMessage{{Role: "user", Content: "stream order"}},
		TurnIndex: &turnOne,
	}, func(d externalexec.TextDelta) error {
		streamed = append(streamed, d.ToolCalls...)
		return nil
	})
	if err != nil {
		t.Fatalf("ExecuteTextStream(large int): %v", err)
	}
	if len(streamed) != 1 || len(streamOut.ToolCalls) != 1 {
		t.Fatalf("expected 1 streamed tool call, got delta=%+v outcome=%+v", streamed, streamOut.ToolCalls)
	}
	if streamed[0].ID != "call_1_0" || streamed[0].ID == syncOut.ToolCalls[0].ID {
		t.Fatalf("expected distinct synthetic ID across turns: sync=%q stream=%q", syncOut.ToolCalls[0].ID, streamed[0].ID)
	}
	if streamed[0].ArgumentsJSON != wantArgs || streamOut.ToolCalls[0].ArgumentsJSON != wantArgs {
		t.Fatalf("stream ArgumentsJSON = %s / %s, want %s", streamed[0].ArgumentsJSON, streamOut.ToolCalls[0].ArgumentsJSON, wantArgs)
	}

	// 4. Assistant tool-call history replay preserves >2^53 and int64 max verbatim on the outbound wire.
	mode.Store("replay_ok")
	replayOut, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
		ModelName: "qwen3:8b",
		Tools:     tools,
		Messages: []externalexec.TextMessage{
			{Role: "user", Content: "check order"},
			{Role: "assistant", ToolCalls: []externalexec.TextToolCall{{
				ID:            syncOut.ToolCalls[0].ID,
				Name:          "lookup_order",
				ArgumentsJSON: spacedArgs,
			}}},
			{Role: "tool", Name: "lookup_order", ToolCallID: syncOut.ToolCalls[0].ID, Content: `{"status":"shipped"}`},
		},
	})
	if err != nil || replayOut.Text != "order confirmed" {
		t.Fatalf("replay failed: out=%+v err=%v", replayOut, err)
	}
	wirePayload := lastRawWire.Load().(string)
	if !strings.Contains(wirePayload, `"arguments":`+wantArgs) {
		t.Fatalf("assistant history replay corrupted large integer arguments on wire: %s", wirePayload)
	}

	// 5. Invalid / non-object / trailing-token JSON fails closed on decode (AI_OUTPUT_INVALID).
	for _, badMode := range []string{
		"bad_array_args",
		"bad_string_trailing_args",
		"bad_string_null_trailing_args",
		"bad_string_non_object_args",
	} {
		mode.Store(badMode)
		_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Tools:     tools,
			Messages:  []externalexec.TextMessage{{Role: "user", Content: badMode}},
		})
		if err == nil {
			t.Fatalf("%s: expected invalid output error", badMode)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("%s: reason = %v, want AI_OUTPUT_INVALID (err=%v)", badMode, reason, err)
		}
	}

	// 6. Invalid / non-object / trailing-token JSON fails closed on history replay (AI_INPUT_INVALID).
	for _, badArgs := range []string{
		`[1,2,3]`,
		`123`,
		`null`,
		`{bad json`,
		`{} {}`,
		`{} null`,
		`{} trailing`,
	} {
		_, err := adapter.ExecuteTextSync(context.Background(), ep, &externalexec.TextCapture{
			ModelName: "qwen3:8b",
			Tools:     tools,
			Messages: []externalexec.TextMessage{
				{Role: "user", Content: "check"},
				{Role: "assistant", ToolCalls: []externalexec.TextToolCall{{
					ID:            "call_1",
					Name:          "lookup_order",
					ArgumentsJSON: badArgs,
				}}},
			},
		})
		if err == nil {
			t.Fatalf("replay badArgs=%q: expected invalid input error", badArgs)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
			t.Fatalf("replay badArgs=%q: reason = %v, want AI_INPUT_INVALID (err=%v)", badArgs, reason, err)
		}
	}
}

func TestOllamaThinkingValuesRestrictTheWireSurface(t *testing.T) {
	for _, tc := range []struct {
		name, values string
		expected     []string
		off          bool
	}{
		{"switch", `[true,false]`, []string{"model-default"}, true},
		{"levels", `["low","high","private"]`, []string{"low", "high"}, false},
		{"off only", `[false]`, nil, true},
		{"mixed", `[false,"medium"]`, []string{"medium"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var show ollamaShowResponse
			if err := json.Unmarshal([]byte(`{"capabilities":["completion","thinking"],"thinking":{"values":`+tc.values+`}}`), &show); err != nil {
				t.Fatal(err)
			}
			rows, _ := buildDiscoveredTargets(ollamaTagModel{Name: "sample", Digest: "digest"}, show)
			if len(rows) != 1 {
				t.Fatalf("targets=%v", rows)
			}
			got := rows[0].CapabilityProfile.Text.Reasoning
			if got == nil || !slices.Equal(got.Efforts, tc.expected) || got.SupportsDisabled != tc.off || got.SupportsRequired != (len(tc.expected) > 0) {
				t.Fatalf("projection=%v", got)
			}
		})
	}
	var show ollamaShowResponse
	if err := json.Unmarshal([]byte(`{"thinking":{"values":[1]}}`), &show); err == nil {
		t.Fatal("accepted numeric thinking level")
	}
}
