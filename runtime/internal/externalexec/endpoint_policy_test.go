package externalexec

import (
	"context"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

type stubResolver struct {
	hosts map[string][]string
	calls atomic.Int32
}

func (r *stubResolver) LookupHost(_ context.Context, host string) ([]string, error) {
	r.calls.Add(1)
	if ips, ok := r.hosts[strings.ToLower(host)]; ok {
		return append([]string(nil), ips...), nil
	}
	return nil, errors.New("no such host")
}

func TestValidateBaseURL_LocalityRules(t *testing.T) {
	resolver := &stubResolver{
		hosts: map[string][]string{
			"localhost":             {"127.0.0.1", "::1"},
			"evil-loopback.example": {"127.0.0.1"},
			"gpu-box.lan":           {"192.168.1.20"},
			"mixed-lan.lan":         {"192.168.1.20", "169.254.169.254"},
			"public-in-lan.lan":     {"93.184.216.34"},
			"cloud.comfy.org":       {"93.184.216.34"},
			"cloud-mixed.example":   {"93.184.216.34", "10.0.0.5"},
			"cloud-meta.example":    {"169.254.169.254"},
			"cloud-loop.example":    {"127.0.0.1"},
		},
	}

	cases := []struct {
		name     string
		locality Locality
		rawURL   string
		wantOK   bool
		wantURL  string
	}{
		// same_host valid
		{name: "same_host ipv4 http", locality: LocalitySameHost, rawURL: "http://127.0.0.1:8188/", wantOK: true, wantURL: "http://127.0.0.1:8188"},
		{name: "same_host ipv4 https", locality: LocalitySameHost, rawURL: "https://127.0.0.1:8443/api/", wantOK: true, wantURL: "https://127.0.0.1:8443/api"},
		{name: "same_host ipv6 loopback", locality: LocalitySameHost, rawURL: "http://[::1]:11434", wantOK: true, wantURL: "http://[::1]:11434"},
		{name: "same_host localhost", locality: LocalitySameHost, rawURL: "http://localhost:11434", wantOK: true, wantURL: "http://localhost:11434"},
		// same_host invalid
		{name: "same_host rejects non-localhost DNS resolving to loopback", locality: LocalitySameHost, rawURL: "http://evil-loopback.example:8188", wantOK: false},
		{name: "same_host rejects lan ip", locality: LocalitySameHost, rawURL: "http://192.168.1.20:8188", wantOK: false},
		{name: "same_host rejects metadata ip", locality: LocalitySameHost, rawURL: "http://169.254.169.254/latest", wantOK: false},
		{name: "same_host rejects ipv4-mapped metadata", locality: LocalitySameHost, rawURL: "http://[::ffff:169.254.169.254]:80", wantOK: false},
		{name: "same_host rejects public ip", locality: LocalitySameHost, rawURL: "https://93.184.216.34", wantOK: false},
		{name: "same_host rejects unspecified", locality: LocalitySameHost, rawURL: "http://0.0.0.0:8188", wantOK: false},
		{name: "same_host rejects userinfo", locality: LocalitySameHost, rawURL: "http://user:pass@127.0.0.1:8188", wantOK: false}, // pragma: allowlist secret -- synthetic URL credentials for the rejection test
		{name: "same_host rejects query string", locality: LocalitySameHost, rawURL: "http://127.0.0.1:8188?foo=bar", wantOK: false},
		{name: "same_host rejects fragment", locality: LocalitySameHost, rawURL: "http://127.0.0.1:8188#frag", wantOK: false},
		{name: "same_host rejects ftp scheme", locality: LocalitySameHost, rawURL: "ftp://127.0.0.1:21", wantOK: false},

		// lan valid
		{name: "lan 10/8 http", locality: LocalityLAN, rawURL: "http://10.0.0.5:8188", wantOK: true, wantURL: "http://10.0.0.5:8188"},
		{name: "lan 172.16/12 http", locality: LocalityLAN, rawURL: "http://172.16.12.34:11434", wantOK: true, wantURL: "http://172.16.12.34:11434"},
		{name: "lan 192.168/16 http", locality: LocalityLAN, rawURL: "http://192.168.1.20:8188/", wantOK: true, wantURL: "http://192.168.1.20:8188"},
		{name: "lan 192.168/16 https", locality: LocalityLAN, rawURL: "https://192.168.1.20:8443", wantOK: true, wantURL: "https://192.168.1.20:8443"},
		{name: "lan ipv6 ULA", locality: LocalityLAN, rawURL: "http://[fd12:3456:789a::1]:8188", wantOK: true, wantURL: "http://[fd12:3456:789a::1]:8188"},
		{name: "lan dns hostname", locality: LocalityLAN, rawURL: "http://gpu-box.lan:8188", wantOK: true, wantURL: "http://gpu-box.lan:8188"},
		// lan invalid
		{name: "lan rejects cloud metadata 169.254.169.254", locality: LocalityLAN, rawURL: "http://169.254.169.254", wantOK: false},
		{name: "lan rejects link-local 169.254.1.1", locality: LocalityLAN, rawURL: "http://169.254.1.1:8188", wantOK: false},
		{name: "lan rejects ipv6 link-local fe80", locality: LocalityLAN, rawURL: "http://[fe80::1]:8188", wantOK: false},
		{name: "lan rejects ipv4-mapped metadata", locality: LocalityLAN, rawURL: "http://[::ffff:169.254.169.254]:8188", wantOK: false},
		{name: "lan rejects mixed dns with metadata", locality: LocalityLAN, rawURL: "http://mixed-lan.lan:8188", wantOK: false},
		{name: "lan rejects loopback", locality: LocalityLAN, rawURL: "http://127.0.0.1:8188", wantOK: false},
		{name: "lan rejects public ip", locality: LocalityLAN, rawURL: "http://8.8.8.8:8188", wantOK: false},
		{name: "lan rejects dns resolving to public", locality: LocalityLAN, rawURL: "http://public-in-lan.lan:8188", wantOK: false},
		{name: "lan rejects multicast", locality: LocalityLAN, rawURL: "http://224.0.0.1:8188", wantOK: false},
		{name: "lan rejects unspecified", locality: LocalityLAN, rawURL: "http://0.0.0.0:8188", wantOK: false},
		{name: "lan rejects broadcast", locality: LocalityLAN, rawURL: "http://255.255.255.255:8188", wantOK: false},
		{name: "lan rejects CGNAT", locality: LocalityLAN, rawURL: "http://100.64.0.1:8188", wantOK: false},

		// cloud valid
		{name: "cloud https public", locality: LocalityCloud, rawURL: "https://cloud.comfy.org/", wantOK: true, wantURL: "https://cloud.comfy.org"},
		// cloud invalid
		{name: "cloud rejects http scheme", locality: LocalityCloud, rawURL: "http://cloud.comfy.org", wantOK: false},
		{name: "cloud rejects loopback literal", locality: LocalityCloud, rawURL: "https://127.0.0.1:8443", wantOK: false},
		{name: "cloud rejects ipv6 loopback", locality: LocalityCloud, rawURL: "https://[::1]:8443", wantOK: false},
		{name: "cloud rejects lan 10/8", locality: LocalityCloud, rawURL: "https://10.0.0.1", wantOK: false},
		{name: "cloud rejects lan 172.16/12", locality: LocalityCloud, rawURL: "https://172.16.0.1", wantOK: false},
		{name: "cloud rejects lan 192.168/16", locality: LocalityCloud, rawURL: "https://192.168.1.20", wantOK: false},
		{name: "cloud rejects ipv6 ULA", locality: LocalityCloud, rawURL: "https://[fd00::1]", wantOK: false},
		{name: "cloud rejects metadata", locality: LocalityCloud, rawURL: "https://169.254.169.254", wantOK: false},
		{name: "cloud rejects ipv6 link-local", locality: LocalityCloud, rawURL: "https://[fe80::1]", wantOK: false},
		{name: "cloud rejects ipv4-mapped private", locality: LocalityCloud, rawURL: "https://[::ffff:10.0.0.1]", wantOK: false},
		{name: "cloud rejects dns with mixed private ip", locality: LocalityCloud, rawURL: "https://cloud-mixed.example", wantOK: false},
		{name: "cloud rejects dns resolving to metadata", locality: LocalityCloud, rawURL: "https://cloud-meta.example", wantOK: false},
		{name: "cloud rejects dns resolving to loopback", locality: LocalityCloud, rawURL: "https://cloud-loop.example", wantOK: false},
		{name: "cloud rejects multicast", locality: LocalityCloud, rawURL: "https://224.0.0.1", wantOK: false},
		{name: "cloud rejects unspecified", locality: LocalityCloud, rawURL: "https://0.0.0.0", wantOK: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ValidateBaseURLWithResolver(context.Background(), resolver, tc.locality, tc.rawURL)
			if tc.wantOK {
				if err != nil {
					t.Fatalf("expected valid URL, got error: %v", err)
				}
				if got != tc.wantURL {
					t.Fatalf("normalized URL = %q, want %q", got, tc.wantURL)
				}
				return
			}
			if err == nil {
				t.Fatalf("expected policy rejection for (%s, %q), got %q", tc.locality, tc.rawURL, got)
			}
			if !errors.Is(err, ErrEndpointPolicyRejected) {
				t.Fatalf("expected ErrEndpointPolicyRejected, got %v", err)
			}
			reason, ok := grpcerr.ExtractReasonCode(err)
			if !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
				t.Fatalf("expected reason AI_PROVIDER_ENDPOINT_FORBIDDEN, got %v (ok=%v)", reason, ok)
			}
		})
	}
}

func TestValidateBaseURL_LocalhostPoisonedDNSRejected(t *testing.T) {
	poisoned := &stubResolver{
		hosts: map[string][]string{
			"localhost": {"127.0.0.1", "169.254.169.254"},
		},
	}
	_, err := ValidateBaseURLWithResolver(context.Background(), poisoned, LocalitySameHost, "http://localhost:8188")
	if !errors.Is(err, ErrEndpointPolicyRejected) {
		t.Fatalf("expected ErrEndpointPolicyRejected for poisoned localhost DNS, got %v", err)
	}
}

func TestValidateWebSocketURL(t *testing.T) {
	if err := ValidateWebSocketURL(context.Background(), LocalitySameHost, "ws://127.0.0.1:8188/ws?clientId=abc"); err != nil {
		t.Fatalf("same_host ws should pass: %v", err)
	}
	if err := ValidateWebSocketURL(context.Background(), LocalityLAN, "ws://192.168.1.20:8188/ws?clientId=abc"); err != nil {
		t.Fatalf("lan ws should pass: %v", err)
	}
	if err := ValidateWebSocketURL(context.Background(), LocalityCloud, "ws://93.184.216.34/ws"); !errors.Is(err, ErrEndpointPolicyRejected) {
		t.Fatalf("cloud plaintext ws must be rejected, got %v", err)
	}
	if err := ValidateWebSocketURL(context.Background(), LocalityCloud, "wss://93.184.216.34/ws"); err != nil {
		t.Fatalf("cloud wss public should pass: %v", err)
	}
	if err := ValidateWebSocketURL(context.Background(), LocalityLAN, "ws://169.254.169.254/ws"); !errors.Is(err, ErrEndpointPolicyRejected) {
		t.Fatalf("lan ws to metadata must be rejected, got %v", err)
	}
}

func TestNewPinnedClient_PinsDNSAndBlocksRedirects(t *testing.T) {
	var seenHost string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenHost = r.Host
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "https://example.com/other", http.StatusFound)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))
	defer srv.Close()

	_, port, err := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatalf("split host port: %v", err)
	}
	resolver := &stubResolver{
		hosts: map[string][]string{"localhost": {"127.0.0.1"}},
	}
	target := "http://localhost:" + port
	client, err := NewPinnedClientWithOptions(context.Background(), LocalitySameHost, target, 5*time.Second, ClientOptions{
		Resolver: resolver,
	})
	if err != nil {
		t.Fatalf("NewPinnedClientWithOptions: %v", err)
	}
	if resolver.calls.Load() != 1 {
		t.Fatalf("expected 1 DNS lookup at construction, got %d", resolver.calls.Load())
	}

	resp, err := client.Get(target + "/ok")
	if err != nil {
		t.Fatalf("GET /ok: %v", err)
	}
	_ = resp.Body.Close()
	if seenHost != "localhost:"+port {
		t.Fatalf("Host header = %q, want %q", seenHost, "localhost:"+port)
	}
	// DNS must remain pinned (no re-lookup during request).
	if resolver.calls.Load() != 1 {
		t.Fatalf("expected DNS pinned without re-lookup, got %d calls", resolver.calls.Load())
	}

	// Redirects must be refused on API control client.
	_, err = client.Get(target + "/redirect")
	if !errors.Is(err, ErrRedirectPolicyRejected) {
		t.Fatalf("expected ErrRedirectPolicyRejected on API client redirect, got %v", err)
	}

	// Requests to a different origin must be rejected.
	_, err = client.Get("http://127.0.0.1:9/other")
	if !errors.Is(err, ErrEndpointPolicyRejected) {
		t.Fatalf("expected ErrEndpointPolicyRejected on off-origin request, got %v", err)
	}
}

func TestNewRedirectSafeDownloadClient_StripsSensitiveHeadersOn302(t *testing.T) {
	var storageAuth, storageCookie, storageProxyAuth, storageAPIKey, storageAccept string
	storageSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		storageAuth = r.Header.Get("Authorization")
		storageCookie = r.Header.Get("Cookie")
		storageProxyAuth = r.Header.Get("Proxy-Authorization")
		storageAPIKey = r.Header.Get("X-Api-Key")
		storageAccept = r.Header.Get("Accept")
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("PNG-SIGNED-BYTES"))
	}))
	defer storageSrv.Close()

	var originAuth string
	originSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/asset-302":
			originAuth = r.Header.Get("Authorization")
			http.Redirect(w, r, storageSrv.URL+"/signed-object?X-Amz-Signature=ok", http.StatusFound)
		case "/asset-307":
			originAuth = r.Header.Get("Authorization")
			http.Redirect(w, r, storageSrv.URL+"/signed-307", http.StatusTemporaryRedirect)
		case "/asset-same-origin":
			originAuth = r.Header.Get("Authorization")
			http.Redirect(w, r, "/final-bytes", http.StatusSeeOther)
		case "/final-bytes":
			storageAuth = r.Header.Get("Authorization")
			storageCookie = r.Header.Get("Cookie")
			storageProxyAuth = r.Header.Get("Proxy-Authorization")
			storageAPIKey = r.Header.Get("X-Api-Key")
			_, _ = w.Write([]byte("SAME-ORIGIN-BYTES"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer originSrv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(originSrv.Certificate())
	pool.AddCert(storageSrv.Certificate())

	client, err := NewRedirectSafeDownloadClientWithOptions(
		context.Background(),
		LocalitySameHost,
		originSrv.URL+"/asset-302",
		5*time.Second,
		ClientOptions{RootCAs: pool},
	)
	if err != nil {
		t.Fatalf("NewRedirectSafeDownloadClientWithOptions: %v", err)
	}

	for _, path := range []string{"/asset-302", "/asset-307", "/asset-same-origin"} {
		t.Run(path, func(t *testing.T) {
			originAuth, storageAuth, storageCookie, storageProxyAuth, storageAPIKey, storageAccept = "", "", "", "", "", ""
			req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, originSrv.URL+path, nil)
			if err != nil {
				t.Fatalf("NewRequest: %v", err)
			}
			req.Header.Set("Authorization", "Bearer top-secret-token")
			req.Header.Set("Cookie", "session=secret-cookie")
			req.Header.Set("Proxy-Authorization", "Basic c2VjcmV0")
			req.Header.Set("X-Api-Key", "secret-api-key")
			req.Header.Set("Accept", "image/png")

			resp, err := client.Do(req)
			if err != nil {
				t.Fatalf("client.Do(%s): %v", path, err)
			}
			body, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, want 200", resp.StatusCode)
			}
			if len(body) == 0 {
				t.Fatalf("expected non-empty body")
			}
			if originAuth != "Bearer top-secret-token" {
				t.Fatalf("initial request should carry Authorization, got %q", originAuth)
			}
			if storageAuth != "" {
				t.Fatalf("redirect leaked Authorization header: %q", storageAuth)
			}
			if storageCookie != "" {
				t.Fatalf("redirect leaked Cookie header: %q", storageCookie)
			}
			if storageProxyAuth != "" {
				t.Fatalf("redirect leaked Proxy-Authorization header: %q", storageProxyAuth)
			}
			if storageAPIKey != "" {
				t.Fatalf("redirect leaked X-Api-Key header: %q", storageAPIKey)
			}
			if path != "/asset-same-origin" && storageAccept != "image/png" {
				t.Fatalf("safe Accept header was not preserved, got %q", storageAccept)
			}
		})
	}
}

func TestNewRedirectSafeDownloadClient_RejectsNonHTTPSAndUnsafeRedirects(t *testing.T) {
	var insecureHit atomic.Bool
	insecureTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		insecureHit.Store(true)
		_, _ = w.Write([]byte("should-never-be-called"))
	}))
	defer insecureTarget.Close()

	originSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/to-http":
			http.Redirect(w, r, insecureTarget.URL+"/plain.png", http.StatusFound)
		case "/to-metadata":
			http.Redirect(w, r, "https://169.254.169.254/latest/meta-data", http.StatusFound)
		case "/to-lan":
			http.Redirect(w, r, "https://192.168.1.20/private.png", http.StatusFound)
		case "/to-301":
			http.Redirect(w, r, "https://93.184.216.34/moved.png", http.StatusMovedPermanently)
		default:
			http.NotFound(w, r)
		}
	}))
	defer originSrv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(originSrv.Certificate())

	client, err := NewRedirectSafeDownloadClientWithOptions(
		context.Background(),
		LocalitySameHost,
		originSrv.URL+"/to-http",
		5*time.Second,
		ClientOptions{RootCAs: pool},
	)
	if err != nil {
		t.Fatalf("NewRedirectSafeDownloadClientWithOptions: %v", err)
	}

	for _, path := range []string{"/to-http", "/to-metadata", "/to-lan", "/to-301"} {
		t.Run(path, func(t *testing.T) {
			resp, err := client.Get(originSrv.URL + path)
			if resp != nil {
				_ = resp.Body.Close()
			}
			if !errors.Is(err, ErrRedirectPolicyRejected) {
				t.Fatalf("path %s: expected ErrRedirectPolicyRejected, got %v", path, err)
			}
			reason, ok := grpcerr.ExtractReasonCode(err)
			if !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN {
				t.Fatalf("path %s: expected AI_PROVIDER_ENDPOINT_FORBIDDEN, got %v (ok=%v)", path, reason, ok)
			}
		})
	}
	if insecureHit.Load() {
		t.Fatalf("insecure HTTP redirect target must never be dialed")
	}
}

func TestCheckIPForDownloadRedirect_CloudBlocksPrivateAndLoopback(t *testing.T) {
	resolver := &stubResolver{
		hosts: map[string][]string{
			"signed-storage.example": {"93.184.216.34"},
			"lan-jump.example":       {"192.168.1.50"},
			"loop-jump.example":      {"127.0.0.1"},
			"meta-jump.example":      {"169.254.169.254"},
		},
	}
	if _, _, err := resolveValidatedRedirectURL(context.Background(), resolver, LocalityCloud, "https://signed-storage.example/obj?sig=1"); err != nil {
		t.Fatalf("cloud -> public https signed storage should pass: %v", err)
	}
	for _, bad := range []string{
		"http://signed-storage.example/obj",
		"https://lan-jump.example/obj",
		"https://loop-jump.example/obj",
		"https://meta-jump.example/obj",
		"https://10.0.0.5/obj",
		"https://[fe80::1]/obj",
		"https://[fd00::1]/obj",
	} {
		if _, _, err := resolveValidatedRedirectURL(context.Background(), resolver, LocalityCloud, bad); !errors.Is(err, ErrRedirectPolicyRejected) {
			t.Fatalf("cloud redirect to %q should fail with ErrRedirectPolicyRejected, got %v", bad, err)
		}
	}
}

func TestAccessWithdrawalStopsNextRequestOnAnOpenClient(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hits.Add(1); w.WriteHeader(http.StatusNoContent) }))
	defer server.Close()
	allowed := true
	ctx := WithOutboundCheck(context.Background(), func() error {
		if !allowed {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		return nil
	})
	client, err := NewPinnedClientWithOptions(ctx, LocalitySameHost, server.URL, time.Second, ClientOptions{})
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseIdleConnections()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/history", nil)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if err := resp.Body.Close(); err != nil {
		t.Fatal(err)
	}
	allowed = false
	if _, err := client.Do(req); err == nil || hits.Load() != 1 {
		t.Fatalf("access withdrawal allowed another poll: hits=%d err=%v", hits.Load(), err)
	}
}
