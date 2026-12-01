package textbehavior

import "testing"

func TestJSONSchemaUnicodePattern(t *testing.T) {
	schema, err := CompileJSONSchema(map[string]any{"type": "string", "pattern": `^[^/\\:\u0000-\u001f\u007f]+(?:\/[^/\\:\u0000-\u001f\u007f]+)*$`})
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.Validate("分镜/海边.md"); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"/scene", "one\ntwo", "name\x00", "name\x7f"} {
		if err := schema.Validate(invalid); err == nil {
			t.Fatalf("accepted invalid path %q", invalid)
		}
	}
	for _, tc := range []struct{ pattern, input string }{{`^\\u0000$`, `\u0000`}, {`^\u005b$`, "["}, {`^\uD83C\uDF0A$`, "🌊"}} {
		p, err := compileSchemaPattern(tc.pattern)
		if err != nil || !p.MatchString(tc.input) {
			t.Fatalf("pattern %q input %q: %v", tc.pattern, tc.input, err)
		}
	}
	for _, invalid := range []string{`\u00Q0`, `\ud83c`, `\udc00`} {
		if _, err := compileSchemaPattern(invalid); err == nil {
			t.Fatalf("accepted malformed escape %q", invalid)
		}
	}
}
