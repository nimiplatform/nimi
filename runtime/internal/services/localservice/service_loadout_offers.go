package localservice

import (
	"context"
	"fmt"
	"sort"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func (s *Service) ListLoadoutRecipes(ctx context.Context, request *runtimev1.ListLoadoutRecipesRequest) (*runtimev1.ListLoadoutRecipesResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	contract := ""
	if request != nil {
		contract = strings.TrimSpace(request.GetCapabilityContract())
	}
	hostProfile := collectDeviceProfile(ctx)
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	if s.capabilityDrivers == nil {
		return &runtimev1.ListLoadoutRecipesResponse{Recipes: []*runtimev1.LoadoutRecipeDescriptor{}}, nil
	}
	items := make([]*runtimev1.LoadoutRecipeDescriptor, 0)
	for _, recipe := range s.capabilityDrivers.Recipes() {
		if err := ctx.Err(); err != nil {
			return nil, status.FromContextError(err).Err()
		}
		if contract != "" && recipe.CapabilityContract != contract {
			continue
		}
		options, err := structpb.NewStruct(recipe.DefaultOptions)
		if err != nil {
			return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_LOADOUT_CATALOG_SCHEMA_INVALID, err.Error(), nil)
		}
		authoringFeatures := normalizeStableStringSet(recipe.SupportedFeatures)
		identity := recipe.Identity
		applicability := runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED
		reasons := []runtimev1.ReasonCode{}
		var contextDriver capabilitydriver.TextContextOptionDriver
		if driver, reason := s.capabilityDrivers.Resolve(recipe.CapabilityContract, identity); reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED && driver != nil {
			contextDriver, _ = driver.(capabilitydriver.TextContextOptionDriver)
			// @nimi-authority: rule.nimi.runtime.local-compute.vevo2-macos-cpu
			// A CPU weight offer alone cannot establish support for a recipe.
			switch driver.(type) {
			case capabilitydriver.VeVo2AudioCppDriver, capabilitydriver.GNMTrackDriver:
				if _, _, supported := localEnvironmentTargetForDriver(driver, localEnvironmentHostProfileFromDeviceProfile(hostProfile)); !supported {
					applicability = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED
					reasons = append(reasons, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE)
				}
			}

			if hostDriver, ok := driver.(capabilitydriver.HostPlatformRecipeDriver); ok {
				platformTuple := strings.ToLower(strings.TrimSpace(localRuntimeGOOS)) + "/" + strings.ToLower(strings.TrimSpace(localRuntimeGOARCH))
				if _, hostReason := hostDriver.ProjectRecipeForHost(recipe.RecipeID, options, authoringFeatures, platformTuple); hostReason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_DRIVER_DIALECT_UNSUPPORTED {
					applicability = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED
					reasons = append(reasons, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE)
				}
			}
		} else {
			applicability = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN
			reasons = append(reasons, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE)
		}
		var requirements []*capabilitydriver.LocalCapabilityRequirement
		var implementationFeatures []string
		if applicability == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED {
			// An unsupported host still lists the recipe and its Driver-owned slots.
			// The host-neutral projection is display-only; Prepare keeps the exact
			// host gate in projectRecipe.
			driver, _ := s.capabilityDrivers.Resolve(recipe.CapabilityContract, identity)
			recipeDriver, ok := driver.(capabilitydriver.RecipeDriver)
			if !ok {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout Driver does not support recipe projection", nil)
			}
			var reason runtimev1.LocalCapabilityReason
			implementationFeatures, reason = recipeDriver.ImplementationSupportedFeatures(recipe.RecipeID)
			implementationFeatures = normalizeStableStringSet(implementationFeatures)
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || !stableStringSetsEqual(authoringFeatures, implementationFeatures) {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout recipe feature metadata does not match its exact Driver declaration", nil)
			}
			requirements, reason = recipeDriver.ProjectRecipe(recipe.RecipeID, options, implementationFeatures)
			if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) == 0 {
				return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout recipe has no displayable slot projection", nil)
			}
			requirements = cloneLocalCapabilityRequirements(requirements)
		} else {
			_, requirements, implementationFeatures, err = s.projectRecipe(
				recipe.RecipeID,
				recipe.CapabilityContract,
				identity.Proto(),
				options,
				authoringFeatures,
			)
			if err != nil {
				return nil, err
			}
		}
		projected, err := s.projectLoadoutRecipeDescriptor(recipe, requirements, implementationFeatures, hostProfile, applicability, reasons, contextDriver)
		if err != nil {
			return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_LOADOUT_CATALOG_SCHEMA_INVALID, err.Error(), nil)
		}
		items = append(items, projected)
	}
	sortLoadoutRecipeRecommendations(items)
	return &runtimev1.ListLoadoutRecipesResponse{Recipes: items}, nil
}

func (s *Service) recommendHostVariantForSlot(variantIDs []string, profile *runtimev1.LocalDeviceProfile) ([]string, []string) {
	if s.localProviderCatalog == nil || len(variantIDs) == 0 {
		return nil, nil
	}
	variantID, ok := s.localProviderCatalog.RecommendVariantForHost(variantIDs, profile)
	if !ok {
		return nil, nil
	}
	variant, found := s.localCatalogVariant(variantID)
	if !found {
		return nil, nil
	}
	paths := append([]string(nil), variant.Files...)
	sort.Strings(paths)
	files := make([]*runtimev1.ModelAssetFile, 0, len(paths))
	for _, path := range paths {
		files = append(files, &runtimev1.ModelAssetFile{RelativePath: path, Sha256: variant.Hashes[path]})
	}
	contentID := modelAssetContentID(files)
	if contentID == "" {
		return nil, nil
	}
	return []string{variantID}, []string{contentID}
}

func (s *Service) projectLoadoutRecipeDescriptor(
	recipe capabilitydriver.RecipeDescriptor,
	requirements []*capabilitydriver.LocalCapabilityRequirement,
	implementationFeatures []string,
	hostProfile *runtimev1.LocalDeviceProfile,
	applicability runtimev1.LocalRecommendationApplicability,
	reasons []runtimev1.ReasonCode,
	contextDriver capabilitydriver.TextContextOptionDriver,
) (*runtimev1.LoadoutRecipeDescriptor, error) {
	options, err := structpb.NewStruct(recipe.DefaultOptions)
	if err != nil {
		return nil, err
	}
	var contextOptions *recipeContextOptions
	if contextDriver != nil {
		contextOptions = &recipeContextOptions{defaults: options, driver: contextDriver}
	}
	recommendedOptions := proto.Clone(options).(*structpb.Struct)
	contextSlot := ""
	result := &runtimev1.LoadoutRecipeDescriptor{
		RecipeId:                        recipe.RecipeID,
		Revision:                        recipe.RecipeRevision,
		Title:                           recipe.Title,
		CapabilityContract:              recipe.CapabilityContract,
		Implementation:                  recipe.Identity.Proto(),
		DefaultOptions:                  options,
		ImplementationSupportedFeatures: append([]string(nil), implementationFeatures...),
		Applicability:                   applicability,
		Reasons:                         append([]runtimev1.ReasonCode(nil), reasons...),
	}
	for _, requirement := range requirements {
		slotID := requirement.GetRequirementId()
		displayLabel := recipe.SlotDisplayLabel(requirement)
		if displayLabel == "" {
			displayLabel = slotID
		}
		var contract *structpb.Struct
		if requirement.GetCompatibilityConstraints() != nil {
			contract = proto.Clone(requirement.GetCompatibilityConstraints()).(*structpb.Struct)
		} else {
			contract = &structpb.Struct{}
		}
		var candidateVariantIDs []string
		if s.localProviderCatalog != nil {
			if slotRec, ok := s.localProviderCatalog.RecommendedSlotForRecipe(recipe.RecipeID, slotID); ok {
				candidateVariantIDs = slotRec.RecommendedVariantIDs
			}
		}
		hostVariantIDs, hostContentIDs := s.recommendHostVariantForSlot(candidateVariantIDs, hostProfile)
		offers, err := s.projectRecipeSlotOffers(
			candidateVariantIDs,
			hostProfile,
			contextOptions,
		)
		if err != nil {
			return nil, err
		}
		var recommendedContextFit *runtimev1.LoadoutRecipeContextFit
		if len(hostVariantIDs) == 1 {
			recommendedContextFit, err = s.recipeContextFit(hostVariantIDs[0], hostProfile, contextOptions)
			if err != nil {
				return nil, err
			}
		}
		if recommendedContextFit != nil {
			if contextSlot != "" {
				return nil, fmt.Errorf("recipe slots %q and %q both set the recommended context", contextSlot, slotID)
			}
			contextSlot = slotID
			recommendedOptions = recommendedContextFit.GetRecommendedOptions()
		}
		slotApplicability, slotReasons := recipeSlotApplicability(offers)
		result.Slots = append(result.Slots, &runtimev1.LoadoutRecipeSlotDescriptor{
			SlotId:                slotID,
			DisplayLabel:          displayLabel,
			RecommendedContentIds: hostContentIDs,
			ModelContract:         contract,
			RecommendedVariantIds: hostVariantIDs,
			Offers:                offers,
			Presence:              requirement.GetPresence(),
			ConditionalFeatures:   append([]string(nil), requirement.GetConditionalFeatures()...),
			Applicability:         slotApplicability,
			Reasons:               slotReasons,
			RecommendedContextFit: recommendedContextFit,
		})
	}
	result.RecommendedOptions = recommendedOptions
	reduceRecipeApplicability(result)
	return result, nil
}

// recipeContextOptions is what a recipe needs to express a context fit: its
// default options and the Driver that owns the context-size option.
type recipeContextOptions struct {
	defaults *structpb.Struct
	driver   capabilitydriver.TextContextOptionDriver
}

// recipeContextFit projects the model-catalog r061 context fit of one catalog
// variant on the captured host, or nil when the variant has no context
// evidence, does not fit at the reference context, or the recipe's Driver
// owns no context-size option.
// @nimi-authority: rule.nimi.runtime.model-catalog.r061
func (s *Service) recipeContextFit(variantID string, hostProfile *runtimev1.LocalDeviceProfile, context *recipeContextOptions) (*runtimev1.LoadoutRecipeContextFit, error) {
	if s.localProviderCatalog == nil || context == nil || context.driver == nil || context.defaults == nil {
		return nil, nil
	}
	fit, ok := s.localProviderCatalog.ContextFitForHost(variantID, hostProfile)
	if !ok {
		return nil, nil
	}
	options, err := context.driver.RecommendedTextContextOptions(context.defaults, fit.RecommendedContextSize, fit.AuthoredContextSize)
	if err != nil {
		return nil, fmt.Errorf("variant %q recommended context: %w", variantID, err)
	}
	return &runtimev1.LoadoutRecipeContextFit{
		AuthoredContextSize:    fit.AuthoredContextSize,
		RecommendedContextSize: fit.RecommendedContextSize,
		RecommendedOptions:     options,
	}, nil
}

func recipeApplicabilityRank(value runtimev1.LocalRecommendationApplicability) int {
	switch value {
	case runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED:
		return 0
	case runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN:
		return 1
	default:
		return 2
	}
}

func sortLoadoutRecipeRecommendations(items []*runtimev1.LoadoutRecipeDescriptor) {
	sort.SliceStable(items, func(i, j int) bool {
		return recipeApplicabilityRank(items[i].GetApplicability()) < recipeApplicabilityRank(items[j].GetApplicability())
	})
}

type rankedRecipeSlotOffer struct {
	offer             catalogOffer
	applicability     runtimev1.LocalRecommendationApplicability
	reasons           []runtimev1.ReasonCode
	canonicalOrdinal  int
	hasCanonicalOrder bool
	contextFit        *runtimev1.LoadoutRecipeContextFit
}

func (s *Service) projectRecipeSlotOffers(
	variantIDs []string,
	hostProfile *runtimev1.LocalDeviceProfile,
	context *recipeContextOptions,
) ([]*runtimev1.LoadoutRecipeOfferDescriptor, error) {
	if s.localProviderCatalog == nil || len(variantIDs) == 0 {
		return nil, nil
	}
	ranked := s.localProviderCatalog.RankVariantsForHost(variantIDs, hostProfile)
	candidates := make([]rankedRecipeSlotOffer, 0, len(ranked))
	for _, candidate := range ranked {
		offer, ok := s.catalogOfferForLocalVariant(candidate.Variant.VariantID)
		if !ok || !catalogOfferInstallable(offer) {
			continue
		}
		contextFit, err := s.recipeContextFit(candidate.Variant.VariantID, hostProfile, context)
		if err != nil {
			return nil, err
		}
		applicability := runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN
		reasons := []runtimev1.ReasonCode{}
		switch candidate.Applicability {
		case catalog.LocalVariantApplicabilitySupported:
			applicability = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED
		case catalog.LocalVariantApplicabilityUnsupported:
			applicability = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED
			reasons = append(reasons, runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE)
		default:
			reasons = append(reasons, runtimev1.ReasonCode_AI_LOCAL_COMPONENT_COMPATIBILITY_UNKNOWN)
		}
		candidates = append(candidates, rankedRecipeSlotOffer{
			offer: offer, applicability: applicability, reasons: reasons,
			canonicalOrdinal: candidate.Ordinal, hasCanonicalOrder: true, contextFit: contextFit,
		})
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		left, right := candidates[i], candidates[j]
		if recipeApplicabilityRank(left.applicability) != recipeApplicabilityRank(right.applicability) {
			return recipeApplicabilityRank(left.applicability) < recipeApplicabilityRank(right.applicability)
		}
		if left.hasCanonicalOrder != right.hasCanonicalOrder {
			return left.hasCanonicalOrder
		}
		if left.hasCanonicalOrder && left.canonicalOrdinal != right.canonicalOrdinal {
			return left.canonicalOrdinal < right.canonicalOrdinal
		}
		return left.offer.offerRef < right.offer.offerRef
	})
	result := make([]*runtimev1.LoadoutRecipeOfferDescriptor, 0, len(candidates))
	for _, candidate := range candidates {
		result = append(result, &runtimev1.LoadoutRecipeOfferDescriptor{
			Candidate:             s.projectMarketCandidate(candidate.offer),
			Applicability:         candidate.applicability,
			Reasons:               append([]runtimev1.ReasonCode(nil), candidate.reasons...),
			InstalledModelAssetId: s.catalogOfferInstalledAssetID(candidate.offer),
			ContextFit:            candidate.contextFit,
		})
	}
	return result, nil
}

func recipeSlotApplicability(offers []*runtimev1.LoadoutRecipeOfferDescriptor) (runtimev1.LocalRecommendationApplicability, []runtimev1.ReasonCode) {
	if len(offers) == 0 {
		return runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN,
			[]runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOCAL_COMPONENT_COMPATIBILITY_UNKNOWN}
	}
	hasUnknown := false
	for _, offer := range offers {
		switch offer.GetApplicability() {
		case runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED:
			return runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED, nil
		case runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN:
			hasUnknown = true
		}
	}
	if hasUnknown {
		return runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN,
			[]runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOCAL_COMPONENT_COMPATIBILITY_UNKNOWN}
	}
	return runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED,
		[]runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOCAL_MODEL_UNAVAILABLE}
}

func reduceRecipeApplicability(recipe *runtimev1.LoadoutRecipeDescriptor) {
	if recipe == nil || recipe.GetApplicability() == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED {
		return
	}
	reduced := recipe.GetApplicability()
	reasons := append([]runtimev1.ReasonCode(nil), recipe.GetReasons()...)
	for _, slot := range recipe.GetSlots() {
		if slot.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
			continue
		}
		switch slot.GetApplicability() {
		case runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED:
			reduced = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED
		case runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN:
			if reduced != runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED {
				reduced = runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNKNOWN
			}
		}
		reasons = append(reasons, slot.GetReasons()...)
	}
	recipe.Applicability = reduced
	recipe.Reasons = normalizeReasonCodes(reasons)
}

func normalizeReasonCodes(values []runtimev1.ReasonCode) []runtimev1.ReasonCode {
	seen := map[runtimev1.ReasonCode]bool{}
	result := make([]runtimev1.ReasonCode, 0, len(values))
	for _, value := range values {
		if value == runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED || seen[value] {
			continue
		}
		seen[value] = true
		result = append(result, value)
	}
	return result
}

func (s *Service) catalogOfferForLocalVariant(variantID string) (catalogOffer, bool) {
	variantID = strings.TrimSpace(variantID)
	for _, item := range s.catalogSnapshot() {
		if strings.TrimSpace(item.GetTemplateId()) != variantID {
			continue
		}
		offer, err := catalogOfferFromCatalogItem(item)
		if err != nil {
			return catalogOffer{}, false
		}
		return offer, true
	}
	return catalogOffer{}, false
}

func capabilityCategories(capabilities []string) []string {
	item := &localCatalogModelDescriptor{Capabilities: append([]string(nil), capabilities...)}
	return marketCategoriesForCatalogItem(item)
}

func (s *Service) recommendedContentIDsForRequirement(metadata catalog.LocalSlotRecommendedVariants, requirement *capabilitydriver.LocalCapabilityRequirement) []string {
	backend := ""
	if requirement != nil && requirement.GetCompatibilityConstraints() != nil {
		backend = strings.TrimSpace(requirement.GetCompatibilityConstraints().GetFields()["driver_backend"].GetStringValue())
	}
	if backend == "" {
		return append([]string(nil), metadata.RecommendedContentIDs...)
	}
	result := make([]string, 0, len(metadata.RecommendedVariantIDs))
	for _, variantID := range metadata.RecommendedVariantIDs {
		variant, ok := s.localCatalogVariant(variantID)
		if !ok || strings.TrimSpace(variant.DriverBackend) != backend {
			continue
		}
		paths := append([]string(nil), variant.Files...)
		sort.Strings(paths)
		files := make([]*runtimev1.ModelAssetFile, 0, len(paths))
		for _, path := range paths {
			files = append(files, &runtimev1.ModelAssetFile{RelativePath: path, Sha256: variant.Hashes[path]})
		}
		result = append(result, modelAssetContentID(files))
	}
	return normalizeStableStringSet(result)
}

func (s *Service) localCatalogVariant(variantID string) (catalog.LocalPlaneVariant, bool) {
	if s.localProviderCatalog == nil {
		return catalog.LocalPlaneVariant{}, false
	}
	for _, model := range s.localProviderCatalog.LocalPlaneModels() {
		for _, variant := range model.Variants {
			if variant.VariantID == variantID {
				return variant, true
			}
		}
	}
	return catalog.LocalPlaneVariant{}, false
}
