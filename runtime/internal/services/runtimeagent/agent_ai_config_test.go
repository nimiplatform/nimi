package runtimeagent

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	aicatalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aiprofile"
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type sharedPresetVoiceResolverStub struct {
	onCall func(context.Context, *runtimev1.ListPresetVoicesRequest) (*runtimev1.ListPresetVoicesResponse, error)
}

func (s sharedPresetVoiceResolverStub) ListPresetVoicesForCapturedIntent(
	ctx context.Context,
	req *runtimev1.ListPresetVoicesRequest,
) (*runtimev1.ListPresetVoicesResponse, error) {
	return s.onCall(ctx, req)
}

const runtimeAgentAIConfigTestEmbedModel = "local/test-embedding"

func newSharedAIConfigTestService(t *testing.T) *Service {
	t.Helper()
	localStatePath := filepath.Join(t.TempDir(), "local-state.json")
	svc, closeFn := openRuntimeAgentTestComposition(t, localStatePath)
	t.Cleanup(closeFn)
	svc.SetAIConfigStore(aiconfig.NewMemoryStore())
	svc.SetAIProfileStore(aiprofile.NewMemoryStore())
	svc.SetMachineLocalExecutionResolver(sharedAIConfigLocalResolver{})
	return svc
}

type sharedAIConfigLocalResolver struct{}

type missingSharedLoadoutProjectionResolver struct{}

func (missingSharedLoadoutProjectionResolver) ProjectSelectedLocalLoadout(_ context.Context, contract string) (localexecution.LoadoutOption, bool, error) {
	return localexecution.LoadoutOption{
		LoadoutID: "loadout-deleted", CapabilityContract: contract,
		ValidationState: runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED,
		Reasons:         []runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND},
	}, true, nil
}

func (missingSharedLoadoutProjectionResolver) ResolveSelectedLocalExecution(string) (*localexecution.SelectedLocalExecution, error) {
	return nil, nil
}

func (missingSharedLoadoutProjectionResolver) ResolveLocalExecution(string, string) (*localexecution.SelectedLocalExecution, error) {
	return nil, nil
}

func (sharedAIConfigLocalResolver) ProjectSelectedLocalLoadout(_ context.Context, contract string) (localexecution.LoadoutOption, bool, error) {
	selected, err := (sharedAIConfigLocalResolver{}).ResolveSelectedLocalExecution(contract)
	if err != nil {
		return localexecution.LoadoutOption{}, false, err
	}
	return localexecution.LoadoutOption{
		LoadoutID: selected.LoadoutID, DisplayName: selected.DisplayName,
		CapabilityContract: contract, Implementation: selected.DriverIdentity,
		ValidationState: runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED,
	}, true, nil
}

func (sharedAIConfigLocalResolver) ResolveSelectedLocalExecution(contract string) (*localexecution.SelectedLocalExecution, error) {
	return (sharedAIConfigLocalResolver{}).ResolveLocalExecution(contract, "loadout-"+contract)
}

func (sharedAIConfigLocalResolver) ResolveLocalExecution(contract string, loadoutRef string) (*localexecution.SelectedLocalExecution, error) {
	return &localexecution.SelectedLocalExecution{
		LoadoutID: loadoutRef, CapabilityContract: contract, DisplayName: loadoutRef,
		DriverIdentity: &runtimev1.CapabilityImplementationIdentity{
			ImplementationId: "test.local", DriverId: "test", DriverDialect: "test/local/v1",
		},
	}, nil
}

func sharedAIConfigTestContext(accountID, appID string) (context.Context, *runtimev1.AgentRequestContext) {
	return authn.WithIdentity(context.Background(), &authn.Identity{SubjectUserID: accountID}), &runtimev1.AgentRequestContext{
		AppId: appID, SubjectUserId: accountID, OwnerUserId: accountID,
	}
}

func sharedLocalIntent(contract string) *runtimev1.AIConfigCapabilityIntent {
	return &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: contract,
		Route: &runtimev1.AIConfigCapabilityIntent_Local{
			Local: &runtimev1.AIConfigLocalIntent{},
		},
	}
}

func TestSharedLocalAgentAIConfigOverwriteAndGetUseSingularOwner(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	overwritten, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context:          requestContext,
		ExpectedRevision: "0",
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{
			sharedLocalIntent("text.generate"),
		},
	})
	if err != nil {
		t.Fatalf("OverwriteSharedLocalAgentAIConfig: %v", err)
	}
	if overwritten.GetConfig().GetOwner().GetRuntimeLocalAgentSubsystem() == nil {
		t.Fatalf("shared owner = %+v", overwritten.GetConfig().GetOwner())
	}
	if !overwritten.GetCommitted() || overwritten.GetRevision() == "" || overwritten.GetRevision() == aiconfig.InitialRevision {
		t.Fatalf("overwrite result = %+v", overwritten)
	}
	got, err := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: requestContext})
	if err != nil {
		t.Fatalf("GetSharedLocalAgentAIConfig: %v", err)
	}
	if len(got.GetConfig().GetCapabilities()) != 1 || got.GetConfig().GetCapabilities()[0].GetCapabilityContract() != "text.generate" {
		t.Fatalf("shared config = %+v", got.GetConfig())
	}
}

func TestSharedLocalAgentAIConfigEffectiveSelectionFollowsMachineWithoutRevisionChange(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	contract := capabilitydriver.LlamaCapabilityContract
	projections := map[string]*localexecution.SelectedLocalExecution{
		contract: machineLocalExecutionProjectionForTest("loadout-a", contract, "Model A", nil),
	}
	svc.SetMachineLocalExecutionResolver(machineLocalExecutionResolverStub{projections: projections})
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	written, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: requestContext, ExpectedRevision: "0",
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent(contract)},
	})
	if err != nil || written.GetRevision() == "" || written.GetRevision() == aiconfig.InitialRevision {
		t.Fatalf("shared Local write = %+v, %v", written, err)
	}
	assertLoadout := func(loadoutID string) {
		t.Helper()
		read, readErr := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: requestContext})
		if readErr != nil || read.GetRevision() != written.GetRevision() || len(read.GetEffectiveSelections()) != 1 ||
			read.GetEffectiveSelections()[0].GetLocal().GetLoadoutRef() != loadoutID {
			t.Fatalf("shared effective selection = %+v, %v", read, readErr)
		}
	}
	assertLoadout("loadout-a")
	projections[contract] = machineLocalExecutionProjectionForTest("loadout-b", contract, "Model B", nil)
	assertLoadout("loadout-b")
}

func TestSharedLocalAgentAIConfigEffectiveSelectionBlocksFeatureIncompatibleLoadout(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	contract := capabilitydriver.LlamaCapabilityContract
	selected := machineLocalExecutionProjectionForTest("loadout-feature-mismatch", contract, "Model", nil)
	selected.ImplementationSupportedFeatures = []string{"input.audio", "input.image"}
	selected.ConfiguredFeatures = []string{"input.audio"}
	svc.SetMachineLocalExecutionResolver(machineLocalExecutionResolverStub{projections: map[string]*localexecution.SelectedLocalExecution{
		contract: selected,
	}})
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	intent := sharedLocalIntent(contract)
	intent.RequiredFeatures = []string{"input.image"}
	if _, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: requestContext, ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{intent},
	}); err != nil {
		t.Fatalf("OverwriteSharedLocalAgentAIConfig: %v", err)
	}
	read, err := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: requestContext})
	selection := read.GetEffectiveSelections()[0]
	local := selection.GetLocal()
	if err != nil || selection.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED ||
		len(selection.GetReasons()) != 1 || selection.GetReasons()[0] != runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH.String() ||
		local.GetLoadoutRef() != selected.LoadoutID ||
		len(local.GetImplementationSupportedFeatures()) != 2 || local.GetImplementationSupportedFeatures()[1] != "input.image" ||
		len(local.GetConfiguredFeatures()) != 1 || local.GetConfiguredFeatures()[0] != "input.audio" {
		t.Fatalf("shared feature-incompatible effective selection = %+v, %v", selection, err)
	}
}

func TestSharedLocalAgentAIConfigMissingLoadoutTakesPrecedenceOverFeatureMismatch(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	svc.SetMachineLocalExecutionResolver(missingSharedLoadoutProjectionResolver{})
	contract := capabilitydriver.LlamaCapabilityContract
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	intent := sharedLocalIntent(contract)
	intent.RequiredFeatures = []string{"input.image"}
	if _, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: requestContext, ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{intent},
	}); err != nil {
		t.Fatalf("OverwriteSharedLocalAgentAIConfig: %v", err)
	}
	read, err := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: requestContext})
	selection := read.GetEffectiveSelections()[0]
	if err != nil || selection.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_MISSING ||
		len(selection.GetReasons()) != 1 || selection.GetReasons()[0] != runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND.String() {
		t.Fatalf("shared missing Loadout effective selection = %+v, %v", selection, err)
	}
}

func TestSharedLocalAgentAIConfigGetMissingIsTyped(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	projection, err := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: requestContext})
	if err != nil || projection.GetConfig() != nil || projection.GetRevision() != "0" {
		t.Fatalf("missing projection = %+v err=%v", projection, err)
	}
	assertLocalAgentParticipation(t, projection.GetParticipation())
}

func TestSharedLocalAgentPresetVoiceOptionsCaptureOwnerRouteAndBoundProjection(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	if _, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: requestContext, ExpectedRevision: "0",
		Capabilities: []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("audio.synthesize")},
	}); err != nil {
		t.Fatalf("OverwriteSharedLocalAgentAIConfig: %v", err)
	}
	svc.SetSharedLocalAgentPresetVoiceResolver(sharedPresetVoiceResolverStub{onCall: func(
		captured context.Context,
		req *runtimev1.ListPresetVoicesRequest,
	) (*runtimev1.ListPresetVoicesResponse, error) {
		intent, ok := executionintent.FromContext(captured)
		if !ok || !intent.IsLocal() || intent.CapabilityContract != "audio.synthesize" {
			t.Fatalf("captured shared intent = %+v, ok=%v", intent, ok)
		}
		if req.GetAppId() != "nimi.desktop" || req.GetSubjectUserId() != "account-a" {
			t.Fatalf("preset request = %+v", req)
		}
		voices := make([]*runtimev1.VoicePresetDescriptor, 0, sharedAIConfigOptionsLimit+1)
		for index := 0; index < sharedAIConfigOptionsLimit+1; index++ {
			voices = append(voices, &runtimev1.VoicePresetDescriptor{
				VoiceId: fmt.Sprintf("voice-%03d", index), Name: fmt.Sprintf("Voice %03d", index), SupportedLangs: []string{"en"},
				Labels: map[string]string{"private-route": "must-not-project"}, Category: "provider-category", PreviewAudioUri: "https://example.invalid/private-preview",
			})
		}
		return &runtimev1.ListPresetVoicesResponse{Voices: voices, ModelResolved: "shared-local-tts"}, nil
	}})
	response, err := svc.ListSharedLocalAgentAIConfigOptions(ctx, &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest{
		Context: requestContext,
		Query: &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest_PresetVoices{
			PresetVoices: &runtimev1.SharedLocalAgentPresetVoiceOptionsQuery{},
		},
	})
	if err != nil {
		t.Fatalf("ListSharedLocalAgentAIConfigOptions preset voices: %v", err)
	}
	if !response.GetTruncated() || len(response.GetPresetVoices().GetOptions()) != sharedAIConfigOptionsLimit {
		t.Fatalf("bounded preset options = %+v", response)
	}
	options := response.GetPresetVoices().GetOptions()
	if options[0].GetVoiceId() != "voice-000" || options[len(options)-1].GetVoiceId() != "voice-099" ||
		options[0].ProtoReflect().Descriptor().Fields().Len() != 3 {
		t.Fatalf("stable sanitized preset options = %+v", options)
	}
}

func assertLocalAgentParticipation(t *testing.T, rows []*runtimev1.LocalAgentCapabilityParticipation) {
	t.Helper()
	want := []struct {
		role       runtimev1.LocalAgentCapabilityParticipationRole
		capability string
	}{
		{runtimev1.LocalAgentCapabilityParticipationRole_LOCAL_AGENT_CAPABILITY_PARTICIPATION_ROLE_CONVERSATION_PRIMARY, "text.generate"},
		{runtimev1.LocalAgentCapabilityParticipationRole_LOCAL_AGENT_CAPABILITY_PARTICIPATION_ROLE_MEMORY_EMBEDDING, "text.embed"},
		{runtimev1.LocalAgentCapabilityParticipationRole_LOCAL_AGENT_CAPABILITY_PARTICIPATION_ROLE_CONVERSATION_INPUT_VOICE, "audio.transcribe"},
		{runtimev1.LocalAgentCapabilityParticipationRole_LOCAL_AGENT_CAPABILITY_PARTICIPATION_ROLE_CONVERSATION_OUTPUT_VOICE, "audio.synthesize"},
		{runtimev1.LocalAgentCapabilityParticipationRole_LOCAL_AGENT_CAPABILITY_PARTICIPATION_ROLE_CONVERSATION_REALTIME, "realtime.interact"},
		{runtimev1.LocalAgentCapabilityParticipationRole_LOCAL_AGENT_CAPABILITY_PARTICIPATION_ROLE_CONVERSATION_ACTION_IMAGE, "image.generate"},
	}
	if len(rows) != len(want) {
		t.Fatalf("participation rows = %+v", rows)
	}
	for index := range want {
		if rows[index].GetRole() != want[index].role || rows[index].GetCapabilityContract() != want[index].capability {
			t.Fatalf("participation row %d = %+v want=%+v", index, rows[index], want[index])
		}
	}
}

func TestSharedLocalAgentAIConfigRejectsPerAgentSelectors(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	requestContext.LocalAgentRef = "local-agent:forbidden"
	_, err := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
		Context: requestContext, ExpectedRevision: "0", Capabilities: []*runtimev1.AIConfigCapabilityIntent{sharedLocalIntent("text.generate")},
	})
	if status.Code(err) != codes.InvalidArgument {
		t.Fatalf("code = %s, want InvalidArgument: %v", status.Code(err), err)
	}
}

func TestSharedLocalAgentAIConfigProjectsSupportsLiveDiscovery(t *testing.T) {
	svc := newSharedAIConfigTestService(t)
	modelCatalog, err := aicatalog.NewResolver(aicatalog.ResolverConfig{})
	if err != nil {
		t.Fatal(err)
	}
	connectorStore := connector.NewConnectorStoreWithMemorySecrets(t.TempDir())
	openAIRecord, err := connectorStore.Create(connector.ConnectorRecord{
		ConnectorID: "connector-live-openai",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "account-a",
		Provider:    "openai",
		Label:       "OpenAI Live",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "sk-test")
	if err != nil {
		t.Fatal(err)
	}
	minimaxRecord, err := connectorStore.Create(connector.ConnectorRecord{
		ConnectorID: "connector-static-minimax",
		Kind:        runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED,
		OwnerType:   runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER,
		OwnerID:     "account-a",
		Provider:    "minimax",
		Label:       "MiniMax Static",
		Status:      runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE,
	}, "mm-test")
	if err != nil {
		t.Fatal(err)
	}
	svc.SetConnectorStore(connectorStore)
	svc.SetModelCatalog(modelCatalog)

	ctx, requestContext := sharedAIConfigTestContext("account-a", "nimi.desktop")
	optionsResp, err := svc.ListSharedLocalAgentAIConfigOptions(ctx, &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest{
		Context: requestContext,
		Query: &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest_CloudConnectors{
			CloudConnectors: &runtimev1.AIConfigCloudConnectorOptionsQuery{CapabilityContract: "text.generate"},
		},
	})
	if err != nil {
		t.Fatalf("ListSharedLocalAgentAIConfigOptions(CloudConnectors): %v", err)
	}
	byConnector := make(map[string]*runtimev1.AIConfigCloudConnectorProjection)
	for _, option := range optionsResp.GetCloudConnectors().GetOptions() {
		byConnector[option.GetConnectorRef()] = option
	}
	if !byConnector[openAIRecord.ConnectorID].GetSupportsLiveDiscovery() {
		t.Fatalf("expected openai connector option SupportsLiveDiscovery=true, got %+v", byConnector[openAIRecord.ConnectorID])
	}
	if byConnector[minimaxRecord.ConnectorID] == nil || byConnector[minimaxRecord.ConnectorID].GetSupportsLiveDiscovery() {
		t.Fatalf("expected minimax connector option SupportsLiveDiscovery=false, got %+v", byConnector[minimaxRecord.ConnectorID])
	}

	assertEffectiveLiveDiscovery := func(connectorRef string, expectedRevision string, want bool) string {
		t.Helper()
		targetsResp, targetErr := svc.ListSharedLocalAgentAIConfigOptions(ctx, &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest{
			Context: requestContext,
			Query: &runtimev1.ListSharedLocalAgentAIConfigOptionsRequest_CloudTargets{
				CloudTargets: &runtimev1.AIConfigCloudTargetOptionsQuery{
					CapabilityContract: "text.generate",
					ConnectorRef:       connectorRef,
				},
			},
		})
		if targetErr != nil || len(targetsResp.GetCloudTargets().GetOptions()) == 0 {
			t.Fatalf("ListSharedLocalAgentAIConfigOptions(CloudTargets %s) = (%+v, %v)", connectorRef, targetsResp, targetErr)
		}
		target := targetsResp.GetCloudTargets().GetOptions()[0].GetTarget()
		written, writeErr := svc.OverwriteSharedLocalAgentAIConfig(ctx, &runtimev1.OverwriteSharedLocalAgentAIConfigRequest{
			Context:          requestContext,
			ExpectedRevision: expectedRevision,
			Capabilities: []*runtimev1.AIConfigCapabilityIntent{{
				CapabilityContract: "text.generate",
				Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
					ConnectorRef: connectorRef,
					Target:       target,
				}},
			}},
		})
		if writeErr != nil || !written.GetCommitted() {
			t.Fatalf("OverwriteSharedLocalAgentAIConfig(%s) = (%+v, %v)", connectorRef, written, writeErr)
		}
		read, readErr := svc.GetSharedLocalAgentAIConfig(ctx, &runtimev1.GetSharedLocalAgentAIConfigRequest{Context: requestContext})
		if readErr != nil || len(read.GetEffectiveSelections()) != 1 {
			t.Fatalf("GetSharedLocalAgentAIConfig(%s) = (%+v, %v)", connectorRef, read, readErr)
		}
		projectedConnector := read.GetEffectiveSelections()[0].GetCloud().GetConnector()
		if projectedConnector == nil || projectedConnector.GetSupportsLiveDiscovery() != want {
			t.Fatalf("effective selection cloud connector for %s = %+v, want SupportsLiveDiscovery=%v", connectorRef, projectedConnector, want)
		}
		return written.GetRevision()
	}

	rev := assertEffectiveLiveDiscovery(openAIRecord.ConnectorID, "0", true)
	assertEffectiveLiveDiscovery(minimaxRecord.ConnectorID, rev, false)
}

// Retired per-Agent AIConfig setup calls in unrelated Runtime behavior tests
// no longer mutate product configuration. Those tests install their own
// executor doubles and must not infer shared AIConfig from an Agent identity.
func configureRuntimeAgentTestAIConfig(t *testing.T, svc *Service, requestContext *runtimev1.AgentRequestContext) {
	t.Helper()
	upsertPublicChatTestAgentAIConfigForContext(t, svc, requestContext)
}
