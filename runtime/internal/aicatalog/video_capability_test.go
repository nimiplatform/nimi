package catalog

import (
	"strings"
	"testing"
)

func TestVideoModesMustBeCanonicalSubset(t *testing.T) {
	valid := ModelEntry{
		Provider:     "p",
		ModelID:      "m",
		Capabilities: []string{"video.generate"},
		Profile: &ModelProfile{
			VideoModes:        []string{"t2v", "i2v_first_frame"},
			VideoResolutions:  []string{"720p", "1080p"},
			VideoAspectRatios: []string{"16:9"},
			VideoDurationSecs: []uint32{5, 10},
		},
	}
	if err := validateModelProfile("p", "m", valid); err != nil {
		t.Fatalf("declared canonical subset must pass: %v", err)
	}

	duplicate := valid
	duplicate.Profile = &ModelProfile{VideoModes: []string{"t2v", "t2v"}}
	if err := validateModelProfile("p", "m", duplicate); err == nil || !strings.Contains(err.Error(), "duplicate mode") {
		t.Fatalf("a duplicate mode must fail, got %v", err)
	}

	nonCanonical := valid
	nonCanonical.Profile = &ModelProfile{VideoModes: []string{"t2v", "loop_video"}}
	if err := validateModelProfile("p", "m", nonCanonical); err == nil || !strings.Contains(err.Error(), "non-canonical mode") {
		t.Fatalf("a mode outside the canonical set must fail, got %v", err)
	}

	missingCap := valid
	missingCap.Capabilities = []string{"text.generate"}
	if err := validateModelProfile("p", "m", missingCap); err == nil || !strings.Contains(err.Error(), "requires video.generate") {
		t.Fatalf("video profile without video.generate capability must fail, got %v", err)
	}
}
