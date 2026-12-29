package account

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func TestRealmUnaryWorldPathPreservesLiteralIDs(t *testing.T) {
	op := realmBrokerOperations["WorldCoreController_getWorldCore"]
	const prefix = "/api/realm/core/worlds/"
	for _, id := range []string{"<nil>", "a/b", "a%2Fb", "a#b", "a?b"} {
		t.Run(id, func(t *testing.T) {
			request := realmUnaryRequestJSON{Path: map[string]any{"worldId": id}}
			if err := validateRealmUnaryRequestShapeForOpaqueProductContent(op, request); err != nil {
				t.Fatalf("world ID %q rejected at request validation: %v", id, err)
			}
			target, err := buildRealmUnaryURL("https://realm.example", op, request)
			if err != nil {
				t.Fatal(err)
			}
			parsed, err := url.Parse(target)
			if err != nil {
				t.Fatal(err)
			}
			if parsed.EscapedPath() != prefix+url.PathEscape(id) || parsed.Path != prefix+id ||
				parsed.RawQuery != "" || parsed.Fragment != "" {
				t.Fatalf("world ID %q did not round-trip as a single path segment: %s", id, target)
			}
		})
	}
}

func TestRealmUnaryWorldPathRejectsMissingIDs(t *testing.T) {
	op := realmBrokerOperations["WorldCoreController_getWorldCore"]
	for _, path := range []map[string]any{{}, {"worldId": nil}, {"worldId": ""}, {"worldId": " "}} {
		request := realmUnaryRequestJSON{Path: path}
		if err := validateRealmUnaryRequestShapeForOpaqueProductContent(op, request); err == nil {
			t.Errorf("request validation accepted missing world ID: %#v", path)
		}
		if _, err := buildRealmUnaryURL("https://realm.example", op, request); err == nil {
			t.Errorf("URL construction accepted missing world ID: %#v", path)
		}
	}
}

func TestDeclaredNoContentRequiresEmptyBodyAndSafeHeaders(t *testing.T) {
	for _, tc := range []struct {
		name      string
		operation string
		body      string
		header    http.Header
		accepted  bool
	}{
		{"read acknowledgement", "markChatRead", "", nil, true},
		{"unblock", "unblockUser", "", nil, true},
		{"missing session projection", "listMyAccountSessions", "", nil, false},
		{"body on 204", "markChatRead", "{}", nil, false},
		{"credential on 204", "markChatRead", "", http.Header{"Set-Cookie": {"session=private"}}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := projectRealmUnaryHTTPResult(realmUnaryHTTPResult{status: http.StatusNoContent, body: []byte(tc.body), header: tc.header, noContentAllowed: realmBrokerOperations[tc.operation].noContentAllowed})
			wantJSON := ""
			if tc.accepted {
				wantJSON = "{}"
			}
			if response.GetAccepted() != tc.accepted || response.GetHttpStatus() != http.StatusNoContent || response.GetResponseJson() != wantJSON {
				t.Fatalf("unexpected no-content projection: %v", response)
			}
		})
	}
}

func TestWorldListResponseBudgetPreservesLargePagesAndStillRejectsOverflow(t *testing.T) {
	body := `[{"id":"world-1","core":{"narrative":{"setting":"` + strings.Repeat("x", 2*1024*1024) + `"}}}]`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	svc := &Service{}
	list := realmBrokerOperations["WorldCoreController_listWorldCores"]
	result := svc.doRealmUnaryHTTP(context.Background(), server.Client(), server.URL, list, realmUnaryRequestJSON{}, "test-access")
	if result.failure != nil || result.err != nil || string(result.body) != body {
		t.Fatal("complete world page was rejected or truncated")
	}
	single := realmBrokerOperations["WorldCoreController_getWorldCore"]
	result = svc.doRealmUnaryHTTP(context.Background(), server.Client(), server.URL, single, realmUnaryRequestJSON{}, "test-access")
	if result.failure == nil || result.failure.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_RESPONSE_TOO_LARGE {
		t.Fatal("single-world response budget was widened")
	}
	body = strings.Repeat("x", int(list.responseMaxBytes)+1)
	result = svc.doRealmUnaryHTTP(context.Background(), server.Client(), server.URL, list, realmUnaryRequestJSON{}, "test-access")
	if result.failure == nil || result.failure.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_RESPONSE_TOO_LARGE {
		t.Fatal("oversized world list was accepted")
	}
}

func TestRealmBrokerOperationSetContainsExactDesktopProductVocabulary(t *testing.T) {
	expectedSourceReadiness := map[string]struct {
		method string
		path   string
	}{
		"WorldCoreController_getPersonaCharacter":            {method: http.MethodGet, path: "/api/realm/core/persona-characters/by-id/{personaCharacterId}"},
		"WorldCoreController_getWorldCharacter":              {method: http.MethodGet, path: "/api/realm/core/world-characters/by-id/{characterId}"},
		"WorldCoreController_getWorldEntity":                 {method: http.MethodGet, path: "/api/realm/core/world-entities/{entityId}"},
		"WorldCoreController_listPersonaCharacters":          {method: http.MethodGet, path: "/api/realm/core/persona-characters"},
		"WorldCoreController_listWorldRelationships":         {method: http.MethodGet, path: "/api/realm/core/worlds/{worldId}/relationships"},
		"WorldCoreController_getRelationshipTargets":         {method: http.MethodPost, path: "/api/realm/core/worlds/{worldId}/relationship-targets"},
		"WorldPublicController_getCharacterSource":           {method: http.MethodPost, path: "/api/world/character-sources/public-projection"},
		"WorldPublicController_getWorld":                     {method: http.MethodGet, path: "/api/world/by-id/{worldId}"},
		"WorldPublicController_getWorldDetailWithCharacters": {method: http.MethodGet, path: "/api/world/by-id/{worldId}/detail-with-characters"},
		"WorldPublicController_getWorldScene":                {method: http.MethodGet, path: "/api/world/by-id/{worldId}/scenes/{sceneId}"},
		"WorldPublicController_listWorldTopics":              {method: http.MethodGet, path: "/api/world/topics"},
		"WorldPublicController_listWorldCatalog":             {method: http.MethodGet, path: "/api/world/catalog"},
		"WorldPublicController_getWorldCatalogByIds":         {method: http.MethodPost, path: "/api/world/catalog/by-ids"},
		"WorldPublicController_listPersonaCharacterCatalog":  {method: http.MethodGet, path: "/api/world/persona-characters/catalog"},
		"WorldPublicController_listCharacterCatalog":         {method: http.MethodGet, path: "/api/world/character-sources/catalog"},
	}
	for _, id := range []string{"EconomyController_getBalances", "getMyCreatorEligibility", "WorldCoreController_discoverPersonaCharacters"} {
		if _, ok := realmBrokerOperations[id]; ok {
			t.Fatalf("retired Realm broker operation is still admitted: %s", id)
		}
	}
	for _, id := range []string{"applyFriendshipAction", "getMyRelationshipWithUser", "getMyHandleChangeEligibility", "updateMyHandle", "listMyAccountSessions", "revokeMyAccountSession", "revokeMyOtherAccountSessions"} {
		op, ok := realmBrokerOperations[id]
		if !ok || !op.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) || op.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_LOCAL_APP) || op.admitsCallerMode(runtimev1.AccountCallerMode(3)) {
			t.Fatalf("user foundation operation must remain Home-owned: %s", id)
		}
	}
	if _, ok := realmBrokerOperations["removeFriend"]; ok {
		t.Fatal("ambiguous relationship removal must not remain admitted")
	}
	for operationID, want := range expectedSourceReadiness {
		operation, ok := realmBrokerOperations[operationID]
		if !ok {
			t.Fatalf("source-readiness Realm broker operation missing: %s", operationID)
		}
		if operation.method != want.method || operation.path != want.path {
			t.Fatalf("%s route = %s %s, want %s %s", operationID, operation.method, operation.path, want.method, want.path)
		}
		if operationID == "WorldCoreController_getPersonaCharacter" || operationID == "WorldCoreController_listPersonaCharacters" {
			if operation.authorizationProfile != realmBrokerProtectedLocalAppPersonaCharacterOwnerProfile ||
				len(operation.allowedCallerModes) != 2 ||
				!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) ||
				!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_LOCAL_APP) {
				t.Fatalf("%s must admit the exact Desktop and Local App callers: %+v", operationID, operation)
			}
			continue
		}
		if operationID == "WorldCoreController_getWorldCharacter" || operationID == "WorldCoreController_getWorldEntity" || operationID == "WorldCoreController_listWorldRelationships" {
			if operation.authorizationProfile != realmBrokerProtectedLocalAppWorldCoreProfile || len(operation.allowedCallerModes) != 2 ||
				!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) ||
				!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_LOCAL_APP) {
				t.Fatalf("%s must preserve Desktop and admit the exact Local App caller: %+v", operationID, operation)
			}
			continue
		}
		if operation.authorizationProfile != realmBrokerProtectedDesktopSourceReadinessProfile ||
			len(operation.allowedCallerModes) != 1 ||
			!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) {
			t.Fatalf("%s must admit only Desktop shell: %+v", operationID, operation)
		}
	}
	for operationID, method := range map[string]string{
		"WorldCoreController_listWorldCores":  http.MethodGet,
		"WorldCoreController_createWorldCore": http.MethodPost,
	} {
		operation, ok := realmBrokerOperations[operationID]
		if !ok {
			t.Fatalf("protected Local App Realm broker operation missing: %s", operationID)
		}
		if operation.method != method || operation.path != "/api/realm/core/worlds" ||
			operation.authorizationProfile != realmBrokerProtectedLocalAppWorldCoreProfile ||
			len(operation.allowedCallerModes) != 1 ||
			!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_LOCAL_APP) ||
			operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) {
			t.Fatalf("%s must admit only the exact protected Local App profile: %+v", operationID, operation)
		}
	}
	for operationID, method := range map[string]string{
		"WorldCoreController_createPersonaCharacter":  http.MethodPost,
		"WorldCoreController_replacePersonaCharacter": http.MethodPut,
	} {
		operation, ok := realmBrokerOperations[operationID]
		if !ok {
			t.Fatalf("protected Local App PersonaCharacter broker operation missing: %s", operationID)
		}
		if operation.method != method || operation.authorizationProfile != realmBrokerProtectedLocalAppPersonaCharacterOwnerProfile ||
			len(operation.allowedCallerModes) != 1 ||
			!operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_LOCAL_APP) ||
			operation.admitsCallerMode(runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL) {
			t.Fatalf("%s must admit only the exact protected Local App PersonaCharacter owner profile: %+v", operationID, operation)
		}
	}
}

func TestInvokeRealmUnaryMediatesExactProtectedLocalAppWorldCoreOperations(t *testing.T) {
	var observed []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		observed = append(observed, r.Method+" "+r.URL.RequestURI())
		w.Header().Set("content-type", "application/json")
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(validLocalAppWorldCoreJSON("world-created")))
			return
		}
		_, _ = w.Write([]byte("[" + validLocalAppWorldCoreJSON("world-1") + "]"))
	}))
	defer server.Close()

	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	for _, test := range []struct {
		operation   LocalAppOperation
		methodID    string
		requestJSON string
	}{
		{
			operation:   LocalAppOperationRealmWorldCoreList,
			methodID:    "WorldCoreController_listWorldCores",
			requestJSON: `{"path":{},"query":{"take":20,"visibility":"private"}}`,
		},
		{
			operation:   LocalAppOperationRealmWorldCoreCreate,
			methodID:    "WorldCoreController_createWorldCore",
			requestJSON: worldCreatorCreateRequestJSON(t),
		},
	} {
		ctx := ContextWithAuthorizedLocalAppDecision(context.Background(), LocalAppCallerDecision{
			RegisteredAppSubject: "lap_world_studio",
			AccountID:            "account-1",
			Operation:            test.operation,
		})
		resp, err := svc.InvokeRealmUnary(ctx, &runtimev1.InvokeRealmUnaryRequest{
			MethodId:    test.methodID,
			RequestJson: test.requestJSON,
		})
		if err != nil {
			t.Fatalf("%v InvokeRealmUnary: %v", test.operation, err)
		}
		if !resp.GetAccepted() || resp.GetReasonCode() != runtimev1.ReasonCode_ACTION_EXECUTED {
			t.Fatalf("%v protected Local App response = %+v", test.operation, resp)
		}
	}
	if len(observed) != 2 ||
		observed[0] != "GET /api/realm/core/worlds?take=20&visibility=private" ||
		observed[1] != "POST /api/realm/core/worlds" {
		t.Fatalf("protected Local App Realm requests = %#v", observed)
	}
}

func TestInvokeRealmUnaryRejectsProtectedLocalAppAuthorityAndOperationSelection(t *testing.T) {
	svc := newRealmUnaryHarnessService(t, "https://realm.example.test")
	completeLogin(t, svc)
	ctx := ContextWithAuthorizedLocalAppDecision(context.Background(), LocalAppCallerDecision{
		RegisteredAppSubject: "lap_world_studio",
		Operation:            LocalAppOperationRealmWorldCoreList,
	})
	for name, request := range map[string]*runtimev1.InvokeRealmUnaryRequest{
		"caller": {
			Caller:      realmDesktopShellCaller(),
			MethodId:    "WorldCoreController_listWorldCores",
			RequestJson: `{}`,
		},
		"realm base": {
			MethodId:     "WorldCoreController_listWorldCores",
			RealmBaseUrl: "https://realm.foreign.test",
			RequestJson:  `{}`,
		},
		"operation mismatch": {
			MethodId:    "WorldCoreController_createWorldCore",
			RequestJson: `{}`,
		},
	} {
		t.Run(name, func(t *testing.T) {
			resp, err := svc.InvokeRealmUnary(ctx, request)
			if err != nil {
				t.Fatalf("InvokeRealmUnary: %v", err)
			}
			if resp.GetAccepted() {
				t.Fatalf("protected Local App authority input reached Realm: %+v", resp)
			}
		})
	}
}

func TestInvokeRealmUnaryMediatesDesktopSourceReadinessWithoutReturningToken(t *testing.T) {
	var observedAuthorization string
	var observedPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		observedAuthorization = r.Header.Get("Authorization")
		observedPath = r.URL.Path
		if r.Method != http.MethodGet {
			t.Fatalf("method = %s, want GET", r.Method)
		}
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`[{"id":"world-1"}]`))
	}))
	defer server.Close()

	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	resp, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
		Caller:      realmDesktopShellCaller(),
		MethodId:    "WorldPublicController_listWorldCatalog",
		RequestJson: `{}`,
	})
	if err != nil {
		t.Fatalf("InvokeRealmUnary: %v", err)
	}
	if !resp.GetAccepted() || resp.GetResponseJson() != `[{"id":"world-1"}]` {
		t.Fatalf("InvokeRealmUnary response mismatch: %+v", resp)
	}
	if observedAuthorization != "Bearer access-1" || observedPath != "/api/world/catalog" {
		t.Fatalf("mediated request mismatch: authorization=%q path=%q", observedAuthorization, observedPath)
	}
	var raw any
	if err := json.Unmarshal([]byte(resp.GetResponseJson()), &raw); err != nil {
		t.Fatalf("response is not JSON: %v", err)
	}
	if resp.String() == "access-1" {
		t.Fatalf("InvokeRealmUnary response leaked access token: %+v", resp)
	}
}

func TestInvokeRealmUnaryAdmitsExactDesktopSourceReadinessOperationIDs(t *testing.T) {
	var wantMethod string
	var wantPath string
	var responseJSON string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != wantMethod || r.URL.Path != wantPath {
			t.Fatalf("request = %s %s, want %s %s", r.Method, r.URL.Path, wantMethod, wantPath)
		}
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(responseJSON))
	}))
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)

	cases := []struct {
		name         string
		methodID     string
		requestJSON  string
		method       string
		path         string
		responseJSON string
	}{
		{name: "persona detail", methodID: "WorldCoreController_getPersonaCharacter", requestJSON: `{"path":{"personaCharacterId":"persona-1"}}`, method: http.MethodGet, path: "/api/realm/core/persona-characters/by-id/persona-1"},
		{name: "character detail", methodID: "WorldCoreController_getWorldCharacter", requestJSON: `{"path":{"characterId":"character-1"}}`, method: http.MethodGet, path: "/api/realm/core/world-characters/by-id/character-1", responseJSON: worldCreatorTestJSON(t, worldCreatorTestCharacter(t))},
		{name: "entity detail", methodID: "WorldCoreController_getWorldEntity", requestJSON: `{"path":{"entityId":"entity-1"}}`, method: http.MethodGet, path: "/api/realm/core/world-entities/entity-1", responseJSON: worldCreatorTestJSON(t, worldCreatorTestEntity())},
		{name: "persona list", methodID: "WorldCoreController_listPersonaCharacters", requestJSON: `{}`, method: http.MethodGet, path: "/api/realm/core/persona-characters"},
		{name: "relationship list", methodID: "WorldCoreController_listWorldRelationships", requestJSON: `{"path":{"worldId":"world-1"}}`, method: http.MethodGet, path: "/api/realm/core/worlds/world-1/relationships", responseJSON: worldCreatorTestJSON(t, []any{worldCreatorTestRelationship()})},
		{name: "public character source", methodID: "WorldPublicController_getCharacterSource", requestJSON: `{"body":{"sourceRef":{"kind":"worldCharacter","id":"character-1","worldId":"world-1","worldEntityRef":{"kind":"worldEntity","worldId":"world-1","entityId":"entity-1"},"sourceHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}`, method: http.MethodPost, path: "/api/world/character-sources/public-projection"},
		{name: "world detail", methodID: "WorldPublicController_getWorld", requestJSON: `{"path":{"worldId":"world-1"}}`, method: http.MethodGet, path: "/api/world/by-id/world-1"},
		{name: "world sources", methodID: "WorldPublicController_getWorldDetailWithCharacters", requestJSON: `{"path":{"worldId":"world-1"}}`, method: http.MethodGet, path: "/api/world/by-id/world-1/detail-with-characters"},
		{name: "world scene", methodID: "WorldPublicController_getWorldScene", requestJSON: `{"path":{"worldId":"world-1","sceneId":"scene-1"}}`, method: http.MethodGet, path: "/api/world/by-id/world-1/scenes/scene-1"},
		{name: "world topics", methodID: "WorldPublicController_listWorldTopics", requestJSON: `{}`, method: http.MethodGet, path: "/api/world/topics", responseJSON: `[]`},
		{name: "world catalog", methodID: "WorldPublicController_listWorldCatalog", requestJSON: `{}`, method: http.MethodGet, path: "/api/world/catalog"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wantMethod, wantPath = tc.method, tc.path
			responseJSON = tc.responseJSON
			if responseJSON == "" {
				responseJSON = `{"ok":true}`
			}
			resp, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
				Caller:      realmDesktopShellCaller(),
				MethodId:    tc.methodID,
				RequestJson: tc.requestJSON,
			})
			if err != nil {
				t.Fatalf("InvokeRealmUnary: %v", err)
			}
			if !resp.GetAccepted() {
				t.Fatalf("exact source-readiness operation rejected: %+v", resp)
			}
		})
	}
}

func TestInvokeRealmUnaryRejectsEveryUnlistedOperation(t *testing.T) {
	svc := newRealmUnaryHarnessService(t, "https://realm.example.test")
	completeLogin(t, svc)
	for _, operationID := range []string{
		"WorldCoreController_createSourceMaterializationPacket",
		"WorldCoreController_listWorldCores",
		"getPublicPost",
		"requestDataExport",
	} {
		t.Run(operationID, func(t *testing.T) {
			resp, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
				Caller:      realmDesktopShellCaller(),
				MethodId:    operationID,
				RequestJson: `{}`,
			})
			if err != nil {
				t.Fatalf("InvokeRealmUnary: %v", err)
			}
			if resp.GetAccepted() || resp.GetReasonCode() != runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN || resp.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_OPERATION_NOT_ADMITTED {
				t.Fatalf("unlisted operation did not fail closed: %+v", resp)
			}
		})
	}
}

func TestInvokeRealmUnaryRejectsNonDesktopCaller(t *testing.T) {
	svc := newRealmUnaryHarnessService(t, "https://realm.example.test")
	completeLogin(t, svc)
	resp, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
		Caller:      explicitLocalAppAccountCaller(),
		MethodId:    "WorldPublicController_listWorldCatalog",
		RequestJson: `{}`,
	})
	if err != nil {
		t.Fatalf("InvokeRealmUnary: %v", err)
	}
	if resp.GetAccepted() || resp.GetReasonCode() != runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED || resp.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_CALLER_UNAUTHORIZED {
		t.Fatalf("non-Desktop caller did not fail closed: %+v", resp)
	}
}

func TestInvokeRealmUnaryRejectsUnadmittedCredentialOperations(t *testing.T) {
	svc := newRealmUnaryHarnessService(t, "https://realm.example.test")
	completeLogin(t, svc)
	response, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
		Caller:      realmDesktopShellCaller(),
		MethodId:    "createArbitrarySignedUpload",
		RequestJson: `{"body":{"filename":"image.png"}}`,
	})
	if err != nil {
		t.Fatalf("InvokeRealmUnary: %v", err)
	}
	if response.GetAccepted() || response.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_OPERATION_NOT_ADMITTED {
		t.Fatalf("signed upload credential operation must not be broker admitted: %+v", response)
	}
}

func TestInvokeRealmUnaryRejectsUnadmittedRealmBase(t *testing.T) {
	svc := newRealmUnaryHarnessService(t, "https://realm.authorized.test")
	completeLogin(t, svc)
	foreign, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
		Caller:       realmDesktopShellCaller(),
		MethodId:     "WorldPublicController_listWorldCatalog",
		RealmBaseUrl: "https://realm.foreign.test",
		RequestJson:  `{}`,
	})
	if err != nil {
		t.Fatalf("foreign InvokeRealmUnary: %v", err)
	}
	if foreign.GetAccepted() || foreign.GetReasonCode() != runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID || foreign.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_BROKER_REALM_BASE_DENIED {
		t.Fatalf("foreign Realm base URL must fail closed: %+v", foreign)
	}
}

func newRealmUnaryHarnessService(t *testing.T, realmBaseURL string) *Service {
	t.Helper()
	return newHarnessService(
		t,
		nil,
		WithRealmBaseURL(realmBaseURL),
	)
}

func realmWorldStudioCaller() *runtimev1.AccountCaller {
	return &runtimev1.AccountCaller{
		AppId:         "nimi.desktop",
		AppInstanceId: "nimi.desktop.desktop-shell",
		DeviceId:      "desktop-shell",
		Mode:          runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL,
	}
}

func realmDesktopShellCaller() *runtimev1.AccountCaller {
	return &runtimev1.AccountCaller{
		AppId:         "nimi.desktop",
		AppInstanceId: "nimi.desktop.local-first-party",
		DeviceId:      "desktop-shell",
		Mode:          runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL,
	}
}

func TestInvokeRealmUnaryFriendRequestByHandleKeepsProfileReadSeparate(t *testing.T) {
	var observed []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		observed = append(observed, r.Method+" "+r.URL.Path)
		if r.Header.Get("Authorization") == "" {
			t.Error("Realm bearer was not mediated")
		}
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"outcome":"requested"}`))
	}))
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	response, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
		Caller: realmDesktopShellCaller(), MethodId: "addFriendByHandle", RequestJson: `{"path":{"handle":"alice"}}`,
	})
	if err != nil || !response.GetAccepted() || response.GetResponseJson() != `{"outcome":"requested"}` {
		t.Fatalf("friend request failed: response=%+v error=%v", response, err)
	}
	if len(observed) != 1 || observed[0] != "POST /api/human/handle/alice/friends" {
		t.Fatalf("unexpected profile read or route: %v", observed)
	}
	for _, methodID := range []string{"getHomeFeed", "getExploreFeed", "createPost", "likePost"} {
		if _, admitted := realmBrokerOperations[methodID]; admitted {
			t.Errorf("retired operation admitted: %s", methodID)
		}
	}
}

func TestInvokeRealmUnaryListCharacterCatalogForwardsTopicId(t *testing.T) {
	var observedQuery string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/world/character-sources/catalog" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		observedQuery = r.URL.RawQuery
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`{"items":[],"nextCursor":null,"hasMore":false,"totalCount":0}`))
	}))
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	response, err := svc.InvokeRealmUnary(context.Background(), &runtimev1.InvokeRealmUnaryRequest{
		Caller:      realmDesktopShellCaller(),
		MethodId:    "WorldPublicController_listCharacterCatalog",
		RequestJson: `{"path":{},"query":{"topicId":"comedy","limit":100}}`,
	})
	if err != nil || !response.GetAccepted() {
		t.Fatalf("listCharacterCatalog with topicId failed: response=%+v error=%v", response, err)
	}
	if observedQuery != "limit=100&topicId=comedy" && observedQuery != "topicId=comedy&limit=100" {
		t.Fatalf("unexpected forwarded query: %q", observedQuery)
	}
}
