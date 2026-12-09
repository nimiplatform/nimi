package connector

import (
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
)

func TestAzureDeploymentBindingsAreOwnedAtomicAndModelScoped(t *testing.T) {
	s := newTestService(t)
	ctx := userContext("user-1")
	created, err := s.CreateConnector(ctx, &runtimev1.CreateConnectorRequest{Provider: "azure", Endpoint: "https://tenant.example", ApiKey: "original-key"})
	if err != nil {
		t.Fatal(err)
	}
	id := created.Connector.ConnectorId
	if created.Connector.Endpoint != "https://tenant.example/openai/v1" {
		t.Fatal("resource endpoint not normalized")
	}
	models := func() map[string]*runtimev1.ConnectorModelDescriptor {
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
	before := models()
	if before["gpt-6.1-sol"] == nil {
		t.Fatal("current Azure model absent")
	}
	target := &runtimev1.CloudModelTarget{
		Provider:     "azure",
		ModelId:      "gpt-6.1-sol",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	}
	if _, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, target); err == nil {
		t.Fatal("unconfigured deployment selectable")
	}
	bind := func(model, name string) *runtimev1.ConnectorAzureDeployment {
		return &runtimev1.ConnectorAzureDeployment{ProviderModelId: model, DeploymentName: name}
	}
	update := func(entries ...*runtimev1.ConnectorAzureDeployment) (*runtimev1.UpdateConnectorResponse, error) {
		return s.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{ConnectorId: id, AzureDeployments: &runtimev1.ConnectorAzureDeployments{Deployments: entries}})
	}
	for _, entries := range [][]*runtimev1.ConnectorAzureDeployment{
		{bind("", "deployment")}, {bind("gpt-6.1-sol", "")}, {bind("gpt-6.1-sol", " x")}, {bind("gpt-6.1-sol", "x\n")}, {bind("gpt-6.1-sol", strings.Repeat("x", 257))},
		{bind("gpt-6.1-sol", "one"), bind("gpt-6.1-sol", "two")}, {bind("gpt-6.1-sol", "same"), bind("gpt-6.1-terra", "same")},
	} {
		if _, err := update(entries...); err == nil {
			t.Fatal("invalid binding accepted")
		}
	}
	// Unlisted Day-0 model deployment is admitted without static catalog lock.
	if _, err := update(bind("day0-custom-model", "day0-deployment")); err != nil {
		t.Fatalf("unlisted azure deployment rejected: %v", err)
	}
	first, err := update(bind("gpt-6.1-sol", "writing-prod"))
	if err != nil {
		t.Fatal(err)
	}
	if first.Connector.GetAzureDeployments().GetDeployments()[0].GetDeploymentName() != "writing-prod" {
		t.Fatal("binding not projected")
	}
	resolved, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, target)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.AzureDeployment != "writing-prod" {
		t.Fatalf("AzureDeployment = %q, want writing-prod", resolved.AzureDeployment)
	}
	// Explicit target.provider_binding_id is preferred over connector binding table even for unlisted DIRECT targets.
	directResolved, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, &runtimev1.CloudModelTarget{
		Provider:          "azure",
		ModelId:           "gpt-7-direct",
		TargetSource:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
		ProviderBindingId: "direct-deployment",
	})
	if err != nil || directResolved.AzureDeployment != "direct-deployment" {
		t.Fatalf("direct azure provider_binding_id = %+v err=%v", directResolved, err)
	}
	captured, custody, err := s.store.CaptureCredentialCustody(id, "azure-original-job")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := update(bind("gpt-6.1-sol", "writing-prod"), bind("gpt-6.1-terra", "vision-prod")); err != nil {
		t.Fatal(err)
	}
	if _, err := ValidateAIConfigCloudSelection(s.store, s.modelCatalogResolver(), "user-1", "text.generate", id, target); err != nil {
		t.Fatalf("unrelated binding invalidated selection: %v", err)
	}
	if _, err := s.UpdateConnector(ctx, &runtimev1.UpdateConnectorRequest{ConnectorId: id, ApiKey: proto.String("replacement-key")}); err != nil {
		t.Fatal(err)
	}
	removed, err := update()
	if err != nil || removed.Connector.AzureDeployments != nil {
		t.Fatal(removed, err)
	}
	if AzureDeploymentForModel(captured.AzureDeployments, "gpt-6.1-sol") != "writing-prod" {
		t.Fatal("captured binding changed")
	}
	secret, err := s.store.LoadCredentialCustody(custody)
	credential, resolveErr := ResolveCredential(captured, secret)
	if err != nil || resolveErr != nil || credential.APIKey != "original-key" {
		t.Fatal("captured credential changed")
	}
	if _, err := s.UpdateConnector(userContext("another-account"), &runtimev1.UpdateConnectorRequest{ConnectorId: id, AzureDeployments: &runtimev1.ConnectorAzureDeployments{}}); err == nil {
		t.Fatal("foreign mutation accepted")
	}
}
