package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/proto"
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
		if model.ProviderModelId == "gpt-6.2-sol" {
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

func makeAnimatedTestGIF(t *testing.T, frames, delay int) []byte {
	t.Helper()
	animation := &gif.GIF{}
	for i := 0; i < frames; i++ {
		frame := image.NewPaletted(image.Rect(0, 0, 8, 4), color.Palette{color.Black, color.White})
		frame.SetColorIndex(i%8, 0, 1)
		animation.Image = append(animation.Image, frame)
		animation.Delay = append(animation.Delay, delay)
	}
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, animation); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestOpenAINativeSVGAndGIFEndToEndLoopback(t *testing.T) {
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="12" height="6"><rect width="12" height="6" fill="#000"/></svg>`)
	gifBytes := makeAnimatedTestGIF(t, 3, 4)

	var imagesHits atomic.Int32
	var responsesHits atomic.Int32
	var lastBody map[string]any
	var returnBadSVGUsage atomic.Bool
	var returnGIF atomic.Bool

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/responses":
			responsesHits.Add(1)
			http.Error(w, "responses must not be called for SVG", http.StatusBadRequest)
			return
		case "/v1/images/generations":
			imagesHits.Add(1)
			raw, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, "read error", http.StatusBadRequest)
				return
			}
			var decoded map[string]any
			if err := json.Unmarshal(raw, &decoded); err != nil {
				http.Error(w, "json error", http.StatusBadRequest)
				return
			}
			lastBody = decoded
			w.Header().Set("Content-Type", "application/json")
			if returnGIF.Load() {
				_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+base64.StdEncoding.EncodeToString(gifBytes)+`"}],"usage":{"input_tokens":7,"output_tokens":19}}`)
				return
			}
			if returnBadSVGUsage.Load() {
				_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+base64.StdEncoding.EncodeToString(svgBytes)+`"}],"usage":{"input_tokens":11,"output_tokens":27},"svg_usage":{"model":"wrong-author","input_tokens":4,"output_tokens":9,"reasoning_tokens":3,"total_tokens":13}}`)
				return
			}
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+base64.StdEncoding.EncodeToString(svgBytes)+`"}],"usage":{"input_tokens":11,"output_tokens":27},"svg_usage":{"model":"gpt-6.2-sol","input_tokens":4,"output_tokens":9,"reasoning_tokens":3,"total_tokens":13}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-2.6-flare", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
	intent := &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: "image.generate",
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target:       cloudModelTargetForDescriptor(f.descriptor, "image.generate"),
		}},
	}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("nimi.realm-persona-studio", intent)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.connStore.Update(f.connectorID, connector.ConnectorMutations{
		ReplaceSVGAuthor: true,
		SVGAuthor:        &connector.SVGAuthorConfig{ProviderModelID: "gpt-6.2-sol"},
	}); err != nil {
		t.Fatal(err)
	}
	ctx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID: "user-001", AppID: "nimi.realm-persona-studio", RegisteredAppSubject: "protected-app-principal",
		Operation:      accountservice.LocalAppOperationScenarioJobSubmit,
		AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
	})

	// 1. Native OpenAI SVG hits POST /v1/images/generations with n=1 + svg.model, zero /v1/responses calls.
	svgResp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt:       "A crisp vector badge",
			OutputFormat: "svg",
			Quality:      "low",
			Complexity:   "high",
		}},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob(svg): %v", err)
	}
	svgJob := waitForScenarioJobTerminalForLocalTextTest(t, f.service, svgResp.GetJob().GetJobId())
	if svgJob.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("svg job status = %v reason=%v detail=%q", svgJob.GetStatus(), svgJob.GetReasonCode(), svgJob.GetReasonDetail())
	}
	if responsesHits.Load() != 0 || imagesHits.Load() != 1 {
		t.Fatalf("hits images=%d responses=%d, want 1/0", imagesHits.Load(), responsesHits.Load())
	}
	svgField, ok := lastBody["svg"].(map[string]any)
	if !ok || svgField["model"] != "gpt-6.2-sol" || lastBody["n"] != float64(1) || lastBody["output_format"] != "svg" || lastBody["complexity"] != "high" {
		t.Fatalf("unexpected native SVG request body: %+v", lastBody)
	}
	if len(svgJob.GetArtifacts()) != 1 || svgJob.GetArtifacts()[0].GetMimeType() != "image/svg+xml" || svgJob.GetArtifacts()[0].GetWidth() != 12 || svgJob.GetArtifacts()[0].GetHeight() != 6 {
		t.Fatalf("unexpected SVG artifact: %+v", svgJob.GetArtifacts())
	}
	if got := svgJob.GetArtifacts()[0].GetMetadata().GetFields()["svg_usage"].GetStructValue().GetFields()["model"].GetStringValue(); got != "gpt-6.2-sol" {
		t.Fatalf("SVG artifact svg_usage.model = %q, want gpt-6.2-sol", got)
	}
	if svgJob.GetUsage().GetInputTokens() != 11 || svgJob.GetUsage().GetOutputTokens() != 27 {
		t.Fatalf("SVG primary job usage = %+v, want input=11 output=27", svgJob.GetUsage())
	}
	waitCompletedScenarioJobCleanup(t, f.service, svgResp.GetJob().GetJobId())

	// 2. Native SVG with mismatched svg_usage.model fails typed AI_OUTPUT_INVALID.
	returnBadSVGUsage.Store(true)
	badResp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt:       "A crisp vector badge",
			OutputFormat: "svg",
		}},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob(bad svg_usage): %v", err)
	}
	badJob := waitForScenarioJobTerminalForLocalTextTest(t, f.service, badResp.GetJob().GetJobId())
	if badJob.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED || badJob.GetReasonCode() != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
		t.Fatalf("mismatched svg_usage job = (%v, %v), want (FAILED, AI_OUTPUT_INVALID)", badJob.GetStatus(), badJob.GetReasonCode())
	}
	returnBadSVGUsage.Store(false)

	// 3. Native Image 2.6 GIF with frame_count=3, frame_duration_ms=40 succeeds cleanly.
	returnGIF.Store(true)
	gifResp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
			Prompt:          "A waving flag",
			OutputFormat:    "gif",
			FrameCount:      proto.Int32(3),
			FrameDurationMs: proto.Int32(40),
		}},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob(gif): %v", err)
	}
	gifJob := waitForScenarioJobTerminalForLocalTextTest(t, f.service, gifResp.GetJob().GetJobId())
	if gifJob.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("gif job status = %v reason=%v detail=%q", gifJob.GetStatus(), gifJob.GetReasonCode(), gifJob.GetReasonDetail())
	}
	if lastBody["output_format"] != "gif" || lastBody["frame_count"] != float64(3) || lastBody["frame_duration_ms"] != float64(40) {
		t.Fatalf("unexpected native GIF request body: %+v", lastBody)
	}
	if _, hasSVG := lastBody["svg"]; hasSVG {
		t.Fatalf("unexpected svg field in GIF request: %+v", lastBody)
	}
	if len(gifJob.GetArtifacts()) != 1 || gifJob.GetArtifacts()[0].GetMimeType() != "image/gif" || gifJob.GetArtifacts()[0].GetWidth() != 8 || gifJob.GetArtifacts()[0].GetHeight() != 4 || gifJob.GetArtifacts()[0].GetDurationMs() != 120 {
		t.Fatalf("unexpected GIF artifact: %+v", gifJob.GetArtifacts())
	}
	if responsesHits.Load() != 0 {
		t.Fatalf("expected zero /v1/responses calls, got %d", responsesHits.Load())
	}
	waitCompletedScenarioJobCleanup(t, f.service, gifResp.GetJob().GetJobId())
}

func TestCloudImageBackgroundAdmissionBeforeJob(t *testing.T) {
	for _, tc := range []struct {
		provider, model, endpoint, background, format string
		reason                                        runtimev1.ReasonCode
	}{
		{"openai", "gpt-image-2.6-flare", "https://api.openai.com", "Transparent", "png", runtimev1.ReasonCode_AI_INPUT_INVALID},
		{"openai", "gpt-image-2.6-flare", "https://api.openai.com", "transparent", "jpeg", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
		{"gemini", "gemini-nano-banana-3", "https://proxy.example.test/v1beta", "auto", "", runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED},
	} {
		t.Run(tc.model+"/"+tc.background+"/"+tc.format, func(t *testing.T) {
			f, ctx := cloudImageArtifactProviderFixture(t, tc.provider, tc.model, tc.endpoint)
			resp, err := f.service.SubmitLocalAppScenarioJob(ctx, &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "portrait", Background: tc.background, OutputFormat: tc.format,
				}},
			})
			if reason, _ := grpcerr.ExtractReasonCode(err); reason != tc.reason || resp.GetJob() != nil || len(f.service.scenarioJobs.jobs) != 0 {
				t.Fatalf("admission = %v, %v; expected %v before job creation", resp.GetJob(), err, tc.reason)
			}
		})
	}
}

func TestOpenAIImage26OwnedSVGEdit(t *testing.T) {
	for _, model := range []string{"gpt-image-2.6-flare", "gpt-image-2.6-sunburst"} {
		t.Run(model, func(t *testing.T) {
			source := l1CarrierPNGBytes(t)
			const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="16"><path d="M1 2L5 9"/></svg>`
			var hits atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				if r.Method != http.MethodPost || r.URL.Path != "/v1/images/edits" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
					return
				}
				if err := r.ParseMultipartForm(1 << 20); err != nil {
					t.Error(err)
					http.Error(w, "bad form", 400)
					return
				}
				defer func() {
					if err := r.MultipartForm.RemoveAll(); err != nil {
						t.Errorf("remove multipart form: %v", err)
					}
				}()
				for key, want := range map[string]string{"model": model, "n": "1", "output_format": "svg", "svg[model]": "gpt-6.2-sol", "prompt": "Trace the reference"} {
					if got := r.FormValue(key); got != want {
						t.Errorf("%s = %q, want %q", key, got, want)
					}
				}
				part, header, err := r.FormFile("image[]")
				if err != nil {
					t.Error(err)
					http.Error(w, "missing raster", 400)
					return
				}
				defer func() {
					if err := part.Close(); err != nil {
						t.Errorf("close reference image: %v", err)
					}
				}()
				if got, err := io.ReadAll(part); err != nil || !bytes.Equal(got, source) || header.Header.Get("Content-Type") != "image/png" {
					t.Error("reference PNG was not preserved")
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+base64.StdEncoding.EncodeToString([]byte(svg))+`"}],"usage":{"input_tokens":4,"output_tokens":8},"svg_usage":{"model":"gpt-6.2-sol","input_tokens":2,"output_tokens":5,"reasoning_tokens":3,"total_tokens":7}}`)
			}))
			defer server.Close()
			f := newManagedCloudScenarioTestFixture(t, "openai", model, server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
			ctx := bindImageTargetForTest(t, f, cloudModelTargetForDescriptor(f.descriptor, "image.generate"))
			owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
			putImageArtifactRecordForTest(t, f.service, "portrait", owner, "image/png", source)
			spec := &runtimev1.ImageGenerateScenarioSpec{Prompt: "Trace the reference", OutputFormat: "svg", Inputs: []*runtimev1.MediaInputItem{
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "portrait"),
			}}
			req := &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: spec}}
			assertRejected := func() {
				t.Helper()
				_, err := f.service.SubmitLocalAppScenarioJob(ctx, req)
				if code, _ := grpcerr.ExtractReasonCode(err); code != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED || hits.Load() != 0 {
					t.Fatalf("expected pre-dispatch rejection, got %v, hits %d", err, hits.Load())
				}
			}
			assertRejected()
			if _, err := f.service.connStore.Update(f.connectorID, connector.ConnectorMutations{ReplaceSVGAuthor: true, SVGAuthor: &connector.SVGAuthorConfig{ProviderModelID: "gpt-6.2-sol"}}); err != nil {
				t.Fatal(err)
			}
			spec.N = proto.Int32(2)
			assertRejected()
			spec.N = nil
			resp, err := f.service.SubmitLocalAppScenarioJob(ctx, req)
			if err != nil {
				t.Fatal(err)
			}
			job := waitForScenarioJobTerminalForLocalTextTest(t, f.service, resp.GetJob().GetJobId())
			if job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(job.GetArtifacts()) != 1 || hits.Load() != 1 {
				t.Fatalf("job %s: %s, hits %d", job.GetStatus(), job.GetReasonDetail(), hits.Load())
			}
			art := job.GetArtifacts()[0]
			if art.GetMimeType() != "image/svg+xml" || art.GetWidth() != 20 || art.GetHeight() != 16 ||
				art.GetMetadata().GetFields()["svg_usage"].GetStructValue().GetFields()["model"].GetStringValue() != "gpt-6.2-sol" ||
				job.GetUsage().GetOutputTokens() != 8 {
				t.Fatalf("bad SVG or merged usage: %v", art)
			}
			waitCompletedScenarioJobCleanup(t, f.service, job.GetJobId())
		})
	}
}
