package externalexec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

type spySecretStore struct {
	items map[string]string
}

func (s *spySecretStore) WriteSecret(id string, payload string) error {
	if s.items == nil {
		s.items = make(map[string]string)
	}
	s.items[id] = payload
	return nil
}

func (s *spySecretStore) ReadSecret(id string) (string, bool, error) {
	v, ok := s.items[id]
	return v, ok, nil
}

func (s *spySecretStore) DeleteSecret(id string) error {
	delete(s.items, id)
	return nil
}

func TestStore_StatePartitionAndFailClosedWithoutStateRoot(t *testing.T) {
	stateRoot := t.TempDir()
	store := NewStoreWithMemorySecrets(stateRoot)
	wantDir := filepath.Join(stateRoot, "external_executors")
	if store.StateDir() != wantDir {
		t.Fatalf("StateDir = %q, want %q", store.StateDir(), wantDir)
	}

	// Empty stateRoot must fail closed and never fall back to home or shared data root.
	emptyStore := NewStoreWithMemorySecrets("")
	if _, err := emptyStore.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-1",
		DisplayName:    "Local Comfy",
		AdapterKind:    externalexec.AdapterComfyUIServer,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:8188",
		AuthKind:       externalexec.AuthNone,
	}, "", 64); !errors.Is(err, ErrStateRootRequired) {
		t.Fatalf("expected ErrStateRootRequired, got %v", err)
	}
}

func TestStore_SecretCustodyNoPlaintextOnDiskAndOptionalAuthNone(t *testing.T) {
	stateRoot := t.TempDir()

	// 1. Nil SecretStore: auth_kind == NONE succeeds cleanly, auth_kind == BEARER_TOKEN fails closed!
	noCustodyStore := NewStore(stateRoot, nil)
	noneRec, err := noCustodyStore.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-1",
		DisplayName:    "Local Ollama",
		AdapterKind:    externalexec.AdapterOllama,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:11434",
		AuthKind:       externalexec.AuthNone,
	}, "", 64)
	if err != nil {
		t.Fatalf("CreateExecutor(auth=none) with nil secretStore failed: %v", err)
	}
	if noneRec.HasCredential || noneRec.Generation != 1 {
		t.Fatalf("unexpected none record: %+v", noneRec)
	}

	_, err = noCustodyStore.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-1",
		DisplayName:    "Comfy Cloud",
		AdapterKind:    externalexec.AdapterComfyAPIV2,
		Locality:       externalexec.LocalityCloud,
		BaseURL:        "https://cloud.comfy.org",
		AuthKind:       externalexec.AuthBearerToken,
	}, "sk-secret-never-on-disk", 64)
	if !errors.Is(err, ErrProtectedExternalExecCustodyRequired) {
		t.Fatalf("expected ErrProtectedExternalExecCustodyRequired when secretStore unavailable, got %v", err)
	}

	// 2. connector.SecretStore custody: stores secret under isolated extexec- key, NEVER in JSON on disk!
	spySecrets := &spySecretStore{}
	store := NewStore(stateRoot, spySecrets)
	const secretToken = "sk-comfy-v2-ultra-secret-token-987654"
	bearerRec, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-1",
		DisplayName:    "Comfy Cloud",
		AdapterKind:    externalexec.AdapterComfyAPIV2,
		Locality:       externalexec.LocalityCloud,
		BaseURL:        "https://cloud.comfy.org",
		AuthKind:       externalexec.AuthBearerToken,
	}, secretToken, 64)
	if err != nil {
		t.Fatalf("CreateExecutor(bearer): %v", err)
	}
	if !bearerRec.HasCredential || bearerRec.Generation != 1 {
		t.Fatalf("unexpected bearer record: %+v", bearerRec)
	}

	// Verify secret key lives in SecretStore under isolated extexec- prefix (collision-free with Connector IDs).
	if len(spySecrets.items) != 1 {
		t.Fatalf("expected 1 secret item, got %d", len(spySecrets.items))
	}
	for name := range spySecrets.items {
		if !strings.HasPrefix(name, "extexec-") {
			t.Fatalf("unexpected secret key %q", name)
		}
	}

	// Verify NO file under stateRoot contains the plaintext secret.
	err = filepath.Walk(stateRoot, func(path string, info os.FileInfo, walkErr error) error {
		if walkErr != nil || info.IsDir() {
			return walkErr
		}
		raw, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		if strings.Contains(string(raw), secretToken) {
			t.Fatalf("plaintext bearer token leaked into disk file %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk stateRoot: %v", err)
	}

	// Verify CaptureEndpoint returns the secret in memory.
	_, gotSecret, err := store.CaptureEndpoint("acct-1", bearerRec.ExecutorID)
	if err != nil || gotSecret != secretToken {
		t.Fatalf("CaptureEndpoint = (%q, %v), want (%q, nil)", gotSecret, err, secretToken)
	}
}

func TestStore_GenerationMonotonicAndV02InFlightFreezeAndRevocation(t *testing.T) {
	store := NewStoreWithMemorySecrets(t.TempDir())
	rec, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-1",
		DisplayName:    "Local Comfy",
		AdapterKind:    externalexec.AdapterComfyUIServer,
		Locality:       externalexec.LocalitySameHost,
		BaseURL:        "http://127.0.0.1:8188",
		AuthKind:       externalexec.AuthBearerToken,
	}, "token-v1", 64)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}
	if rec.Generation != 1 {
		t.Fatalf("initial generation = %d, want 1", rec.Generation)
	}

	// Changing display_name alone MUST NOT increment generation.
	newName := "Renamed Comfy"
	rec, err = store.UpdateExecutor("acct-1", rec.ExecutorID, ExecutorMutations{DisplayName: &newName})
	if err != nil || rec.Generation != 1 {
		t.Fatalf("display_name update changed generation: %+v, err=%v", rec, err)
	}

	// Simulate in-flight capture frozen at generation 1 with resolved_origin "http://127.0.0.1:8188".
	capture := externalexec.ExternalExecutionCapture{
		ExecutorID:         rec.ExecutorID,
		ExecutorGeneration: rec.Generation,
		ResolvedOrigin:     rec.BaseURL,
		AuthKind:           rec.AuthKind,
	}
	_, jobCredRef, err := store.CaptureJobCredential("acct-1", rec.ExecutorID, "job-1", rec.Generation)
	if err != nil || jobCredRef == "" {
		t.Fatalf("CaptureJobCredential: ref=%q err=%v", jobCredRef, err)
	}
	capture.CredentialRef = jobCredRef

	// Changing base_url increments generation 1 -> 2.
	newURL := "http://127.0.0.1:8189"
	rec, err = store.UpdateExecutor("acct-1", rec.ExecutorID, ExecutorMutations{BaseURL: &newURL})
	if err != nil || rec.Generation != 2 {
		t.Fatalf("base_url update generation = %d, want 2 (err=%v)", rec.Generation, err)
	}

	// CheckExecutionAccess with stale generation 1 detects generation bump.
	if _, err := store.CheckExecutionAccess("acct-1", rec.ExecutorID, capture.ExecutorGeneration); err == nil {
		t.Fatalf("expected generation mismatch error for expectedGeneration=1")
	} else if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID {
		t.Fatalf("expected AI_CONNECTOR_INVALID on generation mismatch, got %v", reason)
	}

	// A stale capture must never seal the credential of a replacement generation.
	if _, ref, err := store.CaptureJobCredential("acct-1", rec.ExecutorID, "job-2", capture.ExecutorGeneration); err == nil || ref != "" {
		t.Fatalf("stale credential capture: ref=%q err=%v", ref, err)
	}
	if capture.ResolvedOrigin != "http://127.0.0.1:8188" {
		t.Fatalf("captured resolved_origin mutated: %q", capture.ResolvedOrigin)
	}

	// Rotating bearer_token increments generation 2 -> 3, while sealed job credential retains token-v1.
	newTok := "token-v2"
	rec, err = store.UpdateExecutor("acct-1", rec.ExecutorID, ExecutorMutations{BearerToken: &newTok})
	if err != nil || rec.Generation != 3 {
		t.Fatalf("bearer_token update generation = %d, want 3 (err=%v)", rec.Generation, err)
	}
	sealedTok, err := store.OpenJobCredential("acct-1", rec.ExecutorID, "job-1", jobCredRef, externalexec.AuthBearerToken)
	if err != nil || sealedTok != "token-v1" {
		t.Fatalf("OpenJobCredential should return frozen token-v1, got (%q, %v)", sealedTok, err)
	}

	// Switching auth_kind to NONE increments generation 3 -> 4 and deletes secret.
	authNone := externalexec.AuthNone
	rec, err = store.UpdateExecutor("acct-1", rec.ExecutorID, ExecutorMutations{AuthKind: &authNone})
	if err != nil || rec.Generation != 4 || rec.HasCredential {
		t.Fatalf("auth_kind->NONE: gen=%d hasCred=%v err=%v", rec.Generation, rec.HasCredential, err)
	}

	// Disabling executor does NOT increment generation, and IMMEDIATELY blocks
	// OpenJobCredential, CheckExecutionAccess, and BeginJobOutbound!
	disabled := externalexec.StatusDisabled
	rec, err = store.UpdateExecutor("acct-1", rec.ExecutorID, ExecutorMutations{Status: &disabled})
	if err != nil || rec.Generation != 4 {
		t.Fatalf("disable update: gen=%d err=%v", rec.Generation, err)
	}

	for name, checkErr := range map[string]error{
		"OpenJobCredential": func() error {
			_, e := store.OpenJobCredential("acct-1", rec.ExecutorID, "job-1", jobCredRef, externalexec.AuthBearerToken)
			return e
		}(),
		"CheckExecutionAccess": func() error { _, e := store.CheckExecutionAccess("acct-1", rec.ExecutorID, 0); return e }(),
		"BeginJobOutbound":     store.BeginJobOutbound(context.Background(), "acct-1", rec.ExecutorID, rec.Generation, func() error { return nil }),
	} {
		reason, ok := grpcerr.ExtractReasonCode(checkErr)
		if !ok || reason != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_DISABLED {
			t.Fatalf("%s on disabled executor: expected AI_CONNECTOR_DISABLED, got err=%v reason=%v", name, checkErr, reason)
		}
	}

	// Cross-account access always blocked with AI_CONNECTOR_NOT_FOUND.
	if _, err := store.CheckExecutionAccess("acct-other", rec.ExecutorID, rec.Generation); err == nil {
		t.Fatalf("expected foreign account rejection")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_NOT_FOUND {
		t.Fatalf("expected AI_CONNECTOR_NOT_FOUND for foreign account, got %v", reason)
	}

	if err := store.ReleaseJobCredential("job-1", jobCredRef); err != nil {
		t.Fatalf("ReleaseJobCredential: %v", err)
	}
}

func TestStoreLocalityChangeFencesOriginalEndpoint(t *testing.T) {
	store := NewStoreWithMemorySecrets(t.TempDir())
	original, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct", DisplayName: "External", AdapterKind: externalexec.AdapterOllama,
		BaseURL: "https://executor.example", Locality: externalexec.LocalityLAN, AuthKind: externalexec.AuthNone,
	}, "", 64)
	if err != nil {
		t.Fatal(err)
	}
	cloud := externalexec.LocalityCloud
	updated, err := store.UpdateExecutor("acct", original.ExecutorID, ExecutorMutations{Locality: &cloud})
	if err != nil || updated.Generation != original.Generation+1 {
		t.Fatalf("locality update: generation=%d err=%v", updated.Generation, err)
	}
	err = store.BeginJobOutbound(t.Context(), "acct", original.ExecutorID, original.Generation, func() error {
		t.Fatal("previous network policy was still admitted")
		return nil
	})
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_EXTERNAL_EXECUTOR_INVALID {
		t.Fatalf("stale generation: %v", err)
	}
}

func TestStore_ReconcileStartupRemovesOrphansAndSyncsCredentialFlag(t *testing.T) {
	secrets := NewMemorySecretStore()
	stateRoot := t.TempDir()
	store := NewStore(stateRoot, secrets)

	rec, err := store.CreateExecutor(ExecutorRecord{
		OwnerAccountID: "acct-1",
		DisplayName:    "Cloud Comfy",
		AdapterKind:    externalexec.AdapterComfyAPIV2,
		Locality:       externalexec.LocalityCloud,
		BaseURL:        "https://cloud.comfy.org",
		AuthKind:       externalexec.AuthBearerToken,
	}, "secret-1", 64)
	if err != nil {
		t.Fatalf("CreateExecutor: %v", err)
	}
	if _, err := store.SaveTarget(TargetRecord{
		ExecutorID:         rec.ExecutorID,
		OwnerAccountID:     "acct-1",
		DisplayName:        "T2I",
		CapabilityContract: aicapabilities.ImageGenerate,
		ContentSHA256:      "abc",
	}); err != nil {
		t.Fatalf("SaveTarget: %v", err)
	}

	// Simulate keychain loss of secret.
	key, _ := executorSecretKey(rec.ExecutorID)
	_ = secrets.DeleteSecret(key)

	if err := store.ReconcileStartup(); err != nil {
		t.Fatalf("ReconcileStartup: %v", err)
	}
	reloaded, found, err := store.GetExecutor("acct-1", rec.ExecutorID)
	if err != nil || !found {
		t.Fatalf("GetExecutor after reconcile: found=%v err=%v", found, err)
	}
	if reloaded.HasCredential {
		t.Fatalf("expected HasCredential=false after missing secret reconciliation")
	}
}
