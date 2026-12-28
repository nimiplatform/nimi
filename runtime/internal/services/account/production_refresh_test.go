package account

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/protobuf/proto"
)

func TestRealmAccountEndpointsRejectAmbientURLAuthority(t *testing.T) {
	if got := realmv1.OauthTokenOperation.ResolveBaseURL("https://user:secret@realm.test"); got != "" {
		t.Fatalf("generated operation accepted userinfo authority: %q", got)
	}
	if got := normalizeOAuthAuthorizeEndpoint("https://user:secret@realm.test/api/auth/oauth/authorize"); got != "" {
		t.Fatalf("OAuth authorize endpoint accepted userinfo authority: %q", got)
	}
	if got := normalizeRealmOperationEndpoint("https://user:secret@realm.test/api/auth/oauth/token", realmv1.OauthTokenOperation); got != "" {
		t.Fatalf("OAuth token endpoint accepted userinfo authority: %q", got)
	}
	if got := normalizeOAuthAuthorizeEndpoint("http://realm.test/api/auth/oauth/authorize"); got != "" {
		t.Fatalf("OAuth authorize endpoint accepted insecure remote authority: %q", got)
	}
	if got := normalizeRealmOperationEndpoint("http://realm.test/api/auth/oauth/token", realmv1.OauthTokenOperation); got != "" {
		t.Fatalf("OAuth token endpoint accepted insecure remote authority: %q", got)
	}
	if got := normalizeOAuthAuthorizeEndpoint("http://127.0.0.1:3002/api/auth/oauth/authorize"); got == "" {
		t.Fatal("OAuth authorize endpoint rejected loopback development authority")
	}
}

func TestRealmOAuthExchangeRejectsRedirectWithoutForwardingLoginProof(t *testing.T) {
	var forwarded atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		forwarded.Add(1)
	}))
	defer target.Close()
	issuer := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		response.Header().Set("location", target.URL+"/capture")
		response.WriteHeader(http.StatusTemporaryRedirect)
	}))
	defer issuer.Close()

	exchanger := realmOAuthExchanger{
		httpClient:  issuer.Client(),
		tokenURL:    issuer.URL + "/api/auth/oauth/token",
		clientID:    "nimi-desktop",
		redirectURI: "http://127.0.0.1:12345/oauth/callback",
	}
	_, err := exchanger.Exchange(context.Background(), LoginAttempt{
		PKCEVerifier: "pkce-verifier",
		RedirectURI:  "http://127.0.0.1:12345/oauth/callback",
	}, "authorization-code")
	if err == nil || forwarded.Load() != 0 {
		t.Fatalf("redirect exchange error=%v forwarded=%d", err, forwarded.Load())
	}
}

func TestRealmTokenRefresherConsumesCurrentQuartetAndPreservesCustodiedIdentity(t *testing.T) {
	current := testMaterial("acct-refresh", "access-old", "refresh-old")
	current.DisplayName = "Refresh Identity"
	current.RealmEnvironmentID = "realm-refresh"
	current.WorkspaceMemberships = []*runtimev1.WorkspaceMembershipProjection{{
		WorkspaceId:        "workspace-refresh",
		MembershipState:    runtimev1.WorkspaceMembershipState_WORKSPACE_MEMBERSHIP_STATE_ACTIVE,
		RealmEnvironmentId: "realm-refresh",
		DisplayMetadata:    map[string]string{"name": "Refresh Workspace"},
	}}
	current.RefreshTokenHashes = map[string]bool{"previous-family-member": true}
	custody := &memoryCustody{material: current, has: true}

	var refreshCalls int
	server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		refreshCalls++
		if request.Method != http.MethodPost || request.URL.Path != "/api/auth/refresh" {
			t.Fatalf("refresh request = %s %s", request.Method, request.URL.Path)
		}
		decoder := json.NewDecoder(request.Body)
		decoder.DisallowUnknownFields()
		var body struct {
			RefreshToken string `json:"refreshToken"`
			AttemptId    string `json:"attemptId"`
		}
		if err := decoder.Decode(&body); err != nil {
			t.Fatalf("decode refresh request: %v", err)
		}
		var trailing any
		if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
			t.Fatalf("refresh request has trailing JSON: %v", err)
		}
		if body.RefreshToken != "refresh-old" {
			t.Fatalf("refresh request token = %q", body.RefreshToken)
		}
		if len(body.AttemptId) < 16 {
			t.Fatalf("refresh request attemptId = %q, want >= 16 chars", body.AttemptId)
		}
		response.Header().Set("content-type", "application/json")
		_, _ = response.Write([]byte(`{"accessToken":"access-rotated","refreshToken":"refresh-rotated","tokenType":"Bearer","expiresIn":300}`))
	}))
	defer server.Close()

	refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
		RealmBaseURL: server.URL,
		TokenURL:     server.URL + "/api/auth/oauth/token",
		HTTPClient:   server.Client(),
	}))
	service := newProductionHarnessService(t, custody, WithRefresher(refresher))
	result, err := service.refreshAccountSessionInternal(context.Background(), true)
	if err != nil || !result.accepted {
		t.Fatalf("production private refresh = (%+v, %v)", result, err)
	}
	if refreshCalls != 1 {
		t.Fatalf("refresh calls = %d, want 1", refreshCalls)
	}
	got := custody.material
	if got.AccountID != current.AccountID || got.DisplayName != current.DisplayName ||
		got.RealmEnvironmentID != current.RealmEnvironmentID {
		t.Fatalf("refresh changed custodied identity: got=%+v current=%+v", got, current)
	}
	if len(got.WorkspaceMemberships) != 1 || !proto.Equal(got.WorkspaceMemberships[0], current.WorkspaceMemberships[0]) {
		t.Fatalf("refresh changed workspace projection: got=%+v current=%+v", got.WorkspaceMemberships, current.WorkspaceMemberships)
	}
	if got.AccessToken != "access-rotated" || got.RefreshToken != "refresh-rotated" ||
		!got.AccessTokenExpires.After(time.Now().UTC().Add(4*time.Minute)) {
		t.Fatalf("refresh did not atomically install rotated tokens: %+v", got)
	}
	if len(got.RefreshTokenHashes) != 0 {
		t.Fatalf("completed refresh retained consumption history: %#v", got.RefreshTokenHashes)
	}
	projection, _, ok := service.AuthenticatedRuntimeSecurityContext(context.Background())
	if !ok || projection.GetAccountId() != current.AccountID || projection.GetDisplayName() != current.DisplayName ||
		projection.GetRealmEnvironmentId() != current.RealmEnvironmentID {
		t.Fatalf("post-refresh Runtime identity = (%+v, %v)", projection, ok)
	}
}

func TestRealmTokenRefresherRejectsNonCanonicalOrUnsafeResponses(t *testing.T) {
	current := testMaterial("acct-refresh", "access-old", "refresh-old")
	current.RefreshTokenHashes = map[string]bool{
		"retained":                      true,
		refreshHash("refresh-replayed"): true,
	}
	cases := []struct {
		name        string
		status      int
		body        string
		contentType string
	}{
		{name: "missing access token", status: http.StatusOK, body: `{"refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300}`},
		{name: "missing refresh token", status: http.StatusOK, body: `{"accessToken":"access-new","tokenType":"Bearer","expiresIn":300}`},
		{name: "missing token type", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","expiresIn":300}`},
		{name: "missing expiry", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer"}`},
		{name: "unknown field", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300,"accountId":"acct-spoof"}`},
		{name: "duplicate field", status: http.StatusOK, body: `{"accessToken":"access-new","accessToken":"access-shadow","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300}`},
		{name: "login response aliases", status: http.StatusOK, body: `{"access_token":"access-new","refresh_token":"refresh-new","token_type":"Bearer","expires_in":300}`},
		{name: "non bearer", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Basic","expiresIn":300}`},
		{name: "fractional expiry", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":1.5}`},
		{name: "zero expiry", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":0}`},
		{name: "unrotated refresh token", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-old","tokenType":"Bearer","expiresIn":300}`},
		{name: "whitespace token", status: http.StatusOK, body: `{"accessToken":" access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300}`},
		{name: "trailing JSON", status: http.StatusOK, body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300}{}`},
		{name: "non success status", status: http.StatusUnauthorized, body: `{}`},
		{name: "wrong content type", status: http.StatusOK, contentType: "text/plain", body: `{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300}`},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
				contentType := testCase.contentType
				if contentType == "" {
					contentType = "application/json"
				}
				response.Header().Set("content-type", contentType)
				response.WriteHeader(testCase.status)
				_, _ = response.Write([]byte(testCase.body))
			}))
			defer server.Close()
			refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
				RealmBaseURL: server.URL,
				TokenURL:     server.URL + "/api/auth/oauth/token",
				HTTPClient:   server.Client(),
			}))
			before := current
			before.WorkspaceMemberships = cloneWorkspaceMemberships(current.WorkspaceMemberships)
			before.RefreshTokenHashes = copyRefreshHashes(current.RefreshTokenHashes)
			if next, err := refresher.Refresh(context.Background(), current); !errors.Is(err, ErrLoginExchangeFailure) || !reflect.DeepEqual(next, AccountMaterial{}) {
				t.Fatalf("unsafe refresh response = (%+v, %v)", next, err)
			}
			if !reflect.DeepEqual(current, before) {
				t.Fatalf("failed refresh mutated current material: before=%+v after=%+v", before, current)
			}
		})
	}
}

func TestRealmTokenRefresherProjectsOnlyExactAccountDeletedError(t *testing.T) {
	deletedAt := time.Now().UTC().Truncate(time.Millisecond)
	response := &http.Response{
		StatusCode: http.StatusUnauthorized,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body: io.NopCloser(strings.NewReader(fmt.Sprintf(
			`{"statusCode":401,"message":"Account has been deleted","reasonCode":"ACCOUNT_DELETED","traceId":"trace-deleted","operation_id":"delete_operation_0001","deleted_at":%q}`,
			deletedAt.Format(time.RFC3339Nano),
		))),
	}
	_, err := materialFromRefreshTokenResponse(response, testMaterial("account-deleted-0001", "access-old", "refresh-old"))
	observed, ok := observedRealmAccountDeletedResultFromError(err)
	if !ok || observed.AccountID() != "account-deleted-0001" || observed.OperationID() != "delete_operation_0001" || !observed.DeletedAt().Equal(deletedAt) {
		t.Fatalf("observed Account deletion = (%+v, %v), error=%v", observed, ok, err)
	}

	ordinary := &http.Response{
		StatusCode: http.StatusUnauthorized,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(strings.NewReader(`{"statusCode":401,"message":"Invalid token","reasonCode":"AUTH_INVALID_CREDENTIALS","traceId":"trace-invalid"}`)),
	}
	_, ordinaryErr := materialFromRefreshTokenResponse(ordinary, testMaterial("account-deleted-0001", "access-old", "refresh-old"))
	if _, ok := observedRealmAccountDeletedResultFromError(ordinaryErr); ok || !errors.Is(ordinaryErr, ErrLoginExchangeFailure) {
		t.Fatalf("ordinary refresh error became Account deletion: %v", ordinaryErr)
	}
}

func TestRefreshHTTPFailurePreservesOnlyConfirmedNonExecution(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		body    string
		retains bool
	}{
		{"auth limiter", 429, `{"statusCode":429,"message":"Too many requests","reasonCode":"AUTH_RATE_LIMITED","traceId":"trace-limited"}`, true},
		{"unclassified limiter", 429, `{}`, false},
		{"mismatched limiter status", 429, `{"statusCode":503,"message":"Unavailable","reasonCode":"AUTH_RATE_LIMITED","traceId":"trace-limited"}`, false},
		{"unavailable rotation result", 503, `{"statusCode":503,"message":"Refresh could not be completed","reasonCode":"AUTH_TOKEN_VERIFICATION_UNAVAILABLE","traceId":"trace-unavailable"}`, false},
		{"gateway failure", 502, `upstream unavailable`, false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var requests atomic.Int64
			server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
				requests.Add(1)
				response.Header().Set("content-type", "application/json")
				response.WriteHeader(test.status)
				_, _ = response.Write([]byte(test.body))
			}))
			defer server.Close()
			current := testMaterial("acct-refresh", "access-old", "refresh-old")
			custody := &refreshRestartProofCustody{material: current, has: true}
			service := New(nil, WithProductionActivation(), WithCustody(custody),
				WithCustodyPartition("http-failure"),
				WithRefresher(newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
					RealmBaseURL: server.URL, HTTPClient: server.Client(),
				}))),
			)
			stopAccountRefreshTimer(t, service)
			current = service.material
			result, err := service.refreshAccountSessionInternal(context.Background(), true)
			wantRequests := int64(1)
			if test.status == http.StatusBadGateway || test.status == http.StatusServiceUnavailable {
				wantRequests = int64(len(refreshRetryBackoffs) + 1)
			}
			if err != nil || result.accepted || requests.Load() != wantRequests {
				t.Fatalf("unexpected refresh result: %+v %v requests=%d want=%d", result, err, requests.Load(), wantRequests)
			}
			if test.retains {
				if result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_REFRESH_RETRY_DEFERRED ||
					!custody.has || custody.clearCalls != 0 || !reflect.DeepEqual(custody.material, current) {
					t.Fatalf("confirmed non-execution lost custody or identity: %+v", result)
				}
			} else {
				if result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_REFRESH_OUTCOME_AMBIGUOUS {
					t.Fatalf("unknown outcome misclassified: %+v", result)
				}
				_, _ = service.refreshAccountSessionInternal(context.Background(), true)
				if requests.Load() != wantRequests {
					t.Fatalf("uncertain refresh was replayed in subsequent transaction: requests=%d want=%d", requests.Load(), wantRequests)
				}
			}
		})
	}
}

func TestRefreshRejectsCredentialsOnlyForKnownOwnerReason(t *testing.T) {
	for _, code := range []string{"AUTH_INVALID_REFRESH_TOKEN", "AUTH_REFRESH_TOKEN_REVOKED", "AUTH_REFRESH_TOKEN_REPLAY_DETECTED", "AUTH_TOKEN_EXPIRED", "AUTH_INVALID_REQUEST"} {
		response := &http.Response{StatusCode: http.StatusUnauthorized, Header: http.Header{"Content-Type": []string{"application/json"}},
			Body: io.NopCloser(strings.NewReader(fmt.Sprintf(`{"statusCode":401,"message":"Rejected","reasonCode":%q,"traceId":"trace-rejected"}`, code)))}
		_, err := materialFromRefreshTokenResponse(response, testMaterial("acct-refresh", "access-old", "refresh-old"))
		want := refreshFailureTokenInvalid
		if code == "AUTH_INVALID_REQUEST" {
			want = refreshFailureContractInvalid
		}
		if refreshFailureDispositionOf(err) != want {
			t.Fatalf("reason %s misclassified: %v", code, err)
		}
	}
}

func TestRealmTokenRefresherRejectsRedirectWithoutForwardingRefreshToken(t *testing.T) {
	for _, status := range []int{http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var firstRequests atomic.Int64
			var secondRequests atomic.Int64
			var callerRedirectChecks atomic.Int64
			second := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
				secondRequests.Add(1)
			}))
			defer second.Close()
			first := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
				firstRequests.Add(1)
				response.Header().Set("location", second.URL+"/refresh-token-capture")
				response.WriteHeader(status)
			}))
			defer first.Close()

			callerClient := first.Client()
			callerClient.CheckRedirect = func(*http.Request, []*http.Request) error {
				callerRedirectChecks.Add(1)
				return nil
			}
			originalRedirectPolicy := reflect.ValueOf(callerClient.CheckRedirect).Pointer()
			refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
				RealmBaseURL: first.URL,
				TokenURL:     first.URL + "/api/auth/oauth/token",
				HTTPClient:   callerClient,
			}))
			if next, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old")); !errors.Is(err, ErrLoginExchangeFailure) || !reflect.DeepEqual(next, AccountMaterial{}) {
				t.Fatalf("redirected refresh = (%+v, %v)", next, err)
			}
			if firstRequests.Load() != 1 || secondRequests.Load() != 0 || callerRedirectChecks.Load() != 0 {
				t.Fatalf("redirect request counts first=%d second=%d callerPolicy=%d", firstRequests.Load(), secondRequests.Load(), callerRedirectChecks.Load())
			}
			if callerClient.CheckRedirect == nil || reflect.ValueOf(callerClient.CheckRedirect).Pointer() != originalRedirectPolicy {
				t.Fatal("realmTokenRefresher mutated the caller-owned HTTP client")
			}
		})
	}
}

type refreshRestartProofCustody struct {
	material   AccountMaterial
	has        bool
	clearCalls int
	storeCalls int
	clearErr   error
	storeErr   error
}

type realmAccountDeletedObserverFunc func(context.Context, ObservedRealmAccountDeletedResult) error

func (observer realmAccountDeletedObserverFunc) ConsumeRealmAccountDeletedResult(ctx context.Context, result ObservedRealmAccountDeletedResult) error {
	return observer(ctx, result)
}

func TestAccountDeletedRefreshFencesBeforeCredentialClear(t *testing.T) {
	material := testMaterial("account-deleted-0002", "access-old", "refresh-old")
	custody := &refreshRestartProofCustody{material: material, has: true}
	observed, err := NewObservedRealmAccountDeletedResult(
		material.AccountID,
		"delete_operation_0002",
		time.Now().UTC().Truncate(time.Millisecond),
		RealmAccountDeletedReason,
	)
	if err != nil {
		t.Fatal(err)
	}
	observerCalled := false
	service := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("account-deleted-refresh"),
		WithRefresher(staticRefresher{err: newRealmAccountDeletedRefreshFailure(observed)}),
	)
	_, generation, ok := service.AuthenticatedRuntimeSecurityContext(t.Context())
	if !ok {
		t.Fatal("expected the initial identity to be available")
	}
	service.SetRealmAccountDeletedObserver(realmAccountDeletedObserverFunc(func(_ context.Context, result ObservedRealmAccountDeletedResult) error {
		accepted, err := service.CommitAuthenticatedRuntimeGeneration(t.Context(), material.AccountID, material.RealmEnvironmentID, generation, func() error { return nil })
		if err != nil || accepted {
			t.Fatalf("old generation may still publish after confirmed deletion: accepted=%v err=%v", accepted, err)
		}
		if custody.clearCalls != 0 || result.AccountID() != material.AccountID {
			t.Fatalf("observer ran after credential clear or for wrong Account: clear=%d result=%+v", custody.clearCalls, result)
		}
		observerCalled = true
		return nil
	}))
	result, refreshErr := service.refreshAccountSessionInternal(context.Background(), true)
	if refreshErr != nil || !observerCalled || result.accepted || result.reasonCode != runtimev1.ReasonCode_AUTH_TOKEN_INVALID || result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACCOUNT_DELETED || custody.clearCalls != 1 || custody.has {
		t.Fatalf("Account-deleted refresh result=(%+v,%v) observer=%v custody=%+v", result, refreshErr, observerCalled, custody)
	}
	service.mu.RLock()
	snapshot := cloneAccountSessionSnapshot(service.currentSnapshotLocked())
	service.mu.RUnlock()
	if snapshot.GetAccountProjection() != nil || snapshot.GetDeletedOwner().GetAccountId() != material.AccountID ||
		snapshot.GetDeletedOwner().GetRealmEnvironmentId() != material.RealmEnvironmentID {
		t.Fatalf("terminal snapshot did not identify the exact deletion owner: %+v", snapshot)
	}
}

func TestAccountDeletedObserverFailureCannotRecoverAuthenticatedAfterRestart(t *testing.T) {
	material := testMaterial("account-deleted-observer-failure", "access-old", "refresh-old")
	custody := &refreshRestartProofCustody{material: material, has: true}
	observed, err := NewObservedRealmAccountDeletedResult(
		material.AccountID,
		"delete_operation_observer_failure",
		time.Now().UTC().Truncate(time.Millisecond),
		RealmAccountDeletedReason,
	)
	if err != nil {
		t.Fatal(err)
	}
	service := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("account-deleted-observer-failure"),
		WithRefresher(staticRefresher{err: newRealmAccountDeletedRefreshFailure(observed)}),
	)
	service.SetRealmAccountDeletedObserver(realmAccountDeletedObserverFunc(func(context.Context, ObservedRealmAccountDeletedResult) error {
		return errors.New("injected durable namespace fence failure")
	}))
	result, refreshErr := service.refreshAccountSessionInternal(context.Background(), true)
	if refreshErr != nil || result.accepted || result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_UNAVAILABLE {
		t.Fatalf("Account-deleted observer-failure result = (%+v, %v)", result, refreshErr)
	}
	if !custody.has || !custody.material.RefreshTokenHashes[refreshHash(custody.material.RefreshToken)] {
		t.Fatalf("Account-deleted observer failure restored reusable custody: %+v", custody)
	}
	if pending := custody.material.pendingRealmDeletion; pending == nil || !pending.Observed() ||
		pending.AccountID() != observed.AccountID() || pending.OperationID() != observed.OperationID() ||
		!pending.DeletedAt().Equal(observed.DeletedAt()) || pending.Reason() != observed.Reason() {
		t.Fatalf("Account-deleted observer failure did not custody the exact terminal fact: %+v", pending)
	}
	if _, _, ok := service.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
		t.Fatal("Account-deleted observer failure retained authenticated Runtime identity")
	}
	logout, err := service.logout(context.Background(), runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_ACTION_EXECUTED)
	if err != nil || logout.GetAccepted() || !custody.has || custody.material.pendingRealmDeletion == nil {
		t.Fatalf("logout discarded pending Account terminal custody: response=%+v custody=%+v err=%v", logout, custody, err)
	}
	service.mu.Lock()
	if service.refreshTimer != nil {
		service.refreshTimer.Stop()
		service.refreshTimer = nil
	}
	service.mu.Unlock()

	restarted := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("account-deleted-observer-failure"),
		WithRealmBaseURL("https://realm-config-changed-after-terminal-observation.example"),
	)
	if restarted.currentState() == runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
		t.Fatal("restart recovered Account material after an observed terminal deletion")
	}
	if _, _, ok := restarted.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
		t.Fatal("restart exposed authenticated Runtime identity after terminal deletion")
	}
	var replayed ObservedRealmAccountDeletedResult
	restarted.SetRealmAccountDeletedObserver(realmAccountDeletedObserverFunc(func(_ context.Context, result ObservedRealmAccountDeletedResult) error {
		replayed = result
		return nil
	}))
	if !replayed.Observed() || replayed.AccountID() != observed.AccountID() || replayed.OperationID() != observed.OperationID() ||
		!replayed.DeletedAt().Equal(observed.DeletedAt()) || replayed.Reason() != observed.Reason() {
		t.Fatalf("restart did not replay the exact Account terminal fact: %+v", replayed)
	}
	if custody.has {
		t.Fatal("successful terminal-fact replay retained Account credential custody")
	}
	if restarted.currentState() != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_REAUTH_REQUIRED {
		t.Fatalf("terminal-fact replay state = %s, want reauth required", restarted.currentState())
	}
}

func (custody *refreshRestartProofCustody) Load(context.Context, string) (AccountMaterial, error) {
	if !custody.has {
		return AccountMaterial{}, ErrNoStoredAccount
	}
	return custody.material, nil
}

func (custody *refreshRestartProofCustody) Store(_ context.Context, _ string, material AccountMaterial) error {
	custody.storeCalls++
	if custody.storeErr != nil {
		return custody.storeErr
	}
	custody.material = material
	custody.has = true
	return nil
}

func (custody *refreshRestartProofCustody) Clear(context.Context, string) error {
	custody.clearCalls++
	if custody.clearErr != nil {
		return custody.clearErr
	}
	custody.material = AccountMaterial{}
	custody.has = false
	return nil
}

func TestFailedRefreshCustodyClearFailureIsUnavailable(t *testing.T) {
	t.Run("delete fails while revocation fence persists", func(t *testing.T) {
		custody := &refreshRestartProofCustody{
			material: testMaterial("acct-refresh", "access-old", "refresh-old"),
			has:      true,
			clearErr: ErrCustodyUnavailable,
		}
		service := New(nil,
			WithProductionActivation(),
			WithCustody(custody),
			WithCustodyPartition("refresh-clear-failure"),
			WithRefresher(staticRefresher{err: ErrLoginExchangeFailure}),
		)
		result, err := service.refreshAccountSessionInternal(context.Background(), true)
		if err != nil || result.accepted ||
			result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_UNAVAILABLE ||
			result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_CUSTODY_UNAVAILABLE {
			t.Fatalf("clear-failed refresh result = (%+v, %v)", result, err)
		}
		if custody.clearCalls != 1 {
			t.Fatalf("custody clear calls = %d, want 1", custody.clearCalls)
		}
		if !custody.material.PendingRevocation || custody.material.AccessToken != "" || custody.material.RefreshToken != "" {
			t.Fatalf("failed refresh did not fence durable custody as pending revocation: %+v", custody)
		}
		if _, _, ok := service.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
			t.Fatal("custody clear failure retained an authenticated Runtime security context")
		}
		restarted := New(nil,
			WithProductionActivation(),
			WithCustody(custody),
			WithCustodyPartition("refresh-clear-failure"),
		)
		if restarted.currentState() == runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
			t.Fatal("restart recovered revoked material after custody clear failure")
		}
		if _, _, ok := restarted.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
			t.Fatal("restart exposed revoked material after custody clear failure")
		}
		// Once delete recovers on a later restart, the revocation fence clears to REAUTH_REQUIRED.
		custody.clearErr = nil
		restartedAgain := New(nil,
			WithProductionActivation(),
			WithCustody(custody),
			WithCustodyPartition("refresh-clear-failure"),
		)
		if restartedAgain.currentState() != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_REAUTH_REQUIRED || custody.has {
			t.Fatalf("recovered revocation fence state=%v custody=%+v, want REAUTH_REQUIRED and cleared", restartedAgain.currentState(), custody)
		}
	})

	t.Run("both delete and write fail after pre-refresh marker", func(t *testing.T) {
		custody := &refreshRestartProofCustody{
			material: testMaterial("acct-refresh", "access-old", "refresh-old"),
			has:      true,
			clearErr: ErrCustodyUnavailable,
		}
		service := New(nil,
			WithProductionActivation(),
			WithCustody(custody),
			WithCustodyPartition("refresh-clear-and-store-failure"),
			WithRefresher(funcAccountRefresher{fn: func(context.Context, AccountMaterial) (AccountMaterial, error) {
				custody.storeErr = ErrCustodyUnavailable
				return AccountMaterial{}, newRefreshFailure(refreshFailureTokenInvalid, errors.New("revoked"))
			}}),
		)
		result, err := service.refreshAccountSessionInternal(context.Background(), true)
		if err != nil || result.accepted ||
			result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_UNAVAILABLE ||
			result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_CUSTODY_UNAVAILABLE {
			t.Fatalf("clear+store-failed refresh result = (%+v, %v)", result, err)
		}
		restarted := New(nil,
			WithProductionActivation(),
			WithCustody(custody),
			WithCustodyPartition("refresh-clear-and-store-failure"),
		)
		if restarted.currentState() != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_UNAVAILABLE {
			t.Fatalf("read-only restart state = %v, want UNAVAILABLE", restarted.currentState())
		}
		if _, _, ok := restarted.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
			t.Fatal("read-only restart authenticated when unable to erase marked tokens")
		}
	})
}

func TestRecoverFromCustodyRejectsInFlightRefreshMarker(t *testing.T) {
	material := testMaterial("acct-refresh", "access-old", "refresh-old")
	material.RefreshTokenHashes = map[string]bool{refreshHash(material.RefreshToken): true}
	custody := &refreshRestartProofCustody{material: material, has: true}
	var refreshCalls atomic.Int32
	service := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("refresh-crash-marker"),
		WithRefresher(funcAccountRefresher{fn: func(context.Context, AccountMaterial) (AccountMaterial, error) {
			refreshCalls.Add(1)
			return AccountMaterial{}, errors.New("must not replay")
		}}),
	)
	stopAccountRefreshTimer(t, service)
	if service.currentState() != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
		t.Fatalf("marked recovery state = %v, want AUTHENTICATED with online credentials cleared", service.currentState())
	}
	if !custody.has || custody.storeCalls != 1 || custody.clearCalls != 0 ||
		!custody.material.OnlineCredentialsCleared ||
		custody.material.AccessToken != "" || custody.material.RefreshToken != "" ||
		!custody.material.AccessTokenExpires.IsZero() || len(custody.material.RefreshTokenHashes) != 0 {
		t.Fatalf("marked recovery did not erase online tokens in custody: %+v", custody)
	}
	proj, gen, ok := service.AuthenticatedRuntimeSecurityContext(context.Background())
	if !ok || gen == 0 || proj.GetAccountId() != "acct-refresh" {
		t.Fatalf("unrevoked crash marker did not preserve trusted local identity: proj=%+v gen=%d ok=%v", proj, gen, ok)
	}
	service.mu.RLock()
	snapshot := cloneAccountSessionSnapshot(service.currentSnapshotLocked())
	timer := service.refreshTimer
	service.mu.RUnlock()
	if snapshot.GetState() != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED ||
		snapshot.GetAccountReasonCode() != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_REFRESH_OUTCOME_AMBIGUOUS ||
		snapshot.GetAccountProjection().GetAccountId() != "acct-refresh" ||
		strings.TrimSpace(snapshot.GetAuthorizationRevision()) == "" {
		t.Fatalf("marked recovery snapshot = %+v, want AUTHENTICATED + REFRESH_OUTCOME_AMBIGUOUS", snapshot)
	}
	if result, refreshErr := service.refreshAccountSessionInternal(context.Background(), true); refreshErr != nil || result.accepted || refreshCalls.Load() != 0 {
		t.Fatalf("marked recovery replayed refresh token: result=%+v err=%v calls=%d", result, refreshErr, refreshCalls.Load())
	}
	if timer != nil {
		t.Fatal("marked recovery with cleared online tokens scheduled a refresh timer")
	}
}

func TestRefreshPreflightMarkerStoreFailureDoesNotCallRealm(t *testing.T) {
	var realmRequests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		realmRequests.Add(1)
		response.Header().Set("content-type", "application/json")
		_, _ = response.Write([]byte(`{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300}`))
	}))
	defer server.Close()
	custody := &refreshRestartProofCustody{
		material: testMaterial("acct-refresh", "access-old", "refresh-old"),
		has:      true,
		storeErr: ErrCustodyUnavailable,
	}
	refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
		RealmBaseURL: server.URL,
		TokenURL:     server.URL + "/api/auth/oauth/token",
		HTTPClient:   server.Client(),
	}))
	service := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("refresh-marker-store-failure"),
		WithRefresher(refresher),
	)
	result, err := service.refreshAccountSessionInternal(context.Background(), true)
	if err != nil || result.accepted ||
		result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_UNAVAILABLE ||
		result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_CUSTODY_UNAVAILABLE {
		t.Fatalf("marker-store-failed refresh = (%+v, %v)", result, err)
	}
	if custody.storeCalls != 1 || realmRequests.Load() != 0 {
		t.Fatalf("marker store calls=%d Realm requests=%d", custody.storeCalls, realmRequests.Load())
	}
	if _, _, ok := service.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
		t.Fatal("marker store failure retained authenticated Runtime identity")
	}
}

func TestRefreshTwoPhaseMarkerSuccessCommitsNewActiveToken(t *testing.T) {
	current := testMaterial("acct-refresh", "access-old", "refresh-old")
	next := testMaterial("acct-refresh", "access-new", "refresh-new")
	custody := &refreshRestartProofCustody{material: current, has: true}
	service := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("refresh-marker-success"),
		WithRefresher(staticRefresher{material: next}),
	)
	result, err := service.refreshAccountSessionInternal(context.Background(), true)
	if err != nil || !result.accepted || result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
		t.Fatalf("two-phase refresh = (%+v, %v)", result, err)
	}
	if custody.storeCalls != 2 || custody.clearCalls != 0 ||
		custody.material.RefreshToken != "refresh-new" ||
		len(custody.material.RefreshTokenHashes) != 0 {
		t.Fatalf("two-phase success custody = %+v", custody)
	}
	restarted := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("refresh-marker-success"),
	)
	if _, _, ok := restarted.AuthenticatedRuntimeSecurityContext(context.Background()); !ok {
		t.Fatal("restart rejected the successfully committed new active token")
	}
}

func TestFailedRefreshClearsDurableCustodyBeforeRestart(t *testing.T) {
	tests := []struct {
		name      string
		refresher func(*testing.T) Refresher
	}{
		{
			name: "current Realm response rejected",
			refresher: func(t *testing.T) Refresher {
				server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
					response.Header().Set("content-type", "application/json")
					_, _ = response.Write([]byte(`{"accessToken":"access-new","refreshToken":"refresh-new","tokenType":"Bearer","expiresIn":300,"identity":"forbidden"}`))
				}))
				t.Cleanup(server.Close)
				return newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
					RealmBaseURL: server.URL,
					TokenURL:     server.URL + "/api/auth/oauth/token",
					HTTPClient:   server.Client(),
				}))
			},
		},
		{
			name: "refresh transport failed",
			refresher: func(*testing.T) Refresher {
				return staticRefresher{err: ErrLoginExchangeFailure}
			},
		},
		{
			name: "next identity invalid",
			refresher: func(*testing.T) Refresher {
				return staticRefresher{material: testMaterial("acct-other", "access-new", "refresh-new")}
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			current := testMaterial("acct-refresh", "access-old", "refresh-old")
			custody := &refreshRestartProofCustody{material: current, has: true}
			service := New(nil,
				WithProductionActivation(),
				WithCustody(custody),
				WithCustodyPartition("refresh-restart-proof"),
				WithRefresher(test.refresher(t)),
			)
			if _, _, ok := service.AuthenticatedRuntimeSecurityContext(context.Background()); !ok {
				t.Fatal("precondition: current custody did not authenticate Runtime")
			}
			result, err := service.refreshAccountSessionInternal(context.Background(), true)
			if err != nil || result.accepted || result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_REAUTH_REQUIRED {
				t.Fatalf("failed refresh result = (%+v, %v)", result, err)
			}
			if custody.clearCalls != 1 || custody.storeCalls != 1 || custody.has || !reflect.DeepEqual(custody.material, AccountMaterial{}) {
				t.Fatalf("failed refresh custody = %+v", custody)
			}

			restarted := New(nil,
				WithProductionActivation(),
				WithCustody(custody),
				WithCustodyPartition("refresh-restart-proof"),
			)
			if restarted.currentState() == runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
				t.Fatal("restart recovered stale material after failed refresh")
			}
			if _, _, ok := restarted.AuthenticatedRuntimeSecurityContext(context.Background()); ok {
				t.Fatal("restart exposed an authenticated security context after failed refresh")
			}
		})
	}
}

type refreshRoundTripFunc func(*http.Request) (*http.Response, error)

func (fn refreshRoundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestRefreshPreDispatchTransientDialAndDNSRetrySucceedsWithoutClearingCredentials(t *testing.T) {
	cases := []struct {
		name string
		err  error
	}{
		{
			name: "dial_op_error",
			err:  &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")},
		},
		{
			name: "dns_lookup_error",
			err:  &net.DNSError{Err: "no such host", Name: "realm.test", IsTemporary: true},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var attempts atomic.Int32
			client := &http.Client{
				Transport: refreshRoundTripFunc(func(req *http.Request) (*http.Response, error) {
					n := attempts.Add(1)
					if n == 1 {
						return nil, tc.err
					}
					return &http.Response{
						StatusCode: http.StatusOK,
						Header:     http.Header{"Content-Type": []string{"application/json"}},
						Body:       io.NopCloser(strings.NewReader(`{"accessToken":"access-rotated","refreshToken":"refresh-rotated","tokenType":"Bearer","expiresIn":300}`)),
						Request:    req,
					}, nil
				}),
			}
			current := testMaterial("acct-refresh", "access-old", "refresh-old")
			custody := &refreshRestartProofCustody{material: current, has: true}
			service := New(nil,
				WithProductionActivation(),
				WithCustody(custody),
				WithCustodyPartition("pre-dispatch-retry-"+tc.name),
				WithRefresher(newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
					RealmBaseURL: "https://realm.test",
					HTTPClient:   client,
				}))),
			)
			stopAccountRefreshTimer(t, service)

			result, err := service.refreshAccountSessionInternal(context.Background(), true)
			if err != nil || !result.accepted || result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
				t.Fatalf("refresh after transient pre-dispatch error = (%+v, %v)", result, err)
			}
			if attempts.Load() != 2 {
				t.Fatalf("attempts = %d, want 2", attempts.Load())
			}
			if custody.clearCalls != 0 || custody.material.RefreshToken != "refresh-rotated" || custody.material.OnlineCredentialsCleared {
				t.Fatalf("custody unexpectedly cleared or unrotated: %+v", custody)
			}
		})
	}
}

func TestRefreshPostDispatchErrorRetriesWithSameAttemptIDAndRecoversOrFencesOnExhaustion(t *testing.T) {
	cases := []struct {
		name  string
		stage func(*httptrace.ClientTrace)
	}{
		{
			name: "wrote_header_field",
			stage: func(trace *httptrace.ClientTrace) {
				if trace != nil && trace.WroteHeaderField != nil {
					trace.WroteHeaderField("Content-Type", []string{"application/json"})
				}
			},
		},
		{
			name: "wrote_headers",
			stage: func(trace *httptrace.ClientTrace) {
				if trace != nil && trace.WroteHeaders != nil {
					trace.WroteHeaders()
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name+"_exhausted_fences_online_credentials", func(t *testing.T) {
			var (
				mu         sync.Mutex
				attemptIDs []string
			)
			client := &http.Client{
				Transport: refreshRoundTripFunc(func(req *http.Request) (*http.Response, error) {
					bodyBytes, _ := io.ReadAll(req.Body)
					var payload realmv1.RefreshTokenDto
					if err := json.Unmarshal(bodyBytes, &payload); err != nil {
						t.Errorf("decode refresh payload: %v", err)
					}
					mu.Lock()
					attemptIDs = append(attemptIDs, payload.AttemptId)
					mu.Unlock()
					tc.stage(httptrace.ContextClientTrace(req.Context()))
					return nil, &net.OpError{Op: "read", Net: "tcp", Err: io.ErrUnexpectedEOF}
				}),
			}
			current := testMaterial("acct-refresh", "access-old", "refresh-old")
			custody := &refreshRestartProofCustody{material: current, has: true}
			service := New(nil,
				WithProductionActivation(),
				WithCustody(custody),
				WithCustodyPartition("post-dispatch-"+tc.name),
				WithRefresher(newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
					RealmBaseURL: "https://realm.test",
					HTTPClient:   client,
				}))),
			)
			stopAccountRefreshTimer(t, service)

			result, err := service.refreshAccountSessionInternal(context.Background(), true)
			if err != nil || result.accepted {
				t.Fatalf("post-dispatch refresh = (%+v, %v), want ambiguous failure", result, err)
			}
			wantAttempts := len(refreshRetryBackoffs) + 1
			if len(attemptIDs) != wantAttempts {
				t.Fatalf("post-dispatch refresh attempts = %d, want %d", len(attemptIDs), wantAttempts)
			}
			if len(attemptIDs[0]) < 16 {
				t.Fatalf("attemptId too short: %q", attemptIDs[0])
			}
			for i := 1; i < len(attemptIDs); i++ {
				if attemptIDs[i] != attemptIDs[0] {
					t.Fatalf("attempt %d used attemptId %q, want %q", i, attemptIDs[i], attemptIDs[0])
				}
			}
			if result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_REFRESH_OUTCOME_AMBIGUOUS {
				t.Fatalf("post-dispatch accountReasonCode = %s, want REFRESH_OUTCOME_AMBIGUOUS", result.accountReasonCode)
			}
			if !custody.material.OnlineCredentialsCleared {
				t.Fatalf("post-dispatch ambiguous failure did not fence online credentials: %+v", custody.material)
			}
		})

		t.Run(tc.name+"_recovers_on_retry_with_same_attempt_id", func(t *testing.T) {
			var (
				mu         sync.Mutex
				attemptIDs []string
			)
			client := &http.Client{
				Transport: refreshRoundTripFunc(func(req *http.Request) (*http.Response, error) {
					bodyBytes, _ := io.ReadAll(req.Body)
					var payload realmv1.RefreshTokenDto
					if err := json.Unmarshal(bodyBytes, &payload); err != nil {
						t.Errorf("decode refresh payload: %v", err)
					}
					mu.Lock()
					attemptIDs = append(attemptIDs, payload.AttemptId)
					call := len(attemptIDs)
					mu.Unlock()
					tc.stage(httptrace.ContextClientTrace(req.Context()))
					if call == 1 {
						return nil, io.ErrUnexpectedEOF
					}
					return &http.Response{
						StatusCode: http.StatusOK,
						Header:     http.Header{"Content-Type": []string{"application/json"}},
						Body:       io.NopCloser(strings.NewReader(`{"accessToken":"access-recovered","refreshToken":"refresh-recovered","tokenType":"Bearer","expiresIn":300}`)),
					}, nil
				}),
			}
			refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
				RealmBaseURL: "https://realm.test",
				HTTPClient:   client,
			}))
			got, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
			if err != nil {
				t.Fatalf("post-dispatch retry refresh failed: %v", err)
			}
			if got.AccessToken != "access-recovered" || got.RefreshToken != "refresh-recovered" {
				t.Fatalf("unexpected recovered tokens: %+v", got)
			}
			if len(attemptIDs) != 2 || attemptIDs[0] == "" || attemptIDs[0] != attemptIDs[1] {
				t.Fatalf("attemptIDs = %v, want 2 identical non-empty attempt IDs", attemptIDs)
			}
		})
	}
}

func TestRefreshGateway502And503RetryWithSameAttemptIDAndNeverDowngradeAmbiguous(t *testing.T) {
	for _, statusCode := range []int{http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout} {
		t.Run(fmt.Sprintf("http_%d_recovers_on_retry", statusCode), func(t *testing.T) {
			var (
				mu         sync.Mutex
				attemptIDs []string
			)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload realmv1.RefreshTokenDto
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Errorf("decode refresh payload: %v", err)
				}
				mu.Lock()
				attemptIDs = append(attemptIDs, payload.AttemptId)
				call := len(attemptIDs)
				mu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				if call == 1 {
					w.WriteHeader(statusCode)
					_, _ = w.Write([]byte(`{"statusCode":503,"message":"unavailable","reasonCode":"AUTH_TOKEN_VERIFICATION_UNAVAILABLE","traceId":"t-gw"}`))
					return
				}
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"accessToken":"access-gw-ok","refreshToken":"refresh-gw-ok","tokenType":"Bearer","expiresIn":300}`))
			}))
			defer server.Close()

			refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
				RealmBaseURL: server.URL,
				HTTPClient:   server.Client(),
			}))
			got, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
			if err != nil {
				t.Fatalf("http %d refresh recovery failed: %v", statusCode, err)
			}
			if got.RefreshToken != "refresh-gw-ok" {
				t.Fatalf("http %d recovered refresh token = %q, want refresh-gw-ok", statusCode, got.RefreshToken)
			}
			if len(attemptIDs) != 2 || attemptIDs[0] == "" || attemptIDs[0] != attemptIDs[1] {
				t.Fatalf("http %d attemptIDs = %v, want 2 identical IDs", statusCode, attemptIDs)
			}
		})

		t.Run(fmt.Sprintf("http_%d_exhausted_stays_ambiguous", statusCode), func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				attempts.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(statusCode)
				_, _ = w.Write([]byte(`{"statusCode":503,"message":"unavailable","reasonCode":"AUTH_TOKEN_VERIFICATION_UNAVAILABLE","traceId":"t-gw"}`))
			}))
			defer server.Close()

			refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
				RealmBaseURL: server.URL,
				HTTPClient:   server.Client(),
			}))
			_, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
			wantAttempts := int32(len(refreshRetryBackoffs) + 1)
			if attempts.Load() != wantAttempts {
				t.Fatalf("http %d refresh attempts = %d, want %d", statusCode, attempts.Load(), wantAttempts)
			}
			if refreshFailureDispositionOf(err) != refreshFailureOutcomeAmbiguous {
				t.Fatalf("http %d refresh disposition = %v, want OutcomeAmbiguous (err=%v)", statusCode, refreshFailureDispositionOf(err), err)
			}
		})
	}

	t.Run("ambiguous_attempt_followed_by_pre_dispatch_or_429_never_downgrades", func(t *testing.T) {
		var calls atomic.Int32
		client := &http.Client{
			Transport: refreshRoundTripFunc(func(req *http.Request) (*http.Response, error) {
				call := calls.Add(1)
				if call == 1 {
					if trace := httptrace.ContextClientTrace(req.Context()); trace != nil && trace.WroteHeaders != nil {
						trace.WroteHeaders()
					}
					return nil, io.ErrUnexpectedEOF
				}
				return &http.Response{
					StatusCode: http.StatusTooManyRequests,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(strings.NewReader(`{"statusCode":429,"message":"rate limited","reasonCode":"AUTH_RATE_LIMITED","traceId":"t-429"}`)),
				}, nil
			}),
		}
		refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
			RealmBaseURL: "https://realm.test",
			HTTPClient:   client,
		}))
		_, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
		if calls.Load() != 2 {
			t.Fatalf("calls = %d, want 2", calls.Load())
		}
		if refreshFailureDispositionOf(err) != refreshFailureOutcomeAmbiguous {
			t.Fatalf("disposition after ambiguous->429 = %v, want OutcomeAmbiguous (err=%v)", refreshFailureDispositionOf(err), err)
		}
	})

	t.Run("401_replay_and_429_rate_limited_never_retry", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			statusCode int
			body       string
			want       refreshFailureDisposition
		}{
			{
				name:       "401_replay_detected",
				statusCode: http.StatusUnauthorized,
				body:       `{"statusCode":401,"message":"revoked","reasonCode":"AUTH_REFRESH_TOKEN_REPLAY_DETECTED","traceId":"t-replay"}`,
				want:       refreshFailureTokenInvalid,
			},
			{
				name:       "429_rate_limited",
				statusCode: http.StatusTooManyRequests,
				body:       `{"statusCode":429,"message":"rate limited","reasonCode":"AUTH_RATE_LIMITED","traceId":"t-429"}`,
				want:       refreshFailurePreDispatch,
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var attempts atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					attempts.Add(1)
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.statusCode)
					_, _ = w.Write([]byte(tc.body))
				}))
				defer server.Close()

				refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
					RealmBaseURL: server.URL,
					HTTPClient:   server.Client(),
				}))
				_, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
				if attempts.Load() != 1 {
					t.Fatalf("%s attempts = %d, want 1", tc.name, attempts.Load())
				}
				if refreshFailureDispositionOf(err) != tc.want {
					t.Fatalf("%s disposition = %v, want %v (err=%v)", tc.name, refreshFailureDispositionOf(err), tc.want, err)
				}
			})
		}
	})
}

func TestRefreshDisableKeepAlivesAvoidsStaleIdleConnectionCredentialWipe(t *testing.T) {
	var (
		mu              sync.Mutex
		conns           []net.Conn
		healthRemote    string
		refreshRemote   string
		refreshCloseHdr bool
	)
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		healthRemote = r.RemoteAddr
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/api/auth/refresh", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		refreshRemote = r.RemoteAddr
		refreshCloseHdr = r.Close
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"accessToken":"access-fresh-conn","refreshToken":"refresh-fresh-conn","tokenType":"Bearer","expiresIn":300}`))
	})
	server := httptest.NewUnstartedServer(mux)
	server.Config.ConnState = func(c net.Conn, state http.ConnState) {
		if state == http.StateNew {
			mu.Lock()
			conns = append(conns, c)
			mu.Unlock()
		}
	}
	server.Start()
	defer server.Close()

	// Shared keep-alive transport mimicking production Realm HTTP client.
	baseTransport := &http.Transport{
		DisableKeepAlives: false,
		MaxIdleConns:      4,
	}
	sharedClient := &http.Client{Transport: baseTransport}
	defer baseTransport.CloseIdleConnections()

	// Warm an idle keep-alive socket on sharedClient.
	healthResp, err := sharedClient.Get(server.URL + "/api/health")
	if err != nil {
		t.Fatalf("warm keep-alive connection: %v", err)
	}
	_, _ = io.ReadAll(healthResp.Body)
	_ = healthResp.Body.Close()

	// Silently close the server side of all accepted connections so the pooled idle socket is dead.
	mu.Lock()
	for _, c := range conns {
		_ = c.Close()
	}
	mu.Unlock()

	current := testMaterial("acct-refresh", "access-old", "refresh-old")
	custody := &refreshRestartProofCustody{material: current, has: true}
	service := New(nil,
		WithProductionActivation(),
		WithCustody(custody),
		WithCustodyPartition("disable-keep-alives"),
		WithRefresher(newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
			RealmBaseURL: server.URL,
			HTTPClient:   sharedClient,
		}))),
	)
	stopAccountRefreshTimer(t, service)

	result, err := service.refreshAccountSessionInternal(context.Background(), true)
	if err != nil || !result.accepted || result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED {
		t.Fatalf("refresh with dead idle keep-alive socket failed = (%+v, %v)", result, err)
	}
	if custody.material.RefreshToken != "refresh-fresh-conn" || custody.material.OnlineCredentialsCleared {
		t.Fatalf("refresh wiped or failed to rotate credentials: %+v", custody.material)
	}
	mu.Lock()
	gotHealthRemote := healthRemote
	gotRefreshRemote := refreshRemote
	gotRefreshClose := refreshCloseHdr
	mu.Unlock()
	if !gotRefreshClose {
		t.Fatal("POST /api/auth/refresh did not disable keep-alives (expected Connection: close)")
	}
	if gotHealthRemote == "" || gotRefreshRemote == "" || gotHealthRemote == gotRefreshRemote {
		t.Fatalf("POST /api/auth/refresh reused pooled socket: health=%q refresh=%q", gotHealthRemote, gotRefreshRemote)
	}
	if baseTransport.DisableKeepAlives {
		t.Fatal("realmTokenRefresher mutated caller-owned http.Transport.DisableKeepAlives")
	}
}

func TestRefreshRecoveryBudgetStopsBeforeRealmWindowAndPreservesLocalIdentity(t *testing.T) {
	t.Run("simulated_20s_stalls_cap_attempt_context_and_stop_within_45s", func(t *testing.T) {
		t0 := time.Date(2026, 12, 6, 0, 0, 0, 0, time.UTC)
		var (
			mu              sync.Mutex
			now             = t0
			attemptElapsed  []time.Duration
			attemptHeadroom []time.Duration
		)
		nowFn := func() time.Time {
			mu.Lock()
			defer mu.Unlock()
			return now
		}
		advance := func(d time.Duration) {
			mu.Lock()
			now = now.Add(d)
			mu.Unlock()
		}

		client := &http.Client{
			Transport: refreshRoundTripFunc(func(req *http.Request) (*http.Response, error) {
				mu.Lock()
				elapsed := now.Sub(t0)
				attemptElapsed = append(attemptElapsed, elapsed)
				call := len(attemptElapsed)
				mu.Unlock()

				deadline, ok := req.Context().Deadline()
				if !ok {
					t.Errorf("attempt %d missing recovery budget context deadline", call)
				} else {
					mu.Lock()
					attemptHeadroom = append(attemptHeadroom, time.Until(deadline))
					mu.Unlock()
				}
				if trace := httptrace.ContextClientTrace(req.Context()); trace != nil && trace.WroteHeaders != nil {
					trace.WroteHeaders()
				}
				// Mirror Realm's 60s non-extending recovery window: any retry past 60s
				// triggers 401 AUTH_REFRESH_TOKEN_REPLAY_DETECTED and family revocation.
				if elapsed >= 60*time.Second {
					return &http.Response{
						StatusCode: http.StatusUnauthorized,
						Header:     http.Header{"Content-Type": []string{"application/json"}},
						Body:       io.NopCloser(strings.NewReader(`{"statusCode":401,"message":"replay","reasonCode":"AUTH_REFRESH_TOKEN_REPLAY_DETECTED","traceId":"t-late"}`)),
					}, nil
				}
				if call <= 2 {
					advance(20 * time.Second)
				} else {
					advance(5 * time.Second)
				}
				return nil, context.DeadlineExceeded
			}),
		}

		refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
			RealmBaseURL: "https://realm.test",
			HTTPClient:   client,
		}))
		refresher.now = nowFn

		current := testMaterial("acct-refresh", "access-old", "refresh-old")
		custody := &refreshRestartProofCustody{material: current, has: true}
		service := New(nil,
			WithProductionActivation(),
			WithCustody(custody),
			WithCustodyPartition("refresh-recovery-budget"),
			WithRefresher(refresher),
		)
		stopAccountRefreshTimer(t, service)

		result, err := service.refreshAccountSessionInternal(context.Background(), true)
		if err != nil || result.accepted {
			t.Fatalf("budget-exhausted refresh = (%+v, %v), want ambiguous failure", result, err)
		}
		if len(attemptElapsed) != 3 {
			t.Fatalf("dispatched attempts = %d (%v), want 3 (4th retry must not cross recovery budget)", len(attemptElapsed), attemptElapsed)
		}
		for i, elapsed := range attemptElapsed {
			if elapsed >= defaultRefreshRecoveryBudget {
				t.Fatalf("attempt %d dispatched at %v >= %v", i, elapsed, defaultRefreshRecoveryBudget)
			}
		}
		if len(attemptHeadroom) != 3 || attemptHeadroom[2] > 5*time.Second+250*time.Millisecond {
			t.Fatalf("attempt 2 context deadline was not capped to remaining budget (5s): %v", attemptHeadroom)
		}
		if result.state != runtimev1.AccountSessionState_ACCOUNT_SESSION_STATE_AUTHENTICATED ||
			result.accountReasonCode != runtimev1.AccountReasonCode_ACCOUNT_REASON_CODE_REFRESH_OUTCOME_AMBIGUOUS {
			t.Fatalf("budget-exhausted result = %+v, want AUTHENTICATED + REFRESH_OUTCOME_AMBIGUOUS", result)
		}
		if custody.clearCalls != 0 || !custody.material.OnlineCredentialsCleared {
			t.Fatalf("budget exhaustion wiped local identity instead of fencing online credentials: %+v", custody)
		}
	})

	t.Run("remaining_budget_smaller_than_backoff_stops_immediately", func(t *testing.T) {
		var attempts atomic.Int32
		client := &http.Client{
			Transport: refreshRoundTripFunc(func(req *http.Request) (*http.Response, error) {
				attempts.Add(1)
				return &http.Response{
					StatusCode: http.StatusServiceUnavailable,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(strings.NewReader(`{"statusCode":503,"message":"unavailable","reasonCode":"AUTH_TOKEN_VERIFICATION_UNAVAILABLE","traceId":"t-budget"}`)),
					Request:    req,
				}, nil
			}),
		}
		refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
			RealmBaseURL: "https://realm.test",
			HTTPClient:   client,
		}))
		refresher.recoveryBudget = 80 * time.Millisecond

		start := time.Now()
		_, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
		elapsed := time.Since(start)
		if attempts.Load() != 1 {
			t.Fatalf("attempts = %d, want 1 when remaining budget cannot fit backoff", attempts.Load())
		}
		if refreshFailureDispositionOf(err) != refreshFailureOutcomeAmbiguous {
			t.Fatalf("disposition = %v, want OutcomeAmbiguous (err=%v)", refreshFailureDispositionOf(err), err)
		}
		if elapsed >= refreshRetryBackoffs[0] {
			t.Fatalf("Refresh slept backoff despite insufficient recovery budget: elapsed=%v backoff=%v", elapsed, refreshRetryBackoffs[0])
		}
	})

	t.Run("stalled_server_cancelled_by_recovery_budget_without_retry", func(t *testing.T) {
		var attempts atomic.Int32
		release := make(chan struct{})
		server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			attempts.Add(1)
			_, _ = io.Copy(io.Discard, r.Body)
			select {
			case <-r.Context().Done():
			case <-release:
			}
		}))
		defer server.Close()
		defer close(release)

		refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
			RealmBaseURL: server.URL,
			HTTPClient:   &http.Client{},
		}))
		refresher.recoveryBudget = 80 * time.Millisecond

		start := time.Now()
		_, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
		elapsed := time.Since(start)
		if attempts.Load() != 1 {
			t.Fatalf("attempts = %d, want 1 after recovery budget cancelled stalled request", attempts.Load())
		}
		if refreshFailureDispositionOf(err) != refreshFailureOutcomeAmbiguous {
			t.Fatalf("disposition = %v, want OutcomeAmbiguous (err=%v)", refreshFailureDispositionOf(err), err)
		}
		if elapsed > time.Second {
			t.Fatalf("stalled refresh took %v, expected cancellation near 80ms recovery budget", elapsed)
		}
	})

	t.Run("pre_dispatch_budget_exhaustion_preserves_pre_dispatch_disposition", func(t *testing.T) {
		var attempts atomic.Int32
		client := &http.Client{
			Transport: refreshRoundTripFunc(func(_ *http.Request) (*http.Response, error) {
				attempts.Add(1)
				return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
			}),
		}
		refresher := newRealmTokenRefresher(resolveProductionConfig(ProductionConfig{
			RealmBaseURL: "https://realm.test",
			HTTPClient:   client,
		}))
		refresher.recoveryBudget = 80 * time.Millisecond

		_, err := refresher.Refresh(context.Background(), testMaterial("acct-refresh", "access-old", "refresh-old"))
		if attempts.Load() != 1 {
			t.Fatalf("attempts = %d, want 1", attempts.Load())
		}
		if refreshFailureDispositionOf(err) != refreshFailurePreDispatch {
			t.Fatalf("disposition = %v, want PreDispatch (err=%v)", refreshFailureDispositionOf(err), err)
		}
	})
}
