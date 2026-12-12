package aiconfig

import (
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestCanonicalizeLocalIntentOrdersCapabilitiesAndFeatures(t *testing.T) {
	config := &runtimev1.AIConfig{
		Owner: appOwner("app.example"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			localIntent(t, "text.generate", []string{"input.audio", "input.image"}, map[string]any{
				"temperature":   0.7,
				"maxTokens":     512,
				"ghostMode":     false,
				"modelingStyle": "concise",
			}),
			localIntent(t, "image.generate", []string{"input.mask", "input.image"}, nil),
		},
	}

	canonical, err := Canonicalize(config)
	if err != nil {
		t.Fatalf("Canonicalize: %v", err)
	}
	if got := canonical.GetCapabilities()[0].GetCapabilityContract(); got != "image.generate" {
		t.Fatalf("first capability = %q, want image.generate", got)
	}
	features := canonical.GetCapabilities()[0].GetRequiredFeatures()
	if len(features) != 2 || features[0] != "input.image" || features[1] != "input.mask" {
		t.Fatalf("features not canonical: %v", features)
	}
	if config.GetCapabilities()[0].GetCapabilityContract() != "text.generate" {
		t.Fatal("Canonicalize mutated input capability ordering")
	}
}

func TestCanonicalizeAcceptsEmptyCapabilitiesAndRuntimeLocalAgentSubsystemSingleton(t *testing.T) {
	if _, err := Canonicalize(&runtimev1.AIConfig{
		Owner: &runtimev1.AIConfigOwner{
			Owner: &runtimev1.AIConfigOwner_RuntimeLocalAgentSubsystem{RuntimeLocalAgentSubsystem: &runtimev1.AIConfigRuntimeLocalAgentSubsystemOwner{}},
		},
	}); err != nil {
		t.Fatalf("empty shared LocalAgent config: %v", err)
	}
	_, err := Canonicalize(&runtimev1.AIConfig{
		Owner: &runtimev1.AIConfigOwner{
			Owner: &runtimev1.AIConfigOwner_App{App: &runtimev1.AIConfigAppOwner{AppId: " local-agent-1"}},
		},
	})
	if err == nil || !strings.Contains(err.Error(), "canonical text") {
		t.Fatalf("expected non-canonical App owner rejection, got %v", err)
	}
	_, err = Canonicalize(&runtimev1.AIConfig{Owner: &runtimev1.AIConfigOwner{}})
	if err == nil || !strings.Contains(err.Error(), "owner kind") {
		t.Fatalf("expected absent owner discriminator rejection, got %v", err)
	}
}

func TestCanonicalizeEnforcesLocalCloudStructure(t *testing.T) {
	validCloud := cloudIntent(t, "image.generate")
	validCloud.GetCloud().Target = &runtimev1.CloudModelTarget{
		Provider:     "provider-a",
		ModelId:      "/projects/p/locations/us/publishers/provider-a/models/image-1",
		WireDialect:  "openai.images",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	}
	if _, err := Canonicalize(&runtimev1.AIConfig{Owner: appOwner("app.cloud"), Capabilities: []*runtimev1.AIConfigCapabilityIntent{validCloud}}); err != nil {
		t.Fatalf("valid Cloud intent: %v", err)
	}
	validDefaultPath := localIntent(t, "text.generate", nil, map[string]any{"helpCommand": "/help"})
	if _, err := Canonicalize(&runtimev1.AIConfig{Owner: appOwner("app.help"), Capabilities: []*runtimev1.AIConfigCapabilityIntent{validDefaultPath}}); err != nil {
		t.Fatalf("portable default beginning with slash: %v", err)
	}

	missingRoute := localIntent(t, "image.generate", nil, nil)
	missingRoute.Route = nil
	assertCanonicalizeFails(t, missingRoute, "route must be Local, Cloud, or External")

	cloudWithoutTarget := cloudIntent(t, "image.generate")
	cloudWithoutTarget.GetCloud().Target = nil
	assertCanonicalizeFails(t, cloudWithoutTarget, "Cloud target is required")

	cloudWithURLModel := cloudIntent(t, "image.generate")
	cloudWithURLModel.GetCloud().Target.ModelId = "https://example.invalid/model"
	assertCanonicalizeFails(t, cloudWithURLModel, "not permitted")

	cloudWithUnspecifiedSource := cloudIntent(t, "image.generate")
	cloudWithUnspecifiedSource.GetCloud().Target.TargetSource = runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_UNSPECIFIED
	assertCanonicalizeFails(t, cloudWithUnspecifiedSource, "target.target_source")

	cloudWithEmptyDialect := cloudIntent(t, "image.generate")
	cloudWithEmptyDialect.GetCloud().Target.WireDialect = ""
	if _, err := Canonicalize(&runtimev1.AIConfig{Owner: appOwner("app.cloud.default"), Capabilities: []*runtimev1.AIConfigCapabilityIntent{cloudWithEmptyDialect}}); err != nil {
		t.Fatalf("empty wire_dialect should be allowed before save-time freeze: %v", err)
	}
}

func TestCanonicalizeRejectsRemovedConnectorGrantWireField(t *testing.T) {
	capability := cloudIntent(t, "image.generate")
	unknown := protowire.AppendTag(nil, 3, protowire.BytesType)
	unknown = protowire.AppendString(unknown, "removed-grant")
	capability.GetCloud().ProtoReflect().SetUnknown(unknown)

	assertCanonicalizeFails(t, capability, "unknown wire fields")
}

func TestCanonicalizeRejectsRemovedLocalLoadoutWireField(t *testing.T) {
	capability := localIntent(t, "text.generate", nil, nil)
	unknown := protowire.AppendTag(nil, 1, protowire.BytesType)
	unknown = protowire.AppendString(unknown, "removed-loadout")
	capability.GetLocal().ProtoReflect().SetUnknown(unknown)

	assertCanonicalizeFails(t, capability, "Local intent contains unknown wire fields")
}

func TestCanonicalizeExternalIntentStructure(t *testing.T) {
	validComfy := externalIntent(t, "image.generate", "exec-comfy-local", "target-sdxl-portrait", []string{"input.image"})
	validOllamaChat := externalIntent(t, "text.generate", "exec-ollama-lan", "qwen3:8b", nil)
	validOllamaEmbed := externalIntent(t, "text.embed", "exec-ollama-lan", "nomic-embed-text:latest", nil)
	canonical, err := Canonicalize(&runtimev1.AIConfig{
		Owner: appOwner("app.external"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			validOllamaChat,
			validComfy,
			validOllamaEmbed,
		},
	})
	if err != nil {
		t.Fatalf("valid External intents: %v", err)
	}
	if len(canonical.GetCapabilities()) != 3 {
		t.Fatalf("capabilities count = %d, want 3", len(canonical.GetCapabilities()))
	}
	if got := canonical.GetCapabilities()[0].GetExternal(); got == nil || got.GetExecutorRef() != "exec-comfy-local" || got.GetTargetRef() != "target-sdxl-portrait" {
		t.Fatalf("unexpected canonical external intent: %+v", got)
	}

	if err := validateExternalIntent(nil); err == nil || !strings.Contains(err.Error(), "External intent is required") {
		t.Fatalf("validateExternalIntent(nil) = %v, want External intent is required", err)
	}
	assertCanonicalizeFails(t, &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		Route:              &runtimev1.AIConfigCapabilityIntent_External{External: nil},
	}, "executor_ref must be non-empty canonical text")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", "", "target-1", nil), "executor_ref must be non-empty canonical text")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", " exec-1", "target-1", nil), "executor_ref must be non-empty canonical text")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", "exec-1", "", nil), "target_ref must be non-empty canonical text")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", "exec-1", "target-1 ", nil), "target_ref must be non-empty canonical text")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", "http://127.0.0.1:8188", "target-1", nil), "must not contain URL destinations")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", "exec-1", "https://cloud.comfy.org/wf", nil), "must not contain URL destinations")
	assertCanonicalizeFails(t, externalIntent(t, "image.generate", "file:///tmp/exec", "target-1", nil), "machine-private value")
	assertCanonicalizeFails(t, localIntent(t, "image.generate", nil, map[string]any{"executorRef": "exec-1"}), "canonical AIConfig")

	withUnknown := externalIntent(t, "image.generate", "exec-1", "target-1", nil)
	unknown := protowire.AppendTag(nil, 3, protowire.BytesType)
	unknown = protowire.AppendString(unknown, "unadmitted-revision")
	withUnknown.GetExternal().ProtoReflect().SetUnknown(unknown)
	assertCanonicalizeFails(t, withUnknown, "External intent contains unknown wire fields")
}

func TestCanonicalizeRejectsDuplicateAndForbiddenLocalTruth(t *testing.T) {
	assertCanonicalizeFails(t, localIntent(t, "text.generate.vision", nil, nil), "canonical capability catalog")
	assertCanonicalizeFails(t, localIntent(t, "TEXT.GENERATE", nil, nil), "canonical capability catalog")
	duplicateFeature := localIntent(t, "text.generate", []string{"input.image", "input.image"}, nil)
	assertCanonicalizeFails(t, duplicateFeature, "duplicate required_feature")
	qualifiedFeature := localIntent(t, "text.generate", []string{"text.generate.input.image"}, nil)
	assertCanonicalizeFails(t, qualifiedFeature, "must be contract-local")
	mismatchedFeature := localIntent(t, "video.generate", []string{"input.mask"}, nil)
	assertCanonicalizeFails(t, mismatchedFeature, "standardized feature vocabulary")
	unknownFeature := localIntent(t, "text.generate", []string{"provider.magic"}, nil)
	assertCanonicalizeFails(t, unknownFeature, "standardized feature vocabulary")

	for name, testCase := range map[string]struct {
		defaults map[string]any
		contains string
	}{
		"nested model":     {defaults: map[string]any{"advanced": map[string]any{"model_id": "gemma.gguf"}}, contains: "canonical AIConfig"},
		"companion model":  {defaults: map[string]any{"main_model": "gemma.gguf"}, contains: "canonical AIConfig"},
		"account identity": {defaults: map[string]any{"advanced": map[string]any{"account_id": "account-a"}}, contains: "canonical AIConfig"},
		"asset ref":        {defaults: map[string]any{"source": "local-asset:asset-1"}, contains: "machine-private value"},
		"file URI":         {defaults: map[string]any{"source": "file:///models/gemma.gguf"}, contains: "machine-private value"},
		"secret":           {defaults: map[string]any{"advanced": map[string]any{"apiKey": "secret"}}, contains: "canonical AIConfig"},
		"secret alias":     {defaults: map[string]any{"advanced": map[string]any{"clientSecret": "secret"}}, contains: "canonical AIConfig"},
		"implementation":   {defaults: map[string]any{"implementationId": "local.llama"}, contains: "canonical AIConfig"},
		"target":           {defaults: map[string]any{"targetRef": "runtime-private"}, contains: "canonical AIConfig"},
		"probe":            {defaults: map[string]any{"probeResult": "ok"}, contains: "canonical AIConfig"},
		"warm":             {defaults: map[string]any{"warm": true}, contains: "canonical AIConfig"},
	} {
		t.Run(name, func(t *testing.T) {
			assertCanonicalizeFails(t, localIntent(t, "text.generate", nil, testCase.defaults), testCase.contains)
		})
	}
}

func assertCanonicalizeFails(t *testing.T, capability *runtimev1.AIConfigCapabilityIntent, contains string) {
	t.Helper()
	_, err := Canonicalize(&runtimev1.AIConfig{
		Owner:        appOwner("app.invalid"),
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{capability},
	})
	if err == nil || !strings.Contains(err.Error(), contains) {
		t.Fatalf("expected error containing %q, got %v", contains, err)
	}
}

func appOwner(id string) *runtimev1.AIConfigOwner {
	return &runtimev1.AIConfigOwner{Owner: &runtimev1.AIConfigOwner_App{App: &runtimev1.AIConfigAppOwner{AppId: id}}}
}

func localIntent(t *testing.T, contract string, features []string, defaults map[string]any) *runtimev1.AIConfigCapabilityIntent {
	t.Helper()
	return &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		RequiredFeatures:   features,
		Defaults:           mustStruct(t, defaults),
		Route:              &runtimev1.AIConfigCapabilityIntent_Local{Local: &runtimev1.AIConfigLocalIntent{}},
	}
}

func cloudIntent(t *testing.T, contract string) *runtimev1.AIConfigCapabilityIntent {
	t.Helper()
	return &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: "connector:provider-a",
			Target: &runtimev1.CloudModelTarget{
				Provider:     "provider-a",
				ModelId:      "image-1",
				WireDialect:  "openai.images",
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
			},
		}},
	}
}

func externalIntent(t *testing.T, contract, executorRef, targetRef string, features []string) *runtimev1.AIConfigCapabilityIntent {
	t.Helper()
	return &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		RequiredFeatures:   features,
		Route: &runtimev1.AIConfigCapabilityIntent_External{External: &runtimev1.AIConfigExternalIntent{
			ExecutorRef: executorRef,
			TargetRef:   targetRef,
		}},
	}
}

func mustStruct(t *testing.T, value map[string]any) *structpb.Struct {
	t.Helper()
	if value == nil {
		return nil
	}
	result, err := structpb.NewStruct(value)
	if err != nil {
		t.Fatalf("structpb.NewStruct: %v", err)
	}
	return result
}

func TestReasoningDefaultOnlyValidatesSlotSyntax(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value any
		valid bool
	}{
		{"off", map[string]any{"activation": "disabled"}, true},
		{"on", map[string]any{"activation": "required"}, true},
		{"adaptive", map[string]any{"activation": "adaptive", "effort": "model_default"}, true},
		{"maximum", map[string]any{"activation": "required", "effort": "maximum"}, true},
		{"off with level", map[string]any{"activation": "disabled", "effort": "low"}, false},
		{"no activation", map[string]any{"effort": "low"}, false},
		{"wire level", map[string]any{"activation": "required", "effort": "max"}, false},
		{"wrong type", map[string]any{"activation": "adaptive", "effort": true}, false},
		{"presentation", map[string]any{"activation": "adaptive", "presentation": "summary"}, false},
		{"budget", map[string]any{"activation": "required", "exact_budget_tokens": 1}, false},
		{"replay", map[string]any{"activation": "required", "replay": "no"}, false},
		{"unsupported activation", map[string]any{"activation": "on"}, false},
		{"null", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			config := &runtimev1.AIConfig{Owner: appOwner("app.test"), Capabilities: []*runtimev1.AIConfigCapabilityIntent{
				localIntent(t, "text.generate", nil, map[string]any{"reasoning": tc.value}),
			}}
			_, err := Canonicalize(config)
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v err=%v", tc.valid, err)
			}
			if tc.valid {
				config.Capabilities[0].CapabilityContract = "image.generate"
				if _, err := Canonicalize(config); err == nil {
					t.Fatal("reasoning accepted on an image slot")
				}
			}
		})
	}
}
