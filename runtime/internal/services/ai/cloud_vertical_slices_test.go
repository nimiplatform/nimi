package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/realtimecore"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func cloudTestPNGBytes(t *testing.T, width, height int, seed byte, alpha byte) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetNRGBA(x, y, color.NRGBA{
				R: seed + byte(x*7),
				G: seed + byte(y*13),
				B: seed ^ byte((x+y)*5),
				A: alpha,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode test png: %v", err)
	}
	return buf.Bytes()
}

func cloudLocalAppDecisionContext(accountID, appID, subject string, op accountservice.LocalAppOperation, capability string) context.Context {
	return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            accountID,
		AppID:                appID,
		RegisteredAppSubject: subject,
		Operation:            op,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  capability,
	})
}

// ---------------------------------------------------------------------------
// 1. Slice A: 3 ordered MediaInputItem[] + mask across Cloud (openai.images,
//    gemini.images), Local (sdcpp.diffusion), and External (comfyui.workflow).
// ---------------------------------------------------------------------------

func TestCloudVerticalSliceA_ThreeOrderedMediaInputsAndMaskAcrossAllPlanes(t *testing.T) {
	ref1 := cloudTestPNGBytes(t, 8, 8, 11, 255)
	ref2 := cloudTestPNGBytes(t, 8, 8, 42, 255)
	ref3 := cloudTestPNGBytes(t, 8, 8, 97, 255)
	mask := cloudTestPNGBytes(t, 8, 8, 128, 0)
	outPNG := cloudTestPNGBytes(t, 12, 12, 200, 255)

	t.Run("cloud/openai.images", func(t *testing.T) {
		var mu sync.Mutex
		var gotImages [][]byte
		var gotMask []byte
		var gotModel string
		var gotPath string

		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || !strings.HasPrefix(mediaType, "multipart/") {
				t.Errorf("expected multipart upload, got %q (%v)", r.Header.Get("Content-Type"), err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			reader := multipart.NewReader(r.Body, params["boundary"])
			var imgs [][]byte
			var maskBytes []byte
			var model string
			for {
				part, err := reader.NextPart()
				if err == io.EOF {
					break
				}
				if err != nil {
					t.Errorf("read multipart part: %v", err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				data, _ := io.ReadAll(part)
				switch part.FormName() {
				case "image", "image[]":
					imgs = append(imgs, data)
				case "mask":
					maskBytes = data
				case "model":
					model = string(data)
				}
				_ = part.Close()
			}
			mu.Lock()
			gotPath = r.URL.Path
			gotModel = model
			gotImages = imgs
			gotMask = maskBytes
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString(outPNG)}},
			})
		}))
		defer server.Close()

		f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-image-2.6-flare", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
		owner := &runtimeartifact.ArtifactOwner{AppID: "app.slice-a", SubjectUserID: "user-001"}
		putImageArtifactRecordForTest(t, f.service, "art-oa-ref-1", owner, "image/png", ref1)
		putImageArtifactRecordForTest(t, f.service, "art-oa-ref-2", owner, "image/png", ref2)
		putImageArtifactRecordForTest(t, f.service, "art-oa-ref-3", owner, "image/png", ref3)
		putImageArtifactRecordForTest(t, f.service, "art-oa-mask", owner, "image/png", mask)

		ctx := executionintent.WithIntent(scenarioJobUserContext("app.slice-a", "user-001"), executionintent.Intent{
			CapabilityContract: aicapabilities.ImageGenerate,
			Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ConnectorRef:       f.connectorID,
			CloudModelTarget: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "day0-openai-image-edit-v1",
				WireDialect:  nimillm.DialectOpenAIImages,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			},
		})
		submitted, err := f.service.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.slice-a", SubjectUserId: "user-001"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "composite three ordered references inside mask",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-oa-ref-1"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-oa-ref-2"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-oa-ref-3"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-oa-mask"),
					},
				},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(openai.images): %v", err)
		}
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, submitted.GetJob().GetJobId())
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(terminal.GetArtifacts()) != 1 {
			t.Fatalf("openai.images terminal = %+v", terminal)
		}
		mu.Lock()
		defer mu.Unlock()
		if gotPath != "/v1/images/edits" || gotModel != "day0-openai-image-edit-v1" {
			t.Fatalf("openai.images dispatch path=%q model=%q", gotPath, gotModel)
		}
		if len(gotImages) != 3 || !bytes.Equal(gotImages[0], ref1) || !bytes.Equal(gotImages[1], ref2) || !bytes.Equal(gotImages[2], ref3) {
			t.Fatalf("openai.images ordered image[] mismatch: count=%d", len(gotImages))
		}
		if !bytes.Equal(gotMask, mask) {
			t.Fatalf("openai.images mask bytes mismatch: got %d bytes, want %d", len(gotMask), len(mask))
		}
	})

	t.Run("cloud/gemini.images", func(t *testing.T) {
		var mu sync.Mutex
		var gotInline [][]byte
		var gotPath string

		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Contents []struct {
					Parts []struct {
						Text       string `json:"text"`
						InlineData *struct {
							MimeType string `json:"mimeType"`
							Data     string `json:"data"`
						} `json:"inlineData"`
					} `json:"parts"`
				} `json:"contents"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode gemini request: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var decoded [][]byte
			for _, content := range body.Contents {
				for _, part := range content.Parts {
					if part.InlineData != nil {
						raw, err := base64.StdEncoding.DecodeString(part.InlineData.Data)
						if err != nil {
							t.Errorf("decode gemini inlineData: %v", err)
							continue
						}
						decoded = append(decoded, raw)
					}
				}
			}
			mu.Lock()
			gotPath = r.URL.Path
			gotInline = decoded
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{
					{
						"finishReason": "STOP",
						"content": map[string]any{
							"parts": []map[string]any{
								{"inlineData": map[string]any{"mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(outPNG)}},
							},
						},
					},
				},
			})
		}))
		defer server.Close()

		f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-nano-banana-3", server.URL, Config{AllowLoopbackEndpoint: true})
		owner := &runtimeartifact.ArtifactOwner{AppID: "app.slice-a", SubjectUserID: "user-001"}
		putImageArtifactRecordForTest(t, f.service, "art-gm-ref-1", owner, "image/png", ref1)
		putImageArtifactRecordForTest(t, f.service, "art-gm-ref-2", owner, "image/png", ref2)
		putImageArtifactRecordForTest(t, f.service, "art-gm-ref-3", owner, "image/png", ref3)
		putImageArtifactRecordForTest(t, f.service, "art-gm-mask", owner, "image/png", mask)

		ctx := executionintent.WithIntent(scenarioJobUserContext("app.slice-a", "user-001"), executionintent.Intent{
			CapabilityContract: aicapabilities.ImageGenerate,
			Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
			ConnectorRef:       f.connectorID,
			CloudModelTarget: &runtimev1.CloudModelTarget{
				Provider:     "gemini",
				ModelId:      "day0-gemini-image-edit-v1",
				WireDialect:  nimillm.DialectGeminiImages,
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
			},
		})
		// gemini.images does not accept RoleMask; verify pre-send DialectSurface rejection first.
		_, maskErr := f.service.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.slice-a", SubjectUserId: "user-001"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "mask must reject pre-send",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-gm-ref-1"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-gm-mask"),
					},
				},
			}},
		})
		if maskErr == nil {
			t.Fatal("expected gemini.images RoleMask to fail pre-send with DialectSurface")
		}
		if diag := aidiagnostic.ExtractProto(maskErr); diag == nil || diag.GetLayer() != runtimev1.RejectionLayer_REJECTION_LAYER_DIALECT_SURFACE {
			t.Fatalf("gemini.images RoleMask diagnostic = %+v, err=%v", diag, maskErr)
		}

		submitted, err := f.service.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.slice-a", SubjectUserId: "user-001"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "blend three ordered references",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-gm-ref-1"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-gm-ref-2"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-gm-ref-3"),
					},
				},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(gemini.images): %v", err)
		}
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, submitted.GetJob().GetJobId())
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(terminal.GetArtifacts()) != 1 {
			t.Fatalf("gemini.images terminal = %+v", terminal)
		}
		mu.Lock()
		defer mu.Unlock()
		if !strings.Contains(gotPath, "day0-gemini-image-edit-v1:generateContent") {
			t.Fatalf("gemini.images path = %q", gotPath)
		}
		if len(gotInline) != 3 || !bytes.Equal(gotInline[0], ref1) || !bytes.Equal(gotInline[1], ref2) || !bytes.Equal(gotInline[2], ref3) {
			t.Fatalf("gemini.images ordered inlineData mismatch: count=%d", len(gotInline))
		}
	})

	t.Run("local/sdcpp.diffusion", func(t *testing.T) {
		svc := newTestService(nil)
		selected := selectedQwenImageEditExecutionForArtifactTest(t, "local-slice-a-sdcpp")
		selected.ImplementationSupportedFeatures = []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}
		selected.ConfiguredFeatures = []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}
		if err := overwriteAIConfigStoreForTest(context.Background(), svc.aiConfigStore, "account-1",
			appAIConfig("nimi.realm-persona-studio", localAppAIConfigIntent(capabilitydriver.StableDiffusionCapabilityContract))); err != nil {
			t.Fatalf("install Local App AIConfig: %v", err)
		}
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
		host := &localImageHostStub{entered: make(chan struct{})}
		svc.SetLocalImageExecutionHost(host)

		upload := func(data []byte) string {
			resp, err := streamTestMedia(svc, localAppMediaUploadContext(), "image/png", data)
			if err != nil {
				t.Fatalf("UploadLocalAppArtifact: %v", err)
			}
			return resp.GetArtifactId()
		}
		idSource, id1, id2, id3, idMask := upload(ref1), upload(ref1), upload(ref2), upload(ref3), upload(mask)
		submitCtx := localAppScenarioDecisionContext(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)

		// REFERENCE + MASK without SOURCE must fail closed on local/sdcpp.diffusion.
		_, err := svc.SubmitLocalAppScenarioJob(
			submitCtx,
			&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "local sdcpp 3 refs + mask without source",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id1),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id2),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id3),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, idMask),
					},
				},
			}},
		)
		assertLocalAppTextCandidateError(t, err, codes.InvalidArgument, runtimev1.ReasonCode_AI_INPUT_INVALID)

		submitted, err := svc.SubmitLocalAppScenarioJob(
			submitCtx,
			&runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "local sdcpp source + 3 refs + mask",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, idSource),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id1),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id2),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, id3),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, idMask),
					},
				},
			}},
		)
		if err != nil {
			t.Fatalf("SubmitLocalAppScenarioJob(sdcpp.diffusion): %v", err)
		}
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, svc, submitted.GetJob().GetJobId())
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("sdcpp.diffusion terminal = %+v", terminal)
		}
		host.mu.Lock()
		if len(host.plans) != 1 {
			host.mu.Unlock()
			t.Fatalf("sdcpp.diffusion host plans = %d, want 1", len(host.plans))
		}
		reqPlan := host.plans[0].RequestPlan()
		host.mu.Unlock()
		edit, ok := reqPlan.(capabilitydriver.StableDiffusionCPPInstructionEditRequestPlan)
		if !ok {
			t.Fatalf("sdcpp.diffusion request plan type = %T", reqPlan)
		}
		refs := edit.ReferenceImages()
		if len(refs) != 3 || !bytes.Equal(refs[0].ImageBytes, ref1) || !bytes.Equal(refs[1].ImageBytes, ref2) || !bytes.Equal(refs[2].ImageBytes, ref3) {
			t.Fatalf("sdcpp.diffusion ordered reference images mismatch: count=%d", len(refs))
		}
		maskInput, hasMask := edit.MaskImage()
		if !hasMask || !bytes.Equal(maskInput.ImageBytes, mask) {
			t.Fatalf("sdcpp.diffusion mask missing or changed: hasMask=%v len=%d", hasMask, len(maskInput.ImageBytes))
		}
	})

	t.Run("external/comfyui.workflow", func(t *testing.T) {
		const multiRefMaskWorkflow = `{
  "3": {"class_type": "KSampler", "inputs": {"seed": 77, "steps": 12}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "prompt"}},
  "10": {"class_type": "LoadImage", "inputs": {"image": "r0.png"}},
  "11": {"class_type": "LoadImage", "inputs": {"image": "r1.png"}},
  "12": {"class_type": "LoadImage", "inputs": {"image": "r2.png"}},
  "13": {"class_type": "LoadImage", "inputs": {"image": "mask.png"}},
  "9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
}`
		f := newExternalMediaTestFixture(t, externalexec.AdapterComfyUIServer, externalexec.AuthNone)
		validated, err := externalexec.ValidateComfyWorkflowTemplate(
			aicapabilities.ImageGenerate,
			[]string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			externalexec.ComfyWorkflowTemplate{
				APIPromptJSON: multiRefMaskWorkflow,
				InputBindings: []externalexec.ComfyInputBinding{
					{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString},
					{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
					{LogicalField: "reference.image.1", NodeID: "11", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
					{LogicalField: "reference.image.2", NodeID: "12", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
					{LogicalField: "mask.image", NodeID: "13", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
				},
				OutputBindings: []externalexec.ComfyOutputBinding{
					{OutputSlot: "primary_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
				},
			},
		)
		if err != nil {
			t.Fatalf("ValidateComfyWorkflowTemplate: %v", err)
		}
		target, err := f.extStore.SaveTarget(externalexecservice.TargetRecord{
			OwnerAccountID:     "acct-media",
			ExecutorID:         f.execID,
			DisplayName:        "Slice A Multi-Ref + Mask ComfyUI",
			CapabilityContract: aicapabilities.ImageGenerate,
			SupportedFeatures:  validated.SupportedFeatures,
			ContentSHA256:      validated.ContentSHA256,
			ComfyWorkflow:      &validated.Template,
		})
		if err != nil {
			t.Fatalf("SaveTarget: %v", err)
		}

		owner := &runtimeartifact.ArtifactOwner{AppID: "app.slice-a", SubjectUserID: "acct-media"}
		putImageArtifactRecordForTest(t, f.svc, "art-cf-ref-1", owner, "image/png", ref1)
		putImageArtifactRecordForTest(t, f.svc, "art-cf-ref-2", owner, "image/png", ref2)
		putImageArtifactRecordForTest(t, f.svc, "art-cf-ref-3", owner, "image/png", ref3)
		putImageArtifactRecordForTest(t, f.svc, "art-cf-mask", owner, "image/png", mask)

		ctx := executionintent.WithIntent(scenarioJobUserContext("app.slice-a", "acct-media"), executionintent.Intent{
			CapabilityContract:  aicapabilities.ImageGenerate,
			Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
			ExternalExecutorRef: f.execID,
			ExternalTargetRef:   target.TargetID,
		})
		submitted, err := f.svc.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
			Head:         &runtimev1.ScenarioRequestHead{AppId: "app.slice-a", SubjectUserId: "acct-media"},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_ImageGenerate{
				ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{
					Prompt: "comfyui 3 refs + mask",
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-cf-ref-1"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-cf-ref-2"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-cf-ref-3"),
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-cf-mask"),
					},
				},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob(comfyui.workflow): %v", err)
		}
		terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.svc, submitted.GetJob().GetJobId())
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("comfyui.workflow terminal = %+v", terminal)
		}
		f.adapter.mu.Lock()
		cap := f.adapter.lastCap
		f.adapter.mu.Unlock()
		if cap == nil || len(cap.InputArtifacts) != 4 {
			t.Fatalf("comfyui.workflow captured inputs = %+v, want 4", cap)
		}
		wantFields := []string{"reference.image.0", "reference.image.1", "reference.image.2", "mask.image"}
		wantRoles := []mediacustody.Role{mediacustody.RoleReference, mediacustody.RoleReference, mediacustody.RoleReference, mediacustody.RoleMask}
		wantOrd := []int{0, 1, 2, 0}
		wantSHAs := []string{
			"sha256:" + sha256HexOf(ref1),
			"sha256:" + sha256HexOf(ref2),
			"sha256:" + sha256HexOf(ref3),
			"sha256:" + sha256HexOf(mask),
		}
		for i := range wantFields {
			got := cap.InputArtifacts[i]
			if got.LogicalField != wantFields[i] || got.Role != wantRoles[i] || got.Ordinal != wantOrd[i] || got.ContentSHA256 != wantSHAs[i] {
				t.Fatalf("comfyui input[%d] = %+v, want field=%s role=%s ord=%d sha=%s", i, got, wantFields[i], wantRoles[i], wantOrd[i], wantSHAs[i])
			}
		}
	})
}

// ---------------------------------------------------------------------------
// 2. Slice B: streaming tools, reasoning, and strict JSON schema on BOTH
//    openai.responses and openai.chat_completions with an unlisted DIRECT
//    Day-0 model ID.
// ---------------------------------------------------------------------------

func TestCloudVerticalSliceB_StreamingToolsReasoningSchemaOnDirectDay0Models(t *testing.T) {
	const day0ModelID = "day0-frontier-2026-12"
	toolSchema, err := structpb.NewStruct(map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties":           map[string]any{"city": map[string]any{"type": "string"}},
		"required":             []any{"city"},
	})
	if err != nil {
		t.Fatal(err)
	}
	outputSchema, err := structpb.NewStruct(map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties":           map[string]any{"summary": map[string]any{"type": "string"}},
		"required":             []any{"summary"},
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name     string
		dialect  string
		wantPath string
		handler  func(t *testing.T, w http.ResponseWriter, body map[string]any)
	}{
		{
			name:     "openai.responses",
			dialect:  nimillm.DialectOpenAIResponses,
			wantPath: "/v1/responses",
			handler: func(t *testing.T, w http.ResponseWriter, body map[string]any) {
				if body["model"] != day0ModelID || body["stream"] != true {
					t.Errorf("responses request model=%v stream=%v", body["model"], body["stream"])
				}
				if body["reasoning"] == nil || body["tools"] == nil || body["text"] == nil {
					t.Errorf("responses request missing reasoning/tools/text schema: %+v", body)
				}
				w.Header().Set("Content-Type", "text/event-stream")
				writeEvent := func(ev map[string]any) {
					b, _ := json.Marshal(ev)
					_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
				}
				writeEvent(map[string]any{"type": "response.created", "response": map[string]any{"id": "resp_day0", "model": day0ModelID, "status": "in_progress"}})
				writeEvent(map[string]any{"type": "response.reasoning_summary_text.delta", "output_index": 0, "summary_index": 0, "delta": "Checking city weather."})
				writeEvent(map[string]any{"type": "response.output_item.added", "output_index": 1, "item": map[string]any{"type": "function_call", "id": "fc_1", "call_id": "call_day0_1", "name": "lookup_weather"}})
				writeEvent(map[string]any{"type": "response.function_call_arguments.delta", "output_index": 1, "item_id": "fc_1", "call_id": "call_day0_1", "delta": `{"city":"Tokyo"}`})
				writeEvent(map[string]any{"type": "response.function_call_arguments.done", "output_index": 1, "item_id": "fc_1", "call_id": "call_day0_1", "name": "lookup_weather", "arguments": `{"city":"Tokyo"}`})
				writeEvent(map[string]any{"type": "response.output_text.delta", "output_index": 2, "delta": `{"summary":"Sunny"}`})
				writeEvent(map[string]any{"type": "response.completed", "response": map[string]any{
					"id": "resp_day0", "model": day0ModelID, "status": "completed",
					"usage": map[string]any{"input_tokens": 17, "output_tokens": 23},
				}})
			},
		},
		{
			name:     "openai.chat_completions",
			dialect:  nimillm.DialectOpenAIChatCompletions,
			wantPath: "/v1/chat/completions",
			handler: func(t *testing.T, w http.ResponseWriter, body map[string]any) {
				if body["model"] != day0ModelID || body["stream"] != true {
					t.Errorf("chat_completions request model=%v stream=%v", body["model"], body["stream"])
				}
				if body["tools"] == nil || body["response_format"] == nil {
					t.Errorf("chat_completions request missing tools/response_format: %+v", body)
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = fmt.Fprint(w, "data: {\"id\":\"chatcmpl_day0\",\"model\":\"day0-frontier-2026-12\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"reasoning_content\":\"Checking city weather.\"}}]}\n\n")
				_, _ = fmt.Fprint(w, "data: {\"id\":\"chatcmpl_day0\",\"model\":\"day0-frontier-2026-12\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_day0_1\",\"type\":\"function\",\"function\":{\"name\":\"lookup_weather\",\"arguments\":\"{\\\"city\\\":\\\"Tokyo\\\"}\"}}]}}]}\n\n")
				_, _ = fmt.Fprint(w, "data: {\"id\":\"chatcmpl_day0\",\"model\":\"day0-frontier-2026-12\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"{\\\"summary\\\":\\\"Sunny\\\"}\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":17,\"completion_tokens\":23}}\n\n")
				_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var gotPath string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotPath = r.URL.Path
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Errorf("decode request: %v", err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				tc.handler(t, w, body)
			}))
			defer server.Close()

			f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
			ctx := executionintent.WithIntent(scenarioJobUserContext("app.slice-b", "user-001"), executionintent.Intent{
				CapabilityContract: aicapabilities.TextGenerate,
				Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
				ConnectorRef:       f.connectorID,
				CloudModelTarget: &runtimev1.CloudModelTarget{
					Provider:     "openai",
					ModelId:      day0ModelID,
					WireDialect:  tc.dialect,
					TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
				},
			})

			stream := &mockScenarioEventStream{ctx: ctx}
			err := f.service.StreamScenario(&runtimev1.StreamScenarioRequest{
				Head:          &runtimev1.ScenarioRequestHead{AppId: "app.slice-b", SubjectUserId: "user-001", TimeoutMs: 10_000},
				ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
				ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
				Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
					TextGenerate: &runtimev1.TextGenerateScenarioSpec{
						Input: []*runtimev1.ChatMessage{{Role: "user", Content: "Weather in Tokyo as JSON"}},
						Tools: []*runtimev1.ToolSpec{{
							Kind:        runtimev1.ToolSpecKind_TOOL_SPEC_KIND_FUNCTION,
							Name:        "lookup_weather",
							Description: "Lookup weather by city",
							InputSchema: toolSchema,
						}},
						ToolChoice: runtimev1.ToolChoiceMode_TOOL_CHOICE_MODE_AUTO,
						Reasoning: &runtimev1.ReasoningConfig{
							Activation:   runtimev1.ReasoningActivation_REASONING_ACTIVATION_REQUIRED,
							Intensity:    &runtimev1.ReasoningConfig_Effort{Effort: runtimev1.ReasoningEffort_REASONING_EFFORT_MEDIUM},
							Presentation: runtimev1.ReasoningPresentation_REASONING_PRESENTATION_SUMMARY,
						},
						ResponseFormat: &runtimev1.ResponseFormat{
							Kind:       runtimev1.ResponseFormatKind_RESPONSE_FORMAT_KIND_JSON_SCHEMA,
							SchemaName: "weather_summary",
							JsonSchema: outputSchema,
							Strict:     true,
						},
					},
				}},
			}, stream)
			if err != nil {
				t.Fatalf("StreamScenario(%s): %v", tc.name, err)
			}
			if gotPath != tc.wantPath {
				t.Fatalf("dialect %s hit path %q, want %q", tc.name, gotPath, tc.wantPath)
			}

			var reasoningBuf, textBuf strings.Builder
			var gotToolCall *runtimev1.ToolCall
			var completed *runtimev1.ScenarioStreamCompleted
			for _, ev := range stream.events {
				if failed := ev.GetFailed(); failed != nil {
					t.Fatalf("unexpected stream failure on %s: %+v", tc.name, failed)
				}
				if d := ev.GetDelta(); d != nil {
					if od := d.GetTextOutputItem(); od != nil {
						if tx := od.GetText(); tx != nil {
							textBuf.WriteString(tx.GetText())
						}
						if rs := od.GetReasoningSummary(); rs != nil {
							reasoningBuf.WriteString(rs.GetText())
						}
						if tcd := od.GetToolCall(); tcd != nil && tcd.GetName() != "" {
							gotToolCall = &runtimev1.ToolCall{Id: tcd.GetId(), Name: tcd.GetName(), ArgumentsJson: tcd.GetArgumentsJson()}
						}
					}
				}
				if c := ev.GetCompleted(); c != nil {
					completed = c
				}
			}
			if completed == nil {
				t.Fatalf("%s missing COMPLETED event; events=%+v", tc.name, stream.events)
			}
			if !strings.Contains(reasoningBuf.String(), "Checking city weather.") {
				t.Fatalf("%s reasoning summary = %q", tc.name, reasoningBuf.String())
			}
			if gotToolCall == nil || gotToolCall.GetName() != "lookup_weather" {
				t.Fatalf("%s missing tool call; events=%+v", tc.name, stream.events)
			}
			if !strings.Contains(textBuf.String(), `{"summary":"Sunny"}`) {
				t.Fatalf("%s text output = %q", tc.name, textBuf.String())
			}
		})
	}
}

// ---------------------------------------------------------------------------
// 3. Privacy Redline: SpeechTranscribeScenarioSpec.local_only = true MUST
//    fail closed with AI_ROUTE_UNSUPPORTED and upstream_requests == 0 on BOTH
//    first-party (SubmitScenarioJob) and protected Local App
//    (SubmitLocalAppScenarioJob) entrances.
// ---------------------------------------------------------------------------

func TestCloudVerticalPrivacyRedline_SpeechTranscribeLocalOnlyRejectsNonLocalRoutes(t *testing.T) {
	var upstreamRequests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		upstreamRequests.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()

	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-transcribe", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
	spec := &runtimev1.SpeechTranscribeScenarioSpec{
		MimeType: "audio/wav",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "art-privacy-local-only-wav"),
		},
	}

	// Entrance 1: First-party SubmitScenarioJob with Cloud route.
	fpCtx := executionintent.WithIntent(scenarioJobUserContext("app.privacy", "user-001"), executionintent.Intent{
		CapabilityContract: aicapabilities.AudioTranscribe,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       f.connectorID,
		CloudModelTarget: &runtimev1.CloudModelTarget{
			Provider:     "openai",
			ModelId:      "gpt-transcribe",
			WireDialect:  "openai.audio_transcriptions",
			TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
		},
	})
	resp, err := f.service.SubmitScenarioJob(fpCtx, &runtimev1.SubmitScenarioJobRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "app.privacy",
			SubjectUserId: "user-001",
			RoutePolicy:   runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		Spec:         &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: proto.Clone(spec).(*runtimev1.SpeechTranscribeScenarioSpec)}},
	})
	if resp != nil {
		t.Fatalf("first-party local_only cloud transcribe returned job: %+v", resp)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
		t.Fatalf("first-party local_only reason=%v ok=%v err=%v, want AI_ROUTE_UNSUPPORTED", reason, ok, err)
	}

	// Entrance 2: Protected Local App SubmitLocalAppScenarioJob with committed Cloud AIConfig.
	aiCfg := appAIConfig("app.privacy-local", &runtimev1.AIConfigCapabilityIntent{
		CapabilityContract: aicapabilities.AudioTranscribe,
		Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
			ConnectorRef: f.connectorID,
			Target: &runtimev1.CloudModelTarget{
				Provider:     "openai",
				ModelId:      "gpt-transcribe",
				WireDialect:  "openai.audio_transcriptions",
				TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_CATALOG,
			},
		}},
	})
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", aiCfg); err != nil {
		t.Fatalf("store AIConfig: %v", err)
	}
	localAppCtx := cloudLocalAppDecisionContext("user-001", "app.privacy-local", "privacy-subject", accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	localResp, err := f.service.SubmitLocalAppScenarioJob(localAppCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		RoutePolicy: runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechTranscribe{
			SpeechTranscribe: proto.Clone(spec).(*runtimev1.SpeechTranscribeScenarioSpec),
		},
	})
	if localResp != nil {
		t.Fatalf("protected Local App local_only cloud transcribe returned job: %+v", localResp)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
		t.Fatalf("protected Local App local_only reason=%v ok=%v err=%v, want AI_ROUTE_UNSUPPORTED", reason, ok, err)
	}

	// Entrance 3: External route with local_only = true must also fail closed.
	extCtx := executionintent.WithIntent(scenarioJobUserContext("app.privacy", "user-001"), executionintent.Intent{
		CapabilityContract:  aicapabilities.AudioTranscribe,
		Route:               runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL,
		ExternalExecutorRef: "ext-whisper-1",
		ExternalTargetRef:   "whisper-large",
	})
	_, err = f.service.SubmitScenarioJob(extCtx, &runtimev1.SubmitScenarioJobRequest{
		Head: &runtimev1.ScenarioRequestHead{
			AppId:         "app.privacy",
			SubjectUserId: "user-001",
			RoutePolicy:   runtimev1.RoutePolicyConstraint_ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY,
		},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		Spec:         &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{SpeechTranscribe: proto.Clone(spec).(*runtimev1.SpeechTranscribeScenarioSpec)}},
	})
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
		t.Fatalf("external local_only reason=%v ok=%v err=%v, want AI_ROUTE_UNSUPPORTED", reason, ok, err)
	}

	if got := upstreamRequests.Load(); got != 0 {
		t.Fatalf("local_only speech transcribe dispatched %d upstream requests, want 0", got)
	}
	if len(f.service.scenarioJobs.jobs) != 0 {
		t.Fatalf("local_only speech transcribe created %d jobs, want 0", len(f.service.scenarioJobs.jobs))
	}
}

// ---------------------------------------------------------------------------
// 4. Protected Boundary Redline: Video (service_tier, execution_expires_after_sec),
//    Music (negative_prompt, style, title), World (tags, seed, non-owned/HTTPS
//    source) MUST be rejected in SubmitLocalAppScenarioJob.
// ---------------------------------------------------------------------------

func TestCloudVerticalProtectedBoundaryRedline_DisallowedVideoMusicWorldFieldsRejected(t *testing.T) {
	svc := newTestService(nil)
	ctx := cloudLocalAppDecisionContext("user-001", "app.boundary", "boundary-subject", accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)

	cases := []struct {
		name string
		req  *runtimev1.SubmitLocalAppScenarioJobRequest
	}{
		{
			name: "video/service_tier",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate{
					VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
						Prompt:  "a sailing ship",
						Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
						Options: &runtimev1.VideoGenerationOptions{ServiceTier: "priority"},
					},
				},
			},
		},
		{
			name: "video/execution_expires_after_sec",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoGenerate{
					VideoGenerate: &runtimev1.VideoGenerateScenarioSpec{
						Prompt:  "a sailing ship",
						Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
						Options: &runtimev1.VideoGenerationOptions{ExecutionExpiresAfterSeconds: 120},
					},
				},
			},
		},
		{
			name: "music/negative_prompt",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_MusicGenerate{
					MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{
						Prompt:         "calm piano",
						NegativePrompt: "heavy drums",
					},
				},
			},
		},
		{
			name: "music/style",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_MusicGenerate{
					MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{
						Prompt: "calm piano",
						Style:  "ambient jazz",
					},
				},
			},
		},
		{
			name: "music/title",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_MusicGenerate{
					MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{
						Prompt: "calm piano",
						Title:  "Midnight Etude",
					},
				},
			},
		},
		{
			name: "world/tags",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_WorldGenerate{
					WorldGenerate: &runtimev1.WorldGenerateScenarioSpec{
						TextPrompt: "a misty forest clearing",
						Tags:       []string{"nature"},
					},
				},
			},
		},
		{
			name: "world/seed",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_WorldGenerate{
					WorldGenerate: &runtimev1.WorldGenerateScenarioSpec{
						TextPrompt: "a misty forest clearing",
						Seed:       42,
					},
				},
			},
		},
		{
			name: "world/https_media_input",
			req: &runtimev1.SubmitLocalAppScenarioJobRequest{
				Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_WorldGenerate{
					WorldGenerate: &runtimev1.WorldGenerateScenarioSpec{
						TextPrompt: "a misty forest clearing",
						Inputs: []*runtimev1.MediaInputItem{
							mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "https://example.com/world.png"),
						},
					},
				},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, err := svc.SubmitLocalAppScenarioJob(ctx, tc.req)
			if resp != nil || err == nil {
				t.Fatalf("%s was admitted: resp=%+v err=%v", tc.name, resp, err)
			}
			reason, ok := grpcerr.ExtractReasonCode(err)
			if !ok || (reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED && reason != runtimev1.ReasonCode_AI_INPUT_INVALID) {
				t.Fatalf("%s unexpected reason=%v ok=%v err=%v", tc.name, reason, ok, err)
			}
		})
	}
	if len(svc.scenarioJobs.jobs) != 0 {
		t.Fatalf("rejected protected requests published %d jobs", len(svc.scenarioJobs.jobs))
	}
}

// ---------------------------------------------------------------------------
// 5. ExecutionDiagnostic propagation across ScenarioJob, LocalAppScenarioJob,
//    ScenarioStreamFailed, LocalAppTextTurnFailed, AiRealtimeFailure, and
//    gRPC status details (aidiagnostic.ExtractProto).
// ---------------------------------------------------------------------------

func TestCloudVerticalExecutionDiagnosticPropagationAcrossAllSurfaces(t *testing.T) {
	const rawSecret = "sk-live-secret-token-9876543210"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("x-request-id", "req_diag_cloud_001")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = fmt.Fprintf(w, `{"error":{"code":"rate_limit_exceeded","message":"quota hit for Authorization: Bearer %s"}}`, rawSecret)
	}))
	defer server.Close()

	f := newManagedCloudScenarioTestFixture(t, "openai", "gpt-6-luna", server.URL+"/v1", Config{AllowLoopbackEndpoint: true})
	textTarget := &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "day0-diag-text-v1",
		WireDialect:  nimillm.DialectOpenAIResponses,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	}
	imageTarget := &runtimev1.CloudModelTarget{
		Provider:     "openai",
		ModelId:      "day0-diag-image-v1",
		WireDialect:  nimillm.DialectOpenAIImages,
		TargetSource: runtimev1.CloudModelTargetSource_CLOUD_MODEL_TARGET_SOURCE_DIRECT,
	}

	assertUpstreamDiag := func(t *testing.T, surface string, diag *runtimev1.ExecutionDiagnostic, wantDialect string) {
		t.Helper()
		if diag == nil {
			t.Fatalf("%s: expected non-nil ExecutionDiagnostic", surface)
		}
		if diag.GetLayer() != aidiagnostic.UpstreamOrEngine.ToProto() {
			t.Fatalf("%s: layer = %v, want %v", surface, diag.GetLayer(), aidiagnostic.UpstreamOrEngine.ToProto())
		}
		if wantDialect != "" && diag.GetDialect() != wantDialect {
			t.Fatalf("%s: dialect = %q, want %q", surface, diag.GetDialect(), wantDialect)
		}
		if diag.GetUpstreamStatus() != http.StatusTooManyRequests || diag.GetUpstreamCode() != "rate_limit_exceeded" || !diag.GetRetryable() {
			t.Fatalf("%s: unexpected diagnostic fields = %+v", surface, diag)
		}
		if strings.Contains(diag.GetUpstreamMessage(), rawSecret) {
			t.Fatalf("%s: secret leaked into UpstreamMessage: %q", surface, diag.GetUpstreamMessage())
		}
	}

	// (a) gRPC status details (aidiagnostic.ExtractProto) on sync ExecuteScenario.
	fpTextCtx := executionintent.WithIntent(scenarioJobUserContext("app.diag", "user-001"), executionintent.Intent{
		CapabilityContract: aicapabilities.TextGenerate,
		Route:              runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		ConnectorRef:       f.connectorID,
		CloudModelTarget:   textTarget,
	})
	_, err := f.service.ExecuteScenario(fpTextCtx, &runtimev1.ExecuteScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.diag", SubjectUserId: "user-001", TimeoutMs: 10_000},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "trigger diagnostic"}},
			},
		}},
	})
	assertUpstreamDiag(t, "gRPC status ExecuteScenario", aidiagnostic.ExtractProto(err), nimillm.DialectOpenAIResponses)

	// (b) ScenarioStreamFailed.Diagnostic on StreamScenario.
	fpStream := &mockScenarioEventStream{ctx: fpTextCtx}
	if err := f.service.StreamScenario(&runtimev1.StreamScenarioRequest{
		Head:          &runtimev1.ScenarioRequestHead{AppId: "app.diag", SubjectUserId: "user-001", TimeoutMs: 10_000},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_STREAM,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextGenerate{
			TextGenerate: &runtimev1.TextGenerateScenarioSpec{
				Input: []*runtimev1.ChatMessage{{Role: "user", Content: "trigger stream diagnostic"}},
			},
		}},
	}, fpStream); err != nil {
		t.Fatalf("StreamScenario rpc err: %v", err)
	}
	if len(fpStream.events) == 0 || fpStream.events[len(fpStream.events)-1].GetFailed() == nil {
		t.Fatalf("StreamScenario missing FAILED event: %+v", fpStream.events)
	}
	assertUpstreamDiag(t, "ScenarioStreamFailed", fpStream.events[len(fpStream.events)-1].GetFailed().GetDiagnostic(), nimillm.DialectOpenAIResponses)

	// (c) LocalAppTextTurnFailed.Diagnostic on StreamLocalAppTextTurn.
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig("app.diag-local",
		&runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: aicapabilities.TextGenerate,
			Route:              &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: textTarget}},
		},
		&runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: aicapabilities.ImageGenerate,
			Route:              &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{ConnectorRef: f.connectorID, Target: imageTarget}},
		},
	)); err != nil {
		t.Fatalf("store Local App AIConfig: %v", err)
	}
	localTurnStream := &mockLocalAppTextTurnStream{
		ctx: cloudLocalAppDecisionContext("user-001", "app.diag-local", "diag-subject", accountservice.LocalAppOperationTextTurnStream, localappop.AppOperationIDTextTurnStream),
	}
	if err := f.service.StreamLocalAppTextTurn(&runtimev1.StreamLocalAppTextTurnRequest{
		Spec: &runtimev1.LocalAppTextTurnSpec{
			Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "trigger local app stream diagnostic"}},
		},
	}, localTurnStream); err != nil {
		t.Fatalf("StreamLocalAppTextTurn rpc err: %v", err)
	}
	if len(localTurnStream.events) == 0 || localTurnStream.events[len(localTurnStream.events)-1].GetFailed() == nil {
		t.Fatalf("StreamLocalAppTextTurn missing FAILED event: %+v", localTurnStream.events)
	}
	assertUpstreamDiag(t, "LocalAppTextTurnFailed", localTurnStream.events[len(localTurnStream.events)-1].GetFailed().GetDiagnostic(), nimillm.DialectOpenAIResponses)

	// (d) ScenarioJob.Diagnostic (first-party) and (e) LocalAppScenarioJob.Diagnostic (protected Local App).
	localSubmitCtx := cloudLocalAppDecisionContext("user-001", "app.diag-local", "diag-subject", accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit)
	submitted, err := f.service.SubmitLocalAppScenarioJob(localSubmitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{
			ImageGenerate: &runtimev1.ImageGenerateScenarioSpec{Prompt: "trigger async job diagnostic"},
		},
	})
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob(diag): %v", err)
	}
	jobID := submitted.GetJob().GetJobId()
	terminal := waitForScenarioJobTerminalForLocalTextTest(t, f.service, jobID)
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED {
		t.Fatalf("async diagnostic job status = %v, want FAILED", terminal.GetStatus())
	}
	assertUpstreamDiag(t, "ScenarioJob", terminal.GetDiagnostic(), nimillm.DialectOpenAIImages)

	localGetCtx := cloudLocalAppDecisionContext("user-001", "app.diag-local", "diag-subject", accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	localGet, err := f.service.GetLocalAppScenarioJob(localGetCtx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: jobID})
	if err != nil {
		t.Fatalf("GetLocalAppScenarioJob(diag): %v", err)
	}
	assertUpstreamDiag(t, "LocalAppScenarioJob", localGet.GetJob().GetDiagnostic(), nimillm.DialectOpenAIImages)

	// (f) AiRealtimeFailure.Diagnostic via completeRealtimeResponse.
	rtStream, err := realtimecore.NewStream[*runtimev1.AiRealtimeEvent](realtimecore.Config{
		RealtimeSessionID: "rt-diag-session",
		ChannelID:         "ch-rt-diag",
		AdapterKind:       "ai",
		Generation:        1,
		Capacity:          8,
	})
	if err != nil {
		t.Fatalf("realtimecore.NewStream: %v", err)
	}
	if err := rtStream.Transition(1, realtimecore.LifecycleReady); err != nil {
		t.Fatalf("rtStream.Transition(Ready): %v", err)
	}
	reader, releaseReader, err := rtStream.ClaimReader()
	if err != nil {
		t.Fatalf("rtStream.ClaimReader: %v", err)
	}
	defer releaseReader()
	rtCtx, rtCancel := context.WithCancel(context.Background())
	defer rtCancel()
	rtRecord := &realtimeSessionRecord{
		sessionID:          "rt-diag-session",
		channelID:          "ch-rt-diag",
		generation:         1,
		stream:             rtStream,
		ctx:                rtCtx,
		cancel:             rtCancel,
		terminalDone:       make(chan struct{}),
		requestsByResponse: map[string]string{"prov-resp-1": "req-rt-1"},
		tracksByProvider:   map[string]*realtimeOutputTrack{},
		tracksByRuntime:    map[string]*realtimeOutputTrack{},
	}
	track := &realtimeOutputTrack{
		providerResponseID: "prov-resp-1",
		requestID:          "req-rt-1",
		outputTrackID:      "track-1",
	}
	f.service.completeRealtimeResponse(rtRecord, track, nimillm.RealtimeResponseStatusFailed, nil)
	var rtFailure *runtimev1.AiRealtimeFailure
	for len(reader) > 0 {
		ev := <-reader
		if fail := ev.GetFailure(); fail != nil {
			rtFailure = fail
			break
		}
	}
	if rtFailure == nil || rtFailure.GetDiagnostic() == nil {
		t.Fatalf("AiRealtimeFailure missing Diagnostic: %+v", rtFailure)
	}
	if rtFailure.GetDiagnostic().GetLayer() != aidiagnostic.UpstreamOrEngine.ToProto() ||
		rtFailure.GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_INTERNAL {
		t.Fatalf("AiRealtimeFailure diagnostic = %+v", rtFailure.GetDiagnostic())
	}
}

// ---------------------------------------------------------------------------
// 6. InputCleanupDisposition boundary: present ONLY on first-party
//    ScenarioJob, structurally absent from LocalAppScenarioJob.
// ---------------------------------------------------------------------------

func TestCloudVerticalInputCleanupDispositionBoundary_FirstPartyOnly(t *testing.T) {
	svc := newTestService(nil)
	const (
		jobID   = "job-cloud-cleanup-boundary"
		appID   = "app.cleanup-boundary"
		userID  = "user-001"
		subject = "cleanup-subject"
	)
	now := timestamppb.New(time.Now().UTC())
	job := &runtimev1.ScenarioJob{
		JobId:         jobID,
		Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: userID},
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_GENERATE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		RouteDecision: runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD,
		Status:        runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	owner := &localAppJobOwner{
		AccountID:            userID,
		ProducerAppID:        appID,
		RegisteredAppSubject: subject,
	}
	svc.scenarioJobs.mu.Lock()
	svc.scenarioJobs.jobs[jobID] = &scenarioJobRecord{
		job:           job,
		localAppOwner: owner,
		cloudAssembly: &cloudResolvedAssembly{
			Connector: connector.ConnectorRecord{
				Provider: "dashscope",
			},
		},
	}
	rec := svc.scenarioJobs.jobs[jobID]
	for i, id := range []string{"12f65f19-d092-432a-bbba-382aedc51133", "ecc5d6ae-80f5-4ffa-a470-48a00dc84614"} {
		digest := strings.Repeat(strconv.Itoa(i+1), 64)
		rec.stagedInputs = append(rec.stagedInputs, nimillm.StagedInputRecord{Mode: "realm_relay", ContentIndex: i, StagingID: id, SHA256: digest, ExpiresAt: now.AsTime().Add(time.Minute).Format(time.RFC3339)})
		rec.cloudAssembly.Inputs = append(rec.cloudAssembly.Inputs, mediacustody.CapturedInput{SourceKind: mediacustody.SourceKindArtifact, Ordinal: i, SHA256: digest})
	}
	svc.scenarioJobs.mu.Unlock()
	if err := svc.scenarioJobs.recordInputCleanup(jobID, nimillm.InputCleanupResult{Scope: "realm_relay",
		State:       "unconfirmed",
		Unconfirmed: 2,
		ReasonCode:  runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED,
	}); err != nil {
		t.Fatalf("recordInputCleanup: %v", err)
	}

	// First-party GetScenarioJob exposes InputCleanupDisposition on ScenarioJob.
	fpResp, err := svc.GetScenarioJob(
		localAppOwnerCallContext(scenarioJobUserContext(appID, userID), accountservice.LocalAppCallerDecision{
			AccountID:            userID,
			AppID:                appID,
			RegisteredAppSubject: subject,
		}),
		&runtimev1.GetScenarioJobRequest{JobId: jobID},
	)
	if err != nil {
		t.Fatalf("GetScenarioJob: %v", err)
	}
	cleanup := fpResp.GetJob().GetInputCleanup()
	if cleanup == nil ||
		cleanup.GetScope() != "realm_relay" ||
		cleanup.GetState() != runtimev1.InputCleanupState_INPUT_CLEANUP_STATE_UNCONFIRMED ||
		cleanup.GetReasonCode() != runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED {
		t.Fatalf("first-party ScenarioJob.InputCleanup = %+v", cleanup)
	}

	// Protected LocalApp GetLocalAppScenarioJob must NOT expose InputCleanupDisposition.
	localCtx := cloudLocalAppDecisionContext(userID, appID, subject, accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	localResp, err := svc.GetLocalAppScenarioJob(localCtx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: jobID})
	if err != nil {
		t.Fatalf("GetLocalAppScenarioJob: %v", err)
	}
	if localResp.GetJob().GetJobId() != jobID {
		t.Fatalf("unexpected LocalAppScenarioJob = %+v", localResp.GetJob())
	}
	if localResp.GetJob().ProtoReflect().Descriptor().Fields().ByName("input_cleanup") != nil {
		t.Fatal("LocalAppScenarioJob must not define input_cleanup field")
	}
}

// ---------------------------------------------------------------------------
// 7. GetScenarioJobResponse & GetLocalAppScenarioJobResponse: oneof result
//    (VoiceCreate / VisionLocate) + independent observation_issue populated
//    simultaneously without conflict.
// ---------------------------------------------------------------------------

func TestCloudVerticalGetScenarioJobResponses_ResultOneofAndIndependentObservationIssue(t *testing.T) {
	const (
		appID   = "app.result-oneof"
		userID  = "user-001"
		subject = "result-oneof-subject"
	)
	now := timestamppb.New(time.Now().UTC())
	owner := &localAppJobOwner{AccountID: userID, ProducerAppID: appID, RegisteredAppSubject: subject}
	decision := accountservice.LocalAppCallerDecision{
		AccountID:            userID,
		AppID:                appID,
		RegisteredAppSubject: subject,
		Operation:            accountservice.LocalAppOperationScenarioJobGet,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  localappop.AppOperationIDScenarioJobGet,
	}
	fpCtx := localAppOwnerCallContext(scenarioJobUserContext(appID, userID), decision)
	localCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision)

	issue := &runtimev1.ScenarioJobObservationIssue{
		ReasonCode: runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT,
		ObservedAt: now,
	}

	t.Run("voice_create", func(t *testing.T) {
		svc := newTestService(nil)
		const jobID = "job-result-voice-create"
		const voiceAssetID = jobID
		job := &runtimev1.ScenarioJob{
			JobId:         jobID,
			Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: userID},
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			Status:        runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
			CreatedAt:     now,
			UpdatedAt:     now,
		}
		svc.scenarioJobs.createOwned(job, nil, owner)
		svc.scenarioJobs.mu.Lock()
		rec := svc.scenarioJobs.jobs[jobID]
		rec.voiceAsset = &runtimev1.VoiceAsset{
			VoiceAssetId:     voiceAssetID,
			AppId:            appID,
			SubjectUserId:    userID,
			CreationSource:   runtimev1.VoiceCreationSource_VOICE_CREATION_SOURCE_TEXT_DESCRIPTION,
			Status:           runtimev1.VoiceAssetStatus_VOICE_ASSET_STATUS_ACTIVE,
			Provider:         "mistral",
			ModelId:          "voxtral-mini-tts-2603",
			ProviderVoiceRef: "provider-voice-1",
			CreatedAt:        now,
			UpdatedAt:        now,
		}
		rec.voiceReference = voiceAssetReference(voiceAssetID)
		rec.observationIssue = proto.Clone(issue).(*runtimev1.ScenarioJobObservationIssue)
		svc.scenarioJobs.mu.Unlock()

		fp, err := svc.GetScenarioJob(fpCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetScenarioJob(voice_create): %v", err)
		}
		if fp.GetVoiceCreate().GetAsset().GetVoiceAssetId() != voiceAssetID ||
			fp.GetVoiceCreate().GetVoiceReference().GetVoiceAssetId() != voiceAssetID ||
			fp.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
			t.Fatalf("first-party voice_create response = %+v", fp)
		}
		la, err := svc.GetLocalAppScenarioJob(localCtx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetLocalAppScenarioJob(voice_create): %v", err)
		}
		if la.GetVoiceCreate().GetAsset().GetVoiceAssetId() != voiceAssetID ||
			la.GetVoiceCreate().GetVoiceReference().GetVoiceAssetId() != voiceAssetID ||
			la.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
			t.Fatalf("local-app voice_create response = %+v", la)
		}
	})

	t.Run("vision_locate", func(t *testing.T) {
		svc := newTestService(nil)
		const jobID = "job-result-vision-locate"
		job := &runtimev1.ScenarioJob{
			JobId:         jobID,
			Head:          &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: userID},
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_VISION_LOCATE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			Status:        runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
			CreatedAt:     now,
			UpdatedAt:     now,
		}
		svc.scenarioJobs.createOwned(job, nil, owner)
		svc.scenarioJobs.mu.Lock()
		rec := svc.scenarioJobs.jobs[jobID]
		specJSON, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(&runtimev1.VisionLocateScenarioSpec{
			ImageArtifactId: "art-vision-1",
			Query:           "cup",
			Geometry:        runtimev1.VisionLocateGeometry_VISION_LOCATE_GEOMETRY_BOX,
		})
		if err != nil {
			svc.scenarioJobs.mu.Unlock()
			t.Fatal(err)
		}
		rec.resolvedAssembly = &localResolvedAssembly{
			Request: localResolvedAssemblyRequest{
				Kind:    "vision.locate",
				Payload: specJSON,
			},
			LoadPlan: localResolvedAssemblyLoadPlan{
				Kind: "vision",
				Vision: &localResolvedAssemblyVisionPlan{
					Width:  100,
					Height: 100,
				},
			},
		}
		rec.visionLocate = &runtimev1.VisionLocateResult{
			ImageArtifactId: "art-vision-1",
			Width:           100,
			Height:          100,
			Locations: []*runtimev1.VisionLocation{
				{
					Label: proto.String("cup"),
					Geometry: &runtimev1.VisionLocation_Box{
						Box: &runtimev1.VisionLocateBox{X1: 0.1, Y1: 0.1, X2: 0.5, Y2: 0.5},
					},
				},
			},
		}
		rec.observationIssue = proto.Clone(issue).(*runtimev1.ScenarioJobObservationIssue)
		svc.scenarioJobs.mu.Unlock()

		fp, err := svc.GetScenarioJob(fpCtx, &runtimev1.GetScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetScenarioJob(vision_locate): %v", err)
		}
		if len(fp.GetVisionLocate().GetLocations()) != 1 || fp.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
			t.Fatalf("first-party vision_locate response = %+v", fp)
		}
		la, err := svc.GetLocalAppScenarioJob(localCtx, &runtimev1.GetLocalAppScenarioJobRequest{JobId: jobID})
		if err != nil {
			t.Fatalf("GetLocalAppScenarioJob(vision_locate): %v", err)
		}
		if len(la.GetVisionLocate().GetLocations()) != 1 || la.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_PROVIDER_TIMEOUT {
			t.Fatalf("local-app vision_locate response = %+v", la)
		}
	})
}
