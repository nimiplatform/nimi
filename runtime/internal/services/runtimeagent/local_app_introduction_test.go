package runtimeagent

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/encoding/protojson"
)

type introductionResolverFunc func(context.Context, string, accountservice.RealmSourceMaterializationSourceRefV3) (*accountservice.RealmCharacterPublicIntroduction, error)

func TestLocalAppIntroductionMediaRejectsBrowserLocalHostAliases(t *testing.T) {
	for _, value := range []string{
		"https://127.1/media.png", "https://2130706433/media.png", "https://0x7f000001/media.png",
		"https://0177.0.0.1/media.png", "https://127。0。0。1/media.png", "https://0x/media.png",
		"https://localhost./media.png", "https://private.internal./voice.mp3", "https://ｌｏｃａｌｈｏｓｔ/media.png",
		"https://cdn.example.test/im\nage.png", "https://cdn.example.test/im\u0085age.png", "https://[fe80::1%25en0]/media.png",
	} {
		if safeLocalAppAgentAvatarURL(value) || introductionMediaURL(&value) != nil {
			t.Errorf("unsafe media projected: %q", value)
		}
	}
	for _, value := range []string{"https://cdn.example.test/media.png", "https://cdn.example.test./voice.mp3", "https://bücher.example/image.png"} {
		if !safeLocalAppAgentAvatarURL(value) {
			t.Errorf("safe media rejected: %q", value)
		}
	}
}

func (f introductionResolverFunc) ResolveRealmCharacterPublicIntroduction(ctx context.Context, account string, source accountservice.RealmSourceMaterializationSourceRefV3) (*accountservice.RealmCharacterPublicIntroduction, error) {
	return f(ctx, account, source)
}

func TestLocalAppAgentIntroductionUsesCurrentOwnedSourceWithoutConversation(t *testing.T) {
	for _, kind := range []string{"world-character", "persona-character"} {
		t.Run(kind, func(t *testing.T) {
			verified := verifiedRealmSourceMaterializationVectorV3(t, kind)
			snapshot, err := finalizeLocalAgentSourceSnapshotV2(verified, realmSourceMaterializationProductTestLocalAgentRef("introduction"))
			if err != nil {
				t.Fatal(err)
			}
			svc := localAppAgentOwnershipAvatarService(snapshot)
			svc.agents[snapshot.LocalAgentRef].Agent.RuntimeSourceRef = "realm-character:introduction"
			decision := localAppReferenceDecision(0x71, "acct-1")
			decision.Operation = localappop.OperationAgentIntroductionGet
			ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
			handle := mintLocalAppAgentHandle(decision, snapshot.LocalAgentRef)
			svc.localAppIngressRevalidator = localAppIngressRevalidatorFunc(func(ctx context.Context, ingress localappop.Ingress) (context.Context, error) {
				if ingress != localappop.IngressAgentIntroductionGet {
					t.Fatal("wrong admission")
				}
				return ctx, nil
			})
			role, image, unsafeVoice := "清代学者", "https://cdn.example.test/full.png", "https://cdn.example.test/voice?token=private"
			topics := []string{role, "潜研堂集", "史学", "史学", "文献校勘"}
			svc.SetRealmCharacterPublicIntroductionResolver(introductionResolverFunc(func(_ context.Context, account string, source accountservice.RealmSourceMaterializationSourceRefV3) (*accountservice.RealmCharacterPublicIntroduction, error) {
				if account != "acct-1" || source.SourceHash != snapshot.Semantic.SourceRef.SourceHash {
					t.Fatal("source mismatch")
				}
				return &accountservice.RealmCharacterPublicIntroduction{
					WorldName: "清代", Role: &role, ReferenceImageURL: &image, VoiceSampleURL: &unsafeVoice,
					Works: []string{"潜研堂集"}, Relationships: []string{"师友"}, Topics: topics,
				}, nil
			}))
			response, err := svc.GetLocalAppAgentIntroduction(ctx, &runtimev1.GetLocalAppAgentIntroductionRequest{AgentHandle: handle})
			if err != nil {
				t.Fatal(err)
			}
			intro := response.GetIntroduction()
			if intro.GetRole() != role || intro.GetReferenceImageUrl() != image || intro.VoiceSampleUrl != nil {
				t.Fatalf("unexpected projection: %v", intro)
			}
			// Both snapshots contribute an archetype and two traits after the role.
			got := intro.QuestionTopics
			if len(got) != 8 || got[0].Text != role || got[4].Text != "潜研堂集" || got[5].Text != "师友" ||
				got[6].Kind != runtimev1.LocalAppAgentIntroductionTopicKind_LOCAL_APP_AGENT_INTRODUCTION_TOPIC_KIND_TOPIC ||
				got[6].Text != "史学" || got[7].Text != "文献校勘" {
				t.Fatalf("unexpected topic order or duplicates: %v", got)
			}
			topics = append(topics, "经学", "小学", "金石学", "音韵学", "训诂", "版本学", "目录学", "地理", "诗词")
			full, err := svc.GetLocalAppAgentIntroduction(ctx, &runtimev1.GetLocalAppAgentIntroductionRequest{AgentHandle: handle})
			if err != nil {
				t.Fatal(err)
			}
			if got := full.GetIntroduction().QuestionTopics; len(got) != 16 || got[15].Text != "地理" {
				t.Fatalf("unexpected topic limit: %v", got)
			}
			payload, _ := protojson.Marshal(response)
			for _, secret := range []string{snapshot.LocalAgentRef, snapshot.Semantic.SourceRef.SourceHash, "sourceRef", "accountId", "token=private"} {
				if strings.Contains(string(payload), secret) {
					t.Fatalf("private material in projection: %s", secret)
				}
			}
			if len(svc.chatAnchors) != 0 {
				t.Fatal("introduction opened a conversation")
			}
			for _, invalid := range []string{snapshot.LocalAgentRef, "agent_ref_" + strings.Repeat("Z", 43)} {
				if _, err := svc.GetLocalAppAgentIntroduction(ctx, &runtimev1.GetLocalAppAgentIntroductionRequest{AgentHandle: invalid}); err == nil {
					t.Fatal("invalid handle admitted")
				}
			}
			svc.localAppIngressRevalidator = localAppIngressRevalidatorFunc(func(context.Context, localappop.Ingress) (context.Context, error) {
				return nil, errors.New("session revoked")
			})
			if _, err := svc.GetLocalAppAgentIntroduction(ctx, &runtimev1.GetLocalAppAgentIntroductionRequest{AgentHandle: handle}); err == nil {
				t.Fatal("revoked session disclosed introduction")
			}
			svc.localAppIngressRevalidator = localAppIngressRevalidatorFunc(func(ctx context.Context, _ localappop.Ingress) (context.Context, error) {
				svc.agents[snapshot.LocalAgentRef].Agent.SourceContextStatus = nil
				return ctx, nil
			})
			if _, err := svc.GetLocalAppAgentIntroduction(ctx, &runtimev1.GetLocalAppAgentIntroductionRequest{AgentHandle: handle}); err == nil {
				t.Fatal("changed source disclosed introduction")
			}
		})
	}
}

func TestIntroductionOriginalCarriesCurrentRealmPolicyWithGrant(t *testing.T) {
	hash := strings.Repeat("a", 64)
	now := time.Now().Unix()
	body, _ := json.Marshal(map[string]any{"v": 1, "aud": "nimi-media", "env": "preview", "sub": "image1", "ver": hash, "gen": 2, "purposes": []string{"original"}, "iat": now, "exp": now + 300})
	token := base64.RawURLEncoding.EncodeToString(body) + "." + base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	value := "https://assets-preview.nimi.ai/m/image1/" + hash + "/v2/original.bin?grant=" + token
	if got := introductionOriginalMediaURL(&value, &hash); got == nil || *got != value {
		t.Fatal("current Realm policy capability rejected")
	}
	wrong := strings.Replace(value, "/v2/", "/v02/", 1)
	if introductionOriginalMediaURL(&wrong, &hash) != nil {
		t.Fatal("malformed policy accepted")
	}
	mismatch := strings.Repeat("b", 64)
	if introductionOriginalMediaURL(&value, &mismatch) != nil {
		t.Fatal("content hash mismatch accepted")
	}
}
