package endpointsec

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/http/httpproxy"
)

const (
	defaultOSProxyCacheTTL = 15 * time.Second
	defaultOSProxyTimeout  = 1500 * time.Millisecond
)

// ProxyConfig holds explicit Runtime outbound proxy settings (highest priority layer).
type ProxyConfig struct {
	HTTPProxy  string
	HTTPSProxy string
	AllProxy   string
	NoProxy    string
}

// SystemProxySnapshot represents normalized OS-level system proxy settings
// (macOS SystemConfiguration / scutil --proxy or Windows WinINET / WinHTTP).
type SystemProxySnapshot struct {
	HTTPProxy     string
	HTTPSProxy    string
	SOCKSProxy    string
	Exceptions    []string
	ExcludeSimple bool
}

// ProxyResolverOptions customizes a ProxyResolver. Production callers may leave
// optional fields zero to use os.LookupEnv, the OS system proxy reader, and default TTLs.
type ProxyResolverOptions struct {
	Config         ProxyConfig
	LookupEnv      func(string) (string, bool)
	ReadOSProxy    func(context.Context) (SystemProxySnapshot, error)
	Now            func() time.Time
	OSCacheTTL     time.Duration
	OSReadTimeout  time.Duration
	DisableOSProxy bool
}

type osProxyRefreshCall struct {
	done chan struct{}
	snap SystemProxySnapshot
	err  error
}

// ProxyResolver resolves outbound proxy URLs across three ordered layers:
//  1. Explicit Runtime / configured proxy settings (ProxyConfig or NIMI_RUNTIME_*_PROXY env)
//  2. Standard environment variables (HTTP_PROXY, HTTPS_PROXY, ALL_PROXY, NO_PROXY)
//  3. OS system proxy fallback (macOS scutil --proxy, Windows WinINET/WinHTTP), cached with TTL
type ProxyResolver struct {
	config         ProxyConfig
	lookupEnv      func(string) (string, bool)
	readOSProxy    func(context.Context) (SystemProxySnapshot, error)
	now            func() time.Time
	osCacheTTL     time.Duration
	osReadTimeout  time.Duration
	disableOSProxy bool

	mu         sync.Mutex
	osCached   bool
	osCachedAt time.Time
	osSnapshot SystemProxySnapshot
	osInflight *osProxyRefreshCall
}

// defaultProxyResolver returns the process-wide default 15s-cached ProxyResolver
// reused by standalone endpointsec helpers when no custom ProxyResolver is supplied.
var defaultProxyResolver = sync.OnceValue(func() *ProxyResolver {
	return NewProxyResolver(ProxyConfig{})
})

// NewProxyResolver constructs a layered ProxyResolver using cfg as Layer 1,
// standard process environment variables as Layer 2, and cached OS system proxy
// lookup as Layer 3.
func NewProxyResolver(cfg ProxyConfig) *ProxyResolver {
	return NewProxyResolverWithOptions(ProxyResolverOptions{Config: cfg})
}

// NewProxyResolverWithOptions constructs a layered ProxyResolver with explicit hooks.
func NewProxyResolverWithOptions(opts ProxyResolverOptions) *ProxyResolver {
	lookupEnv := opts.LookupEnv
	if lookupEnv == nil {
		lookupEnv = os.LookupEnv
	}
	osReader := opts.ReadOSProxy
	if osReader == nil {
		osReader = readOSProxy
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	cacheTTL := opts.OSCacheTTL
	if cacheTTL <= 0 {
		cacheTTL = defaultOSProxyCacheTTL
	}
	readTimeout := opts.OSReadTimeout
	if readTimeout <= 0 {
		readTimeout = defaultOSProxyTimeout
	}
	return &ProxyResolver{
		config:         opts.Config,
		lookupEnv:      lookupEnv,
		readOSProxy:    osReader,
		now:            nowFn,
		osCacheTTL:     cacheTTL,
		osReadTimeout:  readTimeout,
		disableOSProxy: opts.DisableOSProxy,
	}
}

// ProxyURL resolves the outbound proxy URL for req, compatible with http.Transport.Proxy.
func (r *ProxyResolver) ProxyURL(req *http.Request) (*url.URL, error) {
	if r == nil || req == nil || req.URL == nil {
		return nil, nil
	}
	return r.ProxyURLForTarget(req.Context(), req.URL)
}

// ProxyURLForTarget resolves the outbound proxy URL for target across the configured,
// environment, and OS system proxy layers.
func (r *ProxyResolver) ProxyURLForTarget(ctx context.Context, target *url.URL) (*url.URL, error) {
	if r == nil || target == nil {
		return nil, nil
	}
	scheme := strings.ToLower(strings.TrimSpace(target.Scheme))
	switch scheme {
	case "http", "https":
	case "ws":
		scheme = "http"
	case "wss":
		scheme = "https"
	default:
		return nil, nil
	}
	normalized := *target
	normalized.Scheme = scheme

	host := strings.TrimSpace(normalized.Hostname())
	if host == "" {
		return nil, nil
	}
	cleanHost, addr, isIP, hostErr := validateNormalizedHost(host)
	if hostErr != nil {
		return nil, fmt.Errorf("%w: %w", ErrEndpointPolicy, hostErr)
	}
	// Never route loopback or cloud-metadata destinations through a proxy.
	if isLoopbackHost(cleanHost) || IsBlockedMetadataHost(cleanHost) {
		return nil, nil
	}
	if isIP {
		unmapped := addr.Unmap()
		if unmapped.IsLoopback() || CheckMetadataOrLinkLocalAddr(unmapped) != nil {
			return nil, nil
		}
	}

	// Layer 1: Explicit Runtime / configured proxy settings.
	configured := r.effectiveConfiguredProxy()
	if configured.NoProxy != "" && matchesNoProxyList(&normalized, configured.NoProxy) {
		return nil, nil
	}
	if configured.hasProxy() {
		proxyURL, err := resolveFromProxyConfig(configured, &normalized)
		if err != nil {
			return nil, err
		}
		if proxyURL != nil {
			if err := validateProxyURL(proxyURL); err != nil {
				return nil, err
			}
			return proxyURL, nil
		}
		// If the matching scheme explicitly had a configured proxy (and was bypassed),
		// do not fall through to env/OS proxy. Only fall through if the requested scheme
		// had no configured proxy at all (e.g. HTTPProxy set, HTTPSProxy/AllProxy empty).
		if configured.hasProxyForScheme(scheme) {
			return nil, nil
		}
	}

	// Layer 2: Standard environment proxy variables (HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY).
	envCfg := r.effectiveEnvProxy(configured.NoProxy)
	if envCfg.NoProxy != "" && matchesNoProxyList(&normalized, envCfg.NoProxy) {
		return nil, nil
	}
	if envCfg.hasProxy() {
		proxyURL, err := resolveFromProxyConfig(envCfg, &normalized)
		if err != nil {
			return nil, err
		}
		if proxyURL != nil {
			if err := validateProxyURL(proxyURL); err != nil {
				return nil, err
			}
			return proxyURL, nil
		}
		// If the matching scheme explicitly had a proxy configured (and was bypassed),
		// do not fall through to OS proxy. Only fall through if the requested scheme
		// had no env proxy at all (e.g. HTTP_PROXY set, HTTPS_PROXY/ALL_PROXY empty).
		if envCfg.hasProxyForScheme(scheme) {
			return nil, nil
		}
	}

	// Layer 3: OS system proxy fallback (cached, bounded timeout, non-blocking on error).
	if r.disableOSProxy {
		return nil, nil
	}
	snapshot := r.cachedOSSystemProxy(ctx)
	proxyURL, err := resolveFromSystemSnapshot(snapshot, &normalized)
	if err != nil {
		return nil, err
	}
	if proxyURL != nil {
		if err := validateProxyURL(proxyURL); err != nil {
			return nil, err
		}
	}
	return proxyURL, nil
}

func (c ProxyConfig) hasProxy() bool {
	return strings.TrimSpace(c.HTTPProxy) != "" ||
		strings.TrimSpace(c.HTTPSProxy) != "" ||
		strings.TrimSpace(c.AllProxy) != ""
}

func (c ProxyConfig) hasProxyForScheme(scheme string) bool {
	if strings.TrimSpace(c.AllProxy) != "" {
		return true
	}
	if scheme == "https" {
		return strings.TrimSpace(c.HTTPSProxy) != ""
	}
	return strings.TrimSpace(c.HTTPProxy) != ""
}

func (r *ProxyResolver) effectiveConfiguredProxy() ProxyConfig {
	cfg := ProxyConfig{
		HTTPProxy:  strings.TrimSpace(r.config.HTTPProxy),
		HTTPSProxy: strings.TrimSpace(r.config.HTTPSProxy),
		AllProxy:   strings.TrimSpace(r.config.AllProxy),
		NoProxy:    strings.TrimSpace(r.config.NoProxy),
	}
	if cfg.HTTPProxy == "" {
		cfg.HTTPProxy = r.envValue("NIMI_RUNTIME_HTTP_PROXY", "nimi_runtime_http_proxy")
	}
	if cfg.HTTPSProxy == "" {
		cfg.HTTPSProxy = r.envValue("NIMI_RUNTIME_HTTPS_PROXY", "nimi_runtime_https_proxy")
	}
	if cfg.AllProxy == "" {
		cfg.AllProxy = r.envValue("NIMI_RUNTIME_ALL_PROXY", "nimi_runtime_all_proxy")
	}
	if cfg.NoProxy == "" {
		cfg.NoProxy = r.envValue("NIMI_RUNTIME_NO_PROXY", "nimi_runtime_no_proxy")
	}
	return cfg
}

func (r *ProxyResolver) effectiveEnvProxy(extraNoProxy string) ProxyConfig {
	noProxy := joinNonEmpty(",", extraNoProxy, r.envValue("NO_PROXY", "no_proxy"))
	return ProxyConfig{
		HTTPProxy:  r.envValue("HTTP_PROXY", "http_proxy"),
		HTTPSProxy: r.envValue("HTTPS_PROXY", "https_proxy"),
		AllProxy:   r.envValue("ALL_PROXY", "all_proxy"),
		NoProxy:    noProxy,
	}
}

func (r *ProxyResolver) envValue(primary, fallback string) string {
	if r == nil || r.lookupEnv == nil {
		return ""
	}
	if val, ok := r.lookupEnv(primary); ok && strings.TrimSpace(val) != "" {
		return strings.TrimSpace(val)
	}
	if val, ok := r.lookupEnv(fallback); ok && strings.TrimSpace(val) != "" {
		return strings.TrimSpace(val)
	}
	return ""
}

const osProxyErrorBackoff = time.Second

func (r *ProxyResolver) cachedOSSystemProxy(ctx context.Context) SystemProxySnapshot {
	if ctx == nil {
		ctx = context.Background()
	}

	now := r.now()
	r.mu.Lock()
	if r.osCached && now.Sub(r.osCachedAt) < r.osCacheTTL {
		snap := r.osSnapshot
		r.mu.Unlock()
		return snap
	}
	prevSnap := r.osSnapshot
	hasPrev := r.osCached

	// Never let an already-canceled caller trigger or poison the shared OS proxy cache.
	if ctx.Err() != nil {
		r.mu.Unlock()
		if hasPrev {
			return prevSnap
		}
		return SystemProxySnapshot{}
	}

	call := r.osInflight
	if call == nil {
		call = &osProxyRefreshCall{done: make(chan struct{})}
		r.osInflight = call
		go func(c *osProxyRefreshCall, previous SystemProxySnapshot, hadPrevious bool) {
			detachedCtx, cancel := context.WithTimeout(context.Background(), r.osReadTimeout)
			defer cancel()

			snap, err := r.readOSProxy(detachedCtx)

			r.mu.Lock()
			if err == nil {
				r.osSnapshot = snap
				r.osCachedAt = r.now()
				r.osCached = true
				c.snap = snap
			} else {
				// Preserve any previously valid OS proxy snapshot and use a short
				// retry backoff instead of poisoning the full cache TTL with empty.
				c.err = err
				backoff := osProxyErrorBackoff
				if backoff > r.osCacheTTL {
					backoff = r.osCacheTTL
				}
				if hadPrevious {
					r.osSnapshot = previous
					r.osCachedAt = r.now().Add(-r.osCacheTTL + backoff)
					r.osCached = true
					c.snap = previous
				} else {
					c.snap = SystemProxySnapshot{}
				}
			}
			if r.osInflight == c {
				r.osInflight = nil
			}
			r.mu.Unlock()
			close(c.done)
		}(call, prevSnap, hasPrev)
	}
	r.mu.Unlock()

	select {
	case <-call.done:
		return call.snap
	case <-ctx.Done():
		if hasPrev {
			return prevSnap
		}
		return SystemProxySnapshot{}
	}
}

func resolveFromProxyConfig(cfg ProxyConfig, target *url.URL) (*url.URL, error) {
	if target == nil {
		return nil, nil
	}
	if cfg.NoProxy != "" && matchesNoProxyList(target, cfg.NoProxy) {
		return nil, nil
	}
	httpProxy := strings.TrimSpace(cfg.HTTPProxy)
	httpsProxy := strings.TrimSpace(cfg.HTTPSProxy)
	allProxy := strings.TrimSpace(cfg.AllProxy)
	if httpProxy == "" {
		httpProxy = allProxy
	}
	if httpsProxy == "" {
		httpsProxy = allProxy
	}
	hpCfg := &httpproxy.Config{
		HTTPProxy:  httpProxy,
		HTTPSProxy: httpsProxy,
		NoProxy:    strings.TrimSpace(cfg.NoProxy),
	}
	proxyURL, err := hpCfg.ProxyFunc()(target)
	if err != nil {
		return nil, fmt.Errorf("endpointsec: invalid proxy configuration: %w", err)
	}
	return proxyURL, nil
}

func resolveFromSystemSnapshot(snap SystemProxySnapshot, target *url.URL) (*url.URL, error) {
	if target == nil {
		return nil, nil
	}
	if matchProxyBypass(target, snap.Exceptions, snap.ExcludeSimple) {
		return nil, nil
	}
	var raw string
	switch strings.ToLower(target.Scheme) {
	case "https":
		raw = strings.TrimSpace(snap.HTTPSProxy)
		if raw == "" {
			raw = strings.TrimSpace(snap.SOCKSProxy)
		}
	case "http":
		raw = strings.TrimSpace(snap.HTTPProxy)
		if raw == "" {
			raw = strings.TrimSpace(snap.SOCKSProxy)
		}
	default:
		return nil, nil
	}
	if raw == "" {
		return nil, nil
	}
	return parseNormalizedProxyURL(raw)
}

func parseNormalizedProxyURL(raw string) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if !strings.Contains(trimmed, "://") {
		trimmed = "http://" + trimmed
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("endpointsec: invalid proxy URL %q: %w", raw, err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	switch scheme {
	case "http", "https", "socks5", "socks5h":
		parsed.Scheme = scheme
	default:
		return nil, fmt.Errorf("endpointsec: unsupported proxy scheme %q", parsed.Scheme)
	}
	if parsed.Host == "" || strings.TrimSpace(parsed.Hostname()) == "" {
		return nil, fmt.Errorf("endpointsec: proxy URL %q has no host", raw)
	}
	return parsed, nil
}

// validateProxyURL verifies the proxy itself is well-formed and does not target
// cloud metadata or link-local addresses. Loopback (e.g. 127.0.0.1:7890) and
// private LAN proxies are intentionally allowed.
func validateProxyURL(proxyURL *url.URL) error {
	if proxyURL == nil {
		return nil
	}
	scheme := strings.ToLower(proxyURL.Scheme)
	switch scheme {
	case "http", "https", "socks5", "socks5h":
	default:
		return fmt.Errorf("%w: unsupported proxy scheme %q", ErrEndpointPolicy, proxyURL.Scheme)
	}
	host := strings.TrimSpace(proxyURL.Hostname())
	if host == "" {
		return fmt.Errorf("%w: proxy URL has no host", ErrEndpointPolicy)
	}
	cleanHost, addr, isIP, hostErr := validateNormalizedHost(host)
	if hostErr != nil {
		return fmt.Errorf("%w: proxy host %q is invalid: %w", ErrEndpointPolicy, host, hostErr)
	}
	if IsBlockedMetadataHost(cleanHost) {
		return fmt.Errorf("%w: proxy host %q is blocked", ErrEndpointPolicy, host)
	}
	if isIP {
		if addr.Zone() != "" {
			return fmt.Errorf("%w: scoped proxy address %q is blocked", ErrEndpointPolicy, host)
		}
		if err := checkProxySafeAddr(addr); err != nil {
			return fmt.Errorf("%w: proxy address %s is blocked: %w", ErrEndpointPolicy, host, err)
		}
	}
	return nil
}

func matchesNoProxyList(target *url.URL, noProxy string) bool {
	if strings.TrimSpace(noProxy) == "" || target == nil {
		return false
	}
	parts := strings.Split(noProxy, ",")
	return matchProxyBypass(target, parts, false)
}

func matchProxyBypass(target *url.URL, entries []string, excludeSimple bool) bool {
	if target == nil {
		return false
	}
	host := strings.TrimRight(strings.ToLower(strings.TrimSpace(target.Hostname())), ".")
	if host == "" {
		return false
	}
	targetPort := effectiveTargetPort(target)
	targetAddr, isLiteralIP := parseUnmappedAddr(host)

	if excludeSimple && !isLiteralIP && !strings.Contains(host, ".") {
		return true
	}

	for _, rawEntry := range entries {
		entry := strings.ToLower(strings.TrimSpace(rawEntry))
		if entry == "" {
			continue
		}
		if entry == "*" {
			return true
		}
		if entry == "<local>" {
			if !isLiteralIP && !strings.Contains(host, ".") {
				return true
			}
			continue
		}

		// CIDR match (including macOS short CIDRs such as "169.254/16" or "10/8").
		if strings.Contains(entry, "/") {
			if isLiteralIP {
				if prefix, ok := parseFlexibleCIDR(entry); ok && prefix.Contains(targetAddr) {
					return true
				}
			}
			continue
		}

		// Windows-style wildcard IP prefix such as "127.*" or "192.168.*".
		if strings.HasSuffix(entry, ".*") {
			prefix := strings.TrimSuffix(entry, "*")
			if isLiteralIP && targetAddr.Is4() && strings.HasPrefix(targetAddr.String(), prefix) {
				return true
			}
			continue
		}

		// Optional explicit host:port rule (avoid misparsing bare IPv6 addresses).
		entryHost := entry
		entryPort := ""
		if strings.HasPrefix(entry, "[") {
			if h, p, err := net.SplitHostPort(entry); err == nil {
				entryHost = h
				entryPort = p
			} else {
				entryHost = strings.Trim(entry, "[]")
			}
		} else if strings.Count(entry, ":") == 1 {
			if h, p, err := net.SplitHostPort(entry); err == nil {
				entryHost = h
				entryPort = p
			}
		}
		if entryPort != "" && entryPort != targetPort {
			continue
		}

		if entryAddr, ok := parseUnmappedAddr(entryHost); ok {
			if isLiteralIP && entryAddr == targetAddr {
				return true
			}
			continue
		}

		if strings.HasPrefix(entryHost, "*.") {
			suffix := entryHost[1:] // ".example.com"
			if strings.HasSuffix(host, suffix) {
				return true
			}
			continue
		}
		if strings.HasPrefix(entryHost, ".") {
			if strings.HasSuffix(host, entryHost) {
				return true
			}
			continue
		}
		if host == entryHost || strings.HasSuffix(host, "."+entryHost) {
			return true
		}
	}
	return false
}

func parseFlexibleCIDR(raw string) (netip.Prefix, bool) {
	if prefix, err := netip.ParsePrefix(raw); err == nil {
		return prefix, true
	}
	// Expand macOS short IPv4 CIDRs like "169.254/16" or "10/8" -> "169.254.0.0/16".
	parts := strings.Split(raw, "/")
	if len(parts) != 2 || strings.Contains(parts[0], ":") {
		return netip.Prefix{}, false
	}
	maskBits, err := strconv.Atoi(parts[1])
	if err != nil || maskBits < 0 || maskBits > 32 {
		return netip.Prefix{}, false
	}
	octets := strings.Split(parts[0], ".")
	if len(octets) == 0 || len(octets) >= 4 {
		return netip.Prefix{}, false
	}
	for len(octets) < 4 {
		octets = append(octets, "0")
	}
	expanded := strings.Join(octets, ".") + "/" + parts[1]
	prefix, err := netip.ParsePrefix(expanded)
	if err != nil {
		return netip.Prefix{}, false
	}
	return prefix, true
}

func parseUnmappedAddr(host string) (netip.Addr, bool) {
	addr, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil || addr.Zone() != "" {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}

func effectiveTargetPort(u *url.URL) string {
	if p := u.Port(); p != "" {
		return p
	}
	if strings.EqualFold(u.Scheme, "https") {
		return "443"
	}
	return "80"
}

func joinNonEmpty(sep string, values ...string) string {
	out := make([]string, 0, len(values))
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return strings.Join(out, sep)
}

// parseScutilProxyOutput parses the output of macOS `scutil --proxy`.
// It tracks `{`/`}` brace depth, ignores `__SCOPED__` and any other nested
// sub-dictionaries, and parses only depth-1 top-level keys plus the top-level
// ExceptionsList array.
func parseScutilProxyOutput(output string) SystemProxySnapshot {
	var (
		httpEnable, httpsEnable, socksEnable bool
		httpHost, httpsHost, socksHost       string
		httpPort, httpsPort, socksPort       string
		snap                                 SystemProxySnapshot
		depth                                int
		inExceptions                         bool
	)

	scanner := bufio.NewScanner(strings.NewReader(output))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		opens := strings.Count(line, "{")
		closes := strings.Count(line, "}")
		if line == "}" {
			if depth > 0 {
				depth--
			}
			if depth < 2 {
				inExceptions = false
			}
			continue
		}
		if depth == 0 {
			depth += opens - closes
			if depth < 0 {
				depth = 0
			}
			continue
		}
		if inExceptions && depth == 2 {
			if closes > opens {
				depth += opens - closes
				if depth < 2 {
					inExceptions = false
				}
				continue
			}
			if idx := strings.Index(line, ":"); idx >= 0 {
				val := strings.TrimSpace(line[idx+1:])
				if val != "" {
					if strings.EqualFold(val, "<local>") {
						snap.ExcludeSimple = true
					}
					snap.Exceptions = append(snap.Exceptions, val)
				}
			}
			depth += opens - closes
			if depth < 2 {
				inExceptions = false
			}
			continue
		}
		if depth == 1 {
			if idx := strings.Index(line, ":"); idx >= 0 {
				key := strings.TrimSpace(line[:idx])
				val := strings.TrimSpace(line[idx+1:])
				if key == "ExceptionsList" && strings.Contains(val, "<array>") {
					depth += opens - closes
					if depth == 2 {
						inExceptions = true
					}
					continue
				}
				if opens > 0 || closes > 0 {
					// Nested dictionary or array (e.g. __SCOPED__): skip completely.
					depth += opens - closes
					if depth < 0 {
						depth = 0
					}
					continue
				}
				switch key {
				case "HTTPEnable":
					httpEnable = val == "1"
				case "HTTPProxy":
					httpHost = val
				case "HTTPPort":
					httpPort = val
				case "HTTPSEnable":
					httpsEnable = val == "1"
				case "HTTPSProxy":
					httpsHost = val
				case "HTTPSPort":
					httpsPort = val
				case "SOCKSEnable":
					socksEnable = val == "1"
				case "SOCKSProxy":
					socksHost = val
				case "SOCKSPort":
					socksPort = val
				case "ExcludeSimpleHostnames":
					if val == "1" {
						snap.ExcludeSimple = true
					}
				}
				continue
			}
		}
		depth += opens - closes
		if depth < 0 {
			depth = 0
		}
		if depth < 2 {
			inExceptions = false
		}
	}

	if httpEnable && httpHost != "" {
		snap.HTTPProxy = formatProxyHostPort("http", httpHost, httpPort)
	}
	if httpsEnable && httpsHost != "" {
		snap.HTTPSProxy = formatProxyHostPort("http", httpsHost, httpsPort)
	}
	if socksEnable && socksHost != "" {
		snap.SOCKSProxy = formatProxyHostPort("socks5", socksHost, socksPort)
	}
	return snap
}

// parseWindowsProxySettings parses Windows WinINET / WinHTTP proxy server and
// bypass override strings (e.g. "127.0.0.1:7890" or "http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891").
func parseWindowsProxySettings(proxyServer, proxyOverride string) SystemProxySnapshot {
	var snap SystemProxySnapshot
	trimmedServer := strings.TrimSpace(proxyServer)
	if trimmedServer != "" {
		// Windows WinHTTP / WinINET can separate entries by ';' or whitespace.
		entries := strings.FieldsFunc(trimmedServer, func(r rune) bool {
			return r == ';' || r == ' ' || r == '\t'
		})
		for _, rawEntry := range entries {
			entry := strings.TrimSpace(rawEntry)
			if entry == "" {
				continue
			}
			if eq := strings.Index(entry, "="); eq >= 0 {
				schemeKey := strings.ToLower(strings.TrimSpace(entry[:eq]))
				target := strings.TrimSpace(entry[eq+1:])
				if target == "" {
					continue
				}
				switch schemeKey {
				case "http":
					snap.HTTPProxy = ensureProxyScheme("http", target)
				case "https":
					snap.HTTPSProxy = ensureProxyScheme("http", target)
				case "socks", "socks5", "socks5h":
					snap.SOCKSProxy = ensureProxyScheme("socks5", target)
				}
			} else {
				normalized := ensureProxyScheme("http", entry)
				if snap.HTTPProxy == "" {
					snap.HTTPProxy = normalized
				}
				if snap.HTTPSProxy == "" {
					snap.HTTPSProxy = normalized
				}
			}
		}
	}

	for _, rawBypass := range strings.FieldsFunc(proxyOverride, func(r rune) bool {
		return r == ';' || r == ',' || r == ' ' || r == '\t'
	}) {
		bypass := strings.TrimSpace(rawBypass)
		if bypass == "" {
			continue
		}
		if strings.EqualFold(bypass, "<local>") {
			snap.ExcludeSimple = true
		}
		snap.Exceptions = append(snap.Exceptions, bypass)
	}
	return snap
}

func formatProxyHostPort(defaultScheme, host, port string) string {
	trimmedHost := strings.TrimSpace(host)
	trimmedPort := strings.TrimSpace(port)
	if strings.Contains(trimmedHost, "://") {
		return trimmedHost
	}
	if trimmedPort != "" {
		return defaultScheme + "://" + net.JoinHostPort(strings.Trim(trimmedHost, "[]"), trimmedPort)
	}
	return ensureProxyScheme(defaultScheme, trimmedHost)
}

func ensureProxyScheme(defaultScheme, raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if strings.Contains(trimmed, "://") {
		return trimmed
	}
	return defaultScheme + "://" + trimmed
}

// ErrEndpointPolicy identifies an outbound endpoint policy rejection,
// distinct from DNS lookup or general network dial failures.
var ErrEndpointPolicy = errors.New("endpointsec: endpoint policy rejected")
