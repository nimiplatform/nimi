package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/proto"
)

// Loopback endpoints have no model-specific PNG controls. Give this test
// Host the same catalog settings while keeping the real dispatch path.
type geminiImageTestHost struct {
	remoteexecution.MediaHost
	quirks *nimillm.DialectQuirks
}

func (h geminiImageTestHost) ExecuteImage(
	ctx context.Context, c connector.ConnectorRecord, target remoteexecution.CloudDialectTarget,
	req *nimillm.ImageRequest, media mediacustody.ResolvedMedia, a remoteexecution.MediaDispatchAudit,
) (remoteexecution.MediaResponse, error) {
	target.Quirks = h.quirks
	return h.MediaHost.ExecuteImage(ctx, c, target, req, media, a)
}

func TestGeminiImageReferenceAndProviderTokenLimitOnLocalAppJob(t *testing.T) {
	// Insert one private ancillary chunk before IEND to reproduce the input
	// size without depending on a particular PNG compressor or external art.
	png := cloudTestPNGBytes(t, 1152, 864, 7, 255)
	chunk := make([]byte, 2_024_202-len(png))
	binary.BigEndian.PutUint32(chunk, uint32(len(chunk)-12))
	copy(chunk[4:], "npAD")
	binary.BigEndian.PutUint32(chunk[len(chunk)-4:], crc32.ChecksumIEEE(chunk[4:len(chunk)-4]))
	reference := bytes.Join([][]byte{png[:len(png)-12], chunk, png[len(png)-12:]}, nil)
	prompt := strings.Repeat("x", 1425)
	const model = "gemini-nano-banana-3"
	const limit = "The input token count exceeds the maximum number of tokens allowed (131072); input token count: 202401."
	encoded := base64.StdEncoding.EncodeToString(reference)
	want := []map[string]any{{"parts": []any{
		map[string]any{"text": prompt},
		map[string]any{"inlineData": map[string]any{"mimeType": "image/png", "data": encoded}},
	}}}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var request struct {
			Contents         []map[string]any
			GenerationConfig map[string]any
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil || json.Unmarshal(raw, &request) != nil || !reflect.DeepEqual(request.Contents, want) {
			t.Error("expected one prompt and one unchanged inline PNG")
		}
		if r.URL.Path != "/v1beta/models/"+model+":generateContent" ||
			nimillm.MapField(nimillm.MapField(request.GenerationConfig["responseFormat"], "image"), "mimeType") != "IMAGE_PNG" {
			t.Error("expected Gemini image generation with PNG output")
		}
		config := request.GenerationConfig
		if nimillm.MapField(config["imageConfig"], "aspectRatio") != "4:3" ||
			nimillm.MapField(config["imageConfig"], "imageSize") != "1K" ||
			config["candidateCount"] != float64(1) {
			t.Error("expected one 4:3 image at the requested resolution")
		}
		if bytes.Count(raw, []byte(prompt)) != 1 || bytes.Count(raw, []byte(encoded)) != 1 {
			t.Error("unexpected copy of the prompt or image outside the user content")
		}
		t.Logf("request bytes=%d prompt bytes=%d reference bytes=%d", len(raw), len(prompt), len(reference))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"`+limit+`"}}`)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "gemini", model, server.URL+"/v1beta", Config{AllowLoopbackEndpoint: true})
	row := connector.FindCatalogModelByProviderModelID(f.service.speechCatalog, "user-001", "gemini", model)
	f.service.remoteMediaHost = geminiImageTestHost{f.service.remoteMediaHost, connector.DialectQuirksForTarget("gemini", nimillm.DialectGeminiImages, model, row)}
	submit := bindImageTargetForTest(t, f, cloudModelTargetForDescriptor(f.descriptor, "image.generate"))
	owner := &runtimeartifact.ArtifactOwner{SubjectUserID: "user-001", RegisteredAppSubject: "protected-app-principal", AppID: "nimi.realm-persona-studio"}
	putImageArtifactRecordForTest(t, f.service, "scene", owner, "image/png", reference)
	image := &runtimev1.ImageGenerateScenarioSpec{
		Prompt: prompt, Size: "1K", AspectRatio: "4:3", OutputFormat: "png", N: proto.Int32(1),
		Inputs: []*runtimev1.MediaInputItem{mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "scene")},
	}
	res, err := f.service.SubmitLocalAppScenarioJob(submit, &runtimev1.SubmitLocalAppScenarioJobRequest{
		Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageGenerate{ImageGenerate: image},
	})
	if err != nil {
		t.Fatal(err)
	}
	id := res.GetJob().GetJobId()
	waitForScenarioJobTerminalForLocalTextTest(t, f.service, id)
	get := cloudLocalAppDecisionContext(owner.SubjectUserID, owner.AppID, owner.RegisteredAppSubject, accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
	result, err := f.service.GetLocalAppScenarioJob(get, &runtimev1.GetLocalAppScenarioJobRequest{JobId: id})
	if err != nil {
		t.Fatal(err)
	}
	job := result.GetJob()
	diag := job.GetDiagnostic()
	if calls.Load() != 1 || job.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED ||
		job.GetReasonCode() != runtimev1.ReasonCode_AI_INPUT_INVALID ||
		diag.GetDialect() != nimillm.DialectGeminiImages || diag.GetUpstreamStatus() != http.StatusBadRequest ||
		diag.GetRetryable() || diag.GetUpstreamMessage() != limit {
		t.Fatalf("calls=%d status=%v reason=%v diagnostic=%v", calls.Load(), job.GetStatus(), job.GetReasonCode(), diag)
	}
}
