package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
	"testing"
)

func TestSelectedLocalVoiceResourceProjectsTypedSpeechReferenceInputs(t *testing.T) {
	registry := capabilitydriver.NewProductionRegistry()
	id := &runtimev1.CapabilityImplementationIdentity{
		ImplementationId: capabilitydriver.Qwen3VoiceLibraryImplementationID,
		DriverId:         capabilitydriver.Qwen3TTSDriverID,
		DriverDialect:    capabilitydriver.Qwen3VoiceLibraryDriverDialect,
	}
	s := &Service{capabilityDrivers: registry}
	option := localexecution.LoadoutOption{
		CapabilityContract: "voice.create",
		RecipeID:           capabilitydriver.Qwen3VoiceLibraryRecipeID,
		ConfiguredFeatures: []string{"input.audio", "input.text"},
		Implementation:     id,
	}
	result := s.projectLocalResourceProjection(option)
	if result == nil || result.GetCapabilityProfile() == nil || result.GetCapabilityProfile().GetSpeech() == nil {
		t.Fatalf("local resource projection missing typed SpeechCapabilityProfile: %+v", result)
	}
	profile := result.GetCapabilityProfile()
	speech := profile.GetSpeech()
	if !speech.GetSupportsVoiceCloning() || speech.GetReferenceTextMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL {
		t.Fatalf("selected resource lost typed Driver reference-audio support: %+v", speech)
	}
	if len(profile.GetInputRoles()) != 1 || profile.GetInputRoles()[0].GetRole() != runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE || profile.GetInputRoles()[0].GetMediaKind() != runtimev1.MediaKind_MEDIA_KIND_AUDIO {
		t.Fatalf("selected resource lost typed reference input role: %+v", profile.GetInputRoles())
	}

	unknown := proto.Clone(id).(*runtimev1.CapabilityImplementationIdentity)
	unknown.DriverDialect = "unknown"
	unknownOption := localexecution.LoadoutOption{
		CapabilityContract: "voice.create",
		ConfiguredFeatures: []string{"input.audio", "input.text"},
		Implementation:     unknown,
	}
	if proj := s.projectLocalResourceProjection(unknownOption); proj != nil && (proj.GetState() != runtimev1.AIConfigEffectiveState_AI_CONFIG_EFFECTIVE_STATE_BLOCKED || proj.GetCapabilityProfile().GetSpeech() != nil || proj.GetCapabilityProfile().GetWireDialect() != "") {
		t.Fatalf("unknown Driver fabricated CapabilityProfile: %+v", proj)
	}
}

func TestCommittedCloudVoiceResourcePreservesOptionInputCapabilities(t *testing.T) {
	const appID = "app.cloud-voice-input"
	fixture := newManagedCloudScenarioTestFixture(t, "dashscope", "qwen-audio-3.0-tts-plus", "https://dashscope.aliyuncs.com/compatible-mode/v1", Config{})
	response, err := fixture.service.ListAppAIConfigOptions(localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigOptionsList), &runtimev1.ListAppAIConfigOptionsRequest{
		Query: &runtimev1.ListAppAIConfigOptionsRequest_CloudTargets{CloudTargets: &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: "voice.create", ConnectorRef: fixture.connectorID, Search: "qwen-audio-3.0-tts-plus"}},
	})
	if err != nil || len(response.GetCloudTargets().GetOptions()) != 1 {
		t.Fatalf("options: %v %v", response, err)
	}
	option := response.GetCloudTargets().GetOptions()[0]
	intent := &runtimev1.AIConfigCapabilityIntent{CapabilityContract: "voice.create", Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: option.ConnectorRef, Target: option.Target}}}
	_, err = fixture.service.OverwriteAppAIConfig(localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigOverwrite), &runtimev1.OverwriteAppAIConfigRequest{Config: ownerlessAppAIConfig(intent), ExpectedRevision: "0"})
	if err != nil {
		t.Fatal(err)
	}
	read, err := fixture.service.GetAppAIConfig(localAppAIConfigContext("user-001", appID, accountservice.LocalAppOperationAppAIConfigRead), &runtimev1.GetAppAIConfigRequest{})
	if err != nil || len(read.GetEffectiveSelections()) != 1 {
		t.Fatalf("read: %v %v", read, err)
	}
	selected := read.GetEffectiveSelections()[0].GetCloud().GetTarget()
	if !proto.Equal(selected, option) {
		t.Fatalf("committed resource lost safe option metadata: selected=%v option=%v", selected, option)
	}
	if len(selected.SupportedFeatures) != 2 {
		t.Fatalf("voice source capabilities absent: %v", selected)
	}
}
