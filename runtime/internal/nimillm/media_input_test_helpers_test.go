package nimillm

import runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"

func testMediaInputArtifact(role runtimev1.MediaInputRole, kind runtimev1.MediaKind, artifactID string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      role,
		MediaKind: kind,
		Ref: &runtimev1.MediaInputRef{
			Source: &runtimev1.MediaInputRef_ArtifactId{ArtifactId: artifactID},
		},
	}
}

func testMediaInputURL(role runtimev1.MediaInputRole, kind runtimev1.MediaKind, rawURL string) *runtimev1.MediaInputItem {
	return &runtimev1.MediaInputItem{
		Role:      role,
		MediaKind: kind,
		Ref: &runtimev1.MediaInputRef{
			Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: rawURL},
		},
	}
}

func testRenderOptionsResponseFormat(format string) map[string]string {
	return map[string]string{"response_format": format}
}
