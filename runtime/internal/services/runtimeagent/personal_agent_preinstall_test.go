package runtimeagent

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/runtimepersistence"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	cognitionservice "github.com/nimiplatform/nimi/runtime/internal/services/cognition"
)

// Keep real account restoration, observer and commit fences. The issuer test
// vector supplies the fixture publication after checking the requested binding.
type preinstallTestAccount struct {
	*accountservice.Service
	ref     accountservice.RealmSourceMaterializationSourceRefV3
	calls   atomic.Int32
	release chan struct{}
}

func newPreinstallAccount(t *testing.T) *preinstallTestAccount {
	t.Helper()
	ref, err := compactRealmMaterializationVectorSourceRef(t, "world-character")
	if err != nil {
		t.Fatal(err)
	}
	custody := &compactRealmMaterializationCustody{material: accountservice.AccountMaterial{
		AccountID: "materializer-1", RealmEnvironmentID: "realm-v3-compact",
		AccessToken: compactRealmMaterializationBearer, RefreshToken: "test-refresh",
	}}
	return &preinstallTestAccount{
		Service: accountservice.New(nil, accountservice.WithNonProductionHarnessMode(), accountservice.WithCustody(custody), accountservice.WithAuditStore(auditlog.New(128))),
		ref:     accountRealmCharacterPublicAvatarSourceRef(ref), release: make(chan struct{}),
	}
}

func (a *preinstallTestAccount) ResolveCurrentRealmWorldCharacter(ctx context.Context, session accountservice.RealmSourceSession, id string, binding accountservice.RealmSourceMaterializationWorldEntityRefV3) (accountservice.RealmSourceMaterializationSourceRefV3, error) {
	a.calls.Add(1)
	if id != "OASIS:nimi" || binding.WorldID != "OASIS" || binding.EntityID != "OASIS:nimi" || session != a.CurrentRealmSourceSession() {
		return accountservice.RealmSourceMaterializationSourceRefV3{}, fmt.Errorf("unexpected preinstall binding")
	}
	select {
	case <-a.release:
		return a.ref, nil
	case <-ctx.Done():
		return accountservice.RealmSourceMaterializationSourceRefV3{}, ctx.Err()
	}
}

func observePreinstall(t *testing.T, svc *Service, accounts *preinstallTestAccount) func() {
	t.Helper()
	events := make(chan string, 8)
	svc.StartPersonalAgentPreinstall(accounts, func(account string) {
		// A listener can re-read inventory synchronously without lock inversion.
		svc.mu.RLock()
		svc.mu.RUnlock()
		events <- account
	})
	return func() {
		t.Helper()
		select {
		case account := <-events:
			if account != "materializer-1" {
				t.Fatalf("notification leaked to %s", account)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("expected personal inventory notification")
		}
	}
}

func TestPersonalPreinstallRestoresOnlineAccountBeforeFirstQuestionWithoutEmbedding(t *testing.T) {
	owner, err := cognitionservice.NewV1Owner(nil, config.Config{LocalStatePath: filepath.Join(t.TempDir(), "runtime.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := owner.Close(); err != nil {
			t.Error(err)
		}
	}()
	var executions atomic.Int32
	owner.SetAgentSourceEmbeddingExecutor(cognitionservice.AgentSourceEmbeddingExecutor{
		Describe: func(context.Context, string) cognitionservice.AgentSourceEmbeddingSpace {
			return cognitionservice.AgentSourceEmbeddingSpace{Status: "ready", Identity: "configured", Dimension: 2}
		},
		Execute: func(context.Context, string, string, []string, string, string) (cognitionservice.AgentSourceEmbeddingExecution, error) {
			executions.Add(1)
			return cognitionservice.AgentSourceEmbeddingExecution{}, errors.New("unexpected inference")
		},
	})
	svc, issuer, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	svc.SetSourceCognitionBridge(owner)
	var turns atomic.Int32
	svc.SetPublicChatTurnExecutor(stubPublicChatTurnExecutor{stream: func(_ context.Context, _ *PublicChatTurnExecutionRequest, emit func(*runtimev1.StreamScenarioEvent) error) error {
		turns.Add(1)
		return emit(&runtimev1.StreamScenarioEvent{
			EventType: runtimev1.StreamEventType_STREAM_EVENT_DELTA,
			Payload:   &runtimev1.StreamScenarioEvent_Delta{Delta: runtimeAgentTextStreamDelta("ok")},
		})
	}})
	accounts := newPreinstallAccount(t)
	d := personalAgentDecision(1, "materializer-1")
	if list := personalInventory(t, svc, d); list.Preparation != nil || len(list.References) != 0 || list.PinnedAgentBinding != nil {
		t.Fatalf("read triggered initialization: %v", list)
	}
	next := observePreinstall(t, svc, accounts)
	next()
	if list := personalInventory(t, svc, d); list.GetPreparation() != runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_PREPARING || len(list.References) != 0 || list.PinnedAgentBinding != nil {
		t.Fatalf("pending inventory unavailable: %v", list)
	}
	if list := personalInventory(t, svc, personalAgentDecision(2, "other")); list.Preparation != nil {
		t.Fatal("preparation crossed accounts")
	}
	stale := d
	stale.AccountGeneration++
	if list := personalInventory(t, svc, stale); list.Preparation != nil {
		t.Fatal("preparation crossed sessions")
	}
	close(accounts.release)
	next()
	list := personalInventory(t, svc, d)
	if list.Preparation != nil || len(list.References) != 1 || list.GetPinnedAgentBinding() == "" || list.GetPinnedAgentBinding() != list.References[0].AgentBinding {
		t.Fatalf("preinstall did not atomically select the only partner: %v", list)
	}
	assertRealmSourceMaterializationGlobalProductRows(t, svc, 1, 1)
	assertRealmSourceMaterializationIssuerCalls(t, issuer, 1, 1, 0)
	var ref string
	if err := svc.backend.DB().QueryRow(`SELECT value FROM runtime_local_agent_meta WHERE key=?`, personalAgentPinKey(d.AccountID)).Scan(&ref); err != nil {
		t.Fatal(err)
	}
	agent := compactRealmMaterializationAgentEntry(t, svc, ref)
	if turns.Load() != 0 || lifeEnabled(agent) || agent.Agent.GetAutonomy().GetConfig().GetFreeContactEnabled() {
		t.Fatal("preinstall started a turn, life or free contact")
	}
	outcome, err := owner.InspectAgentSource(t.Context(), d.AccountID, sourceCognitionScopeID(ref), agent.Agent.GetSourceContextStatus().GetSnapshotHash())
	if err != nil || outcome.UnitCount == 0 || outcome.Status != "unavailable" || executions.Load() != 0 || len(svc.chatTurns) != 0 {
		t.Fatalf("expected text only, no generation or conversation: %+v %v executions=%d", outcome, err, executions.Load())
	}
	svc.preparePersonalAgent(t.Context(), accounts, accounts.CurrentRealmSourceSession())
	if accounts.calls.Load() != 1 {
		t.Fatal("existing partner caused another publication read")
	}
	// Exercise the first explicit Home turn through the session adapter.
	ensurePublicChatTestAgentAIConfig(t, svc)
	svc.SetPublicChatBindingResolver(stubPublicChatBindingResolver{resolve: func(_ context.Context, req PublicChatBindingResolutionRequest) (PublicChatBindingResolution, error) {
		return PublicChatBindingResolution{
			ModelID: req.ModelID, RoutePolicy: req.RouteHint, TargetRef: req.TargetRef,
			ContextWindowTokens: 32768, CatalogRevision: "catalog", ModelRevision: "model",
			ProviderID: "test", RouteDigest: sha256HexBytes([]byte(req.ModelID)),
		}, nil
	}})
	if err := svc.ExecuteBrainInlineTurn(t.Context(), BrainInlineTurnRuntimeInput{
		AccountID: d.AccountID, CallerAppID: "nimi.desktop", LocalAgentRef: ref,
		WorkSessionRef: "ws_first", SessionKind: "general_inbox", TrustTier: "trusted", UserText: "Hello", RequestID: "first",
	}, nil); err != nil {
		t.Fatal(err)
	}
	after := compactRealmMaterializationAgentEntry(t, svc, ref)
	if turns.Load() != 1 || lifeEnabled(after) || after.Agent.GetAutonomy().GetConfig().GetFreeContactEnabled() {
		t.Fatal("first question started additional turns, life or free contact")
	}
}

type interruptedPreinstallIssuer struct {
	RealmSourceMaterializationIssuer
	entered chan struct{}
}

func (i interruptedPreinstallIssuer) AcquireRealmSourceMaterialization(ctx context.Context, _ RealmSourceMaterializationIssuanceRequest) (RealmSourceMaterializationAcquisition, error) {
	close(i.entered)
	<-ctx.Done()
	return RealmSourceMaterializationAcquisition{}, ctx.Err()
}

func TestPersonalPreinstallHonorsManualChangesDuringAcquisition(t *testing.T) {
	for _, race := range []string{"clear", "another", "same", "switch", "rollback", "denied"} {
		t.Run(race, func(t *testing.T) {
			svc, issuer, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
			defer closeService()
			d := personalAgentDecision(1, "materializer-1")
			accounts := newPreinstallAccount(t)
			next := observePreinstall(t, svc, accounts)
			next()
			var wantPin string
			count := 0
			switch race {
			case "clear":
				pinPersonalAgent(t, svc, d, "")
				next()
			case "another":
				other := testMaterializeLocalAgent(t, svc, d.AccountID, "another")
				wantPin = pinPersonalAgent(t, svc, d, mintLocalAppAgentHandle(d, other))
				next()
				count = 1
			case "same":
				ctx, req := realmSourceMaterializationServiceTestRequest(t, "world-character", "manual-first")
				result, err := svc.MaterializeRealmSource(ctx, req)
				assertRealmSourceMaterializationSuccess(t, result, err, "world-character")
				next()
				count = 1
			case "switch":
				entered := make(chan struct{})
				svc.SetRealmSourceMaterializationIssuer(interruptedPreinstallIssuer{issuer, entered})
				close(accounts.release)
				select {
				case <-entered:
				case <-time.After(5 * time.Second):
					t.Fatal("preinstall did not reach packet acquisition")
				}
				response, err := accounts.SwitchAccount(t.Context(), &runtimev1.SwitchAccountRequest{Caller: &runtimev1.AccountCaller{
					AppId: "nimi.desktop", AppInstanceId: "desktop-1", DeviceId: "device-1", Mode: runtimev1.AccountCallerMode_ACCOUNT_CALLER_MODE_DESKTOP_SHELL,
				}})
				if err != nil || !response.GetAccepted() {
					t.Fatalf("switch failed: %v %v", response, err)
				}
			case "rollback":
				if err := svc.backend.WriteTx(t.Context(), func(tx *sql.Tx) error {
					_, err := tx.Exec(`CREATE TRIGGER preinstall_snapshot_abort BEFORE INSERT ON runtime_local_agent_source_snapshot_v2 BEGIN SELECT RAISE(ABORT,'snapshot unavailable'); END`)
					return err
				}); err != nil {
					t.Fatal(err)
				}
			case "denied":
				issuer.acquireErr = ErrRealmSourceMaterializationAcquisitionDenied
			}
			if race != "switch" {
				close(accounts.release)
			}
			next()
			list := personalInventory(t, svc, d)
			if len(list.References) != count || list.GetPinnedAgentBinding() != wantPin || (list.PinnedAgentBinding != nil) != (race == "clear" || race == "another") {
				t.Fatalf("preinstall overwrote manual state: %v", list)
			}
			if race == "rollback" || race == "denied" {
				if list.GetPreparation() != runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_UNAVAILABLE {
					t.Fatalf("failure not visible: %v", list)
				}
			} else if list.Preparation != nil {
				t.Fatalf("preparation did not end: %v", list)
			}
			if count == 0 {
				assertRealmSourceMaterializationGlobalProductRows(t, svc, 0, 0)
			}
			if race == "same" {
				assertRealmSourceMaterializationGlobalProductRows(t, svc, 1, 1)
			}
			if race == "switch" {
				assertRealmSourceMaterializationIssuerCalls(t, issuer, 0, 0, 0)
			}
		})
	}
}

func TestPersonalPreinstallSkipsAllExistingLifecycleStatesAndPreferences(t *testing.T) {
	svc := newRuntimeAgentTestService(t)
	accounts := newPreinstallAccount(t)
	close(accounts.release)
	session := accounts.CurrentRealmSourceSession()
	ref := testMaterializeLocalAgent(t, svc, session.AccountID, "existing")
	for _, state := range []runtimev1.AgentLifecycleStatus{
		runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE,
		runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_INITIALIZING,
		runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_SUSPENDED,
		runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_TERMINATING,
	} {
		svc.mu.Lock()
		svc.agents[ref].Agent.LifecycleStatus = state
		svc.mu.Unlock()
		svc.preparePersonalAgent(t.Context(), accounts, session)
		if accounts.calls.Load() != 0 {
			t.Fatalf("contacted Realm for %v", state)
		}
	}
	other := personalAgentDecision(2, "other")
	pinPersonalAgent(t, svc, other, "")
	session.AccountID = other.AccountID
	svc.preparePersonalAgent(t.Context(), accounts, session)
	if accounts.calls.Load() != 0 {
		t.Fatal("explicitly cleared preference was ignored")
	}
	if err := svc.backend.DB().Close(); err != nil {
		t.Fatal(err)
	}
	session.AccountID = "unread"
	svc.preparePersonalAgent(t.Context(), accounts, session)
	if accounts.calls.Load() != 0 || svc.personalPreinstall.state != runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_UNAVAILABLE {
		t.Fatal("failed preference read treated as an empty inventory")
	}
}

type preinstallReconnect chan struct{}

func (release preinstallReconnect) Refresh(ctx context.Context, current accountservice.AccountMaterial) (accountservice.AccountMaterial, error) {
	select {
	case <-release:
		current.AccessToken, current.RefreshToken = "renewed-access", "renewed-refresh"
		current.AccessTokenExpires = time.Time{}
		return current, nil
	case <-ctx.Done():
		return accountservice.AccountMaterial{}, ctx.Err()
	}
}

func TestPersonalPreinstallWaitsForOnlineRecovery(t *testing.T) {
	svc, issuer, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	accounts := newPreinstallAccount(t)
	close(accounts.release)
	reconnect := make(preinstallReconnect)
	custody := &compactRealmMaterializationCustody{material: accountservice.AccountMaterial{
		AccountID: "materializer-1", RealmEnvironmentID: "realm-v3-compact", AccessToken: "expired", AccessTokenExpires: time.Now().Add(-time.Hour), RefreshToken: "test-refresh",
	}}
	accounts.Service = accountservice.New(nil, accountservice.WithNonProductionHarnessMode(), accountservice.WithCustody(custody), accountservice.WithRefresher(reconnect))
	next := observePreinstall(t, svc, accounts)
	next()
	d := personalAgentDecision(1, "materializer-1")
	if list := personalInventory(t, svc, d); list.GetPreparation() != runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_UNAVAILABLE || list.PinnedAgentBinding != nil || accounts.calls.Load() != 0 {
		t.Fatalf("offline account started an acquisition: %v", list)
	}
	close(reconnect)
	next()
	next()
	if list := personalInventory(t, svc, d); len(list.References) != 1 || list.Preparation != nil || accounts.calls.Load() != 1 {
		t.Fatalf("online recovery did not prepare the partner once: %v", list)
	}
	assertRealmSourceMaterializationIssuerCalls(t, issuer, 1, 1, 0)
}

func TestPersonalInventoryNotifiesOnlyForCommittedManualChanges(t *testing.T) {
	svc, _, closeService := openRealmSourceMaterializationServiceTest(t, "world-character")
	defer closeService()
	ctx, req := realmSourceMaterializationServiceTestRequest(t, "world-character", "manual")
	d := personalAgentDecision(1, req.GetContext().GetSubjectUserId())
	notifications := 0
	svc.StartPersonalAgentPreinstall(accountservice.New(nil), func(account string) {
		// Re-enter the owner to verify publication happens outside the inventory lock.
		svc.mu.Lock()
		defer svc.mu.Unlock()
		if account != d.AccountID || len(svc.agents) != 1 {
			t.Errorf("inventory change was not scoped to the committed owner %q", account)
		}
		notifications++
	})
	for i := range 2 {
		result, err := svc.MaterializeRealmSource(ctx, req)
		assertRealmSourceMaterializationSuccess(t, result, err, "world-character")
		if result.IdempotentReplay != (i == 1) || notifications != 1 {
			t.Fatalf("acquisition or replay notified %d times", notifications)
		}
	}
	req.RequestId = "conflict"
	if result, err := svc.MaterializeRealmSource(ctx, req); err != nil || result.GetReasonCode() != runtimev1.RealmSourceMaterializationReasonCode_REALM_SOURCE_MATERIALIZATION_REASON_CODE_REQUEST_CONFLICT || notifications != 1 {
		t.Fatalf("rejected acquisition: %v %v notifications=%d", result, err, notifications)
	}
	handle := personalInventory(t, svc, d).References[0].AgentHandle
	for i, value := range []string{"", handle, ""} {
		pinPersonalAgent(t, svc, d, value)
		pinPersonalAgent(t, svc, d, value)
		if notifications != i+2 {
			t.Fatalf("manual preference change %d, notifications=%d", i, notifications)
		}
	}
}

func TestPersonalPreinstallRequiresCognitionAndMemory(t *testing.T) {
	for _, missing := range []string{"memory", "source"} {
		t.Run(missing, func(t *testing.T) {
			var svc *Service
			if missing == "memory" {
				path := filepath.Join(t.TempDir(), "local-state.json")
				backend, err := runtimepersistence.Open(nil, path)
				if err != nil {
					t.Fatal(err)
				}
				defer func() {
					if err := backend.Close(); err != nil {
						t.Error(err)
					}
				}()
				svc, err = NewWithBackend(nil, path, backend)
				if err != nil {
					t.Fatal(err)
				}
				defer svc.Close()
				svc.SetSourceCognitionBridge(&sourceCognitionBridgeStub{})
			} else {
				svc = newRuntimeAgentTestService(t)
				svc.SetSourceCognitionBridge(nil)
			}
			accounts := newPreinstallAccount(t)
			close(accounts.release)
			next := observePreinstall(t, svc, accounts)
			next()
			list := personalInventory(t, svc, personalAgentDecision(1, "materializer-1"))
			if accounts.calls.Load() != 0 || list.GetPreparation() != runtimev1.PersonalAgentPreparation_PERSONAL_AGENT_PREPARATION_UNAVAILABLE || list.PinnedAgentBinding != nil || len(list.References) != 0 {
				t.Fatalf("preinstall admitted missing %s: %v", missing, list)
			}
			assertRealmSourceMaterializationGlobalProductRows(t, svc, 0, 0)
		})
	}
}
