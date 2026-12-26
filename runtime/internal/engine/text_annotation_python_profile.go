package engine

import (
	_ "embed"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.spacy-local-annotation
const (
	TextAnnotationConsumerID    = capabilitydriver.SpacyConsumerID
	TextAnnotationTrfConsumerID = capabilitydriver.SpacyTrfConsumerID
)

//go:embed assets/spacy_text_annotation.py
var textAnnotationScript string

//go:embed assets/text_annotation_server.py
var textAnnotationServerScript string

func textAnnotationDriverStaticFiles() []PythonDependencyProfileStaticFile {
	return []PythonDependencyProfileStaticFile{
		{RelativePath: "spacy_text_annotation.py", Content: []byte(textAnnotationScript)},
		{RelativePath: "text_annotation_server.py", Content: []byte(textAnnotationServerScript)},
	}
}

func verifyTextAnnotationDriverBundle(root string) error {
	for _, file := range textAnnotationDriverStaticFiles() {
		if err := verifyRegularEmbeddedFile(filepath.Join(root, file.RelativePath), file.Content, "text annotation Driver"); err != nil {
			return err
		}
	}
	return nil
}
