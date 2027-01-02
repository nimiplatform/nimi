package runtimeagent

import (
	"context"
	"database/sql"
	"encoding/base64"
	"fmt"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

type partnerMediaReader interface {
	LoadPartnerMedia(context.Context, string, accountservice.RealmSourceMaterializationSourceRefV3, []accountservice.PartnerAsset) ([]accountservice.PartnerFile, error)
}

func (s *Service) SetPartnerMediaReader(reader partnerMediaReader) { s.partnerMediaReader = reader }

// Only the verified creation input selects assets. No current catalog lookup.
func partnerAssetKind(ref realmSourceCompilerProfileAssetRefV3) string {
	if (strings.EqualFold(ref.Kind, "image") || strings.EqualFold(ref.Kind, "audio")) && ref.Purpose != nil {
		return *ref.Purpose
	}
	return ref.Kind
}

func partnerAssets(profile realmSourceCompilerProfileV3, world realmSourceCompilerWorldCoreV3, includeExternal bool) []accountservice.PartnerAsset {
	assets := []accountservice.PartnerAsset{}
	add := func(id, kind string, label, external *string) {
		// A historical URL alone cannot identify the original bytes.
		if !includeExternal && external != nil && *external != "" {
			return
		}
		item := accountservice.PartnerAsset{ID: id, Kind: kind}
		if label != nil {
			item.Label = *label
		}
		if external != nil {
			item.ExternalURL = *external
		}
		assets = append(assets, item)
	}
	for _, a := range characterAssets(profile) {
		add(a.RefID, partnerAssetKind(a), a.Label, a.URI)
	}
	// The owning World contributes its own illustrations, not other characters' profiles.
	for _, field := range []string{"resourceRefs", "externalRefs"} {
		for _, r := range world.Assets.member(field).Array {
			kind := r.member("kind").String
			if strings.EqualFold(kind, "image") {
				kind = r.member("purpose").String
			}
			label, external := r.member("label").String, r.member("uri").String
			add(r.member("refId").String, kind, &label, &external)
		}
	}
	return assets
}

func characterAssets(profile realmSourceCompilerProfileV3) []realmSourceCompilerProfileAssetRefV3 {
	refs := profile.Assets.ResourceRefs
	if profile.Assets.ExternalRefs != nil {
		refs = append(refs[:len(refs):len(refs)], (*profile.Assets.ExternalRefs)...)
	}
	return refs
}

func (s *Service) acquirePartnerMedia(ctx context.Context, account string, ref sourceMaterializationCharacterSourceRefV3, character, owningWorld sourceMaterializationJSONValue, includeExternal bool) ([]accountservice.PartnerFile, error) {
	profile, err := decodeRealmSourceCompilerProfileV3(character)
	if err != nil {
		return nil, err
	}
	world, err := decodeRealmSourceCompilerWorldCoreV3(owningWorld)
	if err != nil {
		return nil, err
	}
	assets := partnerAssets(profile, world, includeExternal)
	if len(assets) == 0 {
		return nil, nil
	}
	if s.partnerMediaReader == nil {
		return nil, fmt.Errorf("partner media reader unavailable")
	}
	files, err := s.partnerMediaReader.LoadPartnerMedia(ctx, account, accountRealmSourceRef(ref), assets)
	if err != nil {
		return nil, err
	}
	if len(files) != len(assets) {
		return nil, fmt.Errorf("partner media incomplete")
	}
	for i, file := range files {
		if file.ID != assets[i].ID || file.Kind != assets[i].Kind || len(file.Body) == 0 {
			return nil, fmt.Errorf("partner media mismatch")
		}
	}
	return files, nil
}

func persistPartnerMedia(tx *sql.Tx, localRef string, files []accountservice.PartnerFile) error {
	for _, file := range files {
		if _, err := tx.Exec(`INSERT INTO runtime_partner_media(local_agent_ref,resource_id,kind,label,mime_type,body,digest) VALUES(?,?,?,?,?,?,?)`, localRef, file.ID, file.Kind, file.Label, file.MIME, file.Body, sha256HexBytes(file.Body)); err != nil {
			return fmt.Errorf("store local partner media: %w", err)
		}
	}
	return nil
}

func (s *Service) localPartnerMedia(ctx context.Context, localRef string, avatarOnly bool) ([]*runtimev1.CapturedPartnerMedia, error) {
	if s.backend == nil {
		return nil, nil
	}
	q := `SELECT resource_id,kind,label,mime_type,body,digest FROM runtime_partner_media WHERE local_agent_ref=?`
	if avatarOnly {
		q += ` AND kind IN ('avatar','portrait','referenceImage') ORDER BY CASE kind WHEN 'avatar' THEN 1 WHEN 'portrait' THEN 2 ELSE 3 END LIMIT 1`
	} else {
		q += ` ORDER BY rowid`
	}
	rows, err := s.backend.DB().QueryContext(ctx, q, localRef)
	if err != nil {
		return nil, fmt.Errorf("read partner media: %w", err)
	}
	defer rows.Close()
	var result []*runtimev1.CapturedPartnerMedia
	for rows.Next() {
		m := &runtimev1.CapturedPartnerMedia{}
		var mime, digest string
		var body []byte
		if err := rows.Scan(&m.ResourceId, &m.Kind, &m.Label, &mime, &body, &digest); err != nil {
			return nil, err
		}
		if sha256HexBytes(body) != digest || (mime != "image/webp" && mime != "image/png" && mime != "image/jpeg" && mime != "audio/mpeg") || (m.Kind == "voiceSample") != (mime == "audio/mpeg") {
			return nil, fmt.Errorf("invalid local partner media")
		}
		m.DataUrl = "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(body)
		result = append(result, m)
	}
	return result, rows.Err()
}

func (s *Service) partnerAvatar(ctx context.Context, ref string) *string {
	items, err := s.localPartnerMedia(ctx, ref, true)
	if err != nil || len(items) == 0 {
		return nil
	}
	return &items[0].DataUrl
}

// Existing pre-media installations have an immutable snapshot but no files.
// Import only its exact resource IDs on account upgrade, never a newer card.
func (s *Service) importExistingPartnerMedia(ctx context.Context, session accountservice.RealmSourceSession, accounts personalAgentAccount) {
	if s.partnerMediaReader == nil || session.OnlineSince == 0 || s.backend == nil {
		return
	}
	s.mu.RLock()
	var refs []string
	for ref, entry := range s.agents {
		if entry.Agent.GetOwnerUserId() == session.AccountID && entry.Agent.GetSourceContextStatus().GetReady() && entry.Agent.GetLifecycleStatus() != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATED {
			refs = append(refs, ref)
		}
	}
	s.mu.RUnlock()
	for _, ref := range refs {
		if ctx.Err() != nil {
			return
		}
		var empty bool
		err := s.backend.DB().QueryRowContext(ctx, `SELECT NOT EXISTS (SELECT 1 FROM runtime_partner_media WHERE local_agent_ref=?)`, ref).Scan(&empty)
		if err != nil || !empty {
			continue
		}
		snap, ok, err := s.publicChatSourceSnapshotResolve(ctx, ref)
		if err != nil || !ok {
			continue
		}
		files, err := s.acquirePartnerMedia(ctx, session.AccountID, snap.Semantic.SourceRef, snap.Semantic.Source.Profile, snap.Semantic.OwningWorld.Core, false)
		if err == nil && len(files) == 0 {
			continue
		}
		if err == nil {
			err = s.backend.WithSerializedWriter(ctx, func(writer context.Context) error {
				return accounts.WithCurrentRealmSourceSession(writer, session, func() error {
					return s.backend.WriteTx(writer, func(tx *sql.Tx) error {
						return persistPartnerMedia(tx, ref, files)
					})
				})
			})
		}
		if err != nil {
			s.logger.WarnContext(ctx, "existing partner media import unavailable", "error", err)
			continue
		}
		s.notifyPersonalInventoryChanged(session.AccountID)
	}
}
