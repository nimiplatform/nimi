package capabilitydriver

import runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"

func testImageArtifactRef(id string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: id}},
	}
}

func testImageURLRef(rawURL string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
		MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: rawURL}},
	}
}

func testImageMaskArtifact(id string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK,
		MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: id}},
	}
}

func testImageMaskURL(rawURL string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK,
		MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: rawURL}},
	}
}

func testImageMarkupArtifact(id string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MARKUP,
		MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: id}},
	}
}

func testImageControlArtifact(id string, kind runtimev1.ImageControlType) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:       runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL,
		MediaKind:  runtimev1.MediaKind_MEDIA_KIND_IMAGE,
		Ref:        &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: id}},
		Attributes: &runtimev1.MediaInputAttributes{ControlType: kind},
	}
}
