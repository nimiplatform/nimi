package catalog

import "testing"

func TestReviewedImageProfile(t *testing.T) {
	profile := &ModelProfile{ImageSizes: []string{"1K"}, ImageAspectRatios: []string{"3:4"}, ImageBackgrounds: []string{"auto", "transparent", "opaque"}}
	model := ModelEntry{Capabilities: []string{"image.generate"}, Profile: profile}
	if err := validateModelProfile("p", "m", model); err != nil {
		t.Fatal(err)
	}
	for _, options := range []*ModelProfile{
		{ImageBackgrounds: []string{"green"}},
		{ImageAspectRatios: []string{"3:4", "3:4"}},
		{ImageSizes: []string{" "}},
	} {
		model.Profile = options
		if err := validateModelProfile("p", "m", model); err == nil {
			t.Errorf("accepted invalid options %+v", options)
		}
	}
	model.Profile = profile
	model.Capabilities = []string{"text.generate"}
	if err := validateModelProfile("p", "m", model); err == nil {
		t.Fatal("accepted image metadata on text model")
	}
}
