package ai

import (
	"context"
	"encoding/base64"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestChatMessageHasRenderableContent(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		message *runtimev1.ChatMessage
		want    bool
	}{
		{name: "nil", want: false},
		{
			name: "content",
			message: &runtimev1.ChatMessage{
				Content: "hello",
			},
			want: true,
		},
		{
			name: "text_part",
			message: &runtimev1.ChatMessage{
				Parts: []*runtimev1.ChatContentPart{textPart("render me")},
			},
			want: true,
		},
		{
			name: "image_part",
			message: &runtimev1.ChatMessage{
				Parts: []*runtimev1.ChatContentPart{imagePart("file:///tmp/image.png")},
			},
			want: true,
		},
		{
			name: "video_part",
			message: &runtimev1.ChatMessage{
				Parts: []*runtimev1.ChatContentPart{videoPart("file:///tmp/video.mp4")},
			},
			want: true,
		},
		{
			name: "audio_part",
			message: &runtimev1.ChatMessage{
				Parts: []*runtimev1.ChatContentPart{audioPart("file:///tmp/audio.wav")},
			},
			want: true,
		},
		{
			name: "empty",
			message: &runtimev1.ChatMessage{
				Parts: []*runtimev1.ChatContentPart{textPart("   ")},
			},
			want: false,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := chatMessageHasRenderableContent(tt.message); got != tt.want {
				t.Fatalf("chatMessageHasRenderableContent() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestValidateResolvedTextGenerateInput(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name         string
		systemPrompt string
		input        []*runtimev1.ChatMessage
		wantErr      bool
	}{
		{name: "empty", wantErr: true},
		{
			name:         "system_prompt_only",
			systemPrompt: "useful context",
			wantErr:      false,
		},
		{
			name: "system_message_only",
			input: []*runtimev1.ChatMessage{{
				Role:    "system",
				Content: "Character and scene context",
			}},
			wantErr: false,
		},
		{
			name:         "blank_system_context",
			systemPrompt: " \n ",
			input:        []*runtimev1.ChatMessage{{Role: "system", Content: "\t"}},
			wantErr:      true,
		},
		{
			name: "assistant_canonical_text",
			input: []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_Text{Text: &runtimev1.TextOutputText{Text: "Opening scene"}},
				}},
			}}}},
			wantErr: false,
		},
		{
			name: "opaque_continuity_only",
			input: []*runtimev1.ChatMessage{{Role: "assistant", TurnItems: []*runtimev1.TextTurnItem{{
				Item: &runtimev1.TextTurnItem_Output{Output: &runtimev1.TextOutputItem{
					Item: &runtimev1.TextOutputItem_ReasoningContinuity{ReasoningContinuity: &runtimev1.ReasoningContinuityCarrier{Kind: "test.encrypted", Version: 1, Payload: []byte{1}}},
				}},
			}}}},
			wantErr: true,
		},
		{
			name: "user_content",
			input: []*runtimev1.ChatMessage{{
				Role:    "user",
				Content: "hello",
			}},
			wantErr: false,
		},
		{
			name: "assistant_text_part",
			input: []*runtimev1.ChatMessage{{
				Role:  "assistant",
				Parts: []*runtimev1.ChatContentPart{textPart("renderable")},
			}},
			wantErr: false,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			err := validateResolvedTextGenerateInput(tt.systemPrompt, tt.input)
			if (err != nil) != tt.wantErr {
				t.Fatalf("validateResolvedTextGenerateInput() error = %v, wantErr %v", err, tt.wantErr)
			}
		})
	}
}

func TestResolveTextGenerateArtifactFromScenarioArtifacts(t *testing.T) {
	temp := t.TempDir()
	t.Setenv("TMP", temp)
	t.Setenv("TEMP", temp)
	t.Setenv("TMPDIR", temp)

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	head := &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "user"}

	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId:   "job-text-image",
		TraceId: "trace-text-image",
		Head:    head,
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: "artifact-uri",
			Uri:        "file:///tmp/prompt.png",
			MimeType:   "image/png",
		}, {
			ArtifactId: "artifact-bytes",
			MimeType:   "audio/wav",
			Bytes:      []byte("wave"),
		}, {
			ArtifactId: "artifact-data-uri",
			Uri:        "data:image/png;base64,AAAA",
			MimeType:   "image/png",
		}},
		CreatedAt: timestamppb.Now(),
		UpdatedAt: timestamppb.Now(),
	}, func() {})

	resolved, err := svc.resolveTextGenerateArtifact(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "artifact-uri"},
	)
	if err != nil {
		t.Fatalf("resolveTextGenerateArtifact(uri) error = %v", err)
	}
	if resolved.location != "file:///tmp/prompt.png" || resolved.mimeType != "image/png" || len(resolved.payload) != 0 {
		t.Fatalf("unexpected uri resolution: %+v", resolved)
	}

	resolved, err = svc.resolveTextGenerateArtifact(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "artifact-bytes"},
	)
	if err != nil {
		t.Fatalf("resolveTextGenerateArtifact(bytes) error = %v", err)
	}
	if resolved.mimeType != "audio/wav" || string(resolved.payload) != "wave" || resolved.location != "" {
		t.Fatalf("resolveTextGenerateArtifact(bytes) = %+v", resolved)
	}
	entries, readErr := os.ReadDir(temp)
	if readErr != nil || len(entries) != 0 {
		t.Fatalf("expected 0 temp files written during in-memory artifact resolution, got %v (err=%v)", entries, readErr)
	}

	_, err = svc.resolveTextGenerateArtifact(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "artifact-data-uri"},
	)
	if err == nil {
		t.Fatal("resolveTextGenerateArtifact(data-uri) should fail")
	}
}

func TestResolveTextGenerateArtifactPartClassifiesMedia(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	head := &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "user"}

	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId:   "job-text-media",
		TraceId: "trace-text-media",
		Head:    head,
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: "image",
			Bytes:      []byte("png-bytes"),
			MimeType:   "image/png",
		}, {
			ArtifactId: "video",
			Bytes:      []byte("mp4-bytes"),
			MimeType:   "video/mp4",
		}, {
			ArtifactId: "audio",
			Bytes:      []byte("wav-bytes"),
			MimeType:   "audio/wav",
		}},
		CreatedAt: timestamppb.Now(),
		UpdatedAt: timestamppb.Now(),
	}, func() {})

	tests := []struct {
		name     string
		ref      *runtimev1.ChatContentArtifactRef
		wantType runtimev1.ChatContentPartType
	}{
		{
			name: "image",
			ref: &runtimev1.ChatContentArtifactRef{
				ArtifactId: "image",
			},
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
		},
		{
			name: "video",
			ref: &runtimev1.ChatContentArtifactRef{
				ArtifactId: "video",
			},
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL,
		},
		{
			name: "audio",
			ref: &runtimev1.ChatContentArtifactRef{
				ArtifactId: "audio",
			},
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL,
		},
	}

	for _, tt := range tests {
		part, err := svc.resolveTextGenerateArtifactPart(
			context.Background(),
			head,
			tt.ref,
		)
		if err != nil {
			t.Fatalf("%s: resolveTextGenerateArtifactPart() error = %v", tt.name, err)
		}
		if part.GetType() != tt.wantType {
			t.Fatalf("%s: part type = %v, want %v", tt.name, part.GetType(), tt.wantType)
		}
	}
}

func TestResolveTextGenerateArtifactPartInlinesImageForEngineTransport(t *testing.T) {
	temp := t.TempDir()
	t.Setenv("TMP", temp)
	t.Setenv("TEMP", temp)
	t.Setenv("TMPDIR", temp)

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	head := &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "user"}

	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId:   "job-text-inline-image",
		TraceId: "trace-text-inline-image",
		Head:    head,
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: "image-bytes",
			MimeType:   "image/png",
			Bytes:      []byte("png-bytes"),
		}},
		CreatedAt: timestamppb.Now(),
		UpdatedAt: timestamppb.Now(),
	}, func() {})

	part, err := svc.resolveTextGenerateArtifactPart(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "image-bytes"},
	)
	if err != nil {
		t.Fatalf("resolveTextGenerateArtifactPart() error = %v", err)
	}
	if part.GetType() != runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL {
		t.Fatalf("resolved part type = %v", part.GetType())
	}
	got := strings.TrimSpace(part.GetImageUrl().GetUrl())
	wantPrefix := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("png-bytes"))
	if got != wantPrefix {
		t.Fatalf("resolved image url = %q, want %q", got, wantPrefix)
	}
	entries, readErr := os.ReadDir(temp)
	if readErr != nil || len(entries) != 0 {
		t.Fatalf("expected 0 temp files written, got %v (err=%v)", entries, readErr)
	}
}

func TestResolveTextGenerateArtifactPartRejectsUnsupportedAndPDFWithoutTempFiles(t *testing.T) {
	temp := t.TempDir()
	t.Setenv("TMP", temp)
	t.Setenv("TEMP", temp)
	t.Setenv("TMPDIR", temp)

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	head := &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "user"}

	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId:   "job-text-unsupported-media",
		TraceId: "trace-text-unsupported-media",
		Head:    head,
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: "unsupported-binary",
			MimeType:   "application/octet-stream",
			Bytes:      []byte("payload"),
		}, {
			ArtifactId: "local-pdf",
			MimeType:   "application/pdf",
			Bytes:      []byte("%PDF-1.7\n"),
		}},
		CreatedAt: timestamppb.Now(),
		UpdatedAt: timestamppb.Now(),
	}, func() {})

	_, err := svc.resolveTextGenerateArtifactPart(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "unsupported-binary"},
	)
	if err == nil {
		t.Fatal("resolveTextGenerateArtifactPart(unsupported mime) should fail")
	}

	_, err = svc.resolveTextGenerateArtifactPart(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "local-pdf", MimeType: "application/pdf"},
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED {
		t.Fatalf("local PDF reason = %v (ok=%v err=%v), want AI_MODALITY_NOT_SUPPORTED", reason, ok, err)
	}

	_, err = svc.resolveTextGenerateArtifactPart(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "local-pdf"},
	)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MODALITY_NOT_SUPPORTED {
		t.Fatalf("omitted-MIME local PDF reason = %v (ok=%v err=%v), want AI_MODALITY_NOT_SUPPORTED", reason, ok, err)
	}

	entries, readErr := os.ReadDir(temp)
	if readErr != nil || len(entries) != 0 {
		t.Fatalf("expected 0 temp files written, got %v (err=%v)", entries, readErr)
	}
}

func TestResolveTextGenerateArtifactRejectsInvalidRefs(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	head := &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "user"}

	if _, err := svc.resolveTextGenerateArtifact(context.Background(), head, nil); err == nil {
		t.Fatal("resolveTextGenerateArtifact(nil) should fail")
	}
	if _, err := svc.resolveTextGenerateArtifact(
		context.Background(),
		head,
		&runtimev1.ChatContentArtifactRef{ArtifactId: "local-artifact-1"},
	); err == nil {
		t.Fatal("resolveTextGenerateArtifact(missing artifact) should fail")
	}
	if _, err := svc.resolveTextGenerateArtifactPart(context.Background(), head, nil); err == nil {
		t.Fatal("resolveTextGenerateArtifactPart(nil) should fail")
	}
}

func TestTextGenerateArtifactHelpers(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		explicit string
		resolved string
		location string
		wantType runtimev1.ChatContentPartType
		wantErr  bool
	}{
		{
			name:     "image_from_explicit_mime",
			explicit: "image/png",
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
		},
		{
			name:     "video_from_resolved_mime",
			resolved: "video/mp4",
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_VIDEO_URL,
		},
		{
			name:     "audio_from_location",
			location: "https://example.test/prompt.wav",
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL,
		},
		{
			name:     "unsupported",
			location: "https://example.test/prompt.txt",
			wantType: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_UNSPECIFIED,
			wantErr:  true,
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := classifyTextGenerateArtifactMedia(tt.explicit, tt.resolved, tt.location)
			if (err != nil) != tt.wantErr {
				t.Fatalf("classifyTextGenerateArtifactMedia() error = %v, wantErr %v", err, tt.wantErr)
			}
			if got != tt.wantType {
				t.Fatalf("classifyTextGenerateArtifactMedia() = %v, want %v", got, tt.wantType)
			}
		})
	}

	if got := inferMimeTypeFromLocation("file:///tmp/prompt.jpeg"); got != "image/jpeg" {
		t.Fatalf("inferMimeTypeFromLocation(file) = %q", got)
	}
	if got := inferMimeTypeFromLocation("https://example.test/prompt.webm"); got != "video/webm" {
		t.Fatalf("inferMimeTypeFromLocation(url) = %q", got)
	}
	if got := inferMimeTypeFromLocation("/tmp/prompt.mp3"); got != "audio/mpeg" {
		t.Fatalf("inferMimeTypeFromLocation(path) = %q", got)
	}
	if got := inferMimeTypeFromLocation("/tmp/prompt.unknown"); got != "" {
		t.Fatalf("inferMimeTypeFromLocation(unknown) = %q", got)
	}
	if got := firstNonEmpty("", "  ", "value", "fallback"); got != "value" {
		t.Fatalf("firstNonEmpty() = %q", got)
	}
}

func TestResolveTextGenerateScenarioResolvesArtifactRefsWithoutTempFiles(t *testing.T) {
	temp := t.TempDir()
	t.Setenv("TMP", temp)
	t.Setenv("TEMP", temp)
	t.Setenv("TMPDIR", temp)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	head := &runtimev1.ScenarioRequestHead{AppId: "app", SubjectUserId: "user"}

	svc.scenarioJobs.create(&runtimev1.ScenarioJob{
		JobId:   "job-text-resolution",
		TraceId: "trace-text-resolution",
		Head:    head,
		Artifacts: []*runtimev1.ScenarioArtifact{{
			ArtifactId: "artifact-audio",
			MimeType:   "audio/wav",
			Bytes:      []byte("wave"),
		}},
		CreatedAt: timestamppb.Now(),
		UpdatedAt: timestamppb.Now(),
	}, func() {})

	resolved, err := svc.resolveSelectedLocalTextGenerateScenario(
		context.Background(),
		head,
		&runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{
				Role: "user",
				Parts: []*runtimev1.ChatContentPart{artifactRefPart(&runtimev1.ChatContentArtifactRef{
					ArtifactId: "artifact-audio",
				})},
			}},
		},
	)
	if err != nil {
		t.Fatalf("resolveSelectedLocalTextGenerateScenario() error = %v", err)
	}
	defer resolved.release()
	if len(resolved.spec.GetInput()) != 1 || len(resolved.spec.GetInput()[0].GetParts()) != 1 {
		t.Fatalf("resolved scenario should preserve one chat part: %#v", resolved.spec)
	}
	part := resolved.spec.GetInput()[0].GetParts()[0]
	if part.GetType() != runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_AUDIO_URL {
		t.Fatalf("resolved part type = %v", part.GetType())
	}
	if part.GetAudioUrl() != "data:audio/wav;base64,d2F2ZQ==" {
		t.Fatal("owned audio was not inlined without exposing a filesystem path")
	}
	paths, err := filepath.Glob(filepath.Join(temp, "*"))
	if err != nil || len(paths) != 0 {
		t.Fatalf("expected 0 OS temp files for local text multimodal resolution, got paths=%v err=%v", paths, err)
	}
}

func TestVoiceWorkflowHelperFunctions(t *testing.T) {
	t.Parallel()

	clonePreferred := resolveVoiceWorkflowPreferredName(&runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_VoiceCreate{
				VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
					Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{ReferenceAudio: &runtimev1.VoiceV2VInput{
						PreferredName: "preferred-clone",
					}},
				},
			},
		},
	})
	if clonePreferred != "preferred-clone" {
		t.Fatalf("resolveVoiceWorkflowPreferredName(clone) = %q", clonePreferred)
	}

	designPreferred := resolveVoiceWorkflowPreferredName(&runtimev1.SubmitScenarioJobRequest{
		ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
		Spec: &runtimev1.ScenarioSpec{
			Spec: &runtimev1.ScenarioSpec_VoiceCreate{
				VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
					Source: &runtimev1.VoiceCreateScenarioSpec_TextDescription{TextDescription: &runtimev1.VoiceT2VInput{
						PreferredName: "preferred-design",
					}},
				},
			},
		},
	})
	if designPreferred != "preferred-design" {
		t.Fatalf("resolveVoiceWorkflowPreferredName(design) = %q", designPreferred)
	}
	if got := resolveVoiceWorkflowPreferredName(nil); !strings.HasPrefix(got, "nimi-voice-") {
		t.Fatalf("resolveVoiceWorkflowPreferredName(nil) = %q", got)
	}

}

func TestResolveCloudTextGenerateEnforcesSniffedPDFPolicyAndBlocksCrossAccountMIMEOracle(t *testing.T) {
	svc := newTestService(nil)
	store := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(store)
	svc.cloudPDFDocumentLimit = 32

	owner := &runtimeartifact.ArtifactOwner{
		AppID:                "app-pdf",
		SubjectUserID:        "user-1",
		RegisteredAppSubject: "subj-1",
	}
	smallPDF := []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")
	largePDF := append(append([]byte(nil), smallPDF...), []byte(strings.Repeat("x", 64))...)
	if err := store.Put("art-pdf-small", runtimeartifact.ArtifactRecord{
		Bytes:    smallPDF,
		MimeType: "application/pdf",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Put("art-pdf-non-local-app", runtimeartifact.ArtifactRecord{
		Bytes:    smallPDF,
		MimeType: "application/pdf",
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app-pdf", SubjectUserID: "user-1"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Put("art-pdf-large", runtimeartifact.ArtifactRecord{
		Bytes:    largePDF,
		MimeType: "application/pdf",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Put("art-foreign-img", runtimeartifact.ArtifactRecord{
		Bytes:    l1CarrierPNGBytes(t),
		MimeType: "image/png",
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app-pdf", SubjectUserID: "user-other"},
	}); err != nil {
		t.Fatal(err)
	}

	head := &runtimev1.ScenarioRequestHead{AppId: "app-pdf", SubjectUserId: "user-1"}
	localAppCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
		AccountID:            "user-1",
		AppID:                "app-pdf",
		RegisteredAppSubject: "subj-1",
		Operation:            accountservice.LocalAppOperationTextTurnStream,
		AuthorityClass:       localappop.AuthorityClassAppAccess,
		OperationCapability:  localappop.AppOperationIDTextTurnStream,
	})
	dialect := nimillm.NewOpenAIChatCompletionsDialect()

	// 1. Omitted mime_type on a PDF artifact in an assistant message must be blocked via sniffed MIME.
	_, err := svc.resolveCloudTextGenerateScenario(localAppCtx, head, &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{
			Role:  "assistant",
			Parts: []*runtimev1.ChatContentPart{artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: "art-pdf-small"})},
		}},
	}, dialect, nil)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("omitted-MIME assistant PDF error = %v (reason=%v), want AI_INPUT_INVALID", err, reason)
	}

	// 2. Omitted mime_type on a PDF artifact from a non-LocalApp caller must be blocked via sniffed MIME.
	_, err = svc.resolveCloudTextGenerateScenario(context.Background(), head, &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{
			Role:  "user",
			Parts: []*runtimev1.ChatContentPart{artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: "art-pdf-non-local-app"})},
		}},
	}, dialect, nil)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("omitted-MIME non-LocalApp PDF error = %v (reason=%v), want AI_INPUT_INVALID", err, reason)
	}

	// 3. Omitted mime_type on a PDF artifact exceeding cloudPDFDocumentLimit must be blocked via sniffed MIME.
	_, err = svc.resolveCloudTextGenerateScenario(localAppCtx, head, &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{
			Role:  "user",
			Parts: []*runtimev1.ChatContentPart{artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: "art-pdf-large"})},
		}},
	}, dialect, nil)
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_INPUT_INVALID {
		t.Fatalf("omitted-MIME oversized PDF error = %v (reason=%v), want AI_INPUT_INVALID", err, reason)
	}

	// 4. Cross-account caller probing another account's artifact with a wrong declared mime_type
	// must fail authorization (PermissionDenied / ARTIFACT_FORBIDDEN), NEVER leaking a MIME mismatch.
	_, err = svc.resolveCloudTextGenerateScenario(context.Background(), head, &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{
			Role:  "user",
			Parts: []*runtimev1.ChatContentPart{artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: "art-foreign-img", MimeType: "audio/wav"})},
		}},
	}, dialect, nil)
	if status.Code(err) != codes.PermissionDenied {
		t.Fatalf("cross-account MIME probe code = %v (err=%v), want PermissionDenied", status.Code(err), err)
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_ARTIFACT_FORBIDDEN {
		t.Fatalf("cross-account MIME probe reason = %v (ok=%v err=%v), want ARTIFACT_FORBIDDEN", reason, ok, err)
	}
}
