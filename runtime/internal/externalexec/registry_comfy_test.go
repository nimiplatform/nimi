package externalexec

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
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

func TestComfyCanonicalMediaSlots_ThreeIndependentSlotsFanOutAndDerivation(t *testing.T) {
	multiSlotGraph := `{
		"6":  {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
		"7":  {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
		"10": {"class_type": "LoadImage", "inputs": {"image": "ref0.png"}},
		"11": {"class_type": "LoadImage", "inputs": {"image": "ref1.png"}},
		"12": {"class_type": "LoadImageMask", "inputs": {"image": "mask.png"}},
		"3":  {"class_type": "KSampler", "inputs": {"seed": 42, "denoise": 0.75, "positive": ["6", 0], "negative": ["7", 0]}},
		"9":  {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}}
	}`
	validOutput := []ComfyOutputBinding{
		{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
	}

	t.Run("3 independent canonical slots (reference.image.0, reference.image.1, mask.image)", func(t *testing.T) {
		tpl := ComfyWorkflowTemplate{
			APIPromptJSON: multiSlotGraph,
			InputBindings: []ComfyInputBinding{
				{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString, Required: true},
				{LogicalField: "negative_prompt", NodeID: "7", InputKey: "text", ValueType: ComfyValueString},
				{LogicalField: "seed", NodeID: "3", InputKey: "seed", ValueType: ComfyValueInt64, RandomizeWhenOmitted: true},
				{LogicalField: "denoise", NodeID: "3", InputKey: "denoise", ValueType: ComfyValueFloat64},
				{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef, Required: true},
				{LogicalField: "reference.image.1", NodeID: "11", InputKey: "image", ValueType: ComfyValueImageRef, Required: true},
				{LogicalField: "mask.image", NodeID: "12", InputKey: "image", ValueType: ComfyValueImageRef, Required: false},
			},
			OutputBindings: validOutput,
		}

		val, err := ValidateComfyWorkflowTemplateForAdapter(
			AdapterComfyUIServer,
			aicapabilities.ImageGenerate,
			[]string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
			tpl,
		)
		if err != nil {
			t.Fatalf("ValidateComfyWorkflowTemplateForAdapter: %v", err)
		}
		if len(val.MediaSlots) != 3 {
			t.Fatalf("MediaSlots len = %d, want 3: %+v", len(val.MediaSlots), val.MediaSlots)
		}
		wantKeys := []string{"reference.image.0", "reference.image.1", "mask.image"}
		for i, wantKey := range wantKeys {
			if val.MediaSlots[i].CanonicalKey != wantKey || val.MediaSlots[i].FanOutCount != 1 {
				t.Fatalf("MediaSlots[%d] = %+v, want key=%s fanout=1", i, val.MediaSlots[i], wantKey)
			}
		}

		roles, err := DeriveComfyMediaRoleCapabilities(AdapterComfyUIServer, val.Template.InputBindings)
		if err != nil {
			t.Fatalf("DeriveComfyMediaRoleCapabilities: %v", err)
		}
		if len(roles) != 2 {
			t.Fatalf("InputRoles len = %d, want 2: %+v", len(roles), roles)
		}
		refRole := roles[0]
		if refRole.Role != capabilitydriver.MediaInputRoleReference || refRole.MediaKind != capabilitydriver.MediaKindImage ||
			refRole.MinItems != 2 || refRole.MaxItems == nil || *refRole.MaxItems != 2 ||
			refRole.CarrierMode != capabilitydriver.MediaCarrierModeArtifactOnly {
			t.Fatalf("unexpected reference role spec: %+v", refRole)
		}
		maskRole := roles[1]
		if maskRole.Role != capabilitydriver.MediaInputRoleMask || maskRole.MediaKind != capabilitydriver.MediaKindImage ||
			maskRole.MinItems != 0 || maskRole.MaxItems == nil || *maskRole.MaxItems != 1 ||
			maskRole.CarrierMode != capabilitydriver.MediaCarrierModeArtifactOnly {
			t.Fatalf("unexpected mask role spec: %+v", maskRole)
		}

		profile, verifyState, err := DeriveComfyCapabilityProfile(
			AdapterComfyUIServer,
			aicapabilities.ImageGenerate,
			val.Template.InputBindings,
			val.Template.OutputBindings,
			val.SupportedFeatures,
		)
		if err != nil {
			t.Fatalf("DeriveComfyCapabilityProfile: %v", err)
		}
		if verifyState != capabilitydriver.VerificationStateUnverified {
			t.Fatalf("verifyState = %q, want unverified", verifyState)
		}
		if profile.WireDialect != "comfyui.workflow" || profile.Image == nil || !profile.Image.SupportsNegativePrompt || !profile.Image.SupportsSeed || !profile.Image.SupportsStrength {
			t.Fatalf("unexpected derived CapabilityProfile: %+v", profile)
		}

		// Derived slot summary and CapabilityProfile must NEVER leak APIPromptJSON or internal node IDs.
		slotsJSON, _ := json.Marshal(val.MediaSlots)
		profileJSON, _ := json.Marshal(profile)
		for _, blob := range []string{string(slotsJSON), string(profileJSON)} {
			for _, secret := range []string{"CLIPTextEncode", "LoadImageMask", "KSampler", "ref0.png", "denoise"} {
				if strings.Contains(blob, secret) {
					t.Fatalf("derived projection leaked workflow internals %q: %s", secret, blob)
				}
			}
		}

		// Deterministic mapping from ordered L1 CapturedInput without any caller logical_slot.
		mapped, err := MapCapturedInputsToComfyArtifacts(AdapterComfyUIServer, val.Template.InputBindings, []mediacustody.CapturedInput{
			{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-ref-0", MIMEType: "image/png"},
			{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, Ordinal: 1, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-ref-1", MIMEType: "image/jpeg"},
			{Role: mediacustody.RoleMask, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindArtifact, CustodyBodyID: "body-mask-0", MIMEType: "image/png"},
		})
		if err != nil {
			t.Fatalf("MapCapturedInputsToComfyArtifacts: %v", err)
		}
		if len(mapped) != 3 ||
			mapped[0].LogicalField != "reference.image.0" || mapped[0].CustodyBodyID != "body-ref-0" ||
			mapped[1].LogicalField != "reference.image.1" || mapped[1].CustodyBodyID != "body-ref-1" ||
			mapped[2].LogicalField != "mask.image" || mapped[2].CustodyBodyID != "body-mask-0" {
			t.Fatalf("unexpected mapped artifacts: %+v", mapped)
		}

		// D-05: https_url carrier must be rejected unconditionally.
		_, err = MapCapturedInputsToComfyArtifacts(AdapterComfyUIServer, val.Template.InputBindings, []mediacustody.CapturedInput{
			{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, Ordinal: 0, SourceKind: mediacustody.SourceKindHTTPSURL, RemoteURL: "https://example.com/a.png"},
		})
		if err == nil {
			t.Fatalf("expected https_url carrier rejection")
		}
		if diag, ok := aidiagnostic.Extract(err); !ok || diag.Layer != aidiagnostic.DialectSurface {
			t.Fatalf("https_url diag = %+v (ok=%v), want DialectSurface", diag, ok)
		}
	})

	t.Run("fan-out: 2 nodes sharing reference.image.0 equals 1 logical input", func(t *testing.T) {
		fanOutTpl := ComfyWorkflowTemplate{
			APIPromptJSON: multiSlotGraph,
			InputBindings: []ComfyInputBinding{
				{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString, Required: true},
				{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef, Required: true},
				{LogicalField: "reference.image.0", NodeID: "11", InputKey: "image", ValueType: ComfyValueImageRef, Required: false},
			},
			OutputBindings: validOutput,
		}
		val, err := ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, []string{aicapabilities.FeatureInputImage}, fanOutTpl)
		if err != nil {
			t.Fatalf("ValidateComfyWorkflowTemplate(fan-out): %v", err)
		}
		if len(val.MediaSlots) != 1 || val.MediaSlots[0].CanonicalKey != "reference.image.0" || val.MediaSlots[0].FanOutCount != 2 || !val.MediaSlots[0].Required {
			t.Fatalf("fan-out MediaSlots = %+v, want 1 slot with FanOutCount=2 Required=true", val.MediaSlots)
		}
		roles, err := DeriveComfyMediaRoleCapabilities(AdapterComfyUIServer, val.Template.InputBindings)
		if err != nil {
			t.Fatalf("DeriveComfyMediaRoleCapabilities(fan-out): %v", err)
		}
		if len(roles) != 1 || roles[0].MinItems != 1 || roles[0].MaxItems == nil || *roles[0].MaxItems != 1 {
			t.Fatalf("fan-out must project MaxItems=1 (1 logical input), got %+v", roles)
		}
	})

	t.Run("honest upload media-kind declaration: server image-only vs v2 image/video/audio", func(t *testing.T) {
		if !slices.Equal(AdapterComfyUIServer.SupportedUploadMediaKinds(), []mediacustody.MediaKind{mediacustody.MediaKindImage}) {
			t.Fatalf("comfyui_server SupportedUploadMediaKinds = %v, want [image]", AdapterComfyUIServer.SupportedUploadMediaKinds())
		}
		wantV2 := []mediacustody.MediaKind{mediacustody.MediaKindImage, mediacustody.MediaKindVideo, mediacustody.MediaKindAudio}
		if !slices.Equal(AdapterComfyAPIV2.SupportedUploadMediaKinds(), wantV2) {
			t.Fatalf("comfy_api_v2 SupportedUploadMediaKinds = %v, want %v", AdapterComfyAPIV2.SupportedUploadMediaKinds(), wantV2)
		}

		videoGraph := `{
			"1": {"class_type": "LoadImage", "inputs": {"image": "first.png"}},
			"2": {"class_type": "LoadImage", "inputs": {"image": "last.png"}},
			"3": {"class_type": "LoadVideo", "inputs": {"video": "clip.mp4"}},
			"4": {"class_type": "LoadAudio", "inputs": {"audio": "track.wav"}},
			"9": {"class_type": "SaveVideo", "inputs": {"videos": ["3", 0]}}
		}`
		videoTpl := ComfyWorkflowTemplate{
			APIPromptJSON: videoGraph,
			InputBindings: []ComfyInputBinding{
				{LogicalField: "first_frame.image", NodeID: "1", InputKey: "image", ValueType: ComfyValueImageRef, Required: true},
				{LogicalField: "last_frame.image", NodeID: "2", InputKey: "image", ValueType: ComfyValueImageRef},
				{LogicalField: "reference.video.0", NodeID: "3", InputKey: "video", ValueType: ComfyValueVideoRef, Required: true},
				{LogicalField: "reference.audio.0", NodeID: "4", InputKey: "audio", ValueType: ComfyValueAudioRef},
			},
			OutputBindings: []ComfyOutputBinding{
				{OutputSlot: "result_video", NodeID: "9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
			},
		}

		// Standard ComfyUI Server (/upload/image) MUST reject video/audio media slots at adapter validation.
		if _, err := ValidateComfyWorkflowTemplateForAdapter(AdapterComfyUIServer, aicapabilities.VideoGenerate, []string{aicapabilities.FeatureInputImage}, videoTpl); err == nil {
			t.Fatalf("comfyui_server must reject video/audio media bindings")
		}
		// Honest projection for Server must only include uploadable image roles (first_frame + last_frame).
		serverRoles, err := DeriveComfyMediaRoleCapabilities(AdapterComfyUIServer, videoTpl.InputBindings)
		if err != nil {
			t.Fatalf("DeriveComfyMediaRoleCapabilities(server): %v", err)
		}
		if len(serverRoles) != 2 {
			t.Fatalf("server honest projection must omit non-uploadable video/audio, got %+v", serverRoles)
		}
		for _, r := range serverRoles {
			if r.MediaKind != capabilitydriver.MediaKindImage {
				t.Fatalf("server projected non-image media kind %q", r.MediaKind)
			}
		}

		// ComfyUI v2 (/api/v2/assets) accepts image + video + audio and projects all 4 roles accurately.
		valV2, err := ValidateComfyWorkflowTemplateForAdapter(AdapterComfyAPIV2, aicapabilities.VideoGenerate, []string{aicapabilities.FeatureInputImage}, videoTpl)
		if err != nil {
			t.Fatalf("ValidateComfyWorkflowTemplateForAdapter(v2): %v", err)
		}
		v2Roles, err := DeriveComfyMediaRoleCapabilities(AdapterComfyAPIV2, valV2.Template.InputBindings)
		if err != nil {
			t.Fatalf("DeriveComfyMediaRoleCapabilities(v2): %v", err)
		}
		if len(v2Roles) != 4 {
			t.Fatalf("v2 must project all 4 roles (reference/video, reference/audio, first_frame/image, last_frame/image), got %+v", v2Roles)
		}
	})

	t.Run("rejects alias conflicts, ordinal gaps, non-canonical names, and type mismatches", func(t *testing.T) {
		badCases := []struct {
			name     string
			features []string
			bindings []ComfyInputBinding
		}{
			{
				name: "duplicate alias conflict: reference.image and reference.image.0",
				bindings: []ComfyInputBinding{
					{LogicalField: "reference.image", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
					{LogicalField: "reference.image.0", NodeID: "11", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "retired legacy reference_image alias rejected",
				bindings: []ComfyInputBinding{
					{LogicalField: "reference_image", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "duplicate singleton alias conflict: mask.image and mask.image.0",
				bindings: []ComfyInputBinding{
					{LogicalField: "mask.image", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
					{LogicalField: "mask.image.0", NodeID: "12", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "ordinal gap missing slot 0",
				bindings: []ComfyInputBinding{
					{LogicalField: "reference.image.1", NodeID: "11", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "ordinal gap missing slot 1 between 0 and 2",
				bindings: []ComfyInputBinding{
					{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
					{LogicalField: "reference.image.2", NodeID: "11", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "singleton mask.image.1 rejected",
				bindings: []ComfyInputBinding{
					{LogicalField: "mask.image.1", NodeID: "12", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "leading zero ordinal reference.image.01 rejected",
				bindings: []ComfyInputBinding{
					{LogicalField: "reference.image.01", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "free-text custom media slot rejected",
				bindings: []ComfyInputBinding{
					{LogicalField: "portrait_slot", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "value_type image_ref paired with reference.video.0 rejected",
				bindings: []ComfyInputBinding{
					{LogicalField: "reference.video.0", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
			{
				name: "canonical media slot with scalar string value_type rejected",
				bindings: []ComfyInputBinding{
					{LogicalField: "mask.image", NodeID: "12", InputKey: "image", ValueType: ComfyValueString},
				},
			},
			{
				name:     "input.mask declared without mask.image binding rejected",
				features: []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask},
				bindings: []ComfyInputBinding{
					{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef},
				},
			},
		}

		for _, tc := range badCases {
			t.Run(tc.name, func(t *testing.T) {
				tpl := ComfyWorkflowTemplate{
					APIPromptJSON:  multiSlotGraph,
					InputBindings:  tc.bindings,
					OutputBindings: validOutput,
				}
				if _, err := ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, tc.features, tpl); err == nil {
					t.Fatalf("expected validation error for %s", tc.name)
				}
			})
		}
	})
}

func TestDeriveOllamaAndComfyVideoCapabilityProfiles(t *testing.T) {
	ctxLen := uint64(32768)
	embLen := uint32(768)

	textProfile, textVerify, err := DeriveOllamaCapabilityProfile(aicapabilities.TextGenerate, &OllamaTargetMetadata{
		ModelName:            "qwen3-vl:8b",
		Digest:               "sha256:abc",
		DeclaredCapabilities: []string{"completion", "tools", "thinking", "vision"},
		ContextLength:        &ctxLen,
	})
	if err != nil {
		t.Fatalf("DeriveOllamaCapabilityProfile(text): %v", err)
	}
	if textVerify != capabilitydriver.VerificationStateUnverified || textProfile.WireDialect != OllamaChatWireDialect {
		t.Fatalf("unexpected text profile header: verify=%q profile=%+v", textVerify, textProfile)
	}
	if textProfile.ContextWindowTokens == nil || *textProfile.ContextWindowTokens != 32768 {
		t.Fatalf("ContextWindowTokens = %v, want 32768", textProfile.ContextWindowTokens)
	}
	if textProfile.Text == nil || textProfile.Text.ToolUse == nil || textProfile.Text.Reasoning == nil || textProfile.Text.StructuredOutput == nil || len(textProfile.InputRoles) != 1 {
		t.Fatalf("unexpected Ollama text profile detail: %+v", textProfile)
	}

	embedProfile, embedVerify, err := DeriveOllamaCapabilityProfileFromSnapshot(aicapabilities.TextEmbed, &OllamaModelSnapshot{
		SchemaVersion:   OllamaModelSnapshotVersion,
		ExecutorID:      "exec-1",
		ModelName:       "nomic-embed-text:latest",
		Digest:          "sha256:emb",
		EmbeddingLength: embLen,
	})
	if err != nil {
		t.Fatalf("DeriveOllamaCapabilityProfileFromSnapshot(embed): %v", err)
	}
	if embedVerify != capabilitydriver.VerificationStateUnverified || embedProfile.WireDialect != OllamaEmbedWireDialect {
		t.Fatalf("unexpected embed profile header: verify=%q profile=%+v", embedVerify, embedProfile)
	}
	if embedProfile.ContextWindowTokens != nil {
		t.Fatalf("unknown context window must remain nil, got %d", *embedProfile.ContextWindowTokens)
	}
	if embedProfile.Embed == nil || embedProfile.Embed.OutputDimension == nil || *embedProfile.Embed.OutputDimension != embLen || !embedProfile.Embed.SupportsCustomDimensions {
		t.Fatalf("unexpected embed detail: %+v", embedProfile.Embed)
	}

	// Video ComfyUI profile derives modes and ignores non-canonical output MIME text.
	vidProfile, vidVerify, err := DeriveComfyCapabilityProfile(
		AdapterComfyAPIV2,
		aicapabilities.VideoGenerate,
		[]ComfyInputBinding{
			{LogicalField: "first_frame.image", NodeID: "node-secret-1", InputKey: "image", ValueType: ComfyValueImageRef},
			{LogicalField: "last_frame.image", NodeID: "node-secret-2", InputKey: "image", ValueType: ComfyValueImageRef},
			{LogicalField: "reference.video.0", NodeID: "node-secret-3", InputKey: "video", ValueType: ComfyValueVideoRef},
			{LogicalField: "seed", NodeID: "node-secret-4", InputKey: "seed", ValueType: ComfyValueInt64},
		},
		[]ComfyOutputBinding{
			{OutputSlot: "result_video", NodeID: "node-secret-9", OutputKey: "videos", ExpectedMimeType: "video/mp4", Required: true},
		},
		[]string{aicapabilities.FeatureInputImage},
	)
	if err != nil {
		t.Fatalf("DeriveComfyCapabilityProfile(video): %v", err)
	}
	if vidVerify != capabilitydriver.VerificationStateUnverified || vidProfile.Video == nil || !vidProfile.Video.SupportsSeed {
		t.Fatalf("unexpected comfy video profile: verify=%q profile=%+v", vidVerify, vidProfile)
	}
	wantModes := []string{"t2v", "i2v", "flf2v", "v2v"}
	if !slices.Equal(vidProfile.Video.SupportedModes, wantModes) {
		t.Fatalf("SupportedModes = %v, want %v", vidProfile.Video.SupportedModes, wantModes)
	}
	rawJSON, _ := json.Marshal(vidProfile)
	if strings.Contains(string(rawJSON), "node-secret") {
		t.Fatalf("video profile leaked internal node IDs: %s", string(rawJSON))
	}
}

func TestComfyServerDerivedSupportedFeaturesAndProtoValueTypes(t *testing.T) {
	graph := `{"6":{"class_type":"CLIPTextEncode","inputs":{"text":""}},"10":{"class_type":"LoadImage","inputs":{"image":"a.png"}},"12":{"class_type":"LoadImageMask","inputs":{"image":"m.png"}},"9":{"class_type":"SaveImage","inputs":{"images":["6",0]}}}`
	tpl := ComfyWorkflowTemplate{
		APIPromptJSON: graph,
		InputBindings: []ComfyInputBinding{
			{LogicalField: "prompt", NodeID: "6", InputKey: "text", ValueType: ComfyValueString, Required: true},
			{LogicalField: "reference.image.0", NodeID: "10", InputKey: "image", ValueType: ComfyValueImageRef, Required: true},
			{LogicalField: "mask.image", NodeID: "12", InputKey: "image", ValueType: ComfyValueImageRef, Required: false},
		},
		OutputBindings: []ComfyOutputBinding{
			{OutputSlot: "result_image", NodeID: "9", OutputKey: "images", ExpectedMimeType: "image/png", Required: true},
		},
	}

	// Omitting supported_features on a workflow with required reference.image.0 + mask.image
	// derives ["input.image", "input.mask"] on the server (eliminating required-slot deadlock).
	validated, err := ValidateComfyWorkflowTemplate(aicapabilities.ImageGenerate, nil, tpl)
	if err != nil {
		t.Fatalf("ValidateComfyWorkflowTemplate(nil features): %v", err)
	}
	wantFeatures := []string{aicapabilities.FeatureInputImage, aicapabilities.FeatureInputMask}
	if !slices.Equal(validated.SupportedFeatures, wantFeatures) {
		t.Fatalf("server-derived SupportedFeatures = %v, want %v", validated.SupportedFeatures, wantFeatures)
	}

	// Proto round-trip of VIDEO_REF and AUDIO_REF uses typed enum directly without logical_field sniffing.
	for _, tc := range []struct {
		vt   ComfyValueType
		want runtimev1.ExternalComfyValueType
	}{
		{ComfyValueImageRef, runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF},
		{ComfyValueVideoRef, runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_VIDEO_REF},
		{ComfyValueAudioRef, runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_AUDIO_REF},
	} {
		pb := (ComfyInputBinding{LogicalField: "opaque_field", NodeID: "1", InputKey: "k", ValueType: tc.vt}).ToProto()
		if pb.GetValueType() != tc.want {
			t.Fatalf("%s.Proto() = %v, want %v", tc.vt, pb.GetValueType(), tc.want)
		}
		back := ComfyInputBindingFromProto(pb)
		if back.ValueType != tc.vt {
			t.Fatalf("ComfyInputBindingFromProto(%v) = %q, want %q", tc.want, back.ValueType, tc.vt)
		}
	}
	// Passing IMAGE_REF with logical_field="reference.video.0" must NOT silently rewrite to VIDEO_REF.
	mismatched := ComfyInputBindingFromProto(&runtimev1.ExternalComfyInputBinding{
		LogicalField: "reference.video.0",
		NodeId:       "1",
		InputKey:     "video",
		ValueType:    runtimev1.ExternalComfyValueType_EXTERNAL_COMFY_VALUE_TYPE_IMAGE_REF,
	})
	if mismatched.ValueType != ComfyValueImageRef {
		t.Fatalf("ComfyInputBindingFromProto sniffed logical_field into %q, want %q", mismatched.ValueType, ComfyValueImageRef)
	}
}

func TestCanonicalOllamaModelNamePreservesHostPortAndDigest(t *testing.T) {
	cases := map[string]string{
		"llama3":                              "llama3:latest",
		"llama3:8b":                           "llama3:8b",
		"registry.local:5000/llama3":          "registry.local:5000/llama3:latest",
		"registry.local:5000/org/llama3":      "registry.local:5000/org/llama3:latest",
		"registry.local:5000/org/llama3:q4_k": "registry.local:5000/org/llama3:q4_k",
		"llama3@sha256:abcdef":                "llama3@sha256:abcdef",
	}
	for in, want := range cases {
		if got := CanonicalOllamaModelName(in); got != want {
			t.Fatalf("CanonicalOllamaModelName(%q) = %q, want %q", in, got, want)
		}
	}
}
