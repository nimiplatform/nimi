package nimillm

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image/color"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

// ---------------------------------------------------------------------------
// Synthetic container fixture helpers for Cloud Visual tests
// ---------------------------------------------------------------------------

func makeCloudVisualTestMP4() []byte {
	return makeMinimalTestMP4(640, 480, "vide", false)
}

func makeCloudVisualTestSPZ(t *testing.T) []byte {
	t.Helper()
	// Valid SPZ v2: 16-byte header + 1 point * (9 pos + 1 alpha + 3 color + 3 scale + 3 rot + 0 sh) = 35 bytes.
	var raw bytes.Buffer
	var hdr [16]byte
	binary.LittleEndian.PutUint32(hdr[0:4], 0x5053474e) // "NGSP"
	binary.LittleEndian.PutUint32(hdr[4:8], 2)          // version 2
	binary.LittleEndian.PutUint32(hdr[8:12], 1)         // 1 point
	hdr[12] = 0                                         // shDegree = 0
	hdr[13] = 12                                        // fractionalBits = 12
	hdr[14] = 0                                         // flags
	hdr[15] = 0                                         // reserved
	raw.Write(hdr[:])
	raw.Write(make([]byte, 19))

	var gzBuf bytes.Buffer
	gz := gzip.NewWriter(&gzBuf)
	if _, err := gz.Write(raw.Bytes()); err != nil {
		t.Fatalf("gzip SPZ write: %v", err)
	}
	if err := gz.Close(); err != nil {
		t.Fatalf("gzip SPZ close: %v", err)
	}
	return gzBuf.Bytes()
}

func cloudVisualTestDialects() []BaseDialect {
	return []BaseDialect{
		// 1. DashScope async image (1)
		NewDashScopeImagesDialect(),
		// 2. Sync image providers (6)
		NewOpenAIChatImagesDialect(),
		NewOpenRouterImagesDialect(),
		NewXAIImagesDialect(),
		NewIdeogramImagesDialect(),
		NewStabilityImagesDialect(),
		NewMiniMaxImagesDialect(),
		// 3. Shared async image/video and request variants
		NewFluxAsyncImageDialect(),
		NewFluxAsyncVideoDialect(),
		&FluxAsyncVideoDialect{referenceVideo: true},
		NewLumaAgentsImageDialect(),
		NewLumaAgentsVideoDialect(),
		NewKlingAsyncImageDialect(),
		&KlingAsyncImageDialect{omni: true},
		NewKlingAsyncVideoDialect(),
		// 4. Dedicated video dialects (4)
		NewOpenAIVideoCompatDialect(),
		NewDashScopeVideoDialect(),
		NewVolcengineArkVideoDialect(),
		NewGeminiOmniVideoDialect(),
		// 5. Video provider dialects (7)
		NewMiniMaxVideoDialect(),
		NewRunwayVideoDialect(),
		NewPikaVideoDialect(),
		NewXAIVideoDialect(),
		NewTogetherVideoDialect(),
		NewOpenRouterVideoDialect(),
		NewGLMAsyncVideoDialect(),
		// 6. World dialects (2)
		NewWorldLabsWorldsDialect(),
		NewSpAItialWorldsDialect(),
	}
}

func registerCloudVisualTestDialects(t *testing.T) *DialectRegistry {
	t.Helper()
	reg := NewDialectRegistry()
	for _, d := range cloudVisualTestDialects() {
		if err := reg.Register(d); err != nil {
			t.Fatalf("register (%s, %s): %v", d.ID(), d.Capability(), err)
		}
	}
	return reg
}

// ---------------------------------------------------------------------------
// 1. Registration + D-05 WireSurface / CustodyBudget Parity
// ---------------------------------------------------------------------------

func TestCloudVisualRegistryAndSurfaceParity(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)

	imgList := reg.ListByCapability(aicapabilities.ImageGenerate)
	vidList := reg.ListByCapability(aicapabilities.VideoGenerate)
	worldList := reg.ListByCapability(aicapabilities.WorldGenerate)

	if len(imgList) != 11 {
		t.Fatalf("image dialects count = %d, want 11 (%v)", len(imgList), reg.ListIDsByCapability(aicapabilities.ImageGenerate))
	}
	if len(vidList) != 15 {
		t.Fatalf("video dialects count = %d, want 15 (%v)", len(vidList), reg.ListIDsByCapability(aicapabilities.VideoGenerate))
	}
	if len(worldList) != 2 {
		t.Fatalf("world dialects count = %d, want 2 (%v)", len(worldList), reg.ListIDsByCapability(aicapabilities.WorldGenerate))
	}

	quirkVariants := []*DialectQuirks{
		nil,
		{Flags: map[string]bool{QuirkFlagAllowRemoteHTTPS: true}},
		{UseJSONEnvelope: true},
		{Flags: map[string]bool{"text2image": true, "minimax_v2": true}},
	}
	for _, d := range cloudVisualTestDialects() {
		for _, q := range quirkVariants {
			if err := d.Surface(q).ValidateAllowRemoteHTTPSParity(d.CustodyBudget(q)); err != nil {
				t.Fatalf("dialect (%s, %s) failed D-05 parity (quirks=%+v): %v", d.ID(), d.Capability(), q, err)
			}
		}
	}
}

// ---------------------------------------------------------------------------
// 2. All 6 Synchronous Image Provider Dialects
// ---------------------------------------------------------------------------

func TestCloudVisualImageProvidersSyncAll6(t *testing.T) {
	outPNG := makeCloudTestPNG(t, 8, 6, color.NRGBA{R: 20, G: 120, B: 220, A: 255})
	outJPG := makeCloudTestJPEG(t, 10, 8, color.RGBA{R: 200, G: 80, B: 40, A: 255})
	refPNG := makeCloudTestPNG(t, 4, 4, color.NRGBA{R: 255, G: 0, B: 0, A: 255})
	outPNGB64 := base64.StdEncoding.EncodeToString(outPNG)

	var cdnLeakedAuth atomic.Value
	cdnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cdnLeakedAuth.Store(r.Header.Get("Authorization") + "|" + r.Header.Get("Api-Key") + "|" + r.Header.Get("x-key"))
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(outJPG)
	}))
	defer cdnSrv.Close()

	var (
		seenModels     []string
		gotIdeogram    string
		gotXAIPath     string
		gotStabSeed    string
		stability402   atomic.Bool
		ideogramUnsafe atomic.Bool
	)
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/chat/completions"):
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModels = append(seenModels, fmt.Sprint(body["model"]))
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{
					"message": map[string]any{
						"images": []map[string]any{
							{"image_url": map[string]any{"url": "data:image/png;base64," + outPNGB64}},
						},
					},
				}},
				"usage": map[string]any{"prompt_tokens": 12, "completion_tokens": 34},
			})
		case r.URL.Path == "/v1/images":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModels = append(seenModels, fmt.Sprint(body["model"]))
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"b64_json": outPNGB64, "media_type": "image/png"},
				},
				"usage": map[string]any{"input_tokens": 20, "output_tokens": 40},
			})
		case r.URL.Path == "/v1/images/generations" || r.URL.Path == "/v1/images/edits":
			gotXAIPath = r.URL.Path
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModels = append(seenModels, fmt.Sprint(body["model"]))
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"url": cdnSrv.URL + "/xai-out.jpg"}},
				"usage": map[string]any{
					"input_tokens":      10,
					"output_tokens":     15,
					"cost_in_usd_ticks": 4200,
				},
			})
		case r.URL.Path == "/v2/image/generate/ideogram-day0-v9":
			gotIdeogram = r.Header.Get("Api-Key")
			_ = r.ParseMultipartForm(4 << 20)
			seenModels = append(seenModels, strings.TrimPrefix(r.URL.Path, "/v2/image/generate/"))
			if r.FormValue("model") != "" {
				t.Error("model belongs in the request path")
			}
			if r.FormValue("prompt") == "poster" {
				if r.FormValue("size") != "" || r.FormValue("quality") != "high" || r.FormValue("background") != "opaque" || len(r.MultipartForm.File["images"]) != 2 || len(r.MultipartForm.File["mask"]) != 1 {
					t.Errorf("unexpected Ideogram edit fields: %+v", r.MultipartForm)
				}
			}
			w.Header().Set("Content-Type", "application/json")
			safe := !ideogramUnsafe.Load()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{{"url": cdnSrv.URL + "/ideo-out.jpg", "is_image_safe": safe}},
			})
		case r.URL.Path == "/v2beta/stable-image/generate/sd3":
			if stability402.Load() {
				w.WriteHeader(http.StatusPaymentRequired)
				_, _ = w.Write([]byte(`{"message":"insufficient credits"}`))
				return
			}
			_ = r.ParseMultipartForm(4 << 20)
			seenModels = append(seenModels, r.FormValue("model"))
			gotStabSeed = r.FormValue("seed")
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("finish-reason", "SUCCESS")
			w.Header().Set("seed", gotStabSeed)
			_, _ = w.Write(outPNG)
		case r.URL.Path == "/v1/image_generation":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenModels = append(seenModels, fmt.Sprint(body["model"]))
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":        "mm-trace-1",
				"base_resp": map[string]any{"status_code": 0, "status_msg": "success"},
				"data":      map[string]any{"image_urls": []string{cdnSrv.URL + "/mm-out.jpg"}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer apiSrv.Close()

	ctx := cloudLoopbackCtx()

	// 1. openai.chat_images
	chatImg := NewOpenAIChatImagesDialect()
	chatMedia := captureCloudTestMedia(t, chatImg, nil, map[string]cloudTestArtifact{
		"ref-1": {id: "ref-1", mime: "image/png", data: refPNG},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleReference, ArtifactID: "ref-1"},
		{Role: mediacustody.RoleReference, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://cdn.example.com/pose.png"},
	})
	res, err := chatImg.GenerateImage(ctx, DialectTarget{Provider: "kimi", ModelID: "kimi-day0-img-2027", Endpoint: apiSrv.URL, APIKey: "sk-kimi"}, &ImageRequest{Prompt: "neon skyline"}, chatMedia)
	if err != nil || len(res.Artifacts) != 1 || res.Usage.GetInputTokens() != 12 {
		t.Fatalf("openai.chat_images failed: res=%+v err=%v", res, err)
	}

	// 2. openrouter.images
	orImg := NewOpenRouterImagesDialect()
	res, err = orImg.GenerateImage(ctx, DialectTarget{Provider: "openrouter", ModelID: "day0/unlisted-img", Endpoint: apiSrv.URL, APIKey: "sk-or"}, &ImageRequest{Prompt: "mountain lake", N: 1, Size: "1024x1024"}, nil)
	if err != nil || len(res.Artifacts) != 1 || res.Usage.GetOutputTokens() != 40 {
		t.Fatalf("openrouter.images failed: res=%+v err=%v", res, err)
	}

	// 3. xai.images (edit path + CDN zero auth leak)
	xaiImg := NewXAIImagesDialect()
	xaiMedia := captureCloudTestMedia(t, xaiImg, nil, map[string]cloudTestArtifact{
		"ref-1": {id: "ref-1", mime: "image/png", data: refPNG},
	}, []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, ArtifactID: "ref-1"}})
	res, err = xaiImg.GenerateImage(ctx, DialectTarget{Provider: "xai", ModelID: "grok-imagine-day0", Endpoint: apiSrv.URL, APIKey: "sk-xai-secret"}, &ImageRequest{Prompt: "stylize", N: 1}, xaiMedia)
	if err != nil || len(res.Artifacts) != 1 || gotXAIPath != "/v1/images/edits" {
		t.Fatalf("xai.images failed: path=%q res=%+v err=%v", gotXAIPath, res, err)
	}
	if got := cdnLeakedAuth.Load().(string); got != "||" {
		t.Fatalf("xai.images leaked credentials to CDN: %q", got)
	}

	// 4. ideogram.images (Api-Key auth + unsafe filter rejection + D-05 https_url rejection)
	ideoImg := NewIdeogramImagesDialect()
	ideoMedia := captureCloudTestMedia(t, ideoImg, nil, map[string]cloudTestArtifact{
		"source": {id: "source", mime: "image/png", data: refPNG},
		"ref":    {id: "ref", mime: "image/png", data: outPNG},
		"mask":   {id: "mask", mime: "image/png", data: refPNG},
	}, []mediacustody.CaptureInput{{Role: mediacustody.RoleReference, ArtifactID: "ref"}, {Role: mediacustody.RoleSource, ArtifactID: "source"}, {Role: mediacustody.RoleMask, ArtifactID: "mask"}})
	ideoTarget := DialectTarget{Provider: "ideogram", ModelID: "ideogram-day0-v9", Endpoint: apiSrv.URL, APIKey: "ideo-secret"}
	res, err = ideoImg.GenerateImage(ctx, ideoTarget, &ImageRequest{Prompt: "poster", Quality: "high", Background: "opaque"}, ideoMedia)
	if err != nil || len(res.Artifacts) != 1 || gotIdeogram != "ideo-secret" {
		t.Fatalf("ideogram.images failed: hdr=%q res=%+v err=%v", gotIdeogram, res, err)
	}
	ideogramUnsafe.Store(true)
	_, err = ideoImg.GenerateImage(ctx, DialectTarget{Provider: "ideogram", ModelID: "ideogram-day0-v9", Endpoint: apiSrv.URL, APIKey: "ideo-secret"}, &ImageRequest{Prompt: "blocked"}, nil)
	if diagErr, ok := aidiagnostic.FromError(err); !ok || diagErr.ReasonCode != runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED {
		t.Fatalf("ideogram.images unsafe should return AI_CONTENT_FILTER_BLOCKED, got %v", err)
	}
	ideogramUnsafe.Store(false)

	// 5. stability.images (binary response + seed header + 402 credits)
	stabImg := NewStabilityImagesDialect()
	seed := int64(777)
	res, err = stabImg.GenerateImage(ctx, DialectTarget{Provider: "stability", ModelID: "sd-day0-ultra", Endpoint: apiSrv.URL, APIKey: "sk-stab"}, &ImageRequest{Prompt: "castle", OutputFormat: "png", Seed: &seed}, nil)
	if err != nil || len(res.Artifacts) != 1 || res.Artifacts[0].GetSeed() != 777 {
		t.Fatalf("stability.images failed: res=%+v err=%v", res, err)
	}
	stability402.Store(true)
	_, err = stabImg.GenerateImage(ctx, DialectTarget{Provider: "stability", ModelID: "sd-day0-ultra", Endpoint: apiSrv.URL, APIKey: "sk-stab"}, &ImageRequest{Prompt: "castle"}, nil)
	if diagErr, ok := aidiagnostic.FromError(err); !ok || diagErr.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
		t.Fatalf("stability.images 402 should map to AI_PROVIDER_RATE_LIMITED, got %v", err)
	}
	stability402.Store(false)

	// 6. minimax.images
	mmImg := NewMiniMaxImagesDialect()
	res, err = mmImg.GenerateImage(ctx, DialectTarget{Provider: "minimax", ModelID: "minimax-img-day0", Endpoint: apiSrv.URL, APIKey: "sk-mm"}, &ImageRequest{Prompt: "garden", N: 1, Size: "1024x1024"}, nil)
	if err != nil || len(res.Artifacts) != 1 {
		t.Fatalf("minimax.images failed: res=%+v err=%v", res, err)
	}

	if len(seenModels) < 6 {
		t.Fatalf("expected all 6 sync image dialects to hit upstream with Day-0 models, got %v", seenModels)
	}
}

func TestIdeogramEditConstraintsBeforeDispatch(t *testing.T) {
	dialect := NewIdeogramImagesDialect()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("invalid Ideogram request reached the provider")
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	target := DialectTarget{Provider: "ideogram", ModelID: "ideogram-4-5", Endpoint: server.URL, APIKey: "test-key"}
	source := makeCloudTestPNG(t, 4, 4, color.NRGBA{A: 255})
	masked := func(width, references int) *mediacustody.CapturedSet {
		artifacts := map[string]cloudTestArtifact{
			"source": {id: "source", mime: "image/png", data: source},
			"mask":   {id: "mask", mime: "image/png", data: makeCloudTestPNG(t, width, 4, color.NRGBA{A: 255})},
		}
		inputs := []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, ArtifactID: "source"}, {Role: mediacustody.RoleMask, ArtifactID: "mask"}}
		for i := range references {
			id := fmt.Sprintf("ref-%d", i)
			artifacts[id] = cloudTestArtifact{id: id, mime: "image/png", data: source}
			inputs = append(inputs, mediacustody.CaptureInput{Role: mediacustody.RoleReference, ArtifactID: id})
		}
		return captureCloudTestMedia(t, dialect, nil, artifacts, inputs)
	}
	seed := int64(1 << 31)
	for _, tc := range []struct {
		name  string
		req   ImageRequest
		media mediacustody.ResolvedMedia
	}{
		{"masked size", ImageRequest{Size: "1024x1024"}, masked(4, 0)},
		{"mismatched mask", ImageRequest{}, masked(5, 0)},
		{"four extra references with mask", ImageRequest{}, masked(4, 4)},
		{"source size without image", ImageRequest{Size: "source"}, nil},
		{"edit quality without image", ImageRequest{Quality: "very_low"}, nil},
		{"seed out of range", ImageRequest{Seed: &seed}, nil},
		{"transparent JPEG", ImageRequest{Background: "transparent", OutputFormat: "jpeg"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.req.Prompt = "poster"
			_, err := dialect.GenerateImage(cloudLoopbackCtx(), target, &tc.req, tc.media)
			if diag, ok := aidiagnostic.FromError(err); !ok || (diag.ReasonCode != runtimev1.ReasonCode_AI_INPUT_INVALID && diag.ReasonCode != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED) {
				t.Fatalf("expected a pre-dispatch input or option error, got %v", err)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// 3. DashScope Async Image Dialect ("dashscope.images")
// ---------------------------------------------------------------------------

func TestCloudVisualDashScopeImageAsync(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)
	engine := NewAsyncTaskEngine(reg)
	outPNG := makeCloudTestPNG(t, 12, 10, color.NRGBA{R: 50, G: 200, B: 80, A: 255})

	var cdnAuth atomic.Value
	cdnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cdnAuth.Store(r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(outPNG)
	}))
	defer cdnSrv.Close()

	var (
		pollCount      atomic.Int32
		gotAsyncHeader string
		gotSize        string
	)
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/services/aigc/image-generation/generation":
			gotAsyncHeader = r.Header.Get("X-DashScope-Async")
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			gotSize = ValueAsString(MapField(body["parameters"], "size"))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"output": map[string]any{"task_id": "ds-img-task-01", "task_status": "PENDING"},
			})
		case "/api/v1/tasks/ds-img-task-01":
			if pollCount.Add(1) == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"output": map[string]any{"task_id": "ds-img-task-01", "task_status": "RUNNING"},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"output": map[string]any{
					"task_id":     "ds-img-task-01",
					"task_status": "SUCCEEDED",
					"results":     []map[string]any{{"url": cdnSrv.URL + "/ds.png"}},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer apiSrv.Close()

	dialect, err := reg.ResolveAsyncImage(DialectDashScopeImages)
	if err != nil {
		t.Fatalf("ResolveAsyncImage: %v", err)
	}
	target := DialectTarget{
		Provider:      "dashscope",
		ModelID:       "wan-day0-preview-2027",
		Endpoint:      apiSrv.URL + "/compatible-mode/v1",
		APIKey:        "sk-ds-secret",
		AllowLoopback: true,
	}
	receipt, err := dialect.SubmitImage(cloudLoopbackCtx(), target, &ImageRequest{Prompt: "ink painting", Size: "1024x768"}, nil)
	if err != nil {
		t.Fatalf("SubmitImage: %v", err)
	}
	if gotAsyncHeader != "enable" || gotSize != "1024*768" {
		t.Fatalf("unexpected dashscope submit header/size: async=%q size=%q", gotAsyncHeader, gotSize)
	}

	// Tampered receipt query path must fail ValidateReceipt before any I/O.
	badRec := receipt.Clone()
	badRec.QueryPathTemplate = "/api/v1/other/{task_id}"
	if err := engine.ValidateReceipt(target, badRec); !errors.Is(err, ErrReceiptPathInvalid) {
		t.Fatalf("tampered dashscope receipt = %v, want ErrReceiptPathInvalid", err)
	}

	// Poll RUNNING -> SUCCEEDED -> OpenArtifacts.
	state, _, err := engine.ObserveTask(cloudLoopbackCtx(), target, receipt)
	if err != nil || state != AsyncTaskStateRunning {
		t.Fatalf("first poll = (%q, %v), want running", state, err)
	}
	state, obs, err := engine.ObserveTask(cloudLoopbackCtx(), target, receipt)
	if err != nil || state != AsyncTaskStateSucceeded || len(obs.Artifacts) != 1 {
		t.Fatalf("second poll = (%q, %+v, %v)", state, obs, err)
	}
	bodies, err := engine.OpenArtifacts(cloudLoopbackCtx(), target, receipt, obs)
	if err != nil {
		t.Fatalf("OpenArtifacts: %v", err)
	}
	defer func() { _ = CloseMediaArtifactBodies(bodies) }()
	if !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outPNG) {
		t.Fatal("dashscope.images downloaded PNG bytes mismatch")
	}
	if got := cdnAuth.Load().(string); got != "" {
		t.Fatalf("dashscope.images leaked Authorization to CDN: %q", got)
	}
}

// ---------------------------------------------------------------------------
// 4. All 6 Shared Async Image/Video Dialects (flux.async, luma.agents, kling.async)
// ---------------------------------------------------------------------------

func TestCloudVisualSharedAsyncMediaAll6(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)
	engine := NewAsyncTaskEngine(reg)
	outPNG := makeCloudTestPNG(t, 6, 6, color.NRGBA{R: 15, G: 90, B: 180, A: 255})
	outMP4 := makeCloudVisualTestMP4()

	cdnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("x-key") != "" {
			http.Error(w, "leaked auth", http.StatusForbidden)
			return
		}
		if strings.HasSuffix(r.URL.Path, ".png") {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(outPNG)
		} else {
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(outMP4)
		}
	}))
	defer cdnSrv.Close()

	var srvURL string
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		// Flux Image & Video
		case r.URL.Path == "/v1/flux-day0-img" || r.URL.Path == "/v1/flux-3.1-image":
			if r.URL.Path == "/v1/flux-3.1-image" {
				var body struct {
					Images []string
					Mask   string
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Images) != 1 || body.Images[0] != "https://assets.example.test/base.png" || body.Mask != "https://assets.example.test/mask.png" {
					t.Errorf("masked FLUX edit: %+v, %v", body, err)
				}
			}
			if r.Header.Get("x-key") != "bfl-secret" {
				http.Error(w, "missing x-key", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":          "flux-img-1",
				"polling_url": srvURL + "/v1/get_result?id=flux-img-1",
			})
		case r.URL.Path == "/v1/flux-day0-vid" || r.URL.Path == "/v1/flux-day0-start":
			if r.URL.Path == "/v1/flux-day0-start" {
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["start_frame"] != "https://assets.example.test/first.png" || body["mode"] != nil || body["keyframes"] != nil || body["references"] != nil {
					t.Errorf("unexpected start frame request: %v, %v", body, err)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":          "flux-vid-1",
				"polling_url": srvURL + "/v1/get_result?id=flux-vid-1",
			})
		case r.URL.Path == "/v1/get_result":
			id := r.URL.Query().Get("id")
			sample := cdnSrv.URL + "/out.png"
			if strings.Contains(id, "vid") {
				sample = cdnSrv.URL + "/out.mp4"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     id,
				"status": "Ready",
				"result": map[string]any{"sample": sample},
			})

		// Luma Agents Image & Video
		case r.URL.Path == "/v1/generations" && r.Method == http.MethodPost:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			genType := ValueAsString(body["type"])
			id := "luma-img-1"
			if genType == "video" {
				id = "luma-vid-1"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    id,
				"model": body["model"],
				"type":  genType,
			})
		case r.URL.Path == "/v1/generations/luma-img-1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "luma-img-1",
				"type":   "image",
				"state":  "completed",
				"output": []map[string]any{{"type": "image", "url": cdnSrv.URL + "/luma.png"}},
			})
		case r.URL.Path == "/v1/generations/luma-vid-1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "luma-vid-1",
				"type":   "video",
				"state":  "completed",
				"output": []map[string]any{{"type": "video", "url": cdnSrv.URL + "/luma.mp4"}},
			})

		// Kling Async Image & Video
		case r.URL.Path == "/v1/images/generations":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": map[string]any{"task_id": "kling-img-1", "task_status": "submitted"},
			})
		case r.URL.Path == "/v1/images/generations/kling-img-1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": map[string]any{
					"task_id":     "kling-img-1",
					"task_status": "succeed",
					"task_result": map[string]any{"images": []map[string]any{{"url": cdnSrv.URL + "/kling.png"}}},
				},
			})
		case r.URL.Path == "/text-to-video/kling-day0-vid":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": map[string]any{"id": "kling-vid-1", "status": "submitted"},
			})
		case r.URL.Path == "/tasks" && r.URL.Query().Get("task_ids") == "kling-vid-1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": []map[string]any{{
					"id":      "kling-vid-1",
					"status":  "succeeded",
					"outputs": []map[string]any{{"type": "video", "url": cdnSrv.URL + "/kling.mp4"}},
				}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer apiSrv.Close()
	srvURL = apiSrv.URL

	ctx := cloudLoopbackCtx()
	runAsyncImage := func(dialectID, model, apiKey string) {
		t.Helper()
		d, err := reg.ResolveAsyncImage(dialectID)
		if err != nil {
			t.Fatalf("ResolveAsyncImage(%s): %v", dialectID, err)
		}
		target := DialectTarget{Provider: dialectID, ModelID: model, Endpoint: apiSrv.URL, APIKey: apiKey, AllowLoopback: true}
		rec, err := d.SubmitImage(ctx, target, &ImageRequest{Prompt: "forest", OutputFormat: "png"}, nil)
		if err != nil {
			t.Fatalf("%s SubmitImage: %v", dialectID, err)
		}
		state, obs, err := engine.ObserveTask(ctx, target, rec)
		if err != nil || state != AsyncTaskStateSucceeded {
			t.Fatalf("%s ObserveTask: state=%q err=%v", dialectID, state, err)
		}
		bodies, err := engine.OpenArtifacts(ctx, target, rec, obs)
		if err != nil {
			t.Fatalf("%s OpenArtifacts: %v", dialectID, err)
		}
		defer func() { _ = CloseMediaArtifactBodies(bodies) }()
		if !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outPNG) {
			t.Fatalf("%s image bytes mismatch", dialectID)
		}
	}
	runAsyncVideo := func(dialectID, model, apiKey string) {
		t.Helper()
		d, err := reg.ResolveVideo(dialectID)
		if err != nil {
			t.Fatalf("ResolveVideo(%s): %v", dialectID, err)
		}
		target := DialectTarget{Provider: dialectID, ModelID: model, Endpoint: apiSrv.URL, APIKey: apiKey, AllowLoopback: true}
		dur := int32(5)
		var media mediacustody.ResolvedMedia
		if dialectID == DialectFluxReferenceVideo {
			media = captureCloudTestMedia(t, d, nil, nil, []mediacustody.CaptureInput{{Role: mediacustody.RoleFirstFrame, MediaKind: mediacustody.MediaKindImage, RemoteURL: "https://assets.example.test/first.png"}})
		}
		rec, err := d.SubmitVideo(ctx, target, &VideoRequest{Prompt: "ocean waves", DurationSec: &dur}, media)
		if err != nil {
			t.Fatalf("%s SubmitVideo: %v", dialectID, err)
		}
		state, obs, err := engine.ObserveTask(ctx, target, rec)
		if err != nil || state != AsyncTaskStateSucceeded {
			t.Fatalf("%s ObserveTask: state=%q err=%v", dialectID, state, err)
		}
		bodies, err := engine.OpenArtifacts(ctx, target, rec, obs)
		if err != nil {
			t.Fatalf("%s OpenArtifacts: %v", dialectID, err)
		}
		defer func() { _ = CloseMediaArtifactBodies(bodies) }()
		if !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outMP4) {
			t.Fatalf("%s video bytes mismatch", dialectID)
		}
	}

	runAsyncImage(DialectFluxAsync, "flux-day0-img", "bfl-secret")
	t.Run("flux-mask", func(t *testing.T) {
		d := NewFluxAsyncImageDialect()
		media := captureCloudTestMedia(t, d, nil, nil, []mediacustody.CaptureInput{
			{Role: mediacustody.RoleSource, RemoteURL: "https://assets.example.test/base.png", MediaKind: mediacustody.MediaKindImage},
			{Role: mediacustody.RoleMask, RemoteURL: "https://assets.example.test/mask.png", MediaKind: mediacustody.MediaKindImage},
		})
		if _, err := d.SubmitImage(ctx, DialectTarget{Provider: "flux", ModelID: "flux-3.1-image", Endpoint: srvURL, APIKey: "bfl-secret", AllowLoopback: true}, &ImageRequest{Prompt: "edit"}, media); err != nil {
			t.Fatal(err)
		}
	})
	runAsyncVideo(DialectFluxAsync, "flux-day0-vid", "bfl-secret")
	runAsyncVideo(DialectFluxReferenceVideo, "flux-day0-start", "bfl-secret")
	runAsyncImage(DialectLumaAgents, "luma-day0-img", "luma-secret")
	runAsyncVideo(DialectLumaAgents, "luma-day0-vid", "luma-secret")
	runAsyncImage(DialectKlingAsync, "kling-day0-img", "kling-secret")
	runAsyncVideo(DialectKlingAsync, "kling-day0-vid", "kling-secret")
}

// ---------------------------------------------------------------------------
// 5. Dedicated Video Dialects (openai.video_compat, dashscope.video, volcengine.ark_video)
// ---------------------------------------------------------------------------

func TestCloudVisualDedicatedVideos(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)
	engine := NewAsyncTaskEngine(reg)
	outMP4 := makeCloudVisualTestMP4()
	outJPG := makeCloudTestJPEG(t, 8, 8, color.RGBA{R: 100, G: 150, B: 200, A: 255})

	cdnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			http.Error(w, "leaked auth", http.StatusForbidden)
			return
		}
		if strings.HasSuffix(r.URL.Path, ".jpg") {
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(outJPG)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(outMP4)
	}))
	defer cdnSrv.Close()

	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		// openai.video_compat (same-origin authenticated /content)
		case "/v1/videos":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "oai-vid-1", "status": "queued"})
		case "/v1/videos/oai-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "oai-vid-1", "status": "completed"})
		case "/v1/videos/oai-vid-1/content":
			if r.Header.Get("Authorization") != "Bearer sk-oai" {
				http.Error(w, "missing auth on same-origin content", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(outMP4)

		// dashscope.video
		case "/api/v1/services/aigc/video-generation/video-synthesis":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"output": map[string]any{"task_id": "ds-vid-1"}})
		case "/api/v1/tasks/ds-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"output": map[string]any{"task_id": "ds-vid-1", "task_status": "SUCCEEDED", "video_url": cdnSrv.URL + "/ds.mp4"},
			})

		// volcengine.ark_video (returns video + last_frame_url)
		case "/api/v3/contents/generations/tasks":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "ark-vid-1"})
		case "/api/v3/contents/generations/tasks/ark-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "ark-vid-1",
				"status": "succeeded",
				"content": map[string]any{
					"video_url":      cdnSrv.URL + "/ark.mp4",
					"last_frame_url": cdnSrv.URL + "/ark-last.jpg",
				},
				"usage": map[string]any{"completion_tokens": 500, "total_tokens": 500},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer apiSrv.Close()

	ctx := cloudLoopbackCtx()

	// 1. openai.video_compat
	oaiVid, _ := reg.ResolveVideo(DialectOpenAIVideoCompat)
	oaiTarget := DialectTarget{Provider: "openai", ModelID: "sora-day0-v9", Endpoint: apiSrv.URL, APIKey: "sk-oai", AllowLoopback: true}
	rec, err := oaiVid.SubmitVideo(ctx, oaiTarget, &VideoRequest{Prompt: "drone flyover"}, nil)
	if err != nil {
		t.Fatalf("openai.video_compat SubmitVideo: %v", err)
	}
	state, obs, err := engine.ObserveTask(ctx, oaiTarget, rec)
	if err != nil || state != AsyncTaskStateSucceeded {
		t.Fatalf("openai.video_compat ObserveTask: (%q, %v)", state, err)
	}
	bodies, err := engine.OpenArtifacts(ctx, oaiTarget, rec, obs)
	if err != nil || !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outMP4) {
		t.Fatalf("openai.video_compat OpenArtifacts failed: %v", err)
	}
	_ = CloseMediaArtifactBodies(bodies)

	// 2. dashscope.video
	dsVid, _ := reg.ResolveVideo(DialectDashScopeVideo)
	dsTarget := DialectTarget{Provider: "dashscope", ModelID: "wan-day0-vid", Endpoint: apiSrv.URL + "/compatible-mode/v1", APIKey: "sk-ds", AllowLoopback: true}
	rec, err = dsVid.SubmitVideo(ctx, dsTarget, &VideoRequest{Prompt: "bamboo forest"}, nil)
	if err != nil {
		t.Fatalf("dashscope.video SubmitVideo: %v", err)
	}
	state, obs, err = engine.ObserveTask(ctx, dsTarget, rec)
	if err != nil || state != AsyncTaskStateSucceeded {
		t.Fatalf("dashscope.video ObserveTask: (%q, %v)", state, err)
	}
	bodies, err = engine.OpenArtifacts(ctx, dsTarget, rec, obs)
	if err != nil || !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outMP4) {
		t.Fatalf("dashscope.video OpenArtifacts failed: %v", err)
	}
	_ = CloseMediaArtifactBodies(bodies)

	// 3. volcengine.ark_video (with /api/v3 prefix and dual video + last_frame artifacts)
	arkVid, _ := reg.ResolveVideo(DialectVolcengineArkVideo)
	arkTarget := DialectTarget{Provider: "volcengine", ModelID: "seedance-day0-9", Endpoint: apiSrv.URL + "/api/v3", APIKey: "sk-ark", AllowLoopback: true}
	rec, err = arkVid.SubmitVideo(ctx, arkTarget, &VideoRequest{Prompt: "train through snow", ReturnLastFrame: true}, nil)
	if err != nil {
		t.Fatalf("volcengine.ark_video SubmitVideo: %v", err)
	}
	state, obs, err = engine.ObserveTask(ctx, arkTarget, rec)
	if err != nil || state != AsyncTaskStateSucceeded || len(obs.Artifacts) != 2 || obs.Usage.GetOutputTokens() != 500 {
		t.Fatalf("volcengine.ark_video ObserveTask: state=%q obs=%+v err=%v", state, obs, err)
	}
	bodies, err = engine.OpenArtifacts(ctx, arkTarget, rec, obs)
	if err != nil {
		t.Fatalf("volcengine.ark_video OpenArtifacts: %v", err)
	}
	if !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outMP4) || !bytes.Equal(bodies[obs.Artifacts[1].GetArtifactId()].Bytes, outJPG) {
		t.Fatal("volcengine.ark_video artifact bytes mismatch")
	}
	_ = CloseMediaArtifactBodies(bodies)
}

// ---------------------------------------------------------------------------
// 6. Gemini Omni Video — Dynamic File Prefix Derivation & External Host Guard
// ---------------------------------------------------------------------------

func TestCloudVisualGeminiOmniVideoDynamicPrefix(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)
	engine := NewAsyncTaskEngine(reg)
	outMP4 := makeCloudVisualTestMP4()

	var (
		srvURL            string
		returnHardcoded   atomic.Bool
		pollCalls         atomic.Int32
		gotDownloadAPIKey string
	)
	gwSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/tenant-a/v1beta/interactions":
			w.Header().Set("Content-Type", "application/json")
			uri := srvURL + "/tenant-a/v1beta/files/gem_vid_01:download?alt=media"
			if returnHardcoded.Load() {
				uri = "https://generativelanguage.googleapis.com/v1beta/files/gem_vid_01:download?alt=media"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "inter-day0-1",
				"object": "interaction",
				"status": "completed",
				"model":  "gemini-veo-day0-2027",
				"steps": []map[string]any{{
					"type": "model_output",
					"content": []map[string]any{{
						"type":      "video",
						"mime_type": "video/mp4",
						"uri":       uri,
					}},
				}},
			})
		case "/tenant-a/v1beta/files/gem_vid_01":
			w.Header().Set("Content-Type", "application/json")
			if pollCalls.Add(1) == 1 {
				_ = json.NewEncoder(w).Encode(map[string]any{"name": "files/gem_vid_01", "state": "PROCESSING"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "files/gem_vid_01", "state": "ACTIVE", "mimeType": "video/mp4"})
		case "/tenant-a/v1beta/files/gem_vid_01:download":
			if r.URL.RawQuery != "alt=media" {
				http.Error(w, "bad query", http.StatusBadRequest)
				return
			}
			gotDownloadAPIKey = r.Header.Get("x-goog-api-key")
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(outMP4)
		default:
			http.NotFound(w, r)
		}
	}))
	defer gwSrv.Close()
	srvURL = gwSrv.URL

	ctx := cloudLoopbackCtx()
	dialect, _ := reg.ResolveVideo(DialectGeminiOmniVideo)
	target := DialectTarget{
		Provider:      "gemini",
		ModelID:       "gemini-veo-day0-2027",
		Endpoint:      gwSrv.URL + "/tenant-a/v1beta/openai",
		APIKey:        "AIza-gateway-key",
		AllowLoopback: true,
	}

	// Hardcoded generativelanguage.googleapis.com URL MUST be rejected on custom gateway!
	returnHardcoded.Store(true)
	if _, err := dialect.SubmitVideo(ctx, target, &VideoRequest{Prompt: "sunrise"}, nil); err == nil {
		t.Fatal("expected hardcoded generativelanguage.googleapis.com URL to be rejected on custom gateway")
	}
	returnHardcoded.Store(false)

	// Valid dynamically derived gateway URL succeeds end-to-end.
	rec, err := dialect.SubmitVideo(ctx, target, &VideoRequest{Prompt: "sunrise"}, nil)
	if err != nil {
		t.Fatalf("gemini.omni_video SubmitVideo: %v", err)
	}
	if rec.QueryPathTemplate != "/files/{task_id}" {
		t.Fatalf("QueryPathTemplate = %q, want /files/{task_id}", rec.QueryPathTemplate)
	}

	state, _, err := engine.ObserveTask(ctx, target, rec)
	if err != nil || state != AsyncTaskStateRunning {
		t.Fatalf("first ObserveTask = (%q, %v), want running", state, err)
	}
	state, obs, err := engine.ObserveTask(ctx, target, rec)
	if err != nil || state != AsyncTaskStateSucceeded {
		t.Fatalf("second ObserveTask = (%q, %v), want succeeded", state, err)
	}
	bodies, err := engine.OpenArtifacts(ctx, target, rec, obs)
	if err != nil {
		t.Fatalf("OpenArtifacts: %v", err)
	}
	defer func() { _ = CloseMediaArtifactBodies(bodies) }()
	if gotDownloadAPIKey != "AIza-gateway-key" {
		t.Fatalf("expected x-goog-api-key on derived download URL, got %q", gotDownloadAPIKey)
	}
	if !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outMP4) {
		t.Fatal("gemini.omni_video MP4 bytes mismatch")
	}
}

// ---------------------------------------------------------------------------
// 7. All 7 Video Provider Dialects
// ---------------------------------------------------------------------------

func TestCloudVisualVideoProvidersAll7(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)
	engine := NewAsyncTaskEngine(reg)
	outMP4 := makeCloudVisualTestMP4()

	cdnSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			http.Error(w, "leaked auth to cdn", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(outMP4)
	}))
	defer cdnSrv.Close()

	var gotRunwayVersion string
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		// 1. minimax.video v1
		case r.URL.Path == "/v1/video_generation":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "mm-vid-1"})
		case r.URL.Path == "/v1/query/video_generation" && r.URL.Query().Get("task_id") == "mm-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "mm-vid-1", "status": "Success", "file_id": "9007199254740999"})
		case r.URL.Path == "/v1/files/retrieve" && r.URL.Query().Get("file_id") == "9007199254740999":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"base_resp": map[string]any{"status_code": 0},
				"file":      map[string]any{"file_id": int64(9007199254740999), "download_url": cdnSrv.URL + "/mm.mp4"},
			})

		// 2. runway.video
		case r.URL.Path == "/v1/text_to_video":
			gotRunwayVersion = r.Header.Get("X-Runway-Version")
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "550e8400-e29b-41d4-a716-446655440000"})
		case r.URL.Path == "/v1/tasks/550e8400-e29b-41d4-a716-446655440000":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "550e8400-e29b-41d4-a716-446655440000",
				"status": "SUCCEEDED",
				"output": []string{cdnSrv.URL + "/runway.mp4"},
				"cost":   map[string]any{"credits": 25},
			})

		// 3. pika.video
		case r.URL.Path == "/v1/media/pika/day0-v9":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "pika-job-1", "status": "queued"})
		case r.URL.Path == "/v1/media/jobs/pika-job-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "pika-job-1",
				"status": "completed",
				"output": map[string]any{"media_type": "video", "video": map[string]any{"url": cdnSrv.URL + "/pika.mp4"}},
				"usage":  map[string]any{"input_tokens": 5, "output_tokens": 50},
			})

		// 4. xai.video
		case r.URL.Path == "/v1/videos/generations":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "xai-vid-1"})
		case r.URL.Path == "/v1/videos/xai-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": "done",
				"video":  map[string]any{"url": cdnSrv.URL + "/xai.mp4", "duration": 6, "respect_moderation": true},
			})

		// 5. together.video
		case r.URL.Path == "/v2/videos":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "tog-vid-1", "status": "in_progress"})
		case r.URL.Path == "/v2/videos/tog-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":      "tog-vid-1",
				"status":  "completed",
				"outputs": map[string]any{"video_url": cdnSrv.URL + "/together.mp4"},
			})

		// 6. openrouter.video (authenticated same-origin /content?index=0, never forwards auth to unsigned_urls!)
		case r.URL.Path == "/v1/videos":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "or-vid-1", "status": "pending"})
		case r.URL.Path == "/v1/videos/or-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":            "or-vid-1",
				"status":        "completed",
				"unsigned_urls": []string{"https://evil-untrusted.example/should-never-fetch.mp4"},
				"usage":         map[string]any{"cost": 0.25},
			})
		case r.URL.Path == "/v1/videos/or-vid-1/content" && r.URL.RawQuery == "index=0":
			if r.Header.Get("Authorization") != "Bearer sk-or-vid" {
				http.Error(w, "missing auth", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(outMP4)

		// 7. glm.async_video
		case r.URL.Path == "/api/paas/v4/videos/generations":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "glm-vid-1"})
		case r.URL.Path == "/api/paas/v4/async-result/glm-vid-1":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":           "glm-vid-1",
				"task_status":  "SUCCESS",
				"video_result": []map[string]any{{"url": cdnSrv.URL + "/glm.mp4"}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer apiSrv.Close()

	ctx := cloudLoopbackCtx()
	cases := []struct {
		dialectID string
		modelID   string
		apiKey    string
	}{
		{DialectMiniMaxVideo, "hailuo-day0-9", "sk-mm"},
		{DialectRunwayVideo, "gen-day0-9", "sk-rw"},
		{DialectPikaVideo, "pika/day0-v9", "sk-pika"},
		{DialectXAIVideo, "grok-video-day0", "sk-xai"},
		{DialectTogetherVideo, "together-vid-day0", "sk-tog"},
		{DialectOpenRouterVideo, "or/day0-video", "sk-or-vid"},
		{DialectGLMAsyncVideo, "cogvideo-day0", "sk-glm"},
	}

	for _, tc := range cases {
		t.Run(tc.dialectID, func(t *testing.T) {
			d, err := reg.ResolveVideo(tc.dialectID)
			if err != nil {
				t.Fatalf("ResolveVideo(%s): %v", tc.dialectID, err)
			}
			target := DialectTarget{
				Provider:      tc.dialectID,
				ModelID:       tc.modelID,
				Endpoint:      apiSrv.URL,
				APIKey:        tc.apiKey,
				AllowLoopback: true,
			}
			dur := int32(5)
			rec, err := d.SubmitVideo(ctx, target, &VideoRequest{Prompt: "cinematic dolly shot", DurationSec: &dur, Resolution: "1080p", AspectRatio: "16:9"}, nil)
			if err != nil {
				t.Fatalf("SubmitVideo: %v", err)
			}
			// Reject tampered receipt path on every video provider dialect!
			badRec := rec.Clone()
			badRec.QueryPathTemplate = "/v1/tampered/{task_id}"
			if err := engine.ValidateReceipt(target, badRec); !errors.Is(err, ErrReceiptPathInvalid) {
				t.Fatalf("tampered receipt = %v, want ErrReceiptPathInvalid", err)
			}

			state, obs, err := engine.ObserveTask(ctx, target, rec)
			if err != nil || state != AsyncTaskStateSucceeded {
				t.Fatalf("ObserveTask = (%q, %v), want succeeded", state, err)
			}
			bodies, err := engine.OpenArtifacts(ctx, target, rec, obs)
			if err != nil {
				t.Fatalf("OpenArtifacts: %v", err)
			}
			defer func() { _ = CloseMediaArtifactBodies(bodies) }()
			if !bytes.Equal(bodies[obs.Artifacts[0].GetArtifactId()].Bytes, outMP4) {
				t.Fatal("MP4 bytes mismatch")
			}
		})
	}
	if gotRunwayVersion != runwayAPIVersion {
		t.Fatalf("X-Runway-Version = %q, want %q", gotRunwayVersion, runwayAPIVersion)
	}
}

// ---------------------------------------------------------------------------
// 8. World Dialects (worldlabs.worlds + spaitial.worlds Day-0 & Isolation)
// ---------------------------------------------------------------------------

func TestCloudVisualWorldDialects(t *testing.T) {
	reg := registerCloudVisualTestDialects(t)
	engine := NewAsyncTaskEngine(reg)
	validSPZ := makeCloudVisualTestSPZ(t)
	corruptSPZ := []byte("not-a-valid-gzipped-spz-file")
	panoPNG := makeCloudTestPNG(t, 4, 4, color.NRGBA{R: 10, G: 20, B: 30, A: 255})

	// Separate asset origin server to prove ZERO credential leakage.
	var (
		assetLeakedAuth atomic.Value
		serveCorruptSPZ atomic.Bool
	)
	assetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assetLeakedAuth.Store(r.Header.Get("Authorization") + "|" + r.Header.Get("WLT-Api-Key"))
		if r.Method == http.MethodPut {
			w.WriteHeader(http.StatusOK)
			return
		}
		switch r.URL.Path {
		case "/signed/world.spz":
			w.Header().Set("Content-Type", "application/octet-stream")
			if serveCorruptSPZ.Load() {
				_, _ = w.Write(corruptSPZ)
				return
			}
			_, _ = w.Write(validSPZ)
		case "/signed/collider.glb":
			w.Header().Set("Content-Type", "model/gltf-binary")
			_, _ = w.Write([]byte("glTF-collider-bytes"))
		case "/signed/pano.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(panoPNG)
		default:
			http.NotFound(w, r)
		}
	}))
	defer assetSrv.Close()

	// --- Subtest A: worldlabs.worlds ---
	t.Run("worldlabs.worlds", func(t *testing.T) {
		var gotWLTKey string
		wlSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotWLTKey = r.Header.Get("WLT-Api-Key")
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/marble/v1/media-assets:prepare_upload":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"media_asset": map[string]any{"media_asset_id": "asset-wl-1", "kind": "image"},
					"upload_info": map[string]any{
						"upload_url":       assetSrv.URL + "/upload/input.png",
						"upload_method":    "PUT",
						"required_headers": map[string]any{"Content-Type": "image/png"},
					},
				})
			case "/marble/v1/worlds:generate":
				_ = json.NewEncoder(w).Encode(map[string]any{"operation_id": "op-wl-1"})
			case "/marble/v1/operations/op-wl-1":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"done":     true,
					"metadata": map[string]any{"world_id": "world-wl-1"},
				})
			case "/marble/v1/worlds/world-wl-1":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"world_id":     "world-wl-1",
					"display_name": "Cyberpunk Alley",
					"assets": map[string]any{
						"caption": "Rainy neon street",
						"splats": map[string]any{
							"spz_urls": map[string]any{"500k": assetSrv.URL + "/signed/world.spz"},
							"semantics_metadata": map[string]any{
								"metric_scale_factor": 1.0,
								"ground_plane_offset": 0.0,
							},
						},
						"mesh": map[string]any{"collider_mesh_url": assetSrv.URL + "/signed/collider.glb"},
					},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer wlSrv.Close()

		d, _ := reg.ResolveWorld(DialectWorldLabsWorlds)
		target := DialectTarget{
			Provider:      "worldlabs",
			ModelID:       "marble-day0-unlisted-2027",
			Endpoint:      wlSrv.URL,
			APIKey:        "wlt-secret-key",
			AllowLoopback: true,
		}
		media := captureCloudTestMedia(t, d, nil, map[string]cloudTestArtifact{
			"src-img": {id: "src-img", mime: "image/png", data: panoPNG},
		}, []mediacustody.CaptureInput{{Role: mediacustody.RoleSource, ArtifactID: "src-img"}})

		rec, err := d.SubmitWorld(cloudLoopbackCtx(), target, &WorldRequest{Prompt: "cyberpunk alley", DisplayName: "Cyberpunk Alley"}, media)
		if err != nil {
			t.Fatalf("worldlabs SubmitWorld: %v", err)
		}
		if gotWLTKey != "wlt-secret-key" {
			t.Fatalf("WLT-Api-Key = %q", gotWLTKey)
		}
		state, obs, err := engine.ObserveTask(cloudLoopbackCtx(), target, rec)
		if err != nil || state != AsyncTaskStateSucceeded || len(obs.Artifacts) != 2 {
			t.Fatalf("worldlabs ObserveTask: state=%q obs=%+v err=%v", state, obs, err)
		}
		bodies, err := engine.OpenArtifacts(cloudLoopbackCtx(), target, rec, obs)
		if err != nil {
			t.Fatalf("worldlabs OpenArtifacts: %v", err)
		}
		defer func() { _ = CloseMediaArtifactBodies(bodies) }()
		zipBytes, err := io.ReadAll(bodies[obs.Artifacts[1].GetArtifactId()].Stream)
		if err != nil {
			t.Fatalf("read worldlabs archive stream: %v", err)
		}
		zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
		if err != nil {
			t.Fatalf("open worldlabs ZIP: %v", err)
		}
		names := map[string]bool{}
		for _, f := range zr.File {
			names[f.Name] = true
		}
		if !names["world.json"] || !names["world.spz"] || !names["collider.glb"] {
			t.Fatalf("worldlabs ZIP missing expected entries: %v", names)
		}
		if got := assetLeakedAuth.Load().(string); got != "|" {
			t.Fatalf("worldlabs leaked auth to asset origin: %q", got)
		}

		// Corrupt SPZ MUST fail archive read!
		serveCorruptSPZ.Store(true)
		badBodies, err := engine.OpenArtifacts(cloudLoopbackCtx(), target, rec, obs)
		if err == nil {
			_, readErr := io.ReadAll(badBodies[obs.Artifacts[1].GetArtifactId()].Stream)
			_ = CloseMediaArtifactBodies(badBodies)
			if readErr == nil {
				t.Fatal("expected corrupt SPZ to fail worldlabs archive stream")
			}
		}
		serveCorruptSPZ.Store(false)
	})

	// --- Subtest B: spaitial.worlds (Day-0 non-echo-2 model + strict control/asset isolation) ---
	t.Run("spaitial.worlds", func(t *testing.T) {
		var (
			gotSubmittedModel string
			gotControlAuth    string
			return402         atomic.Bool
		)
		spSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if return402.Load() {
				w.WriteHeader(http.StatusPaymentRequired)
				_, _ = w.Write([]byte(`{"error":"insufficient credits"}`))
				return
			}
			gotControlAuth = r.Header.Get("Authorization")
			switch r.URL.Path {
			case "/v1/worlds":
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				gotSubmittedModel = fmt.Sprint(body["model"])
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "sp-req-day0-1"})
			case "/v1/worlds/requests/sp-req-day0-1/status":
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"request_id": "sp-req-day0-1", "status": "COMPLETED"})
			case "/v1/worlds/requests/sp-req-day0-1":
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"request_id": "sp-req-day0-1",
					"status":     "COMPLETED",
					"model":      "spaitial-echo-9-day0-preview",
					"world": map[string]any{
						"id":           "sp-world-1",
						"title":        "Day0 World",
						"description":  "Generated with Day-0 model",
						"splat_format": "spz",
						"panorama_url": "present",
					},
				})
			case "/v1/worlds/requests/sp-req-day0-1/splat":
				if r.Header.Get("Authorization") != "Bearer sp-bearer-secret" {
					http.Error(w, "missing control bearer", http.StatusUnauthorized)
					return
				}
				w.Header().Set("Location", assetSrv.URL+"/signed/world.spz")
				w.WriteHeader(http.StatusFound)
			case "/v1/worlds/requests/sp-req-day0-1/panorama":
				if r.Header.Get("Authorization") != "Bearer sp-bearer-secret" {
					http.Error(w, "missing control bearer", http.StatusUnauthorized)
					return
				}
				w.Header().Set("Location", assetSrv.URL+"/signed/pano.png")
				w.WriteHeader(http.StatusFound)
			default:
				http.NotFound(w, r)
			}
		}))
		defer spSrv.Close()

		d, _ := reg.ResolveWorld(DialectSpAItialWorlds)
		target := DialectTarget{
			Provider:      "spaitial",
			ModelID:       "spaitial-echo-9-day0-preview", // NOT echo-2!
			Endpoint:      spSrv.URL,
			APIKey:        "sp-bearer-secret",
			AllowLoopback: true,
		}

		rec, err := d.SubmitWorld(cloudLoopbackCtx(), target, &WorldRequest{Prompt: "sunlit courtyard", DisplayName: "Day0 World"}, nil)
		if err != nil {
			t.Fatalf("spaitial SubmitWorld with Day-0 model failed: %v", err)
		}
		if gotSubmittedModel != "spaitial-echo-9-day0-preview" {
			t.Fatalf("wire model = %q, want spaitial-echo-9-day0-preview", gotSubmittedModel)
		}
		if gotControlAuth != "Bearer sp-bearer-secret" {
			t.Fatalf("control auth = %q", gotControlAuth)
		}

		// Tampered receipt query path rejected.
		badRec := rec.Clone()
		badRec.QueryPathTemplate = "/v1/worlds/evil/{task_id}"
		if err := engine.ValidateReceipt(target, badRec); !errors.Is(err, ErrReceiptPathInvalid) {
			t.Fatalf("tampered spaitial receipt = %v, want ErrReceiptPathInvalid", err)
		}

		state, obs, err := engine.ObserveTask(cloudLoopbackCtx(), target, rec)
		if err != nil || state != AsyncTaskStateSucceeded || len(obs.Artifacts) != 2 {
			t.Fatalf("spaitial ObserveTask: state=%q obs=%+v err=%v", state, obs, err)
		}

		bodies, err := engine.OpenArtifacts(cloudLoopbackCtx(), target, rec, obs)
		if err != nil {
			t.Fatalf("spaitial OpenArtifacts: %v", err)
		}
		defer func() { _ = CloseMediaArtifactBodies(bodies) }()
		zipBytes, err := io.ReadAll(bodies[obs.Artifacts[1].GetArtifactId()].Stream)
		if err != nil {
			t.Fatalf("read spaitial archive stream: %v", err)
		}
		// Prove Bearer NEVER leaked to the signed asset origin!
		if got := assetLeakedAuth.Load().(string); got != "|" {
			t.Fatalf("spaitial leaked credentials to signed asset origin: %q", got)
		}
		zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
		if err != nil {
			t.Fatalf("open spaitial ZIP: %v", err)
		}
		names := map[string]bool{}
		for _, f := range zr.File {
			names[f.Name] = true
		}
		if !names["world.json"] || !names["world.spz"] || !names["panorama.image"] {
			t.Fatalf("spaitial ZIP missing expected entries: %v", names)
		}

		// Corrupt SPZ MUST fail archive stream!
		serveCorruptSPZ.Store(true)
		badBodies, err := engine.OpenArtifacts(cloudLoopbackCtx(), target, rec, obs)
		if err == nil {
			_, readErr := io.ReadAll(badBodies[obs.Artifacts[1].GetArtifactId()].Stream)
			_ = CloseMediaArtifactBodies(badBodies)
			if readErr == nil {
				t.Fatal("expected corrupt SPZ to fail spaitial archive stream")
			}
		}
		serveCorruptSPZ.Store(false)

		// 402 insufficient credits maps to AI_PROVIDER_RATE_LIMITED (never auth failure).
		return402.Store(true)
		_, err = d.SubmitWorld(cloudLoopbackCtx(), target, &WorldRequest{Prompt: "credits check"}, nil)
		if diagErr, ok := aidiagnostic.FromError(err); !ok || diagErr.ReasonCode != runtimev1.ReasonCode_AI_PROVIDER_RATE_LIMITED {
			t.Fatalf("spaitial 402 = %v, want AI_PROVIDER_RATE_LIMITED", err)
		}
	})
}
