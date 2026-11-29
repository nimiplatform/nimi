package sherpaworker

import (
	"testing"
	"unsafe"
)

func TestSherpaCABIStructLayouts(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("C ABI layout assertions apply to 64-bit platforms")
	}

	// SherpaOnnxSpeakerEmbeddingExtractorConfig (24 B)
	var embedCfg SherpaSpeakerEmbeddingExtractorConfig
	if got := unsafe.Sizeof(embedCfg); got != 24 {
		t.Fatalf("SherpaSpeakerEmbeddingExtractorConfig size = %d, want 24", got)
	}
	if got := unsafe.Offsetof(embedCfg.Model); got != 0 {
		t.Fatalf("Model offset = %d, want 0", got)
	}
	if got := unsafe.Offsetof(embedCfg.NumThreads); got != 8 {
		t.Fatalf("NumThreads offset = %d, want 8", got)
	}
	if got := unsafe.Offsetof(embedCfg.Debug); got != 12 {
		t.Fatalf("Debug offset = %d, want 12", got)
	}
	if got := unsafe.Offsetof(embedCfg.Provider); got != 16 {
		t.Fatalf("Provider offset = %d, want 16", got)
	}

	// SherpaOnnxOfflineSpeakerSegmentationPyannoteModelConfig (16 B)
	var pyannoteCfg SherpaOfflineSpeakerSegmentationPyannoteModelConfig
	if got := unsafe.Sizeof(pyannoteCfg); got != 16 {
		t.Fatalf("SherpaOfflineSpeakerSegmentationPyannoteModelConfig size = %d, want 16", got)
	}
	if got := unsafe.Offsetof(pyannoteCfg.Model); got != 0 {
		t.Fatalf("Pyannote.Model offset = %d, want 0", got)
	}
	if got := unsafe.Offsetof(pyannoteCfg.WindowShiftRatio); got != 8 {
		t.Fatalf("Pyannote.WindowShiftRatio offset = %d, want 8", got)
	}

	// SherpaOnnxOfflineSpeakerSegmentationModelConfig (32 B)
	var segCfg SherpaOfflineSpeakerSegmentationModelConfig
	if got := unsafe.Sizeof(segCfg); got != 32 {
		t.Fatalf("SherpaOfflineSpeakerSegmentationModelConfig size = %d, want 32", got)
	}
	if got := unsafe.Offsetof(segCfg.Pyannote); got != 0 {
		t.Fatalf("Segmentation.Pyannote offset = %d, want 0", got)
	}
	if got := unsafe.Offsetof(segCfg.NumThreads); got != 16 {
		t.Fatalf("Segmentation.NumThreads offset = %d, want 16", got)
	}
	if got := unsafe.Offsetof(segCfg.Debug); got != 20 {
		t.Fatalf("Segmentation.Debug offset = %d, want 20", got)
	}
	if got := unsafe.Offsetof(segCfg.Provider); got != 24 {
		t.Fatalf("Segmentation.Provider offset = %d, want 24", got)
	}

	// SherpaOnnxFastClusteringConfig (12 B)
	var clusterCfg SherpaFastClusteringConfig
	if got := unsafe.Sizeof(clusterCfg); got != 12 {
		t.Fatalf("SherpaFastClusteringConfig size = %d, want 12", got)
	}
	if got := unsafe.Offsetof(clusterCfg.NumClusters); got != 0 {
		t.Fatalf("Clustering.NumClusters offset = %d, want 0", got)
	}
	if got := unsafe.Offsetof(clusterCfg.Threshold); got != 4 {
		t.Fatalf("Clustering.Threshold offset = %d, want 4", got)
	}
	if got := unsafe.Offsetof(clusterCfg.ComputeConfidence); got != 8 {
		t.Fatalf("Clustering.ComputeConfidence offset = %d, want 8", got)
	}

	// SherpaOnnxOfflineSpeakerDiarizationConfig (80 B)
	var diarCfg SherpaOfflineSpeakerDiarizationConfig
	if got := unsafe.Sizeof(diarCfg); got != 80 {
		t.Fatalf("SherpaOfflineSpeakerDiarizationConfig size = %d, want 80", got)
	}
	if got := unsafe.Offsetof(diarCfg.Segmentation); got != 0 {
		t.Fatalf("Diarization.Segmentation offset = %d, want 0", got)
	}
	if got := unsafe.Offsetof(diarCfg.Embedding); got != 32 {
		t.Fatalf("Diarization.Embedding offset = %d, want 32", got)
	}
	if got := unsafe.Offsetof(diarCfg.Clustering); got != 56 {
		t.Fatalf("Diarization.Clustering offset = %d, want 56", got)
	}
	if got := unsafe.Offsetof(diarCfg.MinDurationOn); got != 68 {
		t.Fatalf("Diarization.MinDurationOn offset = %d, want 68", got)
	}
	if got := unsafe.Offsetof(diarCfg.MinDurationOff); got != 72 {
		t.Fatalf("Diarization.MinDurationOff offset = %d, want 72", got)
	}

	// SherpaOnnxOfflineSpeakerDiarizationSegment (16 B — includes float confidence!)
	var seg SherpaOfflineSpeakerDiarizationSegment
	if got := unsafe.Sizeof(seg); got != 16 {
		t.Fatalf("SherpaOfflineSpeakerDiarizationSegment size = %d, want 16", got)
	}
	if got := unsafe.Offsetof(seg.Start); got != 0 {
		t.Fatalf("Segment.Start offset = %d, want 0", got)
	}
	if got := unsafe.Offsetof(seg.End); got != 4 {
		t.Fatalf("Segment.End offset = %d, want 4", got)
	}
	if got := unsafe.Offsetof(seg.Speaker); got != 8 {
		t.Fatalf("Segment.Speaker offset = %d, want 8", got)
	}
	if got := unsafe.Offsetof(seg.Confidence); got != 12 {
		t.Fatalf("Segment.Confidence offset = %d, want 12", got)
	}
}
