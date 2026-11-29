package externalexec

import (
	"context"
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
)

type stubInspector struct{ kind AdapterKind }

func (s stubInspector) Kind() AdapterKind { return s.kind }
func (s stubInspector) CheckEndpoint(context.Context, ResolvedEndpoint) (EndpointHealth, error) {
	return EndpointHealth{OK: true}, nil
}
func (s stubInspector) DiscoverTargets(context.Context, ResolvedEndpoint, string) ([]DiscoveredTarget, error) {
	return nil, nil
}

type stubTextEmbed struct{}

func (stubTextEmbed) ExecuteTextSync(context.Context, ResolvedEndpoint, *TextCapture) (TextOutcome, error) {
	return TextOutcome{}, nil
}
func (stubTextEmbed) ExecuteTextStream(context.Context, ResolvedEndpoint, *TextCapture, TextDeltaFunc) (TextOutcome, error) {
	return TextOutcome{}, nil
}
func (stubTextEmbed) ExecuteEmbed(context.Context, ResolvedEndpoint, *EmbedCapture) (EmbedOutcome, error) {
	return EmbedOutcome{}, nil
}

type stubMediaJob struct{}

func (stubMediaJob) SubmitMediaJob(context.Context, ResolvedEndpoint, *MediaJobCapture) (ExternalJobReceipt, error) {
	return ExternalJobReceipt{}, nil
}
func (stubMediaJob) ObserveMediaJob(context.Context, ResolvedEndpoint, *MediaJobCapture, ExternalJobReceipt, ProgressFunc) (ExternalJobObservation, error) {
	return ExternalJobObservation{}, nil
}
func (stubMediaJob) CancelMediaJob(context.Context, ResolvedEndpoint, *MediaJobCapture, ExternalJobReceipt) (ExternalCancelOutcome, error) {
	return ExternalCancelOutcome{}, nil
}
func (stubMediaJob) CollectMediaArtifacts(context.Context, ResolvedEndpoint, *MediaJobCapture, ExternalJobObservation, ArtifactSink) ([]CollectedArtifact, error) {
	return nil, nil
}

func TestRegistry_RegisterAndLookupNarrowInterfaces(t *testing.T) {
	reg := NewRegistry()

	if err := reg.RegisterInspector(stubInspector{kind: AdapterOllama}); err != nil {
		t.Fatalf("RegisterInspector(ollama): %v", err)
	}
	if err := reg.RegisterInspector(stubInspector{kind: AdapterOllama}); err == nil {
		t.Fatalf("expected duplicate inspector registration to fail")
	}
	if err := reg.RegisterInspector(nil); err == nil {
		t.Fatalf("expected nil inspector to fail")
	}
	if err := reg.RegisterInspector(stubInspector{kind: AdapterKind("unknown")}); err == nil {
		t.Fatalf("expected invalid kind inspector to fail")
	}

	if err := reg.RegisterTextEmbed(AdapterOllama, stubTextEmbed{}); err != nil {
		t.Fatalf("RegisterTextEmbed: %v", err)
	}
	if err := reg.RegisterMediaJob(AdapterComfyUIServer, stubMediaJob{}); err != nil {
		t.Fatalf("RegisterMediaJob: %v", err)
	}

	if _, ok := reg.Inspector(AdapterOllama); !ok {
		t.Fatalf("expected ollama inspector found")
	}
	if _, ok := reg.TextEmbed(AdapterOllama); !ok {
		t.Fatalf("expected ollama TextEmbedExecutor found")
	}
	if _, ok := reg.MediaJob(AdapterOllama); ok {
		t.Fatalf("ollama must not be registered as MediaJobExecutor")
	}
	if _, ok := reg.MediaJob(AdapterComfyUIServer); !ok {
		t.Fatalf("expected comfyui_server MediaJobExecutor found")
	}
	if _, ok := reg.TextEmbed(AdapterComfyUIServer); ok {
		t.Fatalf("comfyui_server must not be registered as TextEmbedExecutor")
	}
}

func TestResolvedEndpoint_StringRedactsOriginAndBearerToken(t *testing.T) {
	ep := ResolvedEndpoint{
		ExecutorID:  "exec-1",
		AdapterKind: AdapterComfyAPIV2,
		Locality:    LocalityCloud,
		BaseURL:     "https://secret-origin.example.com",
		AuthKind:    AuthBearerToken,
		BearerToken: "super-secret-bearer-token",
		Generation:  3,
	}
	summary := ep.String()
	if strings.Contains(summary, "secret-origin.example.com") {
		t.Fatalf("String() leaked BaseURL: %s", summary)
	}
	if strings.Contains(summary, "super-secret-bearer-token") {
		t.Fatalf("String() leaked BearerToken: %s", summary)
	}
}

func TestValidateComfyWorkflowTemplate_CanonicalHashAndNodeExtraction(t *testing.T) {
	// Include a 64-bit integer seed > 2^53 to verify exact int64 precision is preserved.
	rawA := `{
		"9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": "nimi"}},
		"3": {"class_type": "KSampler", "inputs": {"seed": 9007199254740993, "steps": 20, "positive": ["6", 0]}},
		"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "a cat"}}
	}`
	rawB := `{"3":{"inputs":{"positive":["6",0],"steps":20,"seed":9007199254740993},"class_type":"KSampler"},"6":{"class_type":"CLIPTextEncode","inputs":{"text":"a cat"}},"9":{"class_type":"SaveImage","inputs":{"filename_prefix":"nimi","images":["8",0]}}}`

	minSeed := int64(0)
	maxSeed := int64(9223372036854775807)
	tplA := ComfyWorkflowTemplate{
		APIPromptJSON: rawA,
		InputBindings: []ComfyInputBinding{
			{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: ComfyValueInt64, MinInt: &minSeed, MaxInt: &maxSeed, RandomizeWhenOmitted: true},
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString, Required: true},
		},
		OutputBindings: []ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
		// Spoofed caller-provided required_node_classes must be ignored and recomputed from graph.
		RequiredNodeClasses: []string{"OnlySaveImage"},
	}
	tplB := ComfyWorkflowTemplate{
		APIPromptJSON: rawB,
		InputBindings: []ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString, Required: true},
			{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: ComfyValueInt64, MinInt: &minSeed, MaxInt: &maxSeed, RandomizeWhenOmitted: true},
		},
		OutputBindings: []ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}

	valA, err := ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, nil, tplA)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate(A): %v", err)
	}
	valB, err := ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, nil, tplB)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate(B): %v", err)
	}

	if valA.ContentSHA256 != valB.ContentSHA256 {
		t.Fatalf("canonical ContentSHA256 mismatch: %s vs %s", valA.ContentSHA256, valB.ContentSHA256)
	}
	if !strings.Contains(valA.Template.APIPromptJSON, "9007199254740993") {
		t.Fatalf("64-bit integer precision lost in canonical APIPromptJSON: %s", valA.Template.APIPromptJSON)
	}
	wantClasses := []string{"CLIPTextEncode", "KSampler", "SaveImage"}
	if strings.Join(valA.Template.RequiredNodeClasses, ",") != strings.Join(wantClasses, ",") {
		t.Fatalf("RequiredNodeClasses = %v, want %v", valA.Template.RequiredNodeClasses, wantClasses)
	}
}

func TestValidateComfyWorkflowTemplate_Rejections(t *testing.T) {
	baseGraph := `{"3":{"class_type":"KSampler","inputs":{"seed":0,"positive":["6",0]}},"6":{"class_type":"CLIPTextEncode","inputs":{"text":""}},"9":{"class_type":"SaveImage","inputs":{"images":["3",0]}}}`
	validOutput := []ComfyOutputBinding{{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", Required: true}}

	cases := []struct {
		name       string
		capability string
		features   []string
		tpl        ComfyWorkflowTemplate
	}{
		{
			name:       "unsupported capability",
			capability: aicapabilities.TextGenerate,
			tpl:        ComfyWorkflowTemplate{APIPromptJSON: baseGraph, OutputBindings: validOutput},
		},
		{
			name:       "missing node id in input binding",
			capability: aicapabilities.ImageGenerate,
			tpl: ComfyWorkflowTemplate{
				APIPromptJSON:  baseGraph,
				InputBindings:  []ComfyInputBinding{{LogicalField: "prompt", NodeID: "999", InputKey: "text", ValueType: ComfyValueString}},
				OutputBindings: validOutput,
			},
		},
		{
			name:       "binding over wired node link rejected",
			capability: aicapabilities.ImageGenerate,
			tpl: ComfyWorkflowTemplate{
				APIPromptJSON:  baseGraph,
				InputBindings:  []ComfyInputBinding{{LogicalField: "prompt", NodeID: "3", InputKey: "positive", ValueType: ComfyValueString}},
				OutputBindings: validOutput,
			},
		},
		{
			name:       "input.image feature without image_ref binding",
			capability: aicapabilities.ImageGenerate,
			features:   []string{aicapabilities.FeatureInputImage},
			tpl: ComfyWorkflowTemplate{
				APIPromptJSON:  baseGraph,
				InputBindings:  []ComfyInputBinding{{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString}},
				OutputBindings: validOutput,
			},
		},
		{
			name:       "missing output bindings",
			capability: aicapabilities.ImageGenerate,
			tpl:        ComfyWorkflowTemplate{APIPromptJSON: baseGraph},
		},
		{
			name:       "randomize_when_omitted on non-int64",
			capability: aicapabilities.ImageGenerate,
			tpl: ComfyWorkflowTemplate{
				APIPromptJSON:  baseGraph,
				InputBindings:  []ComfyInputBinding{{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString, RandomizeWhenOmitted: true}},
				OutputBindings: validOutput,
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ValidateComfyWorkflowTemplate(tc.capability, tc.features, tc.tpl); err == nil {
				t.Fatalf("expected validation error for %s", tc.name)
			}
		})
	}
}
