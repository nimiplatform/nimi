package localexecution

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"math"
	"testing"
)

func TestDocumentPageResultsKeepIdentityAndGeometry(t *testing.T) {
	plan := &capabilitydriver.DocumentPlan{Contract: "document.layout", ArtifactID: "page-2", Width: 600, Height: 800}
	score := 0.83
	bounds := &runtimev1.VisionLocateBox{X1: 0.1, Y1: 0.2, X2: 0.8, Y2: 0.3}
	region := &runtimev1.DocumentLayoutRegion{Role: runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_ISOLATED_FORMULA, Box: bounds, Confidence: &score}
	layout := &runtimev1.DocumentLayoutResult{ImageArtifactId: "page-2", Width: 600, Height: 800, Regions: []*runtimev1.DocumentLayoutRegion{region}}
	if err := ValidateDocumentResults(plan, layout, nil); err != nil {
		t.Fatal(err)
	}
	score = math.NaN()
	if ValidateDocumentResults(plan, layout, nil) == nil {
		t.Fatal("non-finite confidence accepted")
	}
	region.Confidence = nil
	if ValidateDocumentResults(plan, layout, nil) == nil {
		t.Fatal("missing confidence accepted")
	}
	layout.Regions = nil
	if err := ValidateDocumentResults(plan, layout, nil); err != nil {
		t.Fatalf("empty detection must be representable: %v", err)
	}
	plan.Contract = "document.ocr"
	word := &runtimev1.DocumentOcrWord{Text: "测量", Box: bounds, BlockIndex: 2, LineIndex: 3}
	ocr := &runtimev1.DocumentOcrResult{ImageArtifactId: "page-2", Width: 600, Height: 800, Words: []*runtimev1.DocumentOcrWord{word}}
	if err := ValidateDocumentResults(plan, nil, ocr); err != nil {
		t.Fatal(err)
	}
	if ValidateDocumentResults(plan, layout, ocr) == nil {
		t.Fatal("mixed result types accepted")
	}
	ocr.ImageArtifactId = "page-1"
	if ValidateDocumentResults(plan, nil, ocr) == nil {
		t.Fatal("OCR from another page accepted")
	}
	ocr.ImageArtifactId = "page-2"
	bounds.X1 = bounds.X2
	if ValidateDocumentResults(plan, nil, ocr) == nil {
		t.Fatal("zero-width word accepted")
	}
}

func TestDocumentWordQuadRetainsTiltAndRejectsFoldedGeometry(t *testing.T) {
	q := &runtimev1.DocumentOcrQuad{
		TopLeft:     &runtimev1.VisionLocatePoint{X: .1, Y: .3},
		TopRight:    &runtimev1.VisionLocatePoint{X: .5, Y: .2},
		BottomRight: &runtimev1.VisionLocatePoint{X: .53, Y: .32},
		BottomLeft:  &runtimev1.VisionLocatePoint{X: .13, Y: .42},
	}
	if !validWordQuad(q) {
		t.Fatal("tilted word rejected")
	}
	q.TopRight, q.BottomRight = q.BottomRight, q.TopRight
	if validWordQuad(q) {
		t.Fatal("folded quad accepted")
	}
	q.TopLeft = nil
	if validWordQuad(q) {
		t.Fatal("missing corner accepted")
	}
}
