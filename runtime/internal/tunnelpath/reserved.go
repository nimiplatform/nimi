package tunnelpath

import (
	"slices"
	"strings"
)

// ReservedSegment applies the published App route contract after URL decoding.
func ReservedSegment(index int, first, segment string) bool {
	value := strings.ToLower(segment)
	return slices.Contains(anySegments[:], value) ||
		(index == 0 && slices.Contains(firstSegments[:], value)) ||
		(index == 1 && strings.EqualFold(first, "api") && slices.Contains(apiSecondSegments[:], value))
}
