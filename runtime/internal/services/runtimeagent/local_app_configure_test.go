package runtimeagent

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
)

func newLocalAppConfigureTestService(t *testing.T) (*Service, string, string) {
	t.Helper()
	svc := newRuntimeAgentTestService(t)
	svc.SetAIConfigStore(aiconfig.NewMemoryStore())
	svc.SetMachineLocalExecutionResolver(sharedAIConfigLocalResolver{})
	if _, err := materializeRealmSourceTestAgent(t, svc, context.Background(), &realmSourceTestAgentInput{
		Context: testRuntimeAgentIdentityContext("agent-configure"),
	}); err != nil {
		t.Fatalf("materialize configure test Agent: %v", err)
	}
	return svc, "user-1", testRuntimeAgentLocalRef("agent-configure")
}

func localAppConfigureDecision(
	operation accountservice.LocalAppOperation,
	seed byte,
	accountID string,
) accountservice.LocalAppCallerDecision {
	decision := accountservice.LocalAppCallerDecision{
		AppID:                "nimi.thirdparty.configure",
		AccountID:            accountID,
		Operation:            operation,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  "agent.configure",
		RegisteredAppSubject: "registered-app-subject",
	}
	for index := range decision.SessionID {
		decision.SessionID[index] = seed + byte(index)
	}
	return decision
}

func localAppConfigureContext(
	operation accountservice.LocalAppOperation,
	seed byte,
	accountID string,
) (accountservice.LocalAppCallerDecision, context.Context) {
	decision := localAppConfigureDecision(operation, seed, accountID)
	return decision, accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
}

func TestLocalAppConfigureWireCarriesNoCallerAssertionOrOwnerIdentity(t *testing.T) {
	requests := map[string]protoreflect.MessageDescriptor{
		"GetLocalAppSharedLocalAgentAIConfig":       (&runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{}).ProtoReflect().Descriptor(),
		"OverwriteLocalAppSharedLocalAgentAIConfig": (&runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{}).ProtoReflect().Descriptor(),
		"GetLocalAppAgentManagerSnapshot":           (&runtimev1.GetLocalAppAgentManagerSnapshotRequest{}).ProtoReflect().Descriptor(),
		"GetLocalAppAgentAutonomySnapshot":          (&runtimev1.GetLocalAppAgentAutonomySnapshotRequest{}).ProtoReflect().Descriptor(),
		"UpdateLocalAppAgentAutonomy":               (&runtimev1.UpdateLocalAppAgentAutonomyRequest{}).ProtoReflect().Descriptor(),
		"UpdateLocalAppAgentConversationContext":    (&runtimev1.UpdateLocalAppAgentConversationContextRequest{}).ProtoReflect().Descriptor(),
		"GetLocalAppAgentPresentationSnapshot":      (&runtimev1.GetLocalAppAgentPresentationSnapshotRequest{}).ProtoReflect().Descriptor(),
		"CommitLocalAppAgentPresentation":           (&runtimev1.CommitLocalAppAgentPresentationMetadata{}).ProtoReflect().Descriptor(),
	}
	for _, forbidden := range []string{
		"agent_id", "local_agent_id", "local_agent_ref", "runtime_source_ref",
		"account", "account_id", "owner_user_id", "subject_user_id", "context",
		"session", "session_id", "permission", "permission_id", "grant", "posture",
		"credential", "provider", "model",
	} {
		for name, descriptor := range requests {
			if descriptor.Fields().ByName(protoreflect.Name(forbidden)) != nil {
				t.Fatalf("%s request exposes forbidden field %q", name, forbidden)
			}
		}
	}
	empty := (&runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{}).ProtoReflect().Descriptor()
	if empty.Fields().Len() != 0 {
		t.Fatalf("shared AIConfig get carries %d caller-selectable fields", empty.Fields().Len())
	}
	overwrite := (&runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{}).ProtoReflect().Descriptor()
	if overwrite.Fields().Len() != 2 || overwrite.Fields().ByName("expected_revision") == nil || overwrite.Fields().ByName("capabilities") == nil {
		t.Fatalf("shared AIConfig overwrite fields = %d, want expected_revision plus capabilities", overwrite.Fields().Len())
	}
}

func TestPersonalAgentReadinessShowsPostureWithoutConfigurationAccess(t *testing.T) {
	svc, accountID, _ := newLocalAppConfigureTestService(t)
	decision := localAppConfigureDecision(localappop.OperationPersonalAgentReadiness, 0x21, accountID)
	decision.OperationCapability = "agent.local"
	decision.ActivatedDomains = "agent.local"
	request := &runtimev1.GetPersonalAgentReadinessRequest{}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
	if _, err := svc.GetPersonalAgentReadiness(ctx, request); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("ordinary partner read: %v", err)
	}
	decision.ActivatedDomains += ",agent.personal"
	ctx = accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)
	if _, err := svc.GetLocalAppSharedLocalAgentAIConfig(ctx, &runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("personal read acquired configuration: %v", err)
	}
	read := func() *runtimev1.PersonalAgentReadiness {
		t.Helper()
		result, err := svc.GetPersonalAgentReadiness(ctx, request)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range result.Capabilities {
			if entry.CapabilityContract == "text.generate" {
				return entry
			}
		}
		t.Fatal("missing text posture")
		return nil
	}
	if entry := read(); entry.Route != runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED {
		t.Fatalf("inferred a route for missing configuration: %v", entry)
	}
	_, owner := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x22, accountID)
	_, err := svc.OverwriteLocalAppSharedLocalAgentAIConfig(owner, &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{
		ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("text.generate")},
	})
	if err != nil {
		t.Fatal(err)
	}
	if entry := read(); entry.Route != runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL || entry.State == runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_UNSPECIFIED {
		t.Fatalf("expected effective local configuration: %v", entry)
	}
}

func TestLocalAppSharedAIConfigGetMissingAndWholeOverwrite(t *testing.T) {
	svc, accountID, _ := newLocalAppConfigureTestService(t)
	_, getCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigGet, 0x21, accountID)
	missing, err := svc.GetLocalAppSharedLocalAgentAIConfig(getCtx, &runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{})
	if err != nil {
		t.Fatalf("GetLocalAppSharedLocalAgentAIConfig: %v", err)
	}
	if missing.GetProjection().GetConfig() != nil || missing.GetProjection().GetRevision() != "0" {
		t.Fatalf("missing shared projection = %+v", missing.GetProjection())
	}
	assertLocalAgentParticipation(t, missing.GetProjection().GetParticipation())

	_, overwriteCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x21, accountID)
	written, err := svc.OverwriteLocalAppSharedLocalAgentAIConfig(overwriteCtx, &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{
		ExpectedRevision: "0",
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			sharedLocalIntent("text.generate"), sharedLocalIntent("audio.transcribe"),
		},
	})
	if err != nil {
		t.Fatalf("OverwriteLocalAppSharedLocalAgentAIConfig: %v", err)
	}
	if len(written.GetProjection().GetConfig().GetCapabilities()) != 2 {
		t.Fatalf("overwritten projection = %+v", written.GetProjection())
	}
	reread, err := svc.GetLocalAppSharedLocalAgentAIConfig(getCtx, &runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{})
	if err != nil || len(reread.GetProjection().GetConfig().GetCapabilities()) != 2 {
		t.Fatalf("shared AIConfig reread = (%+v, %v)", reread.GetProjection(), err)
	}
}

func TestLocalAppSharedAIConfigListsExactCloudOptions(t *testing.T) {
	svc, accountID, _ := newLocalAppConfigureTestService(t)
	modelCatalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	connectorStore := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	record, err := connectorStore.Create(connector.ConnectorRecord{
		ConnectorID: "connector-shared-options", Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, OwnerID: accountID,
		Provider: "openai", Label: "Shared OpenAI", Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "test-credential")
	if err != nil {
		t.Fatal(err)
	}
	svc.SetConnectorStore(connectorStore)
	svc.SetModelCatalog(modelCatalog)
	_, optionsCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOptions, 0x22, accountID)
	connectors, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(optionsCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_CloudConnectors{
			CloudConnectors: &runtimev1.AIConfigCloudConnectorOptionsQuery{CapabilityContract: "text.generate"},
		},
	})
	if err != nil || connectors.GetCloudConnectors().GetOptions()[0].GetConnectorRef() != record.ConnectorID {
		t.Fatalf("shared Cloud Connector options = (%+v, %v)", connectors, err)
	}
	targets, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(optionsCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_CloudTargets{
			CloudTargets: &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "text.generate", ConnectorRef: record.ConnectorID},
		},
	})
	if err != nil || len(targets.GetCloudTargets().GetOptions()) == 0 {
		t.Fatalf("shared Cloud target options = (%+v, %v)", targets, err)
	}
	selected := targets.GetCloudTargets().GetOptions()[0]
	badTarget, _ := proto.Clone(selected.GetTarget()).(*runtimev1.CloudModelTarget)
	badTarget.WireDialect = "forged.wire.dialect"
	badIntent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "text.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: record.ConnectorID,
			Target:       badTarget,
		}},
	}
	_, overwriteCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x22, accountID)
	if _, err := svc.OverwriteLocalAppSharedLocalAgentAIConfig(overwriteCtx, &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{
		ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{badIntent},
	}); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("forged shared Cloud implementation code = %s, want InvalidArgument: %v", status.Code(err), err)
	}
	badStored := &runtimev1.AIConfig{
		Owner: aiconfig.LocalAgentSubsystemOwner(), Capabilities: []*runtimev1.AIConfigCapabilityIntent{badIntent},
	}
	if _, _, committed, err := svc.aiConfigStore.Overwrite(context.Background(), accountID, "0", badStored); err != nil || !committed {
		t.Fatalf("seed incompatible shared Cloud intent = committed=%v err=%v", committed, err)
	}
	_, getCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigGet, 0x22, accountID)
	read, err := svc.GetLocalAppSharedLocalAgentAIConfig(getCtx, &runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{})
	effective := read.GetProjection().GetEffectiveSelections()
	if err != nil || len(effective) != 1 ||
		effective[0].GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED {
		t.Fatalf("incompatible stored shared Cloud effective projection = (%+v, %v)", read, err)
	}
}

func TestLocalAppSharedAIConfigListsPresetVoicesFromSharedOwner(t *testing.T) {
	svc, accountID, _ := newLocalAppConfigureTestService(t)
	_, overwriteCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x23, accountID)
	if _, err := svc.OverwriteLocalAppSharedLocalAgentAIConfig(overwriteCtx, &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{
		ExpectedRevision: "0",
		Capabilities:     []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("audio.synthesize")},
	}); err != nil {
		t.Fatalf("OverwriteLocalAppSharedLocalAgentAIConfig: %v", err)
	}
	svc.SetSharedLocalAgentPresetVoiceResolver(sharedPresetVoiceResolverStub{onCall: func(
		ctx context.Context,
		req *runtimev1.ListPresetVoicesRequest,
	) (*runtimev1.ListPresetVoicesResponse, error) {
		if intent, ok := executionintent.FromContext(ctx); !ok || intent.ConfigOwner.GetRuntimeLocalAgentSubsystem() == nil {
			t.Fatal("preset lookup did not capture the shared LocalAgent configuration owner")
		}
		if req.GetAppId() != "nimi.thirdparty.configure" || req.GetSubjectUserId() != accountID {
			t.Fatalf("protected preset request = %+v", req)
		}
		return &runtimev1.ListPresetVoicesResponse{
			ModelResolved: "shared-protected-tts",
			Voices:        []*runtimev1.VoicePresetDescriptor{{VoiceId: "serena", Name: "Serena", SupportedLangs: []string{"zh", "en"}}},
		}, nil
	}})
	_, optionsCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOptions, 0x23, accountID)
	response, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(optionsCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_PresetVoices{
			PresetVoices: &runtimev1.SharedLocalAgentPresetVoiceOptionsQuery{},
		},
	})
	if err != nil || response.GetTruncated() ||
		len(response.GetPresetVoices().GetOptions()) != 1 || response.GetPresetVoices().GetOptions()[0].GetVoiceId() != "serena" {
		t.Fatalf("protected shared preset options = (%+v, %v)", response, err)
	}
}

type sharedVoiceAssetOptionsResolverStub struct {
	list func(context.Context, string, string, int) ([]string, bool, error)
}

func (sharedVoiceAssetOptionsResolverStub) ResolveVoiceAsset(context.Context, string) (*resolvedVoiceAsset, error) {
	return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
}

func (stub sharedVoiceAssetOptionsResolverStub) ListBindableVoiceAssets(
	ctx context.Context,
	appID string,
	ownerUserID string,
	limit int,
) ([]string, bool, error) {
	return stub.list(ctx, appID, ownerUserID, limit)
}

func TestLocalAppSharedAIConfigListsCurrentAppBindableVoiceAssets(t *testing.T) {
	svc, accountID, _ := newLocalAppConfigureTestService(t)
	svc.SetVoiceAssetResolver(sharedVoiceAssetOptionsResolverStub{list: func(
		_ context.Context,
		appID string,
		ownerUserID string,
		limit int,
	) ([]string, bool, error) {
		if appID != "nimi.thirdparty.configure" || ownerUserID != accountID || limit != maxSharedLocalAgentVoiceAssetOptions {
			t.Fatalf("voice asset owner projection = app=%q owner=%q limit=%d", appID, ownerUserID, limit)
		}
		return []string{"voice-asset-a", "voice-asset-b"}, true, nil
	}})
	_, optionsCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOptions, 0x25, accountID)
	response, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(optionsCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_VoiceAssets{
			VoiceAssets: &runtimev1.SharedLocalAgentVoiceAssetOptionsQuery{},
		},
	})
	if err != nil {
		t.Fatalf("ListLocalAppSharedLocalAgentAIConfigOptions(voice assets): %v", err)
	}
	options := response.GetVoiceAssets().GetOptions()
	if !response.GetTruncated() || len(options) != 2 ||
		options[0].GetVoiceAssetId() != "voice-asset-a" || options[1].GetVoiceAssetId() != "voice-asset-b" {
		t.Fatalf("protected shared VoiceAsset options = %+v", response)
	}
}

func TestLocalAppPresetVoiceLookupSeparatesCancellationAndCatalogTimeout(t *testing.T) {
	svc, accountID, _ := newLocalAppConfigureTestService(t)
	_, overwrite := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x24, accountID)
	if _, err := svc.OverwriteLocalAppSharedLocalAgentAIConfig(overwrite, &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{
		ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("audio.synthesize")},
	}); err != nil {
		t.Fatal(err)
	}
	_, parent := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOptions, 0x24, accountID)
	req := &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
		Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_PresetVoices{PresetVoices: &runtimev1.SharedLocalAgentPresetVoiceOptionsQuery{}},
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	svc.SetSharedLocalAgentPresetVoiceResolver(sharedPresetVoiceResolverStub{onCall: func(context.Context, *runtimev1.ListPresetVoicesRequest) (*runtimev1.ListPresetVoicesResponse, error) {
		cancel()
		return nil, status.Error(codes.DeadlineExceeded, "private catalog detail")
	}})
	if _, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(ctx, req); status.Code(err) != codes.Canceled {
		t.Fatalf("caller cancellation: %v", err)
	}
	_, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(parent, req)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT || status.Code(err) != codes.DeadlineExceeded || status.Convert(err).Message() == "private catalog detail" {
		t.Fatalf("catalog timeout: %v", err)
	}
}

func TestLocalAppSharedAIConfigPresetVoiceFailureRemainsTyped(t *testing.T) {
	for name, ownerErr := range map[string]error{
		"missing ErrorInfo": status.Error(codes.FailedPrecondition, "selected Connector is not executable"),
		"unspecified ErrorInfo": grpcerr.WithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED,
		),
		"private model catalog ErrorInfo": grpcerr.WithReasonCode(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_REMOTE_MODEL_CATALOG_STALE,
		),
	} {
		t.Run(name, func(t *testing.T) {
			svc, accountID, _ := newLocalAppConfigureTestService(t)
			_, overwriteCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x24, accountID)
			if _, err := svc.OverwriteLocalAppSharedLocalAgentAIConfig(overwriteCtx, &runtimev1.OverwriteLocalAppSharedLocalAgentAIConfigRequest{
				ExpectedRevision: "0",
				Capabilities:     []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("audio.synthesize")},
			}); err != nil {
				t.Fatalf("OverwriteLocalAppSharedLocalAgentAIConfig: %v", err)
			}
			svc.SetSharedLocalAgentPresetVoiceResolver(sharedPresetVoiceResolverStub{onCall: func(
				context.Context,
				*runtimev1.ListPresetVoicesRequest,
			) (*runtimev1.ListPresetVoicesResponse, error) {
				return nil, ownerErr
			}})
			_, optionsCtx := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOptions, 0x24, accountID)
			_, err := svc.ListLocalAppSharedLocalAgentAIConfigOptions(optionsCtx, &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest{
				Query: &runtimev1.ListLocalAppSharedLocalAgentAIConfigOptionsRequest_PresetVoices{
					PresetVoices: &runtimev1.SharedLocalAgentPresetVoiceOptionsQuery{},
				},
			})
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE {
				t.Fatalf("preset voice owner failure reason = %v (%v), want AI_PROVIDER_UNAVAILABLE", reason, err)
			}
		})
	}
}

func TestLocalAppSharedAIConfigDeniesWithoutExactDecision(t *testing.T) {
	svc, accountID, localAgentRef := newLocalAppConfigureTestService(t)
	if _, err := svc.GetLocalAppSharedLocalAgentAIConfig(context.Background(), &runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("decisionless shared get code = %s", status.Code(err))
	}
	_, wrongOperation := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigOverwrite, 0x31, accountID)
	if _, err := svc.GetLocalAppSharedLocalAgentAIConfig(wrongOperation, &runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("operation-mismatched shared get code = %s", status.Code(err))
	}
	bound, _ := localAppConfigureContext(accountservice.LocalAppOperationSharedAIConfigGet, 0x31, accountID)
	bound.LocalAgentID = localAgentRef
	if _, err := svc.GetLocalAppSharedLocalAgentAIConfig(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), bound),
		&runtimev1.GetLocalAppSharedLocalAgentAIConfigRequest{},
	); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("Agent-bound shared get code = %s", status.Code(err))
	}
}

func TestLocalAppAutonomySnapshotAndCASUpdate(t *testing.T) {
	svc, accountID, localAgentRef := newLocalAppConfigureTestService(t)
	snapshotDecision, snapshotCtx := localAppConfigureContext(accountservice.LocalAppOperationAutonomySnapshot, 0x41, accountID)
	handle := mintLocalAppAgentHandle(snapshotDecision, localAgentRef)
	snapshot, err := svc.GetLocalAppAgentAutonomySnapshot(snapshotCtx, &runtimev1.GetLocalAppAgentAutonomySnapshotRequest{AgentHandle: handle})
	if err != nil {
		t.Fatalf("GetLocalAppAgentAutonomySnapshot: %v", err)
	}
	revision := snapshot.GetProjection().GetAutonomyRevision()
	if revision == 0 {
		t.Fatalf("initial autonomy revision = %d, want Runtime-initialized revision", revision)
	}

	_, updateCtx := localAppConfigureContext(accountservice.LocalAppOperationUpdateAutonomy, 0x41, accountID)
	updated, err := svc.UpdateLocalAppAgentAutonomy(updateCtx, &runtimev1.UpdateLocalAppAgentAutonomyRequest{
		AgentHandle: handle, ExpectedAutonomyRevision: revision,
		Intent: &runtimev1.LocalAppAgentAutonomyIntent{Enabled: proto.Bool(true), Config: &runtimev1.LocalAppAgentAutonomyConfig{
			Mode: runtimev1.LocalAppAgentAutonomyMode_LOCAL_APP_AGENT_AUTONOMY_MODE_LOW, DailyTokenBudget: 1000, MaxBackgroundOutputTokens: 100,
		}},
	})
	if err != nil || !updated.GetProjection().GetEnabled() || updated.GetProjection().GetAutonomyRevision() != revision+1 {
		t.Fatalf("autonomy CAS update = (%+v, %v)", updated, err)
	}

	_, err = svc.UpdateLocalAppAgentAutonomy(updateCtx, &runtimev1.UpdateLocalAppAgentAutonomyRequest{
		AgentHandle: handle, ExpectedAutonomyRevision: revision,
		Intent: &runtimev1.LocalAppAgentAutonomyIntent{Enabled: proto.Bool(false)},
	})
	if status.Code(err) != codes.Aborted {
		t.Fatalf("stale autonomy update code = %s, err=%v", status.Code(err), err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AGENT_AUTONOMY_REVISION_CONFLICT {
		t.Fatalf("stale autonomy reason = %s, %v", reason, ok)
	}

	reread, err := svc.GetLocalAppAgentAutonomySnapshot(snapshotCtx, &runtimev1.GetLocalAppAgentAutonomySnapshotRequest{AgentHandle: handle})
	if err != nil || !reread.GetProjection().GetEnabled() ||
		reread.GetProjection().GetAutonomyRevision() != revision+1 ||
		reread.GetProjection().GetConfig().GetDailyTokenBudget() != 1000 {
		t.Fatalf("autonomy reread = (%+v, %v)", reread.GetProjection(), err)
	}
}

func TestLocalAppAutonomyUpdateRejectsHandleAndOperationDrift(t *testing.T) {
	svc, accountID, localAgentRef := newLocalAppConfigureTestService(t)
	snapshotDecision, _ := localAppConfigureContext(accountservice.LocalAppOperationAutonomySnapshot, 0x51, accountID)
	handle := mintLocalAppAgentHandle(snapshotDecision, localAgentRef)

	foreignDecision, foreignCtx := localAppConfigureContext(accountservice.LocalAppOperationAutonomySnapshot, 0x51, "account-foreign")
	foreignHandle := mintLocalAppAgentHandle(foreignDecision, localAgentRef)
	if _, err := svc.GetLocalAppAgentAutonomySnapshot(foreignCtx, &runtimev1.GetLocalAppAgentAutonomySnapshotRequest{AgentHandle: foreignHandle}); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("cross-account snapshot code = %s", status.Code(err))
	}
	if _, err := svc.GetLocalAppAgentAutonomySnapshot(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), snapshotDecision),
		&runtimev1.GetLocalAppAgentAutonomySnapshotRequest{AgentHandle: "agent_ref_forged"},
	); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("forged handle snapshot code = %s", status.Code(err))
	}

	_, updateCtx := localAppConfigureContext(accountservice.LocalAppOperationUpdateAutonomy, 0x51, accountID)
	if _, err := svc.UpdateLocalAppAgentAutonomy(updateCtx, &runtimev1.UpdateLocalAppAgentAutonomyRequest{
		AgentHandle: handle, ExpectedAutonomyRevision: 1,
		Intent: &runtimev1.LocalAppAgentAutonomyIntent{Enabled: proto.Bool(true)},
	}); err != nil {
		t.Fatalf("handle must remain valid across operations of one session: %v", err)
	}
	snapshotDecision.Operation = accountservice.LocalAppOperationUpdateAutonomy
	if _, err := svc.GetLocalAppAgentAutonomySnapshot(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), snapshotDecision),
		&runtimev1.GetLocalAppAgentAutonomySnapshotRequest{AgentHandle: handle},
	); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("operation-mismatched snapshot code = %s", status.Code(err))
	}
}

func TestLocalAppPresentationCommitKeepsPreviousProfileRestoreCarrier(t *testing.T) {
	svc, accountID, localAgentRef := newLocalAppConfigureTestService(t)
	snapshotDecision, snapshotCtx := localAppConfigureContext(accountservice.LocalAppOperationPresentationSnapshot, 0x61, accountID)
	handle := mintLocalAppAgentHandle(snapshotDecision, localAgentRef)
	before, err := svc.GetLocalAppAgentPresentationSnapshot(snapshotCtx, &runtimev1.GetLocalAppAgentPresentationSnapshotRequest{AgentHandle: handle})
	if err != nil {
		t.Fatalf("GetLocalAppAgentPresentationSnapshot: %v", err)
	}
	if before.GetProjection().GetPresentationRevision() != 0 || before.GetProjection().GetProfile() != nil {
		t.Fatalf("fresh presentation projection = %+v, want revision zero without profile", before.GetProjection())
	}
	_, commitCtx := localAppConfigureContext(accountservice.LocalAppOperationCommitPresentation, 0x61, accountID)
	first, err := commitStreamFixture(t, svc, commitCtx, &presentationCommitFixture{
		AgentHandle: handle, ExpectedPresentationRevision: 0,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{
			ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum(),
		}},
		ImportedAssets: []*presentationTestMaterial{testPresentationVRMMaterial()},
	})
	if err != nil || first.GetProjection().GetPresentationRevision() != 1 {
		t.Fatalf("initial presentation commit = (%+v, %v)", first, err)
	}
	if first.GetProjection().GetProfile().GetAvatarAssetRef() == "" || first.GetProjection().GetPreviousProfile() != nil {
		t.Fatalf("initial commit projection = %+v, want imported avatar without previous profile", first.GetProjection())
	}

	second, err := commitStreamFixture(t, svc, commitCtx, &presentationCommitFixture{
		AgentHandle: handle, ExpectedPresentationRevision: 1,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{
			ContentFormat:  runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum(),
			AvatarAssetRef: proto.String(first.GetProjection().GetProfile().GetAvatarAssetRef()),
			IdlePreset:     proto.String("idle-breathe"),
		}},
	})
	if err != nil || second.GetProjection().GetPresentationRevision() != 2 {
		t.Fatalf("second presentation commit = (%+v, %v)", second, err)
	}
	restored := second.GetProjection().GetPreviousProfile()
	if restored == nil || restored.GetAvatarAssetRef() != first.GetProjection().GetProfile().GetAvatarAssetRef() {
		t.Fatalf("previous profile restore carrier = %+v, want first committed profile", restored)
	}

	_, err = commitStreamFixture(t, svc, commitCtx, &presentationCommitFixture{
		AgentHandle: handle, ExpectedPresentationRevision: 1,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{
			ContentFormat: runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM.Enum(),
		}},
	})
	if status.Code(err) != codes.Aborted {
		t.Fatalf("stale presentation commit code = %s, err=%v", status.Code(err), err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AGENT_PRESENTATION_REVISION_CONFLICT {
		t.Fatalf("stale presentation reason = %s, %v", reason, ok)
	}
}

func TestLocalAppPresentationVoiceOnlyPatchUsesCanonicalProfileWithoutAvatarProjection(t *testing.T) {
	svc, accountID, localAgentRef := newLocalAppConfigureTestService(t)
	decision, commitCtx := localAppConfigureContext(accountservice.LocalAppOperationCommitPresentation, 0x62, accountID)
	handle := mintLocalAppAgentHandle(decision, localAgentRef)

	voiceOnly, err := commitStreamFixture(t, svc, commitCtx, &presentationCommitFixture{
		AgentHandle: handle, ExpectedPresentationRevision: 0,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{
			DefaultVoiceReference: proto.String("preset_voice_id:serena"),
		}},
	})
	if err != nil {
		t.Fatalf("voice-only presentation commit: %v", err)
	}
	projection := voiceOnly.GetProjection()
	if projection.GetProfile() == nil || projection.GetProfile().GetContentFormat() != runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_UNSPECIFIED ||
		projection.GetProfile().GetAvatarAssetRef() != "" || projection.GetDefaultVoiceReference() != "preset_voice_id:serena" ||
		projection.GetAvatarAutoplay() || projection.GetPresentationRevision() != 1 {
		t.Fatalf("voice-only LocalApp projection = %+v", projection)
	}
	stored, err := svc.agentByID(localAgentRef)
	if err != nil || stored.Agent.GetPresentationProfile().GetContentFormat() != runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_UNSPECIFIED ||
		stored.Agent.GetPresentationProfile().GetDefaultVoiceReference() != "preset_voice_id:serena" {
		t.Fatalf("voice-only Runtime profile = (%+v, %v)", stored.Agent.GetPresentationProfile(), err)
	}

	autoplay, err := commitStreamFixture(t, svc, commitCtx, &presentationCommitFixture{
		AgentHandle: handle, ExpectedPresentationRevision: 1,
		Intent: &runtimev1.LocalAppAgentPresentationIntent{Patch: &runtimev1.AgentPresentationProfilePatch{
			AvatarAutoplay: proto.Bool(true),
		}},
	})
	previous := autoplay.GetProjection().GetPreviousProfile()
	if err != nil || autoplay.GetProjection().GetProfile() == nil || autoplay.GetProjection().GetProfile().GetContentFormat() != runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_UNSPECIFIED ||
		previous != nil ||
		!autoplay.GetProjection().GetAvatarAutoplay() ||
		autoplay.GetProjection().GetDefaultVoiceReference() != "preset_voice_id:serena" || autoplay.GetProjection().GetPresentationRevision() != 2 {
		t.Fatalf("voice/autoplay LocalApp projection = (%+v, %v)", autoplay.GetProjection(), err)
	}
}
