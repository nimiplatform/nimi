package account

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPublicPersonaPreviewNeverGrantsOriginalVoice(t *testing.T) {
	ref := publicPersonaFixtureRef()
	hash := strings.Repeat("b", 64)
	preview := "https://media.example.test/preview.mp3"
	original := "https://media.example.test/private.wav"
	for _, tc := range []struct {
		preview  string
		original any
		allowed  bool
	}{
		{preview, original, true},
		{preview, nil, true},
		{original, original, false},
		{"https://media.example.test/original.bin", nil, false},
	} {
		server := realmCharacterPublicAvatarServer(t, ref, map[string]any{"voiceSampleUrl": original, "assets": map[string]any{"voiceSample": map[string]any{
			"id": "sample", "mimeType": "audio/wav", "durationSec": 10.72, "delivery": map[string]any{
				"resourceId": "sample", "publicationGeneration": 1, "contentVersion": hash, "policyVersion": "v2", "previewUrl": tc.preview, "originalUrl": tc.original, "images": []any{},
			}}}})
		svc := newRealmUnaryHarnessService(t, server.URL)
		completeLogin(t, svc)
		result, err := svc.ResolveRealmCharacterPublicIntroduction(context.Background(), "acct-1", ref)
		server.Close()
		if err != nil || (result.VoicePreviewURL != nil) != tc.allowed || tc.allowed && *result.VoicePreviewURL != preview || result.VoiceSampleURL != nil || result.VoiceSampleContentHash != nil || result.VoiceSampleMimeType != nil {
			t.Fatalf("preview and reference audio conflated: %v", err)
		}
	}
}

func TestPublicPersonaExactDetailsRecheckActualAccountPrerequisites(t *testing.T) {
	ref := publicPersonaFixtureRef()
	exact, err := realmSourceMaterializationSourceRefJSON(ref)
	if err != nil {
		t.Fatal(err)
	}
	var blocked, stale atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "GET" {
			current := ref
			if stale.Load() {
				current.SourceHash = strings.Repeat("c", 64)
			}
			response := readinessFixture(current)
			if blocked.Load() {
				response["packetBlockers"] = []string{"media_unavailable"}
			}
			_ = json.NewEncoder(w).Encode(response)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": ref.ID, "sourceRef": exact, "displayName": "Sample", "summary": "Public source", "worldName": "World",
			"relation": map[string]string{"state": "connectable"}, "media": map[string]any{
				"unavailableResourceRefs": []string{"removed"}, "assets": map[string]any{
					"voiceSample": map[string]any{"id": "voice", "delivery": map[string]any{"resourceId": "voice", "publicationGeneration": 1, "policyVersion": "v2", "contentVersion": strings.Repeat("d", 64), "previewUrl": "https://assets.example.test/audio-preview.mp3", "originalUrl": "https://assets.example.test/original.bin", "images": []any{}}},
				}}, "traits": []string{}, "topics": []string{}})
	}))
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	get := func() (RealmCharacterDiscoveryItem, error) {
		return svc.GetRealmCharacterSource(context.Background(), "acct-1", ref)
	}
	item, err := get()
	if err != nil || !item.Connectable {
		t.Fatalf("eligible source: %v", err)
	}
	if item.PublicMedia == nil || !item.PublicMedia.HasUnavailableMedia || item.PublicMedia.GetVoicePreviewUrl() != "https://assets.example.test/audio-preview.mp3" {
		t.Fatal("missing display-only public media")
	}
	blocked.Store(true)
	item, err = get()
	if err != nil || item.Connectable {
		t.Fatalf("stale catalog hint overrode current blocks: %v", err)
	}
	stale.Store(true)
	if _, err = get(); err == nil {
		t.Fatal("mixed different source versions")
	}
}

func TestPublicPersonaDiscoveryMediaUsesOnlyBoundedDisplayRenditions(t *testing.T) {
	image := func(id, href string) *realmCharacterPublicAsset {
		raw, _ := json.Marshal(map[string]any{"resourceId": id, "publicationGeneration": 1, "policyVersion": "v2", "contentVersion": strings.Repeat("a", 64), "images": []any{
			map[string]any{"purpose": "detail", "families": []any{map[string]any{"mimeType": "image/webp", "sources": []any{
				map[string]any{"width": 960, "height": 720, "url": href, "mimeType": "image/webp"},
			}}}},
		}})
		return &realmCharacterPublicAsset{ID: id, Delivery: raw}
	}
	base := "https://assets.example.test/"
	ref := image("ref", base+"ref.webp")
	assets := &realmCharacterPublicSourceMediaAssets{
		ProfileCover: image("cover", base+"cover.webp"), Portrait: image("portrait", base+"portrait.webp"),
		ReferenceImage: ref, ReferenceImages: []*realmCharacterPublicAsset{ref, image("second", base+"two.webp")},
	}
	media := &realmCharacterPublicSourceMedia{Assets: assets}
	first := personaDiscoveryMedia(media)
	if first.HasUnavailableMedia || first.GetProfileCoverUrl() != base+"cover.webp" || first.GetPortraitUrl() != base+"portrait.webp" ||
		len(first.GetReferenceImageUrls()) != 2 || first.GetReferenceImageUrls()[1] != base+"two.webp" {
		t.Fatalf("lost detail: %v", first)
	}
	assets.Portrait.ID = "replacement"
	assets.ProfileCover = image("cover", base+"file.webp?grant=secret")
	raw, _ := json.Marshal(map[string]any{"resourceId": "sample", "contentVersion": strings.Repeat("c", 64), "publicationGeneration": 1, "policyVersion": "v2", "previewUrl": base + "original.bin", "images": []any{}})
	assets.VoiceSample = &realmCharacterPublicAsset{ID: "sample", Delivery: raw}
	assets.ReferenceImages = append(assets.ReferenceImages, image("wrong", base+"original.bin"))
	next := personaDiscoveryMedia(media)
	if !next.HasUnavailableMedia || next.VoicePreviewUrl != nil || next.PortraitUrl != nil || next.ProfileCoverUrl != nil || len(next.ReferenceImageUrls) != 2 {
		t.Fatalf("bad rendition admitted: %v", next)
	}
	assets.ProfileCover, assets.Portrait, assets.ReferenceImage, assets.VoiceSample = nil, nil, nil, nil
	assets.ReferenceImages = nil
	for _, name := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m"} {
		assets.ReferenceImages = append(assets.ReferenceImages, image(name, base+name+".webp"))
	}
	limited := personaDiscoveryMedia(media)
	if !limited.HasUnavailableMedia || len(limited.ReferenceImageUrls) != 12 {
		t.Fatal("unbounded reference images")
	}
}
