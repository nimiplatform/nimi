package nimiapppackage

import "testing"

func TestGLBReceiverDeclaration(t *testing.T) {
	access := []string{"agent.embodiment"}
	for _, carrier := range []string{"native", "managed-web"} {
		if err := validateEmbodimentFormats([]string{"glb"}, access, []string{carrier}); err != nil {
			t.Fatal(err)
		}
	}
	for _, formats := range [][]string{{"glb", "glb"}, {"glb", "vrma"}, {"gltf"}} {
		if validateEmbodimentFormats(formats, access, []string{"native"}) == nil {
			t.Fatal("unsupported receiver", formats)
		}
	}
}
