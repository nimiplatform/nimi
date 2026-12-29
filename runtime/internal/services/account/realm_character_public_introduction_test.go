package account

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestIntroductionReadsPublicCharacterTopics(t *testing.T) {
	for _, source := range []RealmSourceMaterializationSourceRefV3{
		realmCharacterPublicAvatarTestSourceRef(),
		{Kind: "personaCharacter", ID: "persona-lin", WorldID: "world-ming", OwnerAccountID: "acct-owner-1", SourceHash: strings.Repeat("b", 64)},
	} {
		t.Run(source.Kind, func(t *testing.T) {
			server := realmCharacterPublicAvatarServer(t, source, map[string]any{})
			defer server.Close()
			svc := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, svc)
			intro, err := svc.ResolveRealmCharacterPublicIntroduction(context.Background(), "acct-1", source)
			if err != nil {
				t.Fatal(err)
			}
			if want := []string{"史学", "文献校勘"}; !slices.Equal(intro.Topics, want) {
				t.Fatalf("introduction topics = %q, want %q", intro.Topics, want)
			}
		})
	}
}

func TestIntroductionBindsVoiceMetadataToTheSelectedSample(t *testing.T) {
	source := realmCharacterPublicAvatarTestSourceRef()
	hash := strings.Repeat("a", 64)
	original := "https://assets.example/m/voice-1/" + hash + "/v2/original.bin?grant=sample"
	preview := "https://assets.example/preview.mp3"
	external := "https://external.example/voice.ogg"
	for _, tc := range []struct {
		name, original, external, wantSample, wantPreview string
	}{
		{"matching delivery", original, "", original, preview},
		{"other resource", strings.Replace(original, "voice-1", "voice-2", 1), "", "", preview},
		{"other unsigned resource", "https://assets.example/m/voice-2/" + hash + "/v2/original.bin", "", "", preview},
		{"other policy", strings.Replace(original, "/v2/", "/v1/", 1), "", "", preview},
		{"other content", strings.Replace(original, hash, strings.Repeat("b", 64), 1), "", "", preview},
		{"oversized reference", original + strings.Repeat("a", 2048), "", "", preview},
		{"separate external sample", original, external, external, preview},
	} {
		t.Run(tc.name, func(t *testing.T) {
			media := map[string]any{"assets": map[string]any{"voiceSample": map[string]any{
				"id": "voice-1", "durationSec": 8.0, "mimeType": "audio/wav", "delivery": map[string]any{
					"resourceId": "voice-1", "contentVersion": hash, "publicationGeneration": 1, "policyVersion": "v2",
					"originalUrl": tc.original, "previewUrl": preview,
				},
			}}}
			if tc.external != "" {
				media["voiceSampleUrl"] = tc.external
			}
			server := realmCharacterPublicAvatarServer(t, source, media)
			defer server.Close()
			svc := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, svc)
			intro, err := svc.ResolveRealmCharacterPublicIntroduction(t.Context(), "acct-1", source)
			if err != nil {
				t.Fatal(err)
			}
			if intro.VoicePreviewURL == nil || *intro.VoicePreviewURL != tc.wantPreview {
				t.Fatal("preview does not match the selected sample")
			}
			if tc.wantSample == "" {
				if intro.VoiceSampleURL != nil {
					t.Fatal("mismatched original was exposed")
				}
			} else if intro.VoiceSampleURL == nil || *intro.VoiceSampleURL != tc.wantSample {
				t.Fatal("lost the selected sample")
			}
			if tc.wantSample == original {
				if intro.VoiceSampleContentHash == nil || *intro.VoiceSampleContentHash != hash ||
					intro.VoiceSampleMimeType == nil || *intro.VoiceSampleMimeType != "audio/wav" {
					t.Fatal("missing original metadata")
				}
			} else if intro.VoiceSampleContentHash != nil || intro.VoiceSampleMimeType != nil {
				t.Fatal("attached original metadata to another sample")
			}
			if tc.external != "" && intro.VoiceSampleDurationSec != nil {
				t.Fatal("attached another sample's duration to external audio")
			}
		})
	}
}

func TestIntroductionUsesDetailRenditionForAvailableCharacterImage(t *testing.T) {
	image := func(id string) map[string]any {
		family := func(purpose string, widths ...int) map[string]any {
			sources := make([]any, 0, len(widths))
			for _, width := range widths {
				sources = append(sources, map[string]any{
					"url":   fmt.Sprintf("https://assets.example/%s/%s-%d.webp", id, purpose, width),
					"width": width, "height": width, "mimeType": "image/webp",
				})
			}
			return map[string]any{"purpose": purpose, "families": []any{map[string]any{"mimeType": "image/webp", "sources": sources}}}
		}
		return map[string]any{"id": id, "delivery": map[string]any{
			"resourceId": id, "contentVersion": strings.Repeat("a", 64), "publicationGeneration": 2, "policyVersion": "v2",
			"images": []any{family("avatar", 40, 80, 160, 256), family("detail", 320, 640, 960, 1024)},
		}}
	}
	for _, tc := range []struct {
		name  string
		media map[string]any
		want  string
	}{
		{"avatar-only official character", map[string]any{"assets": map[string]any{"avatar": image("avatar")}}, "https://assets.example/avatar/detail-960.webp"},
		{"portrait before avatar", map[string]any{"assets": map[string]any{"avatar": image("avatar"), "portrait": image("portrait")}}, "https://assets.example/portrait/detail-960.webp"},
		{"reference before portrait", map[string]any{"assets": map[string]any{"avatar": image("avatar"), "portrait": image("portrait"), "referenceImage": image("reference")}}, "https://assets.example/reference/detail-960.webp"},
		{"external reference", map[string]any{"referenceImageUrl": "https://assets.example/reference.png", "assets": map[string]any{"avatar": image("avatar")}}, "https://assets.example/reference.png"},
		{"external portrait", map[string]any{"portraitUrl": "https://assets.example/portrait.png", "avatarUrl": "https://assets.example/avatar.png"}, "https://assets.example/portrait.png"},
		{"external avatar", map[string]any{"avatarUrl": "https://assets.example/avatar.png"}, "https://assets.example/avatar.png"},
		{"no image", map[string]any{}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			source := realmCharacterPublicAvatarTestSourceRef()
			server := realmCharacterPublicAvatarServer(t, source, tc.media)
			defer server.Close()
			svc := newRealmUnaryHarnessService(t, server.URL)
			completeLogin(t, svc)
			value, err := svc.ResolveRealmCharacterPublicIntroduction(context.Background(), "acct-1", source)
			if err != nil {
				t.Fatal(err)
			}
			if tc.want == "" {
				if value.ReferenceImageURL != nil {
					t.Fatalf("absent image was fabricated: %q", *value.ReferenceImageURL)
				}
			} else if value.ReferenceImageURL == nil || *value.ReferenceImageURL != tc.want {
				t.Fatalf("introduction image = %v, want %q", value.ReferenceImageURL, tc.want)
			}
			if tc.name == "avatar-only official character" {
				avatar, err := svc.ResolveRealmCharacterPublicAvatar(context.Background(), "acct-1", source)
				if err != nil || avatar == nil || *avatar != "https://assets.example/avatar/avatar-160.webp" {
					t.Fatalf("small inventory avatar changed: %v, %v", avatar, err)
				}
			}
		})
	}
}

func TestIntroductionRejectsInvalidPortraitDelivery(t *testing.T) {
	source := realmCharacterPublicAvatarTestSourceRef()
	server := realmCharacterPublicAvatarServer(t, source, map[string]any{"assets": map[string]any{
		"portrait": map[string]any{"id": "portrait", "delivery": map[string]any{
			"resourceId": "other-resource", "contentVersion": strings.Repeat("a", 64), "publicationGeneration": 1, "policyVersion": "v2",
		}},
		"avatar": realmCharacterPublicAvatarAsset("avatar", "https://assets.example/avatar.png"),
	}})
	defer server.Close()
	svc := newRealmUnaryHarnessService(t, server.URL)
	completeLogin(t, svc)
	if value, err := svc.ResolveRealmCharacterPublicIntroduction(context.Background(), "acct-1", source); err == nil || value != nil {
		t.Fatal("invalid portrait delivery was hidden by an avatar fallback")
	}
}
