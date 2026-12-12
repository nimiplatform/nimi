package ai

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func TestIdeogram45PublicMaskCustodyAndRestoration(t *testing.T) {
	f, ctx := cloudImageArtifactProviderFixture(t, "ideogram", "ideogram-4-5", "https://api.ideogram.ai")
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	foreign := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "another-app", AppID: owner.AppID}
	picture := image.NewGray(image.Rect(0, 0, 2, 1))
	picture.SetGray(0, 0, color.Gray{Y: 255})
	var b bytes.Buffer
	if err := png.Encode(&b, picture); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"source", "mask"} {
		putImageArtifactRecordForTest(t, f.service, id, owner, "image/png", b.Bytes())
	}
	putImageArtifactRecordForTest(t, f.service, "foreign-mask", foreign, "image/png", b.Bytes())
	request := func(mask string) *runtimev1.SubmitLocalAppScenarioJobRequest {
		return &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "change the black area", Background: "transparent",
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "source"),
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, mask),
			},
		}}}
	}
	if _, err := f.service.SubmitLocalAppScenarioJob(ctx, request("foreign-mask")); err == nil {
		t.Fatal("foreign mask admitted")
	} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN {
		t.Fatal(reason, err)
	}
	if len(f.service.scenarioJobs.jobs) != 0 {
		t.Fatal("foreign mask published Job")
	}
	response, err := f.service.SubmitLocalAppScenarioJob(ctx, request("mask"))
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	id := response.GetJob().GetJobId()
	assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(id)
	masks := cloudInputsForSlot(assembly, cloudSlotImageMask)
	if !ok || len(masks) != 1 || masks[0].CustodyBodyID == "" {
		t.Fatal("mask not captured")
	}
	media, err := f.service.openResolvedAssemblyMedia(id, "cloud", assembly.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	gotMask, err := media.Bytes(context.Background(), masks[0])
	if err != nil || !bytes.Equal(gotMask, b.Bytes()) {
		t.Fatal("canonical mask changed in custody", err)
	}
	for _, id := range []string{"source", "mask"} {
		if err := f.service.runtimeArtifacts.Delete(id); err != nil {
			t.Fatal(err)
		}
	}
	retained, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(retained)
	if err != nil {
		t.Fatal("restoration reread inventory", err)
	}
	if got := buildCloudImageRequest(effective.request.GetSpec().GetImageGenerate()).Background; got != "transparent" {
		t.Fatalf("restored background = %q", got)
	}
	effective.release()
	for i := range retained.Inputs {
		if retained.Inputs[i].Attributes["cloud_slot"] == cloudSlotImageMask {
			retained.Inputs[i].SHA256 = strings.Repeat("0", 64)
		}
	}
	tamperedMedia, err := f.service.openResolvedAssemblyMedia(id, "cloud", retained.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	tamperedMask := cloudInputsForSlot(retained, cloudSlotImageMask)[0]
	if _, err := tamperedMedia.Bytes(context.Background(), tamperedMask); err == nil {
		t.Fatal("tampered mask digest accepted on rehydration")
	}
	for i := range retained.Inputs {
		if retained.Inputs[i].Attributes["cloud_slot"] == cloudSlotImageMask {
			retained.Inputs[i].ArtifactID = "tampered-mask"
		}
	}
	if err := validateCloudResolvedAssembly(retained); err == nil {
		t.Fatal("tampered mask metadata accepted")
	}
	closeOnce(host.release)
	_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, id)
	waitCompletedScenarioJobCleanup(t, f.service, id)
}
