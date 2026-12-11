package nimillm

import (
	"encoding/base64"
	"encoding/json"
	"image/color"
	"net/http"
	"net/http/httptest"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

func TestGeminiLayeredSVGRequiresBothValidatedArtifacts(t *testing.T) {
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><g id="title"><text>Nimi</text></g></svg>`)
	png := makeCloudTestPNG(t, 8, 8, color.NRGBA{A: 255})
	part := func(mime string, data []byte) any {
		return map[string]any{"inlineData": map[string]any{"mimeType": mime, "data": base64.StdEncoding.EncodeToString(data)}}
	}
	vector, preview := part("image/svg+xml", svg), part("image/png", png)
	for _, test := range []struct {
		name  string
		parts []any
		ok    bool
	}{
		{"preview before vector", []any{preview, vector}, true},
		{"missing preview", []any{vector}, false},
		{"duplicate preview", []any{preview, preview}, false},
		{"invalid preview", []any{vector, part("image/png", svg)}, false},
		{"external font stylesheet", []any{preview, part("image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><style>@import url(https://fonts.example/font.css);</style></svg>`))}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			response := map[string]any{"candidates": []any{map[string]any{"finishReason": "STOP", "content": map[string]any{"parts": test.parts}}}}
			result, err := decodeGeminiImageWireResponse(DialectGeminiImages, response, "svg", maxDialectImageRespBytes, maxDialectImagePixels)
			if (err == nil) != test.ok {
				t.Fatalf("decode = %v", err)
			}
			if test.ok && (len(result.Artifacts) != 2 ||
				result.Artifacts[0].GetMimeType() != "image/svg+xml" || result.Artifacts[0].GetArtifactRole() != runtimev1.ArtifactRole_ARTIFACT_ROLE_PRIMARY ||
				result.Artifacts[1].GetMimeType() != "image/png" || result.Artifacts[1].GetArtifactRole() != runtimev1.ArtifactRole_ARTIFACT_ROLE_PREVIEW) {
				t.Fatal("missing vector/preview pair or artifact roles")
			}
		})
	}
}

func TestGeminiImageMaskedEdit(t *testing.T) {
	dialect := NewGeminiImagesDialect()
	quirks := &DialectQuirks{Flags: map[string]bool{QuirkFlagGeminiNanoBanana3Image: true}}
	base := makeCloudTestPNG(t, 8, 8, color.NRGBA{R: 255, A: 255})
	mask := makeCloudTestPNG(t, 8, 8, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
	media := captureCloudTestMedia(t, dialect, quirks, map[string]cloudTestArtifact{
		"base": {id: "base", mime: "image/png", data: base},
		"mask": {id: "mask", mime: "image/png", data: mask},
	}, []mediacustody.CaptureInput{
		{Role: mediacustody.RoleMask, ArtifactID: "mask"},
		{Role: mediacustody.RoleReference, ArtifactID: "base"},
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Contents []struct {
				Parts []struct {
					ImageMetadata struct{ ReferenceType string }
					InlineData    struct{ Data string }
					Text          string
				}
			}
			GenerationConfig struct {
				ResponseFormat struct{ Image struct{ MimeType string } }
				ImageConfig    struct{ ImageSize, Background string }
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Contents) != 1 {
			t.Errorf("decode masked request: %v", err)
			return
		}
		parts := body.Contents[0].Parts
		if len(parts) != 3 || parts[0].ImageMetadata.ReferenceType != "BASE_IMAGE" || parts[1].ImageMetadata.ReferenceType != "MASK" ||
			parts[0].InlineData.Data != base64.StdEncoding.EncodeToString(base) || parts[1].InlineData.Data != base64.StdEncoding.EncodeToString(mask) ||
			parts[2].Text != "paint the masked area" || body.GenerationConfig.ResponseFormat.Image.MimeType != "IMAGE_PNG" || body.GenerationConfig.ImageConfig.ImageSize != "1K" || body.GenerationConfig.ImageConfig.Background != "transparent" {
			t.Error("wrong masked edit roles, payload order, or image config")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"inlineData":{"mimeType":"image/png","data":"` + base64.StdEncoding.EncodeToString(base) + `"}}]}}]}`))
	}))
	defer server.Close()
	target := DialectTarget{Provider: "gemini", ModelID: "gemini-nano-banana-3", Endpoint: server.URL, APIKey: "test-key", Quirks: quirks}
	result, err := dialect.GenerateImage(cloudLoopbackCtx(), target, &ImageRequest{Prompt: "paint the masked area", OutputFormat: "png", Size: "1K", Background: "transparent"}, media)
	if err != nil || len(result.Artifacts) != 1 || result.Artifacts[0].GetMimeType() != "image/png" {
		t.Fatalf("masked edit failed: %v", err)
	}
}
