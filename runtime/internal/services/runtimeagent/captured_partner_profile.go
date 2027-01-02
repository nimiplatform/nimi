package runtimeagent

import (
	"context"
	"fmt"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// The source snapshot has already passed the materialization or restore checks.
// Display reads never re-materialize a character or persist a second profile.
func (s *Service) capturedPartnerProfile(ctx context.Context, agent *runtimev1.LocalAgentRecord) (*runtimev1.CapturedPartnerProfile, error) {
	if agent.GetSourceContextStatus().GetSourceRef() == nil || !agent.GetSourceContextStatus().GetReady() || s.publicChatSourceSnapshotResolve == nil {
		return nil, nil
	}
	snapshot, found, err := s.publicChatSourceSnapshotResolve(ctx, agent.GetLocalAgentRef())
	if err != nil {
		return nil, fmt.Errorf("load partner profile: %w", err)
	}
	if !found || snapshot.LocalAgentRef != agent.GetLocalAgentRef() || snapshot.SnapshotHash != agent.SourceContextStatus.SnapshotHash || snapshot.Semantic.SourceRef.SourceHash != localAppAgentCurrentSourceHash(agent) {
		return nil, fmt.Errorf("partner profile snapshot binding mismatch")
	}

	profile, err := decodeRealmSourceCompilerProfileV3(snapshot.Semantic.Source.Profile)
	if err != nil {
		return nil, fmt.Errorf("read partner presentation: %w", err)
	}
	world, err := decodeRealmSourceCompilerWorldCoreV3(snapshot.Semantic.OwningWorld.Core)
	if err != nil {
		return nil, fmt.Errorf("read partner world: %w", err)
	}
	result := projectCapturedPartnerProfile(profile, world, snapshot.Semantic.SourceRef)
	result.Media, err = s.localPartnerMedia(ctx, agent.LocalAgentRef, false)
	if err != nil {
		return result, err
	}
	return result, nil
}

func projectCapturedPartnerProfile(p realmSourceCompilerProfileV3, world realmSourceCompilerWorldCoreV3, ref sourceMaterializationCharacterSourceRefV3) *runtimev1.CapturedPartnerProfile {
	i := p.InteractionProfile
	out := &runtimev1.CapturedPartnerProfile{
		WorldName: world.Identity.Name, Summary: p.Identity.Summary, ShortBio: p.Presentation.ShortBio, ProfileLine: p.Presentation.ProfileLine,
		AgeDescription: p.Identity.AgeDescription, SpeciesDescription: p.Identity.SpeciesDescription, BodyDescription: p.Identity.BodyDescription, LifeStageDescription: p.Identity.LifeStageDescription,
		Narrative: p.Narrative.Summary, Archetype: p.Narrative.Archetype, Traits: agentTurnContextOptionalStrings(p.Narrative.Traits),
		Scenario: i.Scenario, Greeting: i.Greeting, InteractionModes: i.InteractionModes, Tone: i.Tone, Cadence: i.Cadence,
		AvatarResourceId: p.Presentation.AvatarResourceRef, CoverResourceId: p.Presentation.ProfileCoverResourceRef,
	}
	if out.CoverResourceId == nil {
		out.CoverResourceId = world.Presentation.BannerResourceRef
	}
	if out.CoverResourceId == nil {
		out.CoverResourceId = world.Presentation.HeroResourceRef
	}
	for _, asset := range characterAssets(p) {
		switch partnerAssetKind(asset) {
		case "avatar":
			if out.AvatarResourceId == nil {
				out.AvatarResourceId = &asset.RefID
			}
		case "portrait":
			out.PortraitResourceId = &asset.RefID
		case "referenceImage":
			if out.ReferenceImageResourceId == nil {
				out.ReferenceImageResourceId = &asset.RefID
			}
		case "voiceSample":
			out.VoiceResourceId = &asset.RefID
		}
	}
	if p.Psychology != nil {
		out.Disposition = p.Psychology.Disposition
		out.Drives = agentTurnContextOptionalStrings(p.Psychology.Drives)
		out.Boundaries = agentTurnContextOptionalStrings(p.Psychology.Boundaries)
	}
	if p.Knowledge != nil {
		out.Topics = agentTurnContextOptionalStrings(p.Knowledge.Topics)
	}
	if i.DialogueExemplars != nil {
		for _, e := range *i.DialogueExemplars {
			out.Exchanges = append(out.Exchanges, &runtimev1.CapturedPartnerExchange{Id: e.ExemplarID, User: e.User, Character: e.Character})
		}
	}
	if i.MeetingScenes != nil {
		for _, m := range *i.MeetingScenes {
			out.Meetings = append(out.Meetings, &runtimev1.CapturedPartnerMeeting{Id: m.SceneID, Title: m.Title, Scenario: m.Scenario, Greeting: m.Greeting})
		}
	}
	if p.Narrative.Milestones != nil {
		for _, m := range *p.Narrative.Milestones {
			if m.Title == nil {
				continue
			}
			out.Milestones = append(out.Milestones, &runtimev1.CapturedPartnerMilestone{Id: m.MilestoneID, Title: *m.Title, Summary: m.Summary, Sequence: m.Sequence})
		}
	}
	self := ""
	if ref.WorldEntityRef != nil {
		self = ref.WorldEntityRef.EntityID
	}
	out.Relationships = capturedPartnerRelationships(self, world, p.Relationships)
	return out
}

// Resolve both directions against the captured World. A later character with
// the same display name is never a relationship endpoint.
func capturedPartnerRelationships(self string, world realmSourceCompilerWorldCoreV3, notes *[]realmSourceCompilerProfileRelationshipV3) []*runtimev1.CapturedPartnerRelationship {
	entities := make(map[string]realmSourceCompilerWorldEntityRefV3, len(world.Entities))
	for _, entity := range world.Entities {
		entities[entity.EntityID] = entity
	}
	var result []*runtimev1.CapturedPartnerRelationship
	add := func(id, target, kind string, summary *string) {
		entity, found := entities[target]
		if !found || entity.Label == nil || target == self {
			return
		}
		row := &runtimev1.CapturedPartnerRelationship{Id: id, Kind: kind, Name: *entity.Label, TargetEntityId: target, TargetKind: entity.Kind}
		if summary != nil {
			row.Summary = *summary
		}
		result = append(result, row)
	}
	if self != "" {
		for _, r := range world.Relationships {
			switch self {
			case r.SourceEntityID:
				add(r.RelationshipID, r.TargetEntityID, r.Type, r.Summary)
			case r.TargetEntityID:
				add(r.RelationshipID, r.SourceEntityID, r.Type, r.Summary)
			}
		}
	}
	if notes != nil {
		for _, n := range *notes {
			if n.Summary != nil {
				add(n.RelationshipID, n.TargetRef.EntityID, n.RelationType, n.Summary)
			}
		}
	}
	return result
}
