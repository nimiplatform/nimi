package mediacustody

import "testing"

func TestValidateRemoteHTTPSURLValidCases(t *testing.T) {
	tests := []struct {
		name     string
		rawURL   string
		kind     MediaKind
		wantMIME string
	}{
		{
			name:     "public https image with extension",
			rawURL:   "https://cdn.example.com/assets/portrait.png?v=1",
			kind:     MediaKindImage,
			wantMIME: "image/png",
		},
		{
			name:     "public https image without extension",
			rawURL:   "https://media.example.invalid/render/12345",
			kind:     MediaKindImage,
			wantMIME: "image/*",
		},
		{
			name:     "public https video with port",
			rawURL:   "https://video.example.org:8443/clip.mp4",
			kind:     MediaKindVideo,
			wantMIME: "video/mp4",
		},
		{
			name:     "public https audio",
			rawURL:   "https://audio.example.net/sample.wav",
			kind:     MediaKindAudio,
			wantMIME: "audio/wav",
		},
		{
			name:     "public unicast IPv4 literal allowed",
			rawURL:   "https://93.184.216.34/photo.jpg",
			kind:     MediaKindImage,
			wantMIME: "image/jpeg",
		},
		{
			name:     "uppercase HTTPS normalized",
			rawURL:   "HTTPS://cdn.example.com/doc.pdf",
			kind:     MediaKindDocument,
			wantMIME: "application/pdf",
		},
		{
			name:     "valid punycode IDN hostname allowed",
			rawURL:   "https://xn--bcher-kva.example/cover.png",
			kind:     MediaKindImage,
			wantMIME: "image/png",
		},
		{
			name:     "public fqdn with single trailing dot allowed",
			rawURL:   "https://cdn.example.com./photo.webp",
			kind:     MediaKindImage,
			wantMIME: "image/webp",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gotURL, gotMIME, err := ValidateRemoteHTTPSURL(tc.rawURL, tc.kind)
			if err != nil {
				t.Fatalf("ValidateRemoteHTTPSURL(%q, %q) unexpected error: %v", tc.rawURL, tc.kind, err)
			}
			if gotURL == "" {
				t.Fatal("expected normalized URL")
			}
			if gotMIME != tc.wantMIME {
				t.Fatalf("derived MIME = %q, want %q", gotMIME, tc.wantMIME)
			}
		})
	}
}

func TestValidateRemoteHTTPSURLRejectsSSRFAndInvalidSyntax(t *testing.T) {
	badCases := []struct {
		name   string
		rawURL string
		kind   MediaKind
	}{
		{"missing media kind", "https://cdn.example.com/a.png", ""},
		{"invalid media kind", "https://cdn.example.com/a.png", MediaKind("unknown")},
		{"empty url", "", MediaKindImage},
		{"http scheme", "http://cdn.example.com/a.png", MediaKindImage},
		{"file scheme", "file:///etc/passwd", MediaKindDocument},
		{"data uri", "data:image/png;base64,iVBORw0KGgo=", MediaKindImage},
		{"userinfo credentials", "https://user:pass@cdn.example.com/a.png", MediaKindImage}, // pragma: allowlist secret
		{"username only userinfo", "https://admin@cdn.example.com/a.png", MediaKindImage},
		{"localhost", "https://localhost/a.png", MediaKindImage},
		{"subdomain localhost", "https://api.localhost/a.png", MediaKindImage},
		{"localhost trailing dot", "https://localhost./a.png", MediaKindImage},
		{"ipv4 loopback", "https://127.0.0.1/a.png", MediaKindImage},
		{"ipv4 loopback range", "https://127.0.1.5/a.png", MediaKindImage},
		{"ipv6 loopback", "https://[::1]/a.png", MediaKindImage},
		{"ipv4-mapped ipv6 loopback", "https://[::ffff:127.0.0.1]/a.png", MediaKindImage},
		{"rfc1918 10/8", "https://10.0.0.1/a.png", MediaKindImage},
		{"rfc1918 172.16/12", "https://172.16.5.10/a.png", MediaKindImage},
		{"rfc1918 192.168/16", "https://192.168.1.1/a.png", MediaKindImage},
		{"link-local cloud imds", "https://169.254.169.254/latest/meta-data/", MediaKindImage},
		{"ipv6 link-local", "https://[fe80::1]/a.png", MediaKindImage},
		{"ipv6 scoped link-local", "https://[fe80::1%25eth0]/a.png", MediaKindImage},
		{"ipv6 ULA fc00", "https://[fc00::1]/a.png", MediaKindImage},
		{"ipv6 ULA fd00 ec2 imds", "https://[fd00:ec2::254]/a.png", MediaKindImage},
		{"ipv4 unspecified", "https://0.0.0.0/a.png", MediaKindImage},
		{"ipv6 unspecified", "https://[::]/a.png", MediaKindImage},
		{"cgnat aliyun imds", "https://100.100.100.200/latest/meta-data", MediaKindImage},
		{"gcp metadata internal", "https://metadata.google.internal/computeMetadata/v1/", MediaKindImage},
		{"gcp metadata goog", "https://metadata.goog/computeMetadata/v1/", MediaKindImage},
		{"gcp metadata subdomain", "https://foo.metadata.google.internal/a.png", MediaKindImage},
		{"aws ec2 metadata host", "https://instance-data.ec2.internal/a.png", MediaKindImage},
		{"obfuscated short ipv4", "https://127.1/a.png", MediaKindImage},
		{"obfuscated decimal ipv4", "https://2130706433/a.png", MediaKindImage},
		{"obfuscated hex ipv4", "https://0x7f000001/a.png", MediaKindImage},
		{"obfuscated octal ipv4", "https://0177.0.0.1/a.png", MediaKindImage},
		{"control char crlf", "https://cdn.example.com/a.png\r\nX-Inject: 1", MediaKindImage},
		{"control char nul", "https://cdn.example.com/a\x00.png", MediaKindImage},
		{"embedded space", "https://cdn.example.com/a b.png", MediaKindImage},
		{"invalid port zero", "https://cdn.example.com:0/a.png", MediaKindImage},
		{"invalid port high", "https://cdn.example.com:70000/a.png", MediaKindImage},
		{"single-label host", "https://intranet/a.png", MediaKindImage},
		{"dot-local host", "https://printer.local/a.png", MediaKindImage},
		{"dot-internal host", "https://service.corp.internal/a.png", MediaKindImage},
		{"ipv6 nat64 well-known", "https://[64:ff9b::169.254.169.254]/a.png", MediaKindImage},
		{"ipv6 nat64 local", "https://[64:ff9b:1::10.0.0.1]/a.png", MediaKindImage},
		{"ipv6 6to4", "https://[2002:7f00:0001::1]/a.png", MediaKindImage},
		{"ipv6 teredo", "https://[2001:0000:4136:e378::1]/a.png", MediaKindImage},
		{"ipv6 siit", "https://[::ffff:0:127.0.0.1]/a.png", MediaKindImage},
		{"ipv6 ipv4-compat", "https://[::127.0.0.1]/a.png", MediaKindImage},
		{"ideographic dot imds", "https://169\u3002254\u3002169.254/latest/meta-data/", MediaKindImage},
		{"fullwidth digits loopback", "https://\uff11\uff12\uff17.0.0.1/a.png", MediaKindImage},
		{"ideographic trailing dot metadata", "https://metadata.google.internal\u3002/", MediaKindImage},
		{"double trailing dot loopback", "https://127.0.0.1../a.png", MediaKindImage},
		{"double trailing dot localhost", "https://localhost../a.png", MediaKindImage},
		{"double trailing dot public host", "https://cdn.example.com../a.png", MediaKindImage},
		{"leading dot host", "https://.example.com/a.png", MediaKindImage},
		{"consecutive dots empty label", "https://cdn..example.com/a.png", MediaKindImage},
		{"raw non-ascii domain", "https://b\u00fccher.example/a.png", MediaKindImage},
	}

	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			if gotURL, _, err := ValidateRemoteHTTPSURL(tc.rawURL, tc.kind); err == nil {
				t.Fatalf("expected error for %s (%q), but accepted as %q", tc.name, tc.rawURL, gotURL)
			}
		})
	}
}
