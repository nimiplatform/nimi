package comfyui

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
)

func sampleTextToImageTemplate() externalexec.ComfyWorkflowTemplate {
	minSeed := int64(0)
	maxSeed := int64(math.MaxInt64)
	minDim := int64(64)
	maxDim := int64(4096)
	return externalexec.ComfyWorkflowTemplate{
		APIPromptJSON: `{
			"4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdxl.safetensors"}},
			"5": {"class_type": "EmptyLatentImage", "inputs": {"width": 512, "height": 512, "batch_size": 1}},
			"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default prompt", "clip": ["4", 1]}},
			"7": {"class_type": "CLIPTextEncode", "inputs": {"text": "default neg", "clip": ["4", 1]}},
			"3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 20, "cfg": 7.5, "sampler_name": "euler", "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["5", 0]}},
			"8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
			"9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": "nimi"}},
			"50": {"class_type": "OptionalPreprocessor", "inputs": {"mode": "fast"}},
			"51": {"class_type": "PreviewImage", "inputs": {"images": ["50", 0]}}
		}`,
		InputBindings: []externalexec.ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
			{LogicalField: "negative_prompt", NodeID: "7", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: false},
			{LogicalField: "width", NodeID: "5", InputKey: "width", ValueType: externalexec.ComfyValueInt64, MinInt: &minDim, MaxInt: &maxDim},
			{LogicalField: "height", NodeID: "5", InputKey: "height", ValueType: externalexec.ComfyValueInt64, MinInt: &minDim, MaxInt: &maxDim},
			{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, MinInt: &minSeed, MaxInt: &maxSeed, RandomizeWhenOmitted: true},
		},
		OutputBindings: []externalexec.ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}
}

func sampleImageToImageTemplate() externalexec.ComfyWorkflowTemplate {
	tpl := sampleTextToImageTemplate()
	tpl.APIPromptJSON = `{
		"4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdxl.safetensors"}},
		"10": {"class_type": "LoadImage", "inputs": {"image": "placeholder.png"}},
		"11": {"class_type": "VAEEncode", "inputs": {"pixels": ["10", 0], "vae": ["4", 2]}},
		"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default prompt", "clip": ["4", 1]}},
		"7": {"class_type": "CLIPTextEncode", "inputs": {"text": "default neg", "clip": ["4", 1]}},
		"3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 20, "cfg": 7.5, "model": ["4", 0], "positive": ["6", 0], "negative": ["7", 0], "latent_image": ["11", 0]}},
		"8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["4", 2]}},
		"9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": "nimi"}}
	}`
	minSeed := int64(0)
	maxSeed := int64(math.MaxInt64)
	tpl.InputBindings = []externalexec.ComfyInputBinding{
		{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
		{LogicalField: "negative_prompt", NodeID: "7", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: false},
		{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, MinInt: &minSeed, MaxInt: &maxSeed, RandomizeWhenOmitted: true},
		{LogicalField: "reference_image", NodeID: "10", InputKey: "image", ValueType: externalexec.ComfyValueImageRef, Required: true},
	}
	return tpl
}

func decodeNodeInput(t *testing.T, rawJSON, nodeID, inputKey string) any {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(rawJSON))
	dec.UseNumber()
	var root map[string]map[string]any
	if err := dec.Decode(&root); err != nil {
		t.Fatalf("decode graph: %v", err)
	}
	inputs, ok := root[nodeID]["inputs"].(map[string]any)
	if !ok {
		t.Fatalf("node %s inputs missing", nodeID)
	}
	return inputs[inputKey]
}

func TestBuildFrozenGraph_64BitSeedPrecisionAndExplicitZero(t *testing.T) {
	tpl := sampleTextToImageTemplate()

	cases := []struct {
		name      string
		seedInput any
		wantSeed  int64
		wantLit   string
	}{
		{name: "explicit int64 zero", seedInput: int64(0), wantSeed: 0, wantLit: "0"},
		{name: "explicit pointer zero", seedInput: func() *int64 { v := int64(0); return &v }(), wantSeed: 0, wantLit: "0"},
		{name: "explicit json.Number zero", seedInput: json.Number("0"), wantSeed: 0, wantLit: "0"},
		{name: "lab max int32 2147483647", seedInput: int64(2147483647), wantSeed: 2147483647, wantLit: "2147483647"},
		{name: "above float64 safe int 2^53+1", seedInput: int64(9007199254740993), wantSeed: 9007199254740993, wantLit: "9007199254740993"},
		{name: "json.Number 2^53+1", seedInput: json.Number("9007199254740993"), wantSeed: 9007199254740993, wantLit: "9007199254740993"},
		{name: "math.MaxInt64", seedInput: int64(math.MaxInt64), wantSeed: math.MaxInt64, wantLit: "9223372036854775807"},
		{name: "uint64 math.MaxInt64", seedInput: uint64(math.MaxInt64), wantSeed: math.MaxInt64, wantLit: "9223372036854775807"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			randomCalled := false
			res, err := BuildFrozenGraph(tpl, nil, ParameterValues{
				"prompt": "a precision mountain",
				"seed":   tc.seedInput,
				"width":  int64(1024),
				"height": int64(768),
			}, InjectOptions{
				RandomSeedFunc: func() (int64, error) {
					randomCalled = true
					return 777777, nil
				},
			})
			if err != nil {
				t.Fatalf("BuildFrozenGraph: %v", err)
			}
			if randomCalled {
				t.Fatalf("RandomSeedFunc must NEVER be invoked when explicit seed (%s) is supplied", tc.name)
			}
			if res.ResolvedSeed == nil || *res.ResolvedSeed != tc.wantSeed {
				t.Fatalf("ResolvedSeed = %v, want %d", res.ResolvedSeed, tc.wantSeed)
			}
			gotNum, ok := decodeNodeInput(t, res.FrozenAPIPromptJSON, "3", "seed").(json.Number)
			if !ok {
				t.Fatalf("frozen seed is not json.Number")
			}
			if gotNum.String() != tc.wantLit {
				t.Fatalf("frozen JSON seed literal = %q, want %q", gotNum.String(), tc.wantLit)
			}
			if !strings.Contains(res.FrozenAPIPromptJSON, `"seed":`+tc.wantLit) {
				t.Fatalf("raw JSON does not preserve exact integer literal %q: %s", tc.wantLit, res.FrozenAPIPromptJSON)
			}
			// Verify unbound keys remained untouched.
			if gotCkpt := decodeNodeInput(t, res.FrozenAPIPromptJSON, "4", "ckpt_name"); gotCkpt != "sdxl.safetensors" {
				t.Fatalf("unbound node 4 ckpt_name modified: %v", gotCkpt)
			}
			if gotSteps, ok := decodeNodeInput(t, res.FrozenAPIPromptJSON, "3", "steps").(json.Number); !ok || gotSteps.String() != "20" {
				t.Fatalf("unbound key 3.steps modified: %v", gotSteps)
			}
		})
	}
}

func TestBuildFrozenGraph_RejectsFloat64ForInt64Binding(t *testing.T) {
	tpl := sampleTextToImageTemplate()
	_, err := BuildFrozenGraph(tpl, nil, ParameterValues{
		"prompt": "float seed",
		"seed":   float64(9007199254740992),
	}, InjectOptions{})
	if err == nil {
		t.Fatalf("expected float64 for int64 seed binding to be rejected")
	}
	reason, ok := grpcerr.ExtractReasonCode(err)
	if !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("reason = %v (ok=%v), want AI_INPUT_INVALID", reason, ok)
	}
}

func TestBuildFrozenGraph_RandomSeedGeneratedOnceAcrossMultipleBindingsAndFrozen(t *testing.T) {
	tpl := sampleTextToImageTemplate()
	// Add a second sampler node sharing the same logical "seed" field to prove
	// a single random seed is generated ONCE per request and frozen in the graph.
	tpl.APIPromptJSON = `{
		"4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdxl.safetensors"}},
		"6": {"class_type": "CLIPTextEncode", "inputs": {"text": "default", "clip": ["4", 1]}},
		"3": {"class_type": "KSampler", "inputs": {"seed": 1, "positive": ["6", 0]}},
		"30": {"class_type": "KSampler", "inputs": {"seed": 2, "positive": ["3", 0]}},
		"9": {"class_type": "SaveImage", "inputs": {"images": ["30", 0]}}
	}`
	minSeed := int64(0)
	maxSeed := int64(math.MaxInt64)
	tpl.InputBindings = []externalexec.ComfyInputBinding{
		{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: externalexec.ComfyValueString, Required: true},
		{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, MinInt: &minSeed, MaxInt: &maxSeed, RandomizeWhenOmitted: true},
		{LogicalField: "seed", NodeID: "30", InputKey: "seed", ValueType: externalexec.ComfyValueInt64, MinInt: &minSeed, MaxInt: &maxSeed, RandomizeWhenOmitted: true},
	}

	var calls atomic.Int32
	const chosenSeed int64 = 9007199254740995 // > 2^53

	// Test both omitted key and typed nil pointer (*int64)(nil).
	for _, params := range []ParameterValues{
		{"prompt": "random once"},
		{"prompt": "random nil ptr", "seed": (*int64)(nil)},
	} {
		calls.Store(0)
		res, err := BuildFrozenGraph(tpl, nil, params, InjectOptions{
			RandomSeedFunc: func() (int64, error) {
				calls.Add(1)
				return chosenSeed, nil
			},
		})
		if err != nil {
			t.Fatalf("BuildFrozenGraph: %v", err)
		}
		if calls.Load() != 1 {
			t.Fatalf("RandomSeedFunc called %d times, want exactly 1", calls.Load())
		}
		if res.ResolvedSeed == nil || *res.ResolvedSeed != chosenSeed {
			t.Fatalf("ResolvedSeed = %v, want %d", res.ResolvedSeed, chosenSeed)
		}
		seed3 := decodeNodeInput(t, res.FrozenAPIPromptJSON, "3", "seed").(json.Number).String()
		seed30 := decodeNodeInput(t, res.FrozenAPIPromptJSON, "30", "seed").(json.Number).String()
		if seed3 != "9007199254740995" || seed30 != "9007199254740995" {
			t.Fatalf("expected both samplers to freeze identical 64-bit seed, got node3=%s node30=%s", seed3, seed30)
		}
	}

	// Default crypto/rand path must produce non-negative 64-bit seeds.
	resA, err := BuildFrozenGraph(tpl, nil, ParameterValues{"prompt": "crypto rand A"}, InjectOptions{})
	if err != nil {
		t.Fatalf("crypto rand A: %v", err)
	}
	resB, err := BuildFrozenGraph(tpl, nil, ParameterValues{"prompt": "crypto rand B"}, InjectOptions{})
	if err != nil {
		t.Fatalf("crypto rand B: %v", err)
	}
	if resA.ResolvedSeed == nil || *resA.ResolvedSeed < 0 || resB.ResolvedSeed == nil || *resB.ResolvedSeed < 0 {
		t.Fatalf("expected non-negative random seeds, got %v and %v", resA.ResolvedSeed, resB.ResolvedSeed)
	}
	if *resA.ResolvedSeed == *resB.ResolvedSeed {
		t.Fatalf("two independent crypto/rand 64-bit seeds collided: %d", *resA.ResolvedSeed)
	}
}

func TestBuildFrozenGraph_ForbidsUnboundMutationsAndUndeclaredInputImage(t *testing.T) {
	tpl := sampleTextToImageTemplate()

	// Unbound logical key must be rejected.
	_, err := BuildFrozenGraph(tpl, nil, ParameterValues{
		"prompt":    "ok",
		"ckpt_name": "evil.safetensors",
	}, InjectOptions{})
	if err == nil {
		t.Fatalf("expected unbound key modification to be rejected")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("reason = %v (ok=%v), want AI_INPUT_INVALID", reason, ok)
	}

	// input.image request against text-only target must be rejected before dispatch.
	_, err = BuildFrozenGraph(tpl, nil, ParameterValues{
		"prompt": "ok",
	}, InjectOptions{RequireInputImage: true})
	if err == nil {
		t.Fatalf("expected RequireInputImage on target without input.image binding to fail")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("reason = %v (ok=%v), want AI_MEDIA_OPTION_UNSUPPORTED", reason, ok)
	}

	// reference_image param against target with binding but WITHOUT input.image feature declared.
	imgTpl := sampleImageToImageTemplate()
	_, err = BuildFrozenGraph(imgTpl, nil, ParameterValues{
		"prompt":          "ok",
		"reference_image": "nimi/job-1/ref.png",
	}, InjectOptions{})
	if err == nil {
		t.Fatalf("expected input.image to fail when supported_features lacks input.image")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("reason = %v (ok=%v), want AI_MEDIA_OPTION_UNSUPPORTED", reason, ok)
	}

	// Valid image-to-image target with input.image declared and image uploaded later preserves 64-bit seed!
	res, err := BuildFrozenGraph(imgTpl, []string{aicapabilities.FeatureInputImage}, ParameterValues{
		"prompt": "with ref",
		"seed":   int64(9007199254740993),
	}, InjectOptions{RequireInputImage: true})
	if err != nil {
		t.Fatalf("expected RequireInputImage on image-to-image target to succeed: %v", err)
	}
	injected, err := InjectUploadedImageRefs(res.FrozenAPIPromptJSON, imgTpl.InputBindings, map[string]string{
		"reference_image": "nimi/job-42/input.png",
	}, externalexec.AdapterComfyUIServer)
	if err != nil {
		t.Fatalf("InjectUploadedImageRefs: %v", err)
	}
	if got := decodeNodeInput(t, injected, "10", "image"); got != "nimi/job-42/input.png" {
		t.Fatalf("injected LoadImage.image = %v, want nimi/job-42/input.png", got)
	}
	if gotSeed := decodeNodeInput(t, injected, "3", "seed").(json.Number).String(); gotSeed != "9007199254740993" {
		t.Fatalf("InjectUploadedImageRefs corrupted 64-bit seed: got %s", gotSeed)
	}
}

func TestRequiredOutputAncestorsAndNodeErrorsImpact(t *testing.T) {
	tpl := sampleTextToImageTemplate()

	ancestors, err := RequiredOutputAncestors(tpl.APIPromptJSON, tpl.OutputBindings)
	if err != nil {
		t.Fatalf("RequiredOutputAncestors: %v", err)
	}
	wantAncestors := map[string]struct{}{
		"9": {}, "8": {}, "3": {}, "4": {}, "5": {}, "6": {}, "7": {},
	}
	if !reflect.DeepEqual(ancestors, wantAncestors) {
		t.Fatalf("ancestors = %v, want %v", ancestors, wantAncestors)
	}

	// Unbound / side-branch node_errors (nodes 50 and 51) must NOT impact required output 9.
	impacted, err := ImpactedRequiredNodeErrors(tpl.APIPromptJSON, tpl.OutputBindings, map[string]any{
		"50": map[string]any{"errors": []any{"bad optional preprocessor"}},
		"51": map[string]any{"errors": []any{"bad preview"}},
	})
	if err != nil {
		t.Fatalf("ImpactedRequiredNodeErrors(side): %v", err)
	}
	if len(impacted) != 0 {
		t.Fatalf("expected 0 impacted nodes for side-branch errors, got %v", impacted)
	}

	// Upstream required ancestor error (node 6 CLIPTextEncode) + side-branch error (node 51) -> reports ["6"].
	impacted, err = ImpactedRequiredNodeErrors(tpl.APIPromptJSON, tpl.OutputBindings, map[string]any{
		"6":  map[string]any{"errors": []any{"missing clip"}},
		"51": map[string]any{"errors": []any{"preview error"}},
	})
	if err != nil {
		t.Fatalf("ImpactedRequiredNodeErrors(upstream): %v", err)
	}
	if !reflect.DeepEqual(impacted, []string{"6"}) {
		t.Fatalf("impacted = %v, want [6]", impacted)
	}

	// Cycle safety test.
	cyclicGraph := `{
		"1": {"class_type": "NodeA", "inputs": {"in": ["2", 0]}},
		"2": {"class_type": "NodeB", "inputs": {"in": ["1", 0]}},
		"9": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}}
	}`
	cyclicAnc, err := RequiredOutputAncestors(cyclicGraph, tpl.OutputBindings)
	if err != nil {
		t.Fatalf("cyclic graph: %v", err)
	}
	if len(cyclicAnc) != 3 {
		t.Fatalf("cyclic ancestors = %v, want 3 nodes", cyclicAnc)
	}
}

func TestImageArtifactValidation_MagicBytesAndByteBudget(t *testing.T) {
	pngBytes, jpegBytes := testPNGPayload, testJPEGPayload
	webpBytes, err := base64.StdEncoding.DecodeString("UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoCAAIAAUAmJQBOl0AAjNAA/vmo78WxSG5nxC72MKAAAA==")
	if err != nil {
		t.Fatal(err)
	}
	gifBytes, err := base64.StdEncoding.DecodeString("R0lGODdhAgACAIEAABkySwAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7")
	if err != nil {
		t.Fatal(err)
	}

	validCases := []struct {
		name     string
		data     []byte
		wantMime string
	}{
		{name: "PNG", data: pngBytes, wantMime: "image/png"},
		{name: "JPEG", data: jpegBytes, wantMime: "image/jpeg"},
		{name: "WebP", data: webpBytes, wantMime: "image/webp"},
		{name: "GIF", data: gifBytes, wantMime: "image/gif"},
	}

	for _, tc := range validCases {
		t.Run("valid_"+tc.name, func(t *testing.T) {
			var received []byte
			var receivedMime string
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				b, err := io.ReadAll(body)
				if err != nil {
					return externalexec.CollectedArtifact{}, err
				}
				received = b
				receivedMime = mime
				return externalexec.CollectedArtifact{
					ArtifactID: "art-1",
					OutputSlot: slot,
					MimeType:   mime,
					SizeBytes:  int64(len(b)),
				}, nil
			})
			art, err := ValidateAndStreamImageArtifact(context.Background(), bytes.NewReader(tc.data), int64(len(tc.data)), "result_image", tc.wantMime, 1024, sink)
			if err != nil {
				t.Fatalf("ValidateAndStreamImageArtifact(%s): %v", tc.name, err)
			}
			if receivedMime != tc.wantMime || art.MimeType != tc.wantMime {
				t.Fatalf("mime = %q/%q, want %q", receivedMime, art.MimeType, tc.wantMime)
			}
			if !bytes.Equal(received, tc.data) {
				t.Fatalf("streamed bytes differed from input")
			}
		})
	}

	// Invalid payloads must fail BEFORE invoking ArtifactSink.
	invalidPayloads := []struct {
		name string
		data []byte
	}{
		{name: "empty", data: nil},
		{name: "html_error", data: []byte("<html>502 Bad Gateway</html>")},
		{name: "json_error", data: []byte(`{"error":"not found"}`)},
		{name: "corrupt_short", data: []byte{0x00, 0x01, 0x02}},
	}
	for _, tc := range invalidPayloads {
		t.Run("invalid_"+tc.name, func(t *testing.T) {
			sinkCalled := false
			sink := externalexec.ArtifactSinkFunc(func(context.Context, string, string, io.Reader, int64) (externalexec.CollectedArtifact, error) {
				sinkCalled = true
				return externalexec.CollectedArtifact{}, nil
			})
			_, err := ValidateAndStreamImageArtifact(context.Background(), bytes.NewReader(tc.data), int64(len(tc.data)), "result_image", "image/png", 1024, sink)
			if !errors.Is(err, ErrInvalidImageArtifact) {
				t.Fatalf("expected ErrInvalidImageArtifact, got %v", err)
			}
			if sinkCalled {
				t.Fatalf("ArtifactSink must not be called for invalid image payload %s", tc.name)
			}
		})
	}

	t.Run("truncated_png_and_wrong_mime", func(t *testing.T) {
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, _, _ string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			_, err := io.Copy(io.Discard, body)
			return externalexec.CollectedArtifact{}, err
		})
		for _, data := range [][]byte{testPNGPayload[:len(testPNGPayload)/2], testJPEGPayload} {
			if _, err := ValidateAndStreamImageArtifact(context.Background(), bytes.NewReader(data), int64(len(data)), "result_image", "image/png", 1024, sink); !errors.Is(err, ErrInvalidImageArtifact) {
				t.Fatalf("invalid image returned %v", err)
			}
		}
	})

	// Exceeding maxBytes mid-stream (when Content-Length is unknown / -1) must fail with ErrArtifactTooLarge.
	t.Run("exceeds_budget_streaming", func(t *testing.T) {
		oversized := append(append([]byte(nil), testPNGPayload...), bytes.Repeat([]byte{0xAA}, 200)...)
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			_, err := io.ReadAll(body)
			return externalexec.CollectedArtifact{}, err
		})
		_, err := ValidateAndStreamImageArtifact(context.Background(), bytes.NewReader(oversized), -1, "result_image", "image/png", 64, sink)
		if !errors.Is(err, ErrArtifactTooLarge) {
			t.Fatalf("expected ErrArtifactTooLarge, got %v", err)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
		}
	})
}

func makeTestMP4Payload(brand string) []byte {
	out := make([]byte, 0, 32)
	// 20-byte ftyp box: size(4) + "ftyp"(4) + major_brand(4) + minor_version(4) + compatible_brand(4)
	out = append(out, 0x00, 0x00, 0x00, 0x14)
	out = append(out, []byte("ftyp")...)
	out = append(out, []byte(brand)...)
	out = append(out, 0x00, 0x00, 0x02, 0x00)
	out = append(out, []byte(brand)...)
	// Minimal moov box payload
	out = append(out, 0x00, 0x00, 0x00, 0x08)
	out = append(out, []byte("moov")...)
	return out
}

func makeTestWebMPayload(docType string) []byte {
	// EBML header magic 1A 45 DF A3 + docType marker
	out := []byte{0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, byte(len(docType))}
	out = append(out, []byte(docType)...)
	out = append(out, 0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x00)
	return out
}

func makeTestAnimatedWebPPayload() []byte {
	// RIFF....WEBPVP8X (chunk size 10, flags byte 0x02 = animation) + ANIM chunk
	out := make([]byte, 0, 44)
	out = append(out, []byte("RIFF")...)
	out = append(out, 0x24, 0x00, 0x00, 0x00)
	out = append(out, []byte("WEBP")...)
	out = append(out, []byte("VP8X")...)
	out = append(out, 0x0A, 0x00, 0x00, 0x00)
	out = append(out, 0x02, 0x00, 0x00, 0x00) // flags=0x02 (animation)
	out = append(out, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00)
	out = append(out, []byte("ANIM")...)
	out = append(out, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00)
	return out
}

func TestVideoArtifactValidation_SniffMagicAndStream(t *testing.T) {
	mp4Bytes := makeTestMP4Payload("isom")
	mp42Bytes := makeTestMP4Payload("mp42")
	qtBytes := makeTestMP4Payload("qt  ")
	webmBytes := makeTestWebMPayload("webm")
	mkvBytes := makeTestWebMPayload("matroska")
	animWebpBytes := makeTestAnimatedWebPPayload()
	gifBytes, err := base64.StdEncoding.DecodeString("R0lGODdhAgACAIEAABkySwAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7")
	if err != nil {
		t.Fatal(err)
	}
	stillWebpBytes, err := base64.StdEncoding.DecodeString("UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoCAAIAAUAmJQBOl0AAjNAA/vmo78WxSG5nxC72MKAAAA==")
	if err != nil {
		t.Fatal(err)
	}

	validCases := []struct {
		name         string
		data         []byte
		expectedMime string
		wantMime     string
	}{
		{name: "mp4_isom", data: mp4Bytes, expectedMime: "video/mp4", wantMime: "video/mp4"},
		{name: "mp4_mp42_wildcard", data: mp42Bytes, expectedMime: "video/*", wantMime: "video/mp4"},
		{name: "quicktime", data: qtBytes, expectedMime: "video/quicktime", wantMime: "video/quicktime"},
		{name: "webm", data: webmBytes, expectedMime: "video/webm", wantMime: "video/webm"},
		{name: "matroska", data: mkvBytes, expectedMime: "video/x-matroska", wantMime: "video/x-matroska"},
		{name: "animated_gif", data: gifBytes, expectedMime: "image/gif", wantMime: "image/gif"},
		{name: "animated_webp", data: animWebpBytes, expectedMime: "image/webp", wantMime: "image/webp"},
	}

	for _, tc := range validCases {
		t.Run("valid_"+tc.name, func(t *testing.T) {
			sniffed, err := SniffVideoMagic(tc.data)
			if err != nil || sniffed != tc.wantMime {
				t.Fatalf("SniffVideoMagic(%s) = (%q, %v), want (%q, nil)", tc.name, sniffed, err, tc.wantMime)
			}
			var gotBytes []byte
			var gotMime string
			sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
				b, err := io.ReadAll(body)
				if err != nil {
					return externalexec.CollectedArtifact{}, err
				}
				gotBytes = b
				gotMime = mime
				return externalexec.CollectedArtifact{
					ArtifactID: "vid-1",
					OutputSlot: slot,
					MimeType:   mime,
					SizeBytes:  int64(len(b)),
				}, nil
			})
			art, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.VideoGenerate, bytes.NewReader(tc.data), int64(len(tc.data)), "result_video", tc.expectedMime, 4096, sink)
			if err != nil {
				t.Fatalf("ValidateAndStreamMediaArtifact(%s): %v", tc.name, err)
			}
			if gotMime != tc.wantMime || art.MimeType != tc.wantMime || art.OutputSlot != "result_video" {
				t.Fatalf("got mime=%q art=%+v, want mime=%q slot=result_video", gotMime, art, tc.wantMime)
			}
			if !bytes.Equal(gotBytes, tc.data) {
				t.Fatalf("streamed video bytes mismatch for %s", tc.name)
			}
		})
	}

	// Non-video / invalid payloads MUST fail BEFORE calling ArtifactSink.
	invalidPayloads := []struct {
		name string
		data []byte
	}{
		{name: "empty", data: nil},
		{name: "html_error", data: []byte("<html>502 Bad Gateway</html>")},
		{name: "still_png", data: testPNGPayload},
		{name: "still_jpeg", data: testJPEGPayload},
		{name: "still_webp", data: stillWebpBytes},
		{name: "still_avif", data: makeTestMP4Payload("avif")},
		{name: "still_heic", data: makeTestMP4Payload("heic")},
	}
	for _, tc := range invalidPayloads {
		t.Run("invalid_"+tc.name, func(t *testing.T) {
			if _, err := SniffVideoMagic(tc.data); !errors.Is(err, ErrInvalidVideoArtifact) {
				t.Fatalf("SniffVideoMagic(%s) err = %v, want ErrInvalidVideoArtifact", tc.name, err)
			}
			sinkCalled := false
			sink := externalexec.ArtifactSinkFunc(func(context.Context, string, string, io.Reader, int64) (externalexec.CollectedArtifact, error) {
				sinkCalled = true
				return externalexec.CollectedArtifact{}, nil
			})
			_, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.VideoGenerate, bytes.NewReader(tc.data), int64(len(tc.data)), "result_video", "video/mp4", 4096, sink)
			if !errors.Is(err, ErrInvalidVideoArtifact) {
				t.Fatalf("ValidateAndStreamMediaArtifact(%s) err = %v, want ErrInvalidVideoArtifact", tc.name, err)
			}
			if sinkCalled {
				t.Fatalf("ArtifactSink must not be called for invalid video payload %s", tc.name)
			}
		})
	}

	t.Run("mime_mismatch_and_content_length_truncation", func(t *testing.T) {
		sinkCalled := false
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, _, _ string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			sinkCalled = true
			_, err := io.Copy(io.Discard, body)
			return externalexec.CollectedArtifact{}, err
		})
		// Expected video/mp4 but got video/webm -> fail before sink.
		if _, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.VideoGenerate, bytes.NewReader(webmBytes), int64(len(webmBytes)), "result_video", "video/mp4", 4096, sink); !errors.Is(err, ErrInvalidVideoArtifact) {
			t.Fatalf("expected ErrInvalidVideoArtifact on mime mismatch, got %v", err)
		}
		if sinkCalled {
			t.Fatal("sink should not be invoked on mime mismatch")
		}
		// Content-Length declares more bytes than stream delivers -> truncated error.
		if _, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.VideoGenerate, bytes.NewReader(mp4Bytes), int64(len(mp4Bytes)+100), "result_video", "video/mp4", 4096, sink); !errors.Is(err, ErrInvalidVideoArtifact) {
			t.Fatalf("expected ErrInvalidVideoArtifact on Content-Length mismatch, got %v", err)
		}
	})

	t.Run("exceeds_video_budget_and_default_cap", func(t *testing.T) {
		if got := effectiveMaxArtifactBytes(0, aicapabilities.VideoGenerate); got != DefaultMaxVideoArtifactBytes {
			t.Fatalf("video default cap = %d, want %d (512 MiB)", got, DefaultMaxVideoArtifactBytes)
		}
		if got := effectiveMaxArtifactBytes(0, aicapabilities.ImageGenerate); got != DefaultMaxArtifactBytes {
			t.Fatalf("image default cap = %d, want %d (256 MiB)", got, DefaultMaxArtifactBytes)
		}
		oversized := append(append([]byte(nil), mp4Bytes...), bytes.Repeat([]byte{0xBB}, 200)...)
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, _, _ string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			_, err := io.ReadAll(body)
			return externalexec.CollectedArtifact{}, err
		})
		_, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.VideoGenerate, bytes.NewReader(oversized), -1, "result_video", "video/mp4", 100, sink)
		if !errors.Is(err, ErrArtifactTooLarge) {
			t.Fatalf("expected ErrArtifactTooLarge, got %v", err)
		}
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
			t.Fatalf("reason = %v (ok=%v), want AI_OUTPUT_INVALID", reason, ok)
		}
	})

	t.Run("image_generate_delegates_and_rejects_mp4", func(t *testing.T) {
		sink := externalexec.ArtifactSinkFunc(func(_ context.Context, slot, mime string, body io.Reader, _ int64) (externalexec.CollectedArtifact, error) {
			b, err := io.ReadAll(body)
			return externalexec.CollectedArtifact{ArtifactID: "img-1", OutputSlot: slot, MimeType: mime, SizeBytes: int64(len(b))}, err
		})
		art, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.ImageGenerate, bytes.NewReader(testPNGPayload), int64(len(testPNGPayload)), "result_image", "image/png", 4096, sink)
		if err != nil || art.MimeType != "image/png" {
			t.Fatalf("image.generate delegation failed: art=%+v err=%v", art, err)
		}
		if _, err := ValidateAndStreamMediaArtifact(context.Background(), aicapabilities.ImageGenerate, bytes.NewReader(mp4Bytes), int64(len(mp4Bytes)), "result_image", "image/png", 4096, sink); !errors.Is(err, ErrInvalidImageArtifact) {
			t.Fatalf("expected image.generate to reject MP4 with ErrInvalidImageArtifact, got %v", err)
		}
	})
}
