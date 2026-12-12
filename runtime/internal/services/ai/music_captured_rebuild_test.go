package ai

import (
	"context"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
)

func TestMusicVideoCapturedAssemblyRebuildRetainsEffectiveInputs(t *testing.T) {
	target := &runtimev1.CloudModelTarget{
		Provider:     "elevenlabs",
		ModelId:      "music_v2_5",
		WireDialect:  nimillm.DialectElevenLabsMusic,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
	}
	identity := &runtimev1.CapabilityImplementationIdentity{ImplementationId: "cloud.music.generate.elevenlabs", DriverId: "nimi.runtime.driver.elevenlabs", DriverDialect: "provider/media-v1"}
	request := &runtimev1.SubmitScenarioJobRequest{Head: &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "account"}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_MusicGenerate{MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{Prompt: "scene", DurationSeconds: 600, Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_VIDEO, "clip")}}}}}
	record := connector.ConnectorRecord{ConnectorID: "connector", Provider: "elevenlabs", OwnerID: "account", OwnerType: runtimev1.ConnectorOwnerType_CONNECTOR_OWNER_TYPE_REALM_USER, Kind: runtimev1.ConnectorKind_CONNECTOR_KIND_REMOTE_MANAGED, Status: runtimev1.ConnectorStatus_CONNECTOR_STATUS_ACTIVE, HasCredential: true}
	assembly, err := newCloudResolvedAssembly(cloudResolvedRequestMedia, "music.generate", identity, target, record, nil, nil, request, request.ExecutionMode, cloudMediaStreamNone, "trace", "app", "account", nil)
	if err != nil {
		t.Fatal(err)
	}
	videoBytes := []byte("owned-capture-fixture")
	assembly.Inputs = []mediacustody.CapturedInput{{
		Role:          mediacustody.RoleReference,
		MediaKind:     mediacustody.MediaKindVideo,
		Ordinal:       0,
		SourceKind:    mediacustody.SourceKindArtifact,
		ArtifactID:    "clip",
		CustodyBodyID: "music-rebuild-in-0",
		MIMEType:      "video/mp4",
		SHA256:        sha256HexOf(videoBytes),
		SizeBytes:     int64(len(videoBytes)),
		Attributes:    map[string]string{"cloud_slot": cloudSlotMusicVideoReference},
	}}
	assembly.CredentialCustodyRef = "custody"
	svc := &Service{}
	rebuilt, err := svc.cloudMediaEffectiveInputsFromResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	rebuiltVideos := cloudInputsForSlot(rebuilt.resolvedAssembly, cloudSlotMusicVideoReference)
	origVideos := cloudInputsForSlot(assembly, cloudSlotMusicVideoReference)
	if rebuilt.request.GetSpec().GetMusicGenerate().GetDurationSeconds() != 600 ||
		len(rebuiltVideos) != 1 || len(origVideos) != 1 ||
		rebuiltVideos[0].ArtifactID != origVideos[0].ArtifactID ||
		rebuiltVideos[0].CustodyBodyID != origVideos[0].CustodyBodyID ||
		rebuiltVideos[0].SHA256 != origVideos[0].SHA256 {
		t.Fatal("captured inputs changed during rebuild")
	}
	if _, err = svc.cloudMediaEffectiveInputsFromResolvedAssembly(rebuilt.resolvedAssembly); err != nil {
		t.Fatal("second captured reconstruction failed", err)
	}
	_ = context.Background()
}
