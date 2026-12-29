package account

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/realmmedia"
)

const realmCharacterPublicAvatarOperationID = "WorldPublicController_getCharacterSource"

type realmCharacterPublicSourceProjection struct {
	ID          string   `json:"id"`
	DisplayName string   `json:"displayName"`
	Summary     string   `json:"summary"`
	Disposition string   `json:"disposition"`
	Traits      []string `json:"traits"`
	Topics      []string `json:"topics"`
	Relation    struct {
		State string `json:"state"`
	} `json:"relation"`
	WorldName          string  `json:"worldName"`
	Role               *string `json:"role"`
	CharacterBiography *struct {
		LifeEvents []struct {
			Kind  string `json:"kind"`
			Title string `json:"title"`
		} `json:"lifeEvents"`
	} `json:"characterBiography"`
	SourceRef json.RawMessage                  `json:"sourceRef"`
	Media     *realmCharacterPublicSourceMedia `json:"media"`
}

type realmCharacterPublicExternalMedia struct {
	VoiceSampleURL    *string `json:"voiceSampleUrl"`
	AvatarURL         *string `json:"avatarUrl"`
	PortraitURL       *string `json:"portraitUrl"`
	ReferenceImageURL *string `json:"referenceImageUrl"`
}

type realmCharacterPublicSourceMedia struct {
	UnavailableResourceRefs []string                               `json:"unavailableResourceRefs"`
	External                realmCharacterPublicExternalMedia      `json:"external"`
	Assets                  *realmCharacterPublicSourceMediaAssets `json:"assets"`
}

type realmCharacterPublicSourceMediaAssets struct {
	ProfileCover    *realmCharacterPublicAsset   `json:"profileCover"`
	ReferenceImages []*realmCharacterPublicAsset `json:"referenceImages"`
	VoiceSample     *realmCharacterPublicAsset   `json:"voiceSample"`
	Avatar          *realmCharacterPublicAsset   `json:"avatar"`
	Portrait        *realmCharacterPublicAsset   `json:"portrait"`
	ReferenceImage  *realmCharacterPublicAsset   `json:"referenceImage"`
}

type realmCharacterPublicAsset struct {
	MimeType    *string         `json:"mimeType"`
	DurationSec *float64        `json:"durationSec"`
	ID          string          `json:"id"`
	ExternalURL *string         `json:"externalUrl"`
	Delivery    json.RawMessage `json:"delivery"`
}

// ResolveRealmCharacterPublicAvatar is a Runtime-private fixed Realm
// projection. Callers supply an already-owned LocalAgent source binding, never
// a Realm origin, bearer, operation id, or app-selected authority.
func (s *Service) ResolveRealmCharacterPublicAvatar(ctx context.Context, accountID string, sourceRef RealmSourceMaterializationSourceRefV3) (*string, error) {
	projection, err := s.resolveRealmCharacterPublicSource(ctx, accountID, sourceRef)
	if err != nil {
		return nil, err
	}
	return projectRealmCharacterPublicAvatar(projection)
}

func (s *Service) resolveRealmCharacterPublicSource(
	ctx context.Context,
	accountID string,
	sourceRef RealmSourceMaterializationSourceRefV3,
) (*realmCharacterPublicSourceProjection, error) {
	if s == nil {
		return nil, fmt.Errorf("resolve Realm character public avatar: account service is unavailable")
	}
	if _, err := realmSourceMaterializationSourceRefJSON(sourceRef); err != nil {
		return nil, fmt.Errorf("resolve Realm public source binding: %w", err)
	}
	operationCtx, cancel := context.WithTimeout(ctx, realmUnaryDefaultTimeout)
	defer cancel()
	credential, err := s.captureRealmSourceMaterializationCredential(operationCtx, accountID)
	if err != nil {
		return nil, err
	}
	// A LocalAgent pins its materialized content, not the publication revision.
	current, err := s.readCurrentRealmCharacter(operationCtx, credential, sourceRef)
	if err != nil {
		return nil, err
	}
	if current.Visibility != "" && current.Visibility != "public" {
		if !localAppPersonaOutputVisibility(current.Visibility) || !isRealmSourceMaterializationLowerSHA256(current.SourceHash) {
			return nil, fmt.Errorf("invalid current Realm character publication")
		}
		return nil, nil
	}
	sourceRef.SourceHash = current.SourceHash
	return s.readExactRealmCharacterPublicCard(operationCtx, credential, sourceRef)
}

// ResolveCurrentRealmWorldCharacter starts with a stable WorldCharacter and
// entity binding. Only an exact public and connectable revision can be issued.
func (s *Service) ResolveCurrentRealmWorldCharacter(ctx context.Context, session RealmSourceSession, characterID string, binding RealmSourceMaterializationWorldEntityRefV3) (RealmSourceMaterializationSourceRefV3, error) {
	ctx, cancel := context.WithTimeout(ctx, realmUnaryDefaultTimeout)
	defer cancel()
	credential, err := s.captureRealmSourceMaterializationCredential(ctx, session.AccountID)
	if err != nil {
		return RealmSourceMaterializationSourceRefV3{}, err
	}
	if credential.lease != session.RealmSourceMaterializationAccountLease || session.OnlineSince == 0 || session != s.CurrentRealmSourceSession() {
		return RealmSourceMaterializationSourceRefV3{}, ErrRealmSourceMaterializationAccountLease
	}
	ref := RealmSourceMaterializationSourceRefV3{Kind: "worldCharacter", ID: characterID, WorldID: binding.WorldID, WorldEntityRef: &binding}
	current, err := s.readCurrentRealmCharacter(ctx, credential, ref)
	if err != nil {
		return RealmSourceMaterializationSourceRefV3{}, err
	}
	if current.SchemaVersion != "realm.world-character-core/v1" || current.Visibility != "public" ||
		current.Validity.Status != "valid" || current.MaterializationReadiness.Status != "ready" {
		return RealmSourceMaterializationSourceRefV3{}, fmt.Errorf("current Realm WorldCharacter is not publicly available")
	}
	ref.SourceHash = current.SourceHash
	card, err := s.readExactRealmCharacterPublicCard(ctx, credential, ref)
	if err != nil {
		return RealmSourceMaterializationSourceRefV3{}, err
	}
	if card.ID != ref.ID || card.Relation.State != "connectable" {
		return RealmSourceMaterializationSourceRefV3{}, fmt.Errorf("current Realm WorldCharacter is not connectable")
	}
	return ref, nil
}

type realmCurrentCharacter struct {
	ID             string `json:"id"`
	WorldID        string `json:"worldId"`
	OwnerAccountID string `json:"ownerAccountId"`
	SourceHash     string `json:"sourceHash"`
	SchemaVersion  string `json:"schemaVersion"`
	Visibility     string `json:"visibility"`
	Validity       struct {
		Status string `json:"status"`
	} `json:"validity"`
	MaterializationReadiness struct {
		Status string `json:"status"`
	} `json:"materializationReadiness"`
	WorldEntityRef *struct {
		Kind     string `json:"kind"`
		WorldID  string `json:"worldId"`
		EntityID string `json:"entityId"`
	} `json:"worldEntityRef"`
}

func (s *Service) readCurrentRealmCharacter(ctx context.Context, credential realmSourceMaterializationCredentialLease, sourceRef RealmSourceMaterializationSourceRefV3) (*realmCurrentCharacter, error) {
	operationID, pathKey := "WorldCoreController_getWorldCharacter", "characterId"
	if sourceRef.Kind == "personaCharacter" {
		operationID, pathKey = "WorldCoreController_getPersonaCharacter", "personaCharacterId"
	}
	raw, err := s.readRealmCharacterWithCredential(ctx, credential, operationID, realmUnaryRequestJSON{Path: map[string]any{pathKey: sourceRef.ID}})
	if err != nil {
		return nil, err
	}
	var current realmCurrentCharacter
	if err := json.Unmarshal([]byte(raw), &current); err != nil {
		return nil, fmt.Errorf("decode current Realm source identity: %w", err)
	}
	if current.ID != sourceRef.ID || current.WorldID != sourceRef.WorldID {
		return nil, fmt.Errorf("current Realm source identity mismatch")
	}
	if sourceRef.Kind == "worldCharacter" {
		if current.WorldEntityRef == nil || current.WorldEntityRef.Kind != "worldEntity" || current.WorldEntityRef.WorldID != sourceRef.WorldEntityRef.WorldID || current.WorldEntityRef.EntityID != sourceRef.WorldEntityRef.EntityID {
			return nil, fmt.Errorf("current Realm source entity binding mismatch")
		}
	} else if current.OwnerAccountID != sourceRef.OwnerAccountID {
		return nil, fmt.Errorf("current Realm source owner mismatch")
	}
	return &current, nil
}

func (s *Service) readExactRealmCharacterPublicCard(ctx context.Context, credential realmSourceMaterializationCredentialLease, publicationRef RealmSourceMaterializationSourceRefV3) (*realmCharacterPublicSourceProjection, error) {
	expectedSourceRef, err := realmSourceMaterializationSourceRefJSON(publicationRef)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(map[string]any{"sourceRef": expectedSourceRef})
	if err != nil {
		return nil, err
	}
	raw, err := s.readRealmCharacterWithCredential(ctx, credential, realmCharacterPublicAvatarOperationID, realmUnaryRequestJSON{Body: body})
	if err != nil {
		return nil, err
	}
	return decodeRealmCharacterPublicSource(raw, expectedSourceRef)
}

func decodeRealmCharacterPublicSource(raw string, expectedSourceRef any) (*realmCharacterPublicSourceProjection, error) {
	var projection realmCharacterPublicSourceProjection
	if err := json.Unmarshal([]byte(raw), &projection); err != nil {
		return nil, fmt.Errorf("resolve Realm character public avatar: decode public projection: %w", err)
	}
	if len(projection.SourceRef) == 0 {
		return nil, fmt.Errorf("resolve Realm character public avatar: public projection sourceRef is missing")
	}
	expectedCanonical, err := canonicalRealmCharacterPublicAvatarJSON(expectedSourceRef)
	if err != nil {
		return nil, fmt.Errorf("resolve Realm character public avatar: canonicalize expected sourceRef: %w", err)
	}
	returnedCanonical, err := canonicalRealmCharacterPublicAvatarJSON(projection.SourceRef)
	if err != nil {
		return nil, fmt.Errorf("resolve Realm character public avatar: canonicalize returned sourceRef: %w", err)
	}
	if !bytes.Equal(returnedCanonical, expectedCanonical) {
		return nil, fmt.Errorf("resolve Realm character public avatar: public projection sourceRef mismatch")
	}
	return &projection, nil
}

func projectRealmCharacterPublicAvatar(projection *realmCharacterPublicSourceProjection) (*string, error) {
	if projection == nil || projection.Media == nil {
		return nil, nil
	}
	var candidates []*string
	if assets := projection.Media.Assets; assets != nil {
		for _, asset := range []*realmCharacterPublicAsset{assets.Avatar, assets.Portrait, assets.ReferenceImage} {
			selected, err := realmCharacterPublicAssetURL(asset, "avatar")
			if err != nil {
				return nil, err
			}
			candidates = append(candidates, selected)
		}
	}
	candidates = append(candidates, projection.Media.External.AvatarURL, projection.Media.External.PortraitURL, projection.Media.External.ReferenceImageURL)
	for _, candidate := range candidates {
		if candidate == nil || *candidate == "" {
			continue
		}
		if !canonicalPublicAvatarURL(candidate) {
			return nil, fmt.Errorf("resolve Realm character public avatar: public media URL is not canonical HTTPS")
		}
		avatarURL := *candidate
		return &avatarURL, nil
	}
	return nil, nil
}

func canonicalPublicAvatarURL(value *string) bool {
	if value == nil {
		return true
	}
	if *value == "" || strings.TrimSpace(*value) != *value || !utf8.ValidString(*value) || len([]byte(*value)) > 4096 {
		return false
	}
	parsed, err := url.Parse(*value)
	return err == nil && parsed.Scheme == "https" && parsed.Hostname() != "" && parsed.User == nil && parsed.Fragment == ""
}

func (asset *realmCharacterPublicAsset) delivery() (*runtimev1.RealmMediaDelivery, error) {
	delivery, err := realmmedia.Decode(asset.Delivery)
	if err != nil {
		return nil, err
	}
	if delivery != nil && delivery.ResourceId != asset.ID {
		return nil, fmt.Errorf("Realm media Resource identity mismatch")
	}
	return delivery, nil
}

func realmCharacterPublicAssetURL(asset *realmCharacterPublicAsset, purpose string) (*string, error) {
	if asset == nil {
		return nil, nil
	}
	delivery, err := asset.delivery()
	if err != nil {
		return nil, err
	}
	if delivery == nil {
		return asset.ExternalURL, nil
	}
	width := int32(160)
	if purpose == "detail" {
		width = 960
	}
	return realmmedia.Image(delivery, purpose, width), nil
}

func canonicalRealmCharacterPublicAvatarJSON(value any) ([]byte, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var decoded any
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.UseNumber()
	if err := decoder.Decode(&decoded); err != nil {
		return nil, err
	}
	canonical, err := json.Marshal(decoded)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(string(canonical)) == "" {
		return nil, fmt.Errorf("canonical JSON is empty")
	}
	return canonical, nil
}
