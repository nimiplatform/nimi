package mediacustody

import (
	"fmt"
	"net/netip"
	"net/url"
	"path"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/net/idna"
)

const maxRemoteHTTPSURLLength = 8192

var (
	prefixIPv4ThisNetwork = netip.MustParsePrefix("0.0.0.0/8")
	prefixIPv4CGNAT       = netip.MustParsePrefix("100.64.0.0/10")
	prefixIPv4LinkLocal   = netip.MustParsePrefix("169.254.0.0/16")
	prefixIPv4Broadcast   = netip.MustParseAddr("255.255.255.255")
	prefixIPv6LinkLocal   = netip.MustParsePrefix("fe80::/10")
	prefixIPv6ULA         = netip.MustParsePrefix("fc00::/7")
	prefixIPv6NAT64WellKn = netip.MustParsePrefix("64:ff9b::/96")
	prefixIPv6NAT64Local  = netip.MustParsePrefix("64:ff9b:1::/48")
	prefixIPv66to4        = netip.MustParsePrefix("2002::/16")
	prefixIPv6Teredo      = netip.MustParsePrefix("2001::/32")
	prefixIPv6SIIT        = netip.MustParsePrefix("::ffff:0:0:0/96")
	prefixIPv6IPv4Compat  = netip.MustParsePrefix("::/96")
	prefixIPv6DiscardOnly = netip.MustParsePrefix("100::/64")
)

// ValidateRemoteHTTPSURL performs pure syntax-only validation for D-05 Cloud
// pass-through https_url inputs. It NEVER performs DNS resolution, HTTP GET,
// or HTTP HEAD requests.
//
// Enforced rules:
//   - Explicit valid MediaKind is required.
//   - No control characters or embedded whitespace.
//   - Strict https:// scheme with non-empty host and no userinfo.
//   - Rejects localhost, *.localhost, cloud metadata hostnames
//     (metadata.google.internal, metadata.goog, instance-data.ec2.internal, etc.).
//   - Rejects loopback, RFC1918 private, link-local, unspecified, IPv6 ULA,
//     CGNAT, multicast, scoped IPv6, and obfuscated numeric IPv4 literals.
func ValidateRemoteHTTPSURL(rawURL string, kind MediaKind) (string, string, error) {
	if !kind.IsValid() {
		return "", "", fmt.Errorf("https_url requires explicit valid media_kind")
	}
	if rawURL == "" {
		return "", "", fmt.Errorf("https_url must not be empty")
	}
	if len(rawURL) > maxRemoteHTTPSURLLength {
		return "", "", fmt.Errorf("https_url exceeds maximum length")
	}
	for _, r := range rawURL {
		if r < 0x20 || r == 0x7f || unicode.IsControl(r) || unicode.IsSpace(r) {
			return "", "", fmt.Errorf("https_url must not contain control or whitespace characters")
		}
	}

	parsed, err := url.Parse(rawURL)
	if err != nil {
		return "", "", fmt.Errorf("invalid https_url syntax: %w", err)
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return "", "", fmt.Errorf("remote URL must use https scheme")
	}
	if parsed.Opaque != "" {
		return "", "", fmt.Errorf("opaque https_url is not allowed")
	}
	if parsed.User != nil || strings.Contains(parsed.Host, "@") {
		return "", "", fmt.Errorf("https_url must not contain userinfo")
	}
	if parsed.Host == "" {
		return "", "", fmt.Errorf("https_url host is required")
	}
	if portStr := parsed.Port(); portStr != "" {
		port, err := strconv.Atoi(portStr)
		if err != nil || port < 1 || port > 65535 {
			return "", "", fmt.Errorf("https_url port is invalid")
		}
	}

	host := parsed.Hostname()
	if err := validateRemoteHTTPSHost(host); err != nil {
		return "", "", err
	}

	parsed.Scheme = "https"
	derivedMIME := deriveMIMEFromURLAndKind(parsed.Path, kind)
	return parsed.String(), derivedMIME, nil
}

func validateRemoteHTTPSHost(host string) error {
	trimmed := strings.TrimSpace(host)
	if trimmed == "" {
		return fmt.Errorf("https_url hostname is empty")
	}
	for _, r := range trimmed {
		if r > 0x7f || r <= 0x1f || r == 0x7f || unicode.IsSpace(r) {
			return fmt.Errorf("non-ASCII or invalid hostname %q is blocked", host)
		}
	}

	// Check canonical IPv4/IPv6 literals before DNS label validation.
	if addr, err := netip.ParseAddr(trimmed); err == nil {
		if addr.Zone() != "" {
			return fmt.Errorf("scoped IP address %q is blocked", host)
		}
		return ValidateRemoteHTTPSAddr(addr.Unmap())
	}

	lower := strings.TrimSuffix(strings.ToLower(trimmed), ".")
	if lower == "" || len(lower) > 253 ||
		strings.HasPrefix(lower, ".") ||
		strings.HasSuffix(lower, ".") ||
		strings.Contains(lower, "..") {
		return fmt.Errorf("invalid hostname %q is blocked", host)
	}
	for _, label := range strings.Split(lower, ".") {
		if !isValidASCIIDNSLabel(label) {
			return fmt.Errorf("invalid hostname label in %q is blocked", host)
		}
	}
	asciiHost, err := idna.Lookup.ToASCII(lower)
	if err != nil {
		return fmt.Errorf("invalid IDNA hostname %q is blocked: %w", host, err)
	}
	lower = strings.ToLower(asciiHost)

	// Reject loopback and local hostnames.
	if lower == "localhost" ||
		strings.HasSuffix(lower, ".localhost") ||
		lower == "localhost.localdomain" ||
		strings.HasSuffix(lower, ".localhost.localdomain") ||
		lower == "ip6-localhost" ||
		lower == "ip6-loopback" {
		return fmt.Errorf("localhost hostname %q is blocked", host)
	}

	// Reject well-known cloud instance metadata hostnames.
	if isBlockedMetadataHostname(lower) {
		return fmt.Errorf("cloud metadata hostname %q is blocked", host)
	}

	// Reject obfuscated numeric IPv4 forms (e.g. 127.1, 0x7f000001, 2130706433, 0177.0.0.1, 127.0.0.1.).
	if looksLikeObfuscatedNumericIPv4(lower) {
		return fmt.Errorf("non-canonical numeric IP literal %q is blocked", host)
	}

	// Reject single-label hostnames and local/internal namespaces.
	if !strings.Contains(lower, ".") {
		return fmt.Errorf("single-label hostname %q is blocked", host)
	}
	if lower == "local" || strings.HasSuffix(lower, ".local") ||
		lower == "internal" || strings.HasSuffix(lower, ".internal") {
		return fmt.Errorf("local/internal hostname %q is blocked", host)
	}
	return nil
}

func isValidASCIIDNSLabel(label string) bool {
	if label == "" || len(label) > 63 {
		return false
	}
	if label[0] == '-' || label[len(label)-1] == '-' {
		return false
	}
	for i := 0; i < len(label); i++ {
		c := label[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
			return false
		}
	}
	return true
}

func isBlockedMetadataHostname(lower string) bool {
	return lower == "metadata.google.internal" ||
		strings.HasSuffix(lower, ".metadata.google.internal") ||
		lower == "metadata.goog" ||
		strings.HasSuffix(lower, ".metadata.goog") ||
		lower == "instance-data.ec2.internal" ||
		strings.HasSuffix(lower, ".instance-data.ec2.internal") ||
		lower == "metadata.azure.com" ||
		strings.HasSuffix(lower, ".metadata.azure.com") ||
		lower == "metadata.aliyuncs.com" ||
		lower == "metadata.tencentyun.com"
}

// ValidateRemoteHTTPSAddr checks a resolved address before an HTTPS connection.
func ValidateRemoteHTTPSAddr(addr netip.Addr) error {
	if !addr.IsValid() {
		return fmt.Errorf("invalid IP address")
	}
	if addr.IsUnspecified() {
		return fmt.Errorf("unspecified IP literal is blocked")
	}
	if addr.IsLoopback() {
		return fmt.Errorf("loopback IP literal is blocked")
	}
	if addr.IsPrivate() {
		return fmt.Errorf("private/RFC1918/ULA IP literal is blocked")
	}
	if addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() {
		return fmt.Errorf("link-local IP literal is blocked")
	}
	if addr.IsMulticast() {
		return fmt.Errorf("multicast IP literal is blocked")
	}
	if addr.Is4() {
		if prefixIPv4ThisNetwork.Contains(addr) {
			return fmt.Errorf("0.0.0.0/8 IP literal is blocked")
		}
		if prefixIPv4LinkLocal.Contains(addr) {
			return fmt.Errorf("link-local IPv4 literal is blocked")
		}
		if prefixIPv4CGNAT.Contains(addr) {
			return fmt.Errorf("shared CGNAT IPv4 literal is blocked")
		}
		if addr == prefixIPv4Broadcast {
			return fmt.Errorf("broadcast IPv4 literal is blocked")
		}
		return nil
	}
	if prefixIPv6LinkLocal.Contains(addr) {
		return fmt.Errorf("link-local IPv6 literal is blocked")
	}
	if prefixIPv6ULA.Contains(addr) {
		return fmt.Errorf("IPv6 ULA literal is blocked")
	}
	if prefixIPv6NAT64WellKn.Contains(addr) ||
		prefixIPv6NAT64Local.Contains(addr) ||
		prefixIPv66to4.Contains(addr) ||
		prefixIPv6Teredo.Contains(addr) ||
		prefixIPv6SIIT.Contains(addr) ||
		prefixIPv6IPv4Compat.Contains(addr) ||
		prefixIPv6DiscardOnly.Contains(addr) {
		return fmt.Errorf("IPv6 transition/special prefix literal is blocked")
	}
	return nil
}

func looksLikeObfuscatedNumericIPv4(lower string) bool {
	labels := strings.Split(lower, ".")
	if len(labels) == 0 || len(labels) > 4 {
		return false
	}
	for _, label := range labels {
		if label == "" {
			return false
		}
		if _, err := strconv.ParseUint(label, 0, 64); err != nil {
			return false
		}
	}
	return true
}

func deriveMIMEFromURLAndKind(urlPath string, kind MediaKind) string {
	ext := strings.ToLower(path.Ext(urlPath))
	switch kind {
	case MediaKindImage:
		switch ext {
		case ".png":
			return "image/png"
		case ".jpg", ".jpeg":
			return "image/jpeg"
		case ".webp":
			return "image/webp"
		case ".gif":
			return "image/gif"
		default:
			return "image/*"
		}
	case MediaKindVideo:
		switch ext {
		case ".mp4":
			return "video/mp4"
		case ".webm":
			return "video/webm"
		default:
			return "video/*"
		}
	case MediaKindAudio:
		switch ext {
		case ".wav":
			return "audio/wav"
		case ".mp3":
			return "audio/mpeg"
		case ".m4a":
			return "audio/mp4"
		case ".flac":
			return "audio/flac"
		case ".ogg", ".oga":
			return "audio/ogg"
		case ".webm":
			return "audio/webm"
		default:
			return "audio/*"
		}
	case MediaKindDocument:
		return "application/pdf"
	case MediaKindScore:
		switch ext {
		case ".mid", ".midi":
			return "audio/midi"
		default:
			return "text/vnd.abc"
		}
	default:
		return ""
	}
}
