package account

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPartnerMediaReturnsOnlyExactSelection(t *testing.T) {
	for _, tc := range []struct {
		name, id, original string
		ok                 bool
	}{
		{"exact", "avatar", "", true}, {"foreign resource", "new-avatar", "", false}, {"original", "avatar", "https://assets.example/raw.wav", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ref := realmCharacterPublicAvatarTestSourceRef()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					SourceRef   struct{ ID string }
					ResourceIDs []string
				}
				if r.URL.Path != "/api/realm/core/partner-media" || r.Method != "POST" || json.NewDecoder(r.Body).Decode(&req) != nil || req.SourceRef.ID != ref.ID || len(req.ResourceIDs) != 1 || req.ResourceIDs[0] != "avatar" || r.Header.Get("Authorization") == "" {
					t.Errorf("unexpected request %s", r.URL.Path)
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode([]any{map[string]any{"resourceId": tc.id, "delivery": map[string]any{"resourceId": tc.id, "publicationGeneration": 1, "policyVersion": "v2", "contentVersion": strings.Repeat("b", 64), "originalUrl": tc.original}}})
			}))
			defer server.Close()
			s := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, s)
			items, err := s.PartnerRenditions(t.Context(), "acct-1", ref, []string{"avatar"})
			if (err == nil) != tc.ok || tc.ok && items["avatar"].Delivery == nil {
				t.Fatalf("wrong result: %v", err)
			}
		})
	}
}

type partnerTransport func(*http.Request) (*http.Response, error)

func (f partnerTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestPartnerMediaDownloadRejectsInaccessibleAndInvalidData(t *testing.T) {
	// Two silent MPEG-2.5 frames encoded from the 8 kHz Realm integration fixture format.
	preview, err := base64.StdEncoding.DecodeString("/+MYxAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVV/+MYxDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVV")
	if err != nil {
		t.Fatal(err)
	}
	var pngBytes bytes.Buffer
	if err := png.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		code       int
		kind, mime string
		data       []byte
		ok         bool
	}{
		{200, "avatar", "image/png", pngBytes.Bytes(), true},
		{404, "avatar", "image/png", pngBytes.Bytes(), false},
		{200, "portrait", "image/png", pngBytes.Bytes()[:15], false},
		{200, "voiceSample", "audio/mpeg", preview, true},
		{200, "voiceSample", "audio/mpeg", preview[:len(preview)-1], false},
		{200, "voiceSample", "audio/wav", []byte("RIFF"), false},
		{200, "voiceSample", "audio/mpeg", []byte("ID3"), false},
	} {
		client := &http.Client{Transport: partnerTransport(func(r *http.Request) (*http.Response, error) {
			if r.Header.Get("Authorization") != "" {
				t.Fatal("account authorization sent to media host")
			}
			return &http.Response{StatusCode: tc.code, Header: http.Header{"Content-Type": []string{tc.mime}}, Body: io.NopCloser(bytes.NewReader(tc.data))}, nil
		})}
		file, err := downloadPartnerFile(context.Background(), client, PartnerAsset{ID: "one", Kind: tc.kind}, "https://cdn.example.org/asset")
		if (err == nil) != tc.ok || tc.ok && !bytes.Equal(file.Body, tc.data) {
			t.Errorf("download %s %d: %v", tc.kind, tc.code, err)
		}
	}
}
