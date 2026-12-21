package externalexec

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"golang.org/x/net/http2"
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
		{name: "lan CGNAT / Tailscale", locality: LocalityLAN, rawURL: "http://100.64.0.1:8188", wantOK: true, wantURL: "http://100.64.0.1:8188"},
		{name: "lan Clash Fake-IP", locality: LocalityLAN, rawURL: "http://198.18.0.10:8188", wantOK: true, wantURL: "http://198.18.0.10:8188"},
		{name: "lan dns hostname", locality: LocalityLAN, rawURL: "http://gpu-box.lan:8188", wantOK: true, wantURL: "http://gpu-box.lan:8188"},
		// lan invalid
		{name: "lan rejects cloud metadata 169.254.169.254", locality: LocalityLAN, rawURL: "http://169.254.169.254", wantOK: false},
		{name: "lan rejects AWS IPv6 metadata fd00:ec2::254", locality: LocalityLAN, rawURL: "http://[fd00:ec2::254]:8188", wantOK: false},
		{name: "lan rejects GCP metadata hostname", locality: LocalityLAN, rawURL: "http://metadata.google.internal", wantOK: false},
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

		// cloud valid
		{name: "cloud https public", locality: LocalityCloud, rawURL: "https://cloud.comfy.org/", wantOK: true, wantURL: "https://cloud.comfy.org"},
		{name: "cloud https CGNAT / Tailscale", locality: LocalityCloud, rawURL: "https://100.64.10.20:8443", wantOK: true, wantURL: "https://100.64.10.20:8443"},
		{name: "cloud https Clash Fake-IP", locality: LocalityCloud, rawURL: "https://198.18.0.42", wantOK: true, wantURL: "https://198.18.0.42"},
		// cloud invalid
		{name: "cloud rejects http scheme", locality: LocalityCloud, rawURL: "http://cloud.comfy.org", wantOK: false},
		{name: "cloud rejects GCP metadata hostname", locality: LocalityCloud, rawURL: "https://metadata.google.internal", wantOK: false},
		{name: "cloud rejects AWS IPv6 metadata", locality: LocalityCloud, rawURL: "https://[fd00:ec2::254]", wantOK: false},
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
		case "/off-host":
			http.Redirect(w, r, "https://storage.example/result.png", http.StatusFound)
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

	for _, path := range []string{"/to-http", "/to-metadata", "/to-lan", "/off-host", "/to-301"} {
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
	ctx := WithOutboundGate(context.Background(), func(_ context.Context, handoff func() error) error {
		if !allowed {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		return handoff()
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

func TestPooledHTTP2RefusedStreamCannotReplayAfterWithdrawal(t *testing.T) {
	var connections, streams atomic.Int32
	var withdrawn atomic.Bool
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("HTTP/2 unexpectedly downgraded")
	}))
	server.EnableHTTP2 = true
	server.Config.TLSNextProto = map[string]func(*http.Server, *tls.Conn, http.Handler){
		"h2": func(_ *http.Server, conn *tls.Conn, _ http.Handler) {
			connections.Add(1)
			defer func() { _ = conn.Close() }()
			preface := make([]byte, len(http2.ClientPreface))
			if _, err := io.ReadFull(conn, preface); err != nil || string(preface) != http2.ClientPreface {
				t.Errorf("HTTP/2 preface: %v", err)
				return
			}
			framer := http2.NewFramer(conn, conn)
			if err := framer.WriteSettings(); err != nil {
				t.Error(err)
				return
			}
			for {
				frame, err := framer.ReadFrame()
				if err != nil {
					return
				}
				switch f := frame.(type) {
				case *http2.SettingsFrame:
					if !f.IsAck() {
						err = framer.WriteSettingsAck()
					}
				case *http2.HeadersFrame:
					if streams.Add(1) == 2 {
						withdrawn.Store(true)
						err = framer.WriteRSTStream(f.StreamID, http2.ErrCodeRefusedStream)
					} else {
						// HPACK static table entry 9 is :status 204.
						err = framer.WriteHeaders(http2.HeadersFrameParam{
							StreamID: f.StreamID, BlockFragment: []byte{0x89}, EndHeaders: true, EndStream: true,
						})
					}
				}
				if err != nil {
					return
				}
			}
		},
	}
	server.StartTLS()
	defer server.Close()
	pool := x509.NewCertPool()
	pool.AddCert(server.Certificate())
	denied := errors.New("withdrawn")
	ctx := WithOutboundGate(t.Context(), func(_ context.Context, handoff func() error) error {
		if withdrawn.Load() {
			return denied
		}
		return handoff()
	})
	client, err := NewPinnedClientWithOptions(ctx, LocalitySameHost, server.URL, 2*time.Second, ClientOptions{RootCAs: pool})
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseIdleConnections()
	get := func() error {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
		resp, err := client.Do(req)
		if resp != nil {
			_ = resp.Body.Close()
			if resp.ProtoMajor != 2 {
				t.Fatalf("negotiated %s", resp.Proto)
			}
		}
		return err
	}
	if err := get(); err != nil {
		t.Fatal(err)
	}
	if err := get(); err == nil || !withdrawn.Load() || streams.Load() != 2 || connections.Load() != 1 {
		t.Fatalf("HTTP/2 implicit replay: streams=%d sockets=%d err=%v", streams.Load(), connections.Load(), err)
	}
	if err := get(); !errors.Is(err, denied) || streams.Load() != 2 {
		t.Fatalf("another request passed the guard: streams=%d err=%v", streams.Load(), err)
	}
	ctx = WithOutboundGate(t.Context(), func(_ context.Context, handoff func() error) error { return handoff() })
	if err := get(); err != nil || streams.Load() != 3 || connections.Load() != 1 {
		t.Fatalf("fresh admission did not reuse HTTP/2: streams=%d sockets=%d err=%v", streams.Load(), connections.Load(), err)
	}
}

func TestPooledRequestCannotReplayAfterWithdrawal(t *testing.T) {
	var queries atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/prime" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		queries.Add(1)
		conn, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		_ = conn.Close()
	}))
	defer server.Close()
	denied := errors.New("withdrawn")
	ctx := WithOutboundGate(t.Context(), func(_ context.Context, handoff func() error) error {
		if queries.Load() != 0 {
			return denied
		}
		return handoff()
	})
	client, err := NewPinnedClient(ctx, LocalitySameHost, server.URL, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseIdleConnections()
	prime, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/prime", nil)
	resp, err := client.Do(prime)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	query, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/query", nil)
	if _, err := client.Do(query); err == nil || queries.Load() != 1 {
		t.Fatalf("read failure caused implicit replay: queries=%d err=%v", queries.Load(), err)
	}
	if _, err := client.Do(query); !errors.Is(err, denied) || queries.Load() != 1 {
		t.Fatalf("withdrawal did not block the next read: queries=%d err=%v", queries.Load(), err)
	}
}

func TestValidateBaseURLOffline_NoDNSRequiredStillEnforcesPolicy(t *testing.T) {
	// Hostnames that do NOT exist in DNS succeed offline.
	validCases := []struct {
		locality Locality
		rawURL   string
		want     string
	}{
		{LocalityLAN, "http://offline-gpu.tailnet.ts.net:8188/", "http://offline-gpu.tailnet.ts.net:8188"},
		{LocalityLAN, "http://100.64.2.15:11434/", "http://100.64.2.15:11434"},
		{LocalityLAN, "http://198.18.0.9:8188", "http://198.18.0.9:8188"},
		{LocalityCloud, "https://offline-cloud.nonexistent.invalid/api/", "https://offline-cloud.nonexistent.invalid/api"},
		{LocalitySameHost, "http://localhost:11434/", "http://localhost:11434"},
	}
	for _, tc := range validCases {
		got, err := ValidateBaseURLOffline(tc.locality, tc.rawURL)
		if err != nil {
			t.Fatalf("ValidateBaseURLOffline(%s, %q): %v", tc.locality, tc.rawURL, err)
		}
		if got != tc.want {
			t.Fatalf("ValidateBaseURLOffline(%s, %q) = %q, want %q", tc.locality, tc.rawURL, got, tc.want)
		}
	}

	// Policy violations are still rejected immediately offline.
	invalidCases := []struct {
		locality Locality
		rawURL   string
	}{
		{LocalityCloud, "http://cloud.comfy.org"},
		{LocalityCloud, "https://localhost:8443"},
		{LocalityCloud, "https://169.254.169.254"},
		{LocalityCloud, "https://[fd00:ec2::254]"},
		{LocalityCloud, "https://metadata.google.internal"},
		{LocalityLAN, "http://169.254.169.254"},
		{LocalityLAN, "http://localhost:8188"},
		{LocalityLAN, "http://metadata.google.internal"},
		{LocalitySameHost, "http://192.168.1.20:8188"},
		{LocalitySameHost, "http://not-localhost.example:8188"},
	}
	for _, tc := range invalidCases {
		if got, err := ValidateBaseURLOffline(tc.locality, tc.rawURL); !errors.Is(err, ErrEndpointPolicyRejected) {
			t.Fatalf("ValidateBaseURLOffline(%s, %q) = (%q, %v), want ErrEndpointPolicyRejected", tc.locality, tc.rawURL, got, err)
		}
	}
}

func TestRedirectSafeTransport_ImplementsCloseIdleAndReusesPooledConnections(t *testing.T) {
	var storageAddrs []string
	storageSrv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		storageAddrs = append(storageAddrs, r.RemoteAddr)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("PNG-BYTES"))
	}))
	storageSrv.EnableHTTP2 = true
	storageSrv.StartTLS()
	defer storageSrv.Close()

	var originAddrs []string
	originSrv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		originAddrs = append(originAddrs, r.RemoteAddr)
		http.Redirect(w, r, storageSrv.URL+"/obj", http.StatusFound)
	}))
	originSrv.EnableHTTP2 = true
	originSrv.StartTLS()
	defer originSrv.Close()

	pool := x509.NewCertPool()
	pool.AddCert(originSrv.Certificate())
	pool.AddCert(storageSrv.Certificate())

	client, err := NewRedirectSafeDownloadClientWithOptions(
		context.Background(),
		LocalitySameHost,
		originSrv.URL+"/dl",
		5*time.Second,
		ClientOptions{RootCAs: pool},
	)
	if err != nil {
		t.Fatalf("NewRedirectSafeDownloadClientWithOptions: %v", err)
	}
	if _, ok := client.Transport.(interface{ CloseIdleConnections() }); !ok {
		t.Fatalf("redirectSafeTransport must implement CloseIdleConnections(), got %T", client.Transport)
	}
	defer client.CloseIdleConnections()

	// Two downloads on the same client reuse the owned pooled transports (no per-hop transport leak).
	for i := 0; i < 2; i++ {
		resp, err := client.Get(originSrv.URL + "/dl")
		if err != nil {
			t.Fatalf("download #%d: %v", i, err)
		}
		_, _ = io.ReadAll(resp.Body)
		_ = resp.Body.Close()
	}
	if len(originAddrs) != 2 || originAddrs[0] != originAddrs[1] {
		t.Fatalf("expected pooled origin connection reuse across downloads, got %v", originAddrs)
	}
	if len(storageAddrs) != 2 || storageAddrs[0] != storageAddrs[1] {
		t.Fatalf("expected pooled redirect connection reuse across downloads, got %v", storageAddrs)
	}

	// After CloseIdleConnections(), the next request establishes fresh connections.
	client.CloseIdleConnections()
	resp, err := client.Get(originSrv.URL + "/dl")
	if err != nil {
		t.Fatalf("download after CloseIdleConnections: %v", err)
	}
	_, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if len(originAddrs) != 3 || originAddrs[2] == originAddrs[0] {
		t.Fatalf("expected fresh origin connection after CloseIdleConnections, got %v", originAddrs)
	}
}

func generateExternalExecTLSLeaf(t *testing.T, dnsName string) (*x509.CertPool, tls.Certificate) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "nimi-externalexec-test-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: dnsName},
		DNSNames:     []string{dnsName},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	return pool, tls.Certificate{
		Certificate: [][]byte{leafDER, caDER},
		PrivateKey:  leafKey,
	}
}

func TestNewPinnedClient_CloudRoutesThroughLayeredProxyWithoutLocalDNS(t *testing.T) {
	const cloudHost = "cloud.comfy.example"
	pool, cert := generateExternalExecTLSLeaf(t, cloudHost)
	upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "cloud-proxied-ok:"+r.Host)
	}))
	upstream.EnableHTTP2 = true
	upstream.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	upstream.StartTLS()
	defer upstream.Close()

	var connects atomic.Int32
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT required", http.StatusMethodNotAllowed)
			return
		}
		connects.Add(1)
		targetConn, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", upstream.Listener.Addr().String())
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			_ = targetConn.Close()
			return
		}
		clientConn, _, err := hijacker.Hijack()
		if err != nil {
			_ = targetConn.Close()
			return
		}
		_, _ = io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		go func() {
			defer func() { _ = targetConn.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(targetConn, clientConn)
		}()
		go func() {
			defer func() { _ = targetConn.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(clientConn, targetConn)
		}()
	}))
	defer proxySrv.Close()

	noLocalDNS := &stubResolver{hosts: map[string][]string{}}
	pr := endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
		Config:         endpointsec.ProxyConfig{HTTPSProxy: proxySrv.URL},
		DisableOSProxy: true,
	})

	client, err := NewPinnedClientWithOptions(
		context.Background(),
		LocalityCloud,
		"https://"+cloudHost,
		5*time.Second,
		ClientOptions{
			Resolver:      noLocalDNS,
			RootCAs:       pool,
			ProxyResolver: pr,
		},
	)
	if err != nil {
		t.Fatalf("NewPinnedClientWithOptions via proxy: %v", err)
	}
	defer client.CloseIdleConnections()

	resp, err := client.Get("https://" + cloudHost + "/v1/health")
	if err != nil {
		t.Fatalf("proxied GET failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "cloud-proxied-ok:"+cloudHost {
		t.Fatalf("body = %q, want cloud-proxied-ok:%s", string(body), cloudHost)
	}
	if connects.Load() != 1 {
		t.Fatalf("expected 1 proxy CONNECT, got %d", connects.Load())
	}
}

func TestNewPinnedDialContext_WebSocketRoutesThroughHTTPConnectAndSOCKS5WithoutLocalDNS(t *testing.T) {
	const cloudHost = "ws-cloud.comfy.example"
	const lanHost = "ws-lan.comfy.example"
	pool, cert := generateExternalExecTLSLeaf(t, cloudHost)

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	tlsWS := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_ = conn.WriteMessage(websocket.TextMessage, []byte("wss-ok:"+r.Host+":"+r.TLS.ServerName))
	}))
	tlsWS.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	tlsWS.StartTLS()
	defer tlsWS.Close()

	plainWS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_ = conn.WriteMessage(websocket.TextMessage, []byte("ws-ok:"+r.Host))
	}))
	defer plainWS.Close()

	var connects atomic.Int32
	connectProxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT required", http.StatusMethodNotAllowed)
			return
		}
		connects.Add(1)
		dest := tlsWS.Listener.Addr().String()
		if strings.HasPrefix(r.Host, lanHost+":") {
			dest = plainWS.Listener.Addr().String()
		}
		upstream, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", dest)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		clientConn, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			_ = upstream.Close()
			return
		}
		_, _ = io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n")
		go func() {
			defer func() { _ = upstream.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(upstream, clientConn)
		}()
		go func() {
			defer func() { _ = upstream.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(clientConn, upstream)
		}()
	}))
	defer connectProxy.Close()

	// SOCKS5 proxy forwarding cloudHost -> tlsWS without local DNS.
	var socksCalls atomic.Int32
	socksLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = socksLn.Close() }()
	go func() {
		for {
			c, acceptErr := socksLn.Accept()
			if acceptErr != nil {
				return
			}
			go func(client net.Conn) {
				defer func() { _ = client.Close() }()
				hdr := make([]byte, 2)
				if _, err := io.ReadFull(client, hdr); err != nil || hdr[0] != 0x05 {
					return
				}
				methods := make([]byte, int(hdr[1]))
				if _, err := io.ReadFull(client, methods); err != nil {
					return
				}
				_, _ = client.Write([]byte{0x05, 0x00})
				req := make([]byte, 4)
				if _, err := io.ReadFull(client, req); err != nil || req[0] != 0x05 || req[1] != 0x01 || req[3] != 0x03 {
					return
				}
				lenBuf := make([]byte, 1)
				if _, err := io.ReadFull(client, lenBuf); err != nil {
					return
				}
				hostBuf := make([]byte, int(lenBuf[0]))
				if _, err := io.ReadFull(client, hostBuf); err != nil {
					return
				}
				portBuf := make([]byte, 2)
				if _, err := io.ReadFull(client, portBuf); err != nil {
					return
				}
				socksCalls.Add(1)
				upstream, dialErr := net.DialTimeout("tcp", tlsWS.Listener.Addr().String(), 5*time.Second)
				if dialErr != nil {
					return
				}
				defer func() { _ = upstream.Close() }()
				_, _ = client.Write([]byte{0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0})
				done := make(chan struct{}, 2)
				go func() { _, _ = io.Copy(upstream, client); done <- struct{}{} }()
				go func() { _, _ = io.Copy(client, upstream); done <- struct{}{} }()
				<-done
			}(c)
		}
	}()

	noLocalDNS := &stubResolver{hosts: map[string][]string{}}

	// 1. Cloud wss:// via HTTP CONNECT proxy -> zero local DNS, verifies TLS ServerName + RootCAs.
	prHTTP := endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
		Config:         endpointsec.ProxyConfig{HTTPSProxy: connectProxy.URL, HTTPProxy: connectProxy.URL},
		DisableOSProxy: true,
	})
	dialFn, tlsCfg, err := NewPinnedDialContextWithOptions(
		context.Background(),
		LocalityCloud,
		"wss://"+cloudHost+"/ws?clientId=c1",
		true,
		ClientOptions{Resolver: noLocalDNS, RootCAs: pool, ProxyResolver: prHTTP},
	)
	if err != nil {
		t.Fatalf("NewPinnedDialContextWithOptions(wss CONNECT): %v", err)
	}
	wsDialer := websocket.Dialer{NetDialContext: dialFn, TLSClientConfig: tlsCfg, HandshakeTimeout: 5 * time.Second}
	conn, _, err := wsDialer.DialContext(context.Background(), "wss://"+cloudHost+"/ws?clientId=c1", nil)
	if err != nil {
		t.Fatalf("wss dial via HTTP CONNECT failed: %v", err)
	}
	_, msg, err := conn.ReadMessage()
	_ = conn.Close()
	if err != nil || string(msg) != "wss-ok:"+cloudHost+":"+cloudHost {
		t.Fatalf("wss CONNECT payload = (%q, %v)", string(msg), err)
	}

	// 2. LAN ws:// via HTTP CONNECT proxy -> zero local DNS.
	lanDialFn, lanTLS, err := NewPinnedDialContextWithOptions(
		context.Background(),
		LocalityLAN,
		"ws://"+lanHost+":8188/ws?clientId=c2",
		true,
		ClientOptions{Resolver: noLocalDNS, ProxyResolver: prHTTP},
	)
	if err != nil {
		t.Fatalf("NewPinnedDialContextWithOptions(ws CONNECT): %v", err)
	}
	if lanTLS != nil {
		t.Fatalf("expected nil TLS config for plaintext ws://, got %+v", lanTLS)
	}
	lanConn, _, err := (&websocket.Dialer{NetDialContext: lanDialFn, HandshakeTimeout: 5 * time.Second}).DialContext(
		context.Background(), "ws://"+lanHost+":8188/ws?clientId=c2", nil,
	)
	if err != nil {
		t.Fatalf("ws dial via HTTP CONNECT failed: %v", err)
	}
	_, msg, err = lanConn.ReadMessage()
	_ = lanConn.Close()
	if err != nil || string(msg) != "ws-ok:"+lanHost+":8188" {
		t.Fatalf("ws CONNECT payload = (%q, %v)", string(msg), err)
	}

	// 3. Cloud wss:// via SOCKS5 proxy -> zero local DNS.
	prSocks := endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
		Config:         endpointsec.ProxyConfig{AllProxy: "socks5://" + socksLn.Addr().String()},
		DisableOSProxy: true,
	})
	socksDialFn, socksTLS, err := NewPinnedDialContextWithOptions(
		context.Background(),
		LocalityCloud,
		"wss://"+cloudHost+"/ws?clientId=c3",
		true,
		ClientOptions{Resolver: noLocalDNS, RootCAs: pool, ProxyResolver: prSocks},
	)
	if err != nil {
		t.Fatalf("NewPinnedDialContextWithOptions(wss SOCKS5): %v", err)
	}
	socksConn, _, err := (&websocket.Dialer{NetDialContext: socksDialFn, TLSClientConfig: socksTLS, HandshakeTimeout: 5 * time.Second}).DialContext(
		context.Background(), "wss://"+cloudHost+"/ws?clientId=c3", nil,
	)
	if err != nil {
		t.Fatalf("wss dial via SOCKS5 failed: %v", err)
	}
	_, msg, err = socksConn.ReadMessage()
	_ = socksConn.Close()
	if err != nil || string(msg) != "wss-ok:"+cloudHost+":"+cloudHost {
		t.Fatalf("wss SOCKS5 payload = (%q, %v)", string(msg), err)
	}

	if noLocalDNS.calls.Load() != 0 {
		t.Fatalf("expected 0 local DNS calls for proxied WebSocket targets, got %d", noLocalDNS.calls.Load())
	}
	if connects.Load() != 2 {
		t.Fatalf("expected 2 HTTP CONNECT tunnels, got %d", connects.Load())
	}
	if socksCalls.Load() != 1 {
		t.Fatalf("expected 1 SOCKS5 tunnel, got %d", socksCalls.Load())
	}

	// 4. NO_PROXY falls back to validated pinned direct dialing (uses local DNS).
	prBypass := endpointsec.NewProxyResolverWithOptions(endpointsec.ProxyResolverOptions{
		Config:         endpointsec.ProxyConfig{HTTPSProxy: connectProxy.URL, NoProxy: cloudHost},
		DisableOSProxy: true,
	})
	bypassResolver := &stubResolver{hosts: map[string][]string{cloudHost: {"93.184.216.34"}}}
	var dialedDirect string
	directDialFn, _, err := NewPinnedDialContextWithOptions(
		context.Background(),
		LocalityCloud,
		"wss://"+cloudHost+"/ws?clientId=c4",
		true,
		ClientOptions{
			Resolver:      bypassResolver,
			ProxyResolver: prBypass,
			DialFn: func(_ context.Context, _ string, addr string) (net.Conn, error) {
				dialedDirect = addr
				return nil, errors.New("sentinel direct dial")
			},
		},
	)
	if err != nil {
		t.Fatalf("NO_PROXY direct fallback construction failed: %v", err)
	}
	_, err = directDialFn(context.Background(), "tcp", cloudHost+":443")
	if err == nil || !strings.Contains(err.Error(), "sentinel direct dial") {
		t.Fatalf("expected direct dial sentinel, got %v", err)
	}
	if dialedDirect != "93.184.216.34:443" || bypassResolver.calls.Load() != 1 {
		t.Fatalf("NO_PROXY should pin direct IP via DNS: dialed=%q dnsCalls=%d", dialedDirect, bypassResolver.calls.Load())
	}

	// 5. Cloud metadata WebSocket targets remain blocked even when proxy is active.
	for _, blocked := range []string{
		"wss://169.254.169.254/ws",
		"wss://metadata.google.internal/ws",
		"ws://cloud.comfy.example/ws",
	} {
		if _, _, err := NewPinnedDialContextWithOptions(
			context.Background(), LocalityCloud, blocked, true, ClientOptions{Resolver: noLocalDNS, ProxyResolver: prHTTP},
		); !errors.Is(err, ErrEndpointPolicyRejected) {
			t.Fatalf("expected ErrEndpointPolicyRejected for %s, got %v", blocked, err)
		}
	}
}
