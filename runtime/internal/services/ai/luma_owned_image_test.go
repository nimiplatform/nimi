package ai

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func TestLumaUniImagePublicCaptureAndRestoration(t *testing.T) {
	f, ctx := cloudImageArtifactProviderFixture(t, "luma", "uni-1-max", "https://agents.lumalabs.ai/v1")
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	foreign := &runtimeartifact.ArtifactOwner{SubjectUserID: owner.SubjectUserID, RegisteredAppSubject: "foreign", AppID: owner.AppID}
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewNRGBA(image.Rect(0, 0, 8, 4))); err != nil {
		t.Fatal(err)
	}
	putImageArtifactRecordForTest(t, f.service, "source", owner, "image/png", b.Bytes())
	putImageArtifactRecordForTest(t, f.service, "foreign", foreign, "image/png", b.Bytes())
	request := func(id string) *runtimev1.SubmitLocalAppScenarioJobRequest {
		return &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt:       "edit cup",
			Inputs:       []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id)},
			OutputFormat: "jpeg",
		}}}
	}
	if _, err := f.service.SubmitLocalAppScenarioJob(ctx, request("foreign")); err == nil {
		t.Fatal("foreign source accepted")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN {
		t.Fatal(err)
	}
	if len(f.service.scenarioJobs.jobs) != 0 {
		t.Fatal("foreign input created a job")
	}
	response, err := f.service.SubmitLocalAppScenarioJob(ctx, request("source"))
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	id := response.GetJob().GetJobId()
	assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(id)
	refs := cloudInputsForSlot(assembly, cloudSlotImageReference)
	if !ok || len(refs) != 1 || refs[0].CustodyBodyID == "" {
		t.Fatal("source not captured")
	}
	media, err := f.service.openResolvedAssemblyMedia(id, "cloud", assembly.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	gotBytes, err := media.Bytes(context.Background(), refs[0])
	if err != nil || !bytes.Equal(gotBytes, b.Bytes()) {
		t.Fatal("source bytes mismatch", err)
	}
	if err = validateCloudResolvedAssembly(assembly); err != nil {
		t.Fatal(err)
	}
	changed, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	changed.Inputs[0].SHA256 = strings.Repeat("0", 64)
	tamperedMedia, err := f.service.openResolvedAssemblyMedia(id, "cloud", changed.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tamperedMedia.Bytes(context.Background(), changed.Inputs[0]); err == nil {
		t.Fatal("altered capture digest restored")
	}
	changed.Inputs[0].ArtifactID = "tampered-source"
	if err = validateCloudResolvedAssembly(changed); err == nil {
		t.Fatal("altered capture restored")
	}
	closeOnce(host.release)
	_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, id)
	waitCompletedScenarioJobCleanup(t, f.service, id)
}
