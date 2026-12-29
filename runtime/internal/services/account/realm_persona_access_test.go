package account

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestPersonaReferenceImageUsesExactDeclaredResource(t *testing.T) {
	var w personaWork
	if err := json.Unmarshal([]byte(`{"profile":{"assets":{"resourceRefs":[
		{"refId":"side","kind":"referenceImage","purpose":"full_body_turnaround"},
		{"refId":"front","kind":"image","purpose":"referenceImage"}
	]}}}`), &w); err != nil {
		t.Fatal(err)
	}
	if !w.declares("referenceImage", "side") || !w.declares("referenceImage", "front") ||
		w.declares("referenceImage", "other") || w.declares("avatar", "side") {
		t.Fatal("a reference slot changed the selected role or resource")
	}
}

func TestPersonaWorldSampleCustodyAndReceiptBudget(t *testing.T) {
	const persona = "persona"
	const resource = "voice"
	const mediaPath = "/api/resources/personas/persona/media/voice"
	hash := strings.Repeat("d", 64)
	var size, messageSize atomic.Int64
	var foreign, replaceID atomic.Bool
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/realm/core/persona-characters/by-id/persona":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": persona, "ownerAccountId": "acct-1", "visibility": "private", "worldId": "world",
				"contentHash": hash, "contentRevision": 0,
				"profile": map[string]any{"assets": map[string]any{"resourceRefs": []any{
					map[string]any{"refId": resource, "kind": "audio", "purpose": "voiceSample"},
				}}},
			})
		case "/api/realm/core/worlds/world":
			creator := "acct-1"
			if foreign.Load() {
				creator = "other"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "world", "creatorId": creator})
		case mediaPath:
			if r.URL.Query().Get("baseContentRevision") != "0" {
				t.Error("zero revision omitted")
			}
			id := resource
			if replaceID.Load() {
				id = "another-voice"
			}
			payload, _ := json.Marshal(map[string]any{
				"id": id, "worldId": "world", "controllerKind": "WORLD", "controllerId": "world",
				"status": "READY", "resourceType": "AUDIO", "mimeType": "audio/wav", "sizeBytes": size.Load(), "hashSha256": hash,
				"deliveryAccess": "SIGNED", "deliveryStatus": map[string]any{"state": "READY"}, "publicationGeneration": 1,
			})
			_, _ = w.Write(payload)
			if padding := int(messageSize.Load()) - len(payload); padding > 0 {
				_, _ = w.Write([]byte(strings.Repeat(" ", padding)))
			}
		default:
			t.Errorf("unexpected operation %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	s := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, s)
	d := LocalAppCallerDecision{AccountID: "acct-1", RegisteredAppSubject: "app", AccountGeneration: s.accountGeneration}
	inspect := func() (*runtimev1.LocalAppPersonaMediaReceipt, error) {
		return s.InspectOwnedPersonaMedia(context.Background(), d, &runtimev1.InspectLocalAppPersonaMediaRequest{
			PersonaCharacterId: persona, BaseContentHash: hash, ResourceId: resource, Role: "voiceSample",
		}, func() error { return nil })
	}
	for _, bytes := range []int64{32<<20 + 1, 128 << 20, 128<<20 + 1} {
		size.Store(bytes)
		r, err := inspect()
		if bytes > 128<<20 {
			if err == nil {
				t.Fatal("accepted oversize Realm sample")
			}
		} else if err != nil || !r.GetReady() || int64(r.SizeBytes) != bytes {
			t.Fatalf("authorized sample %d: %v %v", bytes, r, err)
		}
	}
	size.Store(128 << 20)
	for _, budget := range []int64{1 << 20, 1<<20 + 1} {
		messageSize.Store(budget)
		_, err := inspect()
		if (err == nil) != (budget == 1<<20) {
			t.Fatalf("unexpected receipt limit %d: %v", budget, err)
		}
	}
	messageSize.Store(0)
	foreign.Store(true)
	if _, err := inspect(); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("foreign world: %v", err)
	}
	foreign.Store(false)
	replaceID.Store(true)
	if _, err := inspect(); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("same digest, different media: %v", err)
	}
	before := calls.Load()
	d.AccountGeneration++
	if _, err := inspect(); status.Code(err) != codes.PermissionDenied || calls.Load() != before {
		t.Fatalf("account switch: %v", err)
	}
}

func TestPersonaInspectionConflictClassificationDoesNotLeakOrRetry(t *testing.T) {
	for _, tc := range []struct {
		field, code string
		reason      runtimev1.ReasonCode
		status      codes.Code
	}{
		{"reasonCode", "AUTH_ACCOUNT_CONTEXT_CHANGED", runtimev1.ReasonCode_LOCAL_APP_ACCOUNT_CHANGED, codes.PermissionDenied},
		{"code", "CONFLICT", runtimev1.ReasonCode_REALM_CONFLICT, codes.Aborted},
	} {
		t.Run(tc.code, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(409)
				_ = json.NewEncoder(w).Encode(map[string]string{tc.field: tc.code, "message": "sensitive message"})
			}))
			defer server.Close()
			s := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, s)
			ctx := context.Background()
			cred, err := s.captureRealmSourceMaterializationCredential(ctx, "acct-1")
			if err != nil {
				t.Fatal(err)
			}
			err = s.personaResourceRequest(ctx, cred, "inspectPersonaMedia", realmUnaryRequestJSON{
				Path:  map[string]any{"personaCharacterId": "p1", "resourceId": "r1"},
				Query: map[string]any{"role": "avatar", "baseContentHash": strings.Repeat("a", 64), "baseContentRevision": float64(3)},
			}, &personaResource{})
			rc, ok := grpcerr.ExtractReasonCode(err)
			if !ok || rc != tc.reason || status.Code(err) != tc.status || calls.Load() != 1 || strings.Contains(err.Error(), "sensitive") {
				t.Fatalf("conflict: %v, attempts: %d", err, calls.Load())
			}
		})
	}
}
