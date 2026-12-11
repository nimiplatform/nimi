package ai

import (
	"bytes"
	"encoding/json"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/proto"
)

func TestGeminiDecisionMixedMediaOrderAndPreDispatchValidation(t *testing.T) {
	imageA := l1CarrierPNGBytes(t)
	pic := image.NewRGBA(image.Rect(0, 0, 2, 2))
	pic.Set(0, 0, color.RGBA{R: 255, A: 255})
	var pngB bytes.Buffer
	if err := png.Encode(&pngB, pic); err != nil {
		t.Fatal(err)
	}
	imageB := pngB.Bytes()
	pdf := []byte("%PDF-1.7\n% ordered document\n%%EOF\n")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var wire struct {
			Input []struct {
				Type string
				MIME string `json:"mime_type"`
				Data []byte
			}
			Questions map[string]struct {
				Type     string
				Criteria []string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&wire); err != nil {
			t.Error(err)
			return
		}
		q := wire.Questions["rating"]
		if len(wire.Input) != 3 {
			t.Errorf("wire input count = %d, want 3", len(wire.Input))
			return
		}
		if wire.Input[0].Type != "image" || wire.Input[0].MIME != "image/png" || !bytes.Equal(wire.Input[0].Data, imageA) ||
			wire.Input[1].Type != "image" || wire.Input[1].MIME != "image/png" || !bytes.Equal(wire.Input[1].Data, imageB) ||
			wire.Input[2].Type != "document" || wire.Input[2].MIME != "application/pdf" || !bytes.Equal(wire.Input[2].Data, pdf) ||
			q.Type != "score" || len(q.Criteria) != 2 || q.Criteria[0] != "absent" || q.Criteria[1] != "present" {
			t.Error("wrong shared input or rubric")
		}
		_, _ = io.WriteString(w, `{"answers":{"rating":{"type":"score","score":0.8,"legend":{"1":"present","0":"absent"},"probabilities":{"1":0.8,"0":0.2}}}}`)
	}))
	defer server.Close()
	f := newManagedCloudScenarioTestFixture(t, "gemini", "gemini-decision-1", server.URL, Config{AllowLoopbackEndpoint: true})
	ctx := withCloudScenarioTestIntent(scenarioJobUserContext(cloudDecideAppID, cloudDecideUserID), "text.decide", f.targetRef)
	f.service.audit = auditlog.New(64)
	owner := &runtimeartifact.ArtifactOwner{AppID: cloudDecideAppID, SubjectUserID: cloudDecideUserID}
	putImageArtifactRecordForTest(t, f.service, "decision-image-a", owner, "image/png", imageA)
	putImageArtifactRecordForTest(t, f.service, "decision-image-b", owner, "image/png", imageB)
	putImageArtifactRecordForTest(t, f.service, "decision-pdf", owner, "application/pdf", pdf)
	request := &runtimev1.ExecuteScenarioRequest{
		Head: &runtimev1.ScenarioRequestHead{AppId: cloudDecideAppID, SubjectUserId: cloudDecideUserID}, ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextDecide{TextDecide: &runtimev1.TextDecideScenarioSpec{
			Inputs: []*runtimev1.MediaInputItem{
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "decision-image-a"),
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "decision-image-b"),
				mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_DOCUMENT, "decision-pdf"),
			},
			Questions: []*runtimev1.TextDecisionQuestion{{Id: "rating", Instructions: cloudDecideText("Rate the image"), Kind: &runtimev1.TextDecisionQuestion_Score{Score: &runtimev1.TextDecisionScore{Levels: []string{"absent", "present"}}}}},
		}}}}
	resp, err := f.service.ExecuteScenario(ctx, request)
	if err != nil {
		t.Fatal(err)
	}
	answer := resp.GetOutput().GetTextDecision().GetAnswers()[0].GetScore()
	if !proto.Equal(answer, &runtimev1.TextDecisionScoreAnswer{Score: 0.8, Probabilities: []float64{0.2, 0.8}}) {
		t.Fatalf("score = %v", answer)
	}
	t.Log("snapshot validated and provider received image A, image B, PDF in submission order")
	before, err := f.service.audit.ListEvents(&runtimev1.ListAuditEventsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	spec := request.GetSpec().GetTextDecide()
	spec.Questions[0].Id = "问题"
	_, err = f.service.executeCloudTextDecision(ctx, request.Head, spec, nil)
	requireCloudDecideReason(t, err, runtimev1.ReasonCode_AI_INPUT_INVALID)
	after, err := f.service.audit.ListEvents(&runtimev1.ListAuditEventsRequest{})
	if err != nil || len(after.GetEvents()) != len(before.GetEvents()) {
		t.Fatalf("invalid ID opened a cloud execution or created an audit record: %v", err)
	}
	t.Log("Unicode question ID rejected by Gemini admission before cloud execution")
}

func TestGeminiDecisionsCatalogScenario(t *testing.T) {
	const model = "gemini-decision-1"
	spec := cloudDecideSpec()
	spec.Questions[1].GetBoolean().FalseCriterion = cloudDecideText("No time pressure")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1beta/decisions" || r.Header.Get("x-goog-api-key") != "test-key" {
			t.Errorf("unexpected Gemini request to %s %s", r.Method, r.URL.Path)
		}
		var payload struct {
			Model     string
			Input     string
			Questions map[string]struct {
				Type, Instructions string
				Criteria           map[string]string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		team, urgent := payload.Questions["team"], payload.Questions["urgent"]
		sales, exists := team.Criteria["sales"]
		if payload.Model != model || payload.Input != spec.GetState().GetJson() || len(payload.Questions) != 2 ||
			team.Type != "choice" || team.Instructions != "Which team should handle this?" ||
			team.Criteria["billing"] != `{"covers":["payments","refunds"]}` || !exists || sales != "" ||
			urgent.Type != "noul" || urgent.Criteria["true_description"] != "Explicitly time-sensitive" ||
			urgent.Criteria["false_description"] != "No time pressure" {
			t.Errorf("unexpected Decisions payload: %+v", payload)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"answers":{"urgent":{"type":"noul","noul":0.91,"confidence":0.95},"team":{"type":"choice","choice":"billing","probabilities":{"sales":0.02,"billing":0.86,"technical":0.12},"confidence":0.86}},"usage":{"total_input_tokens":132,"total_output_tokens":0}}`)
	}))
	defer server.Close()
	fixture := newManagedCloudScenarioTestFixture(t, "gemini", model, server.URL+"/v1beta/openai", Config{AllowLoopbackEndpoint: true})
	ctx := withCloudScenarioTestIntent(scenarioJobUserContext(cloudDecideAppID, cloudDecideUserID), "text.decide", fixture.targetRef)
	request := &runtimev1.ExecuteScenarioRequest{
		Head:         &runtimev1.ScenarioRequestHead{AppId: cloudDecideAppID, SubjectUserId: cloudDecideUserID},
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_TEXT_DECIDE, ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_SYNC,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_TextDecide{TextDecide: spec}},
	}
	resp, err := fixture.service.ExecuteScenario(ctx, request)
	if err != nil {
		t.Fatal(err)
	}
	if resp.GetModelResolved() != model || resp.GetUsage().GetInputTokens() != 132 || resp.GetUsage().GetOutputTokens() != 0 ||
		!proto.Equal(resp.GetOutput().GetTextDecision(), cloudDecideWantResult()) {
		t.Fatalf("unexpected Gemini decision: %v", resp)
	}
	// This question ID is legal for text.decide but cannot be sent to Google.
	spec.Questions[0].Id = "部门"
	_, err = fixture.service.ExecuteScenario(ctx, request)
	requireCloudDecideReason(t, err, runtimev1.ReasonCode_AI_INPUT_INVALID)
}
