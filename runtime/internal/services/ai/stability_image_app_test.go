package ai

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/proto"
)

func TestStabilityProtectedImageCapturesOwnedSourceAndStrength(t *testing.T) {
	for _, model := range []string{"stable-image-ultra", "stable-diffusion-3.5-large", "stable-diffusion-3.5-large-turbo", "stable-diffusion-3.5-medium"} {
		t.Run(model, func(t *testing.T) {
			f, ctx := cloudImageArtifactProviderFixture(t, "stability", model, "https://api.stability.ai")
			host := newControlledRemoteMediaHost(false)
			f.service.remoteMediaHost = host
			t.Cleanup(func() { closeOnce(host.release) })
			var encoded bytes.Buffer
			if err := png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 64, 64))); err != nil {
				t.Fatal(err)
			}
			owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
			foreign := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "another-app", AppID: owner.AppID}
			putImageArtifactRecordForTest(t, f.service, "source", owner, "image/png", encoded.Bytes())
			putImageArtifactRecordForTest(t, f.service, "foreign", foreign, "image/png", encoded.Bytes())
			request := func(id string) *runtimev1.SubmitLocalAppScenarioJobRequest {
				return &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt:       "a lighthouse",
					Inputs:       []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id)},
					Strength:     proto.Float32(.65),
					Seed:         proto.Int64(42),
					OutputFormat: "png",
				}}}
			}
			if _, err := f.service.SubmitLocalAppScenarioJob(ctx, request("foreign")); err == nil {
				t.Fatal("foreign image accepted")
			} else if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN {
				t.Fatal(err)
			}
			if len(f.service.scenarioJobs.jobs) != 0 {
				t.Fatal("foreign source published Job")
			}
			response, err := f.service.SubmitLocalAppScenarioJob(ctx, request("source"))
			if err != nil {
				t.Fatal(err)
			}
			<-host.started
			jobID := response.GetJob().GetJobId()
			assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(jobID)
			refs := cloudInputsForSlot(assembly, cloudSlotImageReference)
			if !ok || len(refs) != 1 || refs[0].CustodyBodyID == "" {
				t.Fatal("source not captured")
			}
			media, err := f.service.openResolvedAssemblyMedia(jobID, "cloud", assembly.Inputs, nil)
			if err != nil {
				t.Fatal(err)
			}
			gotBytes, err := media.Bytes(context.Background(), refs[0])
			if err != nil || !bytes.Equal(gotBytes, encoded.Bytes()) {
				t.Fatal("source bytes mismatch", err)
			}
			if err := f.service.runtimeArtifacts.Delete("source"); err != nil {
				t.Fatal(err)
			}
			effective, err := f.service.cloudMediaEffectiveInputsFromResolvedAssembly(assembly)
			if err != nil {
				t.Fatal(err)
			}
			spec := effective.request.GetSpec().GetImageGenerate()
			if spec.GetStrength() != .65 || spec.GetOutputFormat() != "png" || spec.GetSeed() <= 0 {
				t.Fatalf("capture lost selected controls: %+v", spec)
			}
			closeOnce(host.release)
			_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, jobID)
		})
	}
}
