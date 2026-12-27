package nimillm

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

// ---------------------------------------------------------------------------
// Test fixture helpers (in-memory L1 mediacustody + synthetic valid containers)
// ---------------------------------------------------------------------------

type cloudTestArtifact struct {
	id   string
	mime string
	data []byte
}

type cloudMemoryArtifactOpener struct {
	owner     mediacustody.Owner
	artifacts map[string]cloudTestArtifact
}

func (o *cloudMemoryArtifactOpener) OpenArtifact(_ context.Context, artifactID string, check func(mediacustody.ArtifactMeta) error) (*mediacustody.OpenedArtifact, error) {
	art, ok := o.artifacts[artifactID]
	if !ok {
		return nil, mediacustody.ErrArtifactNotFound
	}
	sum := sha256.Sum256(art.data)
	meta := mediacustody.ArtifactMeta{
		ArtifactID:    art.id,
		MIMEType:      art.mime,
		SizeBytes:     int64(len(art.data)),
		ContentSHA256: hex.EncodeToString(sum[:]),
		Owner:         &o.owner,
	}
	if check != nil {
		if err := check(meta); err != nil {
			return nil, err
		}
	}
	return &mediacustody.OpenedArtifact{
		Meta: meta,
		Body: io.NopCloser(bytes.NewReader(art.data)),
	}, nil
}

func cloudLoopbackCtx() context.Context {
	return WithMediaAdapterEndpointPolicy(context.Background(), MediaAdapterConfig{
		AllowLoopbackEndpoint: true,
	})
}

func makeCloudTestPNG(t *testing.T, w, h int, c color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode test png: %v", err)
	}
	return buf.Bytes()
}

func makeCloudTestJPEG(t *testing.T, w, h int, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatalf("encode test jpeg: %v", err)
	}
	return buf.Bytes()
}

func makeCloudTestWAV() []byte {
	// Minimal valid RIFF/WAVE header + 16 bytes of PCM silence.
	var buf bytes.Buffer
	dataSize := uint32(16)
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")
	buf.WriteString("fmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))     // PCM
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))     // mono
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16000)) // 16kHz
	_ = binary.Write(&buf, binary.LittleEndian, uint32(32000)) // byte rate
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))     // block align
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))    // bits/sample
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, dataSize)
	buf.Write(make([]byte, dataSize))
	return buf.Bytes()
}

func makeCloudTestPDF() []byte {
	return []byte("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n")
}

func captureCloudTestMedia(
	t *testing.T,
	dialect BaseDialect,
	quirks *DialectQuirks,
	artifacts map[string]cloudTestArtifact,
	inputs []mediacustody.CaptureInput,
) *mediacustody.CapturedSet {
	t.Helper()
	owner := mediacustody.Owner{SubjectUserID: "user-1", AppID: "app-1"}
	opener := &cloudMemoryArtifactOpener{owner: owner, artifacts: artifacts}
	set, err := mediacustody.Capture(context.Background(), mediacustody.CaptureDeps{
		Opener: opener,
	}, mediacustody.CaptureRequest{
		Caller:  mediacustody.Caller{SubjectUserID: "user-1", AppID: "app-1"},
		Dialect: dialect.ID(),
		Budget:  dialect.CustodyBudget(quirks),
		Inputs:  inputs,
	})
	if err != nil {
		t.Fatalf("mediacustody.Capture(%s) failed: %v", dialect.ID(), err)
	}
	t.Cleanup(func() { _ = set.Close() })
	return set
}

// ---------------------------------------------------------------------------
// 1. Registration + D-05 WireSurface / CustodyBudget Parity
// ---------------------------------------------------------------------------

func TestRegisterCloudDialectsAndSurfaceParity(t *testing.T) {
	if err := RegisterCloudDialects(nil); !errors.Is(err, ErrNilDialectRegistry) {
		t.Fatalf("RegisterCloudDialects(nil) = %v, want ErrNilDialectRegistry", err)
	}

	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatalf("RegisterCloudDialects failed: %v", err)
	}
	if err := RegisterCloudDialects(reg); !errors.Is(err, ErrDuplicateDialect) {
		t.Fatalf("duplicate RegisterCloudDialects = %v, want ErrDuplicateDialect", err)
	}

	for _, id := range []string{DialectGeminiImages, DialectOpenAIImages, DialectOpenAIImagesJSON} {
		if !reg.Has(id, aicapabilities.ImageGenerate) {
			t.Fatalf("missing image dialect %q", id)
		}
	}
	for _, id := range []string{DialectOpenAIChatCompletions, DialectOpenAIResponses} {
		if !reg.Has(id, aicapabilities.TextGenerate) {
			t.Fatalf("missing text dialect %q", id)
		}
	}

	// Verify D-05 AllowRemoteHTTPS parity between WireSurface and CustodyBudget on image and text dialects.
	allDialects := append(reg.ListByCapability(aicapabilities.ImageGenerate), reg.ListByCapability(aicapabilities.TextGenerate)...)
	quirkVariants := []*DialectQuirks{
		nil,
		{Flags: map[string]bool{QuirkFlagAllowRemoteHTTPS: true}},
		{ReasoningWireMode: ReasoningWireModeThinkingObject, ContinuityCarrier: ContinuityCarrierThinkingBlocks},
	}
	for _, d := range allDialects {
		for _, q := range quirkVariants {
			if err := d.Surface(q).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(q)); err != nil {
				t.Fatalf("dialect %s parity failed (quirks=%+v): %v", d.ID(), q, err)
			}
		}
	}
}

// ---------------------------------------------------------------------------
// 2. Day-0 Unlisted Model IDs on Core Image + Text Dialects (Zero Allowlists)
// ---------------------------------------------------------------------------

func TestCloudDialectsDay0UnlistedModelsCore5(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatalf("register: %v", err)
	}

	outPNG := makeCloudTestPNG(t, 4, 4, color.NRGBA{R: 10, G: 20, B: 30, A: 255})
	outB64 := base64.StdEncoding.EncodeToString(outPNG)

	var seenModels []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/images/generations"):
			var req map[string]any
			_ = json.Unmarshal(body, &req)
			seenModels = append(seenModels, fmt.Sprint(req["model"]))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"b64_json": outB64}},
			})
		case strings.Contains(r.URL.Path, ":generateContent"):
			// Path: /v1beta/models/<model>:generateContent
			seg := strings.TrimPrefix(r.URL.Path, "/v1beta/models/")
			seg = strings.TrimSuffix(seg, ":generateContent")
			seenModels = append(seenModels, seg)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{{
					"finishReason": "STOP",
					"content": map[string]any{
						"parts": []map[string]any{{"inlineData": map[string]any{"mimeType": "image/png", "data": outB64}}},
					},
				}},
			})
		case strings.HasSuffix(r.URL.Path, "/chat/completions"):
			var req map[string]any
			_ = json.Unmarshal(body, &req)
			seenModels = append(seenModels, fmt.Sprint(req["model"]))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "chatcmpl-day0",
				"choices": []map[string]any{{
					"index":         0,
					"message":       map[string]any{"role": "assistant", "content": "day0-chat-ok"},
					"finish_reason": "stop",
				}},
			})
		case strings.HasSuffix(r.URL.Path, "/responses"):
			var req map[string]any
			_ = json.Unmarshal(body, &req)
			seenModels = append(seenModels, fmt.Sprint(req["model"]))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "resp-day0",
				"status": "completed",
				"output": []map[string]any{{
					"type": "message",
					"content": []map[string]any{{
						"type": "output_text",
						"text": "day0-resp-ok",
					}},
				}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	ctx := cloudLoopbackCtx()

	imgOpenAI, _ := reg.ResolveImage(DialectOpenAIImages)
	if res, err := imgOpenAI.GenerateImage(ctx, DialectTarget{
		Provider: "openai",
		ModelID:  "gpt-day0-image-2027",
		Endpoint: srv.URL,
		APIKey:   "sk-test-day0",
	}, &ImageRequest{Prompt: "sunrise"}, nil); err != nil || len(res.Artifacts) != 1 {
		t.Fatalf("openai.images Day-0 failed: res=%+v err=%v", res, err)
	}

	imgJSON, _ := reg.ResolveImage(DialectOpenAIImagesJSON)
	if res, err := imgJSON.GenerateImage(ctx, DialectTarget{
		Provider: "openai_compatible",
		ModelID:  "seedream-day0-v9",
		Endpoint: srv.URL,
		APIKey:   "sk-test-day0",
	}, &ImageRequest{Prompt: "sunrise"}, nil); err != nil || len(res.Artifacts) != 1 {
		t.Fatalf("openai.images_json Day-0 failed: res=%+v err=%v", res, err)
	}

	imgGemini, _ := reg.ResolveImage(DialectGeminiImages)
	if res, err := imgGemini.GenerateImage(ctx, DialectTarget{
		Provider: "gemini",
		ModelID:  "gemini-day0-image-2027",
		Endpoint: srv.URL,
		APIKey:   "AIza-test-day0",
	}, &ImageRequest{Prompt: "sunrise"}, nil); err != nil || len(res.Artifacts) != 1 {
		t.Fatalf("gemini.images Day-0 failed: res=%+v err=%v", res, err)
	}

	textChat, _ := reg.ResolveText(DialectOpenAIChatCompletions)
	if res, err := textChat.GenerateSync(ctx, DialectTarget{
		Provider: "openai_compatible",
		ModelID:  "day0-chat-model-2027",
		Endpoint: srv.URL,
		APIKey:   "sk-test-day0",
	}, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil); err != nil || res.Text != "day0-chat-ok" {
		t.Fatalf("openai.chat_completions Day-0 failed: res=%+v err=%v", res, err)
	}

	textResp, _ := reg.ResolveText(DialectOpenAIResponses)
	if res, err := textResp.GenerateSync(ctx, DialectTarget{
		Provider: "openai",
		ModelID:  "day0-responses-model-2027",
		Endpoint: srv.URL,
		APIKey:   "sk-test-day0",
	}, &TextRequest{
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil); err != nil || res.Text != "day0-resp-ok" {
		t.Fatalf("openai.responses Day-0 failed: res=%+v err=%v", res, err)
	}

	wantModels := []string{
		"gpt-day0-image-2027",
		"seedream-day0-v9",
		"gemini-day0-image-2027",
		"day0-chat-model-2027",
		"day0-responses-model-2027",
	}
	if strings.Join(seenModels, ",") != strings.Join(wantModels, ",") {
		t.Fatalf("wire models = %v, want %v", seenModels, wantModels)
	}
}

// ---------------------------------------------------------------------------
// 3. openai.images: 3 Ordered References + Mask + n=2 + Cross-Origin URL + Guards
// ---------------------------------------------------------------------------

func TestOpenAIImagesOrderedMultiReferenceMaskN2AndSecurity(t *testing.T) {
	dialect := NewOpenAIImagesDialect()

	ref0 := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 255, G: 0, B: 0, A: 255})
	ref1 := makeCloudTestPNG(t, 3, 3, color.NRGBA{R: 0, G: 255, B: 0, A: 255})
	ref2 := makeCloudTestJPEG(t, 4, 4, color.RGBA{R: 0, G: 0, B: 255, A: 255})
	mask := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 255, G: 255, B: 255, A: 0})

	out0 := makeCloudTestPNG(t, 8, 6, color.NRGBA{R: 100, G: 110, B: 120, A: 127})
	out1 := makeCloudTestJPEG(t, 10, 12, color.RGBA{R: 200, G: 150, B: 50, A: 255})

	// Second server on a separate origin (distinct port) to verify zero auth leakage.
	var cdnAuthHeader atomic.Value
	var cdnCustomHeader atomic.Value
	cdnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cdnAuthHeader.Store(r.Header.Get("Authorization") + "|" + r.Header.Get("api-key"))
		cdnCustomHeader.Store(r.Header.Get("X-Provider-Secret"))
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(out1)
	}))
	defer cdnSrv.Close()

	var (
		gotPath       string
		gotModel      string
		gotN          string
		gotBackground string
		gotImages     [][]byte
		gotImageMIMEs []string
		gotMask       []byte
	)
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || !strings.HasPrefix(mediaType, "multipart/") {
			t.Errorf("expected multipart content type, got %q (%v)", r.Header.Get("Content-Type"), err)
			http.Error(w, "bad content-type", http.StatusBadRequest)
			return
		}
		mr := multipart.NewReader(r.Body, params["boundary"])
		for {
			part, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				t.Errorf("read multipart part: %v", err)
				return
			}
			data, _ := io.ReadAll(part)
			switch part.FormName() {
			case "model":
				gotModel = string(data)
			case "n":
				gotN = string(data)
			case "background":
				gotBackground = string(data)
			case "image[]":
				gotImages = append(gotImages, data)
				gotImageMIMEs = append(gotImageMIMEs, part.Header.Get("Content-Type"))
			case "mask":
				gotMask = data
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{
				{"b64_json": base64.StdEncoding.EncodeToString(out0)},
				{"url": cdnSrv.URL + "/signed/out1.jpg?sig=abc"},
			},
			"usage": map[string]any{
				"input_tokens":  120,
				"output_tokens": 240,
			},
		})
	}))
	defer apiSrv.Close()

	media := captureCloudTestMedia(t, dialect, nil, map[string]cloudTestArtifact{
		"art-ref-0": {id: "art-ref-0", mime: "image/png", data: ref0},
		"art-ref-1": {id: "art-ref-1", mime: "image/png", data: ref1},
		"art-ref-2": {id: "art-ref-2", mime: "image/jpeg", data: ref2},
		"art-mask":  {id: "art-mask", mime: "image/png", data: mask},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, ArtifactID: "art-ref-0"},
		{Role: mediacustody.RoleReference, ArtifactID: "art-ref-1"},
		{Role: mediacustody.RoleReference, ArtifactID: "art-ref-2"},
		{Role: mediacustody.RoleMask, ArtifactID: "art-mask"},
	})

	target := DialectTarget{
		Provider: "openai",
		ModelID:  "gpt-day0-image-2027",
		Endpoint: apiSrv.URL,
		APIKey:   "sk-proj-secret-never-leak-cdn",
		Headers:  map[string]string{"X-Provider-Secret": "should-not-hit-cdn"},
	}

	res, err := dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{
		Prompt:     "portrait in studio wearing reference outfit and pose",
		Background: "auto",
		N:          2,
		Size:       "1024x1024",
	}, media)
	if err != nil {
		t.Fatalf("GenerateImage failed: %v", err)
	}
	if gotPath != "/v1/images/edits" {
		t.Fatalf("path = %q, want /v1/images/edits", gotPath)
	}
	if gotModel != "gpt-day0-image-2027" || gotN != "2" {
		t.Fatalf("model=%q n=%q, want gpt-day0-image-2027 / 2", gotModel, gotN)
	}
	if gotBackground != "auto" {
		t.Fatalf("multipart background = %q", gotBackground)
	}
	if len(gotImages) != 3 {
		t.Fatalf("got %d image[] parts, want 3", len(gotImages))
	}
	if !bytes.Equal(gotImages[0], ref0) || !bytes.Equal(gotImages[1], ref1) || !bytes.Equal(gotImages[2], ref2) {
		t.Fatal("multipart image[] parts did not preserve exact byte-for-byte order [ref0, ref1, ref2]")
	}
	if gotImageMIMEs[0] != "image/png" || gotImageMIMEs[1] != "image/png" || gotImageMIMEs[2] != "image/jpeg" {
		t.Fatalf("unexpected image[] Content-Types: %v", gotImageMIMEs)
	}
	if !bytes.Equal(gotMask, mask) {
		t.Fatal("multipart mask part did not match captured mask PNG")
	}

	// Verify n=2 outputs (b64_json + cross-origin URL) and zero credential leakage on CDN.
	if len(res.Artifacts) != 2 {
		t.Fatalf("got %d artifacts, want 2", len(res.Artifacts))
	}
	if !bytes.Equal(res.Artifacts[0].GetBytes(), out0) || res.Artifacts[0].GetWidth() != 8 || res.Artifacts[0].GetHeight() != 6 {
		t.Fatalf("artifact[0] mismatch: mime=%s %dx%d", res.Artifacts[0].GetMimeType(), res.Artifacts[0].GetWidth(), res.Artifacts[0].GetHeight())
	}
	if !bytes.Equal(res.Artifacts[1].GetBytes(), out1) || res.Artifacts[1].GetWidth() != 10 || res.Artifacts[1].GetHeight() != 12 {
		t.Fatalf("artifact[1] mismatch: mime=%s %dx%d", res.Artifacts[1].GetMimeType(), res.Artifacts[1].GetWidth(), res.Artifacts[1].GetHeight())
	}
	if len(res.ArtifactBodies) != 2 || !bytes.Equal(res.ArtifactBodies[res.Artifacts[1].GetArtifactId()].Bytes, out1) {
		t.Fatal("ArtifactBodies did not retain verified bytes for both outputs")
	}
	if got := cdnAuthHeader.Load().(string); got != "|" {
		t.Fatalf("cross-origin image download leaked auth header: %q", got)
	}
	if got := cdnCustomHeader.Load().(string); got != "" {
		t.Fatalf("cross-origin image download leaked provider header: %q", got)
	}
	if res.Usage == nil || res.Usage.GetInputTokens() != 120 || res.Usage.GetOutputTokens() != 240 {
		t.Fatalf("unexpected usage: %+v", res.Usage)
	}

	// Pre-send WireSurface rejections (must never hit upstream server).
	var upstreamCalls atomic.Int32
	neverCalled := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		upstreamCalls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer neverCalled.Close()
	guardTarget := DialectTarget{Provider: "openai", ModelID: "gpt-day0-image-2027", Endpoint: neverCalled.URL, APIKey: "sk-test"}

	_, err = dialect.GenerateImage(cloudLoopbackCtx(), guardTarget, &ImageRequest{
		Prompt:         "test",
		NegativePrompt: "blurry",
	}, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "negative_prompt")

	// Reject unsupported role (RoleControl) pre-send.
	controlMedia := &cloudStaticResolvedMedia{
		inputs: []mediacustody.CapturedInput{{Role: mediacustody.RoleControl, MediaKind: mediacustody.MediaKindImage, SourceKind: mediacustody.SourceKindArtifact, MIMEType: "image/png"}},
		blobs:  map[string][]byte{"": ref0},
	}
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), guardTarget, &ImageRequest{Prompt: "test"}, controlMedia)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, string(mediacustody.RoleControl))

	// Reject https_url on multipart openai.images (D-05).
	httpsMedia := &cloudStaticResolvedMedia{
		inputs: []mediacustody.CapturedInput{{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, SourceKind: mediacustody.SourceKindHTTPSURL, RemoteURL: "https://cdn.example.com/ref.png", MIMEType: "image/png"}},
	}
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), guardTarget, &ImageRequest{Prompt: "test"}, httpsMedia)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, string(mediacustody.RoleReference))

	if upstreamCalls.Load() != 0 {
		t.Fatalf("pre-send WireSurface rejections made %d unexpected upstream calls", upstreamCalls.Load())
	}

	// Corrupt non-image output must fail with REJECTION_LAYER_WIRE_DECODE.
	corruptSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{{"b64_json": base64.StdEncoding.EncodeToString([]byte("<html>not a png</html>"))}},
		})
	}))
	defer corruptSrv.Close()
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), DialectTarget{
		Provider: "openai", ModelID: "gpt-day0-image-2027", Endpoint: corruptSrv.URL, APIKey: "sk-test",
	}, &ImageRequest{Prompt: "test"}, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "image")

	// Metadata SSRF output URL (169.254.169.254) must be blocked by endpointsec on download.
	ssrfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{{"url": "http://169.254.169.254/latest/meta-data/iam"}},
		})
	}))
	defer ssrfSrv.Close()
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), DialectTarget{
		Provider: "openai", ModelID: "gpt-day0-image-2027", Endpoint: ssrfSrv.URL, APIKey: "sk-test",
	}, &ImageRequest{Prompt: "test"}, nil)
	ssrfErr := requireDiagnosticLayer(t, err, aidiagnostic.Transport, "")
	if ssrfErr.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_ENDPOINT_FORBIDDEN || ssrfErr.Diagnostic.Retryable {
		t.Fatalf("expected non-retryable AI_PROVIDER_ENDPOINT_FORBIDDEN for metadata SSRF URL, got %+v", ssrfErr)
	}
}

// ---------------------------------------------------------------------------
// 4. openai.images_json: Compatible / Azure / SiliconFlow / Together Variants
// ---------------------------------------------------------------------------

func TestOpenAIImagesJSONCompatibleVariants(t *testing.T) {
	dialect := NewOpenAIImagesJSONDialect()
	refPNG := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 50, G: 60, B: 70, A: 255})
	out0 := makeCloudTestPNG(t, 6, 6, color.NRGBA{R: 11, G: 22, B: 33, A: 255})
	out1 := makeCloudTestPNG(t, 8, 8, color.NRGBA{R: 44, G: 55, B: 66, A: 255})

	var lastPath, lastAPIKey, lastAuth string
	var lastBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastPath = r.URL.Path
		lastAPIKey = r.Header.Get("api-key")
		lastAuth = r.Header.Get("Authorization")
		raw, _ := io.ReadAll(r.Body)
		lastBody = nil
		_ = json.Unmarshal(raw, &lastBody)

		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/sf/images/generations" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"images": []map[string]any{
					{"b64_json": base64.StdEncoding.EncodeToString(out0)},
				},
			})
			return
		}
		// Return out-of-order indexed entries to verify index sorting.
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]any{
				{"index": 1, "b64_json": base64.StdEncoding.EncodeToString(out1)},
				{"index": 0, "b64_json": base64.StdEncoding.EncodeToString(out0)},
			},
		})
	}))
	defer srv.Close()

	// Azure deployment override + api-key + https_url pass-through + artifact data URL + n=2.
	media := captureCloudTestMedia(t, dialect, nil, map[string]cloudTestArtifact{
		"art-0": {id: "art-0", mime: "image/png", data: refPNG},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, ArtifactID: "art-0"},
		{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://assets.example.com/pose.png"},
	})

	res, err := dialect.GenerateImage(cloudLoopbackCtx(), DialectTarget{
		Provider:          "azure",
		ModelID:           "gpt-day0-json-2027",
		ProviderBindingID: "az-img-deploy-01",
		Endpoint:          srv.URL,
		APIKey:            "az-key-123",
	}, &ImageRequest{
		Prompt:         "cyberpunk portrait",
		NegativePrompt: "watermark",
		N:              2,
		Size:           "1024x1024",
	}, media)
	if err != nil {
		t.Fatalf("Azure openai.images_json failed: %v", err)
	}
	if lastPath != "/openai/v1/images/generations" {
		t.Fatalf("azure path = %q, want /openai/v1/images/generations", lastPath)
	}
	if lastAPIKey != "az-key-123" || lastAuth != "" {
		t.Fatalf("azure auth mismatch: api-key=%q Authorization=%q", lastAPIKey, lastAuth)
	}
	if lastBody["model"] != "az-img-deploy-01" {
		t.Fatalf("wire model = %v, want az-img-deploy-01", lastBody["model"])
	}
	refs, _ := lastBody["reference_images"].([]any)
	if len(refs) != 2 || !strings.HasPrefix(fmt.Sprint(refs[0]), "data:image/png;base64,") || fmt.Sprint(refs[1]) != "https://assets.example.com/pose.png" {
		t.Fatalf("unexpected reference_images payload: %v", refs)
	}
	if len(res.Artifacts) != 2 || !bytes.Equal(res.Artifacts[0].GetBytes(), out0) || !bytes.Equal(res.Artifacts[1].GetBytes(), out1) {
		t.Fatal("indexed data[] outputs were not reassembled in index order [0, 1]")
	}

	// SiliconFlow quirk: image_size + numbered image/image2 + images[] response.
	sfQuirks := &DialectQuirks{
		PathOverride: "/sf/images/generations",
		Values: map[string]string{
			QuirkValueSizeField:            "image_size",
			QuirkValueReferenceImagesField: "image_numbered",
		},
	}
	resSF, err := dialect.GenerateImage(cloudLoopbackCtx(), DialectTarget{
		Provider: "siliconflow",
		ModelID:  "sf-day0-image",
		Endpoint: srv.URL,
		APIKey:   "sf-key",
		Quirks:   sfQuirks,
	}, &ImageRequest{
		Prompt: "studio lighting",
		Size:   "768x1024",
	}, media)
	if err != nil || len(resSF.Artifacts) != 1 {
		t.Fatalf("SiliconFlow quirk failed: res=%+v err=%v", resSF, err)
	}
	if lastBody["image_size"] != "768x1024" || !strings.HasPrefix(fmt.Sprint(lastBody["image"]), "data:image/png;base64,") || lastBody["image2"] != "https://assets.example.com/pose.png" {
		t.Fatalf("unexpected SiliconFlow payload: %+v", lastBody)
	}
}

// ---------------------------------------------------------------------------
// 5. gemini.images: 3 Ordered Inline Parts + Mask + n=2 + Safety / No-Image / HTTPS
// ---------------------------------------------------------------------------

func TestGeminiImagesOrderedMultiReferenceN2SafetyAndHTTPS(t *testing.T) {
	dialect := NewGeminiImagesDialect()

	ref0 := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 250, G: 10, B: 10, A: 255})
	ref1 := makeCloudTestPNG(t, 3, 3, color.NRGBA{R: 10, G: 250, B: 10, A: 255})
	ref2 := makeCloudTestJPEG(t, 4, 4, color.RGBA{R: 10, G: 10, B: 250, A: 255})
	mask := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 255, G: 255, B: 255, A: 128})

	thoughtImg := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 1, G: 1, B: 1, A: 255})
	final0 := makeCloudTestPNG(t, 12, 8, color.NRGBA{R: 80, G: 90, B: 100, A: 255})
	final1 := makeCloudTestJPEG(t, 14, 10, color.RGBA{R: 180, G: 120, B: 60, A: 255})

	var (
		gotPath     string
		gotGoogKey  string
		gotReqBody  map[string]any
		responseSeq atomic.Int32
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotGoogKey = r.Header.Get("x-goog-api-key")
		raw, _ := io.ReadAll(r.Body)
		gotReqBody = nil
		_ = json.Unmarshal(raw, &gotReqBody)

		w.Header().Set("Content-Type", "application/json")
		switch responseSeq.Add(1) {
		case 1:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{
					{
						"finishReason": "STOP",
						"content": map[string]any{
							"parts": []map[string]any{
								{"thought": true, "inlineData": map[string]any{"mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(thoughtImg)}},
								{"inlineData": map[string]any{"mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(final0)}},
							},
						},
					},
					{
						"finishReason": "STOP",
						"content": map[string]any{
							"parts": []map[string]any{
								{"inlineData": map[string]any{"mimeType": "image/jpeg", "data": base64.StdEncoding.EncodeToString(final1)}},
							},
						},
					},
				},
				"usageMetadata": map[string]any{
					"promptTokenCount":   50,
					"totalTokenCount":    170,
					"thoughtsTokenCount": 20,
				},
			})
		case 2:
			// HTTPS pass-through enabled test.
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{{
					"finishReason": "STOP",
					"content": map[string]any{
						"parts": []map[string]any{
							{"inlineData": map[string]any{"mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(final0)}},
						},
					},
				}},
			})
		case 3:
			// Prompt safety block.
			_ = json.NewEncoder(w).Encode(map[string]any{
				"promptFeedback": map[string]any{"blockReason": "SAFETY"},
			})
		case 4:
			// Candidate NO_IMAGE finishReason.
			_ = json.NewEncoder(w).Encode(map[string]any{
				"candidates": []map[string]any{{
					"finishReason": "NO_IMAGE",
				}},
			})
		}
	}))
	defer srv.Close()

	media := captureCloudTestMedia(t, dialect, nil, map[string]cloudTestArtifact{
		"g-ref-0": {id: "g-ref-0", mime: "image/png", data: ref0},
		"g-ref-1": {id: "g-ref-1", mime: "image/png", data: ref1},
		"g-ref-2": {id: "g-ref-2", mime: "image/jpeg", data: ref2},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, ArtifactID: "g-ref-0"},
		{Role: mediacustody.RoleReference, ArtifactID: "g-ref-1"},
		{Role: mediacustody.RoleReference, ArtifactID: "g-ref-2"},
	})

	target := DialectTarget{
		Provider: "gemini",
		ModelID:  "gemini-day0-image-2027",
		Endpoint: srv.URL,
		APIKey:   "AIza-secret-test-key",
	}

	res, err := dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{
		Prompt:      "combine subject, outfit, and pose",
		N:           2,
		Size:        "2K",
		AspectRatio: "3:4",
	}, media)
	if err != nil {
		t.Fatalf("gemini.images failed: %v", err)
	}
	if gotPath != "/v1beta/models/gemini-day0-image-2027:generateContent" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotGoogKey != "AIza-secret-test-key" {
		t.Fatalf("x-goog-api-key = %q", gotGoogKey)
	}

	// Verify exact ordered inline parts: [text, ref0, ref1, ref2].
	contents := gotReqBody["contents"].([]any)
	parts := contents[0].(map[string]any)["parts"].([]any)
	if len(parts) != 4 {
		t.Fatalf("got %d Gemini parts, want 4 (text + 3 refs)", len(parts))
	}
	wantBytes := [][]byte{ref0, ref1, ref2}
	for i, want := range wantBytes {
		inline := parts[i+1].(map[string]any)["inlineData"].(map[string]any)
		decoded, ok := DecodeBase64ArtifactPayload(fmt.Sprint(inline["data"]))
		if !ok || !bytes.Equal(decoded, want) {
			t.Fatalf("Gemini inline part[%d] did not match expected ordered input", i)
		}
	}

	// Bidirectional honesty: RoleMask is not supported by gemini.images and must fail pre-send with DialectSurface.
	if dialect.Surface(nil).SupportsRole(mediacustody.RoleMask) {
		t.Fatal("gemini.images must not advertise RoleMask in Surface")
	}
	if len(dialect.Surface(nil).SupportedOutputFormats) != 0 {
		t.Fatalf("gemini.images must not advertise SupportedOutputFormats when output_format is rejected: %v", dialect.Surface(nil).SupportedOutputFormats)
	}
	maskMedia := &cloudStaticResolvedMedia{
		inputs: []mediacustody.CapturedInput{{
			Role:       mediacustody.RoleMask,
			MediaKind:  mediacustody.MediaKindImage,
			SourceKind: mediacustody.SourceKindArtifact,
			ArtifactID: "g-mask",
			MIMEType:   "image/png",
		}},
		blobs: map[string][]byte{"g-mask": mask},
	}
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{Prompt: "inpaint"}, maskMedia)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, string(mediacustody.RoleMask))
	genCfg := gotReqBody["generationConfig"].(map[string]any)
	if genCfg["candidateCount"] != float64(2) {
		t.Fatalf("candidateCount = %v, want 2", genCfg["candidateCount"])
	}
	imgCfg := genCfg["imageConfig"].(map[string]any)
	if imgCfg["imageSize"] != "2K" || imgCfg["aspectRatio"] != "3:4" {
		t.Fatalf("unexpected imageConfig: %+v", imgCfg)
	}

	// Verify thought image skipped and BOTH n=2 outputs returned.
	if len(res.Artifacts) != 2 {
		t.Fatalf("got %d artifacts, want 2", len(res.Artifacts))
	}
	if !bytes.Equal(res.Artifacts[0].GetBytes(), final0) || !bytes.Equal(res.Artifacts[1].GetBytes(), final1) {
		t.Fatal("Gemini n=2 outputs mismatch or thought image leaked")
	}
	if res.Usage == nil || res.Usage.GetInputTokens() != 50 || res.Usage.GetOutputTokens() != 120 || res.Usage.GetReasoningOutputTokens() != 20 {
		t.Fatalf("unexpected Gemini usage: %+v", res.Usage)
	}

	// D-05: https_url rejected when AllowRemoteHTTPS is false.
	httpsOnly := &cloudStaticResolvedMedia{
		inputs: []mediacustody.CapturedInput{{
			Role:       mediacustody.RoleReference,
			MediaKind:  mediacustody.MediaKindImage,
			SourceKind: mediacustody.SourceKindHTTPSURL,
			RemoteURL:  "https://assets.example.com/ref.png",
			MIMEType:   "image/png",
		}},
	}
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{Prompt: "test"}, httpsOnly)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, string(mediacustody.RoleReference))

	// D-05: https_url passed through as fileData when AllowRemoteHTTPS quirk is enabled.
	allowTarget := target
	allowTarget.Quirks = &DialectQuirks{Flags: map[string]bool{QuirkFlagAllowRemoteHTTPS: true}}
	httpsCaptured := captureCloudTestMedia(t, dialect, allowTarget.Quirks, nil, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://assets.example.com/ref.png"},
	})
	if _, err := dialect.GenerateImage(cloudLoopbackCtx(), allowTarget, &ImageRequest{Prompt: "use remote ref"}, httpsCaptured); err != nil {
		t.Fatalf("gemini.images with AllowRemoteHTTPS failed: %v", err)
	}
	parts2 := gotReqBody["contents"].([]any)[0].(map[string]any)["parts"].([]any)
	fileData := parts2[1].(map[string]any)["fileData"].(map[string]any)
	if fileData["fileUri"] != "https://assets.example.com/ref.png" {
		t.Fatalf("unexpected fileData pass-through: %+v", fileData)
	}

	// Safety block -> UpstreamOrEngine + AI_CONTENT_FILTER_BLOCKED.
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{Prompt: "blocked"}, nil)
	diagErr := requireDiagnosticLayer(t, err, aidiagnostic.UpstreamOrEngine, "")
	if diagErr.ReasonCode != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED || diagErr.Diagnostic.UpstreamCode != "SAFETY" {
		t.Fatalf("unexpected safety diagnostic: %+v", diagErr)
	}

	// NO_IMAGE -> REJECTION_LAYER_WIRE_DECODE.
	_, err = dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{Prompt: "no image"}, nil)
	noImgErr := requireDiagnosticLayer(t, err, aidiagnostic.WireDecode, "finishReason")
	if noImgErr.Diagnostic.UpstreamCode != "NO_IMAGE" {
		t.Fatalf("unexpected NO_IMAGE diagnostic: %+v", noImgErr)
	}
}

// ---------------------------------------------------------------------------
// 6. openai.chat_completions: Multi-Turn Streaming Tools + Reasoning + Schema + Multimodal
// ---------------------------------------------------------------------------

func TestOpenAIChatCompletionsStreamingToolsReasoningSchemaAndMultimodal(t *testing.T) {
	dialect := NewOpenAIChatCompletionsDialect()

	imgBytes := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 12, G: 34, B: 56, A: 255})
	wavBytes := makeCloudTestWAV()
	pdfBytes := makeCloudTestPDF()

	schemaJSON := json.RawMessage(`{"type":"object","properties":{"city":{"type":"string"},"temp_c":{"type":"number"}},"required":["city","temp_c"],"additionalProperties":false}`)

	var capturedBodies []map[string]any
	var turn atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var reqBody map[string]any
		_ = json.Unmarshal(raw, &reqBody)
		capturedBodies = append(capturedBodies, reqBody)

		switch turn.Add(1) {
		case 1:
			// Turn 1: SSE stream with reasoning_content + 2 parallel tool_calls split across chunks + usage tail.
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			chunks := []string{
				`{"id":"chat-t1","choices":[{"index":0,"delta":{"reasoning_content":"Checking weather "}}]}`,
				`{"id":"chat-t1","choices":[{"index":0,"delta":{"reasoning_content":"for both cities."}}]}`,
				`{"id":"chat-t1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{\"city\":"}}]}}]}`,
				`{"id":"chat-t1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"Tokyo\"}"}},{"index":1,"id":"call_2","type":"function","function":{"name":"get_weather","arguments":"{\"city\":\"Paris\"}"}}]}}]}`,
				`{"id":"chat-t1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`,
				`{"id":"chat-t1","choices":[],"usage":{"prompt_tokens":80,"completion_tokens":35,"completion_tokens_details":{"reasoning_tokens":15}}}`,
			}
			for _, c := range chunks {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", c)
				if flusher != nil {
					flusher.Flush()
				}
			}
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		case 2:
			// Turn 2: valid JSON Schema streaming response.
			w.Header().Set("Content-Type", "text/event-stream")
			chunks := []string{
				`{"id":"chat-t2","choices":[{"index":0,"delta":{"reasoning":"Synthesizing JSON."}}]}`,
				`{"id":"chat-t2","choices":[{"index":0,"delta":{"content":"{\"city\":\"Tokyo\","}}]}`,
				`{"id":"chat-t2","choices":[{"index":0,"delta":{"content":"\"temp_c\":22}"}}]}`,
				`{"id":"chat-t2","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
				`{"id":"chat-t2","choices":[],"usage":{"prompt_tokens":110,"completion_tokens":18}}`,
			}
			for _, c := range chunks {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", c)
			}
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		case 3:
			// Case 3: schema-violating JSON output on streaming (missing required temp_c + extra key).
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: {\"id\":\"chat-bad-schema\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"{\\\"city\\\":\\\"Tokyo\\\",\\\"extra\\\":true}\"},\"finish_reason\":\"stop\"}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		case 4:
			// Case 4: malformed JSON output on sync.
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "chat-bad-json",
				"choices": []map[string]any{{
					"index":         0,
					"message":       map[string]any{"role": "assistant", "content": "{not valid json"},
					"finish_reason": "stop",
				}},
			})
		}
	}))
	defer srv.Close()

	quirks := &DialectQuirks{
		ReasoningWireMode:           ReasoningWireModeThinkingObject,
		ContinuityCarrier:           ContinuityCarrierReasoningContent,
		OpenRouterRequireParameters: true,
	}
	target := DialectTarget{
		Provider: "openrouter",
		ModelID:  "day0-chat-reasoner-2027",
		Endpoint: srv.URL,
		APIKey:   "sk-or-test",
		Quirks:   quirks,
	}

	media := captureCloudTestMedia(t, dialect, quirks, map[string]cloudTestArtifact{
		"img-0": {id: "img-0", mime: "image/png", data: imgBytes},
		"aud-0": {id: "aud-0", mime: "audio/wav", data: wavBytes},
		"pdf-0": {id: "pdf-0", mime: "application/pdf", data: pdfBytes},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, ArtifactID: "img-0"},
		{Role: mediacustody.RoleReference, ArtifactID: "aud-0"},
		{Role: mediacustody.RoleReference, ArtifactID: "pdf-0", Attributes: map[string]string{"filename": "brief.pdf"}},
		{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://cdn.example.com/photo.png"},
	})

	weatherTool := TextToolDefinition{
		Name:                 "get_weather",
		Description:          "Fetch current weather",
		ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}`),
		Strict:               true,
	}
	budget := int32(2048)

	// Turn 1: Multimodal + Tools + Reasoning streaming.
	var (
		t1Reasoning strings.Builder
		t1Calls     = map[int]*TextToolCall{}
		t1Finish    runtimev1.FinishReason
		t1Usage     *runtimev1.UsageStats
	)
	err := dialect.GenerateStream(cloudLoopbackCtx(), target, &TextRequest{
		SystemPrompt: "You are a helpful weather assistant.",
		Messages: []TextMessage{{
			Role: TextMessageRoleUser,
			Parts: []TextContentPart{
				{Kind: TextContentPartKindText, Text: "Analyze these attachments and check Tokyo and Paris weather."},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 0},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 1},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 2},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 3},
			},
		}},
		Tools:      []TextToolDefinition{weatherTool},
		ToolChoice: &TextToolChoice{Mode: "auto"},
		Reasoning:  &TextReasoningOptions{Mode: "on", Effort: "high", BudgetTokens: &budget},
	}, media, TextStreamEmitterFunc(func(d TextStreamDelta) error {
		t1Reasoning.WriteString(d.ReasoningDelta)
		if d.ToolCallID != "" || d.ToolCallName != "" || d.ToolCallArgumentsDelta != "" {
			tc := t1Calls[d.ToolCallIndex]
			if tc == nil {
				tc = &TextToolCall{}
				t1Calls[d.ToolCallIndex] = tc
			}
			if d.ToolCallID != "" {
				tc.ID = d.ToolCallID
			}
			if d.ToolCallName != "" {
				tc.Name = d.ToolCallName
			}
			tc.ArgumentsJSON += d.ToolCallArgumentsDelta
		}
		if d.FinishReason != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
			t1Finish = d.FinishReason
		}
		if d.Usage != nil {
			t1Usage = d.Usage
		}
		return nil
	}))
	if err != nil {
		t.Fatalf("Turn 1 GenerateStream failed: %v", err)
	}
	if t1Reasoning.String() != "Checking weather for both cities." {
		t.Fatalf("reasoning = %q", t1Reasoning.String())
	}
	if len(t1Calls) != 2 || t1Calls[0].ID != "call_1" || t1Calls[0].ArgumentsJSON != `{"city":"Tokyo"}` ||
		t1Calls[1].ID != "call_2" || t1Calls[1].ArgumentsJSON != `{"city":"Paris"}` {
		t.Fatalf("unexpected assembled streaming tool calls: %+v", t1Calls)
	}
	if t1Finish != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL || t1Usage == nil || t1Usage.GetReasoningOutputTokens() != 15 {
		t.Fatalf("unexpected finish/usage: finish=%v usage=%+v", t1Finish, t1Usage)
	}

	// Verify wire multimodal parts (image_url artifact + input_audio + file PDF + https_url pass-through).
	userMsg := capturedBodies[0]["messages"].([]any)[1].(map[string]any)
	contentArr := userMsg["content"].([]any)
	if len(contentArr) != 5 {
		t.Fatalf("expected 5 multimodal content parts, got %d", len(contentArr))
	}
	if contentArr[1].(map[string]any)["type"] != "image_url" ||
		contentArr[2].(map[string]any)["type"] != "input_audio" ||
		contentArr[3].(map[string]any)["type"] != "file" ||
		contentArr[4].(map[string]any)["image_url"].(map[string]any)["url"] != "https://cdn.example.com/photo.png" {
		t.Fatalf("unexpected multimodal wire parts: %+v", contentArr)
	}
	thinkingObj := capturedBodies[0]["thinking"].(map[string]any)
	if thinkingObj["type"] != "enabled" || thinkingObj["budget_tokens"] != float64(2048) {
		t.Fatalf("unexpected thinking wire encoding: %+v", thinkingObj)
	}

	// Turn 2: Replay reasoning_content + tool_calls + tool results + strict JSON Schema.
	var t2Text, t2Reasoning strings.Builder
	turn2Req := &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "Weather?"}}},
			{
				Role: TextMessageRoleAssistant,
				Parts: []TextContentPart{
					{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Text: t1Reasoning.String()}},
					{Kind: TextContentPartKindToolCall, ToolCall: t1Calls[0]},
					{Kind: TextContentPartKindToolCall, ToolCall: t1Calls[1]},
				},
			},
			{
				Role: TextMessageRoleTool,
				Parts: []TextContentPart{
					{Kind: TextContentPartKindToolResult, ToolResult: &TextToolResult{ToolCallID: "call_1", Name: "get_weather", Content: `{"temp_c":22}`}},
					{Kind: TextContentPartKindToolResult, ToolResult: &TextToolResult{ToolCallID: "call_2", Name: "get_weather", Content: `{"temp_c":16}`}},
				},
			},
		},
		StructuredOutput: &TextStructuredOutput{
			Mode:       "json_schema",
			SchemaName: "weather_summary",
			JSONSchema: schemaJSON,
			Strict:     true,
		},
	}
	err = dialect.GenerateStream(cloudLoopbackCtx(), target, turn2Req, nil, TextStreamEmitterFunc(func(d TextStreamDelta) error {
		t2Text.WriteString(d.TextDelta)
		t2Reasoning.WriteString(d.ReasoningDelta)
		return nil
	}))
	if err != nil {
		t.Fatalf("Turn 2 GenerateStream failed: %v", err)
	}
	if t2Text.String() != `{"city":"Tokyo","temp_c":22}` || t2Reasoning.String() != "Synthesizing JSON." {
		t.Fatalf("unexpected turn 2 output: text=%q reasoning=%q", t2Text.String(), t2Reasoning.String())
	}
	replayedAssistant := capturedBodies[1]["messages"].([]any)[1].(map[string]any)
	if replayedAssistant["reasoning_content"] != "Checking weather for both cities." {
		t.Fatalf("replayed assistant missing reasoning_content continuity: %+v", replayedAssistant)
	}

	// Case 3: Schema violation on stream MUST fail with REJECTION_LAYER_WIRE_DECODE.
	err = dialect.GenerateStream(cloudLoopbackCtx(), target, turn2Req, nil, TextStreamEmitterFunc(func(TextStreamDelta) error { return nil }))
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "structured_output")

	// Case 4: Malformed JSON on sync MUST fail with REJECTION_LAYER_WIRE_DECODE.
	_, err = dialect.GenerateSync(cloudLoopbackCtx(), target, turn2Req, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "structured_output")

	// Pre-send surface guard: previous_response_id unsupported on chat_completions.
	_, err = dialect.GenerateSync(cloudLoopbackCtx(), target, &TextRequest{
		PreviousResponseID: "resp_123",
		Messages:           []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "previous_response_id")
}

func TestOpenAIChatCompletionsReasoningModesAndContinuityCarriers(t *testing.T) {
	dialect := NewOpenAIChatCompletionsDialect()
	var lastBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		lastBody = nil
		_ = json.Unmarshal(raw, &lastBody)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "chat-modes",
			"choices": []map[string]any{{
				"index":         0,
				"message":       map[string]any{"role": "assistant", "content": "ok"},
				"finish_reason": "stop",
			}},
		})
	}))
	defer srv.Close()

	budget := int32(1024)
	cases := []struct {
		name      string
		wireMode  ReasoningWireMode
		carrier   ContinuityCarrier
		reasoning *TextReasoningOptions
		assertFn  func(t *testing.T, body map[string]any)
	}{
		{
			name:      "reasoning_effort",
			wireMode:  ReasoningWireModeReasoningEffort,
			carrier:   ContinuityCarrierReasoningContent,
			reasoning: &TextReasoningOptions{Mode: "on", Effort: "medium"},
			assertFn: func(t *testing.T, body map[string]any) {
				if body["reasoning_effort"] != "medium" {
					t.Fatalf("reasoning_effort = %v", body["reasoning_effort"])
				}
			},
		},
		{
			name:      "reasoning_object",
			wireMode:  ReasoningWireModeReasoningObject,
			carrier:   ContinuityCarrierReasoning,
			reasoning: &TextReasoningOptions{Mode: "hidden", Effort: "low", BudgetTokens: &budget},
			assertFn: func(t *testing.T, body map[string]any) {
				r := body["reasoning"].(map[string]any)
				if r["effort"] != "low" || r["max_tokens"] != float64(1024) || r["exclude"] != true {
					t.Fatalf("reasoning object = %+v", r)
				}
				asst := body["messages"].([]any)[1].(map[string]any)
				if asst["reasoning"] != "prior thought" {
					t.Fatalf("expected ContinuityCarrierReasoning replay, got %+v", asst)
				}
			},
		},
		{
			name:      "enable_thinking",
			wireMode:  ReasoningWireModeEnableThinking,
			carrier:   ContinuityCarrierThinkingBlocks,
			reasoning: &TextReasoningOptions{Mode: "on", BudgetTokens: &budget},
			assertFn: func(t *testing.T, body map[string]any) {
				if body["enable_thinking"] != true || body["thinking_budget"] != float64(1024) {
					t.Fatalf("enable_thinking payload = %+v", body)
				}
				asst := body["messages"].([]any)[1].(map[string]any)
				blocks := asst["thinking_blocks"].([]any)
				if len(blocks) != 1 || blocks[0].(map[string]any)["signature"] != "sig-abc" {
					t.Fatalf("expected ContinuityCarrierThinkingBlocks replay, got %+v", asst)
				}
			},
		},
		{
			name:      "reasoning_split",
			wireMode:  ReasoningWireModeReasoningSplit,
			carrier:   ContinuityCarrierThoughtSignature,
			reasoning: &TextReasoningOptions{Mode: "on"},
			assertFn: func(t *testing.T, body map[string]any) {
				if body["reasoning_split"] != true {
					t.Fatalf("reasoning_split = %v", body["reasoning_split"])
				}
			},
		},
		{
			name:      "thinking_config",
			wireMode:  ReasoningWireModeThinkingConfig,
			carrier:   ContinuityCarrierReasoningContent,
			reasoning: &TextReasoningOptions{Mode: "on", BudgetTokens: &budget, IncludeSummary: true},
			assertFn: func(t *testing.T, body map[string]any) {
				tc := body["thinking_config"].(map[string]any)
				if tc["thinking_budget"] != float64(1024) || tc["include_thoughts"] != true {
					t.Fatalf("thinking_config = %+v", tc)
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target := DialectTarget{
				Provider: "openai_compatible",
				ModelID:  "day0-quirk-model",
				Endpoint: srv.URL,
				APIKey:   "sk-test",
				Quirks: &DialectQuirks{
					ReasoningWireMode: tc.wireMode,
					ContinuityCarrier: tc.carrier,
				},
			}
			_, err := dialect.GenerateSync(cloudLoopbackCtx(), target, &TextRequest{
				Messages: []TextMessage{
					{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "step 1"}}},
					{
						Role: TextMessageRoleAssistant,
						Parts: []TextContentPart{
							{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Text: "prior thought", Signature: "sig-abc"}},
							{Kind: TextContentPartKindText, Text: "step 1 answer"},
						},
					},
					{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "step 2"}}},
				},
				Reasoning: tc.reasoning,
			}, nil)
			if err != nil {
				t.Fatalf("GenerateSync(%s) failed: %v", tc.name, err)
			}
			tc.assertFn(t, lastBody)
		})
	}
}

// ---------------------------------------------------------------------------
// 7. openai.responses: Streaming + Tools + Reasoning + Schema + Azure + ForceStream
// ---------------------------------------------------------------------------

func TestOpenAIResponsesStreamingToolsReasoningSchemaAzureAndForceStream(t *testing.T) {
	dialect := NewOpenAIResponsesDialect()

	imgBytes := makeCloudTestPNG(t, 2, 2, color.NRGBA{R: 77, G: 88, B: 99, A: 255})
	wavBytes := makeCloudTestWAV()
	pdfBytes := makeCloudTestPDF()

	schemaJSON := json.RawMessage(`{"type":"object","properties":{"answer":{"type":"integer"}},"required":["answer"],"additionalProperties":false}`)

	var (
		capturedPaths   []string
		capturedAPIKeys []string
		capturedAuths   []string
		capturedBodies  []map[string]any
		callNum         atomic.Int32
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedPaths = append(capturedPaths, r.URL.Path)
		capturedAPIKeys = append(capturedAPIKeys, r.Header.Get("api-key"))
		capturedAuths = append(capturedAuths, r.Header.Get("Authorization"))
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		capturedBodies = append(capturedBodies, body)

		w.Header().Set("Content-Type", "text/event-stream")
		switch callNum.Add(1) {
		case 1:
			// Streaming tool call + reasoning summary.
			events := []string{
				`{"type":"response.created","response":{"id":"resp_az_1","status":"in_progress"}}`,
				`{"type":"response.output_item.added","output_index":0,"item":{"id":"rs_1","type":"reasoning"}}`,
				`{"type":"response.reasoning_summary_text.delta","output_index":0,"item_id":"rs_1","delta":"Computing via tool."}`,
				`{"type":"response.output_item.done","output_index":0,"item":{"id":"rs_1","type":"reasoning","encrypted_content":"enc_blob_1","summary":[{"type":"summary_text","text":"Computing via tool."}]}}`,
				`{"type":"response.output_item.added","output_index":1,"item":{"id":"fc_1","type":"function_call","call_id":"call_calc_1","name":"add"}}`,
				`{"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc_1","delta":"{\"a\":20,"}`,
				`{"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc_1","delta":"\"b\":22}"}`,
				`{"type":"response.function_call_arguments.done","output_index":1,"item_id":"fc_1","arguments":"{\"a\":20,\"b\":22}"}`,
				`{"type":"response.output_item.done","output_index":1,"item":{"id":"fc_1","type":"function_call","call_id":"call_calc_1","name":"add","arguments":"{\"a\":20,\"b\":22}"}}`,
				`{"type":"response.completed","response":{"id":"resp_az_1","status":"completed","usage":{"input_tokens":60,"output_tokens":25,"output_tokens_details":{"reasoning_tokens":10}}}}`,
			}
			for _, ev := range events {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", ev)
			}
		case 2:
			// ForceStreamOnWire sync call returning valid strict JSON Schema via SSE.
			events := []string{
				`{"type":"response.created","response":{"id":"resp_az_2","status":"in_progress"}}`,
				`{"type":"response.output_item.added","output_index":0,"item":{"id":"msg_1","type":"message"}}`,
				`{"type":"response.output_text.delta","output_index":0,"item_id":"msg_1","delta":"{\"answer\":"}`,
				`{"type":"response.output_text.delta","output_index":0,"item_id":"msg_1","delta":"42}"}`,
				`{"type":"response.output_item.done","output_index":0,"item":{"id":"msg_1","type":"message","content":[{"type":"output_text","text":"{\"answer\":42}"}]}}`,
				`{"type":"response.completed","response":{"id":"resp_az_2","status":"completed","usage":{"input_tokens":75,"output_tokens":12}}}`,
			}
			for _, ev := range events {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", ev)
			}
		case 3:
			// Schema-violating JSON output on streaming ("answer" is string instead of integer).
			events := []string{
				`{"type":"response.created","response":{"id":"resp_bad","status":"in_progress"}}`,
				`{"type":"response.output_text.delta","output_index":0,"item_id":"msg_bad","delta":"{\"answer\":\"forty-two\"}"}`,
				`{"type":"response.completed","response":{"id":"resp_bad","status":"completed"}}`,
			}
			for _, ev := range events {
				_, _ = fmt.Fprintf(w, "data: %s\n\n", ev)
			}
		case 4:
			// Malformed JSON output on sync JSON response.
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "resp_bad_json",
				"status": "completed",
				"output": []map[string]any{{
					"type": "message",
					"content": []map[string]any{{
						"type": "output_text",
						"text": "not-json-at-all",
					}},
				}},
			})
		}
	}))
	defer srv.Close()

	azureTarget := DialectTarget{
		Provider:          "azure",
		ModelID:           "gpt-day0-responses-2027",
		ProviderBindingID: "az-resp-deploy-2027",
		Endpoint:          srv.URL,
		APIKey:            "azure-secret-key-999",
		Quirks: &DialectQuirks{
			Flags: map[string]bool{QuirkFlagForceStreamOnWire: true},
		},
	}

	media := captureCloudTestMedia(t, dialect, azureTarget.Quirks, map[string]cloudTestArtifact{
		"r-img": {id: "r-img", mime: "image/png", data: imgBytes},
		"r-aud": {id: "r-aud", mime: "audio/wav", data: wavBytes},
		"r-pdf": {id: "r-pdf", mime: "application/pdf", data: pdfBytes},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, ArtifactID: "r-img"},
		{Role: mediacustody.RoleReference, ArtifactID: "r-aud"},
		{Role: mediacustody.RoleReference, ArtifactID: "r-pdf", Attributes: map[string]string{"filename": "spec.pdf"}},
		{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindDocument, RemoteURL: "https://docs.example.com/manual.pdf"},
	})

	addTool := TextToolDefinition{
		Name:                 "add",
		Description:          "Add two integers",
		ParametersJSONSchema: json.RawMessage(`{"type":"object","properties":{"a":{"type":"integer"},"b":{"type":"integer"}},"required":["a","b"]}`),
		Strict:               true,
	}

	// Call 1: Streaming with multimodal + tools + reasoning + Azure api-key + ProviderBindingID.
	var (
		gotReasoning strings.Builder
		gotCall      TextToolCall
		gotFinish    runtimev1.FinishReason
		gotUsage     *runtimev1.UsageStats
	)
	err := dialect.GenerateStream(cloudLoopbackCtx(), azureTarget, &TextRequest{
		SystemPrompt: "Be exact.",
		Messages: []TextMessage{{
			Role: TextMessageRoleUser,
			Parts: []TextContentPart{
				{Kind: TextContentPartKindText, Text: "Compute 20+22 using the attachments."},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 0},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 1},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 2},
				{Kind: TextContentPartKindMediaRef, MediaRole: mediacustody.RoleReference, MediaOrdinal: 3},
			},
		}},
		Tools:      []TextToolDefinition{addTool},
		ToolChoice: &TextToolChoice{Mode: "required"},
		Reasoning:  &TextReasoningOptions{Mode: "on", Effort: "high", IncludeSummary: true},
	}, media, TextStreamEmitterFunc(func(d TextStreamDelta) error {
		gotReasoning.WriteString(d.ReasoningDelta)
		if d.ToolCallID != "" {
			gotCall.ID = d.ToolCallID
		}
		if d.ToolCallName != "" {
			gotCall.Name = d.ToolCallName
		}
		gotCall.ArgumentsJSON += d.ToolCallArgumentsDelta
		if d.FinishReason != runtimev1.FinishReason_FINISH_REASON_UNSPECIFIED {
			gotFinish = d.FinishReason
		}
		if d.Usage != nil {
			gotUsage = d.Usage
		}
		return nil
	}))
	if err != nil {
		t.Fatalf("Responses GenerateStream failed: %v", err)
	}
	if capturedPaths[0] != "/openai/v1/responses" {
		t.Fatalf("azure path = %q, want /openai/v1/responses", capturedPaths[0])
	}
	if capturedAPIKeys[0] != "azure-secret-key-999" || capturedAuths[0] != "" {
		t.Fatalf("azure auth mismatch: api-key=%q Authorization=%q", capturedAPIKeys[0], capturedAuths[0])
	}
	if capturedBodies[0]["model"] != "az-resp-deploy-2027" {
		t.Fatalf("wire model = %v, want az-resp-deploy-2027", capturedBodies[0]["model"])
	}
	if gotReasoning.String() != "Computing via tool." || gotCall.ID != "call_calc_1" || gotCall.Name != "add" || gotCall.ArgumentsJSON != `{"a":20,"b":22}` {
		t.Fatalf("unexpected streamed response: reasoning=%q call=%+v", gotReasoning.String(), gotCall)
	}
	if gotFinish != runtimev1.FinishReason_FINISH_REASON_TOOL_CALL || gotUsage == nil || gotUsage.GetReasoningOutputTokens() != 10 {
		t.Fatalf("unexpected finish/usage: %v / %+v", gotFinish, gotUsage)
	}
	// Verify multimodal input_image, input_audio, input_file (artifact), input_file (https file_url).
	inItems := capturedBodies[0]["input"].([]any)[0].(map[string]any)["content"].([]any)
	if len(inItems) != 5 ||
		inItems[1].(map[string]any)["type"] != "input_image" ||
		inItems[2].(map[string]any)["type"] != "input_audio" ||
		inItems[3].(map[string]any)["type"] != "input_file" ||
		inItems[4].(map[string]any)["file_url"] != "https://docs.example.com/manual.pdf" {
		t.Fatalf("unexpected Responses multimodal input items: %+v", inItems)
	}

	// Call 2: ForceStreamOnWire on GenerateSync with multi-turn replay + strict JSON Schema.
	turn2Req := &TextRequest{
		Messages: []TextMessage{
			{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "20+22"}}},
			{
				Role: TextMessageRoleAssistant,
				Parts: []TextContentPart{
					{Kind: TextContentPartKindReasoning, Reasoning: &TextReasoningBlock{Text: "Computing via tool.", RedactedData: "enc_blob_1"}},
					{Kind: TextContentPartKindToolCall, ToolCall: &gotCall},
				},
			},
			{
				Role: TextMessageRoleTool,
				Parts: []TextContentPart{
					{Kind: TextContentPartKindToolResult, ToolResult: &TextToolResult{ToolCallID: "call_calc_1", Name: "add", Content: `{"sum":42}`}},
				},
			},
		},
		StructuredOutput: &TextStructuredOutput{
			Mode:       "json_schema",
			SchemaName: "math_answer",
			JSONSchema: schemaJSON,
			Strict:     true,
		},
	}
	syncResp, err := dialect.GenerateSync(cloudLoopbackCtx(), azureTarget, turn2Req, nil)
	if err != nil {
		t.Fatalf("ForceStreamOnWire GenerateSync failed: %v", err)
	}
	if capturedBodies[1]["stream"] != true {
		t.Fatalf("expected ForceStreamOnWire to set stream=true on GenerateSync, got %v", capturedBodies[1]["stream"])
	}
	if syncResp.Text != `{"answer":42}` || syncResp.ProviderResponseID != "resp_az_2" || syncResp.FinishReason != runtimev1.FinishReason_FINISH_REASON_STOP {
		t.Fatalf("unexpected ForceStreamOnWire response: %+v", syncResp)
	}

	// Call 3: Schema violation on streaming MUST fail with REJECTION_LAYER_WIRE_DECODE.
	err = dialect.GenerateStream(cloudLoopbackCtx(), azureTarget, turn2Req, nil, TextStreamEmitterFunc(func(TextStreamDelta) error { return nil }))
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "structured_output")

	// Call 4: Malformed JSON on non-stream GenerateSync MUST fail with REJECTION_LAYER_WIRE_DECODE.
	nonStreamTarget := azureTarget
	nonStreamTarget.Quirks = nil
	_, err = dialect.GenerateSync(cloudLoopbackCtx(), nonStreamTarget, turn2Req, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.WireDecode, "structured_output")

	// Pre-send surface rejections on Responses (stop, seed, reasoning.budget_tokens).
	_, err = dialect.GenerateSync(cloudLoopbackCtx(), nonStreamTarget, &TextRequest{
		Stop:     []string{"END"},
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "stop")

	seed := int64(42)
	_, err = dialect.GenerateSync(cloudLoopbackCtx(), nonStreamTarget, &TextRequest{
		Seed:     &seed,
		Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "hi"}}}},
	}, nil)
	assertDiagnosticLayer(t, err, aidiagnostic.DialectSurface, "seed")
}

// ---------------------------------------------------------------------------
// 8. Upstream 400 / 429 Sanitized ExecutionDiagnostic (<=256B, Secrets Stripped)
// ---------------------------------------------------------------------------

func TestCloudDialectsSanitizedUpstreamHTTPErrors(t *testing.T) {
	reg := NewDialectRegistry()
	if err := RegisterCloudDialects(reg); err != nil {
		t.Fatalf("register: %v", err)
	}

	longSecretMsg := "Bad request with key sk-proj-supersecret9876543210 and signed URL https://cdn.example.com/obj?sig=secretvalue&token=tok123 from /Users/alice/private/key.pem " + strings.Repeat("details ", 40)

	makeErrorServer := func(status int, code string, msg string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"code":    code,
					"message": msg,
				},
			})
		}))
	}

	srv400 := makeErrorServer(http.StatusBadRequest, "invalid_request_error", longSecretMsg)
	defer srv400.Close()
	srv429 := makeErrorServer(http.StatusTooManyRequests, "rate_limit_exceeded", "Rate limit exceeded for sk-proj-supersecret9876543210; retry later")
	defer srv429.Close()

	invoke := func(t *testing.T, dialectID string, endpoint string) error {
		t.Helper()
		ctx := cloudLoopbackCtx()
		target := DialectTarget{
			Provider: "openai_compatible",
			ModelID:  "day0-error-test-model",
			Endpoint: endpoint,
			APIKey:   "sk-proj-supersecret9876543210",
		}
		switch dialectID {
		case DialectOpenAIImages, DialectOpenAIImagesJSON, DialectGeminiImages:
			d, err := reg.ResolveImage(dialectID)
			if err != nil {
				t.Fatalf("ResolveImage(%s): %v", dialectID, err)
			}
			_, err = d.GenerateImage(ctx, target, &ImageRequest{Prompt: "test"}, nil)
			return err
		case DialectOpenAIChatCompletions, DialectOpenAIResponses:
			d, err := reg.ResolveText(dialectID)
			if err != nil {
				t.Fatalf("ResolveText(%s): %v", dialectID, err)
			}
			_, err = d.GenerateSync(ctx, target, &TextRequest{
				Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "test"}}}},
			}, nil)
			return err
		default:
			t.Fatalf("unexpected dialect %s", dialectID)
			return nil
		}
	}

	allIDs := []string{
		DialectOpenAIImages,
		DialectOpenAIImagesJSON,
		DialectGeminiImages,
		DialectOpenAIChatCompletions,
		DialectOpenAIResponses,
	}

	for _, id := range allIDs {
		t.Run(id+"/HTTP400", func(t *testing.T) {
			err := invoke(t, id, srv400.URL)
			diagErr := requireDiagnosticLayer(t, err, aidiagnostic.UpstreamOrEngine, "")
			if diagErr.Diagnostic.Dialect != id {
				t.Fatalf("dialect = %q, want %q", diagErr.Diagnostic.Dialect, id)
			}
			if diagErr.Diagnostic.UpstreamStatus == nil || *diagErr.Diagnostic.UpstreamStatus != http.StatusBadRequest {
				t.Fatalf("upstream_status = %v, want 400", diagErr.Diagnostic.UpstreamStatus)
			}
			if diagErr.Diagnostic.Retryable {
				t.Fatal("HTTP 400 must be non-retryable")
			}
			msg := diagErr.Diagnostic.UpstreamMessage
			if msg == "" || len(msg) > aidiagnostic.MaxUpstreamMessageBytes || !utf8.ValidString(msg) {
				t.Fatalf("invalid sanitized UpstreamMessage (len=%d): %q", len(msg), msg)
			}
			for _, secret := range []string{"sk-proj-supersecret9876543210", "sig=secretvalue", "/Users/alice/private/key.pem"} {
				if strings.Contains(msg, secret) {
					t.Fatalf("UpstreamMessage leaked %q: %q", secret, msg)
				}
			}
		})

		t.Run(id+"/HTTP429", func(t *testing.T) {
			err := invoke(t, id, srv429.URL)
			diagErr := requireDiagnosticLayer(t, err, aidiagnostic.UpstreamOrEngine, "")
			if diagErr.Diagnostic.Dialect != id {
				t.Fatalf("dialect = %q, want %q", diagErr.Diagnostic.Dialect, id)
			}
			if diagErr.Diagnostic.UpstreamStatus == nil || *diagErr.Diagnostic.UpstreamStatus != http.StatusTooManyRequests {
				t.Fatalf("upstream_status = %v, want 429", diagErr.Diagnostic.UpstreamStatus)
			}
			if !diagErr.Diagnostic.Retryable {
				t.Fatal("HTTP 429 must be retryable")
			}
			if diagErr.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
				t.Fatalf("reason_code = %v, want AI_PROVIDER_RATE_LIMITED", diagErr.ReasonCode)
			}
			if strings.Contains(diagErr.Diagnostic.UpstreamMessage, "sk-proj-supersecret9876543210") {
				t.Fatalf("429 UpstreamMessage leaked secret: %q", diagErr.Diagnostic.UpstreamMessage)
			}
		})
	}
}

func TestOpenAITextUnsupportedParameterAcrossTransports(t *testing.T) {
	const rejection = `{"code":"unsupported_parameter","param":"top_p","message":"Rejected control sk-proj-supersecret9876543210"}`
	const envelope = `{"error":` + rejection + `}`
	responses, chat := NewOpenAIResponsesDialect(), NewOpenAIChatCompletionsDialect()
	for _, tc := range []struct {
		name    string
		dialect TextDialect
		status  int
		stream  bool
		body    string
	}{
		{"responses-http", responses, 400, false, envelope},
		{"responses-http-stream", responses, 422, true, envelope},
		{"responses-json", responses, 200, false, envelope},
		{"responses-sse-error", responses, 200, true, `data: {"type":"error",` + rejection[1:]},
		{"responses-sse-failed", responses, 200, false, `data: {"type":"response.failed","response":` + envelope + `}`},
		{"chat-http", chat, 422, false, envelope},
		{"chat-json", chat, 200, false, envelope},
		{"chat-sse", chat, 200, true, "data: " + envelope},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var body map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || string(body["top_p"]) != "0.95" || body["temperature"] != nil {
					t.Errorf("unexpected sampling fields: top_p=%s temperature=%s err=%v", body["top_p"], body["temperature"], err)
				}
				w.Header().Set("Content-Type", "application/json")
				if strings.HasPrefix(tc.body, "data:") {
					w.Header().Set("Content-Type", "text/event-stream")
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body+"\n\n")
			}))
			defer server.Close()
			target := DialectTarget{Provider: "openai_compatible", Endpoint: server.URL, ModelID: "test", APIKey: "test"}
			req := &TextRequest{
				Messages: []TextMessage{{Role: TextMessageRoleUser, Parts: []TextContentPart{{Kind: TextContentPartKindText, Text: "test"}}}},
				TopP:     new(float32(0.95)),
			}
			var err error
			if tc.stream {
				err = tc.dialect.GenerateStream(cloudLoopbackCtx(), target, req, nil, TextStreamEmitterFunc(func(TextStreamDelta) error {
					t.Error("emitted output on rejection")
					return nil
				}))
			} else {
				_, err = tc.dialect.GenerateSync(cloudLoopbackCtx(), target, req, nil)
			}
			e := requireDiagnosticLayer(t, err, aidiagnostic.UpstreamOrEngine, "top_p")
			d := e.Diagnostic
			if calls.Load() != 1 || e.ReasonCode != runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED || e.ActionHint == "" ||
				d.Retryable || d.Dialect != tc.dialect.ID() || d.UpstreamCode != "unsupported_parameter" {
				t.Fatalf("calls=%d error=%v diagnostic=%+v", calls.Load(), e, d)
			}
			if tc.status == 200 && d.UpstreamStatus != nil || tc.status != 200 && (d.UpstreamStatus == nil || *d.UpstreamStatus != int32(tc.status)) {
				t.Fatalf("wrong status for HTTP %d: %v", tc.status, d.UpstreamStatus)
			}
			if !strings.Contains(d.UpstreamMessage, "Rejected control") || strings.Contains(d.UpstreamMessage, "supersecret") {
				t.Fatalf("expected sanitized diagnostic: %q", d.UpstreamMessage)
			}
		})
	}
}

func TestOpenAITextParameterClassificationRequiresStructuredEvidence(t *testing.T) {
	const rejected = `{"error":{"code":"unsupported_parameter","param":"temperature"}}`
	for _, d := range []TextDialect{NewOpenAIResponsesDialect(), NewOpenAIChatCompletionsDialect()} {
		for _, tc := range []struct {
			status int
			body   string
			reason runtimev1.ReasonCode
			field  string
		}{
			{400, rejected, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "temperature"},
			{400, `{"error":{"code":"unsupported_parameter","param":"max_output_tokens"}}`, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "max_tokens"},
			{400, `{"error":{"code":"unsupported_parameter","param":"response_format"}}`, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "structured_output"},
			{400, `{"error":{"code":"unsupported_parameter","param":"reasoning_effort"}}`, runtimev1.ReasonCode_AI_TEXT_BEHAVIOR_UNSUPPORTED, "reasoning.effort"},
			{400, `{"error":{"code":"invalid_request_error","param":"temperature","message":"Unsupported parameter: temperature"}}`, runtimev1.ReasonCode_AI_INPUT_INVALID, ""},
			{400, `{"error":{"code":"unsupported_parameter","param":"private-user-text"}}`, runtimev1.ReasonCode_AI_INPUT_INVALID, ""},
			{400, `{"error":{"code":"unsupported_parameter","param":["temperature"]}}`, runtimev1.ReasonCode_AI_INPUT_INVALID, ""},
			{422, `{"error":{"code":"unsupported_value","param":"temperature"}}`, runtimev1.ReasonCode_AI_INPUT_INVALID, ""},
			{400, `{"error":{"code":"invalid_parameter_error","message":"Unknown format of response_format. Invalid JSON schema."}}`, runtimev1.ReasonCode_AI_INPUT_INVALID, ""},
			{400, `{"error":{"code":"invalid_parameter_error","message":"The request must contain JSON to use response_format."}}`, runtimev1.ReasonCode_AI_INPUT_INVALID, ""},
			{400, `{"error":{"code":"unsupported_parameter","param":"temperature","message":"Blocked by safety filter"}}`, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED, ""},
			{401, rejected, runtimev1.ReasonCode_AI_PROVIDER_AUTH_FAILED, ""},
			{429, rejected, runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED, ""},
			{503, rejected, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE, ""},
		} {
			got := d.NormalizeError(tc.status, []byte(tc.body), nil)
			if got.ReasonCode != tc.reason || got.Diagnostic.Field != tc.field {
				t.Errorf("%s %d %s: got %v", d.ID(), tc.status, tc.body, got)
			}
		}
	}
}

func TestOpenAITextAbortedJSONGenerationIsAnUpstreamOutputFailure(t *testing.T) {
	const message = "Model output became abnormal while generating a JSON response for response_format. The generation was aborted because the partial output may be incomplete or invalid JSON."
	const body = `{"error":{"code":"invalid_parameter_error","message":"` + message + `"}}`
	d := NewOpenAIChatCompletionsDialect()
	got := d.NormalizeError(http.StatusBadRequest, []byte(body), nil)
	if got.ReasonCode != runtimev1.ReasonCode_AI_OUTPUT_INVALID || got.Diagnostic.Layer != aidiagnostic.UpstreamOrEngine ||
		got.Diagnostic.Field != "structured_output" || got.Diagnostic.Retryable || got.Diagnostic.UpstreamCode != "invalid_parameter_error" ||
		got.Diagnostic.UpstreamStatus == nil || *got.Diagnostic.UpstreamStatus != 400 {
		t.Fatalf("generation failure lost its origin: %v %+v", got, got.Diagnostic)
	}
	for _, raw := range []string{
		strings.Replace(body, "invalid_parameter_error", "invalid_request_error", 1),
		strings.Replace(body, message, "Invalid schema. Example: "+message, 1),
		strings.Replace(body, "The generation was aborted", "The request was rejected", 1),
	} {
		if err := d.NormalizeError(400, []byte(raw), nil); err.ReasonCode != runtimev1.ReasonCode_AI_INPUT_INVALID {
			t.Errorf("ambiguous request became an output error: %v", err)
		}
	}
}

func TestOpenAITextEmbeddedParameterFailureWithoutKnownControlDoesNotAdviseRetry(t *testing.T) {
	for _, code := range []string{"unsupported_parameter", "unsupported_value", "invalid_parameter_error"} {
		body := []byte(`{"error":{"code":"` + code + `","param":"unknown"}}`)
		_, err := NewOpenAIChatCompletionsDialect().decodeSyncResponse(body, &TextRequest{}, nil)
		got := requireDiagnosticLayer(t, err, aidiagnostic.UpstreamOrEngine, "")
		if got.ReasonCode != runtimev1.ReasonCode_AI_INPUT_INVALID || got.Diagnostic.Retryable ||
			got.Diagnostic.UpstreamStatus != nil || got.Diagnostic.Field != "" {
			t.Fatalf("unexpected embedded %s diagnostic: %v %+v", code, got, got.Diagnostic)
		}
	}
}

func TestOpenAITextEmbeddedFailurePreservesContentFilter(t *testing.T) {
	body := []byte(`{"error":{"code":"invalid_parameter_error","message":"Blocked by safety filter"}}`)
	_, err := NewOpenAIChatCompletionsDialect().decodeSyncResponse(body, &TextRequest{}, nil)
	got := requireDiagnosticLayer(t, err, aidiagnostic.UpstreamOrEngine, "")
	if got.ReasonCode != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED || got.Diagnostic.Retryable {
		t.Fatalf("lost content filter: %v", got)
	}
}

// ---------------------------------------------------------------------------
// Test helper utilities
// ---------------------------------------------------------------------------

type cloudStaticResolvedMedia struct {
	inputs []mediacustody.CapturedInput
	blobs  map[string][]byte
}

func (m *cloudStaticResolvedMedia) ByRole(role mediacustody.Role) []mediacustody.CapturedInput {
	var out []mediacustody.CapturedInput
	for _, in := range m.inputs {
		if in.Role == role {
			out = append(out, in.Clone())
		}
	}
	return out
}

func (m *cloudStaticResolvedMedia) Open(_ context.Context, input mediacustody.CapturedInput) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(m.blobs[input.ArtifactID])), nil
}

func (m *cloudStaticResolvedMedia) Bytes(_ context.Context, input mediacustody.CapturedInput) ([]byte, error) {
	return append([]byte(nil), m.blobs[input.ArtifactID]...), nil
}

func (m *cloudStaticResolvedMedia) BorrowFile(_ context.Context, _ mediacustody.CapturedInput) (string, func(), error) {
	return "", func() {}, nil
}

func (m *cloudStaticResolvedMedia) Close() error { return nil }

func assertDiagnosticLayer(t *testing.T, err error, wantLayer aidiagnostic.RejectionLayer, wantField string) {
	t.Helper()
	_ = requireDiagnosticLayer(t, err, wantLayer, wantField)
}

func requireDiagnosticLayer(t *testing.T, err error, wantLayer aidiagnostic.RejectionLayer, wantField string) *aidiagnostic.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected *aidiagnostic.Error (layer=%q, field=%q), got nil", wantLayer, wantField)
	}
	diagErr, ok := aidiagnostic.FromError(err)
	if !ok {
		t.Fatalf("expected *aidiagnostic.Error, got %T: %v", err, err)
	}
	if diagErr.Diagnostic.Layer != wantLayer {
		t.Fatalf("diagnostic layer = %q, want %q (err=%v)", diagErr.Diagnostic.Layer, wantLayer, err)
	}
	if wantField != "" && diagErr.Diagnostic.Field != wantField {
		t.Fatalf("diagnostic field = %q, want %q (err=%v)", diagErr.Diagnostic.Field, wantField, err)
	}
	return diagErr
}
