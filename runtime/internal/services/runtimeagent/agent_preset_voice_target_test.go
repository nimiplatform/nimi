package runtimeagent

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
)

func seedReviewedSpeech(t *testing.T, svc *Service) (*runtimev1.AIConfigCapabilityIntent, string) {
	t.Helper()
	svc.SetAIConfigStore(aiconfig.NewMemoryStore())
	capability := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "audio.synthesize",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: "speech-option",
			Target:       &runtimev1.CloudModelTarget{Provider: "dashscope", WireDialect: "dashscope.tts", ModelId: "speech-a", TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT},
		}},
	}
	_, rev, ok, err := svc.aiConfigStore.Overwrite(context.Background(), "user-1", "0", &runtimev1.AIConfig{
		Owner: aiconfig.LocalAgentSubsystemOwner(), Capabilities: []*runtimev1.AIConfigCapabilityIntent{capability},
	})
	if err != nil || !ok || rev == "0" || !validSharedAIConfigRevision(rev) {
		t.Fatalf("seed shared config: %s %v %v", rev, ok, err)
	}
	return capability, rev
}

func TestReviewedPersonalPresetBindsBothRevisionsAndPreservesOtherEdits(t *testing.T) {
	ctx := context.Background()
	svc := newSharedAIConfigTestService(t)
	rc := initializePresentationVoiceTestAgent(t, svc, "review-preset")
	capability, reviewed := seedReviewedSpeech(t, svc)
	save := func(voice, expected string, base uint64) (*runtimev1.LocalAppAgentPresentationProjection, error) {
		return commitTestPresentation(svc, ctx, rc, base, agentPresentationMutation{patch: &runtimev1.AgentPresentationProfilePatch{
			DefaultVoiceReference: proto.String(voice), ExpectedPresetConfigRevision: proto.String(expected),
		}})
	}
	for _, pair := range [][2]string{{"preset_voice_id:test", ""}, {"preset_voice_id:test", "0"}, {"preset_voice_id:test", "01"}, {"", "1"}, {"voice_asset_id:test", "1"}, {"preset_voice_id:", "1"}, {"preset_voice_id: test", "1"}} {
		if _, err := save(pair[0], pair[1], 0); err == nil {
			t.Errorf("invalid choice accepted: %v", pair)
		}
	}
	const name = "preset_voice_id:original"
	if _, err := save("preset_voice_id:broken\nname", reviewed, 0); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("invalid preset identifier: %v", err)
	}
	_, staleErr := save(name, "2", 0)
	if reason, _ := grpcerr.ExtractReasonCode(staleErr); status.Code(staleErr) != codes.Aborted || reason != runtimev1.ReasonCode_AGENT_AI_CONFIG_REVISION_CONFLICT {
		t.Fatalf("stale route: %v", staleErr)
	}
	assertPresentationVoiceNotCommitted(t, svc, rc, 0)
	first, err := save(name, reviewed, 0)
	if err != nil {
		t.Fatal(err)
	}
	target := first.GetProfile().GetPresetVoiceTarget()
	if target.GetModelId() != "speech-a" || target.GetProvider() != "dashscope" || target.GetWireDialect() != "dashscope.tts" || first.GetAvatarAutoplay() {
		t.Fatalf("wrong preset %+v", first)
	}
	if _, err := save(name, reviewed, 0); status.Code(err) != codes.Aborted {
		t.Fatal("stale presentation committed")
	}
	intent, err := executionintent.FromCapability(capability)
	if err != nil || !presetVoiceTargetMatches(target, intent) {
		t.Fatalf("target match: %v", err)
	}
	for _, change := range []func(*runtimev1.CloudModelTarget){
		func(v *runtimev1.CloudModelTarget) { v.ModelId = "speech-b" },
		func(v *runtimev1.CloudModelTarget) { v.Provider = "other" },
		func(v *runtimev1.CloudModelTarget) { v.WireDialect = "other.tts" },
	} {
		other := executionintent.Clone(intent)
		change(other.CloudModelTarget)
		if presetVoiceTargetMatches(target, other) {
			t.Fatal("same named preset on another target was accepted")
		}
	}
	second, err := commitTestPresentation(svc, ctx, rc, 1, agentPresentationMutation{patch: &runtimev1.AgentPresentationProfilePatch{AvatarAutoplay: proto.Bool(false)}})
	if err != nil || !proto.Equal(second.GetProfile().GetPresetVoiceTarget(), target) {
		t.Fatalf("unrelated edit dropped the constraint: %v", err)
	}
	cleared, err := setPresentationVoiceReference(ctx, svc, rc, 2, "")
	if err != nil || cleared.GetProfile().GetPresetVoiceTarget() != nil || cleared.GetDefaultVoiceReference() != "" {
		t.Fatalf("clearing voice: %v", err)
	}
}

func TestChangedPersonalVoiceTargetDoesNotSubmitASynthesisJob(t *testing.T) {
	svc, closeService := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, t.TempDir()+"/state.json")
	defer closeService()
	ctx, req, _ := setupVoiceRetry(t, svc)
	_, reviewed := seedReviewedSpeech(t, svc)
	rc := testLocalAgentContext("user-1", "agent-alpha")
	rc.AppId = "desktop.app"
	_, err := commitTestPresentation(svc, context.Background(), rc, 1, agentPresentationMutation{patch: &runtimev1.AgentPresentationProfilePatch{
		DefaultVoiceReference: proto.String("preset_voice_id:nimi-default"), ExpectedPresetConfigRevision: proto.String(reviewed),
	}})
	if err != nil {
		t.Fatal(err)
	}
	// The execution binding installed by setupVoiceRetry is local. An identical
	// preset ID does not permit reinterpreting this cloud choice as local.
	calls := 0
	svc.voiceLipsync = retryVoiceSynth(func(voiceLipsyncSynthesisInput) (voiceLipsyncSynthesisOutput, error) {
		calls++
		return voiceRetryOutput(t, svc), nil
	})
	result, err := svc.RenderLocalAppConversationVoice(ctx, req)
	if err != nil || result.GetVoice().GetArtifactId() != "" || calls != 0 || result.GetVoice().GetReasonCode() != runtimev1.ReasonCode_AI_CONFIG_INVALID {
		t.Fatalf("new synthesis must stop on mismatch: result %v error %v calls %d", result, err, calls)
	}
}

func TestPresetTargetPersistsWithoutChangingTheCompanionOnRestart(t *testing.T) {
	path := t.TempDir() + "/state.json"
	rc := testLocalAgentContext("user-1", "agent-alpha")
	rc.AppId = "desktop.app"
	before, closeBefore := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	_, rev := seedReviewedSpeech(t, before)
	chosen, err := commitTestPresentation(before, context.Background(), rc, 0, agentPresentationMutation{patch: &runtimev1.AgentPresentationProfilePatch{
		DefaultVoiceReference: proto.String("preset_voice_id:harbor"), ExpectedPresetConfigRevision: proto.String(rev),
	}})
	closeBefore()
	if err != nil || chosen.GetProfile().GetPresetVoiceTarget() == nil {
		t.Fatalf("selection missing %v", err)
	}
	after, closeAfter := newRuntimeAgentServiceForPublicChatStatePathWithClose(t, path)
	defer closeAfter()
	current, err := after.GetAgent(context.Background(), &runtimev1.GetAgentRequest{Context: rc})
	if err != nil || !proto.Equal(chosen.GetProfile(), current.GetAgent().GetPresentationProfile()) ||
		current.GetAgent().GetPresentationProfileRevision() != chosen.GetPresentationRevision() {
		t.Fatalf("approved selection did not survive: %v", err)
	}
	changed, err := setPresentationVoiceReference(context.Background(), after, rc, chosen.GetPresentationRevision(), "preset_voice_id:separate")
	if err != nil || changed.GetProfile().GetPresetVoiceTarget() != nil {
		t.Fatalf("a new selection inherited a different preset constraint: %v", err)
	}
}
