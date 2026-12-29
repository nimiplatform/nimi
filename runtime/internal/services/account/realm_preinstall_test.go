package account

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestRealmSourceSessionFollowsOnlineTransitionsOnly(t *testing.T) {
	ref := realmCharacterPublicAvatarTestSourceRef()
	server := realmCharacterPublicAvatarServer(t, ref, map[string]any{})
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	stopAccountRefreshTimer(t, svc)
	if session := svc.CurrentRealmSourceSession(); session.AccountID != "" {
		t.Fatalf("anonymous account exposed a session: %+v", session)
	}
	completeLogin(t, svc)
	login := svc.CurrentRealmSourceSession()
	if login.AccountID != "acct-1" || login.Generation == 0 || login.OnlineSince == 0 {
		t.Fatalf("login did not establish an online session: %+v", login)
	}
	credential, err := svc.captureRealmSourceMaterializationCredential(t.Context(), login.AccountID)
	if err != nil {
		t.Fatal(err)
	}
	var commits int
	commit := func() error { commits++; return nil }
	rotation := securityContextPendingRefresher{next: testMaterial("acct-1", "next", "rotation"), entered: make(chan struct{}), release: make(chan struct{})}
	svc.refresher = rotation
	done := make(chan *refreshAccountSessionResult, 1)
	go func() { result, _ := svc.refreshAccountSessionInternal(t.Context(), true); done <- result }()
	<-rotation.entered
	pending := svc.CurrentRealmSourceSession()
	if current, err := svc.readCurrentRealmCharacter(t.Context(), credential, ref); err != nil || current.ID != ref.ID {
		t.Errorf("in-flight Realm source read during rotation: %v %v", current, err)
	}
	if err := svc.WithCurrentRealmSourceSession(t.Context(), login, commit); err != nil || commits != 1 {
		t.Errorf("in-flight commit during rotation: %v, commits %d", err, commits)
	}
	other := login
	other.AccountID = "acct-2"
	assertRealmSourceSessionDenied(t, svc, other)
	stale := login
	stale.Generation++
	assertRealmSourceSessionDenied(t, svc, stale)
	close(rotation.release)
	if result := <-done; !result.accepted || pending != login || svc.CurrentRealmSourceSession() != login {
		t.Fatal("routine refresh interrupted the online session")
	}
	svc.refresher = staticRefresher{err: newRefreshFailure(refreshFailurePreDispatch, errors.New("offline"))}
	if result, err := svc.refreshAccountSessionInternal(t.Context(), true); err != nil || result.accepted {
		t.Fatalf("unexpected deferred refresh: %v %v", result, err)
	}
	offline := svc.CurrentRealmSourceSession()
	if offline.Generation != login.Generation || offline.OnlineSince != 0 {
		t.Fatalf("offline sign-in incorrectly authorized online work: %+v", offline)
	}
	assertRealmSourceSessionDenied(t, svc, login)
	svc.refresher = staticRefresher{material: testMaterial("acct-1", "back", "reconnected")}
	if result, err := svc.refreshAccountSessionInternal(t.Context(), true); err != nil || !result.accepted {
		t.Fatalf("reconnect: %v %v", result, err)
	}
	reconnected := svc.CurrentRealmSourceSession()
	if reconnected.Generation != login.Generation || reconnected.OnlineSince <= login.OnlineSince {
		t.Fatalf("missed reconnect: %+v", reconnected)
	}
	if err := svc.WithCurrentRealmSourceSession(t.Context(), login, commit); !errors.Is(err, ErrRealmSourceMaterializationAccountLease) {
		t.Fatalf("old session crossed reconnect: %v", err)
	}
	if err := svc.WithCurrentRealmSourceSession(t.Context(), reconnected, commit); err != nil {
		t.Fatal(err)
	}
	if result, err := svc.SwitchAccount(t.Context(), &runtimev1.SwitchAccountRequest{Caller: desktopAccountControlCaller()}); err != nil || !result.GetAccepted() {
		t.Fatalf("switch: %v %v", result, err)
	}
	assertRealmSourceSessionDenied(t, svc, reconnected)
	if commits != 2 || svc.CurrentRealmSourceSession().AccountID != "" {
		t.Fatal("switch retained the original session")
	}
}

func assertRealmSourceSessionDenied(t *testing.T, svc *Service, session RealmSourceSession) {
	t.Helper()
	if err := svc.RevalidateRealmSourceMaterializationAccount(t.Context(), session.RealmSourceMaterializationAccountLease); !errors.Is(err, ErrRealmSourceMaterializationAccountLease) {
		t.Errorf("invalid Realm source lease revalidated: %v", err)
	}
	if err := svc.WithCurrentRealmSourceSession(t.Context(), session, func() error {
		t.Error("invalid Realm source session committed")
		return nil
	}); !errors.Is(err, ErrRealmSourceMaterializationAccountLease) {
		t.Errorf("invalid Realm source commit guard: %v", err)
	}
}

func TestRealmSourceSessionRejectsExpiredAndInvalidatedCredentials(t *testing.T) {
	for _, disposition := range []refreshFailureDisposition{refreshFailureOutcomeAmbiguous, refreshFailureTokenInvalid} {
		svc := newHarnessService(t, nil)
		stopAccountRefreshTimer(t, svc)
		completeLogin(t, svc)
		login := svc.CurrentRealmSourceSession()
		rotation := securityContextPendingRefresher{
			err: newRefreshFailure(disposition, errors.New("refresh failed")), entered: make(chan struct{}), release: make(chan struct{}),
		}
		svc.refresher = rotation
		done := make(chan *refreshAccountSessionResult, 1)
		go func() { result, _ := svc.refreshAccountSessionInternal(t.Context(), true); done <- result }()
		<-rotation.entered
		svc.mu.Lock()
		svc.material.AccessTokenExpires = time.Now().Add(-time.Second)
		svc.mu.Unlock()
		assertRealmSourceSessionDenied(t, svc, login)
		close(rotation.release)
		if result := <-done; result.accepted {
			t.Fatal("failed refresh was accepted")
		}
		assertRealmSourceSessionDenied(t, svc, login)
	}
}

func TestRealmSourceSessionRecoveryRequiresOnlineCredentials(t *testing.T) {
	for _, mode := range []string{"valid", "expired", "cleared"} {
		t.Run(mode, func(t *testing.T) {
			material := testMaterial("acct-1", "access", "refresh")
			switch mode {
			case "expired":
				material.AccessTokenExpires = time.Now().Add(-time.Hour)
			case "cleared":
				material = clearOnlineCredentialsFromMaterial(material)
			}
			svc := newProductionHarnessService(t, &memoryCustody{material: material, has: true})
			stopAccountRefreshTimer(t, svc)
			session := svc.CurrentRealmSourceSession()
			if session.AccountID != material.AccountID || session.Generation == 0 || (session.OnlineSince != 0) != (mode == "valid") {
				t.Fatalf("wrong recovery: %+v", session)
			}
		})
	}
}

func TestResolveCurrentRealmWorldCharacterRequiresExactPublicRevision(t *testing.T) {
	for _, invalid := range []string{"", "same-name", "world", "entity", "private", "blocked", "stale", "unavailable", "withdrawn"} {
		t.Run(invalid, func(t *testing.T) {
			binding := RealmSourceMaterializationWorldEntityRefV3{WorldID: "OASIS", EntityID: "OASIS:nimi"}
			ref := RealmSourceMaterializationSourceRefV3{Kind: "worldCharacter", ID: "OASIS:nimi", WorldID: binding.WorldID, WorldEntityRef: &binding, SourceHash: strings.Repeat("c", 64)}
			record := map[string]any{
				"schemaVersion": "realm.world-character-core/v1", "id": ref.ID, "worldId": ref.WorldID, "sourceHash": ref.SourceHash,
				"creatorId": "unrelated-author", "visibility": "public", "validity": map[string]string{"status": "valid"},
				"materializationReadiness": map[string]string{"status": "ready"},
				"worldEntityRef":           map[string]string{"kind": "worldEntity", "worldId": binding.WorldID, "entityId": binding.EntityID},
			}
			card := realmCharacterDiscoveryCanonicalItem(t, ref)
			card["displayName"] = "Nimi"
			switch invalid {
			case "same-name":
				record["id"] = "another-character"
			case "world":
				record["worldId"] = "another-world"
			case "entity":
				record["worldEntityRef"].(map[string]string)["entityId"] = "another-entity"
			case "private":
				record["visibility"] = "private"
			case "blocked":
				record["materializationReadiness"] = map[string]string{"status": "blocked"}
			case "stale":
				stale := ref
				stale.SourceHash = strings.Repeat("a", 64)
				card = realmCharacterDiscoveryCanonicalItem(t, stale)
			case "unavailable":
				card["relation"] = map[string]string{"state": "unavailable"}
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer access-1" {
					t.Error("missing account custody")
				}
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/api/realm/core/world-characters/by-id/OASIS:nimi":
					if invalid == "withdrawn" {
						w.WriteHeader(http.StatusForbidden)
						_, _ = w.Write([]byte(`{"message":"withdrawn"}`))
						return
					}
					_ = json.NewEncoder(w).Encode(record)
				case r.Method == http.MethodPost && r.URL.Path == "/api/world/character-sources/public-projection":
					var body struct {
						SourceRef json.RawMessage `json:"sourceRef"`
					}
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
						return
					}
					if input, err := parseRealmCharacterDiscoverySourceRef(body.SourceRef); err != nil || input.ID != ref.ID || input.SourceHash != ref.SourceHash {
						t.Errorf("did not use current revision: %v %v", input, err)
					}
					_ = json.NewEncoder(w).Encode(card)
				default:
					t.Errorf("unexpected operation: %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			svc := newRealmUnaryHarnessService(t, server.URL)
			stopAccountRefreshTimer(t, svc)
			completeLogin(t, svc)
			got, err := svc.ResolveCurrentRealmWorldCharacter(context.Background(), svc.CurrentRealmSourceSession(), ref.ID, binding)
			if invalid != "" {
				if err == nil || got.ID != "" {
					t.Fatalf("accepted %s: %+v", invalid, got)
				}
			} else if err != nil || got.ID != ref.ID || got.SourceHash != ref.SourceHash || got.Kind != "worldCharacter" || *got.WorldEntityRef != binding {
				t.Fatalf("current revision = %+v %v", got, err)
			}
		})
	}
}
