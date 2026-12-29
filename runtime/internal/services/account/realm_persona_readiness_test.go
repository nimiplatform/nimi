package account

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func publicPersonaFixtureRef() RealmSourceMaterializationSourceRefV3 {
	return RealmSourceMaterializationSourceRefV3{Kind: "personaCharacter", ID: "persona-sample", WorldID: "world-id", OwnerAccountID: "acct-1", SourceHash: strings.Repeat("1", 64)}
}
func readinessFixture(ref RealmSourceMaterializationSourceRefV3) map[string]any {
	return map[string]any{
		"sourceRef":       map[string]any{"kind": "personaCharacter", "id": ref.ID, "ownerAccountId": ref.OwnerAccountID, "worldId": ref.WorldID, "sourceHash": ref.SourceHash},
		"contentRevision": 3, "contentHash": strings.Repeat("a", 64),
		"validity":                 map[string]any{"status": "valid", "issues": []any{}},
		"materializationReadiness": map[string]any{"status": "ready", "blockers": []any{}},
		"publicMediaIssues":        []any{}, "discoveryBlockers": []string{}, "packetBlockers": []string{},
	}
}

func TestPersonaReadinessJoinsOneRevisionWithoutGrantingRawResourceAccess(t *testing.T) {
	ref := publicPersonaFixtureRef()
	for _, operation := range []string{personaReadinessOperation, "inspectPersonaMedia", "changePersonaMediaAccess"} {
		contract, ok := realmBrokerOperations[operation]
		if !ok || contract.admitsProtectedLocalAppCaller() || contract.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) {
			t.Fatalf("generic broker access to %s", operation)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/realm/core/persona-characters/by-id/"+ref.ID+"/readiness" || r.Header.Get("Authorization") == "" {
			t.Error("unexpected operation")
			w.WriteHeader(403)
			return
		}
		wire := readinessFixture(ref)
		wire["publicMediaIssues"] = []any{map[string]any{"refId": "image-1", "path": "assets.resourceRefs.0", "code": "resource_not_public"}}
		wire["discoveryBlockers"] = []string{"source_not_public", "world_not_public"}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(wire)
	}))
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	decision := LocalAppCallerDecision{AccountID: "acct-1", AccountGeneration: svc.accountGeneration}
	check := func() error { return nil }
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := svc.ReadOwnedPersonaReadiness(canceled, decision, ref.ID, check); status.Code(err) != codes.Canceled {
		t.Fatalf("canceled read: %v", err)
	}
	expired, stop := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer stop()
	if _, err := svc.ReadOwnedPersonaReadiness(expired, decision, ref.ID, check); status.Code(err) != codes.DeadlineExceeded {
		t.Fatalf("expired read: %v", err)
	}
	previous := decision
	previous.AccountGeneration++
	_, staleErr := svc.ReadOwnedPersonaReadiness(t.Context(), previous, ref.ID, check)
	if reason, _ := grpcerr.ExtractReasonCode(staleErr); reason != runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED {
		t.Fatalf("stale account: %v", staleErr)
	}
	result, err := svc.ReadOwnedPersonaReadiness(context.Background(), decision, ref.ID, func() error { return nil })
	if err != nil || result.ContentRevision != 3 || result.SourceHash != ref.SourceHash || result.WorldId != ref.WorldID || result.CoverageStatus != "ready" || len(result.PacketBlockers) != 0 || len(result.DiscoveryBlockers) != 2 || len(result.PublicMediaIssues) != 1 || result.PublicMediaIssues[0].Code != "resource_not_public" {
		t.Fatalf("separate live checks: %v / %v", result, err)
	}
	output, _ := json.Marshal(result)
	if strings.Contains(string(output), ref.OwnerAccountID) {
		t.Fatal("owner identity exposed")
	}
	raw, _ := json.Marshal(readinessFixture(ref))
	if _, err := projectPersonaReadiness(raw, ref.ID, "another-account"); status.Code(err) != codes.PermissionDenied {
		t.Fatal("foreign readiness accepted")
	}
	for k, v := range map[string]any{"contentRevision": -1, "sourceRef": nil, "packetBlockers": []string{"unknown"}, "publicMediaIssues": nil, "discoveryBlockers": []string{"listed"}, "extra": true} {
		data := readinessFixture(ref)
		data[k] = v
		raw, _ = json.Marshal(data)
		_, err := projectPersonaReadiness(raw, ref.ID, ref.OwnerAccountID)
		if err == nil {
			t.Fatalf("invalid readiness admitted: %s", k)
		}
		if reason, _ := grpcerr.ExtractReasonCode(err); k != "sourceRef" && reason != runtimev1.ReasonCode_REALM_CONTRACT_INVALID {
			t.Fatalf("unclassified readiness error for %s: %v", k, err)
		}
	}
}

func TestPersonaReplaceRequiresBothConditionsAndCreationForbidsThem(t *testing.T) {
	input := validLocalAppPersonaCharacterInputJSON(true)
	for _, revision := range []string{"3", "0", "-1", "1.2", "null", "false", "\"7\""} {
		body := strings.Replace(input, "\"baseContentRevision\":1", "\"baseContentRevision\":"+revision, 1)
		err := validateLocalAppPersonaCharacterInput(json.RawMessage(body), true)
		if (err == nil) != (revision == "3" || revision == "0") {
			t.Fatalf("revision %s: %v", revision, err)
		}
	}
	for _, key := range []string{"baseContentHash", "baseContentRevision"} {
		var body map[string]any
		if err := json.Unmarshal([]byte(input), &body); err != nil {
			t.Fatal(err)
		}
		delete(body, key)
		truncated, _ := json.Marshal(body)
		for _, replace := range []bool{true, false} {
			if err := validateLocalAppPersonaCharacterInput(truncated, replace); err == nil {
				t.Fatalf("allowed single condition after dropping %s on replace=%v", key, replace)
			}
		}
	}
	if validateLocalAppPersonaCharacterInput(json.RawMessage(input), false) == nil {
		t.Fatal("create accepted version fields")
	}
}
