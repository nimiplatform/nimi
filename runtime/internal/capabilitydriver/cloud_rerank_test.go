package capabilitydriver

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestResolveCloudRerankTargetAcceptsCatalogModelsWithoutSingleModelHardcode(t *testing.T) {
	for _, tc := range []struct {
		provider string
		model    string
		wantOK   bool
	}{
		{"cohere", "rerank-v5.0-pro", true},
		{"cohere", "rerank-v4.0-fast", true},
		{"dashscope", "qwen3-vl-rerank", true},
		{"dashscope", "gte-rerank-v2", true},
		{"unknown-provider", "rerank-v1", false},
		{"cohere", "", false},
	} {
		impl := &runtimev1.CapabilityImplementationIdentity{
			ImplementationId: tc.provider,
			DriverId:         "nimillm",
			DriverDialect:    tc.provider,
		}
		raw, err := structpb.NewStruct(map[string]any{
			"provider":             tc.provider,
			"providerModelId":      tc.model,
			"remoteModelCatalogId": "catalog-" + tc.model,
		})
		if err != nil {
			t.Fatal(err)
		}
		target, err := ResolveCloudRerankTarget(impl, raw, nil)
		if tc.wantOK {
			if err != nil || target.Provider() != tc.provider || target.ProviderModelID() != tc.model {
				t.Fatalf("%s/%s: target=%+v err=%v", tc.provider, tc.model, target, err)
			}
		} else if err == nil {
			t.Fatalf("%s/%s unexpectedly admitted: %+v", tc.provider, tc.model, target)
		}
	}
}
