package capabilitydriver

import (
	"fmt"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"google.golang.org/protobuf/types/known/structpb"
)

// RecipeDescriptor declares the Driver-owned execution metadata for one
// canonical local recipe or engine primitive (D-07). PrepareLoadout resolves
// recipe identity, default options, supported features, and slot topology
// directly from the capabilitydriver Registry — never from static aicatalog.
type RecipeDescriptor struct {
	RecipeID           string
	RecipeRevision     string
	Title              string
	CapabilityContract string
	Identity           Identity
	DefaultOptions     map[string]any
	SupportedFeatures  []string
	SlotDisplayLabels  map[string]string
}

// Clone returns a deep copy of d.
func (d RecipeDescriptor) Clone() RecipeDescriptor {
	out := RecipeDescriptor{
		RecipeID:           d.RecipeID,
		RecipeRevision:     d.RecipeRevision,
		Title:              d.Title,
		CapabilityContract: d.CapabilityContract,
		Identity:           d.Identity,
		SupportedFeatures:  append([]string(nil), d.SupportedFeatures...),
	}
	if d.DefaultOptions != nil {
		out.DefaultOptions = cloneRecipeOptionsMap(d.DefaultOptions)
	}
	if d.SlotDisplayLabels != nil {
		out.SlotDisplayLabels = make(map[string]string, len(d.SlotDisplayLabels))
		for k, v := range d.SlotDisplayLabels {
			out.SlotDisplayLabels[k] = v
		}
	}
	return out
}

// SlotDisplayLabel returns the Driver-owned display label for a projected slot,
// preferring an explicit descriptor override and falling back to the projected
// requirement's DisplayLabel.
func (d RecipeDescriptor) SlotDisplayLabel(requirement *LocalCapabilityRequirement) string {
	if requirement == nil {
		return ""
	}
	if label := strings.TrimSpace(d.SlotDisplayLabels[requirement.GetRequirementId()]); label != "" {
		return label
	}
	return strings.TrimSpace(requirement.GetDisplayLabel())
}

// RecipeCatalogDriver is implemented by local RecipeDrivers that own one or
// more canonical recipe or primitive descriptors (D-07).
type RecipeCatalogDriver interface {
	RecipeDriver
	DeclaredRecipes(capabilityContract string, identity Identity) []RecipeDescriptor
}

func cloneRecipeOptionsMap(in map[string]any) map[string]any {
	if in == nil {
		return nil
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = cloneRecipeOptionValue(v)
	}
	return out
}

func cloneRecipeOptionValue(v any) any {
	switch typed := v.(type) {
	case map[string]any:
		return cloneRecipeOptionsMap(typed)
	case []any:
		cp := make([]any, len(typed))
		for i := range typed {
			cp[i] = cloneRecipeOptionValue(typed[i])
		}
		return cp
	case []string:
		return append([]string(nil), typed...)
	default:
		return v
	}
}

func normalizeRecipeStringSet(values []string) []string {
	if len(values) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	sort.Strings(out)
	return out
}

func recipeStringSetsEqual(left, right []string) bool {
	left = normalizeRecipeStringSet(left)
	right = normalizeRecipeStringSet(right)
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i] != right[i] {
			return false
		}
	}
	return true
}

func (registry *Registry) indexDeclaredRecipes() error {
	if registry == nil {
		return nil
	}
	recipes := make(map[string]RecipeDescriptor)
	// Sort registration keys for deterministic indexing and error reporting.
	keys := make([]RegistrationKey, 0, len(registry.drivers))
	for key := range registry.drivers {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].CapabilityContract != keys[j].CapabilityContract {
			return keys[i].CapabilityContract < keys[j].CapabilityContract
		}
		if keys[i].Identity.ImplementationID != keys[j].Identity.ImplementationID {
			return keys[i].Identity.ImplementationID < keys[j].Identity.ImplementationID
		}
		if keys[i].Identity.DriverID != keys[j].Identity.DriverID {
			return keys[i].Identity.DriverID < keys[j].Identity.DriverID
		}
		return keys[i].Identity.DriverDialect < keys[j].Identity.DriverDialect
	})
	for _, key := range keys {
		driver := registry.drivers[key]
		catalogDriver, ok := driver.(RecipeCatalogDriver)
		if !ok {
			continue
		}
		for _, raw := range catalogDriver.DeclaredRecipes(key.CapabilityContract, key.Identity) {
			desc := raw.Clone()
			desc.RecipeID = strings.TrimSpace(desc.RecipeID)
			desc.RecipeRevision = strings.TrimSpace(desc.RecipeRevision)
			if desc.RecipeRevision == "" {
				desc.RecipeRevision = "1"
			}
			desc.Title = strings.TrimSpace(desc.Title)
			if desc.CapabilityContract == "" {
				desc.CapabilityContract = key.CapabilityContract
			}
			if desc.Identity == (Identity{}) {
				desc.Identity = key.Identity
			}
			desc.SupportedFeatures = normalizeRecipeStringSet(desc.SupportedFeatures)
			if desc.RecipeID == "" {
				return fmt.Errorf("capabilitydriver registry: driver %s/%s declared empty recipe_id", key.CapabilityContract, key.Identity.DriverID)
			}
			if existing, dup := recipes[desc.RecipeID]; dup {
				return fmt.Errorf("capabilitydriver registry: duplicate recipe_id %q (%s vs %s)", desc.RecipeID, existing.Identity.DriverDialect, desc.Identity.DriverDialect)
			}
			recipes[desc.RecipeID] = desc
		}
	}
	registry.recipes = recipes
	return nil
}

// ResolveRecipe resolves one Driver-owned recipe or engine primitive directly
// from the Registry with zero static aicatalog dependency (D-07).
func (registry *Registry) ResolveRecipe(recipeID string) (RecipeDescriptor, Driver, bool) {
	if registry == nil {
		return RecipeDescriptor{}, nil, false
	}
	id := strings.TrimSpace(recipeID)
	if id == "" {
		return RecipeDescriptor{}, nil, false
	}
	desc, ok := registry.recipes[id]
	if !ok {
		return RecipeDescriptor{}, nil, false
	}
	driver, reason := registry.Resolve(desc.CapabilityContract, desc.Identity)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		return RecipeDescriptor{}, nil, false
	}
	return desc.Clone(), driver, true
}

// Recipes returns a deterministic sorted copy of all Driver-owned recipe
// descriptors registered in registry.
func (registry *Registry) Recipes() []RecipeDescriptor {
	if registry == nil || len(registry.recipes) == 0 {
		return nil
	}
	out := make([]RecipeDescriptor, 0, len(registry.recipes))
	for _, desc := range registry.recipes {
		out = append(out, desc.Clone())
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].RecipeID < out[j].RecipeID
	})
	return out
}

// ValidateTopology performs startup Driver topology self-consistency validation
// without consulting aicatalog (D-07). Every declared recipe must resolve to a
// registered RecipeDriver, agree on supported features, and project non-empty
// slot requirements with canonical presence and non-empty display labels.
func (registry *Registry) ValidateTopology() error {
	if registry == nil {
		return fmt.Errorf("capabilitydriver topology: registry is nil")
	}
	recipes := registry.Recipes()
	if len(recipes) == 0 {
		return fmt.Errorf("capabilitydriver topology: no driver recipes registered")
	}
	for _, desc := range recipes {
		if !aicapabilities.IsCanonicalCatalogCapability(desc.CapabilityContract) {
			return fmt.Errorf("capabilitydriver topology: recipe %q has non-canonical capability %q", desc.RecipeID, desc.CapabilityContract)
		}
		driver, reason := registry.Resolve(desc.CapabilityContract, desc.Identity)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
			return fmt.Errorf("capabilitydriver topology: recipe %q driver unavailable: %s", desc.RecipeID, reason.String())
		}
		recipeDriver, ok := driver.(RecipeDriver)
		if !ok {
			return fmt.Errorf("capabilitydriver topology: recipe %q driver does not implement RecipeDriver", desc.RecipeID)
		}
		implFeatures, featureReason := recipeDriver.ImplementationSupportedFeatures(desc.RecipeID)
		if featureReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return fmt.Errorf("capabilitydriver topology: recipe %q feature declaration failed: %s", desc.RecipeID, featureReason.String())
		}
		implFeatures = normalizeRecipeStringSet(implFeatures)
		if !recipeStringSetsEqual(desc.SupportedFeatures, implFeatures) {
			return fmt.Errorf("capabilitydriver topology: recipe %q declared supported_features %v do not match driver %v", desc.RecipeID, desc.SupportedFeatures, implFeatures)
		}
		options, err := structpb.NewStruct(desc.DefaultOptions)
		if err != nil {
			return fmt.Errorf("capabilitydriver topology: recipe %q default_options: %w", desc.RecipeID, err)
		}
		requirements, projReason := recipeDriver.ProjectRecipe(desc.RecipeID, options, implFeatures)
		if projReason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return fmt.Errorf("capabilitydriver topology: recipe %q projection failed: %s", desc.RecipeID, projReason.String())
		}
		if len(requirements) == 0 {
			return fmt.Errorf("capabilitydriver topology: recipe %q projected zero requirements", desc.RecipeID)
		}
		featureSet := make(map[string]struct{}, len(implFeatures))
		for _, feature := range implFeatures {
			featureSet[feature] = struct{}{}
		}
		seenSlots := make(map[string]struct{}, len(requirements))
		for _, requirement := range requirements {
			if requirement == nil || strings.TrimSpace(requirement.GetRequirementId()) == "" {
				return fmt.Errorf("capabilitydriver topology: recipe %q projected empty requirement", desc.RecipeID)
			}
			slotID := requirement.GetRequirementId()
			if _, dup := seenSlots[slotID]; dup {
				return fmt.Errorf("capabilitydriver topology: recipe %q projected duplicate requirement %q", desc.RecipeID, slotID)
			}
			seenSlots[slotID] = struct{}{}
			if desc.SlotDisplayLabel(requirement) == "" {
				return fmt.Errorf("capabilitydriver topology: recipe %q slot %q has empty display label", desc.RecipeID, slotID)
			}
			condFeatures := normalizeRecipeStringSet(requirement.GetConditionalFeatures())
			switch requirement.GetPresence() {
			case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED:
				if len(condFeatures) != 0 {
					return fmt.Errorf("capabilitydriver topology: recipe %q required slot %q has conditional features", desc.RecipeID, slotID)
				}
			case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL:
				if len(condFeatures) == 0 {
					return fmt.Errorf("capabilitydriver topology: recipe %q optional-conditional slot %q has no trigger features", desc.RecipeID, slotID)
				}
				for _, f := range condFeatures {
					if _, ok := featureSet[f]; !ok {
						return fmt.Errorf("capabilitydriver topology: recipe %q slot %q references unsupported feature %q", desc.RecipeID, slotID, f)
					}
				}
			default:
				return fmt.Errorf("capabilitydriver topology: recipe %q slot %q has invalid presence", desc.RecipeID, slotID)
			}
		}
	}
	return nil
}
