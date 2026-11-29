// @nimi-authority: rule.nimi.runtime.local-compute.r107
// @nimi-authority: rule.nimi.runtime.local-compute.r028
// @nimi-authority: rule.nimi.platform.core-protocol.p-caiex-005
// @nimi-authority: rule.nimi.platform.core-protocol.p-caiex-006

package localservice

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/modelassetintegrity"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

const loadoutPrepareTTL = 10 * time.Minute

type heldLoadoutPrepare struct {
	proposal             *runtimev1.Loadout
	recipe               catalog.LocalLoadoutRecipe
	ownerKey             string
	baseCASToken         string
	expiresAt            time.Time
	confirmationRequired bool
}

type resolvedLoadoutAxis struct {
	slot                   *runtimev1.LoadoutModelAxis
	requirement            *runtimev1.LocalCapabilityRequirement
	binding                *runtimev1.ModelAssetExactBinding
	descriptor             capabilitydriver.ModelAssetDescriptor
	absolutePath           string
	bundleDir              string
	declaredFiles          []string
	entrySHA256            string
	contextWindow          uint64
	embeddingDimension     int
	embeddingInputProtocol string
	templateIdentity       string
	architecture           string
	tokenizerFacts         capabilitydriver.LlamaTokenizerFacts
	failureDetail          string
	failureKind            string
}

type loadoutValidationResult struct {
	state              runtimev1.LoadoutValidationState
	reasons            []runtimev1.ReasonCode
	axisReasons        map[string][]runtimev1.ReasonCode
	axes               []resolvedLoadoutAxis
	requirements       []*runtimev1.LocalCapabilityRequirement
	configuredFeatures []string
	driver             capabilitydriver.Driver
	detailMessage      string
	detailMetadata     map[string]string
}

func validateLocalCatalogLoadoutRecipes(local *catalog.LocalProviderCatalog, drivers *capabilitydriver.Registry) error {
	return local.ValidateLoadoutRecipeSlots(func(recipe catalog.LocalLoadoutRecipe) ([]string, error) {
		identity := capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect}
		driver, reason := drivers.Resolve(recipe.CapabilityContract, identity)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
			return nil, fmt.Errorf("Driver unavailable: %s", reason.String())
		}
		options, err := structpb.NewStruct(recipe.DefaultOptions)
		if err != nil {
			return nil, fmt.Errorf("default_options: %w", err)
		}
		recipeDriver, ok := driver.(capabilitydriver.RecipeDriver)
		if !ok {
			return nil, fmt.Errorf("Driver does not support recipe projection")
		}
		authoringFeatures := normalizeStableStringSet(recipe.SupportedFeatures)
		implementationFeatures, reason := recipeDriver.ImplementationSupportedFeatures(recipe.RecipeID)
		implementationFeatures = normalizeStableStringSet(implementationFeatures)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return nil, fmt.Errorf("Driver feature declaration: %s", reason.String())
		}
		if !stableStringSetsEqual(authoringFeatures, implementationFeatures) {
			return nil, fmt.Errorf("catalog supported_features do not match Driver declaration")
		}
		requirements, reason := recipeDriver.ProjectRecipe(recipe.RecipeID, options, implementationFeatures)
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return nil, fmt.Errorf("recipe projection: %s", reason.String())
		}
		requirements = cloneLocalCapabilityRequirements(requirements)
		if err := normalizeProjectedLoadoutRequirements(requirements, implementationFeatures); err != nil {
			return nil, fmt.Errorf("recipe projection: %w", err)
		}
		slots := make([]string, 0, len(requirements))
		for _, requirement := range requirements {
			if requirement == nil {
				return nil, fmt.Errorf("Driver projected nil slot")
			}
			slots = append(slots, requirement.GetRequirementId())
		}
		return slots, nil
	})
}

func (s *Service) restoreLoadouts() error {
	loadouts, selections, selectionRevisions, err := s.loadoutStore.Load()
	if err != nil {
		return err
	}
	if source, ok := s.loadoutStore.(interface {
		TakeIsolationDiagnostics() []stateIsolationDiagnostic
	}); ok {
		s.recordStartupStateIsolationDiagnostics(source.TakeIsolationDiagnostics())
	}
	byID := make(map[string]*runtimev1.Loadout, len(loadouts))
	for _, loadout := range loadouts {
		if err := validateStoredLoadout(loadout); err != nil {
			return err
		}
		byID[loadout.GetLoadoutId()] = cloneLoadout(loadout)
	}
	byContract := make(map[string]*runtimev1.LoadoutSelection, len(selections))
	for _, selection := range selections {
		if err := validateStoredLoadoutSelection(selection, byID); err != nil {
			return err
		}
		byContract[selection.GetCapabilityContract()] = cloneLoadoutSelection(selection)
	}
	s.loadouts = byID
	s.loadoutSelections = byContract
	s.loadoutSelectionRevisions = sanitizeLoadoutSelectionRevisions(selectionRevisions)
	if s.loadoutSelectionRevisions == nil {
		s.loadoutSelectionRevisions = make(map[string]string)
	}
	return nil
}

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
	items := make([]*runtimev1.LoadoutRecipeDescriptor, 0)
	for _, recipe := range s.localProviderCatalog.LoadoutRecipes() {
		if err := ctx.Err(); err != nil {
			return nil, status.FromContextError(err).Err()
		}
		if contract != "" && recipe.CapabilityContract != contract {
			continue
		}
		hostRecommendedRecipe := s.projectHostRecommendedLoadoutRecipe(recipe, hostProfile)
		options, err := structpb.NewStruct(recipe.DefaultOptions)
		if err != nil {
			return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_LOADOUT_CATALOG_SCHEMA_INVALID, err.Error(), nil)
		}
		authoringFeatures := normalizeStableStringSet(recipe.SupportedFeatures)
		identity := capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect}
		applicability := runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_SUPPORTED
		reasons := []runtimev1.ReasonCode{}
		var contextDriver capabilitydriver.TextContextOptionDriver
		if driver, reason := s.capabilityDrivers.Resolve(recipe.CapabilityContract, identity); reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED && driver != nil {
			contextDriver, _ = driver.(capabilitydriver.TextContextOptionDriver)
			// @nimi-authority: rule.nimi.runtime.local-compute.vevo2-macos-cpu
			// A CPU weight offer is not admission of a Windows CPU execution plane.
			if _, isVeVo2 := driver.(capabilitydriver.VeVo2AudioCppDriver); isVeVo2 {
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
		var requirements []*runtimev1.LocalCapabilityRequirement
		var implementationFeatures []string
		if applicability == runtimev1.LocalRecommendationApplicability_LOCAL_RECOMMENDATION_APPLICABILITY_UNSUPPORTED {
			// An unsupported host still lists the recipe and its authored slots.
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
		projected, err := s.projectLoadoutRecipeDescriptor(recipe, hostRecommendedRecipe, requirements, implementationFeatures, hostProfile, applicability, reasons, contextDriver)
		if err != nil {
			return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_LOADOUT_CATALOG_SCHEMA_INVALID, err.Error(), nil)
		}
		items = append(items, projected)
	}
	sortLoadoutRecipeRecommendations(items)
	return &runtimev1.ListLoadoutRecipesResponse{Recipes: items}, nil
}

func (s *Service) projectHostRecommendedLoadoutRecipe(recipe catalog.LocalLoadoutRecipe, profile *runtimev1.LocalDeviceProfile) catalog.LocalLoadoutRecipe {
	// LocalLoadoutRecipe is passed by value, but SlotMetadata is a slice. Copy
	// the slot records before narrowing the legacy host-picked projection so the
	// parallel ordered-offer read still sees the catalog-authored candidates.
	recipe.SlotMetadata = append([]catalog.LocalRecipeSlotMetadata(nil), recipe.SlotMetadata...)
	for index := range recipe.SlotMetadata {
		slot := &recipe.SlotMetadata[index]
		variantID, ok := s.localProviderCatalog.RecommendVariantForHost(slot.RecommendedVariantIDs, profile)
		if !ok {
			slot.RecommendedVariantIDs = nil
			slot.RecommendedContentIDs = nil
			continue
		}
		variant, found := s.localCatalogVariant(variantID)
		if !found {
			slot.RecommendedVariantIDs = nil
			slot.RecommendedContentIDs = nil
			continue
		}
		paths := append([]string(nil), variant.Files...)
		sort.Strings(paths)
		files := make([]*runtimev1.ModelAssetFile, 0, len(paths))
		for _, path := range paths {
			files = append(files, &runtimev1.ModelAssetFile{RelativePath: path, Sha256: variant.Hashes[path]})
		}
		contentID := modelAssetContentID(files)
		if contentID == "" {
			slot.RecommendedVariantIDs = nil
			slot.RecommendedContentIDs = nil
			continue
		}
		slot.RecommendedVariantIDs = []string{variantID}
		slot.RecommendedContentIDs = []string{contentID}
	}
	return recipe
}

func loadoutRecipeCustodyReferences(recipe catalog.LocalLoadoutRecipe) []*runtimev1.LoadoutRecipeCustodyReference {
	result := make([]*runtimev1.LoadoutRecipeCustodyReference, 0, len(recipe.Custody))
	for _, custody := range recipe.Custody {
		result = append(result, &runtimev1.LoadoutRecipeCustodyReference{
			CustodyId: recipe.RecipeID + "/" + custody.File, ExpectedContentId: custody.SHA256,
		})
	}
	return result
}

func (s *Service) projectLoadoutRecipeDescriptor(
	recipe catalog.LocalLoadoutRecipe,
	hostRecommendedRecipe catalog.LocalLoadoutRecipe,
	requirements []*runtimev1.LocalCapabilityRequirement,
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
		RecipeId: recipe.RecipeID, Revision: recipe.Revision, Title: recipe.Title,
		CapabilityContract:              recipe.CapabilityContract,
		Implementation:                  (&capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect}).Proto(),
		DefaultOptions:                  options,
		ImplementationSupportedFeatures: append([]string(nil), implementationFeatures...),
		Applicability:                   applicability,
		Reasons:                         append([]runtimev1.ReasonCode(nil), reasons...),
	}
	for _, custody := range recipe.Custody {
		result.Custody = append(result.Custody, &runtimev1.LoadoutRecipeCustodyDescriptor{
			File: custody.File, Sha256: custody.SHA256, Source: custody.Source, Role: custody.Role,
		})
	}
	metadataBySlot := make(map[string]catalog.LocalRecipeSlotMetadata, len(recipe.SlotMetadata))
	for _, slot := range recipe.SlotMetadata {
		metadataBySlot[slot.SlotID] = slot
	}
	hostRecommendationBySlot := make(map[string]catalog.LocalRecipeSlotMetadata, len(hostRecommendedRecipe.SlotMetadata))
	for _, slot := range hostRecommendedRecipe.SlotMetadata {
		hostRecommendationBySlot[slot.SlotID] = slot
	}
	for _, requirement := range requirements {
		slot, ok := metadataBySlot[requirement.GetRequirementId()]
		if !ok {
			return nil, fmt.Errorf("recipe slot metadata is missing Driver slot %q", requirement.GetRequirementId())
		}
		contract, err := structpb.NewStruct(slot.ModelContract)
		if err != nil {
			return nil, err
		}
		hostRecommendation, ok := hostRecommendationBySlot[requirement.GetRequirementId()]
		if !ok {
			return nil, fmt.Errorf("host recommendation is missing Driver slot %q", requirement.GetRequirementId())
		}
		offers, err := s.projectRecipeSlotOffers(
			slot.RecommendedVariantIDs,
			hostProfile,
			contextOptions,
		)
		if err != nil {
			return nil, err
		}
		var recommendedContextFit *runtimev1.LoadoutRecipeContextFit
		if len(hostRecommendation.RecommendedVariantIDs) == 1 {
			recommendedContextFit, err = s.recipeContextFit(hostRecommendation.RecommendedVariantIDs[0], hostProfile, contextOptions)
			if err != nil {
				return nil, err
			}
		}
		if recommendedContextFit != nil {
			if contextSlot != "" {
				return nil, fmt.Errorf("recipe slots %q and %q both set the recommended context", contextSlot, slot.SlotID)
			}
			contextSlot = slot.SlotID
			recommendedOptions = recommendedContextFit.GetRecommendedOptions()
		}
		slotApplicability, slotReasons := recipeSlotApplicability(offers)
		result.Slots = append(result.Slots, &runtimev1.LoadoutRecipeSlotDescriptor{
			SlotId: slot.SlotID, DisplayLabel: slot.DisplayLabel,
			RecommendedContentIds: append([]string(nil), hostRecommendation.RecommendedContentIDs...), ModelContract: contract,
			RecommendedVariantIds: append([]string(nil), hostRecommendation.RecommendedVariantIDs...), Offers: offers,
			Presence: requirement.GetPresence(), ConditionalFeatures: append([]string(nil), requirement.GetConditionalFeatures()...),
			Applicability: slotApplicability, Reasons: slotReasons, RecommendedContextFit: recommendedContextFit,
		})
		delete(metadataBySlot, slot.SlotID)
	}
	if len(metadataBySlot) != 0 {
		return nil, fmt.Errorf("recipe slot metadata contains slots outside the Driver projection")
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
	if context == nil || context.driver == nil || context.defaults == nil {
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
	item := &runtimev1.LocalCatalogModelDescriptor{Capabilities: append([]string(nil), capabilities...)}
	return marketCategoriesForCatalogItem(item)
}

func (s *Service) GetMachineLoadouts(ctx context.Context, _ *runtimev1.GetMachineLoadoutsRequest) (*runtimev1.GetMachineLoadoutsResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	// Capture format facts once for this serial read, never in an incoming
	// context or Service cache that a mutation/admission could later consume.
	probePass := newModelProbeReadPass()
	s.mu.RLock()
	stored := make([]*runtimev1.Loadout, 0, len(s.loadouts))
	for _, loadout := range s.loadouts {
		stored = append(stored, cloneLoadout(loadout))
	}
	selections := make([]*runtimev1.LoadoutSelection, 0, len(s.loadoutSelections))
	for _, selection := range s.loadoutSelections {
		selections = append(selections, cloneLoadoutSelection(selection))
	}
	selectionRevisions := cloneStringMap(s.loadoutSelectionRevisions)
	s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	rows := make([]*runtimev1.Loadout, 0, len(stored))
	for _, loadout := range stored {
		row, _, err := s.deriveCurrentLoadoutProjection(ctx, loadout, probePass)
		if err != nil {
			return nil, status.FromContextError(err).Err()
		}
		rows = append(rows, row)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].GetLoadoutId() < rows[j].GetLoadoutId() })
	sort.Slice(selections, func(i, j int) bool {
		return selections[i].GetCapabilityContract() < selections[j].GetCapabilityContract()
	})
	for _, selection := range selections {
		loadout := findLoadout(rows, selection.GetLoadoutId())
		if loadout == nil {
			continue
		}
		driver, reason := s.capabilityDrivers.Resolve(loadout.GetCapabilityContract(), capabilitydriver.IdentityFromProto(loadout.GetImplementation()))
		if reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED && driver != nil {
			if defaults := driver.EffectiveRequestDefaults(loadout.GetRecipeId(), loadout.GetOptions()); len(defaults) > 0 {
				selection.EffectiveDefaults, _ = structpb.NewStruct(stringMapToAny(defaults))
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	return &runtimev1.GetMachineLoadoutsResponse{Aggregate: &runtimev1.MachineLoadouts{Loadouts: rows, Selections: selections, SelectionRevisions: selectionRevisions}}, nil
}

func (s *Service) GetLoadout(ctx context.Context, request *runtimev1.GetLoadoutRequest) (*runtimev1.GetLoadoutResponse, error) {
	loadoutID := strings.TrimSpace(request.GetLoadoutId())
	if loadoutID == "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "loadout_id is required", nil)
	}
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	s.mu.RLock()
	stored := cloneLoadout(s.loadouts[loadoutID])
	s.mu.RUnlock()
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	if stored == nil {
		return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "Loadout was not found", map[string]string{"loadout_id": loadoutID})
	}
	projected, err := s.deriveCurrentLoadout(ctx, stored)
	if err != nil {
		return nil, status.FromContextError(err).Err()
	}
	return &runtimev1.GetLoadoutResponse{Loadout: projected}, nil
}

func (s *Service) PrepareLoadout(ctx context.Context, request *runtimev1.PrepareLoadoutRequest) (*runtimev1.PrepareLoadoutResponse, error) {
	if request == nil {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "request is required", nil)
	}
	recipeID := strings.TrimSpace(request.GetRecipeId())
	recipe, ok := s.localProviderCatalog.LoadoutRecipe(recipeID)
	if !ok {
		return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_RECIPE_NOT_FOUND, "Loadout recipe was not found", map[string]string{"recipe_id": recipeID})
	}
	contract := strings.TrimSpace(request.GetCapabilityContract())
	if contract == "" || contract != recipe.CapabilityContract || !aicapabilities.IsCanonicalCatalogCapability(contract) {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH, "capability_contract does not match the recipe", nil)
	}
	displayName := strings.TrimSpace(request.GetDisplayName())
	if displayName == "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "display_name is required", nil)
	}

	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	now := s.loadoutTime()
	pruneHeldLoadoutPrepares(s.heldLoadoutPrepares, now)
	s.mu.RLock()
	existing := cloneLoadout(s.loadouts[strings.TrimSpace(request.GetLoadoutId())])
	baseCAS := s.loadoutCASToken
	s.mu.RUnlock()
	if request.GetLoadoutId() != "" && existing == nil {
		return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "Loadout was not found", nil)
	}
	if existing != nil && existing.GetCapabilityContract() != contract {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH, "Loadout capability cannot change", nil)
	}
	if expectedRevision := strings.TrimSpace(request.GetExpectedLoadoutRevision()); expectedRevision != "" {
		if existing == nil {
			return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "expected_loadout_revision requires an existing Loadout", nil)
		}
		if existing.GetRevision() != expectedRevision {
			return nil, loadoutError(codes.Aborted, runtimev1.ReasonCode_AI_LOADOUT_CONDITION_CONFLICT, "Loadout revision changed after the caller observed it", map[string]string{"loadout_id": existing.GetLoadoutId()})
		}
	}
	// @nimi-authority: rule.nimi.runtime.local-compute.audio-cpp-speech-slot-dialects
	if existing != nil {
		_, reason := s.capabilityDrivers.Resolve(contract, capabilitydriver.IdentityFromProto(existing.GetImplementation()))
		if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "The saved Loadout Driver is unavailable; create a replacement Loadout", map[string]string{"local_reason": reason.String()})
		}
	}
	options := cloneStruct(request.GetOptions())
	if options == nil {
		options, _ = structpb.NewStruct(recipe.DefaultOptions)
	}
	authoringFeatures := normalizeStableStringSet(recipe.SupportedFeatures)
	driver, requirements, implementationFeatures, err := s.projectRecipe(recipeID, contract, (&capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect}).Proto(), options, authoringFeatures)
	if err != nil {
		return nil, err
	}
	metadataBySlot := make(map[string]catalog.LocalRecipeSlotMetadata, len(recipe.SlotMetadata))
	for _, slot := range recipe.SlotMetadata {
		metadataBySlot[slot.SlotID] = slot
	}
	inputs := make(map[string]*runtimev1.LoadoutModelAxisInput, len(request.GetModelAxes()))
	for _, axis := range request.GetModelAxes() {
		if axis == nil || strings.TrimSpace(axis.GetSlotId()) == "" || inputs[axis.GetSlotId()] != nil {
			return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "model_axes contain an invalid or duplicate slot", nil)
		}
		inputs[axis.GetSlotId()] = axis
	}
	loadoutID := "loadout_" + ulid.Make().String()
	createdAt := now.Format(time.RFC3339Nano)
	if existing != nil {
		loadoutID, createdAt = existing.GetLoadoutId(), existing.GetCreatedAt()
	}
	proposal := &runtimev1.Loadout{
		LoadoutId: loadoutID, CapabilityContract: contract,
		Implementation: (&capabilitydriver.Identity{ImplementationID: recipe.ImplementationID, DriverID: recipe.DriverID, DriverDialect: recipe.DriverDialect}).Proto(),
		RecipeId:       recipe.RecipeID, RecipeRevision: recipe.Revision, Options: options,
		ImplementationSupportedFeatures: append([]string(nil), implementationFeatures...),
		DisplayName:                     displayName, Provenance: cloneStruct(request.GetProvenance()),
		CreatedAt: createdAt, UpdatedAt: now.Format(time.RFC3339Nano),
		RecipeCustody: loadoutRecipeCustodyReferences(recipe),
	}
	if existing != nil {
		// Project the revision the prepare was based on so the caller can bind
		// its own condition to this exact observed record; Commit rotates it.
		proposal.Revision = existing.GetRevision()
	}
	textBehaviors, behaviorErr := projectLoadoutTextBehaviors(driver, recipe.RecipeID)
	if behaviorErr != nil {
		return nil, behaviorErr
	}
	proposal.TextBehaviors = textBehaviors
	for _, requirement := range requirements {
		metadata, exists := metadataBySlot[requirement.GetRequirementId()]
		if !exists {
			return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_LOADOUT_CATALOG_SCHEMA_INVALID, "recipe slot metadata is incomplete", nil)
		}
		axis := &runtimev1.LoadoutModelAxis{
			SlotId: requirement.GetRequirementId(), DisplayLabel: metadata.DisplayLabel,
			Presence: requirement.GetPresence(), ConditionalFeatures: append([]string(nil), requirement.GetConditionalFeatures()...),
		}
		input := inputs[requirement.GetRequirementId()]
		if input != nil {
			axis.ModelAssetId = strings.TrimSpace(input.GetModelAssetId())
			axis.ExpectedContentId = strings.TrimSpace(input.GetExpectedContentId())
			if (axis.GetModelAssetId() == "") != (axis.GetExpectedContentId() == "") {
				return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "model_axes bindings require both model_asset_id and expected_content_id", map[string]string{"slot_id": axis.GetSlotId()})
			}
			delete(inputs, requirement.GetRequirementId())
		} else if requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
			if candidate := s.uniqueRecommendedModelAsset(s.recommendedContentIDsForRequirement(metadata, requirement)); candidate != nil {
				axis.ModelAssetId, axis.ExpectedContentId = candidate.GetModelAssetId(), candidate.GetContentId()
			}
		}
		proposal.ModelAxes = append(proposal.ModelAxes, axis)
	}
	if len(inputs) != 0 {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "model_axes reference a slot outside the Driver projection", nil)
	}
	validation, validationErr := s.validateLoadoutCurrent(ctx, proposal, driver, requirements)
	if validationErr != nil {
		return nil, status.FromContextError(validationErr).Err()
	}
	applyLoadoutValidation(proposal, validation)
	for _, axis := range proposal.GetModelAxes() {
		if axis.GetModelAssetId() != "" && !axis.GetRecipeCompatible() {
			return nil, loadoutValidationError(validation, proposal.GetLoadoutId())
		}
	}
	if validation.state == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED {
		return nil, loadoutValidationError(validation, proposal.GetLoadoutId())
	}
	if err := validateStoredLoadout(proposal); err != nil {
		return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_CONFIG_INVALID, err.Error(), nil)
	}
	confirmationRequired := existing != nil && s.isSelectedLoadout(existing.GetLoadoutId()) && loadoutExecutionIdentityChanged(existing, proposal)
	prepareID := "prepare_" + ulid.Make().String()
	held := heldLoadoutPrepare{
		proposal: cloneLoadout(proposal), recipe: recipe,
		ownerKey: modelInstallPlanOwnerKey(ctx), baseCASToken: baseCAS, expiresAt: now.Add(loadoutPrepareTTL), confirmationRequired: confirmationRequired,
	}
	s.heldLoadoutPrepares[prepareID] = held
	return &runtimev1.PrepareLoadoutResponse{
		PrepareId: prepareID, ProposedLoadout: cloneLoadout(proposal), ExpiresAt: held.expiresAt.Format(time.RFC3339Nano),
		Impact: &runtimev1.LoadoutImpactProjection{CapabilityContract: contract, LoadoutId: loadoutID, ChangesFutureLocalExecution: confirmationRequired, ConfirmationRequired: confirmationRequired},
	}, nil
}

func (s *Service) CommitLoadout(ctx context.Context, request *runtimev1.CommitLoadoutRequest) (*runtimev1.CommitLoadoutResponse, error) {
	prepareID := strings.TrimSpace(request.GetPrepareId())
	if prepareID == "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOADOUT_PREPARE_NOT_FOUND, "prepare_id is required", nil)
	}
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	now := s.loadoutTime()
	held, ok := s.heldLoadoutPrepares[prepareID]
	if !ok {
		return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_PREPARE_NOT_FOUND, "Loadout prepare is unknown or already consumed", nil)
	}
	if !held.expiresAt.After(now) {
		delete(s.heldLoadoutPrepares, prepareID)
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_PREPARE_EXPIRED, "Loadout prepare expired", nil)
	}
	if held.ownerKey != modelInstallPlanOwnerKey(ctx) {
		return nil, loadoutError(codes.PermissionDenied, runtimev1.ReasonCode_AI_LOADOUT_PREPARE_OWNER_MISMATCH, "Loadout prepare belongs to another owner or session", nil)
	}
	delete(s.heldLoadoutPrepares, prepareID)
	s.mu.RLock()
	currentCAS := s.loadoutCASToken
	s.mu.RUnlock()
	if held.baseCASToken != currentCAS {
		return nil, loadoutError(codes.Aborted, runtimev1.ReasonCode_AI_LOADOUT_COMMIT_CONFLICT, "Loadout store changed after Prepare", nil)
	}
	if held.confirmationRequired && !request.GetConfirmedMachineImpact() {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_CONFIRMATION_REQUIRED, "machine-wide impact confirmation is required", nil)
	}
	held.proposal.RecipeCustody = loadoutRecipeCustodyReferences(held.recipe)
	driver, requirements, err := s.projectStoredLoadout(held.proposal)
	if err != nil {
		return nil, err
	}
	validation, validationErr := s.validateLoadoutCurrent(ctx, held.proposal, driver, requirements)
	if validationErr != nil {
		return nil, status.FromContextError(validationErr).Err()
	}
	applyLoadoutValidation(held.proposal, validation)
	for _, axis := range held.proposal.GetModelAxes() {
		if axis.GetModelAssetId() != "" && !axis.GetRecipeCompatible() {
			return nil, loadoutValidationError(validation, held.proposal.GetLoadoutId())
		}
	}
	if validation.state == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED {
		return nil, loadoutValidationError(validation, held.proposal.GetLoadoutId())
	}
	held.proposal.UpdatedAt = now.Format(time.RFC3339Nano)
	held.proposal.Revision = "loadout-rev_" + ulid.Make().String()
	if err := validateStoredLoadout(held.proposal); err != nil {
		return nil, loadoutError(codes.Internal, runtimev1.ReasonCode_AI_CONFIG_INVALID, err.Error(), nil)
	}
	s.mu.Lock()
	next := s.loadoutRowsReplacingLocked(held.proposal)
	selections := s.loadoutSelectionRowsLocked()
	if err := s.loadoutStore.Save(next, selections, s.loadoutSelectionRevisions); err != nil {
		s.mu.Unlock()
		return nil, loadoutPersistenceError(err)
	}
	s.loadouts[held.proposal.GetLoadoutId()] = cloneLoadout(held.proposal)
	s.loadoutCASToken = "loadout-cas_" + ulid.Make().String()
	s.mu.Unlock()
	return &runtimev1.CommitLoadoutResponse{Loadout: cloneLoadout(held.proposal)}, nil
}

func (s *Service) UpdateLoadout(ctx context.Context, request *runtimev1.UpdateLoadoutRequest) (*runtimev1.UpdateLoadoutResponse, error) {
	if request == nil {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "request is required", nil)
	}
	prepared, err := s.PrepareLoadout(ctx, &runtimev1.PrepareLoadoutRequest{
		LoadoutId: request.GetLoadoutId(), CapabilityContract: request.GetCapabilityContract(), RecipeId: request.GetRecipeId(),
		Options: request.GetOptions(), ModelAxes: request.GetModelAxes(),
		DisplayName: request.GetDisplayName(), Provenance: request.GetProvenance(),
		ExpectedLoadoutRevision: request.GetExpectedLoadoutRevision(),
	})
	if err != nil {
		return nil, err
	}
	committed, err := s.CommitLoadout(ctx, &runtimev1.CommitLoadoutRequest{PrepareId: prepared.GetPrepareId(), ConfirmedMachineImpact: request.GetConfirmedMachineImpact()})
	if err != nil {
		return nil, err
	}
	return &runtimev1.UpdateLoadoutResponse{Loadout: committed.GetLoadout()}, nil
}

func (s *Service) SelectLoadout(_ context.Context, request *runtimev1.SelectLoadoutRequest) (*runtimev1.SelectLoadoutResponse, error) {
	contract := strings.TrimSpace(request.GetCapabilityContract())
	loadoutID := strings.TrimSpace(request.GetLoadoutId())
	if contract == "" || !aicapabilities.IsCanonicalCatalogCapability(contract) {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOCAL_SELECTION_INVALID, "capability_contract is required and canonical", nil)
	}
	if request.GetExpectNoPriorSelection() && strings.TrimSpace(request.GetExpectedSelectionRevision()) != "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOCAL_SELECTION_INVALID, "expect_no_prior_selection and expected_selection_revision are mutually exclusive", nil)
	}
	if !request.GetConfirmedMachineImpact() {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_CONFIRMATION_REQUIRED, "machine-wide impact confirmation is required", nil)
	}
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	s.mu.RLock()
	loadout := cloneLoadout(s.loadouts[loadoutID])
	currentSelection := cloneLoadoutSelection(s.loadoutSelections[contract])
	currentSelectionRevision := strings.TrimSpace(s.loadoutSelectionRevisions[contract])
	s.mu.RUnlock()
	if request.GetExpectNoPriorSelection() && currentSelectionRevision != "" {
		// A selection revision record exists only after a committed selection,
		// explicit clear, or selected-Loadout deletion, so its presence means
		// this capability is no longer first-ever.
		return &runtimev1.SelectLoadoutResponse{
			Applied:           false,
			ReasonCode:        runtimev1.ReasonCode_AI_LOADOUT_CONDITION_CONFLICT,
			Selection:         currentSelection,
			SelectionRevision: currentSelectionRevision,
		}, nil
	}
	if expected := strings.TrimSpace(request.GetExpectedSelectionRevision()); expected != "" && expected != currentSelectionRevision {
		return &runtimev1.SelectLoadoutResponse{
			Applied:           false,
			ReasonCode:        runtimev1.ReasonCode_AI_LOADOUT_CONDITION_CONFLICT,
			Selection:         currentSelection,
			SelectionRevision: currentSelectionRevision,
		}, nil
	}
	if expected := strings.TrimSpace(request.GetExpectedCandidateRevision()); expected != "" && loadoutID != "" {
		if loadout == nil {
			return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "Loadout was not found", nil)
		}
		if expected != loadout.GetRevision() {
			return &runtimev1.SelectLoadoutResponse{
				Applied:           false,
				ReasonCode:        runtimev1.ReasonCode_AI_LOADOUT_CONDITION_CONFLICT,
				Selection:         currentSelection,
				SelectionRevision: currentSelectionRevision,
			}, nil
		}
	}
	var selection *runtimev1.LoadoutSelection
	if loadoutID != "" {
		if loadout == nil {
			return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "Loadout was not found", nil)
		}
		if loadout.GetCapabilityContract() != contract {
			return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH, "Loadout capability does not match selection", nil)
		}
		driver, requirements, err := s.projectStoredLoadout(loadout)
		if err != nil {
			return nil, err
		}
		validation, validationErr := s.validateLoadoutCurrent(context.Background(), loadout, driver, requirements)
		if validationErr != nil {
			return nil, status.FromContextError(validationErr).Err()
		}
		applyLoadoutValidation(loadout, validation)
		if validation.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
			return nil, loadoutValidationError(validation, loadoutID)
		}
		selection = &runtimev1.LoadoutSelection{CapabilityContract: contract, LoadoutId: loadoutID}
	}
	s.mu.Lock()
	nextSelections := s.loadoutSelectionRowsExcludingLocked(contract, "")
	if selection != nil {
		nextSelections = append(nextSelections, cloneLoadoutSelection(selection))
	}
	// The per-capability selection revision rotates on every committed set and
	// survives explicit clearing, so a change away and back to the same Loadout
	// stays distinguishable from no change at all.
	nextRevision := "loadout-selection-rev_" + ulid.Make().String()
	nextRevisions := cloneStringMap(s.loadoutSelectionRevisions)
	nextRevisions[contract] = nextRevision
	if err := s.loadoutStore.Save(s.loadoutRowsLocked(), nextSelections, nextRevisions); err != nil {
		s.mu.Unlock()
		return nil, loadoutPersistenceError(err)
	}
	if selection == nil {
		delete(s.loadoutSelections, contract)
	} else {
		s.loadoutSelections[contract] = cloneLoadoutSelection(selection)
	}
	s.loadoutSelectionRevisions = nextRevisions
	s.loadoutCASToken = "loadout-cas_" + ulid.Make().String()
	s.mu.Unlock()
	return &runtimev1.SelectLoadoutResponse{Selection: selection, Applied: true, SelectionRevision: nextRevision}, nil
}

func (s *Service) DeleteLoadout(_ context.Context, request *runtimev1.DeleteLoadoutRequest) (*runtimev1.DeleteLoadoutResponse, error) {
	loadoutID := strings.TrimSpace(request.GetLoadoutId())
	if loadoutID == "" {
		return nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "loadout_id is required", nil)
	}
	s.loadoutMutationMu.Lock()
	defer s.loadoutMutationMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loadouts[loadoutID] == nil {
		return nil, loadoutError(codes.NotFound, runtimev1.ReasonCode_AI_LOADOUT_NOT_FOUND, "Loadout was not found", nil)
	}
	selected := s.selectedContractForLoadoutLocked(loadoutID)
	if selected != "" && !request.GetConfirmedMachineImpact() {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_CONFIRMATION_REQUIRED, "machine-wide impact confirmation is required", nil)
	}
	nextRows := s.loadoutRowsExcludingLocked(loadoutID)
	nextSelections := s.loadoutSelectionRowsExcludingLocked("", loadoutID)
	nextRevisions := cloneStringMap(s.loadoutSelectionRevisions)
	if selected != "" {
		// Deleting the selected Loadout clears the selection; the per-capability
		// revision still rotates so observers can distinguish this change.
		nextRevisions[selected] = "loadout-selection-rev_" + ulid.Make().String()
	}
	if err := s.loadoutStore.Save(nextRows, nextSelections, nextRevisions); err != nil {
		return nil, loadoutPersistenceError(err)
	}
	delete(s.loadouts, loadoutID)
	if selected != "" {
		delete(s.loadoutSelections, selected)
	}
	s.loadoutSelectionRevisions = nextRevisions
	s.loadoutCASToken = "loadout-cas_" + ulid.Make().String()
	return &runtimev1.DeleteLoadoutResponse{}, nil
}

func (s *Service) projectRecipe(recipeID, contract string, implementation *runtimev1.CapabilityImplementationIdentity, options *structpb.Struct, authoringFeatures []string) (capabilitydriver.Driver, []*runtimev1.LocalCapabilityRequirement, []string, error) {
	authoringFeatures = normalizeStableStringSet(authoringFeatures)
	driver, reason := s.capabilityDrivers.Resolve(contract, capabilitydriver.IdentityFromProto(implementation))
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || driver == nil {
		return nil, nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout Driver is unavailable", map[string]string{"local_reason": reason.String()})
	}
	recipeDriver, ok := driver.(capabilitydriver.RecipeDriver)
	if !ok {
		return nil, nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout Driver does not support recipe projection", nil)
	}
	implementationFeatures, reason := recipeDriver.ImplementationSupportedFeatures(recipeID)
	implementationFeatures = normalizeStableStringSet(implementationFeatures)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout recipe feature declaration is unavailable", map[string]string{"local_reason": reason.String()})
	}
	if !stableStringSetsEqual(authoringFeatures, implementationFeatures) {
		return nil, nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout recipe feature metadata does not match its exact Driver declaration", nil)
	}
	var requirements []*runtimev1.LocalCapabilityRequirement
	if hostDriver, ok := driver.(capabilitydriver.HostPlatformRecipeDriver); ok {
		platformTuple := strings.ToLower(strings.TrimSpace(localRuntimeGOOS)) + "/" + strings.ToLower(strings.TrimSpace(localRuntimeGOARCH))
		requirements, reason = hostDriver.ProjectRecipeForHost(recipeID, options, implementationFeatures, platformTuple)
	} else {
		requirements, reason = recipeDriver.ProjectRecipe(recipeID, options, implementationFeatures)
	}
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED || len(requirements) == 0 {
		if reason == runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_PORTABLE_CONFIG_INVALID {
			return nil, nil, nil, loadoutError(codes.InvalidArgument, runtimev1.ReasonCode_AI_CONFIG_INVALID, "Loadout options are not valid for the selected recipe", map[string]string{"local_reason": reason.String()})
		}
		return nil, nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout recipe is not interpretable by its exact Driver dialect", map[string]string{"local_reason": reason.String()})
	}
	requirements = cloneLocalCapabilityRequirements(requirements)
	if err := normalizeProjectedLoadoutRequirements(requirements, implementationFeatures); err != nil {
		return nil, nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout Driver projected invalid slot presence semantics", map[string]string{"detail": err.Error()})
	}
	return driver, requirements, implementationFeatures, nil
}

func (s *Service) projectStoredLoadout(loadout *runtimev1.Loadout) (capabilitydriver.Driver, []*runtimev1.LocalCapabilityRequirement, error) {
	if loadout == nil {
		return nil, nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout is required", nil)
	}
	features := normalizeStableStringSet(loadout.GetImplementationSupportedFeatures())
	driver, requirements, implementationFeatures, err := s.projectRecipe(loadout.GetRecipeId(), loadout.GetCapabilityContract(), loadout.GetImplementation(), loadout.GetOptions(), features)
	if err != nil {
		return nil, nil, err
	}
	loadout.ImplementationSupportedFeatures = append([]string(nil), implementationFeatures...)
	behaviors, behaviorErr := projectLoadoutTextBehaviors(driver, loadout.GetRecipeId())
	if behaviorErr != nil {
		return nil, nil, behaviorErr
	}
	loadout.TextBehaviors = behaviors
	return driver, requirements, nil
}

func projectLoadoutTextBehaviors(driver capabilitydriver.Driver, recipeID string) ([]*runtimev1.TextBehaviorCapabilityProjection, error) {
	behaviorDriver, ok := driver.(capabilitydriver.TextBehaviorProjectionDriver)
	if !ok {
		return nil, nil
	}
	behaviors, reason := behaviorDriver.TextBehaviorCapabilities(recipeID)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return nil, loadoutError(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE, "Loadout text behavior mapping is unavailable", map[string]string{"local_reason": reason.String()})
	}
	result := make([]*runtimev1.TextBehaviorCapabilityProjection, 0, len(behaviors))
	for _, behavior := range behaviors {
		if behavior != nil {
			result = append(result, proto.Clone(behavior).(*runtimev1.TextBehaviorCapabilityProjection))
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].GetKind() < result[j].GetKind() })
	return result, nil
}

// normalizeProjectedLoadoutRequirements validates Driver-owned slot presence.
// LocalService never supplies requiredness or infers it from slot names,
// roles, catalog metadata, or a legacy default.
func normalizeProjectedLoadoutRequirements(requirements []*runtimev1.LocalCapabilityRequirement, implementationFeatures []string) error {
	featureSet := make(map[string]struct{}, len(implementationFeatures))
	for _, feature := range implementationFeatures {
		featureSet[feature] = struct{}{}
	}
	seen := make(map[string]struct{}, len(requirements))
	for _, requirement := range requirements {
		if requirement == nil || strings.TrimSpace(requirement.GetRequirementId()) == "" {
			return fmt.Errorf("Driver projected an empty requirement")
		}
		if _, duplicate := seen[requirement.GetRequirementId()]; duplicate {
			return fmt.Errorf("Driver projected duplicate requirement %q", requirement.GetRequirementId())
		}
		seen[requirement.GetRequirementId()] = struct{}{}
		requirement.ConditionalFeatures = normalizeStableStringSet(requirement.GetConditionalFeatures())
		switch requirement.GetPresence() {
		case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_UNSPECIFIED:
			return fmt.Errorf("Driver requirement %q does not declare presence", requirement.GetRequirementId())
		case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED:
			if len(requirement.GetConditionalFeatures()) != 0 {
				return fmt.Errorf("required Driver requirement %q has conditional features", requirement.GetRequirementId())
			}
		case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL:
			if len(requirement.GetConditionalFeatures()) == 0 {
				return fmt.Errorf("optional-conditional Driver requirement %q has no trigger features", requirement.GetRequirementId())
			}
			for _, feature := range requirement.GetConditionalFeatures() {
				if _, ok := featureSet[feature]; !ok {
					return fmt.Errorf("Driver requirement %q names unsupported conditional feature %q", requirement.GetRequirementId(), feature)
				}
			}
		default:
			return fmt.Errorf("Driver requirement %q has invalid presence", requirement.GetRequirementId())
		}
	}
	return nil
}

type loadoutModelAxisResolver func(*runtimev1.Loadout, capabilitydriver.Driver, *runtimev1.LocalCapabilityRequirement, *runtimev1.LoadoutModelAxis) (resolvedLoadoutAxis, runtimev1.ReasonCode, error)

type loadoutFileSHA256Resolver func(string, os.FileInfo, string) (string, error)

func (s *Service) validateLoadoutCurrent(ctx context.Context, loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirements []*runtimev1.LocalCapabilityRequirement) (loadoutValidationResult, error) {
	return s.validateLoadoutWithAxisResolver(ctx, loadout, driver, requirements, func(loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, axis *runtimev1.LoadoutModelAxis) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
		return s.resolveLoadoutModelAxis(ctx, loadout, driver, requirement, axis, nil)
	})
}

// validateLoadoutForJobAdmission is intentionally separate from projection
// validation: its axis resolver verifies every declared payload for admission
// and never trusts the projection cache. pass carries the verifications this
// admission made before the locks; a caller whose ctx ends stops it.
func (s *Service) validateLoadoutForJobAdmission(ctx context.Context, pass admissionPass, loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirements []*runtimev1.LocalCapabilityRequirement) (loadoutValidationResult, error) {
	return s.validateLoadoutWithAxisResolver(ctx, loadout, driver, requirements, func(loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, axis *runtimev1.LoadoutModelAxis) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
		return s.resolveLoadoutModelAxisForAdmission(ctx, pass, loadout, driver, requirement, axis)
	})
}

func (s *Service) validateLoadoutWithAxisResolver(ctx context.Context, loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirements []*runtimev1.LocalCapabilityRequirement, resolveAxis loadoutModelAxisResolver) (loadoutValidationResult, error) {
	if err := ctx.Err(); err != nil {
		return loadoutValidationResult{}, err
	}
	result := loadoutValidationResult{
		state:        runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED,
		axisReasons:  make(map[string][]runtimev1.ReasonCode, len(requirements)),
		driver:       driver,
		requirements: requirements,
	}
	if loadout == nil || driver == nil || len(requirements) == 0 {
		result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
		result.reasons = append(result.reasons, runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE)
		return result, nil
	}
	axisBySlot := make(map[string]*runtimev1.LoadoutModelAxis, len(loadout.GetModelAxes()))
	for _, axis := range loadout.GetModelAxes() {
		if axis != nil {
			axisBySlot[axis.GetSlotId()] = axis
		}
	}
	for _, requirement := range requirements {
		if err := ctx.Err(); err != nil {
			return loadoutValidationResult{}, err
		}
		slotID := requirement.GetRequirementId()
		axis := axisBySlot[slotID]
		if axis == nil {
			if requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL {
				result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
			} else if result.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED {
				result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_UNRESOLVED
			}
			result.reasons = appendReasonCode(result.reasons, runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED)
			result.axisReasons[slotID] = appendReasonCode(result.axisReasons[slotID], runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED)
			continue
		}
		modelAssetID := strings.TrimSpace(axis.GetModelAssetId())
		expectedContentID := strings.TrimSpace(axis.GetExpectedContentId())
		if modelAssetID == "" && expectedContentID == "" && requirement.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL {
			continue
		}
		if modelAssetID == "" || expectedContentID == "" {
			if result.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED {
				result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_UNRESOLVED
			}
			result.reasons = appendReasonCode(result.reasons, runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED)
			result.axisReasons[slotID] = appendReasonCode(result.axisReasons[slotID], runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED)
			continue
		}
		resolved, reason, err := resolveAxis(loadout, driver, requirement, axis)
		if err != nil {
			return loadoutValidationResult{}, err
		}
		if err := ctx.Err(); err != nil {
			return loadoutValidationResult{}, err
		}
		if reason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
			result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
			result.reasons = appendReasonCode(result.reasons, reason)
			result.axisReasons[slotID] = appendReasonCode(result.axisReasons[slotID], reason)
			if result.detailMessage == "" && resolved.failureDetail != "" {
				result.detailMessage = resolved.failureDetail
				if resolved.failureKind != "" {
					if result.detailMetadata == nil {
						result.detailMetadata = make(map[string]string)
					}
					result.detailMetadata["probe_failure"] = resolved.failureKind
				}
			}
			continue
		}
		result.axes = append(result.axes, resolved)
	}
	if err := ctx.Err(); err != nil {
		return loadoutValidationResult{}, err
	}
	if result.state == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		bindings := make([]*runtimev1.ModelAssetExactBinding, 0, len(result.axes))
		descriptors := make([]capabilitydriver.ModelAssetDescriptor, 0, len(result.axes))
		for _, axis := range result.axes {
			bindings = append(bindings, axis.binding)
			descriptors = append(descriptors, axis.descriptor)
		}
		if reason := driver.ValidateCombination(cloneLocalCapabilityRequirements(requirements), cloneModelAssetExactBindings(bindings), cloneCapabilityDriverModelAssetDescriptors(descriptors)); reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
			result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
			result.reasons = appendReasonCode(result.reasons, runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED)
		}
	}
	if result.state == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		if textDriver, ok := driver.(capabilitydriver.TextInvocationDriver); ok {
			for _, axis := range result.axes {
				if axis.requirement.GetRequirementId() == capabilitydriver.MainGGUFRequirementID && axis.contextWindow > 0 {
					if _, err := textDriver.TextContextWindow(loadout.GetOptions(), axis.contextWindow); err != nil {
						result.state = runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED
						result.reasons = appendReasonCode(result.reasons, runtimev1.ReasonCode_AI_CONFIG_INVALID)
						result.detailMessage = err.Error()
						result.detailMetadata = map[string]string{"max_context_size": strconv.FormatUint(axis.contextWindow, 10)}
					}
					break
				}
			}
		}
	}
	result.configuredFeatures = deriveConfiguredLoadoutFeatures(loadout.GetImplementationSupportedFeatures(), requirements, result)
	return result, ctx.Err()
}

func deriveConfiguredLoadoutFeatures(implementationFeatures []string, requirements []*runtimev1.LocalCapabilityRequirement, validation loadoutValidationResult) []string {
	if validation.state != runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		return nil
	}
	resolved := make(map[string]struct{}, len(validation.axes))
	for _, axis := range validation.axes {
		resolved[axis.requirement.GetRequirementId()] = struct{}{}
	}
	for _, requirement := range requirements {
		if requirement.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
			continue
		}
		if _, ok := resolved[requirement.GetRequirementId()]; !ok {
			return nil
		}
	}
	configured := make([]string, 0, len(implementationFeatures))
	for _, feature := range normalizeStableStringSet(implementationFeatures) {
		available := true
		for _, requirement := range requirements {
			if requirement.GetPresence() != runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL ||
				!loadoutContainsString(requirement.GetConditionalFeatures(), feature) {
				continue
			}
			if _, ok := resolved[requirement.GetRequirementId()]; !ok {
				available = false
				break
			}
		}
		if available {
			configured = append(configured, feature)
		}
	}
	return configured
}

func (s *Service) resolveLoadoutModelAxis(ctx context.Context, loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, axis *runtimev1.LoadoutModelAxis, probePass *modelProbeReadPass) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
	return s.resolveLoadoutModelAxisWithHasher(ctx, loadout, driver, requirement, axis, probePass, false, func(path string, info os.FileInfo, generation string) (string, error) {
		return s.cachedFileSHA256(ctx, path, info, generation)
	})
}

// @nimi-authority: rule.nimi.runtime.local-compute.r100
func (s *Service) canReuseResidentMLXLocked(loadout *runtimev1.Loadout, directory, contentID string) bool {
	id := loadout.GetImplementation()
	return s.residentMLXModel != nil && loadout.GetRecipeId() == capabilitydriver.VoxCPMRecipeID &&
		id.GetImplementationId() == capabilitydriver.VoxCPMImplementationID && id.GetDriverDialect() == capabilitydriver.VoxCPMDriverDialect &&
		id.GetDriverId() == capabilitydriver.VoxCPMDriverID && s.residentMLXModel(directory, contentID)
}

func (s *Service) resolveLoadoutModelAxisForAdmission(ctx context.Context, pass admissionPass, loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, axis *runtimev1.LoadoutModelAxis) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
	// Admission never consumes display-read facts, even with an inherited context.
	resolved, reason, err := s.resolveLoadoutModelAxisWithHasher(ctx, loadout, driver, requirement, axis, nil, true, func(path string, info os.FileInfo, generationDigest string) (string, error) {
		return s.admitPayloadLocked(ctx, pass, path, info, generationDigest)
	})
	if err != nil {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, err
	}
	if reason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		return resolvedLoadoutAxis{}, reason, nil
	}
	if err := modelassetintegrity.ValidateDeclaredPayloadSet(resolved.bundleDir, resolved.declaredFiles); err != nil {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH, nil
	}
	return resolved, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, nil
}

func (s *Service) resolveLoadoutModelAxisWithHasher(ctx context.Context, loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, axis *runtimev1.LoadoutModelAxis, probePass *modelProbeReadPass, admission bool, fileSHA256 loadoutFileSHA256Resolver) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
	s.mu.RLock()
	asset := cloneModelAsset(s.modelAssets[axis.GetModelAssetId()])
	directory := s.modelAssetDirectories[axis.GetModelAssetId()]
	resident := admission && s.canReuseResidentMLXLocked(loadout, directory, axis.GetExpectedContentId())
	s.mu.RUnlock()
	if asset == nil || directory == "" {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_NOT_FOUND, nil
	}
	if asset.GetContentId() != axis.GetExpectedContentId() || normalizeVerifiedContentID(axis.GetExpectedContentId()) != axis.GetExpectedContentId() {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH, nil
	}
	files := make([]*runtimev1.ModelAssetFile, 0, len(asset.GetFiles()))
	declaredFiles := make([]string, 0, len(asset.GetFiles()))
	projectionFiles := make([]capabilitydriver.ModelAssetFileFact, 0, len(asset.GetFiles()))
	var entryFact capabilitydriver.ModelAssetFileFact
	entrySHA, entryPath := "", ""
	contentMismatch := false
	for _, declared := range asset.GetFiles() {
		if err := ctx.Err(); err != nil {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, err
		}
		if declared == nil || !safeModelAssetRelativePath(declared.GetRelativePath()) {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH, nil
		}
		absolute := filepath.Join(directory, filepath.FromSlash(declared.GetRelativePath()))
		if !pathWithinBase(directory, absolute, false) {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH, nil
		}
		info, err := os.Lstat(absolute)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH, nil
		}
		if info.Size() != declared.GetSizeBytes() {
			contentMismatch = true
		}
		generationDigest := modelAssetFileVerificationGeneration(asset, declared)
		digest := declared.GetSha256()
		if !resident {
			digest, err = fileSHA256(absolute, info, generationDigest)
		}
		if contextErr := ctx.Err(); contextErr != nil {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, contextErr
		}
		if err != nil {
			contentMismatch = true
			continue
		}
		if !strings.EqualFold(digest, declared.GetSha256()) {
			contentMismatch = true
		}
		files = append(files, &runtimev1.ModelAssetFile{RelativePath: declared.GetRelativePath(), Sha256: digest, SizeBytes: info.Size(), NonExecutableContent: declared.GetNonExecutableContent()})
		declaredFiles = append(declaredFiles, declared.GetRelativePath())
		probeInput := capabilitydriver.ModelAssetFormatProbeInput{
			RecipeID: loadout.GetRecipeId(), RequirementID: requirement.GetRequirementId(),
			RelativePath: declared.GetRelativePath(), Entry: declared.GetRelativePath() == asset.GetEntry(),
		}
		probeLimit, ok := modelAssetFormatProbeLimit(driver, probeInput)
		if !ok {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED, nil
		}
		opened, openErr := os.Open(absolute)
		if openErr != nil {
			contentMismatch = true
			continue
		}
		key := modelProbePassKey{
			contract: loadout.GetCapabilityContract(), implementation: capabilitydriver.IdentityFromProto(loadout.GetImplementation()),
			recipeRevision: loadout.GetRecipeRevision(), assetID: asset.GetModelAssetId(), path: absolute,
			generation: generationDigest, digest: digest, input: probeInput, limit: probeLimit,
		}
		var beforeProbe os.FileInfo
		if probePass != nil {
			beforeProbe, err = opened.Stat()
			if err != nil || !beforeProbe.Mode().IsRegular() || beforeProbe.Size() != info.Size() ||
				beforeProbe.Mode() != info.Mode() || !beforeProbe.ModTime().Equal(info.ModTime()) {
				_ = opened.Close()
				contentMismatch = true
				continue
			}
		}
		probe, reused := probePass.get(key, beforeProbe)
		var readErr error
		if structured, ok := driver.(capabilitydriver.ModelAssetStructuredProbeDriver); ok && !reused {
			probe, readErr = structured.ProbeModelAsset(probeInput, projectionReaderAt{ctx: ctx, reader: opened}, info.Size())
			if len(probe) > capabilitydriver.MaxAssetFormatProbeBytes {
				readErr = fmt.Errorf("structured ModelAsset probe exceeds its bound")
			}
		} else if !reused {
			probe, readErr = io.ReadAll(io.LimitReader(projectionReader{ctx: ctx, reader: opened}, probeLimit))
		}
		var afterProbe os.FileInfo
		if probePass != nil {
			afterProbe, _ = opened.Stat()
		}
		closeErr := opened.Close()
		if err := ctx.Err(); err != nil {
			return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, err
		}
		if _, structured := driver.(capabilitydriver.ModelAssetStructuredProbeDriver); structured && readErr != nil && closeErr == nil {
			failedAxis := resolvedLoadoutAxis{}
			if errors.Is(readErr, capabilitydriver.ErrGGUFMetadataBudgetExceeded) {
				failedAxis.failureDetail = readErr.Error()
				failedAxis.failureKind = "gguf_metadata_budget_exceeded"
			}
			return failedAxis, runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED, nil
		}
		if readErr != nil || closeErr != nil {
			contentMismatch = true
			continue
		}
		if probePass != nil {
			if !sameModelProbeFile(beforeProbe, afterProbe) {
				contentMismatch = true
				continue
			}
			if !reused && !contentMismatch {
				probePass.put(key, afterProbe, probe)
			}
		}
		fact := capabilitydriver.ModelAssetFileFact{RelativePath: declared.GetRelativePath(), SizeBytes: info.Size(), FormatProbe: probe}
		projectionFiles = append(projectionFiles, fact)
		if declared.GetRelativePath() == asset.GetEntry() {
			entrySHA, entryPath = digest, absolute
			entryFact = fact
		}
	}
	if contentMismatch || modelAssetContentID(files) != axis.GetExpectedContentId() || entrySHA == "" || entryPath == "" {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_CONTENT_MISMATCH, nil
	}
	binding := &runtimev1.ModelAssetExactBinding{RequirementId: requirement.GetRequirementId(), ModelAssetId: asset.GetModelAssetId(), VerifiedContentId: asset.GetContentId(), EntrySha256: entrySHA}
	if err := ctx.Err(); err != nil {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, err
	}
	projection, reason := driver.ProjectModelAssetBinding(capabilitydriver.ModelAssetBindingInput{
		RecipeID: loadout.GetRecipeId(), Requirement: cloneLocalCapabilityRequirement(requirement), Binding: cloneModelAssetExactBinding(binding),
		Entry: entryFact, Files: projectionFiles,
	})
	if err := ctx.Err(); err != nil {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, err
	}
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return resolvedLoadoutAxis{}, runtimev1.ReasonCode_AI_LOADOUT_MODEL_CONTRACT_FAILED, nil
	}
	return resolvedLoadoutAxis{
		slot: cloneLoadoutAxis(axis), requirement: cloneLocalCapabilityRequirement(requirement), binding: binding, descriptor: projection.Descriptor,
		absolutePath: filepath.Clean(entryPath), bundleDir: filepath.Clean(directory), declaredFiles: append([]string(nil), declaredFiles...),
		entrySHA256: entrySHA, contextWindow: projection.ModelContextWindowTokens, embeddingDimension: projection.EmbeddingDimension,
		templateIdentity: projection.TemplateIdentity, architecture: projection.Architecture, tokenizerFacts: capabilitydriver.CloneLlamaTokenizerFacts(projection.TokenizerFacts),
		embeddingInputProtocol: projection.EmbeddingInputProtocol,
	}, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, nil
}

func modelAssetFormatProbeLimit(driver capabilitydriver.Driver, input capabilitydriver.ModelAssetFormatProbeInput) (int64, bool) {
	limit := int64(capabilitydriver.MaxAssetFormatProbeBytes)
	if scoped, ok := driver.(capabilitydriver.ModelAssetFormatProbeDriver); ok {
		limit = scoped.ModelAssetFormatProbeBytes(input)
	}
	return limit, limit >= 4 && limit <= int64(capabilitydriver.MaxDriverAssetFormatProbeBytes)
}

func applyLoadoutValidation(loadout *runtimev1.Loadout, validation loadoutValidationResult) {
	if loadout == nil {
		return
	}
	loadout.ValidationState = validation.state
	loadout.Reasons = append([]runtimev1.ReasonCode(nil), validation.reasons...)
	loadout.ConfiguredFeatures = append([]string(nil), validation.configuredFeatures...)
	resolved := make(map[string]struct{}, len(validation.axes))
	for _, axis := range validation.axes {
		resolved[axis.slot.GetSlotId()] = struct{}{}
	}
	requirementBySlot := make(map[string]*runtimev1.LocalCapabilityRequirement, len(validation.requirements))
	for _, requirement := range validation.requirements {
		requirementBySlot[requirement.GetRequirementId()] = requirement
	}
	for _, axis := range loadout.GetModelAxes() {
		if axis == nil {
			continue
		}
		requirement := requirementBySlot[axis.GetSlotId()]
		if requirement != nil {
			axis.Presence = requirement.GetPresence()
			axis.ConditionalFeatures = append([]string(nil), requirement.GetConditionalFeatures()...)
		}
		_, axis.RecipeCompatible = resolved[axis.GetSlotId()]
		axis.Reasons = append([]runtimev1.ReasonCode(nil), validation.axisReasons[axis.GetSlotId()]...)
		switch {
		case axis.GetRecipeCompatible():
			axis.Resolution = runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED
		case axis.GetModelAssetId() == "" && axis.GetExpectedContentId() == "" && axis.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL:
			axis.Resolution = runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_NOT_CONFIGURED
			axis.Reasons = nil
		default:
			axis.Resolution = runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_UNRESOLVED
			if axis.GetModelAssetId() == "" && len(axis.GetReasons()) == 0 {
				axis.Reasons = []runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED}
			}
		}
	}
	applyValidatedLoadoutTextBehaviors(loadout, validation)
}

func applyValidatedLoadoutTextBehaviors(loadout *runtimev1.Loadout, validation loadoutValidationResult) {
	if loadout == nil {
		return
	}
	driver, ok := validation.driver.(capabilitydriver.TextBehaviorBindingProjectionDriver)
	if !ok {
		return
	}
	facts := make([]capabilitydriver.TextBehaviorBindingFacts, 0, len(validation.axes))
	if validation.state == runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_CONFIGURED {
		for _, axis := range validation.axes {
			facts = append(facts, capabilitydriver.TextBehaviorBindingFacts{
				RequirementID: axis.requirement.GetRequirementId(), VerifiedContentID: axis.binding.GetVerifiedContentId(),
				EntrySHA256: axis.binding.GetEntrySha256(), TemplateIdentity: axis.templateIdentity, Architecture: axis.architecture,
				TokenizerFacts: capabilitydriver.CloneLlamaTokenizerFacts(axis.tokenizerFacts),
			})
		}
	}
	behaviors, reason := driver.TextBehaviorCapabilitiesForBindings(loadout.GetRecipeId(), facts)
	if reason != runtimev1.LocalCapabilityReason_LOCAL_CAPABILITY_REASON_UNSPECIFIED {
		return
	}
	loadout.TextBehaviors = cloneTextBehaviorCapabilityProjections(behaviors)
}

func (s *Service) deriveCurrentLoadout(ctx context.Context, stored *runtimev1.Loadout) (*runtimev1.Loadout, error) {
	loadout, _, err := s.deriveCurrentLoadoutProjection(ctx, stored, nil)
	return loadout, err
}

func (s *Service) deriveCurrentLoadoutProjection(ctx context.Context, stored *runtimev1.Loadout, probePass *modelProbeReadPass) (*runtimev1.Loadout, loadoutValidationResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, loadoutValidationResult{}, err
	}
	loadout := cloneLoadout(stored)
	if loadout == nil {
		return nil, loadoutValidationResult{}, nil
	}
	driver, requirements, err := s.projectStoredLoadout(loadout)
	if err != nil {
		validation := loadoutValidationResult{
			state:   runtimev1.LoadoutValidationState_LOADOUT_VALIDATION_STATE_BLOCKED,
			reasons: []runtimev1.ReasonCode{runtimev1.ReasonCode_AI_LOADOUT_DRIVER_UNAVAILABLE},
		}
		loadout.TextBehaviors = nil
		applyLoadoutValidation(loadout, validation)
		return loadout, validation, nil
	}
	validation, validationErr := s.validateLoadoutWithAxisResolver(ctx, loadout, driver, requirements, func(loadout *runtimev1.Loadout, driver capabilitydriver.Driver, requirement *runtimev1.LocalCapabilityRequirement, axis *runtimev1.LoadoutModelAxis) (resolvedLoadoutAxis, runtimev1.ReasonCode, error) {
		return s.resolveLoadoutModelAxis(ctx, loadout, driver, requirement, axis, probePass)
	})
	if validationErr != nil {
		return nil, loadoutValidationResult{}, validationErr
	}
	applyLoadoutValidation(loadout, validation)
	return loadout, validation, nil
}

func validateStoredLoadout(loadout *runtimev1.Loadout) error {
	if loadout == nil {
		return fmt.Errorf("Loadout is required")
	}
	for _, value := range []string{loadout.GetLoadoutId(), loadout.GetCapabilityContract(), loadout.GetRecipeId(), loadout.GetRecipeRevision(), loadout.GetDisplayName(), loadout.GetCreatedAt(), loadout.GetUpdatedAt()} {
		if strings.TrimSpace(value) == "" || strings.TrimSpace(value) != value {
			return fmt.Errorf("Loadout identity and display fields are required and canonical")
		}
	}
	if !aicapabilities.IsCanonicalCatalogCapability(loadout.GetCapabilityContract()) {
		return fmt.Errorf("Loadout capability_contract is not canonical")
	}
	if !stableStringSetIsCanonical(loadout.GetImplementationSupportedFeatures()) || !stableStringSetIsCanonical(loadout.GetConfiguredFeatures()) {
		return fmt.Errorf("Loadout feature projections are not canonical")
	}
	for _, feature := range loadout.GetConfiguredFeatures() {
		if !loadoutContainsString(loadout.GetImplementationSupportedFeatures(), feature) {
			return fmt.Errorf("Loadout configured feature %q is not implementation-supported", feature)
		}
	}
	identity := loadout.GetImplementation()
	if identity == nil || strings.TrimSpace(identity.GetImplementationId()) == "" || strings.TrimSpace(identity.GetDriverId()) == "" || strings.TrimSpace(identity.GetDriverDialect()) == "" {
		return fmt.Errorf("Loadout implementation identity is incomplete")
	}
	seenCustody := make(map[string]struct{}, len(loadout.GetRecipeCustody()))
	for _, custody := range loadout.GetRecipeCustody() {
		if custody == nil || !strings.HasPrefix(custody.GetCustodyId(), loadout.GetRecipeId()+"/") || strings.TrimSpace(custody.GetCustodyId()) != custody.GetCustodyId() || normalizeVerifiedContentID(custody.GetExpectedContentId()) != custody.GetExpectedContentId() {
			return fmt.Errorf("Loadout recipe custody is invalid")
		}
		if _, duplicate := seenCustody[custody.GetCustodyId()]; duplicate {
			return fmt.Errorf("Loadout contains duplicate recipe custody %q", custody.GetCustodyId())
		}
		seenCustody[custody.GetCustodyId()] = struct{}{}
	}
	seen := make(map[string]struct{}, len(loadout.GetModelAxes()))
	for _, axis := range loadout.GetModelAxes() {
		if axis == nil || strings.TrimSpace(axis.GetSlotId()) == "" || strings.TrimSpace(axis.GetDisplayLabel()) == "" {
			return fmt.Errorf("Loadout model axis is invalid")
		}
		if _, duplicate := seen[axis.GetSlotId()]; duplicate {
			return fmt.Errorf("Loadout contains duplicate slot %q", axis.GetSlotId())
		}
		seen[axis.GetSlotId()] = struct{}{}
		modelAssetID := strings.TrimSpace(axis.GetModelAssetId())
		expectedContentID := strings.TrimSpace(axis.GetExpectedContentId())
		if !stableStringSetIsCanonical(axis.GetConditionalFeatures()) {
			return fmt.Errorf("Loadout slot %q conditional features are not canonical", axis.GetSlotId())
		}
		switch axis.GetPresence() {
		case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED:
			if len(axis.GetConditionalFeatures()) != 0 {
				return fmt.Errorf("required Loadout slot %q has conditional features", axis.GetSlotId())
			}
		case runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_OPTIONAL_CONDITIONAL:
			if len(axis.GetConditionalFeatures()) == 0 {
				return fmt.Errorf("optional-conditional Loadout slot %q has no trigger features", axis.GetSlotId())
			}
		default:
			return fmt.Errorf("Loadout slot %q presence is invalid", axis.GetSlotId())
		}
		if expectedContentID != "" && normalizeVerifiedContentID(expectedContentID) != expectedContentID {
			return fmt.Errorf("Loadout slot %q expected content identity is invalid", axis.GetSlotId())
		}
		if (modelAssetID == "") != (expectedContentID == "") {
			return fmt.Errorf("Loadout slot %q binding is not exact", axis.GetSlotId())
		}
		if modelAssetID != "" {
			if axis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_CONFIGURED || !axis.GetRecipeCompatible() {
				return fmt.Errorf("Loadout slot %q configured binding projection is invalid", axis.GetSlotId())
			}
		} else if axis.GetPresence() == runtimev1.LocalCapabilityRequirementPresence_LOCAL_CAPABILITY_REQUIREMENT_PRESENCE_REQUIRED {
			if axis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_UNRESOLVED || axis.GetRecipeCompatible() {
				return fmt.Errorf("required Loadout slot %q absence projection is invalid", axis.GetSlotId())
			}
		} else if axis.GetResolution() != runtimev1.LocalCapabilityRequirementResolution_LOCAL_CAPABILITY_REQUIREMENT_RESOLUTION_NOT_CONFIGURED || axis.GetRecipeCompatible() {
			return fmt.Errorf("optional-conditional Loadout slot %q absence projection is invalid", axis.GetSlotId())
		}
	}
	if len(loadout.GetModelAxes()) == 0 {
		return fmt.Errorf("Loadout has no Driver-projected model axes")
	}
	return nil
}

func canonicalizeLoadout(loadout *runtimev1.Loadout) {
	if loadout == nil {
		return
	}
	loadout.LoadoutId = strings.TrimSpace(loadout.GetLoadoutId())
	loadout.CapabilityContract = strings.TrimSpace(loadout.GetCapabilityContract())
	loadout.RecipeId = strings.TrimSpace(loadout.GetRecipeId())
	loadout.RecipeRevision = strings.TrimSpace(loadout.GetRecipeRevision())
	loadout.DisplayName = strings.TrimSpace(loadout.GetDisplayName())
	loadout.ImplementationSupportedFeatures = normalizeStableStringSet(loadout.GetImplementationSupportedFeatures())
	loadout.ConfiguredFeatures = normalizeStableStringSet(loadout.GetConfiguredFeatures())
	sort.Slice(loadout.TextBehaviors, func(i, j int) bool { return loadout.TextBehaviors[i].GetKind() < loadout.TextBehaviors[j].GetKind() })
	for _, axis := range loadout.GetModelAxes() {
		if axis != nil {
			axis.SlotId = strings.TrimSpace(axis.GetSlotId())
			axis.DisplayLabel = strings.TrimSpace(axis.GetDisplayLabel())
			axis.ModelAssetId = strings.TrimSpace(axis.GetModelAssetId())
			axis.ExpectedContentId = strings.TrimSpace(axis.GetExpectedContentId())
			axis.ConditionalFeatures = normalizeStableStringSet(axis.GetConditionalFeatures())
		}
	}
	sort.Slice(loadout.ModelAxes, func(i, j int) bool { return loadout.ModelAxes[i].GetSlotId() < loadout.ModelAxes[j].GetSlotId() })
}

func stableStringSetIsCanonical(values []string) bool {
	for index, value := range values {
		if strings.TrimSpace(value) == "" || strings.TrimSpace(value) != value {
			return false
		}
		if index > 0 && values[index-1] >= value {
			return false
		}
	}
	return true
}

func stableStringSetsEqual(left, right []string) bool {
	left = normalizeStableStringSet(left)
	right = normalizeStableStringSet(right)
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func validateStoredLoadoutSelection(selection *runtimev1.LoadoutSelection, loadouts map[string]*runtimev1.Loadout) error {
	if selection == nil || strings.TrimSpace(selection.GetCapabilityContract()) == "" || strings.TrimSpace(selection.GetLoadoutId()) == "" {
		return fmt.Errorf("Loadout selection identity is incomplete")
	}
	loadout := loadouts[selection.GetLoadoutId()]
	if loadout == nil || loadout.GetCapabilityContract() != selection.GetCapabilityContract() {
		return fmt.Errorf("Loadout selection target is missing or mismatched")
	}
	return nil
}
func canonicalizeLoadoutSelection(selection *runtimev1.LoadoutSelection) {
	if selection != nil {
		selection.CapabilityContract = strings.TrimSpace(selection.GetCapabilityContract())
		selection.LoadoutId = strings.TrimSpace(selection.GetLoadoutId())
		selection.EffectiveDefaults = nil
	}
}

func (s *Service) recommendedContentIDsForRequirement(metadata catalog.LocalRecipeSlotMetadata, requirement *runtimev1.LocalCapabilityRequirement) []string {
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

func (s *Service) uniqueRecommendedModelAsset(contentIDs []string) *runtimev1.ModelAssetRecord {
	if len(contentIDs) == 0 {
		return nil
	}
	wanted := make(map[string]struct{}, len(contentIDs))
	for _, id := range contentIDs {
		wanted[id] = struct{}{}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var result *runtimev1.ModelAssetRecord
	for _, asset := range s.modelAssets {
		if asset == nil {
			continue
		}
		if _, ok := wanted[asset.GetContentId()]; !ok {
			continue
		}
		if result != nil {
			return nil
		}
		result = cloneModelAsset(asset)
	}
	return result
}

func (s *Service) loadoutRowsLocked() []*runtimev1.Loadout {
	rows := make([]*runtimev1.Loadout, 0, len(s.loadouts))
	for _, row := range s.loadouts {
		rows = append(rows, cloneLoadout(row))
	}
	return rows
}
func (s *Service) loadoutRowsReplacingLocked(replacement *runtimev1.Loadout) []*runtimev1.Loadout {
	rows := s.loadoutRowsExcludingLocked(replacement.GetLoadoutId())
	return append(rows, cloneLoadout(replacement))
}
func (s *Service) loadoutRowsExcludingLocked(loadoutID string) []*runtimev1.Loadout {
	rows := make([]*runtimev1.Loadout, 0, len(s.loadouts))
	for id, row := range s.loadouts {
		if id != loadoutID {
			rows = append(rows, cloneLoadout(row))
		}
	}
	return rows
}
func (s *Service) loadoutSelectionRowsLocked() []*runtimev1.LoadoutSelection {
	rows := make([]*runtimev1.LoadoutSelection, 0, len(s.loadoutSelections))
	for _, row := range s.loadoutSelections {
		rows = append(rows, cloneLoadoutSelection(row))
	}
	return rows
}
func (s *Service) loadoutSelectionRowsExcludingLocked(contract, loadoutID string) []*runtimev1.LoadoutSelection {
	rows := make([]*runtimev1.LoadoutSelection, 0, len(s.loadoutSelections))
	for current, row := range s.loadoutSelections {
		if current != contract && row.GetLoadoutId() != loadoutID {
			rows = append(rows, cloneLoadoutSelection(row))
		}
	}
	return rows
}
func (s *Service) isSelectedLoadout(loadoutID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.selectedContractForLoadoutLocked(loadoutID) != ""
}
func (s *Service) selectedContractForLoadoutLocked(loadoutID string) string {
	for contract, selection := range s.loadoutSelections {
		if selection.GetLoadoutId() == loadoutID {
			return contract
		}
	}
	return ""
}
func (s *Service) loadoutTime() time.Time {
	if s != nil && s.loadoutNow != nil {
		return s.loadoutNow().UTC()
	}
	return time.Now().UTC()
}
func pruneHeldLoadoutPrepares(prepares map[string]heldLoadoutPrepare, now time.Time) {
	for id, held := range prepares {
		if !held.expiresAt.After(now) {
			delete(prepares, id)
		}
	}
}
func loadoutExecutionIdentityChanged(left, right *runtimev1.Loadout) bool {
	if left == nil || right == nil {
		return true
	}
	a := cloneLoadout(left)
	b := cloneLoadout(right)
	for _, item := range []*runtimev1.Loadout{a, b} {
		item.DisplayName = ""
		item.Provenance = nil
		item.CreatedAt = ""
		item.UpdatedAt = ""
		item.ValidationState = 0
		item.Reasons = nil
		for _, axis := range item.ModelAxes {
			axis.RecipeCompatible = false
			axis.Reasons = nil
		}
	}
	return !proto.Equal(a, b)
}
func findLoadout(loadouts []*runtimev1.Loadout, id string) *runtimev1.Loadout {
	for _, loadout := range loadouts {
		if loadout.GetLoadoutId() == id {
			return loadout
		}
	}
	return nil
}
func cloneLoadoutAxis(input *runtimev1.LoadoutModelAxis) *runtimev1.LoadoutModelAxis {
	if input == nil {
		return nil
	}
	return proto.Clone(input).(*runtimev1.LoadoutModelAxis)
}
func loadoutContainsString(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}
func appendReasonCode(values []runtimev1.ReasonCode, reason runtimev1.ReasonCode) []runtimev1.ReasonCode {
	for _, value := range values {
		if value == reason {
			return values
		}
	}
	return append(values, reason)
}
func stringMapToAny(values map[string]string) map[string]any {
	result := make(map[string]any, len(values))
	for key, value := range values {
		result[key] = value
	}
	return result
}
func loadoutValidationError(validation loadoutValidationResult, loadoutID string) error {
	reason := runtimev1.ReasonCode_AI_LOADOUT_NOT_CONFIGURED
	code := codes.FailedPrecondition
	if len(validation.reasons) > 0 {
		reason = validation.reasons[0]
	}
	if reason == runtimev1.ReasonCode_AI_LOADOUT_MODEL_ASSET_NOT_FOUND {
		code = codes.NotFound
	} else if reason == runtimev1.ReasonCode_AI_CONFIG_INVALID {
		code = codes.InvalidArgument
	}
	message := "Loadout is not fully configured against current ModelAsset content"
	if strings.TrimSpace(validation.detailMessage) != "" {
		message = validation.detailMessage
	}
	metadata := map[string]string{"loadout_id": loadoutID}
	for key, value := range validation.detailMetadata {
		metadata[key] = value
	}
	return loadoutError(code, reason, message, metadata)
}
func loadoutPersistenceError(cause error) error {
	return grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_LOADOUT_PERSISTENCE_UNAVAILABLE, cause, grpcerr.ReasonOptions{Message: "Loadout store could not be persisted"})
}
func loadoutError(code codes.Code, reason runtimev1.ReasonCode, message string, metadata map[string]string) error {
	return grpcerr.WithReasonCodeOptions(code, reason, grpcerr.ReasonOptions{Message: message, Metadata: metadata})
}
