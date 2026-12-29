package account

import (
	"context"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// RealmCharacterPublicIntroduction carries selected public display facts only.
// Source identity remains in the account owner's request and validation path.
type RealmCharacterPublicIntroduction struct {
	WorldName              string
	Role                   *string
	ReferenceImageURL      *string
	VoiceSampleURL         *string
	VoicePreviewURL        *string
	VoiceSampleContentHash *string
	VoiceSampleMimeType    *string
	VoiceSampleDurationSec *float64
	Works                  []string
	Relationships          []string
	Topics                 []string
}

// @nimi-authority: rule.nimi.runtime.agent-participation.agent-introduction
func (s *Service) ResolveRealmCharacterPublicIntroduction(ctx context.Context, accountID string, sourceRef RealmSourceMaterializationSourceRefV3) (*RealmCharacterPublicIntroduction, error) {
	source, err := s.resolveRealmCharacterPublicSource(ctx, accountID, sourceRef)
	if err != nil || source == nil {
		return nil, err
	}
	result := &RealmCharacterPublicIntroduction{WorldName: source.WorldName, Role: source.Role, Topics: source.Topics}
	if source.Media != nil {
		result.ReferenceImageURL = source.Media.External.ReferenceImageURL
		// Public Persona playback is preview-only, even when an older
		// projection also contains a reference URL or an external file.
		persona := sourceRef.Kind == "personaCharacter"
		if !persona {
			result.VoiceSampleURL = source.Media.External.VoiceSampleURL
			result.VoicePreviewURL = source.Media.External.VoiceSampleURL
		}
		if assets := source.Media.Assets; assets != nil {
			// Some characters publish their only portrait in the avatar slot.
			// Large introduction surfaces need its detail rendition, not the
			// small avatar URL carried by the partner inventory.
			for _, asset := range []*realmCharacterPublicAsset{assets.ReferenceImage, assets.Portrait, assets.Avatar} {
				if result.ReferenceImageURL != nil {
					break
				}
				result.ReferenceImageURL, err = realmCharacterPublicAssetURL(asset, "detail")
				if err != nil {
					return nil, err
				}
			}
			if assets.VoiceSample != nil {
				if err := result.projectVoice(assets.VoiceSample, persona); err != nil {
					return nil, err
				}
			}
		}
		if result.ReferenceImageURL == nil {
			result.ReferenceImageURL = source.Media.External.PortraitURL
		}
		if result.ReferenceImageURL == nil {
			result.ReferenceImageURL = source.Media.External.AvatarURL
		}
	}
	if source.CharacterBiography != nil {
		for _, event := range source.CharacterBiography.LifeEvents {
			switch event.Kind {
			case "work":
				result.Works = append(result.Works, event.Title)
			case "relationship":
				result.Relationships = append(result.Relationships, event.Title)
			}
		}
	}
	return result, nil
}

func (intro *RealmCharacterPublicIntroduction) projectVoice(asset *realmCharacterPublicAsset, persona bool) error {
	delivery, err := asset.delivery()
	if err != nil {
		return err
	}
	original, preview := asset.ExternalURL, asset.ExternalURL
	if delivery != nil {
		original, preview = nil, nil
		if delivery.OriginalUrl != "" {
			original = &delivery.OriginalUrl
		}
		if delivery.PreviewUrl != "" {
			preview = &delivery.PreviewUrl
		}
	}
	if persona {
		if delivery == nil || !publicPersonaRendition(preview, delivery.OriginalUrl) {
			return nil
		}
		original = nil
	} else if selected := intro.VoiceSampleURL; selected != nil && (original == nil || *selected != *original) {
		// Keep the separately published preview, but don't attribute the
		// managed recording's hash, MIME or duration to an external file.
		intro.VoicePreviewURL = preview
		return nil
	}
	if original != nil && delivery != nil {
		if matchesVoiceOriginal(delivery) {
			intro.VoiceSampleContentHash = &delivery.ContentVersion
		} else {
			original = nil
		}
	}
	intro.VoiceSampleURL, intro.VoicePreviewURL = original, preview
	if original != nil {
		intro.VoiceSampleMimeType = asset.MimeType
	}
	if original != nil || preview != nil {
		intro.VoiceSampleDurationSec = asset.DurationSec
	}
	return nil
}

// Only the public card has all three identities. Runtime's introduction
// projection separately checks the grant before returning reference audio.
func matchesVoiceOriginal(delivery *runtimev1.RealmMediaDelivery) bool {
	if len(delivery.OriginalUrl) > 2048 {
		return false
	}
	u, err := url.Parse(delivery.OriginalUrl)
	if err != nil || u.ForceQuery || strings.Contains(delivery.OriginalUrl, "#") {
		return false
	}
	if u.RawQuery == "" && !strings.HasPrefix(u.Path, "/m/") {
		return true
	}
	parts := strings.Split(u.EscapedPath(), "/")
	return len(parts) == 6 && parts[0] == "" && parts[1] == "m" && parts[2] == delivery.ResourceId &&
		parts[3] == delivery.ContentVersion && parts[4] == delivery.PolicyVersion && parts[5] == "original.bin"
}
