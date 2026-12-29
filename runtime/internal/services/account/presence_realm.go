package account

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

const (
	realmPresenceCallbackPath    = "/oauth/callback"
	realmPresenceCallbackPortMin = 32_768
	realmPresenceCallbackPortMax = 49_151
)

type realmOAuthPresenceProviderConfig struct {
	AuthorizationURL string
	TokenURL         string
	ClientID         string
	HTTPClient       *http.Client
	OpenURL          func(context.Context, string) error
	Now              func() time.Time
	Timeout          time.Duration
}

type realmOAuthPresenceProvider struct {
	authorizationURL string
	exchanger        realmOAuthExchanger
	logoutURL        string
	clientID         string
	openURL          func(context.Context, string) error
	now              func() time.Time
	timeout          time.Duration
}

type realmPresenceCallback struct {
	code  string
	state string
	err   error
}

func newRealmOAuthPresenceProvider(cfg realmOAuthPresenceProviderConfig) hostPresenceProvider {
	authorizationURL := normalizeOAuthAuthorizeEndpoint(cfg.AuthorizationURL)
	tokenURL := strings.TrimSpace(cfg.TokenURL)
	logoutURL := realmv1.LogoutOperation.ResolveBaseURL(tokenURL)
	clientID := strings.TrimSpace(cfg.ClientID)
	if authorizationURL == "" || logoutURL == "" || clientID == "" {
		return nil
	}
	client := http.Client{Timeout: 20 * time.Second}
	if cfg.HTTPClient != nil {
		client = *cfg.HTTPClient
	}
	// Realm prioritizes browser cookies over the logout body. This exchange
	// and its cleanup must only operate on the one temporary login.
	client.Jar = nil
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	openURL := cfg.OpenURL
	if openURL == nil {
		openURL = openExternalURL
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	timeout := cfg.Timeout
	if timeout <= 0 {
		timeout = 2 * time.Minute
	}
	return realmOAuthPresenceProvider{
		authorizationURL: authorizationURL,
		exchanger:        realmOAuthExchanger{httpClient: &client, tokenURL: tokenURL},
		logoutURL:        logoutURL,
		clientID:         clientID,
		openURL:          openURL,
		now:              now,
		timeout:          timeout,
	}
}

func (p realmOAuthPresenceProvider) RequestHostPresence(ctx context.Context, request hostPresenceRequest) (hostPresenceResult, error) {
	accountID := strings.TrimSpace(request.AccountID)
	purpose := strings.TrimSpace(request.Purpose)
	if accountID == "" || purpose == "" {
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, nil
	}
	callback, err := p.startLoopbackCallback(ctx)
	if err != nil {
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, err
	}
	defer callback.close()

	attempt := LoginAttempt{
		State:        randomToken(),
		Nonce:        randomToken(),
		PKCEVerifier: randomToken(),
		RedirectURI:  callback.redirectURI,
		ExpiresAt:    p.now().UTC().Add(p.timeout),
	}
	attempt.PKCEChallenge = pkceChallenge(attempt.PKCEVerifier)

	authorizationURL, err := p.authorizationURLForPresence(attempt, purpose)
	if err != nil {
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, err
	}
	openURL := p.openURL
	if request.BrowserLauncher != nil {
		openURL = request.BrowserLauncher
	}
	if err := openURL(ctx, authorizationURL); err != nil {
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, err
	}
	received, err := callback.wait(ctx, p.timeout)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return hostPresenceResult{
				Outcome: hostPresenceRejected,
				Method:  runtimev1.PresenceVerificationMethod_PRESENCE_VERIFICATION_METHOD_NIMI_REAUTH,
			}, nil
		}
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, err
	}
	if received.err != nil || received.code == "" || received.state != attempt.State {
		return hostPresenceResult{
			Outcome: hostPresenceRejected,
			Method:  runtimev1.PresenceVerificationMethod_PRESENCE_VERIFICATION_METHOD_NIMI_REAUTH,
		}, nil
	}
	material, err := p.exchanger.exchangeForm(ctx, realmv1.OAuthTokenRequestDto{
		GrantType: "authorization_code", ClientId: p.clientID, Code: received.code,
		CodeVerifier: attempt.PKCEVerifier, RedirectUri: attempt.RedirectURI,
	})
	if err != nil {
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, err
	}
	if err := p.endPresenceSession(ctx, material.RefreshToken); err != nil {
		return hostPresenceResult{Outcome: hostPresenceUnavailable}, err
	}
	if material.AccountID != accountID {
		return hostPresenceResult{
			Outcome: hostPresenceRejected,
			Method:  runtimev1.PresenceVerificationMethod_PRESENCE_VERIFICATION_METHOD_NIMI_REAUTH,
		}, nil
	}
	return hostPresenceResult{
		Outcome: hostPresenceVerified,
		Method:  runtimev1.PresenceVerificationMethod_PRESENCE_VERIFICATION_METHOD_NIMI_REAUTH,
	}, nil
}

func (p realmOAuthPresenceProvider) authorizationURLForPresence(attempt LoginAttempt, purpose string) (string, error) {
	u, err := url.Parse(p.authorizationURL)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("response_type", "code")
	q.Set("client_id", p.clientID)
	q.Set("redirect_uri", attempt.RedirectURI)
	q.Set("code_challenge", attempt.PKCEChallenge)
	q.Set("code_challenge_method", "S256")
	q.Set("state", attempt.State)
	q.Set("prompt", "login")
	q.Set("presence_purpose", purpose)
	q.Set("presence_nonce", attempt.Nonce)
	u.RawQuery = q.Encode()
	u.Fragment = ""
	return u.String(), nil
}

func (p realmOAuthPresenceProvider) endPresenceSession(ctx context.Context, refreshToken string) error {
	// A cancellation after exchange must not skip cleanup or leave it unbounded.
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	op := realmv1.LogoutOperation
	body, err := json.Marshal(realmv1.LogoutSessionDto{RefreshToken: refreshToken})
	if err != nil {
		return fmt.Errorf("encode presence logout: %w", err)
	}
	req, err := http.NewRequestWithContext(cleanup, op.Method(), p.logoutURL, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("prepare presence logout: %w", err)
	}
	req.Header.Set("content-type", op.RequestContentType())
	resp, err := p.exchanger.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("end presence session: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != op.SuccessStatus() {
		return fmt.Errorf("end presence session: HTTP %d", resp.StatusCode)
	}
	return nil
}

type realmPresenceLoopback struct {
	redirectURI string
	server      *http.Server
	callbacks   <-chan realmPresenceCallback
}

func (p realmOAuthPresenceProvider) startLoopbackCallback(ctx context.Context) (realmPresenceLoopback, error) {
	listener, err := listenRealmPresenceLoopback()
	if err != nil {
		return realmPresenceLoopback{}, err
	}
	callbacks := make(chan realmPresenceCallback, 1)
	redirectURI := "http://" + listener.Addr().String() + realmPresenceCallbackPath
	server := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != realmPresenceCallbackPath {
				http.NotFound(w, r)
				return
			}
			result := realmPresenceCallback{
				code:  strings.TrimSpace(r.URL.Query().Get("code")),
				state: strings.TrimSpace(r.URL.Query().Get("state")),
			}
			if result.code == "" || result.state == "" {
				result.err = ErrLoginExchangeFailure
			}
			select {
			case callbacks <- result:
			default:
			}
			w.Header().Set("content-type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte("<!doctype html><title>Nimi</title><body>Presence verification received. You can close this window.</body>"))
		}),
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	go func() {
		if serveErr := server.Serve(listener); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			select {
			case callbacks <- realmPresenceCallback{err: serveErr}:
			default:
			}
		}
	}()
	return realmPresenceLoopback{redirectURI: redirectURI, server: server, callbacks: callbacks}, nil
}

func listenRealmPresenceLoopback() (net.Listener, error) {
	portCount := realmPresenceCallbackPortMax - realmPresenceCallbackPortMin + 1
	startOffset := int(time.Now().UnixNano() % int64(portCount))
	var lastErr error
	for offset := 0; offset < portCount; offset++ {
		port := realmPresenceCallbackPortMin + (startOffset+offset)%portCount
		listener, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			return listener, nil
		}
		lastErr = err
	}
	return nil, fmt.Errorf("allocate Realm presence callback in %d-%d: %w", realmPresenceCallbackPortMin, realmPresenceCallbackPortMax, lastErr)
}

func (l realmPresenceLoopback) wait(ctx context.Context, timeout time.Duration) (realmPresenceCallback, error) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case result := <-l.callbacks:
		return result, result.err
	case <-ctx.Done():
		return realmPresenceCallback{}, ctx.Err()
	case <-timer.C:
		return realmPresenceCallback{}, context.DeadlineExceeded
	}
}

func (l realmPresenceLoopback) close() {
	shutdownCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = l.server.Shutdown(shutdownCtx)
}
