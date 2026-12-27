package account

import (
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/realmmedia"
)

func publicPersonaRendition(candidate *string, original string) bool {
	if candidate == nil || *candidate == original || !canonicalPublicAvatarURL(candidate) || len(*candidate) > 2048 {
		return false
	}
	u, err := url.Parse(*candidate)
	return err == nil && u.RawQuery == "" && !u.ForceQuery && !strings.Contains(*candidate, "#") && !strings.HasSuffix(u.Path, "/original.bin")
}

// @nimi-authority: rule.nimi.runtime.agent-service.character-discovery
// A public delivery grants display only. Drop bad individual renditions
// without replacing them with the original file or hiding the whole work.
func personaDiscoveryMedia(source *realmCharacterPublicSourceMedia) *runtimev1.LocalAppCharacterPublicMedia {
	if source == nil {
		return nil
	}
	m := &runtimev1.LocalAppCharacterPublicMedia{HasUnavailableMedia: len(source.UnavailableResourceRefs) > 0}
	if source.Assets == nil {
		return m
	}
	seen := map[string]bool{}
	display := func(a *realmCharacterPublicAsset, purpose string) *string {
		if a == nil {
			return nil
		}
		d, err := realmmedia.Decode(a.Delivery)
		if err != nil || d == nil || d.ResourceId != a.ID {
			m.HasUnavailableMedia = true
			return nil
		}
		var candidate *string
		if purpose == "audio-preview" {
			candidate = &d.PreviewUrl
		} else {
			candidate = realmmedia.Image(d, purpose, 960)
		}
		if !publicPersonaRendition(candidate, d.OriginalUrl) || (purpose == "audio-preview" && !strings.HasSuffix(*candidate, "/audio-preview.mp3")) {
			m.HasUnavailableMedia = true
			return nil
		}
		return candidate
	}
	m.ProfileCoverUrl = display(source.Assets.ProfileCover, "detail")
	m.PortraitUrl = display(source.Assets.Portrait, "detail")
	m.VoicePreviewUrl = display(source.Assets.VoiceSample, "audio-preview")
	references := source.Assets.ReferenceImages
	if source.Assets.ReferenceImage != nil {
		references = append([]*realmCharacterPublicAsset{source.Assets.ReferenceImage}, references...)
	}
	for _, item := range references {
		if item == nil || seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		if len(m.ReferenceImageUrls) >= 12 {
			m.HasUnavailableMedia = true
			break
		}
		if asset := display(item, "detail"); asset != nil {
			m.ReferenceImageUrls = append(m.ReferenceImageUrls, *asset)
		}
	}
	return m
}
