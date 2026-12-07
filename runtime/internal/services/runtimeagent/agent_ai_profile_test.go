package runtimeagent

import (
	"bytes"
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aiprofile"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func portableAIProfileJSON() []byte {
	return []byte(`{
		"profileId":"portable-profile",
		"title":"Portable Profile",
		"description":"shared intent only",
		"capabilities":{
			"text.generate":{
				"route":"local",
				"requiredFeatures":["input.image"],
				"defaults":{"temperature":0.7},
				"implementation":{
					"implementationId":"local.llama.cpp",
					"driverId":"nimi.local.llama",
					"driverDialect":"v1",
					"supportedFeatures":["input.image"]
				},
				"driverPortableConfig":{"contextSize":8192},
				"resourceOccurrences":[{"occurrenceId":"main","role":"main"}]
				,"loadout":{"recipeId":"llama.cpp-text-generate","axes":[{"slotId":"model.gguf","contentId":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","expectedHash":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","source":{"repo":"example/Gemma-GGUF","revision":"main","file":"gemma-q8_0.gguf","sizeBytes":1024}}],"options":{"contextSize":8192}}
			},
			"image.generate":{
				"route":"cloud",
				"requiredFeatures":[],
				"supportedFeatures":[],
				"target":{"provider":"provider-a","modelId":"image-1","targetSource":"catalog"}
			}
		},
		"provenance":{"publisher":"example"},
		"license":{"name":"test"},
		"displayMetadata":{"category":"demo"}
	}`)
}

func TestSharedLocalAgentAIProfilePreviewDoesNotPersistAndApplyOverwrites(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")

	preview, err := svc.PreviewSharedLocalAgentAIProfile(ctx, &runtimev1.PreviewSharedLocalAgentAIProfileRequest{
		Context: requestContext, ProfileJson: portableAIProfileJSON(),
	})
	if err != nil {
		t.Fatalf("PreviewSharedLocalAgentAIProfile: %v", err)
	}
	if preview.GetBefore() != nil {
		t.Fatalf("missing current config projected as before: %+v", preview.GetBefore())
	}
	after := preview.GetAfter()
	if after.GetOwner().GetRuntimeLocalAgentSubsystem() == nil || len(after.GetCapabilities()) != 2 {
		t.Fatalf("preview after = %+v", after)
	}
	if _, _, found, err := svc.readSharedLocalAgentAIConfig(ctx, "account-a"); err != nil || found {
		t.Fatalf("preview persisted config: found=%v err=%v", found, err)
	}
	local := after.GetCapabilities()[1]
	if local.GetCapabilityContract() != "text.generate" || local.GetLocal() == nil || local.GetCloud() != nil {
		t.Fatalf("Local profile recommendation was not projected as intent-only: %+v", local)
	}
	cloud := after.GetCapabilities()[0].GetCloud()
	if cloud == nil || cloud.GetTarget().GetProvider() != "provider-a" ||
		cloud.GetTarget().GetModelId() != "image-1" {
		t.Fatalf("Cloud profile recommendation = %+v", cloud)
	}

	applied, err := svc.ApplySharedLocalAgentAIProfile(ctx, &runtimev1.ApplySharedLocalAgentAIProfileRequest{
		Context: requestContext, ProfileJson: portableAIProfileJSON(),
	})
	if err != nil {
		t.Fatalf("ApplySharedLocalAgentAIProfile: %v", err)
	}
	if aiconfig.Hash(applied.GetConfig()) != aiconfig.Hash(after) {
		t.Fatalf("applied config differs from preview: preview=%+v apply=%+v", after, applied.GetConfig())
	}
	stored, _, found, err := svc.readSharedLocalAgentAIConfig(ctx, "account-a")
	if err != nil || found {
		t.Fatalf("non-committing Apply persisted config: found=%v config=%+v err=%v", found, stored, err)
	}
}

func TestImportPortableAIProfileSavesOnlyCatalogDocument(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")

	imported, err := svc.ImportPortableAIProfile(ctx, &runtimev1.ImportPortableAIProfileRequest{
		Context: requestContext, ProfileJson: portableAIProfileJSON(),
	})
	if err != nil {
		t.Fatalf("ImportPortableAIProfile: %v", err)
	}
	if imported.GetProfile().GetProfileId() != "portable-profile" || imported.GetProfile().GetTitle() != "Portable Profile" {
		t.Fatalf("imported profile = %+v", imported.GetProfile())
	}
	if _, _, found, readErr := svc.readSharedLocalAgentAIConfig(ctx, "account-a"); readErr != nil || found {
		t.Fatalf("Import Profile changed AIConfig: found=%v err=%v", found, readErr)
	}

	listed, err := svc.ListPortableAIProfiles(ctx, &runtimev1.ListPortableAIProfilesRequest{Context: requestContext})
	if err != nil {
		t.Fatalf("ListPortableAIProfiles: %v", err)
	}
	if len(listed.GetProfiles()) != 1 || string(listed.GetProfiles()[0].GetProfileJson()) != string(portableAIProfileJSON()) {
		t.Fatalf("portable Profile catalog = %+v", listed.GetProfiles())
	}
}

func TestDeletePortableAIProfileIsAccountScopedAndPreservesAIConfig(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctxA, contextA := sharedAIConfigTestContext("account-a", "nimi.desktop")
	ctxB, contextB := sharedAIConfigTestContext("account-b", "nimi.desktop")
	for _, caller := range []struct {
		ctx            context.Context
		requestContext *runtimev1.AgentRequestContext
	}{{ctxA, contextA}, {ctxB, contextB}} {
		if _, err := svc.ImportPortableAIProfile(caller.ctx, &runtimev1.ImportPortableAIProfileRequest{
			Context: caller.requestContext, ProfileJson: portableAIProfileJSON(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	written, err := svc.OverwriteSharedLocalAgentAIConfig(ctxA, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: contextA, ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("text.generate")},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DeletePortableAIProfile(ctxA, &runtimev1.DeletePortableAIProfileRequest{
		Context: contextB, ProfileId: "portable-profile",
	}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("forged account context: %v", err)
	}
	request := &runtimev1.DeletePortableAIProfileRequest{Context: contextA, ProfileId: "portable-profile"}
	if _, err := svc.DeletePortableAIProfile(ctxA, request); err != nil {
		t.Fatal(err)
	}
	for _, caller := range []struct {
		ctx            context.Context
		requestContext *runtimev1.AgentRequestContext
		count          int
	}{{ctxA, contextA, 0}, {ctxB, contextB, 1}} {
		listed, err := svc.ListPortableAIProfiles(caller.ctx, &runtimev1.ListPortableAIProfilesRequest{Context: caller.requestContext})
		if err != nil || len(listed.GetProfiles()) != caller.count {
			t.Fatalf("account %s catalog = %v, err = %v", caller.requestContext.GetSubjectUserId(), listed, err)
		}
	}
	stored, _, found, err := svc.readSharedLocalAgentAIConfig(ctxA, "account-a")
	if err != nil || !found || aiconfig.Hash(stored) != aiconfig.Hash(written.GetConfig()) {
		t.Fatalf("deletion changed AIConfig: found=%v config=%v err=%v", found, stored, err)
	}
	if _, err := svc.DeletePortableAIProfile(ctxA, request); status.Code(err) != codes.NotFound {
		t.Fatalf("repeated delete: %v", err)
	}
}

func TestDeletePortableAIProfileRejectsInvalidRequests(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	for name, request := range map[string]*runtimev1.DeletePortableAIProfileRequest{
		"nil":             nil,
		"empty id":        {Context: requestContext},
		"blank id":        {Context: requestContext, ProfileId: "  "},
		"missing context": {ProfileId: "portable-profile"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := svc.DeletePortableAIProfile(ctx, request); status.Code(err) != codes.InvalidArgument {
				t.Fatalf("invalid request: %v", err)
			}
		})
	}
}

func TestListPortableAIProfilesIsolatesInvalidStoredSibling(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	store := aiprofile.NewMemoryStore()
	svc.SetAIProfileStore(store)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	if _, err := store.Import(context.Background(), "account-a", &runtimev1.PortableAIProfileRecord{
		ProfileId: "healthy", Title: "Healthy", ProfileJson: []byte(`{"profileId":"healthy","title":"Healthy","capabilities":{"text.generate":{"route":"local"}}}`),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Import(context.Background(), "account-a", &runtimev1.PortableAIProfileRecord{
		ProfileId: "invalid", Title: "Invalid", ProfileJson: []byte(`{"profileId":"invalid","title":"Invalid","capabilities":{"text.generate":{"route":"local","defaults":{"token":"private"}}}}`),
	}); err != nil {
		t.Fatal(err)
	}
	listed, err := svc.ListPortableAIProfiles(ctx, &runtimev1.ListPortableAIProfilesRequest{Context: requestContext})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.GetProfiles()) != 1 || listed.GetProfiles()[0].GetProfileId() != "healthy" {
		t.Fatalf("isolated AIProfile catalog = %+v", listed.GetProfiles())
	}
}

func TestPortableAIProfileMatchesSDKNumberAndTrimSemantics(t *testing.T) {
	config, err := sharedLocalAgentAIConfigFromProfile([]byte(`{
		"profileId":"p",
		"title":"\u0085title",
		"capabilities":{"text.generate":{"route":"local","defaults":{"temperature":1e-4000},"resourceOccurrences":[]}}
	}`))
	if err != nil {
		t.Fatalf("SDK-valid underflow/NEL profile rejected: %v", err)
	}
	if got := config.GetCapabilities()[0].GetDefaults().GetFields()["temperature"].GetNumberValue(); got != 0 {
		t.Fatalf("underflow projection = %v, want JavaScript number zero", got)
	}
	if _, err := sharedLocalAgentAIConfigFromProfile([]byte(`{
		"profileId":"\ufeffp",
		"title":"title",
		"capabilities":{"text.generate":{"route":"local"}}
	}`)); err == nil {
		t.Fatal("ECMAScript-trimmed profileId was accepted")
	}

	raw := bytes.Replace(portableAIProfileJSON(), []byte(`"sizeBytes":1024`), []byte(`"sizeBytes":1e3`), 1)
	if bytes.Equal(raw, portableAIProfileJSON()) {
		t.Fatal("portable profile fixture does not contain sizeBytes")
	}
	if _, err := sharedLocalAgentAIConfigFromProfile(raw); err != nil {
		t.Fatalf("SDK-valid exponent-form sizeBytes rejected: %v", err)
	}
}

func TestSharedLocalAgentAIProfileRejectsSDKInvalidDocumentsFailClosed(t *testing.T) {
	tests := map[string]string{
		"empty":                    ``,
		"non-object":               `[]`,
		"unknown root field":       `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local"}},"extra":true}`,
		"missing capabilities":     `{"profileId":"p","title":"t","capabilities":{}}`,
		"trimmed identity":         `{"profileId":" p","title":"t","capabilities":{"text.generate":{"route":"local"}}}`,
		"portable path":            `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"output":"/tmp/model"}}}}`,
		"UNC path":                 `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"output":"\\\\server\\share"}}}}`,
		"token authority":          `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"token":"private"}}}}`,
		"asset identity":           `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"assetId":"machine-private"}}}}`,
		"unsafe integer":           `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"seed":9007199254740992}}}}`,
		"machine identity":         `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"machineId":"machine-private"}}}}`,
		"device identity":          `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"device_id":"device-private"}}}}`,
		"host identity":            `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","defaults":{"host-id":"host-private"}}}}`,
		"duplicate feature":        `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","requiredFeatures":["vision","vision"]}}}`,
		"unsupported requirement":  `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","requiredFeatures":["vision"],"implementation":{"implementationId":"i","driverId":"d","driverDialect":"v1","supportedFeatures":[]}}}}`,
		"local cloud target":       `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","target":{"provider":"p","modelId":"m","targetSource":"direct"}}}}`,
		"local cloud supported":    `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","supportedFeatures":[]}}}`,
		"local config no impl":     `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","driverPortableConfig":{}}}}`,
		"cloud retired key":        `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","providerModelTarget":{"provider":"p","modelId":"m","targetSource":"direct"}}}}`,
		"cloud retired model id":   `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{"provider":"p","providerModelId":"m","targetSource":"direct"}}}}`,
		"cloud retired catalog":    `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{"provider":"p","modelId":"m","remoteModelCatalogId":"cat-1","targetSource":"catalog"}}}}`,
		"cloud binding id":         `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{"provider":"p","modelId":"m","providerBindingId":"bind-1","targetSource":"direct"}}}}`,
		"cloud missing source":     `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{"provider":"p","modelId":"m"}}}}`,
		"cloud unknown target key": `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{"provider":"p","modelId":"m","targetSource":"direct","extra":"x"}}}}`,
		"cloud local impl":         `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","implementation":{"implementationId":"i","driverId":"d","driverDialect":"v1","supportedFeatures":[]},"target":{"provider":"p","modelId":"m","targetSource":"direct"}}}}`,
		"cloud local config":       `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{"provider":"p","modelId":"m","targetSource":"direct"},"resourceOccurrences":[]}}}`,
		"cloud unsupported feat":   `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","requiredFeatures":["input.image"],"supportedFeatures":[],"target":{"provider":"p","modelId":"m","targetSource":"direct"}}}}`,
		"drive absolute source":    `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local","implementation":{"implementationId":"i","driverId":"d","driverDialect":"v1","supportedFeatures":[]},"loadout":{"recipeId":"r","axes":[{"slotId":"model","contentId":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","expectedHash":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","source":{"repo":"example/repo","revision":"main","file":"C:/private.gguf"}}],"options":{}}}}}`,
		"empty cloud target":       `{"profileId":"p","title":"t","capabilities":{"image.generate":{"route":"cloud","target":{}}}}`,
		"trailing JSON":            `{"profileId":"p","title":"t","capabilities":{"text.generate":{"route":"local"}}}{}`,
	}
	for name, raw := range tests {
		t.Run(name, func(t *testing.T) {
			svc := newSharedAIConfigTestService(t)
			ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
			_, err := svc.ApplySharedLocalAgentAIProfile(ctx, &runtimev1.ApplySharedLocalAgentAIProfileRequest{
				Context: requestContext, ProfileJson: []byte(raw),
			})
			if status.Code(err) != codes.InvalidArgument {
				t.Fatalf("code = %s, want InvalidArgument: %v", status.Code(err), err)
			}
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_CONFIG_INVALID {
				t.Fatalf("reason = %s, present=%v", reason, ok)
			}
			if _, _, found, readErr := svc.readSharedLocalAgentAIConfig(ctx, "account-a"); readErr != nil || found {
				t.Fatalf("invalid profile persisted partial config: found=%v err=%v", found, readErr)
			}
		})
	}
}
