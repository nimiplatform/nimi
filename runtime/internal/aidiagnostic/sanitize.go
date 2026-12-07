package aidiagnostic

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// MaxUpstreamMessageBytes is the hard UTF-8 byte ceiling for
// ExecutionDiagnostic.UpstreamMessage (v2.1 D-03).
const MaxUpstreamMessageBytes = 256

const (
	maxInspectBodyBytes   = 256 << 10
	maxPlainTextScanBytes = 4 << 10
	redactedToken         = "[REDACTED]"
	redactedPathToken     = "[REDACTED_PATH]"
)

// SanitizeOptions configures upstream error body sanitization.
type SanitizeOptions struct {
	// DiscardBody enforces the privacy boundary for typesafe.systemone: when
	// true, rawBody is never parsed, inspected, or surfaced.
	DiscardBody bool
	// FallbackStatusMessage is an optional safe status summary returned when
	// DiscardBody is true. When empty and DiscardBody is true, an empty string
	// is returned.
	FallbackStatusMessage string
	// MaxBytes optionally lowers the byte limit below MaxUpstreamMessageBytes.
	// Values <= 0 or > MaxUpstreamMessageBytes are clamped to 256 bytes.
	MaxBytes int
}

var (
	reANSIEscape = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)
	reURLToken   = regexp.MustCompile(`(?i)\b(?:https?|wss?)://[^\s"'<>]+`)

	reFileURI     = regexp.MustCompile(`(?i)\bfile://[^\s"'<>|;,)}\]]+`)
	reWindowsPath = regexp.MustCompile(`(?i)(^|[\s"'(\[=,:])([A-Z]:[\\/][^\s"'<>|;,)}\]]+)`)
	reUNCPath     = regexp.MustCompile(`(^|[\s"'(\[=,:])(\\\\[A-Za-z0-9._\-]+\\[^\s"'<>|;,)}\]]+)`)
	reUnixPath    = regexp.MustCompile(`(^|[\s"'(\[=,:])((?:/Users|/home|/var|/tmp|/etc|/opt|/private|/Volumes|/mnt|/root|/proc|/sys|~)/[^\s"'<>|;,)}\]]+)`)

	reAuthScheme = regexp.MustCompile(`(?i)\b(Bearer|Basic)\s+(\S+)`)
	reKVSecret   = regexp.MustCompile(`(?i)\b(authorization|x-api-key|x-goog-api-key|x-auth-token|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|signing[_-]?key|password|passwd|pwd|signature|sig|x-amz-signature|x-amz-credential|x-amz-security-token|x-oss-signature|ossaccesskeyid|session[_-]?token)\s*([:=])\s*(?:"[^"]*"|'[^']*'|(?:Bearer|Basic)\s+\S+|\S+)`)

	reTokenPrefixes = regexp.MustCompile(`\b(?:sk-(?:proj-|ant-|live-|test-|svcacct-|or-v1-|admin-)?[A-Za-z0-9_\-]{8,}|AIza[0-9A-Za-z\-_]{16,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,}|(?:AKIA|ASIA|AIDA|AROA)[0-9A-Z]{16}\b|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}|hf_[A-Za-z0-9]{16,}|gsk_[A-Za-z0-9]{16,}|xai-[A-Za-z0-9_\-]{16,}|xox[baprs]-[A-Za-z0-9\-]{10,})`)

	reRawHTTPHeaderLine = regexp.MustCompile(`(?im)^(?:authorization|set-cookie|cookie|x-api-key|x-goog-api-key|proxy-authorization|host|content-type|content-length|transfer-encoding|www-authenticate)\s*:`)
)

// SanitizeUpstreamMessage extracts a structured error message from an upstream
// response body, strips secrets, tokens, URL query secrets, local file paths,
// and control characters, and truncates safely on a UTF-8 rune boundary to
// <= 256 bytes.
//
// Raw headers, HTML/XML pages, and binary payloads are never dumped. When
// opts.DiscardBody is true (typesafe.systemone), rawBody is completely ignored.
func SanitizeUpstreamMessage(rawBody []byte, contentType string, opts SanitizeOptions) string {
	maxBytes := clampMaxBytes(opts.MaxBytes)
	if opts.DiscardBody {
		if strings.TrimSpace(opts.FallbackStatusMessage) == "" {
			return ""
		}
		return SanitizeUpstreamText(opts.FallbackStatusMessage, maxBytes)
	}
	if len(rawBody) == 0 {
		return ""
	}

	mediaType := parseMediaType(contentType)
	if isRejectedBinaryOrMarkupMediaType(mediaType) {
		return ""
	}

	trimmed := bytes.TrimSpace(rawBody)
	if len(trimmed) == 0 {
		return ""
	}

	isJSONType := isJSONMediaType(mediaType)
	looksJSON := trimmed[0] == '{' || trimmed[0] == '['
	if isJSONType || looksJSON {
		if len(trimmed) <= maxInspectBodyBytes {
			if extracted, parsed := extractJSONErrorMessage(trimmed); parsed {
				if extracted == "" {
					return ""
				}
				return SanitizeUpstreamText(extracted, maxBytes)
			}
		}
		if isJSONType || trimmed[0] == '{' {
			// Explicitly JSON or malformed JSON object: never dump raw JSON body.
			return ""
		}
	}

	// Non-JSON path: reject binary, HTML/XML, or raw HTTP header dumps.
	sample := trimmed
	if len(sample) > maxPlainTextScanBytes {
		cut := maxPlainTextScanBytes
		// Avoid splitting a multi-byte UTF-8 rune at the scan boundary, which
		// would cause utf8.Valid in looksBinary to false-positive on valid text.
		for cut > 0 && cut > maxPlainTextScanBytes-utf8.UTFMax && !utf8.RuneStart(sample[cut]) {
			cut--
		}
		if cut > 0 && !utf8.FullRune(sample[cut:maxPlainTextScanBytes]) {
			// cut already points to the start of the split trailing rune; slice before it.
		} else {
			cut = maxPlainTextScanBytes
		}
		sample = sample[:cut]
	}
	if looksBinary(sample) || looksHTMLOrXML(sample) || looksLikeRawHTTPDump(sample) {
		return ""
	}
	if mediaType != "" && mediaType != "text/plain" {
		return ""
	}
	return SanitizeUpstreamText(string(sample), maxBytes)
}

// ExtractUpstreamErrorCode extracts a short structured error code/type/status
// token (<= 64 bytes) from a JSON upstream error body. Returns "" when
// opts.DiscardBody is true or no structured code is present.
func ExtractUpstreamErrorCode(rawBody []byte, contentType string, opts SanitizeOptions) string {
	if opts.DiscardBody || len(rawBody) == 0 {
		return ""
	}
	mediaType := parseMediaType(contentType)
	if isRejectedBinaryOrMarkupMediaType(mediaType) {
		return ""
	}
	trimmed := bytes.TrimSpace(rawBody)
	if len(trimmed) == 0 || len(trimmed) > maxInspectBodyBytes {
		return ""
	}
	if !isJSONMediaType(mediaType) && trimmed[0] != '{' && trimmed[0] != '[' {
		return ""
	}
	code := extractJSONErrorCode(trimmed)
	if code == "" {
		return ""
	}
	return SanitizeUpstreamText(code, maxUpstreamCodeBytes)
}

// SafeStatusSummary returns a transport-safe status summary suitable for
// typesafe.systemone (DiscardBody: true) or empty-body HTTP failures.
func SafeStatusSummary(statusCode int) string {
	switch statusCode {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return fmt.Sprintf("upstream rejected request (HTTP %d)", statusCode)
	case http.StatusUnauthorized, http.StatusForbidden:
		return fmt.Sprintf("upstream authentication failed (HTTP %d)", statusCode)
	case http.StatusPaymentRequired:
		return "upstream payment or credit balance required (HTTP 402)"
	case http.StatusNotFound:
		return "upstream resource or model not found (HTTP 404)"
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return fmt.Sprintf("upstream request timed out (HTTP %d)", statusCode)
	case http.StatusTooManyRequests:
		return "upstream rate limit reached (HTTP 429)"
	case http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable:
		return fmt.Sprintf("upstream service unavailable (HTTP %d)", statusCode)
	default:
		if statusCode >= 400 && statusCode <= 599 {
			return fmt.Sprintf("upstream request failed (HTTP %d)", statusCode)
		}
		return "upstream request failed"
	}
}

// SanitizeUpstreamText strips secrets, tokens, URL query secrets, local file
// paths, and control characters from an already-extracted message string and
// truncates it safely at a UTF-8 rune boundary <= maxBytes.
func SanitizeUpstreamText(raw string, maxBytes int) string {
	limit := clampMaxBytes(maxBytes)
	text := stripControlAndCollapse(raw)
	if text == "" {
		return ""
	}

	// 1. Redact URLs (strip userinfo and query secrets before path/KV regexes).
	text = reURLToken.ReplaceAllStringFunc(text, sanitizeURLToken)

	// 2. Redact local file URIs and filesystem paths.
	text = reFileURI.ReplaceAllString(text, redactedPathToken)
	text = reUNCPath.ReplaceAllString(text, "${1}"+redactedPathToken)
	text = reWindowsPath.ReplaceAllString(text, "${1}"+redactedPathToken)
	text = reUnixPath.ReplaceAllString(text, "${1}"+redactedPathToken)

	// 3. Redact key=value / header-style secrets (handles Authorization: Bearer ... as one token).
	text = reKVSecret.ReplaceAllStringFunc(text, sanitizeKVSecretMatch)

	// 4. Redact standalone Authorization schemes (Bearer / Basic).
	text = reAuthScheme.ReplaceAllStringFunc(text, sanitizeAuthSchemeMatch)

	// 5. Redact standalone provider key/token prefixes (sk-, AIza, ghp_, JWT, AWS, etc.).
	text = reTokenPrefixes.ReplaceAllString(text, redactedToken)

	text = stripControlAndCollapse(text)
	return truncateUTF8(text, limit)
}

func clampMaxBytes(maxBytes int) int {
	if maxBytes <= 0 || maxBytes > MaxUpstreamMessageBytes {
		return MaxUpstreamMessageBytes
	}
	return maxBytes
}

func parseMediaType(contentType string) string {
	trimmed := strings.TrimSpace(contentType)
	if trimmed == "" {
		return ""
	}
	mediaType, _, err := mime.ParseMediaType(trimmed)
	if err != nil {
		if idx := strings.IndexByte(trimmed, ';'); idx >= 0 {
			trimmed = trimmed[:idx]
		}
		return strings.ToLower(strings.TrimSpace(trimmed))
	}
	return strings.ToLower(strings.TrimSpace(mediaType))
}

func isJSONMediaType(mediaType string) bool {
	return mediaType == "application/json" ||
		mediaType == "application/problem+json" ||
		mediaType == "text/json" ||
		strings.HasSuffix(mediaType, "+json")
}

func isRejectedBinaryOrMarkupMediaType(mediaType string) bool {
	if mediaType == "" {
		return false
	}
	switch mediaType {
	case "text/html",
		"application/xhtml+xml",
		"application/xml",
		"text/xml",
		"application/octet-stream",
		"application/pdf",
		"application/zip",
		"application/gzip",
		"application/protobuf",
		"application/grpc":
		return true
	}
	return strings.HasPrefix(mediaType, "image/") ||
		strings.HasPrefix(mediaType, "audio/") ||
		strings.HasPrefix(mediaType, "video/") ||
		strings.HasPrefix(mediaType, "font/")
}

func extractJSONErrorMessage(raw []byte) (string, bool) {
	var parsed any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", false
	}
	return extractMessageFromJSONValue(parsed), true
}

func extractMessageFromJSONValue(v any) string {
	switch node := v.(type) {
	case map[string]any:
		// 1. OpenAI / Anthropic / Gemini / Ollama `error` field.
		if errField, ok := node["error"]; ok {
			if msg := extractNestedErrorMessage(errField); msg != "" {
				// OAuth style {"error":"invalid_grant","error_description":"..."}:
				// prefer error_description when error is a short code token.
				if _, isStr := errField.(string); isStr {
					if desc, ok := node["error_description"].(string); ok && strings.TrimSpace(desc) != "" {
						return strings.TrimSpace(desc)
					}
				}
				return msg
			}
		}
		// 2. Top-level `message` (DashScope / Cohere / AWS / generic).
		if msg, ok := node["message"].(string); ok && strings.TrimSpace(msg) != "" {
			return strings.TrimSpace(msg)
		}
		// 3. `detail` (FastAPI / ElevenLabs / RFC 7807 Problem Details).
		if detailField, ok := node["detail"]; ok {
			if msg := extractNestedErrorMessage(detailField); msg != "" {
				return msg
			}
		}
		// 4. `error_description` (OAuth / OpenID).
		if desc, ok := node["error_description"].(string); ok && strings.TrimSpace(desc) != "" {
			return strings.TrimSpace(desc)
		}
		// 5. `msg` (Chinese cloud APIs / generic).
		if msg, ok := node["msg"].(string); ok && strings.TrimSpace(msg) != "" {
			return strings.TrimSpace(msg)
		}
		// 6. `errors` array (Stability / GraphQL / multi-error envelopes).
		if errsField, ok := node["errors"]; ok {
			if msg := extractNestedErrorMessage(errsField); msg != "" {
				return msg
			}
		}
		// 7. `base_resp.status_msg` (MiniMax envelope).
		if baseResp, ok := node["base_resp"].(map[string]any); ok {
			if msg, ok := baseResp["status_msg"].(string); ok && strings.TrimSpace(msg) != "" {
				return strings.TrimSpace(msg)
			}
		}
		return ""
	case []any:
		// Gemini streaming error envelope: [{"error": {"code": 400, "message": "..."}}]
		for _, item := range node {
			if msg := extractMessageFromJSONValue(item); msg != "" {
				return msg
			}
		}
		return ""
	default:
		return ""
	}
}

func extractNestedErrorMessage(v any) string {
	switch node := v.(type) {
	case string:
		return strings.TrimSpace(node)
	case map[string]any:
		for _, key := range []string{"message", "msg", "detail", "error_description", "title"} {
			if s, ok := node[key].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
		if inner, ok := node["error"]; ok {
			return extractNestedErrorMessage(inner)
		}
		return ""
	case []any:
		for _, item := range node {
			if msg := extractNestedErrorMessage(item); msg != "" {
				return msg
			}
		}
		return ""
	default:
		return ""
	}
}

func extractJSONErrorCode(raw []byte) string {
	var parsed any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return ""
	}
	return extractCodeFromJSONValue(parsed)
}

func extractCodeFromJSONValue(v any) string {
	switch node := v.(type) {
	case map[string]any:
		if errObj, ok := node["error"].(map[string]any); ok {
			for _, key := range []string{"code", "status", "type"} {
				if token := scalarCodeToken(errObj[key]); token != "" {
					return token
				}
			}
		}
		for _, key := range []string{"code", "error_code", "type", "status"} {
			if token := scalarCodeToken(node[key]); token != "" {
				return token
			}
		}
		if detailObj, ok := node["detail"].(map[string]any); ok {
			for _, key := range []string{"status", "code", "type"} {
				if token := scalarCodeToken(detailObj[key]); token != "" {
					return token
				}
			}
		}
		return ""
	case []any:
		for _, item := range node {
			if token := extractCodeFromJSONValue(item); token != "" {
				return token
			}
		}
		return ""
	default:
		return ""
	}
}

func scalarCodeToken(v any) string {
	switch item := v.(type) {
	case string:
		s := strings.TrimSpace(item)
		if s == "" || s == "error" {
			return ""
		}
		return s
	case float64:
		if item == float64(int64(item)) {
			return fmt.Sprintf("%d", int64(item))
		}
		return ""
	default:
		return ""
	}
}

func looksBinary(data []byte) bool {
	if bytes.IndexByte(data, 0) >= 0 {
		return true
	}
	if !utf8.Valid(data) {
		return true
	}
	var nonPrintable int
	var total int
	for len(data) > 0 {
		r, size := utf8.DecodeRune(data)
		data = data[size:]
		total++
		if r == '\n' || r == '\r' || r == '\t' {
			continue
		}
		if unicode.IsControl(r) || r == utf8.RuneError {
			nonPrintable++
		}
	}
	return total > 0 && nonPrintable*10 > total
}

func looksHTMLOrXML(data []byte) bool {
	lower := strings.ToLower(strings.TrimSpace(string(data)))
	for _, prefix := range []string{"<!doctype", "<html", "<head", "<body", "<title", "<?xml", "<svg", "<error"} {
		if strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	for _, marker := range []string{"<html", "<body", "<head>", "<script", "<style", "</html>", "</body>"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

func looksLikeRawHTTPDump(data []byte) bool {
	text := strings.TrimSpace(string(data))
	if strings.HasPrefix(text, "HTTP/1.") || strings.HasPrefix(text, "HTTP/2") {
		return true
	}
	return reRawHTTPHeaderLine.Match(data)
}

func sanitizeURLToken(token string) string {
	core, suffix := splitTrailingPunctuation(token)
	parsed, err := url.Parse(core)
	if err != nil || parsed.Host == "" {
		// Fall back to stripping any query string defensively.
		if idx := strings.IndexByte(core, '?'); idx >= 0 {
			core = core[:idx] + "?" + redactedToken
		}
		return core + suffix
	}
	if parsed.User != nil {
		parsed.User = nil
	}
	hasQuery := parsed.RawQuery != "" || strings.Contains(core, "?")
	parsed.RawQuery = ""
	parsed.Fragment = ""
	rebuilt := parsed.String()
	if hasQuery {
		rebuilt += "?" + redactedToken
	}
	return rebuilt + suffix
}

func sanitizeAuthSchemeMatch(match string) string {
	sub := reAuthScheme.FindStringSubmatch(match)
	if len(sub) < 3 {
		return redactedToken
	}
	scheme := sub[1]
	val, suffix := splitTrailingPunctuation(sub[2])
	if val == redactedToken {
		return scheme + " " + redactedToken + suffix
	}
	return scheme + " " + redactedToken + suffix
}

func sanitizeKVSecretMatch(match string) string {
	sub := reKVSecret.FindStringSubmatch(match)
	if len(sub) < 3 {
		return redactedToken
	}
	key, sep := sub[1], sub[2]
	sepIdx := strings.Index(match, sep)
	rawVal := ""
	if sepIdx >= 0 && sepIdx+len(sep) < len(match) {
		rawVal = strings.TrimSpace(match[sepIdx+len(sep):])
	}
	if len(rawVal) >= 2 && ((rawVal[0] == '"' && rawVal[len(rawVal)-1] == '"') || (rawVal[0] == '\'' && rawVal[len(rawVal)-1] == '\'')) {
		quote := rawVal[:1]
		return key + sep + quote + redactedToken + quote
	}
	_, suffix := splitTrailingPunctuation(rawVal)
	return key + sep + redactedToken + suffix
}

func splitTrailingPunctuation(s string) (string, string) {
	end := len(s)
	for end > 0 {
		switch s[end-1] {
		case '.', ',', ';', ':', ')', '}', '"', '\'':
			end--
		case ']':
			// Preserve closing bracket when token is already [REDACTED] or [REDACTED_PATH].
			if strings.HasSuffix(s[:end], redactedToken) || strings.HasSuffix(s[:end], redactedPathToken) {
				return s[:end], s[end:]
			}
			end--
		default:
			return s[:end], s[end:]
		}
	}
	return s[:end], s[end:]
}

func stripControlAndCollapse(input string) string {
	if input == "" {
		return ""
	}
	cleaned := strings.ToValidUTF8(input, "")
	cleaned = reANSIEscape.ReplaceAllString(cleaned, "")
	var b strings.Builder
	b.Grow(len(cleaned))
	prevSpace := true
	for _, r := range cleaned {
		switch {
		case r == '\r' || r == '\n' || r == '\t' || unicode.IsSpace(r):
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
		case r < 0x20 || r == 0x7f || unicode.IsControl(r):
			continue
		default:
			b.WriteRune(r)
			prevSpace = false
		}
	}
	return strings.TrimRight(b.String(), " ")
}

func truncateUTF8(s string, maxBytes int) string {
	if maxBytes <= 0 || s == "" {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	const ellipsis = "..."
	if maxBytes <= len(ellipsis) {
		var n int
		for n < len(s) {
			_, size := utf8.DecodeRuneInString(s[n:])
			if size <= 0 || n+size > maxBytes {
				break
			}
			n += size
		}
		return s[:n]
	}
	limit := maxBytes - len(ellipsis)
	var n int
	for n < len(s) {
		_, size := utf8.DecodeRuneInString(s[n:])
		if size <= 0 || n+size > limit {
			break
		}
		n += size
	}
	return strings.TrimRight(s[:n], " ") + ellipsis
}
