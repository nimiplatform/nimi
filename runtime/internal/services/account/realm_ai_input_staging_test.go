package account

import (
	"encoding/base64"
	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestRelayUploadGrantIsBoundToTheRequestedInput(t *testing.T) {
	t.Setenv("NIMI_AI_RELAY_ENVIRONMENT", "preview")
	now := time.Now().UTC().Truncate(time.Second)
	exp := now.Add(2 * time.Minute)
	id := "dcc46440-c637-4135-9122-ff3511cd6b6a"
	host := strings.Repeat("a", 32) + ".r2.cloudflarestorage.com"
	path := "/nimi-ai-input-relay-preview/staging/preview/" + id
	item := realmv1.AiInputItemDto{SizeBytes: 123, MimeType: "video/mp4", Sha256: strings.Repeat("00", 32)}
	q := url.Values{"X-Amz-Algorithm": {"AWS4-HMAC-SHA256"}, "X-Amz-Credential": {"fixture/20261210/auto/s3/aws4_request"}, "X-Amz-Date": {now.Format("20060102T150405Z")}, "X-Amz-Expires": {"120"}, "X-Amz-SignedHeaders": {"content-length;content-type;host;x-amz-checksum-sha256"}, "X-Amz-Signature": {strings.Repeat("a", 64)}}
	grant := realmv1.PreparedAiInputDto{LeaseId: id, UploadUrl: "https://" + host + path + "?" + q.Encode(), PutExpiresAt: exp.Format(time.RFC3339), RequiredHeaders: map[string]string{"content-type": "video/mp4", "content-length": "123", "x-amz-checksum-sha256": base64.StdEncoding.EncodeToString(make([]byte, 32))}}
	if !validateRelayPUT(item, grant) {
		t.Fatal("valid grant rejected")
	}
	for _, change := range [][2]string{{host, host + ".example"}, {host, host + ":443"}, {"/staging/", "/ready/"}, {"cloudflarestorage.com/", "cloudflarestorage.com/other/"}, {"https://", "http://"}, {"X-Amz-Signature=", "other="}, {"X-Amz-Expires=120", "X-Amz-Expires=9999"}} {
		other := grant
		other.UploadUrl = strings.Replace(grant.UploadUrl, change[0], change[1], 1)
		if validateRelayPUT(item, other) {
			t.Errorf("accepted invalid grant (%q)", change[0])
		}
	}
	item.SizeBytes++
	if validateRelayPUT(item, grant) {
		t.Fatal("changed length accepted")
	}
}
