package grpcserver

import (
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"google.golang.org/protobuf/reflect/protoreflect"
)

func TestLocalAppSessionWireKeepsPrivateAuthorityOutOfMessages(t *testing.T) {
	request := (&runtimev1.OpenLocalAppSessionRequest{}).ProtoReflect().Descriptor()
	if request.Fields().Len() != 0 {
		t.Fatalf("OpenLocalAppSessionRequest must be empty, got %d caller-selectable fields", request.Fields().Len())
	}
	renewRequest := (&runtimev1.RenewLocalAppSessionRequest{}).ProtoReflect().Descriptor()
	if renewRequest.Fields().Len() != 0 {
		t.Fatalf("RenewLocalAppSessionRequest must be empty, got %d caller-selectable fields", renewRequest.Fields().Len())
	}
	rebindRequest := (&runtimev1.RebindLocalAppSessionRequest{}).ProtoReflect().Descriptor()
	if rebindRequest.Fields().Len() != 0 {
		t.Fatalf("RebindLocalAppSessionRequest must be empty, got %d caller-selectable fields", rebindRequest.Fields().Len())
	}

	response := (&runtimev1.OpenLocalAppSessionResponse{}).ProtoReflect().Descriptor()
	for _, forbidden := range []string{
		"local_app_principal_id", "immutable_lineage_id", "local_record_id",
		"permission_id", "permission_state", "permission_decision_id", "session_id", "session_proof",
		"launch_lease", "process_proof", "endpoint", "token", "credential", "subject", "account",
		"snapshot", "generation", "trust_class", "account_generation", "runtime_boot_epoch", "peer_proof",
	} {
		if response.Fields().ByName(protoreflect.Name(forbidden)) != nil {
			t.Fatalf("OpenLocalAppSessionResponse exposes private authority field %q", forbidden)
		}
	}
	for _, required := range []string{"state", "reason_code", "current_user", "current_user_reason_code", "features"} {
		if response.Fields().ByName(protoreflect.Name(required)) == nil {
			t.Fatalf("OpenLocalAppSessionResponse missing typed projection field %q", required)
		}
	}
	if response.Fields().Len() != 5 {
		t.Fatalf("OpenLocalAppSessionResponse fields = %d, want session posture, isolated Current User and App feature availability", response.Fields().Len())
	}
	features := response.Fields().ByName("features").Message().Fields()
	if features.Len() != 4 {
		t.Fatalf("unexpected App feature fields: %v", features)
	}
	for _, name := range []protoreflect.Name{"model_settings", "local_agents", "agent_management", "personal_workspace"} {
		if field := features.ByName(name); field == nil || field.Kind() != protoreflect.BoolKind {
			t.Fatalf("missing boolean %s", name)
		}
	}
	currentUser := (&runtimev1.CurrentUserDisplayProjection{}).ProtoReflect().Descriptor()
	if currentUser.Fields().Len() != 3 {
		t.Fatalf("CurrentUserDisplayProjection fields = %d, want exact handle/display_name/avatar_url", currentUser.Fields().Len())
	}
	for _, required := range []string{"handle", "display_name", "avatar_url"} {
		if currentUser.Fields().ByName(protoreflect.Name(required)) == nil {
			t.Fatalf("CurrentUserDisplayProjection missing %q", required)
		}
	}
}

func TestLocalAppMethodsHaveClosedFinalTransportPosture(t *testing.T) {
	desktopMethods := []string{
		"/nimi.runtime.v1.RuntimeAppService/PrepareInstalledAppLaunch",
		"/nimi.runtime.v1.RuntimeAppService/CompleteAppPackageUninstall",
		"/nimi.runtime.v1.RuntimeAppService/EndInstalledAppRun",
		"/nimi.runtime.v1.RuntimeAppService/GetInstalledAppRunAccess",
		"/nimi.runtime.v1.RuntimeAppService/PrepareLocalAppLaunch",
		"/nimi.runtime.v1.RuntimeAppService/BindLocalAppProcess",
		"/nimi.runtime.v1.RuntimeDevelopmentService/GetDeveloperModeStatus",
		"/nimi.runtime.v1.RuntimeDevelopmentService/SetDeveloperMode",
		"/nimi.runtime.v1.RuntimeDevelopmentService/RegisterLocalDevelopmentProject",
		"/nimi.runtime.v1.RuntimeDevelopmentService/ListLocalDevelopmentRegistrations",
		"/nimi.runtime.v1.RuntimeDevelopmentService/RemoveLocalDevelopmentRegistration",
		"/nimi.runtime.v1.RuntimeDevelopmentService/EndLocalDevelopmentRun",
		"/nimi.runtime.v1.RuntimeDevelopmentService/ConnectLocalDevelopmentWebPeer",
		"/nimi.runtime.v1.RuntimeDevelopmentService/DisconnectLocalDevelopmentWebPeers",
	}
	for _, method := range desktopMethods {
		if role, allowed := protectedDesktopMethodRole(method); !allowed || role != protectedlocal.RoleLocalAppControl {
			t.Fatalf("Desktop local-app method %s role=(%q,%v)", method, role, allowed)
		}
		if _, blocked := publicTransportDenial(method); !blocked {
			t.Fatalf("Desktop local-app method %s is reachable from public transport", method)
		}
		if protectedLocalAppUnaryMethodAllowed(method) || protectedLocalAppStreamMethodAllowed(method) {
			t.Fatalf("Desktop local-app control method %s leaked onto the app-host transport", method)
		}
		if _, leaked := protectedlocal.FirstPartyProfileMethod(protectedlocal.DesktopMachineProductProfileID, method); leaked {
			t.Fatalf("main-only Host Control method %s leaked into the renderer product profile", method)
		}
		if _, leaked := protectedlocal.FirstPartyProfileMethod(protectedlocal.DesktopAccountProductProfileID, method); leaked {
			t.Fatalf("main-only Host Control method %s leaked into the account renderer profile", method)
		}
	}

	assertProtectedLocalAppMethodPolicy(t, protectedOpenLocalAppSessionMethod, protectedlocal.TransportLocalAppBootstrap, protectedlocal.RoleLocalAppProcess)
	for _, method := range []string{
		protectedRenewLocalAppSessionMethod,
		protectedRebindLocalAppSessionMethod,
		protectedPersonaMediaStoreMethod,
		protectedPersonaMediaInspectMethod,
		protectedPersonaMediaAccessMethod,
		protectedPersonaReadinessMethod,
		protectedReadLocalAppStorageJSONMethod,
		protectedWriteLocalAppStorageJSONMethod,
		protectedRemoveLocalAppStorageJSONMethod,
		protectedStatLocalAppAssetMethod,
		protectedListLocalAppAssetsMethod,
		protectedRemoveLocalAppAssetMethod,
		protectedMoveLocalAppAssetMethod,
		protectedRevealLocalAppAssetMethod,
		protectedAdoptLocalAppArtifactMethod,
		protectedDisplayRequestMethod,
		protectedDisplayReceiveMethod,
		protectedOpenConversationMethod,
		protectedSendConversationTurnMethod,
		protectedConversationSnapshotMethod,
		protectedGetSharedAIConfigMethod,
		protectedOverwriteSharedAIConfigMethod,
		protectedAgentManagerSnapshotMethod,
		protectedAutonomySnapshotMethod,
		protectedUpdateAutonomyMethod,
		protectedPresentationSnapshotMethod,
		protectedInspectAgentMemoryMethod,
		protectedCorrectAgentMemoryMethod,
		protectedForgetAgentMemoryMethod,
		protectedSwitchAgentMemoryMethod,
		protectedDeleteAgentMemoryMethod,
	} {
		assertProtectedLocalAppMethodPolicy(t, method, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
		if _, blocked := publicTransportDenial(method); !blocked {
			t.Fatalf("host local-app method %s is reachable from public transport", method)
		}
	}
	if ingress := protectedLocalAppStreamIngress(protectedPresentationAssetMethod); ingress != localappop.IngressAgentPresentationSnapshotGet {
		t.Fatalf("presentation asset stream ingress = %v, want IngressAgentPresentationSnapshotGet", ingress)
	}
	if ingress := protectedLocalAppStreamIngress(protectedCommitPresentationMethod); ingress != localappop.IngressAgentPresentationCommit {
		t.Fatalf("presentation commit stream ingress = %v, want IngressAgentPresentationCommit", ingress)
	}
	assertProtectedLocalAppStreamMethodPolicy(t, protectedSubscribeConversationMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	assertProtectedLocalAppStreamMethodPolicy(t, protectedStreamTextTurnMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	assertProtectedLocalAppStreamMethodPolicy(t, protectedSubscribeScenarioJobMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	assertProtectedLocalAppStreamMethodPolicy(t, protectedWriteLocalAppAssetMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	assertProtectedLocalAppStreamMethodPolicy(t, protectedReadLocalAppAssetMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	assertProtectedLocalAppStreamMethodPolicy(t, protectedPresentationAssetMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	assertProtectedLocalAppStreamMethodPolicy(t, protectedCommitPresentationMethod, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	for _, method := range []string{protectedWriteLocalAppAssetMethod, protectedReadLocalAppAssetMethod, protectedPresentationAssetMethod, protectedCommitPresentationMethod} {
		if _, blocked := publicTransportDenial(method); !blocked {
			t.Fatalf("host local-app stream %s is reachable from public transport", method)
		}
	}
	for _, method := range []string{
		protectedExecuteLocalAppScenarioMethod,
		protectedSubmitScenarioJobMethod,
		protectedGetScenarioJobMethod,
		protectedCancelScenarioJobMethod,
		protectedReadLocalAppArtifactMethod,
		protectedUploadLocalAppArtifactMethod,
		protectedListLocalAppVoiceAssetsMethod,
	} {
		assertProtectedLocalAppMethodPolicy(t, method, protectedlocal.TransportLocalAppHost, protectedlocal.RoleLocalAppSession)
	}
}

func assertProtectedLocalAppStreamMethodPolicy(t testing.TB, method string, transport protectedlocal.TransportClass, role protectedlocal.OriginRole) {
	t.Helper()
	policy, ok := protectedLocalAppStreamMethodPolicies[method]
	if !ok {
		t.Fatalf("missing local-app stream policy for %s", method)
	}
	if policy.transport != transport || policy.role != role {
		t.Fatalf("local-app stream policy for %s = %+v, want transport=%q role=%q", method, policy, transport, role)
	}
}

func assertProtectedLocalAppMethodPolicy(t testing.TB, method string, transport protectedlocal.TransportClass, role protectedlocal.OriginRole) {
	t.Helper()
	policy, ok := protectedLocalAppUnaryMethodPolicies[method]
	if !ok {
		t.Fatalf("missing local-app policy for %s", method)
	}
	if policy.transport != transport || policy.role != role {
		t.Fatalf("local-app policy for %s = %+v, want transport=%q role=%q", method, policy, transport, role)
	}
}

func TestDesktopAgentReferenceLookupIsNotAnOrdinaryAppIngress(t *testing.T) {
	if _, admitted := protectedLocalAppUnaryMethodPolicies[protectedDesktopAgentReferenceResolveMethod]; admitted {
		t.Fatal("Desktop identity input escaped to ordinary App transport")
	}
	if role, admitted := protectedDesktopMethodRole(protectedDesktopAgentReferenceResolveMethod); !admitted || role != protectedlocal.RoleDesktopAccountHost {
		t.Fatalf("Desktop identity lookup role=%v admitted=%v", role, admitted)
	}
	if ingress := protectedLocalAppUnaryIngress(protectedDesktopAgentReferenceResolveMethod, nil); ingress != localappop.IngressAgentReferenceList {
		t.Fatalf("lookup does not use current reference-list authorization: %v", ingress)
	}
}
