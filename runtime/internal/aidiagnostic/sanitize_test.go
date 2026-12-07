package aidiagnostic

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestSanitizeUpstreamMessageProviderJSONEnvelopes(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		body        string
		wantMsg     string
		wantCode    string
	}{
		{
			name:        "openai error object",
			contentType: "application/json; charset=utf-8",
			body:        `{"error":{"message":"The model 'gpt-99' does not exist","type":"invalid_request_error","code":"model_not_found"}}`,
			wantMsg:     "The model 'gpt-99' does not exist",
			wantCode:    "model_not_found",
		},
		{
			name:        "gemini object error",
			contentType: "application/json",
			body:        `{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}`,
			wantMsg:     "Request contains an invalid argument.",
			wantCode:    "400",
		},
		{
			name:        "gemini streaming array error",
			contentType: "application/json",
			body:        `[{"error":{"code":403,"message":"Generative Language API has not been used in project.","status":"PERMISSION_DENIED"}}]`,
			wantMsg:     "Generative Language API has not been used in project.",
			wantCode:    "403",
		},
		{
			name:        "anthropic error envelope",
			contentType: "application/json",
			body:        `{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: Field required"}}`,
			wantMsg:     "max_tokens: Field required",
			wantCode:    "invalid_request_error",
		},
		{
			name:        "fastapi detail string",
			contentType: "application/json",
			body:        `{"detail":"Reference image count exceeds server limit"}`,
			wantMsg:     "Reference image count exceeds server limit",
			wantCode:    "",
		},
		{
			name:        "fastapi detail array",
			contentType: "application/json",
			body:        `{"detail":[{"loc":["body","prompt"],"msg":"field required"}]}`,
			wantMsg:     "field required",
			wantCode:    "",
		},
		{
			name:        "top-level message envelope",
			contentType: "application/json",
			body:        `{"code":"InvalidParameter","message":"aspect_ratio 99:1 is unsupported"}`,
			wantMsg:     "aspect_ratio 99:1 is unsupported",
			wantCode:    "InvalidParameter",
		},
		{
			name:        "ollama string error",
			contentType: "application/json",
			body:        `{"error":"model 'custom:latest' not found"}`,
			wantMsg:     "model 'custom:latest' not found",
			wantCode:    "",
		},
		{
			name:        "json without known error fields does not dump raw json",
			contentType: "application/json",
			body:        `{"request_id":"req_123","echo_secret":"do-not-dump"}`,
			wantMsg:     "",
			wantCode:    "",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := SanitizeUpstreamMessage([]byte(tc.body), tc.contentType, SanitizeOptions{})
			if got != tc.wantMsg {
				t.Fatalf("SanitizeUpstreamMessage = %q, want %q", got, tc.wantMsg)
			}
			gotCode := ExtractUpstreamErrorCode([]byte(tc.body), tc.contentType, SanitizeOptions{})
			if gotCode != tc.wantCode {
				t.Fatalf("ExtractUpstreamErrorCode = %q, want %q", gotCode, tc.wantCode)
			}
		})
	}
}

func TestSanitizeUpstreamMessageRejectsHTMLBinaryAndRawHeaders(t *testing.T) {
	cases := []struct {
		name        string
		contentType string
		body        []byte
	}{
		{
			name:        "html content type",
			contentType: "text/html; charset=utf-8",
			body:        []byte("<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>"),
		},
		{
			name:        "html without content type",
			contentType: "",
			body:        []byte("<html><head><title>Error</title></head><body>Secret backend trace</body></html>"),
		},
		{
			name:        "binary octet stream",
			contentType: "application/octet-stream",
			body:        []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00},
		},
		{
			name:        "binary payload without content type",
			contentType: "",
			body:        []byte("error\x00with\x00nul\xff\xfe"),
		},
		{
			name:        "raw http response headers",
			contentType: "text/plain",
			body:        []byte("HTTP/1.1 401 Unauthorized\r\nAuthorization: Bearer secret123456\r\nContent-Type: text/plain\r\n\r\nfail"),
		},
		{
			name:        "raw authorization header block",
			contentType: "text/plain",
			body:        []byte("Authorization: Bearer secret123456\nX-Api-Key: hidden"),
		},
		{
			name:        "malformed json with application/json content type",
			contentType: "application/json",
			body:        []byte(`{"error": "unterminated`),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := SanitizeUpstreamMessage(tc.body, tc.contentType, SanitizeOptions{}); got != "" {
				t.Fatalf("expected empty sanitized message for %s, got %q", tc.name, got)
			}
		})
	}
}

func TestSanitizeUpstreamMessageStripsSecretsPathsURLQueriesAndControlChars(t *testing.T) {
	openAIKey := "sk-" + "proj-VerySecretKey1234567890"
	geminiKey := "AIza" + "SyDummySecretKey1234567890abcd"
	githubTok := "ghp_" + "AbCdEfGhIjKlMnOpQrStUvWx"
	jwtTok := "eyJ" + "hbGciOiJIUzI1NiJ9.eyJ" + "zdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890def"

	tests := []struct {
		name      string
		rawMsg    string
		forbidden []string
		mustKeep  []string
	}{
		{
			name:      "bearer and sk token",
			rawMsg:    "Auth failed with Bearer " + openAIKey + " and key " + openAIKey,
			forbidden: []string{openAIKey, "VerySecretKey"},
			mustKeep:  []string{"Auth failed", "[REDACTED]"},
		},
		{
			name:      "gemini AIza and github ghp_ tokens",
			rawMsg:    "Invalid token " + geminiKey + " or " + githubTok + " or jwt " + jwtTok,
			forbidden: []string{geminiKey, githubTok, jwtTok, "AIza", "ghp_"},
			mustKeep:  []string{"Invalid token", "[REDACTED]"},
		},
		{
			name:      "api key kv pairs",
			rawMsg:    "Upstream rejected api_key=my_secret_123 x-api-key: another_secret password=\"pw123\"",
			forbidden: []string{"my_secret_123", "another_secret", "pw123"},
			mustKeep:  []string{"Upstream rejected", "[REDACTED]"},
		},
		{
			name:      "url userinfo and query secrets",
			rawMsg:    "Fetch failed for https://alice:topsecret@api.example.com/v1/models?key=" + geminiKey + "&X-Amz-Signature=deadbeef", // pragma: allowlist secret -- synthetic redaction test fixture
			forbidden: []string{"alice", "topsecret", geminiKey, "deadbeef", "X-Amz-Signature"},
			mustKeep:  []string{"https://api.example.com/v1/models?[REDACTED]"},
		},
		{
			name:      "windows and unix local file paths",
			rawMsg:    `Cannot load C:\Users\admin\secret\key.pem or /Users/alice/.ssh/id_rsa or /home/bob/data.bin`,
			forbidden: []string{`C:\Users`, "admin", "/Users/alice", "id_rsa", "/home/bob", "data.bin"},
			mustKeep:  []string{"Cannot load", "[REDACTED_PATH]"},
		},
		{
			name:      "control characters and ansi escapes",
			rawMsg:    "\x1b[31mInvalid\x00\x07\x1f\tinput\r\nfield\x7f\x1b[0m",
			forbidden: []string{"\x1b", "\x00", "\x07", "\x1f", "\r", "\n", "\t", "\x7f", "[31m"},
			mustKeep:  []string{"Invalid input field"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			body := `{"error":{"message":` + jsonQuote(t, tc.rawMsg) + `}}`
			got := SanitizeUpstreamMessage([]byte(body), "application/json", SanitizeOptions{})
			for _, bad := range tc.forbidden {
				if strings.Contains(got, bad) {
					t.Fatalf("sanitized message %q leaked forbidden token %q", got, bad)
				}
			}
			for _, keep := range tc.mustKeep {
				if !strings.Contains(got, keep) {
					t.Fatalf("sanitized message %q missing expected fragment %q", got, keep)
				}
			}
			// Idempotency check.
			again := SanitizeUpstreamText(got, MaxUpstreamMessageBytes)
			if again != got {
				t.Fatalf("SanitizeUpstreamText is not idempotent: first=%q second=%q", got, again)
			}
		})
	}
}

func TestSanitizeUpstreamMessageUTF8MultibyteTruncation(t *testing.T) {
	// 3-byte CJK runes: 100 * 3 = 300 bytes > 256.
	cjk := strings.Repeat("中", 100)
	gotCJK := SanitizeUpstreamMessage([]byte(`{"error":{"message":"`+cjk+`"}}`), "application/json", SanitizeOptions{})
	if len(gotCJK) > MaxUpstreamMessageBytes {
		t.Fatalf("CJK output exceeds 256 bytes: len=%d", len(gotCJK))
	}
	if !utf8.ValidString(gotCJK) {
		t.Fatalf("CJK output is not valid UTF-8: %q", gotCJK)
	}
	if !strings.HasSuffix(gotCJK, "...") {
		t.Fatalf("expected truncated ellipsis on CJK output, got %q", gotCJK)
	}

	// 4-byte emoji runes: 80 * 4 = 320 bytes > 256.
	emoji := strings.Repeat("🚀", 80)
	gotEmoji := SanitizeUpstreamMessage([]byte(`{"error":{"message":"`+emoji+`"}}`), "application/json", SanitizeOptions{})
	if len(gotEmoji) > MaxUpstreamMessageBytes {
		t.Fatalf("emoji output exceeds 256 bytes: len=%d", len(gotEmoji))
	}
	if !utf8.ValidString(gotEmoji) {
		t.Fatalf("emoji output is not valid UTF-8: %q", gotEmoji)
	}
	if !strings.HasSuffix(gotEmoji, "...") {
		t.Fatalf("expected truncated ellipsis on emoji output, got %q", gotEmoji)
	}

	// Exact 256 ASCII bytes should NOT be truncated.
	exact := strings.Repeat("a", MaxUpstreamMessageBytes)
	gotExact := SanitizeUpstreamMessage([]byte(`{"message":"`+exact+`"}`), "application/json", SanitizeOptions{})
	if gotExact != exact {
		t.Fatalf("exact 256-byte message modified: len=%d", len(gotExact))
	}
}

func TestSanitizeUpstreamMessageDiscardBodyForTypeSafe(t *testing.T) {
	body := []byte(`{"error":{"code":"policy_deny","message":"Sensitive typesafe.systemone explanation"}}`)

	// Strict DiscardBody without fallback returns "".
	if got := SanitizeUpstreamMessage(body, "application/json", SanitizeOptions{DiscardBody: true}); got != "" {
		t.Fatalf("DiscardBody=true leaked body: %q", got)
	}
	if gotCode := ExtractUpstreamErrorCode(body, "application/json", SanitizeOptions{DiscardBody: true}); gotCode != "" {
		t.Fatalf("DiscardBody=true leaked error code: %q", gotCode)
	}

	// DiscardBody with safe status fallback returns only the fallback, never body text.
	gotFallback := SanitizeUpstreamMessage(body, "application/json", SanitizeOptions{
		DiscardBody:           true,
		FallbackStatusMessage: SafeStatusSummary(422),
	})
	if gotFallback != "upstream rejected request (HTTP 422)" {
		t.Fatalf("unexpected fallback message: %q", gotFallback)
	}
	if strings.Contains(gotFallback, "Sensitive") || strings.Contains(gotFallback, "typesafe") {
		t.Fatalf("DiscardBody fallback leaked upstream body: %q", gotFallback)
	}
}

func TestSanitizeUpstreamMessageLongMultiByteUTF8Truncation(t *testing.T) {
	// Construct a >4KiB plain-text upstream error where byte 4096 lands inside
	// a 3-byte CJK character (2 + 1364*3 = 4094, so bytes 4094..4096 are one rune);
	// sanitization must truncate on a valid UTF-8 boundary before looksBinary
	// instead of falsely rejecting the body as binary.
	prefix := "aa"
	body := []byte(prefix + strings.Repeat("错", 2000))
	if len(body) <= 4096 || utf8.Valid(body[:4096]) {
		t.Fatalf("fixture must split a multi-byte rune at byte 4096 (len=%d)", len(body))
	}
	got := SanitizeUpstreamMessage(body, "text/plain; charset=utf-8", SanitizeOptions{})
	if got == "" {
		t.Fatal("SanitizeUpstreamMessage falsely rejected >4KiB multi-byte UTF-8 text as binary")
	}
	if !utf8.ValidString(got) {
		t.Fatalf("SanitizeUpstreamMessage returned invalid UTF-8: %q", got)
	}
	if !strings.HasPrefix(got, "aa错") {
		t.Fatalf("unexpected sanitized UTF-8 prefix: %q", got)
	}
}

func jsonQuote(t *testing.T, s string) string {
	t.Helper()
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 || r == 0x7f {
				b.WriteString(`\u00`)
				const hex = "0123456789abcdef"
				b.WriteByte(hex[(r>>4)&0xf])
				b.WriteByte(hex[r&0xf])
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}
