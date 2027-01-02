package runtimeagent

import (
	"context"
	"reflect"
	"strings"
	"unicode"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
)

// @nimi-authority: rule.nimi.runtime.agent-participation.agent-introduction
func (s *Service) GetLocalAppAgentIntroduction(ctx context.Context, req *runtimev1.GetLocalAppAgentIntroductionRequest) (*runtimev1.GetLocalAppAgentIntroductionResponse, error) {
	if req == nil {
		return nil, localAppAgentAccessDenied()
	}
	resolved, _, err := s.resolveLocalAppAgent(ctx, localappop.OperationAgentIntroductionGet, req.GetAgentHandle())
	if err != nil {
		return nil, err
	}
	if s.publicChatSourceSnapshotResolve == nil || s.localAppIngressRevalidator == nil {
		return nil, localAppConversationOwnerUnavailable()
	}
	snapshot, found, err := s.publicChatSourceSnapshotResolve(ctx, resolved.identity.LocalAgentRef)
	if err != nil || !found || snapshot.LocalAgentRef != resolved.identity.LocalAgentRef || snapshot.Semantic.SourceRef.validate() != nil ||
		localAppAgentCurrentSourceHash(resolved.entry) != snapshot.Semantic.SourceRef.SourceHash {
		s.logger.WarnContext(ctx, "agent introduction source snapshot unavailable", "found", found, "error", err)
		return nil, localAppConversationOwnerUnavailable()
	}
	profile, err := decodeRealmSourceCompilerProfileV3(snapshot.Semantic.Source.Profile)
	if err != nil {
		s.logger.WarnContext(ctx, "agent introduction profile invalid", "error", err)
		return nil, localAppConversationOwnerUnavailable()
	}
	world, err := decodeRealmSourceCompilerWorldCoreV3(snapshot.Semantic.OwningWorld.Core)
	if err != nil {
		s.logger.WarnContext(ctx, "agent introduction world invalid", "error", err)
		return nil, localAppConversationOwnerUnavailable()
	}
	captured := projectCapturedPartnerProfile(profile, world, snapshot.Semantic.SourceRef)
	media, err := s.localPartnerMedia(ctx, resolved.identity.LocalAgentRef, false)
	if err != nil {
		return nil, localAppConversationOwnerUnavailable()
	}
	// Revalidate the invoking session and selected Agent after reading local files.
	currentCtx, err := s.localAppIngressRevalidator.AuthorizeLocalAppIngress(ctx, localappop.IngressAgentIntroductionGet)
	if err != nil {
		return nil, err
	}
	current, _, err := s.resolveLocalAppAgent(currentCtx, localappop.OperationAgentIntroductionGet, req.GetAgentHandle())
	if err != nil {
		return nil, err
	}
	latest, found, err := s.publicChatSourceSnapshotResolve(currentCtx, current.identity.LocalAgentRef)
	if err != nil || !found || current.identity != resolved.identity ||
		latest.SnapshotHash != snapshot.SnapshotHash ||
		!reflect.DeepEqual(latest.Semantic.SourceRef, snapshot.Semantic.SourceRef) ||
		localAppAgentCurrentSourceHash(current.entry) != snapshot.Semantic.SourceRef.SourceHash {
		return nil, localAppConversationOwnerUnavailable()
	}
	result := &runtimev1.LocalAppAgentIntroduction{
		WorldName: introductionText(&captured.WorldName, 256),
		Era:       introductionText(world.Identity.Era, 256),
		Role:      introductionText(captured.Archetype, 256),
		Greeting:  introductionText(captured.Greeting, 4096),
	}
	for _, m := range media {
		if m.Kind == "voiceSample" {
			result.VoicePreviewUrl = &m.DataUrl
		}
		if m.Kind == "referenceImage" && result.ReferenceImageUrl == nil {
			result.ReferenceImageUrl = &m.DataUrl
		}
	}
	if result.ReferenceImageUrl == nil {
		for _, m := range media {
			if m.Kind == "portrait" || m.Kind == "avatar" {
				result.ReferenceImageUrl = &m.DataUrl
				break
			}
		}
	}
	seen := map[string]bool{}
	add := func(kind runtimev1.LocalAppAgentIntroductionTopicKind, value *string) {
		text := introductionText(value, 256)
		if text == nil || seen[*text] || len(result.QuestionTopics) >= 16 {
			return
		}
		seen[*text] = true
		result.QuestionTopics = append(result.QuestionTopics, &runtimev1.LocalAppAgentIntroductionTopic{Kind: kind, Text: *text})
	}
	add(runtimev1.LocalAppAgentIntroductionTopicKind_LOCAL_APP_AGENT_INTRODUCTION_TOPIC_KIND_ROLE, result.Role)
	add(runtimev1.LocalAppAgentIntroductionTopicKind_LOCAL_APP_AGENT_INTRODUCTION_TOPIC_KIND_TOPIC, profile.Narrative.Archetype)
	if profile.Narrative.Traits != nil {
		for _, value := range *profile.Narrative.Traits {
			add(runtimev1.LocalAppAgentIntroductionTopicKind_LOCAL_APP_AGENT_INTRODUCTION_TOPIC_KIND_TOPIC, &value)
		}
	}
	for _, r := range captured.Relationships {
		add(runtimev1.LocalAppAgentIntroductionTopicKind_LOCAL_APP_AGENT_INTRODUCTION_TOPIC_KIND_RELATIONSHIP, &r.Name)
	}
	for _, topic := range captured.Topics {
		add(runtimev1.LocalAppAgentIntroductionTopicKind_LOCAL_APP_AGENT_INTRODUCTION_TOPIC_KIND_TOPIC, &topic)
	}
	return &runtimev1.GetLocalAppAgentIntroductionResponse{Introduction: result}, nil
}

func introductionText(value *string, limit int) *string {
	if value == nil {
		return nil
	}
	text := strings.TrimSpace(*value)
	if text == "" || !utf8.ValidString(text) || len(text) > limit || strings.ContainsFunc(text, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) {
		return nil
	}
	return &text
}
