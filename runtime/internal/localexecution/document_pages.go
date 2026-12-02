package localexecution

import (
	"context"
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"google.golang.org/protobuf/proto"
	"math"
	"strings"
)

type DocumentExecutionHost interface {
	ExecuteDocumentPage(context.Context, *capabilitydriver.DocumentPlan, func() error) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, error)
}

func documentBox(box *runtimev1.VisionLocateBox) bool {
	if box == nil || box.X1 >= box.X2 || box.Y1 >= box.Y2 {
		return false
	}
	for _, v := range []float64{box.X1, box.Y1, box.X2, box.Y2} {
		if math.IsNaN(v) || v < 0 || v > 1 {
			return false
		}
	}
	return true
}
func validWordQuad(q *runtimev1.DocumentOcrQuad) bool {
	points := [4]*runtimev1.VisionLocatePoint{q.TopLeft, q.TopRight, q.BottomRight, q.BottomLeft}
	for _, p := range points {
		if p == nil || !(0 <= p.X && p.X <= 1 && 0 <= p.Y && p.Y <= 1) {
			return false
		}
	}
	for i, a := range points {
		b, c := points[(i+1)%4], points[(i+2)%4]
		if (b.X-a.X)*(c.Y-b.Y)-(b.Y-a.Y)*(c.X-b.X) <= 0 {
			return false
		}
	}
	return true
}

func ValidateDocumentResults(plan *capabilitydriver.DocumentPlan, layout *runtimev1.DocumentLayoutResult, ocr *runtimev1.DocumentOcrResult) error {
	if plan.Contract == "document.layout" {
		if layout == nil || ocr != nil || layout.ImageArtifactId != plan.ArtifactID || layout.Width != plan.Width || layout.Height != plan.Height || len(layout.Regions) > 8192 || proto.Size(layout) > 1<<20 {
			return fmt.Errorf("layout result differs from the captured page or exceeds its bound")
		}
		for _, r := range layout.Regions {
			_, known := runtimev1.DocumentRegionRole_name[int32(r.GetRole())]
			if !known || r.GetRole() == runtimev1.DocumentRegionRole_DOCUMENT_REGION_ROLE_UNSPECIFIED || !documentBox(r.GetBox()) || r.Confidence == nil || math.IsNaN(r.GetConfidence()) || r.GetConfidence() < 0 || r.GetConfidence() > 1 {
				return fmt.Errorf("invalid document region")
			}
		}
		return nil
	}
	if plan.Contract != "document.ocr" || ocr == nil || layout != nil || ocr.ImageArtifactId != plan.ArtifactID || ocr.Width != plan.Width || ocr.Height != plan.Height || len(ocr.Words) > 32768 || proto.Size(ocr) > 1<<20 {
		return fmt.Errorf("OCR result differs from the captured page or exceeds its bound")
	}
	for _, w := range ocr.Words {
		if strings.TrimSpace(w.GetText()) == "" || len(w.GetText()) > 8192 || !documentBox(w.GetBox()) {
			return fmt.Errorf("invalid OCR word")
		}
		if w.Quad != nil && !validWordQuad(w.Quad) {
			return fmt.Errorf("invalid directed OCR word geometry")
		}
		if w.Confidence != nil && !(0 <= *w.Confidence && *w.Confidence <= 1) {
			return fmt.Errorf("invalid OCR word confidence")
		}
	}
	return nil
}
