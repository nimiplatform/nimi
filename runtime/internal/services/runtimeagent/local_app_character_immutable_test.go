package runtimeagent

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"google.golang.org/protobuf/proto"
)

// An author edits the source and reconnects through a newly admitted App
// session. Neither a new source hash nor additional Realm access permits
// replacing the original snapshot of a partner already on this Runtime.
func TestPersonaReconnectKeepsOriginalSnapshotConversationAndMemory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "runtime-state.json")
	svc, closeService := openSourceMaterializationTransportTestService(t, path)
	defer closeService()
	svc.sourceMaterializationNow = func() time.Time { return realmSourceMaterializationServiceTestNow }
	issuer := newRealmSourceMaterializationServiceTestIssuer(t, "persona-character")
	svc.SetRealmSourceMaterializationIssuer(issuer)
	savedLimits := sourceMaterializationProducerCeilingsV3
	sourceMaterializationProducerCeilingsV3 = loadSourceMaterializationReferenceVectorV3(t, "persona-character").Expectation.PublishedLimits
	t.Cleanup(func() { sourceMaterializationProducerCeilingsV3 = savedLimits })
	first := verifiedPersonaCharacterEdition(t, "immutable-persona", 0, &issuer.vectorPacket)
	source := first.Packet.SourceRef
	ctx := context.Background()
	connect := func(current *Service, seed byte, selected sourceMaterializationCharacterSourceRefV3, request string, create bool) {
		t.Helper()
		decision := localAppReferenceDecision(seed, source.OwnerAccountID)
		decision.AccountGeneration = 1
		decision.ActivatedDomains = "agent.acquire,realm.data"
		gate := discoveryFence{decision: decision}
		current.localAppIngressRevalidator = gate
		admission, err := gate.AuthorizeLocalAppIngress(ctx, localappop.IngressCharacterSourceConnect)
		if err != nil {
			t.Fatal(err)
		}
		response, err := current.ConnectLocalAppCharacterSource(admission, &runtimev1.ConnectLocalAppCharacterSourceRequest{
			SourceRef: sourceMaterializationProtoRefV3(selected), RequestId: request,
		})
		if err != nil || response.GetPartner() == nil || response.GetCreated() != create {
			t.Fatalf("connect %s: %v, created=%v", request, err, response.GetCreated())
		}
	}
	connect(svc, 0x31, source, "initial", true)
	agents, err := svc.ListOwnedActiveLocalAgents(ctx, source.OwnerAccountID)
	if err != nil || len(agents) != 1 {
		t.Fatalf("inventory: %v", err)
	}
	ref := agents[0].LocalAgentID
	before, found, err := svc.realmSourceSnapshotStoreV2.sourceSnapshot(ctx, ref)
	if err != nil || !found {
		t.Fatalf("initial snapshot: %v", err)
	}
	agent, err := svc.agentByID(ref)
	if err != nil {
		t.Fatal(err)
	}
	identity := localAgentIdentity{LocalAgentRef: ref, OwnerUserID: source.OwnerAccountID, RuntimeSourceRef: agent.Agent.RuntimeSourceRef}
	anchor, err := svc.ensureAgentConversation(identity, "chat.one", "chat.one-subject", nil)
	if err != nil {
		t.Fatal(err)
	}
	anchorID := anchor.GetSnapshot().GetAnchor().GetConversationAnchorId()
	svc.chatSurfaceMu.Lock()
	svc.chatAnchors[anchorID].CommittedTranscript = testPublicChatCommittedTranscript([2]string{"Keep this note.", "I kept it."})
	saveErr := svc.persistPublicChatSurfaceStateLocked(anchorID)
	svc.chatSurfaceMu.Unlock()
	if saveErr != nil {
		t.Fatal(saveErr)
	}
	seedCognitionMemoryForTerminationTest(t, svc, ref, "I prefer keeping the tape noise intact.")
	memory, err := svc.cognitionMemoryStore.BindingForAgent(ctx, ref)
	if err != nil {
		t.Fatal(err)
	}
	baseline, err := svc.cognitionMemoryFacade.Inspect(ctx, cognitionmemory.InspectIntent{LocalAgentRef: ref})
	if err != nil || len(baseline.Items) != 1 {
		t.Fatalf("missing initial memory: %v", err)
	}
	later := verifiedPersonaCharacterEdition(t, "immutable-persona", 1, &issuer.vectorPacket)
	revised := later.Packet.SourceRef
	if revised.SourceHash == source.SourceHash || reflect.DeepEqual(first.Packet.SemanticPayload.CanonicalSource.LorebookDeclaration.Speaking, later.Packet.SemanticPayload.CanonicalSource.LorebookDeclaration.Speaking) {
		t.Fatal("fixture must represent a new authored edition")
	}
	check := func(current *Service, seed byte, request string) {
		t.Helper()
		connect(current, seed, revised, request, false)
		records, err := current.ListOwnedActiveLocalAgents(ctx, source.OwnerAccountID)
		if err != nil || len(records) != 1 || records[0].LocalAgentID != ref {
			t.Fatal("changed partner inventory")
		}
		entry, err := current.agentByID(ref)
		if err != nil || entry.Agent.RuntimeSourceRef != identity.RuntimeSourceRef || !proto.Equal(entry.Agent.GetSourceContextStatus().GetSourceRef(), sourceMaterializationProtoRefV3(source)) {
			t.Fatal("replaced original source identity")
		}
		after, found, err := current.realmSourceSnapshotStoreV2.sourceSnapshot(ctx, ref)
		if err != nil || !found || !reflect.DeepEqual(before, after) || current.turnSourceViews[ref].SnapshotHash != before.SnapshotHash {
			t.Fatalf("replaced source snapshot or active turn view: %v", err)
		}
		other, err := current.ensureAgentConversation(identity, "chat.two", "chat.two-subject", nil)
		if err != nil || other.GetSnapshot().GetAnchor().GetConversationAnchorId() != anchorID {
			t.Fatalf("changed conversation: %v", err)
		}
		decision := localAppReferenceDecision(seed, source.OwnerAccountID)
		history, err := current.readConversationWindow(ctx, localAppAgentIdentity{identity: identity, decision: decision}, anchorID, "")
		if err != nil || len(history.anchor.CommittedTranscript) != 1 || history.anchor.CommittedTranscript[0].AssistantText != "I kept it." {
			t.Fatalf("lost committed turn: %v", err)
		}
		binding, err := current.cognitionMemoryStore.BindingForAgent(ctx, ref)
		if err != nil || !reflect.DeepEqual(memory, binding) {
			t.Fatal("changed memory binding")
		}
		memories, err := current.cognitionMemoryFacade.Inspect(ctx, cognitionmemory.InspectIntent{LocalAgentRef: ref})
		if err != nil || !reflect.DeepEqual(memories.Items, baseline.Items) || memories.Enabled != baseline.Enabled {
			t.Fatalf("lost existing memory: %v", err)
		}
		assertRealmSourceMaterializationIssuerCalls(t, issuer, 1, 1, 0)
	}
	check(svc, 0x32, "author-edited")
	closeService()
	reopened, end := openSourceMaterializationTransportTestService(t, path)
	defer end()
	reopened.SetRealmSourceMaterializationIssuer(issuer)
	check(reopened, 0x33, "reconnected")
}
