package ai

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/metadata"
)

type managedCloudScenarioTestFixture struct {
	service          *Service
	connectorService *connector.Service
	context          context.Context
	connectorID      string
	descriptor       *runtimev1.ConnectorModelDescriptor
	targetRef        *runtimeidentity.Target
}

func cloudScenarioTargetRef(connectorID string, _ string, providerModelID string, provider string) *runtimeidentity.Target {
	return &runtimeidentity.Target{Cloud: &runtimeidentity.CloudTarget{
		ConnectorID:     connectorID,
		ProviderModelID: providerModelID,
		Provider:        provider,
	}}
}

func cloudScenarioTargetRefForDescriptor(connectorID string, descriptor *runtimev1.ConnectorModelDescriptor) *runtimeidentity.Target {
	return cloudScenarioTargetRef(
		connectorID,
		"",
		descriptor.GetProviderModelId(),
		descriptor.GetProvider(),
	)
}

func cloudModelTargetForDescriptor(descriptor *runtimev1.ConnectorModelDescriptor, capabilityContract string) *runtimev1.CloudModelTarget {
	if descriptor == nil {
		return nil
	}
	source := descriptor.GetTargetSource()
	if source == runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_UNSPECIFIED {
		source = runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG
	}
	dialect := descriptor.GetDefaultWireDialectByCapability()[capabilityContract]
	if dialect == "" && capabilityContract != "" {
		if resolved, ok := connector.ResolveProviderWireDialect(descriptor.GetProvider(), capabilityContract, ""); ok {
			dialect = resolved
		}
	}
	return &runtimev1.CloudModelTarget{
		Provider:     descriptor.GetProvider(),
		ModelId:      descriptor.GetProviderModelId(),
		WireDialect:  dialect,
		TargetSource: source,
	}
}

func cloudModelTarget(provider string, modelID string, capabilityContract string) *runtimev1.CloudModelTarget {
	dialect := ""
	if capabilityContract != "" {
		if resolved, ok := connector.ResolveProviderWireDialect(provider, capabilityContract, ""); ok {
			dialect = resolved
		}
	}
	return &runtimev1.CloudModelTarget{
		Provider:     provider,
		ModelId:      modelID,
		WireDialect:  dialect,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	}
}

func mediaInputArtifact(role runtimev1.MediaInputRole, kind runtimev1.MediaKind, artifactID string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      role,
		MediaKind: kind,
		Ref: &runtimev1.MediaInputRef{
			Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: artifactID},
		},
	}
}

func mediaInputHTTPS(role runtimev1.MediaInputRole, kind runtimev1.MediaKind, rawURL string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      role,
		MediaKind: kind,
		Ref: &runtimev1.MediaInputRef{
			Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: rawURL},
		},
	}
}

func withCloudScenarioTestIntent(ctx context.Context, capabilityContract string, target *runtimeidentity.Target) context.Context {
	var cloud *runtimeidentity.CloudTarget
	if target != nil {
		cloud = target.GetCloud().Clone()
	}
	intent := executionintent.Intent{
		CapabilityContract: capabilityContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
	}
	if cloud != nil {
		intent.ConnectorRef = cloud.ConnectorID
		dialect := cloud.WireDialect
		if dialect == "" {
			if resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{}); err == nil && resolver != nil {
				if detail, _, _, err := resolver.GetModelDetail(cloud.Provider, cloud.ProviderModelID); err == nil {
					if resolved, ok := connector.ResolveCloudModelWireDialect(cloud.Provider, capabilityContract, "", &aicatalog.CatalogModelRecord{
						Model: detail.Model,
					}); ok {
						dialect = resolved
					}
				}
			}
		}
		if dialect == "" {
			if resolved, ok := connector.ResolveProviderWireDialect(cloud.Provider, capabilityContract, ""); ok {
				dialect = resolved
			}
		}
		intent.CloudModelTarget = &runtimev1.CloudModelTarget{
			Provider:          cloud.Provider,
			ModelId:           cloud.ProviderModelID,
			WireDialect:       dialect,
			TargetSource:      runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
			ProviderBindingId: cloud.ProviderBindingID,
		}
	}
	return executionintent.WithIntent(ctx, intent)
}

func withLocalScenarioTestIntent(ctx context.Context, capabilityContract string) context.Context {
	return executionintent.WithIntent(ctx, executionintent.Intent{
		CapabilityContract: capabilityContract,
		LocalLoadoutRef:    "test-loadout:" + capabilityContract,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
	})
}

func newManagedCloudScenarioTestFixture(t *testing.T, providerID string, providerModelID string, endpoint string, cfg Config) managedCloudScenarioTestFixture {
	t.Helper()
	f := newManagedConnectorFixture(t, providerID, endpoint, cfg)
	f.descriptor = connectorModelDescriptorForAITest(t, f.connectorService, f.context, f.connectorID, providerModelID)
	f.targetRef = cloudScenarioTargetRefForDescriptor(f.connectorID, f.descriptor)
	return f
}

func newManagedConnectorFixture(t *testing.T, providerID, endpoint string, cfg Config) managedCloudScenarioTestFixture {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	if cfg.CloudProviders == nil {
		cfg.CloudProviders = map[string]nimillm.ProviderCredentials{}
	}
	creds := cfg.CloudProviders[providerID]
	if strings.TrimSpace(creds.BaseURL) == "" {
		creds.BaseURL = endpoint
	}
	if strings.TrimSpace(creds.APIKey) == "" {
		creds.APIKey = "test-key"
	}
	cfg.CloudProviders[providerID] = creds
	created, err := store.Create(connector.ConnectorRecord{
		ConnectorID: "connector-" + strings.ReplaceAll(providerID, "_", "-") + "-managed",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "user-001",
		Provider:    providerID,
		Endpoint:    endpoint,
		Label:       providerID + " Managed",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, creds.APIKey)
	if err != nil {
		t.Fatalf("create managed connector: %v", err)
	}
	connectorSvc := connector.New(logger, store, nil)
	ctx := authn.WithIdentity(
		metadata.NewIncomingContext(context.Background(), metadata.Pairs("x-nimi-app-id", "nimi.desktop")),
		&authn.Identity{SubjectUserID: "user-001"},
	)
	svc, err := newFromProviderConfig(logger, nil, store, cfg, 8, 2)
	if err != nil {
		t.Fatalf("new managed cloud ai service: %v", err)
	}
	registerScenarioJobDrainCleanup(t, svc)
	return managedCloudScenarioTestFixture{
		service:          svc,
		connectorService: connectorSvc,
		context:          ctx,
		connectorID:      created.ConnectorID,
	}
}

func registerScenarioJobDrainCleanup(t *testing.T, svc *Service) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := svc.DrainRuntimeJobs(ctx); err != nil {
			t.Errorf("drain scenario job workers: %v", err)
		}
	})
}

func connectorModelDescriptorForAITest(
	t *testing.T,
	svc *connector.Service,
	ctx context.Context,
	connectorID string,
	providerModelID string,
) *runtimev1.ConnectorModelDescriptor {
	t.Helper()
	resp, err := svc.ListConnectorModels(ctx, &runtimev1.ListConnectorModelsRequest{
		ConnectorId: connectorID,
		PageSize:    200,
	})
	if err != nil {
		t.Fatalf("ListConnectorModels: %v", err)
	}
	for _, model := range resp.GetModels() {
		if model.GetProviderModelId() == providerModelID {
			return model
		}
	}
	t.Fatalf("provider model %q not found", providerModelID)
	return nil
}

func writeOpenAITTSModelsIfRequested(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path != "/v1/models" && r.URL.Path != "/models" {
		return false
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"data":[{"id":"tts-1"}]}`))
	return true
}

func outputText(output *runtimev1.ScenarioOutput) string {
	if value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_TextGenerate); ok {
		return value.TextGenerate.GetText()
	}
	return ""
}

func outputVectorCount(output *runtimev1.ScenarioOutput) int {
	if value, ok := output.GetOutput().(*runtimev1.ScenarioOutput_TextEmbed); ok {
		return len(value.TextEmbed.GetVectors())
	}
	return 0
}

func deltaArtifactChunk(delta *runtimev1.ScenarioStreamDelta) []byte {
	if value, ok := delta.GetDelta().(*runtimev1.ScenarioStreamDelta_Artifact); ok {
		return value.Artifact.GetChunk()
	}
	return nil
}

func deltaArtifactMimeType(delta *runtimev1.ScenarioStreamDelta) string {
	if value, ok := delta.GetDelta().(*runtimev1.ScenarioStreamDelta_Artifact); ok {
		return value.Artifact.GetMimeType()
	}
	return ""
}

func describeScenarioStreamEvents(events []*runtimev1.StreamScenarioEvent) string {
	parts := make([]string, 0, len(events))
	for _, event := range events {
		if event == nil {
			parts = append(parts, "<nil>")
			continue
		}
		part := event.GetEventType().String()
		if started := event.GetStarted(); started != nil {
			part += ":" + started.GetVoiceOutputMode().String()
		}
		if failed := event.GetFailed(); failed != nil {
			part += ":" + failed.GetReasonCode().String() + ":" + failed.GetActionHint()
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, ",")
}

func seedAudioInputArtifactForTest(
	t *testing.T,
	svc *Service,
	role runtimev1.MediaInputRole,
	head *runtimev1.ScenarioRequestHead,
	registeredSubject string,
	artifactID string,
	mimeType string,
	data []byte,
) *runtimev1.MediaInputItem {
	t.Helper()
	if svc.runtimeArtifacts == nil {
		svc.SetRuntimeArtifactStore(runtimeartifact.NewMemoryStore())
	}
	owner := &runtimeartifact.ArtifactOwner{
		AppID:                head.GetAppId(),
		SubjectUserID:        head.GetSubjectUserId(),
		RegisteredAppSubject: registeredSubject,
	}
	if err := svc.runtimeArtifacts.Put(artifactID, runtimeartifact.ArtifactRecord{
		MimeType: mimeType,
		Owner:    owner,
		Bytes:    data,
	}); err != nil {
		t.Fatalf("seed audio artifact %q: %v", artifactID, err)
	}
	return mediaInputArtifact(role, runtimev1.MediaKind_MEDIA_KIND_AUDIO, artifactID)
}
