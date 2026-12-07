package catalog

import (
	"bytes"
	"io/fs"
	"path"
	"strings"
	"testing"

	runtimecatalog "github.com/nimiplatform/nimi/runtime/catalog"
	"gopkg.in/yaml.v3"
)

func TestBuiltInCloudProviderRuntimeMetadataZeroShadowFields(t *testing.T) {
	entries, err := fs.ReadDir(runtimecatalog.CloudProvidersFS, "cloud")
	if err != nil {
		t.Fatalf("read cloud fs: %v", err)
	}
	if len(entries) == 0 {
		t.Fatal("expected built-in cloud YAML files")
	}

	type strictRuntimeEnvelope struct {
		Runtime *CloudProviderRuntimeMetadata `yaml:"runtime"`
	}

	count := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".yaml") {
			continue
		}
		count++
		raw, err := fs.ReadFile(runtimecatalog.CloudProvidersFS, path.Join("cloud", entry.Name()))
		if err != nil {
			t.Fatalf("read %s: %v", entry.Name(), err)
		}
		var rawDoc map[string]any
		if err := yaml.Unmarshal(raw, &rawDoc); err != nil {
			t.Fatalf("unmarshal %s: %v", entry.Name(), err)
		}
		runtimeSection, ok := rawDoc["runtime"]
		if !ok || runtimeSection == nil {
			t.Fatalf("%s missing runtime block", entry.Name())
		}
		runtimeBytes, err := yaml.Marshal(map[string]any{"runtime": runtimeSection})
		if err != nil {
			t.Fatalf("marshal runtime block %s: %v", entry.Name(), err)
		}
		dec := yaml.NewDecoder(bytes.NewReader(runtimeBytes))
		dec.KnownFields(true)
		var strict strictRuntimeEnvelope
		if err := dec.Decode(&strict); err != nil {
			t.Fatalf("%s runtime block has unparsed shadow field or schema error: %v", entry.Name(), err)
		}
		if strict.Runtime == nil {
			t.Fatalf("%s decoded nil runtime metadata", entry.Name())
		}
		if strict.Runtime.RuntimePlane != "remote" {
			t.Fatalf("%s runtime_plane = %q, want remote", entry.Name(), strict.Runtime.RuntimePlane)
		}
		if strict.Runtime.Auth == nil {
			t.Fatalf("%s missing runtime.auth", entry.Name())
		}
		if strict.Runtime.ConnectorFeatures == nil {
			t.Fatalf("%s missing runtime.connector_features", entry.Name())
		}
		if strict.Runtime.Discovery == nil {
			t.Fatalf("%s missing runtime.discovery", entry.Name())
		}
		if len(strict.Runtime.Dialects) == 0 {
			t.Fatalf("%s missing runtime.dialects", entry.Name())
		}
	}

	all, err := BuiltInCloudProviderRuntimeMetadata()
	if err != nil {
		t.Fatalf("BuiltInCloudProviderRuntimeMetadata: %v", err)
	}
	if len(all) != count {
		t.Fatalf("BuiltInCloudProviderRuntimeMetadata returned %d providers, want %d", len(all), count)
	}

	openai, ok := LookupBuiltInCloudProviderRuntime("openai")
	if !ok {
		t.Fatal("expected openai runtime metadata")
	}
	if openai.DefaultEndpoint != "https://api.openai.com/v1" || openai.RequiresExplicitEndpoint {
		t.Fatalf("unexpected openai endpoint policy: %+v", openai)
	}
	if openai.ConnectorFeatures == nil || !openai.ConnectorFeatures.SVGAuthor {
		t.Fatalf("expected openai svg_author=true, got %+v", openai.ConnectorFeatures)
	}
	if openai.Discovery == nil || openai.Discovery.Transport != "openai_models" {
		t.Fatalf("unexpected openai discovery: %+v", openai.Discovery)
	}

	dashscope, ok := LookupBuiltInCloudProviderRuntime("dashscope")
	if !ok {
		t.Fatal("expected dashscope runtime metadata")
	}
	if dashscope.ConnectorFeatures == nil || !dashscope.ConnectorFeatures.OSSMediaStorage {
		t.Fatalf("expected dashscope oss_media_storage=true, got %+v", dashscope.ConnectorFeatures)
	}

	bedrock, ok := LookupBuiltInCloudProviderRuntime("bedrock")
	if !ok {
		t.Fatal("expected bedrock runtime metadata")
	}
	if _, hasEmbed := bedrock.Dialects["text.embed"]; hasEmbed {
		t.Fatalf("bedrock should not advertise unimplemented text.embed dialect: %+v", bedrock.Dialects)
	}

	resolver, err := NewResolver(ResolverConfig{})
	if err != nil {
		t.Fatalf("NewResolver: %v", err)
	}
	argon, err := resolver.ResolveModelEntry("gemini", "gemini-4-argon")
	if err != nil {
		t.Fatalf("ResolveModelEntry(gemini-4-argon): %v", err)
	}
	if argon.WireDialectOverrides["text.generate"] != "gemini.interactions" {
		t.Fatalf("gemini-4-argon wire_dialect_overrides = %+v, want gemini.interactions", argon.WireDialectOverrides)
	}
	claudeBedrock, err := resolver.ResolveModelEntry("bedrock", "anthropic.claude-sonnet-5-5")
	if err != nil {
		t.Fatalf("ResolveModelEntry(bedrock claude-sonnet-5-5): %v", err)
	}
	if claudeBedrock.WireDialectOverrides["text.generate"] != "anthropic.messages" {
		t.Fatalf("bedrock claude wire_dialect_overrides = %+v, want anthropic.messages", claudeBedrock.WireDialectOverrides)
	}
	gptBedrock, err := resolver.ResolveModelEntry("bedrock", "openai.gpt-6-astra")
	if err != nil {
		t.Fatalf("ResolveModelEntry(bedrock gpt-6-astra): %v", err)
	}
	if gptBedrock.WireDialectOverrides["text.generate"] != "openai.responses" {
		t.Fatalf("bedrock openai wire_dialect_overrides = %+v, want openai.responses", gptBedrock.WireDialectOverrides)
	}
	if _, err := resolver.ResolveModelEntry("stepfun", "step-2x-large"); err == nil {
		t.Fatal("unimplemented stepfun image.generate model step-2x-large should be removed")
	}
	if _, err := resolver.ResolveModelEntry("elevenlabs", "scribe_v2"); err == nil {
		t.Fatal("unimplemented elevenlabs audio.transcribe model scribe_v2 should be removed")
	}
}
