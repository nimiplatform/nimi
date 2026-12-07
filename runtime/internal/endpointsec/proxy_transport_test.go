package endpointsec

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func mapEnvLookup(m map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) {
		v, ok := m[k]
		return v, ok
	}
}

func TestProxyResolverLayeredPrecedence(t *testing.T) {
	targetHTTPS, _ := url.Parse("https://api.openai.com/v1/chat/completions")
	targetHTTP, _ := url.Parse("http://example.org/v1")

	t.Run("Layer1ConfiguredOverridesEnvAndOS", func(t *testing.T) {
		var osCalls atomic.Int32
		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			Config: ProxyConfig{
				HTTPSProxy: "http://127.0.0.1:9001",
				NoProxy:    "bypass.example",
			},
			LookupEnv: mapEnvLookup(map[string]string{
				"HTTPS_PROXY": "http://127.0.0.1:9002",
			}),
			ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
				osCalls.Add(1)
				return SystemProxySnapshot{HTTPSProxy: "http://127.0.0.1:9003"}, nil
			},
		})
		got, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil {
			t.Fatalf("ProxyURLForTarget: %v", err)
		}
		if got == nil || got.String() != "http://127.0.0.1:9001" {
			t.Fatalf("got %v, want http://127.0.0.1:9001", got)
		}
		if osCalls.Load() != 0 {
			t.Fatalf("OS proxy should not be queried when Layer 1 matches, got %d calls", osCalls.Load())
		}

		// Layer 1 NoProxy bypasses without falling back to env/OS.
		bypassURL, _ := url.Parse("https://sub.bypass.example/v1")
		got, err = r.ProxyURLForTarget(context.Background(), bypassURL)
		if err != nil || got != nil {
			t.Fatalf("expected bypass nil proxy, got (%v, %v)", got, err)
		}
	})

	t.Run("Layer1NimiRuntimeEnvOverridesStandardEnv", func(t *testing.T) {
		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			LookupEnv: mapEnvLookup(map[string]string{
				"NIMI_RUNTIME_HTTPS_PROXY": "http://127.0.0.1:9100",
				"HTTPS_PROXY":              "http://127.0.0.1:9200",
			}),
			DisableOSProxy: true,
		})
		got, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || got == nil || got.String() != "http://127.0.0.1:9100" {
			t.Fatalf("got (%v, %v), want http://127.0.0.1:9100", got, err)
		}
	})

	t.Run("Layer2StandardEnvAndAllProxyWithNoProxy", func(t *testing.T) {
		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			LookupEnv: mapEnvLookup(map[string]string{
				"ALL_PROXY": "socks5://127.0.0.1:7891",
				"NO_PROXY":  "internal.corp,10.0.0.0/8",
			}),
			DisableOSProxy: true,
		})
		got, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || got == nil || got.String() != "socks5://127.0.0.1:7891" {
			t.Fatalf("ALL_PROXY https got (%v, %v)", got, err)
		}
		gotHTTP, err := r.ProxyURLForTarget(context.Background(), targetHTTP)
		if err != nil || gotHTTP == nil || gotHTTP.String() != "socks5://127.0.0.1:7891" {
			t.Fatalf("ALL_PROXY http got (%v, %v)", gotHTTP, err)
		}
		corpURL, _ := url.Parse("https://api.internal.corp/v1")
		if bypassed, err := r.ProxyURLForTarget(context.Background(), corpURL); err != nil || bypassed != nil {
			t.Fatalf("expected NO_PROXY bypass for internal.corp, got (%v, %v)", bypassed, err)
		}
		lanURL, _ := url.Parse("http://10.1.2.3:8080/v1")
		if bypassed, err := r.ProxyURLForTarget(context.Background(), lanURL); err != nil || bypassed != nil {
			t.Fatalf("expected NO_PROXY CIDR bypass for 10.1.2.3, got (%v, %v)", bypassed, err)
		}
	})

	t.Run("Layer3OSSystemProxyFallbackAndTTLCache", func(t *testing.T) {
		now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
		var reads atomic.Int32
		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			LookupEnv: mapEnvLookup(map[string]string{}),
			ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
				reads.Add(1)
				return SystemProxySnapshot{
					HTTPProxy:     "http://127.0.0.1:7890",
					HTTPSProxy:    "http://127.0.0.1:7890",
					Exceptions:    []string{"127.0.0.1", "192.168.0.0/16", "169.254/16", "*.local", "<local>"},
					ExcludeSimple: true,
				}, nil
			},
			Now:        func() time.Time { return now },
			OSCacheTTL: 15 * time.Second,
		})
		for i := 0; i < 3; i++ {
			got, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
			if err != nil || got == nil || got.String() != "http://127.0.0.1:7890" {
				t.Fatalf("call %d got (%v, %v)", i, got, err)
			}
		}
		if reads.Load() != 1 {
			t.Fatalf("expected cached OS proxy read=1, got %d", reads.Load())
		}
		// Simple hostname & LAN exception bypassed.
		for _, raw := range []string{"https://intranet/v1", "https://box.local/v1", "https://192.168.1.10/v1", "http://127.0.0.1:8080/v1"} {
			u, _ := url.Parse(raw)
			if got, err := r.ProxyURLForTarget(context.Background(), u); err != nil || got != nil {
				t.Fatalf("expected bypass for %s, got (%v, %v)", raw, got, err)
			}
		}
		// Advance past TTL -> refreshes once.
		now = now.Add(20 * time.Second)
		if _, err := r.ProxyURLForTarget(context.Background(), targetHTTPS); err != nil {
			t.Fatalf("refresh after TTL: %v", err)
		}
		if reads.Load() != 2 {
			t.Fatalf("expected second OS proxy read after TTL, got %d", reads.Load())
		}
	})

	t.Run("OSProxyErrorFailsOpenToDirectWithoutBlocking", func(t *testing.T) {
		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			LookupEnv: mapEnvLookup(map[string]string{}),
			ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
				return SystemProxySnapshot{}, errors.New("scutil unavailable")
			},
		})
		got, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || got != nil {
			t.Fatalf("expected direct fallback (nil, nil) on OS read error, got (%v, %v)", got, err)
		}
	})

	t.Run("CanceledCallerDoesNotPoisonOSProxyCacheAndCoalescesConcurrentMisses", func(t *testing.T) {
		now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
		var nowMu sync.Mutex
		currentNow := func() time.Time {
			nowMu.Lock()
			defer nowMu.Unlock()
			return now
		}

		var reads atomic.Int32
		started := make(chan struct{}, 1)
		release := make(chan struct{})
		var failReads atomic.Bool

		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			LookupEnv: mapEnvLookup(map[string]string{}),
			ReadOSProxy: func(ctx context.Context) (SystemProxySnapshot, error) {
				n := reads.Add(1)
				if n == 1 {
					select {
					case started <- struct{}{}:
					default:
					}
					select {
					case <-release:
					case <-ctx.Done():
						return SystemProxySnapshot{}, ctx.Err()
					}
				}
				if failReads.Load() {
					return SystemProxySnapshot{}, errors.New("transient scutil error")
				}
				return SystemProxySnapshot{HTTPSProxy: "http://127.0.0.1:7890"}, nil
			},
			Now:        currentNow,
			OSCacheTTL: 15 * time.Second,
		})

		// 1. An already-canceled caller must NOT populate or poison the cache.
		canceledCtx, cancelImmediate := context.WithCancel(context.Background())
		cancelImmediate()
		if got, err := r.ProxyURLForTarget(canceledCtx, targetHTTPS); err != nil || got != nil {
			t.Fatalf("already-canceled caller got (%v, %v), want (nil, nil)", got, err)
		}
		if reads.Load() != 0 {
			t.Fatalf("already-canceled caller should not spawn OS probe, got %d", reads.Load())
		}

		// 2. A caller that cancels mid-flight + 8 concurrent healthy callers coalesce to ONE OS probe,
		//    and the mid-flight cancellation does NOT abort or poison the shared refresh.
		midCtx, cancelMid := context.WithCancel(context.Background())
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = r.ProxyURLForTarget(midCtx, targetHTTPS)
		}()
		<-started

		healthyResults := make(chan string, 8)
		for i := 0; i < 8; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				u, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
				if err != nil || u == nil {
					healthyResults <- "ERR"
					return
				}
				healthyResults <- u.String()
			}()
		}
		cancelMid()
		close(release)
		wg.Wait()
		close(healthyResults)

		if reads.Load() != 1 {
			t.Fatalf("expected concurrent misses to coalesce into 1 OS probe, got %d", reads.Load())
		}
		for res := range healthyResults {
			if res != "http://127.0.0.1:7890" {
				t.Fatalf("healthy caller got %q, want http://127.0.0.1:7890", res)
			}
		}

		// 3. After TTL expires, a transient error preserves the last valid snapshot instead of
		//    poisoning the cache with empty for 15s, and recovers once healthy again.
		nowMu.Lock()
		now = now.Add(20 * time.Second)
		nowMu.Unlock()
		failReads.Store(true)
		got, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || got == nil || got.String() != "http://127.0.0.1:7890" {
			t.Fatalf("transient refresh failure should preserve previous valid snapshot, got (%v, %v)", got, err)
		}
		if reads.Load() != 2 {
			t.Fatalf("expected 2nd OS probe on TTL expiry, got %d", reads.Load())
		}

		// Short retry backoff (1s) recovers cleanly once OS probe succeeds again.
		nowMu.Lock()
		now = now.Add(2 * time.Second)
		nowMu.Unlock()
		failReads.Store(false)
		got, err = r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || got == nil || got.String() != "http://127.0.0.1:7890" {
			t.Fatalf("recovery probe got (%v, %v), want http://127.0.0.1:7890", got, err)
		}
		if reads.Load() != 3 {
			t.Fatalf("expected 3rd OS probe after short backoff, got %d", reads.Load())
		}
	})

	t.Run("Layer1PerSchemeFallthroughToEnvAndOS", func(t *testing.T) {
		// Explicit HTTPProxy only -> HTTP uses Layer 1, HTTPS falls through to Layer 2 env HTTPS_PROXY.
		rEnv := NewProxyResolverWithOptions(ProxyResolverOptions{
			Config: ProxyConfig{
				HTTPProxy: "http://127.0.0.1:9001",
			},
			LookupEnv: mapEnvLookup(map[string]string{
				"HTTP_PROXY":  "http://127.0.0.1:9011",
				"HTTPS_PROXY": "http://127.0.0.1:9012",
			}),
			DisableOSProxy: true,
		})
		gotHTTP, err := rEnv.ProxyURLForTarget(context.Background(), targetHTTP)
		if err != nil || gotHTTP == nil || gotHTTP.String() != "http://127.0.0.1:9001" {
			t.Fatalf("HTTP with explicit HTTPProxy got (%v, %v), want http://127.0.0.1:9001", gotHTTP, err)
		}
		gotHTTPS, err := rEnv.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || gotHTTPS == nil || gotHTTPS.String() != "http://127.0.0.1:9012" {
			t.Fatalf("HTTPS with only explicit HTTPProxy should fall through to env HTTPS_PROXY, got (%v, %v)", gotHTTPS, err)
		}

		// Explicit HTTPProxy only + empty env -> HTTPS falls through to Layer 3 OS proxy.
		rOS := NewProxyResolverWithOptions(ProxyResolverOptions{
			Config: ProxyConfig{
				HTTPProxy: "http://127.0.0.1:9001",
			},
			LookupEnv: mapEnvLookup(map[string]string{}),
			ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
				return SystemProxySnapshot{HTTPSProxy: "http://127.0.0.1:9022"}, nil
			},
		})
		gotOSHTTPS, err := rOS.ProxyURLForTarget(context.Background(), targetHTTPS)
		if err != nil || gotOSHTTPS == nil || gotOSHTTPS.String() != "http://127.0.0.1:9022" {
			t.Fatalf("HTTPS with only explicit HTTPProxy should fall through to OS HTTPSProxy, got (%v, %v)", gotOSHTTPS, err)
		}

		// Explicit HTTPProxy + explicit NO_PROXY still bypasses BOTH HTTP and HTTPS without falling through.
		rBypass := NewProxyResolverWithOptions(ProxyResolverOptions{
			Config: ProxyConfig{
				HTTPProxy: "http://127.0.0.1:9001",
				NoProxy:   "openai.com,example.org",
			},
			LookupEnv: mapEnvLookup(map[string]string{
				"HTTP_PROXY":  "http://127.0.0.1:9011",
				"HTTPS_PROXY": "http://127.0.0.1:9012",
			}),
			ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
				return SystemProxySnapshot{HTTPSProxy: "http://127.0.0.1:9022"}, nil
			},
		})
		if got, err := rBypass.ProxyURLForTarget(context.Background(), targetHTTPS); err != nil || got != nil {
			t.Fatalf("explicit NO_PROXY must bypass HTTPS without falling through, got (%v, %v)", got, err)
		}
		if got, err := rBypass.ProxyURLForTarget(context.Background(), targetHTTP); err != nil || got != nil {
			t.Fatalf("explicit NO_PROXY must bypass HTTP without falling through, got (%v, %v)", got, err)
		}

		// Explicit HTTPProxy + explicit HTTPSProxy -> both schemes win over env and OS.
		var osCalls atomic.Int32
		rBoth := NewProxyResolverWithOptions(ProxyResolverOptions{
			Config: ProxyConfig{
				HTTPProxy:  "http://127.0.0.1:9001",
				HTTPSProxy: "http://127.0.0.1:9002",
			},
			LookupEnv: mapEnvLookup(map[string]string{
				"HTTP_PROXY":  "http://127.0.0.1:9011",
				"HTTPS_PROXY": "http://127.0.0.1:9012",
			}),
			ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
				osCalls.Add(1)
				return SystemProxySnapshot{HTTPProxy: "http://127.0.0.1:9021", HTTPSProxy: "http://127.0.0.1:9022"}, nil
			},
		})
		if got, err := rBoth.ProxyURLForTarget(context.Background(), targetHTTP); err != nil || got == nil || got.String() != "http://127.0.0.1:9001" {
			t.Fatalf("explicit HTTPProxy should win, got (%v, %v)", got, err)
		}
		if got, err := rBoth.ProxyURLForTarget(context.Background(), targetHTTPS); err != nil || got == nil || got.String() != "http://127.0.0.1:9002" {
			t.Fatalf("explicit HTTPSProxy should win, got (%v, %v)", got, err)
		}
		if osCalls.Load() != 0 {
			t.Fatalf("OS proxy should not be called when both explicit proxies win, got %d", osCalls.Load())
		}
	})

	t.Run("RejectsMetadataProxyAddress", func(t *testing.T) {
		r := NewProxyResolverWithOptions(ProxyResolverOptions{
			Config:         ProxyConfig{HTTPSProxy: "http://169.254.169.254:80"},
			DisableOSProxy: true,
		})
		_, err := r.ProxyURLForTarget(context.Background(), targetHTTPS)
		if !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("expected ErrEndpointPolicy for metadata proxy, got %v", err)
		}
	})
}

func TestParseScutilProxyOutput(t *testing.T) {
	sample := `
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : 169.254/16
    3 : *.local
    4 : <local>
  }
  ExcludeSimpleHostnames : 1
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7891
  SOCKSProxy : ::1
}
`
	snap := parseScutilProxyOutput(sample)
	if snap.HTTPProxy != "http://127.0.0.1:7890" {
		t.Fatalf("HTTPProxy = %q", snap.HTTPProxy)
	}
	if snap.HTTPSProxy != "http://127.0.0.1:7890" {
		t.Fatalf("HTTPSProxy = %q", snap.HTTPSProxy)
	}
	if snap.SOCKSProxy != "socks5://[::1]:7891" {
		t.Fatalf("SOCKSProxy = %q", snap.SOCKSProxy)
	}
	if !snap.ExcludeSimple || len(snap.Exceptions) != 5 {
		t.Fatalf("unexpected exceptions: ExcludeSimple=%v Exceptions=%v", snap.ExcludeSimple, snap.Exceptions)
	}
}

func TestParseScutilProxyOutput_IgnoresScopedSubDictionaries(t *testing.T) {
	// Realistic macOS `scutil --proxy` output with VPN/Tailscale __SCOPED__ entries
	// appearing AFTER top-level keys, where nested HTTPEnable:0 / nested HTTPProxy /
	// nested ExceptionsList must NEVER overwrite or pollute depth-1 settings.
	sample := `
<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
  }
  ExcludeSimpleHostnames : 0
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  __SCOPED__ : <dictionary> {
    en0 : <dictionary> {
      ExceptionsList : <array> {
        0 : scoped-en0.internal
        1 : <local>
      }
      ExcludeSimpleHostnames : 1
      HTTPEnable : 0
      HTTPPort : 9999
      HTTPProxy : 10.0.0.99
      HTTPSEnable : 0
      HTTPSPort : 9999
      HTTPSProxy : 10.0.0.99
    }
    utun4 : <dictionary> {
      ExceptionsList : <array> {
        0 : tailnet.ts.net
      }
      SOCKSEnable : 1
      SOCKSPort : 1080
      SOCKSProxy : 100.64.0.1
    }
  }
}
`
	snap := parseScutilProxyOutput(sample)
	if snap.HTTPProxy != "http://127.0.0.1:7890" {
		t.Fatalf("HTTPProxy = %q, want http://127.0.0.1:7890", snap.HTTPProxy)
	}
	if snap.HTTPSProxy != "http://127.0.0.1:7890" {
		t.Fatalf("HTTPSProxy = %q, want http://127.0.0.1:7890", snap.HTTPSProxy)
	}
	if snap.SOCKSProxy != "" {
		t.Fatalf("SOCKSProxy from __SCOPED__ leaked into top-level snapshot: %q", snap.SOCKSProxy)
	}
	if snap.ExcludeSimple {
		t.Fatal("ExcludeSimple from __SCOPED__ leaked into top-level snapshot")
	}
	if len(snap.Exceptions) != 2 || snap.Exceptions[0] != "*.local" || snap.Exceptions[1] != "169.254/16" {
		t.Fatalf("unexpected top-level exceptions: %#v", snap.Exceptions)
	}

	// Conversely, if top-level proxies are disabled, enabled __SCOPED__ sub-dictionaries
	// must NOT turn them on.
	scopedOnly := `
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  __SCOPED__ : <dictionary> {
    utun3 : <dictionary> {
      HTTPEnable : 1
      HTTPPort : 8888
      HTTPProxy : 127.0.0.1
      HTTPSEnable : 1
      HTTPSPort : 8888
      HTTPSProxy : 127.0.0.1
    }
  }
}
`
	snapScopedOnly := parseScutilProxyOutput(scopedOnly)
	if snapScopedOnly.HTTPProxy != "" || snapScopedOnly.HTTPSProxy != "" || snapScopedOnly.SOCKSProxy != "" {
		t.Fatalf("expected empty snapshot when only __SCOPED__ has proxies, got %+v", snapScopedOnly)
	}
}

func TestDefaultProxyResolverSingletonReusedByStandaloneHelpers(t *testing.T) {
	r1 := defaultProxyResolver()
	r2 := defaultProxyResolver()
	if r1 == nil || r1 != r2 {
		t.Fatalf("expected defaultProxyResolver() to return a shared singleton, got %p and %p", r1, r2)
	}
	tr := NewOutboundTransport(OutboundTransportOptions{})
	defer tr.CloseIdleConnections()
	if tr.ProxyResolver() != r1 {
		t.Fatalf("expected NewOutboundTransport with empty ProxyConfig to reuse defaultProxyResolver (%p), got %p", r1, tr.ProxyResolver())
	}
	trCustom := NewOutboundTransport(OutboundTransportOptions{
		ProxyConfig: ProxyConfig{HTTPSProxy: "http://127.0.0.1:7890"},
	})
	defer trCustom.CloseIdleConnections()
	if trCustom.ProxyResolver() == r1 {
		t.Fatal("expected explicit ProxyConfig to build a dedicated ProxyResolver")
	}
}

func TestParseWindowsProxySettings(t *testing.T) {
	snap1 := parseWindowsProxySettings("127.0.0.1:7890", "localhost;127.*;192.168.*;<local>")
	if snap1.HTTPProxy != "http://127.0.0.1:7890" || snap1.HTTPSProxy != "http://127.0.0.1:7890" || !snap1.ExcludeSimple {
		t.Fatalf("unexpected single-server Windows snapshot: %+v", snap1)
	}
	uLan, _ := url.Parse("http://192.168.5.10:8188")
	if !matchProxyBypass(uLan, snap1.Exceptions, snap1.ExcludeSimple) {
		t.Fatal("expected Windows 192.168.* override to match 192.168.5.10")
	}

	snap2 := parseWindowsProxySettings("http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080", "*.corp.local")
	if snap2.HTTPProxy != "http://127.0.0.1:8080" || snap2.HTTPSProxy != "http://127.0.0.1:8443" || snap2.SOCKSProxy != "socks5://127.0.0.1:1080" {
		t.Fatalf("unexpected per-scheme Windows snapshot: %+v", snap2)
	}
}

func TestOutboundTransport_HTTP2AndConnectionPoolingAcrossGETAndPOST(t *testing.T) {
	var (
		mu          sync.Mutex
		protos      []string
		remoteAddrs []string
	)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		protos = append(protos, r.Proto)
		remoteAddrs = append(remoteAddrs, r.RemoteAddr)
		mu.Unlock()
		_, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "ok:"+r.Method)
	}))
	srv.EnableHTTP2 = true
	srv.StartTLS()
	defer srv.Close()

	baseTLS := srv.Client().Transport.(*http.Transport).TLSClientConfig
	transport := NewOutboundTransport(OutboundTransportOptions{
		AllowLoopback:   true,
		TLSClientConfig: &tls.Config{RootCAs: baseTLS.RootCAs},
		ProxyResolver:   NewProxyResolverWithOptions(ProxyResolverOptions{LookupEnv: mapEnvLookup(nil), DisableOSProxy: true}),
	})
	defer transport.CloseIdleConnections()

	client := &http.Client{Transport: transport}
	for _, tc := range []struct {
		method string
		body   string
	}{
		{http.MethodGet, ""},
		{http.MethodPost, `{"hello":"world"}`},
		{http.MethodGet, ""},
		{http.MethodPost, `{"second":"post"}`},
	} {
		var bodyReader io.Reader
		if tc.body != "" {
			bodyReader = strings.NewReader(tc.body)
		}
		req, err := http.NewRequestWithContext(context.Background(), tc.method, srv.URL+"/v1/test", bodyReader)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s request failed: %v", tc.method, err)
		}
		got, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if string(got) != "ok:"+tc.method {
			t.Fatalf("body = %q, want ok:%s", string(got), tc.method)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(protos) != 4 {
		t.Fatalf("expected 4 requests, got %d", len(protos))
	}
	for i, proto := range protos {
		if proto != "HTTP/2.0" {
			t.Fatalf("request %d negotiated %q, want HTTP/2.0", i, proto)
		}
	}
	for i := 1; i < len(remoteAddrs); i++ {
		if remoteAddrs[i] != remoteAddrs[0] {
			t.Fatalf("expected pooled connection reuse across GET and POST, got remoteAddrs=%v", remoteAddrs)
		}
	}
}

func TestOutboundTransport_ProxiesHTTPSThroughLocalhostConnectProxyWithAllowLoopbackFalse(t *testing.T) {
	const upstreamHost = "api.cloud-provider.example"
	upstreamPool, upstreamCert := generateTestTLSLeaf(t, upstreamHost)
	upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "via-connect-proxy:"+r.Host)
	}))
	upstream.EnableHTTP2 = true
	upstream.TLS = &tls.Config{Certificates: []tls.Certificate{upstreamCert}}
	upstream.StartTLS()
	defer upstream.Close()

	var connectSeen atomic.Int32
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT required", http.StatusMethodNotAllowed)
			return
		}
		connectSeen.Add(1)
		targetConn, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", upstream.Listener.Addr().String())
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			_ = targetConn.Close()
			http.Error(w, "hijack unsupported", http.StatusInternalServerError)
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

	// Note: allowLoopback=false for cloud endpoints, yet the proxy at 127.0.0.1:<port>
	// MUST still be reachable, and DNS failure locally MUST NOT block proxied HTTPS!
	failingDNS := testResolver{lookup: func(_ context.Context, host string) ([]string, error) {
		return nil, errors.New("no local DNS in corporate proxy mode: " + host)
	}}
	pr := NewProxyResolverWithOptions(ProxyResolverOptions{
		LookupEnv: mapEnvLookup(map[string]string{}),
		ReadOSProxy: func(context.Context) (SystemProxySnapshot, error) {
			return SystemProxySnapshot{HTTPSProxy: proxySrv.URL}, nil
		},
	})
	transport := NewOutboundTransport(OutboundTransportOptions{
		AllowLoopback:   false,
		ProxyResolver:   pr,
		Resolver:        failingDNS,
		TLSClientConfig: &tls.Config{RootCAs: upstreamPool},
	})
	defer transport.CloseIdleConnections()

	// ValidateEndpointWithProxy also succeeds without local DNS when a proxy applies.
	targetURL := "https://" + upstreamHost + "/v1/models"
	if err := ValidateEndpointWithProxy(context.Background(), failingDNS, pr, targetURL, false); err != nil {
		t.Fatalf("ValidateEndpointWithProxy should succeed with active OS proxy: %v", err)
	}

	client := &http.Client{Transport: transport}
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, targetURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("proxied HTTPS request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if string(body) != "via-connect-proxy:"+upstreamHost {
		t.Fatalf("unexpected proxied body: %q", string(body))
	}
	if connectSeen.Load() != 1 {
		t.Fatalf("expected 1 CONNECT tunnel through localhost proxy, got %d", connectSeen.Load())
	}

	// Metadata endpoints stay blocked EVEN when an OS proxy is active!
	for _, blocked := range []string{
		"https://169.254.169.254/latest/meta-data/",
		"https://[fd00:ec2::254]/latest/meta-data/",
		"https://metadata.google.internal/computeMetadata/v1/",
	} {
		reqBlocked, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, blocked, nil)
		if _, err := client.Do(reqBlocked); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("expected ErrEndpointPolicy for %s even with proxy active, got %v", blocked, err)
		}
	}
}

func TestOutboundTransport_DirectAllowsFakeIPTailscaleULAAndBlocksMetadata(t *testing.T) {
	var dialed []string
	transport := NewOutboundTransport(OutboundTransportOptions{
		AllowLoopback: false,
		ProxyResolver: NewProxyResolverWithOptions(ProxyResolverOptions{LookupEnv: mapEnvLookup(nil), DisableOSProxy: true}),
		Resolver: testResolver{lookup: func(_ context.Context, host string) ([]string, error) {
			switch host {
			case "clash-fake.example":
				return []string{"198.18.0.42"}, nil
			case "tailscale.example":
				return []string{"100.64.12.34"}, nil
			case "ula.example":
				return []string{"fd12:3456:789a::1"}, nil
			case "meta-v4.example":
				return []string{"169.254.169.254"}, nil
			case "meta-v6.example":
				return []string{"fd00:ec2::254"}, nil
			case "loopback.example":
				return []string{"127.0.0.1"}, nil
			default:
				return nil, errors.New("unknown host")
			}
		}},
		DialFn: func(_ context.Context, _ string, addr string) (net.Conn, error) {
			dialed = append(dialed, addr)
			return nil, errors.New("sentinel dial reached")
		},
	})
	defer transport.CloseIdleConnections()

	// Allowed ranges reach DialFn (with sentinel dial error, NOT policy error).
	for _, host := range []string{"clash-fake.example", "tailscale.example", "ula.example"} {
		req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://"+host+"/v1", nil)
		_, err := transport.RoundTrip(req)
		if err == nil || !strings.Contains(err.Error(), "sentinel dial reached") {
			t.Fatalf("expected %s to pass policy and reach dial, got %v", host, err)
		}
	}
	if len(dialed) != 3 || dialed[0] != "198.18.0.42:443" || dialed[1] != "100.64.12.34:443" || dialed[2] != "[fd12:3456:789a::1]:443" {
		t.Fatalf("unexpected dialed addresses: %v", dialed)
	}

	// Blocked metadata and disallowed loopback never reach DialFn.
	for _, host := range []string{"meta-v4.example", "meta-v6.example", "loopback.example"} {
		req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://"+host+"/v1", nil)
		_, err := transport.RoundTrip(req)
		if !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("expected ErrEndpointPolicy for %s, got %v", host, err)
		}
	}
	if len(dialed) != 3 {
		t.Fatalf("blocked hosts must not dial: dialed=%v", dialed)
	}
}

func TestNewProxyTunnelDialContext_HTTPHTTPSConnectAndSOCKS5WithoutLocalDNS(t *testing.T) {
	// Echo TCP upstream server.
	echoLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = echoLn.Close() }()
	go func() {
		for {
			c, acceptErr := echoLn.Accept()
			if acceptErr != nil {
				return
			}
			go func(conn net.Conn) {
				defer func() { _ = conn.Close() }()
				buf := make([]byte, 64)
				n, readErr := conn.Read(buf)
				if readErr == nil && n > 0 {
					_, _ = conn.Write(append([]byte("echo:"), buf[:n]...))
				}
			}(c)
		}
	}()

	var dnsCalls atomic.Int32
	failingDNS := testResolver{lookup: func(_ context.Context, host string) ([]string, error) {
		dnsCalls.Add(1)
		return nil, errors.New("unexpected local DNS lookup: " + host)
	}}

	// 1. HTTP CONNECT proxy with Proxy-Authorization.
	var seenAuthority, seenAuth string
	httpConnectProxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT only", http.StatusMethodNotAllowed)
			return
		}
		seenAuthority = r.Host
		seenAuth = r.Header.Get("Proxy-Authorization")
		upstream, dialErr := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", echoLn.Addr().String())
		if dialErr != nil {
			http.Error(w, dialErr.Error(), http.StatusBadGateway)
			return
		}
		clientConn, _, hijackErr := w.(http.Hijacker).Hijack()
		if hijackErr != nil {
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
	defer httpConnectProxy.Close()

	httpProxyURL, _ := url.Parse(httpConnectProxy.URL)
	httpProxyURL.User = url.UserPassword("alice", "s3cr3t")
	httpDial, err := NewProxyTunnelDialContext(httpProxyURL, ProxyTunnelOptions{Resolver: failingDNS})
	if err != nil {
		t.Fatalf("NewProxyTunnelDialContext(http): %v", err)
	}
	conn, err := httpDial(context.Background(), "tcp", "proxy-only.example:8443")
	if err != nil {
		t.Fatalf("HTTP CONNECT tunnel dial failed: %v", err)
	}
	_, _ = conn.Write([]byte("ping"))
	got := make([]byte, 32)
	n, err := conn.Read(got)
	_ = conn.Close()
	if err != nil || string(got[:n]) != "echo:ping" {
		t.Fatalf("HTTP CONNECT echo = (%q, %v), want echo:ping", string(got[:n]), err)
	}
	if seenAuthority != "proxy-only.example:8443" {
		t.Fatalf("CONNECT authority = %q, want proxy-only.example:8443", seenAuthority)
	}
	wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("alice:s3cr3t"))
	if seenAuth != wantAuth {
		t.Fatalf("Proxy-Authorization = %q, want %q", seenAuth, wantAuth)
	}

	// 2. HTTPS CONNECT proxy (TLS to proxy itself).
	httpsProxySrv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "CONNECT only", http.StatusMethodNotAllowed)
			return
		}
		upstream, dialErr := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(r.Context(), "tcp", echoLn.Addr().String())
		if dialErr != nil {
			http.Error(w, dialErr.Error(), http.StatusBadGateway)
			return
		}
		clientConn, _, hijackErr := w.(http.Hijacker).Hijack()
		if hijackErr != nil {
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
	httpsProxySrv.StartTLS()
	defer httpsProxySrv.Close()

	httpsProxyURL, _ := url.Parse(httpsProxySrv.URL)
	proxyRoots := httpsProxySrv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	httpsDial, err := NewProxyTunnelDialContext(httpsProxyURL, ProxyTunnelOptions{
		Resolver:       failingDNS,
		ProxyTLSConfig: &tls.Config{RootCAs: proxyRoots},
	})
	if err != nil {
		t.Fatalf("NewProxyTunnelDialContext(https): %v", err)
	}
	connHTTPS, err := httpsDial(context.Background(), "tcp", "proxy-only.example:443")
	if err != nil {
		t.Fatalf("HTTPS CONNECT tunnel dial failed: %v", err)
	}
	_, _ = connHTTPS.Write([]byte("tls-proxy"))
	n, err = connHTTPS.Read(got)
	_ = connHTTPS.Close()
	if err != nil || string(got[:n]) != "echo:tls-proxy" {
		t.Fatalf("HTTPS CONNECT echo = (%q, %v), want echo:tls-proxy", string(got[:n]), err)
	}

	// 3. SOCKS5 proxy forwarding FQDN without local DNS.
	var socksHostSeen atomic.Value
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
				socksHostSeen.Store(string(hostBuf))
				upstream, dialErr := net.DialTimeout("tcp", echoLn.Addr().String(), 5*time.Second)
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

	socksURL, _ := url.Parse("socks5://" + socksLn.Addr().String())
	socksDial, err := NewProxyTunnelDialContext(socksURL, ProxyTunnelOptions{Resolver: failingDNS})
	if err != nil {
		t.Fatalf("NewProxyTunnelDialContext(socks5): %v", err)
	}
	connSocks, err := socksDial(context.Background(), "tcp", "socks-only.example:443")
	if err != nil {
		t.Fatalf("SOCKS5 tunnel dial failed: %v", err)
	}
	_, _ = connSocks.Write([]byte("socks"))
	n, err = connSocks.Read(got)
	_ = connSocks.Close()
	if err != nil || string(got[:n]) != "echo:socks" {
		t.Fatalf("SOCKS5 echo = (%q, %v), want echo:socks", string(got[:n]), err)
	}
	if socksHostSeen.Load() != "socks-only.example" {
		t.Fatalf("SOCKS5 target FQDN = %v, want socks-only.example", socksHostSeen.Load())
	}
	if dnsCalls.Load() != 0 {
		t.Fatalf("expected 0 local DNS lookups for proxy-only hostnames, got %d", dnsCalls.Load())
	}

	// 4. Blocked metadata proxy is rejected.
	metaProxy, _ := url.Parse("http://169.254.169.254:80")
	if _, err := NewProxyTunnelDialContext(metaProxy, ProxyTunnelOptions{}); !errors.Is(err, ErrEndpointPolicy) {
		t.Fatalf("expected ErrEndpointPolicy for metadata proxy, got %v", err)
	}

	// 5. Obfuscated numeric IPv4 and trailing-dot IP targets/proxies are rejected in tunnel mode.
	for _, badProxy := range []string{
		"http://2852039166:80",
		"http://0xa9fea9fe:80",
		"http://127.1:8080",
		"http://169.254.169.254.:80",
		"http://metadata.google.internal.:80",
	} {
		u, _ := url.Parse(badProxy)
		if _, err := NewProxyTunnelDialContext(u, ProxyTunnelOptions{}); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("expected ErrEndpointPolicy for proxy %s, got %v", badProxy, err)
		}
	}
	for _, badTarget := range []string{
		"2852039166:443",
		"0xa9fea9fe:443",
		"127.1:443",
		"169.254.169.254.:443",
		"metadata.google.internal.:443",
	} {
		if _, err := httpDial(context.Background(), "tcp", badTarget); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("expected ErrEndpointPolicy for HTTP CONNECT target %s, got %v", badTarget, err)
		}
		if _, err := socksDial(context.Background(), "tcp", badTarget); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("expected ErrEndpointPolicy for SOCKS5 target %s, got %v", badTarget, err)
		}
	}
}

func TestRejectsObfuscatedNumericIPv4AndTrailingDotIPsInDirectAndProxyModes(t *testing.T) {
	obfuscated := []string{
		"https://2852039166/latest/meta-data/",
		"https://0xa9fea9fe/latest/meta-data/",
		"https://127.1/v1",
		"https://169.254.169.254./latest/meta-data/",
		"https://127.0.0.1./v1",
		"https://0177.0.0.1/v1",
		"https://0251.0376.0251.0376/latest/meta-data/",
		"https://metadata.google.internal./computeMetadata/v1/",
	}

	proxiedResolver := NewProxyResolverWithOptions(ProxyResolverOptions{
		Config:         ProxyConfig{HTTPSProxy: "http://127.0.0.1:7890"},
		DisableOSProxy: true,
	})
	directResolver := NewProxyResolverWithOptions(ProxyResolverOptions{
		LookupEnv:      mapEnvLookup(nil),
		DisableOSProxy: true,
	})
	failingDNS := testResolver{lookup: func(_ context.Context, host string) ([]string, error) {
		return nil, errors.New("unexpected DNS lookup for " + host)
	}}
	dialCalled := false
	proxiedTransport := NewOutboundTransport(OutboundTransportOptions{
		AllowLoopback: true,
		ProxyResolver: proxiedResolver,
		Resolver:      failingDNS,
		DialFn: func(context.Context, string, string) (net.Conn, error) {
			dialCalled = true
			return nil, errors.New("unexpected dial")
		},
	})
	defer proxiedTransport.CloseIdleConnections()
	directTransport := NewOutboundTransport(OutboundTransportOptions{
		AllowLoopback: true,
		ProxyResolver: directResolver,
		Resolver:      failingDNS,
		DialFn: func(context.Context, string, string) (net.Conn, error) {
			dialCalled = true
			return nil, errors.New("unexpected dial")
		},
	})
	defer directTransport.CloseIdleConnections()

	for _, raw := range obfuscated {
		if err := ValidateEndpointWithProxy(context.Background(), failingDNS, proxiedResolver, raw, true); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("ValidateEndpointWithProxy(proxied, %s) = %v, want ErrEndpointPolicy", raw, err)
		}
		if err := ValidateEndpointWithProxy(context.Background(), failingDNS, directResolver, raw, true); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("ValidateEndpointWithProxy(direct, %s) = %v, want ErrEndpointPolicy", raw, err)
		}
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, raw, nil)
		if err != nil {
			t.Fatalf("NewRequest(%s): %v", raw, err)
		}
		if _, err := proxiedTransport.RoundTrip(req); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("proxiedTransport.RoundTrip(%s) = %v, want ErrEndpointPolicy", raw, err)
		}
		if _, err := directTransport.RoundTrip(req); !errors.Is(err, ErrEndpointPolicy) {
			t.Fatalf("directTransport.RoundTrip(%s) = %v, want ErrEndpointPolicy", raw, err)
		}
	}
	if dialCalled {
		t.Fatal("blocked obfuscated/trailing-dot hosts must never reach dialer")
	}
}
