package app

import (
	"bytes"
	"context"
	"errors"
	"io"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

func TestInstalledConnectionTrustPreservesPackageSource(t *testing.T) {
	for _, test := range []struct {
		connection protectedlocal.LocalAppTrustClass
		source     localappkernel.SourceClass
		auth       accountservice.LocalAppTrustClass
	}{
		{protectedlocal.LocalAppTrustBuiltIn, localappkernel.SourceClassVerified, accountservice.LocalAppTrustClassBuiltIn},
		{protectedlocal.LocalAppTrustVerified, localappkernel.SourceClassVerified, accountservice.LocalAppTrustClassVerified},
		{protectedlocal.LocalAppTrustUserImported, localappkernel.SourceClassUserImported, accountservice.LocalAppTrustClassUserImported},
	} {
		source, sourceOK := installedSourceClass(test.connection)
		auth, authOK := authorizationTrustClass(test.connection)
		if !sourceOK || !authOK || source != test.source || auth != test.auth {
			t.Fatalf("trust %q mapped to source=%q/%v auth=%q/%v", test.connection, source, sourceOK, auth, authOK)
		}
	}
}

func TestInstalledPackageTrustComesFromCommittedSource(t *testing.T) {
	for _, source := range []localappkernel.SourceClass{localappkernel.SourceClassVerified, localappkernel.SourceClassUserImported} {
		trust, ok := installedPackageTrustClass(source)
		roundTrip, sourceOK := installedSourceClass(trust)
		if !ok || !sourceOK || roundTrip != source {
			t.Fatalf("installed source %q did not survive launch trust mapping", source)
		}
	}
	for _, source := range []localappkernel.SourceClass{"", localappkernel.SourceClassLocalDevelopment} {
		if _, ok := installedPackageTrustClass(source); ok {
			t.Fatalf("non-installed source %q admitted", source)
		}
	}
}

func TestLocalAppSessionInvalidationAndSameHostRebind(t *testing.T) {
	for _, kind := range []string{"declaration", "source", "account"} {
		t.Run(kind, func(t *testing.T) {
			f := newLocalAppSessionFixture(t, nil)
			if _, err := f.service.OpenLocalAppSessionProjection(f.context); err != nil {
				t.Fatal(err)
			}
			first, _ := f.connection.Session()
			admitted, err := f.service.AuthorizeLocalAppIngress(f.context, localappop.IngressStorageJSONRead)
			if err != nil {
				t.Fatal(err)
			}
			switch kind {
			case "declaration":
				f.registrationInput.RawDeclaration = []string{"realm.data"}
				if _, err := f.kernel.Registrations().RegisterDevelopment(f.context, f.registrationInput); err != nil {
					t.Fatal(err)
				}
			case "source":
				f.registrationInput.HostExecutableDigest = "host-digest-2"
				if _, err := f.kernel.Registrations().RegisterDevelopment(f.context, f.registrationInput); err != nil {
					t.Fatal(err)
				}
			case "account":
				f.account.replace("account-2", "realm-2")
			}
			if _, err := f.service.RenewLocalAppSessionProjection(f.context); err == nil {
				t.Fatal("renewal silently replaced an invalidated scope")
			}
			current, _ := f.connection.Session()
			if current != first || !f.connection.Live() || f.connection.Process().PID != f.process.PID {
				t.Fatal("rejected renewal changed the session or terminated the Host")
			}
			select {
			case <-admitted.Done():
			case <-time.After(time.Second):
				t.Fatal("old admitted scope remained active")
			}
			if _, err := f.service.OpenLocalAppSessionProjection(f.context); err == nil {
				t.Fatal("old bound connection was bootstrapped again")
			}
		})
	}
}

func TestLocalAppSessionRenewalPreservesPreviouslyAuthorizedStreamContext(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	authorized, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, localappop.IngressStorageJSONRead)
	if err != nil {
		t.Fatal(err)
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
	if !ok || decision.SessionInvalidated == nil {
		t.Fatal("authorized context has no technical-session invalidation fence")
	}
	before, _ := fixture.connection.Session()
	cleaned := false
	if !fixture.connection.BindSessionResource(before, "agent:realtime", func() { cleaned = true }) {
		t.Fatal("bind active realtime resource")
	}
	if _, err := fixture.service.RenewLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	select {
	case <-authorized.Done():
		t.Fatal("routine renewal canceled a currently admitted stream")
	default:
	}
	select {
	case <-decision.SessionInvalidated:
		t.Fatal("routine renewal closed the live technical-session fence")
	default:
	}
	after, _ := fixture.connection.Session()
	if after != before || cleaned || !fixture.connection.SessionOwnsResource(after, "agent:realtime") {
		t.Fatal("routine renewal replaced the live session or removed its realtime resource")
	}
	fixture.connection.Revoke()
	select {
	case <-authorized.Done():
	case <-time.After(time.Second):
		t.Fatal("connection loss no longer cancels a renewed stream")
	}
	if !cleaned {
		t.Fatal("connection loss did not clean the renewed resource")
	}
}

func TestLocalAppSessionReauthorizationReusesLiveStreamCancellation(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	const ingress = localappop.IngressStorageJSONRead
	stream, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, ingress)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fixture.service.RenewLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for range 32 {
		current, err := fixture.service.AuthorizeLocalAppIngress(stream, ingress)
		if err != nil {
			t.Fatal(err)
		}
		if current.Done() != stream.Done() {
			t.Fatal("checking the same live stream installed another session listener")
		}
	}
	work, err := fixture.service.AuthorizeLocalAppIngress(context.WithoutCancel(stream), ingress)
	if err != nil {
		t.Fatal(err)
	}
	if work.Done() == nil || work.Done() == stream.Done() {
		t.Fatal("detached work did not get its own session cancellation")
	}
	handle, _ := fixture.connection.Session()
	fixture.connection.InvalidateSession(handle)
	select {
	case <-stream.Done():
	case <-time.After(time.Second):
		t.Fatal("stream was not cancelled on session invalidation")
	}
	select {
	case <-work.Done():
	case <-time.After(time.Second):
		t.Fatal("detached work was not cancelled on session invalidation")
	}
	if _, err := fixture.service.AuthorizeLocalAppIngress(stream, ingress); err == nil {
		t.Fatal("stream reauthorized after invalidation")
	}
}

func TestLocalAppSessionRenewalUsesCurrentExpiryAndStillExpires(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	fixture.service.now = time.Now
	fixture.service.localAppSessionTTL = 2 * time.Second
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	authorized, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, localappop.IngressStorageJSONRead)
	if err != nil {
		t.Fatal(err)
	}
	fixture.service.localAppSessionMu.RLock()
	firstExpiry := fixture.service.localAppSessions[fixture.connection].expiresAt
	fixture.service.localAppSessionMu.RUnlock()
	time.Sleep(time.Until(firstExpiry.Add(-time.Second)))
	if _, err := fixture.service.RenewLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Until(firstExpiry.Add(100 * time.Millisecond)))
	select {
	case <-authorized.Done():
		t.Fatal("the old expiry timer canceled a renewed session")
	default:
	}
	select {
	case <-authorized.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("a session without further renewal did not expire")
	}
	expiredHandle, _ := fixture.connection.Session()
	if _, err := fixture.service.RenewLocalAppSessionProjection(fixture.context); err == nil {
		t.Fatal("renewal replaced an expired scope")
	}
	after, _ := fixture.connection.Session()
	if after != expiredHandle {
		t.Fatal("rejected renewal rotated the expired session")
	}
	select {
	case <-authorized.Done():
	default:
		t.Fatal("fresh binding revived the expired stream")
	}
}

type modeSwitchingAccount struct {
	*localAppSessionTestAccount
	switchMode func()
}

func (a modeSwitchingAccount) CurrentUserDisplay(ctx context.Context) (accountservice.CurrentUserDisplay, error) {
	a.switchMode()
	return a.localAppSessionTestAccount.CurrentUserDisplay(ctx)
}

func TestFirstDevelopmentSessionCannotOutliveModeChangeDuringAccountRead(t *testing.T) {
	f, _, _ := runAccessFixture(t)
	switched := false
	WithRuntimeAccountProjectionProvider(modeSwitchingAccount{f.account, func() {
		switched = true
		for _, enabled := range []bool{false, true} {
			if _, err := f.store.SetDeveloperMode(f.context, enabled); err != nil {
				t.Fatal(err)
			}
		}
	}})(f.service)
	if _, err := f.service.OpenLocalAppSessionProjection(f.context); err == nil || !switched {
		t.Fatalf("first session across mode change: switched=%v err=%v", switched, err)
	}
	if _, bound := f.connection.Session(); bound {
		t.Fatal("stale launch bound a first session")
	}
}

func TestLocalAppSessionSameHostRebindAcrossConsecutiveRuntimeLosses(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatalf("open protected session: %v", err)
	}
	for loss := 1; loss <= 2; loss++ {
		// Runtime loss: the replacement Runtime shares only the durable
		// registration kernel and the account; every in-memory session is gone.
		restarted := New(nil,
			WithRuntimeAccountProjectionProvider(fixture.account),
			WithLocalDevelopmentAuthority(fixture.store, nil, nil, nil),
			WithLocalAppKernel(fixture.kernel),
			WithLocalAppSessionRuntime(bytes.NewReader(sessionTestEntropy()), time.Minute),
		)
		// Same-Host rebind: the supervisor prepared a fresh one-shot launch for
		// the still-running verified Host process.
		launchID := localAppSessionTestIdentifier(0x50 + byte(loss))
		fixture.store.launches[launchID] = localDevelopmentLaunchTicket{
			LaunchID: launchID, RegistrationHandle: fixture.registrationHandle,
			Process: fixture.process, ExpiresAt: fixture.now.Add(time.Minute),
			BindDeadline: fixture.now.Add(time.Minute),
		}
		liveness := &localAppSessionTestLiveness{revoked: make(chan struct{})}
		connection, err := protectedlocal.EstablishLocalAppConnection(context.Background(), localAppSessionTestVerifier{peer: protectedlocal.VerifiedLocalAppLaunchPeer{
			LaunchID: launchID, Process: fixture.process, RuntimeBootEpoch: localAppSessionTestIdentifier(0x60 + byte(loss)),
			ProcessLiveness: liveness, TrustClass: protectedlocal.LocalAppTrustLocalDevelopment,
		}})
		if err != nil {
			t.Fatal(err)
		}
		connectionCtx := protectedlocal.ContextWithLocalAppConnection(context.Background(), connection)
		if _, err := restarted.OpenLocalAppSessionProjection(connectionCtx); err != nil {
			t.Fatalf("same-Host rebind after Runtime loss %d: %v", loss, err)
		}
		if err := restarted.AdmitLocalAppIngress(connectionCtx, localappop.IngressStorageJSONRead); err != nil {
			t.Fatalf("admission after Runtime loss %d: %v", loss, err)
		}
		if !connection.Live() || connection.Process().PID != fixture.process.PID {
			t.Fatalf("Runtime loss %d replaced the verified Host", loss)
		}
		connection.Revoke()
	}
}

func TestLocalAppSessionSignedOutFailsTypedWithoutBindingAccessSession(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	fixture.account.signOut()

	_, err := fixture.service.OpenLocalAppSessionProjection(fixture.context)
	assertLocalAppReason(t, err, runtimev1.ReasonCode_AUTH_TOKEN_INVALID)
	if _, bound := fixture.connection.Session(); bound {
		t.Fatal("signed-out Runtime must not bind a private App Access session")
	}
	if !fixture.connection.Live() {
		t.Fatal("signed-out account must not revoke the verified Host connection")
	}
}

func TestLocalAppSessionCurrentUserProjectionAndFailureIsolation(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	projection, err := fixture.service.OpenLocalAppSessionProjection(fixture.context)
	if err != nil {
		t.Fatal(err)
	}
	if projection.CurrentUser == nil || projection.CurrentUser.GetHandle() != "tester" ||
		projection.CurrentUser.GetDisplayName() != "Tester" || projection.CurrentUser.GetAvatarUrl() != "https://cdn.example/avatar.png" ||
		projection.CurrentUserReasonCode != runtimev1.ReasonCode_ACTION_EXECUTED {
		t.Fatalf("Current User projection = %+v", projection)
	}

	failure := newLocalAppSessionFixture(t, nil)
	failure.account.currentUserErr = errors.New("owner unavailable")
	projection, err = failure.service.OpenLocalAppSessionProjection(failure.context)
	if err != nil {
		t.Fatalf("display failure must not fail App session: %v", err)
	}
	if projection.CurrentUser != nil || projection.CurrentUserReasonCode != runtimev1.ReasonCode_CURRENT_USER_DISPLAY_UNAVAILABLE {
		t.Fatalf("isolated Current User failure = %+v", projection)
	}
	if err := failure.service.AdmitLocalAppIngress(failure.context, localappop.IngressStorageJSONRead); err != nil {
		t.Fatalf("Base access after Current User failure: %v", err)
	}
}

func TestLocalAppSessionWorldCreatorOwnerHandoffRequiresRealmData(t *testing.T) {
	granted := newLocalAppSessionFixture(t, []string{"realm.data"})
	uncovered := newLocalAppSessionFixture(t, nil)
	for _, fixture := range []localAppSessionFixture{granted, uncovered} {
		if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
			t.Fatal(err)
		}
	}
	for _, ingress := range []localappop.Ingress{
		localappop.IngressRealmWorldCreationEligibilityGet,
		localappop.IngressRealmWorldCoreGet, localappop.IngressRealmWorldCoreReplace,
		localappop.IngressRealmWorldCharacterList, localappop.IngressRealmWorldCharacterGet,
		localappop.IngressRealmWorldCharacterCreate, localappop.IngressRealmWorldCharacterReplace,
		localappop.IngressRealmWorldEntityList, localappop.IngressRealmWorldEntityGet,
		localappop.IngressRealmWorldEntityCreate, localappop.IngressRealmWorldRelationshipList,
		localappop.IngressRealmWorldRelationshipGet,
	} {
		authorized, err := granted.service.AuthorizeLocalAppIngress(granted.context, ingress)
		if err != nil {
			t.Fatalf("world creator ingress %v: %v", ingress, err)
		}
		classification, err := localappop.ClassifyIngress(ingress)
		if err != nil {
			t.Fatal(err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
		if !ok || decision.Operation != classification.Operation || decision.AuthorityClass != localappop.AuthorityClassAppAccess || decision.OperationCapability != "realm.data" || decision.AccountID != "account-1" {
			t.Fatalf("invalid world creator handoff: %+v", decision)
		}
		assertLocalAppReason(t, uncovered.service.AdmitLocalAppIngress(uncovered.context, ingress), runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
}

func TestLocalAppSessionOwnerHandoffContainsOnlyRuntimeDerivedAdmission(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, []string{"realm.data", "runtime.consume", "agent.local", "agent.configure"})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for ingress, want := range map[localappop.Ingress]struct {
		operation  accountservice.LocalAppOperation
		class      localappop.AuthorityClass
		capability string
	}{
		localappop.IngressStorageJSONWrite: {
			operation: accountservice.LocalAppOperationStorageJSONWrite,
			class:     localappop.AuthorityClassBase, capability: "app.private_storage",
		},
		localappop.IngressAppAIConfigGet: {
			operation: accountservice.LocalAppOperationAppAIConfigRead,
			class:     localappop.AuthorityClassAppAccess, capability: "runtime.consume",
		},
		localappop.IngressAppAIConfigOverwrite: {
			operation: accountservice.LocalAppOperationAppAIConfigOverwrite,
			class:     localappop.AuthorityClassAppAccess, capability: "runtime.consume",
		},
		localappop.IngressAppAIConfigOptionsList: {
			operation: accountservice.LocalAppOperationAppAIConfigOptionsList,
			class:     localappop.AuthorityClassAppAccess, capability: "runtime.consume",
		},
		localappop.IngressRealmWorldCoreList: {
			operation: accountservice.LocalAppOperationRealmWorldCoreList,
			class:     localappop.AuthorityClassAppAccess, capability: "realm.world-core.list",
		},
		localappop.IngressRealmPersonaCharacterReplace: {
			operation: accountservice.LocalAppOperationPersonaReplace,
			class:     localappop.AuthorityClassAppAccess, capability: localappop.AppOperationIDPersonaReplace,
		},
		localappop.IngressRealmPersonaCharacterDelete: {
			operation: accountservice.LocalAppOperationPersonaDelete,
			class:     localappop.AuthorityClassAppAccess, capability: localappop.AppOperationIDPersonaDelete,
		},
		localappop.IngressConversationOpen: {
			operation: accountservice.LocalAppOperationOpenConversation,
			class:     localappop.AuthorityClassAppAccess, capability: "agent.local",
		},
		localappop.IngressConversationFollowUpCancel: {operation: accountservice.LocalAppOperationConversationFollowUpCancel, class: localappop.AuthorityClassAppAccess, capability: "agent.local"},
		localappop.IngressAgentRealtimeOpen: {
			operation: accountservice.LocalAppOperationAgentRealtimeOpen,
			class:     localappop.AuthorityClassAppAccess, capability: "agent.local",
		},
		localappop.IngressAgentAIConfigGet: {
			operation: accountservice.LocalAppOperationSharedAIConfigGet,
			class:     localappop.AuthorityClassAppAccess, capability: "agent.configure",
		},
	} {
		authorized, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, ingress)
		if err != nil {
			t.Fatalf("authorize %v: %v", ingress, err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
		if !ok || decision.Operation != want.operation || decision.AuthorityClass != want.class ||
			decision.OperationCapability != want.capability || decision.RegisteredAppSubject != fixture.registration.RegisteredAppSubject ||
			decision.AccountID != "account-1" || decision.RegistrationHandle == (protectedlocal.Identifier{}) {
			t.Fatalf("owner handoff for %v = %+v", ingress, decision)
		}
	}
}

func TestLocalAppSessionSnapshotMissingFailsClosed(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, []string{"realm.data"})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	fixture.service.localAppSessionMu.Lock()
	session := fixture.service.localAppSessions[fixture.connection]
	session.snapshot = nil
	fixture.service.localAppSessions[fixture.connection] = session
	fixture.service.localAppSessionMu.Unlock()
	assertLocalAppReason(t, fixture.service.AdmitLocalAppIngress(fixture.context, localappop.IngressStorageJSONRead), runtimev1.ReasonCode_LOCAL_APP_SNAPSHOT_UNAVAILABLE)
}

func TestLocalAppSessionAgentConfigureRequiresIndependentDeclarationDomain(t *testing.T) {
	localOnly := newLocalAppSessionFixture(t, []string{"agent.local"})
	if _, err := localOnly.service.OpenLocalAppSessionProjection(localOnly.context); err != nil {
		t.Fatal(err)
	}
	if err := localOnly.service.AdmitLocalAppIngress(localOnly.context, localappop.IngressConversationOpen); err != nil {
		t.Fatalf("agent.local conversation admission: %v", err)
	}
	agentConfigureIngresses := []localappop.Ingress{
		localappop.IngressAgentManagerSnapshotGet,
		localappop.IngressAgentAIConfigGet,
		localappop.IngressAgentAIConfigOverwrite,
		localappop.IngressAgentAIConfigOptionsList,
		localappop.IngressAgentAutonomySnapshotGet,
		localappop.IngressAgentAutonomyUpdate,
		localappop.IngressAgentConversationContextUpdate,
		localappop.IngressAgentPresentationSnapshotGet,
		localappop.IngressAgentPresentationCommit,
		localappop.IngressAgentMemoryInspect,
		localappop.IngressAgentMemoryCorrect,
		localappop.IngressAgentMemoryForget,
		localappop.IngressAgentMemorySwitch,
		localappop.IngressAgentMemoryDelete,
	}
	for _, ingress := range agentConfigureIngresses {
		assertLocalAppReason(
			t,
			localOnly.service.AdmitLocalAppIngress(localOnly.context, ingress),
			runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE,
		)
	}

	configureOnly := newLocalAppSessionFixture(t, []string{"agent.configure"})
	if _, err := configureOnly.service.OpenLocalAppSessionProjection(configureOnly.context); err != nil {
		t.Fatal(err)
	}
	for _, ingress := range agentConfigureIngresses {
		if _, err := configureOnly.service.AuthorizeLocalAppIngress(configureOnly.context, ingress); err != nil {
			t.Fatalf("agent.configure admission for %v: %v", ingress, err)
		}
	}
	assertLocalAppReason(
		t,
		configureOnly.service.AdmitLocalAppIngress(configureOnly.context, localappop.IngressConversationOpen),
		runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE,
	)
}

func TestLocalAppLifeSpaceDeclarationsSeparateReadWriteAndConversation(t *testing.T) {
	for _, test := range []struct {
		domain  string
		allowed localappop.Ingress
		denied  localappop.Ingress
	}{
		{"agent.life.read", localappop.IngressAgentLifeSpaceSnapshotGet, localappop.IngressAgentLifeSpaceSettingsUpdate},
		{"agent.life.manage", localappop.IngressAgentLifeSpaceSettingsUpdate, localappop.IngressAgentLifeSpaceSnapshotGet},
	} {
		t.Run(test.domain, func(t *testing.T) {
			fixture := newLocalAppSessionFixture(t, []string{test.domain})
			if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
				t.Fatal(err)
			}
			if _, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, test.allowed); err != nil {
				t.Fatal(err)
			}
			for _, forbidden := range []localappop.Ingress{test.denied, localappop.IngressConversationOpen, localappop.IngressAgentManagerSnapshotGet} {
				assertLocalAppReason(t, fixture.service.AdmitLocalAppIngress(fixture.context, forbidden), runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
			}
		})
	}
}

func TestLocalAppSessionScenarioConsumptionFamilyAuthorization(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, []string{"runtime.consume"})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for ingress, want := range map[localappop.Ingress]struct {
		operation  accountservice.LocalAppOperation
		capability string
	}{
		localappop.IngressTextTurnStream:               {operation: accountservice.LocalAppOperationTextTurnStream, capability: localappop.AppOperationIDTextTurnStream},
		localappop.IngressScenarioExecute:              {operation: accountservice.LocalAppOperationScenarioExecute, capability: localappop.AppOperationIDScenarioExecute},
		localappop.IngressScenarioJobSubmit:            {operation: accountservice.LocalAppOperationScenarioJobSubmit, capability: localappop.AppOperationIDScenarioJobSubmit},
		localappop.IngressScenarioJobGet:               {operation: accountservice.LocalAppOperationScenarioJobGet, capability: localappop.AppOperationIDScenarioJobGet},
		localappop.IngressScenarioJobSubscribe:         {operation: accountservice.LocalAppOperationScenarioJobSubscribe, capability: localappop.AppOperationIDScenarioJobSubscribe},
		localappop.IngressScenarioJobCancel:            {operation: accountservice.LocalAppOperationScenarioJobCancel, capability: localappop.AppOperationIDScenarioJobCancel},
		localappop.IngressArtifactRead:                 {operation: accountservice.LocalAppOperationArtifactRead, capability: localappop.AppOperationIDArtifactRead},
		localappop.IngressArtifactUpload:               {operation: accountservice.LocalAppOperationArtifactUpload, capability: localappop.AppOperationIDArtifactUpload},
		localappop.IngressArtifactUploadStream:         {operation: localappop.OperationArtifactUploadStream, capability: localappop.AppOperationIDArtifactUploadStream},
		localappop.IngressArtifactAdoptToStorage:       {operation: accountservice.LocalAppOperationArtifactAdoptToStorage, capability: "runtime.consume"},
		localappop.IngressVoiceAssetsList:              {operation: accountservice.LocalAppOperationVoiceAssetsList, capability: localappop.AppOperationIDVoiceAssetsList},
		localappop.IngressVoiceAssetsDelete:            {operation: accountservice.LocalAppOperationVoiceAssetsDelete, capability: localappop.AppOperationIDVoiceAssetsDelete},
		localappop.IngressAIRealtimeOpen:               {operation: accountservice.LocalAppOperationAIRealtimeOpen, capability: "runtime.consume"},
		localappop.IngressAIRealtimeInputAppend:        {operation: accountservice.LocalAppOperationAIRealtimeInputAppend, capability: "runtime.consume"},
		localappop.IngressAIRealtimeOwnerControlSubmit: {operation: accountservice.LocalAppOperationAIRealtimeOwnerControlSubmit, capability: "runtime.consume"},
		localappop.IngressAIRealtimeEventsRead:         {operation: accountservice.LocalAppOperationAIRealtimeEventsRead, capability: "runtime.consume"},
		localappop.IngressAIRealtimeOutputInterrupt:    {operation: accountservice.LocalAppOperationAIRealtimeOutputInterrupt, capability: "runtime.consume"},
		localappop.IngressAIRealtimeClose:              {operation: accountservice.LocalAppOperationAIRealtimeClose, capability: "runtime.consume"},
		localappop.IngressVisualSessionEventsRead:      {operation: localappop.OperationVisualSessionEventsRead, capability: localappop.AppOperationIDVisualSessionEventsRead},
		localappop.IngressVideoSessionOpen:             {operation: accountservice.LocalAppOperationVideoSessionOpen, capability: localappop.AppOperationIDVideoSessionOpen},
		localappop.IngressVideoSessionFrameSubmit:      {operation: accountservice.LocalAppOperationVideoSessionFrameSubmit, capability: localappop.AppOperationIDVideoSessionFrameSubmit},
		localappop.IngressVideoSessionResultRead:       {operation: accountservice.LocalAppOperationVideoSessionResultRead, capability: localappop.AppOperationIDVideoSessionResultRead},
		localappop.IngressVideoSessionClose:            {operation: accountservice.LocalAppOperationVideoSessionClose, capability: localappop.AppOperationIDVideoSessionClose},
	} {
		authorized, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, ingress)
		if err != nil {
			t.Fatalf("authorize %v: %v", ingress, err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
		if !ok || decision.Operation != want.operation || decision.AuthorityClass != localappop.AuthorityClassAppAccess ||
			decision.OperationCapability != want.capability {
			t.Fatalf("scenario family handoff for %v = %+v", ingress, decision)
		}
	}

	denied := newLocalAppSessionFixture(t, []string{"realm.data"})
	if _, err := denied.service.OpenLocalAppSessionProjection(denied.context); err != nil {
		t.Fatal(err)
	}
	for _, ingress := range []localappop.Ingress{
		localappop.IngressTextTurnStream,
		localappop.IngressScenarioExecute,
		localappop.IngressScenarioJobSubmit,
		localappop.IngressScenarioJobGet,
		localappop.IngressScenarioJobSubscribe,
		localappop.IngressScenarioJobCancel,
		localappop.IngressArtifactRead,
		localappop.IngressArtifactUpload,
		localappop.IngressArtifactUploadStream,
		localappop.IngressAIRealtimeOpen,
		localappop.IngressAIRealtimeInputAppend,
		localappop.IngressAIRealtimeOwnerControlSubmit,
		localappop.IngressAIRealtimeEventsRead,
		localappop.IngressAIRealtimeOutputInterrupt,
		localappop.IngressAIRealtimeClose,
		localappop.IngressVisualSessionEventsRead,
		localappop.IngressArtifactAdoptToStorage,
		localappop.IngressVoiceAssetsList,
		localappop.IngressVoiceAssetsDelete,
	} {
		assertLocalAppReason(
			t,
			denied.service.AdmitLocalAppIngress(denied.context, ingress),
			runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE,
		)
	}
}

func TestLocalAppSessionAssetStorageBaseAuthorization(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, nil)
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for ingress, operation := range map[localappop.Ingress]accountservice.LocalAppOperation{
		localappop.IngressStorageAssetStat:   accountservice.LocalAppOperationStorageAssetStat,
		localappop.IngressStorageAssetList:   accountservice.LocalAppOperationStorageAssetList,
		localappop.IngressStorageAssetWrite:  accountservice.LocalAppOperationStorageAssetWrite,
		localappop.IngressStorageAssetRead:   accountservice.LocalAppOperationStorageAssetRead,
		localappop.IngressStorageAssetRemove: accountservice.LocalAppOperationStorageAssetRemove,
		localappop.IngressStorageAssetMove:   accountservice.LocalAppOperationStorageAssetMove,
		localappop.IngressStorageAssetReveal: accountservice.LocalAppOperationStorageAssetReveal,
	} {
		authorized, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, ingress)
		if err != nil {
			t.Fatalf("authorize %v: %v", ingress, err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(authorized)
		if !ok || decision.Operation != operation || decision.AuthorityClass != localappop.AuthorityClassBase ||
			decision.OperationCapability != appstorage.LocalAppPrivateStorageEntitlement {
			t.Fatalf("asset storage Base handoff for %v = %+v", ingress, decision)
		}
	}
}

func assertLocalAppReason(t testing.TB, err error, want runtimev1.ReasonCode) {
	t.Helper()
	if got, ok := grpcerr.ExtractReasonCode(err); !ok || got != want {
		t.Fatalf("reason = %v (%v), want %v", got, err, want)
	}
}

type localAppSessionFixture struct {
	service            *Service
	kernel             *localappkernel.Kernel
	account            *localAppSessionTestAccount
	connection         *protectedlocal.LocalAppConnection
	context            context.Context
	process            protectedlocal.ProcessTuple
	registration       localappkernel.Registration
	registrationInput  localappkernel.RegisterDevelopmentInput
	store              *localDevelopmentStore
	registrationHandle protectedlocal.Identifier
	now                time.Time
}

func newLocalAppSessionFixture(t testing.TB, domains []string, extraOptions ...Option) localAppSessionFixture {
	return newLocalAppSessionFixtureAtProject(t, domains, "", extraOptions...)
}

func newLocalAppSessionFixtureAtProject(t testing.TB, domains []string, projectRoot string, extraOptions ...Option) localAppSessionFixture {
	return newLocalAppSessionFixtureWithRandom(t, domains, projectRoot, bytes.NewReader(bytes.Repeat([]byte{0x31}, 256)), extraOptions...)
}

func newLocalAppSessionFixtureWithRandom(t testing.TB, domains []string, projectRoot string, entropy io.Reader, extraOptions ...Option) localAppSessionFixture {
	t.Helper()
	ctx := context.Background()
	identity, err := localappkernel.ValidateVerifiedMacOSInteractiveUser(501, 42)
	if err != nil {
		t.Fatal(err)
	}
	dataRoot := t.TempDir()
	databasePath, err := localappkernel.CanonicalRegistrationDatabasePath(dataRoot)
	if err != nil {
		t.Fatal(err)
	}
	kernel, err := localappkernel.OpenSQLite(ctx, databasePath, identity, localappkernel.Options{Random: entropy, HostInstallID: "local-app-session-host", DataRoot: dataRoot})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kernel.Close() })
	shell := runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON
	input := localappkernel.RegisterDevelopmentInput{
		AppID: "nimi.test.session", DisplayName: "Session Test", SourceRef: "source-1",
		ProjectRoot: "/tmp/nimi-session-test", ManifestPath: "/tmp/nimi-session-test/nimi.app.yaml",
		ShellKind: int32(shell), RawDeclaration: append([]string(nil), domains...),
		HostExecutableDigest: "host-digest-1",
	}
	if projectRoot != "" {
		project, err := resolveLocalDevelopmentProject(projectRoot, input.AppID, shell)
		if err != nil {
			t.Fatal(err)
		}
		input.ProjectRoot = project.ProjectRoot
		input.ManifestPath = project.ManifestPath
		input.SourceRef, err = localDevelopmentCanonicalProjectFileID(project.ProjectRoot)
		if err != nil {
			t.Fatal(err)
		}
	}
	registration, err := kernel.Registrations().RegisterDevelopment(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	input.ExistingRegistrationHandle = registration.RegistrationHandle
	registrationHandle, ok := localDevelopmentRegistrationIdentifier(registration.RegistrationHandle)
	if !ok {
		t.Fatal("registration handle is not a protected identifier")
	}
	launchID := localAppSessionTestIdentifier(0x41)
	process := protectedlocal.ProcessTuple{
		OS: protectedlocal.OSMacOS, PID: 2401, CreationMarker: "session-test-start",
		OSLoginSession: "session-test-login", SecurityPrincipal: "session-test-user",
		CanonicalExecutableIdentity: "session-test-host", ExecutableDigest: localAppSessionTestIdentifier(0x42),
		ExecutableTrustSetID: "session-test-trust",
	}
	if projectRoot != "" {
		process.CanonicalExecutablePath = localDevelopmentProjectHostAliasPath(input.ProjectRoot, shell)
	}
	liveness := &localAppSessionTestLiveness{revoked: make(chan struct{})}
	connection, err := protectedlocal.EstablishLocalAppConnection(ctx, localAppSessionTestVerifier{peer: protectedlocal.VerifiedLocalAppLaunchPeer{
		LaunchID: launchID, Process: process, RuntimeBootEpoch: localAppSessionTestIdentifier(0x43),
		ProcessLiveness: liveness, TrustClass: protectedlocal.LocalAppTrustLocalDevelopment,
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(connection.Revoke)
	now := time.Date(2026, 8, 6, 12, 0, 0, 0, time.UTC)
	store := &localDevelopmentStore{now: func() time.Time { return now }, launches: map[protectedlocal.Identifier]localDevelopmentLaunchTicket{
		launchID: {
			LaunchID: launchID, RegistrationHandle: registrationHandle, Process: process,
			ExpiresAt: now.Add(time.Minute), BindDeadline: now.Add(time.Minute),
		},
	}}
	account := newLocalAppSessionTestAccount("account-1", "realm-1")
	options := []Option{
		WithClock(func() time.Time { return now }),
		WithRuntimeAccountProjectionProvider(account),
		WithLocalDevelopmentAuthority(store, nil, nil, nil),
		WithLocalAppKernel(kernel),
		WithLocalAppSessionRuntime(bytes.NewReader(sessionTestEntropy()), time.Minute),
	}
	service := New(nil, append(options, extraOptions...)...)
	return localAppSessionFixture{
		service: service, kernel: kernel, account: account, connection: connection,
		context: protectedlocal.ContextWithLocalAppConnection(ctx, connection), process: process,
		registration: registration, registrationInput: input,
		store: store, registrationHandle: registrationHandle, now: now,
	}
}

type localAppSessionTestAccount struct {
	bindCalls      atomic.Uint64
	mu             sync.Mutex
	projection     *runtimev1.AccountProjection
	generation     uint64
	invalidated    chan struct{}
	currentUser    accountservice.CurrentUserDisplay
	currentUserErr error
}

func newLocalAppSessionTestAccount(accountID, realmID string) *localAppSessionTestAccount {
	return &localAppSessionTestAccount{
		projection: &runtimev1.AccountProjection{AccountId: accountID, RealmEnvironmentId: realmID},
		generation: 1, invalidated: make(chan struct{}),
		currentUser: accountservice.CurrentUserDisplay{
			Handle: "tester", DisplayName: "Tester", AvatarURL: localAppSessionTestString("https://cdn.example/avatar.png"),
		},
	}
}

func (account *localAppSessionTestAccount) CurrentUserDisplay(context.Context) (accountservice.CurrentUserDisplay, error) {
	account.mu.Lock()
	defer account.mu.Unlock()
	return account.currentUser, account.currentUserErr
}

func (account *localAppSessionTestAccount) AuthenticatedRuntimeProjection(context.Context) (*runtimev1.AccountProjection, bool) {
	projection, _, ok := account.AuthenticatedRuntimeSecurityContext(context.Background())
	return projection, ok
}

func (account *localAppSessionTestAccount) AuthenticatedRuntimeSecurityContext(context.Context) (*runtimev1.AccountProjection, uint64, bool) {
	projection, generation, _, ok := account.BindAuthenticatedRuntimeGeneration(context.Background())
	return projection, generation, ok
}

func (account *localAppSessionTestAccount) BindAuthenticatedRuntimeGeneration(context.Context) (*runtimev1.AccountProjection, uint64, <-chan struct{}, bool) {
	account.bindCalls.Add(1)
	account.mu.Lock()
	defer account.mu.Unlock()
	if account.projection == nil {
		return nil, account.generation, account.invalidated, false
	}
	projection := proto.Clone(account.projection).(*runtimev1.AccountProjection)
	return projection, account.generation, account.invalidated, true
}

func (account *localAppSessionTestAccount) signOut() {
	account.mu.Lock()
	account.projection = nil
	account.mu.Unlock()
}

func (account *localAppSessionTestAccount) replace(accountID, realmID string) {
	account.mu.Lock()
	close(account.invalidated)
	account.generation++
	account.invalidated = make(chan struct{})
	account.projection = &runtimev1.AccountProjection{AccountId: accountID, RealmEnvironmentId: realmID}
	account.mu.Unlock()
}

type localAppSessionTestVerifier struct {
	peer protectedlocal.VerifiedLocalAppLaunchPeer
}

func (verifier localAppSessionTestVerifier) VerifyLocalAppLaunchPeer(context.Context) (protectedlocal.VerifiedLocalAppLaunchPeer, error) {
	return verifier.peer, nil
}

type localAppSessionTestLiveness struct {
	revoked chan struct{}
	once    sync.Once
}

func (liveness *localAppSessionTestLiveness) Revoked() <-chan struct{} { return liveness.revoked }
func (liveness *localAppSessionTestLiveness) Close() error {
	liveness.once.Do(func() { close(liveness.revoked) })
	return nil
}

func localAppSessionTestString(value string) *string { return &value }

func localAppSessionTestIdentifier(value byte) protectedlocal.Identifier {
	var identifier protectedlocal.Identifier
	for index := range identifier {
		identifier[index] = value
	}
	return identifier
}

func sessionTestEntropy() []byte {
	result := make([]byte, 512)
	for index := range result {
		result[index] = byte(index%251 + 1)
	}
	return result
}

func TestIndependentWorkAndIntegrationDeclarationDoNotGrantChat(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, []string{"agent.work", "integration.consume", "integration.provide", "integration.manage"})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for _, ingress := range []localappop.Ingress{localappop.IngressAgentWorkReferenceList, localappop.IngressAgentWorkStart, localappop.IngressAgentWorkGet, localappop.IngressAgentWorkStatusGet, localappop.IngressAgentWorkToolCallsList, localappop.IngressAgentWorkToolResultSubmit, localappop.IngressAgentWorkCancel, localappop.IngressAgentWorkEventsSubscribe, localappop.IngressIntegrationCatalogList, localappop.IngressIntegrationCallInvoke, localappop.IngressIntegrationProviderRegister, localappop.IngressIntegrationPermissionSet} {
		admitted, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, ingress)
		if err != nil {
			t.Fatalf("new ingress %v: %v", ingress, err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(admitted)
		classification, _ := localappop.ClassifyIngress(ingress)
		if !ok || decision.OperationCapability != string(classification.Domain) {
			t.Fatalf("incorrect derived owner handoff %v", ingress)
		}
	}
	for _, ingress := range []localappop.Ingress{localappop.IngressAgentIntroductionGet, localappop.IngressAgentReferenceList, localappop.IngressConversationOpen, localappop.IngressConversationSnapshotGet, localappop.IngressConversationEventsSubscribe} {
		assertLocalAppReason(t, fixture.service.AdmitLocalAppIngress(fixture.context, ingress), runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
}

func TestOrdinaryAppIntroductionAdmissionUsesAgentLocal(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, []string{"agent.local"})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	ctx, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, localappop.IngressAgentIntroductionGet)
	if err != nil {
		t.Fatal(err)
	}
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	if !ok || decision.Operation != localappop.OperationAgentIntroductionGet || decision.OperationCapability != "agent.local" {
		t.Fatalf("unexpected introduction admission: %+v", decision)
	}
}

func TestConversationMessageReadAuthorizesThroughProtectedSessionOwner(t *testing.T) {
	for _, item := range []struct {
		name         string
		capabilities []string
		allowed      bool
	}{
		{name: "agent.local grants the exact read", capabilities: []string{"agent.local"}, allowed: true},
		{name: "model consume does not grant chat reads", capabilities: []string{"runtime.consume"}},
		{name: "agent work does not grant chat reads", capabilities: []string{"agent.work"}},
	} {
		t.Run(item.name, func(t *testing.T) {
			fixture := newLocalAppSessionFixture(t, item.capabilities)
			if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
				t.Fatal(err)
			}
			ctx, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, localappop.IngressConversationMessageRead)
			if !item.allowed {
				assertLocalAppReason(t, err, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
			if !ok || decision.Operation != localappop.OperationConversationMessageRead || decision.OperationCapability != "agent.local" || decision.AuthorityClass != localappop.AuthorityClassAppAccess {
				t.Fatalf("incorrect message read owner handoff: %+v", decision)
			}
		})
	}
}

func TestProactiveControlOperationsAreUnavailableToAIConsumeOnlyApp(t *testing.T) {
	fixture := newLocalAppSessionFixture(t, []string{"runtime.consume"})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for _, ingress := range []localappop.Ingress{localappop.IngressConversationFollowUpCancel} {
		_, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, ingress)
		assertLocalAppReason(t, err, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
}

func TestAgentSessionFormalAdmissionZeroPrivilegeDomains(t *testing.T) {
	// 1. Any local formal App with activated domains is admitted purely by its
	//    Effective App Access Snapshot without built-in app_id privilege.
	fixture := newLocalAppSessionFixture(t, []string{
		"agent.local",
		"agent.session.manage",
		"agent.companion",
		"agent.body.pc",
		"agent.body.app",
	})
	if _, err := fixture.service.OpenLocalAppSessionProjection(fixture.context); err != nil {
		t.Fatal(err)
	}
	for _, item := range []struct {
		ingress localappop.Ingress
		op      localappop.Operation
		domain  string
	}{
		{localappop.IngressAgentSessionRouteSubmit, localappop.OperationAgentSessionRouteSubmit, "agent.local"},
		{localappop.IngressAgentSessionSplitRedirect, localappop.OperationAgentSessionSplitRedirect, "agent.local"},
		{localappop.IngressAgentSessionOverviewWatch, localappop.OperationAgentSessionOverviewWatch, "agent.local"},
		{localappop.IngressAgentBodyPCRegister, localappop.OperationAgentBodyPCRegister, "agent.body.pc"},
		{localappop.IngressAgentBodyAppRegister, localappop.OperationAgentBodyAppRegister, "agent.body.app"},
		{localappop.IngressAgentBodyAppStepStream, localappop.OperationAgentBodyAppStepStream, "agent.body.app"},
	} {
		ctx, err := fixture.service.AuthorizeLocalAppIngress(fixture.context, item.ingress)
		if err != nil {
			t.Fatalf("expected formal admission for %v, got %v", item.ingress, err)
		}
		decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
		if !ok || decision.Operation != item.op || decision.OperationCapability != item.domain {
			t.Fatalf("unexpected formal decision for %v: %+v", item.ingress, decision)
		}
		if !decision.HasActivatedDomain("agent.session.manage") || !decision.HasActivatedDomain("agent.companion") {
			t.Fatalf("expected activated scope domains on decision, got %v", decision.ActivatedDomains)
		}
	}

	// 2. Any App without agent.local / agent.body.pc / agent.body.app is rejected.
	minimal := newLocalAppSessionFixture(t, []string{"runtime.consume"})
	if _, err := minimal.service.OpenLocalAppSessionProjection(minimal.context); err != nil {
		t.Fatal(err)
	}
	for _, ingress := range []localappop.Ingress{
		localappop.IngressAgentSessionRouteSubmit,
		localappop.IngressAgentBodyPCRegister,
		localappop.IngressAgentBodyAppRegister,
		localappop.IngressAgentBodyAppStepStream,
	} {
		_, err := minimal.service.AuthorizeLocalAppIngress(minimal.context, ingress)
		assertLocalAppReason(t, err, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
}
