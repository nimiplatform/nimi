package textbehavior

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"

	jsonschema "github.com/santhosh-tekuri/jsonschema/v6"
)

// JSON Schema patterns use ECMAScript Unicode escapes. Translate literal
// code points before compiling with Go's linear-time regular-expression engine.
func compileSchemaPattern(pattern string) (jsonschema.Regexp, error) {
	if !strings.Contains(pattern, `\u`) {
		return regexp.Compile(pattern)
	}
	var out strings.Builder
	for i := 0; i < len(pattern); {
		if pattern[i] != '\\' || i+1 == len(pattern) {
			out.WriteByte(pattern[i])
			i++
			continue
		}
		if pattern[i+1] != 'u' {
			out.WriteString(pattern[i : i+2])
			i += 2
			continue
		}
		r, n, err := readUnicodeEscape(pattern[i:])
		if err != nil {
			return nil, err
		}
		i += n
		if utf16.IsSurrogate(r) {
			if r > 0xdbff {
				return nil, fmt.Errorf("unpaired low surrogate in schema pattern")
			}
			low, n, err := readUnicodeEscape(pattern[i:])
			if err != nil || low < 0xdc00 || low > 0xdfff {
				return nil, fmt.Errorf("unpaired high surrogate in schema pattern")
			}
			r = utf16.DecodeRune(r, low)
			i += n
		}
		fmt.Fprintf(&out, `\x{%x}`, r)
	}
	return regexp.Compile(out.String())
}

func readUnicodeEscape(s string) (rune, int, error) {
	if len(s) < 6 || s[0] != '\\' || s[1] != 'u' {
		return 0, 0, fmt.Errorf("invalid Unicode escape in schema pattern")
	}
	n, err := strconv.ParseUint(s[2:6], 16, 16)
	if err != nil {
		return 0, 0, fmt.Errorf("invalid Unicode escape in schema pattern: %w", err)
	}
	return rune(n), 6, nil
}
