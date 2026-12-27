package localappop

import (
	"errors"
	"reflect"
	"testing"
)

func TestFeatureAvailabilityKeepsPartnerAndModelAccessIndependent(t *testing.T) {
	for _, tc := range []struct {
		domains                              []string
		models, localAgents, agentManagement bool
	}{
		{[]string{"app.activity", "realm.data"}, false, false, false},
		{[]string{"agent.configure"}, false, false, true},
		{[]string{"agent.local", "agent.configure"}, false, true, true},
		{[]string{"runtime.consume", "agent.local"}, true, true, false},
	} {
		got := FeatureAvailability(tc.domains)
		if got.ModelSettings != tc.models || got.LocalAgents != tc.localAgents || got.AgentManagement != tc.agentManagement {
			t.Errorf("unexpected display projection for %v: %v", tc.domains, got)
		}
	}
}

func TestCanonicalAppOperationContractIsExactUniqueAndExplicit(t *testing.T) {
	if err := validateContractRows(canonicalAppOperationContract[:]); err != nil {
		t.Fatal(err)
	}
	type expectedRow struct {
		id     string
		class  AuthorityClass
		domain Domain
	}
	got := make([]expectedRow, 0, len(canonicalAppOperationContract))
	for _, row := range canonicalAppOperationContract {
		got = append(got, expectedRow{id: row.id, class: row.class, domain: row.domain})
	}
	want := []expectedRow{
		{id: "runtime.agent.work.reference.list", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.start", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.get", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.status.get", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.tool-calls.list", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.tool-result.submit", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.cancel", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.agent.work.events.subscribe", class: AuthorityClassAppAccess, domain: "agent.work"},
		{id: "runtime.integration.catalog.list", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.connection.list", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.call.invoke", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.snapshots.subscribe", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.call.get", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.call.list", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.call.cancel", class: AuthorityClassAppAccess, domain: "integration.consume"},
		{id: "runtime.integration.provider.register", class: AuthorityClassAppAccess, domain: "integration.provide"},
		{id: "runtime.integration.provider.unregister", class: AuthorityClassAppAccess, domain: "integration.provide"},
		{id: "runtime.integration.provider.poll", class: AuthorityClassAppAccess, domain: "integration.provide"},
		{id: "runtime.integration.provider.complete", class: AuthorityClassAppAccess, domain: "integration.provide"},
		{id: "runtime.integration.management.get", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.connection.put", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.connection.remove", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.permission.set", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.connection.setup.start", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.connection.setup.get", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.connection.setup.submit", class: AuthorityClassAppAccess, domain: "integration.manage"},
		{id: "runtime.integration.connection.setup.cancel", class: AuthorityClassAppAccess, domain: "integration.manage"},

		{id: "runtime.app-storage.json.read", class: AuthorityClassBase},
		{id: "runtime.app-storage.json.write", class: AuthorityClassBase},
		{id: "runtime.app-storage.json.remove", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.stat", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.list", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.write", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.read", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.remove", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.move", class: AuthorityClassBase},
		{id: "runtime.app-storage.asset.reveal", class: AuthorityClassBase},
		{id: "runtime.ai.artifact.adopt-to-app-storage", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.app-config.get", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.app-config.overwrite", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.app-config.options.list", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.app-config.seed-from-account-default", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.app-config.slot.delete", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "realm.world-core.list", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-core.create", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-core.creation-eligibility.get", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-core.get", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-core.replace", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-character.list", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-character.get", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-character.create", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-character.replace", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-entity.list", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-entity.get", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-entity.create", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-relationship.list", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.world-relationship.get", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-character.list-owned", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-character.get-owned", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-character.create", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-character.replace", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-media.store", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-media.inspect", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-media.access", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-character.readiness", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "realm.persona-character.delete", class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: AppOperationIDRealmChatList, class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: AppOperationIDRealmRealtimeChannelOpen, class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: AppOperationIDRealmRealtimeEventsSubscribe, class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: AppOperationIDRealmRealtimeEventsAck, class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: AppOperationIDRealmRealtimeSubscriptionClose, class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: AppOperationIDRealmRealtimeChannelClose, class: AuthorityClassAppAccess, domain: "realm.data"},
		{id: "runtime.ai.text-turn.stream", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.scenario.execute", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.scenario-job.submit", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.scenario-job.get", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.scenario-job.subscribe", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.scenario-job.cancel", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.artifact.read", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.artifact.upload", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.artifact.upload-stream", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.voice-assets.list", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: "runtime.ai.voice-assets.delete", class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAIRealtimeOpen, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAIRealtimeInputAppend, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAIRealtimeOwnerControlSubmit, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAIRealtimeEventsRead, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAIRealtimeOutputInterrupt, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAIRealtimeClose, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVideoSessionOpen, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVisualSessionOpen, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVisualSessionAppend, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVisualSessionInterrupt, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVisualSessionClose, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVisualSessionEventsRead, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVideoSessionFrameSubmit, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVideoSessionResultRead, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDVideoSessionClose, class: AuthorityClassAppAccess, domain: "runtime.consume"},
		{id: AppOperationIDAgentRealtimeOpen, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentRealtimeInputAppend, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentRealtimeEventsSubscribe, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentRealtimeStatusGet, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentRealtimeOutputInterrupt, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentRealtimeClose, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.introduction.get", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.reference.list", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.personal.readiness.get", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.personal.pin.set", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.character-source.list", class: AuthorityClassAppAccess, domain: "agent.acquire"},
		{id: "runtime.agent.character-source.connect", class: AuthorityClassAppAccess, domain: "agent.acquire"},
		{id: "runtime.agent.conversation.open", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.conversation.turn.send", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.conversation.turn.interrupt", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.conversation.events.subscribe", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.conversation.snapshot.get", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.conversation.message.read", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.conversation.follow-up.cancel", class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDConversationAttachmentUpload, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDConversationArtifactRead, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDConversationVoiceTranscribe, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDConversationVoiceRender, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentDisplayRequest, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentDisplayReceive, class: AuthorityClassAppAccess, domain: "agent.embodiment"},
		{id: AppOperationIDAgentEmbodimentSnapshotGet, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentEmbodimentEventsSubscribe, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: "runtime.agent.manager.snapshot.get", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.ai-config.get", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.ai-config.overwrite", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.ai-config.options.list", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.autonomy.snapshot.get", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.autonomy.update", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.conversation-context.update", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.presentation.snapshot.get", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.presentation.commit", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.memory.inspect", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.memory.correct", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.memory.forget", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.memory.switch", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.memory.delete", class: AuthorityClassAppAccess, domain: "agent.configure"},
		{id: "runtime.agent.life.snapshot.get", class: AuthorityClassAppAccess, domain: "agent.life.read"},
		{id: "runtime.agent.life.settings.update", class: AuthorityClassAppAccess, domain: "agent.life.manage"},
		{id: AppOperationIDAppActivityPut, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAppActivityList, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAppActivitySubscribe, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAppActivityMarkRead, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAppActivityOpen, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAppActivityOpenRequestSubscribe, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAppActivityOpenRequestComplete, class: AuthorityClassAppAccess, domain: "app.activity"},
		{id: AppOperationIDAgentSessionHandoffReceiverGet, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionRouteSubmit, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionSplitRedirect, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionSubmissionLookup, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionAttachmentUpload, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionAttachmentRead, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentBodyPCAttachmentRead, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentSessionGet, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionList, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionUpdate, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionDelete, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionOverviewWatch, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionBrainEventsSubscribe, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentSessionBrainTurnStop, class: AuthorityClassAppAccess, domain: "agent.local"},
		{id: AppOperationIDAgentBodyPCRegister, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCHeartbeat, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCUnregister, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCOutboxSubscribe, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCOutboxAck, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCSideEffectAuthorize, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCStepStream, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyPCProjectionReport, class: AuthorityClassAppAccess, domain: "agent.body.pc"},
		{id: AppOperationIDAgentBodyAppRegister, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppHeartbeat, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppUnregister, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppOutboxSubscribe, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppOutboxAck, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppSideEffectAuthorize, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppStepStream, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDAgentBodyAppProjectionReport, class: AuthorityClassAppAccess, domain: "agent.body.app"},
		{id: AppOperationIDRemoteAppTunnelServe, class: AuthorityClassAppAccess, domain: "remote.tunnel"},
		{id: AppOperationIDRemoteAppTunnelStatusGet, class: AuthorityClassAppAccess, domain: "remote.tunnel"},
		{id: AppOperationIDRemoteAppWakeRequest, class: AuthorityClassAppAccess, domain: "remote.tunnel"},
	}
	for _, domain := range []string{"agent.session.manage", "agent.personal", "agent.companion", "agent.body.pc", "agent.body.app", "remote.tunnel"} {
		if !IsSupportedDomain(domain) {
			t.Fatalf("expected closed static domain %q to be supported", domain)
		}
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("canonical App operation map = %#v, want %#v", got, want)
	}

	duplicate := append([]contractRow(nil), canonicalAppOperationContract[:]...)
	duplicate[1].id = duplicate[0].id
	if !errors.Is(validateContractRows(duplicate), ErrContractInvalid) {
		t.Fatal("duplicate AppOperationId was accepted")
	}
	unclassified := append([]contractRow(nil), canonicalAppOperationContract[:]...)
	unclassified[0].class = AuthorityClassUnknown
	if !errors.Is(validateContractRows(unclassified), ErrContractInvalid) {
		t.Fatal("unclassified row was accepted")
	}
}

func TestCanonicalContractRejectsUnknownWithoutDefaultBase(t *testing.T) {
	if _, err := ClassifyIngress(Ingress(255)); !errors.Is(err, ErrOperationUnknown) {
		t.Fatalf("unknown ingress error = %v", err)
	}
	if _, err := ClassifyOperation(Operation(255)); !errors.Is(err, ErrOperationUnknown) {
		t.Fatalf("unknown operation error = %v", err)
	}
}

func TestPresentEmptySnapshotDiffersFromMissingSnapshot(t *testing.T) {
	binding := testSnapshotBinding()
	empty, err := NewEffectiveAppAccessSnapshot(binding, nil)
	if err != nil {
		t.Fatal(err)
	}
	current := CurrentBinding(binding)
	if _, err := Admit(AdmissionInput{Ingress: IngressStorageJSONRead, Snapshot: empty, Current: current}); err != nil {
		t.Fatalf("Base operation with present empty snapshot: %v", err)
	}
	if _, err := Admit(AdmissionInput{Ingress: IngressRealmWorldCoreList, Snapshot: empty, Current: current}); !errors.Is(err, ErrDomainUncovered) {
		t.Fatalf("AppAccess operation with empty snapshot error = %v", err)
	}
	if _, err := Admit(AdmissionInput{Ingress: IngressStorageJSONRead, Current: current}); !errors.Is(err, ErrSnapshotMissing) {
		t.Fatalf("missing snapshot error = %v", err)
	}
}

func TestSnapshotRejectsDeclarationAccountAndRuntimeGenerationChanges(t *testing.T) {
	binding := testSnapshotBinding()
	snapshot, err := NewEffectiveAppAccessSnapshot(binding, []string{"realm.data"})
	if err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*CurrentBinding){
		"declaration": func(current *CurrentBinding) { current.DeclarationGeneration++ },
		"account":     func(current *CurrentBinding) { current.AccountGeneration++ },
		"runtime":     func(current *CurrentBinding) { current.RuntimeGeneration++ },
	} {
		t.Run(name, func(t *testing.T) {
			current := CurrentBinding(binding)
			mutate(&current)
			if _, err := Admit(AdmissionInput{Ingress: IngressRealmWorldCoreList, Snapshot: snapshot, Current: current}); !errors.Is(err, ErrSnapshotStale) {
				t.Fatalf("stale generation error = %v", err)
			}
		})
	}
}

func TestAdmissionRejectsEveryCallerAssertion(t *testing.T) {
	binding := testSnapshotBinding()
	snapshot, err := NewEffectiveAppAccessSnapshot(binding, nil)
	if err != nil {
		t.Fatal(err)
	}
	assertions := []CallerAssertions{
		{AppOperationID: "forged"},
		{AppAccessDomainID: "forged"},
		{Classification: "base"},
		{RegisteredSubject: "forged"},
		{RegistrationHandle: "forged"},
		{AccountID: "forged"},
		{SessionID: "forged"},
		{SnapshotID: "forged"},
		{Credential: "forged"},
		{PeerProof: "forged"},
		{Generation: 1},
	}
	for index, assertion := range assertions {
		_, err := Admit(AdmissionInput{
			Ingress: IngressStorageJSONRead, Snapshot: snapshot,
			Current: CurrentBinding(binding), CallerAssertions: assertion,
		})
		if !errors.Is(err, ErrCallerAssertion) {
			t.Fatalf("assertion %d error = %v", index, err)
		}
	}
}

func TestCanonicalContractLookupsAllocateZeroAfterInit(t *testing.T) {
	if _, err := ClassifyIngress(IngressStorageJSONRead); err != nil {
		t.Fatal(err)
	}
	if _, err := ClassifyOperation(OperationStorageJSONRead); err != nil {
		t.Fatal(err)
	}
	if !IsSupportedDomain("realm.data") {
		t.Fatal("expected realm.data to be supported")
	}
	if allocs := testing.AllocsPerRun(100, func() {
		if _, err := ClassifyIngress(IngressRemoteAppTunnelServe); err != nil {
			t.Fatal(err)
		}
		if _, err := ClassifyOperation(OperationRemoteAppTunnelServe); err != nil {
			t.Fatal(err)
		}
		if !IsSupportedDomain("remote.tunnel") {
			t.Fatal("expected remote.tunnel to be supported")
		}
	}); allocs != 0 {
		t.Fatalf("expected 0 allocations per lookup after init, got %v", allocs)
	}
}

func testSnapshotBinding() SnapshotBinding {
	var launch [32]byte
	launch[0] = 1
	return SnapshotBinding{
		LaunchCorrelation: launch, RegistrationHandle: "registration-1", RegisteredAppSubject: "subject-1",
		SourceGeneration: 1, DeclarationGeneration: 1, AccountID: "account-1",
		AccountGeneration: 1, RuntimeGeneration: 1,
	}
}
