package nimillm

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

func image26TestGIF(t *testing.T, frames, delay int) []byte {
	t.Helper()
	animation := &gif.GIF{}
	for i := 0; i < frames; i++ {
		frame := image.NewPaletted(image.Rect(0, 0, 8, 4), color.Palette{color.Black, color.White})
		frame.SetColorIndex(i%8, 0, 1)
		animation.Image = append(animation.Image, frame)
		animation.Delay = append(animation.Delay, delay)
	}
	var b bytes.Buffer
	if err := gif.EncodeAll(&b, animation); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func openAIImagesDialectTestServer(t *testing.T, capturedBody *map[string]any, capturedPath *string, payload func() string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if capturedPath != nil {
			*capturedPath = r.URL.Path
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read request body: %v", err)
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if capturedBody != nil {
			var decoded map[string]any
			if err := json.Unmarshal(raw, &decoded); err != nil {
				t.Errorf("decode request body: %v", err)
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			*capturedBody = decoded
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, payload())
	}))
}

func TestOpenAIImagesLongRenderBudgetIsScopedToTheNativeRoute(t *testing.T) {
	for _, tc := range []struct {
		dialect, provider string
		want              time.Duration
	}{
		{DialectOpenAIImages, "openai", 10 * time.Minute},
		{DialectOpenAIImages, "azure", 5 * time.Minute},
		{DialectOpenAIImages, "openai_compatible", 5 * time.Minute},
		{DialectOpenAIImagesJSON, "openai", 5 * time.Minute},
		{DialectGeminiImages, "gemini", 5 * time.Minute},
	} {
		if got := DialectRequestTimeout(tc.dialect, tc.provider); got != tc.want {
			t.Errorf("%s/%s: got %v, want %v", tc.provider, tc.dialect, got, tc.want)
		}
	}
}

func TestOpenAIImagesSVGAuthorUsageIsSeparateAndBoundToConfiguredModel(t *testing.T) {
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><path d="M0 0L8 4"/></svg>`)
	dialect := NewOpenAIImagesDialect()

	for _, tc := range []struct {
		name  string
		usage string
		valid bool
	}{
		{"reported", `,"svg_usage":{"model":"gpt-6.1-sol","input_tokens":4,"output_tokens":9,"reasoning_tokens":3,"total_tokens":13}`, true},
		{"absent", "", true},
		{"wrong model", `,"svg_usage":{"model":"other","input_tokens":4,"output_tokens":9,"reasoning_tokens":3,"total_tokens":13}`, false},
		{"bad total", `,"svg_usage":{"model":"gpt-6.1-sol","input_tokens":4,"output_tokens":9,"reasoning_tokens":3,"total_tokens":99}`, false},
		{"missing quantity", `,"svg_usage":{"model":"gpt-6.1-sol","output_tokens":9}`, false},
		{"reasoning exceeds output", `,"svg_usage":{"model":"gpt-6.1-sol","input_tokens":4,"output_tokens":9,"reasoning_tokens":10,"total_tokens":13}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var body map[string]any
			var path string
			server := openAIImagesDialectTestServer(t, &body, &path, func() string {
				return `{"data":[{"b64_json":"` + base64.StdEncoding.EncodeToString(svg) + `"}],"usage":{"input_tokens":11,"output_tokens":27}` + tc.usage + `}`
			})
			defer server.Close()

			target := DialectTarget{
				Provider:         "openai",
				ModelID:          "gpt-image-2.6-flare",
				Endpoint:         server.URL + "/v1",
				APIKey:           "sk-test",
				AllowLoopback:    true,
				SVGAuthorModelID: "gpt-6.1-sol",
			}
			var observed []*runtimev1.DesktopAIModelUsage
			ctx := WithModelUsageObserver(context.Background(), func(values []*runtimev1.DesktopAIModelUsage) {
				observed = values
			})
			res, err := dialect.GenerateImage(ctx, target, &ImageRequest{
				Prompt:       "A vector icon",
				OutputFormat: "svg",
				Quality:      "low",
			}, nil)
			if (err == nil) != tc.valid {
				t.Fatalf("GenerateImage(svg/%s) err = %v, want valid=%v", tc.name, err, tc.valid)
			}
			if path != "/v1/images/generations" {
				t.Fatalf("request path = %q, want /v1/images/generations", path)
			}
			svgField, ok := body["svg"].(map[string]any)
			if !ok || svgField["model"] != "gpt-6.1-sol" || body["n"] != float64(1) {
				t.Fatalf("unexpected svg wire payload: %+v", body)
			}
			if !tc.valid {
				if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_OUTPUT_INVALID {
					t.Fatalf("invalid svg_usage reason = %v ok=%v, want AI_OUTPUT_INVALID (err=%v)", reason, ok, err)
				}
				return
			}
			if len(res.Artifacts) != 1 || res.Usage.GetInputTokens() != 11 || res.Usage.GetOutputTokens() != 27 {
				t.Fatalf("primary usage or artifact lost: res=%+v", res)
			}
			if len(observed) != 2 || observed[0].GetModel().GetRole() != "image-render" || observed[1].GetModel().GetRole() != "svg-author" || observed[1].GetModel().GetModelId() != "gpt-6.1-sol" {
				t.Fatalf("primary and author attribution merged or lost: %+v", observed)
			}
			if tc.usage == "" {
				if observed[1].GetUsage() != nil {
					t.Fatalf("missing svg_usage fabricated: %+v", observed[1].GetUsage())
				}
				if _, exists := res.Artifacts[0].GetMetadata().GetFields()["svg_usage"]; exists {
					t.Fatalf("unexpected svg_usage metadata when absent")
				}
			} else {
				if observed[1].GetUsage().GetInputTokens() != 4 || observed[1].GetUsage().GetOutputTokens() != 9 || observed[1].GetUsage().GetReasoningOutputTokens() != 3 {
					t.Fatalf("native author usage lost: %+v", observed[1].GetUsage())
				}
				if got := res.Artifacts[0].GetMetadata().GetFields()["svg_usage"].GetStructValue().GetFields()["model"].GetStringValue(); got != "gpt-6.1-sol" {
					t.Fatalf("artifact metadata svg_usage.model = %q, want gpt-6.1-sol", got)
				}
			}
		})
	}
}

func TestOpenAIImagesFormatsAndNativeControls(t *testing.T) {
	var jpegBytes bytes.Buffer
	if err := jpeg.Encode(&jpegBytes, image.NewGray(image.Rect(0, 0, 8, 4)), nil); err != nil {
		t.Fatal(err)
	}
	dialect := NewOpenAIImagesDialect()

	for _, tt := range []struct {
		format   string
		data     []byte
		mime     string
		duration int64
	}{
		{"jpeg", jpegBytes.Bytes(), "image/jpeg", 0},
		{"svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><path d="M0 0L8 4"/></svg>`), "image/svg+xml", 0},
		{"gif", image26TestGIF(t, 3, 4), "image/gif", 120},
	} {
		t.Run(tt.format, func(t *testing.T) {
			var body map[string]any
			server := openAIImagesDialectTestServer(t, &body, nil, func() string {
				return `{"data":[{"b64_json":"` + base64.StdEncoding.EncodeToString(tt.data) + `"}],"usage":{"input_tokens":11,"output_tokens":27},"svg_usage":{"model":"gpt-6.1-sol","input_tokens":101,"output_tokens":999,"reasoning_tokens":500,"total_tokens":1100}}`
			})
			defer server.Close()

			target := DialectTarget{
				Provider:         "openai",
				ModelID:          "gpt-image-2.6-flare",
				Endpoint:         server.URL + "/v1",
				APIKey:           "sk-test",
				AllowLoopback:    true,
				SVGAuthorModelID: "gpt-6.1-sol",
			}
			opts := map[string]string{"complexity": "high"}
			if tt.format == "gif" {
				opts["frame_count"] = "3"
				opts["frame_duration_ms"] = "36"
			}
			res, err := dialect.GenerateImage(context.Background(), target, &ImageRequest{
				Prompt:        "A red boat",
				Quality:       "low",
				Background:    "opaque",
				OutputFormat:  tt.format,
				RenderOptions: opts,
			}, nil)
			if err != nil {
				t.Fatalf("GenerateImage(%s): %v", tt.format, err)
			}
			if len(res.Artifacts) != 1 {
				t.Fatalf("got %d artifacts, want 1", len(res.Artifacts))
			}
			a := res.Artifacts[0]
			if a.GetMimeType() != tt.mime || a.GetWidth() != 8 || a.GetHeight() != 4 || a.GetDurationMs() != tt.duration || !bytes.Equal(a.GetBytes(), tt.data) {
				t.Fatalf("incorrect output metadata: mime=%q w=%d h=%d dur=%d", a.GetMimeType(), a.GetWidth(), a.GetHeight(), a.GetDurationMs())
			}
			if body["background"] != "opaque" || body["complexity"] != "high" || body["quality"] != "low" || body["output_format"] != tt.format {
				t.Fatalf("unexpected body: %+v", body)
			}
			if tt.format == "svg" {
				if body["svg"].(map[string]any)["model"] != "gpt-6.1-sol" || body["n"] != float64(1) {
					t.Fatalf("missing captured svg author: %+v", body)
				}
			} else if _, ok := body["svg"]; ok {
				t.Fatalf("author added to non-SVG request: %+v", body)
			}
			if tt.format == "gif" && (body["frame_count"] != float64(3) || body["frame_duration_ms"] != float64(36)) {
				t.Fatalf("missing GIF frame controls: %+v", body)
			}
			if res.Usage.GetOutputTokens() != 27 {
				t.Fatalf("invented aggregate secondary usage: %+v", res.Usage)
			}
		})
	}
}

func TestOpenAIImagesGIFOutputBoundsAndTiming(t *testing.T) {
	opts := map[string]string{"frame_count": "2", "frame_duration_ms": "200"}
	valid := image26TestGIF(t, 2, 20)
	if w, h, dur, err := validateOpenAIAnimatedGIF(DialectOpenAIImages, valid, opts); err != nil || w != 8 || h != 4 || dur != 400 {
		t.Fatalf("valid 2-frame GIF failed: w=%d h=%d dur=%d err=%v", w, h, dur, err)
	}
	for _, count := range []int{16, 17, 64} {
		specOpts := map[string]string{"frame_count": "16", "frame_duration_ms": "36"}
		if count != 16 {
			specOpts["frame_count"] = "16"
		}
		_, _, _, err := validateOpenAIAnimatedGIF(DialectOpenAIImages, image26TestGIF(t, count, 4), specOpts)
		if (err == nil) != (count == 16) {
			t.Fatalf("%d-frame native output boundary: %v", count, err)
		}
	}
	oversized := bytes.Clone(valid)
	binary.LittleEndian.PutUint16(oversized[6:], 65535)
	binary.LittleEndian.PutUint16(oversized[8:], 65535)
	for name, data := range map[string][]byte{
		"one frame":        image26TestGIF(t, 1, 20),
		"wrong count":      image26TestGIF(t, 3, 20),
		"wrong timing":     image26TestGIF(t, 2, 21),
		"frame bound":      image26TestGIF(t, 65, 20),
		"allocation bound": oversized,
		"truncated":        valid[:len(valid)-1],
		"trailing":         append(bytes.Clone(valid), 1),
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, _, err := validateOpenAIAnimatedGIF(DialectOpenAIImages, data, opts); err == nil {
				t.Fatalf("invalid animation %q admitted", name)
			}
		})
	}
	if _, _, dur, err := validateOpenAIAnimatedGIF(DialectOpenAIImages, image26TestGIF(t, 9, 20), nil); err != nil || dur != 1800 {
		t.Fatalf("documented default 9x200ms GIF failed: dur=%d err=%v", dur, err)
	}
	if _, _, _, err := verifyDialectImageBytes(DialectOpenAIImages, valid, "png", maxDialectImageRespBytes, maxDialectImagePixels); err == nil {
		t.Fatal("GIF format mismatch admitted for png")
	}
}

func TestOpenAIImagesSVGAndGIFGuards(t *testing.T) {
	dialect := NewOpenAIImagesDialect()
	target := DialectTarget{
		Provider:         "openai",
		ModelID:          "gpt-image-2.6-flare",
		Endpoint:         "http://127.0.0.1:1/v1",
		APIKey:           "sk-test",
		AllowLoopback:    true,
		SVGAuthorModelID: "gpt-6.1-sol",
	}

	// Missing frozen SVG author fails closed before any HTTP call.
	noAuthor := target
	noAuthor.SVGAuthorModelID = ""
	if _, err := dialect.GenerateImage(context.Background(), noAuthor, &ImageRequest{Prompt: "icon", OutputFormat: "svg"}, nil); err == nil {
		t.Fatal("expected SVG without frozen author to fail")
	}

	// App/RenderOptions cannot inject svg_author_model.
	if _, err := dialect.GenerateImage(context.Background(), target, &ImageRequest{
		Prompt:        "icon",
		OutputFormat:  "svg",
		RenderOptions: map[string]string{"svg_author_model": "spoofed-model"},
	}, nil); err == nil {
		t.Fatal("expected render_options.svg_author_model injection to be rejected")
	}

	// GIF rejects explicit WxH size and out-of-range frame_count.
	if _, err := dialect.GenerateImage(context.Background(), target, &ImageRequest{
		Prompt:       "moving boat",
		OutputFormat: "gif",
		Size:         "1024x1024",
	}, nil); err == nil {
		t.Fatal("expected explicit size on GIF to be rejected")
	}
	if _, err := dialect.GenerateImage(context.Background(), target, &ImageRequest{
		Prompt:        "moving boat",
		OutputFormat:  "gif",
		RenderOptions: map[string]string{"frame_count": "17"},
	}, nil); err == nil {
		t.Fatal("expected frame_count=17 to be rejected")
	}

	// Keep the GIF edit guard and the SVG constraints on multipart requests.
	editMedia := newCloudAudioMemMedia(struct {
		input mediacustody.CapturedInput
		raw   []byte
	}{
		input: mediacustody.CapturedInput{
			Role:       mediacustody.RoleSource,
			MediaKind:  mediacustody.MediaKindImage,
			Ordinal:    0,
			SourceKind: mediacustody.SourceKindArtifact,
			ArtifactID: "art-img-1",
			MIMEType:   "image/png",
			SizeBytes:  4,
		},
		raw: []byte("stub"),
	})
	for _, tc := range []struct {
		name string
		dst  DialectTarget
		req  ImageRequest
	}{
		{"gif", target, ImageRequest{Prompt: "edit", OutputFormat: "gif"}},
		{"svg without author", noAuthor, ImageRequest{Prompt: "edit", OutputFormat: "svg"}},
		{"svg batch", target, ImageRequest{Prompt: "edit", OutputFormat: "svg", N: 2}},
		{"svg compression", target, ImageRequest{Prompt: "edit", OutputFormat: "svg", RenderOptions: map[string]string{"output_compression": "75"}}},
		{"svg author override", target, ImageRequest{Prompt: "edit", OutputFormat: "svg", RenderOptions: map[string]string{"svg[model]": "spoof"}}},
	} {
		_, err := dialect.GenerateImage(context.Background(), tc.dst, &tc.req, editMedia)
		if code, _ := grpcerr.ExtractReasonCode(err); code != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Errorf("%s edit: expected unsupported option before dispatch, got %v", tc.name, err)
		}
	}
}
