// Generated from the Conversation resource pack target support table.

package runtimeagent

const (
	resourcePackTargetID         = "zhiyu-experience-surface"
	resourcePackTargetVersion    = uint32(1)
	resourcePackSchemaVersion    = 1
	resourcePackManifestPath     = "manifest.json"
	maxResourcePackArchiveBytes  = 2097152
	maxResourcePackExpandedBytes = 8388608
	maxResourcePackEntries       = 32
	maxResourcePackManifestBytes = 32768
	maxResourcePackStyleBytes    = 131072
	maxResourcePackResources     = 24
	maxResourcePackResourceBytes = 4194304
)

var resourcePackLayoutProperties = map[string]struct{}{
	"align-content":         {},
	"align-items":           {},
	"align-self":            {},
	"column-gap":            {},
	"display":               {},
	"flex-direction":        {},
	"flex-wrap":             {},
	"gap":                   {},
	"grid-auto-flow":        {},
	"grid-template-columns": {},
	"grid-template-rows":    {},
	"justify-content":       {},
	"justify-items":         {},
	"justify-self":          {},
	"max-width":             {},
	"min-width":             {},
	"padding":               {},
	"padding-block":         {},
	"padding-bottom":        {},
	"padding-inline":        {},
	"padding-left":          {},
	"padding-right":         {},
	"padding-top":           {},
	"row-gap":               {},
	"width":                 {},
}

var resourcePackVisualProperties = map[string]struct{}{
	"background-color":    {},
	"background-image":    {},
	"background-position": {},
	"background-repeat":   {},
	"background-size":     {},
	"border":              {},
	"border-bottom":       {},
	"border-color":        {},
	"border-left":         {},
	"border-radius":       {},
	"border-right":        {},
	"border-style":        {},
	"border-top":          {},
	"border-width":        {},
	"box-shadow":          {},
	"color":               {},
	"font-family":         {},
	"font-size":           {},
	"font-style":          {},
	"font-weight":         {},
	"letter-spacing":      {},
	"line-height":         {},
	"text-align":          {},
}

var resourcePackAlignmentValues = map[string]struct{}{
	"baseline":      {},
	"center":        {},
	"end":           {},
	"flex-end":      {},
	"flex-start":    {},
	"space-around":  {},
	"space-between": {},
	"space-evenly":  {},
	"start":         {},
	"stretch":       {},
}

var resourcePackSelectors = map[string]struct{}{
	"[data-nimi-pack-zone=\"surface\"]": {},
	"[data-nimi-pack-zone='surface']":   {},
}

var resourcePackForbiddenValueFragments = []string{"attr(", "behavior:", "expression(", "javascript:", "var(", "vh", "vmax", "vmin", "vw"}
