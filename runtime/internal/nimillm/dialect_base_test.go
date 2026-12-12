package nimillm

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

func TestValidateDialectID(t *testing.T) {
	validCases := []struct {
		id       string
		protocol string
		surface  string
	}{
		{"openai.chat_completions", "openai", "chat_completions"},
		{"openai.responses", "openai", "responses"},
		{"anthropic.messages", "anthropic", "messages"},
		{"gemini.generate_content", "gemini", "generate_content"},
		{"gemini.interactions", "gemini", "interactions"},
		{"bedrock.converse", "bedrock", "converse"},
		{"typesafe.systemone", "typesafe", "systemone"},
		{"cohere.embed_v2", "cohere", "embed_v2"},
		{"qianfan.embed_v2", "qianfan", "embed_v2"},
		{"volcengine.multimodal_embed", "volcengine", "multimodal_embed"},
		{"flux.async", "flux", "async"},
		{"luma.agents", "luma", "agents"},
		{"kling.async", "kling", "async"},
		{"gemini.omni_video", "gemini", "omni_video"},
		{"elevenlabs.sound_effects", "elevenlabs", "sound_effects"},
		{"openai.realtime_ws", "openai", "realtime_ws"},
		{"gemini.bidi_ws", "gemini", "bidi_ws"},
		{"a.b", "a", "b"},
	}

	for _, tc := range validCases {
		if err := ValidateDialectID(tc.id); err != nil {
			t.Fatalf("ValidateDialectID(%q) unexpected error: %v", tc.id, err)
		}
		proto, surface, err := ParseDialectID(tc.id)
		if err != nil {
			t.Fatalf("ParseDialectID(%q) unexpected error: %v", tc.id, err)
		}
		if proto != tc.protocol || surface != tc.surface {
			t.Fatalf("ParseDialectID(%q) = (%q, %q), want (%q, %q)", tc.id, proto, surface, tc.protocol, tc.surface)
		}
	}

	invalidCases := []string{
		"",
		" ",
		"openai",
		"openai.",
		".responses",
		"openai..responses",
		"openai.chat.completions",
		"OpenAI.responses",
		"openai.Responses",
		"openai/responses",
		"openai.responses/v1",
		"openai.chat-completions",
		" openai.responses",
		"openai.responses ",
		"openai.res ponses",
		"openai.\tresponses",
		"openai.\nresponses",
		"2openai.responses",
		"openai.2responses",
		"_openai.responses",
		"openai._responses",
		"openai.响应",
		"openai." + strings.Repeat("a", 130),
	}

	for _, bad := range invalidCases {
		err := ValidateDialectID(bad)
		if err == nil {
			t.Fatalf("ValidateDialectID(%q) = nil, want error", bad)
		}
		if !errors.Is(err, ErrInvalidDialectID) {
			t.Fatalf("ValidateDialectID(%q) error = %v, want ErrInvalidDialectID", bad, err)
		}
	}
}

func TestWireSurfaceAndAllowRemoteHTTPSParity(t *testing.T) {
	surface := WireSurface{
		SupportedInputRoles: map[mediacustody.Role]MediaRoleSurface{
			mediacustody.RoleReference: {
				Role:             mediacustody.RoleReference,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         14,
				MaxBytes:         20 << 20,
				AcceptedMIMEs:    []string{"image/png", "image/jpeg", "image/webp"},
				AllowRemoteHTTPS: true,
			},
			mediacustody.RoleMask: {
				Role:             mediacustody.RoleMask,
				MediaKinds:       []mediacustody.MediaKind{mediacustody.MediaKindImage},
				MaxItems:         1,
				AcceptedMIMEs:    []string{"image/png"},
				AllowRemoteHTTPS: false,
			},
		},
		SupportedFields: map[string]bool{
			"size":            true,
			"aspect_ratio":    true,
			"output_format":   true,
			"negative_prompt": false,
		},
		SupportsStreaming:        true,
		SupportsTools:            true,
		SupportsStructuredOutput: true,
		Reasoning:                openAIReasoningControls(),
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		},
	}

	if !surface.SupportsRole(mediacustody.RoleReference) {
		t.Fatal("expected RoleReference to be supported")
	}
	if surface.SupportsRole(mediacustody.RoleFirstFrame) {
		t.Fatal("expected RoleFirstFrame to be unsupported")
	}
	if !surface.SupportsField("size") || surface.SupportsField("negative_prompt") || surface.SupportsField("unknown") {
		t.Fatal("unexpected SupportsField behavior")
	}
	if !surface.AllowsRemoteHTTPS(mediacustody.RoleReference) || surface.AllowsRemoteHTTPS(mediacustody.RoleMask) {
		t.Fatal("unexpected AllowsRemoteHTTPS behavior")
	}

	matchingBudget := mediacustody.CustodyBudget{
		MaxItemsPerRole: map[mediacustody.Role]int{
			mediacustody.RoleReference: 14,
			mediacustody.RoleMask:      1,
		},
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: true,
		},
	}
	if err := surface.ValidateAllowRemoteHTTPSParity(matchingBudget); err != nil {
		t.Fatalf("ValidateAllowRemoteHTTPSParity unexpected error: %v", err)
	}

	mismatchedBudget := mediacustody.CustodyBudget{
		AllowRemoteHTTPS: map[mediacustody.Role]bool{
			mediacustody.RoleReference: false,
		},
	}
	if err := surface.ValidateAllowRemoteHTTPSParity(mismatchedBudget); err == nil {
		t.Fatal("expected ValidateAllowRemoteHTTPSParity mismatch error")
	}

	cloned := surface.Clone()
	cloned.SupportedFields["size"] = false
	if !surface.SupportsField("size") {
		t.Fatal("Clone aliased SupportedFields")
	}
}

func TestDialectTargetValidateAcceptsUnlistedDay0Models(t *testing.T) {
	target := DialectTarget{
		Provider: "openai_compatible",
		ModelID:  "unlisted-2027/model-x-ultra:latest",
		Endpoint: "https://api.example.com/v1",
		AuthKind: AuthKindBearer,
	}
	if err := target.Validate(); err != nil {
		t.Fatalf("Validate() unexpected error for Day-0 model: %v", err)
	}

	invalidTargets := []DialectTarget{
		{Endpoint: "", ModelID: "m1"},
		{Endpoint: "https://api.example.com", ModelID: ""},
		{Endpoint: "https://api.example.com", ModelID: " m1"},
		{Endpoint: "https://api.example.com", ModelID: "m1\n"},
		{Endpoint: "https://api.example.com", ModelID: "m1", AuthKind: AuthKind("magic")},
	}
	for i, bad := range invalidTargets {
		if err := bad.Validate(); !errors.Is(err, ErrInvalidDialectTarget) {
			t.Fatalf("case %d: Validate() = %v, want ErrInvalidDialectTarget", i, err)
		}
	}
}

// ---------------------------------------------------------------------------
// Concrete stub implementations for all 15 typed Go family interfaces (D-15)
// ---------------------------------------------------------------------------

type stubBaseDialect struct {
	id         string
	capability string
	surface    WireSurface
	budget     mediacustody.CustodyBudget
}

func (s stubBaseDialect) ID() string         { return s.id }
func (s stubBaseDialect) Capability() string { return s.capability }
func (s stubBaseDialect) Surface(*DialectQuirks) WireSurface {
	return s.surface
}
func (s stubBaseDialect) CustodyBudget(*DialectQuirks) mediacustody.CustodyBudget {
	return s.budget
}
func (s stubBaseDialect) NormalizeError(status int, body []byte, hdr http.Header) *aidiagnostic.Error {
	return NormalizeDialectHTTPError(s.id, status, body, hdr)
}

type stubAsyncBase struct {
	stubBaseDialect
	validateFn func(DialectTarget, *AsyncTaskReceipt) error
	observeFn  func(context.Context, DialectTarget, *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error)
	openFn     func(context.Context, DialectTarget, *AsyncTaskReceipt, *AsyncTaskObservation) (map[string]*MediaArtifactBody, error)
}

func (s stubAsyncBase) ValidateReceipt(target DialectTarget, receipt *AsyncTaskReceipt) error {
	if s.validateFn != nil {
		return s.validateFn(target, receipt)
	}
	return nil
}

func (s stubAsyncBase) ObserveTask(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt) (AsyncTaskState, *AsyncTaskObservation, error) {
	if s.observeFn != nil {
		return s.observeFn(ctx, target, receipt)
	}
	return AsyncTaskStateSucceeded, &AsyncTaskObservation{State: AsyncTaskStateSucceeded}, nil
}

func (s stubAsyncBase) OpenArtifacts(ctx context.Context, target DialectTarget, receipt *AsyncTaskReceipt, obs *AsyncTaskObservation) (map[string]*MediaArtifactBody, error) {
	if s.openFn != nil {
		return s.openFn(ctx, target, receipt, obs)
	}
	return map[string]*MediaArtifactBody{"art-1": {Bytes: []byte("ok")}}, nil
}

type stubTextDialect struct{ stubBaseDialect }

func (stubTextDialect) GenerateSync(_ context.Context, target DialectTarget, req *TextRequest, _ mediacustody.ResolvedMedia) (*TextResponse, error) {
	return &TextResponse{Text: target.ModelID + ":" + req.SystemPrompt, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}, nil
}
func (stubTextDialect) GenerateStream(_ context.Context, target DialectTarget, _ *TextRequest, _ mediacustody.ResolvedMedia, emit TextStreamEmitter) error {
	return emit.Emit(TextStreamDelta{TextDelta: target.ModelID, FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP})
}

type stubDecideDialect struct{ stubBaseDialect }

func (stubDecideDialect) ValidateSpec(*runtimev1.TextDecideScenarioSpec) error { return nil }

func (stubDecideDialect) Decide(_ context.Context, _ DialectTarget, req *DecideRequest) (*DecideResponse, error) {
	return &DecideResponse{RawBody: []byte(req.Spec.GetState().GetText()), MIMEType: "application/json"}, nil
}

type stubEmbedDialect struct{ stubBaseDialect }

func (stubEmbedDialect) Embed(_ context.Context, _ DialectTarget, req *EmbedRequest, _ mediacustody.ResolvedMedia) (*EmbedResponse, error) {
	vecs := make([][]float64, len(req.Texts))
	for i := range req.Texts {
		vecs[i] = []float64{0.1, 0.2, 0.3}
	}
	return &EmbedResponse{Vectors: vecs, Dimension: 3}, nil
}

type stubRerankDialect struct{ stubBaseDialect }

func (stubRerankDialect) Rerank(_ context.Context, _ DialectTarget, req *RerankRequest, _ mediacustody.ResolvedMedia) (*RerankResponse, error) {
	items := make([]RerankItem, len(req.Documents))
	for i, doc := range req.Documents {
		items[i] = RerankItem{Index: i, Score: 1.0, DocumentID: doc.ID}
	}
	return &RerankResponse{Results: items}, nil
}

type stubImageDialect struct{ stubBaseDialect }

func (stubImageDialect) GenerateImage(_ context.Context, target DialectTarget, _ *ImageRequest, _ mediacustody.ResolvedMedia) (*MediaResult, error) {
	return &MediaResult{ProviderJobID: "img-" + target.ModelID}, nil
}

type stubAsyncImageDialect struct{ stubAsyncBase }

func (s stubAsyncImageDialect) SubmitImage(_ context.Context, target DialectTarget, _ *ImageRequest, _ mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	return &AsyncTaskReceipt{Version: AsyncTaskReceiptVersion, DialectID: s.id, Capability: s.capability, TaskID: "img-task-1", QueryPathTemplate: "/v1/tasks/{task_id}", EndpointOrigin: target.Endpoint, BindingOwner: "owner-1"}, nil
}

type stubSpeechDialect struct {
	stubBaseDialect
	nativeStream bool
}

func (s stubSpeechDialect) Synthesize(_ context.Context, _ DialectTarget, _ *SpeechRequest, _ mediacustody.ResolvedMedia) (*SpeechArtifact, error) {
	return &SpeechArtifact{Body: io.NopCloser(bytes.NewReader([]byte("RIFF"))), MIMEType: "audio/wav", SizeBytes: 4}, nil
}
func (s stubSpeechDialect) SynthesizeStream(_ context.Context, _ DialectTarget, _ *SpeechRequest, _ mediacustody.ResolvedMedia, emit AudioChunkEmitter) error {
	return emit.Emit(SpeechStreamChunk{Sequence: 1, MIMEType: "audio/pcm", Bytes: []byte{1, 2}, Finish: true})
}
func (s stubSpeechDialect) SupportsNativeStream() bool { return s.nativeStream }

type stubTranscribeDialect struct{ stubBaseDialect }

func (stubTranscribeDialect) Transcribe(_ context.Context, _ DialectTarget, _ *TranscribeRequest, _ mediacustody.ResolvedMedia) (*TranscribeResponse, error) {
	return &TranscribeResponse{Text: "hello world"}, nil
}

type stubVoiceDialect struct{ stubBaseDialect }

func (stubVoiceDialect) HandlePolicy() VoiceHandlePolicy {
	return VoiceHandlePolicy{Lifetime: VoiceHandleLifetimePersistent, SupportsInspect: true, SupportsDelete: true, DeleteIdempotentNotFound: true, SupportsReferenceAudio: true}
}
func (stubVoiceDialect) CreateVoice(_ context.Context, _ DialectTarget, _ *VoiceCreateRequest, _ mediacustody.ResolvedMedia) (*VoiceCreateResult, error) {
	return &VoiceCreateResult{ProviderVoiceRef: "voice-123"}, nil
}
func (stubVoiceDialect) InspectVoice(_ context.Context, _ DialectTarget, ref string) (*VoiceInspectResult, error) {
	return &VoiceInspectResult{ProviderVoiceRef: ref, State: "ready"}, nil
}
func (stubVoiceDialect) DeleteVoice(_ context.Context, _ DialectTarget, _ string) error {
	return nil
}

type stubMusicDialect struct{ stubBaseDialect }

func (stubMusicDialect) GenerateMusic(_ context.Context, _ DialectTarget, _ *MusicRequest, _ mediacustody.ResolvedMedia) (*MediaResult, error) {
	return &MediaResult{ProviderJobID: "music-sync-1"}, nil
}

type stubAsyncMusicDialect struct{ stubAsyncBase }

func (s stubAsyncMusicDialect) SubmitMusic(_ context.Context, target DialectTarget, _ *MusicRequest, _ mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	return &AsyncTaskReceipt{Version: AsyncTaskReceiptVersion, DialectID: s.id, Capability: s.capability, TaskID: "music-task-1", QueryPathTemplate: "/v1/music/{task_id}", EndpointOrigin: target.Endpoint, BindingOwner: "owner-1"}, nil
}

type stubSoundEffectDialect struct{ stubBaseDialect }

func (stubSoundEffectDialect) GenerateSoundEffect(_ context.Context, _ DialectTarget, _ *SoundEffectRequest) (*MediaResult, error) {
	return &MediaResult{ProviderJobID: "sfx-1"}, nil
}

type stubVideoDialect struct{ stubAsyncBase }

func (s stubVideoDialect) SubmitVideo(_ context.Context, target DialectTarget, _ *VideoRequest, _ mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	return &AsyncTaskReceipt{Version: AsyncTaskReceiptVersion, DialectID: s.id, Capability: s.capability, TaskID: "vid-task-1", QueryPathTemplate: "/v1/videos/{task_id}", EndpointOrigin: target.Endpoint, BindingOwner: "owner-1"}, nil
}

type stubWorldDialect struct{ stubAsyncBase }

func (s stubWorldDialect) SubmitWorld(_ context.Context, target DialectTarget, _ *WorldRequest, _ mediacustody.ResolvedMedia) (*AsyncTaskReceipt, error) {
	return &AsyncTaskReceipt{Version: AsyncTaskReceiptVersion, DialectID: s.id, Capability: s.capability, TaskID: "world-task-1", QueryPathTemplate: "/v1/worlds/{task_id}", EndpointOrigin: target.Endpoint, BindingOwner: "owner-1"}, nil
}

type stubRealtimeCodec struct{}

func (stubRealtimeCodec) OpenFrames(string) ([][]byte, error) {
	return [][]byte{[]byte(`{"type":"open"}`)}, nil
}
func (stubRealtimeCodec) EncodeTextInput(string, string) (RealtimeCodecEffect, error) {
	return RealtimeCodecEffect{}, nil
}
func (stubRealtimeCodec) EncodeAudioInput(string, []byte, bool) (RealtimeCodecEffect, error) {
	return RealtimeCodecEffect{}, nil
}
func (stubRealtimeCodec) EncodeInterrupt(string, string) (RealtimeCodecEffect, error) {
	return RealtimeCodecEffect{}, nil
}
func (stubRealtimeCodec) DecodeFrame([]byte) ([]RealtimeCodecEvent, error) { return nil, nil }
func (stubRealtimeCodec) CloseFrame(string) ([]byte, bool, error)          { return nil, false, nil }
func (stubRealtimeCodec) Close()                                           {}

type stubRealtimeDialect struct{ stubBaseDialect }

func (stubRealtimeDialect) BuildConnectPlan(_ context.Context, target DialectTarget, _ *RealtimeSessionRequest) (*WSConnectPlan, error) {
	return &WSConnectPlan{EndpointURL: target.Endpoint, Path: "/v1/realtime", ModelQuery: true}, nil
}
func (stubRealtimeDialect) NewSessionCodec(_ DialectTarget, _ *RealtimeSessionRequest) (RealtimeCodec, error) {
	return stubRealtimeCodec{}, nil
}

func TestDialectRegistryRegisterResolveDuplicateAndList(t *testing.T) {
	reg := NewDialectRegistry()

	// Nil dialect rejection.
	if err := reg.Register(nil); !errors.Is(err, ErrNilDialect) {
		t.Fatalf("Register(nil) = %v, want ErrNilDialect", err)
	}
	var nilReg *DialectRegistry
	if err := nilReg.Register(stubBaseDialect{id: "openai.responses", capability: aicapabilities.TextGenerate}); !errors.Is(err, ErrNilDialectRegistry) {
		t.Fatalf("nilReg.Register() = %v, want ErrNilDialectRegistry", err)
	}

	// Invalid D-02 dialect ID rejected.
	if err := reg.Register(stubBaseDialect{id: "OpenAI/Responses", capability: aicapabilities.TextGenerate}); !errors.Is(err, ErrInvalidDialectID) {
		t.Fatalf("Register(invalid id) = %v, want ErrInvalidDialectID", err)
	}

	// Invalid / non-canonical capability rejected.
	for _, badCap := range []string{"", "TEXT.GENERATE", " text.generate", "unknown.capability"} {
		err := reg.Register(stubBaseDialect{id: "openai.responses", capability: badCap})
		if !errors.Is(err, ErrInvalidDialectCapability) {
			t.Fatalf("Register(cap=%q) = %v, want ErrInvalidDialectCapability", badCap, err)
		}
	}

	// Valid registrations.
	if err := reg.Register(stubTextDialect{stubBaseDialect{id: "openai.responses", capability: aicapabilities.TextGenerate}}); err != nil {
		t.Fatalf("Register(openai.responses) unexpected error: %v", err)
	}
	if err := reg.Register(stubTextDialect{stubBaseDialect{id: "anthropic.messages", capability: aicapabilities.TextGenerate}}); err != nil {
		t.Fatalf("Register(anthropic.messages) unexpected error: %v", err)
	}

	// Duplicate (id, capability) rejected.
	if err := reg.Register(stubTextDialect{stubBaseDialect{id: "openai.responses", capability: aicapabilities.TextGenerate}}); !errors.Is(err, ErrDuplicateDialect) {
		t.Fatalf("duplicate Register() = %v, want ErrDuplicateDialect", err)
	}

	// Shared dialect ID across distinct capabilities allowed (e.g. flux.async for image + video).
	if err := reg.Register(stubAsyncImageDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "flux.async", capability: aicapabilities.ImageGenerate}}}); err != nil {
		t.Fatalf("Register(flux.async image) unexpected error: %v", err)
	}
	if err := reg.Register(stubVideoDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "flux.async", capability: aicapabilities.VideoGenerate}}}); err != nil {
		t.Fatalf("Register(flux.async video) unexpected error: %v", err)
	}
	if err := reg.Register(stubVideoDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "flux.async", capability: aicapabilities.VideoGenerate}}}); !errors.Is(err, ErrDuplicateDialect) {
		t.Fatalf("duplicate Register(flux.async video) = %v, want ErrDuplicateDialect", err)
	}

	// Deterministic ListByCapability ordering.
	gotIDs := reg.ListIDsByCapability(aicapabilities.TextGenerate)
	wantIDs := []string{"anthropic.messages", "openai.responses"}
	if strings.Join(gotIDs, ",") != strings.Join(wantIDs, ",") {
		t.Fatalf("ListIDsByCapability(text.generate) = %v, want %v", gotIDs, wantIDs)
	}
	if !reg.Has("flux.async", aicapabilities.ImageGenerate) || !reg.Has("flux.async", aicapabilities.VideoGenerate) || !reg.HasDialectID("flux.async") {
		t.Fatal("expected Has/HasDialectID true for registered flux.async")
	}
	if reg.Has("flux.async", aicapabilities.TextGenerate) || reg.HasDialectID("missing.dialect") {
		t.Fatal("expected Has/HasDialectID false for unregistered entries")
	}

	// Unknown dialect lookup returns structured ConfigOrRouting error wrapping ErrDialectNotFound.
	_, err := reg.Resolve("gemini.generate_content", aicapabilities.TextGenerate)
	if !errors.Is(err, ErrDialectNotFound) {
		t.Fatalf("Resolve(missing) = %v, want ErrDialectNotFound", err)
	}
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok {
		t.Fatalf("expected *aidiagnostic.Error, got %T", err)
	}
	if diagErr.Diagnostic.Layer != aidiagnostic.ConfigOrRouting || diagErr.ReasonCode != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED || diagErr.Diagnostic.Retryable {
		t.Fatalf("unexpected diagnostic error: %+v", diagErr)
	}
}

func TestDialectRegistryTypedFamilyDispatch(t *testing.T) {
	reg := NewDialectRegistry()
	ctx := context.Background()
	target := DialectTarget{
		Provider: "custom_day0",
		ModelID:  "unlisted-day0-model-2027",
		Endpoint: "https://api.example.com",
		AuthKind: AuthKindBearer,
	}

	allDialects := []BaseDialect{
		stubTextDialect{stubBaseDialect{id: "openai.responses", capability: aicapabilities.TextGenerate}},
		stubDecideDialect{stubBaseDialect{id: DialectTypeSafeSystemOne, capability: aicapabilities.TextDecide}},
		stubEmbedDialect{stubBaseDialect{id: "cohere.embed_v2", capability: aicapabilities.TextEmbed}},
		stubRerankDialect{stubBaseDialect{id: "cohere.rerank", capability: aicapabilities.TextRerank}},
		stubImageDialect{stubBaseDialect{id: "openai.images", capability: aicapabilities.ImageGenerate}},
		stubAsyncImageDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "flux.async", capability: aicapabilities.ImageGenerate}}},
		stubSpeechDialect{stubBaseDialect: stubBaseDialect{id: "elevenlabs.tts", capability: aicapabilities.AudioSynthesize}, nativeStream: true},
		stubTranscribeDialect{stubBaseDialect{id: "openai.audio_transcriptions", capability: aicapabilities.AudioTranscribe}},
		stubVoiceDialect{stubBaseDialect{id: "elevenlabs.voice", capability: aicapabilities.VoiceCreate}},
		stubMusicDialect{stubBaseDialect{id: "gemini.lyria", capability: aicapabilities.MusicGenerate}},
		stubAsyncMusicDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "stability.audio", capability: aicapabilities.MusicGenerate}}},
		stubSoundEffectDialect{stubBaseDialect{id: "elevenlabs.sound_effects", capability: aicapabilities.SoundEffectGenerate}},
		stubVideoDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "gemini.omni_video", capability: aicapabilities.VideoGenerate}}},
		stubWorldDialect{stubAsyncBase{stubBaseDialect: stubBaseDialect{id: "worldlabs.worlds", capability: aicapabilities.WorldGenerate}}},
		stubRealtimeDialect{stubBaseDialect{id: "openai.realtime_ws", capability: aicapabilities.RealtimeInteract}},
	}
	for _, d := range allDialects {
		if err := reg.Register(d); err != nil {
			t.Fatalf("Register(%s, %s) failed: %v", d.ID(), d.Capability(), err)
		}
	}

	// Text
	textD, err := reg.ResolveText("openai.responses")
	if err != nil {
		t.Fatalf("ResolveText: %v", err)
	}
	textResp, err := textD.GenerateSync(ctx, target, &TextRequest{SystemPrompt: "hi"}, nil)
	if err != nil || textResp.Text != "unlisted-day0-model-2027:hi" {
		t.Fatalf("GenerateSync = (%+v, %v)", textResp, err)
	}
	var streamed string
	if err := textD.GenerateStream(ctx, target, &TextRequest{}, nil, TextStreamEmitterFunc(func(d TextStreamDelta) error {
		streamed += d.TextDelta
		return nil
	})); err != nil || streamed != target.ModelID {
		t.Fatalf("GenerateStream = (%q, %v)", streamed, err)
	}

	// Decide
	decideD, err := reg.ResolveDecide(DialectTypeSafeSystemOne)
	if err != nil {
		t.Fatalf("ResolveDecide: %v", err)
	}
	if resp, err := decideD.Decide(ctx, target, &DecideRequest{Spec: &runtimev1.TextDecideScenarioSpec{State: &runtimev1.TextDecisionContent{Value: &runtimev1.TextDecisionContent_Text{Text: `{"ok":true}`}}}}); err != nil || string(resp.RawBody) != `{"ok":true}` {
		t.Fatalf("Decide = (%+v, %v)", resp, err)
	}

	// Embed & Rerank
	embedD, err := reg.ResolveEmbed("cohere.embed_v2")
	if err != nil {
		t.Fatalf("ResolveEmbed: %v", err)
	}
	if resp, err := embedD.Embed(ctx, target, &EmbedRequest{Texts: []string{"a"}}, nil); err != nil || resp.Dimension != 3 {
		t.Fatalf("Embed = (%+v, %v)", resp, err)
	}
	rerankD, err := reg.ResolveRerank("cohere.rerank")
	if err != nil {
		t.Fatalf("ResolveRerank: %v", err)
	}
	if resp, err := rerankD.Rerank(ctx, target, &RerankRequest{Query: "q", Documents: []RerankDocument{{ID: "d1", Text: "x"}}}, nil); err != nil || len(resp.Results) != 1 {
		t.Fatalf("Rerank = (%+v, %v)", resp, err)
	}

	// Image sync vs async + mismatch check
	imgD, err := reg.ResolveImage("openai.images")
	if err != nil {
		t.Fatalf("ResolveImage: %v", err)
	}
	if res, err := imgD.GenerateImage(ctx, target, &ImageRequest{Prompt: "cat"}, nil); err != nil || res.ProviderJobID != "img-"+target.ModelID {
		t.Fatalf("GenerateImage = (%+v, %v)", res, err)
	}
	asyncImgD, err := reg.ResolveAsyncImage("flux.async")
	if err != nil {
		t.Fatalf("ResolveAsyncImage: %v", err)
	}
	if rec, err := asyncImgD.SubmitImage(ctx, target, &ImageRequest{Prompt: "cat"}, nil); err != nil || rec.TaskID != "img-task-1" {
		t.Fatalf("SubmitImage = (%+v, %v)", rec, err)
	}
	if _, err := reg.ResolveImage("flux.async"); !errors.Is(err, ErrDialectFamilyMismatch) {
		t.Fatalf("ResolveImage(flux.async) = %v, want ErrDialectFamilyMismatch", err)
	}
	if _, err := reg.ResolveAsyncImage("openai.images"); !errors.Is(err, ErrDialectFamilyMismatch) {
		t.Fatalf("ResolveAsyncImage(openai.images) = %v, want ErrDialectFamilyMismatch", err)
	}
	if _, err := reg.ResolveAsyncTask("flux.async", aicapabilities.ImageGenerate); err != nil {
		t.Fatalf("ResolveAsyncTask(flux.async): %v", err)
	}
	if _, err := reg.ResolveAsyncTask("openai.images", aicapabilities.ImageGenerate); !errors.Is(err, ErrDialectFamilyMismatch) {
		t.Fatalf("ResolveAsyncTask(openai.images) = %v, want ErrDialectFamilyMismatch", err)
	}

	// Speech, Transcribe, Voice
	speechD, err := reg.ResolveSpeech("elevenlabs.tts")
	if err != nil || !speechD.SupportsNativeStream() {
		t.Fatalf("ResolveSpeech = (%v, %v)", speechD, err)
	}
	art, err := speechD.Synthesize(ctx, target, &SpeechRequest{Text: "hi"}, nil)
	if err != nil {
		t.Fatalf("Synthesize: %v", err)
	}
	_ = art.Close()
	var gotChunk bool
	if err := speechD.SynthesizeStream(ctx, target, &SpeechRequest{Text: "hi"}, nil, AudioChunkEmitterFunc(func(c SpeechStreamChunk) error {
		gotChunk = c.Finish
		return nil
	})); err != nil || !gotChunk {
		t.Fatalf("SynthesizeStream = (%v, %v)", gotChunk, err)
	}

	transcribeD, err := reg.ResolveTranscribe("openai.audio_transcriptions")
	if err != nil {
		t.Fatalf("ResolveTranscribe: %v", err)
	}
	if resp, err := transcribeD.Transcribe(ctx, target, &TranscribeRequest{}, nil); err != nil || resp.Text != "hello world" {
		t.Fatalf("Transcribe = (%+v, %v)", resp, err)
	}

	voiceD, err := reg.ResolveVoice("elevenlabs.voice")
	if err != nil || !voiceD.HandlePolicy().SupportsDelete {
		t.Fatalf("ResolveVoice = (%v, %v)", voiceD, err)
	}
	if created, err := voiceD.CreateVoice(ctx, target, &VoiceCreateRequest{WorkflowKind: VoiceWorkflowReferenceAudio}, nil); err != nil || created.ProviderVoiceRef != "voice-123" {
		t.Fatalf("CreateVoice = (%+v, %v)", created, err)
	}

	// Music sync + async, SoundEffect, Video, World, Realtime
	if _, err := reg.ResolveMusic("gemini.lyria"); err != nil {
		t.Fatalf("ResolveMusic: %v", err)
	}
	if _, err := reg.ResolveAsyncMusic("stability.audio"); err != nil {
		t.Fatalf("ResolveAsyncMusic: %v", err)
	}
	if _, err := reg.ResolveSoundEffect("elevenlabs.sound_effects"); err != nil {
		t.Fatalf("ResolveSoundEffect: %v", err)
	}
	if _, err := reg.ResolveVideo("gemini.omni_video"); err != nil {
		t.Fatalf("ResolveVideo: %v", err)
	}
	if _, err := reg.ResolveWorld("worldlabs.worlds"); err != nil {
		t.Fatalf("ResolveWorld: %v", err)
	}
	rtD, err := reg.ResolveRealtime("openai.realtime_ws")
	if err != nil {
		t.Fatalf("ResolveRealtime: %v", err)
	}
	if plan, err := rtD.BuildConnectPlan(ctx, target, &RealtimeSessionRequest{SessionID: "s1"}); err != nil || !plan.ModelQuery {
		t.Fatalf("BuildConnectPlan = (%+v, %v)", plan, err)
	}
	codec, err := rtD.NewSessionCodec(target, &RealtimeSessionRequest{SessionID: "s1"})
	if err != nil {
		t.Fatalf("NewSessionCodec: %v", err)
	}
	codec.Close()
}

func TestDialectRegistryConcurrentAccess(t *testing.T) {
	reg := NewDialectRegistry()
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			id := "proto.surface_" + string(rune('a'+idx))
			_ = reg.Register(stubTextDialect{stubBaseDialect{id: id, capability: aicapabilities.TextGenerate}})
			_, _ = reg.ResolveText(id)
			_ = reg.ListByCapability(aicapabilities.TextGenerate)
		}()
	}
	wg.Wait()
	if got := len(reg.ListByCapability(aicapabilities.TextGenerate)); got != 16 {
		t.Fatalf("concurrent registry count = %d, want 16", got)
	}
}

func TestSanitizeHTTPErrorNormalDialects(t *testing.T) {
	jsonHdr := http.Header{"Content-Type": []string{"application/json; charset=utf-8"}}

	t.Run("OpenAIErrorExtractionAndRedaction", func(t *testing.T) {
		body := []byte(`{"error":{"message":"Invalid key sk-proj-supersecret1234567890 at https://api.openai.com/v1/images?sig=secret&token=abc from /Users/alice/secret.png","type":"invalid_request_error","code":"invalid_api_key"}}`)
		err := NormalizeDialectHTTPError("openai.images", http.StatusUnauthorized, body, jsonHdr)
		if err.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine {
			t.Fatalf("layer = %q, want upstream_or_engine", err.Diagnostic.Layer)
		}
		if err.Diagnostic.Dialect != "openai.images" {
			t.Fatalf("dialect = %q, want openai.images", err.Diagnostic.Dialect)
		}
		if err.Diagnostic.UpstreamStatus == nil || *err.Diagnostic.UpstreamStatus != http.StatusUnauthorized {
			t.Fatalf("upstream_status = %v, want 401", err.Diagnostic.UpstreamStatus)
		}
		if err.Diagnostic.UpstreamCode != "invalid_api_key" {
			t.Fatalf("upstream_code = %q, want invalid_api_key", err.Diagnostic.UpstreamCode)
		}
		if err.Diagnostic.Retryable {
			t.Fatal("401 must never be retryable")
		}
		if err.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED {
			t.Fatalf("reason_code = %v, want AI_PROVIDER_AUTH_FAILED", err.ReasonCode)
		}
		msg := err.Diagnostic.UpstreamMessage
		if msg == "" || len(msg) > aidiagnostic.MaxUpstreamMessageBytes || !utf8.ValidString(msg) {
			t.Fatalf("invalid sanitized message: %q", msg)
		}
		for _, leaked := range []string{"sk-proj-supersecret1234567890", "sig=secret", "/Users/alice/secret.png"} {
			if strings.Contains(msg, leaked) {
				t.Fatalf("sanitized message leaked %q: %q", leaked, msg)
			}
		}
	})

	t.Run("GeminiArrayErrorExtraction", func(t *testing.T) {
		body := []byte(`[{"error":{"code":400,"message":"Request contains an invalid aspect ratio for image config","status":"INVALID_ARGUMENT"}}]`)
		err := NormalizeDialectHTTPError("gemini.images", http.StatusBadRequest, body, jsonHdr)
		if err.Diagnostic.UpstreamCode != "400" && err.Diagnostic.UpstreamCode != "INVALID_ARGUMENT" {
			t.Fatalf("upstream_code = %q, want 400 or INVALID_ARGUMENT", err.Diagnostic.UpstreamCode)
		}
		if !strings.Contains(err.Diagnostic.UpstreamMessage, "invalid aspect ratio") {
			t.Fatalf("unexpected gemini upstream_message: %q", err.Diagnostic.UpstreamMessage)
		}
		if err.Diagnostic.Retryable {
			t.Fatal("400 must never be retryable")
		}
		if err.Code != codes.InvalidArgument {
			t.Fatalf("grpc code = %v, want InvalidArgument", err.Code)
		}
	})

	t.Run("AnthropicOverloadedErrorRetryable", func(t *testing.T) {
		body := []byte(`{"type":"error","error":{"type":"overloaded_error","message":"Overloaded, please try again shortly"}}`)
		err := NormalizeDialectHTTPError("anthropic.messages", http.StatusServiceUnavailable, body, jsonHdr)
		if err.Diagnostic.UpstreamCode != "overloaded_error" {
			t.Fatalf("upstream_code = %q, want overloaded_error", err.Diagnostic.UpstreamCode)
		}
		if !strings.Contains(err.Diagnostic.UpstreamMessage, "Overloaded") {
			t.Fatalf("unexpected anthropic upstream_message: %q", err.Diagnostic.UpstreamMessage)
		}
		if !err.Diagnostic.Retryable {
			t.Fatal("503 should default to retryable=true")
		}
	})

	t.Run("RetryabilityRulesStrictlyEnforced", func(t *testing.T) {
		trueHint := true
		falseHint := false

		// 400/401/403/404/422 must NEVER be retryable even when caller passes retryable=true.
		for _, statusCode := range []int{
			http.StatusBadRequest,
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusNotFound,
			http.StatusUnprocessableEntity,
		} {
			err := SanitizeHTTPError(statusCode, []byte(`{"error":{"message":"client failure"}}`), jsonHdr, "openai.responses", &trueHint, false)
			if err.Diagnostic.Retryable {
				t.Fatalf("HTTP %d must never set Retryable=true even with true hint", statusCode)
			}
		}

		// 429 and 5xx preserve retryable hints (default true when nil, false when falseHint).
		for _, statusCode := range []int{
			http.StatusTooManyRequests,
			http.StatusInternalServerError,
			http.StatusBadGateway,
			http.StatusServiceUnavailable,
			http.StatusGatewayTimeout,
		} {
			defaultErr := SanitizeHTTPError(statusCode, []byte(`{"error":{"message":"transient"}}`), jsonHdr, "openai.responses", nil, false)
			if !defaultErr.Diagnostic.Retryable {
				t.Fatalf("HTTP %d default should be retryable=true", statusCode)
			}
			hintTrueErr := SanitizeHTTPError(statusCode, []byte(`{"error":{"message":"transient"}}`), jsonHdr, "openai.responses", &trueHint, false)
			if !hintTrueErr.Diagnostic.Retryable {
				t.Fatalf("HTTP %d with true hint should preserve retryable=true", statusCode)
			}
			hintFalseErr := SanitizeHTTPError(statusCode, []byte(`{"error":{"message":"quota exhausted"}}`), jsonHdr, "openai.responses", &falseHint, false)
			if hintFalseErr.Diagnostic.Retryable {
				t.Fatalf("HTTP %d with false hint should preserve retryable=false", statusCode)
			}
		}
	})

	t.Run("HTMLBodyNotDumped", func(t *testing.T) {
		htmlHdr := http.Header{"Content-Type": []string{"text/html"}}
		err := NormalizeDialectHTTPError("openai.chat_completions", http.StatusBadGateway, []byte("<html><body>502 Bad Gateway</body></html>"), htmlHdr)
		if err.Diagnostic.UpstreamMessage != "" {
			t.Fatalf("HTML body should not surface in UpstreamMessage, got %q", err.Diagnostic.UpstreamMessage)
		}
		if !err.Diagnostic.Retryable {
			t.Fatal("502 should remain retryable")
		}
	})
}

func TestSanitizeHTTPErrorTypeSafeDiscardBody(t *testing.T) {
	jsonHdr := http.Header{"Content-Type": []string{"application/json"}}
	sensitiveBody := []byte(`{"error":{"code":"policy_secret_42","message":"content filter blocked private user payload: confidential decision trace"}}`)

	// 1. NormalizeDialectHTTPError automatically discards body for typesafe.systemone.
	err := NormalizeDialectHTTPError(DialectTypeSafeSystemOne, http.StatusBadRequest, sensitiveBody, jsonHdr)
	if err.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine {
		t.Fatalf("layer = %q, want upstream_or_engine", err.Diagnostic.Layer)
	}
	if err.Diagnostic.UpstreamCode != "" {
		t.Fatalf("typesafe must not extract upstream_code, got %q", err.Diagnostic.UpstreamCode)
	}
	if strings.Contains(err.Diagnostic.UpstreamMessage, "confidential") || strings.Contains(err.Diagnostic.UpstreamMessage, "policy_secret") {
		t.Fatalf("typesafe leaked upstream body in UpstreamMessage: %q", err.Diagnostic.UpstreamMessage)
	}
	if err.Diagnostic.UpstreamMessage != aidiagnostic.SafeStatusSummary(http.StatusBadRequest) {
		t.Fatalf("typesafe UpstreamMessage = %q, want %q", err.Diagnostic.UpstreamMessage, aidiagnostic.SafeStatusSummary(http.StatusBadRequest))
	}
	// Body must not even influence bad-request/content-filter classification.
	if err.ReasonCode != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("typesafe 400 reason = %v, want AI_INPUT_INVALID (body must not be sniffed)", err.ReasonCode)
	}
	if err.Diagnostic.Retryable {
		t.Fatal("typesafe 400 must not be retryable")
	}

	// 2. Even if caller passes discardBody=false for typesafe.systemone, privacy boundary enforces discard.
	forcedErr := SanitizeHTTPError(http.StatusUnprocessableEntity, sensitiveBody, jsonHdr, DialectTypeSafeSystemOne, nil, false)
	if forcedErr.Diagnostic.UpstreamCode != "" || strings.Contains(forcedErr.Diagnostic.UpstreamMessage, "confidential") {
		t.Fatalf("typesafe failed to enforce discardBody privacy boundary: %+v", forcedErr.Diagnostic)
	}

	// 3. Explicit discardBody=true suppresses body inspection and keeps 5xx retryable.
	ts503 := SanitizeHTTPError(http.StatusServiceUnavailable, sensitiveBody, jsonHdr, DialectTypeSafeSystemOne, nil, true)
	if ts503.Diagnostic.UpstreamCode != "" || strings.Contains(ts503.Diagnostic.UpstreamMessage, "confidential") {
		t.Fatalf("typesafe 503 leaked body: %+v", ts503.Diagnostic)
	}
	if !ts503.Diagnostic.Retryable {
		t.Fatal("typesafe 503 should remain retryable")
	}
}
