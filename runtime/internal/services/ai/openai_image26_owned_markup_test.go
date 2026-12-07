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
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func TestOpenAISVGAuthorIsRequiredAndCapturedBeforeJob(t *testing.T) {
	f, ctx := cloudImageArtifactProviderFixture(t, "openai", "gpt-image-2.6-flare", "https://api.openai.com")
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "A vector icon", OutputFormat: "svg"}}}
	if _, err := f.service.SubmitLocalAppScenarioJob(ctx, request); err == nil {
		t.Fatal("missing author admitted")
	}
	if len(f.service.scenarioJobs.jobs) != 0 {
		t.Fatal("missing author created a job")
	}
	models, err := f.connectorService.ListConnectorModels(f.context, &runtimev1.ListConnectorModelsRequest{ConnectorId: f.connectorID})
	if err != nil {
		t.Fatal(err)
	}
	var author *runtimev1.ConnectorSVGAuthor
	for _, model := range models.Models {
		if model.ProviderModelId == "gpt-6.1-sol" {
			author = &runtimev1.ConnectorSVGAuthor{ProviderModelId: model.ProviderModelId}
		}
	}
	if author == nil {
		t.Fatal("missing author candidate")
	}
	// Fixture setup: the Connector owner's independent test covers audited CRUD.
	if _, err = f.service.connStore.Update(f.connectorID, connector.ConnectorMutations{ReplaceSVGAuthor: true, SVGAuthor: &connector.SVGAuthorConfig{ProviderModelID: author.ProviderModelId}}); err != nil {
		t.Fatal(err)
	}
	response, err := f.service.SubmitLocalAppScenarioJob(ctx, request)
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	id := response.GetJob().GetJobId()
	assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(id)
	if !ok || assembly.Connector.SVGAuthor.ProviderModelID != author.ProviderModelId {
		t.Fatal("author not captured")
	}
	if _, err = f.service.connStore.Update(f.connectorID, connector.ConnectorMutations{ReplaceSVGAuthor: true}); err != nil {
		t.Fatal(err)
	}
	if assembly.Connector.SVGAuthor.ProviderModelID != author.ProviderModelId {
		t.Fatal("old job changed")
	}
	if err = validateCloudResolvedAssembly(assembly); err != nil {
		t.Fatal(err)
	}
	tampered, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	tampered.Connector.SVGAuthor = nil
	if err = validateCloudResolvedAssembly(tampered); err == nil {
		t.Fatal("SVG snapshot lost required author")
	}
	closeOnce(host.release)
	_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, id)
	waitCompletedScenarioJobCleanup(t, f.service, id)
}

func TestOpenAIImage26PublicMarkupCustody(t *testing.T) {
	f, ctx := cloudImageArtifactProviderFixture(t, "openai", "gpt-image-2.6-flare", "https://api.openai.com")
	host := newControlledRemoteMediaHost(false)
	f.service.remoteMediaHost = host
	t.Cleanup(func() { closeOnce(host.release) })
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	foreign := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "another-app", AppID: owner.AppID}
	encode := func(w, h int, opaque bool) []byte {
		picture := image.NewNRGBA(image.Rect(0, 0, w, h))
		if opaque {
			for y := 0; y < h; y++ {
				for x := 0; x < w; x++ {
					picture.SetNRGBA(x, y, color.NRGBA{A: 255})
				}
			}
		}
		var b bytes.Buffer
		if err := png.Encode(&b, picture); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	source, overlay := encode(8, 4, true), encode(8, 4, false)
	putImageArtifactRecordForTest(t, f.service, "source", owner, "image/png", source)
	putImageArtifactRecordForTest(t, f.service, "overlay", owner, "image/png", overlay)
	putImageArtifactRecordForTest(t, f.service, "foreign-overlay", foreign, "image/png", overlay)
	putImageArtifactRecordForTest(t, f.service, "wrong-size", owner, "image/png", encode(4, 4, false))
	putImageArtifactRecordForTest(t, f.service, "opaque", owner, "image/png", source)
	request := func(id string) *runtimev1.SubmitLocalAppScenarioJobRequest {
		return &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt: "edit annotated area",
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "source"),
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MARKUP, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id),
			},
			Complexity:   "medium",
			OutputFormat: "webp",
		}}}
	}
	for id, reason := range map[string]runtimev1.ReasonCode{"foreign-overlay": runtimev1.ReasonCode_ARTIFACT_FORBIDDEN, "wrong-size": runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID, "opaque": runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID} {
		if _, err := f.service.SubmitLocalAppScenarioJob(ctx, request(id)); err == nil {
			t.Fatal("invalid markup admitted", id)
		} else if got, _ := grpcerr.ExtractReasonCode(err); got != reason {
			t.Fatal(id, got, err)
		}
		if len(f.service.scenarioJobs.jobs) != 0 {
			t.Fatal("invalid markup published a Job")
		}
	}
	response, err := f.service.SubmitLocalAppScenarioJob(ctx, request("overlay"))
	if err != nil {
		t.Fatal(err)
	}
	<-host.started
	id := response.GetJob().GetJobId()
	assembly, ok := f.service.scenarioJobs.cloudResolvedAssembly(id)
	markups := cloudInputsForSlot(assembly, cloudSlotImageMarkup)
	if !ok || len(markups) != 1 || markups[0].CustodyBodyID == "" {
		t.Fatal("lost captured overlay")
	}
	media, err := f.service.openResolvedAssemblyMedia(id, "cloud", assembly.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	gotOverlay, err := media.Bytes(context.Background(), markups[0])
	if err != nil || !bytes.Equal(gotOverlay, overlay) {
		t.Fatal("lost captured overlay bytes", err)
	}
	retained, err := cloneCloudResolvedAssembly(assembly)
	if err != nil {
		t.Fatal(err)
	}
	for i := range retained.Inputs {
		if retained.Inputs[i].Attributes["cloud_slot"] == cloudSlotImageMarkup {
			retained.Inputs[i].SHA256 = strings.Repeat("0", 64)
		}
	}
	tamperedMedia, err := f.service.openResolvedAssemblyMedia(id, "cloud", retained.Inputs, nil)
	if err != nil {
		t.Fatal(err)
	}
	tamperedMarkup := cloudInputsForSlot(retained, cloudSlotImageMarkup)[0]
	if _, err := tamperedMedia.Bytes(context.Background(), tamperedMarkup); err == nil {
		t.Fatal("tampered overlay digest admitted")
	}
	for i := range retained.Inputs {
		if retained.Inputs[i].Attributes["cloud_slot"] == cloudSlotImageMarkup {
			retained.Inputs[i].ArtifactID = "tampered-overlay"
		}
	}
	if err := validateCloudResolvedAssembly(retained); err == nil {
		t.Fatal("tampered overlay admitted")
	}
	closeOnce(host.release)
	_ = waitForScenarioJobTerminalForLocalTextTest(t, f.service, id)
	waitCompletedScenarioJobCleanup(t, f.service, id)
}
