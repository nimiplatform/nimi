package connector

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func TestResolveExactAccountConnectorBindingUsesCommittedTarget(t *testing.T) {
	resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	current, err := store.Create(ConnectorRecord{
		ConnectorID: "connector-current", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-a",
		Provider: "dashscope", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "valid-current-credential")
	if err != nil {
		t.Fatal(err)
	}
	target := catalogTargetForConnectorTest(current, "qwen-audio-3.1-tts-plus")

	resolved, err := ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", current.ConnectorID, target)
	if err != nil {
		t.Fatalf("ResolveAccountCloudTarget: %v", err)
	}
	if resolved.Record.ConnectorID != current.ConnectorID || resolved.Target == nil || resolved.Target.GetModelId() != "qwen-audio-3.1-tts-plus" || resolved.Target.GetWireDialect() == "" {
		t.Fatalf("resolved=%+v", resolved)
	}
}

func TestDashScopeCatalogKeepsPreviouslySavedModelBindings(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	record := createConnectorResolutionRecord(t, store, "connector-current", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "valid-current-credential")
	for _, tc := range []struct {
		modelID    string
		capability string
	}{
		{modelID: "qwen3-vl-flash", capability: "text.generate"},
		{modelID: "qwen3.7-plus", capability: "text.generate"},
		{modelID: "z-image-turbo", capability: "image.generate"},
	} {
		t.Run(tc.modelID, func(t *testing.T) {
			target := catalogTargetForConnectorTest(record, tc.modelID)
			resolved, err := ResolveAccountCloudTarget(store, resolver, "account-a", tc.capability, record.ConnectorID, target)
			if err != nil {
				t.Fatalf("saved binding does not resolve: %v", err)
			}
			if resolved.Target == nil || resolved.Target.GetModelId() != tc.modelID || resolved.Target.GetWireDialect() == "" {
				t.Fatalf("changed exact model binding: %+v", resolved)
			}
		})
	}
}

func TestResolveExactAccountConnectorBindingFailsClosedWithoutExactTarget(t *testing.T) {
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	createConnectorResolutionRecord(t, store, "connector-current", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "valid-current-credential")

	resolved, err := ResolveAccountCloudTarget(store, newCurrentAccountCatalogResolver(t), "account-a", "audio.synthesize", "", &runtimev1.CloudModelTarget{
		ModelId:      "qwen-audio-3.1-tts-plus",
		Provider:     "dashscope",
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	})
	if resolved.Record.ConnectorID != "" || resolved.Target != nil {
		t.Fatalf("missing exact target resolved=%+v", resolved)
	}
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
}

func TestResolveExactAccountConnectorBindingFailsClosedForForeignConnector(t *testing.T) {
	resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	_, err = store.Create(ConnectorRecord{
		ConnectorID: "connector-current", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-a",
		Provider: "dashscope", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "valid-current-credential")
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := store.Create(ConnectorRecord{
		ConnectorID: "connector-foreign", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-b",
		Provider: "dashscope", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "valid-foreign-credential")
	if err != nil {
		t.Fatal(err)
	}
	foreignTarget := catalogTargetForConnectorTest(foreign, "qwen-audio-3.1-tts-plus")

	_, err = ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", foreign.ConnectorID, foreignTarget)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
}

func TestResolveExactAccountConnectorBindingFailsClosedWithoutCredential(t *testing.T) {
	resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := store.Create(ConnectorRecord{
		ConnectorID: "connector-no-credential", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-a",
		Provider: "dashscope", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	target := catalogTargetForConnectorTest(record, "qwen-audio-3.1-tts-plus")

	_, err = ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", record.ConnectorID, target)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
}

func TestResolveExactAccountConnectorBindingSelectedDisabledWithUnrelatedActiveReturnsDisabled(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	selected := createConnectorResolutionRecord(t, store, "connector-selected", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "selected-credential")
	target := catalogTargetForConnectorTest(selected, "qwen-audio-3.1-tts-plus")
	disabled := runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED
	if _, err := store.Update(selected.ConnectorID, ConnectorMutations{Status: &disabled}); err != nil {
		t.Fatal(err)
	}
	createConnectorResolutionRecord(t, store, "connector-unrelated", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "unrelated-credential")

	_, err := ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", selected.ConnectorID, target)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_DISABLED)
}

func TestResolveExactAccountConnectorBindingForeignRefDoesNotLeakDisabledConnector(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	createConnectorResolutionRecord(t, store, "connector-current-disabled", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED, "current-credential")
	foreign := createConnectorResolutionRecord(t, store, "connector-foreign", "account-b", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "foreign-credential")
	foreignTarget := catalogTargetForConnectorTest(foreign, "qwen-audio-3.1-tts-plus")

	_, err := ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", foreign.ConnectorID, foreignTarget)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
}

func TestResolveExactAccountConnectorBindingProviderMismatchDoesNotLeakDisabledConnector(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	record := createConnectorResolutionRecord(t, store, "connector-current-disabled", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_DISABLED, "current-credential")
	target := catalogTargetForConnectorTest(record, "qwen-audio-3.1-tts-plus")
	target.Provider = "openai"

	_, err := ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", record.ConnectorID, target)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_NOT_FOUND)
}

func TestResolveExactAccountConnectorBindingSelectedMissingCredentialWithUnrelatedActiveReturnsCredentialMissing(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	selected := createConnectorResolutionRecord(t, store, "connector-selected", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "")
	target := catalogTargetForConnectorTest(selected, "qwen-audio-3.1-tts-plus")
	createConnectorResolutionRecord(t, store, "connector-unrelated", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "unrelated-credential")

	_, err := ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", selected.ConnectorID, target)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
}

func TestResolveExactAccountConnectorBindingCredentialRemovedAfterSelectionReturnsCredentialMissing(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	store := NewConnectorStoreWithMemorySecrets(t.TempDir())
	selected := createConnectorResolutionRecord(t, store, "connector-selected", "account-a", runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, "selected-credential")
	target := catalogTargetForConnectorTest(selected, "qwen-audio-3.1-tts-plus")
	empty := ""
	if _, err := store.Update(selected.ConnectorID, ConnectorMutations{SecretPayload: &empty}); err != nil {
		t.Fatal(err)
	}

	_, err := ResolveAccountCloudTarget(store, resolver, "account-a", "audio.synthesize", selected.ConnectorID, target)
	assertCurrentAccountResolutionReason(t, err, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
}

func TestCatalogMatchingIgnoresCredentialAvailability(t *testing.T) {
	resolver := newCurrentAccountCatalogResolver(t)
	record := ConnectorRecord{
		ConnectorID: "connector-current", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: "account-a",
		Provider: "dashscope", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}
	withoutCredential := MatchCloudCatalogModel(record, resolver, "account-a", "audio.synthesize", "qwen-audio-3.1-tts-plus", "")
	record.HasCredential = true
	withCredential := MatchCloudCatalogModel(record, resolver, "account-a", "audio.synthesize", "qwen-audio-3.1-tts-plus", "")
	if withoutCredential == nil || withCredential == nil || withoutCredential.Model.ModelID != withCredential.Model.ModelID {
		t.Fatalf("credential availability changed catalog match: without=%v with=%v", withoutCredential, withCredential)
	}
}

func newCurrentAccountCatalogResolver(t *testing.T) *aicatalog.Resolver {
	t.Helper()
	resolver, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	return resolver
}

func createConnectorResolutionRecord(
	t *testing.T,
	store *ConnectorStore,
	connectorID string,
	ownerID string,
	status runtimev1.ConnectorStatus,
	secret string,
) ConnectorRecord {
	t.Helper()
	record, err := store.Create(ConnectorRecord{
		ConnectorID: connectorID, Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: ownerID,
		Provider: "dashscope", Status: status,
	}, secret)
	if err != nil {
		t.Fatal(err)
	}
	return record
}

func catalogTargetForConnectorTest(record ConnectorRecord, modelID string) *runtimev1.CloudModelTarget {
	return &runtimev1.CloudModelTarget{
		Provider:     record.Provider,
		ModelId:      modelID,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	}
}

func assertCurrentAccountResolutionReason(t *testing.T, err error, want runtimev1.ReasonCode) {
	t.Helper()
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok || reason != want {
		t.Fatalf("reason=%v present=%v want=%v err=%v", reason, ok, want, err)
	}
}
