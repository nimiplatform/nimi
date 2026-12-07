package connector

import (
	"context"
	"sort"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func (s *Service) ListProviderCatalog(_ context.Context, _ *runtimev1.ListProviderCatalogRequest) (*runtimev1.ListProviderCatalogResponse, error) {
	providers := make([]string, 0, len(ProviderCatalog))
	for provider := range ProviderCatalog {
		providers = append(providers, provider)
	}
	sort.Strings(providers)

	entries := make([]*runtimev1.ProviderCatalogEntry, 0, len(providers))
	for _, provider := range providers {
		entry := ProviderCatalog[provider]
		cap := ProviderCapabilities[provider]
		policy, _ := ProviderDialectPolicyFor(provider)
		defaultDialects, selectableDialects := ProviderDialectProjections(provider, nil)
		entries = append(entries, &runtimev1.ProviderCatalogEntry{
			Provider:                       provider,
			DefaultEndpoint:                entry.DefaultEndpoint,
			RequiresExplicitEndpoint:       entry.RequiresExplicitEndpoint,
			RuntimePlane:                   cap.RuntimePlane,
			ExecutionModule:                cap.ExecutionModule,
			ManagedSupported:               cap.ManagedSupported,
			InlineSupported:                cap.InlineSupported,
			SupportsOssMediaStorage:        policy.ConnectorFeatures.OSSMediaStorage,
			SupportsSvgAuthor:              policy.ConnectorFeatures.SVGAuthor,
			SupportsAzureDeployments:       policy.ConnectorFeatures.AzureDeployments,
			SupportsBedrockInvocations:     policy.ConnectorFeatures.BedrockInvocations,
			DefaultWireDialectByCapability: defaultDialects,
			SelectableDialects:             selectableDialects,
			SupportsLiveDiscovery:          policy.SupportsLiveDiscovery,
			SupportsDirectModelId:          policy.SupportsDirectModelID,
		})
	}
	return &runtimev1.ListProviderCatalogResponse{Providers: entries}, nil
}

func (s *Service) ListModelCatalogProviders(_ context.Context, _ *runtimev1.ListModelCatalogProvidersRequest) (*runtimev1.ListModelCatalogProvidersResponse, error) {
	modelCatalog := s.modelCatalogResolver()
	if modelCatalog == nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
	}

	records := modelCatalog.ListProviders()
	entries := make([]*runtimev1.ModelCatalogProviderEntry, 0, len(records))
	for _, record := range records {
		entries = append(entries, modelCatalogProviderEntryFromRecord(record))
	}
	return &runtimev1.ListModelCatalogProvidersResponse{Providers: entries}, nil
}
