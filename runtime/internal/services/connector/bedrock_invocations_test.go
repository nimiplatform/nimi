package connector

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"testing"
)

func TestBedrockInvocationBindingsAreExplicitOwnedAndCaptured(t *testing.T) {
	s, ctx := newTestService(t), userContext("user-1")
	created, err := s.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "bedrock", Endpoint: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1", ApiKey: "test-key"})
	if err != nil {
		t.Fatal(err)
	}
	id := created.Connector.ConnectorId
	if created.Connector.Endpoint != "https://bedrock-runtime.us-east-1.amazonaws.com" {
		t.Fatal(created.Connector.Endpoint)
	}
	const model = "anthropic.claude-sonnet-5-5"
	list := func() map[string]*runtimev1.ConnectorModelDescriptor {
		t.Helper()
		r, err := s.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{ConnectorId: id})
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]*runtimev1.ConnectorModelDescriptor{}
		for _, m := range r.Models {
			out[m.ProviderModelId] = m
		}
		return out
	}
	before := list()
	if before[model] == nil {
		t.Fatalf("expected %s in catalog models", model)
	}
	target := &runtimev1.CloudModelTarget{
		Provider:     "bedrock",
		ModelId:      model,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	}
	if _, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, target); err == nil {
		t.Fatal("unconfigured target selected")
	}
	update := func(invocation string) (*runtimev1.UpdateConnectorResponse, error) {
		return s.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{ConnectorId: id, BedrockInvocations: &runtimev1.ConnectorBedrockInvocations{Invocations: []*runtimev1.ConnectorBedrockInvocation{{ProviderModelId: model, InvocationModelId: invocation}}}})
	}
	for _, bad := range []string{"", " global." + model, "global." + model + " ", "bad/../traversal", "us." + model + "?x=1"} {
		if _, err := update(bad); err == nil {
			t.Fatal("bad invocation admitted", bad)
		}
	}
	// Day-0 unlisted model invocation and ARN inference profiles are admitted by syntax without static catalog lock.
	if _, err := s.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{
		ConnectorId: id,
		BedrockInvocations: &runtimev1.ConnectorBedrockInvocations{
			Invocations: []*runtimev1.ConnectorBedrockInvocation{
				{ProviderModelId: "anthropic.claude-next-gen-v1:0", InvocationModelId: "arn:aws:bedrock:us-east-1:123:inference-profile/example"},
			},
		},
	}); err != nil {
		t.Fatalf("day-0 unlisted bedrock invocation rejected: %v", err)
	}
	if _, err := update("us." + model); err != nil {
		t.Fatal(err)
	}
	resolved, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, target)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.BedrockInvocation != "us."+model {
		t.Fatalf("BedrockInvocation = %q, want %q", resolved.BedrockInvocation, "us."+model)
	}
	// Explicit target.provider_binding_id is preferred over connector invocation map even for DIRECT unlisted targets.
	directResolved, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, &runtimev1.CloudModelTarget{
		Provider:          "bedrock",
		ModelId:           "anthropic.claude-next-gen-v1:0",
		TargetSource:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		ProviderBindingId: "us.anthropic.claude-next-gen-v1:0",
	})
	if err != nil || directResolved.BedrockInvocation != "us.anthropic.claude-next-gen-v1:0" {
		t.Fatalf("direct bedrock invocation = %+v err=%v", directResolved, err)
	}
	captured, _, err := s.store.CaptureCredentialCustody(id, "bedrock-original")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := update("global." + model); err != nil {
		t.Fatal(err)
	}
	if BedrockInvocationForModel(captured.BedrockInvocations, model) != "us."+model {
		t.Fatal("captured work retargeted")
	}
	empty := &runtimev1.UpdateConnectorRequest{ConnectorId: id, BedrockInvocations: &runtimev1.ConnectorBedrockInvocations{}}
	if _, err := s.UpdateConnector(userContext("foreign"), empty); err == nil {
		t.Fatal("foreign owner changed binding")
	}
	cleared, err := s.UpdateConnector(ctx, empty)
	if err != nil || cleared.Connector.BedrockInvocations != nil {
		t.Fatal("explicit clear failed", err)
	}
}
