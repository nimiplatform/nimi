package ai

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/nimiplatform/nimi/runtime/internal/textbehavior"
)

func TestCloudSpeechPresetsCannotSupplyProviderReferences(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("private voice encoded as a preset reached the provider")
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	for _, tc := range []struct{ dialect, model, preset string }{
		{nimillm.DialectOpenAIChatAudio, "mimo-v2.5-tts", "mimo:text_description:" + base64.RawURLEncoding.EncodeToString([]byte("quiet"))},
		{nimillm.ViduTTSDialectID, "audio-tts", "vidu-offline:fixture"},
	} {
		t.Run(tc.dialect, func(t *testing.T) {
			dialect, err := connector.CloudDialectRegistry().ResolveSpeech(tc.dialect)
			if err != nil {
				t.Fatal(err)
			}
			request := buildCloudSpeechDialectRequest(&runtimev1.SpeechSynthesizeScenarioSpec{
				Text: "Hello",
				VoiceRef: &runtimev1.VoiceReference{
					Kind:      runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET,
					Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: tc.preset},
				},
			}, nil)
			target := nimillm.DialectTarget{ModelID: tc.model, Endpoint: server.URL, AllowLoopback: true, APIKey: "fixture"}
			_, err = dialect.Synthesize(t.Context(), target, request, nil)
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_VOICE_INPUT_INVALID {
				t.Fatalf("expected invalid voice input, got %v", err)
			}
		})
	}
}

func TestCloudSpeechWithoutAlignmentDoesNotRequireTimingSupport(t *testing.T) {
	surface := nimillm.WireSurface{}
	spec := &runtimev1.SpeechSynthesizeScenarioSpec{TimingMode: runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_NONE}
	if err := validateCloudSpeechSpecAgainstSurface("", surface, spec, nil); err != nil {
		t.Fatalf("speech without alignment was rejected: %v", err)
	}
	for _, timing := range []runtimev1.SpeechTimingMode{runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_WORD, runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_CHAR} {
		spec.TimingMode = timing
		err := validateCloudSpeechSpecAgainstSurface("", surface, spec, nil)
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("unsupported alignment %v: got %v", timing, err)
		}
	}
}

func TestCapturedSetCloseDeletesBorrowedFiles(t *testing.T) {
	store := runtimeartifact.NewMemoryStore()
	owner := &runtimeartifact.ArtifactOwner{AppID: "app-1", SubjectUserID: "user-1"}
	if err := store.Put("art-1", runtimeartifact.ArtifactRecord{
		Bytes:    mediaBudgetTestWAV(),
		MimeType: "audio/wav",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}
	svc := newTestService(nil)
	svc.SetRuntimeArtifactStore(store)
	head := &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-1"}
	set, err := mediacustody.Capture(context.Background(), svc.mediaCustodyDeps(head, false), mediacustody.CaptureRequest{
		Caller:  svc.mediaCustodyCaller(context.Background(), head),
		Dialect: nimillm.DialectOpenAIAudioTranscriptions,
		Budget: mediacustody.CustodyBudget{
			MaxItemsPerRole: map[mediacustody.Role]int{mediacustody.RoleSource: 1},
			MaxTotalBytes:   1 << 20,
		},
		Inputs: []mediacustody.CaptureInput{{
			Role:       mediacustody.RoleSource,
			MediaKind:  mediacustody.MediaKindAudio,
			ArtifactID: "art-1",
		}},
	})
	if err != nil {
		t.Fatalf("mediacustody.Capture: %v", err)
	}
	item := set.Inputs()[0]
	path, _, err := set.BorrowFile(context.Background(), item)
	if err != nil {
		t.Fatalf("BorrowFile: %v", err)
	}
	if _, statErr := os.Stat(path); statErr != nil {
		t.Fatalf("borrowed file missing before Close: %v", statErr)
	}
	if err := set.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, statErr := os.Stat(path); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected borrowed temp file to be deleted on Close, statErr=%v", statErr)
	}
	if _, _, err := set.BorrowFile(context.Background(), item); !errors.Is(err, mediacustody.ErrClosed) {
		t.Fatalf("expected ErrClosed after Close, got %v", err)
	}
}

func TestCloudTextMultimodalCustodyBlocksSSRFAndPDFSmugglingAndNoBase64Bounce(t *testing.T) {
	svc := newTestService(nil)
	store := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(store)
	head := &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-1"}
	pngBytes := l1CarrierPNGBytes(t)
	if err := store.Put("img-1", runtimeartifact.ArtifactRecord{
		Bytes:    pngBytes,
		MimeType: "image/png",
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app-1", SubjectUserID: "user-1"},
	}); err != nil {
		t.Fatal(err)
	}

	dialect := nimillm.NewOpenAIChatCompletionsDialect()
	quirks := &nimillm.DialectQuirks{Flags: map[string]bool{nimillm.QuirkFlagAllowVideoInput: true}}

	// 1. SSRF / plaintext / PDF smuggling in IMAGE_URL, AUDIO_URL, VIDEO_URL are all blocked.
	badParts := []*runtimev1.ChatContentPart{
		imagePart("https://169.254.169.254/latest/meta-data/"),
		imagePart("https://127.0.0.1/secret.png"),
		imagePart("https://10.0.0.1/internal.png"),
		imagePart("http://cdn.example.com/plain.png"),
		imagePart("data: application/pdf;base64,JVBERi0x"),
		audioPart("data:application/pdf;base64,JVBERi0x"),
		audioPart("https://169.254.169.254/audio.wav"),
		videoPart("data: application/pdf,JVBERi0x"),
		videoPart("http://127.0.0.1/vid.mp4"),
	}
	for i, part := range badParts {
		spec := &runtimev1.TextGenerateScenarioSpec{
			Input: []*runtimev1.ChatMessage{{Role: "user", Parts: []*runtimev1.ChatContentPart{part}}},
		}
		if _, err := svc.resolveCloudTextGenerateScenario(context.Background(), head, spec, dialect, quirks); err == nil {
			t.Fatalf("case %d: expected bad multimodal text part to be rejected: %+v", i, part)
		}
	}

	// 2. Non-PDF image artifact respects OwnedMediaInputBudget BEFORE reading body.
	tightBudget, err := textbehavior.NewOwnedMediaInputBudget(int64(base64.StdEncoding.EncodedLen(len(pngBytes))-1), 0)
	if err != nil {
		t.Fatal(err)
	}
	budgetCtx := textbehavior.WithOwnedMediaInputBudget(context.Background(), tightBudget)
	spec := &runtimev1.TextGenerateScenarioSpec{
		Input: []*runtimev1.ChatMessage{{
			Role: "user",
			Parts: []*runtimev1.ChatContentPart{
				artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: "img-1", MimeType: "image/png"}),
			},
		}},
	}
	if _, err := svc.resolveCloudTextGenerateScenario(budgetCtx, head, spec, dialect, quirks); err == nil {
		t.Fatal("expected non-PDF Cloud text image to enforce OwnedMediaInputBudget")
	}

	// 3. Valid artifact resolves directly into mediacustody.CapturedSet with ZERO base64 data: URI bounce.
	resolved, err := svc.resolveCloudTextGenerateScenario(context.Background(), head, spec, dialect, quirks)
	if err != nil {
		t.Fatalf("resolveCloudTextGenerateScenario failed: %v", err)
	}
	defer resolved.release()
	if resolved.spec.GetInput()[0].GetParts()[0].GetType() != runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF {
		t.Fatalf("expected artifact_ref preserved without base64 data: URI bounce, got %v", resolved.spec.GetInput()[0].GetParts()[0].GetType())
	}
	textReq, media := buildCloudTextRequestWithMedia(resolved.spec, resolved.media, resolved.partMediaOrdinals)
	if media != resolved.media {
		t.Fatal("expected captured mediacustody.CapturedSet to be passed through directly")
	}
	if len(textReq.Messages) != 1 || len(textReq.Messages[0].Parts) != 1 || textReq.Messages[0].Parts[0].Kind != nimillm.TextContentPartKindMediaRef {
		t.Fatalf("unexpected text request parts: %+v", textReq.Messages)
	}
	items := media.ByRole(mediacustody.RoleSource)
	if len(items) != 1 || items[0].MIMEType != "image/png" || items[0].Width == 0 {
		t.Fatalf("unexpected captured media items: %+v", items)
	}
}

func TestCloudTranscribeAndVoiceAudioEnforceMaxBytesSniffingAndSSRF(t *testing.T) {
	svc := newTestService(nil)
	store := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(store)
	head := &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-1"}
	owner := &runtimeartifact.ArtifactOwner{AppID: "app-1", SubjectUserID: "user-1"}
	if err := store.Put("spoofed-audio", runtimeartifact.ArtifactRecord{
		Bytes:    []byte("not-audio-payload"),
		MimeType: "audio/wav",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Put("oversized-audio", runtimeartifact.ArtifactRecord{
		Bytes:    append(mediaBudgetTestWAV(), make([]byte, 26<<20)...),
		MimeType: "audio/wav",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Put("pdf-as-audio", runtimeartifact.ArtifactRecord{
		Bytes:    []byte("%PDF-1.7\n"),
		MimeType: "audio/wav",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}

	sttDialect, err := connector.CloudDialectRegistry().ResolveTranscribe(nimillm.DialectOpenAIAudioTranscriptions)
	if err != nil {
		t.Fatal(err)
	}

	// Non-audio bytes in audio artifact must fail MIME sniffing.
	_, err = svc.captureCloudTranscribeInputs(context.Background(), head, &runtimev1.SpeechTranscribeScenarioSpec{
		MimeType: "audio/wav",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "spoofed-audio"),
		},
	}, sttDialect, nil)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH {
		t.Fatalf("expected ARTIFACT_MIME_MISMATCH for spoofed audio artifact, got reason=%v err=%v", reason, err)
	}

	// Oversized audio artifact must fail ARTIFACT_TOO_LARGE.
	_, err = svc.captureCloudTranscribeInputs(context.Background(), head, &runtimev1.SpeechTranscribeScenarioSpec{
		MimeType: "audio/wav",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "oversized-audio"),
		},
	}, sttDialect, nil)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_TOO_LARGE {
		t.Fatalf("expected ARTIFACT_TOO_LARGE for oversized audio artifact, got reason=%v err=%v", reason, err)
	}

	_, err = svc.captureCloudVideoInputs(context.Background(), head, "volcengine", &runtimev1.VideoGenerateScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED, "oversized-audio"),
		},
	}, nimillm.NewVolcengineArkVideoDialect(), nil)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_TOO_LARGE {
		t.Fatalf("expected the original audio reference limit, got reason=%v err=%v", reason, err)
	}

	// SSRF HTTPS URL on a dialect that allows remote HTTPS must be blocked by ValidateRemoteHTTPSURL.
	dashVideo, err := connector.CloudDialectRegistry().ResolveVideo(nimillm.DialectDashScopeVideo)
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.captureCloudVideoInputs(context.Background(), head, "dashscope", &runtimev1.VideoGenerateScenarioSpec{
		Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://169.254.169.254/ref.wav"),
		},
	}, dashVideo, nil)
	if err == nil {
		t.Fatal("expected metadata IP AUDIO_URL in video generation to be rejected")
	}

	// Non-audio bytes on VoiceCreate reference input must fail sniffing.
	voiceDialect, err := connector.CloudDialectRegistry().ResolveVoice(nimillm.DialectDashScopeVoice)
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.captureCloudVoiceReferenceInputs(context.Background(), head, &runtimev1.VoiceCreateScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "pdf-as-audio"),
		},
	}, voiceDialect, nil)
	if reason, _ := grpcerr.ExtractReasonCode(err); reason != runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH {
		t.Fatalf("expected ARTIFACT_MIME_MISMATCH for PDF in voice reference audio, got reason=%v err=%v", reason, err)
	}

	// SSRF HTTPS URL on VoiceCreate must be blocked.
	_, err = svc.captureCloudVoiceReferenceInputs(context.Background(), head, &runtimev1.VoiceCreateScenarioSpec{
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, "https://127.0.0.1/voice.wav"),
		},
	}, voiceDialect, nil)
	if err == nil {
		t.Fatal("expected loopback reference audio HTTPS URL to be rejected")
	}
}

func textVideoTestMP4() []byte {
	// Valid ISO BMFF / MP4 ftyp header bytes sniffed as video/mp4 by mediacustody.
	return []byte{
		0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p',
		'i', 's', 'o', 'm', 0x00, 0x00, 0x02, 0x00,
		'i', 's', 'o', 'm', 'm', 'p', '4', '1',
	}
}

func TestCloudChatEncodesOwnedVideoForSupportedDialects(t *testing.T) {
	svc := newTestService(nil)
	store := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(store)
	head := &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-1"}
	mp4 := textVideoTestMP4()
	if err := store.Put("clip", runtimeartifact.ArtifactRecord{
		Bytes: mp4, MimeType: "video/mp4", Owner: &runtimeartifact.ArtifactOwner{AppID: head.AppId, SubjectUserID: head.SubjectUserId},
	}); err != nil {
		t.Fatal(err)
	}
	dialect := nimillm.NewOpenAIChatCompletionsDialect()
	for _, provider := range []string{"dashscope", "volcengine", "mimo", "stepfun"} {
		t.Run(provider, func(t *testing.T) {
			spec := &runtimev1.TextGenerateScenarioSpec{Input: []*runtimev1.ChatMessage{{Role: "user", Parts: []*runtimev1.ChatContentPart{
				artifactRefPart(&runtimev1.ChatContentArtifactRef{ArtifactId: "clip", MimeType: "video/mp4"}),
			}}}}
			quirks := connector.DialectQuirksForTarget(provider, dialect.ID(), "multimodal", nil)
			resolved, err := svc.resolveCloudTextGenerateScenario(context.Background(), head, spec, dialect, quirks)
			if err != nil {
				t.Fatal(err)
			}
			defer resolved.release()
			req, media := buildCloudTextRequestWithMedia(resolved.spec, resolved.media, resolved.partMediaOrdinals)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Messages []struct {
						Content []struct {
							Type  string
							Video struct{ URL string } `json:"video_url"`
						}
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Messages) != 1 || len(body.Messages[0].Content) != 1 {
					t.Errorf("unexpected chat payload %v, %v", body, err)
				} else if part := body.Messages[0].Content[0]; part.Type != "video_url" || part.Video.URL != "data:video/mp4;base64,"+base64.StdEncoding.EncodeToString(mp4) {
					t.Errorf("video changed on the wire: %v", part)
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}]}`))
			}))
			defer server.Close()
			target := nimillm.DialectTarget{Provider: provider, ModelID: "multimodal", Endpoint: server.URL, APIKey: "test", AuthKind: nimillm.AuthKindBearer, AllowLoopback: true, Quirks: quirks}
			if _, err := dialect.GenerateSync(context.Background(), target, req, media); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCloudVideoAndWorldUnspecifiedKindInfersAudioAndVideoFromSniffedMIME(t *testing.T) {
	svc := newTestService(nil)
	store := runtimeartifact.NewMemoryStore()
	svc.SetRuntimeArtifactStore(store)
	head := &runtimev1.ScenarioRequestHead{AppId: "app-1", SubjectUserId: "user-1"}
	owner := &runtimeartifact.ArtifactOwner{AppID: "app-1", SubjectUserID: "user-1"}

	mp4Bytes := textVideoTestMP4()
	if err := store.Put("art-ref-wav", runtimeartifact.ArtifactRecord{
		Bytes:    mediaBudgetTestWAV(),
		MimeType: "audio/wav",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Put("art-ref-mp4", runtimeartifact.ArtifactRecord{
		Bytes:    mp4Bytes,
		MimeType: "video/mp4",
		Owner:    owner,
	}); err != nil {
		t.Fatal(err)
	}

	dashVideo, err := connector.CloudDialectRegistry().ResolveVideo(nimillm.DialectDashScopeVideo)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Cloud Video (dashscope.video) with owned audio/wav and MEDIA_KIND_UNSPECIFIED succeeds.
	wavStaged, err := svc.captureCloudVideoInputs(context.Background(), head, "dashscope", &runtimev1.VideoGenerateScenarioSpec{
		Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED, "art-ref-wav"),
		},
	}, dashVideo, nil)
	if err != nil {
		t.Fatalf("captureCloudVideoInputs(audio/wav, UNSPECIFIED) failed: %v", err)
	}
	defer releasePendingJobBodyInputs(wavStaged)
	if len(wavStaged) != 1 || wavStaged[0].input.MediaKind != mediacustody.MediaKindAudio || wavStaged[0].input.MIMEType != "audio/wav" {
		t.Fatalf("unexpected captured video audio ref: %+v", wavStaged)
	}

	// 2. Cloud Video (dashscope.video) with owned video/mp4 and MEDIA_KIND_UNSPECIFIED succeeds.
	vidStaged, err := svc.captureCloudVideoInputs(context.Background(), head, "dashscope", &runtimev1.VideoGenerateScenarioSpec{
		Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED, "art-ref-mp4"),
		},
	}, dashVideo, nil)
	if err != nil {
		t.Fatalf("captureCloudVideoInputs(video/mp4, UNSPECIFIED) failed: %v", err)
	}
	defer releasePendingJobBodyInputs(vidStaged)
	if len(vidStaged) != 1 || vidStaged[0].input.MediaKind != mediacustody.MediaKindVideo || vidStaged[0].input.MIMEType != "video/mp4" {
		t.Fatalf("unexpected captured video mp4 ref: %+v", vidStaged)
	}

	// 3. Cloud World (worldlabs.worlds) with owned video/mp4 and MEDIA_KIND_UNSPECIFIED succeeds.
	worldDialect, err := connector.CloudDialectRegistry().ResolveWorld(nimillm.DialectWorldLabsWorlds)
	if err != nil {
		t.Fatal(err)
	}
	worldStaged, err := svc.captureCloudWorldInputs(context.Background(), head, "worldlabs", &runtimev1.WorldGenerateScenarioSpec{
		TextPrompt: "marble hall",
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED, "art-ref-mp4"),
		},
	}, worldDialect, nil)
	if err != nil {
		t.Fatalf("captureCloudWorldInputs(video/mp4, UNSPECIFIED) failed: %v", err)
	}
	defer releasePendingJobBodyInputs(worldStaged)
	if len(worldStaged) != 1 || worldStaged[0].input.MediaKind != mediacustody.MediaKindVideo || worldStaged[0].input.MIMEType != "video/mp4" {
		t.Fatalf("unexpected captured world video ref: %+v", worldStaged)
	}

	// 4. Remote https_url with MEDIA_KIND_UNSPECIFIED still fails closed.
	if _, err := svc.captureCloudVideoInputs(context.Background(), head, "dashscope", &runtimev1.VideoGenerateScenarioSpec{
		Mode: runtimev1.VideoMode_VIDEO_MODE_I2V_REFERENCE,
		Inputs: []*runtimev1.MediaInputItem{
			mediaInputHTTPS(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED, "https://cdn.example.com/clip.mp4"),
		},
	}, dashVideo, nil); err == nil {
		t.Fatal("expected https_url with MEDIA_KIND_UNSPECIFIED to fail closed")
	}
}

func TestCloudMusicMubertRejectsUnsupportedSourceImageInput(t *testing.T) {
	var upstreamCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	f := newManagedCloudScenarioTestFixture(t, "mubert", "mubert-track-v3", srv.URL, Config{
		AllowLoopbackEndpoint: true,
		CloudProviders: map[string]nimillm.ProviderCredentials{
			"mubert": {BaseURL: srv.URL, APIKey: "mubert-customer::mubert-token"},
		},
	})
	codecDir := t.TempDir()
	fakeFFmpeg := filepath.Join(codecDir, "ffmpeg")
	fakeFFprobe := filepath.Join(codecDir, "ffprobe")
	if err := os.WriteFile(fakeFFmpeg, []byte("stub"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fakeFFprobe, []byte("stub"), 0o700); err != nil {
		t.Fatal(err)
	}
	f.service.canonicalAudio = audiomedia.NewManaged(func(context.Context) (string, string, error) {
		return fakeFFmpeg, fakeFFprobe, nil
	})
	f.service.localMusicStagingRoot = t.TempDir()
	store := runtimeartifact.NewMemoryStore()
	f.service.SetRuntimeArtifactStore(store)
	if err := store.Put("art-img", runtimeartifact.ArtifactRecord{
		Bytes:    l1CarrierPNGBytes(t),
		MimeType: "image/png",
		Owner:    &runtimeartifact.ArtifactOwner{AppID: "app-1", SubjectUserID: "user-001"},
	}); err != nil {
		t.Fatal(err)
	}

	owner := scenarioJobUserContext("app-1", "user-001")
	_, err := f.service.SubmitScenarioJob(
		withCloudScenarioTestIntent(owner, aicapabilities.MusicGenerate, f.targetRef),
		&runtimev1.SubmitScenarioJobRequest{
			Head: &runtimev1.ScenarioRequestHead{
				AppId:         "app-1",
				SubjectUserId: "user-001",
			},
			ScenarioType: runtimev1.ScenarioType_SCENARIO_TYPE_MUSIC_GENERATE,
			Spec: &runtimev1.ScenarioSpec{
				Spec: &runtimev1.ScenarioSpec_MusicGenerate{
					MusicGenerate: &runtimev1.MusicGenerateScenarioSpec{
						Prompt: "upbeat lo-fi",
						Inputs: []*runtimev1.MediaInputItem{
							mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_IMAGE, "art-img"),
						},
					},
				},
			},
		},
	)
	if err == nil {
		t.Fatal("expected unsupported SOURCE+IMAGE on mubert.music to fail closed instead of silently succeeding as text-only")
	}
	if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
		t.Fatalf("expected AI_MEDIA_OPTION_UNSUPPORTED for SOURCE+IMAGE on mubert.music, got reason=%v (ok=%v) err=%v", reason, ok, err)
	}
	if upstreamCalls.Load() != 0 {
		t.Fatalf("expected 0 upstream HTTP requests for rejected mubert music input, got %d", upstreamCalls.Load())
	}
}
