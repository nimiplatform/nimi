package ai

import (
	"math"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"google.golang.org/protobuf/proto"
)

func TestImageAnalysisProtectedSubmission(t *testing.T) {
	normal := &runtimev1.NormalMapScenarioSpec{ImageArtifactId: "owned-texture", Convention: runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_DIRECTX, Strength: proto.Float32(.75)}
	request := &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_ImageNormalMap{ImageNormalMap: normal}}
	spec, kind, err := validateLocalAppScenarioJobRequest(request)
	if err != nil || kind != runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP || !proto.Equal(spec.GetImageNormalMap(), normal) {
		t.Fatalf("normal map ingress: %v %v", spec, err)
	}
	normal.ImageArtifactId = "different"
	if spec.GetImageNormalMap().ImageArtifactId != "owned-texture" {
		t.Fatal("caller mutated captured source")
	}
	for _, strength := range []float32{0, 2.1, float32(math.NaN())} {
		normal.Strength = &strength
		if _, _, err := validateLocalAppScenarioJobRequest(request); err == nil {
			t.Fatalf("invalid strength %v", strength)
		}
	}
	normal.Strength = nil
	normal.Convention = runtimev1.NormalMapConvention_NORMAL_MAP_CONVENTION_UNSPECIFIED
	if _, _, err := validateLocalAppScenarioJobRequest(request); err != nil {
		t.Fatalf("optional convention and strength: %v", err)
	}
	normal.Convention = runtimev1.NormalMapConvention(99)
	if _, _, err := validateLocalAppScenarioJobRequest(request); err == nil {
		t.Fatal("accepted unsupported normal map convention")
	}
	hand := &runtimev1.HandLandmarksScenarioSpec{ImageArtifactId: "owned-hand"}
	request.Spec = &runtimev1.SubmitLocalAppScenarioJobRequest_VisionHandLandmarks{VisionHandLandmarks: hand}
	spec, kind, err = validateLocalAppScenarioJobRequest(request)
	if err != nil || kind != runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS || !proto.Equal(spec.GetVisionHandLandmarks(), hand) {
		t.Fatalf("hand job ingress: %v %v", spec, err)
	}
	for _, kind := range []runtimev1.ScenarioType{kind, runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP} {
		if err := validateScenarioExecutionMode(kind, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB); err != nil {
			t.Fatal(err)
		}
		if err := validateScenarioExecutionMode(kind, runtimev1.ExecutionMode_EXECUTION_MODE_SYNC); err == nil {
			t.Fatal("admitted synchronous image analysis")
		}
	}
}

func TestNormalMapTerminalArtifactMatchesSource(t *testing.T) {
	source := l1CarrierPNGBytes(t)
	record := &scenarioJobRecord{
		resolvedAssembly: &localResolvedAssembly{
			Inputs: []mediacustody.CapturedInput{{
				Role:       mediacustody.RoleSource,
				MediaKind:  mediacustody.MediaKindImage,
				Ordinal:    0,
				SourceKind: mediacustody.SourceKindArtifact,
				MIMEType:   "image/png",
				SHA256:     sha256HexOf(source),
				SizeBytes:  int64(len(source)),
				Width:      1,
				Height:     1,
			}},
		},
		job: &runtimev1.ScenarioJob{
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_IMAGE_NORMAL_MAP,
			Status:       runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED,
			Artifacts:    []*runtimev1.ScenarioArtifact{{MimeType: "image/png", Width: 1, Height: 1, SizeBytes: int64(len(source))}},
		},
	}
	if err := validateScenarioJobTerminalResults(record); err != nil {
		t.Fatal(err)
	}
	record.job.Artifacts[0].Height = 2
	if err := validateScenarioJobTerminalResults(record); err == nil {
		t.Fatal("accepted material map with different source geometry")
	}
	record.job.Artifacts = nil
	if err := validateScenarioJobTerminalResults(record); err == nil {
		t.Fatal("published normal map success without an image")
	}
}
func TestHandResultProjection(t *testing.T) {
	hands := &runtimev1.HandLandmarksResult{ImageArtifactId: "owned-hand", Width: 640, Height: 480}
	job := &runtimev1.ScenarioJob{JobId: "job-1", TraceId: "trace", ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VISION_HAND_LANDMARKS, Status: runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED, HandLandmarks: hands}
	projected, err := projectLocalAppScenarioJob(job)
	if err != nil || !proto.Equal(projected.GetHandLandmarks(), hands) {
		t.Fatal(projected, err)
	}
	hands.Hands = []*runtimev1.HandObservation{{Joints: []*runtimev1.HandLandmark{{X: 1, Y: 2}}}}
	if _, err := projectLocalAppScenarioJob(job); err == nil {
		t.Fatal("projected incomplete hand")
	}
	job.Status = runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED
	if _, err := projectLocalAppScenarioJob(job); err == nil {
		t.Fatal("projected hand result from failed job")
	}
}
