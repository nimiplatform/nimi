package ai

import (
	"context"
	"encoding/binary"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func TestSpleeterCapturedPythonIdentityRehydratesAndRejectsDrift(t *testing.T) {
	svc := newTestService(nil)
	svc.localSpeechStagingRoot = t.TempDir()
	installDiskCaptureOwnerForTest(t, svc)
	root := t.TempDir()
	model := filepath.Join(root, "model")
	profile := filepath.Join(root, "profile")
	metaSHA := strings.Repeat("b", 64)
	contentID := "sha256:" + strings.Repeat("c", 64)
	req, reason := (capabilitydriver.SpleeterDriver{}).ProjectRecipe(capabilitydriver.SpleeterRecipe2, nil, nil)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		t.Fatal(reason)
	}
	selected := &localexecution.SelectedLocalExecution{Configured: true, LoadoutID: "spleeter-loadout", CapabilityContract: capabilitydriver.AudioSeparateContract, RecipeID: capabilitydriver.SpleeterRecipe2, RecipeRevision: "1", DriverIdentity: (&capabilitydriver.Identity{ImplementationID: capabilitydriver.SpleeterImplementationID, DriverID: capabilitydriver.SpleeterDriverID, DriverDialect: capabilitydriver.SpleeterDriverDialect}).Proto(), Requirements: req,
		ExactBindings:          []localexecution.ExactBinding{{RequirementID: capabilitydriver.DemucsModelRequirementID, RequirementRole: capabilitydriver.LocalCapabilityRequirementRoleMain, ModelAssetID: "spleeter-model", AbsolutePath: filepath.Join(model, "model.meta"), BundleDir: model, DeclaredFiles: []string{"checkpoint", "model.data-00000-of-00001", "model.index", "model.meta"}, VerifiedContentID: contentID, EntrySHA256: metaSHA}},
		ExactDependencySources: []localexecution.ExactDependencySource{{DependencyFamily: "python.package-set", DependencyID: "spleeter-cpu", ConsumerScope: capabilitydriver.SpleeterConsumerID, SelectedSourceRecordID: "captured-profile", CanonicalRoot: profile, Version: "digest", Hashes: map[string]string{"profile_digest": "digest", "driver_bundle_sha256": strings.Repeat("a", 64)}}}}
	resolver := &mutableLocalExecutionResolver{projection: selected}
	svc.SetLocalExecutionResolver(resolver)
	payload := canonicalUploadFixture(t)
	binary.LittleEndian.PutUint32(payload[24:28], 44100)
	binary.LittleEndian.PutUint32(payload[28:32], 44100*8)
	if e := svc.runtimeArtifacts.Put("source", runtimeartifact.ArtifactRecord{Bytes: payload, MimeType: "audio/wav", SizeBytes: int64(len(payload)), Owner: &runtimeartifact.ArtifactOwner{AppID: "app.local", SubjectUserID: "anonymous"}, CanonicalAudio: &runtimeartifact.CanonicalAudioInfo{SampleRateHz: 44100, Channels: 2, FrameCount: 2, DataOffset: 56}}); e != nil {
		t.Fatal(e)
	}
	ctx := executionintent.WithIntent(scenarioJobUserContext("app.local", "anonymous"), executionintent.Intent{CapabilityContract: capabilitydriver.AudioSeparateContract, LocalLoadoutRef: "spleeter-loadout", Route: runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL})
	head := &runtimev1.ScenarioRequestHead{AppId: "app.local", SubjectUserId: "anonymous"}
	ctx = jobCaptureContextForTest(t, svc, ctx, "separation-capture", runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE, head)
	effective, e := svc.captureLocalSpeechEffectiveInputs(ctx, head, &runtimev1.SubmitScenarioJobRequest{Head: head, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_AUDIO_SEPARATE, Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_AudioSeparate{AudioSeparate: &runtimev1.AudioSeparateScenarioSpec{Inputs: []*runtimev1.MediaInputItem{{
		Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
		MediaKind:  runtimev1.MediaKind_MEDIA_KIND_AUDIO,
		Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: "source"}},
		Attributes: &runtimev1.MediaInputAttributes{AudioRange: &runtimev1.AudioFrameRange{StartFrame: 1, EndFrame: 2}},
	}}}}}})
	if e != nil {
		t.Fatal(e)
	}
	defer cleanupLocalSpeechStagingPaths(effective.stagingPaths)
	captured, e := cloneLocalResolvedAssembly(effective.resolvedAssembly)
	if e != nil {
		t.Fatal(e)
	}
	if captured.LoadPlan.Speech.SeparationSource.Python == nil || captured.LoadPlan.Speech.SeparationSource.AudioCppPackageID != "" {
		t.Fatal("Python capture lost or forged audio.cpp")
	}
	resolver.projection = nil
	restored, e := svc.localSpeechEffectiveInputsFromResolvedAssembly(context.Background(), "", captured)
	if e != nil {
		t.Fatal(e)
	}
	if restored.separatePlan.PythonExecution().SelectedSourceRecordID != "captured-profile" || restored.separatePlan.SourceInfo().GetFrameCount() != 1 {
		t.Fatal("captured identity/range lost")
	}
	changed, e := cloneLocalResolvedAssembly(captured)
	if e != nil {
		t.Fatal(e)
	}
	changed.LoadPlan.Speech.SeparationSource.Python.ProfileDigest = "new-profile"
	if _, e := svc.localSpeechEffectiveInputsFromResolvedAssembly(context.Background(), "", changed); e == nil {
		t.Fatal("profile drift accepted")
	}
}
