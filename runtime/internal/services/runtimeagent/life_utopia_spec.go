package runtimeagent

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

const (
	habitatSchemaVersionV1   = "1.0"
	habitatPersonalQuarterID = "personal-quarter"
	habitatSpecMaxJSONBytes  = 16384

	legacyUtopiaLabelFallback = "旧版住地记录"
)

var (
	habitatNamespacedIDPattern = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$`)
	habitatLocalSlugPattern    = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
)

var (
	validHabitatPlaceArchetypes = map[string]bool{
		"lookout":   true,
		"workshop":  true,
		"garden":    true,
		"waterside": true,
		"hearth":    true,
		"library":   true,
		"courtyard": true,
		"shelter":   true,
	}
	validHabitatSocialModes = map[string]bool{
		"solo":          true,
		"co_present":    true,
		"shared_invite": true,
	}
	validHabitatDayparts = map[string]bool{
		"morning": true,
		"day":     true,
		"dusk":    true,
		"night":   true,
	}
	allHabitatDayparts = []string{"morning", "day", "dusk", "night"}
)

type lifeHabitatCondition struct {
	ParameterKey  string   `json:"parameterKey"`
	AllowedValues []string `json:"allowedValues"`
}

type lifeHabitatParameterOption struct {
	Value   string `json:"value"`
	Label   string `json:"label"`
	Summary string `json:"summary"`
}

type lifeHabitatParameter struct {
	Key          string                       `json:"key"`
	Label        string                       `json:"label"`
	DefaultValue string                       `json:"defaultValue"`
	Options      []lifeHabitatParameterOption `json:"options"`
}

type lifeHabitatPersonalQuarter struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	SensoryTraits string `json:"sensoryTraits"`
}

type lifeHabitatPlace struct {
	ID            string                 `json:"id"`
	Name          string                 `json:"name"`
	Archetype     string                 `json:"archetype"`
	Indoor        bool                   `json:"indoor"`
	SensoryTraits string                 `json:"sensoryTraits"`
	OpenWhen      []lifeHabitatCondition `json:"openWhen"`
}

type lifeHabitatActivity struct {
	ID                 string                 `json:"id"`
	Name               string                 `json:"name"`
	PlaceIDs           []string               `json:"placeIds"`
	SocialMode         string                 `json:"socialMode"`
	AllowedDayparts    []string               `json:"allowedDayparts"`
	When               []lifeHabitatCondition `json:"when"`
	MinDurationMinutes int                    `json:"minDurationMinutes"`
	MaxDurationMinutes int                    `json:"maxDurationMinutes"`
	SceneHint          string                 `json:"sceneHint"`
}

type lifeHabitatEventPreset struct {
	ID                     string  `json:"id"`
	SceneryKind            string  `json:"sceneryKind"`
	Label                  string  `json:"label"`
	Description            string  `json:"description"`
	PlaceID                *string `json:"placeId"`
	DefaultDurationMinutes int     `json:"defaultDurationMinutes"`
}

// @nimi-authority: definition.nimi.runtime.agent-life.utopia
type lifeHabitatSpec struct {
	SchemaVersion   string                     `json:"schemaVersion"`
	HabitatID       string                     `json:"habitatId"`
	Title           string                     `json:"title"`
	ThemeTag        string                     `json:"themeTag"`
	BackdropSummary string                     `json:"backdropSummary"`
	PersonalQuarter lifeHabitatPersonalQuarter `json:"personalQuarter"`
	Places          []lifeHabitatPlace         `json:"places"`
	Activities      []lifeHabitatActivity      `json:"activities"`
	Parameters      []lifeHabitatParameter     `json:"parameters"`
	EventPresets    []lifeHabitatEventPreset   `json:"eventPresets"`
}

func validNamespacedID(value string) bool {
	return len(value) >= 3 && len(value) <= 64 && habitatNamespacedIDPattern.MatchString(value)
}

func validLocalSlug(value string) bool {
	return len(value) >= 1 && len(value) <= 32 && habitatLocalSlugPattern.MatchString(value)
}

func validShortNounLabel(value string) bool {
	if !utf8.ValidString(value) || strings.TrimSpace(value) == "" || strings.TrimSpace(value) != value || len(value) > 48 || utf8.RuneCountInString(value) > 16 {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
		switch r {
		case '.', '!', '?', '。', '！', '？', ';', '；', ':', '：', '\r', '\n', '\t', '<', '>', '[', ']', '{', '}':
			return false
		}
	}
	return true
}

func validDisplaySummary(value string) bool {
	if !utf8.ValidString(value) || strings.TrimSpace(value) != value || len(value) > 480 || utf8.RuneCountInString(value) > 120 {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func validBackdropProse(value string) bool {
	if !utf8.ValidString(value) || strings.TrimSpace(value) == "" || strings.TrimSpace(value) != value || len(value) > 960 || utf8.RuneCountInString(value) > 240 {
		return false
	}
	for _, r := range value {
		if (r < 0x20 && r != '\n') || r == 0x7f {
			return false
		}
	}
	return true
}

func validateHabitatTimezone(tz string) (*time.Location, error) {
	if len(tz) < 1 || len(tz) > 64 || strings.TrimSpace(tz) != tz || strings.EqualFold(tz, "Local") {
		return nil, fmt.Errorf("invalid IANA timezone %q", tz)
	}
	for i := 0; i < len(tz); i++ {
		if tz[i] <= 0x20 || tz[i] >= 0x7f {
			return nil, fmt.Errorf("invalid IANA timezone %q", tz)
		}
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return nil, fmt.Errorf("unknown IANA timezone %q: %w", tz, err)
	}
	return loc, nil
}

func normalizeSlicesInHabitatSpec(spec lifeHabitatSpec) lifeHabitatSpec {
	out := spec
	if out.Places == nil {
		out.Places = []lifeHabitatPlace{}
	} else {
		out.Places = append([]lifeHabitatPlace(nil), out.Places...)
	}
	for i := range out.Places {
		if out.Places[i].OpenWhen == nil {
			out.Places[i].OpenWhen = []lifeHabitatCondition{}
		} else {
			conds := make([]lifeHabitatCondition, len(out.Places[i].OpenWhen))
			for j, c := range out.Places[i].OpenWhen {
				conds[j] = lifeHabitatCondition{ParameterKey: c.ParameterKey, AllowedValues: append([]string(nil), c.AllowedValues...)}
			}
			out.Places[i].OpenWhen = conds
		}
	}
	if out.Activities == nil {
		out.Activities = []lifeHabitatActivity{}
	} else {
		out.Activities = append([]lifeHabitatActivity(nil), out.Activities...)
	}
	for i := range out.Activities {
		out.Activities[i].PlaceIDs = append([]string(nil), out.Activities[i].PlaceIDs...)
		out.Activities[i].AllowedDayparts = append([]string(nil), out.Activities[i].AllowedDayparts...)
		if out.Activities[i].When == nil {
			out.Activities[i].When = []lifeHabitatCondition{}
		} else {
			conds := make([]lifeHabitatCondition, len(out.Activities[i].When))
			for j, c := range out.Activities[i].When {
				conds[j] = lifeHabitatCondition{ParameterKey: c.ParameterKey, AllowedValues: append([]string(nil), c.AllowedValues...)}
			}
			out.Activities[i].When = conds
		}
	}
	if out.Parameters == nil {
		out.Parameters = []lifeHabitatParameter{}
	} else {
		out.Parameters = slices.Clone(out.Parameters)
	}
	for i := range out.Parameters {
		out.Parameters[i].Options = append([]lifeHabitatParameterOption(nil), out.Parameters[i].Options...)
	}
	if out.EventPresets == nil {
		out.EventPresets = []lifeHabitatEventPreset{}
	} else {
		presets := make([]lifeHabitatEventPreset, len(out.EventPresets))
		for i, p := range out.EventPresets {
			presets[i] = p
			if p.PlaceID != nil {
				cp := *p.PlaceID
				presets[i].PlaceID = &cp
			}
		}
		out.EventPresets = presets
	}
	return out
}

// @nimi-authority: rule.nimi.runtime.agent-life.utopia-settings
func validateAndDigestHabitatSpec(spec lifeHabitatSpec) (lifeHabitatSpec, string, error) {
	normalized := normalizeSlicesInHabitatSpec(spec)
	rawJSON, err := json.Marshal(normalized)
	if err != nil {
		return lifeHabitatSpec{}, "", fmt.Errorf("encode habitat spec: %w", err)
	}
	if len(rawJSON) > habitatSpecMaxJSONBytes {
		return lifeHabitatSpec{}, "", fmt.Errorf("habitat spec exceeds %d bytes", habitatSpecMaxJSONBytes)
	}
	if normalized.SchemaVersion != habitatSchemaVersionV1 {
		return lifeHabitatSpec{}, "", fmt.Errorf("unsupported habitat schemaVersion %q", normalized.SchemaVersion)
	}
	if !validNamespacedID(normalized.HabitatID) {
		return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitatId %q", normalized.HabitatID)
	}
	if !validShortNounLabel(normalized.Title) {
		return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat title")
	}
	if !validLocalSlug(normalized.ThemeTag) {
		return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat themeTag %q", normalized.ThemeTag)
	}
	if !validBackdropProse(normalized.BackdropSummary) {
		return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat backdropSummary")
	}
	if normalized.PersonalQuarter.ID != habitatPersonalQuarterID || !validShortNounLabel(normalized.PersonalQuarter.Name) || !validDisplaySummary(normalized.PersonalQuarter.SensoryTraits) {
		return lifeHabitatSpec{}, "", fmt.Errorf("invalid personalQuarter")
	}
	if len(normalized.Parameters) > 4 {
		return lifeHabitatSpec{}, "", fmt.Errorf("habitat parameters exceed 4")
	}
	paramOptions := make(map[string]map[string]bool, len(normalized.Parameters))
	for _, param := range normalized.Parameters {
		if !validLocalSlug(param.Key) || paramOptions[param.Key] != nil || !validShortNounLabel(param.Label) || len(param.Options) < 2 || len(param.Options) > 5 {
			return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat parameter %q", param.Key)
		}
		opts := make(map[string]bool, len(param.Options))
		for _, opt := range param.Options {
			if !validLocalSlug(opt.Value) || opts[opt.Value] || !validShortNounLabel(opt.Label) || !validDisplaySummary(opt.Summary) {
				return lifeHabitatSpec{}, "", fmt.Errorf("invalid option %q in parameter %q", opt.Value, param.Key)
			}
			opts[opt.Value] = true
		}
		if !opts[param.DefaultValue] {
			return lifeHabitatSpec{}, "", fmt.Errorf("parameter %q defaultValue %q is not an option", param.Key, param.DefaultValue)
		}
		paramOptions[param.Key] = opts
	}
	validateConditions := func(conds []lifeHabitatCondition) error {
		seenKeys := make(map[string]bool, len(conds))
		for _, cond := range conds {
			opts := paramOptions[cond.ParameterKey]
			if opts == nil || seenKeys[cond.ParameterKey] || len(cond.AllowedValues) == 0 {
				return fmt.Errorf("invalid parameter condition on %q", cond.ParameterKey)
			}
			seenKeys[cond.ParameterKey] = true
			seenValues := make(map[string]bool, len(cond.AllowedValues))
			for _, val := range cond.AllowedValues {
				if !opts[val] || seenValues[val] {
					return fmt.Errorf("invalid allowedValue %q on parameter %q", val, cond.ParameterKey)
				}
				seenValues[val] = true
			}
		}
		return nil
	}

	if len(normalized.Places) < 1 || len(normalized.Places) > 8 {
		return lifeHabitatSpec{}, "", fmt.Errorf("habitat places count must be 1..8")
	}
	publicPlaces := make(map[string]bool, len(normalized.Places))
	for _, place := range normalized.Places {
		if !validLocalSlug(place.ID) || place.ID == habitatPersonalQuarterID || publicPlaces[place.ID] ||
			!validShortNounLabel(place.Name) || !validHabitatPlaceArchetypes[place.Archetype] || !validDisplaySummary(place.SensoryTraits) {
			return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat place %q", place.ID)
		}
		if err := validateConditions(place.OpenWhen); err != nil {
			return lifeHabitatSpec{}, "", err
		}
		publicPlaces[place.ID] = true
	}

	if len(normalized.Activities) < 2 || len(normalized.Activities) > 24 {
		return lifeHabitatSpec{}, "", fmt.Errorf("habitat activities count must be 2..24")
	}
	seenActivities := make(map[string]bool, len(normalized.Activities))
	hasAllDayFallback := false
	for _, act := range normalized.Activities {
		if !validLocalSlug(act.ID) || seenActivities[act.ID] || !validShortNounLabel(act.Name) ||
			!validHabitatSocialModes[act.SocialMode] || !validDisplaySummary(act.SceneHint) ||
			len(act.PlaceIDs) < 1 || len(act.PlaceIDs) > 4 ||
			len(act.AllowedDayparts) < 1 || len(act.AllowedDayparts) > 4 ||
			act.MinDurationMinutes < 15 || act.MinDurationMinutes > 240 ||
			act.MaxDurationMinutes < act.MinDurationMinutes || act.MaxDurationMinutes > 240 {
			return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat activity %q", act.ID)
		}
		seenActivities[act.ID] = true
		seenPlaces := make(map[string]bool, len(act.PlaceIDs))
		usesPersonalQuarter := false
		for _, pid := range act.PlaceIDs {
			if seenPlaces[pid] {
				return lifeHabitatSpec{}, "", fmt.Errorf("duplicate placeId %q in activity %q", pid, act.ID)
			}
			if pid == habitatPersonalQuarterID {
				usesPersonalQuarter = true
			} else if !publicPlaces[pid] {
				return lifeHabitatSpec{}, "", fmt.Errorf("unknown placeId %q in activity %q", pid, act.ID)
			}
			seenPlaces[pid] = true
		}
		if usesPersonalQuarter && (len(act.PlaceIDs) != 1 || act.SocialMode != "solo") {
			return lifeHabitatSpec{}, "", fmt.Errorf("personal-quarter activity %q must be solo and exclusive to personal-quarter", act.ID)
		}
		seenDayparts := make(map[string]bool, len(act.AllowedDayparts))
		for _, dp := range act.AllowedDayparts {
			if !validHabitatDayparts[dp] || seenDayparts[dp] {
				return lifeHabitatSpec{}, "", fmt.Errorf("invalid daypart %q in activity %q", dp, act.ID)
			}
			seenDayparts[dp] = true
		}
		if err := validateConditions(act.When); err != nil {
			return lifeHabitatSpec{}, "", err
		}
		if usesPersonalQuarter && act.SocialMode == "solo" && len(act.When) == 0 && len(seenDayparts) == 4 {
			hasAllDayFallback = true
		}
	}
	if !hasAllDayFallback {
		return lifeHabitatSpec{}, "", fmt.Errorf("habitat spec must include at least one condition-free all-day solo activity on personal-quarter")
	}

	if len(normalized.EventPresets) > 8 {
		return lifeHabitatSpec{}, "", fmt.Errorf("habitat eventPresets exceed 8")
	}
	seenPresets := make(map[string]bool, len(normalized.EventPresets))
	for _, preset := range normalized.EventPresets {
		if !validLocalSlug(preset.ID) || seenPresets[preset.ID] ||
			!validLocalSlug(preset.SceneryKind) || !validShortNounLabel(preset.Label) ||
			!validDisplaySummary(preset.Description) ||
			preset.DefaultDurationMinutes < 30 || preset.DefaultDurationMinutes > 720 {
			return lifeHabitatSpec{}, "", fmt.Errorf("invalid habitat eventPreset %q", preset.ID)
		}
		if preset.PlaceID != nil && !publicPlaces[*preset.PlaceID] {
			return lifeHabitatSpec{}, "", fmt.Errorf("eventPreset %q references unknown public place %q", preset.ID, *preset.PlaceID)
		}
		seenPresets[preset.ID] = true
	}

	canonical, err := canonicalizeSourceMaterializationJCS(normalized)
	if err != nil {
		return lifeHabitatSpec{}, "", fmt.Errorf("canonicalize habitat spec: %w", err)
	}
	if len(canonical) > habitatSpecMaxJSONBytes {
		return lifeHabitatSpec{}, "", fmt.Errorf("canonical habitat spec exceeds %d bytes", habitatSpecMaxJSONBytes)
	}
	return normalized, "sha256:" + sha256HexBytes(canonical), nil
}

func (spec lifeHabitatSpec) defaultParameterValues() map[string]string {
	values := make(map[string]string, len(spec.Parameters))
	for _, p := range spec.Parameters {
		values[p.Key] = p.DefaultValue
	}
	return values
}

func (spec lifeHabitatSpec) resolveParameters(overrides map[string]string, strict bool) (map[string]string, error) {
	resolved := spec.defaultParameterValues()
	if len(overrides) == 0 {
		return resolved, nil
	}
	optionLookup := make(map[string]map[string]bool, len(spec.Parameters))
	for _, p := range spec.Parameters {
		opts := make(map[string]bool, len(p.Options))
		for _, o := range p.Options {
			opts[o.Value] = true
		}
		optionLookup[p.Key] = opts
	}
	for k, v := range overrides {
		opts := optionLookup[k]
		if opts == nil || !opts[v] {
			if strict {
				return nil, fmt.Errorf("invalid parameter %q=%q for habitat %q", k, v, spec.HabitatID)
			}
			continue
		}
		resolved[k] = v
	}
	return resolved, nil
}

func evalHabitatConditions(conds []lifeHabitatCondition, params map[string]string) bool {
	for _, cond := range conds {
		val := params[cond.ParameterKey]
		if !slices.Contains(cond.AllowedValues, val) {
			return false
		}
	}
	return true
}

func evalHabitatDaypart(at time.Time, tz string) string {
	loc, err := time.LoadLocation(tz)
	if err != nil || tz == "" {
		loc = time.UTC
	}
	hour := at.In(loc).Hour()
	switch {
	case hour >= 5 && hour <= 10:
		return "morning"
	case hour >= 11 && hour <= 16:
		return "day"
	case hour >= 17 && hour <= 20:
		return "dusk"
	default:
		return "night"
	}
}

func (spec lifeHabitatSpec) evalOpenPlaceIDs(params map[string]string) []string {
	open := make([]string, 0, len(spec.Places))
	for _, place := range spec.Places {
		if evalHabitatConditions(place.OpenWhen, params) {
			open = append(open, place.ID)
		}
	}
	return open
}

func (spec lifeHabitatSpec) placeLabel(placeID string) string {
	if placeID == habitatPersonalQuarterID {
		return spec.PersonalQuarter.Name
	}
	for _, p := range spec.Places {
		if p.ID == placeID {
			return p.Name
		}
	}
	return ""
}

func (spec lifeHabitatSpec) activityByID(activityID string) (lifeHabitatActivity, bool) {
	for _, a := range spec.Activities {
		if a.ID == activityID {
			return a, true
		}
	}
	return lifeHabitatActivity{}, false
}

func (spec lifeHabitatSpec) eventPresetByID(presetID string) (lifeHabitatEventPreset, bool) {
	for _, p := range spec.EventPresets {
		if p.ID == presetID {
			return p, true
		}
	}
	return lifeHabitatEventPreset{}, false
}

func habitatSpecFromProto(pb *runtimev1.LocalAppUtopiaHabitatSpec) (lifeHabitatSpec, error) {
	if pb == nil || len(pb.ProtoReflect().GetUnknown()) != 0 {
		return lifeHabitatSpec{}, fmt.Errorf("habitat spec is required")
	}
	if pb.PersonalQuarter == nil || len(pb.PersonalQuarter.ProtoReflect().GetUnknown()) != 0 {
		return lifeHabitatSpec{}, fmt.Errorf("personalQuarter is required")
	}
	convertConds := func(items []*runtimev1.LocalAppUtopiaParameterCondition) ([]lifeHabitatCondition, error) {
		out := make([]lifeHabitatCondition, 0, len(items))
		for _, item := range items {
			if item == nil || len(item.ProtoReflect().GetUnknown()) != 0 {
				return nil, fmt.Errorf("invalid parameter condition")
			}
			out = append(out, lifeHabitatCondition{
				ParameterKey:  item.GetParameterKey(),
				AllowedValues: append([]string(nil), item.GetAllowedValues()...),
			})
		}
		return out, nil
	}
	places := make([]lifeHabitatPlace, 0, len(pb.GetPlaces()))
	for _, p := range pb.GetPlaces() {
		if p == nil || len(p.ProtoReflect().GetUnknown()) != 0 {
			return lifeHabitatSpec{}, fmt.Errorf("invalid place spec")
		}
		conds, err := convertConds(p.GetOpenWhen())
		if err != nil {
			return lifeHabitatSpec{}, err
		}
		places = append(places, lifeHabitatPlace{
			ID:            p.GetId(),
			Name:          p.GetName(),
			Archetype:     p.GetArchetype(),
			Indoor:        p.GetIndoor(),
			SensoryTraits: p.GetSensoryTraits(),
			OpenWhen:      conds,
		})
	}
	activities := make([]lifeHabitatActivity, 0, len(pb.GetActivities()))
	for _, a := range pb.GetActivities() {
		if a == nil || len(a.ProtoReflect().GetUnknown()) != 0 {
			return lifeHabitatSpec{}, fmt.Errorf("invalid activity spec")
		}
		conds, err := convertConds(a.GetWhen())
		if err != nil {
			return lifeHabitatSpec{}, err
		}
		activities = append(activities, lifeHabitatActivity{
			ID:                 a.GetId(),
			Name:               a.GetName(),
			PlaceIDs:           append([]string(nil), a.GetPlaceIds()...),
			SocialMode:         a.GetSocialMode(),
			AllowedDayparts:    append([]string(nil), a.GetAllowedDayparts()...),
			When:               conds,
			MinDurationMinutes: int(a.GetMinDurationMinutes()),
			MaxDurationMinutes: int(a.GetMaxDurationMinutes()),
			SceneHint:          a.GetSceneHint(),
		})
	}
	params := make([]lifeHabitatParameter, 0, len(pb.GetParameters()))
	for _, param := range pb.GetParameters() {
		if param == nil || len(param.ProtoReflect().GetUnknown()) != 0 {
			return lifeHabitatSpec{}, fmt.Errorf("invalid parameter spec")
		}
		opts := make([]lifeHabitatParameterOption, 0, len(param.GetOptions()))
		for _, opt := range param.GetOptions() {
			if opt == nil || len(opt.ProtoReflect().GetUnknown()) != 0 {
				return lifeHabitatSpec{}, fmt.Errorf("invalid parameter option")
			}
			opts = append(opts, lifeHabitatParameterOption{
				Value:   opt.GetValue(),
				Label:   opt.GetLabel(),
				Summary: opt.GetSummary(),
			})
		}
		params = append(params, lifeHabitatParameter{
			Key:          param.GetKey(),
			Label:        param.GetLabel(),
			DefaultValue: param.GetDefaultValue(),
			Options:      opts,
		})
	}
	presets := make([]lifeHabitatEventPreset, 0, len(pb.GetEventPresets()))
	for _, ep := range pb.GetEventPresets() {
		if ep == nil || len(ep.ProtoReflect().GetUnknown()) != 0 {
			return lifeHabitatSpec{}, fmt.Errorf("invalid event preset")
		}
		var placeID *string
		if ep.PlaceId != nil {
			v := ep.GetPlaceId()
			placeID = &v
		}
		presets = append(presets, lifeHabitatEventPreset{
			ID:                     ep.GetId(),
			SceneryKind:            ep.GetSceneryKind(),
			Label:                  ep.GetLabel(),
			Description:            ep.GetDescription(),
			PlaceID:                placeID,
			DefaultDurationMinutes: int(ep.GetDefaultDurationMinutes()),
		})
	}
	return lifeHabitatSpec{
		SchemaVersion:   pb.GetSchemaVersion(),
		HabitatID:       pb.GetHabitatId(),
		Title:           pb.GetTitle(),
		ThemeTag:        pb.GetThemeTag(),
		BackdropSummary: pb.GetBackdropSummary(),
		PersonalQuarter: lifeHabitatPersonalQuarter{
			ID:            pb.PersonalQuarter.GetId(),
			Name:          pb.PersonalQuarter.GetName(),
			SensoryTraits: pb.PersonalQuarter.GetSensoryTraits(),
		},
		Places:       places,
		Activities:   activities,
		Parameters:   params,
		EventPresets: presets,
	}, nil
}

func (spec lifeHabitatSpec) toProto() *runtimev1.LocalAppUtopiaHabitatSpec {
	convertConds := func(conds []lifeHabitatCondition) []*runtimev1.LocalAppUtopiaParameterCondition {
		out := make([]*runtimev1.LocalAppUtopiaParameterCondition, 0, len(conds))
		for _, c := range conds {
			out = append(out, &runtimev1.LocalAppUtopiaParameterCondition{
				ParameterKey:  c.ParameterKey,
				AllowedValues: append([]string(nil), c.AllowedValues...),
			})
		}
		return out
	}
	places := make([]*runtimev1.LocalAppUtopiaPlaceSpec, 0, len(spec.Places))
	for _, p := range spec.Places {
		places = append(places, &runtimev1.LocalAppUtopiaPlaceSpec{
			Id:            p.ID,
			Name:          p.Name,
			Archetype:     p.Archetype,
			Indoor:        p.Indoor,
			SensoryTraits: p.SensoryTraits,
			OpenWhen:      convertConds(p.OpenWhen),
		})
	}
	activities := make([]*runtimev1.LocalAppUtopiaActivitySpec, 0, len(spec.Activities))
	for _, a := range spec.Activities {
		activities = append(activities, &runtimev1.LocalAppUtopiaActivitySpec{
			Id:                 a.ID,
			Name:               a.Name,
			PlaceIds:           append([]string(nil), a.PlaceIDs...),
			SocialMode:         a.SocialMode,
			AllowedDayparts:    append([]string(nil), a.AllowedDayparts...),
			When:               convertConds(a.When),
			MinDurationMinutes: int32(a.MinDurationMinutes),
			MaxDurationMinutes: int32(a.MaxDurationMinutes),
			SceneHint:          a.SceneHint,
		})
	}
	params := make([]*runtimev1.LocalAppUtopiaParameterSpec, 0, len(spec.Parameters))
	for _, param := range spec.Parameters {
		opts := make([]*runtimev1.LocalAppUtopiaParameterOption, 0, len(param.Options))
		for _, o := range param.Options {
			opts = append(opts, &runtimev1.LocalAppUtopiaParameterOption{
				Value:   o.Value,
				Label:   o.Label,
				Summary: o.Summary,
			})
		}
		params = append(params, &runtimev1.LocalAppUtopiaParameterSpec{
			Key:          param.Key,
			Label:        param.Label,
			DefaultValue: param.DefaultValue,
			Options:      opts,
		})
	}
	presets := make([]*runtimev1.LocalAppUtopiaEventPresetSpec, 0, len(spec.EventPresets))
	for _, ep := range spec.EventPresets {
		item := &runtimev1.LocalAppUtopiaEventPresetSpec{
			Id:                     ep.ID,
			SceneryKind:            ep.SceneryKind,
			Label:                  ep.Label,
			Description:            ep.Description,
			DefaultDurationMinutes: int32(ep.DefaultDurationMinutes),
		}
		if ep.PlaceID != nil {
			v := *ep.PlaceID
			item.PlaceId = &v
		}
		presets = append(presets, item)
	}
	return &runtimev1.LocalAppUtopiaHabitatSpec{
		SchemaVersion:   spec.SchemaVersion,
		HabitatId:       spec.HabitatID,
		Title:           spec.Title,
		ThemeTag:        spec.ThemeTag,
		BackdropSummary: spec.BackdropSummary,
		PersonalQuarter: &runtimev1.LocalAppUtopiaPersonalQuarterSpec{
			Id:            spec.PersonalQuarter.ID,
			Name:          spec.PersonalQuarter.Name,
			SensoryTraits: spec.PersonalQuarter.SensoryTraits,
		},
		Places:       places,
		Activities:   activities,
		Parameters:   params,
		EventPresets: presets,
	}
}

func strPtr(v string) *string { return &v }

// The Runtime can plan private and public activity before an app supplies a space.
func defaultLifeSpaceSpec() lifeHabitatSpec {
	return lifeHabitatSpec{
		SchemaVersion:   habitatSchemaVersionV1,
		HabitatID:       "nimi.life.home",
		Title:           "住地",
		ThemeTag:        "shelter",
		BackdropSummary: "一处可独处或与伙伴相聚的住地。",
		PersonalQuarter: lifeHabitatPersonalQuarter{ID: habitatPersonalQuarterID, Name: "私人休息室"},
		Places: []lifeHabitatPlace{
			{ID: "commons", Name: "公共起居室", Archetype: "shelter", Indoor: true},
		},
		Activities: []lifeHabitatActivity{
			{ID: "rest", Name: "休息", PlaceIDs: []string{habitatPersonalQuarterID}, SocialMode: "solo",
				AllowedDayparts: allHabitatDayparts, MinDurationMinutes: 20, MaxDurationMinutes: 120},
			{ID: "spend-time", Name: "消磨时间", PlaceIDs: []string{"commons"}, SocialMode: "co_present",
				AllowedDayparts: allHabitatDayparts, MinDurationMinutes: 15, MaxDurationMinutes: 120},
			{ID: "meet", Name: "相聚", PlaceIDs: []string{"commons"}, SocialMode: "shared_invite",
				AllowedDayparts: allHabitatDayparts, MinDurationMinutes: 15, MaxDurationMinutes: 120},
		},
	}
}
